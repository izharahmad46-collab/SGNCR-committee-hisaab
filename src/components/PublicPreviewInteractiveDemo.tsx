import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Wallet,
  ArrowDownLeft,
  ArrowUpRight,
  Users,
  FileBarChart2,
  PhoneCall,
  Video,
  VideoOff,
  Mic,
  MicOff,
  PhoneOff,
  PhoneIncoming,
  PhoneMissed,
  SwitchCamera,
  Receipt,
  CheckCircle2,
  ShieldCheck,
  Crown,
  HeartHandshake,
  Lock,
  X,
  FileSpreadsheet,
  FileText,
  Info,
  Building2,
  LogIn,
  Paperclip,
  UserCircle2,
} from 'lucide-react';
import type { Language } from '../types';
import {
  DEMO_CALL_CONTACTS,
  DEMO_CALL_HISTORY,
  DEMO_COMMITTEE,
  DEMO_DEPOSITS,
  DEMO_EXPENSES,
  DEMO_FUNDS,
  DEMO_MARRIAGE_RECORDS,
  DEMO_MEMBERS,
  DEMO_TOTALS,
  PREVIEW_UI_COPY,
  formatDemoINR,
  pickText,
  type DemoCallContact,
  type DemoDepositRecord,
  type DemoTabKey,
} from '../data/publicPreviewDemo';

interface PublicPreviewInteractiveDemoProps {
  lang: Language;
  activeTab: DemoTabKey;
  setActiveTab: (tab: DemoTabKey) => void;
  onOpenLogin: () => void;
  onOpenRegister: () => void;
}

type SimCallPhase = 'idle' | 'incoming' | 'active_audio' | 'active_video' | 'ended';

export const PublicPreviewInteractiveDemo: React.FC<PublicPreviewInteractiveDemoProps> = ({
  lang,
  activeTab,
  setActiveTab,
  onOpenLogin,
  onOpenRegister,
}) => {
  const [roleView, setRoleView] = useState<'owner' | 'admin' | 'member'>('owner');
  const [selectedFundId, setSelectedFundId] = useState<string>('demo-marriage');
  const [txSubTab, setTxSubTab] = useState<'deposits' | 'expenses'>('deposits');
  const [txFundFilter, setTxFundFilter] = useState<string>('all');
  const [selectedReceipt, setSelectedReceipt] = useState<DemoDepositRecord | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState<string>(DEMO_MEMBERS[0].memberId);
  const [guardNotice, setGuardNotice] = useState<string>('');

  // Interactive UI-only Call Simulator state (ZERO WebRTC, ZERO real mic/camera access)
  const [simPhase, setSimPhase] = useState<SimCallPhase>('idle');
  const [simPeer, setSimPeer] = useState<DemoCallContact>(DEMO_CALL_CONTACTS[0]);
  const [simCallType, setSimCallType] = useState<'audio' | 'video'>('audio');
  const [simMuted, setSimMuted] = useState(false);
  const [simCameraOff, setSimCameraOff] = useState(false);
  const [simCameraFacing, setSimCameraFacing] = useState<'front' | 'back'>('front');
  const [simSeconds, setSimSeconds] = useState(0);

  useEffect(() => {
    if (simPhase !== 'active_audio' && simPhase !== 'active_video') return;
    const timer = window.setInterval(() => {
      setSimSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [simPhase]);

  function triggerDemoGuard(customContext?: string) {
    const base = pickText(lang, PREVIEW_UI_COPY.demoGuardMessage);
    setGuardNotice(customContext ? `${customContext} — ${base}` : base);
  }

  function startSimCall(peer: DemoCallContact, type: 'audio' | 'video') {
    setSimPeer(peer);
    setSimCallType(type);
    setSimMuted(false);
    setSimCameraOff(false);
    setSimCameraFacing('front');
    setSimSeconds(0);
    setSimPhase(type === 'video' ? 'active_video' : 'active_audio');
  }

  function startIncomingSim(peer: DemoCallContact, type: 'audio' | 'video') {
    setSimPeer(peer);
    setSimCallType(type);
    setSimMuted(false);
    setSimCameraOff(false);
    setSimSeconds(0);
    setSimPhase('incoming');
  }

  function formatCallTimer(totalSeconds: number) {
    const mins = Math.floor(totalSeconds / 60)
      .toString()
      .padStart(2, '0');
    const secs = (totalSeconds % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
  }

  const selectedFund = DEMO_FUNDS.find((f) => f.id === selectedFundId) || DEMO_FUNDS[0];
  const selectedMember = DEMO_MEMBERS.find((m) => m.memberId === selectedMemberId) || DEMO_MEMBERS[0];

  const filteredDeposits =
    txFundFilter === 'all' ? DEMO_DEPOSITS : DEMO_DEPOSITS.filter((d) => d.fundId === txFundFilter);
  const filteredExpenses =
    txFundFilter === 'all' ? DEMO_EXPENSES : DEMO_EXPENSES.filter((e) => e.fundId === txFundFilter);

  const tabs: Array<{
    key: DemoTabKey;
    label: { en: string; hi: string; ur: string };
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      key: 'dashboard',
      label: { en: 'Demo Dashboard', hi: 'डेमो डैशबोर्ड', ur: 'ڈیمو ڈیش بورڈ' },
      icon: LayoutDashboard,
    },
    {
      key: 'funds',
      label: { en: 'Funds & Marriage', hi: 'फंड व शादी फंड', ur: 'فنڈز اور شادی فنڈ' },
      icon: Wallet,
    },
    {
      key: 'transactions',
      label: { en: 'Income, Expense & Receipt', hi: 'जमा, खर्च व रसीद', ur: 'جمع، خرچ اور رسید' },
      icon: Receipt,
    },
    {
      key: 'members',
      label: { en: 'Member Profile & ID', hi: 'सदस्य प्रोफ़ाइल', ur: 'ممبر پروفائل' },
      icon: Users,
    },
    {
      key: 'reports',
      label: { en: 'PDF & Excel Reports', hi: 'PDF व Excel रिपोर्ट', ur: 'PDF اور Excel رپورٹ' },
      icon: FileBarChart2,
    },
    {
      key: 'calling',
      label: { en: 'Audio & Video Calling', hi: 'ऑडियो व वीडियो कॉल', ur: 'آڈیو اور ویڈیو کال' },
      icon: PhoneCall,
    },
  ];

  return (
    <div className="space-y-5">
      {/* Committee Sample Context Header */}
      <div className="rounded-2xl border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/25 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-600 text-white">
              DEMO WORKSPACE
            </span>
            <span className="text-xs font-data font-semibold text-amber-900 dark:text-amber-200">
              {DEMO_COMMITTEE.committeeId}
            </span>
          </div>
          <h3 className="mt-1.5 text-lg font-bold text-slate-900 dark:text-white">
            {pickText(lang, DEMO_COMMITTEE.name)}
          </h3>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
            {pickText(lang, DEMO_COMMITTEE.location)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenRegister}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors"
          >
            <Building2 className="w-4 h-4" />
            <span>
              {lang === 'hi'
                ? 'अपनी कमिटी बनाएं'
                : lang === 'ur'
                ? 'اپنی کمیٹی بنائیں'
                : 'Create Your Committee'}
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenLogin}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121D18] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <LogIn className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400" />
            <span>{lang === 'hi' ? 'लॉगिन' : lang === 'ur' ? 'لاگ ان' : 'Login'}</span>
          </button>
        </div>
      </div>

      {/* Interactive Module Tab Strip (Large Touch Targets) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setActiveTab(tab.key);
                setGuardNotice('');
              }}
              className={`min-h-[48px] px-3 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 text-center transition-colors ${
                isActive
                  ? 'bg-[#0B4F32] border-[#0B4F32] text-white shadow-xs'
                  : 'bg-white dark:bg-[#121D18] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:border-[#0B4F32]/50'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="leading-tight">{pickText(lang, tab.label)}</span>
            </button>
          );
        })}
      </div>

      {/* Read-Only Guardrail Feedback Banner */}
      {guardNotice && (
        <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/35 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-emerald-950 dark:text-emerald-100">
            <Lock className="w-4 h-4 shrink-0 mt-0.5 text-[#0B4F32] dark:text-emerald-400" />
            <span>{guardNotice}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenRegister}
              className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#0B4F32] text-white text-xs font-semibold"
            >
              {lang === 'hi' ? 'कमिटी बनाएं' : lang === 'ur' ? 'کمیٹی بنائیں' : 'Create Committee'}
            </button>
            <button
              type="button"
              onClick={() => setGuardNotice('')}
              aria-label="Close notice"
              className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ===================== TAB 1: DEMO DASHBOARD ===================== */}
      {activeTab === 'dashboard' && (
        <div className="space-y-5">
          {/* Role Perspective Switcher */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 sm:p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h4 className="text-base font-bold text-slate-900 dark:text-white">
                  {lang === 'hi'
                    ? 'रोल के अनुसार डैशबोर्ड देखें (DEMO)'
                    : lang === 'ur'
                    ? 'رول کے مطابق ڈیش بورڈ دیکھیں (DEMO)'
                    : 'Preview Dashboard by Role (DEMO)'}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {lang === 'hi'
                    ? 'देखें कि Owner, Admin और Member को ऐप में क्या-क्या अधिकार मिलते हैं।'
                    : lang === 'ur'
                    ? 'دیکھیں کہ Owner، Admin اور Member کو ایپ میں کیا اختیارات ملتے ہیں۔'
                    : 'Switch below to understand what an Owner, Admin, and Member see inside a committee.'}
                </p>
              </div>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 shrink-0">
                {(
                  [
                    { key: 'owner', label: 'Owner', icon: Crown },
                    { key: 'admin', label: 'Admin', icon: ShieldCheck },
                    { key: 'member', label: 'Member', icon: Users },
                  ] as const
                ).map((r) => {
                  const Icon = r.icon;
                  return (
                    <button
                      key={r.key}
                      type="button"
                      onClick={() => setRoleView(r.key)}
                      className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                        roleView === r.key
                          ? 'bg-[#0B4F32] text-white'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{r.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Role Permission Summary */}
            <div className="mt-4 text-xs sm:text-sm text-slate-700 dark:text-slate-300 flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="font-bold text-[#0B4F32] dark:text-emerald-400">
                  {roleView === 'owner'
                    ? 'Demo Owner (DEMO-OWN-01): '
                    : roleView === 'admin'
                    ? 'Demo Admin (DEMO-ADM-01): '
                    : 'Demo Member (DEMO-M001): '}
                </span>
                {roleView === 'owner'
                  ? lang === 'hi'
                    ? 'कमिटी का पूर्ण नियंत्रण — नए फंड, एडमिन, सदस्य, रसीदें, रिपोर्ट और सेटिंग्स मैनेज करें।'
                    : 'Full committee control — manage funds, assign admins, approve expenses, view audit logs & settings.'
                  : roleView === 'admin'
                  ? lang === 'hi'
                    ? 'जमा/खर्च दर्ज करें, रसीद जारी करें और सदस्यों का हिसाब रखें (₹5,000 से अधिक खर्च पर डबल मंजूरी)।'
                    : 'Record deposits/expenses, issue receipts, manage members (expenses above ₹5,000 require dual approval).'
                  : lang === 'hi'
                  ? '100% पारदर्शी Read-Only व्यू — अपने जमा, रसीद, कमिटी बैलेंस देखें और कमिटी में कॉल करें।'
                  : '100% transparent Read-Only view — inspect own receipts, check fund balances, and call within committee.'}
              </div>
              <button
                type="button"
                onClick={() =>
                  triggerDemoGuard(
                    lang === 'hi' ? 'नया रिकॉर्ड जोड़ना' : lang === 'ur' ? 'نیا ریکارڈ شامل کرنا' : 'Add / Edit Record'
                  )
                }
                className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:border-[#0B4F32]"
              >
                {roleView === 'member'
                  ? lang === 'hi'
                    ? 'पेमेंट प्रूफ भेजें (DEMO)'
                    : 'Submit Payment Proof (DEMO)'
                  : lang === 'hi'
                  ? '+ नया जमा / खर्च दर्ज करें (DEMO)'
                  : '+ Add Deposit / Expense (DEMO)'}
              </button>
            </div>
          </div>

          {/* 4 KPI Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {lang === 'hi' ? 'कुल जमा आय (DEMO)' : lang === 'ur' ? 'کل آمدنی (DEMO)' : 'Total Income (DEMO)'}
              </div>
              <div className="mt-2 text-xl sm:text-2xl font-bold font-data text-[#0B4F32] dark:text-emerald-400">
                {formatDemoINR(DEMO_TOTALS.totalIncome)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {DEMO_FUNDS.length} {lang === 'hi' ? 'सक्रिय फंड' : 'active demo funds'}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {lang === 'hi' ? 'कुल खर्च (DEMO)' : lang === 'ur' ? 'کل اخراجات (DEMO)' : 'Total Expenses (DEMO)'}
              </div>
              <div className="mt-2 text-xl sm:text-2xl font-bold font-data text-rose-700 dark:text-rose-400">
                {formatDemoINR(DEMO_TOTALS.totalExpense)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {lang === 'hi' ? 'बिल व ऑडिट रिकॉर्ड सहित' : 'With bills & audit trail'}
              </div>
            </div>

            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 p-4">
              <div className="text-xs font-medium text-[#0B4F32] dark:text-emerald-300">
                {lang === 'hi'
                  ? 'ऑटोमैटिक नेट बैलेंस (DEMO)'
                  : lang === 'ur'
                  ? 'آٹومیٹک نیٹ بیلنس (DEMO)'
                  : 'Automatic Net Balance (DEMO)'}
              </div>
              <div className="mt-2 text-xl sm:text-2xl font-bold font-data text-slate-950 dark:text-white">
                {formatDemoINR(DEMO_TOTALS.netBalance)}
              </div>
              <div className="mt-1 text-[11px] text-[#0B4F32] dark:text-emerald-300">
                {lang === 'hi' ? 'आय - खर्च = सटीक बैलेंस' : 'Income − Expenses = Live Balance'}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {lang === 'hi'
                  ? 'कमिटी सदस्य व एडमिन (DEMO)'
                  : lang === 'ur'
                  ? 'کمیٹی ممبران و ایڈمن (DEMO)'
                  : 'Members & Admins (DEMO)'}
              </div>
              <div className="mt-2 text-xl sm:text-2xl font-bold font-data text-slate-900 dark:text-white">
                {DEMO_COMMITTEE.totalMembers}
              </div>
              <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                1 Owner · {DEMO_COMMITTEE.activeAdmins} Admins · {DEMO_COMMITTEE.totalMembers - 3} Members
              </div>
            </div>
          </div>

          {/* Fund Breakdown + Security Highlights */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2 mb-4">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  {lang === 'hi'
                    ? 'फंड के अनुसार बैलेंस (DEMO)'
                    : lang === 'ur'
                    ? 'فنڈ کے مطابق بیلنس (DEMO)'
                    : 'Fund-Wise Automatic Balances (DEMO)'}
                </h4>
                <button
                  type="button"
                  onClick={() => setActiveTab('funds')}
                  className="text-xs font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline"
                >
                  {lang === 'hi' ? 'सभी फंड देखें →' : 'Open Funds →'}
                </button>
              </div>
              <div className="space-y-3">
                {DEMO_FUNDS.map((fund) => {
                  const pct = Math.round((fund.balance / DEMO_TOTALS.netBalance) * 100);
                  return (
                    <div key={fund.id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs sm:text-sm">
                        <span className="font-semibold text-slate-800 dark:text-slate-100">
                          {pickText(lang, fund.name)}
                        </span>
                        <span className="font-data font-bold text-slate-900 dark:text-white">
                          {formatDemoINR(fund.balance)}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#0B4F32] dark:bg-emerald-500"
                          style={{ width: `${Math.max(10, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 sm:p-5 flex flex-col justify-between">
              <div>
                <h4 className="text-sm font-bold text-slate-900 dark:text-white mb-3">
                  {lang === 'hi'
                    ? 'कमिटी सुरक्षा व नोटिफिकेशन (DEMO)'
                    : lang === 'ur'
                    ? 'کمیٹی سیکیورٹی و نوٹیفکیشنز (DEMO)'
                    : 'Committee Governance & Alerts (DEMO)'}
                </h4>
                <ul className="space-y-2.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300">
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      {lang === 'hi'
                        ? '₹5,000 से अधिक के हर खर्च पर Owner + Admin की डबल मंजूरी जरूरी।'
                        : 'Dual-Admin approval required automatically for expenses above ₹5,000.'}
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      {lang === 'hi'
                        ? 'हर सदस्य को अपनी जमा रसीद और बैलेंस देखने का पारदर्शी अधिकार।'
                        : 'Every member receives instant receipt numbers and read-only balance visibility.'}
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400 shrink-0 mt-0.5" />
                    <span>
                      {lang === 'hi'
                        ? 'हर बदलाव की तारीख व समय के साथ स्थायी ऑडिट लॉग सुरक्षित।'
                        : 'Immutable audit trail records who added, approved, or updated every entry.'}
                    </span>
                  </li>
                </ul>
              </div>
              <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                {lang === 'hi'
                  ? 'टिप: ऊपर दिए किसी भी टैब पर क्लिक करके फंड, रसीद, सदस्य प्रोफ़ाइल, रिपोर्ट और कॉलिंग डेमो देखें।'
                  : 'Tip: Click any tab above to inspect Funds, Receipts, Member Profiles, PDF Reports, or Calling.'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 2: DEMO FUNDS & MARRIAGE FUND ===================== */}
      {activeTab === 'funds' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {DEMO_FUNDS.map((fund) => {
              const isSelected = fund.id === selectedFund.id;
              return (
                <button
                  key={fund.id}
                  type="button"
                  onClick={() => setSelectedFundId(fund.id)}
                  className={`text-left rounded-2xl border p-4 transition-colors ${
                    isSelected
                      ? 'border-[#0B4F32] bg-emerald-50/70 dark:bg-emerald-950/35 dark:border-emerald-500'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] hover:border-[#0B4F32]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-data font-bold text-slate-500 dark:text-slate-400">
                      {fund.code}
                    </span>
                    <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                      DEMO
                    </span>
                  </div>
                  <h4 className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                    {pickText(lang, fund.name)}
                  </h4>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 line-clamp-2">
                    {pickText(lang, fund.description)}
                  </p>
                  <div className="mt-3 pt-3 border-t border-slate-200/80 dark:border-slate-800 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">Income</div>
                      <div className="font-data font-bold text-[#0B4F32] dark:text-emerald-400">
                        {formatDemoINR(fund.totalIncome)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">Expense</div>
                      <div className="font-data font-bold text-rose-700 dark:text-rose-400">
                        {formatDemoINR(fund.totalExpense)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">Balance</div>
                      <div className="font-data font-bold text-slate-900 dark:text-white">
                        {formatDemoINR(fund.balance)}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Dedicated Marriage Fund Showcase */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 sm:p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <HeartHandshake className="w-5 h-5 text-[#0B4F32] dark:text-emerald-400 shrink-0" />
                <div>
                  <h4 className="text-base font-bold text-slate-900 dark:text-white">
                    {lang === 'hi'
                      ? 'शादी फंड (Marriage Fund) — अलग और पूरा सिस्टम (DEMO)'
                      : lang === 'ur'
                      ? 'شادی فنڈ — علیحدہ اور مکمل نظام (DEMO)'
                      : 'Marriage Fund — Dedicated Donor & Assistance Register (DEMO)'}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {lang === 'hi'
                      ? 'दान देने वालों और शादी सहायता पाने वाले परिवारों का अलग-अलग पारदर्शी रिकॉर्ड।'
                      : 'Tracks every marriage fund donor and every family grant separately from other committee funds.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  triggerDemoGuard(
                    lang === 'hi' ? 'शादी फंड में एंट्री' : 'Add Marriage Fund Entry'
                  )
                }
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:border-[#0B4F32]"
              >
                + {lang === 'hi' ? 'नया फंड / एंट्री (DEMO)' : 'Add Fund / Entry (DEMO)'}
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              {(['donor', 'assistance'] as const).map((kind) => (
                <div
                  key={kind}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 space-y-2.5"
                >
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                    {kind === 'donor'
                      ? lang === 'hi'
                        ? 'शादी फंड दानदाता (DEMO)'
                        : 'Marriage Fund Donors (DEMO)'
                      : lang === 'hi'
                      ? 'शादी सहायता भुगतान (DEMO)'
                      : 'Marriage Assistance Disbursed (DEMO)'}
                  </div>
                  {DEMO_MARRIAGE_RECORDS.filter((r) => r.type === kind).map((rec) => (
                    <div
                      key={rec.id}
                      className="rounded-lg bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-3 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">
                          {rec.name}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {rec.relationOrVillage}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                          {pickText(lang, rec.note)} · <span className="font-data">{rec.receiptOrRef}</span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className={`text-sm font-bold font-data ${
                            kind === 'donor'
                              ? 'text-[#0B4F32] dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {kind === 'donor' ? '+' : '-'}
                          {formatDemoINR(rec.amount)}
                        </div>
                        <div className="text-[11px] font-data text-slate-400">{rec.date}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 3: INCOME, EXPENSE & SAMPLE RECEIPT ===================== */}
      {activeTab === 'transactions' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setTxSubTab('deposits')}
                className={`min-h-[42px] px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 ${
                  txSubTab === 'deposits'
                    ? 'bg-[#0B4F32] text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <ArrowDownLeft className="w-4 h-4" />
                <span>
                  {lang === 'hi' ? 'जमा राशि (Income)' : lang === 'ur' ? 'جمع رقم (Income)' : 'Deposit History'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setTxSubTab('expenses')}
                className={`min-h-[42px] px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 ${
                  txSubTab === 'expenses'
                    ? 'bg-[#0B4F32] text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                <ArrowUpRight className="w-4 h-4" />
                <span>
                  {lang === 'hi' ? 'खर्च हिस्ट्री (Expenses)' : lang === 'ur' ? 'اخراجات (Expenses)' : 'Expense History'}
                </span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={txFundFilter}
                onChange={(e) => setTxFundFilter(e.target.value)}
                aria-label="Filter demo transactions by fund"
                className="min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs sm:text-sm text-slate-800 dark:text-slate-100"
              >
                <option value="all">
                  {lang === 'hi' ? 'सभी डेमो फंड' : lang === 'ur' ? 'تمام ڈیمو فنڈز' : 'All Demo Funds'}
                </option>
                {DEMO_FUNDS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {pickText(lang, f.name)}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() =>
                  triggerDemoGuard(
                    txSubTab === 'deposits' ? 'New Deposit Entry' : 'New Expense Entry'
                  )
                }
                className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:border-[#0B4F32]"
              >
                + {txSubTab === 'deposits' ? 'Add Deposit (DEMO)' : 'Add Expense (DEMO)'}
              </button>
            </div>
          </div>

          {txSubTab === 'deposits' ? (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    <th className="py-3 px-3 font-semibold">Receipt / Date</th>
                    <th className="py-3 px-3 font-semibold">Member &amp; ID</th>
                    <th className="py-3 px-3 font-semibold">Fund &amp; Method</th>
                    <th className="py-3 px-3 font-semibold text-right">Amount</th>
                    <th className="py-3 px-3 font-semibold text-right">Sample Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredDeposits.map((dep) => (
                    <tr key={dep.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                      <td className="py-3 px-3">
                        <div className="font-data font-semibold text-slate-900 dark:text-white">
                          {dep.receiptNo}
                        </div>
                        <div className="text-[11px] font-data text-slate-500">{dep.date}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white">{dep.memberName}</div>
                        <div className="text-[11px] font-data text-slate-500">{dep.memberId}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {pickText(lang, dep.fundName)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {dep.paymentMethod} · {dep.collectedBy}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-data font-bold text-[#0B4F32] dark:text-emerald-400">
                        +{formatDemoINR(dep.amount)}
                      </td>
                      <td className="py-3 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedReceipt(dep)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                          <span>{lang === 'hi' ? 'रसीद देखें' : 'View Receipt'}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    <th className="py-3 px-3 font-semibold">Voucher / Date</th>
                    <th className="py-3 px-3 font-semibold">Expense &amp; Payee</th>
                    <th className="py-3 px-3 font-semibold">Fund &amp; Method</th>
                    <th className="py-3 px-3 font-semibold">Bill Proof</th>
                    <th className="py-3 px-3 font-semibold text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filteredExpenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                      <td className="py-3 px-3">
                        <div className="font-data font-semibold text-slate-900 dark:text-white">
                          {exp.voucherNo}
                        </div>
                        <div className="text-[11px] font-data text-slate-500">{exp.date}</div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {pickText(lang, exp.title)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Payee: {exp.payee} · By {exp.recordedBy}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {pickText(lang, exp.fundName)}
                        </div>
                        <div className="text-[11px] text-slate-500">{exp.paymentMethod}</div>
                      </td>
                      <td className="py-3 px-3">
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0B4F32] dark:text-emerald-400">
                          <Paperclip className="w-3.5 h-3.5" />
                          <span>Bill Attached (DEMO)</span>
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right font-data font-bold text-rose-700 dark:text-rose-400">
                        -{formatDemoINR(exp.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ===================== TAB 4: MEMBER PROFILE & ID SYSTEM ===================== */}
      {activeTab === 'members' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 space-y-2.5">
            <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-slate-800">
              <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                {lang === 'hi' ? 'सदस्य चुनें (DEMO)' : 'Select Demo Member'}
              </h4>
              <span className="text-[11px] font-data text-amber-700 dark:text-amber-300 font-semibold">
                SAMPLE LIST
              </span>
            </div>
            {DEMO_MEMBERS.map((m) => {
              const active = m.memberId === selectedMember.memberId;
              return (
                <button
                  key={m.memberId}
                  type="button"
                  onClick={() => setSelectedMemberId(m.memberId)}
                  className={`w-full text-left p-3 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
                    active
                      ? 'border-[#0B4F32] bg-emerald-50/70 dark:bg-emerald-950/35'
                      : 'border-slate-200 dark:border-slate-800 hover:border-[#0B4F32]/50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {m.name}
                    </div>
                    <div className="text-xs font-data text-slate-500 dark:text-slate-400">
                      {m.memberId} · {m.role}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-data font-bold text-[#0B4F32] dark:text-emerald-400">
                      {formatDemoINR(m.totalDeposited)}
                    </div>
                    <div
                      className={`text-[11px] font-semibold ${
                        m.pendingDue > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500'
                      }`}
                    >
                      {m.pendingDue > 0 ? `Due ${formatDemoINR(m.pendingDue)}` : m.status}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-full bg-[#0B4F32] text-white flex items-center justify-center shrink-0">
                  <UserCircle2 className="w-7 h-7" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-data font-bold text-[#0B4F32] dark:text-emerald-400">
                      {selectedMember.memberId}
                    </span>
                    <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                      {selectedMember.role} · DEMO
                    </span>
                  </div>
                  <h4 className="text-lg font-bold text-slate-900 dark:text-white">
                    {selectedMember.name}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {selectedMember.ward} · {selectedMember.maskedPhone}
                  </p>
                </div>
              </div>
              <div className="text-left sm:text-right text-xs text-slate-500 dark:text-slate-400">
                <div>Committee: {DEMO_COMMITTEE.committeeId}</div>
                <div>Joined: {selectedMember.joinedDate}</div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-xl bg-slate-50 dark:bg-slate-900/70 p-3 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Monthly Rate</div>
                <div className="mt-1 text-base font-bold font-data text-slate-900 dark:text-white">
                  {formatDemoINR(selectedMember.monthlyRate)}
                </div>
              </div>
              <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 p-3 border border-emerald-200 dark:border-emerald-900">
                <div className="text-[11px] text-[#0B4F32] dark:text-emerald-300">Total Paid</div>
                <div className="mt-1 text-base font-bold font-data text-[#0B4F32] dark:text-emerald-400">
                  {formatDemoINR(selectedMember.totalDeposited)}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-slate-900/70 p-3 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Pending Due</div>
                <div
                  className={`mt-1 text-base font-bold font-data ${
                    selectedMember.pendingDue > 0
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-slate-900 dark:text-white'
                  }`}
                >
                  {formatDemoINR(selectedMember.pendingDue)}
                </div>
              </div>
            </div>

            <div>
              <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                {lang === 'hi' ? 'सदस्य की हालिया रसीदें (DEMO)' : 'Member Deposit History (DEMO)'}
              </h5>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                {selectedMember.recentPayments.map((p) => (
                  <div
                    key={p.receiptNo}
                    className="p-3 flex items-center justify-between gap-3 text-xs sm:text-sm"
                  >
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {p.month} · <span className="font-data">{p.receiptNo}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {p.date} · {p.method}
                      </div>
                    </div>
                    <div className="font-data font-bold text-[#0B4F32] dark:text-emerald-400">
                      +{formatDemoINR(p.amount)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 5: PDF & EXCEL REPORTS PREVIEW ===================== */}
      {activeTab === 'reports' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                SAMPLE STATEMENT PREVIEW · DEMO ONLY
              </div>
              <h4 className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                {pickText(lang, DEMO_COMMITTEE.name)} — Monthly Financial Statement
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {pickText(lang, DEMO_COMMITTEE.periodLabel)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  triggerDemoGuard(
                    lang === 'hi' ? 'PDF रिपोर्ट डाउनलोड' : 'Real PDF Statement Download'
                  )
                }
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2"
              >
                <FileText className="w-4 h-4" />
                <span>PDF Report (DEMO)</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  triggerDemoGuard(
                    lang === 'hi' ? 'Excel रिपोर्ट डाउनलोड' : 'Real Excel Export'
                  )
                }
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-2 hover:border-[#0B4F32]"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400" />
                <span>Excel Export (DEMO)</span>
              </button>
            </div>
          </div>

          {/* Realistic A4-style Report Summary Table */}
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-[#0B4F32] text-white">
                  <th className="py-3 px-3.5 font-semibold">Fund Name (DEMO)</th>
                  <th className="py-3 px-3.5 font-semibold text-right">Total Income</th>
                  <th className="py-3 px-3.5 font-semibold text-right">Total Expense</th>
                  <th className="py-3 px-3.5 font-semibold text-right">Closing Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {DEMO_FUNDS.map((f) => (
                  <tr key={f.id}>
                    <td className="py-3 px-3.5 font-semibold text-slate-900 dark:text-white">
                      {pickText(lang, f.name)}
                    </td>
                    <td className="py-3 px-3.5 text-right font-data text-[#0B4F32] dark:text-emerald-400">
                      {formatDemoINR(f.totalIncome)}
                    </td>
                    <td className="py-3 px-3.5 text-right font-data text-rose-700 dark:text-rose-400">
                      {formatDemoINR(f.totalExpense)}
                    </td>
                    <td className="py-3 px-3.5 text-right font-data font-bold text-slate-900 dark:text-white">
                      {formatDemoINR(f.balance)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-emerald-50 dark:bg-emerald-950/40 border-t-2 border-[#0B4F32] font-bold">
                  <td className="py-3 px-3.5 text-slate-900 dark:text-white">
                    Grand Total (Sample Committee)
                  </td>
                  <td className="py-3 px-3.5 text-right font-data text-[#0B4F32] dark:text-emerald-400">
                    {formatDemoINR(DEMO_TOTALS.totalIncome)}
                  </td>
                  <td className="py-3 px-3.5 text-right font-data text-rose-700 dark:text-rose-400">
                    {formatDemoINR(DEMO_TOTALS.totalExpense)}
                  </td>
                  <td className="py-3 px-3.5 text-right font-data text-slate-950 dark:text-white">
                    {formatDemoINR(DEMO_TOTALS.netBalance)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-slate-500 dark:text-slate-400 pt-2">
            <div className="border-t border-dashed border-slate-300 dark:border-slate-700 pt-2">
              Prepared By: Demo Secretary (DEMO)
            </div>
            <div className="border-t border-dashed border-slate-300 dark:border-slate-700 pt-2">
              Verified By: Demo Treasurer (DEMO)
            </div>
            <div className="border-t border-dashed border-slate-300 dark:border-slate-700 pt-2">
              Approved By: Demo Owner (DEMO)
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 6: AUDIO & VIDEO CALLING UI SIMULATOR ===================== */}
      {activeTab === 'calling' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 p-3.5 flex items-start gap-2.5 text-xs sm:text-sm text-slate-700 dark:text-slate-300">
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#0B4F32] dark:text-emerald-400" />
            <span>
              {lang === 'hi'
                ? 'यह कॉलिंग स्क्रीन का सुरक्षित DEMO सिम्युलेटर है (कोई असली कॉल या कैमरा एक्सेस नहीं)। Login के बाद आप अपनी ही कमिटी के सदस्यों के साथ असली इंटरनेट Audio और Video Call कर सकते हैं।'
                : 'This is a safe interactive UI preview (no real call, mic, or camera access in Preview Mode). After Login, real WebRTC Audio & Video Calling works strictly within your own Committee ID.'}
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Committee Call Directory & Call History */}
            <div className="lg:col-span-6 space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                    {lang === 'hi' ? 'कमिटी कॉल डायरेक्टरी (DEMO)' : 'Same-Committee Call Directory (DEMO)'}
                  </h4>
                  <button
                    type="button"
                    onClick={() => startIncomingSim(DEMO_CALL_CONTACTS[0], 'video')}
                    className="text-xs font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline"
                  >
                    {lang === 'hi' ? 'इनकमिंग कॉल देखें' : 'Test Incoming Call UI'}
                  </button>
                </div>

                <div className="space-y-2.5">
                  {DEMO_CALL_CONTACTS.map((contact) => (
                    <div
                      key={contact.id}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-[#0B4F32] text-white font-bold text-xs flex items-center justify-center shrink-0">
                          {contact.initials}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {contact.name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="font-data">{contact.userId}</span> · {contact.role}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => startSimCall(contact, 'audio')}
                          aria-label={`Demo audio call ${contact.name}`}
                          className="min-h-[40px] min-w-[40px] rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-[#0B4F32] dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 inline-flex items-center justify-center hover:bg-[#0B4F32] hover:text-white transition-colors"
                        >
                          <PhoneCall className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => startSimCall(contact, 'video')}
                          aria-label={`Demo video call ${contact.name}`}
                          className="min-h-[40px] min-w-[40px] rounded-xl bg-[#0B4F32] text-white inline-flex items-center justify-center hover:bg-[#093F28] transition-colors"
                        >
                          <Video className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Sample Call History */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-4 space-y-2.5">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  {lang === 'hi' ? 'कॉल हिस्ट्री (DEMO)' : 'Call History (DEMO)'}
                </h4>
                {DEMO_CALL_HISTORY.map((item) => (
                  <div
                    key={item.id}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {item.direction === 'missed' ? (
                        <PhoneMissed className="w-4 h-4 text-rose-600 shrink-0" />
                      ) : item.direction === 'incoming' ? (
                        <PhoneIncoming className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400 shrink-0" />
                      ) : item.callType === 'video' ? (
                        <Video className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400 shrink-0" />
                      ) : (
                        <PhoneCall className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white truncate">
                          {item.peerName}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {item.timeLabel} · {item.callType.toUpperCase()}
                        </div>
                      </div>
                    </div>
                    <span className="font-data font-semibold text-slate-700 dark:text-slate-300 shrink-0">
                      {item.duration}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Right: Interactive Call Stage Simulator */}
            <div className="lg:col-span-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-[#0D1A14] text-white p-5 flex flex-col justify-between min-h-[380px]">
              <div className="flex items-center justify-between text-xs text-emerald-200/90">
                <span className="font-data font-semibold">{DEMO_COMMITTEE.committeeId}</span>
                <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 font-bold">
                  DEMO CALL PREVIEW
                </span>
              </div>

              {simPhase === 'idle' || simPhase === 'ended' ? (
                <div className="my-auto text-center space-y-4 py-8">
                  <div className="w-16 h-16 mx-auto rounded-full bg-white/10 flex items-center justify-center">
                    <PhoneCall className="w-8 h-8 text-emerald-300" />
                  </div>
                  <div>
                    <h5 className="text-base font-bold text-white">
                      {simPhase === 'ended'
                        ? lang === 'hi'
                          ? 'डेमो कॉल समाप्त (Call Ended)'
                          : 'Demo Call Ended'
                        : lang === 'hi'
                        ? 'ऑडियो या वीडियो कॉल डेमो आजमाएं'
                        : 'Try Audio or Video Call Preview'}
                    </h5>
                    <p className="mt-1 text-xs text-emerald-100/80 max-w-sm mx-auto">
                      {lang === 'hi'
                        ? 'बाईं ओर किसी भी कमिटी सदस्य के कॉल बटन पर क्लिक करें या नीचे से इनकमिंग कॉल स्क्रीन देखें।'
                        : 'Click any Audio or Video button in the demo directory, or preview how an Incoming Call screen looks.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => startSimCall(DEMO_CALL_CONTACTS[0], 'audio')}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0B4F32] hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <PhoneCall className="w-4 h-4" />
                      <span>Demo Audio Call</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => startSimCall(DEMO_CALL_CONTACTS[1], 'video')}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Video className="w-4 h-4" />
                      <span>Demo Video Call</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => startIncomingSim(DEMO_CALL_CONTACTS[0], 'audio')}
                      className="min-h-[42px] px-4 py-2 rounded-xl border border-emerald-400/40 text-emerald-200 hover:bg-white/10 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <PhoneIncoming className="w-4 h-4" />
                      <span>Incoming Call UI</span>
                    </button>
                  </div>
                </div>
              ) : simPhase === 'incoming' ? (
                <div className="my-auto text-center space-y-5 py-6">
                  <div className="w-20 h-20 mx-auto rounded-full bg-[#0B4F32] border-2 border-emerald-300 flex items-center justify-center text-2xl font-bold">
                    {simPeer.initials}
                  </div>
                  <div>
                    <div className="text-xs uppercase tracking-widest text-amber-300 font-semibold">
                      Incoming {simCallType === 'video' ? 'Video' : 'Audio'} Call (DEMO)
                    </div>
                    <h5 className="mt-1 text-xl font-bold">{simPeer.name}</h5>
                    <div className="text-xs font-data text-emerald-200/80 mt-0.5">
                      {simPeer.userId} · {pickText(lang, DEMO_COMMITTEE.name)}
                    </div>
                  </div>
                  <div className="flex items-center justify-center gap-4 pt-2">
                    <button
                      type="button"
                      onClick={() => setSimPhase('ended')}
                      className="min-h-[48px] px-5 py-2.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-2"
                    >
                      <PhoneOff className="w-4 h-4" />
                      <span>Reject</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSimPhase(simCallType === 'video' ? 'active_video' : 'active_audio')
                      }
                      className="min-h-[48px] px-5 py-2.5 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-2"
                    >
                      <PhoneCall className="w-4 h-4" />
                      <span>Accept (Demo)</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="my-auto space-y-5 py-4">
                  {/* Video or Audio Stage */}
                  {simPhase === 'active_video' ? (
                    <div className="relative rounded-xl bg-gradient-to-br from-[#123325] to-[#08150F] border border-emerald-700/50 h-48 flex flex-col items-center justify-center p-4 text-center">
                      <div className="w-16 h-16 rounded-full bg-[#0B4F32] flex items-center justify-center text-xl font-bold">
                        {simPeer.initials}
                      </div>
                      <div className="mt-2 text-sm font-bold">{simPeer.name}</div>
                      <div className="text-[11px] text-emerald-200/80">
                        Simulated Live Video Feed · {formatCallTimer(simSeconds)}
                      </div>
                      {/* Self camera PiP preview */}
                      <div className="absolute bottom-2.5 right-2.5 w-24 h-16 rounded-lg bg-slate-900/90 border border-white/20 flex flex-col items-center justify-center text-[10px] text-slate-300">
                        {simCameraOff ? (
                          <>
                            <VideoOff className="w-4 h-4 text-rose-400 mb-0.5" />
                            <span>Cam Off</span>
                          </>
                        ) : (
                          <>
                            <Video className="w-4 h-4 text-emerald-400 mb-0.5" />
                            <span>{simCameraFacing === 'front' ? 'Front Cam' : 'Back Cam'}</span>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="text-center py-6 space-y-2">
                      <div className="w-20 h-20 mx-auto rounded-full bg-[#0B4F32] border border-emerald-400/50 flex items-center justify-center text-2xl font-bold">
                        {simPeer.initials}
                      </div>
                      <h5 className="text-lg font-bold">{simPeer.name}</h5>
                      <div className="text-xs font-data text-emerald-300">
                        Demo Audio Call Connected · {formatCallTimer(simSeconds)}
                      </div>
                    </div>
                  )}

                  {/* Call Controls */}
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => setSimMuted((m) => !m)}
                      className={`min-h-[44px] px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 ${
                        simMuted ? 'bg-amber-600 text-white' : 'bg-white/15 hover:bg-white/25 text-white'
                      }`}
                    >
                      {simMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                      <span>{simMuted ? 'Unmute' : 'Mute'}</span>
                    </button>

                    {simPhase === 'active_video' && (
                      <>
                        <button
                          type="button"
                          onClick={() => setSimCameraOff((c) => !c)}
                          className={`min-h-[44px] px-3.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 ${
                            simCameraOff ? 'bg-amber-600 text-white' : 'bg-white/15 hover:bg-white/25 text-white'
                          }`}
                        >
                          {simCameraOff ? <VideoOff className="w-4 h-4" /> : <Video className="w-4 h-4" />}
                          <span>{simCameraOff ? 'Cam On' : 'Cam Off'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setSimCameraFacing((f) => (f === 'front' ? 'back' : 'front'))
                          }
                          className="min-h-[44px] px-3.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                        >
                          <SwitchCamera className="w-4 h-4" />
                          <span>Switch Cam</span>
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => setSimPhase('ended')}
                      className="min-h-[44px] px-4 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <PhoneOff className="w-4 h-4" />
                      <span>End Call</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-white/10 text-[11px] text-emerald-100/75 flex items-center justify-between gap-2">
                <span>Same-Committee Isolation Enforced</span>
                <span>Zero Cross-Committee Calls</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== SAMPLE RECEIPT MODAL (DEMO ONLY) ===================== */}
      {selectedReceipt && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Sample Demo Receipt"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden">
            <div className="bg-[#0B4F32] text-white p-4 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-amber-200">
                  DEMO RECEIPT · SAMPLE ONLY
                </div>
                <h4 className="text-base font-bold mt-0.5">
                  {pickText(lang, DEMO_COMMITTEE.name)}
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReceipt(null)}
                aria-label="Close receipt preview"
                className="min-h-[38px] min-w-[38px] rounded-lg bg-white/10 hover:bg-white/20 inline-flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-sm">
              <div className="flex items-center justify-between pb-3 border-b border-dashed border-slate-300 dark:border-slate-700">
                <span className="text-slate-500 dark:text-slate-400">Receipt No.</span>
                <span className="font-data font-bold text-slate-900 dark:text-white">
                  {selectedReceipt.receiptNo}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Member Name</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {selectedReceipt.memberName}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Member ID</span>
                <span className="font-data font-semibold text-slate-900 dark:text-white">
                  {selectedReceipt.memberId}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Fund</span>
                <span className="font-semibold text-slate-900 dark:text-white">
                  {pickText(lang, selectedReceipt.fundName)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Date &amp; Method</span>
                <span className="font-data text-slate-800 dark:text-slate-200">
                  {selectedReceipt.date} · {selectedReceipt.paymentMethod}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Collected By</span>
                <span className="text-slate-800 dark:text-slate-200">
                  {selectedReceipt.collectedBy}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 dark:text-slate-400">Remarks</span>
                <span className="text-right text-slate-700 dark:text-slate-300 max-w-[220px]">
                  {pickText(lang, selectedReceipt.remarks)}
                </span>
              </div>

              <div className="mt-3 p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between">
                <span className="font-bold text-[#0B4F32] dark:text-emerald-300">
                  Amount Received
                </span>
                <span className="text-xl font-bold font-data text-[#0B4F32] dark:text-emerald-300">
                  {formatDemoINR(selectedReceipt.amount)}
                </span>
              </div>

              <p className="text-[11px] text-amber-800 dark:text-amber-300 text-center pt-1">
                Sample DEMO receipt for preview only. Real PDF receipts generate automatically after Login.
              </p>

              <div className="pt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedReceipt(null)}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-semibold text-xs"
                >
                  Close Preview
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedReceipt(null);
                    onOpenRegister();
                  }}
                  className="flex-1 min-h-[44px] rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white font-semibold text-xs"
                >
                  Create Your Committee
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
