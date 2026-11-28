# Role & Permission Matrix — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Audit date:** 2026-11-28 (read-only)  
**Status:** Current state documented from source; proposed permissions for the six upgrade modules are **pending client approval**. Real enforcement must be via Supabase RLS + secure RPC functions — client-side route guards (`ProtectedRoute`) are UX-only and NOT verifiable as security controls.

## 1. Existing Roles (from `src/types/roles.ts`)

| Role | Scope | Source | Label |
|---|---|---|---|
| `mfb_admin` | Organization | `member_roles` | MFB Administrator |
| `branch_manager` | Organization | `member_roles` | Branch Manager |
| `loan_officer` | Organization | `member_roles` | Loan Officer |
| `loan_approver` | Organization | `member_roles` | Loan Approver |
| `kyc_reviewer` | Organization | `member_roles` | KYC Reviewer |
| `reconciliation_officer` | Organization | `member_roles` | Reconciliation Officer |
| `compliance_officer` | Organization | `member_roles` | Compliance Officer |
| `support_officer` | Organization | `member_roles` | Customer Support Officer |
| `auditor` | Organization | `member_roles` | Auditor / Read-Only Manager |
| `customer` | Organization | `member_roles` | Customer |
| Platform admin | Platform | `platform_roles` (separate table) | Platform Administrator |

Role loading: `AuthProvider.tsx` loads `organization_members` + `member_roles` (org-scoped) and `platform_roles` (platform-scoped); exposed via `useAuth()` as `hasRole()`, `isStaffSession()`, `isPlatformAdmin()`, `activeOrg`.

## 2. Current Route Access (from `src/App.tsx` and `src/app/navigation.ts`)

| Route | Guard | Roles (from `STAFF_NAV`) | Notes |
|---|---|---|---|
| `/staff` (Overview) | ProtectedRoute | all staff roles | Dashboard |
| `/staff/pipeline` | ProtectedRoute | mfb_admin, branch_manager, loan_officer, loan_approver, kyc_reviewer, auditor | Loan pipeline |
| `/staff/applications/:id` | ProtectedRoute | all staff roles (via layout) | Application detail, transitions, decide, simulate disbursement |
| `/staff/applications/:id/documents` | ProtectedRoute | all staff roles | Document accept/reject/replace + OCR |
| `/staff/applications/:id/assessment` | ProtectedRoute | all staff roles (via layout) | Credit assessment |
| `/staff/complaints` | ProtectedRoute | mfb_admin, branch_manager, support_officer, compliance_officer, auditor | Complaints board |
| `/staff/settings` | ProtectedRoute | mfb_admin | Loan products & rates (redirects `/staff/loan-types`) |
| `/staff/management` | ProtectedRoute | mfb_admin, auditor | Website content CMS |
| `/staff/audit` | ProtectedRoute | mfb_admin, branch_manager, compliance_officer, auditor | Audit trail |
| `/staff/profile` | ProtectedRoute | all staff roles | Profile + staff user management (admin section) |
| Public routes (`/apply`, `/track`, `/complaints`, ...) | None | Public | Customer-facing |

**Important:** `ProtectedRoute` is explicitly documented in source as UX-only. Real authorization is expected to be enforced by RLS + database functions — this cannot be verified from frontend source because no migration/RLS files exist in the repo.

## 3. Proposed Permission Groups (Master Spec Section 9.7)

| Permission | Intended holder(s) | Notes |
|---|---|---|
| `manage_organisation` | mfb_admin | Organisation settings |
| `manage_staff` | mfb_admin | Staff accounts via `manage-staff-user` edge function |
| `view_all_loans` | mfb_admin, branch_manager, auditor | Cross-org application visibility |
| `manage_applications` | loan_officer, loan_approver, branch_manager | Create/edit applications within assignment |
| `review_kyc` | kyc_reviewer, loan_officer | Document review, KYC |
| `perform_credit_assessment` | loan_officer, loan_approver | Credit scoring submission |
| `initiate_disbursement` | loan_officer | Maker: create disbursement requests |
| `approve_disbursement` | loan_approver, branch_manager, mfb_admin | Checker: approve/reject disbursement; cannot approve own request |
| `manage_repayments` | loan_officer, branch_manager, mfb_admin | Record repayments, view schedules |
| `manage_collections` | collections officer (new role or mapped to support/compliance) | Assigned overdue accounts only |
| `manage_accounting` | accountant (new role or mapped to reconciliation_officer) | Ledger, chart of accounts, income/expense |
| `perform_reconciliation` | reconciliation_officer | Bank statement import, matching |
| `view_management_reports` | mfb_admin, branch_manager, auditor | Portfolio, PAR, profitability |
| `manage_loan_products` | mfb_admin | Products and rates |
| `view_own_loan` | customer | Borrower portal: own loans only |

## 4. Proposed Role Mapping for the Six Modules

| Module | Super Admin / MD | Loan Officer | Collections Agent | Accountant | Borrower |
|---|---|---|---|---|---|
| Disbursement | Oversight, approve_disbursement | initiate_disbursement (maker only) | — | View records | View own disbursement status |
| Repayment | View all | manage_repayments | — | manage_accounting / posting view | Make repayment, view own schedule |
| Collections | Assign officers, monitor | — | manage_collections (assigned only) | — | — |
| Accounting | View reports | — | — | Full accounting access | — |
| Reports | All reports | Own performance | — | Accounting reports | — |
| Borrower portal | — | — | — | — | view_own_loan |

## 5. Maker-Checker Rules (Disbursement)

- The maker (loan officer who initiates) **cannot** approve their own disbursement request.
- Only authorised roles (`approve_disbursement`) can approve.
- A rejected request must not trigger a transfer.
- A changed payment amount requires a new approval cycle.
- Approved requests must be protected against unauthorised modification.
- Every action recorded in audit tables.

## 6. Database-Enforced Role & Permission Layer (Phase 1)

Migration `supabase/migrations/0002_core_banking_foundation.sql` adds the following server-side controls (migration written; not yet applied to live DB):

| Object | Purpose |
|---|---|
| `role_permissions(role, permission, org_id?)` | Permission grants per role; `org_id` null = platform-level permission |
| `mfb_has_role(p_user_id, p_role)` | SQL helper: true if user holds the given org-scoped role |
| `mfb_is_platform_admin(p_user_id)` | SQL helper: true if user holds a platform role |
| RLS enabled on all 24 new tables + all baseline tables | Row-level isolation enforced by Postgres, not by React route guards |
| Policy `borrower_own_customer_rows` on `customers` | Customers see only their own row (`auth.uid() = id`) |
| Policy `staff_org_isolation_template` on `disbursements` | Staff see only rows in orgs where they are a member (template to extend per table) |
| Policy `provider_configs_read_staff` on `payment_provider_configs` | Authenticated staff read non-secret provider metadata only |
| `CHECK (maker_id is distinct from checker_id)` on `disbursements` | Maker cannot approve their own disbursement — enforced in the database |

The maker-checker rules in Section 5 are thus enforceable at the RPC/DB layer rather than UI-only. Client-side route guards (`ProtectedRoute`) remain UX-only.

## 7. Enforcement Principles

- Server-side enforcement through RLS and secure functions; never rely on React route guards alone.
- Borrowers must never access another borrower's records (org + row-level isolation).
- Collections agents access only assigned accounts per role and assignment rules.
- Accountants must not alter original loan approval decisions.
- Maker-checker separation enforced in the database/RPC layer, not only in the UI.
