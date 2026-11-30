// src/services/banking/verifyBankAndBvnService.ts
// Calls the verify-bank-and-bvn Edge Function (server-side provider secrets).
// Resolves a NUBAN account to a verified account-holder name and checks
// BVN-to-account-name match. Requires an authenticated session (Bearer token
// attached automatically via supabase client).
import { supabase } from '@/lib/supabase'

export interface VerifyBankAndBvnParams {
  accountNumber: string
  bankCode: string
  bvn?: string | null
  borrowerName?: string | null
}

export interface VerifyBankAndBvnResult {
  accountNumber: string
  accountName: string
  bankCode: string
  provider: string
  verificationReference: string | null
  status: string
  bvnMatch: boolean | null
  bvnMasked: string | null
  borrowerName: string | null
}

export async function verifyBankAndBvn(
  params: VerifyBankAndBvnParams,
): Promise<VerifyBankAndBvnResult> {
  const { accountNumber, bankCode, bvn, borrowerName } = params

  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to verify bank account.')
  }

  const edgeFunctionUrl =
    `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/verify-bank-and-bvn`

  const res = await fetch(edgeFunctionUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      account_number: accountNumber,
      bank_code: bankCode,
      bvn: bvn ?? undefined,
      borrower_name: borrowerName ?? undefined,
    }),
  })

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `Verification failed (HTTP ${res.status})`)
  }

  const body = (await res.json()) as VerifyBankAndBvnResult
  return body
}
