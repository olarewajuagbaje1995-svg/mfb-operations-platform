// src/services/repayment/calculation.ts
// Pure repayment-schedule calculation (flat / reducing_balance).
//
// Authoritative interest & balance math. Mirrors the generate_repayment_schedule
// RPC in supabase/migrations/0004_repayment_engine.sql so the same figures are
// produced on the server and can be previewed in the browser without hitting a DB.
//
// All monetary amounts are integer kobo.

export type InterestMethod = 'flat' | 'reducing_balance'
export type RepaymentFrequency = 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'custom'

export interface ScheduleInput {
  principalKobo: number
  annualInterestPct: number
  interestMethod: InterestMethod
  termCount: number
  frequency: RepaymentFrequency
  firstDueDate: string // ISO date (YYYY-MM-DD)
}

export interface Installment {
  installmentNumber: number
  dueDate: string // ISO date (YYYY-MM-DD)
  principalDueKobo: number
  interestDueKobo: number
  penaltyDueKobo: number
  totalDueKobo: number
  status: 'upcoming' | 'due' | 'overdue' | 'paid' | 'partially_paid' | 'rescheduled' | 'waived'
}

export interface ScheduleResult {
  installments: Installment[]
  totalDueKobo: number
  totalInterestKobo: number
  installmentAmountKobo: number
}

// Periods per year by repayment frequency. 'custom' defaults to monthly (12).
const PERIODS_PER_YEAR: Record<RepaymentFrequency, number> = {
  daily: 365,
  weekly: 52,
  biweekly: 26,
  monthly: 12,
  custom: 12,
}

export function periodsPerYear(frequency: RepaymentFrequency): number {
  return PERIODS_PER_YEAR[frequency]
}

// Advance a date by n periods of the given frequency (UTC, avoids DST tilt).
export function addPeriods(date: Date, frequency: RepaymentFrequency, n: number): Date {
  const d = new Date(date)
  switch (frequency) {
    case 'daily':
      d.setUTCDate(d.getUTCDate() + n)
      break
    case 'weekly':
      d.setUTCDate(d.getUTCDate() + n * 7)
      break
    case 'biweekly':
      d.setUTCDate(d.getUTCDate() + n * 14)
      break
    default: // monthly & custom -> calendar months
      d.setUTCMonth(d.getUTCMonth() + n)
      break
  }
  return d
}

function startOfUtcDay(d: Date): Date {
  const x = new Date(d)
  x.setUTCHours(0, 0, 0, 0)
  return x
}

// Responsibility: generate the full instalment schedule for a loan.
//
// Flat:
//   total interest = principal * rate * (term / periods_per_year)
//   each period: level interest + level principal
//
// Reducing balance (annuity):
//   instalment = P * r / (1 - (1 + r)^-n)
//   each period: interest = balance * r; principal = instalment - interest
export function calculateSchedule(input: ScheduleInput): ScheduleResult {
  const { principalKobo, annualInterestPct, interestMethod, termCount, frequency, firstDueDate } = input

  if (principalKobo <= 0) throw new Error('principalKobo must be positive')
  if (termCount <= 0) throw new Error('termCount must be positive')
  if (annualInterestPct < 0) throw new Error('annualInterestPct must be non-negative')

  const periodsPerYear = PERIODS_PER_YEAR[frequency]
  const ratePerPeriod = (annualInterestPct / 100) / periodsPerYear

  const installments: Installment[] = []
  let balance = principalKobo
  let totalInterest = 0

  let installmentAmount: number
  if (interestMethod === 'reducing_balance' && annualInterestPct > 0) {
    // Annuity: P * r / (1 - (1 + r)^-n)
    installmentAmount = Math.round(
      principalKobo * ratePerPeriod / (1 - Math.pow(1 + ratePerPeriod, -termCount))
    )
  } else {
    // Flat: level interest each period plus level principal.
    const totalInterestRaw = Math.round(
      principalKobo * (annualInterestPct / 100) * (termCount / periodsPerYear)
    )
    installmentAmount =
      Math.round(principalKobo / termCount) + Math.round(totalInterestRaw / termCount)
  }

  for (let i = 1; i <= termCount; i++) {
    const dueDate = addPeriods(new Date(firstDueDate), frequency, i - 1)

    let interestDue: number
    let principalDue: number
    if (interestMethod === 'reducing_balance' && annualInterestPct > 0) {
      interestDue = Math.round(balance * ratePerPeriod)
      principalDue = Math.min(installmentAmount - interestDue, balance)
      balance = Math.max(balance - principalDue, 0)
    } else {
      interestDue = Math.round(principalKobo * (annualInterestPct / 100) / periodsPerYear)
      principalDue = Math.round(principalKobo / termCount)
    }

    totalInterest += interestDue
    const totalDue = interestDue + principalDue

    const status: Installment['status'] = (() => {
      const due = startOfUtcDay(dueDate)
      const today = startOfUtcDay(new Date())
      if (due < today) return 'overdue'
      if (due.getTime() === today.getTime()) return 'due'
      return 'upcoming'
    })()

    installments.push({
      installmentNumber: i,
      dueDate: dueDate.toISOString().slice(0, 10),
      principalDueKobo: principalDue,
      interestDueKobo: interestDue,
      penaltyDueKobo: 0,
      totalDueKobo: totalDue,
      status,
    })
  }

  const totalDueKobo = installments.reduce((sum, it) => sum + it.totalDueKobo, 0)

  return {
    installments,
    totalDueKobo,
    totalInterestKobo: totalInterest,
    installmentAmountKobo: installmentAmount,
  }
}
