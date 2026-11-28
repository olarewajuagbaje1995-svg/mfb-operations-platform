# Database Schema — MFB Operations Control System

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`
**Audited:** 2026-11-28 (read-only)
**Database:** Supabase (PostgreSQL)
**Schema source:** Inferred from frontend queries in `src/services/publicApi.ts`, `src/services/staffApi.ts`, page components, and `supabase/functions/manage-staff-user/index.ts`.

**IMPORTANT:** Database migration files (schema DDL, RLS policies, RPC function definitions) were NOT found in this repository. The schema below is REVERSE-ENGINEERED from client-side queries and is labeled NOT VERIFIED against the actual database. Column names, types, and constraints should be confirmed against the live Supabase project before any production decision.

---

## 1. Inferred Core Tables

### `organizations` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `name` | text | Organization name |
| `slug` | text | Unique slug (e.g. `demo-mfb`) |
| `created_at` | timestamptz | |

Referenced by: org-scoped queries (`eq('org_id', ...)`), `get_public_org` RPC.

### `organization_members` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `organization_id` | uuid | FK → organizations |
| `user_id` | uuid | FK → auth.users |
| `created_at` | timestamptz | |

Referenced by: `AuthProvider.tsx` loads memberships.

### `member_roles` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `organization_id` | uuid | FK → organizations |
| `user_id` | uuid | FK → auth.users |
| `role` | text | e.g. `mfb_admin`, `loan_officer`, `customer` |
| `created_at` | timestamptz | |

Referenced by: `AuthProvider.tsx` role loading; `hasRole()`.

### `platform_roles` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `user_id` | uuid | FK → auth.users |
| `role` | text | Platform-level role (separate from org roles) |
| `created_at` | timestamptz | |

Referenced by: `AuthProvider.tsx` `isPlatformAdmin()`.

### `customers` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `customer_number` | text | |
| `kyc_status` | text | |
| `full_name` | text | |
| `phone` | text | |
| `email` | text | |
| `created_at` | timestamptz | |

Referenced by: `getApplicationDetails` joins `customers (customer_number, kyc_status)`.

### `loan_types` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `name` | text | e.g. `Salary` |
| `code` | text | e.g. `SAL` |
| `created_at` | timestamptz | |

Referenced by: `SettingsPage.tsx` (create/delete loan types); `ProductsPage`.

### `loan_products` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `code` | text | e.g. `MSA-01` |
| `name` | text | |
| `category` | text | References `loan_types.name` |
| `description` | text | |
| `eligibility_notes` | text | |
| `min_amount` | numeric | |
| `max_amount` | numeric | |
| `min_term_months` | integer | |
| `max_term_months` | integer | |
| `annual_interest_pct` | numeric | |
| `interest_method` | text | `flat` \| `reducing_balance` |
| `fee_pct` | numeric | Processing fee |
| `is_active` | boolean | |
| `created_at` | timestamptz | |

Referenced by: `SettingsPage.tsx` CRUD; `getAdminProducts`; `toggleProductStatus`; `createLoanProduct`; `ProductsPage`.

### `loan_applications` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `reference` | text | Application reference (customer-facing tracking) |
| `org_id` | uuid | FK → organizations |
| `status` | text | Application status (see statuses below) |
| `full_name` | text | Applicant name |
| `requested_amount` | numeric | |
| `submitted_at` | timestamptz | |
| `assigned_officer_id` | uuid | FK → auth.users (nullable) |
| `customer_id` | uuid | FK → customers (inferred from join) |
| `product_id` | uuid | FK → loan_products (inferred) |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | |

Referenced by: `getPipeline`, `getApplicationDetails`, `assignOfficer`, `transition_application`, `decide_application`, `simulate_disbursement`, audit history.

**Application statuses (from code comments / Business Logic):**
`new_application`, `initial_review`, `documents_required`, `kyc_review`, `credit_assessment`, `awaiting_approval`, `approved`, `ready_for_disbursement`, `active_loan`, `repayment_monitoring`, `completed`, `declined`, `cancelled`.

**Final statuses:** `FINAL_STATUSES = ['completed','declined','cancelled']`.

### `application_documents` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `application_id` | uuid | FK → loan_applications |
| `file_name` | text | |
| `file_path` | text | Storage path in `documents` bucket |
| `file_size` | integer | |
| `mime_type` | text | |
| `review_status` | text | `accepted` \| `rejected` \| `replacement_requested` \| null (pending) |
| `reviewer_id` | uuid | FK → auth.users (nullable) |
| `reviewed_at` | timestamptz | |
| `review_comment` | text | |
| `ocr_extracted_text` | text | OCR output |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | |

Referenced by: `updateDocumentReviewStatus`, `DocumentReview`, `getApplicationDetails` join.

### `application_status_history` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `loan_application_id` | uuid | FK → loan_applications |
| `from_status` | text | |
| `to_status` | text | |
| `reason` | text | |
| `changed_by` | uuid | FK → auth.users |
| `created_at` | timestamptz | |

Referenced by: `getAuditLogs` (limit 100); `AuditLogsPage`; populated by `transition_application`/`decide_application` RPC (inferred).

### `application_notes` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `application_id` | uuid | FK → loan_applications |
| `author_id` | uuid | FK → auth.users |
| `body` | text | |
| `created_at` | timestamptz | |

Referenced by: `addApplicationNote`, `getApplicationDetails` join.

### `complaints` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `reference` | text | Complaint reference |
| `category` | text | `other`, `service`, `fees`, `repayment`, `fraud_concern` |
| `subject` | text | |
| `description` | text | |
| `full_name` | text | Customer name |
| `phone` | text | |
| `email` | text | (nullable) |
| `related_reference` | text | Related loan application reference (nullable) |
| `status` | text | `new`, `investigating`, `resolved`, `closed` |
| `resolution` | text | |
| `resolved_by` | uuid | FK → auth.users (nullable) |
| `resolved_at` | timestamptz | (nullable) |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | |

Referenced by: `getComplaints`, `markComplaintInvestigating`, `resolveComplaint`, `submitPublicComplaint`, `trackComplaint`, dashboard unresolved count.

### `faq_items` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `category` | text | |
| `question` | text | |
| `answer` | text | |
| `display_order` | integer | |
| `is_published` | boolean | |
| `created_at` | timestamptz | |

Referenced by: `FAQPage` (select where `is_published = true`), `FaqContentEditor` (upsert).

### `about_page_content` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `content` | text / jsonb | |
| `is_published` | boolean | |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | |

Referenced by: `AboutPage` (with `DEFAULT_ABOUT` fallback), `AboutContentEditor` (upsert).

### `management_team` (inferred)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid | PK |
| `org_id` | uuid | FK → organizations |
| `name` | text | |
| `position` | text | |
| `category` | text | `executive`, `board`, `departmental` |
| `department` | text | (nullable) |
| `is_ceo` | boolean | |
| `short_bio` | text | |
| `full_bio` | text | (nullable) |
| `qualifications` | jsonb / text[] | |
| `image_url` | text | Reference to `management-photos` bucket |
| `linkedin_url` | text | (nullable) |
| `is_published` | boolean | |
| `display_order` | integer | |
| `created_at` | timestamptz | |

Referenced by: `Management.tsx` (public), `ManagementTeamPage.tsx` (staff CMS).

---

## 2. Storage Buckets

| Bucket | Purpose | Access pattern | Expiry |
|---|---|---|---|
| `documents` | Customer application documents | Signed URLs via `createSignedUrl` | 300 seconds |
| `management-photos` | Management team profile photos | Direct `image_url` read | Not specified (public read inferred) |

---

## 3. Inferred RPC Functions

| RPC function | Params | Purpose | File |
|---|---|---|---|
| `get_public_org` | (org slug implied) | Fetch public org by slug | `publicApi.ts` `getPublicOrg` |
| `submit_public_application` | application payload | Create loan application + customer | `publicApi.ts` `submitApplication` |
| `track_application` | reference | Track application by reference | `publicApi.ts` `trackApplication` |
| `submit_public_complaint` | org slug, idempotency key, payload | Submit public complaint | `publicApi.ts` `submitComplaint` |
| `track_complaint` | reference | Track complaint by reference | `publicApi.ts` `trackComplaint` |
| `transition_application` | p_application_id, p_org_id, p_to_status, p_reason | Transition application status | `staffApi.ts` `transitionApplicationStatus` |
| `submit_credit_assessment` | p_application_id, p_org_id, p_payload | Submit credit assessment | `staffApi.ts` `submitCreditAssessment` |
| `decide_application` | p_application_id, p_org_id, p_decision, p_reason | Approve/decline application | `staffApi.ts` `decideApplication` |
| `simulate_disbursement` | p_application_id, p_org_id | Simulate disbursement | `staffApi.ts` `simulateDisbursement` |
| `get_dashboard_metrics` | p_org_id | Dashboard KPIs | `staffApi.ts` `getDashboardMetrics` |

All RPC functions called via `supabase.rpc('function_name', { ... })`.

---

## 4. Edge Function: manage-staff-user

**Path:** `supabase/functions/manage-staff-user/index.ts`
**Runtime:** Deno (Supabase Edge Functions)
**Auth:** `service_role` key from `Deno.env` (server-side only)
**Access control:** Requires `mfb_admin` role
**CORS:** Allow-all
**Operations:** list, create, reset_password, update_role, delete staff users

---

## 5. Schema Limitations / Unknowns

| Item | Status |
|---|---|
| Migration DDL files | NOT FOUND in repo |
| RLS policy definitions | NOT FOUND; inferred from code comments |
| Column data types (exact) | NOT VERIFIED |
| Foreign key constraints | NOT VERIFIED |
| Indexes | NOT VERIFIED |
| Triggers | NOT VERIFIED |
| Row-level security enabled per table | NOT VERIFIED (implied by code comments) |
| `loan_applications.customer_id` / `product_id` FKs | INFERRED from joins, not confirmed |
| `application_status_history` auto-population trigger | INFERRED, not confirmed |
