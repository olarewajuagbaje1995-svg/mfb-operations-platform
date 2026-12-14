// src/pages/staff/CollectionsEODPage.tsx
// End-of-day (EOD) processing page: run EOD, view processing logs, daily
// portfolio snapshots and exception reporting.
//
// All monetary amounts are integer kobo. EOD runs server-side via the
// idempotent run_eod_processing RPC (idempotency per org_id + processing_date).
import { useEffect, useState, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '@/features/auth/useAuth'
import {
  runEodProcessing,
  fetchEodProcessingLogs,
  fetchEodExceptions,
  fetchDailyPortfolioSnapshots,
  type RunEodProcessingParams,
} from '@/services/collections/collectionsService'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatNairaFromKobo, formatDate } from '@/utils/format'
import SectionGuide from '@/components/SectionGuide'

const SEVERITY_COLOURS: Record<string, string> = {
  low: 'bg-slate-100 text-slate-600',
  medium: 'bg-amber-100 text-amber-800',
  high: 'bg-orange-100 text-orange-800',
  critical: 'bg-red-100 text-red-800',
}

export default function CollectionsEODPage() {
  const { activeOrg, user } = useAuth()
  const orgId = activeOrg?.orgId ?? null

  const [processingLogs, setProcessingLogs] = useState<any[]>([])
  const [exceptions, setExceptions] = useState<any[]>([])
  const [snapshots, setSnapshots] = useState<any[]>([])
  const [selectedDate, setSelectedDate] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const today = new Date().toISOString().slice(0, 10)

  const load = useCallback(async () => {
    if (!orgId) return
    setLoading(true)
    setError(null)
    try {
      const [logs, exs, snaps] = await Promise.all([
        fetchEodProcessingLogs(orgId),
        fetchEodExceptions(orgId, selectedDate || undefined),
        fetchDailyPortfolioSnapshots(orgId),
      ])
      setProcessingLogs(logs)
      setExceptions(exs)
      setSnapshots(snaps)
    } catch (err: any) {
      setError(err.message || 'Failed to load EOD data.')
    } finally {
      setLoading(false)
    }
  }, [orgId, selectedDate])

  useEffect(() => {
    if (!selectedDate) setSelectedDate(today)
    load()
  }, [load, selectedDate, today])

  async function handleRunEod() {
    if (!orgId || !user || !selectedDate) return
    setRunning(true)
    setError(null)
    const idempotencyKey = `eod-${orgId}-${selectedDate}`
    try {
      const params: RunEodProcessingParams = {
        orgId,
        processingDate: selectedDate,
        idempotencyKey,
      }
      await runEodProcessing(params)
      await load()
    } catch (err: any) {
      setError(err.message || 'EOD processing failed.')
    } finally {
      setRunning(false)
    }
  }

  const latest = processingLogs[0]
  const latestSnapshot = snapshots[0]

  if (loading)
    return (
      <div className="flex items-center justify-center py-20 text-muted">Loading EOD data…</div>
    )

  if (!orgId)
    return (
      <div className="py-20 text-center text-muted">
        No organisation selected. Switch organisations to view EOD processing.
      </div>
    )

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">End-of-Day Processing</h1>
          <p className="mt-1 text-sm text-muted">
            Run EOD processing, view processing logs and review exceptions. Runs are
            idempotent per organisation and processing date — re-running is safe.
          </p>
        </div>
        <div className="flex items-end gap-2">
          <Link
            to="/staff/collections"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-navy-900 focus:outline-none focus:border-brand-600"
          >
            ← Back to Collections
          </Link>
        </div>
      </div>

      <SectionGuide
        sections={[
          {
            title: 'End-of-Day Processing — Portfolio Snapshots',
            description:
              'Run idempotent end-of-day aggregation, review processing logs and track portfolio-at-risk exceptions.',
            items: [
              'Select a processing date and run EOD aggregation. The idempotency key (org + date) makes re-running safe — a completed run is returned unchanged.',
              'Latest run card shows the processing date, status and records processed for the most recent EOD run.',
              'Total loans / Outstanding principal / PAR 90+ roll up the latest daily portfolio snapshot for the organisation.',
              'Exceptions table lists open/resolved exceptions (type, severity, amount, status, created date) for the selected date.',
              'Daily portfolio snapshots table shows snapshot date, total loans, outstanding principal and PAR 30/60/90 buckets, with created timestamps.',
              'Processing log history shows each run: date, status, records processed, started/completed times and any error message.',
              '← Back to Collections returns to the assignments and recovery dashboard.',
            ],
          },
        ]}
      />

      {error && <Alert tone="error">{error}</Alert>}

      {/* EOD run control */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-navy-900">Run EOD processing</h2>
            <p className="text-sm text-muted">
              Select a processing date and run end-of-day aggregation. An idempotency
              key is derived from organisation + date.
            </p>
          </div>
          <div className="flex items-end gap-3">
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-slate-600">Processing date</label>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              />
            </div>
            <Button
              variant="primary"
              loading={running}
              disabled={running}
              onClick={handleRunEod}
            >
              {running ? 'Running…' : 'Run EOD'}
            </Button>
          </div>
        </div>

        <p className="text-xs text-muted">
          Idempotency key: <span className="font-mono text-xs text-navy-900">
            {`eod-${orgId ?? '-'}-${selectedDate}`}
          </span>{' '}
          — re-running the same date returns the existing completed log.
        </p>
      </section>

      {/* Latest snapshot + latest log status */}
      <section className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider">Latest run</p>
          <p className="mt-1 font-mono font-bold text-xs text-ink">
            {latest?.processingDate ?? '—'}
          </p>
          <p className="text-xs text-muted">
            {latest?.status ?? '—'} · {latest?.recordsProcessed ?? 0} records
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider">Total loans</p>
          <p className="mt-1 text-2xl font-bold text-navy-900">
            {latestSnapshot?.totalLoans ?? 0}
          </p>
          <p className="text-xs text-muted">loan accounts</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider">Outstanding principal</p>
          <p className="mt-1 text-2xl font-bold text-navy-900">
            {formatNairaFromKobo(latestSnapshot?.outstandingPrincipalKobo ?? 0)}
          </p>
          <p className="text-xs text-muted">as at latest snapshot</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider">PAR 90+</p>
          <p className="mt-1 text-2xl font-bold text-navy-900">
            {formatNairaFromKobo(latestSnapshot?.par90Kobo ?? 0)}
          </p>
          <p className="text-xs text-muted">portfolio at risk</p>
        </div>
      </section>

      {/* EOD exceptions */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 p-3 flex justify-between items-center">
          <h2 className="text-lg font-bold text-navy-900">Exceptions for {selectedDate}</h2>
          <span className="text-xs font-semibold text-slate-500">
            {exceptions.length} open / total
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="p-3">Type</th>
                <th className="p-3">Severity</th>
                <th className="p-3">Description</th>
                <th className="p-3 text-right">Amount</th>
                <th className="p-3">Status</th>
                <th className="p-3">Created</th>
              </tr>
            </thead>
            <tbody>
              {exceptions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-4 text-center text-muted">
                    No exceptions for this date.
                  </td>
                </tr>
              ) : (
                exceptions.map((e) => (
                  <tr key={e.id} className="border-b border-slate-100">
                    <td className="p-3 text-xs font-mono text-navy-900">
                      {e.exceptionType}
                    </td>
                    <td className="p-3 text-xs">
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${SEVERITY_COLOURS[e.severity] ?? 'bg-slate-100 text-slate-600'}`}>
                        {e.severity}
                      </span>
                    </td>
                    <td className="p-3 text-xs text-ink">{e.description}</td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {formatNairaFromKobo(e.amountKobo)}
                    </td>
                    <td className="p-3 text-xs text-ink">
                      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                        e.status === 'open'
                          ? 'bg-red-100 text-red-800'
                          : e.status === 'resolved'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-100 text-slate-600'
                      }`}>
                        {e.status}
                      </span>
                    </td>
                    <td className="p-3 text-xs font-mono text-ink">
                      {formatDate(e.createdAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Daily portfolio snapshots */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 p-3">
          <h2 className="text-lg font-bold text-navy-900">Daily portfolio snapshots</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="p-3">Snapshot date</th>
                <th className="p-3 text-right">Total loans</th>
                <th className="p-3 text-right">Outstanding principal</th>
                <th className="p-3 text-right">PAR 30</th>
                <th className="p-3 text-right">PAR 60</th>
                <th className="p-3 text-right">PAR 90</th>
                <th className="p-3">Created</th>
              </tr>
            </thead>
            <tbody>
              {snapshots.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-4 text-center text-muted">
                    No snapshots yet. Run EOD processing to generate one.
                  </td>
                </tr>
              ) : (
                snapshots.map((s) => (
                  <tr key={s.id} className="border-b border-slate-100">
                    <td className="p-3 font-mono text-xs text-navy-900">
                      {formatDate(s.snapshotDate)}
                    </td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {s.totalLoans}
                    </td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {formatNairaFromKobo(s.outstandingPrincipalKobo)}
                    </td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {formatNairaFromKobo(s.par30Kobo)}
                    </td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {formatNairaFromKobo(s.par60Kobo)}
                    </td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {formatNairaFromKobo(s.par90Kobo)}
                    </td>
                    <td className="p-3 text-xs font-mono text-ink">
                      {formatDate(s.createdAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* EOD processing log history */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 p-3">
          <h2 className="text-lg font-bold text-navy-900">Processing log history</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="p-3">Processing date</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Records processed</th>
                <th className="p-3">Started</th>
                <th className="p-3">Completed</th>
                <th className="p-3 text-right">Error</th>
              </tr>
            </thead>
            <tbody>
              {processingLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-4 text-center text-muted">
                    No processing logs yet.
                  </td>
                </tr>
              ) : (
                processingLogs.map((l) => (
                  <tr key={l.id} className="border-b border-slate-100">
                    <td className="p-3 font-mono text-xs text-navy-900">
                      {formatDate(l.processingDate)}
                    </td>
                    <td className="p-3 text-xs text-ink">
                      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                        l.status === 'completed'
                          ? 'bg-emerald-100 text-emerald-800'
                          : l.status === 'failed'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-blue-100 text-blue-800'
                      }`}>
                        {l.status}
                      </span>
                    </td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {l.recordsProcessed}
                    </td>
                    <td className="p-3 text-xs font-mono text-ink">
                      {formatDate(l.startedAt)}
                    </td>
                    <td className="p-3 text-xs font-mono text-ink">
                      {formatDate(l.completedAt)}
                    </td>
                    <td className="p-3 text-right text-xs text-muted">
                      {l.errorMessage ?? '—'}
                    </td>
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
