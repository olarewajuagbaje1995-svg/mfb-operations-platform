// src/services/banking/disbursementPayoutService.ts
// Loan-officer direct payout: test/sandbox disbursement that works immediately
// without external provider keys, with a live Edge Function path that degrades
// gracefully when the function or its keys are absent.
//
// No provider secrets (MONNIFY_API_KEY, MONNIFY_SECRET_KEY, ...) ever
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
//   monnify (VITE_DISBURSEMENT_PROVIDER=monnify) — POSTs to the monnify-gateway
//           Edge Function with action 'disburse'. A gateway/network failure or a
//           PENDING_AUTHORIZATION sandbox gate falls back to simulated test mode,
//           but the fallback is surfaced via fallbackToTest / fallbackReason /
//           gatewayError / gatewayRaw instead of being silent — a hard provider
//           error (e.g. insufficient funds) throws to the officer.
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
  /** Set when live-mode disbursement fell back to simulated test mode. */
  fallbackToTest?: boolean
  /** Why the fallback happened (e.g. 'monnify_gateway_unreachable'). */
  fallbackReason?: string
  /** Monnify gateway error message when the provider rejected the disbursement. */
  gatewayError?: string
  /** Raw provider payload returned with the gateway error, when available. */
  gatewayRaw?: unknown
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

/** Monnify sandbox-gateway disbursement.
 *
 * Falls back to simulated test mode when the gateway is unreachable or the
 * sandbox disbursement is pending authorization (PENDING_AUTHORIZATION). The
 * fallback is surfaced on the result (fallbackToTest / fallbackReason /
 * gatewayError / gatewayRaw) so callers can warn the officer instead of
 * presenting a simulated payout as real. A hard provider rejection (e.g.
 * insufficient funds) throws to the caller.
 */
async function runMonnifyGateway(params: DisburseLoanParams, accessToken: string): Promise<DisburseLoanResult> {
  const reference = params.idempotencyKey ?? `disb-${params.applicationId}-${Date.now()}`

  try {
    const res = await fetch(MONNIFY_GATEWAY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        action: 'disburse',
        amount: Math.round(params.amountKobo / 100), // Monnify v2 expects NGN in Naira
        reference,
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
      reference?: string
      status?: string
      error?: string
    }

    const status = String(body.status ?? '')

    // Sandbox permission/OTP gate: the disbursement cannot proceed until
    // authorized — fall back to simulated test mode and surface it.
    if (status === 'PENDING_AUTHORIZATION' || /PENDING_AUTHORIZATION/i.test(String(body.error ?? ''))) {
      console.warn(
        '[disburseLoan] Monnify gateway declined the disbursement — falling back to test/sandbox mode.',
        body.error ?? body,
      )
      const testResult = await runTestMode(params)
      return {
        ...testResult,
        fallbackToTest: true,
        fallbackReason: 'pending_authorization_in_sandbox',
        gatewayError: body.error ?? 'PENDING_AUTHORIZATION',
        gatewayRaw: body,
      }
    }

    // Any other gateway rejection is a hard provider error that surfaces to the officer.
    if (!body.ok) {
      const err = new Error(body.error || 'Monnify disbursement was not accepted.')
      ;(err as any).gatewayError = body.error
      ;(err as any).gatewayRaw = body
      throw err
    }

    return {
      mode: 'live',
      disbursementReference: body.reference ?? reference,
      status: body.status ?? 'pending',
      amountKobo: Math.round(params.amountKobo),
      beneficiaryBankCode: params.beneficiaryBankCode,
      beneficiaryAccountNumber: params.beneficiaryAccountNumber,
      beneficiaryAccountName: params.beneficiaryAccountName,
    }
  } catch (err: unknown) {
    if (isNetworkFailure(err)) {
      console.warn('[disburseLoan] Monnify gateway unreachable — falling back to test/sandbox mode.', err)
      const testResult = await runTestMode(params)
      return {
        ...testResult,
        fallbackToTest: true,
        fallbackReason: 'monnify_gateway_unreachable',
        gatewayError: err instanceof Error ? err.message : 'Monnify gateway unreachable',
        gatewayRaw: undefined,
      }
    }
    throw err
  }
}

/**
 * Disburse a loan to the customer's payout account.
 *
 * When VITE_DISBURSEMENT_PROVIDER is 'monnify', routes through the
 * monnify-gateway Edge Function (sandbox). A gateway failure or
 * PENDING_AUTHORIZATION falls back to simulated test mode, but the fallback is
 * surfaced via fallbackToTest / fallbackReason / gatewayError / gatewayRaw so
 * it is never mistaken for a real provider disbursement. Otherwise defaults to
 * test/sandbox mode (VITE_DISBURSEMENT_MODE ?? 'test') when no external
 * transfer API key / Edge Function is configured, so the officer flow works
 * immediately without credentials. Live mode calls the disbursement-payout Edge
 * Function and falls back to test mode when the function or its keys are absent.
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
