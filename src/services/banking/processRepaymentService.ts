// src/services/banking/processRepaymentService.ts
// Calls the process-repayment Edge Function (server-side) to record a borrower
// repayment against a loan account. Requires an authenticated session.
//
// Test-mode fallback: the process-repayment Edge Function is not deployed on
// the live project (ddplmqbamnegfkseikei), so a network failure ("Failed to
// fetch", HTTP 404) falls back to writing the repayment directly to Supabase:
//   1. insert a repayment record (repayments)
//   2. waterfall the amount across unpaid repayment_schedule instalments
//      (oldest first; uses the live amount_due / amount_paid columns)
//   3. decrement loan_accounts.amount_outstanding_kobo / increment total_paid_kobo
//   4. log the repayment to audit_trail
// All writes are org-scoped and idempotent on idempotency_key.
import { supabase } from '@/lib/supabase'

export interface ProcessRepaymentParams {
  loanAccountId?: string
  applicationId?: string
  amountKobo: number
  reference: string
  idempotencyKey?: string
  paymentMethod?: string
}

export interface ProcessRepaymentResult {
  loanAccountId: string
  amountKobo: number
  reference: string
  idempotencyKey: string
  provider: string
  status: string
  newBalanceKobo: number
  /** Outstanding balance read back from loan_accounts (Naira), not a client-side computation. */
  newOutstandingBalance: number
  message: string
}

const NOW = () => new Date().toISOString()

function isNetworkFailure(err: any): boolean {
  const message = (err?.message ?? String(err ?? '')).toLowerCase()
  return (
    err instanceof TypeError ||
    /failed to fetch/.test(message) ||
    /404/.test(message) ||
    /unexpected end of json input/.test(message) || // HTML 404 body parsed as JSON
    /edge function/.test(message)
  )
}

async function testModeFallback(
  params: ProcessRepaymentParams,
  userId: string,
): Promise<ProcessRepaymentResult> {
  const { loanAccountId, applicationId, reference, idempotencyKey, paymentMethod } = params
  // Normalize to whole kobo so bigint columns never receive a float.
  const amountKobo = Math.round(params.amountKobo)
  const key = idempotencyKey ?? `repay-${reference}`
  const now = NOW()

  if (!loanAccountId) throw new Error('Repayment failed: no loan account specified.')

  // Resolve the loan account + organisation so all writes stay org-scoped.
  const { data: account, error: acctErr } = await supabase
    .from('loan_accounts')
    .select('id, org_id, amount_outstanding_kobo, total_paid_kobo')
    .eq('id', loanAccountId)
    .maybeSingle()
  if (acctErr || !account) {
    throw new Error('Repayment failed: loan account not found or not visible to you.')
  }
  const orgId = account.org_id

  // Idempotency: a repayment with this key was already recorded.
  const { data: existing } = await supabase
    .from('repayments')
    .select('id, repayment_ref, amount, amount_kobo, status, created_at')
    .eq('idempotency_key', key)
    .maybeSingle()
  if (existing) {
    return {
      loanAccountId,
      amountKobo: Number(existing.amount_kobo ?? Math.round(Number(existing.amount ?? 0) * 100)),
      reference: existing.repayment_ref ?? reference,
      idempotencyKey: key,
      provider: 'test_mode',
      status: existing.status ?? 'settled',
      newBalanceKobo: Number(account.amount_outstanding_kobo ?? 0),
      newOutstandingBalance: Number(account.amount_outstanding_kobo ?? 0) / 100,
      message: 'Repayment already recorded (idempotent retry — no duplicate written).',
    }
  }

  // amountKobo is in kobo; repayments.amount is Naira and repayments.amount_kobo is kobo.
  const amountNgn = amountKobo / 100

  // 1. Insert the repayment record. Live repayments columns:
  //    repayment_ref, org_id, loan_account_id, payment_date, amount (Naira),
  //    amount_kobo (kobo), method, recorded_by, idempotency_key, note, status,
  //    created_at, updated_at.
  const { data: repayment, error: repayErr } = await supabase
    .from('repayments')
    .insert({
      repayment_ref: reference,
      org_id: orgId,
      loan_account_id: loanAccountId,
      payment_date: now,
      // amount is Naira (numeric column) — round to 2 dp to avoid float noise.
      amount: Math.round(amountNgn * 100) / 100,
      amount_kobo: Math.round(amountNgn * 100),
      method: paymentMethod ?? 'bank_transfer',
      recorded_by: userId,
      idempotency_key: key,
      note: 'Recorded in test mode (process-repayment Edge Function not deployed).',
      status: 'settled',
      created_at: now,
      updated_at: now,
    })
    .select('id')
    .single()
  if (repayErr) throw new Error(`Repayment record insert failed: ${repayErr.message}`)

  // 2. Waterfall the payment across unpaid instalments (oldest first).
  //    `amount_paid` is GENERATED ALWAYS (= principal_paid + interest_paid +
  //    fee_paid), so it must never appear in an `.update(...)` payload. The
  //    payment is instead waterfalled against principal_paid, interest_paid
  //    and fee_paid (principal first, then interest, then fee). PostgREST
  //    does not support SQL `as` aliases inside `.select(...)`, so columns
  //    are read directly from each row.
  let instalments: {
    id: string
    due: number
    paid: number
    principalDue: number
    principalPaid: number
    interestDue: number
    interestPaid: number
    feeDue: number
    feePaid: number
  }[] = []
  const { data: rows, error: schedErr } = await supabase
    .from('repayment_schedule')
    .select('id, instalment_no, amount_due, principal_due, interest_due, fee_due, principal_paid, interest_paid, fee_paid, status')
    .eq('loan_account_id', loanAccountId)
    .order('instalment_no', { ascending: true })
  if (schedErr) throw new Error(`Repayment schedule load failed: ${schedErr.message}`)
  instalments = (rows ?? []).map((r: any) => ({
    id: r.id,
    due: Number(r.amount_due ?? 0),
    paid: Number(r.principal_paid ?? 0) + Number(r.interest_paid ?? 0) + Number(r.fee_paid ?? 0),
    principalDue: Number(r.principal_due ?? 0),
    principalPaid: Number(r.principal_paid ?? 0),
    interestDue: Number(r.interest_due ?? 0),
    interestPaid: Number(r.interest_paid ?? 0),
    feeDue: Number(r.fee_due ?? 0),
    feePaid: Number(r.fee_paid ?? 0),
  }))

  let remaining = amountKobo
  for (const inst of instalments) {
    if (remaining <= 0) break
    const payable = Math.max(0, inst.due - inst.paid)
    if (payable <= 0) continue
    const pay = Math.min(remaining, payable)

    // Waterfall `pay` across the instalment's unpaid components (principal,
    // then interest, then fee) so the GENERATED ALWAYS amount_paid stays
    // consistent (= principal_paid + interest_paid + fee_paid). Each component
    // is clamped so its persisted value can never exceed *_due or drop below 0,
    // keeping repayment_schedule rows valid under repayment_schedule_check.
    const principalOutstanding = Math.max(0, inst.principalDue - inst.principalPaid)
    const interestOutstanding = Math.max(0, inst.interestDue - inst.interestPaid)
    const feeOutstanding = Math.max(0, inst.feeDue - inst.feePaid)

    const addPrincipal = Math.min(pay, principalOutstanding)
    const addInterest = Math.min(pay - addPrincipal, interestOutstanding)
    const addFee = pay - addPrincipal - addInterest // remainder; <= feeOutstanding since pay <= payable

    const nextPrincipalPaid = Math.min(inst.principalDue, Math.max(0, inst.principalPaid + addPrincipal))
    const nextInterestPaid = Math.min(inst.interestDue, Math.max(0, inst.interestPaid + addInterest))
    const nextFeePaid = Math.min(inst.feeDue, Math.max(0, inst.feePaid + addFee))

    // Deduct `remaining` by exactly the deltas actually applied to the row, so
    // funds are never pushed past a component's *_due column.
    const applied =
      (nextPrincipalPaid - inst.principalPaid) +
      (nextInterestPaid - inst.interestPaid) +
      (nextFeePaid - inst.feePaid)

    const { error: updErr } = await supabase
      .from('repayment_schedule')
      .update({
        principal_paid: Math.round(nextPrincipalPaid),
        interest_paid: Math.round(nextInterestPaid),
        fee_paid: Math.round(nextFeePaid),
        status: inst.paid + applied >= inst.due ? 'paid' : 'partially_paid',
      })
      .eq('id', inst.id)
    if (updErr) throw new Error(`Instalment update failed: ${updErr.message}`)
    remaining -= applied
  }

  // 3. Update loan account totals (borrower-facing balance).
  //    The full repayment reduces the outstanding balance (clamped at 0) and
  //    increases total_paid even when every instalment is already paid and the
  //    whole amount is unallocated against the schedule (`remaining > 0`).
  const paidTotal = amountKobo
  const newOutstanding = Math.max(0, Math.round(Number(account.amount_outstanding_kobo ?? 0) - paidTotal))
  const newTotalPaid = Math.round(Number(account.total_paid_kobo ?? 0) + paidTotal)
  const { error: loanErr } = await supabase
    .from('loan_accounts')
    .update({
      amount_outstanding_kobo: newOutstanding,
      total_paid_kobo: newTotalPaid,
      updated_at: now,
    })
    .eq('id', loanAccountId)
  if (loanErr) throw new Error(`Loan account update failed: ${loanErr.message}`)

  // Read back the persisted outstanding balance so the confirmation message
  // reflects the real database value rather than a client-side computation.
  const { data: refreshedAccount } = await supabase
    .from('loan_accounts')
    .select('amount_outstanding_kobo')
    .eq('id', loanAccountId)
    .maybeSingle()
  const outstandingKobo = Number(refreshedAccount?.amount_outstanding_kobo ?? newOutstanding)

  // 4. Audit trail. audit_trail columns: org_id, application_id, action,
  //    actor_id, details, created_at.
  //    Best-effort: a repayment must never fail because audit logging hit an
  //    RLS/permissions error after repayment_schedule and loan_accounts were updated.
  try {
    await supabase.from('audit_trail').insert({
      org_id: orgId,
      application_id: applicationId ?? null,
      action: 'repayment_recorded_test_mode',
      actor_id: userId,
      details: {
        loan_account_id: loanAccountId,
        amount_kobo: amountKobo,
        reference,
        idempotency_key: key,
        payment_method: paymentMethod ?? 'bank_transfer',
        new_balance_kobo: outstandingKobo,
        paid_total_kobo: paidTotal,
      },
      created_at: now,
    })
  } catch (auditErr) {
    console.error('Audit trail insert failed (non-blocking):', auditErr)
  }

  return {
    loanAccountId,
    amountKobo,
    reference,
    idempotencyKey: key,
    provider: 'test_mode',
    status: remaining > 0 ? 'processing' : 'settled',
    newBalanceKobo: outstandingKobo,
    newOutstandingBalance: outstandingKobo / 100,
    message: remaining > 0
      ? `Repayment of ₦${(amountKobo / 100).toFixed(2)} recorded; ₦${(paidTotal / 100).toFixed(2)} applied to the loan balance; ₦${(remaining / 100).toFixed(2)} unallocated against the schedule. New outstanding balance: ₦${(outstandingKobo / 100).toFixed(2)}.`
      : `Repayment of ₦${(amountKobo / 100).toFixed(2)} recorded in test mode. New outstanding balance: ₦${(outstandingKobo / 100).toFixed(2)}.`,
  }
}

export async function processRepayment(
  params: ProcessRepaymentParams,
): Promise<ProcessRepaymentResult> {
  const { loanAccountId, applicationId, amountKobo, reference, idempotencyKey, paymentMethod } = params

  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to process repayment.')
  }

  const edgeFunctionUrl =
    `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/process-repayment`

  try {
    const res = await fetch(edgeFunctionUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        loan_account_id: loanAccountId ?? undefined,
        application_id: applicationId ?? undefined,
        amount_kobo: amountKobo,
        reference,
        idempotency_key: idempotencyKey ?? `repay-${reference}`,
        payment_method: paymentMethod ?? 'bank_transfer',
      }),
    })

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
      throw new Error(err.error || err.message || `Repayment failed (HTTP ${res.status})`)
    }

    return (await res.json()) as ProcessRepaymentResult
  } catch (err: any) {
    // Edge Function not deployed / unreachable → test-mode direct Supabase writes.
    if (isNetworkFailure(err)) {
      return testModeFallback(params, session.user.id)
    }
    throw err
  }
}
