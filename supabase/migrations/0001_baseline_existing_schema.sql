-- supabase/migrations/0001_baseline_existing_schema.sql
-- Phase 1 — Database Foundation & Security.
--
-- Baseline migration capturing the EXISTING Supabase schema of project ddplmqbamnegfkseikei
-- (CLOBANS FINANCE, Kuje, Abuja). Intended to make the current schema reproducible and to
-- serve as the rollback baseline before any new-module tables are added in 0002.
--
-- ===== VERIFICATION STATUS (read-only inspection, 2026-11-28) =====
--   CONFIRMED via REST API with the publishable (anon) key (columns and data visible):
--     loan_products, faq_items, about_page_content, management_team
--   EXIST but BLOCKED by RLS (HTTP 42501 / "Grant the required privileges"):
--     organizations, organization_members, member_roles, platform_roles, customers,
--     loan_applications, application_documents, application_status_history, application_notes,
--     complaints, repayments, repayment_schedule (singular), audit_log (singular)
--     -> Column definitions below are HYPOTHESIZED from frontend queries. They MUST be
--        verified with service_role / direct database access before applying to production.
--   RLS is ENABLED on the above tables (confirmed via 42501 responses). Exact policy text
--     could not be extracted; placeholder policies are marked TODO and must be reviewed.
--   DO NOT EXIST (HTTP 404): bank_account_verifications, repayment_schedules,
--     chart_of_accounts, journal_entries, ledger_entries, collections_assignments,
--     repayment_installment, repayment_allocation, disbursement, bank_directory,
--     payment_transactions, role_permissions. These are created in migration 0002.
--
-- NOTE: This baseline documents current state. Apply to a fresh/staging copy first to
-- validate; do not apply blindly to production. IF NOT EXISTS is used so re-running is safe.

-- ---------------------------------------------------------------------------
-- 1. Core org / auth tables (columns hypothesized for RLS-protected tables)
-- ---------------------------------------------------------------------------
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique not null,
  created_at timestamptz default now()
);
-- HYPOTHESIZED columns: id, name, slug, created_at (verified via get_public_org usage)

create table if not exists public.organization_members (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  user_id uuid not null references auth.users(id),
  status text default 'active',
  created_at timestamptz default now()
);

create table if not exists public.member_roles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  user_id uuid not null references auth.users(id),
  role text not null,
  created_at timestamptz default now()
);

create table if not exists public.platform_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  role text not null,
  created_at timestamptz default now()
);

-- ---------------------------------------------------------------------------
-- 2. Customer & loan tables (columns hypothesized for RLS-protected tables)
-- ---------------------------------------------------------------------------
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  customer_number text,
  kyc_status text,
  full_name text,
  phone text,
  email text,
  created_at timestamptz default now()
);

create table if not exists public.loan_types (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  name text not null,
  code text not null,
  created_at timestamptz default now()
);

create table if not exists public.loan_products (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  code text not null,
  name text not null,
  category text,
  description text,
  eligibility_notes text,
  min_amount numeric,
  max_amount numeric,
  min_term_months integer,
  max_term_months integer,
  annual_interest_pct numeric,
  interest_method text check (interest_method in ('flat', 'reducing_balance')),
  fee_pct numeric,
  is_active boolean default true,
  is_sample boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
-- CONFIRMED columns: annual_interest_pct, category, code, created_at, description,
--   eligibility_notes, fee_pct, id, interest_method, is_active, is_sample, max_amount,
--   max_term_months, min_amount, min_term_months, name, org_id, updated_at

create table if not exists public.loan_applications (
  id uuid primary key default gen_random_uuid(),
  reference text unique not null,
  org_id uuid not null references public.organizations(id),
  status text not null,
  full_name text,
  phone text,
  email text,
  address text,
  customer_type text,
  employer_or_business text,
  monthly_income numeric,
  monthly_expenses numeric,
  product_id uuid references public.loan_products(id),
  customer_id uuid references public.customers(id),
  requested_amount numeric,
  requested_term_months integer,
  purpose text,
  assigned_officer_id uuid references auth.users(id),
  submitted_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- ---------------------------------------------------------------------------
-- 3. Documents, status history, notes, complaints (hypothesized, RLS-protected)
-- ---------------------------------------------------------------------------
create table if not exists public.application_documents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  application_id uuid not null references public.loan_applications(id),
  file_name text not null,
  storage_path text not null,
  file_size integer,
  mime_type text,
  category text,
  review_status text check (review_status in ('pending','accepted','rejected','replacement_requested')),
  reviewer_id uuid references auth.users(id),
  reviewed_at timestamptz,
  review_comment text,
  ocr_extracted_text text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.application_status_history (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  loan_application_id uuid not null references public.loan_applications(id),
  from_status text,
  to_status text not null,
  reason text,
  changed_by uuid references auth.users(id),
  created_at timestamptz default now()
);

create table if not exists public.application_notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  application_id uuid not null references public.loan_applications(id),
  author_id uuid not null references auth.users(id),
  body text not null,
  created_at timestamptz default now()
);

create table if not exists public.complaints (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  reference text unique not null,
  category text,
  subject text,
  description text,
  full_name text,
  phone text,
  email text,
  related_reference text,
  status text check (status in ('new','investigating','resolved','closed')),
  resolution text,
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- ---------------------------------------------------------------------------
-- 4. Content tables (CONFIRMED via REST API)
-- ---------------------------------------------------------------------------
create table if not exists public.faq_items (
  id uuid primary key default gen_random_uuid(),
  category text not null,
  question text not null,
  answer text not null,
  display_order integer default 0,
  is_published boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
-- CONFIRMED columns: answer, category, created_at, display_order, id, is_published, question, updated_at

create table if not exists public.about_page_content (
  slug text primary key,
  hero_badge text,
  hero_title_line1 text,
  hero_title_line2 text,
  hero_subtitle text,
  intro_description text,
  intro_eyebrow text,
  intro_title text,
  cta_title text,
  cta_subtitle text,
  positioning_title text,
  positioning_body text,
  leadership_title text,
  leadership_subtitle text,
  leadership_body text,
  offerings jsonb,
  extra_sections jsonb,
  updated_at timestamptz default now()
);
-- CONFIRMED columns: cta_subtitle, cta_title, extra_sections, hero_badge, hero_subtitle,
--   hero_title_line1, hero_title_line2, intro_description, intro_eyebrow, intro_title,
--   leadership_body, leadership_subtitle, leadership_title, offerings, positioning_body,
--   positioning_title, slug, updated_at

create table if not exists public.management_team (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  name text,
  position text,
  category text,
  department text,
  is_ceo boolean default false,
  short_bio text,
  full_bio text,
  qualifications jsonb,
  image_url text,
  linkedin_url text,
  is_published boolean default true,
  display_order integer default 0,
  created_at timestamptz default now()
);
-- management_team EXISTS (empty, HTTP 200 []). Columns hypothesized from ManagementTeamPage.

-- ---------------------------------------------------------------------------
-- 5. Existing repayment / audit tables (EXIST, RLS-protected, columns unverified)
-- ---------------------------------------------------------------------------
-- repayment_schedule (singular) and audit_log (singular) exist (HTTP 42501, RLS blocked).
-- repayments exists (HTTP 42501). Column definitions below are HYPOTHESIZED.
create table if not exists public.repayment_schedule (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  loan_application_id uuid references public.loan_applications(id),
  created_at timestamptz default now()
);
create table if not exists public.repayments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  created_at timestamptz default now()
);
create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  created_at timestamptz default now()
);

-- ---------------------------------------------------------------------------
-- 6. Row Level Security (enable on all tables; policies marked TODO for review)
-- ---------------------------------------------------------------------------
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.member_roles enable row level security;
alter table public.platform_roles enable row level security;
alter table public.customers enable row level security;
alter table public.loan_types enable row level security;
alter table public.loan_products enable row level security;
alter table public.loan_applications enable row level security;
alter table public.application_documents enable row level security;
alter table public.application_status_history enable row level security;
alter table public.application_notes enable row level security;
alter table public.complaints enable row level security;
alter table public.faq_items enable row level security;
alter table public.about_page_content enable row level security;
alter table public.management_team enable row level security;
alter table public.repayment_schedule enable row level security;
alter table public.repayments enable row level security;
alter table public.audit_log enable row level security;

-- Placeholder policies. Replace with least-privilege policies verified against the live DB.
-- PostgreSQL does not support CREATE POLICY IF NOT EXISTS; drop then recreate idempotently.
drop policy if exists "baseline_todo_organizations_select" on public.organizations;
create policy "baseline_todo_organizations_select" on public.organizations
  for select using (true);
drop policy if exists "baseline_todo_loan_products_select" on public.loan_products;
create policy "baseline_todo_loan_products_select" on public.loan_products
  for select using (true);
drop policy if exists "baseline_todo_faq_items_select" on public.faq_items;
create policy "baseline_todo_faq_items_select" on public.faq_items
  for select using (true);
drop policy if exists "baseline_todo_about_page_content_select" on public.about_page_content;
create policy "baseline_todo_about_page_content_select" on public.about_page_content
  for select using (true);

-- ---------------------------------------------------------------------------
-- 7. Existing RPC functions (signatures hypothesized from frontend calls)
-- ---------------------------------------------------------------------------
-- get_public_org(org_slug text) -> organizations row
-- submit_public_application(org_slug text, idempotency_key text, payload jsonb)
-- track_application(reference text, code text)
-- submit_public_complaint(org_slug text, idempotency_key text, payload jsonb)
-- track_complaint(reference text, code text)
-- transition_application(application_id uuid, org_id uuid, to_status text, reason text)
-- submit_credit_assessment(application_id uuid, org_id uuid, payload jsonb)
-- decide_application(application_id uuid, org_id uuid, decision text, reason text)
-- simulate_disbursement(application_id uuid, org_id uuid)
-- get_dashboard_metrics(org_id uuid)
--
-- Function bodies could not be extracted (require service_role/direct DB access).
-- Re-create and secure these in 0002 or a follow-up migration once verified.

-- ---------------------------------------------------------------------------
-- End of baseline
-- ---------------------------------------------------------------------------
