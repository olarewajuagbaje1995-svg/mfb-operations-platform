// Responsibility: Naira and date formatting used everywhere.
//
// Amounts stored directly as Naira (columns without a `_kobo` suffix, e.g.
// principal, amount, amount_due, amount_paid) format with formatNaira() —
// never ×100 or ÷100. Genuine kobo columns (`*_kobo` such as
// amount_outstanding_kobo, total_paid_kobo, amount_kobo, par_*_kobo and
// ledger debit_kobo/credit_kobo) format with formatNairaFromKobo() (÷ 100).
const naira = new Intl.NumberFormat('en-NG', {
  style: 'currency',
  currency: 'NGN',
  minimumFractionDigits: 2,
})

export function formatNaira(value: number | string | null | undefined): string {
  const n = typeof value === 'string' ? Number(value) : value ?? 0
  return naira.format(Number.isFinite(n) ? n : 0)
}

export function formatNairaFromKobo(kobo: number | string | null | undefined): string {
  const n = typeof kobo === 'string' ? Number(kobo) : kobo ?? 0
  return formatNaira(Number.isFinite(n) ? n / 100 : 0)
}

export function formatOfficerName(
  userId: string | null | undefined,
  currentUser: {
    id: string | null | undefined
    email?: string | null
    user_metadata?: Record<string, any> | null
  } | null | undefined,
): string {
  if (!userId) return '—'
  if (currentUser?.id && userId === currentUser.id) {
    return currentUser.user_metadata?.full_name || currentUser.email || `Officer ${String(userId).slice(0, 8)}…`
  }
  return `Officer ${String(userId).slice(0, 8)}…`
}

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const d = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(d.getTime())) return '—'
  return new Intl.DateTimeFormat('en-NG', { day: '2-digit', month: 'short', year: 'numeric' }).format(d)
}

// Responsibility: human-readable KYC status for the borrower profile.
// customers.kyc_status is constrained to not_started / in_progress / complete / expired.
export function formatKycStatus(kycStatus: string | null | undefined): string {
  if (!kycStatus) return '—'
  return kycStatus
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}