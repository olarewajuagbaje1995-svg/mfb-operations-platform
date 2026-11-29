import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Button } from '@/components/Button'
import { TextField } from '@/components/Field'
import { Alert, Spinner } from '@/components/feedback'
import { useAuth } from '@/features/auth/useAuth'
import { loginSchema, type LoginValues } from '@/schemas/auth'
import { supabase } from '@/lib/supabase'

// Responsibility: customer-only sign-in page at /login.
// Staff sign-in lives on the dedicated /staff/login route (not linked publicly
// from the customer navbar). Staff members (e.g. olarewajuagbaje@gmail.com) log
// in at /staff/login; customers use /login.
export default function LoginPage() {
  const auth = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from
  const isStaffRoute = location.pathname.startsWith('/staff')
  const [error, setError] = useState<string | null>(null)
  const {
    register, handleSubmit, formState: { errors, isSubmitting },
  } = useForm<LoginValues>({ resolver: zodResolver(loginSchema) })

  if (auth.loading) return <Spinner />

  const redirectTo = from ?? (isStaffRoute ? '/staff' : '/borrower/loans')

  const onSubmit = async (v: LoginValues) => {
    setError(null)
    const msg = await auth.signIn(v.email, v.password)
    if (msg) setError(msg)
    else {
      // Link this customer profile to any existing applications/loan accounts
      // matching their email (idempotent SECURITY DEFINER RPC).
      try {
        await supabase.rpc('link_customer_account')
      } catch (rpcErr: any) {
        // Non-fatal: portal data is still RLS-protected; link can be retried later.
        console.warn('link_customer_account RPC failed on sign-in:', rpcErr)
      }
      navigate(redirectTo, { replace: true })
    }
  }

  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-4 text-2xl font-semibold">
        {isStaffRoute ? 'Staff Sign In' : 'Customer Sign In'}
      </h1>
      <p className="mb-6 text-sm text-muted">
        {isStaffRoute
          ? 'Sign in to the staff portal to manage applications and loans.'
          : 'Sign in to your customer portal to view your loans, repayment schedule, and payment history.'}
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

      {!isStaffRoute && (
        <p className="mt-4 text-sm text-center text-muted">
          Don't have an account?{' '}
          <Link
            to="/auth/signup"
            className="text-[#0052B4] hover:underline font-medium"
          >
            Create customer account
          </Link>
        </p>
      )}
      {isStaffRoute && (
        <p className="mt-4 text-sm text-center text-muted">
          Need a staff account? Contact your administrator.
        </p>
      )}
    </div>
  )
}
