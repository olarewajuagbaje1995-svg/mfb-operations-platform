# Supabase Security Audit — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)
**Database:** Supabase (PostgreSQL + Auth + Storage + Edge Functions)

**IMPORTANT:** This audit is based on frontend source inspection only. Database migration files, RLS policy definitions, and Supabase project settings were NOT present in the repository. All RLS and server-side security claims are NOT VERIFIED against the live project.

---

## 1. Authentication

| Mechanism | Detail | File |
|---|---|---|
| Provider | Supabase Auth | `src/lib/supabase.ts` |
| Strategy | Email/password | `AuthProvider.tsx` (signIn/signOut) |
| Session persistence | `persistSession: true` | `src/lib/supabase.ts` |
| Token auto-refresh | `autoRefreshToken: true` | `src/lib/supabase.ts` |
| URL-based session detection | `detectSessionInUrl: true` | `src/lib/supabase.ts` |
| Client key | Publishable (anon) key only | `src/lib/env.ts`, `src/lib/supabase.ts` |
| Service role key | NOT in frontend; confined to edge function | `supabase/functions/manage-staff-user/index.ts` |
| User update | `supabase.auth.updateUser` | `ProfilePage.tsx` |

**Assessment:** Standard Supabase Auth configuration with email/password. No social providers, no MFA observed in source. Session handling follows Supabase best practices (persist + auto-refresh).

**NOT VERIFIED:** Password policy (min length, complexity), breach detection, email confirmation requirement, rate limiting on auth endpoints.

---

## 2. Authorization Model

### Role hierarchy (application-level)

| Role | Scope | Source |
|---|---|---|
| `mfb_admin` | Organization | `member_roles` |
| `branch_manager` | Organization | `member_roles` |
| `loan_officer` | Organization | `member_roles` |
| `loan_approver` | Organization | `member_roles` |
| `kyc_reviewer` | Organization | `member_roles` |
| `reconciliation_officer` | Organization | `member_roles` |
| `compliance_officer` | Organization | `member_roles` |
| `support_officer` | Organization | `member_roles` |
| `auditor` | Organization | `member_roles` |
| `customer` | Organization | `member_roles` |
| Platform admin | Platform | `platform_roles` (separate table) |

**Role loading:** `AuthProvider.tsx` loads memberships from `organization_members` + `member_roles` (org-scoped) and `platform_roles` (platform-scoped). Exposed via `useAuth()`: `hasRole()`, `isStaffSession()`, `isPlatformAdmin()`, `activeOrg`.

### Route protection

| Mechanism | Enforcement level | File |
|---|---|---|
| `ProtectedRoute` | UX-only (client-side) | `src/features/auth/ProtectedRoute.tsx` |
| RLS + DB functions | Real enforcement (stated in code) | NOT VERIFIED (migrations not in repo) |

**Critical observation:** `ProtectedRoute.tsx` explicitly documents that it is a UX-only guard and that real protection is RLS + DB functions. Since migration files/RLS policies are not in the repo, this cannot be verified from source alone. A malicious user could bypass client-side route guards by manipulating the frontend, but would still be blocked by RLS if RLS is properly configured server-side — which is NOT VERIFIED.

### Staff user management

| Mechanism | Detail | File |
|---|---|---|
| Edge function | `manage-staff-user` (Deno) | `supabase/functions/manage-staff-user/index.ts` |
| Server key | `service_role` from `Deno.env` | Edge function |
| Access control | Requires `mfb_admin` | Edge function |
| CORS | Allow-all (`*`) | Edge function |
| Operations | list/create/reset_password/update_role/delete | Edge function |

**Concern:** CORS is configured as allow-all on an edge function that holds `service_role` privileges. While the function requires `mfb_admin`, an overly permissive CORS policy increases the attack surface for cross-origin requests if authentication is ever weakened.

---

## 3. Row Level Security (RLS)

**Status:** NOT VERIFIED — no migration files in repo.

**Inferred from code comments:** `ProtectedRoute.tsx` states real protection is RLS + DB functions. `staffApi.ts` `markComplaintInvestigating`/`resolveComplaint` include fallback error messages mentioning "RLS may be blocking it," indicating RLS is expected to be enabled on `complaints` and other tables.

**Expected RLS model (inferred):**
- All org-scoped tables filtered by `org_id = auth.uid()'s organization` (or equivalent).
- `auth.users` id mapped to `organization_members.user_id`.
- Staff can only see data for their own organization.

**Risks if RLS is NOT properly configured:**
- Frontend holds publishable key; any authenticated user could read/write any row if RLS is missing or overly permissive.
- `SettingsPage` performs direct table writes to `loan_products`/`loan_types` — relies entirely on RLS for write authorization.

---

## 4. Supabase Storage

| Bucket | Purpose | Access pattern | Signed URL | Risk |
|---|---|---|---|---|
| `documents` | Customer application documents | `createSignedUrl` | 300 seconds | Signed URLs time-boxed; good |
| `management-photos` | Management team photos | Direct read via `image_url` | Not specified | Bucket visibility NOT VERIFIED |

**Concern:** `management-photos` bucket read pattern not evident from source (public vs. private). If public, anyone can list/read management photos. If private, frontend needs signed URLs but code reads `image_url` directly — NOT VERIFIED.

**Document upload:** `DocumentUploader.tsx` uploads to `documents` bucket; signed URL generated for staff viewing (300s). Client-side OCR via tesseract.js/pdfjs-dist means document text extraction happens in-browser — no server-side OCR, no server-side virus scanning observed.

---

## 5. Edge Function Security

**`supabase/functions/manage-staff-user/index.ts`**

| Aspect | Detail |
|---|---|
| Runtime | Deno |
| Key | `service_role` (from `Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')` — env var name inferred, value not captured) |
| Auth check | `mfb_admin` required |
| CORS | Allow-all (Access-Control-Allow-Origin: `*`) |
| Methods | list/create/reset_password/update_role/delete |
| Network | CORS preflight handled |

**Risk:** `service_role` key bypasses RLS. The edge function is the only server-side code in the repo. If the `mfb_admin` check is bypassed or the function is invoked with a forged JWT, full database access is possible. CORS allow-all compounds this.

**NOT VERIFIED:** Actual env var name for service role, whether `SUPABASE_URL`/`SUPABASE_ANON_KEY` are also set, edge function rate limiting, invocation authentication details.

---

## 6. Secrets & Environment Variables

| Variable | Purpose | Where declared | Secret value captured? |
|---|---|---|---|
| `VITE_SUPABASE_URL` | Supabase project URL | `src/lib/env.ts` | NO |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase anon/publishable key | `src/lib/env.ts` | NO |
| `VITE_APP_NAME` | App name (default `'CLOBANS FINANCE'`) | `src/lib/env.ts` | NO |
| `SUPABASE_SERVICE_ROLE_KEY` | Edge function admin key | Edge function `Deno.env` (inferred) | NO |
| `SUPABASE_URL` | Edge function Supabase URL | Edge function `Deno.env` (inferred) | NO |

**Compliance:** No secret values were captured or exposed in this audit. Environment variable names only are documented.

**Missing:** No `.env.example` found in repo. New developers cannot tell which variables are required without reading source.

---

## 7. Data Exposure Concerns

| Data type | Exposure risk | Notes |
|---|---|---|
| Customer PII (name, phone, email) | `complaints`, `customers`, `loan_applications` | Protected by RLS (NOT VERIFIED) |
| KYC status | `customers.kyc_status` | Sensitive; RLS-dependent |
| Document contents | `documents` bucket + OCR text in `application_documents.ocr_extracted_text` | Signed URLs (300s) mitigate |
| Audit trail | `application_status_history` | Read restricted to specific roles (frontend) |

**Complaint form:** Public `ContactForm` / `SubmitComplaintPage` submits customer name, phone, email, subject, description via `submit_public_complaint` RPC. Uses `crypto.randomUUID()` idempotency key. No CAPTCHA or rate limiting observed in frontend — NOT VERIFIED at RPC/DB level.

---

## 8. Security Gaps & Recommendations (Non-Binding)

| Gap | Severity | Notes |
|---|---|---|
| No migration/RLS files in repo | High | Cannot verify RLS; schema drift risk |
| `ProtectedRoute` is UX-only | Medium | Depends entirely on server-side RLS |
| CORS allow-all on edge function | Medium | `service_role` function exposed to all origins |
| No `.env.example` | Medium | Onboarding / secret documentation gap |
| No CAPTCHA on public complaint form | Low | Spam/abuse risk (NOT VERIFIED at backend) |
| No MFA observed | Low | Supabase Auth email/password only |
| Client-side OCR only | Low | No server-side document scanning |

---

## 9. NOT VERIFIED Items

- RLS enabled on every org-scoped table
- RLS policy definitions (who can read/write what)
- `service_role` key env var name and value
- Supabase project URL / ref
- Auth email confirmation settings
- Auth rate limiting
- Storage bucket privacy settings (`documents`, `management-photos`)
- Edge function invocation auth details
- Whether `VITE_SUPABASE_PUBLISHABLE_KEY` is restricted by domain
