import type express from 'express';
import bcrypt from 'bcryptjs';
import {
  addAuditLog,
  computeMembers,
  db,
  getActiveCommitteeId,
  getAppSettings,
} from './db.ts';
import {
  getCommitteeById,
  syncUserLoginDirectory,
} from './committeeRegistry.ts';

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

function isSafeProfilePhoto(url: string): boolean {
  if (!url) return true; // empty string allowed to clear photo
  if (url.length > 420_000) return false;
  // Allow only raster base64 images (no SVG to prevent embedded script injection)
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(url)) {
    return true;
  }
  if (/^\/(assets|uploads)\/[a-zA-Z0-9._/-]+$/.test(url) && !url.includes('..')) {
    return true;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && url.length <= 1000;
  } catch {
    return false;
  }
}

function isSafePhotoStoragePath(raw: unknown): string {
  const str = String(raw || '').trim();
  if (!str || str.includes('..') || str.length > 300) return '';
  return /^[a-zA-Z0-9._/-]+$/.test(str) ? str : '';
}

function buildUserProfilePayload(targetUser: any, viewerRole: string) {
  const committeeId = getActiveCommitteeId();
  const committee = getCommitteeById(committeeId);
  const settings = getAppSettings();

  const memberRow = targetUser.member_id
    ? (db.prepare(`SELECT * FROM members WHERE id = ?`).get(targetUser.member_id) as any)
    : null;

  const computedMember = memberRow
    ? computeMembers(false).find((m) => m.id === memberRow.id) || null
    : null;

  const funds = db.prepare(`SELECT id, name_en, name_hi, name_ur FROM funds`).all() as Array<any>;
  const fundNameMap = new Map<string, string>();
  for (const f of funds) {
    fundNameMap.set(f.id, f.name_en);
  }

  // Fetch all financial transactions linked to this member/user
  const rawTxns = memberRow
    ? (db
        .prepare(
          `SELECT * FROM transactions
           WHERE member_id = ?
           ORDER BY date ASC, created_at ASC`
        )
        .all(memberRow.id) as Array<any>)
    : [];

  // Also fetch Marriage Fund (Shadi Fund) entries linked to this member
  const rawMarriageEntries = memberRow
    ? (db
        .prepare(
          `SELECT * FROM marriage_fund_entries
           WHERE member_id = ? AND status != 'rejected'
           ORDER BY date ASC, created_at ASC`
        )
        .all(memberRow.id) as Array<any>)
    : [];

  interface ProfileTxnRow {
    id: string;
    date: string;
    createdAt: string;
    txnNumber: string;
    type: 'deposit' | 'payment' | 'reversal';
    category: string;
    fundId: string;
    fundName: string;
    paymentMethod: string;
    amount: number;
    description: string;
    status: string;
    source: 'ledger' | 'marriage_fund';
    runningBalance: number;
  }

  const combinedChrono: Omit<ProfileTxnRow, 'runningBalance'>[] = [];

  for (const t of rawTxns) {
    if (t.status === 'rejected') continue;
    const txType: 'deposit' | 'payment' | 'reversal' =
      t.type === 'reversal' ? 'reversal' : t.type === 'expense' ? 'payment' : 'deposit';
    combinedChrono.push({
      id: t.id,
      date: t.date,
      createdAt: t.created_at,
      txnNumber: t.txn_number,
      type: txType,
      category: t.category,
      fundId: t.fund_id,
      fundName: fundNameMap.get(t.fund_id) || t.fund_id,
      paymentMethod: t.payment_method,
      amount: Number(t.amount),
      description: t.description || '',
      status: t.status,
      source: 'ledger',
    });
  }

  for (const mf of rawMarriageEntries) {
    const txType: 'deposit' | 'payment' = mf.entry_type === 'payout' ? 'payment' : 'deposit';
    combinedChrono.push({
      id: mf.id,
      date: mf.date,
      createdAt: mf.created_at,
      txnNumber: mf.receipt_no,
      type: txType,
      category: mf.entry_type === 'payout' ? 'Marriage Fund Assistance (Shadi Sahayata)' : 'Marriage Fund Collection',
      fundId: 'marriage_fund',
      fundName: 'Marriage Fund (Shadi Fund)',
      paymentMethod: mf.payment_method,
      amount: Number(mf.amount),
      description: mf.notes || mf.guardian_name || '',
      status: mf.status,
      source: 'marriage_fund',
    });
  }

  combinedChrono.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.createdAt < b.createdAt ? -1 : 1;
  });

  let running = 0;
  let totalDepositFromTxns = 0;
  let totalPaymentFromTxns = 0;
  const fundTotals = new Map<string, { fundId: string; fundName: string; totalDeposit: number; totalPayment: number; count: number }>();

  const withRunning: ProfileTxnRow[] = combinedChrono.map((item) => {
    const countsInBalance = item.status === 'approved';
    if (countsInBalance) {
      if (item.type === 'deposit') {
        running += item.amount;
        totalDepositFromTxns += item.amount;
      } else if (item.type === 'payment') {
        running -= item.amount;
        totalPaymentFromTxns += item.amount;
      }
      const existingFund = fundTotals.get(item.fundId) || {
        fundId: item.fundId,
        fundName: item.fundName,
        totalDeposit: 0,
        totalPayment: 0,
        count: 0,
      };
      if (item.type === 'deposit') existingFund.totalDeposit += item.amount;
      if (item.type === 'payment') existingFund.totalPayment += item.amount;
      existingFund.count += 1;
      fundTotals.set(item.fundId, existingFund);
    }
    return {
      ...item,
      runningBalance: running,
    };
  });

  // Also include verified member_payments sum if member had historical deposits not mirrored in transactions
  const totalDeposit = Math.max(totalDepositFromTxns, computedMember?.totalPaid || 0);
  const totalPayment = totalPaymentFromTxns;
  const currentBalance = totalDeposit - totalPayment;
  const outstandingDues = computedMember?.outstandingAmount || 0;

  // All committee funds for member transparency summary
  const linkedFunds = Array.from(fundTotals.values()).sort((a, b) => b.totalDeposit - a.totalDeposit);

  const accountStatusRaw = String(targetUser.account_status || (targetUser.is_active ? 'active' : 'inactive'));
  const accountStatus =
    accountStatusRaw === 'suspended' ? 'suspended' : accountStatusRaw === 'inactive' || !targetUser.is_active ? 'inactive' : 'active';

  const roleLabel =
    targetUser.role === 'owner'
      ? 'Owner'
      : targetUser.role === 'member'
      ? 'Member'
      : 'Admin';

  return {
    userId: targetUser.id,
    username: targetUser.username,
    fullName: targetUser.full_name,
    role: targetUser.role,
    roleLabel,
    phone: targetUser.phone || memberRow?.phone || '',
    email: targetUser.firebase_email || '',
    profilePhotoUrl: targetUser.profile_photo_url || memberRow?.profile_photo_url || '',
    profilePhotoStoragePath: targetUser.profile_photo_storage_path || memberRow?.profile_photo_storage_path || '',
    village: targetUser.village || memberRow?.village || committee?.village || '',
    joiningDate: targetUser.joining_date || memberRow?.joining_date || String(targetUser.created_at || '').slice(0, 10),
    accountStatus,
    isActive: Boolean(targetUser.is_active) && accountStatus === 'active',
    memberId: targetUser.member_id || memberRow?.id || null,
    memberCode: memberRow?.member_code || targetUser.username,
    monthlyAmount: memberRow ? Number(memberRow.monthly_amount) : 0,
    contributionFrequency: memberRow?.contribution_frequency || 'monthly',
    contributionPeriodMonths: Number(memberRow?.contribution_period_months || 1),
    createdAt: targetUser.created_at,
    committee: {
      committeeId,
      committeeName: settings.committeeName || committee?.committeeName || '',
      village: committee?.village || '',
      address: settings.committeeAddress || committee?.address || '',
      logoUrl: settings.appLogoUrl || committee?.logoUrl || '/assets/amanat-logo.png',
    },
    allowMemberPhotoChange: Boolean(settings.allowMemberPhotoChange),
    canEditPhoto: isOwnerRole(viewerRole) || Boolean(settings.allowMemberPhotoChange),
    financialSummary: {
      totalDeposit,
      totalPayment,
      currentBalance,
      totalExpected: computedMember?.totalExpected || 0,
      outstandingDues,
      pendingMonthsCount: computedMember?.pendingMonthsCount || 0,
      pendingMonths: computedMember?.pendingMonths || [],
      linkedFunds,
    },
    monthHistory: computedMember?.monthHistory || [],
    transactions: withRunning.reverse(),
  };
}

export function registerPhase2ProfileRoutes(
  app: express.Express,
  deps: {
    requireAuth: express.RequestHandler;
    requireOwner: express.RequestHandler;
    broadcastUpdate: (eventType: string, explicitCommitteeId?: string) => void;
  }
): void {
  const { requireAuth, requireOwner, broadcastUpdate } = deps;

  // 1. Logged-in user's own complete Individual Profile & Personal Financial History
  app.get('/api/profiles/me', requireAuth, (req, res) => {
    const userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user!.id) as any;
    if (!userRow) {
      res.status(404).json({ error: 'User profile not found.' });
      return;
    }
    res.json({ profile: buildUserProfilePayload(userRow, req.user!.role) });
  });

  // 2. Member / Admin / Owner updates ONLY their own Mobile Number and/or Profile Photo
  app.patch('/api/profiles/me', requireAuth, (req, res) => {
    const body = req.body || {};

    // Strictly reject any attempt to self-escalate role, committee, status, or balances
    const forbiddenFields = [
      'role',
      'committeeId',
      'accountStatus',
      'isActive',
      'memberId',
      'monthlyAmount',
      'totalDeposit',
      'currentBalance',
      'permissions',
      'username',
    ];
    for (const key of forbiddenFields) {
      if (key in body) {
        res.status(403).json({
          error: `Forbidden: Field "${key}" cannot be modified from personal profile settings.`,
        });
        return;
      }
    }

    const currentUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user!.id) as any;
    if (!currentUser) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const settings = getAppSettings();
    let nextPhone = currentUser.phone || '';
    let nextPhoto = currentUser.profile_photo_url || '';
    let nextPhotoPath = currentUser.profile_photo_storage_path || '';
    let phoneChanged = false;
    let photoChanged = false;

    if (body.phone !== undefined) {
      const cleanPhone = String(body.phone || '').trim().slice(0, 24);
      const digits = cleanPhone.replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) {
        res.status(400).json({ error: 'Please enter a valid 10 to 15 digit Mobile Number.' });
        return;
      }
      if (cleanPhone !== nextPhone) {
        nextPhone = cleanPhone;
        phoneChanged = true;
      }
    }

    if (body.profilePhotoUrl !== undefined) {
      if (!isOwnerRole(req.user!.role) && !settings.allowMemberPhotoChange) {
        res.status(403).json({
          error: 'Profile photo changes are currently disabled by the Committee Owner.',
        });
        return;
      }
      const candidatePhoto = String(body.profilePhotoUrl || '').trim();
      if (!isSafeProfilePhoto(candidatePhoto)) {
        res.status(400).json({
          error: 'Invalid profile photo. Please upload a PNG, JPG, or WebP image (under 3 MB).',
        });
        return;
      }
      const candidatePath =
        candidatePhoto === ''
          ? ''
          : body.profilePhotoStoragePath !== undefined
          ? isSafePhotoStoragePath(body.profilePhotoStoragePath)
          : nextPhotoPath;
      if (candidatePhoto !== nextPhoto || candidatePath !== nextPhotoPath) {
        nextPhoto = candidatePhoto;
        nextPhotoPath = candidatePath;
        photoChanged = true;
      }
    }

    if (!phoneChanged && !photoChanged) {
      res.json({ ok: true, profile: buildUserProfilePayload(currentUser, req.user!.role) });
      return;
    }

    db.prepare(`UPDATE users SET phone = ?, profile_photo_url = ?, profile_photo_storage_path = ? WHERE id = ?`).run(
      nextPhone,
      nextPhoto,
      nextPhotoPath,
      currentUser.id
    );

    if (currentUser.member_id) {
      if (phoneChanged && photoChanged) {
        db.prepare(`UPDATE members SET phone = ?, profile_photo_url = ?, profile_photo_storage_path = ? WHERE id = ?`).run(
          nextPhone,
          nextPhoto,
          nextPhotoPath,
          currentUser.member_id
        );
      } else if (phoneChanged) {
        db.prepare(`UPDATE members SET phone = ? WHERE id = ?`).run(nextPhone, currentUser.member_id);
      } else if (photoChanged) {
        db.prepare(`UPDATE members SET profile_photo_url = ?, profile_photo_storage_path = ? WHERE id = ?`).run(
          nextPhoto,
          nextPhotoPath,
          currentUser.member_id
        );
      }
    }

    const updatedUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(currentUser.id) as any;
    syncUserLoginDirectory(
      req.user!.committeeId,
      updatedUser.id,
      updatedUser.username,
      updatedUser.firebase_email || '',
      updatedUser.role,
      updatedUser.phone || ''
    );

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'USER_SELF_PROFILE_UPDATED',
      entityType: 'users',
      entityId: updatedUser.id,
      beforeData: { phone: currentUser.phone || '', hasPhoto: Boolean(currentUser.profile_photo_url) },
      afterData: { phone: updatedUser.phone || '', hasPhoto: Boolean(updatedUser.profile_photo_url) },
      reason: 'User updated personal mobile number / profile photo',
    });

    broadcastUpdate('members');
    res.json({ ok: true, profile: buildUserProfilePayload(updatedUser, req.user!.role) });
  });

  // 3. Change Own Password (verifies current password; bcrypt hashed)
  app.post('/api/profiles/me/change-password', requireAuth, (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    const curr = String(currentPassword || '');
    const next = String(newPassword || '');

    if (!curr) {
      res.status(400).json({ error: 'Current password is required.' });
      return;
    }
    if (next.length < 6 || next.length > 128) {
      res.status(400).json({ error: 'New password must be between 6 and 128 characters.' });
      return;
    }
    if (curr === next) {
      res.status(400).json({ error: 'New password must be different from your current password.' });
      return;
    }

    const userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user!.id) as any;
    if (!userRow || !userRow.password_hash) {
      res.status(404).json({ error: 'Account password record not found.' });
      return;
    }

    if (!bcrypt.compareSync(curr, userRow.password_hash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    const newHash = bcrypt.hashSync(next, 10);
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, userRow.id);

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'USER_PASSWORD_CHANGED',
      entityType: 'users',
      entityId: userRow.id,
      afterData: { username: userRow.username, passwordChanged: true },
      reason: 'User changed own account password',
    });

    res.json({ ok: true, message: 'Password updated successfully.' });
  });

  // 4. View Individual Profile of any User (Strict RBAC + Privacy Isolation)
  // - Self: always allowed
  // - Owner: allowed for any Member or Admin in their own committee
  // - Admin: allowed ONLY for Member profiles (blocked from inspecting Owner/Admin private profiles)
  // - Member: STRICT 403 for ANY other user's profile!
  app.get('/api/profiles/:userId', requireAuth, (req, res) => {
    const rawId = String(req.params.userId || '').trim();
    if (!rawId) {
      res.status(400).json({ error: 'User ID is required.' });
      return;
    }

    // Lookup inside the caller's committee DB ONLY (strict tenant isolation)
    const strippedMemberId = rawId.startsWith('usr_') ? rawId.slice(4) : rawId;
    let targetUser =
      (db.prepare(`SELECT * FROM users WHERE id = ?`).get(rawId) as any) ||
      (db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(rawId) as any) ||
      (strippedMemberId !== rawId
        ? (db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(strippedMemberId) as any)
        : null);

    // Fallback: if the member exists in `members` table without a separate `users` login row,
    // construct a synthetic member user wrapper so clicking "Profile" ALWAYS works!
    let memberOnlyRow: any = null;
    if (!targetUser) {
      memberOnlyRow =
        (db.prepare(`SELECT * FROM members WHERE id = ?`).get(rawId) as any) ||
        (strippedMemberId !== rawId
          ? (db.prepare(`SELECT * FROM members WHERE id = ?`).get(strippedMemberId) as any)
          : null) ||
        (db.prepare(`SELECT * FROM members WHERE LOWER(member_code) = LOWER(?)`).get(rawId) as any);
      if (memberOnlyRow) {
        targetUser = {
          id: `usr_${memberOnlyRow.id}`,
          username: memberOnlyRow.member_code || memberOnlyRow.id,
          full_name: memberOnlyRow.full_name,
          role: 'member',
          member_id: memberOnlyRow.id,
          phone: memberOnlyRow.phone || '',
          firebase_email: '',
          profile_photo_url: memberOnlyRow.profile_photo_url || '',
          profile_photo_storage_path: memberOnlyRow.profile_photo_storage_path || '',
          village: memberOnlyRow.village || '',
          joining_date: memberOnlyRow.joining_date || '',
          account_status: memberOnlyRow.status === 'inactive' ? 'inactive' : 'active',
          is_active: memberOnlyRow.status === 'inactive' ? 0 : 1,
          created_at: memberOnlyRow.joining_date || new Date().toISOString(),
        };
      }
    }

    // If caller is a regular Member trying to access ANY ID other than their own, immediately return 403
    if (!isAdminRole(req.user!.role)) {
      const isOwnUser =
        rawId === req.user!.id ||
        (req.user!.memberId && (rawId === req.user!.memberId || strippedMemberId === req.user!.memberId)) ||
        (targetUser && targetUser.id === req.user!.id) ||
        (memberOnlyRow && req.user!.memberId && memberOnlyRow.id === req.user!.memberId);
      if (!isOwnUser) {
        res.status(403).json({
          error:
            'Forbidden: Privacy isolation prevents members from viewing another member’s private profile or personal financial history.',
        });
        return;
      }
    }

    if (!targetUser) {
      res.status(404).json({ error: 'User profile not found in your committee.' });
      return;
    }

    if (targetUser.id !== req.user!.id && !isOwnerRole(req.user!.role)) {
      // Non-Owner Admin viewing another user: allowed ONLY for Member accounts
      if (targetUser.role !== 'member') {
        res.status(403).json({
          error: 'Forbidden: Only the Committee Owner can inspect Owner or Administrator profiles.',
        });
        return;
      }
    }

    res.json({ profile: buildUserProfilePayload(targetUser, req.user!.role) });
  });

  // 4b. Permanent per-member profile photo update (strictly isolated to a single member in the caller's committee)
  app.patch('/api/profiles/:userId/photo', requireAuth, (req, res) => {
    const rawId = String(req.params.userId || '').trim();
    if (!rawId) {
      res.status(400).json({ error: 'User or Member ID is required.' });
      return;
    }

    const strippedMemberId = rawId.startsWith('usr_') ? rawId.slice(4) : rawId;
    const settings = getAppSettings();

    let targetUser =
      (db.prepare(`SELECT * FROM users WHERE id = ?`).get(rawId) as any) ||
      (db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(rawId) as any) ||
      (strippedMemberId !== rawId
        ? (db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(strippedMemberId) as any)
        : null);

    let memberRow = targetUser?.member_id
      ? (db.prepare(`SELECT * FROM members WHERE id = ?`).get(targetUser.member_id) as any)
      : (db.prepare(`SELECT * FROM members WHERE id = ?`).get(rawId) as any) ||
        (strippedMemberId !== rawId
          ? (db.prepare(`SELECT * FROM members WHERE id = ?`).get(strippedMemberId) as any)
          : null);

    if (!targetUser && !memberRow) {
      res.status(404).json({ error: 'Member profile not found in your committee.' });
      return;
    }

    const isSelf =
      rawId === req.user!.id ||
      (targetUser && targetUser.id === req.user!.id) ||
      Boolean(req.user!.memberId && (rawId === req.user!.memberId || memberRow?.id === req.user!.memberId));

    if (isSelf) {
      if (!isOwnerRole(req.user!.role) && !settings.allowMemberPhotoChange) {
        res.status(403).json({ error: 'Profile photo changes are currently disabled by the Committee Owner.' });
        return;
      }
    } else if (isOwnerRole(req.user!.role)) {
      // Committee Owner may update any member/admin profile photo inside their own committee
    } else if (isAdminRole(req.user!.role)) {
      if (targetUser && targetUser.role !== 'member') {
        res.status(403).json({ error: 'Forbidden: Only the Committee Owner can update Owner or Admin photos.' });
        return;
      }
    } else {
      res.status(403).json({ error: 'Forbidden: You can only update your own profile photo.' });
      return;
    }

    const body = req.body || {};
    const candidatePhoto = String(body.profilePhotoUrl || '').trim();
    if (!isSafeProfilePhoto(candidatePhoto)) {
      res.status(400).json({ error: 'Invalid profile photo URL. Please upload a PNG, JPG, or WebP image.' });
      return;
    }
    const candidatePath =
      candidatePhoto === '' ? '' : isSafePhotoStoragePath(body.profilePhotoStoragePath);

    if (targetUser) {
      db.prepare(`UPDATE users SET profile_photo_url = ?, profile_photo_storage_path = ? WHERE id = ?`).run(
        candidatePhoto,
        candidatePath,
        targetUser.id
      );
      targetUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetUser.id) as any;
    }

    if (memberRow) {
      db.prepare(`UPDATE members SET profile_photo_url = ?, profile_photo_storage_path = ? WHERE id = ?`).run(
        candidatePhoto,
        candidatePath,
        memberRow.id
      );
      memberRow = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberRow.id) as any;
    }

    const responseUser = targetUser || {
      id: `usr_${memberRow.id}`,
      username: memberRow.member_code || memberRow.id,
      full_name: memberRow.full_name,
      role: 'member',
      member_id: memberRow.id,
      phone: memberRow.phone || '',
      firebase_email: '',
      profile_photo_url: memberRow.profile_photo_url || '',
      profile_photo_storage_path: memberRow.profile_photo_storage_path || '',
      village: memberRow.village || '',
      joining_date: memberRow.joining_date || '',
      account_status: memberRow.status === 'inactive' ? 'inactive' : 'active',
      is_active: memberRow.status === 'inactive' ? 0 : 1,
      created_at: memberRow.joining_date || new Date().toISOString(),
    };

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'MEMBER_PROFILE_PHOTO_UPDATED',
      entityType: memberRow ? 'members' : 'users',
      entityId: memberRow?.id || targetUser?.id || rawId,
      afterData: { hasPhoto: Boolean(candidatePhoto), storagePath: candidatePath },
      reason: 'Permanent member profile photo updated',
    });

    broadcastUpdate('members');
    res.json({ ok: true, profile: buildUserProfilePayload(responseUser, req.user!.role) });
  });

  // 5. Owner-Only Complete User Activity History (Logins + Audit Trail + Financial Entries)
  app.get('/api/owner/users/:userId/activity', requireAuth, requireOwner, (req, res) => {
    const rawId = String(req.params.userId || '').trim();
    const targetUser =
      (db.prepare(`SELECT * FROM users WHERE id = ?`).get(rawId) as any) ||
      (db.prepare(`SELECT * FROM users WHERE member_id = ?`).get(rawId) as any);

    if (!targetUser) {
      res.status(404).json({ error: 'User account not found in your committee.' });
      return;
    }

    const loginActivity = db
      .prepare(
        `SELECT * FROM login_activity
         WHERE user_id = ? OR LOWER(username) = LOWER(?)
         ORDER BY timestamp DESC LIMIT 50`
      )
      .all(targetUser.id, targetUser.username) as Array<any>;

    const auditLogs = targetUser.member_id
      ? (db
          .prepare(
            `SELECT * FROM audit_logs
             WHERE admin_id = ? OR entity_id = ? OR entity_id = ?
             ORDER BY timestamp DESC LIMIT 80`
          )
          .all(targetUser.id, targetUser.id, targetUser.member_id) as Array<any>)
      : (db
          .prepare(
            `SELECT * FROM audit_logs
             WHERE admin_id = ? OR entity_id = ?
             ORDER BY timestamp DESC LIMIT 80`
          )
          .all(targetUser.id, targetUser.id) as Array<any>);

    const createdTransactions = db
      .prepare(
        `SELECT id, txn_number, date, type, category, fund_id, amount, party_name, status, created_at
         FROM transactions
         WHERE created_by = ? OR (member_id IS NOT NULL AND member_id = ?)
         ORDER BY created_at DESC LIMIT 50`
      )
      .all(targetUser.id, targetUser.member_id || '') as Array<any>;

    res.json({
      user: {
        id: targetUser.id,
        username: targetUser.username,
        fullName: targetUser.full_name,
        role: targetUser.role,
        phone: targetUser.phone || '',
        accountStatus: targetUser.account_status || (targetUser.is_active ? 'active' : 'inactive'),
        createdAt: targetUser.created_at,
      },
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
      auditLogs: auditLogs.map((a) => ({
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
      recentTransactions: createdTransactions.map((t) => ({
        id: t.id,
        txnNumber: t.txn_number,
        date: t.date,
        type: t.type,
        category: t.category,
        fundId: t.fund_id,
        amount: Number(t.amount),
        partyName: t.party_name,
        status: t.status,
        createdAt: t.created_at,
      })),
    });
  });
}
