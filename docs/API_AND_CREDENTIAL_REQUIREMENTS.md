# API & Credential Requirements — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (Kuje, Abuja, Nigeria — confirm official name with client)  
**Audit date:** 2026-11-28 (read-only)  
**Status:** Phase 0 — requirements register only. **No credentials have been captured or disclosed.** All items below are pending client provision and pending review of each provider's official documentation.

**Security rules (from master spec Sections 5, 11):**
- Provider secret keys are **Edge Function secrets / server-side secret manager only** — never in React env vars, never committed to the repo.
- Frontend receives only safe config: provider display name, enabled status, operation support, public status.
- Webhook signatures verified server-side before any state change.
- Frontend roles are never trusted; authorization enforced by RLS + secure functions.

---

## 1. Requirements Register

| # | Feature | Provider | API Capability | Official Documentation | Required Credentials (names only) | Account Requirements | Sandbox Available | Production Approval | Webhook Setup | Client Action | Integration Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Bank account resolution | Paystack | Resolve account number → account name | paystack.com/docs | `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY` | Business account | Yes | Onboarding review | Verify webhook signature | Provide keys; confirm ops supported | Not started |
| 2 | Bank account resolution | Flutterwave | Resolve account number | developer.flutterwave.com | `FLUTTERWAVE_SECRET_KEY`, `FLUTTERWAVE_PUBLIC_KEY` | Merchant account | Yes | KYC/business verification | Verify webhook signature | Provide keys; confirm ops supported | Not started |
| 3 | Bank account resolution | Monnify | Account validation/verification | docs.monnify.com | `MONNIFY_SECRET_KEY`, `MONNIFY_PUBLIC_KEY` | Business account | Yes | Onboarding review | Verify webhook signature | Provide keys; confirm ops supported | Not started |
| 4 | Outgoing transfers (disbursement) | Paystack | Transfer creation, transfer finalization | paystack.com/docs | `PAYSTACK_SECRET_KEY` | Business account + transfer enabled | Yes | Onboarding review | Transfer events webhook | Provide keys; confirm limits | Not started |
| 5 | Outgoing transfers (disbursement) | Flutterwave | Payouts / disbursements | developer.flutterwave.com | `FLUTTERWAVE_SECRET_KEY` | Merchant + payout enabled | Yes | KYC verification | Payout events webhook | Provide keys; confirm limits | Not started |
| 6 | Outgoing transfers (disbursement) | Monnify | Disbursement / bulk payout | docs.monnify.com | `MONNIFY_SECRET_KEY` | Business account | Yes | Onboarding review | Disbursement events webhook | Provide keys; confirm limits | Not started |
| 7 | Transaction enquiry / verification | Each provider | Verify transaction status/reference | Provider docs | Same as above | Same as above | Yes | — | — | Confirm enquiry endpoints | Not started |
| 8 | Outbox / automation webhooks | n8n | Webhook receipt: `new-application`, `health`, `outbox-wake` | n8n docs | `N8N_WEBHOOK_SECRET` (env var name inferred from `.env.local`) | Self-hosted or n8n cloud instance | — | — | Instance URL + secret | Provide instance URL, webhook paths, secret | Not started |
| 9 | Notifications (SMS / WhatsApp / Email) | TBD | Outbound notifications to borrowers/staff | Provider docs | API key + sender ID / from address | Provider account | Typically yes | — | — | Select provider; provide keys | Not started |
| 10 | Bank statement import (reconciliation) | File-based (no API) | CSV/statement parsing | — | None | — | — | — | — | Confirm statement format | Not started |

> **Documentation URLs listed above are provider homepages known from general knowledge; they must be reviewed against each provider's official documentation during Phase 1 before any adapter is implemented.** Mark each row "verified" only after reviewing official docs.

---

## 2. Credentials to Collect from Client

Per provider to be used (client to select one or more per capability):

1. **Bank resolution:** provider name(s) + sandbox secret/public keys + confirmation that account-name resolution is enabled for Nigerian accounts (NUBAN).
2. **Disbursement payouts:** provider name(s) + sandbox secret keys + confirmation that payouts to Nigerian bank accounts are enabled, plus daily/monthly limits.
3. **n8n:** instance base URL, webhook paths used (`new-application`, `health`, `outbox-wake`), and the webhook secret value name (value itself provided out-of-band, never in chat).
4. **Notifications:** channel(s) required (SMS/WhatsApp/email), provider name(s), sender ID / from address.
5. **Org configuration:** replace hardcoded `demo-mfb` org slug with env-configurable value (`VITE_ORG_SLUG` already referenced in source).

**Never paste secret values into this document or into chat.** Secret values go into Edge Function secrets (Supabase Dashboard → Edge Functions → Secrets) or a server-side secret manager; frontend env values (publishable keys, display flags) go into `.env.local` only (gitignored; `.env.example` to be added with names only).

---

## 3. Environment Variables (names only)

| Variable | Where used | Secret? | Notes |
|---|---|---|---|
| `VITE_SUPABASE_URL` | Frontend (`src/lib/env.ts`) | No | |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Frontend (`src/lib/env.ts`) | No | Anon/publishable key only |
| `VITE_APP_NAME` | Frontend | No | |
| `VITE_ORG_SLUG` | Frontend | No | Currently hardcoded `demo-mfb` in places — make configurable |
| `VITE_N8N_*` webhooks | Frontend/service layer | No | Webhook URLs |
| `N8N_WEBHOOK_SECRET` | n8n outbox (inferred from `.env.local`) | Yes | Server-side only |
| `PAYSTACK_*`, `FLUTTERWAVE_*`, `MONNIFY_*` | Edge Functions | Yes | Server-side secrets only |

Integration status per item: see `docs/INTEGRATION_STATUS.md`.

---
## 4. Phase 2 implementation summary — Disbursement Management (banking provider layer)

**Date implemented:** 2026-11-28  
**Scope:** provider-independent banking layer, bank account verification, maker-checker disbursement workflow, and the webhook receiver Edge Function. Live provider credentials have **not** been collected; the rows in Section 1 remain "Not started" for live integration until the client provisions sandbox/production keys.

### 4.1 Provider-independent banking layer (`src/services/banking/providers/`)
- `types.ts` — `ProviderName`, `BankDirectory`, account/transfer request/result types, `ProviderResult<T>` discriminated union, `BankingProvider` interface.
- `baseAdapter.ts` — `BaseAdapter` with `post`/`get` helpers; attaches the Supabase session access token for Edge Function calls (no provider keys in frontend).
- `bankingProviderRegistry.ts` — registry with `loadConfigFromDB` (reads `payment_provider_configs` non-secret metadata), `getProvider`, `isEnabled`, `getPreferredProvider`, `listEnabledProviders`.
- `paystackAdapter.ts`, `flutterwaveAdapter.ts`, `monnifyAdapter.ts` — route `/banking/resolve-account`, `/banking/initiate-transfer`, `/banking/transfer-status` Edge Functions; secrets server-side only.
- `mockAdapter.ts` — deterministic sandbox adapter (no network, no secrets). Test hooks: account numbers starting `000` → not found; transfer references containing `fail` (case-sensitive) → failed; idempotency-key reuse returns the existing transfer.

### 4.2 Bank directory (`src/services/banking/bankDirectory.ts`)
- NIBSS-style Nigerian bank directory (`bankCode`, `bankName`, `ussdCode`, `isActive`) with lookup helpers (`findBankByCode`, `findBankByName`, `isValidBankCode`, `activeBankCodes`).

### 4.3 Verification service & UI (`verificationService.ts`, `VerifyAccountPage.tsx`)
- `verifyBankAccount` resolves an account via a provider, compares the account-holder name to the borrower's registered name, records the outcome in `bank_account_verifications`, and flags name mismatches. A mismatch is **never** auto-approved.
- Route: `/staff/verify-account`.

### 4.4 Disbursement service & UI (`disbursementService.ts`, `DisbursementPage.tsx`, migration 0003)
- `initiateDisbursement` (maker → `awaiting_approval`, idempotency key), `decideDisbursement` (checker approve/reject; enforces `maker_id <> checker_id` + org membership), `transitionDisbursementStatus` (processing/settled/failed/reversed/requires_investigation).
- Route: `/staff/disbursements`. Disbursement register table + initiate form + approve/reject/transition actions.

### 4.5 Webhook receiver Edge Function (`supabase/functions/webhook-receiver/index.ts` + migration 0004)
- Idempotent intake keyed by `(provider, event_id)` stored in `public.webhook_events`; duplicate deliveries return `already_processed`.
- Server-side webhook signature verification (provider secrets are Edge Function secrets only).
- Optional `safe_enquiry` flag before moving a disbursement to a terminal status.
- Transitions disbursements via the `transition_disbursement_status` RPC using the service-role client.

### 4.6 Verification gates
- `npm test` (vitest): 39/39 passing (incl. 21 Phase 2 acceptance tests covering the 15 Section 4.7 scenarios).
- `tsc --noEmit`: clean (exit 0).
- `npm run build`: successful (exit 0).

> Provider credentials (`PAYSTACK_*`, `FLUTTERWAVE_*`, `MONNIFY_*`, webhook secrets) go into Edge Function secrets in the Supabase Dashboard — never into this document, never into React env vars, never committed to the repo.


---
## 5. Phase 3 implementation summary — Repayment Management

**Date implemented:** 2026-11-28  
**Scope:** Repayment Management only (per Section 5 and Section 17 of the master spec). Phase 4 (Accounting & Reconciliation) is explicitly NOT built.

**Sandbox / mock mode first:** No live provider credentials are required or collected for Phase 3. All repayment logic runs server-side in PostgreSQL RPCs and pure client-side calculation modules; external payment/banking integrations remain sandbox/mock until the client provisions keys.

### 5.1 Backend (`supabase/migrations/0004_repayment_engine.sql`)
- `public.loan_accounts` — one active loan account per settled disbursement.
- Extended `repayment_schedules` / `repayment_schedule`, `repayment_installments`, `repayments`, `repayment_allocations` with loan-account linkage, interest method, channel, allocation status, paid breakdowns.
- `public.suspense_items` — excess/unallocated amounts held safely (never discarded).
- `public.repayment_reversals` — authorized reversal records.
- RPCs (security-definer, org-scoped, `auth.uid()` required):
  - `generate_repayment_schedule` — flat / reducing_balance installments; daily/weekly/biweekly/monthly/custom; idempotent regeneration.
  - `record_repayment` — waterfall allocation (1. Penalties → 2. Interest → 3. Principal); excess to suspense; idempotency keys; online-provider starts `pending` (never settled from a browser redirect).
  - `reverse_repayment` — settled repayments only, reason required, restores balances.
- RLS via `DROP POLICY IF EXISTS ...; CREATE POLICY ...` (PostgreSQL lacks `CREATE POLICY IF NOT EXISTS`).

### 5.2 Pure calculation module (`src/services/repayment/calculation.ts`)
- `calculateSchedule(input)` mirroring the SQL RPC math; `ScheduleInput`/`Installment`/`ScheduleResult` types; `periodsPerYear` / `addPeriods` helpers; flat and reducing_balance installment computation; status by due date vs today.

### 5.3 Service layer (`src/services/repayment/repaymentService.ts`)
- `generateRepaymentSchedule`, `recordRepayment`, `reverseRepayment` wrapping `supabase.rpc`; read helpers for schedules, installments, repayments, suspense items, loan accounts.

### 5.4 Staff UI (under `StaffShell`, registered in `src/App.tsx`)
- `/staff/repayments` — `RepaymentSchedulePage`: schedule/installment inspection, generate schedule, status badges.
- `/staff/record-repayment` — `RecordRepaymentPage`: manual/bank transfer/online_provider recording, idempotency key, online-provider pending.
- `/staff/repayment-history` — `RepaymentHistoryPage`: history table with channel/status/allocation.
- `/staff/settlement-preview` — `SettlementPreviewPage`: read-only early/partial settlement preview, interest saved.
- `/staff/reverse-repayment` — `ReverseRepaymentPage`: reversal confirmation dialog + audit trail.

### 5.5 Tests
- `src/services/repayment/acceptance.test.ts` — 14 tests covering all Section 5.8 scenarios (schedule generation flat/reducing/settled-only, full/partial/online/idempotency/excess-suspense, waterfall order, early payoff, reversal settled-only/non-settled, org isolation, installment statuses).

### 5.6 Verification gates passed
- `npm test`: 53/53 passing (39 pre-existing + 14 Phase 3 acceptance).
- `tsc --noEmit`: clean (exit 0).
- `npm run build`: successful (exit 0).

> Provider credentials remain Edge Function / server-side secrets only — never in React env vars, never committed to the repo. Frontend receives only safe config. Webhook signatures are verified server-side before any state change.


