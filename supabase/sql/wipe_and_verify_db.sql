-- supabase/sql/wipe_and_verify_db.sql
-- MFB Operations Platform — consolidated database wipe + schema verification.
--
-- Purpose:
--   (a) Ensure public.bank_account_verifications exists with every column the
--       Monnify-only verification flow references
--       (account_name, verification_reference, bvn, bvn_hash, bvn_last4,
--        match_score, verified, is_verified, verified_at, error_message,
--        metadata, raw_response, …).
--   (b) Re-point the provider check constraint to 'monnify' + 'test_mode'
--       (Monnify-only platform; 'test_mode' is used by the
--       gateway-unreachable fallback only).
--   (c) Wipe all customer/test business data and non-admin auth users,
--       PRESERVING olarewajuagbaje@gmail.com (the admin user, resolved by UUID).
--   (d) Verification selects confirming the wipe and the preserved admin user.
--
-- Run in: Supabase Dashboard → SQL Editor, as the postgres role (RLS bypassed).
-- Idempotent: every statement is guarded, safe to re-run.
--
-- WARNING: this deletes data. Review before running against production.

-- -------------------------------------------------------------------------
-- 0. Resolve the admin user to preserve (by email → UUID).
-- -------------------------------------------------------------------------

do $$
declare
  v_admin_email text := 'olarewajuagbaje@gmail.com';
  v_admin_uid uuid;
begin
  select id into v_admin_uid
  from auth.users
  where email = v_admin_email
  limit 1;

  if v_admin_uid is null then
    raise exception 'Admin user % not found in auth.users — refusing to wipe.', v_admin_email;
  end if;

  raise notice 'Admin user preserved: % (uid %)', v_admin_email, v_admin_uid;
end $$;

-- -------------------------------------------------------------------------
-- (a) bank_account_verifications — ensure table + Monnify-flow columns
-- -------------------------------------------------------------------------

do $$
begin
  if to_regclass('public.bank_account_verifications') is null then
    execute $f$
      create table public.bank_account_verifications (
        id uuid primary key default gen_random_uuid(),
        org_id uuid not null,
        customer_id uuid,
        account_number text not null,
        account_name text,
        bank_code text,
        provider text not null default 'monnify',
        verification_reference text,
        status text not null default 'pending',
        verified_at timestamptz,
        created_at timestamptz default now()
      );
    $f$;
    raise notice 'Created public.bank_account_verifications (no FKs — migrations define them).';
  else
    raise notice 'public.bank_account_verifications already exists.';
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'bvn'
  ) then
    alter table public.bank_account_verifications add column bvn text;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'bvn_hash'
  ) then
    alter table public.bank_account_verifications add column bvn_hash text;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'bvn_last4'
  ) then
    alter table public.bank_account_verifications add column bvn_last4 text;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'match_score'
  ) then
    alter table public.bank_account_verifications add column match_score numeric;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'verified'
  ) then
    alter table public.bank_account_verifications add column verified boolean;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'is_verified'
  ) then
    alter table public.bank_account_verifications add column is_verified boolean;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'verified_at'
  ) then
    alter table public.bank_account_verifications add column verified_at timestamptz;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'error_message'
  ) then
    alter table public.bank_account_verifications add column error_message text;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'metadata'
  ) then
    alter table public.bank_account_verifications add column metadata jsonb;
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'bank_account_verifications' and column_name = 'raw_response'
  ) then
    alter table public.bank_account_verifications add column raw_response jsonb;
  end if;
end $$;

-- -------------------------------------------------------------------------
-- (b) Wipe customer/test business data.
--     audit_logs is protected by immutability triggers (prevent_audit_log_mutation
--     on UPDATE and DELETE) — user triggers are disabled around the delete.
-- -------------------------------------------------------------------------

do $$
declare
  rec record;
begin
  if to_regclass('public.audit_logs') is not null then
    execute 'alter table public.audit_logs disable trigger user';
    raise notice 'Disabled user triggers on public.audit_logs.';
  end if;

  for rec in
    select table_name
    from (values
      ('disbursement_approvals'), ('payment_transactions'), ('disbursements'),
      ('bank_account_verifications'), ('credit_bureau_checks'),
      ('repayment_installments'), ('repayment_schedules'), ('repayment_schedule'),
      ('repayments'), ('loan_accounts'), ('loan_applications'), ('customers'),
      ('audit_trail'), ('audit_logs'), ('audit_log')
    ) as v(table_name)
    order by 1
  loop
    if to_regclass('public.' || rec.table_name) is null then
      raise notice '  %: table missing, skipped', rec.table_name;
      continue;
    end if;

    execute format('delete from %I', rec.table_name);
    raise notice '  %: deleted all rows', rec.table_name;
  end loop;

exception
  when others then
    if to_regclass('public.audit_logs') is not null then
      execute 'alter table public.audit_logs enable trigger user';
      raise notice 'Re-enabled user triggers on public.audit_logs (error path).';
    end if;
    raise;
end $$;

do $$
begin
  if to_regclass('public.audit_logs') is not null then
    execute 'alter table public.audit_logs enable trigger user';
    raise notice 'Re-enabled user triggers on public.audit_logs.';
  end if;
end $$;

-- -------------------------------------------------------------------------
-- (c) Wipe non-admin rows from user-scoped public tables (profiles,
--     user_roles, org_members, member_roles, platform_roles, audit_trail).
--     Rows owned by the admin UUID are preserved.
-- -------------------------------------------------------------------------

do $$
declare
  v_admin_email text := 'olarewajuagbaje@gmail.com';
  v_admin_uid uuid;
  rec record;
  v_key text;
begin
  select id into v_admin_uid
  from auth.users
  where email = v_admin_email
  limit 1;

  for rec in
    select table_name
    from (values
      ('organization_members'), ('user_roles'), ('member_roles'),
      ('platform_roles'), ('profiles'), ('audit_trail')
    ) as v(table_name)
    order by 1
  loop
    if to_regclass('public.' || rec.table_name) is null then
      raise notice '  %: table missing, skipped', rec.table_name;
      continue;
    end if;

    select column_name into v_key
    from information_schema.columns
    where table_schema = 'public'
      and table_name = rec.table_name
      and column_name = any (array['user_id', 'actor_id', 'id'])
    order by case column_name
      when 'user_id' then 1 when 'actor_id' then 2 when 'id' then 3
    end
    limit 1;

    if v_key is null then
      raise notice '  %: no user-scoped key column found, skipping', rec.table_name;
      continue;
    end if;

    execute format(
      'delete from %I where %I is distinct from $1',
      rec.table_name, v_key
    ) using v_admin_uid;
    raise notice '  %: deleted non-admin rows (key %)', rec.table_name, v_key;
  end loop;
end $$;

-- -------------------------------------------------------------------------
-- (d) Re-point the provider check constraint to Monnify-only (+ test_mode).
--     The table was emptied above, so adding the constraint cannot fail on
--     existing rows. 'test_mode' is kept for the gateway-unreachable fallback.
-- -------------------------------------------------------------------------

do $$
declare
  rec record;
begin
  for rec in
    select conname
    from pg_constraint
    where conrelid = 'public.bank_account_verifications'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%provider%'
  loop
    execute format('alter table public.bank_account_verifications drop constraint %I', rec.conname);
    raise notice 'Dropped provider check constraint %.', rec.conname;
  end loop;

  alter table public.bank_account_verifications
    add constraint bank_account_verifications_provider_check
    check (provider in ('monnify', 'test_mode'));
  raise notice 'Added provider check constraint (monnify, test_mode).';
exception when duplicate_object then null;
end $$;

-- -------------------------------------------------------------------------
-- (e) Delete non-admin auth.users, preserving the admin user (by UUID).
-- -------------------------------------------------------------------------

delete from auth.users
where email is distinct from 'olarewajuagbaje@gmail.com';

-- -------------------------------------------------------------------------
-- (f) Verification selects.
-- -------------------------------------------------------------------------

-- Preserved admin user.
select id, email, raw_user_meta_data, created_at
from auth.users
where email = 'olarewajuagbaje@gmail.com';

-- Sanity: no non-admin auth users remain.
select count(*) as remaining_non_admin_auth_users
from auth.users
where email is distinct from 'olarewajuagbaje@gmail.com';

-- Remaining rows per core table (all should be 0).
do $$
declare
  rec record;
  v_cnt bigint;
begin
  raise notice '--- Remaining rows after wipe ---';
  for rec in
    select t
    from (values
      ('bank_account_verifications'), ('customers'), ('loan_applications'),
      ('loan_accounts'), ('repayments'), ('repayment_schedule'), ('repayment_schedules'),
      ('repayment_installments'), ('disbursements'), ('payment_transactions'),
      ('disbursement_approvals'), ('credit_bureau_checks'), ('audit_trail'),
      ('audit_logs'), ('audit_log'), ('organization_members'), ('profiles')
    ) as v(t)
    order by 1
  loop
    if to_regclass('public.' || rec.t) is not null then
      execute format('select count(*) from %I', rec.t) into v_cnt;
      raise notice '  %: %', rec.t, v_cnt;
    else
      raise notice '  %: (table missing)', rec.t;
    end if;
  end loop;
end $$;

-- bank_account_verifications schema check (columns the Monnify flow needs).
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and table_name = 'bank_account_verifications'
order by ordinal_position;

-- Provider check constraint.
select conname, pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.bank_account_verifications'::regclass
  and contype = 'c'
  and pg_get_constraintdef(oid) like '%provider%';

-- Done.
select 'wipe_and_verify_db.sql: complete' as status;
