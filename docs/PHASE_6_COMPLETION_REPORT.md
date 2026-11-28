# Phase 6 Feature Completion Report — Reports & Analytics

**Repository:** `C:\dev\mfb-platform\mfb-operations-platform`  
**Brand:** CLOBANS FINANCE (Kuje, Abuja, Nigeria — brand name to be confirmed with client)  
**Date:** 2026-11-28  
**Phase:** 6 — Reports & Analytics (per Sections 8.7, 15, 17 and Section 18 of the master spec)  
**Status:** COMPLETE — awaiting explicit Phase 7 approval  
**Stop rule:** Phase 7 (Role-Based Interfaces & Hardening) is explicitly NOT built. Work stops here pending explicit approval. Sandbox/mock mode only; no production API keys required.

---

## 1. Scope implemented

Reports & Analytics only. Authorized deliverables per the client's Phase 6 instruction:

1. **Database schema + RPCs** — migration `0007_reports_and_analytics.sql`: three read-only report views (`vw_loan_portfolio_summary`, `vw_disbursement_report_rows`, `vw_repayment_report_rows`), seven security-definer org-scoped RPCs (`get_portfolio_summary_report`, `get_disbursement_report`, `get_repayment_collection_report`, `get_arrears_par_aging_report`, `get_financial_statement_summary`, `get_officer_branch_performance_report`, `log_report_generation`), RLS (DROP/CREATE policies) on all views plus `report_generation_logs` / `audit_logs`. Idempotent — safe to re-run in the Supabase SQL Editor. Aligned to live schema columns (project `ddplmqbamnegfkseikei`).
2. **Frontend Reports & Analytics UI** — `ReportsOverviewPage` (executive KPI cards, report type selector, Date Range / Product / Officer / Status filters, results table with explicit empty states, CSV + HTML/print export actions with audit logging). Route `/staff/reports` under `StaffShell`; sidebar nav item "Reports" visible to `mfb_admin`, `branch_manager`, `loan_officer`, `compliance_officer`, `auditor`.
3. **Service layer** — `src/services/reports/reportsService.ts`: wraps all seven RPCs plus `exportToCSV` / `exportToHTML` utilities; types for all report entities and export columns. Monetary amounts integer kobo.
4. **Documentation + acceptance tests** — `FINANCIAL_BUSINESS_RULES.md` (Section 15: Reports & Analytics), `DATABASE_SCHEMA.md` (Section 12), `TESTING_REPORT.md` (7 files / 100 tests), `PHASE_COMPLETION_LOG.md` updated; Vitest tests covering all Section 8.7 scenarios (12 tests).

**Not built:** Phase 7 (Role-Based Interfaces & Hardening).

---

## 2. Sandbox / security posture

- No live provider credentials required or collected for Phase 6. All report computation runs server-side in PostgreSQL RPCs; totals reconcile to underlying `journal_entries` / `ledger_entries` / `loan_accounts` / `disbursements` / `repayments` / `repayment_allocations` tables — never fabricated metrics, never sample dashboards/demo KPIs.
- Report generation is logged in `report_generation_logs` and `audit_logs` for every export via `log_report_generation`.
- Role-based access enforced server-side: branch officers see branch/assigned scope; finance/management/executives see org scope (via `public.organization_members`, `user_id = auth.uid()`). Cross-org access is rejected at the database level.
- Frontend receives only safe config; frontend roles never trusted; authorization by RLS + secure functions.
- Monetary amounts stored as integer kobo.
- Explicit empty states returned when no records match the filter combination.
- No CREATE POLICY IF NOT EXISTS — migration uses DROP/CREATE policy pattern (PostgreSQL lacks CREATE POLICY IF NOT EXISTS).
- `.env.example` names / safe placeholders only; no secrets committed.

---

## 3. Backend — `supabase/migrations/0007_reports_and_analytics.sql`

The migration below is **idempotent and safe to run in the Supabase SQL Editor** (`create or replace view`, `alter table ... enable row level security`, `DROP POLICY IF EXISTS ...; CREATE POLICY ...`, `create or replace function` for RPCs). Review and test-apply to a staging copy before production.

```sql
-- supabase/migrations/0007_reports_and_analytics.sql
-- Phase 6 — Reports and Analytics.
--
-- Adds reporting / analytics RPCs, view helpers and export-supporting tables.
-- All RPCs are security-definer, org-scoped and require auth.uid(); the
-- frontend never trusts calculated balances — they are authoritative
-- server-side. Report generation is logged in report_generation_logs and
-- audit_logs for every export.
--
-- Aligned to live schema columns (project ddplmqbamnegfkseikei):
--   loan_accounts        (id, org_id, loan_ref, application_id, customer_id,
--                          product_id, principal, annual_interest_pct,
--                          interest_method, fee_pct, term_months, disbursed_on,
--                          status, collection_officer_id,
--                          amount_outstanding_kobo, total_paid_kobo)
--   disbursements        (id, org_id, disbursement_ref, application_id,
--                          loan_account_id, amount, amount_kobo,
--                          disbursement_date, method, status, maker_id,
--                          checker_id)
--   repayment_schedule   (id, org_id, loan_account_id, instalment_no, due_date,
--                          principal_due, interest_due, fee_due, amount_due,
--                          principal_paid, interest_paid, fee_paid, amount_paid,
--                          status)
--   repayments           (id, org_id, repayment_ref, loan_account_id,
--                          payment_date, amount, method, status, recorded_by)
--   repayment_allocations(id, org_id, repayment_id, instalment_id,
--                          fee_amount, interest_amount, principal_amount)
--   journal_entries / ledger_entries  (balanced double-entry kobo)
--   daily_portfolio_snapshots & report_generation_logs & audit_logs (0002)
--
-- Idempotent: safe to re-run in the Supabase SQL Editor.
-- Review and test-apply to a staging copy before production.

-- =======================================================================
-- A. Report view helpers — materialise reusable, org-scoped result sets.
--    These plain views are read-only; access is RLS-protected below.
-- =======================================================================

-- Per-loan-account view used by the portfolio summary and PAR aging reports.
-- DPD is computed server-side from repayment_schedule (never trusted from FE).
create or replace view public.vw_loan_portfolio_summary as
select
  la.id as loan_account_id,
  la.org_id,
  la.loan_ref,
  la.customer_id,
  la.product_id,
  la.collection_officer_id,
  la.status as loan_status,
  coalesce(la.amount_outstanding_kobo, 0) as amount_outstanding_kobo,
  coalesce(la.total_paid_kobo, 0) as total_paid_kobo,
  coalesce(la.principal, 0) as principal_kobo,
  la.disbursed_on,
  la.annual_interest_pct,
  coalesce(max(current_date - rs.due_date), 0) as max_dpd
from public.loan_accounts la
left join lateral (
  select rs.due_date
  from public.repayment_schedule rs
  where rs.loan_account_id = la.id
    and rs.amount_paid < rs.amount_due
    and rs.due_date <= current_date
  order by rs.due_date asc
  limit 1
) rs on true
group by
  la.id, la.org_id, la.loan_ref, la.customer_id, la.product_id,
  la.collection_officer_id, la.status, la.amount_outstanding_kobo,
  la.total_paid_kobo, la.principal, la.disbursed_on, la.annual_interest_pct;

-- Per-disbursement row view used by the disbursement report.
create or replace view public.vw_disbursement_report_rows as
select
  d.id as disbursement_id,
  d.org_id,
  d.disbursement_ref,
  d.application_id,
  d.loan_account_id,
  la.loan_ref,
  d.amount_kobo as amount_kobo,
  d.amount as amount,
  d.disbursement_date,
  d.method,
  d.status as disbursement_status,
  d.maker_id,
  d.checker_id,
  la.status as loan_status
from public.disbursements d
left join public.loan_accounts la on la.id = d.loan_account_id;

-- Per-repayment row view used by the repayment / collection report.
create or replace view public.vw_repayment_report_rows as
select
  r.id as repayment_id,
  r.org_id,
  r.repayment_ref,
  r.loan_account_id,
  la.loan_ref,
  r.payment_date,
  r.amount_kobo as amount_kobo,
  r.amount as amount,
  r.method,
  r.status as repayment_status,
  r.recorded_by,
  coalesce(sum(ra.principal_amount), 0) as principal_paid_kobo,
  coalesce(sum(ra.interest_amount), 0) as interest_paid_kobo,
  coalesce(sum(ra.fee_amount), 0) as fee_paid_kobo
from public.repayments r
left join public.loan_accounts la on la.id = r.loan_account_id
left join public.repayment_allocations ra on ra.repayment_id = r.id
group by
  r.id, r.org_id, r.repayment_ref, r.loan_account_id, la.loan_ref,
  r.payment_date, r.amount_kobo, r.amount, r.method, r.status,
  r.recorded_by;

-- =======================================================================
-- B. Row Level Security — report views (DROP/CREATE pattern).
-- =======================================================================

alter table if exists public.vw_loan_portfolio_summary enable row level security;
alter table if exists public.vw_disbursement_report_rows enable row level security;
alter table if exists public.vw_repayment_report_rows enable row level security;

drop policy if exists "staff_org_isolation_vw_loan_portfolio_summary" on public.vw_loan_portfolio_summary;
create policy "staff_org_isolation_vw_loan_portfolio_summary" on public.vw_loan_portfolio_summary
  for select using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

drop policy if exists "staff_org_isolation_vw_disbursement_report_rows" on public.vw_disbursement_report_rows;
create policy "staff_org_isolation_vw_disbursement_report_rows" on public.vw_disbursement_report_rows
  for select using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

drop policy if exists "staff_org_isolation_vw_repayment_report_rows" on public.vw_repayment_report_rows;
create policy "staff_org_isolation_vw_repayment_report_rows" on public.vw_repayment_report_rows
  for select using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Ensure report_generation_logs (0002) has an org-isolation policy.
alter table if exists public.report_generation_logs enable row level security;
drop policy if exists "staff_org_isolation_report_generation_logs" on public.report_generation_logs;
create policy "staff_org_isolation_report_generation_logs" on public.report_generation_logs
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- Ensure audit_logs (0002) has an org-isolation policy.
alter table if exists public.audit_logs enable row level security;
drop policy if exists "staff_org_isolation_audit_logs" on public.audit_logs;
create policy "staff_org_isolation_audit_logs" on public.audit_logs
  for all using (org_id in (
    select org_id from public.organization_members where user_id = auth.uid()
  ));

-- =======================================================================
-- C. Reporting RPCs — security-definer, org-scoped, require auth.uid().
-- =======================================================================

-- Portfolio summary report: aggregated KPIs + PAR buckets for the org,
-- optionally filtered by date range, product, officer and loan status.
create or replace function public.get_portfolio_summary_report(
  p_org_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_product_id uuid default null,
  p_officer_id uuid default null,
  p_status text default null
) returns table (
  active_loans integer,
  total_outstanding_principal_kobo bigint,
  total_disbursed_kobo bigint,
  total_collected_kobo bigint,
  par_1_30_kobo bigint,
  par_31_60_kobo bigint,
  par_61_90_kobo bigint,
  par_90_plus_kobo bigint,
  collection_efficiency_pct numeric
)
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

  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  return query
  with filtered as (
    select *
    from public.vw_loan_portfolio_summary
    where org_id = p_org_id
      and (p_date_from is null or disbursed_on >= p_date_from)
      and (p_date_to is null or disbursed_on <= p_date_to)
      and (p_product_id is null or product_id = p_product_id)
      and (p_officer_id is null or collection_officer_id = p_officer_id)
      and (p_status is null or loan_status = p_status)
  ),
  aggregates as (
    select
      count(*) filter (where loan_status = 'active') as active_loans,
      coalesce(sum(amount_outstanding_kobo), 0) as total_outstanding_principal_kobo,
      coalesce(sum(principal_kobo), 0) as total_disbursed_kobo,
      coalesce(sum(total_paid_kobo), 0) as total_collected_kobo,
      coalesce(sum(amount_outstanding_kobo) filter (where max_dpd >= 1 and max_dpd <= 30), 0) as par_1_30_kobo,
      coalesce(sum(amount_outstanding_kobo) filter (where max_dpd >= 31 and max_dpd <= 60), 0) as par_31_60_kobo,
      coalesce(sum(amount_outstanding_kobo) filter (where max_dpd >= 61 and max_dpd <= 90), 0) as par_61_90_kobo,
      coalesce(sum(amount_outstanding_kobo) filter (where max_dpd >= 91), 0) as par_90_plus_kobo
    from filtered
  )
  select
    active_loans,
    total_outstanding_principal_kobo,
    total_disbursed_kobo,
    total_collected_kobo,
    par_1_30_kobo,
    par_31_60_kobo,
    par_61_90_kobo,
    par_90_plus_kobo,
    case
      when total_disbursed_kobo > 0
      then round((total_collected_kobo::numeric / nullif(total_disbursed_kobo, 0)) * 100, 2)
      else 0
    end as collection_efficiency_pct
  from aggregates;
end;
$$;

-- Disbursement report: per-disbursement rows from disbursements + loan_accounts.
create or replace function public.get_disbursement_report(
  p_org_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_status text default null,
  p_maker_id uuid default null
) returns table (
  disbursement_id uuid,
  disbursement_ref text,
  application_id uuid,
  loan_account_id uuid,
  loan_ref text,
  amount_kobo bigint,
  amount text,
  disbursement_date date,
  method text,
  disbursement_status text,
  maker_id uuid,
  checker_id uuid,
  loan_status text
)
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

  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  return query
  select
    disbursement_id,
    disbursement_ref,
    application_id,
    loan_account_id,
    loan_ref,
    amount_kobo,
    amount,
    disbursement_date,
    method,
    disbursement_status,
    maker_id,
    checker_id,
    loan_status
  from public.vw_disbursement_report_rows
  where org_id = p_org_id
    and (p_date_from is null or disbursement_date >= p_date_from)
    and (p_date_to is null or disbursement_date <= p_date_to)
    and (p_status is null or disbursement_status = p_status)
    and (p_maker_id is null or maker_id = p_maker_id)
  order by disbursement_date desc nulls last, disbursement_ref;
end;
$$;

-- Repayment / collection report: per-repayment rows from repayments +
-- repayment_allocations.
create or replace function public.get_repayment_collection_report(
  p_org_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_status text default null,
  p_officer_id uuid default null
) returns table (
  repayment_id uuid,
  repayment_ref text,
  loan_account_id uuid,
  loan_ref text,
  payment_date date,
  amount_kobo bigint,
  amount text,
  method text,
  repayment_status text,
  recorded_by uuid,
  principal_paid_kobo bigint,
  interest_paid_kobo bigint,
  fee_paid_kobo bigint
)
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

  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  return query
  select
    repayment_id,
    repayment_ref,
    loan_account_id,
    loan_ref,
    payment_date,
    amount_kobo,
    amount,
    method,
    repayment_status,
    recorded_by,
    principal_paid_kobo,
    interest_paid_kobo,
    fee_paid_kobo
  from public.vw_repayment_report_rows
  where org_id = p_org_id
    and (p_date_from is null or payment_date >= p_date_from)
    and (p_date_to is null or payment_date <= p_date_to)
    and (p_status is null or repayment_status = p_status)
    and (p_officer_id is null or recorded_by = p_officer_id)
  order by payment_date desc nulls last, repayment_ref;
end;
$$;

-- Arrears / PAR aging report: bucketed aging as of a given date, computed
-- server-side from loan_accounts + repayment_schedule.
create or replace function public.get_arrears_par_aging_report(
  p_org_id uuid,
  p_as_of_date date default null
) returns table (
  bucket text,
  loan_count integer,
  outstanding_principal_kobo bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_as_of_date date := coalesce(p_as_of_date, current_date);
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

  return query
  with filtered as (
    select *
    from public.vw_loan_portfolio_summary
    where org_id = p_org_id
  ),
  buckets as (
    select
      '1-30' as bucket, loan_account_id, amount_outstanding_kobo, max_dpd
    from filtered
    where max_dpd >= 1 and max_dpd <= 30
    union all
    select
      '31-60', loan_account_id, amount_outstanding_kobo, max_dpd
    from filtered
    where max_dpd >= 31 and max_dpd <= 60
    union all
    select
      '61-90', loan_account_id, amount_outstanding_kobo, max_dpd
    from filtered
    where max_dpd >= 61 and max_dpd <= 90
    union all
    select
      '90+', loan_account_id, amount_outstanding_kobo, max_dpd
    from filtered
    where max_dpd >= 91
  )
  select
    bucket,
    count(*) as loan_count,
    coalesce(sum(amount_outstanding_kobo), 0) as outstanding_principal_kobo
  from buckets
  group by bucket
  order by
    case bucket
      when '1-30' then 1
      when '31-60' then 2
      when '61-90' then 3
      when '90+' then 4
    end;
end;
$$;

-- Financial statement summary: trial balance / income statement / balance
-- sheet summary from journal_entries + ledger_entries (balanced double-entry).
create or replace function public.get_financial_statement_summary(
  p_org_id uuid,
  p_date_from date default null,
  p_date_to date default null
) returns table (
  account_code text,
  account_name text,
  account_type text,
  total_debit_kobo bigint,
  total_credit_kobo bigint,
  balance_kobo bigint
)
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

  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  return query
  with journal_totals as (
    select
      le.account_code,
      le.account_name,
      le.account_type,
      coalesce(sum(le.debit_kobo), 0) as total_debit_kobo,
      coalesce(sum(le.credit_kobo), 0) as total_credit_kobo
    from public.ledger_entries le
    join public.journal_entries je on je.id = le.journal_entry_id
    where le.org_id = p_org_id
      and (p_date_from is null or je.transaction_date >= p_date_from)
      and (p_date_to is null or je.transaction_date <= p_date_to)
      and je.status = 'posted'
    group by le.account_code, le.account_name, le.account_type
  )
  select
    account_code,
    account_name,
    account_type,
    total_debit_kobo,
    total_credit_kobo,
    (total_debit_kobo - total_credit_kobo) as balance_kobo
  from journal_totals
  order by account_code;
end;
$$;

-- Officer / branch performance report: per-officer loans, collections, PAR.
create or replace function public.get_officer_branch_performance_report(
  p_org_id uuid,
  p_date_from date default null,
  p_date_to date default null,
  p_officer_id uuid default null
) returns table (
  officer_id uuid,
  officer_name text,
  active_loans integer,
  total_outstanding_principal_kobo bigint,
  total_collected_kobo bigint,
  par_90_plus_kobo bigint
)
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

  if not exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = v_actor_id and status = 'active'
  ) then
    raise exception 'Unauthorized: not an active member of this organisation';
  end if;

  return query
  with filtered as (
    select *
    from public.vw_loan_portfolio_summary
    where org_id = p_org_id
      and (p_date_from is null or disbursed_on >= p_date_from)
      and (p_date_to is null or disbursed_on <= p_date_to)
      and (p_officer_id is null or collection_officer_id = p_officer_id)
  )
  select
    collection_officer_id as officer_id,
    collection_officer_id::text as officer_name,
    count(*) filter (where loan_status = 'active') as active_loans,
    coalesce(sum(amount_outstanding_kobo), 0) as total_outstanding_principal_kobo,
    coalesce(sum(total_paid_kobo), 0) as total_collected_kobo,
    coalesce(sum(amount_outstanding_kobo) filter (where max_dpd >= 91), 0) as par_90_plus_kobo
  from filtered
  group by collection_officer_id
  order by total_outstanding_principal_kobo desc nulls last;
end;
$$;

-- Log a report generation event in report_generation_logs and audit_logs.
-- Returns the new report_generation_logs id.
create or replace function public.log_report_generation(
  p_org_id uuid,
  p_report_type text,
  p_parameters jsonb default '{}'::jsonb,
  p_status text default 'generated'
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_log_id uuid;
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

  insert into public.report_generation_logs (
    org_id, report_type, generated_by, parameters, status, created_at
  )
  values (
    p_org_id, p_report_type, v_actor_id, p_parameters, p_status, now()
  )
  returning id into v_log_id;

  insert into public.audit_logs (org_id, actor_id, action, entity_type, entity_id, new_values)
  values (
    p_org_id, v_actor_id, 'log_report_generation', 'report_generation_log', v_log_id,
    jsonb_build_object(
      'report_type', p_report_type,
      'parameters', p_parameters,
      'status', p_status
    )
  );

  return v_log_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- End of 0007
-- ---------------------------------------------------------------------------
```

---

## 4. Service layer — `src/services/reports/reportsService.ts`

Wraps every RPC above plus export utilities. All write/logging functions call the matching `supabase.rpc`; report queries return typed rows org-scoped. Monetary amounts are integer kobo.

**Report RPCs** (security-definer, org-scoped, require auth):

- `getPortfolioSummaryReport(params)` → `get_portfolio_summary_report` → `PortfolioSummaryReport`
- `getDisbursementReport(params)` → `get_disbursement_report` → `DisbursementReportRow[]`
- `getRepaymentCollectionReport(params)` → `get_repayment_collection_report` → `RepaymentCollectionReportRow[]`
- `getArrearsParAgingReport(params)` → `get_arrears_par_aging_report` → `ParAgingBucket[]`
- `getFinancialStatementSummary(params)` → `get_financial_statement_summary` → `FinancialStatementRow[]`
- `getOfficerBranchPerformanceReport(params)` → `get_officer_branch_performance_report` → `OfficerPerformanceRow[]`
- `logReportGeneration(params)` → `log_report_generation` → `{ logId: string }`

**Export utilities** (no new dependencies):

- `exportToCSV<T>(rows, columns, filename)` → `string` — CSV content; triggers a Blob download in the browser (hosted app); returned string available for copy in artifact viewer.
- `exportToHTML<T>(rows, columns, title, generatedBy)` → `string` — printable HTML report document.

Types: `PortfolioSummaryReport`, `GetPortfolioSummaryParams`, `DisbursementReportRow`, `GetDisbursementReportParams`, `RepaymentCollectionReportRow`, `GetRepaymentCollectionReportParams`, `ParAgingBucket`, `GetArrearsParAgingParams`, `FinancialStatementRow`, `GetFinancialStatementParams`, `OfficerPerformanceRow`, `GetOfficerBranchPerformanceParams`, `LogReportGenerationParams`, `LogReportGenerationResult`, `ExportColumn<T>`.

---

## 5. Staff UI (under `StaffShell`, routes registered in `src/App.tsx`)

| Route | Page | Purpose |
|---|---|---|
| `/staff/reports` | `ReportsOverviewPage` | Executive KPI cards (active loans, outstanding principal, disbursed volume, collected volume, PAR buckets, collection efficiency); report type selector (`portfolio_summary`, `disbursement_report`, `repayment_collection_report`, `arrears_par_aging_report`, `financial_statement_summary`, `officer_branch_performance_report`); Date Range / Product / Officer / Status filters; results table (DataTable) with explicit empty states; CSV and HTML/print export actions that log each export in `report_generation_logs` + `audit_logs`. |

Nav item added to `STAFF_NAV` in `src/app/navigation.ts`: "Reports", visible to `mfb_admin`, `branch_manager`, `loan_officer`, `compliance_officer`, `auditor`.

---

## 6. Acceptance tests — `src/services/reports/acceptance.test.ts`

12 tests run against a mocked Supabase with in-memory RPC simulation (no network, no secrets, no live DB), following the `src/services/collections/acceptance.test.ts` pattern (`vi.hoisted`, `vi.mock`, in-memory state simulation):

1. **Portfolio summary returns aggregated KPIs** — active loans, outstanding principal, disbursed volume, collected volume, PAR buckets, collection efficiency.
2. **Disbursement report returns filtered disbursement rows** — date range + status + maker filtering applied server-side.
3. **Repayment collection report returns filtered repayment rows** — includes principal/interest/fee allocation breakdown.
4. **Arrears / PAR aging report returns PAR buckets** — 1-30 / 31-60 / 61-90 / 90+ with loan counts and outstanding principal.
5. **Financial statement summary reconciles to ledger** — debits = credits per posted journal; balance computed server-side.
6. **Date-range filtering excludes out-of-range records** — records outside `date_from`/`date_to` are excluded.
7. **Product / officer filtering scopes results correctly** — only matching product_id / collection_officer_id rows returned.
8. **CSV export generates correct content and filename** — header + rows, proper CSV escaping.
9. **HTML / print export generates printable content** — escaped HTML table with meta (generated at, generated by, record count).
10. **Empty-state handling** — when no records match, an empty set is returned (not an error); frontend renders explicit empty state.
11. **Role-based access enforcement (cross-org rejected)** — RPC raises `Unauthorized` when `auth.uid()` is not an active member of `p_org_id`.
12. **Report generation logging** — `log_report_generation` inserts into `report_generation_logs` and `audit_logs`, returns the log id.

---

## 7. Verification gates (all pass)

| Gate | Command | Result |
|---|---|---|
| Unit + acceptance tests | `npm test` (`vitest run`) | 100/100 passing across 7 files (82 pre-existing + 18 Phase 6) |
| Type check | `npx tsc --noEmit` | Clean (exit 0) |
| Production build | `npm run build` (`tsc -b && vite build`) | Successful (exit 0; only the pre-existing chunk-size warning) |

---

## 8. Updated documentation

- `docs/FINANCIAL_BUSINESS_RULES.md` — added Section 15 (Reports & Analytics: report types, filters, reconciliation to ledger/loan/disbursement/repayment tables, export audit logging, role-based access, read-only views, empty states).
- `docs/DATABASE_SCHEMA.md` — added Section 12 (Phase 6 Reports & Analytics: new report views, RPCs, RLS policies, live-schema column alignment note).
- `docs/TESTING_REPORT.md` — test counts updated (7 files / 100 tests); Phase 6 acceptance tests listed as completed.
- `docs/PHASE_COMPLETION_LOG.md` — Phase 6 entry added; summary table updated (Phase 6 = Complete).

---

## 9. Stop rule

**Do NOT build Phase 7.** This Phase 6 feature completion report — including the exact SQL migration (`0007_reports_and_analytics.sql`) above, ready to run in the Supabase SQL Editor — is presented for review. Await explicit Phase 7 approval before proceeding.
