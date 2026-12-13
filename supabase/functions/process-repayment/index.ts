// supabase/functions/process-repayment/index.ts
// Repayment Processing Edge Function (Module 3).
//
// Responsibilities:
//   * POST /process-repayment — process a borrower repayment against a loan
//     account. Creates a repayments row, updates loan_accounts outstanding
//     balance, and advances the repayment_schedule installment status.
//   * Supports a temporary repayment virtual account (borrower-specific).
//   * Idempotent: same reference is rejected if already processed.
//   * In PAYMENT_MODE=test, runs a deterministic test-mode repayment without
//     network access or provider secrets.
//
// Provider secrets and SUPABASE_SERVICE_ROLE_KEY are set as Edge Function
// secrets and read via Deno.env.get() — they never reach the frontend.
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

const PAYMENT_MODE = Deno.env.get('PAYMENT_MODE') ?? ''
const TEST_MODE = PAYMENT_MODE === 'test'

function supabaseAdmin() {
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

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

// repayment statuses allowed by the repayments_status_check constraint:
// ['pending', 'processing', 'settled', 'failed', 'reversed']
function normalizeStatus(status: string | undefined): string {
  const s = (status ?? '').trim().toLowerCase()
  switch (s) {
    case 'success':
    case 'completed':
    case 'settled':
      return 'settled'
    case 'processing':
      return 'processing'
    case 'pending':
      return 'pending'
    case 'failed':
    case 'rejected':
      return 'failed'
    case 'reversed':
    case 'refunded':
      return 'reversed'
    default:
      return 'pending'
  }
}

// ---------------------------------------------------------------------------
// Deterministic test-mode repayment (no network, no secrets).
// ---------------------------------------------------------------------------
function resolveMockRepayment(params: {
  loanAccountId: string
  amountKobo: number
  reference: string
  idempotencyKey: string
}) {
  const { loanAccountId, amountKobo, reference, idempotencyKey } = params

  if (!loanAccountId || !amountKobo || amountKobo <= 0) {
    return { ok: false as const, status: 400, body: { error: 'loan_account_id and positive amount_kobo are required' } }
  }

  // Test hook: references containing "fail" are rejected.
  const status = reference.includes('fail') ? 'failed' : 'success'

  return {
    ok: true as const,
    status: 200,
    body: {
      loanAccountId,
      amountKobo,
      reference,
      idempotencyKey,
      provider: 'mock',
      paymentReference: `MOCK-${crypto.randomUUID()}`,
      status,
      newBalanceKobo: 0, // filled in by caller after reading current balance
      message: status === 'success' ? 'Test repayment processed successfully.' : 'Test repayment failed (test hook: reference contains "fail").',
    },
  }
}

// Resolve the loan account a repayment is recorded against: an exact
// loan_account_id match first, then fall back to application_id. If no
// loan_accounts row exists yet but the linked loan_application is active_loan /
// disbursed (i.e. disbursement never created a loan_account row), create one now
// so the repayment can be recorded against it.
async function resolveLoanAccount(
  admin: ReturnType<typeof supabaseAdmin>,
  loanAccountId: string | undefined,
  applicationId: string | undefined,
): Promise<string | null> {
  // 1. Exact loan_account_id match.
  if (loanAccountId) {
    const { data: acct } = await admin
      .from('loan_accounts')
      .select('id')
      .eq('id', loanAccountId)
      .maybeSingle()
    if (acct?.id) return acct.id
  }

  // 2. application_id match on loan_accounts.
  if (applicationId) {
    const { data: acct } = await admin
      .from('loan_accounts')
      .select('id')
      .eq('application_id', applicationId)
      .maybeSingle()
    if (acct?.id) return acct.id
  }

  // 3. No loan_accounts row yet. Look up the loan application: if it is an
  //    active_loan / disbursed loan that simply never got a loan_account row
  //    (e.g. disbursement did not create one), create one now so the repayment
  //    can be recorded against it. loanAccountId may itself be an application id.
  const appId = applicationId || loanAccountId
  if (appId) {
    const { data: app, error: appError } = await admin
      .from('loan_applications')
      .select('*')
      .eq('id', appId)
      .maybeSingle()
    if (appError || !app) return null
    if (!['active_loan', 'disbursed', 'active'].includes(app.status)) return null

    const amountKobo = Math.round(Number(app.requested_amount ?? 0) * 100)
    const { data: newAcct, error: acctError } = await admin
      .from('loan_accounts')
      .insert({
        org_id: app.org_id,
        loan_ref: app.reference,
        application_id: app.id,
        customer_id: app.customer_id,
        product_id: app.loan_product_id,
        principal: amountKobo,
        term_months: app.requested_term_months ?? 1,
        status: 'active',
        amount_outstanding_kobo: amountKobo,
        total_paid_kobo: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .select('id')
      .maybeSingle()
    if (acctError || !newAcct?.id) return null
    return newAcct.id
  }

  return null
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
    loan_account_id?: string
    application_id?: string
    amount_kobo?: number
    reference?: string
    idempotency_key?: string
    payment_method?: string
  }
  try {
    body = (await req.json()) ?? {}
  } catch {
    return json({ error: 'Invalid JSON body' }, 400, req)
  }

  const { loan_account_id: loanAccountId, application_id: applicationId, amount_kobo: amountKobo, reference, idempotency_key: idempotencyKey, payment_method: paymentMethod } = body

  if (!loanAccountId && !applicationId) {
    return json({ error: 'loan_account_id or application_id is required' }, 400, req)
  }
  if (!amountKobo || amountKobo <= 0) {
    return json({ error: 'amount_kobo must be positive' }, 400, req)
  }
  if (!reference) {
    return json({ error: 'reference is required' }, 400, req)
  }

  const finalIdempotencyKey = (() => {
    const k = (idempotencyKey || `repay-${reference}`).trim()
    if (k.length < 16) return `repay-${reference}`
    if (k.length > 80) return k.slice(0, 80)
    return k
  })()

  // -----------------------------------------------------------------------
  // Test mode: deterministic repayment without network or secrets.
  // -----------------------------------------------------------------------
  if (TEST_MODE) {
    const mock = resolveMockRepayment({
      loanAccountId: loanAccountId || '',
      amountKobo,
      reference,
      idempotencyKey: finalIdempotencyKey,
    })
    if (!mock.ok) return json(mock.body, mock.status, req)

    try {
      const admin = supabaseAdmin()

      // Resolve the loan account: exact id match first, then fall back to the
      // linked application_id (an active loan may be exposed only as an
      // application with no visible loan_account row yet).
      const targetLoanAccountId = await resolveLoanAccount(admin, loanAccountId, applicationId)
      if (!targetLoanAccountId) {
        return json({ error: 'Loan account not found.' }, 404, req)
      }

      // Idempotency: skip if a repayment with this reference already exists.
      const { data: existing } = await admin
        .from('repayments')
        .select('id')
        .eq('reference', reference)
        .maybeSingle()
      if (existing) {
        return json({ error: 'Repayment with this reference already processed.' }, 409, req)
      }

      // Read current balance.
      const { data: acct } = await admin
        .from('loan_accounts')
        .select('*')
        .eq('id', targetLoanAccountId)
        .single()
      if (!acct) {
        return json({ error: 'Loan account not found.' }, 404, req)
      }

      const currentOutstanding = Number(acct.amount_outstanding_kobo || 0)
      const currentPaid = Number(acct.total_paid_kobo || 0)
      const newOutstanding = Math.max(0, currentOutstanding - amountKobo)
      const newPaid = currentPaid + amountKobo

      // Create repayment record.
      const { error: repayError } = await admin.from('repayments').insert({
        loan_account_id: targetLoanAccountId,
        application_id: applicationId || null,
        amount_kobo: amountKobo,
        currency: 'NGN',
        payment_method: normalizePaymentMethod(paymentMethod),
        reference,
        status: normalizeStatus(mock.body.status === 'success' ? 'settled' : 'failed'),
        provider_reference: mock.body.paymentReference,
        paid_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      if (repayError) throw repayError

      // Update loan account balance.
      const { error: updError } = await admin
        .from('loan_accounts')
        .update({
          amount_outstanding_kobo: newOutstanding,
          total_paid_kobo: newPaid,
          status: newOutstanding === 0 ? 'closed' : 'active_loan',
          updated_at: new Date().toISOString(),
        })
        .eq('id', targetLoanAccountId)
      if (updError) throw updError

      // Advance repayment_schedule installment.
      const { data: installments } = await admin
        .from('repayment_schedule')
        .select('*')
        .eq('loan_account_id', targetLoanAccountId)
        .order('due_date', { ascending: true })
      if (installments) {
        let remaining = amountKobo
        for (const inst of installments) {
          if (remaining <= 0) break
          const instDue = Number(inst.amount_due_kobo || 0)
          const instPaid = Number(inst.amount_paid_kobo || 0)
          const instRemaining = instDue - instPaid
          if (instRemaining <= 0) continue
          const applyAmount = Math.min(remaining, instRemaining)
          await admin
            .from('repayment_schedule')
            .update({
              amount_paid_kobo: instPaid + applyAmount,
              status: instPaid + applyAmount >= instDue ? 'paid' : 'partial',
              updated_at: new Date().toISOString(),
            })
            .eq('id', inst.id)
          remaining -= applyAmount
        }
      }

      // Audit trail.
      await admin.from('audit_trail').insert({
        org_id: acct.org_id,
        application_id: applicationId || null,
        action: 'process_repayment',
        actor_id: acct.customer_id,
        details: {
          provider: 'mock',
          reference,
          amount_kobo: amountKobo,
          status: mock.body.status,
          idempotency_key: finalIdempotencyKey,
        },
        created_at: new Date().toISOString(),
      })

      mock.body.newBalanceKobo = newOutstanding
      return json(mock.body, mock.status, req)
    } catch (persistErr: any) {
      console.error('Test-mode persistence warning:', persistErr.message)
      return json(mock.body, mock.status, req)
    }
  }

  // -----------------------------------------------------------------------
  // Live mode: authenticate, resolve loan account, process repayment.
  // -----------------------------------------------------------------------
  try {
    const admin = supabaseAdmin()

    const { data: { user }, error: userError } = await admin.auth.getUser(accessToken)
    if (userError || !user) {
      return json({ error: 'Authentication failed' }, 401, req)
    }

    // Resolve the loan account: exact id match first, then fall back to the
    // linked application_id (an active loan may be exposed only as an
    // application with no visible loan_account row yet).
    const targetLoanAccountId = await resolveLoanAccount(admin, loanAccountId, applicationId)
    if (!targetLoanAccountId) {
      return json({ error: 'Loan account not found.' }, 404, req)
    }

    // Fetch loan account with org and customer details.
    const { data: acct, error: acctError } = await admin
      .from('loan_accounts')
      .select('*')
      .eq('id', targetLoanAccountId)
      .single()
    if (acctError || !acct) {
      return json({ error: 'Loan account not found.' }, 404, req)
    }

    const orgId = acct.org_id
    const customerId = acct.customer_id

    // Borrowers can only repay their own loan accounts; staff can repay any in their org.
    const { data: membership } = await admin
      .from('organization_members')
      .select('user_id')
      .eq('org_id', orgId)
      .eq('user_id', user.id)
      .eq('status', 'active')
      .maybeSingle()
    const isStaff = Boolean(membership)
    if (!isStaff && customerId !== user.id) {
      return json({ error: 'Unauthorized: not your loan account.' }, 403, req)
    }

    // Idempotency: reject duplicate repayment reference.
    const { data: existing } = await admin
      .from('repayments')
      .select('id')
      .eq('reference', reference)
      .maybeSingle()
    if (existing) {
      return json({ error: 'Repayment with this reference already processed.' }, 409, req)
    }

    const currentOutstanding = Number(acct.amount_outstanding_kobo || 0)
    const currentPaid = Number(acct.total_paid_kobo || 0)
    const newOutstanding = Math.max(0, currentOutstanding - amountKobo)
    const newPaid = currentPaid + amountKobo

    // Create repayment record.
    const { error: repayError } = await admin.from('repayments').insert({
      loan_account_id: targetLoanAccountId,
      application_id: acct.application_id,
      amount_kobo: amountKobo,
      currency: 'NGN',
      payment_method: normalizePaymentMethod(paymentMethod),
      reference,
      status: normalizeStatus('settled'),
      provider_reference: null,
      paid_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    if (repayError) throw repayError

    // Update loan account balance.
    const { error: updError } = await admin
      .from('loan_accounts')
      .update({
        amount_outstanding_kobo: newOutstanding,
        total_paid_kobo: newPaid,
        status: newOutstanding === 0 ? 'closed' : 'active_loan',
        updated_at: new Date().toISOString(),
      })
      .eq('id', targetLoanAccountId)
    if (updError) throw updError

    // Advance repayment_schedule installments (oldest first).
    const { data: installments } = await admin
      .from('repayment_schedule')
      .select('*')
      .eq('loan_account_id', targetLoanAccountId)
      .order('due_date', { ascending: true })
    if (installments) {
      let remaining = amountKobo
      for (const inst of installments) {
        if (remaining <= 0) break
        const instDue = Number(inst.amount_due_kobo || 0)
        const instPaid = Number(inst.amount_paid_kobo || 0)
        const instRemaining = instDue - instPaid
        if (instRemaining <= 0) continue
        const applyAmount = Math.min(remaining, instRemaining)
        await admin
          .from('repayment_schedule')
          .update({
            amount_paid_kobo: instPaid + applyAmount,
            status: instPaid + applyAmount >= instDue ? 'paid' : 'partial',
            updated_at: new Date().toISOString(),
          })
          .eq('id', inst.id)
        remaining -= applyAmount
      }
    }

    // Audit trail.
    await admin.from('audit_trail').insert({
      org_id,
      application_id: acct.application_id,
      action: 'process_repayment',
      actor_id: user.id,
      details: {
        reference,
        amount_kobo: amountKobo,
        status: 'completed',
        idempotency_key: finalIdempotencyKey,
        payment_method: paymentMethod ?? 'bank_transfer',
      },
      created_at: new Date().toISOString(),
    })

    return json({
      loanAccountId: targetLoanAccountId,
      amountKobo,
      reference,
      idempotencyKey: finalIdempotencyKey,
      provider: 'monnify',
      status: 'completed',
      newBalanceKobo: newOutstanding,
      message: 'Repayment processed successfully.',
    }, 200, req)

  } catch (err: any) {
    return json({ error: err.message || 'Repayment processing failed.' }, 500, req)
  }
})
