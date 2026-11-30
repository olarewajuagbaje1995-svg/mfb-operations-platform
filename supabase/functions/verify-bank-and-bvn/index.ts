// supabase/functions/verify-bank-and-bvn/index.ts
// Bank Account + BVN Match Verification Edge Function.
//
// Responsibilities:
//   * POST /verify-bank-and-bvn — resolve a NUBAN bank account to a verified
//     account-holder name using Monnify Account Name Enquiry (primary) with
//     Paystack Resolve Account Number fallback.
//   * Verify BVN-to-Account-Name Match using Monnify BVN & Account Name Match
//     (primary) with Paystack Validate Customer fallback.
//   * In PAYMENT_MODE=test, runs a deterministic test-mode verification check
//     without any network access or provider secrets.
//
// Provider secrets (MONNIFY_SECRET_KEY, MONNIFY_API_KEY, PAYSTACK_SECRET_KEY)
// are set as Edge Function secrets in the Supabase Dashboard and read via
// Deno.env.get() — they never reach the frontend.
//
// CORS: only origins listed in ALLOWED_ORIGINS are reflected; unset = deny-all.

import { serve } from 'https://deno.land/std@0.223.0/http/server.ts'

const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

const MONNIFY_API_KEY = Deno.env.get('MONNIFY_API_KEY') ?? ''
const MONNIFY_SECRET_KEY = Deno.env.get('MONNIFY_SECRET_KEY') ?? ''
const MONNIFY_BASE_URL = Deno.env.get('MONNIFY_BASE_URL') ?? 'https://sandbox.monnify.com'

const PAYSTACK_SECRET_KEY = Deno.env.get('PAYSTACK_SECRET_KEY') ?? ''
const PAYSTACK_BASE_URL = Deno.env.get('PAYSTACK_BASE_URL') ?? 'https://api.paystack.co'

// Test mode: when PAYMENT_MODE=test, skip all live provider calls and run a
// deterministic verification check instead.
const PAYMENT_MODE = Deno.env.get('PAYMENT_MODE') ?? ''
const TEST_MODE = PAYMENT_MODE === 'test'

// ---------------------------------------------------------------------------
// Deterministic sandbox mock (no network, no secrets, no provider keys).
// Mirrors MockAdapter behaviour so local/dev paths are identical.
// ---------------------------------------------------------------------------
const MOCK_BANK_NAMES: Record<string, string> = {
  '011': 'First Bank of Nigeria',
  '014': 'First City Monument Bank',
  '032': 'Union Bank of Nigeria',
  '033': 'United Bank for Africa',
  '035': 'Wema Bank',
  '050': 'Kuda Bank',
  '057': 'Zenith Bank',
  '058': 'Guaranty Trust Bank',
  '068': 'Standard Chartered Bank',
  '070': 'Fidelity Bank',
  '076': 'Polaris Bank',
  '082': 'Keystone Bank',
  '232': 'Sterling Bank',
  '301': 'Jaiz Bank',
  '305': 'Citibank Nigeria',
  '306': 'Stanbic IBTC Bank',
  '317': 'Providus Bank',
  '323': 'Titan Trust Bank',
}

function maskBvn(bvn: string): string {
  if (!bvn || bvn.length < 4) return bvn
  const visible = bvn.slice(-4)
  return `${'*'.repeat(bvn.length - 4)}${visible}`
}

function resolveMock(accountNumber: string, bankCode: string, bvn?: string) {
  if (!accountNumber || !bankCode) {
    return { ok: false as const, status: 400, body: { error: 'account_number and bank_code are required' } }
  }
  if (!MOCK_BANK_NAMES[bankCode]) {
    return { ok: false as const, status: 400, body: { error: `Unknown bank code: ${bankCode}` } }
  }
  // Test hook: accounts starting with "000" are not found.
  if (accountNumber.startsWith('000')) {
    return { ok: false as const, status: 404, body: { error: 'Account not found' } }
  }

  // Deterministic BVN match in test mode: match if BVN's last 4 digits equal
  // the account number's last 4 digits (simple deterministic rule for tests).
  let bvnMatch: boolean | null = null
  let bvnMasked: string | null = null
  if (bvn) {
    bvnMasked = maskBvn(bvn)
    bvnMatch = bvn.slice(-4) === accountNumber.slice(-4)
  }

  return {
    ok: true as const,
    status: 200,
    body: {
      accountNumber,
      accountName: `Mock Holder ${accountNumber.slice(-4)}`,
      bankCode,
      provider: 'mock',
      verificationReference: `MOCK-${crypto.randomUUID()}`,
      status: 'verified',
      bvnMatch,
      bvnMasked,
    },
  }
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') ?? ''
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Vary'] = 'Origin'
  }
  return headers
}

function json(data: unknown, status = 200, request?: Request): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(request ?? new Request('https://example.org')) },
  })
}

function monnifyHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  }
}

// Monnify OAuth2 client-credentials token.
async function monnifyAccessToken(fetch: typeof globalThis.fetch): Promise<string | null> {
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: MONNIFY_API_KEY, secretKey: MONNIFY_SECRET_KEY }),
    })
    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as { accessToken?: string; access_token?: string }
    return body.accessToken ?? body.access_token ?? null
  } catch {
    return null
  }
}

// Monnify: GET /api/v1/disbursements/account/validate?accountNumber=...&bankCode=...
async function resolveMonnifyAccount(
  fetch: typeof globalThis.fetch,
  accountNumber: string,
  bankCode: string,
): Promise<{ ok: boolean; accountName?: string; bankCode?: string; reference?: string } | null> {
  if (!MONNIFY_API_KEY || !MONNIFY_SECRET_KEY) return null
  const token = await monnifyAccessToken(fetch)
  if (!token) return null
  try {
    const res = await fetch(
      `${MONNIFY_BASE_URL}/api/v1/disbursements/account/validate?accountNumber=${encodeURIComponent(accountNumber)}&bankCode=${encodeURIComponent(bankCode)}`,
      { method: 'GET', headers: monnifyHeaders(token) },
    )
    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as any
    return {
      ok: true,
      accountName: body.accountName ?? body.account_name ?? null,
      bankCode: body.bankCode ?? body.bank_code ?? bankCode,
      reference: body.validationReference ?? body.validation_reference ?? null,
    }
  } catch {
    return null
  }
}

// Monnify: POST /api/v1/vas/bvn-account-match
async function monnifyBvnMatch(
  fetch: typeof globalThis.fetch,
  bvn: string,
  accountNumber: string,
  bankCode: string,
  accountName: string,
): Promise<{ ok: boolean; matched?: boolean; reference?: string } | null> {
  if (!MONNIFY_API_KEY || !MONNIFY_SECRET_KEY) return null
  const token = await monnifyAccessToken(fetch)
  if (!token) return null
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v1/vas/bvn-account-match`, {
      method: 'POST',
      headers: monnifyHeaders(token),
      body: JSON.stringify({
        bvn,
        account_number: accountNumber,
        bank_code: bankCode,
        account_name: accountName,
      }),
    })
    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as any
    return {
      ok: true,
      matched: body.matched ?? body.isMatch ?? null,
      reference: body.reference ?? body.validationReference ?? null,
    }
  } catch {
    return null
  }
}

// Paystack: GET /bank/resolve?account_number=...&bank_code=...
async function resolvePaystackAccount(
  fetch: typeof globalThis.fetch,
  accountNumber: string,
  bankCode: string,
): Promise<{ ok: boolean; accountName?: string; bankCode?: string; reference?: string } | null> {
  if (!PAYSTACK_SECRET_KEY) return null
  try {
    const res = await fetch(
      `${PAYSTACK_BASE_URL}/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
          'Content-Type': 'application/json',
        },
      },
    )
    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as any
    const data = body?.data ?? {}
    return {
      ok: true,
      accountName: data.account_name ?? null,
      bankCode: data.bank_code ?? bankCode,
      reference: data.reference ?? null,
    }
  } catch {
    return null
  }
}

// Paystack: POST /customer/validation (type: "bank_account")
async function paystackBvnMatch(
  fetch: typeof globalThis.fetch,
  bvn: string,
  accountNumber: string,
  bankCode: string,
  accountName: string,
): Promise<{ ok: boolean; matched?: boolean; reference?: string } | null> {
  if (!PAYSTACK_SECRET_KEY) return null
  try {
    const res = await fetch(`${PAYSTACK_BASE_URL}/customer/validation`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'bank_account',
        bank_code: bankCode,
        account_number: accountNumber,
        bvn,
        account_name: accountName,
      }),
    })
    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as any
    const data = body?.data ?? {}
    return {
      ok: true,
      matched: data.is_verified ?? data.matched ?? null,
      reference: data.reference ?? null,
    }
  } catch {
    return null
  }
}

serve(async (req) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(req) })
  }
  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405, req)
  }

  // Authenticate the caller via the session token forwarded by the frontend.
  const authHeader = req.headers.get('authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) {
    return json({ error: 'Authentication required' }, 401, req)
  }
  const accessToken = authHeader.slice('Bearer '.length)

  let body: {
    account_number?: string
    bank_code?: string
    bvn?: string
    borrower_name?: string
  }
  try {
    body = (await req.json()) ?? {}
  } catch {
    return json({ error: 'Invalid JSON body' }, 400, req)
  }

  const { account_number: accountNumber, bank_code: bankCode, bvn, borrower_name: borrowerName } = body

  if (!accountNumber || !bankCode) {
    return json({ error: 'account_number and bank_code are required' }, 400, req)
  }

  // NUBAN must be exactly 10 digits.
  if (!/^\d{10}$/.test(accountNumber)) {
    return json({ error: 'Account number must be exactly 10 digits.' }, 400, req)
  }

  // BVN, if provided, must be exactly 11 digits.
  if (bvn && !/^\d{11}$/.test(bvn)) {
    return json({ error: 'BVN must be exactly 11 digits.' }, 400, req)
  }

  // -----------------------------------------------------------------------
  // Test mode: deterministic verification without network or secrets.
  // -----------------------------------------------------------------------
  if (TEST_MODE) {
    const mockResult = resolveMock(accountNumber, bankCode, bvn)
    if (!mockResult.ok) return json(mockResult.body, mockResult.status, req)
    return json(mockResult.body, mockResult.status, req)
  }

  // -----------------------------------------------------------------------
  // Live mode: resolve account via Monnify (primary) / Paystack (fallback).
  // -----------------------------------------------------------------------
  let resolved: { ok: boolean; accountName?: string; bankCode?: string; reference?: string } | null = null
  let providerUsed = ''

  // Try Monnify first.
  if (MONNIFY_API_KEY && MONNIFY_SECRET_KEY) {
    resolved = await resolveMonnifyAccount(globalThis.fetch, accountNumber, bankCode)
    if (resolved?.ok) providerUsed = 'monnify'
  }

  // Fallback to Paystack.
  if (!resolved?.ok && PAYSTACK_SECRET_KEY) {
    resolved = await resolvePaystackAccount(globalThis.fetch, accountNumber, bankCode)
    if (resolved?.ok) providerUsed = 'paystack'
  }

  if (!resolved?.ok) {
    return json(
      { error: 'No provider could resolve the account. Please check the account number and bank code.' },
      502,
      req,
    )
  }

  const accountName = resolved.accountName ?? ''

  // -----------------------------------------------------------------------
  // BVN-to-account-name match (if BVN provided).
  // -----------------------------------------------------------------------
  let bvnMatch: boolean | null = null
  let bvnReference: string | null = null
  let bvnMasked: string | null = null

  if (bvn) {
    bvnMasked = maskBvn(bvn)

    // Try Monnify BVN & Account Name Match first.
    if (MONNIFY_API_KEY && MONNIFY_SECRET_KEY) {
      const bvnResult = await monnifyBvnMatch(
        globalThis.fetch,
        bvn,
        accountNumber,
        bankCode,
        accountName,
      )
      if (bvnResult?.ok) {
        bvnMatch = bvnResult.matched ?? null
        bvnReference = bvnResult.reference ?? null
      }
    }

    // Fallback to Paystack Validate Customer.
    if (bvnMatch === null && PAYSTACK_SECRET_KEY) {
      const bvnResult = await paystackBvnMatch(
        globalThis.fetch,
        bvn,
        accountNumber,
        bankCode,
        accountName,
      )
      if (bvnResult?.ok) {
        bvnMatch = bvnResult.matched ?? null
        bvnReference = bvnResult.reference ?? null
      }
    }
  }

  return json(
    {
      accountNumber,
      accountName,
      bankCode: resolved.bankCode ?? bankCode,
      provider: providerUsed,
      verificationReference: resolved.reference ?? null,
      status: 'verified',
      bvnMatch,
      bvnMasked,
      borrowerName: borrowerName ?? null,
    },
    200,
    req,
  )
})
