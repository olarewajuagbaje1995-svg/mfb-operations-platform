// src/pages/staff/JournalEntriesPage.tsx
// Staff journal entries — read the immutable posted journal and post new
// balanced double-entry entries. Posted entries cannot be edited; corrections
// use an authorised reversal (reverse_journal_entry).
import { useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import { Alert, EmptyState, Spinner } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatNairaFromKobo, formatDate } from '@/utils/format'
import {
  postJournalEntry,
  reverseJournalEntry,
  fetchJournalEntries,
  fetchLedgerEntries,
  type JournalEntry,
  type JournalLine,
  type LedgerEntry,
} from '@/services/accounting/accountingService'

const STATUS_COLOURS: Record<string, string> = {
  posted: 'bg-emerald-100 text-emerald-800',
  draft: 'bg-slate-100 text-slate-600',
  reversed: 'bg-red-100 text-red-800',
}

export default function JournalEntriesPage() {
  const { activeOrg, user } = useAuth()

  const [entries, setEntries] = useState<JournalEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [posting, setPosting] = useState(false)
  const [openPost, setOpenPost] = useState(false)
  const [lines, setLines] = useState<JournalLine[]>([
    { accountCode: '', debitKobo: 0, creditKobo: 0, description: '' },
    { accountCode: '', debitKobo: 0, creditKobo: 0, description: '' },
  ])
  const [postRef, setPostRef] = useState('')
  const [postDate, setPostDate] = useState('')
  const [postDesc, setPostDesc] = useState('')
  const [postSource, setPostSource] = useState<'adjustment' | null>(null)

  const [reversingId, setReversingId] = useState<string | null>(null)
  const [reversalReason, setReversalReason] = useState('')

  useEffect(() => {
    if (activeOrg) load()
  }, [activeOrg?.orgId])

  async function load() {
    setLoading(true)
    setError(null)
    try {
      setEntries(await fetchJournalEntries(activeOrg!.orgId))
    } catch (err: any) {
      setError(err.message || 'Failed to load journal entries.')
    } finally {
      setLoading(false)
    }
  }

  const totalDebit = lines.reduce((s, l) => s + l.debitKobo, 0)
  const totalCredit = lines.reduce((s, l) => s + l.creditKobo, 0)
  const balanced = totalDebit > 0 && totalDebit === totalCredit

  function addLine() {
    setLines([...lines, { accountCode: '', debitKobo: 0, creditKobo: 0, description: '' }])
  }
  function removeLine(index: number) {
    setLines(lines.filter((_, i) => i !== index))
  }

  async function handlePost(e: React.FormEvent) {
    e.preventDefault()
    if (!activeOrg || !user) return
    if (!postRef.trim() || !postDate || !postDesc.trim()) {
      setError('Reference, date and description are required.')
      return
    }
    if (!balanced) {
      setError(`Journal must be balanced: total debit ${formatNaira(totalDebit)} ≠ total credit ${formatNaira(totalCredit)}.`)
      return
    }
    setPosting(true)
    setError(null)
    try {
      await postJournalEntry({
        orgId: activeOrg.orgId,
        reference: postRef.trim(),
        transactionDate: postDate,
        description: postDesc.trim(),
        sourceType: postSource,
        sourceReference: null,
        idempotencyKey: null,
        lines: lines.filter((l) => l.accountCode.trim()),
      })
      setEntries((prev) => [...prev])
      setOpenPost(false)
      setLines([
        { accountCode: '', debitKobo: 0, creditKobo: 0, description: '' },
        { accountCode: '', debitKobo: 0, creditKobo: 0, description: '' },
      ])
      setPostRef('')
      setPostDate('')
      setPostDesc('')
      setPostSource(null)
      await load()
    } catch (err: any) {
      setError(err.message || 'Failed to post journal entry.')
    } finally {
      setPosting(false)
    }
  }

  async function handleReverse(id: string, reference: string) {
    if (!window.confirm(`Reverse journal entry ${reference}? A mirror entry will be posted and the original marked reversed.`))
      return
    setReversingId(id)
    setReversalReason('')
    // reversal reason is collected below in the dialog; this opens it.
  }

  async function submitReversal(id: string) {
    if (!user) return
    if (!reversalReason.trim()) {
      setError('A reversal reason is required.')
      return
    }
    setError(null)
    try {
      await reverseJournalEntry({ journalEntryId: id, reason: reversalReason.trim(), reversedBy: user.id })
      setReversingId(null)
      setReversalReason('')
      await load()
    } catch (err: any) {
      setError(err.message || 'Failed to reverse journal entry.')
    }
  }

  if (loading) return <Spinner label="Loading journal entries…" />

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Journal Entries</h1>
          <p className="mt-1 text-sm text-muted">
            Double-entry journal. Posted entries are immutable — corrections use
            an authorised reversal. Amounts are in kobo.
          </p>
        </div>
        <Button variant="primary" onClick={() => setOpenPost(true)} disabled={posting}>
          Post journal entry
        </Button>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {!activeOrg && <Alert tone="info">No organisation selected.</Alert>}

      {/* Post journal entry form */}
      {openPost && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
          <h2 className="text-lg font-bold text-navy-900">Post journal entry</h2>
          <form onSubmit={handlePost} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Reference</label>
                <input
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  value={postRef}
                  onChange={(e) => setPostRef(e.target.value)}
                  placeholder="e.g. JE-2026-0001"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Date</label>
                <input
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  type="date"
                  value={postDate}
                  onChange={(e) => setPostDate(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Source type</label>
                <select
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  value={postSource ?? ''}
                  onChange={(e) => setPostSource((e.target.value || null) as any)}
                >
                  <option value="">None</option>
                  <option value="disbursement">Disbursement</option>
                  <option value="repayment">Repayment</option>
                  <option value="expense">Expense</option>
                  <option value="adjustment">Adjustment</option>
                  <option value="reversal">Reversal</option>
                  <option value="opening_balance">Opening balance</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Description</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={postDesc}
                onChange={(e) => setPostDesc(e.target.value)}
              />
            </div>

            <div className="border-t border-slate-200 pt-4">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-semibold text-navy-900">Journal lines (must balance)</h3>
                <Button type="button" variant="ghost" onClick={addLine}>
                  Add line
                </Button>
              </div>
              <div className="space-y-2">
                {lines.map((l, i) => (
                  <div key={i} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                    <div className="col-span-1 sm:col-span-4">
                      <input
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                        value={l.accountCode}
                        onChange={(e) => {
                          const next = [...lines]
                          next[i].accountCode = e.target.value
                          setLines(next)
                        }}
                        placeholder="Account code"
                      />
                    </div>
                    <div className="col-span-1 sm:col-span-3">
                      <input
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-right focus:outline-none focus:border-brand-600"
                        type="number"
                        value={l.debitKobo}
                        onChange={(e) => {
                          const next = [...lines]
                          next[i].debitKobo = Number(e.target.value) || 0
                          setLines(next)
                        }}
                        placeholder="Debit"
                      />
                    </div>
                    <div className="col-span-1 sm:col-span-3">
                      <input
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-right focus:outline-none focus:border-brand-600"
                        type="number"
                        value={l.creditKobo}
                        onChange={(e) => {
                          const next = [...lines]
                          next[i].creditKobo = Number(e.target.value) || 0
                          setLines(next)
                        }}
                        placeholder="Credit"
                      />
                    </div>
                    <div className="col-span-1 sm:col-span-2">
                      <input
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                        value={l.description ?? ''}
                        onChange={(e) => {
                          const next = [...lines]
                          next[i].description = e.target.value
                          setLines(next)
                        }}
                        placeholder="Description"
                      />
                    </div>
                    {lines.length > 1 && (
                      <div className="col-span-1 sm:col-span-1 flex items-end">
                        <Button type="button" variant="danger" onClick={() => removeLine(i)}>
                          Remove
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className={`flex justify-between text-sm font-medium mt-2 ${balanced ? 'text-emerald-800' : 'text-red-800'}`}>
                <span>Totals: {formatNaira(totalDebit)} debit · {formatNaira(totalCredit)} credit</span>
                <span>{balanced ? 'Balanced' : 'Out of balance'}</span>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-4">
              <Button type="button" variant="ghost" onClick={() => setOpenPost(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={posting} disabled={posting || !balanced}>
                Post entry
              </Button>
            </div>
          </form>
        </section>
      )}

      {/* List */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6">
        <h2 className="text-lg font-bold text-navy-900 mb-4">All journal entries</h2>
        {entries.length === 0 ? (
          <EmptyState title="No journal entries" description="Posted entries appear here once accounting activity begins." />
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
                  <th className="p-3 text-right">Status</th>
                  <th className="p-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {entries
                  .slice()
                  .sort((a, b) => String(b.transactionDate).localeCompare(String(a.transactionDate)))
                  .map((e) => (
                    <tr key={e.id} className="border-b border-slate-100">
                      <td className="p-3 font-mono text-xs text-ink">{e.reference}</td>
                      <td className="p-3 text-xs text-ink">{formatDate(e.transactionDate)}</td>
                      <td className="p-3 text-xs text-muted truncate max-w-xs">{e.description}</td>
                      <td className="p-3 text-right font-mono text-xs text-ink">{formatNairaFromKobo(e.totalDebitKobo)}</td>
                      <td className="p-3 text-right font-mono text-xs text-ink">{formatNairaFromKobo(e.totalCreditKobo)}</td>
                      <td className="p-3">
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_COLOURS[e.status] ?? 'bg-slate-100 text-slate-600'}`}>
                          {e.status}
                        </span>
                      </td>
                      <td className="p-3">
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={async () => {
                            const ledger = await fetchLedgerEntries(e.id)
                            window.alert(
                              `Ledger lines for ${e.reference}:\n${ledger
                                .map((l) => `${l.accountCode}: Dr ${formatNairaFromKobo(l.debitKobo)} / Cr ${formatNairaFromKobo(l.creditKobo)}`)
                                .join('\n') || '(none)'}`
                            )
                          }}
                        >
                          Lines
                        </Button>
                        {e.status === 'posted' && (
                          <Button
                            type="button"
                            variant="danger"
                            onClick={() => handleReverse(e.id, e.reference)}
                            disabled={reversingId === e.id}
                          >
                            Reverse
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Reversal reason dialog */}
      {reversingId && (
        <section className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setReversingId(null)} />
          <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md border border-slate-200">
            <h2 className="text-lg font-bold text-navy-900 mb-2">Reverse journal entry</h2>
            <p className="text-sm text-muted mb-4">A mirror entry will be posted and the original marked reversed. A reason is required.</p>
            <textarea
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              rows={3}
              value={reversalReason}
              onChange={(e) => setReversalReason(e.target.value)}
              placeholder="Reason for reversal…"
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setReversingId(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => submitReversal(reversingId)}
                disabled={!reversalReason.trim()}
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
