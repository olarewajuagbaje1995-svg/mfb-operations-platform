// src/pages/borrower/BorrowerPortalLayout.tsx
// Phase 7 — Borrower portal shell.
//
// Guards for borrower/customer role only. Real data protection is RLS
// (supabase/migrations/0008_rbac_and_hardening.sql): a borrower can only ever
// read their own loans, repayment schedules, and payment history.

import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { LogOut } from 'lucide-react'
import { Button } from '@/components/Button'
import { useAuth } from '@/features/auth/useAuth'
import { isStaffRole } from '@/services/security/rbac'

export function BorrowerPortalLayout() {
  const auth = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const userRoles = auth.activeOrg?.roles ?? []
  const hasStaffRole = userRoles.some((r) => isStaffRole(r))
  const isStaff = hasStaffRole || auth.isPlatformAdmin
  // Any signed-in, non-staff user is a borrower/customer — including customers
  // who are NOT in organization_members (customers.id = auth.uid() link).
  const isBorrower = auth.isStaffSession && !isStaff

  // Borrower-only guard: staff are redirected to the staff portal;
  // unauthenticated users to login; only borrowers may enter.
  if (auth.loading) {
    return <div className="flex min-h-screen items-center justify-center text-muted">Loading your portal…</div>
  }
  if (!auth.isStaffSession) {
    navigate('/login', { state: { from: location.pathname } })
    return null
  }
  if (isStaff) {
    navigate('/staff', { replace: true })
    return null
  }

  const handleSignOut = () => {
    void auth.signOut()
    navigate('/login', { replace: true })
  }

  return (
    <div className="flex min-h-full flex-col md:flex-row">
      {/* Sidebar */}
      <aside className="bg-navy-950 text-white md:w-60 md:shrink-0">
        <div className="flex flex-col items-start gap-1.5 px-4 pt-5 pb-4">
          <img src="/brand/image.png" alt="CLOBANS FINANCE" className="h-10 w-auto max-w-full object-contain block" />
          <p className="text-xs font-medium tracking-wide text-slate-300/80">Customer Portal</p>
        </div>
        <nav aria-label="Borrower" className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-col md:overflow-visible">
          <NavLink
            to="/borrower/loans"
            end
            className={({ isActive }) => `whitespace-nowrap rounded-md px-3 py-2 text-sm ${isActive ? 'bg-navy-700 font-semibold' : 'text-slate-200 hover:bg-navy-800'}`}
          >
            My Loans
          </NavLink>
          <NavLink
            to="/borrower/repayment-schedule"
            className={({ isActive }) => `whitespace-nowrap rounded-md px-3 py-2 text-sm ${isActive ? 'bg-navy-700 font-semibold' : 'text-slate-200 hover:bg-navy-800'}`}
          >
            Repayment Schedule
          </NavLink>
          <NavLink
            to="/borrower/payment-history"
            className={({ isActive }) => `whitespace-nowrap rounded-md px-3 py-2 text-sm ${isActive ? 'bg-navy-700 font-semibold' : 'text-slate-200 hover:bg-navy-800'}`}
          >
            Payment History
          </NavLink>
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-line bg-white px-4 py-2">
          <div className="flex items-center gap-3 text-sm">
            <span className="text-muted">{auth.user?.email}</span>
            <Button variant="secondary" onClick={handleSignOut}>
              <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out
            </Button>
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6"><Outlet /></main>
      </div>
    </div>
  )
}
