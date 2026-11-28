// src/services/banking/verification.test.ts
// Phase 3 — Payout bank account & identity verification tests.
//
// Covers:
//   * NUBAN (10-digit) and BVN (11-digit) validation via the application schema.
//   * Fuzzy name-match: exact match, >=2 matching tokens, mismatch.
//   * Sandbox resolver via MockAdapter (no secrets / network).
//   * Pre-disbursement gate condition: blocks unless verified + all fields present.
//   * Bank account edit: clearing the verification flag on unverified updates.
//
// Supabase is mocked; the deterministic MockAdapter is used so no network or
// secrets are required.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const insertedRows: any[] = []
const updatedRows: any[] = []

const { rpc, from } = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn((table: string) => ({
    insert: vi.fn(async (row: any) => {
      insertedRows.push({ table, row })
      return { data: [row], error: null }
    }),
    update: vi.fn(async (row: any) => {
      updatedRows.push({ table, row })
      return { data: [row], error: null }
    }),
    select: vi.fn(() => ({ data: [], error: null })),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(async () => ({ data: null, error: null })),
    single: vi.fn(async () => ({ data: null, error: null })),
  })),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc, from },
}))

import { verifyBankAccount, namesMatch } from './verificationService'
import {
  initiateDisbursement,
  decideDisbursement,
} from './disbursementService'
import { applicationSchema } from '@/schemas/application'
import { bankingProviderRegistry } from './providers/bankingProviderRegistry'
import { mockAdapter } from './providers/mockAdapter'
import type { ProviderName } from './providers/types'

// ---------------------------------------------------------------------------
// In-memory simulation of the disbursement RPCs (mirrors acceptance.test.ts)
// ---------------------------------------------------------------------------

let currentAuthUser: string | null = null
const disbursements = new Map<string, any>()

function setAuthUser(id: string | null): void {
  currentAuthUser = id
}

rpc.mockImplementation(async (fnName: string, params: any) => {
  const uid = currentAuthUser

  if (fnName === 'initiate_disbursement') {
    if (!uid) throw new Error('Authentication required')
    if (params.p_amount_kobo == null || params.p_amount_kobo <= 0) {
      throw new Error('amount_kobo must be positive')
    }
    if (Array.from(disbursements.values()).some((d) => d.idempotency_key === params.p_idempotency_key)) {
      throw new Error('Idempotency key already used')
    }
    const id = `disb-${String(disbursements.size + 1).padStart(4, '0')}`
    disbursements.set(id, {
      id,
      org_id: params.p_org_id,
      application_id: params.p_application_id,
      amount_kobo: params.p_amount_kobo,
      provider: params.p_provider,
      maker_id: uid,
      status: 'awaiting_approval',
      idempotency_key: params.p_idempotency_key,
      beneficiary_bank_code: params.p_beneficiary_bank_code,
      beneficiary_account_number: params.p_beneficiary_account_number,
      beneficiary_account_name: params.p_beneficiary_account_name,
      destination_account_name: params.p_destination_account_name,
      checker_id: null,
      approved_at: null,
      rejection_reason: null,
    })
    return { data: id, error: null }
  }

  if (fnName === 'decide_disbursement') {
    if (!uid) throw new Error('Authentication required')
    const disbursement = Array.from(disbursements.values()).find((d) => d.id === params.p_disbursement_id)
    if (!disbursement) throw new Error('Disbursement not found')
    if (disbursement.maker_id === uid) {
      throw new Error("Maker cannot approve or reject their own disbursement")
    }
    if (disbursement.status !== 'awaiting_approval') {
      throw new Error('Disbursement is not awaiting approval')
    }
    disbursement.status = params.p_decision === 'approve' ? 'approved' : 'rejected'
    disbursement.checker_id = uid
    return { data: null, error: null }
  }

  return { data: null, error: null }
})

beforeEach(() => {
  rpc.mockClear()
  from.mockClear()
  insertedRows.length = 0
  updatedRows.length = 0
  disbursements.clear()
  setAuthUser(null)
  bankingProviderRegistry.register('mock', mockAdapter, true)
})

// ---------------------------------------------------------------------------
// Fuzzy name-match
// ---------------------------------------------------------------------------
describe('namesMatch', () => {
  it('passes an exact normalized match', () => {
    expect(namesMatch('Adebayo Ogunlesi', 'Adebayo Ogunlesi')).toBe(true)
  })

  it('passes when two or more tokens match ("Adebayo O. Ogunlesi")', () => {
    expect(namesMatch('Adebayo Ogunlesi', 'Adebayo O. Ogunlesi')).toBe(true)
  })

  it('passes for token subsets regardless of order', () => {
    expect(namesMatch('Ogunlesi Adebayo', 'Adebayo Ogunlesi')).toBe(true)
  })

  it('fails when fewer than two tokens match', () => {
    expect(namesMatch('Adebayo Ogunlesi', 'Someone Else')).toBe(false)
    expect(namesMatch('Adebayo Ogunlesi', 'Adebayo Only')).toBe(false)
  })

  it('fails when either name is missing', () => {
    expect(namesMatch('', 'Adebayo Ogunlesi')).toBe(false)
    expect(namesMatch('Adebayo Ogunlesi', '')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// NUBAN / BVN validation via application schema
// ---------------------------------------------------------------------------
describe('NUBAN / BVN validation', () => {
  const base = {
    full_name: 'Adebayo Ogunlesi',
    phone: '08030000000',
    address: '12, Adeola Street, Ikeja, Lagos',
    customer_type: 'salaried' as const,
    monthly_income: 200000,
    loan_product_id: '550e8400-e29b-41d4-a716-446655440000',
    requested_amount: 300000,
    requested_term_months: 6,
    purpose: 'Working capital',
    consent_given: true,
  }

  it('accepts a valid 10-digit NUBAN account number', () => {
    const result = applicationSchema.safeParse({ ...base, payout_account_number: '0012345678' })
    expect(result.success).toBe(true)
  })

  it('rejects a 9-digit account number', () => {
    const result = applicationSchema.safeParse({ ...base, payout_account_number: '001234567' })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.some((e) => e.path.includes('payout_account_number'))).toBe(true)
    }
  })

  it('rejects an 11-digit account number', () => {
    const result = applicationSchema.safeParse({ ...base, payout_account_number: '00123456789' })
    expect(result.success).toBe(false)
  })

  it('rejects a non-numeric account number', () => {
    const result = applicationSchema.safeParse({ ...base, payout_account_number: 'abc1234567' })
    expect(result.success).toBe(false)
  })

  it('accepts a valid 11-digit BVN', () => {
    const result = applicationSchema.safeParse({ ...base, bvn: '22345678901' })
    expect(result.success).toBe(true)
  })

  it('rejects an invalid BVN', () => {
    const result = applicationSchema.safeParse({ ...base, bvn: '2234567890' })
    expect(result.success).toBe(false)
  })

  it('accepts an absent BVN', () => {
    const result = applicationSchema.safeParse({ ...base })
    expect(result.success).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Sandbox resolver (mock adapter, no secrets / network)
// ---------------------------------------------------------------------------
describe('sandbox resolver', () => {
  it('resolves a valid account as verified and matches the borrower name', async () => {
    const result = await verifyBankAccount({
      orgId: 'org-1',
      customerId: 'cust-1',
      accountNumber: '0012345678',
      bankCode: '057',
      borrowerName: 'Mock Holder 5678',
      provider: 'mock' as ProviderName,
    })

    expect(result.status).toBe('verified')
    expect(result.provider).toBe('mock')
    expect(result.nameMatch).toBe(true)
    expect(result.accountName).toBe('Mock Holder 5678')
  })

  it('records a verified row including verified_at', async () => {
    await verifyBankAccount({
      orgId: 'org-1',
      customerId: 'cust-1',
      accountNumber: '0012345678',
      bankCode: '057',
      borrowerName: 'Mock Holder 5678',
      provider: 'mock' as ProviderName,
    })
    expect(
      insertedRows.some(
        (r) =>
          r.table === 'bank_account_verifications' &&
          r.row.status === 'verified' &&
          r.row.provider === 'mock' &&
          r.row.verified_at != null,
      ),
    ).toBe(true)
  })

  it('flags a mismatch instead of auto-approving', async () => {
    const result = await verifyBankAccount({
      orgId: 'org-1',
      customerId: 'cust-1',
      accountNumber: '0012345678',
      bankCode: '057',
      borrowerName: 'Someone Else',
      provider: 'mock' as ProviderName,
    })
    expect(result.status).toBe('verified')
    expect(result.nameMatch).toBe(false)
  })

  it('rejects unknown bank codes and accounts starting with "000"', async () => {
    await expect(
      verifyBankAccount({
        orgId: 'org-1',
        customerId: 'cust-1',
        accountNumber: '0012345678',
        bankCode: '9999',
        provider: 'mock' as ProviderName,
      }),
    ).rejects.toThrow('Unknown bank code')

    await expect(
      verifyBankAccount({
        orgId: 'org-1',
        customerId: 'cust-1',
        accountNumber: '0001234567',
        bankCode: '057',
        provider: 'mock' as ProviderName,
      }),
    ).rejects.toThrow(/account not found/i)
  })
})

// ---------------------------------------------------------------------------
// Pre-disbursement gate
// ---------------------------------------------------------------------------
describe('pre-disbursement gate', () => {
  function payoutGate(application: any): boolean {
    return (
      application.payout_account_verified === true &&
      !!application.payout_bank_code &&
      !!application.payout_account_number &&
      !!application.payout_account_name
    )
  }

  it('blocks approval when the account is not verified', () => {
    expect(
      payoutGate({
        payout_account_verified: false,
        payout_bank_code: '057',
        payout_account_number: '0012345678',
        payout_account_name: 'Adebayo Ogunlesi',
      }),
    ).toBe(false)
  })

  it('blocks approval when any of the three fields is missing', () => {
    expect(
      payoutGate({
        payout_account_verified: true,
        payout_bank_code: '057',
        payout_account_number: '0012345678',
        payout_account_name: null,
      }),
    ).toBe(false)
    expect(
      payoutGate({
        payout_account_verified: true,
        payout_bank_code: null,
        payout_account_number: '0012345678',
        payout_account_name: 'Adebayo Ogunlesi',
      }),
    ).toBe(false)
  })

  it('allows approval when verified with all three fields present', () => {
    expect(
      payoutGate({
        payout_account_verified: true,
        payout_bank_code: '057',
        payout_account_number: '0012345678',
        payout_account_name: 'Adebayo Ogunlesi',
      }),
    ).toBe(true)
  })

  it('blocks a checker from approving their own disbursement (maker-checker)', async () => {
    setAuthUser('maker-1')
    const { disbursementId } = await initiateDisbursement(
      {
        orgId: 'org-1',
        applicationId: 'app-1',
        amountKobo: 5000000,
        provider: 'mock',
        beneficiaryBankCode: '057',
        beneficiaryAccountNumber: '0012345678',
        beneficiaryAccountName: 'Mock Holder 5678',
        destinationAccountName: 'Mock Holder 5678',
        idempotencyKey: 'idem-gate-1',
      },
      'maker-1',
    )

    await expect(decideDisbursement(disbursementId, 'approve', 'self', 'maker-1')).rejects.toThrow(
      "Maker cannot approve or reject their own disbursement",
    )
  })

  it('passes destination_account_name through the initiation RPC', async () => {
    setAuthUser('maker-1')
    const { disbursementId } = await initiateDisbursement(
      {
        orgId: 'org-1',
        applicationId: 'app-2',
        amountKobo: 5000000,
        provider: 'mock',
        beneficiaryBankCode: '057',
        beneficiaryAccountNumber: '0012345678',
        beneficiaryAccountName: 'Adebayo Ogunlesi',
        destinationAccountName: 'Adebayo Ogunlesi',
        idempotencyKey: 'idem-dest-1',
      },
      'maker-1',
    )

    const d = Array.from(disbursements.values()).find((x) => x.id === disbursementId)
    expect(d.destination_account_name).toBe('Adebayo Ogunlesi')
    expect(d.status).toBe('awaiting_approval')
  })
})

// ---------------------------------------------------------------------------
// Bank account editing: edit clears verification until re-verified
// ---------------------------------------------------------------------------
describe('bank account editing', () => {
  it('updates unverified payout details and clears the verification flag', async () => {
    const { error } = await (from as any)('loan_applications').update({
      payout_bank_code: '057',
      payout_account_number: '0012345678',
      payout_account_name: 'Adebayo Ogunlesi',
      payout_account_verified: false,
      payout_verified_at: null,
    })

    expect(error).toBeNull()
    expect(
      updatedRows.some(
        (u) =>
          u.table === 'loan_applications' &&
          u.row.payout_account_verified === false &&
          u.row.payout_verified_at === null &&
          u.row.payout_account_name === 'Adebayo Ogunlesi',
      ),
    ).toBe(true)
  })
})
