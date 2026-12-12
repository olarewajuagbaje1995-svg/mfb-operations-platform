import { useEffect, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useAuth } from '@/features/auth/useAuth'
import {
  getApplicationDetails,
  addApplicationNote,
  transitionApplicationStatus,
  decideApplication,
  updateApplicationBvn,
  updateApplicationPayoutDetails,
} from '@/services/staffApi'
import { disburseLoan, validateMonnifyOtp, resendMonnifyOtp } from '@/services/banking/disbursementPayoutService'
import { verifyBankAndBvn, type VerifyBankAndBvnResult } from '@/services/banking/verifyBankAndBvnService'
import { supabase } from '@/lib/supabase'
import { Spinner, Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { StatusBadge } from '@/components/StatusBadge'
import { formatNaira, formatNairaFromKobo, formatDate } from '@/utils/format'
import { checkCreditBureau, type CreditBureauResult } from '@/services/banking/checkCreditBureauService'
import { bankDirectory, findBankByCode } from '@/services/banking/bankDirectory'
import { disbursementReadinessLabel, type ApplicationStatus } from '@/types/status'

export default function ApplicationDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { activeOrg, user } = useAuth()
  const navigate = useNavigate()

  const [app, setApp] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionLoading, setActionLoading] = useState(false)
  const [noteBody, setNoteBody] = useState('')
  const [decisionReason, setDecisionReason] = useState('')
  const [showDecisionModal, setShowDecisionModal] = useState<'approve' | 'decline' | null>(null)
  const [creditResult, setCreditResult] = useState<CreditBureauResult | null>(null)
  const [checkLoading, setCheckLoading] = useState(false)
  const [checkError, setCheckError] = useState<string | null>(null)

  // Disbursement (loan officer payout) state
  const [disbursementLoading, setDisbursementLoading] = useState(false)
  const [disbursementError, setDisbursementError] = useState<string | null>(null)
  const [disbursementResult, setDisbursementResult] = useState<{
    mode: string
    disbursementReference: string   // plain string transfer reference (never an object)
    monnifyReference?: string       // plain string Monnify transfer reference
    status: string
    amountKobo: number
    beneficiaryBankCode: string
    beneficiaryAccountNumber: string
    beneficiaryAccountName: string
    transitioned?: boolean
    transitionError?: string
    pendingAuthorization?: boolean  // Monnify returned PENDING_AUTHORIZATION: OTP required
  } | null>(null)

  // Monnify OTP authorization (PENDING_AUTHORIZATION) state
  const [otpCode, setOtpCode] = useState('')
  const [otpLoading, setOtpLoading] = useState(false)
  const [otpError, setOtpError] = useState<string | null>(null)
  const [otpMessage, setOtpMessage] = useState<string | null>(null)

  // Payout account correction (shown when the application has no payout account on file)
  const [payoutBank, setPayoutBank] = useState('')
  const [payoutAccount, setPayoutAccount] = useState('')
  const [payoutAccountName, setPayoutAccountName] = useState('')
  const [payoutUpdating, setPayoutUpdating] = useState(false)
  const [payoutError, setPayoutError] = useState<string | null>(null)

  // Payout account verification (one-click verify / re-verify via monnify-gateway)
  const [verifyingPayout, setVerifyingPayout] = useState(false)
  const [payoutVerifyError, setPayoutVerifyError] = useState<string | null>(null)
  const [payoutVerifyResult, setPayoutVerifyResult] = useState<VerifyBankAndBvnResult | null>(null)

  // BVN input (used when the application/customer has no BVN on file yet)
  const [bvnInput, setBvnInput] = useState('')

  // Payout account on file (loan application takes precedence, customer record
  // is the fallback). The bank name is resolved from the bank directory when
  // only the bank code was saved, so a stored code never renders as `—`.
  const payoutBankCode = app?.payout_bank_code ?? app?.customers?.payout_bank_code ?? ''
  const payoutAccountNumber = app?.payout_account_number ?? app?.customers?.payout_account_number ?? ''
  const payoutAccountHolder = app?.payout_account_name ?? app?.customers?.payout_account_name ?? ''
  const resolvedPayoutBankName =
    app?.payout_bank_name ??
    (payoutBankCode ? findBankByCode(payoutBankCode)?.bankName : null) ??
    app?.customers?.payout_bank_name ??
    (app?.customers?.payout_bank_code ? findBankByCode(app.customers.payout_bank_code)?.bankName : null) ??
    ''
  const payoutVerified = Boolean(app?.payout_account_verified ?? app?.customers?.payout_account_verified)
  const payoutComplete = Boolean(payoutBankCode && resolvedPayoutBankName && payoutAccountNumber && payoutAccountHolder)

  // Plain-string Monnify transfer reference: from the current disbursement
  // result first, then from the application record (pre-existing pending
  // disbursements, e.g. the test record with a disb-... reference). Never an
  // object — it is interpolated into UI strings.
  const disbursementReference = disbursementResult?.disbursementReference ?? ''
  const monnifyReference =
    disbursementResult?.monnifyReference ??
    disbursementReference ??
    app?.monnify_reference ??
    app?.disbursement_reference ??
    app?.provider_reference ??
    ''

  const PENDING_AUTH_STATUSES = ['pending_authorization', 'pending_authorization_in_sandbox']
  const appStatus = String(app?.status ?? '')
  const showOtpPanel =
    Boolean(monnifyReference) &&
    (Boolean(disbursementResult?.pendingAuthorization) || PENDING_AUTH_STATUSES.includes(appStatus))

  // Custom Centered Transition Modal State
  const [transitionTarget, setTransitionTarget] = useState<string | null>(null)
  const [transitionReason, setTransitionReason] = useState('Application details verified and valid for review.')

  useEffect(() => {
    if (id && activeOrg) {
      loadDetails()
    }
  }, [id, activeOrg])

  async function loadDetails() {
    if (!id || !activeOrg) return
    try {
      setLoading(true)
      const data = await getApplicationDetails(id, activeOrg.orgId)
      setApp(data)
    } catch (err: any) {
      setError(err.message || 'Failed to load application details.')
    } finally {
      setLoading(false)
    }
  }

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault()
    if (!id || !activeOrg || !user || !noteBody.trim()) return
    try {
      setActionLoading(true)
      await addApplicationNote(id, activeOrg.orgId, user.id, noteBody.trim())
      setNoteBody('')
      await loadDetails()
    } catch (err: any) {
      alert(err.message)
    } finally {
      setActionLoading(false)
    }
  }

  // Use the approved database transition function (RPC)
  async function confirmTransition() {
    if (!id || !activeOrg || !transitionTarget) return
    try {
      setActionLoading(true)

      await transitionApplicationStatus(id, activeOrg.orgId, transitionTarget, transitionReason)

      setTransitionTarget(null)
      await loadDetails()
    } catch (err: any) {
      alert(err.message || 'Status transition failed.')
    } finally {
      setActionLoading(false)
    }
  }

  async function handleDecision(decision: 'approve' | 'decline') {
    if (!id || !activeOrg || !decisionReason.trim()) return
    if (decision === 'approve' && !canApprove) {
      alert('Approval blocked: underwriting recommends decline due to high external/internal debt exposure. Resolve the flagged exposure before approving.')
      return
    }
    try {
      setActionLoading(true)
      await decideApplication(id, activeOrg.orgId, decision, decisionReason.trim())
      setShowDecisionModal(null)
      setDecisionReason('')
      await loadDetails()
    } catch (err: any) {
      alert(err.message)
    } finally {
      setActionLoading(false)
    }
  }

  async function handleVerifyPayoutAccount() {
    if (!id || !activeOrg || !app) return
    if (!payoutBankCode || !payoutAccountNumber) {
      setPayoutVerifyError('Payout bank code and account number are required before verification.')
      return
    }
    setVerifyingPayout(true)
    setPayoutVerifyError(null)
    setPayoutVerifyResult(null)
    try {
      // Resolve the account-holder name via monnify-gateway validate_account
      // (plus BVN-to-account match via verify_bvn when a BVN is on file).
      const result = await verifyBankAndBvn({
        accountNumber: payoutAccountNumber,
        bankCode: payoutBankCode,
        bvn: app.bvn ?? null,
        borrowerName: payoutAccountHolder || app.full_name || null,
      })
      setPayoutVerifyResult(result)

      // Persist the verified payout account on the application so the
      // disbursement gate (and the Pay Now button) can proceed. Resolve the
      // account-holder name from the gateway when it was not already on file.
      const { error } = await supabase
        .from('loan_applications')
        .update({
          payout_bank_code: payoutBankCode,
          payout_bank_name: resolvedPayoutBankName || result.accountName || '',
          payout_account_number: payoutAccountNumber,
          payout_account_name: result.accountName || payoutAccountHolder || app.full_name || '',
          payout_account_verified: true,
          payout_verified_at: new Date().toISOString(),
        })
        .eq('id', app.id)
        .eq('org_id', activeOrg.orgId)
      if (error) throw error

      await loadDetails()
    } catch (err: any) {
      setPayoutVerifyError(err.message || 'Payout account verification failed.')
    } finally {
      setVerifyingPayout(false)
    }
  }

  async function handleDisburseLoan() {
    if (!id || !activeOrg || !app) return
    if (
      !confirm(
        'Are you sure you want to disburse this loan to the customer payout account? This cannot be undone from this screen.',
      )
    )
      return
    if (!payoutComplete) {
      setDisbursementError('Payout bank account is not set. Save the bank, account number and account name in the Payout Account panel above, then disburse.')
      return
    }
    if (!payoutVerified) {
      setDisbursementError('Payout account is not verified. Verify the payout account via Monnify above, then disburse.')
      return
    }
    setDisbursementLoading(true)
    setDisbursementError(null)
    setDisbursementResult(null)
    try {
      const result = await disburseLoan({
        applicationId: app.id,
        orgId: activeOrg.orgId,
        amountKobo: Math.round(Number(app.requested_amount ?? 0) * 100),
        beneficiaryBankCode: payoutBankCode,
        beneficiaryAccountNumber: payoutAccountNumber,
        beneficiaryAccountName: payoutAccountHolder,
        idempotencyKey: `disb-${app.id}-${Date.now()}`,
      })
      setDisbursementResult(result)

      // Monnify confirmed immediately (2FA off): activate the loan straight away.
      if (result.status === 'SUCCESS' || result.status === 'COMPLETED') {
        await activateLoan(result.monnifyReference ?? result.disbursementReference, 'Disbursement confirmed by Monnify; loan activated.')
        return
      }

      // PENDING_AUTHORIZATION: record the transfer and show the OTP authorization
      // panel. The loan stays out of active_loan until the officer enters the OTP.
      if (result.pendingAuthorization && result.monnifyReference) {
        await recordDisbursement(result.monnifyReference, 'processing')
      }
      await loadDetails()
    } catch (err: any) {
      setDisbursementError(err.message || 'Disbursement failed.')
    } finally {
      setDisbursementLoading(false)
    }
  }

  /** Move the loan to active_loan, persist the disbursement record and audit the event. */
  async function activateLoan(monnifyRef: string, reason: string) {
    if (!id || !activeOrg || !app || !user) return
    setDisbursementError(null)
    try {
      await transitionApplicationStatus(app.id, activeOrg.orgId, 'active_loan', reason)
      await recordDisbursement(monnifyRef, 'settled')
      await addApplicationNote(app.id, activeOrg.orgId, user.id, reason)
      setDisbursementResult(null)
      setOtpCode('')
      await loadDetails()
    } catch (err: any) {
      setDisbursementError(err.message || 'Disbursement confirmed by Monnify, but failed to activate the loan.')
    }
  }

  /** Persist (or update) the disbursement record with the plain-string Monnify reference. Best-effort. */
  async function recordDisbursement(providerReference: string, status: 'processing' | 'settled') {
    if (!id || !activeOrg || !app || !user) return
    try {
      const { data: existing } = await supabase
        .from('disbursements')
        .select('id')
        .eq('provider_reference', providerReference)
        .maybeSingle()
      const amountKobo = Math.round(Number(app.requested_amount ?? 0) * 100)
      if (existing) {
        await supabase
          .from('disbursements')
          .update({ status, updated_at: new Date().toISOString() })
          .eq('id', existing.id)
      } else {
        await supabase.from('disbursements').insert({
          reference: `DISB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          org_id: activeOrg.orgId,
          application_id: app.id,
          amount_kobo: amountKobo,
          currency: 'NGN',
          provider: 'monnify',
          provider_reference: providerReference,
          status,
          maker_id: user.id,
          idempotency_key: `disb-${app.id}-${Date.now()}`,
          beneficiary_bank_code: payoutBankCode,
          beneficiary_account_number: payoutAccountNumber,
          beneficiary_account_name: payoutAccountHolder,
        })
      }
    } catch (err: any) {
      // Best-effort persistence: never block the disbursement / authorization flow.
      console.error('Failed to persist Monnify disbursement record:', err.message)
    }
  }

  /** Authorize a PENDING_AUTHORIZATION disbursement with the OTP emailed by Monnify. */
  async function handleAuthorizeOtp(e?: React.FormEvent) {
    e?.preventDefault()
    if (!id || !activeOrg || !app || !user || !monnifyReference || !otpCode.trim()) return
    setOtpLoading(true)
    setOtpError(null)
    setOtpMessage(null)
    try {
      const result = await validateMonnifyOtp({ reference: monnifyReference, authorizationCode: otpCode.trim() })
      const status = String(result.status ?? '')
      if (result.ok && (status === 'SUCCESS' || status === 'COMPLETED')) {
        await transitionApplicationStatus(app.id, activeOrg.orgId, 'active_loan', 'Monnify OTP authorization completed; transfer confirmed and loan activated.')
        await recordDisbursement(monnifyReference, 'settled')
        await addApplicationNote(
          app.id,
          activeOrg.orgId,
          user.id,
          `Monnify OTP authorization completed for transfer ${monnifyReference}; loan marked active_loan.`,
        )
        setOtpCode('')
        setOtpMessage('Disbursement authorized by Monnify and the loan is now active.')
        setDisbursementResult(null)
        await loadDetails()
      } else {
        setOtpError(result.error || 'Monnify did not confirm the OTP authorization. Check the OTP and try again.')
      }
    } catch (err: any) {
      setOtpError(err.message || 'OTP authorization failed.')
    } finally {
      setOtpLoading(false)
    }
  }

  /** Request a new OTP from Monnify for the pending disbursement. */
  async function handleResendOtp() {
    if (!monnifyReference) return
    setOtpLoading(true)
    setOtpError(null)
    setOtpMessage(null)
    try {
      const result = await resendMonnifyOtp({ reference: monnifyReference })
      if (!result.ok) throw new Error(result.error || 'Failed to resend OTP')
      setOtpMessage('A new OTP has been sent to the registered Monnify email address.')
    } catch (err: any) {
      setOtpError(err.message || 'Failed to resend OTP.')
    } finally {
      setOtpLoading(false)
    }
  }

  async function handleSavePayoutDetails(event: React.FormEvent) {
    event.preventDefault()
    if (!id || !activeOrg) return
    if (!/^\d{3}$/.test(payoutBank)) {
      setPayoutError('Please select a valid bank.')
      return
    }
    if (!/^\d{10}$/.test(payoutAccount)) {
      setPayoutError('Account number must be exactly 10 digits.')
      return
    }
    if (!payoutAccountName.trim()) {
      setPayoutError('Account name is required.')
      return
    }

    setPayoutUpdating(true)
    setPayoutError(null)
    try {
      await updateApplicationPayoutDetails(id, activeOrg.orgId, {
        payout_bank_code: payoutBank,
        payout_bank_name: findBankByCode(payoutBank)?.bankName ?? payoutBank,
        payout_account_number: payoutAccount,
        payout_account_name: payoutAccountName.trim(),
      })
      setPayoutBank('')
      setPayoutAccount('')
      setPayoutAccountName('')
      await loadDetails()
    } catch (err: any) {
      setPayoutError(err.message || 'Failed to save payout details.')
    } finally {
      setPayoutUpdating(false)
    }
  }

  // Run a credit bureau & external debt check for this application (Module 4).
  // amount fields on loan_applications are in Naira; the service expects kobo.
  // Defaults to test/sandbox mode (VITE_CREDIT_MODE ?? 'test') — ₦0 cost, no
  // external API key required. Falls back gracefully when the Edge Function is
  // absent or unreachable.
  async function handleRunBvnCheck() {
    if (!id || !activeOrg || !app) return
    const bvn = (bvnInput || app.bvn || '').trim()
    if (!/^\d{11}$/.test(bvn)) {
      setCheckError('Enter a valid 11-digit BVN to run the check.')
      return
    }

    // Persist a newly entered BVN on the application (best effort) so it sticks
    // for the rest of the application lifecycle.
    if (bvn !== app.bvn) {
      try {
        await updateApplicationBvn(app.id, activeOrg.orgId, bvn)
      } catch {
        // Non-fatal: the check can still run with the entered BVN.
      }
    }

    setCheckLoading(true)
    setCheckError(null)
    try {
      const result = await checkCreditBureau({
        applicationId: app.id,
        customerId: app.customer_id ?? null,
        bvn,
        orgId: activeOrg.orgId,
        requestedAmountKobo: Math.round(Number(app.requested_amount ?? 0) * 100),
        requestedTermMonths: Number(app.requested_term_months ?? 12),
        monthlyIncomeKobo: Math.round(Number(app.monthly_income ?? 0) * 100),
        monthlyExpensesKobo: Math.round(Number(app.monthly_expenses ?? 0) * 100),
        payoutVerified: Boolean(app.payout_account_verified),
      })
      setCreditResult(result)
      setBvnInput('')
      await loadDetails()
    } catch (err: any) {
      setCheckError(err.message || 'Credit & BVN check failed.')
    } finally {
      setCheckLoading(false)
    }
  }

  // Approval guardrail: an application whose credit check recommends decline
  // due to high exposure cannot be approved through the normal flow.
  const canApprove = app ? app.underwriting_recommendation !== 'decline_high_exposure' : false

  // Payout account on file (loan application takes precedence, customer record
  // is the fallback). Required before the "Pay Now" disbursement trigger.
  // Bank name is resolved from the directory when only the code was saved.

  if (loading) return <Spinner label="Loading application workspace..." />
  if (error || !app) return <div className="p-6"><Alert tone="error">{error || 'Application not found.'}</Alert></div>

  const documents = app.application_documents || app.documents || app.loan_documents || []
  const history = app.application_status_history || app.status_history || []
  const notes = app.application_notes || app.notes || []
  const product = app.loan_products || app.product || {}

  return (
    <div className="space-y-6 pb-12">
      {/* Top Header & Actions Bar */}
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-navy-900">{app.full_name}</h1>
            <StatusBadge
              status={app.status as ApplicationStatus}
              label={
                app.status === 'ready_for_disbursement'
                  ? disbursementReadinessLabel()
                  : PENDING_AUTH_STATUSES.includes(appStatus)
                    ? 'Pending Monnify Authorization'
                    : undefined
              }
            />
          </div>
          <p className="mt-1 font-mono text-xs text-muted">Reference: {app.reference} · Submitted on {formatDate(app.submitted_at)}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => navigate('/staff/pipeline')}>← Back to Pipeline</Button>
          
          {app.status === 'new_application' && (
            <Button onClick={() => setTransitionTarget('initial_review')}>Move to Initial Review</Button>
          )}
          {app.status === 'initial_review' && (
            <Button onClick={() => setTransitionTarget('kyc_review')}>Move to KYC Review</Button>
          )}
          {app.status === 'kyc_review' && (
            <Button onClick={() => navigate(`/staff/applications/${app.id}/assessment`)}>Proceed to Assessment →</Button>
          )}
          {app.status === 'assessed' && (
            <>
              <Button
                variant="primary"
                disabled={!canApprove}
                onClick={() => {
                  if (!canApprove) return
                  setShowDecisionModal('approve')
                }}
              >
                Approve Loan
              </Button>
              <Button variant="danger" onClick={() => setShowDecisionModal('decline')}>Decline Loan</Button>
            </>
          )}
          {app.status === 'awaiting_approval' && (
            <>
              <Button
                variant="primary"
                disabled={!canApprove}
                onClick={() => {
                  if (!canApprove) return
                  setShowDecisionModal('approve')
                }}
              >
                Approve Loan
              </Button>
              <Button variant="danger" onClick={() => setShowDecisionModal('decline')}>Decline Loan</Button>
            </>
          )}
          {app.status === 'approved' && (
            <Button onClick={() => setTransitionTarget('ready_for_disbursement')}>Mark Ready for Disbursement</Button>
          )}
          {app.status === 'ready_for_disbursement' && (
            <Button
              variant="primary"
              loading={disbursementLoading}
              disabled={disbursementLoading || !payoutComplete || !payoutVerified || Boolean(disbursementResult)}
              onClick={handleDisburseLoan}
            >
              Pay Now — Disburse Loan
            </Button>
          )}
        </div>
      </div>

      {/* Disbursement confirmation banner (shown after a successful officer payout) */}
      {disbursementResult && !disbursementResult.pendingAuthorization && (
        <Alert tone="success">
          Loan disbursed to <b>{`****${String(disbursementResult.beneficiaryAccountNumber).slice(-4)}`}</b> at{' '}
          {disbursementResult.beneficiaryBankCode} ·{' '}
          <code className="font-mono">{disbursementResult.disbursementReference}</code> · Status:{' '}
          <b>{disbursementResult.status}</b> ·{' '}
          {formatNairaFromKobo(disbursementResult.amountKobo)} ({disbursementResult.mode} mode)
          {disbursementResult.transitioned ? '' : ` · ${disbursementResult.transitionError ?? 'status update pending'}`}
        </Alert>
      )}
      {disbursementError && <Alert tone="error">{disbursementError}</Alert>}

      {/* Monnify Transfer Authorization Required — OTP captured inside our portal */}
      {showOtpPanel && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-6 shadow-sm space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-amber-900">Monnify Transfer Authorization Required</h2>
          </div>
          <p className="text-sm text-amber-800">
            Monnify has emailed an OTP to the registered email address. Enter it below to authorize the transfer. The loan stays out of Active Loan until Monnify confirms the disbursement as SUCCESS.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-3">
            <div className="col-span-4 sm:col-span-2">
              <p className="text-xs text-muted">Monnify Reference</p>
              <p className="font-mono font-semibold text-navy-900 break-all">{monnifyReference}</p>
            </div>
          </div>
          <form onSubmit={handleAuthorizeOtp} className="space-y-3 pt-4 border-t border-amber-100">
            <div>
              <label className="block text-xs font-medium text-amber-800">Enter Monnify Email OTP</label>
              <input
                type="text"
                maxLength={10}
                value={otpCode}
                onChange={(e) => {
                  setOtpCode(e.target.value)
                  setOtpError(null)
                  setOtpMessage(null)
                }}
                placeholder="123456"
                className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-amber-600"
              />
            </div>
            {otpError && <Alert tone="error">{otpError}</Alert>}
            {otpMessage && <Alert tone="success">{otpMessage}</Alert>}
            <div className="flex gap-2 sm:flex-col sm:gap-3">
              <Button
                variant="primary"
                loading={otpLoading}
                disabled={otpLoading || !otpCode.trim()}
                onClick={handleAuthorizeOtp}
              >
                Authorize Disbursement
              </Button>
              <Button variant="secondary" loading={otpLoading} disabled={otpLoading} onClick={handleResendOtp}>
                Resend OTP
              </Button>
            </div>
          </form>
        </section>
      )}

      {/* Payout Account — where funds are disbursed (from loan_applications / customers) */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-navy-900">Payout Account</h2>
          <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium border ${
            payoutVerified ? 'bg-emerald-100 text-emerald-800 border-emerald-200' : 'bg-amber-100 text-amber-800 border-amber-200'
          }`}>
            {payoutVerified ? 'Verified' : 'Unverified'}
          </span>
        </div>
        <p className="text-sm text-muted">
          Funds are disbursed to this account.{' '}
          {!app.payout_bank_name && !app.payout_account_number && !app.customers?.payout_bank_name && !app.customers?.payout_account_number
            ? 'No payout account on file — enter one below to enable disbursement.'
            : ''}
        </p>

        {!payoutComplete ? (
          <form onSubmit={handleSavePayoutDetails} className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-4">
            {payoutError && (
              <div className="col-span-4">
                <Alert tone="error">{payoutError}</Alert>
              </div>
            )}
            <div className="col-span-4 sm:col-span-1">
              <label className="block text-xs font-medium text-slate-600 mb-1">Bank</label>
              <select
                value={payoutBank || payoutBankCode}
                onChange={(e) => setPayoutBank(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              >
                <option value="">Select bank</option>
                {bankDirectory.map((b) => (
                  <option key={b.bankCode} value={b.bankCode}>
                    {b.bankName} ({b.bankCode})
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-4 sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Account number (NUBAN)</label>
              <input
                type="tel"
                maxLength={10}
                value={payoutAccount || payoutAccountNumber}
                onChange={(e) => setPayoutAccount(e.target.value)}
                placeholder="0012345678"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              />
            </div>
            <div className="col-span-4 sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Account name</label>
              <input
                value={payoutAccountName || payoutAccountHolder}
                onChange={(e) => setPayoutAccountName(e.target.value)}
                placeholder="Adebayo Ogunlesi"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              />
            </div>
            <div className="col-span-4">
              <Button variant="primary" loading={payoutUpdating} disabled={payoutUpdating} type="submit">
                Save payout details
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-sm">
              <div>
                <p className="text-xs text-muted">Bank</p>
                <p className="font-semibold text-navy-900">
                  {resolvedPayoutBankName || '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted">Account number</p>
                <p className="font-mono font-semibold text-navy-900">
                  {payoutAccountNumber || '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted">Account name</p>
                <p className="font-semibold text-navy-900">
                  {payoutAccountHolder || '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted">Status</p>
                <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium border ${
                  payoutVerified ? 'bg-emerald-100 text-emerald-800 border-emerald-200' : 'bg-amber-100 text-amber-800 border-amber-200'
                }`}>
                  {payoutVerified ? 'Verified' : 'Unverified — re-verify before disbursement'}
                </span>
              </div>
            </div>
            {!payoutVerified && (
              <div className="pt-4 border-t border-slate-100">
                <p className="text-xs text-muted">
                  Verify the payout account through Monnify (validate_account, plus BVN match when a BVN is
                  on file) before Pay Now can disburse to it.
                </p>
                <Button
                  variant="primary"
                  loading={verifyingPayout}
                  disabled={verifyingPayout}
                  onClick={handleVerifyPayoutAccount}
                >
                  Verify payout account via Monnify
                </Button>
                {payoutVerifyError && <Alert tone="error">{payoutVerifyError}</Alert>}
                {payoutVerifyResult && (
                  <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-sm space-y-2">
                    <p className="text-xs font-medium text-navy-900">Verification result</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                      <div>
                        <span className="text-muted block">Provider</span>
                        {payoutVerifyResult.provider}
                      </div>
                      <div>
                        <span className="text-muted block">Status</span>
                        {payoutVerifyResult.status}
                      </div>
                      <div>
                        <span className="text-muted block">Mode</span>
                        {payoutVerifyResult.provider === 'monnify' ? 'sandbox' : 'test'}
                      </div>
                    </div>
                    {payoutVerifyResult.bvnMatch !== null && (
                      <p className="text-xs">
                        {payoutVerifyResult.bvnMatch
                          ? 'BVN matches the account-holder name.'
                          : 'BVN does not match the account-holder name — review before disbursing.'}
                      </p>
                    )}
                    {payoutVerifyResult.verificationReference && (
                      <p className="text-xs text-muted font-mono">{payoutVerifyResult.verificationReference}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* Approval guardrail warning */}
      {app.underwriting_recommendation === 'decline_high_exposure' && app.credit_checked_at && (
        <Alert tone="error">
          Approval blocked: underwriting recommends decline due to high external/internal debt exposure. Resolve the flagged exposure before approving, or document an override exception.
        </Alert>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left Column: Applicant & Financial Profile */}
        <div className="space-y-6 lg:col-span-2">
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h2 className="text-lg font-semibold text-navy-900">Loan & Financial Details</h2>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 text-sm border-t border-slate-100 pt-4">
              <div>
                <p className="text-xs text-muted">Loan Product</p>
                <p className="font-semibold text-navy-900">{product.name || 'Standard'}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Requested Amount</p>
                <p className="font-semibold text-emerald-700">{formatNaira(app.requested_amount)}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Requested Term</p>
                <p className="font-semibold text-navy-900">{app.requested_term_months} months</p>
              </div>
              <div>
                <p className="text-xs text-muted">Monthly Income</p>
                <p className="font-semibold text-navy-900">{formatNaira(app.monthly_income)}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Monthly Expenses</p>
                <p className="font-semibold text-navy-900">{formatNaira(app.monthly_expenses || 0)}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Customer Type</p>
                <p className="font-semibold capitalize text-navy-900">{app.customer_type?.replace('_', ' ')}</p>
              </div>
            </div>
            <div className="border-t border-slate-100 pt-4 text-sm">
              <p className="text-xs text-muted">Purpose of Loan</p>
              <p className="mt-1 text-ink">{app.purpose}</p>
            </div>
          </section>

          {/* Uploaded Documents & OCR Section */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-navy-900">KYC & Supporting Documents</h2>
              <Button variant="secondary" onClick={() => navigate(`/staff/applications/${app.id}/documents`)}>
                Inspect OCR & Verify Docs →
              </Button>
            </div>
            
            {documents.length === 0 ? (
              <p className="text-sm text-muted">No documents uploaded yet.</p>
            ) : (
              <div className="space-y-2">
                {documents.map((doc: any) => (
                  <div key={doc.id} className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 p-3 text-sm">
                    <div>
                      <span className="font-medium capitalize text-navy-900">{(doc.category || doc.document_type || 'document').replace('_', ' ')}</span>
                      <p className="text-xs text-muted">{doc.original_filename || doc.file_name || 'Uploaded File'}</p>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      doc.review_status === 'accepted' ? 'bg-emerald-100 text-emerald-800' :
                      doc.review_status === 'rejected' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'
                    }`}>
                      {doc.review_status || 'pending'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Internal Staff Notes */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <h2 className="text-lg font-semibold text-navy-900">Internal Staff Notes</h2>
            
            <div className="space-y-3 max-h-60 overflow-y-auto pr-2">
              {notes.length === 0 ? (
                <p className="text-sm text-muted">No notes recorded yet.</p>
              ) : (
                notes.map((n: any, idx: number) => (
                  <div key={idx} className="rounded-lg bg-slate-50 p-3 text-sm border border-slate-100">
                    <p className="text-ink">{n.body || n.note}</p>
                    <p className="mt-1 text-[10px] text-muted">{formatDate(n.created_at)}</p>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleAddNote} className="flex gap-2 pt-2 border-t border-slate-100">
              <input 
                type="text" 
                placeholder="Add an internal note..." 
                value={noteBody} 
                onChange={(e) => setNoteBody(e.target.value)}
                className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-600"
              />
              <Button type="submit" loading={actionLoading}>Post Note</Button>
            </form>
          </section>
        </div>

        {/* Right Column: Contact & Status History */}
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-navy-900">Applicant Contact</h2>
            <div className="text-sm space-y-2">
              <div>
                <p className="text-xs text-muted">Phone Number</p>
                <p className="font-medium text-navy-900">{app.phone}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Email Address</p>
                <p className="font-medium text-navy-900">{app.email || 'Not provided'}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Residential Address</p>
                <p className="font-medium text-navy-900">{app.address}</p>
              </div>
              <div>
                <p className="text-xs text-muted">Employer / Business</p>
                <p className="font-medium text-navy-900">{app.employer_or_business || 'N/A'}</p>
              </div>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
            <h2 className="text-lg font-semibold text-navy-900">Status History</h2>
            <div className="space-y-3 border-l-2 border-slate-100 pl-4 ml-2">
              {history.map((h: any, idx: number) => (
                <div key={idx} className="relative text-xs space-y-1">
                  <div className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full bg-emerald-600 ring-4 ring-white" />
                  <p className="font-semibold uppercase tracking-wider text-navy-900">{h.to_status}</p>
                  {h.reason && <p className="text-muted italic">"{h.reason}"</p>}
                  <p className="text-[10px] text-slate-400">{formatDate(h.created_at)}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* BVN Check & Credit Bureau Panel — visible at every stage (initial review, kyc review, …) */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-navy-900">BVN Check & Credit Bureau</h2>
            <p className="text-xs text-muted">
              Run a ₦0 sandbox credit & BVN check — no external API key required
              ({app.bvn || bvnInput ? '' : 'enter a BVN below to run it immediately'}).
            </p>
          </div>
          <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-100">
            ₦0 · sandbox test mode
          </span>
        </div>

        {!app.bvn && !bvnInput ? (
          <div className="space-y-3 pt-2">
            <p className="text-xs text-muted">
              No BVN on file for this applicant. Enter a test BVN (11 digits) to run the check now.
            </p>
            <div className="flex gap-2 sm:flex-col sm:gap-3">
              <input
                type="tel"
                maxLength={11}
                value={bvnInput}
                onChange={(e) => setBvnInput(e.target.value.replace(/\D/g, ''))}
                placeholder="22222222222"
                className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              />
              <Button
                variant="primary"
                onClick={handleRunBvnCheck}
                disabled={checkLoading || !/^\d{11}$/.test(bvnInput)}
                loading={checkLoading}
              >
                Run BVN Check
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 pt-2">
              <Button
                type="button"
                onClick={handleRunBvnCheck}
                disabled={checkLoading}
                loading={checkLoading}
                className="px-3 py-1.5 text-xs"
              >
                {checkLoading ? 'Checking…' : creditResult ? 'Refetch' : 'Run Credit & BVN Check'}
              </Button>
              {app.bvn && (
                <span className="text-xs text-muted">
                  BVN on file: ***{String(app.bvn).slice(-4)}
                </span>
              )}
              {bvnInput && (
                <span className="text-xs text-muted">
                  BVN entered: ***{String(bvnInput).slice(-4)}
                </span>
              )}
            </div>
            {checkError && <Alert tone="error">{checkError}</Alert>}
            {app.credit_checked_at || creditResult ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm pt-3">
                <div>
                  <p className="text-xs text-muted">BVN Verification Status</p>
                  <p className="font-semibold text-navy-900">
                    {creditResult ? 'Verified (sandbox)' : (app.credit_checked_at ? 'Verified' : 'Pending')}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">Credit Score</p>
                  <p className="font-bold text-navy-900">
                    {creditResult?.creditScore ?? app.credit_score ?? '—'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">Risk Band</p>
                  <span
                    className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold border ${riskBandColor(
                      creditResult?.riskBand ?? app.credit_risk_band ?? '',
                    )}`}
                  >
                    {creditResult?.riskBand ?? app.credit_risk_band ?? '—'}
                  </span>
                </div>
                <div>
                  <p className="text-xs text-muted">Provider</p>
                  <p className="font-medium text-navy-900">
                    {creditResult?.providerUsed ?? app.credit_provider ?? '—'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">External Active Loans</p>
                  <p className="font-semibold text-navy-900">
                    {creditResult?.externalActiveLoans ?? app.external_active_loans ?? 0}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">External Total Debt</p>
                  <p className="font-semibold text-navy-900">
                    {formatNairaFromKobo(
                      creditResult?.externalTotalDebtKobo ?? app.external_total_debt_kobo ?? 0,
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">External Overdue Debt</p>
                  <p className="font-semibold text-navy-900">
                    {formatNairaFromKobo(
                      creditResult?.externalOverdueDebtKobo ?? app.external_overdue_debt_kobo ?? 0,
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">Recent Inquiries (30d)</p>
                  <p className="font-semibold text-navy-900">
                    {creditResult?.recentInquiries30d ?? '—'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted">Underwriting Recommendation</p>
                  <p className="font-semibold text-navy-900 capitalize">
                    {creditResult?.underwritingRecommendation ??
                      app.underwriting_recommendation ??
                      '—'}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted pt-3">
                No credit bureau check has been run for this application. Run a check to view external
                debt exposure and the underwriting recommendation.
              </p>
            )}
          </>
        )}
      </section>

      {/* CENTERED STATUS TRANSITION REASON MODAL WITH DROPDOWN */}

      {/* CENTERED STATUS TRANSITION REASON MODAL WITH DROPDOWN */}
      {transitionTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/60 p-4 animate-fade-in">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4 border border-slate-100">
            <div>
              <h2 className="text-lg font-bold text-navy-900 capitalize">Move to {transitionTarget.replace('_', ' ')}</h2>
              <p className="text-xs text-muted mt-0.5">Select or enter a reason for moving this application to the next review stage.</p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Select Valid Reason Template</label>
                <select 
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs outline-none focus:border-emerald-600"
                  onChange={(e) => setTransitionReason(e.target.value)}
                  value={transitionReason}
                >
                  <option value="Application details verified and valid for review.">Application details verified and valid for review.</option>
                  <option value="KYC documents received and cleared initial inspection.">KYC documents received and cleared initial inspection.</option>
                  <option value="All eligibility criteria and compliance checks met successfully.">All eligibility criteria and compliance checks met successfully.</option>
                  <option value="Approved for final payout processing.">Approved for final payout processing.</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Custom Notes / Reason</label>
                <textarea 
                  rows={3}
                  value={transitionReason}
                  onChange={(e) => setTransitionReason(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 p-3 text-xs outline-none focus:border-emerald-600 shadow-inner"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setTransitionTarget(null)}>Cancel</Button>
              <Button 
                variant="primary" 
                loading={actionLoading}
                onClick={confirmTransition}
              >
                Confirm & Proceed
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* APPROVAL / DECLINE MODAL */}
      {showDecisionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/60 p-4 animate-fade-in">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4 border border-slate-100">
            <div>
              <h2 className="text-lg font-bold text-navy-900 capitalize">{showDecisionModal} Loan Application</h2>
              <p className="text-xs text-muted mt-0.5">Please provide a mandatory reason for this final decision.</p>
            </div>
            
            <textarea 
              rows={4}
              placeholder="Enter decision rationale..."
              value={decisionReason}
              onChange={(e) => setDecisionReason(e.target.value)}
              className="w-full rounded-xl border border-slate-200 p-3 text-xs outline-none focus:border-emerald-600 shadow-inner"
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setShowDecisionModal(null)}>Cancel</Button>
              <Button 
                variant={showDecisionModal === 'decline' ? 'danger' : 'primary'} 
                loading={actionLoading}
                onClick={() => handleDecision(showDecisionModal)}
              >
                Confirm {showDecisionModal}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Tailwind color classes for a credit risk band badge. */
function riskBandColor(band: string): string {
  switch (band) {
    case 'low':
      return 'bg-emerald-100 text-emerald-800 border border-emerald-200'
    case 'medium':
      return 'bg-amber-100 text-amber-800 border border-amber-200'
    case 'high':
      return 'bg-orange-100 text-orange-800 border border-orange-200'
    case 'critical':
      return 'bg-red-100 text-red-800 border border-red-200'
    default:
      return 'bg-slate-100 text-slate-600 border border-slate-200'
  }
}