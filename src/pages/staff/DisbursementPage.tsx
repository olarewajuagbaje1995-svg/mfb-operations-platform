// src/pages/staff/DisbursementPage.tsx
// Disbursement management page (staff portal).
//
// Lists an organisation's disbursements and supports the maker-checker
// workflow: a maker initiates a disbursement (status awaiting_approval), a
// checker approves or rejects it (maker_id <> checker_id enforced), and the
// disbursement is transitioned through processing / settled / failed / reversed.
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '@/features/auth/useAuth'
import { supabase } from '@/lib/supabase'
import {
  initiateDisbursement,
  decideDisbursement,
  transitionDisbursementStatus,
} from '@/services/banking/disbursementService'
import { Alert } from '@/components/feedback'
import { Button } from '@/components/Button'
import { formatNaira, formatDate } from '@/utils/format'
import { isValidBankCode, findBankByCode } from '@/services/banking/bankDirectory'

type Disbursement = {
  id: string
  reference: string
  application_id: string
  amount_kobo: number
  currency: string
  provider: string
  status: string
  maker_id: string
  checker_id: string | null
  approved_at: string | null
  rejection_reason: string | null
  provider_reference: string | null
  failure_reason: string | null
  attempt_count: number
  created_at: string
  beneficiary_bank_code: string | null
  beneficiary_account_number: string | null
  beneficiary_account_name: string | null
  // Payout verification snapshot of the linked application.
  payout_account_verified: boolean | null
  payout_account_number: string | null
  payout_account_name: string | null
  payout_bank_code: string | null
}

const STATUS_COLOURS: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-600',
  pending_validation: 'bg-blue-100 text-blue-800',
  awaiting_approval: 'bg-orange-100 text-orange-800',
  approved: 'bg-emerald-100 text-emerald-800',
  processing: 'bg-sky-100 text-sky-800',
  settled: 'bg-green-100 text-green-800',
  failed: 'bg-red-100 text-red-800',
  reversed: 'bg-amber-100 text-amber-800',
  rejected: 'bg-red-100 text-red-800',
  requires_investigation: 'bg-purple-100 text-purple-800',
}

export default function DisbursementPage() {
  const { activeOrg, user } = useAuth()
  const navigate = useNavigate()

  const [disbursements, setDisbursements] = useState<Disbursement[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Initiate form state (maker)
  const [initLoading, setInitLoading] = useState(false)
  const [initError, setInitError] = useState<string | null>(null)
  const [applicationId, setApplicationId] = useState('')
  const [amountKobo, setAmountKobo] = useState('')
  // Default to mock/sandbox when no external transfer API key is configured
  // (VITE_DISBURSEMENT_MODE ?? 'test'); live providers can be selected later.
  const DISBURSEMENT_MODE = (import.meta.env.VITE_DISBURSEMENT_MODE ?? 'test') as 'test' | 'live'
  const [provider, setProvider] = useState(DISBURSEMENT_MODE === 'test' ? 'mock' : 'paystack')
  const [beneficiaryBank, setBeneficiaryBank] = useState('')
  const [beneficiaryAccount, setBeneficiaryAccount] = useState('')
  const [beneficiaryName, setBeneficiaryName] = useState('')
  const [destinationAccountName, setDestinationAccountName] = useState('')
  const [idempotencyKey, setIdempotencyKey] = useState('')

  // Payout details correction (loan officer) — allows updating unverified
  // bank details on the linked application before the checker's gate runs.
  const [updateApplicationId, setUpdateApplicationId] = useState('')
  const [updateBank, setUpdateBank] = useState('')
  const [updateAccount, setUpdateAccount] = useState('')
  const [updateName, setUpdateName] = useState('')
  const [updateLoading, setUpdateLoading] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)

  useEffect(() => {
    loadDisbursements()
  }, [activeOrg?.orgId])

  async function loadDisbursements() {
    if (!activeOrg) return
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('disbursements')
        .select(
          '*, loan_applications(payout_account_verified, payout_account_number, payout_account_name, payout_bank_code)'
        )
        .eq('org_id', activeOrg.orgId)
        .order('created_at', { ascending: false })
      if (error) throw error
      setDisbursements(
        (data ?? []).map((row: any) => ({
          ...row,
          payout_account_verified: row.loan_applications?.payout_account_verified ?? null,
          payout_account_number: row.loan_applications?.payout_account_number ?? null,
          payout_account_name: row.loan_applications?.payout_account_name ?? null,
          payout_bank_code: row.loan_applications?.payout_bank_code ?? null,
        }))
      )
    } catch (err: any) {
      setError(err.message || 'Failed to load disbursements.')
    } finally {
      setLoading(false)
    }
  }

  async function handleInitiate(event: React.FormEvent) {
    event.preventDefault()
    if (!activeOrg || !user) {
      setInitError('No active session or organisation.')
      return
    }
    if (!amountKobo || Number(amountKobo) <= 0) {
      setInitError('Amount must be positive.')
      return
    }
    if (!idempotencyKey) {
      setInitError('Idempotency key is required.')
      return
    }

    setInitLoading(true)
    setInitError(null)
    try {
      await initiateDisbursement(
        {
          orgId: activeOrg.orgId,
          applicationId: applicationId || 'manual',
          amountKobo: Number(amountKobo),
          provider,
          beneficiaryBankCode: beneficiaryBank,
          beneficiaryAccountNumber: beneficiaryAccount,
          beneficiaryAccountName: beneficiaryName,
          destinationAccountName,
          idempotencyKey,
        },
        user.id,
      )
      // Reset form and refresh list.
      setApplicationId('')
      setAmountKobo('')
      setBeneficiaryBank('')
      setBeneficiaryAccount('')
      setBeneficiaryName('')
      setDestinationAccountName('')
      setIdempotencyKey('')
      await loadDisbursements()
    } catch (err: any) {
      setInitError(err.message || 'Failed to initiate disbursement.')
    } finally {
      setInitLoading(false)
    }
  }

  async function handleDecide(id: string, decision: 'approve' | 'reject', reason: string) {
    if (!user) return

    // Pre-disbursement hard gate: a checker may only approve when the linked
    // application's payout account is verified and bank code, account number
    // and account name are all present. Unverified accounts cannot be paid out.
    if (decision === 'approve') {
      const { data: disbursement, error: fetchError } = await supabase
        .from('disbursements')
        .select('application_id')
        .eq('id', id)
        .maybeSingle()
      if (fetchError || !disbursement) {
        setError('Unable to locate the disbursement.')
        return
      }
      const { data: application, error: appError } = await supabase
        .from('loan_applications')
        .select('payout_account_verified, payout_bank_code, payout_account_number, payout_account_name')
        .eq('id', disbursement.application_id)
        .maybeSingle()
      if (appError || !application) {
        setError('Linked application not found.')
        return
      }
      const payoutVerified =
        application.payout_account_verified === true &&
        !!application.payout_bank_code &&
        !!application.payout_account_number &&
        !!application.payout_account_name
      if (!payoutVerified) {
        setError(
          'Cannot approve: payout bank account is not verified. Confirm the bank, account number and account name are present and verified before disbursement.'
        )
        return
      }
    }

    try {
      await decideDisbursement(id, decision, reason, user.id)
      await loadDisbursements()
    } catch (err: any) {
      setError(err.message || `Failed to ${decision} disbursement.`)
    }
  }

  async function handleTransition(id: string, toStatus: string) {
    if (!user) return
    const reason = window.prompt(`Reason for transitioning to ${toStatus}:`)
    if (reason === null) return
    try {
      await transitionDisbursementStatus(id, toStatus as any, null, reason || null)
      await loadDisbursements()
    } catch (err: any) {
      setError(err.message || `Failed to transition to ${toStatus}.`)
    }
  }

  async function handleUpdatePayout(event: React.FormEvent) {
    event.preventDefault()
    if (!activeOrg || !user) {
      setUpdateError('No active session or organisation.')
      return
    }
    if (!updateApplicationId) {
      setUpdateError('Application ID is required.')
      return
    }
    if (!updateBank || !isValidBankCode(updateBank)) {
      setUpdateError('Please select a valid payout bank.')
      return
    }
    if (!/^\d{10}$/.test(updateAccount)) {
      setUpdateError('Account number must be exactly 10 digits.')
      return
    }
    if (!updateName.trim()) {
      setUpdateError('Account name is required.')
      return
    }

    setUpdateLoading(true)
    setUpdateError(null)
    try {
      const { error } = await supabase
        .from('loan_applications')
        .update({
          payout_bank_code: updateBank,
          payout_account_number: updateAccount,
          payout_account_name: updateName.trim(),
          // Re-verification is required after any edit to unverified details.
          payout_account_verified: false,
          payout_verified_at: null,
        })
        .eq('id', updateApplicationId)
        .eq('org_id', activeOrg.orgId)
      if (error) throw error

      setUpdateApplicationId('')
      setUpdateBank('')
      setUpdateAccount('')
      setUpdateName('')
      await loadDisbursements()
    } catch (err: any) {
      setUpdateError(err.message || 'Failed to update payout details.')
    } finally {
      setUpdateLoading(false)
    }
  }

  const canDecide = (d: Disbursement) => d.status === 'awaiting_approval'
  const canTransition = (d: Disbursement) =>
    ['approved', 'processing'].includes(d.status)

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold text-navy-900">Disbursements</h1>
          <p className="mt-1 text-sm text-muted">
            Maker-checker disbursement workflow. Amounts are stored in kobo.
          </p>
        </div>
        {activeOrg && (
          <Button variant="primary" onClick={() => document.getElementById('initiate')?.scrollIntoView()}>
            Initiate disbursement
          </Button>
        )}
      </div>

      {error && <Alert tone="error">{error}</Alert>}

      {loading ? (
        <div className="flex items-center justify-center py-10 text-muted">Loading disbursements…</div>
      ) : (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 p-4">
            <h2 className="text-sm font-bold text-navy-900 uppercase tracking-wider">
              Disbursement register
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="p-3 font-mono">Reference</th>
                  <th className="p-3">Application</th>
                  <th className="p-3 text-right">Amount</th>
                  <th className="p-3">Provider</th>
                  <th className="p-3">Payout account</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {disbursements.map((d) => (
                  <tr key={d.id} className="border-b border-slate-100">
                    <td className="p-3 font-mono text-xs text-navy-900">{d.reference}</td>
                    <td className="p-3 text-xs text-ink">{d.application_id}</td>
                    <td className="p-3 text-right font-mono text-xs text-ink">
                      {formatNaira(d.amount_kobo)}
                    </td>
                    <td className="p-3 text-xs text-muted">{d.provider}</td>
                    <td className="p-3 text-xs text-ink">
                      {d.payout_account_number ? (
                        <>
                          <div className="font-mono">{`****${String(d.payout_account_number).slice(-4)}`}</div>
                          {d.payout_bank_code && (
                            <div className="text-[10px] text-muted">{findBankByCode(d.payout_bank_code)?.bankName ?? d.payout_bank_code}</div>
                          )}
                        </>
                      ) : (
                        <span className="text-muted">Not set</span>
                      )}
                    </td>
                    <td className="p-3">
                      <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_COLOURS[d.status] ?? 'bg-slate-100 text-slate-600'}`}>
                        {d.status}
                      </span>
                    </td>
                    <td className="p-3 text-right">
                      {canDecide(d) && (
                        <>
                          <Button
                            variant="secondary"
                            onClick={() =>
                              handleDecide(d.id, 'approve', 'Approved by checker')
                            }
                            className="mr-2"
                          >
                            Approve
                          </Button>
                          <Button variant="danger"  onClick={() => handleDecide(d.id, 'reject', 'Rejected by checker')}>
                            Reject
                          </Button>
                          {(!d.payout_account_verified ||
                            !d.payout_account_number ||
                            !d.payout_account_name) && (
                            <Button
                              variant="ghost"
                              onClick={() => {
                                setUpdateApplicationId(d.application_id)
                                setUpdateBank(d.payout_bank_code ?? '')
                                setUpdateAccount(d.payout_account_number ?? '')
                                setUpdateName(d.payout_account_name ?? '')
                              }}
                              className="mr-2"
                              title="Edit unverified payout details"
                            >
                              Edit payout
                            </Button>
                          )}
                        </>
                      )}
                      {canTransition(d) && (
                        <Button variant="ghost"  onClick={() => handleTransition(d.id, 'processing')}>
                          Processing
                        </Button>
                      )}
                      {d.status === 'processing' && (
                        <>
                          <Button variant="secondary"  onClick={() => handleTransition(d.id, 'settled')} className="mr-2">
                            Settled
                          </Button>
                          <Button variant="danger"  onClick={() => handleTransition(d.id, 'failed')}>
                            Failed
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {disbursements.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-4 text-center text-muted">
                      No disbursements found for this organisation.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Initiate form (maker) */}
      <section id="initiate" className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
        <h2 className="text-lg font-bold text-navy-900">Initiate disbursement (maker)</h2>
        <p className="text-sm text-muted">
          Creates a disbursement in awaiting_approval status. A different staff
          member (checker) must approve or reject it.
        </p>

        {initError && <Alert tone="error">{initError}</Alert>}

        <form onSubmit={handleInitiate} className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Application</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={applicationId}
              onChange={(e) => setApplicationId(e.target.value)}
              placeholder="app-..."
            />
          </div>
          <div className="col-span-2 sm:col-span-1">
            <label className="block text-xs font-medium text-slate-600 mb-1">Amount (kobo)</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              type="number"
              value={amountKobo}
              onChange={(e) => setAmountKobo(e.target.value)}
              placeholder="5000000"
            />
          </div>
          <div className="col-span-2 sm:col-span-1">
            <label className="block text-xs font-medium text-slate-600 mb-1">Provider</label>
            <select
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              <option value="mock">Mock (sandbox)</option>
              <option value="paystack">Paystack</option>
              <option value="flutterwave">Flutterwave</option>
              <option value="monnify">Monnify</option>
            </select>
          </div>
          <div className="col-span-4 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Beneficiary bank code</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              value={beneficiaryBank}
              onChange={(e) => setBeneficiaryBank(e.target.value)}
              placeholder="057"
            />
          </div>
          <div className="col-span-4 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Beneficiary account number</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              value={beneficiaryAccount}
              onChange={(e) => setBeneficiaryAccount(e.target.value)}
              placeholder="0012345678"
            />
          </div>
          <div className="col-span-4 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Beneficiary account name</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={beneficiaryName}
              onChange={(e) => setBeneficiaryName(e.target.value)}
              placeholder="Adebayo Ogunlesi"
            />
          </div>
          <div className="col-span-4 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Destination account name</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={destinationAccountName}
              onChange={(e) => setDestinationAccountName(e.target.value)}
              placeholder="Adebayo Ogunlesi"
            />
          </div>
          <div className="col-span-4 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Idempotency key</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              value={idempotencyKey}
              onChange={(e) => setIdempotencyKey(e.target.value)}
              placeholder="disb-2024-0001"
            />
          </div>
          <div className="col-span-4">
            <Button variant="primary" loading={initLoading} disabled={initLoading}>
              Initiate disbursement
            </Button>
          </div>
        </form>

        <p className="text-xs text-muted">
          The same idempotency key must never be reused for a different
          disbursement; replaying a key returns the original request.
        </p>
      </section>

      {/* Correct unverified payout details (loan officer / verified borrower path via customers table) */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
        <h2 className="text-lg font-bold text-navy-900">Correct payout details</h2>
        <p className="text-sm text-muted">
          Updates unverified payout bank details on the linked application. Any
          edit clears the verification flag, so the account must be re-verified
          before the pre-disbursement gate allows approval.
        </p>

        {updateError && <Alert tone="error">{updateError}</Alert>}

        <form onSubmit={handleUpdatePayout} className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <div className="col-span-4 sm:col-span-1">
            <label className="block text-xs font-medium text-slate-600 mb-1">Application ID</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              value={updateApplicationId}
              onChange={(e) => setUpdateApplicationId(e.target.value)}
              placeholder="app-..."
            />
          </div>
          <div className="col-span-4 sm:col-span-1">
            <label className="block text-xs font-medium text-slate-600 mb-1">Payout bank code</label>
            <select
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              value={updateBank}
              onChange={(e) => setUpdateBank(e.target.value)}
            >
              <option value="">Select a bank</option>
            </select>
          </div>
          <div className="col-span-4 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Account number (NUBAN)</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-mono focus:outline-none focus:border-brand-600"
              type="tel"
              maxLength={10}
              value={updateAccount}
              onChange={(e) => setUpdateAccount(e.target.value)}
              placeholder="0012345678"
            />
          </div>
          <div className="col-span-4 sm:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Account name</label>
            <input
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              value={updateName}
              onChange={(e) => setUpdateName(e.target.value)}
              placeholder="Adebayo Ogunlesi"
            />
          </div>
          <div className="col-span-4">
            <Button variant="primary" loading={updateLoading} disabled={updateLoading}>
              Update payout details
            </Button>
          </div>
        </form>
      </section>
    </div>
  )
}

function awaiting_approval_label(): string {
  return 'awaiting_approval'
}
