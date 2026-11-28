# Integration Status — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Audit date:** 2026-11-28 (read-only)  
**Status:** Phase 0 — current integration status. All upgrade-module integrations are **not started**; client credentials and provider selection required before implementation.

Legend: `Not started` | `Awaiting client credentials` | `In progress` | `Verified in sandbox` | `Production-ready`

| Integration | Capability | Provider | Status | Notes |
|---|---|---|---|---|
| Supabase Auth | Email/password auth + session | Supabase | Verified in sandbox | Existing, working |
| Supabase Database/RPC | Application lifecycle, metrics | Supabase | Verified in sandbox (frontend) | RLS not verifiable from repo |
| Supabase Storage | Document signed URLs (300s) | Supabase | Verified in sandbox | Bucket privacy not verified |
| Edge Function | Staff user management (`manage-staff-user`) | Supabase/Deno | Verified in sandbox | CORS allow-all — needs tightening |
| n8n webhooks | Automation outbox (`new-application`, `health`, `outbox-wake`) | n8n | Not started | Webhook URLs referenced in env; workflows not exported; instance not in repo |
| Bank account resolution | NUBAN resolve account name | Mock (sandbox) / Paystack / Flutterwave / Monnify | Verified in sandbox | Mock adapter verifies account resolution & flags name mismatches; live adapters await client credentials |
| Outgoing transfers / disbursement | Payouts to Nigerian bank accounts | Mock (sandbox) / Paystack / Flutterwave / Monnify / bank direct | Verified in sandbox (Mock) | `initiate_disbursement`, `decide_disbursement`, `transition_disbursement_status` RPCs added; mock sandbox covers settled/failed/idempotency; live payouts await client credentials |
| Disbursement RPCs | Maker-checker initiate / approve / reject / status transition | Supabase (PostgreSQL) | Verified in sandbox | `initiate_disbursement`, `decide_disbursement`, `transition_disbursement_status` in migration 0003; security-definer, org-scoped, maker_id <> checker_id enforced |
| Webhook receiver | Idempotent provider webhook intake + safe status enquiry | Supabase Edge Function (Deno) | Implemented (scaffold) | `supabase/functions/webhook-receiver/index.ts` + migration 0004 (`webhook_events` idempotency table); provider signatures verified server-side |
| Repayment engine RPCs | Schedule generation / repayment recording / reversal (waterfall) | Supabase (PostgreSQL) | Verified in sandbox | `generate_repayment_schedule`, `record_repayment`, `reverse_repayment` in migration 0004; security-definer, org-scoped, idempotency keys, online-provider stays `pending` |
| Repayment calculation | Flat / reducing_balance installments, frequency handling | Pure JS (`src/services/repayment/calculation.ts`) | Verified in sandbox | Mirrors SQL RPC math; covered by `src/services/repayment/acceptance.test.ts` |
| n8n webhooks | Automation outbox (`new-application`, `health`, `outbox-wake`) | n8n | Not started | Webhook URLs referenced in env; workflows not exported; instance not in repo |
| Transaction enquiry | Verify transfer status | TBD | Awaiting client credentials | Part of provider selection; `enquireTransfer` defined on provider interface |
| Notifications (SMS/WhatsApp/Email) | Borrower & staff notifications | TBD | Not started | No provider found in source |
| Bank statement import | Reconciliation input | File-based | Not started | No import pipeline exists |
| CAPTCHA | Public form abuse protection | TBD | Not started | No CAPTCHA on apply/complaint forms |
| MFA / social login | Auth hardening | Supabase | Not started | Email/password only |

## Next Steps for Client

1. Select provider(s) per capability above.
2. Provide sandbox credentials (out-of-band; never in chat).
3. Confirm which integrations are in scope for Phase 1–4 vs later phases.
4. Confirm n8n instance URL, webhook paths, and secret management approach.
