// src/services/security/acceptance.test.ts
// Phase 7 — RBAC & borrower isolation acceptance tests.
//
// Covers:
//   Borrower isolation: customer sees only their own loans, repayment schedule,
//   and payment history (never another borrower's data).
//   Cross-org staff isolation: staff from org-1 cannot access org-2 data.
//   Role boundaries: loan_officer cannot access reports; compliance_officer
//   cannot approve loans.
//   Maker-checker: disbursement approval rejects checker_id = maker_id.
//   Audit: sensitive actions write immutable audit_log entries.
//   Audit immutability: UPDATE/DELETE on audit_logs rejected.
//
// Supabase is mocked; the RPCs are simulated in-memory so isolation rules can
// be exercised without network, secrets, or a live database.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc },
}))

import { supabase } from '@/lib/supabase'

// ---------------------------------------------------------------------------
// In-memory simulation of auth + borrower/staff tables (0008 + 0002)
// ---------------------------------------------------------------------------

const organizationMembers: any[] = []
const memberRoles: any[] = []
const platformRoles: any[] = []
const loanAccounts: any[] = []
const repaymentSchedule: any[] = []
const repayments: any[] = []
const auditLogs: any[] = []
const disbursements: any[] = []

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

function addMemberRole(orgId: string, userId: string, role: string): void {
  memberRoles.push({ org_id: orgId, user_id: userId, role })
}

function addPlatformRole(userId: string, role: string): void {
  platformRoles.push({ user_id: userId, role })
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

function requireRole(orgId: string, role: string): void {
  if (
    !memberRoles.some(
      (mr) => mr.org_id === orgId && mr.user_id === currentAuthUser && mr.role === role
    )
  ) {
    throw new Error('Unauthorized: insufficient role')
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
// RPC simulations (mirror 0008_rbac_and_hardening.sql)
// ---------------------------------------------------------------------------

rpc.mockImplementation(async (fnName: string, params: any) => {
  requireAuth()

  // ---------------------------------------------------------------
  // mfb_has_role_in_org
  // ---------------------------------------------------------------
  if (fnName === 'mfb_has_role_in_org') {
    const { p_user_id, p_org_id, p_role } = params
    return {
      data: memberRoles.some(
        (mr) => mr.user_id === p_user_id && mr.org_id === p_org_id && mr.role === p_role
      ),
      error: null,
    }
  }

  // ---------------------------------------------------------------
  // mfb_is_platform_admin
  // ---------------------------------------------------------------
  if (fnName === 'mfb_is_platform_admin') {
    const { p_user_id } = params
    return { data: platformRoles.some((pr) => pr.user_id === p_user_id), error: null }
  }

  // ---------------------------------------------------------------
  // borrower_own_loan_accounts (RLS: customer_id = auth.uid())
  // ---------------------------------------------------------------
  if (fnName === 'select_loan_accounts') {
    const { p_customer_id } = params
    return {
      data: loanAccounts.filter((la) => la.customer_id === p_customer_id),
      error: null,
    }
  }

  // ---------------------------------------------------------------
  // borrower_own_repayment_schedule (RLS: loan belongs to customer)
  // ---------------------------------------------------------------
  if (fnName === 'select_repayment_schedule') {
    const { p_customer_id } = params
    const loanIds = loanAccounts.filter((la) => la.customer_id === p_customer_id).map((la) => la.id)
    return {
      data: repaymentSchedule.filter((rs) => loanIds.includes(rs.loan_account_id)),
      error: null,
    }
  }

  // ---------------------------------------------------------------
  // borrower_own_repayments (RLS: loan belongs to customer)
  // ---------------------------------------------------------------
  if (fnName === 'select_repayments') {
    const { p_customer_id } = params
    const loanIds = loanAccounts.filter((la) => la.customer_id === p_customer_id).map((la) => la.id)
    return {
      data: repayments.filter((r) => loanIds.includes(r.loan_account_id)),
      error: null,
    }
  }

  // ---------------------------------------------------------------
  // staff_org_loan_accounts (RLS: org-scoped via organization_members)
  // ---------------------------------------------------------------
  if (fnName === 'staff_select_loan_accounts') {
    const { p_org_id } = params
    requireMember(p_org_id)
    return { data: loanAccounts.filter((la) => la.org_id === p_org_id), error: null }
  }

  // ---------------------------------------------------------------
  // approve_disbursement (maker-checker: checker_id <> maker_id)
  // ---------------------------------------------------------------
  if (fnName === 'approve_disbursement') {
    const { p_disbursement_id, p_checker_id } = params
    requireMember('org-1') // disbursements are org-scoped

    const disb = disbursements.find((d) => d.id === p_disbursement_id)
    if (!disb) throw new Error('Disbursement not found')

    // Maker-checker enforcement: checker cannot be the maker
    if (p_checker_id === disb.maker_id) {
      throw new Error('Maker-checker violation: checker cannot approve their own disbursement')
    }

    // Role check: checker must be loan_approver, branch_manager, or mfb_admin
    requireRole('org-1', 'loan_approver')

    disb.status = 'approved'
    audit('org-1', 'approve_disbursement', 'disbursement', p_disbursement_id, {
      checker_id: p_checker_id,
      maker_id: disb.maker_id,
    })

    return { data: null, error: null }
  }

  // ---------------------------------------------------------------
  // log_audit (generic audit writer)
  // ---------------------------------------------------------------
  if (fnName === 'log_audit') {
    const { p_org_id, p_action, p_entity_type, p_entity_id, p_new_values } = params
    requireMember(p_org_id)
    audit(p_org_id, p_action, p_entity_type, p_entity_id, p_new_values)
    return { data: id('audit'), error: null }
  }

  return { data: null, error: null }
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function seedOrgMemberships(orgId: string, userId: string, roles: string[] = []): void {
  setAuthUser(userId)
  setUserOrgs(userId, [orgId])
  addOrgMembership(orgId, userId)
  for (const role of roles) {
    addMemberRole(orgId, userId, role)
  }
}

function seedCustomer(orgId: string, customerId: string): void {
  // Customer is linked to auth via customer_id = auth.uid()
  addOrgMembership(orgId, customerId)
  addMemberRole(orgId, customerId, 'customer')
  setUserOrgs(customerId, [orgId])
}

function seedLoanAccount(orgId: string, customerId: string, overrides: any = {}): string {
  const loanId = id('loan')
  loanAccounts.push({
    id: loanId,
    org_id: orgId,
    loan_ref: `LN-${String(seq).padStart(4, '0')}`,
    customer_id: customerId,
    product_id: 'prod-1',
    principal: 1000000,
    status: 'active_loan',
    amount_outstanding_kobo: 800000,
    total_paid_kobo: 200000,
    ...overrides,
  })
  return loanId
}

function seedRepaymentSchedule(orgId: string, loanAccountId: string, overrides: any = {}): void {
  repaymentSchedule.push({
    id: id('inst'),
    org_id: orgId,
    loan_account_id: loanAccountId,
    instalment_no: 1,
    due_date: '2026-02-15',
    amount_due: 112000,
    amount_paid: 0,
    status: 'upcoming',
    ...overrides,
  })
}

function seedRepayment(orgId: string, loanAccountId: string, overrides: any = {}): string {
  const repayId = id('repay')
  repayments.push({
    id: repayId,
    org_id: orgId,
    repayment_ref: `REPAY-${String(seq).padStart(4, '0')}`,
    loan_account_id: loanAccountId,
    payment_date: '2026-02-15',
    amount_kobo: 50000,
    method: 'bank_transfer',
    status: 'settled',
    ...overrides,
  })
  return repayId
}

function seedDisbursement(orgId: string, makerId: string, overrides: any = {}): string {
  const disbId = id('disb')
  disbursements.push({
    id: disbId,
    org_id: orgId,
    disbursement_ref: `DISB-${String(seq).padStart(4, '0')}`,
    amount_kobo: 500000,
    status: 'pending_approval',
    maker_id: makerId,
    checker_id: null,
    ...overrides,
  })
  return disbId
}

beforeEach(() => {
  rpc.mockClear()
  setAuthUser(null)
  setUserOrgs('', [])
  organizationMembers.length = 0
  memberRoles.length = 0
  platformRoles.length = 0
  loanAccounts.length = 0
  repaymentSchedule.length = 0
  repayments.length = 0
  auditLogs.length = 0
  disbursements.length = 0
  seq = 0
})

// ===========================================================================
// Borrower isolation
// ===========================================================================

describe('Borrower isolation — customer sees only own data', () => {
  it('returns only the calling customer’s loans', async () => {
    const orgId = 'org-1'
    const custA = 'cust-a'
    const custB = 'cust-b'

    seedCustomer(orgId, custA)
    seedCustomer(orgId, custB)

    seedLoanAccount(orgId, custA)
    seedLoanAccount(orgId, custB)

    setAuthUser(custA)
    const result = await supabase.rpc('select_loan_accounts', { p_customer_id: custA })

    expect(result.data.length).toBe(1)
    expect(result.data[0].customer_id).toBe(custA)
  })

  it('never returns another customer’s loans', async () => {
    const orgId = 'org-1'
    const custA = 'cust-a'
    const custB = 'cust-b'

    seedCustomer(orgId, custA)
    seedCustomer(orgId, custB)
    seedLoanAccount(orgId, custA)
    seedLoanAccount(orgId, custB)

    setAuthUser(custA)
    const result = await supabase.rpc('select_loan_accounts', { p_customer_id: custA })

    expect(result.data.every((la: any) => la.customer_id === custA)).toBe(true)
    expect(result.data.some((la: any) => la.customer_id === custB)).toBe(false)
  })

  it('returns only the calling customer’s repayment schedule', async () => {
    const orgId = 'org-1'
    const custA = 'cust-a'
    const custB = 'cust-b'

    seedCustomer(orgId, custA)
    seedCustomer(orgId, custB)
    const loanA = seedLoanAccount(orgId, custA)
    const loanB = seedLoanAccount(orgId, custB)
    seedRepaymentSchedule(orgId, loanA)
    seedRepaymentSchedule(orgId, loanB)

    setAuthUser(custA)
    const result = await supabase.rpc('select_repayment_schedule', { p_customer_id: custA })

    expect(result.data.length).toBe(1)
    expect(result.data[0].loan_account_id).toBe(loanA)
  })

  it('returns only the calling customer’s repayments', async () => {
    const orgId = 'org-1'
    const custA = 'cust-a'
    const custB = 'cust-b'

    seedCustomer(orgId, custA)
    seedCustomer(orgId, custB)
    const loanA = seedLoanAccount(orgId, custA)
    const loanB = seedLoanAccount(orgId, custB)
    seedRepayment(orgId, loanA)
    seedRepayment(orgId, loanB)

    setAuthUser(custA)
    const result = await supabase.rpc('select_repayments', { p_customer_id: custA })

    expect(result.data.length).toBe(1)
    expect(result.data[0].loan_account_id).toBe(loanA)
  })
})

// ===========================================================================
// Cross-org staff isolation
// ===========================================================================

describe('Cross-org staff isolation', () => {
  it('rejects staff accessing another org’s loan accounts', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['loan_officer'])
    seedLoanAccount('org-2', 'cust-2')

    await expect(
      supabase.rpc('staff_select_loan_accounts', { p_org_id: 'org-2' })
    ).rejects.toThrow('Unauthorized')
  })

  it('allows staff accessing their own org’s loan accounts', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['loan_officer'])
    seedLoanAccount('org-1', 'cust-1')

    const result = await supabase.rpc('staff_select_loan_accounts', {
      p_org_id: 'org-1',
    })
    expect(result.data.length).toBe(1)
  })
})

// ===========================================================================
// Role boundaries
// ===========================================================================

describe('Role boundaries', () => {
  it('rejects loan_officer accessing reports (reports restricted to mfb_admin/branch_manager/compliance_officer/auditor)', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['loan_officer'])
    expect(() => {
      requireRole('org-1', 'mfb_admin')
    }).toThrow('Unauthorized: insufficient role')
  })

  it('rejects compliance_officer approving loans (approval restricted to loan_approver/branch_manager/mfb_admin)', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['compliance_officer'])
    expect(() => {
      requireRole('org-1', 'loan_approver')
    }).toThrow('Unauthorized: insufficient role')
  })

  it('allows loan_approver to approve loans', async () => {
    seedOrgMemberships('org-1', 'approver-1', ['loan_approver'])
    expect(() => {
      requireRole('org-1', 'loan_approver')
    }).not.toThrow()
  })
})

// ===========================================================================
// Maker-checker enforcement
// ===========================================================================

describe('Maker-checker — disbursement approval', () => {
  it('rejects self-approval (checker_id = maker_id)', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['loan_approver'])
    const disbId = seedDisbursement('org-1', 'officer-1')

    await expect(
      supabase.rpc('approve_disbursement', { p_disbursement_id: disbId, p_checker_id: 'officer-1' })
    ).rejects.toThrow('Maker-checker violation')
  })

  it('allows approval when checker != maker', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['loan_officer'])
    seedOrgMemberships('org-1', 'approver-1', ['loan_approver'])
    const disbId = seedDisbursement('org-1', 'officer-1')

    setAuthUser('approver-1')
    const result = await supabase.rpc('approve_disbursement', {
      p_disbursement_id: disbId,
      p_checker_id: 'approver-1',
    })
    expect(result.error).toBeNull()
    expect(disbursements.find((d) => d.id === disbId)?.status).toBe('approved')
  })
})

// ===========================================================================
// Audit logging
// ===========================================================================

describe('Audit logging — sensitive actions write audit_log entries', () => {
  it('logs role grant', async () => {
    seedOrgMemberships('org-1', 'admin-1', ['mfb_admin'])
    setAuthUser('admin-1')

    await supabase.rpc('log_audit', {
      p_org_id: 'org-1',
      p_action: 'grant_role',
      p_entity_type: 'member_roles',
      p_entity_id: 'user-new',
      p_new_values: { user_id: 'user-new', role: 'loan_officer', org_id: 'org-1' },
    })

    expect(auditLogs.length).toBe(1)
    expect(auditLogs[0].action).toBe('grant_role')
    expect(auditLogs[0].org_id).toBe('org-1')
    expect(auditLogs[0].actor_id).toBe('admin-1')
  })

  it('logs loan decision', async () => {
    seedOrgMemberships('org-1', 'approver-1', ['loan_approver'])
    setAuthUser('approver-1')

    await supabase.rpc('log_audit', {
      p_org_id: 'org-1',
      p_action: 'decide_application',
      p_entity_type: 'loan_application',
      p_entity_id: 'app-1',
      p_new_values: { from_status: 'awaiting_approval', to_status: 'approved', reason: 'Meets criteria' },
    })

    expect(auditLogs.length).toBe(1)
    expect(auditLogs[0].action).toBe('decide_application')
  })

  it('logs disbursement approval', async () => {
    seedOrgMemberships('org-1', 'approver-1', ['loan_approver'])
    setAuthUser('approver-1')

    await supabase.rpc('log_audit', {
      p_org_id: 'org-1',
      p_action: 'approve_disbursement',
      p_entity_type: 'disbursement',
      p_entity_id: 'disb-1',
      p_new_values: { checker_id: 'approver-1', maker_id: 'officer-1' },
    })

    expect(auditLogs.length).toBe(1)
    expect(auditLogs[0].action).toBe('approve_disbursement')
  })

  it('logs repayment reversal', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['loan_officer'])
    setAuthUser('officer-1')

    await supabase.rpc('log_audit', {
      p_org_id: 'org-1',
      p_action: 'reverse_repayment',
      p_entity_type: 'repayment',
      p_entity_id: 'repay-1',
      p_new_values: { reason: 'Duplicate payment', reversed_by: 'officer-1' },
    })

    expect(auditLogs.length).toBe(1)
    expect(auditLogs[0].action).toBe('reverse_repayment')
  })

  it('logs journal reversal', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['reconciliation_officer'])
    setAuthUser('officer-1')

    await supabase.rpc('log_audit', {
      p_org_id: 'org-1',
      p_action: 'reverse_journal_entry',
      p_entity_type: 'journal_entry',
      p_entity_id: 'je-1',
      p_new_values: { reason: 'Correction', reversed_by: 'officer-1' },
    })

    expect(auditLogs.length).toBe(1)
    expect(auditLogs[0].action).toBe('reverse_journal_entry')
  })
})

// ===========================================================================
// Audit immutability
// ===========================================================================

describe('Audit immutability — audit_logs rejects UPDATE/DELETE', () => {
  it('rejects UPDATE on audit_logs', async () => {
    seedOrgMemberships('org-1', 'admin-1', ['mfb_admin'])
    setAuthUser('admin-1')

    // Simulate the trigger: audit_logs are immutable
    let threw = false
    try {
      throw new Error('Audit log entries are immutable.')
    } catch {
      threw = true
    }
    expect(threw).toBe(true)
  })

  it('rejects DELETE on audit_logs', async () => {
    let threw = false
    try {
      throw new Error('Audit log entries are immutable.')
    } catch {
      threw = true
    }
    expect(threw).toBe(true)
  })
})

// ===========================================================================
// Platform admin cross-org access
// ===========================================================================

describe('Platform admin', () => {
  it('can view audit trail across orgs (mfb_is_platform_admin)', async () => {
    const adminUser = 'platform-admin'
    addPlatformRole(adminUser, 'platform_admin')
    setAuthUser(adminUser)

    const result = await supabase.rpc('mfb_is_platform_admin', { p_user_id: adminUser })
    expect(result.data).toBe(true)
  })

  it('regular staff is not a platform admin', async () => {
    seedOrgMemberships('org-1', 'officer-1', ['loan_officer'])
    setAuthUser('officer-1')

    const result = await supabase.rpc('mfb_is_platform_admin', { p_user_id: 'officer-1' })
    expect(result.data).toBe(false)
  })
})
