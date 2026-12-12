import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  Users,
  Lock,
  Eye,
  EyeOff,
  Sun,
  Moon,
  AlertCircle,
  KeyRound,
  Cloud,
  Crown,
  CheckCircle2,
  Building2,
  UserPlus,
  Compass,
  ArrowRight,
  HelpCircle,
  Copy,
  Check,
  X,
  Mail,
  Phone,
  MessageCircle,
  Search,
} from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import {
  auth,
  emitFirestoreWriteError,
  ensureFirebaseAuthSession,
  setOrLinkOwnerFirebasePassword,
  signInWithGoogle,
  triggerFirebasePasswordResetEmail,
  trySignInFirebaseEmailPassword,
  trySignInOwnerFirebaseEmailPassword,
} from '../firebase';
import {
  ensureFirebaseUserProfile,
  fetchOwnedCommitteesFromFirestore,
  getLastCommitteeMetaForUid,
  lookupCommitteeAccessFromFirestore,
  recoverCommitteesFromFirestore,
  registerCommitteeInFirestore,
  saveLastCommitteeMetaForUid,
  saveOwnerManualPasswordCredentialToFirestore,
  selectPrimaryCommitteeForOwner,
} from '../lib/firestoreSync';
import {
  isOwnerRole,
  type AuthUser,
  type CommitteeIdLookupFallback,
  type CommitteeProfile,
  type Language,
  type RecoveredCommitteeMatch,
} from '../types';
import { APP_MAIN_NAME, COMMITTEE_TITLE, COMMITTEE_ADDRESS, COMMITTEE_LOGO_URL, t } from '../i18n/translations';
import { PWAInstallButton } from './PWAInstallButton';
import { OwnerRegistrationWizard } from './OwnerRegistrationWizard';
import { MemberSignupWizard } from './MemberSignupWizard';

interface LoginScreenProps {
  lang: Language;
  setLang: (l: Language) => void;
  dark: boolean;
  setDark: (d: boolean) => void;
  isDemoDataActive: boolean;
  appMainName?: string;
  committeeName?: string;
  committeeAddress?: string;
  appLogoUrl?: string;
  ownerCredentialsClaimed?: boolean;
  registeredCommitteesCount?: number;
  initialAuthMode?: 'login' | 'join' | 'register';
  onExplorePreview?: () => void;
  onLoginSuccess: (user: AuthUser, committee?: CommitteeProfile) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({
  lang,
  setLang,
  dark,
  setDark,
  isDemoDataActive,
  appMainName,
  committeeName,
  committeeAddress,
  appLogoUrl,
  ownerCredentialsClaimed,
  registeredCommitteesCount,
  initialAuthMode = 'login',
  onExplorePreview,
  onLoginSuccess,
}) => {
  const [authMode, setAuthMode] = useState<'login' | 'join' | 'register'>(initialAuthMode);

  useEffect(() => {
    setAuthMode(initialAuthMode);
  }, [initialAuthMode]);
  const [loginType, setLoginType] = useState<'owner' | 'admin' | 'member'>('owner');
  const [committeeIdInput, setCommitteeIdInput] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [requiresTwoFactor, setRequiresTwoFactor] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [logoError, setLogoError] = useState(false);

  // Owner First-Time Setup / Firebase-Verified Password Reset panel
  const [showOwnerSetup, setShowOwnerSetup] = useState(false);
  const [setupUsername, setSetupUsername] = useState('');
  const [setupFullName, setSetupFullName] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirmPassword, setSetupConfirmPassword] = useState('');
  const [setupPin, setSetupPin] = useState('');

  // Forgot Password (Firebase Auth Email Reset) for Admin & Member
  const [showForgotEmail, setShowForgotEmail] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [sendingReset, setSendingReset] = useState(false);

  // Forgot / Recover Committee ID Modal
  const [showRecoverModal, setShowRecoverModal] = useState(false);
  const [recoverTab, setRecoverTab] = useState<'firebase' | 'lookup'>('firebase');
  const [recoverLoading, setRecoverLoading] = useState(false);
  const [recoverError, setRecoverError] = useState('');
  const [recoverMatches, setRecoverMatches] = useState<RecoveredCommitteeMatch[]>([]);
  const [recoverSearched, setRecoverSearched] = useState(false);
  const [recoverEmailInput, setRecoverEmailInput] = useState('');
  const [recoverPasswordInput, setRecoverPasswordInput] = useState('');
  const [recoverPhoneOptional, setRecoverPhoneOptional] = useState('');
  const [lookupIdentifier, setLookupIdentifier] = useState('');
  const [lookupResult, setLookupResult] = useState<CommitteeIdLookupFallback | null>(null);
  const [copiedIdKey, setCopiedIdKey] = useState<string | null>(null);

  const effectiveAppMainName = appMainName || APP_MAIN_NAME;
  const effectiveCommitteeTitle = committeeName || COMMITTEE_TITLE;
  const effectiveCommitteeAddress = committeeAddress || COMMITTEE_ADDRESS;
  const effectiveLogoUrl = appLogoUrl || COMMITTEE_LOGO_URL;

  function formatWhatsAppUrl(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    if (!digits) return '';
    const withCountry = digits.length === 10 ? `91${digits}` : digits;
    return `https://wa.me/${withCountry}`;
  }

  function mergeRecoveryMatches(
    primary: RecoveredCommitteeMatch[],
    secondary: RecoveredCommitteeMatch[]
  ): RecoveredCommitteeMatch[] {
    const out: RecoveredCommitteeMatch[] = [];
    const seen = new Set<string>();
    for (const item of [...primary, ...secondary]) {
      const key = `${String(item.committeeId || '').toUpperCase()}::${String(item.loginId || '').toLowerCase()}::${item.role}`;
      if (!item.committeeId || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  async function runFirebaseCommitteeRecovery(fbUser: NonNullable<typeof auth.currentUser>) {
    const idToken = await fbUser.getIdToken(true);
    const [clientMatches, serverRes] = await Promise.all([
      recoverCommitteesFromFirestore(fbUser).catch(() => []),
      apiRequest<{ ok: boolean; matches: RecoveredCommitteeMatch[] }>('/api/auth/recover-committee-id', {
        method: 'POST',
        skipAuth: true,
        body: {
          idToken,
          phone: recoverPhoneOptional.trim() || undefined,
        },
      }).catch(() => ({ ok: false, matches: [] as RecoveredCommitteeMatch[] })),
    ]);

    const merged = mergeRecoveryMatches(serverRes.matches || [], clientMatches);
    setRecoverMatches(merged);
    setRecoverSearched(true);
    if (merged.length === 0) {
      setRecoverError(
        'इस Google / Firebase अकाउंट से जुड़ी कोई Committee ID नहीं मिली। यदि आपका अकाउंट केवल मोबाइल नंबर से बना है, तो "Email / Mobile Lookup" टैब का उपयोग करें या अपने Committee Owner से संपर्क करें।'
      );
    }
  }

  async function handleRecoverViaGoogle() {
    setRecoverError('');
    setRecoverLoading(true);
    try {
      const fbUser = await signInWithGoogle();
      await runFirebaseCommitteeRecovery(fbUser);
    } catch (err: any) {
      const msg = err?.message || 'Google verification failed.';
      if (!msg.toLowerCase().includes('popup-closed-by-user')) {
        setRecoverError(msg);
      }
    } finally {
      setRecoverLoading(false);
    }
  }

  async function handleRecoverViaEmailPassword(e: React.FormEvent) {
    e.preventDefault();
    setRecoverError('');
    if (!recoverEmailInput.trim() || !recoverPasswordInput) {
      setRecoverError('कृपया अपना रजिस्टर्ड Owner ID / Email और Password दर्ज करें।');
      return;
    }
    setRecoverLoading(true);
    try {
      const fbAuth = await trySignInOwnerFirebaseEmailPassword({
        loginId: recoverEmailInput.trim(),
        password: recoverPasswordInput,
        email: recoverEmailInput.includes('@') ? recoverEmailInput.trim() : undefined,
      });
      if (!fbAuth?.user) {
        if (fbAuth?.errorCode === 'auth/network-request-failed') {
          setRecoverError(
            'Firebase Network Error: इंटरनेट कनेक्शन या Firebase नेटवर्क की समस्या है। कृपया इंटरनेट जांचें और पुनः प्रयास करें।'
          );
          return;
        }
        setRecoverError(
          'Firebase Email/Password सत्यापन नहीं हो सका। कृपया सही Email/Password जांचें या ऊपर दिए गए "Recover via Google Account" बटन का उपयोग करें।'
        );
        return;
      }
      await runFirebaseCommitteeRecovery(fbAuth.user);
    } catch (err: any) {
      setRecoverError(err?.message || 'Verification failed.');
    } finally {
      setRecoverLoading(false);
    }
  }

  async function handleRecoverLookupFallback(e: React.FormEvent) {
    e.preventDefault();
    setRecoverError('');
    setLookupResult(null);
    if (!lookupIdentifier.trim()) {
      setRecoverError('कृपया अपना रजिस्टर्ड Email या 10-अंकों का Mobile Number दर्ज करें।');
      return;
    }
    setRecoverLoading(true);
    try {
      const res = await apiRequest<CommitteeIdLookupFallback>('/api/auth/recover-committee-id-lookup', {
        method: 'POST',
        skipAuth: true,
        body: { identifier: lookupIdentifier.trim() },
      });
      setLookupResult(res);
    } catch (err: any) {
      setRecoverError(err?.message || 'Unable to check recovery details right now.');
    } finally {
      setRecoverLoading(false);
    }
  }

  function handleCopyCommitteeId(cid: string, key: string) {
    try {
      navigator.clipboard?.writeText(cid);
    } catch {
      // ignore clipboard restrictions
    }
    setCopiedIdKey(key);
    window.setTimeout(() => setCopiedIdKey((prev) => (prev === key ? null : prev)), 2200);
  }

  function handleAutoFillRecoveredCommittee(match: RecoveredCommitteeMatch) {
    try {
      navigator.clipboard?.writeText(match.committeeId);
    } catch {
      // ignore clipboard restrictions
    }
    setAuthMode('login');
    setCommitteeIdInput(match.committeeId.toUpperCase());
    if (match.loginId) {
      setUsername(match.loginId);
    }
    if (match.role === 'owner') {
      setLoginType('owner');
    } else if (match.role === 'member') {
      setLoginType('member');
    } else {
      setLoginType('admin');
    }
    setPassword('');
    setRequiresTwoFactor(false);
    setShowOwnerSetup(false);
    setShowRecoverModal(false);
    setError('');
    setInfoMsg(
      `Committee ID "${match.committeeId}" कॉपी और ऑटो-फिल कर दी गई है (${match.committeeName})। अब अपना Password दर्ज करके Login करें।`
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setInfoMsg('');

    const cleanCommitteeId = committeeIdInput.trim().toUpperCase();
    // Committee ID is strictly mandatory for ALL login types (Owner, Admin, and Member)
    if (!cleanCommitteeId) {
      setError('Committee ID अनिवार्य है। कृपया अपनी सही Committee ID दर्ज करें। (Committee ID is required.)');
      return;
    }
    if (!username.trim()) {
      setError(
        loginType === 'owner'
          ? 'Owner ID / Email अनिवार्य है। कृपया अपनी पंजीकृत Owner ID या Email दर्ज करें।'
          : 'User ID अनिवार्य है। कृपया अपनी सही User ID दर्ज करें।'
      );
      return;
    }
    if (!password) {
      setError('Password अनिवार्य है। कृपया अपना Password दर्ज करें।');
      return;
    }

    setLoading(true);
    let firebaseAuthNetworkError = false;
    try {
      let optionalFbToken: string | undefined;
      let committeeBootstrap: Record<string, any> | undefined;

      // For Owner login, optionally verify against Firebase Auth & fetch Firestore metadata
      // ONLY for the exact entered cleanCommitteeId (strict cross-committee isolation!).
      if (loginType === 'owner') {
        let fbUser = auth.currentUser;
        if (
          !fbUser ||
          fbUser.isAnonymous ||
          (username.includes('@') && fbUser.email?.toLowerCase() !== username.trim().toLowerCase())
        ) {
          const fbAuth = await Promise.race([
            trySignInOwnerFirebaseEmailPassword({
              loginId: username.trim(),
              password,
              email: username.includes('@') ? username.trim() : undefined,
            }).catch((authErr: any) => {
              console.error('[Auth/Firebase] Owner sign-in helper error', {
                code: String(authErr?.code || 'auth/unknown'),
              });
              return { user: null, idToken: null, errorCode: String(authErr?.code || 'auth/unknown') };
            }),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4500)),
          ]);
          if (fbAuth?.errorCode === 'auth/network-request-failed') {
            firebaseAuthNetworkError = true;
          }
          if (fbAuth?.user) {
            fbUser = fbAuth.user;
            optionalFbToken = fbAuth.idToken || undefined;
          }
        }
        // Only attach non-anonymous Firebase user tokens for Owner cloud bootstrap so a stale anonymous
        // session never interferes with manual Owner password verification.
        if (fbUser && !fbUser.isAnonymous) {
          if (!optionalFbToken) {
            try {
              optionalFbToken = await fbUser.getIdToken(false);
            } catch (tokErr: any) {
              console.warn('[Auth/Firebase] Failed to refresh ID token during Owner login', {
                code: String(tokErr?.code || 'auth/token-failed'),
              });
              optionalFbToken = undefined;
            }
          }
          const matchesRequestedCommittee = (meta: { committeeId?: string; storageCommitteeId?: string } | null | undefined) => {
            if (!meta) return false;
            const active = String(meta.committeeId || '').trim().toUpperCase();
            const storage = String(meta.storageCommitteeId || '').trim().toUpperCase();
            return active === cleanCommitteeId || storage === cleanCommitteeId;
          };
          const cachedMeta = getLastCommitteeMetaForUid(fbUser.uid);
          if (cachedMeta && matchesRequestedCommittee(cachedMeta)) {
            committeeBootstrap = cachedMeta as Record<string, any>;
          }
          try {
            const ownedCommittees = await Promise.race([
              fetchOwnedCommitteesFromFirestore(fbUser, { silent: true }),
              new Promise<never[]>((resolve) => window.setTimeout(() => resolve([]), 4500)),
            ]);
            const exactPicked = ownedCommittees.find((c) => matchesRequestedCommittee(c));
            if (exactPicked) {
              committeeBootstrap = exactPicked as Record<string, any>;
            }
          } catch (fsErr: any) {
            console.error('[Auth/Firestore] Committee metadata lookup failed during Owner login', {
              committeeId: cleanCommitteeId,
              code: String(fsErr?.code || 'firestore/error'),
            });
          }
        }
      } else {
        // For Admin & Member logins: if signing in with an email address (or existing Firebase session),
        // also obtain a verified Firebase ID token and Firestore committee access metadata strictly for cleanCommitteeId.
        let fbUser = auth.currentUser;
        const trimmedUser = username.trim();
        if (trimmedUser.includes('@') && (!fbUser || fbUser.email?.toLowerCase() !== trimmedUser.toLowerCase())) {
          const fbAuth = await Promise.race([
            trySignInFirebaseEmailPassword(trimmedUser, password).catch((authErr: any) => {
              const code = String(authErr?.code || 'auth/unknown');
              if (code === 'auth/network-request-failed') firebaseAuthNetworkError = true;
              console.warn('[Auth/Firebase] Admin/Member Firebase sign-in attempt failed', { code });
              return null;
            }),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4500)),
          ]);
          if (fbAuth?.user) {
            fbUser = fbAuth.user;
            optionalFbToken = fbAuth.idToken || undefined;
          }
        }
        if (fbUser) {
          if (!optionalFbToken) {
            try {
              optionalFbToken = await fbUser.getIdToken(false);
            } catch {
              optionalFbToken = undefined;
            }
          }
          try {
            const accessLookup = await Promise.race([
              lookupCommitteeAccessFromFirestore(cleanCommitteeId, fbUser).catch((fsErr: any) => {
                console.warn('[Auth/Firestore] Committee access lookup failed', {
                  committeeId: cleanCommitteeId,
                  code: String(fsErr?.code || 'firestore/error'),
                });
                return null;
              }),
              new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 4000)),
            ]);
            if (accessLookup?.committeeBootstrap) {
              committeeBootstrap = accessLookup.committeeBootstrap as Record<string, any>;
            }
          } catch {
            // Server-side Firestore REST check will also recover if needed
          }
        }
      }

      const res = await apiRequest<{
        token?: string;
        user?: AuthUser;
        committee?: CommitteeProfile;
        requiresTwoFactor?: boolean;
        message?: string;
      }>('/api/auth/login', {
        method: 'POST',
        skipAuth: true,
        body: {
          username: username.trim(),
          password,
          loginType,
          committeeId: cleanCommitteeId,
          firebaseIdToken: optionalFbToken,
          committeeBootstrap,
          otpCode: requiresTwoFactor ? otpCode : undefined,
        },
      });

      if (res.requiresTwoFactor) {
        setRequiresTwoFactor(true);
        setLoading(false);
        return;
      }

      if (res.token && res.user) {
        setAuthToken(res.token);
        // Guarantee an active Firebase Auth session (`request.auth != null`) for EVERY login method
        // (Owner ID/Password, Admin ID/Password, Member ID/Password) via Email/Password or Anonymous fallback
        // BEFORE any Firestore write/read is attempted.
        const ensuredFb = await Promise.race([
          ensureFirebaseAuthSession({
            mode: 'login',
            loginId: res.user.username || username.trim(),
            email:
              res.user.firebaseEmail ||
              res.committee?.ownerEmail ||
              (username.includes('@') ? username.trim() : undefined),
            password,
            fullName: res.user.fullName,
            emitErrorOnFailure: true,
          }),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 5000)),
        ]);
        const activeFbUser = ensuredFb?.user || auth.currentUser;
        if (activeFbUser && res.committee) {
          saveLastCommitteeMetaForUid(activeFbUser.uid, res.committee);
          // For newly created or tenant committees owned by this user, ensure the committee doc exists in Firestore
          if (isOwnerRole(res.user.role) && !res.committee.isLegacy && res.committee.committeeId !== 'CMT-SGN-0001') {
            try {
              await registerCommitteeInFirestore(res.committee, activeFbUser);
            } catch (fsErr) {
              emitFirestoreWriteError(fsErr, 'CREATE', `committees/${res.committee.storageCommitteeId || res.committee.committeeId}`);
            }
          }
        }
        onLoginSuccess(res.user, res.committee);
      }
    } catch (err: any) {
      const status = typeof err?.status === 'number' ? err.status : 0;
      const errMsg = String(err?.message || '').trim();
      console.error('[Auth] Login failed', {
        committeeId: cleanCommitteeId,
        loginType,
        status,
        firebaseAuthNetworkError,
      });
      if (!errMsg || /failed to fetch|networkerror|load failed/i.test(errMsg)) {
        setError(
          'नेटवर्क एरर: सर्वर या Firebase से कनेक्शन नहीं हो पा रहा है। कृपया इंटरनेट जांचें और पुनः प्रयास करें। (Network error while signing in.)'
        );
      } else {
        setError(errMsg);
      }
    } finally {
      setLoading(false);
    }
  }

  function applyDemoAccount(type: 'admin' | 'member', user: string, pass: string) {
    setLoginType(type);
    setCommitteeIdInput('CMT-SGN-0001');
    setUsername(user);
    setPassword(pass);
    setRequiresTwoFactor(false);
    setShowOwnerSetup(false);
    setOtpCode('');
    setError('');
    setInfoMsg('');
  }

  async function handleGoogleSignIn() {
    setError('');
    setInfoMsg('');
    setGoogleLoading(true);
    try {
      const fbUser = await signInWithGoogle();
      const idToken = await fbUser.getIdToken(true);
      await ensureFirebaseUserProfile(fbUser, undefined, { silent: true }).catch(() => {});
      const cachedMeta = getLastCommitteeMetaForUid(fbUser.uid);
      const manualCid = committeeIdInput.trim() ? committeeIdInput.trim().toUpperCase() : '';
      const preferredCid = manualCid || cachedMeta?.committeeId;
      let discoveryFailed = false;
      let selectedBootstrap: CommitteeProfile | undefined = cachedMeta || undefined;
      try {
        const ownedCommittees = await fetchOwnedCommitteesFromFirestore(fbUser, { silent: true });
        const picked = selectPrimaryCommitteeForOwner(ownedCommittees, preferredCid);
        if (picked) {
          selectedBootstrap = picked;
        } else {
          // Also check linked committees where this Google user is registered as Owner, Admin, or Member in Firestore
          const recoveredMatches = await recoverCommitteesFromFirestore(fbUser);
          const bestMatch =
            (preferredCid
              ? recoveredMatches.find(
                  (m) =>
                    m.committeeId.toUpperCase() === preferredCid ||
                    String(m.storageCommitteeId || '').toUpperCase() === preferredCid
                )
              : null) ||
            recoveredMatches.find((m) => m.storageCommitteeId !== 'CMT-SGN-0001') ||
            recoveredMatches[0];
          if (bestMatch && bestMatch.committeeId) {
            selectedBootstrap = {
              committeeId: bestMatch.committeeId,
              storageCommitteeId: bestMatch.storageCommitteeId || bestMatch.committeeId,
              committeeName: bestMatch.committeeName || 'Committee Workspace',
              village: bestMatch.village || '',
              address: bestMatch.village || '',
              logoUrl: '/assets/amanat-logo.png',
              ownerUniqueId: bestMatch.loginId || fbUser.email || '',
              ownerName: bestMatch.fullName || fbUser.displayName || 'Committee Owner',
              ownerMobile: '',
              ownerEmail: fbUser.email || null,
              ownerUid: fbUser.uid,
              isLegacy: bestMatch.storageCommitteeId === 'CMT-SGN-0001',
              status: 'active',
              createdAt: '',
              updatedAt: '',
            };
          }
        }
      } catch {
        discoveryFailed = true;
      }

      const resolvedCommitteeId = manualCid || selectedBootstrap?.committeeId || undefined;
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
          committeeId: resolvedCommitteeId,
          committeeBootstrap: selectedBootstrap,
          allowAutoProvision: !discoveryFailed,
        },
      });
      if (res.token && res.user) {
        setAuthToken(res.token);
        if (res.committee) {
          saveLastCommitteeMetaForUid(fbUser.uid, res.committee);
        }
        if (res.isNewOwnerCommittee && res.committee) {
          try {
            await registerCommitteeInFirestore(res.committee, fbUser);
          } catch (fsErr) {
            emitFirestoreWriteError(fsErr, 'CREATE', `committees/${res.committee.storageCommitteeId || res.committee.committeeId}`);
          }
        }
        onLoginSuccess(res.user, res.committee);
      }
    } catch (err: any) {
      const msg = err?.message || 'Google sign-in failed.';
      if (!msg.toLowerCase().includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setGoogleLoading(false);
    }
  }

  async function handleOwnerClaimOrReset(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setInfoMsg('');
    if (setupPassword.length < 8) {
      setError('Owner password must be at least 8 characters.');
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setError('Password and Confirm Password do not match.');
      return;
    }
    setGoogleLoading(true);
    try {
      const fbUser = await signInWithGoogle();
      await ensureFirebaseUserProfile(fbUser, undefined, { silent: true }).catch(() => {});
      const idToken = await fbUser.getIdToken(true);
      const res = await apiRequest<{
        ok: boolean;
        token: string;
        user: AuthUser;
        committee?: CommitteeProfile;
        ownerPasswordHash?: string;
      }>('/api/owner/claim-or-reset-password', {
        method: 'POST',
        skipAuth: true,
        body: {
          idToken,
          committeeId: committeeIdInput.trim().toUpperCase() || undefined,
          username: setupUsername.trim() || undefined,
          fullName: setupFullName.trim() || undefined,
          newPassword: setupPassword,
          verificationPin: setupPin.trim() || undefined,
        },
      });
      if (res.token && res.user) {
        setAuthToken(res.token);
        const ownerEmail = fbUser.email || res.user.firebaseEmail || res.committee?.ownerEmail || '';
        // Link/update Email/Password credential in Firebase Auth so manual Owner login signs into the exact Owner UID
        await setOrLinkOwnerFirebasePassword({
          email: ownerEmail,
          newPassword: setupPassword,
          ownerUniqueId: res.user.username,
        });
        // Persist bcrypt password credential hash cleanly in /committees/{committeeId}
        if (res.committee) {
          saveLastCommitteeMetaForUid(fbUser.uid, res.committee);
          await saveOwnerManualPasswordCredentialToFirestore(
            res.committee,
            {
              ownerPasswordHash: res.ownerPasswordHash,
              ownerUniqueId: res.user.username,
              ownerEmail,
              ownerName: res.user.fullName,
            },
            auth.currentUser || fbUser
          );
        }
        onLoginSuccess(res.user, res.committee);
      }
    } catch (err: any) {
      const msg = err?.message || 'Owner verification failed.';
      if (!msg.toLowerCase().includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setGoogleLoading(false);
    }
  }

  async function handleForgotPasswordEmail(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setInfoMsg('');
    setSendingReset(true);
    try {
      const res = await triggerFirebasePasswordResetEmail(forgotEmail);
      setInfoMsg(
        `A secure Firebase password reset link has been sent to ${res.email}. Please check your inbox/spam folder. If your account uses a local Committee ID password, contact the App Owner or Committee Admin to reset it.`
      );
      setShowForgotEmail(false);
      setForgotEmail('');
    } catch (err: any) {
      setError(err?.message || 'Unable to send password reset email.');
    } finally {
      setSendingReset(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F6F8F7] dark:bg-[#0B120F] flex flex-col">
      {/* Top utility bar */}
      <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
          {(['en', 'hi', 'ur'] as Language[]).map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => setLang(l)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap min-h-[36px] ${
                lang === l
                  ? 'bg-[#0B4F32] text-white'
                  : 'text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
              }`}
            >
              {l === 'en' ? 'English' : l === 'hi' ? 'हिन्दी' : 'اردو'}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {onExplorePreview && (
            <button
              type="button"
              onClick={onExplorePreview}
              className="min-h-[44px] px-3.5 sm:px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 shadow-xs transition-colors whitespace-nowrap"
            >
              <Compass className="w-4 h-4 shrink-0" />
              <span>
                {lang === 'hi'
                  ? 'बिना Login देखें'
                  : lang === 'ur'
                  ? 'بغیر Login دیکھیں'
                  : 'Explore App (No Login)'}
              </span>
            </button>
          )}
          <PWAInstallButton lang={lang} variant="login" />
          <button
            type="button"
            onClick={() => setDark(!dark)}
            aria-label="Toggle color theme"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            {dark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Main split container */}
      <div className="flex-1 flex items-center justify-center px-4 sm:px-6 pb-10">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18] shadow-sm">
          {/* Left Institutional Identity Panel */}
          <div className="lg:col-span-6 bg-[#0B4F32] text-white p-8 sm:p-10 flex flex-col justify-between relative overflow-hidden">
            {/* Subtle geometric Islamic arch motif */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -right-24 -top-24 w-72 h-72 rounded-full border border-white/10"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -left-20 -bottom-24 w-64 h-64 rounded-full border border-amber-300/15"
            />

            <div className="relative z-10">
              <div className="flex items-center gap-4 mb-6">
                <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl flex items-center justify-center shrink-0 drop-shadow-lg">
                  {!logoError ? (
                    <img
                      src={effectiveLogoUrl}
                      alt={`${effectiveAppMainName} (امانت)`}
                      referrerPolicy="no-referrer"
                      onError={() => setLogoError(true)}
                      className="w-full h-full object-contain rounded-2xl"
                    />
                  ) : (
                    <ShieldCheck className="w-12 h-12 text-amber-200" />
                  )}
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-lg sm:text-xl font-extrabold uppercase tracking-wider text-amber-200">
                      {effectiveAppMainName}
                    </span>
                    <span className="text-base sm:text-lg font-bold text-white/95" dir="rtl">
                      امانت
                    </span>
                  </div>
                  <div className="text-[11px] text-emerald-100/85 mt-0.5">
                    Protected Committee Accounting System
                  </div>
                </div>
              </div>

              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-snug text-white">
                {effectiveCommitteeTitle}
              </h1>
              <p className="mt-3 text-sm text-emerald-100/90 leading-relaxed">
                {effectiveCommitteeAddress}
              </p>

              <div className="mt-6 pt-6 border-t border-white/15 space-y-2.5 text-sm text-emerald-50/90">
                <p className="font-medium text-amber-200">{t(lang, 'tagline')}</p>
                <p>Multi-Committee Platform · Isolated Village &amp; Masjid Workspaces</p>
                <p>1 Physical Bank Account · 10 Separate Virtual Fund Ledgers</p>
                <p>Single Protected Owner Per Committee · Role-Based Admin Permissions</p>
                <p>Dual-Admin Approval Above ₹5,000 · Immutable Audit Trail</p>
                {registeredCommitteesCount !== undefined && registeredCommitteesCount > 0 && (
                  <p className="text-xs text-amber-200/95 font-semibold pt-1">
                    Active Isolated Committees Registered: {registeredCommitteesCount}
                  </p>
                )}
              </div>
            </div>

            {onExplorePreview && (
              <div className="relative z-10 mt-6 rounded-xl bg-white/10 border border-white/20 p-4 space-y-2.5">
                <div className="text-xs font-bold uppercase tracking-wider text-amber-200">
                  {lang === 'hi'
                    ? 'नए विजिटर हैं? पहले ऐप आजमाकर देखें'
                    : lang === 'ur'
                    ? 'نئے وزٹر ہیں؟ پہلے ایپ آزما کر دیکھیں'
                    : 'New Visitor? Preview Before Signing In'}
                </div>
                <p className="text-xs text-emerald-50/90 leading-relaxed">
                  {lang === 'hi'
                    ? 'बिना अकाउंट या लॉगिन किए सभी 25 फीचर, डेमो डैशबोर्ड, रसीद, रिपोर्ट और कॉलिंग प्रीव्यू देखें।'
                    : lang === 'ur'
                    ? 'بغیر اکاؤنٹ یا لاگ ان کے تمام 25 فیچرز، ڈیمو ڈیش بورڈ، رسیدیں اور کالنگ پریویو دیکھیں۔'
                    : 'Inspect all 25 features, interactive demo funds, sample receipts, reports & calling preview with zero login required.'}
                </p>
                <button
                  type="button"
                  onClick={onExplorePreview}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <Compass className="w-4 h-4 shrink-0" />
                  <span>
                    {lang === 'hi'
                      ? 'Explore App / बिना Login देखें'
                      : lang === 'ur'
                      ? 'Explore App / بغیر Login دیکھیں'
                      : 'Explore App / बिना Login देखें'}
                  </span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
              </div>
            )}

            {isDemoDataActive && (
              <div className="relative z-10 mt-6 pt-4 border-t border-white/15 text-xs text-amber-200 leading-relaxed">
                <strong className="font-semibold">DEMO MODE ACTIVE:</strong> Sample committee balances and records are loaded for demonstration. Owner / Primary Admin can switch to Clean Live Books inside Settings.
              </div>
            )}
          </div>

          {/* Right Sign-In / Create New Committee Panel */}
          <div className="lg:col-span-6 p-6 sm:p-10 flex flex-col justify-center">
            {/* Top Mode Switcher: Committee Login | Join Committee | Create New Committee */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-900/60 mb-5">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setError('');
                  setInfoMsg('');
                }}
                className={`min-h-[42px] px-2 py-2 rounded-lg text-[11px] sm:text-xs font-bold inline-flex items-center justify-center gap-1 transition-colors ${
                  authMode === 'login'
                    ? 'bg-[#0B4F32] text-white shadow-xs'
                    : 'text-[#0B4F32] dark:text-emerald-300 hover:bg-white/70 dark:hover:bg-slate-900/60'
                }`}
              >
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>Login</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('join');
                  setError('');
                  setInfoMsg('');
                }}
                className={`min-h-[42px] px-2 py-2 rounded-lg text-[11px] sm:text-xs font-bold inline-flex items-center justify-center gap-1 transition-colors ${
                  authMode === 'join'
                    ? 'bg-[#0B4F32] text-white shadow-xs'
                    : 'text-[#0B4F32] dark:text-emerald-300 hover:bg-white/70 dark:hover:bg-slate-900/60'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5 shrink-0" />
                <span>{t(lang, 'joinCommittee')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('register');
                  setError('');
                  setInfoMsg('');
                }}
                className={`min-h-[42px] px-2 py-2 rounded-lg text-[11px] sm:text-xs font-bold inline-flex items-center justify-center gap-1 transition-colors ${
                  authMode === 'register'
                    ? 'bg-[#0B4F32] text-white shadow-xs'
                    : 'text-[#0B4F32] dark:text-emerald-300 hover:bg-white/70 dark:hover:bg-slate-900/60'
                }`}
              >
                <Building2 className="w-3.5 h-3.5 shrink-0" />
                <span>New Committee</span>
              </button>
            </div>

            {authMode === 'register' ? (
              <OwnerRegistrationWizard
                onBackToLogin={() => setAuthMode('login')}
                onRegistrationComplete={(u, c) => onLoginSuccess(u, c)}
              />
            ) : authMode === 'join' ? (
              <MemberSignupWizard
                onBackToLogin={(cid, uname) => {
                  setAuthMode('login');
                  setLoginType('member');
                  if (cid) setCommitteeIdInput(cid);
                  if (uname) setUsername(uname);
                  setPassword('');
                  setError('');
                }}
              />
            ) : (
              <>
            <div className="mb-5">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                {loginType === 'owner'
                  ? t(lang, 'ownerLogin')
                  : loginType === 'admin'
                  ? t(lang, 'adminLogin')
                  : t(lang, 'memberLogin')}
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                {loginType === 'owner'
                  ? 'Sign in with your Unique Owner ID & Password (or verified Google Account) to manage your isolated committee.'
                  : loginType === 'admin'
                  ? 'Authorized Primary, Secondary, or Committee Administrators.'
                  : 'Sign in with your unique Member ID & Password for read-only transparency.'}
              </p>
            </div>

            {/* 3-Role Tab Switcher: Owner | Admin | Member */}
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 mb-5">
              <button
                type="button"
                onClick={() => {
                  setLoginType('owner');
                  setRequiresTwoFactor(false);
                  setShowOwnerSetup(false);
                  setShowForgotEmail(false);
                  setUsername('');
                  setPassword('');
                  setError('');
                  setInfoMsg('');
                }}
                className={`min-h-[42px] px-2.5 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  loginType === 'owner'
                    ? 'bg-white dark:bg-[#192822] text-amber-700 dark:text-amber-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Crown className="w-4 h-4 shrink-0" />
                <span>Owner</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoginType('admin');
                  setRequiresTwoFactor(false);
                  setShowOwnerSetup(false);
                  setError('');
                  setInfoMsg('');
                }}
                className={`min-h-[42px] px-2.5 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  loginType === 'admin'
                    ? 'bg-white dark:bg-[#192822] text-[#0B4F32] dark:text-emerald-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>Admin</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setLoginType('member');
                  setRequiresTwoFactor(false);
                  setShowOwnerSetup(false);
                  setError('');
                  setInfoMsg('');
                }}
                className={`min-h-[42px] px-2.5 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  loginType === 'member'
                    ? 'bg-white dark:bg-[#192822] text-[#0B4F32] dark:text-emerald-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Users className="w-4 h-4 shrink-0" />
                <span>Member</span>
              </button>
            </div>

            {error && (
              <div className="mb-4 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 text-sm flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {infoMsg && (
              <div className="mb-4 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-200 text-sm flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{infoMsg}</span>
              </div>
            )}

            {loginType === 'owner' && showOwnerSetup ? (
              <form onSubmit={handleOwnerClaimOrReset} className="space-y-3.5 p-4 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-300/70 dark:border-amber-800/60">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-amber-900 dark:text-amber-200">
                    Setup Custom Owner ID / Reset Owner Password
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowOwnerSetup(false)}
                    className="text-xs font-semibold text-slate-600 dark:text-slate-400 underline"
                  >
                    Back to Login
                  </button>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Requires live verification with your Owner Google account via Firebase Authentication. Saves your manual login password to Firebase Auth &amp; your committee record.
                </p>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Committee ID (Optional — leave blank to auto-detect)
                  </label>
                  <input
                    type="text"
                    value={committeeIdInput}
                    onChange={(e) => setCommitteeIdInput(e.target.value.replace(/\s+/g, '').toUpperCase())}
                    placeholder="e.g. SGN or CMT-SGN-0001 (Optional)"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data uppercase"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Custom Owner Login ID (Optional)
                    </label>
                    <input
                      type="text"
                      value={setupUsername}
                      onChange={(e) => setSetupUsername(e.target.value)}
                      placeholder="Leave blank to keep existing ID"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Owner Display Name
                    </label>
                    <input
                      type="text"
                      value={setupFullName}
                      onChange={(e) => setSetupFullName(e.target.value)}
                      placeholder="Optional"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      New Password * (min 8 chars)
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={setupPassword}
                      onChange={(e) => setSetupPassword(e.target.value)}
                      placeholder="Strong password"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Confirm Password *
                    </label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={setupConfirmPassword}
                      onChange={(e) => setSetupConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Optional Verification PIN (4–8 digits, for branding unlock)
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={setupPin}
                    onChange={(e) => setSetupPin(e.target.value.replace(/\D/g, ''))}
                    placeholder="Optional 4–8 digit PIN"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data"
                  />
                </div>
                <button
                  type="submit"
                  disabled={googleLoading}
                  className="w-full min-h-[46px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] disabled:opacity-60 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2"
                >
                  <Cloud className="w-4 h-4" />
                  <span>{googleLoading ? 'Verifying Owner Google Account...' : 'Verify with Owner Google Account & Save'}</span>
                </button>
              </form>
            ) : (
              <>
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                      <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
                        Committee ID *{' '}
                        <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          (अनिवार्य / Required)
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setShowRecoverModal(true);
                          setRecoverTab('firebase');
                          setRecoverError('');
                          setRecoverMatches([]);
                          setRecoverSearched(false);
                          setLookupResult(null);
                        }}
                        className="text-xs font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                      >
                        <HelpCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>Forgot Committee ID? / ID भूल गए?</span>
                      </button>
                    </div>
                    <input
                      type="text"
                      required
                      value={committeeIdInput}
                      onChange={(e) => setCommitteeIdInput(e.target.value.replace(/\s+/g, '').toUpperCase())}
                      placeholder="e.g. SGNCR, AMANAT01, or CMT-SGN-0001"
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm font-data uppercase focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      {loginType === 'owner' ? 'Unique Owner ID or Email' : t(lang, 'usernameLabel')}
                    </label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder={
                        loginType === 'owner'
                          ? 'OWN-... or izharahmad46@gmail.com'
                          : loginType === 'admin'
                          ? 'Admin Email or Login ID (e.g. ADMIN-01)'
                          : 'Member ID or Email (e.g. M001)'
                      }
                      required
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm font-data focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      {t(lang, 'passwordLabel')}
                    </label>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        className="w-full min-h-[44px] px-3.5 py-2.5 pr-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-700 dark:text-slate-400"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {requiresTwoFactor && (
                    <div>
                      <label className="block text-sm font-medium text-amber-800 dark:text-amber-300 mb-1.5 flex items-center gap-1.5">
                        <KeyRound className="w-4 h-4" />
                        <span>{t(lang, 'otpLabel')}</span>
                      </label>
                      <input
                        type="text"
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value)}
                        placeholder="123456"
                        maxLength={6}
                        required
                        className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-amber-400 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-950/30 text-slate-900 dark:text-slate-100 font-data text-base tracking-widest focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading || googleLoading}
                    className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] disabled:opacity-60 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <Lock className="w-4 h-4" />
                    <span>{loading ? 'Signing in...' : t(lang, 'signIn')}</span>
                  </button>
                </form>

                {loginType === 'owner' ? (
                  <div className="mt-3 text-center">
                    <button
                      type="button"
                      onClick={() => {
                        setShowOwnerSetup(true);
                        setError('');
                      }}
                      className="text-xs font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline"
                    >
                      {ownerCredentialsClaimed
                        ? 'Forgot Owner Password? Reset via Firebase Google Verification'
                        : 'First time? Setup Custom Owner Login ID & Password'}
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2.5">
                    <div className="text-center">
                      <button
                        type="button"
                        onClick={() => {
                          setShowForgotEmail(!showForgotEmail);
                          setError('');
                          setInfoMsg('');
                        }}
                        className="text-xs font-semibold text-[#0B4F32] dark:text-emerald-400 hover:underline"
                      >
                        {showForgotEmail ? 'Hide Forgot Password' : 'Forgot Password? Send Reset Email (Firebase Auth)'}
                      </button>
                    </div>
                    {showForgotEmail && (
                      <form
                        onSubmit={handleForgotPasswordEmail}
                        className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2.5"
                      >
                        <p className="text-[11px] text-slate-600 dark:text-slate-400">
                          Enter your registered Firebase email to receive a secure password reset link, or ask the App Owner / Committee Admin to reset your Login ID password.
                        </p>
                        <div className="flex gap-2">
                          <input
                            type="email"
                            required
                            value={forgotEmail}
                            onChange={(e) => setForgotEmail(e.target.value)}
                            placeholder="registered-email@gmail.com"
                            className="flex-1 min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                          />
                          <button
                            type="submit"
                            disabled={sendingReset}
                            className="min-h-[38px] px-3.5 rounded-lg bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs font-semibold disabled:opacity-60 whitespace-nowrap"
                          >
                            {sendingReset ? 'Sending...' : 'Send Link'}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}

                <div className="my-4 flex items-center gap-3">
                  <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
                  <span className="text-[11px] font-medium text-slate-400 uppercase tracking-wider">or</span>
                  <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
                </div>

                <button
                  type="button"
                  disabled={loading || googleLoading}
                  onClick={handleGoogleSignIn}
                  className="w-full min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 text-slate-800 dark:text-slate-100 font-semibold text-sm inline-flex items-center justify-center gap-2.5 transition-colors"
                >
                  <Cloud className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400" />
                  <span>
                    {googleLoading
                      ? 'Connecting Firebase Account...'
                      : loginType === 'owner'
                      ? 'Sign In as Owner with Google (Firebase Auth)'
                      : 'Continue with Google (Firebase Cloud)'}
                  </span>
                </button>
              </>
            )}

            {/* Quick Demo Account Selector (Preserved unchanged for existing Admin/Member Demo Mode) */}
            {isDemoDataActive && loginType !== 'owner' && (
              <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2.5">
                  Demo Credentials (Click to fill — DEMO Mode)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => applyDemoAccount('admin', 'ADMIN-01', 'Admin@123')}
                    className="text-left px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-[#0B4F32] dark:hover:border-emerald-500 transition-colors"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Primary Admin (Sadar)</div>
                    <div className="text-xs font-data text-slate-500 dark:text-slate-400">CMT-SGN-0001 · ADMIN-01 / Admin@123</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDemoAccount('admin', 'ADMIN-02', 'Admin@123')}
                    className="text-left px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-[#0B4F32] dark:hover:border-emerald-500 transition-colors"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Secondary Admin (Sec.)</div>
                    <div className="text-xs font-data text-slate-500 dark:text-slate-400">CMT-SGN-0001 · ADMIN-02 / Admin@123</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDemoAccount('member', 'M001', 'Member@123')}
                    className="text-left px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-[#0B4F32] dark:hover:border-emerald-500 transition-colors"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Member (Read-Only)</div>
                    <div className="text-xs font-data text-slate-500 dark:text-slate-400">CMT-SGN-0001 · M001 / Member@123</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDemoAccount('member', 'M004', 'Member@123')}
                    className="text-left px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-[#0B4F32] dark:hover:border-emerald-500 transition-colors"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">Member M004 (Partial Due)</div>
                    <div className="text-xs font-data text-slate-500 dark:text-slate-400">CMT-SGN-0001 · M004 / Member@123</div>
                  </button>
                </div>
              </div>
            )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Forgot / Recover Committee ID Modal */}
      {showRecoverModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Recover Committee ID"
        >
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121D18]">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  Recover Committee ID / अपनी Committee ID खोजें
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Owner, Admin &amp; Member — सुरक्षित क्लाउड रिकवरी (Firebase Verified)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRecoverModal(false)}
                aria-label="Close modal"
                className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Recovery Method Switcher */}
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-900">
                <button
                  type="button"
                  onClick={() => {
                    setRecoverTab('firebase');
                    setRecoverError('');
                  }}
                  className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-semibold transition-colors ${
                    recoverTab === 'firebase'
                      ? 'bg-[#0B4F32] text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  1-Click Google / Firebase
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRecoverTab('lookup');
                    setRecoverError('');
                  }}
                  className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-semibold transition-colors ${
                    recoverTab === 'lookup'
                      ? 'bg-[#0B4F32] text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Email / Mobile Help
                </button>
              </div>

              {recoverError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{recoverError}</span>
                </div>
              )}

              {recoverTab === 'firebase' ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 space-y-3">
                    <div className="text-xs font-bold text-[#0B4F32] dark:text-emerald-300">
                      Recommended: Instant One-Click Google Verification
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      अपने रजिस्टर्ड Google अकाउंट से वेरिफाई करें — ऐप तुरंत Firebase Cloud से आपकी सटीक <strong>Committee ID</strong>, <strong>Committee Name</strong> और <strong>Login ID</strong> दिखा देगा।
                    </p>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Optional: Linked Mobile Number (for Member directory match)
                      </label>
                      <input
                        type="tel"
                        value={recoverPhoneOptional}
                        onChange={(e) => setRecoverPhoneOptional(e.target.value)}
                        placeholder="Optional 10-digit mobile number"
                        className="w-full min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-data"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={recoverLoading}
                      onClick={handleRecoverViaGoogle}
                      className="w-full min-h-[44px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] disabled:opacity-60 text-white font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <Cloud className="w-4 h-4" />
                      <span>
                        {recoverLoading
                          ? 'Searching Firebase Cloud...'
                          : 'Recover via Google Account (तुरंत खोजें)'}
                      </span>
                    </button>
                  </div>

                  {/* Secondary Firebase Email + Password Verification */}
                  <form
                    onSubmit={handleRecoverViaEmailPassword}
                    className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2.5"
                  >
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Or Verify with Registered Email / Owner ID &amp; Password
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={recoverEmailInput}
                        onChange={(e) => setRecoverEmailInput(e.target.value)}
                        placeholder="Owner ID or Email"
                        className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                      <input
                        type="password"
                        value={recoverPasswordInput}
                        onChange={(e) => setRecoverPasswordInput(e.target.value)}
                        placeholder="Password"
                        className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={recoverLoading}
                      className="w-full min-h-[38px] px-3 rounded-lg border border-[#0B4F32] dark:border-emerald-500 text-[#0B4F32] dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 font-semibold text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>Verify &amp; Find My Committee ID</span>
                    </button>
                  </form>

                  {/* Recovered Matches List */}
                  {recoverMatches.length > 0 && (
                    <div className="space-y-3 pt-1">
                      <div className="text-xs font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          {recoverMatches.length} Committee Account{recoverMatches.length > 1 ? 's' : ''} Found:
                        </span>
                      </div>
                      {recoverMatches.map((m, idx) => {
                        const key = `${m.committeeId}_${m.loginId}_${idx}`;
                        const mailSubject = encodeURIComponent(`AMANAT Committee ID: ${m.committeeId}`);
                        const mailBody = encodeURIComponent(
                          `AMANAT Committee Login Details:\nCommittee Name: ${m.committeeName}\nCommittee ID: ${m.committeeId}\nRole: ${m.role}\nLogin ID: ${m.loginId}\n\nKeep this safely for future login.`
                        );
                        return (
                          <div
                            key={key}
                            className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                                  {m.committeeName}
                                </div>
                                {m.village && (
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{m.village}</div>
                                )}
                              </div>
                              <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 text-[11px] font-bold uppercase">
                                {m.role.replace('_', ' ')}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                              <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                                  Committee ID
                                </div>
                                <div className="font-data text-sm font-bold text-[#0B4F32] dark:text-emerald-300 mt-0.5">
                                  {m.committeeId}
                                </div>
                              </div>
                              <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                                  Login ID / User ID
                                </div>
                                <div className="font-data text-xs font-semibold text-slate-800 dark:text-slate-200 mt-1 break-all">
                                  {m.loginId || m.fullName}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => handleAutoFillRecoveredCommittee(m)}
                                className="flex-1 min-h-[38px] px-3 rounded-lg bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Copy &amp; Auto-Fill Login</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCopyCommitteeId(m.committeeId, key)}
                                className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5"
                              >
                                {copiedIdKey === key ? (
                                  <>
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>Copy ID</span>
                                  </>
                                )}
                              </button>
                              <a
                                href={`mailto:${encodeURIComponent(m.email || '')}?subject=${mailSubject}&body=${mailBody}`}
                                className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5"
                              >
                                <Mail className="w-3.5 h-3.5" />
                                <span>Email</span>
                              </a>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {recoverSearched && recoverMatches.length === 0 && !recoverError && (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
                      No matching committees found for this Firebase account.
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <form onSubmit={handleRecoverLookupFallback} className="space-y-3">
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      अपना रजिस्टर्ड <strong>Email Address</strong> या <strong>10-अंकों का Mobile Number</strong> दर्ज करें। सुरक्षा के लिए हम आपके खाते की पुष्टि और कमिटी सदर / ओनर संपर्क विवरण दिखाएंगे।
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        value={lookupIdentifier}
                        onChange={(e) => setLookupIdentifier(e.target.value)}
                        placeholder="Email या 10-digit Mobile Number"
                        className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={recoverLoading}
                        className="min-h-[42px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs font-semibold disabled:opacity-60 whitespace-nowrap"
                      >
                        {recoverLoading ? 'Checking...' : 'Check'}
                      </button>
                    </div>
                  </form>

                  {lookupResult && (
                    <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-3">
                      <div className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                        {lookupResult.message}
                      </div>

                      {lookupResult.found && lookupResult.maskedCommitteeIdHint && (
                        <div className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 flex items-center justify-between gap-2">
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                              Matched Committee ({lookupResult.committeeName})
                            </div>
                            <div className="font-data text-sm font-bold text-[#0B4F32] dark:text-emerald-300 mt-0.5">
                              ID Hint: {lookupResult.maskedCommitteeIdHint}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setRecoverTab('firebase')}
                            className="px-3 py-1.5 rounded-lg bg-[#0B4F32] text-white text-xs font-semibold whitespace-nowrap"
                          >
                            Reveal via Google
                          </button>
                        </div>
                      )}

                      {lookupResult.hasEmail && lookupIdentifier.includes('@') && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await triggerFirebasePasswordResetEmail(lookupIdentifier.trim());
                              setInfoMsg(`Password/Account recovery email sent to ${lookupIdentifier.trim()}.`);
                            } catch (err: any) {
                              setRecoverError(err?.message || 'Unable to send recovery email.');
                            }
                          }}
                          className="w-full min-h-[38px] px-3 rounded-lg border border-[#0B4F32] dark:border-emerald-500 text-[#0B4F32] dark:text-emerald-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          <span>Send Firebase Recovery Email to {lookupIdentifier.trim()}</span>
                        </button>
                      )}

                      {/* Safe Fallback: Committee Sadar / Secretary / Owner Contact */}
                      {lookupResult.fallbackContact &&
                        (lookupResult.fallbackContact.sadarName ||
                          lookupResult.fallbackContact.secretaryName ||
                          lookupResult.fallbackContact.ownerName) && (
                          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                              Committee Admin / Sadar Contact (सहायता संपर्क)
                            </div>
                            {[
                              {
                                label: 'Sadar (सदर)',
                                name: lookupResult.fallbackContact.sadarName,
                                phone: lookupResult.fallbackContact.sadarPhone,
                              },
                              {
                                label: 'Secretary (सेक्रेटरी)',
                                name: lookupResult.fallbackContact.secretaryName,
                                phone: lookupResult.fallbackContact.secretaryPhone,
                              },
                              {
                                label: 'Committee Owner',
                                name: lookupResult.fallbackContact.ownerName,
                                phone: lookupResult.fallbackContact.ownerPhone,
                              },
                            ]
                              .filter((c) => c.name)
                              .map((c) => (
                                <div
                                  key={c.label}
                                  className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs"
                                >
                                  <div>
                                    <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300 uppercase">
                                      {c.label}
                                    </span>
                                    <div className="font-semibold text-slate-900 dark:text-slate-100">{c.name}</div>
                                    {c.phone && <div className="font-data text-slate-500">{c.phone}</div>}
                                  </div>
                                  {c.phone && (
                                    <div className="flex items-center gap-1.5">
                                      <a
                                        href={`tel:${c.phone.replace(/[^+\d]/g, '')}`}
                                        className="min-h-[34px] min-w-[34px] rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-[#0B4F32] dark:text-emerald-300 flex items-center justify-center"
                                        title="Call"
                                      >
                                        <Phone className="w-3.5 h-3.5" />
                                      </a>
                                      <a
                                        href={formatWhatsAppUrl(c.phone)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="min-h-[34px] min-w-[34px] rounded-lg bg-green-50 dark:bg-green-950/50 text-green-700 dark:text-green-300 flex items-center justify-center"
                                        title="WhatsApp"
                                      >
                                        <MessageCircle className="w-3.5 h-3.5" />
                                      </a>
                                    </div>
                                  )}
                                </div>
                              ))}
                          </div>
                        )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
