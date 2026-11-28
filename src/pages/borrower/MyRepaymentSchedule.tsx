// src/pages/borrower/MyRepaymentSchedule.tsx
// Phase 7 — Borrower: view own repayment schedule.
//
// RLS (0008_rbac_and_hardening.sql) guarantees the borrower can only read
// schedules for loans where customer_id = auth.uid().

import { useEffect, useState } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { DataTable, type Column } from '@/components/DataTable'
import { Spinner, Alert, EmptyState } from '@/components/feedback'
import { formatNaira, formatDate } from '@/utils/format'

export default function MyRepaymentSchedule() {
  const [searchParams] = useSearchParams()
  const loanFilter = searchParams.get('loan') || undefined
  const [schedules, setSchedules] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        setLoading(true)
        let query = supabase.from('repayment_schedule').select('*').order('instalment_no', { ascending: true })
        if (loanFilter) query = query.eq('loan_account_id', loanFilter)
        // RLS filters to this borrower's own loans only.
        const { data, error: err } = await query
        if (err) throw err
        if (!cancelled) setSchedules(data ?? [])
      } catch (err: any) {
        if (!cancelled) setError(err.message || 'Failed to load your repayment schedule.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [loanFilter])

  if (loading) return <Spinner label="Loading your repayment schedule…" />
  if (error) return <Alert tone="error">{error}</Alert>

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
      render: (r) => <span className="font-semibold text-navy-900">{formatNaira(r.amount_due ?? 0)}</span>,
    },
    {
      key: 'amount_paid',
      header: 'Amount Paid',
      render: (r) => <span className="text-muted">{formatNaira(r.amount_paid ?? 0)}</span>,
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

      <DataTable
        columns={columns}
        rows={schedules}
        rowKey={(r) => r.id}
        loading={loading}
        emptyTitle="No repayment schedule found"
        emptyDescription="No instalments are scheduled for your loans yet."
      />
    </div>
  )
}
