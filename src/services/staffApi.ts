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
    const result = await withoutOrder()
    const { data, error }: { data: T[] | null; error: any } = result
    if (error) throw error
    return data ?? []
  }
}

// ---------------------------------------------------------------------------

export async function getPipeline(orgId: string) {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('loan_applications')
        .select(`
          id, reference, status, full_name, requested_amount, submitted_at,
          loan_products (name),
          assigned_officer_id,
          payout_bank_code, payout_account_number, payout_account_name,
          payout_account_verified, payout_verified_at, bvn
        `)
        .eq('org_id', orgId)
        .order('submitted_at', { ascending: false }),
    () =>
      supabase
        .from('loan_applications')
        .select(`
          id, reference, status, full_name, requested_amount, submitted_at,
          loan_products (name),
          assigned_officer_id,
          payout_bank_code, payout_account_number, payout_account_name,
          payout_account_verified, payout_verified_at, bvn
        `)
        .eq('org_id', orgId)
  )

  return rows
}

export async function getApplicationDetails(appId: string, orgId: string) {
  const { data, error } = await supabase
    .from('loan_applications')
    .select(`
      *,
      loan_products (*),
      customers (customer_number, kyc_status, payout_bank_code, payout_bank_name, payout_account_number, payout_account_name, payout_account_verified),
      application_documents (*),
      application_status_history (from_status, to_status, reason, created_at, changed_by),
      application_notes (body, created_at, author_id)
    `)
    .eq('id', appId)
    .eq('org_id', orgId)
    .single()

  if (error) throw new Error('Failed to load application details.')

  return data
}

export async function assignOfficer(appId: string, orgId: string, officerId: string) {
  const { error } = await supabase
    .from('loan_applications')
    .update({ assigned_officer_id: officerId })
    .eq('id', appId)
    .eq('org_id', orgId)

  if (error) throw new Error('Failed to assign officer.')
}

export async function addApplicationNote(appId: string, orgId: string, authorId: string, body: string) {
  const { error } = await supabase
    .from('application_notes')
    .insert({
      org_id: orgId,
      application_id: appId,
      author_id: authorId,
      body: body
    })

  if (error) throw new Error('Failed to add note.')
}

export async function updateDocumentReviewStatus(
  docId: string, 
  orgId: string, 
  reviewerId: string, 
  status: 'accepted' | 'rejected' | 'replacement_requested', 
  comment?: string,
  extractedData?: any
) {
  const { error } = await supabase
    .from('application_documents')
    .update({
      review_status: status,
      reviewer_id: reviewerId,
      reviewed_at: new Date().toISOString(),
      review_comment: comment || null,
      ocr_extracted_text: extractedData || null
    })
    .eq('id', docId)
    .eq('org_id', orgId)

  if (error) throw new Error('Failed to update document review status.')
}

export async function transitionApplicationStatus(
  appId: string, 
  orgId: string, 
  toStatus: string, 
  reason?: string
) {
  const { data, error } = await supabase.rpc('transition_application', {
    p_application_id: appId,
    p_org_id: orgId,
    p_to_status: toStatus,
    p_reason: reason || null
  })

  if (error) throw new Error(error.message || 'Status transition failed.')
  return data
}

export async function submitCreditAssessment(appId: string, orgId: string, payload: any) {
  const { data, error } = await supabase.rpc('submit_credit_assessment', {
    p_application_id: appId,
    p_org_id: orgId,
    p_payload: payload
  })

  if (error) throw new Error(error.message || 'Failed to submit credit assessment.')
  return data
}

export async function decideApplication(appId: string, orgId: string, decision: 'approve' | 'decline', reason: string) {
  const { data, error } = await supabase.rpc('decide_application', {
    p_application_id: appId,
    p_org_id: orgId,
    p_decision: decision,
    p_reason: reason
  })

  if (error) throw new Error(error.message || `Failed to ${decision} application.`)
  return data
}

export async function updateApplicationBvn(appId: string, orgId: string, bvn: string) {
  const { error } = await supabase
    .from('loan_applications')
    .update({ bvn })
    .eq('id', appId)
    .eq('org_id', orgId)

  if (error) throw new Error(error.message || 'Failed to record BVN.')
}

export async function updateApplicationPayoutDetails(
  appId: string,
  orgId: string,
  payload: {
    payout_bank_code: string
    payout_bank_name: string
    payout_account_number: string
    payout_account_name: string
  },
) {
  const { error } = await supabase
    .from('loan_applications')
    .update({
      ...payload,
      // Any edit to payout details requires re-verification before disbursement.
      payout_account_verified: false,
      payout_verified_at: null,
    })
    .eq('id', appId)
    .eq('org_id', orgId)

  if (error) throw new Error(error.message || 'Failed to update payout details.')
}

export async function simulateDisbursement(appId: string, orgId: string) {
  const { data, error } = await supabase.rpc('simulate_disbursement', {
    p_application_id: appId,
    p_org_id: orgId
  })

  if (error) throw new Error(error.message || 'Simulated disbursement failed.')
  return data
}

// --- Complaints Management ---

export async function getComplaints(orgId: string) {
  const rows = await safeOrderedQuery(
    () =>
      supabase.from('complaints').select('*').eq('org_id', orgId).order('created_at', { ascending: false }),
    () => supabase.from('complaints').select('*').eq('org_id', orgId)
  )

  return rows
}

export async function markComplaintInvestigating(complaintId: string) {
  const now = new Date().toISOString()
  try {
    const { data, error } = await supabase
      .from('complaints')
      .update({ status: 'investigating', updated_at: now })
      .eq('id', complaintId)
      .select()
      .single()
    if (error) throw error
    if (!data) throw new Error('Failed to mark complaint as investigating. The update returned no row (RLS may be blocking it).')
    return data
  } catch (err: any) {
    const message = err?.message || ''
    if (message.includes('updated_at') || message.includes('column')) {
      const { data, error } = await supabase
        .from('complaints')
        .update({ status: 'investigating' })
        .eq('id', complaintId)
        .select()
        .single()
      if (error) throw new Error(error.message || 'Failed to mark complaint as investigating.')
      if (!data) throw new Error('Failed to mark complaint as investigating. The update returned no row (RLS may be blocking it).')
      return data
    }
    throw new Error(message || 'Failed to mark complaint as investigating.')
  }
}

export async function resolveComplaint(complaintId: string, resolutionNotes: string) {
  const now = new Date().toISOString()
  const { data: userData } = await supabase.auth.getUser()
  try {
    const { data, error } = await supabase
      .from('complaints')
      .update({
        status: 'resolved',
        resolution: resolutionNotes.trim() || 'Resolved by staff',
        resolved_at: now,
        resolved_by: userData?.user?.id ?? null,
        updated_at: now,
      })
      .eq('id', complaintId)
      .select()
      .single()
    if (error) throw error
    if (!data) throw new Error('Failed to resolve complaint. The update returned no row (RLS may be blocking it).')
    return data
  } catch (err: any) {
    const message = err?.message || ''
    if (message.includes('updated_at') || message.includes('column')) {
      const { data, error } = await supabase
        .from('complaints')
        .update({
          status: 'resolved',
          resolution: resolutionNotes.trim() || 'Resolved by staff',
          resolved_at: now,
          resolved_by: userData?.user?.id ?? null,
        })
        .eq('id', complaintId)
        .select()
        .single()
      if (error) throw new Error(error.message || 'Failed to resolve complaint.')
      if (!data) throw new Error('Failed to resolve complaint. The update returned no row (RLS may be blocking it).')
      return data
    }
    throw new Error(message || 'Failed to resolve complaint.')
  }
}

// --- Dashboard Metrics (Updated to use DB RPC function) ---

export async function getDashboardMetrics(orgId: string) {
  const { data: rpcData, error } = await supabase.rpc('get_dashboard_metrics', {
    p_org_id: orgId
  })

  if (error) throw new Error('Failed to fetch dashboard metrics.')
  const metrics = (rpcData ?? {}) as Record<string, any>

  // Count unresolved complaints directly so "resolved" and "closed" tickets
  // are always excluded from the KPI, whatever the RPC returns. The direct
  // query is non-fatal: if table access is unavailable we fall back to the RPC value.
  let unresolvedComplaints = metrics.unresolvedComplaints ?? 0
  try {
    const { data: unresolved, error: countError, count } = await supabase
      .from('complaints')
      .select('*', { count: 'exact', head: true })
      .eq('org_id', orgId)
      .not('status', 'in', '("resolved","closed")')
    if (!countError && typeof count === 'number') {
      unresolvedComplaints = count
    }
  } catch {
    // Fall back to the RPC's unresolvedComplaints value.
  }

  return { ...metrics, unresolvedComplaints }
}

// --- Admin Settings (Loan Products) ---

export async function getAdminProducts(orgId: string) {
  const rows = await safeOrderedQuery(
    () =>
      supabase.from('loan_products').select('*').eq('org_id', orgId).order('name', { ascending: true }),
    () => supabase.from('loan_products').select('*').eq('org_id', orgId)
  )

  return rows
}

export async function toggleProductStatus(productId: string, orgId: string, isActive: boolean) {
  const { error } = await supabase
    .from('loan_products')
    .update({ is_active: isActive })
    .eq('id', productId)
    .eq('org_id', orgId)

  if (error) throw new Error('Failed to update product status.')
}

export async function createLoanProduct(payload: {
  org_id: string
  code: string
  name: string
  description?: string
  eligibility_notes?: string
  min_amount: number
  max_amount: number
  min_term_months: number
  max_term_months: number
  annual_interest_pct: number
  interest_method: 'reducing_balance' | 'flat'
  fee_pct: number
}) {
  const { data, error } = await supabase
    .from('loan_products')
    .insert([payload])
    .select()
    .single()
    
  if (error) throw new Error(error.message || 'Failed to create product.')
  return data
}

// --- Audit Trail & Reports ---

export async function getAuditLogs(orgId: string) {
  const rows = await safeOrderedQuery(
    () =>
      supabase
        .from('application_status_history')
        .select(`
          id, from_status, to_status, reason, created_at, changed_by,
          loan_applications (reference, full_name)
        `)
        .eq('org_id', orgId)
        .order('created_at', { ascending: false })
        .limit(100),
    () =>
      supabase
        .from('application_status_history')
        .select(`
          id, from_status, to_status, reason, created_at, changed_by,
          loan_applications (reference, full_name)
        `)
        .eq('org_id', orgId)
        .limit(100)
  )

  return rows
}