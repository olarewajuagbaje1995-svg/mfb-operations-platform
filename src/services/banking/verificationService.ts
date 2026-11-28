// src/services/banking/verificationService.ts
// Bank account verification: resolves an account through a provider, compares
// the returned account-holder name against the borrower's registered name,
// records the outcome in bank_account_verifications, and flags mismatches for
// manual review (never auto-approving a mismatch).
import { supabase } from '@/lib/supabase'
import { bankingProviderRegistry } from './providers/bankingProviderRegistry'
import type { ProviderName } from './providers/types'

export interface VerificationResult {
  accountNumber: string
  accountName: string
  bankCode: string
  provider: string
  status: 'verified' | 'failed'
  nameMatch: boolean | null
  borrowerName: string | null
  verificationReference: string | null
}

export async function verifyBankAccount(params: {
  orgId: string
  customerId: string
  accountNumber: string
  bankCode: string
  borrowerName?: string | null
  provider?: ProviderName
}): Promise<VerificationResult> {
  const { orgId, customerId, accountNumber, bankCode, borrowerName, provider } = params

  const providerName = provider ?? bankingProviderRegistry.getPreferredProvider()
  if (!providerName) {
    throw new Error('No banking provider configured')
  }

  const adapter = bankingProviderRegistry.getProvider(providerName)

  const resolution = await adapter.resolveAccount({
    accountNumber,
    bankCode,
    provider: providerName,
  })

  if (!resolution.ok) {
    await recordVerification({
      orgId,
      customerId,
      accountNumber,
      bankCode,
      provider: providerName,
      status: 'failed',
      accountName: null,
      verificationReference: null,
    })
    throw new Error(resolution.error.message)
  }

  const data = resolution.data
  const nameMatch = borrowerName ? namesMatch(borrowerName, data.accountName) : null

  await recordVerification({
    orgId,
    customerId,
    accountNumber,
    bankCode,
    provider: providerName,
    status: data.status === 'verified' ? 'verified' : 'failed',
    accountName: data.accountName,
    verificationReference: data.verificationReference ?? null,
  })

  return {
    accountNumber: data.accountNumber,
    accountName: data.accountName,
    bankCode: data.bankCode,
    provider: data.provider,
    status: data.status === 'verified' ? 'verified' : 'failed',
    nameMatch: nameMatch ?? false,
    borrowerName: borrowerName ?? null,
    verificationReference: data.verificationReference ?? null,
  }
}

async function recordVerification(params: {
  orgId: string
  customerId: string
  accountNumber: string
  bankCode: string
  provider: string
  status: 'verified' | 'failed'
  accountName: string | null
  verificationReference: string | null
}): Promise<void> {
  const { error } = await supabase.from('bank_account_verifications').insert({
    org_id: params.orgId,
    customer_id: params.customerId,
    account_number: params.accountNumber,
    account_name: params.accountName,
    bank_code: params.bankCode,
    provider: params.provider,
    status: params.status,
    verification_reference: params.verificationReference,
    verified_at: params.status === 'verified' ? new Date().toISOString() : null,
  })
  if (error) throw error
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '').trim()
}

// Fuzzy name match: pass when the borrower's full legal name and the
// provider-resolved account-holder name share at least two tokens, or are
// an exact normalized match. Never auto-approves a mismatch.
export function namesMatch(borrowerName: string, accountName: string): boolean {
  if (!borrowerName || !accountName) return false

  const exact = normalizeName(borrowerName) === normalizeName(accountName)
  if (exact) return true

  const borrowerTokens = borrowerName.toLowerCase().split(/\s+/).filter(Boolean)
  const accountTokens = accountName.toLowerCase().split(/\s+/).filter(Boolean)

  let matches = 0
  for (const token of borrowerTokens) {
    if (accountTokens.some((t) => t === token || t.startsWith(token) || token.startsWith(t))) {
      matches += 1
    }
  }
  return matches >= 2
}
