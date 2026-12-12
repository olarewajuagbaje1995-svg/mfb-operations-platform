// src/services/banking/verifyBankAndBvnService.test.ts
// Bank + BVN verification service tests — Monnify gateway path and test-mode
// fallback. Supabase and fetch are mocked in-memory; no network, no secrets.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { VerifyBankAndBvnParams } from './verifyBankAndBvnService'

const { supabase, setSession, inserted, fetchMock } = vi.hoisted(() => {
  const inserted: any[] = []
  const session: { access_token: string | null; user: { id: string } | null } = { access_token: 'access-token-1', user: { id: 'user-1' } }
  // Default fetch: network failure so the gateway path falls back to test mode.
  const fetchMock = vi.fn<(input: any, init?: any) => Promise<any>>(async (_input: any, _init?: any) => {
    const err: Error = new TypeError('Failed to fetch')
    throw err
  })
  return {
    session,
    supabase: {
      auth: { getSession: async () => ({ data: { session }, error: null }) },
      from: vi.fn((table: string) => {
        if (table === 'organization_members') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                limit: vi.fn(() => Promise.resolve({ data: [{ org_id: 'org-1' }], error: null })),
              })),
            })),
          }
        }
        return {
          insert: vi.fn((row: any) => {
            inserted.push(row)
            return Promise.resolve({ data: [], error: null })
          }),
        }
      }),
    },
    setSession: (s: { access_token: string | null; user: { id: string } | null } | null) => {
      session.access_token = s?.access_token ?? null
      session.user = s?.user ?? null
    },
    inserted,
    fetchMock,
  }
})

vi.mock('@/lib/supabase', () => ({ supabase }))

const originalFetch = globalThis.fetch as typeof fetch
const originalProviderMode = import.meta.env.VITE_DISBURSEMENT_PROVIDER

beforeEach(() => {
  setSession({ access_token: 'access-token-1', user: { id: 'user-1' } })
  inserted.length = 0
  fetchMock.mockClear()
  // Default fetch: network failure so the gateway path falls back to test mode.
  fetchMock.mockImplementation(async () => {
    const err: Error = new TypeError('Failed to fetch')
    throw err
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  globalThis.fetch = originalFetch
  import.meta.env.VITE_DISBURSEMENT_PROVIDER = originalProviderMode
  vi.restoreAllMocks()
})

const baseParams: VerifyBankAndBvnParams = {
  accountNumber: '0012345678',
  bankCode: '057',
  bvn: '12345678901',
  borrowerName: 'Adebayo Ogunlesi',
}

describe('verifyBankAndBvn — Monnify gateway provider', () => {
  it('resolves the account via the monnify-gateway Edge Function', async () => {
    vi.stubGlobal('fetch', async () =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          ok: true,
          provider: 'monnify',
          mode: 'sandbox',
          action: 'validate_account',
          accountName: 'Adebayo Ogunlesi',
          bankCode: '057',
          reference: 'VAL-REF-1',
          status: 'verified',
          raw: {},
        }),
      } as Response),
    )
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { verifyBankAndBvn } = await import('./verifyBankAndBvnService')
    const result = await verifyBankAndBvn(baseParams)

    expect(result.provider).toBe('monnify')
    expect(result.accountName).toBe('Adebayo Ogunlesi')
    expect(result.bankCode).toBe('057')
    expect(result.status).toBe('verified')
    expect(result.verificationReference).toBe('VAL-REF-1')
  })

  it('runs verify_bvn via the gateway when a BVN is supplied and returns the match', async () => {
    fetchMock.mockImplementation(async (_input: any, init?: any) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (body.action === 'verify_bvn') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ ok: true, matched: true, reference: 'BVN-REF-1', raw: {} }),
        } as any)
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({
          ok: true,
          provider: 'monnify',
          mode: 'sandbox',
          action: 'validate_account',
          accountName: 'Adebayo Ogunlesi',
          bankCode: '057',
          reference: 'VAL-REF-1',
          status: 'verified',
          raw: {},
        }),
      } as any)
    })
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { verifyBankAndBvn } = await import('./verifyBankAndBvnService')
    const result = await verifyBankAndBvn(baseParams)

    expect(result.provider).toBe('monnify')
    expect(result.accountName).toBe('Adebayo Ogunlesi')
    expect(result.bvnMatch).toBe(true)
    expect(result.bvnMasked).toBe('***8901')
    expect(result.verificationReference).toBe('VAL-REF-1')
    expect(fetchMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ body: expect.stringContaining('"action":"verify_bvn"') }),
    )
  })

  it('falls back to test mode when validate_account succeeds but verify_bvn is unreachable', async () => {
    fetchMock.mockImplementation(async (_input: any, init?: any) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (body.action === 'verify_bvn') throw new TypeError('Failed to fetch')
      return Promise.resolve({
        ok: true,
        json: async () => ({
          ok: true,
          provider: 'monnify',
          mode: 'sandbox',
          action: 'validate_account',
          accountName: 'Adebayo Ogunlesi',
          bankCode: '057',
          reference: 'VAL-REF-1',
          status: 'verified',
          raw: {},
        }),
      } as any)
    })
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { verifyBankAndBvn } = await import('./verifyBankAndBvnService')
    const result = await verifyBankAndBvn(baseParams)

    expect(result.provider).toBe('test_mode')
    expect(result.verificationReference).toMatch(/^VERIFY-TEST-/)
  })

  it('falls back to test mode when the gateway is unreachable', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch')
    })
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { verifyBankAndBvn } = await import('./verifyBankAndBvnService')
    const result = await verifyBankAndBvn(baseParams)

    expect(result.provider).toBe('test_mode')
    expect(result.accountName).toBe('Adebayo Ogunlesi')
    expect(result.verificationReference).toMatch(/^VERIFY-TEST-/)
    expect(inserted[0]).toMatchObject({
      org_id: 'org-1',
      account_number: '0012345678',
      bank_code: '057',
      provider: 'test_mode',
      status: 'verified',
    })
  })
})

describe('verifyBankAndBvn — default provider (no gateway)', () => {
  it('falls back to test mode when the Edge Function is unreachable', async () => {
    // Provider unset → existing verify-bank-and-bvn Edge Function path.
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = ''
    vi.resetModules()
    const { verifyBankAndBvn } = await import('./verifyBankAndBvnService')
    const result = await verifyBankAndBvn(baseParams)

    expect(result.provider).toBe('test_mode')
    expect(result.verificationReference).toMatch(/^VERIFY-TEST-/)
    expect(inserted[0].account_number).toBe('0012345678')
  })

  it('throws when not authenticated', async () => {
    setSession(null)
    import.meta.env.VITE_DISBURSEMENT_PROVIDER = 'monnify'
    vi.resetModules()
    const { verifyBankAndBvn } = await import('./verifyBankAndBvnService')
    await expect(verifyBankAndBvn(baseParams)).rejects.toThrow(/Authentication required/)
  })
})
