-- supabase/migrations/0003_reconcile_and_disbursement_rpcs.sql
-- Phase 2 — Disbursement Management.
--
-- Reconciles the schema naming conflicts flagged in Phase 1 so the database
-- schema is 100% consistent before adding disbursement RPCs, and extends the
-- existing public.disbursements table with the columns required by the
-- maker-checker disbursement workflow.
--
-- Idempotent: safe to run in the Supabase SQL Editor. Uses ADD COLUMN IF NOT
-- EXISTS and DO-guarded constraints so re-running is safe.
--
-- Assumptions (could not be verified against the live DB without service_role):
--   * public.disbursements, public.repayment_schedule (singular),
--     public.audit_log (singular) and public.repayments already exist.
--   * public.repayment_schedules and public.audit_logs (plural) were created in
--     migration 0002.
-- Review and test-apply to a staging copy before production.

-- =======================================================================
-- 1. Naming-conflict reconciliation
-- =======================================================================
-- Bring the existing singular tables in line with the plural tables created in
-- 0002 so both naming conventions carry the same core columns.

alter table if exists public.repayment_schedule
  add column if not exists loan_application_id uuid references public.loan_applications(id);
alter table if exists public.repayment_schedule
  add column if not exists customer_id uuid references public.customers(id);
alter table if exists public.repayment_schedule
  add column if not exists total_amount_kobo bigint;
alter table if exists public.repayment_schedule
  add column if not exists currency text default 'NGN';
alter table if exists public.repayment_schedule
  add column if not exists installment_count integer;
alter table if exists public.repayment_schedule
  add column if not exists first_due_date date;
alter table if exists public.repayment_schedule
  add column if not exists status text default 'active';
alter table if exists public.repayment_schedule
  add column if not exists created_at timestamptz default now();
alter table if exists public.repayment_schedule
  add column if not exists updated_at timestamptz default now();

alter table if exists public.audit_log
  add column if not exists actor_id uuid references auth.users(id);
alter table if exists public.audit_log
  add column if not exists action text;
alter table if exists public.audit_log
  add column if not exists entity_type text;
alter table if exists public.audit_log
  add column if not exists entity_id uuid;
alter table if exists public.audit_log
  add column if not exists old_values jsonb;
alter table if exists public.audit_log
  add column if not exists new_values jsonb;
alter table if exists public.audit_log
  add column if not exists created_at timestamptz default now();

-- public.repayments already exists; ensure the columns used by the waterfall
-- / disbursement workflow are present.
alter table if exists public.repayments
  add column if not exists reference text;
alter table if exists public.repayments
  add column if not exists amount_kobo bigint;
alter table if exists public.repayments
  add column if not exists currency text default 'NGN';
alter table if exists public.repayments
  add column if not exists status text default 'pending';
alter table if exists public.repayments
  add column if not exists paid_at timestamptz;
alter table if exists public.repayments
  add column if not exists provider_reference text;
alter table if exists public.repayments
  add column if not exists idempotency_key text;
alter table if exists public.repayments
  add column if not exists created_at timestamptz default now();

-- =======================================================================
-- 2. Extend existing public.disbursements for the maker-checker workflow
-- =======================================================================
alter table if exists public.disbursements
  add column if not exists amount_kobo bigint;
alter table if exists public.disbursements
  add column if not exists currency text default 'NGN';
alter table if exists public.disbursements
  add column if not exists provider text;
alter table if exists public.disbursements
  add column if not exists provider_reference text;
alter table if exists public.disbursements
  add column if not exists maker_id uuid references auth.users(id);
alter table if exists public.disbursements
  add column if not exists checker_id uuid references auth.users(id);
alter table if exists public.disbursements
  add column if not exists approved_at timestamptz;
alter table if exists public.disbursements
  add column if not exists rejection_reason text;
alter table if exists public.disbursements
  add column if not exists idempotency_key text;
alter table if exists public.disbursements
  add column if not exists beneficiary_bank_code text;
alter table if exists public.disbursements
  add column if not exists beneficiary_account_number text;
alter table if exists public.disbursements
  add column if not exists beneficiary_account_name text;
alter table if exists public.disbursements
  add column if not exists failure_reason text;
alter table if exists public.disbursements
  add column if not exists attempt_count integer default 0;
alter table if exists public.disbursements
  add column if not exists updated_at timestamptz default now();

-- Maker-checker separation: maker cannot be the checker.
do $$
begin
  alter table public.disbursements
    add constraint disbursement_maker_not_checker
      check (maker_id is distinct from checker_id);
exception when duplicate_object then null;
end $$;

-- Idempotency key uniqueness (prevents duplicate disbursement processing).
do $$
begin
  alter table public.disbursements
    add constraint disbursements_idempotency_key_key unique (idempotency_key);
exception when duplicate_object then null;
end $$;

-- Amount integrity.
do $$
begin
  alter table public.disbursements
    add constraint disbursements_amount_kobo_positive check (amount_kobo > 0);
exception when duplicate_object then null;
end $$;

-- =======================================================================
-- 3. Disbursement RPCs (maker-checker workflow)
-- =======================================================================

-- Maker initiates a disbursement request. Status: awaiting_approval.
create or replace function public.initiate_disbursement(
  p_application_id uuid,
  p_org_id uuid,
  p_amount_kobo bigint,
  p_provider text,
  p_beneficiary_bank_code text,
  p_beneficiary_account_number text,
  p_beneficiary_account_name text,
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
    maker_id, status, idempotency_key, created_at, updated_at
  ) values (
    'DISB-' || encode(gen_random_uuid()::bytea, 'hex') || '-' || extract(epoch from now())::text,
    p_org_id, p_application_id, p_amount_kobo, 'NGN', p_provider,
    p_beneficiary_bank_code, p_beneficiary_account_number, p_beneficiary_account_name,
    v_maker_id, 'awaiting_approval', p_idempotency_key, now(), now()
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

-- Checker approves or rejects a disbursement. Enforces maker_id <> checker_id.
create or replace function public.decide_disbursement(
  p_disbursement_id uuid,
  p_decision text,        -- 'approve' | 'reject'
  p_reason text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_checker_id uuid := auth.uid();
  v_maker_id uuid;
  v_status text;
begin
  if v_checker_id is null then
    raise exception 'Authentication required';
  end if;

  if p_decision not in ('approve', 'reject') then
    raise exception "decision must be 'approve' or 'reject'";
  end if;

  select maker_id, status into v_maker_id, v_status
  from public.disbursements
  where id = p_disbursement_id;

  if not found then
    raise exception 'Disbursement not found';
  end if;

  -- Maker-checker: checker cannot be the maker.
  if v_maker_id = v_checker_id then
    raise exception 'Maker cannot approve or reject their own disbursement';
  end if;

  -- Only awaiting_approval requests can be decided.
  if v_status <> 'awaiting_approval' then
    raise exception 'Disbursement is not awaiting approval (current status: %)', v_status;
  end if;

  -- Checker must be an active staff member of the same organisation.
  if not exists (
    select 1 from public.organization_members om
    join public.disbursements d on d.org_id = om.org_id
    where d.id = p_disbursement_id and om.user_id = v_checker_id and om.status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this disbursement organisation';
  end if;

  if p_decision = 'approve' then
    update public.disbursements
    set status = 'approved', checker_id = v_checker_id, approved_at = now(),
        updated_at = now()
    where id = p_disbursement_id;

    insert into public.disbursement_approvals (
      disbursement_id, action, checker_id, reason, created_at
    ) values (
      p_disbursement_id, 'approve', v_checker_id, p_reason, now()
    );
  else
    update public.disbursements
    set status = 'rejected', checker_id = v_checker_id, rejection_reason = p_reason,
        updated_at = now()
    where id = p_disbursement_id;

    insert into public.disbursement_approvals (
      disbursement_id, action, checker_id, reason, created_at
    ) values (
      p_disbursement_id, 'reject', v_checker_id, p_reason, now()
    );
  end if;
end;
$$;

-- Transition a disbursement through processing states (settled / failed / reversed).
create or replace function public.transition_disbursement_status(
  p_disbursement_id uuid,
  p_to_status text,
  p_provider_reference text,
  p_failure_reason text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_to_status not in ('processing','settled','failed','reversed','requires_investigation') then
    raise exception 'Invalid disbursement status';
  end if;

  update public.disbursements
  set status = p_to_status,
      provider_reference = coalesce(p_provider_reference, provider_reference),
      failure_reason = coalesce(p_failure_reason, failure_reason),
      attempt_count = coalesce(attempt_count, 0) + 1,
      updated_at = now()
  where id = p_disbursement_id;

  if not found then
    raise exception 'Disbursement not found';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- End of 0003
-- ---------------------------------------------------------------------------
