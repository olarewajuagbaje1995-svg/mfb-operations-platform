# Feature Inventory — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)
**Brand:** CLOBANS FINANCE

Every feature observed in source code, grouped by area. "Source" references the file implementing the feature. Placeholder/unpublished content is flagged.

---

## A. Public-Facing Features (Customer Portal)

### A1. Home Page
- **File:** `src/pages/public/HomePage.tsx`
- **Description:** Landing page for CLOBANS FINANCE.
- **Status:** Present.
- **Data:** Static + brand config.

### A2. About Page
- **File:** `src/pages/public/AboutPage.tsx`
- **Description:** Institutional about page.
- **Data source:** `about_page_content` table (Supabase) with `DEFAULT_ABOUT` fallback.
- **Status:** Present; dynamic with fallback.

### A3. Management / Leadership Page
- **File:** `src/pages/public/Management.tsx`
- **Description:** Leadership team profiles (CEO spotlight, Board, Executives, Departmental).
- **Data source:** `management_team` table (`is_published = true`); fallback to `src/data/management.ts` (`publishedManagement` — all unpublished placeholders, empty names).
- **Status:** Present; dynamic table currently empty (fallback shows placeholders).
- **Images:** `management-photos` storage bucket (`image_url`); initials fallback when no image.

### A4. Products Page
- **File:** `src/pages/public/ProductsPage.tsx`
- **Description:** Financing product listing.
- **Data source:** `loan_products` + `loan_types` tables.
- **Local data:** `src/data/products.ts` `financingProducts` (sme-business-loans, asset-backed-finance, equipment-finance, working-capital-finance) — all figures/rates intentionally placeholders.
- **Status:** Present.

### A5. Product Detail Page
- **File:** `src/pages/public/products/ProductDetailPage.tsx`
- **Description:** Individual product detail view.
- **Status:** Present.

### A6. How It Works Page
- **File:** `src/pages/public/HowItWorksPage.tsx`
- **Description:** Six-step financing process (Choose product → Check eligibility → Complete application → Upload documents → Application review → Financing decision).
- **Status:** Present; static content.

### A7. Eligibility Page
- **File:** `src/pages/public/EligibilityPage.tsx`
- **Description:** General requirements + document categories (Identity, Business, Financial, Supporting) + interactive checklist.
- **Status:** Present; static content.

### A8. FAQ Page
- **File:** `src/pages/public/FAQPage.tsx`
- **Description:** Searchable, category-filterable FAQ accordions.
- **Data source:** `faq_items` table (`is_published = true`); fallback `FALLBACK_FAQS`.
- **Status:** Present; dynamic with fallback.

### A9. Contact Page
- **File:** `src/pages/public/ContactPage.tsx`
- **Component:** `src/components/ui/ContactForm.tsx`
- **Description:** Public enquiry form (category, subject, description, name, phone, email).
- **Backend:** `submitComplaint` → RPC `submit_public_complaint` → `complaints` table. Uses idempotency key (`crypto.randomUUID()`).
- **Default org slug:** `'demo-mfb'`.
- **Status:** Present.

### A10. Apply Page (Loan Application Wizard)
- **File:** `src/pages/public/ApplyPage.tsx`
- **Description:** 5-step application wizard (personal, business, financing, documents, review/submit).
- **Backend:** `submitApplication` → RPC `submit_public_application`.
- **Document upload:** `DocumentUploader` → `documents` bucket; signed URL 300s; OCR via tesseract.js/pdfjs-dist; `MAX_PDF_PAGES=3`.
- **Status:** Present.

### A11. Track Application Page
- **File:** `src/pages/public/TrackPage.tsx`
- **Description:** Customer tracks application status by reference.
- **Backend:** `trackApplication` → RPC `track_application`.
- **Status:** Present.

### A12. Submit Complaint Page
- **File:** `src/pages/public/SubmitComplaintPage.tsx`
- **Description:** Public complaint submission form.
- **Backend:** `submitComplaint` → RPC `submit_public_complaint`.
- **Status:** Present.

### A13. Track Complaint Page
- **File:** `src/pages/public/TrackComplaintPage.tsx`
- **Description:** Customer tracks complaint status.
- **Backend:** `trackComplaint` → RPC `track_complaint`.
- **Status:** Present.

### A14. Not Found Page
- **File:** `src/pages/public/NotFoundPage.tsx`
- **Description:** 404 fallback for unmatched routes (`*` in `App.tsx`).
- **Status:** Present.

### A15. Document Uploader Component
- **File:** `src/pages/public/DocumentUploader.tsx` (also used in staff flow)
- **Description:** File upload to `documents` storage bucket; signed URL (300s expiry); client-side OCR.
- **Status:** Present.

---

## B. Staff / Operations Features (Internal Dashboard)

### B1. Staff Shell & Layout
- **Files:** `src/pages/staff/StaffShell.tsx`, `src/pages/staff/StaffLayout.tsx`
- **Description:** Staff dashboard shell with sidebar navigation.
- **Navigation:** `src/app/navigation.ts` `STAFF_NAV` — 8 role-filtered sidebar items.
- **Status:** Present.

### B2. Pipeline Page
- **File:** `src/pages/staff/PipelinePage.tsx`
- **Description:** Loan application pipeline table (`DataTable` of `loan_applications`) with status filter.
- **Backend:** `getPipeline` (direct select from `loan_applications` by `org_id`).
- **Status:** Present.

### B3. Application Detail Page
- **File:** `src/pages/staff/ApplicationDetailPage.tsx`
- **Description:** Full application view: documents, notes, status transitions, approve/decline modal, simulate disbursement.
- **Backend:** `getApplicationDetails` (joined select incl. products, customers, documents, status history, notes).
- **Status:** Present.

### B4. Document Review
- **File:** `src/pages/staff/DocumentReview.tsx`
- **Description:** Per-document accept / reject / replacement-requested; OCR panel; `createSignedUrl` (300s) for secure viewing.
- **Backend:** `updateDocumentReviewStatus` (updates `review_status`, `reviewer_id`, `reviewed_at`, `review_comment`, `ocr_extracted_text`).
- **Status:** Present.

### B5. Credit Assessment
- **File:** `src/pages/staff/CreditAssessment.tsx`
- **Description:** Credit score, DTI ratio, risk tier, notes entry.
- **Backend:** `submitCreditAssessment` → RPC `submit_credit_assessment`.
- **Status:** Present.

### B6. Status Transition / Approve / Decline
- **File:** `src/pages/staff/ApplicationDetailPage.tsx` (modal)
- **Description:** Transition application between statuses; approve or decline with reason.
- **Backend:** `transitionApplicationStatus` → RPC `transition_application`; `decideApplication` → RPC `decide_application` (decision: `approve` | `decline`).
- **Status:** Present.

### B7. Simulate Disbursement
- **File:** `src/pages/staff/ApplicationDetailPage.tsx`
- **Description:** Simulate loan disbursement for an approved application.
- **Backend:** `simulateDisbursement` → RPC `simulate_disbursement`.
- **Status:** Present.

### B8. Complaints Board
- **File:** `src/pages/staff/ComplaintsBoard.tsx`
- **Description:** Staff complaint queue with search + status filter (new/investigating/resolved); mark investigating; resolve with resolution notes.
- **Backend:** `getComplaints`, `markComplaintInvestigating`, `resolveComplaint`.
- **Status:** Present.

### B9. Settings — Loan Products & Types
- **File:** `src/pages/staff/SettingsPage.tsx`
- **Description:** Create/edit/delete loan products and loan types; toggle product active status.
- **Access:** `mfb_admin` only.
- **Backend:** Direct `loan_products`/`loan_types` table writes + `createLoanProduct`/`toggleProductStatus` service wrappers.
- **Status:** Present.

### B10. Audit Logs Page
- **File:** `src/pages/staff/AuditLogsPage.tsx`
- **Description:** Immutable history of application status transitions (from → to, reason, timestamp, applicant).
- **Access:** `mfb_admin`, `branch_manager`, `auditor`, `compliance_officer`.
- **Backend:** `getAuditLogs` → `application_status_history` table (limit 100).
- **Status:** Present.

### B11. Management Team Page (Staff CMS)
- **File:** `src/pages/staff/ManagementTeamPage.tsx`
- **Description:** Staff-side management of team members; About/FAQ tabs; `management-photos` storage bucket.
- **Status:** Present.

### B12. FAQ Content Editor (Staff CMS)
- **File:** `src/pages/staff/FaqContentEditor.tsx`
- **Description:** Upsert FAQ items into `faq_items` table.
- **Status:** Present.

### B13. About Content Editor (Staff CMS)
- **File:** `src/pages/staff/AboutContentEditor.tsx`
- **Description:** Upsert about-page content into `about_page_content` table.
- **Status:** Present.

### B14. Loan Types Page (Staff CMS)
- **File:** `src/pages/staff/LoanTypesPage.tsx`
- **Description:** Manage `loan_types` table rows.
- **Status:** Present.

### B15. Overview Page (Dashboard)
- **File:** `src/pages/staff/OverviewPage.tsx`
- **Description:** Dashboard KPIs.
- **Backend:** `getDashboardMetrics` → RPC `get_dashboard_metrics` + direct `complaints` count fallback for unresolved tickets.
- **Status:** Present.

### B16. Profile Page
- **File:** `src/pages/staff/ProfilePage.tsx`
- **Description:** User profile update via `supabase.auth.updateUser`; staff user management via `manage-staff-user` edge function.
- **Status:** Present.

### B17. Login Page
- **File:** `src/pages/staff/LoginPage.tsx`
- **Description:** Staff login with `loginSchema` zod validation.
- **Status:** Present.

---

## C. Cross-Cutting Features

### C1. Authentication
- **Files:** `src/features/auth/AuthProvider.tsx`, `auth-context.ts`, `useAuth.ts`, `ProtectedRoute.tsx`
- **Capabilities:** Session restore, sign-in/sign-out, role checks (`hasRole`, `isStaffSession`, `isPlatformAdmin`), active organization.
- **Roles:** `mfb_admin`, `branch_manager`, `loan_officer`, `loan_approver`, `kyc_reviewer`, `reconciliation_officer`, `compliance_officer`, `support_officer`, `auditor`, `customer`; platform role via `platform_roles`.
- **Enforcement note:** `ProtectedRoute` documented as UX-only; real enforcement is RLS + DB functions (not verifiable from frontend source).
- **Status:** Present.

### C2. Row Level Security (implied)
- **Mechanism:** RLS policies on tables (not verifiable — migrations not in repo).
- **Enforcement point:** Database layer, not frontend.
- **Status:** NOT VERIFIED (inferred from code comments).

### C3. Content Management System (Staff)
- **Tables managed:** `faq_items`, `about_page_content`, `management_team`, `loan_products`, `loan_types`.
- **Storage bucket:** `management-photos`.
- **Status:** Present (partial — management table currently empty/unpublished).

### C4. Audit Trail
- **Table:** `application_status_history`.
- **Fields:** `from_status`, `to_status`, `reason`, `created_at`, `changed_by`, linked `loan_applications`.
- **Status:** Present.

### C5. Local OCR (client-side)
- **Libraries:** tesseract.js 7.0.0, pdfjs-dist 6.4.299.
- **Limits:** `MAX_PDF_PAGES=3`; `pdf.worker.min.js` from cdnjs CDN.
- **Status:** Present (client-side; no server OCR).

### C6. Loan Calculator
- **File:** `src/utils/loanCalculator.ts`
- **Functions:** `calculateLoan` supporting `flat` and `reducing_balance` interest methods.
- **Status:** Present.

### C7. Form Validation
- **Library:** react-hook-form 7.90.0 + zod 4.6.7.
- **Schema:** `loginSchema` (LoginPage); ApplyPage wizard (5 steps, not individually enumerated).
- **Status:** Present.

### C8. Notifications / Toast
- **Components:** `Toast.tsx`, `ToastProvider`, `useToast` in `src/components/ui/`.
- **Status:** Present.

### C9. SEO
- **Component:** `SEO.tsx` + `usePageSeo` hook.
- **Status:** Present.

### C10. Cookie Consent
- **Component:** `CookieConsent.tsx`.
- **Status:** Present.

### C11. Brand Configuration
- **File:** `src/config/brand.ts`
- **Contents:** Name (CLOBANS FINANCE), location (Kuje Abuja), phone, email, address, colors, nav, products; social links empty.
- **Status:** Present.

---

## D. Features NOT Present / NOT Verified

| Feature | Observation |
|---|---|
| n8n workflow automation | Webhook references (`new-application`, `health`, `outbox-wake`) exist in code, but no n8n workflow export files in repo; n8n instance/config not documented. |
| Email service integration | No email provider (Resend, SendGrid, SMTP) found in source; notification mechanism unknown. |
| SMS integration | No SMS provider found. |
| Payment/disbursement gateway | `simulate_disbursement` RPC exists but actual disbursement integration NOT VERIFIED. |
| File virus scanning | Not found. |
| Multi-factor authentication | Not found (Supabase Auth email/password only). |
| Social login (Google, etc.) | Not found. |
| Unit/integration tests | No test files found in repo. |
| CI/CD pipeline | No CI config found in repo. |
| API documentation | No OpenAPI/Swagger/docs found in repo. |
| Environment example file | No `.env.example` found. |
