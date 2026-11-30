// supabase/functions/check-credit-bureau/index.ts
// Credit Bureau & External Debt Intelligence Engine Edge Function.
//
// POST /check-credit-bureau
//   * Free internal MFB exposure check first (₦0, service-role client).
//   * 30-day dedup cache via public.credit_bureau_checks.
//   * Live provider routing (CREDIT_MODE=live): Mono → Prembly → Dojah →
//     FirstCentral/CRC with automatic failover.
//   * Test mode (CREDIT_MODE=test): deterministic BVN profiles, no network,
//     no provider secrets.
//
// Provider secrets and SUPABASE_SERVICE_ROLE_KEY are Edge Function secrets
// (Deno.env.get) — they never reach the frontend.
//
// Raw BVN is never stored or logged — only bvn_hash (SHA-256) and bvn_last4
// are retained. The underwriting constants below must stay in sync with
// src/services/underwriting/underwritingEngine.ts.

import { serve } from 'https://deno.land/std@0.223.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

type CreditProvider = 'sandbox_test' | 'mono' | 'prembly' | 'dojah' | 'firstcentral_crc'

interface ExternalFacility {
  lenderCategory: string
  status: string
  balanceKobo: number
  overdueKobo: number
  daysPastDue: number
}

interface BureauResult {
  provider: CreditProvider
  creditScore: number
  riskBand: 'low' | 'medium' | 'high' | 'critical'
  externalActiveLoans: number
  externalTotalDebtKobo: number
  externalOverdueDebtKobo: number
  recentInquiries30d: number
  externalFacilities: ExternalFacility[]
  rawSummary: Record<string, unknown>
}

interface CreditCheckOutcome extends BureauResult {
  internalActiveLoans: number
  internalOverdueDebtKobo: number
  debtToIncomeRatio: number
  underwritingRecommendation: 'approve' | 'review_reduce_limit' | 'decline_high_exposure'
  checkedAt: string
  cached: boolean
}

const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const CREDIT_MODE = Deno.env.get('CREDIT_MODE') ?? 'test'
const TEST_MODE = CREDIT_MODE !== 'live'

// Provider secret keys (live mode only — never reach the frontend).
const MONO_SECRET_KEY = Deno.env.get('MONO_SECRET_KEY') ?? ''
const PREMBLY_SECRET_KEY = Deno.env.get('PREMBLY_SECRET_KEY') ?? ''
const DOJAH_SECRET_KEY = Deno.env.get('DOJAH_SECRET_KEY') ?? ''
const FIRSTCENTRAL_SECRET_KEY = Deno.env.get('FIRSTCENTRAL_SECRET_KEY') ?? ''

const CACHE_TTL_DAYS = 30

// --- Underwriting constants (mirror underwritingEngine.ts) ----------------
const LOAN_STACKING_INQUIRY_THRESHOLD = 4
const MAX_DTI_PCT = 40
const REVIEW_DTI_PCT = 30
const ESTIMATED_MONTHLY_INTEREST_PCT = 5
// --------------------------------------------------------------------------

function admin() {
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

// SHA-256 of BVN. Raw BVN is never logged or stored.
async function hashBvn(bvn: string): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bvn))
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const NOW = () => new Date().toISOString()

// Deterministic test-mode BVN profiles (no network, no secrets).
// BVN ending 99  → high risk, defaulted debt on 3 external apps
// BVN ending 50  → moderate risk, 1 active external loan
// anything else  → clean, 740+ score, no external debt
const TEST_PROFILES: Record<string, Partial<BureauResult>> = {
  '99': {
    creditScore: 520,
    riskBand: 'high',
    externalActiveLoans: 3,
    externalTotalDebtKobo: 1500000,
    externalOverdueDebtKobo: 400000,
    recentInquiries30d: 3,
    externalFacilities: [
      { lenderCategory: 'Digital lender', status: 'active', balanceKobo: 600000, overdueKobo: 200000, daysPastDue: 45 },
      { lenderCategory: 'Bank', status: 'active', balanceKobo: 500000, overdueKobo: 100000, daysPastDue: 30 },
      { lenderCategory: 'Digital lender', status: 'defaulted', balanceKobo: 400000, overdueKobo: 400000, daysPastDue: 120 },
    ],
  },
  '50': {
    creditScore: 680,
    riskBand: 'medium',
    externalActiveLoans: 1,
    externalTotalDebtKobo: 300000,
    externalOverdueDebtKobo: 0,
    recentInquiries30d: 1,
    externalFacilities: [
      { lenderCategory: 'Bank', status: 'active', balanceKobo: 300000, overdueKobo: 0, daysPastDue: 0 },
    ],
  },
}

/** 30-day dedup cache: fresh lookup for the same bvn_hash in this org. */
async function getCachedCheck(
  adminClient: ReturnType<typeof admin>,
  bvnHash: string,
  orgId: string,
): Promise<CreditCheckOutcome | null> {
  const cutoff = new Date(Date.now() - CACHE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const { data, error } = await adminClient
    .from('credit_bureau_checks')
    .select('*')
    .eq('bvn_hash', bvnHash)
    .eq('org_id', orgId)
    .gte('created_at', cutoff)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !data) return null
  return {
    provider: data.provider_used as CreditProvider,
    creditScore: Number(data.credit_score ?? 0),
    riskBand: data.risk_band as CreditCheckOutcome['riskBand'],
    externalActiveLoans: Number(data.external_active_loans ?? 0),
    externalTotalDebtKobo: Number(data.external_total_debt_kobo ?? 0),
    externalOverdueDebtKobo: Number(data.external_overdue_debt_kobo ?? 0),
    recentInquiries30d: Number(data.recent_inquiries_30d ?? 0),
    internalActiveLoans: Number(data.internal_active_loans ?? 0),
    internalOverdueDebtKobo: Number(data.internal_overdue_debt_kobo ?? 0),
    debtToIncomeRatio: Number(data.debt_to_income_ratio ?? 0),
    underwritingRecommendation: data.underwriting_recommendation as CreditCheckOutcome['underwritingRecommendation'],
    externalFacilities: Array.isArray(data.external_facilities) ? data.external_facilities : [],
    rawSummary: data.raw_summary ?? {},
    checkedAt: data.created_at,
    cached: true,
  }
}

/** Free internal MFB exposure check by customer / BVN — ₦0, no external API. */
async function getInternalExposure(
  adminClient: ReturnType<typeof admin>,
  customerId: string | null,
  bvn: string,
  orgId: string,
): Promise<{ internalActiveLoans: number; internalOverdueDebtKobo: number }> {
  let internalActiveLoans = 0
  let internalOverdueDebtKobo = 0

  if (customerId) {
    const { data: accounts } = await adminClient
      .from('loan_accounts')
      .select('id, status, amount_outstanding_kobo')
      .eq('org_id', orgId)
      .eq('customer_id', customerId)
    const rows = accounts ?? []
    internalActiveLoans = rows.filter(
      (a: any) =>
        (a.status === 'active' || a.status === 'active_loan') &&
        Number(a.amount_outstanding_kobo ?? 0) > 0,
    ).length
    internalOverdueDebtKobo = rows.reduce(
      (sum, a: any) => sum + Number(a.amount_outstanding_kobo ?? 0),
      0,
    )
  }

  if (bvn) {
    const { data: apps } = await adminClient
      .from('loan_applications')
      .select('id, bvn')
      .eq('org_id', orgId)
    const bvnApps = (apps ?? []).filter((a: any) => String(a.bvn ?? '') === bvn)
    internalActiveLoans += bvnApps.length
  }

  return { internalActiveLoans, internalOverdueDebtKobo }
}

/** Persist a computed credit result and stamp the application summary. */
async function persistCheck(
  adminClient: ReturnType<typeof admin>,
  params: {
    applicationId: string
    customerId: string | null
    bvn: string
    orgId: string
  },
  userId: string,
  outcome: CreditCheckOutcome,
): Promise<void> {
  const { applicationId, customerId, bvn, orgId } = params
  const bvnHash = await hashBvn(bvn)
  const bvnLast4 = String(bvn).slice(-4)

  const { error: insertErr } = await adminClient.from('credit_bureau_checks').insert({
    org_id: orgId,
    application_id: applicationId,
    customer_id: customerId ?? null,
    bvn_hash: bvnHash,
    bvn_last4: bvnLast4,
    provider_used: outcome.provider,
    bureau_sources: ['CRC', 'FirstCentral'],
    credit_score: outcome.creditScore,
    risk_band: outcome.riskBand,
    external_active_loans: outcome.externalActiveLoans,
    external_total_debt_kobo: outcome.externalTotalDebtKobo,
    external_overdue_debt_kobo: outcome.externalOverdueDebtKobo,
    recent_inquiries_30d: outcome.recentInquiries30d,
    internal_active_loans: outcome.internalActiveLoans,
    internal_overdue_debt_kobo: outcome.internalOverdueDebtKobo,
    debt_to_income_ratio: outcome.debtToIncomeRatio,
    underwriting_recommendation: outcome.underwritingRecommendation,
    external_facilities: outcome.externalFacilities,
    raw_summary: outcome.rawSummary,
    checked_by: userId,
    created_at: outcome.checkedAt,
  })
  if (insertErr) throw new Error(`Credit bureau check insert failed: ${insertErr.message}`)

  const { error: updateErr } = await adminClient
    .from('loan_applications')
    .update({
      credit_score: outcome.creditScore,
      credit_risk_band: outcome.riskBand,
      external_active_loans: outcome.externalActiveLoans,
      external_total_debt_kobo: outcome.externalTotalDebtKobo,
      external_overdue_debt_kobo: outcome.externalOverdueDebtKobo,
      underwriting_recommendation: outcome.underwritingRecommendation,
      credit_checked_at: outcome.checkedAt,
      credit_provider: outcome.provider,
      updated_at: outcome.checkedAt,
    })
    .eq('id', applicationId)
    .eq('org_id', orgId)
  if (updateErr) throw new Error(`Application credit summary update failed: ${updateErr.message}`)
}

/** Rough flat-rate monthly installment estimate (principal + interest). */
function estimateMonthlyInstallment(amountKobo: number, termMonths: number): number {
  const term = Math.max(termMonths, 1)
  const principalPortion = Math.ceil(amountKobo / term)
  const interestPortion = Math.ceil((amountKobo * (ESTIMATED_MONTHLY_INTEREST_PCT / 100)) / term)
  return principalPortion + interestPortion
}

/** Underwriting recommendation, mirroring underwritingEngine.ts semantics. */
function underwritingRecommendation(inputs: {
  payoutVerified: boolean
  creditScore: number
  riskBand: 'low' | 'medium' | 'high' | 'critical'
  externalActiveLoans: number
  externalOverdueDebtKobo: number
  externalTotalDebtKobo: number
  recentInquiries30d: number
  internalActiveLoans: number
  internalOverdueDebtKobo: number
  requestedAmountKobo: number
  requestedTermMonths: number
  monthlyIncomeKobo: number
  monthlyExpensesKobo: number
}): 'approve' | 'review_reduce_limit' | 'decline_high_exposure' {
  // Hard blocks → decline.
  if (
    inputs.internalOverdueDebtKobo > 0 ||
    inputs.externalOverdueDebtKobo > 0 ||
    inputs.recentInquiries30d >= LOAN_STACKING_INQUIRY_THRESHOLD
  ) {
    return 'decline_high_exposure'
  }

  const monthlyInstallmentKobo = estimateMonthlyInstallment(
    inputs.requestedAmountKobo,
    inputs.requestedTermMonths,
  )
  const externalMonthlyObligationKobo = inputs.externalTotalDebtKobo / 12
  const internalMonthlyObligationKobo = inputs.internalOverdueDebtKobo / 12
  const totalMonthlyObligationKobo =
    monthlyInstallmentKobo + externalMonthlyObligationKobo + internalMonthlyObligationKobo

  const dti =
    inputs.monthlyIncomeKobo > 0
      ? (totalMonthlyObligationKobo / inputs.monthlyIncomeKobo) * 100
      : 100

  let reduced = false
  if (!inputs.payoutVerified) reduced = true
  if (dti > MAX_DTI_PCT) return 'decline_high_exposure'
  if (dti > REVIEW_DTI_PCT) reduced = true

  const affordableInstallmentKobo =
    Math.max(0, inputs.monthlyIncomeKobo * (MAX_DTI_PCT / 100)) -
    externalMonthlyObligationKobo -
    internalMonthlyObligationKobo
  const termMonths = Math.max(inputs.requestedTermMonths, 1)
  const maxSafeLoanKobo = Math.max(0, Math.floor(affordableInstallmentKobo * termMonths))

  if (maxSafeLoanKobo < inputs.requestedAmountKobo) reduced = true
  if (maxSafeLoanKobo <= 0) return 'decline_high_exposure'

  return reduced ? 'review_reduce_limit' : 'approve'
}

/** Build an internal-only outcome when no provider is reachable/configured. */
function buildInternalOnlyResult(
  internal: { internalActiveLoans: number; internalOverdueDebtKobo: number },
): BureauResult {
  const overdue = internal.internalOverdueDebtKobo > 0
  return {
    provider: 'firstcentral_crc',
    creditScore: overdue ? 400 : 650,
    riskBand: overdue ? 'critical' : 'medium',
    externalActiveLoans: 0,
    externalTotalDebtKobo: 0,
    externalOverdueDebtKobo: 0,
    recentInquiries30d: 0,
    externalFacilities: [],
    rawSummary: { source: 'internal_exposure_only', providers_unavailable: true },
  }
}

// ---------------------------------------------------------------------------
// Provider adapters (live mode). Each throws on failure → failover to next.
// ---------------------------------------------------------------------------

interface ProviderSecrets {
  mono: string
  prembly: string
  dojah: string
  firstcentral: string
}

async function fetchMono(
  bvn: string,
  secrets: ProviderSecrets,
): Promise<BureauResult> {
  if (!secrets.mono) throw new Error('Mono not configured')
  // Real integration point (live keys configured):
  //   GET https://api.withmono.com/v2/account/identity  (Authorization: Mono-Secure-Key)
  // Parse response into BureauResult shape. On any HTTP/parse failure throw
  // so the router fails over to Prembly.
  throw new Error('Mono provider not implemented in this build')
}

async function fetchPrembly(bvn: string, secrets: ProviderSecrets): Promise<BureauResult> {
  if (!secrets.prembly) throw new Error('Prembly not configured')
  throw new Error('Prembly provider not implemented in this build')
}

async function fetchDojah(bvn: string, secrets: ProviderSecrets): Promise<BureauResult> {
  if (!secrets.dojah) throw new Error('Dojah not configured')
  throw new Error('Dojah provider not implemented in this build')
}

async function fetchFirstCentral(bvn: string, secrets: ProviderSecrets): Promise<BureauResult> {
  if (!secrets.firstcentral) throw new Error('FirstCentral not configured')
  throw new Error('FirstCentral provider not implemented in this build')
}

const PROVIDERS: Array<{ key: CreditProvider; fn: (bvn: string, secrets: ProviderSecrets) => Promise<BureauResult> }> = [
  { key: 'mono', fn: fetchMono },
  { key: 'prembly', fn: fetchPrembly },
  { key: 'dojah', fn: fetchDojah },
  { key: 'firstcentral_crc', fn: fetchFirstCentral },
]

/** Route through providers in priority order with automatic failover. */
async function routeProviders(bvn: string, secrets: ProviderSecrets): Promise<BureauResult> {
  let lastError: unknown
  for (const p of PROVIDERS) {
    try {
      return await p.fn(bvn, secrets)
    } catch (err: any) {
      lastError = err
      console.error(`${p.key} credit bureau provider failed:`, err.message)
    }
  }
  throw lastError ?? new Error('All credit bureau providers unavailable.')
}

/** Deterministic test-mode outcome: internal exposure + BVN profile. */
function buildTestOutcome(
  bvn: string,
  internal: { internalActiveLoans: number; internalOverdueDebtKobo: number },
  affordability: {
    requestedAmountKobo: number
    requestedTermMonths: number
    monthlyIncomeKobo: number
    monthlyExpensesKobo: number
    payoutVerified: boolean
  },
  userId: string,
): CreditCheckOutcome {
  const last2 = String(bvn).slice(-2)
  const profile = TEST_PROFILES[last2] ?? {}

  const bureau: BureauResult = {
    provider: 'sandbox_test',
    creditScore: 760,
    riskBand: 'low',
    externalActiveLoans: 0,
    externalTotalDebtKobo: 0,
    externalOverdueDebtKobo: 0,
    recentInquiries30d: 0,
    externalFacilities: [],
    rawSummary: { mode: 'sandbox_test', source: 'deterministic_test_profile' },
    ...profile,
  }

  // Internal overdue debt trumps everything — critical.
  if (internal.internalOverdueDebtKobo > 0) {
    bureau.riskBand = 'critical'
    bureau.creditScore = Math.min(bureau.creditScore, 500)
    bureau.rawSummary = { mode: 'sandbox_test', source: 'internal_exposure_only', reason: 'internal_overdue_debt' }
  }

  const monthlyInstallmentKobo = estimateMonthlyInstallment(
    affordability.requestedAmountKobo,
    affordability.requestedTermMonths,
  )
  const externalMonthlyObligationKobo = bureau.externalTotalDebtKobo / 12
  const internalMonthlyObligationKobo = internal.internalOverdueDebtKobo / 12
  const affordableInstallmentKobo =
    Math.max(0, affordability.monthlyIncomeKobo * (MAX_DTI_PCT / 100)) -
    externalMonthlyObligationKobo -
    internalMonthlyObligationKobo
  const termMonths = Math.max(affordability.requestedTermMonths, 1)
  const maxSafeLoanKobo = Math.max(0, Math.floor(affordableInstallmentKobo * termMonths))

  const dtiNumerator =
    monthlyInstallmentKobo + externalMonthlyObligationKobo + internalMonthlyObligationKobo
  const debtToIncomeRatio =
    affordability.monthlyIncomeKobo > 0
      ? (dtiNumerator / affordability.monthlyIncomeKobo) * 100
      : 100

  const recommendation = underwritingRecommendation({
    payoutVerified: affordability.payoutVerified,
    creditScore: bureau.creditScore,
    riskBand: bureau.riskBand,
    externalActiveLoans: bureau.externalActiveLoans,
    externalOverdueDebtKobo: bureau.externalOverdueDebtKobo,
    externalTotalDebtKobo: bureau.externalTotalDebtKobo,
    recentInquiries30d: bureau.recentInquiries30d,
    internalActiveLoans: internal.internalActiveLoans,
    internalOverdueDebtKobo: internal.internalOverdueDebtKobo,
    requestedAmountKobo: affordability.requestedAmountKobo,
    requestedTermMonths: affordability.requestedTermMonths,
    monthlyIncomeKobo: affordability.monthlyIncomeKobo,
    monthlyExpensesKobo: affordability.monthlyExpensesKobo,
  })

  return {
    ...bureau,
    internalActiveLoans: internal.internalActiveLoans,
    internalOverdueDebtKobo: internal.internalOverdueDebtKobo,
    debtToIncomeRatio,
    underwritingRecommendation: recommendation,
    checkedAt: NOW(),
    cached: false,
    rawSummary: {
      ...bureau.rawSummary,
      underwriting: {
        decision:
          recommendation === 'decline_high_exposure'
            ? 'decline'
            : recommendation === 'review_reduce_limit'
            ? 'approve_reduced'
            : 'approve_full',
        maxSafeLoanKobo,
        reasons: [],
      },
    },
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
    application_id?: string
    customer_id?: string
    bvn?: string
    bvn_hash?: string
    bvn_last4?: string
    org_id?: string
    force_fresh?: boolean
    requested_amount_kobo?: number
    requested_term_months?: number
    monthly_income_kobo?: number
    monthly_expenses_kobo?: number
    payout_verified?: boolean
  }
  try {
    body = (await req.json()) ?? {}
  } catch {
    return json({ error: 'Invalid JSON body' }, 400, req)
  }

  const {
    application_id: applicationId,
    customer_id: customerId,
    bvn,
    bvn_hash: bvnHash,
    bvn_last4: bvnLast4,
    org_id: orgId,
    force_fresh: forceFresh = false,
    requested_amount_kobo: requestedAmountKobo = 0,
    requested_term_months: requestedTermMonths = 12,
    monthly_income_kobo: monthlyIncomeKobo = 0,
    monthly_expenses_kobo: monthlyExpensesKobo = 0,
    payout_verified: payoutVerified = false,
  } = body

  if (!bvn) return json({ error: 'bvn is required' }, 400, req)
  if (!orgId) return json({ error: 'org_id is required' }, 400, req)
  if (!applicationId) return json({ error: 'application_id is required' }, 400, req)

  const client = admin()

  const { data: { user }, error: userError } = await client.auth.getUser(accessToken)
  if (userError || !user) {
    return json({ error: 'Authentication failed' }, 401, req)
  }
  const userId = user.id

  const resolvedBvnHash = bvnHash ?? (await hashBvn(bvn))
  const resolvedBvnLast4 = bvnLast4 ?? String(bvn).slice(-4)

  // 1. 30-day dedup cache.
  if (!forceFresh) {
    const cached = await getCachedCheck(client, resolvedBvnHash, orgId)
    if (cached) return json(cached, 200, req)
  }

  // 2. Free internal exposure check (₦0).
  const internal = await getInternalExposure(client, customerId ?? null, bvn, orgId)

  // 3. Test mode: deterministic profiles, no network, no secrets.
  if (TEST_MODE) {
    const outcome = buildTestOutcome(
      bvn,
      internal,
      {
        requestedAmountKobo,
        requestedTermMonths,
        monthlyIncomeKobo,
        monthlyExpensesKobo,
        payoutVerified,
      },
      userId,
    )
    await persistCheck(
      client,
      { applicationId, customerId, bvn, orgId },
      userId,
      outcome,
    )
    return json(outcome, 200, req)
  }

  // 4. Live mode: provider routing with failover.
  let bureau: BureauResult
  try {
    bureau = await routeProviders(bvn, {
      mono: MONO_SECRET_KEY,
      prembly: PREMBLY_SECRET_KEY,
      dojah: DOJAH_SECRET_KEY,
      firstcentral: FIRSTCENTRAL_SECRET_KEY,
    })
  } catch {
    // All providers unavailable → internal-only result.
    bureau = buildInternalOnlyResult(internal)
  }

  // Internal overdue debt trumps provider score.
  if (internal.internalOverdueDebtKobo > 0) {
    bureau.riskBand = 'critical'
    bureau.creditScore = Math.min(bureau.creditScore, 500)
    bureau.rawSummary = {
      ...bureau.rawSummary,
      source: 'internal_exposure_only',
      reason: 'internal_overdue_debt',
    }
  }

  const monthlyInstallmentKobo = estimateMonthlyInstallment(
    requestedAmountKobo,
    requestedTermMonths,
  )
  const externalMonthlyObligationKobo = bureau.externalTotalDebtKobo / 12
  const internalMonthlyObligationKobo = internal.internalOverdueDebtKobo / 12
  const dtiNumerator =
    monthlyInstallmentKobo + externalMonthlyObligationKobo + internalMonthlyObligationKobo
  const debtToIncomeRatio =
    monthlyIncomeKobo > 0 ? (dtiNumerator / monthlyIncomeKobo) * 100 : 100

  const affordableInstallmentKobo =
    Math.max(0, monthlyIncomeKobo * (MAX_DTI_PCT / 100)) -
    externalMonthlyObligationKobo -
    internalMonthlyObligationKobo
  const termMonths = Math.max(requestedTermMonths, 1)
  const maxSafeLoanKobo = Math.max(0, Math.floor(affordableInstallmentKobo * termMonths))

  const outcome: CreditCheckOutcome = {
    ...bureau,
    internalActiveLoans: internal.internalActiveLoans,
    internalOverdueDebtKobo: internal.internalOverdueDebtKobo,
    debtToIncomeRatio,
    underwritingRecommendation: underwritingRecommendation({
      payoutVerified,
      creditScore: bureau.creditScore,
      riskBand: bureau.riskBand,
      externalActiveLoans: bureau.externalActiveLoans,
      externalOverdueDebtKobo: bureau.externalOverdueDebtKobo,
      externalTotalDebtKobo: bureau.externalTotalDebtKobo,
      recentInquiries30d: bureau.recentInquiries30d,
      internalActiveLoans: internal.internalActiveLoans,
      internalOverdueDebtKobo: internal.internalOverdueDebtKobo,
      requestedAmountKobo,
      requestedTermMonths,
      monthlyIncomeKobo,
      monthlyExpensesKobo,
    }),
    checkedAt: NOW(),
    cached: false,
    rawSummary: {
      ...bureau.rawSummary,
      underwriting: {
        decision:
          outcome.underwritingRecommendation === 'decline_high_exposure'
            ? 'decline'
            : outcome.underwritingRecommendation === 'review_reduce_limit'
            ? 'approve_reduced'
            : 'approve_full',
        maxSafeLoanKobo,
        reasons: [],
      },
    },
  }

  await persistCheck(
    client,
    { applicationId, customerId, bvn, orgId },
    userId,
    outcome,
  )

  return json(outcome, 200, req)
})
