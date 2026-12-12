// src/services/banking/disbursementPayoutService.ts
// Loan-officer direct payout. Monnify is the exclusive disbursement rail:
//
//   monnify (VITE_DISBURSEMENT_PROVIDER=monnify) — POSTs to the monnify-gateway
//           Edge Function with action 'disburse'. Monnify's response is final:
//           PENDING_AUTHORIZATION means Monnify emailed an OTP to the registered
//           email and the officer must authorize inside this portal (see the
//           validate_otp/resend_otp actions); any gateway or network failure
//           throws the real Monnify error — there is no simulated test-mode
//           fallback, and a failed disbursement never moves the loan to
//           active_loan.
//   test  (VITE_DISBURSEMENT_MODE ?? 'test' with any other provider) — calls the
//           simulate_disbursement RPC (no network, no secrets), then transitions
//           the linked application to 'active_loan' as best effort.
//   live  — POSTs to /functions/v1/disbursement-payout with the session token;
//           on network failure (404 / "Failed to fetch" / function absent) the
//           officer flow keeps working via test mode. A hard provider error
//           surfaces to the officer.
//
// No provider secrets (MONNIFY_API_KEY, MONNIFY_SECRET_KEY, ...) ever
// live in the frontend — those are Edge Function secrets only.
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
  disbursementReference: string   // plain string transfer reference (never an object)
  status: string           // 'simulated' / 'active_loan' (test) or provider status (live)
  amountKobo: number
  beneficiaryBankCode: string
  beneficiaryAccountNumber: string
  beneficiaryAccountName: string
  transitioned?: boolean   // whether the application status moved to active_loan
  transitionError?: string
  /** Plain-string Monnify transfer reference (responseBody.reference), set by the Monnify gateway. */
  monnifyReference?: string
  /** True when Monnify returned PENDING_AUTHORIZATION: the officer must enter the
   *  emailed OTP in the portal before the loan can move to active_loan. */
  pendingAuthorization?: boolean
}

const DISBURSEMENT_MODE = (import.meta.env.VITE_DISBURSEMENT_MODE ?? 'test') as PayoutMode
const DISBURSEMENT_PROVIDER = (import.meta.env.VITE_DISBURSEMENT_PROVIDER ?? '') as string
const DISBURSEMENT_FUNCTION_URL =
  `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/disbursement-payout`
const MONNIFY_GATEWAY_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/monnify-gateway`

const USE_MONNIFY_GATEWAY = DISBURSEMENT_PROVIDER === 'monnify'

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

/** Monnify gateway disbursement — Monnify is the exclusive rail. No simulated
 * test-mode fallback: a gateway/network failure throws the real error so the
 * officer sees it, and the loan never moves to active_loan on failure.
 *
 * PENDING_AUTHORIZATION is returned (not thrown): Monnify has emailed an OTP to
 * the registered email and the officer completes authorization inside this
 * portal via validate_otp.
 */
async function runMonnifyGateway(params: DisburseLoanParams, accessToken: string): Promise<DisburseLoanResult> {
  const idempotencyKey = params.idempotencyKey ?? `disb-${params.applicationId}-${Date.now()}`

  const res = await fetch(MONNIFY_GATEWAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      action: 'disburse',
      amount: Math.round(params.amountKobo / 100), // Monnify v2 expects NGN in Naira
      reference: idempotencyKey,
      narration: `Loan payout for application ${params.applicationId}`,
      destinationBankCode: params.beneficiaryBankCode,
      destinationAccountNumber: params.beneficiaryAccountNumber,
      destinationAccountName: params.beneficiaryAccountName,
    }),
  })

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `Disbursement failed (HTTP ${res.status})`)
  }

  const body = (await res.json()) as {
    ok?: boolean
    success?: boolean
    reference?: string
    status?: string
    error?: string
  }

  const status = String(body.status ?? '')
  const providerReference = body.reference ?? idempotencyKey // plain string transfer reference

  // Sandbox 2FA gate: Monnify emailed an OTP to the registered email and the
  // transfer awaits authorization. Return the pending state — the officer
  // authorizes inside this portal — never a simulated fallback.
  if (status === 'PENDING_AUTHORIZATION') {
    return {
      mode: 'live',
      status: 'PENDING_AUTHORIZATION',
      disbursementReference: providerReference,
      monnifyReference: providerReference,
      pendingAuthorization: true,
      amountKobo: Math.round(params.amountKobo),
      beneficiaryBankCode: params.beneficiaryBankCode,
      beneficiaryAccountNumber: params.beneficiaryAccountNumber,
      beneficiaryAccountName: params.beneficiaryAccountName,
    }
  }

  // Any other gateway rejection is a hard provider error that surfaces to the officer.
  if (!body.ok) {
    throw new Error(body.error || 'Monnify disbursement was not accepted.')
  }

  return {
    mode: 'live',
    disbursementReference: providerReference,
    monnifyReference: providerReference,
    status: body.status ?? 'pending',
    amountKobo: Math.round(params.amountKobo),
    beneficiaryBankCode: params.beneficiaryBankCode,
    beneficiaryAccountNumber: params.beneficiaryAccountNumber,
    beneficiaryAccountName: params.beneficiaryAccountName,
  }
}

/** Monnify OTP validation: POST validate-otp via monnify-gateway. */
export async function validateMonnifyOtp(params: {
  reference: string
  authorizationCode: string
}): Promise<{ ok: boolean; status?: string; reference?: string; error?: string }> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to authorize the disbursement — please sign in.')
  }
  const res = await fetch(MONNIFY_GATEWAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      action: 'validate_otp',
      reference: params.reference,
      authorizationCode: params.authorizationCode,
    }),
  })
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `OTP validation failed (HTTP ${res.status})`)
  }
  const body = (await res.json()) as { ok?: boolean; status?: string; reference?: string; error?: string }
  return { ok: body.ok === true, status: body.status, reference: body.reference, error: body.error }
}

/** Monnify OTP resend: POST resend-otp via monnify-gateway. */
export async function resendMonnifyOtp(params: { reference: string }): Promise<{ ok: boolean; status?: string; reference?: string; error?: string }> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to resend the OTP — please sign in.')
  }
  const res = await fetch(MONNIFY_GATEWAY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ action: 'resend_otp', reference: params.reference }),
  })
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `OTP resend failed (HTTP ${res.status})`)
  }
  const body = (await res.json()) as { ok?: boolean; status?: string; reference?: string; error?: string }
  return { ok: body.ok === true, status: body.status, reference: body.reference, error: body.error }
}

/** Monnify transfer status re-sync: GET single/summary?reference= via monnify-gateway. */
export async function verifyMonnifyTransfer(reference: string): Promise<{ ok: boolean; status?: string; amount?: number; error?: string }> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to verify the transfer — please sign in.')
  }
  const res = await fetch(
    `${MONNIFY_GATEWAY_URL}?action=verify_transfer&reference=${encodeURIComponent(reference)}`,
    {
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    },
  )
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `Transfer verification failed (HTTP ${res.status})`)
  }
  const body = (await res.json()) as { ok?: boolean; status?: string; amount?: number; error?: string }
  return { ok: body.ok === true, status: body.status, amount: body.amount, error: body.error }
}

/**
 * Disburse a loan to the customer's payout account.
 *
 * When VITE_DISBURSEMENT_PROVIDER is 'monnify', routes through the
 * monnify-gateway Edge Function (sandbox). Monnify's response is final: a
 * gateway or network failure throws the real Monnify error (no simulated
 * test-mode fallback), and PENDING_AUTHORIZATION is returned so the officer can
 * enter the emailed OTP in the portal. Otherwise defaults to test/sandbox mode
 * (VITE_DISBURSEMENT_MODE ?? 'test') when no external transfer API key / Edge
 * Function is configured, so the officer flow works immediately without
 * credentials. Live mode calls the disbursement-payout Edge Function and falls
 * back to test mode when the function or its keys are absent.
 */
export async function disburseLoan(params: DisburseLoanParams): Promise<DisburseLoanResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to disburse a loan — please sign in.')
  }

  if (USE_MONNIFY_GATEWAY) {
    return runMonnifyGateway(params, session.access_token)
  }
  if (DISBURSEMENT_MODE === 'live') {
    return runLiveMode(params)
  }
  return runTestMode(params)
}
