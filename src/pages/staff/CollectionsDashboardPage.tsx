// src/pages/staff/CollectionsDashboardPage.tsx
// Collections & EOD dashboard: DPD bucket view, multi-facet filters, officer
// assignment controls, recovery logging and Promise-to-Pay capture.
//
// All monetary amounts are integer kobo. Data is fetched server-side via RLS
// protected tables; writes go through validated Supabase RPCs.
import { useEffect, useState, useCallback } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useAuth } from '@/features/auth/useAuth'
import {
  createCollectionsAssignment,
  fetchCollectionsAssignments,
  fetchCollectionsLoanAccounts,
  fetchDpdBucketSummary,
  recordCollectionsLog,
  createPromiseToPay,
  fetchCollectionsLogs,
  type CollectionsAssignment,
  type CollectionsLog,
  type CollectionsLoanAccount,
  type DpdBucketSummary,
  type CreateCollectionsAssignmentParams,
  type RecordCollectionsLogParams,
  type CreatePromiseToPayParams,
} from '@/services/collections/collectionsService'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import {
  formatNaira,
  formatNairaFromKobo,
  formatOfficerName,
  formatDate,
} from '@/utils/format'
import SectionGuide from '@/components/SectionGuide'

const BUCKETS: { key: string; label: string; colour: string }[] = [
  { key: 'current', label: 'Current', colour: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  { key: '1-30', label: '1–30 days', colour: 'bg-blue-100 text-blue-800 border-blue-200' },
  { key: '31-60', label: '31–60 days', colour: 'bg-amber-100 text-amber-800 border-amber-200' },
  { key: '61-90', label: '61–90 days', colour: 'bg-orange-100 text-orange-800 border-orange-200' },
  { key: '90+', label: '90+ days', colour: 'bg-red-100 text-red-800 border-red-200' },
]

const OUTCOMES = [
  'contacted',
  'promise_to_pay',
  'partial_payment',
  'full_payment',
  'refused',
  'no_answer',
  'wrong_number',
  'follow_up_required',
  'escalated',
]

const CHANNELS = [
  { value: 'phone', label: 'Phone' },
  { value: 'sms', label: 'SMS' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'email', label: 'Email' },
  { value: 'visit', label: 'Visit' },
]

const PRIORITIES = ['low', 'medium', 'high'] as const

type ActiveModal = 'none' | 'assign' | 'recovery' | 'ptp'

export default function CollectionsDashboardPage() {
  const { activeOrg, user } = useAuth()
  const orgId = activeOrg?.orgId ?? null
  const navigate = useNavigate()

  const [assignments, setAssignments] = useState<CollectionsAssignment[]>([])
  const [collectionsLogs, setCollectionsLogs] = useState<CollectionsLog[]>([])
  const [loanAccounts, setLoanAccounts] = useState<CollectionsLoanAccount[]>([])
  const [bucketSummary, setBucketSummary] = useState<DpdBucketSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState<'assign' | 'recovery' | 'ptp' | null>(null)
  const [modalError, setModalError] = useState<string | null>(null)

  // Filters
  const [filterStatus, setFilterStatus] = useState('all')
  const [filterPriority, setFilterPriority] = useState('all')
  const [filterBucket, setFilterBucket] = useState('all')

  // Modals
  const [modal, setModal] = useState<ActiveModal>('none')
  const [selectedAssignment, setSelectedAssignment] = useState<CollectionsAssignment | null>(null)

  // Recovery log form
  const [recoveryChannel, setRecoveryChannel] = useState('phone')
  const [recoveryOutcome, setRecoveryOutcome] = useState('contacted')
  const [recoverySummary, setRecoverySummary] = useState('')
  const [recoveryNextAction, setRecoveryNextAction] = useState('')
  const [recoveryFollowUp, setRecoveryFollowUp] = useState('')

  // PTP form
  const [ptpAmount, setPtpAmount] = useState('')
  const [ptpDate, setPtpDate] = useState('')

  const load = useCallback(async () => {
    if (!orgId || !user) return
    setLoading(true)
    setError(null)
    try {
      const [as, bs, la] = await Promise.all([
        fetchCollectionsAssignments(orgId),
        fetchDpdBucketSummary(orgId),
        fetchCollectionsLoanAccounts(orgId),
      ])
      setAssignments(as)
      setBucketSummary(bs)
      setLoanAccounts(la)

      // Fetch recovery logs for all assignments so staff can view recovery entries.
      if (as.length > 0) {
        try {
          const logResults = await Promise.all(as.map((a) => fetchCollectionsLogs(a.id)))
          setCollectionsLogs(logResults.flat())
        } catch (logErr) {
          console.error('Failed to fetch collections logs (non-blocking):', logErr)
        }
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load collections data.')
    } finally {
      setLoading(false)
    }
  }, [orgId, user])

  useEffect(() => {
    load()
  }, [load])

  // Close any open modal on Escape key
  useEffect(() => {
    function handleKeydown(e: KeyboardEvent) {
      if (e.key === 'Escape' && modal !== 'none') {
        setModal('none')
        setModalError(null)
      }
    }
    window.addEventListener('keydown', handleKeydown)
    return () => window.removeEventListener('keydown', handleKeydown)
  }, [modal])

  // Resolve a loan account's display details (real loan ref, borrower name,
  // Naira outstanding balance) for an assignment's application id.
  const loanByApplicationId = new Map<string, CollectionsLoanAccount>()
  for (const a of loanAccounts) {
    if (a.applicationId != null) {
      loanByApplicationId.set(a.applicationId, a)
    }
  }

  function assignmentDisplay(a: CollectionsAssignment) {
    const loan = a.loanApplicationId ? loanByApplicationId.get(a.loanApplicationId) : undefined
    return {
      loanRef: loan?.loanRef ?? a.loanApplicationId ?? '—',
      borrowerName: loan?.borrowerName ?? '—',
      outstandingKobo: loan?.outstandingKobo ?? 0,
      officerName: formatOfficerName(a.assignedTo, user),
    }
  }

  const filtered = assignments.filter((a) => {
    const display = assignmentDisplay(a)
    // Filter out orphan/unlinked assignments (showing "—" for loan ref).
    if (display.loanRef === '—') return false
    if (filterStatus !== 'all' && a.status !== filterStatus) return false
    if (filterPriority !== 'all' && a.priority !== filterPriority) return false
    if (filterBucket !== 'all' && a.dpdBucket !== filterBucket) return false
    return true
  })

  const totalLoans = bucketSummary.reduce((s, b) => s + b.loanCount, 0)
  const totalOutstandingKobo = filtered.reduce(
    (s, a) => s + assignmentDisplay(a).outstandingKobo,
    0,
  )

  function openAssign() {
    setSelectedAssignment(null)
    setModal('assign')
  }

  function openRecovery(a: CollectionsAssignment) {
    setSelectedAssignment(a)
    setModal('recovery')
  }

  function openPtp(a: CollectionsAssignment) {
    setSelectedAssignment(a)
    setModal('ptp')
  }

  async function handleAssign(e: React.FormEvent) {
    e.preventDefault()
    if (!orgId || !user) return
    const form = e.currentTarget as HTMLFormElement
    const loanApplicationId = (form.elements.namedItem('loanApplicationId') as HTMLSelectElement).value
    const priority = (form.elements.namedItem('priority') as HTMLSelectElement).value
    const dueDate = (form.elements.namedItem('dueDate') as HTMLInputElement).value
    const dpdBucket = (form.elements.namedItem('dpdBucket') as HTMLSelectElement).value

    const params: CreateCollectionsAssignmentParams = {
      orgId,
      loanApplicationId: loanApplicationId || null,
      assignedTo: user.id,
      assignedBy: user.id,
      priority: priority as any,
      dueDate: dueDate || null,
      dpdBucket: dpdBucket || null,
    }
    try {
      setSubmitting('assign')
      setModalError(null)
      await createCollectionsAssignment(params)
      setModal('none')
      setSubmitting(null)
      await load()
    } catch (err: any) {
      setSubmitting(null)
      setModalError(err.message || 'Failed to create assignment.')
    }
  }

  async function handleRecoveryLog(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedAssignment) return
    const params: RecordCollectionsLogParams = {
      assignmentId: selectedAssignment.id,
      contactChannel: recoveryChannel as any,
      outcome: recoveryOutcome,
      summary: recoverySummary || null,
      nextActionDate: recoveryNextAction || null,
      followUpDate: recoveryFollowUp || null,
    }
    try {
      setSubmitting('recovery')
      setModalError(null)
      await recordCollectionsLog(params)
      setModal('none')
      setSubmitting(null)
      setRecoveryChannel('phone')
      setRecoveryOutcome('contacted')
      setRecoverySummary('')
      setRecoveryNextAction('')
      setRecoveryFollowUp('')
      await load()
    } catch (err: any) {
      setSubmitting(null)
      setModalError(err.message || 'Failed to record recovery log.')
    }
  }

  async function handleCreatePtp(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedAssignment) return
    const params: CreatePromiseToPayParams = {
      orgId: orgId!,
      loanApplicationId: selectedAssignment.loanApplicationId,
      customerId: null,
      promisedAmountKobo: Number(ptpAmount) || 0,
      promisedDate: ptpDate,
    }
    try {
      setSubmitting('ptp')
      setModalError(null)
      await createPromiseToPay(params)
      setModal('none')
      setSubmitting(null)
      setPtpAmount('')
      setPtpDate('')
      await load()
    } catch (err: any) {
      setSubmitting(null)
      setModalError(err.message || 'Failed to create promise-to-pay.')
    }
  }

  if (loading)
    return (
      <div className="flex items-center justify-center py-20 text-muted">Loading collections…</div>
    )

  if (!orgId)
    return (
      <div className="py-20 text-center text-muted">
        No organisation selected. Switch organisations to view collections.
      </div>
    )

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Collections & EOD</h1>
          <p className="mt-1 text-sm text-muted">
            DPD buckets, recovery activity and Promise-to-Pay tracking. Amounts in
            Naira (stored as integer kobo).
          </p>
        </div>
        <div className="flex items-end gap-2">
          <Link
            to="/staff/collections/eod"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-navy-900 focus:outline-none focus:border-brand-600"
          >
            Open EOD Processing →
          </Link>
        </div>
      </div>

      <SectionGuide
        sections={[
          {
            title: 'Collections & EOD — Recoveries Workspace',
            description:
              'DPD buckets, recovery activity and Promise-to-Pay tracking for delinquent loans.',
            items: [
              'Bucket cards show how many assigned accounts fall into Current, 1–30, 31–60, 61–90 or 90+ days overdue.',
              'Each assignment shows the real loan ref, borrower name, outstanding balance in Naira, DPD bucket, officer and due date.',
              'Assign officer: pick an active loan account (dropdown) — the linked application becomes the assignment reference; the current user is the officer.',
              'Record recovery logs (channel, outcome, next/follow-up dates) and create Promise-to-Pay commitments per assignment.',
              'Open EOD Processing → runs end-of-day aggregation and produces daily portfolio snapshots.',
            ],
          },
        ]}
      />

      {error && <Alert tone="error">{error}</Alert>}

      {/* DPD bucket stat cards */}
      <section className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {BUCKETS.map((b) => {
          const entry = bucketSummary.find((x) => x.bucket === b.key)
          const count = entry?.loanCount ?? 0
          return (
            <div key={b.key} className={`rounded-xl border p-4 shadow-sm ${b.colour}`}>
              <p className="text-xs font-semibold uppercase tracking-wider">{b.label}</p>
              <p className="mt-1 text-2xl font-bold text-navy-900">{count}</p>
              <p className="text-xs text-muted">accounts</p>
            </div>
          )
        })}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider">Total assigned</p>
          <p className="mt-1 text-2xl font-bold text-navy-900">{totalLoans}</p>
          <p className="text-xs text-muted">active assignments</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider">Total outstanding</p>
          <p className="mt-1 text-2xl font-bold text-navy-900">{formatNairaFromKobo(totalOutstandingKobo)}</p>
          <p className="text-xs text-muted">across assigned loans</p>
        </div>
      </section>

      {/* Filters + actions */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap gap-3">
            <label className="text-xs font-medium text-slate-600">Status</label>
            <select
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
            >
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="completed">Completed</option>
              <option value="closed">Closed</option>
            </select>
            <label className="text-xs font-medium text-slate-600">Priority</label>
            <select
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={filterPriority}
              onChange={(e) => setFilterPriority(e.target.value)}
            >
              <option value="all">All</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <label className="text-xs font-medium text-slate-600">DPD bucket</label>
            <select
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={filterBucket}
              onChange={(e) => setFilterBucket(e.target.value)}
            >
              <option value="all">All</option>
              {BUCKETS.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end gap-2">
            <Button variant="primary" onClick={openAssign}>
              Assign officer
            </Button>
          </div>
        </div>
      </section>

      {/* Assignments table */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="p-3">Reference</th>
                <th className="p-3">Borrower</th>
                <th className="p-3">Outstanding</th>
                <th className="p-3">DPD bucket</th>
                <th className="p-3">Officer</th>
                <th className="p-3">Due date</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-4 text-center text-muted">
                    No collections assignments found.
                  </td>
                </tr>
              ) : (
                filtered.map((a) => {
                  const { loanRef, borrowerName, outstandingKobo, officerName } = assignmentDisplay(a)
                  const bucket = BUCKETS.find((b) => b.key === a.dpdBucket)
                  return (
                    <tr key={a.id} className="border-b border-slate-100">
                      <td className="p-3 font-mono text-xs text-navy-900">
                        {loanRef}
                      </td>
                      <td className="p-3 text-xs text-ink">{borrowerName}</td>
                      <td className="p-3 text-xs font-mono text-ink">
                        {formatNairaFromKobo(outstandingKobo)}
                      </td>
                      <td className="p-3 text-xs text-ink">
                        {bucket ? (
                          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium border ${bucket.colour}`}>
                            {bucket.label}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="p-3 text-xs text-ink">{officerName}</td>
                      <td className="p-3 text-xs font-mono text-ink">
                        {formatDate(a.dueDate)}
                      </td>
                      <td className="p-3 text-xs text-ink">
                        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                          a.status === 'active'
                            ? 'bg-blue-100 text-blue-800'
                            : a.status === 'completed'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-100 text-slate-600'
                        }`}>
                          {a.status}
                        </span>
                      </td>
                      <td className="p-3 text-right text-xs">
                        <Button
                          variant="secondary"
                          onClick={() => openRecovery(a)}
                        >
                          Log recovery
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => openPtp(a)}
                        >
                          Promise-to-pay
                        </Button>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recovery logs for all assignments */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="p-3">Reference</th>
                <th className="p-3">Channel</th>
                <th className="p-3">Outcome</th>
                <th className="p-3">Follow-up date</th>
                <th className="p-3">Next action date</th>
                <th className="p-3">Notes</th>
                <th className="p-3 text-right">Contacted</th>
              </tr>
            </thead>
            <tbody>
              {collectionsLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-4 text-center text-muted">
                    No recovery logs found.
                  </td>
                </tr>
              ) : (
                collectionsLogs
                  .filter((log) => assignments.some((a) => a.id === log.assignmentId))
                  .sort(
                    (a, b) =>
                      new Date(b.contactDate ?? 0).getTime() -
                      new Date(a.contactDate ?? 0).getTime()
                  )
                  .map((log) => {
                    const assignment = assignments.find((a) => a.id === log.assignmentId)
                    const loanRef = assignment ? assignmentDisplay(assignment).loanRef : '—'
                    return (
                      <tr key={log.id} className="border-b border-slate-100">
                        <td className="p-3 font-mono text-xs text-navy-900">{loanRef}</td>
                        <td className="p-3 text-xs text-ink">{log.contactChannel}</td>
                        <td className="p-3 text-xs text-ink">
                          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                            log.outcome === 'full_payment'
                              ? 'bg-emerald-100 text-emerald-800'
                              : log.outcome === 'promise_to_pay'
                                ? 'bg-blue-100 text-blue-800'
                                : log.outcome === 'partial_payment'
                                  ? 'bg-orange-100 text-orange-800'
                                  : log.outcome === 'follow_up_required'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-slate-100 text-slate-600'
                          }`}>
                            {log.outcome.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="p-3 text-xs font-mono text-ink">
                          {log.followUpDate ? formatDate(log.followUpDate) : '—'}
                        </td>
                        <td className="p-3 text-xs font-mono text-ink">
                          {log.nextActionDate ? formatDate(log.nextActionDate) : '—'}
                        </td>
                        <td className="p-3 text-xs text-ink">{log.summary ?? '—'}</td>
                        <td className="p-3 text-xs font-mono text-ink">
                          {formatDate(log.contactDate)}
                        </td>
                      </tr>
                    )
                  })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Assign officer modal */}
      {modal === 'assign' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className={`fixed inset-0 bg-black/40 z-40 ${submitting === 'assign' ? 'pointer-events-none' : ''}`}
            onClick={() => setModal('none')}
          />
          <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4 z-50">
            {modalError && (
              <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs">
                {modalError}
              </div>
            )}
            <h2 className="text-lg font-bold text-navy-900 mb-4">Assign collections officer</h2>
            <p className="text-xs text-muted mb-4">
              Pick an active loan account to assign. The current user ({user?.user_metadata?.full_name || user?.email || 'you'}) is set as the officer.
            </p>
            <form onSubmit={handleAssign} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Active loan account
                </label>
                <select
                  name="loanApplicationId"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                >
                  <option value="">Select a loan account</option>
                  {loanAccounts.map((la) => (
                    <option key={la.id} value={la.applicationId ?? ''}>
                      {la.loanRef} · {la.borrowerName || 'Borrower'} • Outstanding {formatNairaFromKobo(la.outstandingKobo)}
                    </option>
                  ))}
                </select>
                <p className="text-[10px] text-muted mt-1">
                  The application linked to the selected loan account is used as the
                  assignment reference.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Priority</label>
                  <select
                    name="priority"
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">DPD bucket</label>
                  <select
                    name="dpdBucket"
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  >
                    <option value="">Not set</option>
                    {BUCKETS.map((b) => (
                      <option key={b.key} value={b.key}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Due date</label>
                <input
                  name="dueDate"
                  type="date"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                />
              </div>
              <div className="flex justify-end gap-2 pt-4">
                <Button variant="secondary" onClick={() => setModal('none')}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" disabled={submitting === 'assign'}>
                  {submitting === 'assign' ? 'Assigning…' : 'Assign'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Recovery log modal */}
      {modal === 'recovery' && selectedAssignment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className={`fixed inset-0 bg-black/40 z-40 ${submitting === 'recovery' ? 'pointer-events-none' : ''}`}
            onClick={() => setModal('none')}
          />
          <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4 z-50">
            {modalError && (
              <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs">
                {modalError}
              </div>
            )}
            <h2 className="text-lg font-bold text-navy-900 mb-4">Record recovery log</h2>
            <p className="text-xs text-muted mb-4">
              Reference: {selectedAssignment.loanApplicationId ?? '—'} ·{' '}
              <span className="font-mono text-xs text-navy-900">{selectedAssignment.id}</span>
            </p>
            <form onSubmit={handleRecoveryLog} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Channel</label>
                  <select
                    value={recoveryChannel}
                    onChange={(e) => setRecoveryChannel(e.target.value as any)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  >
                    {CHANNELS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Outcome</label>
                  <select
                    value={recoveryOutcome}
                    onChange={(e) => setRecoveryOutcome(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  >
                    {OUTCOMES.map((o) => (
                      <option key={o} value={o}>
                        {o.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Summary / notes</label>
                <textarea
                  value={recoverySummary}
                  onChange={(e) => setRecoverySummary(e.target.value)}
                  rows={2}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  placeholder="What happened in this contact?"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Next action date</label>
                  <input
                    name="nextActionDate"
                    type="datetime-local"
                    value={recoveryNextAction}
                    onChange={(e) => setRecoveryNextAction(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Follow-up date</label>
                  <input
                    name="followUpDate"
                    type="datetime-local"
                    value={recoveryFollowUp}
                    onChange={(e) => setRecoveryFollowUp(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-4">
                <Button variant="secondary" onClick={() => setModal('none')}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" disabled={submitting === 'recovery'}>
                  {submitting === 'recovery' ? 'Recording…' : 'Record log'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Promise-to-Pay modal */}
      {modal === 'ptp' && selectedAssignment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className={`fixed inset-0 bg-black/40 z-40 ${submitting === 'ptp' ? 'pointer-events-none' : ''}`}
            onClick={() => setModal('none')}
          />
          <div className="bg-white rounded-xl shadow-xl p-6 w-full max-w-md mx-4 z-50">
            {modalError && (
              <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs">
                {modalError}
              </div>
            )}
            <h2 className="text-lg font-bold text-navy-900 mb-4">Create Promise-to-Pay</h2>
            <p className="text-xs text-muted mb-4">
              Reference: {selectedAssignment.loanApplicationId ?? '—'}
            </p>
            <form onSubmit={handleCreatePtp} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Promised amount (NGN)
                </label>
                <input
                  value={ptpAmount}
                  onChange={(e) => setPtpAmount(e.target.value)}
                  type="number"
                  min="0"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                  placeholder="0"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Promised date
                </label>
                <input
                  value={ptpDate}
                  onChange={(e) => setPtpDate(e.target.value)}
                  type="date"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                />
              </div>
              <p className="text-xs text-muted">
                Amounts are stored as integer kobo server-side. Status starts as
                pending and moves to fulfilled / partially_fulfilled / broken on
                payment comparison.
              </p>
              <div className="flex justify-end gap-2 pt-4">
                <Button variant="secondary" onClick={() => setModal('none')}>
                  Cancel
                </Button>
                <Button variant="primary" type="submit" disabled={submitting === 'ptp'}>
                  {submitting === 'ptp' ? 'Creating…' : 'Create PTP'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
