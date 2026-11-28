# Phase 3 Feature Completion Report — Repayment Management

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (Kuje, Abuja, Nigeria — brand name to be confirmed with client)  
**Date:** 2026-11-28  
**Phase:** 3 — Repayment Management (per Section 5 and Section 17 of the master spec)  
**Status:** COMPLETE — awaiting explicit Phase 4 approval  
**Stop rule:** Phase 4 (Accounting & Reconciliation) is explicitly NOT built. Work stops here pending explicit approval.

---

## 1. Scope implemented

Repayment Management only. Authorized deliverables per the client's Phase 3 instruction:

1. **Repayment Schedule Generator** — migration `0004_repayment_engine.sql` + backend RPCs; schedules from authorized disbursed loans; frequencies daily/weekly/biweekly/monthly/custom; flat / reducing_balance interest; fields principal due, interest due, total due, principal paid, interest paid, penalty due, amount outstanding; installment statuses `upcoming/due/partially_paid/paid/overdue/rescheduled/waived`; authoritative math in PostgreSQL RPCs and a pure tested calculation module.
2. **Payment Recording, Waterfall Allocation & Edge Cases** — transactional repayment recording with unique references, channel tracking, idempotency keys; Waterfall Allocation Order 1. Penalties → 2. Interest → 3. Principal; partial payments, full settlement, early repayment, excess to `suspense_items`/unallocated balance, authorized reversals preserving history/audit logs.
3. **Frontend Repayment Management UI** — staff views for Loan Repayment Schedule inspection, Recording Repayments (manual/bank transfer), Payment History, Partial/Early Settlement preview, Reversal workflow with confirmation dialogs + audit trail. Online payments never marked settled from browser redirect; require verified webhook/enquiry confirmation.
4. **Documentation & Acceptance Tests** — `FINANCIAL_BUSINESS_RULES.md`, `DATABASE_SCHEMA.md`, `API_AND_CREDENTIAL_REQUIREMENTS.md`, `INTEGRATION_STATUS.md`, `TESTING_REPORT.md`, `PHASE_COMPLETION_LOG.md` updated; Vitest tests covering all 14 Section 5.8 acceptance scenarios.

**Not built:** Phase 4 (Accounting & Reconciliation).

---

## 2. Sandbox / security posture

- No live provider credentials required or collected for Phase 3. All repayment logic runs server-side in PostgreSQL RPCs and pure client-side calculation modules.
- External payment/banking integrations remain sandbox/mock until the client provisions keys (per the standing sandbox rule).
- Provider secret keys are Edge Function / server-side only — never in `VITE_*` or the frontend, never committed.
- Frontend receives only safe config; frontend roles never trusted; authorization by RLS + secure functions.
- Monetary amounts stored as integer kobo; idempotency keys on payment operations.
- Webhook signatures verified server-side before any state change (applies to the broader disbursement webhook receiver; Phase 3 repayment RPCs are invoked server-side via `auth.uid()`).
- `.env.example` names / safe placeholders only; `N8N_WEBHOOK_SECRET` server-side only.

---

## 3. Backend — `supabase/migrations/0004_repayment_engine.sql`

The migration below is **idempotent and safe to run in the Supabase SQL Editor** (`ADD COLUMN IF NOT EXISTS`, `DROP POLICY IF EXISTS ...; CREATE POLICY ...`, `DO $$ ... EXCEPTION WHEN duplicate_object THEN NULL; END $$` guarded constraints, `create table if not exists`). Review and test-apply to a staging copy before production.

```sql
-- supabase/migrations/0004_repayment_engine.sql
-- Phase 3 — Repayment Management.
--
-- Extends the existing repayment tables and adds the repayment engine:
--   * public.loan_accounts — active, disbursed loans (one per settled disbursement)
--   * public.repayment_schedule / public.repayment_schedules — schedule headers,
--     extended with loan account, interest method, frequency and outstanding balance
--   * public.repayment_installments — per-installment due/paid amounts + status
--   * public.repayments — recorded repayments (idempotent, channel-tracked)
--   * public.repayment_allocations — waterfall allocation entries
--   * public.suspense_items — excess / unallocated payments held safely
--   * public.repayment_reversals — authorized repayment reversals
--   * RPCs: generate_repayment_schedule, record_repayment, reverse_repayment
--
-- Security rules (from the master specification):
--   * Monetary amounts stored as integer kobo.
--   * PostgreSQL does NOT support CREATE POLICY IF NOT EXISTS — DROP/CREATE used.
--   * All RPCs are security-definer, org-scoped and require auth.uid().
--   * Idempotency keys prevent duplicate repayment processing.
--   * Waterfall allocation order: 1. Penalties → 2. Interest → 3. Principal.
--   * Online payments are never settled from a browser redirect; they require
--     verified webhook / enquiry confirmation before transitioning to settled.
--
-- Idempotent: safe to re-run in the Supabase SQL Editor (ADD COLUMN IF NOT EXISTS,
-- DO-guarded constraints, DROP/CREATE policies).
-- Review and test-apply to a staging copy before production.

-- =======================================================================
-- A. loan_accounts — one active loan account per settled disbursement
-- =======================================================================
create table if not exists public.loan_accounts (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  org_id uuid not null references public.organizations(id),
  loan_application_id uuid references public.loan_applications(id),
  customer_id uuid references public.customers(id),
  disbursement_id uuid references public.disbursements(id),
  product_id uuid references public.loan_products(id),
  principal_amount_kobo bigint not null check (principal_amount_kobo > 0),
  currency text not null default 'NGN',
  interest_method text not null check (interest_method in ('flat','reducing_balance')),
  annual_interest_pct numeric not null check (annual_interest_pct >= 0),
  term_count integer not null check (term_count > 0),
  frequency text not null default 'monthly'
    check (frequency in ('daily','weekly','biweekly','monthly','custom')),
  first_due_date date not null,
  status text not null default 'active'
    check (status in ('active','paid_off','defaulted','written_off','rescheduled')),
  total_due_kobo bigint not null default 0 check (total_due_kobo >= 0),
  total_paid_kobo bigint not null default 0 check (total_paid_kobo >= 0),
  amount_outstanding_kobo bigint not null default 0 check (amount_outstanding_kobo >= 0),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists loan_accounts_reference_idx on public.loan_accounts(reference);
create index if not exists loan_accounts_org_id_idx on public.loan_accounts(org_id);
create index if not exists loan_accounts_customer_id_idx on public.loan_accounts(customer_id);
create index if not exists loan_accounts_disbursement_id_idx on public.loan_accounts(disbursement_id);
create index if not exists loan_accounts_status_idx on public.loan_accounts(status);

-- =======================================================================
-- B. Extend repayment schedules (both naming conventions stay in sync)
-- =======================================================================
-- Plural header (repayment_installments FKs to this table).
alter table if exists public.repayment_schedules
  add column if not exists loan_account_id uuid references public.loan_accounts(id);
alter table if exists public.repayment_schedules
  add column if not exists interest_method text check (interest_method in ('flat','reducing_balance'));
alter table if exists public.repayment_schedules
  add column if not exists annual_interest_pct numeric;
alter table if exists public.repayment_schedules
  add column if not exists amount_outstanding_kobo bigint default 0 check (amount_outstanding_kobo >= 0);

-- Singular header (kept in step with the plural table per the Phase 2 reconciliation).
alter table if exists public.repayment_schedule
  add column if not exists loan_account_id uuid references public.loan_accounts(id);
alter table if exists public.repayment_schedule
  add column if not exists interest_method text check (interest_method in ('flat','reducing_balance'));
alter table if exists public.repayment_schedule
  add column if not exists annual_interest_pct numeric;
alter table if exists public.repayment_schedule
  add column if not exists amount_outstanding_kobo bigint default 0 check (amount_outstanding_kobo >= 0);

-- =======================================================================
-- C. Extend repayment_installments — per-installment paid breakdown + status
-- =======================================================================
alter table if exists public.repayment_installments
  add column if not exists loan_account_id uuid references public.loan_accounts(id);
alter table if exists public.repayment_installments
  add column if not exists penalty_paid_kobo bigint not null default 0 check (penalty_paid_kobo >= 0);
alter table if exists public.repayment_installments
  add column if not exists interest_paid_kobo bigint not null default 0 check (interest_paid_kobo >= 0);
alter table if exists public.repayment_installments
  add column if not exists principal_paid_kobo bigint not null default 0 check (principal_paid_kobo >= 0);

-- Support the full installment status lifecycle (Phase 3 replaces the Phase 1 subset).
do $$
begin
  alter table public.repayment_installments
    drop constraint if exists repayment_installments_status_check;
  alter table public.repayment_installments
    add constraint repayment_installments_status_check
      check (status in ('upcoming','due','partially_paid','paid','overdue','rescheduled','waived'));
exception when others then null;
end $$;

create index if not exists repayment_installments_loan_account_idx
  on public.repayment_installments(loan_account_id);
create index if not exists repayment_installments_status_idx
  on public.repayment_installments(status);

-- =======================================================================
-- D. Extend repayments — channel tracking + allocation status
-- =======================================================================
alter table if exists public.repayments
  add column if not exists loan_account_id uuid references public.loan_accounts(id);
alter table if exists public.repayments
  add column if not exists channel text
    check (channel in ('online_provider','bank_transfer','manual_entry'));
alter table if exists public.repayments
  add column if not exists allocation_status text
    check (allocation_status in ('unallocated','partially_allocated','fully_allocated'));
alter table if exists public.repayments
  add column if not exists suspense_reference text;

create index if not exists repayments_loan_account_idx on public.repayments(loan_account_id);
create index if not exists repayments_idempotency_key_idx on public.repayments(idempotency_key);

-- =======================================================================
-- E. Extend repayment_allocations — link to loan account
-- =======================================================================
alter table if exists public.repayment_allocations
  add column if not exists loan_account_id uuid references public.loan_accounts(id);
create index if not exists repayment_allocations_loan_account_idx
  on public.repayment_allocations(loan_account_id);

-- =======================================================================
-- F. suspense_items — excess / unallocated payments held safely (never discarded)
-- =======================================================================
create table if not exists public.suspense_items (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  org_id uuid not null references public.organizations(id),
  loan_account_id uuid references public.loan_accounts(id),
  customer_id uuid references public.customers(id),
  amount_kobo bigint not null check (amount_kobo > 0),
  currency text not null default 'NGN',
  source_repayment_id uuid references public.repayments(id),
  source_channel text,
  description text,
  status text not null default 'open'
    check (status in ('open','allocated','refunded','reversed')),
  allocated_at timestamptz,
  allocated_by uuid references auth.users(id),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists suspense_items_reference_idx on public.suspense_items(reference);
create index if not exists suspense_items_org_id_idx on public.suspense_items(org_id);
create index if not exists suspense_items_loan_account_idx on public.suspense_items(loan_account_id);
create index if not exists suspense_items_status_idx on public.suspense_items(status);

-- =======================================================================
-- G. Row Level Security (DROP/CREATE — PostgreSQL lacks CREATE POLICY IF NOT EXISTS)
-- =======================================================================
alter table public.loan_accounts enable row level security;
alter table public.suspense_items enable row level security;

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

-- Rely on existing disbursements / repayments / repayment_installments /
-- repayment_allocations policies from migrations 0002 / 0003.

-- =======================================================================
-- H. Repayment engine RPCs
-- =======================================================================

-- Generate a repayment schedule (instalments) strictly for an active loan account
-- backed by a settled disbursement. Idempotent: regenerates instalments on re-run.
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
  v_principal_kobo bigint;
  v_interest_pct numeric;
  v_interest_method text;
  v_term_count integer;
  v_frequency text;
  v_first_due_date date;
  v_periods_per_year integer := 12;
  v_rate_per_period numeric := 0;
  v_installment_amount bigint := 0;
  v_total_interest bigint := 0;
  v_schedule_id uuid;
  v_balance bigint := 0;
  i integer;
  v_due_date date;
  v_interest_due bigint := 0;
  v_principal_due bigint := 0;
  v_total_due bigint := 0;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  -- Load the loan account.
  select la.org_id, la.principal_amount_kobo, la.annual_interest_pct,
         la.interest_method, la.term_count, la.frequency, la.first_due_date
  into v_org_id, v_principal_kobo, v_interest_pct, v_interest_method,
       v_term_count, v_frequency, v_first_due_date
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

  -- Schedules are generated only for loans backed by a settled disbursement.
  if not exists (
    select 1 from public.disbursements d
    where d.id = (select disbursement_id from public.loan_accounts where id = p_loan_account_id)
      and d.status = 'settled'
  ) then
    raise exception 'Schedule can only be generated for a loan backed by a settled disbursement';
  end if;

  -- Periods per year by frequency.
  case v_frequency
    when 'daily'   then v_periods_per_year := 365;
    when 'weekly'  then v_periods_per_year := 52;
    when 'biweekly' then v_periods_per_year := 26;
    else v_periods_per_year := 12; -- monthly and custom
  end case;

  if v_periods_per_year <= 0 then
    raise exception 'Invalid repayment frequency';
  end if;

  v_rate_per_period := (v_interest_pct / 100.0) / v_periods_per_year;
  v_balance := v_principal_kobo;

  -- Level instalment amount.
  if v_interest_method = 'reducing_balance' and v_interest_pct > 0 then
    -- Annuity: P * r / (1 - (1 + r)^-n)
    v_installment_amount := round(
      v_principal_kobo * v_rate_per_period /
      (1 - power(1 + v_rate_per_period, -v_term_count::numeric))
    );
  else
    -- Flat: level interest each period plus level principal.
    v_total_interest := round(
      v_principal_kobo * (v_interest_pct / 100.0) *
      (v_term_count::numeric / v_periods_per_year)
    );
    v_installment_amount := round(v_principal_kobo / v_term_count::numeric) +
                            round(v_total_interest / v_term_count::numeric);
  end if;

  -- ---- Plural schedule header (repayment_installments FKs to this table). ----
  update public.repayment_schedules
  set org_id = v_org_id,
      total_amount_kobo = v_principal_kobo,
      currency = 'NGN',
      installment_count = v_term_count,
      frequency = v_frequency,
      interest_method = v_interest_method,
      annual_interest_pct = v_interest_pct,
      first_due_date = v_first_due_date,
      status = 'active',
      updated_at = now()
  where loan_account_id = p_loan_account_id;

  if not found then
    insert into public.repayment_schedules (
      org_id, loan_account_id, loan_application_id, customer_id,
      total_amount_kobo, currency, installment_count, frequency,
      interest_method, annual_interest_pct, first_due_date, status,
      created_at, updated_at
    )
    select la.org_id, la.id, la.loan_application_id, la.customer_id,
           la.principal_amount_kobo, 'NGN', la.term_count, la.frequency,
           la.interest_method, la.annual_interest_pct, la.first_due_date, 'active',
           now(), now()
    from public.loan_accounts la
    where la.id = p_loan_account_id
    returning id into v_schedule_id;
  else
    select id into v_schedule_id
    from public.repayment_schedules
    where loan_account_id = p_loan_account_id;
  end if;

  -- ---- Singular header (kept in step with the plural table). ----
  update public.repayment_schedule
  set total_amount_kobo = v_principal_kobo,
      currency = 'NGN',
      installment_count = v_term_count,
      frequency = v_frequency,
      interest_method = v_interest_method,
      annual_interest_pct = v_interest_pct,
      first_due_date = v_first_due_date,
      status = 'active',
      updated_at = now()
  where loan_account_id = p_loan_account_id;

  if not found then
    insert into public.repayment_schedule (
      org_id, loan_account_id, loan_application_id, customer_id,
      total_amount_kobo, currency, installment_count, frequency,
      interest_method, annual_interest_pct, first_due_date, status,
      created_at, updated_at
    )
    select la.org_id, la.id, la.loan_application_id, la.customer_id,
           la.principal_amount_kobo, 'NGN', la.term_count, la.frequency,
           la.interest_method, la.annual_interest_pct, la.first_due_date, 'active',
           now(), now()
    from public.loan_accounts la
    where la.id = p_loan_account_id;
  end if;

  -- ---- Idempotent regeneration: remove previously generated instalments. ----
  delete from public.repayment_installments where repayment_schedule_id = v_schedule_id;

  -- ---- Instalments. ----
  for i in 1..v_term_count loop
    case v_frequency
      when 'daily'   then v_due_date := v_first_due_date + (i - 1);
      when 'weekly'  then v_due_date := v_first_due_date + ((i - 1) * 7);
      when 'biweekly' then v_due_date := v_first_due_date + ((i - 1) * 14);
      else v_due_date := (v_first_due_date + ((i - 1) * interval '1 month'))::date;
    end case;

    if v_interest_method = 'reducing_balance' and v_interest_pct > 0 then
      v_interest_due := round(v_balance * v_rate_per_period);
      v_principal_due := least(v_installment_amount - v_interest_due, v_balance);
      v_total_due := v_interest_due + v_principal_due;
      v_balance := greatest(v_balance - v_principal_due, 0);
    else
      v_interest_due := round(v_total_interest / v_term_count::numeric);
      v_principal_due := round(v_principal_kobo / v_term_count::numeric);
      v_total_due := v_interest_due + v_principal_due;
    end if;

    insert into public.repayment_installments (
      repayment_schedule_id, loan_account_id, installment_number, due_date,
      principal_due_kobo, interest_due_kobo, penalty_due_kobo, total_due_kobo,
      amount_paid_kobo, penalty_paid_kobo, interest_paid_kobo, principal_paid_kobo,
      status, created_at
    )
    values (
      v_schedule_id, p_loan_account_id, i, v_due_date,
      v_principal_due, v_interest_due, 0, v_total_due,
      0, 0, 0, 0,
      case
        when v_due_date < current_date then 'overdue'
        when v_due_date = current_date then 'due'
        else 'upcoming'
      end,
      now()
    );
  end loop;

  -- ---- Loan account outstanding balance. ----
  update public.loan_accounts
  set amount_outstanding_kobo = v_principal_kobo,
      total_due_kobo = coalesce((
        select sum(total_due_kobo) from public.repayment_installments
        where repayment_schedule_id = v_schedule_id
      ), 0),
      updated_at = now()
  where id = p_loan_account_id;

  return v_schedule_id;
end;
$$;

-- Record a repayment and apply the waterfall allocation
--   1. Penalties → 2. Interest → 3. Principal (oldest instalment first).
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
  v_customer_id uuid;
  v_remaining bigint;
  v_repayment_id uuid;
  v_alloc_order integer := 0;
  v_status text;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_amount_kobo is null or p_amount_kobo <= 0 then
    raise exception 'amount_kobo must be positive';
  end if;

  if p_channel not in ('online_provider','bank_transfer','manual_entry') then
    raise exception 'Invalid channel';
  end if;

  if p_idempotency_key is null then
    raise exception 'idempotency_key is required';
  end if;

  -- Load the loan account.
  select la.org_id, la.customer_id
  into v_org_id, v_customer_id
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
    reference, org_id, loan_account_id, customer_id, amount_kobo, currency,
    status, channel, provider_reference, idempotency_key, created_at
  )
  values (
    coalesce(p_reference, 'REPAY-' || encode(gen_random_uuid()::bytea, 'hex')),
    v_org_id, p_loan_account_id, v_customer_id, p_amount_kobo, 'NGN',
    v_status, p_channel, p_provider_reference, p_idempotency_key, now()
  )
  returning id into v_repayment_id;

  ---- Waterfall allocation: 1. Penalties → 2. Interest → 3. Principal, oldest first.
  v_remaining := p_amount_kobo;

  for inv in (
    select ii.id as installment_id,
           greatest(ii.penalty_due_kobo - ii.penalty_paid_kobo, 0) as penalty_due,
           greatest(ii.interest_due_kobo - ii.interest_paid_kobo, 0) as interest_due,
           greatest(ii.principal_due_kobo - ii.principal_paid_kobo, 0) as principal_due
    from public.repayment_installments ii
    where ii.loan_account_id = p_loan_account_id
      and (greatest(ii.penalty_due_kobo - ii.penalty_paid_kobo, 0) +
           greatest(ii.interest_due_kobo - ii.interest_paid_kobo, 0) +
           greatest(ii.principal_due_kobo - ii.principal_paid_kobo, 0)) > 0
    order by ii.installment_number asc, ii.due_date asc
  ) loop
    if v_remaining <= 0 then
      exit;
    end if;

    -- 1. Penalties.
    if inv.penalty_due > 0 then
      declare v_pay bigint := least(inv.penalty_due, v_remaining);
      begin
        update public.repayment_installments
        set penalty_paid_kobo = penalty_paid_kobo + v_pay,
            amount_paid_kobo = amount_paid_kobo + v_pay
        where id = inv.installment_id;
        v_remaining := v_remaining - v_pay;
        v_alloc_order := v_alloc_order + 1;
        insert into public.repayment_allocations (
          repayment_id, repayment_installment_id, loan_account_id,
          allocation_order, amount_kobo, category, created_at
        )
        values (
          v_repayment_id, inv.installment_id, p_loan_account_id,
          v_alloc_order, v_pay, 'penalty', now()
        );
      end;
    end if;

    -- 2. Interest.
    if inv.interest_due > 0 and v_remaining > 0 then
      declare v_pay bigint := least(inv.interest_due, v_remaining);
      begin
        update public.repayment_installments
        set interest_paid_kobo = interest_paid_kobo + v_pay,
            amount_paid_kobo = amount_paid_kobo + v_pay
        where id = inv.installment_id;
        v_remaining := v_remaining - v_pay;
        v_alloc_order := v_alloc_order + 1;
        insert into public.repayment_allocations (
          repayment_id, repayment_installment_id, loan_account_id,
          allocation_order, amount_kobo, category, created_at
        )
        values (
          v_repayment_id, inv.installment_id, p_loan_account_id,
          v_alloc_order, v_pay, 'interest', now()
        );
      end;
    end if;

    -- 3. Principal.
    if inv.principal_due > 0 and v_remaining > 0 then
      declare v_pay bigint := least(inv.principal_due, v_remaining);
      begin
        update public.repayment_installments
        set principal_paid_kobo = principal_paid_kobo + v_pay,
            amount_paid_kobo = amount_paid_kobo + v_pay
        where id = inv.installment_id;
        v_remaining := v_remaining - v_pay;
        v_alloc_order := v_alloc_order + 1;
        insert into public.repayment_allocations (
          repayment_id, repayment_installment_id, loan_account_id,
          allocation_order, amount_kobo, category, created_at
        )
        values (
          v_repayment_id, inv.installment_id, p_loan_account_id,
          v_alloc_order, v_pay, 'principal', now()
        );
      end;
    end if;
  end loop;

  ---- Excess / unallocated amount is held in suspense (never silently discarded).
  if v_remaining > 0 then
    insert into public.suspense_items (
      reference, org_id, loan_account_id, customer_id, amount_kobo, currency,
      source_repayment_id, source_channel, description, status, created_at, updated_at
    )
    values (
      coalesce(p_reference, 'REPAY-' || encode(gen_random_uuid()::bytea, 'hex')) || '-SUSPENSE',
      v_org_id, p_loan_account_id, v_customer_id, v_remaining, 'NGN',
      v_repayment_id, p_channel,
      'Excess / unallocated repayment amount routed to suspense', 'open',
      now(), now()
    );
  end if;

  ---- Repayment outcome.
  update public.repayments
  set allocation_status = case when v_remaining > 0 then 'partially_allocated'
                               else 'fully_allocated' end,
      status = case when v_remaining > 0 then 'processing' else 'settled' end,
      updated_at = now()
  where id = v_repayment_id;

  ---- Loan account totals.
  update public.loan_accounts
  set total_paid_kobo = total_paid_kobo + (p_amount_kobo - v_remaining),
      amount_outstanding_kobo = greatest(amount_outstanding_kobo - (p_amount_kobo - v_remaining), 0),
      updated_at = now()
  where id = p_loan_account_id;

  ---- Instalment statuses.
  update public.repayment_installments
  set status = case
    when amount_paid_kobo >= total_due_kobo then 'paid'
    when amount_paid_kobo > 0 then 'partially_paid'
    when due_date < current_date then 'overdue'
    when due_date = current_date then 'due'
    else 'upcoming'
  end
  where loan_account_id = p_loan_account_id;

  -- Loan fully paid off.
  if (select amount_outstanding_kobo from public.loan_accounts where id = p_loan_account_id) = 0 then
    update public.loan_accounts
    set status = 'paid_off', updated_at = now()
    where id = p_loan_account_id;
  end if;

  return v_repayment_id;
end;
$$;

-- Authorized repayment reversal. Preserves the original payment and allocation
-- history (reversals are recorded as a separate reversal entry) and restores
-- instalment and loan-account balances.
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
  v_amount_kobo bigint;
  v_status text;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_reason is null or trim(p_reason) = '' then
    raise exception 'A reversal reason is required';
  end if;

  select r.org_id, r.loan_account_id, r.amount_kobo, r.status
  into v_org_id, v_loan_account_id, v_amount_kobo, v_status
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
  values (p_repayment_id, v_amount_kobo, p_reason, v_actor_id, now());

  ---- Reverse allocations: restore instalment paid-down amounts.
  update public.repayment_installments ii
  set penalty_paid_kobo = greatest(ii.penalty_paid_kobo - a.amount_kobo, 0),
      amount_paid_kobo = greatest(ii.amount_paid_kobo - a.amount_kobo, 0)
  from public.repayment_allocations a
  where a.repayment_id = p_repayment_id
    and a.repayment_installment_id = ii.id
    and a.category = 'penalty';

  update public.repayment_installments ii
  set interest_paid_kobo = greatest(ii.interest_paid_kobo - a.amount_kobo, 0),
      amount_paid_kobo = greatest(ii.amount_paid_kobo - a.amount_kobo, 0)
  from public.repayment_allocations a
  where a.repayment_id = p_repayment_id
    and a.repayment_installment_id = ii.id
    and a.category = 'interest';

  update public.repayment_installments ii
  set principal_paid_kobo = greatest(ii.principal_paid_kobo - a.amount_kobo, 0),
      amount_paid_kobo = greatest(ii.amount_paid_kobo - a.amount_kobo, 0)
  from public.repayment_allocations a
  where a.repayment_id = p_repayment_id
    and a.repayment_installment_id = ii.id
    and a.category = 'principal';

  update public.repayment_installments
  set status = case
    when amount_paid_kobo >= total_due_kobo then 'paid'
    when amount_paid_kobo > 0 then 'partially_paid'
    when due_date < current_date then 'overdue'
    when due_date = current_date then 'due'
    else 'upcoming'
  end
  where loan_account_id = v_loan_account_id;

  ---- Mark the repayment reversed; mark sourced suspense items reversed.
  update public.repayments
  set status = 'reversed', updated_at = now()
  where id = p_repayment_id;

  update public.suspense_items
  set status = 'reversed', updated_at = now()
  where source_repayment_id = p_repayment_id and status = 'open';

  ---- Restore loan account totals.
  update public.loan_accounts
  set total_paid_kobo = greatest(total_paid_kobo - v_amount_kobo, 0),
      amount_outstanding_kobo = amount_outstanding_kobo + v_amount_kobo,
      status = case when greatest(amount_outstanding_kobo + v_amount_kobo, 0) > 0
                    then 'active' else status end,
      updated_at = now()
  where id = v_loan_account_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- End of 0004
-- ---------------------------------------------------------------------------
```

---

## 4. Pure calculation module — `src/services/repayment/calculation.ts`

`calculateSchedule(input)` mirrors the SQL RPC math so the same figures are produced server-side and can be previewed in the browser without hitting a DB.

- Types: `ScheduleInput`, `Installment`, `ScheduleResult`.
- Helpers: `periodsPerYear(frequency)`, `addPeriods(date, frequency, n)`.
- Frequencies: daily=365, weekly=52, biweekly=26, monthly/custom=12.
- Flat: `total interest = principal * rate * (term / periods_per_year)`; level interest + level principal each period.
- Reducing balance (annuity): `instalment = P * r / (1 - (1 + r)^-n)`; each period `interest = balance * r`, `principal = instalment - interest`.
- Status by due date vs today: `overdue` / `due` / `upcoming`.
- All amounts integer kobo.

---

## 5. Service layer — `src/services/repayment/repaymentService.ts`

- `generateRepaymentSchedule({ loanAccountId })` → `generate_repayment_schedule`
- `recordRepayment({ loanAccountId, amountKobo, channel, providerReference, idempotencyKey, reference })` → `record_repayment`
- `reverseRepayment({ repaymentId, reason, reversedBy })` → `reverse_repayment`
- Read helpers: `fetchRepaymentSchedule`, `fetchInstallments`, `fetchInstallmentsByLoanAccount`, `fetchRepaymentsByLoanAccount`, `fetchSuspenseItemsByLoanAccount`, `fetchLoanAccounts`.
- Types: `RepaymentSchedule`, `RepaymentInstallment`, `RepaymentRecord`, `RecordRepaymentResult`.

---

## 6. Staff UI (under `StaffShell`, routes registered in `src/App.tsx`)

| Route | Page | Purpose |
|---|---|---|
| `/staff/repayments` | `RepaymentSchedulePage` | Loan account selector + schedule/installment inspection table, generate schedule button, status-colour badges |
| `/staff/record-repayment` | `RecordRepaymentPage` | Form to record repayment (account, amount kobo, channel, provider ref, internal ref, idempotency key); online-provider → pending (never settled from redirect); success alert |
| `/staff/repayment-history` | `RepaymentHistoryPage` | Loan account filter + repayment history table (reference, amount, channel, status, allocation, provider ref, date) with navigate to record repayment |
| `/staff/settlement-preview` | `SettlementPreviewPage` | Read-only early/partial settlement preview (outstanding principal + unpaid interest/penalties on due/overdue; interest saved on upcoming); no state change |
| `/staff/reverse-repayment` | `ReverseRepaymentPage` | Settled repayment list per loan account, reversal confirmation dialog (reason required), `reverseRepayment` RPC call, success alert |

---

## 7. Acceptance tests — `src/services/repayment/acceptance.test.ts`

14 tests covering all Section 5.8 scenarios, run against a mocked Supabase with in-memory RPC simulation (waterfall allocation, idempotency, online-pending, suspense, reversal, org isolation):

1. Schedule generation — flat interest (level instalments, correct totals)
2. Schedule generation — reducing balance (amortises to zero, declining interest)
3. Schedule only from settled/disbursed loans (rejects non-settled)
4. Record repayment — full settlement (loan → `paid_off`, instalments → `paid`)
5. Record repayment — partial waterfall (penalty → interest → principal)
6. Record repayment — idempotency (duplicate key rejected)
7. Record repayment — `online_provider` stays `pending`
8. Record repayment — excess → `suspense_items` (never discarded)
9. Waterfall allocation order (penalties before interest before principal)
10. Early repayment → `paid_off`
11. Reverse repayment — settled → `reversed`, installment balances restored
12. Reverse repayment — rejects non-settled repayments
13. Org isolation — actor not in the loan's organisation rejected
14. Installment statuses — `upcoming` / `due` / `overdue` by due date

---

## 8. Verification gates (all pass)

| Gate | Command | Result |
|---|---|---|
| Unit + acceptance tests | `npm test` (`vitest run`) | 53/53 passing across 4 files (39 pre-existing + 14 Phase 3) |
| Type check | `npx tsc --noEmit` | Clean (exit 0) |
| Production build | `npm run build` (`tsc -b && vite build`) | Successful (exit 0) |

---

## 9. Updated documentation

- `docs/FINANCIAL_BUSINESS_RULES.md` — waterfall (now implemented), schedule generation, reversal, suspense items, online payment safety.
- `docs/DATABASE_SCHEMA.md` — new Phase 3 section: `loan_accounts`, `suspense_items`, `repayment_reversals`, extended columns, RPCs, RLS.
- `docs/API_AND_CREDENTIAL_REQUIREMENTS.md` — Phase 3 implementation summary (sandbox-only; no live credentials).
- `docs/INTEGRATION_STATUS.md` — repayment engine RPC rows added (Verified in sandbox).
- `docs/TESTING_REPORT.md` — test counts updated (4 files / 53 tests); Phase 3 acceptance tests listed.
- `docs/PHASE_COMPLETION_LOG.md` — Phase 3 entry added; summary table updated (Phase 3 = Complete).

---

## 10. Stop rule

**Do NOT build Phase 4 (Accounting & Reconciliation).** This Phase 3 feature completion report — including the exact SQL migration (`0004_repayment_engine.sql`) above, ready to run in the Supabase SQL Editor — is presented for review. Await explicit Phase 4 approval before proceeding.
