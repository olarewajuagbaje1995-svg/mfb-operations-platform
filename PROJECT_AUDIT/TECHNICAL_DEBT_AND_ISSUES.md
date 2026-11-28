# Technical Debt & Issues — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)

---

## 1. Missing / Not Found in Repository

| Item | Impact | Notes |
|---|---|---|
| Database migration files (DDL, RLS, RPC definitions) | High | Schema cannot be reproduced from repo; drift risk; cannot verify RLS |
| n8n workflow export JSON files | High | Automation logic not version-controlled |
| `.env` / `.env.example` | Medium | Required env vars not documented |
| CI/CD configuration | Medium | No GitHub Actions or similar found |
| Test files (`*.test.*`, `*.spec.*`) | High | No test coverage visible |
| API documentation | Medium | No OpenAPI/Swagger/docs |

---

## 2. Code-Level Issues

### Type safety
- Heavy use of `any` across the service layer (`staffApi.ts`, `publicApi.ts`) and staff page components.
- `DataTable.tsx` is generic but staff pages pass `any` row types.
- No strict type definitions for database rows (no generated Supabase types observed).

### Frontend authorization
- `ProtectedRoute.tsx` is explicitly documented as UX-only; real enforcement is RLS + DB functions — NOT VERIFIED.
- If RLS is misconfigured, the publishable-key frontend can read/write any row.

### Error handling
- Several staff actions use `alert()` for errors (`SettingsPage.handleToggleStatus`, `handleDeleteProduct`, `handleDeleteLoanType`) instead of the `Alert` component used elsewhere.
- `resolveComplaint` calls `supabase.auth.getUser()` inline during the update — extra round-trip; failure mode if session expired not clearly handled.
- Public complaint form has no CAPTCHA or rate-limit handling in frontend.

### Placeholder / unfinished content
- `src/data/products.ts` `financingProducts`: all figures/rates intentionally placeholders.
- `src/data/management.ts` `managementTeam`: all unpublished placeholders, empty names.
- `src/config/brand.ts`: social links empty.

### Direct table writes bypassing RPC
- `SettingsPage` writes directly to `loan_products`/`loan_types` tables (insert/update/delete) rather than through RPC functions. Relies entirely on RLS for authorization. Inconsistent with the rest of the app which routes mutations through RPC.

### Inconsistent access patterns
- `getDashboardMetrics` uses RPC + a direct `complaints` count fallback (dual query path).
- `markComplaintInvestigating`/`resolveComplaint` use direct table updates (not RPC), unlike application transitions which use RPC.

### OCR limitations
- `MAX_PDF_PAGES=3` hard limit; larger PDFs silently truncated.
- `pdf.worker.min.js` loaded from external cdnjs CDN — external dependency, no fallback observed.
- OCR runs client-side; no server-side scanning/virus check.

### Environment
- `src/lib/env.ts` validates `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_APP_NAME` but there is no `.env.example` to guide deployment.

---

## 3. Security-Related Concerns

| Concern | Severity | Notes |
|---|---|---|
| CORS allow-all on `manage-staff-user` edge function | Medium | `service_role` function exposed to all origins |
| RLS not verifiable | High | Migration files absent; enforcement cannot be confirmed |
| `ProtectedRoute` UX-only | Medium | Depends entirely on server-side RLS |
| No CAPTCHA on public forms | Low/Medium | Apply and complaint forms exposed to automation |
| Client-side OCR only | Low | No server-side document validation |
| Direct table writes in SettingsPage | Medium | Bypasses RPC business-logic layer; RLS-dependent |

---

## 4. Operational Issues

| Issue | Severity | Notes |
|---|---|---|
| No `.env.example` | Medium | Onboarding and deploy config opaque |
| No test suite | High | Regressions undetectable |
| No CI pipeline | Medium | No automated build/test/deploy verification |
| Unsplash hardcoded images | Low | External dependency; images may change/disappear |
| `demo-mfb` default org slug | Low | Hardcoded in `ContactForm`; may not match production org |

---

## 5. Unverifiable Items (labeled per audit constraint)

| Item | Status |
|---|---|
| RLS enabled per table | NOT VERIFIED |
| RLS policy definitions | NOT VERIFIED |
| RPC function bodies | NOT VERIFIED |
| `service_role` key env var name/value | NOT VERIFIED |
| n8n webhook URLs and secret | NOT VERIFIED |
| Email/SMS notification delivery | NOT FOUND in source |
| Payment/disbursement gateway | NOT FOUND in source |
| Deployed environment status | NOT VERIFIED |
| Supabase project region/ref | NOT VERIFIED |

---

## 6. Dependency Health

| Dependency | Version | Notes |
|---|---|---|
| React | 19.3.1 | Current major |
| TypeScript | — | Standard |
| Vite | — | Standard |
| Tailwind CSS | v4 | Very new; breaking changes possible between minor versions |
| @supabase/supabase-js | 2.118.0 | Current |
| react-hook-form | 7.90.0 | Current |
| zod | 4.6.7 | Major v4 — significant breaking changes from v3 |
| tesseract.js | 7.0.0 | Heavy client-side dependency |
| pdfjs-dist | 6.4.299 | Older major; pdf.js worker from CDN |

**zod v4 note:** zod 4.6.7 introduces breaking changes from zod v3. Any validation schemas or type inference patterns written for v3 will not work without migration.

**Tailwind v4 note:** Tailwind CSS v4 is a major overhaul (CSS-first, no PostCSS by default). Upgrading or maintaining requires familiarity with the v4 model.
