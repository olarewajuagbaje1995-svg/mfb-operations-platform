// src/pages/borrower/MyRepaymentSchedule.tsx
// Phase 9 / Module 3 — Borrower: view own repayment schedule with live
// countdown clock to next_due_date.
//
// RLS (0008_rbac_and_hardening.sql) guarantees the borrower can only read
// schedules for loans where customer_id = auth.uid().

import { useEffect, useState } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { DataTable, type Column } from '@/components/DataTable'
import { Spinner, Alert, EmptyState } from '@/components/feedback'
import { formatNaira, formatNairaFromKobo, formatDate } from '@/utils/format'
import { useAuth } from '@/features/auth/useAuth'
import { backfillRepaymentSchedules } from '@/services/repayment/repaymentService'

function nextUnpaidInstalment(schedules: any[]) {
  const unpaid = schedules.filter(
    (s) => s.status !== 'paid' && s.status !== 'closed'
  )
  if (unpaid.length === 0) return null
  return unpaid.reduce((earliest, current) =>
    new Date(current.due_date) < new Date(earliest.due_date) ? current : earliest
  )
}

// The live repayment_schedule stores amounts in Naira (`amount_due`,
// `amount_paid`), NOT kobo. Do NOT divide by 100.
function amountDueNaira(r: any) {
  return Number(r.amount_due ?? 0)
}
function amountPaidNaira(r: any) {
  return Number(r.amount_paid ?? 0)
}

function countdownTo(dueDate: string) {
  const target = new Date(dueDate).getTime()
  return () => {
    const now = Date.now()
    const diff = target - now
    if (diff <= 0) return { days: 0, hours: 0, minutes: 0, seconds: 0, expired: true }
    const seconds = Math.floor((diff / 1000) % 60)
    const minutes = Math.floor((diff / 1000 / 60) % 60)
    const hours = Math.floor((diff / (1000 * 60 * 60)) % 24)
    const days = Math.floor(diff / (1000 * 60 * 60 * 24))
    return { days, hours, minutes, seconds, expired: false }
  }
}

export default function MyRepaymentSchedule() {
  const { activeOrg } = useAuth()
  const orgId = activeOrg?.orgId ?? null
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const loanFilter = searchParams.get('loan') || undefined
  const [schedules, setSchedules] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [countdown, setCountdown] = useState<{ days: number; hours: number; minutes: number; seconds: number; expired: boolean } | null>(null)
  const [nextDue, setNextDue] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | null = null

    async function load() {
      try {
        setLoading(true)
        setError(null)

        // Backfill repayment schedules for active loan accounts that lack them,
        // so the borrower sees TOTAL DUE / TOTAL PAID / OUTSTANDING.
        if (orgId) {
          try {
            await backfillRepaymentSchedules(orgId)
          } catch (backfillErr) {
            console.error('Repayment schedule backfill failed (non-blocking):', backfillErr)
          }
        }

        let query = supabase.from('repayment_schedule').select('*').order('instalment_no', { ascending: true })
        if (loanFilter) query = query.eq('loan_account_id', loanFilter)
        // RLS filters to this borrower's own loans only.
        const { data, error: err } = await query
        if (err) throw err
        if (!cancelled) setSchedules(data ?? [])

        const next = nextUnpaidInstalment(data ?? [])
        if (!cancelled) {
          setNextDue(next?.due_date ?? null)
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message || 'Failed to load your repayment schedule.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()

    // Live countdown clock: recompute every second while a next due date exists.
    if (nextDue) {
      const tick = countdownTo(nextDue)
      setCountdown(tick())
      timer = setInterval(() => {
        const c = tick()
        setCountdown(c)
        if (c.expired) {
          clearInterval(timer!)
          timer = null
        }
      }, 1000)
    }

    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
  }, [loanFilter, nextDue, orgId])

  if (loading) return <Spinner label="Loading your repayment schedule…" />
  if (error) return <Alert tone="error">{error}</Alert>

  const next = nextUnpaidInstalment(schedules)
  const amountDue = (r: any) => Number(r.amount_due ?? 0)
  const amountPaid = (r: any) => Number(r.amount_paid ?? 0)
  const totalDue = schedules.reduce((sum, s) => sum + amountDue(s), 0)
  const totalPaid = schedules.reduce((sum, s) => sum + amountPaid(s), 0)
  const outstanding = Math.max(0, totalDue - totalPaid)

  // Current / Next Due Amount: remaining unpaid on the earliest non-paid instalment.
  const nextDueAmount = next ? Math.max(0, amountDue(next) - amountPaid(next)) : 0

  const columns: Column<any>[] = [
    {
      key: 'instalment_no',
      header: 'Instalment',
      render: (r) => <span className="font-mono text-xs font-bold text-navy-900">#{r.instalment_no}</span>,
    },
    {
      key: 'due_date',
      header: 'Due Date',
      render: (r) => <span className="text-muted">{formatDate(r.due_date)}</span>,
    },
    {
      key: 'amount_due',
      header: 'Amount Due',
      render: (r) => <span className="font-semibold text-navy-900">{formatNaira(amountDueNaira(r))}</span>,
    },
    {
      key: 'amount_paid',
      header: 'Amount Paid',
      render: (r) => <span className="text-muted">{formatNaira(amountPaidNaira(r))}</span>,
    },
    {
      key: 'principal_due',
      header: 'Principal Due',
      render: (r) => <span className="text-muted text-right">{formatNaira(Number(r.principal_due ?? 0))}</span>,
    },
    {
      key: 'interest_due',
      header: 'Interest Due',
      render: (r) => <span className="text-muted text-right">{formatNaira(Number(r.interest_due ?? 0))}</span>,
    },
    {
      key: 'fee_due',
      header: 'Fee Due',
      render: (r) => <span className="text-muted text-right">{formatNaira(Number(r.fee_due ?? 0))}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => {
        const colour = r.status === 'paid' ? 'text-emerald-700' : r.status === 'overdue' ? 'text-red-700' : 'text-muted'
        return <span className={`text-xs font-medium ${colour}`}>{r.status}</span>
      },
    },
  ]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Repayment Schedule</h1>
        <p className="mt-1 text-sm text-muted">
          Your upcoming and past instalments. Schedules are filtered to your loans only.
        </p>
      </div>

      {/* =========================================
          Live Countdown Clock to Next Due Date (Module 3)
      ========================================= */}
      {nextDue && (
        <div className="rounded-2xl border border-[#0B2F5B]/20 bg-[#072452]/40 p-5 sm:p-7">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div>
              <p className="text-xs font-extrabold uppercase tracking-wider text-[#0B2F5B]/70">
                Next Instalment Due
              </p>
              <p className="text-sm font-semibold text-navy-900">{formatDate(nextDue)}</p>
            </div>
            <div className="flex items-baseline gap-1 text-sm sm:text-lg font-mono font-bold text-navy-900">
              <span>{String(countdown?.days ?? 0).padStart(2, '0')}</span>
              <span className="text-[#475467]">d</span>
              <span>{String(countdown?.hours ?? 0).padStart(2, '0')}</span>
              <span className="text-[#475467]">h</span>
              <span>{String(countdown?.minutes ?? 0).padStart(2, '0')}</span>
              <span className="text-[#475467]">m</span>
              <span>{String(countdown?.seconds ?? 0).padStart(2, '0')}</span>
              <span className="text-[#475467]">s</span>
            </div>
          </div>
          {countdown?.expired && (
            <p className="text-xs font-semibold text-red-700">
              The next instalment is now due. Please make a payment.
            </p>
          )}
        </div>
      )}
      {next && (
        <div className="rounded-xl border border-[#DCE5F1] bg-[#072452]/20 p-4">
          <p className="text-xs font-extrabold uppercase tracking-wider text-[#667085]">Next Scheduled Instalment</p>
          <p className="mt-1 text-sm font-medium text-navy-900">
            #{next.instalment_no} · {formatDate(next.due_date)} · {formatNaira(nextDueAmount)}
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 text-center">
        <div className="rounded-xl border border-[#DCE5F1] bg-white p-4">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Total Due</p>
          <p className="mt-0.5 font-mono font-bold text-navy-900">{formatNaira(totalDue)}</p>
        </div>
        <div className="rounded-xl border border-[#DCE5F1] bg-white p-4">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Total Paid</p>
          <p className="mt-0.5 font-mono font-bold text-[#166534]">{formatNaira(totalPaid)}</p>
        </div>
        <div className="rounded-xl border border-[#DCE5F1] bg-white p-4">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Outstanding</p>
          <p className="mt-0.5 font-mono font-bold text-red-700">{formatNaira(outstanding)}</p>
        </div>
        <div className="rounded-xl border border-[#DCE5F1] bg-white p-4">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#667085]">Current / Next Due</p>
          <p className="mt-0.5 font-mono font-bold text-navy-900">{formatNaira(nextDueAmount)}</p>
        </div>
      </div>

      <DataTable
        columns={columns}
        rows={schedules}
        rowKey={(r) => r.id}
        loading={loading}
        emptyTitle="No repayment schedule found"
        emptyDescription="No instalments are scheduled for your loans yet."
        onRowClick={(r) => navigate(`/borrower/payment-history?loan=${r.loan_account_id}`)}
      />
    </div>
  )
}







