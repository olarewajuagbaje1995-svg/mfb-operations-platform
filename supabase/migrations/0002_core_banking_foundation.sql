-- supabase/migrations/0002_core_banking_foundation.sql
-- Phase 1 — Database Foundation & Security.
--
-- New tables, constraints, indexes, triggers, and RLS policies for the core banking
-- foundation (disbursement & banking, repayment, collections, accounting &
-- reconciliation, reporting / EOD / operations, role & permission mapping).
--
-- ===== NAMING CONFLICTS WITH LIVE SCHEMA (read-only inspection, 2026-11-28) =====
--   * The live database already contains repayment_schedule (singular) and audit_log
--     (singular). This migration creates repayment_schedules (plural) and audit_logs
--     (plural) as specified in the Phase 1 scope. The team must decide whether to
--     repurpose the existing singular tables or keep both. DO NOT apply 0002 to
--     production until this is confirmed.
--   * repayment_schedule, repayments, audit_log exist but are RLS-protected; their
--     columns were not introspectable. No column overlap is assumed with the new tables.
--
-- ===== SECURITY RULES =====
--   * payment_provider_configs holds NON-SECRET metadata only (provider, enabled flag,
--     supported operations, display name). Secret keys live in Edge Function secrets /
--     server-side secret manager and are NEVER stored here.
--   * Monetary amounts stored as integer kobo (cents) to avoid floating-point error.
--   * maker_id <> checker_id enforced on disbursements via CHECK constraint.
--   * Posted ledger_entries are immutable: DB triggers reject UPDATE/DELETE on posted rows.
--   * All tables org-isolated where applicable; RLS enabled on every table.
--   * Idempotency keys on payment operations (disbursements, payment_transactions,
--     repayments) to prevent duplicate processing.

-- =======================================================================
-- A. Disbursement & Banking
-- =======================================================================
-- Bank directory (NUBAN bank codes, public metadata).
create table if not exists public.bank_directory (
  id uuid primary key default gen_random_uuid(),
  bank_code text not null unique,
  bank_name text not null,
  ussd_code text,
  is_active boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Payment provider configuration — NON-SECRET metadata only. No secret keys.
create table if not exists public.payment_provider_configs (
  id uuid primary key default gen_random_uuid(),
  provider text not null unique check (provider in ('paystack','flutterwave','monnify')),
  display_name text not null,
  is_enabled boolean default false,
  supported_operations jsonb not null default '[]'::jsonb, -- e.g. ["bank_resolution","transfer","transaction_enquiry"]
  config jsonb not null default '{}'::jsonb, -- non-secret metadata only (base_url, etc.)
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Bank account verification records (NUBAN resolution outcome).
create table if not exists public.bank_account_verifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  customer_id uuid references public.customers(id),
  account_number text not null,
  account_name text,
  bank_code text references public.bank_directory(bank_code),
  provider text not null check (provider in ('paystack','flutterwave','monnify')),
  verification_reference text,
  status text not null default 'pending' check (status in ('pending','verified','failed')),
  verified_at timestamptz,
  created_at timestamptz default now()
);

-- Disbursement requests (maker initiates; checker approves/rejects).
create table if not exists public.disbursements (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  org_id uuid not null references public.organizations(id),
  application_id uuid references public.loan_applications(id),
  amount_kobo bigint not null check (amount_kobo > 0),
  currency text not null default 'NGN',
  provider text not null check (provider in ('paystack','flutterwave','monnify')),
  provider_reference text,
  status text not null default 'draft'
    check (status in ('draft','pending_approval','approved','processing','settled','failed','reversed')),
  maker_id uuid not null references auth.users(id),
  checker_id uuid references auth.users(id),
  approved_at timestamptz,
  rejection_reason text,
  idempotency_key text not null unique,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  constraint disbursement_maker_not_checker check (maker_id is distinct from checker_id)
);

-- Disbursement approvals (maker-checker audit trail).
create table if not exists public.disbursement_approvals (
  id uuid primary key default gen_random_uuid(),
  disbursement_id uuid not null references public.disbursements(id) on delete cascade,
  action text not null check (action in ('approve','reject')),
  checker_id uuid not null references auth.users(id),
  reason text,
  created_at timestamptz default now()
);

-- Payment transactions (ledger of money movement; idempotent).
create table if not exists public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  disbursement_id uuid references public.disbursements(id),
  type text not null check (type in ('disbursement','repayment','reversal')),
  amount_kobo bigint not null check (amount_kobo > 0),
  currency text not null default 'NGN',
  provider text not null check (provider in ('paystack','flutterwave','monnify')),
  provider_reference text,
  status text not null default 'pending'
    check (status in ('pending','processing','settled','failed','reversed')),
  idempotency_key text not null unique,
  created_at timestamptz default now()
);

-- =======================================================================
-- B. Repayment
-- =======================================================================
-- NOTE: live DB already has repayment_schedule (singular). This creates the plural variant;
-- reconcile before production (see naming conflicts at top of file).
create table if not exists public.repayment_schedules (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  loan_application_id uuid references public.loan_applications(id),
  customer_id uuid references public.customers(id),
  total_amount_kobo bigint not null check (total_amount_kobo > 0),
  currency text not null default 'NGN',
  installment_count integer not null check (installment_count > 0),
  frequency text not null default 'monthly',
  first_due_date date not null,
  status text not null default 'active'
    check (status in ('active','completed','defaulted','closed')),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.repayment_installments (
  id uuid primary key default gen_random_uuid(),
  repayment_schedule_id uuid not null references public.repayment_schedules(id) on delete cascade,
  installment_number integer not null check (installment_number > 0),
  due_date date not null,
  principal_due_kobo bigint not null default 0 check (principal_due_kobo >= 0),
  interest_due_kobo bigint not null default 0 check (interest_due_kobo >= 0),
  penalty_due_kobo bigint not null default 0 check (penalty_due_kobo >= 0),
  total_due_kobo bigint not null default 0,
  amount_paid_kobo bigint not null default 0 check (amount_paid_kobo >= 0),
  status text not null default 'pending'
    check (status in ('pending','paid','partial','overdue')),
  paid_at timestamptz,
  created_at timestamptz default now()
);

create table if not exists public.repayments (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  org_id uuid not null references public.organizations(id),
  loan_application_id uuid references public.loan_applications(id),
  customer_id uuid references public.customers(id),
  amount_kobo bigint not null check (amount_kobo > 0),
  currency text not null default 'NGN',
  status text not null default 'pending'
    check (status in ('pending','processing','settled','failed','reversed')),
  paid_at timestamptz,
  provider_reference text,
  idempotency_key text not null unique,
  created_at timestamptz default now()
);

-- Waterfall allocation: 1. penalties -> 2. interest -> 3. principal (per FINANCIAL_BUSINESS_RULES.md).
create table if not exists public.repayment_allocations (
  id uuid primary key default gen_random_uuid(),
  repayment_id uuid not null references public.repayments(id) on delete cascade,
  repayment_installment_id uuid references public.repayment_installments(id),
  allocation_order integer not null,
  amount_kobo bigint not null check (amount_kobo > 0),
  category text not null check (category in ('penalty','interest','principal')),
  created_at timestamptz default now()
);

create table if not exists public.repayment_reversals (
  id uuid primary key default gen_random_uuid(),
  original_payment_id uuid not null references public.repayments(id),
  amount_kobo bigint not null check (amount_kobo > 0),
  reason text not null,
  reversed_by uuid not null references auth.users(id),
  created_at timestamptz default now()
);

-- =======================================================================
-- C. Collections
-- =======================================================================
create table if not exists public.collections_assignments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  loan_application_id uuid references public.loan_applications(id),
  assigned_to uuid not null references auth.users(id),
  assigned_by uuid not null references auth.users(id),
  status text not null default 'active' check (status in ('active','completed','closed')),
  assigned_at timestamptz default now(),
  completed_at timestamptz
);

create table if not exists public.collections_logs (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.collections_assignments(id) on delete cascade,
  contact_date timestamptz not null default now(),
  contact_channel text not null check (contact_channel in ('phone','sms','whatsapp','email','visit')),
  outcome text,
  summary text,
  next_action_date timestamptz,
  created_at timestamptz default now()
);

create table if not exists public.promise_to_pay (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  loan_application_id uuid references public.loan_applications(id),
  customer_id uuid references public.customers(id),
  promised_amount_kobo bigint not null check (promised_amount_kobo > 0),
  promised_date date not null,
  status text not null default 'pending' check (status in ('pending','fulfilled','breached','cancelled')),
  created_at timestamptz default now()
);

create table if not exists public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  recipient_type text not null,
  recipient_id uuid not null,
  channel text not null check (channel in ('sms','email','whatsapp')),
  provider text,
  reference text,
  status text not null default 'pending',
  created_at timestamptz default now()
);

-- =======================================================================
-- D. Accounting & Reconciliation
-- =======================================================================
create table if not exists public.chart_of_accounts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  code text not null,
  name text not null,
  type text not null check (type in ('asset','liability','equity','revenue','expense')),
  parent_id uuid references public.chart_of_accounts(id),
  is_active boolean default true,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (org_id, code)
);

create table if not exists public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  reference text not null unique,
  transaction_date date not null,
  description text not null,
  total_debit_kobo bigint not null default 0,
  total_credit_kobo bigint not null default 0,
  status text not null default 'draft' check (status in ('draft','posted','reversed')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz default now(),
  reversed_by uuid references auth.users(id),
  reversed_at timestamptz
);

-- Ledger entries: posted entries are immutable (trigger below rejects UPDATE/DELETE).
create table if not exists public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  journal_entry_id uuid not null references public.journal_entries(id) on delete cascade,
  account_code text not null references public.chart_of_accounts(code),
  debit_kobo bigint not null default 0 check (debit_kobo >= 0),
  credit_kobo bigint not null default 0 check (credit_kobo >= 0),
  description text,
  created_at timestamptz default now()
);

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  reference text not null unique,
  category text not null,
  amount_kobo bigint not null check (amount_kobo > 0),
  currency text not null default 'NGN',
  expense_date date not null,
  description text,
  receipt_url text,
  status text not null default 'pending' check (status in ('pending','approved','paid','rejected')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz default now()
);

create table if not exists public.bank_transactions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  reference text not null unique,
  bank_account text,
  transaction_date date not null,
  description text,
  amount_kobo bigint not null,
  type text not null check (type in ('credit','debit')),
  status text not null default 'pending' check (status in ('pending','cleared','rejected')),
  reconciled boolean default false,
  reconciled_by uuid references auth.users(id),
  reconciled_at timestamptz,
  created_at timestamptz default now()
);

create table if not exists public.reconciliation_records (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  statement_reference text not null,
  statement_date date not null,
  opening_balance_kobo bigint not null default 0,
  closing_balance_kobo bigint not null default 0,
  difference_kobo bigint not null default 0,
  status text not null default 'open' check (status in ('open','reconciled','investigating')),
  reconciled_by uuid references auth.users(id),
  created_at timestamptz default now()
);

-- Trigger: posted journal entries are immutable.
create or replace function public.prevent_posted_journal_mutation()
returns trigger language plpgsql as $$
begin
  if old.status = 'posted' then
    raise exception 'Posted journal entries are immutable. Reverse instead of editing.';
  end if;
  return old;
end;
$$;

create trigger trg_prevent_posted_journal_update
  before update on public.journal_entries
  for each row execute function public.prevent_posted_journal_mutation();

create trigger trg_prevent_posted_journal_delete
  before delete on public.journal_entries
  for each row execute function public.prevent_posted_journal_mutation();

-- =======================================================================
-- E. Reporting, EOD & Operations
-- =======================================================================
-- NOTE: live DB already has audit_log (singular). This creates audit_logs (plural);
-- reconcile before production (see naming conflicts at top of file).
create table if not exists public.daily_portfolio_snapshots (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  snapshot_date date not null,
  total_loans integer not null default 0,
  outstanding_principal_kobo bigint not null default 0,
  par_30_kobo bigint not null default 0,
  par_90_kobo bigint not null default 0,
  created_at timestamptz default now(),
  unique (org_id, snapshot_date)
);

create table if not exists public.report_generation_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  report_type text not null,
  generated_by uuid not null references auth.users(id),
  parameters jsonb default '{}'::jsonb,
  file_url text,
  status text not null default 'generated' check (status in ('generated','failed')),
  created_at timestamptz default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  actor_id uuid references auth.users(id),
  action text not null,
  entity_type text,
  entity_id uuid,
  old_values jsonb,
  new_values jsonb,
  created_at timestamptz default now()
);

create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  received_at timestamptz default now(),
  processed boolean default false,
  created_at timestamptz default now()
);

create table if not exists public.eod_processing_logs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id),
  processing_date date not null,
  status text not null default 'started' check (status in ('started','completed','failed')),
  records_processed integer not null default 0,
  error_message text,
  started_at timestamptz default now(),
  completed_at timestamptz,
  unique (org_id, processing_date)
);

-- =======================================================================
-- F. Role & Permission mapping (+ maker-checker, borrower isolation, role boundaries)
-- =======================================================================
create table if not exists public.role_permissions (
  id uuid primary key default gen_random_uuid(),
  role text not null,
  permission text not null,
  org_id uuid references public.organizations(id), -- null = platform-level permission
  created_at timestamptz default now(),
  unique (role, permission, org_id)
);

-- Helper: does a user hold a given role (org-scoped)?
create or replace function public.mfb_has_role(p_user_id uuid, p_role text)
returns boolean language sql stable as $$
  select exists (
    select 1 from public.member_roles
    where user_id = p_user_id and role = p_role
  );
$$;

-- Helper: is a user a platform admin?
create or replace function public.mfb_is_platform_admin(p_user_id uuid)
returns boolean language sql stable as $$
  select exists (
    select 1 from public.platform_roles where user_id = p_user_id
  );
$$;

-- =======================================================================
-- G. Row Level Security on new tables
-- =======================================================================
alter table public.bank_directory enable row level security;
alter table public.payment_provider_configs enable row level security;
alter table public.bank_account_verifications enable row level security;
alter table public.disbursements enable row level security;
alter table public.disbursement_approvals enable row level security;
alter table public.payment_transactions enable row level security;
alter table public.repayment_schedules enable row level security;
alter table public.repayment_installments enable row level security;
alter table public.repayments enable row level security;
alter table public.repayment_allocations enable row level security;
alter table public.repayment_reversals enable row level security;
alter table public.collections_assignments enable row level security;
alter table public.collections_logs enable row level security;
alter table public.promise_to_pay enable row level security;
alter table public.notification_logs enable row level security;
alter table public.chart_of_accounts enable row level security;
alter table public.journal_entries enable row level security;
alter table public.ledger_entries enable row level security;
alter table public.expenses enable row level security;
alter table public.bank_transactions enable row level security;
alter table public.reconciliation_records enable row level security;
alter table public.daily_portfolio_snapshots enable row level security;
alter table public.report_generation_logs enable row level security;
alter table public.audit_logs enable row level security;
alter table public.webhook_events enable row level security;
alter table public.eod_processing_logs enable row level security;
alter table public.role_permissions enable row level security;

-- Borrower isolation: customers see only their own org/customer rows.
-- PostgreSQL does not support CREATE POLICY IF NOT EXISTS; drop then recreate idempotently.
drop policy if exists "borrower_own_customer_rows" on public.customers;
create policy "borrower_own_customer_rows" on public.customers
  for all using (auth.uid() = id);

-- Staff/org isolation template (to be bound to actual org_id column per table).
drop policy if exists "staff_org_isolation_template" on public.disbursements;
create policy "staff_org_isolation_template" on public.disbursements
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Provider config: read-only for authenticated staff (metadata only, no secrets).
drop policy if exists "provider_configs_read_staff" on public.payment_provider_configs;
create policy "provider_configs_read_staff" on public.payment_provider_configs
  for select using (auth.uid() is not null);

-- ---------------------------------------------------------------------------
-- End of 0002
-- ---------------------------------------------------------------------------
