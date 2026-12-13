// src/pages/staff/RepaymentSchedulePage.tsx
// Staff repayment schedule inspection page.
//
// Lists the organisation's loan accounts and, for a selected account, shows the
// generated repayment schedule (instalments with due/paid amounts and status).
// A schedule can only be generated for a loan backed by a settled disbursement
// (enforced server-side by generate_repayment_schedule).
import { useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import {
  generateRepaymentSchedule,
  fetchLoanAccounts,
  fetchRepaymentSchedule,
  fetchInstallmentsByLoanAccount,
  type RepaymentInstallment,
} from '@/services/repayment/repaymentService'
import { calculateSchedule, type ScheduleInput } from '@/services/repayment/calculation'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNairaFromKobo, formatDate } from '@/utils/format'

const STATUS_COLOURS: Record<string, string> = {
  upcoming: 'bg-slate-100 text-slate-600',
  due: 'bg-blue-100 text-blue-800',
  overdue: 'bg-red-100 text-red-800',
  paid: 'bg-emerald-100 text-emerald-800',
  partially_paid: 'bg-orange-100 text-orange-800',
  rescheduled: 'bg-purple-100 text-purple-800',
  waived: 'bg-amber-100 text-amber-800',
}

type LoanAccountSummary = {
  id: string
  reference: string
  customerId: string | null
  principalAmountKobo: number
  status: string
  amountOutstandingKobo: number
  totalPaidKobo: number
  frequency: string
  interestMethod: string
}

export default function RepaymentSchedulePage() {
  const { activeOrg, user } = useAuth()

  const [loanAccounts, setLoanAccounts] = useState<LoanAccountSummary[]>([])
  const [selectedLoanAccountId, setSelectedLoanAccountId] = useState<string | null>(null)
  const [schedule, setSchedule] = useState<{
    id: string
    reference: string
    totalAmountKobo: number
    installmentCount: number
    frequency: string
    status: string
    amountOutstandingKobo: number
  } | null>(null)
  const [installments, setInstallments] = useState<RepaymentInstallment[]>([])
  const [loading, setLoading] = useState(false)
  const [generating, setGenerating] = useState(false)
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

  async function handleSelect(reference: string) {
    const account = loanAccounts.find((a) => a.reference === reference)
    if (!account) return
    setSelectedLoanAccountId(account.id)
    setSchedule(null)
    setInstallments([])
    setError(null)
    try {
      const sched = await fetchRepaymentSchedule(account.id)
      setSchedule(sched ?? null)
      if (sched) {
        setInstallments(await fetchInstallmentsByLoanAccount(account.id))
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load repayment schedule.')
    }
  }

  async function handleGenerate() {
    if (!selectedLoanAccountId || !user) {
      setError('Select a loan account first.')
      return
    }
    setGenerating(true)
    setError(null)
    try {
      await generateRepaymentSchedule({ loanAccountId: selectedLoanAccountId })
      const sched = await fetchRepaymentSchedule(selectedLoanAccountId)
      setSchedule(sched ?? null)
      const acct = loanAccounts.find((a) => a.id === selectedLoanAccountId)
      if (acct) {
        setInstallments(await fetchInstallmentsByLoanAccount(acct.id))
      }
    } catch (err: any) {
      setError(err.message || 'Failed to generate schedule.')
    } finally {
      setGenerating(false)
    }
  }

  const selected = loanAccounts.find((a) => a.id === selectedLoanAccountId)
  const totals = {
    due: installments.reduce((s, it) => s + it.totalDueKobo, 0),
    paid: installments.reduce((s, it) => s + it.amountPaidKobo, 0),
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Repayment Schedules</h1>
        <p className="mt-1 text-sm text-muted">
          Inspect instalment schedules for disbursed loans. Schedules are
          generated server-side from settled disbursements; amounts are in kobo.
        </p>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {/* Loan account selector */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
        <h2 className="text-lg font-bold text-navy-900">Select loan account</h2>
        {loading ? (
          <div className="flex items-center justify-center py-8 text-muted">Loading loan accounts…</div>
        ) : loanAccounts.length === 0 ? (
          <p className="text-sm text-muted">No loan accounts found for this organisation.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Loan account</label>
              <select
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={selectedLoanAccountId ?? ''}
                onChange={(e) => handleSelect(e.target.value)}
              >
                <option value="">Choose a loan account</option>
                {loanAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.reference} · {formatNairaFromKobo(a.principalAmountKobo)} · {a.status}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <Button
                variant="primary"
                loading={generating}
                disabled={generating || !selectedLoanAccountId}
                onClick={handleGenerate}
              >
                Generate schedule
              </Button>
            </div>
          </div>
        )}
        {selected && (
          <div className="bg-slate-50 p-3 rounded-lg text-sm">
            <p className="text-xs text-muted">Selected account</p>
            <p className="font-mono font-bold text-ink">{selected.reference}</p>
            <p className="text-xs text-muted">
              Principal {formatNairaFromKobo(selected.principalAmountKobo)} · Outstanding{' '}
              {formatNairaFromKobo(selected.amountOutstandingKobo)} · Paid {formatNairaFromKobo(selected.totalPaidKobo)}
            </p>
          </div>
        )}
      </section>

      {/* Schedule + instalments */}
      {schedule && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-navy-900">Instalment schedule</h2>
              <p className="text-sm text-muted">
                {schedule.reference} · {schedule.installmentCount} instalments ·{' '}
                {schedule.frequency}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="bg-slate-50 p-2 rounded">
                <p className="text-xs text-muted">Total due</p>
                <p className="font-mono font-bold text-ink">{formatNairaFromKobo(totals.due)}</p>
              </div>
              <div className="bg-slate-50 p-2 rounded">
                <p className="text-xs text-muted">Total paid</p>
                <p className="font-mono font-bold text-ink">{formatNairaFromKobo(totals.paid)}</p>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="p-3">#</th>
                  <th className="p-3">Due date</th>
                  <th className="p-3 text-right">Principal due</th>
                  <th className="p-3 text-right">Interest due</th>
                  <th className="p-3 text-right">Total due</th>
                  <th className="p-3 text-right">Amount paid</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {installments.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-4 text-center text-muted">
                      No instalments generated yet.
                    </td>
                  </tr>
                ) : (
                  installments.map((it) => (
                    <tr key={it.id} className="border-b border-slate-100">
                      <td className="p-3 font-mono text-xs text-navy-900">{it.installmentNumber}</td>
                      <td className="p-3 text-xs text-ink">{formatDate(it.dueDate)}</td>
                      <td className="p-3 text-right font-mono text-xs text-ink">
                        {formatNairaFromKobo(it.principalDueKobo)}
                      </td>
                      <td className="p-3 text-right font-mono text-xs text-ink">
                        {formatNairaFromKobo(it.interestDueKobo)}
                      </td>
                      <td className="p-3 text-right font-mono text-xs text-ink">
                        {formatNairaFromKobo(it.totalDueKobo)}
                      </td>
                      <td className="p-3 text-right font-mono text-xs text-ink">
                        {formatNairaFromKobo(it.amountPaidKobo)}
                      </td>
                      <td className="p-3">
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_COLOURS[it.status] ?? 'bg-slate-100 text-slate-600'}`}>
                          {it.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {!schedule && selected && !error && (
        <p className="text-sm text-muted">
          No schedule generated for this loan account yet. Click "Generate schedule" to
          create instalments from the disbursed loan.
        </p>
      )}
    </div>
  )
}
