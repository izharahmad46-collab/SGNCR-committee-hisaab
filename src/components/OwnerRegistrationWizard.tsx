import React, { useEffect, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  Crown,
  Building2,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  Sparkles,
  Upload,
  X,
  ArrowRight,
  ArrowLeft,
  Copy,
  Check,
  Cloud,
  ShieldCheck,
  MapPin,
  Phone,
  KeyRound,
  Lock,
  Loader2,
  Hash,
} from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import {
  buildCommitteeLogoStoragePath,
  ensureFirebaseAuthSession,
  formatReadableFirestoreError,
  signInWithGoogle,
  uploadPermanentImageToFirebaseStorage,
} from '../firebase';
import {
  COMMITTEE_ID_TAKEN_MESSAGE,
  checkCommitteeIdAvailabilityInFirestore,
  ensureFirebaseUserProfile,
  isFirebaseTenantAuthenticated,
  registerCommitteeInFirestore,
  saveLastCommitteeMetaForUid,
  validateCustomCommitteeId,
} from '../lib/firestoreSync';
import type { AuthUser, CommitteeProfile } from '../types';
import { COMMITTEE_LOGO_URL } from '../i18n/translations';

interface OwnerRegistrationWizardProps {
  onBackToLogin: () => void;
  onRegistrationComplete: (user: AuthUser, committee: CommitteeProfile) => void;
}

export const OwnerRegistrationWizard: React.FC<OwnerRegistrationWizardProps> = ({
  onBackToLogin,
  onRegistrationComplete,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Owner Registration fields
  const [ownerName, setOwnerName] = useState('');
  const [ownerMobile, setOwnerMobile] = useState('');
  const [ownerUniqueId, setOwnerUniqueId] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [suggestingId, setSuggestingId] = useState(false);

  // Optional Firebase Auth link during registration
  const [linkedFbUser, setLinkedFbUser] = useState<FirebaseUser | null>(null);
  const [linkedIdToken, setLinkedIdToken] = useState<string>('');
  const [linkingGoogle, setLinkingGoogle] = useState(false);

  // Step 2: Committee Details fields
  const [customCommitteeId, setCustomCommitteeId] = useState('');
  const [committeeIdCheck, setCommitteeIdCheck] = useState<{
    state: 'idle' | 'checking' | 'available' | 'taken' | 'invalid';
    message: string;
    normalizedId: string;
  }>({ state: 'idle', message: '', normalizedId: '' });
  const [committeeName, setCommitteeName] = useState('');
  const [village, setVillage] = useState('');
  const [address, setAddress] = useState('');
  const [logoDataUrl, setLogoDataUrl] = useState<string>('');
  const [logoFileName, setLogoFileName] = useState<string>('');

  // Step 3: Registered Result
  const [registeredUser, setRegisteredUser] = useState<AuthUser | null>(null);
  const [registeredCommittee, setRegisteredCommittee] = useState<CommitteeProfile | null>(null);
  const [firestoreSynced, setFirestoreSynced] = useState(false);
  const [syncingFirestore, setSyncingFirestore] = useState(false);
  const [copiedField, setCopiedField] = useState<'committee' | 'owner' | null>(null);

  // Shared UI status
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  // Live debounced availability check for Custom Committee ID (checks Server Registry + Firebase Firestore)
  useEffect(() => {
    const raw = customCommitteeId;
    if (!raw.trim()) {
      setCommitteeIdCheck({ state: 'idle', message: '', normalizedId: '' });
      return;
    }
    const localValidation = validateCustomCommitteeId(raw);
    if (!localValidation.valid) {
      setCommitteeIdCheck({
        state: 'invalid',
        message: localValidation.error || 'अमान्य Committee ID फॉर्मेट।',
        normalizedId: localValidation.normalizedId,
      });
      return;
    }

    let cancelled = false;
    setCommitteeIdCheck({
      state: 'checking',
      message: 'उपलब्धता जांच रहे हैं... (Checking availability...)',
      normalizedId: localValidation.normalizedId,
    });

    const timer = window.setTimeout(async () => {
      try {
        const [serverRes, firestoreRes] = await Promise.all([
          apiRequest<{
            available: boolean;
            valid: boolean;
            normalizedId: string;
            status: string;
            error?: string;
          }>(`/api/committees/check-committee-id?committeeId=${encodeURIComponent(localValidation.normalizedId)}`, {
            skipAuth: true,
          }).catch(() => null),
          checkCommitteeIdAvailabilityInFirestore(localValidation.normalizedId).catch(() => null),
        ]);
        if (cancelled) return;

        if ((serverRes && !serverRes.available) || (firestoreRes && !firestoreRes.available)) {
          setCommitteeIdCheck({
            state: 'taken',
            message: serverRes?.error || firestoreRes?.error || COMMITTEE_ID_TAKEN_MESSAGE,
            normalizedId: localValidation.normalizedId,
          });
          return;
        }
        setCommitteeIdCheck({
          state: 'available',
          message: `"${localValidation.normalizedId}" उपलब्ध है — यह ID केवल आपकी कमिटी के लिए रिज़र्व होगी।`,
          normalizedId: localValidation.normalizedId,
        });
      } catch {
        if (!cancelled) {
          setCommitteeIdCheck({
            state: 'idle',
            message: '',
            normalizedId: localValidation.normalizedId,
          });
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customCommitteeId]);

  async function handleSuggestOwnerId() {
    setError('');
    setSuggestingId(true);
    try {
      const q = ownerName.trim() ? `?name=${encodeURIComponent(ownerName.trim())}` : '';
      const res = await apiRequest<{ suggestedOwnerId?: string; ownerUniqueId?: string }>(
        `/api/committees/suggest-owner-id${q}`,
        { skipAuth: true }
      );
      const id = res.suggestedOwnerId || res.ownerUniqueId;
      if (id) {
        setOwnerUniqueId(id);
      }
    } catch (err: any) {
      setError(err?.message || 'Could not generate Owner ID right now.');
    } finally {
      setSuggestingId(false);
    }
  }

  async function handleLinkGoogleStep1() {
    setError('');
    setInfoMsg('');
    setLinkingGoogle(true);
    try {
      const fbUser = await signInWithGoogle();
      if (!fbUser.emailVerified) {
        throw new Error('Please use a verified Google account.');
      }
      await ensureFirebaseUserProfile(fbUser, ownerUniqueId.trim() || undefined);
      const idToken = await fbUser.getIdToken(true);
      setLinkedFbUser(fbUser);
      setLinkedIdToken(idToken);
      if (fbUser.email) setOwnerEmail(fbUser.email);
      if (!ownerName.trim() && fbUser.displayName) setOwnerName(fbUser.displayName);
      setInfoMsg(`Google account (${fbUser.email}) verified & ready to lock your single-owner committee in Firebase.`);
    } catch (err: any) {
      const msg = err?.message || 'Google verification failed.';
      if (!msg.toLowerCase().includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setLinkingGoogle(false);
    }
  }

  function handleContinueToStep2(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setInfoMsg('');

    const cleanName = ownerName.trim();
    const cleanMobile = ownerMobile.replace(/[^\d+]/g, '');
    const digitsOnly = cleanMobile.replace(/\D/g, '');
    const cleanOwnerId = ownerUniqueId.trim().toUpperCase();

    if (cleanName.length < 2) {
      setError('Owner full name must be at least 2 characters.');
      return;
    }
    if (digitsOnly.length < 10 || digitsOnly.length > 15) {
      setError('Please enter a valid 10 to 15 digit Mobile Number.');
      return;
    }
    if (!/^[A-Z0-9][A-Z0-9._-]{3,47}$/.test(cleanOwnerId)) {
      setError('Unique Owner ID must be 4–48 characters (letters, numbers, ".", "_", or "-"). Click Auto-Generate for an instant ID.');
      return;
    }
    if (password.length < 8) {
      setError('Secure password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Password and Confirm Password do not match.');
      return;
    }

    setOwnerUniqueId(cleanOwnerId);
    setStep(2);
  }

  function handleLogoFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    setError('');
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(file.type)) {
      setError('Committee logo must be a PNG, JPG, or WebP image.');
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setError('Logo image must be under 3 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setLogoDataUrl(String(reader.result || ''));
      setLogoFileName(file.name);
    };
    reader.onerror = () => setError('Failed to read the selected logo image.');
    reader.readAsDataURL(file);
  }

  async function handleFinalRegister(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setInfoMsg('');

    const cleanCommitteeName = committeeName.trim();
    const cleanVillage = village.trim();
    const cleanAddress = address.trim();
    const rawCustomId = customCommitteeId.trim();

    if (rawCustomId) {
      const idCheck = validateCustomCommitteeId(rawCustomId);
      if (!idCheck.valid) {
        setError(idCheck.error || 'अमान्य Custom Committee ID।');
        return;
      }
      if (committeeIdCheck.state === 'taken') {
        setError(COMMITTEE_ID_TAKEN_MESSAGE);
        return;
      }
    }

    if (cleanCommitteeName.length < 3) {
      setError('Committee Name must be at least 3 characters.');
      return;
    }
    if (cleanVillage.length < 2) {
      setError('Village / Town name is required.');
      return;
    }
    if (cleanAddress.length < 4) {
      setError('Complete Committee Address is required.');
      return;
    }

    setSubmitting(true);
    try {
      let validatedCustomId: string | undefined;
      if (rawCustomId) {
        const normalizedCustom = rawCustomId.toUpperCase();
        const fsCheck = await checkCommitteeIdAvailabilityInFirestore(normalizedCustom);
        if (!fsCheck.available) {
          setCommitteeIdCheck({
            state: 'taken',
            message: fsCheck.error || COMMITTEE_ID_TAKEN_MESSAGE,
            normalizedId: normalizedCustom,
          });
          setError(fsCheck.error || COMMITTEE_ID_TAKEN_MESSAGE);
          setSubmitting(false);
          return;
        }
        validatedCustomId = normalizedCustom;
      }

      let activeFbUser: FirebaseUser | null = linkedFbUser;
      let freshToken = linkedIdToken;
      let firebaseAuthFailureMsg = '';
      if (activeFbUser) {
        try {
          freshToken = await activeFbUser.getIdToken(true);
        } catch {
          // fallback to existing token
        }
      } else {
        // Sign into Firebase Authentication FIRST (Email/Password -> Anonymous fallback)
        // so request.auth != null before writing /committees/{committeeId} to Firestore.
        const ensuredAuth = await ensureFirebaseAuthSession({
          mode: 'register',
          loginId: ownerUniqueId.trim().toUpperCase(),
          email: ownerEmail.trim() || undefined,
          password,
          fullName: ownerName.trim(),
          emitErrorOnFailure: true,
        });
        if (ensuredAuth.user) {
          activeFbUser = ensuredAuth.user;
          freshToken = ensuredAuth.idToken || '';
          setLinkedFbUser(ensuredAuth.user);
          setLinkedIdToken(freshToken);
        } else {
          firebaseAuthFailureMsg =
            ensuredAuth.errorMessage ||
            '[unauthenticated] Firebase Authentication failed. Enable Email/Password or Anonymous Auth in Firebase Console or click Link Google Account.';
        }
      }

      // Upload custom committee logo permanently to Firebase Storage BEFORE saving to DB/Firestore
      // (never rely on ephemeral Render disk /api/uploads/ or temporary browser blobs).
      let uploadedLogoUrl: string | undefined;
      let uploadedLogoStoragePath: string | undefined;
      if (logoDataUrl) {
        if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
          throw new Error(
            firebaseAuthFailureMsg ||
              '[unauthenticated] Cannot upload committee logo permanently to Firebase Storage because Firebase Auth is not signed in. Please link Google or enable Email/Password & Anonymous Auth.'
          );
        }
        const logoFolderKey = validatedCustomId || `PENDING_${ownerUniqueId.trim().toUpperCase()}`;
        const storagePath = buildCommitteeLogoStoragePath(logoFolderKey, logoDataUrl);
        const uploadedLogo = await uploadPermanentImageToFirebaseStorage({
          fileOrDataUrl: logoDataUrl,
          storagePath,
        });
        uploadedLogoUrl = uploadedLogo.downloadUrl;
        uploadedLogoStoragePath = uploadedLogo.storagePath;
      }

      const res = await apiRequest<{
        ok: boolean;
        token: string;
        user: AuthUser;
        committee: CommitteeProfile;
      }>('/api/committees/register-owner', {
        method: 'POST',
        skipAuth: true,
        body: {
          customCommitteeId: validatedCustomId,
          ownerName: ownerName.trim(),
          ownerMobile: ownerMobile.trim(),
          ownerUniqueId: ownerUniqueId.trim().toUpperCase(),
          password,
          ownerEmail: ownerEmail.trim() || undefined,
          firebaseIdToken: freshToken || undefined,
          committeeName: cleanCommitteeName,
          village: cleanVillage,
          address: cleanAddress,
          logoUrl: uploadedLogoUrl || undefined,
          logoStoragePath: uploadedLogoStoragePath || undefined,
        },
      });

      if (!res.token || !res.user || !res.committee) {
        throw new Error('Registration response was incomplete. Please try again.');
      }

      setAuthToken(res.token);
      setRegisteredUser(res.user);
      setRegisteredCommittee(res.committee);

      // Force direct Firestore write (/committees/{committeeId} + owner_lock + settings + audit_logs)
      // and surface any exact Firebase error loudly instead of swallowing it silently!
      if (activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)) {
        saveLastCommitteeMetaForUid(activeFbUser.uid, res.committee);
        try {
          await registerCommitteeInFirestore(res.committee, activeFbUser);
          setFirestoreSynced(true);
        } catch (fsErr) {
          setFirestoreSynced(false);
          setError(
            `Committee created locally, but Firebase Firestore write failed: ${formatReadableFirestoreError(
              fsErr,
              `committees/${res.committee.storageCommitteeId || res.committee.committeeId}`
            )}`
          );
        }
      } else {
        setFirestoreSynced(false);
        setError(
          firebaseAuthFailureMsg ||
            '[unauthenticated] Could not write committee to Firebase Firestore because Firebase Auth is not signed in. Please link Google or enable Email/Password & Anonymous Auth.'
        );
      }

      setStep(3);
    } catch (err: any) {
      setError(err?.message || 'Committee registration failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStep3LinkAndSyncFirebase() {
    if (!registeredCommittee) return;
    setError('');
    setInfoMsg('');
    setSyncingFirestore(true);
    try {
      const fbUser = linkedFbUser?.emailVerified ? linkedFbUser : await signInWithGoogle();
      if (!fbUser.emailVerified) {
        throw new Error('Verified Google account is required for Firebase Firestore cloud sync.');
      }
      await ensureFirebaseUserProfile(fbUser, registeredCommittee.ownerUniqueId);
      const idToken = await fbUser.getIdToken(true);

      const linkRes = await apiRequest<{ ok: boolean; committee: CommitteeProfile }>(
        '/api/committees/current/link-firebase',
        {
          method: 'POST',
          body: { idToken },
        }
      );

      const updatedCommittee = linkRes.committee || registeredCommittee;
      setRegisteredCommittee(updatedCommittee);
      setLinkedFbUser(fbUser);

      await registerCommitteeInFirestore(updatedCommittee, fbUser);
      setFirestoreSynced(true);
      setInfoMsg('Committee identity & immutable Single-Owner Lock are now synced to Firebase Cloud Firestore.');
    } catch (err: any) {
      const msg = err?.message || 'Failed to sync with Firebase Firestore.';
      if (!msg.toLowerCase().includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setSyncingFirestore(false);
    }
  }

  function handleCopy(value: string, field: 'committee' | 'owner') {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(value);
    }
    setCopiedField(field);
    setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 2000);
  }

  return (
    <div className="space-y-4">
      {/* Header & Stepper */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0B4F32] dark:text-emerald-400">
            <Crown className="w-3.5 h-3.5" />
            <span>Create New Committee · Single Owner Setup</span>
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
            {step === 1
              ? 'Step 1: Owner Registration'
              : step === 2
              ? 'Step 2: Committee Details'
              : 'Step 3: Unique Committee ID Generated'}
          </h2>
        </div>
        {step < 3 && (
          <button
            type="button"
            onClick={onBackToLogin}
            className="text-xs font-semibold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 underline shrink-0"
          >
            Back to Login
          </button>
        )}
      </div>

      {/* 3-Step Visual Progress Bar */}
      <div className="grid grid-cols-3 gap-2">
        {[
          { num: 1, label: 'Owner Details' },
          { num: 2, label: 'Committee Info' },
          { num: 3, label: 'Committee ID' },
        ].map((s) => {
          const done = step > s.num;
          const active = step === s.num;
          return (
            <div
              key={s.num}
              className={`px-2.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-colors ${
                active
                  ? 'border-[#0B4F32] bg-emerald-50/80 dark:bg-emerald-950/40 text-[#0B4F32] dark:text-emerald-300'
                  : done
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 text-emerald-700 dark:text-emerald-400'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-500 dark:text-slate-400'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                  active || done
                    ? 'bg-[#0B4F32] text-white'
                    : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                }`}
              >
                {done ? <Check className="w-3 h-3" /> : s.num}
              </span>
              <span className="truncate">{s.label}</span>
            </div>
          );
        })}
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 text-xs sm:text-sm flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {infoMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-200 text-xs sm:text-sm flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{infoMsg}</span>
        </div>
      )}

      {/* STEP 1: OWNER REGISTRATION */}
      {step === 1 && (
        <form onSubmit={handleContinueToStep2} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Owner Full Name *
              </label>
              <input
                type="text"
                required
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="e.g. Haji Mohammad Tariq"
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Mobile Number *
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="tel"
                  required
                  value={ownerMobile}
                  onChange={(e) => setOwnerMobile(e.target.value)}
                  placeholder="10-digit mobile (e.g. 9876543210)"
                  className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
                />
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Unique Owner ID * (Used for Owner Login)
              </label>
              <button
                type="button"
                disabled={suggestingId}
                onClick={handleSuggestOwnerId}
                className="text-[11px] font-bold text-[#0B4F32] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{suggestingId ? 'Generating...' : 'Auto-Generate Unique ID'}</span>
              </button>
            </div>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                required
                value={ownerUniqueId}
                onChange={(e) => setOwnerUniqueId(e.target.value.toUpperCase())}
                placeholder="e.g. OWN-TARIQ-4821"
                className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-data uppercase text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Secure Password * (min 8 chars)
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create strong password"
                  className="w-full min-h-[42px] px-3 pr-10 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-500"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Confirm Password *
              </label>
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
              />
            </div>
          </div>

          {/* Optional Firebase Auth Verification */}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-[#0B4F32] dark:text-emerald-400" />
                <span>Firebase Auth Google Link (Optional — Recommended for Cloud Sync)</span>
              </div>
              {linkedFbUser && (
                <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                  Verified
                </span>
              )}
            </div>
            {linkedFbUser ? (
              <div className="text-xs text-emerald-800 dark:text-emerald-300 font-data">
                Linked Google Email: {linkedFbUser.email}
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="email"
                  value={ownerEmail}
                  onChange={(e) => setOwnerEmail(e.target.value)}
                  placeholder="Optional Email (e.g. owner@gmail.com)"
                  className="flex-1 min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
                <button
                  type="button"
                  disabled={linkingGoogle}
                  onClick={handleLinkGoogleStep1}
                  className="min-h-[38px] px-3 rounded-lg border border-[#0B4F32]/40 dark:border-emerald-700 bg-white dark:bg-[#121D18] hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-[#0B4F32] dark:text-emerald-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  <span>{linkingGoogle ? 'Verifying...' : 'Verify Google Now'}</span>
                </button>
              </div>
            )}
          </div>

          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 shrink-0 text-[#0B4F32] dark:text-emerald-400" />
            <span>Password is encrypted with bcrypt hashing on the server — never stored in plain text.</span>
          </div>

          <button
            type="submit"
            className="w-full min-h-[46px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
          >
            <span>Continue to Committee Details</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      )}

      {/* STEP 2: COMMITTEE DETAILS */}
      {step === 2 && (
        <form onSubmit={handleFinalRegister} className="space-y-3.5">
          {/* Custom Committee ID Picker */}
          <div className="p-3.5 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900/60 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-xs font-bold text-slate-800 dark:text-slate-200">
                Custom Committee ID <span className="font-normal text-slate-500 dark:text-slate-400">(अपनी पसंद की आसान ID चुनें)</span>
              </label>
              {customCommitteeId.trim() && (
                <button
                  type="button"
                  onClick={() => setCustomCommitteeId('')}
                  className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 underline"
                >
                  Auto ID Use करें
                </button>
              )}
            </div>
            <div className="relative">
              <Hash className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                maxLength={24}
                value={customCommitteeId}
                onChange={(e) => setCustomCommitteeId(e.target.value.toUpperCase())}
                placeholder="e.g. SGNCR, RAGDIIH, AMANAT01 (या खाली छोड़ें)"
                className={`w-full min-h-[42px] pl-9 pr-10 rounded-xl border bg-white dark:bg-slate-900 text-sm font-data uppercase text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 ${
                  committeeIdCheck.state === 'taken' || committeeIdCheck.state === 'invalid'
                    ? 'border-red-400 dark:border-red-700 focus:ring-red-500'
                    : committeeIdCheck.state === 'available'
                    ? 'border-emerald-500 dark:border-emerald-600 focus:ring-[#0B4F32]'
                    : 'border-slate-300 dark:border-slate-700 focus:ring-[#0B4F32]'
                }`}
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2">
                {committeeIdCheck.state === 'checking' && (
                  <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                )}
                {committeeIdCheck.state === 'available' && (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                )}
                {(committeeIdCheck.state === 'taken' || committeeIdCheck.state === 'invalid') && (
                  <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400" />
                )}
              </div>
            </div>
            {committeeIdCheck.message ? (
              <p
                className={`text-xs font-medium ${
                  committeeIdCheck.state === 'available'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : committeeIdCheck.state === 'checking'
                    ? 'text-slate-500 dark:text-slate-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {committeeIdCheck.message}
              </p>
            ) : (
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                केवल अंग्रेज़ी अक्षर (A-Z) और नंबर (0-9), बिना स्पेस (3–24 अक्षर)। खाली छोड़ने पर सिस्टम यूनिक ID बनाएगा।
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Committee Name *
            </label>
            <div className="relative">
              <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                required
                value={committeeName}
                onChange={(e) => setCommitteeName(e.target.value)}
                placeholder="e.g. Jama Masjid & Madarsa Committee, Rampur"
                className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Village / Town *
            </label>
            <div className="relative">
              <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                required
                value={village}
                onChange={(e) => setVillage(e.target.value)}
                placeholder="e.g. Rampur, Block Sadar"
                className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Complete Address * (Post, District, State, PIN)
            </label>
            <textarea
              rows={2}
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="e.g. At Rampur, PO Sadar, District Hazaribagh, Jharkhand - 825301"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
            />
          </div>

          {/* Committee Logo Upload */}
          <div className="p-3.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50">
            <div className="flex items-center gap-3.5">
              <div className="w-14 h-14 rounded-full bg-white border border-slate-200 dark:border-slate-700 p-1 flex items-center justify-center shrink-0 overflow-hidden">
                <img
                  src={logoDataUrl || COMMITTEE_LOGO_URL}
                  alt="Committee Logo Preview"
                  className="w-full h-full object-contain rounded-full"
                />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Committee Logo (Optional — PNG, JPG, WebP under 3 MB)
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {logoFileName || 'Default committee emblem will be used until you upload a custom logo.'}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#121D18] border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload Logo</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={handleLogoFileChange}
                      className="hidden"
                    />
                  </label>
                  {logoDataUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setLogoDataUrl('');
                        setLogoFileName('');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 text-xs text-emerald-900 dark:text-emerald-200 space-y-1">
            <div className="font-bold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Dedicated Isolated Committee Database & Single-Owner Lock</span>
            </div>
            <p className="text-[11px] leading-relaxed text-emerald-800/90 dark:text-emerald-300/90">
              Registering generates a globally Unique Committee ID, provisions your completely separate zero-balance committee workspace, and permanently locks you ({ownerUniqueId}) as the sole authorized Owner.
            </p>
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                setError('');
                setStep(1);
              }}
              className="min-h-[46px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-semibold inline-flex items-center gap-1.5"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] disabled:opacity-60 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Crown className="w-4 h-4" />
              <span>{submitting ? 'Creating Isolated Committee...' : 'Create Committee & Generate Unique ID'}</span>
            </button>
          </div>
        </form>
      )}

      {/* STEP 3: UNIQUE COMMITTEE ID GENERATED */}
      {step === 3 && registeredCommittee && registeredUser && (
        <div className="space-y-4">
          <div className="p-4 sm:p-5 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800 space-y-4">
            <div className="flex items-center gap-3.5">
              <div className="w-14 h-14 rounded-full bg-white border border-emerald-200 p-1 flex items-center justify-center shrink-0 overflow-hidden">
                <img
                  src={registeredCommittee.logoUrl || COMMITTEE_LOGO_URL}
                  alt={registeredCommittee.committeeName}
                  className="w-full h-full object-contain rounded-full"
                />
              </div>
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Committee Workspace Created & Isolated</span>
                </div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 truncate">
                  {registeredCommittee.committeeName}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                  {registeredCommittee.village} · {registeredCommittee.address}
                </p>
              </div>
            </div>

            {/* Prominent ID Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-white dark:bg-[#121D18] border border-emerald-200 dark:border-emerald-800/70">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Unique Committee ID
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="text-sm sm:text-base font-bold font-data text-[#0B4F32] dark:text-emerald-400">
                    {registeredCommittee.committeeId}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(registeredCommittee.committeeId, 'committee')}
                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    title="Copy Unique Committee ID"
                  >
                    {copiedField === 'committee' ? (
                      <Check className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-white dark:bg-[#121D18] border border-emerald-200 dark:border-emerald-800/70">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Sole Owner Login ID (1 / 1 Locked)
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="text-sm sm:text-base font-bold font-data text-amber-700 dark:text-amber-300">
                    {registeredCommittee.ownerUniqueId}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy(registeredCommittee.ownerUniqueId, 'owner')}
                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                    title="Copy Unique Owner ID"
                  >
                    {copiedField === 'owner' ? (
                      <Check className="w-4 h-4 text-emerald-600" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="text-xs text-slate-700 dark:text-slate-300">
              Save your <strong>Unique Committee ID</strong> and <strong>Owner Login ID</strong> safely. Only you can control this committee&apos;s workspace.
            </div>
          </div>

          {/* Firebase Cloud Sync Status / Action */}
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs space-y-0.5">
              <div className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                <Cloud className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400" />
                <span>
                  {firestoreSynced
                    ? 'Synced to Firebase Cloud Firestore (Owner Lock Active)'
                    : 'Optional: Link Google & Lock Committee in Firebase Firestore'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {firestoreSynced
                  ? `Protected document /committees/${registeredCommittee.committeeId} created under your verified Firebase UID.`
                  : 'Connect your verified Google account to mirror your Committee ID and immutable Single-Owner Lock to Cloud Firestore.'}
              </p>
            </div>
            {!firestoreSynced && (
              <button
                type="button"
                disabled={syncingFirestore}
                onClick={handleStep3LinkAndSyncFirebase}
                className="min-h-[38px] px-3.5 rounded-lg bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Cloud className="w-3.5 h-3.5" />
                <span>{syncingFirestore ? 'Syncing...' : 'Link & Sync Firebase'}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => onRegistrationComplete(registeredUser, registeredCommittee)}
            className="w-full min-h-[48px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] text-white font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors shadow-xs"
          >
            <span>Open Owner Dashboard</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
};
