-- supabase/migrations/0011_backfill_disbursement_mfb_2ba92d68eb.sql
-- Module 2 — Backfill disbursement, loan account & repayment schedule for
-- application MFB-2BA92D68EB (₦40,000.00 = 4,000,000 kobo).
--
-- Idempotent: safe to run in the Supabase SQL Editor.
--   * Checks for existing disbursement/loan_account/repayment_schedule rows
--     before inserting (no duplicates on re-run).
--   * Uses application MFB-2BA92D68EB and its linked customer.
--
-- Review and test-apply to a staging copy before production.

-- =======================================================================
-- 1. Backfill disbursement for MFB-2BA92D68EB (₦40,000.00 / 4,000,000 kobo)
-- =======================================================================
do $$
declare
  v_app_id uuid;
  v_customer_id uuid;
  v_org_id uuid;
  v_existing boolean;
begin
  -- Resolve the application.
  select id, customer_id, org_id into v_app_id, v_customer_id, v_org_id
  from public.loan_applications
  where reference = 'MFB-2BA92D68EB'
  limit 1;

  if not found then
    raise notice 'Application MFB-2BA92D68EB not found — skipping disbursement backfill.';
    return;
  end if;

  -- Idempotency: skip if a disbursement already exists for this application.
  select exists (
    select 1 from public.disbursements where application_id = v_app_id
  ) into v_existing;

  if not v_existing then
    insert into public.disbursements (
      reference, org_id, application_id, amount_kobo, currency, provider,
      beneficiary_bank_code, beneficiary_account_number, beneficiary_account_name,
      destination_account_name, maker_id, status, idempotency_key,
      created_at, updated_at
    )
    select
      'DISB-MFB-2BA92D68EB',
      v_org_id,
      v_app_id,
      4000000,                              -- ₦40,000.00 in kobo
      'NGN',
      'mock',
      coalesce(payout_bank_code, '057'),
      coalesce(payout_account_number, '0000000000'),
      coalesce(payout_account_name, full_name),
      coalesce(payout_account_name, full_name),
      coalesce(customer_id, auth.uid()),
      'settled',
      'disburse-MFB-2BA92D68EB',
      now(),
      now()
    from public.loan_applications
    where id = v_app_id;
  end if;

  -- =======================================================================
  -- 2. Backfill loan_accounts row if not exists.
  -- =======================================================================
  if not exists (
    select 1 from public.loan_accounts where application_id = v_app_id
  ) then
    insert into public.loan_accounts (
      application_id, customer_id, org_id, product_id, loan_ref,
      status, amount_outstanding_kobo, total_paid_kobo, disbursed_at,
      created_at, updated_at
    )
    select
      v_app_id,
      v_customer_id,
      v_org_id,
      product_id,
      'MFB-2BA92D68EB',
      'active_loan',
      4000000,                              -- ₦40,000.00 outstanding
      0,
      now(),
      now(),
      now()
    from public.loan_applications
    where id = v_app_id;
  end if;

  -- =======================================================================
  -- 3. Backfill repayment_schedule installments if not exists.
  --    4 monthly instalments of ₦10,000.00 (1,000,000 kobo) each.
  -- =======================================================================
  if not exists (
    select 1 from public.repayment_schedule where loan_account_id in (
      select id from public.loan_accounts where application_id = v_app_id
    )
  ) then
    insert into public.repayment_schedule (
      loan_account_id, instalment_no, due_date, amount_due_kobo,
      amount_paid_kobo, status, created_at, updated_at
    )
    select
      la.id,
      gs.instalment_no,
      (now() + (gs.instalment_no * interval '1 month'))::date,
      1000000,                              -- ₦10,000.00 per instalment
      0,
      'pending',
      now(),
      now()
    from public.loan_accounts la
    cross join generate_series(1, 4) as gs(instalment_no)
    where la.application_id = v_app_id;
  end if;

  -- =======================================================================
  -- 4. Audit trail entry.
  -- =======================================================================
  insert into public.audit_trail (
    org_id, application_id, action, actor_id, details, created_at
  )
  select
    v_org_id,
    v_app_id,
    'backfill_disbursement',
    coalesce(v_customer_id, auth.uid()),
    jsonb_build_object(
      'application_reference', 'MFB-2BA92D68EB',
      'amount_kobo', 4000000,
      'currency', 'NGN',
      'provider', 'mock',
      'instalments', 4,
      'instalment_amount_kobo', 1000000
    ),
    now();
end $$;

-- ---------------------------------------------------------------------------
-- End of 0011
-- ---------------------------------------------------------------------------
