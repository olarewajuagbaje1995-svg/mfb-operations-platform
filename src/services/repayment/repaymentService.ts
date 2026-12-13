// src/services/repayment/repaymentService.ts
// Repayment management service backed by Supabase RPCs (0004_repayment_engine.sql).
//
//   * generateRepaymentSchedule  -> generate_repayment_schedule
//   * recordRepayment            -> record_repayment (waterfall allocation)
//   * reverseRepayment           -> reverse_repayment
//
// All monetary amounts are integer kobo. All RPCs are security-definer,
// org-scoped and require auth.uid(); the frontend never trusts calculated
// balances — they are authoritative server-side.
import { supabase } from '@/lib/supabase'

// ---------------------------------------------------------------------------
// Schema-resilient query helper
// ---------------------------------------------------------------------------
//
// The live Supabase schema (ddplmqbamnegfkseikei) may not have every column
// that the migrations assume (e.g. `created_at`). Wrap every ordered fetch in
// safeOrderedQuery so a missing order column falls back to unordered results.

async function safeOrderedQuery<T>(
  withOrder: () => any,
  withoutOrder: () => any
): Promise<T[]> {
  try {
    const result = await withOrder()
    const { data, error }: { data: T[] | null; error: any } = result
    if (error) throw error
    return data ?? []
  } catch {
    const result = await withoutOrder()
    const { data, error }: { data: T[] | null; error: any } = result
    if (error) throw error
    return data ?? []
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RepaymentScheduleParams {
  loanAccountId: string
}

export interface RepaymentScheduleResult {
  scheduleId: string
}

export interface RecordRepaymentParams {
  loanAccountId: string
  amountKobo: number
  channel: 'online_provider' | 'bank_transfer' | 'manual_entry'
  providerReference?: string | null
  idempotencyKey: string
  reference?: string | null
}

export interface RecordRepaymentResult {
  repaymentId: string
  status: string
}

export interface ReverseRepaymentParams {
  repaymentId: string
  reason: string
  reversedBy?: string | null
}

export interface RepaymentInstallment {
  id: string
  installmentNumber: number
  dueDate: string | null
  principalDueKobo: number
  interestDueKobo: number
  penaltyDueKobo: number
  totalDueKobo: number
  amountPaidKobo: number
  status: string
  paidAt: string | null
}

export interface RepaymentSchedule {
  id: string
  reference: string
  loanAccountId: string
  totalAmountKobo: number
  currency: string
  installmentCount: number
  frequency: string
  interestMethod: string | null
  status: string
  amountOutstandingKobo: number
  createdAt: string | null
  installments: RepaymentInstallment[]
}

export interface RepaymentRecord {
  id: string
  reference: string
  loanAccountId: string
  amountKobo: number
  currency: string
  status: string
  channel: string | null
  providerReference: string | null
  idempotencyKey: string
  allocationStatus: string | null
  createdAt: string | null
}

export async function generateRepaymentSchedule(
  params: RepaymentScheduleParams
): Promise<RepaymentScheduleResult> {
  const { data, error } = await supabase.rpc('generate_repayment_schedule', {
    p_loan_account_id: params.loanAccountId,
  })
  if (error) throw new Error(error.message || 'Failed to generate repayment schedule.')
  return { scheduleId: String(data) }
}

export async function recordRepayment(
  params: RecordRepaymentParams
): Promise<RecordRepaymentResult> {
  const { data, error } = await supabase.rpc('record_repayment', {
    p_loan_account_id: params.loanAccountId,
    p_amount_kobo: params.amountKobo,
    p_channel: params.channel,
    p_provider_reference: params.providerReference ?? null,
    p_idempotency_key: params.idempotencyKey,
    p_reference: params.reference ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to record repayment.')
  return {
    repaymentId: String((data as any)?.repaymentId ?? data),
    status: String((data as any)?.status ?? 'recorded'),
  }
}

export async function reverseRepayment(
  params: ReverseRepaymentParams
): Promise<void> {
  const { error } = await supabase.rpc('reverse_repayment', {
    p_repayment_id: params.repaymentId,
    p_reason: params.reason,
    p_reversed_by: params.reversedBy ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to reverse repayment.')
}

// ---------------------------------------------------------------------------
// Read helpers (fetch schedules, installments and repayments for a loan account)
// ---------------------------------------------------------------------------

export async function fetchRepaymentSchedule(loanAccountId: string): Promise<RepaymentSchedule | null> {
  try {
    const { data, error } = await supabase
      .from('repayment_schedules')
      .select('*')
      .eq('loan_account_id', loanAccountId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw error
    if (!data) return null
    return data as unknown as RepaymentSchedule
  } catch (err: any) {
    // `created_at` may not exist on live schema — retry without ordering
    const { data, error } = await supabase
      .from('repayment_schedules')
      .select('*')
      .eq('loan_account_id', loanAccountId)
      .limit(1)
      .maybeSingle()
    if (error) throw new Error(error.message || 'Failed to fetch repayment schedule.')
    if (!data) return null
    return data as unknown as RepaymentSchedule
  }
}

export async function fetchInstallments(
  scheduleId: string
): Promise<RepaymentInstallment[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('repayment_installments')
        .select('*')
        .eq('repayment_schedule_id', scheduleId)
        .order('installment_number', { ascending: true }),
    () =>
      supabase.from('repayment_installments').select('*').eq('repayment_schedule_id', scheduleId)
  )
  return rows as unknown as RepaymentInstallment[]
}

export async function fetchInstallmentsByLoanAccount(
  loanAccountId: string
): Promise<RepaymentInstallment[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('repayment_installments')
        .select('*')
        .eq('loan_account_id', loanAccountId)
        .order('installment_number', { ascending: true }),
    () => supabase.from('repayment_installments').select('*').eq('loan_account_id', loanAccountId)
  )
  return rows as unknown as RepaymentInstallment[]
}

export async function fetchRepaymentsByLoanAccount(
  loanAccountId: string
): Promise<RepaymentRecord[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('repayments')
        .select('*')
        .eq('loan_account_id', loanAccountId)
        .order('created_at', { ascending: false }),
    () => supabase.from('repayments').select('*').eq('loan_account_id', loanAccountId)
  )
  return rows as unknown as RepaymentRecord[]
}

export async function fetchSuspenseItemsByLoanAccount(
  loanAccountId: string
): Promise<Array<{ id: string; reference: string; amountKobo: number; status: string; description: string | null; createdAt: string | null }>> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('suspense_items')
        .select('id, reference, amount_kobo, status, description, created_at')
        .eq('loan_account_id', loanAccountId)
        .order('created_at', { ascending: false }),
    () =>
      supabase
        .from('suspense_items')
        .select('id, reference, amount_kobo, status, description, created_at')
        .eq('loan_account_id', loanAccountId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    reference: row.reference,
    amountKobo: row.amount_kobo,
    status: row.status,
    description: row.description,
    createdAt: row.created_at,
  }))
}

export async function fetchLoanAccounts(orgId: string): Promise<Array<{
  id: string
  reference: string
  customerId: string | null
  principalAmountKobo: number
  status: string
  amountOutstandingKobo: number
  totalPaidKobo: number
  frequency: string
  interestMethod: string
}>> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('loan_accounts')
        .select('id, reference, customer_id, principal_amount_kobo, status, amount_outstanding_kobo, total_paid_kobo, frequency, interest_method')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false }),
    () =>
      supabase
        .from('loan_accounts')
        .select('id, reference, customer_id, principal_amount_kobo, status, amount_outstanding_kobo, total_paid_kobo, frequency, interest_method')
        .eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    reference: row.reference,
    customerId: row.customer_id,
    principalAmountKobo: row.principal_amount_kobo,
    status: row.status,
    amountOutstandingKobo: row.amount_outstanding_kobo,
    totalPaidKobo: row.total_paid_kobo,
    frequency: row.frequency,
    interestMethod: row.interest_method,
  }))
}

/**
 * Backfill repayment schedules for active loan accounts that have no
 * `repayment_schedule` rows AND no repayments recorded yet.
 *
 * Safety: `generateRepaymentSchedule` deletes and regenerates all instalments
 * and resets `amount_outstanding_kobo` / `total_paid_kobo`, so we must never
 * call it for loans that already have schedule rows or repayments — that would
 * wipe payment history and reset outstanding balances.
 *
 * Returns the number of schedules generated and skipped.
 */
export async function backfillRepaymentSchedules(
  orgId: string
): Promise<{ generated: number; skipped: number }> {
  const loanAccounts = await fetchLoanAccounts(orgId)
  const activeWithBalance = loanAccounts.filter(
    (la) => (la.status === 'active' || la.status === 'active_loan') &&
      Number(la.amountOutstandingKobo ?? 0) > 0
  )

  const loanIds = activeWithBalance.map((la) => la.id)

  // Find which loan accounts already have repayment_schedule rows or repayments.
  // Loans with either must be skipped — regenerating would reset balances
  // and delete payment history.
  let scheduledLoanIds: Set<string> = new Set()
  let repaidLoanIds: Set<string> = new Set()
  if (loanIds.length > 0) {
    const [schedulesResult, repaymentsResult] = await Promise.all([
      supabase.from('repayment_schedule').select('loan_account_id').in('loan_account_id', loanIds),
      supabase.from('repayments').select('loan_account_id').in('loan_account_id', loanIds),
    ])
    if (schedulesResult.error) throw new Error(schedulesResult.error.message || 'Failed to fetch repayment schedules.')
    if (repaymentsResult.error) throw new Error(repaymentsResult.error.message || 'Failed to fetch repayments.')
    for (const row of schedulesResult.data ?? []) {
      scheduledLoanIds.add(row.loan_account_id)
    }
    for (const row of repaymentsResult.data ?? []) {
      repaidLoanIds.add(row.loan_account_id)
    }
  }

  let generated = 0
  let skipped = 0
  for (const la of activeWithBalance) {
    if (scheduledLoanIds.has(la.id) || repaidLoanIds.has(la.id)) {
      skipped += 1
      continue
    }
    try {
      await generateRepaymentSchedule({ loanAccountId: la.id })
      generated += 1
    } catch (err: any) {
      // Skip loans that cannot be scheduled (e.g. no settled disbursement).
      console.error(`Failed to generate repayment schedule for loan ${la.id}:`, err.message)
    }
  }

  return { generated, skipped }
}
