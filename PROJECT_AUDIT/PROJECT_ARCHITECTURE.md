# Project Architecture — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)
**Brand:** CLOBANS FINANCE (also referenced as CLOBAN FINANCE in UI strings)
**Location:** Kuje, Abuja (per `src/config/brand.ts`)

## 1. Technology Stack

| Layer | Technology | Version | Source |
|---|---|---|---|
| Language | TypeScript | — | `package.json` |
| UI framework | React | 19.3.1 | `package.json` |
| Build tool | Vite | — | `vite.config.ts`, `package.json` |
| Styling | Tailwind CSS | v4 | `package.json` |
| Routing | react-router-dom | — | `src/App.tsx` |
| Form management | react-hook-form | 7.90.0 | `package.json` |
| Schema validation | zod | 4.6.7 | `package.json` |
| Icons | lucide-react | — | `package.json` |
| Charts | recharts | 3.10.1 | `package.json` |
| Backend / BaaS | Supabase | — | `@supabase/supabase-js` 2.118.0 |
| Edge function runtime | Deno (Supabase Edge Functions) | — | `supabase/functions/` |
| OCR (client-side) | tesseract.js | 7.0.0 | `package.json` |
| PDF (client-side) | pdfjs-dist | 6.4.299 | `package.json` |
| Deployment | Vercel | — | `vercel.json` |

**Path alias:** `@` maps to `src/` (per `tsconfig.json` / Vite config).

## 2. High-Level Architecture

```
Browser (React SPA, Vite dev / Vercel build)
        |
        | HTTPS (REST + Realtime)
        v
Supabase Platform
  ├─ Auth (email/password, persistSession, autoRefreshToken, detectSessionInUrl)
  ├─ Database (PostgreSQL, Row Level Security implied)
  ├─ Storage (buckets: documents, management-photos; signed URLs 300s)
  ├─ Edge Functions (manage-staff-user, Deno, service_role key server-side)
  └─ RPC functions (business logic in PL/pgSQL)
        |
        | Webhooks (HTTPS)
        v
n8n (automation; NOT VERIFIED — no workflow exports in repo)
```

**Frontend→Backend pattern:** All data access goes through the single browser Supabase client (`src/lib/supabase.ts`) using the publishable key. Service modules (`src/services/publicApi.ts`, `src/services/staffApi.ts`) wrap `supabase.from(...)` table queries and `supabase.rpc(...)` calls. Business-logic mutations (status transitions, credit assessment, approve/decline, disbursement simulation) are delegated to server-side RPC functions.

## 3. Module Map

### `src/` root
| File | Responsibility |
|---|---|
| `App.tsx` | Route table: public routes under `PublicLayout`; staff routes under `ProtectedRoute → StaffShell → StaffLayout`; `*` → `NotFoundPage` |
| `index.css` | Global styles / Tailwind v4 directives |
| `main.tsx` | React entry point; mounts `<App />` |

### `src/app/`
| File | Responsibility |
|---|---|
| `navigation.ts` | `STAFF_NAV` — 8 role-filtered sidebar items for staff shell |

### `src/assets/`
Static assets (images, logos). Contents not individually enumerated in this audit.

### `src/components/`
Shared UI components:
| File | Responsibility |
|---|---|
| `Button.tsx` | Base button component |
| `Field.tsx` | `TextField`, `SelectField`, `TextAreaField`; `FieldShell` with a11y |
| `Modal.tsx` + `ConfirmDialog` | Modal primitives |
| `DataTable.tsx` + `Pagination` | Reusable table with pagination |
| `feedback.tsx` | `Spinner`, `EmptyState`, `Alert` |
| `StatusBadge.tsx` | Status pill rendering |
| `seo/SEO.tsx` | SEO head component |
| `ui/` | `ContactForm.tsx`, `ProductCard.tsx`, `ProcessStepper.tsx`, `ApplicationStatus.tsx`, `FAQAccordion.tsx`, `SectionHeading.tsx`, `SecondaryButton.tsx`, `TrustIndicator.tsx` (+`TRUST_INDICATORS`), `Breadcrumbs.tsx`, `PrimaryButton.tsx`, `SEO.tsx`, `Toast.tsx` (+`ToastProvider`/`useToast`), `BrandLogo.tsx`, `PublicHeader.tsx`, `PublicFooter.tsx`, `CookieConsent.tsx` |

### `src/config/`
| File | Responsibility |
|---|---|
| `brand.ts` | Brand constants: name, location (Kuje Abuja), phone, email, address, colors, nav, products; social links empty |

### `src/data/`
| File | Responsibility |
|---|---|
| `products.ts` | `financingProducts` (sme-business-loans, asset-backed-finance, equipment-finance, working-capital-finance); all figures/rates intentionally placeholders |
| `management.ts` | `managementTeam` (all unpublished placeholders, empty names); `publishedManagement` filter |

### `src/hooks/`
| File | Responsibility |
|---|---|
| `usePageSeo.ts` | Page-level SEO helper (read during exploration; contents not re-read in this session) |

### `src/lib/`
| File | Responsibility |
|---|---|
| `env.ts` | Env validation: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_APP_NAME` (default `'CLOBANS FINANCE'`) |
| `format.ts` | Formatting helpers incl. `formatNaira`, `formatDate` |
| `supabase.ts` | Single browser Supabase client; publishable key only; `persistSession`, `autoRefreshToken`, `detectSessionInUrl` |
| `loanCalculator.ts` | `calculateLoan` supporting `flat` and `reducing_balance` interest methods |

### `src/features/auth/`
| File | Responsibility |
|---|---|
| `AuthProvider.tsx` | Loads session + memberships from `organization_members`/`member_roles`/`platform_roles`; `signIn`/`signOut`; `hasRole`; `isStaffSession`; `isPlatformAdmin`; `activeOrg` |
| `auth-context.ts` | `AuthContext` / `AuthState` (consumed by `useAuth.ts`) |
| `useAuth.ts` | Context hook; throws if used outside `<AuthProvider>` |
| `ProtectedRoute.tsx` | Route guard; `roles`/`platformOnly` props; explicitly notes real protection is RLS + DB functions (UX-only guard) |

### `src/pages/public/`
| File | Responsibility |
|---|---|
| `HomePage.tsx` | Landing page |
| `AboutPage.tsx` | About; reads `about_page_content` table with `DEFAULT_ABOUT` fallback |
| `Management.tsx` | Management/leadership; reads `management_team` table; fallback to local `data/management.ts` |
| `ProductsPage.tsx` | Product listing; reads `loan_products` + `loan_types` |
| `ProductDetailPage.tsx` | Product detail (`src/pages/public/products/ProductDetailPage.tsx`) |
| `HowItWorksPage.tsx` | 6-step process |
| `EligibilityPage.tsx` | Requirements + document checklist |
| `FAQPage.tsx` | FAQs from `faq_items` table with fallback |
| `ContactPage.tsx` | Contact; uses `ContactForm` |
| `ApplyPage.tsx` | 5-step application wizard |
| `TrackPage.tsx` | Application tracking via `track_application` RPC |
| `SubmitComplaintPage.tsx` | Public complaint submission |
| `TrackComplaintPage.tsx` | Complaint tracking via `track_complaint` RPC |
| `NotFoundPage.tsx` | 404 |
| `DocumentUploader.tsx` | Document upload; `documents` bucket; signed URL 300s; OCR |

### `src/pages/staff/`
| File | Responsibility |
|---|---|
| `StaffShell.tsx` | Staff layout shell |
| `StaffLayout.tsx` | Staff layout |
| `PipelinePage.tsx` | Loan pipeline; `DataTable` of `loan_applications`; status filter |
| `ApplicationDetailPage.tsx` | Application detail; documents, notes, status transitions, approve/decline modal, simulate disbursement |
| `DocumentReview.tsx` | Document accept/reject/replacement; OCR panel; `createSignedUrl` 300s |
| `CreditAssessment.tsx` | Credit score, DTI, risk tier, notes → `submit_credit_assessment` RPC |
| `ComplaintsBoard.tsx` | Complaints; mark investigating, resolve |
| `SettingsPage.tsx` | Loan products + types management (mfb_admin only) |
| `AuditLogsPage.tsx` | `application_status_history` audit trail |
| `ManagementTeamPage.tsx` | Management team; `management-photos` bucket; About/FAQ tabs |
| `ProfilePage.tsx` | `supabase.auth.updateUser`; manage-staff-user edge function invocations |
| `FaqContentEditor.tsx` | `faq_items` table upsert |
| `AboutContentEditor.tsx` | `about_page_content` table upsert |
| `LoanTypesPage.tsx` | `loan_types` table |
| `OverviewPage.tsx` | Dashboard metrics via `get_dashboard_metrics` RPC |

### `src/services/`
| File | Responsibility |
|---|---|
| `publicApi.ts` | Public RPC wrappers: `getPublicOrg`, `getActiveProducts`, `submitApplication`, `trackApplication`, `submitComplaint`, `trackComplaint` |
| `staffApi.ts` | Staff RPC/table wrappers: `getPipeline`, `getApplicationDetails`, `assignOfficer`, `addApplicationNote`, `updateDocumentReviewStatus`, `transitionApplicationStatus`, `submitCreditAssessment`, `decideApplication`, `simulateDisbursement`, `getComplaints`, `markComplaintInvestigating`, `resolveComplaint`, `getDashboardMetrics`, `getAdminProducts`, `toggleProductStatus`, `createLoanProduct`, `getAuditLogs` |

### `src/utils/`
| File | Responsibility |
|---|---|
| `loanCalculator.ts` | `calculateLoan` (flat / reducing_balance) |

### `supabase/`
| Path | Responsibility |
|---|---|
| `config.toml` | Supabase CLI project configuration |
| `functions/manage-staff-user/index.ts` | Deno edge function: staff user CRUD (list/create/reset_password/update_role/delete); `mfb_admin` required; CORS allow-all; `service_role` from `Deno.env` |
| `.temp/linked-project.json` | Linked project reference (not read) |
| `.temp/cli-latest` | CLI version reference (not read) |

### Config files (root)
| File | Responsibility |
|---|---|
| `package.json` | Dependencies, scripts (`dev` = `vite`, `build` = `tsc -b && vite build`) |
| `tsconfig.json` | TypeScript config, `@` path alias |
| `vite.config.ts` | Vite config |
| `vercel.json` | Vercel deployment config (SPA rewrite) |
| `index.html` | HTML entry point |

## 4. Data Flow

**Public (customer) flow:**
1. Browser loads SPA; `AuthProvider` restores session from Supabase.
2. Customer browses products → applies via `ApplyPage` (5-step wizard).
3. `submitApplication` calls RPC `submit_public_application` → creates `loan_applications` row + `customers` row.
4. Customer uploads documents → `DocumentUploader` → `documents` bucket (signed URL, 300s expiry) + `application_documents` row.
5. Customer tracks status → `track_application` RPC.
6. Customer submits complaint → `submit_public_complaint` RPC → `complaints` row.

**Staff (internal) flow:**
1. Staff logs in; `AuthProvider` loads memberships from `organization_members`/`member_roles`/`platform_roles`.
2. `ProtectedRoute` gates staff routes (UX-only; RLS enforces server-side).
3. Staff views pipeline → `getPipeline` (direct `loan_applications` select).
4. Staff reviews application → `getApplicationDetails` (joined select incl. documents, notes, history).
5. Staff reviews documents → `updateDocumentReviewStatus` on `application_documents` (accept/reject/replacement).
6. Staff runs credit assessment → `submit_credit_assessment` RPC.
7. Staff transitions status → `transition_application` RPC.
8. Staff approves/declines → `decide_application` RPC.
9. Staff simulates disbursement → `simulate_disbursement` RPC.
10. Staff manages complaints → `getComplaints`, `markComplaintInvestigating`, `resolveComplaint`.
11. Staff manages products → direct `loan_products`/`loan_types` table writes (`SettingsPage`).
12. All status changes recorded in `application_status_history` (audit trail).

**n8n automation (NOT VERIFIED):**
Webhook references exist in code for `new-application`, `health`, `outbox-wake` triggers with a webhook secret. No n8n workflow export files found in repo. n8n instance URL/config not documented in source.

## 5. Auth Model

- **Authentication:** Supabase Auth (email/password), `persistSession`, `autoRefreshToken`, `detectSessionInUrl`.
- **Authorization (application-level):** Roles loaded from `organization_members` + `member_roles` (org-scoped) and `platform_roles` (platform-scoped). Roles: `mfb_admin`, `branch_manager`, `loan_officer`, `loan_approver`, `kyc_reviewer`, `reconciliation_officer`, `compliance_officer`, `support_officer`, `auditor`, `customer`. Platform role separate: `platform_roles` table.
- **Enforcement:** `ProtectedRoute` is documented as UX-only. Real enforcement stated to be Row Level Security (RLS) + database functions — NOT verifiable from frontend source alone (migrations/RLS policies not in repo).
- **Staff user management:** `manage-staff-user` edge function (Deno) uses `service_role` key server-side; requires `mfb_admin`; CORS allow-all.

## 6. Storage

| Bucket | Purpose | Access pattern |
|---|---|---|
| `documents` | Customer application documents | Signed URLs, 300s expiry |
| `management-photos` | Management team photos | Public/unsigned (read via `image_url`) |

## 7. Key Design Decisions (observed)

- **Thick database, thin frontend:** Business logic lives in RPC functions; frontend service layer is mostly pass-through.
- **Single browser client:** One Supabase client instance shared app-wide; publishable key only.
- **Fallback content:** Public pages fall back to local constants when DB content is missing/unpublished (`DEFAULT_ABOUT`, `FALLBACK_FAQS`, `publishedManagement`).
- **Client-side OCR:** No external OCR API; runs tesseract.js/pdfjs-dist in browser; `MAX_PDF_PAGES=3`; `pdf.worker.min.js` loaded from cdnjs CDN.
- **Idempotency:** Public complaint submission uses `crypto.randomUUID()` as idempotency key.

## 8. What Is NOT in the Repository (UNKNOWN / NOT VERIFIED)

- Database migration files (schema, RLS policies, RPC function definitions) — not found in repo.
- n8n workflow export JSON files — not found.
- `.env` file / `.env.example` — not found.
- CI/CD configuration (GitHub Actions, etc.) — not found.
- Test files — not found.
- Supabase project reference details (project ID, region) — not in repo.
