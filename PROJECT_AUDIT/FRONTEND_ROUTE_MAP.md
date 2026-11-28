# Frontend Route Map — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)
**Source of truth:** `src/App.tsx` (full route table); `src/features/auth/ProtectedRoute.tsx`; `src/pages/staff/StaffShell.tsx`; `src/app/navigation.ts`

## Routing Architecture

- **Router:** react-router-dom (browser history, SPA).
- **Entry:** `src/main.tsx` mounts `<App />`.
- **Layout strategy:**
  - Public routes → `PublicLayout`
  - Staff routes → `ProtectedRoute` → `StaffShell` → `StaffLayout`
  - Catch-all `*` → `NotFoundPage`
- **Route guard:** `ProtectedRoute` accepts `roles` and `platformOnly` props. It is explicitly documented as **UX-only**; real enforcement is Row Level Security (RLS) + database functions — NOT verifiable from frontend source.

## Route Table

| Route | Layout | Guard | Page Component | File | Notes |
|---|---|---|---|---|---|
| `/` | PublicLayout | Public | HomePage | `src/pages/public/HomePage.tsx` | Landing |
| `/about` | PublicLayout | Public | AboutPage | `src/pages/public/AboutPage.tsx` | `about_page_content` + `DEFAULT_ABOUT` fallback |
| `/management` | PublicLayout | Public | Management | `src/pages/public/Management.tsx` | `management_team` table + local fallback |
| `/products` | PublicLayout | Public | ProductsPage | `src/pages/public/ProductsPage.tsx` | `loan_products` + `loan_types` |
| `/products/:slug` | PublicLayout | Public | ProductDetailPage | `src/pages/public/products/ProductDetailPage.tsx` | Product detail |
| `/how-it-works` | PublicLayout | Public | HowItWorksPage | `src/pages/public/HowItWorksPage.tsx` | 6-step process |
| `/eligibility` | PublicLayout | Public | EligibilityPage | `src/pages/public/EligibilityPage.tsx` | Requirements + checklist |
| `/faq` | PublicLayout | Public | FAQPage | `src/pages/public/FAQPage.tsx` | `faq_items` + fallback |
| `/contact` | PublicLayout | Public | ContactPage | `src/pages/public/ContactPage.tsx` | `ContactForm` |
| `/login` | PublicLayout | Public | LoginPage | `src/pages/staff/LoginPage.tsx` | Staff login; `loginSchema` zod |
| `/apply` | PublicLayout | Public | ApplyPage | `src/pages/public/ApplyPage.tsx` | 5-step application wizard |
| `/track` | PublicLayout | Public | TrackPage | `src/pages/public/TrackPage.tsx` | `track_application` RPC |
| `/complaints` | PublicLayout | Public | SubmitComplaintPage | `src/pages/public/SubmitComplaintPage.tsx` | Public complaint submission |
| `/complaints/track` | PublicLayout | Public | TrackComplaintPage | `src/pages/public/TrackComplaintPage.tsx` | `track_complaint` RPC |
| `/staff` | ProtectedRoute → StaffShell → StaffLayout | Staff role | (dashboard/overview) | `src/pages/staff/OverviewPage.tsx` | Staff home |
| `/staff/pipeline` | ProtectedRoute → StaffShell → StaffLayout | Staff role | PipelinePage | `src/pages/staff/PipelinePage.tsx` | Loan pipeline |
| `/staff/applications/:id` | ProtectedRoute → StaffShell → StaffLayout | Staff role | ApplicationDetailPage | `src/pages/staff/ApplicationDetailPage.tsx` | Application detail + actions |
| `/staff/applications/:id/documents` | ProtectedRoute → StaffShell → StaffLayout | Staff role | DocumentReview | `src/pages/staff/DocumentReview.tsx` | Document accept/reject/replace + OCR |
| `/staff/applications/:id/assessment` | ProtectedRoute → StaffShell → StaffLayout | Staff role | CreditAssessment | `src/pages/staff/CreditAssessment.tsx` | Credit score/DTI/risk tier |
| `/staff/complaints` | ProtectedRoute → StaffShell → StaffLayout | Staff role | ComplaintsBoard | `src/pages/staff/ComplaintsBoard.tsx` | Complaint queue |
| `/staff/settings` | ProtectedRoute → StaffShell → StaffLayout | `mfb_admin` | SettingsPage | `src/pages/staff/SettingsPage.tsx` | Loan products & types |
| `/staff/loan-types` | ProtectedRoute → StaffShell → StaffLayout | redirects | (redirect to `/staff/settings`) | — | Redirect in `App.tsx` |
| `/staff/management` | ProtectedRoute → StaffShell → StaffLayout | Staff role | ManagementTeamPage | `src/pages/staff/ManagementTeamPage.tsx` | Staff CMS: team + About/FAQ |
| `/staff/audit` | ProtectedRoute → StaffShell → StaffLayout | `mfb_admin`, `branch_manager`, `auditor`, `compliance_officer` | AuditLogsPage | `src/pages/staff/AuditLogsPage.tsx` | Status-history audit trail |
| `/staff/profile` | ProtectedRoute → StaffShell → StaffLayout | Staff role | ProfilePage | `src/pages/staff/ProfilePage.tsx` | Profile + staff-user edge function |
| `*` | — | — | NotFoundPage | `src/pages/public/NotFoundPage.tsx` | 404 |

## Role-Based Route Access (from `ProtectedRoute` + navigation)

| Role | Can access staff routes | Notes |
|---|---|---|
| `mfb_admin` | All staff routes | Includes `/staff/settings`, `/staff/audit` |
| `branch_manager` | Staff routes | Includes `/staff/audit` |
| `loan_officer` | Staff routes | Pipeline, applications, documents |
| `loan_approver` | Staff routes | Applications, assessment, decisions |
| `kyc_reviewer` | Staff routes | Document review |
| `reconciliation_officer` | Staff routes | — |
| `compliance_officer` | Staff routes | Includes `/staff/audit` |
| `support_officer` | Staff routes | Complaints board |
| `auditor` | Staff routes | Includes `/staff/audit` |
| `customer` | No staff routes | Public routes only |

`STAFF_NAV` in `src/app/navigation.ts` defines 8 sidebar items, each role-filtered. Specific item labels were not fully enumerated in this audit; the navigation file is the authoritative source for which roles see which nav items.

## Route Guard Behavior

- `ProtectedRoute` checks `isStaffSession()` and role membership from `useAuth()`.
- Unauthenticated users attempting staff routes are redirected (target not enumerated in this audit — likely `/login`).
- Users without required role see an access-denied alert (e.g., SettingsPage: "You must be an MFB Administrator to view system settings").
- `ProtectedRoute` is explicitly documented in source as **UX-only**; server-side enforcement relies on RLS + DB functions — NOT VERIFIED from frontend source.

## Navigation (Staff Sidebar)

`src/app/navigation.ts` exports `STAFF_NAV` — 8 role-filtered sidebar items. Exact item names, icons, and role mappings were not fully enumerated in this audit; refer to `src/app/navigation.ts` for the authoritative list.

## Public Layout Components

- `PublicHeader.tsx` — top navigation
- `PublicFooter.tsx` — footer
- `BrandLogo.tsx` — brand logo
- `CookieConsent.tsx` — cookie banner
- `SEO.tsx` — per-page SEO head
- `Breadcrumbs.tsx` — breadcrumb navigation

## Feedback / UI Components (used across routes)

- `Button.tsx`, `Field.tsx` (TextField/SelectField/TextAreaField), `Modal.tsx` + `ConfirmDialog`, `DataTable.tsx` + `Pagination`, `feedback.tsx` (Spinner/EmptyState/Alert), `StatusBadge.tsx`, `Toast.tsx` + `ToastProvider`/`useToast`.
