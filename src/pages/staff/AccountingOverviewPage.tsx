// src/pages/staff/AccountingOverviewPage.tsx
// Staff accounting overview — read-only dashboard of the organisation's
// chart of accounts, posted journal activity, expenses, bank transactions
// and reconciliation batches. No state-changing actions here.
import { useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import { Alert, EmptyState, Spinner } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatNairaFromKobo, formatDate } from '@/utils/format'
import {
  fetchChartOfAccounts,
  fetchJournalEntries,
  fetchExpenses,
  fetchBankTransactions,
  fetchReconBatches,
  type ChartOfAccount,
} from '@/services/accounting/accountingService'

type StatusCount = { label: string; value: number; tone: 'info' | 'success' | 'error' | 'warning' }

export default function AccountingOverviewPage() {
  const { activeOrg } = useAuth()

  const [accounts, setAccounts] = useState<ChartOfAccount[]>([])
  const [journals, setJournals] = useState<any[]>([])
  const [expenses, setExpenses] = useState<any[]>([])
  const [bankTxns, setBankTxns] = useState<any[]>([])
  const [batches, setBatches] = useState<any[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (activeOrg) load()
  }, [activeOrg?.orgId])

  async function load() {
    setLoading(true)
    setError(null)
    try {
      const [a, j, e, b, bt] = await Promise.all([
        fetchChartOfAccounts(activeOrg!.orgId),
        fetchJournalEntries(activeOrg!.orgId),
        fetchExpenses(activeOrg!.orgId),
        fetchReconBatches(activeOrg!.orgId),
        fetchBankTransactions(activeOrg!.orgId),
      ])
      setAccounts(a)
      setJournals(j)
      setExpenses(e)
      setBatches(b)
      setBankTxns(bt)
    } catch (err: any) {
      setError(err.message || 'Failed to load accounting overview.')
    } finally {
      setLoading(false)
    }
  }

  const totalDebit = journals.reduce((s, j) => s + Number(j.total_debit_kobo || 0), 0)
  const totalCredit = journals.reduce((s, j) => s + Number(j.total_credit_kobo || 0), 0)
  const postedJournals = journals.filter((j) => j.status === 'posted').length
  const unreconciled = bankTxns.filter((t) => !t.reconciled).length
  const pendingExpenses = expenses.filter((x) => x.status === 'pending').length
  const paidExpenses = expenses.filter((x) => x.status === 'paid').length

  const byType: Record<string, number> = {}
  accounts.forEach((a) => {
    byType[a.type] = (byType[a.type] || 0) + 1
  })

  if (loading) return <Spinner label="Loading accounting overview…" />

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Accounting Overview</h1>
        <p className="mt-1 text-sm text-muted">
          Read-only view of the organisation's chart of accounts, journal
          activity, expenses and reconciliation batches. Amounts are in kobo.
        </p>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {!activeOrg && (
        <Alert tone="info">
          No organisation selected. Select an organisation to view accounting data.
        </Alert>
      )}

      {/* Key figures */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <StatCard
          label="Chart of accounts"
          value={accounts.length}
          sub={Object.entries(byType)
            .map(([t, n]) => `${t}: ${n}`)
            .join(' · ') || '—'}
        />
        <StatCard
          label="Posted journal entries"
          value={postedJournals}
          sub={`Dr ${formatNaira(totalDebit)} / Cr ${formatNaira(totalCredit)}`}
          tone={totalDebit === totalCredit ? 'success' : 'error'}
        />
        <StatCard
          label="Expenses"
          value={expenses.length}
          sub={`${pendingExpenses} pending · ${paidExpenses} paid`}
          tone={pendingExpenses > 0 ? 'warning' : 'info'}
        />
        <StatCard
          label="Bank transactions"
          value={bankTxns.length}
          sub={`${unreconciled} unreconciled`}
          tone={unreconciled > 0 ? 'warning' : 'info'}
        />
        <StatCard
          label="Reconciliation batches"
          value={batches.length}
          sub={`${batches.filter((b) => b.status === 'open').length} open`}
        />
        <StatCard
          label="Balance check"
          value={totalDebit === totalCredit ? 'Balanced' : 'Out of balance'}
          sub={totalDebit === totalCredit ? 'Debits equal credits' : 'Review postings'}
          tone={totalDebit === totalCredit ? 'success' : 'error'}
        />
      </section>

      {/* Recent journal entries */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6">
        <h2 className="text-lg font-bold text-navy-900 mb-4">Recent journal entries</h2>
        {journals.length === 0 ? (
          <EmptyState title="No journal entries yet" description="Posted entries appear here once accounting activity begins." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="p-3">Reference</th>
                  <th className="p-3">Date</th>
                  <th className="p-3">Description</th>
                  <th className="p-3 text-right">Debit</th>
                  <th className="p-3 text-right">Credit</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {journals
                  .slice()
                  .sort((a, b) => String(b.transactionDate).localeCompare(String(a.transactionDate)))
                  .slice(0, 8)
                  .map((j) => (
                    <tr key={j.id} className="border-b border-slate-100">
                      <td className="p-3 font-mono text-xs text-ink">{j.reference}</td>
                      <td className="p-3 text-xs text-ink">{formatDate(j.transactionDate)}</td>
                      <td className="p-3 text-xs text-muted truncate max-w-xs">{j.description}</td>
                      <td className="p-3 text-right font-mono text-xs text-ink">
                        {formatNairaFromKobo(j.totalDebitKobo)}
                      </td>
                      <td className="p-3 text-right font-mono text-xs text-ink">
                        {formatNairaFromKobo(j.totalCreditKobo)}
                      </td>
                      <td className="p-3">
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${statusTone(j.status)}`}>
                          {j.status}
                        </span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
        {journals.length > 8 && (
          <p className="mt-2 text-xs text-muted text-right">
            Showing 8 of {journals.length} entries — open the Journal Entries page for the full list.
          </p>
        )}
      </section>
    </div>
  )
}

function StatCard({
  label,
  value,
  sub,
  tone = 'info',
}: {
  label: string
  value: number | string
  sub: string
  tone?: StatusCount['tone']
}) {
  const TONES: Record<string, string> = {
    info: 'border-blue-200 bg-blue-50 text-blue-900',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    error: 'border-red-200 bg-red-50 text-red-900',
    warning: 'border-amber-200 bg-amber-50 text-amber-900',
  }
  return (
    <div className={`rounded-lg border p-4 ${TONES[tone]}`}>
      <p className="text-xs font-medium text-muted uppercase tracking-wider">{label}</p>
      <p className="mt-1 font-mono font-bold text-ink">{value}</p>
      <p className="mt-1 text-xs text-muted">{sub}</p>
    </div>
  )
}

function statusTone(status: string) {
  switch (status) {
    case 'posted':
      return 'bg-emerald-100 text-emerald-800'
    case 'draft':
      return 'bg-slate-100 text-slate-600'
    case 'reversed':
      return 'bg-red-100 text-red-800'
    default:
      return 'bg-slate-100 text-slate-600'
  }
}
