// src/pages/borrower/MyLoans.tsx
// Phase 7 — Borrower: view own loan accounts.
//
// RLS (0008_rbac_and_hardening.sql) guarantees the borrower can only read
// rows where customer_id = auth.uid(). No other borrower's data is ever
// returned, even if the query omits a customer_id filter.

import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { DataTable, type Column } from '@/components/DataTable'
import { Button } from '@/components/Button'
import { Spinner, Alert, EmptyState } from '@/components/feedback'
import { StatusBadge } from '@/components/StatusBadge'
import { formatNaira, formatDate } from '@/utils/format'
import type { ApplicationStatus } from '@/types/status'

export default function MyLoans() {
  const [loans, setLoans] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const navigate = useNavigate()

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        setLoading(true)
        // RLS filters to this borrower's own loans only (customer_id = auth.uid()).
        const { data, error: err } = await supabase.from('loan_accounts').select('*')
        if (err) throw err
        if (!cancelled) setLoans(data ?? [])
      } catch (err: any) {
        if (!cancelled) setError(err.message || 'Failed to load your loans.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [])

  if (loading) return <Spinner label="Loading your loans…" />
  if (error) return <Alert tone="error">{error}</Alert>

  const columns: Column<any>[] = [
    {
      key: 'loan_ref',
      header: 'Loan Reference',
      render: (r) => <span className="font-mono text-xs font-bold text-navy-900">{r.loan_ref}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => <StatusBadge status={r.status as ApplicationStatus} />,
    },
    {
      key: 'product',
      header: 'Product',
      render: (r) => <span className="text-muted">{r.product_id || '—'}</span>,
    },
    {
      key: 'outstanding',
      header: 'Outstanding Balance',
      render: (r) => <span className="font-semibold text-navy-900">{formatNaira(r.amount_outstanding_kobo ?? 0)}</span>,
    },
    {
      key: 'paid',
      header: 'Total Paid',
      render: (r) => <span className="text-muted">{formatNaira(r.total_paid_kobo ?? 0)}</span>,
    },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <div className="flex gap-2">
          <Button
            variant="secondary"
            onClick={() => navigate(`/borrower/repayment-schedule?loan=${r.id}`)}
            className="px-3 py-1.5 text-xs"
          >
            Schedule
          </Button>
          <Button
            variant="secondary"
            onClick={() => navigate(`/borrower/payment-history?loan=${r.id}`)}
            className="px-3 py-1.5 text-xs"
          >
            History
          </Button>
        </div>
      ),
      className: 'min-w-[150px]',
    },
  ]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">My Loans</h1>
        <p className="mt-1 text-sm text-muted">
          Your active and past loan accounts. Rows are filtered to your account only —
          no other borrower's data is visible here.
        </p>
      </div>

      <DataTable
        columns={columns}
        rows={loans}
        rowKey={(r) => r.id}
        loading={loading}
        emptyTitle="No loans found"
        emptyDescription="You don't have any loan accounts yet. Apply for financing to get started."
        onRowClick={(r) => navigate(`/borrower/repayment-schedule?loan=${r.id}`)}
      />
    </div>
  )
}
