import React, { useMemo, useState } from 'react';
import {
  Search,
  Plus,
  ChevronDown,
  ChevronUp,
  Download,
  IndianRupee,
  Edit3,
  UserX,
  Check,
  X,
  RefreshCw,
  Shield,
  UserCheck,
  Lock,
  PhoneCall,
  Video,
  Send,
  SlidersHorizontal,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { callingClient } from '../lib/callingClient';
import { downloadMemberReceiptPDF } from '../lib/exports';
import {
  CONTRIBUTION_PERIOD_OPTIONS,
  isAdminRole,
  isOwnerRole,
  type AuthUser,
  type BankAccountRecord,
  type ContributionFrequency,
  type ContributionPeriodMonths,
  type FundSummary,
  type Language,
  type MemberSummary,
  type NumeralSystem,
} from '../types';
import { formatINR, formatMonthKey, t, toDisplayDigits } from '../i18n/translations';
import { PendingSignupsPanel } from './PendingSignupsPanel';
import { UserProfileView } from './UserProfileView';
import {
  buildMemberFallbackPayload,
  fetchMemberProfileFromFirestore,
} from '../lib/firestoreSync';
import type { CommitteeProfile, TransactionRecord } from '../types';

interface MembersViewProps {
  user: AuthUser;
  lang: Language;
  numerals: NumeralSystem;
  members: MemberSummary[];
  funds: FundSummary[];
  bankAccounts: BankAccountRecord[];
  committee?: CommitteeProfile | null;
  transactions?: TransactionRecord[];
  initialFilter?: string;
  onRefresh: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

function shiftMonthKeyClient(monthKey: string, deltaMonths: number): string {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthKey || '').trim());
  const now = new Date();
  const baseY = m ? Number(m[1]) : now.getFullYear();
  const baseM = m ? Number(m[2]) - 1 : now.getMonth();
  const d = new Date(Date.UTC(baseY, baseM + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function getPeriodOptionByFrequency(freq?: ContributionFrequency | null) {
  return CONTRIBUTION_PERIOD_OPTIONS.find((opt) => opt.frequency === freq) || CONTRIBUTION_PERIOD_OPTIONS[0];
}

function getPeriodOptionByMonths(months?: number | null) {
  return CONTRIBUTION_PERIOD_OPTIONS.find((opt) => opt.months === months) || CONTRIBUTION_PERIOD_OPTIONS[0];
}

export const MembersView: React.FC<MembersViewProps> = ({
  user,
  lang,
  numerals,
  members,
  funds,
  bankAccounts,
  committee = null,
  transactions = [],
  initialFilter,
  onRefresh,
  onNotify,
}) => {
  const isOwner = isOwnerRole(user.role);
  const isAdmin = isAdminRole(user.role);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'partial' | 'paid' | 'inactive'>(
    initialFilter === 'pending' ? 'pending' : 'all'
  );
  const [expandedId, setExpandedId] = useState<string | null>(
    isAdmin ? members[0]?.id || null : user.memberId || null
  );

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const [editMember, setEditMember] = useState<MemberSummary | null>(null);
  const [collectMember, setCollectMember] = useState<MemberSummary | null>(null);
  const [profileTargetUserId, setProfileTargetUserId] = useState<string | null>(null);
  const [promoteTarget, setPromoteTarget] = useState<MemberSummary | null>(null);
  const [promoteReason, setPromoteReason] = useState('');

  // Add/Edit form state
  const [formName, setFormName] = useState('');
  const [formLoginId, setFormLoginId] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formVillage, setFormVillage] = useState('');
  const [formMonthly, setFormMonthly] = useState('500');
  const [formFrequency, setFormFrequency] = useState<ContributionFrequency>('monthly');
  const [formJoinDate, setFormJoinDate] = useState(new Date().toISOString().slice(0, 10));
  const [formTempPassword, setFormTempPassword] = useState('');
  const [formStatus, setFormStatus] = useState<'active' | 'inactive'>('active');
  const [submitting, setSubmitting] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState<{
    committeeId: string;
    fullName: string;
    loginId: string;
    password: string;
  } | null>(null);

  // Admin -> Owner Approval Request Modal state
  const [approvalReqModal, setApprovalReqModal] = useState<{
    member: MemberSummary;
    type: 'member_amount_change' | 'member_edit' | 'member_delete';
  } | null>(null);
  const [reqReason, setReqReason] = useState('');
  const [reqAmountMode, setReqAmountMode] = useState<'paid_deposit' | 'monthly_plan'>('paid_deposit');
  const [reqDirection, setReqDirection] = useState<'increase' | 'decrease'>('increase');
  const [reqDeltaAmount, setReqDeltaAmount] = useState('');
  const [reqNewMonthly, setReqNewMonthly] = useState('');
  const [reqMonthKey, setReqMonthKey] = useState(new Date().toISOString().slice(0, 7));
  const [reqFundId, setReqFundId] = useState('masjid_general');
  const [reqPayMethod, setReqPayMethod] = useState<'Cash' | 'UPI' | 'Bank'>('Cash');
  const [reqEditName, setReqEditName] = useState('');
  const [reqEditPhone, setReqEditPhone] = useState('');
  const [reqEditVillage, setReqEditVillage] = useState('');
  const [reqEditLoginId, setReqEditLoginId] = useState('');
  const [reqEditStatus, setReqEditStatus] = useState<'active' | 'inactive'>('active');

  // Contribution form state (supports 1/3/6/12-month periods & both full/partial per-month payments)
  const [collectPeriodMonths, setCollectPeriodMonths] = useState<ContributionPeriodMonths>(1);
  const [collectStartMonth, setCollectStartMonth] = useState<string>(new Date().toISOString().slice(0, 7));
  const [selectedMonths, setSelectedMonths] = useState<string[]>([]);
  const [monthAmounts, setMonthAmounts] = useState<Record<string, string>>({});
  const [payMethod, setPayMethod] = useState<'Cash' | 'UPI' | 'Bank'>('Cash');
  const [payBankId, setPayBankId] = useState(bankAccounts[0]?.id || 'bank_sbi_committee');
  const [payFundId, setPayFundId] = useState('masjid_general');
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payNotes, setPayNotes] = useState('');
  const [generatingDues, setGeneratingDues] = useState(false);

  const totals = useMemo(() => {
    const active = members.filter((m) => m.status === 'active');
    return {
      totalMembers: members.length,
      activeMembers: active.length,
      expectedMonthly: active.reduce((s, m) => s + m.monthlyAmount, 0),
      totalPaid: members.reduce((s, m) => s + m.totalPaid, 0),
      totalOutstanding: members.reduce((s, m) => s + m.outstandingAmount, 0),
      pendingCount: active.filter((m) => m.outstandingAmount > 0).length,
    };
  }, [members]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return members.filter((m) => {
      if (statusFilter === 'pending' && !(m.status === 'active' && m.outstandingAmount > 0)) return false;
      if (
        statusFilter === 'partial' &&
        !(m.status === 'active' && m.monthHistory.some((mh) => mh.status === 'partial'))
      )
        return false;
      if (statusFilter === 'paid' && !(m.status === 'active' && m.outstandingAmount === 0)) return false;
      if (statusFilter === 'inactive' && m.status !== 'inactive') return false;
      if (
        q &&
        !(
          m.fullName.toLowerCase().includes(q) ||
          m.memberCode.toLowerCase().includes(q) ||
          m.village.toLowerCase().includes(q) ||
          m.phone.toLowerCase().includes(q)
        )
      )
        return false;
      return true;
    });
  }, [members, search, statusFilter]);

  function openAddModal() {
    setFormName('');
    setFormLoginId('');
    setFormPhone('');
    setFormVillage('');
    setFormMonthly('500');
    setFormFrequency('monthly');
    setFormJoinDate(new Date().toISOString().slice(0, 10));
    setFormTempPassword('');
    setShowAddModal(true);
  }

  function openEditModal(m: MemberSummary) {
    if (!isOwner) return;
    setEditMember(m);
    setFormName(m.fullName);
    setFormLoginId(m.memberCode || '');
    setFormPhone(m.phone);
    setFormVillage(m.village);
    setFormMonthly(String(m.monthlyAmount));
    setFormFrequency(m.contributionFrequency || 'monthly');
    setFormJoinDate(m.joiningDate);
    setFormStatus(m.status);
  }

  function openApprovalRequestModal(
    m: MemberSummary,
    type: 'member_amount_change' | 'member_edit' | 'member_delete'
  ) {
    setApprovalReqModal({ member: m, type });
    setReqReason('');
    setReqAmountMode('paid_deposit');
    setReqDirection('increase');
    setReqDeltaAmount('');
    setReqNewMonthly(String(m.monthlyAmount || 500));
    setReqMonthKey(m.pendingMonths[0] || new Date().toISOString().slice(0, 7));
    setReqFundId(funds.find((f) => f.id === 'masjid_general')?.id || funds[0]?.id || 'masjid_general');
    setReqPayMethod('Cash');
    setReqEditName(m.fullName);
    setReqEditPhone(m.phone || '');
    setReqEditVillage(m.village || '');
    setReqEditLoginId(m.memberCode || '');
    setReqEditStatus(m.status);
  }

  async function handleSubmitApprovalRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!approvalReqModal) return;
    const cleanReason = reqReason.trim();
    if (cleanReason.length < 5) {
      onNotify('Please enter a clear reason (at least 5 characters) for the Owner.', 'error');
      return;
    }

    const { member, type } = approvalReqModal;
    let proposedChanges: Record<string, unknown> = {};

    if (type === 'member_amount_change') {
      if (reqAmountMode === 'paid_deposit') {
        const amt = Number(reqDeltaAmount);
        if (!Number.isFinite(amt) || amt <= 0) {
          onNotify('Please enter a valid positive adjustment amount (₹).', 'error');
          return;
        }
        proposedChanges = {
          targetScope: 'paid_deposit',
          adjustmentDirection: reqDirection,
          adjustmentAmount: amt,
          monthKey: reqMonthKey,
          fundId: reqFundId,
          paymentMethod: reqPayMethod,
        };
      } else {
        const nextMonthly = Number(reqNewMonthly);
        if (!Number.isFinite(nextMonthly) || nextMonthly < 50) {
          onNotify('New monthly amount must be at least ₹50.', 'error');
          return;
        }
        proposedChanges = {
          targetScope: 'monthly_plan',
          newMonthlyAmount: nextMonthly,
        };
      }
    } else if (type === 'member_edit') {
      proposedChanges = {
        fullName: reqEditName.trim(),
        phone: reqEditPhone.trim(),
        village: reqEditVillage.trim(),
        memberCode: reqEditLoginId.trim() || member.memberCode,
        status: reqEditStatus,
      };
    } else {
      proposedChanges = {
        action: 'delete_or_deactivate',
        memberCode: member.memberCode,
        fullName: member.fullName,
      };
    }

    setSubmitting(true);
    try {
      await apiRequest('/api/approval-requests', {
        method: 'POST',
        body: {
          requestType: type,
          targetMemberId: member.id,
          proposedChanges,
          reason: cleanReason,
        },
      });
      setApprovalReqModal(null);
      setReqReason('');
      onRefresh();
      onNotify(
        'Request sent to Committee Owner for approval. Changes will apply only after Owner approves.',
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Failed to submit Owner approval request.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  function applyCollectionPeriod(
    member: MemberSummary,
    startMonthKey: string,
    periodMonths: ContributionPeriodMonths
  ) {
    const cleanStart = /^\d{4}-\d{2}$/.test(startMonthKey)
      ? startMonthKey
      : member.pendingMonths[0] || new Date().toISOString().slice(0, 7);
    const monthsList = Array.from({ length: periodMonths }, (_, idx) =>
      shiftMonthKeyClient(cleanStart, idx)
    );
    setCollectStartMonth(cleanStart);
    setCollectPeriodMonths(periodMonths);
    setSelectedMonths(monthsList);
    setMonthAmounts((prev) => {
      const next: Record<string, string> = { ...prev };
      for (const mk of monthsList) {
        const mh = member.monthHistory.find((x) => x.monthKey === mk);
        if (mh && mh.remaining > 0) {
          next[mk] = String(mh.remaining);
        } else {
          next[mk] = String(member.monthlyAmount);
        }
      }
      return next;
    });
  }

  function openCollectModal(m: MemberSummary) {
    setCollectMember(m);
    const defaultStart = m.pendingMonths[0] || new Date().toISOString().slice(0, 7);
    const defaultPeriod = (getPeriodOptionByMonths(m.contributionPeriodMonths).months ||
      1) as ContributionPeriodMonths;
    const initAmounts: Record<string, string> = {};
    for (const mh of m.monthHistory) {
      if (mh.remaining > 0) initAmounts[mh.monthKey] = String(mh.remaining);
    }
    const defaultMonths = Array.from({ length: defaultPeriod }, (_, idx) =>
      shiftMonthKeyClient(defaultStart, idx)
    );
    for (const mk of defaultMonths) {
      if (!initAmounts[mk]) initAmounts[mk] = String(m.monthlyAmount);
    }
    setCollectStartMonth(defaultStart);
    setCollectPeriodMonths(defaultPeriod);
    setSelectedMonths(defaultMonths);
    setMonthAmounts(initAmounts);
    setPayMethod('Cash');
    setPayFundId(funds.find((f) => f.id === 'masjid_general')?.id || funds[0]?.id || 'masjid_general');
    setPayBankId(bankAccounts[0]?.id || 'bank_sbi_committee');
    setPayDate(new Date().toISOString().slice(0, 10));
    setPayNotes('');
  }

  async function handleGenerateMonthlyDues() {
    setGeneratingDues(true);
    try {
      const res = await apiRequest<{ monthKey: string; generatedCount: number }>('/api/contributions/generate', {
        method: 'POST',
        body: {},
      });
      onRefresh();
      onNotify(
        res.generatedCount > 0
          ? `Generated ${res.generatedCount} new monthly due record(s) up to ${res.monthKey}.`
          : `All monthly dues up to ${res.monthKey} are already up to date (0 duplicates created).`,
        'success'
      );
    } catch (err: any) {
      onNotify(err.message || 'Failed to generate monthly dues', 'error');
    } finally {
      setGeneratingDues(false);
    }
  }

  async function handleSaveNewMember(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const periodOpt = getPeriodOptionByFrequency(formFrequency);
      const res = await apiRequest<{ memberCode: string; temporaryPassword?: string; defaultPassword: string }>('/api/members', {
        method: 'POST',
        body: {
          fullName: formName,
          memberCode: formLoginId.trim() || undefined,
          phone: formPhone,
          village: formVillage,
          monthlyAmount: Number(formMonthly),
          contributionFrequency: periodOpt.frequency,
          contributionPeriodMonths: periodOpt.months,
          joiningDate: formJoinDate,
          password: formTempPassword.trim() || undefined,
        },
      });
      const assignedPass = res.temporaryPassword || res.defaultPassword;
      setCreatedCredentials({
        committeeId: committee?.committeeId || user.committeeId || 'CMT-SGN-0001',
        fullName: formName.trim(),
        loginId: res.memberCode,
        password: assignedPass,
      });
      setShowAddModal(false);
      onRefresh();
      onNotify(
        `Member ${res.memberCode} created! Easy Login ID: ${res.memberCode} · Password: ${assignedPass}`,
        'success'
      );
    } catch (err: any) {
      onNotify(err.message || 'Failed to add member', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePromoteMemberToAdmin(e: React.FormEvent) {
    e.preventDefault();
    if (!promoteTarget) return;
    setSubmitting(true);
    try {
      await apiRequest('/api/admin/roles/promote', {
        method: 'POST',
        body: {
          userId: promoteTarget.userId || undefined,
          memberId: promoteTarget.id,
          reason: promoteReason.trim() || `Promoted ${promoteTarget.fullName} (${promoteTarget.memberCode}) from Member to Admin`,
        },
      });
      onNotify(
        `${promoteTarget.fullName} (${promoteTarget.memberCode}) promoted to Admin. Logged in Audit Trail & Owner notified.`,
        'success'
      );
      setPromoteTarget(null);
      setPromoteReason('');
      onRefresh();
    } catch (err: any) {
      onNotify(err?.message || 'Could not promote member to Admin.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function ensureMemberSyncedBeforeMutation(member: MemberSummary): Promise<Record<string, any> | undefined> {
    // Sync latest member record from Firestore first so backend SQLite never returns "Member not found."
    const fsData = await fetchMemberProfileFromFirestore(committee, member.id).catch(() => null);
    const merged: MemberSummary = fsData?.member
      ? {
          ...member,
          ...fsData.member,
          monthHistory:
            fsData.monthHistory && fsData.monthHistory.length > member.monthHistory.length
              ? fsData.monthHistory
              : member.monthHistory,
        }
      : member;
    const memberFallback = buildMemberFallbackPayload(merged);
    if (memberFallback) {
      await apiRequest('/api/members/sync-from-firestore', {
        method: 'POST',
        skipCloudCommit: true,
        body: { member: memberFallback },
      }).catch(() => {});
    }
    return memberFallback;
  }

  async function handleUpdateMember(e: React.FormEvent) {
    e.preventDefault();
    if (!editMember) return;
    setSubmitting(true);
    try {
      const memberFallback = await ensureMemberSyncedBeforeMutation(editMember);
      const periodOpt = getPeriodOptionByFrequency(formFrequency);
      await apiRequest(`/api/members/${editMember.id}`, {
        method: 'PUT',
        body: {
          fullName: formName,
          memberCode: formLoginId.trim() || undefined,
          phone: formPhone,
          village: formVillage,
          monthlyAmount: Number(formMonthly),
          contributionFrequency: periodOpt.frequency,
          contributionPeriodMonths: periodOpt.months,
          joiningDate: formJoinDate,
          status: formStatus,
          memberFallback,
        },
      });
      setEditMember(null);
      onRefresh();
      onNotify(`Updated member ${formLoginId.trim() || editMember.memberCode}`, 'success');
    } catch (err: any) {
      onNotify(err.message || 'Failed to update member', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeactivateMember(m: MemberSummary) {
    try {
      await apiRequest(`/api/members/${m.id}`, { method: 'DELETE' });
      onRefresh();
      onNotify(`${m.fullName} updated (financial history preserved)`, 'success');
    } catch (err: any) {
      onNotify(err.message || 'Action failed', 'error');
    }
  }

  async function handleRecordContribution(e: React.FormEvent) {
    e.preventDefault();
    if (!collectMember || selectedMonths.length === 0) return;
    const monthPayments = selectedMonths
      .map((mk) => ({
        monthKey: mk,
        amount: Number(monthAmounts[mk] ?? collectMember.monthlyAmount),
      }))
      .filter((mp) => mp.amount > 0);
    if (monthPayments.length === 0) {
      onNotify('Enter a positive ₹ amount for at least one selected month.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const memberFallback = await ensureMemberSyncedBeforeMutation(collectMember);
      const periodOpt = getPeriodOptionByMonths(collectPeriodMonths);
      const res = await apiRequest<{ txnNumber: string; totalAmount: number; periodLabel?: string }>(
        `/api/members/${collectMember.id}/contributions`,
        {
          method: 'POST',
          body: {
            monthPayments,
            contributionFrequency: periodOpt.frequency,
            contributionPeriodMonths: collectPeriodMonths,
            startMonthKey: collectStartMonth,
            paymentMethod: payMethod,
            bankAccountId: payMethod === 'Cash' ? null : payBankId,
            fundId: payFundId,
            date: payDate,
            notes: payNotes,
            memberFallback,
          },
        }
      );
      setCollectMember(null);
      onRefresh();
      onNotify(
        `Recorded ₹${res.totalAmount.toLocaleString('en-IN')}${res.periodLabel ? ` (${res.periodLabel})` : ''} · Receipt ${res.txnNumber}`,
        'success'
      );
    } catch (err: any) {
      onNotify(err.message || 'Failed to record contribution', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  function toggleMonth(mk: string) {
    setSelectedMonths((prev) => {
      if (prev.includes(mk)) return prev.filter((x) => x !== mk);
      if (collectMember && !monthAmounts[mk]) {
        const mh = collectMember.monthHistory.find((x) => x.monthKey === mk);
        setMonthAmounts((cur) => ({ ...cur, [mk]: String(mh?.remaining || collectMember.monthlyAmount) }));
      }
      return [...prev, mk];
    });
  }

  const canReviewSignups =
    isOwnerRole(user.role) || (isAdmin && Boolean(user.permissions?.canManageMembers));

  return (
    <div className="space-y-6">
      {canReviewSignups && (
        <PendingSignupsPanel
          onApproved={onRefresh}
          onNotify={onNotify}
        />
      )}

      {createdCredentials && (
        <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
              Member Created — Easy Login Credentials ({createdCredentials.fullName})
            </div>
            <div className="text-xs text-emerald-800 dark:text-emerald-300 flex flex-wrap gap-x-4 gap-y-1">
              <span>Committee ID: <strong className="font-mono">{createdCredentials.committeeId}</strong></span>
              <span>Login ID: <strong className="font-mono">{createdCredentials.loginId}</strong></span>
              <span>Password: <strong className="font-mono">{createdCredentials.password}</strong></span>
            </div>
            <div className="text-[11px] text-emerald-700/80 dark:text-emerald-400/80">
              Member can later change their own Login ID and Password anytime inside My Profile → Settings.
            </div>
          </div>
          <button
            type="button"
            onClick={() => setCreatedCredentials(null)}
            className="px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 text-xs font-semibold text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">Active Members / Monthly Expected</div>
          <div className="text-xl font-bold font-data text-slate-900 dark:text-slate-100 mt-1">
            {toDisplayDigits(totals.activeMembers, numerals)} · {formatINR(totals.expectedMonthly, numerals)}
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">{t(lang, 'contributionsReceived')}</div>
          <div className="text-xl font-bold font-data text-emerald-700 dark:text-emerald-400 mt-1">
            {formatINR(totals.totalPaid, numerals)}
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">{t(lang, 'outstandingContributions')}</div>
          <div className="text-xl font-bold font-data text-rose-700 dark:text-rose-400 mt-1">
            {formatINR(totals.totalOutstanding, numerals)}
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">Members With Pending Dues</div>
          <div className="text-xl font-bold font-data text-amber-700 dark:text-amber-400 mt-1">
            {toDisplayDigits(totals.pendingCount, numerals)} / {toDisplayDigits(totals.activeMembers, numerals)}
          </div>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, Member ID (M001), or village..."
            className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 overflow-x-auto">
            {(['all', 'pending', 'partial', 'paid', 'inactive'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setStatusFilter(f)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap min-h-[36px] ${
                  statusFilter === f
                    ? 'bg-white dark:bg-[#192822] text-[#0B4F32] dark:text-emerald-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {t(lang, f)}
              </button>
            ))}
          </div>

          {isAdmin && (
            <>
              <button
                type="button"
                disabled={generatingDues}
                onClick={handleGenerateMonthlyDues}
                className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121D18] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${generatingDues ? 'animate-spin' : ''}`} />
                <span>{generatingDues ? 'Syncing...' : 'Generate Dues'}</span>
              </button>
              <button
                type="button"
                onClick={openAddModal}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>{t(lang, 'addMember')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Member Directory List */}
      <div className="rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 divide-y divide-slate-200 dark:divide-slate-800">
        {filtered.map((m) => {
          const isExpanded = expandedId === m.id;
          return (
            <div key={m.id} className="p-4 sm:p-5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <button
                  type="button"
                  onClick={() => setExpandedId(isExpanded ? null : m.id)}
                  className="text-left flex items-start sm:items-center gap-3.5 flex-1 min-w-0"
                >
                  <div className="w-11 h-11 rounded-full bg-emerald-900/10 dark:bg-emerald-400/10 text-[#0B4F32] dark:text-emerald-300 font-bold text-sm flex items-center justify-center shrink-0">
                    {m.memberCode}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-base font-bold text-slate-900 dark:text-slate-100">
                        {m.fullName}
                      </span>
                      {m.userRole && m.userRole !== 'member' && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold uppercase tracking-wide">
                          {m.userRole === 'owner' ? 'Owner' : 'Admin'}
                        </span>
                      )}
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        · {m.village}
                        {!m.isPrivateRedacted && m.phone ? ` · ${m.phone}` : ''}
                      </span>
                      {m.status === 'inactive' && (
                        <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">
                          · {t(lang, 'inactive')}
                        </span>
                      )}
                    </div>
                    {m.isPrivateRedacted ? (
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5">
                        <Lock className="w-3 h-3 shrink-0" />
                        <span>Committee Directory Member · Joined {m.joiningDate} · Personal financial details are private</span>
                      </div>
                    ) : (
                      <div className="text-xs text-slate-600 dark:text-slate-400 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span>
                          Monthly: <strong className="font-data text-slate-900 dark:text-slate-200">{formatINR(m.monthlyAmount, numerals)}</strong>
                          {(m.contributionPeriodMonths || 1) > 1 && (
                            <span className="ml-1.5 text-[11px] font-semibold text-[#0B4F32] dark:text-emerald-400">
                              ({getPeriodOptionByMonths(m.contributionPeriodMonths).shortLabel} · {formatINR(m.monthlyAmount * (m.contributionPeriodMonths || 1), numerals)})
                            </span>
                          )}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t(lang, 'paidMonths')}: <strong className="font-data text-emerald-700 dark:text-emerald-400">{formatINR(m.totalPaid, numerals)}</strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        {m.outstandingAmount > 0 ? (
                          <span className="text-rose-700 dark:text-rose-400 font-semibold">
                            {t(lang, 'outstanding')}: <span className="font-data">{formatINR(m.outstandingAmount, numerals)}</span> ({toDisplayDigits(m.pendingMonthsCount, numerals)} {t(lang, 'monthsPending')} · {t(lang, 'pendingSince')}: {m.pendingSince ? formatMonthKey(m.pendingSince, lang, numerals) : '-'})
                          </span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                            {m.status === 'active' ? t(lang, 'upToDate') : 'Inactive Account'}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <span className="text-slate-400 shrink-0">
                    {isExpanded ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
                  </span>
                </button>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {/* Direct Audio & Video Call Icons for active same-committee members */}
                  {m.status === 'active' && m.userId && m.userId !== user.id && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void callingClient.startOutgoingCall({
                            targetUserId: m.userId!,
                            targetName: m.fullName,
                            targetUsername: m.memberCode,
                            targetRole: m.userRole || 'member',
                            targetPhoneCallable: m.isPrivateRedacted ? '' : m.phone || '',
                            callType: 'in_app_audio',
                          })
                        }
                        aria-label={`Audio Call ${m.fullName}`}
                        title={`In-App Audio Call ${m.fullName}`}
                        className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                      >
                        <PhoneCall className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void callingClient.startOutgoingCall({
                            targetUserId: m.userId!,
                            targetName: m.fullName,
                            targetUsername: m.memberCode,
                            targetRole: m.userRole || 'member',
                            targetPhoneCallable: m.isPrivateRedacted ? '' : m.phone || '',
                            callType: 'in_app_video',
                          })
                        }
                        aria-label={`Video Call ${m.fullName}`}
                        title={`In-App Video Call ${m.fullName}`}
                        className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                      >
                        <Video className="w-4 h-4" />
                      </button>
                    </>
                  )}

                  {/* View Individual Profile: Owner sees all; Admin sees regular members; Member sees ONLY self */}
                  {(isOwner || (isAdmin && (!m.userRole || m.userRole === 'member')) || (!isAdmin && m.id === user.memberId)) && (
                    <button
                      type="button"
                      onClick={() => setProfileTargetUserId(m.userId || m.id)}
                      className="min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Profile</span>
                    </button>
                  )}

                  {/* Strictly Owner-Only: Promote Member -> Admin (Admin cannot add/remove Admins) */}
                  {isOwner && m.status === 'active' && (!m.userRole || m.userRole === 'member') && (
                    <button
                      type="button"
                      onClick={() => {
                        setPromoteTarget(m);
                        setPromoteReason('');
                      }}
                      title="Owner Only: Promote Member to Committee Admin"
                      className="min-h-[40px] px-3 py-2 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Shield className="w-3.5 h-3.5" />
                      <span>Promote to Admin</span>
                    </button>
                  )}

                  {isAdmin && m.status === 'active' && (
                    <button
                      type="button"
                      onClick={() => openCollectModal(m)}
                      className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <IndianRupee className="w-3.5 h-3.5" />
                      <span>{t(lang, 'recordContribution')}</span>
                    </button>
                  )}

                  {/* Admin (non-Owner): Must request Owner Approval for Amount ± / Member Edit / Member Delete */}
                  {isAdmin && !isOwner && (
                    <>
                      <button
                        type="button"
                        onClick={() => openApprovalRequestModal(m, 'member_amount_change')}
                        title="Send Owner Approval Request to Increase / Decrease Member Amount"
                        className="min-h-[40px] px-2.5 py-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        <span>Req. Amount ±</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openApprovalRequestModal(m, 'member_edit')}
                        title="Send Owner Approval Request to Edit Member Details"
                        className="min-h-[40px] px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Req. Edit</span>
                      </button>
                      {m.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => openApprovalRequestModal(m, 'member_delete')}
                          title="Send Owner Approval Request to Delete / Deactivate Member"
                          className="min-h-[40px] px-2.5 py-2 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          <span>Req. Delete</span>
                        </button>
                      )}
                    </>
                  )}

                  {/* Strictly Owner-Only: Edit Member details/amount & Remove/Deactivate Member */}
                  {isOwner && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEditModal(m)}
                        aria-label={`Edit ${m.fullName}`}
                        title="Owner Only: Edit Member"
                        className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      {m.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => handleDeactivateMember(m)}
                          aria-label={`Deactivate ${m.fullName}`}
                          title="Owner Only: Remove / Deactivate member (preserves history)"
                          className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                        >
                          <UserX className="w-4 h-4" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Expanded Monthly Contribution Matrix */}
              {isExpanded && (
                <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800/80">
                  {m.isPrivateRedacted ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                      <Lock className="w-3.5 h-3.5" />
                      Individual payment history and private contact details of other members are protected for privacy. Open your own profile to view your personal financial history.
                    </p>
                  ) : (
                    <>
                      <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2.5">
                        Monthly Payment Ledger (Joined {m.joiningDate})
                      </div>
                      {m.monthHistory.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">No active billing months.</p>
                      ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {m.monthHistory.map((mh) => (
                        <div
                          key={mh.monthKey}
                          className={`p-3 rounded-xl border ${
                            mh.status === 'paid'
                              ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200/80 dark:border-emerald-900/50'
                              : mh.status === 'partial'
                              ? 'bg-amber-50/60 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-900/50'
                              : 'bg-rose-50/50 dark:bg-rose-950/20 border-rose-200/80 dark:border-rose-900/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                              {formatMonthKey(mh.monthKey, lang, numerals)}
                            </span>
                            <span
                              className={`text-[11px] font-semibold ${
                                mh.status === 'paid'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : mh.status === 'partial'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-rose-700 dark:text-rose-400'
                              }`}
                            >
                              {mh.status === 'paid'
                                ? 'Paid'
                                : mh.status === 'partial'
                                ? 'Partial'
                                : mh.dueStatus === 'overdue'
                                ? 'Overdue'
                                : 'Not Paid'}
                            </span>
                          </div>
                          <div className="mt-1.5 text-sm font-bold font-data text-slate-900 dark:text-slate-100">
                            {mh.status === 'paid'
                              ? formatINR(mh.paid, numerals)
                              : `${formatINR(mh.paid, numerals)} / ${formatINR(mh.expected, numerals)}`}
                          </div>
                          {mh.status === 'paid' ? (
                            <div className="mt-2 space-y-1">
                              {mh.periodMonths && mh.periodMonths > 1 && (
                                <div className="text-[10px] font-semibold text-[#0B4F32] dark:text-emerald-400">
                                  {mh.periodLabel || `${mh.periodMonths} Months Plan`}
                                </div>
                              )}
                              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                                <span>{mh.paidDate} · {mh.paymentMethod}</span>
                                <button
                                  type="button"
                                  onClick={() => downloadMemberReceiptPDF(m, mh)}
                                  className="inline-flex items-center gap-1 font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>PDF</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="mt-2 text-[11px] text-rose-700 dark:text-rose-400">
                              Due: {formatINR(mh.remaining, numerals)}
                            </div>
                          )}
                        </div>
                      ))}
                      </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            No committee members match the current search or filter.
          </div>
        )}
      </div>

      {/* Add Member Modal (Admin only) */}
      {showAddModal && isAdmin && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t(lang, 'addMember')}</h3>
              <button type="button" onClick={() => setShowAddModal(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveNewMember} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Easy Login ID (Optional)
                  </label>
                  <input
                    type="text"
                    value={formLoginId}
                    onChange={(e) => setFormLoginId(e.target.value)}
                    placeholder="e.g. rahim01 (auto if blank)"
                    maxLength={24}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Mobile Number *</label>
                  <input
                    type="text"
                    required
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Monthly Amount (₹) *</label>
                  <input
                    type="number"
                    min={50}
                    required
                    value={formMonthly}
                    onChange={(e) => setFormMonthly(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Village / Mohalla *</label>
                  <input
                    type="text"
                    required
                    placeholder="Enter village / locality"
                    value={formVillage}
                    onChange={(e) => setFormVillage(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Joining Date *</label>
                  <input
                    type="date"
                    required
                    value={formJoinDate}
                    onChange={(e) => setFormJoinDate(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Contribution Plan / Frequency (चंदा अवधि)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {CONTRIBUTION_PERIOD_OPTIONS.map((opt) => {
                    const active = formFrequency === opt.frequency;
                    const cycleTotal = (Number(formMonthly) || 0) * opt.months;
                    return (
                      <button
                        key={opt.frequency}
                        type="button"
                        onClick={() => setFormFrequency(opt.frequency)}
                        className={`px-3 py-2 rounded-xl border text-left transition-colors ${
                          active
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-[#0B4F32] text-[#0B4F32] dark:text-emerald-300'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <div className="text-xs font-bold">{opt.shortLabel} · {opt.labelHi}</div>
                        <div className="text-[11px] font-data opacity-80">
                          {formatINR(cycleTotal, numerals)} / {opt.months}m
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Temporary Password (optional — defaults to Member@123)
                </label>
                <input
                  type="text"
                  minLength={6}
                  placeholder="Member@123"
                  value={formTempPassword}
                  onChange={(e) => setFormTempPassword(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono"
                />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Member can log in using their assigned Member ID or Mobile Number + temporary password, and can update their own password inside My Profile.
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium"
                >
                  {t(lang, 'cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-sm font-semibold"
                >
                  {submitting ? 'Saving...' : t(lang, 'saveChanges')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Promote Member to Admin Confirmation Modal (Strictly Owner Only) */}
      {promoteTarget && isOwner && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Shield className="w-5 h-5 text-emerald-600" />
                Promote Member to Admin
              </h3>
              <button type="button" onClick={() => setPromoteTarget(null)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 mb-4">
              Promote <strong>{promoteTarget.fullName}</strong> ({promoteTarget.memberCode}) from <strong>Member</strong> to <strong>Committee Admin</strong>. This action is recorded in the immutable Audit Log and immediately notifies the Committee Owner.
            </p>
            <form onSubmit={handlePromoteMemberToAdmin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Reason for Promotion (Audit Log)
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={promoteReason}
                  onChange={(e) => setPromoteReason(e.target.value)}
                  placeholder="e.g., Appointed to help with monthly chanda collection"
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPromoteTarget(null)}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  {t(lang, 'cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold"
                >
                  {submitting ? 'Promoting...' : 'Confirm Promote to Admin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Individual Profile Drawer / Modal */}
      {profileTargetUserId && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
          <div className="w-full max-w-5xl max-h-[90vh] overflow-y-auto rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 sm:p-6">
            <UserProfileView
              user={user}
              targetUserId={profileTargetUserId}
              fallbackMember={
                members.find(
                  (m) =>
                    m.id === profileTargetUserId ||
                    m.userId === profileTargetUserId ||
                    `usr_${m.id}` === profileTargetUserId
                ) || null
              }
              committee={committee}
              transactions={transactions}
              funds={funds}
              lang={lang}
              numeralSystem={numerals}
              onProfileUpdated={onRefresh}
              onClose={() => setProfileTargetUserId(null)}
              embedded
            />
          </div>
        </div>
      )}

      {/* Edit Member Modal (Strictly Owner-Only) */}
      {editMember && isOwner && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Edit Member ({editMember.memberCode})
              </h3>
              <button type="button" onClick={() => setEditMember(null)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleUpdateMember} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Easy Login ID</label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={24}
                    value={formLoginId}
                    onChange={(e) => setFormLoginId(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Mobile Number</label>
                  <input
                    type="text"
                    required
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Monthly Amount (₹)</label>
                  <input
                    type="number"
                    min={50}
                    required
                    value={formMonthly}
                    onChange={(e) => setFormMonthly(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Village</label>
                  <input
                    type="text"
                    required
                    value={formVillage}
                    onChange={(e) => setFormVillage(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Status</label>
                  <select
                    value={formStatus}
                    onChange={(e) => setFormStatus(e.target.value as 'active' | 'inactive')}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Contribution Plan / Frequency (चंदा अवधि)
                </label>
                <select
                  value={formFrequency}
                  onChange={(e) => setFormFrequency(e.target.value as ContributionFrequency)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  {CONTRIBUTION_PERIOD_OPTIONS.map((opt) => (
                    <option key={opt.frequency} value={opt.frequency}>
                      {opt.labelEn} / {opt.labelHi} ({formatINR((Number(formMonthly) || 0) * opt.months, numerals)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditMember(null)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium"
                >
                  {t(lang, 'cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-sm font-semibold"
                >
                  {submitting ? 'Updating...' : t(lang, 'saveChanges')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Contribution Modal */}
      {collectMember && isAdmin && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {t(lang, 'recordContribution')}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {collectMember.fullName} ({collectMember.memberCode}) · {formatINR(collectMember.monthlyAmount, numerals)}/month
                </p>
              </div>
              <button type="button" onClick={() => setCollectMember(null)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleRecordContribution} className="space-y-4">
              {/* Contribution Duration / Frequency Selector: 1M, 3M, 6M, 12M */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Contribution Period / Duration (चंदा अवधि चुनें) *
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Start Month:</span>
                    <input
                      type="month"
                      value={collectStartMonth}
                      onChange={(e) => {
                        if (e.target.value) {
                          applyCollectionPeriod(collectMember, e.target.value, collectPeriodMonths);
                        }
                      }}
                      className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-data"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {CONTRIBUTION_PERIOD_OPTIONS.map((opt) => {
                    const active = collectPeriodMonths === opt.months;
                    const expectedTotal = collectMember.monthlyAmount * opt.months;
                    return (
                      <button
                        key={opt.frequency}
                        type="button"
                        onClick={() => applyCollectionPeriod(collectMember, collectStartMonth, opt.months)}
                        className={`min-h-[54px] px-2.5 py-2 rounded-xl border text-left transition-colors ${
                          active
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 border-[#0B4F32] text-[#0B4F32] dark:text-emerald-300 ring-1 ring-[#0B4F32]/40'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <div className="text-xs font-bold leading-tight">{opt.shortLabel}</div>
                        <div className="text-[10px] opacity-80 leading-tight mt-0.5">{opt.labelHi}</div>
                        <div className="text-[11px] font-data font-semibold mt-1">
                          {formatINR(expectedTotal, numerals)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2">
                  Covered Months (Pending &amp; Advance) — tap any month to toggle *
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-44 overflow-y-auto pr-0.5">
                  {Array.from(
                    new Set([
                      ...collectMember.pendingMonths,
                      ...selectedMonths,
                      ...(collectMember.pendingMonths.length === 0 && selectedMonths.length === 0
                        ? [new Date().toISOString().slice(0, 7)]
                        : []),
                    ])
                  )
                    .sort()
                    .map((mk) => {
                      const checked = selectedMonths.includes(mk);
                      const mh = collectMember.monthHistory.find((x) => x.monthKey === mk);
                      const isAdvance = !mh;
                      return (
                        <button
                          key={mk}
                          type="button"
                          onClick={() => toggleMonth(mk)}
                          className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors ${
                            checked
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-[#0B4F32] text-[#0B4F32] dark:text-emerald-300'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 text-xs font-semibold">
                            <span>{formatMonthKey(mk, lang, numerals)}</span>
                            {checked && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </div>
                          <div className="text-[11px] font-data opacity-80">
                            {isAdvance
                              ? `Advance: ${formatINR(collectMember.monthlyAmount, numerals)}`
                              : `Due: ${formatINR(mh?.remaining ?? collectMember.monthlyAmount, numerals)}`}
                          </div>
                        </button>
                      );
                    })}
                </div>
              </div>

              {selectedMonths.length > 0 && (
                <div className="space-y-2 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    Exact Payment Per Month (edit to record partial payment)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-0.5">
                    {[...selectedMonths].sort().map((mk) => {
                      const mh = collectMember.monthHistory.find((x) => x.monthKey === mk);
                      const maxDue = mh && mh.remaining > 0 ? mh.remaining : collectMember.monthlyAmount;
                      return (
                        <div key={mk} className="flex items-center justify-between gap-2 bg-white dark:bg-[#121D18] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700">
                          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {formatMonthKey(mk, lang, numerals)}
                            <span className="block text-[10px] font-normal text-slate-500">
                              {mh ? `Rem: ${formatINR(maxDue, numerals)}` : `Advance: ${formatINR(maxDue, numerals)}`}
                            </span>
                          </div>
                          <input
                            type="number"
                            min={1}
                            required
                            value={monthAmounts[mk] ?? String(maxDue)}
                            onChange={(e) =>
                              setMonthAmounts((cur) => ({ ...cur, [mk]: e.target.value }))
                            }
                            className="w-24 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-data font-bold text-right"
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="p-3 rounded-xl bg-[#F6F8F7] dark:bg-[#0D1612] flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {getPeriodOptionByMonths(selectedMonths.length === collectPeriodMonths ? collectPeriodMonths : 1).labelEn} ({selectedMonths.length} month{selectedMonths.length === 1 ? '' : 's'})
                  </div>
                  {selectedMonths.length > 0 && (
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {(() => {
                        const sorted = [...selectedMonths].sort();
                        return sorted.length === 1
                          ? formatMonthKey(sorted[0], lang, numerals)
                          : `${formatMonthKey(sorted[0], lang, numerals)} – ${formatMonthKey(sorted[sorted.length - 1], lang, numerals)}`;
                      })()}
                    </div>
                  )}
                </div>
                <span className="text-lg font-bold font-data text-[#0B4F32] dark:text-emerald-400 shrink-0">
                  {formatINR(
                    selectedMonths.reduce(
                      (sum, mk) => sum + Number(monthAmounts[mk] ?? collectMember.monthlyAmount ?? 0),
                      0
                    ),
                    numerals
                  )}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Fund Account</label>
                  <select
                    value={payFundId}
                    onChange={(e) => setPayFundId(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    {funds
                      .filter((f) => f.id === 'masjid_general' || f.id === 'madrasa_general')
                      .map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.nameEn}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Payment Method</label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as 'Cash' | 'UPI' | 'Bank')}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    <option value="Cash">Cash</option>
                    <option value="UPI">UPI</option>
                    <option value="Bank">Bank Transfer</option>
                  </select>
                </div>
              </div>

              {payMethod !== 'Cash' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Deposited Into Bank</label>
                  <select
                    value={payBankId}
                    onChange={(e) => setPayBankId(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  >
                    {bankAccounts.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.bankName} — {b.accountName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Date</label>
                  <input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Remarks (Optional)</label>
                  <input
                    type="text"
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                    placeholder="UTR or counter note"
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCollectMember(null)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium"
                >
                  {t(lang, 'cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting || selectedMonths.length === 0}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] disabled:opacity-50 text-white text-sm font-semibold"
                >
                  {submitting ? 'Recording...' : 'Confirm & Issue Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Admin -> Owner Approval Request Modal (Amount ± / Edit / Delete) */}
      {approvalReqModal && isAdmin && !isOwner && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {approvalReqModal.type === 'member_amount_change'
                    ? 'Request Member Amount Update'
                    : approvalReqModal.type === 'member_edit'
                    ? 'Request Member Profile Edit'
                    : 'Request Member Deletion'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {approvalReqModal.member.fullName} ({approvalReqModal.member.memberCode}) · Sent to Owner for Approval
                </p>
              </div>
              <button
                type="button"
                onClick={() => setApprovalReqModal(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mb-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
              Admin cannot directly modify or delete member records. This request will be saved and applied only after the Committee Owner approves it.
            </div>

            <form onSubmit={handleSubmitApprovalRequest} className="space-y-3.5">
              {approvalReqModal.type === 'member_amount_change' && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setReqAmountMode('paid_deposit')}
                      className={`min-h-[40px] px-3 py-2 rounded-xl border text-xs font-semibold ${
                        reqAmountMode === 'paid_deposit'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-[#0B4F32] text-[#0B4F32] dark:text-emerald-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Paid Deposit (± ₹)
                    </button>
                    <button
                      type="button"
                      onClick={() => setReqAmountMode('monthly_plan')}
                      className={`min-h-[40px] px-3 py-2 rounded-xl border text-xs font-semibold ${
                        reqAmountMode === 'monthly_plan'
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-[#0B4F32] text-[#0B4F32] dark:text-emerald-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      Monthly Plan Amount
                    </button>
                  </div>

                  {reqAmountMode === 'paid_deposit' ? (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setReqDirection('increase')}
                          className={`min-h-[40px] px-3 py-2 rounded-xl border text-xs font-bold ${
                            reqDirection === 'increase'
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          + Increase Amount
                        </button>
                        <button
                          type="button"
                          onClick={() => setReqDirection('decrease')}
                          className={`min-h-[40px] px-3 py-2 rounded-xl border text-xs font-bold ${
                            reqDirection === 'decrease'
                              ? 'bg-rose-600 text-white border-rose-600'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          − Decrease Amount
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Adjustment Amount (₹) *
                          </label>
                          <input
                            type="number"
                            min={1}
                            required
                            value={reqDeltaAmount}
                            onChange={(e) => setReqDeltaAmount(e.target.value)}
                            placeholder="e.g. 500"
                            className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Target Month
                          </label>
                          <input
                            type="month"
                            value={reqMonthKey}
                            onChange={(e) => setReqMonthKey(e.target.value)}
                            className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Fund
                          </label>
                          <select
                            value={reqFundId}
                            onChange={(e) => setReqFundId(e.target.value)}
                            className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                          >
                            {funds.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.nameEn}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                            Method
                          </label>
                          <select
                            value={reqPayMethod}
                            onChange={(e) => setReqPayMethod(e.target.value as 'Cash' | 'UPI' | 'Bank')}
                            className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                          >
                            <option value="Cash">Cash</option>
                            <option value="UPI">UPI</option>
                            <option value="Bank">Bank</option>
                          </select>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        New Monthly Amount (Current: {formatINR(approvalReqModal.member.monthlyAmount, numerals)}) *
                      </label>
                      <input
                        type="number"
                        min={50}
                        required
                        value={reqNewMonthly}
                        onChange={(e) => setReqNewMonthly(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data"
                      />
                    </div>
                  )}
                </>
              )}

              {approvalReqModal.type === 'member_edit' && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Proposed Full Name *
                      </label>
                      <input
                        type="text"
                        required
                        value={reqEditName}
                        onChange={(e) => setReqEditName(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Proposed Login ID
                      </label>
                      <input
                        type="text"
                        value={reqEditLoginId}
                        onChange={(e) => setReqEditLoginId(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Mobile Number
                      </label>
                      <input
                        type="text"
                        value={reqEditPhone}
                        onChange={(e) => setReqEditPhone(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                        Village / Mohalla
                      </label>
                      <input
                        type="text"
                        value={reqEditVillage}
                        onChange={(e) => setReqEditVillage(e.target.value)}
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Status</label>
                    <select
                      value={reqEditStatus}
                      onChange={(e) => setReqEditStatus(e.target.value as 'active' | 'inactive')}
                      className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                    >
                      <option value="active">Active</option>
                      <option value="inactive">Inactive</option>
                    </select>
                  </div>
                </>
              )}

              {approvalReqModal.type === 'member_delete' && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-200">
                  Requesting Owner approval to remove/deactivate <strong>{approvalReqModal.member.fullName}</strong> ({approvalReqModal.member.memberCode}). Existing payment receipts and ledger history remain safely preserved.
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Reason for Owner Approval * (min 5 characters)
                </label>
                <textarea
                  required
                  minLength={5}
                  maxLength={500}
                  rows={3}
                  value={reqReason}
                  onChange={(e) => setReqReason(e.target.value)}
                  placeholder="Explain clearly why this change is needed..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setApprovalReqModal(null)}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  {t(lang, 'cancel')}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Sending...' : 'Send Request to Owner'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
