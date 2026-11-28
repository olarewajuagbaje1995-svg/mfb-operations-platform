// src/pages/staff/ChartOfAccountsPage.tsx
// Staff chart of accounts — lists the organisation's ledger accounts and lets
// authorised staff add new accounts. Accounts are org-isolated via RLS.
import { useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import { Alert, EmptyState, Spinner } from '@/components/feedback'
import { Button } from '@/components/Button'
import { supabase } from '@/lib/supabase'
import {
  createChartOfAccount,
  fetchChartOfAccounts,
  type ChartOfAccount,
} from '@/services/accounting/accountingService'

const TYPE_COLOURS: Record<string, string> = {
  asset: 'bg-blue-100 text-blue-800',
  liability: 'bg-purple-100 text-purple-800',
  equity: 'bg-indigo-100 text-indigo-800',
  revenue: 'bg-emerald-100 text-emerald-800',
  expense: 'bg-red-100 text-red-800',
}

export default function ChartOfAccountsPage() {
  const { activeOrg, user } = useAuth()

  const [accounts, setAccounts] = useState<ChartOfAccount[]>([])
  const [loading, setLoading] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openForm, setOpenForm] = useState(false)

  const [form, setForm] = useState({
    code: '',
    name: '',
    type: 'expense' as ChartOfAccount['type'],
    parentId: '' as string,
  })

  useEffect(() => {
    if (activeOrg) load()
  }, [activeOrg?.orgId])

  async function load() {
    setLoading(true)
    setError(null)
    try {
      setAccounts(await fetchChartOfAccounts(activeOrg!.orgId))
    } catch (err: any) {
      setError(err.message || 'Failed to load chart of accounts.')
    } finally {
      setLoading(false)
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!activeOrg || !user) return
    if (!form.code.trim() || !form.name.trim()) {
      setError('Account code and name are required.')
      return
    }
    setCreating(true)
    setError(null)
    try {
      const created = await createChartOfAccount({
        orgId: activeOrg.orgId,
        code: form.code.trim(),
        name: form.name.trim(),
        type: form.type,
        parentId: form.parentId.trim() || null,
      })
      setAccounts((prev) => [created, ...prev])
      setForm({ code: '', name: '', type: 'expense', parentId: '' })
      setOpenForm(false)
    } catch (err: any) {
      setError(err.message || 'Failed to create account.')
    } finally {
      setCreating(false)
    }
  }

  async function handleToggle(id: string, isActive: boolean) {
    if (!activeOrg) return
    const { error } = await supabase
      .from('chart_of_accounts')
      .update({ is_active: !isActive })
      .eq('id', id)
    if (error) {
      setError(error.message || 'Failed to update account.')
      return
    }
    setAccounts((prev) => prev.map((a) => (a.id === id ? { ...a, isActive: !isActive } : a)))
  }

  if (loading) return <Spinner label="Loading chart of accounts…" />

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Chart of Accounts</h1>
          <p className="mt-1 text-sm text-muted">
            Ledger accounts used by journal entries. Each account belongs to
            the selected organisation; codes are unique within an organisation.
          </p>
        </div>
        <div className="flex items-end gap-2">
          <Button variant="ghost" onClick={() => setOpenForm(true)} disabled={creating}>
            Add account
          </Button>
        </div>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {!activeOrg && (
        <Alert tone="info">No organisation selected. Select an organisation to manage accounts.</Alert>
      )}

      {openForm && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
          <h2 className="text-lg font-bold text-navy-900">Add account</h2>
          <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
            <div className="col-span-1 sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Account code</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                placeholder="e.g. 1001"
              />
            </div>
            <div className="col-span-1 sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">Account name</label>
              <input
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Cash on hand"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
              <select
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                value={form.type}
                onChange={(e) => setForm({ ...form, type: e.target.value as ChartOfAccount['type'] })}
              >
                <option value="asset">Asset</option>
                <option value="liability">Liability</option>
                <option value="equity">Equity</option>
                <option value="revenue">Revenue</option>
                <option value="expense">Expense</option>
              </select>
            </div>
            <div className="flex items-end">
              <Button variant="primary" loading={creating} disabled={creating}>
                Create
              </Button>
              <Button type="button" variant="ghost" onClick={() => setOpenForm(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </section>
      )}

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6">
        <h2 className="text-lg font-bold text-navy-900 mb-4">Accounts</h2>
        {accounts.length === 0 ? (
          <EmptyState title="No accounts yet" description="Add an account to get started." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="p-3">Code</th>
                  <th className="p-3">Name</th>
                  <th className="p-3">Type</th>
                  <th className="p-3">Parent</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id} className="border-b border-slate-100">
                    <td className="p-3 font-mono text-xs text-ink">{a.code}</td>
                    <td className="p-3 text-xs text-ink">{a.name}</td>
                    <td className="p-3">
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${TYPE_COLOURS[a.type] ?? 'bg-slate-100 text-slate-600'}`}>
                        {a.type}
                      </span>
                    </td>
                    <td className="p-3 text-xs text-muted">{a.parentId ?? '—'}</td>
                    <td className="p-3">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => handleToggle(a.id, a.isActive)}
                        disabled={creating}
                      >
                        {a.isActive ? 'Active' : 'Inactive'}
                      </Button>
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
