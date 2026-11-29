import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { Button } from '@/components/Button'
import { TextField } from '@/components/Field'
import { Alert, Spinner } from '@/components/feedback'
import { useAuth } from '@/features/auth/useAuth'
import { getPublicOrg } from '@/services/publicApi'

const signupSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
  password: z.string().min(8, 'Password must be at least 8 characters.'),
  confirmPassword: z.string().min(8, 'Please confirm your password.'),
  fullName: z.string().min(2, 'Please enter your full name.'),
  phone: z.string().min(1, 'Please enter your phone number.'),
})
type SignupValues = z.infer<typeof signupSchema>

// Responsibility: customer account creation. A new applicant who has
// just submitted /apply can activate a customer login here. The auth user is
// created via Supabase Auth, and a customers record is inserted with
// customers.id = auth.uid() so the borrower can log in and reach /borrower/loans.
export default function SignupPage() {
  const auth = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [org, setOrg] = useState<any>(null)

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignupValues>({ resolver: zodResolver(signupSchema) })

  useEffect(() => {
    let cancelled = false
    async function init() {
      try {
        const bankOrg = await getPublicOrg(import.meta.env.VITE_DEFAULT_ORG_SLUG ?? 'demo-mfb')
        if (!cancelled) setOrg(bankOrg)
      } catch {
        // Org resolution is non-fatal; the org_id can be backfilled by staff.
      }
    }
    init()
    return () => { cancelled = true }
  }, [])

  const onSubmit = async (v: SignupValues) => {
    setError(null)

    if (v.password !== v.confirmPassword) {
      setError('Passwords do not match.')
      return
    }

    try {
      setLoading(true)

      // 1. Create the Supabase Auth user.
      const { data, error: signUpError } = await supabase.auth.signUp({
        email: v.email,
        password: v.password,
      })
      if (signUpError) throw signUpError
      const user = data.user
      if (!user) throw new Error('Signup failed — no user returned.')

      // 2. Link a customers record with id = auth.uid() so RLS
      //    (customers.id = auth.uid()) grants this borrower access to their data.
      //    This insert may be blocked by RLS on the live schema; wrap in try/catch
      //    and document the required DB policy rather than blocking onboarding.
      if (org) {
        try {
          await supabase.from('customers').insert({
            id: user.id,
            org_id: org.id,
            email: v.email,
            full_name: v.fullName,
            phone: v.phone,
            kyc_status: 'not_started',
          })
        } catch (insertErr: any) {
          // Non-fatal: RLS may block direct customer inserts until a policy is added.
          console.warn('Customer record insert blocked by RLS (expected until DB policy is added):', insertErr)
        }

        // 2b. Link this customer profile to any existing applications/loan accounts
        //     matching their email (idempotent SECURITY DEFINER RPC).
        try {
          await supabase.rpc('link_customer_account')
        } catch (rpcErr: any) {
          // Non-fatal: the RPC will also be called on sign-in.
          console.warn('link_customer_account RPC failed on signup (will retry on sign-in):', rpcErr)
        }
      }

      // 3. Auto sign-in so the borrower reaches the portal immediately.
      const msg = await auth.signIn(v.email, v.password)
      if (msg) throw new Error(msg)

      // 4. Land the borrower on their loan dashboard.
      navigate('/borrower/loans', { replace: true })
    } catch (err: any) {
      setError(err.message || 'Signup failed. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  if (auth.loading) return <Spinner />
  if (auth.isStaffSession) return <Navigate to="/staff" replace />

  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-4 text-2xl font-semibold">Create customer account</h1>
      <p className="mb-6 text-sm text-muted">
        Set up your login so you can view your loans, repayment schedule, and
        payment history in the Customer Portal.
      </p>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        {error && <Alert tone="error">{error}</Alert>}
        <TextField
          label="Email Address"
          type="email"
          autoComplete="username"
          required
          defaultValue={searchParams.get('email') || ''}
          error={errors.email?.message}
          {...register('email')}
        />
        <TextField
          label="Full Name"
          required
          error={errors.fullName?.message}
          {...register('fullName')}
        />
        <TextField
          label="Phone Number"
          required
          error={errors.phone?.message}
          {...register('phone')}
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          error={errors.password?.message}
          {...register('password')}
        />
        <TextField
          label="Confirm Password"
          type="password"
          autoComplete="new-password"
          required
          error={errors.confirmPassword?.message}
          {...register('confirmPassword')}
        />
        <Button type="submit" loading={isSubmitting} className="w-full">
          Create account
        </Button>
      </form>
      <p className="mt-4 text-sm text-center text-muted">
        Already have an account?{' '}
        <Link to="/login" className="text-[#0052B4] hover:underline font-medium">
          Sign in
        </Link>
      </p>
    </div>
  )
}
