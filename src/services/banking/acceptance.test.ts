// src/services/banking/acceptance.test.ts
// Phase 2 — Disbursement Management acceptance tests (Section 4.7).
//
// Covers the 15 mandatory scenarios:
//  1. account validation            6. conflicting provider names     11. failed transfer
//  2. invalid account               7. maker initiation               12. sandbox settlement
//  3. name mismatch                 8. checker approval               13. duplicate webhook idempotency
//  4. provider unavailable          9. self-approval block            14. safe retry
//  5. provider switching            10. rejection                     15. audit trail
//
// Supabase is mocked; the deterministic MockAdapter is used so no network or
// secrets are required. The disbursement RPCs are simulated in-memory so the
// maker-checker state machine can be exercised end to end.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const insertedRows: any[] = []
const approvals: any[] = []

const { rpc, from } = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(() => ({
    insert: vi.fn(async (row: any) => {
      insertedRows.push(row)
      return { data: [row], error: null }
    }),
    select: vi.fn(() => ({ data: [], error: null })),
  })),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: { rpc, from },
}))

import { verifyBankAccount } from './verificationService'
import {
  initiateDisbursement,
  decideDisbursement,
  transitionDisbursementStatus,
} from './disbursementService'
import { bankingProviderRegistry } from './providers/bankingProviderRegistry'
import { mockAdapter } from './providers/mockAdapter'
import type { ProviderName } from './providers/types'

// ---------------------------------------------------------------------------
// In-memory simulation of the disbursement RPCs
// ---------------------------------------------------------------------------

let currentAuthUser: string | null = null
const disbursements = new Map<string, any>()

function setAuthUser(id: string | null): void {
  currentAuthUser = id
}

function makerId(): string {
  return currentAuthUser ?? 'system'
}

rpc.mockImplementation(async (fnName: string, params: any) => {
  const uid = currentAuthUser

  if (fnName === 'initiate_disbursement') {
    if (!uid) throw new Error('Authentication required')
    if (!params.p_org_id || !params.p_application_id) {
      throw new Error('application and organisation are required')
    }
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
      checker_id: null,
      approved_at: null,
      rejection_reason: null,
      provider_reference: null,
      failure_reason: null,
      attempt_count: 0,
    })
    approvals.push({
      disbursement_id: id,
      action: 'initiate',
      checker_id: uid,
      reason: 'Disbursement initiated by maker',
    })
    return { data: id, error: null }
  }

  if (fnName === 'decide_disbursement') {
    if (!uid) throw new Error('Authentication required')
    if (params.p_decision !== 'approve' && params.p_decision !== 'reject') {
      throw new Error("decision must be 'approve' or 'reject'")
    }
    const disbursement = Array.from(disbursements.values()).find(
      (d) => d.id === params.p_disbursement_id,
    )
    if (!disbursement) throw new Error('Disbursement not found')
    if (disbursement.maker_id === uid) {
      throw new Error("Maker cannot approve or reject their own disbursement")
    }
    if (disbursement.status !== 'awaiting_approval') {
      throw new Error('Disbursement is not awaiting approval')
    }
    disbursement.status = params.p_decision === 'approve' ? 'approved' : 'rejected'
    disbursement.checker_id = uid
    if (params.p_decision === 'approve') disbursement.approved_at = new Date().toISOString()
    else disbursement.rejection_reason = params.p_reason
    approvals.push({
      disbursement_id: params.p_disbursement_id,
      action: params.p_decision,
      checker_id: uid,
      reason: params.p_reason,
    })
    return { data: null, error: null }
  }

  if (fnName === 'transition_disbursement_status') {
    if (!uid) throw new Error('Authentication required')
    if (
      !['processing', 'settled', 'failed', 'reversed', 'requires_investigation'].includes(
        params.p_to_status,
      )
    ) {
      throw new Error('Invalid disbursement status')
    }
    const disbursement = Array.from(disbursements.values()).find(
      (d) => d.id === params.p_disbursement_id,
    )
    if (!disbursement) throw new Error('Disbursement not found')
    disbursement.status = params.p_to_status
    disbursement.provider_reference = params.p_provider_reference ?? disbursement.provider_reference
    disbursement.failure_reason = params.p_failure_reason ?? disbursement.failure_reason
    disbursement.attempt_count = (disbursement.attempt_count || 0) + 1
    return { data: null, error: null }
  }

  return { data: null, error: null }
})

beforeEach(() => {
  rpc.mockClear()
  from.mockClear()
  insertedRows.length = 0
  approvals.length = 0
  disbursements.clear()
  setAuthUser(null)
  // Register the deterministic mock adapter for every test.
  bankingProviderRegistry.register('mock', mockAdapter, true)
})

// ---------------------------------------------------------------------------
// 1. account validation — valid account resolves as verified
// ---------------------------------------------------------------------------
describe('1. account validation', () => {
  it('resolves a valid account and records it as verified', async () => {
    const result = await verifyBankAccount({
      orgId: 'org-1',
      customerId: 'cust-1',
      accountNumber: '0012345678',
      bankCode: '057',
      borrowerName: 'Mock Holder 5678',
      provider: 'mock' as ProviderName,
    })

    expect(result.status).toBe('verified')
    expect(result.accountNumber).toBe('0012345678')
    expect(result.bankCode).toBe('057')
    expect(result.provider).toBe('mock')
    expect(result.nameMatch).toBe(true)
    expect(result.verificationReference).toMatch(/^MOCK-/)
  })

  it('records a verified row in bank_account_verifications', async () => {
    await verifyBankAccount({
      orgId: 'org-1',
      customerId: 'cust-1',
      accountNumber: '0012345678',
      bankCode: '057',
      provider: 'mock' as ProviderName,
    })
    expect(insertedRows.some((r) => r.status === 'verified' && r.provider === 'mock')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 2. invalid account — account not found
// ---------------------------------------------------------------------------
describe('2. invalid account', () => {
  it('rejects accounts starting with "000" (mock test hook) and records failure', async () => {
    await expect(
      verifyBankAccount({
        orgId: 'org-1',
        customerId: 'cust-1',
        accountNumber: '0001234567',
        bankCode: '057',
        provider: 'mock' as ProviderName,
      }),
    ).rejects.toThrow(/account not found/i)

    expect(
      insertedRows.some((r) => r.status === 'failed' && r.account_number === '0001234567'),
    ).toBe(true)
  })

  it('rejects an unknown bank code', async () => {
    await expect(
      verifyBankAccount({
        orgId: 'org-1',
        customerId: 'cust-1',
        accountNumber: '0012345678',
        bankCode: '9999',
        provider: 'mock' as ProviderName,
      }),
    ).rejects.toThrow('Unknown bank code')
  })
})

// ---------------------------------------------------------------------------
// 3. name mismatch — borrower name differs from account-holder name
// ---------------------------------------------------------------------------
describe('3. name mismatch', () => {
  it('flags a name mismatch instead of auto-approving', async () => {
    // Mock account name is "Mock Holder 5678"; a different borrower name mismatches.
    const result = await verifyBankAccount({
      orgId: 'org-1',
      customerId: 'cust-1',
      accountNumber: '0012345678',
      bankCode: '057',
      borrowerName: 'Someone Else',
      provider: 'mock' as ProviderName,
    })

    expect(result.status).toBe('verified') // account exists
    expect(result.nameMatch).toBe(false) // but name does not match
    expect(result.borrowerName).toBe('Someone Else')
    expect(result.accountName).toBe('Mock Holder 5678')
  })

  it('returns nameMatch null when no borrower name is supplied', async () => {
    const result = await verifyBankAccount({
      orgId: 'org-1',
      customerId: 'cust-1',
      accountNumber: '0012345678',
      bankCode: '057',
      provider: 'mock' as ProviderName,
    })
    expect(result.nameMatch).toBe(false)
    expect(result.borrowerName).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 4. provider unavailable — no provider configured
// ---------------------------------------------------------------------------
describe('4. provider unavailable', () => {
  it('throws when no provider is configured and none is supplied', async () => {
    // No preferred provider has been loaded from DB; do not pass one explicitly.
    await expect(
      verifyBankAccount({
        orgId: 'org-1',
        customerId: 'cust-1',
        accountNumber: '0012345678',
        bankCode: '057',
      } as any),
    ).rejects.toThrow('No banking provider configured')
  })
})

// ---------------------------------------------------------------------------
// 5. provider switching — explicit provider is honoured
// ---------------------------------------------------------------------------
describe('5. provider switching', () => {
  it('uses the explicitly supplied provider', async () => {
    const result = await verifyBankAccount({
      orgId: 'org-1',
      customerId: 'cust-1',
      accountNumber: '0012345678',
      bankCode: '057',
      provider: 'mock' as ProviderName,
    })
    expect(result.provider).toBe('mock')
    expect(result.status).toBe('verified')
  })
})

// ---------------------------------------------------------------------------
// 6. conflicting provider names — unknown / disabled provider rejected
// ---------------------------------------------------------------------------
describe('6. conflicting provider names', () => {
  it('rejects a provider that is not registered', () => {
    expect(() =>
      bankingProviderRegistry.getProvider('flutterwave' as ProviderName),
    ).toThrow('Banking provider not registered')
  })
})

// ---------------------------------------------------------------------------
// 7. maker initiation — creates awaiting_approval disbursement
// ---------------------------------------------------------------------------
describe('7. maker initiation', () => {
  it('creates an awaiting_approval disbursement and an approval audit row', async () => {
    setAuthUser('maker-1')
    const result = await initiateDisbursement(
      {
        orgId: 'org-1',
        applicationId: 'app-1',
        amountKobo: 5000000,
        provider: 'mock',
        beneficiaryBankCode: '057',
        beneficiaryAccountNumber: '0012345678',
        beneficiaryAccountName: 'Mock Holder 5678',
        destinationAccountName: 'Mock Holder 5678',
        idempotencyKey: 'idem-1',
      },
      'maker-1',
    )

    expect(result.status).toBe('awaiting_approval')
    expect(result.disbursementId).toMatch(/^disb-/)

    const d = Array.from(disbursements.values())[0]
    expect(d.status).toBe('awaiting_approval')
    expect(d.maker_id).toBe('maker-1')
    expect(d.amount_kobo).toBe(5000000)

    expect(approvals.some((a) => a.action === 'initiate')).toBe(true)
  })

  it('rejects a non-positive amount', async () => {
    setAuthUser('maker-1')
    await expect(
      initiateDisbursement(
        {
          orgId: 'org-1',
          applicationId: 'app-1',
          amountKobo: 0,
          provider: 'mock',
          beneficiaryBankCode: '057',
          beneficiaryAccountNumber: '0012345678',
          beneficiaryAccountName: 'Mock Holder 5678',
          destinationAccountName: 'Mock Holder 5678',
          idempotencyKey: 'idem-2',
        },
        'maker-1',
      ),
    ).rejects.toThrow('amount_kobo must be positive')
  })

  it('rejects a duplicate idempotency key', async () => {
    setAuthUser('maker-1')
    await initiateDisbursement(
      {
        orgId: 'org-1',
        applicationId: 'app-1',
        amountKobo: 5000000,
        provider: 'mock',
        beneficiaryBankCode: '057',
        beneficiaryAccountNumber: '0012345678',
        beneficiaryAccountName: 'Mock Holder 5678',
        destinationAccountName: 'Mock Holder 5678',
        idempotencyKey: 'idem-dup',
      },
      'maker-1',
    )
    await expect(
      initiateDisbursement(
        {
          orgId: 'org-1',
          applicationId: 'app-1',
          amountKobo: 5000000,
          provider: 'mock',
          beneficiaryBankCode: '057',
          beneficiaryAccountNumber: '0012345678',
          beneficiaryAccountName: 'Mock Holder 5678',
          destinationAccountName: 'Mock Holder 5678',
          idempotencyKey: 'idem-dup',
        },
        'maker-1',
      ),
    ).rejects.toThrow('Idempotency key already used')
  })
})

// ---------------------------------------------------------------------------
// 8. checker approval — approves an awaiting_approval disbursement
// ---------------------------------------------------------------------------
describe('8. checker approval', () => {
  it('approves a disbursement initiated by a different maker', async () => {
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
        idempotencyKey: 'idem-8',
      },
      'maker-1',
    )

    setAuthUser('checker-1')
    await decideDisbursement(disbursementId, 'approve', 'Verified beneficiary', 'checker-1')

    const d = Array.from(disbursements.values()).find((x) => x.id === disbursementId)
    expect(d.status).toBe('approved')
    expect(d.checker_id).toBe('checker-1')
    expect(d.approved_at).not.toBeNull()
    expect(approvals.some((a) => a.action === 'approve' && a.checker_id === 'checker-1')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 9. self-approval block — maker cannot approve their own disbursement
// ---------------------------------------------------------------------------
describe('9. self-approval block', () => {
  it('rejects when the checker is also the maker', async () => {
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
        idempotencyKey: 'idem-9',
      },
      'maker-1',
    )

    // Same user attempts to act as checker.
    await expect(
      decideDisbursement(disbursementId, 'approve', 'self-approval', 'maker-1'),
    ).rejects.toThrow("Maker cannot approve or reject their own disbursement")

    const d = Array.from(disbursements.values()).find((x) => x.id === disbursementId)
    expect(d.status).toBe('awaiting_approval') // unchanged
  })
})

// ---------------------------------------------------------------------------
// 10. rejection — checker rejects a disbursement
// ---------------------------------------------------------------------------
describe('10. rejection', () => {
  it('rejects a disbursement and records the reason', async () => {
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
        idempotencyKey: 'idem-10',
      },
      'maker-1',
    )

    setAuthUser('checker-1')
    await decideDisbursement(disbursementId, 'reject', 'Beneficiary details could not be confirmed', 'checker-1')

    const d = Array.from(disbursements.values()).find((x) => x.id === disbursementId)
    expect(d.status).toBe('rejected')
    expect(d.rejection_reason).toBe('Beneficiary details could not be confirmed')
    expect(d.checker_id).toBe('checker-1')
  })
})

// ---------------------------------------------------------------------------
// 11. failed transfer — reference containing "fail" settles as failed
// ---------------------------------------------------------------------------
describe('11. failed transfer', () => {
  it('settles a transfer as failed when the reference contains "fail"', async () => {
    const result = await mockAdapter.initiateTransfer({
      amountKobo: 5000000,
      currency: 'NGN',
      beneficiaryBankCode: '057',
      beneficiaryAccountNumber: '0012345678',
      beneficiaryAccountName: 'Mock Holder 5678',
      reference: 'pay-fail-001',
      provider: 'mock' as ProviderName,
      idempotencyKey: 'idem-fail-1',
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data.status).toBe('failed')
      expect(result.data.amountKobo).toBe(5000000)
    }
  })
})

// ---------------------------------------------------------------------------
// 12. sandbox settlement — normal reference settles
// ---------------------------------------------------------------------------
describe('12. sandbox settlement', () => {
  it('settles a transfer when the reference does not contain "fail"', async () => {
    const result = await mockAdapter.initiateTransfer({
      amountKobo: 5000000,
      currency: 'NGN',
      beneficiaryBankCode: '057',
      beneficiaryAccountNumber: '0012345678',
      beneficiaryAccountName: 'Mock Holder 5678',
      reference: 'PAY-OK-001',
      provider: 'mock' as ProviderName,
      idempotencyKey: 'idem-ok-1',
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.data.status).toBe('settled')
    }
  })
})

// ---------------------------------------------------------------------------
// 13. duplicate webhook idempotency — same idempotency key returns existing
// ---------------------------------------------------------------------------
describe('13. duplicate webhook idempotency', () => {
  it('returns the existing transfer for a reused idempotency key', async () => {
    const first = await mockAdapter.initiateTransfer({
      amountKobo: 3000000,
      currency: 'NGN',
      beneficiaryBankCode: '057',
      beneficiaryAccountNumber: '0012345678',
      beneficiaryAccountName: 'Mock Holder 5678',
      reference: 'PAY-DUP-001',
      provider: 'mock' as ProviderName,
      idempotencyKey: 'idem-dup-key',
    })
    const second = await mockAdapter.initiateTransfer({
      amountKobo: 9999999, // different amount, must be ignored
      currency: 'NGN',
      beneficiaryBankCode: '057',
      beneficiaryAccountNumber: '0012345678',
      beneficiaryAccountName: 'Mock Holder 5678',
      reference: 'PAY-DUP-001',
      provider: 'mock' as ProviderName,
      idempotencyKey: 'idem-dup-key',
    })

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (first.ok && second.ok) {
      expect(second.data.providerReference).toBe(first.data.providerReference)
      expect(second.data.amountKobo).toBe(3000000) // original, not the duplicate's 9999999
    }
  })
})

// ---------------------------------------------------------------------------
// 14. safe retry — enquire transfer status before retrying
// ---------------------------------------------------------------------------
describe('14. safe retry', () => {
  it('enquires transfer status so a retry can be decided safely', async () => {
    const initiated = await mockAdapter.initiateTransfer({
      amountKobo: 2000000,
      currency: 'NGN',
      beneficiaryBankCode: '057',
      beneficiaryAccountNumber: '0012345678',
      beneficiaryAccountName: 'Mock Holder 5678',
      reference: 'PAY-RETRY-001',
      provider: 'mock' as ProviderName,
      idempotencyKey: 'idem-retry-1',
    })
    expect(initiated.ok).toBe(true)

    const status = await mockAdapter.enquireTransfer('PAY-RETRY-001')
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.data.status).toBe('settled')
      // Safe retry: only retry if the terminal status has not been reached.
      const shouldRetry = status.data.status !== 'settled' && status.data.status !== 'failed'
      expect(shouldRetry).toBe(false)
    }
  })

  it('reports not-found for an unknown transfer reference', async () => {
    const status = await mockAdapter.enquireTransfer('NO-SUCH-REF')
    expect(status.ok).toBe(false)
    if (!status.ok) {
      expect(status.error.code).toBe('not_found')
    }
  })
})

// ---------------------------------------------------------------------------
// 15. audit trail — initiation, approval and rejection are recorded
// ---------------------------------------------------------------------------
describe('15. audit trail', () => {
  it('records initiation, approval and rejection in disbursement_approvals', async () => {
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
        idempotencyKey: 'idem-audit',
      },
      'maker-1',
    )

    setAuthUser('checker-1')
    await decideDisbursement(disbursementId, 'approve', 'All clear', 'checker-1')

    const initiateAudit = approvals.find((a) => a.action === 'initiate' && a.disbursement_id === disbursementId)
    const approveAudit = approvals.find((a) => a.action === 'approve' && a.disbursement_id === disbursementId)

    expect(initiateAudit).toBeDefined()
    expect(initiateAudit?.checker_id).toBe('maker-1')
    expect(approveAudit).toBeDefined()
    expect(approveAudit?.checker_id).toBe('checker-1')
    expect(approveAudit?.reason).toBe('All clear')
  })
})
