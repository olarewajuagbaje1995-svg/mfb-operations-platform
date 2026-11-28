# Deployment Guide — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)

**IMPORTANT:** This guide is derived from source configuration files only. The deployment has NOT been verified against a live environment. No `.env` file exists in the repository. All environment variable values are unknown and were not captured.

---

## 1. Deployment Platform

**Platform:** Vercel  
**Config file:** `vercel.json` (SPA rewrite — all routes serve `index.html`, client-side routing handles the rest)  
**Build command:** `tsc -b && vite build`  
**Dev command:** `vite`  
**Entry:** `index.html` → `src/main.tsx`

---

## 2. Required Environment Variables

The following variables must be set in the deployment environment (Vercel project settings or `.env` for local dev). **Values are not captured here.**

| Variable | Purpose | Source file |
|---|---|---|
| `VITE_SUPABASE_URL` | Supabase project URL | `src/lib/env.ts` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase anon/publishable key (browser-safe) | `src/lib/env.ts`, `src/lib/supabase.ts` |
| `VITE_APP_NAME` | App display name (defaults to `'CLOBANS FINANCE'` if missing) | `src/lib/env.ts` |

**For the edge function (Supabase Dashboard, not Vercel):**
| Variable | Purpose | Source |
|---|---|---|
| `SUPABASE_URL` | Supabase project URL | `supabase/functions/manage-staff-user/index.ts` (inferred via `Deno.env`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key for edge function | `supabase/functions/manage-staff-user/index.ts` (inferred via `Deno.env`) |

**Missing:** No `.env.example` found in repository. Required variable names must be extracted from source (`src/lib/env.ts`, edge function).

---

## 3. Build & Deploy Steps

### Local development
```
npm install   # or equivalent package manager
npm run dev   # `vite` — starts dev server
```

### Production build
```
npm run build   # `tsc -b && vite build` — type-check then bundle
```

The build runs `tsc -b` (TypeScript project references build) before `vite build`. TypeScript errors will fail the build.

### Vercel deployment
1. Connect the repository to a Vercel project.
2. Set the build command to `tsc -b && vite build` (Vercel may detect this automatically).
3. Set the output directory to `dist` (Vite default; confirm in `vite.config.ts`).
4. Add the environment variables from section 2.
5. Deploy. Vercel's SPA rewrite (`vercel.json`) serves `index.html` for all routes.

### Edge function deployment
The `manage-staff-user` edge function is deployed to Supabase (not Vercel):
1. Supabase CLI: `supabase functions deploy manage-staff-user`
2. Or via Supabase Dashboard → Edge Functions.
3. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the edge function's environment variables in the Supabase Dashboard.

---

## 4. Configuration Files

| File | Role |
|---|---|
| `vercel.json` | Vercel deployment config; SPA rewrite rule |
| `vite.config.ts` | Vite build config, `@` path alias, dev server |
| `tsconfig.json` | TypeScript config, `src` path mapping |
| `package.json` | Dependencies and npm scripts (`dev`, `build`) |
| `index.html` | HTML entry point |
| `src/lib/env.ts` | Env validation (frontend) |
| `supabase/config.toml` | Supabase CLI project config |

---

## 5. Pre-Deployment Checklist

- [ ] `VITE_SUPABASE_URL` set in deployment environment
- [ ] `VITE_SUPABASE_PUBLISHABLE_KEY` set in deployment environment
- [ ] `VITE_APP_NAME` set (or accept default `'CLOBANS FINANCE'`)
- [ ] `npm run build` succeeds locally (type-check + bundle)
- [ ] Edge function `manage-staff-user` deployed to Supabase with `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`
- [ ] Supabase RLS policies configured (NOT VERIFIED — cannot confirm from repo)
- [ ] Storage buckets `documents` and `management-photos` created with appropriate access (NOT VERIFIED)
- [ ] n8n webhook endpoints configured and reachable (NOT VERIFIED — no webhook URLs in source)
- [ ] Custom domain configured in Vercel (if applicable)

---

## 6. Known Deployment Gaps

| Gap | Detail |
|---|---|
| No `.env.example` | Required variables must be inferred from source |
| Build has no test step | `tsc -b && vite build` runs no tests |
| No CI config | No automated pre-deploy verification |
| Edge function env vars not in repo | Must be set manually in Supabase Dashboard |
| n8n integration unverified | Webhook URLs/secret not in source |
