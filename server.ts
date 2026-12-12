import express from 'express';
import http from 'http';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { FIREBASE_APP_CONFIG } from './src/firebaseConfig';
import {
  db,
  initSchema,
  initializeCleanDefaultDatabase,
  seedInitialDemoData,
  normalizeContributionFrequency,
  COMMITTEE_NAME,
  COMMITTEE_ADDRESS,
  DEFAULT_REMINDER_DAY,
  generateTxnNumber,
  addAuditLog,
  addNotification,
  postDoubleEntryForTransaction,
  syncContributionsDuesForAllMembers,
  getAppSettings,
  getCurrentMonthKey,
  getTodayISO,
  shiftMonthKey,
  computeFunds,
  computeBankAccounts,
  computeCashBalance,
  computeDoubleEntryTrialBalance,
  computeMembers,
  computeStaffSalaries,
  createDatabaseBackup,
  listBackups,
  SINGLE_BANK_ID,
  UPLOADS_DIR,
  generateReceiptNumber,
  DEFAULT_APP_MAIN_NAME,
  PRIMARY_OWNER_EMAIL,
  DEFAULT_ADMIN_PERMISSIONS,
  parseAdminPermissions,
  LEGACY_COMMITTEE_ID,
  getActiveCommitteeId,
  type AdminPermissionsMap,
} from './server/db.ts';
import {
  COMMITTEE_ID_REGEX,
  CUSTOM_COMMITTEE_ID_REGEX,
  COMMITTEE_ID_TAKEN_MESSAGE,
  OWNER_UNIQUE_ID_REGEX,
  initCommitteeRegistry,
  isValidCommitteeId,
  normalizeCommitteeId,
  validateCustomCommitteeIdInput,
  checkCommitteeIdAvailability,
  getCommitteeIdReservation,
  getCommitteeById,
  getCommitteeByStorageId,
  getCommitteeByOwnerUid,
  getCommitteeByOwnerEmail,
  getCommitteeByOwnerUniqueId,
  resolveCommitteeForOwnerLogin,
  listAllCommitteesForRecovery,
  isOwnerUniqueIdAvailable,
  generateSuggestedOwnerId,
  runWithCommitteeDb,
  syncUserLoginDirectory,
  removeUserFromLoginDirectory,
  findLoginCommitteeIds,
  registerNewCommitteeOwner,
  renameCommitteeIdInRegistry,
  updateCommitteeProfileInRegistry,
  createGlobalSession,
  resolveGlobalSession,
  revokeGlobalSession,
  revokeCommitteeUserSessions,
  getRegisteredCommitteesCount,
  listCommitteesForOwner,
  type CommitteeRegistryRecord,
} from './server/committeeRegistry.ts';
import { runMonthlyAutomationJob, startMonthlyScheduler } from './server/scheduler.ts';
import { buildCleanSourceZip } from './server/sourceZip.ts';
import { registerPhase2to4Routes } from './server/phase2to4Routes.ts';
import { registerPhase2ProfileRoutes } from './server/phase2RbacProfiles.ts';
import { registerMeetingsRoutes } from './server/meetingsRoutes.ts';
import { attachCallingSignalingServer } from './server/callingSignaling.ts';

initSchema();
initializeCleanDefaultDatabase();

const app = express();
const SERVER_BOOT_ID = crypto.randomUUID();

// Resilient 10MB JSON & URL-encoded body parsers:
// - Never reject empty/whitespace POST/PUT/PATCH/DELETE bodies (default req.body to {})
// - Safely unwrap accidentally double-encoded JSON object strings from older cached bundles
const jsonBodyParser = express.json({ limit: '10mb', strict: false });
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    req.body = {};
    next();
    return;
  }
  jsonBodyParser(req, res, (err: any) => {
    if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
      const rawBody = typeof err.body === 'string' ? err.body.trim() : '';
      if (!rawBody) {
        req.body = {};
        next();
        return;
      }
      try {
        const parsedOnce = JSON.parse(rawBody);
        if (typeof parsedOnce === 'string') {
          const parsedTwice = JSON.parse(parsedOnce);
          if (parsedTwice && typeof parsedTwice === 'object') {
            req.body = parsedTwice;
            next();
            return;
          }
        }
      } catch {
        // Genuine malformed JSON — pass to global 400 error handler
      }
      next(err);
      return;
    }
    if (req.body === undefined || req.body === null) {
      req.body = {};
    } else if (typeof req.body === 'string') {
      const trimmed = req.body.trim();
      if (!trimmed) {
        req.body = {};
      } else {
        try {
          const unwrapped = JSON.parse(trimmed);
          if (unwrapped && typeof unwrapped === 'object') {
            req.body = unwrapped;
          }
        } catch {
          // Leave string as-is
        }
      }
    }
    next();
  });
});
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use('/api', (_req, res, next) => {
  res.setHeader('X-Server-Boot-Id', SERVER_BOOT_ID);
  next();
});

// ---------- REAL-TIME SSE BROADCAST (STRICTLY SCOPED PER COMMITTEE) ----------
const sseClients = new Map<express.Response, string>();
function broadcastUpdate(eventType: string, explicitCommitteeId?: string): void {
  const targetCommitteeId = explicitCommitteeId || getActiveCommitteeId();
  const payload = `data: ${JSON.stringify({ eventType, committeeId: targetCommitteeId, ts: Date.now() })}\n\n`;
  for (const [res, clientCommitteeId] of sseClients.entries()) {
    if (clientCommitteeId !== targetCommitteeId) continue;
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

// Start real 5th-of-month scheduler (bound to legacy committee context)
startMonthlyScheduler((eventType) => broadcastUpdate(eventType, LEGACY_COMMITTEE_ID));

// ---------- AUTH MIDDLEWARE & RBAC ----------
type UserRoleType = 'owner' | 'admin_main' | 'admin_secondary' | 'committee_admin' | 'member';
type AccountStatusType = 'active' | 'inactive' | 'suspended';

interface SessionUser {
  id: string;
  username: string;
  fullName: string;
  role: UserRoleType;
  memberId: string | null;
  phone: string;
  twoFactorEnabled: boolean;
  isActive: boolean;
  accountStatus: AccountStatusType;
  firebaseEmail: string | null;
  permissions: AdminPermissionsMap;
  credentialsClaimed: boolean;
  hasOwnerPin: boolean;
  profilePhotoUrl?: string;
  profilePhotoStoragePath?: string;
  joiningDate?: string;
  village?: string;
  committeeId: string;
  token: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
      committee?: CommitteeRegistryRecord;
    }
  }
}

function isOwnerRole(role?: string): boolean {
  return role === 'owner';
}

function isAdminRole(role?: string): boolean {
  return (
    role === 'owner' ||
    role === 'admin_main' ||
    role === 'admin_secondary' ||
    role === 'committee_admin'
  );
}

function isPrimaryAdminOrOwner(role?: string): boolean {
  return role === 'owner' || role === 'admin_main';
}

function serializeCommitteePublic(c: CommitteeRegistryRecord) {
  return {
    committeeId: c.committeeId,
    storageCommitteeId: c.storageCommitteeId || c.committeeId,
    committeeName: c.committeeName,
    village: c.village,
    address: c.address,
    logoUrl: c.logoUrl || '/assets/amanat-logo.png',
    logoStoragePath: c.logoStoragePath || '',
    ownerUniqueId: c.ownerUniqueId,
    ownerName: c.ownerName,
    ownerMobile: c.ownerMobile,
    ownerEmail: c.ownerEmail || null,
    ownerUid: c.ownerUid || null,
    isLegacy: c.isLegacy,
    status: c.status,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

function serializeUserRow(row: any, committeeId?: string): Omit<SessionUser, 'token'> {
  const statusRaw = String(row.account_status || (row.is_active ? 'active' : 'inactive'));
  const accountStatus: AccountStatusType =
    statusRaw === 'suspended' ? 'suspended' : statusRaw === 'inactive' || !row.is_active ? 'inactive' : 'active';
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    role: row.role as UserRoleType,
    memberId: row.member_id || null,
    phone: row.phone || '',
    twoFactorEnabled: Boolean(row.two_factor_enabled),
    isActive: Boolean(row.is_active) && accountStatus === 'active',
    accountStatus,
    firebaseEmail: row.firebase_email || null,
    permissions: parseAdminPermissions(row.permissions_json, row.role),
    credentialsClaimed: row.role === 'owner' ? Boolean(row.credentials_claimed) && Boolean(row.password_hash) : true,
    hasOwnerPin: Boolean(row.owner_pin_hash),
    profilePhotoUrl: row.profile_photo_url || '',
    profilePhotoStoragePath: row.profile_photo_storage_path || '',
    joiningDate: row.joining_date || String(row.created_at || '').slice(0, 10),
    village: row.village || '',
    committeeId: committeeId || getActiveCommitteeId(),
  };
}

function ensurePrimaryOwnerRow(displayName?: string): any {
  const envInitialPassword = String(process.env.OWNER_INITIAL_PASSWORD || '').trim();
  const existing = db.prepare(`SELECT * FROM users WHERE role = 'owner' LIMIT 1`).get() as any;
  if (existing) {
    if (!existing.firebase_email) {
      db.prepare(`UPDATE users SET firebase_email = ? WHERE id = ?`).run(PRIMARY_OWNER_EMAIL, existing.id);
    }
    if ((!existing.credentials_claimed || !existing.password_hash) && envInitialPassword.length >= 8) {
      const hash = bcrypt.hashSync(envInitialPassword, 10);
      db.prepare(
        `UPDATE users SET password_hash = ?, credentials_claimed = 1, is_active = 1, account_status = 'active' WHERE id = ?`
      ).run(hash, existing.id);
    }
    return db.prepare(`SELECT * FROM users WHERE id = ?`).get(existing.id);
  }
  const now = new Date().toISOString();
  const safeName = String(displayName || 'App Owner / Super Admin').trim().slice(0, 100) || 'App Owner / Super Admin';
  let ownerUsername = PRIMARY_OWNER_EMAIL;
  const conflict = db.prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`).get(ownerUsername);
  if (conflict) {
    ownerUsername = `OWNER-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  }
  const hasEnvPass = envInitialPassword.length >= 8;
  const initialHash = hasEnvPass ? bcrypt.hashSync(envInitialPassword, 10) : '';
  db.prepare(
    `INSERT INTO users (
       id, username, password_hash, full_name, role, member_id, phone,
       two_factor_enabled, two_factor_secret, is_active, account_status,
       firebase_email, permissions_json, owner_pin_hash, credentials_claimed, created_at
     ) VALUES (?, ?, ?, ?, 'owner', NULL, '', 0, '123456', 1, 'active', ?, ?, '', ?, ?)`
  ).run(
    'usr_owner_primary',
    ownerUsername,
    initialHash,
    safeName,
    PRIMARY_OWNER_EMAIL,
    JSON.stringify(DEFAULT_ADMIN_PERMISSIONS),
    hasEnvPass ? 1 : 0,
    now
  );
  return db.prepare(`SELECT * FROM users WHERE id = 'usr_owner_primary'`).get();
}

ensurePrimaryOwnerRow();
initCommitteeRegistry();

async function verifyFirebaseIdToken(
  idToken: string,
  opts?: { allowPasswordProvider?: boolean; allowAnonymous?: boolean }
): Promise<{
  localId: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  isPasswordProvider: boolean;
  isAnonymous?: boolean;
}> {
  const firebaseApiKey = String(FIREBASE_APP_CONFIG.apiKey || '').trim();
  if (!firebaseApiKey) {
    throw Object.assign(new Error('Firebase API key missing in configuration.'), { status: 500 });
  }

  let lookupRes: Response;
  let lookupJson: any;
  try {
    lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    lookupJson = await lookupRes.json();
  } catch {
    throw Object.assign(new Error('Unable to verify Firebase token with Google Authentication servers.'), { status: 502 });
  }

  if (!lookupRes.ok || !Array.isArray(lookupJson?.users) || lookupJson.users.length === 0) {
    throw Object.assign(new Error('Invalid or expired Firebase authentication token.'), { status: 401 });
  }

  const acct = lookupJson.users[0];
  const email = String(acct?.email || '').trim().toLowerCase();
  const emailVerified = Boolean(acct?.emailVerified);
  const providerList: Array<{ providerId?: string }> = Array.isArray(acct?.providerUserInfo)
    ? acct.providerUserInfo
    : [];
  const isPasswordProvider = providerList.some((p) => p?.providerId === 'password');
  const isAnonymous = !email && providerList.length === 0;

  if (isAnonymous && opts?.allowAnonymous) {
    return {
      localId: String(acct.localId || ''),
      email: '',
      emailVerified: false,
      displayName: String(acct.displayName || 'Committee User').slice(0, 100),
      isPasswordProvider: false,
      isAnonymous: true,
    };
  }

  if (!email) {
    throw Object.assign(new Error('Firebase account email is required.'), { status: 403 });
  }
  if (!emailVerified) {
    const allowedUnverifiedPassword =
      Boolean(opts?.allowPasswordProvider) && isPasswordProvider && email !== PRIMARY_OWNER_EMAIL;
    if (!allowedUnverifiedPassword) {
      throw Object.assign(new Error('A verified Google email address is required.'), { status: 403 });
    }
  }

  return {
    localId: String(acct.localId || ''),
    email,
    emailVerified,
    displayName: String(acct.displayName || email.split('@')[0]).slice(0, 100),
    isPasswordProvider,
    isAnonymous: false,
  };
}

// ---------- SERVER-SIDE FIRESTORE REST HELPERS (RENDER COLD-START RESILIENCE) ----------
function getFirebaseServerConfig(): { apiKey: string; projectId: string; databaseId: string } | null {
  const apiKey = String(FIREBASE_APP_CONFIG.apiKey || '').trim();
  const projectId = String(FIREBASE_APP_CONFIG.projectId || '').trim();
  const databaseId = '(default)';
  if (!apiKey || !projectId) return null;
  return { apiKey, projectId, databaseId };
}

function decodeFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return String(val.stringValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map((item: any) => decodeFirestoreRestValue(item));
  }
  if ('mapValue' in val) {
    return decodeFirestoreRestFields(val.mapValue?.fields);
  }
  return undefined;
}

function decodeFirestoreRestFields(fields: Record<string, any> | undefined): Record<string, any> {
  const out: Record<string, any> = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreRestValue(v);
  }
  return out;
}

type FirestoreRestErrorType = 'ok' | 'not_found' | 'permission_denied' | 'network' | 'other';

interface FirestoreRestDocResult {
  data: Record<string, any> | null;
  status: number;
  errorType: FirestoreRestErrorType;
  errorMessage?: string;
}

async function fetchFirestoreDocRestDetailed(
  docPath: string,
  idToken?: string
): Promise<FirestoreRestDocResult> {
  const cfg = getFirebaseServerConfig();
  if (!cfg) {
    return {
      data: null,
      status: 0,
      errorType: 'other',
      errorMessage: 'Firebase server configuration is missing.',
    };
  }
  const cleanPath = docPath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.databaseId)}/documents/${cleanPath}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    const headers: Record<string, string> = {};
    if (idToken) headers.Authorization = `Bearer ${idToken}`;
    const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
    clearTimeout(timer);

    if (res.status === 404) {
      return { data: null, status: 404, errorType: 'not_found' };
    }
    if (res.status === 401 || res.status === 403) {
      let apiMsg = 'Firestore permission denied.';
      try {
        const errBody = (await res.json()) as any;
        if (errBody?.error?.message) apiMsg = String(errBody.error.message).slice(0, 220);
      } catch {
        // Ignore parse error
      }
      console.error('[Auth/Firestore] Permission denied while reading document', {
        path: docPath,
        status: res.status,
        hasAuthToken: Boolean(idToken),
        message: apiMsg,
      });
      return { data: null, status: res.status, errorType: 'permission_denied', errorMessage: apiMsg };
    }
    if (!res.ok) {
      const errorType: FirestoreRestErrorType = res.status >= 500 || res.status === 429 ? 'network' : 'other';
      console.error('[Auth/Firestore] Firestore REST read failed', {
        path: docPath,
        status: res.status,
        errorType,
      });
      return {
        data: null,
        status: res.status,
        errorType,
        errorMessage: `Firestore request failed with HTTP ${res.status}.`,
      };
    }
    const json = (await res.json()) as any;
    if (!json || typeof json !== 'object' || !json.fields) {
      return { data: null, status: res.status, errorType: 'not_found' };
    }
    return { data: decodeFirestoreRestFields(json.fields), status: res.status, errorType: 'ok' };
  } catch (err: any) {
    const code = String(err?.name || err?.code || 'NETWORK_ERROR');
    console.error('[Auth/Firestore] Network error while reaching Firestore', {
      path: docPath,
      code,
    });
    return {
      data: null,
      status: 0,
      errorType: 'network',
      errorMessage: 'Unable to reach Firebase Firestore over the network.',
    };
  }
}

async function fetchFirestoreDocRest(
  docPath: string,
  idToken?: string
): Promise<Record<string, any> | null> {
  const result = await fetchFirestoreDocRestDetailed(docPath, idToken);
  return result.data;
}

async function fetchCommitteeIdReservationDetailedFromFirestoreRest(
  committeeId: string,
  idToken?: string
): Promise<{
  reservation: {
    committeeId: string;
    storageCommitteeId: string;
    ownerUid: string;
    status: 'active' | 'retired';
  } | null;
  errorType: FirestoreRestErrorType;
  status: number;
  errorMessage?: string;
}> {
  const clean = normalizeCommitteeId(committeeId);
  if (!isValidCommitteeId(clean)) {
    return { reservation: null, errorType: 'other', status: 400 };
  }
  const result = await fetchFirestoreDocRestDetailed(`committee_id_registry/${clean}`, idToken);
  if (!result.data) {
    return {
      reservation: null,
      errorType: result.errorType,
      status: result.status,
      errorMessage: result.errorMessage,
    };
  }
  const doc = result.data;
  const status = doc.status === 'retired' ? 'retired' : 'active';
  const storageCommitteeId = normalizeCommitteeId(String(doc.storageCommitteeId || doc.committeeId || clean));
  return {
    reservation: {
      committeeId: normalizeCommitteeId(String(doc.committeeId || clean)),
      storageCommitteeId: isValidCommitteeId(storageCommitteeId) ? storageCommitteeId : clean,
      ownerUid: String(doc.ownerUid || '').trim(),
      status,
    },
    errorType: 'ok',
    status: result.status,
  };
}

async function fetchCommitteeIdReservationFromFirestoreRest(
  committeeId: string,
  idToken?: string
): Promise<{
  committeeId: string;
  storageCommitteeId: string;
  ownerUid: string;
  status: 'active' | 'retired';
} | null> {
  const detailed = await fetchCommitteeIdReservationDetailedFromFirestoreRest(committeeId, idToken);
  return detailed.reservation;
}

async function fetchOwnedCommitteesFromFirestoreRest(
  idToken: string,
  ownerUid: string
): Promise<Array<Record<string, any>>> {
  const cfg = getFirebaseServerConfig();
  if (!cfg || !idToken || !ownerUid) return [];
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.databaseId)}/documents:runQuery`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'committees' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'ownerUid' },
              op: 'EQUAL',
              value: { stringValue: ownerUid },
            },
          },
          limit: 20,
        },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const rows = (await res.json()) as any[];
    if (!Array.isArray(rows)) return [];
    const results: Array<Record<string, any>> = [];
    for (const row of rows) {
      if (row?.document?.fields) {
        const parsed = decodeFirestoreRestFields(row.document.fields);
        const docId = String(row.document.name || '').split('/').pop() || '';
        results.push({
          ...parsed,
          storageCommitteeId: String(parsed.storageCommitteeId || parsed.committeeId || docId).toUpperCase(),
          activeCommitteeId: String(parsed.activeCommitteeId || parsed.committeeId || docId).toUpperCase(),
          committeeId: String(parsed.activeCommitteeId || parsed.committeeId || docId).toUpperCase(),
        });
      }
    }
    return results;
  } catch {
    return [];
  }
}

function buildDeterministicAdminDocIdServer(email: string): string {
  const slug = String(email || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  return `adm_${slug || 'user'}`;
}

async function verifyFirestoreMemberOrAdminAccessRest(params: {
  storageCommitteeId: string;
  idToken: string;
  uid: string;
  email: string;
}): Promise<{
  role: 'admin_main' | 'admin_secondary' | 'committee_admin' | 'member';
  fullName: string;
  email: string;
  username: string;
  phone: string;
} | null> {
  const { storageCommitteeId, idToken, uid, email } = params;
  if (!storageCommitteeId || !idToken || !uid) return null;
  const cleanEmail = String(email || '').trim().toLowerCase();

  if (storageCommitteeId === LEGACY_COMMITTEE_ID) {
    const [adminDoc, userDoc] = await Promise.all([
      fetchFirestoreDocRest(`admins/${uid}`, idToken),
      fetchFirestoreDocRest(`users/${uid}`, idToken),
    ]);
    if (adminDoc && adminDoc.role) {
      const r = String(adminDoc.role);
      const role =
        r === 'admin_main' || r === 'admin_secondary' || r === 'committee_admin' ? r : 'admin_main';
      return {
        role,
        fullName: String(adminDoc.fullName || cleanEmail || 'Committee Admin').slice(0, 120),
        email: String(adminDoc.email || cleanEmail).toLowerCase(),
        username: String(adminDoc.email || cleanEmail || uid).slice(0, 64),
        phone: String(adminDoc.phone || '').slice(0, 24),
      };
    }
    if (userDoc && userDoc.role && userDoc.role !== 'owner') {
      const r = String(userDoc.role);
      const role =
        r === 'admin_main' || r === 'admin_secondary' || r === 'committee_admin' ? r : 'member';
      return {
        role,
        fullName: String(userDoc.displayName || cleanEmail || 'Committee Member').slice(0, 120),
        email: String(userDoc.email || cleanEmail).toLowerCase(),
        username: String(userDoc.memberCode || userDoc.email || cleanEmail || uid).slice(0, 64),
        phone: String(userDoc.phone || '').slice(0, 24),
      };
    }
    return null;
  }

  const emailDocId = cleanEmail ? buildDeterministicAdminDocIdServer(cleanEmail) : '';
  const [adminByUid, adminByEmail, profileDoc] = await Promise.all([
    fetchFirestoreDocRest(`committees/${storageCommitteeId}/admins/${uid}`, idToken),
    emailDocId ? fetchFirestoreDocRest(`committees/${storageCommitteeId}/admins/${emailDocId}`, idToken) : Promise.resolve(null),
    fetchFirestoreDocRest(`committees/${storageCommitteeId}/user_profiles/${uid}`, idToken),
  ]);

  const activeAdmin = adminByUid || adminByEmail;
  if (activeAdmin && activeAdmin.status !== 'suspended') {
    const r = String(activeAdmin.role || 'committee_admin');
    const role =
      r === 'admin_main' || r === 'admin_secondary' || r === 'committee_admin' ? r : 'committee_admin';
    return {
      role,
      fullName: String(activeAdmin.fullName || cleanEmail || 'Committee Admin').slice(0, 120),
      email: String(activeAdmin.email || cleanEmail).toLowerCase(),
      username: String(activeAdmin.username || activeAdmin.email || cleanEmail || uid).slice(0, 64),
      phone: String(activeAdmin.phoneMasked || '').slice(0, 24),
    };
  }

  if (profileDoc && profileDoc.accountStatus !== 'suspended' && profileDoc.accountStatus !== 'inactive') {
    const r = String(profileDoc.role || 'member');
    const role =
      r === 'admin_main' || r === 'admin_secondary' || r === 'committee_admin' ? r : 'member';
    return {
      role,
      fullName: String(profileDoc.fullName || cleanEmail || 'Committee Member').slice(0, 120),
      email: cleanEmail,
      username: String(profileDoc.memberCode || cleanEmail || uid).slice(0, 64),
      phone: String(profileDoc.phone || '').slice(0, 24),
    };
  }

  return null;
}

function isSafePhotoOrLogoUrl(raw: unknown): string {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (
    str.startsWith('/assets/') ||
    str.startsWith('/api/uploads/') ||
    str.startsWith('https://') ||
    str.startsWith('http://')
  ) {
    return str.slice(0, 1000);
  }
  return '';
}

function isSafeStoragePath(raw: unknown): string {
  const str = String(raw || '').trim();
  if (!str || str.includes('..') || str.length > 300) return '';
  if (/^[a-zA-Z0-9._/-]+$/.test(str)) return str;
  return '';
}

function restoreCommitteeIntoLocalSqliteFromVerifiedMeta(params: {
  boot: Record<string, any> | null | undefined;
  verifiedUid: string;
  verifiedEmail: string;
  verifiedEmailVerified: boolean;
  verifiedDisplayName: string;
  overridePasswordPlain?: string;
  allowNonOwnerMemberRestore?: boolean;
}): CommitteeRegistryRecord | null {
  const {
    boot,
    verifiedUid,
    verifiedEmail,
    verifiedEmailVerified,
    verifiedDisplayName,
    overridePasswordPlain,
    allowNonOwnerMemberRestore,
  } = params;
  if (!boot || typeof boot !== 'object') return null;
  const bootCid = normalizeCommitteeId(String(boot.activeCommitteeId || boot.committeeId || ''));
  const bootStorageCid = normalizeCommitteeId(String(boot.storageCommitteeId || boot.committeeId || bootCid));
  const bootOwnerUid = String(boot.ownerUid || '').trim();
  if (!isValidCommitteeId(bootCid)) return null;
  if (!allowNonOwnerMemberRestore && bootOwnerUid && bootOwnerUid !== verifiedUid) return null;

  // Handle legacy committee (or renamed legacy committee like SGNCR -> CMT-SGN-0001)
  if (bootStorageCid === LEGACY_COMMITTEE_ID) {
    const legacyRec = getCommitteeByStorageId(LEGACY_COMMITTEE_ID) || getCommitteeById(LEGACY_COMMITTEE_ID);
    if (!legacyRec) return null;
    let activeRec = legacyRec;
    if (
      bootCid !== legacyRec.committeeId &&
      CUSTOM_COMMITTEE_ID_REGEX.test(bootCid) &&
      (allowNonOwnerMemberRestore || (verifiedEmail === PRIMARY_OWNER_EMAIL && verifiedEmailVerified))
    ) {
      try {
        activeRec = renameCommitteeIdInRegistry({
          currentCommitteeId: legacyRec.committeeId,
          newCommitteeId: bootCid,
          ownerUid: bootOwnerUid || verifiedUid,
        }).committee;
      } catch {
        activeRec = legacyRec;
      }
    }
    return activeRec;
  }

  if (bootCid === LEGACY_COMMITTEE_ID) return null;
  if (!allowNonOwnerMemberRestore && bootOwnerUid && bootOwnerUid !== verifiedUid) return null;

  const existing = getCommitteeById(bootCid) || getCommitteeByStorageId(bootStorageCid);
  if (existing) {
    let activeRec = existing;
    if (existing.committeeId !== bootCid && CUSTOM_COMMITTEE_ID_REGEX.test(bootCid)) {
      try {
        activeRec = renameCommitteeIdInRegistry({
          currentCommitteeId: existing.committeeId,
          newCommitteeId: bootCid,
          ownerUid: bootOwnerUid || verifiedUid,
        }).committee;
      } catch {
        activeRec = existing;
      }
    }
    if (!allowNonOwnerMemberRestore && overridePasswordPlain && overridePasswordPlain.length >= 6) {
      runWithCommitteeDb(activeRec.committeeId, () => {
        const ownerRow = db.prepare(`SELECT id FROM users WHERE role = 'owner' LIMIT 1`).get() as any;
        if (ownerRow) {
          db.prepare(
            `UPDATE users SET password_hash = ?, credentials_claimed = 1, is_active = 1, account_status = 'active' WHERE id = ?`
          ).run(bcrypt.hashSync(overridePasswordPlain, 10), ownerRow.id);
        }
      });
    }
    return activeRec;
  }

  const effectiveOwnerUid = allowNonOwnerMemberRestore && bootOwnerUid ? bootOwnerUid : verifiedUid;
  const effectiveOwnerName = String(boot.ownerName || (allowNonOwnerMemberRestore ? 'Committee Owner' : verifiedDisplayName)).trim().slice(0, 120);
  const effectiveOwnerEmail = String(boot.ownerEmail || (allowNonOwnerMemberRestore ? '' : verifiedEmail)).trim().toLowerCase().slice(0, 254);
  const cleanName = String(boot.committeeName || `${effectiveOwnerName}'s Committee`).trim().slice(0, 200);
  const cleanVillage = String(boot.village || 'Committee Workspace').trim().slice(0, 160);
  const cleanAddress = String(boot.address || 'Synced from Firebase Cloud Firestore').trim().slice(0, 300);
  const cleanLogo = isSafePhotoOrLogoUrl(boot.logoUrl) || '/assets/amanat-logo.png';
  const rawOwnerUniqueId = String(boot.ownerUniqueId || '').trim().toUpperCase();
  const candidateOwnerId =
    OWNER_UNIQUE_ID_REGEX.test(rawOwnerUniqueId) && isOwnerUniqueIdAvailable(rawOwnerUniqueId)
      ? rawOwnerUniqueId
      : generateSuggestedOwnerId(effectiveOwnerName);

  const cloudBcryptHash =
    typeof boot.ownerPasswordHash === 'string' && /^\$2[aby]\$\d{2}\$.{53}$/.test(boot.ownerPasswordHash.trim())
      ? boot.ownerPasswordHash.trim()
      : '';
  const passwordHash =
    !allowNonOwnerMemberRestore && overridePasswordPlain && overridePasswordPlain.length >= 6
      ? bcrypt.hashSync(overridePasswordPlain, 10)
      : cloudBcryptHash || bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10);

  const restored = registerNewCommitteeOwner({
    requestedCommitteeId: bootCid,
    storageCommitteeId: isValidCommitteeId(bootStorageCid) ? bootStorageCid : bootCid,
    committeeName: cleanName,
    village: cleanVillage,
    address: cleanAddress,
    logoUrl: cleanLogo,
    ownerName: effectiveOwnerName,
    ownerMobile: String(boot.ownerMobile || '').trim().slice(0, 24),
    ownerUniqueId: candidateOwnerId,
    ownerEmail: effectiveOwnerEmail,
    ownerUid: effectiveOwnerUid,
    passwordHash,
  });
  return restored.committee;
}

// In-memory IP rate limiter for unauthenticated Forgot Committee ID fallback lookup
const recoveryLookupRateMap = new Map<string, { count: number; resetAt: number }>();
function checkRecoveryLookupRateLimit(ip: string): boolean {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const maxReqs = 12;
  const entry = recoveryLookupRateMap.get(ip);
  if (!entry || now > entry.resetAt) {
    recoveryLookupRateMap.set(ip, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxReqs) return false;
  entry.count += 1;
  return true;
}

function maskCommitteeIdHint(committeeId: string): string {
  const clean = String(committeeId || '').trim().toUpperCase();
  if (clean.length <= 4) return `${clean.slice(0, 1)}•••`;
  return `${clean.slice(0, 2)}${'•'.repeat(Math.max(2, clean.length - 4))}${clean.slice(-2)}`;
}

// Resolve Sadar & Secretary leadership cleanly for the active committee DB
function resolveCommitteeLeadership() {
  const settings = getAppSettings();
  const positions = db
    .prepare(`SELECT * FROM committee_members WHERE is_active = 1 AND role_key IN ('sadar', 'secretary') ORDER BY updated_at DESC`)
    .all() as Array<any>;

  const adminUsers = db
    .prepare(
      `SELECT id, username, full_name, role, phone, profile_photo_url, is_active, account_status
       FROM users
       WHERE role IN ('admin_main', 'admin_secondary', 'owner') AND is_active = 1`
    )
    .all() as Array<any>;

  const primaryAdmin = adminUsers.find((u) => u.role === 'admin_main') || null;
  const secondaryAdmin = adminUsers.find((u) => u.role === 'admin_secondary') || null;

  const findPhotoForName = (name: string, fallbackAdmin: any): string => {
    const clean = String(name || '').trim().toLowerCase();
    if (clean) {
      const matched = adminUsers.find((u) => String(u.full_name || '').trim().toLowerCase() === clean && u.profile_photo_url);
      if (matched?.profile_photo_url) return String(matched.profile_photo_url);
    }
    return fallbackAdmin?.profile_photo_url ? String(fallbackAdmin.profile_photo_url) : '';
  };

  const sadarPos = positions.find((p) => p.role_key === 'sadar') || null;
  const secPos = positions.find((p) => p.role_key === 'secretary') || null;

  const sadarName =
    String(settings.sadarName || '').trim() ||
    String(sadarPos?.full_name || '').trim() ||
    String(primaryAdmin?.full_name || '').trim();
  const sadarPhone =
    String(settings.sadarPhone || '').trim() ||
    String(sadarPos?.phone || '').trim() ||
    String(primaryAdmin?.phone || '').trim();
  const sadarPhotoUrl =
    String(settings.sadarPhotoUrl || '').trim() ||
    findPhotoForName(sadarName, primaryAdmin);

  const secretaryName =
    String(settings.secretaryName || '').trim() ||
    String(secPos?.full_name || '').trim() ||
    String(secondaryAdmin?.full_name || '').trim();
  const secretaryPhone =
    String(settings.secretaryPhone || '').trim() ||
    String(secPos?.phone || '').trim() ||
    String(secondaryAdmin?.phone || '').trim();
  const secretaryPhotoUrl =
    String(settings.secretaryPhotoUrl || '').trim() ||
    findPhotoForName(secretaryName, secondaryAdmin);

  return {
    sadar: {
      roleKey: 'sadar' as const,
      designationEn: 'Sadar (President)',
      designationHi: 'सदर (अध्यक्ष)',
      designationUr: 'صدر (پریزیڈنٹ)',
      fullName: sadarName,
      phone: sadarPhone,
      photoUrl: sadarPhotoUrl,
      source: settings.sadarName
        ? ('settings' as const)
        : sadarPos
        ? ('position' as const)
        : primaryAdmin
        ? ('admin' as const)
        : ('unassigned' as const),
      updatedAt: sadarPos?.updated_at || undefined,
    },
    secretary: {
      roleKey: 'secretary' as const,
      designationEn: 'Secretary',
      designationHi: 'सेक्रेटरी (सचिव)',
      designationUr: 'سیکریٹری',
      fullName: secretaryName,
      phone: secretaryPhone,
      photoUrl: secretaryPhotoUrl,
      source: settings.secretaryName
        ? ('settings' as const)
        : secPos
        ? ('position' as const)
        : secondaryAdmin
        ? ('admin' as const)
        : ('unassigned' as const),
      updatedAt: secPos?.updated_at || undefined,
    },
  };
}

function getTokenFromRequest(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const qToken = typeof req.query.token === 'string' ? req.query.token : null;
  return qToken;
}

function extractRequestedCommitteeId(req: express.Request): string | null {
  const candidates: Array<unknown> = [
    req.params?.committeeId,
    req.query?.committeeId,
    req.headers['x-committee-id'],
    req.body && typeof req.body === 'object' ? (req.body as any).committeeId : undefined,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim().toUpperCase();
    }
  }
  return null;
}

function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction): void {
  const token = getTokenFromRequest(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const globalSession = resolveGlobalSession(token);
  const committeeId = globalSession?.committeeId || LEGACY_COMMITTEE_ID;
  const committee = getCommitteeById(committeeId);
  if (!committee) {
    revokeGlobalSession(token);
    res.status(401).json({ error: 'Committee workspace unavailable or session invalid.' });
    return;
  }

  // Strictly block any attempt to access another committee's data by tampering URL, query, header, or body
  const requestedCommitteeId = extractRequestedCommitteeId(req);
  if (requestedCommitteeId && requestedCommitteeId !== committee.committeeId.toUpperCase()) {
    res.status(403).json({
      error: 'Forbidden: Cross-committee access is strictly denied. You can only access your own committee data.',
    });
    return;
  }

  runWithCommitteeDb(committee.committeeId, () => {
    const row = db
      .prepare(
        `SELECT s.token, s.expires_at, u.*
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = ?`
      )
      .get(token) as any;

    const accountStatus = String(row?.account_status || 'active');
    if (!row || !row.is_active || accountStatus !== 'active') {
      revokeGlobalSession(token);
      res.status(401).json({ error: 'Invalid, inactive, or expired session.' });
      return;
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
      db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
      revokeGlobalSession(token);
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
      return;
    }

    req.committee = committee;
    req.user = {
      ...serializeUserRow(row, committee.committeeId),
      token: row.token,
    };
    next();
  });
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (!req.user || !isAdminRole(req.user.role)) {
    res.status(403).json({
      error: 'Forbidden: Members have strictly READ-ONLY access. Only Owner or authorized Administrators can modify records.',
    });
    return;
  }
  next();
}

function requireOwner(req: express.Request, res: express.Response, next: express.NextFunction): void {
  if (!req.user || !isOwnerRole(req.user.role)) {
    res.status(403).json({
      error: 'Forbidden: Only the Primary App Owner / Super Admin is authorized to perform this action.',
    });
    return;
  }
  next();
}

function hasPermission(user: SessionUser | undefined, permKey: keyof AdminPermissionsMap): boolean {
  if (!user || !isAdminRole(user.role)) return false;
  if (isOwnerRole(user.role)) return true;
  return Boolean(user.permissions?.[permKey]);
}

function requirePermission(permKey: keyof AdminPermissionsMap) {
  return (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    if (!req.user || !isAdminRole(req.user.role)) {
      res.status(403).json({ error: 'Forbidden: Administrator authorization required.' });
      return;
    }
    if (isOwnerRole(req.user.role)) {
      next();
      return;
    }
    if (!req.user.permissions?.[permKey]) {
      res.status(403).json({
        error: `Forbidden: The Owner has restricted "${permKey}" permission for your administrator account.`,
      });
      return;
    }
    next();
  };
}

function isMonthLocked(monthKey: string): boolean {
  const row = db.prepare(`SELECT is_locked FROM monthly_closings WHERE month_key = ?`).get(monthKey) as
    | { is_locked: number }
    | undefined;
  return Boolean(row && row.is_locked === 1);
}

// ---------- SSE STREAM (SCOPED PER COMMITTEE) ----------
app.get('/api/events', requireAuth, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const cid = req.user!.committeeId;
  res.write(`data: ${JSON.stringify({ eventType: 'connected', committeeId: cid, ts: Date.now() })}\n\n`);
  sseClients.set(res, cid);
  req.on('close', () => {
    sseClients.delete(res);
  });
});

// ---------- PUBLIC BRAND INFO (UNIVERSAL UNLOGGED PLATFORM BRANDING) ----------
app.get('/api/public/info', (_req, res) => {
  const settings = getAppSettings();
  const ownerRow = db.prepare(`SELECT id, credentials_claimed, password_hash FROM users WHERE role = 'owner' LIMIT 1`).get() as any;
  res.json({
    appMainName: settings.appMainName || DEFAULT_APP_MAIN_NAME,
    appMainNameLocked: settings.appMainNameLocked !== false,
    committeeName: COMMITTEE_NAME,
    committeeAddress: COMMITTEE_ADDRESS,
    appLogoUrl: settings.appLogoUrl || '/assets/amanat-logo.png',
    isDemoDataActive: Boolean(settings.isDemoDataActive),
    dualApprovalLimit: settings.dualApprovalLimit,
    reminderDayOfMonth: settings.reminderDayOfMonth,
    hasOwnerAccount: Boolean(ownerRow),
    ownerCredentialsClaimed: Boolean(ownerRow && ownerRow.credentials_claimed && ownerRow.password_hash),
    multiCommitteeEnabled: true,
    registeredCommitteesCount: getRegisteredCommitteesCount(),
    serverBootId: SERVER_BOOT_ID,
  });
});

// ---------- PHASE 1: MULTI-COMMITTEE OWNER REGISTRATION & TENANT PROFILE ----------
function saveUploadedCommitteeLogo(dataUrl: string): string {
  const match = String(dataUrl || '').trim().match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) {
    throw Object.assign(new Error('Committee logo must be a valid PNG, JPG, JPEG, or WebP image.'), { status: 400 });
  }
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > 3 * 1024 * 1024) {
    throw Object.assign(new Error('Committee logo image must be between 1 byte and 3 MB.'), { status: 400 });
  }
  const fileName = `committee_logo_${crypto.randomUUID().replace(/-/g, '')}.${ext}`;
  const resolved = path.resolve(UPLOADS_DIR, fileName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    throw Object.assign(new Error('Invalid logo destination.'), { status: 400 });
  }
  fs.writeFileSync(resolved, buffer);
  return `/api/uploads/${fileName}`;
}

app.get('/api/committees/check-committee-id', (req, res) => {
  const raw = String(req.query.committeeId || req.query.id || '');
  const result = checkCommitteeIdAvailability(raw);
  res.json(result);
});

app.get('/api/committees/suggest-owner-id', (req, res) => {
  const name = String(req.query.name || '').trim().slice(0, 60);
  const generated = generateSuggestedOwnerId(name || 'OWNER');
  res.json({
    suggestedOwnerId: generated,
    ownerUniqueId: generated,
  });
});

app.post('/api/committees/register-owner', async (req, res) => {
  const {
    customCommitteeId,
    ownerName,
    ownerMobile,
    ownerUniqueId,
    password,
    ownerEmail,
    firebaseIdToken,
    committeeName,
    village,
    address,
    logoDataUrl,
    logoUrl,
    logoStoragePath,
  } = req.body || {};

  const rawCustomCommitteeId = typeof customCommitteeId === 'string' ? customCommitteeId : '';
  let validatedCustomCommitteeId: string | undefined;
  if (rawCustomCommitteeId.trim().length > 0) {
    const check = checkCommitteeIdAvailability(rawCustomCommitteeId);
    if (!check.valid) {
      res.status(400).json({ error: check.error || 'Invalid custom Committee ID.' });
      return;
    }
    if (!check.available) {
      res.status(409).json({
        error: COMMITTEE_ID_TAKEN_MESSAGE,
        code: 'COMMITTEE_ID_TAKEN',
      });
      return;
    }
    validatedCustomCommitteeId = check.normalizedId;
  }

  const cleanOwnerName = String(ownerName || '').trim().slice(0, 120);
  const cleanMobileRaw = String(ownerMobile || '').trim().slice(0, 24);
  const mobileDigits = cleanMobileRaw.replace(/\D/g, '');
  const cleanOwnerUniqueId = String(ownerUniqueId || '').trim().slice(0, 40);
  const cleanPassword = String(password || '');
  const cleanCommitteeName = String(committeeName || '').trim().slice(0, 200);
  const cleanVillage = String(village || '').trim().slice(0, 160);
  const cleanAddress = String(address || '').trim().slice(0, 300);

  if (cleanOwnerName.length < 2) {
    res.status(400).json({ error: 'Owner full name (minimum 2 characters) is required.' });
    return;
  }
  if (mobileDigits.length < 10 || mobileDigits.length > 15) {
    res.status(400).json({ error: 'Valid Owner mobile number (10–15 digits) is required.' });
    return;
  }
  if (!OWNER_UNIQUE_ID_REGEX.test(cleanOwnerUniqueId)) {
    res.status(400).json({
      error: 'Unique Owner ID must be 4–40 characters (letters, numbers, ., _, -, @).',
    });
    return;
  }
  if (cleanPassword.length < 8 || cleanPassword.length > 128) {
    res.status(400).json({ error: 'Secure Owner password must be between 8 and 128 characters.' });
    return;
  }
  if (cleanCommitteeName.length < 2) {
    res.status(400).json({ error: 'Committee Name (minimum 2 characters) is required.' });
    return;
  }
  if (cleanVillage.length < 2) {
    res.status(400).json({ error: 'Village / Town name (minimum 2 characters) is required.' });
    return;
  }
  if (cleanAddress.length < 3) {
    res.status(400).json({ error: 'Complete Committee Address (minimum 3 characters) is required.' });
    return;
  }

  // Enforce globally unique Owner ID across all committees
  if (!isOwnerUniqueIdAvailable(cleanOwnerUniqueId)) {
    res.status(409).json({
      error: `Unique Owner ID "${cleanOwnerUniqueId}" is already registered. Please choose another Unique Owner ID.`,
    });
    return;
  }

  let verifiedUid: string | null = null;
  let cleanEmail = String(ownerEmail || '').trim().toLowerCase().slice(0, 200);

  if (firebaseIdToken && typeof firebaseIdToken === 'string') {
    try {
      const verified = await verifyFirebaseIdToken(firebaseIdToken, {
        allowPasswordProvider: true,
        allowAnonymous: true,
      });
      verifiedUid = verified.localId;
      if (verified.email && (!verified.isPasswordProvider || !verified.email.endsWith('.amanat.local') || !cleanEmail)) {
        cleanEmail = verified.email;
      }
    } catch (err: any) {
      res.status(err?.status || 401).json({ error: err?.message || 'Firebase authentication verification failed.' });
      return;
    }
  } else if (cleanEmail) {
    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(cleanEmail)) {
      res.status(400).json({ error: 'Please provide a valid email address or leave email blank.' });
      return;
    }
    if (cleanEmail === PRIMARY_OWNER_EMAIL) {
      res.status(403).json({
        error: 'This protected platform Owner email can only be linked with verified Firebase Google authentication.',
      });
      return;
    }
  }

  // Handle permanent Firebase Storage logo URL (preferred) or safe fallback
  let finalLogoUrl = '/assets/amanat-logo.png';
  let finalLogoStoragePath = isSafeStoragePath(logoStoragePath);
  try {
    if (typeof logoUrl === 'string' && logoUrl.trim()) {
      const trimmedUrl = logoUrl.trim().slice(0, 1000);
      if (
        trimmedUrl.startsWith('/assets/') ||
        trimmedUrl.startsWith('/api/uploads/') ||
        trimmedUrl.startsWith('https://firebasestorage.googleapis.com/') ||
        trimmedUrl.startsWith('https://storage.googleapis.com/')
      ) {
        finalLogoUrl = trimmedUrl;
      } else {
        res.status(400).json({ error: 'Invalid Committee Logo URL. Upload a PNG/JPG/WebP image.' });
        return;
      }
    } else if (typeof logoDataUrl === 'string' && logoDataUrl.trim()) {
      finalLogoUrl = saveUploadedCommitteeLogo(logoDataUrl);
      finalLogoStoragePath = '';
    }
  } catch (err: any) {
    res.status(err?.status || 400).json({ error: err?.message || 'Failed to save committee logo.' });
    return;
  }

  // Hash password securely with bcrypt — NEVER store plaintext password anywhere
  const passwordHash = bcrypt.hashSync(cleanPassword, 10);

  let registered: { committee: CommitteeRegistryRecord; ownerUserId: string };
  try {
    registered = registerNewCommitteeOwner({
      customCommitteeId: validatedCustomCommitteeId,
      committeeName: cleanCommitteeName,
      village: cleanVillage,
      address: cleanAddress,
      logoUrl: finalLogoUrl,
      logoStoragePath: finalLogoStoragePath,
      ownerName: cleanOwnerName,
      ownerMobile: cleanMobileRaw,
      ownerUniqueId: cleanOwnerUniqueId,
      ownerEmail: cleanEmail,
      ownerUid: verifiedUid,
      passwordHash,
    });
  } catch (err: any) {
    if (err?.code === 'COMMITTEE_ID_TAKEN' || err?.status === 409) {
      res.status(409).json({
        error: err?.message || COMMITTEE_ID_TAKEN_MESSAGE,
        code: 'COMMITTEE_ID_TAKEN',
      });
      return;
    }
    if (err?.status === 400 || err?.code === 'INVALID_COMMITTEE_ID') {
      res.status(400).json({ error: err?.message || 'Invalid custom Committee ID.' });
      return;
    }
    const msg = String(err?.message || '');
    if (msg.toLowerCase().includes('unique')) {
      res.status(409).json({ error: 'This Unique Owner ID is already registered.' });
      return;
    }
    console.error('[register-owner] Unexpected error:', err?.message || err);
    res.status(500).json({ error: 'Unable to register committee at this time. Please try again.' });
    return;
  }

  const { committee, ownerUserId } = registered;
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');
  const ua = String(req.headers['user-agent'] || 'Unknown Device').slice(0, 180);
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const token = crypto.randomBytes(32).toString('hex');

  const ownerUser = runWithCommitteeDb(committee.committeeId, () => {
    db.prepare(
      `INSERT INTO sessions (token, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(token, ownerUserId, now.toISOString(), expires.toISOString(), ip, ua);

    db.prepare(
      `INSERT INTO login_activity (id, user_id, username, full_name, role, status, ip, user_agent, timestamp)
       VALUES (?, ?, ?, ?, 'owner', 'success', ?, ?, ?)`
    ).run(crypto.randomUUID(), ownerUserId, cleanOwnerUniqueId, cleanOwnerName, ip, `${ua} [Owner Registration]`, now.toISOString());

    return db.prepare(`SELECT * FROM users WHERE id = ?`).get(ownerUserId) as any;
  });

  createGlobalSession({
    token,
    committeeId: committee.committeeId,
    userId: ownerUserId,
    role: 'owner',
    expiresAt: expires.toISOString(),
    createdAt: now.toISOString(),
  });

  res.status(201).json({
    ok: true,
    token,
    user: serializeUserRow(ownerUser, committee.committeeId),
    committee: serializeCommitteePublic(committee),
  });
});

app.get('/api/committees/current', requireAuth, (req, res) => {
  res.json({
    committee: serializeCommitteePublic(req.committee!),
  });
});

app.get('/api/committees/:committeeId', requireAuth, (req, res) => {
  // requireAuth already strictly rejects any :committeeId !== req.user.committeeId with HTTP 403
  const requested = String(req.params.committeeId || '').trim().toUpperCase();
  if (!COMMITTEE_ID_REGEX.test(requested) || requested !== req.user!.committeeId.toUpperCase()) {
    res.status(403).json({
      error: 'Forbidden: Cross-committee access is strictly denied.',
    });
    return;
  }
  res.json({
    committee: serializeCommitteePublic(req.committee!),
  });
});

app.put('/api/committees/current', requireAuth, requireOwner, (req, res) => {
  const { committeeName, village, address, logoDataUrl, logoUrl, logoStoragePath, ownerName, ownerMobile } = req.body || {};
  const current = req.committee!;

  const nextCommitteeName =
    committeeName !== undefined ? String(committeeName).trim().slice(0, 200) : current.committeeName;
  const nextVillage = village !== undefined ? String(village).trim().slice(0, 160) : current.village;
  const nextAddress = address !== undefined ? String(address).trim().slice(0, 300) : current.address;
  const nextOwnerName = ownerName !== undefined ? String(ownerName).trim().slice(0, 120) : current.ownerName;
  const nextOwnerMobile = ownerMobile !== undefined ? String(ownerMobile).trim().slice(0, 24) : current.ownerMobile;

  if (nextCommitteeName.length < 2) {
    res.status(400).json({ error: 'Committee Name must be at least 2 characters.' });
    return;
  }
  if (nextVillage.length < 2) {
    res.status(400).json({ error: 'Village / Town must be at least 2 characters.' });
    return;
  }
  if (nextAddress.length < 3) {
    res.status(400).json({ error: 'Committee Address must be at least 3 characters.' });
    return;
  }
  if (nextOwnerName.length < 2) {
    res.status(400).json({ error: 'Owner Name must be at least 2 characters.' });
    return;
  }

  let nextLogoUrl = current.logoUrl;
  let nextLogoStoragePath = current.logoStoragePath || '';
  try {
    if (typeof logoUrl === 'string' && logoUrl.trim()) {
      const trimmedUrl = logoUrl.trim().slice(0, 1000);
      if (
        trimmedUrl.startsWith('/assets/') ||
        trimmedUrl.startsWith('/api/uploads/') ||
        trimmedUrl.startsWith('https://firebasestorage.googleapis.com/') ||
        trimmedUrl.startsWith('https://storage.googleapis.com/')
      ) {
        nextLogoUrl = trimmedUrl;
        if (logoStoragePath !== undefined) {
          nextLogoStoragePath = isSafeStoragePath(logoStoragePath);
        }
      } else {
        res.status(400).json({ error: 'Invalid logo URL.' });
        return;
      }
    } else if (typeof logoDataUrl === 'string' && logoDataUrl.trim()) {
      nextLogoUrl = saveUploadedCommitteeLogo(logoDataUrl);
      nextLogoStoragePath = '';
    }
  } catch (err: any) {
    res.status(err?.status || 400).json({ error: err?.message || 'Logo upload failed.' });
    return;
  }

  const upsert = db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)`);
  upsert.run('committeeName', nextCommitteeName);
  upsert.run('committeeVillage', nextVillage);
  upsert.run('committeeAddress', nextAddress);
  upsert.run('appLogoUrl', nextLogoUrl);
  upsert.run('appLogoStoragePath', nextLogoStoragePath);

  db.prepare(`UPDATE users SET full_name = ?, phone = ? WHERE id = ? AND role = 'owner'`).run(
    nextOwnerName,
    nextOwnerMobile,
    req.user!.id
  );

  const updated = updateCommitteeProfileInRegistry(current.committeeId, {
    committeeName: nextCommitteeName,
    village: nextVillage,
    address: nextAddress,
    logoUrl: nextLogoUrl,
    logoStoragePath: nextLogoStoragePath,
    ownerName: nextOwnerName,
    ownerMobile: nextOwnerMobile,
  });

  addAuditLog({
    adminId: req.user!.id,
    adminName: nextOwnerName,
    action: 'COMMITTEE_PROFILE_UPDATED',
    entityType: 'committee',
    entityId: current.committeeId,
    beforeData: {
      committeeName: current.committeeName,
      village: current.village,
      address: current.address,
      logoUrl: current.logoUrl,
    },
    afterData: {
      committeeName: updated.committeeName,
      village: updated.village,
      address: updated.address,
      logoUrl: updated.logoUrl,
    },
    reason: 'Committee Owner updated Committee Name, Village, Address, or Logo',
  });

  broadcastUpdate('settings', current.committeeId);
  res.json({
    ok: true,
    committee: serializeCommitteePublic(updated),
  });
});

// Owner-only: Rename active Committee ID safely without touching any accounting data or DB files
app.put('/api/committees/current/committee-id', requireAuth, requireOwner, async (req, res) => {
  const { newCommitteeId, currentPassword, firebaseIdToken } = req.body || {};
  const current = req.committee!;

  const validation = validateCustomCommitteeIdInput(String(newCommitteeId || ''));
  if (!validation.valid) {
    res.status(400).json({ error: validation.error || 'Invalid Committee ID.' });
    return;
  }
  const normalizedNewId = validation.normalizedId;
  if (normalizedNewId === current.committeeId.toUpperCase()) {
    res.status(400).json({
      error: 'नई Committee ID पुरानी Committee ID से अलग होनी चाहिए। (New Committee ID must differ from current ID.)',
    });
    return;
  }

  // Re-verify Owner identity before allowing Committee ID change
  const ownerRow = runWithCommitteeDb(current.committeeId, () =>
    db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'owner' LIMIT 1`).get(req.user!.id) as any
  );
  if (!ownerRow) {
    res.status(403).json({ error: 'Owner account not found for this committee.' });
    return;
  }

  let ownerVerified = false;
  if (typeof currentPassword === 'string' && currentPassword.length > 0 && ownerRow.password_hash) {
    ownerVerified = bcrypt.compareSync(currentPassword, ownerRow.password_hash);
  }
  if (!ownerVerified && typeof firebaseIdToken === 'string' && firebaseIdToken.trim().length > 0) {
    try {
      const verified = await verifyFirebaseIdToken(firebaseIdToken, { allowPasswordProvider: true });
      const ownerEmailLower = String(current.ownerEmail || ownerRow.firebase_email || '').trim().toLowerCase();
      if (
        (current.ownerUid && verified.localId === current.ownerUid) ||
        (ownerEmailLower && verified.email === ownerEmailLower) ||
        (current.isLegacy && verified.email === PRIMARY_OWNER_EMAIL && verified.emailVerified)
      ) {
        ownerVerified = true;
      }
    } catch {
      ownerVerified = false;
    }
  }

  if (!ownerVerified) {
    res.status(401).json({
      error:
        'Committee ID बदलने के लिए अपना सही Owner Password दर्ज करें या Google अकाउंट से Verify करें। (Valid Owner password or Google verification required.)',
    });
    return;
  }

  // Pre-change local safety backup
  try {
    runWithCommitteeDb(current.committeeId, () => {
      createDatabaseBackup();
    });
  } catch {
    // Non-fatal backup error should not block verified rename
  }

  let renamed: { oldCommitteeId: string; committee: CommitteeRegistryRecord };
  try {
    renamed = renameCommitteeIdInRegistry({
      currentCommitteeId: current.committeeId,
      newCommitteeId: normalizedNewId,
      ownerUid: current.ownerUid,
    });
  } catch (err: any) {
    const status = err?.status || 500;
    res.status(status).json({
      error: err?.message || 'Committee ID अपडेट करने में समस्या आई।',
      code: err?.code,
    });
    return;
  }

  // Update metadata inside the committee's own DB without touching any funds/members/transactions/balances
  const updatedOwnerRow = runWithCommitteeDb(renamed.committee.committeeId, () => {
    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('committeeId', ?)`).run(
      renamed.committee.committeeId
    );
    try {
      db.prepare(`UPDATE committee_meetings SET committee_id = ? WHERE UPPER(committee_id) = UPPER(?)`).run(
        renamed.committee.committeeId,
        renamed.oldCommitteeId
      );
    } catch {
      // Table may not have rows yet
    }
    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'COMMITTEE_ID_CHANGED',
      entityType: 'committee',
      entityId: renamed.committee.committeeId,
      beforeData: {
        committeeId: renamed.oldCommitteeId,
        storageCommitteeId: renamed.committee.storageCommitteeId,
      },
      afterData: {
        committeeId: renamed.committee.committeeId,
        storageCommitteeId: renamed.committee.storageCommitteeId,
        oldIdStatus: 'retired',
      },
      reason: 'Owner updated Committee ID; old Committee ID permanently retired with zero data loss',
    });
    return db.prepare(`SELECT * FROM users WHERE id = ? LIMIT 1`).get(req.user!.id) as any;
  });

  // Keep active SSE connections mapped to the renamed Committee ID
  for (const [clientRes, cid] of sseClients.entries()) {
    if (cid.toUpperCase() === renamed.oldCommitteeId.toUpperCase()) {
      sseClients.set(clientRes, renamed.committee.committeeId);
    }
  }

  broadcastUpdate('settings', renamed.committee.committeeId);
  res.json({
    ok: true,
    oldCommitteeId: renamed.oldCommitteeId,
    committee: serializeCommitteePublic(renamed.committee),
    user: serializeUserRow(updatedOwnerRow || ownerRow, renamed.committee.committeeId),
  });
});

app.post('/api/committees/current/link-firebase', requireAuth, requireOwner, async (req, res) => {
  const { idToken } = req.body || {};
  if (!idToken || typeof idToken !== 'string') {
    res.status(400).json({ error: 'Verified Firebase Google ID token is required.' });
    return;
  }

  let verified: { localId: string; email: string; emailVerified: boolean; displayName: string };
  try {
    verified = await verifyFirebaseIdToken(idToken);
  } catch (err: any) {
    res.status(err?.status || 401).json({ error: err?.message || 'Firebase verification failed.' });
    return;
  }

  const current = req.committee!;
  db.prepare(`UPDATE users SET firebase_email = ? WHERE id = ? AND role = 'owner'`).run(verified.email, req.user!.id);

  const updated = updateCommitteeProfileInRegistry(current.committeeId, {
    ownerUid: verified.localId,
    ownerEmail: verified.email,
  });

  syncUserLoginDirectory(current.committeeId, req.user!.id, req.user!.username, verified.email, 'owner');

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'COMMITTEE_FIREBASE_LINKED',
    entityType: 'committee',
    entityId: current.committeeId,
    afterData: {
      committeeId: current.committeeId,
      ownerUid: verified.localId,
      ownerEmail: verified.email,
    },
    reason: 'Committee Owner verified and linked Firebase Authentication account',
  });

  broadcastUpdate('all', current.committeeId);
  res.json({
    ok: true,
    committee: serializeCommitteePublic(updated),
    firebaseUid: verified.localId,
    firebaseEmail: verified.email,
  });
});

// Strictly block any API attempt to add a second Owner to any committee
app.post('/api/committees/:committeeId/owners', requireAuth, (_req, res) => {
  res.status(403).json({
    error: 'Forbidden: Strictly ONE Owner is allowed per committee. Unauthorized second Owner creation is permanently blocked.',
  });
});

// ---------- AUTHENTICATION (MULTI-COMMITTEE + MANDATORY COMMITTEE ID + CLEAR ERROR SEPARATION) ----------
app.post('/api/auth/login', async (req, res) => {
  const {
    username,
    memberId,
    password,
    loginType,
    otpCode,
    committeeId: requestedCommitteeIdRaw,
    firebaseIdToken,
    committeeBootstrap,
  } = req.body || {};
  const rawId = String(username || memberId || '').trim();
  const requestedCommitteeId = normalizeCommitteeId(String(requestedCommitteeIdRaw || ''));
  const isOwnerLoginMode = loginType === 'owner';
  const trimmedFbToken = typeof firebaseIdToken === 'string' ? firebaseIdToken.trim() : '';

  // 1. Committee ID is strictly MANDATORY for ALL login types (Owner, Admin, and Member)
  if (!requestedCommitteeId) {
    res.status(400).json({
      error: 'Committee ID अनिवार्य है। कृपया अपनी सही Committee ID दर्ज करें। (Committee ID is required for all logins.)',
      code: 'COMMITTEE_ID_REQUIRED',
    });
    return;
  }
  if (!isValidCommitteeId(requestedCommitteeId)) {
    res.status(400).json({
      error:
        'गलत Committee ID फॉर्मेट। कृपया अपनी सही Custom Committee ID दर्ज करें (जैसे SGNCR, AMANAT01 या CMT-SGN-0001)। (Invalid Committee ID format.)',
      code: 'INVALID_COMMITTEE_ID',
    });
    return;
  }
  if (!rawId) {
    res.status(400).json({
      error: isOwnerLoginMode
        ? 'Owner ID / Email अनिवार्य है। कृपया अपनी पंजीकृत Owner ID या Email दर्ज करें। (Owner ID / Email is required.)'
        : 'User ID अनिवार्य है। कृपया अपनी सही User ID दर्ज करें। (User ID is required.)',
      code: 'USER_ID_REQUIRED',
    });
    return;
  }
  if (!password) {
    res.status(400).json({
      error: 'Password अनिवार्य है। कृपया अपना Password दर्ज करें। (Password is required.)',
      code: 'PASSWORD_REQUIRED',
    });
    return;
  }

  // Verify optional Firebase ID token once if supplied by client (used for Render cold-start recovery & Auth sync)
  let verifiedFirebase: {
    localId: string;
    email: string;
    emailVerified: boolean;
    displayName: string;
    isPasswordProvider: boolean;
  } | null = null;
  if (trimmedFbToken.length > 0) {
    try {
      verifiedFirebase = await verifyFirebaseIdToken(trimmedFbToken, {
        allowPasswordProvider: true,
        allowAnonymous: true,
      });
    } catch (verifyErr: any) {
      console.warn('[Auth] Firebase ID token verification skipped/failed', {
        committeeId: requestedCommitteeId,
        loginType: String(loginType || 'unknown'),
        reason: String(verifyErr?.message || 'token_verify_failed').slice(0, 120),
      });
      verifiedFirebase = null;
    }
  }

  // 2. Strict Committee ID Verification (EXACT match only — never fuzzy, never cross-committee!)
  let targetCommittee: CommitteeRegistryRecord | null = isOwnerLoginMode
    ? resolveCommitteeForOwnerLogin(requestedCommitteeId)
    : getCommitteeById(requestedCommitteeId);

  let verifiedCloudMemberAccess: Awaited<ReturnType<typeof verifyFirestoreMemberOrAdminAccessRest>> = null;
  let firestoreFailureType: 'network' | 'permission_denied' | null = null;

  // Render Cold-Start Cloud Recovery when local SQLite does not yet have this exact Committee ID
  if (!targetCommittee) {
    const localReservation = getCommitteeIdReservation(requestedCommitteeId);
    if (localReservation && localReservation.status === 'retired') {
      res.status(403).json({
        error: 'यह पुरानी Committee ID बदल दी गई है। कृपया अपनी नई Committee ID से Login करें। (This Committee ID has been retired.)',
        code: 'COMMITTEE_ID_RETIRED',
      });
      return;
    }

    // Check Firestore committee_id_registry/{committeeId} via REST (preserving real network/permission errors)
    const cloudResDetail = await fetchCommitteeIdReservationDetailedFromFirestoreRest(
      requestedCommitteeId,
      trimmedFbToken || undefined
    );
    const cloudRes = cloudResDetail.reservation;
    if (cloudResDetail.errorType === 'network') {
      firestoreFailureType = 'network';
    } else if (cloudResDetail.errorType === 'permission_denied' && Boolean(trimmedFbToken)) {
      // Only treat Firestore 403 as a blocking permission error when an authenticated token was sent;
      // unauthenticated cloud registry lookups may legitimately be blocked when Firestore rules require login.
      firestoreFailureType = 'permission_denied';
    }

    if (cloudRes && cloudRes.status === 'retired') {
      res.status(403).json({
        error: 'यह पुरानी Committee ID बदल दी गई है। कृपया अपनी नई Committee ID से Login करें। (This Committee ID has been retired.)',
        code: 'COMMITTEE_ID_RETIRED',
      });
      return;
    }

    // If this active custom ID (e.g. SGNCR) belongs to the legacy committee (CMT-SGN-0001), restore its exact alias!
    if (cloudRes && cloudRes.status === 'active' && cloudRes.storageCommitteeId === LEGACY_COMMITTEE_ID) {
      const legacyRec = getCommitteeByStorageId(LEGACY_COMMITTEE_ID) || getCommitteeById(LEGACY_COMMITTEE_ID);
      if (legacyRec) {
        if (legacyRec.committeeId !== requestedCommitteeId && CUSTOM_COMMITTEE_ID_REGEX.test(requestedCommitteeId)) {
          try {
            targetCommittee = renameCommitteeIdInRegistry({
              currentCommitteeId: legacyRec.committeeId,
              newCommitteeId: requestedCommitteeId,
              ownerUid: cloudRes.ownerUid || legacyRec.ownerUid || undefined,
            }).committee;
          } catch {
            targetCommittee = getCommitteeById(requestedCommitteeId) || legacyRec;
          }
        } else {
          targetCommittee = legacyRec;
        }
      }
    }

    // If still missing and client passed a verified Firebase token, pull this exact committee directly from Firestore REST / bootstrap
    if (!targetCommittee && verifiedFirebase) {
      const storageLookupId = cloudRes?.storageCommitteeId || requestedCommitteeId;

      if (!isOwnerLoginMode && trimmedFbToken) {
        verifiedCloudMemberAccess = await verifyFirestoreMemberOrAdminAccessRest({
          storageCommitteeId: storageLookupId,
          idToken: trimmedFbToken,
          uid: verifiedFirebase.localId,
          email: verifiedFirebase.email,
        });
      }

      if (
        committeeBootstrap &&
        (normalizeCommitteeId(String(committeeBootstrap.activeCommitteeId || committeeBootstrap.committeeId || '')) ===
          requestedCommitteeId ||
          normalizeCommitteeId(String(committeeBootstrap.storageCommitteeId || '')) === requestedCommitteeId)
      ) {
        targetCommittee = restoreCommitteeIntoLocalSqliteFromVerifiedMeta({
          boot: committeeBootstrap,
          verifiedUid: verifiedFirebase.localId,
          verifiedEmail: verifiedFirebase.email,
          verifiedEmailVerified: verifiedFirebase.emailVerified,
          verifiedDisplayName: verifiedFirebase.displayName,
          overridePasswordPlain: isOwnerLoginMode && verifiedFirebase.isPasswordProvider ? String(password) : undefined,
          allowNonOwnerMemberRestore: Boolean(verifiedCloudMemberAccess),
        });
      }

      if (!targetCommittee && trimmedFbToken) {
        const directRes = await fetchFirestoreDocRestDetailed(`committees/${storageLookupId}`, trimmedFbToken);
        if (directRes.errorType === 'network') {
          firestoreFailureType = 'network';
        } else if (directRes.errorType === 'permission_denied' && !firestoreFailureType) {
          firestoreFailureType = 'permission_denied';
        }
        const directDoc = directRes.data;
        if (directDoc) {
          const docOwnerUid = String(directDoc.ownerUid || '').trim();
          const docOwnerEmail = String(directDoc.ownerEmail || '').trim().toLowerCase();
          const fbOwnsDirectDoc =
            !docOwnerUid ||
            docOwnerUid === verifiedFirebase.localId ||
            (Boolean(docOwnerEmail) && verifiedFirebase.email === docOwnerEmail);

          if (isOwnerLoginMode && docOwnerUid && !fbOwnsDirectDoc) {
            console.warn('[Auth] Blocked cross-committee Owner login attempt', {
              committeeId: requestedCommitteeId,
            });
            res.status(403).json({
              error:
                'आप इस कमिटी के Owner नहीं हैं। एक कमिटी का Owner दूसरी कमिटी में Login नहीं कर सकता। (Access denied: you are not the Owner of this committee.)',
              code: 'OWNER_COMMITTEE_MISMATCH',
            });
            return;
          }

          if (Boolean(verifiedCloudMemberAccess) || fbOwnsDirectDoc) {
            targetCommittee = restoreCommitteeIntoLocalSqliteFromVerifiedMeta({
              boot: {
                ...directDoc,
                committeeId: requestedCommitteeId,
                activeCommitteeId: requestedCommitteeId,
                storageCommitteeId: storageLookupId,
              },
              verifiedUid: verifiedFirebase.localId,
              verifiedEmail: verifiedFirebase.email,
              verifiedEmailVerified: verifiedFirebase.emailVerified,
              verifiedDisplayName: verifiedFirebase.displayName,
              overridePasswordPlain: isOwnerLoginMode && verifiedFirebase.isPasswordProvider ? String(password) : undefined,
              allowNonOwnerMemberRestore: Boolean(verifiedCloudMemberAccess),
            });
          }
        } else if (isOwnerLoginMode) {
          const ownedList = await fetchOwnedCommitteesFromFirestoreRest(trimmedFbToken, verifiedFirebase.localId);
          const matchedCloud = ownedList.find(
            (c) =>
              normalizeCommitteeId(String(c.activeCommitteeId || c.committeeId || '')) === requestedCommitteeId ||
              normalizeCommitteeId(String(c.storageCommitteeId || '')) === requestedCommitteeId
          );
          if (matchedCloud) {
            targetCommittee = restoreCommitteeIntoLocalSqliteFromVerifiedMeta({
              boot: matchedCloud,
              verifiedUid: verifiedFirebase.localId,
              verifiedEmail: verifiedFirebase.email,
              verifiedEmailVerified: verifiedFirebase.emailVerified,
              verifiedDisplayName: verifiedFirebase.displayName,
              overridePasswordPlain: verifiedFirebase.isPasswordProvider ? String(password) : undefined,
            });
          }
        }
      }
    }

    if (!targetCommittee) {
      if (cloudRes && cloudRes.status === 'active') {
        res.status(503).json({
          error:
            'सरवर अभी स्लीप मोड से चालू हुआ है और इस Committee का क्लाउड डेटा अभी सिंक नहीं हुआ है। कृपया Committee Owner से एक बार Google Login करने को कहें या कुछ सेकंड बाद पुनः प्रयास करें।',
          code: 'COMMITTEE_NOT_SYNCED_YET',
          retryable: true,
        });
        return;
      }
      // Never disguise a real Firebase Network or Permission Denied error as wrong credentials!
      if (firestoreFailureType === 'network') {
        res.status(503).json({
          error:
            'Firebase Network Error: सर्वर अभी Firebase से कमिटी डेटा सत्यापित नहीं कर पा रहा है। कृपया इंटरनेट कनेक्शन जांचें और पुनः प्रयास करें। (Firebase network error while verifying Committee ID.)',
          code: 'FIREBASE_NETWORK_ERROR',
          retryable: true,
        });
        return;
      }
      if (firestoreFailureType === 'permission_denied') {
        res.status(403).json({
          error:
            'Firebase Permission Denied: कमिटी डेटा सत्यापित करने की अनुमति नहीं मिली। कृपया Firebase Security Rules जांचें। (Firestore permission denied while verifying Committee ID.)',
          code: 'FIREBASE_PERMISSION_DENIED',
        });
        return;
      }
      console.warn('[Auth] Committee ID not found during login', {
        committeeId: requestedCommitteeId,
        loginType: String(loginType || 'unknown'),
      });
      res.status(404).json({
        error: `गलत Committee ID ("${requestedCommitteeId}")। इस Committee ID से कोई कमिटी पंजीकृत नहीं है। कृपया अपनी सही Committee ID जांचें। (Committee ID not found.)`,
        code: 'COMMITTEE_NOT_FOUND',
      });
      return;
    }
  }

  // If committee already exists in local SQLite (e.g. just restored), still verify Cloud Firestore Admin/Member access
  // for Firebase-verified non-Owner logins so a freshly restored SQLite never rejects a valid Cloud Admin/Member!
  if (targetCommittee && !isOwnerLoginMode && !verifiedCloudMemberAccess && verifiedFirebase && trimmedFbToken) {
    verifiedCloudMemberAccess = await verifyFirestoreMemberOrAdminAccessRest({
      storageCommitteeId: targetCommittee.storageCommitteeId || targetCommittee.committeeId,
      idToken: trimmedFbToken,
      uid: verifiedFirebase.localId,
      email: verifiedFirebase.email,
    });
  }

  // Verify whether an active Firebase session owns THIS exact targetCommittee (strictly isolated to targetCommittee)
  let firebaseOwnsTargetCommittee = false;
  let cloudOwnerPasswordHash = '';
  let cloudPasswordLookupError: 'network' | 'permission_denied' | null = null;
  if (verifiedFirebase && isOwnerLoginMode) {
    const ownerEmailLower = String(targetCommittee.ownerEmail || '').trim().toLowerCase();
    const uidMatches = Boolean(targetCommittee.ownerUid && verifiedFirebase.localId === targetCommittee.ownerUid);
    const emailMatches = Boolean(ownerEmailLower && verifiedFirebase.email && verifiedFirebase.email === ownerEmailLower);
    const primaryOwnerLegacyMatch =
      targetCommittee.isLegacy && verifiedFirebase.email === PRIMARY_OWNER_EMAIL && verifiedFirebase.emailVerified;

    if (uidMatches || emailMatches || primaryOwnerLegacyMatch) {
      firebaseOwnsTargetCommittee = true;
    }

    // Fetch trusted ownerPasswordHash directly from Cloud Firestore if available (for Render cold-start recovery)
    if (firebaseOwnsTargetCommittee && trimmedFbToken) {
      const storageLookupId = targetCommittee.storageCommitteeId || targetCommittee.committeeId;
      const cloudDocRes = await fetchFirestoreDocRestDetailed(`committees/${storageLookupId}`, trimmedFbToken);
      if (cloudDocRes.errorType === 'network') {
        cloudPasswordLookupError = 'network';
      } else if (cloudDocRes.errorType === 'permission_denied') {
        cloudPasswordLookupError = 'permission_denied';
      }
      const cloudCommitteeDoc = cloudDocRes.data;
      if (
        cloudCommitteeDoc &&
        typeof cloudCommitteeDoc.ownerPasswordHash === 'string' &&
        /^\$2[aby]\$\d{2}\$.{53}$/.test(cloudCommitteeDoc.ownerPasswordHash.trim())
      ) {
        cloudOwnerPasswordHash = cloudCommitteeDoc.ownerPasswordHash.trim();
      }
    }
  }

  // Normalize convenient aliases admin1 -> ADMIN-01, admin2 -> ADMIN-02
  const normalizedId =
    rawId.toLowerCase() === 'admin1'
      ? 'ADMIN-01'
      : rawId.toLowerCase() === 'admin2'
      ? 'ADMIN-02'
      : rawId;

  const phoneDigits = rawId.replace(/\D/g, '');
  const normalizedPhone = phoneDigits.length >= 10 ? phoneDigits.slice(-10) : '';
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');
  const ua = String(req.headers['user-agent'] || 'Unknown Device').slice(0, 180);

  const targetCommitteeId = targetCommittee.committeeId;

  // 3. Execute authentication STRICTLY inside targetCommittee's isolated database
  runWithCommitteeDb(targetCommitteeId, () => {
    let user = db
      .prepare(
        `SELECT * FROM users
         WHERE LOWER(username) = LOWER(?)
            OR (firebase_email != '' AND LOWER(firebase_email) = LOWER(?))
            OR (? != '' AND phone != '' AND REPLACE(REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE '%' || ?)
         ORDER BY CASE WHEN LOWER(username) = LOWER(?) THEN 0 ELSE 1 END
         LIMIT 1`
      )
      .get(normalizedId, normalizedId, normalizedPhone, normalizedPhone, normalizedId) as any;

    // In Owner Login mode, ALSO match strictly against THIS committee's registered ownerEmail / ownerUniqueId / legacy primary email
    // (NEVER match blindly on firebaseOwnsTargetCommittee so a wrong User ID is always caught and reported!)
    if (!user && isOwnerLoginMode) {
      const rawLower = rawId.toLowerCase();
      const regEmail = String(targetCommittee!.ownerEmail || '').trim().toLowerCase();
      const regUnique = String(targetCommittee!.ownerUniqueId || '').trim().toLowerCase();
      const matchesRegistryOwner =
        (regEmail !== '' && rawLower === regEmail) ||
        (regUnique !== '' && rawLower === regUnique) ||
        (targetCommittee!.isLegacy && rawLower === PRIMARY_OWNER_EMAIL);
      if (matchesRegistryOwner) {
        user =
          (db.prepare(`SELECT * FROM users WHERE role = 'owner' LIMIT 1`).get() as any) ||
          (targetCommittee!.isLegacy ? ensurePrimaryOwnerRow(targetCommittee!.ownerName) : null);
      }
    }

    // If Render cold-start cleared local SQLite Admin/Member rows, restore the Firebase-verified Admin/Member cleanly!
    if (!user && !isOwnerLoginMode && verifiedCloudMemberAccess && verifiedFirebase?.isPasswordProvider && String(password).length >= 6) {
      const restoredId = `usr_fb_${verifiedFirebase.localId.slice(0, 24)}`;
      const restoredHash = bcrypt.hashSync(String(password), 10);
      const restoredUsername = verifiedCloudMemberAccess.username || verifiedCloudMemberAccess.email || normalizedId;
      db.prepare(
        `INSERT OR IGNORE INTO users (
           id, username, full_name, password_hash, role, phone, firebase_email,
           is_active, account_status, credentials_claimed, permissions_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'active', 1, ?, ?)`
      ).run(
        restoredId,
        restoredUsername,
        verifiedCloudMemberAccess.fullName,
        restoredHash,
        verifiedCloudMemberAccess.role,
        verifiedCloudMemberAccess.phone || '',
        verifiedCloudMemberAccess.email || verifiedFirebase.email || '',
        JSON.stringify(DEFAULT_ADMIN_PERMISSIONS),
        new Date().toISOString()
      );
      user = db
        .prepare(`SELECT * FROM users WHERE id = ? OR LOWER(username) = LOWER(?) OR LOWER(firebase_email) = LOWER(?) LIMIT 1`)
        .get(restoredId, restoredUsername, verifiedFirebase.email || '') as any;
    }

    // Check if an unapproved or rejected self-signup request matches this mobile number in THIS committee only
    if (!user && normalizedPhone) {
      const pendingReq = db
        .prepare(
          `SELECT id, full_name, status, rejection_reason
           FROM member_signup_requests
           WHERE mobile = ? OR REPLACE(REPLACE(REPLACE(mobile, '+', ''), ' ', ''), '-', '') LIKE '%' || ?
           ORDER BY created_at DESC
           LIMIT 1`
        )
        .get(normalizedPhone, normalizedPhone) as any;

      if (pendingReq?.status === 'pending') {
        res.status(403).json({
          error:
            'Your Member signup request is still pending approval from the Committee Owner/Admin. Once approved, you can log in with your Committee ID and Member ID.',
          signupStatus: 'pending',
          requestId: pendingReq.id,
        });
        return;
      }
      if (pendingReq?.status === 'rejected') {
        res.status(403).json({
          error: pendingReq.rejection_reason
            ? `Your Member signup request was declined by the Committee Admin: ${pendingReq.rejection_reason}`
            : 'Your Member signup request was declined by the Committee Admin. Please contact your Committee Owner.',
          signupStatus: 'rejected',
        });
        return;
      }
    }

    // Separate, clear error when User ID / Owner ID is NOT found in THIS committee
    if (!user) {
      db.prepare(
        `INSERT INTO login_activity (id, user_id, username, full_name, role, status, ip, user_agent, timestamp)
         VALUES (?, ?, ?, ?, ?, 'failed', ?, ?, ?)`
      ).run(crypto.randomUUID(), null, normalizedId, 'Unknown', String(loginType || 'member'), ip, ua, new Date().toISOString());

      console.warn('[Auth] User ID not found in committee', {
        committeeId: targetCommitteeId,
        loginType: String(loginType || 'unknown'),
      });
      res.status(401).json({
        error: isOwnerLoginMode
          ? `गलत Owner ID / Email। यह ID कमिटी "${targetCommitteeId}" के Owner खाते से मेल नहीं खाती। कृपया अपनी सही Owner ID या Email जांचें। (Owner ID / Email not found in this committee.)`
          : `गलत User ID। यह User ID कमिटी "${targetCommitteeId}" में पंजीकृत नहीं है। कृपया अपनी सही User ID जांचें। (User ID not found in this committee.)`,
        code: 'USER_NOT_FOUND',
      });
      return;
    }

    // Account status check
    const acctStatus = String(user.account_status || (user.is_active ? 'active' : 'inactive'));
    if (acctStatus === 'suspended') {
      res.status(403).json({ error: 'This account has been suspended by the Committee Owner.', code: 'ACCOUNT_SUSPENDED' });
      return;
    }
    if (acctStatus === 'inactive' || !user.is_active) {
      res.status(403).json({ error: 'This account is inactive or disabled. Please contact your Committee Owner.', code: 'ACCOUNT_INACTIVE' });
      return;
    }

    // Role tab mismatch check (give clear role guidance BEFORE password error!)
    if (loginType === 'owner' && !isOwnerRole(user.role)) {
      res.status(403).json({
        error: 'यह ID किसी Committee Owner की नहीं है। कृपया Admin या Member Login टैब का उपयोग करें। (This ID is not a Committee Owner account.)',
        code: 'ROLE_MISMATCH',
      });
      return;
    }
    if (loginType === 'admin' && !isAdminRole(user.role)) {
      res.status(403).json({
        error: 'यह Member ID केवल Read-Only Member की है। कृपया Member Login टैब का उपयोग करें। (This ID belongs to a Member.)',
        code: 'ROLE_MISMATCH',
      });
      return;
    }
    if (loginType === 'member' && isAdminRole(user.role)) {
      res.status(403).json({
        error: 'यह ID किसी Owner/Administrator की है। कृपया Owner या Admin Login टैब का उपयोग करें। (This ID belongs to an Owner/Admin.)',
        code: 'ROLE_MISMATCH',
      });
      return;
    }

    // If Owner OR verified Cloud Admin/Member verified via Firebase Email+Password after Render sleep
    // reset local SQLite password hash, safely sync their verified password hash into SQLite!
    const canRefreshFromFirebasePassword =
      verifiedFirebase?.isPasswordProvider &&
      String(password).length >= 6 &&
      ((user.role === 'owner' && firebaseOwnsTargetCommittee) ||
        (user.role !== 'owner' && Boolean(verifiedCloudMemberAccess)));

    if (canRefreshFromFirebasePassword) {
      const refreshedHash = bcrypt.hashSync(String(password), 10);
      db.prepare(
        `UPDATE users SET password_hash = ?, credentials_claimed = 1, is_active = 1, account_status = 'active' WHERE id = ?`
      ).run(refreshedHash, user.id);
      user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id) as any;
    }

    // If Cloud Firestore holds a verified bcrypt ownerPasswordHash for this committee (e.g. after Render sleep
    // reset local SQLite), verify against it and sync into local SQLite cleanly!
    if (
      user.role === 'owner' &&
      cloudOwnerPasswordHash &&
      (!user.password_hash || !user.credentials_claimed || !bcrypt.compareSync(String(password), user.password_hash)) &&
      bcrypt.compareSync(String(password), cloudOwnerPasswordHash)
    ) {
      db.prepare(
        `UPDATE users SET password_hash = ?, credentials_claimed = 1, is_active = 1, account_status = 'active' WHERE id = ?`
      ).run(cloudOwnerPasswordHash, user.id);
      user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id) as any;
    }

    if (user.role === 'owner' && (!user.password_hash || !user.credentials_claimed)) {
      if (cloudPasswordLookupError === 'network') {
        res.status(503).json({
          error:
            'Firebase Network Error: Owner Password क्लाउड से सत्यापित नहीं हो सका। कृपया इंटरनेट जांचें और पुनः प्रयास करें। (Firebase network error while verifying Owner password.)',
          code: 'FIREBASE_NETWORK_ERROR',
          retryable: true,
        });
        return;
      }
      if (cloudPasswordLookupError === 'permission_denied') {
        res.status(403).json({
          error:
            'Firebase Permission Denied: क्लाउड से Owner Password सत्यापित करने की अनुमति नहीं मिली। (Firestore permission denied.)',
          code: 'FIREBASE_PERMISSION_DENIED',
        });
        return;
      }
      res.status(403).json({
        error:
          'Owner का मैनुअल Password अभी सेट नहीं है। कृपया एक बार Google से Login करके Owner Security में Password सेट करें या "Forgot Owner Password" का उपयोग करें। (Owner manual password has not been set up yet.)',
        code: 'OWNER_PASSWORD_NOT_SET',
      });
      return;
    }

    // Separate, clear error when Password is WRONG
    const passwordMatches = Boolean(user.password_hash && bcrypt.compareSync(String(password), user.password_hash));
    if (!passwordMatches) {
      db.prepare(
        `INSERT INTO login_activity (id, user_id, username, full_name, role, status, ip, user_agent, timestamp)
         VALUES (?, ?, ?, ?, ?, 'failed', ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        user.id,
        normalizedId,
        user.full_name || 'Unknown',
        user.role || 'member',
        ip,
        ua,
        new Date().toISOString()
      );
      console.warn('[Auth] Incorrect password attempt', {
        committeeId: targetCommitteeId,
        role: user.role,
      });
      res.status(401).json({
        error: 'गलत Password। कृपया अपना सही Password दर्ज करें। (Incorrect password. Please check your password and try again.)',
        code: 'WRONG_PASSWORD',
      });
      return;
    }

    if (!isAdminRole(user.role) && !getAppSettings().memberLoginEnabled) {
      res.status(403).json({
        error: 'Member portal login is temporarily paused by the Committee Administrator. Please contact Sadar/Secretary.',
        code: 'MEMBER_LOGIN_PAUSED',
      });
      return;
    }

    if (isAdminRole(user.role) && user.two_factor_enabled) {
      if (!otpCode) {
        res.status(200).json({
          requiresTwoFactor: true,
          message: 'Enter your 6-digit Administrator 2FA verification code (Demo OTP: 123456).',
        });
        return;
      }
      if (String(otpCode).trim() !== String(user.two_factor_secret || '123456')) {
        res.status(401).json({ error: 'Invalid 2FA verification code.', code: 'INVALID_2FA' });
        return;
      }
    }

    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    db.prepare(
      `INSERT INTO sessions (token, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(token, user.id, now.toISOString(), expires.toISOString(), ip, ua);

    createGlobalSession({
      token,
      committeeId: targetCommitteeId,
      userId: user.id,
      role: user.role,
      expiresAt: expires.toISOString(),
      createdAt: now.toISOString(),
    });

    db.prepare(
      `INSERT INTO login_activity (id, user_id, username, full_name, role, status, ip, user_agent, timestamp)
       VALUES (?, ?, ?, ?, ?, 'success', ?, ?, ?)`
    ).run(crypto.randomUUID(), user.id, user.username, user.full_name, user.role, ip, ua, now.toISOString());

    res.json({
      token,
      user: serializeUserRow(user, targetCommitteeId),
      committee: serializeCommitteePublic(targetCommittee!),
    });
  });
});

// ---------- FORGOT / RECOVER COMMITTEE ID (VERIFIED FIREBASE + SAFE RATE-LIMITED FALLBACK) ----------
app.post('/api/auth/recover-committee-id', async (req, res) => {
  const { idToken, phone } = req.body || {};
  if (!idToken || typeof idToken !== 'string') {
    res.status(401).json({ error: 'Verified Google or Firebase authentication token is required.' });
    return;
  }

  let verifiedAccount: {
    localId: string;
    email: string;
    emailVerified: boolean;
    displayName: string;
    isPasswordProvider: boolean;
  };
  try {
    verifiedAccount = await verifyFirebaseIdToken(idToken, { allowPasswordProvider: true });
  } catch (err: any) {
    res.status(err?.status || 401).json({ error: err?.message || 'Firebase verification failed.' });
    return;
  }

  const emailLower = verifiedAccount.email.toLowerCase();
  const phoneDigits = String(phone || '').replace(/\D/g, '');
  const phone10 = phoneDigits.length >= 10 ? phoneDigits.slice(-10) : '';

  const matches: Array<{
    committeeId: string;
    storageCommitteeId?: string;
    committeeName: string;
    village: string;
    role: string;
    loginId: string;
    fullName: string;
    email?: string;
    ownerContactName?: string;
    ownerContactPhone?: string;
    source: 'firestore' | 'registry' | 'member_directory';
  }> = [];
  const seenKeys = new Set<string>();

  const pushMatch = (item: (typeof matches)[number]) => {
    const key = `${item.committeeId.toUpperCase()}::${item.loginId.toLowerCase()}::${item.role}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    matches.push(item);
  };

  // 1. Query Firebase Cloud Firestore for all committees owned by this verified UID
  const cloudOwned = await fetchOwnedCommitteesFromFirestoreRest(idToken, verifiedAccount.localId);
  for (const c of cloudOwned) {
    const cid = normalizeCommitteeId(String(c.activeCommitteeId || c.committeeId || ''));
    if (!cid) continue;
    pushMatch({
      committeeId: cid,
      storageCommitteeId: normalizeCommitteeId(String(c.storageCommitteeId || c.committeeId || cid)),
      committeeName: String(c.committeeName || 'Committee Workspace'),
      village: String(c.village || ''),
      role: 'owner',
      loginId: String(c.ownerUniqueId || emailLower),
      fullName: String(c.ownerName || verifiedAccount.displayName),
      email: emailLower,
      ownerContactName: String(c.ownerName || ''),
      source: 'firestore',
    });
  }

  // 2. Check /users/{uid} and /admins/{uid} in Firestore for primary legacy committee linkage
  const [fbUserDoc, fbAdminDoc] = await Promise.all([
    fetchFirestoreDocRest(`users/${verifiedAccount.localId}`, idToken),
    fetchFirestoreDocRest(`admins/${verifiedAccount.localId}`, idToken),
  ]);
  const legacyRec = getCommitteeByStorageId(LEGACY_COMMITTEE_ID) || getCommitteeById(LEGACY_COMMITTEE_ID);
  const activeLegacyId = legacyRec?.committeeId || LEGACY_COMMITTEE_ID;

  if (fbAdminDoc && (fbAdminDoc.email?.toLowerCase() === emailLower || fbAdminDoc.uid === verifiedAccount.localId)) {
    pushMatch({
      committeeId: activeLegacyId,
      storageCommitteeId: LEGACY_COMMITTEE_ID,
      committeeName: legacyRec?.committeeName || 'Amanat Committee',
      village: legacyRec?.village || '',
      role: String(fbAdminDoc.role || 'admin_main'),
      loginId: String(fbAdminDoc.email || emailLower),
      fullName: String(fbAdminDoc.fullName || verifiedAccount.displayName),
      email: emailLower,
      ownerContactName: legacyRec?.ownerName || '',
      ownerContactPhone: legacyRec?.ownerMobile || '',
      source: 'firestore',
    });
  }
  if (fbUserDoc && (fbUserDoc.email?.toLowerCase() === emailLower || fbUserDoc.uid === verifiedAccount.localId)) {
    pushMatch({
      committeeId: activeLegacyId,
      storageCommitteeId: LEGACY_COMMITTEE_ID,
      committeeName: legacyRec?.committeeName || 'Amanat Committee',
      village: legacyRec?.village || '',
      role: String(fbUserDoc.role || 'member'),
      loginId: String(fbUserDoc.memberCode || fbUserDoc.email || emailLower),
      fullName: String(fbUserDoc.displayName || verifiedAccount.displayName),
      email: emailLower,
      ownerContactName: legacyRec?.ownerName || '',
      ownerContactPhone: legacyRec?.ownerMobile || '',
      source: 'firestore',
    });
  }

  // 3. Search all local registered committees for this verified email / UID (Owner, Admin, or Member)
  const allCommittees = listAllCommitteesForRecovery();
  for (const c of allCommittees) {
    const isPrimaryOwner =
      (c.ownerUid && c.ownerUid === verifiedAccount.localId) ||
      (c.ownerEmail && c.ownerEmail.toLowerCase() === emailLower) ||
      (c.isLegacy && emailLower === PRIMARY_OWNER_EMAIL && verifiedAccount.emailVerified);

    if (isPrimaryOwner) {
      pushMatch({
        committeeId: c.committeeId,
        storageCommitteeId: c.storageCommitteeId,
        committeeName: c.committeeName,
        village: c.village,
        role: 'owner',
        loginId: c.ownerUniqueId || emailLower,
        fullName: c.ownerName,
        email: c.ownerEmail || emailLower,
        ownerContactName: c.ownerName,
        ownerContactPhone: c.ownerMobile,
        source: 'registry',
      });
    }

    try {
      runWithCommitteeDb(c.committeeId, () => {
        const userRows = db
          .prepare(
            `SELECT id, username, full_name, role, firebase_email, phone
             FROM users
             WHERE is_active = 1
               AND (
                 LOWER(firebase_email) = ?
                 OR LOWER(username) = ?
                 OR (? != '' AND phone != '' AND REPLACE(REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE '%' || ?)
               )`
          )
          .all(emailLower, emailLower, phone10, phone10) as Array<any>;

        for (const u of userRows) {
          pushMatch({
            committeeId: c.committeeId,
            storageCommitteeId: c.storageCommitteeId,
            committeeName: c.committeeName,
            village: c.village,
            role: String(u.role || 'member'),
            loginId: String(u.username || emailLower),
            fullName: String(u.full_name || verifiedAccount.displayName),
            email: String(u.firebase_email || emailLower),
            ownerContactName: c.ownerName,
            ownerContactPhone: c.ownerMobile,
            source: 'registry',
          });
        }

        if (phone10) {
          const memberRows = db
            .prepare(
              `SELECT member_code, full_name, phone
               FROM members
               WHERE status = 'active'
                 AND phone != ''
                 AND REPLACE(REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE '%' || ?`
            )
            .all(phone10) as Array<any>;
          for (const m of memberRows) {
            pushMatch({
              committeeId: c.committeeId,
              storageCommitteeId: c.storageCommitteeId,
              committeeName: c.committeeName,
              village: c.village,
              role: 'member',
              loginId: String(m.member_code),
              fullName: String(m.full_name),
              email: emailLower,
              ownerContactName: c.ownerName,
              ownerContactPhone: c.ownerMobile,
              source: 'member_directory',
            });
          }
        }
      });
    } catch {
      // Skip any unreadable tenant DB cleanly
    }
  }

  res.json({
    ok: true,
    verifiedEmail: emailLower,
    matches,
  });
});

// Safe, rate-limited lookup when a user doesn't use Google login (never leaks unmasked private IDs to strangers)
app.post('/api/auth/recover-committee-id-lookup', (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
  if (!checkRecoveryLookupRateLimit(ip)) {
    res.status(429).json({
      error: 'Too many recovery attempts. Please wait 15 minutes or use Instant Google Account Recovery.',
    });
    return;
  }

  const rawIdentifier = String(req.body?.identifier || req.body?.email || req.body?.phone || '').trim();
  if (!rawIdentifier || rawIdentifier.length < 4) {
    res.status(400).json({ error: 'कृपया अपना रजिस्टर्ड Email या 10-अंकों का Mobile Number दर्ज करें।' });
    return;
  }

  const isEmail = rawIdentifier.includes('@');
  const emailLower = isEmail ? rawIdentifier.toLowerCase() : '';
  const digits = rawIdentifier.replace(/\D/g, '');
  const phone10 = !isEmail && digits.length >= 10 ? digits.slice(-10) : '';

  if (!isEmail && !phone10) {
    res.status(400).json({ error: 'कृपया मान्य Email Address या 10-अंकों का Mobile Number दर्ज करें।' });
    return;
  }

  const allCommittees = listAllCommitteesForRecovery();
  for (const c of allCommittees) {
    let matched = false;
    let hasEmail = false;

    if (isEmail && c.ownerEmail && c.ownerEmail.toLowerCase() === emailLower) {
      matched = true;
      hasEmail = true;
    } else if (phone10 && c.ownerMobile.replace(/\D/g, '').endsWith(phone10)) {
      matched = true;
      hasEmail = Boolean(c.ownerEmail);
    }

    let fallbackContact: {
      sadarName?: string;
      sadarPhone?: string;
      secretaryName?: string;
      secretaryPhone?: string;
      ownerName?: string;
      ownerPhone?: string;
    } = {
      ownerName: c.ownerName || undefined,
      ownerPhone: c.ownerMobile || undefined,
    };

    try {
      runWithCommitteeDb(c.committeeId, () => {
        if (!matched) {
          const u = db
            .prepare(
              `SELECT firebase_email FROM users
               WHERE is_active = 1
                 AND (
                   (? != '' AND (LOWER(firebase_email) = ? OR LOWER(username) = ?))
                   OR (? != '' AND phone != '' AND REPLACE(REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE '%' || ?)
                 )
               LIMIT 1`
            )
            .get(emailLower, emailLower, emailLower, phone10, phone10) as any;
          if (u) {
            matched = true;
            hasEmail = Boolean(u.firebase_email || isEmail);
          } else if (phone10) {
            const m = db
              .prepare(
                `SELECT id FROM members
                 WHERE status = 'active'
                   AND phone != ''
                   AND REPLACE(REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE '%' || ?
                 LIMIT 1`
              )
              .get(phone10) as any;
            if (m) {
              matched = true;
              hasEmail = false;
            }
          }
        }

        if (matched) {
          const leadership = resolveCommitteeLeadership();
          fallbackContact = {
            sadarName: leadership.sadar.fullName || undefined,
            sadarPhone: leadership.sadar.phone || undefined,
            secretaryName: leadership.secretary.fullName || undefined,
            secretaryPhone: leadership.secretary.phone || undefined,
            ownerName: c.ownerName || undefined,
            ownerPhone: c.ownerMobile || undefined,
          };
        }
      });
    } catch {
      // Ignore inaccessible DB
    }

    if (matched) {
      res.json({
        found: true,
        hasEmail,
        maskedCommitteeIdHint: maskCommitteeIdHint(c.committeeId),
        committeeName: c.committeeName,
        village: c.village,
        fallbackContact,
        message: hasEmail
          ? 'आपका अकाउंट मिल गया है! सुरक्षा के लिए पूरी Committee ID देखने हेतु "Recover via Google Account" या Email/Password सत्यापन का उपयोग करें।'
          : 'आपका मोबाइल नंबर इस कमिटी में रजिस्टर्ड है, लेकिन Email लिंक नहीं है। कृपया अपनी Committee ID पाने के लिए नीचे दिए गए कमिटी सदर / सेक्रेटरी / ओनर से संपर्क करें या Google से वेरिफाई करें।',
      });
      return;
    }
  }

  // Provide safe non-enumerating guidance + primary committee contact fallback
  const legacyRec = getCommitteeByStorageId(LEGACY_COMMITTEE_ID) || getCommitteeById(LEGACY_COMMITTEE_ID);
  let primaryContact: any = {};
  if (legacyRec) {
    try {
      runWithCommitteeDb(legacyRec.committeeId, () => {
        const leadership = resolveCommitteeLeadership();
        primaryContact = {
          sadarName: leadership.sadar.fullName || undefined,
          sadarPhone: leadership.sadar.phone || undefined,
          secretaryName: leadership.secretary.fullName || undefined,
          secretaryPhone: leadership.secretary.phone || undefined,
          ownerName: legacyRec.ownerName || undefined,
          ownerPhone: legacyRec.ownerMobile || undefined,
        };
      });
    } catch {
      // ignore
    }
  }

  res.json({
    found: false,
    hasEmail: isEmail,
    fallbackContact: primaryContact,
    message:
      'स्थानीय सर्वर पर इस Email/Mobile से डायरेक्ट रिकॉर्ड नहीं मिला। यदि आपने पहले Google या Firebase से कमिटी बनाई थी, तो कृपया "Recover via Google Account" बटन दबाएं — वह सीधे Firebase Cloud से आपकी Committee ID निकाल देगा।',
  });
});

// ---------- FIREBASE AUTHENTICATION (MULTI-COMMITTEE ISOLATED + COLD-START RESTORE) ----------
app.post('/api/auth/firebase-login', async (req, res) => {
  const { idToken, committeeId: requestedCommitteeIdRaw, committeeBootstrap, allowAutoProvision } = req.body || {};
  const shouldAutoProvision = allowAutoProvision !== false;
  if (!idToken || typeof idToken !== 'string') {
    res.status(400).json({ error: 'Firebase ID token is required.' });
    return;
  }

  let verifiedAccount: {
    localId: string;
    email: string;
    emailVerified: boolean;
    displayName: string;
    isPasswordProvider: boolean;
  };
  try {
    verifiedAccount = await verifyFirebaseIdToken(idToken, { allowPasswordProvider: true });
  } catch (err: any) {
    res.status(err?.status || 401).json({ error: err?.message || 'Firebase authentication failed.' });
    return;
  }

  const email = verifiedAccount.email;
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');
  const ua = String(req.headers['user-agent'] || 'Unknown Device').slice(0, 180);
  const requestedCommitteeId = String(requestedCommitteeIdRaw || '').trim().toUpperCase();

  // Helper to safely restore an owner's existing Firestore committee into local SQLite after cold start
  function tryBootstrapCommitteeFromFirestoreMeta(boot: any): CommitteeRegistryRecord | null {
    if (!boot || typeof boot !== 'object') return null;
    const bootCid = normalizeCommitteeId(String(boot.activeCommitteeId || boot.committeeId || ''));
    const bootStorageCid = normalizeCommitteeId(String(boot.storageCommitteeId || boot.committeeId || bootCid));
    const bootOwnerUid = String(boot.ownerUid || '').trim();
    if (!isValidCommitteeId(bootCid)) return null;
    if (bootOwnerUid && bootOwnerUid !== verifiedAccount.localId) return null;

    // Handle renamed legacy committee recovery after Render cold start
    if (bootStorageCid === LEGACY_COMMITTEE_ID) {
      const legacyRec = getCommitteeByStorageId(LEGACY_COMMITTEE_ID) || getCommitteeById(LEGACY_COMMITTEE_ID);
      if (legacyRec) {
        if (
          bootCid !== legacyRec.committeeId &&
          CUSTOM_COMMITTEE_ID_REGEX.test(bootCid) &&
          email === PRIMARY_OWNER_EMAIL &&
          verifiedAccount.emailVerified
        ) {
          try {
            const renamedLegacy = renameCommitteeIdInRegistry({
              currentCommitteeId: legacyRec.committeeId,
              newCommitteeId: bootCid,
              ownerUid: verifiedAccount.localId,
            });
            return renamedLegacy.committee;
          } catch {
            return legacyRec;
          }
        }
        return legacyRec;
      }
      return null;
    }

    if (bootCid === LEGACY_COMMITTEE_ID) return null;
    if (bootOwnerUid !== verifiedAccount.localId) return null;

    const existing = getCommitteeById(bootCid) || getCommitteeByStorageId(bootStorageCid);
    if (existing) {
      if (existing.committeeId !== bootCid && CUSTOM_COMMITTEE_ID_REGEX.test(bootCid)) {
        try {
          return renameCommitteeIdInRegistry({
            currentCommitteeId: existing.committeeId,
            newCommitteeId: bootCid,
            ownerUid: verifiedAccount.localId,
          }).committee;
        } catch {
          return existing;
        }
      }
      return existing;
    }

    const cleanName = String(boot.committeeName || `${verifiedAccount.displayName}'s Committee`).trim().slice(0, 200);
    const cleanVillage = String(boot.village || 'Committee Workspace').trim().slice(0, 160);
    const cleanAddress = String(boot.address || 'Synced from Firebase Cloud Firestore').trim().slice(0, 300);
    const cleanLogo =
      typeof boot.logoUrl === 'string' &&
      (boot.logoUrl.startsWith('/assets/') ||
        boot.logoUrl.startsWith('/api/uploads/') ||
        boot.logoUrl.startsWith('https://firebasestorage.googleapis.com/') ||
        boot.logoUrl.startsWith('https://storage.googleapis.com/'))
        ? boot.logoUrl.slice(0, 1000)
        : '/assets/amanat-logo.png';
    const cleanLogoStoragePath = isSafeStoragePath(boot.logoStoragePath);
    const rawOwnerUniqueId = String(boot.ownerUniqueId || '').trim().toUpperCase();
    const candidateOwnerId =
      OWNER_UNIQUE_ID_REGEX.test(rawOwnerUniqueId) && isOwnerUniqueIdAvailable(rawOwnerUniqueId)
        ? rawOwnerUniqueId
        : generateSuggestedOwnerId(verifiedAccount.displayName);

    const restored = registerNewCommitteeOwner({
      requestedCommitteeId: bootCid,
      storageCommitteeId: isValidCommitteeId(bootStorageCid) ? bootStorageCid : bootCid,
      committeeName: cleanName,
      village: cleanVillage,
      address: cleanAddress,
      logoUrl: cleanLogo,
      logoStoragePath: cleanLogoStoragePath,
      ownerName: String(boot.ownerName || verifiedAccount.displayName).trim().slice(0, 120),
      ownerMobile: String(boot.ownerMobile || '').trim().slice(0, 24),
      ownerUniqueId: candidateOwnerId,
      ownerEmail: email,
      ownerUid: verifiedAccount.localId,
      passwordHash: bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10),
    });
    return restored.committee;
  }

  // Route verified Firebase users strictly to their own isolated committee workspace
  const activeLegacyCommittee = getCommitteeByStorageId(LEGACY_COMMITTEE_ID) || getCommitteeById(LEGACY_COMMITTEE_ID);
  let targetCommitteeId = activeLegacyCommittee ? activeLegacyCommittee.committeeId : LEGACY_COMMITTEE_ID;
  let isNewOwnerCommittee = false;

  if (requestedCommitteeId) {
    let c = getCommitteeById(requestedCommitteeId);
    if (
      !c &&
      committeeBootstrap &&
      (normalizeCommitteeId(String(committeeBootstrap.activeCommitteeId || committeeBootstrap.committeeId || '')) ===
        requestedCommitteeId ||
        normalizeCommitteeId(String(committeeBootstrap.storageCommitteeId || '')) === requestedCommitteeId)
    ) {
      c = tryBootstrapCommitteeFromFirestoreMeta(committeeBootstrap);
    }
    if (!c) {
      const cloudRes = await fetchCommitteeIdReservationFromFirestoreRest(requestedCommitteeId);
      if (cloudRes?.status === 'retired') {
        res.status(403).json({
          error: 'यह पुरानी Committee ID बदल दी गई है। कृपया नई Committee ID से Login करें।',
          code: 'COMMITTEE_ID_RETIRED',
        });
        return;
      }
      if (cloudRes?.status === 'active' && cloudRes.storageCommitteeId === LEGACY_COMMITTEE_ID) {
        c = tryBootstrapCommitteeFromFirestoreMeta({
          committeeId: requestedCommitteeId,
          activeCommitteeId: requestedCommitteeId,
          storageCommitteeId: LEGACY_COMMITTEE_ID,
          ownerUid: verifiedAccount.localId,
        });
      }
      if (!c) {
        const ownedCloud = await fetchOwnedCommitteesFromFirestoreRest(idToken, verifiedAccount.localId);
        const matchedCloud = ownedCloud.find(
          (item) =>
            normalizeCommitteeId(String(item.activeCommitteeId || item.committeeId || '')) === requestedCommitteeId ||
            normalizeCommitteeId(String(item.storageCommitteeId || '')) === requestedCommitteeId
        );
        if (matchedCloud) {
          c = tryBootstrapCommitteeFromFirestoreMeta(matchedCloud);
        }
      }
    }
    if (!c) {
      const reservation = getCommitteeIdReservation(requestedCommitteeId);
      if (reservation && reservation.status === 'retired') {
        res.status(403).json({
          error: 'यह पुरानी Committee ID बदल दी गई है। कृपया नई Committee ID से Login करें।',
          code: 'COMMITTEE_ID_RETIRED',
        });
        return;
      }
      res.status(404).json({ error: `Committee ID "${requestedCommitteeId}" not found.` });
      return;
    }
    // Prevent another user from logging into someone else's private committee as Owner
    if (!c.isLegacy && c.ownerUid && c.ownerUid !== verifiedAccount.localId && c.ownerEmail.toLowerCase() !== email) {
      res.status(403).json({
        error: 'Forbidden: This Firebase account does not match the registered Owner of that committee.',
      });
      return;
    }
    targetCommitteeId = c.committeeId;
  } else if (email === PRIMARY_OWNER_EMAIL && verifiedAccount.emailVerified) {
    // Prefer any verified custom committee owned by this user in Firestore before falling back to legacy CMT-SGN-0001
    const bootStorageCid = normalizeCommitteeId(String(committeeBootstrap?.storageCommitteeId || committeeBootstrap?.committeeId || ''));
    let resolvedOwnerCommittee: ReturnType<typeof getCommitteeById> = null;
    if (committeeBootstrap && bootStorageCid) {
      resolvedOwnerCommittee = tryBootstrapCommitteeFromFirestoreMeta(committeeBootstrap);
    }
    if (!resolvedOwnerCommittee) {
      const localOwned = getCommitteeByOwnerUid(verifiedAccount.localId);
      if (localOwned && !localOwned.isLegacy) {
        resolvedOwnerCommittee = localOwned;
      }
    }
    if (!resolvedOwnerCommittee) {
      const ownedCloud = await fetchOwnedCommitteesFromFirestoreRest(idToken, verifiedAccount.localId);
      const preferredCloud =
        ownedCloud.find(
          (item) => normalizeCommitteeId(String(item.storageCommitteeId || item.committeeId || '')) !== LEGACY_COMMITTEE_ID
        ) || ownedCloud[0];
      if (preferredCloud) {
        resolvedOwnerCommittee = tryBootstrapCommitteeFromFirestoreMeta(preferredCloud);
      }
    }
    targetCommitteeId = resolvedOwnerCommittee?.committeeId || activeLegacyCommittee?.committeeId || LEGACY_COMMITTEE_ID;
  } else {
    // Prefer verified Firestore bootstrap metadata (when matching this user) or Firestore REST discovery
    // over a stale local cache so Google Sign-In ALWAYS loads the user's real linked committee.
    const bootOwnerUid = String(committeeBootstrap?.ownerUid || '').trim();
    const bootOwnerEmail = String(committeeBootstrap?.ownerEmail || '').trim().toLowerCase();
    const bootMatchesUser =
      Boolean(committeeBootstrap) &&
      ((bootOwnerUid && bootOwnerUid === verifiedAccount.localId) || (bootOwnerEmail && bootOwnerEmail === email));

    let bootstrapped: ReturnType<typeof getCommitteeById> = bootMatchesUser
      ? tryBootstrapCommitteeFromFirestoreMeta(committeeBootstrap)
      : null;

    if (!bootstrapped) {
      const ownedByUid = getCommitteeByOwnerUid(verifiedAccount.localId);
      const ownedByEmail = ownedByUid || getCommitteeByOwnerEmail(email);
      if (ownedByEmail) {
        bootstrapped = ownedByEmail;
      }
    }

    if (!bootstrapped) {
      const ownedCloud = await fetchOwnedCommitteesFromFirestoreRest(idToken, verifiedAccount.localId);
      if (ownedCloud.length > 0) {
        bootstrapped = tryBootstrapCommitteeFromFirestoreMeta(ownedCloud[0]);
      }
    }

    if (bootstrapped) {
      targetCommitteeId = bootstrapped.committeeId;
    } else {
      const existingMemberCommittees = findLoginCommitteeIds(email);
      if (existingMemberCommittees.length > 0) {
        targetCommitteeId = existingMemberCommittees[0];
      } else if (!shouldAutoProvision) {
          // CRITICAL DATA SAFETY: Never silently create a brand-new empty committee when
          // Firebase Cloud committee discovery failed transiently on cold start / reconnect.
          res.status(503).json({
            error:
              'Unable to verify your existing committee from Firebase Cloud right now. Please retry instead of creating a duplicate empty committee.',
            retryable: true,
          });
          return;
        } else {
          // Brand-new Firebase user -> provision their own private isolated Owner committee workspace
          const ownerUniqueId = generateSuggestedOwnerId(verifiedAccount.displayName);
          const provisioned = registerNewCommitteeOwner({
            committeeName: `${verifiedAccount.displayName}'s Committee`,
            village: 'My Village / Town',
            address: 'Update committee address in Owner Control Panel',
            logoUrl: '/assets/amanat-logo.png',
            ownerName: verifiedAccount.displayName,
            ownerMobile: '',
            ownerUniqueId,
            ownerEmail: email,
            ownerUid: verifiedAccount.localId,
            passwordHash: bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10),
          });
          targetCommitteeId = provisioned.committee.committeeId;
          isNewOwnerCommittee = true;
        }
      }
  }

  const resolvedCommitteeRecord = getCommitteeById(targetCommitteeId);
  const isTargetLegacy = Boolean(resolvedCommitteeRecord?.isLegacy || targetCommitteeId === LEGACY_COMMITTEE_ID);

  runWithCommitteeDb(targetCommitteeId, () => {
    let user: any = null;
    if (isTargetLegacy && email === PRIMARY_OWNER_EMAIL && verifiedAccount.emailVerified) {
      user = ensurePrimaryOwnerRow(verifiedAccount.displayName);
    } else {
      user = db.prepare(`SELECT * FROM users WHERE LOWER(firebase_email) = LOWER(?) LIMIT 1`).get(email);
      if (!user && !isTargetLegacy) {
        const reg = getCommitteeById(targetCommitteeId);
        if (reg && reg.ownerUid === verifiedAccount.localId) {
          user = db.prepare(`SELECT * FROM users WHERE role = 'owner' LIMIT 1`).get();
        }
      }
      if (!user && isTargetLegacy && requestedCommitteeId === targetCommitteeId) {
        const fbUsername = `G-${verifiedAccount.localId.slice(0, 10).toUpperCase()}`;
        user = db.prepare(`SELECT * FROM users WHERE username = ?`).get(fbUsername);
        if (!user) {
          const uid = `usr_fb_${verifiedAccount.localId.slice(0, 20)}`;
          const randomPassHash = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10);
          db.prepare(
            `INSERT INTO users (id, username, password_hash, full_name, role, member_id, phone, two_factor_enabled, is_active, account_status, firebase_email, created_at)
             VALUES (?, ?, ?, ?, 'member', NULL, '', 0, 1, 'active', ?, ?)`
          ).run(uid, fbUsername, randomPassHash, verifiedAccount.displayName, email, new Date().toISOString());
          user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(uid);
          syncUserLoginDirectory(targetCommitteeId, uid, fbUsername, email, 'member');
        }
      }
    }

    const acctStatus = String(user?.account_status || (user?.is_active ? 'active' : 'inactive'));
    if (!user || !user.is_active || acctStatus !== 'active') {
      res.status(403).json({
        error:
          acctStatus === 'suspended'
            ? 'Your account has been suspended by the Committee Owner.'
            : 'Account is inactive or unavailable for this committee.',
      });
      return;
    }
    if (!isAdminRole(user.role) && !getAppSettings().memberLoginEnabled) {
      res.status(403).json({
        error: 'Member portal login is temporarily paused by the Committee Administrator.',
      });
      return;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    db.prepare(
      `INSERT INTO sessions (token, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(token, user.id, now.toISOString(), expires.toISOString(), ip, ua);

    createGlobalSession({
      token,
      committeeId: targetCommitteeId,
      userId: user.id,
      role: user.role,
      expiresAt: expires.toISOString(),
      createdAt: now.toISOString(),
    });

    db.prepare(
      `INSERT INTO login_activity (id, user_id, username, full_name, role, status, ip, user_agent, timestamp)
       VALUES (?, ?, ?, ?, ?, 'success', ?, ?, ?)`
    ).run(crypto.randomUUID(), user.id, user.username, user.full_name, user.role, ip, `${ua} [Firebase]`, now.toISOString());

    const committee = getCommitteeById(targetCommitteeId);
    res.json({
      token,
      user: serializeUserRow(user, targetCommitteeId),
      committee: committee ? serializeCommitteePublic(committee) : undefined,
      isNewOwnerCommittee,
    });
  });
});

// ---------- OWNER FIRST-TIME CLAIM OR FIREBASE-VERIFIED PASSWORD RESET ----------
app.post('/api/owner/claim-or-reset-password', async (req, res) => {
  const { idToken, committeeId: rawCommitteeId, username, fullName, newPassword, verificationPin } = req.body || {};
  if (!idToken || typeof idToken !== 'string') {
    res.status(400).json({ error: 'Fresh Firebase Google verification token is required.' });
    return;
  }
  if (!newPassword || String(newPassword).length < 8) {
    res.status(400).json({ error: 'Owner password must be at least 8 characters long.' });
    return;
  }

  let verifiedAccount: { localId: string; email: string; emailVerified: boolean; displayName: string };
  try {
    verifiedAccount = await verifyFirebaseIdToken(idToken);
  } catch (err: any) {
    res.status(err?.status || 401).json({ error: err?.message || 'Firebase verification failed.' });
    return;
  }

  // Resolve target committee for this verified Google Owner (works for legacy CMT-SGN-0001 AND any Google-created committee)
  const cleanCid = normalizeCommitteeId(String(rawCommitteeId || ''));
  let targetCommittee: CommitteeRegistryRecord | null = null;
  if (cleanCid) {
    targetCommittee = resolveCommitteeForOwnerLogin(cleanCid, verifiedAccount.email);
  } else {
    targetCommittee =
      getCommitteeByOwnerUid(verifiedAccount.localId) ||
      getCommitteeByOwnerEmail(verifiedAccount.email) ||
      (verifiedAccount.email === PRIMARY_OWNER_EMAIL
        ? getCommitteeByStorageId(LEGACY_COMMITTEE_ID) || getCommitteeById(LEGACY_COMMITTEE_ID)
        : null);
  }

  if (!targetCommittee) {
    res.status(404).json({
      error: 'No committee owned by this Google account was found. Please sign in with Google first or check your Committee ID.',
    });
    return;
  }

  const targetOwnerEmail = String(targetCommittee.ownerEmail || '').trim().toLowerCase();
  const isAuthorizedOwner =
    (targetCommittee.ownerUid && targetCommittee.ownerUid === verifiedAccount.localId) ||
    (targetOwnerEmail !== '' && targetOwnerEmail === verifiedAccount.email) ||
    (targetCommittee.isLegacy && verifiedAccount.email === PRIMARY_OWNER_EMAIL);

  if (!isAuthorizedOwner) {
    res.status(403).json({
      error: 'Forbidden: Only this committee\'s verified Owner Google account can set or reset the Owner password.',
    });
    return;
  }

  const targetCommitteeId = targetCommittee.committeeId;
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1');
  const ua = String(req.headers['user-agent'] || 'Unknown Device').slice(0, 180);

  runWithCommitteeDb(targetCommitteeId, () => {
    const ownerRow =
      (db.prepare(`SELECT * FROM users WHERE role = 'owner' LIMIT 1`).get() as any) ||
      (targetCommittee!.isLegacy ? ensurePrimaryOwnerRow(verifiedAccount.displayName) : null);

    if (!ownerRow) {
      res.status(404).json({ error: 'Owner account record not found in this committee.' });
      return;
    }

    const wasClaimed = Boolean(ownerRow.credentials_claimed && ownerRow.password_hash);
    const nextUsername =
      username !== undefined && String(username).trim()
        ? String(username).trim().slice(0, 40)
        : ownerRow.username;
    if (!/^[a-zA-Z0-9._@-]{3,40}$/.test(nextUsername)) {
      res.status(400).json({ error: 'Owner Login ID must be 3–40 characters (letters, numbers, ., _, -, @).' });
      return;
    }
    const dup = db
      .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?`)
      .get(nextUsername, ownerRow.id);
    if (dup) {
      res.status(409).json({ error: 'This Login ID is already used by another account. Choose a different ID.' });
      return;
    }

    const nextFullName =
      fullName !== undefined && String(fullName).trim()
        ? String(fullName).trim().slice(0, 100)
        : ownerRow.full_name || verifiedAccount.displayName;

    let nextPinHash = String(ownerRow.owner_pin_hash || '');
    if (verificationPin !== undefined && String(verificationPin).trim()) {
      const cleanPin = String(verificationPin).trim();
      if (!/^\d{4,8}$/.test(cleanPin)) {
        res.status(400).json({ error: 'Owner Verification PIN must be 4 to 8 digits.' });
        return;
      }
      nextPinHash = bcrypt.hashSync(cleanPin, 10);
    }

    const passHash = bcrypt.hashSync(String(newPassword), 10);
    db.prepare(
      `UPDATE users
       SET username = ?, full_name = ?, password_hash = ?, owner_pin_hash = ?,
           credentials_claimed = 1, is_active = 1, account_status = 'active', firebase_email = ?
       WHERE id = ?`
    ).run(nextUsername, nextFullName, passHash, nextPinHash, verifiedAccount.email, ownerRow.id);

    // Invalidate previous sessions on password reset
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(ownerRow.id);
    revokeCommitteeUserSessions(targetCommitteeId, ownerRow.id);

    const now = new Date();
    const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const token = crypto.randomBytes(32).toString('hex');

    db.prepare(
      `INSERT INTO sessions (token, user_id, created_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(token, ownerRow.id, now.toISOString(), expires.toISOString(), ip, ua);

    createGlobalSession({
      token,
      committeeId: targetCommitteeId,
      userId: ownerRow.id,
      role: 'owner',
      expiresAt: expires.toISOString(),
      createdAt: now.toISOString(),
    });

    const updatedOwner = db.prepare(`SELECT * FROM users WHERE id = ?`).get(ownerRow.id) as any;
    syncUserLoginDirectory(targetCommitteeId, updatedOwner.id, updatedOwner.username, verifiedAccount.email, 'owner');
    updateCommitteeProfileInRegistry(targetCommitteeId, {
      ownerUniqueId: updatedOwner.username,
      ownerName: updatedOwner.full_name,
      ownerEmail: verifiedAccount.email,
      ownerUid: targetCommittee!.ownerUid || verifiedAccount.localId,
    });

    addAuditLog({
      adminId: updatedOwner.id,
      adminName: updatedOwner.full_name,
      action: wasClaimed ? 'OWNER_PASSWORD_RESET_VIA_FIREBASE' : 'OWNER_CREDENTIALS_CLAIMED',
      entityType: 'owner_security',
      entityId: updatedOwner.id,
      afterData: {
        username: updatedOwner.username,
        fullName: updatedOwner.full_name,
        hasOwnerPin: Boolean(updatedOwner.owner_pin_hash),
      },
      reason: wasClaimed
        ? 'Owner password reset securely after Firebase Google re-verification'
        : 'Owner claimed custom Login ID & Password after Firebase Google verification',
    });

    broadcastUpdate('all', targetCommitteeId);
    const updatedCommittee = getCommitteeById(targetCommitteeId);
    res.json({
      ok: true,
      token,
      user: serializeUserRow(updatedOwner, targetCommitteeId),
      committee: updatedCommittee ? serializeCommitteePublic(updatedCommittee) : undefined,
      ownerPasswordHash: passHash,
    });
  });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({
    user: req.user,
    committee: req.committee ? serializeCommitteePublic(req.committee) : undefined,
  });
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || String(newPassword).length < 6) {
    res.status(400).json({ error: 'Current password and a new password (min 6 characters) are required.' });
    return;
  }
  if (isOwnerRole(req.user!.role) && String(newPassword).length < 8) {
    res.status(400).json({ error: 'Owner password must be at least 8 characters long.' });
    return;
  }
  const userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user!.id) as any;
  if (!userRow || !userRow.password_hash || !bcrypt.compareSync(String(currentPassword), userRow.password_hash)) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }
  const newHash = bcrypt.hashSync(String(newPassword), 10);
  db.prepare(`UPDATE users SET password_hash = ?, credentials_claimed = 1 WHERE id = ?`).run(newHash, req.user!.id);
  // Revoke other active sessions while keeping the current session signed in
  db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token != ?`).run(req.user!.id, req.user!.token);
  revokeCommitteeUserSessions(req.user!.committeeId, req.user!.id, req.user!.token);

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'USER_PASSWORD_CHANGED',
    entityType: 'users',
    entityId: req.user!.id,
    beforeData: { username: req.user!.username, role: req.user!.role },
    afterData: { username: req.user!.username, role: req.user!.role, passwordChangedBySelf: true },
    reason: `${req.user!.fullName} (${req.user!.role}) updated their own login password`,
  });

  res.json({ ok: true });
});

// Easy Login ID Self-Change (Owner, Admin, or Member — strictly own account ONLY)
// Verifies current Login ID + current password, enforces committee-wide uniqueness,
// updates username/memberCode/login directory while keeping Account UID & all financial history 100% intact.
app.post('/api/auth/change-login-id', requireAuth, (req, res) => {
  const { currentLoginId, currentPassword, newLoginId } = req.body || {};
  const currIdRaw = String(currentLoginId || '').trim();
  const currPass = String(currentPassword || '');
  const nextIdRaw = String(newLoginId || '').trim();

  if (!currIdRaw || !currPass || !nextIdRaw) {
    res.status(400).json({
      error: 'Current Login ID, Current Password, and New Login ID are all required.',
    });
    return;
  }

  if (!/^[a-zA-Z0-9._-]{3,24}$/.test(nextIdRaw)) {
    res.status(400).json({
      error: 'New Login ID must be 3–24 characters using letters, numbers, dot (.), underscore (_), or hyphen (-).',
    });
    return;
  }

  const userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user!.id) as any;
  if (!userRow || !userRow.password_hash) {
    res.status(404).json({ error: 'Account record not found.' });
    return;
  }

  // Verify old Login ID matches the authenticated user's own current Login ID (case-insensitive)
  if (String(userRow.username || '').trim().toLowerCase() !== currIdRaw.toLowerCase()) {
    res.status(400).json({ error: 'Current Login ID does not match your account.' });
    return;
  }

  // Verify current Password with bcrypt
  if (!bcrypt.compareSync(currPass, userRow.password_hash)) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  const oldUsername = String(userRow.username || '').trim();
  if (oldUsername.toLowerCase() === nextIdRaw.toLowerCase()) {
    res.status(400).json({ error: 'New Login ID must be different from your current Login ID.' });
    return;
  }

  // Enforce strict uniqueness across ALL users & members in this committee (case-insensitive)
  const dupUser = db
    .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?`)
    .get(nextIdRaw, userRow.id) as any;
  const dupMember = db
    .prepare(`SELECT id FROM members WHERE LOWER(member_code) = LOWER(?) AND id != ?`)
    .get(nextIdRaw, userRow.member_id || '') as any;

  if (dupUser || dupMember) {
    res.status(409).json({
      error: `Login ID "${nextIdRaw}" is already taken by another Member or Admin. Please choose a different easy Login ID.`,
    });
    return;
  }

  // Also ensure Owner Unique ID doesn't collide with another committee's ownerUniqueId
  if (isOwnerRole(userRow.role)) {
    const existingOwnerCommittee = getCommitteeByOwnerUniqueId(nextIdRaw);
    if (existingOwnerCommittee && existingOwnerCommittee.committeeId !== req.user!.committeeId) {
      res.status(409).json({
        error: `Login ID "${nextIdRaw}" is already registered to another Committee Owner. Please choose a different Login ID.`,
      });
      return;
    }
  }

  // Atomically update Login ID while keeping user.id, member.id, contributions & transactions 100% unchanged!
  db.prepare(`UPDATE users SET username = ? WHERE id = ?`).run(nextIdRaw, userRow.id);

  if (userRow.member_id) {
    db.prepare(`UPDATE members SET member_code = ? WHERE id = ?`).run(nextIdRaw, userRow.member_id);
  }

  let updatedCommittee = req.committee || null;
  if (isOwnerRole(userRow.role) && req.committee) {
    if (String(req.committee.ownerUniqueId || '').trim().toLowerCase() === oldUsername.toLowerCase()) {
      updatedCommittee = updateCommitteeProfileInRegistry(req.committee.committeeId, {
        ownerUniqueId: nextIdRaw,
      });
    }
  }

  syncUserLoginDirectory(
    req.user!.committeeId,
    userRow.id,
    nextIdRaw,
    userRow.firebase_email || '',
    userRow.role,
    userRow.phone || ''
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'USER_LOGIN_ID_CHANGED',
    entityType: 'users',
    entityId: userRow.id,
    beforeData: { username: oldUsername, memberId: userRow.member_id || null, role: userRow.role },
    afterData: { username: nextIdRaw, memberId: userRow.member_id || null, role: userRow.role },
    reason: `${req.user!.fullName} (${req.user!.role}) updated their own Easy Login ID while preserving account UID and financial history`,
  });

  broadcastUpdate('members');
  const updatedUser = {
    ...req.user!,
    username: nextIdRaw,
  };
  res.json({
    ok: true,
    oldUsername,
    username: nextIdRaw,
    memberId: userRow.member_id || null,
    user: updatedUser,
    committee: updatedCommittee ? serializeCommitteePublic(updatedCommittee) : undefined,
    message: `Login ID changed to "${nextIdRaw}" successfully. All previous financial history is preserved.`,
  });
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  db.prepare(`DELETE FROM sessions WHERE token = ?`).run(req.user!.token);
  revokeGlobalSession(req.user!.token);
  db.prepare(
    `INSERT INTO login_activity (id, user_id, username, full_name, role, status, ip, user_agent, timestamp)
     VALUES (?, ?, ?, ?, ?, 'logout', ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    req.user!.id,
    req.user!.username,
    req.user!.fullName,
    req.user!.role,
    String(req.socket.remoteAddress || ''),
    String(req.headers['user-agent'] || '').slice(0, 180),
    new Date().toISOString()
  );
  res.json({ ok: true });
});

app.post('/api/auth/2fa', requireAuth, requireAdmin, (req, res) => {
  const { enabled } = req.body || {};
  db.prepare(`UPDATE users SET two_factor_enabled = ? WHERE id = ?`).run(enabled ? 1 : 0, req.user!.id);
  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: enabled ? 'ADMIN_2FA_ENABLED' : 'ADMIN_2FA_DISABLED',
    entityType: 'user',
    entityId: req.user!.id,
    afterData: { twoFactorEnabled: Boolean(enabled) },
    reason: 'Administrator security setting updated',
  });
  res.json({ ok: true, twoFactorEnabled: Boolean(enabled) });
});

app.get('/api/security/activity', requireAuth, (req, res) => {
  const isAdmin = isAdminRole(req.user!.role);
  const logs = isAdmin
    ? db.prepare(`SELECT * FROM login_activity ORDER BY timestamp DESC LIMIT 60`).all()
    : db
        .prepare(`SELECT * FROM login_activity WHERE user_id = ? ORDER BY timestamp DESC LIMIT 20`)
        .all(req.user!.id);

  const sessions = db
    .prepare(
      `SELECT s.token, s.created_at, s.expires_at, s.ip, s.user_agent, u.username, u.full_name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE ${isAdmin ? '1=1' : 's.user_id = ?'}
       ORDER BY s.created_at DESC`
    )
    .all(...(isAdmin ? [] : [req.user!.id])) as Array<any>;

  const admins = db
    .prepare(`SELECT id, username, full_name, role, phone, two_factor_enabled, is_active FROM users WHERE role IN ('owner', 'admin_main', 'admin_secondary', 'committee_admin')`)
    .all() as Array<any>;

  res.json({
    loginActivity: (logs as Array<any>).map((l) => ({
      id: l.id,
      userId: l.user_id,
      username: l.username,
      fullName: l.full_name,
      role: l.role,
      status: l.status,
      ip: l.ip,
      userAgent: l.user_agent,
      timestamp: l.timestamp,
    })),
    activeSessions: sessions.map((s) => ({
      tokenPreview: `${s.token.slice(0, 8)}...`,
      isCurrent: s.token === req.user!.token,
      username: s.username,
      fullName: s.full_name,
      role: s.role,
      ip: s.ip,
      userAgent: s.user_agent,
      createdAt: s.created_at,
      expiresAt: s.expires_at,
    })),
    admins: admins.map((a) => ({
      id: a.id,
      username: a.username,
      fullName: a.full_name,
      role: a.role,
      phone: a.phone,
      twoFactorEnabled: Boolean(a.two_factor_enabled),
      isActive: Boolean(a.is_active),
    })),
    backups: isAdmin ? listBackups() : [],
  });
});

// ---------- DASHBOARD SUMMARY ----------
app.get('/api/dashboard', requireAuth, (req, res) => {
  const curMonth = getCurrentMonthKey();
  const funds = computeFunds();
  const banks = computeBankAccounts();
  const cashBalance = computeCashBalance();
  const reconciliation = computeDoubleEntryTrialBalance();
  const settings = getAppSettings();
  const maskPhones = !isAdminRole(req.user!.role) && settings.hideMemberPhonesForMembers;
  const members = computeMembers(maskPhones);
  const staff = computeStaffSalaries();

  const totalBankBalance = banks.reduce((sum, b) => sum + b.currentBalance, 0);
  const totalBalance = totalBankBalance + cashBalance;

  const approvedTxns = db
    .prepare(`SELECT * FROM transactions WHERE status = 'approved'`)
    .all() as Array<any>;

  const monthlyIncome = approvedTxns
    .filter((t) => t.month_key === curMonth && t.type === 'income')
    .reduce((s, t) => s + Number(t.amount), 0);

  const monthlyExpense = approvedTxns
    .filter((t) => t.month_key === curMonth && t.type === 'expense')
    .reduce((s, t) => s + Number(t.amount), 0);

  const monthlyContributionsReceived = approvedTxns
    .filter((t) => t.month_key === curMonth && t.type === 'income' && t.member_id)
    .reduce((s, t) => s + Number(t.amount), 0);

  const totalContributionsReceived = members.reduce((s, m) => s + m.totalPaid, 0);
  const totalOutstandingContributions = members.reduce((s, m) => s + m.outstandingAmount, 0);
  const outstandingMemberCount = members.filter((m) => m.outstandingAmount > 0 && m.status === 'active').length;
  const totalPendingSalaries = staff.reduce((s, st) => s + st.totalPending, 0);

  const fundBal = (id: string) => funds.find((f) => f.id === id)?.currentBalance || 0;

  const pendingApprovalsCount = (
    db.prepare(`SELECT COUNT(*) as c FROM approvals WHERE status = 'pending'`).get() as { c: number }
  ).c;

  const pendingVerificationsCount = (
    db.prepare(`SELECT COUNT(*) as c FROM payment_submissions WHERE status = 'pending_verification'`).get() as { c: number }
  ).c;

  const monthlyChart = [];
  for (let i = 5; i >= 0; i--) {
    const mk = shiftMonthKey(curMonth, -i);
    const inc = approvedTxns
      .filter((t) => t.month_key === mk && t.type === 'income')
      .reduce((s, t) => s + Number(t.amount), 0);
    const exp = approvedTxns
      .filter((t) => t.month_key === mk && t.type === 'expense')
      .reduce((s, t) => s + Number(t.amount), 0);
    const d = new Date(`${mk}-01T00:00:00Z`);
    const label = d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
    monthlyChart.push({ monthKey: mk, label, income: inc, expense: exp });
  }

  const leadership = resolveCommitteeLeadership();

  res.json({
    summary: {
      totalBankBalance,
      totalCashBalance: cashBalance,
      totalBalance,
      monthlyIncome,
      monthlyExpense,
      monthlyContributionsReceived,
      totalContributionsReceived,
      totalOutstandingContributions,
      outstandingMemberCount,
      totalPendingSalaries,
      masjidBalance: fundBal('masjid_general'),
      madrasaBalance: fundBal('madrasa_general'),
      ramadanBalance: fundBal('ramadan'),
      zakatBalance: fundBal('zakat'),
      fitraBalance: fundBal('fitra'),
      sadqaBalance: fundBal('sadqa'),
      rabiUlAwwalBalance: fundBal('rabi_ul_awwal'),
      jumaBalance: fundBal('juma'),
      pendingApprovalsCount,
      pendingVerificationsCount,
      monthlyChart,
      currentMonthKey: curMonth,
      reconciliation,
      leadership,
    },
    funds,
    settings,
    leadership,
  });
});

// ---------- FUNDS & DOUBLE-ENTRY RECONCILIATION ----------
app.get('/api/funds', requireAuth, (_req, res) => {
  res.json({
    funds: computeFunds(),
    reconciliation: computeDoubleEntryTrialBalance(),
  });
});

app.post('/api/funds', requireAuth, requireAdmin, (req, res) => {
  const {
    code,
    nameEn,
    nameHi,
    nameUr,
    description,
    scope,
    isRestricted,
    restrictedRule,
    openingBalance,
    clientRecordId,
  } = req.body || {};
  const cleanNameEn = String(nameEn || '').trim().slice(0, 120);
  if (!cleanNameEn) {
    res.status(400).json({ error: 'Fund name (English) is required.' });
    return;
  }
  const hasExplicitCode = typeof code === 'string' && code.trim().length > 0;
  let cleanCode = String(hasExplicitCode ? code : cleanNameEn)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '')
    .slice(0, 24);
  if (!cleanCode || cleanCode.length < 2) {
    cleanCode = `FUND_${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  }
  const existingCode = db.prepare(`SELECT id FROM funds WHERE UPPER(code) = ?`).get(cleanCode);
  if (existingCode) {
    if (hasExplicitCode) {
      res.status(409).json({ error: `Fund code "${cleanCode}" already exists. Please choose a unique code.` });
      return;
    }
    cleanCode = `${cleanCode.slice(0, 18)}_${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
  }

  const validScope = ['masjid', 'madrasa', 'restricted', 'general'].includes(scope) ? scope : 'general';
  const requestedId =
    typeof clientRecordId === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(clientRecordId.trim())
      ? clientRecordId.trim()
      : '';
  const idAlreadyExists = requestedId
    ? Boolean(db.prepare(`SELECT id FROM funds WHERE id = ?`).get(requestedId))
    : false;
  const id =
    requestedId && !idAlreadyExists
      ? requestedId
      : `fund_${cleanCode.toLowerCase()}_${crypto.randomUUID().slice(0, 4)}`;
  const maxOrderRow = db.prepare(`SELECT COALESCE(MAX(sort_order), 10) as m FROM funds`).get() as { m: number };
  const cleanDesc = String(description || restrictedRule || '').trim().slice(0, 400);
  const cleanRule = String(restrictedRule || cleanDesc).trim().slice(0, 300);
  const openingBal =
    openingBalance !== undefined && openingBalance !== '' && Number.isFinite(Number(openingBalance))
      ? Number(openingBalance)
      : 0;

  db.prepare(
    `INSERT INTO funds (id, code, name_en, name_hi, name_ur, description, scope, is_restricted, restricted_rule, opening_balance, sort_order, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  ).run(
    id,
    cleanCode,
    cleanNameEn,
    String(nameHi || cleanNameEn).trim().slice(0, 120),
    String(nameUr || cleanNameEn).trim().slice(0, 120),
    cleanDesc,
    validScope,
    isRestricted ? 1 : 0,
    cleanRule,
    openingBal,
    Number(maxOrderRow.m) + 1
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'FUND_CREATED',
    entityType: 'funds',
    entityId: id,
    afterData: {
      id,
      code: cleanCode,
      nameEn: cleanNameEn,
      scope: validScope,
      isRestricted: Boolean(isRestricted),
      description: cleanDesc,
      openingBalance: openingBal,
      isActive: true,
    },
    reason: 'New virtual fund ledger created',
  });

  broadcastUpdate('funds');
  const allFunds = computeFunds();
  res.status(201).json({
    ok: true,
    id,
    code: cleanCode,
    fund: allFunds.find((f) => f.id === id) || null,
    funds: allFunds,
  });
});

app.put('/api/funds/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  let existing = db.prepare(`SELECT * FROM funds WHERE id = ?`).get(id) as any;
  const {
    code,
    nameEn,
    nameHi,
    nameUr,
    description,
    scope,
    isRestricted,
    restrictedRule,
    openingBalance,
    isActive,
    reason,
    fundFallback,
  } = req.body || {};

  // Auto-upsert from Firestore fallback if Render SQLite cache reset before editing a custom fund
  if (!existing && (fundFallback || nameEn)) {
    const fb = fundFallback && typeof fundFallback === 'object' ? fundFallback : {};
    const fallbackNameEn = String(nameEn || fb.nameEn || 'Fund').trim().slice(0, 120);
    const fallbackCode = String(code || fb.code || id)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '')
      .slice(0, 24) || `FUND_${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
    const fallbackScope = ['masjid', 'madrasa', 'restricted', 'general'].includes(scope || fb.scope)
      ? scope || fb.scope
      : 'general';
    const maxOrderRow = db.prepare(`SELECT COALESCE(MAX(sort_order), 10) as m FROM funds`).get() as { m: number };
    db.prepare(
      `INSERT OR IGNORE INTO funds (id, code, name_en, name_hi, name_ur, description, scope, is_restricted, restricted_rule, opening_balance, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      fallbackCode,
      fallbackNameEn,
      String(nameHi ?? fb.nameHi ?? fallbackNameEn).trim().slice(0, 120),
      String(nameUr ?? fb.nameUr ?? fallbackNameEn).trim().slice(0, 120),
      String(description ?? fb.description ?? '').trim().slice(0, 400),
      fallbackScope,
      (isRestricted !== undefined ? isRestricted : fb.isRestricted) ? 1 : 0,
      String(restrictedRule ?? fb.restrictedRule ?? description ?? fb.description ?? '').trim().slice(0, 300),
      Number.isFinite(Number(openingBalance ?? fb.openingBalance)) ? Number(openingBalance ?? fb.openingBalance) : 0,
      Number(maxOrderRow.m) + 1,
      (isActive !== undefined ? isActive : fb.isActive) === false ? 0 : 1
    );
    existing = db.prepare(`SELECT * FROM funds WHERE id = ?`).get(id) as any;
  }

  if (!existing) {
    res.status(404).json({ error: 'Fund ledger not found.' });
    return;
  }

  const nextNameEn = nameEn !== undefined ? String(nameEn).trim().slice(0, 120) : existing.name_en;
  if (!nextNameEn) {
    res.status(400).json({ error: 'Fund name cannot be empty.' });
    return;
  }

  let nextCode = existing.code;
  if (code !== undefined && String(code).trim()) {
    const cleanCode = String(code)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '')
      .slice(0, 24);
    if (cleanCode.length >= 2 && cleanCode !== String(existing.code).toUpperCase()) {
      const codeConflict = db.prepare(`SELECT id FROM funds WHERE UPPER(code) = ? AND id != ?`).get(cleanCode, id);
      if (codeConflict) {
        res.status(409).json({ error: `Fund code "${cleanCode}" is already used by another fund.` });
        return;
      }
      nextCode = cleanCode;
    }
  }

  const nextNameHi = nameHi !== undefined ? String(nameHi).trim().slice(0, 120) : existing.name_hi;
  const nextNameUr = nameUr !== undefined ? String(nameUr).trim().slice(0, 120) : existing.name_ur;
  const nextDesc = description !== undefined ? String(description).trim().slice(0, 400) : existing.description || existing.restricted_rule || '';
  const nextRule =
    restrictedRule !== undefined
      ? String(restrictedRule).trim().slice(0, 300)
      : description !== undefined && !existing.is_restricted
      ? nextDesc.slice(0, 300)
      : existing.restricted_rule;
  const nextScope = scope && ['masjid', 'madrasa', 'restricted', 'general'].includes(scope) ? scope : existing.scope;
  const nextRestricted = isRestricted !== undefined ? (isRestricted ? 1 : 0) : existing.is_restricted;
  const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : existing.is_active ?? 1;
  const nextOpeningBalance =
    openingBalance !== undefined && openingBalance !== '' && Number.isFinite(Number(openingBalance))
      ? Number(openingBalance)
      : Number(existing.opening_balance || 0);

  db.prepare(
    `UPDATE funds
     SET code = ?, name_en = ?, name_hi = ?, name_ur = ?, description = ?, scope = ?, is_restricted = ?, restricted_rule = ?, opening_balance = ?, is_active = ?
     WHERE id = ?`
  ).run(
    nextCode,
    nextNameEn,
    nextNameHi,
    nextNameUr,
    nextDesc,
    nextScope,
    nextRestricted,
    nextRule,
    nextOpeningBalance,
    nextActive,
    id
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: nextActive !== (existing.is_active ?? 1) ? (nextActive ? 'FUND_ACTIVATED' : 'FUND_DEACTIVATED') : 'FUND_UPDATED',
    entityType: 'funds',
    entityId: id,
    beforeData: {
      code: existing.code,
      nameEn: existing.name_en,
      description: existing.description || existing.restricted_rule,
      openingBalance: Number(existing.opening_balance || 0),
      isRestricted: Boolean(existing.is_restricted),
      isActive: Boolean(existing.is_active ?? 1),
    },
    afterData: {
      code: nextCode,
      nameEn: nextNameEn,
      description: nextDesc,
      openingBalance: nextOpeningBalance,
      isRestricted: Boolean(nextRestricted),
      isActive: Boolean(nextActive),
    },
    reason: String(reason || 'Fund details, amount, or status updated').slice(0, 400),
  });

  broadcastUpdate('funds');
  const allFunds = computeFunds();
  res.json({
    ok: true,
    fund: allFunds.find((f) => f.id === id) || null,
    funds: allFunds,
  });
});

app.delete('/api/funds/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const existing = db.prepare(`SELECT * FROM funds WHERE id = ?`).get(id) as any;
  if (!existing) {
    broadcastUpdate('funds');
    res.json({
      ok: true,
      id,
      deletedFundId: id,
      mode: 'deleted',
      syncedFromCacheReset: true,
      funds: computeFunds(),
    });
    return;
  }

  const txnCount = Number(
    (
      db
        .prepare(`SELECT COUNT(*) as c FROM transactions WHERE fund_id = ? OR target_fund_id = ?`)
        .get(id, id) as { c: number } | undefined
    )?.c || 0
  );
  const staffCount = Number(
    (db.prepare(`SELECT COUNT(*) as c FROM staff WHERE fund_id = ?`).get(id) as { c: number } | undefined)?.c || 0
  );
  const subCount = Number(
    (
      db
        .prepare(`SELECT COUNT(*) as c FROM payment_submissions WHERE fund_id = ?`)
        .get(id) as { c: number } | undefined
    )?.c || 0
  );

  if (txnCount > 0 || staffCount > 0 || subCount > 0) {
    const linkedTotal = txnCount + staffCount + subCount;
    res.status(409).json({
      error: `Cannot delete "${existing.name_en}" because it has ${linkedTotal} linked financial record(s). To protect financial history, deactivate it instead or remove linked entries first.`,
    });
    return;
  }

  db.prepare(`DELETE FROM funds WHERE id = ?`).run(id);

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'FUND_DELETED',
    entityType: 'funds',
    entityId: id,
    beforeData: {
      id: existing.id,
      code: existing.code,
      nameEn: existing.name_en,
      description: existing.description || existing.restricted_rule,
      openingBalance: Number(existing.opening_balance || 0),
    },
    afterData: null,
    reason: 'Fund permanently deleted (no linked financial transactions)',
  });

  broadcastUpdate('funds');
  res.json({
    ok: true,
    id,
    deletedFundId: id,
    mode: 'deleted',
    funds: computeFunds(),
  });
});

app.get('/api/accounting/reconciliation', requireAuth, (_req, res) => {
  const recentLines = db
    .prepare(`SELECT * FROM double_entry_lines ORDER BY created_at DESC LIMIT 80`)
    .all();
  res.json({
    reconciliation: computeDoubleEntryTrialBalance(),
    recentJournalLines: recentLines,
  });
});

// ---------- ADMIN CONTROL PANEL OVERVIEW & ROLE MANAGEMENT (STRICT ADMIN-ONLY) ----------
app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
  const curMonth = getCurrentMonthKey();
  const members = computeMembers(false);
  const funds = computeFunds();
  const banks = computeBankAccounts();
  const cashBalance = computeCashBalance();
  const reconciliation = computeDoubleEntryTrialBalance();

  const allApproved = db
    .prepare(`SELECT type, amount, month_key FROM transactions WHERE status = 'approved'`)
    .all() as Array<{ type: string; amount: number; month_key: string }>;

  let totalIncome = 0;
  let totalExpenses = 0;
  let monthlyCollection = 0;
  let monthlyExpenses = 0;
  for (const t of allApproved) {
    const amt = Number(t.amount);
    if (t.type === 'income') {
      totalIncome += amt;
      if (t.month_key === curMonth) monthlyCollection += amt;
    } else if (t.type === 'expense') {
      totalExpenses += amt;
      if (t.month_key === curMonth) monthlyExpenses += amt;
    }
  }

  const pendingApprovals = db
    .prepare(`SELECT COUNT(*) as c, COALESCE(SUM(amount), 0) as total FROM transactions WHERE status = 'pending_approval'`)
    .get() as { c: number; total: number };

  const pendingSubs = db
    .prepare(`SELECT COUNT(*) as c, COALESCE(SUM(amount), 0) as total FROM payment_submissions WHERE status = 'pending_verification'`)
    .get() as { c: number; total: number };

  const adminUsers = db
    .prepare(`SELECT id, username, full_name, role, member_id, phone, two_factor_enabled, is_active, created_at FROM users WHERE role IN ('admin_main', 'admin_secondary') ORDER BY role ASC`)
    .all() as Array<any>;

  const activeMembers = members.filter((m) => m.status === 'active').length;
  const inactiveMembers = members.filter((m) => m.status === 'inactive').length;
  const totalOutstandingDues = members.reduce((s, m) => s + m.outstandingAmount, 0);

  res.json({
    overview: {
      currentMonthKey: curMonth,
      totalMembers: members.length,
      activeMembers,
      inactiveMembers,
      totalIncome,
      totalExpenses,
      availableBalance: banks.reduce((s, b) => s + b.currentBalance, 0) + cashBalance,
      bankBalance: banks.reduce((s, b) => s + b.currentBalance, 0),
      cashBalance,
      monthlyCollection,
      monthlyExpenses,
      pendingPaymentsCount: Number(pendingSubs.c || 0),
      pendingPaymentsAmount: Number(pendingSubs.total || 0),
      totalOutstandingDues,
      pendingApprovalsCount: Number(pendingApprovals.c || 0),
      pendingApprovalsAmount: Number(pendingApprovals.total || 0),
      fundWiseBalances: funds,
      authorizedAdminsCount: adminUsers.length,
      maxAdminsAllowed: 2,
      reconciliation,
    },
  });
});

app.get('/api/admin/roles', requireAuth, requireAdmin, (_req, res) => {
  const admins = db
    .prepare(
      `SELECT id, username, full_name, role, member_id, phone, firebase_email, two_factor_enabled, is_active, created_at
       FROM users
       WHERE role IN ('admin_main', 'admin_secondary', 'committee_admin')
       ORDER BY CASE WHEN role = 'admin_main' THEN 1 WHEN role = 'admin_secondary' THEN 2 ELSE 3 END ASC`
    )
    .all() as Array<any>;

  const memberUsers = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.role, u.member_id, u.phone, u.is_active, u.created_at, m.status as member_status
       FROM users u
       LEFT JOIN members m ON m.id = u.member_id
       WHERE u.role = 'member'
       ORDER BY u.username ASC`
    )
    .all() as Array<any>;

  res.json({
    admins: admins.map((a) => ({
      id: a.id,
      username: a.username,
      fullName: a.full_name,
      role: a.role,
      memberId: a.member_id,
      phone: a.phone,
      firebaseEmail: a.firebase_email || '',
      twoFactorEnabled: Boolean(a.two_factor_enabled),
      isActive: Boolean(a.is_active),
      createdAt: a.created_at,
    })),
    memberAccounts: memberUsers.map((u) => ({
      id: u.id,
      username: u.username,
      fullName: u.full_name,
      role: u.role,
      memberId: u.member_id,
      phone: u.phone,
      isActive: Boolean(u.is_active),
      memberStatus: u.member_status || 'active',
      createdAt: u.created_at,
    })),
    maxAdmins: 20,
    canAddSecondaryAdmin: admins.length < 20,
  });
});

app.post('/api/admin/roles/promote', requireAuth, requireOwner, (req, res) => {
  const { userId, memberId, reason, targetRole } = req.body || {};

  let targetUser = userId
    ? (db.prepare(`SELECT * FROM users WHERE id = ?`).get(String(userId)) as any)
    : memberId
    ? (db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(String(memberId)) as any)
    : null;

  // If member exists in members table (e.g. synced from Firestore) without a local users login row yet,
  // auto-provision the linked user record cleanly so promotion never fails with 404.
  if (!targetUser && memberId) {
    const memberRow = db.prepare(`SELECT * FROM members WHERE id = ?`).get(String(memberId)) as any;
    if (memberRow) {
      const existingByCode = db
        .prepare(`SELECT * FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1`)
        .get(String(memberRow.member_code || '')) as any;
      if (existingByCode && existingByCode.role !== 'owner') {
        if (!existingByCode.member_id) {
          db.prepare(`UPDATE users SET member_id = ? WHERE id = ?`).run(memberRow.id, existingByCode.id);
        }
        targetUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(existingByCode.id) as any;
      } else {
        const newUserId = `usr_${crypto.randomBytes(6).toString('hex')}`;
        let baseUsername = String(memberRow.member_code || `M-${memberRow.id.slice(-4)}`)
          .trim()
          .replace(/[^a-zA-Z0-9._@-]/g, '')
          .slice(0, 40);
        if (baseUsername.length < 3) baseUsername = `mem_${crypto.randomBytes(3).toString('hex')}`;
        if (db.prepare(`SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)`).get(baseUsername)) {
          baseUsername = `${baseUsername.slice(0, 32)}_${crypto.randomBytes(2).toString('hex')}`;
        }
        const passHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
        const now = new Date().toISOString();
        const isActive = memberRow.status === 'inactive' ? 0 : 1;
        db.prepare(
          `INSERT INTO users (
             id, username, password_hash, full_name, role, member_id, phone,
             two_factor_enabled, two_factor_secret, is_active, account_status,
             firebase_email, permissions_json, owner_pin_hash, credentials_claimed, joining_date, village, created_at
           ) VALUES (?, ?, ?, ?, 'member', ?, ?, 0, '123456', ?, ?, '', ?, '', 1, ?, ?, ?)`
        ).run(
          newUserId,
          baseUsername,
          passHash,
          String(memberRow.full_name || 'Member').slice(0, 120),
          memberRow.id,
          String(memberRow.phone || '').slice(0, 24),
          isActive,
          isActive ? 'active' : 'inactive',
          JSON.stringify(parseAdminPermissions(undefined, 'member')),
          String(memberRow.joining_date || getTodayISO()),
          String(memberRow.village || '').slice(0, 160),
          now
        );
        targetUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(newUserId) as any;
      }
    }
  }

  if (!targetUser) {
    res.status(404).json({ error: 'Selected member account was not found in your committee.' });
    return;
  }
  if (targetUser.role === 'owner') {
    res.status(403).json({ error: 'Forbidden: Committee Owner account cannot be modified here.' });
    return;
  }
  if (targetUser.id === req.user!.id) {
    res.status(403).json({ error: 'Forbidden: You cannot promote or change your own role.' });
    return;
  }
  if (targetUser.role !== 'member') {
    res.status(400).json({ error: 'Only an active Member can be promoted to Admin. Admins cannot modify other Admins.' });
    return;
  }
  const targetStatus = String(targetUser.account_status || (targetUser.is_active ? 'active' : 'inactive'));
  if (!targetUser.is_active || targetStatus !== 'active') {
    res.status(400).json({ error: 'Cannot promote an inactive or suspended member to Administrator.' });
    return;
  }

  // Admin can ONLY promote Member -> committee_admin; Owner may choose committee_admin or admin_secondary (never owner)
  let nextRole: UserRoleType = 'committee_admin';
  if (targetRole !== undefined) {
    const cleanTarget = String(targetRole).trim();
    if (cleanTarget === 'owner') {
      res.status(403).json({ error: 'Forbidden: Nobody can promote any user to Owner.' });
      return;
    }
    if (isOwnerRole(req.user!.role) && ['committee_admin', 'admin_secondary', 'admin_main'].includes(cleanTarget)) {
      nextRole = cleanTarget as UserRoleType;
    } else if (!isOwnerRole(req.user!.role) && cleanTarget !== 'committee_admin') {
      res.status(403).json({ error: 'Forbidden: Admins can only promote a Member to Committee Admin.' });
      return;
    }
  }

  const defaultPerms = JSON.stringify(DEFAULT_ADMIN_PERMISSIONS);
  db.prepare(
    `UPDATE users SET role = ?, is_active = 1, account_status = 'active', permissions_json = ? WHERE id = ?`
  ).run(nextRole, defaultPerms, targetUser.id);

  // Force target user to re-authenticate with updated Admin permissions & update login directory
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(targetUser.id);
  revokeCommitteeUserSessions(req.user!.committeeId, targetUser.id);
  syncUserLoginDirectory(
    req.user!.committeeId,
    targetUser.id,
    targetUser.username,
    targetUser.firebase_email || '',
    nextRole,
    targetUser.phone || ''
  );

  const cleanReason = String(
    reason || `Promoted ${targetUser.full_name} (${targetUser.username}) from Member to Admin by ${req.user!.fullName}`
  ).slice(0, 400);

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'ADMIN_ROLE_PROMOTED',
    entityType: 'users',
    entityId: targetUser.id,
    beforeData: { username: targetUser.username, fullName: targetUser.full_name, role: 'member' },
    afterData: {
      username: targetUser.username,
      fullName: targetUser.full_name,
      role: nextRole,
      promotedByRole: req.user!.role,
    },
    reason: cleanReason,
  });

  // Notify Committee Owner immediately so Owner can review or revoke any promotion
  addNotification({
    type: 'role_promotion',
    title: 'Member Promoted to Admin — Owner Review',
    message: `${targetUser.full_name} (${targetUser.username}) was promoted from Member to Admin by ${req.user!.fullName} (${req.user!.role}). Reason: ${cleanReason}`,
    targetRole: 'admin',
  });

  const updatedPromotedUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetUser.id) as any;
  broadcastUpdate('all');
  res.json({
    ok: true,
    userId: targetUser.id,
    memberId: updatedPromotedUser?.member_id || targetUser.member_id || null,
    username: targetUser.username,
    fullName: targetUser.full_name,
    role: nextRole,
    account: updatedPromotedUser ? serializeUserRow(updatedPromotedUser) : null,
  });
});

app.post('/api/admin/roles/revoke', requireAuth, requireOwner, (req, res) => {
  if (!isOwnerRole(req.user!.role)) {
    res.status(403).json({
      error: 'Forbidden: Only the Committee Owner can demote an Admin or revoke Administrator privileges.',
    });
    return;
  }

  const { userId, reason } = req.body || {};
  const targetUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(String(userId || '')) as any;
  if (!targetUser) {
    res.status(404).json({ error: 'Administrator account not found in your committee.' });
    return;
  }
  if (targetUser.role === 'owner' || targetUser.id === req.user!.id) {
    res.status(403).json({ error: 'Protected Committee Owner role cannot be revoked or demoted.' });
    return;
  }
  if (!['admin_main', 'admin_secondary', 'committee_admin'].includes(targetUser.role)) {
    res.status(400).json({ error: 'Selected account is not an Administrator.' });
    return;
  }

  const prevRole = targetUser.role;
  db.prepare(`UPDATE users SET role = 'member' WHERE id = ?`).run(targetUser.id);
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(targetUser.id);
  revokeCommitteeUserSessions(req.user!.committeeId, targetUser.id);
  syncUserLoginDirectory(
    req.user!.committeeId,
    targetUser.id,
    targetUser.username,
    targetUser.firebase_email || '',
    'member',
    targetUser.phone || ''
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'ADMIN_ROLE_REVOKED',
    entityType: 'users',
    entityId: targetUser.id,
    beforeData: { username: targetUser.username, fullName: targetUser.full_name, role: prevRole },
    afterData: { username: targetUser.username, fullName: targetUser.full_name, role: 'member' },
    reason: String(reason || 'Administrator demoted to Member by Committee Owner').slice(0, 400),
  });

  const updatedRevokedUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetUser.id) as any;
  broadcastUpdate('all');
  res.json({
    ok: true,
    userId: targetUser.id,
    role: 'member',
    previousRole: prevRole,
    account: updatedRevokedUser ? serializeUserRow(updatedRevokedUser) : null,
  });
});

// ---------- MEMBERS, MONTHLY DUES & PARTIAL CONTRIBUTIONS ----------
app.get('/api/members', requireAuth, (req, res) => {
  const settings = getAppSettings();
  const isViewerAdmin = isAdminRole(req.user!.role);
  const maskPhones = !isViewerAdmin && settings.hideMemberPhonesForMembers;
  const computed = computeMembers(maskPhones);

  // Attach linked userId & current role so Owners/Admins can view Individual Profiles or Promote to Admin
  const userRows = db
    .prepare(
      `SELECT id, member_id, role, account_status, profile_photo_url, profile_photo_storage_path
       FROM users WHERE member_id IS NOT NULL`
    )
    .all() as Array<any>;
  const userByMemberId = new Map<string, any>();
  for (const u of userRows) {
    userByMemberId.set(u.member_id, u);
  }

  const members = computed.map((m) => {
    const linked = userByMemberId.get(m.id);
    const isSelfMember = Boolean(req.user!.memberId && m.id === req.user!.memberId);
    const resolvedPhotoUrl = m.profilePhotoUrl || linked?.profile_photo_url || '';
    const resolvedPhotoPath = m.profilePhotoStoragePath || linked?.profile_photo_storage_path || '';

    // Privacy isolation: regular Members can see the committee directory and their OWN full financials,
    // but NEVER another Member's private mobile number or personal financial history!
    if (!isViewerAdmin && !isSelfMember) {
      return {
        ...m,
        userId: linked?.id || null,
        userRole: linked?.role || 'member',
        profilePhotoUrl: resolvedPhotoUrl,
        profilePhotoStoragePath: resolvedPhotoPath,
        phone: '',
        monthlyAmount: 0,
        totalExpected: 0,
        totalPaid: 0,
        outstandingAmount: 0,
        pendingMonthsCount: 0,
        pendingMonths: [],
        pendingSince: null,
        monthHistory: [],
        isPrivateRedacted: true,
      };
    }

    return {
      ...m,
      userId: linked?.id || null,
      userRole: linked?.role || 'member',
      profilePhotoUrl: resolvedPhotoUrl,
      profilePhotoStoragePath: resolvedPhotoPath,
      isPrivateRedacted: false,
    };
  });

  res.json({ members });
});

app.post('/api/contributions/generate', requireAuth, requireAdmin, (req, res) => {
  const { monthKey } = req.body || {};
  const target = monthKey && /^\d{4}-\d{2}$/.test(monthKey) ? monthKey : getCurrentMonthKey();
  const result = syncContributionsDuesForAllMembers(target);
  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'MONTHLY_DUES_GENERATED',
    entityType: 'contributions',
    entityId: target,
    afterData: { monthKey: target, generatedCount: result.generatedCount },
    reason: 'Automatic monthly dues check & generation (duplicates prevented)',
  });
  broadcastUpdate('members');
  res.json({ ok: true, monthKey: target, generatedCount: result.generatedCount });
});

app.post('/api/members', requireAuth, requirePermission('canManageMembers'), (req, res) => {
  const {
    fullName,
    phone,
    village,
    monthlyAmount,
    contributionFrequency,
    contributionPeriodMonths,
    joiningDate,
    password,
    memberCode: requestedCode,
  } = req.body || {};
  if (!fullName || !phone || !village) {
    res.status(400).json({ error: 'Full name, mobile number, and village/address are required.' });
    return;
  }

  let memberCode = '';
  if (requestedCode && String(requestedCode).trim()) {
    const cleanReqCode = String(requestedCode).trim();
    if (!/^[a-zA-Z0-9._-]{2,24}$/.test(cleanReqCode)) {
      res.status(400).json({ error: 'Easy Login ID must be 2–24 characters (letters, numbers, ., -, _).' });
      return;
    }
    const dupMember = db.prepare(`SELECT 1 FROM members WHERE LOWER(member_code) = LOWER(?)`).get(cleanReqCode);
    const dupUser = db.prepare(`SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)`).get(cleanReqCode);
    if (dupMember || dupUser) {
      res.status(409).json({ error: `Login ID "${cleanReqCode}" is already in use. Please enter a unique Easy Login ID.` });
      return;
    }
    memberCode = cleanReqCode;
  } else {
    const countRow = db.prepare(`SELECT COUNT(*) as c FROM members`).get() as { c: number };
    let num = countRow.c + 1;
    memberCode = `M${String(num).padStart(3, '0')}`;
    while (
      db.prepare(`SELECT 1 FROM members WHERE member_code = ?`).get(memberCode) ||
      db.prepare(`SELECT 1 FROM users WHERE UPPER(username) = UPPER(?)`).get(memberCode)
    ) {
      num += 1;
      memberCode = `M${String(num).padStart(3, '0')}`;
    }
  }

  const cleanPassword = String(password || 'Member@123');
  if (cleanPassword.length < 6) {
    res.status(400).json({ error: 'Member password must be at least 6 characters.' });
    return;
  }

  const rawClientMemberId = typeof req.body?.clientRecordId === 'string' ? req.body.clientRecordId.trim() : '';
  const validClientMemberId =
    /^[a-zA-Z0-9_-]{6,64}$/.test(rawClientMemberId) &&
    !db.prepare(`SELECT 1 FROM members WHERE id = ?`).get(rawClientMemberId)
      ? rawClientMemberId
      : '';
  const id = validClientMemberId || `mem_${crypto.randomUUID().slice(0, 8)}`;
  const userId = `usr_${id}`;
  const amt = Number(monthlyAmount || getAppSettings().defaultMonthlyContribution || 500);
  if (!Number.isFinite(amt) || amt < 1) {
    res.status(400).json({ error: 'Monthly contribution amount must be a positive number.' });
    return;
  }
  const freqNorm = normalizeContributionFrequency(contributionFrequency, contributionPeriodMonths);
  const join = joiningDate || getTodayISO();
  const cleanName = String(fullName).trim().slice(0, 120);
  const cleanPhone = String(phone).trim().slice(0, 24);
  const cleanVillage = String(village).trim().slice(0, 160);

  db.prepare(
    `INSERT INTO members (
       id, member_code, full_name, phone, village, monthly_amount,
       contribution_frequency, contribution_period_months, joining_date, status, is_demo
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0)`
  ).run(
    id,
    memberCode,
    cleanName,
    cleanPhone,
    cleanVillage,
    amt,
    freqNorm.frequency,
    freqNorm.periodMonths,
    join
  );

  const passHash = bcrypt.hashSync(cleanPassword, 10);
  db.prepare(
    `INSERT INTO users (id, username, password_hash, full_name, role, member_id, phone, is_active, account_status, joining_date, village, created_at)
     VALUES (?, ?, ?, ?, 'member', ?, ?, 1, 'active', ?, ?, ?)`
  ).run(userId, memberCode, passHash, cleanName, id, cleanPhone, join, cleanVillage, new Date().toISOString());

  // Sync login directory immediately so member can log in inside this committee via Member ID or Mobile
  syncUserLoginDirectory(req.user!.committeeId, userId, memberCode, '', 'member', cleanPhone);

  // Immediately generate dues for the new member according to their individual monthly amount
  syncContributionsDuesForAllMembers();

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'MEMBER_CREATED',
    entityType: 'member',
    entityId: id,
    afterData: {
      userId,
      memberCode,
      fullName: cleanName,
      phone: cleanPhone,
      village: cleanVillage,
      monthlyAmount: amt,
      contributionFrequency: freqNorm.frequency,
      contributionPeriodMonths: freqNorm.periodMonths,
      joiningDate: join,
    },
    reason: 'New committee member registered with Login ID and temporary password',
  });

  broadcastUpdate('members');
  const savedMember = computeMembers(false).find((m) => m.id === id) || null;
  res.status(201).json({
    id,
    userId,
    memberCode,
    temporaryPassword: cleanPassword,
    defaultPassword: cleanPassword,
    member: savedMember,
  });
});

/**
 * Auto-upsert helper for Render ephemeral SQLite cache resets:
 * If a member exists in Firebase Firestore (loaded on the frontend, e.g. mem_c2b33592e411)
 * but local SQLite reset after Render sleep/restart, seamlessly upsert the member into SQLite
 * using the verified Firestore fallback payload so edits, access changes, and contributions NEVER 404.
 */
function ensureMemberInLocalSqlite(
  memberId: string,
  committeeId: string,
  fallback?: Record<string, any> | null
): any | null {
  const existing = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId) as any;
  if (existing) return existing;

  if (!/^[a-zA-Z0-9._-]{2,80}$/.test(memberId)) return null;
  const fb = fallback && typeof fallback === 'object' ? fallback : {};

  const rawName = String(fb.fullName || fb.memberName || fb.partyName || '').trim();
  const fullName = rawName.length >= 1 ? rawName.slice(0, 120) : `Member ${memberId.slice(-4).toUpperCase()}`;
  const phone = String(fb.phone || '').trim().slice(0, 24);
  const village = String(fb.village || '').trim().slice(0, 160);
  const rawAmt = Number(fb.monthlyAmount || fb.amountPerMonth || getAppSettings().defaultMonthlyContribution || 500);
  const monthlyAmount = Number.isFinite(rawAmt) && rawAmt >= 1 ? rawAmt : 500;
  const freqNorm = normalizeContributionFrequency(fb.contributionFrequency, fb.contributionPeriodMonths);
  const joiningDate =
    typeof fb.joiningDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fb.joiningDate)
      ? fb.joiningDate
      : getTodayISO();
  const status = fb.status === 'inactive' ? 'inactive' : 'active';
  const profilePhotoUrl = isSafePhotoOrLogoUrl(fb.profilePhotoUrl);
  const profilePhotoStoragePath = isSafeStoragePath(fb.profilePhotoStoragePath);

  let memberCode = String(fb.memberCode || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 24);
  if (!memberCode) {
    memberCode = `M-${memberId.replace(/[^a-zA-Z0-9]/g, '').slice(-5).toUpperCase() || crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  }
  if (db.prepare(`SELECT 1 FROM members WHERE UPPER(member_code) = UPPER(?)`).get(memberCode)) {
    memberCode = `M-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  db.prepare(
    `INSERT OR IGNORE INTO members (
       id, member_code, full_name, phone, village, monthly_amount,
       contribution_frequency, contribution_period_months, joining_date, status,
       profile_photo_url, profile_photo_storage_path, is_demo
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).run(
    memberId,
    memberCode,
    fullName,
    phone,
    village,
    monthlyAmount,
    freqNorm.frequency,
    freqNorm.periodMonths,
    joiningDate,
    status,
    profilePhotoUrl,
    profilePhotoStoragePath
  );

  const userId = `usr_${memberId}`;
  const existingUser = db.prepare(`SELECT 1 FROM users WHERE id = ? OR member_id = ?`).get(userId, memberId);
  if (!existingUser) {
    let loginUsername = memberCode;
    if (db.prepare(`SELECT 1 FROM users WHERE UPPER(username) = UPPER(?)`).get(loginUsername)) {
      loginUsername = `${memberCode}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    }
    const passHash = bcrypt.hashSync('Member@123', 10);
    db.prepare(
      `INSERT OR IGNORE INTO users (
         id, username, password_hash, full_name, role, member_id, phone,
         profile_photo_url, profile_photo_storage_path,
         is_active, account_status, joining_date, village, created_at
       ) VALUES (?, ?, ?, ?, 'member', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      loginUsername,
      passHash,
      fullName,
      memberId,
      phone,
      profilePhotoUrl,
      profilePhotoStoragePath,
      status === 'active' ? 1 : 0,
      status === 'active' ? 'active' : 'inactive',
      joiningDate,
      village,
      new Date().toISOString()
    );
    syncUserLoginDirectory(committeeId, userId, loginUsername, '', 'member', phone);
  } else if (profilePhotoUrl) {
    db.prepare(
      `UPDATE users
       SET profile_photo_url = CASE WHEN profile_photo_url = '' THEN ? ELSE profile_photo_url END,
           profile_photo_storage_path = CASE WHEN profile_photo_storage_path = '' THEN ? ELSE profile_photo_storage_path END
       WHERE id = ? OR member_id = ?`
    ).run(profilePhotoUrl, profilePhotoStoragePath, userId, memberId);
  }

  // Restore any historical month rows passed from Firestore so dues stay accurate
  if (Array.isArray(fb.monthHistory) && fb.monthHistory.length > 0) {
    const now = new Date().toISOString();
    const insContrib = db.prepare(
      `INSERT OR IGNORE INTO contributions (id, member_id, month_key, expected_amount, paid_amount, due_date, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const mh of fb.monthHistory) {
      const mk = String(mh?.monthKey || '');
      if (!/^\d{4}-\d{2}$/.test(mk)) continue;
      const exp = Math.max(1, Number(mh?.expected || monthlyAmount));
      const paid = Math.max(0, Number(mh?.paid || 0));
      const st = paid >= exp ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
      insContrib.run(
        `${memberId}_${mk}`,
        memberId,
        mk,
        exp,
        paid,
        `${mk}-${String(DEFAULT_REMINDER_DAY).padStart(2, '0')}`,
        st,
        now,
        now
      );
    }
  }

  syncContributionsDuesForAllMembers();
  return db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId) as any;
}

// Sync a Firestore-loaded member into local SQLite (used when opening Profile, editing, or recording contributions after Render cache reset)
app.post('/api/members/sync-from-firestore', requireAuth, requireAdmin, (req, res) => {
  const rawMember = req.body?.member && typeof req.body.member === 'object' ? req.body.member : req.body || {};
  const memberId = String(rawMember.id || req.body?.memberId || '').trim();
  if (!/^[a-zA-Z0-9._-]{2,80}$/.test(memberId)) {
    res.status(400).json({ error: 'Valid member ID is required.' });
    return;
  }
  const row = ensureMemberInLocalSqlite(memberId, req.user!.committeeId, rawMember);
  if (!row) {
    res.status(400).json({ error: 'Unable to sync member record.' });
    return;
  }
  const syncedMember = computeMembers(false).find((m) => m.id === memberId) || null;
  res.json({ ok: true, memberId, member: syncedMember });
});

// Phase 2 RBAC: Only the Committee Owner may edit member profile/amount, suspend/deactivate, or reset passwords
app.put('/api/members/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const existing = ensureMemberInLocalSqlite(id, req.user!.committeeId, req.body?.memberFallback || req.body);
  if (!existing) {
    res.status(404).json({ error: 'Member not found.' });
    return;
  }

  const {
    fullName,
    phone,
    village,
    monthlyAmount,
    contributionFrequency,
    contributionPeriodMonths,
    joiningDate,
    status,
    reason,
    resetPassword,
    memberCode: requestedMemberCode,
  } = req.body || {};
  const nextName = fullName ? String(fullName).trim().slice(0, 120) : existing.full_name;
  const nextPhone = phone ? String(phone).trim().slice(0, 24) : existing.phone;
  const nextVillage = village ? String(village).trim().slice(0, 160) : existing.village;
  const nextAmt = monthlyAmount !== undefined ? Number(monthlyAmount) : Number(existing.monthly_amount);
  const nextFreq =
    contributionFrequency !== undefined || contributionPeriodMonths !== undefined
      ? normalizeContributionFrequency(contributionFrequency, contributionPeriodMonths)
      : normalizeContributionFrequency(existing.contribution_frequency, existing.contribution_period_months);
  const nextJoin = joiningDate || existing.joining_date;
  const nextStatus = status === 'inactive' ? 'inactive' : 'active';

  const linkedUserForMember = db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(id) as any;
  const isLinkedProtectedRole = Boolean(linkedUserForMember && linkedUserForMember.role === 'owner');

  let nextMemberCode = existing.member_code;
  if (requestedMemberCode !== undefined && String(requestedMemberCode).trim()) {
    const cleanCode = String(requestedMemberCode).trim();
    if (!/^[a-zA-Z0-9._-]{2,24}$/.test(cleanCode)) {
      res.status(400).json({ error: 'Easy Login ID must be 2–24 characters (letters, numbers, ., -, _).' });
      return;
    }
    if (cleanCode.toLowerCase() !== String(existing.member_code || '').toLowerCase()) {
      const dupMem = db
        .prepare(`SELECT id FROM members WHERE LOWER(member_code) = LOWER(?) AND id != ?`)
        .get(cleanCode, id);
      const dupUsr = db
        .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?`)
        .get(cleanCode, linkedUserForMember?.id || '');
      if (dupMem || dupUsr) {
        res.status(409).json({ error: `Login ID "${cleanCode}" is already used by another account.` });
        return;
      }
      nextMemberCode = cleanCode;
    }
  }

  db.prepare(
    `UPDATE members
     SET member_code = ?, full_name = ?, phone = ?, village = ?, monthly_amount = ?,
         contribution_frequency = ?, contribution_period_months = ?, joining_date = ?, status = ?
     WHERE id = ?`
  ).run(nextMemberCode, nextName, nextPhone, nextVillage, nextAmt, nextFreq.frequency, nextFreq.periodMonths, nextJoin, nextStatus, id);

  if (linkedUserForMember && !isLinkedProtectedRole) {
    db.prepare(`UPDATE users SET username = ?, full_name = ?, phone = ?, village = ?, joining_date = ?, is_active = ?, account_status = ? WHERE id = ?`).run(
      nextMemberCode,
      nextName,
      nextPhone,
      nextVillage,
      nextJoin,
      nextStatus === 'active' ? 1 : 0,
      nextStatus === 'active' ? 'active' : 'inactive',
      linkedUserForMember.id
    );

    if (nextStatus === 'inactive') {
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUserForMember.id);
      revokeCommitteeUserSessions(req.user!.committeeId, linkedUserForMember.id);
    }

    if (resetPassword && String(resetPassword).length >= 6) {
      const newHash = bcrypt.hashSync(String(resetPassword), 10);
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, linkedUserForMember.id);
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUserForMember.id);
      revokeCommitteeUserSessions(req.user!.committeeId, linkedUserForMember.id);
    }

    syncUserLoginDirectory(
      req.user!.committeeId,
      linkedUserForMember.id,
      nextMemberCode,
      linkedUserForMember.firebase_email || '',
      linkedUserForMember.role,
      nextPhone
    );
  }

  // Update future/unpaid current-month expected amount if monthly_amount changed
  if (nextAmt !== Number(existing.monthly_amount)) {
    const curMonth = getCurrentMonthKey();
    db.prepare(
      `UPDATE contributions SET expected_amount = ?, updated_at = ? WHERE member_id = ? AND month_key >= ? AND paid_amount = 0`
    ).run(nextAmt, new Date().toISOString(), id, curMonth);
  }

  syncContributionsDuesForAllMembers();

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'MEMBER_UPDATED',
    entityType: 'member',
    entityId: id,
    beforeData: existing,
    afterData: {
      fullName: nextName,
      phone: nextPhone,
      village: nextVillage,
      monthlyAmount: nextAmt,
      contributionFrequency: nextFreq.frequency,
      contributionPeriodMonths: nextFreq.periodMonths,
      joiningDate: nextJoin,
      status: nextStatus,
      passwordReset: Boolean(resetPassword && String(resetPassword).length >= 6),
    },
    reason: reason || 'Member details updated by Committee Owner',
  });

  broadcastUpdate('members');
  const updatedMember = computeMembers(false).find((m) => m.id === id) || null;
  res.json({ ok: true, member: updatedMember });
});

// Phase 2 RBAC: Strictly Owner-only for suspending/activating member accounts or resetting passwords
app.post('/api/admin/members/:id/access', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const { isActive, resetPassword, reason } = req.body || {};
  const member = ensureMemberInLocalSqlite(id, req.user!.committeeId, req.body?.memberFallback || req.body);
  if (!member) {
    res.status(404).json({ error: 'Member not found.' });
    return;
  }

  const linkedUser = db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(id) as any;
  if (linkedUser && linkedUser.role === 'owner') {
    res.status(403).json({ error: 'Forbidden: Protected Owner account cannot be modified here.' });
    return;
  }

  const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : linkedUser ? linkedUser.is_active : 1;
  if (linkedUser) {
    db.prepare(`UPDATE users SET is_active = ?, account_status = ? WHERE id = ?`).run(
      nextActive,
      nextActive ? 'active' : 'suspended',
      linkedUser.id
    );
    if (!nextActive) {
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUser.id);
      revokeCommitteeUserSessions(req.user!.committeeId, linkedUser.id);
    }
    if (resetPassword && String(resetPassword).length >= 6) {
      const hash = bcrypt.hashSync(String(resetPassword), 10);
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hash, linkedUser.id);
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUser.id);
      revokeCommitteeUserSessions(req.user!.committeeId, linkedUser.id);
    }
  }

  db.prepare(`UPDATE members SET status = ? WHERE id = ?`).run(nextActive ? 'active' : 'inactive', id);

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: nextActive ? 'MEMBER_ACCESS_ENABLED' : 'MEMBER_ACCESS_REVOKED',
    entityType: 'member',
    entityId: id,
    beforeData: { status: member.status, loginActive: linkedUser ? Boolean(linkedUser.is_active) : false },
    afterData: { status: nextActive ? 'active' : 'inactive', loginActive: Boolean(nextActive), passwordReset: Boolean(resetPassword) },
    reason: String(reason || (nextActive ? 'Member login access enabled by Owner' : 'Member login access suspended by Owner (financial history preserved)')).slice(0, 400),
  });

  broadcastUpdate('members');
  res.json({ ok: true, isActive: Boolean(nextActive) });
});

// Phase 2 RBAC: Strictly Owner-only — Admins can NEVER delete or remove any Member or Admin!
app.delete('/api/members/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const existing = db.prepare(`SELECT * FROM members WHERE id = ?`).get(id) as any;
  if (!existing) {
    broadcastUpdate('members');
    res.json({ ok: true, mode: 'deleted', syncedFromCacheReset: true });
    return;
  }

  const linkedUser = db.prepare(`SELECT id, role FROM users WHERE member_id = ?`).get(id) as any;
  if (linkedUser && linkedUser.role === 'owner') {
    res.status(403).json({ error: 'Cannot remove the protected Committee Owner account.' });
    return;
  }

  const payCount = (db.prepare(`SELECT COUNT(*) as c FROM member_payments WHERE member_id = ?`).get(id) as { c: number }).c;
  const txnCount = (db.prepare(`SELECT COUNT(*) as c FROM transactions WHERE member_id = ?`).get(id) as { c: number }).c;
  const subCount = (db.prepare(`SELECT COUNT(*) as c FROM payment_submissions WHERE member_id = ?`).get(id) as { c: number }).c;
  const paidContribCount = (
    db.prepare(`SELECT COUNT(*) as c FROM contributions WHERE member_id = ? AND paid_amount > 0`).get(id) as { c: number }
  ).c;

  if (payCount > 0 || txnCount > 0 || subCount > 0 || paidContribCount > 0) {
    db.prepare(`UPDATE members SET status = 'inactive' WHERE id = ?`).run(id);
    if (linkedUser) {
      db.prepare(`UPDATE users SET is_active = 0, account_status = 'inactive' WHERE id = ?`).run(linkedUser.id);
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUser.id);
      revokeCommitteeUserSessions(req.user!.committeeId, linkedUser.id);
    }
    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'MEMBER_DEACTIVATED',
      entityType: 'member',
      entityId: id,
      beforeData: existing,
      afterData: { status: 'inactive', loginRevoked: true, preservedRecords: payCount + txnCount + subCount },
      reason: 'Owner revoked access & deactivated member to preserve permanent financial history',
    });
    broadcastUpdate('members');
    res.json({ ok: true, mode: 'deactivated_history_preserved' });
    return;
  } else {
    if (linkedUser) {
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUser.id);
      revokeCommitteeUserSessions(req.user!.committeeId, linkedUser.id);
      removeUserFromLoginDirectory(req.user!.committeeId, linkedUser.id);
      db.prepare(`DELETE FROM users WHERE id = ?`).run(linkedUser.id);
    }
    db.prepare(`DELETE FROM members WHERE id = ?`).run(id);
    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'MEMBER_DELETED',
      entityType: 'member',
      entityId: id,
      beforeData: existing,
      afterData: null,
      reason: 'Owner removed member (no prior financial transactions)',
    });
  }

  broadcastUpdate('members');
  res.json({ ok: true, mode: 'deleted' });
});

// =========================================================================
// OWNER APPROVAL REQUEST SYSTEM (Admin -> Owner Workflow)
// Admin submits requests for Member Amount Change, Member Edit, or Member Delete
// with mandatory reason. ONLY Owner can Approve (atomically applying change) or Reject.
// =========================================================================

function serializeApprovalRequestRow(row: any) {
  let beforeSnapshot: Record<string, any> = {};
  let proposedChanges: Record<string, any> = {};
  try {
    beforeSnapshot = row.before_snapshot ? JSON.parse(row.before_snapshot) : {};
  } catch {
    beforeSnapshot = {};
  }
  try {
    proposedChanges = row.proposed_changes ? JSON.parse(row.proposed_changes) : {};
  } catch {
    proposedChanges = {};
  }
  return {
    id: row.id,
    committeeId: row.committee_id,
    requestType: row.request_type,
    targetMemberId: row.target_member_id,
    targetMemberCode: row.target_member_code,
    targetMemberName: row.target_member_name,
    requestedByUserId: row.requested_by_user_id,
    requestedByName: row.requested_by_name,
    requestedByRole: row.requested_by_role,
    reason: row.reason,
    beforeSnapshot,
    proposedChanges,
    status: row.status,
    reviewedByUserId: row.reviewed_by_user_id || null,
    reviewedByName: row.reviewed_by_name || null,
    reviewedAt: row.reviewed_at || null,
    reviewNote: row.review_note || '',
    appliedResult: row.applied_result || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

app.get('/api/approval-requests', requireAuth, requireAdmin, (req, res) => {
  const activeCid = getActiveCommitteeId();
  const rows = db
    .prepare(
      `SELECT * FROM owner_approval_requests
       WHERE committee_id = ?
       ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC
       LIMIT 300`
    )
    .all(activeCid) as any[];
  const requests = rows.map(serializeApprovalRequestRow);
  const pendingCount = requests.filter((r) => r.status === 'pending').length;
  res.json({ requests, pendingCount });
});

app.post('/api/approval-requests', requireAuth, requireAdmin, (req, res) => {
  const {
    requestType,
    targetMemberId,
    reason,
    proposedChanges,
    memberFallback,
    clientRecordId,
  } = req.body || {};

  const allowedTypes = ['member_amount_change', 'member_edit', 'member_delete'];
  if (!allowedTypes.includes(String(requestType || ''))) {
    res.status(400).json({ error: 'Invalid approval request type.' });
    return;
  }

  const cleanReason = String(reason || '').trim().slice(0, 500);
  if (cleanReason.length < 5) {
    res.status(400).json({ error: 'A clear reason (at least 5 characters) is mandatory for Owner approval requests.' });
    return;
  }

  const memberRow = ensureMemberInLocalSqlite(String(targetMemberId || ''), req.user!.committeeId, memberFallback);
  if (!memberRow) {
    res.status(404).json({ error: 'Target member not found.' });
    return;
  }

  const computedMember = computeMembers(false).find((m) => m.id === memberRow.id);
  const beforeSnapshot = {
    memberCode: memberRow.member_code,
    fullName: memberRow.full_name,
    phone: memberRow.phone,
    village: memberRow.village,
    monthlyAmount: Number(memberRow.monthly_amount || 0),
    contributionFrequency: memberRow.contribution_frequency || 'monthly',
    contributionPeriodMonths: Number(memberRow.contribution_period_months || 1),
    joiningDate: memberRow.joining_date,
    status: memberRow.status,
    totalPaid: Number(computedMember?.totalPaid || 0),
    outstandingAmount: Number(computedMember?.outstandingAmount || 0),
  };

  const rawProposed = proposedChanges && typeof proposedChanges === 'object' ? proposedChanges : {};
  let sanitizedProposed: Record<string, any> = {};

  if (requestType === 'member_amount_change') {
    const rawScope = rawProposed.targetScope ?? rawProposed.mode;
    const targetScope = rawScope === 'monthly_plan' ? 'monthly_plan' : 'paid_deposit';
    if (targetScope === 'monthly_plan') {
      const nextMonthly = Number(rawProposed.newMonthlyAmount);
      if (!Number.isFinite(nextMonthly) || nextMonthly < 1) {
        res.status(400).json({ error: 'New monthly contribution amount must be a positive number.' });
        return;
      }
      sanitizedProposed = {
        targetScope: 'monthly_plan',
        currentMonthlyAmount: beforeSnapshot.monthlyAmount,
        newMonthlyAmount: nextMonthly,
      };
    } else {
      const rawDir = rawProposed.adjustmentDirection ?? rawProposed.direction;
      const direction = rawDir === 'decrease' ? 'decrease' : 'increase';
      const amt = Number(rawProposed.adjustmentAmount ?? rawProposed.amount);
      if (!Number.isFinite(amt) || amt <= 0) {
        res.status(400).json({ error: 'Adjustment amount must be greater than ₹0.' });
        return;
      }
      if (direction === 'decrease' && amt > beforeSnapshot.totalPaid) {
        res.status(400).json({
          error: `Cannot request a decrease of ₹${amt} because member's total deposited amount is ₹${beforeSnapshot.totalPaid}.`,
        });
        return;
      }
      const requestedFundId = String(rawProposed.fundId || 'masjid_general').trim();
      const fundExists = db.prepare(`SELECT id, name_en FROM funds WHERE id = ?`).get(requestedFundId) as any;
      const resolvedFundId = fundExists ? fundExists.id : 'masjid_general';
      const resolvedMethod = ['Cash', 'UPI', 'Bank'].includes(String(rawProposed.paymentMethod))
        ? String(rawProposed.paymentMethod)
        : 'Cash';
      const monthKey =
        typeof rawProposed.monthKey === 'string' && /^\d{4}-\d{2}$/.test(rawProposed.monthKey)
          ? rawProposed.monthKey
          : getCurrentMonthKey();

      sanitizedProposed = {
        targetScope: 'paid_deposit',
        adjustmentDirection: direction,
        adjustmentAmount: Math.round(amt * 100) / 100,
        fundId: resolvedFundId,
        fundName: fundExists?.name_en || resolvedFundId,
        paymentMethod: resolvedMethod,
        monthKey,
        currentTotalPaid: beforeSnapshot.totalPaid,
        projectedTotalPaid:
          direction === 'increase'
            ? Math.round((beforeSnapshot.totalPaid + amt) * 100) / 100
            : Math.max(0, Math.round((beforeSnapshot.totalPaid - amt) * 100) / 100),
      };
    }
  } else if (requestType === 'member_edit') {
    const patch: Record<string, any> = {};
    if (typeof rawProposed.fullName === 'string' && rawProposed.fullName.trim()) {
      patch.fullName = rawProposed.fullName.trim().slice(0, 120);
    }
    if (typeof rawProposed.phone === 'string' && rawProposed.phone.trim()) {
      patch.phone = rawProposed.phone.trim().slice(0, 24);
    }
    if (typeof rawProposed.village === 'string' && rawProposed.village.trim()) {
      patch.village = rawProposed.village.trim().slice(0, 160);
    }
    if (typeof rawProposed.memberCode === 'string' && rawProposed.memberCode.trim()) {
      const cleanCode = rawProposed.memberCode.trim();
      if (!/^[a-zA-Z0-9._-]{2,24}$/.test(cleanCode)) {
        res.status(400).json({ error: 'Proposed Login ID must be 2–24 characters (letters, numbers, ., -, _).' });
        return;
      }
      patch.memberCode = cleanCode;
    }
    if (rawProposed.monthlyAmount !== undefined && Number(rawProposed.monthlyAmount) > 0) {
      patch.monthlyAmount = Number(rawProposed.monthlyAmount);
    }
    if (rawProposed.contributionFrequency !== undefined || rawProposed.contributionPeriodMonths !== undefined) {
      const normFreq = normalizeContributionFrequency(
        rawProposed.contributionFrequency,
        rawProposed.contributionPeriodMonths
      );
      patch.contributionFrequency = normFreq.frequency;
      patch.contributionPeriodMonths = normFreq.periodMonths;
    }
    if (typeof rawProposed.joiningDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawProposed.joiningDate)) {
      patch.joiningDate = rawProposed.joiningDate;
    }
    if (rawProposed.status === 'active' || rawProposed.status === 'inactive') {
      patch.status = rawProposed.status;
    }
    if (Object.keys(patch).length === 0) {
      res.status(400).json({ error: 'Please specify at least one member field to update.' });
      return;
    }
    sanitizedProposed = patch;
  } else if (requestType === 'member_delete') {
    sanitizedProposed = {
      action: 'delete_or_deactivate',
      preserveFinancialHistory: true,
    };
  }

  const rawClientId = typeof clientRecordId === 'string' ? clientRecordId.trim() : '';
  const validClientId =
    /^[a-zA-Z0-9_-]{6,64}$/.test(rawClientId) &&
    !db.prepare(`SELECT 1 FROM owner_approval_requests WHERE id = ?`).get(rawClientId)
      ? rawClientId
      : '';
  const id = validClientId || `apr_${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();
  const activeCid = getActiveCommitteeId();

  db.prepare(
    `INSERT INTO owner_approval_requests (
       id, committee_id, request_type, target_member_id, target_member_code, target_member_name,
       requested_by_user_id, requested_by_name, requested_by_role, reason,
       before_snapshot, proposed_changes, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).run(
    id,
    activeCid,
    requestType,
    memberRow.id,
    memberRow.member_code,
    memberRow.full_name,
    req.user!.id,
    req.user!.fullName,
    req.user!.role,
    cleanReason,
    JSON.stringify(beforeSnapshot),
    JSON.stringify(sanitizedProposed),
    now,
    now
  );

  // Notify Owner in committee notifications feed
  const typeLabel =
    requestType === 'member_amount_change'
      ? 'Member Amount Change'
      : requestType === 'member_edit'
      ? 'Member Edit'
      : 'Member Delete';
  db.prepare(
    `INSERT INTO notifications (id, type, title, message, target_role, is_read, created_at)
     VALUES (?, 'owner_approval', ?, ?, 'admin', 0, ?)`
  ).run(
    crypto.randomUUID(),
    `Owner Approval Needed: ${typeLabel}`,
    `${req.user!.fullName} requested ${typeLabel} for ${memberRow.full_name} (${memberRow.member_code}). Reason: ${cleanReason}`,
    now
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_APPROVAL_REQUEST_CREATED',
    entityType: 'owner_approval_request',
    entityId: id,
    beforeData: beforeSnapshot,
    afterData: { requestType, proposedChanges: sanitizedProposed, status: 'pending' },
    reason: cleanReason,
  });

  broadcastUpdate('approvals');
  const saved = db.prepare(`SELECT * FROM owner_approval_requests WHERE id = ?`).get(id);
  res.status(201).json({ ok: true, request: serializeApprovalRequestRow(saved) });
});

// STRICTLY OWNER-ONLY: Approve (atomically apply) or Reject Admin Approval Requests
app.post('/api/approval-requests/:id/decision', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const { decision, reviewNote } = req.body || {};
  if (decision !== 'approve' && decision !== 'reject') {
    res.status(400).json({ error: 'Decision must be "approve" or "reject".' });
    return;
  }

  const activeCid = getActiveCommitteeId();
  const row = db
    .prepare(`SELECT * FROM owner_approval_requests WHERE id = ? AND committee_id = ?`)
    .get(id, activeCid) as any;

  if (!row) {
    res.status(404).json({ error: 'Approval request not found in your committee.' });
    return;
  }
  if (row.status !== 'pending') {
    res.status(409).json({ error: `This request was already ${row.status} and cannot be modified again.` });
    return;
  }

  const cleanNote = String(reviewNote || '').trim().slice(0, 500);
  const now = new Date().toISOString();

  if (decision === 'reject') {
    db.prepare(
      `UPDATE owner_approval_requests
       SET status = 'rejected', reviewed_by_user_id = ?, reviewed_by_name = ?,
           reviewed_at = ?, review_note = ?, applied_result = 'Rejected by Owner — no data modified', updated_at = ?
       WHERE id = ?`
    ).run(req.user!.id, req.user!.fullName, now, cleanNote, now, id);

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'OWNER_APPROVAL_REQUEST_REJECTED',
      entityType: 'owner_approval_request',
      entityId: id,
      afterData: { status: 'rejected', targetMemberId: row.target_member_id, reviewNote: cleanNote },
      reason: cleanNote || `Owner rejected ${row.request_type} request for ${row.target_member_name}`,
    });

    broadcastUpdate('approvals');
    const updatedRow = db.prepare(`SELECT * FROM owner_approval_requests WHERE id = ?`).get(id);
    res.json({ ok: true, request: serializeApprovalRequestRow(updatedRow) });
    return;
  }

  // APPROVED BY OWNER: Atomically apply the requested change!
  const proposed = (() => {
    try {
      return JSON.parse(row.proposed_changes || '{}');
    } catch {
      return {};
    }
  })();

  const existingMember = db.prepare(`SELECT * FROM members WHERE id = ?`).get(row.target_member_id) as any;
  if (!existingMember) {
    res.status(404).json({ error: 'Target member no longer exists in database.' });
    return;
  }

  let appliedResult = '';
  let createdTransaction: any = null;
  let updatedMember: any = null;

  try {
    const applyTxn = db.transaction(() => {
      if (row.request_type === 'member_edit') {
        const linkedUser = db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(existingMember.id) as any;
        const isProtected = Boolean(linkedUser && linkedUser.role === 'owner');

        const nextName = proposed.fullName ? String(proposed.fullName).trim().slice(0, 120) : existingMember.full_name;
        const nextPhone = proposed.phone ? String(proposed.phone).trim().slice(0, 24) : existingMember.phone;
        const nextVillage = proposed.village ? String(proposed.village).trim().slice(0, 160) : existingMember.village;
        const nextAmt =
          proposed.monthlyAmount !== undefined && Number(proposed.monthlyAmount) > 0
            ? Number(proposed.monthlyAmount)
            : Number(existingMember.monthly_amount);
        const nextFreq =
          proposed.contributionFrequency !== undefined || proposed.contributionPeriodMonths !== undefined
            ? normalizeContributionFrequency(proposed.contributionFrequency, proposed.contributionPeriodMonths)
            : normalizeContributionFrequency(
                existingMember.contribution_frequency,
                existingMember.contribution_period_months
              );
        const nextJoin = proposed.joiningDate || existingMember.joining_date;
        const nextStatus = proposed.status === 'inactive' ? 'inactive' : proposed.status === 'active' ? 'active' : existingMember.status;
        let nextCode = existingMember.member_code;

        if (proposed.memberCode && String(proposed.memberCode).trim().toLowerCase() !== String(existingMember.member_code).toLowerCase()) {
          const cleanCode = String(proposed.memberCode).trim();
          const dupMem = db
            .prepare(`SELECT id FROM members WHERE LOWER(member_code) = LOWER(?) AND id != ?`)
            .get(cleanCode, existingMember.id);
          const dupUsr = db
            .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?`)
            .get(cleanCode, linkedUser?.id || '');
          if (dupMem || dupUsr) {
            throw Object.assign(new Error(`Login ID "${cleanCode}" is already in use by another account.`), { status: 409 });
          }
          nextCode = cleanCode;
        }

        db.prepare(
          `UPDATE members
           SET member_code = ?, full_name = ?, phone = ?, village = ?, monthly_amount = ?,
               contribution_frequency = ?, contribution_period_months = ?, joining_date = ?, status = ?
           WHERE id = ?`
        ).run(nextCode, nextName, nextPhone, nextVillage, nextAmt, nextFreq.frequency, nextFreq.periodMonths, nextJoin, nextStatus, existingMember.id);

        if (linkedUser && !isProtected) {
          db.prepare(
            `UPDATE users SET username = ?, full_name = ?, phone = ?, village = ?, joining_date = ?, is_active = ?, account_status = ? WHERE id = ?`
          ).run(
            nextCode,
            nextName,
            nextPhone,
            nextVillage,
            nextJoin,
            nextStatus === 'active' ? 1 : 0,
            nextStatus === 'active' ? 'active' : 'inactive',
            linkedUser.id
          );
          if (nextStatus === 'inactive') {
            db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUser.id);
            revokeCommitteeUserSessions(req.user!.committeeId, linkedUser.id);
          }
          syncUserLoginDirectory(
            req.user!.committeeId,
            linkedUser.id,
            nextCode,
            linkedUser.firebase_email || '',
            linkedUser.role,
            nextPhone
          );
        }

        if (nextAmt !== Number(existingMember.monthly_amount)) {
          const curMonth = getCurrentMonthKey();
          db.prepare(
            `UPDATE contributions SET expected_amount = ?, updated_at = ? WHERE member_id = ? AND month_key >= ? AND paid_amount = 0`
          ).run(nextAmt, now, existingMember.id, curMonth);
        }
        syncContributionsDuesForAllMembers();
        appliedResult = `Member ${nextName} (${nextCode}) updated after Owner approval.`;
      } else if (row.request_type === 'member_delete') {
        const linkedUser = db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(existingMember.id) as any;
        if (linkedUser && linkedUser.role === 'owner') {
          throw Object.assign(new Error('Protected Owner account cannot be deleted.'), { status: 403 });
        }
        const paidCount = (
          db.prepare(`SELECT COUNT(*) as c FROM contributions WHERE member_id = ? AND paid_amount > 0`).get(existingMember.id) as { c: number }
        ).c;
        const txnCount = (
          db.prepare(`SELECT COUNT(*) as c FROM transactions WHERE member_id = ?`).get(existingMember.id) as { c: number }
        ).c;

        if (paidCount > 0 || txnCount > 0) {
          db.prepare(`UPDATE members SET status = 'inactive' WHERE id = ?`).run(existingMember.id);
          if (linkedUser) {
            db.prepare(`UPDATE users SET is_active = 0, account_status = 'inactive' WHERE id = ?`).run(linkedUser.id);
            db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUser.id);
            revokeCommitteeUserSessions(req.user!.committeeId, linkedUser.id);
          }
          appliedResult = `Member ${existingMember.full_name} deactivated & login revoked (financial history preserved).`;
        } else {
          db.prepare(`DELETE FROM contributions WHERE member_id = ?`).run(existingMember.id);
          if (linkedUser) {
            db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(linkedUser.id);
            revokeCommitteeUserSessions(req.user!.committeeId, linkedUser.id);
            removeUserFromLoginDirectory(req.user!.committeeId, linkedUser.id);
            db.prepare(`DELETE FROM users WHERE id = ?`).run(linkedUser.id);
          }
          db.prepare(`DELETE FROM members WHERE id = ?`).run(existingMember.id);
          appliedResult = `Member ${existingMember.full_name} (${existingMember.member_code}) deleted permanently after Owner approval.`;
        }
      } else if (row.request_type === 'member_amount_change') {
        if (proposed.targetScope === 'monthly_plan') {
          const nextMonthly = Number(proposed.newMonthlyAmount);
          db.prepare(`UPDATE members SET monthly_amount = ? WHERE id = ?`).run(nextMonthly, existingMember.id);
          const curMonth = getCurrentMonthKey();
          db.prepare(
            `UPDATE contributions SET expected_amount = ?, updated_at = ? WHERE member_id = ? AND month_key >= ? AND paid_amount = 0`
          ).run(nextMonthly, now, existingMember.id, curMonth);
          syncContributionsDuesForAllMembers();
          appliedResult = `Monthly amount updated from ₹${existingMember.monthly_amount} to ₹${nextMonthly} after Owner approval.`;
        } else {
          const direction = proposed.adjustmentDirection === 'decrease' ? 'decrease' : 'increase';
          const adjAmount = Math.round(Number(proposed.adjustmentAmount || 0) * 100) / 100;
          if (!Number.isFinite(adjAmount) || adjAmount <= 0) {
            throw Object.assign(new Error('Invalid adjustment amount.'), { status: 400 });
          }

          const targetFundId =
            db.prepare(`SELECT id FROM funds WHERE id = ?`).get(String(proposed.fundId || 'masjid_general'))
              ? String(proposed.fundId || 'masjid_general')
              : 'masjid_general';
          const method: 'Cash' | 'UPI' | 'Bank' =
            proposed.paymentMethod === 'UPI' || proposed.paymentMethod === 'Bank' ? proposed.paymentMethod : 'Cash';
          const bankId = method === 'Cash' ? null : SINGLE_BANK_ID;
          const today = getTodayISO();
          const monthKey =
            typeof proposed.monthKey === 'string' && /^\d{4}-\d{2}$/.test(proposed.monthKey)
              ? proposed.monthKey
              : getCurrentMonthKey();

          const txnId = crypto.randomUUID();
          const txnNumber = generateTxnNumber(today);
          const txnType = direction === 'increase' ? 'income' : 'expense';
          const txnCategory =
            direction === 'increase'
              ? 'Member Amount Adjustment (Owner Approved +)'
              : 'Member Amount Adjustment (Owner Approved -)';
          const txnDesc = `Owner-approved ${direction} of ₹${adjAmount} for ${existingMember.full_name} (${existingMember.member_code}). Admin Reason: ${row.reason}${cleanNote ? ` | Owner Note: ${cleanNote}` : ''}`.slice(0, 500);

          if (direction === 'increase') {
            // Add to target month contribution row
            const existingContrib = db
              .prepare(`SELECT * FROM contributions WHERE member_id = ? AND month_key = ?`)
              .get(existingMember.id, monthKey) as any;
            if (existingContrib) {
              const newPaid = Math.round((Number(existingContrib.paid_amount || 0) + adjAmount) * 100) / 100;
              const newStatus = newPaid >= Number(existingContrib.expected_amount || existingMember.monthly_amount) ? 'paid' : 'partial';
              db.prepare(
                `UPDATE contributions SET paid_amount = ?, status = ?, updated_at = ? WHERE id = ?`
              ).run(newPaid, newStatus, now, existingContrib.id);
            } else {
              const expected = Number(existingMember.monthly_amount || 500);
              const newStatus = adjAmount >= expected ? 'paid' : 'partial';
              const dueDate = `${monthKey}-${String(DEFAULT_REMINDER_DAY).padStart(2, '0')}`;
              db.prepare(
                `INSERT INTO contributions (id, member_id, month_key, expected_amount, paid_amount, due_date, status, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
              ).run(crypto.randomUUID(), existingMember.id, monthKey, expected, adjAmount, dueDate, newStatus, now, now);
            }
            db.prepare(
              `INSERT INTO member_payments (
                 id, member_id, month_key, amount, paid_date, payment_method,
                 txn_id, txn_number, period_months, period_label, status, is_demo
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'Owner Approved Adjustment (+)', 'verified', 0)`
            ).run(crypto.randomUUID(), existingMember.id, monthKey, adjAmount, today, method, txnId, txnNumber);
          } else {
            // Decrease paid_amount across member's most recent paid contribution rows safely (never below 0)
            const paidRows = db
              .prepare(`SELECT * FROM contributions WHERE member_id = ? AND paid_amount > 0 ORDER BY month_key DESC`)
              .all(existingMember.id) as any[];
            const totalAvailable = paidRows.reduce((s, r) => s + Number(r.paid_amount || 0), 0);
            if (adjAmount > totalAvailable + 0.001) {
              throw Object.assign(
                new Error(`Member currently has ₹${totalAvailable} paid; cannot decrease by ₹${adjAmount}.`),
                { status: 400 }
              );
            }
            let remainingToDeduct = adjAmount;
            const insNegPay = db.prepare(
              `INSERT INTO member_payments (
                 id, member_id, month_key, amount, paid_date, payment_method,
                 txn_id, txn_number, period_months, period_label, status, is_demo
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'Owner Approved Adjustment (-)', 'verified', 0)`
            );
            for (const cRow of paidRows) {
              if (remainingToDeduct <= 0) break;
              const curPaid = Number(cRow.paid_amount || 0);
              const deduct = Math.min(curPaid, remainingToDeduct);
              const nextPaid = Math.max(0, Math.round((curPaid - deduct) * 100) / 100);
              const nextStatus = nextPaid <= 0 ? 'unpaid' : nextPaid >= Number(cRow.expected_amount || 0) ? 'paid' : 'partial';
              db.prepare(`UPDATE contributions SET paid_amount = ?, status = ?, updated_at = ? WHERE id = ?`).run(
                nextPaid,
                nextStatus,
                now,
                cRow.id
              );
              insNegPay.run(
                crypto.randomUUID(),
                existingMember.id,
                cRow.month_key,
                -Math.round(deduct * 100) / 100,
                today,
                method,
                txnId,
                txnNumber
              );
              remainingToDeduct = Math.round((remainingToDeduct - deduct) * 100) / 100;
            }
          }

          db.prepare(
            `INSERT INTO transactions (
               id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
               bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
               status, created_by, created_by_name, approved_by, approved_by_name, approved_at, is_demo
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, 'approved', ?, ?, ?, ?, ?, 0)`
          ).run(
            txnId,
            txnNumber,
            today,
            now,
            monthKey,
            txnType,
            txnCategory,
            targetFundId,
            bankId,
            method,
            adjAmount,
            `${existingMember.full_name} (${existingMember.member_code})`,
            existingMember.id,
            txnDesc,
            row.requested_by_user_id,
            row.requested_by_name,
            req.user!.id,
            req.user!.fullName,
            now
          );

          postDoubleEntryForTransaction({
            transactionId: txnId,
            txnNumber,
            date: today,
            type: txnType,
            fundId: targetFundId,
            paymentMethod: method,
            amount: adjAmount,
            memo: txnDesc,
          });

          createdTransaction = {
            id: txnId,
            txnNumber,
            date: today,
            createdAt: now,
            type: txnType,
            category: txnCategory,
            fundId: targetFundId,
            amount: adjAmount,
            paymentMethod: method,
            partyName: `${existingMember.full_name} (${existingMember.member_code})`,
            memberId: existingMember.id,
            description: txnDesc,
            status: 'approved',
          };

          appliedResult = `Member deposited amount ${direction === 'increase' ? 'increased' : 'decreased'} by ₹${adjAmount} (Receipt ${txnNumber}) after Owner approval.`;
        }
      }

      db.prepare(
        `UPDATE owner_approval_requests
         SET status = 'approved', reviewed_by_user_id = ?, reviewed_by_name = ?,
             reviewed_at = ?, review_note = ?, applied_result = ?, updated_at = ?
         WHERE id = ?`
      ).run(req.user!.id, req.user!.fullName, now, cleanNote, appliedResult, now, id);
    });

    applyTxn();
  } catch (err: any) {
    res.status(err?.status || 400).json({ error: err?.message || 'Could not apply approved request.' });
    return;
  }

  updatedMember = computeMembers(false).find((m) => m.id === existingMember.id) || null;

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_APPROVAL_REQUEST_APPROVED',
    entityType: 'owner_approval_request',
    entityId: id,
    beforeData: JSON.parse(row.before_snapshot || '{}'),
    afterData: { status: 'approved', appliedResult, reviewNote: cleanNote, targetMemberId: existingMember.id },
    reason: cleanNote || appliedResult,
  });

  broadcastUpdate('members');
  broadcastUpdate('transactions');
  broadcastUpdate('approvals');

  const updatedRow = db.prepare(`SELECT * FROM owner_approval_requests WHERE id = ?`).get(id);
  res.json({
    ok: true,
    request: serializeApprovalRequestRow(updatedRow),
    updatedMember,
    createdTransaction,
  });
});

// Record Member Contribution (Monthly 1M, Quarterly 3M, Half-Yearly 6M, Yearly 12M — Full OR Partial Payment!)
app.post('/api/members/:id/contributions', requireAuth, requireAdmin, (req, res) => {
  const { id } = req.params;
  const {
    months,
    monthPayments,
    amountPerMonth,
    customTotalAmount,
    contributionFrequency,
    contributionPeriodMonths,
    startMonthKey,
    paymentMethod,
    fundId,
    date,
    notes,
  } = req.body || {};
  const member = ensureMemberInLocalSqlite(id, req.user!.committeeId, req.body?.memberFallback || req.body);
  if (!member) {
    res.status(404).json({ error: 'Member not found.' });
    return;
  }

  const payDate = date || getTodayISO();
  const payMonthKey = payDate.slice(0, 7);

  if (isMonthLocked(payMonthKey)) {
    res.status(423).json({ error: `Month ${payMonthKey} is closed and locked. Reopen the month to record entries.` });
    return;
  }

  const periodInfo = normalizeContributionFrequency(
    contributionFrequency,
    contributionPeriodMonths ?? (Array.isArray(monthPayments) && [3, 6, 12].includes(monthPayments.length) ? monthPayments.length : undefined)
  );

  // Build exact allocations per month (supporting Monthly 1M, Quarterly 3M, Half-Yearly 6M, Yearly 12M, and partial payments)
  let allocations: Array<{ monthKey: string; amount: number }> = [];
  if (Array.isArray(monthPayments) && monthPayments.length > 0) {
    allocations = monthPayments
      .map((mp: any) => ({ monthKey: String(mp.monthKey), amount: Number(mp.amount) }))
      .filter((mp) => /^\d{4}-\d{2}$/.test(mp.monthKey) && Number.isFinite(mp.amount) && mp.amount > 0);
  } else if (
    (contributionPeriodMonths !== undefined || contributionFrequency !== undefined) &&
    (!Array.isArray(months) || months.length === 0)
  ) {
    const baseStart =
      typeof startMonthKey === 'string' && /^\d{4}-\d{2}$/.test(startMonthKey)
        ? startMonthKey
        : getCurrentMonthKey();
    const generatedMonths: string[] = [];
    for (let i = 0; i < periodInfo.periodMonths; i++) {
      generatedMonths.push(shiftMonthKey(baseStart, i));
    }
    const perMonth =
      customTotalAmount !== undefined && Number(customTotalAmount) > 0
        ? Math.round((Number(customTotalAmount) / generatedMonths.length) * 100) / 100
        : Number(amountPerMonth || member.monthly_amount);
    allocations = generatedMonths.map((mk) => ({ monthKey: mk, amount: perMonth }));
  } else {
    const monthList: string[] = Array.isArray(months) && months.length > 0 ? months : [getCurrentMonthKey()];
    if (customTotalAmount !== undefined && Number(customTotalAmount) > 0 && monthList.length === 1) {
      allocations = [{ monthKey: monthList[0], amount: Number(customTotalAmount) }];
    } else {
      const perMonth = Number(amountPerMonth || member.monthly_amount);
      allocations = monthList
        .filter((mk) => /^\d{4}-\d{2}$/.test(String(mk)))
        .map((mk) => ({ monthKey: String(mk), amount: perMonth }));
    }
  }

  // Deduplicate & sort covered months chronologically
  const mergedByMonth = new Map<string, number>();
  for (const alloc of allocations) {
    mergedByMonth.set(alloc.monthKey, (mergedByMonth.get(alloc.monthKey) || 0) + alloc.amount);
  }
  allocations = Array.from(mergedByMonth.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([monthKey, amount]) => ({ monthKey, amount }));

  if (allocations.length === 0) {
    res.status(400).json({ error: 'At least one valid month and positive payment amount is required.' });
    return;
  }

  const totalAmount = Math.round(allocations.reduce((s, a) => s + a.amount, 0) * 100) / 100;
  const method: 'Cash' | 'UPI' | 'Bank' = paymentMethod === 'UPI' || paymentMethod === 'Bank' ? paymentMethod : 'Cash';
  const targetFund = fundId || 'masjid_general';
  const bankId = method === 'Cash' ? null : SINGLE_BANK_ID;

  const rawClientTxnId = typeof req.body?.clientRecordId === 'string' ? req.body.clientRecordId.trim() : '';
  const validClientTxnId =
    /^[a-zA-Z0-9_-]{6,64}$/.test(rawClientTxnId) &&
    !db.prepare(`SELECT 1 FROM transactions WHERE id = ?`).get(rawClientTxnId)
      ? rawClientTxnId
      : '';
  const txnId = validClientTxnId || crypto.randomUUID();
  const txnNumber = generateTxnNumber(payDate);
  const now = new Date().toISOString();
  const firstMonth = allocations[0].monthKey;
  const lastMonth = allocations[allocations.length - 1].monthKey;
  const rangeSummary =
    allocations.length > 1
      ? `${periodInfo.labelEn}: ${firstMonth} to ${lastMonth} (${allocations.length} months)`
      : `${firstMonth} (₹${allocations[0].amount})`;
  const monthLabels = allocations.map((a) => `${a.monthKey} (₹${a.amount})`).join(', ');
  const memo = notes
    ? `${notes} · ${rangeSummary}`
    : allocations.length > 1
    ? `${rangeSummary} [${monthLabels}]`
    : `Contribution for ${monthLabels}`;

  const recordTx = db.transaction(() => {
    db.prepare(
      `INSERT INTO transactions (
        id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
        bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
        status, created_by, created_by_name, approved_by, approved_by_name, approved_at, is_demo
      ) VALUES (?, ?, ?, ?, ?, 'income', ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, 'approved', ?, ?, ?, ?, ?, 0)`
    ).run(
      txnId,
      txnNumber,
      payDate,
      now,
      payMonthKey,
      periodInfo.categoryEn,
      targetFund,
      bankId,
      method,
      totalAmount,
      `${member.full_name} (${member.member_code})`,
      member.id,
      memo,
      req.user!.id,
      req.user!.fullName,
      req.user!.id,
      req.user!.fullName,
      now
    );

    postDoubleEntryForTransaction({
      transactionId: txnId,
      txnNumber,
      date: payDate,
      type: 'income',
      fundId: targetFund,
      paymentMethod: method,
      amount: totalAmount,
      memo,
    });

    // Ensure a contributions ledger row exists for every covered month (including advance months for 3M/6M/12M plans!)
    const ensureDueRow = db.prepare(
      `INSERT OR IGNORE INTO contributions (id, member_id, month_key, expected_amount, paid_amount, due_date, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, 'unpaid', ?, ?)`
    );
    const insPay = db.prepare(
      `INSERT INTO member_payments (
         id, member_id, month_key, amount, paid_date, payment_method,
         txn_id, txn_number, period_months, period_label, status, is_demo
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 0)`
    );
    for (const alloc of allocations) {
      const dueDate = `${alloc.monthKey}-${String(DEFAULT_REMINDER_DAY).padStart(2, '0')}`;
      ensureDueRow.run(
        crypto.randomUUID(),
        member.id,
        alloc.monthKey,
        Number(member.monthly_amount),
        dueDate,
        now,
        now
      );
      insPay.run(
        crypto.randomUUID(),
        member.id,
        alloc.monthKey,
        alloc.amount,
        payDate,
        method,
        txnId,
        txnNumber,
        periodInfo.periodMonths,
        periodInfo.labelEn
      );
    }

    // Recompute contributions table immediately across all existing + advance covered months
    syncContributionsDuesForAllMembers();

    // Stop reminders automatically if member now has 0 outstanding dues
    const unpaidRow = db
      .prepare(`SELECT COUNT(*) as c FROM contributions WHERE member_id = ? AND status != 'paid'`)
      .get(member.id) as { c: number };
    if (unpaidRow.c === 0) {
      db.prepare(`UPDATE reminder_logs SET status = 'stopped_paid' WHERE target_member_id = ? AND status = 'sent'`).run(member.id);
    }

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'MEMBER_CONTRIBUTION_RECORDED',
      entityType: 'contributions',
      entityId: txnId,
      afterData: {
        memberCode: member.member_code,
        contributionFrequency: periodInfo.frequency,
        contributionPeriodMonths: periodInfo.periodMonths,
        periodLabel: periodInfo.labelEn,
        allocations,
        totalAmount,
        method,
        txnNumber,
      },
      reason: memo,
    });

    addNotification({
      type: 'payment_received',
      title: `Contribution Received — ${member.full_name}`,
      message: `₹${totalAmount.toLocaleString('en-IN')} recorded (${rangeSummary}) · Receipt: ${txnNumber}.`,
      targetRole: 'all',
      targetMemberId: member.id,
    });
  });

  recordTx();
  broadcastUpdate('contributions');
  const updatedMember = computeMembers(false).find((m) => m.id === member.id) || null;
  const savedTxn = fetchCanonicalTransactionById(txnId);
  res.status(201).json({
    txnId,
    txnNumber,
    totalAmount,
    contributionFrequency: periodInfo.frequency,
    contributionPeriodMonths: periodInfo.periodMonths,
    periodLabel: periodInfo.labelEn,
    allocations,
    member: updatedMember,
    transaction: savedTxn,
  });
});

// ---------- TRANSACTIONS, DOUBLE-ENTRY, ₹5,000 APPROVALS & REVERSALS ----------
function serializeTransactionRow(t: any) {
  return {
    id: t.id,
    txnNumber: t.txn_number,
    date: t.date,
    createdAt: t.created_at,
    monthKey: t.month_key,
    type: t.type,
    category: t.category,
    fundId: t.fund_id,
    fundName: t.fund_name,
    targetFundId: t.target_fund_id,
    targetFundName: t.target_fund_name,
    bankAccountId: t.bank_account_id,
    bankAccountName: t.bank_name,
    paymentMethod: t.payment_method,
    amount: Number(t.amount),
    partyName: t.party_name,
    memberId: t.member_id,
    description: t.description,
    receiptUrl: t.receipt_url,
    status: t.status,
    createdBy: t.created_by,
    createdByName: t.created_by_name,
    approvedBy: t.approved_by,
    approvedByName: t.approved_by_name,
    approvedAt: t.approved_at,
    rejectionReason: t.rejection_reason,
    reversedTxnId: t.reversed_txn_id,
    isDemo: Boolean(t.is_demo),
  };
}

function fetchCanonicalTransactionById(txnId: string) {
  const row = db
    .prepare(
      `SELECT t.*, f.name_en as fund_name, tf.name_en as target_fund_name, b.bank_name
       FROM transactions t
       LEFT JOIN funds f ON f.id = t.fund_id
       LEFT JOIN funds tf ON tf.id = t.target_fund_id
       LEFT JOIN bank_accounts b ON b.id = t.bank_account_id
       WHERE t.id = ?`
    )
    .get(txnId) as any;
  return row ? serializeTransactionRow(row) : null;
}

app.get('/api/transactions', requireAuth, (req, res) => {
  const { fundId, type, status, search, monthKey } = req.query;
  const rows = db
    .prepare(
      `SELECT t.*, f.name_en as fund_name, tf.name_en as target_fund_name, b.bank_name
       FROM transactions t
       LEFT JOIN funds f ON f.id = t.fund_id
       LEFT JOIN funds tf ON tf.id = t.target_fund_id
       LEFT JOIN bank_accounts b ON b.id = t.bank_account_id
       ORDER BY t.date DESC, t.created_at DESC`
    )
    .all() as Array<any>;

  let list = rows.map((t) => ({
    id: t.id,
    txnNumber: t.txn_number,
    date: t.date,
    createdAt: t.created_at,
    monthKey: t.month_key,
    type: t.type,
    category: t.category,
    fundId: t.fund_id,
    fundName: t.fund_name,
    targetFundId: t.target_fund_id,
    targetFundName: t.target_fund_name,
    bankAccountId: t.bank_account_id,
    bankAccountName: t.bank_name,
    paymentMethod: t.payment_method,
    amount: Number(t.amount),
    partyName: t.party_name,
    memberId: t.member_id,
    description: t.description,
    receiptUrl: t.receipt_url,
    status: t.status,
    createdBy: t.created_by,
    createdByName: t.created_by_name,
    approvedBy: t.approved_by,
    approvedByName: t.approved_by_name,
    approvedAt: t.approved_at,
    rejectionReason: t.rejection_reason,
    reversedTxnId: t.reversed_txn_id,
    isDemo: Boolean(t.is_demo),
  }));

  if (fundId && fundId !== 'all') {
    list = list.filter((t) => t.fundId === fundId || t.targetFundId === fundId);
  }
  if (type && type !== 'all') {
    list = list.filter((t) => t.type === type);
  }
  if (status && status !== 'all') {
    list = list.filter((t) => t.status === status);
  }
  if (monthKey && monthKey !== 'all') {
    list = list.filter((t) => t.monthKey === monthKey);
  }
  if (search) {
    const q = String(search).toLowerCase().trim();
    list = list.filter(
      (t) =>
        t.txnNumber.toLowerCase().includes(q) ||
        t.partyName.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.date.includes(q) ||
        String(t.amount).includes(q)
    );
  }

  res.json({ transactions: list });
});

app.get('/api/approvals', requireAuth, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT a.*, t.category, t.fund_id, t.party_name, t.date, t.payment_method, t.description, f.name_en as fund_name
       FROM approvals a
       JOIN transactions t ON t.id = a.transaction_id
       LEFT JOIN funds f ON f.id = t.fund_id
       ORDER BY a.requested_at DESC`
    )
    .all();
  res.json({ approvals: rows });
});

app.post('/api/transactions', requireAuth, requirePermission('canManageAccounting'), (req, res) => {
  const {
    date,
    type,
    category,
    fundId,
    targetFundId,
    paymentMethod,
    amount,
    partyName,
    description,
    receiptUrl,
  } = req.body || {};

  const numAmount = Number(amount);
  if (!type || !['income', 'expense', 'transfer'].includes(type)) {
    res.status(400).json({ error: 'Valid transaction type (income, expense, transfer) is required.' });
    return;
  }
  if (!fundId || !numAmount || numAmount <= 0) {
    res.status(400).json({ error: 'Fund account and a positive amount are required.' });
    return;
  }
  if (!partyName || !category) {
    res.status(400).json({ error: 'Party name and category are required.' });
    return;
  }

  const txnDate = date || getTodayISO();
  const monthKey = txnDate.slice(0, 7);

  const fundCheck = db.prepare(`SELECT id, name_en, is_active FROM funds WHERE id = ?`).get(fundId) as any;
  if (!fundCheck) {
    res.status(400).json({ error: 'Selected fund account does not exist.' });
    return;
  }
  if (fundCheck.is_active === 0) {
    res.status(400).json({ error: `Fund "${fundCheck.name_en}" is currently inactive. Activate it in Admin Control Panel to record new entries.` });
    return;
  }
  if (type === 'transfer' && targetFundId) {
    const targetFundCheck = db.prepare(`SELECT id, name_en, is_active FROM funds WHERE id = ?`).get(targetFundId) as any;
    if (!targetFundCheck || targetFundCheck.is_active === 0) {
      res.status(400).json({ error: 'Destination fund must exist and be active.' });
      return;
    }
  }

  if (isMonthLocked(monthKey)) {
    res.status(423).json({
      error: `Month ${monthKey} is closed and locked. Only the Primary Administrator can reopen a closed month.`,
    });
    return;
  }

  const restrictedDisallowedForZakat = ['Electricity Bills', 'Water Bills', 'Construction Expenses', 'Cleaning Expenses', 'Imam Salary'];
  if (
    type === 'expense' &&
    (fundId === 'zakat' || fundId === 'fitra') &&
    restrictedDisallowedForZakat.includes(category)
  ) {
    res.status(400).json({
      error: `Shariah & Accounting Rule Violation: ${fundId.toUpperCase()} Fund is strictly restricted and cannot be spent on "${category}". Use Masjid/Madrasa General Fund instead.`,
    });
    return;
  }

  if (type === 'transfer') {
    if (!targetFundId || targetFundId === fundId) {
      res.status(400).json({ error: 'A different destination fund is required for an internal virtual fund transfer.' });
      return;
    }
    if (fundId === 'zakat' || fundId === 'fitra') {
      res.status(400).json({ error: 'Restricted Zakat/Fitra funds cannot be transferred into general funds.' });
      return;
    }
  }

  const method: 'Cash' | 'UPI' | 'Bank' = paymentMethod === 'UPI' || paymentMethod === 'Bank' ? paymentMethod : 'Cash';
  const bankId = method === 'Cash' ? null : SINGLE_BANK_ID;

  // Final Configuration #2: Expenses above ₹5,000 require secondary administrator approval
  const settings = getAppSettings();
  const needsDualApproval =
    type === 'expense' && settings.dualApprovalEnabled && numAmount > settings.dualApprovalLimit;

  const status = needsDualApproval ? 'pending_approval' : 'approved';
  const rawClientTxnId = typeof req.body?.clientRecordId === 'string' ? req.body.clientRecordId.trim() : '';
  const validClientTxnId =
    /^[a-zA-Z0-9_-]{6,64}$/.test(rawClientTxnId) &&
    !db.prepare(`SELECT 1 FROM transactions WHERE id = ?`).get(rawClientTxnId)
      ? rawClientTxnId
      : '';
  const id = validClientTxnId || crypto.randomUUID();
  const txnNumber = generateTxnNumber(txnDate);
  const now = new Date().toISOString();

  const createTx = db.transaction(() => {
    db.prepare(
      `INSERT INTO transactions (
        id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
        bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
        status, created_by, created_by_name, approved_by, approved_by_name, approved_at, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(
      id,
      txnNumber,
      txnDate,
      now,
      monthKey,
      type,
      String(category).trim(),
      fundId,
      type === 'transfer' ? targetFundId : null,
      bankId,
      method,
      numAmount,
      String(partyName).trim(),
      String(description || '').trim(),
      receiptUrl || null,
      status,
      req.user!.id,
      req.user!.fullName,
      needsDualApproval ? null : req.user!.id,
      needsDualApproval ? null : req.user!.fullName,
      needsDualApproval ? null : now
    );

    if (needsDualApproval) {
      db.prepare(
        `INSERT INTO approvals (id, transaction_id, txn_number, amount, threshold_limit, requested_by, requested_by_name, requested_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
      ).run(
        crypto.randomUUID(),
        id,
        txnNumber,
        numAmount,
        settings.dualApprovalLimit,
        req.user!.id,
        req.user!.fullName,
        now
      );
    } else {
      postDoubleEntryForTransaction({
        transactionId: id,
        txnNumber,
        date: txnDate,
        type,
        fundId,
        targetFundId: type === 'transfer' ? targetFundId : null,
        paymentMethod: method,
        amount: numAmount,
        memo: description || `${category} — ${partyName}`,
      });
    }

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: needsDualApproval ? 'EXPENSE_PENDING_DUAL_APPROVAL' : `TRANSACTION_${type.toUpperCase()}_CREATED`,
      entityType: 'transaction',
      entityId: id,
      afterData: { txnNumber, type, category, fundId, targetFundId, amount: numAmount, method, status },
      reason: description || 'Financial entry recorded',
    });

    if (needsDualApproval) {
      addNotification({
        type: 'approval_required',
        title: `Dual Approval Needed (${txnNumber})`,
        message: `${req.user!.fullName} submitted ₹${numAmount.toLocaleString('en-IN')} (${category}) exceeding ₹${settings.dualApprovalLimit.toLocaleString('en-IN')}. Second admin approval required.`,
        targetRole: 'admin',
      });
    } else {
      addNotification({
        type: 'new_transaction',
        title: `${type === 'income' ? 'Income' : type === 'expense' ? 'Expense' : 'Fund Transfer'} Recorded (${txnNumber})`,
        message: `₹${numAmount.toLocaleString('en-IN')} · ${category} · ${partyName}`,
        targetRole: 'all',
      });
    }
  });

  createTx();
  broadcastUpdate('transactions');
  res.status(201).json({
    id,
    txnNumber,
    status,
    needsDualApproval,
    transaction: fetchCanonicalTransactionById(id),
  });
});

app.post('/api/transactions/:id/approve', requireAuth, requirePermission('canApproveTransactions'), (req, res) => {
  const { id } = req.params;
  const { decision, reason } = req.body || {};
  const txn = db.prepare(`SELECT * FROM transactions WHERE id = ?`).get(id) as any;
  if (!txn) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }
  if (txn.status !== 'pending_approval') {
    res.status(400).json({ error: 'Only pending transactions can be approved or rejected.' });
    return;
  }
  if (txn.created_by === req.user!.id) {
    res.status(403).json({
      error: 'Dual-Admin Rule Violation: The administrator who created this transaction cannot approve or reject it. The second administrator must review it.',
    });
    return;
  }

  const now = new Date().toISOString();
  const nextStatus = decision === 'reject' ? 'rejected' : 'approved';
  const note = reason || (nextStatus === 'approved' ? 'Verified and approved by second administrator' : 'Rejected by second administrator');

  const approveTx = db.transaction(() => {
    db.prepare(
      `UPDATE transactions SET status = ?, approved_by = ?, approved_by_name = ?, approved_at = ?, rejection_reason = ? WHERE id = ?`
    ).run(nextStatus, req.user!.id, req.user!.fullName, now, nextStatus === 'rejected' ? note : null, id);

    db.prepare(
      `UPDATE approvals SET status = ?, decided_by = ?, decided_by_name = ?, decided_at = ?, decision_reason = ? WHERE transaction_id = ?`
    ).run(nextStatus, req.user!.id, req.user!.fullName, now, note, id);

    if (nextStatus === 'approved') {
      postDoubleEntryForTransaction({
        transactionId: txn.id,
        txnNumber: txn.txn_number,
        date: txn.date,
        type: txn.type,
        fundId: txn.fund_id,
        targetFundId: txn.target_fund_id,
        paymentMethod: txn.payment_method,
        amount: Number(txn.amount),
        memo: txn.description || `${txn.category} — ${txn.party_name}`,
      });
    }

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: nextStatus === 'approved' ? 'TRANSACTION_APPROVED' : 'TRANSACTION_REJECTED',
      entityType: 'approvals',
      entityId: id,
      beforeData: { status: txn.status },
      afterData: { status: nextStatus, approvedBy: req.user!.fullName },
      reason: note,
    });

    addNotification({
      type: nextStatus === 'approved' ? 'new_transaction' : 'approval_rejected',
      title: `Expense ${nextStatus === 'approved' ? 'Approved' : 'Rejected'} (${txn.txn_number})`,
      message: `₹${Number(txn.amount).toLocaleString('en-IN')} (${txn.category}) was ${nextStatus} by ${req.user!.fullName}.`,
      targetRole: 'all',
    });
  });

  approveTx();
  broadcastUpdate('transactions');
  res.json({
    ok: true,
    status: nextStatus,
    transaction: fetchCanonicalTransactionById(id),
  });
});

// Phase 2 Financial Record Protection: Strictly Owner-only reversal (Admins/Members can NEVER alter or delete saved transactions)
app.post('/api/transactions/:id/reverse', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const { reason } = req.body || {};
  if (!reason || String(reason).trim().length < 3) {
    res.status(400).json({ error: 'A clear reason for reversal is mandatory for the permanent audit trail.' });
    return;
  }

  const txn = db.prepare(`SELECT * FROM transactions WHERE id = ?`).get(id) as any;
  if (!txn) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }
  if (txn.status !== 'approved') {
    res.status(400).json({ error: 'Only approved transactions can be reversed.' });
    return;
  }
  if (isMonthLocked(txn.month_key)) {
    res.status(423).json({ error: `Month ${txn.month_key} is closed and locked. Reopen the month first.` });
    return;
  }

  const now = new Date().toISOString();
  const revId = crypto.randomUUID();
  const revNum = generateTxnNumber(getTodayISO());

  const doReversal = db.transaction(() => {
    db.prepare(`UPDATE transactions SET status = 'reversed' WHERE id = ?`).run(id);
    db.prepare(`UPDATE member_payments SET status = 'reversed' WHERE txn_id = ?`).run(id);

    db.prepare(
      `INSERT INTO transactions (
        id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
        bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
        status, created_by, created_by_name, approved_by, approved_by_name, approved_at, reversed_txn_id, is_demo
      ) VALUES (?, ?, ?, ?, ?, 'reversal', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'reversed', ?, ?, ?, ?, ?, ?, 0)`
    ).run(
      revId,
      revNum,
      getTodayISO(),
      now,
      getCurrentMonthKey(),
      `Reversal of ${txn.txn_number}`,
      txn.fund_id,
      txn.target_fund_id,
      txn.bank_account_id,
      txn.payment_method,
      txn.amount,
      txn.party_name,
      txn.member_id,
      `Reversal entry: ${String(reason).trim()}`,
      req.user!.id,
      req.user!.fullName,
      req.user!.id,
      req.user!.fullName,
      now,
      txn.id
    );

    postDoubleEntryForTransaction({
      transactionId: revId,
      txnNumber: revNum,
      date: getTodayISO(),
      type: 'reversal',
      originalType: txn.type,
      fundId: txn.fund_id,
      targetFundId: txn.target_fund_id,
      paymentMethod: txn.payment_method,
      amount: Number(txn.amount),
      memo: `Reversal of ${txn.txn_number}: ${String(reason).trim()}`,
    });

    syncContributionsDuesForAllMembers();

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'TRANSACTION_REVERSED',
      entityType: 'transaction',
      entityId: id,
      beforeData: txn,
      afterData: { status: 'reversed', reversalTxnNumber: revNum },
      reason: String(reason).trim(),
    });
  });

  doReversal();
  broadcastUpdate('transactions');
  res.json({
    ok: true,
    reversalTxnNumber: revNum,
    transaction: fetchCanonicalTransactionById(id),
    reversalTransaction: fetchCanonicalTransactionById(revId),
  });
});

// Phase 2 Financial Record Protection: Owner-Only Authorized Correction Entry (Reversal + Replacement Entry with immutable Audit Log)
app.post('/api/transactions/:id/correct', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const { amount, fundId, paymentMethod, category, partyName, description, date, reason } = req.body || {};
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5) {
    res.status(400).json({ error: 'A clear audit reason (minimum 5 characters) is mandatory for an Owner Correction Entry.' });
    return;
  }

  const txn = db.prepare(`SELECT * FROM transactions WHERE id = ?`).get(id) as any;
  if (!txn) {
    res.status(404).json({ error: 'Original transaction not found.' });
    return;
  }
  if (txn.status !== 'approved') {
    res.status(400).json({ error: 'Only approved transactions can be corrected.' });
    return;
  }
  if (isMonthLocked(txn.month_key)) {
    res.status(423).json({ error: `Month ${txn.month_key} is closed and locked. Reopen the month first.` });
    return;
  }

  const nextAmount = amount !== undefined ? Number(amount) : Number(txn.amount);
  if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
    res.status(400).json({ error: 'Corrected amount must be greater than zero.' });
    return;
  }

  const nextFundId = fundId ? String(fundId).trim() : txn.fund_id;
  const fundExists = db.prepare(`SELECT id FROM funds WHERE id = ?`).get(nextFundId);
  if (!fundExists) {
    res.status(400).json({ error: 'Selected fund does not exist.' });
    return;
  }

  const nextMethod: 'Cash' | 'UPI' | 'Bank' =
    paymentMethod && ['Cash', 'UPI', 'Bank'].includes(String(paymentMethod))
      ? (String(paymentMethod) as 'Cash' | 'UPI' | 'Bank')
      : txn.payment_method;
  const nextDate = date && /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? String(date) : txn.date;
  const nextMonthKey = nextDate.slice(0, 7);
  const nextCategory = category ? String(category).trim().slice(0, 80) : txn.category;
  const nextParty = partyName ? String(partyName).trim().slice(0, 160) : txn.party_name;
  const nextDesc =
    description !== undefined
      ? String(description).trim().slice(0, 500)
      : `${txn.description || ''} [Corrected from ${txn.txn_number}: ${cleanReason}]`.trim().slice(0, 500);

  const now = new Date().toISOString();
  const revId = crypto.randomUUID();
  const revNum = generateTxnNumber(getTodayISO());
  const corrId = crypto.randomUUID();
  const corrNum = generateTxnNumber(nextDate);

  const doCorrection = db.transaction(() => {
    // 1. Mark original transaction reversed (never delete)
    db.prepare(`UPDATE transactions SET status = 'reversed' WHERE id = ?`).run(id);
    db.prepare(`UPDATE member_payments SET status = 'reversed' WHERE txn_id = ?`).run(id);

    // 2. Post official reversal entry
    db.prepare(
      `INSERT INTO transactions (
        id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
        bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
        status, created_by, created_by_name, approved_by, approved_by_name, approved_at, reversed_txn_id, is_demo
      ) VALUES (?, ?, ?, ?, ?, 'reversal', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'reversed', ?, ?, ?, ?, ?, ?, 0)`
    ).run(
      revId,
      revNum,
      getTodayISO(),
      now,
      getCurrentMonthKey(),
      `Reversal of ${txn.txn_number}`,
      txn.fund_id,
      txn.target_fund_id,
      txn.bank_account_id,
      txn.payment_method,
      txn.amount,
      txn.party_name,
      txn.member_id,
      `Owner Correction Reversal: ${cleanReason}`,
      req.user!.id,
      req.user!.fullName,
      req.user!.id,
      req.user!.fullName,
      now,
      txn.id
    );

    postDoubleEntryForTransaction({
      transactionId: revId,
      txnNumber: revNum,
      date: getTodayISO(),
      type: 'reversal',
      originalType: txn.type,
      fundId: txn.fund_id,
      targetFundId: txn.target_fund_id,
      paymentMethod: txn.payment_method,
      amount: Number(txn.amount),
      memo: `Owner Correction Reversal of ${txn.txn_number}: ${cleanReason}`,
    });

    // 3. Post corrected replacement entry
    db.prepare(
      `INSERT INTO transactions (
        id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
        bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
        status, created_by, created_by_name, approved_by, approved_by_name, approved_at, reversed_txn_id, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, 0)`
    ).run(
      corrId,
      corrNum,
      nextDate,
      now,
      nextMonthKey,
      txn.type,
      nextCategory,
      nextFundId,
      txn.target_fund_id,
      nextMethod === 'Cash' ? null : txn.bank_account_id || SINGLE_BANK_ID,
      nextMethod,
      nextAmount,
      nextParty,
      txn.member_id,
      nextDesc,
      txn.receipt_url,
      req.user!.id,
      req.user!.fullName,
      req.user!.id,
      req.user!.fullName,
      now,
      txn.id
    );

    postDoubleEntryForTransaction({
      transactionId: corrId,
      txnNumber: corrNum,
      date: nextDate,
      type: txn.type,
      fundId: nextFundId,
      targetFundId: txn.target_fund_id,
      paymentMethod: nextMethod,
      amount: nextAmount,
      memo: `Owner Corrected Entry replacing ${txn.txn_number}: ${cleanReason}`,
    });

    syncContributionsDuesForAllMembers();

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'OWNER_FINANCIAL_CORRECTION',
      entityType: 'transaction',
      entityId: id,
      beforeData: {
        txnNumber: txn.txn_number,
        amount: txn.amount,
        fundId: txn.fund_id,
        paymentMethod: txn.payment_method,
        partyName: txn.party_name,
      },
      afterData: {
        reversalTxnNumber: revNum,
        correctedTxnId: corrId,
        correctedTxnNumber: corrNum,
        amount: nextAmount,
        fundId: nextFundId,
        paymentMethod: nextMethod,
        partyName: nextParty,
      },
      reason: cleanReason,
    });
  });

  doCorrection();
  broadcastUpdate('transactions');
  res.json({
    ok: true,
    reversalTxnNumber: revNum,
    correctedTxnId: corrId,
    correctedTxnNumber: corrNum,
    transaction: fetchCanonicalTransactionById(id),
    reversalTransaction: fetchCanonicalTransactionById(revId),
    correctedTransaction: fetchCanonicalTransactionById(corrId),
  });
});

// Phase 2 Financial Record Protection: Strictly Owner-only — Admins & Members can NEVER edit or delete saved Fund entries
app.put('/api/transactions/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  let txn = db.prepare(`SELECT * FROM transactions WHERE id = ?`).get(id) as any;

  // Auto-upsert from Firestore fallback if Render SQLite restarted before Owner edited this entry
  if (!txn && req.body?.txnFallback && typeof req.body.txnFallback === 'object') {
    const fb = req.body.txnFallback;
    const fbAmt = Number(fb.amount || req.body?.amount || 0);
    if (Number.isFinite(fbAmt) && fbAmt > 0) {
      const fbDate =
        typeof fb.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fb.date) ? fb.date : getTodayISO();
      const fbMonth = fbDate.slice(0, 7);
      const fbType = ['income', 'expense', 'transfer', 'reversal'].includes(String(fb.type))
        ? String(fb.type)
        : 'income';
      const fbMethod = ['Cash', 'UPI', 'Bank'].includes(String(fb.paymentMethod)) ? String(fb.paymentMethod) : 'Cash';
      const fbFundId = String(fb.fundId || 'masjid_general');
      const fundExists = db.prepare(`SELECT id FROM funds WHERE id = ?`).get(fbFundId);
      const safeFundId = fundExists ? fbFundId : 'masjid_general';
      const fbTxnNo = String(fb.txnNumber || id).slice(0, 48);
      db.prepare(
        `INSERT OR IGNORE INTO transactions (
          id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
          bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
          status, created_by, created_by_name, approved_by, approved_by_name, is_demo
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
      ).run(
        id,
        fbTxnNo,
        fbDate,
        new Date().toISOString(),
        fbMonth,
        fbType,
        String(fb.category || 'General').trim().slice(0, 80),
        safeFundId,
        fb.targetFundId ? String(fb.targetFundId) : null,
        fbMethod === 'Cash' ? null : SINGLE_BANK_ID,
        fbMethod,
        fbAmt,
        String(fb.partyName || 'Committee Member').trim().slice(0, 160),
        fb.memberId ? String(fb.memberId) : null,
        String(fb.description || '').trim().slice(0, 500),
        null,
        ['approved', 'pending_approval', 'rejected', 'reversed'].includes(String(fb.status))
          ? String(fb.status)
          : 'approved',
        String(fb.createdBy || req.user!.id),
        String(fb.createdByName || req.user!.fullName),
        req.user!.id,
        req.user!.fullName
      );
      txn = db.prepare(`SELECT * FROM transactions WHERE id = ?`).get(id) as any;
    }
  }

  if (!txn) {
    res.status(404).json({ error: 'Transaction not found.' });
    return;
  }
  if (txn.status === 'reversed' || txn.status === 'rejected') {
    res.status(400).json({ error: 'Reversed or rejected transactions cannot be edited.' });
    return;
  }
  if (isMonthLocked(txn.month_key)) {
    res.status(423).json({ error: `Month ${txn.month_key} is locked. Reopen it before editing this entry.` });
    return;
  }

  const { category, partyName, description, receiptUrl, reason, amount, date, fundId, paymentMethod } = req.body || {};

  const oldAmount = Number(txn.amount);
  const nextAmount = amount !== undefined && amount !== '' ? Number(amount) : oldAmount;
  if (!Number.isFinite(nextAmount) || nextAmount <= 0 || nextAmount > 100000000) {
    res.status(400).json({ error: 'Amount must be a valid positive number (₹1 to ₹10,00,00,000).' });
    return;
  }

  const nextDate =
    date !== undefined && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())
      ? date.trim()
      : String(txn.date);
  const nextMonthKey = nextDate.slice(0, 7);
  if (nextMonthKey !== txn.month_key && isMonthLocked(nextMonthKey)) {
    res.status(423).json({ error: `Target month ${nextMonthKey} is locked. Reopen it before moving this entry.` });
    return;
  }

  const nextFundId = fundId !== undefined && String(fundId).trim() ? String(fundId).trim() : String(txn.fund_id);
  const fundRow = db.prepare(`SELECT id, name_en FROM funds WHERE id = ?`).get(nextFundId) as any;
  if (!fundRow) {
    res.status(400).json({ error: 'Selected fund account does not exist.' });
    return;
  }

  const nextCategory = category ? String(category).trim().slice(0, 80) : txn.category;
  const restrictedDisallowedForZakat = [
    'Electricity Bills',
    'Water Bills',
    'Construction Expenses',
    'Cleaning Expenses',
    'Imam Salary',
  ];
  if (
    txn.type === 'expense' &&
    (nextFundId === 'zakat' || nextFundId === 'fitra') &&
    restrictedDisallowedForZakat.includes(nextCategory)
  ) {
    res.status(400).json({
      error: `Restricted Fund Rule: ${nextFundId.toUpperCase()} Fund cannot be spent on "${nextCategory}".`,
    });
    return;
  }

  const nextMethod: 'Cash' | 'UPI' | 'Bank' =
    paymentMethod === 'Cash' || paymentMethod === 'UPI' || paymentMethod === 'Bank'
      ? paymentMethod
      : txn.payment_method === 'UPI' || txn.payment_method === 'Bank'
      ? txn.payment_method
      : 'Cash';
  const nextBankId = nextMethod === 'Cash' ? null : SINGLE_BANK_ID;

  const nextParty = partyName ? String(partyName).trim().slice(0, 160) : txn.party_name;
  const nextDesc = description !== undefined ? String(description).trim().slice(0, 500) : txn.description;
  let nextReceipt = txn.receipt_url;
  if (receiptUrl !== undefined) {
    const candidate = String(receiptUrl || '').trim();
    if (candidate && !isSafeMediaUrl(candidate)) {
      res.status(400).json({ error: 'Invalid receipt URL.' });
      return;
    }
    nextReceipt = candidate || null;
  }

  const cleanReason =
    String(reason || '').trim().slice(0, 400) ||
    `Owner edited fund entry ${txn.txn_number}: ₹${oldAmount} → ₹${nextAmount}`;
  const nowISO = new Date().toISOString();

  const applyEdit = db.transaction(() => {
    db.prepare(
      `UPDATE transactions
       SET date = ?, month_key = ?, fund_id = ?, bank_account_id = ?, payment_method = ?,
           amount = ?, category = ?, party_name = ?, description = ?, receipt_url = ?
       WHERE id = ?`
    ).run(
      nextDate,
      nextMonthKey,
      nextFundId,
      nextBankId,
      nextMethod,
      nextAmount,
      nextCategory,
      nextParty,
      nextDesc,
      nextReceipt,
      id
    );

    // Rebuild double-entry journal lines atomically so Trial Balance & Fund/Bank/Cash balances stay 100% reconciled
    db.prepare(`DELETE FROM double_entry_lines WHERE transaction_id = ?`).run(id);
    if (txn.status === 'approved') {
      postDoubleEntryForTransaction({
        transactionId: id,
        txnNumber: txn.txn_number,
        date: nextDate,
        type: txn.type as 'income' | 'expense' | 'transfer' | 'reversal',
        fundId: nextFundId,
        targetFundId: txn.target_fund_id || null,
        paymentMethod: nextMethod,
        amount: nextAmount,
        memo: nextDesc || `${nextCategory} — ${nextParty}`,
      });
    }

    // Keep linked member_payments synchronized if this entry was a member contribution
    if (txn.txn_number && Math.abs(nextAmount - oldAmount) > 0.001) {
      const linkedPays = db
        .prepare(`SELECT id, amount FROM member_payments WHERE txn_number = ? ORDER BY id ASC`)
        .all(txn.txn_number) as Array<{ id: string; amount: number }>;
      if (linkedPays.length === 1) {
        db.prepare(`UPDATE member_payments SET amount = ?, paid_date = ?, payment_method = ? WHERE id = ?`).run(
          nextAmount,
          nextDate,
          nextMethod,
          linkedPays[0].id
        );
        syncContributionsDuesForAllMembers();
      } else if (linkedPays.length > 1 && oldAmount > 0) {
        const ratio = nextAmount / oldAmount;
        let allocated = 0;
        linkedPays.forEach((lp, idx) => {
          const updatedVal =
            idx === linkedPays.length - 1
              ? Math.max(0, Math.round((nextAmount - allocated) * 100) / 100)
              : Math.max(0, Math.round(Number(lp.amount) * ratio * 100) / 100);
          allocated += updatedVal;
          db.prepare(`UPDATE member_payments SET amount = ?, paid_date = ?, payment_method = ? WHERE id = ?`).run(
            updatedVal,
            nextDate,
            nextMethod,
            lp.id
          );
        });
        syncContributionsDuesForAllMembers();
      }
    }

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'FUND_ENTRY_EDITED',
      entityType: 'transaction',
      entityId: id,
      beforeData: {
        txnNumber: txn.txn_number,
        date: txn.date,
        fundId: txn.fund_id,
        paymentMethod: txn.payment_method,
        amount: oldAmount,
        category: txn.category,
        partyName: txn.party_name,
        description: txn.description,
      },
      afterData: {
        txnNumber: txn.txn_number,
        date: nextDate,
        fundId: nextFundId,
        paymentMethod: nextMethod,
        oldAmount,
        newAmount: nextAmount,
        amountDelta: Math.round((nextAmount - oldAmount) * 100) / 100,
        category: nextCategory,
        partyName: nextParty,
        description: nextDesc,
        editedByOwnerId: req.user!.id,
        editedByOwnerName: req.user!.fullName,
        editedAt: nowISO,
      },
      reason: cleanReason,
    });
  });

  applyEdit();
  broadcastUpdate('transactions');
  broadcastUpdate('funds');
  res.json({
    ok: true,
    transaction: fetchCanonicalTransactionById(id),
    funds: computeFunds(),
    audit: {
      action: 'FUND_ENTRY_EDITED',
      txnNumber: txn.txn_number,
      oldAmount,
      newAmount: nextAmount,
      date: nextDate,
      ownerId: req.user!.id,
      ownerName: req.user!.fullName,
      reason: cleanReason,
      timestamp: nowISO,
    },
  });
});

// Phase 2 Financial Record Protection: Strictly Owner-only Fund Entry Deletion with Auto-Recalculation & Audit Trail
app.delete('/api/transactions/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const txn = db.prepare(`SELECT * FROM transactions WHERE id = ?`).get(id) as any;
  const cleanReason =
    String(req.body?.reason || req.query?.reason || '').trim().slice(0, 400) ||
    `Owner permanently deleted fund entry ${txn?.txn_number || id}`;
  const nowISO = new Date().toISOString();

  if (!txn) {
    broadcastUpdate('transactions');
    broadcastUpdate('funds');
    res.json({
      ok: true,
      deletedId: id,
      syncedFromCacheReset: true,
      funds: computeFunds(),
      audit: {
        action: 'FUND_ENTRY_DELETED',
        txnNumber: id,
        oldAmount: Number(req.body?.oldAmount || 0),
        newAmount: 0,
        date: getTodayISO(),
        ownerId: req.user!.id,
        ownerName: req.user!.fullName,
        reason: cleanReason,
        timestamp: nowISO,
      },
    });
    return;
  }

  if (isMonthLocked(txn.month_key)) {
    res.status(423).json({ error: `Month ${txn.month_key} is locked. Reopen it before deleting this entry.` });
    return;
  }

  const oldAmount = Number(txn.amount);
  const runDelete = db.transaction(() => {
    db.prepare(`DELETE FROM double_entry_lines WHERE transaction_id = ?`).run(id);
    db.prepare(`DELETE FROM approvals WHERE transaction_id = ?`).run(id);
    if (txn.txn_number) {
      const removedPays = db.prepare(`DELETE FROM member_payments WHERE txn_number = ?`).run(txn.txn_number);
      if (removedPays.changes > 0) {
        syncContributionsDuesForAllMembers();
      }
    }
    db.prepare(`DELETE FROM transactions WHERE id = ?`).run(id);

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'FUND_ENTRY_DELETED',
      entityType: 'transaction',
      entityId: id,
      beforeData: {
        txnNumber: txn.txn_number,
        date: txn.date,
        type: txn.type,
        fundId: txn.fund_id,
        paymentMethod: txn.payment_method,
        amount: oldAmount,
        category: txn.category,
        partyName: txn.party_name,
        description: txn.description,
      },
      afterData: {
        deleted: true,
        oldAmount,
        newAmount: 0,
        date: txn.date,
        deletedByOwnerId: req.user!.id,
        deletedByOwnerName: req.user!.fullName,
        deletedAt: nowISO,
      },
      reason: cleanReason,
    });
  });

  runDelete();
  broadcastUpdate('transactions');
  broadcastUpdate('funds');
  res.json({
    ok: true,
    deletedId: id,
    funds: computeFunds(),
    audit: {
      action: 'FUND_ENTRY_DELETED',
      txnNumber: txn.txn_number,
      oldAmount,
      newAmount: 0,
      date: txn.date,
      ownerId: req.user!.id,
      ownerName: req.user!.fullName,
      reason: cleanReason,
      timestamp: nowISO,
    },
  });
});

// ---------- IMAM & TEACHERS SALARIES ----------
app.get('/api/salaries', requireAuth, (_req, res) => {
  res.json({ staff: computeStaffSalaries() });
});

app.post('/api/salaries/staff', requireAuth, requireAdmin, (req, res) => {
  const { name, designation, institution, monthlySalary, joiningDate, phone } = req.body || {};
  if (!name || !designation || !monthlySalary) {
    res.status(400).json({ error: 'Staff name, designation, and monthly salary are required.' });
    return;
  }
  const inst = institution === 'masjid' ? 'masjid' : 'madrasa';
  const fundId = inst === 'masjid' ? 'masjid_general' : 'madrasa_general';
  const id = `stf_${crypto.randomUUID().slice(0, 8)}`;

  db.prepare(
    `INSERT INTO staff (id, name, designation, institution, fund_id, monthly_salary, joining_date, phone, status, is_demo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 0)`
  ).run(id, String(name).trim(), String(designation).trim(), inst, fundId, Number(monthlySalary), joiningDate || getTodayISO(), phone || '');

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'STAFF_ADDED',
    entityType: 'salaries',
    entityId: id,
    afterData: { name, designation, institution: inst, monthlySalary: Number(monthlySalary) },
    reason: 'New Imam / Madrasa teacher added to payroll',
  });

  broadcastUpdate('salaries');
  const savedStaff = computeStaffSalaries().find((s) => s.id === id) || null;
  res.status(201).json({ id, staffMember: savedStaff });
});

app.post('/api/salaries/pay', requireAuth, requirePermission('canManageSalaries'), (req, res) => {
  const { staffId, monthKey, amount, paymentDate, paymentMethod, reference } = req.body || {};
  const staff = db.prepare(`SELECT * FROM staff WHERE id = ?`).get(staffId) as any;
  if (!staff) {
    res.status(404).json({ error: 'Staff member not found.' });
    return;
  }
  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) {
    res.status(400).json({ error: 'Positive salary payment amount is required.' });
    return;
  }

  const payDate = paymentDate || getTodayISO();
  const targetMonth = monthKey || getCurrentMonthKey();
  const payMonthKey = payDate.slice(0, 7);

  if (isMonthLocked(payMonthKey)) {
    res.status(423).json({ error: `Month ${payMonthKey} is closed and locked.` });
    return;
  }

  const method: 'Cash' | 'UPI' | 'Bank' = paymentMethod === 'UPI' || paymentMethod === 'Bank' ? paymentMethod : 'Cash';
  const bankId = method === 'Cash' ? null : SINGLE_BANK_ID;

  const txnId = crypto.randomUUID();
  const txnNumber = generateTxnNumber(payDate);
  const now = new Date().toISOString();
  const memo = `Salary payment for ${targetMonth}${reference ? ` · Ref: ${reference}` : ''}`;

  const payTx = db.transaction(() => {
    db.prepare(
      `INSERT INTO transactions (
        id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
        bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
        status, created_by, created_by_name, approved_by, approved_by_name, approved_at, is_demo
      ) VALUES (?, ?, ?, ?, ?, 'expense', ?, ?, NULL, ?, ?, ?, ?, NULL, ?, NULL, 'approved', ?, ?, ?, ?, ?, 0)`
    ).run(
      txnId,
      txnNumber,
      payDate,
      now,
      payMonthKey,
      staff.institution === 'masjid' ? 'Imam Salary' : "Teachers' Salaries",
      staff.fund_id,
      bankId,
      method,
      numAmount,
      `${staff.name} (${staff.designation})`,
      memo,
      req.user!.id,
      req.user!.fullName,
      req.user!.id,
      req.user!.fullName,
      now
    );

    postDoubleEntryForTransaction({
      transactionId: txnId,
      txnNumber,
      date: payDate,
      type: 'expense',
      fundId: staff.fund_id,
      paymentMethod: method,
      amount: numAmount,
      memo,
    });

    db.prepare(
      `INSERT INTO salaries (id, staff_id, month_key, amount, payment_date, payment_method, reference, txn_id, txn_number, recorded_by_name, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(crypto.randomUUID(), staff.id, targetMonth, numAmount, payDate, method, reference || txnNumber, txnId, txnNumber, req.user!.fullName);

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'SALARY_PAID',
      entityType: 'salaries',
      entityId: staff.id,
      afterData: { staffName: staff.name, monthKey: targetMonth, amount: numAmount, method, txnNumber },
      reason: `Salary disbursed for ${targetMonth}`,
    });

    addNotification({
      type: 'salary_payment',
      title: `Salary Paid — ${staff.name}`,
      message: `₹${numAmount.toLocaleString('en-IN')} paid for ${targetMonth} via ${method} (${txnNumber}).`,
      targetRole: 'all',
    });
  });

  payTx();
  broadcastUpdate('salaries');
  const savedStaff = computeStaffSalaries().find((s) => s.id === staff.id) || null;
  res.status(201).json({
    txnNumber,
    staffMember: savedStaff,
    transaction: fetchCanonicalTransactionById(txnId),
  });
});

// ---------- SECURE IMAGE UPLOADS (UPI QR & PAYMENT RECEIPTS) ----------
const ALLOWED_UPLOAD_FILENAME = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/;
const SAFE_DATA_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/;
const UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$/;
const UTR_REGEX = /^[a-zA-Z0-9-]{6,40}$/;

function isSafeMediaUrl(url: string): boolean {
  const trimmed = String(url || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/assets/') || trimmed.startsWith('/api/uploads/')) return true;
  if (trimmed.startsWith('https://firebasestorage.googleapis.com/')) return true;
  if (SAFE_DATA_IMAGE_REGEX.test(trimmed)) return true;
  return false;
}

app.post('/api/uploads/image', requireAuth, (req, res) => {
  const { dataUrl, purpose } = req.body || {};
  const uploadPurpose =
    purpose === 'upi_qr'
      ? 'upi_qr'
      : purpose === 'app_logo'
      ? 'app_logo'
      : purpose === 'meeting_photo'
      ? 'meeting_photo'
      : 'payment_receipt';

  if (
    (uploadPurpose === 'upi_qr' || uploadPurpose === 'app_logo' || uploadPurpose === 'meeting_photo') &&
    !isAdminRole(req.user!.role)
  ) {
    res.status(403).json({ error: 'Only authorized administrators can upload official committee images.' });
    return;
  }

  if (typeof dataUrl !== 'string') {
    res.status(400).json({ error: 'Valid image file is required.' });
    return;
  }

  const match = dataUrl.trim().match(SAFE_DATA_IMAGE_REGEX);
  if (!match) {
    res.status(400).json({ error: 'Only PNG, JPG, JPEG, or WebP images are permitted.' });
    return;
  }

  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > 3 * 1024 * 1024) {
    res.status(400).json({ error: 'Image size must be between 1 byte and 3 MB.' });
    return;
  }

  const fileName = `${uploadPurpose}_${crypto.randomUUID().replace(/-/g, '')}.${ext}`;
  const resolved = path.resolve(UPLOADS_DIR, fileName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    res.status(400).json({ error: 'Invalid upload destination.' });
    return;
  }

  fs.writeFileSync(resolved, buffer);
  res.status(201).json({ url: `/api/uploads/${fileName}`, fileName, sizeBytes: buffer.length });
});

app.get('/api/uploads/:fileName', (req, res) => {
  const fileName = String(req.params.fileName || '');
  if (!ALLOWED_UPLOAD_FILENAME.test(fileName)) {
    res.status(400).json({ error: 'Invalid file name.' });
    return;
  }
  const resolved = path.resolve(UPLOADS_DIR, fileName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const ext = path.extname(fileName).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  res.setHeader('Content-Type', mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(resolved);
});

// ---------- SINGLE PHYSICAL BANK ACCOUNT, UPI QR SETTINGS & PAYMENT VERIFICATION ----------
app.get('/api/banks', requireAuth, (_req, res) => {
  res.json({
    bankAccounts: computeBankAccounts(),
    cashBalance: computeCashBalance(),
    reconciliation: computeDoubleEntryTrialBalance(),
  });
});

app.put('/api/banks/:id', requireAuth, requirePermission('canManageBankQr'), (req, res) => {
  const { id } = req.params;
  const existing = db.prepare(`SELECT * FROM bank_accounts WHERE id = ?`).get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Bank account not found.' });
    return;
  }
  const { bankName, accountName, accountNumber, ifsc, branch, upiId, qrCodeUrl, instructions } = req.body || {};
  const cleanUpi = String(upiId || existing.upi_id || '').trim();
  if (!UPI_ID_REGEX.test(cleanUpi)) {
    res.status(400).json({ error: 'Please enter a valid UPI ID (e.g., boim-617606410026@boi).' });
    return;
  }

  let nextQrUrl = existing.qr_code_url || '';
  if (qrCodeUrl !== undefined) {
    const candidateQr = String(qrCodeUrl || '').trim();
    if (candidateQr && !isSafeMediaUrl(candidateQr)) {
      res.status(400).json({ error: 'Invalid UPI QR image URL. Upload a PNG/JPG/WebP image.' });
      return;
    }
    nextQrUrl = candidateQr;
  }

  db.prepare(
    `UPDATE bank_accounts
     SET bank_name = ?, account_name = ?, account_number = ?, ifsc = ?, branch = ?, upi_id = ?, qr_code_url = ?, instructions = ?
     WHERE id = ?`
  ).run(
    String(bankName || existing.bank_name).trim().slice(0, 120),
    String(accountName || existing.account_name).trim().slice(0, 160),
    String(accountNumber || existing.account_number).trim().slice(0, 40),
    String(ifsc || existing.ifsc).trim().toUpperCase().slice(0, 20),
    String(branch || existing.branch).trim().slice(0, 120),
    cleanUpi.slice(0, 120),
    nextQrUrl.slice(0, 500),
    instructions !== undefined ? String(instructions).trim().slice(0, 500) : existing.instructions,
    id
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'BANK_UPI_SETTINGS_UPDATED',
    entityType: 'bank_accounts',
    entityId: id,
    beforeData: {
      bankName: existing.bank_name,
      accountName: existing.account_name,
      upiId: existing.upi_id,
      qrCodeUrl: existing.qr_code_url,
    },
    afterData: {
      bankName: bankName || existing.bank_name,
      accountName: accountName || existing.account_name,
      upiId: cleanUpi,
      qrCodeUrl: nextQrUrl,
    },
    reason: 'Updated official committee Bank UPI & QR Code settings',
  });

  broadcastUpdate('banks');
  const savedBank = computeBankAccounts().find((b) => b.id === id) || null;
  res.json({ ok: true, qrCodeUrl: nextQrUrl, bankAccount: savedBank });
});

app.get('/api/submissions', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT ps.*, m.member_code, m.full_name as member_name, b.bank_name, f.name_en as fund_name
       FROM payment_submissions ps
       LEFT JOIN members m ON m.id = ps.member_id
       LEFT JOIN bank_accounts b ON b.id = ps.bank_account_id
       LEFT JOIN funds f ON f.id = ps.fund_id
       ORDER BY ps.submitted_at DESC`
    )
    .all() as Array<any>;

  const utrCounts = new Map<string, number>();
  for (const r of rows) {
    const key = String(r.utr_reference || '').trim().toLowerCase();
    if (key) utrCounts.set(key, (utrCounts.get(key) || 0) + 1);
  }

  const filtered = isAdminRole(req.user!.role)
    ? rows
    : rows.filter((r) => r.member_id === req.user!.memberId || r.member_id === req.user!.id);

  res.json({
    submissions: filtered.map((r) => {
      const utrKey = String(r.utr_reference || '').trim().toLowerCase();
      return {
        id: r.id,
        memberId: r.member_id,
        memberCode: r.member_code || 'DONOR',
        memberName: r.member_name || r.donor_name || 'Committee Donor',
        donorName: r.donor_name || r.member_name || '',
        paymentCategory: r.payment_category || 'monthly_contribution',
        amount: Number(r.amount),
        months: JSON.parse(r.months_json || '[]'),
        bankAccountId: r.bank_account_id,
        bankName: r.bank_name,
        fundId: r.fund_id,
        fundName: r.fund_name || r.fund_id,
        utrReference: r.utr_reference,
        screenshotUrl: r.screenshot_url,
        notes: r.notes,
        status: r.status,
        submittedAt: r.submitted_at,
        verifiedBy: r.verified_by,
        verifiedByName: r.verified_by_name,
        verifiedAt: r.verified_at,
        rejectionNote: r.rejection_note,
        linkedTxnNumber: r.linked_txn_number,
        receiptNumber: r.receipt_number || null,
        bankVerifiedConfirmed: Boolean(r.bank_verified_confirmed),
        isDuplicateUtr: (utrCounts.get(utrKey) || 0) > 1,
        isDemo: Boolean(r.is_demo),
      };
    }),
  });
});

app.post('/api/submissions', requireAuth, (req, res) => {
  const { memberId, amount, months, fundId, paymentCategory, utrReference, screenshotUrl, notes } = req.body || {};
  let targetMemberId = isAdminRole(req.user!.role) ? memberId || req.user!.memberId : req.user!.memberId;

  if (!targetMemberId && !isAdminRole(req.user!.role)) {
    const autoMemberId = `mem_fb_${req.user!.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 14)}`;
    const existingAuto = db.prepare(`SELECT id FROM members WHERE id = ?`).get(autoMemberId) as any;
    if (!existingAuto) {
      const donorCode = `D-${req.user!.username.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase()}`;
      db.prepare(
        `INSERT INTO members (id, member_code, full_name, phone, village, monthly_amount, joining_date, status, is_demo)
         VALUES (?, ?, ?, '', 'Ragdih', 500, ?, 'inactive', 0)`
      ).run(autoMemberId, donorCode, req.user!.fullName, getTodayISO());
      db.prepare(`UPDATE users SET member_id = ? WHERE id = ?`).run(autoMemberId, req.user!.id);
    }
    targetMemberId = autoMemberId;
  }

  if (!targetMemberId) {
    res.status(400).json({ error: 'Member profile is required to submit a payment proof.' });
    return;
  }

  const numAmount = Number(amount);
  if (!Number.isFinite(numAmount) || numAmount < 1 || numAmount > 10000000) {
    res.status(400).json({ error: 'Please enter a valid payment amount (₹1 to ₹1,00,00,000).' });
    return;
  }

  const cleanUtr = String(utrReference || '').trim().replace(/\s+/g, '');
  if (!UTR_REGEX.test(cleanUtr) || /^(\d)\1+$/.test(cleanUtr)) {
    res.status(400).json({
      error: 'Invalid UPI Transaction ID / UTR Number. Enter a valid 6–40 character alphanumeric reference from your UPI app.',
    });
    return;
  }

  if (!screenshotUrl || !isSafeMediaUrl(String(screenshotUrl))) {
    res.status(400).json({ error: 'Please upload a valid PNG, JPG, or WebP payment receipt screenshot.' });
    return;
  }

  const targetFundId = String(fundId || 'masjid_general').trim();
  const fundRow = db.prepare(`SELECT id, name_en FROM funds WHERE id = ?`).get(targetFundId) as
    | { id: string; name_en: string }
    | undefined;
  if (!fundRow) {
    res.status(400).json({ error: 'Selected donation fund does not exist.' });
    return;
  }

  const dupRow = db
    .prepare(
      `SELECT id, status, linked_txn_number FROM payment_submissions
       WHERE LOWER(TRIM(utr_reference)) = LOWER(?) AND status IN ('pending_verification', 'verified')
       LIMIT 1`
    )
    .get(cleanUtr) as any;
  if (dupRow) {
    res.status(409).json({
      error: `Duplicate UTR / Transaction ID (${cleanUtr}) detected. This reference is already ${
        dupRow.status === 'verified' ? `verified (${dupRow.linked_txn_number || 'posted'})` : 'pending administrator verification'
      }.`,
    });
    return;
  }

  const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(targetMemberId) as any;
  if (!member) {
    res.status(404).json({ error: 'Member record not found.' });
    return;
  }

  const category: 'monthly_contribution' | 'donation' =
    paymentCategory === 'donation' ? 'donation' : 'monthly_contribution';
  const id = `sub_${crypto.randomUUID().slice(0, 8)}`;
  const monthArr =
    category === 'monthly_contribution'
      ? Array.isArray(months) && months.length > 0
        ? months.map((m: unknown) => String(m).trim()).filter((m: string) => /^[0-9]{4}-[0-9]{2}$/.test(m))
        : [getCurrentMonthKey()]
      : [];

  const finalMonths = category === 'monthly_contribution' && monthArr.length === 0 ? [getCurrentMonthKey()] : monthArr;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO payment_submissions (
      id, member_id, donor_name, payment_category, amount, months_json, bank_account_id,
      fund_id, utr_reference, screenshot_url, notes, status, submitted_at, bank_verified_confirmed, is_demo
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_verification', ?, 0, 0)`
  ).run(
    id,
    targetMemberId,
    member.full_name,
    category,
    numAmount,
    JSON.stringify(finalMonths),
    SINGLE_BANK_ID,
    fundRow.id,
    cleanUtr,
    String(screenshotUrl).trim(),
    String(notes || '').trim().slice(0, 400),
    now
  );

  addNotification({
    type: 'payment_submission',
    title: `Pending UPI ${category === 'donation' ? 'Donation' : 'Contribution'} — ${member.full_name}`,
    message: `₹${numAmount.toLocaleString('en-IN')} to ${fundRow.name_en} (UTR: ${cleanUtr}) submitted for manual bank statement verification. Official balance unchanged until approved.`,
    targetRole: 'admin',
  });

  broadcastUpdate('submissions');
  res.status(201).json({
    id,
    status: 'pending_verification',
    fundName: fundRow.name_en,
    utrReference: cleanUtr,
    submittedAt: now,
    submission: {
      id,
      memberId: targetMemberId,
      memberCode: member.member_code || 'DONOR',
      memberName: member.full_name,
      donorName: member.full_name,
      paymentCategory: category,
      amount: numAmount,
      months: finalMonths,
      bankAccountId: SINGLE_BANK_ID,
      fundId: fundRow.id,
      fundName: fundRow.name_en,
      utrReference: cleanUtr,
      screenshotUrl: String(screenshotUrl).trim(),
      notes: String(notes || '').trim().slice(0, 400),
      status: 'pending_verification',
      submittedAt: now,
      bankVerifiedConfirmed: false,
      isDemo: false,
    },
  });
});

app.post('/api/submissions/:id/verify', requireAuth, requireAdmin, (req, res) => {
  const { id } = req.params;
  const { decision, rejectionNote, bankStatementChecked } = req.body || {};
  const sub = db.prepare(`SELECT * FROM payment_submissions WHERE id = ?`).get(id) as any;
  if (!sub) {
    res.status(404).json({ error: 'Payment submission not found.' });
    return;
  }
  if (sub.status !== 'pending_verification') {
    res.status(400).json({ error: 'This payment submission has already been processed.' });
    return;
  }

  const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(sub.member_id) as any;
  const fundRow = db.prepare(`SELECT id, name_en, is_restricted FROM funds WHERE id = ?`).get(sub.fund_id) as any;
  const now = new Date().toISOString();

  if (decision === 'reject') {
    const reasonText = String(rejectionNote || '').trim();
    if (reasonText.length < 5) {
      res.status(400).json({ error: 'Please provide a clear rejection reason (at least 5 characters) for the audit log.' });
      return;
    }

    db.prepare(
      `UPDATE payment_submissions
       SET status = 'rejected', verified_by = ?, verified_by_name = ?, verified_at = ?, rejection_note = ?, bank_verified_confirmed = 0
       WHERE id = ?`
    ).run(req.user!.id, req.user!.fullName, now, reasonText.slice(0, 400), id);

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'PAYMENT_SUBMISSION_REJECTED',
      entityType: 'payment_submissions',
      entityId: id,
      beforeData: { status: 'pending_verification', utrReference: sub.utr_reference, amount: sub.amount, fundId: sub.fund_id },
      afterData: { status: 'rejected', rejectionNote: reasonText },
      reason: reasonText,
    });

    addNotification({
      type: 'payment_rejected',
      title: 'UPI Payment Submission Rejected',
      message: `Your ₹${Number(sub.amount).toLocaleString('en-IN')} payment (UTR: ${sub.utr_reference}) was rejected: ${reasonText}.`,
      targetRole: 'member',
      targetMemberId: sub.member_id,
    });

    broadcastUpdate('submissions');
    res.json({ ok: true, status: 'rejected' });
    return;
  }

  if (bankStatementChecked !== true) {
    res.status(400).json({
      error: 'Manual Bank Verification Required: Confirm that the exact UPI credit and UTR match your Bank of India statement before approving.',
    });
    return;
  }

  const verifiedDup = db
    .prepare(
      `SELECT id, linked_txn_number FROM payment_submissions
       WHERE id != ? AND LOWER(TRIM(utr_reference)) = LOWER(?) AND status = 'verified'
       LIMIT 1`
    )
    .get(id, String(sub.utr_reference || '').trim()) as any;
  if (verifiedDup) {
    res.status(409).json({
      error: `Duplicate UTR blocked: Reference ${sub.utr_reference} was already verified under ${verifiedDup.linked_txn_number}. Reject this duplicate entry instead.`,
    });
    return;
  }

  const months: string[] = JSON.parse(sub.months_json || '[]');
  const isMonthlyContrib = (sub.payment_category || 'monthly_contribution') === 'monthly_contribution';
  const perMonth = months.length > 0 ? Number(sub.amount) / months.length : Number(sub.amount);
  const payDate = getTodayISO();
  const txnId = crypto.randomUUID();
  const txnNumber = generateTxnNumber(payDate);
  const receiptNumber = generateReceiptNumber(payDate);
  const categoryLabel = isMonthlyContrib ? 'Monthly Member Contribution' : `UPI Fund Donation (${fundRow?.name_en || sub.fund_id})`;
  const memo = isMonthlyContrib
    ? `Verified UPI contribution · UTR: ${sub.utr_reference} · Receipt: ${receiptNumber} · Months: ${months.join(', ')}`
    : `Verified UPI donation to ${fundRow?.name_en || sub.fund_id} · UTR: ${sub.utr_reference} · Receipt: ${receiptNumber}`;

  const verifyTx = db.transaction(() => {
    db.prepare(
      `INSERT INTO transactions (
        id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id,
        bank_account_id, payment_method, amount, party_name, member_id, description, receipt_url,
        status, created_by, created_by_name, approved_by, approved_by_name, approved_at, is_demo
      ) VALUES (?, ?, ?, ?, ?, 'income', ?, ?, NULL, ?, 'UPI', ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, 0)`
    ).run(
      txnId,
      txnNumber,
      payDate,
      now,
      payDate.slice(0, 7),
      categoryLabel,
      sub.fund_id || 'masjid_general',
      SINGLE_BANK_ID,
      sub.amount,
      member ? `${member.full_name} (${member.member_code})` : sub.donor_name || 'Committee Donor',
      member?.id || null,
      memo,
      sub.screenshot_url,
      req.user!.id,
      req.user!.fullName,
      req.user!.id,
      req.user!.fullName,
      now
    );

    postDoubleEntryForTransaction({
      transactionId: txnId,
      txnNumber,
      date: payDate,
      type: 'income',
      fundId: sub.fund_id || 'masjid_general',
      paymentMethod: 'UPI',
      amount: Number(sub.amount),
      memo,
    });

    if (isMonthlyContrib && member && months.length > 0) {
      const insPay = db.prepare(
        `INSERT INTO member_payments (id, member_id, month_key, amount, paid_date, payment_method, txn_id, txn_number, status, is_demo)
         VALUES (?, ?, ?, ?, ?, 'UPI', ?, ?, 'verified', 0)`
      );
      for (const mk of months) {
        insPay.run(crypto.randomUUID(), member.id, mk, perMonth, payDate, txnId, txnNumber);
      }
      syncContributionsDuesForAllMembers();
      db.prepare(`UPDATE reminder_logs SET status = 'stopped_paid' WHERE target_member_id = ? AND status = 'sent'`).run(member.id);
    }

    db.prepare(
      `UPDATE payment_submissions
       SET status = 'verified', verified_by = ?, verified_by_name = ?, verified_at = ?,
           linked_txn_number = ?, receipt_number = ?, bank_verified_confirmed = 1
       WHERE id = ?`
    ).run(req.user!.id, req.user!.fullName, now, txnNumber, receiptNumber, id);

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'PAYMENT_SUBMISSION_VERIFIED',
      entityType: 'payment_submissions',
      entityId: id,
      beforeData: { status: 'pending_verification', utrReference: sub.utr_reference },
      afterData: {
        status: 'verified',
        txnNumber,
        receiptNumber,
        amount: sub.amount,
        fundId: sub.fund_id,
        paymentCategory: sub.payment_category || 'monthly_contribution',
        bankVerifiedConfirmed: true,
        months,
      },
      reason: `UPI UTR ${sub.utr_reference} verified against physical Bank of India statement — Receipt ${receiptNumber}`,
    });

    addNotification({
      type: 'payment_verified',
      title: `Official Payment Receipt Issued (${receiptNumber})`,
      message: `Your ₹${Number(sub.amount).toLocaleString('en-IN')} UPI payment to ${fundRow?.name_en || sub.fund_id} (UTR: ${sub.utr_reference}) has been verified against bank statement. Receipt: ${receiptNumber}.`,
      targetRole: 'member',
      targetMemberId: sub.member_id,
    });
  });

  verifyTx();
  broadcastUpdate('submissions');
  const updatedMember = member ? computeMembers(false).find((m) => m.id === member.id) || null : null;
  res.json({
    ok: true,
    status: 'verified',
    txnNumber,
    receiptNumber,
    transaction: fetchCanonicalTransactionById(txnId),
    member: updatedMember,
  });
});

// ---------- COMMITTEE MEMBERS ----------
app.get('/api/committee', requireAuth, (_req, res) => {
  const rows = db
    .prepare(`SELECT * FROM committee_members ORDER BY is_active DESC, appointment_date DESC`)
    .all() as Array<any>;

  const leadership = resolveCommitteeLeadership();
  res.json({
    positions: rows.map((r) => ({
      id: r.id,
      roleKey: r.role_key,
      designationEn: r.designation_en,
      designationHi: r.designation_hi,
      designationUr: r.designation_ur,
      fullName: r.full_name,
      phone: r.phone,
      photoUrl:
        r.role_key === 'sadar'
          ? leadership.sadar.photoUrl
          : r.role_key === 'secretary'
          ? leadership.secretary.photoUrl
          : '',
      appointmentDate: r.appointment_date,
      termStart: r.term_start,
      termEnd: r.term_end,
      isActive: Boolean(r.is_active),
      updatedByName: r.updated_by_name,
      updatedAt: r.updated_at,
      isDemo: Boolean(r.is_demo),
    })),
    leadership,
  });
});

// Dedicated Sadar & Secretary leadership editor (Owner / Primary Admin only — zero impact on accounting or members)
app.put('/api/committee/leadership', requireAuth, (req, res) => {
  if (!isPrimaryAdminOrOwner(req.user!.role)) {
    res.status(403).json({
      error: 'Forbidden: Only the Committee Owner or Primary Admin (Sadar) can update Sadar & Secretary leadership details.',
    });
    return;
  }

  const body = req.body || {};
  const sadarName = String(body.sadarName ?? '').trim().slice(0, 120);
  const sadarPhone = String(body.sadarPhone ?? '').trim().slice(0, 24);
  const sadarPhotoUrl = isSafePhotoOrLogoUrl(body.sadarPhotoUrl);
  const secretaryName = String(body.secretaryName ?? '').trim().slice(0, 120);
  const secretaryPhone = String(body.secretaryPhone ?? '').trim().slice(0, 24);
  const secretaryPhotoUrl = isSafePhotoOrLogoUrl(body.secretaryPhotoUrl);

  const beforeLeadership = resolveCommitteeLeadership();
  const now = new Date().toISOString();
  const todayISO = getTodayISO();
  const defaultTermEnd = `${Number(todayISO.slice(0, 4)) + 2}${todayISO.slice(4)}`;

  const updatedPositions: Array<any> = [];

  const saveTx = db.transaction(() => {
    const upsertSetting = db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)`);
    upsertSetting.run('sadarName', sadarName);
    upsertSetting.run('sadarPhone', sadarPhone);
    upsertSetting.run('sadarPhotoUrl', sadarPhotoUrl);
    upsertSetting.run('secretaryName', secretaryName);
    upsertSetting.run('secretaryPhone', secretaryPhone);
    upsertSetting.run('secretaryPhotoUrl', secretaryPhotoUrl);

    const syncRolePosition = (
      roleKey: 'sadar' | 'secretary',
      fullName: string,
      phone: string,
      en: string,
      hi: string,
      ur: string
    ) => {
      if (!fullName) return;
      const active = db
        .prepare(`SELECT * FROM committee_members WHERE role_key = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1`)
        .get(roleKey) as any;

      if (active) {
        db.prepare(
          `UPDATE committee_members
           SET full_name = ?, phone = ?, updated_by_name = ?, updated_at = ?, is_demo = 0
           WHERE id = ?`
        ).run(fullName, phone, req.user!.fullName, now, active.id);
        updatedPositions.push(db.prepare(`SELECT * FROM committee_members WHERE id = ?`).get(active.id));
      } else {
        const newId = `pos_${roleKey}_${crypto.randomUUID().slice(0, 6)}`;
        db.prepare(
          `INSERT INTO committee_members (
             id, role_key, designation_en, designation_hi, designation_ur, full_name, phone,
             appointment_date, term_start, term_end, is_active, updated_by_name, updated_at, is_demo
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0)`
        ).run(newId, roleKey, en, hi, ur, fullName, phone, todayISO, todayISO, defaultTermEnd, req.user!.fullName, now);
        updatedPositions.push(db.prepare(`SELECT * FROM committee_members WHERE id = ?`).get(newId));
      }
    };

    syncRolePosition('sadar', sadarName, sadarPhone, 'Sadar (President)', 'सदर (अध्यक्ष)', 'صدر (پریزیڈنٹ)');
    syncRolePosition('secretary', secretaryName, secretaryPhone, 'Secretary', 'सेक्रेटरी (सचिव)', 'سیکریٹری');

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'COMMITTEE_LEADERSHIP_UPDATED',
      entityType: 'committee_members',
      entityId: 'leadership_sadar_secretary',
      beforeData: {
        sadarName: beforeLeadership.sadar.fullName,
        sadarPhone: beforeLeadership.sadar.phone,
        secretaryName: beforeLeadership.secretary.fullName,
        secretaryPhone: beforeLeadership.secretary.phone,
      },
      afterData: { sadarName, sadarPhone, secretaryName, secretaryPhone },
      reason: String(body.reason || 'Updated Sadar & Secretary leadership card').slice(0, 300),
    });
  });

  saveTx();
  broadcastUpdate('committee');
  broadcastUpdate('settings');

  const leadership = resolveCommitteeLeadership();
  const settings = getAppSettings();
  const positions = updatedPositions
    .filter(Boolean)
    .map((r: any) => ({
      id: r.id,
      roleKey: r.role_key,
      designationEn: r.designation_en,
      designationHi: r.designation_hi,
      designationUr: r.designation_ur,
      fullName: r.full_name,
      phone: r.phone,
      photoUrl: r.role_key === 'sadar' ? leadership.sadar.photoUrl : leadership.secretary.photoUrl,
      appointmentDate: r.appointment_date,
      termStart: r.term_start,
      termEnd: r.term_end,
      isActive: Boolean(r.is_active),
      updatedByName: r.updated_by_name,
      updatedAt: r.updated_at,
      isDemo: Boolean(r.is_demo),
    }));

  res.json({
    ok: true,
    leadership,
    settings,
    positions,
  });
});

app.post('/api/committee', requireAuth, requireAdmin, (req, res) => {
  const { roleKey, fullName, phone, appointmentDate, termStart, termEnd, reason } = req.body || {};
  if (!roleKey || !fullName) {
    res.status(400).json({ error: 'Committee position and full name are required.' });
    return;
  }

  const labels: Record<string, [string, string, string]> = {
    sadar: ['Sadar (President)', 'सदर (अध्यक्ष)', 'صدر (پریزیڈنٹ)'],
    secretary: ['Secretary', 'सेक्रेटरी (सचिव)', 'سیکریٹری'],
    treasurer: ['Treasurer (Khazanchi)', 'खजांची (कोषाध्यक्ष)', 'خزانچی'],
    vice_president: ['Vice President (Naib Sadar)', 'नायब सदर (उपाध्यक्ष)', 'نائب صدر'],
    member: ['Executive Committee Member', 'कार्यकारिणी सदस्य', 'مجلس عاملہ رکن'],
  };
  const [en, hi, ur] = labels[roleKey] || labels.member;
  const now = new Date().toISOString();
  const id = `pos_${crypto.randomUUID().slice(0, 8)}`;

  const changeTx = db.transaction(() => {
    let previous: any = null;
    if (roleKey !== 'member') {
      previous = db
        .prepare(`SELECT * FROM committee_members WHERE role_key = ? AND is_active = 1`)
        .get(roleKey);
      if (previous) {
        db.prepare(`UPDATE committee_members SET is_active = 0, updated_by_name = ?, updated_at = ? WHERE id = ?`).run(
          req.user!.fullName,
          now,
          previous.id
        );
      }
    }

    db.prepare(
      `INSERT INTO committee_members (id, role_key, designation_en, designation_hi, designation_ur, full_name, phone, appointment_date, term_start, term_end, is_active, updated_by_name, updated_at, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0)`
    ).run(
      id,
      roleKey,
      en,
      hi,
      ur,
      String(fullName).trim(),
      String(phone || '').trim(),
      appointmentDate || getTodayISO(),
      termStart || getTodayISO(),
      termEnd || `${Number(getTodayISO().slice(0, 4)) + 2}${getTodayISO().slice(4)}`,
      req.user!.fullName,
      now
    );

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'COMMITTEE_POSITION_CHANGED',
      entityType: 'committee_members',
      entityId: id,
      beforeData: previous ? { fullName: previous.full_name, roleKey: previous.role_key } : null,
      afterData: { fullName, roleKey, termStart, termEnd },
      reason: reason || `Updated ${en} office holder`,
    });

    addNotification({
      type: 'committee_change',
      title: `Committee Update: ${en}`,
      message: `${fullName} has been appointed as ${en}${previous ? ` (succeeding ${previous.full_name})` : ''}.`,
      targetRole: 'all',
    });
  });

  let previousId: string | null = null;
  const changeTxWithMeta = () => {
    const prevRow =
      roleKey !== 'member'
        ? (db.prepare(`SELECT id FROM committee_members WHERE role_key = ? AND is_active = 1`).get(roleKey) as any)
        : null;
    previousId = prevRow?.id || null;
    changeTx();
  };
  changeTxWithMeta();
  broadcastUpdate('committee');
  const fetchPos = (posId: string | null) => {
    if (!posId) return null;
    const r = db.prepare(`SELECT * FROM committee_members WHERE id = ?`).get(posId) as any;
    if (!r) return null;
    return {
      id: r.id,
      roleKey: r.role_key,
      designationEn: r.designation_en,
      designationHi: r.designation_hi,
      designationUr: r.designation_ur,
      fullName: r.full_name,
      phone: r.phone,
      appointmentDate: r.appointment_date,
      termStart: r.term_start,
      termEnd: r.term_end,
      isActive: Boolean(r.is_active),
      updatedByName: r.updated_by_name,
      updatedAt: r.updated_at,
      isDemo: Boolean(r.is_demo),
    };
  };
  res.status(201).json({
    id,
    position: fetchPos(id),
    previousPosition: fetchPos(previousId),
  });
});

// ---------- MONTHLY ACCOUNT CLOSING ----------
app.get('/api/closings', requireAuth, (_req, res) => {
  const rows = db.prepare(`SELECT * FROM monthly_closings ORDER BY month_key DESC`).all() as Array<any>;
  res.json({
    closings: rows.map((r) => ({
      monthKey: r.month_key,
      isLocked: Boolean(r.is_locked),
      totalIncome: Number(r.total_income),
      totalExpense: Number(r.total_expense),
      outstandingContributions: Number(r.outstanding_contributions),
      pendingSalaries: Number(r.pending_salaries),
      closingBalance: Number(r.closing_balance),
      closedAt: r.closed_at,
      closedByName: r.closed_by_name,
      reopenedAt: r.reopened_at,
      reopenedByName: r.reopened_by_name,
      reopenReason: r.reopen_reason,
    })),
  });
});

app.post('/api/closings/close', requireAuth, requireAdmin, (req, res) => {
  const { monthKey } = req.body || {};
  if (!monthKey || !/^\d{4}-\d{2}$/.test(monthKey)) {
    res.status(400).json({ error: 'Valid monthKey (YYYY-MM) is required.' });
    return;
  }

  const txns = db
    .prepare(`SELECT * FROM transactions WHERE month_key = ? AND status = 'approved'`)
    .all(monthKey) as Array<any>;
  const totalIncome = txns.filter((t) => t.type === 'income').reduce((s, t) => s + Number(t.amount), 0);
  const totalExpense = txns.filter((t) => t.type === 'expense').reduce((s, t) => s + Number(t.amount), 0);
  const members = computeMembers(false);
  const staff = computeStaffSalaries();
  const outstandingContributions = members.reduce((s, m) => s + m.outstandingAmount, 0);
  const pendingSalaries = staff.reduce((s, st) => s + st.totalPending, 0);
  const closingBalance =
    computeBankAccounts().reduce((s, b) => s + b.currentBalance, 0) + computeCashBalance();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT OR REPLACE INTO monthly_closings (
      month_key, is_locked, total_income, total_expense, outstanding_contributions, pending_salaries,
      closing_balance, closed_at, closed_by, closed_by_name, reopened_at, reopened_by, reopened_by_name, reopen_reason
    ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)`
  ).run(
    monthKey,
    totalIncome,
    totalExpense,
    outstandingContributions,
    pendingSalaries,
    closingBalance,
    now,
    req.user!.id,
    req.user!.fullName
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'MONTHLY_CLOSING_LOCKED',
    entityType: 'monthly_closings',
    entityId: monthKey,
    afterData: { monthKey, totalIncome, totalExpense, closingBalance, isLocked: true },
    reason: `Monthly accounts closed and locked for ${monthKey}`,
  });

  addNotification({
    type: 'monthly_closing',
    title: `Monthly Statement Closed (${monthKey})`,
    message: `Income: ₹${totalIncome.toLocaleString('en-IN')} · Expense: ₹${totalExpense.toLocaleString('en-IN')} · Closing Balance: ₹${closingBalance.toLocaleString('en-IN')}.`,
    targetRole: 'all',
  });

  broadcastUpdate('closings');
  res.json({
    ok: true,
    closing: {
      monthKey,
      isLocked: true,
      totalIncome,
      totalExpense,
      outstandingContributions,
      pendingSalaries,
      closingBalance,
      closedAt: now,
      closedByName: req.user!.fullName,
      reopenedAt: null,
      reopenedByName: null,
      reopenReason: null,
    },
  });
});

app.post('/api/closings/reopen', requireAuth, requireAdmin, (req, res) => {
  if (!isPrimaryAdminOrOwner(req.user!.role)) {
    res.status(403).json({
      error: 'Special Authorization Required: Only the App Owner or Primary Administrator can reopen a closed month.',
    });
    return;
  }
  const { monthKey, reason } = req.body || {};
  if (!monthKey || !reason || String(reason).trim().length < 5) {
    res.status(400).json({ error: 'Month key and a detailed reason (min 5 characters) are required to reopen.' });
    return;
  }

  const existing = db.prepare(`SELECT * FROM monthly_closings WHERE month_key = ?`).get(monthKey) as any;
  if (!existing) {
    res.status(404).json({ error: 'Monthly closing record not found.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE monthly_closings SET is_locked = 0, reopened_at = ?, reopened_by = ?, reopened_by_name = ?, reopen_reason = ? WHERE month_key = ?`
  ).run(now, req.user!.id, req.user!.fullName, String(reason).trim(), monthKey);

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'MONTHLY_CLOSING_REOPENED',
    entityType: 'monthly_closings',
    entityId: monthKey,
    beforeData: { isLocked: true },
    afterData: { isLocked: false },
    reason: String(reason).trim(),
  });

  broadcastUpdate('closings');
  const updatedClosing = db.prepare(`SELECT * FROM monthly_closings WHERE month_key = ?`).get(monthKey) as any;
  res.json({
    ok: true,
    closing: updatedClosing
      ? {
          monthKey: updatedClosing.month_key,
          isLocked: Boolean(updatedClosing.is_locked),
          totalIncome: Number(updatedClosing.total_income),
          totalExpense: Number(updatedClosing.total_expense),
          outstandingContributions: Number(updatedClosing.outstanding_contributions),
          pendingSalaries: Number(updatedClosing.pending_salaries),
          closingBalance: Number(updatedClosing.closing_balance),
          closedAt: updatedClosing.closed_at,
          closedByName: updatedClosing.closed_by_name,
          reopenedAt: updatedClosing.reopened_at,
          reopenedByName: updatedClosing.reopened_by_name,
          reopenReason: updatedClosing.reopen_reason,
        }
      : null,
  });
});

// ---------- REPORTS & ANNUAL AUDIT ----------
app.get('/api/reports', requireAuth, (req, res) => {
  const periodType = (req.query.periodType as 'daily' | 'monthly' | 'quarterly' | 'yearly') || 'yearly';
  const curMonth = getCurrentMonthKey();
  const year = Number(req.query.year || curMonth.slice(0, 4));
  const month = String(req.query.month || curMonth.slice(5, 7)).padStart(2, '0');
  const quarter = Number(req.query.quarter || Math.ceil(Number(month) / 3));
  const rawDate = String(req.query.date || getTodayISO());
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : getTodayISO();

  let startDate = `${year}-01-01`;
  let endDate = `${year}-12-31`;
  let periodLabel = `Annual Financial Audit — ${year}`;

  if (periodType === 'daily') {
    startDate = safeDate;
    endDate = safeDate;
    periodLabel = `Daily Financial Report — ${safeDate}`;
  } else if (periodType === 'monthly') {
    startDate = `${year}-${month}-01`;
    endDate = `${year}-${month}-31`;
    periodLabel = `Monthly Statement — ${year}-${month}`;
  } else if (periodType === 'quarterly') {
    const startM = (quarter - 1) * 3 + 1;
    const endM = startM + 2;
    startDate = `${year}-${String(startM).padStart(2, '0')}-01`;
    endDate = `${year}-${String(endM).padStart(2, '0')}-31`;
    periodLabel = `Quarterly Financial Report — Q${quarter} ${year}`;
  }

  const rows = db
    .prepare(
      `SELECT t.*, f.name_en as fund_name, tf.name_en as target_fund_name, b.bank_name
       FROM transactions t
       LEFT JOIN funds f ON f.id = t.fund_id
       LEFT JOIN funds tf ON tf.id = t.target_fund_id
       LEFT JOIN bank_accounts b ON b.id = t.bank_account_id
       WHERE t.status = 'approved' AND t.date >= ? AND t.date <= ?
       ORDER BY t.date DESC`
    )
    .all(startDate, endDate) as Array<any>;

  const sumBy = (pred: (t: any) => boolean) => rows.filter(pred).reduce((s, t) => s + Number(t.amount), 0);

  const totalIncome = sumBy((t) => t.type === 'income');
  const totalExpense = sumBy((t) => t.type === 'expense');
  const totalMemberContributions = sumBy((t) => t.type === 'income' && Boolean(t.member_id));

  const masjidIncome = sumBy((t) => t.type === 'income' && (t.fund_id === 'masjid_general' || t.fund_id === 'juma'));
  const masjidExpense = sumBy((t) => t.type === 'expense' && (t.fund_id === 'masjid_general' || t.fund_id === 'juma'));
  const madrasaIncome = sumBy((t) => t.type === 'income' && t.fund_id === 'madrasa_general');
  const madrasaExpense = sumBy((t) => t.type === 'expense' && t.fund_id === 'madrasa_general');

  const ramadanCollections = sumBy((t) => t.type === 'income' && t.fund_id === 'ramadan');
  const zakatCollections = sumBy((t) => t.type === 'income' && t.fund_id === 'zakat');
  const fitraCollections = sumBy((t) => t.type === 'income' && t.fund_id === 'fitra');
  const sadqaCollections = sumBy((t) => t.type === 'income' && t.fund_id === 'sadqa');
  const rabiUlAwwalCollections = sumBy((t) => t.type === 'income' && t.fund_id === 'rabi_ul_awwal');
  const jumaCollections = sumBy((t) => t.type === 'income' && t.fund_id === 'juma');
  const otherDonations = sumBy((t) => t.type === 'income' && t.fund_id === 'other_donations');
  const specialDonations = sumBy((t) => t.type === 'income' && t.fund_id === 'special_donation');

  const totalSalariesPaid = sumBy(
    (t) => t.type === 'expense' && (t.category === 'Imam Salary' || t.category === "Teachers' Salaries")
  );

  const staff = computeStaffSalaries();
  const members = computeMembers(false);
  const banks = computeBankAccounts();
  const funds = computeFunds();
  const settings = getAppSettings();

  res.json({
    report: {
      periodType,
      periodLabel,
      startDate,
      endDate,
      totalIncome,
      totalExpense,
      netSurplus: totalIncome - totalExpense,
      totalMemberContributions,
      masjidIncome,
      masjidExpense,
      madrasaIncome,
      madrasaExpense,
      ramadanCollections,
      zakatCollections,
      fitraCollections,
      sadqaCollections,
      rabiUlAwwalCollections,
      jumaCollections,
      otherDonations,
      specialDonations,
      totalSalariesPaid,
      totalOutstandingSalaries: staff.reduce((s, st) => s + st.totalPending, 0),
      totalOutstandingContributions: members.reduce((s, m) => s + m.outstandingAmount, 0),
      openingBankBalance: banks.reduce((s, b) => s + b.openingBalance, 0),
      closingBankBalance: banks.reduce((s, b) => s + b.currentBalance, 0),
      closingCashBalance: computeCashBalance(),
      fundBalances: funds,
      transactions: rows.map((t) => ({
        id: t.id,
        txnNumber: t.txn_number,
        date: t.date,
        createdAt: t.created_at,
        monthKey: t.month_key,
        type: t.type,
        category: t.category,
        fundId: t.fund_id,
        fundName: t.fund_name,
        targetFundId: t.target_fund_id,
        targetFundName: t.target_fund_name,
        bankAccountId: t.bank_account_id,
        bankAccountName: t.bank_name,
        paymentMethod: t.payment_method,
        amount: Number(t.amount),
        partyName: t.party_name,
        memberId: t.member_id,
        description: t.description,
        receiptUrl: t.receipt_url,
        status: t.status,
        createdBy: t.created_by,
        createdByName: t.created_by_name,
        approvedBy: t.approved_by,
        approvedByName: t.approved_by_name,
        approvedAt: t.approved_at,
        rejectionReason: t.rejection_reason,
        reversedTxnId: t.reversed_txn_id,
        isDemo: Boolean(t.is_demo),
      })),
      isDemo: settings.isDemoDataActive,
    },
  });
});

// ---------- AUTOMATIC 5TH-OF-MONTH REMINDERS & NOTIFICATIONS ----------
app.get('/api/reminders', requireAuth, (req, res) => {
  const isAdmin = isAdminRole(req.user!.role);
  const rows = isAdmin
    ? db.prepare(`SELECT * FROM reminder_logs ORDER BY sent_at DESC LIMIT 100`).all()
    : db
        .prepare(`SELECT * FROM reminder_logs WHERE target_member_id = ? ORDER BY sent_at DESC LIMIT 50`)
        .all(req.user!.memberId || '');

  res.json({
    reminders: (rows as Array<any>).map((r) => ({
      id: r.id,
      sentAt: r.sent_at,
      sentByName: r.sent_by_name,
      channel: r.channel,
      targetMemberId: r.target_member_id,
      targetMemberName: r.target_member_name,
      targetPhone: r.target_phone,
      reminderMonthKey: r.reminder_month_key,
      pendingMonths: JSON.parse(r.pending_months_json || '[]'),
      outstandingAmount: Number(r.outstanding_amount),
      message: r.message,
      status: r.status,
    })),
  });
});

// Run the scheduled 5th-of-month reminder job (duplicate-safe!)
app.post('/api/scheduler/run-reminders', requireAuth, requireAdmin, (req, res) => {
  const { simulatedDate } = req.body || {};
  const result = runMonthlyAutomationJob({
    forceRun: !simulatedDate,
    simulatedDate: simulatedDate ? new Date(simulatedDate) : undefined,
    triggeredByAdminId: req.user!.id,
    triggeredByName: req.user!.fullName,
  });
  broadcastUpdate('reminders');
  res.json({ ok: true, result });
});

app.post('/api/reminders/send', requireAuth, requireAdmin, (req, res) => {
  const { memberId, channel, customMessage } = req.body || {};
  const ch: 'app' | 'whatsapp' | 'sms' = channel === 'whatsapp' || channel === 'sms' ? channel : 'app';
  const curMonth = getCurrentMonthKey();
  const members = computeMembers(false).filter((m) => m.status === 'active' && m.outstandingAmount > 0);
  const targets = memberId ? members.filter((m) => m.id === memberId) : members;

  if (targets.length === 0) {
    res.status(400).json({ error: 'No members with pending contributions found.' });
    return;
  }

  const now = new Date().toISOString();
  const ins = db.prepare(
    `INSERT INTO reminder_logs (id, sent_at, sent_by_name, channel, target_member_id, target_member_name, target_phone, reminder_month_key, pending_months_json, outstanding_amount, message, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent')`
  );

  for (const m of targets) {
    const msg =
      customMessage ||
      `Assalamu Alaikum ${m.fullName} (${m.memberCode}), your Masjid & Madrasa contribution of ₹${m.outstandingAmount.toLocaleString('en-IN')} is pending for ${m.pendingMonthsCount} month(s): ${m.pendingMonths.join(', ')}. Kindly deposit via S.G.N Committee Ragdih official UPI QR or committee counter.`;
    ins.run(
      crypto.randomUUID(),
      now,
      req.user!.fullName,
      ch,
      m.id,
      m.fullName,
      m.phone,
      curMonth,
      JSON.stringify(m.pendingMonths),
      m.outstandingAmount,
      msg
    );

    addNotification({
      type: 'pending_contribution',
      title: `Payment Reminder — ₹${m.outstandingAmount.toLocaleString('en-IN')} Pending`,
      message: msg,
      targetRole: 'member',
      targetMemberId: m.id,
    });
  }

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'PAYMENT_REMINDERS_SENT',
    entityType: 'reminder',
    entityId: memberId || 'bulk_unpaid',
    afterData: { count: targets.length, channel: ch },
    reason: `Sent ${ch} payment reminder to ${targets.length} unpaid member(s)`,
  });

  broadcastUpdate('reminders');
  res.json({ ok: true, count: targets.length });
});

app.get('/api/notifications', requireAuth, (req, res) => {
  const isAdmin = isAdminRole(req.user!.role);
  const rows = db.prepare(`SELECT * FROM notifications ORDER BY created_at DESC LIMIT 80`).all() as Array<any>;
  const filtered = rows.filter((n) => {
    if (n.type === 'missed_call' && n.target_member_id) {
      return n.target_member_id === req.user!.id || (req.user!.memberId && n.target_member_id === req.user!.memberId);
    }
    if (isAdmin) return n.target_role === 'all' || n.target_role === 'admin' || !n.target_member_id;
    return n.target_role === 'all' || (n.target_role === 'member' && (!n.target_member_id || n.target_member_id === req.user!.memberId));
  });

  res.json({
    notifications: filtered.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      message: n.message,
      createdAt: n.created_at,
      targetRole: n.target_role,
      targetMemberId: n.target_member_id,
      isRead: Boolean(n.is_read),
    })),
  });
});

app.post('/api/notifications/announce', requireAuth, requireAdmin, (req, res) => {
  const { title, message } = req.body || {};
  if (!title || !message) {
    res.status(400).json({ error: 'Announcement title and message are required.' });
    return;
  }
  addNotification({
    type: 'announcement',
    title: String(title).trim(),
    message: String(message).trim(),
    targetRole: 'all',
  });
  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'ANNOUNCEMENT_POSTED',
    entityType: 'notifications',
    entityId: crypto.randomUUID().slice(0, 8),
    afterData: { title, message },
    reason: 'Committee announcement broadcast to all members',
  });
  broadcastUpdate('notifications');
  res.status(201).json({ ok: true });
});

app.post('/api/notifications/mark-read', requireAuth, (_req, res) => {
  db.prepare(`UPDATE notifications SET is_read = 1`).run();
  res.json({ ok: true });
});

// ---------- AUDIT LOG ----------
app.get('/api/audit-logs', requireAuth, (req, res) => {
  const rawLimit = Number(req.query.limit);
  const safeLimit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 200;
  const rows = db.prepare(`SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT ?`).all(safeLimit) as Array<any>;
  res.json({
    logs: rows.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      adminId: r.admin_id,
      adminName: r.admin_name,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      beforeData: r.before_data,
      afterData: r.after_data,
      reason: r.reason,
    })),
  });
});

// ---------- APP SETTINGS & BACKUPS ----------
app.get('/api/settings', requireAuth, (_req, res) => {
  res.json({ settings: getAppSettings() });
});

app.put('/api/settings', requireAuth, requirePermission('canManageSettings'), (req, res) => {
  const body = req.body || {};
  if ('appMainName' in body || 'appMainNameLocked' in body) {
    res.status(403).json({
      error:
        'Protected Branding Lock: Main App Name ("AMANAT") cannot be modified from general settings. Only the App Owner can change it via Special Owner Verification.',
    });
    return;
  }

  const before = getAppSettings();
  const {
    committeeName,
    committeeAddress,
    appLogoUrl,
    defaultLanguage,
    memberLoginEnabled,
    autoBackupEnabled,
    dualApprovalEnabled,
    dualApprovalLimit,
    reminderDayOfMonth,
    reminderFrequency,
    defaultMonthlyContribution,
    hideMemberPhonesForMembers,
    allowMemberPhotoChange,
  } = body;

  // Phase 2 RBAC: Non-Owner Admins can NEVER change Committee Name, Address, Logo, or Owner-only profile policy
  if (!isOwnerRole(req.user!.role)) {
    const changingName = committeeName !== undefined && String(committeeName).trim() !== before.committeeName;
    const changingAddr = committeeAddress !== undefined && String(committeeAddress).trim() !== before.committeeAddress;
    const changingLogo = appLogoUrl !== undefined && String(appLogoUrl || '').trim() !== String(before.appLogoUrl || '');
    const changingPhotoPolicy =
      allowMemberPhotoChange !== undefined && Boolean(allowMemberPhotoChange) !== Boolean(before.allowMemberPhotoChange);
    if (changingName || changingAddr || changingLogo || changingPhotoPolicy) {
      res.status(403).json({
        error: 'Forbidden: Only the Committee Owner can modify Committee Name, Address, Logo, or Owner Settings.',
      });
      return;
    }
  }

  const upsert = db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)`);
  if (isOwnerRole(req.user!.role) && committeeName !== undefined && String(committeeName).trim()) {
    upsert.run('committeeName', String(committeeName).trim().slice(0, 200));
  }
  if (isOwnerRole(req.user!.role) && committeeAddress !== undefined && String(committeeAddress).trim()) {
    upsert.run('committeeAddress', String(committeeAddress).trim().slice(0, 300));
  }
  if (isOwnerRole(req.user!.role) && appLogoUrl !== undefined) {
    const candidateLogo = String(appLogoUrl || '').trim();
    if (candidateLogo && !isSafeMediaUrl(candidateLogo)) {
      res.status(400).json({ error: 'Invalid logo image URL. Please upload a PNG, JPG, or WebP logo.' });
      return;
    }
    if (candidateLogo) {
      upsert.run('appLogoUrl', candidateLogo.slice(0, 500));
    } else {
      upsert.run('appLogoUrl', '');
    }
  }
  if (isOwnerRole(req.user!.role) && allowMemberPhotoChange !== undefined) {
    upsert.run('allowMemberPhotoChange', String(Boolean(allowMemberPhotoChange)));
  }
  if (defaultLanguage !== undefined && ['en', 'hi', 'ur'].includes(String(defaultLanguage))) {
    upsert.run('defaultLanguage', String(defaultLanguage));
  }
  if (memberLoginEnabled !== undefined) {
    upsert.run('memberLoginEnabled', String(Boolean(memberLoginEnabled)));
  }
  if (autoBackupEnabled !== undefined) {
    upsert.run('autoBackupEnabled', String(Boolean(autoBackupEnabled)));
  }
  if (dualApprovalEnabled !== undefined) upsert.run('dualApprovalEnabled', String(Boolean(dualApprovalEnabled)));
  if (dualApprovalLimit !== undefined) upsert.run('dualApprovalLimit', String(Math.max(500, Number(dualApprovalLimit))));
  if (reminderDayOfMonth !== undefined)
    upsert.run('reminderDayOfMonth', String(Math.min(28, Math.max(1, Number(reminderDayOfMonth)))));
  if (reminderFrequency !== undefined) upsert.run('reminderFrequency', String(reminderFrequency));
  if (defaultMonthlyContribution !== undefined)
    upsert.run('defaultMonthlyContribution', String(Math.max(50, Number(defaultMonthlyContribution))));
  if (hideMemberPhonesForMembers !== undefined)
    upsert.run('hideMemberPhonesForMembers', String(Boolean(hideMemberPhonesForMembers)));

  const after = getAppSettings();
  if (isOwnerRole(req.user!.role)) {
    updateCommitteeProfileInRegistry(req.user!.committeeId, {
      committeeName: after.committeeName,
      address: after.committeeAddress,
      logoUrl: after.appLogoUrl,
    });
  }

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'SETTINGS_UPDATED',
    entityType: 'app_settings',
    entityId: 'app_settings',
    beforeData: before,
    afterData: after,
    reason: 'Committee application settings updated',
  });

  broadcastUpdate('settings');
  res.json({ settings: after });
});

app.post('/api/backup/snapshot', requireAuth, requireAdmin, (req, res) => {
  const b = createDatabaseBackup();
  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'DATABASE_BACKUP_CREATED',
    entityType: 'backup',
    entityId: b.fileName,
    afterData: b,
    reason: 'Manual database backup snapshot created',
  });
  res.json({ backup: b, backups: listBackups() });
});

app.get('/api/backup/export-json', requireAuth, requireAdmin, (_req, res) => {
  const snapshot = {
    exportedAt: new Date().toISOString(),
    app_settings: getAppSettings(),
    funds: computeFunds(),
    bank_accounts: computeBankAccounts(),
    reconciliation: computeDoubleEntryTrialBalance(),
    members: computeMembers(false),
    contributions: db.prepare(`SELECT * FROM contributions ORDER BY month_key DESC`).all(),
    salaries: computeStaffSalaries(),
    transactions: db.prepare(`SELECT * FROM transactions ORDER BY date DESC`).all(),
    approvals: db.prepare(`SELECT * FROM approvals ORDER BY requested_at DESC`).all(),
    payment_submissions: db.prepare(`SELECT * FROM payment_submissions ORDER BY submitted_at DESC`).all(),
    committee_members: db.prepare(`SELECT * FROM committee_members`).all(),
    monthly_closings: db.prepare(`SELECT * FROM monthly_closings`).all(),
    notifications: db.prepare(`SELECT * FROM notifications ORDER BY created_at DESC`).all(),
    audit_logs: db.prepare(`SELECT * FROM audit_logs ORDER BY timestamp DESC`).all(),
  };
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="sgn_committee_backup_${getTodayISO()}.json"`);
  res.send(JSON.stringify(snapshot, null, 2));
});

app.get('/api/admin/export-source-zip', requireAuth, requireAdmin, (req, res) => {
  if (!isPrimaryAdminOrOwner(req.user!.role)) {
    res.status(403).json({ error: 'Only the App Owner or Primary Administrator can download the complete application source ZIP.' });
    return;
  }
  try {
    const { buffer, fileCount, filename } = buildCleanSourceZip(process.cwd());
    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'EXPORT_SOURCE_ZIP',
      entityType: 'system',
      entityId: filename,
      afterData: { filename, fileCount, sizeBytes: buffer.length },
      reason: 'Downloaded clean application source code ZIP archive (secrets and live DB excluded)',
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Export-File-Count', String(fileCount));
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to generate application ZIP archive.' });
  }
});

app.post('/api/admin/data-mode', requireAuth, requireAdmin, (req, res) => {
  if (!isPrimaryAdminOrOwner(req.user!.role)) {
    res.status(403).json({ error: 'Only the App Owner or Primary Administrator can switch between Demo and Clean Live books.' });
    return;
  }
  const { mode } = req.body || {};
  createDatabaseBackup();

  if (mode === 'reset_demo') {
    seedInitialDemoData(true);
    broadcastUpdate('all');
    res.json({ ok: true, mode: 'demo' });
    return;
  }

  if (mode === 'start_live_clean') {
    db.exec(`
      DELETE FROM notifications;
      DELETE FROM reminder_logs;
      DELETE FROM monthly_closings;
      DELETE FROM payment_submissions;
      DELETE FROM salaries;
      DELETE FROM staff;
      DELETE FROM approvals;
      DELETE FROM double_entry_lines;
      DELETE FROM member_payments;
      DELETE FROM contributions;
      DELETE FROM transactions;
      DELETE FROM members;
      DELETE FROM users WHERE role = 'member';
    `);
    db.prepare(`UPDATE funds SET opening_balance = 0`).run();
    db.prepare(`UPDATE bank_accounts SET opening_balance = 0, is_demo = 0`).run();
    db.prepare(`UPDATE committee_members SET is_demo = 0`).run();
    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('openingCashBalance', '0')`).run();
    db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('isDemoDataActive', 'false')`).run();

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'SWITCHED_TO_LIVE_MODE',
      entityType: 'system',
      entityId: 'live_books',
      afterData: { isDemoDataActive: false },
      reason: 'Cleared demo records (backup saved automatically) and initialized Live Committee Accounts',
    });

    broadcastUpdate('all');
    res.json({ ok: true, mode: 'live' });
    return;
  }

  res.status(400).json({ error: 'Invalid mode.' });
});

// =========================================================================
// OWNER / SUPER ADMIN EXCLUSIVE CONTROL SYSTEM (/api/owner/*)
// =========================================================================

app.get('/api/owner/overview', requireAuth, requireOwner, (req, res) => {
  const settings = getAppSettings();
  const users = db
    .prepare(
      `SELECT u.id, u.username, u.full_name, u.role, u.member_id, u.phone,
              u.two_factor_enabled, u.is_active, u.account_status, u.firebase_email,
              u.permissions_json, u.credentials_claimed, u.owner_pin_hash, u.created_at,
              (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) as active_sessions,
              (SELECT MAX(la.timestamp) FROM login_activity la WHERE la.user_id = u.id AND la.status = 'success') as last_login_at
       FROM users u
       ORDER BY CASE u.role
         WHEN 'owner' THEN 1
         WHEN 'admin_main' THEN 2
         WHEN 'admin_secondary' THEN 3
         WHEN 'committee_admin' THEN 4
         ELSE 5
       END ASC, u.created_at ASC`
    )
    .all() as Array<any>;

  const accounts = users.map((u) => {
    const s = serializeUserRow(u);
    return {
      ...s,
      createdAt: u.created_at,
      activeSessions: Number(u.active_sessions || 0),
      lastLoginAt: u.last_login_at || null,
    };
  });

  const loginActivity = db
    .prepare(`SELECT * FROM login_activity ORDER BY timestamp DESC LIMIT 300`)
    .all() as Array<any>;

  const ownerAuditLogs = db
    .prepare(`SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 300`)
    .all() as Array<any>;

  // Aggregate financial overview (Total Income, Total Expenses, Current Net Balance) across authorized committees
  const { scope: financialScope, committees: ownerCommittees } = listCommitteesForOwner({
    currentCommitteeId: req.user!.committeeId,
    ownerEmail: req.user!.firebaseEmail || null,
  });

  let totalOpeningBalance = 0;
  let totalIncome = 0;
  let totalExpense = 0;
  let totalTransactionCount = 0;

  const committeeFinancials = ownerCommittees.map((cmt) => {
    try {
      return runWithCommitteeDb(cmt.committeeId, () => {
        const cmtFunds = computeFunds();
        const fundOpening = cmtFunds.reduce((sum, f) => sum + Number(f.openingBalance || 0), 0);
        const fundIncome = cmtFunds.reduce((sum, f) => sum + Number(f.totalIncome || 0), 0);
        const fundExpense = cmtFunds.reduce((sum, f) => sum + Number(f.totalExpense || 0), 0);
        const fundTxnCount = cmtFunds.reduce((sum, f) => sum + Number(f.transactionCount || 0), 0);

        let mfIncome = 0;
        let mfExpense = 0;
        let mfCount = 0;
        try {
          const mfRow = db
            .prepare(
              `SELECT
                 COALESCE(SUM(CASE WHEN entry_type = 'collection' AND status = 'active' THEN amount ELSE 0 END), 0) as mf_income,
                 COALESCE(SUM(CASE WHEN entry_type = 'payout' AND status = 'active' THEN amount ELSE 0 END), 0) as mf_expense,
                 COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) as mf_count
               FROM marriage_fund_entries`
            )
            .get() as any;
          mfIncome = Number(mfRow?.mf_income || 0);
          mfExpense = Number(mfRow?.mf_expense || 0);
          mfCount = Number(mfRow?.mf_count || 0);
        } catch {
          // Table may not exist in older snapshots
        }

        const cmtIncome = fundIncome + mfIncome;
        const cmtExpense = fundExpense + mfExpense;
        const cmtNetBalance = fundOpening + cmtIncome - cmtExpense;
        const cmtTxnCount = fundTxnCount + mfCount;

        totalOpeningBalance += fundOpening;
        totalIncome += cmtIncome;
        totalExpense += cmtExpense;
        totalTransactionCount += cmtTxnCount;

        return {
          committeeId: cmt.committeeId,
          committeeName: cmt.committeeName,
          village: cmt.village,
          isCurrent: cmt.committeeId === req.user!.committeeId,
          openingBalance: fundOpening,
          totalIncome: cmtIncome,
          totalExpense: cmtExpense,
          netBalance: cmtNetBalance,
          transactionCount: cmtTxnCount,
          fundCount: cmtFunds.length,
        };
      });
    } catch {
      return {
        committeeId: cmt.committeeId,
        committeeName: cmt.committeeName,
        village: cmt.village,
        isCurrent: cmt.committeeId === req.user!.committeeId,
        openingBalance: 0,
        totalIncome: 0,
        totalExpense: 0,
        netBalance: 0,
        transactionCount: 0,
        fundCount: 0,
      };
    }
  });

  const netBalance = totalOpeningBalance + totalIncome - totalExpense;
  const expenseToIncomeRatio = totalIncome > 0 ? Math.round((totalExpense / totalIncome) * 1000) / 10 : 0;

  res.json({
    overview: {
      protectedBranding: {
        appMainName: settings.appMainName || DEFAULT_APP_MAIN_NAME,
        appMainNameLocked: settings.appMainNameLocked !== false,
        defaultAppMainName: DEFAULT_APP_MAIN_NAME,
        primaryOwnerEmail: PRIMARY_OWNER_EMAIL,
      },
      stats: {
        totalAccounts: accounts.length,
        ownerCount: accounts.filter((a) => a.role === 'owner').length,
        adminCount: accounts.filter((a) => ['admin_main', 'admin_secondary', 'committee_admin'].includes(a.role)).length,
        memberCount: accounts.filter((a) => a.role === 'member').length,
        activeCount: accounts.filter((a) => a.accountStatus === 'active').length,
        inactiveCount: accounts.filter((a) => a.accountStatus === 'inactive').length,
        suspendedCount: accounts.filter((a) => a.accountStatus === 'suspended').length,
      },
      financialOverview: {
        scope: financialScope,
        committeesCount: committeeFinancials.length,
        totalOpeningBalance,
        totalIncome,
        totalExpense,
        netBalance,
        totalTransactionCount,
        expenseToIncomeRatio,
        committees: committeeFinancials,
      },
      accounts,
      loginActivity: loginActivity.map((l) => ({
        id: l.id,
        userId: l.user_id,
        username: l.username,
        fullName: l.full_name,
        role: l.role,
        status: l.status,
        ip: l.ip,
        userAgent: l.user_agent,
        timestamp: l.timestamp,
      })),
      ownerAuditLogs: ownerAuditLogs.map((a) => ({
        id: a.id,
        timestamp: a.timestamp,
        adminId: a.admin_id,
        adminName: a.admin_name,
        action: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id,
        beforeData: a.before_data,
        afterData: a.after_data,
        reason: a.reason,
      })),
    },
  });
});

app.put('/api/owner/credentials', requireAuth, requireOwner, async (req, res) => {
  const { username, fullName, phone, currentPassword, newPassword, verificationPin, twoFactorEnabled, firebaseIdToken } =
    req.body || {};

  const ownerRow = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'owner'`).get(req.user!.id) as any;
  if (!ownerRow) {
    res.status(404).json({ error: 'Owner account not found.' });
    return;
  }

  let nextUsername = ownerRow.username;
  if (username !== undefined && String(username).trim()) {
    const cleanU = String(username).trim().slice(0, 40);
    if (!/^[a-zA-Z0-9._@-]{3,40}$/.test(cleanU)) {
      res.status(400).json({ error: 'Login ID must be 3–40 characters (letters, numbers, ., _, -, @).' });
      return;
    }
    const conflict = db
      .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?`)
      .get(cleanU, ownerRow.id);
    if (conflict) {
      res.status(409).json({ error: 'This Login ID is already taken by another account.' });
      return;
    }
    nextUsername = cleanU;
  }

  const nextFullName =
    fullName !== undefined && String(fullName).trim()
      ? String(fullName).trim().slice(0, 100)
      : ownerRow.full_name;
  const nextPhone = phone !== undefined ? String(phone).trim().slice(0, 24) : ownerRow.phone;
  const nextTwoFactor = twoFactorEnabled !== undefined ? (twoFactorEnabled ? 1 : 0) : ownerRow.two_factor_enabled;

  let nextPasswordHash = ownerRow.password_hash;
  let nextClaimed = ownerRow.credentials_claimed;
  let passwordChanged = false;

  if (newPassword !== undefined && String(newPassword).length > 0) {
    if (String(newPassword).length < 8) {
      res.status(400).json({ error: 'New Owner password must be at least 8 characters long.' });
      return;
    }
    // If owner already has a password, require currentPassword OR verified committee Owner Firebase token
    if (ownerRow.credentials_claimed && ownerRow.password_hash) {
      let verified = false;
      if (currentPassword && bcrypt.compareSync(String(currentPassword), ownerRow.password_hash)) {
        verified = true;
      } else if (firebaseIdToken && typeof firebaseIdToken === 'string') {
        try {
          const fb = await verifyFirebaseIdToken(firebaseIdToken, { allowPasswordProvider: true });
          const committeeOwnerEmail = String(req.committee?.ownerEmail || ownerRow.firebase_email || '').trim().toLowerCase();
          const committeeOwnerUid = String(req.committee?.ownerUid || '').trim();
          if (
            (committeeOwnerUid && fb.localId === committeeOwnerUid) ||
            (committeeOwnerEmail && fb.email === committeeOwnerEmail) ||
            (req.committee?.isLegacy && fb.email === PRIMARY_OWNER_EMAIL)
          ) {
            verified = true;
          }
        } catch {
          verified = false;
        }
      }
      if (!verified) {
        res.status(401).json({
          error: 'Verify your current password or re-authenticate with your Owner Google account before changing the Owner password.',
        });
        return;
      }
    }
    nextPasswordHash = bcrypt.hashSync(String(newPassword), 10);
    nextClaimed = 1;
    passwordChanged = true;
  }

  let nextPinHash = String(ownerRow.owner_pin_hash || '');
  if (verificationPin !== undefined && String(verificationPin).trim()) {
    const cleanPin = String(verificationPin).trim();
    if (!/^\d{4,8}$/.test(cleanPin)) {
      res.status(400).json({ error: 'Owner Verification PIN must be 4 to 8 digits.' });
      return;
    }
    nextPinHash = bcrypt.hashSync(cleanPin, 10);
  }

  db.prepare(
    `UPDATE users
     SET username = ?, full_name = ?, phone = ?, password_hash = ?, owner_pin_hash = ?,
         credentials_claimed = ?, two_factor_enabled = ?
     WHERE id = ?`
  ).run(nextUsername, nextFullName, nextPhone, nextPasswordHash, nextPinHash, nextClaimed, nextTwoFactor, ownerRow.id);

  if (passwordChanged) {
    // Keep current session alive, revoke other older sessions
    db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token != ?`).run(ownerRow.id, req.user!.token);
    revokeCommitteeUserSessions(req.user!.committeeId, ownerRow.id, req.user!.token);
  }

  const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(ownerRow.id) as any;
  syncUserLoginDirectory(req.user!.committeeId, updated.id, updated.username, updated.firebase_email || '', 'owner');
  updateCommitteeProfileInRegistry(req.user!.committeeId, {
    ownerUniqueId: updated.username,
    ownerName: updated.full_name,
    ownerMobile: updated.phone || '',
  });

  addAuditLog({
    adminId: updated.id,
    adminName: updated.full_name,
    action: 'OWNER_CREDENTIALS_UPDATED',
    entityType: 'owner_security',
    entityId: updated.id,
    beforeData: { username: ownerRow.username, fullName: ownerRow.full_name, twoFactorEnabled: Boolean(ownerRow.two_factor_enabled) },
    afterData: {
      username: updated.username,
      fullName: updated.full_name,
      passwordChanged,
      hasOwnerPin: Boolean(updated.owner_pin_hash),
      twoFactorEnabled: Boolean(updated.two_factor_enabled),
    },
    reason: 'Owner updated personal security credentials',
  });

  broadcastUpdate('all');
  const updatedCommittee = getCommitteeById(req.user!.committeeId);
  res.json({
    ok: true,
    user: serializeUserRow(updated, req.user!.committeeId),
    committee: updatedCommittee ? serializeCommitteePublic(updatedCommittee) : undefined,
    ownerPasswordHash: passwordChanged ? nextPasswordHash : undefined,
  });
});

app.post('/api/owner/accounts', requireAuth, requireOwner, (req, res) => {
  const {
    username,
    password,
    fullName,
    role,
    phone,
    firebaseEmail,
    accountStatus,
    permissions,
    createMemberProfile,
    village,
    monthlyAmount,
    contributionFrequency,
    contributionPeriodMonths,
  } = req.body || {};

  const cleanUsername = String(username || '').trim().slice(0, 40);
  const cleanName = String(fullName || '').trim().slice(0, 120);
  const cleanPassword = String(password || '');
  const cleanRole = String(role || 'member');

  if (!cleanUsername || !/^[a-zA-Z0-9._@-]{3,40}$/.test(cleanUsername)) {
    res.status(400).json({ error: 'Valid Login ID (3–40 chars: letters, numbers, ., _, -, @) is required.' });
    return;
  }
  if (!cleanName) {
    res.status(400).json({ error: 'Full Name is required.' });
    return;
  }
  if (cleanPassword.length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters.' });
    return;
  }
  if (cleanRole === 'owner') {
    res.status(403).json({ error: 'Strictly ONE primary Owner is permitted. Cannot create a second Owner account.' });
    return;
  }
  if (!['admin_main', 'admin_secondary', 'committee_admin', 'member'].includes(cleanRole)) {
    res.status(400).json({ error: 'Invalid role selected.' });
    return;
  }

  const dup = db.prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`).get(cleanUsername);
  if (dup) {
    res.status(409).json({ error: `Login ID "${cleanUsername}" already exists.` });
    return;
  }

  const cleanStatus: AccountStatusType =
    accountStatus === 'suspended' ? 'suspended' : accountStatus === 'inactive' ? 'inactive' : 'active';
  const isActive = cleanStatus === 'active' ? 1 : 0;
  const cleanEmail = String(firebaseEmail || '').trim().toLowerCase().slice(0, 200);
  if (cleanEmail && cleanEmail === PRIMARY_OWNER_EMAIL) {
    res.status(403).json({ error: 'Primary Owner email cannot be assigned to another account.' });
    return;
  }

  const normalizedPerms = parseAdminPermissions(permissions, cleanRole);
  const rawClientUserId = typeof req.body?.clientRecordId === 'string' ? req.body.clientRecordId.trim() : '';
  const validClientUserId =
    /^[a-zA-Z0-9_-]{6,64}$/.test(rawClientUserId) &&
    !db.prepare(`SELECT 1 FROM users WHERE id = ?`).get(rawClientUserId)
      ? rawClientUserId
      : '';
  const userId = validClientUserId || `usr_${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();
  let linkedMemberId: string | null = null;

  const cleanPhoneStr = String(phone || '').trim().slice(0, 24);
  const cleanVillageStr = String(village || req.committee?.village || '').trim().slice(0, 160);
  const todayISO = getTodayISO();

  if (cleanRole === 'member' && createMemberProfile !== false) {
    const memberId = `mem_${crypto.randomBytes(5).toString('hex')}`;
    const existingCode = db.prepare(`SELECT id FROM members WHERE LOWER(member_code) = LOWER(?)`).get(cleanUsername);
    const memberCode = existingCode ? `M-${crypto.randomBytes(3).toString('hex').toUpperCase()}` : cleanUsername.toUpperCase();
    const normPlan = normalizeContributionFrequency(contributionFrequency, contributionPeriodMonths);
    db.prepare(
      `INSERT INTO members (id, member_code, full_name, phone, village, monthly_amount, contribution_frequency, contribution_period_months, joining_date, status, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(
      memberId,
      memberCode,
      cleanName,
      cleanPhoneStr,
      cleanVillageStr,
      Math.max(10, Number(monthlyAmount || getAppSettings().defaultMonthlyContribution || 500)),
      normPlan.frequency,
      normPlan.periodMonths,
      todayISO,
      isActive ? 'active' : 'inactive'
    );
    linkedMemberId = memberId;
    syncContributionsDuesForAllMembers(getCurrentMonthKey());
  }

  const passHash = bcrypt.hashSync(cleanPassword, 10);
  db.prepare(
    `INSERT INTO users (
       id, username, password_hash, full_name, role, member_id, phone,
       two_factor_enabled, two_factor_secret, is_active, account_status,
       firebase_email, permissions_json, owner_pin_hash, credentials_claimed, joining_date, village, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, '123456', ?, ?, ?, ?, '', 1, ?, ?, ?)`
  ).run(
    userId,
    cleanUsername,
    passHash,
    cleanName,
    cleanRole,
    linkedMemberId,
    cleanPhoneStr,
    isActive,
    cleanStatus,
    cleanEmail,
    JSON.stringify(normalizedPerms),
    todayISO,
    cleanVillageStr,
    now
  );

  const created = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as any;
  syncUserLoginDirectory(req.user!.committeeId, userId, cleanUsername, cleanEmail, cleanRole, cleanPhoneStr);

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_ACCOUNT_CREATED',
    entityType: 'users',
    entityId: userId,
    afterData: {
      username: cleanUsername,
      fullName: cleanName,
      role: cleanRole,
      accountStatus: cleanStatus,
      linkedMemberId,
    },
    reason: `Owner created new ${cleanRole} account (${cleanUsername})`,
  });

  broadcastUpdate('all');
  res.status(201).json({ ok: true, account: serializeUserRow(created) });
});

/**
 * Auto-upsert helper for Admin/Member accounts after a Render SQLite cache reset.
 * Strictly prohibits creating an 'owner' role or assigning PRIMARY_OWNER_EMAIL.
 */
function ensureAccountInLocalSqlite(
  accountId: string,
  committeeId: string,
  fallback?: Record<string, any> | null
): any | null {
  const existing = db.prepare(`SELECT * FROM users WHERE id = ?`).get(accountId) as any;
  if (existing) return existing;

  if (!/^[a-zA-Z0-9._-]{2,80}$/.test(accountId)) return null;
  const fb = fallback && typeof fallback === 'object' ? fallback : {};
  const rawRole = String(fb.role || 'committee_admin').trim();
  const safeRole = ['admin_main', 'admin_secondary', 'committee_admin', 'member'].includes(rawRole)
    ? rawRole
    : 'committee_admin';

  const rawUsername = String(fb.username || '').trim().slice(0, 40);
  let cleanUsername = /^[a-zA-Z0-9._@-]{3,40}$/.test(rawUsername)
    ? rawUsername
    : `acct_${accountId.replace(/[^a-zA-Z0-9._-]/g, '').slice(-8) || crypto.randomBytes(3).toString('hex')}`;
  if (db.prepare(`SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)`).get(cleanUsername)) {
    cleanUsername = `${cleanUsername.slice(0, 30)}_${crypto.randomBytes(2).toString('hex')}`;
  }

  const cleanName = String(fb.fullName || cleanUsername).trim().slice(0, 120) || 'Committee User';
  const cleanPhone = String(fb.phone || '').trim().slice(0, 24);
  const rawEmail = String(fb.firebaseEmail || fb.email || '').trim().toLowerCase().slice(0, 200);
  const cleanEmail = rawEmail && rawEmail !== PRIMARY_OWNER_EMAIL ? rawEmail : '';
  const cleanStatus: AccountStatusType =
    fb.accountStatus === 'suspended' ? 'suspended' : fb.accountStatus === 'inactive' ? 'inactive' : 'active';
  const isActive = cleanStatus === 'active' ? 1 : 0;
  const perms = parseAdminPermissions(fb.permissions, safeRole);
  const passHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
  const now = new Date().toISOString();

  db.prepare(
    `INSERT OR IGNORE INTO users (
       id, username, password_hash, full_name, role, member_id, phone,
       two_factor_enabled, two_factor_secret, is_active, account_status,
       firebase_email, permissions_json, owner_pin_hash, credentials_claimed, joining_date, village, created_at
     ) VALUES (?, ?, ?, ?, ?, NULL, ?, 0, '123456', ?, ?, ?, ?, '', 1, ?, '', ?)`
  ).run(
    accountId,
    cleanUsername,
    passHash,
    cleanName,
    safeRole,
    cleanPhone,
    isActive,
    cleanStatus,
    cleanEmail,
    JSON.stringify(perms),
    getTodayISO(),
    now
  );

  const inserted = db.prepare(`SELECT * FROM users WHERE id = ?`).get(accountId) as any;
  if (inserted) {
    syncUserLoginDirectory(committeeId, inserted.id, inserted.username, inserted.firebase_email || '', inserted.role, inserted.phone || '');
  }
  return inserted || null;
}

app.put('/api/owner/accounts/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const target = ensureAccountInLocalSqlite(id, req.user!.committeeId, req.body?.accountFallback || req.body);
  if (!target) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (target.role === 'owner') {
    res.status(403).json({ error: 'Owner account is protected. Use the Owner Security section to manage your own credentials.' });
    return;
  }

  const { username, fullName, role, newPassword, phone, firebaseEmail, accountStatus, permissions, reason } = req.body || {};

  let nextUsername = target.username;
  if (username !== undefined && String(username).trim()) {
    const cleanU = String(username).trim().slice(0, 40);
    if (!/^[a-zA-Z0-9._@-]{3,40}$/.test(cleanU)) {
      res.status(400).json({ error: 'Login ID must be 3–40 characters (letters, numbers, ., _, -, @).' });
      return;
    }
    const conflict = db
      .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?`)
      .get(cleanU, id);
    if (conflict) {
      res.status(409).json({ error: `Login ID "${cleanU}" is already in use.` });
      return;
    }
    nextUsername = cleanU;
  }

  let nextRole = target.role;
  if (role !== undefined && String(role).trim()) {
    const r = String(role).trim();
    if (r === 'owner') {
      res.status(403).json({ error: 'Cannot assign Owner role. Only one protected Owner is allowed.' });
      return;
    }
    if (!['admin_main', 'admin_secondary', 'committee_admin', 'member'].includes(r)) {
      res.status(400).json({ error: 'Invalid role selected.' });
      return;
    }
    nextRole = r;
  }

  const nextFullName =
    fullName !== undefined && String(fullName).trim()
      ? String(fullName).trim().slice(0, 120)
      : target.full_name;
  const nextPhone = phone !== undefined ? String(phone).trim().slice(0, 24) : target.phone;
  const nextEmail =
    firebaseEmail !== undefined ? String(firebaseEmail).trim().toLowerCase().slice(0, 200) : String(target.firebase_email || '');
  if (nextEmail && nextEmail === PRIMARY_OWNER_EMAIL) {
    res.status(403).json({ error: 'Primary Owner email cannot be assigned to another account.' });
    return;
  }

  let nextStatus: AccountStatusType = String(target.account_status || (target.is_active ? 'active' : 'inactive')) as AccountStatusType;
  if (accountStatus !== undefined) {
    if (!['active', 'inactive', 'suspended'].includes(String(accountStatus))) {
      res.status(400).json({ error: 'Invalid account status.' });
      return;
    }
    nextStatus = accountStatus as AccountStatusType;
  }
  const nextIsActive = nextStatus === 'active' ? 1 : 0;

  let nextPasswordHash = target.password_hash;
  let passwordChanged = false;
  if (newPassword !== undefined && String(newPassword).length > 0) {
    if (String(newPassword).length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }
    nextPasswordHash = bcrypt.hashSync(String(newPassword), 10);
    passwordChanged = true;
  }

  const nextPerms =
    permissions !== undefined
      ? parseAdminPermissions(permissions, nextRole)
      : parseAdminPermissions(target.permissions_json, nextRole);

  db.prepare(
    `UPDATE users
     SET username = ?, full_name = ?, role = ?, password_hash = ?, phone = ?,
         firebase_email = ?, account_status = ?, is_active = ?, permissions_json = ?
     WHERE id = ?`
  ).run(
    nextUsername,
    nextFullName,
    nextRole,
    nextPasswordHash,
    nextPhone,
    nextEmail,
    nextStatus,
    nextIsActive,
    JSON.stringify(nextPerms),
    id
  );

  // Sync linked member active status when member status changes
  if (target.member_id) {
    db.prepare(`UPDATE members SET full_name = ?, phone = ?, status = ? WHERE id = ?`).run(
      nextFullName,
      nextPhone,
      nextIsActive ? 'active' : 'inactive',
      target.member_id
    );
  }

  // Revoke active sessions if password, role, or status changed
  if (passwordChanged || nextRole !== target.role || nextStatus !== target.account_status || nextUsername !== target.username) {
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);
    revokeCommitteeUserSessions(req.user!.committeeId, id);
  }

  const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as any;
  syncUserLoginDirectory(
    req.user!.committeeId,
    updated.id,
    updated.username,
    updated.firebase_email || '',
    updated.role,
    updated.phone || ''
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_ACCOUNT_UPDATED',
    entityType: 'users',
    entityId: id,
    beforeData: {
      username: target.username,
      fullName: target.full_name,
      role: target.role,
      accountStatus: target.account_status,
    },
    afterData: {
      username: updated.username,
      fullName: updated.full_name,
      role: updated.role,
      accountStatus: updated.account_status,
      passwordChanged,
      permissions: nextPerms,
    },
    reason: String(reason || `Owner updated account ${updated.username}`).slice(0, 400),
  });

  broadcastUpdate('all');
  res.json({ ok: true, previousRole: target.role, account: serializeUserRow(updated) });
});

app.patch('/api/owner/accounts/:id/status', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const { accountStatus, reason } = req.body || {};
  if (!['active', 'inactive', 'suspended'].includes(String(accountStatus))) {
    res.status(400).json({ error: 'Status must be active, inactive, or suspended.' });
    return;
  }

  const target = ensureAccountInLocalSqlite(id, req.user!.committeeId, req.body?.accountFallback || req.body);
  if (!target) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (target.role === 'owner') {
    res.status(403).json({ error: 'Owner account cannot be deactivated or suspended.' });
    return;
  }

  const nextIsActive = accountStatus === 'active' ? 1 : 0;
  db.prepare(`UPDATE users SET account_status = ?, is_active = ? WHERE id = ?`).run(accountStatus, nextIsActive, id);
  if (!nextIsActive) {
    db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);
    revokeCommitteeUserSessions(req.user!.committeeId, id);
  }
  if (target.member_id) {
    db.prepare(`UPDATE members SET status = ? WHERE id = ?`).run(nextIsActive ? 'active' : 'inactive', target.member_id);
  }

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_ACCOUNT_STATUS_CHANGED',
    entityType: 'users',
    entityId: id,
    beforeData: { username: target.username, accountStatus: target.account_status },
    afterData: { username: target.username, accountStatus },
    reason: String(reason || `Owner set ${target.username} status to ${accountStatus}`).slice(0, 400),
  });

  broadcastUpdate('all');
  res.json({ ok: true, accountStatus });
});

const ownerPasswordResetCooldowns = new Map<string, number>();
const PASSWORD_RESET_COOLDOWN_MS = 30_000;

app.post('/api/owner/accounts/:id/password-reset-prepare', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const { email, saveEmailToAccount } = req.body || {};

  const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as any;
  if (!target) {
    res.status(404).json({ error: 'Registered user account not found.' });
    return;
  }

  const rawEmail = String(email || target.firebase_email || '').trim().toLowerCase();
  if (!rawEmail || rawEmail.length > 160 || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(rawEmail)) {
    res.status(400).json({ error: 'A valid email address is required to trigger a Firebase password reset email.' });
    return;
  }

  // Protected Owner email cannot be overridden to an unverified address
  if (target.role === 'owner' && target.firebase_email && rawEmail !== String(target.firebase_email).toLowerCase()) {
    res.status(403).json({
      error: `For security, Owner password reset emails can only be sent to the verified Owner email (${target.firebase_email}).`,
    });
    return;
  }

  const lastSentAt = ownerPasswordResetCooldowns.get(target.id) || 0;
  const elapsed = Date.now() - lastSentAt;
  if (elapsed < PASSWORD_RESET_COOLDOWN_MS) {
    const waitSec = Math.ceil((PASSWORD_RESET_COOLDOWN_MS - elapsed) / 1000);
    res.status(429).json({
      error: `A password reset email was just sent for ${target.username}. Please wait ${waitSec}s before sending another.`,
    });
    return;
  }

  let emailSaved = false;
  if (saveEmailToAccount && target.role !== 'owner' && rawEmail !== String(target.firebase_email || '').toLowerCase()) {
    db.prepare(`UPDATE users SET firebase_email = ? WHERE id = ?`).run(rawEmail, target.id);
    emailSaved = true;
  }

  res.json({
    ok: true,
    targetUserId: target.id,
    username: target.username,
    email: rawEmail,
    emailSaved,
  });
});

app.post('/api/owner/accounts/:id/password-reset-audit', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const { email, reason, dispatchedVia } = req.body || {};

  const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as any;
  if (!target) {
    res.status(404).json({ error: 'Registered user account not found.' });
    return;
  }

  const cleanEmail = String(email || target.firebase_email || '').trim().toLowerCase().slice(0, 160);
  if (!cleanEmail || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(cleanEmail)) {
    res.status(400).json({ error: 'Valid email is required for audit logging.' });
    return;
  }

  const provider = dispatchedVia === 'cloud_function' ? 'firebase_cloud_function' : 'firebase_auth_sdk';
  const triggeredAt = new Date().toISOString();
  ownerPasswordResetCooldowns.set(target.id, Date.now());

  const auditLog = addAuditLog({
    adminId: req.user!.id,
    adminName: `${req.user!.fullName} (${req.user!.username})`,
    action: 'OWNER_PASSWORD_RESET_EMAIL_SENT',
    entityType: 'users',
    entityId: target.id,
    afterData: {
      targetUserId: target.id,
      targetUsername: target.username,
      targetFullName: target.full_name,
      targetRole: target.role,
      targetEmail: cleanEmail,
      triggeredByAdminId: req.user!.id,
      triggeredByUsername: req.user!.username,
      triggeredByName: req.user!.fullName,
      triggeredByRole: req.user!.role,
      triggeredAt,
      provider,
    },
    reason: String(
      reason ||
        `Administrator ${req.user!.fullName} (${req.user!.username}) sent Firebase password reset email to ${cleanEmail} for ${target.username}`
    ).slice(0, 400),
  });

  broadcastUpdate('all');
  res.json({ ok: true, auditLog });
});

app.delete('/api/owner/accounts/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id) as any;
  if (!target) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (target.role === 'owner' || target.id === req.user!.id) {
    res.status(403).json({ error: 'Protected Owner account can NEVER be deleted.' });
    return;
  }

  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);
  db.prepare(`DELETE FROM users WHERE id = ?`).run(id);
  revokeCommitteeUserSessions(req.user!.committeeId, id);
  removeUserFromLoginDirectory(req.user!.committeeId, id);

  // If linked to a member, keep financial history intact and mark member inactive only if they have payments; otherwise keep member record intact
  if (target.member_id) {
    db.prepare(`UPDATE members SET status = 'inactive' WHERE id = ?`).run(target.member_id);
  }

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_ACCOUNT_DELETED',
    entityType: 'users',
    entityId: id,
    beforeData: {
      username: target.username,
      fullName: target.full_name,
      role: target.role,
      memberId: target.member_id,
    },
    afterData: null,
    reason: `Owner deleted login account ${target.username} (financial ledger records preserved)`,
  });

  broadcastUpdate('all');
  res.json({ ok: true });
});

// ---------- OWNER BANK ACCOUNTS, UPI IDs & QR SCANNER MANAGEMENT ----------
app.post('/api/owner/banks', requireAuth, requireOwner, (req, res) => {
  const { bankName, accountName, accountNumber, ifsc, branch, upiId, qrCodeUrl, fundScope, openingBalance, instructions } =
    req.body || {};

  const cleanBank = String(bankName || '').trim().slice(0, 120);
  const cleanAcctName = String(accountName || '').trim().slice(0, 160);
  const cleanAcctNum = String(accountNumber || '').trim().slice(0, 40);
  const cleanIfsc = String(ifsc || '').trim().toUpperCase().slice(0, 20);

  if (!cleanBank || !cleanAcctName || cleanAcctNum.length < 4 || cleanIfsc.length < 4) {
    res.status(400).json({ error: 'Bank name, account holder name, account number (min 4 chars), and IFSC are required.' });
    return;
  }

  const cleanUpi = String(upiId || '').trim().slice(0, 120);
  if (cleanUpi && !UPI_ID_REGEX.test(cleanUpi)) {
    res.status(400).json({ error: 'Invalid UPI ID format (e.g., committee@boi).' });
    return;
  }

  const cleanQr = String(qrCodeUrl || '').trim().slice(0, 500);
  if (cleanQr && !isSafeMediaUrl(cleanQr)) {
    res.status(400).json({ error: 'Invalid QR code image URL.' });
    return;
  }

  const id = `bank_${crypto.randomBytes(5).toString('hex')}`;
  db.prepare(
    `INSERT INTO bank_accounts (
       id, bank_name, account_name, account_number, ifsc, branch, upi_id,
       qr_code_url, fund_scope, opening_balance, instructions, is_active, is_demo
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0)`
  ).run(
    id,
    cleanBank,
    cleanAcctName,
    cleanAcctNum,
    cleanIfsc,
    String(branch || '').trim().slice(0, 120),
    cleanUpi,
    cleanQr,
    String(fundScope || 'Committee General Bank Account').trim().slice(0, 120),
    Number(openingBalance || 0),
    String(instructions || '').trim().slice(0, 500)
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_BANK_CREATED',
    entityType: 'bank_accounts',
    entityId: id,
    afterData: { bankName: cleanBank, accountName: cleanAcctName, upiId: cleanUpi, hasQr: Boolean(cleanQr) },
    reason: `Owner added bank account ${cleanBank}`,
  });

  broadcastUpdate('banks');
  res.status(201).json({ ok: true, id });
});

app.put('/api/owner/banks/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const existing = db.prepare(`SELECT * FROM bank_accounts WHERE id = ?`).get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Bank account not found.' });
    return;
  }

  const {
    bankName,
    accountName,
    accountNumber,
    ifsc,
    branch,
    upiId,
    qrCodeUrl,
    fundScope,
    openingBalance,
    instructions,
    isActive,
  } = req.body || {};

  let nextUpi = existing.upi_id || '';
  if (upiId !== undefined) {
    const cleanUpi = String(upiId || '').trim().slice(0, 120);
    if (cleanUpi && !UPI_ID_REGEX.test(cleanUpi)) {
      res.status(400).json({ error: 'Invalid UPI ID format (leave empty to remove UPI ID).' });
      return;
    }
    nextUpi = cleanUpi;
  }

  let nextQr = existing.qr_code_url || '';
  if (qrCodeUrl !== undefined) {
    const cleanQr = String(qrCodeUrl || '').trim().slice(0, 500);
    if (cleanQr && !isSafeMediaUrl(cleanQr)) {
      res.status(400).json({ error: 'Invalid QR code image URL.' });
      return;
    }
    nextQr = cleanQr;
  }

  const nextBankName = bankName !== undefined && String(bankName).trim() ? String(bankName).trim().slice(0, 120) : existing.bank_name;
  const nextAcctName = accountName !== undefined && String(accountName).trim() ? String(accountName).trim().slice(0, 160) : existing.account_name;
  const nextAcctNum = accountNumber !== undefined && String(accountNumber).trim() ? String(accountNumber).trim().slice(0, 40) : existing.account_number;
  const nextIfsc = ifsc !== undefined && String(ifsc).trim() ? String(ifsc).trim().toUpperCase().slice(0, 20) : existing.ifsc;
  const nextBranch = branch !== undefined ? String(branch).trim().slice(0, 120) : existing.branch;
  const nextScope = fundScope !== undefined ? String(fundScope).trim().slice(0, 120) : existing.fund_scope;
  const nextOpening = openingBalance !== undefined ? Number(openingBalance) : existing.opening_balance;
  const nextInstructions = instructions !== undefined ? String(instructions).trim().slice(0, 500) : existing.instructions;
  const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : existing.is_active;

  db.prepare(
    `UPDATE bank_accounts
     SET bank_name = ?, account_name = ?, account_number = ?, ifsc = ?, branch = ?,
         upi_id = ?, qr_code_url = ?, fund_scope = ?, opening_balance = ?, instructions = ?, is_active = ?
     WHERE id = ?`
  ).run(
    nextBankName,
    nextAcctName,
    nextAcctNum,
    nextIfsc,
    nextBranch,
    nextUpi,
    nextQr,
    nextScope,
    nextOpening,
    nextInstructions,
    nextActive,
    id
  );

  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_BANK_UPDATED',
    entityType: 'bank_accounts',
    entityId: id,
    beforeData: {
      bankName: existing.bank_name,
      upiId: existing.upi_id,
      qrCodeUrl: existing.qr_code_url,
      isActive: Boolean(existing.is_active),
    },
    afterData: {
      bankName: nextBankName,
      upiId: nextUpi,
      qrCodeUrl: nextQr,
      isActive: Boolean(nextActive),
    },
    reason: 'Owner updated bank account / UPI ID / QR scanner settings',
  });

  broadcastUpdate('banks');
  res.json({ ok: true });
});

app.delete('/api/owner/banks/:id', requireAuth, requireOwner, (req, res) => {
  const { id } = req.params;
  const existing = db.prepare(`SELECT * FROM bank_accounts WHERE id = ?`).get(id) as any;
  if (!existing) {
    res.status(404).json({ error: 'Bank account not found.' });
    return;
  }

  const txnRef = (db.prepare(`SELECT COUNT(*) as c FROM transactions WHERE bank_account_id = ?`).get(id) as { c: number }).c;
  const subRef = (db.prepare(`SELECT COUNT(*) as c FROM payment_submissions WHERE bank_account_id = ?`).get(id) as { c: number }).c;

  if (txnRef > 0 || subRef > 0) {
    db.prepare(`UPDATE bank_accounts SET is_active = 0 WHERE id = ?`).run(id);
    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'OWNER_BANK_DEACTIVATED',
      entityType: 'bank_accounts',
      entityId: id,
      beforeData: { bankName: existing.bank_name, isActive: Boolean(existing.is_active) },
      afterData: { isActive: false, preservedReferences: txnRef + subRef },
      reason: 'Owner deactivated bank account (historical transactions preserved for ledger integrity)',
    });
    broadcastUpdate('banks');
    res.json({ ok: true, mode: 'deactivated_history_preserved' });
    return;
  }

  db.prepare(`DELETE FROM bank_accounts WHERE id = ?`).run(id);
  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_BANK_DELETED',
    entityType: 'bank_accounts',
    entityId: id,
    beforeData: { bankName: existing.bank_name, accountNumber: existing.account_number },
    afterData: null,
    reason: 'Owner deleted unused bank account',
  });

  broadcastUpdate('banks');
  res.json({ ok: true, mode: 'deleted' });
});

// ---------- PROTECTED MAIN APP NAME (SPECIAL PLATFORM OWNER VERIFICATION ONLY) ----------
app.post('/api/owner/branding/app-name', requireAuth, requireOwner, async (req, res) => {
  if (req.user!.committeeId !== LEGACY_COMMITTEE_ID) {
    res.status(403).json({
      error: 'Only the Primary Platform Owner can rename the global application. Use My Committee Profile to edit your own Committee Name, Village, Address, and Logo.',
    });
    return;
  }
  const {
    newAppMainName,
    resetToDefault,
    confirmationPhrase,
    reason,
    ownerPassword,
    ownerPin,
    firebaseIdToken,
  } = req.body || {};

  if (String(confirmationPhrase || '').trim() !== 'UNLOCK SGN COMMITTEE HISAAB') {
    res.status(400).json({
      error: 'Special Confirmation Phrase required: type exactly "UNLOCK SGN COMMITTEE HISAAB".',
    });
    return;
  }

  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 8) {
    res.status(400).json({ error: 'Please provide an audit reason (minimum 8 characters).' });
    return;
  }

  const targetName = resetToDefault ? DEFAULT_APP_MAIN_NAME : String(newAppMainName || '').trim();
  if (targetName.length < 3 || targetName.length > 80) {
    res.status(400).json({ error: 'Main App Name must be between 3 and 80 characters.' });
    return;
  }

  // Require Special Owner Verification: fresh Firebase ID token OR valid Owner Password OR valid Owner PIN
  const ownerRow = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'owner'`).get(req.user!.id) as any;
  let verifiedMethod: string | null = null;

  if (firebaseIdToken && typeof firebaseIdToken === 'string') {
    try {
      const fb = await verifyFirebaseIdToken(firebaseIdToken);
      if (fb.email === PRIMARY_OWNER_EMAIL) {
        verifiedMethod = 'firebase_google_reauth';
      }
    } catch {
      verifiedMethod = null;
    }
  }
  if (!verifiedMethod && ownerPin && ownerRow?.owner_pin_hash && bcrypt.compareSync(String(ownerPin), ownerRow.owner_pin_hash)) {
    verifiedMethod = 'owner_pin';
  }
  if (
    !verifiedMethod &&
    ownerPassword &&
    ownerRow?.password_hash &&
    bcrypt.compareSync(String(ownerPassword), ownerRow.password_hash)
  ) {
    verifiedMethod = 'owner_password';
  }

  if (!verifiedMethod) {
    res.status(401).json({
      error:
        'Special Owner Verification failed. Provide a valid Owner Password, Owner Verification PIN, or fresh Firebase Google verification.',
    });
    return;
  }

  const before = getAppSettings();
  const upsert = db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)`);
  upsert.run('appMainName', targetName);
  upsert.run('appMainNameLocked', 'true');

  const after = getAppSettings();
  addAuditLog({
    adminId: req.user!.id,
    adminName: req.user!.fullName,
    action: 'OWNER_PROTECTED_APP_NAME_CHANGED',
    entityType: 'protected_branding',
    entityId: 'appMainName',
    beforeData: { appMainName: before.appMainName },
    afterData: { appMainName: after.appMainName, verifiedMethod },
    reason: cleanReason.slice(0, 400),
  });

  broadcastUpdate('settings');
  res.json({ ok: true, settings: after, verifiedMethod });
});

// ---------- STARTUP NON-DESTRUCTIVE FIRESTORE -> ISOLATED SQLITE HYDRATION ----------
// Any authenticated user of this committee can trigger non-destructive INSERT OR IGNORE hydration
// after a cold-start/redeploy so Members never see an empty 0-record dashboard after server restarts.
// Settings mutations inside hydration remain strictly Admin-only.
app.post('/api/sync/hydrate-from-firestore', requireAuth, (req, res) => {
  const isAdminActor = isAdminRole(req.user?.role);
  const body = req.body || {};
  const settingsIn = isAdminActor && body.settings && typeof body.settings === 'object' ? body.settings : null;
  const fundsIn = Array.isArray(body.funds) ? body.funds.slice(0, 200) : [];
  const membersIn = Array.isArray(body.members) ? body.members.slice(0, 5000) : [];
  const contributionsIn = Array.isArray(body.contributions) ? body.contributions.slice(0, 20000) : [];
  const transactionsIn = Array.isArray(body.transactions) ? body.transactions.slice(0, 10000) : [];
  const bankAccountsIn = Array.isArray(body.bankAccounts) ? body.bankAccounts.slice(0, 50) : [];
  const staffIn = Array.isArray(body.staff) ? body.staff.slice(0, 500) : [];
  const positionsIn = Array.isArray(body.positions) ? body.positions.slice(0, 200) : [];
  const closingsIn = Array.isArray(body.closings) ? body.closings.slice(0, 360) : [];
  const meetingsIn = Array.isArray(body.meetings) ? body.meetings.slice(0, 1000) : [];
  const marriageFundIn = Array.isArray(body.marriageFund) ? body.marriageFund.slice(0, 5000) : [];
  const adminsIn = isAdminActor && Array.isArray(body.admins) ? body.admins.slice(0, 100) : [];
  const approvalRequestsIn = isAdminActor && Array.isArray(body.approvalRequests) ? body.approvalRequests.slice(0, 1000) : [];

  const restored = {
    settings: 0,
    funds: 0,
    members: 0,
    contributions: 0,
    transactions: 0,
    bankAccounts: 0,
    staff: 0,
    positions: 0,
    closings: 0,
    meetings: 0,
    marriageFund: 0,
    admins: 0,
    approvalRequests: 0,
  };

  const todayISO = getTodayISO();
  const nowISO = new Date().toISOString();

  const runHydrate = db.transaction(() => {
    const currentSettings = getAppSettings();
    const incomingHasRealData =
      settingsIn?.isDemoDataActive === false ||
      membersIn.some((m: any) => m && !m.isDemo) ||
      transactionsIn.some((t: any) => t && !t.isDemo) ||
      staffIn.some((s: any) => s && !s.isDemo) ||
      positionsIn.some((p: any) => p && !p.isDemo) ||
      bankAccountsIn.some((b: any) => b && !b.isDemo) ||
      meetingsIn.length > 0 ||
      marriageFundIn.length > 0;

    // On a fresh Render restart, the legacy committee DB auto-seeds sample demo rows
    // (is_demo = 1) and demo fund balances. Before hydrating real Firebase Cloud records,
    // remove ONLY those seeded is_demo = 1 rows if local SQLite has 0 real records so demo
    // balances/rows never collide with or block the user's real Firebase records.
    let clearedDemoBeforeHydrate = false;
    if (incomingHasRealData && currentSettings.isDemoDataActive) {
      const realMemberCount = Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM members WHERE is_demo = 0`).get() as { c: number } | undefined)?.c || 0
      );
      const realTxnCount = Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM transactions WHERE is_demo = 0`).get() as { c: number } | undefined)?.c || 0
      );
      if (realMemberCount === 0 && realTxnCount === 0) {
        db.prepare(`DELETE FROM approvals WHERE transaction_id IN (SELECT id FROM transactions WHERE is_demo = 1)`).run();
        db.prepare(`DELETE FROM double_entry_lines WHERE transaction_id IN (SELECT id FROM transactions WHERE is_demo = 1)`).run();
        db.prepare(`DELETE FROM member_payments WHERE is_demo = 1`).run();
        db.prepare(`DELETE FROM contributions WHERE member_id IN (SELECT id FROM members WHERE is_demo = 1)`).run();
        db.prepare(`DELETE FROM payment_submissions WHERE is_demo = 1`).run();
        db.prepare(`DELETE FROM salaries WHERE is_demo = 1`).run();
        db.prepare(`DELETE FROM staff WHERE is_demo = 1`).run();
        db.prepare(`DELETE FROM transactions WHERE is_demo = 1`).run();
        db.prepare(`DELETE FROM members WHERE is_demo = 1`).run();
        db.prepare(`DELETE FROM committee_members WHERE is_demo = 1`).run();
        db.prepare(`DELETE FROM bank_accounts WHERE is_demo = 1`).run();
        db.prepare(`UPDATE funds SET opening_balance = 0`).run();
        db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('isDemoDataActive', 'false')`).run();
        clearedDemoBeforeHydrate = true;
      }
    }

    // 1. Settings (preserve AMANAT branding; restore permanent committee logo URL & storage path!)
    if (settingsIn) {
      const upsertSetting = db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)`);
      const hydratedLogoUrl = isSafePhotoOrLogoUrl(settingsIn.appLogoUrl || settingsIn.logoUrl);
      const hydratedLogoStoragePath = isSafeStoragePath(settingsIn.appLogoStoragePath || settingsIn.logoStoragePath);
      const allowedKeys: Array<[string, (v: any) => string | null]> = [
        ['committeeName', (v) => (typeof v === 'string' && v.trim().length >= 2 ? v.trim().slice(0, 200) : null)],
        ['committeeAddress', (v) => (typeof v === 'string' && v.trim().length >= 3 ? v.trim().slice(0, 300) : null)],
        ['defaultLanguage', (v) => (v === 'en' || v === 'hi' || v === 'ur' ? v : null)],
        ['memberLoginEnabled', (v) => (typeof v === 'boolean' ? String(v) : null)],
        ['autoBackupEnabled', (v) => (typeof v === 'boolean' ? String(v) : null)],
        ['dualApprovalEnabled', (v) => (typeof v === 'boolean' ? String(v) : null)],
        ['dualApprovalLimit', (v) => (Number.isFinite(Number(v)) && Number(v) >= 500 ? String(Number(v)) : null)],
        ['reminderDayOfMonth', (v) => (Number.isFinite(Number(v)) ? String(Math.max(1, Math.min(28, Math.round(Number(v))))) : null)],
        ['reminderFrequency', (v) => (v === 'monthly' || v === 'weekly' || v === 'biweekly' ? v : null)],
        ['defaultMonthlyContribution', (v) => (Number.isFinite(Number(v)) && Number(v) >= 10 ? String(Number(v)) : null)],
        ['hideMemberPhonesForMembers', (v) => (typeof v === 'boolean' ? String(v) : null)],
        ['sadarName', (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : null)],
        ['sadarPhone', (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 24) : null)],
        ['sadarPhotoUrl', (v) => {
          const safe = isSafePhotoOrLogoUrl(v);
          return safe || null;
        }],
        ['secretaryName', (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : null)],
        ['secretaryPhone', (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 24) : null)],
        ['secretaryPhotoUrl', (v) => {
          const safe = isSafePhotoOrLogoUrl(v);
          return safe || null;
        }],
      ];
      for (const [k, normalize] of allowedKeys) {
        const val = normalize(settingsIn[k]);
        if (val !== null) {
          upsertSetting.run(k, val);
          restored.settings += 1;
        }
      }
      if (hydratedLogoUrl) {
        upsertSetting.run('appLogoUrl', hydratedLogoUrl);
        restored.settings += 1;
      }
      if (hydratedLogoStoragePath) {
        upsertSetting.run('appLogoStoragePath', hydratedLogoStoragePath);
        restored.settings += 1;
      }
      if (settingsIn.committeeName || settingsIn.committeeAddress || hydratedLogoUrl || hydratedLogoStoragePath) {
        updateCommitteeProfileInRegistry(req.user!.committeeId, {
          committeeName: typeof settingsIn.committeeName === 'string' ? settingsIn.committeeName.trim().slice(0, 200) : undefined,
          address: typeof settingsIn.committeeAddress === 'string' ? settingsIn.committeeAddress.trim().slice(0, 300) : undefined,
          village: typeof settingsIn.village === 'string' ? settingsIn.village.trim().slice(0, 160) : undefined,
          logoUrl: hydratedLogoUrl || undefined,
          logoStoragePath: hydratedLogoStoragePath || undefined,
        });
      }
    }

    // 2. Funds (hydrate additions, edits, opening balance, and deleted-fund cleanup safely from Firestore)
    const selectFund = db.prepare(`SELECT * FROM funds WHERE id = ?`);
    const insertFund = db.prepare(
      `INSERT OR IGNORE INTO funds (id, code, name_en, name_hi, name_ur, description, scope, is_restricted, restricted_rule, opening_balance, sort_order, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateFundFromCloud = db.prepare(
      `UPDATE funds
       SET code = ?, name_en = ?, name_hi = ?, name_ur = ?, description = ?, scope = ?, is_restricted = ?, restricted_rule = ?, opening_balance = ?, is_active = ?
       WHERE id = ?`
    );

    const cloudFundIds = new Set<string>();
    fundsIn.forEach((f: any, idx: number) => {
      const id = String(f?.id || '').trim().slice(0, 80);
      if (!id) return;
      cloudFundIds.add(id);
      const openingBal = Number.isFinite(Number(f.openingBalance)) ? Number(f.openingBalance) : 0;
      const code = String(f.code || id).trim().slice(0, 32) || id;
      const scope = ['masjid', 'madrasa', 'restricted', 'general'].includes(f.scope) ? f.scope : 'general';
      const nameEn = String(f.nameEn || 'Fund').trim().slice(0, 120);
      const nameHi = String(f.nameHi || nameEn).trim().slice(0, 120);
      const nameUr = String(f.nameUr || nameEn).trim().slice(0, 120);
      const desc = String(f.description || f.restrictedRule || '').trim().slice(0, 400);
      const rule = String(f.restrictedRule || desc).trim().slice(0, 300);
      const isRestrictedVal = f.isRestricted ? 1 : 0;
      const isActiveVal = f.isActive === false ? 0 : 1;

      const existing = selectFund.get(id) as any;
      if (!existing) {
        const info = insertFund.run(
          id,
          code,
          nameEn,
          nameHi,
          nameUr,
          desc,
          scope,
          isRestrictedVal,
          rule,
          openingBal,
          100 + idx,
          isActiveVal
        );
        if (info.changes > 0) restored.funds += 1;
      } else {
        const nextOpening =
          openingBal !== 0 || Number(existing.opening_balance || 0) === 0 || clearedDemoBeforeHydrate
            ? openingBal
            : Number(existing.opening_balance || 0);
        updateFundFromCloud.run(
          code,
          nameEn,
          nameHi,
          nameUr,
          desc || existing.description || '',
          scope,
          isRestrictedVal,
          rule || existing.restricted_rule || '',
          nextOpening,
          isActiveVal,
          id
        );
        restored.funds += 1;
      }
    });

    // If Firestore holds an authoritative multi-fund snapshot (e.g., after a fund was deleted and remaining funds synced),
    // remove any fresh default seed fund that was deleted in Firestore AND has zero linked financial records.
    if (cloudFundIds.size >= 5) {
      const localFunds = db.prepare(`SELECT id FROM funds`).all() as Array<{ id: string }>;
      const countTxns = db.prepare(`SELECT COUNT(*) as c FROM transactions WHERE fund_id = ? OR target_fund_id = ?`);
      const countStaff = db.prepare(`SELECT COUNT(*) as c FROM staff WHERE fund_id = ?`);
      const countSubs = db.prepare(`SELECT COUNT(*) as c FROM payment_submissions WHERE fund_id = ?`);
      const deleteSeedFund = db.prepare(`DELETE FROM funds WHERE id = ?`);
      for (const lf of localFunds) {
        if (cloudFundIds.has(lf.id)) continue;
        const tCount = Number((countTxns.get(lf.id, lf.id) as { c: number } | undefined)?.c || 0);
        const sCount = Number((countStaff.get(lf.id) as { c: number } | undefined)?.c || 0);
        const pCount = Number((countSubs.get(lf.id) as { c: number } | undefined)?.c || 0);
        if (tCount === 0 && sCount === 0 && pCount === 0) {
          deleteSeedFund.run(lf.id);
        }
      }
    }

    // Ensure we know valid fund IDs for transaction FK integrity
    const validFunds = new Set<string>(
      (db.prepare(`SELECT id FROM funds`).all() as Array<{ id: string }>).map((r) => r.id)
    );
    const fallbackFundId = validFunds.has('masjid_general')
      ? 'masjid_general'
      : Array.from(validFunds)[0] || 'masjid_general';

    // 3. Bank Accounts
    const insertBank = db.prepare(
      `INSERT OR IGNORE INTO bank_accounts (id, bank_name, account_name, account_number, ifsc, branch, upi_id, qr_code_url, fund_scope, opening_balance, instructions, is_active, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const b of bankAccountsIn) {
      const id = String(b?.id || '').trim().slice(0, 80);
      if (!id) continue;
      const info = insertBank.run(
        id,
        String(b.bankName || 'Committee Bank').trim().slice(0, 120),
        String(b.accountName || 'Committee Account').trim().slice(0, 160),
        String(b.accountNumber || '0000').trim().slice(0, 40),
        String(b.ifsc || '0000').trim().slice(0, 20),
        String(b.branch || '').trim().slice(0, 120),
        String(b.upiId || '').trim().slice(0, 120),
        typeof b.qrCodeUrl === 'string' && !b.qrCodeUrl.startsWith('data:') ? b.qrCodeUrl.slice(0, 500) : '',
        String(b.fundScope || 'All Funds').trim().slice(0, 120),
        Number.isFinite(Number(b.openingBalance)) ? Number(b.openingBalance) : 0,
        String(b.instructions || '').trim().slice(0, 500),
        b.isActive === false ? 0 : 1,
        b.isDemo ? 1 : 0
      );
      if (info.changes > 0) restored.bankAccounts += 1;
    }

    // 4. Members (non-destructive upsert preserving existing photos when cloud field is empty)
    const selectMemberById = db.prepare(`SELECT id, profile_photo_url, profile_photo_storage_path FROM members WHERE id = ?`);
    const insertMember = db.prepare(
      `INSERT OR IGNORE INTO members (
         id, member_code, full_name, phone, village, monthly_amount,
         contribution_frequency, contribution_period_months, joining_date, status,
         profile_photo_url, profile_photo_storage_path, is_demo
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateMemberFromCloud = db.prepare(
      `UPDATE members
       SET full_name = ?, village = ?, monthly_amount = ?,
           contribution_frequency = ?, contribution_period_months = ?, joining_date = ?, status = ?,
           profile_photo_url = ?, profile_photo_storage_path = ?
       WHERE id = ?`
    );
    const syncMemberPhotoToUser = db.prepare(
      `UPDATE users SET profile_photo_url = ?, profile_photo_storage_path = ? WHERE member_id = ?`
    );
    let hasNonDemoData = false;
    for (const m of membersIn) {
      const id = String(m?.id || '').trim().slice(0, 80);
      if (!id) continue;
      const isDemo = Boolean(m.isDemo);
      if (!isDemo) hasNonDemoData = true;
      const jDate = typeof m.joiningDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.joiningDate)
        ? m.joiningDate
        : todayISO;
      const freqNorm = normalizeContributionFrequency(m.contributionFrequency, m.contributionPeriodMonths);
      const cloudPhotoUrl = isSafePhotoOrLogoUrl(m.profilePhotoUrl);
      const cloudPhotoPath = isSafeStoragePath(m.profilePhotoStoragePath);
      const existingMember = selectMemberById.get(id) as any;

      if (!existingMember) {
        const info = insertMember.run(
          id,
          String(m.memberCode || id).trim().slice(0, 32),
          String(m.fullName || 'Member').trim().slice(0, 120),
          String(m.phone || m.phoneMasked || '').trim().slice(0, 24),
          String(m.village || '').trim().slice(0, 160),
          Math.max(1, Number(m.monthlyAmount || 500)),
          freqNorm.frequency,
          freqNorm.periodMonths,
          jDate,
          m.status === 'inactive' ? 'inactive' : 'active',
          cloudPhotoUrl,
          cloudPhotoPath,
          isDemo ? 1 : 0
        );
        if (info.changes > 0) restored.members += 1;
      } else {
        const nextPhotoUrl = cloudPhotoUrl || String(existingMember.profile_photo_url || '');
        const nextPhotoPath = cloudPhotoPath || String(existingMember.profile_photo_storage_path || '');
        updateMemberFromCloud.run(
          String(m.fullName || 'Member').trim().slice(0, 120),
          String(m.village || '').trim().slice(0, 160),
          Math.max(1, Number(m.monthlyAmount || 500)),
          freqNorm.frequency,
          freqNorm.periodMonths,
          jDate,
          m.status === 'inactive' ? 'inactive' : 'active',
          nextPhotoUrl,
          nextPhotoPath,
          id
        );
        restored.members += 1;
      }

      if (cloudPhotoUrl) {
        syncMemberPhotoToUser.run(cloudPhotoUrl, cloudPhotoPath, id);
      }
    }

    // 5. Staff
    const insertStaff = db.prepare(
      `INSERT OR IGNORE INTO staff (id, name, designation, institution, fund_id, monthly_salary, joining_date, phone, status, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const st of staffIn) {
      const id = String(st?.id || '').trim().slice(0, 80);
      if (!id) continue;
      const fid = validFunds.has(String(st.fundId || '')) ? String(st.fundId) : fallbackFundId;
      const jDate = typeof st.joiningDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(st.joiningDate)
        ? st.joiningDate
        : todayISO;
      const info = insertStaff.run(
        id,
        String(st.name || 'Staff Member').trim().slice(0, 120),
        String(st.designation || 'Staff').trim().slice(0, 100),
        st.institution === 'madrasa' ? 'madrasa' : 'masjid',
        fid,
        Math.max(1, Number(st.monthlySalary || 1000)),
        jDate,
        String(st.phone || '').trim().slice(0, 24),
        st.status === 'inactive' ? 'inactive' : 'active',
        st.isDemo ? 1 : 0
      );
      if (info.changes > 0) restored.staff += 1;
    }

    // 6. Committee Positions
    const insertPos = db.prepare(
      `INSERT OR IGNORE INTO committee_members (id, role_key, designation_en, designation_hi, designation_ur, full_name, phone, appointment_date, term_start, term_end, is_active, updated_by_name, updated_at, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of positionsIn) {
      const id = String(p?.id || '').trim().slice(0, 80);
      if (!id) continue;
      const rawTitle = String(p.designationEn || p.roleTitle || '').toLowerCase();
      const inferredRoleKey = ['sadar', 'secretary', 'treasurer', 'vice_president', 'member'].includes(p.roleKey)
        ? p.roleKey
        : rawTitle.includes('sadar') || rawTitle.includes('president')
        ? 'sadar'
        : rawTitle.includes('secretary') || rawTitle.includes('सेक्रेटरी')
        ? 'secretary'
        : rawTitle.includes('treasurer') || rawTitle.includes('khazanchi')
        ? 'treasurer'
        : rawTitle.includes('vice') || rawTitle.includes('naib')
        ? 'vice_president'
        : 'member';
      const roleKey = inferredRoleKey;
      const info = insertPos.run(
        id,
        roleKey,
        String(p.designationEn || 'Committee Member').trim().slice(0, 120),
        String(p.designationHi || p.designationEn || '').trim().slice(0, 120),
        String(p.designationUr || p.designationEn || '').trim().slice(0, 120),
        String(p.fullName || 'Committee Member').trim().slice(0, 120),
        String(p.phone || '').trim().slice(0, 24),
        String(p.appointmentDate || todayISO).trim().slice(0, 32),
        String(p.termStart || todayISO).trim().slice(0, 32),
        String(p.termEnd || todayISO).trim().slice(0, 32),
        p.isActive === false ? 0 : 1,
        String(p.updatedByName || 'Firebase Sync').trim().slice(0, 120),
        nowISO,
        p.isDemo ? 1 : 0
      );
      if (info.changes > 0) restored.positions += 1;
    }

    // 7. Monthly Closings
    const insertClosing = db.prepare(
      `INSERT OR IGNORE INTO monthly_closings (month_key, is_locked, total_income, total_expense, outstanding_contributions, pending_salaries, closing_balance, closed_at, closed_by_name, reopen_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const cl of closingsIn) {
      const mk = String(cl?.monthKey || '').trim();
      if (!/^\d{4}-\d{2}$/.test(mk)) continue;
      const info = insertClosing.run(
        mk,
        cl.isLocked === false ? 0 : 1,
        Math.max(0, Number(cl.totalIncome || 0)),
        Math.max(0, Number(cl.totalExpense || 0)),
        Math.max(0, Number(cl.outstandingContributions || 0)),
        Math.max(0, Number(cl.pendingSalaries || 0)),
        Number(cl.closingBalance || 0),
        nowISO,
        String(cl.closedByName || 'Firebase Sync').trim().slice(0, 120),
        cl.reopenReason ? String(cl.reopenReason).trim().slice(0, 400) : null
      );
      if (info.changes > 0) restored.closings += 1;
    }

    // 8. Transactions (+ Double-Entry Ledger lines for restored & cloud-edited approved txns)
    const selectTxnById = db.prepare(
      `SELECT id, txn_number, date, month_key, fund_id, payment_method, amount, category, party_name, description, status FROM transactions WHERE id = ? OR txn_number = ? LIMIT 1`
    );
    const insertTxn = db.prepare(
      `INSERT OR IGNORE INTO transactions (id, txn_number, date, created_at, month_key, type, category, fund_id, target_fund_id, bank_account_id, payment_method, amount, party_name, description, status, created_by, created_by_name, approved_by, approved_by_name, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateTxnFromCloud = db.prepare(
      `UPDATE transactions
       SET date = ?, month_key = ?, fund_id = ?, target_fund_id = ?, bank_account_id = ?,
           payment_method = ?, amount = ?, category = ?, party_name = ?, description = ?, status = ?
       WHERE id = ?`
    );
    for (const tx of transactionsIn) {
      const id = String(tx?.id || '').trim().slice(0, 80);
      const txnNumber = String(tx?.txnNumber || id).trim().slice(0, 48);
      if (!id || !txnNumber) continue;

      const amount = Number(tx.amount || 0);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      const isDemo = Boolean(tx.isDemo);
      if (!isDemo) hasNonDemoData = true;

      const tDate = typeof tx.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tx.date) ? tx.date : todayISO;
      const mKey = typeof tx.monthKey === 'string' && /^\d{4}-\d{2}$/.test(tx.monthKey) ? tx.monthKey : tDate.slice(0, 7);
      const type = ['income', 'expense', 'transfer', 'reversal'].includes(tx.type) ? tx.type : 'income';
      const method = ['Cash', 'UPI', 'Bank'].includes(tx.paymentMethod) ? tx.paymentMethod : 'Cash';
      const status = ['approved', 'pending_approval', 'rejected', 'reversed'].includes(tx.status) ? tx.status : 'approved';
      const fid = validFunds.has(String(tx.fundId || '')) ? String(tx.fundId) : fallbackFundId;
      const targetFid = tx.targetFundId && validFunds.has(String(tx.targetFundId)) ? String(tx.targetFundId) : null;
      const bankAccountId = method === 'Cash' ? null : tx.bankAccountId ? String(tx.bankAccountId).slice(0, 80) : SINGLE_BANK_ID;
      const cleanCategory = String(tx.category || 'General').trim().slice(0, 80);
      const cleanParty = String(tx.partyName || 'Committee Member').trim().slice(0, 160);
      const cleanDesc = String(tx.description || '').trim().slice(0, 500);

      const existingTxn = selectTxnById.get(id, txnNumber) as any;
      if (existingTxn) {
        const changed =
          Math.abs(Number(existingTxn.amount) - amount) > 0.001 ||
          String(existingTxn.date) !== tDate ||
          String(existingTxn.fund_id) !== fid ||
          String(existingTxn.payment_method) !== method ||
          String(existingTxn.category) !== cleanCategory ||
          String(existingTxn.party_name) !== cleanParty ||
          String(existingTxn.description || '') !== cleanDesc ||
          String(existingTxn.status) !== status;
        if (changed) {
          updateTxnFromCloud.run(
            tDate,
            mKey,
            fid,
            targetFid,
            bankAccountId,
            method,
            amount,
            cleanCategory,
            cleanParty,
            cleanDesc,
            status,
            existingTxn.id
          );
          db.prepare(`DELETE FROM double_entry_lines WHERE transaction_id = ?`).run(existingTxn.id);
          if (status === 'approved') {
            try {
              postDoubleEntryForTransaction({
                transactionId: existingTxn.id,
                txnNumber: existingTxn.txn_number || txnNumber,
                date: tDate,
                type: type as 'income' | 'expense' | 'transfer' | 'reversal',
                fundId: fid,
                targetFundId: targetFid,
                paymentMethod: method as 'Cash' | 'UPI' | 'Bank',
                amount,
                memo: cleanDesc || `${cleanCategory} - ${cleanParty}`,
              });
            } catch {
              // Best-effort double-entry rebuild
            }
          }
          restored.transactions += 1;
        }
        continue;
      }

      const info = insertTxn.run(
        id,
        txnNumber,
        tDate,
        nowISO,
        mKey,
        type,
        cleanCategory,
        fid,
        targetFid,
        bankAccountId,
        method,
        amount,
        cleanParty,
        cleanDesc,
        status,
        String(tx.createdBy || req.user!.id).trim().slice(0, 128),
        String(tx.createdByName || 'Firebase Sync').trim().slice(0, 120),
        tx.approvedBy ? String(tx.approvedBy).trim().slice(0, 128) : null,
        tx.approvedByName ? String(tx.approvedByName).trim().slice(0, 120) : null,
        isDemo ? 1 : 0
      );
      if (info.changes > 0) {
        restored.transactions += 1;
        if (status === 'approved') {
          try {
            postDoubleEntryForTransaction({
              transactionId: id,
              txnNumber,
              date: tDate,
              type: type as 'income' | 'expense' | 'transfer' | 'reversal',
              fundId: fid,
              targetFundId: targetFid,
              paymentMethod: method as 'Cash' | 'UPI' | 'Bank',
              amount,
              memo: `${cleanCategory} - ${cleanParty}`,
            });
          } catch {
            // Double-entry line creation is best-effort for legacy/edge transactions
          }
        }
      }
    }

    // 9. Member Contributions -> restore verified member_payments where missing
    // Combine explicit contributions collection + fallback paid entries from members[*].monthHistory
    const mergedContributions: Array<{ memberId: string; monthKey: string; paidAmount: number; paidDate?: string; txnNumber?: string | null }> = [];
    const seenContribKeys = new Set<string>();
    for (const c of contributionsIn) {
      const mId = String(c?.memberId || '').trim().slice(0, 80);
      const mKey = String(c?.monthKey || '').trim();
      const paidAmt = Number(c?.paidAmount || 0);
      if (!mId || !/^\d{4}-\d{2}$/.test(mKey) || !Number.isFinite(paidAmt) || paidAmt <= 0) continue;
      const key = `${mId}::${mKey}`;
      seenContribKeys.add(key);
      mergedContributions.push({
        memberId: mId,
        monthKey: mKey,
        paidAmount: paidAmt,
        paidDate: typeof c?.paidDate === 'string' ? c.paidDate : undefined,
        txnNumber: c?.txnNumber ? String(c.txnNumber) : null,
      });
    }
    for (const m of membersIn) {
      const mId = String(m?.id || '').trim().slice(0, 80);
      if (!mId || !Array.isArray(m?.monthHistory)) continue;
      for (const mh of m.monthHistory) {
        const mKey = String(mh?.monthKey || '').trim();
        const paidAmt = Number(mh?.paidAmount || 0);
        if (!/^\d{4}-\d{2}$/.test(mKey) || !Number.isFinite(paidAmt) || paidAmt <= 0) continue;
        const key = `${mId}::${mKey}`;
        if (seenContribKeys.has(key)) continue;
        seenContribKeys.add(key);
        mergedContributions.push({
          memberId: mId,
          monthKey: mKey,
          paidAmount: paidAmt,
          paidDate: typeof mh?.paidDate === 'string' ? mh.paidDate : undefined,
          txnNumber: mh?.txnNumber ? String(mh.txnNumber) : null,
        });
      }
    }

    const memberExists = db.prepare(`SELECT id FROM members WHERE id = ?`);
    const existingPayment = db.prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total FROM member_payments WHERE member_id = ? AND month_key = ? AND status = 'verified'`
    );
    const insertMemberPayment = db.prepare(
      `INSERT OR IGNORE INTO member_payments (id, member_id, month_key, amount, paid_date, payment_method, txn_number, status, is_demo)
       VALUES (?, ?, ?, ?, ?, 'Cash', ?, 'verified', 0)`
    );
    for (const c of mergedContributions) {
      const mId = c.memberId;
      const mKey = c.monthKey;
      const paidAmt = c.paidAmount;
      if (!memberExists.get(mId)) continue;
      const curPaid = Number((existingPayment.get(mId, mKey) as { total: number } | undefined)?.total || 0);
      const diff = Number((paidAmt - curPaid).toFixed(2));
      if (diff > 0.01) {
        const payId = `mp_fb_${mId}_${mKey}`.slice(0, 100);
        const info = insertMemberPayment.run(
          payId,
          mId,
          mKey,
          diff,
          typeof c.paidDate === 'string' && c.paidDate.length >= 10 ? c.paidDate.slice(0, 10) : `${mKey}-01`,
          c.txnNumber ? String(c.txnNumber).slice(0, 48) : null
        );
        if (info.changes > 0) restored.contributions += 1;
      }
    }

    if (meetingsIn.length > 0) {
      const activeCid = getActiveCommitteeId();
      const insertMeeting = db.prepare(
        `INSERT OR IGNORE INTO committee_meetings (
          id, committee_id, village, meeting_date, location, subject,
          decisions, resolutions_passed, rules_passed, next_meeting_date,
          details, photo_url, is_important, posted_by_id, posted_by_name,
          posted_by_role, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const mtg of meetingsIn) {
        const id = String(mtg?.id || '').trim().slice(0, 80);
        if (!id) continue;
        // Strict cross-village safety: only hydrate meetings belonging to this active committee (or its immutable storageCommitteeId before rename)
        const storageCid = String(req.committee?.storageCommitteeId || activeCid).trim().toUpperCase();
        const mtgCid = String(mtg.committeeId || activeCid).trim().toUpperCase();
        if (mtgCid !== activeCid && mtgCid !== storageCid) continue;
        const mDate = typeof mtg.meetingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(mtg.meetingDate)
          ? mtg.meetingDate
          : todayISO;
        const nDate = typeof mtg.nextMeetingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(mtg.nextMeetingDate)
          ? mtg.nextMeetingDate
          : '';
        const info = insertMeeting.run(
          id,
          activeCid,
          String(mtg.village || '').trim().slice(0, 160),
          mDate,
          String(mtg.location || 'Committee Hall').trim().slice(0, 200),
          String(mtg.subject || 'Committee Meeting').trim().slice(0, 240),
          String(mtg.decisions || '').trim().slice(0, 4000),
          String(mtg.resolutionsPassed || '').trim().slice(0, 4000),
          String(mtg.rulesPassed || '').trim().slice(0, 4000),
          nDate,
          String(mtg.details || '').trim().slice(0, 12000),
          typeof mtg.photoUrl === 'string' && !mtg.photoUrl.startsWith('data:') ? mtg.photoUrl.slice(0, 500) : '',
          mtg.isImportant === false ? 0 : 1,
          String(mtg.postedById || req.user!.id).trim().slice(0, 128),
          String(mtg.postedByName || 'Committee Admin').trim().slice(0, 120),
          String(mtg.postedByRole || 'admin_main').trim().slice(0, 40),
          typeof mtg.createdAt === 'string' && mtg.createdAt ? mtg.createdAt : nowISO,
          typeof mtg.updatedAt === 'string' && mtg.updatedAt ? mtg.updatedAt : nowISO
        );
        if (info.changes > 0) restored.meetings += 1;
      }
    }

    if (marriageFundIn.length > 0) {
      const activeCid = getActiveCommitteeId();
      const storageCid = String(req.committee?.storageCommitteeId || activeCid).trim().toUpperCase();
      const insertMarriage = db.prepare(
        `INSERT OR IGNORE INTO marriage_fund_entries (
           id, receipt_no, entry_type, date, month_key, amount, payment_method,
           member_id, party_name, guardian_name, party_mobile, marriage_date,
           reference_no, notes, status, created_by, created_by_name,
           approved_by, approved_by_name, approved_at, rejection_reason, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const mf of marriageFundIn) {
        const id = String(mf?.id || '').trim().slice(0, 80);
        const receiptNo = String(mf?.receiptNo || '').trim().slice(0, 64);
        const amount = Number(mf?.amount || 0);
        if (!id || !receiptNo || !Number.isFinite(amount) || amount <= 0) continue;
        // Cross-committee isolation check (allow active custom ID or immutable storageCommitteeId)
        const mfCid = mf.committeeId ? String(mf.committeeId).trim().toUpperCase() : '';
        if (mfCid && mfCid !== activeCid && mfCid !== storageCid) continue;
        const entryType = mf.entryType === 'payout' ? 'payout' : 'collection';
        const mDate = typeof mf.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(mf.date) ? mf.date : todayISO;
        const monthKey = typeof mf.monthKey === 'string' && /^\d{4}-\d{2}$/.test(mf.monthKey) ? mf.monthKey : mDate.slice(0, 7);
        const method = ['Cash', 'UPI', 'Bank'].includes(mf.paymentMethod) ? mf.paymentMethod : 'Cash';
        const status = ['approved', 'pending_approval', 'rejected'].includes(mf.status) ? mf.status : 'approved';
        const info = insertMarriage.run(
          id,
          receiptNo,
          entryType,
          mDate,
          monthKey,
          amount,
          method,
          mf.memberId ? String(mf.memberId).slice(0, 80) : null,
          String(mf.partyName || 'Committee Member').trim().slice(0, 160),
          String(mf.guardianName || '').trim().slice(0, 160),
          String(mf.partyMobile || '').trim().slice(0, 20),
          String(mf.marriageDate || '').trim().slice(0, 16),
          String(mf.referenceNo || '').trim().slice(0, 80),
          String(mf.notes || '').trim().slice(0, 500),
          status,
          String(mf.createdBy || req.user!.id).trim().slice(0, 128),
          String(mf.createdByName || 'Firebase Sync').trim().slice(0, 120),
          mf.approvedBy ? String(mf.approvedBy).trim().slice(0, 128) : null,
          mf.approvedByName ? String(mf.approvedByName).trim().slice(0, 120) : null,
          typeof mf.approvedAt === 'string' && mf.approvedAt ? mf.approvedAt : null,
          String(mf.rejectionReason || '').trim().slice(0, 300),
          typeof mf.createdAt === 'string' && mf.createdAt ? mf.createdAt : nowISO
        );
        if (info.changes > 0) {
          restored.marriageFund += 1;
          hasNonDemoData = true;
        }
      }
    }

    if (approvalRequestsIn.length > 0) {
      const activeCid = getActiveCommitteeId();
      const storageCid = String(req.committee?.storageCommitteeId || activeCid).trim().toUpperCase();
      const upsertApr = db.prepare(
        `INSERT INTO owner_approval_requests (
           id, committee_id, request_type, target_member_id, target_member_code, target_member_name,
           requested_by_user_id, requested_by_name, requested_by_role, reason,
           before_snapshot, proposed_changes, status,
           reviewed_by_user_id, reviewed_by_name, reviewed_at, review_note, applied_result,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           reviewed_by_user_id = excluded.reviewed_by_user_id,
           reviewed_by_name = excluded.reviewed_by_name,
           reviewed_at = excluded.reviewed_at,
           review_note = excluded.review_note,
           applied_result = excluded.applied_result,
           updated_at = excluded.updated_at`
      );
      for (const ar of approvalRequestsIn) {
        const id = String(ar?.id || '').trim().slice(0, 80);
        if (!id) continue;
        const arCid = String(ar.committeeId || activeCid).trim().toUpperCase();
        if (arCid !== activeCid && arCid !== storageCid) continue;
        const reqType = ['member_amount_change', 'member_edit', 'member_delete'].includes(String(ar.requestType))
          ? String(ar.requestType)
          : 'member_edit';
        const status = ['pending', 'approved', 'rejected'].includes(String(ar.status)) ? String(ar.status) : 'pending';
        const info = upsertApr.run(
          id,
          activeCid,
          reqType,
          String(ar.targetMemberId || '').slice(0, 80),
          String(ar.targetMemberCode || '').slice(0, 32),
          String(ar.targetMemberName || '').slice(0, 120),
          String(ar.requestedByUserId || '').slice(0, 128),
          String(ar.requestedByName || 'Committee Admin').slice(0, 120),
          String(ar.requestedByRole || 'committee_admin').slice(0, 40),
          String(ar.reason || '').slice(0, 500),
          typeof ar.beforeSnapshotJson === 'string'
            ? ar.beforeSnapshotJson
            : typeof ar.beforeSnapshot === 'string'
            ? ar.beforeSnapshot
            : JSON.stringify(ar.beforeSnapshot || {}),
          typeof ar.proposedChangesJson === 'string'
            ? ar.proposedChangesJson
            : typeof ar.proposedChanges === 'string'
            ? ar.proposedChanges
            : JSON.stringify(ar.proposedChanges || {}),
          status,
          ar.reviewedByUserId ? String(ar.reviewedByUserId).slice(0, 128) : null,
          ar.reviewedByName ? String(ar.reviewedByName).slice(0, 120) : null,
          typeof ar.reviewedAt === 'string' && ar.reviewedAt ? ar.reviewedAt : null,
          String(ar.reviewNote || '').slice(0, 500),
          String(ar.appliedResult || '').slice(0, 500),
          typeof ar.createdAt === 'string' && ar.createdAt ? ar.createdAt : nowISO,
          typeof ar.updatedAt === 'string' && ar.updatedAt ? ar.updatedAt : nowISO
        );
        if (info.changes > 0) restored.approvalRequests += 1;
      }
    }

    if (adminsIn.length > 0) {
      const activeCid = req.user!.committeeId;
      const findExistingAdmin = db.prepare(
        `SELECT id, username, role, member_id, phone, firebase_email, is_active, account_status
         FROM users
         WHERE id = ?
            OR (? != '' AND member_id = ?)
            OR LOWER(username) = LOWER(?)
            OR (? != '' AND firebase_email != '' AND LOWER(firebase_email) = LOWER(?))
         LIMIT 1`
      );
      const upgradeExistingUserToAdmin = db.prepare(
        `UPDATE users
         SET role = ?, full_name = ?, phone = CASE WHEN ? != '' THEN ? ELSE phone END,
             firebase_email = CASE WHEN ? != '' THEN ? ELSE firebase_email END,
             member_id = COALESCE(member_id, ?),
             is_active = ?, account_status = ?, permissions_json = ?
         WHERE id = ? AND role != 'owner'`
      );
      const insertAdmin = db.prepare(
        `INSERT OR IGNORE INTO users (
           id, username, full_name, password_hash, role, member_id, phone, firebase_email,
           is_active, account_status, credentials_claimed, permissions_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      );
      for (const adm of adminsIn) {
        const admId = String(adm?.id || adm?.uid || '').trim().slice(0, 80);
        const cleanMemberId = String(adm?.memberId || '').trim().slice(0, 80);
        const cleanEmail = String(adm?.email || adm?.firebaseEmail || '').trim().toLowerCase().slice(0, 254);
        const cleanUsername = String(adm?.username || cleanEmail || admId).trim().slice(0, 64);
        if (!cleanUsername || cleanUsername.length < 3) continue;
        const roleStr = String(adm?.role || 'committee_admin');
        // Never allow hydration to create or overwrite an Owner row
        if (roleStr === 'owner') continue;
        const safeRole =
          roleStr === 'admin_main' || roleStr === 'admin_secondary' || roleStr === 'committee_admin'
            ? roleStr
            : 'committee_admin';
        const isSuspended = adm?.status === 'suspended' || adm?.accountStatus === 'suspended' || adm?.isActive === false;
        const cleanName = String(adm?.fullName || 'Committee Admin').trim().slice(0, 120);
        const cleanPhone = String(adm?.phone || adm?.phoneMasked || '').trim().slice(0, 24);
        const nextIsActive = isSuspended ? 0 : 1;
        const nextStatus = isSuspended ? 'suspended' : 'active';

        const existingUser = findExistingAdmin.get(
          admId || '__none__',
          cleanMemberId,
          cleanMemberId,
          cleanUsername,
          cleanEmail,
          cleanEmail
        ) as any;

        if (existingUser) {
          if (existingUser.role === 'owner') continue;
          const needsRoleOrStatusSync =
            existingUser.role !== safeRole ||
            Number(existingUser.is_active) !== nextIsActive ||
            String(existingUser.account_status || '') !== nextStatus ||
            (cleanMemberId && !existingUser.member_id);
          if (needsRoleOrStatusSync) {
            upgradeExistingUserToAdmin.run(
              safeRole,
              cleanName,
              cleanPhone,
              cleanPhone,
              cleanEmail,
              cleanEmail,
              cleanMemberId || null,
              nextIsActive,
              nextStatus,
              JSON.stringify(DEFAULT_ADMIN_PERMISSIONS),
              existingUser.id
            );
            restored.admins += 1;
          }
          syncUserLoginDirectory(
            activeCid,
            existingUser.id,
            existingUser.username,
            cleanEmail || existingUser.firebase_email || '',
            safeRole,
            cleanPhone || existingUser.phone || ''
          );
          continue;
        }

        const placeholderHash = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10);
        const finalAdmId = admId || `usr_adm_${crypto.randomUUID().slice(0, 12)}`;
        const info = insertAdmin.run(
          finalAdmId,
          cleanUsername,
          cleanName,
          placeholderHash,
          safeRole,
          cleanMemberId || null,
          cleanPhone,
          cleanEmail,
          nextIsActive,
          nextStatus,
          JSON.stringify(DEFAULT_ADMIN_PERMISSIONS),
          nowISO
        );
        if (info.changes > 0) {
          restored.admins += 1;
          syncUserLoginDirectory(activeCid, finalAdmId, cleanUsername, cleanEmail, safeRole, cleanPhone);
        }
      }
    }

    if (
      (hasNonDemoData || incomingHasRealData || clearedDemoBeforeHydrate) &&
      (restored.members > 0 ||
        restored.transactions > 0 ||
        restored.marriageFund > 0 ||
        restored.meetings > 0 ||
        restored.funds > 0 ||
        restored.staff > 0 ||
        restored.positions > 0 ||
        restored.bankAccounts > 0 ||
        restored.admins > 0 ||
        clearedDemoBeforeHydrate)
    ) {
      db.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('isDemoDataActive', 'false')`).run();
    }

    syncContributionsDuesForAllMembers();
  });

  try {
    runHydrate();
    broadcastUpdate('hydrate');
    res.json({ ok: true, restored });
  } catch (err: any) {
    console.error('[Hydrate] Failed to hydrate committee snapshot into local SQLite:', err?.message || err);
    res.status(500).json({
      error: 'Failed to hydrate Firebase snapshot into local workspace. Existing cloud data remains completely safe.',
      retryable: true,
    });
  }
});

// ---------- PHASES 2–4: MEMBER SIGNUP APPROVAL, MARRIAGE FUND & COMMITTEE CALLING ----------
registerPhase2to4Routes(app, { requireAuth, broadcastUpdate, hasPermission });
registerPhase2ProfileRoutes(app, { requireAuth, requireOwner, broadcastUpdate });
registerMeetingsRoutes(app, { requireAuth, broadcastUpdate });

// Global Express Error Handler — guarantees clean JSON errors with zero stack-trace leaks on API routes
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const errStatus = Number((err as { status?: unknown; statusCode?: unknown })?.status ?? (err as { statusCode?: unknown })?.statusCode);
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && 'body' in err && errStatus === 400)) {
    res.status(400).json({ error: 'Invalid JSON request payload.' });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request payload is too large.' });
    return;
  }
  const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600 ? err.status : 500;
  console.error(`[API Error] ${req.method} ${req.path}:`, err?.message || err);
  res.status(status).json({
    error: status >= 500 ? 'Internal server error. Please retry shortly.' : String(err?.message || 'Request error'),
  });
});

// ---------- VITE / STATIC SERVING ----------
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');
  const httpServer = http.createServer(app);
  attachCallingSignalingServer(httpServer);

  if (!isProd) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !hmrDisabled,
        ws: { server: httpServer },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT || 3000);
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`S.G.N Committee Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
