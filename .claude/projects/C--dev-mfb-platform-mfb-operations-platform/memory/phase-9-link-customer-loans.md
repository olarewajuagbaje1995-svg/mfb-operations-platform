---
name: phase-9-link-customer-loans
description: Phase 9 — Link customer signup/sign-in to loan applications and accounts via link_customer_account() RPC; prevent staff session pollution on /apply
metadata:
  type: project
---

In progress: 
1. ApplyPage.tsx — check isStaffRole(), set applicant_user_id = null for staff on public /apply submissions.
2. Migration 0010 — add applicant_user_id to loan_applications, customers_kyc_status_check constraint (not_started/in_progress/complete/expired, default not_started), create link_customer_account() SECURITY DEFINER RPC, idempotent backfill for 39880762-a054-4f95-adab-bf60f14f5a23 / MFB-2BA92D68EB, RLS borrower read policies on customers/loan_applications/loan_accounts/repayment_schedule/repayments.
3. SignupPage.tsx — call link_customer_account() after signup; kyc_status 'not_started' not 'pending'.
4. LoginPage.tsx — call link_customer_account() after sign-in.
5. MyLoans.tsx — display loan_accounts + loan_applications (customer_id = auth.uid() or applicant_user_id = auth.uid()).
6. Run npm test, tsc --noEmit, npm run build; commit & push.

Related: [[phase-8-complete]] (Phase 8 done, production readiness, awaiting sign-off).