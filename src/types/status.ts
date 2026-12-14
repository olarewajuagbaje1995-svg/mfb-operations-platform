// Responsibility: the one source of truth for application status values and labels.
export const APPLICATION_STATUSES = [
  'new_application', 'initial_review', 'documents_required', 'kyc_review',
  'credit_assessment', 'awaiting_approval', 'approved', 'ready_for_disbursement',
  'active_loan', 'active', 'repayment_monitoring', 'completed', 'declined', 'cancelled',
] as const

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number]

export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  new_application: 'New Application',
  initial_review: 'Initial Review',
  documents_required: 'Documents Required',
  kyc_review: 'KYC Review',
  credit_assessment: 'Credit Assessment',
  awaiting_approval: 'Awaiting Approval',
  approved: 'Approved',
  ready_for_disbursement: 'Ready for Simulated Disbursement',
  active_loan: 'Active Loan',
  active: 'Active',
  repayment_monitoring: 'Repayment Monitoring',
  completed: 'Completed',
  declined: 'Declined',
  cancelled: 'Cancelled',
}

/**
 * Provider-aware label for the `ready_for_disbursement` badge.
 *
 * When the Monnify gateway is the disbursement provider
 * (VITE_DISBURSEMENT_PROVIDER=monnify), the application is queued for a real
 * provider disbursement through the monnify-gateway Edge Function
 * (action: 'disburse') — not a client-side simulation — so the badge must not
 * say "Ready for Simulated Disbursement". The sandbox/live mode is derived
 * from VITE_MONNIFY_BASE_URL so the staff screen shows clear status.
 */
export function disbursementReadinessLabel(opts?: {
  provider?: string
  monnifyBaseUrl?: string
}): string {
  const provider = opts?.provider ?? (import.meta.env.VITE_DISBURSEMENT_PROVIDER ?? '')
  if (provider === 'monnify') {
    const base = opts?.monnifyBaseUrl ?? import.meta.env.VITE_MONNIFY_BASE_URL ?? ''
    const mode = /sandbox/i.test(base) ? 'sandbox' : 'live'
    return `Ready for Monnify Disbursement (${mode})`
  }
  return STATUS_LABELS.ready_for_disbursement
}

export const FINAL_STATUSES: ApplicationStatus[] = ['completed', 'declined', 'cancelled']