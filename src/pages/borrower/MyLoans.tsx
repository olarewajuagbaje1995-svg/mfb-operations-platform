// src/pages/borrower/MyLoans.tsx
// Phase 9 — Borrower: view own loan accounts and loan applications.
//
// RLS (0008/0010) guarantees the borrower can only read rows where
// customer_id = auth.uid() or applicant_user_id = auth.uid(). No other
// borrower's data is ever returned.
//
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/features/auth/useAuth'
import { DataTable, type Column } from '@/components/DataTable'
import { Button } from '@/components/Button'
import { Spinner, Alert, EmptyState } from '@/components/feedback'
import { StatusBadge } from '@/components/StatusBadge'
import { formatNaira, formatDate } from '@/utils/format'
import type { ApplicationStatus } from '@/types/status'

type LoanRow = {
  id: string
  source: 'loan_account' | 'loan_application'
  reference: string
  status: string
  product_id: string | null
  amount: number | null
  amount_label: string
  paid: number | null
  created_at: string | null
}

export default function MyLoans() {
  const [loans, setLoans] = useState<LoanRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const navigate = useNavigate()
  const auth = useAuth()

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        setLoading(true)
        setError(null)

        const userId = auth.user?.id
        if (!userId) {
          setError('You must be signed in to view your loans and applications.')
          setLoading(false)
          return
        }

        // 1. Loan accounts where customer_id = user.id (RLS-enforced via
        //    borrower_own_loan_accounts). No org filter, no status filter — a
        //    customer with no loan_accounts row simply gets no account rows.
        // 2. Loan applications where customer_id = user.id OR
        //    applicant_user_id = user.id (RLS-enforced via
        //    borrower_own_loan_applications). This keeps rows with
        //    status = 'active_loan' and rows that have no loan_accounts row yet.
        const [accountsRes, applicationsRes] = await Promise.all([
          supabase.from('loan_accounts').select('*').eq('customer_id', userId),
          supabase
            .from('loan_applications')
            .select('*')
            .or(`customer_id.eq.${userId},applicant_user_id.eq.${userId}`),
        ])

        if (accountsRes.error) throw accountsRes.error
        if (applicationsRes.error) throw applicationsRes.error

        const accounts = accountsRes.data ?? []
        const applications = applicationsRes.data ?? []

        const rows: LoanRow[] = [
          ...accounts.map((a) => ({
            id: a.id,
            source: 'loan_account' as const,
            reference: a.loan_ref ?? a.id,
            status: a.status,
            product_id: a.product_id ?? null,
            amount: a.amount_outstanding_kobo ?? null,
            amount_label: 'Outstanding Balance',
            paid: a.total_paid_kobo ?? null,
            created_at: a.created_at ?? null,
          })),
          ...applications.map((app) => ({
            id: app.id,
            source: 'loan_application' as const,
            reference: app.reference ?? app.id,
            status: app.status,
            product_id: app.product_id ?? null,
            amount: Number(app.requested_amount) || null,
            amount_label: 'Requested Amount',
            paid: null,
            created_at: app.created_at ?? null,
          })),
        ]

        if (!cancelled) setLoans(rows)
      } catch (err: any) {
        if (!cancelled) setError(err.message || 'Failed to load your loans and applications.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [auth.user?.id])

  if (loading) return <Spinner label="Loading your loans and applications…" />
  if (error) return <Alert tone="error">{error}</Alert>

  const columns: Column<LoanRow>[] = [
    {
      key: 'reference',
      header: 'Reference',
      render: (r) => <span className="font-mono text-xs font-bold text-navy-900">{r.reference}</span>,
    },
    {
      key: 'type',
      header: 'Type',
      render: (r) =>
        r.source === 'loan_account' ? (
          <span className="text-xs font-semibold text-[#0B2F5B]">Loan Account</span>
        ) : (
          <span className="text-xs font-semibold text-[#667085]">Application</span>
        ),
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
      key: 'amount',
      header: 'Amount',
      render: (r) =>
        r.amount == null ? (
          <span className="text-muted">—</span>
        ) : (
          <span className="font-semibold text-navy-900">{formatNaira(r.amount)}</span>
        ),
    },
    {
      key: 'paid',
      header: 'Total Paid',
      render: (r) =>
        r.paid == null ? (
          <span className="text-muted">—</span>
        ) : (
          <span className="text-muted">{formatNaira(r.paid)}</span>
        ),
    },
    {
      key: 'actions',
      header: '',
      render: (r) => {
        if (r.source === 'loan_application') {
          return (
            <Button
              variant="secondary"
              onClick={() => navigate(`/track?ref=${r.reference}`)}
              className="px-3 py-1.5 text-xs"
            >
              Track
            </Button>
          )
        }
        return (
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
        )
      },
      className: 'min-w-[150px]',
    },
  ]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">My Loans &amp; Applications</h1>
        <p className="mt-1 text-sm text-muted">
          Your active and past loan accounts and applications. Rows are filtered to
          your account only — no other borrower's data is visible here.
        </p>
      </div>

      <DataTable
        columns={columns}
        rows={loans}
        rowKey={(r) => r.id}
        loading={loading}
        emptyTitle="No loans or applications found"
        emptyDescription="You don't have any loan accounts or applications yet. Apply for financing to get started."
        onRowClick={(r) => {
          if (r.source === 'loan_account') {
            navigate(`/borrower/repayment-schedule?loan=${r.id}`)
          } else {
            navigate(`/track?ref=${r.reference}`)
          }
        }}
      />
    </div>
  )
}
