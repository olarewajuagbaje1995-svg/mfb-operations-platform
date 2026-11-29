-- supabase/migrations/0010_link_customer_signup_and_loans.sql
-- Phase 9 — Link customer signup/sign-in to loan applications & loan accounts.
--
-- Adds applicant_user_id to loan_applications, adds the customers_kyc_status_check
-- constraint (not_started / in_progress / complete / expired, default not_started),
-- creates the idempotent SECURITY DEFINER RPC public.link_customer_account(),
-- backfills the known customer (39880762-a054-4f95-adab-bf60f14f5a23 /
-- olarewajuagbaje1995@gmail.com) and application MFB-2BA92D68EB, and ensures RLS
-- policies allow borrowers to read their own customers, loan_applications,
-- loan_accounts, repayment_schedule, and repayments.
--
-- Idempotent: safe to run in the Supabase SQL Editor.
--   * ADD COLUMN IF NOT EXISTS for new columns.
--   * DO-guarded CHECK constraint so re-running is safe.
--   * CREATE OR REPLACE FUNCTION for the RPC.
--   * DROP POLICY IF EXISTS + CREATE POLICY for RLS.
--
-- Review and test-apply to a staging copy before production.

-- =======================================================================
-- 1. applicant_user_id on loan_applications
--    Links a public application to the auth user who submitted it.
-- =======================================================================
alter table if exists public.loan_applications
  add column if not exists applicant_user_id uuid references auth.users(id);

-- =======================================================================
-- 2. customers_kyc_status_check constraint + default 'not_started'
--    Valid values: 'not_started', 'in_progress', 'complete', 'expired'.
-- =======================================================================
do $$
begin
  alter table public.customers
    add constraint customers_kyc_status_check
      check (kyc_status in ('not_started', 'in_progress', 'complete', 'expired'));
exception when duplicate_object then null;
end $$;

alter table if exists public.customers
  alter column kyc_status set default 'not_started';

-- =======================================================================
-- 3. public.link_customer_account() — SECURITY DEFINER RPC (idempotent)
--
-- Matches auth.users email (lower(email)) against public.customers and
-- public.loan_applications, ensures a customers profile exists with
-- id = auth.uid() and kyc_status = 'not_started', links
-- loan_applications.customer_id = auth.uid() and
-- loan_applications.applicant_user_id = auth.uid(), and updates any matching
-- loan_accounts.customer_id = auth.uid().
-- =======================================================================
create or replace function public.link_customer_account()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_user_email text;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select lower(email) into v_user_email
  from auth.users
  where id = v_uid;

  -- Ensure a customers profile exists with id = auth.uid() and kyc_status = 'not_started'.
  -- org_id is resolved from an existing customer row matching the email, then from the
  -- user's active organization membership, then from any available organisation.
  insert into public.customers (id, org_id, email, kyc_status)
  select
    v_uid,
    coalesce(
      (select c.org_id from public.customers c where lower(c.email) = v_user_email limit 1),
      (select om.org_id from public.organization_members om where om.user_id = v_uid and om.status = 'active' limit 1),
      (select o.id from public.organizations o limit 1)
    ),
    v_user_email,
    'not_started'
  on conflict (id) do update set
    kyc_status = 'not_started',
    email = coalesce(public.customers.email, excluded.email);

  -- Link loan applications whose email matches the signed-in user's email.
  update public.loan_applications
  set customer_id = v_uid,
      applicant_user_id = v_uid
  where lower(email) = v_user_email
    and (customer_id is null or applicant_user_id is null);

  -- Link loan accounts via matching loan applications.
  update public.loan_accounts
  set customer_id = v_uid
  where customer_id is null
    and application_id in (
      select id from public.loan_applications
      where lower(email) = v_user_email
    );
end;
$$;

-- =======================================================================
-- 4. Idempotent backfill for the known customer & application
--    39880762-a054-4f95-adab-bf60f14f5a23 / olarewajuagbaje1995@gmail.com
--    MFB-2BA92D68EB (status = 'active_loan')
-- =======================================================================
do $$
declare
  v_uid uuid := '39880762-a054-4f95-adab-bf60f14f5a23'::uuid;
  v_user_email text := 'olarewajuagbaje1995@gmail.com';
begin
  -- Ensure customer profile exists for the known user.
  insert into public.customers (id, org_id, email, kyc_status)
  select
    v_uid,
    coalesce(
      (select c.org_id from public.customers c where lower(c.email) = v_user_email limit 1),
      (select o.id from public.organizations o limit 1)
    ),
    v_user_email,
    'not_started'
  on conflict (id) do update set
    kyc_status = 'not_started',
    email = coalesce(public.customers.email, excluded.email);

  -- Link loan application MFB-2BA92D68EB (and any application with matching email).
  update public.loan_applications
  set customer_id = v_uid,
      applicant_user_id = v_uid
  where reference = 'MFB-2BA92D68EB'
     or lower(email) = v_user_email;

  -- Link loan accounts via matching applications.
  update public.loan_accounts
  set customer_id = v_uid
  where customer_id is null
    and application_id in (
      select id from public.loan_applications
      where reference = 'MFB-2BA92D68EB' or lower(email) = v_user_email
    );
end $$;

-- =======================================================================
-- 5. RLS policies: borrowers read their own rows
-- =======================================================================

alter table if exists public.loan_applications enable row level security;

drop policy if exists "borrower_own_loan_applications" on public.loan_applications;
create policy "borrower_own_loan_applications" on public.loan_applications
  for select using (customer_id = auth.uid() or applicant_user_id = auth.uid());

-- borrower_own_customer_rows (from 0002/0008) — re-asserted idempotently.
drop policy if exists "borrower_own_customer_rows" on public.customers;
create policy "borrower_own_customer_rows" on public.customers
  for select using (auth.uid() = id);

-- borrower_own_loan_accounts (from 0008) — re-asserted idempotently.
drop policy if exists "borrower_own_loan_accounts" on public.loan_accounts;
create policy "borrower_own_loan_accounts" on public.loan_accounts
  for select using (customer_id = auth.uid());

-- borrower_own_repayment_schedule (from 0008) — re-asserted idempotently.
drop policy if exists "borrower_own_repayment_schedule" on public.repayment_schedule;
create policy "borrower_own_repayment_schedule" on public.repayment_schedule
  for select using (loan_account_id in (
    select id from public.loan_accounts where customer_id = auth.uid()
  ));

-- borrower_own_repayments (from 0008) — re-asserted idempotently.
drop policy if exists "borrower_own_repayments" on public.repayments;
create policy "borrower_own_repayments" on public.repayments
  for select using (loan_account_id in (
    select id from public.loan_accounts where customer_id = auth.uid()
  ));

-- ---------------------------------------------------------------------------
-- End of 0010
-- ---------------------------------------------------------------------------
