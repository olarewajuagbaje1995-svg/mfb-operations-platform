// src/services/banking/bankDirectory.ts
// Nigerian bank directory (NIBSS-style codes). Used by the bank account
// verification flow so staff can pick a beneficiary bank from a fixed list
// instead of free-texting a bank code.
//
// NOTE: These codes are the sandbox directory. Before connecting live providers,
// reconcile against the current NIBSS bank directory and provider-specific code
// lists, as codes can be added, retired or reassigned over time.
export interface BankDirectoryEntry {
  bankCode: string
  bankName: string
  ussdCode?: string | null
  isActive: boolean
}

export const bankDirectory: BankDirectoryEntry[] = [
  { bankCode: '011', bankName: 'First Bank of Nigeria', ussdCode: '*894#', isActive: true },
  { bankCode: '014', bankName: 'First City Monument Bank', ussdCode: '*329#', isActive: true },
  { bankCode: '032', bankName: 'Union Bank of Nigeria', ussdCode: '*826#', isActive: true },
  { bankCode: '033', bankName: 'United Bank for Africa', ussdCode: '*919#', isActive: true },
  { bankCode: '035', bankName: 'Wema Bank', ussdCode: '*945#', isActive: true },
  { bankCode: '050', bankName: 'Kuda Bank', ussdCode: '*894#', isActive: true },
  { bankCode: '057', bankName: 'Zenith Bank', ussdCode: '*966#', isActive: true },
  { bankCode: '058', bankName: 'Guaranty Trust Bank', ussdCode: '*737#', isActive: true },
  { bankCode: '068', bankName: 'Standard Chartered Bank', ussdCode: null, isActive: true },
  { bankCode: '070', bankName: 'Fidelity Bank', ussdCode: '*770#', isActive: true },
  { bankCode: '076', bankName: 'Polaris Bank', ussdCode: '*833#', isActive: true },
  { bankCode: '082', bankName: 'Keystone Bank', ussdCode: '*7111#', isActive: true },
  { bankCode: '232', bankName: 'Sterling Bank', ussdCode: '*822#', isActive: true },
  { bankCode: '301', bankName: 'Jaiz Bank', ussdCode: '*388*301#', isActive: true },
  { bankCode: '305', bankName: 'Citibank Nigeria', ussdCode: null, isActive: true },
  { bankCode: '306', bankName: 'Stanbic IBTC Bank', ussdCode: '*909#', isActive: true },
  { bankCode: '317', bankName: 'Providus Bank', ussdCode: null, isActive: true },
  { bankCode: '323', bankName: 'Titan Trust Bank', ussdCode: null, isActive: true },
]

export function findBankByCode(bankCode: string): BankDirectoryEntry | undefined {
  return bankDirectory.find((b) => b.bankCode === bankCode)
}

export function findBankByName(bankName: string): BankDirectoryEntry | undefined {
  return bankDirectory.find((b) => b.bankName.toLowerCase() === bankName.toLowerCase())
}

export function isValidBankCode(bankCode: string): boolean {
  return bankDirectory.some((b) => b.bankCode === bankCode && b.isActive)
}

export function activeBankCodes(): string[] {
  return bankDirectory.filter((b) => b.isActive).map((b) => b.bankCode)
}
