// src/services/accounting/accountingService.ts
// Accounting & reconciliation service backed by Supabase RPCs
// (0005_accounting_and_reconciliation.sql).
//
//   * postJournalEntry        -> post_journal_entry (balanced double-entry)
//   * reverseJournalEntry     -> reverse_journal_entry (authorised reversal)
//   * postFinancialEvent      -> post_financial_event (two-line convenience)
//   * createReconBatch        -> create_recon_batch
//   * addReconLine            -> add_recon_line
//   * matchReconLine          -> match_recon_line
//   * createReconException    -> create_recon_exception
//   * resolveReconException   -> resolve_recon_exception
//   * completeReconBatch      -> complete_recon_batch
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
// that the migrations assume (e.g. `created_at`, `updated_at`). Wrap every
// ordered fetch in safeOrderedQuery so a missing order column falls back to
// unordered results instead of crashing the page.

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
    // Order column may not exist on the live schema — fall back to unordered
    const result = await withoutOrder()
    const { data, error }: { data: T[] | null; error: any } = result
    if (error) throw error
    return data ?? []
  }
}

// ---------------------------------------------------------------------------
// Post a balanced double-entry journal entry
// ---------------------------------------------------------------------------

export interface JournalLine {
  accountCode: string
  debitKobo: number
  creditKobo: number
  description?: string | null
}

export interface PostJournalEntryParams {
  orgId: string
  reference: string
  transactionDate: string
  description: string
  sourceType?:
    | 'disbursement'
    | 'repayment'
    | 'expense'
    | 'adjustment'
    | 'reversal'
    | 'opening_balance'
    | null
  sourceReference?: string | null
  idempotencyKey?: string | null
  lines: JournalLine[]
}

export interface PostJournalEntryResult {
  journalEntryId: string
}

export async function postJournalEntry(
  params: PostJournalEntryParams
): Promise<PostJournalEntryResult> {
  const { data, error } = await supabase.rpc('post_journal_entry', {
    p_org_id: params.orgId,
    p_reference: params.reference,
    p_transaction_date: params.transactionDate,
    p_description: params.description,
    p_source_type: params.sourceType ?? null,
    p_source_reference: params.sourceReference ?? null,
    p_idempotency_key: params.idempotencyKey ?? null,
    p_lines: params.lines.map((l) => ({
      account_code: l.accountCode,
      debit_kobo: l.debitKobo,
      credit_kobo: l.creditKobo,
      description: l.description ?? null,
    })),
  })
  if (error) throw new Error(error.message || 'Failed to post journal entry.')
  return { journalEntryId: String(data) }
}

// ---------------------------------------------------------------------------
// Reverse a posted journal entry
// ---------------------------------------------------------------------------

export interface ReverseJournalEntryParams {
  journalEntryId: string
  reason: string
  reversedBy?: string | null
}

export async function reverseJournalEntry(
  params: ReverseJournalEntryParams
): Promise<void> {
  const { error } = await supabase.rpc('reverse_journal_entry', {
    p_journal_entry_id: params.journalEntryId,
    p_reason: params.reason,
    p_reversed_by: params.reversedBy ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to reverse journal entry.')
}

// ---------------------------------------------------------------------------
// Post a generic financial event (two-line convenience wrapper)
// ---------------------------------------------------------------------------

export interface PostFinancialEventParams {
  orgId: string
  eventType:
    | 'disbursement'
    | 'repayment'
    | 'fee'
    | 'expense'
    | 'reversal'
    | 'adjustment'
  eventReference: string
  amountKobo: number
  debitAccount: string
  creditAccount: string
  description: string
  idempotencyKey: string
}

export interface PostFinancialEventResult {
  journalEntryId: string
}

export async function postFinancialEvent(
  params: PostFinancialEventParams
): Promise<PostFinancialEventResult> {
  const { data, error } = await supabase.rpc('post_financial_event', {
    p_org_id: params.orgId,
    p_event_type: params.eventType,
    p_event_reference: params.eventReference,
    p_amount_kobo: params.amountKobo,
    p_debit_account: params.debitAccount,
    p_credit_account: params.creditAccount,
    p_description: params.description,
    p_idempotency_key: params.idempotencyKey,
  })
  if (error) throw new Error(error.message || 'Failed to post financial event.')
  return { journalEntryId: String(data) }
}

// ---------------------------------------------------------------------------
// Reconciliation batches
// ---------------------------------------------------------------------------

export interface CreateReconBatchParams {
  orgId: string
  statementDate: string
  source?: 'csv' | 'ofx' | 'api'
  openedBalanceKobo?: number
}

export interface CreateReconBatchResult {
  batchId: string
}

export async function createReconBatch(
  params: CreateReconBatchParams
): Promise<CreateReconBatchResult> {
  const { data, error } = await supabase.rpc('create_recon_batch', {
    p_org_id: params.orgId,
    p_statement_date: params.statementDate,
    p_source: params.source ?? 'csv',
    p_opened_balance_kobo: params.openedBalanceKobo ?? 0,
  })
  if (error) throw new Error(error.message || 'Failed to create reconciliation batch.')
  return { batchId: String(data) }
}

// ---------------------------------------------------------------------------
// Reconciliation lines
// ---------------------------------------------------------------------------

export interface AddReconLineParams {
  batchId: string
  lineType: 'bank_statement' | 'internal_record'
  reference: string
  transactionDate: string
  amountKobo: number
  currency?: string
  description?: string | null
}

export interface AddReconLineResult {
  lineId: string
}

export async function addReconLine(
  params: AddReconLineParams
): Promise<AddReconLineResult> {
  const { data, error } = await supabase.rpc('add_recon_line', {
    p_batch_id: params.batchId,
    p_line_type: params.lineType,
    p_reference: params.reference,
    p_transaction_date: params.transactionDate,
    p_amount_kobo: params.amountKobo,
    p_currency: params.currency ?? 'NGN',
    p_description: params.description ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to add reconciliation line.')
  return { lineId: String(data) }
}

// ---------------------------------------------------------------------------
// Match a bank-statement line to an internal record
// ---------------------------------------------------------------------------

export interface MatchReconLineParams {
  batchId: string
  bankLineId: string
  internalLineId: string
  matchType: 'exact' | 'partial'
  matchedAmountKobo: number
  matchedBy?: string | null
}

export async function matchReconLine(params: MatchReconLineParams): Promise<void> {
  const { error } = await supabase.rpc('match_recon_line', {
    p_batch_id: params.batchId,
    p_bank_line_id: params.bankLineId,
    p_internal_line_id: params.internalLineId,
    p_match_type: params.matchType,
    p_matched_amount_kobo: params.matchedAmountKobo,
    p_matched_by: params.matchedBy ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to match reconciliation line.')
}

// ---------------------------------------------------------------------------
// Reconciliation exceptions
// ---------------------------------------------------------------------------

export interface CreateReconExceptionParams {
  batchId: string
  lineId?: string | null
  exceptionType: 'discrepancy' | 'duplicate' | 'unmatched'
  description: string
}

export interface CreateReconExceptionResult {
  exceptionId: string
}

export async function createReconException(
  params: CreateReconExceptionParams
): Promise<CreateReconExceptionResult> {
  const { data, error } = await supabase.rpc('create_recon_exception', {
    p_batch_id: params.batchId,
    p_line_id: params.lineId ?? null,
    p_exception_type: params.exceptionType,
    p_description: params.description,
  })
  if (error) throw new Error(error.message || 'Failed to create reconciliation exception.')
  return { exceptionId: String(data) }
}

export interface ResolveReconExceptionParams {
  exceptionId: string
  resolution: string
  resolvedBy?: string | null
}

export async function resolveReconException(
  params: ResolveReconExceptionParams
): Promise<void> {
  const { error } = await supabase.rpc('resolve_recon_exception', {
    p_exception_id: params.exceptionId,
    p_resolution: params.resolution,
    p_resolved_by: params.resolvedBy ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to resolve reconciliation exception.')
}

// ---------------------------------------------------------------------------
// Complete a reconciliation batch
// ---------------------------------------------------------------------------

export interface CompleteReconBatchParams {
  batchId: string
  completedBy?: string | null
}

export async function completeReconBatch(
  params: CompleteReconBatchParams
): Promise<void> {
  const { error } = await supabase.rpc('complete_recon_batch', {
    p_batch_id: params.batchId,
    p_completed_by: params.completedBy ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to complete reconciliation batch.')
}

// ---------------------------------------------------------------------------
// Read helpers
// ---------------------------------------------------------------------------

export interface ChartOfAccount {
  id: string
  orgId: string
  code: string
  name: string
  type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'
  parentId: string | null
  isActive: boolean
  createdAt: string | null
  updatedAt: string | null
}

export interface CreateChartOfAccountParams {
  orgId: string
  code: string
  name: string
  type: ChartOfAccount['type']
  parentId?: string | null
}

export async function createChartOfAccount(
  params: CreateChartOfAccountParams
): Promise<ChartOfAccount> {
  const { data, error } = await supabase
    .from('chart_of_accounts')
    .insert({
      org_id: params.orgId,
      code: params.code,
      name: params.name,
      type: params.type,
      parent_id: params.parentId ?? null,
      is_active: true,
    })
    .select()
    .single()
  if (error) throw new Error(error.message || 'Failed to create chart of account.')
  const row = data
  return {
    id: row.id,
    orgId: row.org_id,
    code: row.code,
    name: row.name,
    type: row.type,
    parentId: row.parent_id,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function fetchChartOfAccounts(
  orgId: string
): Promise<ChartOfAccount[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('chart_of_accounts')
        .select('*')
        .eq('org_id', orgId)
        .order('code', { ascending: true }),
    () => supabase.from('chart_of_accounts').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    code: row.code,
    name: row.name,
    type: row.type,
    parentId: row.parent_id,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))
}

export interface JournalEntry {
  id: string
  orgId: string
  reference: string
  transactionDate: string
  description: string
  sourceType: string | null
  sourceReference: string | null
  idempotencyKey: string | null
  totalDebitKobo: number
  totalCreditKobo: number
  status: string
  createdBy: string
  createdAt: string | null
  reversedBy: string | null
  reversedAt: string | null
}

export async function fetchJournalEntries(
  orgId: string
): Promise<JournalEntry[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('journal_entries')
        .select('*')
        .eq('org_id', orgId)
        .order('transaction_date', { ascending: false }),
    () => supabase.from('journal_entries').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    reference: row.reference,
    transactionDate: row.transaction_date,
    description: row.description,
    sourceType: row.source_type,
    sourceReference: row.source_reference,
    idempotencyKey: row.idempotency_key,
    totalDebitKobo: row.total_debit_kobo,
    totalCreditKobo: row.total_credit_kobo,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    reversedBy: row.reversed_by,
    reversedAt: row.reversed_at,
  }))
}

export interface LedgerEntry {
  id: string
  journalEntryId: string
  accountCode: string
  debitKobo: number
  creditKobo: number
  description: string | null
  sourceReference: string | null
  createdAt: string | null
}

export async function fetchLedgerEntries(
  journalEntryId: string
): Promise<LedgerEntry[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('ledger_entries')
        .select('*')
        .eq('journal_entry_id', journalEntryId)
        .order('created_at', { ascending: true }),
    () => supabase.from('ledger_entries').select('*').eq('journal_entry_id', journalEntryId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    journalEntryId: row.journal_entry_id,
    accountCode: row.account_code,
    debitKobo: row.debit_kobo,
    creditKobo: row.credit_kobo,
    description: row.description,
    sourceReference: row.source_reference,
    createdAt: row.created_at,
  }))
}

export interface Expense {
  id: string
  orgId: string
  reference: string
  category: string
  amountKobo: number
  currency: string
  expenseDate: string
  description: string | null
  receiptUrl: string | null
  status: string
  createdBy: string
  createdAt: string | null
  paymentReference: string | null
  journalEntryId: string | null
}

export async function fetchExpenses(orgId: string): Promise<Expense[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('expenses')
        .select('*')
        .eq('org_id', orgId)
        .order('expense_date', { ascending: false }),
    () => supabase.from('expenses').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    reference: row.reference,
    category: row.category,
    amountKobo: row.amount_kobo,
    currency: row.currency,
    expenseDate: row.expense_date,
    description: row.description,
    receiptUrl: row.receipt_url,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    paymentReference: row.payment_reference,
    journalEntryId: row.journal_entry_id,
  }))
}

export interface BankTransaction {
  id: string
  orgId: string
  reference: string
  bankAccount: string | null
  transactionDate: string
  description: string | null
  amountKobo: number
  type: 'credit' | 'debit'
  status: string
  reconciled: boolean
  reconciledBy: string | null
  reconciledAt: string | null
  reconLineId: string | null
  createdAt: string | null
}

export async function fetchBankTransactions(
  orgId: string
): Promise<BankTransaction[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('bank_transactions')
        .select('*')
        .eq('org_id', orgId)
        .order('transaction_date', { ascending: false }),
    () => supabase.from('bank_transactions').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    reference: row.reference,
    bankAccount: row.bank_account,
    transactionDate: row.transaction_date,
    description: row.description,
    amountKobo: row.amount_kobo,
    type: row.type,
    status: row.status,
    reconciled: row.reconciled,
    reconciledBy: row.reconciled_by,
    reconciledAt: row.reconciled_at,
    reconLineId: row.recon_line_id,
    createdAt: row.created_at,
  }))
}

export interface ReconciliationRecord {
  id: string
  orgId: string
  statementReference: string
  statementDate: string
  openingBalanceKobo: number
  closingBalanceKobo: number
  differenceKobo: number
  status: string
  reconciledBy: string | null
  createdAt: string | null
  reconBatchId: string | null
}

export async function fetchReconciliationRecords(
  orgId: string
): Promise<ReconciliationRecord[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('reconciliation_records')
        .select('*')
        .eq('org_id', orgId)
        .order('statement_date', { ascending: false }),
    () => supabase.from('reconciliation_records').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    statementReference: row.statement_reference,
    statementDate: row.statement_date,
    openingBalanceKobo: row.opening_balance_kobo,
    closingBalanceKobo: row.closing_balance_kobo,
    differenceKobo: row.difference_kobo,
    status: row.status,
    reconciledBy: row.reconciled_by,
    createdAt: row.created_at,
    reconBatchId: row.recon_batch_id,
  }))
}

export interface ReconBatch {
  id: string
  orgId: string
  reference: string
  statementDate: string
  source: string
  status: string
  openedBalanceKobo: number
  closingBalanceKobo: number
  differenceKobo: number
  createdBy: string
  createdAt: string | null
  completedBy: string | null
  completedAt: string | null
}

export async function fetchReconBatches(orgId: string): Promise<ReconBatch[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('recon_batches')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false }),
    () => supabase.from('recon_batches').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    reference: row.reference,
    statementDate: row.statement_date,
    source: row.source,
    status: row.status,
    openedBalanceKobo: row.opened_balance_kobo,
    closingBalanceKobo: row.closing_balance_kobo,
    differenceKobo: row.difference_kobo,
    createdBy: row.created_by,
    createdAt: row.created_at,
    completedBy: row.completed_by,
    completedAt: row.completed_at,
  }))
}

export interface ReconLine {
  id: string
  batchId: string
  orgId: string
  lineType: string
  reference: string
  transactionDate: string
  amountKobo: number
  currency: string
  description: string | null
  status: string
  matchedAmountKobo: number
  matchedLineId: string | null
  createdAt: string | null
}

export async function fetchReconLines(batchId: string): Promise<ReconLine[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('recon_lines')
        .select('*')
        .eq('batch_id', batchId)
        .order('transaction_date', { ascending: true }),
    () => supabase.from('recon_lines').select('*').eq('batch_id', batchId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    batchId: row.batch_id,
    orgId: row.org_id,
    lineType: row.line_type,
    reference: row.reference,
    transactionDate: row.transaction_date,
    amountKobo: row.amount_kobo,
    currency: row.currency,
    description: row.description,
    status: row.status,
    matchedAmountKobo: row.matched_amount_kobo,
    matchedLineId: row.matched_line_id,
    createdAt: row.created_at,
  }))
}

export interface ReconMatch {
  id: string
  batchId: string
  bankLineId: string
  internalLineId: string
  matchedAmountKobo: number
  matchType: string
  matchedBy: string
  matchedAt: string | null
}

export async function fetchReconMatches(batchId: string): Promise<ReconMatch[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('recon_matches')
        .select('*')
        .eq('batch_id', batchId)
        .order('matched_at', { ascending: true }),
    () => supabase.from('recon_matches').select('*').eq('batch_id', batchId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    batchId: row.batch_id,
    bankLineId: row.bank_line_id,
    internalLineId: row.internal_line_id,
    matchedAmountKobo: row.matched_amount_kobo,
    matchType: row.match_type,
    matchedBy: row.matched_by,
    matchedAt: row.matched_at,
  }))
}

export interface ReconException {
  id: string
  batchId: string
  lineId: string | null
  exceptionType: string
  description: string
  status: string
  resolution: string | null
  resolvedBy: string | null
  resolvedAt: string | null
  createdAt: string | null
}

export async function fetchReconExceptions(
  batchId: string
): Promise<ReconException[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('recon_exceptions')
        .select('*')
        .eq('batch_id', batchId)
        .order('created_at', { ascending: true }),
    () => supabase.from('recon_exceptions').select('*').eq('batch_id', batchId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    batchId: row.batch_id,
    lineId: row.line_id,
    exceptionType: row.exception_type,
    description: row.description,
    status: row.status,
    resolution: row.resolution,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
  }))
}
