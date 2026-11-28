// src/services/banking/providers/paystackAdapter.ts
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

export class PaystackAdapter extends BaseAdapter {
  constructor(options: AdapterOptions = {}) {
    super('paystack', options)
  }

  async resolveAccount(request: AccountResolutionRequest): Promise<ProviderResult<AccountResolutionResult>> {
    return this.post<AccountResolutionResult>('/banking/resolve-account', {
      provider: 'paystack',
      account_number: request.accountNumber,
      bank_code: request.bankCode,
    })
  }

  async initiateTransfer(request: TransferInitiationRequest): Promise<ProviderResult<TransferInitiationResult>> {
    return this.post<TransferInitiationResult>('/banking/initiate-transfer', {
      provider: 'paystack',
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
      `/banking/transfer-status?reference=${encodeURIComponent(reference)}&provider=paystack`
    )
  }
}

export const paystackAdapter = new PaystackAdapter()
