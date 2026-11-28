import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Button } from '@/components/Button'
import { TextField } from '@/components/Field'
import { Alert, Spinner } from '@/components/feedback'
import { useAuth } from '@/features/auth/useAuth'
import { loginSchema, type LoginValues } from '@/schemas/auth'
import { isStaffRole } from '@/services/security/rbac'

type LoginMode = 'staff' | 'borrower'

// Responsibility: unified sign-in page for staff and borrower/customer.
// Staff sign-in routes to /staff; borrower sign-in routes to /borrower/loans.
// A "Create borrower account" link (borrower mode) leads to /auth/signup.
export default function LoginPage() {
  const auth = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from
  const [mode, setMode] = useState<LoginMode>('staff')
  const [error, setError] = useState<string | null>(null)
  const {
    register, handleSubmit, formState: { errors, isSubmitting },
  } = useForm<LoginValues>({ resolver: zodResolver(loginSchema) })

  if (auth.loading) return <Spinner />

  // Already signed in: route to the correct portal based on user type.
  if (auth.isStaffSession) {
    const userRoles = auth.activeOrg?.roles ?? []
    const isStaff = userRoles.some((r) => isStaffRole(r)) || auth.isPlatformAdmin
    const target = isStaff ? (from ?? '/staff') : (from ?? '/borrower/loans')
    return <Navigate to={target} replace />
  }

  const defaultRedirect = mode === 'staff' ? '/staff' : '/borrower/loans'
  const redirectTo = from ?? defaultRedirect

  const onSubmit = async (v: LoginValues) => {
    setError(null)
    const msg = await auth.signIn(v.email, v.password)
    if (msg) setError(msg)
    else navigate(redirectTo, { replace: true })
  }

  return (
    <div className="mx-auto max-w-sm">
      <div className="flex gap-2 mb-6">
        <Button
          variant={mode === 'staff' ? 'primary' : 'ghost'}
          onClick={() => setMode('staff')}
          className="flex-1"
        >
          Staff sign in
        </Button>
        <Button
          variant={mode === 'borrower' ? 'primary' : 'ghost'}
          onClick={() => setMode('borrower')}
          className="flex-1"
        >
          Borrower / Customer
        </Button>
      </div>

      <h1 className="mb-4 text-2xl font-semibold">
        {mode === 'staff' ? 'Staff sign in' : 'Borrower / Customer sign in'}
      </h1>
      <p className="mb-6 text-sm text-muted">
        {mode === 'staff'
          ? 'Sign in to the staff portal to manage applications and loans.'
          : 'Sign in to the Customer Portal to view your loans, repayment schedule, and payment history.'}
      </p>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        {error && <Alert tone="error">{error}</Alert>}
        <TextField
          label="Email"
          type="email"
          autoComplete="username"
          required
          error={errors.email?.message}
          {...register('email')}
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          error={errors.password?.message}
          {...register('password')}
        />
        <Button type="submit" loading={isSubmitting} className="w-full">
          Sign in
        </Button>
      </form>

      {mode === 'borrower' && (
        <p className="mt-4 text-sm text-center text-muted">
          Don't have an account?{' '}
          <Link
            to="/auth/signup"
            className="text-[#0052B4] hover:underline font-medium"
          >
            Create borrower account
          </Link>
        </p>
      )}
      {mode === 'staff' && (
        <p className="mt-4 text-sm text-center text-muted">
          Need a staff account? Contact your administrator.
        </p>
      )}
    </div>
  )
}
