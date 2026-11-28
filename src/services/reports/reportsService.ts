// src/services/reports/reportsService.ts
// Reports & Analytics service backed by Supabase RPCs
// (0007_reports_and_analytics.sql) and read-only report views.
//
//   * getPortfolioSummaryReport   -> get_portfolio_summary_report
//   * getDisbursementReport       -> get_disbursement_report
//   * getRepaymentCollectionReport-> get_repayment_collection_report
//   * getArrearsParAgingReport    -> get_arrears_par_aging_report
//   * getFinancialStatementSummary-> get_financial_statement_summary
//   * getOfficerBranchPerformance -> get_officer_branch_performance_report
//   * logReportGeneration         -> log_report_generation
//
// Export utilities (CSV / printable HTML) require no new dependencies.
//
// All monetary amounts are integer kobo. All RPCs are security-definer,
// org-scoped and require auth.uid(); the frontend never trusts calculated
// balances — they are authoritative server-side.
import { supabase } from '@/lib/supabase'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PortfolioSummaryReport {
  activeLoans: number
  totalOutstandingPrincipalKobo: number
  totalDisbursedKobo: number
  totalCollectedKobo: number
  par1_30Kobo: number
  par31_60Kobo: number
  par61_90Kobo: number
  par90PlusKobo: number
  collectionEfficiencyPct: number
}

export interface GetPortfolioSummaryParams {
  orgId: string
  dateFrom?: string | null
  dateTo?: string | null
  productId?: string | null
  officerId?: string | null
  status?: string | null
}

export interface DisbursementReportRow {
  disbursementId: string
  disbursementRef: string
  applicationId: string | null
  loanAccountId: string | null
  loanRef: string | null
  amountKobo: number
  amount: string | null
  disbursementDate: string | null
  method: string | null
  disbursementStatus: string | null
  makerId: string | null
  checkerId: string | null
  loanStatus: string | null
}

export interface GetDisbursementReportParams {
  orgId: string
  dateFrom?: string | null
  dateTo?: string | null
  status?: string | null
  makerId?: string | null
}

export interface RepaymentCollectionReportRow {
  repaymentId: string
  repaymentRef: string
  loanAccountId: string | null
  loanRef: string | null
  paymentDate: string | null
  amountKobo: number
  amount: string | null
  method: string | null
  repaymentStatus: string | null
  recordedBy: string | null
  principalPaidKobo: number
  interestPaidKobo: number
  feePaidKobo: number
}

export interface GetRepaymentCollectionReportParams {
  orgId: string
  dateFrom?: string | null
  dateTo?: string | null
  status?: string | null
  officerId?: string | null
}

export interface ParAgingBucket {
  bucket: string
  loanCount: number
  outstandingPrincipalKobo: number
}

export interface GetArrearsParAgingParams {
  orgId: string
  asOfDate?: string | null
}

export interface FinancialStatementRow {
  accountCode: string
  accountName: string
  accountType: string
  totalDebitKobo: number
  totalCreditKobo: number
  balanceKobo: number
}

export interface GetFinancialStatementParams {
  orgId: string
  dateFrom?: string | null
  dateTo?: string | null
}

export interface OfficerPerformanceRow {
  officerId: string | null
  officerName: string | null
  activeLoans: number
  totalOutstandingPrincipalKobo: number
  totalCollectedKobo: number
  par90PlusKobo: number
}

export interface GetOfficerBranchPerformanceParams {
  orgId: string
  dateFrom?: string | null
  dateTo?: string | null
  officerId?: string | null
}

export interface LogReportGenerationParams {
  orgId: string
  reportType: string
  parameters?: Record<string, unknown> | null
  status?: 'generated' | 'failed'
}

export interface LogReportGenerationResult {
  logId: string
}

// ---------------------------------------------------------------------------
// RPC-backed report queries
// ---------------------------------------------------------------------------

export async function getPortfolioSummaryReport(
  params: GetPortfolioSummaryParams
): Promise<PortfolioSummaryReport> {
  const { data, error } = await supabase.rpc('get_portfolio_summary_report', {
    p_org_id: params.orgId,
    p_date_from: params.dateFrom ?? null,
    p_date_to: params.dateTo ?? null,
    p_product_id: params.productId ?? null,
    p_officer_id: params.officerId ?? null,
    p_status: params.status ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to generate portfolio summary report.')
  const row = (data ?? [])[0] ?? {}
  return {
    activeLoans: Number(row.active_loans ?? 0),
    totalOutstandingPrincipalKobo: Number(row.total_outstanding_principal_kobo ?? 0),
    totalDisbursedKobo: Number(row.total_disbursed_kobo ?? 0),
    totalCollectedKobo: Number(row.total_collected_kobo ?? 0),
    par1_30Kobo: Number(row.par_1_30_kobo ?? 0),
    par31_60Kobo: Number(row.par_31_60_kobo ?? 0),
    par61_90Kobo: Number(row.par_61_90_kobo ?? 0),
    par90PlusKobo: Number(row.par_90_plus_kobo ?? 0),
    collectionEfficiencyPct: Number(row.collection_efficiency_pct ?? 0),
  }
}

export async function getDisbursementReport(
  params: GetDisbursementReportParams
): Promise<DisbursementReportRow[]> {
  const { data, error } = await supabase.rpc('get_disbursement_report', {
    p_org_id: params.orgId,
    p_date_from: params.dateFrom ?? null,
    p_date_to: params.dateTo ?? null,
    p_status: params.status ?? null,
    p_maker_id: params.makerId ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to generate disbursement report.')
  return (data ?? []).map((row: any) => ({
    disbursementId: row.disbursement_id,
    disbursementRef: row.disbursement_ref,
    applicationId: row.application_id,
    loanAccountId: row.loan_account_id,
    loanRef: row.loan_ref,
    amountKobo: Number(row.amount_kobo ?? 0),
    amount: row.amount,
    disbursementDate: row.disbursement_date,
    method: row.method,
    disbursementStatus: row.disbursement_status,
    makerId: row.maker_id,
    checkerId: row.checker_id,
    loanStatus: row.loan_status,
  }))
}

export async function getRepaymentCollectionReport(
  params: GetRepaymentCollectionReportParams
): Promise<RepaymentCollectionReportRow[]> {
  const { data, error } = await supabase.rpc('get_repayment_collection_report', {
    p_org_id: params.orgId,
    p_date_from: params.dateFrom ?? null,
    p_date_to: params.dateTo ?? null,
    p_status: params.status ?? null,
    p_officer_id: params.officerId ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to generate repayment collection report.')
  return (data ?? []).map((row: any) => ({
    repaymentId: row.repayment_id,
    repaymentRef: row.repayment_ref,
    loanAccountId: row.loan_account_id,
    loanRef: row.loan_ref,
    paymentDate: row.payment_date,
    amountKobo: Number(row.amount_kobo ?? 0),
    amount: row.amount,
    method: row.method,
    repaymentStatus: row.repayment_status,
    recordedBy: row.recorded_by,
    principalPaidKobo: Number(row.principal_paid_kobo ?? 0),
    interestPaidKobo: Number(row.interest_paid_kobo ?? 0),
    feePaidKobo: Number(row.fee_paid_kobo ?? 0),
  }))
}

export async function getArrearsParAgingReport(
  params: GetArrearsParAgingParams
): Promise<ParAgingBucket[]> {
  const { data, error } = await supabase.rpc('get_arrears_par_aging_report', {
    p_org_id: params.orgId,
    p_as_of_date: params.asOfDate ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to generate arrears / PAR aging report.')
  return (data ?? []).map((row: any) => ({
    bucket: row.bucket,
    loanCount: Number(row.loan_count ?? 0),
    outstandingPrincipalKobo: Number(row.outstanding_principal_kobo ?? 0),
  }))
}

export async function getFinancialStatementSummary(
  params: GetFinancialStatementParams
): Promise<FinancialStatementRow[]> {
  const { data, error } = await supabase.rpc('get_financial_statement_summary', {
    p_org_id: params.orgId,
    p_date_from: params.dateFrom ?? null,
    p_date_to: params.dateTo ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to generate financial statement summary.')
  return (data ?? []).map((row: any) => ({
    accountCode: row.account_code,
    accountName: row.account_name,
    accountType: row.account_type,
    totalDebitKobo: Number(row.total_debit_kobo ?? 0),
    totalCreditKobo: Number(row.total_credit_kobo ?? 0),
    balanceKobo: Number(row.balance_kobo ?? 0),
  }))
}

export async function getOfficerBranchPerformanceReport(
  params: GetOfficerBranchPerformanceParams
): Promise<OfficerPerformanceRow[]> {
  const { data, error } = await supabase.rpc('get_officer_branch_performance_report', {
    p_org_id: params.orgId,
    p_date_from: params.dateFrom ?? null,
    p_date_to: params.dateTo ?? null,
    p_officer_id: params.officerId ?? null,
  })
  if (error) throw new Error(error.message || 'Failed to generate officer / branch performance report.')
  return (data ?? []).map((row: any) => ({
    officerId: row.officer_id,
    officerName: row.officer_name,
    activeLoans: Number(row.active_loans ?? 0),
    totalOutstandingPrincipalKobo: Number(row.total_outstanding_principal_kobo ?? 0),
    totalCollectedKobo: Number(row.total_collected_kobo ?? 0),
    par90PlusKobo: Number(row.par_90_plus_kobo ?? 0),
  }))
}

export async function logReportGeneration(
  params: LogReportGenerationParams
): Promise<LogReportGenerationResult> {
  const { data, error } = await supabase.rpc('log_report_generation', {
    p_org_id: params.orgId,
    p_report_type: params.reportType,
    p_parameters: params.parameters ?? {},
    p_status: params.status ?? 'generated',
  })
  if (error) throw new Error(error.message || 'Failed to log report generation.')
  return { logId: String(data) }
}

// ---------------------------------------------------------------------------
// Export utilities (CSV / printable HTML) — no new dependencies.
//
// Note: the artifact viewer blocks window.print() and blob downloads, so these
// utilities are designed for the hosted application. In the artifact viewer the
// HTML export renders inline for copy/paste; CSV content is returned as a string
// the page can offer via a copy button.
// ---------------------------------------------------------------------------

export interface ExportColumn<T = any> {
  key: string
  header: string
  render?: (row: T) => string
}

export function exportToCSV<T>(
  rows: T[],
  columns: ExportColumn<T>[],
  filename: string
): string {
  const escape = (value: unknown): string => {
    if (value === null || value === undefined) return ''
    const s = String(value)
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
    return s
  }

  const header = columns.map((c) => escape(c.header)).join(',')
  const body = rows
    .map((row) =>
      columns
        .map((c) => escape(c.render ? c.render(row as any) : (row as any)[c.key]))
        .join(',')
    )
    .join('\n')

  const content = `${header}\n${body}`.trimEnd() + '\n'

  // Browser download path (hosted app): trigger a Blob download.
  if (typeof window !== 'undefined' && typeof window.URL !== 'undefined') {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.URL.revokeObjectURL(url)
  }

  return content
}

export function exportToHTML<T>(
  rows: T[],
  columns: ExportColumn<T>[],
  title: string,
  generatedBy: string | null
): string {
  const esc = (value: unknown): string =>
    String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  const headerRow = columns.map((c) => `<th>${esc(c.header)}</th>`).join('')
  const bodyRows = rows
    .map((row) => {
      const cells = columns
        .map((c) => {
          const value = c.render ? c.render(row as any) : (row as any)[c.key]
          return `<td>${esc(value)}</td>`
        })
        .join('')
      return `<tr>${cells}</tr>`
    })
    .join('')

  const generatedAt = new Date().toISOString()

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; font-size: 12px; color: #111827; }
  h1 { font-size: 16px; margin: 0 0 8px 0; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #d1d5db; padding: 4px 6px; text-align: left; font-size: 11px; }
  th { background: #f3f4f6; font-weight: 600; }
  tr:nth-child(even) td { background: #f9fafb; }
  .meta { font-size: 10px; color: #6b7280; margin-bottom: 12px; }
  .narrow td:last-child, .narrow th:last-child { text-align: right; }
</style>
</head>
<body>
  <h1>${esc(title)}</h1>
  <div class="meta">
    Generated: ${esc(generatedAt)} &nbsp;|&nbsp; Generated by: ${esc(generatedBy ?? '—')} &nbsp;|&nbsp; Records: ${esc(rows.length)}
  </div>
  <table>
    <thead><tr>${headerRow}</tr></thead>
    <tbody>${bodyRows}</tbody>
  </table>
</body>
</html>`
}
