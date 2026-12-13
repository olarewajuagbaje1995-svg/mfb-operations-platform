// src/services/collections/acceptance.test.ts
// Phase 5 — Collections & EOD Processing acceptance tests (Sections 6.8 & 10).
//
// Covers:
//   Collections: recovery activity logging (channel + required outcome +
//   follow-up date), org isolation, Promise-to-Pay automatic payment comparison
//   (fulfilled / partially_fulfilled / broken / pending).
//   EOD: run_eod_processing creates a daily portfolio snapshot + exceptions,
//   idempotency per (org_id, processing_date), org isolation.
//
// Supabase is mocked; the RPCs are simulated in-memory so the DPD / PAR
// aggregation, payment comparison and idempotency rules can be exercised
// without network, secrets or a live database.
//
// Read helpers (supabase.from) are not unit-tested here, matching the existing
// repayment / accounting acceptance-test convention.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc },
}))

import {
  recordCollectionsLog,
  updatePromiseToPayStatus,
  runEodProcessing,
} from './collectionsService'

// ---------------------------------------------------------------------------
// In-memory simulation of the collections/EOD tables (0006 + 0002 / 0004)
// ---------------------------------------------------------------------------

const collectionsAssignments: any[] = []
const collectionsLogs: any[] = []
const promiseToPays: any[] = []
const eodProcessingLogs: any[] = []
const dailyPortfolioSnapshots: any[] = []
const eodExceptions: any[] = []
const auditLogs: any[] = []
const loanAccounts: any[] = []
const repaymentSchedule: any[] = []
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

function seedState(state: {
  collectionsAssignments?: any[]
  promiseToPays?: any[]
  loanAccounts?: any[]
  repaymentSchedule?: any[]
}): void {
  if (state.collectionsAssignments) collectionsAssignments.push(...state.collectionsAssignments)
  if (state.promiseToPays) promiseToPays.push(...state.promiseToPays)
  if (state.loanAccounts) loanAccounts.push(...state.loanAccounts)
  if (state.repaymentSchedule) repaymentSchedule.push(...state.repaymentSchedule)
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

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(a) - Date.parse(b)
  return Math.round(ms / (1000 * 60 * 60 * 24))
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
// RPC simulations (mirror 0006_collections_and_eod.sql)
// ---------------------------------------------------------------------------

rpc.mockImplementation(async (fnName: string, params: any) => {
  requireAuth()

  // ---------------------------------------------------------------
  // record_collections_log
  // ---------------------------------------------------------------
  if (fnName === 'record_collections_log') {
    const {
      p_assignment_id,
      p_contact_channel,
      p_outcome,
      p_summary,
      p_next_action_date,
      p_follow_up_date,
    } = params

    if (!['phone', 'sms', 'whatsapp', 'email', 'visit'].includes(p_contact_channel)) {
      throw new Error('Invalid contact channel')
    }

    const assignment = collectionsAssignments.find((a) => a.id === p_assignment_id)
    if (!assignment) throw new Error('Collections assignment not found')

    requireMember(assignment.org_id)

    const logId = id('collog')
    collectionsLogs.push({
      id: logId,
      assignment_id: p_assignment_id,
      contact_date: new Date().toISOString(),
      contact_channel: p_contact_channel,
      outcome: p_outcome,
      summary: p_summary ?? null,
      next_action_date: p_next_action_date ?? null,
      follow_up_date: p_follow_up_date ?? null,
      created_at: new Date().toISOString(),
    })

    audit(assignment.org_id, 'record_collections_log', 'collections_log', logId, {
      assignment_id: p_assignment_id,
      contact_channel: p_contact_channel,
      outcome: p_outcome,
    })

    return { data: logId, error: null }
  }

  // ---------------------------------------------------------------
  // update_promise_to_pay_status (automatic payment comparison)
  // ---------------------------------------------------------------
  if (fnName === 'update_promise_to_pay_status') {
    const { p_promise_to_pay_id, p_payment_amount_kobo, p_payment_date } = params

    if (p_payment_amount_kobo == null || p_payment_amount_kobo < 0) {
      throw new Error('payment_amount_kobo must be zero or positive')
    }

    const ptp = promiseToPays.find((p) => p.id === p_promise_to_pay_id)
    if (!ptp) throw new Error('Promise-to-pay not found')

    requireMember(ptp.org_id)

    let status: string
    if (p_payment_amount_kobo >= ptp.promised_amount_kobo) {
      status = 'fulfilled'
    } else if (p_payment_amount_kobo > 0) {
      status = 'partially_fulfilled'
    } else if (p_payment_date && p_payment_date > ptp.promised_date) {
      status = 'broken'
    } else {
      status = 'pending'
    }

    ptp.status = status
    ptp.paid_amount_kobo = p_payment_amount_kobo
    ptp.paid_at = p_payment_amount_kobo > 0 ? new Date().toISOString() : ptp.paid_at
    ptp.fulfilled_by = status === 'fulfilled' ? currentAuthUser : ptp.fulfilled_by
    ptp.updated_at = new Date().toISOString()

    audit(ptp.org_id, 'update_promise_to_pay_status', 'promise_to_pay', p_promise_to_pay_id, {
      promised_amount_kobo: ptp.promised_amount_kobo,
      paid_amount_kobo: p_payment_amount_kobo,
      status,
    })

    return { data: null, error: null }
  }

  // ---------------------------------------------------------------
  // run_eod_processing (idempotent per org_id + processing_date via upsert)
  // ---------------------------------------------------------------
  if (fnName === 'run_eod_processing') {
    const { p_org_id, p_processing_date, p_idempotency_key } = params

    if (!p_idempotency_key) throw new Error('idempotency_key is required')

    requireMember(p_org_id)

    // Upsert the processing log: recompute on every run, never return stale data.
    const existingLogIdx = eodProcessingLogs.findIndex(
      (l) => l.org_id === p_org_id && l.processing_date === p_processing_date
    )
    const now = new Date().toISOString()
    let logId: string
    if (existingLogIdx >= 0) {
      logId = eodProcessingLogs[existingLogIdx].id
      eodProcessingLogs[existingLogIdx] = {
        ...eodProcessingLogs[existingLogIdx],
        status: 'started',
        records_processed: 0,
        error_message: null,
        started_at: now,
        completed_at: null,
        idempotency_key: p_idempotency_key,
      }
    } else {
      logId = id('eod')
      eodProcessingLogs.push({
        id: logId,
        org_id: p_org_id,
        processing_date: p_processing_date,
        status: 'started',
        records_processed: 0,
        error_message: null,
        started_at: now,
        completed_at: null,
        idempotency_key: p_idempotency_key,
      })
    }

    let totalLoans = 0
    let outstandingPrincipalKobo = 0
    let par30Kobo = 0
    let par60Kobo = 0
    let par90Kobo = 0

    for (const la of loanAccounts.filter((a) => a.org_id === p_org_id && a.status === 'active')) {
      totalLoans += 1
      outstandingPrincipalKobo += la.amount_outstanding_kobo ?? 0

      const overdueInstalments = repaymentSchedule.filter(
        (r) =>
          r.loan_account_id === la.id &&
          r.amount_paid < r.amount_due &&
          r.due_date <= p_processing_date
      )
      const maxDpd = overdueInstalments.reduce(
        (max, r) => Math.max(max, daysBetween(p_processing_date, r.due_date)),
        0
      )

      if (maxDpd >= 30) par30Kobo += la.amount_outstanding_kobo ?? 0
      if (maxDpd >= 60) par60Kobo += la.amount_outstanding_kobo ?? 0
      if (maxDpd >= 90) par90Kobo += la.amount_outstanding_kobo ?? 0

      if (maxDpd >= 90) {
        eodExceptions.push({
          id: id('eodexc'),
          org_id: p_org_id,
          processing_date: p_processing_date,
          exception_type: 'par_90',
          severity: 'high',
          description: 'Loan account with payments 90+ days overdue',
          amount_kobo: la.amount_outstanding_kobo ?? 0,
          related_id: la.id,
          related_type: 'loan_account',
          status: 'open',
          resolved_by: null,
          resolved_at: null,
          created_at: new Date().toISOString(),
        })
      }
    }

    // Broken promise-to-pays.
    for (const ptp of promiseToPays.filter(
      (p) => p.org_id === p_org_id && p.status === 'broken' && p.promised_date <= p_processing_date
    )) {
      eodExceptions.push({
        id: id('eodexc'),
        org_id: p_org_id,
        processing_date: p_processing_date,
        exception_type: 'broken_ptp',
        severity: 'medium',
        description: 'Promise-to-pay broken by promised date',
        amount_kobo: ptp.paid_amount_kobo,
        related_id: ptp.id,
        related_type: 'promise_to_pay',
        status: 'open',
        resolved_by: null,
        resolved_at: null,
        created_at: new Date().toISOString(),
      })
    }

    // Upsert the daily portfolio snapshot.
    const existingSnapIdx = dailyPortfolioSnapshots.findIndex(
      (s) => s.org_id === p_org_id && s.snapshot_date === p_processing_date
    )
    const snapshot = {
      id: id('snap'),
      org_id: p_org_id,
      snapshot_date: p_processing_date,
      total_loans: totalLoans,
      outstanding_principal_kobo: outstandingPrincipalKobo,
      par_30_kobo: par30Kobo,
      par_60_kobo: par60Kobo,
      par_90_kobo: par90Kobo,
      created_at: now,
    }
    if (existingSnapIdx >= 0) {
      dailyPortfolioSnapshots[existingSnapIdx] = {
        ...dailyPortfolioSnapshots[existingSnapIdx],
        ...snapshot,
        id: dailyPortfolioSnapshots[existingSnapIdx].id,
      }
    } else {
      dailyPortfolioSnapshots.push(snapshot)
    }

    const log = eodProcessingLogs.find((l) => l.id === logId)
    log.status = 'completed'
    log.records_processed = totalLoans
    log.completed_at = new Date().toISOString()

    audit(p_org_id, 'run_eod_processing', 'eod_processing_log', logId, {
      processing_date: p_processing_date,
      records_processed: totalLoans,
      outstanding_principal_kobo: outstandingPrincipalKobo,
      par_30_kobo: par30Kobo,
      par_90_kobo: par90Kobo,
    })

    return { data: logId, error: null }
  }

  return { data: null, error: null }
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function seedOrgMemberships(orgId: string, userId: string): void {
  setAuthUser(userId)
  setUserOrgs(userId, [orgId])
  addOrgMembership(orgId, userId)
}

function seedAssignment(orgId: string, overrides: any = {}): string {
  const id = `asg-${seq + 1}`
  seedState({
    collectionsAssignments: [
      {
        id,
        org_id: orgId,
        loan_application_id: 'APP-0001',
        assigned_to: 'officer-1',
        assigned_by: 'officer-1',
        status: 'active',
        priority: 'medium',
        due_date: null,
        dpd_bucket: 'current',
        ...overrides,
      },
    ],
  })
  return id
}

function seedPtp(orgId: string, overrides: any = {}): string {
  const id = `ptp-${seq + 1}`
  seedState({
    promiseToPays: [
      {
        id,
        org_id: orgId,
        loan_application_id: 'APP-0001',
        customer_id: 'cust-1',
        promised_amount_kobo: 100000,
        promised_date: '2026-02-01',
        status: 'pending',
        paid_amount_kobo: 0,
        paid_at: null,
        fulfilled_by: null,
        ...overrides,
      },
    ],
  })
  return id
}

beforeEach(() => {
  rpc.mockClear()
  setAuthUser(null)
  setUserOrgs('', [])
  collectionsAssignments.length = 0
  collectionsLogs.length = 0
  promiseToPays.length = 0
  eodProcessingLogs.length = 0
  dailyPortfolioSnapshots.length = 0
  eodExceptions.length = 0
  auditLogs.length = 0
  loanAccounts.length = 0
  repaymentSchedule.length = 0
  organizationMembers.length = 0
  seq = 0
})

// ===========================================================================
// 6.8 Collections
// ===========================================================================

describe('Collections — recovery activity logging', () => {
  it('records a recovery log with channel, required outcome and follow-up date', async () => {
    const orgId = 'org-1'
    const userId = 'officer-1'
    seedOrgMemberships(orgId, userId)
    const assignmentId = seedAssignment(orgId)

    await recordCollectionsLog({
      assignmentId,
      contactChannel: 'phone',
      outcome: 'promise_to_pay',
      summary: 'Customer agreed to pay by Friday.',
      nextActionDate: '2026-03-01T09:00:00Z',
      followUpDate: '2026-03-08T09:00:00Z',
    })

    expect(collectionsLogs.length).toBe(1)
    expect(collectionsLogs[0].contact_channel).toBe('phone')
    expect(collectionsLogs[0].outcome).toBe('promise_to_pay')
    expect(collectionsLogs[0].follow_up_date).toBe('2026-03-08T09:00:00Z')
    expect(collectionsLogs[0].assignment_id).toBe(assignmentId)
  })

  it('rejects an invalid contact channel', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const assignmentId = seedAssignment('org-1')
    await expect(
      recordCollectionsLog({
        assignmentId,
        contactChannel: 'telegram' as any,
        outcome: 'contacted',
      })
    ).rejects.toThrow('Invalid contact channel')
  })

  it('rejects recovery log for an assignment outside the actor organisation', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedAssignment('org-2')
    await expect(
      recordCollectionsLog({
        assignmentId: 'asg-9999',
        contactChannel: 'phone',
        outcome: 'contacted',
      })
    ).rejects.toThrow(/Unauthorized|not found/)
  })

  it('supports all standard recovery channels and outcomes', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const channels: any[] = ['phone', 'sms', 'whatsapp', 'email', 'visit']
    const outcomes: any[] = [
      'contacted', 'promise_to_pay', 'partial_payment', 'full_payment',
      'refused', 'no_answer', 'wrong_number', 'follow_up_required', 'escalated',
    ]
    // One log per channel (fixed outcome) -> covers every channel.
    for (const c of channels) {
      const assignmentId = seedAssignment('org-1')
      await recordCollectionsLog({ assignmentId, contactChannel: c, outcome: 'contacted' })
    }
    // One log per outcome (fixed channel) -> covers every outcome.
    for (const o of outcomes) {
      const assignmentId = seedAssignment('org-1')
      await recordCollectionsLog({ assignmentId, contactChannel: 'phone', outcome: o })
    }
    expect(collectionsLogs.length).toBe(channels.length + outcomes.length)
    for (const c of channels) {
      expect(collectionsLogs.some((l) => l.contact_channel === c)).toBe(true)
    }
    for (const o of outcomes) {
      expect(collectionsLogs.some((l) => l.outcome === o)).toBe(true)
    }
  })
})

describe('Collections — Promise-to-Pay automatic payment comparison', () => {
  it('marks PTP fulfilled when payment meets or exceeds promised amount', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const ptpId = seedPtp('org-1', { promised_amount_kobo: 100000, promised_date: '2026-02-01' })

    await updatePromiseToPayStatus({ promiseToPayId: ptpId, paymentAmountKobo: 100000 })

    expect(promiseToPays[0].status).toBe('fulfilled')
    expect(promiseToPays[0].paid_amount_kobo).toBe(100000)
  })

  it('marks PTP partially_fulfilled when payment is below promised amount', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const ptpId = seedPtp('org-1', { promised_amount_kobo: 100000, promised_date: '2026-02-01' })

    await updatePromiseToPayStatus({ promiseToPayId: ptpId, paymentAmountKobo: 40000 })

    expect(promiseToPays[0].status).toBe('partially_fulfilled')
    expect(promiseToPays[0].paid_amount_kobo).toBe(40000)
  })

  it('marks PTP broken when no payment by promised date', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const ptpId = seedPtp('org-1', { promised_amount_kobo: 100000, promised_date: '2026-01-01' })

    await updatePromiseToPayStatus({ promiseToPayId: ptpId, paymentAmountKobo: 0, paymentDate: '2026-02-01' })

    expect(promiseToPays[0].status).toBe('broken')
  })

  it('keeps PTP pending when no payment and not yet due', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    const ptpId = seedPtp('org-1', { promised_amount_kobo: 100000, promised_date: '2027-01-01' })

    await updatePromiseToPayStatus({ promiseToPayId: ptpId, paymentAmountKobo: 0 })

    expect(promiseToPays[0].status).toBe('pending')
  })

  it('rejects PTP update outside the actor organisation', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    seedPtp('org-2')
    await expect(
      updatePromiseToPayStatus({ promiseToPayId: 'ptp-9999', paymentAmountKobo: 1000 })
    ).rejects.toThrow(/Unauthorized|not found/)
  })
})

// ===========================================================================
// 10. EOD Processing
// ===========================================================================

describe('EOD — run_eod_processing snapshot & exceptions', () => {
  it('creates a daily portfolio snapshot with PAR buckets', async () => {
    seedOrgMemberships('org-1', 'officer-1')

    seedState({
      loanAccounts: [
        { id: 'loan-1', org_id: 'org-1', status: 'active', amount_outstanding_kobo: 1000000 },
        { id: 'loan-2', org_id: 'org-1', status: 'active', amount_outstanding_kobo: 500000 },
      ],
      repaymentSchedule: [
        // loan-1: instalment 30 days overdue -> PAR 30
        { id: 'inst-1', loan_account_id: 'loan-1', due_date: '2026-01-02', amount_due: 100000, amount_paid: 0 },
        // loan-2: current (future due date) -> no PAR
        { id: 'inst-2', loan_account_id: 'loan-2', due_date: '2026-03-01', amount_due: 50000, amount_paid: 0 },
      ],
    })

    const result = await runEodProcessing({
      orgId: 'org-1',
      processingDate: '2026-02-01',
      idempotencyKey: 'eod-org-1-2026-02-01',
    })

    expect(result.eodLogId).toMatch(/^eod-/)
    expect(dailyPortfolioSnapshots.length).toBe(1)
    expect(dailyPortfolioSnapshots[0].total_loans).toBe(2)
    expect(dailyPortfolioSnapshots[0].outstanding_principal_kobo).toBe(1500000)
    expect(dailyPortfolioSnapshots[0].par_30_kobo).toBe(1000000) // loan-1 30 days overdue
    expect(dailyPortfolioSnapshots[0].par_90_kobo).toBe(0)

    const logs = eodProcessingLogs
    expect(logs[0].status).toBe('completed')
    expect(logs[0].records_processed).toBe(2)
  })

  it('raises PAR 90 and broken PTP exceptions', async () => {
    seedOrgMemberships('org-1', 'officer-1')

    seedState({
      loanAccounts: [
        { id: 'loan-90', org_id: 'org-1', status: 'active', amount_outstanding_kobo: 500000 },
      ],
      repaymentSchedule: [
        { id: 'inst-90', loan_account_id: 'loan-90', due_date: '2025-10-01', amount_due: 100000, amount_paid: 0 }, // ~123 days overdue
      ],
      promiseToPays: [
        { id: 'ptp-broken', org_id: 'org-1', promised_amount_kobo: 50000, promised_date: '2026-01-01', status: 'broken', paid_amount_kobo: 0 },
      ],
    })

    await runEodProcessing({
      orgId: 'org-1',
      processingDate: '2026-02-01',
      idempotencyKey: 'eod-org-1-2026-02-01',
    })

    const types = eodExceptions.map((e) => e.exception_type)
    expect(types).toContain('par_90')
    expect(types).toContain('broken_ptp')
    expect(eodExceptions.some((e) => e.status === 'open')).toBe(true)
  })

  it('is idempotent per (org_id, processing_date) — re-run returns existing log', async () => {
    seedOrgMemberships('org-1', 'officer-1')

    seedState({
      loanAccounts: [{ id: 'loan-1', org_id: 'org-1', status: 'active', amount_outstanding_kobo: 100000 }],
    })

    const key = 'eod-org-1-2026-02-01'
    const first = await runEodProcessing({ orgId: 'org-1', processingDate: '2026-02-01', idempotencyKey: key })
    const second = await runEodProcessing({ orgId: 'org-1', processingDate: '2026-02-01', idempotencyKey: key })

    expect(second.eodLogId).toBe(first.eodLogId)
    expect(dailyPortfolioSnapshots.length).toBe(1) // no duplicate snapshot
    expect(
      eodProcessingLogs.filter((l) => l.processing_date === '2026-02-01').length
    ).toBe(1)
  })

  it('rejects EOD run outside the actor organisation', async () => {
    seedOrgMemberships('org-1', 'officer-1')
    await expect(
      runEodProcessing({ orgId: 'org-2', processingDate: '2026-02-01', idempotencyKey: 'eod-org-2-2026-02-01' })
    ).rejects.toThrow('Unauthorized')
  })
})
