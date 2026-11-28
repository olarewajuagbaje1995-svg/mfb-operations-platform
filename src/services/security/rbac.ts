// src/services/security/rbac.ts
// Phase 7 — Centralized role-permission matrix and route/action guards.
//
// Real protection is Row Level Security + database functions (see
// supabase/migrations/0008_rbac_and_hardening.sql). These client-side helpers
// are UX-only: they hide/show navigation and action buttons, but a user who
// bypasses them still gets no data from the database.
//
// Roles are sourced from src/types/roles.ts (ROLES array, Role type).
// Permission names match the business capabilities enforced by RLS/RPC.

import type { Role } from '@/types/roles'

// ---------------------------------------------------------------------------
// Permission vocabulary
// ---------------------------------------------------------------------------

export type Permission =
  | 'view_own_loans'
  | 'view_own_repayments'
  | 'view_own_statements'
  | 'initiate_payment'
  | 'download_receipt'
  | 'download_statement'
  | 'view_pipeline'
  | 'approve_loan'
  | 'reject_loan'
  | 'initiate_disbursement'
  | 'approve_disbursement'
  | 'view_reports'
  | 'manage_roles'
  | 'view_audit_log'
  | 'view_collections'
  | 'run_eod'
  | 'manage_products'
  | 'manage_staff'

// ---------------------------------------------------------------------------
// Role -> permission matrix
// ---------------------------------------------------------------------------

// Borrower / customer: sees only their own data, can initiate payments.
const CUSTOMER_PERMS: Permission[] = [
  'view_own_loans',
  'view_own_repayments',
  'view_own_statements',
  'initiate_payment',
  'download_receipt',
  'download_statement',
]

// System / platform administrator: full access across all orgs.
const MFB_ADMIN_PERMS: Permission[] = [
  'view_pipeline',
  'approve_loan',
  'reject_loan',
  'initiate_disbursement',
  'approve_disbursement',
  'view_reports',
  'manage_roles',
  'view_audit_log',
  'view_collections',
  'run_eod',
  'manage_products',
  'manage_staff',
]

// Branch manager: near-full org access, can approve loans and disbursements.
const BRANCH_MANAGER_PERMS: Permission[] = [
  'view_pipeline',
  'approve_loan',
  'reject_loan',
  'initiate_disbursement',
  'approve_disbursement',
  'view_reports',
  'view_audit_log',
  'view_collections',
  'run_eod',
]

// Loan officer / field agent: originates loans and disbursement requests.
const LOAN_OFFICER_PERMS: Permission[] = [
  'view_pipeline',
  'initiate_disbursement',
  'view_collections',
]

// Credit officer / approver: approves or rejects loans and disbursements.
const LOAN_APPROVER_PERMS: Permission[] = [
  'view_pipeline',
  'approve_loan',
  'reject_loan',
  'approve_disbursement',
]

// KYC reviewer: reviews application documents.
const KYC_REVIEWER_PERMS: Permission[] = ['view_pipeline']

// Reconciliation officer: accounting and reconciliation scope.
const RECONCILIATION_OFFICER_PERMS: Permission[] = [
  'view_reports',
  'view_collections',
]

// Compliance officer: audit and reporting oversight.
const COMPLIANCE_OFFICER_PERMS: Permission[] = [
  'view_reports',
  'view_audit_log',
  'view_collections',
  'run_eod',
]

// Customer support officer: collections and borrower-facing support.
const SUPPORT_OFFICER_PERMS: Permission[] = [
  'view_pipeline',
  'view_collections',
]

// Auditor: read-only oversight across pipeline, reports, audit log, collections.
const AUDITOR_PERMS: Permission[] = [
  'view_pipeline',
  'view_reports',
  'view_audit_log',
  'view_collections',
]

export const PERMISSION_MATRIX: Record<Role, Permission[]> = {
  customer: CUSTOMER_PERMS,
  mfb_admin: MFB_ADMIN_PERMS,
  branch_manager: BRANCH_MANAGER_PERMS,
  loan_officer: LOAN_OFFICER_PERMS,
  loan_approver: LOAN_APPROVER_PERMS,
  kyc_reviewer: KYC_REVIEWER_PERMS,
  reconciliation_officer: RECONCILIATION_OFFICER_PERMS,
  compliance_officer: COMPLIANCE_OFFICER_PERMS,
  support_officer: SUPPORT_OFFICER_PERMS,
  auditor: AUDITOR_PERMS,
}

// ---------------------------------------------------------------------------
// Permission checking
// ---------------------------------------------------------------------------

// True if a single role holds the given permission.
export function hasPermission(role: Role, permission: Permission): boolean {
  return PERMISSION_MATRIX[role]?.includes(permission) ?? false
}

// True if any of the user's roles holds the given permission.
export function hasAnyPermission(roles: Role[], permission: Permission): boolean {
  return roles.some((r) => hasPermission(r, permission))
}

// True if the user holds any one of the required roles.
export function hasAnyRole(userRoles: Role[], required: Role[]): boolean {
  return required.some((r) => userRoles.includes(r))
}

// True if the role is the borrower/customer role.
export function isBorrowerRole(role: Role): boolean {
  return role === 'customer'
}

// True if the role is a staff role (anything except customer).
export function isStaffRole(role: Role): boolean {
  return role !== 'customer'
}

// ---------------------------------------------------------------------------
// Route / action guards (client-side UX only)
// ---------------------------------------------------------------------------

// True if the user's roles satisfy the route requirements.
//   requiredRoles: any one of these roles grants entry.
//   requiredPermission: if given, the user must also hold this permission.
export function routeGuard(
  userRoles: Role[],
  requiredRoles: Role[],
  requiredPermission?: Permission
): boolean {
  if (!hasAnyRole(userRoles, requiredRoles)) return false
  if (requiredPermission && !hasAnyPermission(userRoles, requiredPermission)) return false
  return true
}

// ---------------------------------------------------------------------------
// Role labels (re-exported for convenience)
// ---------------------------------------------------------------------------

export { ROLE_LABELS } from '@/types/roles'
