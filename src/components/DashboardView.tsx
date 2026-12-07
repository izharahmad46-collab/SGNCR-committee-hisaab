import React, { useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Plus,
  Building2,
  QrCode,
  FileSpreadsheet,
  Zap,
  ArrowUpRight,
  ArrowDownRight,
  ArrowLeftRight,
  Phone,
  MessageCircle,
  Shield,
  Pencil,
} from 'lucide-react';
import {
  isAdminRole,
  isPrimaryAdminOrOwner,
  type AppSettings,
  type AuthUser,
  type CommitteeLeadershipPerson,
  type CommitteeMemberRecord,
  type CommitteeProfile,
  type DashboardSummary,
  type FundSummary,
  type Language,
  type NumeralSystem,
  type TransactionRecord,
} from '../types';
import {
  APP_MAIN_NAME,
  APP_MAIN_NAME_UR,
  COMMITTEE_TITLE,
  COMMITTEE_ADDRESS,
  COMMITTEE_LOGO_URL,
  formatINR,
  formatMonthKey,
  t,
  toDisplayDigits,
} from '../i18n/translations';
import { RecentAdminActivityWidget } from './RecentAdminActivityWidget';

interface DashboardViewProps {
  user: AuthUser;
  lang: Language;
  numerals: NumeralSystem;
  summary: DashboardSummary | null;
  funds: FundSummary[];
  recentTransactions: TransactionRecord[];
  positions?: CommitteeMemberRecord[];
  settings?: AppSettings | null;
  committee?: CommitteeProfile | null;
  onNavigate: (tab: string, subContext?: string) => void;
}

function getInitials(name: string, fallback: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallback;
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function sanitizePhoneHref(phone: string): { tel: string | null; wa: string | null } {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 7) return { tel: null, wa: null };
  const waDigits = digits.length === 10 ? `91${digits}` : digits;
  return {
    tel: `tel:+${waDigits}`,
    wa: `https://wa.me/${waDigits}`,
  };
}

function isSafeImageSrc(url?: string): boolean {
  const s = String(url || '').trim();
  if (!s) return false;
  return s.startsWith('https://') || s.startsWith('http://') || s.startsWith('/');
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  user,
  lang,
  numerals,
  summary,
  funds,
  recentTransactions,
  positions = [],
  settings,
  committee,
  onNavigate,
}) => {
  const isAdmin = isAdminRole(user.role);
  const canEditLeadership = isPrimaryAdminOrOwner(user.role);
  const [failedPhotos, setFailedPhotos] = useState<Record<string, boolean>>({});
  const displayAppName = settings?.appMainName || APP_MAIN_NAME;
  const displayLogoUrl = committee?.logoUrl || settings?.appLogoUrl || COMMITTEE_LOGO_URL;
  const displayCommitteeName = committee?.committeeName || settings?.committeeName || COMMITTEE_TITLE;
  const displayCommitteeAddress = committee?.address || settings?.committeeAddress || COMMITTEE_ADDRESS;

  // Resolve Sadar & Secretary cleanly from backend summary.leadership -> active positions -> app_settings
  const activeSadarPos = positions.find((p) => p.isActive && p.roleKey === 'sadar');
  const activeSecretaryPos = positions.find((p) => p.isActive && p.roleKey === 'secretary');

  const sadar: CommitteeLeadershipPerson = {
    roleKey: 'sadar',
    designationEn: summary?.leadership?.sadar?.designationEn || activeSadarPos?.designationEn || 'Sadar (President)',
    designationHi: summary?.leadership?.sadar?.designationHi || activeSadarPos?.designationHi || 'सदर (अध्यक्ष)',
    designationUr: summary?.leadership?.sadar?.designationUr || activeSadarPos?.designationUr || 'صدر',
    fullName:
      (summary?.leadership?.sadar?.fullName || activeSadarPos?.fullName || settings?.sadarName || '').trim(),
    phone: (summary?.leadership?.sadar?.phone || activeSadarPos?.phone || settings?.sadarPhone || '').trim(),
    photoUrl: (
      summary?.leadership?.sadar?.photoUrl ||
      activeSadarPos?.photoUrl ||
      settings?.sadarPhotoUrl ||
      ''
    ).trim(),
    source:
      summary?.leadership?.sadar?.source ||
      (activeSadarPos ? 'position' : settings?.sadarName ? 'settings' : 'unassigned'),
  };

  const secretary: CommitteeLeadershipPerson = {
    roleKey: 'secretary',
    designationEn: summary?.leadership?.secretary?.designationEn || activeSecretaryPos?.designationEn || 'Secretary',
    designationHi: summary?.leadership?.secretary?.designationHi || activeSecretaryPos?.designationHi || 'सेक्रेटरी (सचिव)',
    designationUr: summary?.leadership?.secretary?.designationUr || activeSecretaryPos?.designationUr || 'سیکریٹری',
    fullName: (
      summary?.leadership?.secretary?.fullName ||
      activeSecretaryPos?.fullName ||
      settings?.secretaryName ||
      ''
    ).trim(),
    phone: (
      summary?.leadership?.secretary?.phone ||
      activeSecretaryPos?.phone ||
      settings?.secretaryPhone ||
      ''
    ).trim(),
    photoUrl: (
      summary?.leadership?.secretary?.photoUrl ||
      activeSecretaryPos?.photoUrl ||
      settings?.secretaryPhotoUrl ||
      ''
    ).trim(),
    source:
      summary?.leadership?.secretary?.source ||
      (activeSecretaryPos ? 'position' : settings?.secretaryName ? 'settings' : 'unassigned'),
  };

  const leadershipCards: Array<{
    person: CommitteeLeadershipPerson;
    badgeLabel: string;
    subtitleLabel: string;
    initialsFallback: string;
    accentBg: string;
    badgeCls: string;
  }> = [
    {
      person: sadar,
      badgeLabel: lang === 'ur' ? 'صدر' : lang === 'hi' ? 'सदर (अध्यक्ष)' : 'Sadar · सदर',
      subtitleLabel: 'Committee President / Head',
      initialsFallback: 'SD',
      accentBg: 'bg-[#0B4F32] text-white',
      badgeCls: 'bg-emerald-50 text-[#0B4F32] border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
    },
    {
      person: secretary,
      badgeLabel: lang === 'ur' ? 'سیکریٹری' : lang === 'hi' ? 'सेक्रेटरी (सचिव)' : 'Secretary · सेक्रेटरी',
      subtitleLabel: 'Committee General Secretary',
      initialsFallback: 'SC',
      accentBg: 'bg-amber-700 text-white',
      badgeCls: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70',
    },
  ];

  if (!summary) {
    return (
      <div className="space-y-4">
        <div className="h-32 rounded-2xl bg-slate-200/70 dark:bg-slate-800/60 animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-slate-200/70 dark:bg-slate-800/60 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const primaryKpis = [
    {
      label: t(lang, 'totalBankBalance'),
      value: formatINR(summary.totalBankBalance, numerals),
      sub: 'Single Physical Bank (SBI)',
      tone: 'emerald',
      action: () => onNavigate('bank'),
    },
    {
      label: t(lang, 'totalCashBalance'),
      value: formatINR(summary.totalCashBalance, numerals),
      sub: 'Committee Cash-in-Hand',
      tone: 'teal',
      action: () => onNavigate('accounts'),
    },
    {
      label: t(lang, 'monthlyIncome'),
      value: formatINR(summary.monthlyIncome, numerals),
      sub: formatMonthKey(summary.currentMonthKey, lang, numerals),
      tone: 'emerald',
      action: () => onNavigate('accounts', 'ledger'),
    },
    {
      label: t(lang, 'monthlyExpenses'),
      value: formatINR(summary.monthlyExpense, numerals),
      sub: formatMonthKey(summary.currentMonthKey, lang, numerals),
      tone: 'rose',
      action: () => onNavigate('accounts', 'ledger'),
    },
    {
      label: t(lang, 'contributionsReceived'),
      value: formatINR(summary.totalContributionsReceived, numerals),
      sub: `${formatINR(summary.monthlyContributionsReceived, numerals)} this month`,
      tone: 'emerald',
      action: () => onNavigate('members'),
    },
    {
      label: t(lang, 'outstandingContributions'),
      value: formatINR(summary.totalOutstandingContributions, numerals),
      sub: `${toDisplayDigits(summary.outstandingMemberCount, numerals)} members pending`,
      tone: 'amber',
      action: () => onNavigate('members', 'pending'),
    },
    {
      label: t(lang, 'pendingSalaries'),
      value: formatINR(summary.totalPendingSalaries, numerals),
      sub: 'Imam & Madrasa Teachers',
      tone: 'amber',
      action: () => onNavigate('salaries'),
    },
    {
      label: t(lang, 'totalBalance'),
      value: formatINR(summary.totalBalance, numerals),
      sub: summary.reconciliation?.isReconciled
        ? 'Reconciled · 10 Virtual Funds'
        : 'Verified Bank + Cash',
      tone: 'slate',
      action: () => onNavigate('reports'),
    },
  ];

  const fundBalances = [
    { id: 'masjid_general', label: t(lang, 'masjidBalance'), amount: summary.masjidBalance, scope: 'Masjid' },
    { id: 'madrasa_general', label: t(lang, 'madrasaBalance'), amount: summary.madrasaBalance, scope: 'Madrasa' },
    { id: 'ramadan', label: t(lang, 'ramadanBalance'), amount: summary.ramadanBalance, scope: 'Restricted' },
    { id: 'zakat', label: t(lang, 'zakatBalance'), amount: summary.zakatBalance, scope: 'Restricted' },
    { id: 'fitra', label: t(lang, 'fitraBalance'), amount: summary.fitraBalance, scope: 'Restricted' },
    { id: 'sadqa', label: t(lang, 'sadqaBalance'), amount: summary.sadqaBalance, scope: 'Restricted' },
    { id: 'rabi_ul_awwal', label: t(lang, 'rabiBalance'), amount: summary.rabiUlAwwalBalance, scope: 'Restricted' },
    { id: 'juma', label: t(lang, 'jumaBalance'), amount: summary.jumaBalance, scope: 'Masjid' },
  ];

  // Top 3 recent high-value transactions (computed from the 30 most recent active entries)
  const fundNameById = new Map(funds.map((f) => [f.id, f.nameEn]));
  const topHighValueTransactions = recentTransactions
    .filter((tx) => tx.status !== 'rejected' && tx.status !== 'reversed')
    .slice(0, 30)
    .sort((a, b) => Number(b.amount) - Number(a.amount) || b.date.localeCompare(a.date))
    .slice(0, 3);

  return (
    <div className="space-y-6">
      {/* Institutional Hero Header Card */}
      <section className="rounded-2xl bg-[#0B4F32] text-white p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
        <div className="flex items-start gap-4 min-w-0">
          <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl shrink-0 flex items-center justify-center drop-shadow-md">
            <img
              src={displayLogoUrl}
              alt={`${displayAppName} (${APP_MAIN_NAME_UR})`}
              referrerPolicy="no-referrer"
              className="w-full h-full object-contain rounded-2xl"
            />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-200/90 font-medium">
              <span className="font-extrabold tracking-wider text-amber-200 uppercase">
                {displayAppName}
              </span>
              <span className="font-bold text-white/95" dir="rtl">
                {APP_MAIN_NAME_UR}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {user.role === 'owner'
                  ? t(lang, 'ownerBadge')
                  : user.role === 'admin_main'
                  ? t(lang, 'adminMainBadge')
                  : user.role === 'admin_secondary'
                  ? t(lang, 'adminSecBadge')
                  : user.role === 'committee_admin'
                  ? t(lang, 'committeeAdminBadge')
                  : t(lang, 'readOnlyBadge')}
              </span>
              <span aria-hidden="true">·</span>
              <span>{user.fullName}</span>
              {committee?.committeeId && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-data text-amber-200 font-semibold">{committee.committeeId}</span>
                </>
              )}
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight mt-1 text-white">
              {displayCommitteeName}
            </h1>
            <p className="text-xs sm:text-sm text-emerald-100/85 mt-1">
              {committee?.village ? `${committee.village} — ` : ''}
              {displayCommitteeAddress}
            </p>
            {(sadar.fullName || secretary.fullName) && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] sm:text-xs text-emerald-100/90 mt-1.5">
                {sadar.fullName && (
                  <span>
                    <span className="text-amber-200/95 font-semibold">Sadar:</span> {sadar.fullName}
                  </span>
                )}
                {sadar.fullName && secretary.fullName && <span aria-hidden="true" className="opacity-50">·</span>}
                {secretary.fullName && (
                  <span>
                    <span className="text-amber-200/95 font-semibold">Secretary:</span> {secretary.fullName}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {isAdmin ? (
            <>
              <button
                type="button"
                onClick={() => onNavigate('accounts', 'new_entry')}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-white text-[#0B4F32] hover:bg-emerald-50 text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>{t(lang, 'newTransaction')}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('members', 'collect')}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-800/80 hover:bg-emerald-800 text-white border border-white/15 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap transition-colors"
              >
                <span>{t(lang, 'recordContribution')}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onNavigate('bank')}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-white text-[#0B4F32] hover:bg-emerald-50 text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors"
              >
                <QrCode className="w-4 h-4" />
                <span>{t(lang, 'navBankQr')}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-800/80 hover:bg-emerald-800 text-white border border-white/15 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap transition-colors"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>{t(lang, 'navReports')}</span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* Dedicated Sadar & Secretary (सदर और सेक्रेटरी) Committee Leadership Card */}
      <section
        aria-label="Sadar and Secretary Committee Leadership"
        className="rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200/80 dark:border-emerald-800/60 flex items-center justify-center text-[#0B4F32] dark:text-emerald-400 shrink-0">
              <Shield className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 leading-tight">
                Sadar &amp; Secretary{' '}
                <span className="font-semibold text-[#0B4F32] dark:text-emerald-400">
                  (सदर और सेक्रेटरी)
                </span>
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
                Official committee leadership &amp; direct member contact
              </p>
            </div>
          </div>

          {canEditLeadership && (
            <button
              type="button"
              onClick={() => onNavigate('settings', 'config')}
              className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#0B4F32] dark:hover:border-emerald-500 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors shrink-0"
            >
              <Pencil className="w-3.5 h-3.5 text-[#0B4F32] dark:text-emerald-400" />
              <span>Edit</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {leadershipCards.map(({ person, badgeLabel, subtitleLabel, initialsFallback, accentBg, badgeCls }) => {
            const hasPhoto = isSafeImageSrc(person.photoUrl) && !failedPhotos[person.roleKey];
            const { tel, wa } = sanitizePhoneHref(person.phone);
            const displayName = person.fullName || 'Not assigned yet';

            return (
              <div
                key={person.roleKey}
                className="p-3.5 sm:p-4 rounded-xl bg-[#F6F8F7] dark:bg-[#0D1612] border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-slate-200 dark:border-slate-700 flex items-center justify-center bg-white dark:bg-slate-900">
                    {hasPhoto ? (
                      <img
                        src={person.photoUrl}
                        alt={displayName}
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedPhotos((prev) => ({ ...prev, [person.roleKey]: true }))
                        }
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div
                        className={`w-full h-full flex items-center justify-center text-sm font-bold tracking-wide ${accentBg}`}
                      >
                        {getInitials(person.fullName, initialsFallback)}
                      </div>
                    )}
                  </div>

                  <div className="min-w-0">
                    <span
                      className={`inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border ${badgeCls}`}
                    >
                      {badgeLabel}
                    </span>
                    <div
                      className={`text-sm sm:text-base font-bold truncate mt-1 ${
                        person.fullName
                          ? 'text-slate-900 dark:text-slate-100'
                          : 'text-slate-400 dark:text-slate-500 italic font-medium'
                      }`}
                    >
                      {displayName}
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-400 font-data truncate mt-0.5">
                      {person.phone ? toDisplayDigits(person.phone, numerals) : subtitleLabel}
                    </div>
                  </div>
                </div>

                {(tel || wa) && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {tel && (
                      <a
                        href={tel}
                        title={`Call ${person.fullName || badgeLabel}`}
                        aria-label={`Call ${person.fullName || badgeLabel}`}
                        className="w-9 h-9 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-[#0B4F32] dark:hover:border-emerald-500 text-[#0B4F32] dark:text-emerald-400 flex items-center justify-center transition-colors"
                      >
                        <Phone className="w-4 h-4" />
                      </a>
                    )}
                    {wa && (
                      <a
                        href={wa}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`WhatsApp ${person.fullName || badgeLabel}`}
                        aria-label={`WhatsApp ${person.fullName || badgeLabel}`}
                        className="w-9 h-9 rounded-lg bg-[#0B4F32] hover:bg-[#093F28] text-white flex items-center justify-center transition-colors"
                      >
                        <MessageCircle className="w-4 h-4" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Admin Action Alerts (Dual Approval & Screenshot Verification) */}
      {(summary.pendingApprovalsCount > 0 || summary.pendingVerificationsCount > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {summary.pendingApprovalsCount > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('approvals')}
              className="text-left p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-center justify-between gap-4 hover:bg-amber-100/70 dark:hover:bg-amber-950/50 transition-colors"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-amber-950 dark:text-amber-200">
                    {toDisplayDigits(summary.pendingApprovalsCount, numerals)} Expense Pending Dual-Admin Approval
                  </div>
                  <div className="text-xs text-amber-800/90 dark:text-amber-300/80 mt-0.5">
                    Excluded from official balances until verified by the second administrator.
                  </div>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
            </button>
          )}
          {summary.pendingVerificationsCount > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('bank')}
              className="text-left p-4 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60 flex items-center justify-between gap-4 hover:bg-sky-100/70 dark:hover:bg-sky-950/50 transition-colors"
            >
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-sky-700 dark:text-sky-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-sky-950 dark:text-sky-200">
                    {toDisplayDigits(summary.pendingVerificationsCount, numerals)} Member Payment Proof Awaiting Verification
                  </div>
                  <div className="text-xs text-sky-800/90 dark:text-sky-300/80 mt-0.5">
                    Uploaded screenshots never update official accounts until verified by an admin.
                  </div>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
            </button>
          )}
        </div>
      )}

      {/* Primary KPI Grid (8 core financial indicators) */}
      <section>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {primaryKpis.map((kpi) => {
            const valueColor =
              kpi.tone === 'rose'
                ? 'text-rose-700 dark:text-rose-400'
                : kpi.tone === 'amber'
                ? 'text-amber-700 dark:text-amber-400'
                : kpi.tone === 'emerald'
                ? 'text-[#0B4F32] dark:text-emerald-400'
                : 'text-slate-900 dark:text-slate-100';

            return (
              <button
                key={kpi.label}
                type="button"
                onClick={kpi.action}
                className="text-left p-4 rounded-xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 hover:border-[#0B4F32]/50 dark:hover:border-emerald-600/60 transition-colors"
              >
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">
                  {kpi.label}
                </div>
                <div className={`text-2xl font-bold font-data mt-1.5 tracking-tight ${valueColor}`}>
                  {kpi.value}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
                  {kpi.sub}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Quick Actions & Top 3 Recent High-Value Transactions */}
      <section aria-label="Quick Actions" className="quick-actions-container sm:p-6">
        <div className="quick-actions-header flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#0B4F32] text-white dark:bg-emerald-500/20 dark:text-emerald-300 dark:border dark:border-emerald-500/30 flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
              <Zap className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Quick Actions
                </h2>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-[#0B4F32]/10 text-[#0B4F32] dark:bg-emerald-500/15 dark:text-emerald-300">
                  Priority Activity
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Top {toDisplayDigits(3, numerals)} recent high-value transactions &amp; fast ledger entry
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isAdmin && (
              <button
                type="button"
                onClick={() => onNavigate('accounts', 'new_entry')}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors shadow-xs"
              >
                <Plus className="w-4 h-4" />
                <span>Add Transaction</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('accounts', 'ledger')}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 hover:border-[#0B4F32]/60 dark:hover:border-emerald-500 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <span>{t(lang, 'viewAll')}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {topHighValueTransactions.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {topHighValueTransactions.map((tx, idx) => {
              const isIncome = tx.type === 'income';
              const isExpense = tx.type === 'expense';
              const fundLabel = fundNameById.get(tx.fundId) || tx.category;
              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => onNavigate('accounts', 'ledger')}
                  className="quick-actions-card text-left p-4 flex flex-col justify-between gap-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                      <span className="w-5 h-5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 inline-flex items-center justify-center font-data text-[10px] text-[#0B4F32] dark:text-emerald-400">
                        #{toDisplayDigits(idx + 1, numerals)}
                      </span>
                      <span>{isIncome ? t(lang, 'income') : isExpense ? t(lang, 'expense') : 'Transfer'}</span>
                    </span>
                    <span
                      className={`inline-flex items-center justify-center w-6 h-6 rounded-lg ${
                        isIncome
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/80 dark:text-emerald-400'
                          : isExpense
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/80 dark:text-rose-400'
                          : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      {isIncome ? (
                        <ArrowDownRight className="w-3.5 h-3.5" />
                      ) : isExpense ? (
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      ) : (
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                  </div>

                  <div>
                    <div
                      className={`text-xl font-bold font-data tracking-tight ${
                        isIncome
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : isExpense
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {isIncome ? '+' : isExpense ? '-' : '⇄ '}
                      {formatINR(tx.amount, numerals)}
                    </div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate mt-1">
                      {tx.partyName}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {fundLabel} · {tx.category}
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-data">
                    <span>
                      {tx.date} · {tx.paymentMethod}
                    </span>
                    <span className="truncate font-semibold text-slate-600 dark:text-slate-300">
                      {tx.status === 'pending_approval' ? 'Pending Approval' : tx.txnNumber}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="py-8 px-4 rounded-xl bg-[#F6F8F7] dark:bg-[#0D1612] border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2.5">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              No high-value transactions recorded yet.
            </p>
            {isAdmin && (
              <button
                type="button"
                onClick={() => onNavigate('accounts', 'new_entry')}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add First Transaction</span>
              </button>
            )}
          </div>
        )}
      </section>

      {/* Dedicated Separate Fund Balances Grid (Masjid, Madrasa, Ramadan, Zakat, Fitra, Sadqa, Rabi-ul-Awwal, Juma) */}
      <section className="rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-5">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Separate Fund Accounts ({toDisplayDigits(funds.length, numerals)} Funds)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Restricted-purpose funds (Zakat, Fitra, Ramadan, Sadqa) are tracked separately and never mixed.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('accounts')}
            className="text-xs font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline whitespace-nowrap shrink-0 inline-flex items-center gap-1"
          >
            <span>{t(lang, 'viewAll')}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {fundBalances.map((fb) => (
            <button
              key={fb.id}
              type="button"
              onClick={() => onNavigate('accounts', fb.id)}
              className="text-left p-3.5 rounded-xl bg-[#F6F8F7] dark:bg-[#0D1612] border border-slate-200/80 dark:border-slate-800 hover:border-[#0B4F32] dark:hover:border-emerald-500 transition-colors"
            >
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="truncate font-medium">{fb.label}</span>
              </div>
              <div className="text-lg font-bold font-data text-slate-900 dark:text-slate-100 mt-1">
                {formatINR(fb.amount, numerals)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {fb.scope} Account
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Chart + Recent Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Income vs Expenditure Chart */}
        <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-5">
          <div className="flex items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {t(lang, 'incomeVsExpense')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Verified approved entries over the last 6 months (INR)
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-300 shrink-0">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#0B4F32]" />
                {t(lang, 'income')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-rose-600" />
                {t(lang, 'expense')}
              </span>
            </div>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.monthlyChart} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `₹${v >= 1000 ? `${Math.round(v / 1000)}k` : v}`}
                />
                <Tooltip
                  formatter={(value: any) => formatINR(Number(value), numerals)}
                  contentStyle={{
                    borderRadius: '12px',
                    border: '1px solid rgba(148,163,184,0.25)',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="income" name={t(lang, 'income')} fill="#0B4F32" radius={[6, 6, 0, 0]} maxBarSize={28} />
                <Bar dataKey="expense" name={t(lang, 'expense')} fill="#E11D48" radius={[6, 6, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Recent Financial Transactions */}
        <section className="lg:col-span-5 rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-5 flex flex-col">
          <div className="flex items-center justify-between gap-4 mb-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {t(lang, 'recentTransactions')}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('accounts', 'ledger')}
              className="text-xs font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline whitespace-nowrap"
            >
              {t(lang, 'viewAll')}
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800/80 flex-1">
            {recentTransactions.slice(0, 7).map((tx) => (
              <div key={tx.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {tx.partyName}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {tx.category}
                    <span aria-hidden="true"> · </span>
                    {tx.date}
                    <span aria-hidden="true"> · </span>
                    {tx.paymentMethod}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div
                    className={`text-sm font-bold font-data ${
                      tx.type === 'income'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : tx.type === 'expense'
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {tx.type === 'income' ? '+' : tx.type === 'expense' ? '-' : '⇄ '}
                    {formatINR(tx.amount, numerals)}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {tx.status === 'pending_approval' ? 'Pending Approval' : tx.txnNumber}
                  </div>
                </div>
              </div>
            ))}
            {recentTransactions.length === 0 && (
              <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                <Building2 className="w-8 h-8 mx-auto mb-2 opacity-40" />
                No transactions recorded yet.
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Recent Admin Activity Transparency Feed (Last 5 Audit Log Entries) */}
      <RecentAdminActivityWidget
        lang={lang}
        numerals={numerals}
        refreshKey={`${recentTransactions.length}:${recentTransactions[0]?.id || ''}:${summary.totalBalance}`}
        onNavigate={onNavigate}
      />
    </div>
  );
};
