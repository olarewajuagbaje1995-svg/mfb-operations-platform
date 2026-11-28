# Production Readiness Checklist — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Date:** 2026-11-28  
**Phase:** 7 — Role-Based Interfaces & Security Hardening (complete)  
**Status:** Sandbox-to-production cutover checklist. No production API keys are used during development; all values below are placeholders to be configured before cutover.

## 1. Pre-cutover (sandbox/staging)

| # | Checklist item | Status | Notes |
|---|---|---|---|
| 1.1 | All Phase 1–7 verification gates pass (`npm test` 120/120, `tsc --noEmit` clean, `npm run build` successful) | ✅ | See `docs/TESTING_REPORT.md` |
| 1.2 | Migration `0008_rbac_and_hardening.sql` reviewed and test-applied to a **staging copy** of the Supabase project | ⬜ | Supabase CLI unavailable; apply manually via Supabase SQL Editor |
| 1.3 | Live-schema column alignment confirmed for `organization_members` (`org_id`), `member_roles`, `platform_roles`, `customers`, `loan_accounts`, `repayment_schedule`, `repayments`, `disbursements`, `audit_logs` | ⬜ | Confirm against live project before applying migration |
| 1.4 | RLS policies verified on staging: borrower isolation returns correct rows; staff org-scoped policies reject cross-org access | ⬜ | Test with real `auth.uid()` contexts |
| 1.5 | Audit immutability triggers tested: UPDATE/DELETE on `audit_logs` rejected | ⬜ | Verify trigger behavior on staging |
| 1.6 | Maker-checker RPC (`approve_disbursement`) rejects `checker_id = maker_id` on staging | ⬜ | Verify self-approval block |
| 1.7 | `mfb_has_role_in_org` and `mfb_is_platform_admin` return correct results on staging | ⬜ | Test with role-holding and non-role-holding users |
| 1.8 | `.env.example` reviewed; all placeholder values replaced with real (non-secret) config names | ✅ | Secrets never committed; server-side only |
| 1.9 | `manage-staff-user` Edge Function CORS `ALLOWED_ORIGINS` set to production domain(s); deny-all fallback when unset | ⬜ | Set before cutover |
| 1.10 | `VITE_DEFAULT_ORG_SLUG` / `VITE_ORG_SLUG` configured for production org | ⬜ | Replaces hardcoded `demo-mfb` |

## 2. Secrets & credentials (never committed to repo)

| # | Item | Location | Status | Notes |
|---|---|---|---|---|
| 2.1 | Supabase `service_role` key | Edge Function secrets (Deno.env) only | ⬜ | Never in frontend; never in `.env.example` |
| 2.2 | Payment provider API keys (Paystack / Flutterwave / Monnify) | Provider configs / env | ⬜ | Sandbox keys first; production keys at cutover |
| 2.3 | Webhook signing secrets | Provider env / Edge Function secrets | ⬜ | Verify signatures server-side before state change |
| 2.4 | Notification provider credentials (SMS / WhatsApp / email) | Env | ⬜ | All use `{{ $env.VAR }}` placeholders in n8n |
| 2.5 | `N8N_WEBHOOK_SECRET` | Server-side only; commented in `.env.example` | ⬜ | Set on n8n instance |

## 3. Database cutover

| # | Checklist item | Status | Notes |
|---|---|---|---|
| 3.1 | Apply `0001` baseline on staging copy first; reconcile naming conflicts (`repayment_schedule` vs `repayment_schedules`, `audit_log` vs `audit_logs`, `repayments`) | ⬜ | See `docs/DATABASE_SCHEMA.md` Section 9 |
| 3.2 | Apply `0002`–`0008` migrations in order on staging; verify each succeeds | ⬜ | Idempotent; safe to re-run |
| 3.3 | Verify RLS enabled on all tables; policies return expected rows per role/org | ⬜ | Test with multiple orgs and roles |
| 3.4 | Verify audit immutability triggers active on `audit_logs` | ⬜ | |
| 3.5 | Verify maker-checker constraint `CHECK (maker_id is distinct from checker_id)` on `disbursements` | ⬜ | |
| 3.6 | Backup production database before applying any migration | ⬜ | Mandatory before production cutover |
| 3.7 | Apply migrations to production via Supabase SQL Editor (staging-verified) | ⬜ | One-time cutover; monitor for errors |

## 4. Frontend cutover

| # | Checklist item | Status | Notes |
|---|---|---|---|
| 4.1 | `npm run build` successful on clean checkout | ✅ | |
| 4.2 | No production API keys or secrets in frontend bundle | ⬜ | Verify `VITE_*` prefixed vars only; no hardcoded keys |
| 4.3 | Borrower portal routes (`/borrower/...`) accessible only to customers; staff redirected | ⬜ | Smoke test |
| 4.4 | `/staff/admin/roles` visible only to `mfb_admin`/`compliance_officer`/`auditor` | ⬜ | Smoke test per role |
| 4.5 | All staff nav items filtered per role; no role sees disallowed items | ⬜ | Smoke test per role |
| 4.6 | `tsc --noEmit` clean on production build | ✅ | |

## 5. Security smoke tests (staging, then production)

| # | Test | Expected result | Status |
|---|---|---|---|
| 5.1 | Customer logs in; can see only their own loans | Rows filtered to `customer_id` | ⬜ |
| 5.2 | Customer cannot access `/staff/*` routes | Redirected or 403 | ⬜ |
| 5.3 | Staff from org-1 cannot access org-2 data | `Unauthorized` error | ⬜ |
| 5.4 | `loan_officer` cannot access Reports | Nav item hidden; route blocked | ⬜ |
| 5.5 | `compliance_officer` cannot approve loans | `Insufficient role` error | ⬜ |
| 5.6 | Disbursement self-approval (`checker_id = maker_id`) rejected | `Maker-checker violation` | ⬜ |
| 5.7 | Disbursement approval succeeds when checker != maker | Status → `approved`; audit log written | ⬜ |
| 5.8 | Role grant/revoke writes `audit_logs` entry | Entry present with actor + action | ⬜ |
| 5.9 | UPDATE/DELETE on `audit_logs` rejected | Error thrown | ⬜ |
| 5.10 | Platform admin can view audit trail across orgs | `mfb_is_platform_admin()` = true | ⬜ |

## 6. Cutover execution

| Step | Action | Owner | Status |
|---|---|---|---|
| 6.1 | Notify stakeholders of maintenance window | — | ⬜ |
| 6.2 | Backup production database | — | ⬜ |
| 6.3 | Apply migrations `0001`–`0008` to production via Supabase SQL Editor | — | ⬜ |
| 6.4 | Configure production env vars (CORS origins, provider keys, webhook secrets) | — | ⬜ |
| 6.5 | Deploy frontend build to production hosting | — | ⬜ |
| 6.6 | Run security smoke tests (5.1–5.10) against production | — | ⬜ |
| 6.7 | Confirm RLS + audit immutability active on production | — | ⬜ |
| 6.8 | Announce cutover complete; monitor logs for errors | — | ⬜ |

## 7. Rollback plan

| # | Rollback action | Trigger |
|---|---|---|
| 7.1 | If migration fails on production: do not re-run; inspect error, fix, re-apply idempotently | Migration error |
| 7.2 | If RLS blocks legitimate access: review policy definitions; adjust via `DROP POLICY` / `CREATE POLICY` | Access failure |
| 7.3 | If frontend build has issues: roll back to previous deployed build | Build/runtime failure |
| 7.4 | If audit immutability trigger causes issues: review trigger definition; do not disable audit | Trigger error |

## 8. Post-cutover monitoring

| # | Item | Frequency |
|---|---|---|
| 8.1 | Monitor Supabase logs for RLS policy denial errors | Daily (first 2 weeks) |
| 8.2 | Monitor `audit_logs` growth; ensure entries are append-only | Weekly |
| 8.3 | Verify webhook signature verification is active (no unsigned state changes) | Continuous |
| 8.4 | Review role grant/revoke activity in `audit_logs` | Weekly |
| 8.5 | Rotate provider API keys and webhook secrets per provider schedule | Per provider policy |
