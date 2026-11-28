# MFB Operations Platform — CLOBANS FINANCE

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (Kuje, Abuja, Nigeria — confirm official brand name with client before brand-wide changes)  
**Audit date:** 2026-11-28  
**Status:** Phase 0 — read-only project audit complete. See `docs/PHASE_COMPLETION_LOG.md` and `docs/KNOWN_ISSUES.md`.

This is the MFB Operations Platform: a React 19 + TypeScript + Vite SPA (deployed on Vercel) backed by Supabase (PostgreSQL, Auth, Storage, Edge Functions, RPCs) with n8n automation. It handles the public loan-application lifecycle (apply → document upload → track → complaint) and the staff workflow (pipeline → document review → credit assessment → approve/decline → disbursement simulation).

## Documentation (`docs/`)

| Document | Purpose |
|---|---|
| `docs/PROJECT_ARCHITECTURE.md` | Stack, module map, data flow, auth model |
| `docs/DATABASE_SCHEMA.md` | Inferred schema (NOT VERIFIED against live DB) + proposed new tables |
| `docs/ROLE_PERMISSION_MATRIX.md` | Current roles, route access, proposed permissions, maker-checker rules |
| `docs/FINANCIAL_BUSINESS_RULES.md` | Statuses, interest, waterfall allocation, DPD/PAR, ledger rules (pending client confirmation) |
| `docs/API_AND_CREDENTIAL_REQUIREMENTS.md` | External API requirements register (no credentials captured) |
| `docs/INTEGRATION_STATUS.md` | Per-integration status; all upgrade integrations not started |
| `docs/TESTING_REPORT.md` | No tests exist; test stack proposed pending approval |
| `docs/DEPLOYMENT_GUIDE.md` | Current deployment + pre-production checklist |
| `docs/KNOWN_ISSUES.md` | Consolidated tech debt and known issues |
| `docs/PHASE_COMPLETION_LOG.md` | Phase-by-phase completion record |

## Phase Status

Per the master upgrade specification, work proceeds one phase at a time with a stop-and-request-approval checkpoint after each phase:

| Phase | Name | Status |
|---|---|---|
| 0 | Project Audit & Implementation Plan | Complete (read-only) |
| 1 | Database Foundation & Security | Pending client approval |
| 2–8 | Repayment engine, disbursement, collections, accounting, reporting, polish, production readiness | Not started |

**No implementation changes have been made to the repository.** Do not proceed to Phase 1 until the Phase 0 plan is approved.

---

# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])

```

You can also install [eslint-plugin-react-x](https://npmx.dev/package/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://npmx.dev/package/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])

```
