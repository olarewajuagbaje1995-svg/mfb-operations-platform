import { Navigate, Route, Routes } from 'react-router-dom'
import { PublicLayout } from '@/layouts/PublicLayout'
import { StaffLayout } from '@/layouts/StaffLayout'
import { ProtectedRoute } from '@/features/auth/ProtectedRoute'

// Public Pages
import HomePage from '@/pages/public/HomePage'
import AboutPage from '@/pages/public/AboutPage'
import Management from '@/pages/public/Management'
import ProductsPage from '@/pages/public/ProductsPage'
import ProductDetailPage from '@/pages/public/products/ProductDetailPage'
import HowItWorksPage from '@/pages/public/HowItWorksPage'
import EligibilityPage from '@/pages/public/EligibilityPage'
import FAQPage from '@/pages/public/FAQPage'
import ContactPage from '@/pages/public/ContactPage'
import NotFoundPage from '@/pages/public/NotFoundPage'
import ApplyPage from '@/pages/public/ApplyPage'
import TrackPage from '@/pages/public/TrackPage'
import { SubmitComplaintPage, TrackComplaintPage } from '@/pages/public/ComplaintPages'

// Auth Pages
import LoginPage from '@/pages/auth/LoginPage'
import SignupPage from '@/pages/auth/SignupPage'

// Staff Pages
import OverviewPage from '@/pages/dashboard/OverviewPage'
import AdminRolePermission from '@/pages/staff/AdminRolePermission'
import { usePageSeo } from '@/hooks/usePageSeo'
import PipelinePage from '@/pages/staff/PipelinePage'

// Borrower Portal Pages
import { BorrowerPortalLayout } from '@/pages/borrower/BorrowerPortalLayout'
import MyLoans from '@/pages/borrower/MyLoans'
import MyRepaymentSchedule from '@/pages/borrower/MyRepaymentSchedule'
import MyPaymentHistory from '@/pages/borrower/MyPaymentHistory'
import ApplicationDetailPage from '@/pages/staff/ApplicationDetailPage'
import DocumentReview from '@/pages/staff/DocumentReview'
import ComplaintsBoard from '@/pages/staff/ComplaintsBoard'
import CreditAssessment from '@/pages/staff/CreditAssessment'
import SettingsPage from '@/pages/staff/SettingsPage'
import AuditLogsPage from '@/pages/staff/AuditLogsPage'
import ManagementTeamPage from '@/pages/staff/ManagementTeamPage'
import ProfilePage from '@/pages/staff/ProfilePage'
import VerifyAccountPage from '@/pages/staff/VerifyAccountPage'
import DisbursementPage from '@/pages/staff/DisbursementPage'
import RepaymentSchedulePage from '@/pages/staff/RepaymentSchedulePage'
import RecordRepaymentPage from '@/pages/staff/RecordRepaymentPage'
import RepaymentHistoryPage from '@/pages/staff/RepaymentHistoryPage'
import SettlementPreviewPage from '@/pages/staff/SettlementPreviewPage'
import ReverseRepaymentPage from '@/pages/staff/ReverseRepaymentPage'
import AccountingOverviewPage from '@/pages/staff/AccountingOverviewPage'
import ChartOfAccountsPage from '@/pages/staff/ChartOfAccountsPage'
import JournalEntriesPage from '@/pages/staff/JournalEntriesPage'
import IncomeExpensesPage from '@/pages/staff/IncomeExpensesPage'
import BankStatementReconciliationPage from '@/pages/staff/BankStatementReconciliationPage'
import CollectionsDashboardPage from '@/pages/staff/CollectionsDashboardPage'
import CollectionsEODPage from '@/pages/staff/CollectionsEODPage'
import ReportsOverviewPage from '@/pages/staff/ReportsOverviewPage'

// Keeps the staff portal out of search indexes without modifying StaffLayout.tsx.
function StaffShell() {
  usePageSeo({ noIndex: true })
  return <StaffLayout />
}

// Responsibility: the main route table for the application.
// Staff /staff/* routes and their logic are preserved unchanged.
export default function App() {
  return (
    <Routes>
      {/* PUBLIC CUSTOMER WEBSITE — CLOBAN FINANCE */}
      <Route element={<PublicLayout />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/about" element={<AboutPage />} />
        <Route path="/management" element={<Management />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/products/:slug" element={<ProductDetailPage />} />
        <Route path="/how-it-works" element={<HowItWorksPage />} />
        <Route path="/eligibility" element={<EligibilityPage />} />
        <Route path="/faq" element={<FAQPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/staff/login" element={<LoginPage />} />
        <Route path="/auth/signup" element={<SignupPage />} />
        <Route path="/apply" element={<ApplyPage />} />
        <Route path="/track" element={<TrackPage />} />

        {/* Complaints Portal Routes */}
        <Route path="/complaints" element={<SubmitComplaintPage />} />
        <Route path="/complaints/track" element={<TrackComplaintPage />} />
      </Route>

      {/* BORROWER PORTAL — customer-only, RLS-enforced data isolation */}
      <Route element={<BorrowerPortalLayout />}>
        <Route path="/borrower/loans" element={<MyLoans />} />
        <Route path="/borrower/repayment-schedule" element={<MyRepaymentSchedule />} />
        <Route path="/borrower/payment-history" element={<MyPaymentHistory />} />
      </Route>

      {/* SECURE STAFF PORTAL */}
      <Route element={<ProtectedRoute />}>
        <Route element={<StaffShell />}>
          <Route path="/staff" element={<OverviewPage />} />
          <Route path="/staff/pipeline" element={<PipelinePage />} />
          <Route path="/staff/applications/:id" element={<ApplicationDetailPage />} />
          <Route path="/staff/applications/:id/documents" element={<DocumentReview />} />
          <Route path="/staff/applications/:id/assessment" element={<CreditAssessment />} />
          <Route path="/staff/complaints" element={<ComplaintsBoard />} />
          <Route path="/staff/settings" element={<SettingsPage />} />
          <Route path="/staff/loan-types" element={<Navigate to="/staff/settings" replace />} />
          <Route path="/staff/management" element={<ManagementTeamPage />} />
          <Route path="/staff/audit" element={<AuditLogsPage />} />
          <Route path="/staff/admin/roles" element={<AdminRolePermission />} />
          <Route path="/staff/profile" element={<ProfilePage />} />
          <Route path="/staff/disbursements" element={<DisbursementPage />} />
          <Route path="/staff/verify-account" element={<VerifyAccountPage />} />
          <Route path="/staff/repayments" element={<RepaymentSchedulePage />} />
          <Route path="/staff/record-repayment" element={<RecordRepaymentPage />} />
          <Route path="/staff/repayment-history" element={<RepaymentHistoryPage />} />
          <Route path="/staff/settlement-preview" element={<SettlementPreviewPage />} />
          <Route path="/staff/reverse-repayment" element={<ReverseRepaymentPage />} />
          <Route path="/staff/accounting" element={<AccountingOverviewPage />} />
          <Route path="/staff/accounting/chart-of-accounts" element={<ChartOfAccountsPage />} />
          <Route path="/staff/accounting/journal-entries" element={<JournalEntriesPage />} />
          <Route path="/staff/accounting/income-expenses" element={<IncomeExpensesPage />} />
          <Route path="/staff/accounting/reconciliation" element={<BankStatementReconciliationPage />} />
          <Route path="/staff/collections" element={<CollectionsDashboardPage />} />
          <Route path="/staff/collections/eod" element={<CollectionsEODPage />} />
          <Route path="/staff/reports" element={<ReportsOverviewPage />} />
        </Route>
      </Route>

      {/* 404 FALLBACK */}
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}
