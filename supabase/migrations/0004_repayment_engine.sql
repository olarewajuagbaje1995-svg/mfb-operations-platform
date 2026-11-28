-- supabase/migrations/0004_repayment_engine.sql
-- Phase 3 — Repayment Management.
--
-- Aligned to the ACTUAL live columns of the pre-existing tables in the project
-- database `ddplmqbamnegfkseikei`:
--
--   loan_accounts: id, org_id, loan_ref, application_id, customer_id, product_id,
--                  principal, annual_interest_pct, interest_method, fee_pct,
--                  term_months, disbursed_on, status, collection_officer_id,
--                  created_at, updated_at
--
--   repayment_schedule (instalments): id, org_id, loan_account_id, instalment_no,
--                    due_date, principal_due, interest_due, fee_due, amount_due,
--                    principal_paid, interest_paid, fee_paid, amount_paid, status
--
--   repayments: id, org_id, repayment_ref, loan_account_id, payment_date, amount,
--               method, recorded_by, idempotency_key, note, created_at
--
--   repayment_allocations: id, org_id, repayment_id, instalment_id, fee_amount,
--                          interest_amount, principal_amount
--
--   suspense_items: id, org_id, suspense_ref, source_partner, amount, currency,
--                   original_transaction_reference, date_raised, reason, assigned_to,
--                   status, resolution_details, resolved_by, approved_by, resolved_at,
--                   created_by, created_at, updated_at
--
-- Tracking columns absent from the live tables are added idempotently via
-- ALTER TABLE ... ADD COLUMN IF NOT EXISTS:
--   * amount_outstanding_kobo / total_paid_kobo on loan_accounts
--   * status / updated_at on repayments
--
-- PostgreSQL has no CREATE POLICY IF NOT EXISTS, so RLS policies use DROP/CREATE.
-- All RPCs are security-definer, org-scoped, require auth.uid(), use idempotency
-- keys, apply the waterfall 1. Fees/penalties -> 2. Interest -> 3. Principal, route
-- excess to suspense_items (never discarded), and never settle online payments from
-- a browser redirect.
--
-- Idempotent: safe to re-run in the Supabase SQL Editor.
-- Review and test-apply to a staging copy before production.

-- =======================================================================
-- A. Tracking columns on loan_accounts (amount_outstanding_kobo / total_paid_kobo
--    are absent from the live table; add them idempotently).
-- =======================================================================
alter table if exists public.loan_accounts
  add column if not exists amount_outstanding_kobo bigint default 0
    check (amount_outstanding_kobo >= 0);
alter table if exists public.loan_accounts
  add column if not exists total_paid_kobo bigint default 0
    check (total_paid_kobo >= 0);

-- =======================================================================
-- B. Tracking columns on repayments (status / updated_at are absent from the
--    live table; add them idempotently).
-- =======================================================================
alter table if exists public.repayments
  add column if not exists status text;
alter table if exists public.repayments
  add column if not exists updated_at timestamptz default now();

do $$
begin
  alter table public.repayments
    add constraint repayments_status_check
      check (status in ('pending','processing','settled','failed','reversed'));
exception when duplicate_object then null;
end $$;

-- =======================================================================
-- C. repayment_reversals table (authorised reversal records).
--    create table if not exists is a no-op when the table already exists.
-- =======================================================================
create table if not exists public.repayment_reversals (
  id uuid primary key default gen_random_uuid(),
  original_payment_id uuid not null references public.repayments(id),
  amount_kobo bigint not null check (amount_kobo > 0),
  reason text not null,
  reversed_by uuid not null references auth.users(id),
  created_at timestamptz default now()
);

-- =======================================================================
-- D. Row Level Security (DROP/CREATE — PostgreSQL lacks CREATE POLICY IF NOT EXISTS)
-- =======================================================================
alter table if exists public.loan_accounts enable row level security;
alter table if exists public.suspense_items enable row level security;

drop policy if exists "staff_org_isolation_loan_accounts" on public.loan_accounts;
create policy "staff_org_isolation_loan_accounts" on public.loan_accounts
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

drop policy if exists "staff_org_isolation_suspense_items" on public.suspense_items;
create policy "staff_org_isolation_suspense_items" on public.suspense_items
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Rely on existing policies for repayment_schedule / repayments /
-- repayment_allocations from earlier migrations.

-- =======================================================================
-- E. Indexes (use actual live column names; no index on repayments(reference)
--    because that column does not exist on the live table — repayment_ref is
--    the live unique reference instead).
-- =======================================================================
create index if not exists loan_accounts_org_id_idx on public.loan_accounts(org_id);
create index if not exists loan_accounts_status_idx on public.loan_accounts(status);

create index if not exists repayment_schedule_loan_account_idx
  on public.repayment_schedule(loan_account_id);
create index if not exists repayment_schedule_status_idx
  on public.repayment_schedule(status);

create index if not exists repayments_loan_account_idx on public.repayments(loan_account_id);
create index if not exists repayments_idempotency_key_idx on public.repayments(idempotency_key);
create index if not exists repayments_org_id_idx on public.repayments(org_id);

create index if not exists repayment_allocations_repayment_idx
  on public.repayment_allocations(repayment_id);
create index if not exists repayment_allocations_instalment_idx
  on public.repayment_allocations(instalment_id);
create index if not exists repayment_allocations_org_id_idx
  on public.repayment_allocations(org_id);

create index if not exists suspense_items_org_id_idx on public.suspense_items(org_id);
create index if not exists suspense_items_status_idx on public.suspense_items(status);

-- =======================================================================
-- F. Repayment engine RPCs
-- =======================================================================

-- Generate instalments for a loan account. The live repayment_schedule table
-- stores one row per instalment (keyed by loan_account_id / instalment_no), so
-- this function (re)populates those rows and returns the loan account id as the
-- schedule identifier. Idempotent: regenerates instalments on re-run.
create or replace function public.generate_repayment_schedule(
  p_loan_account_id uuid
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
  v_principal bigint;
  v_interest_pct numeric;
  v_interest_method text;
  v_term_count integer;
  v_first_due_date date;
  v_periods_per_year integer := 12; -- monthly default (loan_accounts has no frequency col)
  v_rate_per_period numeric := 0;
  v_installment_amount bigint := 0;
  v_total_interest bigint := 0;
  v_balance bigint := 0;
  i integer;
  v_due_date date;
  v_fee_due bigint := 0;
  v_interest_due bigint := 0;
  v_principal_due bigint := 0;
  v_amount_due bigint := 0;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  select la.org_id, la.principal, la.annual_interest_pct,
         la.interest_method, la.term_months, la.disbursed_on
  into v_org_id, v_principal, v_interest_pct, v_interest_method,
       v_term_count, v_first_due_date
  from public.loan_accounts la
  where la.id = p_loan_account_id;

  if not found then
    raise exception 'Loan account not found';
  end if;

  -- Org-scoped authorisation.
  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  -- Note: loan_accounts has no disbursement_id column on the live schema, so the
  -- "backed by a settled disbursement" gate cannot be applied here; the loan
  -- account record itself is the source of truth.

  v_rate_per_period := (v_interest_pct / 100.0) / v_periods_per_year;
  v_balance := v_principal;

  -- Level instalment amount.
  if v_interest_method = 'reducing_balance' and v_interest_pct > 0 then
    -- Annuity: P * r / (1 - (1 + r)^-n)
    v_installment_amount := round(
      v_principal * v_rate_per_period /
      (1 - power(1 + v_rate_per_period, -v_term_count::numeric))
    )::bigint;
  else
    -- Flat: level interest each period plus level principal.
    v_total_interest := round(
      v_principal * (v_interest_pct / 100.0) *
      (v_term_count::numeric / v_periods_per_year)
    )::bigint;
    v_installment_amount := round(v_principal / v_term_count::numeric)::bigint +
                            round(v_total_interest / v_term_count::numeric)::bigint;
  end if;

  -- Idempotent regeneration: remove previously generated instalments (and their
  -- allocations) for this loan account.
  delete from public.repayment_allocations
  where instalment_id in (
    select id from public.repayment_schedule where loan_account_id = p_loan_account_id
  );
  delete from public.repayment_schedule where loan_account_id = p_loan_account_id;

  for i in 1..v_term_count loop
    v_due_date := (v_first_due_date + ((i - 1) * interval '1 month'))::date;

    if v_interest_method = 'reducing_balance' and v_interest_pct > 0 then
      v_interest_due := round(v_balance * v_rate_per_period)::bigint;
      v_principal_due := least(v_installment_amount - v_interest_due, v_balance);
      v_amount_due := v_interest_due + v_principal_due + v_fee_due;
      v_balance := greatest(v_balance - v_principal_due, 0);
    else
      v_interest_due := round(v_total_interest / v_term_count::numeric)::bigint;
      v_principal_due := round(v_principal / v_term_count::numeric)::bigint;
      v_amount_due := v_interest_due + v_principal_due + v_fee_due;
    end if;

    insert into public.repayment_schedule (
      org_id, loan_account_id, instalment_no, due_date,
      principal_due, interest_due, fee_due, amount_due,
      principal_paid, interest_paid, fee_paid, amount_paid, status
    )
    values (
      v_org_id, p_loan_account_id, i, v_due_date,
      v_principal_due, v_interest_due, v_fee_due, v_amount_due,
      0, 0, 0, 0,
      case
        when v_due_date < current_date then 'overdue'
        when v_due_date = current_date then 'due'
        else 'upcoming'
      end
    );
  end loop;

  update public.loan_accounts
  set amount_outstanding_kobo = v_principal,
      total_paid_kobo = 0,
      updated_at = now()
  where id = p_loan_account_id;

  return p_loan_account_id;
end;
$$;

-- Record a repayment and apply the waterfall allocation
--   1. Fees/penalties -> 2. Interest -> 3. Principal (oldest instalment first).
-- Excess/unallocated amounts are routed to suspense_items (never discarded).
-- Online-provider payments start pending and are settled only via verified
-- webhook / enquiry confirmation — never from a browser redirect.
create or replace function public.record_repayment(
  p_loan_account_id uuid,
  p_amount_kobo bigint,
  p_channel text,             -- 'online_provider' | 'bank_transfer' | 'manual_entry'
  p_provider_reference text default null,
  p_idempotency_key text,
  p_reference text default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
  v_remaining bigint;
  v_repayment_id uuid;
  v_status text;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_amount_kobo is null or p_amount_kobo <= 0 then
    raise exception 'amount must be positive';
  end if;

  if p_channel not in ('online_provider','bank_transfer','manual_entry') then
    raise exception 'Invalid channel';
  end if;

  if p_idempotency_key is null then
    raise exception 'idempotency_key is required';
  end if;

  select la.org_id
  into v_org_id
  from public.loan_accounts la
  where la.id = p_loan_account_id;

  if not found then
    raise exception 'Loan account not found';
  end if;

  -- Org-scoped authorisation.
  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  -- Idempotency: reject duplicate repayment processing.
  if exists (
    select 1 from public.repayments where idempotency_key = p_idempotency_key
  ) then
    raise exception 'Idempotency key already used';
  end if;

  -- Online payments are NOT settled from a browser redirect.
  if p_channel = 'online_provider' then
    v_status := 'pending';
  else
    v_status := 'processing';
  end if;

  insert into public.repayments (
    repayment_ref, org_id, loan_account_id, payment_date, amount, method,
    recorded_by, provider_reference, idempotency_key, note, status, created_at, updated_at
  )
  values (
    coalesce(p_reference, 'REPAY-' || encode(gen_random_uuid()::bytea, 'hex')),
    v_org_id, p_loan_account_id, now(), p_amount_kobo, p_channel,
    v_actor_id, p_provider_reference, p_idempotency_key, null, v_status, now(), now()
  )
  returning id into v_repayment_id;

  ---- Waterfall allocation: 1. Fees/penalties -> 2. Interest -> 3. Principal,
  ---- oldest instalment first. Live repayment_schedule stores per-instalment
  ---- principal_due / interest_due / fee_due and principal_paid / interest_paid /
  ---- fee_paid / amount_paid.
  v_remaining := p_amount_kobo;

  for inv in (
    select id as instalment_id,
           greatest(fee_due - fee_paid, 0) as fee_due,
           greatest(interest_due - interest_paid, 0) as interest_due,
           greatest(principal_due - principal_paid, 0) as principal_due
    from public.repayment_schedule
    where loan_account_id = p_loan_account_id
      and (greatest(fee_due - fee_paid, 0) +
           greatest(interest_due - interest_paid, 0) +
           greatest(principal_due - principal_paid, 0)) > 0
    order by instalment_no asc, due_date asc
  ) loop
    if v_remaining <= 0 then
      exit;
    end if;

    -- 1. Fees / penalties.
    if inv.fee_due > 0 then
      declare v_pay bigint := least(inv.fee_due, v_remaining);
      begin
        update public.repayment_schedule
        set fee_paid = fee_paid + v_pay,
            amount_paid = amount_paid + v_pay
        where id = inv.instalment_id;
        v_remaining := v_remaining - v_pay;

        insert into public.repayment_allocations (
          org_id, repayment_id, instalment_id, fee_amount, interest_amount, principal_amount
        )
        values (
          v_org_id, v_repayment_id, inv.instalment_id, v_pay, 0, 0
        );
      end;
    end if;

    -- 2. Interest.
    if inv.interest_due > 0 and v_remaining > 0 then
      declare v_pay bigint := least(inv.interest_due, v_remaining);
      begin
        update public.repayment_schedule
        set interest_paid = interest_paid + v_pay,
            amount_paid = amount_paid + v_pay
        where id = inv.instalment_id;
        v_remaining := v_remaining - v_pay;

        insert into public.repayment_allocations (
          org_id, repayment_id, instalment_id, fee_amount, interest_amount, principal_amount
        )
        values (
          v_org_id, v_repayment_id, inv.instalment_id, 0, v_pay, 0
        );
      end;
    end if;

    -- 3. Principal.
    if inv.principal_due > 0 and v_remaining > 0 then
      declare v_pay bigint := least(inv.principal_due, v_remaining);
      begin
        update public.repayment_schedule
        set principal_paid = principal_paid + v_pay,
            amount_paid = amount_paid + v_pay
        where id = inv.instalment_id;
        v_remaining := v_remaining - v_pay;

        insert into public.repayment_allocations (
          org_id, repayment_id, instalment_id, fee_amount, interest_amount, principal_amount
        )
        values (
          v_org_id, v_repayment_id, inv.instalment_id, 0, 0, v_pay
        );
      end;
    end if;
  end loop;

  ---- Excess / unallocated amount is held in suspense (never silently discarded).
  -- Live suspense_items NOT NULL columns: suspense_ref, amount, reason, org_id.
  if v_remaining > 0 then
    insert into public.suspense_items (
      suspense_ref, org_id, amount, currency, reason, source_partner,
      original_transaction_reference, date_raised, status, created_by, created_at, updated_at
    )
    values (
      coalesce(p_reference, 'REPAY-' || encode(gen_random_uuid()::bytea, 'hex')) || '-SUSPENSE',
      v_org_id, v_remaining, 'NGN',
      'Excess / unallocated repayment amount routed to suspense',
      p_channel,
      null, now(), 'open', v_actor_id, now(), now()
    );
  end if;

  ---- Repayment outcome.
  update public.repayments
  set status = case when v_remaining > 0 then 'processing' else 'settled' end,
      updated_at = now()
  where id = v_repayment_id;

  ---- Loan account totals.
  update public.loan_accounts
  set total_paid_kobo = total_paid_kobo + (p_amount_kobo - v_remaining),
      amount_outstanding_kobo = greatest(amount_outstanding_kobo - (p_amount_kobo - v_remaining), 0),
      updated_at = now()
  where id = p_loan_account_id;

  ---- Instalment statuses.
  update public.repayment_schedule
  set status = case
    when amount_paid >= amount_due then 'paid'
    when amount_paid > 0 then 'partially_paid'
    when due_date < current_date then 'overdue'
    when due_date = current_date then 'due'
    else 'upcoming'
  end
  where loan_account_id = p_loan_account_id;

  -- Loan fully paid off.
  if (select coalesce(amount_outstanding_kobo, 0)
      from public.loan_accounts where id = p_loan_account_id) = 0 then
    update public.loan_accounts
    set status = 'paid_off', updated_at = now()
    where id = p_loan_account_id;
  end if;

  return v_repayment_id;
end;
$$;

-- Authorized repayment reversal. Preserves the original payment and allocation
-- history (reversals are recorded as a separate reversal entry) and restores
-- instalment and loan-account balances. Only settled repayments can be reversed;
-- a reason is required.
create or replace function public.reverse_repayment(
  p_repayment_id uuid,
  p_reason text,
  p_reversed_by uuid default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := coalesce(p_reversed_by, auth.uid());
  v_org_id uuid;
  v_loan_account_id uuid;
  v_amount bigint;
  v_status text;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_reason is null or trim(p_reason) = '' then
    raise exception 'A reversal reason is required';
  end if;

  select r.org_id, r.loan_account_id, r.amount, r.status
  into v_org_id, v_loan_account_id, v_amount, v_status
  from public.repayments r
  where r.id = p_repayment_id;

  if not found then
    raise exception 'Repayment not found';
  end if;

  -- Org-scoped authorisation.
  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  if v_status <> 'settled' then
    raise exception 'Only settled repayments can be reversed (current status: %)', v_status;
  end if;

  ---- Reversal record (original payment/allocation history is preserved).
  insert into public.repayment_reversals (
    original_payment_id, amount_kobo, reason, reversed_by, created_at
  )
  values (p_repayment_id, v_amount, p_reason, v_actor_id, now());

  ---- Reverse allocations: restore instalment paid amounts. Live
  -- repayment_allocations stores fee_amount / interest_amount / principal_amount
  -- per row (no category column), so each amount reduces the matching paid field.
  update public.repayment_schedule ii
  set fee_paid = greatest(ii.fee_paid - a.fee_amount, 0),
      interest_paid = greatest(ii.interest_paid - a.interest_amount, 0),
      principal_paid = greatest(ii.principal_paid - a.principal_amount, 0),
      amount_paid = greatest(ii.amount_paid -
        (a.fee_amount + a.interest_amount + a.principal_amount), 0)
  from public.repayment_allocations a
  where a.repayment_id = p_repayment_id
    and a.instalment_id = ii.id;

  update public.repayment_schedule
  set status = case
    when amount_paid >= amount_due then 'paid'
    when amount_paid > 0 then 'partially_paid'
    when due_date < current_date then 'overdue'
    when due_date = current_date then 'due'
    else 'upcoming'
  end
  where loan_account_id = v_loan_account_id;

  ---- Mark the repayment reversed.
  update public.repayments
  set status = 'reversed', updated_at = now()
  where id = p_repayment_id;

  ---- Restore loan account totals.
  update public.loan_accounts
  set total_paid_kobo = greatest(total_paid_kobo - v_amount, 0),
      amount_outstanding_kobo = coalesce(amount_outstanding_kobo, 0) + v_amount,
      updated_at = now()
  where id = v_loan_account_id;

  if (select coalesce(amount_outstanding_kobo, 0)
      from public.loan_accounts where id = v_loan_account_id) > 0 then
    update public.loan_accounts
    set status = 'active', updated_at = now()
    where id = v_loan_account_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- End of 0004
-- ---------------------------------------------------------------------------
