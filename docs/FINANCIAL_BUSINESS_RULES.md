# Financial Business Rules — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (Kuje, Abuja, Nigeria — brand name to be confirmed with client)  
**Audit date:** 2026-11-28 (read-only)  
**Status:** Rules inferred from existing source + the master upgrade specification. **Pending client confirmation** for anything marked "to confirm". Real enforcement must be via Supabase RLS + secure RPC functions — never frontend-only logic.

## 1. Currency and Amounts

| Rule | Detail |
|---|---|
| Currency | Nigerian Naira (NGN) |
| Formatting | `formatNaira(value)` in `src/lib/format.ts` → Intl `en-NG` NGN |
| Monetary storage | Store amounts as integers (kobo/cents) or `numeric` — **client to confirm representation** |
| Monetary calculations | Backend/database RPC only; never rely on frontend-calculated balances |
| Rounding | Client to confirm rounding policy (half-up / banker's) |

## 2. Application Status Lifecycle

Statuses (from `src/types/status.ts`):

`new_application → initial_review → documents_required → kyc_review → credit_assessment → awaiting_approval → approved → ready_for_disbursement → active_loan → repayment_monitoring → completed`

Terminal/rejection statuses: `declined`, `cancelled`.  
Final statuses: `completed`, `declined`, `cancelled`.

Transitions:
- Only permitted transitions may be applied (transition matrix to be confirmed per product).
- Every transition recorded in `application_status_history` with `from_status`, `to_status`, `reason`, `changed_by`, timestamp.
- No transition directly into or out of final statuses except via explicit decision RPCs (`decide_application`).

## 3. Interest Calculation

Methods supported in `src/utils/loanCalculator.ts`: `flat`, `reducing_balance`.

Rules:
- Method is **per loan product**; client to confirm the default method and any product-specific overrides.
- Interest must be calculated server-side (RPC), never in the browser.
- Processing fee percent is an optional parameter — client to confirm fee policy.
- The calculator in `loanCalculator.ts` is client-side estimation only and must not drive disbursement amounts.

## 4. Payment Allocation (Waterfall)

**Implemented (Phase 3 — Repayment Management).** Server-side and enforced by the
`record_repayment` security-definer RPC (migration `0004_repayment_engine.sql`) —
never frontend-only logic.

When a repayment is posted, allocate in this order:

1. Penalties / late fees (oldest installment first)
2. Interest due (oldest installment first)
3. Principal due (oldest installment first)

Partial payments are allowed; allocation follows the waterfall strictly per
installment (oldest first). Any amount remaining after all installments are fully
covered is routed to `suspense_items` (never silently discarded). Allocation
entries are recorded in `repayment_allocations` with `allocation_order`,
`category`, and `amount_kobo`. Each repayment carries an idempotency key;
duplicate keys are rejected.

Repayment statuses: `pending` (online-provider, awaiting verified webhook /
enquiry), `processing`, `settled`, `reversed`. Online-provider payments are
**never** marked settled from a browser redirect; they transition to settled only
via verified webhook / enquiry confirmation.

## 5. Repayment Schedule Generation

**Implemented (Phase 3).** Generated server-side by the
`generate_repayment_schedule` security-definer RPC (org-scoped, requires
`auth.uid()`), strictly for active loan accounts backed by a settled disbursement.

- Methods: `flat` (level interest + level principal each period) and
  `reducing_balance` (annuity: `P * r / (1 - (1 + r)^-n)`).
- Frequencies: daily (365/yr), weekly (52/yr), biweekly (26/yr),
  monthly/custom (12/yr).
- Fields per installment: number, due date, principal due, interest due, penalty
  due, total due, amount paid, status.
- Installment statuses: `upcoming`, `due`, `overdue`, `paid`,
  `partially_paid`, `rescheduled`, `waived`.
- Idempotent: re-running regenerates installments for the same schedule.

## 6. Repayment Reversal

**Implemented (Phase 3).** The `reverse_repayment` security-definer RPC reverses
a `settled` repayment only and requires a non-empty reason (recorded in
`repayment_reversals`). Original payment and allocation history is preserved;
installment paid-down amounts and loan-account totals are restored. Suspense
items sourced from the reversed repayment are marked `reversed`. Repayments that
are `pending`, `processing`, `failed`, or already `reversed` cannot be reversed.

## 7. Suspense Items (Excess / Unallocated Payments)

**Implemented (Phase 3).** Any repayment amount remaining after the full waterfall
allocation is routed to `suspense_items` (status `open`, never silently
discarded). Suspense items are linked to the source repayment and channel, can
later be allocated / refunded / reversed, and are org-scoped via RLS.

## 8. Online Payment Safety

**Implemented (Phase 3).** Online-provider payments
(`channel = 'online_provider'`) are recorded as `pending` and require verified
webhook / enquiry confirmation before transitioning to `settled`. They are
**never** marked settled from a browser redirect. Frontend never trusts
calculated balances; all amounts are authoritative server-side via RPC + RLS.

## 9. Ledger Integrity (Accounting)

**Implemented (Phase 4 — Accounting & Reconciliation).** Enforced server-side via
`supabase/migrations/0005_accounting_and_reconciliation.sql` (secure RPCs + database
triggers + RLS) — never frontend-only logic.

| Rule | Detail |
|---|---|
| Double-entry | Every journal posting requires `total_debit_kobo = total_credit_kobo` (integer kobo). Unbalanced entries are rejected atomically inside `post_journal_entry`. |
| Zero-amount rejection | A journal with no debit or credit amount is rejected. |
| Immutability | Posted journal entries are never edited or deleted (database trigger `prevent_posted_journal_mutation` blocks all mutations on posted rows except the authorised posted→reversed transition). Posted ledger entries are likewise immutable (`prevent_posted_ledger_mutation`). |
| Correction | Corrections are made via authorised reversal entries only (`reverse_journal_entry` posts a mirrored debit↔credit entry and marks the original `reversed`; a non-empty reason is required). History is preserved. |
| Audit trail | Every entry references its source (disbursement/repayment/expense/adjustment/reversal/opening_balance) and author; idempotency keys prevent duplicate posting. |
| Backend validation | All amounts validated server-side; no frontend-trusted totals. |

## 10. Accounting & Reconciliation (Bank Statement Import & Reconciliation)

**Implemented (Phase 4).** Enforced server-side via `0005_accounting_and_reconciliation.sql` (secure RPCs + RLS) — discrepancies are investigated and resolved via authorised, traceable adjustments; never auto-corrected from an imported bank statement.

| Rule | Detail |
|---|---|
| Reconciliation batches | One batch per bank-statement import / reconciliation run; org-scoped; status `open` → `closed`. |
| Reconciliation lines | One line per bank-statement row (`bank_statement`) or internal record (`internal_record`); amounts in integer kobo; status `unmatched` → `matched` / `partially_matched`. |
| Matching | Bank lines matched to internal lines as `exact` or `partial`; match rows recorded in `recon_matches` with matched amount, match type, and actor. Both lines updated to matched/partially matched. |
| Exceptions | Discrepancies / duplicates / unmatched items recorded as `recon_exceptions` (status `open` → `resolved`); a non-empty resolution is required; exceptions are authorised and traceable (resolved by + resolved at). The source line is flagged `under_investigation` while open. |
| Batch completion | `complete_recon_batch` blocks completion while any line is unmatched or any exception is unresolved. Differences must be investigated, not auto-corrected. Only fully matched, fully resolved batches may be closed. |
| Org isolation | All recon tables (batches, lines, matches, exceptions) have RLS policies scoping access to the actor's active organisation memberships. |
| Idempotency | Posting / reconciliation operations carry idempotency keys; duplicates rejected. |

## 11. Payment Statuses


| Status | Meaning |
|---|---|
| Draft | Created, not yet submitted |
| Pending validation | Submitted, awaiting bank/payment confirmation |
| Awaiting approval | Requires maker-checker approval |
| Approved | Authorised for processing |
| Processing | In flight with payment provider |
| Settled | Funds confirmed delivered |
| Failed | Provider rejected; no funds moved |
| Reversed | Settled funds reversed via correction transaction |
| Requires investigation | Flagged by collections/compliance |

## 12. Collections & Recovery Activity (Phase 5 — Collections & EOD Processing)

**Implemented (Phase 5).** Enforced server-side via `supabase/migrations/0006_collections_and_eod.sql` (secure RPCs + RLS) — never frontend-only logic.

| Rule | Detail |
|---|---|
| Recovery activity logging | Every collections contact is recorded in `collections_logs` via the `record_collections_log` security-definer RPC: assignment id, contact date, channel (`phone`/`sms`/`whatsapp`/`email`/`visit`), outcome (standard vocabulary), optional summary, next action date, and follow-up date. A channel from the allowed set is required. |
| Contact channel | Only `phone`, `sms`, `whatsapp`, `email`, or `visit` are accepted; anything else is rejected by the RPC. |
| Outcome vocabulary | `contacted`, `promise_to_pay`, `partial_payment`, `full_payment`, `refused`, `no_answer`, `wrong_number`, `follow_up_required`, `escalated`. Enforced by a CHECK constraint on `collections_logs.outcome`. |
| Follow-up date | Optional `follow_up_date` on each collections log; drives the n8n reminder workflow (pending outbox events delivered by channel, then marked `sent`). |
| Org isolation | A recovery log may only be recorded for a `collections_assignments` row whose `org_id` matches an active membership of the calling user (`auth.uid()`). Cross-org access is rejected. |
| Collections assignments | Extend `collections_assignments` with `due_date`, `priority` (`low`/`medium`/`high`), and `dpd_bucket` (`current`/`1-30`/`31-60`/`61-90`/`90+`). DPD bucket is computed server-side (never trusted from the frontend). |
| Officer assignment | Assignments are org-scoped; only staff in the same active organisation as the assignment may view or act on it. No new `collections_officer` role — existing roles (`mfb_admin`, `branch_manager`, `loan_officer`, `compliance_officer`, `auditor`) access the Collections UI per the role matrix. |

## 13. Promise-to-Pay (Phase 5 — Collections & EOD Processing)

**Implemented (Phase 5).** Automatic payment comparison enforced by the `update_promise_to_pay_status` security-definer RPC (org-scoped, requires `auth.uid()`).

| Rule | Detail |
|---|---|
| Status vocabulary | `pending`, `fulfilled`, `partially_fulfilled`, `broken`, `cancelled`. Legacy `breached` values are normalised to `broken`. Enforced by a CHECK constraint on `promise_to_pay.status`. |
| Payment comparison | Compares `payment_amount_kobo` (paid by the promised date) against `promised_amount_kobo`: `>= promised` → `fulfilled`; `> 0` and `< promised` → `partially_fulfilled`; `0` and payment date after promised date → `broken`; otherwise `pending`. |
| Amounts | All monetary amounts are integer kobo. `paid_amount_kobo` must be zero or positive; negative values are rejected. |
| Audit trail | Every PTP status update is recorded in `audit_logs` with promised amount, paid amount, and resulting status. |
| Org isolation | A PTP may only be updated by an active member of the PTP's `org_id`. Cross-org access is rejected. |
| Reminders | Due PTPs drive the n8n PTP follow-up workflow (SMS reminder; PTPs still `pending` at/before their promised date are marked `broken`). |

## 14. End-of-Day Processing (Phase 5 — Collections & EOD Processing)

**Implemented (Phase 5).** EOD run enforced by the `run_eod_processing` security-definer RPC (org-scoped, requires `auth.uid()`, idempotent per `(org_id, processing_date)`).

| Rule | Detail |
|---|---|
| Idempotency | `run_eod_processing` requires an `idempotency_key`. A completed `eod_processing_log` for the same `(org_id, processing_date)` causes re-runs to return the existing log without reprocessing or duplicating snapshots/exceptions. |
| Daily portfolio snapshot | One `daily_portfolio_snapshots` row per `(org_id, processing_date)`: total loans, outstanding principal kobo, PAR 30/60/90 kobo buckets. |
| DPD / PAR buckets | Computed server-side from `loan_accounts` + `repayment_schedule` (instalments with `amount_paid < amount_due` and `due_date <= processing_date`). PAR 30/60/90 = outstanding principal of accounts with max DPD >= 30/60/90. Frontend never trusts calculated balances. |
| EOD exceptions | Raised per org per processing date: `par_90` (high severity) for loans 90+ days overdue; `broken_ptp` (medium severity) for promise-to-pays marked `broken` on/before the processing date. Exceptions are `open` until resolved/dismissed. |
| Org isolation | EOD may only be run for an `org_id` where the calling user has an active membership. Cross-org access is rejected. |
| Exception reporting | The n8n EOD exception reporting workflow fetches open `eod_exceptions` daily and sends a summary report to a configured recipient via a notification provider (all secrets server-side / env only). |
| Immutability of posted data | EOD processing writes snapshots, exceptions, and processing logs; it does not mutate posted journal/ledger entries or repayment allocations (Phase 4 integrity rules preserved). |

## 7. Maker-Checker Separation (Disbursements)

| Rule | Detail |
|---|---|
| Maker initiates | Loan officer creates disbursement request; cannot approve own request |
| Checker approves | `loan_approver`, `branch_manager`, or `mfb_admin` approves/rejects |
| Rejected request | No transfer; reason recorded |
| Amount change | New approval cycle required |
| Audit trail | Every initiation, approval, rejection, reversal recorded |
| Enforcement | Server-side RPC + RLS, not UI-only |

## 8. Ledger Integrity (Accounting)

| Rule | Detail |
|---|---|
| Double-entry | Every transaction: debits = credits |
| Immutability | Posted journal entries are never edited or deleted |
| Correction | Corrections made via reversal entries only |
| Audit trail | Every entry references source (repayment/disbursement/adjustment) and author |
| Backend validation | All amounts validated server-side; no frontend-trusted totals |

## 10. Payment Operations Safety

| Rule | Detail |
|---|---|
| Idempotency | Payment operations carry idempotency keys; duplicates rejected |
| Transaction references | Every payment stores provider reference + internal reference |
| Webhook signatures | Provider webhooks verified server-side before state change |
| Duplicate prevention | Same reference cannot be processed twice |
| Receipts | Payment receipts generated for settled transactions |

## 15. Reports & Analytics (Phase 6 — Reports & Analytics)

**Implemented (Phase 6).** Reporting enforced server-side via `supabase/migrations/0007_reports_and_analytics.sql` (read-only report views, secure RPCs, RLS policies) — never frontend-only logic. All report views are created with `create or replace view` and all RPCs are security-definer, org-scoped, require `auth.uid()`.

| Rule | Detail |
|---|---|
| Report types | `portfolio_summary`, `disbursement_report`, `repayment_collection_report`, `arrears_par_aging_report`, `financial_statement_summary`, `officer_branch_performance_report`. Each maps to a security-definer RPC returning rows over existing tables. |
| Filters | `date_from` / `date_to` (reporting window), `product_id`, `officer_id` / `maker_id`, `status`. Filters are applied server-side inside each RPC; the frontend sends filter parameters but never computes totals. |
| Reconciliation | Report totals reconcile strictly to the underlying `journal_entries` / `ledger_entries` / `loan_accounts` / `disbursements` / `repayments` / `repayment_allocations` tables. Financial statement debits = credits per journal. PAR buckets computed server-side from DPD; frontend never trusts calculated balances. |
| Org isolation | Each RPC scopes results to the calling user's active organisation memberships via `public.organization_members` (`user_id = auth.uid()`). Branch officers see branch/assigned scope; finance/management/executives see org scope. Cross-org access is rejected at the database level. |
| Read-only views | `vw_loan_portfolio_summary`, `vw_disbursement_report_rows`, `vw_repayment_report_rows` expose aggregated/report-level rows with RLS policies mirroring the org-isolation model. No write path exists through these views. |
| Export audit | Every report generation/export is logged via `log_report_generation` into `report_generation_logs` (report_type, parameters, status) plus `audit_logs` (action, entity_type, actor). Logs include `file_url` when a file is produced and `created_at` for the audit trail. |
| Export formats | CSV (`exportToCSV`) and printable HTML (`exportToHTML`) — no new dependencies; no hardcoded provider secrets. |
| Empty states | When no records match the filter combination, each RPC returns an empty set (not an error). The frontend renders an explicit empty state instead of fabricating metrics/sample dashboards/demo KPIs. |
| Idempotency | `log_report_generation` accepts parameters as `jsonb`; re-logging the same report type + parameters creates a new log entry (audit trail preserved). |

## 11. To Confirm with Client (Before Implementation)

1. Official brand name (CLOBANS vs CLOBAN FINANCE).
2. Monetary representation: integer kobo or `numeric`.
3. Interest method default per product (`flat` vs `reducing_balance`).
4. Processing fee policy and percentages.
5. Repayment waterfall ordering and partial-payment acceptance.
6. DPD buckets and PAR convention (threshold, numerator basis).
7. Maker-checker role assignment per branch.
8. Payment provider selection (Paystack / Flutterwave / Monnify / bank direct).
9. Notification channels: SMS, WhatsApp, email (provider TBD).
10. Org slug configuration: replace hardcoded `demo-mfb` with env-configurable org.

## 16. Role-Based Access Control & Security Hardening (Phase 7 — Role-Based Interfaces & Security Hardening)

**Implemented (Phase 7).** Enforced server-side via `supabase/migrations/0008_rbac_and_hardening.sql` (security-definer helper functions, RLS policies, audit triggers, immutability triggers) plus client-side UX guards in `src/services/security/rbac.ts` — real protection is RLS + database functions; frontend guards only hide/show UI.

### 16.1 Borrower / customer isolation

| Rule | Detail |
|---|---|
| Customer sees only own data | Borrowers/customers see only rows where `customer_id` maps back to their linked customer record via `organization_members.user_id = auth.uid()`. Applies to `customers`, `loan_accounts`, `repayment_schedule`, `repayments`. |
| No cross-borrower access | Even if a query omits a `customer_id` filter, RLS returns only the calling customer's rows — never another borrower's loans, repayments, or schedule. |
| No staff data exposure | Borrowers never see staff notes, underwriter comments, collections logs, other borrowers' data, or accounting/GL screens. Enforced by RLS on all tables; borrower portal routes are separate from staff routes. |

### 16.2 Staff role separation

| Rule | Detail |
|---|---|
| Role-based navigation | `STAFF_NAV` in `src/app/navigation.ts` filters sidebar items per role (`mfb_admin`, `branch_manager`, `loan_officer`, `loan_approver`, `kyc_reviewer`, `reconciliation_officer`, `compliance_officer`, `support_officer`, `auditor`). |
| Route guards | `ProtectedRoute` and `routeGuard()` (from `src/services/security/rbac.ts`) gate client-side route/action visibility per required roles and/or permissions. |
| Backend enforcement | Every RPC is security-definer, org-scoped, requires `auth.uid()`, and checks active `organization_members` membership + required role before acting. Cross-org access rejected at the database level. |
| Permission matrix | `PERMISSION_MATRIX: Record<Role, Permission[]>` defines per-role capabilities: `view_own_loans`, `view_pipeline`, `approve_loan`, `reject_loan`, `initiate_disbursement`, `approve_disbursement`, `view_reports`, `manage_roles`, `view_audit_log`, `view_collections`, `run_eod`, `manage_products`, `manage_staff`, plus borrower-specific `view_own_repayments`, `view_own_statements`, `initiate_payment`, `download_receipt`, `download_statement`. |

### 16.3 Maker-checker enforcement

| Rule | Detail |
|---|---|
| No self-approval | RPC `approve_disbursement` rejects `checker_id = maker_id` — the user who initiated a disbursement cannot approve it. |
| Checker roles | Approval requires `loan_approver`, `branch_manager`, or `mfb_admin` role in the same org. |
| Constraint | Migration 0002 `CHECK (maker_id is distinct from checker_id)` on `disbursements` remains in effect. |
| Server-side | Enforcement lives in the database RPC, not the UI — a user who bypasses the frontend guard still cannot self-approve. |

### 16.4 Auditability

| Rule | Detail |
|---|---|
| Sensitive actions audited | Role grant/revoke, loan decision, disbursement approval/rejection, repayment reversal, journal reversal, EOD run, report export — each writes an `audit_logs` entry with `org_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `new_values`, timestamp. |
| Immutable audit log | Database triggers prevent `UPDATE` and `DELETE` on `audit_logs`; entries are append-only. Corrections use new entries only. |
| Org-scoped audit | Audit entries are scoped to the actor's active organisation; platform admins (`platform_roles`) can view across orgs. |

### 16.5 Roles and permissions (from `src/types/roles.ts` + `src/services/security/rbac.ts`)

| Role | Borrower view | Pipeline | Approve loans | Disbursements | Reports | Manage roles | Audit log | Collections | EOD |
|---|---|---|---|---|---|---|---|---|---|
| `customer` | ✅ own only | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `mfb_admin` | ❌ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `branch_manager` | ❌ | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ |
| `loan_officer` | ❌ | ✅ | ❌ | initiate only | ❌ | ❌ | ❌ | ✅ | ❌ |
| `loan_approver` | ❌ | ✅ | ✅ | approve only | ❌ | ❌ | ❌ | ❌ | ❌ |
| `kyc_reviewer` | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| `reconciliation_officer` | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ | ❌ |
| `compliance_officer` | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ | ✅ | ✅ |
| `support_officer` | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ |
| `auditor` | ❌ | ✅ | ❌ | ❌ | ✅ | ❌ | ✅ | ✅ | ❌ |

- `mfb_admin` = system/platform administrator; full access across all orgs.
- Platform admin (`platform_roles` table) = cross-org super-admin flag checked via `mfb_is_platform_admin()`.
- All staff roles are org-scoped; a user can only act within organisations where they hold an active `organization_members` membership.

### 16.6 Security rules (master spec Sections 9, 14, 15, 16, 17)

- Borrower isolation enforced server-side via RLS — never frontend-only.
- Staff role separation via distinct navigation, route guards, action visibility, and backend RPC/RLS checks.
- Maker-checker: no single user can self-approve a disbursement they initiated.
- All RPCs are security-definer, org-scoped, require `auth.uid()`.
- Audit triggers write immutable `audit_logs` entries for all sensitive actions; UPDATE/DELETE on `audit_logs` blocked by triggers.
- PostgreSQL does **not** support `CREATE POLICY IF NOT EXISTS`; migration uses `DROP POLICY IF EXISTS ...; CREATE POLICY ...`.

