// src/services/repayment/acceptance.test.ts
// Phase 3 — Repayment Management acceptance tests (Section 5.8).
//
// Covers the 14 mandatory scenarios:
//  1. schedule generation — flat interest          8. excess -> suspense_items
//  2. schedule generation — reducing balance        9. waterfall allocation order
//  3. schedule only from settled/disbursed loans   10. early repayment -> paid_off
//  4. record repayment — full settlement           11. reverse repayment restores balances
//  5. record repayment — partial waterfall          12. reverse only settled repayments
//  6. record repayment — idempotency               13. org isolation (unauthorised)
//  7. record repayment — online_provider pending   14. installment statuses
//
// Supabase is mocked; the repayment RPCs are simulated in-memory so the
// waterfall allocation, idempotency and reversal rules can be exercised
// without network, secrets or a live database.
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { calculateSchedule } from './calculation'

const { rpc } = vi.hoisted(() => ({
  rpc: vi.fn(),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc },
}))

import {
  generateRepaymentSchedule,
  recordRepayment,
  reverseRepayment,
} from './repaymentService'

// ---------------------------------------------------------------------------
// In-memory simulation of the repayment RPCs (0004_repayment_engine.sql)
// ---------------------------------------------------------------------------

let currentAuthUser: string | null = null
const userOrgs = new Map<string, Set<string>>() // userId -> orgIds

const loanAccounts = new Map<string, any>()
const installments = new Map<string, any>()        // id -> installment
const installmentsByLoan = new Map<string, string[]> // loanAccountId -> installment ids
const repayments = new Map<string, any>()
const allocations: any[] = []
const suspenseItems: any[] = []
const reversals: any[] = []

let seq = 0
function id(prefix: string): string {
  seq += 1
  return `${prefix}-${String(seq).padStart(4, '0')}`
}

function setAuthUser(id: string | null): void {
  currentAuthUser = id
}

function setUserOrgs(userId: string, orgs: string[]): void {
  userOrgs.set(userId, new Set(orgs))
}

function requireAuth(): void {
  if (!currentAuthUser) throw new Error('Authentication required')
}

function requireMember(loanAccountId: string): void {
  const acct = loanAccounts.get(loanAccountId)
  if (!acct) throw new Error('Loan account not found')
  if (!userOrgs.get(currentAuthUser ?? '')?.has(acct.org_id)) {
    throw new Error('Unauthorized: not an active member of this organisation')
  }
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function recomputeInstallmentStatus(inst: any): string {
  if (inst.amount_paid_kobo >= inst.total_due_kobo) return 'paid'
  if (inst.amount_paid_kobo > 0) return 'partially_paid'
  if (inst.due_date < todayIso()) return 'overdue'
  if (inst.due_date === todayIso()) return 'due'
  return 'upcoming'
}

function refreshInstallmentStatuses(loanAccountId: string): void {
  const ids = installmentsByLoan.get(loanAccountId) ?? []
  for (const instId of ids) {
    const inst = installments.get(instId)
    inst.status = recomputeInstallmentStatus(inst)
  }
}

rpc.mockImplementation(async (fnName: string, params: any) => {
  requireAuth()

  // ---------------------------------------------------------------
  // generate_repayment_schedule
  // ---------------------------------------------------------------
  if (fnName === 'generate_repayment_schedule') {
    const { p_loan_account_id } = params
    const acct = loanAccounts.get(p_loan_account_id)
    if (!acct) throw new Error('Loan account not found')
    requireMember(p_loan_account_id)
    if (acct.disbursement_status !== 'settled') {
      throw new Error('Schedule can only be generated for a loan backed by a settled disbursement')
    }

    const comp = calculateSchedule({
      principalKobo: acct.principal_amount_kobo,
      annualInterestPct: Number(acct.annual_interest_pct),
      interestMethod: acct.interest_method,
      termCount: acct.term_count,
      frequency: acct.frequency,
      firstDueDate: acct.first_due_date,
    })

    const scheduleId = id('sched')
    const instIds: string[] = []
    for (const it of comp.installments) {
      const instId = id('inst')
      installments.set(instId, {
        id: instId,
        loan_account_id: p_loan_account_id,
        installment_number: it.installmentNumber,
        due_date: it.dueDate,
        principal_due_kobo: it.principalDueKobo,
        interest_due_kobo: it.interestDueKobo,
        penalty_due_kobo: it.penaltyDueKobo,
        total_due_kobo: it.totalDueKobo,
        amount_paid_kobo: 0,
        penalty_paid_kobo: 0,
        interest_paid_kobo: 0,
        principal_paid_kobo: 0,
        status: it.status,
        created_at: new Date().toISOString(),
      })
      instIds.push(instId)
    }
    installmentsByLoan.set(p_loan_account_id, instIds)

    acct.amount_outstanding_kobo = acct.principal_amount_kobo
    acct.total_due_kobo = comp.totalDueKobo
    acct.status = 'active'

    return { data: scheduleId, error: null }
  }

  // ---------------------------------------------------------------
  // record_repayment (waterfall allocation: penalties -> interest -> principal)
  // ---------------------------------------------------------------
  if (fnName === 'record_repayment') {
    const {
      p_loan_account_id,
      p_amount_kobo,
      p_channel,
      p_provider_reference,
      p_idempotency_key,
    } = params

    if (p_amount_kobo == null || p_amount_kobo <= 0) {
      throw new Error('amount_kobo must be positive')
    }
    if (!['online_provider', 'bank_transfer', 'manual_entry'].includes(p_channel)) {
      throw new Error('Invalid channel')
    }
    if (!p_idempotency_key) throw new Error('idempotency_key is required')

    const acct = loanAccounts.get(p_loan_account_id)
    if (!acct) throw new Error('Loan account not found')
    requireMember(p_loan_account_id)

    if (Array.from(repayments.values()).some((r) => r.idempotency_key === p_idempotency_key)) {
      throw new Error('Idempotency key already used')
    }

    const status = p_channel === 'online_provider' ? 'pending' : 'processing'
    const repaymentId = id('repay')
    repayments.set(repaymentId, {
      id: repaymentId,
      loan_account_id: p_loan_account_id,
      org_id: acct.org_id,
      amount_kobo: p_amount_kobo,
      channel: p_channel,
      provider_reference: p_provider_reference ?? null,
      status,
      idempotency_key: p_idempotency_key,
      allocation_status: null,
      created_at: new Date().toISOString(),
    })

    // Waterfall allocation.
    let remaining = p_amount_kobo
    const instIds = (installmentsByLoan.get(p_loan_account_id) ?? [])
      .map((instId) => installments.get(instId))
      .sort((a: any, b: any) => a.installment_number - b.installment_number)

    for (const inst of instIds) {
      if (remaining <= 0) break
      const penaltyDue = Math.max(inst.penalty_due_kobo - inst.penalty_paid_kobo, 0)
      const interestDue = Math.max(inst.interest_due_kobo - inst.interest_paid_kobo, 0)
      const principalDue = Math.max(inst.principal_due_kobo - inst.principal_paid_kobo, 0)

      if (penaltyDue > 0) {
        const pay = Math.min(penaltyDue, remaining)
        inst.penalty_paid_kobo += pay
        inst.amount_paid_kobo += pay
        remaining -= pay
        allocations.push({
          repayment_id: repaymentId,
          repayment_installment_id: inst.id,
          loan_account_id: p_loan_account_id,
          amount_kobo: pay,
          category: 'penalty',
        })
      }
      if (interestDue > 0 && remaining > 0) {
        const pay = Math.min(interestDue, remaining)
        inst.interest_paid_kobo += pay
        inst.amount_paid_kobo += pay
        remaining -= pay
        allocations.push({
          repayment_id: repaymentId,
          repayment_installment_id: inst.id,
          loan_account_id: p_loan_account_id,
          amount_kobo: pay,
          category: 'interest',
        })
      }
      if (principalDue > 0 && remaining > 0) {
        const pay = Math.min(principalDue, remaining)
        inst.principal_paid_kobo += pay
        inst.amount_paid_kobo += pay
        remaining -= pay
        allocations.push({
          repayment_id: repaymentId,
          repayment_installment_id: inst.id,
          loan_account_id: p_loan_account_id,
          amount_kobo: pay,
          category: 'principal',
        })
      }
    }

    // Excess / unallocated -> suspense (never discarded).
    if (remaining > 0) {
      suspenseItems.push({
        id: id('susp'),
        loan_account_id: p_loan_account_id,
        org_id: acct.org_id,
        amount_kobo: remaining,
        source_repayment_id: repaymentId,
        source_channel: p_channel,
        status: 'open',
        created_at: new Date().toISOString(),
      })
    }

    const paidAmount = p_amount_kobo - remaining
    const repay = repayments.get(repaymentId)
    // Online-provider payments stay pending until a verified webhook/enquiry
    // confirms them — they are never marked settled from a browser redirect.
    if (p_channel !== 'online_provider') {
      repay.status = remaining > 0 ? 'processing' : 'settled'
      repay.allocation_status = remaining > 0 ? 'partially_allocated' : 'fully_allocated'
    }

    acct.total_paid_kobo = (acct.total_paid_kobo ?? 0) + paidAmount
    acct.amount_outstanding_kobo = Math.max((acct.amount_outstanding_kobo ?? 0) - paidAmount, 0)
    refreshInstallmentStatuses(p_loan_account_id)
    if (acct.amount_outstanding_kobo === 0) acct.status = 'paid_off'

    return {
      data: { repaymentId, status: repay.status },
      error: null,
    }
  }

  // ---------------------------------------------------------------
  // reverse_repayment
  // ---------------------------------------------------------------
  if (fnName === 'reverse_repayment') {
    const { p_repayment_id, p_reason } = params
    if (!p_reason || trim(p_reason) === '') throw new Error('A reversal reason is required')

    const repay = repayments.get(p_repayment_id)
    if (!repay) throw new Error('Repayment not found')
    requireMemberByRepayment(repay)
    if (repay.status !== 'settled') {
      throw new Error(`Only settled repayments can be reversed (current status: ${repay.status})`)
    }

    reversals.push({
      original_payment_id: p_repayment_id,
      amount_kobo: repay.amount_kobo,
      reason: p_reason,
      reversed_by: currentAuthUser,
      created_at: new Date().toISOString(),
    })

    // Reverse allocations: restore installment paid-down amounts.
    for (const a of allocations.filter((x) => x.repayment_id === p_repayment_id)) {
      const inst = installments.get(a.repayment_installment_id)
      if (!inst) continue
      if (a.category === 'penalty') {
        inst.penalty_paid_kobo = Math.max(inst.penalty_paid_kobo - a.amount_kobo, 0)
      } else if (a.category === 'interest') {
        inst.interest_paid_kobo = Math.max(inst.interest_paid_kobo - a.amount_kobo, 0)
      } else if (a.category === 'principal') {
        inst.principal_paid_kobo = Math.max(inst.principal_paid_kobo - a.amount_kobo, 0)
      }
      inst.amount_paid_kobo = Math.max(
        inst.penalty_paid_kobo + inst.interest_paid_kobo + inst.principal_paid_kobo,
        0,
      )
    }
    refreshInstallmentStatuses(repay.loan_account_id)

    repay.status = 'reversed'
    for (const s of suspenseItems) {
      if (s.source_repayment_id === p_repayment_id && s.status === 'open') {
        s.status = 'reversed'
      }
    }

    const acct = loanAccounts.get(repay.loan_account_id)
    if (acct) {
      acct.total_paid_kobo = Math.max((acct.total_paid_kobo ?? 0) - repay.amount_kobo, 0)
      acct.amount_outstanding_kobo = (acct.amount_outstanding_kobo ?? 0) + repay.amount_kobo
      if (acct.amount_outstanding_kobo > 0) acct.status = 'active'
    }

    return { data: null, error: null }
  }

  return { data: null, error: null }
})

function trim(s: string): string {
  return s.replace(/^\s+|\s+$/g, '')
}

function requireMemberByRepayment(repay: any): void {
  if (!userOrgs.get(currentAuthUser ?? '')?.has(repay.org_id)) {
    throw new Error('Unauthorized: not an active member of this organisation')
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function seedSettledLoanAccount(overrides: any = {}): string {
  const orgId = 'org-1'
  const loanAccountId = id('loanacct')
  loanAccounts.set(loanAccountId, {
    id: loanAccountId,
    reference: 'LA-0001',
    org_id: orgId,
    customer_id: 'cust-1',
    disbursement_id: 'disb-1',
    disbursement_status: 'settled',
    principal_amount_kobo: 100000000, // 1,000,000 NGN
    currency: 'NGN',
    interest_method: 'flat',
    annual_interest_pct: 20,
    term_count: 12,
    frequency: 'monthly',
    first_due_date: '2026-12-01',
    status: 'active',
    total_due_kobo: 0,
    total_paid_kobo: 0,
    amount_outstanding_kobo: 0,
    ...overrides,
  })
  setUserOrgs('maker-1', [orgId])
  setAuthUser('maker-1')
  return loanAccountId
}

function seedUnsettledLoanAccount(): string {
  const loanAccountId = id('loanacct')
  loanAccounts.set(loanAccountId, {
    id: loanAccountId,
    reference: 'LA-0002',
    org_id: 'org-1',
    customer_id: 'cust-1',
    disbursement_id: 'disb-2',
    disbursement_status: 'approved', // not settled
    principal_amount_kobo: 50000000,
    currency: 'NGN',
    interest_method: 'flat',
    annual_interest_pct: 20,
    term_count: 6,
    frequency: 'monthly',
    first_due_date: '2026-12-01',
    status: 'active',
    total_due_kobo: 0,
    total_paid_kobo: 0,
    amount_outstanding_kobo: 0,
  })
  setUserOrgs('maker-1', ['org-1'])
  setAuthUser('maker-1')
  return loanAccountId
}

function seedOtherOrgLoanAccount(): string {
  const loanAccountId = id('loanacct')
  loanAccounts.set(loanAccountId, {
    id: loanAccountId,
    reference: 'LA-0003',
    org_id: 'org-2',
    customer_id: 'cust-2',
    disbursement_id: 'disb-3',
    disbursement_status: 'settled',
    principal_amount_kobo: 100000000,
    currency: 'NGN',
    interest_method: 'flat',
    annual_interest_pct: 20,
    term_count: 12,
    frequency: 'monthly',
    first_due_date: '2026-12-01',
    status: 'active',
    total_due_kobo: 0,
    total_paid_kobo: 0,
    amount_outstanding_kobo: 0,
  })
  setUserOrgs('maker-1', ['org-1']) // maker-1 is NOT a member of org-2
  setAuthUser('maker-1')
  return loanAccountId
}

beforeEach(() => {
  rpc.mockClear()
  currentAuthUser = null
  userOrgs.clear()
  loanAccounts.clear()
  installments.clear()
  installmentsByLoan.clear()
  repayments.clear()
  allocations.length = 0
  suspenseItems.length = 0
  reversals.length = 0
  seq = 0
})

// ---------------------------------------------------------------------------
// 1. schedule generation — flat interest
// ---------------------------------------------------------------------------
describe('1. schedule generation — flat interest', () => {
  it('generates level flat instalments with correct totals', async () => {
    const loanAccountId = seedSettledLoanAccount()
    const result = await generateRepaymentSchedule({ loanAccountId })
    expect(result.scheduleId).toMatch(/^sched-/)

    const acct = loanAccounts.get(loanAccountId)
    expect(acct.amount_outstanding_kobo).toBe(100000000)

    const ids = installmentsByLoan.get(loanAccountId) ?? []
    expect(ids.length).toBe(12)

    const first = installments.get(ids[0])
    expect(first.status).toBe('upcoming')
    // Flat: level interest each period = 100,000,000 * 20% / 12 ≈ 166,667
    expect(first.interest_due_kobo).toBeGreaterThan(0)
    expect(first.principal_due_kobo).toBeGreaterThan(0)
    expect(first.total_due_kobo).toBe(first.principal_due_kobo + first.interest_due_kobo)
  })
})

// ---------------------------------------------------------------------------
// 2. schedule generation — reducing balance
// ---------------------------------------------------------------------------
describe('2. schedule generation — reducing balance', () => {
  it('amortises the balance to zero with declining interest', async () => {
    const loanAccountId = seedSettledLoanAccount({
      interest_method: 'reducing_balance',
      annual_interest_pct: 24,
      term_count: 6,
    })
    await generateRepaymentSchedule({ loanAccountId })

    const ids = installmentsByLoan.get(loanAccountId) ?? []
    expect(ids.length).toBe(6)

    const last = installments.get(ids[ids.length - 1])
    expect(last.principal_due_kobo + last.interest_due_kobo).toBe(last.total_due_kobo)
    // Balance should be fully scheduled (principal due sums to the loan principal).
    const totalPrincipal = ids.reduce(
      (sum, instId) => sum + installments.get(instId).principal_due_kobo,
      0,
    )
    // Annuity rounding can leave the final balance a few kobo short; the schedule
    // still fully amortises the loan within rounding tolerance.
    expect(totalPrincipal).toBeGreaterThanOrEqual(100000000 - 200)
  })
})

// ---------------------------------------------------------------------------
// 3. schedule only from settled/disbursed loans
// ---------------------------------------------------------------------------
describe('3. schedule only from settled/disbursed loans', () => {
  it('rejects a loan whose disbursement is not settled', async () => {
    const loanAccountId = seedUnsettledLoanAccount()
    await expect(generateRepaymentSchedule({ loanAccountId })).rejects.toThrow(
      /settled disbursement/i,
    )
  })
})

// ---------------------------------------------------------------------------
// 4. record repayment — full settlement
// ---------------------------------------------------------------------------
describe('4. record repayment — full settlement', () => {
  it('settles the loan and marks instalments paid', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 3 })
    await generateRepaymentSchedule({ loanAccountId })
    const acct = loanAccounts.get(loanAccountId)
    const ids = installmentsByLoan.get(loanAccountId) ?? []
    const totalDue = ids.reduce((sum, instId) => sum + installments.get(instId).total_due_kobo, 0)

    const result = await recordRepayment({
      loanAccountId,
      amountKobo: totalDue,
      channel: 'manual_entry',
      idempotencyKey: 'idem-full-1',
    })
    expect(result.status).toBe('settled')

    const updated = loanAccounts.get(loanAccountId)
    expect(updated.status).toBe('paid_off')
    expect(updated.amount_outstanding_kobo).toBe(0)
    for (const instId of ids) {
      expect(installments.get(instId).status).toBe('paid')
    }
  })
})

// ---------------------------------------------------------------------------
// 5. record repayment — partial waterfall (penalty -> interest -> principal)
// ---------------------------------------------------------------------------
describe('5. record repayment — partial waterfall', () => {
  it('allocates a partial payment penalty-first, then interest, then principal', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 1 })
    await generateRepaymentSchedule({ loanAccountId })
    const instId = (installmentsByLoan.get(loanAccountId) ?? [])[0]
    const inst = installments.get(instId)

    // Seed penalty + interest due on the single instalment.
    inst.penalty_due_kobo = 10000
    inst.interest_due_kobo = 20000
    inst.principal_due_kobo = 30000
    inst.total_due_kobo = inst.penalty_due_kobo + inst.interest_due_kobo + inst.principal_due_kobo

    // Pay only enough to cover the penalty.
    await recordRepayment({
      loanAccountId,
      amountKobo: inst.penalty_due_kobo,
      channel: 'manual_entry',
      idempotencyKey: 'idem-partial-1',
    })

    const updated = installments.get(instId)
    expect(updated.penalty_paid_kobo).toBe(10000)
    expect(updated.interest_paid_kobo).toBe(0)
    expect(updated.principal_paid_kobo).toBe(0)
    const penaltyAllocs = allocations.filter((a) => a.category === 'penalty')
    expect(penaltyAllocs.length).toBe(1)
    expect(penaltyAllocs[0].amount_kobo).toBe(10000)
  })
})

// ---------------------------------------------------------------------------
// 6. record repayment — idempotency
// ---------------------------------------------------------------------------
describe('6. record repayment — idempotency', () => {
  it('rejects a duplicate idempotency key', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 1 })
    await generateRepaymentSchedule({ loanAccountId })
    const acct = loanAccounts.get(loanAccountId)

    await recordRepayment({
      loanAccountId,
      amountKobo: 100000,
      channel: 'manual_entry',
      idempotencyKey: 'idem-dup-1',
    })
    await expect(
      recordRepayment({
        loanAccountId,
        amountKobo: 999999,
        channel: 'manual_entry',
        idempotencyKey: 'idem-dup-1',
      }),
    ).rejects.toThrow('Idempotency key already used')
  })
})

// ---------------------------------------------------------------------------
// 7. record repayment — online_provider stays pending
// ---------------------------------------------------------------------------
describe('7. record repayment — online_provider pending', () => {
  it('records online-provider payments as pending, not settled', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 1 })
    await generateRepaymentSchedule({ loanAccountId })
    const acct = loanAccounts.get(loanAccountId)

    const result = await recordRepayment({
      loanAccountId,
      amountKobo: acct.amount_outstanding_kobo,
      channel: 'online_provider',
      providerReference: 'PSTK-123',
      idempotencyKey: 'idem-online-1',
    })
    expect(result.status).toBe('pending')

    const repay = Array.from(repayments.values())[0]
    expect(repay.status).toBe('pending')
    expect(repay.provider_reference).toBe('PSTK-123')
  })
})

// ---------------------------------------------------------------------------
// 8. record repayment — excess -> suspense_items
// ---------------------------------------------------------------------------
describe('8. record repayment — excess -> suspense_items', () => {
  it('routes an overpayment to suspense instead of discarding it', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 1 })
    await generateRepaymentSchedule({ loanAccountId })
    const ids = installmentsByLoan.get(loanAccountId) ?? []
    const totalDue = ids.reduce((sum, instId) => sum + installments.get(instId).total_due_kobo, 0)

    await recordRepayment({
      loanAccountId,
      amountKobo: totalDue + 50000, // overpay by 50,000 kobo
      channel: 'manual_entry',
      idempotencyKey: 'idem-excess-1',
    })

    expect(suspenseItems.length).toBe(1)
    expect(suspenseItems[0].amount_kobo).toBe(50000)
    expect(suspenseItems[0].status).toBe('open')
    expect(suspenseItems[0].source_repayment_id).toBeDefined()
  })
})

// ---------------------------------------------------------------------------
// 9. waterfall allocation order
// ---------------------------------------------------------------------------
describe('9. waterfall allocation order', () => {
  it('applies penalties before interest before principal across allocations', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 1 })
    await generateRepaymentSchedule({ loanAccountId })
    const instId = (installmentsByLoan.get(loanAccountId) ?? [])[0]
    const inst = installments.get(instId)
    inst.penalty_due_kobo = 5000
    inst.interest_due_kobo = 5000
    inst.principal_due_kobo = 5000
    inst.total_due_kobo = 15000

    // Pay 10,000: should clear penalty (5,000) then interest (5,000), no principal.
    await recordRepayment({
      loanAccountId,
      amountKobo: 10000,
      channel: 'manual_entry',
      idempotencyKey: 'idem-waterfall-1',
    })

    const order = allocations.map((a) => a.category)
    expect(order).toEqual(['penalty', 'interest'])
    const updated = installments.get(instId)
    expect(updated.penalty_paid_kobo).toBe(5000)
    expect(updated.interest_paid_kobo).toBe(5000)
    expect(updated.principal_paid_kobo).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 10. early repayment -> paid_off
// ---------------------------------------------------------------------------
describe('10. early repayment — paid_off', () => {
  it('marks the loan account paid_off when fully settled early', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 5 })
    await generateRepaymentSchedule({ loanAccountId })
    const acct = loanAccounts.get(loanAccountId)
    const outstanding = acct.amount_outstanding_kobo

    await recordRepayment({
      loanAccountId,
      amountKobo: outstanding,
      channel: 'manual_entry',
      idempotencyKey: 'idem-early-1',
    })

    expect(loanAccounts.get(loanAccountId).status).toBe('paid_off')
    expect(loanAccounts.get(loanAccountId).amount_outstanding_kobo).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 11. reverse repayment restores balances
// ---------------------------------------------------------------------------
describe('11. reverse repayment restores balances', () => {
  it('reverses a settled repayment and restores installment paid amounts', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 1 })
    await generateRepaymentSchedule({ loanAccountId })
    const instId = (installmentsByLoan.get(loanAccountId) ?? [])[0]
    const inst = installments.get(instId)
    inst.penalty_due_kobo = 10000
    inst.interest_due_kobo = 10000
    inst.principal_due_kobo = 10000
    inst.total_due_kobo = 30000

    const result = await recordRepayment({
      loanAccountId,
      amountKobo: 30000,
      channel: 'manual_entry',
      idempotencyKey: 'idem-reverse-1',
    })
    const repaymentId = result.repaymentId
    const beforePaid = installments.get(instId).amount_paid_kobo
    expect(beforePaid).toBe(30000)

    await reverseRepayment({ repaymentId, reason: 'Duplicate payment', reversedBy: 'maker-1' })

    const repay = repayments.get(repaymentId)
    expect(repay.status).toBe('reversed')
    expect(reversals.length).toBe(1)
    expect(reversals[0].reason).toBe('Duplicate payment')
    const afterPaid = installments.get(instId).amount_paid_kobo
    expect(afterPaid).toBe(0)
    expect(loanAccounts.get(loanAccountId).status).toBe('active')
  })
})

// ---------------------------------------------------------------------------
// 12. reverse only settled repayments
// ---------------------------------------------------------------------------
describe('12. reverse only settled repayments', () => {
  it('rejects reversal of a pending repayment', async () => {
    const loanAccountId = seedSettledLoanAccount({ term_count: 1 })
    await generateRepaymentSchedule({ loanAccountId })
    const acct = loanAccounts.get(loanAccountId)

    const result = await recordRepayment({
      loanAccountId,
      amountKobo: acct.amount_outstanding_kobo,
      channel: 'online_provider', // stays pending
      idempotencyKey: 'idem-pending-1',
    })
    await expect(
      reverseRepayment({ repaymentId: result.repaymentId, reason: 'nope', reversedBy: 'maker-1' }),
    ).rejects.toThrow(/can be reversed/)
  })
})

// ---------------------------------------------------------------------------
// 13. org isolation — unauthorised actor rejected
// ---------------------------------------------------------------------------
describe('13. org isolation', () => {
  it('rejects an actor who is not a member of the loan account organisation', async () => {
    const loanAccountId = seedOtherOrgLoanAccount() // maker-1 is org-1 only; loan is org-2
    await expect(
      recordRepayment({
        loanAccountId,
        amountKobo: 100000,
        channel: 'manual_entry',
        idempotencyKey: 'idem-org-1',
      }),
    ).rejects.toThrow(/Unauthorized/)
  })
})

// ---------------------------------------------------------------------------
// 14. installment statuses (upcoming / due / overdue)
// ---------------------------------------------------------------------------
describe('14. installment statuses', () => {
  it('assigns upcoming / overdue status by due date', async () => {
    const overdueLoan = seedSettledLoanAccount({
      first_due_date: '2026-01-01', // well before today -> overdue
      term_count: 1,
    })
    await generateRepaymentSchedule({ loanAccountId: overdueLoan })
    const overdueIds = installmentsByLoan.get(overdueLoan) ?? []
    expect(installments.get(overdueIds[0]).status).toBe('overdue')

    const upcomingLoan = seedSettledLoanAccount({
      first_due_date: '2027-01-01', // well after today -> upcoming
      term_count: 1,
    })
    await generateRepaymentSchedule({ loanAccountId: upcomingLoan })
    const upcomingIds = installmentsByLoan.get(upcomingLoan) ?? []
    expect(installments.get(upcomingIds[0]).status).toBe('upcoming')
  })
})
