// src/services/banking/providers/types.ts
// Common internal interfaces for the provider-independent banking layer.
// All real provider calls route through Supabase Edge Functions (server-side
// secrets). Only the Mock/Sandbox adapter works without network access.

export type ProviderName = 'paystack' | 'flutterwave' | 'monnify' | 'mock'

export interface BankDirectory {
  bankCode: string
  bankName: string
  ussdCode?: string | null
  isActive: boolean
}

export interface AccountResolutionRequest {
  accountNumber: string
  bankCode: string
  provider: ProviderName
}

export interface AccountResolutionResult {
  accountNumber: string
  accountName: string
  bankCode: string
  provider: ProviderName
  verificationReference?: string | null
  status: 'pending' | 'verified' | 'failed'
}

export interface TransferInitiationRequest {
  amountKobo: number
  currency: string
  provider: ProviderName
  beneficiaryBankCode: string
  beneficiaryAccountNumber: string
  beneficiaryAccountName: string
  reference: string
  idempotencyKey: string
}

export interface TransferInitiationResult {
  transferReference: string
  providerReference?: string | null
  status: 'pending' | 'processing' | 'settled' | 'failed' | 'reversed'
  amountKobo: number
}

export interface TransferStatusResult {
  status:
    | 'pending'
    | 'processing'
    | 'settled'
    | 'failed'
    | 'reversed'
    | 'requires_investigation'
  amountKobo: number
  providerReference?: string | null
  failureReason?: string | null
}

export interface BankingError {
  code: string
  message: string
  provider?: ProviderName | null
  retryable: boolean
}

export type ProviderResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: BankingError }

export interface BankingProvider {
  readonly name: ProviderName
  resolveAccount(request: AccountResolutionRequest): Promise<ProviderResult<AccountResolutionResult>>
  initiateTransfer(request: TransferInitiationRequest): Promise<ProviderResult<TransferInitiationResult>>
  enquireTransfer(reference: string): Promise<ProviderResult<TransferStatusResult>>
}

export interface AdapterOptions {
  baseUrl?: string
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
}
