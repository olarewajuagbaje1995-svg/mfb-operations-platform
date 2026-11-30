// src/services/banking/checkCreditBureauService.test.ts
// Deterministic unit tests for the Credit Bureau client service (Module 4).
// Supabase is mocked in-memory; no network, no provider secrets, no live DB.
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { CreditBureauParams } from './checkCreditBureauService'

const { supabase, setSession, creditChecks, loanAccounts, loanApplications } = vi.hoisted(() => {
  const session = { access_token: 'access-token-1', user: { id: 'user-1' } }
  const creditChecks: any[] = []
  const loanAccounts: any[] = []
  const loanApplications: any[] = []

  let lastCall: any = null

  const tableData = (table: string) => {
    if (table === 'credit_bureau_checks') return creditChecks
    if (table === 'loan_accounts') return loanAccounts
    if (table === 'loan_applications') return loanApplications
    return []
  }

  const applyFilters = (rows: any[], filters: any[]) => {
    let filtered = rows
    for (const f of filters) {
      if (f.op === 'eq') filtered = filtered.filter((r: any) => r[f.col] === f.val)
      else if (f.op === 'gte') filtered = filtered.filter((r: any) => new Date(r[f.col]) >= new Date(f.val))
    }
    return filtered
  }

  const makeChain = (table: string) => {
    const rows = tableData(table)
    const selectFilters: any[] = []
    const query: any = {
      select: () => {
        lastCall = { op: 'select', table, filters: selectFilters }
        return query
      },
      eq: (col: string, val: any) => {
        selectFilters.push({ col, val, op: 'eq' })
        return query
      },
      gte: (col: string, val: any) => {
        selectFilters.push({ col, val, op: 'gte' })
        return query
      },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => {
        lastCall = { op: 'maybeSingle', table, filters: selectFilters }
        const filtered = applyFilters(rows, selectFilters)
        return { data: filtered.length ? filtered[0] : null, error: null }
      },
      insert: async (row: any) => {
        lastCall = { op: 'insert', table, row }
        if (table === 'credit_bureau_checks') {
          creditChecks.push({ id: 'check-1', ...row, created_at: row.created_at })
        }
        return { data: null, error: null }
      },
      update: (changes: any) => {
        lastCall = { op: 'update', table, changes }
        const uFilters: any[] = []
        const uq: any = {
          eq: (col: string, val: any) => {
            uFilters.push({ col, val, op: 'eq' })
            return uq
          },
          then: (resolve: any) => {
            const matched = applyFilters(rows, uFilters)
            for (const r of matched) Object.assign(r, changes)
            resolve({ data: null, error: null })
          },
        }
        return uq
      },
    }
    // Allow `await query` directly (getInternalExposure pattern) to resolve to { data, error }.
    query.then = (resolve: any) =>
      resolve({ data: applyFilters(rows, selectFilters), error: null })
    return query
  }

  return {
    session,
    creditChecks,
    loanAccounts,
    loanApplications,
    supabase: {
      auth: {
        getSession: async () => ({ data: { session }, error: null }),
      },
      from: (table: string) => makeChain(table),
    },
    setSession: (s: any) => {
      // @ts-ignore
      session.access_token = s?.access_token ?? null
      // @ts-ignore
      session.user = s?.user ?? null
    },
    getLastCall: () => lastCall,
  }
})

vi.mock('@/lib/supabase', () => ({
  supabase,
}))

import { checkCreditBureau } from './checkCreditBureauService'

const baseParams: CreditBureauParams = {
  applicationId: 'app-1',
  customerId: 'cust-1',
  bvn: '22222222222', // clean profile (not ending 99/50)
  orgId: 'org-1',
  requestedAmountKobo: 100000000, // ₦1,000,000
  requestedTermMonths: 12,
  monthlyIncomeKobo: 50000000, // ₦500,000/month
  monthlyExpensesKobo: 10000000, // ₦100,000/month
  payoutVerified: true,
}

describe('checkCreditBureau — test mode (deterministic)', () => {
  beforeEach(() => {
    creditChecks.length = 0
    loanAccounts.length = 0
    loanApplications.length = 0
    loanApplications.push({ id: 'app-1', org_id: 'org-1', customer_id: 'cust-1', status: 'new_application' })
    setSession({ access_token: 'access-token-1', user: { id: 'user-1' } })
  })

  it('approves a clean borrower with no external debt', async () => {
    const result = await checkCreditBureau(baseParams)

    expect(result.providerUsed).toBe('sandbox_test')
    expect(result.creditScore).toBe(760)
    expect(result.riskBand).toBe('low')
    expect(result.underwritingRecommendation).toBe('approve')
    expect(result.cached).toBe(false)
    expect(result.externalActiveLoans).toBe(0)
    expect(result.externalTotalDebtKobo).toBe(0)

    // Persisted to credit_bureau_checks and stamped on the application.
    expect(creditChecks.length).toBe(1)
    expect(creditChecks[0].bvn_hash).toBeDefined()
    expect(creditChecks[0].bvn_last4).toBe('2222')
    expect(creditChecks[0].provider_used).toBe('sandbox_test')
    expect(creditChecks[0].checked_by).toBe('user-1')

    const app = loanApplications[0]
    expect(app.credit_score).toBe(760)
    expect(app.credit_risk_band).toBe('low')
    expect(app.underwriting_recommendation).toBe('approve')
    expect(app.credit_provider).toBe('sandbox_test')
  })

  it('flags BVN ending 99 as high risk with external defaulted debt', async () => {
    const result = await checkCreditBureau({ ...baseParams, bvn: '11111111199' })

    expect(result.riskBand).toBe('high')
    expect(result.creditScore).toBe(520)
    expect(result.externalActiveLoans).toBe(3)
    expect(result.externalOverdueDebtKobo).toBe(400000)
    // External overdue debt is a hard block → decline.
    expect(result.underwritingRecommendation).toBe('decline_high_exposure')
  })

  it('flags BVN ending 50 as medium risk with one active external loan', async () => {
    const result = await checkCreditBureau({ ...baseParams, bvn: '33333333350' })

    expect(result.riskBand).toBe('medium')
    expect(result.creditScore).toBe(680)
    expect(result.externalActiveLoans).toBe(1)
    expect(result.externalOverdueDebtKobo).toBe(0)
    expect(result.underwritingRecommendation).toBe('approve')
  })

  it('marks critical when internal MFB overdue debt exists, regardless of BVN profile', async () => {
    loanAccounts.push({
      id: 'acct-1',
      org_id: 'org-1',
      customer_id: 'cust-1',
      status: 'active',
      amount_outstanding_kobo: 200000,
    })

    const result = await checkCreditBureau(baseParams) // clean BVN ending 22

    expect(result.internalOverdueDebtKobo).toBe(200000)
    expect(result.internalActiveLoans).toBe(1)
    expect(result.riskBand).toBe('critical')
    expect(result.creditScore).toBeLessThanOrEqual(500)
    expect(result.underwritingRecommendation).toBe('decline_high_exposure')
  })

  it('respects the 30-day dedup cache and returns cached result on repeat', async () => {
    const first = await checkCreditBureau(baseParams)
    expect(first.cached).toBe(false)

    const second = await checkCreditBureau(baseParams)
    expect(second.cached).toBe(true)
    expect(second.creditScore).toBe(first.creditScore)

    // No additional check row was written.
    expect(creditChecks.length).toBe(1)
  })

  it('forceFresh bypasses the cache and writes a new check', async () => {
    await checkCreditBureau(baseParams)
    const second = await checkCreditBureau({ ...baseParams, forceFresh: true })
    expect(second.cached).toBe(false)
    expect(creditChecks.length).toBe(2)
  })

  it('throws when BVN is missing', async () => {
    await expect(checkCreditBureau({ ...baseParams, bvn: '' })).rejects.toThrow(
      /BVN is required/,
    )
  })

  it('throws when not authenticated', async () => {
    setSession(null)
    await expect(checkCreditBureau(baseParams)).rejects.toThrow(/Authentication required/)
  })
})
