import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Users,
  Wallet,
  Banknote,
  QrCode,
  ShieldCheck,
  Crown,
  Bell,
  FileBarChart2,
  Settings,
  LogOut,
  Sun,
  Moon,
  MoreHorizontal,
  X,
  CheckCircle2,
  AlertCircle,
  Shield,
  MessageSquare,
  HeartHandshake,
  PhoneCall,
  UserCircle2,
  Megaphone,
  AlertTriangle,
  CloudOff,
  CloudUpload,
  RefreshCw,
} from 'lucide-react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  apiRequest,
  getAuthToken,
  registerCloudCommitHook,
  registerPreFlightCloudSaveHook,
  setAuthToken,
  subscribeToApiMutations,
  subscribeToLiveUpdates,
  subscribeToServerRestart,
} from './lib/api';
import { callingClient, type CallingClientState } from './lib/callingClient';
import {
  auth,
  emitFirestoreWriteError,
  ensureFirebaseAuthSession,
  formatReadableFirestoreError,
  signInWithGoogle,
  signOutFirebase,
  subscribeToFirestoreWriteErrors,
  waitForInitialFirebaseAuth,
  type FirestoreWriteErrorBannerEvent,
} from './firebase';
import {
  buildUiStateFromFirestoreSnapshot,
  commitApiMutationToFirestore,
  ensureFirebaseUserProfile,
  fetchOwnedCommitteesFromFirestore,
  getLastCommitteeMetaForUid,
  isCloudDataMutationPath,
  isFirebaseTenantAuthenticated,
  loadCommitteeSnapshotCache,
  loadLatestCommitteeSnapshotFromFirestore,
  preCommitMutationToFirestore,
  recoverCommitteesFromFirestore,
  registerCommitteeInFirestore,
  saveLastCommitteeMetaForUid,
  selectPrimaryCommitteeForOwner,
  subscribeToFirestoreUpdates,
  syncMeetingDismissalToFirestore,
  syncTenantCommitteeLedgerToFirestore,
  type FirestoreHydrationSnapshot,
  type FirestoreKnownCounts,
} from './lib/firestoreSync';
import {
  countPendingCloudMutations,
  enqueuePendingCloudMutation,
  listPendingCloudMutations,
  markPendingCloudMutationError,
  removePendingCloudMutation,
} from './lib/cloudOutbox';
import {
  performConfirmedAppExit,
  useGlobalFormDirtyTracker,
  useMobileBackButton,
} from './lib/backButtonGuard';
import { LoginScreen } from './components/LoginScreen';
import { PublicPreviewView } from './components/PublicPreviewView';
import { DashboardView } from './components/DashboardView';
import { MembersView } from './components/MembersView';
import { AccountingView } from './components/AccountingView';
import { SalariesView } from './components/SalariesView';
import { BankQrView } from './components/BankQrView';
import { ApprovalsClosingView } from './components/ApprovalsClosingView';
import { CommitteeRemindersView } from './components/CommitteeRemindersView';
import { ReportsAuditSettingsView } from './components/ReportsAuditSettingsView';
import { AdminControlPanelView } from './components/AdminControlPanelView';
import { OwnerControlPanelView } from './components/OwnerControlPanelView';
import { GoogleChatView } from './components/GoogleChatView';
import { MarriageFundView } from './components/MarriageFundView';
import { CallingHubView } from './components/CallingHubView';
import { UserProfileView } from './components/UserProfileView';
import { MeetingsView } from './components/MeetingsView';
import { MeetingNoticeBoardModal } from './components/MeetingNoticeBoardModal';
import { WebRTCCallOverlay } from './components/WebRTCCallOverlay';
import { PWAInstallButton, OfflineIndicator } from './components/PWAInstallButton';
import {
  isAdminRole,
  isOwnerRole,
  isPrimaryAdminOrOwner,
  type AppSettings,
  type AuditLogRecord,
  type AuthUser,
  type BankAccountRecord,
  type CommitteeMeetingRecord,
  type CommitteeMemberRecord,
  type CommitteeProfile,
  type DashboardSummary,
  type FundSummary,
  type Language,
  type MeetingsFeedResponse,
  type MemberSummary,
  type MonthlyClosingRecord,
  type NotificationRecord,
  type NumeralSystem,
  type PaymentSubmissionRecord,
  type ReconciliationSummary,
  type ReminderLogRecord,
  type StaffSummary,
  type TransactionRecord,
} from './types';
import { APP_MAIN_NAME, COMMITTEE_LOGO_URL, COMMITTEE_TITLE, t } from './i18n/translations';

type NavKey =
  | 'dashboard'
  | 'profile'
  | 'owner_panel'
  | 'admin_panel'
  | 'members'
  | 'accounts'
  | 'salaries'
  | 'bank'
  | 'approvals'
  | 'committee'
  | 'meetings'
  | 'marriage_fund'
  | 'calling'
  | 'reminders'
  | 'google_chat'
  | 'reports'
  | 'settings';

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [committee, setCommittee] = useState<CommitteeProfile | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [firebaseAuthReady, setFirebaseAuthReady] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [cloudHydrationState, setCloudHydrationState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [cloudLoadError, setCloudLoadError] = useState<string | null>(null);
  const [unauthScreen, setUnauthScreen] = useState<'login' | 'preview'>('login');
  const [loginInitialMode, setLoginInitialMode] = useState<'login' | 'join' | 'register'>('login');
  const [publicBrand, setPublicBrand] = useState<{
    isDemoDataActive: boolean;
    appMainName?: string;
    committeeName?: string;
    committeeAddress?: string;
    appLogoUrl?: string;
    ownerCredentialsClaimed?: boolean;
    registeredCommitteesCount?: number;
  }>({ isDemoDataActive: false });

  // UI preferences
  const [lang, setLang] = useState<Language>(() => {
    const saved = localStorage.getItem('sgn_lang');
    return saved === 'hi' || saved === 'ur' ? saved : 'en';
  });
  const [numerals, setNumerals] = useState<NumeralSystem>(() => {
    const saved = localStorage.getItem('sgn_numerals');
    return saved === 'hi' ? 'hi' : 'en';
  });
  const [dark, setDark] = useState<boolean>(() => localStorage.getItem('sgn_theme') === 'dark');

  // Active route & subcontext
  const [activeTab, setActiveTab] = useState<NavKey>('dashboard');
  const [subContext, setSubContext] = useState<string | undefined>(undefined);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);
  const [firestoreWriteError, setFirestoreWriteError] = useState<FirestoreWriteErrorBannerEvent | null>(null);

  // Domain Data State
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [funds, setFunds] = useState<FundSummary[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [staff, setStaff] = useState<StaffSummary[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccountRecord[]>([]);
  const [cashBalance, setCashBalance] = useState<number>(0);
  const [reconciliation, setReconciliation] = useState<ReconciliationSummary | null>(null);
  const [submissions, setSubmissions] = useState<PaymentSubmissionRecord[]>([]);
  const [positions, setPositions] = useState<CommitteeMemberRecord[]>([]);
  const [closings, setClosings] = useState<MonthlyClosingRecord[]>([]);
  const [reminders, setReminders] = useState<ReminderLogRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [pendingSignupsCount, setPendingSignupsCount] = useState<number>(0);
  const [callingState, setCallingState] = useState<CallingClientState>(() => callingClient.getSnapshot());
  const [initialDataLoaded, setInitialDataLoaded] = useState<boolean>(false);
  const [pendingCloudOutboxCount, setPendingCloudOutboxCount] = useState<number>(0);
  const [cloudOutboxSyncing, setCloudOutboxSyncing] = useState<boolean>(false);

  // Feature 1: Committee Meetings & Notice Board State (strictly isolated per committee & per member)
  const [meetings, setMeetings] = useState<CommitteeMeetingRecord[]>([]);
  const [dismissedMeetingIds, setDismissedMeetingIds] = useState<string[]>([]);
  const [noticeBoardOpen, setNoticeBoardOpen] = useState<boolean>(false);
  const seenNoticeIdsRef = useRef<Set<string>>(new Set());

  // Feature 2: Mobile/Android/PWA Back Button Navigation & Unsaved Form Guard State
  const navHistoryRef = useRef<Array<{ tab: NavKey; subContext?: string }>>([]);
  const [hasExplicitDirtyForm, setHasExplicitDirtyForm] = useState<boolean>(false);
  const [exitModalOpen, setExitModalOpen] = useState<boolean>(false);
  const [exitBrowserHint, setExitBrowserHint] = useState<boolean>(false);
  const [unsavedConfirmOpen, setUnsavedConfirmOpen] = useState<boolean>(false);
  const pendingBackActionRef = useRef<(() => void) | null>(null);

  // Refs for persistent session recovery, Cloud-First Firestore source of truth, and Empty-Overwrite Blocker
  const hydratedCommitteeRef = useRef<string | null>(null);
  const hydrationCheckedRef = useRef<boolean>(false);
  const autoSyncTimerRef = useRef<number | null>(null);
  const lastSyncedDigestRef = useRef<string>('');
  const recoveringSessionRef = useRef<boolean>(false);
  const flushingOutboxRef = useRef<boolean>(false);
  const firestoreKnownCountsRef = useRef<FirestoreKnownCounts | null>(null);
  const lastFirestoreSnapshotRef = useRef<FirestoreHydrationSnapshot | null>(null);
  const isHydratingBackendRef = useRef<boolean>(false);
  const immediateSyncPendingRef = useRef<boolean>(false);
  const userRef = useRef<AuthUser | null>(null);
  const committeeRef = useRef<CommitteeProfile | null>(null);
  const firebaseUserRef = useRef<FirebaseUser | null>(null);
  const membersRef = useRef<MemberSummary[]>([]);
  const transactionsRef = useRef<TransactionRecord[]>([]);
  const fundsRef = useRef<FundSummary[]>([]);
  const initialDataLoadedRef = useRef<boolean>(false);
  const cloudHydrationStateRef = useRef<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const remoteHydrateTimerRef = useRef<number | null>(null);
  const sseDebounceTimerRef = useRef<number | null>(null);
  const loadAllSeqRef = useRef<number>(0);
  const lastBackendHydrateAtRef = useRef<number>(0);
  const lastHydrateFinishedAtRef = useRef<number>(0);

  // Primitive scope keys so useEffect hooks ONLY re-subscribe when user / committee / Firebase UID truly changes
  const activeUserId = user?.id || '';
  const activeUserRole = user?.role || '';
  const activeCommitteeId = String(committee?.committeeId || user?.committeeId || '')
    .trim()
    .toUpperCase();
  const activeStorageCommitteeId = String(
    committee?.storageCommitteeId || committee?.committeeId || user?.committeeId || ''
  )
    .trim()
    .toUpperCase();
  const activeIsLegacyCommittee = Boolean(committee?.isLegacy || activeStorageCommitteeId === 'CMT-SGN-0001');
  const activeFbUid = firebaseUser?.uid || '';
  const isCloudHydrationBlocking = cloudHydrationState === 'loading';

  const setStateIfChanged = useCallback(
    <T, U extends T>(setter: React.Dispatch<React.SetStateAction<T>>, next: U) => {
      setter((prev) => {
        if (Object.is(prev, next)) return prev;
        try {
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
        } catch {
          // Fall through to update if non-serializable
        }
        return next;
      });
    },
    []
  );

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    committeeRef.current = committee;
  }, [committee]);

  useEffect(() => {
    firebaseUserRef.current = firebaseUser;
  }, [firebaseUser]);

  useEffect(() => {
    membersRef.current = members;
  }, [members]);

  useEffect(() => {
    transactionsRef.current = transactions;
  }, [transactions]);

  useEffect(() => {
    fundsRef.current = funds;
  }, [funds]);

  useEffect(() => {
    initialDataLoadedRef.current = initialDataLoaded;
  }, [initialDataLoaded]);

  useEffect(() => {
    cloudHydrationStateRef.current = cloudHydrationState;
  }, [cloudHydrationState]);

  // Sync theme, lang, and RTL direction on <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', dark);
    localStorage.setItem('sgn_theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang;
    root.dir = lang === 'ur' ? 'rtl' : 'ltr';
    localStorage.setItem('sgn_lang', lang);
  }, [lang]);

  useEffect(() => {
    localStorage.setItem('sgn_numerals', numerals);
  }, [numerals]);

  const showToast = useCallback((msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
    setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, 4500);
  }, []);

  // Global Firestore Write / Auth Error Subscriber: guarantees NO Firebase error ever fails silently
  useEffect(() => {
    return subscribeToFirestoreWriteErrors((evt) => {
      setFirestoreWriteError(evt);
      showToast(`Firebase Error [${evt.code}]: ${evt.message}`, 'error');
    });
  }, [showToast]);

  const buildKnownCountsFromSnapshot = useCallback((snapshot: FirestoreHydrationSnapshot): FirestoreKnownCounts => {
    return {
      funds: snapshot.funds.length,
      members: snapshot.members.length,
      transactions: snapshot.transactions.length,
      staff: snapshot.staff.length,
      positions: snapshot.positions.length,
      meetings: snapshot.meetings?.length || 0,
      marriageFund: snapshot.marriageFund?.length || 0,
      nonZeroFunds: snapshot.funds.filter(
        (f: any) => Number(f?.openingBalance || 0) !== 0 || Number(f?.currentBalance || 0) !== 0
      ).length,
    };
  }, []);

  // Immediately render Firebase Firestore snapshot into React UI state (Rule 1 & Rule 2 — Cloud-First display)
  const applyFirestoreSnapshotToUi = useCallback(
    (snapshot: FirestoreHydrationSnapshot, targetCommittee: CommitteeProfile | null) => {
      if (!snapshot.hasData) return;
      const failedSet = new Set(snapshot.failedCollections || []);
      const ui = buildUiStateFromFirestoreSnapshot(snapshot, targetCommittee);

      // Guard against partial snapshot failures wiping already-loaded records
      const canUpdateMembers = !failedSet.has('members') && (ui.members.length > 0 || !snapshot.partialError);
      const canUpdateTransactions =
        !failedSet.has('transactions') && (ui.transactions.length > 0 || !snapshot.partialError);

      if (!snapshot.partialError || ui.members.length > 0 || membersRef.current.length === 0) {
        setStateIfChanged(setSummary, ui.summary);
      }
      if (ui.funds.length > 0 && !failedSet.has('funds')) {
        setStateIfChanged(setFunds, ui.funds);
      }
      if (canUpdateMembers) {
        setStateIfChanged(setMembers, ui.members);
      }
      if (canUpdateTransactions) {
        setStateIfChanged(setTransactions, ui.transactions);
      }
      if (!failedSet.has('salaries')) {
        setStateIfChanged(setStaff, ui.staff);
      }
      if (!failedSet.has('bank_accounts')) {
        setStateIfChanged(setBankAccounts, ui.bankAccounts);
      }
      setCashBalance((prev) => (prev === ui.summary.totalCashBalance ? prev : ui.summary.totalCashBalance));
      if (!failedSet.has('committee_members')) {
        setStateIfChanged(setPositions, ui.positions);
      }
      if (!failedSet.has('monthly_closings')) {
        setStateIfChanged(setClosings, ui.closings);
      }
      if (snapshot.meetings && snapshot.meetings.length > 0 && !failedSet.has('meetings')) {
        setStateIfChanged(setMeetings, snapshot.meetings as unknown as CommitteeMeetingRecord[]);
      }
      if (ui.settings) {
        setStateIfChanged(setSettings, ui.settings);
        const restoredLogoUrl = ui.settings.appLogoUrl;
        const restoredLogoPath = ui.settings.appLogoStoragePath || '';
        if (restoredLogoUrl && restoredLogoUrl !== '/committee-logo.png' && restoredLogoUrl !== './committee-logo.png') {
          setCommittee((prev) => {
            if (!prev) return prev;
            const nextLogoPath = restoredLogoPath || prev.logoStoragePath || '';
            if (prev.logoUrl === restoredLogoUrl && (prev.logoStoragePath || '') === nextLogoPath) {
              return prev;
            }
            return {
              ...prev,
              logoUrl: restoredLogoUrl,
              logoStoragePath: nextLogoPath,
            };
          });
        }
      }
      setInitialDataLoaded((prev) => (prev ? prev : true));
    },
    [setStateIfChanged]
  );

  // Strict, error-safe Cloud-First Firestore loader (Requirements 1–6, 8, 10)
  // NEVER clears existing UI data on error, NEVER resets known counts to 0 on failure,
  // and falls back to UID+Committee-isolated read-only snapshot cache if connection drops on open.
  const hydrateCommitteeFromFirestore = useCallback(
    async (
      fbUser: FirebaseUser,
      targetCommittee: CommitteeProfile | null,
      options?: { showBlockingLoader?: boolean; showRestoredToast?: boolean; committeeIdFallback?: string }
    ): Promise<{ ok: boolean; restored: number }> => {
      const activeCid = String(
        targetCommittee?.storageCommitteeId ||
          targetCommittee?.committeeId ||
          options?.committeeIdFallback ||
          userRef.current?.committeeId ||
          'CMT-SGN-0001'
      )
        .trim()
        .toUpperCase();
      const hydrateKey = `${activeCid}:${fbUser.uid}`;

      if (options?.showBlockingLoader) {
        setCloudHydrationState('loading');
      }
      setCloudLoadError(null);

      try {
        const snapshot = await loadLatestCommitteeSnapshotFromFirestore(fbUser, targetCommittee, activeCid);
        if (snapshot.loadError) {
          setCloudHydrationState('error');
          setCloudLoadError(snapshot.loadError);
          // On connection error during cold open, show UID+Committee-isolated cached snapshot
          // so the user STILL sees their saved records instead of empty 0s.
          if (!initialDataLoadedRef.current) {
            const cached = loadCommitteeSnapshotCache(fbUser.uid, activeCid);
            if (cached && cached.hasData) {
              applyFirestoreSnapshotToUi(cached, targetCommittee);
            }
          }
          // Keep hydrationCheckedRef false so background auto-sync CANNOT overwrite Firestore while degraded!
          hydrationCheckedRef.current = false;
          return { ok: false, restored: 0 };
        }

        if (targetCommittee) {
          saveLastCommitteeMetaForUid(fbUser.uid, targetCommittee);
        }

        const nextCounts = buildKnownCountsFromSnapshot(snapshot);
        const prevCounts = firestoreKnownCountsRef.current;
        const failedSet = new Set(snapshot.failedCollections || []);
        firestoreKnownCountsRef.current =
          prevCounts && snapshot.partialError
            ? {
                funds: failedSet.has('funds') ? Math.max(prevCounts.funds, nextCounts.funds) : nextCounts.funds,
                members: failedSet.has('members') ? Math.max(prevCounts.members, nextCounts.members) : nextCounts.members,
                transactions: failedSet.has('transactions')
                  ? Math.max(prevCounts.transactions, nextCounts.transactions)
                  : nextCounts.transactions,
                staff: failedSet.has('salaries')
                  ? Math.max(prevCounts.staff || 0, nextCounts.staff || 0)
                  : nextCounts.staff,
                positions: failedSet.has('committee_members')
                  ? Math.max(prevCounts.positions || 0, nextCounts.positions || 0)
                  : nextCounts.positions,
                meetings: failedSet.has('meetings')
                  ? Math.max(prevCounts.meetings || 0, nextCounts.meetings || 0)
                  : nextCounts.meetings,
                marriageFund: failedSet.has('marriage_fund')
                  ? Math.max(prevCounts.marriageFund || 0, nextCounts.marriageFund || 0)
                  : nextCounts.marriageFund,
                nonZeroFunds: failedSet.has('funds')
                  ? Math.max(prevCounts.nonZeroFunds || 0, nextCounts.nonZeroFunds || 0)
                  : nextCounts.nonZeroFunds,
              }
            : nextCounts;
        lastFirestoreSnapshotRef.current = snapshot;

        let totalRestored = 0;
        if (snapshot.hasData) {
          applyFirestoreSnapshotToUi(snapshot, targetCommittee);
          isHydratingBackendRef.current = true;
          try {
            const res = await apiRequest<{ ok: boolean; restored: Record<string, number> }>(
              '/api/sync/hydrate-from-firestore',
              {
                method: 'POST',
                body: snapshot,
                skipCloudCommit: true,
              }
            ).catch(() => null);
            totalRestored = Object.values(res?.restored || {}).reduce((acc, n) => acc + Number(n || 0), 0);
          } finally {
            isHydratingBackendRef.current = false;
            lastHydrateFinishedAtRef.current = Date.now();
          }
        }

        hydratedCommitteeRef.current = hydrateKey;
        hydrationCheckedRef.current = true;
        setCloudHydrationState('ready');
        setCloudLoadError(null);

        if (options?.showRestoredToast && totalRestored > 0) {
          showToast(
            lang === 'en'
              ? 'Latest committee records loaded from Firebase Cloud.'
              : lang === 'ur'
              ? 'فائر بیس کلاؤڈ سے کمٹی کا مکمل ریکارڈ لوڈ ہو گیا۔'
              : 'Firebase Cloud से कमिटी का पूरा पुराना डेटा सफलतापूर्वक लोड हो गया।',
            'success'
          );
        }

        return { ok: true, restored: totalRestored };
      } catch (err: any) {
        const msg = err?.message || 'Unable to reach Firebase Cloud right now.';
        setCloudHydrationState('error');
        setCloudLoadError(msg);
        if (!initialDataLoadedRef.current) {
          const cached = loadCommitteeSnapshotCache(fbUser.uid, activeCid);
          if (cached && cached.hasData) {
            applyFirestoreSnapshotToUi(cached, targetCommittee);
          }
        }
        hydrationCheckedRef.current = false;
        return { ok: false, restored: 0 };
      }
    },
    [applyFirestoreSnapshotToUi, buildKnownCountsFromSnapshot, lang, showToast]
  );

  // Silently restore backend session from persisted Firebase Auth user (Rule 3 — browserLocalPersistence)
  // NEVER silently creates a duplicate empty committee if Firestore committee discovery fails transiently!
  const recoverSessionFromFirebase = useCallback(async (fbUser: FirebaseUser) => {
    if (!isFirebaseTenantAuthenticated(fbUser)) return null;
    if (fbUser.emailVerified) {
      await ensureFirebaseUserProfile(fbUser, undefined, { silent: true }).catch(() => {});
    }
    const cachedMeta = getLastCommitteeMetaForUid(fbUser.uid);
    let selectedBootstrap = cachedMeta || undefined;
    try {
      const ownedCommittees = await fetchOwnedCommitteesFromFirestore(fbUser);
      const picked = selectPrimaryCommitteeForOwner(ownedCommittees, cachedMeta?.committeeId);
      if (picked) {
        selectedBootstrap = picked;
      } else {
        const recoveredMatches = await recoverCommitteesFromFirestore(fbUser);
        const firstMatch = recoveredMatches[0];
        if (firstMatch && firstMatch.committeeId) {
          selectedBootstrap = {
            committeeId: firstMatch.committeeId,
            storageCommitteeId: firstMatch.storageCommitteeId || firstMatch.committeeId,
            committeeName: firstMatch.committeeName || 'Committee Workspace',
            village: firstMatch.village || '',
            address: firstMatch.village || '',
            logoUrl: '/assets/amanat-logo.png',
            ownerUniqueId: firstMatch.loginId || fbUser.email || '',
            ownerName: firstMatch.fullName || fbUser.displayName || 'Committee Owner',
            ownerMobile: '',
            ownerEmail: fbUser.email || null,
            ownerUid: fbUser.uid,
            isLegacy: firstMatch.storageCommitteeId === 'CMT-SGN-0001',
            status: 'active',
            createdAt: '',
            updatedAt: '',
          };
        }
      }
    } catch {
      // Fall back safely to cached metadata if available; NEVER auto-provision a new empty committee on recovery
    }

    const idToken = await fbUser.getIdToken(true);
    const res = await apiRequest<{
      token?: string;
      user?: AuthUser;
      committee?: CommitteeProfile;
      isNewOwnerCommittee?: boolean;
    }>('/api/auth/firebase-login', {
      method: 'POST',
      skipAuth: true,
      body: {
        idToken,
        committeeId: selectedBootstrap?.committeeId || undefined,
        committeeBootstrap: selectedBootstrap,
        // CRITICAL DATA SAFETY: Silent session recovery on startup / 401 / Render restart MUST NEVER
        // auto-create a brand-new empty committee if local SQLite was wiped.
        allowAutoProvision: false,
      },
    });
    if (res.token && res.user) {
      setAuthToken(res.token);
      if (res.committee) {
        saveLastCommitteeMetaForUid(fbUser.uid, res.committee);
      }
      if (res.isNewOwnerCommittee && res.committee) {
        void registerCommitteeInFirestore(res.committee, fbUser).catch(() => {});
      }
      return { user: res.user, committee: res.committee };
    }
    return null;
  }, []);

  const loadAllData = useCallback(async () => {
    const reqSeq = ++loadAllSeqRef.current;
    try {
      const [
        dashRes,
        memRes,
        txnRes,
        salRes,
        bankRes,
        subRes,
        comRes,
        closeRes,
        remRes,
        notRes,
        audRes,
        curCommitteeRes,
        meetingsRes,
      ] = await Promise.all([
        apiRequest<{ summary: DashboardSummary; funds: FundSummary[]; settings: AppSettings }>('/api/dashboard'),
        apiRequest<{ members: MemberSummary[] }>('/api/members'),
        apiRequest<{ transactions: TransactionRecord[] }>('/api/transactions'),
        apiRequest<{ staff: StaffSummary[] }>('/api/salaries'),
        apiRequest<{ bankAccounts: BankAccountRecord[]; cashBalance: number; reconciliation?: ReconciliationSummary }>('/api/banks'),
        apiRequest<{ submissions: PaymentSubmissionRecord[] }>('/api/submissions'),
        apiRequest<{ positions: CommitteeMemberRecord[] }>('/api/committee'),
        apiRequest<{ closings: MonthlyClosingRecord[] }>('/api/closings'),
        apiRequest<{ reminders: ReminderLogRecord[] }>('/api/reminders'),
        apiRequest<{ notifications: NotificationRecord[] }>('/api/notifications'),
        apiRequest<{ logs: AuditLogRecord[] }>('/api/audit-logs'),
        apiRequest<{ committee: CommitteeProfile }>('/api/committees/current').catch(() => null),
        apiRequest<MeetingsFeedResponse>('/api/meetings').catch(() => null),
      ]);

      // Discard stale out-of-order responses so older fetches never overwrite newer state
      if (reqSeq !== loadAllSeqRef.current) {
        return;
      }

      // Rule 5 — Connection error safety:
      // If Firebase Cloud load is in an error state and we already hold valid data on screen,
      // NEVER let an empty/wiped backend SQLite overwrite the displayed records!
      if (
        cloudHydrationStateRef.current === 'error' &&
        initialDataLoadedRef.current &&
        memRes.members.length === 0 &&
        txnRes.transactions.length === 0
      ) {
        return;
      }

      // Rule 2 — Block Empty Overwrites on UI:
      // Never let a freshly wiped backend SQLite (0 funds, 0 balances, or 0 members/txns/staff/meetings after Render restart)
      // replace non-empty Firestore records already known to exist in the cloud.
      const known = firestoreKnownCountsRef.current;
      const backendNonZeroFunds = dashRes.funds.filter(
        (f) => Number(f.openingBalance || 0) !== 0 || Number(f.currentBalance || 0) !== 0
      ).length;
      const backendLooksWiped =
        (Boolean(known) &&
          ((dashRes.funds.length === 0 && (known?.funds || 0) > 0) ||
            (memRes.members.length === 0 && (known?.members || 0) > 0) ||
            (txnRes.transactions.length === 0 && (known?.transactions || 0) > 0) ||
            (salRes.staff.length === 0 && (known?.staff || 0) > 0) ||
            (comRes.positions.length === 0 && (known?.positions || 0) > 0) ||
            ((meetingsRes?.meetings?.length || 0) === 0 && (known?.meetings || 0) > 0) ||
            (backendNonZeroFunds === 0 && (known?.nonZeroFunds || 0) > 0))) ||
        // Also protect currently visible non-empty Firestore state if backend returns 0 members/txns during sync
        (isHydratingBackendRef.current &&
          ((memRes.members.length === 0 && membersRef.current.length > 0) ||
            (txnRes.transactions.length === 0 && transactionsRef.current.length > 0)));

      if (backendLooksWiped) {
        // CRITICAL ANTI-BLINKING GUARD:
        // If backend hydration is ALREADY in progress, immediately return and KEEP existing Firestore UI state visible!
        // Never fall through to setMembers([]) / setSummary(0)!
        if (isHydratingBackendRef.current) {
          return;
        }
        const now = Date.now();
        // Cooldown prevents repeated hydrate loops if backend cache still lags behind Firestore
        if (now - lastBackendHydrateAtRef.current < 8000) {
          return;
        }
        lastBackendHydrateAtRef.current = now;

        const cachedSnap = lastFirestoreSnapshotRef.current;
        const activeFbUser = firebaseUserRef.current || auth.currentUser;
        const activeCommittee = curCommitteeRes?.committee || committeeRef.current;
        const fallbackCid =
          activeCommittee?.storageCommitteeId ||
          activeCommittee?.committeeId ||
          userRef.current?.committeeId ||
          'CMT-SGN-0001';
        isHydratingBackendRef.current = true;
        try {
          const freshSnap =
            cachedSnap && !cachedSnap.loadError && cachedSnap.hasData
              ? cachedSnap
              : activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)
              ? await loadLatestCommitteeSnapshotFromFirestore(activeFbUser, activeCommittee, fallbackCid)
              : null;
          if (freshSnap && !freshSnap.loadError && freshSnap.hasData) {
            lastFirestoreSnapshotRef.current = freshSnap;
            firestoreKnownCountsRef.current = buildKnownCountsFromSnapshot(freshSnap);
            applyFirestoreSnapshotToUi(freshSnap, activeCommittee);
            await apiRequest('/api/sync/hydrate-from-firestore', {
              method: 'POST',
              body: freshSnap,
              skipCloudCommit: true,
            }).catch(() => {});
          }
        } finally {
          isHydratingBackendRef.current = false;
          lastHydrateFinishedAtRef.current = Date.now();
        }
        return;
      }

      const resolvedCommittee = curCommitteeRes?.committee
        ? {
            ...curCommitteeRes.committee,
            logoUrl:
              curCommitteeRes.committee.logoUrl &&
              curCommitteeRes.committee.logoUrl !== '/committee-logo.png' &&
              curCommitteeRes.committee.logoUrl !== './committee-logo.png'
                ? curCommitteeRes.committee.logoUrl
                : dashRes.settings?.appLogoUrl || curCommitteeRes.committee.logoUrl,
            logoStoragePath:
              curCommitteeRes.committee.logoStoragePath ||
              dashRes.settings?.appLogoStoragePath ||
              '',
          }
        : null;
      const resolvedSettings =
        resolvedCommittee?.logoUrl &&
        resolvedCommittee.logoUrl !== '/committee-logo.png' &&
        resolvedCommittee.logoUrl !== './committee-logo.png' &&
        (!dashRes.settings?.appLogoUrl ||
          dashRes.settings.appLogoUrl === '/committee-logo.png' ||
          dashRes.settings.appLogoUrl === './committee-logo.png')
          ? {
              ...dashRes.settings,
              appLogoUrl: resolvedCommittee.logoUrl,
              appLogoStoragePath: resolvedCommittee.logoStoragePath || dashRes.settings?.appLogoStoragePath || '',
            }
          : dashRes.settings;

      setStateIfChanged(setSummary, dashRes.summary);
      setStateIfChanged(setFunds, dashRes.funds);
      setStateIfChanged(setSettings, resolvedSettings);
      setStateIfChanged(setMembers, memRes.members);
      setStateIfChanged(setTransactions, txnRes.transactions);
      setStateIfChanged(setStaff, salRes.staff);
      setStateIfChanged(setBankAccounts, bankRes.bankAccounts);
      setCashBalance((prev) => (prev === bankRes.cashBalance ? prev : bankRes.cashBalance));
      setStateIfChanged(setReconciliation, bankRes.reconciliation || dashRes.summary.reconciliation || null);
      setStateIfChanged(setSubmissions, subRes.submissions);
      setStateIfChanged(setPositions, comRes.positions);
      setStateIfChanged(setClosings, closeRes.closings);
      setStateIfChanged(setReminders, remRes.reminders);
      setStateIfChanged(setNotifications, notRes.notifications);
      setStateIfChanged(setAuditLogs, audRes.logs);
      if (meetingsRes) {
        setStateIfChanged(setMeetings, Array.isArray(meetingsRes.meetings) ? meetingsRes.meetings : []);
        setStateIfChanged(
          setDismissedMeetingIds,
          Array.isArray(meetingsRes.dismissedMeetingIds) ? meetingsRes.dismissedMeetingIds : []
        );
      }
      if (resolvedCommittee) {
        setStateIfChanged(setCommittee, resolvedCommittee);
      }
      setInitialDataLoaded((prev) => (prev ? prev : true));
      apiRequest<{ pendingCount: number }>('/api/member-signups')
        .then((sr) => {
          const nextCount = Number(sr.pendingCount || 0);
          setPendingSignupsCount((prev) => (prev === nextCount ? prev : nextCount));
        })
        .catch(() => setPendingSignupsCount((prev) => (prev === 0 ? prev : 0)));
    } catch (err: any) {
      if (err?.status === 401) {
        // Attempt silent Firebase Auth session recovery before logging the user out
        const persistedFbUser = auth.currentUser;
        if (persistedFbUser && isFirebaseTenantAuthenticated(persistedFbUser) && !recoveringSessionRef.current) {
          recoveringSessionRef.current = true;
          try {
            const recovered = await recoverSessionFromFirebase(persistedFbUser);
            if (recovered) {
              setStateIfChanged(setUser, recovered.user);
              if (recovered.committee) setStateIfChanged(setCommittee, recovered.committee);
              recoveringSessionRef.current = false;
              await loadAllData();
              return;
            }
          } catch {
            // Recovery failed — fall through to clean sign-out
          } finally {
            recoveringSessionRef.current = false;
          }
        }
        setAuthToken(null);
        setUser(null);
        setCommittee(null);
        setInitialDataLoaded(false);
        setCloudHydrationState('idle');
        setCloudLoadError(null);
      }
    }
  }, [applyFirestoreSnapshotToUi, buildKnownCountsFromSnapshot, recoverSessionFromFirebase, setStateIfChanged]);

  const loadMeetings = useCallback(async () => {
    try {
      const res = await apiRequest<MeetingsFeedResponse>('/api/meetings');
      setMeetings(Array.isArray(res.meetings) ? res.meetings : []);
      setDismissedMeetingIds(Array.isArray(res.dismissedMeetingIds) ? res.dismissedMeetingIds : []);
    } catch {
      // Non-blocking: preserve existing UI state
    }
  }, []);

  const undismissedImportantMeetings = React.useMemo(
    () => meetings.filter((m) => m.isImportant !== false && !dismissedMeetingIds.includes(m.id)),
    [meetings, dismissedMeetingIds]
  );

  // Feature 1: Open Meeting & Notice Board FIRST on login (and auto-reopen whenever a NEW important meeting is posted)
  useEffect(() => {
    if (!user) {
      seenNoticeIdsRef.current.clear();
      setNoticeBoardOpen(false);
      return;
    }
    if (undismissedImportantMeetings.length === 0) return;

    const hasUnseenNotice = undismissedImportantMeetings.some(
      (m) => !seenNoticeIdsRef.current.has(`${user.id}:${m.id}`)
    );
    if (hasUnseenNotice) {
      undismissedImportantMeetings.forEach((m) => {
        seenNoticeIdsRef.current.add(`${user.id}:${m.id}`);
      });
      setNoticeBoardOpen(true);
    }
  }, [user, undismissedImportantMeetings]);

  const handleDismissSingleMeeting = useCallback(
    async (meetingId: string) => {
      const res = await apiRequest<{ ok: boolean; dismissedMeetingIds: string[] }>('/api/meetings/dismiss', {
        method: 'POST',
        body: { meetingIds: [meetingId] },
      });
      const nextDismissed = Array.isArray(res.dismissedMeetingIds)
        ? res.dismissedMeetingIds
        : Array.from(new Set([...dismissedMeetingIds, meetingId]));
      setDismissedMeetingIds(nextDismissed);
      const activeFbUser = firebaseUserRef.current || auth.currentUser;
      if (activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)) {
        void syncMeetingDismissalToFirestore(committeeRef.current, nextDismissed, activeFbUser).catch(() => {});
      }
      showToast(
        lang === 'en'
          ? 'Hidden from your Home Notice Board. Always available in Meetings & Decisions.'
          : lang === 'ur'
          ? 'آپ کے ہوم نوٹس بورڈ سے چھپا دیا گیا۔ مکمل تاریخ مینو میں محفوظ ہے۔'
          : 'आपके होम नोटिस बोर्ड से छिपा दिया गया। पूरा रिकॉर्ड "कमिटी बैठक एवं फैसले" में सुरक्षित है।',
        'success'
      );
    },
    [dismissedMeetingIds, lang, showToast]
  );

  const handleDismissAllFromHome = useCallback(async () => {
    const res = await apiRequest<{ ok: boolean; dismissedMeetingIds: string[] }>('/api/meetings/dismiss', {
      method: 'POST',
      body: { dismissAll: true },
    });
    const nextDismissed = Array.isArray(res.dismissedMeetingIds)
      ? res.dismissedMeetingIds
      : Array.from(new Set([...dismissedMeetingIds, ...meetings.map((m) => m.id)]));
    setDismissedMeetingIds(nextDismissed);
    setNoticeBoardOpen(false);
    const activeFbUser = firebaseUserRef.current || auth.currentUser;
    if (activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)) {
      void syncMeetingDismissalToFirestore(committeeRef.current, nextDismissed, activeFbUser).catch(() => {});
    }
    showToast(
      lang === 'en'
        ? 'Notices hidden from your Home screen. New meetings will appear automatically.'
        : lang === 'ur'
        ? 'نوٹس آپ کے ہوم اسکرین سے چھپا دیے گئے۔ نیا اجلاس خود بخود دکھے گا۔'
        : 'नोटिस केवल आपके होम स्क्रीन से छिपा दिए गए। नई महत्वपूर्ण बैठक पोस्ट होने पर दोबारा दिखेगी।',
      'success'
    );
  }, [dismissedMeetingIds, meetings, lang, showToast]);

  const handleRestoreNotice = useCallback(
    async (meetingId?: string) => {
      const res = await apiRequest<{ ok: boolean; dismissedMeetingIds: string[] }>('/api/meetings/restore-notice', {
        method: 'POST',
        body: meetingId ? { meetingIds: [meetingId] } : { restoreAll: true },
      });
      const nextDismissed = Array.isArray(res.dismissedMeetingIds) ? res.dismissedMeetingIds : [];
      setDismissedMeetingIds(nextDismissed);
      const activeFbUser = firebaseUserRef.current || auth.currentUser;
      if (activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)) {
        void syncMeetingDismissalToFirestore(committeeRef.current, nextDismissed, activeFbUser).catch(() => {});
      }
      showToast(
        lang === 'en'
          ? 'Restored to your Home Notice Board.'
          : lang === 'ur'
          ? 'ہوم نوٹس بورڈ پر دوبارہ فعال کر دیا گیا۔'
          : 'आपके होम नोटिस बोर्ड पर दोबारा दिखाया जाएगा।',
        'success'
      );
    },
    [lang, showToast]
  );

  // Connect persistent committee-scoped WebSocket calling client when authenticated
  useEffect(() => {
    const unsub = callingClient.subscribe(setCallingState);
    if (activeUserId) {
      callingClient.connect();
    } else {
      callingClient.disconnect();
    }
    return () => {
      unsub();
    };
  }, [activeUserId]);

  // Rule 2 & Rule 3: On app load, ALWAYS wait for Firebase Auth onAuthStateChanged (browserLocalPersistence) FIRST,
  // then if logged in, fetch and display all data directly from Firebase Firestore before hydrating the local mirror.
  useEffect(() => {
    let active = true;
    async function boot() {
      const [pubResult, initialFbUser] = await Promise.all([
        apiRequest<{
          isDemoDataActive: boolean;
          appMainName?: string;
          committeeName?: string;
          committeeAddress?: string;
          appLogoUrl?: string;
          ownerCredentialsClaimed?: boolean;
          registeredCommitteesCount?: number;
        }>('/api/public/info', { skipAuth: true }).catch(() => null),
        waitForInitialFirebaseAuth().catch(() => null),
      ]);

      if (!active) return;
      setFirebaseAuthReady(true);
      if (pubResult) setPublicBrand(pubResult);
      if (initialFbUser) setFirebaseUser(initialFbUser);

      let resolvedUser: AuthUser | null = null;
      let resolvedCommittee: CommitteeProfile | null = null;

      // 1. Verify existing bearer token
      const token = getAuthToken();
      if (token) {
        try {
          const res = await apiRequest<{ user: AuthUser; committee?: CommitteeProfile }>('/api/auth/me');
          if (res?.user) {
            resolvedUser = res.user;
            resolvedCommittee = res.committee || null;
          }
        } catch {
          setAuthToken(null);
        }
      }

      // 2. If server restarted or token expired, silently recover via persisted Firebase Auth user
      if (!resolvedUser && initialFbUser && isFirebaseTenantAuthenticated(initialFbUser)) {
        try {
          const recovered = await recoverSessionFromFirebase(initialFbUser);
          if (recovered) {
            resolvedUser = recovered.user;
            resolvedCommittee = recovered.committee || null;
          }
        } catch {
          setAuthToken(null);
        }
      }

      if (!active) return;

      // 3. Rule 1, 2 & 4 — Cloud-First Startup Fetch directly from Firebase Firestore BEFORE leaving Loading Screen
      if (resolvedUser && initialFbUser && isFirebaseTenantAuthenticated(initialFbUser)) {
        await hydrateCommitteeFromFirestore(initialFbUser, resolvedCommittee, {
          showBlockingLoader: true,
          committeeIdFallback: resolvedUser.committeeId,
        });
      } else if (resolvedUser) {
        hydrationCheckedRef.current = true;
        setCloudHydrationState('ready');
      } else {
        setCloudHydrationState('idle');
      }

      if (active && resolvedUser) {
        setUser(resolvedUser);
        if (resolvedCommittee) setCommittee(resolvedCommittee);
      }

      if (active) setAuthChecking(false);
    }
    boot();
    return () => {
      active = false;
    };
  }, [hydrateCommitteeFromFirestore, recoverSessionFromFirebase]);

  // Observe Firebase Auth state cleanly (never triggers blocking writes on every render)
  const syncedProfileUidRef = useRef<string | null>(null);
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUser((prev) => {
        if (
          prev?.uid === fbUser?.uid &&
          prev?.email === fbUser?.email &&
          prev?.emailVerified === fbUser?.emailVerified
        ) {
          return prev;
        }
        return fbUser;
      });
      setFirebaseAuthReady(true);
      if (fbUser && fbUser.emailVerified && syncedProfileUidRef.current !== fbUser.uid) {
        syncedProfileUidRef.current = fbUser.uid;
        void ensureFirebaseUserProfile(fbUser, undefined, { silent: true }).catch(() => {
          // Graceful background sync — never blocks dashboard when read permissions succeed
        });
      }
      if (!fbUser) {
        syncedProfileUidRef.current = null;
      }
    });
    return () => unsub();
  }, []);

  // Load data & connect real-time SSE + single authoritative multi-tenant Firestore live sync
  // Stabilized strictly on primitive keys (activeUserId, activeCommitteeId, activeStorageCommitteeId, activeFbUid)
  // so routine state updates (setCommittee, setMembers, etc.) NEVER tear down & re-subscribe listeners in a loop.
  useEffect(() => {
    if (!activeUserId || !firebaseAuthReady || isCloudHydrationBlocking) return;
    loadAllData();
    const unsubSse = subscribeToLiveUpdates((eventType) => {
      // Ignore our own /api/sync/hydrate-from-firestore SSE echo to prevent self-triggering refresh loops
      if (
        eventType === 'hydrate' &&
        (isHydratingBackendRef.current || Date.now() - lastHydrateFinishedAtRef.current < 3500)
      ) {
        return;
      }
      if (sseDebounceTimerRef.current) {
        window.clearTimeout(sseDebounceTimerRef.current);
      }
      sseDebounceTimerRef.current = window.setTimeout(() => {
        sseDebounceTimerRef.current = null;
        if (!isHydratingBackendRef.current) {
          void loadAllData();
        }
      }, 450);
    });

    const activeFbUser = firebaseUserRef.current || auth.currentUser;
    const unsubFirestore =
      activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)
        ? subscribeToFirestoreUpdates(
            () => {
              if (
                isHydratingBackendRef.current ||
                Date.now() - lastHydrateFinishedAtRef.current < 2500
              ) {
                return;
              }
              if (remoteHydrateTimerRef.current) {
                window.clearTimeout(remoteHydrateTimerRef.current);
              }
              remoteHydrateTimerRef.current = window.setTimeout(() => {
                remoteHydrateTimerRef.current = null;
                const curFb = firebaseUserRef.current || auth.currentUser;
                if (!curFb || !isFirebaseTenantAuthenticated(curFb) || isHydratingBackendRef.current) return;
                void hydrateCommitteeFromFirestore(curFb, committeeRef.current, {
                  showBlockingLoader: false,
                  committeeIdFallback: userRef.current?.committeeId || activeStorageCommitteeId,
                }).then((res) => {
                  if (res.ok && res.restored > 0) {
                    void loadAllData();
                  }
                });
              }, 1200);
            },
            committeeRef.current,
            activeFbUser,
            activeStorageCommitteeId || activeCommitteeId
          )
        : () => {};

    return () => {
      if (sseDebounceTimerRef.current) {
        window.clearTimeout(sseDebounceTimerRef.current);
        sseDebounceTimerRef.current = null;
      }
      if (remoteHydrateTimerRef.current) {
        window.clearTimeout(remoteHydrateTimerRef.current);
        remoteHydrateTimerRef.current = null;
      }
      unsubSse();
      unsubFirestore();
    };
  }, [
    activeUserId,
    activeCommitteeId,
    activeStorageCommitteeId,
    activeIsLegacyCommittee,
    activeFbUid,
    firebaseAuthReady,
    isCloudHydrationBlocking,
    hydrateCommitteeFromFirestore,
    loadAllData,
  ]);

  // Rule 2 & 4: Cloud-First Firestore Fetch after fresh login (waits for Firebase Auth ready before loading)
  useEffect(() => {
    if (!activeUserId || !firebaseAuthReady) return;
    const activeFbUser = firebaseUserRef.current || auth.currentUser;
    const resolvedCid = activeStorageCommitteeId || activeCommitteeId || 'CMT-SGN-0001';
    const hydrateKey = `${resolvedCid}:${activeFbUser?.uid || 'none'}`;

    if (hydratedCommitteeRef.current === hydrateKey && !isCloudHydrationBlocking) return;

    // Unlinked local account: mark hydration checked immediately
    if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
      hydratedCommitteeRef.current = hydrateKey;
      hydrationCheckedRef.current = true;
      setCloudHydrationState('ready');
      return;
    }

    let cancelled = false;
    hydratedCommitteeRef.current = hydrateKey;

    (async () => {
      const res = await hydrateCommitteeFromFirestore(activeFbUser, committeeRef.current, {
        showBlockingLoader: !initialDataLoadedRef.current,
        showRestoredToast: true,
        committeeIdFallback: resolvedCid,
      });
      if (!cancelled && res.ok) {
        await loadAllData();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeUserId,
    activeCommitteeId,
    activeStorageCommitteeId,
    activeFbUid,
    firebaseAuthReady,
    isCloudHydrationBlocking,
    hydrateCommitteeFromFirestore,
    loadAllData,
  ]);

  // Flush any durable IndexedDB pending cloud mutations to Firebase Firestore
  const flushPendingCloudOutbox = useCallback(
    async (
      activeFbUser: FirebaseUser | null,
      activeCommittee: CommitteeProfile | null,
      notifyOnSuccess = false
    ): Promise<{ flushed: number; remaining: number }> => {
      const cid = activeCommittee?.committeeId || userRef.current?.committeeId || 'CMT-SGN-0001';
      if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
        const remaining = await countPendingCloudMutations(cid).catch(() => 0);
        setPendingCloudOutboxCount(remaining);
        return { flushed: 0, remaining };
      }
      if (flushingOutboxRef.current) {
        const remaining = await countPendingCloudMutations(cid).catch(() => 0);
        return { flushed: 0, remaining };
      }
      flushingOutboxRef.current = true;
      setCloudOutboxSyncing(true);
      let flushed = 0;
      try {
        const pending = await listPendingCloudMutations(cid);
        if (pending.length === 0) {
          setPendingCloudOutboxCount(0);
          return { flushed: 0, remaining: 0 };
        }
        for (const item of pending) {
          try {
            await commitApiMutationToFirestore(activeCommittee, item, activeFbUser);
            await removePendingCloudMutation(item.id);
            flushed += 1;
          } catch (err: any) {
            await markPendingCloudMutationError(item.id, err?.message || 'Cloud sync failed');
          }
        }
        const remaining = await countPendingCloudMutations(cid).catch(() => 0);
        setPendingCloudOutboxCount(remaining);
        if (flushed > 0) {
          immediateSyncPendingRef.current = true;
          if (notifyOnSuccess && remaining === 0) {
            showToast(
              lang === 'en'
                ? `${flushed} pending record(s) confirmed saved in Permanent Cloud Database.`
                : lang === 'ur'
                ? `${flushed} زیر التوا ریکارڈ مستقل کلاؤڈ ڈیٹابیس میں محفوظ ہو گئے۔`
                : `${flushed} लंबित रिकॉर्ड स्थायी Cloud Database में सुरक्षित सेव हो गए।`,
              'success'
            );
          }
        }
        return { flushed, remaining };
      } finally {
        flushingOutboxRef.current = false;
        setCloudOutboxSyncing(false);
      }
    },
    [lang, showToast]
  );

  // Keep pending outbox badge count synced & auto-flush when Firebase connects or browser reconnects online
  useEffect(() => {
    if (!activeUserId) {
      setPendingCloudOutboxCount(0);
      return;
    }
    const cid = activeCommitteeId || 'CMT-SGN-0001';
    const activeFbUser = firebaseUserRef.current || auth.currentUser;
    if (isAdminRole(activeUserRole) && activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)) {
      void flushPendingCloudOutbox(activeFbUser, committeeRef.current, true);
    } else {
      void countPendingCloudMutations(cid)
        .then((n) => setPendingCloudOutboxCount((prev) => (prev === n ? prev : n)))
        .catch(() => {});
    }

    const handleOnline = () => {
      const curFb = firebaseUserRef.current || auth.currentUser;
      if (userRef.current && isAdminRole(userRef.current.role) && curFb && isFirebaseTenantAuthenticated(curFb)) {
        void flushPendingCloudOutbox(curFb, committeeRef.current, true);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [activeUserId, activeUserRole, activeCommitteeId, activeFbUid, flushPendingCloudOutbox]);

  // Mid-session Render server restart / redeploy auto-recovery (via X-Server-Boot-Id header)
  useEffect(() => {
    if (!activeUserId) return;
    const unsub = subscribeToServerRestart(() => {
      const activeFbUser = firebaseUserRef.current || auth.currentUser;
      if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) return;
      if (isHydratingBackendRef.current) return;

      (async () => {
        let targetCommittee = committeeRef.current;
        // Re-verify backend session first (Render restart wipes ephemeral SQLite sessions)
        const sessionOk = await apiRequest('/api/auth/me').then(
          () => true,
          () => false
        );
        if (!sessionOk) {
          try {
            const recovered = await recoverSessionFromFirebase(activeFbUser);
            if (recovered?.committee) {
              targetCommittee = recovered.committee;
              setStateIfChanged(setCommittee, recovered.committee);
            }
            if (recovered?.user) {
              setStateIfChanged(setUser, recovered.user);
            }
          } catch {
            // Keep existing UI state intact; do not wipe displayed data on transient restart
            return;
          }
        }
        const res = await hydrateCommitteeFromFirestore(activeFbUser, targetCommittee, {
          showBlockingLoader: false,
          committeeIdFallback: userRef.current?.committeeId,
        });
        if (res.ok) {
          await loadAllData();
        }
      })();
    });
    return () => unsub();
  }, [activeUserId, hydrateCommitteeFromFirestore, loadAllData, recoverSessionFromFirebase, setStateIfChanged]);

  // Rule 1 & Rule 9: Firestore-First Direct Pre-Flight Save + AWAITED Post-Commit Hook.
  // Writes Members, Admins, Contributions & Expenses directly to Firebase Cloud Firestore FIRST
  // so data is permanently saved even if the backend API is waking up or returns a 5xx/network error!
  useEffect(() => {
    if (!activeUserId) return;

    const unregisterPreFlight = registerPreFlightCloudSaveHook(async (evt) => {
      const currentUser = userRef.current;
      if (!currentUser || !isAdminRole(currentUser.role)) return null;
      let activeFbUser = firebaseUserRef.current || auth.currentUser;
      if (!activeFbUser) {
        const ensured = await ensureFirebaseAuthSession({
          mode: 'anonymous',
          emitErrorOnFailure: true,
        });
        activeFbUser = ensured.user || auth.currentUser;
        if (activeFbUser) {
          firebaseUserRef.current = activeFbUser;
          setFirebaseUser(activeFbUser);
        }
      }
      if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) return null;
      const activeCommittee = committeeRef.current;
      return preCommitMutationToFirestore(
        activeCommittee,
        evt,
        activeFbUser,
        {
          id: currentUser.id,
          fullName: currentUser.fullName,
        },
        { members: membersRef.current, funds: fundsRef.current }
      );
    });

    // Immediate UI update whenever a direct Firestore save bypassed a backend 404/5xx cache reset
    const unsubDirectFallback = subscribeToApiMutations((evt) => {
      if (!evt.response?.savedDirectlyToFirestore) return;
      setFirestoreWriteError(null);
      const deletedId = evt.response.deletedMemberId ? String(evt.response.deletedMemberId) : '';
      if (deletedId) {
        setMembers((prev) => prev.filter((m) => m.id !== deletedId));
      }
      const deletedFundId = evt.response.deletedFundId ? String(evt.response.deletedFundId) : '';
      if (deletedFundId) {
        setFunds((prev) => prev.filter((f) => f.id !== deletedFundId));
      }
      if (evt.response.fund && typeof evt.response.fund === 'object' && evt.response.fund.id) {
        const nextFund = evt.response.fund as FundSummary;
        setFunds((prev) => {
          const idx = prev.findIndex((f) => f.id === nextFund.id);
          if (idx === -1) return [...prev, nextFund];
          const copy = [...prev];
          copy[idx] = { ...copy[idx], ...nextFund };
          return copy;
        });
      }
      if (evt.response.member && typeof evt.response.member === 'object' && evt.response.member.id) {
        const nextMember = evt.response.member as MemberSummary;
        setMembers((prev) => {
          const idx = prev.findIndex((m) => m.id === nextMember.id);
          if (idx === -1) return [nextMember, ...prev];
          const copy = [...prev];
          copy[idx] = { ...copy[idx], ...nextMember };
          return copy;
        });
      }
      if (evt.response.transaction && typeof evt.response.transaction === 'object' && evt.response.transaction.id) {
        const nextTxn = evt.response.transaction as TransactionRecord;
        setTransactions((prev) => {
          if (prev.some((t) => t.id === nextTxn.id)) return prev;
          return [nextTxn, ...prev];
        });
        const amt = Number(nextTxn.amount || 0);
        if (amt > 0 && nextTxn.type === 'income') {
          const curMonth = new Date().toISOString().slice(0, 7);
          const isCash = nextTxn.paymentMethod === 'Cash';
          setSummary((prev) =>
            prev
              ? {
                  ...prev,
                  totalBalance: Number(prev.totalBalance || 0) + amt,
                  totalCashBalance: isCash ? Number(prev.totalCashBalance || 0) + amt : Number(prev.totalCashBalance || 0),
                  totalBankBalance: !isCash ? Number(prev.totalBankBalance || 0) + amt : Number(prev.totalBankBalance || 0),
                  monthlyIncome:
                    nextTxn.monthKey === curMonth
                      ? Number(prev.monthlyIncome || 0) + amt
                      : Number(prev.monthlyIncome || 0),
                  monthlyContributionsReceived:
                    nextTxn.monthKey === curMonth
                      ? Number(prev.monthlyContributionsReceived || 0) + amt
                      : Number(prev.monthlyContributionsReceived || 0),
                  totalContributionsReceived: Number(prev.totalContributionsReceived || 0) + amt,
                }
              : prev
          );
        }
      }
    });

    const unregister = registerCloudCommitHook(async (evt) => {
      const cleanPath = evt.path.split('?')[0];
      if (!isCloudDataMutationPath(evt.method, cleanPath)) {
        return;
      }

      const currentUser = userRef.current;
      if (!currentUser) return;
      const adminUser = isAdminRole(currentUser.role);
      // Members only trigger cloud sync on their own payment submission, self-profile update, or own Login ID change; all ledger mutations are Admin/Owner
      if (
        !adminUser &&
        cleanPath !== '/api/submissions' &&
        cleanPath !== '/api/profiles/me' &&
        cleanPath !== '/api/auth/change-login-id'
      ) {
        return;
      }

      let activeFbUser = firebaseUserRef.current || auth.currentUser;
      const activeCommittee = committeeRef.current;
      const activeCid = activeCommittee?.committeeId || currentUser.committeeId || 'CMT-SGN-0001';

      // Guarantee an active Firebase Auth session (Email/Password or Anonymous fallback) BEFORE writing to Firestore
      let authFailureMessage = '';
      if (!activeFbUser) {
        const ensured = await ensureFirebaseAuthSession({
          mode: 'anonymous',
          emitErrorOnFailure: true,
        });
        activeFbUser = ensured.user || auth.currentUser;
        if (activeFbUser) {
          firebaseUserRef.current = activeFbUser;
          setFirebaseUser(activeFbUser);
        } else {
          authFailureMessage =
            ensured.errorMessage ||
            '[unauthenticated] Firebase Authentication session is not active (request.auth == null).';
        }
      }

      // Case A: Connected Firebase Cloud account -> AWAIT direct Firestore write before resolving
      if (activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)) {
        try {
          await commitApiMutationToFirestore(
            activeCommittee,
            { method: evt.method, path: cleanPath, body: evt.body, response: evt.response },
            activeFbUser
          );
          if (evt.method === 'DELETE' && /^\/api\/members\/[^/]+$/.test(cleanPath) && firestoreKnownCountsRef.current) {
            firestoreKnownCountsRef.current = {
              ...firestoreKnownCountsRef.current,
              members: Math.max(0, firestoreKnownCountsRef.current.members - 1),
            };
          }
          if (evt.method === 'DELETE' && /^\/api\/funds\/[^/]+$/.test(cleanPath) && firestoreKnownCountsRef.current) {
            firestoreKnownCountsRef.current = {
              ...firestoreKnownCountsRef.current,
              funds: Math.max(0, firestoreKnownCountsRef.current.funds - 1),
            };
          }
          if (evt.method === 'POST' && cleanPath === '/api/funds' && firestoreKnownCountsRef.current) {
            firestoreKnownCountsRef.current = {
              ...firestoreKnownCountsRef.current,
              funds: firestoreKnownCountsRef.current.funds + 1,
            };
          }
          // Clear stale red error banner once a Firestore write succeeds cleanly
          setFirestoreWriteError(null);
          immediateSyncPendingRef.current = true;
          return;
        } catch (err: any) {
          const readableErr = formatReadableFirestoreError(err, cleanPath);
          const isOfflineErr =
            (typeof navigator !== 'undefined' && navigator.onLine === false) ||
            /unavailable|network|offline|failed to get document|client is offline/i.test(readableErr);

          if (isOfflineErr && adminUser) {
            await enqueuePendingCloudMutation(
              activeCid,
              { method: evt.method, path: cleanPath, body: evt.body, response: evt.response },
              readableErr
            );
            const n = await countPendingCloudMutations(activeCid).catch(() => 1);
            setPendingCloudOutboxCount(n);
            showToast(
              lang === 'en'
                ? `Saved offline (${readableErr}) — will auto-sync to Firestore when internet returns.`
                : `ऑफ़लाइन सेव (${readableErr}) — इंटरनेट आते ही Firestore में सिंक हो जाएगा।`,
              'error'
            );
            return;
          }

          emitFirestoreWriteError(err, evt.method, cleanPath);
          // Honest Error Handling: throw with exact Firebase error code so UI NEVER shows fake success!
          throw new Error(`Firebase Firestore save failed: ${readableErr}`);
        }
      }

      // Case B: Firebase Auth could not sign in (e.g. Anonymous & Email/Password Auth disabled in Firebase Console).
      // Enqueue to local recovery outbox AND immediately show a red error alert + throw so it NEVER fails silently!
      if (adminUser) {
        await enqueuePendingCloudMutation(
          activeCid,
          { method: evt.method, path: cleanPath, body: evt.body, response: evt.response },
          authFailureMessage || 'Firebase Authentication session unavailable'
        );
        const n = await countPendingCloudMutations(activeCid).catch(() => 1);
        setPendingCloudOutboxCount(n);
        const unauthErr = new Error(
          authFailureMessage ||
            '[unauthenticated] Cannot save to Firebase Firestore because Firebase Authentication is not signed in. Click "Connect Cloud Backup" (Google Sign-In) or enable Email/Password & Anonymous Auth in Firebase Console.'
        );
        emitFirestoreWriteError(unauthErr, evt.method, cleanPath);
        throw unauthErr;
      }
    });

    return () => {
      unregisterPreFlight();
      unsubDirectFallback();
      unregister();
    };
  }, [activeUserId, lang, showToast]);

  // Rule 1 & Rule 2: Immediate post-mutation Firestore flush (300ms) + safe background sync (strictly guarded against empty overwrites)
  useEffect(() => {
    if (
      !activeUserId ||
      !isAdminRole(activeUserRole) ||
      !firebaseAuthReady ||
      cloudHydrationState !== 'ready' ||
      !initialDataLoaded ||
      !hydrationCheckedRef.current ||
      isHydratingBackendRef.current
    ) {
      return;
    }
    const activeFbUser = firebaseUserRef.current || auth.currentUser;
    if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) return;

    // Rule 2 & 3 — Block Empty Overwrites before even scheduling a sync
    const known = firestoreKnownCountsRef.current;
    const localNonZeroFunds = funds.filter(
      (f) => Number(f.openingBalance || 0) !== 0 || Number(f.currentBalance || 0) !== 0
    ).length;
    if (funds.length === 0) return;
    if (members.length === 0 && (known?.members || 0) > 0) return;
    if (transactions.length === 0 && (known?.transactions || 0) > 0) return;
    if (staff.length === 0 && (known?.staff || 0) > 0) return;
    if (positions.length === 0 && (known?.positions || 0) > 0) return;
    if (localNonZeroFunds === 0 && (known?.nonZeroFunds || 0) > 0) return;

    const hasMeaningfulLocalData =
      members.length > 0 ||
      transactions.length > 0 ||
      staff.length > 0 ||
      positions.length > 0 ||
      localNonZeroFunds > 0;

    if (!hasMeaningfulLocalData) return;

    const resolvedCid = activeCommitteeId || 'CMT-SGN-0001';
    const fundsTotal = funds.reduce((s, f) => s + Number(f.currentBalance || 0), 0);
    const txTotal = transactions.reduce((s, tx) => s + Number(tx.amount || 0), 0);
    const digest = `${resolvedCid}|${funds.length}|${members.length}|${transactions.length}|${fundsTotal.toFixed(2)}|${txTotal.toFixed(2)}|${staff.length}|${bankAccounts.length}|${positions.length}|${closings.length}|${settings?.committeeName || ''}|${settings?.defaultMonthlyContribution || 0}`;

    if (digest === lastSyncedDigestRef.current && !immediateSyncPendingRef.current) return;

    if (autoSyncTimerRef.current) {
      window.clearTimeout(autoSyncTimerRef.current);
    }

    const delayMs = immediateSyncPendingRef.current ? 300 : 1800;
    autoSyncTimerRef.current = window.setTimeout(() => {
      immediateSyncPendingRef.current = false;
      syncTenantCommitteeLedgerToFirestore(
        committeeRef.current,
        {
          settings,
          funds,
          members,
          transactions,
          staff,
          bankAccounts,
          submissions,
          positions,
          closings,
          notifications,
          auditLogs,
        },
        activeFbUser,
        firestoreKnownCountsRef.current
      )
        .then((res) => {
          if (!res.blockedEmptyOverwrite) {
            lastSyncedDigestRef.current = digest;
            firestoreKnownCountsRef.current = {
              funds: funds.length,
              members: members.length,
              transactions: transactions.length,
              staff: staff.length,
              positions: positions.length,
              meetings: meetings.length,
              marriageFund: firestoreKnownCountsRef.current?.marriageFund || 0,
              nonZeroFunds: localNonZeroFunds,
            };
          }
        })
        .catch(() => {
          // Offline writes remain queued in Firestore persistentLocalCache and sync automatically on reconnect
        });
    }, delayMs);

    return () => {
      if (autoSyncTimerRef.current) {
        window.clearTimeout(autoSyncTimerRef.current);
      }
    };
  }, [
    activeUserId,
    activeUserRole,
    activeCommitteeId,
    activeFbUid,
    firebaseAuthReady,
    cloudHydrationState,
    initialDataLoaded,
    settings,
    funds,
    members,
    transactions,
    staff,
    bankAccounts,
    submissions,
    positions,
    closings,
    meetings.length,
    notifications,
    auditLogs,
  ]);

  const handleConnectFirebase = useCallback(async () => {
    const fbUser = await signInWithGoogle();
    await ensureFirebaseUserProfile(fbUser, user?.username, { silent: true }).catch(() => {});
    setFirebaseUser(fbUser);
    // Immediately flush any locally queued IndexedDB mutations to Firebase Cloud!
    if (userRef.current && isAdminRole(userRef.current.role)) {
      void flushPendingCloudOutbox(fbUser, committeeRef.current, true);
    }
    return fbUser;
  }, [user?.username, flushPendingCloudOutbox]);

  const handleSyncToFirestore = useCallback(async () => {
    const activeFbUser = firebaseUser || auth.currentUser;
    if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
      throw new Error('Connect a verified Google or Firebase account first to sync with Cloud Firestore.');
    }
    const res = await syncTenantCommitteeLedgerToFirestore(
      committee,
      {
        settings,
        funds,
        members,
        transactions,
        staff,
        bankAccounts,
        submissions,
        positions,
        closings,
        notifications,
        auditLogs,
      },
      activeFbUser,
      firestoreKnownCountsRef.current
    );
    if (res.blockedEmptyOverwrite) {
      throw new Error(
        'Sync blocked for your safety: local state appears empty while Firebase Cloud holds existing committee records.'
      );
    }
    firestoreKnownCountsRef.current = {
      funds: funds.length,
      members: members.length,
      transactions: transactions.length,
      staff: staff.length,
      positions: positions.length,
      meetings: meetings.length,
      marriageFund: firestoreKnownCountsRef.current?.marriageFund || 0,
      nonZeroFunds: funds.filter(
        (f) => Number(f.openingBalance || 0) !== 0 || Number(f.currentBalance || 0) !== 0
      ).length,
    };
    return res;
  }, [
    committee,
    firebaseUser,
    settings,
    funds,
    members,
    transactions,
    staff,
    bankAccounts,
    submissions,
    positions,
    closings,
    meetings.length,
    notifications,
    auditLogs,
  ]);

  async function handleLogout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    try {
      await signOutFirebase();
    } catch {
      // ignore
    }
    if (autoSyncTimerRef.current) {
      window.clearTimeout(autoSyncTimerRef.current);
      autoSyncTimerRef.current = null;
    }
    if (sseDebounceTimerRef.current) {
      window.clearTimeout(sseDebounceTimerRef.current);
      sseDebounceTimerRef.current = null;
    }
    if (remoteHydrateTimerRef.current) {
      window.clearTimeout(remoteHydrateTimerRef.current);
      remoteHydrateTimerRef.current = null;
    }
    hydratedCommitteeRef.current = null;
    hydrationCheckedRef.current = false;
    firestoreKnownCountsRef.current = null;
    lastFirestoreSnapshotRef.current = null;
    immediateSyncPendingRef.current = false;
    lastSyncedDigestRef.current = '';
    lastBackendHydrateAtRef.current = 0;
    lastHydrateFinishedAtRef.current = 0;
    loadAllSeqRef.current += 1;
    setInitialDataLoaded(false);
    setCloudHydrationState('idle');
    setCloudLoadError(null);
    setPendingCloudOutboxCount(0);
    callingClient.disconnect();
    setAuthToken(null);
    setUser(null);
    setCommittee(null);
    setSummary(null);
    setFunds([]);
    setMembers([]);
    setTransactions([]);
    setStaff([]);
    setBankAccounts([]);
    setCashBalance(0);
    setReconciliation(null);
    setSubmissions([]);
    setPositions([]);
    setClosings([]);
    setReminders([]);
    setNotifications([]);
    setAuditLogs([]);
    setSettings(null);
    setPendingSignupsCount(0);
    setMeetings([]);
    setDismissedMeetingIds([]);
    setNoticeBoardOpen(false);
    seenNoticeIdsRef.current.clear();
    navHistoryRef.current = [];
    setHasExplicitDirtyForm(false);
    setUnsavedConfirmOpen(false);
    setExitModalOpen(false);
    setActiveTab('dashboard');
    setMobileMoreOpen(false);
    setUnauthScreen('login');
    setLoginInitialMode('login');
  }

  const navigateToTab = useCallback(
    (tab: NavKey, ctx?: string, recordHistory = true) => {
      if (tab === 'owner_panel' && !isOwnerRole(userRef.current?.role)) {
        setActiveTab('dashboard');
        return;
      }
      if (tab === 'admin_panel' && !isAdminRole(userRef.current?.role)) {
        setActiveTab('dashboard');
        return;
      }
      if (recordHistory && tab !== activeTab) {
        const nextStack = [...navHistoryRef.current, { tab: activeTab, subContext }];
        navHistoryRef.current = nextStack.slice(-30);
      }
      setHasExplicitDirtyForm(false);
      setActiveTab(tab);
      setSubContext(ctx);
      setMobileMoreOpen(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [activeTab, subContext]
  );

  function handleNavigate(tab: string, ctx?: string) {
    navigateToTab(tab as NavKey, ctx, true);
  }

  // Feature 2: Global unsaved form detector + Mobile/Android/PWA Back Button Controller
  const { isAnyFormDirty, clearFormDirty } = useGlobalFormDirtyTracker(
    `${user?.id || 'guest'}:${activeTab}:${unauthScreen}`
  );

  const handleBackButtonPress = useCallback(() => {
    // 1. If Unsaved Form dialog is already open, keep it open until user explicitly chooses
    if (unsavedConfirmOpen) return;

    // 2. Rule 4: If Exit Confirmation dialog is already open, a 2nd Back press MUST NOT close the app!
    if (exitModalOpen) return;

    // 3. Close open overlays/drawers first
    if (mobileMoreOpen) {
      setMobileMoreOpen(false);
      return;
    }
    if (noticeBoardOpen) {
      setNoticeBoardOpen(false);
      return;
    }

    // 4. Compute safe destination (Back Button NEVER triggers logout)
    let proceedAction: () => void;
    if (!user) {
      if (unauthScreen === 'preview') {
        proceedAction = () => {
          setUnauthScreen('login');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        };
      } else {
        proceedAction = () => {
          setExitBrowserHint(false);
          setExitModalOpen(true);
        };
      }
    } else {
      const homeTab: NavKey = isOwnerRole(user.role) ? 'owner_panel' : 'dashboard';
      if (activeTab !== homeTab) {
        proceedAction = () => {
          const stack = [...navHistoryRef.current];
          let target: { tab: NavKey; subContext?: string } | undefined;
          while (stack.length > 0) {
            const popped = stack.pop();
            if (popped && popped.tab !== activeTab) {
              target = popped;
              break;
            }
          }
          navHistoryRef.current = stack;
          navigateToTab(target ? target.tab : homeTab, target?.subContext, false);
        };
      } else {
        // Rule 3: On Main Home Page, 1st Back press opens Exit Confirmation Modal (never exits immediately)
        proceedAction = () => {
          setExitBrowserHint(false);
          setExitModalOpen(true);
        };
      }
    }

    // 5. Rule 2: If user has unsaved input in any form, ask before discarding data
    if (hasExplicitDirtyForm || isAnyFormDirty()) {
      pendingBackActionRef.current = proceedAction;
      setUnsavedConfirmOpen(true);
      return;
    }

    proceedAction();
  }, [
    unsavedConfirmOpen,
    exitModalOpen,
    mobileMoreOpen,
    noticeBoardOpen,
    user,
    unauthScreen,
    activeTab,
    hasExplicitDirtyForm,
    isAnyFormDirty,
    navigateToTab,
  ]);

  const { releaseGuard, rearmGuard } = useMobileBackButton({
    onBackPress: handleBackButtonPress,
    enabled: !authChecking,
  });

  const handleConfirmAppExit = useCallback(() => {
    const exitedNatively = performConfirmedAppExit(releaseGuard);
    if (!exitedNatively) {
      // If running inside a desktop/mobile browser tab that blocks programmatic close,
      // re-arm the guard softly and display a helpful guidance note while keeping the session intact.
      setExitBrowserHint(true);
      window.setTimeout(() => {
        rearmGuard();
      }, 600);
    }
  }, [releaseGuard, rearmGuard]);

  const handleConfirmDiscardForm = useCallback(() => {
    clearFormDirty();
    setHasExplicitDirtyForm(false);
    setUnsavedConfirmOpen(false);
    const action = pendingBackActionRef.current;
    pendingBackActionRef.current = null;
    if (action) action();
  }, [clearFormDirty]);

  const backButtonModals = (
    <>
      {/* Unsaved Form Data Protection Modal (Feature 2 — Rule 2) */}
      {unsavedConfirmOpen && (
        <div
          className="no-print fixed inset-0 z-[80] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-form-modal-title"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#13201A] border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3
                  id="unsaved-form-modal-title"
                  className="text-base font-extrabold text-slate-900 dark:text-slate-100"
                >
                  {lang === 'en'
                    ? 'Discard unsaved form data?'
                    : lang === 'ur'
                    ? 'کیا غیر محفوظ فارم ڈیٹا چھوڑ دیں؟'
                    : 'भरा हुआ डेटा सुरक्षित नहीं है!'}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  {lang === 'en'
                    ? 'You have entered data in this form. Going back now will lose your unsaved entries.'
                    : lang === 'ur'
                    ? 'آپ نے اس فارم میں معلومات درج کی ہیں۔ واپس جانے پر غیر محفوظ ڈیٹا ختم ہو جائے گا۔'
                    : 'आपने इस फॉर्म में जानकारी भरी है। अभी वापस जाने पर बिना सहेजा गया डेटा हट जाएगा। क्या आप वाकई वापस जाना चाहते हैं?'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  pendingBackActionRef.current = null;
                  setUnsavedConfirmOpen(false);
                }}
                className="min-h-[42px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#083B25] text-white text-xs font-bold transition-colors"
              >
                {lang === 'en' ? 'Stay on Form' : lang === 'ur' ? 'فارم پر رہیں' : 'नहीं, यहीं रहें'}
              </button>
              <button
                type="button"
                onClick={handleConfirmDiscardForm}
                className="min-h-[42px] px-4 rounded-xl border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-bold transition-colors"
              >
                {lang === 'en' ? 'Discard & Go Back' : lang === 'ur' ? 'چھوڑیں اور واپس جائیں' : 'हां, वापस जाएं'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Home Page Exit Confirmation Modal (Feature 2 — Rules 3, 4, 5, 7) */}
      {exitModalOpen && (
        <div
          className="no-print fixed inset-0 z-[80] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="exit-app-modal-title"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#13201A] border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <img
                src={COMMITTEE_LOGO_URL}
                alt="AMANAT"
                referrerPolicy="no-referrer"
                className="w-11 h-11 rounded-xl object-contain shrink-0"
              />
              <div className="min-w-0">
                <h3
                  id="exit-app-modal-title"
                  className="text-base font-extrabold text-slate-900 dark:text-slate-100 leading-snug"
                >
                  क्या आप ऐप से बाहर निकलना चाहते हैं?
                </h3>
                {lang === 'en' && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Do you want to exit the app?
                  </p>
                )}
                {lang === 'ur' && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5" dir="rtl">
                    کیا آپ ایپ سے باہر نکلنا چاہتے ہیں؟
                  </p>
                )}
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                  आपका लॉगिन सेशन और कमिटी डेटा पूरी तरह सुरक्षित रहेगा (लॉगआउट नहीं होगा)।
                </p>
              </div>
            </div>

            {exitBrowserHint && (
              <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[11px] text-emerald-900 dark:text-emerald-200">
                मोबाइल ब्राउज़र में आप अब सुरक्षित रूप से यह टैब बंद कर सकते हैं या Home बटन दबा सकते हैं। आपका लॉगिन सुरक्षित है।
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setExitModalOpen(false);
                  setExitBrowserHint(false);
                  rearmGuard();
                }}
                className="min-h-[44px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#083B25] text-white text-xs font-bold transition-colors"
              >
                नहीं, ऐप में रहें
              </button>
              <button
                type="button"
                onClick={handleConfirmAppExit}
                className="min-h-[44px] px-4 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-xs font-bold transition-colors"
              >
                हां, ऐप बंद करें
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );

  // Keep browser tab title synced with protected Main App Name (zero real committee name in Public Preview)
  useEffect(() => {
    if (!user && unauthScreen === 'preview') {
      document.title = `${APP_MAIN_NAME} · Public Preview (DEMO)`;
      return;
    }
    const mainName = settings?.appMainName || publicBrand.appMainName || APP_MAIN_NAME;
    const committee = settings?.committeeName || publicBrand.committeeName || COMMITTEE_TITLE;
    document.title = `${mainName} · ${committee}`;
  }, [user, unauthScreen, settings?.appMainName, settings?.committeeName, publicBrand.appMainName, publicBrand.committeeName]);

  if (authChecking || (Boolean(user) && cloudHydrationState === 'loading' && !initialDataLoaded)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F8F7] dark:bg-[#0B120F] px-6">
        <div className="text-center space-y-3.5 max-w-xs">
          <img
            src={COMMITTEE_LOGO_URL}
            alt={`${APP_MAIN_NAME} (امانت)`}
            referrerPolicy="no-referrer"
            className="w-20 h-20 mx-auto rounded-2xl object-contain drop-shadow-md"
          />
          <p className="text-sm font-bold text-slate-800 dark:text-slate-200">
            Loading {publicBrand.appMainName || APP_MAIN_NAME} <span dir="rtl">(امانت)</span>...
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {authChecking
              ? lang === 'en'
                ? 'Verifying secure session & loading Firebase Cloud data...'
                : lang === 'ur'
                ? 'محفوظ سیشن اور فائر بیس کلاؤڈ ڈیٹا لوڈ ہو رہا ہے...'
                : 'सुरक्षित सेशन और Firebase Cloud डेटा लोड हो रहा है...'
              : lang === 'en'
              ? 'Loading your committee records from Firebase Cloud...'
              : lang === 'ur'
              ? 'فائر بیس کلاؤڈ سے آپ کی کمٹی کا ریکارڈ لوڈ ہو رہا ہے...'
              : 'Firebase Cloud से आपकी कमिटी का पूरा रिकॉर्ड लोड हो रहा है...'}
          </p>
          <div className="w-36 h-1.5 mx-auto rounded-full bg-emerald-100 dark:bg-emerald-950 overflow-hidden">
            <div className="h-full w-1/2 rounded-full bg-[#0B4F32] dark:bg-emerald-400 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    if (unauthScreen === 'preview') {
      return (
        <>
          <PublicPreviewView
            lang={lang}
            setLang={setLang}
            dark={dark}
            setDark={setDark}
            onOpenLogin={() => {
              setLoginInitialMode('login');
              setUnauthScreen('login');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            onOpenRegister={() => {
              setLoginInitialMode('register');
              setUnauthScreen('login');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
          {backButtonModals}
        </>
      );
    }

    return (
      <>
        {firestoreWriteError && (
          <div className="no-print fixed top-3 left-1/2 -translate-x-1/2 z-[100] w-[94%] max-w-2xl rounded-xl bg-rose-700 text-white shadow-2xl border border-rose-400 px-4 py-3 text-xs flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-100" />
              <div className="min-w-0">
                <p className="font-bold uppercase tracking-wide text-[11px] text-rose-100">
                  Firebase Firestore Error ({firestoreWriteError.code})
                </p>
                <p className="mt-0.5 leading-snug break-words font-medium">{firestoreWriteError.message}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFirestoreWriteError(null)}
              className="p-1 rounded-lg hover:bg-rose-800 shrink-0"
              aria-label="Dismiss Firebase error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        <LoginScreen
          lang={lang}
          setLang={setLang}
          dark={dark}
          setDark={setDark}
          isDemoDataActive={publicBrand.isDemoDataActive}
          appMainName={publicBrand.appMainName}
          committeeName={publicBrand.committeeName}
          committeeAddress={publicBrand.committeeAddress}
          appLogoUrl={publicBrand.appLogoUrl}
          ownerCredentialsClaimed={publicBrand.ownerCredentialsClaimed}
          registeredCommitteesCount={publicBrand.registeredCommitteesCount}
          initialAuthMode={loginInitialMode}
          onExplorePreview={() => {
            setUnauthScreen('preview');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          onLoginSuccess={(u, c) => {
            // Strict committee isolation on login: clear any previous committee state before loading
            hydratedCommitteeRef.current = null;
            hydrationCheckedRef.current = false;
            firestoreKnownCountsRef.current = null;
            lastFirestoreSnapshotRef.current = null;
            lastSyncedDigestRef.current = '';
            lastBackendHydrateAtRef.current = 0;
            lastHydrateFinishedAtRef.current = 0;
            loadAllSeqRef.current += 1;
            seenNoticeIdsRef.current.clear();
            navHistoryRef.current = [];
            userRef.current = u;
            committeeRef.current = c || null;
            setInitialDataLoaded(false);
            setCloudLoadError(null);
            setSummary(null);
            setFunds([]);
            setMembers([]);
            setTransactions([]);
            setStaff([]);
            setBankAccounts([]);
            setPositions([]);
            setClosings([]);
            setSubmissions([]);
            setReminders([]);
            setNotifications([]);
            setAuditLogs([]);
            setMeetings([]);
            setDismissedMeetingIds([]);

            const activeFbUser = firebaseUserRef.current || auth.currentUser;
            if (activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)) {
              setCloudHydrationState('loading');
              if (c) saveLastCommitteeMetaForUid(activeFbUser.uid, c);
            } else {
              setCloudHydrationState('ready');
            }

            setUser(u);
            setCommittee(c || null);
            setUnauthScreen('login');
            setLoginInitialMode('login');
            setActiveTab(isOwnerRole(u.role) ? 'owner_panel' : 'dashboard');
          }}
        />
        {backButtonModals}
      </>
    );
  }

  const isOwner = isOwnerRole(user.role);
  const isAdmin = isAdminRole(user.role);
  const effectiveAppMainName = settings?.appMainName || publicBrand.appMainName || APP_MAIN_NAME;
  const effectiveLogoUrl = committee?.logoUrl || settings?.appLogoUrl || COMMITTEE_LOGO_URL;
  const effectiveCommitteeTitle = committee?.committeeName || settings?.committeeName || COMMITTEE_TITLE;

  const userRoleBadge = isOwner
    ? t(lang, 'ownerBadge')
    : user.role === 'admin_main'
    ? t(lang, 'adminMainBadge')
    : user.role === 'admin_secondary'
    ? t(lang, 'adminSecBadge')
    : user.role === 'committee_admin'
    ? t(lang, 'committeeAdminBadge')
    : t(lang, 'readOnlyBadge');

  const navItems: Array<{ key: NavKey; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }> = [
    ...(isOwner
      ? [
          {
            key: 'owner_panel' as NavKey,
            label: t(lang, 'navOwnerPanel'),
            icon: Crown,
          },
        ]
      : []),
    { key: 'dashboard', label: t(lang, 'navDashboard'), icon: LayoutDashboard },
    { key: 'profile', label: t(lang, 'navMyProfile'), icon: UserCircle2 },
    ...(isAdmin
      ? [
          {
            key: 'admin_panel' as NavKey,
            label: t(lang, 'navAdminPanel'),
            icon: Shield,
            badge:
              (summary?.pendingApprovalsCount || 0) + (summary?.pendingVerificationsCount || 0) > 0
                ? (summary?.pendingApprovalsCount || 0) + (summary?.pendingVerificationsCount || 0)
                : undefined,
          },
        ]
      : []),
    {
      key: 'members',
      label: t(lang, 'navMembers'),
      icon: Users,
      badge: isAdmin && pendingSignupsCount > 0 ? pendingSignupsCount : undefined,
    },
    { key: 'accounts', label: t(lang, 'navAccounts'), icon: Wallet },
    { key: 'marriage_fund', label: t(lang, 'navMarriageFund'), icon: HeartHandshake },
    { key: 'calling', label: t(lang, 'navCalling'), icon: PhoneCall },
    { key: 'salaries', label: t(lang, 'navSalaries'), icon: Banknote },
    {
      key: 'bank',
      label: t(lang, 'navBankQr'),
      icon: QrCode,
      badge: isAdmin && summary?.pendingVerificationsCount ? summary.pendingVerificationsCount : undefined,
    },
    {
      key: 'approvals',
      label: t(lang, 'navApprovals'),
      icon: ShieldCheck,
      badge: summary?.pendingApprovalsCount ? summary.pendingApprovalsCount : undefined,
    },
    { key: 'committee', label: t(lang, 'navCommittee'), icon: Crown },
    {
      key: 'meetings',
      label: t(lang, 'navMeetings'),
      icon: Megaphone,
      badge: undismissedImportantMeetings.length > 0 ? undismissedImportantMeetings.length : undefined,
    },
    { key: 'reminders', label: t(lang, 'navReminders'), icon: Bell },
    { key: 'google_chat', label: t(lang, 'navGoogleChat'), icon: MessageSquare },
    { key: 'reports', label: t(lang, 'navReports'), icon: FileBarChart2 },
    { key: 'settings', label: t(lang, 'navSettings'), icon: Settings },
  ];

  const activeNavMeta = navItems.find((n) => n.key === activeTab) || navItems[0];

  return (
    <div className="min-h-screen bg-[#F6F8F7] dark:bg-[#0B120F] text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar (264px) */}
      <aside className="no-print hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white dark:bg-[#111B16] border-r border-slate-200 dark:border-slate-800 z-30">
        {/* Brand Header */}
        <div className="px-4 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
          <img
            src={effectiveLogoUrl}
            alt={`${effectiveAppMainName} (امانت)`}
            referrerPolicy="no-referrer"
            className="w-11 h-11 rounded-xl object-contain shrink-0 drop-shadow-xs"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-extrabold tracking-wide text-[#0B4F32] dark:text-emerald-400 truncate">
                {effectiveAppMainName}
              </span>
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200 shrink-0" dir="rtl">
                امانت
              </span>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate" title={effectiveCommitteeTitle}>
              {effectiveCommitteeTitle}
            </div>
            {(committee?.committeeId || user.committeeId) && (
              <div className="text-[10px] font-data font-bold text-amber-700 dark:text-amber-300 truncate">
                {committee?.committeeId || user.committeeId}
              </div>
            )}
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleNavigate(item.key)}
                className={`w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-medium flex items-center justify-between gap-2 transition-colors ${
                  active
                    ? 'bg-[#0B4F32] text-white font-semibold'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span
                    className={`text-[11px] font-data font-bold px-1.5 py-0.5 rounded-md ${
                      active ? 'bg-white/20 text-white' : 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* User Role & Quick Controls Footer */}
        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          <PWAInstallButton lang={lang} variant="sidebar" />
          <button
            type="button"
            onClick={() => handleNavigate('profile')}
            className="w-full px-2 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors flex items-center gap-2.5 text-left"
            title={t(lang, 'navMyProfile')}
          >
            {user.profilePhotoUrl ? (
              <img
                src={user.profilePhotoUrl}
                alt={user.fullName}
                className="w-8 h-8 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-full bg-[#0B4F32]/10 dark:bg-emerald-900/40 text-[#0B4F32] dark:text-emerald-300 flex items-center justify-center text-xs font-bold shrink-0">
                {(user.fullName || user.username || 'U').slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">{user.fullName}</div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {userRoleBadge}
              </div>
            </div>
          </button>
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-900">
              {(['en', 'hi', 'ur'] as Language[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLang(l)}
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold ${
                    lang === l ? 'bg-[#0B4F32] text-white' : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {l === 'en' ? 'EN' : l === 'hi' ? 'हि' : 'ار'}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setDark(!dark)}
              aria-label="Toggle theme"
              className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300"
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              title={t(lang, 'signOut')}
              className="min-h-[34px] px-2.5 inline-flex items-center gap-1 rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-700 dark:text-rose-400 text-xs font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/30"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="print-shell flex-1 flex flex-col min-w-0 lg:pl-64">
        {/* Compact Top Bar */}
        <header className="no-print sticky top-0 z-20 h-14 px-4 sm:px-6 bg-white/95 dark:bg-[#111B16]/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={effectiveLogoUrl}
              alt={`${effectiveAppMainName} (امانت)`}
              referrerPolicy="no-referrer"
              className="lg:hidden w-9 h-9 rounded-xl object-contain shrink-0"
            />
            <div className="min-w-0">
              <div className="lg:hidden flex items-center gap-1 text-[11px] font-extrabold text-[#0B4F32] dark:text-emerald-400 leading-none mb-0.5">
                <span>{effectiveAppMainName}</span>
                <span dir="rtl" className="text-slate-700 dark:text-slate-200">امانت</span>
              </div>
              <span className="block text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                {activeNavMeta.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <PWAInstallButton lang={lang} variant="header" />
            <button
              type="button"
              onClick={() => handleNavigate('profile')}
              className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap"
              title={t(lang, 'navMyProfile')}
            >
              {user.profilePhotoUrl ? (
                <img
                  src={user.profilePhotoUrl}
                  alt={user.fullName}
                  className="w-5 h-5 rounded-full object-cover"
                />
              ) : (
                <UserCircle2 className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400" />
              )}
              <span>
                {isOwner
                  ? `Owner · ${user.username}`
                  : isAdmin
                  ? user.role === 'admin_main'
                    ? `Primary Admin · ${user.username}`
                    : user.role === 'committee_admin'
                    ? `Committee Admin · ${user.username}`
                    : `Secondary Admin · ${user.username}`
                  : `Member · ${user.username}`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => handleNavigate('reminders')}
              aria-label="Notifications"
              className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 relative"
            >
              <Bell className="w-4 h-4" />
              {notifications.some((n) => !n.isRead) && (
                <span className="sr-only">Unread notifications</span>
              )}
            </button>
          </div>
        </header>
        <OfflineIndicator lang={lang} />

        {/* Non-destructive Firebase Cloud Load Retry Banner (Rule 5: preserves existing data on connection issue) */}
        {cloudHydrationState === 'error' && cloudLoadError && (
          <div className="no-print bg-amber-50 dark:bg-amber-950/60 border-b border-amber-300 dark:border-amber-800 px-4 sm:px-6 py-2 text-xs text-amber-950 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
              <span className="font-medium leading-snug">
                {lang === 'en'
                  ? 'Firebase Cloud connection interrupted — your saved committee records remain safely preserved. Tap Retry to refresh latest cloud data.'
                  : lang === 'ur'
                  ? 'فائر بیس کلاؤڈ کنکشن عارضی طور پر منقطع ہوا — آپ کا محفوظ ڈیٹا مکمل طور پر محفوظ ہے۔ تازہ ترین ڈیٹا کے لیے دوبارہ کوشش کریں۔'
                  : 'Firebase Cloud से अस्थायी कनेक्शन समस्या हुई — आपका पुराना डेटा सुरक्षित है और हटाया नहीं गया है। ताज़ा डेटा लोड करने के लिए दोबारा प्रयास करें।'}
              </span>
            </div>
            <button
              type="button"
              onClick={async () => {
                const activeFbUser = firebaseUserRef.current || auth.currentUser;
                if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) return;
                const res = await hydrateCommitteeFromFirestore(activeFbUser, committeeRef.current, {
                  showBlockingLoader: false,
                  showRestoredToast: true,
                  committeeIdFallback: user.committeeId,
                });
                if (res.ok) {
                  await loadAllData();
                }
              }}
              className="min-h-[32px] px-3 rounded-lg bg-[#0B4F32] hover:bg-[#083B25] text-white text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {lang === 'en' ? 'Retry Cloud Load' : lang === 'ur' ? 'دوبارہ لوڈ کریں' : 'दोबारा लोड करें'}
            </button>
          </div>
        )}

        {/* Explicit DEMO DATA Banner (Clearly distinguishes demo vs real balances) */}
        {settings?.isDemoDataActive && (
          <div className="no-print bg-amber-100/90 dark:bg-amber-950/60 border-b border-amber-300/80 dark:border-amber-800/60 px-4 sm:px-6 py-2 text-xs text-amber-950 dark:text-amber-200 flex items-center justify-between gap-3">
            <span className="font-medium">{t(lang, 'demoBanner')}</span>
            {isPrimaryAdminOrOwner(user.role) && (
              <button
                type="button"
                onClick={() => handleNavigate('settings')}
                className="font-bold underline whitespace-nowrap shrink-0"
              >
                Switch to Live
              </button>
            )}
          </div>
        )}

        {/* High-Visibility Red Firebase Firestore Error Alert (NEVER fails silently) */}
        {firestoreWriteError && (
          <div className="no-print bg-rose-700 dark:bg-rose-900 border-b border-rose-500 px-4 sm:px-6 py-2.5 text-xs text-white flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-rose-100 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <span className="font-extrabold uppercase tracking-wide mr-2">
                  Firebase Firestore Error [{firestoreWriteError.code}]:
                </span>
                <span className="font-medium break-words">{firestoreWriteError.message}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setFirestoreWriteError(null)}
              className="p-1 rounded-lg hover:bg-rose-800 text-rose-100 shrink-0"
              aria-label="Dismiss Firebase error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Compact Permanent Cloud Backup Alert (shown ONLY to Admin/Owner when Cloud DB isn't linked or records are pending sync) */}
        {isAdmin && (!firebaseUser || !isFirebaseTenantAuthenticated(firebaseUser) || pendingCloudOutboxCount > 0) && (
          <div className="no-print bg-amber-50/95 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800/70 px-4 sm:px-6 py-2 text-xs text-amber-950 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              {!firebaseUser || !isFirebaseTenantAuthenticated(firebaseUser) ? (
                <CloudOff className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
              ) : (
                <CloudUpload className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
              )}
              <span className="font-medium leading-snug">
                {!firebaseUser || !isFirebaseTenantAuthenticated(firebaseUser)
                  ? pendingCloudOutboxCount > 0
                    ? lang === 'en'
                      ? `${pendingCloudOutboxCount} entry(s) saved locally — connect Permanent Cloud Backup so data never disappears on server restart.`
                      : lang === 'ur'
                      ? `${pendingCloudOutboxCount} اندراجات مقامی طور پر محفوظ ہیں — مستقل کلاؤڈ بیک اپ جوڑیں تاکہ سرور ری اسٹارٹ پر ڈیٹا محفوظ رہے۔`
                      : `${pendingCloudOutboxCount} एंट्री अभी लोकल सेव हैं — स्थायी Cloud Database जोड़ें ताकि सर्वर रीस्टार्ट पर डेटा कभी न हटे।`
                    : lang === 'en'
                    ? 'Signed in with local ID — connect Permanent Cloud Backup to permanently save every record in Firebase Cloud.'
                    : lang === 'ur'
                    ? 'لوکل آئی ڈی سے لاگ اِن ہیں — ہر ریکارڈ کو مستقل محفوظ رکھنے کے لیے کلاؤڈ بیک اپ جوڑیں۔'
                    : 'आप लोकल ID से लॉगिन हैं — हर एंट्री को स्थायी Cloud Database में सुरक्षित रखने के लिए Cloud Backup जोड़ें।'
                  : lang === 'en'
                  ? `${pendingCloudOutboxCount} pending entry(s) waiting to sync to Permanent Cloud Database.`
                  : lang === 'ur'
                  ? `${pendingCloudOutboxCount} زیر التوا اندراجات کلاؤڈ ڈیٹابیس میں سنک ہونے کے منتظر ہیں۔`
                  : `${pendingCloudOutboxCount} लंबित एंट्री स्थायी Cloud Database में सिंक होने के लिए तैयार हैं।`}
              </span>
            </div>
            <button
              type="button"
              disabled={cloudOutboxSyncing}
              onClick={async () => {
                try {
                  if (!firebaseUser || !isFirebaseTenantAuthenticated(firebaseUser)) {
                    const fbUser = await handleConnectFirebase();
                    await flushPendingCloudOutbox(fbUser, committee, true);
                    showToast(
                      lang === 'en'
                        ? 'Permanent Cloud Database connected & synced!'
                        : lang === 'ur'
                        ? 'مستقل کلاؤڈ ڈیٹابیس منسلک اور سنک ہو گیا!'
                        : 'स्थायी Cloud Database सफलतापूर्वक जुड़ और सिंक हो गया!',
                      'success'
                    );
                  } else {
                    const res = await flushPendingCloudOutbox(firebaseUser, committee, true);
                    if (res.remaining > 0) {
                      showToast(
                        lang === 'en'
                          ? `${res.remaining} entry(s) could not sync yet. Please check internet connection and retry.`
                          : `${res.remaining} एंट्री अभी सिंक नहीं हो सकीं। कृपया इंटरनेट जांचकर दोबारा प्रयास करें।`,
                        'error'
                      );
                    }
                  }
                } catch (err: any) {
                  showToast(err?.message || 'Cloud Database sync failed.', 'error');
                }
              }}
              className="min-h-[32px] px-3 rounded-lg bg-[#0B4F32] hover:bg-[#083B25] disabled:opacity-60 text-white text-[11px] font-bold whitespace-nowrap shrink-0 transition-colors"
            >
              {cloudOutboxSyncing
                ? lang === 'en'
                  ? 'Syncing...'
                  : 'सिंक हो रहा है...'
                : !firebaseUser || !isFirebaseTenantAuthenticated(firebaseUser)
                ? lang === 'en'
                  ? 'Connect Cloud Backup'
                  : lang === 'ur'
                  ? 'کلاؤڈ بیک اپ جوڑیں'
                  : 'Cloud Backup जोड़ें'
                : lang === 'en'
                ? 'Sync Cloud Now'
                : lang === 'ur'
                ? 'ابھی کلاؤڈ سنک کریں'
                : 'अभी Cloud सिंक करें'}
            </button>
          </div>
        )}

        {/* Toast Notification */}
        {toast && (
          <div className="no-print fixed top-16 right-4 z-50 max-w-sm">
            <div
              className={`px-4 py-3 rounded-xl shadow-lg border text-xs font-semibold flex items-start gap-2.5 ${
                toast.type === 'error'
                  ? 'bg-rose-50 dark:bg-rose-950 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                  : 'bg-emerald-50 dark:bg-emerald-950 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
              }`}
            >
              {toast.type === 'error' ? (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{toast.msg}</span>
            </div>
          </div>
        )}

        {/* Page Content */}
        <main className="print-main flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-5 pb-24 lg:pb-8">
          {activeTab === 'owner_panel' && isOwner && (
            <OwnerControlPanelView
              user={user}
              firebaseUser={firebaseUser}
              lang={lang}
              numerals={numerals}
              settings={settings}
              committee={committee}
              bankAccounts={bankAccounts}
              funds={funds}
              onRefresh={loadAllData}
              onUserUpdated={(updated) => setUser(updated)}
              onCommitteeUpdated={(updated) => setCommittee(updated)}
              onNotify={showToast}
              onConnectFirebase={handleConnectFirebase}
              onSyncFirestore={handleSyncToFirestore}
              onNavigate={handleNavigate}
            />
          )}

          {activeTab === 'dashboard' && (
            <DashboardView
              user={user}
              lang={lang}
              numerals={numerals}
              summary={summary}
              funds={funds}
              recentTransactions={transactions}
              positions={positions}
              settings={settings}
              committee={committee}
              onNavigate={handleNavigate}
            />
          )}

          {activeTab === 'profile' && (
            <UserProfileView
              user={user}
              fallbackMember={members.find((m) => m.id === user.memberId || m.userId === user.id) || null}
              committee={committee}
              transactions={transactions}
              funds={funds}
              lang={lang}
              numeralSystem={numerals}
              onUserUpdated={(updated) => setStateIfChanged(setUser, updated)}
              onCommitteeUpdated={(updated) => setStateIfChanged(setCommittee, updated)}
              onNotify={showToast}
              onProfileUpdated={async () => {
                await loadAllData();
                try {
                  const me = await apiRequest<{ user: AuthUser; committee?: CommitteeProfile }>('/api/auth/me');
                  if (me?.user) setUser(me.user);
                  if (me?.committee) setCommittee(me.committee);
                } catch {
                  // ignore
                }
              }}
            />
          )}

          {activeTab === 'admin_panel' && isAdmin && (
            <AdminControlPanelView
              user={user}
              firebaseUser={firebaseUser}
              lang={lang}
              setLang={setLang}
              numerals={numerals}
              funds={funds}
              members={members}
              transactions={transactions}
              staff={staff}
              bankAccounts={bankAccounts}
              submissions={submissions}
              settings={settings}
              auditLogs={auditLogs}
              reconciliation={reconciliation}
              onRefresh={loadAllData}
              onNotify={showToast}
              onConnectFirebase={handleConnectFirebase}
              onSyncFirestore={handleSyncToFirestore}
              onNavigate={handleNavigate}
            />
          )}

          {activeTab === 'members' && (
            <MembersView
              user={user}
              lang={lang}
              numerals={numerals}
              members={members}
              funds={funds}
              bankAccounts={bankAccounts}
              committee={committee}
              transactions={transactions}
              initialFilter={subContext}
              onRefresh={loadAllData}
              onNotify={showToast}
            />
          )}

          {activeTab === 'accounts' && (
            <AccountingView
              user={user}
              lang={lang}
              numerals={numerals}
              funds={funds}
              transactions={transactions}
              bankAccounts={bankAccounts}
              reconciliation={reconciliation}
              settings={settings}
              initialSubTab={subContext}
              onRefresh={loadAllData}
              onNotify={showToast}
            />
          )}

          {activeTab === 'salaries' && (
            <SalariesView
              user={user}
              lang={lang}
              numerals={numerals}
              staff={staff}
              bankAccounts={bankAccounts}
              onRefresh={loadAllData}
              onNotify={showToast}
            />
          )}

          {activeTab === 'bank' && (
            <BankQrView
              user={user}
              lang={lang}
              numerals={numerals}
              bankAccounts={bankAccounts}
              cashBalance={cashBalance}
              reconciliation={reconciliation}
              submissions={submissions}
              members={members}
              funds={funds}
              onRefresh={loadAllData}
              onNotify={showToast}
            />
          )}

          {activeTab === 'approvals' && (
            <ApprovalsClosingView
              user={user}
              lang={lang}
              numerals={numerals}
              transactions={transactions}
              closings={closings}
              settings={settings}
              onRefresh={loadAllData}
              onNotify={showToast}
            />
          )}

          {(activeTab === 'committee' || activeTab === 'reminders') && (
            <CommitteeRemindersView
              user={user}
              lang={lang}
              numerals={numerals}
              mode={activeTab}
              positions={positions}
              members={members}
              reminders={reminders}
              notifications={notifications}
              settings={settings}
              onRefresh={loadAllData}
              onNotify={showToast}
            />
          )}

          {activeTab === 'meetings' && (
            <MeetingsView
              user={user}
              committee={committee}
              lang={lang}
              meetings={meetings}
              dismissedMeetingIds={dismissedMeetingIds}
              onRefreshMeetings={loadMeetings}
              onDismissSingle={handleDismissSingleMeeting}
              onRestoreNotice={handleRestoreNotice}
              onNotify={showToast}
              onFormDirtyChange={setHasExplicitDirtyForm}
            />
          )}

          {activeTab === 'google_chat' && (
            <GoogleChatView
              user={user}
              lang={lang}
              numerals={numerals}
              summary={summary}
              funds={funds}
              settings={settings}
              onNotify={showToast}
            />
          )}

          {activeTab === 'marriage_fund' && (
            <MarriageFundView
              user={user}
              committeeName={effectiveCommitteeTitle}
              committeeId={committee?.committeeId || user.committeeId || 'CMT-SGN-0001'}
              lang={lang}
              numerals={numerals}
              members={members}
              onNotify={showToast}
            />
          )}

          {activeTab === 'calling' && (
            <CallingHubView
              user={user}
              committeeId={committee?.committeeId || user.committeeId || 'CMT-SGN-0001'}
              committeeName={effectiveCommitteeTitle}
              onlineUserIds={callingState.onlineUserIds}
              wsConnected={callingState.wsConnected}
              onNotify={showToast}
            />
          )}

          {(activeTab === 'reports' || activeTab === 'settings') && (
            <ReportsAuditSettingsView
              user={user}
              committee={committee}
              firebaseUser={firebaseUser}
              lang={lang}
              setLang={setLang}
              numerals={numerals}
              setNumerals={setNumerals}
              dark={dark}
              setDark={setDark}
              mode={activeTab}
              initialSubTab={
                subContext === 'config' || subContext === 'security' || subContext === 'audit'
                  ? subContext
                  : undefined
              }
              settings={settings}
              leadership={summary?.leadership || null}
              auditLogs={auditLogs}
              onRefresh={loadAllData}
              onCommitteeUpdated={(updated) => setCommittee(updated)}
              onUserUpdated={(updated) => setUser(updated)}
              onConnectFirebase={handleConnectFirebase}
              onSyncFirestore={handleSyncToFirestore}
              onNotify={showToast}
            />
          )}
        </main>
      </div>

      {/* Global Incoming / Active Committee WebRTC Call Overlay */}
      <WebRTCCallOverlay call={callingState.call} committeeName={effectiveCommitteeTitle} />

      {/* Mobile Fixed Bottom Navigation Bar (Thumb-zone ergonomic 5 tabs) */}
      <nav className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#111B16]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe">
        <div className="grid grid-cols-5 h-15">
          {(
            [
              { key: 'dashboard', label: t(lang, 'navDashboard'), icon: LayoutDashboard },
              { key: 'members', label: t(lang, 'navMembers'), icon: Users },
              { key: 'accounts', label: t(lang, 'navAccounts'), icon: Wallet },
              { key: 'reports', label: t(lang, 'navReports'), icon: FileBarChart2 },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => handleNavigate(item.key)}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[48px] ${
                  active ? 'text-[#0B4F32] dark:text-emerald-400 font-bold' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] leading-tight truncate max-w-[68px]">{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMoreOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 min-h-[48px] ${
              mobileMoreOpen ||
              ['profile', 'owner_panel', 'admin_panel', 'meetings', 'marriage_fund', 'calling', 'salaries', 'bank', 'approvals', 'committee', 'reminders', 'google_chat', 'settings'].includes(activeTab)
                ? 'text-[#0B4F32] dark:text-emerald-400 font-bold'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <MoreHorizontal className="w-5 h-5" />
            <span className="text-[10px] leading-tight">{t(lang, 'navMore')}</span>
          </button>
        </div>
      </nav>

      {/* Mobile Bottom Sheet Drawer ("More" Modules & Settings) */}
      {mobileMoreOpen && (
        <div
          className="no-print lg:hidden fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end"
          onClick={() => setMobileMoreOpen(false)}
        >
          <div
            className="w-full rounded-t-3xl bg-white dark:bg-[#121D18] p-5 pb-8 max-h-[85vh] overflow-y-auto space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700 mx-auto" />
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-bold text-slate-900 dark:text-slate-100">{user.fullName}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {userRoleBadge}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMoreOpen(false)}
                className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {navItems
                .filter((i) => !['dashboard', 'members', 'accounts', 'reports'].includes(i.key))
                .map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleNavigate(item.key)}
                      className={`p-3.5 rounded-xl border text-left flex items-center gap-2.5 min-h-[52px] ${
                        activeTab === item.key
                          ? 'bg-[#0B4F32] text-white border-[#0B4F32]'
                          : 'border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="text-xs font-semibold truncate">{item.label}</span>
                    </button>
                  );
                })}
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900">
                {(['en', 'hi', 'ur'] as Language[]).map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setLang(l)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
                      lang === l ? 'bg-[#0B4F32] text-white' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {l === 'en' ? 'EN' : l === 'hi' ? 'हिन्दी' : 'اردو'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setDark(!dark)}
                className="min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                <span>{dark ? 'Light' : 'Dark'}</span>
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="min-h-[42px] px-3.5 rounded-xl bg-rose-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <LogOut className="w-4 h-4" />
                <span>{t(lang, 'signOut')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Feature 1: First-Screen Meeting & Notice Board Modal (for undismissed important notices) */}
      {noticeBoardOpen && undismissedImportantMeetings.length > 0 && (
        <MeetingNoticeBoardModal
          lang={lang}
          committeeName={effectiveCommitteeTitle}
          village={committee?.village}
          meetings={undismissedImportantMeetings}
          onDismissSingle={handleDismissSingleMeeting}
          onDismissAllFromHome={handleDismissAllFromHome}
          onCloseTemporary={() => setNoticeBoardOpen(false)}
          onOpenAllMeetings={() => {
            setNoticeBoardOpen(false);
            handleNavigate('meetings');
          }}
        />
      )}

      {/* Feature 2: Unsaved Form & Exit Confirmation Modals */}
      {backButtonModals}
    </div>
  );
}
