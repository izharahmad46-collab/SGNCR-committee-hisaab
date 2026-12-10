export type Language = 'en' | 'hi' | 'ur';
export type NumeralSystem = 'en' | 'hi';
export type UserRole = 'owner' | 'admin_main' | 'admin_secondary' | 'committee_admin' | 'member';
export type AccountStatus = 'active' | 'inactive' | 'suspended';

export interface AdminPermissions {
  canManageMembers: boolean;
  canManageAccounting: boolean;
  canManageSalaries: boolean;
  canManageBankQr: boolean;
  canManageSettings: boolean;
  canApproveTransactions: boolean;
  canExportReports: boolean;
}

export function isOwnerRole(role?: string | null): boolean {
  return role === 'owner';
}

export function isAdminRole(role?: string | null): boolean {
  return role === 'owner' || role === 'admin_main' || role === 'admin_secondary' || role === 'committee_admin';
}

export function isPrimaryAdminOrOwner(role?: string | null): boolean {
  return role === 'owner' || role === 'admin_main';
}

export interface CommitteeProfile {
  committeeId: string;
  storageCommitteeId?: string;
  committeeName: string;
  village: string;
  address: string;
  logoUrl: string;
  logoStoragePath?: string;
  ownerUniqueId: string;
  ownerName: string;
  ownerMobile: string;
  ownerEmail: string | null;
  ownerUid: string | null;
  isLegacy: boolean;
  status: 'active';
  createdAt: string;
  updatedAt: string;
}

export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  role: UserRole;
  memberId: string | null;
  phone: string;
  twoFactorEnabled: boolean;
  isActive: boolean;
  accountStatus?: AccountStatus;
  firebaseEmail?: string;
  permissions?: AdminPermissions;
  credentialsClaimed?: boolean;
  hasOwnerPin?: boolean;
  profilePhotoUrl?: string;
  profilePhotoStoragePath?: string;
  joiningDate?: string;
  village?: string;
  committeeId?: string;
}

export interface OwnerManagedAccount {
  id: string;
  username: string;
  fullName: string;
  role: UserRole;
  memberId: string | null;
  phone: string;
  firebaseEmail: string;
  twoFactorEnabled: boolean;
  isActive: boolean;
  accountStatus: AccountStatus;
  permissions: AdminPermissions;
  credentialsClaimed: boolean;
  hasOwnerPin: boolean;
  profilePhotoUrl?: string;
  profilePhotoStoragePath?: string;
  joiningDate?: string;
  village?: string;
  createdAt: string;
  activeSessions: number;
  lastLoginAt: string | null;
}

export interface OwnerCommitteeFinancialItem {
  committeeId: string;
  committeeName: string;
  village: string;
  isCurrent: boolean;
  openingBalance: number;
  totalIncome: number;
  totalExpense: number;
  netBalance: number;
  transactionCount: number;
  fundCount: number;
}

export interface OwnerFinancialOverview {
  scope: 'all_committees' | 'owner_committees';
  committeesCount: number;
  totalOpeningBalance: number;
  totalIncome: number;
  totalExpense: number;
  netBalance: number;
  totalTransactionCount: number;
  expenseToIncomeRatio: number;
  committees: OwnerCommitteeFinancialItem[];
}

export interface OwnerOverviewData {
  protectedBranding: {
    appMainName: string;
    appMainNameLocked: boolean;
    defaultAppMainName: string;
    primaryOwnerEmail: string;
  };
  stats: {
    totalAccounts: number;
    ownerCount: number;
    adminCount: number;
    memberCount: number;
    activeCount: number;
    inactiveCount: number;
    suspendedCount: number;
  };
  financialOverview?: OwnerFinancialOverview;
  accounts: OwnerManagedAccount[];
  loginActivity: LoginActivityRecord[];
  ownerAuditLogs: AuditLogRecord[];
}

export interface FundSummary {
  id: string;
  code: string;
  nameEn: string;
  nameHi: string;
  nameUr: string;
  scope: 'masjid' | 'madrasa' | 'restricted' | 'general';
  isRestricted: boolean;
  restrictedRule: string;
  description?: string;
  isActive?: boolean;
  openingBalance: number;
  totalIncome: number;
  totalExpense: number;
  transfersIn: number;
  transfersOut: number;
  currentBalance: number;
  pendingCount: number;
  transactionCount: number;
}

export type ContributionFrequency = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
export type ContributionPeriodMonths = 1 | 3 | 6 | 12;

export interface ContributionPeriodOption {
  frequency: ContributionFrequency;
  months: ContributionPeriodMonths;
  labelEn: string;
  labelHi: string;
  labelUr: string;
  shortLabel: string;
}

export const CONTRIBUTION_PERIOD_OPTIONS: ContributionPeriodOption[] = [
  {
    frequency: 'monthly',
    months: 1,
    labelEn: '1 Month (Monthly)',
    labelHi: '1 महीना (मासिक)',
    labelUr: '1 ماہ (ماہانہ)',
    shortLabel: 'Monthly · 1M',
  },
  {
    frequency: 'quarterly',
    months: 3,
    labelEn: '3 Months (Quarterly)',
    labelHi: '3 महीना (तिमाही)',
    labelUr: '3 ماہ (سہ ماہی)',
    shortLabel: 'Quarterly · 3M',
  },
  {
    frequency: 'half_yearly',
    months: 6,
    labelEn: '6 Months (Half-Yearly)',
    labelHi: '6 महीना (छमाही)',
    labelUr: '6 ماہ (ششماہی)',
    shortLabel: 'Half-Yearly · 6M',
  },
  {
    frequency: 'yearly',
    months: 12,
    labelEn: '12 Months (Yearly / 1 Year)',
    labelHi: '12 महीना (1 साल / वार्षिक)',
    labelUr: '12 ماہ (سالانہ)',
    shortLabel: 'Yearly · 12M',
  },
];

export interface MemberMonthRecord {
  monthKey: string; // YYYY-MM
  expected: number;
  paid: number;
  remaining: number;
  status: 'paid' | 'partial' | 'unpaid';
  dueStatus?: 'paid' | 'partial' | 'unpaid' | 'overdue';
  paidDate?: string;
  txnNumber?: string;
  paymentMethod?: string;
  periodMonths?: ContributionPeriodMonths;
  periodLabel?: string;
}

export interface MemberSummary {
  id: string;
  memberCode: string;
  fullName: string;
  phone: string;
  village: string;
  monthlyAmount: number;
  contributionFrequency?: ContributionFrequency;
  contributionPeriodMonths?: ContributionPeriodMonths;
  joiningDate: string; // YYYY-MM-DD
  status: 'active' | 'inactive';
  totalExpected: number;
  totalPaid: number;
  outstandingAmount: number;
  pendingMonthsCount: number;
  pendingMonths: string[];
  pendingSince: string | null;
  monthHistory: MemberMonthRecord[];
  isDemo: boolean;
  userId?: string | null;
  userRole?: UserRole;
  profilePhotoUrl?: string;
  profilePhotoStoragePath?: string;
  isPrivateRedacted?: boolean;
}

export interface TransactionRecord {
  id: string;
  txnNumber: string;
  date: string; // YYYY-MM-DD
  createdAt: string;
  monthKey: string; // YYYY-MM
  type: 'income' | 'expense' | 'transfer' | 'reversal';
  category: string;
  fundId: string;
  fundName?: string;
  targetFundId: string | null;
  targetFundName?: string | null;
  bankAccountId: string | null;
  bankAccountName?: string | null;
  paymentMethod: 'Cash' | 'UPI' | 'Bank';
  amount: number;
  partyName: string;
  memberId: string | null;
  description: string;
  receiptUrl: string | null;
  status: 'approved' | 'pending_approval' | 'rejected' | 'reversed';
  createdBy: string;
  createdByName: string;
  approvedBy: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  reversedTxnId: string | null;
  isDemo: boolean;
}

export interface SalaryPaymentRecord {
  id: string;
  staffId: string;
  monthKey: string;
  amount: number;
  paymentDate: string;
  paymentMethod: 'Cash' | 'UPI' | 'Bank';
  reference: string;
  txnId: string | null;
  txnNumber: string | null;
  recordedByName: string;
}

export interface StaffMonthLedger {
  monthKey: string;
  payable: number;
  paid: number;
  remaining: number;
  status: 'paid' | 'partial' | 'pending';
  pendingDays: number;
  payments: SalaryPaymentRecord[];
}

export interface StaffSummary {
  id: string;
  name: string;
  designation: string;
  institution: 'masjid' | 'madrasa';
  fundId: string;
  monthlySalary: number;
  joiningDate: string;
  phone: string;
  status: 'active' | 'inactive';
  totalPayable: number;
  totalPaid: number;
  totalPending: number;
  pendingMonths: string[];
  maxPendingDays: number;
  monthlyHistory: StaffMonthLedger[];
  isDemo: boolean;
}

export interface BankAccountRecord {
  id: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  ifsc: string;
  branch: string;
  upiId: string;
  qrCodeUrl?: string;
  fundScope: string;
  openingBalance: number;
  currentBalance: number;
  instructions: string;
  isActive: boolean;
  isDemo: boolean;
}

export interface PaymentSubmissionRecord {
  id: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  donorName?: string;
  paymentCategory?: 'monthly_contribution' | 'donation';
  amount: number;
  months: string[];
  bankAccountId: string | null;
  bankName: string | null;
  fundId: string;
  fundName?: string;
  utrReference: string;
  screenshotUrl: string;
  notes: string;
  status: 'pending_verification' | 'verified' | 'rejected';
  submittedAt: string;
  verifiedBy: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  rejectionNote: string | null;
  linkedTxnNumber: string | null;
  receiptNumber?: string | null;
  bankVerifiedConfirmed?: boolean;
  isDuplicateUtr?: boolean;
  isDemo: boolean;
}

export interface CommitteeMemberRecord {
  id: string;
  roleKey: 'sadar' | 'secretary' | 'treasurer' | 'vice_president' | 'member';
  designationEn: string;
  designationHi: string;
  designationUr: string;
  fullName: string;
  phone: string;
  photoUrl?: string;
  appointmentDate: string;
  termStart: string;
  termEnd: string;
  isActive: boolean;
  updatedByName: string;
  updatedAt: string;
  isDemo: boolean;
}

export interface CommitteeLeadershipPerson {
  roleKey: 'sadar' | 'secretary';
  designationEn: string;
  designationHi: string;
  designationUr: string;
  fullName: string;
  phone: string;
  photoUrl: string;
  source: 'position' | 'settings' | 'admin' | 'unassigned';
  updatedAt?: string;
}

export interface CommitteeLeadership {
  sadar: CommitteeLeadershipPerson;
  secretary: CommitteeLeadershipPerson;
}

export interface RecoveredCommitteeMatch {
  committeeId: string;
  storageCommitteeId?: string;
  committeeName: string;
  village: string;
  role: string;
  loginId: string;
  fullName: string;
  email?: string;
  ownerContactName?: string;
  ownerContactPhone?: string;
  source: 'firestore' | 'registry' | 'member_directory';
}

export interface CommitteeIdLookupFallback {
  found: boolean;
  hasEmail: boolean;
  maskedCommitteeIdHint?: string;
  committeeName?: string;
  village?: string;
  fallbackContact?: {
    sadarName?: string;
    sadarPhone?: string;
    secretaryName?: string;
    secretaryPhone?: string;
    ownerName?: string;
    ownerPhone?: string;
  };
  message: string;
}

export interface MonthlyClosingRecord {
  monthKey: string;
  isLocked: boolean;
  totalIncome: number;
  totalExpense: number;
  outstandingContributions: number;
  pendingSalaries: number;
  closingBalance: number;
  closedAt: string | null;
  closedByName: string | null;
  reopenedAt: string | null;
  reopenedByName: string | null;
  reopenReason: string | null;
}

export interface AuditLogRecord {
  id: string;
  timestamp: string;
  adminId: string;
  adminName: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeData: string | null;
  afterData: string | null;
  reason: string;
}

export interface ReminderLogRecord {
  id: string;
  sentAt: string;
  sentByName: string;
  channel: 'app' | 'whatsapp' | 'sms';
  targetMemberId: string;
  targetMemberName: string;
  targetPhone: string;
  pendingMonths: string[];
  outstandingAmount: number;
  message: string;
  status: 'sent' | 'stopped_paid';
}

export interface NotificationRecord {
  id: string;
  type: string;
  title: string;
  message: string;
  createdAt: string;
  targetRole: 'all' | 'admin' | 'member';
  targetMemberId: string | null;
  isRead: boolean;
}

export interface LoginActivityRecord {
  id: string;
  userId: string;
  username: string;
  fullName: string;
  role: UserRole;
  status: 'success' | 'failed' | 'logout';
  ip: string;
  userAgent: string;
  timestamp: string;
}

export interface AppSettings {
  appMainName?: string;
  appMainNameLocked?: boolean;
  committeeName: string;
  committeeAddress: string;
  appLogoUrl?: string;
  appLogoStoragePath?: string;
  defaultLanguage?: Language;
  memberLoginEnabled?: boolean;
  autoBackupEnabled?: boolean;
  dualApprovalEnabled: boolean;
  dualApprovalLimit: number;
  reminderDayOfMonth: number;
  reminderFrequency: 'monthly' | 'biweekly' | 'weekly';
  defaultMonthlyContribution: number;
  hideMemberPhonesForMembers: boolean;
  allowMemberPhotoChange?: boolean;
  sadarName?: string;
  sadarPhone?: string;
  sadarPhotoUrl?: string;
  secretaryName?: string;
  secretaryPhone?: string;
  secretaryPhotoUrl?: string;
  isDemoDataActive: boolean;
  lastBackupAt: string | null;
}

export interface AdminOverviewData {
  totalMembers: number;
  activeMembers: number;
  inactiveMembers: number;
  totalIncome: number;
  totalExpenses: number;
  availableBalance: number;
  bankBalance: number;
  cashBalance: number;
  monthlyCollection: number;
  monthlyExpenses: number;
  pendingPaymentsCount: number;
  pendingPaymentsAmount: number;
  totalOutstandingDues: number;
  pendingApprovalsCount: number;
  pendingApprovalsAmount: number;
  fundWiseBalances: FundSummary[];
  authorizedAdminsCount: number;
  maxAdminsAllowed: number;
  currentMonthKey: string;
  reconciliation: ReconciliationSummary;
}

export interface AdminRoleAccount {
  id: string;
  username: string;
  fullName: string;
  role: UserRole;
  memberId: string | null;
  phone: string;
  isActive: boolean;
  createdAt: string;
}

export interface DashboardSummary {
  totalBankBalance: number;
  totalCashBalance: number;
  totalBalance: number;
  monthlyIncome: number;
  monthlyExpense: number;
  monthlyContributionsReceived: number;
  totalContributionsReceived: number;
  totalOutstandingContributions: number;
  outstandingMemberCount: number;
  totalPendingSalaries: number;
  masjidBalance: number;
  madrasaBalance: number;
  ramadanBalance: number;
  zakatBalance: number;
  fitraBalance: number;
  sadqaBalance: number;
  rabiUlAwwalBalance: number;
  jumaBalance: number;
  pendingApprovalsCount: number;
  pendingVerificationsCount: number;
  monthlyChart: {
    monthKey: string;
    label: string;
    income: number;
    expense: number;
  }[];
  currentMonthKey: string;
  reconciliation?: ReconciliationSummary;
  leadership?: CommitteeLeadership;
}

export interface ReconciliationSummary {
  totalDebits: number;
  totalCredits: number;
  isBalanced: boolean;
  journalLineCount: number;
  physicalBankBalance: number;
  cashBalance: number;
  totalLiquidAssets: number;
  sumOfVirtualFunds: number;
  isReconciled: boolean;
}

export interface FinancialReportData {
  periodType: 'daily' | 'monthly' | 'quarterly' | 'yearly';
  periodLabel: string;
  startDate: string;
  endDate: string;
  totalIncome: number;
  totalExpense: number;
  netSurplus: number;
  totalMemberContributions: number;
  masjidIncome: number;
  masjidExpense: number;
  madrasaIncome: number;
  madrasaExpense: number;
  ramadanCollections: number;
  zakatCollections: number;
  fitraCollections: number;
  sadqaCollections: number;
  rabiUlAwwalCollections: number;
  jumaCollections: number;
  otherDonations: number;
  specialDonations: number;
  totalSalariesPaid: number;
  totalOutstandingSalaries: number;
  totalOutstandingContributions: number;
  openingBankBalance: number;
  closingBankBalance: number;
  closingCashBalance: number;
  fundBalances: FundSummary[];
  transactions: TransactionRecord[];
  isDemo: boolean;
}

// =========================================================================
// PHASES 2–4: MEMBER SIGNUP APPROVAL, MARRIAGE FUND & COMMITTEE CALLING
// =========================================================================

export interface MemberSignupRequest {
  id: string;
  committeeId: string;
  fullName: string;
  fatherName: string;
  mobile: string;
  village: string;
  address: string;
  status: 'pending' | 'approved' | 'rejected';
  assignedMemberCode: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  rejectionReason: string;
  createdAt: string;
}

export interface MarriageFundEntry {
  id: string;
  receiptNo: string;
  entryType: 'collection' | 'payout';
  date: string; // YYYY-MM-DD
  monthKey: string; // YYYY-MM
  amount: number;
  paymentMethod: 'Cash' | 'UPI' | 'Bank';
  memberId: string | null;
  partyName: string;
  guardianName: string;
  partyMobile: string;
  marriageDate: string;
  referenceNo: string;
  notes: string;
  status: 'approved' | 'pending_approval' | 'rejected';
  createdBy: string;
  createdByName: string;
  approvedBy: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectionReason: string;
  createdAt: string;
}

export interface MarriageFundSummary {
  totalCollected: number;
  totalDisbursed: number;
  availableBalance: number;
  pendingPayoutAmount: number;
  collectionCount: number;
  payoutCount: number;
  pendingApprovalsCount: number;
}

export interface CallingDirectoryContact {
  id: string;
  username: string;
  memberCode?: string;
  fullName: string;
  role: UserRole;
  village: string;
  profilePhotoUrl?: string;
  committeeId?: string;
  committeeName?: string;
  isSelf: boolean;
  isOnline: boolean;
  phoneDisplay: string;
  phoneCallable: string;
  phoneMasked: boolean;
}

export interface CallLogRecord {
  id: string;
  committeeId?: string;
  callType: 'in_app_audio' | 'in_app_video' | 'phone' | 'whatsapp';
  direction?: 'outgoing' | 'incoming' | 'committee';
  callerUserId: string;
  callerName: string;
  callerUsername?: string;
  callerPhotoUrl?: string;
  calleeUserId: string | null;
  calleeName: string;
  calleeUsername?: string;
  calleePhotoUrl?: string;
  status: 'initiated' | 'ringing' | 'connected' | 'ended' | 'missed' | 'declined' | 'failed';
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number;
}

// =========================================================================
// PHASE 2: INDIVIDUAL PROFILE & USER ACTIVITY HISTORY TYPES
// =========================================================================

export interface UserProfileTransaction {
  id: string;
  date: string;
  createdAt: string;
  txnNumber: string;
  type: 'deposit' | 'payment' | 'reversal';
  category: string;
  fundId: string;
  fundName: string;
  paymentMethod: string;
  amount: number;
  description: string;
  status: string;
  source: 'ledger' | 'marriage_fund';
  runningBalance: number;
}

export interface UserProfileLinkedFund {
  fundId: string;
  fundName: string;
  totalDeposit: number;
  totalPayment: number;
  count: number;
}

export interface UserProfileData {
  userId: string;
  username: string;
  fullName: string;
  role: UserRole;
  roleLabel: string;
  phone: string;
  email?: string;
  profilePhotoUrl: string;
  profilePhotoStoragePath?: string;
  village: string;
  joiningDate: string;
  accountStatus: AccountStatus;
  isActive: boolean;
  memberId: string | null;
  memberCode: string;
  monthlyAmount: number;
  contributionFrequency?: ContributionFrequency;
  contributionPeriodMonths?: ContributionPeriodMonths;
  createdAt: string;
  committee: {
    committeeId: string;
    committeeName: string;
    village: string;
    address: string;
    logoUrl: string;
  };
  allowMemberPhotoChange: boolean;
  canEditPhoto: boolean;
  financialSummary: {
    totalDeposit: number;
    totalPayment: number;
    currentBalance: number;
    totalExpected: number;
    outstandingDues: number;
    pendingMonthsCount: number;
    pendingMonths: string[];
    linkedFunds: UserProfileLinkedFund[];
  };
  monthHistory: MemberMonthRecord[];
  transactions: UserProfileTransaction[];
}

export interface UserActivityData {
  user: {
    id: string;
    username: string;
    fullName: string;
    role: UserRole;
    phone: string;
    accountStatus: AccountStatus;
    createdAt: string;
  };
  loginActivity: LoginActivityRecord[];
  auditLogs: AuditLogRecord[];
  recentTransactions: {
    id: string;
    txnNumber: string;
    date: string;
    type: string;
    category: string;
    fundId: string;
    amount: number;
    partyName: string;
    status: string;
    createdAt: string;
  }[];
}

// =========================================================================
// COMMITTEE MEETINGS & NOTICE BOARD TYPES ("कमिटी बैठक एवं फैसले")
// =========================================================================

export interface CommitteeMeetingRecord {
  id: string;
  committeeId: string;
  village: string;
  meetingDate: string; // YYYY-MM-DD
  location: string;
  subject: string;
  decisions: string;
  resolutionsPassed: string;
  rulesPassed: string;
  nextMeetingDate: string; // YYYY-MM-DD or ''
  details: string;
  photoUrl: string;
  isImportant: boolean;
  postedById: string;
  postedByName: string;
  postedByRole: string;
  createdAt: string;
  updatedAt: string;
}

export interface MeetingsFeedResponse {
  committeeId: string;
  committeeName: string;
  village: string;
  meetings: CommitteeMeetingRecord[];
  dismissedMeetingIds: string[];
  undismissedCount: number;
  latestMeetingId: string | null;
}

// =========================================================================
// OWNER APPROVAL REQUEST SYSTEM (Admin -> Owner Workflow)
// =========================================================================

export type OwnerApprovalRequestType = 'member_amount_change' | 'member_edit' | 'member_delete';
export type OwnerApprovalRequestStatus = 'pending' | 'approved' | 'rejected';

export interface OwnerApprovalRequestRecord {
  id: string;
  committeeId: string;
  requestType: OwnerApprovalRequestType;
  targetMemberId: string;
  targetMemberCode: string;
  targetMemberName: string;
  requestedByUserId: string;
  requestedByName: string;
  requestedByRole: string;
  reason: string;
  beforeSnapshot: Record<string, any>;
  proposedChanges: Record<string, any>;
  status: OwnerApprovalRequestStatus;
  reviewedByUserId: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string;
  appliedResult: string;
  createdAt: string;
  updatedAt: string;
}




