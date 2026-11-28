-- supabase/migrations/0009_payout_bank_verification.sql
-- Phase 3 — Payout Bank Account & Identity Verification.
--
-- Adds payout bank account columns to loan_applications, customers and
-- disbursements, plus CHECK constraints (NUBAN 10-digit account number,
-- optional 11-digit BVN) and idempotent RLS policies (DROP/CREATE pattern).
--
-- Idempotent: safe to run in the Supabase SQL Editor.
--   * ADD COLUMN IF NOT EXISTS for every new column.
--   * DO-guarded CHECK constraints so re-running is safe.
--   * DROP POLICY IF EXISTS + CREATE POLICY for RLS.
--
-- Review and test-apply to a staging copy before production.

-- =======================================================================
-- 1. Payout bank account columns on loan_applications
-- =======================================================================
alter table if exists public.loan_applications
  add column if not exists payout_bank_code text;
alter table if exists public.loan_applications
  add column if not exists payout_bank_name text;
alter table if exists public.loan_applications
  add column if not exists payout_account_number text;
alter table if exists public.loan_applications
  add column if not exists bvn text;
alter table if exists public.loan_applications
  add column if not exists payout_account_name text;
alter table if exists public.loan_applications
  add column if not exists payout_account_verified boolean default false;
alter table if exists public.loan_applications
  add column if not exists payout_verified_at timestamptz;

-- =======================================================================
-- 2. Payout bank account columns on customers (borrower can update later)
-- =======================================================================
alter table if exists public.customers
  add column if not exists payout_bank_code text;
alter table if exists public.customers
  add column if not exists payout_bank_name text;
alter table if exists public.customers
  add column if not exists payout_account_number text;
alter table if exists public.customers
  add column if not exists bvn text;
alter table if exists public.customers
  add column if not exists payout_account_name text;
alter table if exists public.customers
  add column if not exists payout_account_verified boolean default false;
alter table if exists public.customers
  add column if not exists payout_verified_at timestamptz;

-- =======================================================================
-- 3. Payout bank account columns on disbursements
-- =======================================================================
alter table if exists public.disbursements
  add column if not exists destination_account_name text;

-- =======================================================================
-- 4. CHECK constraints (idempotent via DO blocks)
-- =======================================================================
do $$
begin
  alter table public.loan_applications
    add constraint loan_applications_payout_account_number_nuban
      check (payout_account_number is null or payout_account_number ~ '^\d{10}$');
exception when duplicate_object then null;
end $$;

do $$
begin
  alter table public.loan_applications
    add constraint loan_applications_bvn_format
      check (bvn is null or bvn ~ '^\d{11}$');
exception when duplicate_object then null;
end $$;

do $$
begin
  alter table public.customers
    add constraint customers_payout_account_number_nuban
      check (payout_account_number is null or payout_account_number ~ '^\d{10}$');
exception when duplicate_object then null;
end $$;

do $$
begin
  alter table public.customers
    add constraint customers_bvn_format
      check (bvn is null or bvn ~ '^\d{11}$');
exception when duplicate_object then null;
end $$;

-- =======================================================================
-- 5. RLS policies (idempotent DROP/CREATE pattern)
-- =======================================================================

-- Borrowers see/manage only their own customer row (incl. payout columns).
drop policy if exists "borrower_own_customer_rows" on public.customers;
create policy "borrower_own_customer_rows" on public.customers
  for all using (auth.uid() = id);

-- Staff/org isolation on loan_applications (payout fields included).
drop policy if exists "staff_org_loan_applications" on public.loan_applications;
create policy "staff_org_loan_applications" on public.loan_applications
  for all using (org_id in (
    select org_id from public.organization_members
    where user_id = auth.uid() and status = 'active'
  ));

-- Staff/org isolation on disbursements (payout columns included).
drop policy if exists "staff_org_disbursements" on public.disbursements;
create policy "staff_org_disbursements" on public.disbursements
  for all using (org_id in (
    select org_id from public.organization_members
    where user_id = auth.uid() and status = 'active'
  ));

-- =======================================================================
-- 6. Pass destination_account_name through the initiation RPC
-- =======================================================================
-- Re-create initiate_disbursement so the resolved payout account name is
-- stored on the disbursement row for the pre-disbursement verification gate.
drop function if exists public.initiate_disbursement(uuid, uuid, bigint, text, text, text, text, text);

create or replace function public.initiate_disbursement(
  p_application_id uuid,
  p_org_id uuid,
  p_amount_kobo bigint,
  p_provider text,
  p_beneficiary_bank_code text,
  p_beneficiary_account_number text,
  p_beneficiary_account_name text,
  p_destination_account_name text,
  p_idempotency_key text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_disbursement_id uuid;
  v_maker_id uuid := auth.uid();
begin
  if v_maker_id is null then
    raise exception 'Authentication required';
  end if;

  -- Maker must be an active staff member of the organisation.
  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_maker_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  if p_amount_kobo is null or p_amount_kobo <= 0 then
    raise exception 'amount_kobo must be positive';
  end if;

  -- Idempotency: reject duplicate initiation.
  if exists (
    select 1 from public.disbursements where idempotency_key = p_idempotency_key
  ) then
    raise exception 'Idempotency key already used';
  end if;

  insert into public.disbursements (
    reference, org_id, application_id, amount_kobo, currency, provider,
    beneficiary_bank_code, beneficiary_account_number, beneficiary_account_name,
    destination_account_name, maker_id, status, idempotency_key, created_at, updated_at
  ) values (
    'DISB-' || encode(gen_random_uuid()::bytea, 'hex') || '-' || extract(epoch from now())::text,
    p_org_id, p_application_id, p_amount_kobo, 'NGN', p_provider,
    p_beneficiary_bank_code, p_beneficiary_account_number, p_beneficiary_account_name,
    p_destination_account_name, v_maker_id, 'awaiting_approval', p_idempotency_key, now(), now()
  ) returning id into v_disbursement_id;

  insert into public.disbursement_approvals (
    disbursement_id, action, checker_id, reason, created_at
  ) values (
    v_disbursement_id, 'initiate', v_maker_id,
    'Disbursement initiated by maker', now()
  );

  return v_disbursement_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- End of 0009
-- ---------------------------------------------------------------------------
