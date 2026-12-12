import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  COMMITTEE_ADDRESS,
  COMMITTEE_NAME,
  COMMITTEES_DIR,
  DATA_DIR,
  DB_PATH,
  LEGACY_COMMITTEE_ID,
  PRIMARY_OWNER_EMAIL,
  committeeDbStorage,
  configureSqliteConnection,
  defaultDb,
  ensurePhase2to4Tables,
  initializeFreshCommitteeDb,
} from './db.ts';

export const REGISTRY_DB_PATH = path.resolve(DATA_DIR, 'committee_registry.db');
const registryDb = new Database(REGISTRY_DB_PATH);
configureSqliteConnection(registryDb);

export const CUSTOM_COMMITTEE_ID_REGEX = /^[A-Z0-9]{3,24}$/;
export const COMMITTEE_ID_REGEX = /^(?:[A-Z0-9]{3,24}|CMT-[A-Z0-9-]{4,40})$/;
export const OWNER_UNIQUE_ID_REGEX = /^[A-Za-z0-9._@-]{4,40}$/;

export const COMMITTEE_ID_TAKEN_MESSAGE =
  'यह Committee ID पहले से किसी अन्य कमिटी के पास है। कृपया दूसरी ID चुनें।';

export interface CommitteeRegistryRecord {
  committeeId: string;
  storageCommitteeId: string;
  committeeName: string;
  village: string;
  address: string;
  logoUrl: string;
  logoStoragePath: string;
  ownerUserId: string;
  ownerUid: string | null;
  ownerUniqueId: string;
  ownerName: string;
  ownerMobile: string;
  ownerEmail: string;
  dbFile: string;
  isLegacy: boolean;
  status: 'active';
  createdAt: string;
  updatedAt: string;
}

export interface CommitteeIdReservationRecord {
  committeeId: string;
  storageCommitteeId: string;
  ownerUid: string | null;
  status: 'active' | 'retired';
  reservedAt: string;
  retiredAt: string | null;
}

export interface GlobalSessionRecord {
  token: string;
  committeeId: string;
  userId: string;
  role: string;
  expiresAt: string;
  createdAt: string;
}

// LRU pool of open per-committee SQLite connections so millions of committees never exhaust file descriptors
const MAX_OPEN_TENANT_DBS = 48;
const tenantDbPool = new Map<string, { db: Database.Database; dbPath: string }>();

function serializeCommitteeRow(row: any): CommitteeRegistryRecord {
  const activeId = String(row.committee_id);
  const storageId = String(row.storage_committee_id || activeId);
  return {
    committeeId: activeId,
    storageCommitteeId: storageId,
    committeeName: String(row.committee_name),
    village: String(row.village || ''),
    address: String(row.address || ''),
    logoUrl: String(row.logo_url || ''),
    logoStoragePath: String(row.logo_storage_path || ''),
    ownerUserId: String(row.owner_user_id),
    ownerUid: row.owner_uid ? String(row.owner_uid) : null,
    ownerUniqueId: String(row.owner_unique_id),
    ownerName: String(row.owner_name),
    ownerMobile: String(row.owner_mobile || ''),
    ownerEmail: String(row.owner_email || ''),
    dbFile: String(row.db_file),
    isLegacy: Boolean(row.is_legacy),
    status: 'active',
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function initCommitteeRegistry(): void {
  registryDb.exec(`
    CREATE TABLE IF NOT EXISTS committees (
      committee_id TEXT PRIMARY KEY,
      storage_committee_id TEXT,
      committee_name TEXT NOT NULL,
      village TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      logo_url TEXT NOT NULL DEFAULT '',
      owner_user_id TEXT NOT NULL,
      owner_uid TEXT DEFAULT NULL,
      owner_unique_id TEXT UNIQUE NOT NULL,
      owner_name TEXT NOT NULL,
      owner_mobile TEXT NOT NULL DEFAULT '',
      owner_email TEXT NOT NULL DEFAULT '',
      db_file TEXT NOT NULL,
      is_legacy INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_committees_owner_unique_id_nocase
      ON committees (LOWER(owner_unique_id));

    CREATE TABLE IF NOT EXISTS committee_id_reservations (
      committee_id TEXT PRIMARY KEY COLLATE NOCASE,
      storage_committee_id TEXT NOT NULL,
      owner_uid TEXT DEFAULT NULL,
      status TEXT NOT NULL CHECK(status IN ('active', 'retired')),
      reserved_at TEXT NOT NULL,
      retired_at TEXT DEFAULT NULL
    );

    CREATE TABLE IF NOT EXISTS global_sessions (
      token TEXT PRIMARY KEY,
      committee_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY(committee_id) REFERENCES committees(committee_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_global_sessions_committee_user
      ON global_sessions (committee_id, user_id);

    CREATE TABLE IF NOT EXISTS committee_login_directory (
      id TEXT PRIMARY KEY,
      login_key TEXT NOT NULL,
      committee_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(login_key, committee_id),
      FOREIGN KEY(committee_id) REFERENCES committees(committee_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_login_directory_key
      ON committee_login_directory (login_key);
  `);

  // Safe additive migration for pre-existing registries without storage_committee_id column
  const committeeCols = registryDb.prepare(`PRAGMA table_info(committees)`).all() as Array<{ name: string }>;
  if (!committeeCols.some((c) => c.name === 'storage_committee_id')) {
    registryDb.exec(`ALTER TABLE committees ADD COLUMN storage_committee_id TEXT`);
  }
  if (!committeeCols.some((c) => c.name === 'logo_storage_path')) {
    registryDb.exec(`ALTER TABLE committees ADD COLUMN logo_storage_path TEXT NOT NULL DEFAULT ''`);
  }
  registryDb.exec(
    `UPDATE committees
     SET storage_committee_id = committee_id
     WHERE storage_committee_id IS NULL OR TRIM(storage_committee_id) = ''`
  );

  // Register the existing SGN Committee (data/sgn_committee.db) safely without modifying any legacy data
  const legacyOwner = defaultDb.prepare(`SELECT * FROM users WHERE role = 'owner' LIMIT 1`).get() as any;
  const legacySettingsRows = defaultDb.prepare(`SELECT key, value FROM app_settings`).all() as Array<{ key: string; value: string }>;
  const legacySettings: Record<string, string> = {};
  for (const r of legacySettingsRows) legacySettings[r.key] = r.value;

  // Match by is_legacy OR storage_committee_id OR committee_id so renaming the legacy ID never creates a duplicate row
  const existingLegacy = registryDb
    .prepare(
      `SELECT * FROM committees
       WHERE is_legacy = 1 OR UPPER(storage_committee_id) = UPPER(?) OR UPPER(committee_id) = UPPER(?)
       LIMIT 1`
    )
    .get(LEGACY_COMMITTEE_ID, LEGACY_COMMITTEE_ID) as any;

  const now = new Date().toISOString();
  const legacyName = legacySettings.committeeName || COMMITTEE_NAME;
  const legacyAddress = legacySettings.committeeAddress || COMMITTEE_ADDRESS;
  const legacyVillage = legacySettings.committeeVillage || 'Ragdih, Chalkusha, Hazaribagh';
  const legacyLogo = legacySettings.appLogoUrl || '/assets/amanat-logo.png';
  const legacyOwnerId = legacyOwner?.id || 'usr_owner_primary';
  const legacyOwnerUniqueId = legacyOwner?.username || PRIMARY_OWNER_EMAIL;
  const legacyOwnerName = legacyOwner?.full_name || 'App Owner / Super Admin';
  const legacyOwnerMobile = legacyOwner?.phone || '';
  const legacyOwnerEmail = legacyOwner?.firebase_email || PRIMARY_OWNER_EMAIL;

  let activeLegacyCommitteeId = LEGACY_COMMITTEE_ID;

  if (!existingLegacy) {
    registryDb
      .prepare(
        `INSERT INTO committees (
           committee_id, storage_committee_id, committee_name, village, address, logo_url,
           owner_user_id, owner_uid, owner_unique_id, owner_name, owner_mobile, owner_email,
           db_file, is_legacy, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 1, 'active', ?, ?)`
      )
      .run(
        LEGACY_COMMITTEE_ID,
        LEGACY_COMMITTEE_ID,
        legacyName,
        legacyVillage,
        legacyAddress,
        legacyLogo,
        legacyOwnerId,
        legacyOwnerUniqueId,
        legacyOwnerName,
        legacyOwnerMobile,
        legacyOwnerEmail,
        'sgn_committee.db',
        legacyOwner?.created_at || now,
        now
      );
  } else {
    activeLegacyCommitteeId = String(existingLegacy.committee_id);
    // Keep legacy committee owner metadata in sync if Owner claimed/updated credentials
    registryDb
      .prepare(
        `UPDATE committees
         SET committee_name = ?, address = ?, logo_url = ?, owner_user_id = ?, owner_unique_id = ?,
             owner_name = ?, owner_mobile = ?, owner_email = ?, updated_at = ?
         WHERE committee_id = ?`
      )
      .run(
        legacyName,
        legacyAddress,
        legacyLogo,
        legacyOwnerId,
        legacyOwnerUniqueId,
        legacyOwnerName,
        legacyOwnerMobile,
        legacyOwnerEmail,
        now,
        activeLegacyCommitteeId
      );
  }

  // Ensure every existing committee has a permanent active reservation so no old ID can ever be overwritten or stolen
  const allCommittees = registryDb
    .prepare(`SELECT committee_id, storage_committee_id, owner_uid, created_at FROM committees`)
    .all() as Array<{ committee_id: string; storage_committee_id: string; owner_uid: string | null; created_at: string }>;
  const insRes = registryDb.prepare(
    `INSERT OR IGNORE INTO committee_id_reservations
       (committee_id, storage_committee_id, owner_uid, status, reserved_at, retired_at)
     VALUES (?, ?, ?, 'active', ?, NULL)`
  );
  for (const c of allCommittees) {
    insRes.run(
      String(c.committee_id).toUpperCase(),
      String(c.storage_committee_id || c.committee_id).toUpperCase(),
      c.owner_uid || null,
      c.created_at || now
    );
  }

  // Index all existing users from the legacy DB under the active legacy committee ID so login lookup works seamlessly
  const legacyUsers = defaultDb.prepare(`SELECT id, username, firebase_email, role, phone FROM users`).all() as Array<any>;
  for (const u of legacyUsers) {
    syncUserLoginDirectory(activeLegacyCommitteeId, u.id, u.username, u.firebase_email || '', u.role, u.phone || '');
  }

  // Import any existing active legacy sessions into global_sessions so already-logged-in users stay signed in
  const legacySessions = defaultDb
    .prepare(
      `SELECT s.token, s.user_id, s.created_at, s.expires_at, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id`
    )
    .all() as Array<any>;
  const insGlobalSession = registryDb.prepare(
    `INSERT OR IGNORE INTO global_sessions (token, committee_id, user_id, role, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const s of legacySessions) {
    insGlobalSession.run(s.token, activeLegacyCommitteeId, s.user_id, s.role, s.expires_at, s.created_at);
  }
}

export function normalizeCommitteeId(raw: string): string {
  return String(raw || '').trim().toUpperCase();
}

export function isValidCommitteeId(committeeId: string): boolean {
  return COMMITTEE_ID_REGEX.test(normalizeCommitteeId(committeeId));
}

export function validateCustomCommitteeIdInput(raw: string): {
  valid: boolean;
  normalizedId: string;
  error?: string;
} {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedId: '',
      error: 'कृपया Committee ID दर्ज करें। (Please enter a Committee ID.)',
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

export function getCommitteeIdReservation(committeeId: string): CommitteeIdReservationRecord | null {
  const clean = normalizeCommitteeId(committeeId);
  if (!clean) return null;
  const row = registryDb
    .prepare(`SELECT * FROM committee_id_reservations WHERE UPPER(committee_id) = UPPER(?) LIMIT 1`)
    .get(clean) as any;
  if (!row) return null;
  return {
    committeeId: String(row.committee_id).toUpperCase(),
    storageCommitteeId: String(row.storage_committee_id).toUpperCase(),
    ownerUid: row.owner_uid ? String(row.owner_uid) : null,
    status: row.status === 'retired' ? 'retired' : 'active',
    reservedAt: String(row.reserved_at),
    retiredAt: row.retired_at ? String(row.retired_at) : null,
  };
}

export function checkCommitteeIdAvailability(raw: string): {
  available: boolean;
  valid: boolean;
  normalizedId: string;
  status: 'available' | 'taken' | 'retired' | 'invalid';
  error?: string;
} {
  const validation = validateCustomCommitteeIdInput(raw);
  if (!validation.valid) {
    return {
      available: false,
      valid: false,
      normalizedId: validation.normalizedId,
      status: 'invalid',
      error: validation.error,
    };
  }
  const normalizedId = validation.normalizedId;
  const existingCommittee = registryDb
    .prepare(`SELECT committee_id FROM committees WHERE UPPER(committee_id) = UPPER(?) LIMIT 1`)
    .get(normalizedId);
  if (existingCommittee) {
    return {
      available: false,
      valid: true,
      normalizedId,
      status: 'taken',
      error: COMMITTEE_ID_TAKEN_MESSAGE,
    };
  }
  const reservation = getCommitteeIdReservation(normalizedId);
  if (reservation) {
    return {
      available: false,
      valid: true,
      normalizedId,
      status: reservation.status === 'retired' ? 'retired' : 'taken',
      error: COMMITTEE_ID_TAKEN_MESSAGE,
    };
  }
  return {
    available: true,
    valid: true,
    normalizedId,
    status: 'available',
  };
}

export function getCommitteeById(committeeId: string): CommitteeRegistryRecord | null {
  const clean = normalizeCommitteeId(committeeId);
  if (!clean) return null;
  const row = registryDb
    .prepare(`SELECT * FROM committees WHERE UPPER(committee_id) = UPPER(?) LIMIT 1`)
    .get(clean) as any;
  return row ? serializeCommitteeRow(row) : null;
}

export function getCommitteeByStorageId(storageCommitteeId: string): CommitteeRegistryRecord | null {
  const clean = normalizeCommitteeId(storageCommitteeId);
  if (!clean) return null;
  const row = registryDb
    .prepare(`SELECT * FROM committees WHERE UPPER(storage_committee_id) = UPPER(?) LIMIT 1`)
    .get(clean) as any;
  return row ? serializeCommitteeRow(row) : null;
}

export function getCommitteeByOwnerUid(ownerUid: string): CommitteeRegistryRecord | null {
  if (!ownerUid) return null;
  const row = registryDb
    .prepare(`SELECT * FROM committees WHERE owner_uid = ? ORDER BY created_at DESC LIMIT 1`)
    .get(ownerUid.trim()) as any;
  return row ? serializeCommitteeRow(row) : null;
}

export function getCommitteeByOwnerEmail(email: string): CommitteeRegistryRecord | null {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return null;
  const row = registryDb
    .prepare(`SELECT * FROM committees WHERE LOWER(owner_email) = ? ORDER BY is_legacy DESC, created_at DESC LIMIT 1`)
    .get(clean) as any;
  return row ? serializeCommitteeRow(row) : null;
}

export function getCommitteeByOwnerUniqueId(ownerUniqueId: string): CommitteeRegistryRecord | null {
  const clean = String(ownerUniqueId || '').trim().toLowerCase();
  if (!clean) return null;
  const row = registryDb
    .prepare(
      `SELECT * FROM committees
       WHERE LOWER(owner_unique_id) = ?
          OR (owner_email != '' AND LOWER(owner_email) = ?)
       ORDER BY is_legacy DESC, created_at DESC
       LIMIT 1`
    )
    .get(clean, clean) as any;
  return row ? serializeCommitteeRow(row) : null;
}

/**
 * Resolves a Committee ID flexibly for Owner manual login:
 *  1. Exact match on active committee_id or immutable storage_committee_id (case-insensitive)
 *  2. Active/historical reservation mapping to storage_committee_id
 *  3. Short alias match (e.g., "SGN" -> "CMT-SGN-0001" or active ID starting with "SGN"),
 *     preferring a committee whose owner email / unique ID matches rawOwnerId.
 */
export function resolveCommitteeForOwnerLogin(
  requestedCommitteeId: string,
  rawOwnerId = ''
): CommitteeRegistryRecord | null {
  const cleanCid = normalizeCommitteeId(requestedCommitteeId);
  if (!cleanCid) return null;

  const exact = getCommitteeById(cleanCid) || getCommitteeByStorageId(cleanCid);
  if (exact) return exact;

  const reservation = getCommitteeIdReservation(cleanCid);
  if (reservation) {
    const byRes = getCommitteeByStorageId(reservation.storageCommitteeId) || getCommitteeById(reservation.storageCommitteeId);
    if (byRes) return byRes;
  }

  const ownerKey = String(rawOwnerId || '').trim().toLowerCase();
  const candidates = registryDb
    .prepare(
      `SELECT * FROM committees
       WHERE UPPER(storage_committee_id) LIKE '%-' || ? || '-%'
          OR UPPER(storage_committee_id) = 'CMT-' || ? || '-0001'
          OR UPPER(committee_id) LIKE ? || '%'
       ORDER BY is_legacy DESC, created_at DESC`
    )
    .all(cleanCid, cleanCid, cleanCid) as Array<any>;

  if (candidates.length === 0) return null;

  if (ownerKey) {
    const ownerMatched = candidates.find((row) => {
      const rowEmail = String(row.owner_email || '').trim().toLowerCase();
      const rowUnique = String(row.owner_unique_id || '').trim().toLowerCase();
      const isPrimaryLegacy = Number(row.is_legacy) === 1 && ownerKey === PRIMARY_OWNER_EMAIL.toLowerCase();
      return rowEmail === ownerKey || rowUnique === ownerKey || isPrimaryLegacy;
    });
    if (ownerMatched) return serializeCommitteeRow(ownerMatched);
  }

  // If the short alias matches a single committee unambiguously (e.g. "SGN" -> "CMT-SGN-0001"), resolve it
  if (candidates.length === 1) {
    return serializeCommitteeRow(candidates[0]);
  }

  const exactSegmentMatch = candidates.find((row) => {
    const storageUpper = String(row.storage_committee_id || '').toUpperCase();
    return storageUpper === `CMT-${cleanCid}-0001` || storageUpper.includes(`-${cleanCid}-`);
  });
  return exactSegmentMatch ? serializeCommitteeRow(exactSegmentMatch) : null;
}

export function listAllCommitteesForRecovery(): CommitteeRegistryRecord[] {
  const rows = registryDb
    .prepare(`SELECT * FROM committees ORDER BY is_legacy DESC, created_at DESC`)
    .all() as Array<any>;
  return rows.map((row) => serializeCommitteeRow(row));
}

export function isOwnerUniqueIdAvailable(ownerUniqueId: string): boolean {
  const clean = String(ownerUniqueId || '').trim().toLowerCase();
  if (!clean) return false;
  const existingCommittee = registryDb
    .prepare(`SELECT committee_id FROM committees WHERE LOWER(owner_unique_id) = ? LIMIT 1`)
    .get(clean);
  if (existingCommittee) return false;
  const existingDir = registryDb
    .prepare(`SELECT id FROM committee_login_directory WHERE login_key = ? LIMIT 1`)
    .get(clean);
  return !existingDir;
}

export function generateUniqueCommitteeId(villageName: string): string {
  const slug = String(villageName || 'CMT')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4)
    .padEnd(3, 'X');

  for (let attempt = 0; attempt < 25; attempt++) {
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const candidate = `CMT-${slug}-${suffix}`;
    const exists =
      registryDb.prepare(`SELECT committee_id FROM committees WHERE UPPER(committee_id) = UPPER(?)`).get(candidate) ||
      registryDb.prepare(`SELECT committee_id FROM committee_id_reservations WHERE UPPER(committee_id) = UPPER(?)`).get(candidate);
    if (!exists) return candidate;
  }
  return `CMT-${slug}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

export function generateSuggestedOwnerId(ownerName: string): string {
  const slug = String(ownerName || 'OWN')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4)
    .padEnd(3, 'A');

  for (let attempt = 0; attempt < 25; attempt++) {
    const num = crypto.randomInt(1000, 9999);
    const candidate = `OWN-${slug}-${num}`;
    if (isOwnerUniqueIdAvailable(candidate)) return candidate;
  }
  return `OWN-${slug}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function resolveCommitteeDbPath(committee: CommitteeRegistryRecord): string {
  if (committee.isLegacy || committee.storageCommitteeId === LEGACY_COMMITTEE_ID || committee.committeeId === LEGACY_COMMITTEE_ID) {
    return DB_PATH;
  }
  const safeFile = path.basename(committee.dbFile);
  if (!/^(?:[A-Z0-9]{3,24}|CMT-[A-Z0-9-]{4,42})\.db$/.test(safeFile)) {
    throw new Error('Invalid committee database filename.');
  }
  const resolved = path.resolve(COMMITTEES_DIR, safeFile);
  if (!resolved.startsWith(COMMITTEES_DIR + path.sep)) {
    throw new Error('Committee database path escapes isolated tenant directory.');
  }
  return resolved;
}

export function getCommitteeDatabaseHandle(committeeId: string): {
  db: Database.Database;
  dbPath: string;
  committee: CommitteeRegistryRecord;
} {
  const committee = getCommitteeById(committeeId);
  if (!committee) {
    throw Object.assign(new Error('Committee workspace not found.'), { status: 404 });
  }
  if (committee.isLegacy || committee.storageCommitteeId === LEGACY_COMMITTEE_ID || committee.committeeId === LEGACY_COMMITTEE_ID) {
    return { db: defaultDb, dbPath: DB_PATH, committee };
  }

  const cached = tenantDbPool.get(committee.committeeId);
  if (cached) {
    // Refresh LRU order
    tenantDbPool.delete(committee.committeeId);
    tenantDbPool.set(committee.committeeId, cached);
    return { db: cached.db, dbPath: cached.dbPath, committee };
  }

  const dbPath = resolveCommitteeDbPath(committee);
  const conn = new Database(dbPath);
  configureSqliteConnection(conn);
  ensurePhase2to4Tables(conn);

  if (tenantDbPool.size >= MAX_OPEN_TENANT_DBS) {
    const oldestKey = tenantDbPool.keys().next().value;
    if (oldestKey) {
      const oldest = tenantDbPool.get(oldestKey);
      tenantDbPool.delete(oldestKey);
      try {
        oldest?.db.close();
      } catch {
        // Ignore close errors during eviction
      }
    }
  }

  tenantDbPool.set(committee.committeeId, { db: conn, dbPath });
  return { db: conn, dbPath, committee };
}

export function runWithCommitteeDb<T>(committeeId: string, fn: () => T): T {
  const { db: handle, dbPath, committee } = getCommitteeDatabaseHandle(committeeId);
  return committeeDbStorage.run({ db: handle, committeeId: committee.committeeId, dbPath }, fn);
}

export function syncUserLoginDirectory(
  committeeId: string,
  userId: string,
  username: string,
  firebaseEmail: string,
  role: string,
  phone?: string
): void {
  const now = new Date().toISOString();
  registryDb
    .prepare(`DELETE FROM committee_login_directory WHERE committee_id = ? AND user_id = ?`)
    .run(committeeId, userId);

  const keys = new Set<string>();
  const cleanUser = String(username || '').trim().toLowerCase();
  const cleanEmail = String(firebaseEmail || '').trim().toLowerCase();
  const cleanPhone = String(phone || '').replace(/\D/g, '');
  if (cleanUser) keys.add(cleanUser);
  if (cleanEmail) keys.add(cleanEmail);
  if (cleanPhone.length >= 10 && cleanPhone.length <= 15) keys.add(cleanPhone);

  const ins = registryDb.prepare(
    `INSERT OR REPLACE INTO committee_login_directory (id, login_key, committee_id, user_id, role, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const key of keys) {
    ins.run(crypto.randomUUID(), key, committeeId, userId, role, now);
  }
}

export function removeUserFromLoginDirectory(committeeId: string, userId: string): void {
  registryDb
    .prepare(`DELETE FROM committee_login_directory WHERE committee_id = ? AND user_id = ?`)
    .run(committeeId, userId);
}

export function findLoginCommitteeIds(loginKey: string, explicitCommitteeId?: string): string[] {
  const cleanExplicit = normalizeCommitteeId(explicitCommitteeId || '');
  if (cleanExplicit) {
    const c = getCommitteeById(cleanExplicit);
    return c ? [c.committeeId] : [];
  }

  const cleanKey = String(loginKey || '').trim().toLowerCase();
  if (!cleanKey) return [];

  const rows = registryDb
    .prepare(
      `SELECT DISTINCT committee_id FROM committee_login_directory
       WHERE login_key = ?
       ORDER BY CASE WHEN committee_id = ? THEN 0 ELSE 1 END`
    )
    .all(cleanKey, LEGACY_COMMITTEE_ID) as Array<{ committee_id: string }>;

  const ids = rows.map((r) => r.committee_id);

  // Also check owners directly in committees table as safety fallback
  const ownerRows = registryDb
    .prepare(
      `SELECT committee_id FROM committees
       WHERE LOWER(owner_unique_id) = ? OR (owner_email != '' AND LOWER(owner_email) = ?)`
    )
    .all(cleanKey, cleanKey) as Array<{ committee_id: string }>;

  for (const r of ownerRows) {
    if (!ids.includes(r.committee_id)) ids.push(r.committee_id);
  }
  return ids;
}

export function registerNewCommitteeOwner(params: {
  customCommitteeId?: string;
  requestedCommitteeId?: string;
  storageCommitteeId?: string;
  committeeName: string;
  village: string;
  address: string;
  logoUrl: string;
  logoStoragePath?: string;
  ownerName: string;
  ownerMobile: string;
  ownerUniqueId: string;
  ownerEmail: string;
  ownerUid: string | null;
  passwordHash: string;
}): { committee: CommitteeRegistryRecord; ownerUserId: string } {
  const rawCustom = String(params.customCommitteeId || '');
  const rawRequested = String(params.requestedCommitteeId || '');
  const hasCustom = rawCustom.trim().length > 0;

  let explicitTargetId = '';
  if (hasCustom) {
    const validation = validateCustomCommitteeIdInput(rawCustom);
    if (!validation.valid) {
      throw Object.assign(new Error(validation.error || 'Invalid custom Committee ID.'), {
        status: 400,
        code: 'INVALID_COMMITTEE_ID',
      });
    }
    explicitTargetId = validation.normalizedId;
  } else if (rawRequested.trim().length > 0) {
    const normalizedReq = normalizeCommitteeId(rawRequested);
    if (normalizedReq !== LEGACY_COMMITTEE_ID && COMMITTEE_ID_REGEX.test(normalizedReq)) {
      explicitTargetId = normalizedReq;
    }
  }

  const rawStorage = normalizeCommitteeId(params.storageCommitteeId || '');
  const ownerUserId = `usr_owner_${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();

  // 1. Atomically reserve Committee ID & insert metadata using SQLite BEGIN IMMEDIATE write lock
  //    so two concurrent requests for the exact same Committee ID can NEVER both succeed.
  const reserveAndInsertTx = registryDb.transaction(() => {
    let chosenCommitteeId = explicitTargetId;
    if (chosenCommitteeId) {
      const takenCommittee = registryDb
        .prepare(`SELECT committee_id FROM committees WHERE UPPER(committee_id) = UPPER(?) LIMIT 1`)
        .get(chosenCommitteeId);
      const takenReservation = registryDb
        .prepare(`SELECT committee_id FROM committee_id_reservations WHERE UPPER(committee_id) = UPPER(?) LIMIT 1`)
        .get(chosenCommitteeId);

      if (takenCommittee || takenReservation) {
        if (hasCustom) {
          throw Object.assign(new Error(COMMITTEE_ID_TAKEN_MESSAGE), {
            status: 409,
            code: 'COMMITTEE_ID_TAKEN',
          });
        }
        // Fallback auto-generate only for non-custom bootstrap requests
        chosenCommitteeId = generateUniqueCommitteeId(params.village);
      }
    } else {
      chosenCommitteeId = generateUniqueCommitteeId(params.village);
    }

    const effectiveStorageId =
      rawStorage && rawStorage !== LEGACY_COMMITTEE_ID && COMMITTEE_ID_REGEX.test(rawStorage)
        ? rawStorage
        : chosenCommitteeId;
    const dbFile = `${effectiveStorageId}.db`;
    const dbPath = path.resolve(COMMITTEES_DIR, dbFile);
    if (!dbPath.startsWith(COMMITTEES_DIR + path.sep)) {
      throw new Error('Unsafe committee database path.');
    }

    // Reserve ID first (PRIMARY KEY COLLATE NOCASE guarantees atomic uniqueness)
    registryDb
      .prepare(
        `INSERT INTO committee_id_reservations (
           committee_id, storage_committee_id, owner_uid, status, reserved_at, retired_at
         ) VALUES (?, ?, ?, 'active', ?, NULL)`
      )
      .run(chosenCommitteeId, effectiveStorageId, params.ownerUid, now);

    // If bootstrapping a previously renamed committee, also retire its original storage ID if different
    if (effectiveStorageId !== chosenCommitteeId) {
      registryDb
        .prepare(
          `INSERT OR IGNORE INTO committee_id_reservations (
             committee_id, storage_committee_id, owner_uid, status, reserved_at, retired_at
           ) VALUES (?, ?, ?, 'retired', ?, ?)`
        )
        .run(effectiveStorageId, effectiveStorageId, params.ownerUid, now, now);
    }

    registryDb
      .prepare(
        `INSERT INTO committees (
           committee_id, storage_committee_id, committee_name, village, address, logo_url, logo_storage_path,
           owner_user_id, owner_uid, owner_unique_id, owner_name, owner_mobile, owner_email,
           db_file, is_legacy, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, ?)`
      )
      .run(
        chosenCommitteeId,
        effectiveStorageId,
        params.committeeName,
        params.village,
        params.address,
        params.logoUrl,
        String(params.logoStoragePath || '').trim().slice(0, 300),
        ownerUserId,
        params.ownerUid,
        params.ownerUniqueId,
        params.ownerName,
        params.ownerMobile,
        params.ownerEmail,
        dbFile,
        now,
        now
      );

    return { committeeId: chosenCommitteeId, dbPath };
  });

  let committeeId = '';
  let dbPath = '';
  try {
    const reserved = reserveAndInsertTx.immediate();
    committeeId = reserved.committeeId;
    dbPath = reserved.dbPath;
  } catch (err: any) {
    if (err?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      if (String(err?.message || '').includes('committee_id')) {
        throw Object.assign(new Error(COMMITTEE_ID_TAKEN_MESSAGE), {
          status: 409,
          code: 'COMMITTEE_ID_TAKEN',
        });
      }
    }
    throw err;
  }

  // 2. Provision the isolated SQLite database for this committee
  try {
    runWithCommitteeDb(committeeId, () => {
      initializeFreshCommitteeDb({
        committeeId,
        committeeName: params.committeeName,
        village: params.village,
        address: params.address,
        logoUrl: params.logoUrl,
        logoStoragePath: params.logoStoragePath || '',
        ownerId: ownerUserId,
        ownerUniqueId: params.ownerUniqueId,
        ownerName: params.ownerName,
        ownerMobile: params.ownerMobile,
        ownerEmail: params.ownerEmail,
        passwordHash: params.passwordHash,
      });
    });

    // 3. Index Owner login keys in global login directory
    syncUserLoginDirectory(committeeId, ownerUserId, params.ownerUniqueId, params.ownerEmail, 'owner', params.ownerMobile);
  } catch (err) {
    // Roll back registry record, reservation & partial DB file on failure
    registryDb.prepare(`DELETE FROM committees WHERE committee_id = ?`).run(committeeId);
    registryDb.prepare(`DELETE FROM committee_id_reservations WHERE UPPER(committee_id) = UPPER(?)`).run(committeeId);
    const cached = tenantDbPool.get(committeeId);
    if (cached) {
      tenantDbPool.delete(committeeId);
      try {
        cached.db.close();
      } catch {
        // ignore
      }
    }
    try {
      if (dbPath && fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    } catch {
      // ignore
    }
    throw err;
  }

  const created = getCommitteeById(committeeId)!;
  return { committee: created, ownerUserId };
}

/**
 * Safely renames a committee's active Committee ID without moving, copying, or deleting
 * any SQLite database files or Firebase accounting records (`storage_committee_id` and `db_file` stay immutable).
 * - Atomically reserves the new Committee ID (rejects duplicates / concurrent races with 409).
 * - Permanently marks the old Committee ID as 'retired' so no other committee can claim it AND old logins are blocked.
 * - Updates active sessions and login directory pointers to the new Committee ID.
 */
export function renameCommitteeIdInRegistry(params: {
  currentCommitteeId: string;
  newCommitteeId: string;
  ownerUid?: string | null;
}): { oldCommitteeId: string; committee: CommitteeRegistryRecord } {
  const validation = validateCustomCommitteeIdInput(params.newCommitteeId);
  if (!validation.valid) {
    throw Object.assign(new Error(validation.error || 'Invalid Committee ID.'), {
      status: 400,
      code: 'INVALID_COMMITTEE_ID',
    });
  }
  const normalizedNewId = validation.normalizedId;
  const cleanCurrentId = normalizeCommitteeId(params.currentCommitteeId);

  const renameTx = registryDb.transaction(() => {
    const currentRow = registryDb
      .prepare(`SELECT * FROM committees WHERE UPPER(committee_id) = UPPER(?) LIMIT 1`)
      .get(cleanCurrentId) as any;

    if (!currentRow) {
      throw Object.assign(new Error('Committee not found.'), { status: 404 });
    }

    const oldCommitteeId = String(currentRow.committee_id);
    const storageCommitteeId = String(currentRow.storage_committee_id || oldCommitteeId).toUpperCase();
    const resolvedOwnerUid = params.ownerUid || (currentRow.owner_uid ? String(currentRow.owner_uid) : null);

    if (oldCommitteeId.toUpperCase() === normalizedNewId) {
      throw Object.assign(
        new Error('नई Committee ID पुरानी Committee ID से अलग होनी चाहिए। (New Committee ID must differ from current ID.)'),
        { status: 400, code: 'SAME_COMMITTEE_ID' }
      );
    }

    const existingCommittee = registryDb
      .prepare(`SELECT committee_id FROM committees WHERE UPPER(committee_id) = UPPER(?) LIMIT 1`)
      .get(normalizedNewId);
    const existingReservation = registryDb
      .prepare(`SELECT committee_id FROM committee_id_reservations WHERE UPPER(committee_id) = UPPER(?) LIMIT 1`)
      .get(normalizedNewId);

    if (existingCommittee || existingReservation) {
      throw Object.assign(new Error(COMMITTEE_ID_TAKEN_MESSAGE), {
        status: 409,
        code: 'COMMITTEE_ID_TAKEN',
      });
    }

    const now = new Date().toISOString();

    // 1. Reserve the new Committee ID atomically
    registryDb
      .prepare(
        `INSERT INTO committee_id_reservations (
           committee_id, storage_committee_id, owner_uid, status, reserved_at, retired_at
         ) VALUES (?, ?, ?, 'active', ?, NULL)`
      )
      .run(normalizedNewId, storageCommitteeId, resolvedOwnerUid, now);

    // 2. Permanently retire the old Committee ID so nobody can re-claim it and old logins are rejected
    registryDb
      .prepare(
        `INSERT INTO committee_id_reservations (
           committee_id, storage_committee_id, owner_uid, status, reserved_at, retired_at
         ) VALUES (?, ?, ?, 'retired', ?, ?)
         ON CONFLICT(committee_id) DO UPDATE SET
           status = 'retired',
           retired_at = excluded.retired_at,
           owner_uid = COALESCE(committee_id_reservations.owner_uid, excluded.owner_uid)`
      )
      .run(oldCommitteeId.toUpperCase(), storageCommitteeId, resolvedOwnerUid, currentRow.created_at || now, now);

    // 3. Update active committee_id while preserving immutable storage_committee_id, db_file & is_legacy
    registryDb
      .prepare(`UPDATE committees SET committee_id = ?, updated_at = ? WHERE committee_id = ?`)
      .run(normalizedNewId, now, oldCommitteeId);

    // 4. Re-point active sessions & login directory to the new Committee ID
    registryDb
      .prepare(`UPDATE global_sessions SET committee_id = ? WHERE committee_id = ?`)
      .run(normalizedNewId, oldCommitteeId);

    registryDb
      .prepare(`UPDATE committee_login_directory SET committee_id = ?, updated_at = ? WHERE committee_id = ?`)
      .run(normalizedNewId, now, oldCommitteeId);

    return { oldCommitteeId, newCommitteeId: normalizedNewId };
  });

  let outcome: { oldCommitteeId: string; newCommitteeId: string };
  registryDb.pragma('foreign_keys = OFF');
  try {
    outcome = renameTx.immediate();
  } catch (err: any) {
    if (err?.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw Object.assign(new Error(COMMITTEE_ID_TAKEN_MESSAGE), {
        status: 409,
        code: 'COMMITTEE_ID_TAKEN',
      });
    }
    throw err;
  } finally {
    registryDb.pragma('foreign_keys = ON');
  }

  // Verify foreign key integrity after atomic primary-key re-pointing
  const fkViolations = registryDb.pragma('foreign_key_check') as Array<any>;
  if (Array.isArray(fkViolations) && fkViolations.length > 0) {
    throw new Error('Registry foreign key integrity check failed after Committee ID update.');
  }

  // Re-key open SQLite connection handle in memory (underlying file path did NOT change)
  const cached = tenantDbPool.get(outcome.oldCommitteeId);
  if (cached) {
    tenantDbPool.delete(outcome.oldCommitteeId);
    tenantDbPool.set(outcome.newCommitteeId, cached);
  }

  const updated = getCommitteeById(outcome.newCommitteeId)!;
  return { oldCommitteeId: outcome.oldCommitteeId, committee: updated };
}

export function updateCommitteeProfileInRegistry(
  committeeId: string,
  patch: {
    committeeName?: string;
    village?: string;
    address?: string;
    logoUrl?: string;
    logoStoragePath?: string;
    ownerName?: string;
    ownerMobile?: string;
    ownerUniqueId?: string;
    ownerEmail?: string;
    ownerUid?: string | null;
  }
): CommitteeRegistryRecord {
  const existing = getCommitteeById(committeeId);
  if (!existing) {
    throw Object.assign(new Error('Committee not found.'), { status: 404 });
  }
  const now = new Date().toISOString();
  registryDb
    .prepare(
      `UPDATE committees
       SET committee_name = ?, village = ?, address = ?, logo_url = ?, logo_storage_path = ?,
           owner_name = ?, owner_mobile = ?, owner_unique_id = ?, owner_email = ?, owner_uid = ?, updated_at = ?
       WHERE committee_id = ?`
    )
    .run(
      patch.committeeName ?? existing.committeeName,
      patch.village ?? existing.village,
      patch.address ?? existing.address,
      patch.logoUrl ?? existing.logoUrl,
      patch.logoStoragePath !== undefined ? patch.logoStoragePath : existing.logoStoragePath,
      patch.ownerName ?? existing.ownerName,
      patch.ownerMobile ?? existing.ownerMobile,
      patch.ownerUniqueId ?? existing.ownerUniqueId,
      patch.ownerEmail ?? existing.ownerEmail,
      patch.ownerUid !== undefined ? patch.ownerUid : existing.ownerUid,
      now,
      existing.committeeId
    );
  return getCommitteeById(existing.committeeId)!;
}

export function createGlobalSession(params: {
  token: string;
  committeeId: string;
  userId: string;
  role: string;
  expiresAt: string;
  createdAt: string;
}): void {
  registryDb
    .prepare(
      `INSERT INTO global_sessions (token, committee_id, user_id, role, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(params.token, params.committeeId, params.userId, params.role, params.expiresAt, params.createdAt);
}

export function resolveGlobalSession(token: string): GlobalSessionRecord | null {
  if (!token) return null;
  const row = registryDb
    .prepare(`SELECT * FROM global_sessions WHERE token = ?`)
    .get(token) as any;
  if (!row) return null;
  return {
    token: String(row.token),
    committeeId: String(row.committee_id),
    userId: String(row.user_id),
    role: String(row.role),
    expiresAt: String(row.expires_at),
    createdAt: String(row.created_at),
  };
}

export function revokeGlobalSession(token: string): void {
  if (!token) return;
  registryDb.prepare(`DELETE FROM global_sessions WHERE token = ?`).run(token);
}

export function revokeCommitteeUserSessions(committeeId: string, userId: string, exceptToken?: string): void {
  if (exceptToken) {
    registryDb
      .prepare(`DELETE FROM global_sessions WHERE committee_id = ? AND user_id = ? AND token != ?`)
      .run(committeeId, userId, exceptToken);
  } else {
    registryDb
      .prepare(`DELETE FROM global_sessions WHERE committee_id = ? AND user_id = ?`)
      .run(committeeId, userId);
  }
}

export function getRegisteredCommitteesCount(): number {
  const row = registryDb.prepare(`SELECT COUNT(*) as c FROM committees`).get() as { c: number };
  return Number(row?.c || 0);
}

/**
 * Returns the committees an authenticated Owner is authorized to inspect in their
 * Owner Dashboard Financial Overview:
 * - Primary App Owner (legacy committee or PRIMARY_OWNER_EMAIL) can aggregate across all registered active committees.
 * - Independent village Committee Owners are strictly scoped to committees they own
 *   (current committee + any additional committees registered under their same verified ownerUid/ownerEmail).
 */
export function listCommitteesForOwner(params: {
  currentCommitteeId: string;
  ownerEmail?: string | null;
  ownerUid?: string | null;
}): { scope: 'all_committees' | 'owner_committees'; committees: CommitteeRegistryRecord[] } {
  const current = getCommitteeById(params.currentCommitteeId);
  const cleanEmail = String(params.ownerEmail || current?.ownerEmail || '').trim().toLowerCase();
  const cleanUid = String(params.ownerUid || current?.ownerUid || '').trim();
  const isPrimaryPlatformOwner =
    Boolean(current?.isLegacy) ||
    params.currentCommitteeId === LEGACY_COMMITTEE_ID ||
    (cleanEmail !== '' && cleanEmail === PRIMARY_OWNER_EMAIL.toLowerCase());

  if (isPrimaryPlatformOwner) {
    const rows = registryDb
      .prepare(`SELECT * FROM committees WHERE status = 'active' ORDER BY is_legacy DESC, created_at ASC`)
      .all() as Array<any>;
    return {
      scope: 'all_committees',
      committees: rows.map(serializeCommitteeRow),
    };
  }

  const seen = new Map<string, CommitteeRegistryRecord>();
  if (current) seen.set(current.committeeId, current);

  if (cleanUid) {
    const byUid = registryDb
      .prepare(`SELECT * FROM committees WHERE status = 'active' AND owner_uid = ? ORDER BY created_at ASC`)
      .all(cleanUid) as Array<any>;
    for (const r of byUid) {
      const c = serializeCommitteeRow(r);
      seen.set(c.committeeId, c);
    }
  }

  if (cleanEmail) {
    const byEmail = registryDb
      .prepare(
        `SELECT * FROM committees WHERE status = 'active' AND owner_email != '' AND LOWER(owner_email) = ? ORDER BY created_at ASC`
      )
      .all(cleanEmail) as Array<any>;
    for (const r of byEmail) {
      const c = serializeCommitteeRow(r);
      seen.set(c.committeeId, c);
    }
  }

  return {
    scope: 'owner_committees',
    committees: Array.from(seen.values()),
  };
}

