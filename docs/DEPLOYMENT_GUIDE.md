# Deployment Guide — MFB Operations Platform

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Audit date:** 2026-11-28 (read-only)  
**Status:** Phase 0 — documents current deployment setup and gaps; no deployment changes made.

## 1. Current Deployment

| Item | Detail |
|---|---|
| Host | Vercel (SPA with rewrite rules) |
| Config | `vercel.json` at repo root |
| Build command | `tsc -b && vite build` |
| Output directory | `dist/` (gitignored) |
| Backend | Supabase (separate project; not deployed from this repo) |
| Edge Functions | `supabase/functions/manage-staff-user/index.ts` (Deno; deployed via Supabase CLI/dashboard) |
| Automation | n8n (external instance; not in repo) |
| Domain | Not confirmed in repo |

## 2. Environment Variables Required

**Frontend (Vercel, names only — values set in Vercel project settings / `.env.local` locally):**

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VITE_APP_NAME`
- `VITE_ORG_SLUG` (currently hardcoded `demo-mfb` in source — make configurable)
- `VITE_N8N_*` webhook URLs (as referenced)

**Server-side secrets (Supabase Edge Function secrets — never in frontend env):**

- `SUPABASE_SERVICE_ROLE_KEY` (for `manage-staff-user`)
- Provider secret keys (Paystack / Flutterwave / Monnify) — added when providers are integrated
- `N8N_WEBHOOK_SECRET` (value inferred from `.env.local`; provide out-of-band)

## 3. Build & Deploy Steps

1. Create feature branch from `main`.
2. Implement and test changes locally (`npm run dev`, `npm run build`).
3. Commit and push feature branch; open PR.
4. Review; merge to `main` after approval.
5. Vercel auto-deploys `main` on push.
6. Edge function changes deployed separately via Supabase CLI/dashboard.

## 4. Pre-Production Checklist (Gaps Identified in Phase 0)

| # | Item | Status |
|---|---|---|
| 1 | Add database migration files (DDL, RLS policies, RPC definitions) to repo | Missing |
| 2 | Verify RLS enforcement in live Supabase project | Not verified |
| 3 | Add `.env.example` (variable names only) | Missing |
| 4 | Add test suite | Missing |
| 5 | Add CI pipeline | Missing |
| 6 | Tighten CORS on `manage-staff-user` edge function | Allow-all (`*`) — excessive |
| 7 | Export and version-control n8n workflows | Not exported |
| 8 | Replace hardcoded `demo-mfb` org slug with env config | Hardcoded in source |
| 9 | Select and configure payment provider(s) | Not selected |
| 10 | Confirm notification provider(s) (SMS/WhatsApp/Email) | Not confirmed |
| 11 | Pin exact dependency versions (zod 4.6.7, Tailwind v4, React 19.3.1) | Partially pinned |
| 12 | CAPTCHA on public apply/complaint forms | Missing |

## 5. Rollback Considerations

- Frontend: Vercel rollback to previous deployment.
- Database: migrations must be additive or include explicit down-migrations; verify before applying to production.
- Edge Functions: Supabase CLI/function versioning — keep previous version until new one verified.
