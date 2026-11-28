// src/pages/staff/RepaymentHistoryPage.tsx
// Staff repayment history page.
//
// Lists recorded repayments for the organisation's loan accounts, with status,
// channel and allocation status. Select a loan account to filter its history.
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/features/auth/useAuth'
import { fetchLoanAccounts, fetchRepaymentsByLoanAccount } from '@/services/repayment/repaymentService'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatDate } from '@/utils/format'

type LoanAccountSummary = {
  id: string
  reference: string
  principalAmountKobo: number
  amountOutstandingKobo: number
  status: string
}

const STATUS_COLOURS: Record<string, string> = {
  pending: 'bg-slate-100 text-slate-600',
  processing: 'bg-blue-100 text-blue-800',
  settled: 'bg-emerald-100 text-emerald-800',
  failed: 'bg-red-100 text-red-800',
  reversed: 'bg-amber-100 text-amber-800',
}

export default function RepaymentHistoryPage() {
  const { activeOrg } = useAuth()
  const navigate = useNavigate()

  const [loanAccounts, setLoanAccounts] = useState<LoanAccountSummary[]>([])
  const [selectedLoanAccountId, setSelectedLoanAccountId] = useState<string | null>(null)
  const [repayments, setRepayments] = useState<Array<{
    id: string
    reference: string
    amountKobo: number
    status: string
    channel: string | null
    providerReference: string | null
    allocationStatus: string | null
    createdAt: string | null
  }>>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (activeOrg) loadLoanAccounts()
  }, [activeOrg?.orgId])

  async function loadLoanAccounts() {
    if (!activeOrg) return
    setLoading(true)
    setError(null)
    try {
      setLoanAccounts(await fetchLoanAccounts(activeOrg.orgId))
    } catch (err: any) {
      setError(err.message || 'Failed to load loan accounts.')
    } finally {
      setLoading(false)
    }
  }

  async function loadRepayments(loanAccountId: string) {
    setLoading(true)
    setError(null)
    try {
      const rows = await fetchRepaymentsByLoanAccount(loanAccountId)
      setRepayments(
        rows.map((r) => ({
          id: r.id,
          reference: r.reference,
          amountKobo: r.amountKobo,
          status: r.status,
          channel: r.channel,
          providerReference: r.providerReference,
          allocationStatus: r.allocationStatus,
          createdAt: r.createdAt,
        }))
      )
    } catch (err: any) {
      setError(err.message || 'Failed to load repayment history.')
    } finally {
      setLoading(false)
    }
  }

  const selected = loanAccounts.find((a) => a.id === selectedLoanAccountId)

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Repayment History</h1>
        <p className="mt-1 text-sm text-muted">
          Recorded repayments per loan account, with channel and waterfall
          allocation status. Amounts are in kobo.
        </p>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
        <h2 className="text-lg font-bold text-navy-900">Filter by loan account</h2>
        {loading ? (
          <div className="flex items-center justify-center py-8 text-muted">Loading loan accounts…</div>
        ) : loanAccounts.length === 0 ? (
          <p className="text-sm text-muted">No loan accounts found for this organisation.</p>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <label className="text-xs font-medium text-slate-600">Loan account</label>
              <select
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={selectedLoanAccountId ?? ''}
                onChange={(e) => {
                  setSelectedLoanAccountId(e.target.value || null)
                  if (e.target.value) loadRepayments(e.target.value)
                  else setRepayments([])
                }}
              >
                <option value="">All accounts</option>
                {loanAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.reference} · outstanding {formatNaira(a.amountOutstandingKobo)}
                  </option>
                ))}
              </select>
              <Button
                variant="ghost"
                onClick={() => navigate('/staff/record-repayment')}
              >
                Record repayment
              </Button>
            </div>
          </>
        )}

        {selected && (
          <div className="bg-slate-50 p-3 rounded-lg text-sm">
            <p className="text-xs text-muted">Selected account</p>
            <p className="font-mono font-bold text-ink">{selected.reference}</p>
            <p className="text-xs text-muted">
              Outstanding {formatNaira(selected.amountOutstandingKobo)}
            </p>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="p-3">Reference</th>
                <th className="p-3 text-right">Amount</th>
                <th className="p-3">Channel</th>
                <th className="p-3">Status</th>
                <th className="p-3">Allocation</th>
                <th className="p-3">Provider ref.</th>
                <th className="p-3">Date</th>
              </tr>
            </thead>
            <tbody>
              {repayments.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-4 text-center text-muted">
                    No repayments recorded yet.
                  </td>
                </tr>
              ) : (
                repayments.map((r) => (
                  <tr key={r.id} className="border-b border-slate-100">
                    <td className="p-3 font-mono text-xs text-navy-900">{r.reference}</td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {formatNaira(r.amountKobo)}
                    </td>
                    <td className="p-3 text-xs text-muted">{r.channel ?? '—'}</td>
                    <td className="p-3">
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_COLOURS[r.status] ?? 'bg-slate-100 text-slate-600'}`}>
                        {r.status}
                      </span>
                    </td>
                    <td className="p-3 text-xs text-muted">{r.allocationStatus ?? '—'}</td>
                    <td className="p-3 text-xs font-mono text-muted">
                      {r.providerReference ?? '—'}
                    </td>
                    <td className="p-3 text-xs text-ink">{formatDate(r.createdAt)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
