import React, { useEffect, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Hash,
  KeyRound,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { auth, signInWithGoogle } from '../firebase';
import {
  COMMITTEE_ID_TAKEN_MESSAGE,
  checkCommitteeIdAvailabilityInFirestore,
  isFirebaseTenantAuthenticated,
  renameCommitteeIdInFirestore,
  saveLastCommitteeMetaForUid,
  validateCustomCommitteeId,
} from '../lib/firestoreSync';
import type { AuthUser, CommitteeProfile } from '../types';

interface CommitteeIdManagerCardProps {
  user: AuthUser;
  committee: CommitteeProfile | null;
  firebaseUser: FirebaseUser | null;
  onCommitteeUpdated?: (updated: CommitteeProfile) => void;
  onUserUpdated?: (updated: AuthUser) => void;
  onRefresh?: () => Promise<void> | void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export const CommitteeIdManagerCard: React.FC<CommitteeIdManagerCardProps> = ({
  user,
  committee,
  firebaseUser,
  onCommitteeUpdated,
  onUserUpdated,
  onRefresh,
  onNotify,
}) => {
  const currentCommitteeId = (committee?.committeeId || user.committeeId || 'CMT-SGN-0001').toUpperCase();

  const [newCommitteeId, setNewCommitteeId] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [availability, setAvailability] = useState<{
    state: 'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'same';
    message: string;
    normalizedId: string;
  }>({ state: 'idle', message: '', normalizedId: '' });

  useEffect(() => {
    const raw = newCommitteeId;
    if (!raw.trim()) {
      setAvailability({ state: 'idle', message: '', normalizedId: '' });
      return;
    }

    const local = validateCustomCommitteeId(raw);
    if (!local.valid) {
      setAvailability({
        state: 'invalid',
        message: local.error || 'अमान्य Committee ID फॉर्मेट।',
        normalizedId: local.normalizedId,
      });
      return;
    }
    if (local.normalizedId === currentCommitteeId) {
      setAvailability({
        state: 'same',
        message: 'यह पहले से आपकी वर्तमान Committee ID है। कोई दूसरी नई ID लिखें।',
        normalizedId: local.normalizedId,
      });
      return;
    }

    let cancelled = false;
    setAvailability({
      state: 'checking',
      message: 'उपलब्धता जांच रहे हैं... (Checking availability...)',
      normalizedId: local.normalizedId,
    });

    const timer = window.setTimeout(async () => {
      try {
        const [serverRes, firestoreRes] = await Promise.all([
          apiRequest<{
            available: boolean;
            valid: boolean;
            normalizedId: string;
            error?: string;
          }>(`/api/committees/check-committee-id?committeeId=${encodeURIComponent(local.normalizedId)}`, {
            skipAuth: true,
          }).catch(() => null),
          checkCommitteeIdAvailabilityInFirestore(local.normalizedId).catch(() => null),
        ]);
        if (cancelled) return;

        if ((serverRes && !serverRes.available) || (firestoreRes && !firestoreRes.available)) {
          setAvailability({
            state: 'taken',
            message: serverRes?.error || firestoreRes?.error || COMMITTEE_ID_TAKEN_MESSAGE,
            normalizedId: local.normalizedId,
          });
          return;
        }
        setAvailability({
          state: 'available',
          message: `"${local.normalizedId}" उपलब्ध है! आप इसे अपनी नई Committee ID बना सकते हैं।`,
          normalizedId: local.normalizedId,
        });
      } catch {
        if (!cancelled) {
          setAvailability({ state: 'idle', message: '', normalizedId: local.normalizedId });
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [newCommitteeId, currentCommitteeId]);

  async function executeRename(useGooglePopup: boolean) {
    setError('');
    setSuccessMsg('');

    const validation = validateCustomCommitteeId(newCommitteeId);
    if (!validation.valid) {
      setError(validation.error || 'अमान्य Committee ID।');
      return;
    }
    const targetNewId = validation.normalizedId;
    if (targetNewId === currentCommitteeId) {
      setError('नई Committee ID पुरानी Committee ID से अलग होनी चाहिए।');
      return;
    }
    if (availability.state === 'taken') {
      setError(COMMITTEE_ID_TAKEN_MESSAGE);
      return;
    }

    setSaving(true);
    try {
      // Double-check global Firestore uniqueness before mutating
      const fsCheck = await checkCommitteeIdAvailabilityInFirestore(targetNewId);
      if (!fsCheck.available) {
        setAvailability({
          state: 'taken',
          message: fsCheck.error || COMMITTEE_ID_TAKEN_MESSAGE,
          normalizedId: targetNewId,
        });
        setError(fsCheck.error || COMMITTEE_ID_TAKEN_MESSAGE);
        setSaving(false);
        return;
      }

      let activeFbUser: FirebaseUser | null = firebaseUser || auth.currentUser;
      let fbToken: string | undefined;

      if (useGooglePopup) {
        activeFbUser = await signInWithGoogle();
        fbToken = await activeFbUser.getIdToken(true);
      } else if (!currentPassword.trim() && activeFbUser) {
        try {
          fbToken = await activeFbUser.getIdToken(true);
        } catch {
          fbToken = undefined;
        }
      } else if (activeFbUser) {
        try {
          fbToken = await activeFbUser.getIdToken(false);
        } catch {
          fbToken = undefined;
        }
      }

      if (!currentPassword.trim() && !fbToken) {
        setError('Committee ID बदलने के लिए अपना Owner Password दर्ज करें या "Google से Verify करें" बटन दबाएं।');
        setSaving(false);
        return;
      }

      const res = await apiRequest<{
        ok: boolean;
        oldCommitteeId: string;
        committee: CommitteeProfile;
        user: AuthUser;
      }>('/api/committees/current/committee-id', {
        method: 'PUT',
        skipCloudCommit: true,
        body: {
          newCommitteeId: targetNewId,
          currentPassword: currentPassword.trim() || undefined,
          firebaseIdToken: fbToken,
        },
      });

      if (activeFbUser && isFirebaseTenantAuthenticated(activeFbUser)) {
        await renameCommitteeIdInFirestore({
          oldCommitteeId: res.oldCommitteeId || currentCommitteeId,
          newCommitteeId: res.committee.committeeId,
          storageCommitteeId: res.committee.storageCommitteeId || committee?.storageCommitteeId || currentCommitteeId,
          isLegacy: res.committee.isLegacy,
          fbUser: activeFbUser,
        }).catch(() => {});
        saveLastCommitteeMetaForUid(activeFbUser.uid, res.committee);
      }

      if (res.committee && onCommitteeUpdated) {
        onCommitteeUpdated(res.committee);
      }
      if (res.user && onUserUpdated) {
        onUserUpdated(res.user);
      }
      if (onRefresh) {
        await onRefresh();
      }

      const msg = `Committee ID सफलतापूर्वक "${res.oldCommitteeId}" से बदलकर "${res.committee.committeeId}" कर दी गई है। पुराना पूरा डेटा 100% सुरक्षित है।`;
      setSuccessMsg(msg);
      onNotify(msg, 'success');
      setNewCommitteeId('');
      setCurrentPassword('');
      setAvailability({ state: 'idle', message: '', normalizedId: '' });
    } catch (err: any) {
      const msg = err?.message || 'Committee ID अपडेट करने में समस्या आई।';
      if (!msg.toLowerCase().includes('popup-closed-by-user')) {
        setError(msg);
        onNotify(msg, 'error');
      }
    } finally {
      setSaving(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void executeRename(false);
  }

  function handleCopyCurrent() {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(currentCommitteeId);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="bg-white dark:bg-[#121D18] rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Hash className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400" />
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Committee ID Management (कमिटी ID बदलें)
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Owner अपनी कमिटी के लिए आसान और याद रखने योग्य यूनिक Committee ID चुन या बदल सकते हैं।
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 font-data text-xs font-bold text-[#0B4F32] dark:text-emerald-300">
            {currentCommitteeId}
          </span>
          <button
            type="button"
            onClick={handleCopyCurrent}
            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      <div className="p-3 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/50 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#0B4F32] dark:text-emerald-400" />
        <span>
          <strong>100% Data Safety:</strong> Committee ID बदलने पर आपका पुराना सारा हिसाब, बैलेंस, मेंबर और ट्रांज़ैक्शन बिल्कुल सुरक्षित रहेंगे। पुरानी ID स्थायी रूप से बंद (Retire) हो जाएगी और सभी Admins/Members अब नई Committee ID से ही Login करेंगे।
        </span>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {successMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-xs text-emerald-800 dark:text-emerald-200 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{successMsg}</span>
        </div>
      )}

      <form onSubmit={handleFormSubmit} className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              New Custom Committee ID *
            </label>
            <div className="relative">
              <Hash className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                maxLength={24}
                required
                value={newCommitteeId}
                onChange={(e) => setNewCommitteeId(e.target.value.toUpperCase())}
                placeholder="e.g. SGNCR, RAGDIIH, AMANAT01"
                className={`w-full min-h-[42px] pl-9 pr-9 rounded-xl border bg-white dark:bg-slate-900 text-sm font-data uppercase text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 ${
                  availability.state === 'taken' || availability.state === 'invalid' || availability.state === 'same'
                    ? 'border-red-400 dark:border-red-700 focus:ring-red-500'
                    : availability.state === 'available'
                    ? 'border-emerald-500 dark:border-emerald-600 focus:ring-[#0B4F32]'
                    : 'border-slate-300 dark:border-slate-700 focus:ring-[#0B4F32]'
                }`}
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2">
                {availability.state === 'checking' && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
                {availability.state === 'available' && (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                )}
                {(availability.state === 'taken' ||
                  availability.state === 'invalid' ||
                  availability.state === 'same') && <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400" />}
              </div>
            </div>
            {availability.message ? (
              <p
                className={`text-[11px] font-medium mt-1 ${
                  availability.state === 'available'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : availability.state === 'checking'
                    ? 'text-slate-500 dark:text-slate-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {availability.message}
              </p>
            ) : (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                केवल अंग्रेज़ी अक्षर (A-Z) और नंबर (0-9), बिना स्पेस (3–24 अक्षर)।
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Owner Password <span className="font-normal text-slate-400">(या Google Verify)</span>
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder={firebaseUser ? 'Optional if Google linked' : 'Enter Owner Password'}
                className="w-full min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#0B4F32]"
              />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              सुरक्षा के लिए Owner पहचान की पुष्टि आवश्यक है।
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="submit"
            disabled={
              saving ||
              !newCommitteeId.trim() ||
              availability.state === 'taken' ||
              availability.state === 'invalid' ||
              availability.state === 'same' ||
              availability.state === 'checking'
            }
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#0B4F32] hover:bg-[#093F28] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{saving ? 'Updating Committee ID...' : 'Save New Committee ID'}</span>
          </button>

          <button
            type="button"
            disabled={
              saving ||
              !newCommitteeId.trim() ||
              availability.state === 'taken' ||
              availability.state === 'invalid' ||
              availability.state === 'same' ||
              availability.state === 'checking'
            }
            onClick={() => void executeRename(true)}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <Cloud className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400" />
            <span>Verify with Google &amp; Change ID</span>
          </button>
        </div>
      </form>
    </div>
  );
};
