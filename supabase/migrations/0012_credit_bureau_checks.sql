-- supabase/migrations/0012_credit_bureau_checks.sql
-- Phase 9 / Module 4 — Credit Bureau & External Debt Intelligence Engine.
--
-- Creates public.credit_bureau_checks (bureau outcomes + 30-day deduplication
-- cache) and adds credit summary columns to public.loan_applications so staff
-- can see external debt exposure at a glance during underwriting.
--
-- Idempotent: safe to re-run in the Supabase SQL Editor.
-- All monetary amounts are integer kobo. Raw BVN is NEVER stored in plain text;
-- only bvn_hash (SHA-256) and bvn_last4 are retained.

-- =======================================================================
-- 1. credit_bureau_checks — bureau lookup outcomes + 30-day dedup cache
-- =======================================================================
create table if not exists public.credit_bureau_checks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  application_id uuid references public.loan_applications(id) on delete cascade,
  customer_id uuid,
  bvn_hash text not null,
  bvn_last4 text not null,
  provider_used text not null
    check (provider_used in ('sandbox_test','mono','prembly','dojah','firstcentral_crc')),
  bureau_sources text[] not null default array['CRC','FirstCentral'],
  credit_score integer
    check (credit_score >= 300 and credit_score <= 850),
  risk_band text not null
    check (risk_band in ('low','medium','high','critical')),
  external_active_loans integer not null default 0 check (external_active_loans >= 0),
  external_total_debt_kobo bigint not null default 0 check (external_total_debt_kobo >= 0),
  external_overdue_debt_kobo bigint not null default 0 check (external_overdue_debt_kobo >= 0),
  recent_inquiries_30d integer not null default 0 check (recent_inquiries_30d >= 0),
  internal_active_loans integer not null default 0 check (internal_active_loans >= 0),
  internal_overdue_debt_kobo bigint not null default 0 check (internal_overdue_debt_kobo >= 0),
  debt_to_income_ratio numeric(6,2),
  underwriting_recommendation text not null
    check (underwriting_recommendation in ('approve','review_reduce_limit','decline_high_exposure')),
  external_facilities jsonb not null default '[]'::jsonb,
  raw_summary jsonb not null default '{}'::jsonb,
  checked_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists credit_bureau_checks_org_id_idx
  on public.credit_bureau_checks(org_id);
create index if not exists credit_bureau_checks_application_id_idx
  on public.credit_bureau_checks(application_id);
create index if not exists credit_bureau_checks_bvn_hash_idx
  on public.credit_bureau_checks(bvn_hash);
create index if not exists credit_bureau_checks_created_at_idx
  on public.credit_bureau_checks(created_at);

-- =======================================================================
-- 2. Credit summary columns on loan_applications
-- =======================================================================
alter table if exists public.loan_applications
  add column if not exists credit_score integer;
alter table if exists public.loan_applications
  add column if not exists credit_risk_band text;
alter table if exists public.loan_applications
  add column if not exists external_active_loans integer not null default 0;
alter table if exists public.loan_applications
  add column if not exists external_total_debt_kobo bigint not null default 0;
alter table if exists public.loan_applications
  add column if not exists external_overdue_debt_kobo bigint not null default 0;
alter table if exists public.loan_applications
  add column if not exists underwriting_recommendation text;
alter table if exists public.loan_applications
  add column if not exists credit_checked_at timestamptz;
alter table if exists public.loan_applications
  add column if not exists credit_provider text;

-- =======================================================================
-- 3. Row Level Security
-- =======================================================================
alter table if exists public.credit_bureau_checks enable row level security;

-- Staff/org isolation: officers can read & write checks for their own org only.
drop policy if exists "credit_bureau_checks_staff_org_isolation" on public.credit_bureau_checks;
create policy "credit_bureau_checks_staff_org_isolation" on public.credit_bureau_checks
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- =======================================================================
-- 4. Grants
-- =======================================================================
grant select, insert on public.credit_bureau_checks to authenticated;
grant update on public.loan_applications to authenticated;

-- ---------------------------------------------------------------------------
-- End of 0012
-- ---------------------------------------------------------------------------
