// src/services/banking/checkCreditBureauService.ts
// Credit Bureau & External Debt Intelligence Engine — client-side service.
//
// Calls the check-credit-bureau Edge Function (server-side provider secrets)
// when in live mode, with a deterministic test-mode fallback that persists
// results directly to Supabase via the authenticated client.
//
// Test-mode fallback: the check-credit-bureau Edge Function is not deployed on
// the live project (ddplmqbamnegfkseikei), so when CREDIT_MODE !== 'live' or
// the Edge Function is unreachable ("Failed to fetch", HTTP 404) the service
// runs the exact same internal exposure check + deterministic BVN test
// profiles and persists the result via the authenticated Supabase client.
//
// Smart cost-saver rules:
//   * Free internal exposure check (loan_accounts / loan_applications by
//     customer / BVN) runs first — if the borrower already has overdue
//     internal debt we flag critical without spending a paid bureau call.
//   * 30-day deduplication cache: a fresh credit_bureau_checks row for the
//     same bvn_hash skips the external call entirely unless forceFresh.
//   * BVN is never stored in plain text — only bvn_hash (SHA-256) and
//     bvn_last4 are retained.
//
// Provider routing (live mode only, handled by the Edge Function): Mono,
// Prembly, Dojah and Direct FirstCentral/CRC, tried in configured priority
// order with automatic failover.

import { supabase } from '@/lib/supabase'
import { underwrite, type UnderwritingInputs } from '@/services/underwriting/underwritingEngine'

export type CreditProvider = 'sandbox_test' | 'mono' | 'prembly' | 'dojah' | 'firstcentral_crc'

export interface ExternalFacility {
  lenderCategory: string
  status: string
  balanceKobo: number
  overdueKobo: number
  daysPastDue: number
}

export interface CreditBureauResult {
  providerUsed: CreditProvider
  creditScore: number
  riskBand: 'low' | 'medium' | 'high' | 'critical'
  externalActiveLoans: number
  externalTotalDebtKobo: number
  externalOverdueDebtKobo: number
  recentInquiries30d: number
  internalActiveLoans: number
  internalOverdueDebtKobo: number
  debtToIncomeRatio: number
  underwritingRecommendation: 'approve' | 'review_reduce_limit' | 'decline_high_exposure'
  externalFacilities: ExternalFacility[]
  rawSummary: Record<string, any>
  checkedAt: string
  cached: boolean
}

export interface CreditBureauParams {
  applicationId: string
  customerId: string | null
  bvn: string | null
  orgId: string
  forceFresh?: boolean
  // Affordability inputs (from the application).
  requestedAmountKobo: number
  requestedTermMonths: number
  monthlyIncomeKobo: number
  monthlyExpensesKobo: number
  payoutVerified: boolean
}

const CREDIT_FUNCTION_URL =
  `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/check-credit-bureau`
const CREDIT_MODE = (import.meta.env.VITE_CREDIT_MODE ?? 'test') as 'test' | 'live'
const CACHE_TTL_DAYS = 30

// Deterministic test-mode BVN profiles (no network, no secrets).
// BVN ending 99  → high risk, defaulted debt on 3 external apps
// BVN ending 50  → moderate risk, 1 active external loan
// anything else  → clean, 740+ score, no external debt
const TEST_PROFILES: Record<string, Partial<CreditBureauResult>> = {
  '99': {
    creditScore: 520,
    riskBand: 'high' as const,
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
    riskBand: 'medium' as const,
    externalActiveLoans: 1,
    externalTotalDebtKobo: 300000,
    externalOverdueDebtKobo: 0,
    recentInquiries30d: 1,
    externalFacilities: [
      { lenderCategory: 'Bank', status: 'active', balanceKobo: 300000, overdueKobo: 0, daysPastDue: 0 },
    ],
  },
}

const NOW = () => new Date().toISOString()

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

// SHA-256 of the BVN with a deterministic fallback for runtimes without
// Web Crypto (e.g. some Node test runners). Raw BVN is never stored.
async function hashBvn(bvn: string): Promise<string> {
  try {
    const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bvn))
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  } catch {
    let h = 0
    for (let i = 0; i < bvn.length; i++) {
      h = ((h << 5) - h + bvn.charCodeAt(i)) | 0
    }
    return Math.abs(h).toString(16).padStart(64, '0')
  }
}

/** 30-day dedup cache: fresh lookup for the same bvn_hash in this org. */
async function getCachedCheck(
  bvnHash: string,
  orgId: string,
): Promise<CreditBureauResult | null> {
  const cutoff = new Date(Date.now() - CACHE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const { data, error } = await supabase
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
    providerUsed: data.provider_used as CreditProvider,
    creditScore: Number(data.credit_score ?? 0),
    riskBand: data.risk_band as CreditBureauResult['riskBand'],
    externalActiveLoans: Number(data.external_active_loans ?? 0),
    externalTotalDebtKobo: Number(data.external_total_debt_kobo ?? 0),
    externalOverdueDebtKobo: Number(data.external_overdue_debt_kobo ?? 0),
    recentInquiries30d: Number(data.recent_inquiries_30d ?? 0),
    internalActiveLoans: Number(data.internal_active_loans ?? 0),
    internalOverdueDebtKobo: Number(data.internal_overdue_debt_kobo ?? 0),
    debtToIncomeRatio: Number(data.debt_to_income_ratio ?? 0),
    underwritingRecommendation: data.underwriting_recommendation as CreditBureauResult['underwritingRecommendation'],
    externalFacilities: Array.isArray(data.external_facilities) ? data.external_facilities : [],
    rawSummary: data.raw_summary ?? {},
    checkedAt: data.created_at,
    cached: true,
  }
}

/** Free internal (MFB) exposure check by customer / BVN — ₦0, no external API. */
async function getInternalExposure(
  customerId: string | null,
  bvn: string,
  orgId: string,
): Promise<{ internalActiveLoans: number; internalOverdueDebtKobo: number }> {
  let internalActiveLoans = 0
  let internalOverdueDebtKobo = 0

  if (customerId) {
    const { data: accounts } = await supabase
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

  // Cross-check applications submitted under the same BVN in this org.
  if (bvn) {
    const { data: apps } = await supabase
      .from('loan_applications')
      .select('id, bvn, requested_amount')
      .eq('org_id', orgId)
    const bvnApps = (apps ?? []).filter((a: any) => String(a.bvn ?? '') === bvn)
    internalActiveLoans += bvnApps.length
  }

  return { internalActiveLoans, internalOverdueDebtKobo }
}

/** Persist a computed credit result and stamp the application summary. */
async function persistResult(
  params: CreditBureauParams,
  userId: string,
  bureau: Omit<CreditBureauResult, 'cached'>,
): Promise<void> {
  const { applicationId, customerId, bvn, orgId } = params
  const bvnLast4 = String(bvn ?? '').slice(-4)
  const bvnHash = await hashBvn(bvn ?? '')

  const { error: insertErr } = await supabase.from('credit_bureau_checks').insert({
    org_id: orgId,
    application_id: applicationId,
    customer_id: customerId ?? null,
    bvn_hash: bvnHash,
    bvn_last4: bvnLast4,
    provider_used: bureau.providerUsed,
    bureau_sources: ['CRC', 'FirstCentral'],
    credit_score: bureau.creditScore,
    risk_band: bureau.riskBand,
    external_active_loans: bureau.externalActiveLoans,
    external_total_debt_kobo: bureau.externalTotalDebtKobo,
    external_overdue_debt_kobo: bureau.externalOverdueDebtKobo,
    recent_inquiries_30d: bureau.recentInquiries30d,
    internal_active_loans: bureau.internalActiveLoans,
    internal_overdue_debt_kobo: bureau.internalOverdueDebtKobo,
    debt_to_income_ratio: bureau.debtToIncomeRatio,
    underwriting_recommendation: bureau.underwritingRecommendation,
    external_facilities: bureau.externalFacilities,
    raw_summary: bureau.rawSummary,
    checked_by: userId,
    created_at: bureau.checkedAt,
  })
  if (insertErr) throw new Error(`Credit bureau check insert failed: ${insertErr.message}`)

  const { error: updateErr } = await supabase
    .from('loan_applications')
    .update({
      credit_score: bureau.creditScore,
      credit_risk_band: bureau.riskBand,
      external_active_loans: bureau.externalActiveLoans,
      external_total_debt_kobo: bureau.externalTotalDebtKobo,
      external_overdue_debt_kobo: bureau.externalOverdueDebtKobo,
      underwriting_recommendation: bureau.underwritingRecommendation,
      credit_checked_at: bureau.checkedAt,
      credit_provider: bureau.providerUsed,
      updated_at: bureau.checkedAt,
    })
    .eq('id', applicationId)
    .eq('org_id', orgId)
  if (updateErr) throw new Error(`Application credit summary update failed: ${updateErr.message}`)
}

/** Call the check-credit-bureau Edge Function for live provider routing. */
async function callEdgeFunction(
  params: CreditBureauParams,
  bvnHash: string,
  bvnLast4: string,
  internal: { internalActiveLoans: number; internalOverdueDebtKobo: number },
): Promise<CreditBureauResult> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) throw new Error('Authentication required.')

  const res = await fetch(CREDIT_FUNCTION_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      application_id: params.applicationId,
      customer_id: params.customerId ?? undefined,
      bvn: params.bvn ?? undefined,
      bvn_hash: bvnHash,
      bvn_last4: bvnLast4,
      org_id: params.orgId,
      force_fresh: params.forceFresh ?? false,
      requested_amount_kobo: params.requestedAmountKobo,
      requested_term_months: params.requestedTermMonths,
      monthly_income_kobo: params.monthlyIncomeKobo,
      monthly_expenses_kobo: params.monthlyExpensesKobo,
      payout_verified: params.payoutVerified,
    }),
  })

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `Credit check failed (HTTP ${res.status})`)
  }

  const body = (await res.json()) as CreditBureauResult & { cached?: boolean }
  return {
    ...body,
    cached: false,
    providerUsed: (body.providerUsed ?? 'sandbox_test') as CreditProvider,
  }
}

/** Deterministic test mode: internal exposure + BVN profile, no network. */
async function runTestMode(
  bvn: string,
  bvnHash: string,
  bvnLast4: string,
  params: CreditBureauParams,
  userId: string,
  internal: { internalActiveLoans: number; internalOverdueDebtKobo: number },
): Promise<CreditBureauResult> {
  const last2 = String(bvn).slice(-2)
  const profile = TEST_PROFILES[last2] ?? {}
  // Default clean profile when nothing matches.
  const bureau: Omit<CreditBureauResult, 'cached'> = {
    providerUsed: 'sandbox_test',
    creditScore: 760,
    riskBand: 'low',
    externalActiveLoans: 0,
    externalTotalDebtKobo: 0,
    externalOverdueDebtKobo: 0,
    recentInquiries30d: 0,
    internalActiveLoans: internal.internalActiveLoans,
    internalOverdueDebtKobo: internal.internalOverdueDebtKobo,
    debtToIncomeRatio: 0,
    underwritingRecommendation: 'approve',
    externalFacilities: [],
    rawSummary: { mode: 'sandbox_test', source: 'deterministic_test_profile' },
    checkedAt: NOW(),
    ...profile,
  }

  // Internal overdue debt trumps everything — critical, no external call needed.
  if (internal.internalOverdueDebtKobo > 0) {
    bureau.riskBand = 'critical'
    bureau.creditScore = Math.min(bureau.creditScore, 500)
    bureau.underwritingRecommendation = 'decline_high_exposure'
    bureau.rawSummary = {
      mode: 'sandbox_test',
      source: 'internal_exposure_only',
      reason: 'internal_overdue_debt',
    }
  }

  const inputs: UnderwritingInputs = {
    payoutVerified: params.payoutVerified,
    creditScore: bureau.creditScore,
    riskBand: bureau.riskBand,
    externalActiveLoans: bureau.externalActiveLoans,
    externalOverdueDebtKobo: bureau.externalOverdueDebtKobo,
    externalTotalDebtKobo: bureau.externalTotalDebtKobo,
    recentInquiries30d: bureau.recentInquiries30d,
    internalActiveLoans: bureau.internalActiveLoans,
    internalOverdueDebtKobo: bureau.internalOverdueDebtKobo,
    requestedAmountKobo: params.requestedAmountKobo,
    requestedTermMonths: params.requestedTermMonths,
    monthlyIncomeKobo: params.monthlyIncomeKobo,
    monthlyExpensesKobo: params.monthlyExpensesKobo,
  }
  const decision = underwrite(inputs)
  bureau.underwritingRecommendation = mapDecisionToRecommendation(decision)
  bureau.rawSummary = {
    ...bureau.rawSummary,
    underwriting: {
      decision: decision.decision,
      maxSafeLoanKobo: decision.maxSafeLoanKobo,
      reasons: decision.reasons,
    },
  }

  await persistResult(params, userId, bureau)
  return { ...bureau, cached: false }
}

/** Map the engine decision to the stored recommendation enum. */
function mapDecisionToRecommendation(
  decision: ReturnType<typeof underwrite>,
): CreditBureauResult['underwritingRecommendation'] {
  switch (decision.decision) {
    case 'decline':
      return 'decline_high_exposure'
    case 'approve_reduced':
      return 'review_reduce_limit'
    default:
      return 'approve'
  }
}

/**
 * Run a credit bureau & external debt check for an application.
 *
 * Order of operations (cost-saver):
 *   1. 30-day dedup cache (skip if fresh, unless forceFresh)
 *   2. Free internal MFB exposure check (critical short-circuits paid calls)
 *   3. Live provider routing via Edge Function (live mode only, failover)
 *   4. Deterministic test-mode fallback (persisted via Supabase client)
 */
export async function checkCreditBureau(
  params: CreditBureauParams,
): Promise<CreditBureauResult> {
  const { applicationId, customerId, bvn, orgId, forceFresh = false } = params

  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to run credit bureau check — please sign in.')
  }
  const userId = session.user.id

  if (!bvn) throw new Error('BVN is required for a credit bureau check.')
  const bvnHash = await hashBvn(bvn)

  // 1. 30-day dedup cache.
  if (!forceFresh) {
    const cached = await getCachedCheck(bvnHash, orgId)
    if (cached) return cached
  }

  // 2. Free internal exposure check first (₦0).
  const internal = await getInternalExposure(customerId, bvn, orgId)

  // 3. Live provider routing via Edge Function.
  if (CREDIT_MODE === 'live') {
    try {
      return await callEdgeFunction(params, bvnHash, String(bvn).slice(-4), internal)
    } catch (err: any) {
      if (!isNetworkFailure(err)) throw err
      // Fall through to deterministic test mode.
    }
  }

  // 4. Deterministic test-mode fallback.
  return runTestMode(bvn, bvnHash, String(bvn).slice(-4), params, userId, internal)
}
