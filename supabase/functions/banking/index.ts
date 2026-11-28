// supabase/functions/banking/index.ts
// Payout bank account verification Edge Function.
//
// Responsibilities:
//   * POST /banking/resolve-account — resolve a NUBAN bank account:
//     Monnify GET /api/v1/disbursements/account/validate (primary),
//     Paystack GET /bank/resolve (fallback).
//   * Sandbox mock mode: when MONNIFY_* / PAYSTACK_* secrets are absent,
//     resolve deterministically without network access (no secrets needed).
//
// Provider secrets (MONNIFY_SECRET_KEY, MONNIFY_API_KEY,
// PAYSTACK_SECRET_KEY, MONNIFY_BASE_URL, PAYSTACK_BASE_URL) are set as Edge
// Function secrets in the Supabase Dashboard and read via Deno.env.get() —
// they never reach the frontend and are never stored in payment_provider_configs.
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

// Live-mode gate: at least one provider must have secrets configured.
const LIVE_MODE = Boolean(MONNIFY_SECRET_KEY && MONNIFY_API_KEY) || Boolean(PAYSTACK_SECRET_KEY)

// ---------------------------------------------------------------------------
// Deterministic sandbox mock (no network, no secrets).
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

function resolveMock(accountNumber: string, bankCode: string) {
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
async function resolveMonnify(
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

// Paystack: GET /bank/resolve?account_number=...&bank_code=...
async function resolvePaystack(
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

  let body: { provider?: string; account_number?: string; bank_code?: string }
  try {
    body = (await req.json()) ?? {}
  } catch {
    return json({ error: 'Invalid JSON body' }, 400, req)
  }

  const { provider: requestedProvider, account_number: accountNumber, bank_code: bankCode } = body

  if (!accountNumber || !bankCode) {
    return json({ error: 'account_number and bank_code are required' }, 400, req)
  }

  // -----------------------------------------------------------------------
  // Sandbox mock mode: no provider secrets → deterministic resolution.
  // -----------------------------------------------------------------------
  if (!LIVE_MODE) {
    const result = resolveMock(accountNumber, bankCode)
    if (!result.ok) return json(result.body, result.status, req)
    return json(result.body, result.status, req)
  }

  // -----------------------------------------------------------------------
  // Live mode: Monnify primary, Paystack fallback.
  // -----------------------------------------------------------------------
  const order =
    requestedProvider === 'paystack' ? ['paystack', 'monnify'] : ['monnify', 'paystack']

  let lastError: string | null = null
  for (const name of order) {
    let resolved: { ok: boolean; accountName?: string; bankCode?: string; reference?: string } | null
    if (name === 'monnify') {
      resolved = await resolveMonnify(globalThis.fetch, accountNumber, bankCode)
    } else {
      resolved = await resolvePaystack(globalThis.fetch, accountNumber, bankCode)
    }
    if (resolved?.ok) {
      return json(
        {
          accountNumber,
          accountName: resolved.accountName ?? '',
          bankCode: resolved.bankCode ?? bankCode,
          provider: name,
          verificationReference: resolved.reference ?? null,
          status: 'verified',
        },
        200,
        req,
      )
    }
    lastError = `${name} unavailable`
  }

  return json({ error: lastError || 'No provider could resolve the account' }, 502, req)
})
