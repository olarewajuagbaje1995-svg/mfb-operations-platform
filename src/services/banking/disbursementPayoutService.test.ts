// src/services/banking/disbursementPayoutService.test.ts
// Loan-officer payout service tests — test mode and live-mode fallback.
// Supabase and fetch are mocked in-memory; no network, no provider secrets.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { DisburseLoanParams } from './disbursementPayoutService'

const { supabase, setSession, rpc } = vi.hoisted(() => {
  const session: { access_token: string | null; user: { id: string } | null } = { access_token: 'access-token-1', user: { id: 'user-1' } }
  const rpc = vi.fn(
    async (fnName: string, params: { p_application_id?: string; p_org_id?: string }) => {
    if (fnName === 'simulate_disbursement') {
      return { data: `DISB-${params.p_application_id}`, error: null }
    }
    if (fnName === 'transition_application') {
      return { data: null, error: null }
    }
    return { data: null, error: null }
  })
  return {
    session,
    supabase: {
      auth: { getSession: async () => ({ data: { session }, error: null }) },
      rpc,
    },
    rpc,
    setSession: (s: { access_token: string | null; user: { id: string } | null } | null) => {
      session.access_token = s?.access_token ?? null
      session.user = s?.user ?? null
    },
  }
})

vi.mock('@/lib/supabase', () => ({ supabase }))

const originalFetch = globalThis.fetch as typeof fetch
const originalCreditMode = import.meta.env.VITE_DISBURSEMENT_MODE
const originalProviderMode = import.meta.env.VITE_DISBURSEMENT_PROVIDER

beforeEach(() => {
  setSession({ access_token: 'access-token-1', user: { id: 'user-1' } })
  rpc.mockClear()
  // Default fetch: network failure so live mode falls back to test mode.
  vi.stubGlobal('fetch', async () => {
    const err: Error = new TypeError('Failed to fetch')
    throw err
  })
})

afterEach(() => {
  globalThis.fetch = originalFetch
  import.meta.env.VITE_DISBURSEMENT_MODE = originalCreditMode
  import.meta.env.VITE_DISBURSEMENT_PROVIDER = originalProviderMode
  vi.restoreAllMocks()
})

const baseParams: DisburseLoanParams = {
  applicationId: 'app-1',
  orgId: 'org-1',
  amountKobo: 5000000,
  beneficiaryBankCode: '057',
  beneficiaryAccountNumber: '0012345678',
  beneficiaryAccountName: 'Mock Holder 5678',
}

describe('disburseLoan — test/sandbox mode (default)', () => {
  it('simulates via the RPC, transitions to active_loan, returns a sandbox result', async () => {
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = ''
    vi.resetModules()
    const { disburseLoan } = await import('./disbursementPayoutService')
    const result = await disburseLoan(baseParams)

    expect(result.mode).toBe('test')
    expect(result.status).toBe('active_loan')
    expect(result.disbursementReference).toBe('DISB-app-1')
    expect(result.amountKobo).toBe(5000000)
    expect(result.beneficiaryAccountNumber).toBe('0012345678')
    expect(result.transitioned).toBe(true)
    expect(rpc).toHaveBeenCalledWith('simulate_disbursement', {
      p_application_id: 'app-1',
      p_org_id: 'org-1',
    })
  })

  it('rounds kobo amounts to integers for bigint columns', async () => {
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = ''
    vi.resetModules()
    const { disburseLoan } = await import('./disbursementPayoutService')
    const result = await disburseLoan({ ...baseParams, amountKobo: 1234567.8 })
    expect(result.amountKobo).toBe(1234568)
  })

  it('surfaces simulate RPC failure cleanly', async () => {
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = ''
    vi.resetModules()
    rpc.mockRejectedValueOnce(new Error('Simulated disbursement failed.'))
    const { disburseLoan } = await import('./disbursementPayoutService')
    await expect(disburseLoan(baseParams)).rejects.toThrow('Simulated disbursement failed.')
  })

  it('throws when not authenticated', async () => {
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = ''
    vi.resetModules()
    setSession(null)
    const { disburseLoan } = await import('./disbursementPayoutService')
    await expect(disburseLoan(baseParams)).rejects.toThrow(/Authentication required/)
  })
})

describe('disburseLoan — live mode falls back to sandbox when Edge Function is absent', () => {
  it('falls back to test mode when fetch fails (404 / network / function absent)', async () => {
    import.meta.env.VITE_DISBURSEMENT_MODE = 'live'
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = ''
    vi.resetModules()
    const { disburseLoan } = await import('./disbursementPayoutService')
    const result = await disburseLoan(baseParams)

    expect(result.mode).toBe('test')
    expect(result.status).toBe('active_loan')
    expect(result.disbursementReference).toBe('DISB-app-1')
  })

  it('uses the Edge Function result when the function is reachable', async () => {
    vi.stubGlobal('fetch', async () =>
      Promise.resolve({
        ok: true,
        json: async () => ({ reference: 'PAY-LIVE-1', status: 'settled', amount_kobo: 5000000 }),
      } as Response),
    )
    import.meta.env.VITE_DISBURSEMENT_MODE = 'live'
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = ''
    vi.resetModules()
    const { disburseLoan } = await import('./disbursementPayoutService')
    const result = await disburseLoan(baseParams)

    expect(result.mode).toBe('live')
    expect(result.status).toBe('settled')
    expect(result.disbursementReference).toBe('PAY-LIVE-1')
    expect(result.amountKobo).toBe(5000000)
  })
})

describe('disburseLoan — Monnify gateway provider', () => {
  it('disburses via the monnify-gateway Edge Function when provider is monnify', async () => {
    vi.stubGlobal('fetch', async () =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          ok: true,
          provider: 'monnify',
          mode: 'sandbox',
          action: 'disburse',
          reference: 'MON-REF-1',
          status: 'success',
          raw: {},
        }),
      } as Response),
    )
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { disburseLoan } = await import('./disbursementPayoutService')
    const result = await disburseLoan(baseParams)

    expect(result.mode).toBe('live')
    expect(result.status).toBe('success')
    expect(result.disbursementReference).toBe('MON-REF-1')
    expect(result.amountKobo).toBe(5000000)
    expect(result.beneficiaryAccountNumber).toBe('0012345678')
  })

  it('throws the real gateway error when the gateway is unreachable (no simulated fallback)', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { disburseLoan } = await import('./disbursementPayoutService')
    await expect(disburseLoan(baseParams)).rejects.toThrow('Failed to fetch')
  })

  it('returns PENDING_AUTHORIZATION with the plain-string reference instead of a simulated fallback', async () => {
    vi.stubGlobal('fetch', async () =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          ok: true,
          provider: 'monnify',
          mode: 'sandbox',
          action: 'disburse',
          status: 'PENDING_AUTHORIZATION',
          reference: 'MON-REF-1',
          raw: {},
        }),
      } as Response),
    )
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { disburseLoan } = await import('./disbursementPayoutService')
    const result = await disburseLoan(baseParams)

    expect(result.mode).toBe('live')
    expect(result.status).toBe('PENDING_AUTHORIZATION')
    expect(result.pendingAuthorization).toBe(true)
    expect(result.disbursementReference).toBe('MON-REF-1')
    expect(result.monnifyReference).toBe('MON-REF-1')
  })

  it('surfaces a hard gateway error instead of falling back', async () => {
    vi.stubGlobal('fetch', async () =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          ok: false,
          provider: 'monnify',
          mode: 'sandbox',
          action: 'disburse',
          error: 'insufficient funds',
        }),
      } as Response),
    )
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { disburseLoan } = await import('./disbursementPayoutService')
    await expect(disburseLoan(baseParams)).rejects.toThrow('insufficient funds')
  })
})
