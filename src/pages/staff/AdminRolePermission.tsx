// src/pages/staff/AdminRolePermission.tsx
// Phase 7 — Admin Role & Permission / Audit Trail inspection.
//
// Guard: System/Platform Admin, Compliance Officer, or Auditor only.
// Role grant/revoke writes immutable audit_log records (enforced by RLS +
// triggers in 0008_rbac_and_hardening.sql).

import { useEffect, useState } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import { supabase } from '@/lib/supabase'
import { ROLES, type Role } from '@/types/roles'
import { PERMISSION_MATRIX, type Permission, hasPermission, ROLE_LABELS } from '@/services/security/rbac'
import { Button } from '@/components/Button'
import { Modal, ConfirmDialog } from '@/components/Modal'
import { Spinner, Alert, EmptyState } from '@/components/feedback'
import { formatDate } from '@/utils/format'

const ALL_PERMISSIONS: Permission[] = [
  'view_own_loans',
  'view_own_repayments',
  'view_own_statements',
  'initiate_payment',
  'download_receipt',
  'download_statement',
  'view_pipeline',
  'approve_loan',
  'reject_loan',
  'initiate_disbursement',
  'approve_disbursement',
  'view_reports',
  'manage_roles',
  'view_audit_log',
  'view_collections',
  'run_eod',
  'manage_products',
  'manage_staff',
]

const GUARDED_ROLES: Role[] = [
  'mfb_admin',
  'branch_manager',
  'loan_officer',
  'loan_approver',
  'kyc_reviewer',
  'reconciliation_officer',
  'compliance_officer',
  'support_officer',
  'auditor',
]

export default function AdminRolePermission() {
  const auth = useAuth()
  const isPlatformAdmin = auth.isPlatformAdmin
  const [rolePerms, setRolePerms] = useState<Record<string, Permission[]>>({})
  const [auditLogs, setAuditLogs] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Dialog state
  const [grantOpen, setGrantOpen] = useState(false)
  const [revokeOpen, setRevokeOpen] = useState(false)
  const [grantUserId, setGrantUserId] = useState('')
  const [grantRole, setGrantRole] = useState<Role | ''>('')
  const [revokeUserId, setRevokeUserId] = useState('')
  const [revokeRole, setRevokeRole] = useState<Role | ''>('')
  const [mutating, setMutating] = useState(false)

  const canView = isPlatformAdmin || auth.hasRole(['compliance_officer', 'auditor', 'mfb_admin'])
  const canManageRoles = isPlatformAdmin || auth.hasRole(['mfb_admin'])

  useEffect(() => {
    if (!canView) return
    load()
  }, [auth, isPlatformAdmin, canView])

  async function load() {
    try {
      setLoading(true)
      const { data: perms, error: permsErr } = await supabase
        .from('role_permissions')
        .select('role, permission, org_id')
      if (permsErr) throw permsErr

      const byRole: Record<string, Permission[]> = {}
      for (const role of ROLES) {
        byRole[role] = (perms ?? [])
          .filter((p) => p.role === role)
          .map((p) => p.permission as Permission)
      }
      setRolePerms(byRole)

      const { data: logs, error: logsErr } = await supabase
        .from('audit_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100)
      if (logsErr) throw logsErr
      setAuditLogs(logs ?? [])
    } catch (err: any) {
      setError(err.message || 'Failed to load admin data.')
    } finally {
      setLoading(false)
    }
  }

  if (!canView) {
    return <Alert tone="error">You do not have permission to view the admin panel.</Alert>
  }
  if (loading) return <Spinner label="Loading admin panel…" />
  if (error) return <Alert tone="error">{error}</Alert>

  // Role × Permission matrix
  const matrix = ROLES.map((role) => ({
    role,
    label: ROLE_LABELS[role],
    permissions: ALL_PERMISSIONS.map((p) => ({ key: p, granted: hasPermission(role, p) })),
  }))

  async function handleGrant() {
    if (!grantUserId || !grantRole) return
    const orgId = auth.activeOrg?.orgId
    if (!orgId) {
      setError('No active organisation.')
      return
    }
    setMutating(true)
    try {
      const { error: err } = await supabase.from('member_roles').insert({
        user_id: grantUserId,
        org_id: orgId,
        role: grantRole,
      })
      if (err) throw err

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        actor_id: auth.user?.id,
        action: 'grant_role',
        entity_type: 'member_roles',
        new_values: { user_id: grantUserId, role: grantRole, org_id: orgId },
      })

      setGrantOpen(false)
      setGrantUserId('')
      setGrantRole('')
      await load()
    } catch (err: any) {
      setError(err.message || 'Failed to grant role.')
    } finally {
      setMutating(false)
    }
  }

  async function handleRevoke() {
    if (!revokeUserId || !revokeRole) return
    const orgId = auth.activeOrg?.orgId
    if (!orgId) {
      setError('No active organisation.')
      return
    }
    setMutating(true)
    try {
      const { error: err } = await supabase
        .from('member_roles')
        .delete()
        .eq('user_id', revokeUserId)
        .eq('role', revokeRole)
        .eq('org_id', orgId)
      if (err) throw err

      await supabase.from('audit_logs').insert({
        org_id: orgId,
        actor_id: auth.user?.id,
        action: 'revoke_role',
        entity_type: 'member_roles',
        new_values: { user_id: revokeUserId, role: revokeRole, org_id: orgId },
      })

      setRevokeOpen(false)
      setRevokeUserId('')
      setRevokeRole('')
      await load()
    } catch (err: any) {
      setError(err.message || 'Failed to revoke role.')
    } finally {
      setMutating(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Role &amp; Permission / Audit Trail</h1>
          <p className="mt-1 text-sm text-muted">
            Inspect role assignments and the immutable audit trail.{' '}
            {isPlatformAdmin ? 'Platform admin — cross-org visibility.' : 'Org-scoped visibility.'}
          </p>
        </div>
        {canManageRoles && (
          <div className="flex gap-2">
            <Button onClick={() => setGrantOpen(true)}>Grant Role</Button>
            <Button variant="secondary" onClick={() => setRevokeOpen(true)}>
              Revoke Role
            </Button>
          </div>
        )}
      </div>

      {/* Role × Permission Matrix */}
      <section className="rounded-lg border border-line bg-white shadow-sm overflow-hidden">
        <div className="border-b border-line bg-slate-50 p-4">
          <h2 className="font-semibold text-ink text-sm">Role × Permission Matrix</h2>
          <p className="text-xs text-muted mt-0.5">Checked cells are granted to the role.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-line text-xs uppercase text-muted">
              <tr>
                <th className="p-4">Role</th>
                {ALL_PERMISSIONS.map((p) => (
                  <th key={p} className="p-3 w-10">
                    <span className="text-[10px] rotate-[-45deg] font-medium">{p}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {matrix.map((row) => (
                <tr key={row.role} className="hover:bg-slate-50">
                  <td className="p-4 font-medium text-ink">{row.label}</td>
                  {row.permissions.map((cell) => (
                    <td key={cell.key} className="p-3 text-center">
                      {cell.granted ? (
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-bold">
                          ✓
                        </span>
                      ) : (
                        <span className="text-line" />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Audit Trail */}
      <section className="rounded-lg border border-line bg-white shadow-sm overflow-hidden">
        <div className="border-b border-line bg-slate-50 p-4">
          <h2 className="font-semibold text-ink text-sm">Audit Trail (recent)</h2>
          <p className="text-xs text-muted mt-0.5">Immutable — entries cannot be edited or deleted.</p>
        </div>
        {auditLogs.length === 0 ? (
          <div className="p-8"><EmptyState title="No audit logs recorded yet" /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-line text-xs uppercase text-muted">
                <tr>
                  <th className="p-4">Timestamp</th>
                  <th className="p-4">Actor</th>
                  <th className="p-4">Action</th>
                  <th className="p-4">Entity Type</th>
                  <th className="p-4">Entity ID</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="p-4 text-muted whitespace-nowrap font-mono text-xs">{formatDate(log.created_at)}</td>
                    <td className="p-4 text-muted font-mono text-xs">{log.actor_id || 'system'}</td>
                    <td className="p-4 text-ink font-medium">{log.action}</td>
                    <td className="p-4 text-muted">{log.entity_type || '—'}</td>
                    <td className="p-4 text-muted font-mono text-xs">{log.entity_id || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Grant role dialog */}
      <Modal open={grantOpen} title="Grant Role" onClose={() => setGrantOpen(false)}>
        <p className="text-sm text-muted mb-4">Assign a role to a user within your organisation.</p>
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-ink mb-1">User ID</label>
            <input
              className="block w-full rounded-md border border-line bg-white px-3 py-2 text-sm"
              value={grantUserId}
              onChange={(e) => setGrantUserId(e.target.value)}
              placeholder="auth.users id"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink mb-1">Role</label>
            <select
              className="block w-full rounded-md border border-line bg-white px-3 py-2 text-sm"
              value={grantRole}
              onChange={(e) => setGrantRole(e.target.value as Role)}
            >
              <option value="">Select role</option>
              {GUARDED_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setGrantOpen(false)}>
            Cancel
          </Button>
          <Button onClick={handleGrant} disabled={mutating || !grantUserId || !grantRole} loading={mutating}>
            Grant
          </Button>
        </div>
      </Modal>

      {/* Revoke role dialog */}
      <Modal open={revokeOpen} title="Revoke Role" onClose={() => setRevokeOpen(false)}>
        <p className="text-sm text-muted mb-4">Remove a role from a user within your organisation.</p>
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-ink mb-1">User ID</label>
            <input
              className="block w-full rounded-md border border-line bg-white px-3 py-2 text-sm"
              value={revokeUserId}
              onChange={(e) => setRevokeUserId(e.target.value)}
              placeholder="auth.users id"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink mb-1">Role</label>
            <select
              className="block w-full rounded-md border border-line bg-white px-3 py-2 text-sm"
              value={revokeRole}
              onChange={(e) => setRevokeRole(e.target.value as Role)}
            >
              <option value="">Select role</option>
              {GUARDED_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setRevokeOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={handleRevoke}
            disabled={mutating || !revokeUserId || !revokeRole}
            loading={mutating}
          >
            Revoke
          </Button>
        </div>
      </Modal>
    </div>
  )
}
