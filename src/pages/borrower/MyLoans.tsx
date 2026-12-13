// src/pages/borrower/MyLoans.tsx
// Phase 9 / Module 3 — Borrower: view own loan accounts and loan applications,
// with a complete borrower & loan details card, a temporary repayment virtual
// account card, and a "Pay Now" button/modal that calls process-repayment.
//
// RLS (0008/0010) guarantees the borrower can only read rows where
// customer_id = auth.uid() or applicant_user_id = auth.uid(). No other
// borrower's data is ever returned.
//
import { useEffect, useRef, useState } from 'react'
import { Info } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/features/auth/useAuth'
import { DataTable, type Column } from '@/components/DataTable'
import { Button } from '@/components/Button'
import { Spinner, Alert, EmptyState } from '@/components/feedback'
import { StatusBadge } from '@/components/StatusBadge'
import { formatNaira, formatNairaFromKobo, formatDate, formatKycStatus } from '@/utils/format'
import type { ApplicationStatus } from '@/types/status'
import { FINAL_STATUSES } from '@/types/status'
import { processRepayment, initRepayment, verifyRepayment } from '@/services/banking/processRepaymentService'

type LoanRow = {
  id: string
  source: 'loan_account' | 'loan_application'
  reference: string
  status: string
  product_id: string | null
  productName: string | null
  amount: number | null          // kobo
  amount_label: string
  paid: number | null            // kobo
  disbursedAt: string | null
  created_at: string | null
  applicationId: string | null   // link to a loan application, when known
}

// The borrower-facing "active loan" record. Prefer a loan_account (carries real
// balance/disbursement data); fall back to a loan_application whose status is
// `active_loan` when no loan account is visible yet.
type ActiveLoan = {
  id: string
  loan_ref: string
  status: string
  product_id: string | null
  productName: string | null
  amount_outstanding_kobo: number | null
  total_paid_kobo: number | null
  disbursed_at: string | null
  created_at: string | null
  applicationId: string | null   // link to the loan application, when known
}

// Next step guidance for a borrower whose application has not yet reached a
// final state and who has no disbursed loan account to repay against.
function nextStepFor(status: string): string {
  switch (status) {
    case 'new_application':
      return 'Submitted — waiting for review to begin.'
    case 'initial_review':
      return 'Under initial review by our team.'
    case 'documents_required':
      return 'Please upload the required documents to continue.'
    case 'kyc_review':
      return 'Your identity and documents are being verified. We will get back to you shortly.'
    case 'credit_assessment':
      return 'Your application is undergoing credit assessment.'
    case 'awaiting_approval':
      return 'Awaiting final approval before disbursement.'
    case 'approved':
      return 'Approved — awaiting disbursement to your payout account.'
    case 'ready_for_disbursement':
      return 'Ready for disbursement.'
    default:
      return 'Your application is being processed.'
  }
}

export default function MyLoans() {
  const [loans, setLoans] = useState<LoanRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const navigate = useNavigate()
  const auth = useAuth()

  const PAYMENT_PROVIDER = (import.meta.env.VITE_PAYMENT_PROVIDER ?? '') as string

  // Borrower / loan details card (Module 3).
  const [customer, setCustomer] = useState<{
    id: string
    email: string
    customer_number: string | null
    kyc_status: string | null
    payout_account_number: string | null
    payout_bank_code: string | null
    payout_account_name: string | null
    payout_account_verified: boolean | null
    full_name: string | null
  } | null>(null)
  const [activeLoan, setActiveLoan] = useState<ActiveLoan | null>(null)
  // Holds the latest resolved active loan. The redirect verification runs once
  // on mount against a first-render closure, so it reads the loaded loan from
  // this ref instead of a stale `activeLoan` value.
  const activeLoanRef = useRef<ActiveLoan | null>(null)
  // Payout verification: reflects the verified payout bank account on the
  // application (preferred) or the customer profile.
  const [payoutVerified, setPayoutVerified] = useState(false)
  // Most recent non-final loan application with no disbursed loan account yet.
  const [inProgressApplication, setInProgressApplication] = useState<{
    id: string
    reference: string | null
    status: string
    product_id: string | null
    requested_amount: number | null
    created_at: string | null
  } | null>(null)

  // Pay Now modal state (Module 3).
  const [payNowOpen, setPayNowOpen] = useState(false)
  const [payNowAmount, setPayNowAmount] = useState('')
  const [payNowProcessing, setPayNowProcessing] = useState(false)
  const [payNowError, setPayNowError] = useState<string | null>(null)
  const [payNowSuccess, setPayNowSuccess] = useState<{ message: string; newBalanceKobo: number } | null>(null)
  const [payNowCheckoutUrl, setPayNowCheckoutUrl] = useState<string | null>(null)
  const [payNowPaymentReference, setPayNowPaymentReference] = useState<string | null>(null)
  // Monnify's own transaction reference (MNFY|...), returned by init-repayment.
  // Monnify's GET /api/v2/transactions/{reference} expects this, not the
  // merchant paymentReference (REPAY-...), so we use it for verification.
  const [payNowTransactionReference, setPayNowTransactionReference] = useState<string | null>(null)
  const [payNowAwaitingVerification, setPayNowAwaitingVerification] = useState(false)

  async function reload() {
    try {
      setLoading(true)
      setError(null)

      const userId = auth.user?.id
      if (!userId) {
        setError('You must be signed in to view your loans and applications.')
        setLoading(false)
        return
      }

      // loan_products is publicly readable (baseline select policy); borrowers
      // may not be able to join it through loan_accounts under RLS, so fetch it
      // separately and map product names in JavaScript.
      const [accountsRes, applicationsRes, customerRes, productsRes] = await Promise.all([
        supabase.from('loan_accounts').select('*').eq('customer_id', userId),
        supabase
          .from('loan_applications')
          .select('*')
          .or(`customer_id.eq.${userId},applicant_user_id.eq.${userId}`),
        supabase.from('customers').select('*').eq('id', userId).maybeSingle(),
        supabase.from('loan_products').select('id, name'),
      ])

      if (accountsRes.error) throw accountsRes.error
      if (applicationsRes.error) throw applicationsRes.error
      if (customerRes.error) throw customerRes.error
      if (productsRes.error) throw productsRes.error

      const accounts = accountsRes.data ?? []
      const applications = applicationsRes.data ?? []
      const customerData = customerRes.data ?? null
      const productNameById = new Map((productsRes.data ?? []).map((p) => [p.id, p.name]))

      const productName = (product_id: string | null) =>
        product_id ? productNameById.get(product_id) ?? null : null

      // Index applications by id and by reference so we can dedupe loan
      // accounts that already have a matching loan application: a borrower
      // with a disbursed loan sees ONE unified row (application + account),
      // not a duplicate application row alongside it.
      const appById = new Map(applications.map((a) => [a.id, a]))
      const appByRef = new Map(
        applications.filter((a) => a.reference).map((a) => [a.reference, a]),
      )

      const rows: LoanRow[] = []
      const seen = new Set<string>()

      for (const a of accounts) {
        const linkedApp =
          (a.application_id && appById.get(a.application_id)) ||
          (a.loan_ref && appByRef.get(a.loan_ref))
        const key = linkedApp ? `app:${linkedApp.id}` : `account:${a.id}`
        if (seen.has(key)) continue
        seen.add(key)

        const outstanding = a.amount_outstanding_kobo ?? null
        const totalPaid = a.total_paid_kobo ?? null
        const disbursedAt = a.disbursed_at || a.disbursed_on || null

        rows.push({
          id: a.id,
          source: 'loan_account',
          reference: a.loan_ref ?? a.id,
          status: a.status,
          product_id: a.product_id ?? null,
          productName: productName(a.product_id ?? null),
          amount: outstanding,
          amount_label: 'Outstanding Balance',
          paid: totalPaid,
          disbursedAt,
          created_at: a.created_at ?? null,
          applicationId: linkedApp?.id ?? null,
        })
      }

      for (const app of applications) {
        if (seen.has(`app:${app.id}`)) continue
        seen.add(`app:${app.id}`)

        rows.push({
          id: app.id,
          source: 'loan_application',
          reference: app.reference ?? app.id,
          status: app.status,
          product_id: app.product_id ?? null,
          productName: productName(app.product_id ?? null),
          amount: Number(app.requested_amount) ? Number(app.requested_amount) * 100 : null,
          amount_label: 'Requested Amount',
          paid: null,
          disbursedAt: null,
          created_at: app.created_at ?? null,
          applicationId: app.id,
        })
      }

      // Active loan account: disbursed and not in a terminal state.
      const activeAccount = accounts
        .filter((a) => !['closed', 'failed', 'paid_off'].includes(a.status))
        .sort(
          (a, b) =>
            new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime(),
        )[0]

      // Active application: the loan was activated at the application level
      // (status `active_loan`). Used as a fallback when the borrower-facing
      // loan account row isn't visible yet, so the card/sidebar never show bare
      // dashes for a loan that is already active.
      const activeApplication = applications
        .filter((a) => a.status === 'active_loan')
        .sort(
          (a, b) =>
            new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime(),
        )[0]

      // Most recent application that has not reached a final state and has no
      // disbursed loan account yet. Shown in the details card so the borrower
      // sees status, requested amount and next step instead of bare dashes.
      const inProgressApplication = applications
        .filter(
          (a) =>
            !FINAL_STATUSES.includes(a.status as ApplicationStatus) && a.status !== 'active_loan',
        )
        .sort(
          (a, b) =>
            new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime(),
        )[0]

      // Payout verification reflects the verified payout bank account on the
      // application (preferred), then the customer profile.
      const appPayoutVerified =
        activeApplication?.payout_account_verified ??
        (activeAccount?.application_id != null
          ? appById.get(activeAccount.application_id)?.payout_account_verified
          : undefined) ??
        false
      const payoutVerified = customerData?.payout_account_verified ?? appPayoutVerified

      // Build the unified active loan record. Prefer the loan account (carries
      // real balance/disbursement data); fall back to the active application.
      // Fall back missing fields to the linked application/disbursement record
      // so no field shows a bare dash when data exists.
      let activeLoan: ActiveLoan | null = null
      if (activeAccount) {
        activeLoan = {
          id: activeAccount.id,
          loan_ref: activeAccount.loan_ref,
          status: activeAccount.status,
          product_id: activeAccount.product_id ?? null,
          productName: productName(activeAccount.product_id ?? null),
          amount_outstanding_kobo: activeAccount.amount_outstanding_kobo ?? null,
          total_paid_kobo: activeAccount.total_paid_kobo ?? null,
          disbursed_at: activeAccount.disbursed_at || activeAccount.disbursed_on || null,
          created_at: activeAccount.created_at ?? null,
          applicationId: activeAccount.application_id ?? null,
        }
      } else if (activeApplication) {
        activeLoan = {
          id: activeApplication.id,
          loan_ref: activeApplication.reference,
          status: activeApplication.status,
          product_id: activeApplication.product_id ?? null,
          productName: productName(activeApplication.product_id ?? null),
          amount_outstanding_kobo: null,
          total_paid_kobo: null,
          disbursed_at: null,
          created_at: activeApplication.created_at ?? null,
          applicationId: activeApplication.id,
        }
      }

      if (activeLoan && activeLoan.applicationId) {
        const app = appById.get(activeLoan.applicationId)
        if (app) {
          if (activeLoan.amount_outstanding_kobo == null && app.requested_amount != null) {
            activeLoan.amount_outstanding_kobo = Number(app.requested_amount) * 100
          }
          if (!activeLoan.disbursed_at) {
            activeLoan.disbursed_at = app.created_at ?? null
          }
        }
      }
      // An active loan with no recorded payments yet shows ₦0.00, not a dash.
      if (activeLoan && activeLoan.total_paid_kobo == null) {
        activeLoan.total_paid_kobo = 0
      }

      // Reflect the active loan's resolved balances/dates on its table row so
      // the My Loans & Applications columns (product, disbursed at, total paid)
      // fall back to the linked application/disbursement record.
      if (activeLoan) {
        rows.forEach((r) => {
          const isActive = r.id === activeLoan.id || r.reference === activeLoan.loan_ref
          if (!isActive) return
          if (r.amount == null && activeLoan.amount_outstanding_kobo != null) {
            r.amount = activeLoan.amount_outstanding_kobo
          }
          if (r.disbursedAt == null && activeLoan.disbursed_at) {
            r.disbursedAt = activeLoan.disbursed_at
          }
          if (r.paid == null && activeLoan.total_paid_kobo != null) {
            r.paid = activeLoan.total_paid_kobo
          }
        })
      }

      setLoans(rows)
      setCustomer(customerData ?? null)
      setInProgressApplication(inProgressApplication ?? null)
      setPayoutVerified(payoutVerified)
      activeLoanRef.current = activeLoan
      setActiveLoan(activeLoan)
    } catch (err: any) {
      setError(err.message || 'Failed to load your loans and applications.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    reload()
  }, [auth.user?.id])

  // Auto-open the Monnify checkout tab when a checkout URL is ready. Browser
  // popup blockers may prevent this, so the modal also renders a direct link
  // labeled "Open Monnify Checkout" as a reliable fallback.
  useEffect(() => {
    if (payNowAwaitingVerification && payNowCheckoutUrl) {
      window.open(payNowCheckoutUrl, '_blank', 'noopener,noreferrer')
    }
  }, [payNowAwaitingVerification, payNowCheckoutUrl])

  // Temporary repayment virtual account (deterministic virtual NUBAN derived
  // from customer id, Module 3). Not a real bank account — routes repayments
  // to this borrower's loan account(s).
  const virtualAccount = customer?.id
    ? `400${String(customer.id).slice(-6)}`
    : null

  const outstanding = activeLoan?.amount_outstanding_kobo ?? null
  const totalPaid = activeLoan?.total_paid_kobo ?? null

  async function handlePayNow() {
    if (!activeLoan) return
    if (!/^\d+$/.test(payNowAmount) || Number(payNowAmount) <= 0) {
      setPayNowError('Please enter a valid amount.')
      return
    }

    const amountKobo = Number(payNowAmount) * 100
    const reference = `REPAY-${crypto.randomUUID()}`

    setPayNowProcessing(true)
    setPayNowError(null)
    setPayNowSuccess(null)

    try {
      if (PAYMENT_PROVIDER === 'monnify') {
        // Monnify gateway flow: initialize transaction, show checkout URL,
        // then verify after the borrower completes payment.
        const customerEmail = customer?.email ?? ''
        const customerName = customer?.full_name ?? ''
        const initResult = await initRepayment({
          amountKobo,
          customerEmail,
          customerName,
          paymentReference: reference,
          paymentDescription: `Loan repayment for ${activeLoan.loan_ref}`,
        })

        setPayNowPaymentReference(reference)
        setPayNowCheckoutUrl(initResult.checkoutUrl ?? null)
        setPayNowTransactionReference(initResult.transactionReference ?? null)
        setPayNowAwaitingVerification(true)
        setPayNowProcessing(false)
        return
      }

      const result = await processRepayment({
        loanAccountId: activeLoan.id,
        applicationId: activeLoan.applicationId ?? undefined,
        amountKobo,
        reference,
        paymentMethod: 'virtual_account',
      })

      setPayNowSuccess({ message: result.message, newBalanceKobo: result.newBalanceKobo })
      setPayNowAmount('')
      // Refresh to reflect updated balance.
      await reload()
    } catch (err: any) {
      setPayNowError(err.message || 'Repayment failed. Please try again.')
    } finally {
      if (!payNowAwaitingVerification) {
        setPayNowProcessing(false)
      }
    }
  }

  // Record a verified repayment against the active loan and refresh the view so
  // the outstanding balance / total paid reflect the recorded repayment.
  async function recordRepayment(params: {
    reference: string
    amountKobo: number
    loanAccountId: string
    applicationId?: string
  }): Promise<boolean> {
    if (!params.loanAccountId) {
      setPayNowError('No active loan to record the repayment against.')
      return false
    }
    setPayNowProcessing(true)
    setPayNowError(null)
    try {
      const result = await processRepayment({
        loanAccountId: params.loanAccountId,
        applicationId: params.applicationId,
        amountKobo: params.amountKobo,
        reference: params.reference,
        paymentMethod: 'online_provider',
      })
      setPayNowSuccess({ message: result.message, newBalanceKobo: result.newBalanceKobo })
      setPayNowAmount('')
      setPayNowCheckoutUrl(null)
      setPayNowPaymentReference(null)
      setPayNowAwaitingVerification(false)
      // Refresh to reflect updated balance.
      await reload()
      return true
    } catch (err: any) {
      setPayNowError(err.message || 'Repayment recording failed. Please try again.')
      return false
    } finally {
      setPayNowProcessing(false)
    }
  }

  async function handleVerifyPayment() {
    if (!payNowPaymentReference || !activeLoan) return

    setPayNowProcessing(true)
    setPayNowError(null)

    try {
      // Step 1: Verify the transaction with Monnify gateway.
      // Prefer Monnify's transactionReference (MNFY|...); fall back to the
      // merchant paymentReference (REPAY-...) if the former isn't available.
      const transactionRef = payNowTransactionReference ?? payNowPaymentReference
      if (!transactionRef) {
        setPayNowError('No payment reference to verify.')
        return
      }
      const verifyResult = await verifyRepayment({
        transactionReference: transactionRef,
      })

      if (!verifyResult.ok || verifyResult.status !== 'success') {
        setPayNowError(`Payment verification failed: ${verifyResult.status ?? 'unknown status'}.`)
        return
      }

      // Step 2: Record the repayment via processRepaymentService.
      const amountKobo = Number(payNowAmount) * 100
      await recordRepayment({
        reference: payNowPaymentReference,
        amountKobo,
        loanAccountId: activeLoan!.id,
        applicationId: activeLoan.applicationId ?? undefined,
      })
      setPayNowTransactionReference(null)
    } catch (err: any) {
      setPayNowError(err.message || 'Repayment verification failed. Please try again.')
      setPayNowTransactionReference(null)
    } finally {
      setPayNowProcessing(false)
    }
  }

  // Auto-verify a repayment when Monnify redirects back to the loans page with
  // ?paymentReference=... (the redirectUrl set on init-transaction). Clears the
  // query string so refreshing the page does not re-verify the same payment.
  useEffect(() => {
    let didVerify = false
    const verifyRedirectPayment = async () => {
      if (didVerify) return
      const params = new URLSearchParams(window.location.search)
      const paymentReference = params.get('paymentReference')
      if (!paymentReference) return
      didVerify = true
      window.history.replaceState({}, document.title, window.location.pathname)
      setPayNowProcessing(true)
      setPayNowError(null)
      try {
        // Prefer Monnify's transactionReference (MNFY|...) captured when the
        // payment was initiated; fall back to the paymentReference (REPAY-...)
        // from the redirect URL if the former isn't available (e.g. page was
        // refreshed after redirect).
        const transactionRef = payNowTransactionReference ?? paymentReference
        const verifyResult = await verifyRepayment({ transactionReference: transactionRef })
        if (!verifyResult.ok || verifyResult.status !== 'success') {
          setPayNowError(`Payment verification failed: ${verifyResult.status ?? 'unknown status'}.`)
          setPayNowTransactionReference(null)
          return
        }
        // Monnify reports amounts in Naira; processRepayment expects kobo.
        const amountKobo = Math.round(Number(verifyResult.amount ?? 0) * 100)
        if (amountKobo <= 0) {
          setPayNowError('Could not determine the paid amount from Monnify.')
          setPayNowTransactionReference(null)
          return
        }
        // Ensure the borrower's loans are loaded (and hence activeLoanRef is
        // populated) before recording against the resolved active loan. This
        // effect runs once on mount, so it cannot rely on a stale closure.
        await reload()
        const currentLoan = activeLoanRef.current
        if (!currentLoan?.id) {
          setPayNowError('No active loan to record the repayment against.')
          setPayNowTransactionReference(null)
          return
        }
        await recordRepayment({
          reference: paymentReference,
          amountKobo,
          loanAccountId: currentLoan.id,
          applicationId: currentLoan.applicationId ?? undefined,
        })
        setPayNowTransactionReference(null)
      } catch (err: any) {
        setPayNowError(err.message || 'Redirect payment verification failed.')
        setPayNowTransactionReference(null)
      } finally {
        setPayNowProcessing(false)
      }
    }
    verifyRedirectPayment()
  }, [])

  if (loading) return <Spinner label="Loading your loans and applications…" />
  if (error) return <Alert tone="error">{error}</Alert>

  const columns: Column<LoanRow>[] = [
    {
      key: 'reference',
      header: 'Reference',
      render: (r) => <span className="font-mono text-xs font-bold text-navy-900">{r.reference}</span>,
    },
    {
      key: 'type',
      header: 'Type',
      render: (r) =>
        r.source === 'loan_account' ? (
          <span className="text-xs font-semibold text-[#0B2F5B]">Loan Account</span>
        ) : (
          <span className="text-xs font-semibold text-[#667085]">Application</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <StatusBadge status={r.status as ApplicationStatus} />,
    },
    {
      key: 'product',
      header: 'Product',
      render: (r) => (
        <span className="text-muted">{r.productName || r.product_id || '—'}</span>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      render: (r) =>
        r.amount == null ? (
          <span className="text-muted">—</span>
        ) : (
          <span className="font-semibold text-navy-900">{formatNairaFromKobo(r.amount)}</span>
        ),
    },
    {
      key: 'disbursed',
      header: 'Disbursed At',
      render: (r) => (
        <span className="text-muted font-mono text-xs">{r.disbursedAt ? formatDate(r.disbursedAt) : '—'}</span>
      ),
    },
    {
      key: 'paid',
      header: 'Total Paid',
      render: (r) =>
        r.paid == null ? (
          <span className="text-muted">—</span>
        ) : (
          <span className="text-muted">{formatNairaFromKobo(r.paid)}</span>
        ),
    },
    {
      key: 'actions',
      header: '',
      render: (r) => {
        if (r.source === 'loan_application') {
          return (
            <Button
              variant="secondary"
              onClick={() => navigate(`/track?ref=${r.reference}`)}
              className="px-3 py-1.5 text-xs"
            >
              Track
            </Button>
          )
        }
        return (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => navigate(`/borrower/repayment-schedule?loan=${r.id}`)}
              className="px-3 py-1.5 text-xs"
            >
              Schedule
            </Button>
            <Button
              variant="secondary"
              onClick={() => navigate(`/borrower/payment-history?loan=${r.id}`)}
              className="px-3 py-1.5 text-xs"
            >
              History
            </Button>
          </div>
        )
      },
      className: 'min-w-[150px]',
    },
  ]

  return (
    <div className="space-y-6">
      {/* Surface repayment/verification errors even when the Pay Now modal is
          closed (e.g. a Monnify redirect that failed to record). The modal
          renders its own payNowError when open, so this only shows when closed. */}
      {!payNowOpen && payNowError && (
        <Alert tone="error">{payNowError}</Alert>
      )}

      {/* =========================================
          Borrower & Loan Details Card (Module 3)
      ========================================= */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        <div className="lg:col-span-3">
          <div className="rounded-2xl border border-[#DCE5F1] bg-white p-6 shadow-sm">
            <h2 className="font-heading text-lg font-extrabold text-[#061E45] mb-4">
              Your Loan Details
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Customer</span>
                <p className="mt-0.5 font-semibold text-navy-900">{customer?.full_name || customer?.email || '—'}</p>
              </div>
              <div>
                <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Customer Number</span>
                <p className="mt-0.5 font-mono text-xs text-[#475467]">{customer?.customer_number || '—'}</p>
              </div>
              <div>
                <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">KYC Status</span>
                <p className={`mt-0.5 font-semibold text-xs capitalize ${customer?.kyc_status === 'complete' ? 'text-[#166534]' : 'text-[#92400E]'}`}>
                  {formatKycStatus(customer?.kyc_status)}
                </p>
              </div>
              <div>
                <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Active Loan</span>
                <p className="mt-0.5 font-mono text-xs font-bold text-navy-900">{activeLoan?.loan_ref || '—'}</p>
              </div>
              <div>
                <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Status</span>
                <p className={`mt-0.5 font-semibold text-xs ${activeLoan?.status === 'active_loan' ? 'text-[#166534]' : 'text-[#667085]'}`}>
                  {activeLoan?.status || '—'}
                </p>
              </div>
              <div>
                <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Disbursed At</span>
                <p className="mt-0.5 font-mono text-xs text-[#475467]">{activeLoan?.disbursed_at ? formatDate(activeLoan.disbursed_at) : '—'}</p>
              </div>
            </div>

            <div className="mt-6 rounded-xl border border-[#DCE5F1] bg-[#F1F6FE]/60 p-5">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#061E45] mb-3">Balances</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-lg bg-white p-3">
                  <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Outstanding</span>
                  <p className="mt-0.5 font-mono font-bold text-red-700">{outstanding != null ? formatNairaFromKobo(outstanding) : '—'}</p>
                </div>
                <div className="rounded-lg bg-white p-3">
                  <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Total Paid</span>
                  <p className="mt-0.5 font-mono font-bold text-[#166534]">{totalPaid != null ? formatNairaFromKobo(totalPaid) : '—'}</p>
                </div>
                <div className="rounded-lg bg-white p-3 border border-[#0B2F5B]">
                  <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#0B2F5B]">Payout Verified</span>
                  <p className={`mt-0.5 font-mono text-xs font-bold ${payoutVerified ? 'text-[#166534]' : 'text-[#92400E]'}`}>
                    {payoutVerified ? 'Yes (Verified)' : 'No'}
                  </p>
                </div>
              </div>
            </div>

            {/* Application-in-progress transparency: shown when there is no
                disbursed loan account yet but an application is being processed. */}
            {!activeLoan && inProgressApplication && (
              <div className="mt-6 rounded-xl border border-[#DCE5F1] bg-[#F1F6FE]/60 p-5">
                <div className="flex items-center gap-3 mb-3">
                  <Info className="h-4 w-4 text-[#0B2F5B]" aria-hidden="true" />
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#061E45]">
                    Application in Progress
                  </h3>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-sm">
                  <div>
                    <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">
                      Application
                    </span>
                    <p className="mt-0.5 font-mono text-xs font-bold text-navy-900">
                      {inProgressApplication.reference ?? inProgressApplication.id}
                    </p>
                  </div>
                  <div>
                    <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">
                      Status
                    </span>
                    <p className="mt-0.5">
                      <StatusBadge status={inProgressApplication.status as ApplicationStatus} />
                    </p>
                  </div>
                  <div>
                    <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">
                      Requested Amount
                    </span>
                    <p className="mt-0.5 font-semibold text-navy-900">
                      {inProgressApplication.requested_amount != null
                        ? formatNaira(inProgressApplication.requested_amount)
                        : '—'}
                    </p>
                  </div>
                  <div>
                    <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">
                      Next Step
                    </span>
                    <p className="mt-0.5 text-xs text-[#475467] leading-relaxed">
                      {nextStepFor(inProgressApplication.status)}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-1">
          {/* =========================================
              Temporary Repayment Virtual Account Card (Module 3)
          ========================================= */}
          <div className="rounded-2xl border-2 border-[#0B2F5B] bg-[#072452] text-white p-6 shadow-lg">
            <div className="flex items-center gap-2 mb-3">
              <span className="w-2 h-2 rounded-full bg-[#FFD036]" />
              <h3 className="text-sm font-extrabold text-[#FFD036] uppercase tracking-wide">Repay Via Virtual Account</h3>
            </div>
            <p className="text-[11px] text-[#DCE5F1]/80 mb-4">
              {activeLoan
                ? 'Transfer funds to this virtual account to repay your loan. Payments are matched automatically to your active loan account.'
                : 'No active loan to repay yet. Your application is being processed — you can repay once your loan is disbursed.'}
            </p>
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-medium text-[#DCE5F1]">Account Number</span>
              <span className="font-mono text-xl font-bold text-white">{virtualAccount || '—'}</span>
            </div>
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-medium text-[#DCE5F1]">Account Name</span>
              <span className="text-xs font-medium text-white truncate max-w-[120px]">{customer?.full_name || 'CLOBANS FINANCE CUSTOMER'}</span>
            </div>
            <div className="flex items-center justify-between mb-6">
              <span className="text-xs font-medium text-[#DCE5F1]">Bank</span>
              <span className="text-xs font-medium text-white">CLOBANS MFB (Virtual)</span>
            </div>
            <Button
              type="button"
              disabled={!activeLoan}
              onClick={() => { setPayNowAmount(''); setPayNowError(null); setPayNowSuccess(null); setPayNowCheckoutUrl(null); setPayNowPaymentReference(null); setPayNowAwaitingVerification(false); setPayNowOpen(true) }}
              className={`w-full rounded-xl px-4 py-2.5 text-sm font-extrabold ${!activeLoan ? 'bg-[#DCE5F1] text-[#667085]' : '!text-[#061E45] bg-[#FFD036] hover:bg-[#FFE066]'}`}
              style={!activeLoan ? undefined : { color: '#061E45' }}
            >
              Pay Now
            </Button>
          </div>

          <div className="mt-4 rounded-xl border border-[#DCE5F1] bg-white p-4">
            <span className="block text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Quick Actions</span>
            <div className="mt-2 flex flex-col gap-2">
              <Button
                variant="secondary"
                onClick={() => navigate(`/borrower/repayment-schedule${activeLoan ? `?loan=${activeLoan.id}` : ''}`)}
                className="w-full text-xs justify-between"
              >
                <span>View Repayment Schedule</span>
              </Button>
              <Button
                variant="secondary"
                onClick={() => navigate(`/borrower/payment-history${activeLoan ? `?loan=${activeLoan.id}` : ''}`)}
                className="w-full text-xs justify-between"
              >
                <span>View Payment History</span>
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* =========================================
          Loans & Applications Table (existing)
      ========================================= */}
      <div>
        <h1 className="text-2xl font-bold text-navy-900">My Loans & Applications</h1>
        <p className="mt-1 text-sm text-muted">
          Your active and past loan accounts and applications. Rows are filtered to
          your account only — no other borrower's data is visible here. When a loan
          account is linked to an application the two are shown as a single row.
        </p>
      </div>

      <DataTable
        columns={columns}
        rows={loans}
        rowKey={(r) => r.id}
        loading={loading}
        emptyTitle="No loans or applications found"
        emptyDescription="You don't have any loan accounts or applications yet. Apply for financing to get started."
        onRowClick={(r) => {
          if (r.source === 'loan_account') {
            navigate(`/borrower/repayment-schedule?loan=${r.id}`)
          } else {
            navigate(`/track?ref=${r.reference}`)
          }
        }}
      />

      {/* =========================================
          Pay Now Modal (Module 3)
      ========================================= */}
      {payNowOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => { setPayNowCheckoutUrl(null); setPayNowPaymentReference(null); setPayNowAwaitingVerification(false); setPayNowOpen(false) }} />
          <div className="relative bg-white rounded-2xl border border-[#DCE5F1] p-6 max-w-md w-full mx-4 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-heading text-lg font-extrabold text-[#061E45]">Pay Now</h2>
              <Button type="button" variant="secondary" onClick={() => { setPayNowCheckoutUrl(null); setPayNowPaymentReference(null); setPayNowAwaitingVerification(false); setPayNowOpen(false) }} className="p-1">
                ✕
              </Button>
            </div>
            <p className="text-xs text-[#475467] mb-4">
              Enter an amount to repay your active loan ({activeLoan?.loan_ref || '—'}).
            </p>

            {payNowError && (
              <div className="mb-4 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
                {payNowError}
              </div>
            )}

            {payNowSuccess && (
              <div className="mb-4 rounded-lg border border-[#22C55E]/30 bg-[#F0FDF4]/60 px-3 py-2 text-xs text-[#166534]">
                {payNowSuccess.message} <br />
                New outstanding balance: <span className="font-mono font-bold">{formatNairaFromKobo(payNowSuccess.newBalanceKobo)}</span>
              </div>
            )}

            {!payNowSuccess && payNowAwaitingVerification ? (
              <div className="space-y-3">
                <p className="text-xs text-[#475467]">
                  Complete your payment on Monnify Checkout, then verify here.
                </p>
                {payNowCheckoutUrl && (
                  <a
                    href={payNowCheckoutUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full block rounded-xl border border-[#0B2F5B] px-5 py-3 text-sm font-extrabold text-[#0B2F5B] text-center hover:bg-[#F8FAFD]"
                  >
                    Open Monnify Checkout
                  </a>
                )}
                <Button
                  type="button"
                  onClick={handleVerifyPayment}
                  disabled={payNowProcessing}
                  loading={payNowProcessing}
                  className="w-full rounded-xl bg-[#0B2F5B] px-5 py-3 text-sm font-extrabold text-white hover:bg-[#083a6e] disabled:bg-[#DCE5F1] disabled:text-[#667085]"
                >
                  Verify Payment
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block text-xs font-extrabold uppercase tracking-wide text-[#061E45]">
                  Amount (NGN)
                </label>
                <input
                  type="number"
                  value={payNowAmount}
                  onChange={(e) => setPayNowAmount(e.target.value)}
                  placeholder="e.g. 5000"
                  className="w-full rounded-lg border border-[#DCE5F1] bg-[#F8FAFD] px-3 py-2.5 text-sm text-navy-900 focus:border-[#0B2F5B] focus:outline-none"
                />
                <p className="text-[10px] text-[#667085]">
                  Outstanding balance: {outstanding != null ? formatNairaFromKobo(outstanding) : '—'}
                </p>
                <Button
                  type="button"
                  onClick={handlePayNow}
                  disabled={payNowProcessing || !payNowAmount}
                  loading={payNowProcessing}
                  className="w-full rounded-xl bg-[#0B2F5B] px-5 py-3 text-sm font-extrabold text-white hover:bg-[#083a6e] disabled:bg-[#DCE5F1] disabled:text-[#667085]"
                >
                  Confirm Payment
                </Button>
              </div>
            )}

            {payNowSuccess && (
              <Button
                type="button"
                onClick={() => setPayNowOpen(false)}
                className="w-full rounded-xl bg-[#166534] px-5 py-3 text-sm font-extrabold text-white hover:bg-[#15803d]"
              >
                Done
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
