import React, { useState } from 'react';
import { CheckCircle2, KeyRound, ShieldCheck, UserCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuthUser, CommitteeProfile, Language } from '../types';

interface EasyLoginIdChangeCardProps {
  user: AuthUser;
  lang: Language;
  onUserUpdated?: (updated: AuthUser) => void;
  onCommitteeUpdated?: (updated: CommitteeProfile) => void;
  onNotify?: (msg: string, type?: 'success' | 'error') => void;
}

export const EasyLoginIdChangeCard: React.FC<EasyLoginIdChangeCardProps> = ({
  user,
  lang,
  onUserUpdated,
  onCommitteeUpdated,
  onNotify,
}) => {
  const [currentLoginId, setCurrentLoginId] = useState(user.username || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newLoginId, setNewLoginId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const cleanNew = newLoginId.trim();
    if (!/^[a-zA-Z0-9._-]{3,24}$/.test(cleanNew)) {
      setError('New Login ID must be 3–24 characters using letters, numbers, dot (.), underscore (_), or hyphen (-).');
      return;
    }

    setBusy(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        username: string;
        user?: AuthUser;
        committee?: CommitteeProfile;
        message?: string;
      }>('/api/auth/change-login-id', {
        method: 'POST',
        body: {
          currentLoginId: currentLoginId.trim(),
          currentPassword,
          newLoginId: cleanNew,
        },
      });

      const msg =
        res.message ||
        `Login ID changed to "${res.username}" successfully! All previous history & records are preserved.`;
      setCurrentLoginId(res.username);
      setCurrentPassword('');
      setNewLoginId('');
      setSuccessMsg(msg);
      if (res.user && onUserUpdated) {
        onUserUpdated(res.user);
      }
      if (res.committee && onCommitteeUpdated) {
        onCommitteeUpdated(res.committee);
      }
      if (onNotify) {
        onNotify(msg, 'success');
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Unable to update Login ID.';
      setError(errMsg);
      if (onNotify) onNotify(errMsg, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-[#0B4F32] dark:text-emerald-400" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {lang === 'hi'
                ? 'आसान लॉगिन आईडी बदलें (Change Easy Login ID)'
                : 'Change Easy Login ID (अपनी लॉगिन आईडी बदलें)'}
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Current Login ID:{' '}
            <strong className="font-mono text-slate-900 dark:text-slate-100">{user.username}</strong> · Changing your
            Login ID keeps your Account UID, Fund History, and all past receipts 100% intact.
          </p>
        </div>
      </div>

      {error && (
        <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Current Login ID *
          </label>
          <input
            type="text"
            required
            value={currentLoginId}
            onChange={(e) => setCurrentLoginId(e.target.value)}
            placeholder="Your current Login ID"
            className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Current Password *
          </label>
          <input
            type="password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Verify your password"
            className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            New Easy Login ID *
          </label>
          <input
            type="text"
            required
            minLength={3}
            maxLength={24}
            value={newLoginId}
            onChange={(e) => setNewLoginId(e.target.value)}
            placeholder="e.g. rahim01, izhar786"
            className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
          />
        </div>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-[#0B4F32] hover:bg-[#093F28] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{busy ? 'Updating...' : 'Update Login ID'}</span>
          </button>
        </div>
      </form>

      <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        <span>Unique per account · Verified with your current password · Instant login with new ID.</span>
      </div>
    </div>
  );
};
