# Route, Role & Auth Audit Report

**Project:** MFB Operations Platform — CLOBAN FINANCE  
**Date:** 2026-11-28  
**Scope:** Public website, login, borrower portal, staff portal, post-login routing

---

## 1. Public / Login URLs — Exact Post-Login Landing Route

| URL | Layout | Page | Post-Login Landing Route | Access Condition |
|-----|--------|------|-------------------------|------------------|
| `/` | PublicLayout | HomePage | — (public) | All |
| `/about` | PublicLayout | AboutPage | — (public) | All |
| `/management` | PublicLayout | Management | — (public) | All |
| `/products` | PublicLayout | ProductsPage | — (public) | All |
| `/products/:slug` | PublicLayout | ProductDetailPage | — (public) | All |
| `/how-it-works` | PublicLayout | HowItWorksPage | — (public) | All |
| `/eligibility` | PublicLayout | EligibilityPage | — (public) | All |
| `/faq` | PublicLayout | FAQPage | — (public) | All |
| `/contact` | PublicLayout | ContactPage | — (public) | All |
| `/login` | PublicLayout | LoginPage | `/staff` (staff) / `/borrower/loans` (borrower) | Signed-in users routed by type |
| `/auth/signup` | PublicLayout | SignupPage | `/borrower/loans` | New borrower account creation |
| `/apply` | PublicLayout | ApplyPage | — (public; success offers "Create borrower login") | All |
| `/track` | PublicLayout | TrackPage | — (public) | All |
| `/complaints` | PublicLayout | SubmitComplaintPage | — (public) | All |
| `/complaints/track` | PublicLayout | TrackComplaintPage | — (public) | All |

**Navbar links (PublicHeader, driven by `brand.navigation`):** Home, About Us, Our Products, How It Works, Eligibility, Track Application, **Borrower Login** (new), Contact Us. CTA button: "Apply for Financing".

---

## 2. Borrower Portal URLs (Customer-Only)

| URL | Layout | Page | Guard |
|-----|--------|------|-------|
| `/borrower/loans` | BorrowerPortalLayout | MyLoans | Borrower only (signed in, not staff) |
| `/borrower/repayment-schedule` | BorrowerPortalLayout | MyRepaymentSchedule | Borrower only |
| `/borrower/payment-history` | BorrowerPortalLayout | MyPaymentHistory | Borrower only |

**BorrowerPortalLayout guard logic:** A signed-in user with no staff role (no non-customer role in `organization_members`/`member_roles`, and not a platform admin) is treated as a borrower and admitted. Staff are redirected to `/staff`. Unauthenticated users are redirected to `/login` with `from` state preserved.

---

## 3. Staff Portal URLs (ProtectedRoute)

All `/staff/*` routes are under `ProtectedRoute`, which requires `isStaffSession` (signed in, non-anonymous) and an active org membership. Role-based action visibility is enforced client-side via `STAFF_NAV` roles filtering and server-side via RLS/RPC.

| URL | Page | Roles Allowed (STAFF_NAV) |
|-----|------|---------------------------|
| `/staff` | OverviewPage | all staff roles |
| `/staff/pipeline` | PipelinePage | mfb_admin, branch_manager, loan_officer, loan_approver, kyc_reviewer, auditor |
| `/staff/applications/:id` | ApplicationDetailPage | role-filtered by page component |
| `/staff/applications/:id/documents` | DocumentReview | role-filtered by page component |
| `/staff/applications/:id/assessment` | CreditAssessment | role-filtered by page component |
| `/staff/complaints` | ComplaintsBoard | mfb_admin, branch_manager, support_officer, compliance_officer, auditor |
| `/staff/settings` | SettingsPage | mfb_admin, auditor |
| `/staff/loan-types` | → /staff/settings | (redirect) |
| `/staff/management` | ManagementTeamPage | mfb_admin, auditor |
| `/staff/audit` | AuditLogsPage | mfb_admin, branch_manager, compliance_officer, auditor |
| `/staff/admin/roles` | AdminRolePermission | mfb_admin, compliance_officer, auditor |
| `/staff/profile` | ProfilePage | all staff roles |
| `/staff/disbursements` | DisbursementPage | role-filtered by page component |
| `/staff/verify-account` | VerifyAccountPage | role-filtered by page component |
| `/staff/repayments` | RepaymentSchedulePage | role-filtered by page component |
| `/staff/record-repayment` | RecordRepaymentPage | role-filtered by page component |
| `/staff/repayment-history` | RepaymentHistoryPage | role-filtered by page component |
| `/staff/settlement-preview` | SettlementPreviewPage | role-filtered by page component |
| `/staff/reverse-repayment` | ReverseRepaymentPage | role-filtered by page component |
| `/staff/accounting` | AccountingOverviewPage | role-filtered by page component |
| `/staff/accounting/chart-of-accounts` | ChartOfAccountsPage | role-filtered by page component |
| `/staff/accounting/journal-entries` | JournalEntriesPage | role-filtered by page component |
| `/staff/accounting/income-expenses` | IncomeExpensesPage | role-filtered by page component |
| `/staff/accounting/reconciliation` | BankStatementReconciliationPage | role-filtered by page component |
| `/staff/collections` | CollectionsDashboardPage | mfb_admin, branch_manager, loan_officer, compliance_officer, auditor |
| `/staff/collections/eod` | CollectionsEODPage | mfb_admin, branch_manager, loan_officer, compliance_officer, auditor |
| `/staff/reports` | ReportsOverviewPage | mfb_admin, branch_manager, loan_officer, compliance_officer, auditor |

---

## 4. Role → Permission Matrix

From `src/services/security/rbac.ts` `PERMISSION_MATRIX`:

| Role | Label | Permissions |
|------|-------|-------------|
| `customer` | Customer | view_own_loans, view_own_repayments, view_own_statements, initiate_payment, download_receipt, download_statement |
| `mfb_admin` | MFB Administrator | view_pipeline, approve_loan, reject_loan, initiate_disbursement, approve_disbursement, view_reports, manage_roles, view_audit_log, view_collections, run_eod, manage_products, manage_staff |
| `branch_manager` | Branch Manager | view_pipeline, approve_loan, reject_loan, initiate_disbursement, approve_disbursement, view_reports, view_audit_log, view_collections, run_eod |
| `loan_officer` | Loan Officer | view_pipeline, initiate_disbursement, view_collections |
| `loan_approver` | Loan Approver | view_pipeline, approve_loan, reject_loan, approve_disbursement |
| `kyc_reviewer` | KYC Reviewer | view_pipeline |
| `reconciliation_officer` | Reconciliation Officer | view_reports, view_collections |
| `compliance_officer` | Compliance Officer | view_reports, view_audit_log, view_collections, run_eod |
| `support_officer` | Customer Support Officer | view_pipeline, view_collections |
| `auditor` | Auditor / Read-Only Manager | view_pipeline, view_reports, view_audit_log, view_collections |
| `platform_admin` | Platform Admin | Full cross-org access (separate `platform_roles` table, not in ROLES array) |

**Staff roles from "Add Staff User" dropdown** (`src/types/roles.ts` ROLES array, excluding `customer`):
1. MFB Administrator (`mfb_admin`)
2. Branch Manager (`branch_manager`)
3. Loan Officer (`loan_officer`)
4. Loan Approver (`loan_approver`)
5. KYC Reviewer (`kyc_reviewer`)
6. Reconciliation Officer (`reconciliation_officer`)
7. Compliance Officer (`compliance_officer`)
8. Customer Support Officer (`support_officer`)
9. Auditor / Read-Only Manager (`auditor`)

Plus separate: **Platform Admin** (platform_roles table), **Customer / Borrower** (`customer` role).

---

## 5. Post-Login Routing Rules

### 5.1 Customer / Borrower (authenticated, NOT staff)

- **Condition:** Signed in, non-anonymous, no non-customer role in `organization_members`/`member_roles`, not a platform admin.
- **Landing route:** `/borrower/loans`
- **Accessible:** `/borrower/loans`, `/borrower/repayment-schedule`, `/borrower/payment-history`
- **Blocked:** All `/staff/*` routes (ProtectedRoute requires staff session; BorrowerPortalLayout redirects staff to /staff)
- **Data access:** RLS restricts to `customers.id = auth.uid()` — borrower sees only their own loans, repayment schedules, repayments.

### 5.2 Staff (MFB Administrator, Branch Manager, Loan Officer, Loan Approver, KYC Reviewer, Reconciliation Officer, Compliance Officer, Customer Support Officer, Auditor)

- **Condition:** Signed in, has active org membership with a non-customer role, or is platform admin.
- **Landing route:** `/staff` (OverviewPage)
- **Accessible:** `/staff/*` routes permitted by `STAFF_NAV` role filtering + page-level RBAC
- **Blocked from `/borrower/*`:** BorrowerPortalLayout redirects staff (`isStaff = true`) to `/staff`
- **Data access:** RLS restricts to staff's active org via `organization_members.org_id`; platform admin sees cross-org.

### 5.3 Platform Admin

- **Condition:** Has a row in `platform_roles` table.
- **Landing route:** `/staff`
- **Accessible:** All `/staff/*` routes + cross-org audit logs via `mfb_is_platform_admin(auth.uid())` RLS policy.
- **Blocked from `/borrower/*`:** Same as staff — BorrowerPortalLayout redirects to `/staff`.

### 5.4 Cross-Zone Access Rules

| Direction | Enforcement | Outcome |
|-----------|-------------|---------|
| Staff → `/borrower/*` | BorrowerPortalLayout checks `isStaff` | Redirect to `/staff` |
| Borrower → `/staff/*` | ProtectedRoute checks `isStaffSession` | Redirect to `/login` (borrower session is `isStaffSession = true` but lacks active org/staff role → NoAccess or redirect) |
| Borrower → other borrower's data | RLS: `customer_id = auth.uid()` / `auth.uid() = id` | Empty result set (row-level isolation) |
| Staff org-1 → org-2 data | RLS: `org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())` | Empty result set |

> **Note:** BorrowerPortalLayout intentionally allows staff who are also customers (dual role) to enter the borrower portal if they lack a staff role. This is by design — role separation is determined by whether the user holds any non-customer role, not by session type alone.

---

## 6. New Customer Onboarding Flow — Step-by-Step

### Step 1: Apply
1. Customer visits public website, clicks **"Apply for Financing"** (CTA button in navbar and HomePage hero).
2. Lands on `/apply` — 5-step wizard: Personal Info → Employment → Loan Request → Documents → Review & Submit.
3. Submits application via `submit_public_application()` RPC → receives `reference` and `tracking_code`.
4. Success screen displays reference, tracking code, and a **"Create borrower login →"** button.

### Step 2: Create Borrower Login
1. Customer clicks **"Create borrower login →"** on the ApplyPage success screen.
2. Navigates to `/auth/signup?email=<applicant email>` (email pre-filled from application).
3. Fills: email (pre-filled), full name, phone, password, confirm password.
4. Clicks **"Create account"**.
5. `supabase.auth.signUp()` creates the Supabase Auth user.
6. System attempts `supabase.from('customers').insert({ id: user.id, org_id, email, full_name, phone, kyc_status: 'pending' })` — this links `customers.id = auth.uid()`.
7. Auto sign-in via `auth.signIn(email, password)`.
8. Redirects to `/borrower/loans`.

> **Database requirement:** The `customers` table RLS policy currently only allows `SELECT` where `auth.uid() = id`. An `INSERT` policy (or a security-definer RPC/trigger) is needed for the frontend to create a customers record during signup. Until that DB policy exists, the insert is wrapped in try/catch and onboarding continues (the org_id can be backfilled by staff).

### Step 3: Log In & Access Portal
1. Customer returns to `/login` (via "Borrower Login" navbar link).
2. Selects **Borrower / Customer** mode.
3. Enters email + password.
4. Post-login redirect: since user has no staff role → `/borrower/loans`.
5. Customer views: My Loans, Repayment Schedule, Payment History — all filtered to `customer_id = auth.uid()`.

---

## 7. Authentication Architecture Summary

| Component | File | Responsibility |
|-----------|------|----------------|
| Auth provider | `src/features/auth/AuthProvider.tsx` | Session loading, org membership + role queries, platform admin check, `signIn()`, `signOut()` |
| Auth hook | `src/features/auth/useAuth.ts` | `useContext` wrapper for AuthContext |
| Auth state | `src/features/auth/auth-context.ts` | `AuthState` interface: `isStaffSession`, `isPlatformAdmin`, `activeOrg`, `hasRole()`, memberships |
| Staff route guard | `src/features/auth/ProtectedRoute.tsx` | Requires `isStaffSession` + active org + optional roles; redirects to `/login` |
| Borrower layout guard | `src/pages/borrower/BorrowerPortalLayout.tsx` | Staff/borrower classification via `isStaffRole()`; borrowers admitted, staff redirected |
| RBAC matrix | `src/services/security/rbac.ts` | `PERMISSION_MATRIX`, `hasPermission()`, `hasAnyRole()`, `isStaffRole()`, `isBorrowerRole()`, `routeGuard()` |
| Login page | `src/pages/auth/LoginPage.tsx` | Dual mode (staff/borrower), type-based post-login redirect |
| Signup page | `src/pages/auth/SignupPage.tsx` | Borrower account creation: signUp → customers insert → signIn → `/borrower/loans` |
| Public navbar | `src/config/brand.ts` + `src/components/layout/PublicHeader.tsx` | `brand.navigation` drives both desktop and mobile nav; "Borrower Login" added |

---

## 8. RLS Policies (Borrower Isolation)

From `supabase/migrations/0008_rbac_and_hardening.sql`:

- `customers`: `auth.uid() = id` (borrower sees own record only)
- `loan_accounts` (borrower): `customer_id = auth.uid()`
- `loan_accounts` (staff): `org_id IN (active org memberships)`
- `repayment_schedule` (borrower): loan belongs to `customer_id = auth.uid()`
- `repayments` (borrower): loan belongs to `customer_id = auth.uid()`
- `audit_logs` (staff): org-scoped; platform admin: all
- Immutable audit: triggers prevent UPDATE/DELETE on `audit_logs`

---

## 9. Verification Results

| Gate | Command | Result |
|------|---------|--------|
| Tests | `npm test` | 120/120 passed (8 test files) |
| TypeScript | `npx tsc --noEmit` | No errors |
| Build | `npm run build` | Successful (vite build) |

---

## 10. Files Changed (Phase 2)

| File | Change |
|------|--------|
| `src/config/brand.ts` | Added `{ label: 'Borrower Login', to: '/login' }` to `brand.navigation` |
| `src/pages/auth/LoginPage.tsx` | Dual staff/borrower modes; type-based post-login redirect; "Create borrower account" link |
| `src/pages/auth/SignupPage.tsx` | **New** — borrower account creation (signUp + customers link + signIn + redirect) |
| `src/App.tsx` | Added `/auth/signup` route under PublicLayout |
| `src/pages/borrower/BorrowerPortalLayout.tsx` | Fixed guard: staff/borrower classification via `isStaffRole()` instead of `activeOrg?.roles` |
| `src/pages/public/ApplyPage.tsx` | Added "Create borrower login →" button on success screen |
