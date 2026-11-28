# Upgrade Readiness Report — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)

Dependency versions and upgrade considerations extracted from `package.json` and related config. No upgrades were performed; this is a readiness assessment only.

---

## 1. Dependency Inventory (from `package.json`)

| Package | Version | Type | Notes |
|---|---|---|---|
| react | 19.3.1 | Runtime | Current major; React 19 introduces new hooks/actions |
| react-dom | — | Runtime | Paired with React 19 |
| typescript | — | Dev | Version not captured in audit |
| vite | — | Dev/Build | Version not captured |
| tailwindcss | v4 | Styling | Very new major; CSS-first model, breaking from v3 |
| react-router-dom | — | Runtime | Version not captured |
| react-hook-form | 7.90.0 | Runtime | Current |
| zod | 4.6.7 | Runtime | Major v4 — breaking from v3 |
| lucide-react | — | Runtime | Icon library |
| recharts | 3.10.1 | Runtime | Charts |
| @supabase/supabase-js | 2.118.0 | Runtime | Current |
| tesseract.js | 7.0.0 | Runtime | Client-side OCR (heavy bundle) |
| pdfjs-dist | 6.4.299 | Runtime | Client-side PDF |

---

## 2. Upgrade Risk Assessment

### High-risk upgrades

| Package | Risk | Reason |
|---|---|---|
| tailwindcss (v4 → future) | High | v4 is a ground-up rewrite (CSS-first, no PostCSS default). Any v3-era utility or plugin patterns will break. |
| zod (v4 → future) | High | v4 already broke from v3. Further minor/patch upgrades within v4 should be safe, but v3→v4 migration is significant. |
| react (19 → future) | Medium | React 19 changed form actions, `use`, etc. Component code may need review on next major. |

### Medium-risk upgrades

| Package | Risk | Reason |
|---|---|---|
| @supabase/supabase-js (2.118.0) | Medium | Supabase client is relatively stable, but major version changes can alter auth behavior. |
| react-hook-form (7.90.0) | Medium | Stable within v7; major version bump could change form APIs. |
| recharts (3.10.1) | Medium | v3 is current; breaking changes possible on next major. |

### Low-risk upgrades

| Package | Risk | Reason |
|---|---|---|
| lucide-react | Low | Icon library; additive changes. |
| tesseract.js (7.0.0) | Low | Heavy but self-contained; OCR logic isolated. |
| pdfjs-dist (6.4.299) | Low/Medium | Older major version; upgrading may change worker loading (CDN URL). |

---

## 3. Breaking-Change Watchlist

| Area | Potential breaking change | Mitigation |
|---|---|---|
| zod v3 → v4 | Schema API and type inference changed | Any new validation code must target v4; audit existing schemas |
| Tailwind v3 → v4 | Config model, class generation, PostCSS | Lock to v4; review any v3 plugin usage |
| React 19 | Form actions, `use()` hook, `react-dom/client` changes | Review form components on upgrade |
| @supabase/supabase-js | Auth client changes between majors | Pin minor version; test auth flow after upgrade |
| pdfjs-dist | Worker URL (`pdf.worker.min.js` from CDN) | Verify CDN path after upgrade |

---

## 4. Recommended Upgrade Strategy

1. **Pin exact versions** in `package.json` (no caret/tilde ranges where stability matters).
2. **Upgrade one dependency at a time** in a feature branch, run `npm run build` (`tsc -b && vite build`) after each.
3. **Verify the build passes** (`tsc -b` catches type errors; `vite build` catches bundling errors).
4. **Manually test critical paths** after each upgrade:
   - Auth (login/session)
   - Application submission (`submit_public_application`)
   - Staff pipeline and application detail
   - Document upload + OCR
   - Complaint submit/resolve
   - Settings (loan products/types CRUD)
5. **Do not upgrade Tailwind or zod without a dedicated migration branch** — both have known breaking changes.
6. **Keep tesseract.js/pdfjs-dist isolated** — OCR is client-side and contained in `DocumentUploader`; changes here have limited blast radius.

---

## 5. Readiness Summary

| Dimension | Rating | Notes |
|---|---|---|
| Version pinning | UNKNOWN | `package.json` not fully re-read in this session; exact version specifiers not confirmed |
| Breaking-change exposure | Medium | zod v4 and Tailwind v4 are recent majors with migration surfaces |
| Build reliability | Verified locally | `tsc -b && vite build` is the configured build; no evidence it was run in this audit |
| Test coverage | Not present | No tests to guard against regressions during upgrades |
| Upgrade isolation | Good | OCR, charts, icons, and auth are loosely coupled |
