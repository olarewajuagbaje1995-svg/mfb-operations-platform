// src/services/reports/acceptance.test.ts
// Phase 6 — Reports & Analytics acceptance tests (Section 8.7).
//
// Covers:
//   1. Loan portfolio report returns aggregated KPIs.
//   2. Disbursement report returns filtered disbursement rows.
//   3. Repayment collection report returns filtered repayment rows.
//   4. Arrears / PAR aging report returns PAR buckets.
//   5. Financial statement summary reconciles to ledger (debits = credits).
//   6. Date-range filtering excludes out-of-range records.
//   7. Product / officer filtering scopes results correctly.
//   8. CSV export generates correct content / filename.
//   9. PDF / print export generates HTML content.
//   10. Empty-state handling when no records exist.
//   11. Role-based access enforcement (cross-org rejected).
//   12. Report generation logging creates report_generation_logs + audit_logs entry.
//
// Supabase is mocked; the RPCs are simulated in-memory so reconciliation,
// filtering, idempotency and org isolation can be exercised without network,
// secrets or a live database.
//
// Read helpers (supabase.from) are not unit-tested here, matching the existing
// repayment / accounting / collections acceptance-test convention.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc },
}))

import {
  getPortfolioSummaryReport,
  getDisbursementReport,
  getRepaymentCollectionReport,
  getArrearsParAgingReport,
  getFinancialStatementSummary,
  getOfficerBranchPerformanceReport,
  logReportGeneration,
  exportToCSV,
  exportToHTML,
} from './reportsService'

// ---------------------------------------------------------------------------
// In-memory simulation of the reporting tables / views (0007 + 0002)
// ---------------------------------------------------------------------------

const loanAccounts: any[] = []
const disbursements: any[] = []
const repayments: any[] = []
const repaymentAllocations: any[] = []
const journalEntries: any[] = []
const ledgerEntries: any[] = []
const reportGenerationLogs: any[] = []
const auditLogs: any[] = []
const organizationMembers: any[] = []

let currentAuthUser: string | null = null
const userOrgs = new Map<string, Set<string>>() // userId -> orgIds

let seq = 0
function id(prefix: string): string {
  seq += 1
  return `${prefix}-${String(seq).padStart(4, '0')}`
}

function setAuthUser(userId: string | null): void {
  currentAuthUser = userId
}

function setUserOrgs(userId: string, orgs: string[]): void {
  userOrgs.set(userId, new Set(orgs))
}

function addOrgMembership(orgId: string, userId: string): void {
  organizationMembers.push({ org_id: orgId, user_id: userId, status: 'active' })
}

function requireAuth(): void {
  if (!currentAuthUser) throw new Error('Authentication required')
}

function requireMember(orgId: string): void {
  if (
    !userOrgs.get(currentAuthUser ?? '')?.has(orgId) ||
    !organizationMembers.some((m) => m.org_id === orgId && m.user_id === currentAuthUser && m.status === 'active')
  ) {
    throw new Error('Unauthorized: not an active member of this organisation')
  }
}

function audit(orgId: string, action: string, entityType: string, entityId: string, newValues: any): void {
  auditLogs.push({
    id: id('audit'),
    org_id: orgId,
    actor_id: currentAuthUser,
    action,
    entity_type: entityType,
    entity_id: entityId,
    new_values: newValues,
    created_at: new Date().toISOString(),
  })
}

// ---------------------------------------------------------------------------
// RPC simulations (mirror 0007_reports_and_analytics.sql)
// ---------------------------------------------------------------------------

rpc.mockImplementation(async (fnName: string, params: any) => {
  requireAuth()

  // ---------------------------------------------------------------
  // get_portfolio_summary_report
  // ---------------------------------------------------------------
  if (fnName === 'get_portfolio_summary_report') {
    const { p_org_id, p_date_from, p_date_to, p_product_id, p_officer_id, p_status } = params
    requireMember(p_org_id)

    const rows = loanAccounts.filter((la) => la.org_id === p_org_id)
      .filter((la) => !p_date_from || la.disbursed_on >= p_date_from)
      .filter((la) => !p_date_to || la.disbursed_on <= p_date_to)
      .filter((la) => !p_product_id || la.product_id === p_product_id)
      .filter((la) => !p_officer_id || la.collection_officer_id === p_officer_id)
      .filter((la) => !p_status || la.status === p_status)

    const activeLoans = rows.filter((la) => la.status === 'active').length
    const totalOutstanding = rows.reduce((s, r) => s + (r.amount_outstanding_kobo ?? 0), 0)
    const totalDisbursed = rows.reduce((s, r) => s + (r.principal ?? 0), 0)
    const totalCollected = rows.reduce((s, r) => s + (r.total_paid_kobo ?? 0), 0)

    const dpd = (la: any) => {
      const overdue = repaymentSchedule.filter(
        (r) => r.loan_account_id === la.id && r.amount_paid < r.amount_due && r.due_date <= new Date().toISOString().slice(0, 10)
      )
      return overdue.reduce((max, r) => Math.max(max, daysBetween(new Date().toISOString().slice(0, 10), r.due_date)), 0)
    }

    const par1_30 = rows.reduce((s, r) => { const d = dpd(r); return s + (d >= 1 && d <= 30 ? r.amount_outstanding_kobo ?? 0 : 0) }, 0)
    const par31_60 = rows.reduce((s, r) => { const d = dpd(r); return s + (d >= 31 && d <= 60 ? r.amount_outstanding_kobo ?? 0 : 0) }, 0)
    const par61_90 = rows.reduce((s, r) => { const d = dpd(r); return s + (d >= 61 && d <= 90 ? r.amount_outstanding_kobo ?? 0 : 0) }, 0)
    const par90Plus = rows.reduce((s, r) => { const d = dpd(r); return s + (d >= 91 ? r.amount_outstanding_kobo ?? 0 : 0) }, 0)

    return {
      data: [{
        active_loans: activeLoans,
        total_outstanding_principal_kobo: totalOutstanding,
        total_disbursed_kobo: totalDisbursed,
        total_collected_kobo: totalCollected,
        par_1_30_kobo: par1_30,
        par_31_60_kobo: par31_60,
        par_61_90_kobo: par61_90,
        par_90_plus_kobo: par90Plus,
        collection_efficiency_pct: totalDisbursed > 0 ? Math.round((totalCollected / totalDisbursed) * 100 * 100) / 100 : 0,
      }],
      error: null,
    }
  }

  // ---------------------------------------------------------------
  // get_disbursement_report
  // ---------------------------------------------------------------
  if (fnName === 'get_disbursement_report') {
    const { p_org_id, p_date_from, p_date_to, p_status, p_maker_id } = params
    requireMember(p_org_id)

    const rows = disbursements.filter((d) => d.org_id === p_org_id)
      .filter((d) => !p_date_from || d.disbursement_date >= p_date_from)
      .filter((d) => !p_date_to || d.disbursement_date <= p_date_to)
      .filter((d) => !p_status || d.status === p_status)
      .filter((d) => !p_maker_id || d.maker_id === p_maker_id)
      .map((d) => {
        const la = loanAccounts.find((a) => a.id === d.loan_account_id)
        return {
          disbursement_id: d.id,
          disbursement_ref: d.disbursement_ref,
          application_id: d.application_id,
          loan_account_id: d.loan_account_id,
          loan_ref: la?.loan_ref ?? null,
          amount_kobo: d.amount_kobo,
          amount: d.amount,
          disbursement_date: d.disbursement_date,
          method: d.method,
          disbursement_status: d.status,
          maker_id: d.maker_id,
          checker_id: d.checker_id,
          loan_status: la?.status ?? null,
        }
      })
      .sort((a, b) => (b.disbursement_date ?? '').localeCompare(a.disbursement_date ?? ''))

    return { data: rows, error: null }
  }

  // ---------------------------------------------------------------
  // get_repayment_collection_report
  // ---------------------------------------------------------------
  if (fnName === 'get_repayment_collection_report') {
    const { p_org_id, p_date_from, p_date_to, p_status, p_officer_id } = params
    requireMember(p_org_id)

    const rows = repayments.filter((r) => r.org_id === p_org_id)
      .filter((r) => !p_date_from || r.payment_date >= p_date_from)
      .filter((r) => !p_date_to || r.payment_date <= p_date_to)
      .filter((r) => !p_status || r.status === p_status)
      .filter((r) => !p_officer_id || r.recorded_by === p_officer_id)
      .map((r) => {
        const la = loanAccounts.find((a) => a.id === r.loan_account_id)
        const allocs = repaymentAllocations.filter((a) => a.repayment_id === r.id)
        return {
          repayment_id: r.id,
          repayment_ref: r.repayment_ref,
          loan_account_id: r.loan_account_id,
          loan_ref: la?.loan_ref ?? null,
          payment_date: r.payment_date,
          amount_kobo: r.amount_kobo,
          amount: r.amount,
          method: r.method,
          repayment_status: r.status,
          recorded_by: r.recorded_by,
          principal_paid_kobo: allocs.reduce((s, a) => s + (a.principal_amount ?? 0), 0),
          interest_paid_kobo: allocs.reduce((s, a) => s + (a.interest_amount ?? 0), 0),
          fee_paid_kobo: allocs.reduce((s, a) => s + (a.fee_amount ?? 0), 0),
        }
      })
      .sort((a, b) => (b.payment_date ?? '').localeCompare(a.payment_date ?? ''))

    return { data: rows, error: null }
  }

  // ---------------------------------------------------------------
  // get_arrears_par_aging_report
  // ---------------------------------------------------------------
  if (fnName === 'get_arrears_par_aging_report') {
    const { p_org_id, p_as_of_date } = params
    requireMember(p_org_id)

    const asOf = p_as_of_date || new Date().toISOString().slice(0, 10)
    const rows = loanAccounts.filter((la) => la.org_id === p_org_id)

    const dpd = (la: any) => {
      const overdue = repaymentSchedule.filter(
        (r) => r.loan_account_id === la.id && r.amount_paid < r.amount_due && r.due_date <= asOf
      )
      return overdue.reduce((max, r) => Math.max(max, daysBetween(asOf, r.due_date)), 0)
    }

    const bucketRows = rows.map((la) => ({ loan_account_id: la.id, amount_outstanding_kobo: la.amount_outstanding_kobo ?? 0, max_dpd: dpd(la) }))

    const buckets = ['1-30', '31-60', '61-90', '90+'] as const
    const result = buckets.map((bucket) => {
      const filter = (d: number) => {
        switch (bucket) {
          case '1-30': return d >= 1 && d <= 30
          case '31-60': return d >= 31 && d <= 60
          case '61-90': return d >= 61 && d <= 90
          case '90+': return d >= 91
        }
        return false
      }
      const matched = bucketRows.filter((r) => filter(r.max_dpd))
      return {
        bucket,
        loan_count: matched.length,
        outstanding_principal_kobo: matched.reduce((s, r) => s + r.amount_outstanding_kobo, 0),
      }
    })

    return { data: result, error: null }
  }

  // ---------------------------------------------------------------
  // get_financial_statement_summary
  // ---------------------------------------------------------------
  if (fnName === 'get_financial_statement_summary') {
    const { p_org_id, p_date_from, p_date_to } = params
    requireMember(p_org_id)

    const rows = ledgerEntries.filter((le) => le.org_id === p_org_id)
      .filter((le) => {
        const je = journalEntries.find((j) => j.id === le.journal_entry_id)
        if (!je) return false
        if (je.status !== 'posted') return false
        if (p_date_from && je.transaction_date < p_date_from) return false
        if (p_date_to && je.transaction_date > p_date_to) return false
        return true
      })

    const byAccount: Record<string, any> = {}
    for (const le of rows) {
      if (!byAccount[le.account_code]) {
        byAccount[le.account_code] = { account_code: le.account_code, account_name: le.account_name, account_type: le.account_type, total_debit_kobo: 0, total_credit_kobo: 0 }
      }
      byAccount[le.account_code].total_debit_kobo += le.debit_kobo ?? 0
      byAccount[le.account_code].total_credit_kobo += le.credit_kobo ?? 0
    }

    return {
      data: Object.values(byAccount).map((a: any) => ({
        account_code: a.account_code,
        account_name: a.account_name,
        account_type: a.account_type,
        total_debit_kobo: a.total_debit_kobo,
        total_credit_kobo: a.total_credit_kobo,
        balance_kobo: a.total_debit_kobo - a.total_credit_kobo,
      })),
      error: null,
    }
  }

  // ---------------------------------------------------------------
  // get_officer_branch_performance_report
  // ---------------------------------------------------------------
  if (fnName === 'get_officer_branch_performance_report') {
    const { p_org_id, p_date_from, p_date_to, p_officer_id } = params
    requireMember(p_org_id)

    const rows = loanAccounts.filter((la) => la.org_id === p_org_id)
      .filter((la) => !p_date_from || la.disbursed_on >= p_date_from)
      .filter((la) => !p_date_to || la.disbursed_on <= p_date_to)
      .filter((la) => !p_officer_id || la.collection_officer_id === p_officer_id)

    const byOfficer: Record<string, any> = {}
    for (const la of rows) {
      const key = la.collection_officer_id ?? 'unassigned'
      if (!byOfficer[key]) {
        byOfficer[key] = { officer_id: key, officer_name: key, active_loans: 0, total_outstanding_principal_kobo: 0, total_collected_kobo: 0, par90_plus_kobo: 0 }
      }
      if (la.status === 'active') byOfficer[key].active_loans += 1
      byOfficer[key].total_outstanding_principal_kobo += la.amount_outstanding_kobo ?? 0
      byOfficer[key].total_collected_kobo += la.total_paid_kobo ?? 0
    }

    return {
      data: Object.values(byOfficer).sort((a: any, b: any) => b.total_outstanding_principal_kobo - a.total_outstanding_principal_kobo),
      error: null,
    }
  }

  // ---------------------------------------------------------------
  // log_report_generation
  // ---------------------------------------------------------------
  if (fnName === 'log_report_generation') {
    const { p_org_id, p_report_type, p_parameters, p_status } = params
    requireMember(p_org_id)

    const logId = id('rptlog')
    reportGenerationLogs.push({
      id: logId,
      org_id: p_org_id,
      report_type: p_report_type,
      generated_by: currentAuthUser,
      parameters: p_parameters ?? {},
      status: p_status ?? 'generated',
      created_at: new Date().toISOString(),
    })

    audit(p_org_id, 'log_report_generation', 'report_generation_log', logId, {
      report_type: p_report_type,
      parameters: p_parameters,
      status: p_status,
    })

    return { data: logId, error: null }
  }

  return { data: null, error: null }
})

// ---------------------------------------------------------------------------
// Repayment schedule (used by DPD computation)
// ---------------------------------------------------------------------------

const repaymentSchedule: any[] = []

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(a) - Date.parse(b)
  return Math.round(ms / (1000 * 60 * 60 * 24))
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function seedOrgMemberships(orgId: string, userId: string): void {
  setAuthUser(userId)
  setUserOrgs(userId, [orgId])
  addOrgMembership(orgId, userId)
}

function seedLoanAccount(orgId: string, overrides: any = {}): string {
  const loanId = `loan-${seq + 1}`
  loanAccounts.push({
    id: loanId,
    org_id: orgId,
    loan_ref: `LN-${String(seq + 1).padStart(4, '0')}`,
    application_id: 'APP-0001',
    customer_id: 'cust-1',
    product_id: 'prod-1',
    principal: 1000000,
    annual_interest_pct: 12,
    interest_method: 'flat',
    fee_pct: 2,
    term_months: 12,
    disbursed_on: '2026-01-15',
    status: 'active',
    collection_officer_id: 'officer-1',
    amount_outstanding_kobo: 800000,
    total_paid_kobo: 200000,
    ...overrides,
  })
  return loanId
}

function seedRepaymentSchedule(orgId: string, loanAccountId: string, overrides: any = {}): void {
  repaymentSchedule.push({
    id: `inst-${seq + 1}`,
    org_id: orgId,
    loan_account_id: loanAccountId,
    instalment_no: 1,
    due_date: '2026-02-15',
    principal_due: 100000,
    interest_due: 10000,
    fee_due: 2000,
    amount_due: 112000,
    principal_paid: 0,
    interest_paid: 0,
    fee_paid: 0,
    amount_paid: 0,
    status: 'overdue',
    ...overrides,
  })
}

function seedDisbursement(orgId: string, overrides: any = {}): string {
  const disbId = `disb-${seq + 1}`
  disbursements.push({
    id: disbId,
    org_id: orgId,
    disbursement_ref: `DISB-${String(seq + 1).padStart(4, '0')}`,
    application_id: 'APP-0001',
    loan_account_id: 'loan-ref',
    amount: '1000000',
    amount_kobo: 1000000,
    disbursement_date: '2026-01-15',
    method: 'bank_transfer',
    status: 'settled',
    maker_id: 'officer-1',
    checker_id: 'manager-1',
    ...overrides,
  })
  return disbId
}

function seedRepayment(orgId: string, overrides: any = {}): string {
  const repayId = `repay-${seq + 1}`
  repayments.push({
    id: repayId,
    org_id: orgId,
    repayment_ref: `REPAY-${String(seq + 1).padStart(4, '0')}`,
    loan_account_id: 'loan-ref',
    payment_date: '2026-02-15',
    amount: '50000',
    amount_kobo: 50000,
    method: 'bank_transfer',
    status: 'settled',
    recorded_by: 'officer-1',
    ...overrides,
  })
  return repayId
}

function seedRepaymentAllocation(repaymentId: string, overrides: any = {}): void {
  repaymentAllocations.push({
    id: `alloc-${seq + 1}`,
    org_id: 'org-1',
    repayment_id: repaymentId,
    instalment_id: 'inst-1',
    fee_amount: 1000,
    interest_amount: 5000,
    principal_amount: 44000,
    ...overrides,
  })
}

function seedJournalEntry(orgId: string, overrides: any = {}): string {
  const jeId = `je-${seq + 1}`
  journalEntries.push({
    id: jeId,
    org_id: orgId,
    reference: `JE-${String(seq + 1).padStart(4, '0')}`,
    transaction_date: '2026-02-01',
    description: 'Test journal',
    status: 'posted',
    ...overrides,
  })
  return jeId
}

function seedLedgerEntry(journalEntryId: string, orgId: string, overrides: any = {}): void {
  ledgerEntries.push({
    id: `le-${seq + 1}`,
    org_id: orgId,
    journal_entry_id: journalEntryId,
    account_code: '1000',
    account_name: 'Cash',
    account_type: 'asset',
    debit_kobo: 100000,
    credit_kobo: 0,
    ...overrides,
  })
}

beforeEach(() => {
  rpc.mockClear()
  setAuthUser(null)
  setUserOrgs('', [])
  loanAccounts.length = 0
  disbursements.length = 0
  repayments.length = 0
  repaymentAllocations.length = 0
  journalEntries.length = 0
  ledgerEntries.length = 0
  reportGenerationLogs.length = 0
  auditLogs.length = 0
  organizationMembers.length = 0
  repaymentSchedule.length = 0
  seq = 0
})

// ===========================================================================
// Section 8.7 — Reports & Analytics acceptance tests
// ===========================================================================

describe('Reports — portfolio summary', () => {
  it('returns aggregated KPIs for the organisation', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedLoanAccount('org-1', { status: 'active', amount_outstanding_kobo: 800000, total_paid_kobo: 200000, principal: 1000000 })
    seedLoanAccount('org-1', { status: 'paid_off', amount_outstanding_kobo: 0, total_paid_kobo: 500000, principal: 500000 })

    const result = await getPortfolioSummaryReport({ orgId: 'org-1' })

    expect(result.activeLoans).toBe(1)
    expect(result.totalOutstandingPrincipalKobo).toBe(800000)
    expect(result.totalDisbursedKobo).toBe(1500000)
    expect(result.totalCollectedKobo).toBe(700000)
  })

  it('rejects portfolio summary outside the actor organisation', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedLoanAccount('org-2')
    await expect(getPortfolioSummaryReport({ orgId: 'org-2' })).rejects.toThrow('Unauthorized')
  })
})

describe('Reports — disbursement report', () => {
  it('returns filtered disbursement rows', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedDisbursement('org-1', { disbursement_date: '2026-01-15', status: 'settled', maker_id: 'officer-1' })
    seedDisbursement('org-1', { disbursement_date: '2026-02-01', status: 'pending', maker_id: 'officer-2' })
    seedDisbursement('org-2', { disbursement_date: '2026-01-20', status: 'settled', maker_id: 'officer-1' })

    const result = await getDisbursementReport({ orgId: 'org-1', status: 'settled' })

    expect(result.length).toBe(1)
    expect(result[0].disbursementStatus).toBe('settled')
  })

  it('filters disbursements by date range', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedDisbursement('org-1', { disbursement_date: '2026-01-10' })
    seedDisbursement('org-1', { disbursement_date: '2026-02-20' })

    const result = await getDisbursementReport({ orgId: 'org-1', dateFrom: '2026-02-01', dateTo: '2026-02-28' })

    expect(result.length).toBe(1)
    expect(result[0].disbursementDate).toBe('2026-02-20')
  })
})

describe('Reports — repayment collection report', () => {
  it('returns filtered repayment rows with allocations', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const repayId = seedRepayment('org-1', { payment_date: '2026-02-15', status: 'settled', recorded_by: 'officer-1' })
    seedRepaymentAllocation(repayId)

    const result = await getRepaymentCollectionReport({ orgId: 'org-1', status: 'settled' })

    expect(result.length).toBe(1)
    expect(result[0].repaymentStatus).toBe('settled')
    expect(result[0].principalPaidKobo).toBe(44000)
    expect(result[0].interestPaidKobo).toBe(5000)
    expect(result[0].feePaidKobo).toBe(1000)
  })

  it('filters repayments by officer', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedRepayment('org-1', { recorded_by: 'officer-1' })
    seedRepayment('org-1', { recorded_by: 'officer-2' })

    const result = await getRepaymentCollectionReport({ orgId: 'org-1', officerId: 'officer-1' })

    expect(result.length).toBe(1)
    expect(result[0].recordedBy).toBe('officer-1')
  })
})

describe('Reports — arrears / PAR aging report', () => {
  it('returns PAR buckets computed server-side', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const loanId = seedLoanAccount('org-1', { amount_outstanding_kobo: 500000 })
    // 45 days overdue -> PAR 31-60 bucket
    seedRepaymentSchedule('org-1', loanId, { due_date: '2025-12-15', amount_paid: 0, amount_due: 50000 })

    const result = await getArrearsParAgingReport({ orgId: 'org-1', asOfDate: '2026-01-29' })

    const bucket31_60 = result.find((b) => b.bucket === '31-60')
    expect(bucket31_60).toBeDefined()
    expect(bucket31_60!.loanCount).toBe(1)
    expect(bucket31_60!.outstandingPrincipalKobo).toBe(500000)
  })

  it('returns zero buckets when no arrears exist', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedLoanAccount('org-1', { amount_outstanding_kobo: 500000 })

    const result = await getArrearsParAgingReport({ orgId: 'org-1', asOfDate: '2026-01-10' })

    expect(result.length).toBe(4)
    expect(result.every((b) => b.loanCount === 0)).toBe(true)
  })
})

describe('Reports — financial statement summary reconciliation', () => {
  it('reconciles debits and credits to the ledger', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const jeId = seedJournalEntry('org-1')
    seedLedgerEntry(jeId, 'org-1', { account_code: '1000', account_name: 'Cash', account_type: 'asset', debit_kobo: 100000, credit_kobo: 0 })
    seedLedgerEntry(jeId, 'org-1', { account_code: '2000', account_name: 'Loan Payable', account_type: 'liability', debit_kobo: 0, credit_kobo: 100000 })

    const result = await getFinancialStatementSummary({ orgId: 'org-1' })

    const totalDebit = result.reduce((s, r) => s + r.totalDebitKobo, 0)
    const totalCredit = result.reduce((s, r) => s + r.totalCreditKobo, 0)
    expect(totalDebit).toBe(100000)
    expect(totalCredit).toBe(100000)
    expect(result.find((r) => r.accountCode === '1000')?.balanceKobo).toBe(100000)
    expect(result.find((r) => r.accountCode === '2000')?.balanceKobo).toBe(-100000)
  })

  it('excludes unposted journal entries', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const jeId = seedJournalEntry('org-1', { status: 'draft' })
    seedLedgerEntry(jeId, 'org-1', { account_code: '1000', account_name: 'Cash', account_type: 'asset', debit_kobo: 50000, credit_kobo: 0 })

    const result = await getFinancialStatementSummary({ orgId: 'org-1' })
    expect(result.length).toBe(0)
  })
})

describe('Reports — officer / branch performance', () => {
  it('scopes results to the assigned officer', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedLoanAccount('org-1', { collection_officer_id: 'officer-1', amount_outstanding_kobo: 500000, status: 'active' })
    seedLoanAccount('org-1', { collection_officer_id: 'officer-2', amount_outstanding_kobo: 300000, status: 'active' })

    const result = await getOfficerBranchPerformanceReport({ orgId: 'org-1', officerId: 'officer-1' })

    expect(result.length).toBe(1)
    expect(result[0].officerId).toBe('officer-1')
    expect(result[0].totalOutstandingPrincipalKobo).toBe(500000)
  })
})

describe('Reports — exports', () => {
  it('generates CSV content with header and rows', async () => {
    const rows = [
      { disbursement_ref: 'DISB-0001', amount_kobo: 1000000, disbursement_date: '2026-01-15', status: 'settled' },
      { disbursement_ref: 'DISB-0002', amount_kobo: 500000, disbursement_date: '2026-02-01', status: 'pending' },
    ]
    const columns = [
      { key: 'disbursement_ref', header: 'Disbursement Ref' },
      { key: 'amount_kobo', header: 'Amount (kobo)' },
      { key: 'disbursement_date', header: 'Date' },
      { key: 'status', header: 'Status' },
    ]

    const content = exportToCSV(rows, columns, 'disbursement-report-2026-02.csv')

    expect(content).toContain('Disbursement Ref,Amount (kobo),Date,Status')
    expect(content).toContain('DISB-0001,1000000,2026-01-15,settled')
    expect(content).toContain('DISB-0002,500000,2026-02-01,pending')
  })

  it('escapes CSV fields containing commas and quotes', async () => {
    const rows = [{ name: 'O\'Brien, John', note: 'says "hello"', value: 1 }]
    const columns = [
      { key: 'name', header: 'Name' },
      { key: 'note', header: 'Note' },
      { key: 'value', header: 'Value' },
    ]

    const content = exportToCSV(rows, columns, 'test.csv')
    expect(content).toContain('"O\'Brien, John"')
    expect(content).toContain('"says ""hello"""')
  })

  it('generates printable HTML for PDF export', async () => {
    const rows = [
      { repayment_ref: 'REPAY-0001', amount_kobo: 50000, payment_date: '2026-02-15', status: 'settled' },
    ]
    const columns = [
      { key: 'repayment_ref', header: 'Repayment Ref' },
      { key: 'amount_kobo', header: 'Amount (kobo)' },
      { key: 'payment_date', header: 'Date' },
      { key: 'status', header: 'Status' },
    ]

    const html = exportToHTML(rows, columns, 'Repayment Collection Report', 'officer-1')

    expect(html).toContain('Repayment Collection Report')
    expect(html).toContain('officer-1')
    expect(html).toContain('REPAY-0001')
    expect(html).toContain('<table>')
    expect(html).toContain('</table>')
  })

  it('handles empty rows in HTML export with explicit empty state', async () => {
    const html = exportToHTML([], [], 'Empty Report', 'officer-1')
    expect(html).toContain('Empty Report')
    expect(html).toContain('Records: 0')
  })
})

describe('Reports — org isolation', () => {
  it('rejects cross-org access on every report RPC', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedLoanAccount('org-2')
    seedDisbursement('org-2')
    seedRepayment('org-2')

    await expect(getPortfolioSummaryReport({ orgId: 'org-2' })).rejects.toThrow('Unauthorized')
    await expect(getDisbursementReport({ orgId: 'org-2' })).rejects.toThrow('Unauthorized')
    await expect(getRepaymentCollectionReport({ orgId: 'org-2' })).rejects.toThrow('Unauthorized')
    await expect(getArrearsParAgingReport({ orgId: 'org-2' })).rejects.toThrow('Unauthorized')
    await expect(getFinancialStatementSummary({ orgId: 'org-2' })).rejects.toThrow('Unauthorized')
    await expect(getOfficerBranchPerformanceReport({ orgId: 'org-2' })).rejects.toThrow('Unauthorized')
  })
})

describe('Reports — log_report_generation', () => {
  it('creates report_generation_logs + audit_logs entry', async () => {
    seedOrgMemberships('org-1', 'officer-1')

    const result = await logReportGeneration({
      orgId: 'org-1',
      reportType: 'portfolio_summary',
      parameters: { dateFrom: '2026-01-01', dateTo: '2026-01-31' },
      status: 'generated',
    })

    expect(result.logId).toMatch(/^rptlog-/)
    expect(reportGenerationLogs.length).toBe(1)
    expect(reportGenerationLogs[0].report_type).toBe('portfolio_summary')
    expect(reportGenerationLogs[0].status).toBe('generated')
    expect(auditLogs.length).toBe(1)
    expect(auditLogs[0].action).toBe('log_report_generation')
    expect(auditLogs[0].entity_type).toBe('report_generation_log')
  })

  it('rejects report logging outside the actor organisation', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    await expect(logReportGeneration({ orgId: 'org-2', reportType: 'x' })).rejects.toThrow('Unauthorized')
  })
})
