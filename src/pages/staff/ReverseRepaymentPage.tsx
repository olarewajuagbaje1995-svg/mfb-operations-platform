// src/pages/staff/ReverseRepaymentPage.tsx
// Staff repayment reversal page.
//
// Reverses a settled repayment. The original payment and allocation history is
// preserved (a reversal entry is recorded) and instalment / loan-account
// balances are restored server-side by reverse_repayment.
import { useState, useEffect } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import { reverseRepayment, fetchLoanAccounts, fetchRepaymentsByLoanAccount, type RepaymentRecord } from '@/services/repayment/repaymentService'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatNairaFromKobo, formatDate } from '@/utils/format'

type LoanAccountSummary = {
  id: string
  reference: string
  amountOutstandingKobo: number
}

export default function ReverseRepaymentPage() {
  const { activeOrg, user } = useAuth()

  const [loanAccounts, setLoanAccounts] = useState<LoanAccountSummary[]>([])
  const [selectedLoanAccountId, setSelectedLoanAccountId] = useState<string | null>(null)
  const [repayments, setRepayments] = useState<RepaymentRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [reversing, setReversing] = useState<string | null>(null) // repayment id being reversed
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<{ repaymentId: string; amountKobo: number } | null>(null)

  // Reversal confirmation dialog state
  const [reversalCandidate, setReversalCandidate] = useState<RepaymentRecord | null>(null)
  const [reversalReason, setReversalReason] = useState('')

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
      // Only settled repayments can be reversed.
      setRepayments(rows.filter((r) => r.status === 'settled'))
    } catch (err: any) {
      setError(err.message || 'Failed to load repayments.')
    } finally {
      setLoading(false)
    }
  }

  const selected = loanAccounts.find((a) => a.id === selectedLoanAccountId)

  async function handleSelect(reference: string) {
    const account = loanAccounts.find((a) => a.reference === reference)
    if (!account) return
    setSelectedLoanAccountId(account.id)
    setError(null)
    await loadRepayments(account.id)
  }

  function openReversalDialog(repayment: RepaymentRecord) {
    setReversalCandidate(repayment)
    setReversalReason('')
  }

  function closeReversalDialog() {
    setReversalCandidate(null)
    setReversalReason('')
  }

  async function handleReverse() {
    if (!reversalCandidate || !user || !reversalReason.trim()) {
      setError('A reason is required to reverse a repayment.')
      return
    }
    setReversing(reversalCandidate.id)
    setError(null)
    try {
      await reverseRepayment({
        repaymentId: reversalCandidate.id,
        reason: reversalReason.trim(),
        reversedBy: user.id,
      })
      setConfirmed({ repaymentId: reversalCandidate.id, amountKobo: reversalCandidate.amountKobo })
      closeReversalDialog()
      if (selectedLoanAccountId) await loadRepayments(selectedLoanAccountId)
    } catch (err: any) {
      setError(err.message || 'Failed to reverse repayment.')
    } finally {
      setReversing(null)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Reverse Repayment</h1>
        <p className="mt-1 text-sm text-muted">
          Reverse a settled repayment. The original payment and allocation
          history is preserved and balances are restored server-side. A reason
          is required and recorded in the audit trail.
        </p>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {confirmed && (
        <Alert tone="success">
          Repayment <strong>{confirmed.repaymentId}</strong> ({formatNaira(confirmed.amountKobo)}) reversed.
        </Alert>
      )}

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
                    {a.reference} · outstanding {formatNaira(a.amountOutstandingKobo)}
                  </option>
                ))}
              </select>
            </div>

            {selected && repayments.length === 0 && (
              <p className="text-sm text-muted">
                No settled repayments available to reverse for this account.
              </p>
            )}

            {selected && repayments.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                      <th className="p-3">Reference</th>
                      <th className="p-3 text-right">Amount</th>
                      <th className="p-3">Channel</th>
                      <th className="p-3">Date</th>
                      <th className="p-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {repayments.map((r) => (
                      <tr key={r.id} className="border-b border-slate-100">
                        <td className="p-3 font-mono text-xs text-navy-900">{r.reference}</td>
                        <td className="p-3 text-right font-mono text-xs text-ink">
                          {formatNaira(r.amountKobo)}
                        </td>
                        <td className="p-3 text-xs text-muted">{r.channel ?? '—'}</td>
                        <td className="p-3 text-xs text-ink">{formatDate(r.createdAt)}</td>
                        <td className="p-3 text-right">
                          <Button
                            variant="danger"
                            onClick={() => openReversalDialog(r)}
                            disabled={reversing === r.id}
                          >
                            {reversing === r.id ? 'Reversing…' : 'Reverse'}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {/* Reversal confirmation dialog */}
      {reversalCandidate && (
        <section className="fixed inset-0 z-50 flex items-center justify-center">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={closeReversalDialog} />
          <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md">
            <h2 className="text-lg font-bold text-navy-900 mb-2">Confirm reversal</h2>
            <p className="text-sm text-muted mb-4">
              Reverse repayment <strong>{reversalCandidate.reference}</strong> ({formatNaira(reversalCandidate.amountKobo)})?
            </p>
            <div className="space-y-3 mb-5">
              <label className="block text-xs font-medium text-slate-600">Reason (required)</label>
              <textarea
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={reversalReason}
                onChange={(e) => setReversalReason(e.target.value)}
                rows={3}
                placeholder="e.g. Duplicate payment — customer paid twice"
              />
            </div>
            <div className="flex gap-3 justify-end">
              <Button variant="ghost" onClick={closeReversalDialog}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={reversing === reversalCandidate.id}
                disabled={reversing === reversalCandidate.id || !reversalReason.trim()}
                onClick={handleReverse}
              >
                Confirm reversal
              </Button>
            </div>
          </div>
        </section>
      )}
    </div>
  )
}
