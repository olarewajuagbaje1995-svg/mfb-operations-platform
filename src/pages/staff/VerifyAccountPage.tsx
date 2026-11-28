// src/pages/staff/VerifyAccountPage.tsx
// Bank account verification page (staff portal).
//
// Resolves a beneficiary account through a banking provider, compares the
// account-holder name against the borrower's registered name, and flags any
// name mismatch for manual review. A mismatch never auto-approves the account.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/features/auth/useAuth'
import { verifyBankAccount } from '@/services/banking/verificationService'
import { bankDirectory, findBankByCode, isValidBankCode } from '@/services/banking/bankDirectory'
import type { ProviderName } from '@/services/banking/providers/types'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira } from '@/utils/format'

export default function VerifyAccountPage() {
  const { activeOrg, user } = useAuth()
  const navigate = useNavigate()

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{
    accountNumber: string
    accountName: string
    bankCode: string
    provider: string
    status: 'verified' | 'failed'
    nameMatch: boolean | null
    borrowerName: string | null
    verificationReference: string | null
  } | null>(null)

  const [accountNumber, setAccountNumber] = useState('')
  const [bankCode, setBankCode] = useState('')
  const [borrowerName, setBorrowerName] = useState('')
  const [provider, setProvider] = useState<ProviderName>('mock')

  const bank = bankCode ? findBankByCode(bankCode) : undefined
  const bankCodeValid = isValidBankCode(bankCode)

  async function handleVerify(event: React.FormEvent) {
    event.preventDefault()
    if (!activeOrg) {
      setError('No active organisation.')
      return
    }
    if (!accountNumber || !bankCode) {
      setError('Account number and bank are required.')
      return
    }
    if (!bankCodeValid) {
      setError('Unknown or inactive bank code.')
      return
    }

    setLoading(true)
    setError(null)
    setResult(null)
    try {
      const res = await verifyBankAccount({
        orgId: activeOrg.orgId,
        customerId: user?.id ?? '',
        accountNumber,
        bankCode,
        borrowerName: borrowerName || null,
        provider,
      })
      setResult(res)
    } catch (err: any) {
      setError(err.message || 'Account verification failed.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Verify Bank Account</h1>
        <p className="mt-1 text-sm text-muted">
          Resolve a beneficiary account through a banking provider and confirm
          the account-holder name matches the borrower. Name mismatches are
          flagged for manual review and never auto-approved.
        </p>
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      <form onSubmit={handleVerify} className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Borrower name</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={borrowerName}
              onChange={(e) => setBorrowerName(e.target.value)}
              placeholder="e.g. Adebayo Ogunlesi"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Account number</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              placeholder="0012345678"
              maxLength={20}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Bank</label>
            <select
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={bankCode}
              onChange={(e) => setBankCode(e.target.value)}
            >
              <option value="">Select bank</option>
              {bankDirectory.map((b) => (
                <option key={b.bankCode} value={b.bankCode}>
                  {b.bankName} ({b.bankCode})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Provider</label>
            <select
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={provider}
              onChange={(e) => setProvider(e.target.value as ProviderName)}
            >
              <option value="mock">Mock (sandbox)</option>
              <option value="paystack">Paystack</option>
              <option value="flutterwave">Flutterwave</option>
              <option value="monnify">Monnify</option>
            </select>
          </div>
        </div>

        <div className="flex items-end gap-3">
          <Button variant="primary" loading={loading} disabled={loading || !bankCodeValid}>
            Verify account
          </Button>
          <Button variant="ghost" onClick={() => navigate(-1)}>
            Back
          </Button>
        </div>

        {!bankCodeValid && bankCode && (
          <p className="text-xs text-red-600">Bank code not found in directory.</p>
        )}
      </form>

      {result && (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6">
          <h2 className="text-lg font-bold text-navy-900 mb-3">Verification result</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div className="bg-slate-50 p-3 rounded-lg">
              <p className="text-xs text-muted">Account number</p>
              <p className="font-mono font-bold text-ink">{result.accountNumber}</p>
            </div>
            <div className="bg-slate-50 p-3 rounded-lg">
              <p className="text-xs text-muted">Account name</p>
              <p className="font-medium text-ink">{result.accountName}</p>
            </div>
            <div className="bg-slate-50 p-3 rounded-lg">
              <p className="text-xs text-muted">Bank / provider</p>
              <p className="font-medium text-ink">{bank?.bankName ?? result.bankCode} · {result.provider}</p>
            </div>
            <div className="bg-slate-50 p-3 rounded-lg">
              <p className="text-xs text-muted">Status</p>
              <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                result.status === 'verified' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
              }`}>{result.status}</span>
            </div>
            <div className="bg-slate-50 p-3 rounded-lg">
              <p className="text-xs text-muted">Reference</p>
              <p className="font-mono text-xs text-ink">{result.verificationReference ?? '—'}</p>
            </div>
            <div className="bg-slate-50 p-3 rounded-lg">
              <p className="text-xs text-muted">Borrower name</p>
              <p className="font-medium text-ink">{result.borrowerName ?? '—'}</p>
            </div>
          </div>

          <div className="mt-5 rounded-lg p-4 border">
            <div className="flex items-center gap-3 mb-2">
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                result.nameMatch ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
              }`}>
                {result.nameMatch ? 'Name matches' : 'Name mismatch'}
              </span>
              {!result.nameMatch && (
                <span className="text-xs font-medium text-red-800">Flagged for manual review</span>
              )}
            </div>
            <p className="text-sm text-muted">
              {result.nameMatch
                ? "The account-holder name matches the borrower's registered name."
                : "The account-holder name does not match the borrower's registered name. Do not disburse to this account until the mismatch is resolved by a reviewer."}
            </p>
          </div>
        </section>
      )}
    </div>
  )
}
