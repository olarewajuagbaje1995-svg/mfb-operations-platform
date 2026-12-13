// src/services/collections/collectionsService.ts
// Collections & EOD Processing service backed by Supabase RPCs
// (0006_collections_and_eod.sql) and RLS-protected collections tables.
//
//   * recordCollectionsLog        -> record_collections_log (recovery activity)
//   * updatePromiseToPayStatus    -> update_promise_to_pay_status (payment comparison)
//   * runEodProcessing            -> run_eod_processing (idempotent EOD run)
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
// Types
// ---------------------------------------------------------------------------

export interface CollectionsAssignment {
  id: string
  orgId: string
  loanApplicationId: string | null
  assignedTo: string
  assignedBy: string
  status: string
  priority: string | null
  dpdBucket: string | null
  dueDate: string | null
  assignedAt: string | null
  completedAt: string | null
}

export interface CreateCollectionsAssignmentParams {
  orgId: string
  loanApplicationId: string | null
  assignedTo: string
  assignedBy: string
  priority?: string | null
  dueDate?: string | null
  dpdBucket?: string | null
}

export interface CreateCollectionsAssignmentResult {
  assignmentId: string
}

export interface CollectionsLog {
  id: string
  assignmentId: string
  contactDate: string | null
  contactChannel: string
  outcome: string
  summary: string | null
  nextActionDate: string | null
  followUpDate: string | null
  createdAt: string | null
}

export interface RecordCollectionsLogParams {
  assignmentId: string
  contactChannel: 'phone' | 'sms' | 'whatsapp' | 'email' | 'visit'
  outcome: string
  summary?: string | null
  nextActionDate?: string | null
  followUpDate?: string | null
}

export interface RecordCollectionsLogResult {
  logId: string
}

export interface PromiseToPay {
  id: string
  orgId: string
  loanApplicationId: string | null
  customerId: string | null
  promisedAmountKobo: number
  promisedDate: string
  status: string
  paidAmountKobo: number
  paidAt: string | null
  fulfilledBy: string | null
  createdAt: string | null
}

export interface CreatePromiseToPayParams {
  orgId: string
  loanApplicationId: string | null
  customerId: string | null
  promisedAmountKobo: number
  promisedDate: string
}

export interface CreatePromiseToPayResult {
  promiseToPayId: string
}

export interface UpdatePromiseToPayStatusParams {
  promiseToPayId: string
  paymentAmountKobo: number
  paymentDate?: string | null
}

export interface NotificationLog {
  id: string
  orgId: string
  recipientType: string
  recipientId: string
  channel: string
  provider: string | null
  reference: string | null
  status: string
  reminderTemplate: string | null
  scheduledFor: string | null
  relatedPromiseToPayId: string | null
  createdAt: string | null
}

export interface EodProcessingLog {
  id: string
  orgId: string
  processingDate: string
  status: string
  recordsProcessed: number
  errorMessage: string | null
  startedAt: string | null
  completedAt: string | null
  idempotencyKey: string | null
}

export interface RunEodProcessingParams {
  orgId: string
  processingDate: string
  idempotencyKey: string
}

export interface RunEodProcessingResult {
  eodLogId: string
}

export interface EodException {
  id: string
  orgId: string
  processingDate: string
  exceptionType: string
  severity: string
  description: string
  amountKobo: number
  relatedId: string | null
  relatedType: string | null
  status: string
  resolvedBy: string | null
  resolvedAt: string | null
  createdAt: string | null
}

export interface DailyPortfolioSnapshot {
  id: string
  orgId: string
  snapshotDate: string
  totalLoans: number
  outstandingPrincipalKobo: number
  par30Kobo: number
  par60Kobo: number
  par90Kobo: number
  createdAt: string | null
}

export interface DpdBucketSummary {
  bucket: string
  loanCount: number
  outstandingPrincipalKobo: number
}

export interface ArrearsFollowup {
  id: string
  orgId: string
  loanAccountId: string | null
  customerId: string | null
  dpdBucket: string | null
  daysOverdue: number
  followUpDate: string | null
  assignedTo: string | null
  status: string
  notes: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface Task {
  id: string
  orgId: string
  title: string
  type: string
  dueDate: string | null
  assignedTo: string | null
  status: string
  relatedType: string | null
  relatedId: string | null
  createdAt: string | null
  updatedAt: string | null
}

// ---------------------------------------------------------------------------
// Collections assignments
// ---------------------------------------------------------------------------

export async function createCollectionsAssignment(
  params: CreateCollectionsAssignmentParams
): Promise<CreateCollectionsAssignmentResult> {
  const { data, error } = await supabase
    .from('collections_assignments')
    .insert({
      org_id: params.orgId,
      loan_application_id: params.loanApplicationId ?? null,
      assigned_to: params.assignedTo,
      assigned_by: params.assignedBy,
      status: 'active',
      priority: params.priority ?? 'medium',
      due_date: params.dueDate ?? null,
      dpd_bucket: params.dpdBucket ?? null,
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message || 'Failed to create collections assignment.')
  return { assignmentId: String(data.id) }
}

export async function fetchCollectionsAssignments(
  orgId: string
): Promise<CollectionsAssignment[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('collections_assignments')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false }),
    () => supabase.from('collections_assignments').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    loanApplicationId: row.loan_application_id,
    assignedTo: row.assigned_to,
    assignedBy: row.assigned_by,
    status: row.status,
    priority: row.priority,
    dpdBucket: row.dpd_bucket,
    dueDate: row.due_date,
    assignedAt: row.assigned_at,
    completedAt: row.completed_at,
  }))
}

export async function updateCollectionsAssignmentDpdBucket(
  assignmentId: string,
  dpdBucket: string
): Promise<void> {
  try {
    const { error } = await supabase
      .from('collections_assignments')
      .update({ dpd_bucket: dpdBucket, updated_at: new Date().toISOString() })
      .eq('id', assignmentId)
    if (error) throw error
    return
  } catch (err: any) {
    const message = err?.message || ''
    // `updated_at` may not exist on the live schema — retry without it
    if (message.includes('updated_at') || message.includes('column')) {
      const { error } = await supabase
        .from('collections_assignments')
        .update({ dpd_bucket: dpdBucket })
        .eq('id', assignmentId)
      if (error) throw new Error(error.message || 'Failed to update collections assignment.')
      return
    }
    throw new Error(message || 'Failed to update collections assignment.')
  }
}

// ---------------------------------------------------------------------------
// Recovery activity logs
// ---------------------------------------------------------------------------

export async function recordCollectionsLog(
  params: RecordCollectionsLogParams
): Promise<RecordCollectionsLogResult> {
  const { data, error } = await supabase.rpc('record_collections_log', {
    p_assignment_id: params.assignmentId,
    p_contact_channel: params.contactChannel,
    p_outcome: params.outcome,
    p_summary: params.summary ?? null,
    p_next_action_date: params.nextActionDate ?? null,
    p_follow_up_date: params.followUpDate ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to record collections log.')
  return { logId: String(data) }
}

export async function fetchCollectionsLogs(
  assignmentId: string
): Promise<CollectionsLog[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('collections_logs')
        .select('*')
        .eq('assignment_id', assignmentId)
        .order('contact_date', { ascending: false }),
    () => supabase.from('collections_logs').select('*').eq('assignment_id', assignmentId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    assignmentId: row.assignment_id,
    contactDate: row.contact_date,
    contactChannel: row.contact_channel,
    outcome: row.outcome,
    summary: row.summary,
    nextActionDate: row.next_action_date,
    followUpDate: row.follow_up_date,
    createdAt: row.created_at,
  }))
}

// ---------------------------------------------------------------------------
// Promise-to-Pay
// ---------------------------------------------------------------------------

export async function createPromiseToPay(
  params: CreatePromiseToPayParams
): Promise<CreatePromiseToPayResult> {
  const { data, error } = await supabase
    .from('promise_to_pay')
    .insert({
      org_id: params.orgId,
      loan_application_id: params.loanApplicationId ?? null,
      customer_id: params.customerId ?? null,
      promised_amount_kobo: params.promisedAmountKobo,
      promised_date: params.promisedDate,
      status: 'pending',
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message || 'Failed to create promise-to-pay.')
  return { promiseToPayId: String(data.id) }
}

export async function fetchPromiseToPays(orgId: string): Promise<PromiseToPay[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('promise_to_pay')
        .select('*')
        .eq('org_id', orgId)
        .order('promised_date', { ascending: true }),
    () => supabase.from('promise_to_pay').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    loanApplicationId: row.loan_application_id,
    customerId: row.customer_id,
    promisedAmountKobo: row.promised_amount_kobo,
    promisedDate: row.promised_date,
    status: row.status,
    paidAmountKobo: row.paid_amount_kobo,
    paidAt: row.paid_at,
    fulfilledBy: row.fulfilled_by,
    createdAt: row.created_at,
  }))
}

export async function updatePromiseToPayStatus(
  params: UpdatePromiseToPayStatusParams
): Promise<void> {
  const { error } = await supabase.rpc('update_promise_to_pay_status', {
    p_promise_to_pay_id: params.promiseToPayId,
    p_payment_amount_kobo: params.paymentAmountKobo,
    p_payment_date: params.paymentDate ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to update promise-to-pay status.')
}

// ---------------------------------------------------------------------------
// Reminder / notification logs
// ---------------------------------------------------------------------------

export async function fetchNotificationLogs(orgId: string): Promise<NotificationLog[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('notification_logs')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false }),
    () => supabase.from('notification_logs').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    recipientType: row.recipient_type,
    recipientId: row.recipient_id,
    channel: row.channel,
    provider: row.provider,
    reference: row.reference,
    status: row.status,
    reminderTemplate: row.reminder_template,
    scheduledFor: row.scheduled_for,
    relatedPromiseToPayId: row.related_promise_to_pay_id,
    createdAt: row.created_at,
  }))
}

export interface CreateNotificationLogParams {
  orgId: string
  recipientType: string
  recipientId: string
  channel: 'sms' | 'email' | 'whatsapp'
  provider?: string | null
  reference?: string | null
  reminderTemplate?: string | null
  scheduledFor?: string | null
  relatedPromiseToPayId?: string | null
}

export async function createNotificationLog(
  params: CreateNotificationLogParams
): Promise<{ notificationLogId: string }> {
  const { data, error } = await supabase
    .from('notification_logs')
    .insert({
      org_id: params.orgId,
      recipient_type: params.recipientType,
      recipient_id: params.recipientId,
      channel: params.channel,
      provider: params.provider ?? null,
      reference: params.reference ?? null,
      status: 'pending',
      reminder_template: params.reminderTemplate ?? null,
      scheduled_for: params.scheduledFor ?? null,
      related_promise_to_pay_id: params.relatedPromiseToPayId ?? null,
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message || 'Failed to create notification log.')
  return { notificationLogId: String(data.id) }
}

// ---------------------------------------------------------------------------
// EOD processing
// ---------------------------------------------------------------------------

export async function runEodProcessing(
  params: RunEodProcessingParams
): Promise<RunEodProcessingResult> {
  const { data, error } = await supabase.rpc('run_eod_processing', {
    p_org_id: params.orgId,
    p_processing_date: params.processingDate,
    p_idempotency_key: params.idempotencyKey,
  })
  if (error) throw new Error(error.message || 'Failed to run EOD processing.')
  return { eodLogId: String(data) }
}

export async function fetchEodProcessingLogs(orgId: string): Promise<EodProcessingLog[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('eod_processing_logs')
        .select('*')
        .eq('org_id', orgId)
        .order('processing_date', { ascending: false }),
    () => supabase.from('eod_processing_logs').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    processingDate: row.processing_date,
    status: row.status,
    recordsProcessed: row.records_processed,
    errorMessage: row.error_message,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    idempotencyKey: row.idempotency_key,
  }))
}

export async function fetchEodExceptions(
  orgId: string,
  processingDate?: string | null
): Promise<EodException[]> {
  let baseQuery = supabase.from('eod_exceptions').select('*').eq('org_id', orgId)
  if (processingDate) {
    baseQuery = baseQuery.eq('processing_date', processingDate)
  }
  const rows = await safeOrderedQuery(
    () =>
      baseQuery.order('created_at', { ascending: false }),
    () => baseQuery
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    processingDate: row.processing_date,
    exceptionType: row.exception_type,
    severity: row.severity,
    description: row.description,
    amountKobo: row.amount_kobo,
    relatedId: row.related_id,
    relatedType: row.related_type,
    status: row.status,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
  }))
}

export async function fetchDailyPortfolioSnapshots(
  orgId: string
): Promise<DailyPortfolioSnapshot[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('daily_portfolio_snapshots')
        .select('*')
        .eq('org_id', orgId)
        .order('snapshot_date', { ascending: false }),
    () => supabase.from('daily_portfolio_snapshots').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    snapshotDate: row.snapshot_date,
    totalLoans: row.total_loans,
    outstandingPrincipalKobo: row.outstanding_principal_kobo,
    par30Kobo: row.par_30_kobo,
    par60Kobo: row.par_60_kobo,
    par90Kobo: row.par_90_kobo,
    createdAt: row.created_at,
  }))
}

// ---------------------------------------------------------------------------
// DPD bucket summary (computed from loan accounts with outstanding balances)
// ---------------------------------------------------------------------------

export async function fetchDpdBucketSummary(
  orgId: string
): Promise<DpdBucketSummary[]> {
  // Active loan accounts with an outstanding principal balance.
  const { data: loanAccounts, error: laError } = await supabase
    .from('loan_accounts')
    .select('id, amount_outstanding_kobo')
    .eq('org_id', orgId)
    .in('status', ['active', 'active_loan'])
  if (laError) throw new Error(laError.message || 'Failed to fetch DPD bucket summary.')

  const outstandingLoans = (loanAccounts ?? []).filter(
    (la) => Number(la.amount_outstanding_kobo ?? 0) > 0
  )

  // Repayment schedules for those loan accounts, to compute days-past-due.
  // The live repayment_schedule stores amounts in Naira (`amount_due`,
  // `amount_paid`); some schema variants may also carry `_kobo` columns.
  // Coalesce both and convert Naira to kobo where needed.
  const loanIds = outstandingLoans.map((la) => la.id)
  let schedulesByLoan: Record<string, any[]> = {}
  if (loanIds.length > 0) {
    const { data: schedules, error: schedError } = await supabase
      .from('repayment_schedule')
      .select('loan_account_id, due_date, amount_due_kobo, amount_due, amount_paid_kobo, amount_paid')
      .in('loan_account_id', loanIds)
    if (schedError) throw new Error(schedError.message || 'Failed to fetch repayment schedules.')
    for (const row of schedules ?? []) {
      schedulesByLoan[row.loan_account_id] = [
        ...(schedulesByLoan[row.loan_account_id] ?? []),
        row,
      ]
    }
  }

  const today = new Date().toISOString().slice(0, 10)
  const msPerDay = 1000 * 60 * 60 * 24

  const buckets = ['current', '1-30', '31-60', '61-90', '90+']
  const summary = buckets.map((bucket) => ({
    bucket,
    loanCount: 0,
    outstandingPrincipalKobo: 0,
  }))

  for (const la of outstandingLoans) {
    const schedules = schedulesByLoan[la.id] ?? []
    const overdue = schedules.filter((r) => {
      const amountDueRaw = Number(r.amount_due_kobo ?? r.amount_due ?? 0)
      const amountDueKobo = r.amount_due_kobo != null ? amountDueRaw : amountDueRaw * 100
      const amountPaidRaw = Number(r.amount_paid_kobo ?? r.amount_paid ?? 0)
      const amountPaidKobo = r.amount_paid_kobo != null ? amountPaidRaw : amountPaidRaw * 100
      return amountPaidKobo < amountDueKobo && r.due_date <= today
    })
    const maxDpd = overdue.reduce(
      (max, r) =>
        Math.max(max, Math.round((Date.parse(today) - Date.parse(r.due_date)) / msPerDay)),
      0
    )

    let bucket = 'current'
    if (maxDpd >= 90) bucket = '90+'
    else if (maxDpd >= 60) bucket = '61-90'
    else if (maxDpd >= 30) bucket = '31-60'
    else if (maxDpd >= 1) bucket = '1-30'

    const entry = summary.find((s) => s.bucket === bucket)
    if (entry) {
      entry.loanCount += 1
      entry.outstandingPrincipalKobo += Number(la.amount_outstanding_kobo ?? 0)
    }
  }

  return summary
}

// ---------------------------------------------------------------------------
// Active loan accounts available for collections assignment
// ---------------------------------------------------------------------------

export interface CollectionsLoanAccount {
  id: string
  loanRef: string
  applicationId: string | null
  customerId: string | null
  outstandingKobo: number
  borrowerName: string | null
  customerNumber: string | null
}

export async function fetchCollectionsLoanAccounts(
  orgId: string
): Promise<CollectionsLoanAccount[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('loan_accounts')
        .select(`
          id, loan_ref, application_id, customer_id, amount_outstanding_kobo, status,
          customers (full_name, customer_number)
        `)
        .eq('org_id', orgId)
        .in('status', ['active', 'active_loan'])
        .order('loan_ref', { ascending: true }),
    () =>
      supabase
        .from('loan_accounts')
        .select(`
          id, loan_ref, application_id, customer_id, amount_outstanding_kobo, status,
          customers (full_name, customer_number)
        `)
        .eq('org_id', orgId)
        .in('status', ['active', 'active_loan'])
  )
  return rows.map((row: any) => ({
    id: row.id,
    loanRef: row.loan_ref,
    applicationId: row.application_id,
    customerId: row.customer_id,
    outstandingKobo: Number(row.amount_outstanding_kobo ?? 0),
    borrowerName: row.customers?.full_name ?? null,
    customerNumber: row.customers?.customer_number ?? null,
  }))
}

// ---------------------------------------------------------------------------
// Arrears follow-ups
// ---------------------------------------------------------------------------

export async function fetchArrearsFollowups(orgId: string): Promise<ArrearsFollowup[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('arrears_followups')
        .select('*')
        .eq('org_id', orgId)
        .order('created_at', { ascending: false }),
    () => supabase.from('arrears_followups').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    loanAccountId: row.loan_account_id,
    customerId: row.customer_id,
    dpdBucket: row.dpd_bucket,
    daysOverdue: row.days_overdue,
    followUpDate: row.follow_up_date,
    assignedTo: row.assigned_to,
    status: row.status,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))
}

export interface CreateArrearsFollowupParams {
  orgId: string
  loanAccountId: string | null
  customerId: string | null
  dpdBucket: string | null
  daysOverdue: number
  followUpDate?: string | null
  assignedTo?: string | null
  notes?: string | null
}

export async function createArrearsFollowup(
  params: CreateArrearsFollowupParams
): Promise<{ followupId: string }> {
  const { data, error } = await supabase
    .from('arrears_followups')
    .insert({
      org_id: params.orgId,
      loan_account_id: params.loanAccountId ?? null,
      customer_id: params.customerId ?? null,
      dpd_bucket: params.dpdBucket ?? null,
      days_overdue: params.daysOverdue,
      follow_up_date: params.followUpDate ?? null,
      assigned_to: params.assignedTo ?? null,
      status: 'open',
      notes: params.notes ?? null,
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message || 'Failed to create arrears follow-up.')
  return { followupId: String(data.id) }
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export async function fetchTasks(orgId: string): Promise<Task[]> {
  const rows = await safeOrderedQuery(
    () =>
      supabase.from('tasks').select('*').eq('org_id', orgId).order('due_date', { ascending: true }),
    () => supabase.from('tasks').select('*').eq('org_id', orgId)
  )
  return rows.map((row: any) => ({
    id: row.id,
    orgId: row.org_id,
    title: row.title,
    type: row.type,
    dueDate: row.due_date,
    assignedTo: row.assigned_to,
    status: row.status,
    relatedType: row.related_type,
    relatedId: row.related_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))
}

export interface CreateTaskParams {
  orgId: string
  title: string
  type?: string | null
  dueDate?: string | null
  assignedTo?: string | null
  relatedType?: string | null
  relatedId?: string | null
}

export async function createTask(params: CreateTaskParams): Promise<{ taskId: string }> {
  const { data, error } = await supabase
    .from('tasks')
    .insert({
      org_id: params.orgId,
      title: params.title,
      type: params.type ?? 'collection',
      due_date: params.dueDate ?? null,
      assigned_to: params.assignedTo ?? null,
      status: 'open',
      related_type: params.relatedType ?? null,
      related_id: params.relatedId ?? null,
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message || 'Failed to create task.')
  return { taskId: String(data.id) }
}
