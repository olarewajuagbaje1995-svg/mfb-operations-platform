// src/services/banking/processRepaymentService.ts
// Calls the process-repayment Edge Function (server-side) to record a borrower
// repayment against a loan account. Requires an authenticated session.
//
// Test-mode fallback: the process-repayment Edge Function is not deployed on
// the live project (ddplmqbamnegfkseikei), so a network failure ("Failed to
// fetch", HTTP 404) falls back to writing the repayment directly to Supabase:
//   1. insert a repayment record (repayments, status 'settled')
//   2. the DB trigger trg_apply_repayment_to_schedule waterfalls the amount
//      across unpaid repayment_schedule instalments (oldest first); the client
//      must NOT PATCH repayment_schedule — it collides with the trigger and
//      can fail with check constraint violation 23514
//   3. re-query repayment_schedule for the post-trigger instalment state
//      (paid = principal_paid + interest_paid + fee_paid) for allocation
//      reporting
//   4. decrement loan_accounts.amount_outstanding_kobo / increment total_paid_kobo
//   5. log the repayment to audit_trail
// All writes are org-scoped and idempotent on idempotency_key.
import { supabase } from '@/lib/supabase'
import { env } from '@/lib/env'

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

export interface InitRepaymentParams {
  amountKobo: number
  customerEmail: string
  customerName: string
  paymentReference: string
  paymentDescription?: string
}

export interface InitRepaymentResult {
  ok: boolean
  provider: string
  mode: string
  action: string
  paymentReference: string
  transactionReference: string | null
  checkoutUrl: string | null
  raw?: unknown
}

export interface VerifyRepaymentParams {
  transactionReference: string
}

export interface VerifyRepaymentResult {
  ok: boolean
  provider: string
  mode: string
  action: string
  transactionReference: string
  status: string | null
  amount: number | null
  raw?: unknown
}

const NOW = () => new Date().toISOString()

// repayment methods allowed by the repayments_method_check constraint:
// ['simulated_cash', 'simulated_transfer', 'virtual_account', 'bank_transfer', 'card', 'online', 'test_sandbox']
function normalizePaymentMethod(method: string | undefined): string {
  const m = (method ?? '').trim().toLowerCase()
  switch (m) {
    case 'monnify':
    case 'monnify_checkout':
    case 'online_provider':
    case 'online':
      return 'online'
    case 'card':
    case 'credit_card':
    case 'debit_card':
      return 'card'
    case 'bank_transfer':
    case 'transfer':
    case 'virtual_account':
      return 'bank_transfer'
    case 'simulated_cash':
    case 'simulated_transfer':
    case 'test_sandbox':
      return m
    default:
      return 'online'
  }
}

const MONNIFY_GATEWAY_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/monnify-gateway`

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
  const key = (() => {
    const k = (idempotencyKey ?? `repay-${reference}`).trim()
    if (k.length < 16) return `repay-${reference}`
    if (k.length > 80) return k.slice(0, 80)
    return k
  })()
  const now = NOW()

  if (!loanAccountId) throw new Error('Repayment failed: no loan account specified.')

  // Resolve the loan account + organisation so all writes stay org-scoped.
  // Prefer an exact id match, but fall back to matching by application_id so a
  // repayment against an active_loan application still lands on its loan
  // account (the active loan may be exposed as an application rather than a
  // visible loan_account row).
  let { data: account, error: acctErr } = await supabase
    .from('loan_accounts')
    .select('id, org_id, amount_outstanding_kobo, total_paid_kobo')
    .eq('id', loanAccountId)
    .maybeSingle()
  if ((!account || acctErr) && applicationId) {
    ;({ data: account, error: acctErr } = await supabase
      .from('loan_accounts')
      .select('id, org_id, amount_outstanding_kobo, total_paid_kobo')
      .eq('application_id', applicationId)
      .maybeSingle())
  }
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
      method: normalizePaymentMethod(paymentMethod),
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

  // 2. Re-query repayment_schedule for the post-trigger instalment state.
  //    The DB trigger trg_apply_repayment_to_schedule already waterfalled the
  //    settled repayment across the schedule's component columns
  //    (principal_paid, interest_paid, fee_paid) and status, so the client
  //    must NOT PATCH repayment_schedule here — a concurrent client update
  //    can collide with the trigger and fail with check constraint 23514.
  //    `amount_paid` is GENERATED ALWAYS (= principal_paid + interest_paid +
  //    fee_paid), so `paid` is computed from the component columns.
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

  // Amount allocated to instalments by the trigger; anything left over is
  // unallocated against the schedule (held server-side, never discarded here).
  const allocatedKobo = instalments.reduce((sum, inst) => sum + inst.paid, 0)
  const remaining = Math.max(0, amountKobo - allocatedKobo)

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
        payment_method: normalizePaymentMethod(paymentMethod),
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
        payment_method: normalizePaymentMethod(paymentMethod),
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

/**
 * Initialize a Monnify payment transaction for a borrower repayment.
 * Returns a checkout URL that the borrower should be redirected to complete payment.
 */
export async function initRepayment(
  params: InitRepaymentParams,
): Promise<InitRepaymentResult> {
  let { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    // The access token may have expired — refresh it from the stored refresh
    // token so the gateway call always carries a valid bearer token.
    const { data: refreshed } = await supabase.auth.refreshSession().catch(() => ({ data: null }))
    session = refreshed?.session ?? null
  }
  if (!session?.access_token) {
    throw new Error('Authentication required to initialize repayment.')
  }

  // Never send null customer fields to the gateway: fall back to the session
  // user's email, then to the email prefix / 'Borrower' for the name.
  const sessionEmail = session.user?.email ?? ''
  const customerEmail = params.customerEmail || sessionEmail || ''
  const customerName = params.customerName || (customerEmail ? customerEmail.split('@')[0] : '') || 'Borrower'

  const res = await fetch(MONNIFY_GATEWAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
      apikey: env.supabasePublishableKey,
    },
    body: JSON.stringify({
      action: 'init_repayment',
      amount: Math.round(params.amountKobo / 100), // kobo → Naira
      customer_email: customerEmail,
      customer_name: customerName,
      payment_reference: params.paymentReference,
      payment_description: params.paymentDescription ?? `Loan repayment ${params.paymentReference}`,
    }),
  })

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `Init repayment failed (HTTP ${res.status})`)
  }

  return (await res.json()) as InitRepaymentResult
}

/**
 * Verify a Monnify payment transaction after the borrower has completed payment.
 * Reads the transaction status from Monnify's /api/v2/transactions/{reference}.
 */
export async function verifyRepayment(
  params: VerifyRepaymentParams,
): Promise<VerifyRepaymentResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to verify repayment.')
  }

  const res = await fetch(MONNIFY_GATEWAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      action: 'verify_repayment',
      transaction_reference: params.transactionReference,
    }),
  })

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `Verify repayment failed (HTTP ${res.status})`)
  }

  return (await res.json()) as VerifyRepaymentResult
}
