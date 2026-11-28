import type { Role } from '@/types/roles'

export interface NavItem {
  to: string
  label: string
  roles: Role[]
  end?: boolean
}

// Responsibility: Sidebar navigation configuration for the staff portal.
export const STAFF_NAV: NavItem[] = [
  {
    to: '/staff',
    label: 'Overview',
    end: true,
    roles: [
      'mfb_admin',
      'branch_manager',
      'loan_officer',
      'loan_approver',
      'kyc_reviewer',
      'reconciliation_officer',
      'compliance_officer',
      'support_officer',
      'auditor',
    ],
  },
  {
    to: '/staff/pipeline',
    label: 'Loan Pipeline',
    end: false,
    roles: [
      'mfb_admin',
      'branch_manager',
      'loan_officer',
      'loan_approver',
      'kyc_reviewer',
      'auditor',
    ],
  },
  {
    to: '/staff/complaints',
    label: 'Complaints',
    end: false,
    roles: [
      'mfb_admin',
      'branch_manager',
      'support_officer',
      'compliance_officer',
      'auditor',
    ],
  },
  {
    to: '/staff/audit',
    label: 'Audit Trail',
    end: false,
    roles: ['mfb_admin', 'branch_manager', 'compliance_officer', 'auditor'],
  },
  {
    to: '/staff/collections',
    label: 'Collections',
    end: false,
    roles: ['mfb_admin', 'branch_manager', 'loan_officer', 'compliance_officer', 'auditor'],
  },
  {
    to: '/staff/collections/eod',
    label: 'EOD Processing',
    end: false,
    roles: ['mfb_admin', 'branch_manager', 'loan_officer', 'compliance_officer', 'auditor'],
  },
  {
    to: '/staff/reports',
    label: 'Reports',
    end: false,
    roles: ['mfb_admin', 'branch_manager', 'loan_officer', 'compliance_officer', 'auditor'],
  },
  {
    to: '/staff/management',
    label: 'Website Content',
    end: false,
    roles: ['mfb_admin', 'auditor'],
  },
  {
    to: '/staff/settings',
    label: 'Loan Products & Rates',
    end: false,
    roles: ['mfb_admin', 'auditor'],
  },
  {
    to: '/staff/profile',
    label: 'Profile & Staff',
    end: false,
    roles: [
      'mfb_admin',
      'branch_manager',
      'loan_officer',
      'loan_approver',
      'kyc_reviewer',
      'reconciliation_officer',
      'compliance_officer',
      'support_officer',
      'auditor',
    ],
  },
  {
    to: '/staff/admin/roles',
    label: 'Roles & Permissions',
    end: false,
    roles: ['mfb_admin', 'compliance_officer', 'auditor'],
  },
]