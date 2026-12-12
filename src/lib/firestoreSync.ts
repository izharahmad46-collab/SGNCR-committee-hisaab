import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  emitFirestoreWriteError,
  ensureFirebaseAuthSession,
  ensureFreshFirebaseAuthForWrite,
  extractFirebaseErrorCode,
  handleFirestoreError,
  OperationType,
  PRIMARY_ADMIN_EMAIL,
} from '../firebase';
import type {
  AppSettings,
  AuditLogRecord,
  BankAccountRecord,
  CommitteeMeetingRecord,
  CommitteeMemberRecord,
  CommitteeProfile,
  DashboardSummary,
  FundSummary,
  MemberSummary,
  MonthlyClosingRecord,
  NotificationRecord,
  PaymentSubmissionRecord,
  StaffSummary,
  TransactionRecord,
} from '../types';

export const CUSTOM_COMMITTEE_ID_REGEX = /^[A-Z0-9]{3,24}$/;
export const VALID_COMMITTEE_ID_REGEX = /^(?:[A-Z0-9]{3,24}|CMT-[A-Z0-9-]{4,40})$/;
export const COMMITTEE_ID_TAKEN_MESSAGE =
  'यह Committee ID पहले से किसी अन्य कमिटी के पास है। कृपया दूसरी ID चुनें।';

export function normalizeCommitteeId(raw: string | null | undefined): string {
  return String(raw || '').trim().toUpperCase();
}

export function isValidCommitteeIdFormat(raw: string | null | undefined): boolean {
  return VALID_COMMITTEE_ID_REGEX.test(normalizeCommitteeId(raw));
}

export function validateCustomCommitteeId(raw: string): {
  valid: boolean;
  normalizedId: string;
  error?: string;
} {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedId: '',
      error: 'कृपया Committee ID दर्ज करें।',
    };
  }
  if (/\s/.test(trimmed)) {
    return {
      valid: false,
      normalizedId: trimmed.toUpperCase(),
      error: 'Committee ID में स्पेस नहीं होना चाहिए। केवल अंग्रेज़ी अक्षर (A-Z) और नंबर (0-9) लिखें।',
    };
  }
  const normalizedId = trimmed.toUpperCase();
  if (!CUSTOM_COMMITTEE_ID_REGEX.test(normalizedId)) {
    return {
      valid: false,
      normalizedId,
      error: 'Committee ID में केवल अंग्रेज़ी अक्षर (A-Z) और नंबर (0-9) होने चाहिए (3 से 24 अक्षर, कोई स्पेस या सिंबल नहीं)।',
    };
  }
  return { valid: true, normalizedId };
}

/**
 * Resolves the immutable Firestore storage document ID for a committee so renaming
 * the active Committee ID NEVER moves, overwrites, or loses any existing cloud records.
 */
export function getCommitteeStorageId(committee?: CommitteeProfile | null): string {
  const raw = committee?.storageCommitteeId || committee?.committeeId || 'CMT-SGN-0001';
  return String(raw).trim().slice(0, 48).toUpperCase();
}

export interface FirestoreKnownCounts {
  funds: number;
  members: number;
  transactions: number;
  staff?: number;
  positions?: number;
  meetings?: number;
  marriageFund?: number;
  nonZeroFunds?: number;
}

/**
 * Rule 2 — Block Empty Overwrites:
 * Never allow an empty or freshly-reset local state (0 funds, 0 members, 0 transactions,
 * or 0-balance default funds when Firestore already has real records) to overwrite existing
 * Firebase Firestore data.
 */
export function shouldBlockEmptyFirestoreOverwrite(
  payload: CloudSyncPayload,
  knownCounts?: FirestoreKnownCounts | null
): { blocked: boolean; reason?: string } {
  const hasAnyFunds = Array.isArray(payload.funds) && payload.funds.length > 0;
  const hasAnyMembers = Array.isArray(payload.members) && payload.members.length > 0;
  const hasAnyTxns = Array.isArray(payload.transactions) && payload.transactions.length > 0;
  const hasAnyStaff = Array.isArray(payload.staff) && payload.staff.length > 0;
  const hasAnyPositions = Array.isArray(payload.positions) && payload.positions.length > 0;
  const hasAnyBankOrStaff =
    (Array.isArray(payload.bankAccounts) && payload.bankAccounts.length > 0) || hasAnyStaff;
  const localNonZeroFunds = Array.isArray(payload.funds)
    ? payload.funds.filter(
        (f) => Number(f.openingBalance || 0) !== 0 || Number(f.currentBalance || 0) !== 0
      ).length
    : 0;

  if (!hasAnyFunds && !hasAnyMembers && !hasAnyTxns && !hasAnyBankOrStaff) {
    return {
      blocked: true,
      reason: 'Blocked empty local state from overwriting Firestore (0 funds, 0 members, 0 transactions).',
    };
  }
  if (!hasAnyFunds) {
    return { blocked: true, reason: 'Blocked empty local funds (0 funds) from overwriting Firestore.' };
  }
  if (knownCounts) {
    if (knownCounts.members > 0 && !hasAnyMembers) {
      return {
        blocked: true,
        reason: `Blocked empty local members (0) from overwriting ${knownCounts.members} saved Firestore members.`,
      };
    }
    if (knownCounts.transactions > 0 && !hasAnyTxns) {
      return {
        blocked: true,
        reason: `Blocked empty local transactions (0) from overwriting ${knownCounts.transactions} saved Firestore transactions.`,
      };
    }
    if (knownCounts.funds > 0 && !hasAnyFunds) {
      return {
        blocked: true,
        reason: `Blocked empty local funds (0) from overwriting ${knownCounts.funds} saved Firestore funds.`,
      };
    }
    if ((knownCounts.staff || 0) > 0 && !hasAnyStaff) {
      return {
        blocked: true,
        reason: `Blocked empty local staff (0) from overwriting ${knownCounts.staff} saved Firestore staff records.`,
      };
    }
    if ((knownCounts.positions || 0) > 0 && !hasAnyPositions) {
      return {
        blocked: true,
        reason: `Blocked empty local committee positions (0) from overwriting ${knownCounts.positions} saved Firestore positions.`,
      };
    }
    if ((knownCounts.nonZeroFunds || 0) > 0 && localNonZeroFunds === 0 && !hasAnyTxns) {
      return {
        blocked: true,
        reason: `Blocked zero-balance default funds from overwriting ${knownCounts.nonZeroFunds} non-zero Firestore fund balances.`,
      };
    }
  }
  return { blocked: false };
}

export interface CloudSyncPayload {
  settings: AppSettings | null;
  funds: FundSummary[];
  members: MemberSummary[];
  transactions: TransactionRecord[];
  staff: StaffSummary[];
  bankAccounts: BankAccountRecord[];
  submissions: PaymentSubmissionRecord[];
  positions: CommitteeMemberRecord[];
  closings: MonthlyClosingRecord[];
  notifications: NotificationRecord[];
  auditLogs: AuditLogRecord[];
}

export interface CloudStatusSnapshot {
  connected: boolean;
  email: string | null;
  isFirebaseAdmin: boolean;
  fundsCount: number;
  membersCount: number;
  transactionsCount: number;
  auditLogsCount: number;
  lastSyncedAt: string | null;
}

function sanitizeId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
  return cleaned || `doc_${Date.now()}`;
}

function clip(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function maskPhone(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 4) return '******';
  return `******${digits.slice(-4)}`;
}

function isPrimaryFirebaseAdmin(fbUser: FirebaseUser | null): boolean {
  return Boolean(
    fbUser &&
      fbUser.emailVerified &&
      fbUser.email?.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase()
  );
}

/**
 * Returns true if the Firebase user is authenticated via verified Google,
 * Firebase Email/Password, OR Anonymous Auth fallback (for custom ID + Password logins).
 */
export function isFirebaseTenantAuthenticated(fbUser: FirebaseUser | null): boolean {
  if (!fbUser) return false;
  if (fbUser.emailVerified) return true;
  if (fbUser.isAnonymous) return true;
  return Array.isArray(fbUser.providerData) && fbUser.providerData.some((p) => p?.providerId === 'password');
}

export async function isFirebaseAdminUser(fbUser: FirebaseUser | null): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) return false;
  if (isPrimaryFirebaseAdmin(fbUser)) return true;
  const uid = sanitizeId(fbUser.uid);
  const path = `admins/${uid}`;
  try {
    const [adminSnap, legacyAdminSnap, legacyLockSnap] = await Promise.all([
      getDoc(doc(db, 'admins', uid)).catch(() => null),
      getDoc(doc(db, 'committees', 'CMT-SGN-0001', 'admins', uid)).catch(() => null),
      getDoc(doc(db, 'committees', 'CMT-SGN-0001', 'owner_lock', 'primary')).catch(() => null),
    ]);
    if (adminSnap && adminSnap.exists()) {
      const role = adminSnap.data()?.role;
      if (role === 'owner' || role === 'admin_main' || role === 'admin_secondary' || role === 'committee_admin') {
        return true;
      }
    }
    if (legacyAdminSnap && legacyAdminSnap.exists() && legacyAdminSnap.data()?.status === 'active') {
      return true;
    }
    if (legacyLockSnap && legacyLockSnap.exists() && legacyLockSnap.data()?.ownerUid === fbUser.uid) {
      return true;
    }
    return false;
  } catch (error) {
    const msg = error instanceof Error ? error.message.toLowerCase() : '';
    if (msg.includes('permission')) return false;
    handleFirestoreError(error, OperationType.GET, path);
  }
}

const verifiedUserProfileCache = new Map<
  string,
  { role: 'owner' | 'admin_main' | 'admin_secondary' | 'committee_admin' | 'member'; syncedAt: number }
>();

export async function ensureFirebaseUserProfile(
  fbUser: FirebaseUser,
  memberCode?: string,
  options?: { silent?: boolean }
): Promise<{ role: 'owner' | 'admin_main' | 'admin_secondary' | 'committee_admin' | 'member' }> {
  const silent = options?.silent !== false;
  const isPrimary = isPrimaryFirebaseAdmin(fbUser);
  const fallbackRole: 'owner' | 'member' = isPrimary ? 'owner' : 'member';

  const activeUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: false,
    allowAnonymousFallback: false,
  });
  if (!activeUser) {
    return { role: fallbackRole };
  }

  const uid = sanitizeId(activeUser.uid);
  const cached = verifiedUserProfileCache.get(uid);
  if (cached && Date.now() - cached.syncedAt < 10 * 60 * 1000) {
    return { role: isPrimary ? 'owner' : cached.role };
  }

  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);

  try {
    let existingSnap;
    try {
      existingSnap = await getDoc(userRef);
    } catch (readErr) {
      // Retry once with forced ID token refresh in case token was stale on dashboard load
      await activeUser.getIdToken(true).catch(() => {});
      existingSnap = await getDoc(userRef);
    }

    if (existingSnap.exists()) {
      const data = existingSnap.data();
      const storedRole = data?.role;
      const resolvedRole: 'owner' | 'admin_main' | 'admin_secondary' | 'committee_admin' | 'member' = isPrimary
        ? 'owner'
        : storedRole === 'owner' ||
          storedRole === 'admin_main' ||
          storedRole === 'admin_secondary' ||
          storedRole === 'committee_admin'
        ? storedRole
        : 'member';
      verifiedUserProfileCache.set(uid, { role: resolvedRole, syncedAt: Date.now() });
      return { role: resolvedRole };
    }

    // Only create users/{uid} when the document does not exist yet (never overwrite on load)
    const exactEmail = activeUser.email ? clip(activeUser.email, 254) : `${uid}@committee.local`;
    const payload: Record<string, unknown> = {
      uid,
      email: exactEmail,
      displayName: clip(activeUser.displayName || activeUser.email?.split('@')[0] || 'Committee User', 120),
      role: fallbackRole,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (memberCode) {
      payload.memberCode = clip(memberCode, 32);
    }
    await activeUser.getIdToken(true).catch(() => {});
    await setDoc(userRef, payload);

    if (isPrimary) {
      try {
        const adminSnap = await getDoc(doc(db, 'admins', uid));
        if (!adminSnap.exists()) {
          await setDoc(doc(db, 'admins', uid), {
            uid,
            email: clip(activeUser.email || PRIMARY_ADMIN_EMAIL, 254),
            fullName: clip(activeUser.displayName || 'App Owner / Super Admin', 120),
            role: 'owner',
            slot: 1,
            assignedByUid: uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (adminErr) {
        if (!silent) {
          handleFirestoreError(adminErr, OperationType.WRITE, `admins/${uid}`);
        }
        console.warn('[ensureFirebaseUserProfile] Non-blocking admins sync skipped:', adminErr);
      }
    }

    verifiedUserProfileCache.set(uid, { role: fallbackRole, syncedAt: Date.now() });
    return { role: fallbackRole };
  } catch (error) {
    if (!silent) {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    }
    // Graceful non-blocking background fallback: never show a red banner when background profile sync is restricted
    console.warn(`[ensureFirebaseUserProfile] Non-blocking background sync skipped for ${userPath}:`, error);
    return { role: fallbackRole };
  }
}

/**
 * Builds a deterministic, Firestore-safe document ID from an email when an existing
 * Firebase Auth user's UID is not exposed to the client SDK.
 */
function buildDeterministicAdminDocId(email: string): string {
  const slug = String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  return sanitizeId(`adm_${slug || 'user'}`);
}

/**
 * Writes or updates a Committee Admin record directly in Cloud Firestore
 * (`/committees/{storageCommitteeId}/admins/{adminId}` for tenant committees,
 * and `/admins/{adminId}` when invoked by the verified Primary Owner on legacy).
 */
export async function writeDirectCommitteeAdminToFirestore(
  committee: CommitteeProfile | null,
  account: {
    id: string;
    memberId?: string | null;
    username: string;
    fullName: string;
    email?: string | null;
    firebaseEmail?: string | null;
    firebaseUid?: string | null;
    phone?: string | null;
    role: string;
    accountStatus?: string;
    isActive?: boolean;
  },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    throw new Error('[unauthenticated] Firebase Authentication session is not connected (auth.currentUser is null).');
  }
  const cleanRole: 'admin_main' | 'admin_secondary' | 'committee_admin' =
    account.role === 'admin_main'
      ? 'admin_main'
      : account.role === 'admin_secondary'
      ? 'admin_secondary'
      : 'committee_admin';
  const cleanStatus: 'active' | 'suspended' | 'pending' =
    account.accountStatus === 'suspended' || account.isActive === false
      ? 'suspended'
      : account.accountStatus === 'pending'
      ? 'pending'
      : 'active';
  const cleanName = clip(account.fullName || 'Committee Admin', 120);
  const cleanEmail = clip(account.firebaseEmail || account.email || (account.username?.includes('@') ? account.username : ''), 254).toLowerCase();
  const cleanUsername = clip(account.username || cleanEmail || account.id, 64).padEnd(3, '_');
  const cleanPhone = clip(account.phone || '', 32);
  const cleanMemberId = account.memberId ? sanitizeId(account.memberId) : '';
  const adminDocId = sanitizeId(account.firebaseUid || account.id || buildDeterministicAdminDocId(cleanEmail || cleanUsername));

  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const targetCid = isLegacy ? 'CMT-SGN-0001' : cid;
  let savedToCommitteeSubcol = false;

  // Persist into /committees/{targetCid}/admins/{adminDocId} for BOTH tenant committees AND legacy CMT-SGN-0001
  // (works even when a promoted Member has no email address or Owner logged in via Owner ID/Password)
  if (isValidCommitteeIdFormat(targetCid)) {
    if (!isLegacy) {
      await ensureCommitteeDocInitializedIfOwner(committee, activeFbUser);
    }
    const adminPath = `committees/${targetCid}/admins/${adminDocId}`;
    const ref = doc(db, 'committees', targetCid, 'admins', adminDocId);
    try {
      const existing = await getDoc(ref).catch(() => null);
      if (existing && existing.exists()) {
        const upd: Record<string, unknown> = {
          fullName: cleanName.length >= 2 ? cleanName : 'Committee Admin',
          role: cleanRole,
          status: cleanStatus,
          updatedAt: serverTimestamp(),
        };
        if (cleanPhone) upd.phoneMasked = maskPhone(cleanPhone);
        if (cleanEmail) upd.email = cleanEmail;
        if (cleanMemberId) upd.memberId = cleanMemberId;
        if (account.firebaseUid) upd.firebaseUid = clip(account.firebaseUid, 128);
        await updateDoc(ref, upd);
      } else {
        const payload: Record<string, unknown> = {
          id: adminDocId,
          committeeId: targetCid,
          ownerUid: isLegacy ? activeFbUser.uid : resolveTenantOwnerUid(committee, activeFbUser),
          fullName: cleanName.length >= 2 ? cleanName : 'Committee Admin',
          username: cleanUsername,
          role: cleanRole,
          status: cleanStatus,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (cleanPhone) payload.phoneMasked = maskPhone(cleanPhone);
        if (cleanEmail) payload.email = cleanEmail;
        if (cleanMemberId) payload.memberId = cleanMemberId;
        if (account.firebaseUid) payload.firebaseUid = clip(account.firebaseUid, 128);
        await setDoc(ref, payload);
      }
      savedToCommitteeSubcol = true;
      if (!isLegacy) return true;
    } catch (error) {
      if (!isLegacy) {
        handleFirestoreError(error, OperationType.WRITE, adminPath);
      }
      // On legacy, if caller is NOT the Google-verified Primary Owner, surface the exact error immediately
      // instead of silently returning false and discarding the admin on reload.
      if (!(activeFbUser.emailVerified && isPrimaryFirebaseAdmin(activeFbUser) && cleanEmail)) {
        handleFirestoreError(error, OperationType.WRITE, adminPath);
      }
    }
  }

  // Legacy Primary Owner committee: ALSO mirror into root /admins/{adminDocId} when Primary Owner + email is present
  if (isLegacy) {
    if (activeFbUser.emailVerified && isPrimaryFirebaseAdmin(activeFbUser) && cleanEmail) {
      const ref = doc(db, 'admins', adminDocId);
      try {
        const existing = await getDoc(ref).catch(() => null);
        if (existing && existing.exists()) {
          await updateDoc(ref, {
            fullName: cleanName,
            role: cleanRole,
            ...(cleanPhone ? { phone: clip(cleanPhone, 24) } : {}),
            updatedAt: serverTimestamp(),
          });
        } else {
          let nextSlot = 2;
          try {
            const adminsSnap = await getDocs(collection(db, 'admins'));
            const usedSlots = new Set<number>();
            adminsSnap.forEach((docSnap) => {
              const s = Number(docSnap.data()?.slot || 0);
              if (s >= 1 && s <= 20) usedSlots.add(s);
            });
            while (usedSlots.has(nextSlot) && nextSlot < 20) nextSlot += 1;
          } catch {
            nextSlot = 2;
          }
          const adminPayload: Record<string, unknown> = {
            uid: adminDocId,
            email: cleanEmail,
            fullName: cleanName,
            role: cleanRole,
            slot: nextSlot,
            assignedByUid: activeFbUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (cleanPhone) adminPayload.phone = clip(cleanPhone, 24);
          await setDoc(ref, adminPayload);
        }
        return true;
      } catch (error) {
        if (!savedToCommitteeSubcol) {
          handleFirestoreError(error, OperationType.WRITE, `admins/${adminDocId}`);
        }
      }
    }
    return savedToCommitteeSubcol;
  }

  return savedToCommitteeSubcol;
}

export async function deleteDirectCommitteeAdminInFirestore(
  committee: CommitteeProfile | null,
  adminId: string,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    throw new Error('[unauthenticated] Firebase Cloud session is not connected.');
  }
  const cleanId = sanitizeId(adminId);
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const targetCid = isLegacy ? 'CMT-SGN-0001' : cid;
  let deletedAny = false;

  if (isValidCommitteeIdFormat(targetCid)) {
    try {
      await deleteDoc(doc(db, 'committees', targetCid, 'admins', cleanId));
      deletedAny = true;
      if (!isLegacy) return true;
    } catch (error) {
      if (!isLegacy) {
        handleFirestoreError(error, OperationType.DELETE, `committees/${targetCid}/admins/${cleanId}`);
      }
    }
  }
  if (isLegacy && activeFbUser.emailVerified && isPrimaryFirebaseAdmin(activeFbUser)) {
    try {
      await deleteDoc(doc(db, 'admins', cleanId));
      deletedAny = true;
    } catch (error) {
      if (!deletedAny) {
        handleFirestoreError(error, OperationType.DELETE, `admins/${cleanId}`);
      }
    }
  }
  return deletedAny;
}

/**
 * Assigns a newly created or existing Firebase Auth user's Admin role in Firestore:
 * - For tenant committees: writes `/committees/{committeeId}/admins/{adminDocId}`
 * - For Primary Owner: ALSO writes `/users/{uid}`, `/admins/{uid}`, and `/audit_logs/{id}`
 * Works cleanly for both Google-verified Owners and Email/Password tenant Owners, and handles
 * existing Firebase Auth users (`existingAuthUser: true`) without failing.
 */
export async function assignFirestoreAdminRole(params: {
  uid: string;
  email: string;
  fullName: string;
  phone?: string;
  role: 'admin_main' | 'admin_secondary' | 'committee_admin';
  assignedByName?: string;
  committee?: CommitteeProfile | null;
  existingAuthUser?: boolean;
}): Promise<{ slot: number; auditLogId: string; adminDocId: string }> {
  let fbUser = auth.currentUser;
  if (!fbUser) {
    const ensured = await ensureFirebaseAuthSession({
      mode: 'anonymous',
      emitErrorOnFailure: false,
    });
    fbUser = ensured.user || auth.currentUser;
  }
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    throw new Error('[unauthenticated] Please sign in with your Committee Owner Firebase account before assigning Admin roles in Firestore.');
  }

  const cleanEmail = clip(params.email, 254).toLowerCase();
  const cleanName = clip(params.fullName, 120);
  const cleanPhone = clip(params.phone || '', 24);
  const cleanRole: 'admin_main' | 'admin_secondary' | 'committee_admin' =
    params.role === 'admin_main' || params.role === 'admin_secondary' ? params.role : 'committee_admin';

  const targetUid = params.uid ? sanitizeId(params.uid) : buildDeterministicAdminDocId(cleanEmail);
  const { cid, isLegacy } = resolveCommitteeScope(params.committee || null);
  const targetCid = isLegacy ? 'CMT-SGN-0001' : cid;
  const auditLogId = sanitizeId(`aud_admin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

  // 1) Always await setDoc inside `/committees/{targetCid}/admins/{targetUid}` for BOTH tenant committees AND CMT-SGN-0001
  if (isValidCommitteeIdFormat(targetCid)) {
    const saved = await writeDirectCommitteeAdminToFirestore(
      params.committee || null,
      {
        id: targetUid,
        username: cleanEmail,
        fullName: cleanName,
        email: cleanEmail,
        firebaseEmail: cleanEmail,
        firebaseUid: params.uid || undefined,
        phone: cleanPhone,
        role: cleanRole,
        accountStatus: 'active',
        isActive: true,
      },
      fbUser
    );
    if (!saved) {
      throw new Error(`[permission-denied] Could not save Admin record to committees/${targetCid}/admins/${targetUid}.`);
    }
  }

  // 2) For Primary Owner (Google-verified), ALSO persist in root `/users/{uid}`, `/admins/{uid}`, and `/audit_logs/{id}`
  let nextSlot = 2;
  if (fbUser.emailVerified && isPrimaryFirebaseAdmin(fbUser)) {
    try {
      const adminsSnap = await getDocs(collection(db, 'admins'));
      const usedSlots = new Set<number>();
      adminsSnap.forEach((docSnap) => {
        const s = Number(docSnap.data()?.slot || 0);
        if (s >= 1 && s <= 20) usedSlots.add(s);
      });
      while (usedSlots.has(nextSlot) && nextSlot < 20) {
        nextSlot += 1;
      }
    } catch {
      nextSlot = 2;
    }

    const triggeredAt = new Date().toISOString();
    const existingUserSnap = await getDoc(doc(db, 'users', targetUid)).catch(() => null);
    const existingAdminSnap = await getDoc(doc(db, 'admins', targetUid)).catch(() => null);

    const auditPayload: Record<string, unknown> = {
      id: auditLogId,
      timestamp: triggeredAt,
      adminId: clip(fbUser.uid, 128),
      adminName: clip(params.assignedByName || fbUser.displayName || fbUser.email || 'App Owner', 120),
      action: params.existingAuthUser ? 'OWNER_FIREBASE_ADMIN_LINKED' : 'OWNER_FIREBASE_ADMIN_PROVISIONED',
      entityType: 'admins',
      entityId: targetUid,
      reason: clip(
        `Owner ${params.existingAuthUser ? 'linked existing' : 'created'} Firebase Auth Admin (${cleanEmail}) and assigned Firestore role ${cleanRole}`,
        500
      ),
      afterData: clip(
        JSON.stringify({
          uid: targetUid,
          email: cleanEmail,
          fullName: cleanName,
          phone: cleanPhone,
          role: cleanRole,
          slot: nextSlot,
          committeeId: cid,
          assignedByUid: fbUser.uid,
        }),
        4000
      ),
      createdAt: serverTimestamp(),
    };

    try {
      const batch = writeBatch(db);
      if (existingUserSnap && existingUserSnap.exists()) {
        batch.update(doc(db, 'users', targetUid), {
          displayName: cleanName,
          role: cleanRole,
          ...(cleanPhone ? { phone: cleanPhone } : {}),
          updatedAt: serverTimestamp(),
        });
      } else {
        const userPayload: Record<string, unknown> = {
          uid: targetUid,
          email: cleanEmail,
          displayName: cleanName,
          role: cleanRole,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (cleanPhone) userPayload.phone = cleanPhone;
        batch.set(doc(db, 'users', targetUid), userPayload);
      }

      if (existingAdminSnap && existingAdminSnap.exists()) {
        batch.update(doc(db, 'admins', targetUid), {
          fullName: cleanName,
          role: cleanRole,
          ...(cleanPhone ? { phone: cleanPhone } : {}),
          updatedAt: serverTimestamp(),
        });
      } else {
        const adminPayload: Record<string, unknown> = {
          uid: targetUid,
          email: cleanEmail,
          fullName: cleanName,
          role: cleanRole,
          slot: nextSlot,
          assignedByUid: fbUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (cleanPhone) adminPayload.phone = cleanPhone;
        batch.set(doc(db, 'admins', targetUid), adminPayload);
      }

      batch.set(doc(db, 'audit_logs', auditLogId), auditPayload);
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `users/${targetUid},admins/${targetUid}`);
    }
  }

  return { slot: nextSlot, auditLogId, adminDocId: targetUid };
}

export async function syncCommitteeLedgerToFirestore(
  payload: CloudSyncPayload,
  fbUser: FirebaseUser,
  knownCounts?: FirestoreKnownCounts | null
): Promise<{ syncedCollections: number; syncedDocuments: number; blockedEmptyOverwrite?: boolean }> {
  const guard = shouldBlockEmptyFirestoreOverwrite(payload, knownCounts);
  if (guard.blocked) {
    console.warn('[FirestoreGuard]', guard.reason);
    return { syncedCollections: 0, syncedDocuments: 0, blockedEmptyOverwrite: true };
  }

  const allowed = await isFirebaseAdminUser(fbUser);
  if (!allowed) {
    throw new Error('Only authorized Firebase Administrators can push records to Cloud Firestore.');
  }

  let syncedDocuments = 0;

  // Helper to commit batches safely under 450 operations per batch
  let batch = writeBatch(db);
  let opsInBatch = 0;

  async function commitCurrentBatch(pathLabel: string) {
    if (opsInBatch === 0) return;
    try {
      await batch.commit();
      syncedDocuments += opsInBatch;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, pathLabel);
    }
    batch = writeBatch(db);
    opsInBatch = 0;
  }

  async function queueSet(colName: string, docId: string, data: Record<string, unknown>) {
    batch.set(doc(db, colName, docId), data);
    opsInBatch += 1;
    if (opsInBatch >= 400) {
      await commitCurrentBatch(colName);
    }
  }

  // 1. App Settings (+ Protected Branding when signed in as Primary Owner)
  if (payload.settings) {
    const s = payload.settings;
    const isOwner = isPrimaryFirebaseAdmin(fbUser);
    const settingsDoc: Record<string, unknown> = {
      committeeName: clip(s.committeeName || 'All-in-One Committee & Trust Hisaab Management', 200),
      committeeAddress: clip(
        s.committeeAddress || 'Manage Donations, Receipts, Expenses & Member Records with Complete Transparency.',
        300
      ),
      defaultLanguage: s.defaultLanguage === 'hi' || s.defaultLanguage === 'ur' ? s.defaultLanguage : 'en',
      memberLoginEnabled: s.memberLoginEnabled !== false,
      autoBackupEnabled: s.autoBackupEnabled !== false,
      dualApprovalEnabled: Boolean(s.dualApprovalEnabled),
      dualApprovalLimit: Math.max(500, Math.min(10000000, Number(s.dualApprovalLimit || 5000))),
      reminderDayOfMonth: Math.max(1, Math.min(28, Math.round(Number(s.reminderDayOfMonth || 5)))),
      reminderFrequency:
        s.reminderFrequency === 'weekly' || s.reminderFrequency === 'biweekly' ? s.reminderFrequency : 'monthly',
      defaultMonthlyContribution: Math.max(10, Math.min(100000, Number(s.defaultMonthlyContribution || 500))),
      hideMemberPhonesForMembers: Boolean(s.hideMemberPhonesForMembers),
      isDemoDataActive: Boolean(s.isDemoDataActive),
      lastSyncedBy: clip(fbUser.email || fbUser.uid, 128),
      updatedAt: serverTimestamp(),
    };
    if (isOwner) {
      settingsDoc.appMainName = clip(s.appMainName || 'AMANAT', 100);
      settingsDoc.appMainNameLocked = s.appMainNameLocked !== false;
    }
    if (s.appLogoUrl && s.appLogoUrl.length <= 1000 && !s.appLogoUrl.startsWith('data:')) {
      settingsDoc.appLogoUrl = clip(s.appLogoUrl, 1000);
    }
    if (s.appLogoStoragePath) {
      settingsDoc.appLogoStoragePath = clip(s.appLogoStoragePath, 300);
    }
    await queueSet('app_settings', 'default', settingsDoc);

    if (isOwner) {
      await queueSet('protected_branding', 'default', {
        id: 'default',
        appMainName: clip(s.appMainName || 'AMANAT', 100),
        appMainNameLocked: s.appMainNameLocked !== false,
        ownerEmail: clip(PRIMARY_ADMIN_EMAIL, 254),
        updatedBy: clip(fbUser.email || fbUser.uid, 128),
        updatedAt: serverTimestamp(),
      });
    }
  }

  // 2. Virtual Funds (all 10 existing + any custom ledgers)
  for (const f of payload.funds) {
    const id = sanitizeId(f.id);
    await queueSet('funds', id, {
      id,
      code: clip(f.code || id, 32),
      nameEn: clip(f.nameEn || 'Fund', 120),
      nameHi: clip(f.nameHi, 120),
      nameUr: clip(f.nameUr, 120),
      scope: ['masjid', 'madrasa', 'restricted', 'general'].includes(f.scope) ? f.scope : 'general',
      isRestricted: Boolean(f.isRestricted),
      restrictedRule: clip(f.restrictedRule, 300),
      description: clip(f.description || '', 400),
      isActive: f.isActive !== false,
      openingBalance: Number(f.openingBalance || 0),
      totalIncome: Math.max(0, Number(f.totalIncome || 0)),
      totalExpense: Math.max(0, Number(f.totalExpense || 0)),
      transfersIn: Math.max(0, Number(f.transfersIn || 0)),
      transfersOut: Math.max(0, Number(f.transfersOut || 0)),
      currentBalance: Number(f.currentBalance || 0),
      updatedAt: serverTimestamp(),
    });
  }

  // 3. Committee Members (masked phones only for PII protection) + Monthly Contributions
  for (const m of payload.members) {
    const id = sanitizeId(m.id);
    const joiningDate = clip(m.joiningDate, 10).length === 10 ? clip(m.joiningDate, 10) : '2025-01-01';
    const memberDoc: Record<string, unknown> = {
      id,
      memberCode: clip(m.memberCode || id, 32),
      fullName: clip(m.fullName || 'Member', 120),
      phoneMasked: maskPhone(m.phone),
      village: clip(m.village, 160),
      monthlyAmount: Math.max(1, Math.min(1000000, Number(m.monthlyAmount || 500))),
      contributionFrequency: ['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(String(m.contributionFrequency || ''))
        ? m.contributionFrequency
        : 'monthly',
      contributionPeriodMonths: [1, 3, 6, 12].includes(Number(m.contributionPeriodMonths))
        ? Number(m.contributionPeriodMonths)
        : 1,
      joiningDate,
      status: m.status === 'inactive' ? 'inactive' : 'active',
      totalExpected: Math.max(0, Number(m.totalExpected || 0)),
      totalPaid: Math.max(0, Number(m.totalPaid || 0)),
      outstandingAmount: Math.max(0, Number(m.outstandingAmount || 0)),
      pendingMonthsCount: Math.max(0, Math.min(600, Math.round(Number(m.pendingMonthsCount || 0)))),
      isDemo: Boolean(m.isDemo),
      updatedAt: serverTimestamp(),
    };
    if (m.pendingSince) {
      memberDoc.pendingSince = clip(m.pendingSince, 16);
    }
    if (m.profilePhotoUrl && m.profilePhotoUrl.length <= 1000 && !m.profilePhotoUrl.startsWith('data:')) {
      memberDoc.profilePhotoUrl = clip(m.profilePhotoUrl, 1000);
    }
    if (m.profilePhotoStoragePath) {
      memberDoc.profilePhotoStoragePath = clip(m.profilePhotoStoragePath, 300);
    }
    await queueSet('members', id, memberDoc);

    // Sync ALL contribution months per member (never truncate historical months)
    for (const mh of m.monthHistory || []) {
      if (!/^[0-9]{4}-[0-9]{2}$/.test(mh.monthKey)) continue;
      const cid = sanitizeId(`${id}_${mh.monthKey}`);
      const cStatus =
        mh.dueStatus && ['paid', 'partial', 'unpaid', 'overdue'].includes(mh.dueStatus)
          ? mh.dueStatus
          : mh.status;
      const cDoc: Record<string, unknown> = {
        id: cid,
        memberId: id,
        memberCode: clip(m.memberCode || id, 32),
        memberName: clip(m.fullName || 'Member', 120),
        monthKey: mh.monthKey,
        expectedAmount: Math.max(1, Math.min(1000000, Number(mh.expected || m.monthlyAmount || 500))),
        paidAmount: Math.max(0, Math.min(1000000, Number(mh.paid || 0))),
        remainingAmount: Math.max(0, Math.min(1000000, Number(mh.remaining || 0))),
        status: ['paid', 'partial', 'unpaid', 'overdue'].includes(cStatus) ? cStatus : 'unpaid',
        updatedAt: serverTimestamp(),
      };
      if (mh.paidDate) cDoc.paidDate = clip(mh.paidDate, 32);
      if (mh.txnNumber) cDoc.txnNumber = clip(mh.txnNumber, 48);
      await queueSet('contributions', cid, cDoc);
    }
  }

  // 4. Bank Accounts
  for (const b of payload.bankAccounts) {
    const id = sanitizeId(b.id);
    const bDoc: Record<string, unknown> = {
      id,
      bankName: clip(b.bankName || 'Bank Account', 120),
      accountName: clip(b.accountName || 'Committee Account', 160),
      accountNumber: clip(b.accountNumber, 40).padEnd(4, '0'),
      ifsc: clip(b.ifsc, 20).padEnd(4, '0'),
      branch: clip(b.branch, 120),
      upiId: clip(b.upiId, 120),
      fundScope: clip(b.fundScope, 120),
      openingBalance: Number(b.openingBalance || 0),
      currentBalance: Number(b.currentBalance || 0),
      instructions: clip(b.instructions, 500),
      isActive: Boolean(b.isActive),
      isDemo: Boolean(b.isDemo),
      updatedAt: serverTimestamp(),
    };
    if (b.qrCodeUrl && b.qrCodeUrl.length <= 500 && !b.qrCodeUrl.startsWith('data:')) {
      bDoc.qrCodeUrl = clip(b.qrCodeUrl, 500);
    }
    await queueSet('bank_accounts', id, bDoc);
  }

  // 5. Staff Salaries
  for (const st of payload.staff) {
    const id = sanitizeId(st.id);
    const jDate = clip(st.joiningDate, 10).length === 10 ? clip(st.joiningDate, 10) : '2025-01-01';
    await queueSet('salaries', id, {
      id,
      name: clip(st.name || 'Staff Member', 120),
      designation: clip(st.designation || 'Staff', 100),
      institution: st.institution === 'madrasa' ? 'madrasa' : 'masjid',
      fundId: sanitizeId(st.fundId),
      monthlySalary: Math.max(1, Math.min(1000000, Number(st.monthlySalary || 1000))),
      joiningDate: jDate,
      status: st.status === 'inactive' ? 'inactive' : 'active',
      totalPayable: Math.max(0, Number(st.totalPayable || 0)),
      totalPaid: Math.max(0, Number(st.totalPaid || 0)),
      totalPending: Math.max(0, Number(st.totalPending || 0)),
      maxPendingDays: Math.max(0, Math.round(Number(st.maxPendingDays || 0))),
      isDemo: Boolean(st.isDemo),
      updatedAt: serverTimestamp(),
    });
  }

  // 6. Committee Positions
  for (const pos of payload.positions) {
    const id = sanitizeId(pos.id);
    await queueSet('committee_members', id, {
      id,
      roleKey: ['sadar', 'secretary', 'treasurer', 'vice_president', 'member'].includes(pos.roleKey)
        ? pos.roleKey
        : 'member',
      designationEn: clip(pos.designationEn || 'Committee Member', 120),
      designationHi: clip(pos.designationHi, 120),
      designationUr: clip(pos.designationUr, 120),
      fullName: clip(pos.fullName || 'Committee Member', 120),
      appointmentDate: clip(pos.appointmentDate, 32),
      termStart: clip(pos.termStart, 32),
      termEnd: clip(pos.termEnd, 32),
      isActive: Boolean(pos.isActive),
      updatedByName: clip(pos.updatedByName, 120),
      isDemo: Boolean(pos.isDemo),
      updatedAt: serverTimestamp(),
    });
  }

  await commitCurrentBatch('core_ledgers');

  // 7. Monthly Closings (respecting locked-month rules)
  for (const cl of payload.closings) {
    if (!/^[0-9]{4}-[0-9]{2}$/.test(cl.monthKey)) continue;
    const ref = doc(db, 'monthly_closings', cl.monthKey);
    const path = `monthly_closings/${cl.monthKey}`;
    try {
      const snap = await getDoc(ref);
      if (snap.exists() && snap.data()?.isLocked === true && cl.isLocked === true) {
        continue;
      }
      const clDoc: Record<string, unknown> = {
        monthKey: cl.monthKey,
        isLocked: Boolean(cl.isLocked),
        totalIncome: Math.max(0, Number(cl.totalIncome || 0)),
        totalExpense: Math.max(0, Number(cl.totalExpense || 0)),
        outstandingContributions: Math.max(0, Number(cl.outstandingContributions || 0)),
        pendingSalaries: Math.max(0, Number(cl.pendingSalaries || 0)),
        closingBalance: Number(cl.closingBalance || 0),
        updatedAt: serverTimestamp(),
      };
      if (cl.closedByName) clDoc.closedByName = clip(cl.closedByName, 120);
      if (cl.reopenReason && cl.reopenReason.trim().length >= 5) {
        clDoc.reopenReason = clip(cl.reopenReason, 400);
      }
      await setDoc(ref, clDoc);
      syncedDocuments += 1;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  // 8. Transactions (sync ALL transactions without arbitrary truncation; preserve create-only createdAt)
  for (const txn of payload.transactions) {
    const id = sanitizeId(txn.id);
    const ref = doc(db, 'transactions', id);
    const path = `transactions/${id}`;
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const tDate = clip(txn.date, 10).length === 10 ? clip(txn.date, 10) : '2026-01-01';
        const mKey = /^[0-9]{4}-[0-9]{2}$/.test(txn.monthKey) ? txn.monthKey : tDate.slice(0, 7);
        const tDoc: Record<string, unknown> = {
          id,
          txnNumber: clip(txn.txnNumber || id, 48),
          date: tDate,
          monthKey: mKey,
          type: ['income', 'expense', 'transfer', 'reversal'].includes(txn.type) ? txn.type : 'income',
          category: clip(txn.category || 'General', 80),
          fundId: sanitizeId(txn.fundId),
          paymentMethod: ['Cash', 'UPI', 'Bank'].includes(txn.paymentMethod) ? txn.paymentMethod : 'Cash',
          amount: Math.max(0.01, Math.min(100000000, Number(txn.amount || 1))),
          partyName: clip(txn.partyName || 'Committee Member', 160),
          description: clip(txn.description, 500),
          status: ['approved', 'pending_approval', 'rejected', 'reversed'].includes(txn.status)
            ? txn.status
            : 'approved',
          createdBy: clip(txn.createdBy || fbUser.uid, 128),
          createdByName: clip(txn.createdByName || 'Administrator', 120),
          isDemo: Boolean(txn.isDemo),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (txn.targetFundId) tDoc.targetFundId = sanitizeId(txn.targetFundId);
        if (txn.bankAccountId) tDoc.bankAccountId = sanitizeId(txn.bankAccountId);
        if (txn.approvedBy) tDoc.approvedBy = clip(txn.approvedBy, 128);
        if (txn.approvedByName) tDoc.approvedByName = clip(txn.approvedByName, 120);
        await setDoc(ref, tDoc);
        syncedDocuments += 1;

        // Mirror pending >₹5,000 expense into /approvals collection
        if (txn.status === 'pending_approval') {
          const appRef = doc(db, 'approvals', id);
          const appSnap = await getDoc(appRef);
          if (!appSnap.exists()) {
            await setDoc(appRef, {
              id,
              txnId: id,
              txnNumber: clip(txn.txnNumber, 48),
              amount: Math.max(0.01, Math.min(100000000, Number(txn.amount || 1))),
              fundId: sanitizeId(txn.fundId),
              partyName: clip(txn.partyName || 'Vendor', 160),
              status: 'pending',
              createdByUid: fbUser.uid,
              createdByName: clip(txn.createdByName || fbUser.displayName || 'Administrator', 120),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            syncedDocuments += 1;
          }
        }
      } else {
        const curStatus = snap.data()?.status;
        if (
          curStatus !== txn.status &&
          (curStatus === 'pending_approval' || curStatus === 'approved') &&
          ['approved', 'rejected', 'reversed'].includes(txn.status)
        ) {
          const upd: Record<string, unknown> = {
            status: txn.status,
            updatedAt: serverTimestamp(),
          };
          if (txn.approvedBy) upd.approvedBy = clip(txn.approvedBy, 128);
          if (txn.approvedByName) upd.approvedByName = clip(txn.approvedByName, 120);
          await updateDoc(ref, upd);
          syncedDocuments += 1;
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  // 9. Payment Submissions (never upload large base64 screenshots to Firestore; store URL reference + UTR)
  for (const sub of payload.submissions.slice(0, 60)) {
    const id = sanitizeId(sub.id);
    const ref = doc(db, 'payment_submissions', id);
    const path = `payment_submissions/${id}`;
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const subDoc: Record<string, unknown> = {
          id,
          memberId: sanitizeId(sub.memberId),
          memberCode: clip(sub.memberCode || 'DONOR', 32),
          memberName: clip(sub.memberName || 'Committee Member', 120),
          submittedByUid: fbUser.uid,
          paymentCategory: sub.paymentCategory === 'donation' ? 'donation' : 'monthly_contribution',
          amount: Math.max(1, Math.min(10000000, Number(sub.amount || 1))),
          fundId: sanitizeId(sub.fundId),
          utrReference: clip(sub.utrReference || 'UTR000', 80).padEnd(6, '0'),
          notes: clip(sub.notes, 400),
          status: ['pending_verification', 'verified', 'rejected'].includes(sub.status)
            ? sub.status
            : 'pending_verification',
          bankVerifiedConfirmed: Boolean(sub.bankVerifiedConfirmed),
          isDemo: Boolean(sub.isDemo),
          submittedAt: clip(sub.submittedAt || new Date().toISOString(), 40),
          updatedAt: serverTimestamp(),
        };
        if (sub.screenshotUrl && sub.screenshotUrl.length <= 500 && !sub.screenshotUrl.startsWith('data:')) {
          subDoc.screenshotUrl = clip(sub.screenshotUrl, 500);
        }
        if (sub.verifiedByName) subDoc.verifiedByName = clip(sub.verifiedByName, 120);
        if (sub.rejectionNote) subDoc.rejectionNote = clip(sub.rejectionNote, 400);
        if (sub.linkedTxnNumber) subDoc.linkedTxnNumber = clip(sub.linkedTxnNumber, 48);
        if (sub.receiptNumber) subDoc.receiptNumber = clip(sub.receiptNumber, 48);
        await setDoc(ref, subDoc);
        syncedDocuments += 1;
      } else if (
        snap.data()?.status === 'pending_verification' &&
        (sub.status === 'verified' || sub.status === 'rejected')
      ) {
        const upd: Record<string, unknown> = {
          status: sub.status,
          bankVerifiedConfirmed: Boolean(sub.bankVerifiedConfirmed),
          updatedAt: serverTimestamp(),
        };
        if (sub.verifiedByName) upd.verifiedByName = clip(sub.verifiedByName, 120);
        if (sub.rejectionNote) upd.rejectionNote = clip(sub.rejectionNote, 400);
        if (sub.linkedTxnNumber) upd.linkedTxnNumber = clip(sub.linkedTxnNumber, 48);
        if (sub.receiptNumber) upd.receiptNumber = clip(sub.receiptNumber, 48);
        await updateDoc(ref, upd);
        syncedDocuments += 1;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  // 10. Notifications (append new notifications only)
  for (const n of payload.notifications.slice(0, 60)) {
    const id = sanitizeId(n.id);
    const ref = doc(db, 'notifications', id);
    const path = `notifications/${id}`;
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const nDoc: Record<string, unknown> = {
          id,
          type: clip(n.type || 'announcement', 60),
          title: clip(n.title || 'Notice', 160),
          message: clip(n.message || 'Committee update', 1000),
          targetRole: ['all', 'admin', 'member'].includes(n.targetRole) ? n.targetRole : 'all',
          isRead: Boolean(n.isRead),
          createdAt: serverTimestamp(),
        };
        if (n.targetMemberId) nDoc.targetMemberId = sanitizeId(n.targetMemberId);
        await setDoc(ref, nDoc);
        syncedDocuments += 1;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  // 11. Immutable Audit Logs (strictly append-only; NEVER update existing logs)
  for (const log of payload.auditLogs.slice(0, 80)) {
    const id = sanitizeId(log.id);
    const ref = doc(db, 'audit_logs', id);
    const path = `audit_logs/${id}`;
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const lDoc: Record<string, unknown> = {
          id,
          timestamp: clip(log.timestamp || new Date().toISOString(), 40),
          adminId: clip(log.adminId || fbUser.uid, 128),
          adminName: clip(log.adminName || 'Administrator', 120),
          action: clip(log.action || 'RECORD_EVENT', 80),
          entityType: clip(log.entityType || 'system', 80),
          entityId: clip(log.entityId || id, 120),
          createdAt: serverTimestamp(),
        };
        if (log.beforeData) lDoc.beforeData = clip(log.beforeData, 4000);
        if (log.afterData) lDoc.afterData = clip(log.afterData, 4000);
        if (log.reason) lDoc.reason = clip(log.reason, 500);
        await setDoc(ref, lDoc);
        syncedDocuments += 1;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  return { syncedCollections: 13, syncedDocuments };
}

export async function appendAuditLogToFirestore(log: {
  id: string;
  timestamp: string;
  adminId: string;
  adminName: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeData?: string | null;
  afterData?: string | null;
  reason?: string;
}): Promise<boolean> {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.emailVerified) {
    return false;
  }

  const isAdmin = await isFirebaseAdminUser(fbUser);
  if (!isAdmin) {
    return false;
  }

  const id = sanitizeId(log.id || `aud_${Date.now()}`);
  const ref = doc(db, 'audit_logs', id);
  const path = `audit_logs/${id}`;

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return true;
    }

    const lDoc: Record<string, unknown> = {
      id,
      timestamp: clip(log.timestamp || new Date().toISOString(), 40),
      adminId: clip(log.adminId || fbUser.uid, 128),
      adminName: clip(log.adminName || fbUser.displayName || fbUser.email || 'Super Admin', 120),
      action: clip(log.action || 'OWNER_PASSWORD_RESET_EMAIL_SENT', 80),
      entityType: clip(log.entityType || 'users', 80),
      entityId: clip(log.entityId || id, 120),
      createdAt: serverTimestamp(),
    };
    if (log.beforeData) lDoc.beforeData = clip(log.beforeData, 4000);
    if (log.afterData) lDoc.afterData = clip(log.afterData, 4000);
    if (log.reason) lDoc.reason = clip(log.reason, 500);

    await setDoc(ref, lDoc);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchRecentFirestoreAuditLogs(maxEntries = 5): Promise<AuditLogRecord[]> {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.emailVerified) {
    return [];
  }

  const safeLimit = Math.max(1, Math.min(Math.floor(maxEntries), 50));
  const path = 'audit_logs';
  try {
    const q = query(collection(db, path), orderBy('timestamp', 'desc'), limit(safeLimit));
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: String(d.id || docSnap.id),
        timestamp: String(d.timestamp || ''),
        adminId: String(d.adminId || ''),
        adminName: String(d.adminName || 'Admin'),
        action: String(d.action || 'SYSTEM_ACTION'),
        entityType: String(d.entityType || 'system'),
        entityId: String(d.entityId || docSnap.id),
        beforeData: typeof d.beforeData === 'string' ? d.beforeData : null,
        afterData: typeof d.afterData === 'string' ? d.afterData : null,
        reason: typeof d.reason === 'string' ? d.reason : '',
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchCloudStatus(fbUser: FirebaseUser | null): Promise<CloudStatusSnapshot> {
  if (!fbUser || !fbUser.emailVerified) {
    return {
      connected: false,
      email: null,
      isFirebaseAdmin: false,
      fundsCount: 0,
      membersCount: 0,
      transactionsCount: 0,
      auditLogsCount: 0,
      lastSyncedAt: null,
    };
  }

  const isAdmin = await isFirebaseAdminUser(fbUser);

  try {
    const [fundsSnap, membersSnap, txnsSnap, auditSnap, settingsSnap] = await Promise.all([
      getDocs(collection(db, 'funds')),
      getDocs(collection(db, 'members')),
      getDocs(collection(db, 'transactions')),
      getDocs(collection(db, 'audit_logs')),
      getDoc(doc(db, 'app_settings', 'default')),
    ]);

    const updatedAt = settingsSnap.exists() ? settingsSnap.data()?.updatedAt : null;
    const lastSyncedAt =
      updatedAt && typeof updatedAt.toDate === 'function' ? updatedAt.toDate().toISOString() : null;

    return {
      connected: true,
      email: fbUser.email,
      isFirebaseAdmin: isAdmin,
      fundsCount: fundsSnap.size,
      membersCount: membersSnap.size,
      transactionsCount: txnsSnap.size,
      auditLogsCount: auditSnap.size,
      lastSyncedAt,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'funds,members,transactions,audit_logs');
  }
}

export function subscribeToFirestoreUpdates(
  onChange: () => void,
  committee?: CommitteeProfile | null,
  fbUser: FirebaseUser | null = auth.currentUser,
  committeeIdFallback?: string | null
): Unsubscribe {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    return () => {};
  }

  const rawCid = String(
    committee?.storageCommitteeId ||
      committee?.committeeId ||
      committeeIdFallback ||
      getCommitteeStorageId(committee)
  )
    .trim()
    .toUpperCase();
  const cid = rawCid || 'CMT-SGN-0001';
  const isLegacy = Boolean(committee?.isLegacy) || cid === 'CMT-SGN-0001';

  if (!isLegacy && !isValidCommitteeIdFormat(cid)) {
    return () => {};
  }

  let disposed = false;
  let debounceTimer: number | null = null;
  const triggerDebounced = () => {
    if (disposed) return;
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
    }
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      if (!disposed) {
        onChange();
      }
    }, 800);
  };

  const unsubs: Unsubscribe[] = [];

  const getDocStamp = (data: Record<string, unknown> | undefined): string => {
    if (!data) return '';
    const updated = data.updatedAt as { seconds?: number; nanoseconds?: number } | string | number | undefined;
    const updatedStr =
      updated && typeof updated === 'object'
        ? `${updated.seconds ?? ''}.${updated.nanoseconds ?? ''}`
        : String(updated ?? '');
    return [
      updatedStr,
      String(data.fullName ?? data.name ?? data.committeeName ?? ''),
      String(data.status ?? ''),
      String(data.role ?? ''),
      String(data.amount ?? data.currentBalance ?? data.openingBalance ?? ''),
      String(data.logoUrl ?? data.profilePhotoUrl ?? data.photoUrl ?? ''),
    ].join('|');
  };

  const attachDocListener = (ref: ReturnType<typeof doc>) => {
    let initialized = false;
    let lastSignature = '';
    unsubs.push(
      onSnapshot(
        ref,
        (snap) => {
          if (disposed) return;
          const nextSignature = snap.exists()
            ? `${snap.id}:${getDocStamp(snap.data() as Record<string, unknown>)}`
            : '__missing__';
          if (!initialized) {
            initialized = true;
            lastSignature = nextSignature;
            return;
          }
          // Ignore local optimistic write echoes and identical snapshot re-emissions
          if (snap.metadata?.hasPendingWrites) return;
          if (nextSignature === lastSignature) return;
          lastSignature = nextSignature;
          if (snap.exists()) {
            triggerDebounced();
          }
        },
        (error) => {
          console.warn('[FirestoreListener] Non-fatal doc listener warning:', error?.message || error);
        }
      )
    );
  };

  const attachQueryListener = (
    primaryQuery: ReturnType<typeof query>,
    fallbackQuery?: ReturnType<typeof query>
  ) => {
    let initialized = false;
    let lastSignature = '';
    let activeUnsub: Unsubscribe | null = null;
    let fellBack = false;

    const subscribeToQuery = (q: ReturnType<typeof query>) => {
      if (disposed) return;
      activeUnsub = onSnapshot(
        q,
        (snap) => {
          if (disposed) return;
          const nextSignature = snap.docs
            .map((d) => `${d.id}:${getDocStamp(d.data() as Record<string, unknown>)}`)
            .sort()
            .join(';;');
          if (!initialized) {
            initialized = true;
            lastSignature = nextSignature;
            return;
          }
          // Ignore local pending-write echoes and identical snapshots (prevents self-triggering loops)
          if (snap.metadata?.hasPendingWrites) return;
          if (nextSignature === lastSignature) return;
          lastSignature = nextSignature;
          triggerDebounced();
        },
        (error) => {
          if (!fellBack && fallbackQuery && !disposed) {
            fellBack = true;
            if (activeUnsub) {
              try {
                activeUnsub();
              } catch {
                // Ignore cleanup warning
              }
            }
            subscribeToQuery(fallbackQuery);
            return;
          }
          console.warn('[FirestoreListener] Non-fatal collection listener warning:', error?.message || error);
        }
      );
    };

    subscribeToQuery(primaryQuery);
    unsubs.push(() => {
      if (activeUnsub) {
        activeUnsub();
        activeUnsub = null;
      }
    });
  };

  // Single authoritative subscription scope: strictly legacy root OR strictly /committees/{cid}/...
  if (isLegacy) {
    attachDocListener(doc(db, 'app_settings', 'default'));
    attachQueryListener(query(collection(db, 'transactions'), limit(50)));
    attachQueryListener(query(collection(db, 'members'), limit(200)));
    attachQueryListener(query(collection(db, 'funds'), limit(50)));
  } else {
    const ownerUid = resolveTenantOwnerUid(committee || null, fbUser);
    attachDocListener(doc(db, 'committees', cid, 'settings', 'default'));
    attachQueryListener(
      query(collection(db, 'committees', cid, 'transactions'), where('committeeId', '==', cid), limit(50)),
      query(
        collection(db, 'committees', cid, 'transactions'),
        where('ownerUid', '==', ownerUid),
        where('committeeId', '==', cid),
        limit(50)
      )
    );
    attachQueryListener(
      query(collection(db, 'committees', cid, 'members'), where('committeeId', '==', cid), limit(200)),
      query(
        collection(db, 'committees', cid, 'members'),
        where('ownerUid', '==', ownerUid),
        where('committeeId', '==', cid),
        limit(200)
      )
    );
    attachQueryListener(
      query(collection(db, 'committees', cid, 'funds'), where('committeeId', '==', cid), limit(50)),
      query(
        collection(db, 'committees', cid, 'funds'),
        where('ownerUid', '==', ownerUid),
        where('committeeId', '==', cid),
        limit(50)
      )
    );
  }

  return () => {
    disposed = true;
    if (debounceTimer !== null) {
      window.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    for (const u of unsubs) {
      try {
        u();
      } catch {
        // Ignore individual listener cleanup error
      }
    }
  };
}

export async function syncPaymentSubmissionToFirestore(sub: {
  id: string;
  memberId: string;
  memberCode: string;
  memberName: string;
  paymentCategory: 'monthly_contribution' | 'donation';
  amount: number;
  fundId: string;
  utrReference: string;
  screenshotUrl?: string;
  notes?: string;
  status: 'pending_verification' | 'verified' | 'rejected';
  verifiedByName?: string | null;
  rejectionNote?: string | null;
  linkedTxnNumber?: string | null;
  receiptNumber?: string | null;
  bankVerifiedConfirmed?: boolean;
  submittedAt: string;
}): Promise<boolean> {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.emailVerified) return false;

  const id = sanitizeId(sub.id);
  const path = `payment_submissions/${id}`;
  const ref = doc(db, 'payment_submissions', id);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        id,
        memberId: sanitizeId(sub.memberId),
        memberCode: clip(sub.memberCode || 'DONOR', 32),
        memberName: clip(sub.memberName || 'Committee Member', 120),
        submittedByUid: fbUser.uid,
        paymentCategory: sub.paymentCategory === 'donation' ? 'donation' : 'monthly_contribution',
        amount: Math.max(1, Math.min(10000000, Number(sub.amount || 1))),
        fundId: sanitizeId(sub.fundId),
        utrReference: clip(sub.utrReference || 'UTR000', 80).padEnd(6, '0'),
        notes: clip(sub.notes || '', 400),
        status: sub.status,
        bankVerifiedConfirmed: Boolean(sub.bankVerifiedConfirmed),
        isDemo: false,
        submittedAt: clip(sub.submittedAt || new Date().toISOString(), 40),
        updatedAt: serverTimestamp(),
      };
      if (sub.screenshotUrl && sub.screenshotUrl.length <= 500 && !sub.screenshotUrl.startsWith('data:')) {
        payload.screenshotUrl = clip(sub.screenshotUrl, 500);
      }
      if (sub.verifiedByName) payload.verifiedByName = clip(sub.verifiedByName, 120);
      if (sub.rejectionNote) payload.rejectionNote = clip(sub.rejectionNote, 400);
      if (sub.linkedTxnNumber) payload.linkedTxnNumber = clip(sub.linkedTxnNumber, 48);
      if (sub.receiptNumber) payload.receiptNumber = clip(sub.receiptNumber, 48);
      await setDoc(ref, payload);
      return true;
    }

    if (snap.data()?.status === 'pending_verification' && (sub.status === 'verified' || sub.status === 'rejected')) {
      const upd: Record<string, unknown> = {
        status: sub.status,
        bankVerifiedConfirmed: Boolean(sub.bankVerifiedConfirmed),
        updatedAt: serverTimestamp(),
      };
      if (sub.verifiedByName) upd.verifiedByName = clip(sub.verifiedByName, 120);
      if (sub.rejectionNote) upd.rejectionNote = clip(sub.rejectionNote, 400);
      if (sub.linkedTxnNumber) upd.linkedTxnNumber = clip(sub.linkedTxnNumber, 48);
      if (sub.receiptNumber) upd.receiptNumber = clip(sub.receiptNumber, 48);
      await updateDoc(ref, upd);
      return true;
    }
    return false;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncBankUpiToFirestore(bank: BankAccountRecord): Promise<boolean> {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.emailVerified) return false;
  const admin = await isFirebaseAdminUser(fbUser);
  if (!admin) return false;

  const id = sanitizeId(bank.id);
  const path = `bank_accounts/${id}`;
  const payload: Record<string, unknown> = {
    id,
    bankName: clip(bank.bankName || 'Bank Account', 120),
    accountName: clip(bank.accountName || 'Committee Account', 160),
    accountNumber: clip(bank.accountNumber, 40).padEnd(4, '0'),
    ifsc: clip(bank.ifsc, 20).padEnd(4, '0'),
    branch: clip(bank.branch, 120),
    upiId: clip(bank.upiId, 120),
    fundScope: clip(bank.fundScope, 120),
    openingBalance: Number(bank.openingBalance || 0),
    currentBalance: Number(bank.currentBalance || 0),
    instructions: clip(bank.instructions, 500),
    isActive: Boolean(bank.isActive),
    isDemo: Boolean(bank.isDemo),
    updatedAt: serverTimestamp(),
  };
  if (bank.qrCodeUrl && bank.qrCodeUrl.length <= 500 && !bank.qrCodeUrl.startsWith('data:')) {
    payload.qrCodeUrl = clip(bank.qrCodeUrl, 500);
  }

  try {
    await setDoc(doc(db, 'bank_accounts', id), payload);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncFundToFirestore(fund: FundSummary): Promise<boolean> {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.emailVerified) return false;
  const admin = await isFirebaseAdminUser(fbUser);
  if (!admin) return false;

  const id = sanitizeId(fund.id);
  const path = `funds/${id}`;
  try {
    await setDoc(doc(db, 'funds', id), {
      id,
      code: clip(fund.code || id, 32),
      nameEn: clip(fund.nameEn || 'Fund', 120),
      nameHi: clip(fund.nameHi, 120),
      nameUr: clip(fund.nameUr, 120),
      scope: ['masjid', 'madrasa', 'restricted', 'general'].includes(fund.scope) ? fund.scope : 'general',
      isRestricted: Boolean(fund.isRestricted),
      restrictedRule: clip(fund.restrictedRule, 300),
      description: clip(fund.description || '', 400),
      isActive: fund.isActive !== false,
      openingBalance: Number(fund.openingBalance || 0),
      totalIncome: Math.max(0, Number(fund.totalIncome || 0)),
      totalExpense: Math.max(0, Number(fund.totalExpense || 0)),
      transfersIn: Math.max(0, Number(fund.transfersIn || 0)),
      transfersOut: Math.max(0, Number(fund.transfersOut || 0)),
      currentBalance: Number(fund.currentBalance || 0),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncSettingsToFirestore(settings: AppSettings): Promise<boolean> {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.emailVerified) return false;
  const admin = await isFirebaseAdminUser(fbUser);
  if (!admin) return false;

  const path = 'app_settings/default';
  const payload: Record<string, unknown> = {
    committeeName: clip(settings.committeeName || 'All-in-One Committee & Trust Hisaab Management', 200),
    committeeAddress: clip(
      settings.committeeAddress || 'Manage Donations, Receipts, Expenses & Member Records with Complete Transparency.',
      300
    ),
    defaultLanguage: settings.defaultLanguage === 'hi' || settings.defaultLanguage === 'ur' ? settings.defaultLanguage : 'en',
    memberLoginEnabled: settings.memberLoginEnabled !== false,
    autoBackupEnabled: settings.autoBackupEnabled !== false,
    dualApprovalEnabled: Boolean(settings.dualApprovalEnabled),
    dualApprovalLimit: Math.max(500, Math.min(10000000, Number(settings.dualApprovalLimit || 5000))),
    reminderDayOfMonth: Math.max(1, Math.min(28, Math.round(Number(settings.reminderDayOfMonth || 5)))),
    reminderFrequency:
      settings.reminderFrequency === 'weekly' || settings.reminderFrequency === 'biweekly'
        ? settings.reminderFrequency
        : 'monthly',
    defaultMonthlyContribution: Math.max(10, Math.min(100000, Number(settings.defaultMonthlyContribution || 500))),
    hideMemberPhonesForMembers: Boolean(settings.hideMemberPhonesForMembers),
    isDemoDataActive: Boolean(settings.isDemoDataActive),
    lastSyncedBy: clip(fbUser.email || fbUser.uid, 128),
    updatedAt: serverTimestamp(),
  };
  if (isPrimaryFirebaseAdmin(fbUser)) {
    payload.appMainName = clip(settings.appMainName || 'AMANAT', 100);
    payload.appMainNameLocked = settings.appMainNameLocked !== false;
  }
  if (settings.appLogoUrl && settings.appLogoUrl.length <= 500 && !settings.appLogoUrl.startsWith('data:')) {
    payload.appLogoUrl = clip(settings.appLogoUrl, 500);
  }
  if (settings.sadarName) payload.sadarName = clip(settings.sadarName, 120);
  if (settings.sadarPhone) payload.sadarPhone = clip(settings.sadarPhone, 24);
  if (settings.sadarPhotoUrl && settings.sadarPhotoUrl.length <= 500 && !settings.sadarPhotoUrl.startsWith('data:')) {
    payload.sadarPhotoUrl = clip(settings.sadarPhotoUrl, 500);
  }
  if (settings.secretaryName) payload.secretaryName = clip(settings.secretaryName, 120);
  if (settings.secretaryPhone) payload.secretaryPhone = clip(settings.secretaryPhone, 24);
  if (
    settings.secretaryPhotoUrl &&
    settings.secretaryPhotoUrl.length <= 500 &&
    !settings.secretaryPhotoUrl.startsWith('data:')
  ) {
    payload.secretaryPhotoUrl = clip(settings.secretaryPhotoUrl, 500);
  }
  try {
    await setDoc(doc(db, 'app_settings', 'default'), payload);
    if (isPrimaryFirebaseAdmin(fbUser)) {
      await setDoc(doc(db, 'protected_branding', 'default'), {
        id: 'default',
        appMainName: clip(settings.appMainName || 'AMANAT', 100),
        appMainNameLocked: settings.appMainNameLocked !== false,
        ownerEmail: clip(PRIMARY_ADMIN_EMAIL, 254),
        updatedBy: clip(fbUser.email || fbUser.uid, 128),
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// =========================================================================
// PHASE 1: MULTI-COMMITTEE ISOLATED FIRESTORE TENANT REGISTRATION & SYNC
// =========================================================================

export async function checkCommitteeIdAvailabilityInFirestore(rawCommitteeId: string): Promise<{
  available: boolean;
  valid: boolean;
  normalizedId: string;
  status: 'available' | 'taken' | 'retired' | 'invalid' | 'unavailable';
  error?: string;
}> {
  const check = validateCustomCommitteeId(rawCommitteeId);
  if (!check.valid) {
    return {
      available: false,
      valid: false,
      normalizedId: check.normalizedId,
      status: 'invalid',
      error: check.error,
    };
  }
  const normalizedId = check.normalizedId;
  try {
    const snap = await getDoc(doc(db, 'committee_id_registry', normalizedId));
    if (snap.exists()) {
      const data = snap.data();
      return {
        available: false,
        valid: true,
        normalizedId,
        status: data?.status === 'retired' ? 'retired' : 'taken',
        error: COMMITTEE_ID_TAKEN_MESSAGE,
      };
    }
    return {
      available: true,
      valid: true,
      normalizedId,
      status: 'available',
    };
  } catch {
    // Graceful fallback when offline or Firestore unavailable — server atomic registry remains authoritative
    return {
      available: true,
      valid: true,
      normalizedId,
      status: 'unavailable',
    };
  }
}

/**
 * Atomically reserves a Committee ID in Firebase Firestore (`/committee_id_registry/{committeeId}`)
 * using `runTransaction` so two concurrent requests can never claim the same ID.
 */
export async function reserveCommitteeIdInFirestore(params: {
  committeeId: string;
  storageCommitteeId?: string;
  fbUser: FirebaseUser;
}): Promise<{ reserved: boolean; alreadyMine?: boolean; taken?: boolean; error?: string }> {
  const { fbUser } = params;
  if (!isFirebaseTenantAuthenticated(fbUser)) {
    return { reserved: false, error: 'Firebase authentication required.' };
  }
  const cid = normalizeCommitteeId(params.committeeId);
  const storageCid = normalizeCommitteeId(params.storageCommitteeId || cid);
  if (!isValidCommitteeIdFormat(cid) || !isValidCommitteeIdFormat(storageCid)) {
    return { reserved: false, error: 'Invalid Committee ID format.' };
  }

  const resRef = doc(db, 'committee_id_registry', cid);
  try {
    const result = await runTransaction(db, async (tx) => {
      const snap = await tx.get(resRef);
      if (snap.exists()) {
        const data = snap.data();
        if (data?.ownerUid === fbUser.uid && data?.status === 'active') {
          return { reserved: true, alreadyMine: true };
        }
        return { reserved: false, taken: true, error: COMMITTEE_ID_TAKEN_MESSAGE };
      }
      tx.set(resRef, {
        committeeId: cid,
        storageCommitteeId: storageCid,
        ownerUid: fbUser.uid,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { reserved: true };
    });
    return result;
  } catch (err: any) {
    return {
      reserved: false,
      error: err instanceof Error ? err.message : 'Unable to reserve Committee ID in Firestore.',
    };
  }
}

/**
 * Atomically updates a committee's active Committee ID in Firebase Firestore without moving or deleting
 * any existing accounting documents:
 * 1) Reserves the new Committee ID in `/committee_id_registry/{newCommitteeId}` (rejects if taken)
 * 2) Retires the old Committee ID in `/committee_id_registry/{oldCommitteeId}` permanently
 * 3) Updates `activeCommitteeId` on `/committees/{storageCommitteeId}` (or `/app_settings/default` for legacy)
 */
export async function renameCommitteeIdInFirestore(params: {
  oldCommitteeId: string;
  newCommitteeId: string;
  storageCommitteeId?: string;
  isLegacy?: boolean;
  fbUser: FirebaseUser;
}): Promise<{ updated: boolean; error?: string }> {
  const { fbUser } = params;
  if (!isFirebaseTenantAuthenticated(fbUser)) {
    return { updated: false, error: 'Firebase authentication required.' };
  }
  const oldCid = normalizeCommitteeId(params.oldCommitteeId);
  const newCid = normalizeCommitteeId(params.newCommitteeId);
  const storageCid = normalizeCommitteeId(params.storageCommitteeId || oldCid);
  const isLegacy = Boolean(params.isLegacy || storageCid === 'CMT-SGN-0001');

  if (!isValidCommitteeIdFormat(oldCid) || !isValidCommitteeIdFormat(newCid)) {
    return { updated: false, error: 'Invalid Committee ID format.' };
  }

  const newResRef = doc(db, 'committee_id_registry', newCid);
  const oldResRef = doc(db, 'committee_id_registry', oldCid);
  const committeeDocRef = isLegacy
    ? doc(db, 'app_settings', 'default')
    : doc(db, 'committees', storageCid);

  try {
    await runTransaction(db, async (tx) => {
      const [newSnap, oldSnap, parentSnap] = await Promise.all([
        tx.get(newResRef),
        tx.get(oldResRef),
        tx.get(committeeDocRef).catch(() => null),
      ]);

      if (newSnap.exists()) {
        const existingData = newSnap.data();
        if (!(existingData?.ownerUid === fbUser.uid && existingData?.storageCommitteeId === storageCid && existingData?.status === 'active')) {
          throw new Error(COMMITTEE_ID_TAKEN_MESSAGE);
        }
      } else {
        tx.set(newResRef, {
          committeeId: newCid,
          storageCommitteeId: storageCid,
          ownerUid: fbUser.uid,
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (oldSnap.exists()) {
        const oldData = oldSnap.data();
        if (oldData?.ownerUid === fbUser.uid && oldData?.status === 'active') {
          tx.update(oldResRef, {
            status: 'retired',
            updatedAt: serverTimestamp(),
          });
        }
      }

      if (parentSnap && parentSnap.exists()) {
        tx.update(committeeDocRef, {
          activeCommitteeId: newCid,
          updatedAt: serverTimestamp(),
        });
      }
    });

    return { updated: true };
  } catch (err: any) {
    return {
      updated: false,
      error: err instanceof Error ? err.message : 'Unable to sync renamed Committee ID to Firestore.',
    };
  }
}

function resolveTenantOwnerUid(
  committee: CommitteeProfile | null,
  fbUser: FirebaseUser,
  existingOwnerUid?: unknown
): string {
  if (typeof existingOwnerUid === 'string' && existingOwnerUid.trim().length > 0) {
    return existingOwnerUid.trim();
  }
  if (committee?.ownerUid && committee.ownerUid.trim().length > 0) {
    return committee.ownerUid.trim();
  }
  return fbUser.uid;
}

/**
 * Ensures /committees/{cid} exists ONLY when the caller is the committee's Owner.
 * Skips owner-only register/update writes when an Admin (whose UID != committee.ownerUid)
 * is saving members, funds, or transactions so Admin writes NEVER fail with permission-denied!
 */
async function ensureCommitteeDocInitializedIfOwner(
  committee: CommitteeProfile | null,
  fbUser: FirebaseUser
): Promise<void> {
  if (!committee || committee.isLegacy) return;
  const storageCid = getCommitteeStorageId(committee);
  if (!isValidCommitteeIdFormat(storageCid) || storageCid === 'CMT-SGN-0001') return;

  // If committee already belongs to a different ownerUid, caller is either an Admin or the Primary Owner
  // signing in from another provider — never overwrite or re-create /committees/{storageCid} with a new owner_lock!
  if (committee.ownerUid && committee.ownerUid !== fbUser.uid) {
    return;
  }

  try {
    const snap = await getDoc(doc(db, 'committees', storageCid));
    if (snap.exists()) {
      return;
    }
  } catch (readErr) {
    // If permission-denied on getDoc, the committee document may already exist under a different ownerUid.
    // Only proceed to registerCommitteeInFirestore if the error is NOT permission-denied or caller is Primary Owner.
    if (extractFirebaseErrorCode(readErr) === 'permission-denied' && !isPrimaryFirebaseAdmin(fbUser)) {
      return;
    }
  }

  try {
    await registerCommitteeInFirestore(committee, fbUser);
  } catch (regErr) {
    // If committee already exists and Primary Owner is simply writing to subcollections (e.g. /admins),
    // do not block the subcollection write when the parent committee doc is already initialized.
    if (extractFirebaseErrorCode(regErr) === 'permission-denied' && isPrimaryFirebaseAdmin(fbUser)) {
      return;
    }
    throw regErr;
  }
}

export async function registerCommitteeInFirestore(
  committee: CommitteeProfile,
  fbUser: FirebaseUser
): Promise<{ synced: boolean; committeeId: string }> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    throw new Error('An authenticated Firebase account is required to register committee records in Cloud Firestore.');
  }
  fbUser = activeFbUser;

  const storageCid = getCommitteeStorageId(committee);
  const activeCid = clip(committee.committeeId, 48).toUpperCase();
  if (!isValidCommitteeIdFormat(storageCid) || !isValidCommitteeIdFormat(activeCid)) {
    throw new Error('Invalid Unique Committee ID format.');
  }

  const committeeRef = doc(db, 'committees', storageCid);
  const lockRef = doc(db, 'committees', storageCid, 'owner_lock', 'primary');
  const settingsRef = doc(db, 'committees', storageCid, 'settings', 'default');
  const auditId = sanitizeId(`aud_reg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const auditRef = doc(db, 'committees', storageCid, 'audit_logs', auditId);

  const safeLogo =
    committee.logoUrl && committee.logoUrl.length <= 1000 && !committee.logoUrl.startsWith('data:')
      ? clip(committee.logoUrl, 1000)
      : '';
  const safeLogoStoragePath = committee.logoStoragePath ? clip(committee.logoStoragePath, 300) : '';

  const safeCommitteeName = clip(committee.committeeName || 'Committee', 200).padEnd(2, '_');
  const safeVillage = clip(committee.village || 'Village', 160).padEnd(2, '_');
  const safeAddress = clip(committee.address || 'Committee Address', 300).padEnd(3, '_');
  const safeOwnerUniqueId = clip(committee.ownerUniqueId || fbUser.uid.slice(0, 12) || 'OWNER', 48).padEnd(4, '0');
  const safeOwnerName = clip(committee.ownerName || fbUser.displayName || 'Committee Owner', 120).padEnd(2, '_');

  const committeePayload: Record<string, unknown> = {
    committeeId: storageCid,
    activeCommitteeId: activeCid,
    committeeName: safeCommitteeName,
    village: safeVillage,
    address: safeAddress,
    ownerUid: fbUser.uid,
    ownerUniqueId: safeOwnerUniqueId,
    ownerName: safeOwnerName,
    ownerMobileMasked: maskPhone(committee.ownerMobile || ''),
    status: 'active',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (safeLogo) committeePayload.logoUrl = safeLogo;
  if (safeLogoStoragePath) committeePayload.logoStoragePath = safeLogoStoragePath;

  const lockPayload: Record<string, unknown> = {
    committeeId: storageCid,
    ownerUid: fbUser.uid,
    ownerUniqueId: safeOwnerUniqueId,
    createdAt: serverTimestamp(),
  };
  if (fbUser.email) lockPayload.ownerEmail = clip(fbUser.email.toLowerCase(), 254);

  const settingsPayload: Record<string, unknown> = {
    committeeId: storageCid,
    committeeName: safeCommitteeName,
    village: safeVillage,
    address: safeAddress,
    defaultLanguage: 'en',
    updatedAt: serverTimestamp(),
  };
  if (safeLogo) settingsPayload.logoUrl = safeLogo;
  if (safeLogoStoragePath) settingsPayload.logoStoragePath = safeLogoStoragePath;

  const auditPayload: Record<string, unknown> = {
    id: auditId,
    committeeId: storageCid,
    ownerUid: fbUser.uid,
    timestamp: new Date().toISOString(),
    actorId: fbUser.uid,
    actorName: clip(committee.ownerName || fbUser.displayName || 'Committee Owner', 120),
    action: 'COMMITTEE_REGISTERED_IN_FIRESTORE',
    entityType: 'committee',
    entityId: activeCid,
    reason: clip(`Single Owner (${committee.ownerUniqueId}) registered isolated committee ${committee.committeeName}`, 500),
    createdAt: serverTimestamp(),
  };

  try {
    // Check if committee doc already exists for this owner; if so, perform a compliant profile update instead
    let existsForOwner = false;
    try {
      const existingSnap = await getDoc(committeeRef);
      if (existingSnap.exists()) {
        existsForOwner = true;
      }
    } catch {
      // Document may not exist yet (get rule checks existing().ownerUid, so missing doc can return permission-denied)
      existsForOwner = false;
    }

    if (existsForOwner) {
      await updateCommitteeProfileInFirestore(committee, fbUser);
      await reserveCommitteeIdInFirestore({
        committeeId: activeCid,
        storageCommitteeId: storageCid,
        fbUser,
      }).catch(() => {});
      return { synced: true, committeeId: activeCid };
    }

    // Atomically reserve the Committee ID in global uniqueness registry first
    await reserveCommitteeIdInFirestore({
      committeeId: activeCid,
      storageCommitteeId: storageCid,
      fbUser,
    }).catch(() => {});

    // Atomic batch: creates /committees/{storageCid} + immutable /owner_lock/primary + /settings/default + /audit_logs/{id}
    const batch = writeBatch(db);
    batch.set(committeeRef, committeePayload);
    batch.set(lockRef, lockPayload);
    batch.set(settingsRef, settingsPayload);
    batch.set(auditRef, auditPayload);
    await batch.commit();

    return { synced: true, committeeId: activeCid };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `committees/${storageCid}`);
  }
}

export async function updateCommitteeProfileInFirestore(
  committee: CommitteeProfile,
  fbUser: FirebaseUser
): Promise<boolean> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    return false;
  }
  fbUser = activeFbUser;

  const storageCid = getCommitteeStorageId(committee);
  const activeCid = clip(committee.committeeId, 48).toUpperCase();
  if (!isValidCommitteeIdFormat(storageCid) || !isValidCommitteeIdFormat(activeCid)) return false;

  const committeeRef = doc(db, 'committees', storageCid);
  const settingsRef = doc(db, 'committees', storageCid, 'settings', 'default');
  const auditId = sanitizeId(`aud_upd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const auditRef = doc(db, 'committees', storageCid, 'audit_logs', auditId);

  const safeLogo =
    committee.logoUrl && committee.logoUrl.length <= 1000 && !committee.logoUrl.startsWith('data:')
      ? clip(committee.logoUrl, 1000)
      : '';
  const safeLogoStoragePath = committee.logoStoragePath ? clip(committee.logoStoragePath, 300) : '';

  const safeCommitteeName = clip(committee.committeeName || 'Committee', 200).padEnd(2, '_');
  const safeVillage = clip(committee.village || 'Village', 160).padEnd(2, '_');
  const safeAddress = clip(committee.address || 'Committee Address', 300).padEnd(3, '_');
  const safeOwnerName = clip(committee.ownerName || fbUser.displayName || 'Committee Owner', 120).padEnd(2, '_');

  const updatePayload: Record<string, unknown> = {
    activeCommitteeId: activeCid,
    committeeName: safeCommitteeName,
    village: safeVillage,
    address: safeAddress,
    ownerName: safeOwnerName,
    ownerMobileMasked: maskPhone(committee.ownerMobile || ''),
    updatedAt: serverTimestamp(),
  };
  if (safeLogo) updatePayload.logoUrl = safeLogo;
  if (safeLogoStoragePath) updatePayload.logoStoragePath = safeLogoStoragePath;

  const settingsPayload: Record<string, unknown> = {
    committeeId: storageCid,
    committeeName: safeCommitteeName,
    village: safeVillage,
    address: safeAddress,
    defaultLanguage: 'en',
    updatedAt: serverTimestamp(),
  };
  if (safeLogo) settingsPayload.logoUrl = safeLogo;
  if (safeLogoStoragePath) settingsPayload.logoStoragePath = safeLogoStoragePath;

  const auditPayload: Record<string, unknown> = {
    id: auditId,
    committeeId: storageCid,
    ownerUid: resolveTenantOwnerUid(committee, fbUser),
    timestamp: new Date().toISOString(),
    actorId: fbUser.uid,
    actorName: clip(committee.ownerName || fbUser.displayName || 'Committee Owner', 120),
    action: 'COMMITTEE_PROFILE_UPDATED',
    entityType: 'committee',
    entityId: activeCid,
    reason: clip(`Owner updated committee profile (${committee.committeeName}, ${committee.village})`, 500),
    createdAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    batch.update(committeeRef, updatePayload);
    batch.set(settingsRef, settingsPayload, { merge: true });
    batch.set(auditRef, auditPayload);
    await batch.commit();
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `committees/${storageCid}`);
  }
}

/**
 * Persists the Owner's server-generated bcrypt password hash (NEVER plaintext) and
 * manual login metadata cleanly onto `/committees/{committeeId}` in Cloud Firestore
 * so Google-created committees support manual Owner login even across server restarts.
 */
export async function saveOwnerManualPasswordCredentialToFirestore(
  committee: CommitteeProfile | null | undefined,
  params: {
    ownerPasswordHash?: string;
    ownerUniqueId?: string;
    ownerEmail?: string;
    ownerName?: string;
  },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!committee || !committee.committeeId) return false;
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    return false;
  }

  const storageCid = getCommitteeStorageId(committee);
  const activeCid = clip(committee.committeeId, 48).toUpperCase();
  if (!isValidCommitteeIdFormat(storageCid) || !isValidCommitteeIdFormat(activeCid)) return false;

  const cleanHash = String(params.ownerPasswordHash || '').trim();
  const hasValidBcryptHash = /^\$2[aby]\$\d{2}\$.{53}$/.test(cleanHash);
  const cleanEmail = clip(params.ownerEmail || committee.ownerEmail || activeFbUser.email || '', 254).toLowerCase();
  const cleanUniqueId = clip(params.ownerUniqueId || committee.ownerUniqueId || 'OWNER-01', 48);
  const cleanOwnerName = clip(params.ownerName || committee.ownerName || activeFbUser.displayName || 'Committee Owner', 120).padEnd(2, '_');

  const committeeRef = doc(db, 'committees', storageCid);
  const ownerLockRef = doc(db, 'committees', storageCid, 'owner_lock', 'primary');

  try {
    const existingSnap = await getDoc(committeeRef);
    if (existingSnap.exists()) {
      const updatePayload: Record<string, unknown> = {
        ownerUniqueId: cleanUniqueId,
        ownerName: cleanOwnerName,
        updatedAt: serverTimestamp(),
      };
      if (cleanEmail) updatePayload.ownerEmail = cleanEmail;
      if (hasValidBcryptHash) {
        updatePayload.ownerPasswordHash = cleanHash;
        updatePayload.manualPasswordEnabled = true;
        updatePayload.ownerPasswordUpdatedAt = serverTimestamp();
      }
      await updateDoc(committeeRef, updatePayload);
      return true;
    }

    // If /committees/{storageCid} was never initialized in Firestore yet (e.g. legacy CMT-SGN-0001),
    // create both the committee profile and immutable owner_lock/primary atomically.
    const batch = writeBatch(db);
    const createPayload: Record<string, unknown> = {
      committeeId: storageCid,
      activeCommitteeId: activeCid,
      committeeName: clip(committee.committeeName || 'Committee', 200).padEnd(2, '_'),
      village: clip(committee.village || 'Village', 160).padEnd(2, '_'),
      address: clip(committee.address || 'Committee Address', 300).padEnd(3, '_'),
      ownerUid: activeFbUser.uid,
      ownerUniqueId: cleanUniqueId,
      ownerName: cleanOwnerName,
      ownerMobileMasked: maskPhone(committee.ownerMobile || ''),
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (committee.logoUrl && committee.logoUrl.length <= 1000 && !committee.logoUrl.startsWith('data:')) {
      createPayload.logoUrl = clip(committee.logoUrl, 1000);
    }
    if (committee.logoStoragePath) {
      createPayload.logoStoragePath = clip(committee.logoStoragePath, 300);
    }
    if (cleanEmail) createPayload.ownerEmail = cleanEmail;
    if (hasValidBcryptHash) {
      createPayload.ownerPasswordHash = cleanHash;
      createPayload.manualPasswordEnabled = true;
      createPayload.ownerPasswordUpdatedAt = serverTimestamp();
    }

    const lockPayload: Record<string, unknown> = {
      committeeId: storageCid,
      ownerUid: activeFbUser.uid,
      ownerUniqueId: cleanUniqueId.length >= 4 ? cleanUniqueId : cleanUniqueId.padEnd(4, '0'),
      createdAt: serverTimestamp(),
    };
    if (cleanEmail) lockPayload.ownerEmail = cleanEmail;

    batch.set(committeeRef, createPayload);
    batch.set(ownerLockRef, lockPayload);
    await batch.commit();
    return true;
  } catch (error) {
    emitFirestoreWriteError(error, 'UPDATE', `committees/${storageCid}`);
    return false;
  }
}

const LAST_COMMITTEE_META_PREFIX = 'amanat_last_committee_v1:';
const SNAPSHOT_CACHE_PREFIX = 'amanat_cloud_snapshot_v1:';

/**
 * Remembers the last verified Committee metadata strictly scoped to a specific Firebase UID
 * so after a 24-hour Render restart the user ALWAYS re-attaches to their exact Committee ID
 * and NEVER gets routed to a newly generated empty committee.
 */
export function saveLastCommitteeMetaForUid(uid: string | null | undefined, committee: CommitteeProfile | null): void {
  if (!uid || !committee || !committee.committeeId) return;
  try {
    const cleanUid = String(uid).trim();
    const cid = normalizeCommitteeId(committee.committeeId);
    const storageCid = getCommitteeStorageId(committee);
    if (!cleanUid || !isValidCommitteeIdFormat(cid)) return;
    // Only cache committees that either match this UID or are the legacy workspace
    if (!committee.isLegacy && committee.ownerUid && committee.ownerUid !== cleanUid) return;
    localStorage.setItem(
      `${LAST_COMMITTEE_META_PREFIX}${cleanUid}`,
      JSON.stringify({
        committeeId: cid,
        storageCommitteeId: storageCid,
        committeeName: committee.committeeName || '',
        village: committee.village || '',
        address: committee.address || '',
        logoUrl: committee.logoUrl || '/assets/amanat-logo.png',
        ownerUniqueId: committee.ownerUniqueId || '',
        ownerName: committee.ownerName || '',
        ownerMobile: committee.ownerMobile || '',
        ownerEmail: committee.ownerEmail || null,
        ownerUid: committee.ownerUid || cleanUid,
        isLegacy: Boolean(committee.isLegacy || storageCid === 'CMT-SGN-0001'),
        status: 'active',
        createdAt: committee.createdAt || '',
        updatedAt: new Date().toISOString(),
      })
    );
  } catch {
    // Ignore storage errors in restricted WebViews
  }
}

export function getLastCommitteeMetaForUid(uid: string | null | undefined): CommitteeProfile | null {
  if (!uid) return null;
  try {
    const cleanUid = String(uid).trim();
    const raw = localStorage.getItem(`${LAST_COMMITTEE_META_PREFIX}${cleanUid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CommitteeProfile;
    if (!parsed || typeof parsed !== 'object' || !parsed.committeeId) return null;
    if (!parsed.isLegacy && parsed.ownerUid && parsed.ownerUid !== cleanUid) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Read-only local display fallback cache strictly isolated by (uid + committeeId).
 * Used ONLY when Firebase/Internet fails temporarily so old data is NEVER replaced with empty 0s.
 * Never written back to Firestore.
 */
export function saveCommitteeSnapshotCache(
  uid: string | null | undefined,
  committeeId: string | null | undefined,
  snapshot: FirestoreHydrationSnapshot
): void {
  if (!uid || !committeeId || !snapshot.hasData || snapshot.loadError) return;
  try {
    const key = `${SNAPSHOT_CACHE_PREFIX}${String(uid).trim()}:${String(committeeId).trim().toUpperCase()}`;
    const safeCopy: FirestoreHydrationSnapshot = {
      ...snapshot,
      loadError: null,
      failedCollections: [],
      partialError: false,
      fetchedAt: snapshot.fetchedAt || new Date().toISOString(),
    };
    localStorage.setItem(key, JSON.stringify(safeCopy));
  } catch {
    // Ignore quota limits — Firestore persistentLocalCache remains primary offline store
  }
}

export function loadCommitteeSnapshotCache(
  uid: string | null | undefined,
  committeeId: string | null | undefined
): FirestoreHydrationSnapshot | null {
  if (!uid || !committeeId) return null;
  try {
    const key = `${SNAPSHOT_CACHE_PREFIX}${String(uid).trim()}:${String(committeeId).trim().toUpperCase()}`;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FirestoreHydrationSnapshot;
    if (!parsed || typeof parsed !== 'object' || !parsed.hasData) return null;
    const expectedCid = String(committeeId).trim().toUpperCase();
    if (parsed.committeeId && String(parsed.committeeId).trim().toUpperCase() !== expectedCid) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Deterministically picks the Owner's primary committee from Firestore:
 * 1) Exact match for preferredCommitteeId (if requested or previously active for this UID)
 * 2) Oldest original committee by createdAt (so a newer empty accidental duplicate is NEVER picked)
 */
export function selectPrimaryCommitteeForOwner(
  committees: CommitteeProfile[],
  preferredCommitteeId?: string | null
): CommitteeProfile | null {
  if (!Array.isArray(committees) || committees.length === 0) return null;
  const preferred = String(preferredCommitteeId || '').trim().toUpperCase();
  if (preferred) {
    const exact = committees.find(
      (c) =>
        String(c.committeeId || '').trim().toUpperCase() === preferred ||
        String(c.storageCommitteeId || '').trim().toUpperCase() === preferred
    );
    if (exact) return exact;
  }
  const sorted = [...committees].sort((a, b) => {
    const ta = a.createdAt ? Date.parse(a.createdAt) : Number.MAX_SAFE_INTEGER;
    const tb = b.createdAt ? Date.parse(b.createdAt) : Number.MAX_SAFE_INTEGER;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return String(a.committeeId || '').localeCompare(String(b.committeeId || ''));
  });
  return sorted[0] || null;
}

export async function fetchOwnedCommitteesFromFirestore(
  fbUser: FirebaseUser,
  options?: { silent?: boolean }
): Promise<CommitteeProfile[]> {
  const silent = options?.silent !== false;
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: false,
    allowAnonymousFallback: false,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) return [];
  const path = 'committees';

  const runQuery = async () => {
    // Pillar 8 Secure List Query: strictly filters by ownerUid == current authenticated user's UID
    const q = query(collection(db, path), where('ownerUid', '==', activeFbUser.uid));
    const snap = await getDocs(q);
    const list: CommitteeProfile[] = snap.docs.map((d) => {
      const data = d.data();
      const storageId = String(data.committeeId || d.id).trim().toUpperCase();
      const activeId = String(data.activeCommitteeId || storageId).trim().toUpperCase();
      return {
        committeeId: activeId,
        storageCommitteeId: storageId,
        committeeName: String(data.committeeName || ''),
        village: String(data.village || ''),
        address: String(data.address || ''),
        logoUrl: String(data.logoUrl || '/assets/amanat-logo.png'),
        logoStoragePath: String(data.logoStoragePath || ''),
        ownerUniqueId: String(data.ownerUniqueId || ''),
        ownerName: String(data.ownerName || ''),
        ownerMobile: String(data.ownerMobileMasked || ''),
        ownerEmail: activeFbUser.email || null,
        ownerUid: String(data.ownerUid || activeFbUser.uid),
        isLegacy: false,
        status: 'active',
        createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : '',
        updatedAt: data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : '',
      };
    });
    return list.sort((a, b) => {
      const ta = a.createdAt ? Date.parse(a.createdAt) : Number.MAX_SAFE_INTEGER;
      const tb = b.createdAt ? Date.parse(b.createdAt) : Number.MAX_SAFE_INTEGER;
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
      return a.committeeId.localeCompare(b.committeeId);
    });
  };

  try {
    return await runQuery();
  } catch (firstErr) {
    // Retry once after forcing a fresh ID token (fixes post-24h stale token errors)
    try {
      await activeFbUser.getIdToken(true);
      return await runQuery();
    } catch (retryErr) {
      if (!silent) {
        handleFirestoreError(retryErr || firstErr, OperationType.LIST, path);
      }
      console.warn('[fetchOwnedCommitteesFromFirestore] Non-blocking background list skipped:', retryErr || firstErr);
      return [];
    }
  }
}

// =========================================================================
// PHASES 3 & 4: TENANT-SCOPED MARRIAGE FUND & CALL LOG FIRESTORE MIRROR
// =========================================================================

export async function syncMarriageFundEntryToFirestore(entry: {
  id: string;
  committeeId: string;
  receiptNumber: string;
  entryType: 'collection' | 'payout';
  date: string;
  monthKey: string;
  amount: number;
  paymentMethod: 'Cash' | 'UPI' | 'Bank';
  donorName?: string;
  beneficiaryName?: string;
  guardianName?: string;
  marriageDate?: string;
  notes?: string;
  status: 'approved' | 'pending_approval' | 'rejected';
  createdByName: string;
}): Promise<boolean> {
  const fbUser = auth.currentUser;
  const cid = clip(entry.committeeId, 48).toUpperCase();
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser) || !isValidCommitteeIdFormat(cid) || cid === 'CMT-SGN-0001') {
    return false;
  }

  const id = sanitizeId(entry.id);
  const ref = doc(db, 'committees', cid, 'marriage_fund', id);
  try {
    const payload: Record<string, unknown> = {
      id,
      committeeId: cid,
      receiptNumber: clip(entry.receiptNumber || id, 48),
      entryType: entry.entryType === 'payout' ? 'payout' : 'collection',
      date: clip(entry.date, 10),
      monthKey: clip(entry.monthKey, 7),
      amount: Math.max(0.01, Math.min(100000000, Number(entry.amount || 1))),
      paymentMethod: ['Cash', 'UPI', 'Bank'].includes(entry.paymentMethod) ? entry.paymentMethod : 'Cash',
      status: ['approved', 'pending_approval', 'rejected'].includes(entry.status) ? entry.status : 'approved',
      createdBy: fbUser.uid,
      createdByName: clip(entry.createdByName || fbUser.displayName || 'Admin', 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (entry.donorName) payload.donorName = clip(entry.donorName, 160);
    if (entry.beneficiaryName) payload.beneficiaryName = clip(entry.beneficiaryName, 160);
    if (entry.guardianName) payload.guardianName = clip(entry.guardianName, 160);
    if (entry.marriageDate) payload.marriageDate = clip(entry.marriageDate, 20);
    if (entry.notes) payload.notes = clip(entry.notes, 500);
    await setDoc(ref, payload);
    return true;
  } catch {
    return false;
  }
}

export async function syncCallLogToFirestore(log: {
  id: string;
  committeeId: string;
  ownerUid?: string;
  callType: 'in_app_audio' | 'in_app_video' | 'direct_phone' | 'whatsapp';
  callerName: string;
  calleeUserId?: string | null;
  calleeName: string;
  calleePhoneMasked?: string;
  status: 'initiated' | 'ringing' | 'connected' | 'ended' | 'missed' | 'declined' | 'failed';
  durationSec?: number;
  startedAt: string;
  endedAt?: string | null;
}): Promise<boolean> {
  const fbUser = auth.currentUser;
  const cid = clip(log.committeeId, 48).toUpperCase();
  if (!fbUser || !fbUser.emailVerified || !isValidCommitteeIdFormat(cid) || cid === 'CMT-SGN-0001') {
    return false;
  }

  const id = sanitizeId(log.id);
  const ref = doc(db, 'committees', cid, 'call_logs', id);
  try {
    const payload: Record<string, unknown> = {
      id,
      committeeId: cid,
      ownerUid: clip(log.ownerUid || fbUser.uid, 128),
      callType: log.callType,
      callerUserId: fbUser.uid,
      callerName: clip(log.callerName || fbUser.displayName || 'Member', 120),
      calleeName: clip(log.calleeName || 'Committee Member', 120),
      status: log.status,
      durationSeconds: Math.max(0, Math.min(86400, Math.round(Number(log.durationSec || 0)))),
      startedAt: clip(log.startedAt || new Date().toISOString(), 40),
      createdAt: serverTimestamp(),
    };
    if (log.calleeUserId) payload.calleeUserId = clip(log.calleeUserId, 128);
    if (log.calleePhoneMasked) payload.calleePhoneMasked = clip(log.calleePhoneMasked, 32);
    if (log.endedAt) payload.endedAt = clip(log.endedAt, 40);
    await setDoc(ref, payload);
    return true;
  } catch {
    return false;
  }
}

/**
 * Phase 4: Writes or updates ephemeral WebRTC call signaling metadata inside
 * `/committees/{committeeId}/call_signaling/{callId}` during an active call.
 * Automatically purged by `cleanupEphemeralCallSignalInFirestore` when the call ends.
 */
export async function syncEphemeralCallSignalToFirestore(signal: {
  callId: string;
  committeeId: string;
  callType: 'in_app_audio' | 'in_app_video';
  callerName: string;
  callerPhotoUrl?: string;
  calleeUid: string;
  calleeName: string;
  committeeName?: string;
  status: 'ringing' | 'answered' | 'connected' | 'declined' | 'missed' | 'ended';
  offerSdp?: string;
  answerSdp?: string;
  isUpdate?: boolean;
}): Promise<boolean> {
  const fbUser = auth.currentUser;
  const cid = clip(signal.committeeId, 48).toUpperCase();
  if (!fbUser || !fbUser.emailVerified || !isValidCommitteeIdFormat(cid) || cid === 'CMT-SGN-0001') {
    return false;
  }
  const calleeUid = clip(signal.calleeUid, 128);
  if (!calleeUid || calleeUid === fbUser.uid) {
    return false;
  }

  const id = sanitizeId(signal.callId);
  const ref = doc(db, 'committees', cid, 'call_signaling', id);

  try {
    if (signal.isUpdate) {
      const upd: Record<string, unknown> = {
        status: signal.status,
        updatedAt: serverTimestamp(),
      };
      if (signal.answerSdp) {
        upd.answerSdp = clip(signal.answerSdp, 16000);
      }
      await updateDoc(ref, upd);
      return true;
    }

    const payload: Record<string, unknown> = {
      id,
      committeeId: cid,
      callType: signal.callType === 'in_app_video' ? 'in_app_video' : 'in_app_audio',
      callerUid: fbUser.uid,
      callerName: clip(signal.callerName || fbUser.displayName || 'Member', 120),
      calleeUid,
      calleeName: clip(signal.calleeName || 'Committee Member', 120),
      status: 'ringing',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (signal.callerPhotoUrl && signal.callerPhotoUrl.length <= 500 && !signal.callerPhotoUrl.startsWith('data:')) {
      payload.callerPhotoUrl = clip(signal.callerPhotoUrl, 500);
    }
    if (signal.committeeName) {
      payload.committeeName = clip(signal.committeeName, 200);
    }
    if (signal.offerSdp) {
      payload.offerSdp = clip(signal.offerSdp, 16000);
    }
    await setDoc(ref, payload);
    return true;
  } catch {
    return false;
  }
}

/**
 * Phase 4: Permanently removes ephemeral WebRTC signaling state from Firestore
 * after a call ends, declines, or misses, keeping `/call_logs` and financial data intact.
 */
export async function cleanupEphemeralCallSignalInFirestore(
  committeeId: string,
  callId: string
): Promise<boolean> {
  const fbUser = auth.currentUser;
  const cid = clip(committeeId, 48).toUpperCase();
  if (!fbUser || !fbUser.emailVerified || !isValidCommitteeIdFormat(cid) || cid === 'CMT-SGN-0001') {
    return false;
  }
  const id = sanitizeId(callId);
  if (!id) return false;
  try {
    await deleteDoc(doc(db, 'committees', cid, 'call_signaling', id));
    return true;
  } catch {
    return false;
  }
}

// =========================================================================
// PER-OWNER ISOLATED CLOUD SYNC & AUTOMATIC STARTUP RESTORE FROM FIRESTORE
// =========================================================================

export interface FirestoreHydrationSnapshot {
  hasData: boolean;
  source: 'legacy_root' | 'tenant_subcollection' | 'none';
  committeeId?: string;
  settings: Record<string, unknown> | null;
  funds: Array<Record<string, unknown>>;
  members: Array<Record<string, unknown>>;
  contributions: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
  bankAccounts: Array<Record<string, unknown>>;
  staff: Array<Record<string, unknown>>;
  positions: Array<Record<string, unknown>>;
  closings: Array<Record<string, unknown>>;
  meetings?: Array<Record<string, unknown>>;
  marriageFund?: Array<Record<string, unknown>>;
  admins?: Array<Record<string, unknown>>;
  approvalRequests?: Array<Record<string, unknown>>;
  loadError?: string | null;
  failedCollections?: string[];
  partialError?: boolean;
  fetchedAt?: string;
}

/**
 * Syncs either the Legacy Primary Owner committee (root collections) OR any isolated
 * private Owner committee (under /committees/{committeeId}/...) strictly tagged with
 * ownerUid == fbUser.uid and committeeId == cid.
 */
export async function syncTenantCommitteeLedgerToFirestore(
  committee: CommitteeProfile | null,
  payload: CloudSyncPayload,
  fbUser: FirebaseUser,
  knownCounts?: FirestoreKnownCounts | null
): Promise<{ syncedCollections: number; syncedDocuments: number; blockedEmptyOverwrite?: boolean }> {
  const guard = shouldBlockEmptyFirestoreOverwrite(payload, knownCounts);
  if (guard.blocked) {
    console.warn('[FirestoreGuard]', guard.reason);
    return { syncedCollections: 0, syncedDocuments: 0, blockedEmptyOverwrite: true };
  }

  const cid = getCommitteeStorageId(committee);
  if (!committee || committee.isLegacy || cid === 'CMT-SGN-0001') {
    return syncCommitteeLedgerToFirestore(payload, fbUser, knownCounts);
  }

  if (!isFirebaseTenantAuthenticated(fbUser)) {
    throw new Error('Sign in with Google or a linked Firebase account to sync your isolated committee to Firestore.');
  }
  if (!isValidCommitteeIdFormat(cid)) {
    throw new Error('Invalid Committee ID for Firestore sync.');
  }

  // Ensure /committees/{cid} and /owner_lock/primary exist ONLY if caller is the Owner
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  const tenantOwnerUid = resolveTenantOwnerUid(committee, fbUser);

  let syncedDocuments = 0;
  let batch = writeBatch(db);
  let opsInBatch = 0;

  async function commitCurrentBatch(pathLabel: string) {
    if (opsInBatch === 0) return;
    try {
      await batch.commit();
      syncedDocuments += opsInBatch;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, pathLabel);
    }
    batch = writeBatch(db);
    opsInBatch = 0;
  }

  async function queueSubSet(subCol: string, docId: string, data: Record<string, unknown>) {
    batch.set(doc(db, 'committees', cid, subCol, docId), data);
    opsInBatch += 1;
    if (opsInBatch >= 380) {
      await commitCurrentBatch(`committees/${cid}/${subCol}`);
    }
  }

  // 1. Funds (/committees/{cid}/funds/{id})
  for (const f of payload.funds) {
    const id = sanitizeId(f.id);
    await queueSubSet('funds', id, {
      id,
      committeeId: cid,
      ownerUid: tenantOwnerUid,
      code: clip(f.code || id, 32),
      nameEn: clip(f.nameEn || 'Fund', 120),
      nameHi: clip(f.nameHi, 120),
      nameUr: clip(f.nameUr, 120),
      scope: ['masjid', 'madrasa', 'restricted', 'general'].includes(f.scope) ? f.scope : 'general',
      isRestricted: Boolean(f.isRestricted),
      restrictedRule: clip(f.restrictedRule, 300),
      description: clip(f.description || '', 400),
      isActive: f.isActive !== false,
      openingBalance: Number(f.openingBalance || 0),
      totalIncome: Math.max(0, Number(f.totalIncome || 0)),
      totalExpense: Math.max(0, Number(f.totalExpense || 0)),
      transfersIn: Math.max(0, Number(f.transfersIn || 0)),
      transfersOut: Math.max(0, Number(f.transfersOut || 0)),
      currentBalance: Number(f.currentBalance || 0),
      updatedAt: serverTimestamp(),
    });
  }

  // 2. Contributions (/committees/{cid}/contributions/{id}) — sync ALL months
  for (const m of payload.members) {
    const mid = sanitizeId(m.id);
    for (const mh of m.monthHistory || []) {
      if (!/^[0-9]{4}-[0-9]{2}$/.test(mh.monthKey)) continue;
      const contribId = sanitizeId(`${mid}_${mh.monthKey}`);
      const cStatus =
        mh.dueStatus && ['paid', 'partial', 'unpaid', 'overdue'].includes(mh.dueStatus)
          ? mh.dueStatus
          : mh.status;
      const cDoc: Record<string, unknown> = {
        id: contribId,
        committeeId: cid,
        ownerUid: tenantOwnerUid,
        memberId: mid,
        memberCode: clip(m.memberCode || mid, 32),
        memberName: clip(m.fullName || 'Member', 120),
        monthKey: mh.monthKey,
        expectedAmount: Math.max(1, Math.min(1000000, Number(mh.expected || m.monthlyAmount || 500))),
        paidAmount: Math.max(0, Math.min(1000000, Number(mh.paid || 0))),
        remainingAmount: Math.max(0, Math.min(1000000, Number(mh.remaining || 0))),
        status: ['paid', 'partial', 'unpaid', 'overdue'].includes(cStatus) ? cStatus : 'unpaid',
        updatedAt: serverTimestamp(),
      };
      if (mh.paidDate) cDoc.paidDate = clip(mh.paidDate, 32);
      if (mh.txnNumber) cDoc.txnNumber = clip(mh.txnNumber, 48);
      await queueSubSet('contributions', contribId, cDoc);
    }
  }

  // 3. Bank Accounts (/committees/{cid}/bank_accounts/{id})
  for (const b of payload.bankAccounts) {
    const id = sanitizeId(b.id);
    const bDoc: Record<string, unknown> = {
      id,
      committeeId: cid,
      ownerUid: tenantOwnerUid,
      bankName: clip(b.bankName || 'Bank Account', 120),
      accountName: clip(b.accountName || 'Committee Account', 160),
      accountNumber: clip(b.accountNumber, 40).padEnd(4, '0'),
      ifsc: clip(b.ifsc, 20).padEnd(4, '0'),
      branch: clip(b.branch, 120),
      upiId: clip(b.upiId, 120),
      fundScope: clip(b.fundScope, 120),
      openingBalance: Number(b.openingBalance || 0),
      currentBalance: Number(b.currentBalance || 0),
      instructions: clip(b.instructions, 500),
      isActive: Boolean(b.isActive),
      isDemo: Boolean(b.isDemo),
      updatedAt: serverTimestamp(),
    };
    if (b.qrCodeUrl && b.qrCodeUrl.length <= 500 && !b.qrCodeUrl.startsWith('data:')) {
      bDoc.qrCodeUrl = clip(b.qrCodeUrl, 500);
    }
    await queueSubSet('bank_accounts', id, bDoc);
  }

  // 4. Staff Salaries (/committees/{cid}/salaries/{id})
  for (const st of payload.staff) {
    const id = sanitizeId(st.id);
    const jDate = clip(st.joiningDate, 10).length === 10 ? clip(st.joiningDate, 10) : '2025-01-01';
    await queueSubSet('salaries', id, {
      id,
      committeeId: cid,
      ownerUid: tenantOwnerUid,
      name: clip(st.name || 'Staff Member', 120),
      designation: clip(st.designation || 'Staff', 100),
      institution: st.institution === 'madrasa' ? 'madrasa' : 'masjid',
      fundId: sanitizeId(st.fundId),
      monthlySalary: Math.max(1, Math.min(1000000, Number(st.monthlySalary || 1000))),
      joiningDate: jDate,
      status: st.status === 'inactive' ? 'inactive' : 'active',
      totalPayable: Math.max(0, Number(st.totalPayable || 0)),
      totalPaid: Math.max(0, Number(st.totalPaid || 0)),
      totalPending: Math.max(0, Number(st.totalPending || 0)),
      isDemo: Boolean(st.isDemo),
      updatedAt: serverTimestamp(),
    });
  }

  // 5. Committee Positions (/committees/{cid}/committee_members/{id})
  for (const pos of payload.positions) {
    const id = sanitizeId(pos.id);
    const tenureStart =
      clip(pos.termStart || pos.appointmentDate, 10).length === 10
        ? clip(pos.termStart || pos.appointmentDate, 10)
        : '2025-01-01';
    const posDoc: Record<string, unknown> = {
      id,
      committeeId: cid,
      ownerUid: tenantOwnerUid,
      roleTitle: clip(pos.designationEn || pos.roleKey || 'Committee Member', 100),
      fullName: clip(pos.fullName || 'Committee Member', 120),
      phoneMasked: maskPhone(pos.phone || ''),
      tenureStart,
      isCurrent: Boolean(pos.isActive),
      updatedAt: serverTimestamp(),
    };
    if (pos.termEnd) posDoc.tenureEnd = clip(pos.termEnd, 16);
    await queueSubSet('committee_members', id, posDoc);
  }

  // 6. Monthly Closings (/committees/{cid}/monthly_closings/{monthKey})
  for (const cl of payload.closings) {
    if (!/^[0-9]{4}-[0-9]{2}$/.test(cl.monthKey)) continue;
    const clDoc: Record<string, unknown> = {
      monthKey: cl.monthKey,
      committeeId: cid,
      ownerUid: tenantOwnerUid,
      isLocked: Boolean(cl.isLocked),
      totalIncome: Math.max(0, Number(cl.totalIncome || 0)),
      totalExpense: Math.max(0, Number(cl.totalExpense || 0)),
      outstandingContributions: Math.max(0, Number(cl.outstandingContributions || 0)),
      pendingSalaries: Math.max(0, Number(cl.pendingSalaries || 0)),
      closingBalance: Number(cl.closingBalance || 0),
      updatedAt: serverTimestamp(),
    };
    if (cl.closedByName) clDoc.closedByName = clip(cl.closedByName, 120);
    if (cl.reopenReason) clDoc.reopenReason = clip(cl.reopenReason, 400);
    await queueSubSet('monthly_closings', cl.monthKey, clDoc);
  }

  await commitCurrentBatch(`committees/${cid}/tenant_ledgers`);

  // 7. Members (/committees/{cid}/members/{id}) — preserve immutable createdAt on updates
  for (const m of payload.members) {
    const id = sanitizeId(m.id);
    const ref = doc(db, 'committees', cid, 'members', id);
    const path = `committees/${cid}/members/${id}`;
    try {
      const snap = await getDoc(ref);
      const joiningDate = clip(m.joiningDate, 10).length === 10 ? clip(m.joiningDate, 10) : '2025-01-01';
      const contribFreq = ['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(String(m.contributionFrequency || ''))
        ? m.contributionFrequency
        : 'monthly';
      const contribMonths = [1, 3, 6, 12].includes(Number(m.contributionPeriodMonths))
        ? Number(m.contributionPeriodMonths)
        : 1;
      const safePhoto =
        m.profilePhotoUrl && m.profilePhotoUrl.length <= 1000 && !m.profilePhotoUrl.startsWith('data:')
          ? clip(m.profilePhotoUrl, 1000)
          : '';
      const safePhotoPath = m.profilePhotoStoragePath ? clip(m.profilePhotoStoragePath, 300) : '';
      if (!snap.exists()) {
        const memberPayload: Record<string, unknown> = {
          id,
          committeeId: cid,
          ownerUid: tenantOwnerUid,
          memberCode: clip(m.memberCode || id, 32),
          fullName: clip(m.fullName || 'Member', 120).padEnd(2, ' '),
          village: clip(m.village || '', 160),
          phoneMasked: maskPhone(m.phone),
          joiningDate,
          monthlyAmount: Math.max(0, Math.min(1000000, Number(m.monthlyAmount || 500))),
          contributionFrequency: contribFreq,
          contributionPeriodMonths: contribMonths,
          status: m.status === 'inactive' ? 'inactive' : 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (safePhoto) memberPayload.profilePhotoUrl = safePhoto;
        if (safePhotoPath) memberPayload.profilePhotoStoragePath = safePhotoPath;
        await setDoc(ref, memberPayload);
        syncedDocuments += 1;
      } else {
        const memberUpd: Record<string, unknown> = {
          fullName: clip(m.fullName || 'Member', 120).padEnd(2, ' '),
          village: clip(m.village || '', 160),
          phoneMasked: maskPhone(m.phone),
          joiningDate,
          monthlyAmount: Math.max(0, Math.min(1000000, Number(m.monthlyAmount || 500))),
          contributionFrequency: contribFreq,
          contributionPeriodMonths: contribMonths,
          status: m.status === 'inactive' ? 'inactive' : 'active',
          updatedAt: serverTimestamp(),
        };
        // Never wipe an existing saved profile photo when local state doesn't have one yet
        if (safePhoto) memberUpd.profilePhotoUrl = safePhoto;
        if (safePhotoPath) memberUpd.profilePhotoStoragePath = safePhotoPath;
        await updateDoc(ref, memberUpd);
        syncedDocuments += 1;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  // 8. Transactions (/committees/{cid}/transactions/{id}) — sync ALL transactions without truncation
  for (const txn of payload.transactions) {
    const id = sanitizeId(txn.id);
    const ref = doc(db, 'committees', cid, 'transactions', id);
    const path = `committees/${cid}/transactions/${id}`;
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const tDate = clip(txn.date, 10).length === 10 ? clip(txn.date, 10) : '2026-01-01';
        const mKey = /^[0-9]{4}-[0-9]{2}$/.test(txn.monthKey) ? txn.monthKey : tDate.slice(0, 7);
        const tDoc: Record<string, unknown> = {
          id,
          committeeId: cid,
          ownerUid: tenantOwnerUid,
          txnNumber: clip(txn.txnNumber || id, 48),
          date: tDate,
          monthKey: mKey,
          type: ['income', 'expense', 'transfer', 'reversal'].includes(txn.type) ? txn.type : 'income',
          category: clip(txn.category || 'General', 80),
          fundId: sanitizeId(txn.fundId),
          paymentMethod: ['Cash', 'UPI', 'Bank'].includes(txn.paymentMethod) ? txn.paymentMethod : 'Cash',
          amount: Math.max(0.01, Math.min(100000000, Number(txn.amount || 1))),
          partyName: clip(txn.partyName || 'Committee Member', 160),
          description: clip(txn.description || '', 500),
          status: ['approved', 'pending_approval', 'rejected', 'reversed'].includes(txn.status)
            ? txn.status
            : 'approved',
          createdBy: clip(txn.createdBy || fbUser.uid, 128),
          createdByName: clip(txn.createdByName || 'Owner', 120),
          isDemo: Boolean(txn.isDemo),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (txn.targetFundId) tDoc.targetFundId = sanitizeId(txn.targetFundId);
        if (txn.bankAccountId) tDoc.bankAccountId = sanitizeId(txn.bankAccountId);
        if (txn.approvedBy) tDoc.approvedBy = clip(txn.approvedBy, 128);
        if (txn.approvedByName) tDoc.approvedByName = clip(txn.approvedByName, 120);
        await setDoc(ref, tDoc);
        syncedDocuments += 1;
      } else if (snap.data()?.status !== txn.status) {
        const upd: Record<string, unknown> = {
          status: ['approved', 'pending_approval', 'rejected', 'reversed'].includes(txn.status)
            ? txn.status
            : 'approved',
          description: clip(txn.description || '', 500),
          updatedAt: serverTimestamp(),
        };
        if (txn.approvedBy) upd.approvedBy = clip(txn.approvedBy, 128);
        if (txn.approvedByName) upd.approvedByName = clip(txn.approvedByName, 120);
        await updateDoc(ref, upd);
        syncedDocuments += 1;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  return { syncedCollections: 9, syncedDocuments };
}

/**
 * Loads the latest saved committee snapshot from Firebase Firestore on app startup
 * so users always recover their latest cloud records instead of seeing empty 0 values.
 * Strictly isolated by ownerUid + committeeId for multi-tenant committees.
 */
export async function loadLatestCommitteeSnapshotFromFirestore(
  fbUser: FirebaseUser | null,
  committee: CommitteeProfile | null,
  committeeIdFallback?: string | null
): Promise<FirestoreHydrationSnapshot> {
  const rawCid = String(
    committee?.storageCommitteeId ||
      committee?.committeeId ||
      committeeIdFallback ||
      getCommitteeStorageId(committee)
  )
    .trim()
    .toUpperCase();
  const cid = rawCid || 'CMT-SGN-0001';
  const empty: FirestoreHydrationSnapshot = {
    hasData: false,
    source: 'none',
    committeeId: cid,
    settings: null,
    funds: [],
    members: [],
    contributions: [],
    transactions: [],
    bankAccounts: [],
    staff: [],
    positions: [],
    closings: [],
    meetings: [],
    marriageFund: [],
    loadError: null,
    failedCollections: [],
    partialError: false,
    fetchedAt: new Date().toISOString(),
  };

  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    return empty;
  }

  const isLegacy = Boolean(committee?.isLegacy) || cid === 'CMT-SGN-0001';
  if (!isLegacy && !isValidCommitteeIdFormat(cid)) {
    return { ...empty, loadError: `Invalid Committee ID "${cid}".` };
  }

  // Ensure Firebase Auth ID token is fresh before issuing Firestore reads (prevents 24h stale token failures)
  await fbUser.getIdToken(false).catch(() => {});

  async function safeFetch<T>(
    label: string,
    fn: () => Promise<T>,
    failed: string[],
    errorMessages: string[]
  ): Promise<T | null> {
    try {
      return await fn();
    } catch (err: any) {
      failed.push(label);
      const msg = err instanceof Error ? err.message : String(err || 'Firestore read failed');
      errorMessages.push(`${label}: ${msg}`);
      return null;
    }
  }

  async function executeFetchPass(): Promise<{
    snapshot: FirestoreHydrationSnapshot;
    failed: string[];
    errorMessages: string[];
  }> {
    const failed: string[] = [];
    const errorMessages: string[] = [];

    if (isLegacy) {
      const [
        settingsSnap,
        fundsSnap,
        membersSnap,
        contribSnap,
        txnsSnap,
        banksSnap,
        staffSnap,
        posSnap,
        closingsSnap,
        meetingsSnap,
        marriageSnap,
        adminsSnap,
      ] = await Promise.all([
        safeFetch('app_settings', () => getDoc(doc(db, 'app_settings', 'default')), failed, errorMessages),
        safeFetch('funds', () => getDocs(collection(db, 'funds')), failed, errorMessages),
        safeFetch('members', () => getDocs(collection(db, 'members')), failed, errorMessages),
        safeFetch('contributions', () => getDocs(collection(db, 'contributions')), failed, errorMessages),
        safeFetch('transactions', () => getDocs(collection(db, 'transactions')), failed, errorMessages),
        safeFetch('bank_accounts', () => getDocs(collection(db, 'bank_accounts')), failed, errorMessages),
        safeFetch('salaries', () => getDocs(collection(db, 'salaries')), failed, errorMessages),
        safeFetch('committee_members', () => getDocs(collection(db, 'committee_members')), failed, errorMessages),
        safeFetch('monthly_closings', () => getDocs(collection(db, 'monthly_closings')), failed, errorMessages),
        safeFetch(
          'meetings',
          () => getDocs(query(collection(db, 'meetings'), where('committeeId', '==', 'CMT-SGN-0001'), limit(500))),
          failed,
          errorMessages
        ),
        safeFetch('marriage_fund', () => getDocs(collection(db, 'marriage_fund')), failed, errorMessages),
        safeFetch('admins', () => getDocs(collection(db, 'admins')), failed, errorMessages),
      ]);

      // Also read /committees/CMT-SGN-0001/admins so member-promoted admins on legacy persist cleanly
      const legacySubAdminsSnap = await getDocs(
        query(collection(db, 'committees', 'CMT-SGN-0001', 'admins'), where('committeeId', '==', 'CMT-SGN-0001'))
      ).catch(() => null);

      const settings = settingsSnap && settingsSnap.exists() ? (settingsSnap.data() as Record<string, unknown>) : null;
      const funds = fundsSnap ? fundsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const members = membersSnap ? membersSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const contributions = contribSnap ? contribSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const transactions = txnsSnap ? txnsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const bankAccounts = banksSnap ? banksSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const staff = staffSnap ? staffSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const positions = posSnap ? posSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const closings = closingsSnap ? closingsSnap.docs.map((d) => ({ ...d.data(), monthKey: d.id })) : [];
      const meetings = meetingsSnap ? meetingsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const marriageFund = marriageSnap ? marriageSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const rootAdmins = adminsSnap ? adminsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const subAdmins = legacySubAdminsSnap ? legacySubAdminsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
      const mergedAdminsMap = new Map<string, Record<string, unknown>>();
      for (const a of [...rootAdmins, ...subAdmins]) {
        const key = String((a as any).id || (a as any).uid || (a as any).username || (a as any).email || '');
        if (key) mergedAdminsMap.set(key, { ...(mergedAdminsMap.get(key) || {}), ...a });
      }
      const admins = Array.from(mergedAdminsMap.values());

      const hasData =
        members.length > 0 ||
        transactions.length > 0 ||
        contributions.length > 0 ||
        staff.length > 0 ||
        positions.length > 0 ||
        bankAccounts.length > 0 ||
        meetings.length > 0 ||
        marriageFund.length > 0 ||
        admins.length > 0 ||
        funds.some((f: any) => Number(f.openingBalance || 0) !== 0 || Number(f.currentBalance || 0) !== 0);

      const coreFailed = ['funds', 'members', 'transactions'].some((k) => failed.includes(k));
      const loadError = coreFailed
        ? errorMessages[0] || 'Unable to load all core committee records from Firebase Cloud.'
        : null;

      // Non-blocking read of Owner Approval Requests (accessible to Owner & active Admins; ignored for Members)
      const approvalRequestsSnap = await getDocs(
        query(collection(db, 'approval_requests'), where('committeeId', '==', 'CMT-SGN-0001'), limit(300))
      ).catch(() => null);
      const approvalRequests = approvalRequestsSnap
        ? approvalRequestsSnap.docs.map((d) => ({ ...d.data(), id: d.id }))
        : [];

      return {
        snapshot: {
          hasData,
          source: 'legacy_root',
          committeeId: 'CMT-SGN-0001',
          settings,
          funds,
          members,
          contributions,
          transactions,
          bankAccounts,
          staff,
          positions,
          closings,
          meetings,
          marriageFund,
          admins,
          approvalRequests,
          loadError,
          failedCollections: failed,
          partialError: failed.length > 0,
          fetchedAt: new Date().toISOString(),
        },
        failed,
        errorMessages,
      };
    }

    // Isolated private committee under /committees/{cid}/...
    // Query by committeeId == cid first (authorized for BOTH Owner and active Committee Admins via isCommitteeManager),
    // falling back to ownerUid == fbUser.uid + committeeId == cid so cross-device/admin/re-authenticated sessions
    // NEVER receive an empty 0-document list!
    const tenantQuery = (subCol: string) =>
      query(
        collection(db, 'committees', cid, subCol),
        where('ownerUid', '==', fbUser!.uid),
        where('committeeId', '==', cid)
      );
    const fetchTenantSubcol = async (subCol: string) => {
      try {
        return await getDocs(query(collection(db, 'committees', cid, subCol), where('committeeId', '==', cid)));
      } catch {
        return await getDocs(tenantQuery(subCol));
      }
    };

    const [
      committeeDocSnap,
      settingsSnap,
      fundsSnap,
      membersSnap,
      contribSnap,
      txnsSnap,
      banksSnap,
      staffSnap,
      posSnap,
      closingsSnap,
      meetingsSnap,
      marriageSnap,
      adminsSnap,
    ] = await Promise.all([
      safeFetch('committee', () => getDoc(doc(db, 'committees', cid)), failed, errorMessages),
      safeFetch('settings', () => getDoc(doc(db, 'committees', cid, 'settings', 'default')), failed, errorMessages),
      safeFetch('funds', () => fetchTenantSubcol('funds'), failed, errorMessages),
      safeFetch('members', () => fetchTenantSubcol('members'), failed, errorMessages),
      safeFetch('contributions', () => fetchTenantSubcol('contributions'), failed, errorMessages),
      safeFetch('transactions', () => fetchTenantSubcol('transactions'), failed, errorMessages),
      safeFetch('bank_accounts', () => fetchTenantSubcol('bank_accounts'), failed, errorMessages),
      safeFetch('salaries', () => fetchTenantSubcol('salaries'), failed, errorMessages),
      safeFetch('committee_members', () => fetchTenantSubcol('committee_members'), failed, errorMessages),
      safeFetch('monthly_closings', () => fetchTenantSubcol('monthly_closings'), failed, errorMessages),
      safeFetch(
        'meetings',
        () => getDocs(query(collection(db, 'committees', cid, 'meetings'), where('committeeId', '==', cid), limit(500))),
        failed,
        errorMessages
      ),
      safeFetch('marriage_fund', () => fetchTenantSubcol('marriage_fund'), failed, errorMessages),
      safeFetch('admins', () => fetchTenantSubcol('admins'), failed, errorMessages),
    ]);

    const rawCommittee =
      committeeDocSnap && committeeDocSnap.exists() ? (committeeDocSnap.data() as Record<string, unknown>) : null;
    const rawSettings = settingsSnap && settingsSnap.exists() ? (settingsSnap.data() as Record<string, unknown>) : null;
    const resolvedLogoUrl = String(rawSettings?.logoUrl || rawCommittee?.logoUrl || '').trim();
    const resolvedLogoStoragePath = String(rawSettings?.logoStoragePath || rawCommittee?.logoStoragePath || '').trim();
    const settings =
      rawSettings || rawCommittee
        ? {
            committeeName: rawSettings?.committeeName || rawCommittee?.committeeName,
            committeeAddress: rawSettings?.address || rawCommittee?.address,
            village: rawSettings?.village || rawCommittee?.village,
            logoUrl: resolvedLogoUrl || undefined,
            appLogoUrl: resolvedLogoUrl || undefined,
            logoStoragePath: resolvedLogoStoragePath || undefined,
            appLogoStoragePath: resolvedLogoStoragePath || undefined,
            defaultLanguage: rawSettings?.defaultLanguage || 'en',
            sadarName: rawSettings?.sadarName || '',
            sadarPhone: rawSettings?.sadarPhone || '',
            sadarPhotoUrl: rawSettings?.sadarPhotoUrl || '',
            secretaryName: rawSettings?.secretaryName || '',
            secretaryPhone: rawSettings?.secretaryPhone || '',
            secretaryPhotoUrl: rawSettings?.secretaryPhotoUrl || '',
          }
        : null;

    const funds = fundsSnap ? fundsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
    const members = membersSnap ? membersSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
    const contributions = contribSnap ? contribSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
    const transactions = txnsSnap ? txnsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
    const bankAccounts = banksSnap ? banksSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
    const staff = staffSnap ? staffSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
    const positions = posSnap
      ? posSnap.docs.map((d) => {
          const data = d.data();
          const rawTitle = String(data.roleTitle || '').toLowerCase();
          const inferredRoleKey = ['sadar', 'secretary', 'treasurer', 'vice_president', 'member'].includes(
            String(data.roleKey || '')
          )
            ? String(data.roleKey)
            : rawTitle.includes('sadar') || rawTitle.includes('president')
            ? 'sadar'
            : rawTitle.includes('secretary') || rawTitle.includes('सेक्रेटरी')
            ? 'secretary'
            : rawTitle.includes('treasurer') || rawTitle.includes('khazanchi')
            ? 'treasurer'
            : rawTitle.includes('vice') || rawTitle.includes('naib')
            ? 'vice_president'
            : 'member';
          return {
            id: d.id,
            roleKey: inferredRoleKey,
            designationEn: String(data.roleTitle || 'Committee Member'),
            designationHi: String(data.roleTitle || 'Committee Member'),
            designationUr: String(data.roleTitle || 'Committee Member'),
            fullName: String(data.fullName || 'Committee Member'),
            phone: String(data.phone || data.phoneMasked || ''),
            photoUrl: String(data.photoUrl || ''),
            appointmentDate: String(data.tenureStart || ''),
            termStart: String(data.tenureStart || ''),
            termEnd: String(data.tenureEnd || ''),
            isActive: data.isCurrent !== false,
            isDemo: false,
          };
        })
      : [];
    const closings = closingsSnap ? closingsSnap.docs.map((d) => ({ ...d.data(), monthKey: d.id })) : [];
    const meetings = meetingsSnap ? meetingsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
    const marriageFund = marriageSnap ? marriageSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];
    const admins = adminsSnap ? adminsSnap.docs.map((d) => ({ ...d.data(), id: d.id })) : [];

    const hasData =
      members.length > 0 ||
      transactions.length > 0 ||
      contributions.length > 0 ||
      staff.length > 0 ||
      positions.length > 0 ||
      bankAccounts.length > 0 ||
      meetings.length > 0 ||
      marriageFund.length > 0 ||
      admins.length > 0 ||
      Boolean(resolvedLogoUrl && resolvedLogoUrl !== '/assets/amanat-logo.png') ||
      funds.some((f: any) => Number(f.openingBalance || 0) !== 0 || Number(f.currentBalance || 0) !== 0);

    const coreFailed = ['funds', 'members', 'transactions'].some((k) => failed.includes(k));
    const loadError = coreFailed
      ? errorMessages[0] || 'Unable to load all core committee records from Firebase Cloud.'
      : null;

    // Non-blocking read of committee-scoped Owner Approval Requests (accessible to Owner & active Admins)
    const tenantApprovalRequestsSnap = await getDocs(
      query(collection(db, 'committees', cid, 'approval_requests'), where('committeeId', '==', cid), limit(300))
    ).catch(() => null);
    const approvalRequests = tenantApprovalRequestsSnap
      ? tenantApprovalRequestsSnap.docs.map((d) => ({ ...d.data(), id: d.id }))
      : [];

    return {
      snapshot: {
        hasData,
        source: 'tenant_subcollection',
        committeeId: cid,
        settings,
        funds,
        members,
        contributions,
        transactions,
        bankAccounts,
        staff,
        positions,
        closings,
        meetings,
        marriageFund,
        admins,
        approvalRequests,
        loadError,
        failedCollections: failed,
        partialError: failed.length > 0,
        fetchedAt: new Date().toISOString(),
      },
      failed,
      errorMessages,
    };
  }

  try {
    let pass = await executeFetchPass();
    // If ANY core collection failed (common right after idle/24h token expiry or transient network blip),
    // force a fresh Firebase Auth ID token and retry (up to 2 attempts with short backoff).
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!pass.failed.some((c) => c === 'funds' || c === 'members' || c === 'transactions')) {
        break;
      }
      try {
        if (attempt > 0) {
          await new Promise((r) => setTimeout(r, 350));
        }
        await fbUser.getIdToken(true);
        const retryPass = await executeFetchPass();
        if (
          retryPass.failed.length < pass.failed.length ||
          (!retryPass.snapshot.loadError && pass.snapshot.loadError) ||
          retryPass.snapshot.hasData
        ) {
          pass = retryPass;
        }
      } catch {
        // Keep original pass result with explicit loadError — never overwrite cloud data on failure
      }
    }

    if (pass.snapshot.hasData && !pass.snapshot.loadError) {
      saveCommitteeSnapshotCache(fbUser.uid, cid, pass.snapshot);
    }

    return pass.snapshot;
  } catch (err: any) {
    return {
      ...empty,
      loadError: err instanceof Error ? err.message : 'Unable to connect to Firebase Cloud Database.',
      failedCollections: ['all'],
      partialError: true,
    };
  }
}

// =========================================================================
// RULE 1: CLOUD-FIRST IMMEDIATE DIRECT FIRESTORE MUTATIONS (ADD/EDIT/DELETE)
// =========================================================================

function resolveCommitteeScope(committee: CommitteeProfile | null): { cid: string; isLegacy: boolean } {
  const cid = getCommitteeStorageId(committee);
  const isLegacy = !committee || committee.isLegacy || cid === 'CMT-SGN-0001';
  return { cid, isLegacy };
}

/**
 * Immediately writes a created or edited Fund directly to Firebase Firestore under the user's ownerId.
 */
export async function writeDirectFundToFirestore(
  committee: CommitteeProfile | null,
  fund: Partial<FundSummary> & { id: string },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to save Fund records.'),
      OperationType.WRITE,
      `funds/${fund.id}`
    );
  }
  fbUser = activeFbUser;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(fund.id);

  if (isLegacy) {
    const legacyPayload = {
      id,
      code: clip(fund.code || id, 32),
      nameEn: clip(fund.nameEn || 'Fund', 120),
      nameHi: clip(fund.nameHi || fund.nameEn || 'Fund', 120),
      nameUr: clip(fund.nameUr || fund.nameEn || 'Fund', 120),
      scope: ['masjid', 'madrasa', 'restricted', 'general'].includes(String(fund.scope)) ? fund.scope : 'general',
      isRestricted: Boolean(fund.isRestricted),
      restrictedRule: clip(fund.restrictedRule || '', 300),
      description: clip(fund.description || '', 400),
      isActive: fund.isActive !== false,
      openingBalance: Number(fund.openingBalance || 0),
      totalIncome: Math.max(0, Number(fund.totalIncome || 0)),
      totalExpense: Math.max(0, Number(fund.totalExpense || 0)),
      transfersIn: Math.max(0, Number(fund.transfersIn || 0)),
      transfersOut: Math.max(0, Number(fund.transfersOut || 0)),
      currentBalance: Number(fund.currentBalance ?? fund.openingBalance ?? 0),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'funds', id), legacyPayload);
      return true;
    } catch (error) {
      // Retry once after forcing a fresh ID token before surfacing error
      try {
        await fbUser.getIdToken(true);
        await setDoc(doc(db, 'funds', id), legacyPayload);
        return true;
      } catch (retryErr) {
        handleFirestoreError(retryErr || error, OperationType.WRITE, `funds/${id}`);
      }
    }
  }

  if (!isValidCommitteeIdFormat(cid)) {
    throw new Error(`Invalid Committee ID format: ${cid}`);
  }
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  const fundPath = `committees/${cid}/funds/${id}`;
  const fundDocRef = doc(db, 'committees', cid, 'funds', id);
  let resolvedOwnerUid = committee?.ownerUid || fbUser.uid;
  try {
    const existingSnap = await getDoc(fundDocRef).catch(() => null);
    if (existingSnap && existingSnap.exists()) {
      const existingOwner = existingSnap.data()?.ownerUid;
      if (typeof existingOwner === 'string' && existingOwner.trim()) {
        resolvedOwnerUid = existingOwner.trim();
      }
    }
  } catch {
    // Keep committee.ownerUid || fbUser.uid fallback
  }
  const tenantPayload = {
    id,
    committeeId: cid,
    ownerUid: resolvedOwnerUid,
    code: clip(fund.code || id, 32),
    nameEn: clip(fund.nameEn || 'Fund', 120),
    nameHi: clip(fund.nameHi || fund.nameEn || 'Fund', 120),
    nameUr: clip(fund.nameUr || fund.nameEn || 'Fund', 120),
    scope: ['masjid', 'madrasa', 'restricted', 'general'].includes(String(fund.scope)) ? fund.scope : 'general',
    isRestricted: Boolean(fund.isRestricted),
    restrictedRule: clip(fund.restrictedRule || '', 300),
    description: clip(fund.description || '', 400),
    isActive: fund.isActive !== false,
    openingBalance: Number(fund.openingBalance || 0),
    totalIncome: Math.max(0, Number(fund.totalIncome || 0)),
    totalExpense: Math.max(0, Number(fund.totalExpense || 0)),
    transfersIn: Math.max(0, Number(fund.transfersIn || 0)),
    transfersOut: Math.max(0, Number(fund.transfersOut || 0)),
    currentBalance: Number(fund.currentBalance ?? fund.openingBalance ?? 0),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(fundDocRef, tenantPayload);
    return true;
  } catch (error) {
    try {
      await fbUser.getIdToken(true);
      await setDoc(fundDocRef, tenantPayload);
      return true;
    } catch (retryErr) {
      handleFirestoreError(retryErr || error, OperationType.WRITE, fundPath);
    }
  }
}

/**
 * Immediately deletes a Fund document directly in Firebase Firestore so deleted funds
 * never reappear on page reload, logout/login, or Render server restart.
 */
export async function deleteDirectFundInFirestore(
  committee: CommitteeProfile | null,
  fundId: string,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to delete Fund records.'),
      OperationType.DELETE,
      `funds/${fundId}`
    );
  }
  fbUser = activeFbUser;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(fundId);
  if (!id) return false;

  if (isLegacy) {
    try {
      await deleteDoc(doc(db, 'funds', id));
      return true;
    } catch (error) {
      try {
        await fbUser.getIdToken(true);
        await deleteDoc(doc(db, 'funds', id));
        return true;
      } catch (retryErr) {
        handleFirestoreError(retryErr || error, OperationType.DELETE, `funds/${id}`);
      }
    }
  }
  if (!isValidCommitteeIdFormat(cid)) {
    throw new Error(`Invalid Committee ID format: ${cid}`);
  }
  const fundPath = `committees/${cid}/funds/${id}`;
  try {
    await deleteDoc(doc(db, 'committees', cid, 'funds', id));
    return true;
  } catch (error) {
    try {
      await fbUser.getIdToken(true);
      await deleteDoc(doc(db, 'committees', cid, 'funds', id));
      return true;
    } catch (retryErr) {
      handleFirestoreError(retryErr || error, OperationType.DELETE, fundPath);
    }
  }
}

/**
 * Immediately writes a created or edited Member directly to Firebase Firestore under the user's ownerId.
 */
export async function writeDirectMemberToFirestore(
  committee: CommitteeProfile | null,
  member: Partial<MemberSummary> & { id: string },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to save Member records.'),
      OperationType.WRITE,
      `members/${member.id}`
    );
  }
  fbUser = activeFbUser;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(member.id);
  const joiningDate =
    clip(member.joiningDate, 10).length === 10
      ? clip(member.joiningDate, 10)
      : new Date().toISOString().slice(0, 10);

  const memberContribFreq = ['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(
    String(member.contributionFrequency || '')
  )
    ? member.contributionFrequency
    : 'monthly';
  const memberContribMonths = [1, 3, 6, 12].includes(Number(member.contributionPeriodMonths))
    ? Number(member.contributionPeriodMonths)
    : 1;

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    try {
      const payload: Record<string, unknown> = {
        id,
        memberCode: clip(member.memberCode || id, 32),
        fullName: clip(member.fullName || 'Member', 120),
        phoneMasked: maskPhone(member.phone || ''),
        village: clip(member.village || '', 160),
        monthlyAmount: Math.max(1, Math.min(1000000, Number(member.monthlyAmount || 500))),
        contributionFrequency: memberContribFreq,
        contributionPeriodMonths: memberContribMonths,
        joiningDate,
        status: member.status === 'inactive' ? 'inactive' : 'active',
        totalExpected: Math.max(0, Number(member.totalExpected || 0)),
        totalPaid: Math.max(0, Number(member.totalPaid || 0)),
        outstandingAmount: Math.max(0, Number(member.outstandingAmount || 0)),
        pendingMonthsCount: Math.max(0, Math.min(600, Math.round(Number(member.pendingMonthsCount || 0)))),
        isDemo: Boolean(member.isDemo),
        updatedAt: serverTimestamp(),
      };
      if (member.pendingSince) payload.pendingSince = clip(member.pendingSince, 16);
      if (member.profilePhotoUrl && member.profilePhotoUrl.length <= 1000 && !member.profilePhotoUrl.startsWith('data:')) {
        payload.profilePhotoUrl = clip(member.profilePhotoUrl, 1000);
      }
      if (member.profilePhotoStoragePath) {
        payload.profilePhotoStoragePath = clip(member.profilePhotoStoragePath, 300);
      }
      await setDoc(doc(db, 'members', id), payload, { merge: true });
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `members/${id}`);
    }
  }

  if (!isValidCommitteeIdFormat(cid)) {
    throw new Error(`Invalid Committee ID format: ${cid}`);
  }
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  const memberPath = `committees/${cid}/members/${id}`;
  try {
    const ref = doc(db, 'committees', cid, 'members', id);
    const snap = await getDoc(ref).catch(() => null);
    const safePhoto =
      member.profilePhotoUrl && member.profilePhotoUrl.length <= 1000 && !member.profilePhotoUrl.startsWith('data:')
        ? clip(member.profilePhotoUrl, 1000)
        : '';
    const safePhotoPath = member.profilePhotoStoragePath ? clip(member.profilePhotoStoragePath, 300) : '';
    if (!snap || !snap.exists()) {
      const createPayload: Record<string, unknown> = {
        id,
        committeeId: cid,
        ownerUid: resolveTenantOwnerUid(committee, fbUser),
        memberCode: clip(member.memberCode || id, 32),
        fullName: clip(member.fullName || 'Member', 120).padEnd(2, ' '),
        village: clip(member.village || '', 160),
        phoneMasked: maskPhone(member.phone || ''),
        joiningDate,
        monthlyAmount: Math.max(0, Math.min(1000000, Number(member.monthlyAmount || 500))),
        contributionFrequency: memberContribFreq,
        contributionPeriodMonths: memberContribMonths,
        status: member.status === 'inactive' ? 'inactive' : 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (safePhoto) createPayload.profilePhotoUrl = safePhoto;
      if (safePhotoPath) createPayload.profilePhotoStoragePath = safePhotoPath;
      await setDoc(ref, createPayload);
    } else {
      const updatePayload: Record<string, unknown> = {
        fullName: clip(member.fullName || 'Member', 120).padEnd(2, ' '),
        village: clip(member.village || '', 160),
        phoneMasked: maskPhone(member.phone || ''),
        joiningDate,
        monthlyAmount: Math.max(0, Math.min(1000000, Number(member.monthlyAmount || 500))),
        contributionFrequency: memberContribFreq,
        contributionPeriodMonths: memberContribMonths,
        status: member.status === 'inactive' ? 'inactive' : 'active',
        updatedAt: serverTimestamp(),
      };
      // Preserve existing member photo unless a new photo URL was explicitly passed
      if (safePhoto) updatePayload.profilePhotoUrl = safePhoto;
      if (safePhotoPath) updatePayload.profilePhotoStoragePath = safePhotoPath;
      await updateDoc(ref, updatePayload);
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, memberPath);
  }
}

/**
 * Permanently writes a single member's Firebase Storage profile photo URL and storage path
 * directly to Firestore without affecting any other member or overwriting other profile info.
 */
export async function writeDirectMemberPhotoToFirestore(
  committee: CommitteeProfile | null,
  params: {
    memberId?: string | null;
    userId?: string | null;
    memberCode?: string;
    fullName?: string;
    profilePhotoUrl: string;
    profilePhotoStoragePath: string;
  },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to save member profile photos.'),
      OperationType.WRITE,
      'members/photo'
    );
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const rawMemberId = String(params.memberId || '').trim();
  const cleanMemberId = rawMemberId ? sanitizeId(rawMemberId.startsWith('usr_') ? rawMemberId.slice(4) : rawMemberId) : '';
  const safePhoto =
    params.profilePhotoUrl && params.profilePhotoUrl.length <= 1000 && !params.profilePhotoUrl.startsWith('data:')
      ? clip(params.profilePhotoUrl, 1000)
      : '';
  const safeStoragePath = safePhoto ? clip(params.profilePhotoStoragePath || '', 300) : '';

  if (isLegacy) {
    if (!cleanMemberId) return true;
    const memberRef = doc(db, 'members', cleanMemberId);
    try {
      const snap = await getDoc(memberRef).catch(() => null);
      if (snap && snap.exists()) {
        await updateDoc(memberRef, {
          profilePhotoUrl: safePhoto,
          profilePhotoStoragePath: safeStoragePath,
          updatedAt: serverTimestamp(),
        });
      }
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `members/${cleanMemberId}`);
    }
  }

  if (!isValidCommitteeIdFormat(cid)) {
    throw new Error(`Invalid Committee ID format: ${cid}`);
  }

  if (cleanMemberId) {
    const memberRef = doc(db, 'committees', cid, 'members', cleanMemberId);
    try {
      const snap = await getDoc(memberRef).catch(() => null);
      if (snap && snap.exists()) {
        await updateDoc(memberRef, {
          profilePhotoUrl: safePhoto,
          profilePhotoStoragePath: safeStoragePath,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(memberRef, {
          id: cleanMemberId,
          committeeId: cid,
          ownerUid: resolveTenantOwnerUid(committee, fbUser),
          memberCode: clip(params.memberCode || cleanMemberId, 32),
          fullName: clip(params.fullName || 'Member', 120).padEnd(2, ' '),
          monthlyAmount: 500,
          status: 'active',
          profilePhotoUrl: safePhoto,
          profilePhotoStoragePath: safeStoragePath,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `committees/${cid}/members/${cleanMemberId}`);
    }
  }

  // Also update user_profiles/{fbUser.uid} if it exists for self-updates
  const profileDocId = sanitizeId(String(params.userId || fbUser.uid));
  if (profileDocId) {
    const profileRef = doc(db, 'committees', cid, 'user_profiles', profileDocId);
    try {
      const profSnap = await getDoc(profileRef).catch(() => null);
      if (profSnap && profSnap.exists()) {
        await updateDoc(profileRef, {
          profilePhotoUrl: safePhoto,
          profilePhotoStoragePath: safeStoragePath,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Non-fatal if user_profiles doc is not provisioned yet; members doc is already updated
    }
  }

  return true;
}

/**
 * Immediately deletes a Member document directly in Firebase Firestore so deleted members
 * never reappear on page reload or Render server restart.
 */
export async function deleteDirectMemberInFirestore(
  committee: CommitteeProfile | null,
  memberId: string,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to delete Member records.'),
      OperationType.DELETE,
      `members/${memberId}`
    );
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(memberId);
  if (!id) return false;

  if (isLegacy) {
    if (!isPrimaryFirebaseAdmin(fbUser)) {
      handleFirestoreError(
        new Error('permission-denied: Primary Owner Google Sign-In is required to delete legacy members.'),
        OperationType.DELETE,
        `members/${id}`
      );
    }
    try {
      await deleteDoc(doc(db, 'members', id));
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `members/${id}`);
    }
  }
  if (!isValidCommitteeIdFormat(cid)) return false;
  try {
    await deleteDoc(doc(db, 'committees', cid, 'members', id));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `committees/${cid}/members/${id}`);
  }
}

/**
 * Immediately writes a created or updated Transaction directly to Firebase Firestore under the user's ownerId.
 */
export async function writeDirectTransactionToFirestore(
  committee: CommitteeProfile | null,
  txn: Partial<TransactionRecord> & { id: string },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to save Transaction records.'),
      OperationType.WRITE,
      `transactions/${txn.id}`
    );
  }
  fbUser = activeFbUser;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(txn.id);
  const tDate =
    clip(txn.date, 10).length === 10 ? clip(txn.date, 10) : new Date().toISOString().slice(0, 10);
  const mKey = /^[0-9]{4}-[0-9]{2}$/.test(String(txn.monthKey || '')) ? String(txn.monthKey) : tDate.slice(0, 7);

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    const ref = doc(db, 'transactions', id);
    try {
      const snap = await getDoc(ref).catch(() => null);
      if (!snap || !snap.exists()) {
        const tDoc: Record<string, unknown> = {
          id,
          txnNumber: clip(txn.txnNumber || id, 48),
          date: tDate,
          monthKey: mKey,
          type: ['income', 'expense', 'transfer', 'reversal'].includes(String(txn.type)) ? txn.type : 'income',
          category: clip(txn.category || 'General', 80),
          fundId: sanitizeId(txn.fundId || 'masjid_general'),
          paymentMethod: ['Cash', 'UPI', 'Bank'].includes(String(txn.paymentMethod)) ? txn.paymentMethod : 'Cash',
          amount: Math.max(0.01, Math.min(100000000, Number(txn.amount || 1))),
          partyName: clip(txn.partyName || 'Committee Member', 160),
          description: clip(txn.description || '', 500),
          status: ['approved', 'pending_approval', 'rejected', 'reversed'].includes(String(txn.status))
            ? txn.status
            : 'approved',
          createdBy: clip(txn.createdBy || fbUser.uid, 128),
          createdByName: clip(txn.createdByName || fbUser.displayName || 'Administrator', 120),
          isDemo: Boolean(txn.isDemo),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (txn.targetFundId) tDoc.targetFundId = sanitizeId(txn.targetFundId);
        if (txn.bankAccountId) tDoc.bankAccountId = sanitizeId(txn.bankAccountId);
        if (txn.approvedBy) tDoc.approvedBy = clip(txn.approvedBy, 128);
        if (txn.approvedByName) tDoc.approvedByName = clip(txn.approvedByName, 120);
        await setDoc(ref, tDoc);
      } else {
        const upd: Record<string, unknown> = {
          status: ['approved', 'pending_approval', 'rejected', 'reversed'].includes(String(txn.status))
            ? txn.status
            : snap.data()?.status || 'approved',
          updatedAt: serverTimestamp(),
        };
        if (txn.amount !== undefined && Number.isFinite(Number(txn.amount)) && Number(txn.amount) > 0) {
          upd.amount = Math.max(0.01, Math.min(100000000, Number(txn.amount)));
        }
        if (txn.date && clip(txn.date, 10).length === 10) {
          upd.date = clip(txn.date, 10);
          upd.monthKey = clip(txn.date, 10).slice(0, 7);
        } else if (txn.monthKey && /^[0-9]{4}-[0-9]{2}$/.test(String(txn.monthKey))) {
          upd.monthKey = String(txn.monthKey);
        }
        if (txn.fundId) upd.fundId = sanitizeId(txn.fundId);
        if (txn.paymentMethod && ['Cash', 'UPI', 'Bank'].includes(String(txn.paymentMethod))) {
          upd.paymentMethod = txn.paymentMethod;
        }
        if (txn.category) upd.category = clip(txn.category, 80);
        if (txn.partyName) upd.partyName = clip(txn.partyName, 160);
        if (txn.description !== undefined) upd.description = clip(txn.description, 500);
        if (txn.approvedBy) upd.approvedBy = clip(txn.approvedBy, 128);
        if (txn.approvedByName) upd.approvedByName = clip(txn.approvedByName, 120);
        await updateDoc(ref, upd);
      }
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `transactions/${id}`);
    }
  }

  if (!isValidCommitteeIdFormat(cid)) {
    throw new Error(`Invalid Committee ID format: ${cid}`);
  }
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  const txnPath = `committees/${cid}/transactions/${id}`;
  try {
    const ref = doc(db, 'committees', cid, 'transactions', id);
    const snap = await getDoc(ref).catch(() => null);
    if (!snap || !snap.exists()) {
      const tDoc: Record<string, unknown> = {
        id,
        committeeId: cid,
        ownerUid: resolveTenantOwnerUid(committee, fbUser),
        txnNumber: clip(txn.txnNumber || id, 48),
        date: tDate,
        monthKey: mKey,
        type: ['income', 'expense', 'transfer', 'reversal'].includes(String(txn.type)) ? txn.type : 'income',
        category: clip(txn.category || 'General', 80),
        fundId: sanitizeId(txn.fundId || 'masjid_general'),
        paymentMethod: ['Cash', 'UPI', 'Bank'].includes(String(txn.paymentMethod)) ? txn.paymentMethod : 'Cash',
        amount: Math.max(0.01, Math.min(100000000, Number(txn.amount || 1))),
        partyName: clip(txn.partyName || 'Committee Member', 160),
        description: clip(txn.description || '', 500),
        status: ['approved', 'pending_approval', 'rejected', 'reversed'].includes(String(txn.status))
          ? txn.status
          : 'approved',
        createdBy: clip(txn.createdBy || fbUser.uid, 128),
        createdByName: clip(txn.createdByName || fbUser.displayName || 'Owner', 120),
        isDemo: Boolean(txn.isDemo),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (txn.targetFundId) tDoc.targetFundId = sanitizeId(txn.targetFundId);
      if (txn.bankAccountId) tDoc.bankAccountId = sanitizeId(txn.bankAccountId);
      if (txn.approvedBy) tDoc.approvedBy = clip(txn.approvedBy, 128);
      if (txn.approvedByName) tDoc.approvedByName = clip(txn.approvedByName, 120);
      await setDoc(ref, tDoc);
    } else {
      const upd: Record<string, unknown> = {
        status: ['approved', 'pending_approval', 'rejected', 'reversed'].includes(String(txn.status))
          ? txn.status
          : snap.data()?.status || 'approved',
        description: clip(txn.description ?? snap.data()?.description ?? '', 500),
        updatedAt: serverTimestamp(),
      };
      if (txn.amount !== undefined && Number.isFinite(Number(txn.amount)) && Number(txn.amount) > 0) {
        upd.amount = Math.max(0.01, Math.min(100000000, Number(txn.amount)));
      }
      if (txn.date && clip(txn.date, 10).length === 10) {
        upd.date = clip(txn.date, 10);
        upd.monthKey = clip(txn.date, 10).slice(0, 7);
      } else if (txn.monthKey && /^[0-9]{4}-[0-9]{2}$/.test(String(txn.monthKey))) {
        upd.monthKey = String(txn.monthKey);
      }
      if (txn.fundId) upd.fundId = sanitizeId(txn.fundId);
      if (txn.paymentMethod && ['Cash', 'UPI', 'Bank'].includes(String(txn.paymentMethod))) {
        upd.paymentMethod = txn.paymentMethod;
      }
      if (txn.category) upd.category = clip(txn.category, 80);
      if (txn.partyName) upd.partyName = clip(txn.partyName, 160);
      if (txn.approvedBy) upd.approvedBy = clip(txn.approvedBy, 128);
      if (txn.approvedByName) upd.approvedByName = clip(txn.approvedByName, 120);
      await updateDoc(ref, upd);
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, txnPath);
  }
}

/**
 * Permanently deletes a Fund Entry / Transaction from Firebase Firestore (Strictly Owner-only via rules).
 */
export async function deleteDirectTransactionInFirestore(
  committee: CommitteeProfile | null,
  txnId: string,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  const activeFbUser = await ensureFreshFirebaseAuthForWrite(fbUser, {
    forceRefreshToken: true,
    allowAnonymousFallback: true,
  });
  if (!activeFbUser || !isFirebaseTenantAuthenticated(activeFbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to delete Transaction records.'),
      OperationType.DELETE,
      `transactions/${txnId}`
    );
  }
  fbUser = activeFbUser;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(txnId);

  if (isLegacy) {
    const path = `transactions/${id}`;
    try {
      await deleteDoc(doc(db, 'transactions', id));
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  if (!isValidCommitteeIdFormat(cid)) {
    throw new Error(`Invalid Committee ID format: ${cid}`);
  }
  const txnPath = `committees/${cid}/transactions/${id}`;
  try {
    await deleteDoc(doc(db, 'committees', cid, 'transactions', id));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, txnPath);
  }
}

/**
 * Records an immutable Owner Fund Entry Edit/Delete Audit Log directly in Firebase Firestore.
 */
export async function writeDirectFundAuditLogToFirestore(
  committee: CommitteeProfile | null,
  audit: {
    action: string;
    entityId: string;
    txnNumber?: string;
    oldAmount?: number;
    newAmount?: number;
    date?: string;
    ownerId?: string;
    ownerName?: string;
    reason?: string;
    timestamp?: string;
  },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) return false;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const auditId = sanitizeId(`aud_txn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const ts = clip(audit.timestamp || new Date().toISOString(), 40);
  const summaryReason = clip(
    `${audit.reason || audit.action} | Old: ₹${Number(audit.oldAmount || 0)} → New: ₹${Number(audit.newAmount || 0)} | Date: ${audit.date || ts.slice(0, 10)} | Owner: ${audit.ownerName || 'Owner'}`,
    500
  );

  try {
    if (isLegacy) {
      await setDoc(doc(db, 'audit_logs', auditId), {
        id: auditId,
        timestamp: ts,
        adminId: clip(audit.ownerId || fbUser.uid, 128),
        adminName: clip(audit.ownerName || fbUser.displayName || 'Committee Owner', 120),
        action: clip(audit.action || 'FUND_ENTRY_EDITED', 80),
        entityType: 'transaction',
        entityId: clip(audit.entityId || auditId, 120),
        beforeData: clip(JSON.stringify({ amount: Number(audit.oldAmount || 0), txnNumber: audit.txnNumber || '' }), 4000),
        afterData: clip(
          JSON.stringify({
            oldAmount: Number(audit.oldAmount || 0),
            newAmount: Number(audit.newAmount || 0),
            date: audit.date || ts.slice(0, 10),
            ownerName: audit.ownerName || 'Committee Owner',
          }),
          4000
        ),
        reason: summaryReason,
        createdAt: serverTimestamp(),
      });
      return true;
    }
    if (!isValidCommitteeIdFormat(cid)) return false;
    await setDoc(doc(db, 'committees', cid, 'audit_logs', auditId), {
      id: auditId,
      committeeId: cid,
      ownerUid: resolveTenantOwnerUid(committee, fbUser),
      timestamp: ts,
      actorId: clip(audit.ownerId || fbUser.uid, 128),
      actorName: clip(audit.ownerName || fbUser.displayName || 'Committee Owner', 120),
      action: clip(audit.action || 'FUND_ENTRY_EDITED', 80),
      entityType: 'transaction',
      entityId: clip(audit.entityId || auditId, 120),
      reason: summaryReason,
      createdAt: serverTimestamp(),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Immediately writes updated Settings directly to Firebase Firestore under the user's committee/ownerId.
 */
export async function writeDirectSettingsToFirestore(
  committee: CommitteeProfile | null,
  settings: AppSettings,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to save Settings.'),
      OperationType.WRITE,
      'settings/default'
    );
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  if (isLegacy) {
    return syncSettingsToFirestore(settings);
  }
  if (!isValidCommitteeIdFormat(cid)) return false;
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  const settingsPath = `committees/${cid}/settings/default`;
  try {
    const settingsPayload: Record<string, unknown> = {
      committeeId: cid,
      committeeName: clip(settings.committeeName || committee?.committeeName || 'Committee', 200).padEnd(2, '_'),
      village: clip(committee?.village || 'Committee Village', 160).padEnd(2, '_'),
      address: clip(settings.committeeAddress || committee?.address || 'Committee Address', 300).padEnd(3, '_'),
      defaultLanguage:
        settings.defaultLanguage === 'hi' || settings.defaultLanguage === 'ur' ? settings.defaultLanguage : 'en',
      updatedAt: serverTimestamp(),
    };
    const safeLogo = settings.appLogoUrl || committee?.logoUrl || '';
    if (safeLogo && safeLogo.length <= 1000 && !safeLogo.startsWith('data:')) {
      settingsPayload.logoUrl = clip(safeLogo, 1000);
    }
    const safeLogoPath = settings.appLogoStoragePath || committee?.logoStoragePath || '';
    if (safeLogoPath) {
      settingsPayload.logoStoragePath = clip(safeLogoPath, 300);
    }
    if (settings.sadarName) settingsPayload.sadarName = clip(settings.sadarName, 120);
    if (settings.sadarPhone) settingsPayload.sadarPhone = clip(settings.sadarPhone, 24);
    if (settings.sadarPhotoUrl && settings.sadarPhotoUrl.length <= 1000 && !settings.sadarPhotoUrl.startsWith('data:')) {
      settingsPayload.sadarPhotoUrl = clip(settings.sadarPhotoUrl, 1000);
    }
    if (settings.secretaryName) settingsPayload.secretaryName = clip(settings.secretaryName, 120);
    if (settings.secretaryPhone) settingsPayload.secretaryPhone = clip(settings.secretaryPhone, 24);
    if (
      settings.secretaryPhotoUrl &&
      settings.secretaryPhotoUrl.length <= 1000 &&
      !settings.secretaryPhotoUrl.startsWith('data:')
    ) {
      settingsPayload.secretaryPhotoUrl = clip(settings.secretaryPhotoUrl, 1000);
    }
    await setDoc(doc(db, 'committees', cid, 'settings', 'default'), settingsPayload);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, settingsPath);
  }
}

/**
 * Rule 2 — Direct Cloud-First UI State Builder:
 * Converts a raw Firebase Firestore snapshot directly into ready-to-render UI state
 * so the app immediately displays real Firestore data on load (and offline via persistentLocalCache)
 * without ever flashing empty 0 values.
 */
export function buildUiStateFromFirestoreSnapshot(
  snapshot: FirestoreHydrationSnapshot,
  committee: CommitteeProfile | null
): {
  summary: DashboardSummary;
  funds: FundSummary[];
  members: MemberSummary[];
  transactions: TransactionRecord[];
  staff: StaffSummary[];
  bankAccounts: BankAccountRecord[];
  positions: CommitteeMemberRecord[];
  closings: MonthlyClosingRecord[];
  settings: AppSettings | null;
} {
  const nowMonthKey = new Date().toISOString().slice(0, 7);

  const funds: FundSummary[] = snapshot.funds.map((f: any) => ({
    id: String(f.id || ''),
    code: String(f.code || f.id || ''),
    nameEn: String(f.nameEn || 'Fund'),
    nameHi: String(f.nameHi || f.nameEn || 'Fund'),
    nameUr: String(f.nameUr || f.nameEn || 'Fund'),
    scope: (['masjid', 'madrasa', 'restricted', 'general'].includes(f.scope) ? f.scope : 'general') as FundSummary['scope'],
    isRestricted: Boolean(f.isRestricted),
    restrictedRule: String(f.restrictedRule || ''),
    description: String(f.description || ''),
    isActive: f.isActive !== false,
    openingBalance: Number(f.openingBalance || 0),
    totalIncome: Number(f.totalIncome || 0),
    totalExpense: Number(f.totalExpense || 0),
    transfersIn: Number(f.transfersIn || 0),
    transfersOut: Number(f.transfersOut || 0),
    currentBalance: Number(f.currentBalance ?? f.openingBalance ?? 0),
    pendingCount: 0,
    transactionCount: 0,
  }));

  const contribByMember = new Map<string, Array<Record<string, unknown>>>();
  for (const c of snapshot.contributions) {
    const mid = String(c.memberId || '');
    if (!mid) continue;
    const arr = contribByMember.get(mid) || [];
    arr.push(c);
    contribByMember.set(mid, arr);
  }

  const members: MemberSummary[] = snapshot.members.map((m: any) => {
    const id = String(m.id || '');
    const mContribs = (contribByMember.get(id) || []).sort((a, b) =>
      String(a.monthKey || '').localeCompare(String(b.monthKey || ''))
    );
    const monthHistory = mContribs.map((c: any) => {
      const expected = Number(c.expectedAmount || m.monthlyAmount || 500);
      const paid = Number(c.paidAmount || 0);
      const remaining = Number(c.remainingAmount ?? Math.max(0, expected - paid));
      const rawStatus = String(c.status || 'unpaid');
      const status: 'paid' | 'partial' | 'unpaid' =
        rawStatus === 'paid' ? 'paid' : rawStatus === 'partial' ? 'partial' : 'unpaid';
      return {
        monthKey: String(c.monthKey || nowMonthKey),
        expected,
        paid,
        remaining,
        status,
        dueStatus: (['paid', 'partial', 'unpaid', 'overdue'].includes(rawStatus) ? rawStatus : status) as
          | 'paid'
          | 'partial'
          | 'unpaid'
          | 'overdue',
        paidDate: c.paidDate ? String(c.paidDate) : undefined,
        txnNumber: c.txnNumber ? String(c.txnNumber) : undefined,
      };
    });
    const pendingMonths = monthHistory.filter((h) => h.remaining > 0).map((h) => h.monthKey);
    const totalExpected = Number(
      m.totalExpected ?? monthHistory.reduce((s, h) => s + h.expected, 0)
    );
    const totalPaid = Number(m.totalPaid ?? monthHistory.reduce((s, h) => s + h.paid, 0));
    const outstandingAmount = Number(
      m.outstandingAmount ?? monthHistory.reduce((s, h) => s + h.remaining, 0)
    );
    return {
      id,
      memberCode: String(m.memberCode || id),
      fullName: String(m.fullName || 'Member'),
      phone: String(m.phone || m.phoneMasked || ''),
      village: String(m.village || ''),
      monthlyAmount: Number(m.monthlyAmount || 500),
      contributionFrequency: (['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(String(m.contributionFrequency || ''))
        ? m.contributionFrequency
        : 'monthly') as MemberSummary['contributionFrequency'],
      contributionPeriodMonths: ([1, 3, 6, 12].includes(Number(m.contributionPeriodMonths))
        ? Number(m.contributionPeriodMonths)
        : 1) as MemberSummary['contributionPeriodMonths'],
      joiningDate: String(m.joiningDate || '2025-01-01'),
      status: m.status === 'inactive' ? 'inactive' : 'active',
      totalExpected,
      totalPaid,
      outstandingAmount,
      pendingMonthsCount: Number(m.pendingMonthsCount ?? pendingMonths.length),
      pendingMonths,
      pendingSince: m.pendingSince ? String(m.pendingSince) : pendingMonths[0] || null,
      monthHistory,
      profilePhotoUrl: m.profilePhotoUrl ? String(m.profilePhotoUrl) : '',
      profilePhotoStoragePath: m.profilePhotoStoragePath ? String(m.profilePhotoStoragePath) : '',
      isDemo: Boolean(m.isDemo),
    };
  });

  const transactions: TransactionRecord[] = snapshot.transactions
    .map((tx: any) => ({
      id: String(tx.id || ''),
      txnNumber: String(tx.txnNumber || tx.id || ''),
      date: String(tx.date || new Date().toISOString().slice(0, 10)),
      createdAt:
        tx.createdAt && typeof tx.createdAt?.toDate === 'function'
          ? tx.createdAt.toDate().toISOString()
          : String(tx.date || new Date().toISOString()),
      monthKey: String(tx.monthKey || String(tx.date || nowMonthKey).slice(0, 7)),
      type: (['income', 'expense', 'transfer', 'reversal'].includes(tx.type) ? tx.type : 'income') as TransactionRecord['type'],
      category: String(tx.category || 'General'),
      fundId: String(tx.fundId || 'masjid_general'),
      targetFundId: tx.targetFundId ? String(tx.targetFundId) : null,
      bankAccountId: tx.bankAccountId ? String(tx.bankAccountId) : null,
      paymentMethod: (['Cash', 'UPI', 'Bank'].includes(tx.paymentMethod) ? tx.paymentMethod : 'Cash') as TransactionRecord['paymentMethod'],
      amount: Number(tx.amount || 0),
      partyName: String(tx.partyName || 'Committee Member'),
      memberId: tx.memberId ? String(tx.memberId) : null,
      description: String(tx.description || ''),
      receiptUrl: null,
      status: (['approved', 'pending_approval', 'rejected', 'reversed'].includes(tx.status) ? tx.status : 'approved') as TransactionRecord['status'],
      createdBy: String(tx.createdBy || ''),
      createdByName: String(tx.createdByName || 'Owner'),
      approvedBy: tx.approvedBy ? String(tx.approvedBy) : null,
      approvedByName: tx.approvedByName ? String(tx.approvedByName) : null,
      approvedAt: null,
      rejectionReason: null,
      reversedTxnId: null,
      isDemo: Boolean(tx.isDemo),
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const bankAccounts: BankAccountRecord[] = snapshot.bankAccounts.map((b: any) => ({
    id: String(b.id || ''),
    bankName: String(b.bankName || 'Bank Account'),
    accountName: String(b.accountName || 'Committee Account'),
    accountNumber: String(b.accountNumber || ''),
    ifsc: String(b.ifsc || ''),
    branch: String(b.branch || ''),
    upiId: String(b.upiId || ''),
    qrCodeUrl: b.qrCodeUrl ? String(b.qrCodeUrl) : undefined,
    fundScope: String(b.fundScope || 'All Funds'),
    openingBalance: Number(b.openingBalance || 0),
    currentBalance: Number(b.currentBalance ?? b.openingBalance ?? 0),
    instructions: String(b.instructions || ''),
    isActive: b.isActive !== false,
    isDemo: Boolean(b.isDemo),
  }));

  const staff: StaffSummary[] = snapshot.staff.map((st: any) => ({
    id: String(st.id || ''),
    name: String(st.name || 'Staff Member'),
    designation: String(st.designation || 'Staff'),
    institution: st.institution === 'madrasa' ? 'madrasa' : 'masjid',
    fundId: String(st.fundId || 'masjid_general'),
    monthlySalary: Number(st.monthlySalary || 0),
    joiningDate: String(st.joiningDate || '2025-01-01'),
    phone: String(st.phone || ''),
    status: st.status === 'inactive' ? 'inactive' : 'active',
    totalPayable: Number(st.totalPayable || 0),
    totalPaid: Number(st.totalPaid || 0),
    totalPending: Number(st.totalPending || 0),
    pendingMonths: [],
    maxPendingDays: Number(st.maxPendingDays || 0),
    monthlyHistory: [],
    isDemo: Boolean(st.isDemo),
  }));

  const positions: CommitteeMemberRecord[] = snapshot.positions.map((p: any) => ({
    id: String(p.id || ''),
    roleKey: (['sadar', 'secretary', 'treasurer', 'vice_president', 'member'].includes(p.roleKey)
      ? p.roleKey
      : 'member') as CommitteeMemberRecord['roleKey'],
    designationEn: String(p.designationEn || p.roleTitle || 'Committee Member'),
    designationHi: String(p.designationHi || p.designationEn || ''),
    designationUr: String(p.designationUr || p.designationEn || ''),
    fullName: String(p.fullName || 'Committee Member'),
    phone: String(p.phone || p.phoneMasked || ''),
    photoUrl: p.photoUrl ? String(p.photoUrl) : '',
    appointmentDate: String(p.appointmentDate || p.termStart || ''),
    termStart: String(p.termStart || p.tenureStart || ''),
    termEnd: String(p.termEnd || p.tenureEnd || ''),
    isActive: p.isActive !== false,
    updatedByName: String(p.updatedByName || 'Firebase Cloud'),
    updatedAt: new Date().toISOString(),
    isDemo: Boolean(p.isDemo),
  }));

  const closings: MonthlyClosingRecord[] = snapshot.closings.map((cl: any) => ({
    monthKey: String(cl.monthKey || nowMonthKey),
    isLocked: cl.isLocked !== false,
    totalIncome: Number(cl.totalIncome || 0),
    totalExpense: Number(cl.totalExpense || 0),
    outstandingContributions: Number(cl.outstandingContributions || 0),
    pendingSalaries: Number(cl.pendingSalaries || 0),
    closingBalance: Number(cl.closingBalance || 0),
    closedAt: null,
    closedByName: cl.closedByName ? String(cl.closedByName) : null,
    reopenedAt: null,
    reopenedByName: null,
    reopenReason: cl.reopenReason ? String(cl.reopenReason) : null,
  }));

  const totalBalance = funds.reduce((s, f) => s + f.currentBalance, 0);
  const totalBankBalance = bankAccounts.reduce((s, b) => s + b.currentBalance, 0);
  const totalCashBalance = Math.max(0, totalBalance - totalBankBalance);
  const findFundBal = (id: string) => funds.find((f) => f.id === id)?.currentBalance || 0;

  const approvedTxns = transactions.filter((tx) => tx.status === 'approved');
  const monthlyIncome = approvedTxns
    .filter((tx) => tx.monthKey === nowMonthKey && tx.type === 'income')
    .reduce((s, tx) => s + tx.amount, 0);
  const monthlyExpense = approvedTxns
    .filter((tx) => tx.monthKey === nowMonthKey && tx.type === 'expense')
    .reduce((s, tx) => s + tx.amount, 0);

  const sRaw = snapshot.settings as Record<string, any> | null;
  const activeSadarPos = positions.find((p) => p.isActive && p.roleKey === 'sadar');
  const activeSecretaryPos = positions.find((p) => p.isActive && p.roleKey === 'secretary');

  const summary: DashboardSummary = {
    totalBankBalance,
    totalCashBalance,
    totalBalance,
    monthlyIncome,
    monthlyExpense,
    monthlyContributionsReceived: members.reduce(
      (s, m) => s + (m.monthHistory.find((h) => h.monthKey === nowMonthKey)?.paid || 0),
      0
    ),
    totalContributionsReceived: members.reduce((s, m) => s + m.totalPaid, 0),
    totalOutstandingContributions: members.reduce((s, m) => s + m.outstandingAmount, 0),
    outstandingMemberCount: members.filter((m) => m.outstandingAmount > 0).length,
    totalPendingSalaries: staff.reduce((s, st) => s + st.totalPending, 0),
    masjidBalance: findFundBal('masjid_general'),
    madrasaBalance: findFundBal('madrasa_general'),
    ramadanBalance: findFundBal('ramadan_fund'),
    zakatBalance: findFundBal('zakat_fund'),
    fitraBalance: findFundBal('fitra_fund'),
    sadqaBalance: findFundBal('sadqa_fund'),
    rabiUlAwwalBalance: findFundBal('rabi_ul_awwal'),
    jumaBalance: findFundBal('juma_collection'),
    pendingApprovalsCount: transactions.filter((tx) => tx.status === 'pending_approval').length,
    pendingVerificationsCount: 0,
    monthlyChart: [{ monthKey: nowMonthKey, label: nowMonthKey, income: monthlyIncome, expense: monthlyExpense }],
    currentMonthKey: nowMonthKey,
    leadership: {
      sadar: {
        roleKey: 'sadar',
        designationEn: activeSadarPos?.designationEn || 'Sadar (President)',
        designationHi: activeSadarPos?.designationHi || 'सदर (अध्यक्ष)',
        designationUr: activeSadarPos?.designationUr || 'صدر',
        fullName: String(activeSadarPos?.fullName || sRaw?.sadarName || '').trim(),
        phone: String(activeSadarPos?.phone || sRaw?.sadarPhone || '').trim(),
        photoUrl: String(activeSadarPos?.photoUrl || sRaw?.sadarPhotoUrl || '').trim(),
        source: activeSadarPos ? 'position' : sRaw?.sadarName ? 'settings' : 'unassigned',
      },
      secretary: {
        roleKey: 'secretary',
        designationEn: activeSecretaryPos?.designationEn || 'Secretary',
        designationHi: activeSecretaryPos?.designationHi || 'सेक्रेटरी (सचिव)',
        designationUr: activeSecretaryPos?.designationUr || 'سیکریٹری',
        fullName: String(activeSecretaryPos?.fullName || sRaw?.secretaryName || '').trim(),
        phone: String(activeSecretaryPos?.phone || sRaw?.secretaryPhone || '').trim(),
        photoUrl: String(activeSecretaryPos?.photoUrl || sRaw?.secretaryPhotoUrl || '').trim(),
        source: activeSecretaryPos ? 'position' : sRaw?.secretaryName ? 'settings' : 'unassigned',
      },
    },
  };

  const settings: AppSettings | null = sRaw
    ? {
        appMainName: 'AMANAT',
        appMainNameLocked: true,
        committeeName: String(sRaw.committeeName || committee?.committeeName || 'AMANAT Committee'),
        committeeAddress: String(sRaw.committeeAddress || sRaw.address || committee?.address || ''),
        appLogoUrl: String(sRaw.appLogoUrl || sRaw.logoUrl || committee?.logoUrl || '/assets/amanat-logo.png'),
        appLogoStoragePath: String(sRaw.appLogoStoragePath || sRaw.logoStoragePath || committee?.logoStoragePath || ''),
        defaultLanguage: (sRaw.defaultLanguage === 'hi' || sRaw.defaultLanguage === 'ur' ? sRaw.defaultLanguage : 'en'),
        memberLoginEnabled: sRaw.memberLoginEnabled !== false,
        autoBackupEnabled: sRaw.autoBackupEnabled !== false,
        dualApprovalEnabled: Boolean(sRaw.dualApprovalEnabled),
        dualApprovalLimit: Number(sRaw.dualApprovalLimit || 5000),
        reminderDayOfMonth: Number(sRaw.reminderDayOfMonth || 5),
        reminderFrequency:
          sRaw.reminderFrequency === 'weekly' || sRaw.reminderFrequency === 'biweekly'
            ? sRaw.reminderFrequency
            : 'monthly',
        defaultMonthlyContribution: Number(sRaw.defaultMonthlyContribution || 500),
        hideMemberPhonesForMembers: Boolean(sRaw.hideMemberPhonesForMembers),
        isDemoDataActive: Boolean(sRaw.isDemoDataActive),
        lastBackupAt: null,
        sadarName: String(sRaw.sadarName || ''),
        sadarPhone: String(sRaw.sadarPhone || ''),
        sadarPhotoUrl: String(sRaw.sadarPhotoUrl || ''),
        secretaryName: String(sRaw.secretaryName || ''),
        secretaryPhone: String(sRaw.secretaryPhone || ''),
        secretaryPhotoUrl: String(sRaw.secretaryPhotoUrl || ''),
      }
    : null;

  return {
    summary,
    funds,
    members,
    transactions,
    staff,
    bankAccounts,
    positions,
    closings,
    settings,
  };
}

// =========================================================================
// FEATURE 1: COMMITTEE MEETINGS & NOTICE BOARD DIRECT FIRESTORE SYNC
// =========================================================================

export async function writeDirectMeetingToFirestore(
  committee: CommitteeProfile | null,
  meeting: Partial<CommitteeMeetingRecord> & { id: string },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) return false;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(meeting.id);
  const mDate =
    typeof meeting.meetingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(meeting.meetingDate)
      ? meeting.meetingDate
      : new Date().toISOString().slice(0, 10);
  const nDate =
    typeof meeting.nextMeetingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(meeting.nextMeetingDate)
      ? meeting.nextMeetingDate
      : '';
  const safePhoto =
    typeof meeting.photoUrl === 'string' && meeting.photoUrl.length <= 500 && !meeting.photoUrl.startsWith('data:')
      ? clip(meeting.photoUrl, 500)
      : '';
  const postedByRole = ['owner', 'admin_main', 'admin_secondary', 'committee_admin'].includes(
    String(meeting.postedByRole || '')
  )
    ? String(meeting.postedByRole)
    : 'admin_main';

  const location = clip(meeting.location || 'Committee Hall', 200).padEnd(2, ' ');
  const subject = clip(meeting.subject || 'Committee Meeting', 240).padEnd(3, ' ');

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    const ref = doc(db, 'meetings', id);
    try {
      const snap = await getDoc(ref).catch(() => null);
      if (!snap || !snap.exists()) {
        await setDoc(ref, {
          id,
          committeeId: 'CMT-SGN-0001',
          village: clip(meeting.village || committee?.village || '', 160),
          meetingDate: mDate,
          location,
          subject,
          decisions: clip(meeting.decisions || '', 4000),
          resolutionsPassed: clip(meeting.resolutionsPassed || '', 4000),
          rulesPassed: clip(meeting.rulesPassed || '', 4000),
          nextMeetingDate: nDate,
          details: clip(meeting.details || '', 12000),
          photoUrl: safePhoto,
          isImportant: meeting.isImportant !== false,
          postedById: clip(meeting.postedById || fbUser.uid, 128),
          postedByName: clip(meeting.postedByName || fbUser.displayName || 'Administrator', 120),
          postedByRole,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          village: clip(meeting.village ?? snap.data()?.village ?? '', 160),
          meetingDate: mDate,
          location,
          subject,
          decisions: clip(meeting.decisions ?? '', 4000),
          resolutionsPassed: clip(meeting.resolutionsPassed ?? '', 4000),
          rulesPassed: clip(meeting.rulesPassed ?? '', 4000),
          nextMeetingDate: nDate,
          details: clip(meeting.details ?? '', 12000),
          photoUrl: safePhoto,
          isImportant: meeting.isImportant !== false,
          updatedAt: serverTimestamp(),
        });
      }
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `meetings/${id}`);
    }
  }

  if (!isValidCommitteeIdFormat(cid)) return false;
  if (committee) {
    await registerCommitteeInFirestore(committee, fbUser);
  }
  const meetingPath = `committees/${cid}/meetings/${id}`;
  try {
    const ref = doc(db, 'committees', cid, 'meetings', id);
    const snap = await getDoc(ref).catch(() => null);
    if (!snap || !snap.exists()) {
      await setDoc(ref, {
        id,
        committeeId: cid,
        ownerUid: committee?.ownerUid || fbUser.uid,
        village: clip(meeting.village || committee?.village || '', 160),
        meetingDate: mDate,
        location,
        subject,
        decisions: clip(meeting.decisions || '', 4000),
        resolutionsPassed: clip(meeting.resolutionsPassed || '', 4000),
        rulesPassed: clip(meeting.rulesPassed || '', 4000),
        nextMeetingDate: nDate,
        details: clip(meeting.details || '', 12000),
        photoUrl: safePhoto,
        isImportant: meeting.isImportant !== false,
        postedById: clip(meeting.postedById || fbUser.uid, 128),
        postedByName: clip(meeting.postedByName || fbUser.displayName || 'Committee Admin', 120),
        postedByRole,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        village: clip(meeting.village ?? snap.data()?.village ?? '', 160),
        meetingDate: mDate,
        location,
        subject,
        decisions: clip(meeting.decisions ?? '', 4000),
        resolutionsPassed: clip(meeting.resolutionsPassed ?? '', 4000),
        rulesPassed: clip(meeting.rulesPassed ?? '', 4000),
        nextMeetingDate: nDate,
        details: clip(meeting.details ?? '', 12000),
        photoUrl: safePhoto,
        isImportant: meeting.isImportant !== false,
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, meetingPath);
  }
}

export async function deleteDirectMeetingInFirestore(
  committee: CommitteeProfile | null,
  meetingId: string,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    handleFirestoreError(
      new Error('unauthenticated: Firebase Authentication session is required to delete Meeting records.'),
      OperationType.DELETE,
      `meetings/${meetingId}`
    );
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(meetingId);
  if (!id) return false;

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    try {
      await deleteDoc(doc(db, 'meetings', id));
      return true;
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `meetings/${id}`);
    }
  }
  if (!isValidCommitteeIdFormat(cid)) return false;
  try {
    await deleteDoc(doc(db, 'committees', cid, 'meetings', id));
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `committees/${cid}/meetings/${id}`);
  }
}

export async function syncMeetingDismissalToFirestore(
  committee: CommitteeProfile | null,
  dismissedMeetingIds: string[],
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) return false;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  if (!isValidCommitteeIdFormat(cid)) return false;

  const cleanIds = Array.from(
    new Set(
      dismissedMeetingIds
        .map((x) => clip(String(x || '').trim(), 128))
        .filter((x) => x.length >= 1)
    )
  ).slice(0, 500);

  const payload = {
    userId: fbUser.uid,
    committeeId: cid,
    dismissedMeetingIds: cleanIds,
    updatedAt: serverTimestamp(),
  };

  try {
    if (isLegacy) {
      await setDoc(doc(db, 'users', fbUser.uid, 'meeting_preferences', cid), payload);
    } else {
      await setDoc(doc(db, 'committees', cid, 'meeting_preferences', fbUser.uid), payload);
    }
    return true;
  } catch {
    return false;
  }
}

// =========================================================================
// PERMANENT CLOUD-FIRST DIRECT WRITERS (ALL ENTITIES + AWAITED COMMIT ENGINE)
// =========================================================================

async function ensureLegacyAdminOrThrow(fbUser: FirebaseUser): Promise<void> {
  const allowed = await isFirebaseAdminUser(fbUser);
  if (!allowed) {
    handleFirestoreError(
      new Error(
        'permission-denied: Active Admin or Owner authorization in Firestore is required to write to CMT-SGN-0001.'
      ),
      OperationType.WRITE,
      'committees/CMT-SGN-0001'
    );
  }
}

export async function writeDirectContributionBatchToFirestore(
  committee: CommitteeProfile | null,
  member: Partial<MemberSummary> & { id: string },
  txn: (Partial<TransactionRecord> & { id: string }) | null,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    throw new Error('Firebase Cloud session is not connected.');
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const memberId = sanitizeId(member.id);

  // 1. Write member summary (for non-Owner Admins under hardened Owner-only member-update rules,
  //    updating an already-existing member doc is intentionally denied — continue saving the new transaction & contributions)
  try {
    await writeDirectMemberToFirestore(committee, member, fbUser);
  } catch (memberErr: any) {
    const code = String(memberErr?.code || memberErr?.message || '');
    if (!/permission-denied|insufficient permissions/i.test(code)) {
      throw memberErr;
    }
  }

  // 2. Write linked transaction if present
  if (txn && txn.id) {
    const okTxn = await writeDirectTransactionToFirestore(committee, txn, fbUser);
    if (!okTxn) {
      throw new Error('Failed to save contribution receipt transaction to Cloud Firestore.');
    }
  }

  // 3. Write ALL contribution months for this member via chunked writeBatch
  const months = Array.isArray(member.monthHistory) ? member.monthHistory : [];
  if (months.length === 0) return true;

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
  } else {
    await ensureCommitteeDocInitializedIfOwner(committee, fbUser).catch(() => {});
  }
  const tenantOwnerUid = resolveTenantOwnerUid(committee, fbUser);

  let batch = writeBatch(db);
  let ops = 0;
  for (const mh of months) {
    if (!/^[0-9]{4}-[0-9]{2}$/.test(mh.monthKey)) continue;
    const contribId = sanitizeId(`${memberId}_${mh.monthKey}`);
    const cStatus =
      mh.dueStatus && ['paid', 'partial', 'unpaid', 'overdue'].includes(mh.dueStatus)
        ? mh.dueStatus
        : mh.status;
    const cDoc: Record<string, unknown> = {
      id: contribId,
      memberId,
      memberCode: clip(member.memberCode || memberId, 32),
      memberName: clip(member.fullName || 'Member', 120),
      monthKey: mh.monthKey,
      expectedAmount: Math.max(1, Math.min(1000000, Number(mh.expected || member.monthlyAmount || 500))),
      paidAmount: Math.max(0, Math.min(1000000, Number(mh.paid || 0))),
      remainingAmount: Math.max(0, Math.min(1000000, Number(mh.remaining || 0))),
      status: ['paid', 'partial', 'unpaid', 'overdue'].includes(cStatus) ? cStatus : 'unpaid',
      updatedAt: serverTimestamp(),
    };
    if (mh.paidDate) cDoc.paidDate = clip(mh.paidDate, 32);
    if (mh.txnNumber) cDoc.txnNumber = clip(mh.txnNumber, 48);

    if (isLegacy) {
      batch.set(doc(db, 'contributions', contribId), cDoc);
    } else {
      cDoc.committeeId = cid;
      cDoc.ownerUid = tenantOwnerUid;
      batch.set(doc(db, 'committees', cid, 'contributions', contribId), cDoc);
    }
    ops += 1;
    if (ops >= 380) {
      await batch.commit();
      batch = writeBatch(db);
      ops = 0;
    }
  }
  if (ops > 0) {
    await batch.commit();
  }
  return true;
}

export async function writeDirectBankAccountToFirestore(
  committee: CommitteeProfile | null,
  bank: Partial<BankAccountRecord> & { id: string },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    throw new Error('Firebase Cloud session is not connected.');
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(bank.id);

  const payload: Record<string, unknown> = {
    id,
    bankName: clip(bank.bankName || 'Bank Account', 120),
    accountName: clip(bank.accountName || 'Committee Account', 160),
    accountNumber: clip(bank.accountNumber || '0000', 40).padEnd(4, '0'),
    ifsc: clip(bank.ifsc || '0000', 20).padEnd(4, '0'),
    branch: clip(bank.branch || '', 120),
    upiId: clip(bank.upiId || '', 120),
    fundScope: clip(bank.fundScope || 'All Funds', 120),
    openingBalance: Number(bank.openingBalance || 0),
    currentBalance: Number(bank.currentBalance ?? bank.openingBalance ?? 0),
    instructions: clip(bank.instructions || '', 500),
    isActive: bank.isActive !== false,
    isDemo: Boolean(bank.isDemo),
    updatedAt: serverTimestamp(),
  };
  if (bank.qrCodeUrl && bank.qrCodeUrl.length <= 500 && !bank.qrCodeUrl.startsWith('data:')) {
    payload.qrCodeUrl = clip(bank.qrCodeUrl, 500);
  }

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    await setDoc(doc(db, 'bank_accounts', id), payload);
    return true;
  }

  if (!isValidCommitteeIdFormat(cid)) throw new Error('Invalid Committee ID.');
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  payload.committeeId = cid;
  payload.ownerUid = resolveTenantOwnerUid(committee, fbUser);
  await setDoc(doc(db, 'committees', cid, 'bank_accounts', id), payload);
  return true;
}

export async function writeDirectStaffToFirestore(
  committee: CommitteeProfile | null,
  st: Partial<StaffSummary> & { id: string },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    throw new Error('Firebase Cloud session is not connected.');
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(st.id);
  const jDate =
    clip(st.joiningDate, 10).length === 10 ? clip(st.joiningDate, 10) : new Date().toISOString().slice(0, 10);

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    await setDoc(doc(db, 'salaries', id), {
      id,
      name: clip(st.name || 'Staff Member', 120),
      designation: clip(st.designation || 'Staff', 100),
      institution: st.institution === 'madrasa' ? 'madrasa' : 'masjid',
      fundId: sanitizeId(st.fundId || 'masjid_general'),
      monthlySalary: Math.max(1, Math.min(1000000, Number(st.monthlySalary || 1000))),
      joiningDate: jDate,
      status: st.status === 'inactive' ? 'inactive' : 'active',
      totalPayable: Math.max(0, Number(st.totalPayable || 0)),
      totalPaid: Math.max(0, Number(st.totalPaid || 0)),
      totalPending: Math.max(0, Number(st.totalPending || 0)),
      maxPendingDays: Math.max(0, Math.round(Number(st.maxPendingDays || 0))),
      isDemo: Boolean(st.isDemo),
      updatedAt: serverTimestamp(),
    });
    return true;
  }

  if (!isValidCommitteeIdFormat(cid)) throw new Error('Invalid Committee ID.');
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  await setDoc(doc(db, 'committees', cid, 'salaries', id), {
    id,
    committeeId: cid,
    ownerUid: resolveTenantOwnerUid(committee, fbUser),
    name: clip(st.name || 'Staff Member', 120),
    designation: clip(st.designation || 'Staff', 100),
    institution: st.institution === 'madrasa' ? 'madrasa' : 'masjid',
    fundId: sanitizeId(st.fundId || 'masjid_general'),
    monthlySalary: Math.max(1, Math.min(1000000, Number(st.monthlySalary || 1000))),
    joiningDate: jDate,
    status: st.status === 'inactive' ? 'inactive' : 'active',
    totalPayable: Math.max(0, Number(st.totalPayable || 0)),
    totalPaid: Math.max(0, Number(st.totalPaid || 0)),
    totalPending: Math.max(0, Number(st.totalPending || 0)),
    isDemo: Boolean(st.isDemo),
    updatedAt: serverTimestamp(),
  });
  return true;
}

export async function writeDirectCommitteePositionToFirestore(
  committee: CommitteeProfile | null,
  pos: Partial<CommitteeMemberRecord> & { id: string },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    throw new Error('Firebase Cloud session is not connected.');
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(pos.id);

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    const legacyPos: Record<string, unknown> = {
      id,
      roleKey: ['sadar', 'secretary', 'treasurer', 'vice_president', 'member'].includes(String(pos.roleKey))
        ? pos.roleKey
        : 'member',
      designationEn: clip(pos.designationEn || 'Committee Member', 120),
      designationHi: clip(pos.designationHi || pos.designationEn || '', 120),
      designationUr: clip(pos.designationUr || pos.designationEn || '', 120),
      fullName: clip(pos.fullName || 'Committee Member', 120),
      appointmentDate: clip(pos.appointmentDate || new Date().toISOString().slice(0, 10), 32),
      termStart: clip(pos.termStart || new Date().toISOString().slice(0, 10), 32),
      termEnd: clip(pos.termEnd || '', 32),
      isActive: pos.isActive !== false,
      updatedByName: clip(pos.updatedByName || fbUser.displayName || 'Administrator', 120),
      isDemo: Boolean(pos.isDemo),
      updatedAt: serverTimestamp(),
    };
    if (pos.phone) legacyPos.phone = clip(pos.phone, 24);
    if (pos.photoUrl && pos.photoUrl.length <= 500 && !pos.photoUrl.startsWith('data:')) {
      legacyPos.photoUrl = clip(pos.photoUrl, 500);
    }
    await setDoc(doc(db, 'committee_members', id), legacyPos);
    return true;
  }

  if (!isValidCommitteeIdFormat(cid)) throw new Error('Invalid Committee ID.');
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  const tenureStart =
    clip(pos.termStart || pos.appointmentDate, 10).length === 10
      ? clip(pos.termStart || pos.appointmentDate, 10)
      : new Date().toISOString().slice(0, 10);
  const validRoleKey = ['sadar', 'secretary', 'treasurer', 'vice_president', 'member'].includes(String(pos.roleKey))
    ? String(pos.roleKey)
    : 'member';
  const posDoc: Record<string, unknown> = {
    id,
    committeeId: cid,
    ownerUid: resolveTenantOwnerUid(committee, fbUser),
    roleKey: validRoleKey,
    roleTitle: clip(pos.designationEn || pos.roleKey || 'Committee Member', 100),
    fullName: clip(pos.fullName || 'Committee Member', 120),
    phoneMasked: maskPhone(pos.phone || ''),
    tenureStart,
    isCurrent: pos.isActive !== false,
    updatedAt: serverTimestamp(),
  };
  if (pos.phone) posDoc.phone = clip(pos.phone, 24);
  if (pos.photoUrl && pos.photoUrl.length <= 500 && !pos.photoUrl.startsWith('data:')) {
    posDoc.photoUrl = clip(pos.photoUrl, 500);
  }
  if (pos.termEnd) posDoc.tenureEnd = clip(pos.termEnd, 16);
  await setDoc(doc(db, 'committees', cid, 'committee_members', id), posDoc);
  return true;
}

export async function writeDirectMonthlyClosingToFirestore(
  committee: CommitteeProfile | null,
  cl: Partial<MonthlyClosingRecord> & { monthKey: string },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    throw new Error('Firebase Cloud session is not connected.');
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const mk = String(cl.monthKey || '').trim();
  if (!/^[0-9]{4}-[0-9]{2}$/.test(mk)) throw new Error('Invalid closing monthKey.');

  const clDoc: Record<string, unknown> = {
    monthKey: mk,
    isLocked: Boolean(cl.isLocked),
    totalIncome: Math.max(0, Number(cl.totalIncome || 0)),
    totalExpense: Math.max(0, Number(cl.totalExpense || 0)),
    outstandingContributions: Math.max(0, Number(cl.outstandingContributions || 0)),
    pendingSalaries: Math.max(0, Number(cl.pendingSalaries || 0)),
    closingBalance: Number(cl.closingBalance || 0),
    updatedAt: serverTimestamp(),
  };
  if (cl.closedByName) clDoc.closedByName = clip(cl.closedByName, 120);
  if (cl.reopenReason && cl.reopenReason.trim().length >= 5) {
    clDoc.reopenReason = clip(cl.reopenReason, 400);
  }

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    await setDoc(doc(db, 'monthly_closings', mk), clDoc);
    return true;
  }

  if (!isValidCommitteeIdFormat(cid)) throw new Error('Invalid Committee ID.');
  await ensureCommitteeDocInitializedIfOwner(committee, fbUser);
  clDoc.committeeId = cid;
  clDoc.ownerUid = resolveTenantOwnerUid(committee, fbUser);
  await setDoc(doc(db, 'committees', cid, 'monthly_closings', mk), clDoc);
  return true;
}

export async function writeDirectMarriageFundEntryToFirestore(
  committee: CommitteeProfile | null,
  entry: {
    id: string;
    receiptNo: string;
    entryType: 'collection' | 'payout';
    date: string;
    monthKey?: string;
    amount: number;
    paymentMethod: 'Cash' | 'UPI' | 'Bank';
    memberId?: string | null;
    partyName: string;
    guardianName?: string;
    partyMobile?: string;
    marriageDate?: string;
    referenceNo?: string;
    notes?: string;
    status: 'approved' | 'pending_approval' | 'rejected';
    createdBy?: string;
    createdByName?: string;
    approvedBy?: string | null;
    approvedByName?: string | null;
    approvedAt?: string | null;
    rejectionReason?: string;
  },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) {
    throw new Error('Firebase Cloud session is not connected.');
  }
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(entry.id);
  const cleanDate =
    clip(entry.date, 10).length === 10 ? clip(entry.date, 10) : new Date().toISOString().slice(0, 10);
  const receiptNo = clip(entry.receiptNo || id, 48).padEnd(3, '0');
  const partyName = clip(entry.partyName || 'Committee Member', 160).padEnd(2, ' ');

  if (isLegacy) {
    await ensureLegacyAdminOrThrow(fbUser);
    const ref = doc(db, 'marriage_fund', id);
    const snap = await getDoc(ref).catch(() => null);
    if (!snap || !snap.exists()) {
      const payload: Record<string, unknown> = {
        id,
        committeeId: 'CMT-SGN-0001',
        receiptNo,
        entryType: entry.entryType === 'payout' ? 'payout' : 'collection',
        date: cleanDate,
        amount: Math.max(1, Math.min(100000000, Number(entry.amount || 1))),
        paymentMethod: ['Cash', 'UPI', 'Bank'].includes(entry.paymentMethod) ? entry.paymentMethod : 'Cash',
        partyName,
        status: ['approved', 'pending_approval', 'rejected'].includes(entry.status) ? entry.status : 'approved',
        createdByName: clip(entry.createdByName || fbUser.displayName || 'Administrator', 120),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (entry.guardianName) payload.guardianName = clip(entry.guardianName, 160);
      if (entry.marriageDate) payload.marriageDate = clip(entry.marriageDate, 16);
      if (entry.notes) payload.notes = clip(entry.notes, 500);
      if (entry.approvedByName) payload.approvedByName = clip(entry.approvedByName, 120);
      await setDoc(ref, payload);
    } else {
      const upd: Record<string, unknown> = {
        status: ['approved', 'pending_approval', 'rejected'].includes(entry.status) ? entry.status : 'approved',
        updatedAt: serverTimestamp(),
      };
      if (entry.approvedByName) upd.approvedByName = clip(entry.approvedByName, 120);
      await updateDoc(ref, upd);
    }
    return true;
  }

  if (!isValidCommitteeIdFormat(cid)) throw new Error('Invalid Committee ID.');
  if (committee) {
    await registerCommitteeInFirestore(committee, fbUser);
  }
  const ref = doc(db, 'committees', cid, 'marriage_fund', id);
  const snap = await getDoc(ref).catch(() => null);
  if (!snap || !snap.exists()) {
    const payload: Record<string, unknown> = {
      id,
      committeeId: cid,
      ownerUid: committee?.ownerUid || fbUser.uid,
      receiptNo,
      entryType: entry.entryType === 'payout' ? 'payout' : 'collection',
      date: cleanDate,
      amount: Math.max(1, Math.min(100000000, Number(entry.amount || 1))),
      paymentMethod: ['Cash', 'UPI', 'Bank'].includes(entry.paymentMethod) ? entry.paymentMethod : 'Cash',
      partyName,
      status: ['approved', 'pending_approval', 'rejected'].includes(entry.status) ? entry.status : 'approved',
      createdByName: clip(entry.createdByName || fbUser.displayName || 'Committee Admin', 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (entry.guardianName) payload.guardianName = clip(entry.guardianName, 160);
    if (entry.marriageDate) payload.marriageDate = clip(entry.marriageDate, 16);
    if (entry.notes) payload.notes = clip(entry.notes, 500);
    if (entry.approvedByName) payload.approvedByName = clip(entry.approvedByName, 120);
    await setDoc(ref, payload);
  } else {
    const upd: Record<string, unknown> = {
      status: ['approved', 'pending_approval', 'rejected'].includes(entry.status) ? entry.status : 'approved',
      updatedAt: serverTimestamp(),
    };
    if (entry.approvedByName) upd.approvedByName = clip(entry.approvedByName, 120);
    await updateDoc(ref, upd);
  }
  return true;
}

/**
 * Identifies whether a mutating API request modifies persistent committee data
 * (versus transient auth/session/upload/calling/sync utility routes).
 */
export function isCloudDataMutationPath(method: string, path: string): boolean {
  const m = String(method || '').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) return false;
  if (path === '/api/auth/change-login-id') {
    return true;
  }
  if (
    path.startsWith('/api/auth/') ||
    path.startsWith('/api/sync/') ||
    path.startsWith('/api/members/sync-from-firestore') ||
    path.startsWith('/api/uploads/') ||
    path.startsWith('/api/calling/') ||
    path.startsWith('/api/public/') ||
    path.startsWith('/api/backup/') ||
    path.startsWith('/api/committees/register-owner') ||
    path.startsWith('/api/committees/current/link-firebase') ||
    path.includes('/dismiss') ||
    path.includes('/restore-notice') ||
    path.startsWith('/api/notifications/') ||
    path.startsWith('/api/reminders/')
  ) {
    return false;
  }
  return (
    path.startsWith('/api/funds') ||
    path.startsWith('/api/members') ||
    path.startsWith('/api/approval-requests') ||
    path.startsWith('/api/admin/members/') ||
    path.startsWith('/api/admin/roles/') ||
    path.startsWith('/api/owner/accounts') ||
    path.startsWith('/api/transactions') ||
    path.startsWith('/api/salaries') ||
    path.startsWith('/api/banks') ||
    path.startsWith('/api/committee') ||
    path.startsWith('/api/closings') ||
    path.startsWith('/api/meetings') ||
    path.startsWith('/api/marriage-fund') ||
    path.startsWith('/api/submissions') ||
    path.startsWith('/api/settings') ||
    path.startsWith('/api/committees/current') ||
    path.startsWith('/api/profiles/') ||
    path.startsWith('/api/member-signups/')
  );
}

function generateShortClientId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

/**
 * Firestore-First Pre-Flight Direct Save:
 * Immediately writes Members, Admins, Contributions, and Donations/Expenses directly
 * to Firebase Cloud Firestore (`setDoc` / `updateDoc`) BEFORE the backend API call.
 * Returns a canonical `clientRecordId` (so Express/SQLite uses the exact same ID with
 * zero duplicates) and a `syntheticResponse` so data is permanently preserved in Firestore
 * even if the backend server is waking up or returns a 5xx/network error.
 */
function shiftMonthKeyLocal(monthKey: string, deltaMonths: number): string {
  const [yStr, mStr] = String(monthKey || '').split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m)) {
    return new Date().toISOString().slice(0, 7);
  }
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function buildMemberFallbackPayload(member?: MemberSummary | null): Record<string, any> | undefined {
  if (!member) return undefined;
  return {
    id: member.id,
    memberCode: member.memberCode,
    fullName: member.fullName,
    phone: member.phone || '',
    village: member.village || '',
    monthlyAmount: Number(member.monthlyAmount || 500),
    contributionFrequency: member.contributionFrequency || 'monthly',
    contributionPeriodMonths: Number(member.contributionPeriodMonths || 1),
    joiningDate: member.joiningDate || new Date().toISOString().slice(0, 10),
    status: member.status === 'inactive' ? 'inactive' : 'active',
    monthHistory: Array.isArray(member.monthHistory)
      ? member.monthHistory.slice(-36).map((mh) => ({
          monthKey: mh.monthKey,
          expected: Number(mh.expected || member.monthlyAmount || 500),
          paid: Number(mh.paid || 0),
          remaining: Number(mh.remaining || 0),
          status: mh.status,
        }))
      : [],
  };
}

export async function preCommitMutationToFirestore(
  committee: CommitteeProfile | null,
  evt: { method: string; path: string; body?: Record<string, any> },
  fbUser: FirebaseUser,
  actor?: { id: string; fullName: string; role?: string },
  localContext?: { members?: MemberSummary[]; funds?: FundSummary[] }
): Promise<{
  savedDirectly: boolean;
  clientRecordId?: string;
  enrichedBody?: Record<string, any>;
  syntheticResponse?: Record<string, unknown>;
} | null> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) return null;
  const method = String(evt.method || '').toUpperCase();
  const path = String(evt.path || '').split('?')[0];
  const body = evt.body || {};
  const localMembers = Array.isArray(localContext?.members) ? localContext!.members : [];
  const localFunds = Array.isArray(localContext?.funds) ? localContext!.funds : [];

  // Ensure fresh Firebase ID token before direct write
  await fbUser.getIdToken(false).catch(() => {});

  const todayISO = new Date().toISOString().slice(0, 10);
  const currentMonthKey = todayISO.slice(0, 7);

  // 0. Add / Edit / Delete Virtual Fund -> Direct Firestore setDoc / deleteDoc
  if (path === '/api/funds' && method === 'POST') {
    const cleanNameEn = String(body.nameEn || '').trim().slice(0, 120);
    if (!cleanNameEn) return null;
    const rawCode = String(body.code || cleanNameEn)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '')
      .slice(0, 24);
    const cleanCode = rawCode.length >= 2 ? rawCode : `FUND_${Date.now().toString(36).slice(-4).toUpperCase()}`;
    const clientRecordId =
      typeof body.clientRecordId === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(body.clientRecordId)
        ? body.clientRecordId
        : generateShortClientId(`fund_${cleanCode.toLowerCase().slice(0, 12)}`);
    const validScope = (['masjid', 'madrasa', 'restricted', 'general'].includes(String(body.scope))
      ? String(body.scope)
      : 'general') as FundSummary['scope'];
    const cleanDesc = String(body.description || body.restrictedRule || '').trim().slice(0, 400);
    const cleanRule = String(body.restrictedRule || cleanDesc).trim().slice(0, 300);
    const openingBal =
      body.openingBalance !== undefined && body.openingBalance !== '' && Number.isFinite(Number(body.openingBalance))
        ? Number(body.openingBalance)
        : 0;
    const newFundObj: FundSummary = {
      id: clientRecordId,
      code: cleanCode,
      nameEn: cleanNameEn,
      nameHi: String(body.nameHi || cleanNameEn).trim().slice(0, 120),
      nameUr: String(body.nameUr || cleanNameEn).trim().slice(0, 120),
      description: cleanDesc,
      scope: validScope,
      isRestricted: Boolean(body.isRestricted),
      isActive: true,
      restrictedRule: cleanRule,
      openingBalance: openingBal,
      totalIncome: 0,
      totalExpense: 0,
      transfersIn: 0,
      transfersOut: 0,
      currentBalance: openingBal,
      pendingCount: 0,
      transactionCount: 0,
    };
    const ok = await writeDirectFundToFirestore(committee, newFundObj, fbUser);
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId,
      syntheticResponse: {
        ok: true,
        id: clientRecordId,
        code: cleanCode,
        fund: newFundObj,
      },
    };
  }

  if (/^\/api\/funds\/[^/]+$/.test(path) && method === 'PUT') {
    const fundId = path.split('/').pop() || '';
    if (!fundId) return null;
    const existingFund = localFunds.find((f) => f.id === fundId) || null;
    const nextNameEn = body.nameEn !== undefined ? String(body.nameEn).trim().slice(0, 120) : existingFund?.nameEn || 'Fund';
    if (!nextNameEn) return null;
    const nextCode =
      body.code !== undefined && String(body.code).trim()
        ? String(body.code).trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 24) || existingFund?.code || fundId
        : existingFund?.code || fundId;
    const nextDesc =
      body.description !== undefined
        ? String(body.description).trim().slice(0, 400)
        : existingFund?.description || existingFund?.restrictedRule || '';
    const nextRestricted = body.isRestricted !== undefined ? Boolean(body.isRestricted) : Boolean(existingFund?.isRestricted);
    const nextRule =
      body.restrictedRule !== undefined
        ? String(body.restrictedRule).trim().slice(0, 300)
        : body.description !== undefined && !nextRestricted
        ? nextDesc.slice(0, 300)
        : existingFund?.restrictedRule || nextDesc.slice(0, 300);
    const nextScope = (['masjid', 'madrasa', 'restricted', 'general'].includes(String(body.scope))
      ? String(body.scope)
      : existingFund?.scope || 'general') as FundSummary['scope'];
    const nextOpening =
      body.openingBalance !== undefined && body.openingBalance !== '' && Number.isFinite(Number(body.openingBalance))
        ? Number(body.openingBalance)
        : Number(existingFund?.openingBalance || 0);
    const totalIncome = Math.max(0, Number(existingFund?.totalIncome || 0));
    const totalExpense = Math.max(0, Number(existingFund?.totalExpense || 0));
    const transfersIn = Math.max(0, Number(existingFund?.transfersIn || 0));
    const transfersOut = Math.max(0, Number(existingFund?.transfersOut || 0));
    const mergedFund: FundSummary = {
      id: fundId,
      code: nextCode,
      nameEn: nextNameEn,
      nameHi: body.nameHi !== undefined ? String(body.nameHi).trim().slice(0, 120) : existingFund?.nameHi || nextNameEn,
      nameUr: body.nameUr !== undefined ? String(body.nameUr).trim().slice(0, 120) : existingFund?.nameUr || nextNameEn,
      description: nextDesc,
      scope: nextScope,
      isRestricted: nextRestricted,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : existingFund?.isActive !== false,
      restrictedRule: nextRule,
      openingBalance: nextOpening,
      totalIncome,
      totalExpense,
      transfersIn,
      transfersOut,
      currentBalance: nextOpening + totalIncome + transfersIn - totalExpense - transfersOut,
      pendingCount: Number(existingFund?.pendingCount || 0),
      transactionCount: Number(existingFund?.transactionCount || 0),
    };
    const ok = await writeDirectFundToFirestore(committee, mergedFund, fbUser);
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId: fundId,
      enrichedBody: existingFund ? { fundFallback: existingFund } : undefined,
      syntheticResponse: {
        ok: true,
        fund: mergedFund,
      },
    };
  }

  if (/^\/api\/funds\/[^/]+$/.test(path) && method === 'DELETE') {
    const fundId = path.split('/').pop() || '';
    if (!fundId) return null;
    const existingFund = localFunds.find((f) => f.id === fundId) || null;
    // Never pre-delete a fund in Firestore if it has linked transactions — let backend enforce protection
    if (existingFund && Number(existingFund.transactionCount || 0) > 0) {
      return null;
    }
    const ok = await deleteDirectFundInFirestore(committee, fundId, fbUser);
    if (!ok) return null;
    // Also ensure all remaining funds exist in Firestore so Render restarts never resurrect the deleted fund
    const remainingFunds = localFunds.filter((f) => f.id !== fundId);
    if (remainingFunds.length > 0) {
      await Promise.all(
        remainingFunds.map((rf) => writeDirectFundToFirestore(committee, rf, fbUser).catch(() => false))
      );
    }
    return {
      savedDirectly: true,
      clientRecordId: fundId,
      syntheticResponse: {
        ok: true,
        id: fundId,
        deletedFundId: fundId,
        mode: 'deleted',
      },
    };
  }

  // 1. Add / Edit / Access / Delete Member -> Direct Firestore setDoc / updateDoc / deleteDoc
  if (path === '/api/members' && method === 'POST') {
    const fullName = String(body.fullName || '').trim();
    const phone = String(body.phone || '').trim();
    const village = String(body.village || '').trim();
    if (fullName.length < 2 || !phone || !village) return null;
    const clientRecordId =
      typeof body.clientRecordId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(body.clientRecordId)
        ? body.clientRecordId
        : generateShortClientId('mem');
    const memberCode =
      String(body.memberCode || '')
        .trim()
        .toUpperCase() || `M-${clientRecordId.slice(-4).toUpperCase()}`;
    const monthlyAmt = Math.max(1, Number(body.monthlyAmount || 500));
    const ok = await writeDirectMemberToFirestore(
      committee,
      {
        id: clientRecordId,
        memberCode,
        fullName,
        phone,
        village,
        monthlyAmount: monthlyAmt,
        contributionFrequency: body.contributionFrequency,
        contributionPeriodMonths: body.contributionPeriodMonths,
        joiningDate: body.joiningDate || todayISO,
        status: 'active',
      },
      fbUser
    );
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId,
      syntheticResponse: {
        id: clientRecordId,
        memberCode,
        initialPassword: String(body.password || 'Member@123'),
        member: {
          id: clientRecordId,
          memberCode,
          fullName,
          phone,
          village,
          monthlyAmount: monthlyAmt,
          contributionFrequency: body.contributionFrequency || 'monthly',
          contributionPeriodMonths: Number(body.contributionPeriodMonths || 1),
          joiningDate: body.joiningDate || todayISO,
          status: 'active',
          totalPaid: 0,
          outstandingAmount: monthlyAmt,
          pendingMonths: [currentMonthKey],
          monthHistory: [],
        },
      },
    };
  }

  if (/^\/api\/members\/[^/]+$/.test(path) && method === 'PUT') {
    const memberId = path.split('/').pop() || '';
    if (!memberId) return null;
    const existingMember = localMembers.find((m) => m.id === memberId) || null;
    const memberFallback = buildMemberFallbackPayload(existingMember);
    const mergedMember: Partial<MemberSummary> & { id: string } = {
      ...(existingMember || {}),
      id: memberId,
      memberCode: existingMember?.memberCode || String(body.memberCode || `M-${memberId.slice(-4).toUpperCase()}`),
      fullName: body.fullName ? String(body.fullName).trim() : existingMember?.fullName || 'Member',
      phone: body.phone !== undefined ? String(body.phone || '').trim() : existingMember?.phone || '',
      village: body.village !== undefined ? String(body.village || '').trim() : existingMember?.village || '',
      monthlyAmount:
        body.monthlyAmount !== undefined
          ? Math.max(1, Number(body.monthlyAmount))
          : Number(existingMember?.monthlyAmount || 500),
      contributionFrequency: body.contributionFrequency || existingMember?.contributionFrequency || 'monthly',
      contributionPeriodMonths: ([1, 3, 6, 12].includes(
        Number(body.contributionPeriodMonths || existingMember?.contributionPeriodMonths || 1)
      )
        ? Number(body.contributionPeriodMonths || existingMember?.contributionPeriodMonths || 1)
        : 1) as 1 | 3 | 6 | 12,
      joiningDate: body.joiningDate || existingMember?.joiningDate || todayISO,
      status: body.status ? (body.status === 'inactive' ? 'inactive' : 'active') : existingMember?.status || 'active',
    };
    const ok = await writeDirectMemberToFirestore(committee, mergedMember, fbUser);
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId: memberId,
      enrichedBody: memberFallback ? { memberFallback } : undefined,
      syntheticResponse: { id: memberId, member: mergedMember },
    };
  }

  if (/^\/api\/admin\/members\/[^/]+\/access$/.test(path) && method === 'POST') {
    const memberId = path.split('/')[4] || '';
    if (!memberId) return null;
    const existingMember = localMembers.find((m) => m.id === memberId) || null;
    const memberFallback = buildMemberFallbackPayload(existingMember);
    const nextActive = body.isActive !== undefined ? Boolean(body.isActive) : existingMember?.status !== 'inactive';
    const nextStatus = nextActive ? 'active' : 'inactive';
    const mergedMember: Partial<MemberSummary> & { id: string } = {
      ...(existingMember || {}),
      id: memberId,
      memberCode: existingMember?.memberCode || `M-${memberId.slice(-4).toUpperCase()}`,
      fullName: existingMember?.fullName || 'Member',
      phone: existingMember?.phone || '',
      village: existingMember?.village || '',
      monthlyAmount: Number(existingMember?.monthlyAmount || 500),
      joiningDate: existingMember?.joiningDate || todayISO,
      status: nextStatus,
    };
    const ok = await writeDirectMemberToFirestore(committee, mergedMember, fbUser);
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId: memberId,
      enrichedBody: memberFallback ? { memberFallback } : undefined,
      syntheticResponse: { id: memberId, isActive: nextActive, member: mergedMember },
    };
  }

  if (/^\/api\/members\/[^/]+$/.test(path) && method === 'DELETE') {
    const memberId = path.split('/').pop() || '';
    if (!memberId) return null;
    const ok = await deleteDirectMemberInFirestore(committee, memberId, fbUser);
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId: memberId,
      syntheticResponse: { id: memberId, mode: 'deleted', deletedMemberId: memberId },
    };
  }

  // 2. Add / Edit / Status Admin -> Direct Firestore setDoc / updateDoc
  if (path === '/api/owner/accounts' && method === 'POST') {
    if (body.skipDirectAdminFirestoreWrite) return null;
    const roleStr = String(body.role || '');
    if (!['admin_main', 'admin_secondary', 'committee_admin'].includes(roleStr)) return null;
    const username = String(body.username || '').trim();
    const fullName = String(body.fullName || '').trim();
    if (username.length < 3 || fullName.length < 2) return null;
    const clientRecordId =
      typeof body.clientRecordId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(body.clientRecordId)
        ? body.clientRecordId
        : generateShortClientId('usr');
    const ok = await writeDirectCommitteeAdminToFirestore(
      committee,
      {
        id: clientRecordId,
        username,
        fullName,
        email: body.firebaseEmail || (username.includes('@') ? username : undefined),
        firebaseEmail: body.firebaseEmail || undefined,
        phone: body.phone || undefined,
        role: roleStr,
        accountStatus: body.accountStatus || 'active',
        isActive: body.accountStatus !== 'suspended' && body.accountStatus !== 'inactive',
      },
      fbUser
    );
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId,
      syntheticResponse: {
        account: { id: clientRecordId, username, fullName, role: roleStr, accountStatus: body.accountStatus || 'active' },
      },
    };
  }

  if (/^\/api\/owner\/accounts\/[^/]+$/.test(path) && method === 'PUT') {
    const roleStr = String(body.role || 'committee_admin');
    if (!['admin_main', 'admin_secondary', 'committee_admin'].includes(roleStr)) return null;
    const acctId = path.split('/').pop() || '';
    if (!acctId) return null;
    const ok = await writeDirectCommitteeAdminToFirestore(
      committee,
      {
        id: acctId,
        username: String(body.username || acctId).trim(),
        fullName: String(body.fullName || 'Committee Admin').trim(),
        email: body.firebaseEmail || undefined,
        firebaseEmail: body.firebaseEmail || undefined,
        phone: body.phone || undefined,
        role: roleStr,
        accountStatus: body.accountStatus || 'active',
        isActive: body.accountStatus !== 'suspended' && body.accountStatus !== 'inactive',
      },
      fbUser
    );
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId: acctId,
      syntheticResponse: {
        id: acctId,
        account: {
          id: acctId,
          username: String(body.username || acctId).trim(),
          fullName: String(body.fullName || 'Committee Admin').trim(),
          role: roleStr,
          accountStatus: body.accountStatus || 'active',
        },
      },
    };
  }

  if (/^\/api\/owner\/accounts\/[^/]+\/status$/.test(path) && method === 'PATCH') {
    const acctId = path.split('/')[4] || '';
    const accountStatus = String(body.accountStatus || 'active');
    if (!acctId || !['active', 'inactive', 'suspended'].includes(accountStatus)) return null;
    const ok = await writeDirectCommitteeAdminToFirestore(
      committee,
      {
        id: acctId,
        username: String(body.username || acctId).trim(),
        fullName: String(body.fullName || 'Committee Admin').trim(),
        role: String(body.role || 'committee_admin'),
        accountStatus,
        isActive: accountStatus === 'active',
      },
      fbUser
    );
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId: acctId,
      syntheticResponse: { id: acctId, accountStatus },
    };
  }

  // 3. Record Member Contribution (Monthly 1M, Quarterly 3M, Half-Yearly 6M, Yearly 12M, or Partial)
  //    -> Direct Firestore write to members/{id} + contributions/{id}_{month} + transactions/{txnId}
  //    AND injects memberFallback so backend SQLite auto-upserts if Render cache reset!
  if (/^\/api\/members\/[^/]+\/contributions$/.test(path) && method === 'POST') {
    const memberId = path.split('/')[3] || '';
    if (!memberId) return null;
    const existingMember = localMembers.find((m) => m.id === memberId) || null;
    const memberFallback = buildMemberFallbackPayload(existingMember);
    const defaultMonthly = Math.max(1, Number(body.amountPerMonth || existingMember?.monthlyAmount || 500));

    // Reconstruct exact month allocations matching server.ts logic
    let allocations: Array<{ monthKey: string; amount: number }> = [];
    if (Array.isArray(body.monthPayments) && body.monthPayments.length > 0) {
      allocations = body.monthPayments
        .map((mp: any) => ({ monthKey: String(mp?.monthKey || ''), amount: Number(mp?.amount || 0) }))
        .filter((mp) => /^\d{4}-\d{2}$/.test(mp.monthKey) && Number.isFinite(mp.amount) && mp.amount > 0);
    } else if (
      (body.contributionPeriodMonths !== undefined || body.contributionFrequency !== undefined) &&
      (!Array.isArray(body.months) || body.months.length === 0)
    ) {
      const freqMap: Record<string, number> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
      const periodMonths =
        [1, 3, 6, 12].includes(Number(body.contributionPeriodMonths))
          ? Number(body.contributionPeriodMonths)
          : freqMap[String(body.contributionFrequency || '').toLowerCase()] || 1;
      const baseStart =
        typeof body.startMonthKey === 'string' && /^\d{4}-\d{2}$/.test(body.startMonthKey)
          ? body.startMonthKey
          : currentMonthKey;
      const generated: string[] = [];
      for (let i = 0; i < periodMonths; i += 1) {
        generated.push(shiftMonthKeyLocal(baseStart, i));
      }
      const perMonth =
        body.customTotalAmount !== undefined && Number(body.customTotalAmount) > 0
          ? Math.round((Number(body.customTotalAmount) / generated.length) * 100) / 100
          : defaultMonthly;
      allocations = generated.map((mk) => ({ monthKey: mk, amount: perMonth }));
    } else if (Array.isArray(body.months) && body.months.length > 0) {
      const validMonths = body.months.map((m: any) => String(m)).filter((mk: string) => /^\d{4}-\d{2}$/.test(mk));
      if (body.customTotalAmount !== undefined && Number(body.customTotalAmount) > 0 && validMonths.length === 1) {
        allocations = [{ monthKey: validMonths[0], amount: Number(body.customTotalAmount) }];
      } else {
        allocations = validMonths.map((mk: string) => ({ monthKey: mk, amount: defaultMonthly }));
      }
    } else if (Number(body.amount || body.customTotalAmount || 0) > 0) {
      const mk =
        typeof body.monthKey === 'string' && /^\d{4}-\d{2}$/.test(body.monthKey) ? body.monthKey : currentMonthKey;
      allocations = [{ monthKey: mk, amount: Number(body.amount || body.customTotalAmount) }];
    }

    const totalAmount = Math.round(allocations.reduce((s, a) => s + a.amount, 0) * 100) / 100;
    if (allocations.length === 0 || !Number.isFinite(totalAmount) || totalAmount <= 0) {
      return memberFallback ? { savedDirectly: false, enrichedBody: { memberFallback } } : null;
    }

    const clientRecordId =
      typeof body.clientRecordId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(body.clientRecordId)
        ? body.clientRecordId
        : generateShortClientId('txn');
    const txnDate = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : todayISO;
    const txnNumber = `TXN-${txnDate.replace(/-/g, '')}-${clientRecordId.slice(-4).toUpperCase()}`;
    const paymentMethod: 'Cash' | 'UPI' | 'Bank' =
      body.paymentMethod === 'UPI' || body.paymentMethod === 'Bank' ? body.paymentMethod : 'Cash';
    const memberDisplayName = existingMember
      ? `${existingMember.fullName} (${existingMember.memberCode})`
      : String(body.memberName || body.partyName || memberId).slice(0, 160);
    const firstMonth = allocations[0].monthKey;
    const lastMonth = allocations[allocations.length - 1].monthKey;
    const categoryLabel =
      allocations.length >= 12
        ? 'Yearly Contribution'
        : allocations.length >= 6
        ? 'Half-Yearly Contribution'
        : allocations.length >= 3
        ? 'Quarterly Contribution'
        : 'Monthly Contribution';
    const description = body.notes
      ? `${String(body.notes)} · ${firstMonth}${allocations.length > 1 ? ` to ${lastMonth}` : ''}`
      : allocations.length > 1
      ? `Contribution (${allocations.length} months): ${firstMonth} to ${lastMonth}`
      : `Contribution for ${firstMonth} (₹${totalAmount})`;

    // Merge allocations into member's monthHistory for immediate Firestore + UI consistency
    const historyMap = new Map<string, MemberSummary['monthHistory'][number]>();
    for (const mh of existingMember?.monthHistory || []) {
      historyMap.set(mh.monthKey, { ...mh });
    }
    for (const alloc of allocations) {
      const prev = historyMap.get(alloc.monthKey);
      const expected = Math.max(1, Number(prev?.expected || defaultMonthly));
      const paid = Math.round((Number(prev?.paid || 0) + alloc.amount) * 100) / 100;
      const remaining = Math.max(0, Math.round((expected - paid) * 100) / 100);
      const st: 'paid' | 'partial' | 'unpaid' = paid >= expected ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
      historyMap.set(alloc.monthKey, {
        monthKey: alloc.monthKey,
        expected,
        paid,
        remaining,
        status: st,
        dueStatus: st,
        paidDate: txnDate,
        txnNumber,
      });
    }
    const updatedHistory = Array.from(historyMap.values()).sort((a, b) => a.monthKey.localeCompare(b.monthKey));
    const nextTotalPaid = updatedHistory.reduce((s, h) => s + Number(h.paid || 0), 0);
    const nextOutstanding = updatedHistory
      .filter((h) => h.monthKey <= currentMonthKey)
      .reduce((s, h) => s + Math.max(0, Number(h.remaining || 0)), 0);
    const nextPendingMonths = updatedHistory
      .filter((h) => h.monthKey <= currentMonthKey && Number(h.remaining || 0) > 0)
      .map((h) => h.monthKey);

    const updatedMember: Partial<MemberSummary> & { id: string } = {
      ...(existingMember || {}),
      id: memberId,
      memberCode: existingMember?.memberCode || `M-${memberId.slice(-4).toUpperCase()}`,
      fullName: existingMember?.fullName || String(body.memberName || 'Member'),
      phone: existingMember?.phone || '',
      village: existingMember?.village || '',
      monthlyAmount: Number(existingMember?.monthlyAmount || defaultMonthly),
      contributionFrequency: existingMember?.contributionFrequency || 'monthly',
      contributionPeriodMonths: ([1, 3, 6, 12].includes(Number(existingMember?.contributionPeriodMonths || 1))
        ? Number(existingMember?.contributionPeriodMonths || 1)
        : 1) as 1 | 3 | 6 | 12,
      joiningDate: existingMember?.joiningDate || todayISO,
      status: existingMember?.status || 'active',
      totalPaid: nextTotalPaid,
      outstandingAmount: nextOutstanding,
      pendingMonths: nextPendingMonths,
      monthHistory: updatedHistory,
    };

    const createdTxn: Partial<TransactionRecord> & { id: string } = {
      id: clientRecordId,
      txnNumber,
      date: txnDate,
      monthKey: txnDate.slice(0, 7),
      type: 'income',
      category: categoryLabel,
      fundId: String(body.fundId || 'masjid_general'),
      paymentMethod,
      amount: totalAmount,
      partyName: memberDisplayName,
      memberId,
      description,
      status: 'approved',
      createdBy: actor?.id || fbUser.uid,
      createdByName: actor?.fullName || fbUser.displayName || fbUser.email || 'Admin',
      isDemo: false,
    };

    const ok = await writeDirectContributionBatchToFirestore(committee, updatedMember, createdTxn, fbUser);
    if (!ok) return memberFallback ? { savedDirectly: false, enrichedBody: { memberFallback } } : null;
    return {
      savedDirectly: true,
      clientRecordId,
      enrichedBody: memberFallback ? { memberFallback } : undefined,
      syntheticResponse: {
        id: clientRecordId,
        txnId: clientRecordId,
        txnNumber,
        totalAmount,
        status: 'approved',
        member: updatedMember,
        transaction: createdTxn,
      },
    };
  }

  // 4. Add / Edit Donation or Expense -> Direct Firestore setDoc / updateDoc
  if (path === '/api/transactions' && method === 'POST') {
    const amount = Number(body.amount || 0);
    const type = String(body.type || '');
    const partyName = String(body.partyName || '').trim();
    const category = String(body.category || '').trim();
    const fundId = String(body.fundId || '').trim();
    if (!['income', 'expense', 'transfer'].includes(type) || !Number.isFinite(amount) || amount <= 0 || !partyName || !category || !fundId) {
      return null;
    }
    const clientRecordId =
      typeof body.clientRecordId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(body.clientRecordId)
        ? body.clientRecordId
        : generateShortClientId('txn');
    const txnDate = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : todayISO;
    const txnNumber = `TXN-${txnDate.replace(/-/g, '')}-${clientRecordId.slice(-4).toUpperCase()}`;
    const ok = await writeDirectTransactionToFirestore(
      committee,
      {
        id: clientRecordId,
        txnNumber,
        date: txnDate,
        monthKey: txnDate.slice(0, 7),
        type: type as 'income' | 'expense' | 'transfer',
        category,
        fundId,
        targetFundId: body.targetFundId || null,
        bankAccountId: body.bankAccountId || null,
        paymentMethod: body.paymentMethod === 'UPI' || body.paymentMethod === 'Bank' ? body.paymentMethod : 'Cash',
        amount,
        partyName,
        description: String(body.description || ''),
        status: 'approved',
        createdBy: actor?.id || fbUser.uid,
        createdByName: actor?.fullName || fbUser.displayName || fbUser.email || 'Admin',
        isDemo: false,
      },
      fbUser
    );
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId,
      syntheticResponse: { id: clientRecordId, txnNumber, status: 'approved' },
    };
  }

  if (/^\/api\/transactions\/[^/]+$/.test(path) && method === 'PUT') {
    if (actor?.role && actor.role !== 'owner') return null;
    const txnId = path.split('/').pop() || '';
    if (!txnId) return null;
    const ok = await writeDirectTransactionToFirestore(
      committee,
      {
        id: txnId,
        ...(body.amount !== undefined && Number(body.amount) > 0 ? { amount: Number(body.amount) } : {}),
        ...(typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? { date: body.date, monthKey: body.date.slice(0, 7) }
          : {}),
        ...(body.fundId ? { fundId: String(body.fundId) } : {}),
        ...(body.paymentMethod ? { paymentMethod: body.paymentMethod } : {}),
        ...(body.category ? { category: String(body.category) } : {}),
        ...(body.partyName ? { partyName: String(body.partyName) } : {}),
        ...(body.description !== undefined ? { description: String(body.description || '') } : {}),
        ...(body.status ? { status: body.status } : {}),
      },
      fbUser
    );
    if (!ok) return null;
    return {
      savedDirectly: true,
      clientRecordId: txnId,
      syntheticResponse: { id: txnId },
    };
  }

  return null;
}

/**
 * Awaited Cloud-First Commit Engine:
 * Maps EVERY persistent committee mutation API call to its exact direct Firebase
 * Firestore write(s) and throws honestly if Firestore rejects or fails the write.
 */
export async function commitApiMutationToFirestore(
  committee: CommitteeProfile | null,
  evt: { method: string; path: string; body: unknown; response: any },
  fbUser: FirebaseUser
): Promise<{ committed: boolean; entity: string }> {
  // Ensure fresh Firebase ID token before writing; if a stale/expired token or transient auth error occurs,
  // automatically force-refresh the ID token and retry once before surfacing an honest error.
  await fbUser.getIdToken(false).catch(() => {});
  try {
    return await executeCommitApiMutationToFirestore(committee, evt, fbUser);
  } catch (firstErr: any) {
    try {
      await fbUser.getIdToken(true);
      await new Promise((r) => setTimeout(r, 250));
      return await executeCommitApiMutationToFirestore(committee, evt, fbUser);
    } catch {
      throw firstErr;
    }
  }
}

async function executeCommitApiMutationToFirestore(
  committee: CommitteeProfile | null,
  evt: { method: string; path: string; body: unknown; response: any },
  fbUser: FirebaseUser
): Promise<{ committed: boolean; entity: string }> {
  const { method, path, body, response } = evt;
  const reqBody = (body && typeof body === 'object' ? body : {}) as Record<string, any>;
  const resObj = (response && typeof response === 'object' ? response : {}) as Record<string, any>;

  // 0A. Easy Login ID Self-Change (preserves account UID & financial history)
  if (method === 'POST' && path === '/api/auth/change-login-id') {
    const newLoginId = String(resObj.username || reqBody.newLoginId || '').trim();
    if (newLoginId) {
      await writeDirectLoginIdChangeToFirestore(
        committee,
        {
          memberId: resObj.memberId ? String(resObj.memberId) : null,
          newLoginId,
          isOwner: resObj.user?.role === 'owner',
        },
        fbUser
      ).catch(() => {});
    }
    return { committed: true, entity: 'login_id' };
  }

  // 0B. Owner Approval Request Workflow (Admin create pending; Owner approve/reject + apply)
  if (path.startsWith('/api/approval-requests')) {
    if (resObj.request?.id) {
      await writeDirectApprovalRequestToFirestore(committee, resObj.request, fbUser);
    }
    if (path.endsWith('/decision') && resObj.request?.status === 'approved') {
      if (resObj.updatedMember?.id) {
        await writeDirectMemberToFirestore(committee, resObj.updatedMember, fbUser).catch(() => {});
      } else if (resObj.request?.requestType === 'member_delete' && resObj.request?.targetMemberId) {
        await deleteDirectMemberInFirestore(committee, String(resObj.request.targetMemberId), fbUser).catch(() => {});
      }
      if (resObj.createdTransaction?.id) {
        await writeDirectTransactionToFirestore(committee, resObj.createdTransaction, fbUser).catch(() => {});
      }
    }
    return { committed: true, entity: 'approval_requests' };
  }

  // 1. Funds
  if (path.startsWith('/api/funds')) {
    if (method === 'DELETE') {
      const id = path.split('/').pop() || '';
      if (id) {
        const ok = await deleteDirectFundInFirestore(committee, id, fbUser);
        if (!ok) throw new Error('Cloud Firestore failed to delete the Fund record.');
        // Keep remaining funds synced in Firestore so deleted funds stay deleted across restarts
        if (Array.isArray(resObj.funds) && resObj.funds.length > 0) {
          await Promise.all(
            resObj.funds.map((rf: any) =>
              rf?.id ? writeDirectFundToFirestore(committee, rf, fbUser).catch(() => false) : Promise.resolve(false)
            )
          );
        }
        return { committed: true, entity: 'funds' };
      }
    }
    const fundObj =
      resObj.fund ||
      (Array.isArray(resObj.funds) && resObj.id
        ? resObj.funds.find((f: any) => f.id === resObj.id)
        : Array.isArray(resObj.funds)
        ? resObj.funds.find((f: any) => path.endsWith(`/${f.id}`))
        : null);
    if (fundObj?.id) {
      const ok = await writeDirectFundToFirestore(committee, fundObj, fbUser);
      if (!ok) throw new Error('Cloud Firestore failed to persist the Fund update.');
      return { committed: true, entity: 'funds' };
    }
  }

  // 2. Member Contributions (atomic member + contribution months + transaction)
  if (method === 'POST' && /^\/api\/members\/[^/]+\/contributions/.test(path)) {
    if (resObj.member?.id) {
      await writeDirectContributionBatchToFirestore(committee, resObj.member, resObj.transaction || null, fbUser);
      return { committed: true, entity: 'contributions' };
    }
    if (resObj.transaction?.id) {
      const ok = await writeDirectTransactionToFirestore(committee, resObj.transaction, fbUser);
      if (!ok) throw new Error('Cloud Firestore failed to persist the contribution transaction.');
      return { committed: true, entity: 'contributions' };
    }
  }

  // 3. Members CRUD & Access
  if (path.startsWith('/api/members') || path.startsWith('/api/admin/members/')) {
    if (method === 'DELETE') {
      const id = path.split('/').pop() || '';
      if (id) {
        if (resObj.mode === 'deleted') {
          const ok = await deleteDirectMemberInFirestore(committee, id, fbUser);
          if (!ok) throw new Error('Cloud Firestore failed to delete member record.');
        } else {
          const ok = await writeDirectMemberToFirestore(committee, { id, status: 'inactive' }, fbUser);
          if (!ok) throw new Error('Cloud Firestore failed to update deactivated member status.');
        }
        return { committed: true, entity: 'members' };
      }
    } else if (resObj.member?.id) {
      const ok = await writeDirectMemberToFirestore(committee, resObj.member, fbUser);
      if (!ok) throw new Error('Cloud Firestore failed to persist member record.');
      return { committed: true, entity: 'members' };
    } else if (resObj.id) {
      const ok = await writeDirectMemberToFirestore(
        committee,
        {
          id: String(resObj.id),
          memberCode: resObj.memberCode || reqBody.memberCode,
          fullName: reqBody.fullName,
          phone: reqBody.phone,
          village: reqBody.village,
          monthlyAmount: Number(reqBody.monthlyAmount || 500),
          contributionFrequency: reqBody.contributionFrequency,
          contributionPeriodMonths: reqBody.contributionPeriodMonths,
          joiningDate: reqBody.joiningDate,
          status: reqBody.status === 'inactive' ? 'inactive' : 'active',
        },
        fbUser
      );
      if (!ok) throw new Error('Cloud Firestore failed to persist member record.');
      return { committed: true, entity: 'members' };
    }
  }

  // 4. Member Signup Approval
  if (method === 'POST' && /^\/api\/member-signups\/[^/]+\/approve/.test(path) && resObj.memberId) {
    const ok = await writeDirectMemberToFirestore(
      committee,
      {
        id: String(resObj.memberId),
        memberCode: String(resObj.memberCode || resObj.assignedMemberCode || resObj.memberId),
        fullName: String(resObj.fullName || 'Member'),
        monthlyAmount: Number(reqBody.monthlyAmount || 500),
        status: 'active',
      },
      fbUser
    );
    if (!ok) throw new Error('Cloud Firestore failed to persist approved member.');
    return { committed: true, entity: 'members' };
  }

  // 5. Transactions (create, Owner edit, Owner delete, approve, reverse, correct)
  if (path.startsWith('/api/transactions')) {
    if (method === 'DELETE') {
      const txnId = path.split('/').pop() || String(resObj.deletedId || '');
      if (txnId) {
        const ok = await deleteDirectTransactionInFirestore(committee, txnId, fbUser);
        if (!ok) throw new Error('Cloud Firestore failed to delete transaction record.');
        if (Array.isArray(resObj.funds) && resObj.funds.length > 0) {
          await Promise.all(
            resObj.funds.map((rf: any) =>
              rf?.id ? writeDirectFundToFirestore(committee, rf, fbUser).catch(() => false) : Promise.resolve(false)
            )
          );
        }
        if (resObj.audit) {
          await writeDirectFundAuditLogToFirestore(
            committee,
            { ...resObj.audit, entityId: txnId },
            fbUser
          ).catch(() => false);
        }
        return { committed: true, entity: 'transactions' };
      }
    }
    const txnsToWrite = [resObj.transaction, resObj.reversalTransaction, resObj.correctedTransaction].filter(
      (t) => t && t.id
    );
    if (txnsToWrite.length > 0) {
      for (const t of txnsToWrite) {
        const ok = await writeDirectTransactionToFirestore(committee, t, fbUser);
        if (!ok) throw new Error('Cloud Firestore failed to persist transaction record.');
      }
      if (Array.isArray(resObj.funds) && resObj.funds.length > 0) {
        await Promise.all(
          resObj.funds.map((rf: any) =>
            rf?.id ? writeDirectFundToFirestore(committee, rf, fbUser).catch(() => false) : Promise.resolve(false)
          )
        );
      }
      if (resObj.audit) {
        await writeDirectFundAuditLogToFirestore(
          committee,
          { ...resObj.audit, entityId: String(txnsToWrite[0].id) },
          fbUser
        ).catch(() => false);
      }
      return { committed: true, entity: 'transactions' };
    }
    if (resObj.id) {
      const ok = await writeDirectTransactionToFirestore(
        committee,
        {
          id: String(resObj.id),
          txnNumber: resObj.txnNumber,
          date: reqBody.date,
          type: reqBody.type,
          category: reqBody.category,
          fundId: reqBody.fundId,
          targetFundId: reqBody.targetFundId,
          paymentMethod: reqBody.paymentMethod,
          amount: Number(reqBody.amount || 0),
          partyName: reqBody.partyName,
          description: reqBody.description,
          status: resObj.status || 'approved',
        },
        fbUser
      );
      if (!ok) throw new Error('Cloud Firestore failed to persist transaction record.');
      return { committed: true, entity: 'transactions' };
    }
  }

  // 6. Staff & Salaries
  if (path.startsWith('/api/salaries')) {
    if (resObj.staffMember?.id) {
      await writeDirectStaffToFirestore(committee, resObj.staffMember, fbUser);
    }
    if (resObj.transaction?.id) {
      const ok = await writeDirectTransactionToFirestore(committee, resObj.transaction, fbUser);
      if (!ok) throw new Error('Cloud Firestore failed to persist salary payment transaction.');
    }
    return { committed: true, entity: 'salaries' };
  }

  // 7. Bank Accounts & UPI QR
  if (path.startsWith('/api/banks') && resObj.bankAccount?.id) {
    await writeDirectBankAccountToFirestore(committee, resObj.bankAccount, fbUser);
    return { committed: true, entity: 'bank_accounts' };
  }

  // 8. Committee Positions & Sadar/Secretary Leadership
  if (path === '/api/committee/leadership' && method === 'PUT') {
    if (Array.isArray(resObj.positions)) {
      for (const pos of resObj.positions) {
        if (pos?.id) {
          await writeDirectCommitteePositionToFirestore(committee, pos, fbUser);
        }
      }
    }
    if (resObj.settings) {
      await writeDirectSettingsToFirestore(committee, resObj.settings, fbUser);
    }
    return { committed: true, entity: 'committee_leadership' };
  }
  if (path === '/api/committee' && method === 'POST') {
    if (resObj.previousPosition?.id) {
      await writeDirectCommitteePositionToFirestore(committee, resObj.previousPosition, fbUser);
    }
    if (resObj.position?.id) {
      await writeDirectCommitteePositionToFirestore(committee, resObj.position, fbUser);
    }
    return { committed: true, entity: 'committee_members' };
  }

  // 9. Monthly Closings
  if (path.startsWith('/api/closings') && resObj.closing?.monthKey) {
    await writeDirectMonthlyClosingToFirestore(committee, resObj.closing, fbUser);
    return { committed: true, entity: 'monthly_closings' };
  }

  // 10. Committee Meetings
  if (path.startsWith('/api/meetings')) {
    if (method === 'DELETE') {
      const id = path.split('/').pop() || '';
      if (id) {
        const ok = await deleteDirectMeetingInFirestore(committee, id, fbUser);
        if (!ok) throw new Error('Cloud Firestore failed to delete meeting record.');
      }
      return { committed: true, entity: 'meetings' };
    }
    if (resObj.meeting?.id) {
      const ok = await writeDirectMeetingToFirestore(committee, resObj.meeting, fbUser);
      if (!ok) throw new Error('Cloud Firestore failed to persist committee meeting.');
      return { committed: true, entity: 'meetings' };
    }
  }

  // 11. Marriage Fund (collection, payout, approve, reject)
  if (path.startsWith('/api/marriage-fund') && resObj.entry?.id) {
    await writeDirectMarriageFundEntryToFirestore(committee, resObj.entry, fbUser);
    return { committed: true, entity: 'marriage_fund' };
  }

  // 12. Payment Submissions & Verification
  if (path.startsWith('/api/submissions')) {
    if (resObj.submission?.id) {
      const { isLegacy } = resolveCommitteeScope(committee);
      if (isLegacy && fbUser.emailVerified) {
        await syncPaymentSubmissionToFirestore(resObj.submission);
      }
    }
    if (resObj.member?.id) {
      await writeDirectContributionBatchToFirestore(committee, resObj.member, resObj.transaction || null, fbUser);
    } else if (resObj.transaction?.id) {
      const ok = await writeDirectTransactionToFirestore(committee, resObj.transaction, fbUser);
      if (!ok) throw new Error('Cloud Firestore failed to persist verified payment transaction.');
    }
    return { committed: true, entity: 'submissions' };
  }

  // 13. Settings, Committee Profile & Member Profile Photos
  if (path === '/api/settings' && resObj.settings) {
    const ok = await writeDirectSettingsToFirestore(committee, resObj.settings, fbUser);
    if (!ok) throw new Error('Cloud Firestore failed to persist settings.');
    return { committed: true, entity: 'settings' };
  }
  if (path === '/api/committees/current' && method === 'PUT' && resObj.committee) {
    const updatedCommittee = resObj.committee as CommitteeProfile;
    if (updatedCommittee.isLegacy || getCommitteeStorageId(updatedCommittee) === 'CMT-SGN-0001') {
      await writeDirectSettingsToFirestore(
        updatedCommittee,
        {
          committeeName: updatedCommittee.committeeName,
          committeeAddress: updatedCommittee.address,
          appLogoUrl: updatedCommittee.logoUrl,
          appLogoStoragePath: updatedCommittee.logoStoragePath,
          dualApprovalEnabled: true,
          dualApprovalLimit: 5000,
          reminderDayOfMonth: 5,
          reminderFrequency: 'monthly',
          defaultMonthlyContribution: 500,
          hideMemberPhonesForMembers: false,
          isDemoDataActive: false,
          lastBackupAt: null,
        },
        fbUser
      );
    } else {
      await registerCommitteeInFirestore(updatedCommittee, fbUser);
    }
    return { committed: true, entity: 'committee_profile' };
  }
  if (path.startsWith('/api/profiles/') && method === 'PATCH' && resObj.profile) {
    const prof = resObj.profile as Record<string, any>;
    if (reqBody.profilePhotoUrl !== undefined || prof.profilePhotoUrl !== undefined) {
      await writeDirectMemberPhotoToFirestore(
        committee,
        {
          memberId: prof.memberId || null,
          userId: prof.userId || null,
          memberCode: prof.memberCode || prof.username,
          fullName: prof.fullName,
          profilePhotoUrl: String(prof.profilePhotoUrl || ''),
          profilePhotoStoragePath: String(prof.profilePhotoStoragePath || ''),
        },
        fbUser
      );
    }
    return { committed: true, entity: 'user_profiles' };
  }

  // 14. Owner Control Panel Accounts & Admin Role Promotions/Revocations
  if (path.startsWith('/api/owner/accounts')) {
    if (method === 'DELETE') {
      const targetId = path.split('/').pop() || '';
      if (targetId) {
        await deleteDirectCommitteeAdminInFirestore(committee, targetId, fbUser).catch(() => {});
      }
      return { committed: true, entity: 'committee_admins' };
    }
    const acct = resObj.account || resObj.user;
    if (acct && acct.id) {
      const roleStr = String(acct.role || '');
      const prevRoleStr = String(resObj.previousRole || '');
      if (roleStr === 'admin_main' || roleStr === 'admin_secondary' || roleStr === 'committee_admin') {
        if (reqBody.skipDirectAdminFirestoreWrite) {
          return { committed: true, entity: 'committee_admins' };
        }
        await writeDirectCommitteeAdminToFirestore(committee, acct, fbUser);
        return { committed: true, entity: 'committee_admins' };
      }
      // If Owner explicitly demoted an Admin back to Member, remove their Firestore Admin doc
      if (
        roleStr === 'member' &&
        (prevRoleStr === 'admin_main' || prevRoleStr === 'admin_secondary' || prevRoleStr === 'committee_admin')
      ) {
        await deleteDirectCommitteeAdminInFirestore(committee, String(acct.id), fbUser).catch(() => {});
        return { committed: true, entity: 'committee_admins' };
      }
      if (resObj.member?.id) {
        await writeDirectMemberToFirestore(committee, resObj.member, fbUser);
        return { committed: true, entity: 'members' };
      }
    }
  }
  if (path.startsWith('/api/admin/roles/')) {
    const acct =
      resObj.account ||
      resObj.user ||
      (resObj.userId
        ? {
            id: String(resObj.userId),
            memberId: resObj.memberId ? String(resObj.memberId) : null,
            username: String(resObj.username || resObj.userId),
            fullName: String(resObj.fullName || 'Committee Admin'),
            role: String(resObj.role || 'committee_admin'),
            accountStatus: 'active',
            isActive: true,
          }
        : null);
    if (acct && acct.id) {
      const roleStr = String(acct.role || '');
      if (roleStr === 'admin_main' || roleStr === 'admin_secondary' || roleStr === 'committee_admin') {
        await writeDirectCommitteeAdminToFirestore(committee, acct, fbUser);
        return { committed: true, entity: 'committee_admins' };
      } else {
        await deleteDirectCommitteeAdminInFirestore(committee, String(acct.id), fbUser).catch(() => {});
        return { committed: true, entity: 'committee_admins' };
      }
    }
  }

  return { committed: false, entity: 'other' };
}

/**
 * Resolves a committee's profile and the signed-in Admin/Member's Firestore access record
 * directly from Cloud Firestore so Render cold-start/sleep NEVER causes false login errors.
 */
export async function lookupCommitteeAccessFromFirestore(
  committeeId: string,
  fbUser: FirebaseUser
): Promise<{
  committeeBootstrap?: Record<string, unknown>;
  userBootstrap?: { role: string; fullName: string; email: string; username?: string; phone?: string };
} | null> {
  const cleanCid = String(committeeId || '').trim().toUpperCase();
  if (!cleanCid || !fbUser) return null;

  let storageCid = cleanCid;
  try {
    const regSnap = await getDoc(doc(db, 'committee_id_registry', cleanCid));
    if (regSnap.exists()) {
      const regData = regSnap.data();
      if (regData?.storageCommitteeId) {
        storageCid = String(regData.storageCommitteeId).trim().toUpperCase();
      }
    }
  } catch {
    // Non-fatal: fall back to cleanCid
  }

  let committeeBootstrap: Record<string, unknown> | undefined;
  let userBootstrap: { role: string; fullName: string; email: string; username?: string; phone?: string } | undefined;

  if (storageCid === 'CMT-SGN-0001') {
    const [adminSnap, userSnap, settingsSnap] = await Promise.all([
      getDoc(doc(db, 'admins', fbUser.uid)).catch(() => null),
      getDoc(doc(db, 'users', fbUser.uid)).catch(() => null),
      getDoc(doc(db, 'app_settings', 'default')).catch(() => null),
    ]);
    if (settingsSnap && settingsSnap.exists()) {
      const s = settingsSnap.data();
      committeeBootstrap = {
        committeeId: cleanCid,
        activeCommitteeId: cleanCid,
        storageCommitteeId: 'CMT-SGN-0001',
        committeeName: s.committeeName || 'Amanat Committee',
        address: s.committeeAddress || '',
        isLegacy: true,
      };
    }
    if (adminSnap && adminSnap.exists()) {
      const a = adminSnap.data();
      userBootstrap = {
        role: String(a.role || 'admin_main'),
        fullName: String(a.fullName || fbUser.displayName || 'Committee Admin'),
        email: String(a.email || fbUser.email || ''),
        phone: String(a.phone || ''),
      };
    } else if (userSnap && userSnap.exists()) {
      const u = userSnap.data();
      userBootstrap = {
        role: String(u.role || 'member'),
        fullName: String(u.displayName || fbUser.displayName || 'Committee Member'),
        email: String(u.email || fbUser.email || ''),
        username: String(u.memberCode || u.email || ''),
        phone: String(u.phone || ''),
      };
    }
    return committeeBootstrap || userBootstrap ? { committeeBootstrap, userBootstrap } : null;
  }

  const emailDocId = fbUser.email ? buildDeterministicAdminDocId(fbUser.email) : '';
  const [cmtSnap, adminByUidSnap, adminByEmailSnap, profileSnap] = await Promise.all([
    getDoc(doc(db, 'committees', storageCid)).catch(() => null),
    getDoc(doc(db, 'committees', storageCid, 'admins', fbUser.uid)).catch(() => null),
    emailDocId ? getDoc(doc(db, 'committees', storageCid, 'admins', emailDocId)).catch(() => null) : Promise.resolve(null),
    getDoc(doc(db, 'committees', storageCid, 'user_profiles', fbUser.uid)).catch(() => null),
  ]);

  if (cmtSnap && cmtSnap.exists()) {
    committeeBootstrap = {
      ...cmtSnap.data(),
      committeeId: cleanCid,
      activeCommitteeId: cleanCid,
      storageCommitteeId: storageCid,
    };
  }

  const activeAdminSnap =
    adminByUidSnap && adminByUidSnap.exists()
      ? adminByUidSnap
      : adminByEmailSnap && adminByEmailSnap.exists()
      ? adminByEmailSnap
      : null;

  if (activeAdminSnap) {
    const a = activeAdminSnap.data();
    if (a.status !== 'suspended') {
      userBootstrap = {
        role: String(a.role || 'committee_admin'),
        fullName: String(a.fullName || fbUser.displayName || 'Committee Admin'),
        email: String(a.email || fbUser.email || ''),
        username: String(a.username || a.email || fbUser.email || ''),
        phone: String(a.phoneMasked || ''),
      };
    }
  } else if (profileSnap && profileSnap.exists()) {
    const p = profileSnap.data();
    if (p.accountStatus !== 'suspended' && p.accountStatus !== 'inactive') {
      userBootstrap = {
        role: String(p.role || 'member'),
        fullName: String(p.fullName || fbUser.displayName || 'Committee Member'),
        email: String(fbUser.email || ''),
        username: String(p.memberCode || fbUser.email || ''),
        phone: String(p.phone || ''),
      };
    }
  }

  return committeeBootstrap || userBootstrap ? { committeeBootstrap, userBootstrap } : null;
}

/**
 * Direct client-side Firestore recovery lookup for "Forgot Committee ID?"
 * Searches authenticated user's owned committees, /admins/{uid}, and /users/{uid}.
 */
export async function recoverCommitteesFromFirestore(fbUser: FirebaseUser): Promise<
  Array<{
    committeeId: string;
    storageCommitteeId?: string;
    committeeName: string;
    village: string;
    role: string;
    loginId: string;
    fullName: string;
    email?: string;
    source: 'firestore';
  }>
> {
  if (!fbUser) return [];
  const results: Array<{
    committeeId: string;
    storageCommitteeId?: string;
    committeeName: string;
    village: string;
    role: string;
    loginId: string;
    fullName: string;
    email?: string;
    source: 'firestore';
  }> = [];
  const seen = new Set<string>();
  const add = (item: (typeof results)[number]) => {
    const key = `${item.committeeId.toUpperCase()}::${item.loginId.toLowerCase()}::${item.role}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(item);
  };

  try {
    const owned = await fetchOwnedCommitteesFromFirestore(fbUser);
    for (const c of owned) {
      add({
        committeeId: String(c.committeeId || '').toUpperCase(),
        storageCommitteeId: String(c.storageCommitteeId || c.committeeId || '').toUpperCase(),
        committeeName: c.committeeName || 'Committee Workspace',
        village: c.village || '',
        role: 'owner',
        loginId: c.ownerUniqueId || fbUser.email || '',
        fullName: c.ownerName || fbUser.displayName || 'Committee Owner',
        email: fbUser.email || undefined,
        source: 'firestore',
      });
    }
  } catch {
    // Continue to check /admins and /users
  }

  try {
    const [adminSnap, userSnap, legacySettingsSnap] = await Promise.all([
      getDoc(doc(db, 'admins', fbUser.uid)).catch(() => null),
      getDoc(doc(db, 'users', fbUser.uid)).catch(() => null),
      getDoc(doc(db, 'app_settings', 'default')).catch(() => null),
    ]);
    const legacySettings = legacySettingsSnap && legacySettingsSnap.exists() ? legacySettingsSnap.data() : null;
    const activeLegacyCid = String(legacySettings?.activeCommitteeId || 'CMT-SGN-0001').toUpperCase();
    const legacyName = String(legacySettings?.committeeName || 'Amanat Committee');

    if (adminSnap && adminSnap.exists()) {
      const a = adminSnap.data();
      add({
        committeeId: activeLegacyCid,
        storageCommitteeId: 'CMT-SGN-0001',
        committeeName: legacyName,
        village: String(legacySettings?.committeeAddress || ''),
        role: String(a.role || 'admin_main'),
        loginId: String(a.email || fbUser.email || ''),
        fullName: String(a.fullName || fbUser.displayName || 'Admin'),
        email: fbUser.email || undefined,
        source: 'firestore',
      });
    }
    if (userSnap && userSnap.exists()) {
      const u = userSnap.data();
      add({
        committeeId: activeLegacyCid,
        storageCommitteeId: 'CMT-SGN-0001',
        committeeName: legacyName,
        village: String(legacySettings?.committeeAddress || ''),
        role: String(u.role || 'member'),
        loginId: String(u.memberCode || u.email || fbUser.email || ''),
        fullName: String(u.displayName || fbUser.displayName || 'Member'),
        email: fbUser.email || undefined,
        source: 'firestore',
      });
    }
  } catch {
    // Ignore permission errors on legacy docs for tenant-only users
  }

  return results;
}

/**
 * Direct client-side Firestore reader for a single Member's profile, contribution ledger,
 * and linked receipt transactions (`committees/{committeeId}/members/{memberId}`,
 * `contributions`, and `transactions`). Never fails with "User profile not found"
 * when the member exists in Firestore without a separate backend login row.
 */
export async function fetchMemberProfileFromFirestore(
  committee: CommitteeProfile | null,
  rawMemberId: string,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<{
  member: Partial<MemberSummary> & { id: string; email?: string };
  monthHistory: MemberSummary['monthHistory'];
  transactions: Array<Partial<TransactionRecord> & { id: string }>;
} | null> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) return null;
  const cleanRaw = String(rawMemberId || '').trim();
  const memberId = sanitizeId(cleanRaw.startsWith('usr_') ? cleanRaw.slice(4) : cleanRaw);
  if (!memberId) return null;

  await fbUser.getIdToken(false).catch(() => {});
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  if (!isLegacy && !isValidCommitteeIdFormat(cid)) return null;

  const memberRef = isLegacy
    ? doc(db, 'members', memberId)
    : doc(db, 'committees', cid, 'members', memberId);
  const contribCol = isLegacy
    ? collection(db, 'contributions')
    : collection(db, 'committees', cid, 'contributions');
  const txnCol = isLegacy
    ? collection(db, 'transactions')
    : collection(db, 'committees', cid, 'transactions');

  const [memberSnap, contribSnap, txnSnap] = await Promise.all([
    getDoc(memberRef).catch(() => null),
    getDocs(query(contribCol, where('memberId', '==', memberId))).catch(() => null),
    getDocs(query(txnCol, where('memberId', '==', memberId))).catch(() => null),
  ]);

  if (!memberSnap || !memberSnap.exists()) {
    return null;
  }

  const mData = memberSnap.data() as Record<string, any>;
  const monthlyAmount = Math.max(1, Number(mData.monthlyAmount || 500));
  const rawPeriod = Number(mData.contributionPeriodMonths || 1);
  const contributionPeriodMonths = ([1, 3, 6, 12].includes(rawPeriod) ? rawPeriod : 1) as 1 | 3 | 6 | 12;
  const contributionFrequency = (['monthly', 'quarterly', 'half_yearly', 'yearly'].includes(
    String(mData.contributionFrequency || '')
  )
    ? String(mData.contributionFrequency)
    : contributionPeriodMonths === 12
    ? 'yearly'
    : contributionPeriodMonths === 6
    ? 'half_yearly'
    : contributionPeriodMonths === 3
    ? 'quarterly'
    : 'monthly') as MemberSummary['contributionFrequency'];

  const monthHistory: MemberSummary['monthHistory'] = [];
  if (contribSnap) {
    for (const d of contribSnap.docs) {
      const c = d.data() as Record<string, any>;
      const mk = String(c.monthKey || '');
      if (!/^\d{4}-\d{2}$/.test(mk)) continue;
      const expected = Math.max(1, Number(c.expectedAmount || monthlyAmount));
      const paid = Math.max(0, Number(c.paidAmount || 0));
      const remaining = Math.max(0, Number(c.remainingAmount ?? Math.max(0, expected - paid)));
      const st = (['paid', 'partial', 'unpaid', 'overdue'].includes(String(c.status))
        ? String(c.status)
        : paid >= expected
        ? 'paid'
        : paid > 0
        ? 'partial'
        : 'unpaid') as 'paid' | 'partial' | 'unpaid' | 'overdue';
      monthHistory.push({
        monthKey: mk,
        expected,
        paid,
        remaining,
        status: st === 'overdue' ? 'unpaid' : st,
        dueStatus: st,
        paidDate: c.paidDate ? String(c.paidDate) : undefined,
        txnNumber: c.txnNumber ? String(c.txnNumber) : undefined,
      });
    }
    monthHistory.sort((a, b) => a.monthKey.localeCompare(b.monthKey));
  }

  const transactions: Array<Partial<TransactionRecord> & { id: string }> = [];
  if (txnSnap) {
    for (const d of txnSnap.docs) {
      const t = d.data() as Record<string, any>;
      transactions.push({
        id: String(t.id || d.id),
        txnNumber: String(t.txnNumber || d.id),
        date: String(t.date || new Date().toISOString().slice(0, 10)),
        createdAt: t.createdAt?.toDate ? t.createdAt.toDate().toISOString() : String(t.date || ''),
        monthKey: String(t.monthKey || String(t.date || '').slice(0, 7)),
        type: (t.type === 'expense' || t.type === 'transfer' || t.type === 'reversal' ? t.type : 'income') as TransactionRecord['type'],
        category: String(t.category || 'Monthly Contribution'),
        fundId: String(t.fundId || 'masjid_general'),
        paymentMethod: (t.paymentMethod === 'UPI' || t.paymentMethod === 'Bank' ? t.paymentMethod : 'Cash') as TransactionRecord['paymentMethod'],
        amount: Math.max(0, Number(t.amount || 0)),
        partyName: String(t.partyName || mData.fullName || ''),
        memberId,
        description: String(t.description || ''),
        status: (t.status === 'pending_approval' || t.status === 'rejected' ? t.status : 'approved') as TransactionRecord['status'],
      });
    }
    transactions.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }

  const curMonth = new Date().toISOString().slice(0, 7);
  const totalPaidFromHistory = monthHistory.reduce((s, h) => s + Number(h.paid || 0), 0);
  const totalPaidFromTxns = transactions
    .filter((t) => t.status === 'approved' && t.type === 'income')
    .reduce((s, t) => s + Number(t.amount || 0), 0);
  const totalPaid = Math.max(Number(mData.totalPaid || 0), totalPaidFromHistory, totalPaidFromTxns);
  const pendingMonths = monthHistory
    .filter((h) => h.monthKey <= curMonth && Number(h.remaining || 0) > 0)
    .map((h) => h.monthKey);
  const outstandingFromHistory = monthHistory
    .filter((h) => h.monthKey <= curMonth)
    .reduce((s, h) => s + Math.max(0, Number(h.remaining || 0)), 0);
  const outstandingAmount =
    monthHistory.length > 0 ? outstandingFromHistory : Math.max(0, Number(mData.outstandingAmount || 0));

  return {
    member: {
      id: memberId,
      memberCode: String(mData.memberCode || `M-${memberId.slice(-4).toUpperCase()}`),
      fullName: String(mData.fullName || 'Committee Member'),
      phone: String(mData.phone || ''),
      email: mData.email ? String(mData.email) : undefined,
      village: String(mData.village || committee?.village || ''),
      monthlyAmount,
      contributionFrequency,
      contributionPeriodMonths,
      joiningDate: String(mData.joiningDate || new Date().toISOString().slice(0, 10)),
      status: mData.status === 'inactive' ? 'inactive' : 'active',
      profilePhotoUrl: mData.profilePhotoUrl ? String(mData.profilePhotoUrl) : '',
      profilePhotoStoragePath: mData.profilePhotoStoragePath ? String(mData.profilePhotoStoragePath) : '',
      totalPaid,
      outstandingAmount,
      pendingMonths,
      pendingMonthsCount: pendingMonths.length,
      monthHistory,
    },
    monthHistory,
    transactions,
  };
}

/**
 * Persists an Admin-to-Owner Approval Request (create pending OR Owner approve/reject decision)
 * directly to Firebase Cloud Firestore under /committees/{cid}/approval_requests/{id}
 * (or /approval_requests/{id} for legacy CMT-SGN-0001).
 */
export async function writeDirectApprovalRequestToFirestore(
  committee: CommitteeProfile | null,
  request: Record<string, any>,
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) return false;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const id = sanitizeId(String(request?.id || ''));
  if (!id) return false;
  if (!isLegacy && !isValidCommitteeIdFormat(cid)) return false;

  const ref = isLegacy
    ? doc(db, 'approval_requests', id)
    : doc(db, 'committees', cid, 'approval_requests', id);

  const reqType = ['member_amount_change', 'member_edit', 'member_delete'].includes(String(request.requestType))
    ? String(request.requestType)
    : 'member_edit';
  const status = ['pending', 'approved', 'rejected'].includes(String(request.status))
    ? String(request.status)
    : 'pending';
  const tenantOwnerUid = resolveTenantOwnerUid(committee, fbUser);

  const snap = await getDoc(ref).catch(() => null);
  if (!snap || !snap.exists()) {
    const payload: Record<string, unknown> = {
      id,
      committeeId: isLegacy ? 'CMT-SGN-0001' : cid,
      requestType: reqType,
      targetMemberId: clip(String(request.targetMemberId || ''), 80),
      targetMemberCode: clip(String(request.targetMemberCode || ''), 32),
      targetMemberName: clip(String(request.targetMemberName || 'Member'), 120),
      requestedByUserId: clip(String(request.requestedByUserId || fbUser.uid), 128),
      requestedByUid: fbUser.uid,
      requestedByName: clip(String(request.requestedByName || fbUser.displayName || 'Admin'), 120),
      requestedByRole: clip(String(request.requestedByRole || 'committee_admin'), 40),
      reason: clip(String(request.reason || 'Approval requested'), 500),
      beforeSnapshotJson: clip(
        typeof request.beforeSnapshot === 'string'
          ? request.beforeSnapshot
          : JSON.stringify(request.beforeSnapshot || {}),
        4000
      ),
      proposedChangesJson: clip(
        typeof request.proposedChanges === 'string'
          ? request.proposedChanges
          : JSON.stringify(request.proposedChanges || {}),
        4000
      ),
      status: 'pending',
      reviewNote: '',
      appliedResult: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (!isLegacy) {
      payload.ownerUid = tenantOwnerUid;
    }
    await setDoc(ref, payload);
    if (status !== 'approved' && status !== 'rejected') {
      return true;
    }
  }

  // Decision update (strictly Owner-only in firestore.rules)
  if (status === 'approved' || status === 'rejected') {
    await updateDoc(ref, {
      status,
      reviewedByUserId: clip(String(request.reviewedByUserId || fbUser.uid), 128),
      reviewedByUid: fbUser.uid,
      reviewedByName: clip(String(request.reviewedByName || fbUser.displayName || 'Owner'), 120),
      reviewedAt: clip(String(request.reviewedAt || new Date().toISOString()), 40),
      reviewNote: clip(String(request.reviewNote || ''), 500),
      appliedResult: clip(String(request.appliedResult || ''), 500),
      updatedAt: serverTimestamp(),
    });
  }
  return true;
}

/**
 * Persists a user's self-service Easy Login ID change to Firestore while keeping
 * document IDs, UID, and all financial history 100% immutable.
 */
export async function writeDirectLoginIdChangeToFirestore(
  committee: CommitteeProfile | null,
  params: { memberId?: string | null; newLoginId: string; isOwner?: boolean },
  fbUser: FirebaseUser | null = auth.currentUser
): Promise<boolean> {
  if (!fbUser || !isFirebaseTenantAuthenticated(fbUser)) return false;
  const { cid, isLegacy } = resolveCommitteeScope(committee);
  const cleanId = clip(params.newLoginId, 24);
  if (!cleanId) return false;

  if (params.memberId) {
    const mid = sanitizeId(params.memberId);
    if (mid) {
      const mRef = isLegacy ? doc(db, 'members', mid) : doc(db, 'committees', cid, 'members', mid);
      await updateDoc(mRef, {
        memberCode: cleanId,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
  }

  if (params.isOwner && !isLegacy && isValidCommitteeIdFormat(cid)) {
    const cRef = doc(db, 'committees', cid);
    await updateDoc(cRef, {
      ownerUniqueId: cleanId,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }

  // Update user_profiles/{uid} username (tenant) or users/{uid} memberCode (legacy) if doc exists
  const profileRef = isLegacy
    ? doc(db, 'users', fbUser.uid)
    : doc(db, 'committees', cid, 'user_profiles', fbUser.uid);
  const pSnap = await getDoc(profileRef).catch(() => null);
  if (pSnap && pSnap.exists()) {
    await updateDoc(
      profileRef,
      isLegacy
        ? { memberCode: cleanId, updatedAt: serverTimestamp() }
        : { username: cleanId, updatedAt: serverTimestamp() }
    ).catch(() => {});
  }

  return true;
}








