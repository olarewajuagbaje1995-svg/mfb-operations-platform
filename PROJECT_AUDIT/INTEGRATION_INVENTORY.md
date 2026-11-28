# Integration Inventory — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)

All external systems, services, libraries, and integrations observed in source code. Secret values are NOT captured.

---

## 1. Supabase (Primary Backend)

| Component | Detail | File |
|---|---|---|
| Client library | `@supabase/supabase-js` v2.118.0 | `package.json` |
| Client instance | Single browser client, publishable key only | `src/lib/supabase.ts` |
| Auth | Supabase Auth (email/password), persistSession, autoRefreshToken, detectSessionInUrl | `src/lib/supabase.ts`, `AuthProvider.tsx` |
| Database | PostgreSQL (tables, RPCs) | `src/services/publicApi.ts`, `staffApi.ts` |
| Storage | Buckets: `documents` (signed URL 300s), `management-photos` | `DocumentUploader.tsx`, `ManagementTeamPage.tsx` |
| Edge function | `manage-staff-user` (Deno), service_role key server-side | `supabase/functions/manage-staff-user/index.ts` |
| RPC functions | `get_public_org`, `submit_public_application`, `track_application`, `submit_public_complaint`, `track_complaint`, `transition_application`, `submit_credit_assessment`, `decide_application`, `simulate_disbursement`, `get_dashboard_metrics` | `src/services/*.ts` |
| Realtime | Not observed in source | NOT VERIFIED |

**Env variables (names only, no values):** `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_APP_NAME`

---

## 2. n8n (Automation / Webhooks)

| Component | Detail | Status |
|---|---|---|
| Webhook triggers | `new-application`, `health`, `outbox-wake` | Referenced in context; URLs NOT in source |
| Webhook secret | Exists (per audit context); variable name NOT in source | NOT VERIFIED |
| n8n instance URL | NOT in source | UNKNOWN |
| Workflow exports | NOT in repo | NOT FOUND |

n8n integration is implied but not documented or version-controlled in this repository.

---

## 3. Client-Side OCR & PDF

| Library | Version | Purpose | File |
|---|---|---|---|
| tesseract.js | 7.0.0 | OCR text extraction from images/PDFs | `package.json` |
| pdfjs-dist | 6.4.299 | Client-side PDF rendering/text extraction | `package.json` |
| PDF worker | `pdf.worker.min.js` | Loaded from cdnjs CDN | DocumentUploader (inferred) |
| Page limit | `MAX_PDF_PAGES=3` | Max PDF pages processed | DocumentUploader (inferred) |

All OCR runs in the browser. No external OCR API.

---

## 4. Frontend Libraries

| Library | Version | Purpose |
|---|---|---|
| React | 19.3.1 | UI framework |
| TypeScript | — | Language |
| Vite | — | Build tool / dev server |
| Tailwind CSS | v4 | Styling |
| react-router-dom | — | Routing |
| react-hook-form | 7.90.0 | Form state |
| zod | 4.6.7 | Schema validation |
| lucide-react | — | Icons |
| recharts | 3.10.1 | Charts |

---

## 5. CDN / External Assets

| Resource | URL | Purpose |
|---|---|---|
| pdf.worker.min.js | cdnjs.cloudflare.com (inferred) | pdf.js worker for client-side PDF |
| Unsplash images | images.unsplash.com | Hero slide images (HowItWorks, FAQ, Management, Eligibility) |

External image URLs are hardcoded in page components (hero slides). NOT VERIFIED whether these remain available or are placeholders.

---

## 6. Brand / Content Configuration

| Item | Detail | File |
|---|---|---|
| Brand name | CLOBANS FINANCE | `src/config/brand.ts` |
| Location | Kuje, Abuja | `src/config/brand.ts` |
| Phone | Configured (value not captured) | `src/config/brand.ts` |
| Email | Configured (value not captured) | `src/config/brand.ts` |
| Address | Configured (value not captured) | `src/config/brand.ts` |
| Social links | Empty | `src/config/brand.ts` |
| Products | sme-business-loans, asset-backed-finance, equipment-finance, working-capital-finance | `src/data/products.ts` (placeholders) |

---

## 7. Deployment Platform

| Component | Detail | File |
|---|---|---|
| Platform | Vercel | `vercel.json` |
| Build command | `tsc -b && vite build` | `package.json` |
| Dev command | `vite` | `package.json` |
| SPA rewrite | Catch-all → `index.html` | `vercel.json` |

---

## 8. Integrations NOT Found in Source

| Integration | Status | Notes |
|---|---|---|
| Email service (Resend, SendGrid, SMTP) | NOT FOUND | No email provider in source |
| SMS provider | NOT FOUND | |
| Payment gateway / disbursement | NOT FOUND | `simulate_disbursement` is simulated only |
| Virus / malware scanning | NOT FOUND | |
| CAPTCHA (reCAPTCHA, hCaptcha, Turnstile) | NOT FOUND | Public complaint/apply forms unprotected in frontend |
| Analytics (Google Analytics, Plausible, etc.) | NOT FOUND | |
| Error tracking (Sentry, LogRocket, etc.) | NOT FOUND | |
| CDN for assets (beyond pdf worker) | NOT FOUND | Unsplash images direct-linked |
| CI/CD pipeline | NOT FOUND | No GitHub Actions or similar |

---

## 9. Integration Risk Summary

| Risk | Severity | Notes |
|---|---|---|
| n8n not version-controlled | High | Workflows not in repo; automation logic unauditable |
| No email provider found | Medium | Customer notifications (approval, complaint response) unconfirmed |
| No payment gateway | Medium | Disbursement is simulated only |
| No CAPTCHA on public forms | Low/Medium | Spam risk on apply/complaint forms |
| External Unsplash images | Low | Hardcoded external image dependency |
| No `.env.example` | Medium | Required env vars not documented for onboarding |
