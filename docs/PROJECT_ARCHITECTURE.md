# Project Architecture — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (also referenced as CLOBAN FINANCE in UI strings — official brand name to be confirmed with the client before any brand-wide text change)  
**Location:** Kuje, Abuja, Nigeria  
**Audit date:** 2026-11-28 (read-only)  
**Status:** Phase 0 complete — read-only audit only. No implementation changes made. See `docs/PHASE_COMPLETION_LOG.md`.

## 1. Technology Stack

| Layer | Technology | Version | Source |
|---|---|---|---|
| Language | TypeScript | ~6.0.3 | `package.json` |
| UI framework | React | 19.3.1 | `package.json` |
| Build tool | Vite | 8.3.4 | `package.json` |
| Styling | Tailwind CSS | 4.3.3 | `package.json` |
| Routing | react-router-dom | 7.18.4 | `package.json` |
| Forms | react-hook-form | 7.90.0 | `package.json` |
| Validation | zod | 4.6.7 | `package.json` |
| Icons | lucide-react | 1.61.0 | `package.json` |
| Charts | recharts | 3.10.1 | `package.json` |
| Backend | Supabase (PostgreSQL, Auth, Storage, Edge Functions, RPCs) | @supabase/supabase-js 2.118.0 | `package.json` |
| Edge runtime | Deno (Supabase Edge Functions) | — | `supabase/functions/` |
| OCR (client-side) | tesseract.js | 7.0.0 | `package.json` |
| PDF (client-side) | pdfjs-dist | 6.4.299 | `package.json` |
| Frontend hosting | Vercel | — | `vercel.json` |
| Automation | n8n | — | Webhook references in `.env.local`; instance/workflows NOT in repo |

**Path alias:** `@` → `src/` (configured in `tsconfig.json` and `vite.config.ts`).  
**Build command:** `tsc -b && vite build` (type-check then bundle).  
**Dev command:** `vite`.

## 2. High-Level Architecture

```
Browser (React SPA, Vite dev / Vercel build)
        |
        | HTTPS (REST + Realtime)
        v
Supabase Platform
  ├─ Auth (email/password; persistSession, autoRefreshToken, detectSessionInUrl)
  ├─ Database (PostgreSQL; RLS implied — NOT verifiable from repo; no migration files)
  ├─ Storage (buckets: `documents` signed URLs 300s; `management-photos`)
  ├─ Edge Functions (`manage-staff-user`, Deno, `service_role` key server-side)
  └─ RPC functions (business logic in PL/pgSQL)
        |
        | Webhooks (HTTPS)
        v
n8n (automation — NOT verified; no workflow exports in repo)
```

**Frontend→Backend pattern:** all data access goes through the single browser Supabase client (`src/lib/supabase.ts`) using the publishable (anon) key only. Service modules (`src/services/publicApi.ts`, `src/services/staffApi.ts`) wrap `supabase.from(...)` table queries and `supabase.rpc(...)` calls. Business-logic mutations live in server-side RPC functions (`transition_application`, `decide_application`, `submit_credit_assessment`, `simulate_disbursement`, `get_dashboard_metrics`, etc.).

## 3. Module Map

| Directory | Responsibility |
|---|---|
| `src/` root | `App.tsx` route table; `main.tsx` entry; `index.css` global styles |
| `src/app/` | `navigation.ts` — `STAFF_NAV` role-filtered sidebar items |
| `src/assets/` | Static images/logos |
| `src/components/` | Shared UI: `Button`, `Field` (TextField/SelectField/TextAreaField), `Modal` + `ConfirmDialog`, `DataTable` + `Pagination`, `feedback` (Spinner/EmptyState/Alert), `StatusBadge`, `SEO`, `Toast` (+provider/hook) |
| `src/components/layout/` | `PublicHeader`, `PublicFooter`, `BrandLogo`, `CookieConsent` |
| `src/components/seo/` | `SEO.tsx` |
| `src/components/ui/` | Page-level UI: `ContactForm`, `ProductCard`, `ProcessStepper`, `ApplicationStatus`, `FAQAccordion`, `SectionHeading`, `PrimaryButton`, `SecondaryButton`, `TrustIndicator`, `Breadcrumbs` |
| `src/config/` | `brand.ts` — brand constants (name, Kuje Abuja, phone, email, address, colors, nav, products) |
| `src/data/` | `products.ts` (placeholder financing products), `management.ts` (placeholder/empty management team) |
| `src/hooks/` | `usePageSeo.ts` |
| `src/lib/` | `env.ts` (env validation), `format.ts` (Naira/date formatting), `supabase.ts` (single browser client, publishable key only), `loanCalculator.ts` (flat / reducing_balance math), `ocr.ts` |
| `src/features/auth/` | `AuthProvider`, `auth-context`, `useAuth`, `ProtectedRoute` (documented UX-only; real enforcement expected at RLS + DB layer) |
| `src/pages/public/` | Home, About, Management, Products, ProductDetail, HowItWorks, Eligibility, FAQ, Contact, Apply (5-step wizard), Track, SubmitComplaint, TrackComplaint, NotFound, DocumentUploader |
| `src/pages/staff/` | StaffLayout, PipelinePage, ApplicationDetailPage, DocumentReview, CreditAssessment, ComplaintsBoard, SettingsPage, AuditLogsPage, ManagementTeamPage, FaqContentEditor, AboutContentEditor, LoanTypesPage, OverviewPage, ProfilePage |
| `src/services/` | `publicApi.ts` (public RPC wrappers), `staffApi.ts` (staff RPC/table wrappers) |
| `src/utils/` | `format.ts`, `loanCalculator.ts`, `ocr.ts` |
| `supabase/` | `functions/manage-staff-user/index.ts` (Deno staff CRUD via service_role), `.temp/` (CLI references) |
| Root config | `package.json`, `tsconfig.json`, `vite.config.ts`, `vercel.json`, `index.html` |

## 4. Data Flow

**Public (customer) flow:**
1. Browser restores Supabase Auth session.
2. Customer browses products → applies via `/apply` 5-step wizard → `submit_public_application` RPC creates `loan_applications` + `customers` rows.
3. Customer uploads documents → `DocumentUploader` → `documents` bucket (signed URL, 300s) + `application_documents` row; client-side OCR optional.
4. Customer tracks status via `/track` → `track_application` RPC.
5. Customer submits complaint → `submit_public_complaint` RPC → `complaints` row (idempotency key `crypto.randomUUID()`).

**Staff (internal) flow:**
1. Staff logs in; `AuthProvider` loads org memberships from `organization_members`/`member_roles` and platform roles from `platform_roles`.
2. `ProtectedRoute` gates staff routes (UX-only).
3. Staff views pipeline → `getPipeline` (direct `loan_applications` select by `org_id`).
4. Staff reviews application → `getApplicationDetails` (joined select incl. documents, notes, status history).
5. Staff reviews documents → `updateDocumentReviewStatus` on `application_documents`.
6. Staff runs credit assessment → `submit_credit_assessment` RPC.
7. Staff transitions status → `transition_application` RPC; approves/declines → `decide_application` RPC.
8. Staff simulates disbursement → `simulate_disbursement` RPC (simulation only — no real payment gateway).
9. Staff manages complaints → `getComplaints`, `markComplaintInvestigating`, `resolveComplaint`.
10. Staff manages products/types → direct `loan_products`/`loan_types` table writes (`SettingsPage`, `mfb_admin` only).
11. All status changes recorded in `application_status_history`.

**n8n automation (unverified):** webhook references for `new-application`, `health`, `outbox-wake` exist in environment config; no workflow export files or instance config in repo.

## 5. Auth Model

- **Authentication:** Supabase Auth email/password only. No social providers, no MFA observed.
- **Roles (org-scoped, `member_roles`):** `mfb_admin`, `branch_manager`, `loan_officer`, `loan_approver`, `kyc_reviewer`, `reconciliation_officer`, `compliance_officer`, `support_officer`, `auditor`, `customer`.
- **Platform role (`platform_roles`):** separate platform-level admin flag (`isPlatformAdmin`).
- **Enforcement:** `ProtectedRoute` is client-side UX only. Real enforcement is expected to be RLS + database functions — NOT verifiable from frontend source (no migration/RLS files in repo).

## 6. What Is NOT in the Repository

- Database migration files (DDL, RLS policies, RPC function definitions) — **not found**.
- `.env` / `.env.example` — not found (env var names must be inferred from source).
- Test files (`*.test.*`, `*.spec.*`) — not found.
- CI/CD configuration — not found.
- n8n workflow export JSON files — not found.
- API documentation (OpenAPI/Swagger) — not found.
- Supabase project reference details — not in repo.

## 7. Known Brand Inconsistency

`src/config/brand.ts` uses `CLOBANS FINANCE`; some UI strings and commit history reference `CLOBAN FINANCE`. Confirm the official brand name with the client before changing brand-wide text (per the master upgrade specification, Section 14).
