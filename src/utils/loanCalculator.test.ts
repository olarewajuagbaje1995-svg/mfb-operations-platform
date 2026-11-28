import { describe, expect, it } from 'vitest'
import { calculateLoan, type InterestMethod } from './loanCalculator'

describe('calculateLoan — flat interest (default)', () => {
  it('computes flat interest and equal monthly repayments', () => {
    const result = calculateLoan(100_000, 12, 12, 'flat', 2)

    // Flat: interest = P * r% * (months/12) = 100000 * 0.12 * 1 = 12000
    expect(result.totalInterest).toBeCloseTo(12_000, 0)
    expect(result.processingFee).toBeCloseTo(2_000, 0)
    expect(result.totalRepayment).toBeCloseTo(112_000, 0)
    expect(result.monthlyRepayment).toBeCloseTo(112_000 / 12, 0)
    expect(result.principal).toBe(100_000)
  })

  it('defaults to flat rate when method is omitted', () => {
    const explicit = calculateLoan(100_000, 12, 12, 'flat')
    const implicit = calculateLoan(100_000, 12, 12, undefined as unknown as InterestMethod)
    expect(implicit.totalInterest).toBeCloseTo(explicit.totalInterest, 0)
  })

  it('handles zero principal and zero term gracefully', () => {
    const result = calculateLoan(0, 12, 0, 'flat')
    expect(result.totalInterest).toBe(0)
    expect(result.monthlyRepayment).toBe(0)
    expect(result.totalRepayment).toBe(0)
  })
})

describe('calculateLoan — reducing balance', () => {
  it('computes reducing-balance annuity repayment', () => {
    const result = calculateLoan(100_000, 12, 12, 'reducing_balance', 0)
    const r = (12 / 100) / 12
    const pow = Math.pow(1 + r, 12)
    const expectedMonthly = 100_000 * ((r * pow) / (pow - 1))

    expect(result.monthlyRepayment).toBeCloseTo(expectedMonthly, 0)
    expect(result.totalRepayment).toBeCloseTo(expectedMonthly * 12, 0)
    expect(result.totalInterest).toBeCloseTo(result.totalRepayment - 100_000, 0)
  })

  it('produces less total interest than flat for the same nominal rate', () => {
    const flat = calculateLoan(100_000, 12, 12, 'flat', 0)
    const reducing = calculateLoan(100_000, 12, 12, 'reducing_balance', 0)
    expect(reducing.totalInterest).toBeLessThan(flat.totalInterest)
  })

  it('handles a zero interest rate under reducing balance', () => {
    const result = calculateLoan(100_000, 0, 10, 'reducing_balance')
    expect(result.monthlyRepayment).toBeCloseTo(100_000 / 10, 0)
    expect(result.totalInterest).toBe(0)
    expect(result.totalRepayment).toBeCloseTo(100_000, 0)
  })
})
