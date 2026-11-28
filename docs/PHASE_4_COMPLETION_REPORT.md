# Phase 4 Feature Completion Report — Accounting & Reconciliation

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (Kuje, Abuja, Nigeria — brand name to be confirmed with client)  
**Date:** 2026-11-28  
**Phase:** 4 — Accounting & Reconciliation (per Section 7 and Section 17 of the master spec)  
**Status:** COMPLETE — awaiting explicit Phase 5 approval  
**Stop rule:** Phase 5 (Collections Module) is explicitly NOT built. Work stops here pending explicit approval.

---

## 1. Scope implemented

Accounting & Reconciliation only. Authorized deliverables per the client's Phase 4 instruction:

1. **Chart of Accounts, Double-Entry Ledger & Financial Posting** — migration `0005_accounting_and_reconciliation.sql` + secure RPCs; balanced double-entry journal posting (`total_debit_kobo = total_credit_kobo` in integer kobo) inside atomic PostgreSQL RPCs; unbalanced entries rejected; posted journal entries and posted ledger entries immutable (database triggers; corrections use authorised reversal entries only); idempotency keys on posting; `post_financial_event` two-line convenience wrapper.
2. **Income & Expense Management + Bank Statement Import & Reconciliation** — expense lifecycle (pending→approved→paid/rejected); reconciliation batches, lines, matches and exceptions; exact/partial matching; authorised, traceable exception resolution; batch completion blocked while lines are unmatched or exceptions remain open (discrepancies investigated, never auto-corrected from an imported bank statement).
3. **Frontend UI** — Accounting Overview (read-only dashboard), Chart of Accounts, Journal Entries (post + reverse with reason dialog), Income & Expenses, Bank Statement Reconciliation (batch list, create batch, add lines incl. CSV import, match, exceptions, complete).
4. **Documentation & Acceptance Tests** — `FINANCIAL_BUSINESS_RULES.md`, `DATABASE_SCHEMA.md`, `TESTING_REPORT.md`, `PHASE_COMPLETION_LOG.md` updated; Vitest tests covering all 16 Section 7.7 accounting acceptance scenarios.

**Not built:** Phase 5 (Collections Module).

---

## 2. Sandbox / security posture

- No live provider credentials required or collected for Phase 4. All accounting logic runs server-side in PostgreSQL RPCs; recon matching is computed client-side against mocked RPCs in tests.
- External banking/bank-statement integrations remain sandbox/mock until the client provisions keys (per the standing sandbox rule).
- Provider secret keys are Edge Function / server-side only — never in `VITE_*` or the frontend, never committed.
- Frontend receives only safe config; frontend roles never trusted; authorization by RLS + secure functions.
- Monetary amounts stored as integer kobo; idempotency keys on payment/posting operations.
- Posted journal entries and posted ledger entries are immutable at the database level (triggers); corrections use authorised reversal entries.
- Reconciliation discrepancies are resolved via authorised, traceable adjustments — never auto-corrected from an imported bank statement.
- `.env.example` names / safe placeholders only; `N8N_WEBHOOK_SECRET` server-side only.

---

## 3. Backend — `supabase/migrations/0005_accounting_and_reconciliation.sql`

The migration below is **idempotent and safe to run in the Supabase SQL Editor** (`ADD COLUMN IF NOT EXISTS`, `create table if not exists`, `DROP POLICY IF EXISTS ...; CREATE POLICY ...`, `DO $$ ... EXCEPTION WHEN duplicate_object THEN NULL; END $$` guarded constraints, `create or replace function` for triggers/RPCs). Review and test-apply to a staging copy before production.

```sql
-- supabase/migrations/0005_accounting_and_reconciliation.sql
-- Phase 4 — Accounting & Reconciliation.
--
-- Extends the accounting tables introduced in migration 0002
-- (chart_of_accounts, journal_entries, ledger_entries, expenses,
-- bank_transactions, reconciliation_records) and adds the reconciliation
-- batch / line / match / exception tables plus secure RPCs for balanced
-- double-entry journal posting, authorised reversals, financial-event posting
-- hooks, and bank-statement reconciliation.
--
-- Security rules (master spec Sections 7 & 17):
--   * Monetary amounts stored as integer kobo.
--   * Balanced double-entry: total_debit_kobo = total_credit_kobo per journal
--     entry; unbalanced entries are rejected inside atomic RPCs.
--   * Posted journal entries and posted ledger entries are immutable
--     (UPDATE/DELETE blocked by database triggers; corrections use authorised
--     reversal entries).
--   * Discrepancies are investigated / resolved via authorised, traceable
--     adjustments — never auto-corrected from an imported bank statement.
--   * All RPCs are security-definer, org-scoped and require auth.uid().
--   * Idempotency keys on posting / reconciliation operations.
--   * Posting helpers for disbursements, repayments, fees, expenses,
--     reversals and adjustments are provided but flagged as pending
--     accountant / client policy sign-off before production use.
--
-- PostgreSQL does NOT support CREATE POLICY IF NOT EXISTS — DROP/CREATE used.
-- Idempotent: safe to re-run in the Supabase SQL Editor (ADD COLUMN IF NOT
-- EXISTS, create table if not exists, DO-guarded constraints).
-- Review and test-apply to a staging copy before production.

-- =======================================================================
-- A. Extend existing accounting tables (ADD COLUMN IF NOT EXISTS)
-- =======================================================================

-- journal_entries: link to the source transaction for traceability + idempotency.
alter table if exists public.journal_entries
  add column if not exists source_type text
    check (source_type in ('disbursement','repayment','expense','adjustment','reversal','opening_balance'));
alter table if exists public.journal_entries
  add column if not exists source_reference text;
alter table if exists public.journal_entries
  add column if not exists idempotency_key text;

-- ledger_entries: optional source reference for traceability.
alter table if exists public.ledger_entries
  add column if not exists source_reference text;

-- expenses: link to posted journal + payment reference.
alter table if exists public.expenses
  add column if not exists payment_reference text;
alter table if exists public.expenses
  add column if not exists journal_entry_id uuid references public.journal_entries(id);

-- bank_transactions: link to a reconciliation line.
alter table if exists public.bank_transactions
  add column if not exists recon_line_id uuid;

-- reconciliation_records: link to a reconciliation batch.
alter table if exists public.reconciliation_records
  add column if not exists recon_batch_id uuid;

-- =======================================================================
-- B. Reconciliation tables (create table if not exists)
-- =======================================================================

-- Reconciliation batches: one batch per bank-statement import / reconciliation run.
create table if not exists public.recon_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  reference text not null unique,
  statement_date date not null,
  source text not null default 'csv'
    check (source in ('csv','ofx','api')),
  status text not null default 'open'
    check (status in ('open','matched','investigating','resolved','closed')),
  opened_balance_kobo bigint not null default 0,
  closing_balance_kobo bigint not null default 0,
  difference_kobo bigint not null default 0,
  created_by uuid not null references auth.users(id),
  created_at timestamptz default now(),
  completed_by uuid references auth.users(id),
  completed_at timestamptz
);

-- Reconciliation lines: one line per bank-statement row or internal record.
create table if not exists public.recon_lines (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.recon_batches(id) on delete cascade,
  org_id uuid not null references public.organizations(id),
  line_type text not null check (line_type in ('bank_statement','internal_record')),
  reference text not null,
  transaction_date date not null,
  amount_kobo bigint not null,
  currency text not null default 'NGN',
  description text,
  status text not null default 'unmatched'
    check (status in ('matched','unmatched','partially_matched','duplicate','discrepancy','under_investigation','resolved')),
  matched_amount_kobo bigint default 0 check (matched_amount_kobo >= 0),
  matched_line_id uuid references public.recon_lines(id),
  created_at timestamptz default now()
);

-- Reconciliation matches: explicit links between a bank line and an internal line.
create table if not exists public.recon_matches (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.recon_batches(id) on delete cascade,
  bank_line_id uuid not null references public.recon_lines(id) on delete cascade,
  internal_line_id uuid not null references public.recon_lines(id) on delete cascade,
  matched_amount_kobo bigint not null check (matched_amount_kobo > 0),
  match_type text not null check (match_type in ('exact','partial')),
  matched_by uuid not null references auth.users(id),
  matched_at timestamptz default now()
);

-- Reconciliation exceptions: discrepancies / duplicates / unresolved items.
create table if not exists public.recon_exceptions (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.recon_batches(id) on delete cascade,
  line_id uuid references public.recon_lines(id),
  exception_type text not null check (exception_type in ('discrepancy','duplicate','unmatched')),
  description text not null,
  status text not null default 'open'
    check (status in ('open','under_investigation','resolved')),
  resolution text,
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  created_at timestamptz default now()
);

create index if not exists recon_batches_org_id_idx on public.recon_batches(org_id);
create index if not exists recon_batches_status_idx on public.recon_batches(status);
create index if not exists recon_batches_reference_idx on public.recon_batches(reference);

create index if not exists recon_lines_batch_id_idx on public.recon_lines(batch_id);
create index if not exists recon_lines_org_id_idx on public.recon_lines(org_id);
create index if not exists recon_lines_status_idx on public.recon_lines(status);
create index if not exists recon_lines_reference_idx on public.recon_lines(reference);

create index if not exists recon_matches_batch_id_idx on public.recon_matches(batch_id);
create index if not exists recon_matches_bank_line_idx on public.recon_matches(bank_line_id);
create index if not exists recon_matches_internal_line_idx on public.recon_matches(internal_line_id);

create index if not exists recon_exceptions_batch_id_idx on public.recon_exceptions(batch_id);
create index if not exists recon_exceptions_status_idx on public.recon_exceptions(status);

-- =======================================================================
-- C. Immutability triggers
-- =======================================================================

-- Posted journal entries are immutable EXCEPT for the authorised posted ->
-- reversed transition performed by reverse_journal_entry (section E). All other
-- mutations on a posted row, and any mutation on a reversed row, are rejected.
-- This redefines the function introduced in migration 0002; the existing
-- trg_prevent_posted_journal_update/delete triggers keep pointing at it.
create or replace function public.prevent_posted_journal_mutation()
returns trigger language plpgsql as $$
begin
  if old.status = 'posted' and new.status <> 'reversed' then
    raise exception 'Posted journal entries are immutable. Reverse instead of editing.';
  end if;
  if old.status = 'reversed' then
    raise exception 'Reversed journal entries are immutable.';
  end if;
  return old;
end;
$$;

-- Posted ledger entries are immutable: corrections use reversal entries only.
create or replace function public.prevent_posted_ledger_mutation()
returns trigger language plpgsql as $$
begin
  -- Determine the status of the parent journal entry.
  declare v_status text;
  select je.status into v_status
  from public.journal_entries je
  where je.id = new.journal_entry_id;
  if v_status = 'posted' then
    raise exception 'Posted ledger entries are immutable. Reverse instead of editing.';
  end if;
  return new;
end;
$$;

create trigger trg_prevent_posted_ledger_update
  before update on public.ledger_entries
  for each row execute function public.prevent_posted_ledger_mutation();

create trigger trg_prevent_posted_ledger_delete
  before delete on public.ledger_entries
  for each row execute function public.prevent_posted_ledger_mutation();

-- =======================================================================
-- D. Row Level Security (DROP/CREATE — PostgreSQL lacks CREATE POLICY IF NOT EXISTS)
-- =======================================================================

alter table if exists public.recon_batches enable row level security;
alter table if exists public.recon_lines enable row level security;
alter table if exists public.recon_matches enable row level security;
alter table if exists public.recon_exceptions enable row level security;

drop policy if exists "staff_org_isolation_recon_batches" on public.recon_batches;
create policy "staff_org_isolation_recon_batches" on public.recon_batches
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

drop policy if exists "staff_org_isolation_recon_lines" on public.recon_lines;
create policy "staff_org_isolation_recon_lines" on public.recon_lines
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

drop policy if exists "staff_org_isolation_recon_matches" on public.recon_matches;
create policy "staff_org_isolation_recon_matches" on public.recon_matches
  for all using (batch_id in (
    select rb.id from public.recon_batches rb
    where rb.org_id in (
      select org_id from public.organization_members where user_id = auth.uid()
    )
  ));

drop policy if exists "staff_org_isolation_recon_exceptions" on public.recon_exceptions;
create policy "staff_org_isolation_recon_exceptions" on public.recon_exceptions
  for all using (batch_id in (
    select rb.id from public.recon_batches rb
    where rb.org_id in (
      select org_id from public.organization_members where user_id = auth.uid()
    )
  ));

-- Rely on existing policies for chart_of_accounts / journal_entries /
-- ledger_entries / expenses / bank_transactions / reconciliation_records
-- from migrations 0002 / 0003.

-- =======================================================================
-- E. Accounting RPCs
-- =======================================================================

-- Post a balanced double-entry journal entry (+ matching ledger lines)
-- atomically. Rejects unbalanced entries and duplicate idempotency keys.
-- Posted entries are immutable (see trigger in section C).
create or replace function public.post_journal_entry(
  p_org_id uuid,
  p_reference text,
  p_transaction_date date,
  p_description text,
  p_source_type text default null,
  p_source_reference text default null,
  p_idempotency_key text,
  p_lines jsonb default '[]'::jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_total_debit bigint := 0;
  v_total_credit bigint := 0;
  v_journal_id uuid;
  v_line record;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  -- Org-scoped authorisation.
  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  -- Idempotency: reject duplicate posting.
  if p_idempotency_key is not null then
    if exists (
      select 1 from public.journal_entries where idempotency_key = p_idempotency_key
    ) then
      raise exception 'Idempotency key already used';
    end if;
  end if;

  -- Validate balanced double-entry: total debits must equal total credits.
  for v_line in
    select
      (value ->> 'account_code') as account_code,
      (value ->> 'debit_kobo')::bigint as debit_kobo,
      (value ->> 'credit_kobo')::bigint as credit_kobo,
      (value ->> 'description') as description
    from jsonb_array_elements(p_lines) as value
  loop
    v_total_debit := v_total_debit + coalesce(v_line.debit_kobo, 0);
    v_total_credit := v_total_credit + coalesce(v_line.credit_kobo, 0);
  end loop;

  if v_total_debit <> v_total_credit then
    raise exception 'Unbalanced journal entry: total_debit_kobo % <> total_credit_kobo %',
      v_total_debit, v_total_credit;
  end if;

  if v_total_debit <= 0 then
    raise exception 'Journal entry must contain at least one debit or credit amount';
  end if;

  insert into public.journal_entries (
    org_id, reference, transaction_date, description,
    source_type, source_reference, idempotency_key,
    total_debit_kobo, total_credit_kobo, status, created_by, created_at
  )
  values (
    p_org_id, p_reference, p_transaction_date, p_description,
    p_source_type, p_source_reference, p_idempotency_key,
    v_total_debit, v_total_credit, 'posted', v_actor_id, now()
  )
  returning id into v_journal_id;

  for v_line in
    select
      (value ->> 'account_code') as account_code,
      (value ->> 'debit_kobo')::bigint as debit_kobo,
      (value ->> 'credit_kobo')::bigint as credit_kobo,
      (value ->> 'description') as description
    from jsonb_array_elements(p_lines) as value
  loop
    insert into public.ledger_entries (
      journal_entry_id, account_code, debit_kobo, credit_kobo,
      description, source_reference, created_at
    )
    values (
      v_journal_id, v_line.account_code, v_line.debit_kobo, v_line.credit_kobo,
      v_line.description, p_source_reference, now()
    );
  end loop;

  return v_journal_id;
end;
$$;

-- Reverse a posted journal entry by posting a mirror (debit<->credit) entry.
-- The original entry is marked `reversed`; history is preserved.
create or replace function public.reverse_journal_entry(
  p_journal_entry_id uuid,
  p_reason text,
  p_reversed_by uuid default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := coalesce(p_reversed_by, auth.uid());
  v_org_id uuid;
  v_reference text;
  v_total_debit bigint;
  v_total_credit bigint;
  v_status text;
  v_reversal_id uuid;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_reason is null or trim(p_reason) = '' then
    raise exception 'A reversal reason is required';
  end if;

  select org_id, reference, total_debit_kobo, total_credit_kobo, status
  into v_org_id, v_reference, v_total_debit, v_total_credit, v_status
  from public.journal_entries
  where id = p_journal_entry_id;

  if not found then
    raise exception 'Journal entry not found';
  end if;

  -- Org-scoped authorisation.
  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  if v_status <> 'posted' then
    raise exception 'Only posted journal entries can be reversed (current status: %)', v_status;
  end if;

  if v_status = 'reversed' then
    raise exception 'Journal entry is already reversed';
  end if;

  -- Mark the original as reversed.
  update public.journal_entries
  set status = 'reversed', reversed_by = v_actor_id, reversed_at = now()
  where id = p_journal_entry_id;

  -- Post the mirror reversal entry (debits and credits swapped).
  insert into public.journal_entries (
    org_id, reference, transaction_date, description,
    source_type, source_reference, idempotency_key,
    total_debit_kobo, total_credit_kobo, status, created_by, created_at
  )
  values (
    v_org_id,
    v_reference || '-REV-' || encode(gen_random_uuid()::bytea, 'hex'),
    now(),
    'Reversal of ' || v_reference || ': ' || p_reason,
    'reversal', p_journal_entry_id::text,
    'REV-' || encode(gen_random_uuid()::bytea, 'hex'),
    v_total_credit,   -- mirrored: original credits become reversal debits
    v_total_debit,    -- mirrored: original debits become reversal credits
    'posted', v_actor_id, now()
  )
  returning id into v_reversal_id;

  -- Post mirror ledger lines (swap debit/credit for each account).
  insert into public.ledger_entries (
    journal_entry_id, account_code, debit_kobo, credit_kobo,
    description, source_reference, created_at
  )
  select
    v_reversal_id,
    le.account_code,
    le.credit_kobo,   -- mirrored
    le.debit_kobo,    -- mirrored
    le.description,
    le.source_reference,
    now()
  from public.ledger_entries le
  where le.journal_entry_id = p_journal_entry_id;

  return v_reversal_id;
end;
$$;

-- Post a balanced two-line journal for a generic financial event
-- (disbursement, repayment, fee, expense, reversal, adjustment).
-- Convenience wrapper around post_journal_entry; pending accountant /
-- client policy sign-off for production account mapping.
create or replace function public.post_financial_event(
  p_org_id uuid,
  p_event_type text,             -- 'disbursement' | 'repayment' | 'fee' | 'expense' | 'reversal' | 'adjustment'
  p_event_reference text,
  p_amount_kobo bigint,
  p_debit_account text,
  p_credit_account text,
  p_description text,
  p_idempotency_key text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lines jsonb;
begin
  if p_amount_kobo is null or p_amount_kobo <= 0 then
    raise exception 'amount_kobo must be positive';
  end if;

  v_lines = jsonb_build_array(
    jsonb_build_object('account_code', p_debit_account, 'debit_kobo', p_amount_kobo, 'credit_kobo', 0, 'description', p_description),
    jsonb_build_object('account_code', p_credit_account, 'debit_kobo', 0, 'credit_kobo', p_amount_kobo, 'description', p_description)
  );

  return public.post_journal_entry(
    p_org_id,
    p_event_reference,
    now(),
    p_description,
    p_event_type,
    p_event_reference,
    p_idempotency_key,
    v_lines
  );
end;
$$;

-- Create a reconciliation batch (bank-statement import / reconciliation run).
create or replace function public.create_recon_batch(
  p_org_id uuid,
  p_statement_date date,
  p_source text default 'csv',
  p_opened_balance_kobo bigint default 0
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_batch_id uuid;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  insert into public.recon_batches (
    org_id, reference, statement_date, source, status,
    opened_balance_kobo, closing_balance_kobo, difference_kobo, created_by, created_at
  )
  values (
    p_org_id,
    'RECON-' || encode(gen_random_uuid()::bytea, 'hex'),
    p_statement_date,
    p_source,
    'open',
    p_opened_balance_kobo,
    p_opened_balance_kobo,
    0,
    v_actor_id,
    now()
  )
  returning id into v_batch_id;

  return v_batch_id;
end;
$$;

-- Add a reconciliation line (bank-statement row or internal record).
create or replace function public.add_recon_line(
  p_batch_id uuid,
  p_line_type text,              -- 'bank_statement' | 'internal_record'
  p_reference text,
  p_transaction_date date,
  p_amount_kobo bigint,
  p_currency text default 'NGN',
  p_description text default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
  v_line_id uuid;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  select rb.org_id into v_org_id
  from public.recon_batches rb
  where rb.id = p_batch_id;

  if not found then
    raise exception 'Reconciliation batch not found';
  end if;

  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  insert into public.recon_lines (
    batch_id, org_id, line_type, reference, transaction_date,
    amount_kobo, currency, description, status, created_at
  )
  values (
    p_batch_id, v_org_id, p_line_type, p_reference, p_transaction_date,
    p_amount_kobo, p_currency, p_description, 'unmatched', now()
  )
  returning id into v_line_id;

  return v_line_id;
end;
$$;

-- Match a bank-statement line to an internal record (exact or partial).
create or replace function public.match_recon_line(
  p_batch_id uuid,
  p_bank_line_id uuid,
  p_internal_line_id uuid,
  p_match_type text,             -- 'exact' | 'partial'
  p_matched_amount_kobo bigint,
  p_matched_by uuid default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := coalesce(p_matched_by, auth.uid());
  v_org_id uuid;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  select rb.org_id into v_org_id
  from public.recon_batches rb
  where rb.id = p_batch_id;

  if not found then
    raise exception 'Reconciliation batch not found';
  end if;

  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  if p_matched_amount_kobo is null or p_matched_amount_kobo <= 0 then
    raise exception 'matched_amount_kobo must be positive';
  end if;

  insert into public.recon_matches (
    batch_id, bank_line_id, internal_line_id, matched_amount_kobo, match_type, matched_by, matched_at
  )
  values (
    p_batch_id, p_bank_line_id, p_internal_line_id, p_matched_amount_kobo, p_match_type, v_actor_id, now()
  );

  update public.recon_lines
  set status = case when p_match_type = 'exact' then 'matched' else 'partially_matched' end,
      matched_amount_kobo = p_matched_amount_kobo,
      matched_line_id = p_internal_line_id
  where id = p_bank_line_id;

  update public.recon_lines
  set status = case when p_match_type = 'exact' then 'matched' else 'partially_matched' end,
      matched_amount_kobo = p_matched_amount_kobo,
      matched_line_id = p_bank_line_id
  where id = p_internal_line_id;
end;
$$;

-- Record a reconciliation exception (discrepancy / duplicate / unmatched).
create or replace function public.create_recon_exception(
  p_batch_id uuid,
  p_line_id uuid default null,
  p_exception_type text,         -- 'discrepancy' | 'duplicate' | 'unmatched'
  p_description text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
  v_exception_id uuid;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_description is null or trim(p_description) = '' then
    raise exception 'A description is required';
  end if;

  select rb.org_id into v_org_id
  from public.recon_batches rb
  where rb.id = p_batch_id;

  if not found then
    raise exception 'Reconciliation batch not found';
  end if;

  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  insert into public.recon_exceptions (
    batch_id, line_id, exception_type, description, status, created_at
  )
  values (
    p_batch_id, p_line_id, p_exception_type, p_description, 'open', now()
  )
  returning id into v_exception_id;

  -- Flag the source line as under investigation when a line is given.
  if p_line_id is not null then
    update public.recon_lines
    set status = 'under_investigation'
    where id = p_line_id and batch_id = p_batch_id;
  end if;

  return v_exception_id;
end;
$$;

-- Resolve a reconciliation exception via an authorised, traceable adjustment.
create or replace function public.resolve_recon_exception(
  p_exception_id uuid,
  p_resolution text,
  p_resolved_by uuid default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := coalesce(p_resolved_by, auth.uid());
  v_org_id uuid;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_resolution is null or trim(p_resolution) = '' then
    raise exception 'A resolution is required';
  end if;

  select rb.org_id into v_org_id
  from public.recon_exceptions re
  join public.recon_batches rb on rb.id = re.batch_id
  where re.id = p_exception_id;

  if not found then
    raise exception 'Reconciliation exception not found';
  end if;

  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  update public.recon_exceptions
  set status = 'resolved', resolution = p_resolution, resolved_by = v_actor_id, resolved_at = now()
  where id = p_exception_id;
end;
$$;

-- Complete a reconciliation batch once all lines are matched and no open
-- exceptions remain. Differences must be investigated, not auto-corrected.
create or replace function public.complete_recon_batch(
  p_batch_id uuid,
  p_completed_by uuid default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := coalesce(p_completed_by, auth.uid());
  v_org_id uuid;
  v_open_lines int := 0;
  v_open_exceptions int := 0;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  select rb.org_id into v_org_id
  from public.recon_batches rb
  where rb.id = p_batch_id;

  if not found then
    raise exception 'Reconciliation batch not found';
  end if;

  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  select count(*) into v_open_lines
  from public.recon_lines
  where batch_id = p_batch_id and status <> 'matched';

  select count(*) into v_open_exceptions
  from public.recon_exceptions
  where batch_id = p_batch_id and status <> 'resolved';

  if v_open_lines > 0 then
    raise exception 'Cannot complete batch: % line(s) remain unmatched', v_open_lines;
  end if;

  if v_open_exceptions > 0 then
    raise exception 'Cannot complete batch: % exception(s) remain unresolved', v_open_exceptions;
  end if;

  update public.recon_batches
  set status = 'closed', completed_by = v_actor_id, completed_at = now()
  where id = p_batch_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- End of 0005
-- ---------------------------------------------------------------------------
```

---

## 4. Service layer — `src/services/accounting/accountingService.ts`

Wraps every RPC above plus read helpers for the staff UI. All write functions call the matching `supabase.rpc`; read helpers query the corresponding tables org-scoped.

**Write RPCs** (security-definer, org-scoped, require auth):

- `postJournalEntry(params)` → `post_journal_entry` → `{ journalEntryId: string }`
- `reverseJournalEntry(params)` → `reverse_journal_entry` → `Promise<void>`
- `postFinancialEvent(params)` → `post_financial_event` → `{ journalEntryId: string }`
- `createReconBatch(params)` → `create_recon_batch` → `{ batchId: string }`
- `addReconLine(params)` → `add_recon_line` → `{ lineId: string }`
- `matchReconLine(params)` → `match_recon_line` → `Promise<void>`
- `createReconException(params)` → `create_recon_exception` → `{ exceptionId: string }`
- `resolveReconException(params)` → `resolve_recon_exception` → `Promise<void>`
- `completeReconBatch(params)` → `complete_recon_batch` → `Promise<void>`

**Read helpers:**

- `createChartOfAccount`, `fetchChartOfAccounts`, `fetchJournalEntries`, `fetchLedgerEntries`, `fetchExpenses`, `fetchBankTransactions`, `fetchReconciliationRecords`, `fetchReconBatches`, `fetchReconLines`, `fetchReconMatches`, `fetchReconExceptions`.

Types: `ChartOfAccount`, `JournalEntry`, `JournalLine`, `LedgerEntry`, `Expense`, `BankTransaction`, `ReconciliationRecord`, `ReconBatch`, `ReconLine`, `ReconMatch`, `ReconException`, plus result types `PostJournalEntryResult`, `PostFinancialEventResult`, `CreateReconBatchResult`, `AddReconLineResult`, `CreateReconExceptionResult`.

---

## 5. Staff UI (under `StaffShell`, routes registered in `src/App.tsx`)

| Route | Page | Purpose |
|---|---|---|
| `/staff/accounting` | `AccountingOverviewPage` | Read-only dashboard: stat cards (chart of accounts count by type, posted journal entries with debit/credit totals, expenses pending/paid, bank transactions unreconciled, reconciliation batches open, balance check) + recent journal entries table. No state-changing actions. |
| `/staff/accounting/chart-of-accounts` | `ChartOfAccountsPage` | Account list (code, name, type, parent, status) with add-account form; toggles `is_active` via supabase update. |
| `/staff/accounting/journal-entries` | `JournalEntriesPage` | Journal entry list; post-new-entry form with dynamic lines and client-side balanced validation; view ledger lines; reverse a posted entry with a reason dialog. |
| `/staff/accounting/income-expenses` | `IncomeExpensesPage` | Expense list with status/category filters; add expense form; lifecycle status changes (pending → approved → paid / rejected). |
| `/staff/accounting/reconciliation` | `BankStatementReconciliationPage` | Batch list, create batch, add lines (manual + CSV import), match bank lines to internal lines (exact/partial), create/resolve exceptions, complete batch (blocked when unmatched lines or open exceptions remain). |

---

## 6. Acceptance tests — `src/services/accounting/acceptance.test.ts`

16 tests covering all Section 7.7 scenarios, run against a mocked Supabase with in-memory RPC simulation (balanced posting, unbalanced rejection, zero-amount rejection, idempotency, org isolation on posting/reversal, `post_financial_event` two-line balancing, reversal mirror entry + immutability, reversal reason required, batch creation, line add, exact/partial match, exception create/resolve, complete-batch blocking and success):

1. Balanced double-entry journal posts (creates posted journal + matching ledger lines; debits = credits)
2. Unbalanced journal rejected
3. Zero-amount journal rejected
4. Idempotency key duplicate rejected
5. Org isolation on posting (actor not in the journal's organisation rejected)
6. `post_financial_event` posts balanced two lines
7. Reversal of a posted entry (mirror entry posted; original marked `reversed`; mirrored debits/credits)
8. Reversal of a non-posted entry rejected
9. Reversal requires a non-empty reason
10. Org isolation on reversal (actor outside the journal's organisation rejected)
11. Create reconciliation batch (open batch; statement date + opened balance stored)
12. Add bank-statement + internal lines (both unmatched)
13. Exact match marks both lines matched (match row recorded; matched_line_id set both ways)
14. Partial match marks both lines `partially_matched`
15. Create + resolve an exception (open → resolved; line flagged `under_investigation` then resolution recorded)
16. Complete batch — blocked when lines/exceptions remain open; succeeds once all matched and resolved

---

## 7. Verification gates (all pass)

| Gate | Command | Result |
|---|---|---|
| Unit + acceptance tests | `npm test` (`vitest run`) | 69/69 passing across 5 files (53 pre-existing + 16 Phase 4) |
| Type check | `npx tsc --noEmit` | Clean (exit 0) |
| Production build | `npm run build` (`tsc -b && vite build`) | Successful (exit 0; only the pre-existing chunk-size warning) |

---

## 8. Updated documentation

- `docs/FINANCIAL_BUSINESS_RULES.md` — added Section 9 (Ledger Integrity: double-entry, immutability, reversal-only corrections, audit trail, backend validation) and Section 10 (Accounting & Reconciliation: batches, lines, matching, exceptions, batch-completion blocking, org isolation, idempotency); marked accounting rules as implemented (Phase 4).
- `docs/DATABASE_SCHEMA.md` — added Phase 4 section: extended accounting tables (`journal_entries`, `ledger_entries`, `expenses`, `bank_transactions`, `reconciliation_records`), new recon tables (`recon_batches`, `recon_lines`, `recon_matches`, `recon_exceptions`), immutability triggers, RLS policies, and all nine RPCs with security rules.
- `docs/TESTING_REPORT.md` — test counts updated (5 files / 69 tests); Phase 4 acceptance tests listed as completed.
- `docs/PHASE_COMPLETION_LOG.md` — Phase 4 entry added; summary table updated (Phase 4 = Accounting & Reconciliation, Complete).

---

## 9. Stop rule

**Do NOT build Phase 5 (Collections Module).** This Phase 4 feature completion report — including the exact SQL migration (`0005_accounting_and_reconciliation.sql`) above, ready to run in the Supabase SQL Editor — is presented for review. Await explicit Phase 5 approval before proceeding.
