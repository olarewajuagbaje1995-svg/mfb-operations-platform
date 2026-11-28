# n8n Workflow Documentation — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)

## Summary

**No n8n workflow export files were found in this repository.** The only evidence of n8n usage is webhook trigger references in source code. This document records what can be inferred and flags everything that is NOT VERIFIED.

---

## 1. Webhook References in Source

### 1.1 `new-application` webhook

**Inferred:** When a public application is submitted (`submit_public_application` RPC), a `new-application` webhook is expected to fire, presumably notifying n8n of a new loan application for downstream automation.

**Source:** Not found as an explicit URL string in the files read during this audit. The webhook name `new-application` is referenced in the audit requirements/context as a known trigger, but no hardcoded webhook URL was located in source. It may be:
- Configured in the database (RPC trigger) — NOT VERIFIED
- Configured in n8n and invoked via Supabase Realtime/Edge Function — NOT VERIFIED
- Hardcoded in a migration not present in repo — NOT FOUND

### 1.2 `health` webhook

**Inferred:** A health-check webhook, possibly used by n8n or an external monitor to verify the platform is reachable.

**Source:** Not located in source code as a hardcoded URL. NOT VERIFIED.

### 1.3 `outbox-wake` webhook

**Inferred:** An outbox/wake webhook, possibly triggering an outbox pattern or waking a background processor for outbound notifications (email/SMS).

**Source:** Not located in source code as a hardcoded URL. NOT VERIFIED.

---

## 2. Webhook Secret

**Context:** The audit requirements note that n8n webhooks use a webhook secret. No secret value was found in source, and none was captured (per read-only/no-secrets constraint).

**Env variable for secret:** NOT FOUND in `src/lib/env.ts` or elsewhere. The variable name for the n8n webhook secret is UNKNOWN.

**Endpoint URL:** NOT FOUND in source. The n8n instance URL and webhook paths are UNKNOWN.

---

## 3. Expected n8n Automation Flows (Inferred, NOT VERIFIED)

Based on the application lifecycle in the codebase, the following n8n workflows are plausible but NOT confirmed:

| Flow | Trigger | Expected steps |
|---|---|---|
| New application notification | `new-application` webhook | Notify staff, create task in pipeline |
| Application status change | `transition_application` / `decide_application` | Email/SMS to customer on approve/decline |
| Document uploaded | Document insert | OCR processing, Kyc review routing |
| Complaint submitted | `submit_public_complaint` | Create ticket, assign support officer |
| Disbursement ready | `simulate_disbursement` / approve | Trigger disbursement notification |
| Health check | `health` webhook | uptime monitoring |
| Outbox processor | `outbox-wake` webhook | Send queued outbound messages |

None of the above are confirmed by workflow export files in the repository.

---

## 4. What Is Missing from the Repository

| Item | Status |
|---|---|
| n8n workflow export JSON files | NOT FOUND |
| n8n instance URL | NOT FOUND |
| Webhook endpoint paths | NOT FOUND |
| Webhook secret env variable name | NOT FOUND |
| n8n credentials/config | NOT FOUND |
| n8n version/deployment method | NOT FOUND |

---

## 5. Risk Assessment

| Risk | Severity | Notes |
|---|---|---|
| No workflow exports in version control | High | Cannot audit automation logic; disaster recovery requires re-building workflows manually |
| Webhook secret not documented | Medium | Rotation and onboarding are opaque |
| Webhook URLs not in source | Medium | Cannot confirm which events trigger n8n |
| No n8n health check validation | Low | `health` webhook purpose unconfirmed |

---

## 6. Recommendations (Non-Binding)

1. Export all n8n workflows and commit the JSON exports to the repository (or a linked automation repo) so automation is version-controlled.
2. Document the n8n instance URL, webhook paths, and secret variable name in an `.env.example` (without secret values).
3. Confirm which Supabase events actually invoke n8n webhooks (RPC triggers, Edge Functions, Realtime).
4. Add webhook retry/failure handling documentation.
