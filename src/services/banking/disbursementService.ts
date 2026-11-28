// src/services/banking/disbursementService.ts
// Maker-checker disbursement workflow backed by Supabase RPCs.
//   * initiate_disbursement  (maker)  -> awaiting_approval
//   * decide_disbursement    (checker, maker_id <> checker_id enforced)
//   * transition_disbursement_status (processing / settled / failed / reversed)
import { supabase } from '@/lib/supabase'

export interface DisbursementRequest {
  orgId: string
  applicationId: string
  amountKobo: number
  provider: string
  beneficiaryBankCode: string
  beneficiaryAccountNumber: string
  beneficiaryAccountName: string
  destinationAccountName: string
  idempotencyKey: string
}

export interface DisbursementResult {
  disbursementId: string
  status: string
}

export type DisbursementDecision = 'approve' | 'reject'

export type DisbursementTargetStatus =
  | 'processing'
  | 'settled'
  | 'failed'
  | 'reversed'
  | 'requires_investigation'

export async function initiateDisbursement(
  params: DisbursementRequest,
  makerId: string
): Promise<DisbursementResult> {
  const { data, error } = await supabase.rpc('initiate_disbursement', {
    p_application_id: params.applicationId,
    p_org_id: params.orgId,
    p_amount_kobo: params.amountKobo,
    p_provider: params.provider,
    p_beneficiary_bank_code: params.beneficiaryBankCode,
    p_beneficiary_account_number: params.beneficiaryAccountNumber,
    p_beneficiary_account_name: params.beneficiaryAccountName,
    p_destination_account_name: params.destinationAccountName,
    p_idempotency_key: params.idempotencyKey,
  })
  if (error) throw new Error(error.message || 'Failed to initiate disbursement.')
  return { disbursementId: String(data), status: 'awaiting_approval' }
}

export async function decideDisbursement(
  disbursementId: string,
  decision: DisbursementDecision,
  reason: string,
  checkerId: string
): Promise<void> {
  const { error } = await supabase.rpc('decide_disbursement', {
    p_disbursement_id: disbursementId,
    p_decision: decision,
    p_reason: reason,
  })
  if (error) throw new Error(error.message || 'Failed to decide disbursement.')
}

export async function transitionDisbursementStatus(
  disbursementId: string,
  toStatus: DisbursementTargetStatus,
  providerReference: string | null = null,
  failureReason: string | null = null
): Promise<void> {
  const { error } = await supabase.rpc('transition_disbursement_status', {
    p_disbursement_id: disbursementId,
    p_to_status: toStatus,
    p_provider_reference: providerReference,
    p_failure_reason: failureReason,
  })
  if (error) throw new Error(error.message || 'Failed to transition disbursement status.')
}
