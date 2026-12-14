// src/pages/staff/ReportsOverviewPage.tsx
// Reports & Analytics page: executive KPI cards, report views with filters,
// and CSV / printable HTML export actions.
//
// All report data is queried server-side via security-definer RPCs
// (0007_reports_and_analytics.sql); the frontend never trusts calculated
// balances. Every export is logged in report_generation_logs + audit_logs.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '@/features/auth/useAuth'
import {
  getPortfolioSummaryReport,
  getDisbursementReport,
  getRepaymentCollectionReport,
  getArrearsParAgingReport,
  getFinancialStatementSummary,
  getOfficerBranchPerformanceReport,
  logReportGeneration,
  exportToCSV,
  exportToHTML,
  type PortfolioSummaryReport,
  type DisbursementReportRow,
  type RepaymentCollectionReportRow,
  type ParAgingBucket,
  type FinancialStatementRow,
  type OfficerPerformanceRow,
} from '@/services/reports/reportsService'
import { Alert, EmptyState, Spinner } from '@/components/feedback'
import { Button } from '@/components/Button'
import { DataTable } from '@/components/DataTable'
import { formatNaira, formatNairaFromKobo, formatOfficerName, formatDate } from '@/utils/format'
import SectionGuide from '@/components/SectionGuide'

type ReportType =
  | 'portfolio'
  | 'disbursement'
  | 'repayment'
  | 'arrears'
  | 'financial'
  | 'performance'

const REPORT_TYPES: Record<ReportType, { label: string; description: string }> = {
  portfolio: { label: 'Portfolio Summary', description: 'Active loans, outstanding principal, PAR buckets and collection efficiency.' },
  disbursement: { label: 'Disbursement Report', description: 'Per-disbursement rows with maker, checker and loan status.' },
  repayment: { label: 'Repayment Collection Report', description: 'Per-repayment rows with allocation breakdown.' },
  arrears: { label: 'Arrears / PAR Aging', description: 'PAR 1-30 / 31-60 / 61-90 / 90+ aging as of a date.' },
  financial: { label: 'Financial Statement Summary', description: 'Trial balance / ledger balances reconciled to posted journal entries.' },
  performance: { label: 'Officer / Branch Performance', description: 'Per-officer loans, collections and PAR 90+.' },
}

export default function ReportsOverviewPage() {
  const { activeOrg, user } = useAuth()
  const orgId = activeOrg?.orgId ?? null

  const [reportType, setReportType] = useState<ReportType>('portfolio')
  const [dateFrom, setDateFrom] = useState<string>('')
  const [dateTo, setDateTo] = useState<string>('')
  const [asOfDate, setAsOfDate] = useState<string>('')
  const [filterValue, setFilterValue] = useState<string>('') // product / officer / status / maker
  const [filterLabel, setFilterLabel] = useState<string>('')

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Report results
  const [portfolio, setPortfolio] = useState<PortfolioSummaryReport | null>(null)
  const [disbursements, setDisbursements] = useState<DisbursementReportRow[]>([])
  const [repayments, setRepayments] = useState<RepaymentCollectionReportRow[]>([])
  const [arrears, setArrears] = useState<ParAgingBucket[]>([])
  const [financial, setFinancial] = useState<FinancialStatementRow[]>([])
  const [performance, setPerformance] = useState<OfficerPerformanceRow[]>([])

  const today = new Date().toISOString().slice(0, 10)
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

  // Default filters: last 30 days.
  useEffect(() => {
    if (!dateFrom) setDateFrom(thirtyDaysAgo)
    if (!dateTo) setDateTo(today)
    if (!asOfDate) setAsOfDate(today)
  }, [])

  const load = useCallback(async () => {
    if (!orgId || !user) return
    setLoading(true)
    setError(null)
    try {
      const paramsBase = {
        orgId,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        asOfDate: asOfDate || undefined,
        officerId: filterValue || undefined,
        status: filterValue || undefined,
        makerId: filterValue || undefined,
      }

      if (reportType === 'portfolio') {
        const result = await getPortfolioSummaryReport({
          orgId,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          productId: filterValue || undefined,
          officerId: filterValue || undefined,
          status: filterValue || undefined,
        })
        setPortfolio(result)
      } else if (reportType === 'disbursement') {
        const result = await getDisbursementReport({
          orgId,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          status: filterValue || undefined,
          makerId: filterValue || undefined,
        })
        setDisbursements(result)
      } else if (reportType === 'repayment') {
        const result = await getRepaymentCollectionReport({
          orgId,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          status: filterValue || undefined,
          officerId: filterValue || undefined,
        })
        setRepayments(result)
      } else if (reportType === 'arrears') {
        const result = await getArrearsParAgingReport({
          orgId,
          asOfDate: asOfDate || undefined,
        })
        setArrears(result)
      } else if (reportType === 'financial') {
        const result = await getFinancialStatementSummary({
          orgId,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
        })
        setFinancial(result)
      } else if (reportType === 'performance') {
        const result = await getOfficerBranchPerformanceReport({
          orgId,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          officerId: filterValue || undefined,
        })
        setPerformance(result)
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load report.')
    } finally {
      setLoading(false)
    }
  }, [
    orgId, user, reportType, dateFrom, dateTo, asOfDate, filterValue,
  ])

  useEffect(() => {
    load()
  }, [load])

  // -------------------------------------------------------------------------
  // Export handlers — log every export in report_generation_logs + audit_logs
  // -------------------------------------------------------------------------
  const handleExportCsv = useCallback(async () => {
    if (!orgId || !user) return
    setError(null)
    try {
      let filename = `${reportType}-report.csv`
      let content = ''

      if (reportType === 'portfolio') {
        filename = 'portfolio-summary-report.csv'
        content = exportToCSV(
          [portfolio].filter(Boolean) as any,
          [
            { key: 'activeLoans', header: 'Active Loans' },
            { key: 'totalOutstandingPrincipalKobo', header: 'Outstanding Principal (kobo)' },
            { key: 'totalDisbursedKobo', header: 'Disbursed (kobo)' },
            { key: 'totalCollectedKobo', header: 'Collected (kobo)' },
            { key: 'par1_30Kobo', header: 'PAR 1-30 (kobo)' },
            { key: 'par31_60Kobo', header: 'PAR 31-60 (kobo)' },
            { key: 'par61_90Kobo', header: 'PAR 61-90 (kobo)' },
            { key: 'par90PlusKobo', header: 'PAR 90+ (kobo)' },
            { key: 'collectionEfficiencyPct', header: 'Collection Efficiency (%)' },
          ],
          filename
        )
      } else if (reportType === 'disbursement') {
        filename = 'disbursement-report.csv'
        content = exportToCSV(disbursements, [
          { key: 'disbursementRef', header: 'Disbursement Ref' },
          { key: 'loanRef', header: 'Loan Ref' },
          { key: 'amountKobo', header: 'Amount (kobo)' },
          { key: 'disbursementDate', header: 'Date' },
          { key: 'method', header: 'Method' },
          { key: 'disbursementStatus', header: 'Status' },
          { key: 'makerId', header: 'Maker' },
          { key: 'checkerId', header: 'Checker' },
          { key: 'loanStatus', header: 'Loan Status' },
        ], filename)
      } else if (reportType === 'repayment') {
        filename = 'repayment-collection-report.csv'
        content = exportToCSV(repayments, [
          { key: 'repaymentRef', header: 'Repayment Ref' },
          { key: 'loanRef', header: 'Loan Ref' },
          { key: 'paymentDate', header: 'Date' },
          { key: 'amountKobo', header: 'Amount (kobo)' },
          { key: 'method', header: 'Method' },
          { key: 'repaymentStatus', header: 'Status' },
          { key: 'recordedBy', header: 'Recorded By' },
          { key: 'principalPaidKobo', header: 'Principal Paid (kobo)' },
          { key: 'interestPaidKobo', header: 'Interest Paid (kobo)' },
          { key: 'feePaidKobo', header: 'Fee Paid (kobo)' },
        ], filename)
      } else if (reportType === 'arrears') {
        filename = 'arrears-par-aging-report.csv'
        content = exportToCSV(arrears, [
          { key: 'bucket', header: 'PAR Bucket' },
          { key: 'loanCount', header: 'Loan Count' },
          { key: 'outstandingPrincipalKobo', header: 'Outstanding Principal (kobo)' },
        ], filename)
      } else if (reportType === 'financial') {
        filename = 'financial-statement-summary.csv'
        content = exportToCSV(financial, [
          { key: 'accountCode', header: 'Account Code' },
          { key: 'accountName', header: 'Account Name' },
          { key: 'accountType', header: 'Account Type' },
          { key: 'totalDebitKobo', header: 'Debit (kobo)' },
          { key: 'totalCreditKobo', header: 'Credit (kobo)' },
          { key: 'balanceKobo', header: 'Balance (kobo)' },
        ], filename)
      } else if (reportType === 'performance') {
        filename = 'officer-performance-report.csv'
        content = exportToCSV(performance, [
          { key: 'officerId', header: 'Officer ID' },
          { key: 'officerName', header: 'Officer' },
          { key: 'activeLoans', header: 'Active Loans' },
          { key: 'totalOutstandingPrincipalKobo', header: 'Outstanding Principal (kobo)' },
          { key: 'totalCollectedKobo', header: 'Collected (kobo)' },
          { key: 'par90PlusKobo', header: 'PAR 90+ (kobo)' },
        ], filename)
      }

      await logReportGeneration({
        orgId,
        reportType,
        parameters: {
          dateFrom,
          dateTo,
          asOfDate,
          filter: filterValue,
          exportedAt: new Date().toISOString(),
        },
        status: 'generated',
      })
    } catch (err: any) {
      setError(err.message || 'CSV export failed.')
    }
  }, [orgId, user, reportType, portfolio, disbursements, repayments, arrears, financial, performance, dateFrom, dateTo, asOfDate, filterValue])

  const handleExportHtml = useCallback(async () => {
    if (!orgId || !user) return
    setError(null)
    try {
      const info = REPORT_TYPES[reportType]
      let title = info.label
      let columns: any[] = []
      let rows: any[] = []

      if (reportType === 'portfolio') {
        rows = [portfolio].filter(Boolean) as any
        columns = [
          { key: 'activeLoans', header: 'Active Loans' },
          { key: 'totalOutstandingPrincipalKobo', header: 'Outstanding Principal (kobo)' },
          { key: 'totalDisbursedKobo', header: 'Disbursed (kobo)' },
          { key: 'totalCollectedKobo', header: 'Collected (kobo)' },
          { key: 'par1_30Kobo', header: 'PAR 1-30 (kobo)' },
          { key: 'par31_60Kobo', header: 'PAR 31-60 (kobo)' },
          { key: 'par61_90Kobo', header: 'PAR 61-90 (kobo)' },
          { key: 'par90PlusKobo', header: 'PAR 90+ (kobo)' },
          { key: 'collectionEfficiencyPct', header: 'Collection Efficiency (%)' },
        ]
      } else if (reportType === 'disbursement') {
        rows = disbursements
        columns = [
          { key: 'disbursementRef', header: 'Disbursement Ref' },
          { key: 'loanRef', header: 'Loan Ref' },
          { key: 'amountKobo', header: 'Amount (kobo)' },
          { key: 'disbursementDate', header: 'Date' },
          { key: 'method', header: 'Method' },
          { key: 'disbursementStatus', header: 'Status' },
        ]
      } else if (reportType === 'repayment') {
        rows = repayments
        columns = [
          { key: 'repaymentRef', header: 'Repayment Ref' },
          { key: 'loanRef', header: 'Loan Ref' },
          { key: 'paymentDate', header: 'Date' },
          { key: 'amountKobo', header: 'Amount (kobo)' },
          { key: 'method', header: 'Method' },
          { key: 'repaymentStatus', header: 'Status' },
        ]
      } else if (reportType === 'arrears') {
        rows = arrears
        columns = [
          { key: 'bucket', header: 'PAR Bucket' },
          { key: 'loanCount', header: 'Loan Count' },
          { key: 'outstandingPrincipalKobo', header: 'Outstanding Principal (kobo)' },
        ]
      } else if (reportType === 'financial') {
        rows = financial
        columns = [
          { key: 'accountCode', header: 'Account Code' },
          { key: 'accountName', header: 'Account Name' },
          { key: 'accountType', header: 'Account Type' },
          { key: 'totalDebitKobo', header: 'Debit (kobo)' },
          { key: 'totalCreditKobo', header: 'Credit (kobo)' },
          { key: 'balanceKobo', header: 'Balance (kobo)' },
        ]
      } else if (reportType === 'performance') {
        rows = performance
        columns = [
          { key: 'officerId', header: 'Officer ID' },
          { key: 'officerName', header: 'Officer' },
          { key: 'activeLoans', header: 'Active Loans' },
          { key: 'totalOutstandingPrincipalKobo', header: 'Outstanding Principal (kobo)' },
          { key: 'totalCollectedKobo', header: 'Collected (kobo)' },
          { key: 'par90PlusKobo', header: 'PAR 90+ (kobo)' },
        ]
      }

      const html = exportToHTML(rows, columns, title, user?.email ?? user?.id ?? '—')

      // Render the printable HTML in a modal for copy / browser print.
      // The hosted app can open this in a new window for window.print();
      // the artifact viewer renders it inline.
      dispatchEvent(
        new CustomEvent('mfb:report-html-ready', { detail: { html, title } })
      )
      await logReportGeneration({
        orgId,
        reportType,
        parameters: {
          dateFrom,
          dateTo,
          asOfDate,
          filter: filterValue,
          format: 'html',
          exportedAt: new Date().toISOString(),
        },
        status: 'generated',
      })
    } catch (err: any) {
      setError(err.message || 'HTML export failed.')
    }
  }, [orgId, user, reportType, portfolio, disbursements, repayments, arrears, financial, performance, dateFrom, dateTo, asOfDate, filterValue])

  // -------------------------------------------------------------------------
  // Derived display data
  // -------------------------------------------------------------------------
  const info = REPORT_TYPES[reportType]

  const kpiCards = useMemo(() => {
    if (reportType !== 'portfolio' || !portfolio) return []
    const p = portfolio
    return [
      {
        label: 'Active Loans',
        value: p.activeLoans,
        sub: 'loan accounts in active status',
        tone: 'info' as const,
      },
      {
        label: 'Outstanding Principal',
        value: formatNairaFromKobo(p.totalOutstandingPrincipalKobo),
        sub: `Disbursed ${formatNairaFromKobo(p.totalDisbursedKobo)}`,
        tone: 'info' as const,
      },
      {
        label: 'Collected Repayments',
        value: formatNairaFromKobo(p.totalCollectedKobo),
        sub: `Efficiency ${p.collectionEfficiencyPct}%`,
        tone: p.collectionEfficiencyPct >= 80 ? 'success' : 'warning' as const,
      },
      {
        label: 'PAR 1-30',
        value: formatNairaFromKobo(p.par1_30Kobo),
        sub: '1–30 days overdue',
        tone: p.par1_30Kobo > 0 ? 'warning' : 'info' as const,
      },
      {
        label: 'PAR 31-60',
        value: formatNairaFromKobo(p.par31_60Kobo),
        sub: '31–60 days overdue',
        tone: p.par31_60Kobo > 0 ? 'warning' : 'info' as const,
      },
      {
        label: 'PAR 61-90',
        value: formatNairaFromKobo(p.par61_90Kobo),
        sub: '61–90 days overdue',
        tone: p.par61_90Kobo > 0 ? 'warning' : 'info' as const,
      },
      {
        label: 'PAR 90+',
        value: formatNairaFromKobo(p.par90PlusKobo),
        sub: '90+ days overdue',
        tone: p.par90PlusKobo > 0 ? 'error' : 'info' as const,
      },
    ]
  }, [reportType, portfolio])

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------
  if (loading)
    return (
      <div className="flex items-center justify-center py-20 text-muted">
        <Spinner label="Loading report…" />
      </div>
    )

  if (!orgId)
    return (
      <div className="py-20 text-center text-muted">
        No organisation selected. Switch organisations to view reports.
      </div>
    )

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-navy-900">Reports & Analytics</h1>
        <p className="mt-1 text-sm text-muted">
          All figures are queried server-side from the ledger, loan, disbursement
          and repayment tables. Every export is logged for audit.
        </p>
      </div>

      <SectionGuide
        sections={[
          {
            title: 'Reports & Analytics — Executive Reporting',
            description:
              'Server-side reports over the ledger, loan, disbursement and repayment tables, with CSV / printable HTML export and full audit logging.',
            items: [
              'Portfolio Summary: active loans, outstanding principal, disbursed/collected volumes, PAR 1-30/31-60/61-90/90+ buckets and collection efficiency.',
              'Disbursement Report: per-disbursement rows with maker, checker and loan status.',
              'Repayment Collection Report: per-repayment rows with allocation breakdown (principal/interest/fee).',
              'Arrears / PAR Aging: PAR buckets as of a selected date.',
              'Financial Statement Summary: trial-balance / ledger balances reconciled to posted journal entries.',
              'Officer / Branch Performance: per-officer loans, collections and PAR 90+.',
              'Every export (CSV or HTML/print) is logged in report_generation_logs and audit_logs.',
            ],
          },
        ]}
      />

      {error && <Alert tone="error">{error}</Alert>}

      {!activeOrg && (
        <Alert tone="info">
          No organisation selected. Select an organisation to view reports.
        </Alert>
      )}

      {/* Report type + filters */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="flex flex-col gap-2">
            <label className="text-xs font-medium text-slate-600 uppercase tracking-wider">Report type</label>
            <div className="flex gap-2 sm:gap-3 wrap">
              {Object.entries(REPORT_TYPES).map(([key, info]) => (
                <Button
                  key={key}
                  variant={reportType === key ? 'primary' : 'secondary'}
                  onClick={() => setReportType(key as ReportType)}
                >
                  {info.label}
                </Button>
              ))}
            </div>
            <p className="text-xs text-muted">{info.description}</p>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
            <div className="flex items-end gap-2">
              <label className="text-xs font-medium text-slate-600">From</label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              />
            </div>
            <div className="flex items-end gap-2">
              <label className="text-xs font-medium text-slate-600">To</label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              />
            </div>
            <div className="flex items-end gap-2">
              <label className="text-xs font-medium text-slate-600">{filterLabel || 'Filter'}</label>
              <input
                type="text"
                value={filterValue}
                onChange={(e) => setFilterValue(e.target.value)}
                placeholder={filterLabel || 'Product / officer / status / maker'}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
              />
            </div>
            {reportType === 'arrears' && (
              <div className="flex items-end gap-2">
                <label className="text-xs font-medium text-slate-600">As of date</label>
                <input
                  type="date"
                  value={asOfDate}
                  onChange={(e) => setAsOfDate(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:border-brand-600"
                />
              </div>
            )}
          </div>
        </div>
      </section>

      {/* KPI cards (portfolio only) */}
      {reportType === 'portfolio' && kpiCards.length > 0 && (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {kpiCards.map((card, i) => (
            <div key={i} className={`rounded-lg border p-4 ${card.tone === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : card.tone === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-900' : card.tone === 'error' ? 'border-red-200 bg-red-50 text-red-900' : 'border-blue-200 bg-blue-50 text-blue-900'}`}>
              <p className="text-xs font-medium text-muted uppercase tracking-wider">{card.label}</p>
              <p className="mt-1 font-mono font-bold text-ink">{card.value}</p>
              <p className="mt-1 text-xs text-muted">{card.sub}</p>
            </div>
          ))}
        </section>
      )}

      {/* Results */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-navy-900">{info.label}</h2>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={handleExportCsv} disabled={loading}>
              Export CSV
            </Button>
            <Button variant="secondary" onClick={handleExportHtml} disabled={loading}>
              Export HTML / Print
            </Button>
          </div>
        </div>
        <div className="overflow-x-auto p-4">
          {reportType === 'portfolio' && portfolio ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">Active Loans</p>
                  <p className="mt-1 font-mono font-bold text-ink">{portfolio.activeLoans}</p>
                </div>
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">Outstanding Principal</p>
                  <p className="mt-1 font-mono font-bold text-ink">{formatNairaFromKobo(portfolio.totalOutstandingPrincipalKobo)}</p>
                </div>
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">Disbursed</p>
                  <p className="mt-1 font-mono font-bold text-ink">{formatNairaFromKobo(portfolio.totalDisbursedKobo)}</p>
                </div>
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">Collected</p>
                  <p className="mt-1 font-mono font-bold text-ink">{formatNairaFromKobo(portfolio.totalCollectedKobo)}</p>
                </div>
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">Collection Efficiency</p>
                  <p className="mt-1 font-mono font-bold text-ink">{portfolio.collectionEfficiencyPct}%</p>
                </div>
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">PAR 1-30</p>
                  <p className="mt-1 font-mono font-bold text-ink">{formatNairaFromKobo(portfolio.par1_30Kobo)}</p>
                </div>
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">PAR 31-60</p>
                  <p className="mt-1 font-mono font-bold text-ink">{formatNairaFromKobo(portfolio.par31_60Kobo)}</p>
                </div>
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">PAR 61-90</p>
                  <p className="mt-1 font-mono font-bold text-ink">{formatNairaFromKobo(portfolio.par61_90Kobo)}</p>
                </div>
                <div className="p-3 rounded-lg border border-line bg-slate-50">
                  <p className="text-xs font-medium text-muted">PAR 90+</p>
                  <p className="mt-1 font-mono font-bold text-ink">{formatNairaFromKobo(portfolio.par90PlusKobo)}</p>
                </div>
              </div>
            </div>
          ) : reportType === 'disbursement' ? (
            <DataTable
              columns={[
                { key: 'disbursementRef', header: 'Disbursement Ref', render: (r: DisbursementReportRow) => r.disbursementRef ?? '—' },
                { key: 'loanRef', header: 'Loan Ref', render: (r: DisbursementReportRow) => r.loanRef ?? '—' },
                { key: 'amountKobo', header: 'Amount', render: (r: DisbursementReportRow) => formatNairaFromKobo(r.amountKobo), className: 'text-right' },
                { key: 'disbursementDate', header: 'Date', render: (r: DisbursementReportRow) => formatDate(r.disbursementDate) },
                { key: 'method', header: 'Method', render: (r: DisbursementReportRow) => r.method ?? '—' },
                { key: 'disbursementStatus', header: 'Status', render: (r: DisbursementReportRow) => r.disbursementStatus ?? '—' },
                { key: 'makerId', header: 'Maker', render: (r: DisbursementReportRow) => formatOfficerName(r.makerId, user) },
                { key: 'checkerId', header: 'Checker', render: (r: DisbursementReportRow) => formatOfficerName(r.checkerId, user) },
                { key: 'loanStatus', header: 'Loan Status', render: (r: DisbursementReportRow) => r.loanStatus ?? '—' },
              ]}
              rows={disbursements}
              rowKey={(r: DisbursementReportRow) => r.disbursementRef ?? r.disbursementId}
              emptyTitle="No disbursements found"
              emptyDescription="Adjust the date range, status or maker filter, or no disbursements exist for this organisation."
            />
          ) : reportType === 'repayment' ? (
            <DataTable
              columns={[
                { key: 'repaymentRef', header: 'Repayment Ref', render: (r: RepaymentCollectionReportRow) => r.repaymentRef ?? '—' },
                { key: 'loanRef', header: 'Loan Ref', render: (r: RepaymentCollectionReportRow) => r.loanRef ?? '—' },
                { key: 'paymentDate', header: 'Date', render: (r: RepaymentCollectionReportRow) => formatDate(r.paymentDate) },
                { key: 'amountKobo', header: 'Amount', render: (r: RepaymentCollectionReportRow) => formatNairaFromKobo(r.amountKobo), className: 'text-right' },
                { key: 'method', header: 'Method', render: (r: RepaymentCollectionReportRow) => r.method ?? '—' },
                { key: 'repaymentStatus', header: 'Status', render: (r: RepaymentCollectionReportRow) => r.repaymentStatus ?? '—' },
                { key: 'recordedBy', header: 'Recorded By', render: (r: RepaymentCollectionReportRow) => formatOfficerName(r.recordedBy, user) },
                { key: 'principalPaidKobo', header: 'Principal', render: (r: RepaymentCollectionReportRow) => formatNairaFromKobo(r.principalPaidKobo), className: 'text-right' },
                { key: 'interestPaidKobo', header: 'Interest', render: (r: RepaymentCollectionReportRow) => formatNairaFromKobo(r.interestPaidKobo), className: 'text-right' },
                { key: 'feePaidKobo', header: 'Fee', render: (r: RepaymentCollectionReportRow) => formatNairaFromKobo(r.feePaidKobo), className: 'text-right' },
              ]}
              rows={repayments}
              rowKey={(r: RepaymentCollectionReportRow) => r.repaymentRef ?? r.repaymentId}
              emptyTitle="No repayments found"
              emptyDescription="Adjust the date range, status or officer filter, or no repayments exist for this organisation."
            />
          ) : reportType === 'arrears' ? (
            <DataTable
              columns={[
                { key: 'bucket', header: 'PAR Bucket', render: (r: ParAgingBucket) => r.bucket },
                { key: 'loanCount', header: 'Loan Count', render: (r: ParAgingBucket) => String(r.loanCount), className: 'text-right' },
                { key: 'outstandingPrincipalKobo', header: 'Outstanding Principal', render: (r: ParAgingBucket) => formatNairaFromKobo(r.outstandingPrincipalKobo), className: 'text-right' },
              ]}
              rows={arrears}
              rowKey={(r: ParAgingBucket) => r.bucket}
              emptyTitle="No arrears found"
              emptyDescription="No loans are in arrears as of the selected date, or no loan accounts exist for this organisation."
            />
          ) : reportType === 'financial' ? (
            <DataTable
              columns={[
                { key: 'accountCode', header: 'Account Code', render: (r: FinancialStatementRow) => r.accountCode },
                { key: 'accountName', header: 'Account Name', render: (r: FinancialStatementRow) => r.accountName },
                { key: 'accountType', header: 'Type', render: (r: FinancialStatementRow) => r.accountType },
                { key: 'totalDebitKobo', header: 'Debit', render: (r: FinancialStatementRow) => formatNairaFromKobo(r.totalDebitKobo), className: 'text-right' },
                { key: 'totalCreditKobo', header: 'Credit', render: (r: FinancialStatementRow) => formatNairaFromKobo(r.totalCreditKobo), className: 'text-right' },
                { key: 'balanceKobo', header: 'Balance', render: (r: FinancialStatementRow) => formatNairaFromKobo(r.balanceKobo), className: 'text-right' },
              ]}
              rows={financial}
              rowKey={(r: FinancialStatementRow) => r.accountCode}
              emptyTitle="No ledger entries found"
              emptyDescription="No posted journal entries exist for the selected date range and organisation."
            />
          ) : (
            <DataTable
              columns={[
                { key: 'officerId', header: 'Officer ID', render: (r: OfficerPerformanceRow) => formatOfficerName(r.officerId, user) },
                { key: 'officerName', header: 'Officer', render: (r: OfficerPerformanceRow) => r.officerName ?? '—' },
                { key: 'activeLoans', header: 'Active Loans', render: (r: OfficerPerformanceRow) => String(r.activeLoans), className: 'text-right' },
                { key: 'totalOutstandingPrincipalKobo', header: 'Outstanding', render: (r: OfficerPerformanceRow) => formatNairaFromKobo(r.totalOutstandingPrincipalKobo), className: 'text-right' },
                { key: 'totalCollectedKobo', header: 'Collected', render: (r: OfficerPerformanceRow) => formatNairaFromKobo(r.totalCollectedKobo), className: 'text-right' },
                { key: 'par90PlusKobo', header: 'PAR 90+', render: (r: OfficerPerformanceRow) => formatNairaFromKobo(r.par90PlusKobo), className: 'text-right' },
              ]}
              rows={performance}
              rowKey={(r: OfficerPerformanceRow) => r.officerId ?? ''}
              emptyTitle="No officer performance data found"
              emptyDescription="No loan accounts exist for the selected date range and organisation."
            />
          )}
        </div>
      </section>
    </div>
  )
}
