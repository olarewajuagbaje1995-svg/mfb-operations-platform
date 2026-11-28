# Database Schema — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Database:** Supabase (PostgreSQL) — linked project `oocarjloqtepkecthuur` (`supabase/.temp/linked-project.json`)  
**Audit date:** 2026-11-28 (read-only)  
**Status:** Schema below is **REVERSE-ENGINEERED from frontend queries** and is **NOT VERIFIED** against the live database for RLS-protected tables. Migration DDL files now exist (`supabase/migrations/0001_baseline_existing_schema.sql`, `supabase/migrations/0002_core_banking_foundation.sql`) but have **not been applied to the live production database** (Supabase CLI unavailable; apply manually via Supabase SQL Editor). Column names, types, constraints, and RLS policies must be confirmed against the live Supabase project before any schema change.

> **Rule:** Do not make undocumented production database changes. Every schema change must have a migration file (see Phase 1 plan).

---

## 1. Inferred Core Tables (NOT VERIFIED)

| Table | Inferred columns | Referenced by |
|---|---|---|
| `organizations` | `id` uuid PK, `name` text, `slug` text unique, `created_at` timestamptz | Org-scoped queries; `get_public_org` RPC |
| `organization_members` | `id` uuid PK, `organization_id` uuid FK → organizations, `user_id` uuid FK → auth.users, `created_at` timestamptz, `status` text | `AuthProvider` membership loading |
| `member_roles` | `id` uuid PK, `organization_id` uuid FK, `user_id` uuid FK, `role` text (CHECK constraint matches `ROLES` in `src/types/roles.ts`), `created_at` timestamptz | Role loading; `hasRole()`; `manage-staff-user` edge function |
| `platform_roles` | `id` uuid PK, `user_id` uuid FK → auth.users, `role` text, `created_at` timestamptz | `isPlatformAdmin()` |
| `customers` | `id` uuid PK, `org_id` uuid FK, `customer_number` text, `kyc_status` text, `full_name` text, `phone` text, `email` text, `created_at` timestamptz | `getApplicationDetails` join (`customers (customer_number, kyc_status)`) |
| `loan_types` | `id` uuid PK, `org_id` uuid FK, `name` text, `code` text, `created_at` timestamptz | `SettingsPage`, `LoanTypesPage` |
| `loan_products` | `id` uuid PK, `org_id` uuid FK, `code` text, `name` text, `category` text, `description` text, `eligibility_notes` text, `min_amount` numeric, `max_amount` numeric, `min_term_months` int, `max_term_months` int, `annual_interest_pct` numeric, `interest_method` text (`flat` \| `reducing_balance`), `fee_pct` numeric, `is_active` boolean, `created_at` timestamptz | `SettingsPage` CRUD; `getAdminProducts`; `toggleProductStatus`; `createLoanProduct`; public `ProductsPage` |
| `loan_applications` | `id` uuid PK, `reference` text, `org_id` uuid FK, `status` text, `full_name` text, `phone` text, `email` text, `address` text, `customer_type` text, `employer_or_business` text, `monthly_income` numeric, `monthly_expenses` numeric, `loan_product_id`/`product_id` uuid FK (inferred), `customer_id` uuid FK (inferred), `requested_amount` numeric, `requested_term_months` int, `purpose` text, `assigned_officer_id` uuid FK → auth.users (nullable), `submitted_at` timestamptz, `created_at` timestamptz, `updated_at` timestamptz | Pipeline, application detail, transitions, decisions, disbursement simulation |
| `application_documents` | `id` uuid PK, `org_id` uuid FK, `application_id` uuid FK, `file_name` text, `original_filename` text (inferred), `file_path`/`storage_path` text, `file_size` int, `mime_type` text, `category`/`document_type` text, `review_status` text (pending\|accepted\|rejected\|replacement_requested), `reviewer_id` uuid FK, `reviewed_at` timestamptz, `review_comment`/`review_notes` text, `ocr_extracted_text` text, `created_at` timestamptz, `updated_at` timestamptz | Document review, public track OCR display |
| `application_status_history` | `id` uuid PK, `org_id` uuid FK, `loan_application_id` uuid FK, `from_status` text, `to_status` text, `reason` text, `changed_by` uuid FK → auth.users, `created_at` timestamptz | Audit logs; populated by `transition_application`/`decide_application` (inferred) |
| `application_notes` | `id` uuid PK, `org_id` uuid FK, `application_id` uuid FK, `author_id` uuid FK → auth.users, `body` text, `created_at` timestamptz | Staff notes on application detail |
| `complaints` | `id` uuid PK, `org_id` uuid FK, `reference` text, `category` text, `subject` text, `description` text, `full_name` text, `phone` text, `email` text, `related_reference` text, `status` text (`new`\|`investigating`\|`resolved`\|`closed`), `resolution` text, `resolved_by` uuid FK, `resolved_at` timestamptz, `created_at` timestamptz, `updated_at` timestamptz | Complaints board, public submit/track, dashboard unresolved count |
| `faq_items` | `id` uuid PK, `org_id` uuid FK, `category` text, `question` text, `answer` text, `display_order` int, `is_published` boolean, `created_at` timestamptz | Public FAQ + staff editor |
| `about_page_content` | `id` uuid PK, `org_id` uuid FK, `content` text/jsonb, `is_published` boolean, `created_at`/`updated_at` timestamptz | Public about page with `DEFAULT_ABOUT` fallback |
| `management_team` | `id` uuid PK, `org_id` uuid FK, `name` text, `position` text, `category` text, `department` text, `is_ceo` boolean, `short_bio` text, `full_bio` text, `qualifications` jsonb/text[], `image_url` text, `linkedin_url` text, `is_published` boolean, `display_order` int, `created_at` timestamptz | Public management page + staff CMS |

### Application statuses (from `src/types/status.ts`)
`new_application`, `initial_review`, `documents_required`, `kyc_review`, `credit_assessment`, `awaiting_approval`, `approved`, `ready_for_disbursement`, `active_loan`, `repayment_monitoring`, `completed`, `declined`, `cancelled`.  
Final statuses: `completed`, `declined`, `cancelled`.

## 2. Inferred Storage Buckets (NOT VERIFIED)

| Bucket | Purpose | Access pattern |
|---|---|---|
| `documents` | Customer application documents | Signed URLs via `createSignedUrl`, 300s expiry |
| `management-photos` | Management team profile photos | Direct `image_url` read; bucket privacy NOT VERIFIED |

## 3. Inferred RPC Functions (NOT VERIFIED)

| RPC function | Params | Purpose | Caller |
|---|---|---|---|
| `get_public_org` | org slug | Fetch public org by slug | `publicApi.getPublicOrg` |
| `submit_public_application` | org slug, idempotency key, payload | Create application + customer | `publicApi.submitApplication` |
| `track_application` | reference, code | Track application by reference | `publicApi.trackApplication` |
| `submit_public_complaint` | org slug, idempotency key, payload | Submit public complaint | `publicApi.submitComplaint` |
| `track_complaint` | reference, code | Track complaint by reference | `publicApi.trackComplaint` |
| `transition_application` | application_id, org_id, to_status, reason | Transition application status | `staffApi.transitionApplicationStatus` |
| `submit_credit_assessment` | application_id, org_id, payload (jsonb) | Submit credit assessment | `staffApi.submitCreditAssessment` |
| `decide_application` | application_id, org_id, decision, reason | Approve/decline application | `staffApi.decideApplication` |
| `simulate_disbursement` | application_id, org_id | Simulate disbursement (no real payment) | `staffApi.simulateDisbursement` |
| `get_dashboard_metrics` | org_id | Dashboard KPIs | `staffApi.getDashboardMetrics` |

## 4. Edge Function: `manage-staff-user`

**Path:** `supabase/functions/manage-staff-user/index.ts`  
**Runtime:** Deno. **Auth:** `service_role` key from `Deno.env` (server-side only — never in frontend).  
**Access control:** requires `mfb_admin` role on an active organization membership.  
**CORS:** allow-all (`*`) — flagged as a security concern in `PROJECT_AUDIT/SUPABASE_SECURITY_AUDIT.md`.  
**Operations:** list, create, reset_password, update_role, delete staff users.

## 5. Schema Limitations / Unknowns

| Item | Status |
|---|---|
| Migration DDL files | NOW EXIST — `supabase/migrations/0001_baseline_existing_schema.sql` (baseline; hypothesized columns for RLS-protected tables) and `0002_core_banking_foundation.sql` (24 new tables + RLS + helper functions). **Not yet applied to live production DB.** |
| RLS policy definitions | NOW EXIST in migrations — baseline: placeholder `baseline_todo_*` select policies marked TODO; 0002: borrower isolation on `customers`, staff org-isolation template on `disbursements`, provider-config read-only for authenticated staff on `payment_provider_configs`. Least-privilege policies must be verified against live DB before production. |
| Exact column data types | CONFIRMED via REST API for `loan_products`, `faq_items`, `about_page_content`, `management_team`. Hypothesized (from frontend queries) for the 13 RLS-blocked tables — verify with service_role/direct DB access before production. |
| Foreign key constraints | NOT VERIFIED on live DB; declared in migration files (hypothesized for baseline tables). |
| Indexes | NOT VERIFIED; primary keys and unique constraints declared in migrations. Additional indexes after live-schema verification. |
| Triggers (e.g. status-history population) | NOT VERIFIED on live DB. Migration 0002 adds an immutability trigger rejecting UPDATE/DELETE on posted `journal_entries`. Existing status-history trigger unverified. |
| RLS enabled per table | CONFIRMED at audit time via HTTP 42501 responses on the 13 protected tables. Migrations now include `alter table ... enable row level security` for all baseline and new tables; exact policy text not yet extracted from live DB. |
| `loan_applications.customer_id` / `product_id` FKs | INFERRED from joins, not confirmed |

## 6. New Tables — Migration `0002_core_banking_foundation.sql` (WRITTEN, NOT YET APPLIED)

All 24 tables below are defined in `supabase/migrations/0002_core_banking_foundation.sql` (Phase 1). The migration file is complete and reviewed; it must be applied manually via the Supabase SQL Editor (Supabase CLI is unavailable) after the naming conflicts in Section 7 are reconciled. All tables use `create table if not exists` so re-running is safe once applied.

**Disbursement & banking:** `bank_directory`, `payment_provider_configs` (non-secret metadata only — no secret keys), `bank_account_verifications`, `disbursements`, `disbursement_approvals`, `payment_transactions`  
**Repayment:** `repayment_schedules`, `repayment_installments`, `repayments`, `repayment_allocations`, `repayment_reversals`  
**Collections:** `collections_assignments`, `collections_logs`, `promise_to_pay`, `notification_logs`  
**Accounting & reconciliation:** `chart_of_accounts`, `journal_entries`, `ledger_entries`, `expenses`, `bank_transactions`, `reconciliation_records`  
**Reporting / EOD / operations:** `daily_portfolio_snapshots`, `report_generation_logs`, `audit_logs`, `webhook_events`, `eod_processing_logs`  
**Security:** `role_permissions`

New database objects beyond tables:
- Helper functions: `mfb_has_role(p_user_id, p_role)`, `mfb_is_platform_admin(p_user_id)`
- Immutability trigger: posted `journal_entries` reject UPDATE/DELETE ("reverse instead of editing")
- RLS enabled on every new table and on all baseline tables
- Policies: borrower isolation on `customers`; staff org-isolation template on `disbursements`; read-only staff access to `payment_provider_configs` (metadata only)
- Maker-checker: `CHECK (maker_id is distinct from checker_id)` on `disbursements`
- Idempotency keys on `disbursements`, `payment_transactions`, `repayments`; integer kobo monetary amounts throughout

Each new table still needs least-privilege RLS policies verified against the live DB before production, plus secure RPC functions (Phase 2+).

## 7. Phase 3 — Repayment Management (migration `0004_repayment_engine.sql`)

**Status:** Migration file written (`supabase/migrations/0004_repayment_engine.sql`) and **not yet applied to the live production database** (Supabase CLI unavailable; apply manually via Supabase SQL Editor on a staging copy first).

### New tables

| Table | Purpose |
|---|---|
| `public.loan_accounts` | One active loan account per settled disbursement (reference, org_id, customer_id, disbursement_id, product_id, principal_amount_kobo, interest_method, annual_interest_pct, term_count, frequency, first_due_date, status, total_due_kobo, total_paid_kobo, amount_outstanding_kobo) |
| `public.suspense_items` | Excess / unallocated repayment amounts held safely (never discarded): reference, org_id, loan_account_id, customer_id, amount_kobo, source_repayment_id, source_channel, status (open/allocated/refunded/reversed), allocated_at, allocated_by |
| `public.repayment_reversals` | Authorized reversal records: original_payment_id, amount_kobo, reason, reversed_by, created_at |

### Extended existing tables

- `repayment_schedules` / `repayment_schedule` (both naming conventions kept in sync): `loan_account_id`, `interest_method`, `annual_interest_pct`, `amount_outstanding_kobo`.
- `repayment_installments`: `loan_account_id`, `penalty_paid_kobo`, `interest_paid_kobo`, `principal_paid_kobo`; status check constraint expanded to `('upcoming','due','partially_paid','paid','overdue','rescheduled','waived')`.
- `repayments`: `loan_account_id`, `channel` (`online_provider`/`bank_transfer`/`manual_entry`), `allocation_status`, `suspense_reference`.
- `repayment_allocations`: `loan_account_id`.

### New RPCs (security-definer, org-scoped, require `auth.uid()`)

| RPC | Purpose |
|---|---|
| `generate_repayment_schedule(p_loan_account_id)` | Builds installments (flat / reducing_balance) for a settled-disbursed loan; idempotent regeneration. Returns schedule id. |
| `record_repayment(p_loan_account_id, p_amount_kobo, p_channel, p_provider_reference, p_idempotency_key, p_reference)` | Records a repayment + waterfall allocation (1. Penalties → 2. Interest → 3. Principal); excess to `suspense_items`; online-provider starts `pending`. Returns repayment id. |
| `reverse_repayment(p_repayment_id, p_reason, p_reversed_by)` | Reverses a `settled` repayment only (reason required); restores installment/loan-account balances; marks suspense items `reversed`. |

### Row Level Security

- `loan_accounts` and `suspense_items` have RLS enabled with `staff_org_isolation_*` policies (org-scoped via `public.organization_members`, `user_id = auth.uid()`).
- `repayments`, `repayment_installments`, `repayment_allocations`, `repayment_schedules` rely on existing policies from migrations 0002 / 0003.
- PostgreSQL does **not** support `CREATE POLICY IF NOT EXISTS`; migration uses `DROP POLICY IF EXISTS ...; CREATE POLICY ...`.

## 8. Phase 4 — Accounting & Reconciliation (migration `0005_accounting_and_reconciliation.sql`)

**Status:** Migration file written (`supabase/migrations/0005_accounting_and_reconciliation.sql`) and **not yet applied to the live production database** (Supabase CLI unavailable; apply manually via Supabase SQL Editor on a staging copy first).

### Extended existing accounting tables (`ADD COLUMN IF NOT EXISTS`)

| Table | Added columns |
|---|---|
| `public.journal_entries` | `source_type` text (CHECK: disbursement/repayment/expense/adjustment/reversal/opening_balance), `source_reference` text, `idempotency_key` text |
| `public.ledger_entries` | `source_reference` text |
| `public.expenses` | `payment_reference` text, `journal_entry_id` uuid FK → journal_entries(id) |
| `public.bank_transactions` | `recon_line_id` uuid |
| `public.reconciliation_records` | `recon_batch_id` uuid |

### New reconciliation tables (`create table if not exists`)

| Table | Purpose |
|---|---|
| `public.recon_batches` | One batch per bank-statement import / reconciliation run (reference, statement_date, source, status, opened/closing balance, difference, actor, timestamps) |
| `public.recon_lines` | One line per bank-statement row or internal record (line_type, reference, transaction_date, amount_kobo, currency, status, matched amount/line) |
| `public.recon_matches` | Explicit links between a bank line and an internal line (matched_amount_kobo, match_type exact/partial, matched_by, matched_at) |
| `public.recon_exceptions` | Discrepancies / duplicates / unmatched items (exception_type, description, status open→resolved, resolution, resolved_by/at) |

### Immutability triggers

- `prevent_posted_journal_mutation()` (redefined from migration 0002): posted journal entries are immutable EXCEPT the authorised posted→reversed transition performed by `reverse_journal_entry`; all other posted mutations and all reversed mutations are rejected.
- `prevent_posted_ledger_mutation()`: posted ledger entries are immutable (blocks UPDATE/DELETE when the parent journal is `posted`); corrections use reversal entries only.

### Row Level Security (DROP/CREATE — PostgreSQL lacks `CREATE POLICY IF NOT EXISTS`)

RLS enabled on `recon_batches`, `recon_lines`, `recon_matches`, `recon_exceptions` with staff org-isolation policies scoping access to the actor's active organisation memberships (`public.organization_members`, `user_id = auth.uid()`). Existing policies cover `chart_of_accounts` / `journal_entries` / `ledger_entries` / `expenses` / `bank_transactions` / `reconciliation_records` from migrations 0002 / 0003.

### New RPCs (security-definer, org-scoped, require `auth.uid()`)

| RPC | Purpose |
|---|---|
| `post_journal_entry(...)` | Posts a balanced double-entry journal (+ matching ledger lines) atomically; rejects unbalanced entries and duplicate idempotency keys. Returns journal id. |
| `reverse_journal_entry(p_journal_entry_id, p_reason, p_reversed_by)` | Posts a mirror debit↔credit entry and marks the original `reversed`; requires a non-empty reason; only posted entries reversible. Returns reversal id. |
| `post_financial_event(...)` | Convenience wrapper posting a balanced two-line journal for a generic financial event (disbursement/repayment/fee/expense/reversal/adjustment). Returns journal id. |
| `create_recon_batch(...)` | Creates an open reconciliation batch. Returns batch id. |
| `add_recon_line(...)` | Adds a bank-statement or internal-record line to a batch. Returns line id. |
| `match_recon_line(...)` | Matches a bank line to an internal line (exact/partial); records the match. Returns void. |
| `create_recon_exception(...)` | Records an open reconciliation exception (flags the source line `under_investigation`). Returns exception id. |
| `resolve_recon_exception(...)` | Resolves an exception via an authorised, traceable resolution. Returns void. |
| `complete_recon_batch(...)` | Closes a batch only when all lines are matched and no open exceptions remain; otherwise rejects. Returns void. |

### Security rules (master spec Sections 7 & 17)

- Monetary amounts stored as integer kobo.
- Balanced double-entry: `total_debit_kobo = total_credit_kobo` per journal; unbalanced entries rejected inside atomic RPCs.
- Posted journal entries and posted ledger entries immutable (UPDATE/DELETE blocked by triggers; corrections via authorised reversal entries).
- Discrepancies investigated / resolved via authorised, traceable adjustments — never auto-corrected from an imported bank statement.
- All RPCs are security-definer, org-scoped and require `auth.uid()`.
- Idempotency keys on posting / reconciliation operations.

## 9. Naming Conflicts Requiring Reconciliation Before Production

- `repayment_schedule` (singular) exists in the live DB (RLS-blocked); 0002 creates `repayment_schedules` (plural). Decide: repurpose the singular table or keep both.
- `audit_log` (singular) exists in the live DB (RLS-blocked); 0002 creates `audit_logs` (plural). Same decision.
- `repayments` exists in the live DB (RLS-blocked, columns unverified); 0002 also creates `public.repayments` with fuller hypothesized columns — `create table if not exists` would be a no-op if the real table exists, so column drift must be checked first.
- Validate 0001 baseline on a staging copy before anything touches production; do not apply blindly.

---

## 10. Edge Function: `manage-staff-user` — CORS Tightened (Phase 1)

**Path:** `supabase/functions/manage-staff-user/index.ts`  
**Change:** CORS allow-all (`Access-Control-Allow-Origin: *`) replaced with `ALLOWED_ORIGINS` env var (comma-separated list; only listed origins are reflected back). Safe fallback: when `ALLOWED_ORIGINS` is unset, no origin is echoed (deny-all), and `Vary: Origin` is set on responses.  
**Security:** `service_role` key remains server-side only (Edge Function secrets) and is never exposed to the frontend. Unchanged operations: list, create, reset_password, update_role, delete staff users (mfb_admin only, active org membership required).

---

## 11. Phase 5 — Collections & EOD Processing (migration `0006_collections_and_eod.sql`)

**Status:** Migration file written (`supabase/migrations/0006_collections_and_eod.sql`) and **not yet applied to the live production database** (Supabase CLI unavailable; apply manually via Supabase SQL Editor on a staging copy first). Idempotent (`ADD COLUMN IF NOT EXISTS`, `create table if not exists`, `DROP POLICY IF EXISTS ...; CREATE POLICY ...`, `DO $$ ... EXCEPTION WHEN duplicate_object THEN NULL; END $$` guarded constraints, `create or replace function` for RPCs).

### Security rules (master spec Sections 6, 10 & 17)

- Monetary amounts stored as integer kobo.
- All RPCs are security-definer, org-scoped and require `auth.uid()`.
- DPD / arrears buckets computed backend-side; the frontend never trusts calculated balances.
- Officer assignment access boundaries: collections actions are org-scoped via `organization_members` (active membership required).
- EOD idempotency per `(org_id, processing_date)`.
- PostgreSQL does **not** support `CREATE POLICY IF NOT EXISTS`; migration uses `DROP POLICY IF EXISTS ...; CREATE POLICY ...`.
- Live-schema caveat: `arrears_followups`, `tasks`, `task_events`, `outbox_events`, `outbox_deliveries` are created with `create table if not exists` (a no-op if they already exist on the live project with different columns). Verify live columns before applying to production and add missing tracking columns via `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`.
- No borrower data is exposed in public webhooks; no n8n secrets are hardcoded (all use `{{ $env.VAR }}` placeholders).

### Extended existing tables (`ADD COLUMN IF NOT EXISTS`)

| Table | Added columns |
|---|---|
| `public.collections_assignments` | `due_date` date; `priority` text (CHECK: low/medium/high, default medium); `dpd_bucket` text (CHECK: current/1-30/31-60/61-90/90+) |
| `public.collections_logs` | `follow_up_date` timestamptz; outcome CHECK constraint (`contacted`/`promise_to_pay`/`partial_payment`/`full_payment`/`refused`/`no_answer`/`wrong_number`/`follow_up_required`/`escalated`) |
| `public.promise_to_pay` | Legacy `breached` → `broken` normalisation; status CHECK constraint redefined to (`pending`/`fulfilled`/`partially_fulfilled`/`broken`/`cancelled`); `paid_amount_kobo` bigint default 0 (CHECK >= 0); `paid_at` timestamptz; `fulfilled_by` uuid FK → auth.users(id) |
| `public.notification_logs` | `reminder_template` text; `scheduled_for` timestamptz; `related_promise_to_pay_id` uuid FK → promise_to_pay(id) |
| `public.eod_processing_logs` | `idempotency_key` text |
| `public.daily_portfolio_snapshots` | `par_60_kobo` bigint default 0 (CHECK >= 0) |

### New tables (`create table if not exists`)

| Table | Purpose |
|---|---|
| `public.arrears_followups` | Tracked follow-up actions on overdue loan accounts (org_id, loan_account_id, customer_id, dpd_bucket, days_overdue, follow_up_date, assigned_to, status open/in_progress/escalated/resolved, notes) |
| `public.tasks` | Units of work assigned to collections officers (org_id, title, type collection/promise_to_pay_follow_up/reminder/escalation, due_date, assigned_to, status open/in_progress/completed/overdue, related_type/related_id) |
| `public.task_events` | Audit trail of task state changes (org_id, task_id, actor_id, event_type, description) |
| `public.outbox_events` | Outbound notification/reminder events for n8n delivery (org_id, event_type, channel sms/email/whatsapp/phone, recipient, payload jsonb, status pending/sent/failed/delivered, scheduled_for, processed_at) |
| `public.outbox_deliveries` | Per-attempt delivery records (org_id, outbox_event_id, channel, attempt_count, status, error) |
| `public.eod_exceptions` | Exception reporting for EOD processing (org_id, processing_date, exception_type par_90/par_30/broken_ptp/missed_follow_up/unmatched_payment, severity low/medium/high/critical, description, amount_kobo, related_id/related_type, status open/resolved/dismissed, resolved_by/resolved_at) |

### New RPCs (security-definer, org-scoped, require `auth.uid()`)

| RPC | Purpose |
|---|---|
| `record_collections_log(p_assignment_id, p_contact_channel, p_outcome, p_summary, p_next_action_date, p_follow_up_date)` | Records a recovery activity log with channel + required outcome + optional follow-up date; validates channel vocabulary; org-scoped via the assignment. Returns log id. |
| `update_promise_to_pay_status(p_promise_to_pay_id, p_payment_amount_kobo, p_payment_date)` | Automatic payment comparison: sets status to `fulfilled` / `partially_fulfilled` / `broken` / `pending` based on paid vs promised amount and promised date. Returns void. |
| `run_eod_processing(p_org_id, p_processing_date, p_idempotency_key)` | Idempotent EOD run: computes DPD/PAR buckets, writes a daily portfolio snapshot, raises PAR 90 + broken PTP exceptions, records a processing log. Re-runs return the existing completed log. Returns log id. |

### Row Level Security (DROP/CREATE policies)

RLS enabled on `collections_assignments`, `collections_logs`, `promise_to_pay`, `notification_logs`, `arrears_followups`, `tasks`, `task_events`, `outbox_events`, `outbox_deliveries`, `eod_exceptions`, `eod_processing_logs`, `daily_portfolio_snapshots`. All policies scope access to the actor's active organisation memberships via `public.organization_members` (`user_id = auth.uid()`), with related-table lookups (assignment, task, outbox event) where the row lacks a direct `org_id`.

### Indexes

Added on `collections_assignments` (org_id, assigned_to, status, dpd_bucket), `collections_logs` (assignment_id, contact_date, outcome), `promise_to_pay` (org_id, status, promised_date), `notification_logs` (org_id, channel, scheduled_for), `arrears_followups` (org_id, status, dpd_bucket, assigned_to), `tasks` (org_id, assigned_to, status, due_date), `task_events` (task_id, created_at), `outbox_events` (org_id, status, scheduled_for), `outbox_deliveries` (event_id, status), `eod_exceptions` (org_id, processing_date, status, exception_type), `eod_processing_logs` (org_id, processing_date), `daily_portfolio_snapshots` (org_id, snapshot_date).

## 12. Phase 6 — Reports & Analytics (migration `0007_reports_and_analytics.sql`)

**Status:** Migration file written (`supabase/migrations/0007_reports_and_analytics.sql`) and **not yet applied to the live production database** (Supabase CLI unavailable; apply manually via Supabase SQL Editor on a staging copy first). Idempotent (`create table if not exists`, `ADD COLUMN IF NOT EXISTS`, `DROP POLICY IF EXISTS ...; CREATE POLICY ...`, `DO $$ ... EXCEPTION WHEN duplicate_object THEN NULL; END $$` guarded constraints, `create or replace function` for RPCs).

### Live-schema alignment note

All report views and RPCs are written against the **actual live column names** confirmed in project `ddplmqbamnegfkseikei`:

- `loan_accounts` — `id`, `org_id`, `loan_ref`, `application_id`, `customer_id`, `product_id`, `principal`, `annual_interest_pct`, `interest_method`, `fee_pct`, `term_months`, `disbursed_on`, `status`, `collection_officer_id`, `amount_outstanding_kobo`, `total_paid_kobo`
- `disbursements` — `id`, `org_id`, `disbursement_ref`, `application_id`, `loan_account_id`, `amount`, `amount_kobo`, `disbursement_date`, `method`, `status`, `maker_id`, `checker_id`
- `repayment_schedule` — `id`, `org_id`, `loan_account_id`, `instalment_no`, `due_date`, `principal_due`, `interest_due`, `fee_due`, `amount_due`, `principal_paid`, `interest_paid`, `fee_paid`, `amount_paid`, `status`
- `repayments` — `id`, `org_id`, `repayment_ref`, `loan_account_id`, `payment_date`, `amount`, `method`, `status`, `recorded_by`
- `repayment_allocations` — `id`, `org_id`, `repayment_id`, `instalment_id`, `fee_amount`, `interest_amount`, `principal_amount`
- `journal_entries` / `ledger_entries` — balanced double-entry kobo
- `daily_portfolio_snapshots` — `org_id`, `snapshot_date`, `par_60_kobo`
- `report_generation_logs` (from migration 0002) — `id`, `org_id`, `report_type`, `generated_by`, `parameters`, `file_url`, `status`, `created_at`
- `audit_logs` (from migration 0002) — `id`, `org_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `old_values`, `new_values`, `created_at`

No tables are created or altered — reporting uses read-only views over existing tables plus the existing `report_generation_logs` and `audit_logs` audit tables.

### New read-only report views

| View | Source tables | Purpose |
|---|---|---|
| `vw_loan_portfolio_summary` | `loan_accounts`, `repayment_schedule` | Active loan count, outstanding principal, PAR buckets (computed DPD) |
| `vw_disbursement_report_rows` | `disbursements`, `loan_accounts` | Disbursement rows with loan ref and status |
| `vw_repayment_report_rows` | `repayments`, `repayment_allocations`, `loan_accounts` | Repayment rows with principal/interest/fee breakdown |

All views are created with `create or replace view` (idempotent re-run safe). RLS is enabled on each view and policies scope access to org members via `public.organization_members` (`user_id = auth.uid()`).

### New RPCs (security-definer, org-scoped, require `auth.uid()`)

| RPC | Purpose |
|---|---|
| `get_portfolio_summary_report(p_org_id, p_date_from, p_date_to, p_product_id, p_officer_id, p_status)` | Aggregated portfolio KPIs: active loans, outstanding principal, disbursed volume, collected volume, PAR 1-30/31-60/61-90/90+, collection efficiency |
| `get_disbursement_report(p_org_id, p_date_from, p_date_to, p_status, p_maker_id)` | Disbursement rows, filterable by date range, status, maker |
| `get_repayment_collection_report(p_org_id, p_date_from, p_date_to, p_status, p_officer_id)` | Repayment rows with allocation breakdown, filterable by date range, status, officer |
| `get_arrears_par_aging_report(p_org_id, p_as_of_date)` | PAR aging buckets (1-30/31-60/61-90/90+) with loan counts and outstanding principal |
| `get_financial_statement_summary(p_org_id, p_date_from, p_date_to)` | Trial balance from `journal_entries` / `ledger_entries`: debit/credit totals and balance per account |
| `get_officer_branch_performance_report(p_org_id, p_date_from, p_date_to, p_officer_id)` | Per-officer active loans, collected volume, PAR 90+ |
| `log_report_generation(p_org_id, p_report_type, p_parameters, p_status)` | Inserts into `report_generation_logs` + `audit_logs`; returns log id |

### Row Level Security (DROP/CREATE policies)

- RLS enabled on `vw_loan_portfolio_summary`, `vw_disbursement_report_rows`, `vw_repayment_report_rows`.
- `report_generation_logs` and `audit_logs` (from migration 0002) get org-isolation policies: scope to the actor's active organisation memberships via `public.organization_members` (`user_id = auth.uid()`).
- PostgreSQL does **not** support `CREATE POLICY IF NOT EXISTS`; migration uses `DROP POLICY IF EXISTS ...; CREATE POLICY ...`.

### Security rules (master spec Sections 8, 17 & 17)

- Monetary amounts stored as integer kobo throughout.
- Report totals reconcile strictly to underlying `journal_entries` / `ledger_entries` / `loan_accounts` / `disbursements` / `repayments` / `repayment_allocations` tables — never fabricated.
- Branch officers see branch/assigned scope; finance/management/executives see org scope (enforced server-side in each RPC via `organization_members`).
- Every report export is logged in `report_generation_logs` + `audit_logs` via `log_report_generation`.
- Explicit empty states returned when no records exist for the filter combination.

## 13. Phase 7 — Role-Based Interfaces & Security Hardening (migration `0008_rbac_and_hardening.sql`)

**Status:** Migration file written (`supabase/migrations/0008_rbac_and_hardening.sql`) and **not yet applied to the live production database** (Supabase CLI unavailable; apply manually via Supabase SQL Editor on a staging copy first). Idempotent (`DROP POLICY IF EXISTS ...; CREATE POLICY ...`, `DO $$ ... EXCEPTION WHEN duplicate_object THEN NULL; END $$`, `create or replace function`, `create table if not exists`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`).

### Live-schema alignment note

All checks and policies use the **actual live column names** confirmed in project `ddplmqbamnegfkseikei`:

- `organization_members` — `org_id` (NOT `organization_id`), `user_id`, `status`; active membership filter `status = 'active'`
- `member_roles` — `org_id`, `user_id`, `role` (CHECK constraint matches `ROLES` in `src/types/roles.ts`)
- `platform_roles` — `user_id`, `role`
- `customers` — `id`, `org_id`, `customer_id`, `customer_number`, `kyc_status`, `full_name`, `phone`, `email`
- `loan_accounts` — `id`, `org_id`, `customer_id`, `loan_ref`, `status`, `amount_outstanding_kobo`, `total_paid_kobo`
- `repayment_schedule` — `id`, `org_id`, `loan_account_id`, `instalment_no`, `due_date`, `amount_due`, `amount_paid`, `status`
- `repayments` — `id`, `org_id`, `loan_account_id`, `repayment_ref`, `payment_date`, `amount_kobo`, `method`, `status`
- `disbursements` — `id`, `org_id`, `disbursement_ref`, `amount_kobo`, `status`, `maker_id`, `checker_id`
- `audit_logs` — `id`, `org_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `old_values`, `new_values`, `created_at`

### Security-definer helper functions

| Function | Params | Returns | Purpose |
|---|---|---|---|
| `mfb_has_role_in_org(p_user_id uuid, p_org_id uuid, p_role text)` | user, org, role | boolean | Checks `member_roles` + `organization_members` (active membership) for role membership in an org |
| `mfb_is_platform_admin(p_user_id uuid)` | user | boolean | Checks `platform_roles` for platform admin flag |

### Borrower isolation RLS policies

RLS enabled + `DROP POLICY IF EXISTS ...; CREATE POLICY ...` on:

| Table | Policy | Effect |
|---|---|---|
| `customers` | borrower_isolation_customers | Customer sees only their own row (`customer_id = auth.uid()` via `organization_members.user_id = auth.uid()`) |
| `loan_accounts` | borrower_isolation_loan_accounts | Borrower sees only `loan_accounts` where `customer_id = auth.uid()` |
| `repayment_schedule` | borrower_isolation_repayment_schedule | Borrower sees only schedule rows for loans belonging to them |
| `repayments` | borrower_isolation_repayments | Borrower sees only repayment rows for loans belonging to them |

### Staff org-scoped RLS policies

Staff-sensitive tables are org-scoped via `public.organization_members` (`user_id = auth.uid()`, `status = 'active'`):

- `audit_logs` — org isolation
- Role grant/revoke tables — org isolation
- `disbursements` — org isolation (existing policy extended)

### Maker-checker enforcement

- RPC `approve_disbursement` rejects `checker_id = maker_id` (self-approval block) at the database level.
- Migration 0002 constraint `CHECK (maker_id is distinct from checker_id)` on `disbursements` remains in effect.

### Auditability

- Audit triggers write `audit_logs` entries for: role grant/revoke, loan decision, disbursement approval/rejection, repayment reversal, journal reversal, EOD run, report export.
- Immutable audit: triggers prevent `UPDATE` and `DELETE` on `audit_logs` (posted entries are append-only; corrections use new entries only).

### Security rules (master spec Sections 9, 14, 15, 16, 17)

- Borrower isolation enforced server-side via RLS — never frontend-only.
- Staff role separation via distinct navigation, route guards, action visibility, and backend RPC/RLS checks across all roles (`customer`, `mfb_admin`, `branch_manager`, `loan_officer`, `loan_approver`, `kyc_reviewer`, `reconciliation_officer`, `compliance_officer`, `support_officer`, `auditor`).
- Maker-checker: no single user can self-approve a disbursement they initiated.
- All RPCs are security-definer, org-scoped, require `auth.uid()`.
- PostgreSQL does **not** support `CREATE POLICY IF NOT EXISTS`; migration uses `DROP POLICY IF EXISTS ...; CREATE POLICY ...`.

### New frontend files

| File | Purpose |
|---|---|
| `src/services/security/rbac.ts` | Permission matrix + guards (`hasPermission`, `hasAnyPermission`, `hasAnyRole`, `isBorrowerRole`, `isStaffRole`, `routeGuard`) |
| `src/pages/borrower/BorrowerPortalLayout.tsx` | Borrower-only layout guard (customer → portal; staff → `/staff`; unauth → `/login`) |
| `src/pages/borrower/MyLoans.tsx` | Borrower's own loan accounts (RLS-filtered) |
| `src/pages/borrower/MyRepaymentSchedule.tsx` | Borrower's repayment schedule (RLS-filtered) |
| `src/pages/borrower/MyPaymentHistory.tsx` | Borrower's repayment history (RLS-filtered) |
| `src/pages/staff/AdminRolePermission.tsx` | Role × permission matrix + grant/revoke + audit trail (guard: `mfb_admin`/`compliance_officer`/`auditor`) |

### Modified frontend files

| File | Change |
|---|---|
| `src/App.tsx` | Borrower portal routes (`/borrower/loans`, `/borrower/repayment-schedule`, `/borrower/payment-history`) under `BorrowerPortalLayout`; `/staff/admin/roles` route for `AdminRolePermission` |
| `src/app/navigation.ts` | Admin/Roles nav item restricted to `mfb_admin`, `compliance_officer`, `auditor` |

