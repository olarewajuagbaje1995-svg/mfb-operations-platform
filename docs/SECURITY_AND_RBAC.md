# Security & RBAC — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (Kuje, Abuja, Nigeria — brand name to be confirmed with client)  
**Date:** 2026-11-28  
**Phase:** 7 — Role-Based Interfaces & Security Hardening  
**Status:** Complete — sandbox/mock mode; no production API keys required.

## Purpose

This document consolidates the platform's role-based access control (RBAC) model, borrower isolation rules, staff role boundaries, maker-checker enforcement, and auditability guarantees. Real protection is **Row Level Security (RLS) + secure server-side RPC functions** — never frontend-only logic. Client-side helpers (`src/services/security/rbac.ts`) are UX-only: they hide/show navigation and action buttons, but a user who bypasses them still gets no data from the database.

## 1. Roles

Roles are defined in `src/types/roles.ts` (`ROLES` array, `Role` type, `ROLE_LABELS`).

| Role | Meaning |
|---|---|
| `customer` | Borrower / customer. Sees only their own loans, repayment schedule, payment history, statements. |
| `mfb_admin` | System / platform administrator. Full access across all orgs. |
| `branch_manager` | Near-full org access; can approve loans and disbursements. |
| `loan_officer` | Field agent / originator. Views pipeline, initiates disbursement requests. |
| `loan_approver` | Credit officer. Approves or rejects loans and disbursements. |
| `kyc_reviewer` | Reviews application documents. Views pipeline only. |
| `reconciliation_officer` | Accounting and reconciliation scope. |
| `compliance_officer` | Audit and reporting oversight. |
| `support_officer` | Collections and borrower-facing support. |
| `auditor` | Read-only oversight across pipeline, reports, audit log, collections. |

## 2. Permission matrix

Defined in `src/services/security/rbac.ts` as `PERMISSION_MATRIX: Record<Role, Permission[]>`.

| Permission | customer | mfb_admin | branch_manager | loan_officer | loan_approver | kyc_reviewer | reconciliation_officer | compliance_officer | support_officer | auditor |
|---|---|---|---|---|---|---|---|---|---|---|
| view_own_loans | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| view_own_repayments | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| view_own_statements | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| initiate_payment | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| download_receipt | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| download_statement | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| view_pipeline | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ✅ | ✅ |
| approve_loan | ❌ | ✅ | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| reject_loan | ❌ | ✅ | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| initiate_disbursement | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| approve_disbursement | ❌ | ✅ | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| view_reports | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ✅ |
| manage_roles | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| view_audit_log | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ |
| view_collections | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ | ✅ | ✅ | ✅ | ✅ |
| run_eod | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ |
| manage_products | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| manage_staff | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

### Client-side helpers (UX only)

| Helper | Purpose |
|---|---|
| `hasPermission(role, permission)` | True if a single role holds the given permission. |
| `hasAnyPermission(roles, permission)` | True if any of the user's roles holds the permission. |
| `hasAnyRole(userRoles, required)` | True if the user holds any one of the required roles. |
| `isBorrowerRole(role)` | True for `customer`. |
| `isStaffRole(role)` | True for all staff roles (anything except `customer`). |
| `routeGuard(userRoles, requiredRoles, requiredPermission?)` | True if roles satisfy route requirements (any required role + optional permission). |

## 3. Borrower / customer isolation

Enforced server-side via RLS on `customers`, `loan_accounts`, `repayment_schedule`, `repayments`.

| Rule | Detail |
|---|---|
| Customer sees only own data | RLS returns only rows where `customer_id` maps to the calling user's linked customer record (`organization_members.user_id = auth.uid()`). |
| No cross-borrower access | Even if a query omits a `customer_id` filter, RLS returns only the calling customer's rows — never another borrower's loans, repayments, or schedule. |
| No staff data exposure | Borrowers never see staff notes, underwriter comments, collections logs, accounting/GL data. Enforced by RLS on all tables; borrower portal routes are separate from staff routes. |

### Borrower portal layout

`src/pages/borrower/BorrowerPortalLayout.tsx` — guard shell:
- Customer (borrower) → borrower portal routes (`/borrower/loans`, `/borrower/repayment-schedule`, `/borrower/payment-history`)
- Staff → redirected to `/staff`
- Unauthenticated → redirected to `/login`

### Borrower portal pages

| Page | Route | Data source (RLS-filtered) |
|---|---|---|
| MyLoans | `/borrower/loans` | `loan_accounts` where `customer_id = auth.uid()` |
| MyRepaymentSchedule | `/borrower/repayment-schedule` | `repayment_schedule` for the borrower's loans |
| MyPaymentHistory | `/borrower/payment-history` | `repayments` for the borrower's loans |

## 4. Staff role separation

| Layer | Mechanism |
|---|---|
| Navigation | `STAFF_NAV` in `src/app/navigation.ts` filters sidebar items per role. |
| Routes | `ProtectedRoute` + `routeGuard()` gate route/action visibility per required roles/permissions. |
| Backend | Every RPC is security-definer, org-scoped, requires `auth.uid()`, checks active `organization_members` membership + required role. Cross-org access rejected at the database level. |

### Org scoping

All staff tables are org-scoped via `public.organization_members` (`user_id = auth.uid()`, `status = 'active'`). A user can only act within organisations where they hold an active membership.

## 5. Maker-checker enforcement

| Rule | Detail |
|---|---|
| No self-approval | RPC `approve_disbursement` rejects `checker_id = maker_id` — the user who initiated a disbursement cannot approve it. |
| Checker roles | Approval requires `loan_approver`, `branch_manager`, or `mfb_admin` role in the same org. |
| Database constraint | Migration 0002 `CHECK (maker_id is distinct from checker_id)` on `disbursements`. |
| Server-side | Enforcement lives in the database RPC, not the UI. |

## 6. Auditability

| Rule | Detail |
|---|---|
| Sensitive actions audited | Role grant/revoke, loan decision, disbursement approval/rejection, repayment reversal, journal reversal, EOD run, report export — each writes an `audit_logs` entry with `org_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `new_values`, timestamp. |
| Immutable audit log | Database triggers prevent `UPDATE` and `DELETE` on `audit_logs`; entries are append-only. Corrections use new entries only. |
| Org-scoped audit | Audit entries scoped to the actor's active organisation; platform admins (`platform_roles`) can view across orgs via `mfb_is_platform_admin()`. |

### Audited actions

- Role grant / revoke (AdminRolePermission UI → `audit_logs`)
- Loan decision (`decide_application`)
- Disbursement approval / rejection
- Repayment reversal
- Journal reversal (`reverse_journal_entry`)
- EOD run (`run_eod_processing`)
- Report export (`log_report_generation`)

## 7. Row Level Security (RLS) policy summary

Migration `supabase/migrations/0008_rbac_and_hardening.sql` uses the `DROP POLICY IF EXISTS ...; CREATE POLICY ...` pattern (PostgreSQL lacks `CREATE POLICY IF NOT EXISTS`).

| Table | Policy name | Effect |
|---|---|---|
| `customers` | borrower_isolation_customers | Customer sees only their own row |
| `loan_accounts` | borrower_isolation_loan_accounts | Borrower sees only `customer_id = auth.uid()` rows |
| `repayment_schedule` | borrower_isolation_repayment_schedule | Borrower sees schedule rows for their loans |
| `repayments` | borrower_isolation_repayments | Borrower sees repayment rows for their loans |
| `audit_logs` | staff_org_isolation_audit_logs | Org-scoped via `organization_members` |
| `disbursements` | staff_org_isolation_disbursements | Org-scoped via `organization_members` |

### Security-definer helper functions

| Function | Params | Returns | Purpose |
|---|---|---|---|
| `mfb_has_role_in_org` | `p_user_id uuid, p_org_id uuid, p_role text` | boolean | Checks `member_roles` + `organization_members` (active membership) for role membership in an org |
| `mfb_is_platform_admin` | `p_user_id uuid` | boolean | Checks `platform_roles` for platform admin flag |

### Immutable audit

Triggers prevent `UPDATE` and `DELETE` on `audit_logs`. Posted entries are append-only; corrections use new entries only.

## 8. Live-schema alignment

All checks and policies use actual live column names (project `ddplmqbamnegfkseikei`):

- `organization_members` — `org_id` (NOT `organization_id`), `user_id`, `status`; active membership filter `status = 'active'`
- `member_roles` — `org_id`, `user_id`, `role`
- `platform_roles` — `user_id`, `role`
- `customers` — `id`, `org_id`, `customer_id`, `customer_number`, `kyc_status`, `full_name`, `phone`, `email`
- `loan_accounts` — `id`, `org_id`, `customer_id`, `loan_ref`, `status`, `amount_outstanding_kobo`, `total_paid_kobo`
- `repayment_schedule` — `id`, `org_id`, `loan_account_id`, `instalment_no`, `due_date`, `amount_due`, `amount_paid`, `status`
- `repayments` — `id`, `org_id`, `loan_account_id`, `repayment_ref`, `payment_date`, `amount_kobo`, `method`, `status`
- `disbursements` — `id`, `org_id`, `disbursement_ref`, `amount_kobo`, `status`, `maker_id`, `checker_id`
- `audit_logs` — `id`, `org_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `old_values`, `new_values`, `created_at`

## 9. Files

| File | Purpose |
|---|---|
| `supabase/migrations/0008_rbac_and_hardening.sql` | Security-definer helpers, RLS policies, maker-checker RPC enforcement, audit triggers, immutability triggers |
| `src/services/security/rbac.ts` | Permission matrix + guards (`hasPermission`, `hasAnyPermission`, `hasAnyRole`, `isBorrowerRole`, `isStaffRole`, `routeGuard`) |
| `src/pages/borrower/BorrowerPortalLayout.tsx` | Borrower-only layout guard |
| `src/pages/borrower/MyLoans.tsx` | Borrower's own loan accounts |
| `src/pages/borrower/MyRepaymentSchedule.tsx` | Borrower's repayment schedule |
| `src/pages/borrower/MyPaymentHistory.tsx` | Borrower's repayment history |
| `src/pages/staff/AdminRolePermission.tsx` | Role × permission matrix + grant/revoke + audit trail |
| `src/App.tsx` | Borrower portal routes + `/staff/admin/roles` route |
| `src/app/navigation.ts` | Admin/Roles nav item (restricted to `mfb_admin`, `compliance_officer`, `auditor`) |
