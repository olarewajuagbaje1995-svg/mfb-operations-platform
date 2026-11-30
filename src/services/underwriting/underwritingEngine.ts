// src/services/underwriting/underwritingEngine.ts
// Pure, unit-tested underwriting scoring engine for the Credit Bureau &
// External Debt Intelligence Engine.
//
// Combines internal (MFB) exposure, bureau score/debt, inquiry velocity
// (loan-stacking detection) and affordability (DTI) into a clear underwriting
// decision and a maximum safe loan limit. No network, no secrets, fully
// deterministic — safe to unit test in isolation.

export type RiskBand = 'low' | 'medium' | 'high' | 'critical'
export type UnderwritingDecision = 'approve_full' | 'approve_reduced' | 'decline'

export interface UnderwritingInputs {
  // Bank & BVN verification status (Module 1).
  payoutVerified: boolean
  // Bureau outcomes.
  creditScore: number | null
  riskBand: RiskBand | null
  externalActiveLoans: number
  externalOverdueDebtKobo: number
  externalTotalDebtKobo: number
  recentInquiries30d: number
  // Internal MFB exposure (₦0 lookup).
  internalActiveLoans: number
  internalOverdueDebtKobo: number
  // Affordability inputs.
  requestedAmountKobo: number
  requestedTermMonths: number
  monthlyIncomeKobo: number
  monthlyExpensesKobo: number
}

export interface UnderwritingResult {
  decision: UnderwritingDecision
  maxSafeLoanKobo: number
  riskBand: RiskBand
  reasons: string[]
}

// Loan-stacking: 4+ bureau inquiries in 30 days signals credit hunger.
export const LOAN_STACKING_INQUIRY_THRESHOLD = 4
// Maximum total monthly debt service as a % of declared monthly income.
export const MAX_DTI_PCT = 40
// Below this reduced-limit threshold we still flag for review.
export const REVIEW_DTI_PCT = 30
// Flat monthly interest placeholder used for installment estimation.
export const ESTIMATED_MONTHLY_INTEREST_PCT = 5

/**
 * Produce an underwriting decision and maximum safe loan limit.
 *
 * Hard blocks (decline):
 *   * internal MFB overdue debt > 0
 *   * external overdue debt > 0 (default on other apps/banks)
 *   * loan stacking (>= 4 inquiries in 30 days)
 *   * DTI above MAX_DTI_PCT
 *   * max safe loan computes to zero
 *
 * Reduced limit (approve_reduced):
 *   * payout account not yet verified
 *   * DTI between REVIEW_DTI_PCT and MAX_DTI_PCT
 *   * computed max safe loan below the requested amount
 */
export function underwrite(inputs: UnderwritingInputs): UnderwritingResult {
  const reasons: string[] = []
  let decision: UnderwritingDecision = 'approve_full'
  let riskBand: RiskBand = 'low'

  // --- Hard blocks -------------------------------------------------------
  if (inputs.internalOverdueDebtKobo > 0) {
    decision = 'decline'
    riskBand = 'critical'
    reasons.push('Internal MFB default: overdue internal debt detected.')
  }
  if (inputs.externalOverdueDebtKobo > 0) {
    decision = 'decline'
    riskBand = 'critical'
    reasons.push('External default: overdue debt on other loan apps or banks.')
  }
  if (inputs.recentInquiries30d >= LOAN_STACKING_INQUIRY_THRESHOLD) {
    decision = 'decline'
    riskBand = 'critical'
    reasons.push('Loan stacking: high 30-day bureau inquiry velocity.')
  }

  // Carry through the bureau-assigned risk band when not already critical.
  if (riskBand !== 'critical') {
    if (inputs.riskBand === 'critical') riskBand = 'critical'
    else if (inputs.riskBand === 'high') riskBand = 'high'
    else if (inputs.riskBand === 'medium') riskBand = 'medium'
  }

  // --- Affordability / DTI ----------------------------------------------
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

  if (!inputs.payoutVerified) {
    decision = 'approve_reduced'
    reasons.push('Payout account not yet verified — limit reduced pending verification.')
  }

  if (dti > MAX_DTI_PCT) {
    decision = 'decline'
    reasons.push(`Debt-to-income ${dti.toFixed(1)}% exceeds the ${MAX_DTI_PCT}% affordability cap.`)
  } else if (dti > REVIEW_DTI_PCT) {
    if (decision === 'approve_full') decision = 'approve_reduced'
    reasons.push(`Debt-to-income ${dti.toFixed(1)}% — reduced limit recommended.`)
  }

  // --- Maximum safe loan from affordable installment ---------------------
  const affordableInstallmentKobo =
    Math.max(0, inputs.monthlyIncomeKobo * (MAX_DTI_PCT / 100)) -
    externalMonthlyObligationKobo -
    internalMonthlyObligationKobo
  const termMonths = Math.max(inputs.requestedTermMonths, 1)
  let maxSafeLoanKobo = Math.floor(affordableInstallmentKobo * termMonths)
  maxSafeLoanKobo = Math.max(0, maxSafeLoanKobo)

  if (maxSafeLoanKobo < inputs.requestedAmountKobo && decision !== 'decline') {
    decision = 'approve_reduced'
    reasons.push(
      `Requested amount exceeds affordable limit — max safe loan ₦${(maxSafeLoanKobo / 100).toFixed(2)}.`,
    )
  }
  if (maxSafeLoanKobo <= 0) {
    decision = 'decline'
    reasons.push('No affordable loan amount within the debt-to-income cap.')
  }

  return {
    decision,
    maxSafeLoanKobo,
    riskBand,
    reasons,
  }
}

/** Rough flat-rate monthly installment estimate (principal + interest). */
function estimateMonthlyInstallment(amountKobo: number, termMonths: number): number {
  const term = Math.max(termMonths, 1)
  const principalPortion = Math.ceil(amountKobo / term)
  const interestPortion = Math.ceil((amountKobo * (ESTIMATED_MONTHLY_INTEREST_PCT / 100)) / term)
  return principalPortion + interestPortion
}
