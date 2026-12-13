// supabase/functions/monnify-gateway/index.ts
// Monnify sandbox gateway Edge Function.
//
// Responsibilities:
//   * Authenticate with Monnify (POST /api/v1/auth/login, Basic Auth:
//     base64(MONNIFY_API_KEY:MONNIFY_SECRET_KEY)).
//   * POST / with JSON action 'validate_account' — resolve a NUBAN account to a
//     verified account-holder name via GET /api/v2/disbursements/account/validate
//     and return the resolved accountName.
//   * POST / with JSON action 'disburse' — execute a single disbursement via
//     POST /api/v2/disbursements/single from the configured Monnify wallet
//     (amount in Naira, currency NGN, sourceAccountNumber = MONNIFY_WALLET_ACCOUNT).
//   * POST / with JSON action 'verify_bvn' — verify BVN-to-account-name match
//     via POST /api/v1/vas/bvn-details-match.
//   * POST / with JSON action 'init_repayment' — initialize a payment transaction
//     via POST /api/v1/merchant/transactions/init-transaction.
//   * POST / with JSON action 'verify_repayment' — verify a payment transaction
//     via GET /api/v2/transactions/{reference}.
//   * Monnify wraps successful responses in `responseBody` (not `response`). Every
//     helper unwraps `body?.responseBody ?? body?.response ?? body` and surfaces
//     Monnify's `responseMessage` plus the raw payload on failure — errors are
//     never swallowed into `null`.
//   * Returns structured JSON: { ok, provider: 'monnify', mode, ... } on success
//     or { ok: false, provider: 'monnify', mode, action, error, raw? } on failure.
//   * Provider secrets (MONNIFY_API_KEY, MONNIFY_SECRET_KEY,
//     MONNIFY_WALLET_ACCOUNT) are Edge Function secrets read via Deno.env.get()
//     — they never reach the frontend.
//
// CORS: the gateway always reflects the default origins
// (https://mfb-operations-platform-e6od.vercel.app, http://localhost:5173 and
// http://localhost:3000) plus any origins listed in ALLOWED_ORIGINS, and any
// *.vercel.app preview origin. Origins are reflected back to the requester;
// when ALLOWED_ORIGINS is set, listed origins are additive to the defaults,
// never a replacement — so the production Vercel origin is never dropped.

import { serve } from 'https://deno.land/std@0.223.0/http/server.ts'

const DEFAULT_ORIGINS = [
  'https://mfb-operations-platform-e6od.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000',
]

const ENV_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

// Defaults always apply; env-listed origins are additive. This guarantees the
// production Vercel origin is reflected even when ALLOWED_ORIGINS is set.
const ALLOWED_ORIGINS = [...DEFAULT_ORIGINS, ...ENV_ORIGINS]

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? ''

// Read an Edge Function secret/config and normalize it:
//   * trim surrounding whitespace/newlines
//   * strip a single pair of accidental wrapping quotes ("..." or '...')
// Secrets pasted into the Supabase Dashboard or set via `supabase secrets set`
// can arrive wrapped in quotes or with trailing whitespace, which silently
// corrupts base64(apiKey:secretKey) and makes Monnify reject the credentials.
function cleanEnv(value: string | undefined): string {
  if (!value) return ''
  let v = value.trim()
  if (v.length >= 2) {
    const first = v[0]
    const last = v[v.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      v = v.slice(1, -1).trim()
    }
  }
  return v
}

const MONNIFY_API_KEY = cleanEnv(Deno.env.get('MONNIFY_API_KEY'))
const MONNIFY_SECRET_KEY = cleanEnv(Deno.env.get('MONNIFY_SECRET_KEY'))
const MONNIFY_CONTRACT_CODE = cleanEnv(Deno.env.get('MONNIFY_CONTRACT_CODE'))
const MONNIFY_BASE_URL = cleanEnv(Deno.env.get('MONNIFY_BASE_URL')) || 'https://sandbox.monnify.com'
const MONNIFY_WALLET_ACCOUNT = cleanEnv(Deno.env.get('MONNIFY_WALLET_ACCOUNT')) || '3982632897'

// Derived from the configured base URL so callers can tell sandbox from live.
const GATEWAY_MODE = /sandbox/i.test(MONNIFY_BASE_URL) ? 'sandbox' : 'live'
const PROVIDER = 'monnify'

// Verify a Supabase session token directly against the Auth API using raw
// fetch. This avoids loading @supabase/supabase-js via esm.sh at boot — if
// that remote module is unreachable or fails to evaluate, the whole function
// fails with BOOT_ERROR (including OPTIONS preflight requests). Raw fetch has
// no such top-level dependency, so the gateway always boots and CORS preflight
// can answer 200 immediately.
async function getSupabaseUser(
  accessToken: string,
  req: Request,
): Promise<{ user: any | null; error: string | null }> {
  if (!SUPABASE_URL) return { user: null, error: 'SUPABASE_URL is not configured' }
  try {
    // Send `apikey` only when a valid key is configured. `SUPABASE_SERVICE_ROLE_KEY`
    // must be set manually as an Edge Function secret (it is not auto-injected), so
    // fall back to `SUPABASE_ANON_KEY` (auto-injected) and finally to the `apikey`
    // header forwarded by the caller — an empty `apikey` header causes Supabase's
    // API gateway to reject the request with 401 even when the bearer token is valid.
    const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` }
    let apikey = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY
    if (!apikey) apikey = req.headers.get('apikey') ?? ''
    if (apikey) headers['apikey'] = apikey
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers })
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok) {
      return {
        user: null,
        error: body?.error?.description || `Supabase auth failed (${res.status} ${res.statusText})`,
      }
    }
    // Supabase /auth/v1/user returns the user object at the root
    // ({ id, email, ... }), not nested under body.user or body.data/user.
    const user = body?.id ? body : (body?.user ?? body?.data?.user ?? null)
    if (!user || !Boolean(user?.id)) {
      return { user: null, error: 'Supabase auth response missing user' }
    }
    return { user, error: null }
  } catch (err: any) {
    return { user: null, error: err?.message || 'Supabase auth request failed' }
  }
}

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') ?? ''
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Max-Age': '86400',
  }
  if (origin && (ALLOWED_ORIGINS.includes(origin) || origin.endsWith('.vercel.app'))) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Vary'] = 'Origin'
  }
  return headers
}

function json(data: unknown, status = 200, request?: Request): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders(request ?? new Request('https://example.org')),
    },
  })
}

function monnifyHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
}

// Monnify wraps successful responses in `responseBody` (not `response`).
function unwrapMonnify(body: any): any {
  return body?.responseBody ?? body?.response ?? body ?? {}
}

// Map Monnify's raw transaction payment status to a canonical value the portal
// can rely on: 'success' / 'failed' / 'pending'. Monnify may report a paid
// transaction as 'PAID' (or 'SUCCESS'), which is not the 'success' the
// frontend verifies against, so normalization prevents a real payment from
// being reported as a verification failure.
function normalizePaymentStatus(status: string | null): string | null {
  if (!status) return null
  const s = String(status).trim().toLowerCase()
  if (s === 'success' || s === 'paid' || s === 'successful' || s === 'completed') {
    return 'success'
  }
  if (s === 'failed' || s === 'fail' || s === 'declined' || s === 'reversed') {
    return 'failed'
  }
  if (s === 'pending' || s === 'initiated' || s === 'processing') {
    return 'pending'
  }
  return s
}

// Safe, secret-free diagnostics for a failed Monnify auth attempt.
// Includes presence, prefix, length and target URL only — never secret values.
function monnifyAuthDiagnostic(): Record<string, unknown> {
  return {
    baseUrl: MONNIFY_BASE_URL || 'https://sandbox.monnify.com (default)',
    mode: GATEWAY_MODE,
    apiKeyPresent: !!MONNIFY_API_KEY,
    apiKeyPrefix: MONNIFY_API_KEY ? `${MONNIFY_API_KEY.slice(0, 8)}…` : null,
    apiKeyLength: MONNIFY_API_KEY.length,
    secretKeyPresent: !!MONNIFY_SECRET_KEY,
    secretKeyLength: MONNIFY_SECRET_KEY.length,
  }
}

// Monnify authentication: Basic auth over apiKey:secretKey.
async function monnifyAccessToken(
  fetch: typeof globalThis.fetch,
): Promise<{
  token: string | null
  error?: string
  diagnostic?: Record<string, unknown>
  raw?: any
}> {
  if (!MONNIFY_API_KEY || !MONNIFY_SECRET_KEY) {
    return { token: null, error: 'Missing MONNIFY_API_KEY or MONNIFY_SECRET_KEY', diagnostic: monnifyAuthDiagnostic() }
  }
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${MONNIFY_API_KEY}:${MONNIFY_SECRET_KEY}`)}`,
        'Content-Type': 'application/json',
      },
    })
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      return {
        token: null,
        error: body?.responseMessage || `Monnify auth failed (${res.status})`,
        diagnostic: monnifyAuthDiagnostic(),
        raw: body,
      }
    }
    const data = unwrapMonnify(body)
    const token = data.accessToken ?? data.access_token ?? body.accessToken ?? null
    return token
      ? { token }
      : { token: null, error: 'Monnify auth response missing accessToken', diagnostic: monnifyAuthDiagnostic() }
  } catch (err: any) {
    return {
      token: null,
      error: err?.message || 'Monnify auth network error',
      diagnostic: monnifyAuthDiagnostic(),
    }
  }
}

// GET /api/v2/disbursements/account/validate?accountNumber=...&bankCode=...
async function validateAccount(
  fetch: typeof globalThis.fetch,
  accountNumber: string,
  bankCode: string,
): Promise<{ ok: boolean; accountName?: string; reference?: string; raw?: unknown; error?: string; diagnostic?: Record<string, unknown> }> {
  const auth = await monnifyAccessToken(fetch)
  if (!auth.token) return { ok: false, error: auth.error, diagnostic: auth.diagnostic }
  try {
    const res = await fetch(
      `${MONNIFY_BASE_URL}/api/v2/disbursements/account/validate?accountNumber=${encodeURIComponent(accountNumber)}&bankCode=${encodeURIComponent(bankCode)}`,
      { method: 'GET', headers: monnifyHeaders(auth.token) },
    )
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      return {
        ok: false,
        error: body?.responseMessage || `Account validation failed (${res.status})`,
        raw: body,
      }
    }
    const data = unwrapMonnify(body)
    return {
      ok: true,
      accountName: data.accountName ?? data.account_name ?? null,
      reference: data.reference ?? data.validationReference ?? null,
      raw: body,
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Account validation request failed' }
  }
}

// POST /api/v2/disbursements/single
async function monnifyDisburse(
  fetch: typeof globalThis.fetch,
  params: {
    amount: number
    reference: string
    narration: string
    destinationBankCode: string
    destinationAccountNumber: string
    destinationAccountName: string
  },
): Promise<{ ok: boolean; reference?: string; status?: string; raw?: unknown; error?: string; diagnostic?: Record<string, unknown> }> {
  if (!MONNIFY_WALLET_ACCOUNT) return { ok: false, error: 'MONNIFY_WALLET_ACCOUNT is not configured' }
  const auth = await monnifyAccessToken(fetch)
  if (!auth.token) return { ok: false, error: auth.error, diagnostic: auth.diagnostic }
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v2/disbursements/single`, {
      method: 'POST',
      headers: monnifyHeaders(auth.token),
      body: JSON.stringify({
        amount: params.amount, // NGN in Naira (not kobo)
        reference: params.reference,
        narration: params.narration,
        destinationBankCode: params.destinationBankCode,
        destinationAccountNumber: params.destinationAccountNumber,
        destinationAccountName: params.destinationAccountName, // mandatory in Monnify v2
        currency: 'NGN',
        sourceAccountNumber: MONNIFY_WALLET_ACCOUNT,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      return {
        ok: false,
        error: body?.responseMessage || `Disbursement failed (${res.status})`,
        raw: body,
      }
    }
    const data = unwrapMonnify(body)
    return {
      ok: true,
      reference: data.reference ?? params.reference,
      status: data.status ?? 'pending',
      raw: body,
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Disbursement request failed' }
  }
}

// POST /api/v2/disbursements/single/validate-otp — authorize a PENDING_AUTHORIZATION
// disbursement with the OTP Monnify emailed to the registered email address.
async function monnifyValidateOtp(
  fetch: typeof globalThis.fetch,
  params: { reference: string; authorizationCode: string },
): Promise<{ ok: boolean; reference?: string; status?: string; raw?: unknown; error?: string; diagnostic?: Record<string, unknown> }> {
  const auth = await monnifyAccessToken(fetch)
  if (!auth.token) return { ok: false, error: auth.error, diagnostic: auth.diagnostic }
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v2/disbursements/single/validate-otp`, {
      method: 'POST',
      headers: monnifyHeaders(auth.token),
      body: JSON.stringify({
        reference: params.reference,
        authorizationCode: params.authorizationCode,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      return {
        ok: false,
        error: body?.responseMessage || `OTP validation failed (${res.status})`,
        raw: body,
      }
    }
    const data = unwrapMonnify(body)
    return {
      ok: true,
      reference: data.reference ?? params.reference,
      status: data.status ?? null,
      raw: body,
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'OTP validation request failed' }
  }
}

// POST /api/v2/disbursements/single/resend-otp — request a new OTP for a pending disbursement.
async function monnifyResendOtp(
  fetch: typeof globalThis.fetch,
  params: { reference: string },
): Promise<{ ok: boolean; reference?: string; status?: string; raw?: unknown; error?: string; diagnostic?: Record<string, unknown> }> {
  const auth = await monnifyAccessToken(fetch)
  if (!auth.token) return { ok: false, error: auth.error, diagnostic: auth.diagnostic }
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v2/disbursements/single/resend-otp`, {
      method: 'POST',
      headers: monnifyHeaders(auth.token),
      body: JSON.stringify({ reference: params.reference }),
    })
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      return {
        ok: false,
        error: body?.responseMessage || `OTP resend failed (${res.status})`,
        raw: body,
      }
    }
    const data = unwrapMonnify(body)
    return {
      ok: true,
      reference: data.reference ?? params.reference,
      status: data.status ?? null,
      raw: body,
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'OTP resend request failed' }
  }
}

// GET /api/v2/disbursements/single/summary?reference=... — re-sync a disbursement's status.
async function monnifyTransferSummary(
  fetch: typeof globalThis.fetch,
  reference: string,
): Promise<{ ok: boolean; reference?: string; status?: string; amount?: number; raw?: unknown; error?: string; diagnostic?: Record<string, unknown> }> {
  const auth = await monnifyAccessToken(fetch)
  if (!auth.token) return { ok: false, error: auth.error, diagnostic: auth.diagnostic }
  try {
    const res = await fetch(
      `${MONNIFY_BASE_URL}/api/v2/disbursements/single/summary?reference=${encodeURIComponent(reference)}`,
      { method: 'GET', headers: monnifyHeaders(auth.token) },
    )
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      return {
        ok: false,
        error: body?.responseMessage || `Transfer summary failed (${res.status})`,
        raw: body,
      }
    }
    const data = unwrapMonnify(body)
    return {
      ok: true,
      reference: data.reference ?? reference,
      status: data.status ?? data.paymentStatus ?? null,
      amount: data.amountPaid ?? data.amount ?? null,
      raw: body,
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Transfer summary request failed' }
  }
}

// POST /api/v1/vas/bvn-details-match
async function monnifyVerifyBvn(
  fetch: typeof globalThis.fetch,
  params: {
    bvn: string
    accountNumber: string
    bankCode: string
    accountName: string
  },
): Promise<{ ok: boolean; matched?: boolean; reference?: string; raw?: unknown; error?: string; diagnostic?: Record<string, unknown> }> {
  const auth = await monnifyAccessToken(fetch)
  if (!auth.token) return { ok: false, error: auth.error, diagnostic: auth.diagnostic }
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v1/vas/bvn-details-match`, {
      method: 'POST',
      headers: monnifyHeaders(auth.token),
      body: JSON.stringify({
        bvn: params.bvn,
        account_number: params.accountNumber,
        bank_code: params.bankCode,
        account_name: params.accountName,
      }),
    })
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      return {
        ok: false,
        error: body?.responseMessage || `BVN check failed (${res.status})`,
        raw: body,
      }
    }
    const data = unwrapMonnify(body)
    return {
      ok: true,
      matched: data.matched ?? data.isMatch ?? null,
      reference: data.reference ?? data.validationReference ?? null,
      raw: body,
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'BVN check request failed' }
  }
}

// POST /api/v1/merchant/transactions/init-transaction
async function monnifyInitTransaction(
  fetch: typeof globalThis.fetch,
  params: {
    amount: number
    customerEmail: string
    customerName: string
    paymentReference: string
    paymentDescription: string
    contractCode?: string
    redirectUrl?: string
  },
): Promise<{ ok: boolean; paymentReference?: string; checkoutUrl?: string; raw?: unknown; error?: string; diagnostic?: Record<string, unknown> }> {
  // Fall back to the Edge Function secret so init-transaction never lacks a
  // contract code (Monnify rejects null contractCode / currencyCode).
  const contractCode = params.contractCode ?? MONNIFY_CONTRACT_CODE
  if (!contractCode) return { ok: false, error: 'MONNIFY_CONTRACT_CODE is not configured' }
  const auth = await monnifyAccessToken(fetch)
  if (!auth.token) return { ok: false, error: auth.error, diagnostic: auth.diagnostic }
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v1/merchant/transactions/init-transaction`, {
      method: 'POST',
      headers: monnifyHeaders(auth.token),
      body: JSON.stringify({
        amount: Math.round(params.amount), // NGN
        customerName: params.customerName ?? 'Borrower',
        customerEmail: params.customerEmail ?? '',
        paymentReference: params.paymentReference ?? `REPAY-${crypto.randomUUID()}`,
        paymentDescription: params.paymentDescription ?? `Repayment ${params.paymentReference ?? ''}`,
        currencyCode: 'NGN',
        contractCode,
        ...(params.redirectUrl ? { redirectUrl: params.redirectUrl } : {}),
        incomeSplit: [
          {
            entityId: MONNIFY_WALLET_ACCOUNT,
            entityType: 'WALLET',
            splitRatio: 100,
          },
        ],
      }),
    })
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      return {
        ok: false,
        error: body?.responseMessage || `Init transaction failed (${res.status})`,
        responseMessage: body?.responseMessage ?? null,
        raw: body,
      }
    }
    const data = unwrapMonnify(body)
    return {
      ok: true,
      paymentReference: data.paymentReference ?? params.paymentReference,
      transactionReference: data.transactionReference ?? null,
      checkoutUrl: data.checkoutUrl ?? data.checkout_url ?? null,
      raw: body,
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Init transaction request failed' }
  }
}

// GET /api/v2/transactions/{reference}
// Works with Monnify's own transactionReference (MNFY|...). Falls back to the
// v1 merchant transactions query endpoint (which accepts the merchant
// paymentReference, REPAY-...) when the v2 lookup returns 404.
async function monnifyVerifyTransaction(
  fetch: typeof globalThis.fetch,
  reference: string,
): Promise<{
  ok: boolean
  status?: string
  amount?: number
  transactionReference?: string
  paymentReference?: string
  httpStatus?: number
  raw?: unknown
  error?: string
  diagnostic?: Record<string, unknown>
}> {
  const auth = await monnifyAccessToken(fetch)
  if (!auth.token) return { ok: false, error: auth.error, diagnostic: auth.diagnostic }

  // ------------------------------------------------------------------
  // 1. v2 transactions endpoint — accepts Monnify transactionReference (MNFY|...)
  // ------------------------------------------------------------------
  let v2Res: Response | null = null
  let v2Body: any = null
  try {
    v2Res = await fetch(
      `${MONNIFY_BASE_URL}/api/v2/transactions/${encodeURIComponent(reference)}`,
      { method: 'GET', headers: monnifyHeaders(auth.token) },
    )
    v2Body = (await v2Res.json().catch(() => ({}))) as any
    if (v2Res.ok && v2Body?.requestSuccessful !== false) {
      const data = unwrapMonnify(v2Body)
      return {
        ok: true,
        status: normalizePaymentStatus(data.paymentStatus ?? data.status),
        amount: data.amountPaid ?? data.amount ?? null,
        transactionReference: data.transactionReference ?? null,
        paymentReference: data.paymentReference ?? null,
        raw: v2Body,
      }
    }
  } catch (err: any) {
    console.error(
      `monnify-gateway verify_repayment v2 lookup failed for reference ${reference}:`,
      err?.message || err,
    )
  }

  // If v2 returned a non-404 error, surface it rather than falling through.
  if (v2Res && v2Res.status !== 404) {
    return {
      ok: false,
      error: v2Body?.responseMessage || `Verify transaction failed (${v2Res.status})`,
      httpStatus: v2Res.status,
      raw: v2Body,
      diagnostic: { status: v2Res.status, reference },
    }
  }

  // ------------------------------------------------------------------
  // 2. v1 merchant transactions query endpoint — accepts paymentReference (REPAY-...)
  // ------------------------------------------------------------------
  try {
    const res = await fetch(
      `${MONNIFY_BASE_URL}/api/v1/merchant/transactions/query?paymentReference=${encodeURIComponent(reference)}`,
      { method: 'GET', headers: monnifyHeaders(auth.token) },
    )
    const body = (await res.json().catch(() => ({}))) as any
    if (!res.ok || body?.requestSuccessful === false) {
      console.error(
        `monnify-gateway verify_repayment v1 query failed for paymentReference ${reference}:`,
        {
          httpStatus: res.status,
          statusText: res.statusText,
          responseMessage: body?.responseMessage,
          requestSuccessful: body?.requestSuccessful,
          body,
        },
      )
      return {
        ok: false,
        error: body?.responseMessage || `Transaction query failed (${res.status})`,
        httpStatus: res.status,
        raw: body,
        diagnostic: { status: res.status, paymentReference: reference },
      }
    }
    const data = unwrapMonnify(body)
    return {
      ok: true,
      status: normalizePaymentStatus(data.paymentStatus ?? data.status),
      amount: data.amountPaid ?? data.amount ?? null,
      transactionReference: data.transactionReference ?? null,
      paymentReference: data.paymentReference ?? null,
      raw: body,
    }
  } catch (err: any) {
    console.error(
      `monnify-gateway verify_repayment v1 query request failed for paymentReference ${reference}:`,
      err?.message || err,
    )
    return { ok: false, error: err?.message || 'Transaction query request failed' }
  }
}

serve(async (req) => {
  // CORS preflight: always 200 OK with the full CORS header set so browsers
  // never reject the preflight on status or on missing headers.
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: corsHeaders(req) })
  }
  if (req.method !== 'POST' && req.method !== 'GET') {
    return json({ ok: false, provider: PROVIDER, mode: GATEWAY_MODE, error: 'Method not allowed' }, 405, req)
  }

  // Authenticate the caller via the session token forwarded by the frontend.
  const authHeader = req.headers.get('authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) {
    return json({ ok: false, provider: PROVIDER, mode: GATEWAY_MODE, error: 'Authentication required' }, 401, req)
  }
  const accessToken = authHeader.slice('Bearer '.length)

  const url = new URL(req.url)

  // POST bodies carry JSON; GET requests (e.g. verify_transfer) pass params in
  // the query string. Every action accepts `action` either way.
  let body: {
    action?: string
    account_number?: string
    bank_code?: string
    amount?: number
    reference?: string
    narration?: string
    destinationBankCode?: string
    destinationAccountNumber?: string
    destinationAccountName?: string
    bvn?: string
    account_name?: string
    customer_email?: string
    customer_name?: string
    payment_reference?: string
    payment_description?: string
    transaction_reference?: string
    authorizationCode?: string
    otp?: string
  } = {}
  if (req.method === 'POST') {
    try {
      body = (await req.json()) ?? {}
    } catch {
      return json({ ok: false, provider: PROVIDER, mode: GATEWAY_MODE, error: 'Invalid JSON body' }, 400, req)
    }
  }

  const { action: bodyAction } = body
  const action = bodyAction ?? url.searchParams.get('action') ?? undefined
  if (!action) {
    return json(
      {
        ok: false,
        provider: PROVIDER,
        mode: GATEWAY_MODE,
        action,
        error: "action is required ('validate_account', 'disburse', 'verify_bvn', 'init_repayment', 'verify_repayment', 'validate_otp', 'resend_otp' or 'verify_transfer')",
      },
      400,
      req,
    )
  }

  if (!MONNIFY_API_KEY || !MONNIFY_SECRET_KEY) {
    return json(
      {
        ok: false,
        provider: PROVIDER,
        mode: GATEWAY_MODE,
        action,
        error: 'Monnify is not configured on this project.',
        diagnostic: monnifyAuthDiagnostic(),
      },
      400,
      req,
    )
  }

  try {
    // Verify the caller's identity.
    const { user, error: userError } = await getSupabaseUser(accessToken, req)
    if (userError || !user) {
      return json(
        {
          ok: false,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action,
          error: 'Authentication failed',
          reason: userError ?? 'Supabase returned no user',
        },
        401,
        req,
      )
    }

    if (action === 'validate_account') {
      const { account_number: accountNumber, bank_code: bankCode } = body
      if (!accountNumber || !bankCode) {
        return json({ ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'account_number and bank_code are required' }, 400, req)
      }
      const result = await validateAccount(globalThis.fetch, accountNumber, bankCode)
      if (!result.ok) {
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: result.error || 'Monnify could not validate the account.',
            ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
            raw: result.raw,
          },
          502,
          req,
        )
      }
      return json(
        {
          ok: true,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action: 'validate_account',
          accountName: result.accountName,
          accountNumber,
          bankCode,
          reference: result.reference ?? null,
          raw: result.raw,
        },
        200,
        req,
      )
    }

    if (action === 'disburse') {
      const {
        amount,
        reference,
        narration,
        destinationBankCode,
        destinationAccountNumber,
        destinationAccountName,
      } = body
      if (!amount || amount <= 0) {
        return json({ ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'A positive amount is required' }, 400, req)
      }
      if (!reference || !destinationBankCode || !destinationAccountNumber || !destinationAccountName) {
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: 'reference, destinationBankCode, destinationAccountNumber and destinationAccountName are required',
          },
          400,
          req,
        )
      }
      const result = await monnifyDisburse(globalThis.fetch, {
        amount: Math.round(amount),
        reference,
        narration: narration ?? `Disbursement ${reference}`,
        destinationBankCode,
        destinationAccountNumber,
        destinationAccountName,
      })
      if (!result.ok) {
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: result.error || 'Monnify could not execute the disbursement.',
            ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
            raw: result.raw,
          },
          502,
          req,
        )
      }
      const status = String(result.status ?? '')
      const transferReference = result.reference ?? reference
      // Sandbox 2FA gate: Monnify emails an OTP to the registered email and the
      // transfer lands in PENDING_AUTHORIZATION. Return 200 (with the plain
      // string transfer reference) so the frontend can present the OTP entry UI
      // instead of treating the pending transfer as a gateway failure. The loan
      // must not move to active_loan until Monnify confirms SUCCESS/COMPLETED.
      if (status === 'PENDING_AUTHORIZATION') {
        return json(
          {
            ok: true,
            success: true,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action: 'disburse',
            status: 'PENDING_AUTHORIZATION',
            transferReference,
            message: 'OTP sent to registered Monnify email. Enter OTP below to complete disbursement.',
            raw: result.raw,
          },
          200,
          req,
        )
      }
      return json(
        {
          ok: true,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action: 'disburse',
          transferReference,
          status: status === '' ? 'pending' : status,
          raw: result.raw,
        },
        200,
        req,
      )
    }

    if (action === 'verify_bvn') {
      const { bvn, account_number: accountNumber, bank_code: bankCode, account_name: accountName } = body
      if (!bvn || !accountNumber || !bankCode || !accountName) {
        return json(
          { ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'bvn, account_number, bank_code and account_name are required' },
          400,
          req,
        )
      }
      const result = await monnifyVerifyBvn(globalThis.fetch, { bvn, accountNumber, bankCode, accountName })
      if (!result.ok) {
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: result.error || 'Monnify could not verify BVN details.',
            ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
            raw: result.raw,
          },
          502,
          req,
        )
      }
      return json(
        {
          ok: true,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action: 'verify_bvn',
          matched: result.matched ?? null,
          reference: result.reference ?? null,
          raw: result.raw,
        },
        200,
        req,
      )
    }

    if (action === 'init_repayment') {
      const { amount, customer_email: bodyCustomerEmail, customer_name: bodyCustomerName, payment_reference: paymentReference, payment_description: paymentDescription } = body
      if (!amount || amount <= 0) {
        return json({ ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'A positive amount is required' }, 400, req)
      }
      // Fall back to the authenticated user's profile so Monnify never receives
      // null customer fields: name falls back to the email prefix, then 'Borrower'.
      const userEmail = user?.email ?? ''
      const customerEmail = bodyCustomerEmail || userEmail || ''
      const nameFromEmail = customerEmail ? customerEmail.split('@')[0] : ''
      const customerName = bodyCustomerName || (nameFromEmail ? nameFromEmail : 'Borrower')
      if (!customerEmail || !customerName || !paymentReference) {
        return json(
          { ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'customer_email, customer_name and payment_reference are required' },
          400,
          req,
        )
      }
      // Monnify redirects the borrower back to the loans page after payment.
      const origin = req.headers.get('Origin') ?? ''
      const redirectUrl = origin ? `${origin.replace(/\/+$/, '')}/borrower/loans` : undefined
      const result = await monnifyInitTransaction(globalThis.fetch, {
        amount: Math.round(amount),
        customerEmail,
        customerName,
        paymentReference,
        paymentDescription: paymentDescription ?? `Repayment ${paymentReference}`,
        redirectUrl,
      })
      if (!result.ok) {
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: result.error || 'Monnify could not initialize the repayment transaction.',
            responseMessage: result.raw?.responseMessage ?? null,
            ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
            raw: result.raw,
          },
          502,
          req,
        )
      }
      return json(
        {
          ok: true,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action: 'init_repayment',
          paymentReference: result.paymentReference ?? paymentReference,
          transactionReference: result.transactionReference ?? null,
          checkoutUrl: result.checkoutUrl ?? null,
          raw: result.raw,
        },
        200,
        req,
      )
    }

    if (action === 'verify_repayment') {
      const { transaction_reference: transactionReference, payment_reference: paymentReference } = body
      const primary = transactionReference ?? paymentReference
      if (!primary) {
        return json(
          { ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'transaction_reference or payment_reference is required' },
          400,
          req,
        )
      }
      const result = await monnifyVerifyTransaction(globalThis.fetch, primary)
      if (!result.ok) {
        // Monnify's GET /api/v2/transactions/{reference} accepts either the
        // merchant paymentReference (REPAY-...) or Monnify's own
        // transactionReference (MNFY|...). If the primary reference did not
        // match, try the other reference before giving up.
        let alternate: string | null = null
        if (paymentReference && primary !== paymentReference) alternate = paymentReference
        else if (transactionReference && primary !== transactionReference) alternate = transactionReference

        if (alternate) {
          const fallback = await monnifyVerifyTransaction(globalThis.fetch, alternate)
          if (fallback.ok) {
            return json(
              {
                ok: true,
                provider: PROVIDER,
                mode: GATEWAY_MODE,
                action,
                transactionReference: fallback.transactionReference ?? alternate,
                paymentReference: fallback.paymentReference ?? null,
                status: fallback.status ?? null,
                amount: fallback.amount ?? null,
                raw: fallback.raw,
              },
              200,
              req,
            )
          }
        }

        console.error(
          `monnify-gateway verify_repayment failed for reference ${primary}${alternate ? ` (also tried ${alternate})` : ''}:`,
          { error: result.error, httpStatus: result.httpStatus, diagnostic: result.diagnostic, raw: result.raw },
        )
        const status = result.httpStatus ?? 502
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: result.error || 'Monnify could not verify the transaction.',
            ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
            raw: result.raw,
          },
          status === 404 ? 404 : 502,
          req,
        )
      }
      return json(
        {
          ok: true,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action: 'verify_repayment',
          transactionReference: result.transactionReference ?? primary,
          paymentReference: result.paymentReference ?? null,
          status: result.status ?? null,
          amount: result.amount ?? null,
          raw: result.raw,
        },
        200,
        req,
      )
    }

    if (action === 'validate_otp') {
      const { reference, authorizationCode: authorizationCode = body.otp } = body
      if (!reference || !authorizationCode) {
        return json(
          { ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'reference and authorizationCode (OTP) are required' },
          400,
          req,
        )
      }
      const result = await monnifyValidateOtp(globalThis.fetch, { reference, authorizationCode })
      if (!result.ok) {
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: result.error || 'Monnify could not validate the OTP.',
            ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
            raw: result.raw,
          },
          502,
          req,
        )
      }
      return json(
        {
          ok: true,
          success: true,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action: 'validate_otp',
          reference: result.reference ?? reference,
          status: result.status ?? null,
          raw: result.raw,
        },
        200,
        req,
      )
    }

    if (action === 'resend_otp') {
      const { reference } = body
      if (!reference) {
        return json(
          { ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'reference is required' },
          400,
          req,
        )
      }
      const result = await monnifyResendOtp(globalThis.fetch, { reference })
      if (!result.ok) {
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: result.error || 'Monnify could not resend the OTP.',
            ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
            raw: result.raw,
          },
          502,
          req,
        )
      }
      return json(
        {
          ok: true,
          success: true,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action: 'resend_otp',
          reference: result.reference ?? reference,
          status: result.status ?? null,
          raw: result.raw,
        },
        200,
        req,
      )
    }

    if (action === 'verify_transfer') {
      const reference = body.reference ?? url.searchParams.get('reference') ?? undefined
      if (!reference) {
        return json(
          { ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: 'reference is required' },
          400,
          req,
        )
      }
      const result = await monnifyTransferSummary(globalThis.fetch, reference)
      if (!result.ok) {
        return json(
          {
            ok: false,
            provider: PROVIDER,
            mode: GATEWAY_MODE,
            action,
            error: result.error || 'Monnify could not verify the transfer.',
            ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
            raw: result.raw,
          },
          502,
          req,
        )
      }
      return json(
        {
          ok: true,
          provider: PROVIDER,
          mode: GATEWAY_MODE,
          action: 'verify_transfer',
          reference,
          status: result.status ?? null,
          amount: result.amount ?? null,
          raw: result.raw,
        },
        200,
        req,
      )
    }

    return json(
      { ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: "Unknown action (use 'validate_account', 'disburse', 'verify_bvn', 'init_repayment', 'verify_repayment', 'validate_otp', 'resend_otp' or 'verify_transfer')" },
      400,
      req,
    )
  } catch (err: any) {
    console.error(
      `monnify-gateway unhandled error for action ${action ?? '(none)'}:`,
      err?.message || err,
      { reference: body?.transaction_reference ?? body?.payment_reference },
    )
    return json({ ok: false, provider: PROVIDER, mode: GATEWAY_MODE, action, error: err.message || 'Gateway request failed.' }, 500, req)
  }
})
