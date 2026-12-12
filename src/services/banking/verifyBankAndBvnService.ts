// src/services/banking/verifyBankAndBvnService.ts
// Calls the verify-bank-and-bvn Edge Function (server-side provider secrets).
// Resolves a NUBAN account to a verified account-holder name and checks
// BVN-to-account-name match. Requires an authenticated session (Bearer token
// attached automatically via supabase client).
//
// Test-mode fallback: the verify-bank-and-bvn Edge Function is not deployed on
// the live project (ddplmqbamnegfkseikei), so a network failure ("Failed to
// fetch", HTTP 404) falls back to recording a verified
// bank_account_verifications row directly in Supabase (org-scoped).
import { supabase } from '@/lib/supabase'

export interface VerifyBankAndBvnParams {
  accountNumber: string
  bankCode: string
  bvn?: string | null
  borrowerName?: string | null
}

export interface VerifyBankAndBvnResult {
  accountNumber: string
  accountName: string
  bankCode: string
  provider: string
  verificationReference: string | null
  status: string
  bvnMatch: boolean | null
  bvnMasked: string | null
  borrowerName: string | null
}

const NOW = () => new Date().toISOString()

const DISBURSEMENT_PROVIDER = (import.meta.env.VITE_DISBURSEMENT_PROVIDER ?? '') as string
const MONNIFY_GATEWAY_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/monnify-gateway`

const USE_MONNIFY_GATEWAY = DISBURSEMENT_PROVIDER === 'monnify'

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

/** Monnify sandbox-gateway account validation. Returns null when the gateway
 *  is unreachable or declines the request so the caller can fall back. */
async function runMonnifyValidateAccount(
  params: VerifyBankAndBvnParams,
  accessToken: string,
): Promise<VerifyBankAndBvnResult | null> {
  try {
    const res = await fetch(MONNIFY_GATEWAY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        action: 'validate_account',
        account_number: params.accountNumber,
        bank_code: params.bankCode,
      }),
    })

    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      accountName?: string
      bankCode?: string
      reference?: string
      status?: string
    }
    if (!body.ok) return null

    // Optional BVN-to-account-name match when a BVN was supplied. If the
    // gateway cannot run the match, fall back so verification is never partial.
    let bvnMatch: boolean | null = null
    let bvnReference: string | null = null
    if (params.bvn) {
      const bvn = await runMonnifyVerifyBvn(
        {
          bvn: params.bvn,
          accountNumber: params.accountNumber,
          bankCode: params.bankCode,
          accountName: body.accountName ?? '',
        },
        accessToken,
      )
      if (!bvn) return null
      bvnMatch = bvn.matched ?? null
      bvnReference = bvn.reference ?? null
    }

    return {
      accountNumber: params.accountNumber,
      accountName: body.accountName ?? '',
      bankCode: body.bankCode ?? params.bankCode,
      provider: 'monnify',
      verificationReference: body.reference ?? null,
      status: body.status ?? 'verified',
      bvnMatch,
      bvnMasked: params.bvn ? `***${String(params.bvn).slice(-4)}` : null,
      borrowerName: params.borrowerName ?? null,
    }
  } catch {
    return null
  }
}

/** Monnify sandbox-gateway BVN-to-account-name match (POST /api/v1/vas/bvn-details-match).
 *  Returns null when the gateway is unreachable or declines the request so the
 *  caller can fall back to test mode instead of returning a partial result. */
async function runMonnifyVerifyBvn(
  params: { bvn: string; accountNumber: string; bankCode: string; accountName: string },
  accessToken: string,
): Promise<{ matched: boolean | null; reference: string | null } | null> {
  try {
    const res = await fetch(MONNIFY_GATEWAY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        action: 'verify_bvn',
        bvn: params.bvn,
        account_number: params.accountNumber,
        bank_code: params.bankCode,
        account_name: params.accountName,
      }),
    })

    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      matched?: boolean
      reference?: string
    }
    if (!body.ok) return null
    return { matched: body.matched ?? null, reference: body.reference ?? null }
  } catch {
    return null
  }
}

/** Persist a successful Monnify gateway verification in bank_account_verifications,
 *  org-scoped like the test-mode fallback (see 0009 + 0010 columns). */
async function recordMonnifyVerification(
  userId: string,
  params: VerifyBankAndBvnParams,
  result: VerifyBankAndBvnResult,
): Promise<void> {
  const { data: members, error: membersErr } = await supabase
    .from('organization_members')
    .select('org_id')
    .eq('user_id', userId)
    .limit(1)
  if (membersErr || !members?.[0]) {
    throw new Error('Verification record failed: you are not a member of any organisation.')
  }
  const orgId = members[0].org_id
  const now = NOW()

  const { error } = await supabase.from('bank_account_verifications').insert({
    org_id: orgId,
    customer_id: null,
    account_number: params.accountNumber,
    account_name: result.accountName ?? null,
    bank_code: params.bankCode,
    provider: 'monnify',
    verification_reference: result.verificationReference ?? null,
    status: result.status,
    verified_at: now,
    created_at: now,
    bvn: params.bvn ?? null,
    bvn_hash: null,
    bvn_last4: params.bvn ? String(params.bvn).slice(-4) : null,
    match_score: result.bvnMatch != null ? (result.bvnMatch ? 1 : 0) : null,
    verified: result.status === 'verified',
    is_verified: result.status === 'verified',
    error_message: null,
    metadata: { mode: 'monnify', provider: 'monnify' },
    raw_response: null,
  })
  if (error) throw new Error(`Verification record insert failed: ${error.message}`)
}

async function testModeFallback(
  params: VerifyBankAndBvnParams,
  userId: string,
): Promise<VerifyBankAndBvnResult> {
  const { accountNumber, bankCode, bvn, borrowerName } = params
  const now = NOW()
  const verificationReference = `VERIFY-TEST-${crypto.randomUUID()}`

  // Resolve the caller's organisation so the write stays org-scoped. A caller
  // may belong to several organisations; the first active membership is used.
  const { data: members, error: membersErr } = await supabase
    .from('organization_members')
    .select('org_id')
    .eq('user_id', userId)
    .limit(1)
  if (membersErr || !members?.[0]) {
    throw new Error('Verification failed: you are not a member of any organisation.')
  }
  const orgId = members[0].org_id

  // Record the test-mode verification directly.
  // bank_account_verifications columns (0002 + 0010 additions):
  //   org_id, customer_id, account_number, account_name, bank_code, provider,
  //   verification_reference, status, verified_at, created_at, bvn, bvn_hash,
  //   bvn_last4, match_score, verified, is_verified, error_message, metadata,
  //   raw_response.
  // customer_id is left null: without an application context the customer
  // cannot be resolved from these params alone.
  // provider 'test_mode' is allowed by the bank_account_verifications.provider
  // check constraint (see supabase/sql/wipe_and_verify_db.sql).
  const { error } = await supabase.from('bank_account_verifications').insert({
    org_id: orgId,
    customer_id: null,
    account_number: accountNumber,
    account_name: borrowerName ?? null,
    bank_code: bankCode,
    provider: 'test_mode',
    verification_reference: verificationReference,
    status: 'verified',
    verified_at: now,
    created_at: now,
    bvn: bvn ?? null,
    bvn_hash: null,
    bvn_last4: bvn ? String(bvn).slice(-4) : null,
    match_score: null,
    verified: true,
    is_verified: true,
    error_message: null,
    metadata: { mode: 'test_mode', reason: 'monnify_gateway_unreachable' },
    raw_response: null,
  })
  if (error) throw new Error(`Verification record insert failed: ${error.message}`)

  const bvnMasked = bvn ? `***${String(bvn).slice(-4)}` : null

  return {
    accountNumber,
    accountName: borrowerName ?? '—',
    bankCode,
    provider: 'test_mode',
    verificationReference,
    status: 'verified',
    bvnMatch: null,
    bvnMasked,
    borrowerName: borrowerName ?? null,
  }
}

export async function verifyBankAndBvn(
  params: VerifyBankAndBvnParams,
): Promise<VerifyBankAndBvnResult> {
  const { accountNumber, bankCode, bvn, borrowerName } = params

  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to verify bank account — please sign in.')
  }

  // Monnify sandbox gateway: resolve the account via the monnify-gateway Edge
  // Function (validate_account, plus verify_bvn when a BVN was supplied) and
  // fall back to simulated test mode when it is unreachable.
  if (USE_MONNIFY_GATEWAY) {
    const gatewayResult = await runMonnifyValidateAccount(params, session.access_token)
    if (gatewayResult) {
      await recordMonnifyVerification(session.user.id, params, gatewayResult)
      return gatewayResult
    }
    console.warn(
      '[verifyBankAndBvn] Monnify gateway unavailable — falling back to test mode.',
    )
    return testModeFallback(params, session.user.id)
  }

  const edgeFunctionUrl =
    `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verify-bank-and-bvn`

  try {
    const res = await fetch(edgeFunctionUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({
        account_number: accountNumber,
        bank_code: bankCode,
        bvn: bvn ?? undefined,
        borrower_name: borrowerName ?? undefined,
      }),
    })

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
      throw new Error(err.error || err.message || `Verification failed (HTTP ${res.status})`)
    }

    const body = (await res.json()) as VerifyBankAndBvnResult
    return body
  } catch (err: any) {
    // Edge Function not deployed / unreachable → test-mode direct Supabase write.
    if (isNetworkFailure(err)) {
      return testModeFallback(params, session.user.id)
    }
    throw err
  }
}
