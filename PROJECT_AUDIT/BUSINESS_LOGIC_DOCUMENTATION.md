# Business Logic Documentation — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)

**IMPORTANT:** Server-side business logic (RPC function bodies, triggers, PL/pgSQL) lives in the database, whose migration files are NOT in this repository. This document describes business logic as INVOKED from the frontend service layer; actual server-side implementation is NOT VERIFIED.

---

## 1. Application Status Lifecycle

### Statuses (observed in source comments / Business Logic)

| Status | Meaning |
|---|---|
| `new_application` | Application just submitted |
| `initial_review` | Initial intake review |
| `documents_required` | Customer asked to upload more documents |
| `kyc_review` | KYC / identity verification in progress |
| `credit_assessment` | Credit scoring and affordability under review |
| `awaiting_approval` | Pending final approval decision |
| `approved` | Application approved |
| `ready_for_disbursement` | Approved, awaiting disbursement |
| `active_loan` | Loan disbursed and active |
| `repayment_monitoring` | In repayment phase |
| `completed` | Loan fully repaid / closed |
| `declined` | Application declined |
| `cancelled` | Application cancelled |

**Final statuses:** `FINAL_STATUSES = ['completed','declined','cancelled']` — once an application reaches one of these, no further transitions are expected.

### Transitions (via `transition_application` RPC)

Called from `staffApi.transitionApplicationStatus(appId, orgId, toStatus, reason)`.

- Parameters: `p_application_id`, `p_org_id`, `p_to_status`, `p_reason`
- Recorded in `application_status_history` (from_status → to_status, reason, changed_by, created_at)
- Enforced server-side (NOT VERIFIED): valid transitions only, role-based authorization, org isolation

### Approve / Decline (via `decide_application` RPC)

Called from `staffApi.decideApplication(appId, orgId, decision, reason)`.

- `decision`: `'approve'` or `'decline'`
- Parameters: `p_application_id`, `p_org_id`, `p_decision`, `p_reason`
- `approve` → sets status to `approved` (or `ready_for_disbursement`, NOT VERIFIED)
- `decline` → sets status to `declined`
- Recorded in `application_status_history`

---

## 2. Document Review Workflow

### Document review statuses

| Status | Meaning |
|---|---|
| (null / pending) | Not yet reviewed |
| `accepted` | Document accepted |
| `rejected` | Document rejected |
| `replacement_requested` | Customer must upload a replacement |

### Review action (`updateDocumentReviewStatus`)

Called from `staffApi.updateDocumentReviewStatus(docId, orgId, reviewerId, status, comment, extractedData)`.

Updates on `application_documents`:
- `review_status` → new status
- `reviewer_id` → reviewing staff member
- `reviewed_at` → timestamp
- `review_comment` → optional comment
- `ocr_extracted_text` → OCR output (if extracted data provided)

### OCR (client-side)

- Libraries: tesseract.js 7.0.0, pdfjs-dist 6.4.299
- Limit: `MAX_PDF_PAGES=3`
- PDF worker: `pdf.worker.min.js` from cdnjs CDN
- Runs in browser; extracted text stored in `ocr_extracted_text`
- No server-side OCR or virus scanning observed

---

## 3. Credit Assessment

### Input fields (from `CreditAssessment.tsx`)

| Field | Description |
|---|---|
| `credit_score` | Applicant credit score |
| `dti_ratio` | Debt-to-income ratio |
| `risk_tier` | Risk tier classification |
| `notes` | Assessor notes |

### Submission (`submit_credit_assessment` RPC)

Called from `staffApi.submitCreditAssessment(appId, orgId, payload)`.

- Parameters: `p_application_id`, `p_org_id`, `p_payload` (JSON)
- Result typically moves application to `awaiting_approval` or back to `credit_assessment` (NOT VERIFIED)

### Loan calculator (`src/utils/loanCalculator.ts`)

- Function: `calculateLoan`
- Interest methods: `flat` and `reducing_balance`
- Used for repayment simulations (NOT VERIFIED where called)

---

## 4. Approve / Decline & Disbursement Simulation

### Approve / Decline

- `decide_application` RPC (see section 1)
- Staff provide a reason
- Status change recorded in audit history

### Simulate Disbursement (`simulate_disbursement` RPC)

Called from `staffApi.simulateDisbursement(appId, orgId)`.

- Parameters: `p_application_id`, `p_org_id`
- Simulates (does not execute) disbursement
- Likely verifies application is in `approved` or `ready_for_disbursement` state (NOT VERIFIED)
- No actual payment gateway integration observed in source

---

## 5. Complaints Lifecycle

### Complaint statuses

| Status | Meaning |
|---|---|
| `new` | Just submitted |
| `investigating` | Staff reviewing |
| `resolved` | Resolved with notes |
| `closed` | Final (inferred from dashboard filter) |

### Public submission (`submit_public_complaint` RPC)

Called from `publicApi.submitComplaint(orgSlug, idempotencyKey, payload)`.

- Payload: `category`, `subject`, `description`, `contact_name`, `contact_phone`, `contact_email`
- Idempotency key: `crypto.randomUUID()` (client-generated)
- Categories: `other`, `service`, `fees`, `repayment`, `fraud_concern`
- Default org slug: `'demo-mfb'`

### Staff actions

- `markComplaintInvestigating(complaintId)` → status `investigating`
- `resolveComplaint(complaintId, resolutionNotes)` → status `resolved`, sets `resolution`, `resolved_by` (from `supabase.auth.getUser()`), `resolved_at`

### Tracking (`track_complaint` RPC)

Called from `publicApi.trackComplaint`. Customer tracks complaint by reference.

---

## 6. Dashboard Metrics

### `get_dashboard_metrics` RPC

Called from `staffApi.getDashboardMetrics(orgId)`.

- Parameter: `p_org_id`
- Returns metrics record (fields NOT VERIFIED — likely: total applications, by-status counts, pending documents, etc.)

### Unresolved complaints fallback

`staffApi.getDashboardMetrics` also runs a direct query on `complaints`:

```sql
SELECT count(*) FROM complaints
WHERE org_id = $1
  AND status NOT IN ('resolved','closed')
```

This is non-fatal: if the query fails, the RPC value is used. Ensures unresolved complaints are always excluded from resolved counts.

---

## 7. Content Management (Staff CMS)

### FAQ items (`faq_items`)
- Fields: `category`, `question`, `answer`, `display_order`, `is_published`
- Public page reads where `is_published = true`, ordered by `display_order`
- Staff editor upserts rows

### About page content (`about_page_content`)
- Public page reads with `DEFAULT_ABOUT` fallback if DB empty
- Staff editor upserts rows

### Management team (`management_team`)
- Fields: `name`, `position`, `category`, `department`, `is_ceo`, `short_bio`, `full_bio`, `qualifications`, `image_url`, `linkedin_url`, `is_published`, `display_order`
- Public page reads where `is_published = true`; falls back to local `src/data/management.ts` (all unpublished placeholders, empty names)
- Staff CMS manages rows + `management-photos` storage bucket

### Loan products & types (`loan_products`, `loan_types`)
- Staff `SettingsPage` manages products (CRUD + toggle active) and types (CRUD)
- `mfb_admin` only
- Direct table writes (not RPC) — relies on RLS for authorization

---

## 8. Public Application Submission Flow

1. Customer completes 5-step wizard on `/apply`
2. `submitApplication` → `submit_public_application` RPC
   - Creates `loan_applications` row (status `new_application`)
   - Creates/links `customers` row
3. Customer uploads documents → `DocumentUploader`
   - Files to `documents` bucket (signed URL, 300s)
   - Rows in `application_documents`
   - Client-side OCR optional
4. Staff reviews pipeline → assigns officer → reviews documents → credit assessment → decides
5. Status transitions recorded in `application_status_history`
6. Customer tracks via `/track` → `track_application` RPC

---

## 9. NOT VERIFIED Business Logic

| Item | Reason |
|---|---|
| Exact RPC function bodies (PL/pgSQL) | Migrations not in repo |
| Valid state-transition graph | Not enforced in frontend; server-side only |
| Role-to-action authorization matrix | RLS policies not in repo |
| `get_dashboard_metrics` return schema | RPC result not inspected |
| `submit_public_application` payload schema | RPC input not inspected |
| Whether `simulate_disbursement` actually moves to `ready_for_disbursement` | Not confirmed |
| Webhook firing on status changes | n8n not in repo; NOT VERIFIED |
| Email/SMS notification triggers | Not found in source |
