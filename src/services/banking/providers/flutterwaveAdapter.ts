// src/services/banking/providers/flutterwaveAdapter.ts
import { BaseAdapter } from './baseAdapter'
import type {
  AdapterOptions,
  ProviderName,
  AccountResolutionRequest,
  AccountResolutionResult,
  TransferInitiationRequest,
  TransferInitiationResult,
  TransferStatusResult,
  ProviderResult,
} from './types'

export class FlutterwaveAdapter extends BaseAdapter {
  constructor(options: AdapterOptions = {}) {
    super('flutterwave', options)
  }

  async resolveAccount(request: AccountResolutionRequest): Promise<ProviderResult<AccountResolutionResult>> {
    return this.post<AccountResolutionResult>('/banking/resolve-account', {
      provider: 'flutterwave',
      account_number: request.accountNumber,
      bank_code: request.bankCode,
    })
  }

  async initiateTransfer(request: TransferInitiationRequest): Promise<ProviderResult<TransferInitiationResult>> {
    return this.post<TransferInitiationResult>('/banking/initiate-transfer', {
      provider: 'flutterwave',
      amount_kobo: request.amountKobo,
      currency: request.currency,
      beneficiary_bank_code: request.beneficiaryBankCode,
      beneficiary_account_number: request.beneficiaryAccountNumber,
      beneficiary_account_name: request.beneficiaryAccountName,
      reference: request.reference,
      idempotency_key: request.idempotencyKey,
    })
  }

  async enquireTransfer(reference: string): Promise<ProviderResult<TransferStatusResult>> {
    return this.get<TransferStatusResult>(
      `/banking/transfer-status?reference=${encodeURIComponent(reference)}&provider=flutterwave`
    )
  }
}

export const flutterwaveAdapter = new FlutterwaveAdapter()
