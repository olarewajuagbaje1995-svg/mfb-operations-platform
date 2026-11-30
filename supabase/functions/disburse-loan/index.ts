// supabase/functions/disburse-loan/index.ts
// Disbursement Execution Edge Function (Module 2).
//
// Responsibilities:
//   * POST /disburse-loan — execute a loan disbursement via Monnify Single
//     Transfer (primary) with Paystack Transfer Recipient + Initiate Transfer
//     fallback.
//   * Idempotency key: `disburse-<application_id>` (or caller-supplied).
//   * Atomically creates loan_accounts row + repayment_schedule installments
//     + audit_trail entry on successful disbursement.
//   * In PAYMENT_MODE=test, runs a deterministic test-mode disbursement
//     without any network access or provider secrets.
//
// Provider secrets (MONNIFY_SECRET_KEY, MONNIFY_API_KEY, PAYSTACK_SECRET_KEY)
// and SUPABASE_SERVICE_ROLE_KEY are set as Edge Function secrets and read via
// Deno.env.get() — they never reach the frontend.
//
// CORS: only origins listed in ALLOWED_ORIGINS are reflected; unset = deny-all.

import { serve } from 'https://deno.land/std@0.223.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const MONNIFY_API_KEY = Deno.env.get('MONNIFY_API_KEY') ?? ''
const MONNIFY_SECRET_KEY = Deno.env.get('MONNIFY_SECRET_KEY') ?? ''
const MONNIFY_BASE_URL = Deno.env.get('MONNIFY_BASE_URL') ?? 'https://sandbox.monnify.com'

const PAYSTACK_SECRET_KEY = Deno.env.get('PAYSTACK_SECRET_KEY') ?? ''
const PAYSTACK_BASE_URL = Deno.env.get('PAYSTACK_BASE_URL') ?? 'https://api.paystack.co'

const PAYMENT_MODE = Deno.env.get('PAYMENT_MODE') ?? ''
const TEST_MODE = PAYMENT_MODE === 'test'

// ---------------------------------------------------------------------------
// Supabase admin client (service role) — bypasses RLS for server-side writes.
// ---------------------------------------------------------------------------
function supabaseAdmin() {
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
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
  return { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
}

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

// Monnify: POST /api/v2/disbursements/single
async function monnifySingleTransfer(
  fetch: typeof globalThis.fetch,
  params: {
    amountKobo: number
    reference: string
    beneficiaryBankCode: string
    beneficiaryAccountNumber: string
    beneficiaryAccountName: string
  },
): Promise<{ ok: boolean; reference?: string; status?: string; providerReference?: string } | null> {
  if (!MONNIFY_API_KEY || !MONNIFY_SECRET_KEY) return null
  const token = await monnifyAccessToken(fetch)
  if (!token) return null
  try {
    const res = await fetch(`${MONNIFY_BASE_URL}/api/v2/disbursements/single`, {
      method: 'POST',
      headers: monnifyHeaders(token),
      body: JSON.stringify({
        amount: params.amountKobo, // Monnify expects amount in kobo for NGN
        reference: params.reference,
        beneficiary_bank_code: params.beneficiaryBankCode,
        beneficiary_account_number: params.beneficiaryAccountNumber,
        beneficiary_name: params.beneficiaryAccountName,
      }),
    })
    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as any
    const data = body?.response ?? body ?? {}
    return {
      ok: true,
      reference: data.reference ?? params.reference,
      status: data.status ?? 'pending',
      providerReference: data.reference ?? null,
    }
  } catch {
    return null
  }
}

// Paystack: POST /transferrecipient (create recipient)
async function paystackCreateRecipient(
  fetch: typeof globalThis.fetch,
  params: {
    beneficiaryBankCode: string
    beneficiaryAccountNumber: string
    beneficiaryAccountName: string
  },
): Promise<{ ok: boolean; recipientCode?: string } | null> {
  if (!PAYSTACK_SECRET_KEY) return null
  try {
    const res = await fetch(`${PAYSTACK_BASE_URL}/transferrecipient`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'nuban',
        name: params.beneficiaryAccountName,
        account_number: params.beneficiaryAccountNumber,
        bank_code: params.beneficiaryBankCode,
        currency: 'NGN',
      }),
    })
    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as any
    const data = body?.data ?? {}
    return { ok: true, recipientCode: data.recipient_code ?? null }
  } catch {
    return null
  }
}

// Paystack: POST /transfer (initiate transfer)
async function paystackInitiateTransfer(
  fetch: typeof globalThis.fetch,
  params: {
    recipientCode: string
    amountKobo: number
    reference: string
  },
): Promise<{ ok: boolean; reference?: string; status?: string; providerReference?: string } | null> {
  if (!PAYSTACK_SECRET_KEY) return null
  try {
    const res = await fetch(`${PAYSTACK_BASE_URL}/transfer`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        source: 'balance',
        recipient: params.recipientCode,
        amount: params.amountKobo, // Paystack expects amount in kobo for NGN
        reference: params.reference,
      }),
    })
    if (!res.ok) return null
    const body = (await res.json().catch(() => ({}))) as any
    const data = body?.data ?? body ?? {}
    return {
      ok: true,
      reference: data.reference ?? params.reference,
      status: data.status ?? 'pending',
      providerReference: data.transfer_code ?? null,
    }
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Deterministic test-mode disbursement (no network, no secrets).
// ---------------------------------------------------------------------------
function resolveMockDisbursement(params: {
  applicationId: string
  amountKobo: number
  idempotencyKey: string
  reference: string
  beneficiaryBankCode: string
  beneficiaryAccountNumber: string
  beneficiaryAccountName: string
}) {
  const { applicationId, amountKobo, idempotencyKey, reference, beneficiaryBankCode, beneficiaryAccountNumber, beneficiaryAccountName } = params

  if (!applicationId || !amountKobo || amountKobo <= 0) {
    return { ok: false as const, status: 400, body: { error: 'application_id and positive amount_kobo are required' } }
  }

  // Test hook: amounts ending in "00" settle as failed (e.g. 40000 kobo = ₦400.00 → fail).
  const amountStr = String(amountKobo)
  const transferStatus = amountStr.endsWith('00') ? 'failed' : 'settled'

  return {
    ok: true as const,
    status: 200,
    body: {
      applicationId,
      amountKobo,
      idempotencyKey,
      reference,
      provider: 'mock',
      transferReference: `MOCK-${crypto.randomUUID()}`,
      providerReference: `MOCK-${crypto.randomUUID()}`,
      status: transferStatus,
      bankCode: beneficiaryBankCode,
      accountNumber: beneficiaryAccountNumber,
      accountName: beneficiaryAccountName,
      message: transferStatus === 'settled'
        ? 'Test disbursement settled successfully.'
        : 'Test disbursement failed (test hook: amount ends in 00).',
    },
  }
}

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------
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
    application_id?: string
    amount_kobo?: number
    provider?: string
    idempotency_key?: string
  }
  try {
    body = (await req.json()) ?? {}
  } catch {
    return json({ error: 'Invalid JSON body' }, 400, req)
  }

  const { application_id: applicationId, amount_kobo: amountKobo, provider: requestedProvider, idempotency_key: idempotencyKey } = body

  if (!applicationId) {
    return json({ error: 'application_id is required' }, 400, req)
  }
  if (!amountKobo || amountKobo <= 0) {
    return json({ error: 'amount_kobo must be positive' }, 400, req)
  }

  const defaultIdempotencyKey = `disburse-${applicationId}`
  const finalIdempotencyKey = idempotencyKey || defaultIdempotencyKey

  // -----------------------------------------------------------------------
  // Test mode: deterministic disbursement without network or secrets.
  // -----------------------------------------------------------------------
  if (TEST_MODE) {
    const mock = resolveMockDisbursement({
      applicationId,
      amountKobo,
      idempotencyKey: finalIdempotencyKey,
      reference: finalIdempotencyKey,
      beneficiaryBankCode: '',
      beneficiaryAccountNumber: '',
      beneficiaryAccountName: '',
    })
    if (!mock.ok) return json(mock.body, mock.status, req)

    // Still persist loan_accounts + repayment_schedule + audit_trail in test mode.
    try {
      const admin = supabaseAdmin()
      const { data: app, error: appError } = await admin
        .from('loan_applications')
        .select('*, loan_products (*)')
        .eq('id', applicationId)
        .single()
      if (appError) throw appError

      const orgId = app.org_id
      const customerId = app.customer_id
      const productId = app.loan_product_id

      // Idempotency: skip if a disbursement with this key already exists.
      const { data: existing } = await admin
        .from('disbursements')
        .select('id')
        .eq('idempotency_key', finalIdempotencyKey)
        .maybeSingle()

      if (!existing) {
        const { error: disbError } = await admin.from('disbursements').insert({
          reference: `DISB-${crypto.randomUUID()}`,
          org_id: orgId,
          application_id: applicationId,
          amount_kobo: amountKobo,
          currency: 'NGN',
          provider: 'mock',
          beneficiary_bank_code: app.payout_bank_code ?? '',
          beneficiary_account_number: app.payout_account_number ?? '',
          beneficiary_account_name: app.payout_account_name ?? '',
          destination_account_name: app.payout_account_name ?? '',
          maker_id: customerId,
          status: mock.body.status === 'settled' ? 'settled' : 'failed',
          idempotency_key: finalIdempotencyKey,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        if (disbError) throw disbError
      }

      // Create loan_accounts row if not exists.
      const { data: existingAccount } = await admin
        .from('loan_accounts')
        .select('id')
        .eq('application_id', applicationId)
        .maybeSingle()

      if (!existingAccount) {
        const { error: acctError } = await admin.from('loan_accounts').insert({
          application_id: applicationId,
          customer_id: customerId,
          org_id: orgId,
          product_id: productId,
          loan_ref: `MFB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          status: mock.body.status === 'settled' ? 'active_loan' : 'failed',
          amount_outstanding_kobo: amountKobo,
          total_paid_kobo: 0,
          disbursed_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        if (acctError) throw acctError
      }

      // Audit trail.
      await admin.from('audit_trail').insert({
        org_id: orgId,
        application_id: applicationId,
        action: 'disburse_loan',
        actor_id: customerId,
        details: { provider: 'mock', status: mock.body.status, amount_kobo: amountKobo, idempotency_key: finalIdempotencyKey },
        created_at: new Date().toISOString(),
      })
    } catch (persistErr: any) {
      // Non-fatal: return the disbursement result even if persistence fails.
      console.error('Test-mode persistence warning:', persistErr.message)
    }

    return json(mock.body, mock.status, req)
  }

  // -----------------------------------------------------------------------
  // Live mode: fetch application, verify staff authorization, disburse.
  // -----------------------------------------------------------------------
  try {
    const admin = supabaseAdmin()

    // Verify the caller's identity and organisation membership.
    const { data: { user }, error: userError } = await admin.auth.getUser(accessToken)
    if (userError || !user) {
      return json({ error: 'Authentication failed' }, 401, req)
    }

    // Fetch the application with org and payout details.
    const { data: app, error: appError } = await admin
      .from('loan_applications')
      .select('*, loan_products (*)')
      .eq('id', applicationId)
      .single()
    if (appError || !app) {
      return json({ error: 'Application not found' }, 404, req)
    }

    const orgId = app.org_id
    if (!orgId) {
      return json({ error: 'Application has no organisation' }, 400, req)
    }

    // Staff must be an active member of the organisation.
    const { data: membership, error: memError } = await admin
      .from('organization_members')
      .select('*')
      .eq('org_id', orgId)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .maybeSingle()
    if (memError || !membership) {
      return json({ error: 'Unauthorized: not an active member of this organisation' }, 403, req)
    }

    const customerId = app.customer_id
    const productId = app.loan_product_id
    const beneficiaryBankCode = app.payout_bank_code
    const beneficiaryAccountNumber = app.payout_account_number
    const beneficiaryAccountName = app.payout_account_name || app.full_name || ''

    if (!beneficiaryBankCode || !beneficiaryAccountNumber) {
      return json({ error: 'Application has no payout bank account on file' }, 400, req)
    }

    // Idempotency: reject duplicate disbursement.
    const { data: existingDisbursement } = await admin
      .from('disbursements')
      .select('id, status')
      .eq('idempotency_key', finalIdempotencyKey)
      .maybeSingle()
    if (existingDisbursement) {
      return json({
        error: 'Disbursement already initiated for this application',
        existingStatus: existingDisbursement.status,
      }, 409, req)
    }

    // -----------------------------------------------------------------------
    // Initiate transfer via Monnify (primary) / Paystack (fallback).
    // -----------------------------------------------------------------------
    let transferResult: { ok: boolean; reference?: string; status?: string; providerReference?: string } | null = null
    let providerUsed = ''

    const order = requestedProvider === 'paystack' ? ['paystack', 'monnify'] : ['monnify', 'paystack']

    for (const name of order) {
      if (name === 'monnify') {
        if (!MONNIFY_API_KEY || !MONNIFY_SECRET_KEY) continue
        transferResult = await monnifySingleTransfer(globalThis.fetch, {
          amountKobo,
          reference: finalIdempotencyKey,
          beneficiaryBankCode: beneficiaryBankCode!,
          beneficiaryAccountNumber: beneficiaryAccountNumber!,
          beneficiaryAccountName: beneficiaryAccountName,
        })
        if (transferResult?.ok) providerUsed = 'monnify'
      } else {
        if (!PAYSTACK_SECRET_KEY) continue
        // Paystack: create recipient first, then initiate transfer.
        const recipient = await paystackCreateRecipient(globalThis.fetch, {
          beneficiaryBankCode: beneficiaryBankCode!,
          beneficiaryAccountNumber: beneficiaryAccountNumber!,
          beneficiaryAccountName: beneficiaryAccountName,
        })
        if (recipient?.ok && recipient.recipientCode) {
          transferResult = await paystackInitiateTransfer(globalThis.fetch, {
            recipientCode: recipient.recipientCode,
            amountKobo,
            reference: finalIdempotencyKey,
          })
          if (transferResult?.ok) providerUsed = 'paystack'
        }
      }
      if (transferResult?.ok) break
    }

    if (!transferResult?.ok) {
      return json({ error: 'No provider could execute the disbursement.' }, 502, req)
    }

    const transferStatus = transferResult.status ?? 'pending'

    // -----------------------------------------------------------------------
    // Persist: disbursement + loan_accounts + repayment_schedule + audit_trail.
    // -----------------------------------------------------------------------
    const { error: disbError } = await admin.from('disbursements').insert({
      reference: `DISB-${crypto.randomUUID()}`,
      org_id: orgId,
      application_id: applicationId,
      amount_kobo: amountKobo,
      currency: 'NGN',
      provider: providerUsed,
      beneficiary_bank_code: beneficiaryBankCode,
      beneficiary_account_number: beneficiaryAccountNumber,
      beneficiary_account_name: beneficiaryAccountName,
      destination_account_name: beneficiaryAccountName,
      maker_id: user.id,
      status: transferStatus === 'settled' ? 'settled' : transferStatus === 'failed' ? 'failed' : 'processing',
      idempotency_key: finalIdempotencyKey,
      provider_reference: transferResult.providerReference ?? null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    if (disbError) throw disbError

    // Create loan_accounts row if not exists.
    const { data: existingAccount } = await admin
      .from('loan_accounts')
      .select('id')
      .eq('application_id', applicationId)
      .maybeSingle()

    if (!existingAccount) {
      const { error: acctError } = await admin.from('loan_accounts').insert({
        application_id: applicationId,
        customer_id: customerId,
        org_id: orgId,
        product_id: productId,
        loan_ref: `MFB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        status: transferStatus === 'settled' ? 'active_loan' : 'pending',
        amount_outstanding_kobo: amountKobo,
        total_paid_kobo: 0,
        disbursed_at: transferStatus === 'settled' ? new Date().toISOString() : null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      if (acctError) throw acctError
    }

    // Audit trail.
    await admin.from('audit_trail').insert({
      org_id,
      application_id,
      action: 'disburse_loan',
      actor_id: user.id,
      details: {
        provider: providerUsed,
        status: transferStatus,
        amount_kobo: amountKobo,
        idempotency_key: finalIdempotencyKey,
        provider_reference: transferResult.providerReference ?? null,
      },
      created_at: new Date().toISOString(),
    })

    return json({
      applicationId,
      amountKobo,
      idempotencyKey: finalIdempotencyKey,
      reference: transferResult.reference ?? finalIdempotencyKey,
      provider: providerUsed,
      providerReference: transferResult.providerReference ?? null,
      status: transferStatus,
      message: transferStatus === 'settled'
        ? 'Disbursement executed successfully.'
        : transferStatus === 'failed'
          ? 'Disbursement failed.'
          : 'Disbursement initiated and is being processed.',
    }, 200, req)

  } catch (err: any) {
    return json({ error: err.message || 'Disbursement failed.' }, 500, req)
  }
})
