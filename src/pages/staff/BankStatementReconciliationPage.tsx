// src/pages/staff/BankStatementReconciliationPage.tsx
// Staff bank-statement import and reconciliation. Create a reconciliation
// batch, add bank-statement and internal lines, match them, record and
// resolve exceptions, then close the batch. Differences are investigated,
// never auto-corrected.
import { useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import { Alert, EmptyState, Spinner } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatNairaFromKobo, formatDate } from '@/utils/format'
import {
  createReconBatch,
  addReconLine,
  matchReconLine,
  createReconException,
  resolveReconException,
  completeReconBatch,
  fetchReconBatches,
  fetchReconLines,
  fetchReconMatches,
  fetchReconExceptions,
  type ReconBatch,
  type ReconLine,
  type ReconMatch,
  type ReconException,
} from '@/services/accounting/accountingService'

const STATUS_COLOURS: Record<string, string> = {
  matched: 'bg-emerald-100 text-emerald-800',
  unmatched: 'bg-slate-100 text-slate-600',
  partially_matched: 'bg-orange-100 text-orange-800',
  duplicate: 'bg-amber-100 text-amber-800',
  discrepancy: 'bg-red-100 text-red-800',
  under_investigation: 'bg-purple-100 text-purple-800',
  resolved: 'bg-indigo-100 text-indigo-800',
  open: 'bg-amber-100 text-amber-800',
  closed: 'bg-emerald-100 text-emerald-800',
  investigating: 'bg-purple-100 text-purple-800',
}

export default function BankStatementReconciliationPage() {
  const { activeOrg, user } = useAuth()

  const [batches, setBatches] = useState<ReconBatch[]>([])
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [lines, setLines] = useState<ReconLine[]>([])
  const [matches, setMatches] = useState<ReconMatch[]>([])
  const [exceptions, setExceptions] = useState<ReconException[]>([])

  const [creatingBatch, setCreatingBatch] = useState(false)
  const [openBatchForm, setOpenBatchForm] = useState(false)
  const [batchForm, setBatchForm] = useState({
    statementDate: '',
    source: 'csv' as 'csv' | 'ofx' | 'api',
    openedBalanceKobo: 0,
  })

  const [addingLine, setAddingLine] = useState(false)
  const [openLineForm, setOpenLineForm] = useState(false)
  const [lineForm, setLineForm] = useState({
    lineType: 'bank_statement' as 'bank_statement' | 'internal_record',
    reference: '',
    transactionDate: '',
    amountKobo: 0,
    currency: 'NGN',
    description: '',
  })

  const [matching, setMatching] = useState(false)
  const [openMatch, setOpenMatch] = useState(false)
  const [matchForm, setMatchForm] = useState({
    bankLineId: '' as string,
    internalLineId: '' as string,
    matchType: 'exact' as 'exact' | 'partial',
    matchedAmountKobo: 0,
  })

  const [exceptionDialog, setExceptionDialog] = useState<{ open: boolean; lineId: string | null }>({
    open: false,
    lineId: null,
  })
  const [exceptionType, setExceptionType] = useState<'discrepancy' | 'duplicate' | 'unmatched'>('discrepancy')
  const [exceptionDesc, setExceptionDesc] = useState('')

  const [resolvingId, setResolvingId] = useState<string | null>(null)
  const [resolution, setResolution] = useState('')

  useEffect(() => {
    if (activeOrg) loadBatches()
  }, [activeOrg?.orgId])

  async function loadBatches() {
    setLoading(true)
    setError(null)
    try {
      setBatches(await fetchReconBatches(activeOrg!.orgId))
    } catch (err: any) {
      setError(err.message || 'Failed to load reconciliation batches.')
    } finally {
      setLoading(false)
    }
  }

  async function loadBatch(batchId: string) {
    setLoading(true)
    setError(null)
    try {
      const [ls, ms, es] = await Promise.all([
        fetchReconLines(batchId),
        fetchReconMatches(batchId),
        fetchReconExceptions(batchId),
      ])
      setLines(ls)
      setMatches(ms)
      setExceptions(es)
      setSelectedBatchId(batchId)
    } catch (err: any) {
      setError(err.message || 'Failed to load batch details.')
    } finally {
      setLoading(false)
    }
  }

  async function handleCreateBatch(e: React.FormEvent) {
    e.preventDefault()
    if (!activeOrg || !user) return
    setCreatingBatch(true)
    setError(null)
    try {
      const { batchId } = await createReconBatch({
        orgId: activeOrg.orgId,
        statementDate: batchForm.statementDate,
        source: batchForm.source,
        openedBalanceKobo: batchForm.openedBalanceKobo,
      })
      setBatchForm({ statementDate: '', source: 'csv', openedBalanceKobo: 0 })
      setOpenBatchForm(false)
      await loadBatches()
      loadBatch(batchId)
    } catch (err: any) {
      setError(err.message || 'Failed to create reconciliation batch.')
    } finally {
      setCreatingBatch(false)
    }
  }

  async function handleAddLine(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedBatchId) return
    setAddingLine(true)
    setError(null)
    try {
      await addReconLine({
        batchId: selectedBatchId,
        lineType: lineForm.lineType,
        reference: lineForm.reference,
        transactionDate: lineForm.transactionDate,
        amountKobo: lineForm.amountKobo,
        currency: lineForm.currency,
        description: lineForm.description || null,
      })
      setLineForm({
        lineType: 'bank_statement',
        reference: '',
        transactionDate: '',
        amountKobo: 0,
        currency: 'NGN',
        description: '',
      })
      setOpenLineForm(false)
      await loadBatch(selectedBatchId)
    } catch (err: any) {
      setError(err.message || 'Failed to add reconciliation line.')
    } finally {
      setAddingLine(false)
    }
  }

  async function handleImportCsv(e: React.ChangeEvent<HTMLInputElement>) {
    if (!selectedBatchId) {
      setError('Select a batch first.')
      return
    }
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    const rows = text.split('\n').filter((r) => r.trim())
    if (rows.length === 0) return
    // Heuristic: skip a header row if the first cell is not a date/reference.
    const start = /^\d{4}-\d{2}-\d{2}/.test(rows[0]) ? 0 : 1
    setError(null)
    try {
      for (let i = start; i < rows.length; i++) {
        const cols = rows[i].split(',').map((c) => c.trim())
        if (cols.length < 2) continue
        const [date, reference, amountRaw, description] = cols
        const amountKobo = Math.round((Number(amountRaw) || 0) * 100)
        await addReconLine({
          batchId: selectedBatchId,
          lineType: 'bank_statement',
          reference: reference || `LINE-${i}`,
          transactionDate: date,
          amountKobo,
          currency: 'NGN',
          description: description || null,
        })
      }
      e.target.value = ''
      await loadBatch(selectedBatchId)
    } catch (err: any) {
      setError(err.message || 'Failed to import CSV.')
    }
  }

  async function handleMatch() {
    if (!selectedBatchId) return
    setMatching(true)
    setError(null)
    try {
      await matchReconLine({
        batchId: selectedBatchId,
        bankLineId: matchForm.bankLineId,
        internalLineId: matchForm.internalLineId,
        matchType: matchForm.matchType,
        matchedAmountKobo: matchForm.matchedAmountKobo,
      })
      setMatchForm({ bankLineId: '', internalLineId: '', matchType: 'exact', matchedAmountKobo: 0 })
      setOpenMatch(false)
      await loadBatch(selectedBatchId)
    } catch (err: any) {
      setError(err.message || 'Failed to match lines.')
    } finally {
      setMatching(false)
    }
  }

  async function handleCreateException(lineId: string | null) {
    setError(null)
    try {
      await createReconException({
        batchId: selectedBatchId!,
        lineId,
        exceptionType,
        description: exceptionDesc,
      })
      setExceptionType('discrepancy')
      setExceptionDesc('')
      setExceptionDialog({ open: false, lineId: null })
      await loadBatch(selectedBatchId!)
    } catch (err: any) {
      setError(err.message || 'Failed to create exception.')
    }
  }

  async function handleResolveException(exceptionId: string) {
    if (!user) return
    if (!resolution.trim()) {
      setError('A resolution is required.')
      return
    }
    setResolvingId(exceptionId)
    setError(null)
    try {
      await resolveReconException({
        exceptionId,
        resolution: resolution.trim(),
        resolvedBy: user.id,
      })
      setResolvingId(null)
      setResolution('')
      await loadBatch(selectedBatchId!)
    } catch (err: any) {
      setResolvingId(null)
      setError(err.message || 'Failed to resolve exception.')
    }
  }

  async function handleCompleteBatch() {
    if (!window.confirm('Close this batch? All lines must be matched and all exceptions resolved first.'))
      return
    if (!selectedBatchId || !user) return
    setError(null)
    try {
      await completeReconBatch({ batchId: selectedBatchId, completedBy: user.id })
      await loadBatches()
      await loadBatch(selectedBatchId)
    } catch (err: any) {
      setError(err.message || 'Failed to complete batch.')
    }
  }

  const batch = batches.find((b) => b.id === selectedBatchId)
  const bankLines = lines.filter((l) => l.lineType === 'bank_statement')
  const internalLines = lines.filter((l) => l.lineType === 'internal_record')
  const unmatchedBank = bankLines.filter((l) => l.status === 'unmatched')
  const unmatchedInternal = internalLines.filter((l) => l.status === 'unmatched')

  if (loading) return <Spinner label="Loading reconciliation…" />

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Bank Statement Reconciliation</h1>
          <p className="mt-1 text-sm text-muted">
            Import bank statements, match them to internal records, investigate
            discrepancies and close the batch. Differences are never auto-corrected.
          </p>
        </div>
        <Button variant="primary" onClick={() => setOpenBatchForm(true)} disabled={creatingBatch}>
          New batch
        </Button>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {!activeOrg && <Alert tone="info">No organisation selected.</Alert>}

      {/* Batches */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6">
        <h2 className="text-lg font-bold text-navy-900 mb-4">Reconciliation batches</h2>
        {openBatchForm && (
          <form onSubmit={handleCreateBatch} className="mb-6 space-y-4 grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Statement date</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                type="date"
                value={batchForm.statementDate}
                onChange={(e) => setBatchForm({ ...batchForm, statementDate: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Source</label>
              <select
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={batchForm.source}
                onChange={(e) => setBatchForm({ ...batchForm, source: e.target.value as any })}
              >
                <option value="csv">CSV</option>
                <option value="ofx">OFX</option>
                <option value="api">API</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Opened balance (kobo)</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-right focus:outline-none focus:border-brand-600"
                type="number"
                value={batchForm.openedBalanceKobo}
                onChange={(e) => setBatchForm({ ...batchForm, openedBalanceKobo: Number(e.target.value) || 0 })}
              />
            </div>
            <div className="flex items-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpenBatchForm(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={creatingBatch} disabled={creatingBatch}>
                Create batch
              </Button>
            </div>
          </form>
        )}
        {batches.length === 0 && !openBatchForm ? (
          <p className="text-sm text-muted">No batches yet. Click "New batch" to start.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="p-3">Reference</th>
                  <th className="p-3">Date</th>
                  <th className="p-3">Source</th>
                  <th className="p-3 text-right">Opened</th>
                  <th className="p-3 text-right">Difference</th>
                  <th className="p-3 text-right">Status</th>
                  <th className="p-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} className="border-b border-slate-100">
                    <td className="p-3 font-mono text-xs text-ink">{b.reference}</td>
                    <td className="p-3 text-xs text-ink">{formatDate(b.statementDate)}</td>
                    <td className="p-3 text-xs text-muted">{b.source}</td>
                    <td className="p-3 text-right font-mono text-xs text-ink">{formatNairaFromKobo(b.openedBalanceKobo)}</td>
                    <td className="p-3 text-right font-mono text-xs text-ink">{formatNairaFromKobo(b.differenceKobo)}</td>
                    <td className="p-3">
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_COLOURS[b.status] ?? 'bg-slate-100 text-slate-600'}`}>
                        {b.status}
                      </span>
                    </td>
                    <td className="p-3">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => loadBatch(b.id)}
                        disabled={b.status === 'closed'}
                      >
                        {selectedBatchId === b.id ? 'Viewing' : 'View'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Batch detail */}
      {batch && selectedBatchId && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-navy-900">Batch {batch.reference}</h2>
              <p className="text-sm text-muted">
                {formatDate(batch.statementDate)} · {batch.source} · {formatNairaFromKobo(batch.openedBalanceKobo)} opened
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setOpenLineForm(true)}
                disabled={batch.status === 'closed'}
              >
                Add line
              </Button>
              <input
                type="file"
                accept=".csv"
                className="hidden"
                onChange={handleImportCsv}
              />
              <Button
                type="button"
                variant="ghost"
                onClick={() => (document.getElementById('csv-input') as HTMLInputElement).click()}
                disabled={batch.status === 'closed'}
              >
                Import CSV
              </Button>
              {batch.status !== 'closed' && (
                <Button
                  type="button"
                  variant="danger"
                  onClick={handleCompleteBatch}
                  disabled={unmatchedBank.length > 0 || exceptions.some((e) => e.status === 'open')}
                >
                  Complete batch
                </Button>
              )}
            </div>
          </div>

          {batch.status === 'closed' && (
            <Alert tone="success">Batch closed — all lines matched and all exceptions resolved.</Alert>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Lines */}
            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-navy-900">Lines</h3>
              <div className="flex gap-2 mb-2">
                <Button type="button" variant="ghost" onClick={() => setOpenLineForm(true)}>
                  Add line
                </Button>
              </div>
              {lines.length === 0 ? (
                <p className="text-xs text-muted">No lines yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                        <th className="p-3">Type</th>
                        <th className="p-3">Reference</th>
                        <th className="p-3">Date</th>
                        <th className="p-3 text-right">Amount</th>
                        <th className="p-3 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((l) => (
                        <tr key={l.id} className="border-b border-slate-100">
                          <td className="p-3 text-xs text-muted">{l.lineType === 'bank_statement' ? 'Bank' : 'Internal'}</td>
                          <td className="p-3 font-mono text-xs text-ink">{l.reference}</td>
                          <td className="p-3 text-xs text-ink">{formatDate(l.transactionDate)}</td>
                          <td className="p-3 text-right font-mono text-xs text-ink">{formatNairaFromKobo(l.amountKobo)}</td>
                          <td className="p-3">
                            <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_COLOURS[l.status] ?? 'bg-slate-100 text-slate-600'}`}>
                              {l.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Match / exceptions */}
            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-navy-900">Match lines</h3>
              <p className="text-xs text-muted mb-3">
                Link a bank-statement line to an internal record. Partial matches leave a residual to investigate.
              </p>
              {unmatchedBank.length === 0 || unmatchedInternal.length === 0 ? (
                <p className="text-xs text-muted">No unmatched lines to pair.</p>
              ) : (
                <>
                  {openMatch && (
                    <form onSubmit={(e) => { e.preventDefault(); handleMatch() }} className="space-y-3 mb-4">
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Bank line</label>
                        <select
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                          value={matchForm.bankLineId}
                          onChange={(e) => setMatchForm({ ...matchForm, bankLineId: e.target.value })}
                        >
                          <option value="">Select bank line</option>
                          {unmatchedBank.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.reference} · {formatDate(l.transactionDate)} · {formatNairaFromKobo(l.amountKobo)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">Internal line</label>
                        <select
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                          value={matchForm.internalLineId}
                          onChange={(e) => setMatchForm({ ...matchForm, internalLineId: e.target.value })}
                        >
                          <option value="">Select internal line</option>
                          {unmatchedInternal.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.reference} · {formatDate(l.transactionDate)} · {formatNairaFromKobo(l.amountKobo)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">Match type</label>
                          <select
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                            value={matchForm.matchType}
                            onChange={(e) => setMatchForm({ ...matchForm, matchType: e.target.value as any })}
                          >
                            <option value="exact">Exact</option>
                            <option value="partial">Partial</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-600 mb-1">Amount (kobo)</label>
                          <input
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-right focus:outline-none focus:border-brand-600"
                            type="number"
                            value={matchForm.matchedAmountKobo}
                            onChange={(e) => setMatchForm({ ...matchForm, matchedAmountKobo: Number(e.target.value) || 0 })}
                          />
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={() => setOpenMatch(false)}>
                          Cancel
                        </Button>
                        <Button
                          type="submit"
                          variant="primary"
                          loading={matching}
                          disabled={matching || !matchForm.bankLineId || !matchForm.internalLineId || !matchForm.matchedAmountKobo}
                        >
                          Match
                        </Button>
                      </div>
                    </form>
                  )}
                  {!openMatch && (
                    <Button type="button" variant="ghost" onClick={() => setOpenMatch(true)}>
                      Match a bank line to an internal line
                    </Button>
                  )}
                </>
              )}

              <h3 className="text-sm font-semibold text-navy-900 mt-6">Exceptions</h3>
              <p className="text-xs text-muted mb-3">
                Record discrepancies, duplicates or unmatched items for investigation.
              </p>
              {exceptions.length === 0 ? (
                <p className="text-xs text-muted">No exceptions.</p>
              ) : (
                <div className="space-y-2">
                  {exceptions.map((ex) => (
                    <div key={ex.id} className="border border-slate-200 rounded-lg p-3">
                      <div className="flex justify-between items-start mb-1">
                        <span className="text-xs font-medium text-ink">{ex.exceptionType}</span>
                        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLOURS[ex.status] ?? 'bg-slate-100 text-slate-600'}`}>
                          {ex.status}
                        </span>
                      </div>
                      <p className="text-xs text-muted mb-2">{ex.description}</p>
                      {ex.status === 'open' && (
                        <>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setExceptionDialog({ open: true, lineId: ex.lineId ?? null })}
                          >
                            Investigate
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              setResolvingId(ex.id)
                              setResolution('')
                            }}
                          >
                            Resolve
                          </Button>
                        </>
                      )}
                      {ex.resolution && (
                        <p className="text-xs text-ink mt-1"><strong>Resolution:</strong> {ex.resolution}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Add line form */}
      {openLineForm && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
          <h2 className="text-lg font-bold text-navy-900">Add reconciliation line</h2>
          <form onSubmit={handleAddLine} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
              <select
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={lineForm.lineType}
                onChange={(e) => setLineForm({ ...lineForm, lineType: e.target.value as any })}
              >
                <option value="bank_statement">Bank statement</option>
                <option value="internal_record">Internal record</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Reference</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={lineForm.reference}
                onChange={(e) => setLineForm({ ...lineForm, reference: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Date</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                type="date"
                value={lineForm.transactionDate}
                onChange={(e) => setLineForm({ ...lineForm, transactionDate: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Amount (kobo)</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-right focus:outline-none focus:border-brand-600"
                type="number"
                value={lineForm.amountKobo}
                onChange={(e) => setLineForm({ ...lineForm, amountKobo: Number(e.target.value) || 0 })}
              />
            </div>
            <div className="flex items-end gap-2">
              <input id="csv-input" type="file" accept=".csv" className="hidden" onChange={handleImportCsv} />
              <Button type="button" variant="ghost" onClick={() => (document.getElementById('csv-input') as HTMLInputElement).click()}>
                Import CSV
              </Button>
              <Button type="button" variant="ghost" onClick={() => setOpenLineForm(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={addingLine} disabled={addingLine}>
                Add line
              </Button>
            </div>
          </form>
        </section>
      )}

      {/* Create exception dialog */}
      {exceptionDialog.open && (
        <section className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setExceptionDialog({ open: false, lineId: null })} />
          <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md border border-slate-200">
            <h2 className="text-lg font-bold text-navy-900 mb-2">Record exception</h2>
            <p className="text-sm text-muted mb-4">Describe the discrepancy, duplicate or unmatched item.</p>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
              <select
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={exceptionType}
                onChange={(e) => setExceptionType(e.target.value as any)}
              >
                <option value="discrepancy">Discrepancy</option>
                <option value="duplicate">Duplicate</option>
                <option value="unmatched">Unmatched</option>
              </select>
            </div>
            <textarea
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600 mt-2"
              rows={3}
              value={exceptionDesc}
              onChange={(e) => setExceptionDesc(e.target.value)}
              placeholder="Description…"
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setExceptionDialog({ open: false, lineId: null })}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => handleCreateException(exceptionDialog.lineId)}
                disabled={!exceptionDesc.trim()}
              >
                Record exception
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* Resolve exception dialog */}
      {resolvingId && (
        <section className="fixed inset-0 z-50 flex items-center justify-center" role="dialog" aria-modal="true">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setResolvingId(null)} />
          <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md border border-slate-200">
            <h2 className="text-lg font-bold text-navy-900 mb-2">Resolve exception</h2>
            <p className="text-sm text-muted mb-4">Describe how the exception was resolved (authorised, traceable adjustment).</p>
            <textarea
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              rows={3}
              value={resolution}
              onChange={(e) => setResolution(e.target.value)}
              placeholder="Resolution…"
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setResolvingId(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => handleResolveException(resolvingId)}
                disabled={!resolution.trim()}
              >
                Confirm resolution
              </Button>
            </div>
          </div>
        </section>
      )}
    </div>
  )
}
