// src/pages/staff/IncomeExpensesPage.tsx
// Staff income & expense management — view and record expenses, filter by
// status / category / date, and move expenses through their lifecycle
// (pending → approved → paid / rejected). Amounts are in kobo.
import { useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import { Alert, EmptyState, Spinner } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatDate } from '@/utils/format'
import { supabase } from '@/lib/supabase'
import { fetchExpenses, type Expense } from '@/services/accounting/accountingService'

const STATUS_COLOURS: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800',
  approved: 'bg-blue-100 text-blue-800',
  paid: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-red-100 text-red-800',
}

export default function IncomeExpensesPage() {
  const { activeOrg, user } = useAuth()

  const [expenses, setExpenses] = useState<Expense[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [adding, setAdding] = useState(false)
  const [openForm, setOpenForm] = useState(false)
  const [form, setForm] = useState({
    reference: '',
    category: '',
    amountKobo: 0,
    expenseDate: '',
    description: '',
  })

  const [filterStatus, setFilterStatus] = useState('all')
  const [filterCategory, setFilterCategory] = useState('')

  useEffect(() => {
    if (activeOrg) load()
  }, [activeOrg?.orgId])

  async function load() {
    setLoading(true)
    setError(null)
    try {
      setExpenses(await fetchExpenses(activeOrg!.orgId))
    } catch (err: any) {
      setError(err.message || 'Failed to load expenses.')
    } finally {
      setLoading(false)
    }
  }

  const filtered = expenses.filter((x) => {
    if (filterStatus !== 'all' && x.status !== filterStatus) return false
    if (filterCategory && !x.category.toLowerCase().includes(filterCategory.toLowerCase())) return false
    return true
  })

  const totalPending = expenses.filter((x) => x.status === 'pending').reduce((s, x) => s + x.amountKobo, 0)
  const totalPaid = expenses.filter((x) => x.status === 'paid').reduce((s, x) => s + x.amountKobo, 0)

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!activeOrg || !user) return
    if (!form.reference.trim() || !form.category.trim() || !form.amountKobo || !form.expenseDate) {
      setError('Reference, category, amount and date are required.')
      return
    }
    setAdding(true)
    setError(null)
    try {
      const { error: insertError } = await supabase.from('expenses').insert({
        org_id: activeOrg.orgId,
        reference: form.reference.trim(),
        category: form.category.trim(),
        amount_kobo: form.amountKobo,
        currency: 'NGN',
        expense_date: form.expenseDate,
        description: form.description.trim() || null,
        status: 'pending',
        created_by: user.id,
      })
      if (insertError) throw insertError
      setForm({ reference: '', category: '', amountKobo: 0, expenseDate: '', description: '' })
      setOpenForm(false)
      await load()
    } catch (err: any) {
      setError(err.message || 'Failed to create expense.')
    } finally {
      setAdding(false)
    }
  }

  async function updateStatus(id: string, status: string) {
    if (!activeOrg) return
    const { error: updError } = await supabase
      .from('expenses')
      .update({ status })
      .eq('id', id)
    if (updError) {
      setError(updError.message || 'Failed to update expense.')
      return
    }
    setExpenses((prev) => prev.map((x) => (x.id === id ? { ...x, status } : x)))
  }

  if (loading) return <Spinner label="Loading expenses…" />

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Income &amp; Expenses</h1>
          <p className="mt-1 text-sm text-muted">
            Expense tracking with status and category filtering. Amounts are in
            kobo; income from disbursements and repayments is posted through the
            journal (see Journal Entries).
          </p>
        </div>
        <Button variant="primary" onClick={() => setOpenForm(true)} disabled={adding}>
          Add expense
        </Button>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {!activeOrg && <Alert tone="info">No organisation selected.</Alert>}

      {/* Summary tiles */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-muted uppercase tracking-wider">Pending</p>
          <p className="mt-1 font-mono font-bold text-amber-800">{formatNaira(totalPending)}</p>
          <p className="mt-1 text-xs text-muted">expenses awaiting approval</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-muted uppercase tracking-wider">Paid</p>
          <p className="mt-1 font-mono font-bold text-emerald-800">{formatNaira(totalPaid)}</p>
          <p className="mt-1 text-xs text-muted">expenses marked paid</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-muted uppercase tracking-wider">Total</p>
          <p className="mt-1 font-mono font-bold text-ink">{formatNaira(expenses.reduce((s, x) => s + x.amountKobo, 0))}</p>
          <p className="mt-1 text-xs text-muted">expenses on record</p>
        </div>
      </section>

      {/* Add expense form */}
      {openForm && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
          <h2 className="text-lg font-bold text-navy-900">Add expense</h2>
          <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Reference</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={form.reference}
                onChange={(e) => setForm({ ...form, reference: e.target.value })}
                placeholder="e.g. EXP-2026-001"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Category</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder="e.g. Office rent"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Amount (kobo)</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono text-right focus:outline-none focus:border-brand-600"
                type="number"
                value={form.amountKobo}
                onChange={(e) => setForm({ ...form, amountKobo: Number(e.target.value) || 0 })}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Date</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                type="date"
                value={form.expenseDate}
                onChange={(e) => setForm({ ...form, expenseDate: e.target.value })}
              />
            </div>
            <div className="col-span-1 sm:col-span-4">
              <label className="block text-xs font-medium text-slate-600 mb-1">Description</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Optional description"
              />
            </div>
            <div className="flex items-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setOpenForm(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={adding} disabled={adding}>
                Create expense
              </Button>
            </div>
          </form>
        </section>
      )}

      {/* Filters + list */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6">
        <div className="flex flex-col sm:flex-row gap-4 items-end mb-4">
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setFilterStatus('all')}
              className={filterStatus === 'all' ? 'bg-brand-600 text-white' : ''}
            >
              All
            </Button>
            {['pending', 'approved', 'paid', 'rejected'].map((s) => (
              <Button
                key={s}
                type="button"
                variant="ghost"
                onClick={() => setFilterStatus(s)}
                className={filterStatus === s ? 'bg-brand-600 text-white' : ''}
              >
                {s}
              </Button>
            ))}
          </div>
          <div className="flex-1">
            <label className="block text-xs font-medium text-slate-600 mb-1">Filter by category</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value)}
              placeholder="e.g. rent"
            />
          </div>
        </div>

        <h2 className="text-lg font-bold text-navy-900 mb-4">Expenses</h2>
        {filtered.length === 0 ? (
          <EmptyState title="No expenses" description="Add an expense to get started." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="p-3">Reference</th>
                  <th className="p-3">Date</th>
                  <th className="p-3">Category</th>
                  <th className="p-3 text-right">Amount</th>
                  <th className="p-3 text-right">Status</th>
                  <th className="p-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered
                  .slice()
                  .sort((a, b) => String(b.expenseDate).localeCompare(String(a.expenseDate)))
                  .map((x) => (
                    <tr key={x.id} className="border-b border-slate-100">
                      <td className="p-3 font-mono text-xs text-ink">{x.reference}</td>
                      <td className="p-3 text-xs text-ink">{formatDate(x.expenseDate)}</td>
                      <td className="p-3 text-xs text-ink">{x.category}</td>
                      <td className="p-3 text-right font-mono text-xs text-ink">{formatNaira(x.amountKobo)}</td>
                      <td className="p-3">
                        <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_COLOURS[x.status] ?? 'bg-slate-100 text-slate-600'}`}>
                          {x.status}
                        </span>
                      </td>
                      <td className="p-3">
                        <div className="flex gap-1">
                          {x.status === 'pending' && (
                            <>
                              <Button type="button" variant="ghost" onClick={() => updateStatus(x.id, 'approved')}>
                                Approve
                              </Button>
                              <Button type="button" variant="ghost" onClick={() => updateStatus(x.id, 'rejected')}>
                                Reject
                              </Button>
                            </>
                          )}
                          {x.status === 'approved' && (
                            <Button type="button" variant="ghost" onClick={() => updateStatus(x.id, 'paid')}>
                              Pay
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
