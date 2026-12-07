import type express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import {
  addAuditLog,
  db,
  getActiveCommitteeId,
  getAppSettings,
  getCurrentMonthKey,
  type AdminPermissionsMap,
} from './db.ts';
import {
  getCommitteeById,
  isValidCommitteeId,
  runWithCommitteeDb,
  syncUserLoginDirectory,
} from './committeeRegistry.ts';
import { getIceServersConfig, getOnlineUserIds } from './callingSignaling.ts';

function isOwnerRole(role?: string | null): boolean {
  return role === 'owner';
}

function isAdminRole(role?: string | null): boolean {
  return (
    role === 'owner' ||
    role === 'admin_main' ||
    role === 'admin_secondary' ||
    role === 'committee_admin'
  );
}

interface Phase2to4Deps {
  requireAuth: express.RequestHandler;
  broadcastUpdate: (entity: string, committeeId?: string) => void;
  hasPermission: (user: any, key: keyof AdminPermissionsMap) => boolean;
}

// Simple per-IP in-memory rate limiter for public Member Self-Signup endpoints
const signupRateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkPublicSignupRateLimit(ip: string): boolean {
  const now = Date.now();
  const key = ip || 'unknown';
  const entry = signupRateBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    signupRateBuckets.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return true;
  }
  if (entry.count >= 20) return false;
  entry.count += 1;
  return true;
}

function maskPhoneNumber(phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `******${digits.slice(-4)}`;
}

function nextMemberCode(): string {
  const rows = db.prepare(`SELECT member_code FROM members`).all() as Array<{ member_code: string }>;
  let maxNum = 0;
  for (const r of rows) {
    const m = /^M(\d+)$/i.exec(String(r.member_code || '').trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `M${String(maxNum + 1).padStart(3, '0')}`;
}

function generateMarriageReceiptNo(entryType: 'collection' | 'payout', dateStr: string): string {
  const ym = dateStr.slice(0, 7).replace('-', '');
  const prefix = entryType === 'collection' ? `MF-IN-${ym}-` : `MF-OUT-${ym}-`;
  const row = db
    .prepare(`SELECT COUNT(*) as c FROM marriage_fund_entries WHERE receipt_no LIKE ?`)
    .get(`${prefix}%`) as { c: number };
  const seq = (row?.c || 0) + 1;
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function computeMarriageFundSummary() {
  const agg = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN entry_type = 'collection' AND status = 'approved' THEN amount ELSE 0 END), 0) AS totalCollected,
         COALESCE(SUM(CASE WHEN entry_type = 'payout' AND status = 'approved' THEN amount ELSE 0 END), 0) AS totalDisbursed,
         COALESCE(SUM(CASE WHEN entry_type = 'payout' AND status = 'pending_approval' THEN amount ELSE 0 END), 0) AS pendingPayoutAmount,
         COUNT(CASE WHEN entry_type = 'collection' AND status = 'approved' THEN 1 END) AS collectionCount,
         COUNT(CASE WHEN entry_type = 'payout' AND status = 'approved' THEN 1 END) AS payoutCount,
         COUNT(CASE WHEN entry_type = 'payout' AND status = 'pending_approval' THEN 1 END) AS pendingApprovalsCount
       FROM marriage_fund_entries`
    )
    .get() as any;

  const totalCollected = Number(agg?.totalCollected || 0);
  const totalDisbursed = Number(agg?.totalDisbursed || 0);
  return {
    totalCollected,
    totalDisbursed,
    availableBalance: Math.max(0, totalCollected - totalDisbursed),
    pendingPayoutAmount: Number(agg?.pendingPayoutAmount || 0),
    collectionCount: Number(agg?.collectionCount || 0),
    payoutCount: Number(agg?.payoutCount || 0),
    pendingApprovalsCount: Number(agg?.pendingApprovalsCount || 0),
  };
}

export function registerPhase2to4Routes(app: express.Express, deps: Phase2to4Deps): void {
  const { requireAuth, broadcastUpdate, hasPermission } = deps;

  // ===========================================================================
  // PHASE 2: PUBLIC COMMITTEE LOOKUP & MEMBER SELF-SIGNUP (PENDING APPROVAL)
  // ===========================================================================

  // 1) Public Committee ID Verification (strictly non-PII public identity only)
  app.get('/api/public/committees/:committeeId/lookup', (req, res) => {
    const cid = String(req.params.committeeId || '').trim().toUpperCase();
    if (!isValidCommitteeId(cid)) {
      res.status(400).json({ error: 'Invalid Committee ID format (e.g. SGNCR, AMANAT01, or CMT-SGN-0001).' });
      return;
    }
    const committee = getCommitteeById(cid);
    if (!committee) {
      res.status(404).json({ error: 'No committee found with this Unique Committee ID.' });
      return;
    }
    res.json({
      committee: {
        committeeId: committee.committeeId,
        committeeName: committee.committeeName,
        village: committee.village,
        logoUrl: committee.logoUrl || '/assets/amanat-logo.png',
      },
    });
  });

  // 2) Public Member Self-Signup using Unique Committee ID (enters pending approval queue)
  app.post('/api/public/committees/:committeeId/member-signup', (req, res) => {
    if (!checkPublicSignupRateLimit(req.ip || '')) {
      res.status(429).json({ error: 'Too many signup requests. Please wait a few minutes and try again.' });
      return;
    }

    const cid = String(req.params.committeeId || '').trim().toUpperCase();
    if (!isValidCommitteeId(cid)) {
      res.status(400).json({ error: 'Invalid Committee ID format.' });
      return;
    }

    const committee = getCommitteeById(cid);
    if (!committee) {
      res.status(404).json({ error: 'Committee not found. Verify the Unique Committee ID from your committee admin.' });
      return;
    }

    const { fullName, fatherName, mobile, village, address, password } = req.body || {};
    const cleanName = String(fullName || '').trim();
    const cleanFather = String(fatherName || '').trim();
    const cleanMobileDigits = String(mobile || '').replace(/\D/g, '');
    const cleanVillage = String(village || '').trim() || committee.village || '';
    const cleanAddress = String(address || '').trim();
    const rawPassword = String(password || '');

    if (cleanName.length < 2 || cleanName.length > 120) {
      res.status(400).json({ error: 'Full Name must be between 2 and 120 characters.' });
      return;
    }
    if (cleanMobileDigits.length < 10 || cleanMobileDigits.length > 15) {
      res.status(400).json({ error: 'Please enter a valid 10 to 15 digit Mobile Number.' });
      return;
    }
    if (rawPassword.length < 8 || rawPassword.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }

    try {
      const result = runWithCommitteeDb(cid, () => {
        // Check if this mobile already has an active/existing user account in THIS committee
        const existingUser = db
          .prepare(
            `SELECT id, username, account_status FROM users
             WHERE REPLACE(REPLACE(REPLACE(phone, '+', ''), ' ', ''), '-', '') = ?
                OR LOWER(username) = ?
             LIMIT 1`
          )
          .get(cleanMobileDigits, cleanMobileDigits.toLowerCase()) as any;
        if (existingUser) {
          throw Object.assign(
            new Error(
              `An account with this mobile number already exists in ${committee.committeeName} (ID: ${existingUser.username}). Please sign in instead.`
            ),
            { status: 409 }
          );
        }

        // Check if there is already a pending signup request for this mobile in THIS committee
        const existingPending = db
          .prepare(`SELECT id, status FROM member_signup_requests WHERE mobile = ? AND status = 'pending' LIMIT 1`)
          .get(cleanMobileDigits) as any;
        if (existingPending) {
          throw Object.assign(
            new Error('A signup request with this mobile number is already pending approval by the Committee Admin.'),
            { status: 409 }
          );
        }

        const requestId = `sreq_${crypto.randomBytes(8).toString('hex')}`;
        const passwordHash = bcrypt.hashSync(rawPassword, 10);
        const now = new Date().toISOString();

        db.prepare(
          `INSERT INTO member_signup_requests (
             id, committee_id, full_name, father_name, mobile, village, address,
             password_hash, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
        ).run(
          requestId,
          cid,
          cleanName,
          cleanFather.slice(0, 120),
          cleanMobileDigits,
          cleanVillage.slice(0, 160),
          cleanAddress.slice(0, 300),
          passwordHash,
          now
        );

        // Notify admins inside this committee only
        db.prepare(
          `INSERT INTO notifications (id, type, title, message, target_role, is_read, created_at)
           VALUES (?, 'member_signup', ?, ?, 'admin', 0, ?)`
        ).run(
          `notif_${crypto.randomBytes(6).toString('hex')}`,
          'New Member Signup Request',
          `${cleanName} (${maskPhoneNumber(cleanMobileDigits)}) requested to join ${committee.committeeName}. Review & Approve in Members.`,
          now
        );

        return { requestId, createdAt: now };
      });

      broadcastUpdate('member_signups', cid);
      res.status(201).json({
        ok: true,
        requestId: result.requestId,
        committeeId: cid,
        committeeName: committee.committeeName,
        status: 'pending',
        message: 'Signup request submitted! You can log in once the Committee Owner or Admin approves your request.',
      });
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err?.message || 'Unable to submit signup request.' });
    }
  });

  // 3) Public Member Signup Status Check (returns strictly status + assignedMemberCode, zero sensitive data)
  app.post('/api/public/committees/:committeeId/signup-status', (req, res) => {
    const cid = String(req.params.committeeId || '').trim().toUpperCase();
    if (!isValidCommitteeId(cid)) {
      res.status(400).json({ error: 'Invalid Committee ID format.' });
      return;
    }
    const committee = getCommitteeById(cid);
    if (!committee) {
      res.status(404).json({ error: 'Committee not found.' });
      return;
    }
    const cleanMobile = String(req.body?.mobile || '').replace(/\D/g, '');
    const requestId = String(req.body?.requestId || '').trim();
    if (cleanMobile.length < 10 && !requestId) {
      res.status(400).json({ error: 'Enter your registered 10-digit Mobile Number or Request ID.' });
      return;
    }

    const row = runWithCommitteeDb(cid, () => {
      if (requestId) {
        return db
          .prepare(
            `SELECT id, full_name, status, assigned_member_code, rejection_reason, created_at, reviewed_at
             FROM member_signup_requests WHERE id = ? LIMIT 1`
          )
          .get(requestId) as any;
      }
      return db
        .prepare(
          `SELECT id, full_name, status, assigned_member_code, rejection_reason, created_at, reviewed_at
           FROM member_signup_requests WHERE mobile = ? ORDER BY created_at DESC LIMIT 1`
        )
        .get(cleanMobile) as any;
    });

    if (!row) {
      res.json({ found: false });
      return;
    }
    res.json({
      found: true,
      requestId: row.id,
      fullName: row.full_name,
      committeeId: cid,
      committeeName: committee.committeeName,
      status: row.status,
      assignedMemberCode: row.assigned_member_code || null,
      rejectionReason: row.rejection_reason || '',
      createdAt: row.created_at,
      reviewedAt: row.reviewed_at || null,
    });
  });

  // 4) List Member Signup Requests inside Active Committee (Owner or Admin with canManageMembers)
  app.get('/api/member-signups', requireAuth, (req: any, res) => {
    if (!isOwnerRole(req.user.role) && !hasPermission(req.user, 'canManageMembers')) {
      res.status(403).json({ error: 'Only the Committee Owner or authorized Admin can review member signups.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT id, committee_id, full_name, father_name, mobile, village, address,
                status, assigned_member_code, reviewed_by_name, reviewed_at, rejection_reason, created_at
         FROM member_signup_requests
         ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC`
      )
      .all() as any[];

    const requests = rows.map((r) => ({
      id: r.id,
      committeeId: r.committee_id,
      fullName: r.full_name,
      fatherName: r.father_name || '',
      mobile: r.mobile,
      village: r.village || '',
      address: r.address || '',
      status: r.status,
      assignedMemberCode: r.assigned_member_code || null,
      reviewedByName: r.reviewed_by_name || null,
      reviewedAt: r.reviewed_at || null,
      rejectionReason: r.rejection_reason || '',
      createdAt: r.created_at,
    }));

    const pendingCount = requests.filter((r) => r.status === 'pending').length;
    res.json({ requests, pendingCount });
  });

  // 5) Approve Member Signup Request -> Atomically creates Member + Active Login Account + Audit Log
  app.post('/api/member-signups/:requestId/approve', requireAuth, (req: any, res) => {
    if (!isOwnerRole(req.user.role) && !hasPermission(req.user, 'canManageMembers')) {
      res.status(403).json({ error: 'Permission denied: canManageMembers required.' });
      return;
    }

    const requestId = String(req.params.requestId || '').trim();
    const activeCid = getActiveCommitteeId();
    const settings = getAppSettings();
    const monthlyAmount = Math.max(
      0,
      Math.min(1_000_000, Number(req.body?.monthlyAmount ?? settings.defaultMonthlyContribution ?? 500))
    );
    const customCode = String(req.body?.memberCode || '').trim().toUpperCase();

    const signup = db
      .prepare(`SELECT * FROM member_signup_requests WHERE id = ?`)
      .get(requestId) as any;
    if (!signup) {
      res.status(404).json({ error: 'Signup request not found in this committee.' });
      return;
    }
    if (signup.status !== 'pending') {
      res.status(400).json({ error: `This signup request has already been ${signup.status}.` });
      return;
    }

    const assignedCode = customCode && /^[A-Z0-9_-]{2,24}$/.test(customCode) ? customCode : nextMemberCode();
    const existingCode = db
      .prepare(`SELECT id FROM members WHERE LOWER(member_code) = LOWER(?)`)
      .get(assignedCode);
    if (existingCode) {
      res.status(409).json({ error: `Member Code "${assignedCode}" is already assigned. Choose a different code.` });
      return;
    }

    const existingUsername = db
      .prepare(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`)
      .get(assignedCode);
    if (existingUsername) {
      res.status(409).json({ error: `Login ID "${assignedCode}" already exists in this committee.` });
      return;
    }

    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    const memberId = `mem_${crypto.randomBytes(6).toString('hex')}`;
    const userId = `usr_mem_${crypto.randomBytes(6).toString('hex')}`;

    const approveTx = db.transaction(() => {
      db.prepare(
        `INSERT INTO members (
           id, member_code, full_name, phone, village, monthly_amount,
           joining_date, status, is_demo
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0)`
      ).run(
        memberId,
        assignedCode,
        signup.full_name,
        signup.mobile,
        signup.village || signup.address || '',
        monthlyAmount,
        today
      );

      db.prepare(
        `INSERT INTO users (
           id, username, password_hash, full_name, role, member_id, phone,
           two_factor_enabled, two_factor_secret, is_active, account_status,
           firebase_email, permissions_json, owner_pin_hash, credentials_claimed, created_at
         ) VALUES (?, ?, ?, ?, 'member', ?, ?, 0, '123456', 1, 'active', '', '{}', '', 1, ?)`
      ).run(userId, assignedCode, signup.password_hash, signup.full_name, memberId, signup.mobile, now);

      db.prepare(
        `UPDATE member_signup_requests
         SET status = 'approved',
             assigned_member_code = ?,
             assigned_user_id = ?,
             reviewed_by = ?,
             reviewed_by_name = ?,
             reviewed_at = ?
         WHERE id = ?`
      ).run(assignedCode, userId, req.user.id, req.user.fullName, now, requestId);

      addAuditLog({
        adminId: req.user.id,
        adminName: req.user.fullName,
        action: 'MEMBER_SIGNUP_APPROVED',
        entityType: 'member_signup',
        entityId: requestId,
        afterData: {
          memberId,
          memberCode: assignedCode,
          fullName: signup.full_name,
          monthlyAmount,
        },
        reason: `Approved member self-signup and assigned Member ID ${assignedCode}`,
      });
    });

    approveTx();
    syncUserLoginDirectory(activeCid, userId, assignedCode, '', 'member', signup.mobile);
    broadcastUpdate('members', activeCid);
    broadcastUpdate('member_signups', activeCid);

    res.json({
      ok: true,
      requestId,
      memberId,
      userId,
      memberCode: assignedCode,
      assignedMemberCode: assignedCode,
      fullName: signup.full_name,
      status: 'approved',
    });
  });

  // 6) Reject Member Signup Request with Audit Trail
  app.post('/api/member-signups/:requestId/reject', requireAuth, (req: any, res) => {
    if (!isOwnerRole(req.user.role) && !hasPermission(req.user, 'canManageMembers')) {
      res.status(403).json({ error: 'Permission denied: canManageMembers required.' });
      return;
    }

    const requestId = String(req.params.requestId || '').trim();
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Please enter a brief rejection reason (minimum 3 characters).' });
      return;
    }

    const signup = db
      .prepare(`SELECT * FROM member_signup_requests WHERE id = ?`)
      .get(requestId) as any;
    if (!signup) {
      res.status(404).json({ error: 'Signup request not found in this committee.' });
      return;
    }
    if (signup.status !== 'pending') {
      res.status(400).json({ error: `This signup request has already been ${signup.status}.` });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE member_signup_requests
       SET status = 'rejected',
           reviewed_by = ?,
           reviewed_by_name = ?,
           reviewed_at = ?,
           rejection_reason = ?
       WHERE id = ?`
    ).run(req.user.id, req.user.fullName, now, reason.slice(0, 300), requestId);

    addAuditLog({
      adminId: req.user.id,
      adminName: req.user.fullName,
      action: 'MEMBER_SIGNUP_REJECTED',
      entityType: 'member_signup',
      entityId: requestId,
      afterData: { fullName: signup.full_name, status: 'rejected' },
      reason: reason.slice(0, 300),
    });

    broadcastUpdate('member_signups', getActiveCommitteeId());
    res.json({ ok: true, requestId, status: 'rejected' });
  });

  // ===========================================================================
  // PHASE 3: DEDICATED MARRIAGE FUND (COLLECTION & PAYOUT LEDGER)
  // ===========================================================================

  function serializeMarriageFundRow(r: any, hidePhones = false) {
    return {
      id: r.id,
      receiptNo: r.receipt_no,
      entryType: r.entry_type as 'collection' | 'payout',
      date: r.date,
      monthKey: r.month_key,
      amount: Number(r.amount),
      paymentMethod: r.payment_method as 'Cash' | 'UPI' | 'Bank',
      memberId: r.member_id || null,
      partyName: r.party_name,
      guardianName: r.guardian_name || '',
      partyMobile: hidePhones && r.party_mobile ? maskPhoneNumber(r.party_mobile) : r.party_mobile || '',
      marriageDate: r.marriage_date || '',
      referenceNo: r.reference_no || '',
      notes: r.notes || '',
      status: r.status as 'approved' | 'pending_approval' | 'rejected',
      createdBy: r.created_by,
      createdByName: r.created_by_name,
      approvedBy: r.approved_by || null,
      approvedByName: r.approved_by_name || null,
      approvedAt: r.approved_at || null,
      rejectionReason: r.rejection_reason || '',
      createdAt: r.created_at,
    };
  }

  app.get('/api/marriage-fund', requireAuth, (req: any, res) => {
    const settings = getAppSettings();
    const isMemberViewer = !isAdminRole(req.user.role);
    const hidePhones = isMemberViewer && Boolean(settings.hideMemberPhonesForMembers);

    const rows = db
      .prepare(
        `SELECT * FROM marriage_fund_entries
         ORDER BY date DESC, created_at DESC`
      )
      .all() as any[];

    const entries = rows.map((r) => serializeMarriageFundRow(r, hidePhones));

    const summary = computeMarriageFundSummary();
    res.json({ summary, entries });
  });

  app.post('/api/marriage-fund/collection', requireAuth, (req: any, res) => {
    if (!isOwnerRole(req.user.role) && !hasPermission(req.user, 'canManageAccounting')) {
      res.status(403).json({ error: 'Only Committee Owner or authorized Admin can record Marriage Fund collections.' });
      return;
    }

    const { date, amount, paymentMethod, memberId, partyName, guardianName, partyMobile, referenceNo, notes } =
      req.body || {};
    const numAmount = Number(amount);
    const cleanDate = String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const cleanParty = String(partyName || '').trim();
    const cleanMethod = ['Cash', 'UPI', 'Bank'].includes(paymentMethod) ? paymentMethod : 'Cash';

    if (!Number.isFinite(numAmount) || numAmount <= 0 || numAmount > 100_000_000) {
      res.status(400).json({ error: 'Please enter a valid collection amount greater than ₹0.' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      res.status(400).json({ error: 'Valid date (YYYY-MM-DD) is required.' });
      return;
    }
    if (cleanParty.length < 2) {
      res.status(400).json({ error: 'Contributor / Member Name must be at least 2 characters.' });
      return;
    }

    const id = `mf_${crypto.randomBytes(7).toString('hex')}`;
    const receiptNo = generateMarriageReceiptNo('collection', cleanDate);
    const monthKey = cleanDate.slice(0, 7) || getCurrentMonthKey();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO marriage_fund_entries (
         id, receipt_no, entry_type, date, month_key, amount, payment_method,
         member_id, party_name, guardian_name, party_mobile, marriage_date,
         reference_no, notes, status, created_by, created_by_name,
         approved_by, approved_by_name, approved_at, created_at
       ) VALUES (?, ?, 'collection', ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'approved', ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      receiptNo,
      cleanDate,
      monthKey,
      numAmount,
      cleanMethod,
      memberId ? String(memberId) : null,
      cleanParty.slice(0, 160),
      String(guardianName || '').trim().slice(0, 160),
      String(partyMobile || '').replace(/[^\d+]/g, '').slice(0, 20),
      String(referenceNo || '').trim().slice(0, 80),
      String(notes || '').trim().slice(0, 500),
      req.user.id,
      req.user.fullName,
      req.user.id,
      req.user.fullName,
      now,
      now
    );

    addAuditLog({
      adminId: req.user.id,
      adminName: req.user.fullName,
      action: 'MARRIAGE_FUND_COLLECTION',
      entityType: 'marriage_fund',
      entityId: id,
      afterData: { receiptNo, amount: numAmount, paymentMethod: cleanMethod, partyName: cleanParty },
      reason: `Marriage Fund collection recorded (${receiptNo})`,
    });

    broadcastUpdate('marriage_fund', getActiveCommitteeId());
    const savedRow = db.prepare(`SELECT * FROM marriage_fund_entries WHERE id = ?`).get(id);
    res.status(201).json({
      ok: true,
      id,
      receiptNo,
      status: 'approved',
      entry: savedRow ? serializeMarriageFundRow(savedRow, false) : undefined,
      summary: computeMarriageFundSummary(),
    });
  });

  app.post('/api/marriage-fund/payout', requireAuth, (req: any, res) => {
    if (!isOwnerRole(req.user.role) && !hasPermission(req.user, 'canManageAccounting')) {
      res.status(403).json({ error: 'Only Committee Owner or authorized Admin can record Marriage Fund payouts.' });
      return;
    }

    const { date, amount, paymentMethod, partyName, guardianName, partyMobile, marriageDate, referenceNo, notes } =
      req.body || {};
    const numAmount = Number(amount);
    const cleanDate = String(date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const cleanParty = String(partyName || '').trim();
    const cleanMethod = ['Cash', 'UPI', 'Bank'].includes(paymentMethod) ? paymentMethod : 'Cash';
    const cleanMarriageDate = String(marriageDate || '').trim().slice(0, 16);

    if (!Number.isFinite(numAmount) || numAmount <= 0 || numAmount > 100_000_000) {
      res.status(400).json({ error: 'Please enter a valid payout amount greater than ₹0.' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      res.status(400).json({ error: 'Valid payout date (YYYY-MM-DD) is required.' });
      return;
    }
    if (cleanParty.length < 2) {
      res.status(400).json({ error: 'Beneficiary Name is required (minimum 2 characters).' });
      return;
    }

    const currentSummary = computeMarriageFundSummary();
    if (numAmount > currentSummary.availableBalance) {
      res.status(400).json({
        error: `Insufficient Marriage Fund balance (Available: ₹${currentSummary.availableBalance.toLocaleString('en-IN')}). Cannot disburse ₹${numAmount.toLocaleString('en-IN')}.`,
      });
      return;
    }

    const settings = getAppSettings();
    const requiresDualApproval =
      Boolean(settings.dualApprovalEnabled) &&
      numAmount > Number(settings.dualApprovalLimit || 5000) &&
      !isOwnerRole(req.user.role);

    const status = requiresDualApproval ? 'pending_approval' : 'approved';
    const id = `mf_${crypto.randomBytes(7).toString('hex')}`;
    const receiptNo = generateMarriageReceiptNo('payout', cleanDate);
    const monthKey = cleanDate.slice(0, 7) || getCurrentMonthKey();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO marriage_fund_entries (
         id, receipt_no, entry_type, date, month_key, amount, payment_method,
         member_id, party_name, guardian_name, party_mobile, marriage_date,
         reference_no, notes, status, created_by, created_by_name,
         approved_by, approved_by_name, approved_at, created_at
       ) VALUES (?, ?, 'payout', ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      receiptNo,
      cleanDate,
      monthKey,
      numAmount,
      cleanMethod,
      cleanParty.slice(0, 160),
      String(guardianName || '').trim().slice(0, 160),
      String(partyMobile || '').replace(/[^\d+]/g, '').slice(0, 20),
      cleanMarriageDate,
      String(referenceNo || '').trim().slice(0, 80),
      String(notes || '').trim().slice(0, 500),
      status,
      req.user.id,
      req.user.fullName,
      requiresDualApproval ? null : req.user.id,
      requiresDualApproval ? null : req.user.fullName,
      requiresDualApproval ? null : now,
      now
    );

    addAuditLog({
      adminId: req.user.id,
      adminName: req.user.fullName,
      action: requiresDualApproval ? 'MARRIAGE_FUND_PAYOUT_PENDING' : 'MARRIAGE_FUND_PAYOUT',
      entityType: 'marriage_fund',
      entityId: id,
      afterData: {
        receiptNo,
        amount: numAmount,
        paymentMethod: cleanMethod,
        partyName: cleanParty,
        marriageDate: cleanMarriageDate,
        status,
      },
      reason: requiresDualApproval
        ? `Marriage Fund payout queued for dual-admin approval (${receiptNo})`
        : `Marriage Fund payout disbursed (${receiptNo})`,
    });

    broadcastUpdate('marriage_fund', getActiveCommitteeId());
    const savedRow = db.prepare(`SELECT * FROM marriage_fund_entries WHERE id = ?`).get(id);
    res.status(201).json({
      ok: true,
      id,
      receiptNo,
      status,
      requiresDualApproval,
      entry: savedRow ? serializeMarriageFundRow(savedRow, false) : undefined,
      summary: computeMarriageFundSummary(),
    });
  });

  app.post('/api/marriage-fund/:entryId/approve', requireAuth, (req: any, res) => {
    if (!isOwnerRole(req.user.role) && !hasPermission(req.user, 'canApproveTransactions')) {
      res.status(403).json({ error: 'Only Owner or an Admin with approval rights can approve Marriage Fund payouts.' });
      return;
    }

    const entryId = String(req.params.entryId || '').trim();
    const row = db.prepare(`SELECT * FROM marriage_fund_entries WHERE id = ?`).get(entryId) as any;
    if (!row) {
      res.status(404).json({ error: 'Marriage Fund entry not found.' });
      return;
    }
    if (row.status !== 'pending_approval') {
      res.status(400).json({ error: `Entry is already ${row.status}.` });
      return;
    }
    if (row.created_by === req.user.id && !isOwnerRole(req.user.role)) {
      res.status(403).json({ error: 'Dual-admin rule: A second Admin or Committee Owner must approve this payout.' });
      return;
    }

    const currentSummary = computeMarriageFundSummary();
    if (Number(row.amount) > currentSummary.availableBalance) {
      res.status(400).json({ error: 'Insufficient Marriage Fund balance to approve this payout.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE marriage_fund_entries
       SET status = 'approved', approved_by = ?, approved_by_name = ?, approved_at = ?
       WHERE id = ?`
    ).run(req.user.id, req.user.fullName, now, entryId);

    addAuditLog({
      adminId: req.user.id,
      adminName: req.user.fullName,
      action: 'MARRIAGE_FUND_PAYOUT_APPROVED',
      entityType: 'marriage_fund',
      entityId: entryId,
      afterData: { receiptNo: row.receipt_no, amount: Number(row.amount), status: 'approved' },
      reason: `Approved Marriage Fund payout ${row.receipt_no}`,
    });

    broadcastUpdate('marriage_fund', getActiveCommitteeId());
    const savedRow = db.prepare(`SELECT * FROM marriage_fund_entries WHERE id = ?`).get(entryId);
    res.json({
      ok: true,
      id: entryId,
      status: 'approved',
      entry: savedRow ? serializeMarriageFundRow(savedRow, false) : undefined,
      summary: computeMarriageFundSummary(),
    });
  });

  app.post('/api/marriage-fund/:entryId/reject', requireAuth, (req: any, res) => {
    if (!isOwnerRole(req.user.role) && !hasPermission(req.user, 'canApproveTransactions')) {
      res.status(403).json({ error: 'Permission denied.' });
      return;
    }

    const entryId = String(req.params.entryId || '').trim();
    const reason = String(req.body?.reason || '').trim() || 'Rejected by committee approver';
    const row = db.prepare(`SELECT * FROM marriage_fund_entries WHERE id = ?`).get(entryId) as any;
    if (!row) {
      res.status(404).json({ error: 'Marriage Fund entry not found.' });
      return;
    }
    if (row.status !== 'pending_approval') {
      res.status(400).json({ error: `Entry is already ${row.status}.` });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE marriage_fund_entries
       SET status = 'rejected', approved_by = ?, approved_by_name = ?, approved_at = ?, rejection_reason = ?
       WHERE id = ?`
    ).run(req.user.id, req.user.fullName, now, reason.slice(0, 300), entryId);

    addAuditLog({
      adminId: req.user.id,
      adminName: req.user.fullName,
      action: 'MARRIAGE_FUND_PAYOUT_REJECTED',
      entityType: 'marriage_fund',
      entityId: entryId,
      afterData: { receiptNo: row.receipt_no, status: 'rejected' },
      reason: reason.slice(0, 300),
    });

    broadcastUpdate('marriage_fund', getActiveCommitteeId());
    const savedRow = db.prepare(`SELECT * FROM marriage_fund_entries WHERE id = ?`).get(entryId);
    res.json({
      ok: true,
      id: entryId,
      status: 'rejected',
      entry: savedRow ? serializeMarriageFundRow(savedRow, false) : undefined,
      summary: computeMarriageFundSummary(),
    });
  });

  // ===========================================================================
  // PHASE 4: REAL AUDIO/VIDEO CALLING, SECURE ICE/TURN CONFIG & CALL HISTORY
  // ===========================================================================

  // Server-side WebRTC STUN/TURN configuration (never exposes TURN secrets in frontend source)
  app.get('/api/calling/ice-config', requireAuth, (_req: any, res) => {
    const activeCid = getActiveCommitteeId();
    const { iceServers, hasTurnServer } = getIceServersConfig();
    res.json({
      committeeId: activeCid,
      iceServers,
      hasTurnServer,
    });
  });

  app.get('/api/calling/directory', requireAuth, (req: any, res) => {
    const activeCid = getActiveCommitteeId();
    const settings = getAppSettings();
    const committeeMeta = getCommitteeById(activeCid);
    const committeeName = String(settings.committeeName || committeeMeta?.committeeName || 'Committee');
    const viewerIsMember = !isAdminRole(req.user.role);
    const maskMemberPhones = viewerIsMember && Boolean(settings.hideMemberPhonesForMembers);
    const onlineSet = new Set(getOnlineUserIds(activeCid));

    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.role, u.phone, u.profile_photo_url, u.member_id, m.village, m.member_code
         FROM users u
         LEFT JOIN members m ON m.id = u.member_id
         WHERE u.is_active = 1 AND (u.account_status IS NULL OR u.account_status = 'active')
         ORDER BY CASE u.role
           WHEN 'owner' THEN 0
           WHEN 'admin_main' THEN 1
           WHEN 'admin_secondary' THEN 2
           WHEN 'committee_admin' THEN 3
           ELSE 4
         END, u.full_name ASC`
      )
      .all() as any[];

    const contacts = rows.map((r) => {
      const rawPhone = String(r.phone || '').replace(/[^\d+]/g, '');
      const isSelf = r.id === req.user.id;
      const isOtherMember = r.role === 'member' && !isSelf;
      const shouldMask = maskMemberPhones && isOtherMember;
      return {
        id: r.id,
        username: r.username,
        memberCode: r.member_code || r.username,
        fullName: r.full_name,
        role: r.role,
        village: r.village || '',
        profilePhotoUrl: r.profile_photo_url || '',
        committeeId: activeCid,
        committeeName,
        isSelf,
        isOnline: onlineSet.has(r.id),
        phoneDisplay: rawPhone ? (shouldMask ? maskPhoneNumber(rawPhone) : rawPhone) : '',
        phoneCallable: shouldMask ? '' : rawPhone,
        phoneMasked: shouldMask,
      };
    });

    res.json({
      committeeId: activeCid,
      committeeName,
      onlineCount: onlineSet.size,
      contacts,
    });
  });

  // Strict privacy: Members & Admins see ONLY their own call history; Owner can toggle full committee activity
  app.get('/api/calling/logs', requireAuth, (req: any, res) => {
    const activeCid = getActiveCommitteeId();
    const viewerIsOwner = isOwnerRole(req.user.role);
    const requestedScope = String(req.query?.scope || (viewerIsOwner ? 'mine' : 'mine')).toLowerCase();
    const showAllCommittee = viewerIsOwner && requestedScope === 'committee';

    const rows = showAllCommittee
      ? (db
          .prepare(
            `SELECT c.*,
                    cu.username AS caller_username, cu.profile_photo_url AS caller_photo,
                    ru.username AS callee_username, ru.profile_photo_url AS callee_photo
             FROM call_logs c
             LEFT JOIN users cu ON cu.id = c.caller_user_id
             LEFT JOIN users ru ON ru.id = c.callee_user_id
             ORDER BY c.started_at DESC LIMIT 150`
          )
          .all() as any[])
      : (db
          .prepare(
            `SELECT c.*,
                    cu.username AS caller_username, cu.profile_photo_url AS caller_photo,
                    ru.username AS callee_username, ru.profile_photo_url AS callee_photo
             FROM call_logs c
             LEFT JOIN users cu ON cu.id = c.caller_user_id
             LEFT JOIN users ru ON ru.id = c.callee_user_id
             WHERE c.caller_user_id = ? OR c.callee_user_id = ?
             ORDER BY c.started_at DESC LIMIT 150`
          )
          .all(req.user.id, req.user.id) as any[]);

    const missedCountRow = db
      .prepare(
        `SELECT COUNT(*) AS c FROM call_logs
         WHERE callee_user_id = ? AND status = 'missed'`
      )
      .get(req.user.id) as { c: number };

    res.json({
      committeeId: activeCid,
      scope: showAllCommittee ? 'committee' : 'mine',
      canViewCommitteeActivity: viewerIsOwner,
      missedCallsCount: Number(missedCountRow?.c || 0),
      logs: rows.map((r) => {
        const direction: 'outgoing' | 'incoming' | 'committee' =
          r.caller_user_id === req.user.id
            ? 'outgoing'
            : r.callee_user_id === req.user.id
            ? 'incoming'
            : 'committee';
        return {
          id: r.id,
          committeeId: activeCid,
          callType: r.call_type,
          direction,
          callerUserId: r.caller_user_id,
          callerUsername: r.caller_username || '',
          callerName: r.caller_name,
          callerPhotoUrl: r.caller_photo || '',
          calleeUserId: r.callee_user_id,
          calleeUsername: r.callee_username || '',
          calleeName: r.callee_name,
          calleePhotoUrl: r.callee_photo || '',
          status: r.status,
          startedAt: r.started_at,
          endedAt: r.ended_at || null,
          durationSeconds: Number(r.duration_seconds || 0),
        };
      }),
    });
  });

  app.post('/api/calling/logs', requireAuth, (req: any, res) => {
    const activeCid = getActiveCommitteeId();
    const { calleeUserId, callType } = req.body || {};
    const validTypes = ['in_app_audio', 'in_app_video', 'phone', 'whatsapp'];
    if (!validTypes.includes(callType)) {
      res.status(400).json({ error: 'Invalid callType.' });
      return;
    }

    const targetId = String(calleeUserId || '').trim();
    if (!targetId || targetId === req.user.id) {
      res.status(400).json({ error: 'Valid callee inside your committee is required.' });
      return;
    }

    const targetUser = db
      .prepare(`SELECT id, full_name FROM users WHERE id = ? AND is_active = 1 AND (account_status IS NULL OR account_status = 'active')`)
      .get(targetId) as any;
    if (!targetUser) {
      res.status(403).json({ error: 'Target contact not found inside your committee. Cross-committee calling is blocked.' });
      return;
    }

    const id = `call_${crypto.randomBytes(7).toString('hex')}`;
    const now = new Date().toISOString();
    const initialStatus = 'initiated';

    db.prepare(
      `INSERT INTO call_logs (
         id, call_type, caller_user_id, caller_name, callee_user_id, callee_name,
         status, started_at, ended_at, duration_seconds
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)`
    ).run(id, callType, req.user.id, req.user.fullName, targetUser.id, targetUser.full_name, initialStatus, now);

    res.status(201).json({
      ok: true,
      id,
      committeeId: activeCid,
      log: {
        id,
        committeeId: activeCid,
        callType,
        direction: 'outgoing',
        callerUserId: req.user.id,
        callerName: req.user.fullName,
        calleeUserId: targetUser.id,
        calleeName: targetUser.full_name,
        status: initialStatus,
        startedAt: now,
        endedAt: null,
        durationSeconds: 0,
      },
    });
  });

  app.patch('/api/calling/logs/:callId', requireAuth, (req: any, res) => {
    const callId = String(req.params.callId || '').trim();
    const row = db.prepare(`SELECT * FROM call_logs WHERE id = ?`).get(callId) as any;
    if (!row) {
      res.status(404).json({ error: 'Call log not found.' });
      return;
    }
    if (
      !isOwnerRole(req.user.role) &&
      row.caller_user_id !== req.user.id &&
      row.callee_user_id !== req.user.id
    ) {
      res.status(403).json({ error: 'You cannot modify this call record.' });
      return;
    }

    const validStatuses = ['initiated', 'answered', 'missed', 'declined', 'ended'];
    const nextStatus = validStatuses.includes(req.body?.status) ? req.body.status : row.status;
    const nextDuration = Math.max(0, Math.min(86400, Math.round(Number(req.body?.durationSeconds ?? row.duration_seconds))));
    const endedAt = ['ended', 'missed', 'declined'].includes(nextStatus) ? new Date().toISOString() : row.ended_at;

    db.prepare(`UPDATE call_logs SET status = ?, ended_at = ?, duration_seconds = ? WHERE id = ?`).run(
      nextStatus,
      endedAt,
      nextDuration,
      callId
    );
    res.json({ ok: true, id: callId, status: nextStatus, durationSeconds: nextDuration });
  });
}
