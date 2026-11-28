# Known Issues — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Audit date:** 2026-11-28 (read-only)  
**Status:** Phase 0 — compiled from `PROJECT_AUDIT/TECHNICAL_DEBT_AND_ISSUES.md`, `FINAL_RECOMMENDATION.md`, `UPGRADE_READINESS_REPORT.md`, and direct source inspection. All issues below are current findings; none have been fixed.

## Critical / High (block production readiness)

| # | Issue | Location | Impact |
|---|---|---|---|
| 1 | No database migration files (DDL, RLS, RPC definitions) in repo | Repo root | Schema unreproducible; RLS unverifiable; no rollback baseline |
| 2 | RLS enforcement not verifiable | Supabase project | Authorization cannot be confirmed from code; production risk |
| 3 | No test files, no test framework | Repo | No regression safety net |
| 4 | No CI/CD pipeline | Repo | No automated build/test verification before deploy |
| 5 | `.env` / `.env.example` missing | Repo | Required env vars must be inferred from source |
| 6 | n8n workflows not version-controlled | n8n (external) | Automation logic unauditable; webhooks referenced but not exported |
| 7 | `simulate_disbursement` is simulation only | `supabase`/frontend | No real payment gateway; no actual payouts |
| 8 | No email/SMS provider | Repo | Customer notifications unconfirmed |
| 9 | `manage-staff-user` edge function CORS allow-all (`*`) | `supabase/functions/manage-staff-user/index.ts` | Excessive exposure on a `service_role` function |

## Medium

| # | Issue | Location | Impact |
|---|---|---|---|
| 10 | Hardcoded `demo-mfb` org slug | `publicApi.ts` / complaint submit path | Multi-org support broken; must be env-configurable |
| 11 | `ProtectedRoute` is UX-only | `src/features/auth/ProtectedRoute.tsx` | Real protection expected at RLS + DB layer (unverified) |
| 12 | `SettingsPage` writes directly to `loan_products`/`loan_types` (bypasses RPC) | `src/pages/staff/SettingsPage.tsx` | Inconsistent with rest of app; business logic not centralized |
| 13 | Heavy `any` usage in service layer and staff pages | `src/services/staffApi.ts`, staff pages | Type safety reduced |
| 14 | `alert()` used instead of `Alert` component in `SettingsPage` | `src/pages/staff/SettingsPage.tsx` | Inconsistent UX error handling |
| 15 | No CAPTCHA on public forms | `ApplyPage`, complaint pages | Spam/abuse exposure |
| 16 | `pdfjs-dist` 6.4.299 is an older major | `package.json` | Worker/CDN path may need review on upgrade |
| 17 | zod v4 and Tailwind v4 are recent majors | `package.json` | Breaking-change surface on any upgrade |
| 18 | Brand name inconsistency: `CLOBANS FINANCE` vs `CLOBAN FINANCE` | `src/config/brand.ts`, UI strings | Needs client confirmation before brand-wide changes |

## Low / Observations

| # | Issue | Location | Impact |
|---|---|---|---|
| 19 | Placeholder product data in `src/data/products.ts` | `src/data/` | Figures/rates are placeholders |
| 20 | `management_team` table empty/unpublished; local fallback used | `src/data/management.ts` | Staff CMS content missing |
| 21 | Dashboard metrics dual query path (RPC + direct complaints count fallback) | `src/pages/staff/OverviewPage.tsx` | Inconsistent data path |
| 22 | Client-side OCR only (tesseract.js/pdfjs-dist, 3-page PDF limit) | `src/pages/public/ApplyPage.tsx` | No server-side OCR, no virus scanning |
| 23 | Heavy client bundle from tesseract.js/pdfjs-dist | `package.json` | OCR isolated in `DocumentUploader` |

## Issues Introduced by the Master Upgrade Specification (to address in Phases 1–6)

| # | Issue | Phase |
|---|---|---|
| 24 | No real disbursement/payment gateway | Phase 3–4 |
| 25 | No repayment ledger, schedules, or allocations | Phase 2 |
| 26 | No collections module (assignments, logs, promise-to-pay) | Phase 4 |
| 27 | No accounting module (chart of accounts, journal entries, reconciliation) | Phase 5 |
| 28 | No management reports / PAR / portfolio snapshots | Phase 6 |
| 29 | No borrower portal beyond apply/track/complaint | Phase 6+ |
