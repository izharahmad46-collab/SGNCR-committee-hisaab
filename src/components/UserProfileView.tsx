import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  KeyRound,
  Landmark,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Phone,
  PhoneCall,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  User as UserIcon,
  Video,
  Wallet,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { callingClient } from '../lib/callingClient';
import {
  auth,
  buildMemberPhotoStoragePath,
  ensureFirebaseAuthSession,
  uploadPermanentImageToFirebaseStorage,
} from '../firebase';
import {
  buildMemberFallbackPayload,
  fetchMemberProfileFromFirestore,
  isFirebaseTenantAuthenticated,
  writeDirectMemberPhotoToFirestore,
} from '../lib/firestoreSync';
import {
  APP_MAIN_NAME,
  APP_MAIN_NAME_UR,
  COMMITTEE_LOGO_URL,
  formatINR,
  formatMonthKey,
} from '../i18n/translations';
import {
  CONTRIBUTION_PERIOD_OPTIONS,
  isAdminRole,
  isOwnerRole,
  type AuthUser,
  type CommitteeProfile,
  type ContributionPeriodMonths,
  type FundSummary,
  type Language,
  type MemberSummary,
  type NumeralSystem,
  type TransactionRecord,
  type UserActivityData,
  type UserProfileData,
  type UserProfileLinkedFund,
  type UserProfileTransaction,
} from '../types';

import { EasyLoginIdChangeCard } from './EasyLoginIdChangeCard';

interface Props {
  user: AuthUser;
  targetUserId?: string;
  fallbackMember?: MemberSummary | null;
  committee?: CommitteeProfile | null;
  transactions?: TransactionRecord[];
  funds?: FundSummary[];
  lang: Language;
  numeralSystem: NumeralSystem;
  onProfileUpdated?: () => void;
  onUserUpdated?: (updated: AuthUser) => void;
  onCommitteeUpdated?: (updated: CommitteeProfile) => void;
  onNotify?: (msg: string, type?: 'success' | 'error') => void;
  onClose?: () => void;
  embedded?: boolean;
}

function resizeImageToBase64(file: File, maxDim = 320): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function buildProfileFromMemberSources(params: {
  memberId: string;
  loadedMember?: MemberSummary | null;
  firestoreData?: Awaited<ReturnType<typeof fetchMemberProfileFromFirestore>> | null;
  allTransactions?: TransactionRecord[];
  funds?: FundSummary[];
  committee?: CommitteeProfile | null;
  viewer: AuthUser;
}): UserProfileData | null {
  const { memberId, loadedMember, firestoreData, allTransactions = [], funds = [], committee, viewer } = params;
  const fsMember = firestoreData?.member || null;
  if (!loadedMember && !fsMember) return null;

  const id = loadedMember?.id || fsMember?.id || memberId;
  const memberCode = loadedMember?.memberCode || fsMember?.memberCode || `M-${id.slice(-4).toUpperCase()}`;
  const fullName = loadedMember?.fullName || fsMember?.fullName || 'Committee Member';
  const phone = loadedMember?.phone || fsMember?.phone || '';
  const email = fsMember?.email || '';
  const village = loadedMember?.village || fsMember?.village || committee?.village || '';
  const joiningDate = loadedMember?.joiningDate || fsMember?.joiningDate || new Date().toISOString().slice(0, 10);
  const monthlyAmount = Number(loadedMember?.monthlyAmount || fsMember?.monthlyAmount || 500);
  const periodMonths = ([1, 3, 6, 12].includes(
    Number(loadedMember?.contributionPeriodMonths || fsMember?.contributionPeriodMonths || 1)
  )
    ? Number(loadedMember?.contributionPeriodMonths || fsMember?.contributionPeriodMonths || 1)
    : 1) as ContributionPeriodMonths;
  const contributionFrequency =
    loadedMember?.contributionFrequency ||
    fsMember?.contributionFrequency ||
    (periodMonths === 12 ? 'yearly' : periodMonths === 6 ? 'half_yearly' : periodMonths === 3 ? 'quarterly' : 'monthly');
  const status = (loadedMember?.status || fsMember?.status) === 'inactive' ? 'inactive' : 'active';

  // Merge monthHistory from loadedMember & Firestore (preferring entries with paid amounts)
  const historyMap = new Map<string, MemberSummary['monthHistory'][number]>();
  for (const mh of loadedMember?.monthHistory || []) {
    historyMap.set(mh.monthKey, mh);
  }
  for (const mh of firestoreData?.monthHistory || []) {
    const prev = historyMap.get(mh.monthKey);
    if (!prev || Number(mh.paid || 0) >= Number(prev.paid || 0)) {
      historyMap.set(mh.monthKey, mh);
    }
  }
  const monthHistory = Array.from(historyMap.values()).sort((a, b) => a.monthKey.localeCompare(b.monthKey));

  // Merge transactions linked to this member from both loaded state & Firestore
  const fundNameMap = new Map<string, string>();
  for (const f of funds) {
    fundNameMap.set(f.id, f.nameEn || f.id);
  }
  const txnMap = new Map<string, Partial<TransactionRecord> & { id: string }>();
  for (const t of allTransactions) {
    if (t.memberId === id || (memberCode && String(t.partyName || '').includes(`(${memberCode})`))) {
      txnMap.set(t.id, t);
    }
  }
  for (const t of firestoreData?.transactions || []) {
    if (t.id) txnMap.set(t.id, t);
  }

  const chrono = Array.from(txnMap.values())
    .filter((t) => t.status !== 'rejected')
    .sort((a, b) => {
      const da = String(a.date || '');
      const db = String(b.date || '');
      if (da !== db) return da < db ? -1 : 1;
      return String(a.createdAt || '') < String(b.createdAt || '') ? -1 : 1;
    });

  let running = 0;
  let totalDepositFromTxns = 0;
  let totalPaymentFromTxns = 0;
  const linkedFundMap = new Map<string, UserProfileLinkedFund>();

  const profileTxns: UserProfileTransaction[] = chrono.map((t) => {
    const amount = Math.max(0, Number(t.amount || 0));
    const txType: 'deposit' | 'payment' | 'reversal' =
      t.type === 'reversal' ? 'reversal' : t.type === 'expense' ? 'payment' : 'deposit';
    const fundId = String(t.fundId || 'masjid_general');
    const fundName = fundNameMap.get(fundId) || fundId;
    const isApproved = !t.status || t.status === 'approved';
    if (isApproved) {
      if (txType === 'deposit') {
        running += amount;
        totalDepositFromTxns += amount;
      } else if (txType === 'payment') {
        running -= amount;
        totalPaymentFromTxns += amount;
      }
      const existingFund = linkedFundMap.get(fundId) || {
        fundId,
        fundName,
        totalDeposit: 0,
        totalPayment: 0,
        count: 0,
      };
      if (txType === 'deposit') existingFund.totalDeposit += amount;
      if (txType === 'payment') existingFund.totalPayment += amount;
      existingFund.count += 1;
      linkedFundMap.set(fundId, existingFund);
    }
    return {
      id: t.id,
      date: String(t.date || joiningDate),
      createdAt: String(t.createdAt || t.date || ''),
      txnNumber: String(t.txnNumber || t.id),
      type: txType,
      category: String(t.category || 'Monthly Contribution'),
      fundId,
      fundName,
      paymentMethod: String(t.paymentMethod || 'Cash'),
      amount,
      description: String(t.description || ''),
      status: String(t.status || 'approved'),
      source: 'ledger',
      runningBalance: running,
    };
  });

  const curMonth = new Date().toISOString().slice(0, 7);
  const totalPaidHistory = monthHistory.reduce((s, h) => s + Number(h.paid || 0), 0);
  const totalDeposit = Math.max(
    totalDepositFromTxns,
    totalPaidHistory,
    Number(loadedMember?.totalPaid || 0),
    Number(fsMember?.totalPaid || 0)
  );
  const totalExpected =
    monthHistory.length > 0
      ? monthHistory.filter((h) => h.monthKey <= curMonth).reduce((s, h) => s + Number(h.expected || monthlyAmount), 0)
      : Number(loadedMember?.totalExpected || 0);
  const pendingMonths =
    monthHistory.length > 0
      ? monthHistory.filter((h) => h.monthKey <= curMonth && Number(h.remaining || 0) > 0).map((h) => h.monthKey)
      : loadedMember?.pendingMonths || fsMember?.pendingMonths || [];
  const outstandingDues =
    monthHistory.length > 0
      ? monthHistory.filter((h) => h.monthKey <= curMonth).reduce((s, h) => s + Math.max(0, Number(h.remaining || 0)), 0)
      : Number(loadedMember?.outstandingAmount ?? fsMember?.outstandingAmount ?? 0);

  return {
    userId: loadedMember?.userId || `usr_${id}`,
    username: memberCode,
    fullName,
    role: loadedMember?.userRole || 'member',
    roleLabel: loadedMember?.userRole === 'owner' ? 'Owner' : loadedMember?.userRole && loadedMember.userRole !== 'member' ? 'Admin' : 'Member',
    phone,
    email,
    profilePhotoUrl: loadedMember?.profilePhotoUrl || fsMember?.profilePhotoUrl || '',
    profilePhotoStoragePath: loadedMember?.profilePhotoStoragePath || fsMember?.profilePhotoStoragePath || '',
    village,
    joiningDate,
    accountStatus: status === 'inactive' ? 'inactive' : 'active',
    isActive: status === 'active',
    memberId: id,
    memberCode,
    monthlyAmount,
    contributionFrequency,
    contributionPeriodMonths: periodMonths,
    createdAt: joiningDate,
    committee: {
      committeeId: committee?.committeeId || viewer.committeeId || 'CMT-SGN-0001',
      committeeName: committee?.committeeName || 'Committee Workspace',
      village: committee?.village || village,
      address: committee?.address || '',
      logoUrl: committee?.logoUrl || COMMITTEE_LOGO_URL,
    },
    allowMemberPhotoChange: false,
    canEditPhoto: isOwnerRole(viewer.role),
    financialSummary: {
      totalDeposit,
      totalPayment: totalPaymentFromTxns,
      currentBalance: totalDeposit - totalPaymentFromTxns,
      totalExpected,
      outstandingDues,
      pendingMonthsCount: pendingMonths.length,
      pendingMonths,
      linkedFunds: Array.from(linkedFundMap.values()).sort((a, b) => b.totalDeposit - a.totalDeposit),
    },
    monthHistory,
    transactions: profileTxns.reverse(),
  };
}

export const UserProfileView: React.FC<Props> = ({
  user,
  targetUserId,
  fallbackMember = null,
  committee = null,
  transactions = [],
  funds = [],
  lang,
  numeralSystem,
  onProfileUpdated,
  onUserUpdated,
  onCommitteeUpdated,
  onNotify,
  onClose,
  embedded = false,
}) => {
  const isViewingSelf = !targetUserId || targetUserId === user.id || (Boolean(user.memberId) && targetUserId === user.memberId);
  const viewerIsOwner = isOwnerRole(user.role);
  const viewerIsAdmin = isAdminRole(user.role);

  const [profile, setProfile] = useState<UserProfileData | null>(null);
  const [activity, setActivity] = useState<UserActivityData | null>(null);
  const [loading, setLoading] = useState(true);
  const [activityLoading, setActivityLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [activeSubTab, setActiveSubTab] = useState<'ledger' | 'funds' | 'settings' | 'activity'>('ledger');
  const [txnFilter, setTxnFilter] = useState<'all' | 'deposit' | 'payment'>('all');
  const [txnSearch, setTxnSearch] = useState('');

  // Self-edit state
  const [editPhone, setEditPhone] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  const loadProfile = async () => {
    setLoading(true);
    setError(null);
    const lookupId = String(fallbackMember?.id || targetUserId || user.memberId || user.id || '').trim();
    try {
      const endpoint = isViewingSelf
        ? '/api/profiles/me'
        : `/api/profiles/${encodeURIComponent(String(targetUserId))}`;
      const res = await apiRequest<{ profile: UserProfileData }>(endpoint);
      let loadedProfile = res.profile;
      // Ensure permanent Firestore/loaded member photo is always shown even if SQLite was recycled
      if (!loadedProfile.profilePhotoUrl) {
        let recoveredPhotoUrl = fallbackMember?.profilePhotoUrl || '';
        let recoveredPhotoPath = fallbackMember?.profilePhotoStoragePath || '';
        if (!recoveredPhotoUrl && lookupId) {
          const fsFallback = await fetchMemberProfileFromFirestore(committee, lookupId).catch(() => null);
          if (fsFallback?.member?.profilePhotoUrl) {
            recoveredPhotoUrl = fsFallback.member.profilePhotoUrl;
            recoveredPhotoPath = fsFallback.member.profilePhotoStoragePath || '';
          }
        }
        if (recoveredPhotoUrl) {
          loadedProfile = {
            ...loadedProfile,
            profilePhotoUrl: recoveredPhotoUrl,
            profilePhotoStoragePath: recoveredPhotoPath,
          };
        }
      }
      setProfile(loadedProfile);
      setEditPhone(loadedProfile.phone || '');
    } catch (err: any) {
      // Never bypass genuine 403 privacy isolation blocks
      if (err?.status === 403) {
        setError(err?.message || 'Forbidden: You do not have permission to view this profile.');
        setLoading(false);
        return;
      }

      // Build profile directly from loaded member record + Firebase Cloud Firestore
      // so clicking "Profile" NEVER fails with "User profile not found in your committee."
      const firestoreData = lookupId
        ? await fetchMemberProfileFromFirestore(committee, lookupId).catch(() => null)
        : null;

      const built = buildProfileFromMemberSources({
        memberId: lookupId,
        loadedMember: fallbackMember,
        firestoreData,
        allTransactions: transactions,
        funds,
        committee,
        viewer: user,
      });

      if (built) {
        setProfile(built);
        setEditPhone(built.phone || '');
        setError(null);

        // Auto-sync missing member into backend SQLite in the background (Admin/Owner only)
        if (viewerIsAdmin && built.memberId) {
          const syncPayload = buildMemberFallbackPayload({
            ...(fallbackMember || ({} as MemberSummary)),
            id: built.memberId,
            memberCode: built.memberCode,
            fullName: built.fullName,
            phone: built.phone,
            village: built.village,
            monthlyAmount: built.monthlyAmount,
            contributionFrequency: built.contributionFrequency,
            contributionPeriodMonths: built.contributionPeriodMonths,
            joiningDate: built.joiningDate,
            status: built.accountStatus === 'inactive' ? 'inactive' : 'active',
            profilePhotoUrl: built.profilePhotoUrl || '',
            profilePhotoStoragePath: built.profilePhotoStoragePath || '',
            monthHistory: built.monthHistory,
          });
          void apiRequest('/api/members/sync-from-firestore', {
            method: 'POST',
            skipCloudCommit: true,
            body: { member: syncPayload },
          }).catch(() => {});
        }
      } else {
        setError(err?.message || 'Failed to load profile.');
      }
    } finally {
      setLoading(false);
    }
  };

  const loadActivity = async (uid: string) => {
    if (!viewerIsOwner) return;
    setActivityLoading(true);
    try {
      const res = await apiRequest<UserActivityData>(`/api/owner/users/${encodeURIComponent(uid)}/activity`);
      setActivity(res);
    } catch {
      setActivity(null);
    } finally {
      setActivityLoading(false);
    }
  };

  useEffect(() => {
    loadProfile();
    setActivity(null);
    setActiveSubTab('ledger');
  }, [targetUserId, user.id]);

  useEffect(() => {
    if (activeSubTab === 'activity' && viewerIsOwner && profile?.userId && !activity) {
      loadActivity(profile.userId);
    }
  }, [activeSubTab, viewerIsOwner, profile?.userId]);

  const filteredTxns = useMemo(() => {
    if (!profile) return [];
    const q = txnSearch.trim().toLowerCase();
    return profile.transactions.filter((t) => {
      if (txnFilter !== 'all' && t.type !== txnFilter) return false;
      if (!q) return true;
      return (
        t.txnNumber.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        t.fundName.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.date.includes(q)
      );
    });
  }, [profile, txnFilter, txnSearch]);

  const handleSaveMobile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isViewingSelf) return;
    setSavingProfile(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; profile: UserProfileData }>('/api/profiles/me', {
        method: 'PATCH',
        body: { phone: editPhone },
      });
      setProfile(res.profile);
      setNotice('Mobile number updated successfully.');
      onProfileUpdated?.();
    } catch (err: any) {
      setError(err?.message || 'Unable to update mobile number.');
    } finally {
      setSavingProfile(false);
    }
  };

  const canManageThisPhoto = Boolean(
    profile && ((isViewingSelf && profile.canEditPhoto) || viewerIsOwner || viewerIsAdmin)
  );

  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !profile || !canManageThisPhoto) return;
    if (!['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(file.type)) {
      setError('Profile photo must be a PNG, JPG, or WebP image.');
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setError('Profile photo must be under 3 MB.');
      return;
    }
    setUploadingPhoto(true);
    setError(null);
    setNotice(null);
    try {
      const dataUrl = await resizeImageToBase64(file, 360);
      let activeFbUser = auth.currentUser;
      if (!activeFbUser) {
        const ensured = await ensureFirebaseAuthSession({
          mode: 'anonymous',
          emitErrorOnFailure: true,
        });
        activeFbUser = ensured.user || auth.currentUser;
      }
      if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
        throw new Error(
          '[unauthenticated] Firebase Auth session is required to upload profile photos permanently to Firebase Storage.'
        );
      }

      const storageCommitteeKey =
        committee?.storageCommitteeId || committee?.committeeId || profile.committee.committeeId || 'CMT-SGN-0001';
      const photoOwnerKey = profile.memberId || profile.userId;
      const storagePath = buildMemberPhotoStoragePath(storageCommitteeKey, photoOwnerKey, dataUrl);
      const uploaded = await uploadPermanentImageToFirebaseStorage({
        fileOrDataUrl: dataUrl,
        storagePath,
      });

      const endpoint = isViewingSelf
        ? '/api/profiles/me'
        : `/api/profiles/${encodeURIComponent(profile.memberId || profile.userId)}/photo`;

      try {
        const res = await apiRequest<{ ok: boolean; profile: UserProfileData }>(endpoint, {
          method: 'PATCH',
          body: {
            profilePhotoUrl: uploaded.downloadUrl,
            profilePhotoStoragePath: uploaded.storagePath,
          },
        });
        setProfile({
          ...res.profile,
          profilePhotoUrl: res.profile.profilePhotoUrl || uploaded.downloadUrl,
          profilePhotoStoragePath: res.profile.profilePhotoStoragePath || uploaded.storagePath,
        });
      } catch (apiErr: any) {
        // If backend SQLite restarted and returned 404, still persist directly to Firestore
        if (apiErr?.status === 404) {
          await writeDirectMemberPhotoToFirestore(
            committee,
            {
              memberId: profile.memberId || profile.userId,
              userId: profile.userId,
              profilePhotoUrl: uploaded.downloadUrl,
              profilePhotoStoragePath: uploaded.storagePath,
            },
            activeFbUser
          );
          setProfile((prev) =>
            prev
              ? {
                  ...prev,
                  profilePhotoUrl: uploaded.downloadUrl,
                  profilePhotoStoragePath: uploaded.storagePath,
                }
              : prev
          );
        } else {
          throw apiErr;
        }
      }

      setNotice('Profile photo saved permanently to Firebase Storage.');
      onProfileUpdated?.();
    } catch (err: any) {
      setError(err?.message || 'Unable to update profile photo.');
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRemovePhoto = async () => {
    if (!profile || !canManageThisPhoto) return;
    setUploadingPhoto(true);
    setError(null);
    setNotice(null);
    try {
      const endpoint = isViewingSelf
        ? '/api/profiles/me'
        : `/api/profiles/${encodeURIComponent(profile.memberId || profile.userId)}/photo`;
      try {
        const res = await apiRequest<{ ok: boolean; profile: UserProfileData }>(endpoint, {
          method: 'PATCH',
          body: { profilePhotoUrl: '', profilePhotoStoragePath: '' },
        });
        setProfile({
          ...res.profile,
          profilePhotoUrl: '',
          profilePhotoStoragePath: '',
        });
      } catch (apiErr: any) {
        if (apiErr?.status === 404 && auth.currentUser && isFirebaseTenantAuthenticated(auth.currentUser)) {
          await writeDirectMemberPhotoToFirestore(
            committee,
            {
              memberId: profile.memberId || profile.userId,
              userId: profile.userId,
              profilePhotoUrl: '',
              profilePhotoStoragePath: '',
            },
            auth.currentUser
          );
          setProfile((prev) =>
            prev ? { ...prev, profilePhotoUrl: '', profilePhotoStoragePath: '' } : prev
          );
        } else {
          throw apiErr;
        }
      }
      setNotice('Profile photo removed.');
      onProfileUpdated?.();
    } catch (err: any) {
      setError(err?.message || 'Unable to remove photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isViewingSelf) return;
    setError(null);
    setNotice(null);
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    setSavingPassword(true);
    try {
      await apiRequest<{ ok: boolean }>('/api/profiles/me/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setNotice('Password changed securely. Use your new password next time you sign in.');
    } catch (err: any) {
      setError(err?.message || 'Unable to change password.');
    } finally {
      setSavingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 flex items-center justify-center gap-3 text-slate-500">
        <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
        <span className="text-sm font-medium">Loading individual profile...</span>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/50 rounded-2xl p-6 text-center space-y-3">
        <p className="text-sm font-semibold text-red-700 dark:text-red-400">
          {error || 'Profile could not be loaded.'}
        </p>
        <div className="flex items-center justify-center gap-2">
          <button
            type="button"
            onClick={loadProfile}
            className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white text-xs font-semibold"
          >
            Retry
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold"
            >
              Close
            </button>
          )}
        </div>
      </div>
    );
  }

  const roleText =
    profile.role === 'owner'
      ? 'Committee Owner'
      : profile.role === 'member'
      ? 'Committee Member'
      : 'Committee Admin';

  const statusColor =
    profile.accountStatus === 'active'
      ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800'
      : profile.accountStatus === 'suspended'
      ? 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800'
      : 'text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800';

  return (
    <div className={embedded ? 'space-y-5' : 'space-y-6'}>
      {/* Alerts */}
      {error && (
        <div className="px-4 py-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-xs font-medium flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {notice && (
        <div className="px-4 py-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-xs font-medium flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Identity Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3 pb-4 mb-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={profile.committee.logoUrl || COMMITTEE_LOGO_URL}
              alt={`${APP_MAIN_NAME} (${APP_MAIN_NAME_UR})`}
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-lg object-contain shrink-0"
            />
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-extrabold tracking-wider uppercase text-[#0B4F32] dark:text-emerald-400">
                {APP_MAIN_NAME}
              </span>
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200" dir="rtl">
                {APP_MAIN_NAME_UR}
              </span>
              <span className="text-xs text-slate-400">·</span>
              <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Verified Member Profile
              </span>
            </div>
          </div>
          <span className="text-[11px] font-mono font-semibold text-amber-700 dark:text-amber-300 shrink-0">
            {profile.committee.committeeId}
          </span>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            {/* Avatar */}
            <div className="relative shrink-0">
              {profile.profilePhotoUrl ? (
                <img
                  src={profile.profilePhotoUrl}
                  alt={profile.fullName}
                  className="w-20 h-20 rounded-2xl object-cover border border-slate-200 dark:border-slate-700"
                />
              ) : (
                <div className="w-20 h-20 rounded-2xl bg-emerald-700 text-white flex items-center justify-center text-2xl font-bold select-none">
                  {(profile.fullName || 'U').slice(0, 1).toUpperCase()}
                </div>
              )}
              {canManageThisPhoto && (
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  title="Change Profile Photo"
                  className="absolute -bottom-1.5 -right-1.5 w-8 h-8 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white flex items-center justify-center border-2 border-white dark:border-slate-900 hover:opacity-90 transition-opacity"
                >
                  {uploadingPhoto ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                </button>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handlePhotoFileChange}
                className="hidden"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                  {profile.fullName}
                </h2>
                <span className={`px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide border rounded-md ${statusColor}`}>
                  {profile.accountStatus}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                  <Shield className="w-3.5 h-3.5" />
                  {roleText}
                </span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                  ID: {profile.memberCode}
                </span>
                <span className="font-mono text-slate-500">
                  UID: {profile.userId}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-1.5 pt-2 text-xs text-slate-600 dark:text-slate-300">
                <div className="flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="tabular-nums">{profile.phone || 'Not set'}</span>
                </div>
                {profile.email && (
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="truncate">{profile.email}</span>
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{profile.village || profile.committee.village || '—'}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>Joined: {profile.joiningDate || '—'}</span>
                </div>
                {profile.monthlyAmount > 0 && (
                  <div className="flex items-center gap-1.5">
                    <Wallet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>
                      {(CONTRIBUTION_PERIOD_OPTIONS.find(
                        (o) => o.months === (profile.contributionPeriodMonths || 1)
                      ) || CONTRIBUTION_PERIOD_OPTIONS[0]).shortLabel}{' '}
                      ·{' '}
                      <strong className="font-data text-slate-800 dark:text-slate-100">
                        {formatINR(profile.monthlyAmount * (profile.contributionPeriodMonths || 1), numeralSystem)}
                      </strong>
                    </span>
                  </div>
                )}
                <div className="flex items-center gap-1.5 sm:col-span-2 lg:col-span-3">
                  <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                    {profile.committee.committeeName}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 shrink-0">
                    ({profile.committee.committeeId})
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!isViewingSelf &&
              profile.accountStatus === 'active' &&
              profile.userId &&
              profile.userId !== user.id && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      void callingClient.startOutgoingCall({
                        targetUserId: profile.userId,
                        targetName: profile.fullName,
                        targetUsername: profile.username,
                        targetRole: profile.role,
                        targetPhotoUrl: profile.profilePhotoUrl || '',
                        targetPhoneCallable: profile.phone || '',
                        committeeId: profile.committee.committeeId,
                        committeeName: profile.committee.committeeName,
                        callType: 'in_app_audio',
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold transition-colors"
                    title={`Audio Call ${profile.fullName}`}
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    Audio Call
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void callingClient.startOutgoingCall({
                        targetUserId: profile.userId,
                        targetName: profile.fullName,
                        targetUsername: profile.username,
                        targetRole: profile.role,
                        targetPhotoUrl: profile.profilePhotoUrl || '',
                        targetPhoneCallable: profile.phone || '',
                        committeeId: profile.committee.committeeId,
                        committeeName: profile.committee.committeeName,
                        callType: 'in_app_video',
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 text-xs font-semibold transition-opacity"
                    title={`Video Call ${profile.fullName}`}
                  >
                    <Video className="w-3.5 h-3.5" />
                    Video Call
                  </button>
                </>
              )}
            <button
              type="button"
              onClick={loadProfile}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-semibold"
              >
                <X className="w-3.5 h-3.5" />
                Close
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 4 Tabular Financial Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Total Deposit</span>
            <ArrowDownLeft className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {formatINR(profile.financialSummary.totalDeposit, numeralSystem)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {profile.monthlyAmount > 0 ? `Monthly plan: ${formatINR(profile.monthlyAmount, numeralSystem)}/mo` : 'Verified deposits'}
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Total Payment</span>
            <ArrowUpRight className="w-4 h-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {formatINR(profile.financialSummary.totalPayment, numeralSystem)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">Assistance / payouts linked</p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Current Balance</span>
            <Wallet className="w-4 h-4 text-sky-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-sky-700 dark:text-sky-400 tabular-nums">
            {formatINR(profile.financialSummary.currentBalance, numeralSystem)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">Net personal ledger position</p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Pending Dues</span>
            <Clock className="w-4 h-4 text-rose-600" />
          </div>
          <p className={`mt-2 text-2xl font-bold tabular-nums ${profile.financialSummary.outstandingDues > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
            {formatINR(profile.financialSummary.outstandingDues, numeralSystem)}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {profile.financialSummary.pendingMonthsCount > 0
              ? `${profile.financialSummary.pendingMonthsCount} month(s) pending`
              : 'All monthly dues cleared'}
          </p>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        <button
          type="button"
          onClick={() => setActiveSubTab('ledger')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
            activeSubTab === 'ledger'
              ? 'bg-emerald-700 text-white'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          Date-Wise Transaction History ({profile.transactions.length})
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('funds')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
            activeSubTab === 'funds'
              ? 'bg-emerald-700 text-white'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          Linked Funds & Monthly Dues
        </button>

        {isViewingSelf && (
          <button
            type="button"
            onClick={() => setActiveSubTab('settings')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
              activeSubTab === 'settings'
                ? 'bg-emerald-700 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Edit Mobile, Photo & Password
          </button>
        )}

        {viewerIsOwner && (
          <button
            type="button"
            onClick={() => setActiveSubTab('activity')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
              activeSubTab === 'activity'
                ? 'bg-slate-900 dark:bg-emerald-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Owner: User Activity History
          </button>
        )}
      </div>

      {/* TAB 1: Date-Wise Deposit & Payment History */}
      {activeSubTab === 'ledger' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={txnSearch}
                onChange={(e) => setTxnSearch(e.target.value)}
                placeholder="Search receipt, fund, category, date..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <div className="flex items-center gap-1.5">
              {(['all', 'deposit', 'payment'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setTxnFilter(f)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize ${
                    txnFilter === f
                      ? 'bg-slate-900 dark:bg-emerald-700 text-white'
                      : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {f === 'all' ? 'All Entries' : f === 'deposit' ? 'Deposits' : 'Payments'}
                </button>
              ))}
            </div>
          </div>

          {filteredTxns.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No personal deposit or payment transactions recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Receipt / Txn</th>
                    <th className="py-3 px-4">Fund & Category</th>
                    <th className="py-3 px-4">Mode</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4 text-right">Balance</th>
                    <th className="py-3 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filteredTxns.map((t) => (
                    <tr key={`${t.source}-${t.id}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {t.date}
                      </td>
                      <td className="py-3 px-4 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                        {t.txnNumber}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-900 dark:text-white">{t.fundName}</p>
                        <p className="text-[11px] text-slate-500 truncate max-w-xs">
                          {t.category}
                          {t.description ? ` — ${t.description}` : ''}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{t.paymentMethod}</td>
                      <td
                        className={`py-3 px-4 text-right font-bold tabular-nums whitespace-nowrap ${
                          t.type === 'deposit'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : t.type === 'payment'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-slate-500 line-through'
                        }`}
                      >
                        {t.type === 'deposit' ? '+' : t.type === 'payment' ? '-' : ''}
                        {formatINR(t.amount, numeralSystem)}
                      </td>
                      <td className="py-3 px-4 text-right font-semibold tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {formatINR(t.runningBalance, numeralSystem)}
                      </td>
                      <td className="py-3 px-4 capitalize text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {t.status.replace('_', ' ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Linked Funds & Monthly Contribution Schedule */}
      {activeSubTab === 'funds' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Landmark className="w-4 h-4 text-emerald-600" />
              Linked Funds Breakdown
            </h3>
            {profile.financialSummary.linkedFunds.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">No fund-linked transactions yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {profile.financialSummary.linkedFunds.map((f) => (
                  <div key={f.fundId} className="py-3 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">{f.fundName}</p>
                      <p className="text-[11px] text-slate-500">{f.count} entry(s)</p>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="font-bold text-emerald-700 dark:text-emerald-400">
                        +{formatINR(f.totalDeposit, numeralSystem)}
                      </p>
                      {f.totalPayment > 0 && (
                        <p className="text-[11px] text-amber-600">
                          -{formatINR(f.totalPayment, numeralSystem)}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Calendar className="w-4 h-4 text-emerald-600" />
              Monthly Contribution Schedule
            </h3>
            {profile.monthHistory.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">
                No monthly contribution dues schedule linked to this account.
              </p>
            ) : (
              <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {[...profile.monthHistory].reverse().map((m) => (
                  <div key={m.monthKey} className="py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {formatMonthKey(m.monthKey, lang, numeralSystem)}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {m.paidDate ? `Paid on ${m.paidDate}` : 'Awaiting payment'}
                      </p>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="font-bold text-slate-900 dark:text-white">
                        {formatINR(m.paid, numeralSystem)} / {formatINR(m.expected, numeralSystem)}
                      </p>
                      <p
                        className={`text-[11px] font-semibold uppercase ${
                          m.status === 'paid'
                            ? 'text-emerald-600'
                            : m.status === 'partial'
                            ? 'text-amber-600'
                            : 'text-rose-600'
                        }`}
                      >
                        {m.status}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Personal Self-Service Settings (Mobile, Profile Photo, Password) */}
      {activeSubTab === 'settings' && isViewingSelf && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Mobile & Photo */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-5">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <UserIcon className="w-4 h-4 text-emerald-600" />
                Update Mobile Number & Profile Photo
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                You can update your own mobile number and profile photo. Role, Committee ID, and financial entries are protected.
              </p>
            </div>

            <form onSubmit={handleSaveMobile} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Mobile Number
                </label>
                <input
                  type="tel"
                  required
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  placeholder="+91 98XXXXXXXX"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-2 disabled:opacity-60"
              >
                {savingProfile && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Save Mobile Number
              </button>
            </form>

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Profile Photo</span>
                {!profile.canEditPhoto && (
                  <span className="text-[11px] text-amber-600 font-medium inline-flex items-center gap-1">
                    <Lock className="w-3 h-3" /> Disabled by Committee Owner
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!profile.canEditPhoto || uploadingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Camera className="w-3.5 h-3.5" />
                  {profile.profilePhotoUrl ? 'Change Photo' : 'Upload Photo'}
                </button>
                {profile.profilePhotoUrl && profile.canEditPhoto && (
                  <button
                    type="button"
                    disabled={uploadingPhoto}
                    onClick={handleRemovePhoto}
                    className="px-3.5 py-2 rounded-lg border border-red-200 dark:border-red-900/60 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove Photo
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Change Password */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-600" />
                Change Account Password
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Passwords are stored strictly using one-way cryptographic hashing. Enter your current password to verify.
              </p>
            </div>

            <form onSubmit={handleChangePassword} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Current Password
                </label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  New Password (min 6 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
              <button
                type="submit"
                disabled={savingPassword}
                className="px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-emerald-700 hover:opacity-90 text-white text-xs font-bold inline-flex items-center gap-2 disabled:opacity-60"
              >
                {savingPassword && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Update Password
              </button>
            </form>
          </div>

          {/* Easy Login ID Self-Service Change */}
          <div className="lg:col-span-2">
            <EasyLoginIdChangeCard
              user={user}
              lang={lang}
              onUserUpdated={(updated) => {
                onUserUpdated?.(updated);
                onProfileUpdated?.();
              }}
              onCommitteeUpdated={onCommitteeUpdated}
              onNotify={onNotify}
            />
          </div>
        </div>
      )}

      {/* TAB 4: Owner-Only Complete User Activity History */}
      {activeSubTab === 'activity' && viewerIsOwner && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-emerald-600" />
              Complete User Activity History (Owner Exclusive)
            </h3>
            <button
              type="button"
              onClick={() => loadActivity(profile.userId)}
              className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
            >
              Reload
            </button>
          </div>

          {activityLoading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading activity logs...
            </div>
          ) : !activity ? (
            <p className="text-xs text-slate-500 text-center py-6">No activity logs found.</p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Login Activity */}
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Recent Sign-Ins ({activity.loginActivity.length})
                </h4>
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                  {activity.loginActivity.length === 0 ? (
                    <p className="p-4 text-xs text-slate-500">No login records yet.</p>
                  ) : (
                    activity.loginActivity.map((l) => (
                      <div key={l.id} className="p-3 text-xs flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 dark:text-white capitalize">{l.status}</p>
                          <p className="text-[11px] text-slate-500 truncate">{l.ip || 'Local'}</p>
                        </div>
                        <span className="font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {new Date(l.timestamp).toLocaleString()}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Audit Events */}
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">
                  Audit & Role Events ({activity.auditLogs.length})
                </h4>
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                  {activity.auditLogs.length === 0 ? (
                    <p className="p-4 text-xs text-slate-500">No audit events recorded.</p>
                  ) : (
                    activity.auditLogs.map((a) => (
                      <div key={a.id} className="p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                            {a.action}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            {new Date(a.timestamp).toLocaleString()}
                          </span>
                        </div>
                        <p className="text-slate-700 dark:text-slate-300">{a.reason || a.entityType}</p>
                        <p className="text-[11px] text-slate-500">By: {a.adminName}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
