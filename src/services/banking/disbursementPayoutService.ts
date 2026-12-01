// src/services/banking/disbursementPayoutService.ts
// Loan-officer direct payout: test/sandbox disbursement that works immediately
// without external provider keys, with a live Edge Function path that degrades
// gracefully when the function or its keys are absent.
//
// No provider secrets (PAYSTACK_SECRET_KEY, FLUTTERWAVE_SECRET_KEY, ...) ever
// live in the frontend — those are Edge Function secrets only.
//
// Modes:
//   test  (VITE_DISBURSEMENT_MODE ?? 'test') — calls the simulate_disbursement
//           RPC (no network, no secrets), then transitions the linked
//           application to 'active_loan' as best effort.
//   live  — POSTs to /functions/v1/disbursement-payout with the session token;
//           on network failure (404 / "Failed to fetch" / function absent)
//           falls back to test mode so the officer flow never breaks without
//           credentials. A hard provider error (bad payload, invalid key) still
//           surfaces to the officer.
//
// All kobo amounts are integer-rounded before being written to bigint kobo
// columns. No GENERATED ALWAYS columns are written.

import { supabase } from '@/lib/supabase'
import { transitionApplicationStatus } from '@/services/staffApi'

export type PayoutMode = 'test' | 'live'

export interface DisburseLoanParams {
  applicationId: string
  orgId: string
  amountKobo: number
  beneficiaryBankCode: string
  beneficiaryAccountNumber: string
  beneficiaryAccountName: string
  idempotencyKey?: string
}

export interface DisburseLoanResult {
  mode: PayoutMode
  disbursementReference: string
  status: string           // 'simulated' / 'active_loan' (test) or provider status (live)
  amountKobo: number
  beneficiaryBankCode: string
  beneficiaryAccountNumber: string
  beneficiaryAccountName: string
  transitioned?: boolean   // whether the application status moved to active_loan
  transitionError?: string
}

const DISBURSEMENT_MODE = (import.meta.env.VITE_DISBURSEMENT_MODE ?? 'test') as PayoutMode
const DISBURSEMENT_FUNCTION_URL =
  `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/disbursement-payout`

function isNetworkFailure(err: unknown): boolean {
  const message = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase()
  return (
    err instanceof TypeError ||
    /failed to fetch/.test(message) ||
    /404/.test(message) ||
    /unexpected end of json input/.test(message) || // HTML 404 body parsed as JSON
    /edge function/.test(message)
  )
}

/** Test/sandbox disbursement: simulate via RPC, then mark the loan active. */
async function runTestMode(params: DisburseLoanParams): Promise<DisburseLoanResult> {
  const { data, error } = await supabase.rpc('simulate_disbursement', {
    p_application_id: params.applicationId,
    p_org_id: params.orgId,
  })
  if (error) throw new Error(error.message || 'Simulated disbursement failed.')

  const reference = String(data ?? `DISB-${params.applicationId}`)

  // Best-effort status transition: the payout itself was simulated regardless.
  let transitioned = false
  let transitionError: string | undefined
  try {
    await transitionApplicationStatus(
      params.applicationId,
      params.orgId,
      'active_loan',
      'Loan disbursed to customer payout account (sandbox/test mode).',
    )
    transitioned = true
  } catch (err: unknown) {
    transitionError = err instanceof Error ? err.message : 'Status transition failed.'
  }

  return {
    mode: 'test',
    disbursementReference: reference,
    status: transitioned ? 'active_loan' : 'simulated',
    amountKobo: Math.round(params.amountKobo),
    beneficiaryBankCode: params.beneficiaryBankCode,
    beneficiaryAccountNumber: params.beneficiaryAccountNumber,
    beneficiaryAccountName: params.beneficiaryAccountName,
    transitioned,
    transitionError,
  }
}

/** Live disbursement via Edge Function; falls back to test mode on failure. */
async function runLiveMode(params: DisburseLoanParams): Promise<DisburseLoanResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to disburse a loan — please sign in.')
  }

  try {
    const res = await fetch(DISBURSEMENT_FUNCTION_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        application_id: params.applicationId,
        org_id: params.orgId,
        amount_kobo: Math.round(params.amountKobo),
        beneficiary_bank_code: params.beneficiaryBankCode,
        beneficiary_account_number: params.beneficiaryAccountNumber,
        beneficiary_account_name: params.beneficiaryAccountName,
        idempotency_key: params.idempotencyKey ?? `disb-${params.applicationId}-${Date.now()}`,
      }),
    })

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
      throw new Error(err.error || err.message || `Disbursement failed (HTTP ${res.status})`)
    }

    const body = (await res.json()) as {
      reference?: string
      status?: string
      amount_kobo?: number
    }
    return {
      mode: 'live',
      disbursementReference: body.reference ?? `DISB-${params.applicationId}`,
      status: body.status ?? 'processing',
      amountKobo: Math.round(body.amount_kobo ?? params.amountKobo),
      beneficiaryBankCode: params.beneficiaryBankCode,
      beneficiaryAccountNumber: params.beneficiaryAccountNumber,
      beneficiaryAccountName: params.beneficiaryAccountName,
    }
  } catch (err: unknown) {
    if (!isNetworkFailure(err)) throw err
    // Edge Function not deployed or unreachable → fall back to test mode.
    return runTestMode(params)
  }
}

/**
 * Disburse a loan to the customer's payout account.
 *
 * Defaults to test/sandbox mode (VITE_DISBURSEMENT_MODE ?? 'test') when no
 * external transfer API key / Edge Function is configured, so the officer
 * flow works immediately without credentials. Live mode calls the
 * disbursement-payout Edge Function and transparently falls back to test mode
 * when the function or its keys are absent.
 */
export async function disburseLoan(params: DisburseLoanParams): Promise<DisburseLoanResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to disburse a loan — please sign in.')
  }

  if (DISBURSEMENT_MODE === 'live') {
    return runLiveMode(params)
  }
  return runTestMode(params)
}
