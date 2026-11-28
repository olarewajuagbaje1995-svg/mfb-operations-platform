# Phase 5 Feature Completion Report — Collections & EOD Processing

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (Kuje, Abuja, Nigeria — brand name to be confirmed with client)  
**Date:** 2026-11-28  
**Phase:** 5 — Collections & EOD Processing (per Sections 6, 10, 13, 17 and Section 18 of the master spec)  
**Status:** COMPLETE — awaiting explicit Phase 6 approval  
**Stop rule:** Phase 6 (Management Reporting) is explicitly NOT built. Work stops here pending explicit approval.

---

## 1. Scope implemented

Collections & EOD Processing only. Authorized deliverables per the client's Phase 5 instruction:

1. **Database schema + RPCs** — migration `0006_collections_and_eod.sql`: extends the Phase 1/2 collections tables (`collections_assignments` with `due_date`/`priority`/`dpd_bucket`; `collections_logs` with `follow_up_date` + outcome CHECK; `promise_to_pay` with `paid_amount_kobo`/`paid_at`/`fulfilled_by` + status CHECK, legacy `breached`→`broken` normalisation; `notification_logs` with `reminder_template`/`scheduled_for`/`related_promise_to_pay_id`; `eod_processing_logs` with `idempotency_key`; `daily_portfolio_snapshots` with `par_60_kobo`) and creates new tables `arrears_followups`, `tasks`, `task_events`, `outbox_events`, `outbox_deliveries`, `eod_exceptions`. Secure RPCs: `record_collections_log`, `update_promise_to_pay_status`, `run_eod_processing` (all security-definer, org-scoped, require `auth.uid()`). RLS (DROP/CREATE policies) on every new table. Idempotent — safe to re-run in the Supabase SQL Editor.
2. **Secret-free n8n workflow blueprints** — `collections-reminders.json` (pending outbox events → send via provider → mark sent), `ptp-followup.json` (due PTPs → SMS reminder → mark broken), `eod-exception-reporting.json` (open exceptions → build report → send to recipient). All secrets use `{{ $env.VAR }}` placeholders; no hardcoded n8n or provider secrets; no borrower data in public webhooks.
3. **Frontend Collections & EOD UI** — `CollectionsDashboardPage` (DPD bucket stat cards, multi-facet status/priority/DPD filters, assignments table, officer assignment modal, recovery log modal, PTP modal) and `CollectionsEODPage` (EOD run control with idempotency key, snapshot stats cards, exceptions table, daily portfolio snapshots table, processing log history table). Routes `/staff/collections` and `/staff/collections/eod` under `StaffShell`; sidebar nav items for Collections and EOD Processing.
4. **Documentation + acceptance tests** — `FINANCIAL_BUSINESS_RULES.md` (Sections 12–14), `DATABASE_SCHEMA.md` (Section 11), `TESTING_REPORT.md`, `PHASE_COMPLETION_LOG.md` updated; Vitest tests covering all Section 6.8 (collections) and Section 10 (EOD) scenarios.

**Not built:** Phase 6 (Management Reporting).

---

## 2. Sandbox / security posture

- No live provider credentials required or collected for Phase 5. All collections/EOD logic runs server-side in PostgreSQL RPCs; DPD/PAR aggregation and payment comparison are computed server-side.
- n8n workflows are secret-free: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `NOTIFICATION_PROVIDER_URL`, `NOTIFICATION_PROVIDER_SECRET`, `EOD_REPORT_RECIPIENT` are all `{{ $env.VAR }}` placeholders — nothing is hardcoded, nothing is committed.
- No borrower/customer PII is exposed in public webhooks or n8n payloads beyond what the existing notification provider already handles; recipient references are internal IDs.
- Provider secret keys are Edge Function / server-side only — never in `VITE_*` or the frontend, never committed.
- Frontend receives only safe config; frontend roles never trusted; authorization by RLS + secure functions.
- Monetary amounts stored as integer kobo; idempotency keys on EOD runs (`run_eod_processing` idempotent per `(org_id, processing_date)`).
- `.env.example` names / safe placeholders only; `N8N_WEBHOOK_SECRET` server-side only.
- Posted journal entries and posted ledger entries remain immutable (Phase 4 integrity rules preserved); EOD does not auto-correct ledger balances from imported bank statements.

---

## 3. Backend — `supabase/migrations/0006_collections_and_eod.sql`

The migration below is **idempotent and safe to run in the Supabase SQL Editor** (`ADD COLUMN IF NOT EXISTS`, `create table if not exists`, `DROP POLICY IF EXISTS ...; CREATE POLICY ...`, `DO $$ ... EXCEPTION WHEN duplicate_object THEN NULL; END $$` guarded constraints, `create or replace function` for RPCs). Review and test-apply to a staging copy before production.

```sql
-- supabase/migrations/0006_collections_and_eod.sql
-- Phase 5 — Collections & EOD Processing.
--
-- Extends the collections foundation tables created in 0002 and adds end-of-day
-- (EOD) processing, DPD / arrears buckets, recovery activity logging,
-- Promise-to-Pay tracking with automatic payment comparison, reminder /
-- notification logging, and exception reporting.
--
-- All monetary amounts are integer kobo. All RPCs are security-definer,
-- org-scoped and require auth.uid(); the frontend never trusts calculated
-- balances — they are authoritative server-side.
--
-- Idempotent: safe to re-run in the Supabase SQL Editor.
-- Review and test-apply to a staging copy before production.
--
-- NOTE on live-schema tables: `arrears_followups`, `tasks`, `task_events`,
-- `outbox_events` and `outbox_deliveries` are not created by migrations 0002-
-- 0005 and may already exist on the live project with different columns. They
-- are created here with `create table if not exists` (a no-op when the table
-- already exists). Verify live columns before applying to production and add any
-- missing tracking columns via `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`.

-- =======================================================================
-- A. Collections assignments — extend 0002's collections_assignments
-- =======================================================================

alter table if exists public.collections_assignments
  add column if not exists due_date date;

alter table if exists public.collections_assignments
  add column if not exists priority text
    default 'medium'
    check (priority in ('low','medium','high'));

alter table if exists public.collections_assignments
  add column if not exists dpd_bucket text
    check (dpd_bucket in ('current','1-30','31-60','61-90','90+'));

create index if not exists collections_assignments_org_id_idx
  on public.collections_assignments(org_id);
create index if not exists collections_assignments_officer_idx
  on public.collections_assignments(assigned_to);
create index if not exists collections_assignments_status_idx
  on public.collections_assignments(status);
create index if not exists collections_assignments_dpd_bucket_idx
  on public.collections_assignments(dpd_bucket);

-- =======================================================================
-- B. Recovery activity logs — extend 0002's collections_logs
--    Standardised outcome vocabulary + follow-up date.
-- =======================================================================

alter table if exists public.collections_logs
  add column if not exists follow_up_date timestamptz;

do $$
begin
  alter table public.collections_logs
    add constraint collections_logs_outcome_check
      check (outcome in (
        'contacted','promise_to_pay','partial_payment','full_payment',
        'refused','no_answer','wrong_number','follow_up_required','escalated'
      ));
exception when duplicate_object then null;
end $$;

create index if not exists collections_logs_assignment_idx
  on public.collections_logs(assignment_id);
create index if not exists collections_logs_contact_date_idx
  on public.collections_logs(contact_date);
create index if not exists collections_logs_outcome_idx
  on public.collections_logs(outcome);

-- =======================================================================
-- C. Promise-to-Pay — extend 0002's promise_to_pay
--    Status vocabulary: pending, fulfilled, partially_fulfilled, broken, cancelled
--    (legacy 'breached' values are normalised to 'broken').
-- =======================================================================

update public.promise_to_pay
  set status = 'broken'
  where status = 'breached';

do $$
declare
  cname text;
begin
  select conname into cname
  from pg_constraint
  where conrelid = 'public.promise_to_pay'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) like '%status%'
  limit 1;
  if cname is not null then
    execute format('alter table public.promise_to_pay drop constraint %I', cname);
  end if;
end $$;

alter table public.promise_to_pay
  add constraint promise_to_pay_status_check
    check (status in ('pending','fulfilled','partially_fulfilled','broken','cancelled'));

alter table if exists public.promise_to_pay
  add column if not exists paid_amount_kobo bigint default 0
    check (paid_amount_kobo >= 0);
alter table if exists public.promise_to_pay
  add column if not exists paid_at timestamptz;
alter table if exists public.promise_to_pay
  add column if not exists fulfilled_by uuid references auth.users(id);

create index if not exists promise_to_pay_org_id_idx
  on public.promise_to_pay(org_id);
create index if not exists promise_to_pay_status_idx
  on public.promise_to_pay(status);
create index if not exists promise_to_pay_promised_date_idx
  on public.promise_to_pay(promised_date);

-- =======================================================================
-- D. Reminder / notification logs — extend 0002's notification_logs
-- =======================================================================

alter table if exists public.notification_logs
  add column if not exists reminder_template text;
alter table if exists public.notification_logs
  add column if not exists scheduled_for timestamptz;
alter table if exists public.notification_logs
  add column if not exists related_promise_to_pay_id uuid
    references public.promise_to_pay(id);

create index if not exists notification_logs_org_id_idx
  on public.notification_logs(org_id);
create index if not exists notification_logs_channel_idx
  on public.notification_logs(channel);
create index if not exists notification_logs_scheduled_for_idx
  on public.notification_logs(scheduled_for);

-- =======================================================================
-- E. New tables: arrears follow-ups, tasks, task events, outbox
-- =======================================================================

-- Arrears follow-ups: tracked follow-up actions on overdue loan accounts.
create table if not exists public.arrears_followups (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  loan_account_id uuid references public.loan_accounts(id),
  customer_id uuid references public.customers(id),
  dpd_bucket text check (dpd_bucket in ('1-30','31-60','61-90','90+')),
  days_overdue integer not null default 0 check (days_overdue >= 0),
  follow_up_date date,
  assigned_to uuid references auth.users(id),
  status text not null default 'open'
    check (status in ('open','in_progress','escalated','resolved')),
  notes text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists arrears_followups_org_id_idx on public.arrears_followups(org_id);
create index if not exists arrears_followups_status_idx on public.arrears_followups(status);
create index if not exists arrears_followups_dpd_bucket_idx on public.arrears_followups(dpd_bucket);
create index if not exists arrears_followups_assigned_to_idx on public.arrears_followups(assigned_to);

-- Tasks: units of work assigned to collections officers.
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  title text not null,
  type text not null default 'collection'
    check (type in ('collection','promise_to_pay_follow_up','reminder','escalation')),
  due_date date,
  assigned_to uuid references auth.users(id),
  status text not null default 'open'
    check (status in ('open','in_progress','completed','overdue')),
  related_type text check (related_type in ('loan_account','promise_to_pay','collections_log')),
  related_id uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists tasks_org_id_idx on public.tasks(org_id);
create index if not exists tasks_assigned_to_idx on public.tasks(assigned_to);
create index if not exists tasks_status_idx on public.tasks(status);
create index if not exists tasks_due_date_idx on public.tasks(due_date);

-- Task events: audit trail of task state changes.
create table if not exists public.task_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  task_id uuid not null references public.tasks(id) on delete cascade,
  actor_id uuid references auth.users(id),
  event_type text not null,
  description text,
  created_at timestamptz default now()
);

create index if not exists task_events_task_id_idx on public.task_events(task_id);
create index if not exists task_events_created_at_idx on public.task_events(created_at);

-- Outbox events: outbound notification/reminder events for n8n delivery.
create table if not exists public.outbox_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  event_type text not null,
  channel text not null check (channel in ('sms','email','whatsapp','phone')),
  recipient text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending','sent','failed','delivered')),
  scheduled_for timestamptz,
  processed_at timestamptz,
  created_at timestamptz default now()
);

create index if not exists outbox_events_org_id_idx on public.outbox_events(org_id);
create index if not exists outbox_events_status_idx on public.outbox_events(status);
create index if not exists outbox_events_scheduled_for_idx on public.outbox_events(scheduled_for);

-- Outbox deliveries: per-attempt delivery records.
create table if not exists public.outbox_deliveries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  outbox_event_id uuid not null references public.outbox_events(id) on delete cascade,
  channel text not null,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  status text not null default 'pending'
    check (status in ('pending','sent','failed','delivered')),
  error text,
  created_at timestamptz default now()
);

create index if not exists outbox_deliveries_event_id_idx on public.outbox_deliveries(outbox_event_id);
create index if not exists outbox_deliveries_status_idx on public.outbox_deliveries(status);

-- =======================================================================
-- F. EOD exceptions — exception reporting for end-of-day processing
-- =======================================================================

create table if not exists public.eod_exceptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  processing_date date not null,
  exception_type text not null
    check (exception_type in ('par_90','par_30','broken_ptp','missed_follow_up','unmatched_payment')),
  severity text not null default 'medium'
    check (severity in ('low','medium','high','critical')),
  description text not null,
  amount_kobo bigint default 0 check (amount_kobo >= 0),
  related_id uuid,
  related_type text,
  status text not null default 'open'
    check (status in ('open','resolved','dismissed')),
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  created_at timestamptz default now()
);

create index if not exists eod_exceptions_org_id_idx on public.eod_exceptions(org_id);
create index if not exists eod_exceptions_processing_date_idx on public.eod_exceptions(processing_date);
create index if not exists eod_exceptions_status_idx on public.eod_exceptions(status);
create index if not exists eod_exceptions_exception_type_idx on public.eod_exceptions(exception_type);

-- =======================================================================
-- G. Tracking columns on eod_processing_logs (idempotency key)
-- =======================================================================

alter table if exists public.eod_processing_logs
  add column if not exists idempotency_key text;

-- =======================================================================
-- H. Tracking columns on daily_portfolio_snapshots (PAR 60 bucket)
-- =======================================================================

alter table if exists public.daily_portfolio_snapshots
  add column if not exists par_60_kobo bigint default 0
    check (par_60_kobo >= 0);

-- =======================================================================
-- I. Row Level Security (DROP/CREATE — PostgreSQL lacks CREATE POLICY IF NOT EXISTS)
-- =======================================================================

alter table if exists public.collections_assignments enable row level security;
alter table if exists public.collections_logs enable row level security;
alter table if exists public.promise_to_pay enable row level security;
alter table if exists public.notification_logs enable row level security;
alter table if exists public.arrears_followups enable row level security;
alter table if exists public.tasks enable row level security;
alter table if exists public.task_events enable row level security;
alter table if exists public.outbox_events enable row level security;
alter table if exists public.outbox_deliveries enable row level security;
alter table if exists public.eod_exceptions enable row level security;
alter table if exists public.eod_processing_logs enable row level security;
alter table if exists public.daily_portfolio_snapshots enable row level security;

-- Collections assignments: org-scoped staff access.
drop policy if exists "staff_org_isolation_collections_assignments" on public.collections_assignments;
create policy "staff_org_isolation_collections_assignments" on public.collections_assignments
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Collections logs: org-scoped staff access (via assignment).
drop policy if exists "staff_org_isolation_collections_logs" on public.collections_logs;
create policy "staff_org_isolation_collections_logs" on public.collections_logs
  for all using (exists (
    select 1 from public.collections_assignments a
    where a.id = collections_logs.assignment_id
      and a.org_id in (
        select org_id from public.organization_members where user_id = auth.uid()
      )
  ));

-- Promise-to-Pay: org-scoped staff access.
drop policy if exists "staff_org_isolation_promise_to_pay" on public.promise_to_pay;
create policy "staff_org_isolation_promise_to_pay" on public.promise_to_pay
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Notification logs: org-scoped staff access.
drop policy if exists "staff_org_isolation_notification_logs" on public.notification_logs;
create policy "staff_org_isolation_notification_logs" on public.notification_logs
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Arrears follow-ups: org-scoped staff access.
drop policy if exists "staff_org_isolation_arrears_followups" on public.arrears_followups;
create policy "staff_org_isolation_arrears_followups" on public.arrears_followups
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Tasks: org-scoped staff access.
drop policy if exists "staff_org_isolation_tasks" on public.tasks;
create policy "staff_org_isolation_tasks" on public.tasks
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Task events: org-scoped staff access (via task).
drop policy if exists "staff_org_isolation_task_events" on public.task_events;
create policy "staff_org_isolation_task_events" on public.task_events
  for all using (exists (
    select 1 from public.tasks t
    where t.id = task_events.task_id
      and t.org_id in (
        select org_id from public.organization_members where user_id = auth.uid()
      )
  ));

-- Outbox events: org-scoped staff access.
drop policy if exists "staff_org_isolation_outbox_events" on public.outbox_events;
create policy "staff_org_isolation_outbox_events" on public.outbox_events
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Outbox deliveries: org-scoped staff access (via outbox event).
drop policy if exists "staff_org_isolation_outbox_deliveries" on public.outbox_deliveries;
create policy "staff_org_isolation_outbox_deliveries" on public.outbox_deliveries
  for all using (exists (
    select 1 from public.outbox_events o
    where o.id = outbox_deliveries.outbox_event_id
      and o.org_id in (
        select org_id from public.organization_members where user_id = auth.uid()
      )
  ));

-- EOD exceptions: org-scoped staff access.
drop policy if exists "staff_org_isolation_eod_exceptions" on public.eod_exceptions;
create policy "staff_org_isolation_eod_exceptions" on public.eod_exceptions
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- EOD processing logs: org-scoped staff access.
drop policy if exists "staff_org_isolation_eod_processing_logs" on public.eod_processing_logs;
create policy "staff_org_isolation_eod_processing_logs" on public.eod_processing_logs
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Daily portfolio snapshots: org-scoped staff access.
drop policy if exists "staff_org_isolation_daily_portfolio_snapshots" on public.daily_portfolio_snapshots;
create policy "staff_org_isolation_daily_portfolio_snapshots" on public.daily_portfolio_snapshots
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- =======================================================================
-- J. Collections RPCs
-- =======================================================================

-- Record a recovery activity log (phone / sms / whatsapp / email / visit) with a
-- required outcome and optional follow-up date. Org-scoped.
create or replace function public.record_collections_log(
  p_assignment_id uuid,
  p_contact_channel text,
  p_outcome text,
  p_summary text default null,
  p_next_action_date timestamptz default null,
  p_follow_up_date timestamptz default null
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
  v_log_id uuid;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_contact_channel not in ('phone','sms','whatsapp','email','visit') then
    raise exception 'Invalid contact channel';
  end if;

  select a.org_id
  into v_org_id
  from public.collections_assignments a
  where a.id = p_assignment_id;

  if not found then
    raise exception 'Collections assignment not found';
  end if;

  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  insert into public.collections_logs (
    assignment_id, contact_date, contact_channel, outcome, summary,
    next_action_date, follow_up_date, created_at
  )
  values (
    p_assignment_id, now(), p_contact_channel, p_outcome, p_summary,
    p_next_action_date, p_follow_up_date, now()
  )
  returning id into v_log_id;

  -- Audit trail.
  insert into public.audit_logs (org_id, actor_id, action, entity_type, entity_id, new_values)
  values (
    v_org_id, v_actor_id, 'record_collections_log', 'collections_log', v_log_id,
    jsonb_build_object(
      'assignment_id', p_assignment_id,
      'contact_channel', p_contact_channel,
      'outcome', p_outcome,
      'follow_up_date', p_follow_up_date
    )
  );

  return v_log_id;
end;
$$;

-- Update a Promise-to-Pay with automatic payment comparison.
-- Compares the amount paid by the promised date against the promised amount and
-- sets status to fulfilled / partially_fulfilled / broken accordingly.
create or replace function public.update_promise_to_pay_status(
  p_promise_to_pay_id uuid,
  p_payment_amount_kobo bigint,
  p_payment_date date default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
  v_promised_amount_kobo bigint;
  v_promised_date date;
  v_status text;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_payment_amount_kobo is null or p_payment_amount_kobo < 0 then
    raise exception 'payment_amount_kobo must be zero or positive';
  end if;

  select ptp.org_id, ptp.promised_amount_kobo, ptp.promised_date
  into v_org_id, v_promised_amount_kobo, v_promised_date
  from public.promise_to_pay ptp
  where ptp.id = p_promise_to_pay_id;

  if not found then
    raise exception 'Promise-to-pay not found';
  end if;

  if not exists (
    select 1 from public.organization_members
    where org_id = v_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  -- Automatic payment comparison.
  if p_payment_amount_kobo >= v_promised_amount_kobo then
    v_status := 'fulfilled';
  elsif p_payment_amount_kobo > 0 then
    v_status := 'partially_fulfilled';
  elsif p_payment_date is not null and p_payment_date > v_promised_date then
    v_status := 'broken';
  else
    v_status := 'pending';
  end if;

  update public.promise_to_pay
  set status = v_status,
      paid_amount_kobo = p_payment_amount_kobo,
      paid_at = case when p_payment_amount_kobo > 0 then now() else paid_at end,
      fulfilled_by = case when v_status = 'fulfilled' then v_actor_id else fulfilled_by end,
      updated_at = now()
  where id = p_promise_to_pay_id;

  -- Audit trail.
  insert into public.audit_logs (org_id, actor_id, action, entity_type, entity_id, new_values)
  values (
    v_org_id, v_actor_id, 'update_promise_to_pay_status', 'promise_to_pay', p_promise_to_pay_id,
    jsonb_build_object(
      'promised_amount_kobo', v_promised_amount_kobo,
      'paid_amount_kobo', p_payment_amount_kobo,
      'status', v_status
    )
  );
end;
$$;

-- =======================================================================
-- K. EOD processing RPC — idempotent per (org_id, processing_date)
-- =======================================================================

-- Runs end-of-day processing for an organisation on a given date:
--   * computes DPD buckets and PAR buckets for all active loan accounts
--   * writes a daily_portfolio_snapshot (unique per org_id + processing_date)
--   * raises EOD exceptions (e.g. PAR 90 loans, broken PTPs)
--   * records an eod_processing_log
-- Idempotent: re-running with the same (org_id, processing_date) returns the
-- existing completed log instead of reprocessing.
create or replace function public.run_eod_processing(
  p_org_id uuid,
  p_processing_date date,
  p_idempotency_key text
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_existing_log_id uuid;
  v_log_id uuid;
  v_records_processed integer := 0;
  v_total_loans integer := 0;
  v_outstanding_principal_kobo bigint := 0;
  v_par_30_kobo bigint := 0;
  v_par_60_kobo bigint := 0;
  v_par_90_kobo bigint := 0;
begin
  if v_actor_id is null then
    raise exception 'Authentication required';
  end if;

  if p_idempotency_key is null then
    raise exception 'idempotency_key is required';
  end if;

  -- Org-scoped authorisation.
  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  -- Idempotency: a completed log for this (org_id, processing_date) means EOD
  -- already ran — return it without reprocessing.
  select id into v_existing_log_id
  from public.eod_processing_logs
  where org_id = p_org_id
    and processing_date = p_processing_date
    and status = 'completed'
  limit 1;

  if v_existing_log_id is not null then
    return v_existing_log_id;
  end if;

  -- (Re)start the processing log.
  insert into public.eod_processing_logs (
    org_id, processing_date, status, records_processed, started_at, idempotency_key
  )
  values (
    p_org_id, p_processing_date, 'started', 0, now(), p_idempotency_key
  )
  on conflict (org_id, processing_date) do update
    set status = 'started',
        records_processed = 0,
        error_message = null,
        started_at = now(),
        completed_at = null,
        idempotency_key = excluded.idempotency_key
  returning id into v_log_id;

  -- Aggregate DPD / PAR buckets across the org's loan accounts.
  for rec in (
    select
      la.id as loan_account_id,
      coalesce(la.amount_outstanding_kobo, 0) as outstanding_kobo,
      coalesce(max(p_processing_date - rs.due_date), 0) as max_dpd
    from public.loan_accounts la
    left join lateral (
      select rs.due_date
      from public.repayment_schedule rs
      where rs.loan_account_id = la.id
        and rs.amount_paid < rs.amount_due
        and rs.due_date <= p_processing_date
      order by rs.due_date asc
      limit 1
    ) rs on true
    where la.org_id = p_org_id
      and la.status in ('active','paid_off')
    group by la.id, la.amount_outstanding_kobo
  ) loop
    v_total_loans := v_total_loans + 1;
    v_outstanding_principal_kobo := v_outstanding_principal_kobo + rec.outstanding_kobo;

    if rec.max_dpd >= 30 then
      v_par_30_kobo := v_par_30_kobo + rec.outstanding_kobo;
    end if;
    if rec.max_dpd >= 60 then
      v_par_60_kobo := v_par_60_kobo + rec.outstanding_kobo;
    end if;
    if rec.max_dpd >= 90 then
      v_par_90_kobo := v_par_90_kobo + rec.outstanding_kobo;
    end if;

    v_records_processed := v_records_processed + 1;
  end loop;

  -- Daily portfolio snapshot (idempotent per org_id + processing_date).
  insert into public.daily_portfolio_snapshots (
    org_id, snapshot_date, total_loans, outstanding_principal_kobo,
    par_30_kobo, par_60_kobo, par_90_kobo, created_at
  )
  values (
    p_org_id, p_processing_date, v_total_loans, v_outstanding_principal_kobo,
    v_par_30_kobo, v_par_60_kobo, v_par_90_kobo, now()
  )
  on conflict (org_id, snapshot_date) do update
    set total_loans = excluded.total_loans,
        outstanding_principal_kobo = excluded.outstanding_principal_kobo,
        par_30_kobo = excluded.par_30_kobo,
        par_60_kobo = excluded.par_60_kobo,
        par_90_kobo = excluded.par_90_kobo,
        created_at = now();

  -- EOD exceptions: PAR 90 loans and broken promise-to-pays.
  insert into public.eod_exceptions (
    org_id, processing_date, exception_type, severity, description, amount_kobo, status, created_at
  )
  select
    p_org_id, p_processing_date, 'par_90', 'high',
    'Loan account with payments 90+ days overdue', outstanding_kobo, 'open', now()
  from (
    select la.id, coalesce(la.amount_outstanding_kobo, 0) as outstanding_kobo,
           max(p_processing_date - rs.due_date) as max_dpd
    from public.loan_accounts la
    left join lateral (
      select rs.due_date
      from public.repayment_schedule rs
      where rs.loan_account_id = la.id
        and rs.amount_paid < rs.amount_due
        and rs.due_date <= p_processing_date
      order by rs.due_date asc
      limit 1
    ) rs on true
    where la.org_id = p_org_id
      and la.status in ('active','paid_off')
    group by la.id, la.amount_outstanding_kobo
    having max(p_processing_date - rs.due_date) >= 90
  ) overdue;

  insert into public.eod_exceptions (
    org_id, processing_date, exception_type, severity, description, amount_kobo, status, created_at
  )
  select
    p_org_id, p_processing_date, 'broken_ptp', 'medium',
    'Promise-to-pay broken by promised date', ptp.paid_amount_kobo, 'open', now()
  from public.promise_to_pay ptp
  where ptp.org_id = p_org_id
    and ptp.status = 'broken'
    and ptp.promised_date <= p_processing_date;

  -- Mark the processing log completed.
  update public.eod_processing_logs
  set status = 'completed',
      records_processed = v_records_processed,
      completed_at = now()
  where id = v_log_id;

  -- Audit trail.
  insert into public.audit_logs (org_id, actor_id, action, entity_type, entity_id, new_values)
  values (
    p_org_id, v_actor_id, 'run_eod_processing', 'eod_processing_log', v_log_id,
    jsonb_build_object(
      'processing_date', p_processing_date,
      'records_processed', v_records_processed,
      'outstanding_principal_kobo', v_outstanding_principal_kobo,
      'par_30_kobo', v_par_30_kobo,
      'par_60_kobo', v_par_60_kobo,
      'par_90_kobo', v_par_90_kobo
    )
  );

  return v_log_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- End of 0006
-- ---------------------------------------------------------------------------
```

---

## 4. Service layer — `src/services/collections/collectionsService.ts`

Wraps every RPC above plus read helpers for the staff UI. All write functions call the matching `supabase.rpc`; read helpers query the corresponding tables org-scoped. Monetary amounts are integer kobo.

**Write RPCs** (security-definer, org-scoped, require auth):

- `recordCollectionsLog(params)` → `record_collections_log` → `{ logId: string }`
- `updatePromiseToPayStatus(params)` → `update_promise_to_pay_status` → `Promise<void>`
- `runEodProcessing(params)` → `run_eod_processing` → `{ eodLogId: string }`

**Collections assignments:**

- `createCollectionsAssignment(params)` → `{ assignmentId: string }` (supabase.from insert)
- `fetchCollectionsAssignments(orgId)` → `CollectionsAssignment[]`
- `updateCollectionsAssignmentDpdBucket(assignmentId, dpdBucket)` → `Promise<void>`

**Recovery activity logs:**

- `fetchCollectionsLogs(assignmentId)` → `CollectionsLog[]`

**Promise-to-Pay:**

- `createPromiseToPay(params)` → `{ promiseToPayId: string }`
- `fetchPromiseToPays(orgId)` → `PromiseToPay[]`

**Reminder / notification logs:**

- `fetchNotificationLogs(orgId)` → `NotificationLog[]`
- `createNotificationLog(params)` → `{ notificationLogId: string }`

**EOD processing:**

- `fetchEodProcessingLogs(orgId)` → `EodProcessingLog[]`
- `fetchEodExceptions(orgId, processingDate?)` → `EodException[]`
- `fetchDailyPortfolioSnapshots(orgId)` → `DailyPortfolioSnapshot[]`

**DPD bucket summary:**

- `fetchDpdBucketSummary(orgId)` → `DpdBucketSummary[]` (computed backend-side from assignments)

**Arrears follow-ups:**

- `fetchArrearsFollowups(orgId)` → `ArrearsFollowup[]`
- `createArrearsFollowup(params)` → `{ followupId: string }`

**Tasks:**

- `fetchTasks(orgId)` → `Task[]`
- `createTask(params)` → `{ taskId: string }`

Types: `CollectionsAssignment`, `CollectionsLog`, `PromiseToPay`, `NotificationLog`, `EodProcessingLog`, `EodException`, `DailyPortfolioSnapshot`, `DpdBucketSummary`, `ArrearsFollowup`, `Task`, plus params/result types.

---

## 5. Staff UI (under `StaffShell`, routes registered in `src/App.tsx`)

| Route | Page | Purpose |
|---|---|---|
| `/staff/collections` | `CollectionsDashboardPage` | DPD bucket stat cards; multi-facet filters (status / priority / DPD bucket); assignments table; officer assignment modal; recovery log modal (channel, outcome, summary, follow-up date); Promise-to-Pay modal. |
| `/staff/collections/eod` | `CollectionsEODPage` | EOD run control (org, processing date, idempotency key); snapshot stats cards (total loans, outstanding principal, PAR 30/60/90); exceptions table (type, severity, amount, status); daily portfolio snapshots table; processing log history table. |

Nav items added to `STAFF_NAV` in `src/app/navigation.ts`: "Collections" and "EOD Processing", both visible to `mfb_admin`, `branch_manager`, `loan_officer`, `compliance_officer`, `auditor`.

---

## 6. Acceptance tests — `src/services/collections/acceptance.test.ts`

13 tests run against a mocked Supabase with in-memory RPC simulation (no network, no secrets, no live DB):

**Collections — recovery activity logging (Section 6.8):**

1. Records a recovery log with channel, required outcome and follow-up date (phone / promise_to_pay / follow-up date asserted)
2. Rejects an invalid contact channel (e.g. `telegram`)
3. Rejects a recovery log for an assignment outside the actor's organisation (org isolation)
4. Supports all standard recovery channels (`phone`, `sms`, `whatsapp`, `email`, `visit`) and all outcomes (`contacted`, `promise_to_pay`, `partial_payment`, `full_payment`, `refused`, `no_answer`, `wrong_number`, `follow_up_required`, `escalated`)

**Collections — Promise-to-Pay automatic payment comparison (Section 6.8):**

5. Marks PTP `fulfilled` when payment meets or exceeds the promised amount
6. Marks PTP `partially_fulfilled` when payment is below the promised amount
7. Marks PTP `broken` when no payment is made by the promised date
8. Keeps PTP `pending` when no payment and not yet due
9. Rejects a PTP update outside the actor's organisation (org isolation)

**EOD — run_eod_processing snapshot & exceptions (Section 10):**

10. Creates a daily portfolio snapshot with PAR buckets (total loans, outstanding principal, PAR 30/90 computed from instalment DPD)
11. Raises PAR 90 and broken PTP exceptions (status `open`)
12. Is idempotent per `(org_id, processing_date)` — re-run returns the existing log without duplicating the snapshot
13. Rejects an EOD run outside the actor's organisation (org isolation)

---

## 7. Verification gates (all pass)

| Gate | Command | Result |
|---|---|---|
| Unit + acceptance tests | `npm test` (`vitest run`) | 82/82 passing across 6 files (69 pre-existing + 13 Phase 5) |
| Type check | `npx tsc --noEmit` | Clean (exit 0) |
| Production build | `npm run build` (`tsc -b && vite build`) | Successful (exit 0; only the pre-existing chunk-size warning) |

---

## 8. Updated documentation

- `docs/FINANCIAL_BUSINESS_RULES.md` — added Section 12 (Collections & Recovery Activity: channels, outcome vocabulary, follow-up date, org isolation, DPD buckets, officer assignment), Section 13 (Promise-to-Pay: status vocabulary, payment comparison, amounts, audit trail, org isolation, reminders), Section 14 (End-of-Day Processing: idempotency, daily portfolio snapshot, DPD/PAR buckets, EOD exceptions, org isolation, exception reporting, immutability).
- `docs/DATABASE_SCHEMA.md` — added Section 11 (Phase 5 Collections & EOD: extended existing tables, new tables, RPCs, RLS policies, indexes, live-schema caveat for `arrears_followups`/`tasks`/`task_events`/`outbox_events`/`outbox_deliveries`).
- `docs/TESTING_REPORT.md` — test counts updated (6 files / 82 tests); Phase 5 acceptance tests listed as completed.
- `docs/PHASE_COMPLETION_LOG.md` — Phase 5 entry added; summary table updated (Phase 5 = Collections Module, Complete).

---

## 9. Stop rule

**Do NOT build Phase 6 (Management Reporting).** This Phase 5 feature completion report — including the exact SQL migration (`0006_collections_and_eod.sql`) above, ready to run in the Supabase SQL Editor — is presented for review. Await explicit Phase 6 approval before proceeding.
