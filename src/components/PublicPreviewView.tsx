import React, { useState } from 'react';
import {
  ShieldCheck,
  Sun,
  Moon,
  LogIn,
  Building2,
  Crown,
  PlusCircle,
  LayoutDashboard,
  Shield,
  Users,
  IdCard,
  BadgeCheck,
  Wallet,
  Coins,
  GraduationCap,
  HeartPulse,
  HeartHandshake,
  ArrowUpDown,
  Calculator,
  ArrowDownLeft,
  ArrowUpRight,
  Receipt,
  FileSpreadsheet,
  PhoneCall,
  Video,
  History,
  Bell,
  Settings,
  Lock,
  Smartphone,
  CreditCard,
  MessageCircle,
  ArrowRight,
  PlayCircle,
  CheckCircle2,
  Clock,
  Sparkles,
} from 'lucide-react';
import type { Language } from '../types';
import { APP_MAIN_NAME, COMMITTEE_LOGO_URL } from '../i18n/translations';
import { PWAInstallButton } from './PWAInstallButton';
import { PublicPreviewInteractiveDemo } from './PublicPreviewInteractiveDemo';
import {
  DEMO_COMMITTEE,
  DEMO_FEATURES,
  DEMO_FUNDS,
  DEMO_TOTALS,
  PREVIEW_BENEFITS,
  PREVIEW_UI_COPY,
  formatDemoINR,
  pickText,
  type DemoFeatureItem,
  type DemoTabKey,
  type FeatureCategory,
} from '../data/publicPreviewDemo';

interface PublicPreviewViewProps {
  lang: Language;
  setLang: (l: Language) => void;
  dark: boolean;
  setDark: (d: boolean) => void;
  onOpenLogin: () => void;
  onOpenRegister: () => void;
}

const FEATURE_ICON_MAP: Record<
  DemoFeatureItem['iconKey'],
  React.ComponentType<{ className?: string }>
> = {
  building: Building2,
  crown: Crown,
  plus_circle: PlusCircle,
  layout: LayoutDashboard,
  shield_user: Shield,
  users: Users,
  id_card: IdCard,
  badge: BadgeCheck,
  wallet: Wallet,
  coins: Coins,
  graduation: GraduationCap,
  heart_pulse: HeartPulse,
  heart_handshake: HeartHandshake,
  arrow_up_down: ArrowUpDown,
  calculator: Calculator,
  arrow_down_left: ArrowDownLeft,
  arrow_up_right: ArrowUpRight,
  receipt: Receipt,
  file_spreadsheet: FileSpreadsheet,
  phone: PhoneCall,
  video: Video,
  history: History,
  bell: Bell,
  settings: Settings,
  lock: Lock,
  smartphone: Smartphone,
  credit_card: CreditCard,
  message_circle: MessageCircle,
};

export const PublicPreviewView: React.FC<PublicPreviewViewProps> = ({
  lang,
  setLang,
  dark,
  setDark,
  onOpenLogin,
  onOpenRegister,
}) => {
  const [logoError, setLogoError] = useState(false);
  const [featureFilter, setFeatureFilter] = useState<FeatureCategory>('all');
  const [demoTab, setDemoTab] = useState<DemoTabKey>('dashboard');

  const liveFeaturesCount = DEMO_FEATURES.filter((f) => f.status === 'live').length;
  const comingSoonCount = DEMO_FEATURES.filter((f) => f.status === 'coming_soon').length;

  const filteredFeatures =
    featureFilter === 'all'
      ? DEMO_FEATURES
      : DEMO_FEATURES.filter((f) => f.category === featureFilter);

  function scrollToSection(id: string) {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function openDemoTabFromFeature(tab: DemoTabKey) {
    setDemoTab(tab);
    scrollToSection('interactive-demo');
  }

  const categoryButtons: Array<{
    key: FeatureCategory;
    label: { en: string; hi: string; ur: string };
  }> = [
    { key: 'all', label: { en: `All (${DEMO_FEATURES.length})`, hi: `सभी (${DEMO_FEATURES.length})`, ur: `سب (${DEMO_FEATURES.length})` } },
    { key: 'governance', label: { en: 'Owner & Committee', hi: 'ओनर व कमिटी', ur: 'اونر و کمیٹی' } },
    { key: 'funds', label: { en: 'Funds & Accounting', hi: 'फंड व हिसाब', ur: 'فنڈز و حساب' } },
    { key: 'members', label: { en: 'Members & ID', hi: 'सदस्य व ID', ur: 'ممبران و ID' } },
    { key: 'calling', label: { en: 'Calling & Alerts', hi: 'कॉलिंग व अलर्ट', ur: 'کالنگ و الرٹس' } },
    { key: 'security', label: { en: 'Security', hi: 'सुरक्षा', ur: 'سیکیورٹی' } },
    { key: 'coming_soon', label: { en: `Coming Soon (${comingSoonCount})`, hi: `जल्द आ रहा (${comingSoonCount})`, ur: `جلد آرہا ہے (${comingSoonCount})` } },
  ];

  return (
    <div className="min-h-screen bg-[#F6F8F7] dark:bg-[#0B120F] text-slate-900 dark:text-slate-100 flex flex-col pb-24 md:pb-0">
      {/* ===================== STICKY 3-ZONE TOP BAR ===================== */}
      <header className="sticky top-0 z-40 bg-white/95 dark:bg-[#111B16]/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 min-h-[64px] py-2.5 flex items-center justify-between gap-3">
          {/* Zone 1: Generic Platform Brand + DEMO mark */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0">
              {!logoError ? (
                <img
                  src={COMMITTEE_LOGO_URL}
                  alt={`${APP_MAIN_NAME} (امانت)`}
                  referrerPolicy="no-referrer"
                  onError={() => setLogoError(true)}
                  className="w-full h-full object-contain rounded-xl"
                />
              ) : (
                <ShieldCheck className="w-6 h-6 text-[#0B4F32]" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm sm:text-base font-extrabold tracking-wide text-[#0B4F32] dark:text-emerald-400 truncate">
                  {APP_MAIN_NAME}
                </span>
                <span className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200 shrink-0" dir="rtl">
                  امانت
                </span>
                <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 shrink-0">
                  DEMO
                </span>
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {lang === 'hi'
                  ? 'पब्लिक प्रीव्यू मोड (बिना लॉगिन)'
                  : lang === 'ur'
                  ? 'پبلک پریویو موڈ (بغیر لاگ ان)'
                  : 'Public Preview Mode (No Login)'}
              </div>
            </div>
          </div>

          {/* Zone 2: Clean Section Navigation (Desktop) */}
          <nav
            aria-label="Preview navigation"
            className="hidden lg:flex items-center gap-1 text-sm font-medium text-slate-600 dark:text-slate-300"
          >
            <button
              type="button"
              onClick={() => scrollToSection('benefits-section')}
              className="px-3 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-950 dark:hover:text-white transition-colors"
            >
              {lang === 'hi' ? 'फायदे' : lang === 'ur' ? 'فوائد' : 'Benefits'}
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('interactive-demo')}
              className="px-3 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-950 dark:hover:text-white transition-colors"
            >
              {lang === 'hi' ? 'लाइव डेमो देखें' : lang === 'ur' ? 'لائیو ڈیمو' : 'Interactive Demo'}
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('all-features')}
              className="px-3 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-950 dark:hover:text-white transition-colors"
            >
              {lang === 'hi' ? 'सभी फीचर (25)' : lang === 'ur' ? 'تمام فیچرز (25)' : 'All Features (25)'}
            </button>
          </nav>

          {/* Zone 3: Language, Theme & Direct Login */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div className="hidden sm:flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800/90">
              {(['en', 'hi', 'ur'] as Language[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLang(l)}
                  className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors min-h-[34px] ${
                    lang === l
                      ? 'bg-[#0B4F32] text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                  }`}
                >
                  {l === 'en' ? 'EN' : l === 'hi' ? 'हिन्दी' : 'اردو'}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setDark(!dark)}
              aria-label="Toggle color theme"
              className="min-h-[42px] min-w-[42px] inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#121D18] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onOpenLogin}
              className="min-h-[42px] px-3.5 sm:px-4 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <LogIn className="w-4 h-4" />
              <span>{lang === 'hi' ? 'लॉगिन' : lang === 'ur' ? 'لاگ ان' : 'Login'}</span>
            </button>
          </div>
        </div>

        {/* Mobile Language Switcher Bar */}
        <div className="sm:hidden border-t border-slate-200 dark:border-slate-800 px-4 py-2 flex items-center justify-between gap-2 bg-slate-50/80 dark:bg-[#0E1713]">
          <div className="flex items-center gap-1">
            {(['en', 'hi', 'ur'] as Language[]).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => setLang(l)}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md min-h-[32px] ${
                  lang === l
                    ? 'bg-[#0B4F32] text-white'
                    : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {l === 'en' ? 'English' : l === 'hi' ? 'हिन्दी' : 'اردو'}
              </button>
            ))}
          </div>
          <PWAInstallButton lang={lang} variant="login" />
        </div>
      </header>

      {/* ===================== DEMO SECURITY ISOLATION STRIP ===================== */}
      <div className="bg-amber-50 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-900/60">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs">
          <div className="flex items-center gap-2 font-bold text-amber-900 dark:text-amber-200">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            <span>{pickText(lang, PREVIEW_UI_COPY.demoBannerTitle)}</span>
          </div>
          <p className="text-amber-800 dark:text-amber-300/90">
            {pickText(lang, PREVIEW_UI_COPY.demoBannerSub)}
          </p>
        </div>
      </div>

      {/* ===================== MAIN CONTENT ===================== */}
      <main className="flex-1">
        {/* HERO SECTION */}
        <section className="bg-[#0B4F32] text-white">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-14 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-7 space-y-5">
              <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-200">
                <Sparkles className="w-4 h-4" />
                <span>
                  {lang === 'hi'
                    ? 'गांव, मस्जिद, मदरसा व सामाजिक कमिटियों के लिए सुरक्षित ऐप'
                    : lang === 'ur'
                    ? 'گاؤں، مسجد، مدرسہ اور سماجی کمیٹیوں کے لیے محفوظ ایپ'
                    : 'Trusted Multi-Committee Platform for Rural & Community Committees'}
                </span>
              </div>

              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight leading-tight text-white">
                {lang === 'hi'
                  ? 'अपनी कमिटी का पूरा हिसाब, फंड, रसीद और कॉलिंग — एक ही सरल ऐप में'
                  : lang === 'ur'
                  ? 'اپنی کمیٹی کا مکمل حساب، فنڈز، رسیدیں اور کالنگ — ایک ہی آسان ایپ میں'
                  : 'Complete Committee Accounts, Funds, Receipts & Calling — In One Simple App'}
              </h1>

              <p className="text-sm sm:text-base text-emerald-50/90 leading-relaxed max-w-2xl">
                {lang === 'hi'
                  ? 'बिना लॉगिन किए नीचे ऐप के सभी 25 मुख्य फीचर और इंटरएक्टिव डेमो डैशबोर्ड देखें। समझें कि कैसे हर कमिटी का डेटा अलग और सुरक्षित रहता है, रसीदें तुरंत बनती हैं और हर सदस्य पारदर्शी हिसाब देख सकता है।'
                  : lang === 'ur'
                  ? 'لاگ ان کیے بغیر نیچے ایپ کے تمام 25 بنیادی فیچرز اور انٹرایکٹو ڈیمو ڈیش بورڈ دیکھیں۔ سمجھیں کہ ہر کمیٹی کا ڈیٹا کیسے محفوظ رہتا ہے اور ہر ممبر شفاف حساب دیکھ سکتا ہے۔'
                  : 'Explore all 25 core features and test the interactive demo workspace below without signing in. See how each committee stays 100% isolated, generates instant receipts, calculates fund balances automatically, and connects members with built-in audio & video calls.'}
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => scrollToSection('interactive-demo')}
                  className="min-h-[48px] px-5 py-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-sm inline-flex items-center gap-2 transition-colors"
                >
                  <PlayCircle className="w-5 h-5" />
                  <span>
                    {lang === 'hi'
                      ? 'इंटरएक्टिव डेमो देखें'
                      : lang === 'ur'
                      ? 'انٹرایکٹو ڈیمو دیکھیں'
                      : 'Try Interactive Demo'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onOpenRegister}
                  className="min-h-[48px] px-5 py-3 rounded-xl bg-white hover:bg-emerald-50 text-[#0B4F32] font-bold text-sm inline-flex items-center gap-2 transition-colors"
                >
                  <Building2 className="w-4 h-4" />
                  <span>
                    {lang === 'hi'
                      ? 'नई कमिटी बनाएं / Owner Register'
                      : lang === 'ur'
                      ? 'نئی کمیٹی بنائیں / اونر رجسٹر'
                      : 'Create New Committee'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onOpenLogin}
                  className="min-h-[48px] px-4 py-3 rounded-xl border border-white/30 hover:bg-white/10 text-white font-semibold text-sm inline-flex items-center gap-2 transition-colors"
                >
                  <LogIn className="w-4 h-4" />
                  <span>
                    {lang === 'hi'
                      ? 'पहले से अकाउंट है? Login करें'
                      : lang === 'ur'
                      ? 'اکاؤنٹ موجود ہے؟ Login کریں'
                      : 'Already Have an Account? Login'}
                  </span>
                </button>
              </div>
            </div>

            {/* Right: Clean Sample Committee Snapshot Card */}
            <div className="lg:col-span-5">
              <div className="rounded-2xl bg-white/10 border border-white/15 p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-amber-200">
                    SAMPLE DEMO SNAPSHOT
                  </span>
                  <span className="text-xs font-data text-emerald-100/90">
                    {DEMO_COMMITTEE.committeeId}
                  </span>
                </div>

                <div>
                  <h2 className="text-lg font-bold text-white">
                    {pickText(lang, DEMO_COMMITTEE.name)}
                  </h2>
                  <p className="text-xs text-emerald-100/80 mt-0.5">
                    {pickText(lang, DEMO_COMMITTEE.location)}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-xl bg-black/20 p-3">
                    <div className="text-[11px] text-emerald-100/80">
                      {lang === 'hi' ? 'डेमो नेट बैलेंस' : 'Demo Net Balance'}
                    </div>
                    <div className="mt-1 text-xl font-bold font-data text-amber-200">
                      {formatDemoINR(DEMO_TOTALS.netBalance)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-black/20 p-3">
                    <div className="text-[11px] text-emerald-100/80">
                      {lang === 'hi' ? 'लाइव फीचर्स तैयार' : 'Live Features Ready'}
                    </div>
                    <div className="mt-1 text-xl font-bold font-data text-white">
                      {liveFeaturesCount} / 25
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 text-xs text-emerald-50/90 pt-1 border-t border-white/15">
                  <div className="flex items-center justify-between">
                    <span>Demo Funds Included</span>
                    <span className="font-data font-semibold">{DEMO_FUNDS.length} Separate Funds</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Real Committee Data Exposed</span>
                    <span className="font-data font-semibold text-amber-200">0% (100% Locked)</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ===================== KEY BENEFITS FOR COMMITTEES ===================== */}
        <section id="benefits-section" className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-12">
          <div className="mb-6">
            <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
              {lang === 'hi'
                ? 'आपकी कमिटी के लिए यह ऐप क्यों उपयोगी है?'
                : lang === 'ur'
                ? 'یہ ایپ آپ کی کمیٹی کے لیے کیوں مفید ہے؟'
                : 'Why Committees Trust AMANAT'}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
              {lang === 'hi'
                ? 'सरल भाषा, बड़े बटन और हर रुपये का पारदर्शी डिजिटल हिसाब — ताकि गांव या संस्था का हर सदस्य आसानी से समझ सके।'
                : 'Simple language, mobile-first buttons, and complete financial clarity built for village and community committees.'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {PREVIEW_BENEFITS.map((benefit, idx) => (
              <div
                key={benefit.id}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] p-5 flex flex-col justify-between"
              >
                <div>
                  <div className="text-xs font-data font-bold text-[#0B4F32] dark:text-emerald-400 mb-2">
                    0{idx + 1}
                  </div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {pickText(lang, benefit.title)}
                  </h3>
                  <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    {pickText(lang, benefit.body)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* ===================== INTERACTIVE DEMO WORKSPACE ===================== */}
        <section
          id="interactive-demo"
          className="border-y border-slate-200 dark:border-slate-800 bg-white/60 dark:bg-[#0F1814] py-10 sm:py-12"
        >
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-[#0B4F32] dark:text-emerald-400">
                  {lang === 'hi'
                    ? 'हाथ से चलाकर देखें (100% सुरक्षित DEMO)'
                    : lang === 'ur'
                    ? 'خود چلا کر دیکھیں (100% محفوظ DEMO)'
                    : 'Interactive Sandbox · Click & Explore Safely'}
                </div>
                <h2 className="mt-1 text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
                  {lang === 'hi'
                    ? 'डेमो डैशबोर्ड, फंड, रसीद, रिपोर्ट और कॉलिंग प्रीव्यू'
                    : lang === 'ur'
                    ? 'ڈیمو ڈیش بورڈ، فنڈز، رسید، رپورٹ اور کالنگ پریویو'
                    : 'Interactive Demo Dashboard, Funds, Receipts, Reports & Calling'}
                </h2>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm">
                {lang === 'hi'
                  ? 'यहाँ दिखाया गया सारा डेटा केवल DEMO उदाहरण है। आप कोई भी टैब खोलकर ऐप का अनुभव ले सकते हैं।'
                  : 'All figures below are sample DEMO records only. Explore every module freely without affecting any real account.'}
              </p>
            </div>

            <PublicPreviewInteractiveDemo
              lang={lang}
              activeTab={demoTab}
              setActiveTab={setDemoTab}
              onOpenLogin={onOpenLogin}
              onOpenRegister={onOpenRegister}
            />
          </div>
        </section>

        {/* ===================== ALL 25 FEATURES + COMING SOON ===================== */}
        <section id="all-features" className="max-w-6xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
                {lang === 'hi'
                  ? 'ऐप के सभी 25 मुख्य फीचर और ईमानदार स्थिति'
                  : lang === 'ur'
                  ? 'ایپ کے تمام 25 بنیادی فیچرز اور شفاف اسٹیٹس'
                  : 'All 25 Core Features & Transparent Status'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                {lang === 'hi'
                  ? 'जो फीचर पूरी तरह काम कर रहे हैं वे Available Now के रूप में दिखते हैं, और भविष्य के अपडेट ईमानदारी से Coming Soon चिह्नित हैं।'
                  : 'Every live feature is marked Available Now with a live demo link, while upcoming upgrades are honestly labeled Coming Soon.'}
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs font-semibold shrink-0">
              <span className="inline-flex items-center gap-1.5 text-[#0B4F32] dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4" />
                <span>{liveFeaturesCount} Available Now</span>
              </span>
              <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                <Clock className="w-4 h-4" />
                <span>{comingSoonCount} Coming Soon</span>
              </span>
            </div>
          </div>

          {/* Category Filter Strip */}
          <div className="flex flex-wrap items-center gap-2">
            {categoryButtons.map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() => setFeatureFilter(cat.key)}
                className={`min-h-[40px] px-3.5 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                  featureFilter === cat.key
                    ? 'bg-[#0B4F32] border-[#0B4F32] text-white'
                    : 'bg-white dark:bg-[#121D18] border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-[#0B4F32]/50'
                }`}
              >
                {pickText(lang, cat.label)}
              </button>
            ))}
          </div>

          {/* Feature Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredFeatures.map((feature) => {
              const Icon = FEATURE_ICON_MAP[feature.iconKey] || ShieldCheck;
              const isComingSoon = feature.status === 'coming_soon';
              return (
                <div
                  key={feature.id}
                  className={`rounded-2xl border p-4 sm:p-5 flex flex-col justify-between transition-colors ${
                    isComingSoon
                      ? 'border-amber-200/90 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/15'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18]'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                          isComingSoon
                            ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200'
                            : 'bg-emerald-50 dark:bg-emerald-950/50 text-[#0B4F32] dark:text-emerald-400'
                        }`}
                      >
                        <Icon className="w-5 h-5" />
                      </div>
                      <span
                        className={`text-[11px] font-bold uppercase tracking-wider ${
                          isComingSoon
                            ? 'text-amber-800 dark:text-amber-300'
                            : 'text-[#0B4F32] dark:text-emerald-400'
                        }`}
                      >
                        {isComingSoon
                          ? lang === 'hi'
                            ? 'Coming Soon'
                            : 'Coming Soon'
                          : lang === 'hi'
                          ? 'उपलब्ध (Live)'
                          : 'Available Now'}
                      </span>
                    </div>

                    <h3 className="mt-3 text-base font-bold text-slate-900 dark:text-white">
                      {pickText(lang, feature.title)}
                    </h3>
                    <p className="mt-1.5 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                      {pickText(lang, feature.summary)}
                    </p>
                  </div>

                  {!isComingSoon && feature.demoTab && (
                    <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800/80">
                      <button
                        type="button"
                        onClick={() => openDemoTabFromFeature(feature.demoTab!)}
                        className="text-xs font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                      >
                        <span>
                          {lang === 'hi'
                            ? 'डेमो स्क्रीन में देखें'
                            : lang === 'ur'
                            ? 'ڈیمو اسکرین دیکھیں'
                            : 'Open in Interactive Demo'}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* ===================== CONVERSION CTA SECTION ===================== */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 pb-14">
          <div className="rounded-2xl bg-[#0B4F32] text-white p-6 sm:p-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <div className="text-xs font-bold uppercase tracking-wider text-amber-200">
                {lang === 'hi' ? 'अब अपनी कमिटी शुरू करें' : 'Ready for Your Committee?'}
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-white">
                {lang === 'hi'
                  ? 'अपनी अलग और सुरक्षित कमिटी बनाएं या लॉगिन करें'
                  : lang === 'ur'
                  ? 'اپنی علیحدہ اور محفوظ کمیٹی بنائیں یا لاگ ان کریں'
                  : 'Create Your Own Isolated Committee or Sign In Now'}
              </h2>
              <p className="text-sm text-emerald-100/90">
                {lang === 'hi'
                  ? 'कुछ ही मिनटों में नई कमिटी रजिस्टर करें, अपनी यूनिक Committee ID और Owner ID पाएं, और सदस्यों को जोड़ें।'
                  : 'Register as a Committee Owner in minutes, receive your unique Committee ID, and start transparent digital record-keeping.'}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={onOpenRegister}
                className="min-h-[48px] px-5 py-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Building2 className="w-4 h-4" />
                <span>
                  {lang === 'hi'
                    ? 'नई कमिटी बनाएं'
                    : lang === 'ur'
                    ? 'نئی کمیٹی بنائیں'
                    : 'Create New Committee'}
                </span>
              </button>

              <button
                type="button"
                onClick={onOpenRegister}
                className="min-h-[48px] px-5 py-3 rounded-xl bg-white hover:bg-emerald-50 text-[#0B4F32] font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Crown className="w-4 h-4" />
                <span>
                  {lang === 'hi'
                    ? 'Owner के रूप में रजिस्टर करें'
                    : lang === 'ur'
                    ? 'اونر کے طور پر رجسٹر کریں'
                    : 'Register as Owner'}
                </span>
              </button>

              <button
                type="button"
                onClick={onOpenLogin}
                className="min-h-[48px] px-5 py-3 rounded-xl border border-white/35 hover:bg-white/10 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                <LogIn className="w-4 h-4" />
                <span>
                  {lang === 'hi'
                    ? 'पहले से अकाउंट है? Login'
                    : lang === 'ur'
                    ? 'پہلے سے اکاؤنٹ ہے؟ Login'
                    : 'Already Have an Account? Login'}
                </span>
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* ===================== MOBILE STICKY ACTION BAR ===================== */}
      <div className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-[#111B16]/95 backdrop-blur-sm border-t border-slate-200 dark:border-slate-800 px-3 py-2.5 pb-safe">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onOpenRegister}
            className="min-h-[44px] px-3 py-2 rounded-xl bg-[#0B4F32] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            <Building2 className="w-4 h-4 shrink-0" />
            <span>{lang === 'hi' ? 'नई कमिटी बनाएं' : 'Create Committee'}</span>
          </button>
          <button
            type="button"
            onClick={onOpenLogin}
            className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121D18] text-slate-900 dark:text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            <LogIn className="w-4 h-4 shrink-0 text-[#0B4F32] dark:text-emerald-400" />
            <span>{lang === 'hi' ? 'Login करें' : 'Login / Sign In'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
