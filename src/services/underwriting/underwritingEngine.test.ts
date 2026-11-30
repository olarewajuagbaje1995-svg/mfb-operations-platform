// src/services/underwriting/underwritingEngine.test.ts
// Pure, deterministic unit tests for the underwriting engine (Module 4).
// No network, no secrets — exercises hard blocks, affordability (DTI),
// loan-stacking detection and max-safe-loan computation.
import { describe, expect, it } from 'vitest'
import {
  underwrite,
  type UnderwritingInputs,
  LOAN_STACKING_INQUIRY_THRESHOLD,
  MAX_DTI_PCT,
  REVIEW_DTI_PCT,
} from './underwritingEngine'

const baseInputs: UnderwritingInputs = {
  payoutVerified: true,
  creditScore: 740,
  riskBand: 'low',
  externalActiveLoans: 0,
  externalOverdueDebtKobo: 0,
  externalTotalDebtKobo: 0,
  recentInquiries30d: 0,
  internalActiveLoans: 0,
  internalOverdueDebtKobo: 0,
  requestedAmountKobo: 100000000, // ₦1,000,000
  requestedTermMonths: 12,
  monthlyIncomeKobo: 50000000, // ₦500,000/month
  monthlyExpensesKobo: 10000000, // ₦100,000/month
}

describe('underwrite — hard blocks (decline)', () => {
  it('declines when internal MFB overdue debt > 0', () => {
    const result = underwrite({ ...baseInputs, internalOverdueDebtKobo: 50000 })
    expect(result.decision).toBe('decline')
    expect(result.riskBand).toBe('critical')
    expect(result.reasons.some((r) => /internal MFB default/i.test(r))).toBe(true)
  })

  it('declines when external overdue debt > 0', () => {
    const result = underwrite({ ...baseInputs, externalOverdueDebtKobo: 100000 })
    expect(result.decision).toBe('decline')
    expect(result.riskBand).toBe('critical')
    expect(result.reasons.some((r) => /external default/i.test(r))).toBe(true)
  })

  it('declines on loan stacking (>= 4 inquiries in 30 days)', () => {
    const result = underwrite({
      ...baseInputs,
      recentInquiries30d: LOAN_STACKING_INQUIRY_THRESHOLD,
    })
    expect(result.decision).toBe('decline')
    expect(result.riskBand).toBe('critical')
    expect(result.reasons.some((r) => /loan stacking/i.test(r))).toBe(true)
  })

  it('declines when DTI exceeds the MAX_DTI_PCT cap', () => {
    // Huge requested amount drives DTI above 40%.
    const result = underwrite({
      ...baseInputs,
      requestedAmountKobo: 600000000, // ₦6,000,000 over 12 months
    })
    expect(result.decision).toBe('decline')
    expect(result.reasons.some((r) => /debt-to-income/i.test(r))).toBe(true)
  })
})

describe('underwrite — reduced limit (approve_reduced)', () => {
  it('approves with reduced limit when payout account not verified', () => {
    const result = underwrite({ ...baseInputs, payoutVerified: false })
    expect(result.decision).toBe('approve_reduced')
    expect(result.reasons.some((r) => /payout account not yet verified/i.test(r))).toBe(true)
  })

  it('approves with reduced limit when DTI is between REVIEW_DTI_PCT and MAX_DTI_PCT', () => {
    // DTI lands at ~35%: within the review band but under the hard cap.
    const result = underwrite({
      ...baseInputs,
      monthlyIncomeKobo: 25000000, // ₦250,000
      monthlyExpensesKobo: 5000000, // ₦50,000
      requestedAmountKobo: 100000000, // ₦1,000,000 over 12 months
    })
    expect(result.decision).toBe('approve_reduced')
    expect(result.reasons.some((r) => /debt-to-income/i.test(r))).toBe(true)
  })

  it('reduces the limit when payout is unverified and DTI stays under the cap', () => {
    const result = underwrite({
      ...baseInputs,
      payoutVerified: false,
      monthlyIncomeKobo: 80000000, // ₦800,000 — comfortable DTI
    })
    expect(result.decision).toBe('approve_reduced')
    expect(result.reasons.some((r) => /payout account not yet verified/i.test(r))).toBe(true)
  })
})

describe('underwrite — approve_full', () => {
  it('approves full for a clean, verified, affordable applicant', () => {
    const result = underwrite(baseInputs)
    expect(result.decision).toBe('approve_full')
    expect(result.riskBand).toBe('low')
    expect(result.maxSafeLoanKobo).toBeGreaterThan(baseInputs.requestedAmountKobo)
  })

  it('carries through the bureau-assigned risk band when not critical', () => {
    const result = underwrite({ ...baseInputs, riskBand: 'high', creditScore: 620 })
    expect(result.decision).toBe('approve_full') // no hard blocks, affordable
    expect(result.riskBand).toBe('high')
  })
})

describe('underwrite — constants', () => {
  it('exports the configured thresholds', () => {
    expect(LOAN_STACKING_INQUIRY_THRESHOLD).toBe(4)
    expect(MAX_DTI_PCT).toBe(40)
    expect(REVIEW_DTI_PCT).toBe(30)
  })

  it('computes max safe loan from affordable installment × term', () => {
    // income ₦500,000 → affordable instalment ₦200,000/month; term 12 → ₦2,400,000
    const result = underwrite(baseInputs)
    expect(result.maxSafeLoanKobo).toBe(240000000)
  })

  it('declines when no amount is affordable within the DTI cap', () => {
    const result = underwrite({
      ...baseInputs,
      monthlyIncomeKobo: 0, // ₦0 — nothing affordable
    })
    expect(result.decision).toBe('decline')
    expect(result.maxSafeLoanKobo).toBe(0)
  })
})
