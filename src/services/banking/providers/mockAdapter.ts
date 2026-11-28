// src/services/banking/providers/mockAdapter.ts
// Deterministic sandbox adapter. Works entirely without network access and is
// used for automated tests and local verification when live provider keys are
// absent. No secret keys are required.
import {
  ProviderName,
  ProviderResult,
  AccountResolutionRequest,
  AccountResolutionResult,
  TransferInitiationRequest,
  TransferInitiationResult,
  TransferStatusResult,
  BankingError,
  BankingProvider,
} from './types'

const bankNames: Record<string, string> = {
  '011': 'First Bank of Nigeria',
  '014': 'First City Monument Bank',
  '032': 'Union Bank of Nigeria',
  '033': 'United Bank for Africa',
  '035': 'Wema Bank',
  '050': 'Kuda Bank',
  '057': 'Zenith Bank',
  '058': 'Guaranty Trust Bank',
  '068': 'Standard Chartered Bank',
  '070': 'Fidelity Bank',
  '076': 'Polaris Bank',
  '082': 'Keystone Bank',
  '084': 'Trustbank',
  '0901': 'Prospare',
}

function bankError(code: string, message: string, retryable = false): BankingError {
  return { code, message, provider: 'mock', retryable }
}

export class MockAdapter implements BankingProvider {
  readonly name: ProviderName = 'mock'
  private transfers = new Map<string, TransferInitiationResult>()

  resolveAccount(request: AccountResolutionRequest): Promise<ProviderResult<AccountResolutionResult>> {
    const { accountNumber, bankCode } = request
    if (!accountNumber || !bankCode) {
      return Promise.resolve({ ok: false, error: bankError('invalid_request', 'accountNumber and bankCode are required') })
    }
    if (!bankNames[bankCode]) {
      return Promise.resolve({ ok: false, error: bankError('unknown_bank', `Unknown bank code: ${bankCode}`) })
    }
    // Test hook: accounts starting with "000" are not found.
    if (accountNumber.startsWith('000')) {
      return Promise.resolve({ ok: false, error: bankError('account_not_found', 'Account not found') })
    }
    return Promise.resolve({
      ok: true,
      data: {
        accountNumber,
        accountName: `Mock Holder ${accountNumber.slice(-4)}`,
        bankCode,
        provider: 'mock',
        verificationReference: `MOCK-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        status: 'verified',
      },
    })
  }

  initiateTransfer(request: TransferInitiationRequest): Promise<ProviderResult<TransferInitiationResult>> {
    const { idempotencyKey, reference, amountKobo } = request
    // Idempotency: same idempotency key returns the existing transfer.
    if (this.transfers.has(idempotencyKey)) {
      return Promise.resolve({ ok: true, data: this.transfers.get(idempotencyKey)! })
    }
    if (!amountKobo || amountKobo <= 0) {
      return Promise.resolve({ ok: false, error: bankError('invalid_amount', 'amountKobo must be positive') })
    }
    // Test hook: references containing "fail" settle as failed transfers.
    const status = reference.includes('fail') ? 'failed' : 'settled'
    const result: TransferInitiationResult = {
      transferReference: reference,
      providerReference: `MOCK-${Date.now()}`,
      status,
      amountKobo,
    }
    this.transfers.set(idempotencyKey, result)
    return Promise.resolve({ ok: true, data: result })
  }

  enquireTransfer(reference: string): Promise<ProviderResult<TransferStatusResult>> {
    for (const result of this.transfers.values()) {
      if (result.transferReference === reference) {
        return Promise.resolve({
          ok: true,
          data: {
            status: result.status,
            amountKobo: result.amountKobo,
            providerReference: result.providerReference,
            failureReason: undefined,
          },
        })
      }
    }
    return Promise.resolve({ ok: false, error: bankError('not_found', 'Transfer not found') })
  }
}

export const mockAdapter = new MockAdapter()
