// src/pages/staff/RecordRepaymentPage.tsx
// Staff repayment recording page.
//
// Records a repayment against a loan account and applies the server-side
// waterfall allocation (1. Penalties → 2. Interest → 3. Principal).
// Online-provider payments are recorded as pending and require verified
// webhook / enquiry confirmation before transitioning to settled — they are
// never marked settled from a browser redirect.
import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/features/auth/useAuth'
import { recordRepayment, fetchLoanAccounts } from '@/services/repayment/repaymentService'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira } from '@/utils/format'

type Channel = 'online_provider' | 'bank_transfer' | 'manual_entry'

type LoanAccountSummary = {
  id: string
  reference: string
  principalAmountKobo: number
  amountOutstandingKobo: number
}

const CHANNELS: Array<{ value: Channel; label: string }> = [
  { value: 'manual_entry', label: 'Manual entry (staff)' },
  { value: 'bank_transfer', label: 'Bank transfer reconciliation' },
  { value: 'online_provider', label: 'Online provider (Paystack / Flutterwave / Monnify)' },
]

export default function RecordRepaymentPage() {
  const { activeOrg, user } = useAuth()
  const navigate = useNavigate()

  const [loanAccounts, setLoanAccounts] = useState<LoanAccountSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<{
    repaymentId: string
    status: string
    amountKobo: number
  } | null>(null)

  // Form state
  const [loanAccountId, setLoanAccountId] = useState('')
  const [amountKobo, setAmountKobo] = useState('')
  const [channel, setChannel] = useState<Channel>('manual_entry')
  const [providerReference, setProviderReference] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState('')
  const [reference, setReference] = useState('')

  useEffect(() => {
    if (activeOrg) loadLoanAccounts()
  }, [activeOrg?.orgId])

  async function loadLoanAccounts() {
    if (!activeOrg) return
    setLoading(true)
    setError(null)
    try {
      const rows = await fetchLoanAccounts(activeOrg.orgId)
      setLoanAccounts(rows.map((r) => ({
        id: r.id,
        reference: r.reference,
        principalAmountKobo: r.principalAmountKobo,
        amountOutstandingKobo: r.amountOutstandingKobo,
      })))
    } catch (err: any) {
      setError(err.message || 'Failed to load loan accounts.')
    } finally {
      setLoading(false)
    }
  }

  const selected = loanAccounts.find((a) => a.id === loanAccountId)

  async function handleRecord(event: React.FormEvent) {
    event.preventDefault()
    if (!activeOrg || !user) {
      setError('No active session or organisation.')
      return
    }
    if (!loanAccountId) {
      setError('Select a loan account.')
      return
    }
    const amount = Number(amountKobo)
    if (!amountKobo || amount <= 0) {
      setError('Amount must be positive.')
      return
    }
    if (!idempotencyKey) {
      setError('Idempotency key is required.')
      return
    }

    setRecording(true)
    setError(null)
    setConfirmed(null)
    try {
      const result = await recordRepayment({
        loanAccountId,
        amountKobo: amount,
        channel,
        providerReference: providerReference || null,
        idempotencyKey,
        reference: reference || null,
      })
      setConfirmed({
        repaymentId: result.repaymentId,
        status: result.status,
        amountKobo: amount,
      })
      // Reset form.
      setAmountKobo('')
      setProviderReference('')
      setIdempotencyKey('')
      setReference('')
    } catch (err: any) {
      setError(err.message || 'Failed to record repayment.')
    } finally {
      setRecording(false)
    }
  }

  const onlinePending = channel === 'online_provider'

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Record Repayment</h1>
        <p className="mt-1 text-sm text-muted">
          Record a repayment against a loan account. Allocation follows the
          server-side waterfall: 1. Penalties → 2. Interest → 3. Principal.
          Amounts are stored in kobo.
        </p>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {confirmed && (
        <Alert tone="success">
          Repayment <strong>{confirmed.repaymentId}</strong> recorded for{' '}
          {formatNaira(confirmed.amountKobo)} — status <strong>{confirmed.status}</strong>.
        </Alert>
      )}

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-5">
        <h2 className="text-lg font-bold text-navy-900">Record repayment</h2>

        {loading ? (
          <div className="flex items-center justify-center py-8 text-muted">Loading loan accounts…</div>
        ) : loanAccounts.length === 0 ? (
          <p className="text-sm text-muted">No loan accounts found for this organisation.</p>
        ) : (
          <form onSubmit={handleRecord} className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Loan account</label>
              <select
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={loanAccountId}
                onChange={(e) => setLoanAccountId(e.target.value)}
              >
                <option value="">Choose a loan account</option>
                {loanAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.reference} · outstanding {formatNaira(a.amountOutstandingKobo)}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-xs font-medium text-slate-600 mb-1">Amount (kobo)</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
                type="number"
                value={amountKobo}
                onChange={(e) => setAmountKobo(e.target.value)}
                placeholder="500000"
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-xs font-medium text-slate-600 mb-1">Channel</label>
              <select
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={channel}
                onChange={(e) => setChannel(e.target.value as Channel)}
              >
                {CHANNELS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-4 sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Provider reference</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
                value={providerReference}
                onChange={(e) => setProviderReference(e.target.value)}
                placeholder="e.g. PSTK-12345678"
              />
            </div>
            <div className="col-span-4 sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Internal reference</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="e.g. REPAY-2026-0001"
              />
            </div>
            <div className="col-span-4 sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Idempotency key</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                placeholder="e.g. repay-2026-0001"
              />
            </div>
            <div className="col-span-4">
              <Button variant="primary" loading={recording} disabled={recording || !loanAccountId}>
                Record repayment
              </Button>
              {onlinePending && (
                <p className="mt-2 text-xs text-muted">
                  Online-provider payments are recorded as pending and require
                  verified webhook / enquiry confirmation before settlement.
                </p>
              )}
            </div>
          </form>
        )}
      </section>

      {selected && !confirmed && !error && (
        <div className="bg-slate-50 p-3 rounded-lg text-sm">
          <p className="text-xs text-muted">Selected account</p>
          <p className="font-mono font-bold text-ink">{selected.reference}</p>
          <p className="text-xs text-muted">
            Outstanding {formatNaira(selected.amountOutstandingKobo)}
          </p>
        </div>
      )}
    </div>
  )
}
