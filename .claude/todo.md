# Todo — MFB Operations Platform Polish (5 fixes)

## Fix 1 — Kobo→Naira formatting (formatNairaFromKobo)
- [ ] Add `formatNairaFromKobo` + `formatOfficerName` to `src/utils/format.ts`
- [ ] MyLoans.tsx: outstanding/paid/table amounts/modal balance → fromKobo
- [ ] MyRepaymentSchedule.tsx: amount_due/amount_paid/totals → fromKobo (_kobo cols)
- [ ] ReportsOverviewPage.tsx: KPI cards + tables → fromKobo
- [ ] CollectionsDashboardPage.tsx: outstanding column → fromKobo
- [ ] CollectionsEODPage.tsx: all money → fromKobo

## Fix 2 — Dedupes, names, dates, badges
- [ ] MyLoans.tsx: dedupe rows (one row when application linked to loan account), product name via loan_products join, disbursed_at date, green Active badge, payout verified Yes/No
- [ ] CollectionsDashboardPage.tsx: loan ref, borrower full name, Naira principal/outstanding, formatted DPD bucket, officer name; replace blind ref input with active loan_accounts dropdown
- [ ] CollectionsEODPage.tsx: aggregate active loan_accounts (1 loan, ₦40,000.00), populate Snapshot date/Total loans/Created/Processing date/Started/Completed columns

## Fix 3 — Collections↔EOD links + Section Guide cards
- [ ] Nav links between /staff/collections and /staff/collections/eod
- [ ] Create SectionGuide collapsible card component
- [ ] Add SectionGuide to 8 staff pages: Overview, Loan Pipeline, Collections, EOD Processing, Reports, Audit Trail, Complaints, Loan Products & Rates

## Fix 4 — Test-mode fallback for Edge Functions
- [ ] processRepaymentService.ts: catch network/"Failed to fetch"/404 → direct Supabase writes (repayments insert, repayment_schedule waterfall, loan_accounts decrement/increment, audit_trail insert)
- [ ] verifyBankAndBvnService.ts: catch → insert verified bank_account_verifications

## Fix 5 — Verify, commit, deploy
- [ ] npx tsc --noEmit (0 errors)
- [ ] npm test (all pass)
- [ ] npm run build (0 errors)
- [ ] git commit all changes to main
- [ ] npx vercel --prod
