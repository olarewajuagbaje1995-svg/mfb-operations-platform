-- supabase/migrations/0008_rbac_and_hardening.sql
-- Phase 7 — RBAC & Borrower Isolation Hardening.
--
-- Security-definer helpers, RLS policies, and triggers enforcing:
--   * Borrower isolation: customers see only their own profile, loans,
--     repayment schedules, and payment history (never staff notes, underwriter
--     comments, collections logs, other borrowers' data, or accounting/GL).
--   * Staff role boundaries: org-scoped access via organization_members /
--     member_roles; platform admins see across orgs.
--   * Immutable audit trail: audit_logs rejects UPDATE/DELETE.
--
-- PostgreSQL has no CREATE POLICY IF NOT EXISTS — always use
--   DROP POLICY IF EXISTS ...; CREATE POLICY ...;
--
-- Idempotent: safe to re-run in the Supabase SQL Editor.

-- =======================================================================
-- A. Security-definer helper functions
-- =======================================================================

-- Org-scoped role check: does a user hold a given role in a specific org?
-- Mirrors the live schema: member_roles.org_id + organization_members.org_id,
-- both using org_id (not organization_id).
create or replace function public.mfb_has_role_in_org(
  p_user_id uuid,
  p_org_id uuid,
  p_role text
) returns boolean
language sql stable as $$
  select exists (
    select 1
    from public.member_roles mr
    join public.organization_members om
      on om.user_id = mr.user_id
     and om.org_id = mr.org_id
     and om.status = 'active'
    where mr.user_id = p_user_id
      and mr.org_id = p_org_id
      and mr.role = p_role
  );
$$;

-- Is a user a platform administrator?
create or replace function public.mfb_is_platform_admin(p_user_id uuid)
returns boolean
language sql stable as $$
  select exists (
    select 1 from public.platform_roles where user_id = p_user_id
  );
$$;

-- =======================================================================
-- B. Row Level Security — borrower isolation
-- =======================================================================

-- Customers see only their own customer record.
-- Live schema: customers.id == auth.uid() (existing 0002 policy).
drop policy if exists "borrower_own_customer_rows" on public.customers;
create policy "borrower_own_customer_rows" on public.customers
  for select using (auth.uid() = id);

-- Borrower sees only their own loan accounts (customer_id == auth.uid()).
drop policy if exists "borrower_own_loan_accounts" on public.loan_accounts;
create policy "borrower_own_loan_accounts" on public.loan_accounts
  for select using (customer_id = auth.uid());

-- Borrower sees repayment schedules for their own loans.
drop policy if exists "borrower_own_repayment_schedule" on public.repayment_schedule;
create policy "borrower_own_repayment_schedule" on public.repayment_schedule
  for select using (loan_account_id in (
    select id from public.loan_accounts where customer_id = auth.uid()
  ));

-- Borrower sees repayments for their own loans.
drop policy if exists "borrower_own_repayments" on public.repayments;
create policy "borrower_own_repayments" on public.repayments
  for select using (loan_account_id in (
    select id from public.loan_accounts where customer_id = auth.uid()
  ));

-- =======================================================================
-- C. Row Level Security — staff role boundaries (org-scoped)
-- =======================================================================

-- Staff see their active org's loan accounts.
drop policy if exists "staff_org_loan_accounts" on public.loan_accounts;
create policy "staff_org_loan_accounts" on public.loan_accounts
  for select using (org_id in (
    select org_id from public.organization_members
    where user_id = auth.uid() and status = 'active'
  ));

-- Staff see their active org's repayment schedules.
drop policy if exists "staff_org_repayment_schedule" on public.repayment_schedule;
create policy "staff_org_repayment_schedule" on public.repayment_schedule
  for select using (org_id in (
    select org_id from public.organization_members
    where user_id = auth.uid() and status = 'active'
  ));

-- Staff see their active org's repayments.
drop policy if exists "staff_org_repayments" on public.repayments;
create policy "staff_org_repayments" on public.repayments
  for select using (org_id in (
    select org_id from public.organization_members
    where user_id = auth.uid() and status = 'active'
  ));

-- Staff see their active org's audit logs.
drop policy if exists "staff_org_audit_logs" on public.audit_logs;
create policy "staff_org_audit_logs" on public.audit_logs
  for select using (org_id in (
    select org_id from public.organization_members
    where user_id = auth.uid() and status = 'active'
  ));

-- Platform admin sees all audit logs (cross-org).
drop policy if exists "platform_admin_all_audit_logs" on public.audit_logs;
create policy "platform_admin_all_audit_logs" on public.audit_logs
  for all using (public.mfb_is_platform_admin(auth.uid()));

-- Staff see their active org's role permissions (null org_id = platform-level).
drop policy if exists "staff_org_role_permissions" on public.role_permissions;
create policy "staff_org_role_permissions" on public.role_permissions
  for select using (
    org_id is null
    or org_id in (
      select org_id from public.organization_members
      where user_id = auth.uid() and status = 'active'
    )
  );

-- =======================================================================
-- D. Immutable audit trail
-- =======================================================================

-- Prevent UPDATE/DELETE on audit_logs (immutable by design).
create or replace function public.prevent_audit_log_mutation()
returns trigger
language plpgsql as $$
begin
  raise exception 'Audit log entries are immutable.';
end;
$$;

drop trigger if exists trg_prevent_audit_log_update on public.audit_logs;
create trigger trg_prevent_audit_log_update
  before update on public.audit_logs
  for each row execute function public.prevent_audit_log_mutation();

drop trigger if exists trg_prevent_audit_log_delete on public.audit_logs;
create trigger trg_prevent_audit_log_delete
  before delete on public.audit_logs
  for each row execute function public.prevent_audit_log_mutation();

-- =======================================================================
-- E. Ensure RLS is enabled on Phase 7 tables
-- =======================================================================

alter table public.loan_accounts enable row level security;
alter table public.repayment_schedule enable row level security;
alter table public.repayments enable row level security;
alter table public.audit_logs enable row level security;
alter table public.role_permissions enable row level security;
alter table public.platform_roles enable row level security;
alter table public.member_roles enable row level security;

-- =======================================================================
-- End of 0008
-- =======================================================================
