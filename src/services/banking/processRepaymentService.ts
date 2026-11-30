// src/services/banking/processRepaymentService.ts
// Calls the process-repayment Edge Function (server-side) to record a borrower
// repayment against a loan account. Requires an authenticated session.
import { supabase } from '@/lib/supabase'

export interface ProcessRepaymentParams {
  loanAccountId?: string
  applicationId?: string
  amountKobo: number
  reference: string
  idempotencyKey?: string
  paymentMethod?: string
}

export interface ProcessRepaymentResult {
  loanAccountId: string
  amountKobo: number
  reference: string
  idempotencyKey: string
  provider: string
  status: string
  newBalanceKobo: number
  message: string
}

export async function processRepayment(
  params: ProcessRepaymentParams,
): Promise<ProcessRepaymentResult> {
  const { loanAccountId, applicationId, amountKobo, reference, idempotencyKey, paymentMethod } = params

  const { data: { session } } = await supabase.auth.getSession()
  if (!session?.access_token) {
    throw new Error('Authentication required to process repayment.')
  }

  const edgeFunctionUrl =
    `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/process-repayment`

  const res = await fetch(edgeFunctionUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      loan_account_id: loanAccountId ?? undefined,
      application_id: applicationId ?? undefined,
      amount_kobo: amountKobo,
      reference,
      idempotency_key: idempotencyKey ?? `repay-${reference}`,
      payment_method: paymentMethod ?? 'bank_transfer',
    }),
  })

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
    throw new Error(err.error || err.message || `Repayment failed (HTTP ${res.status})`)
  }

  return (await res.json()) as ProcessRepaymentResult
}
