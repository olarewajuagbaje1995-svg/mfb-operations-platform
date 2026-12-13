// src/pages/borrower/MyPaymentHistory.tsx
// Phase 7 — Borrower: view own payment history.
//
// RLS (0008_rbac_and_hardening.sql) guarantees the borrower can only read
// repayments for loans where customer_id = auth.uid().

import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { DataTable, type Column } from '@/components/DataTable'
import { Spinner, Alert, EmptyState } from '@/components/feedback'
import { formatNaira, formatNairaFromKobo, formatDate } from '@/utils/format'

export default function MyPaymentHistory() {
  const [searchParams] = useSearchParams()
  const loanFilter = searchParams.get('loan') || undefined
  const [payments, setPayments] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        setLoading(true)
        let query = supabase.from('repayments').select('*').order('payment_date', { ascending: false })
        if (loanFilter) query = query.eq('loan_account_id', loanFilter)
        // RLS filters to this borrower's own loans only.
        const { data, error: err } = await query
        if (err) throw err
        if (!cancelled) setPayments(data ?? [])
      } catch (err: any) {
        if (!cancelled) setError(err.message || 'Failed to load your payment history.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [loanFilter])

  if (loading) return <Spinner label="Loading your payment history…" />
  if (error) return <Alert tone="error">{error}</Alert>

  const columns: Column<any>[] = [
    {
      key: 'repayment_ref',
      header: 'Reference',
      render: (r) => <span className="font-mono text-xs font-bold text-navy-900">{r.repayment_ref}</span>,
    },
    {
      key: 'payment_date',
      header: 'Date',
      render: (r) => <span className="text-muted">{formatDate(r.payment_date)}</span>,
    },
    {
      key: 'amount',
      header: 'Amount',
      render: (r) => <span className="font-semibold text-navy-900">{r.amount_kobo != null ? formatNairaFromKobo(r.amount_kobo) : formatNaira(r.amount ?? 0)}</span>,
    },
    {
      key: 'method',
      header: 'Method',
      render: (r) => <span className="text-muted capitalize">{r.method}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => {
        const colour = r.status === 'settled' ? 'text-emerald-700' : r.status === 'failed' || r.status === 'reversed' ? 'text-red-700' : 'text-muted'
        return <span className={`text-xs font-medium ${colour}`}>{r.status}</span>
      },
    },
  ]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Payment History</h1>
        <p className="mt-1 text-sm text-muted">
          Your recorded repayments. History is filtered to your loans only.
        </p>
      </div>

      <DataTable
        columns={columns}
        rows={payments}
        rowKey={(r) => r.id}
        loading={loading}
        emptyTitle="No payments recorded"
        emptyDescription="No repayments have been recorded for your loans yet."
      />
    </div>
  )
}
