import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/features/auth/useAuth'
import { getPipeline } from '@/services/staffApi'
import { verifyBankAndBvn } from '@/services/banking/verifyBankAndBvnService'
import { supabase } from '@/lib/supabase'
import { Alert } from '@/components/feedback'
import { DataTable, type Column } from '@/components/DataTable'
import { StatusBadge } from '@/components/StatusBadge'
import { Button } from '@/components/Button'
import { formatNaira, formatDate } from '@/utils/format'
import { disbursementReadinessLabel, type ApplicationStatus } from '@/types/status'
import SectionGuide from '@/components/SectionGuide'
import { isValidBankCode } from '@/services/banking/bankDirectory'

export default function PipelinePage() {
  const { activeOrg } = useAuth()
  const navigate = useNavigate()

  const [applications, setApplications] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<string>('ALL')
  const [reVerifying, setReVerifying] = useState<string | null>(null)
  const [reVerifyResult, setReVerifyResult] = useState<{
    applicationId: string
    accountName: string
    bvnMatch: boolean | null
    bvnMasked: string | null
    provider: string
    status: string
  } | null>(null)

  useEffect(() => {
    loadPipeline()
  }, [activeOrg])

  async function loadPipeline() {
    if (!activeOrg) return
    try {
      setLoading(true)
      const data = await getPipeline(activeOrg.orgId)
      setApplications(data || [])
    } catch (err: any) {
      setError(err.message || 'Failed to load pipeline applications.')
    } finally {
      setLoading(false)
    }
  }

  // Re-verify payout bank + BVN for a staff-selected application (Module 1).
  async function handleReVerify(app: any) {
    if (!app.payout_bank_code || !isValidBankCode(app.payout_bank_code)) {
      alert('Invalid payout bank code on this application.')
      return
    }
    if (!/^\d{10}$/.test(app.payout_account_number ?? '')) {
      alert('Invalid payout account number on this application.')
      return
    }

    setReVerifying(app.id)
    setReVerifyResult(null)
    try {
      const result = await verifyBankAndBvn({
        accountNumber: app.payout_account_number,
        bankCode: app.payout_bank_code,
        bvn: app.bvn ?? undefined,
        borrowerName: app.full_name ?? undefined,
      })

      // Persist the verification outcome on the application row.
      const { error: updateError } = await supabase
        .from('loan_applications')
        .update({
          payout_account_name: result.accountName,
          payout_account_verified: result.status === 'verified',
          payout_verified_at: result.status === 'verified'
            ? new Date().toISOString()
            : null,
        })
        .eq('id', app.id)
        .eq('org_id', activeOrg?.orgId ?? '')

      if (updateError) throw updateError

      setReVerifyResult({
        applicationId: app.id,
        accountName: result.accountName,
        bvnMatch: result.bvnMatch,
        bvnMasked: result.bvnMasked,
        provider: result.provider,
        status: result.status,
      })

      await loadPipeline()
    } catch (err: any) {
      alert(err.message || 'Re-verification failed.')
    } finally {
      setReVerifying(null)
    }
  }

  // Filter applications by status if selected
  const filteredApplications = applications.filter((app) => {
    if (statusFilter === 'ALL') return true
    return app.status === statusFilter
  })

  const columns: Column<any>[] = [
    { 
      key: 'reference', 
      header: 'Reference', 
      render: (r) => <span className="font-mono text-xs font-bold text-navy-900">{r.reference}</span> 
    },
    { 
      key: 'full_name', 
      header: 'Applicant Name', 
      render: (r) => <span className="font-medium text-ink">{r.full_name}</span> 
    },
    { 
      key: 'product', 
      header: 'Loan Product', 
      render: (r) => <span className="text-muted">{r.loan_products?.name || 'Standard Loan'}</span> 
    },
    { 
      key: 'amount', 
      header: 'Requested Amount', 
      render: (r) => <span className="font-semibold text-navy-900">{formatNaira(r.requested_amount)}</span> 
    },
    { 
      key: 'status',
      header: 'Status',
      render: (r) => {
        const status = r.status as ApplicationStatus
        const label =
          status === 'ready_for_disbursement' ? disbursementReadinessLabel() : undefined
        return <StatusBadge status={status} label={label} />
      },
    },
    {
      key: 'submitted_at',
      header: 'Submitted',
      render: (r) => <span className="text-xs text-muted">{formatDate(r.submitted_at)}</span>
    },
    {
      key: 'credit_score',
      header: 'Credit Score',
      render: (r) => {
        const band = r.credit_risk_band || '—'
        const score = r.credit_score ?? '—'
        return (
          <div className="flex items-center gap-2 text-xs">
            {score === '—' ? (
              <span className="text-muted">—</span>
            ) : (
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 font-bold border ${band === 'low' ? 'bg-emerald-100 text-emerald-800 border-emerald-200' : band === 'medium' ? 'bg-amber-100 text-amber-800 border-amber-200' : band === 'high' ? 'bg-orange-100 text-orange-800 border-orange-200' : 'bg-red-100 text-red-800 border-red-200'}`}
              >
                {score} · {band.charAt(0).toUpperCase() + band.slice(1)}
              </span>
            )}
          </div>
        )
      }
    },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Loan Pipeline</h1>
          <p className="mt-1 text-sm text-muted">Monitor and manage all active customer loan applications in real time.</p>
        </div>
        
        {/* Status Filter Dropdown */}
        <div className="flex items-center gap-2">
          <label htmlFor="status-filter" className="text-xs font-medium text-slate-700">Filter Status:</label>
          <select
            id="status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-navy-900 outline-none focus:border-emerald-600"
          >
            <option value="ALL">All Applications</option>
            <option value="new_application">New Application</option>
            <option value="initial_review">Initial Review</option>
            <option value="documents_required">Documents Required</option>
            <option value="kyc_review">KYC Review</option>
            <option value="credit_assessment">Credit Assessment</option>
            <option value="awaiting_approval">Awaiting Approval</option>
            <option value="approved">Approved</option>
            <option value="active_loan">Active Loan</option>
            <option value="declined">Declined</option>
          </select>
        </div>
      </div>

      <SectionGuide
        sections={[
          {
            title: 'Loan Pipeline — Application Management',
            description:
              'Monitor and manage all customer loan applications in real time, with KYC review, credit scoring and disbursement workflows.',
            items: [
              'Every row is one application: reference, applicant, loan product, requested amount, status and submission date.',
              'Use the status filter to focus on New Application, KYC Review, Credit Assessment, Awaiting Approval, Active Loan or Declined.',
              'Click a row to open the application detail page (documents, credit assessment, decision).',
              'Payout Bank & BVN Verification (Module 1): staff can re-verify the payout account name and BVN match before disbursement; BVN is masked for NDPR compliance.',
            ],
          },
        ]}
      />

      {/* =========================================
          Payout Bank & BVN Verification Card (Module 1)
      ========================================= */}
      <section className="rounded-xl border border-[#DCE5F1] bg-[#F1F6FE]/60 p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="font-heading text-lg font-extrabold text-[#061E45]">
              Payout Bank & BVN Verification
            </h2>
            <p className="text-xs text-[#475467]">
              Staff can re-verify the payout account name and BVN match for any
              application before disbursement. BVN is masked (NDPR compliant).
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {applications
            .filter((a) => a.payout_account_number && a.payout_bank_code)
            .map((app) => {
              const alreadyVerified = app.payout_account_verified
              const isVerifyingThis = reVerifying === app.id
              const resultForApp = reVerifyResult?.applicationId === app.id ? reVerifyResult : null

              return (
                <div
                  key={app.id}
                  className="rounded-lg border bg-white p-4 flex items-center justify-between gap-3"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-mono text-xs font-bold text-navy-900">
                        {app.reference}
                      </span>
                      {alreadyVerified ? (
                        <span className="text-[10px] font-bold text-[#166534] bg-[#F0FDF4]/60 px-2 py-0.5 rounded">
                          Verified
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-[#92400E] bg-[#FFFBEB]/60 px-2 py-0.5 rounded">
                          Unverified
                        </span>
                      )}
                    </div>
                    <div className="text-sm text-[#475467]">
                      {app.full_name} • {app.payout_bank_code} •{' '}
                      <span className="font-mono text-xs">{app.payout_account_number}</span>
                    </div>
                    {app.bvn && (
                      <div className="text-xs text-[#475467] mt-1">
                        BVN: <span className="font-mono">{'***' + (app.bvn ?? '').slice(-4)}</span>
                      </div>
                    )}
                    {app.payout_account_name && (
                      <div className="text-xs text-[#475467] mt-1">
                        Account name on file: {app.payout_account_name}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {resultForApp && (
                      <div className="text-xs font-semibold">
                        {resultForApp.bvnMatch !== null
                          ? resultForApp.bvnMatch
                            ? 'BVN matched'
                            : 'BVN no match'
                          : 'BVN not checked'}
                        • {resultForApp.provider}
                      </div>
                    )}
                    <Button
                      type="button"
                      onClick={() => handleReVerify(app)}
                      disabled={isVerifyingThis || alreadyVerified}
                      loading={isVerifyingThis}
                      variant={alreadyVerified ? 'secondary' : undefined}
                      className="px-3 py-1.5 text-xs"
                    >
                      {alreadyVerified ? 'Verified' : 'Re-verify Bank & BVN'}
                    </Button>
                  </div>
                </div>
              )
            })}
        </div>
      </section>

      {error && <Alert tone="error">{error}</Alert>}

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden p-6">
        <DataTable 
          columns={columns}
          rows={filteredApplications}
          rowKey={(r) => r.id}
          loading={loading}
          emptyTitle="No loan applications found"
          emptyDescription={statusFilter === 'ALL' ? "No applications have been submitted yet." : `No applications with status "${statusFilter}" found.`}
          onRowClick={(r) => navigate(`/staff/applications/${r.id}`)}
        />
      </section>
    </div>
  )
}