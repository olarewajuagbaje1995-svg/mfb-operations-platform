// src/pages/staff/SettlementPreviewPage.tsx
// Staff partial / early settlement preview page.
//
// Read-only preview of what it would cost to settle (partially or in full) a
// loan account early. No state is changed here — actual settlement goes through
// Record Repayment (server-side waterfall allocation).
//
// Early-settlement total = outstanding principal + unpaid interest / penalties
// on due or overdue instalments. Interest on future (upcoming) instalments is
// waived on early settlement and shown as "interest saved".
import { useState, useEffect } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import { fetchLoanAccounts, fetchInstallmentsByLoanAccount, type RepaymentInstallment } from '@/services/repayment/repaymentService'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatNairaFromKobo } from '@/utils/format'

type LoanAccountSummary = {
  id: string
  reference: string
  principalAmountKobo: number
  amountOutstandingKobo: number
  totalPaidKobo: number
  status: string
}

export default function SettlementPreviewPage() {
  const { activeOrg } = useAuth()

  const [loanAccounts, setLoanAccounts] = useState<LoanAccountSummary[]>([])
  const [selectedLoanAccountId, setSelectedLoanAccountId] = useState<string | null>(null)
  const [installments, setInstallments] = useState<RepaymentInstallment[]>([])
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

  async function loadInstallments(loanAccountId: string) {
    setLoading(true)
    setError(null)
    try {
      setInstallments(await fetchInstallmentsByLoanAccount(loanAccountId))
    } catch (err: any) {
      setError(err.message || 'Failed to load instalments.')
    } finally {
      setLoading(false)
    }
  }

  const selected = loanAccounts.find((a) => a.id === selectedLoanAccountId)

  // Settlement preview (read-only computation).
  const outstandingPrincipal = selected?.amountOutstandingKobo ?? 0
  const unpaidInterestPenalty = installments.reduce((sum, it) => {
    const unpaid = Math.max(it.totalDueKobo - it.amountPaidKobo, 0)
    const isDueOrOverdue = it.status === 'due' || it.status === 'overdue'
    return isDueOrOverdue ? sum + unpaid : sum
  }, 0)
  const interestSaved = installments.reduce((sum, it) => {
    return it.status === 'upcoming' ? sum + it.interestDueKobo : sum
  }, 0)
  const earlySettlementTotal = outstandingPrincipal + unpaidInterestPenalty
  const fullyPaid = outstandingPrincipal === 0

  async function handleSelect(reference: string) {
    const account = loanAccounts.find((a) => a.reference === reference)
    if (!account) return
    setSelectedLoanAccountId(account.id)
    setError(null)
    await loadInstallments(account.id)
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Settlement Preview</h1>
        <p className="mt-1 text-sm text-muted">
          Preview the cost of settling a loan account early. Read-only — no
          balances are changed. To actually settle, record a repayment (server
          waterfall allocation applies).
        </p>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
        <h2 className="text-lg font-bold text-navy-900">Select loan account</h2>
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
                onChange={(e) => handleSelect(e.target.value)}
              >
                <option value="">Choose a loan account</option>
                {loanAccounts.map((a) => (
                  <option key={a.id} value={a.reference}>
                    {a.reference} · {formatNairaFromKobo(a.principalAmountKobo)} · {a.status}
                  </option>
                ))}
              </select>
            </div>

            {selected && (
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-4 gap-3 text-sm">
                <div className="bg-slate-50 p-3 rounded-lg">
                  <p className="text-xs text-muted">Outstanding principal</p>
                  <p className="font-mono font-bold text-ink">
                    {formatNaira(outstandingPrincipal)}
                  </p>
                </div>
                <div className="bg-slate-50 p-3 rounded-lg">
                  <p className="text-xs text-muted">Unpaid interest / penalties (due or overdue)</p>
                  <p className="font-mono font-bold text-ink">{formatNaira(unpaidInterestPenalty)}</p>
                </div>
                <div className="bg-emerald-50 p-3 rounded-lg border border-emerald-100">
                  <p className="text-xs text-emerald-800">Interest saved by settling early</p>
                  <p className="font-mono font-bold text-emerald-800">
                    {formatNaira(interestSaved)}
                  </p>
                </div>
                <div className="bg-slate-50 p-3 rounded-lg">
                  <p className="text-xs text-muted">Early-settlement total</p>
                  <p className="font-mono font-bold text-ink">
                    {formatNaira(earlySettlementTotal)}
                  </p>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {selected && installments.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-3">
          <h2 className="text-lg font-bold text-navy-900">Instalments considered</h2>
          <p className="text-xs text-muted">
            Early-settlement total covers outstanding principal plus unpaid
            interest/penalties on due or overdue instalments. Interest on
            upcoming instalments is waived.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="p-3">#</th>
                  <th className="p-3">Due date</th>
                  <th className="p-3 text-right">Total due</th>
                  <th className="p-3 text-right">Amount paid</th>
                  <th className="p-3 text-right">Unpaid</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {installments.map((it) => {
                  const unpaid = Math.max(it.totalDueKobo - it.amountPaidKobo, 0)
                  const counts = it.status === 'due' || it.status === 'overdue'
                  return (
                    <tr key={it.id} className="border-b border-slate-100">
                      <td className="p-3 font-mono text-xs text-navy-900">{it.installmentNumber}</td>
                      <td className="p-3 text-xs text-ink">{it.dueDate}</td>
                      <td className="p-3 text-right font-mono text-xs text-ink">
                        {formatNairaFromKobo(it.totalDueKobo)}
                      </td>
                      <td className="p-3 text-right font-mono text-xs text-ink">
                        {formatNairaFromKobo(it.amountPaidKobo)}
                      </td>
                      <td className={`p-3 text-right font-mono text-xs ${
                        counts ? 'text-ink font-bold' : 'text-muted'
                      }`}>
                        {counts ? formatNaira(unpaid) : formatNaira(unpaid) + ' (waived)'}
                      </td>
                      <td className="p-3 text-xs">{it.status}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {!selected && !error && loanAccounts.length > 0 && (
        <p className="text-sm text-muted">
          Select a loan account to preview its settlement figures.
        </p>
      )}

      {fullyPaid && selected && (
        <Alert tone="success">
          This loan account is fully paid off (outstanding principal is zero).
        </Alert>
      )}
    </div>
  )
}
