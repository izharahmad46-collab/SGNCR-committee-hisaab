import type express from 'express';
import crypto from 'crypto';
import { addAuditLog, db, getActiveCommitteeId } from './db.ts';
import { getCommitteeById } from './committeeRegistry.ts';

function isAdminRole(role?: string | null): boolean {
  return (
    role === 'owner' ||
    role === 'admin_main' ||
    role === 'admin_secondary' ||
    role === 'committee_admin'
  );
}

function isSafePhotoUrl(url: string): boolean {
  const trimmed = String(url || '').trim();
  if (!trimmed) return true;
  if (trimmed.length > 500) return false;
  if (trimmed.startsWith('/api/uploads/') || trimmed.startsWith('/assets/')) return true;
  if (trimmed.startsWith('https://firebasestorage.googleapis.com/')) return true;
  return false;
}

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

export interface MeetingsRouteDeps {
  requireAuth: express.RequestHandler;
  broadcastUpdate: (entity: string, committeeId?: string) => void;
}

function mapMeetingRow(row: any) {
  return {
    id: String(row.id),
    committeeId: String(row.committee_id),
    village: String(row.village || ''),
    meetingDate: String(row.meeting_date),
    location: String(row.location),
    subject: String(row.subject),
    decisions: String(row.decisions || ''),
    resolutionsPassed: String(row.resolutions_passed || ''),
    rulesPassed: String(row.rules_passed || ''),
    nextMeetingDate: String(row.next_meeting_date || ''),
    details: String(row.details || ''),
    photoUrl: String(row.photo_url || ''),
    isImportant: Boolean(row.is_important),
    postedById: String(row.posted_by_id),
    postedByName: String(row.posted_by_name),
    postedByRole: String(row.posted_by_role || 'admin_main'),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function registerMeetingsRoutes(app: express.Express, deps: MeetingsRouteDeps): void {
  const { requireAuth, broadcastUpdate } = deps;

  // GET /api/meetings — Strictly scoped to the authenticated user's own committee & village
  app.get('/api/meetings', requireAuth, (req, res) => {
    const activeCommitteeId = getActiveCommitteeId();
    const committeeMeta = getCommitteeById(activeCommitteeId);
    const userId = String(req.user!.id);

    const rows = db
      .prepare(
        `SELECT * FROM committee_meetings
         WHERE committee_id = ?
         ORDER BY meeting_date DESC, created_at DESC`
      )
      .all(activeCommitteeId) as any[];

    const dismissedRows = db
      .prepare(`SELECT meeting_id FROM meeting_notice_dismissals WHERE user_id = ?`)
      .all(userId) as Array<{ meeting_id: string }>;

    const dismissedSet = new Set(dismissedRows.map((r) => String(r.meeting_id)));
    const meetings = rows.map(mapMeetingRow);
    const undismissedImportant = meetings.filter((m) => m.isImportant && !dismissedSet.has(m.id));

    res.json({
      committeeId: activeCommitteeId,
      committeeName: committeeMeta?.committeeName || '',
      village: committeeMeta?.village || '',
      meetings,
      dismissedMeetingIds: Array.from(dismissedSet),
      undismissedCount: undismissedImportant.length,
      latestMeetingId: meetings[0]?.id || null,
    });
  });

  // POST /api/meetings — Authorized Admin/Owner posts a new committee meeting & decisions
  app.post('/api/meetings', requireAuth, (req, res) => {
    if (!isAdminRole(req.user!.role)) {
      res.status(403).json({ error: 'Only authorized administrators can post committee meetings.' });
      return;
    }

    const activeCommitteeId = getActiveCommitteeId();
    const committeeMeta = getCommitteeById(activeCommitteeId);
    const body = req.body || {};

    const meetingDate = String(body.meetingDate || '').trim();
    const location = String(body.location || '').trim().slice(0, 200);
    const subject = String(body.subject || '').trim().slice(0, 240);
    const decisions = String(body.decisions || '').trim().slice(0, 4000);
    const resolutionsPassed = String(body.resolutionsPassed || '').trim().slice(0, 4000);
    const rulesPassed = String(body.rulesPassed || '').trim().slice(0, 4000);
    const nextMeetingDate = String(body.nextMeetingDate || '').trim();
    const details = String(body.details || '').trim().slice(0, 12000);
    const photoUrl = String(body.photoUrl || '').trim();
    const isImportant = body.isImportant !== false;
    const village = String(body.village || committeeMeta?.village || '').trim().slice(0, 160);

    if (!isValidIsoDate(meetingDate)) {
      res.status(400).json({ error: 'Valid meeting date (YYYY-MM-DD) is required.' });
      return;
    }
    if (location.length < 2) {
      res.status(400).json({ error: 'Meeting location is required (minimum 2 characters).' });
      return;
    }
    if (subject.length < 3) {
      res.status(400).json({ error: 'Meeting subject is required (minimum 3 characters).' });
      return;
    }
    if (nextMeetingDate && !isValidIsoDate(nextMeetingDate)) {
      res.status(400).json({ error: 'Next meeting date must be a valid YYYY-MM-DD date.' });
      return;
    }
    if (!isSafePhotoUrl(photoUrl)) {
      res.status(400).json({ error: 'Invalid meeting photo URL. Upload an image using the photo uploader.' });
      return;
    }

    const id = `mtg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO committee_meetings (
        id, committee_id, village, meeting_date, location, subject,
        decisions, resolutions_passed, rules_passed, next_meeting_date,
        details, photo_url, is_important, posted_by_id, posted_by_name,
        posted_by_role, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      activeCommitteeId,
      village,
      meetingDate,
      location,
      subject,
      decisions,
      resolutionsPassed,
      rulesPassed,
      nextMeetingDate,
      details,
      photoUrl,
      isImportant ? 1 : 0,
      req.user!.id,
      req.user!.fullName,
      req.user!.role,
      now,
      now
    );

    const createdRow = db.prepare(`SELECT * FROM committee_meetings WHERE id = ?`).get(id);
    const meeting = mapMeetingRow(createdRow);

    // Record in-app notification for all members of THIS committee only
    try {
      db.prepare(
        `INSERT INTO notifications (id, type, title, message, created_at, target_role, target_member_id, is_read)
         VALUES (?, 'meeting_notice', ?, ?, ?, 'all', NULL, 0)`
      ).run(
        `notif_${crypto.randomUUID()}`,
        `कमिटी बैठक एवं फैसले: ${subject}`.slice(0, 160),
        `दिनांक ${meetingDate} (${location}) — ${decisions || details || subject}`.slice(0, 500),
        now
      );
    } catch {
      // Non-blocking notification insert
    }

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'MEETING_CREATED',
      entityType: 'committee_meeting',
      entityId: id,
      afterData: {
        committeeId: activeCommitteeId,
        meetingDate,
        location,
        subject,
        isImportant,
      },
      reason: 'New committee meeting & decisions posted',
    });

    broadcastUpdate('meetings', activeCommitteeId);
    res.status(201).json({ ok: true, id, meeting });
  });

  // PUT /api/meetings/:id — Authorized Admin/Owner edits an existing meeting of their own committee
  app.put('/api/meetings/:id', requireAuth, (req, res) => {
    if (!isAdminRole(req.user!.role)) {
      res.status(403).json({ error: 'Only authorized administrators can edit committee meetings.' });
      return;
    }

    const activeCommitteeId = getActiveCommitteeId();
    const meetingId = String(req.params.id || '').trim();
    const existing = db
      .prepare(`SELECT * FROM committee_meetings WHERE id = ? AND committee_id = ?`)
      .get(meetingId, activeCommitteeId) as any;

    if (!existing) {
      res.status(404).json({ error: 'Meeting record not found in your committee.' });
      return;
    }

    const body = req.body || {};
    const meetingDate = String(body.meetingDate ?? existing.meeting_date).trim();
    const location = String(body.location ?? existing.location).trim().slice(0, 200);
    const subject = String(body.subject ?? existing.subject).trim().slice(0, 240);
    const decisions = String(body.decisions ?? existing.decisions).trim().slice(0, 4000);
    const resolutionsPassed = String(body.resolutionsPassed ?? existing.resolutions_passed).trim().slice(0, 4000);
    const rulesPassed = String(body.rulesPassed ?? existing.rules_passed).trim().slice(0, 4000);
    const nextMeetingDate = String(body.nextMeetingDate ?? existing.next_meeting_date).trim();
    const details = String(body.details ?? existing.details).trim().slice(0, 12000);
    const photoUrl = String(body.photoUrl ?? existing.photo_url).trim();
    const isImportant = body.isImportant !== undefined ? Boolean(body.isImportant) : Boolean(existing.is_important);
    const village = String(body.village ?? existing.village).trim().slice(0, 160);

    if (!isValidIsoDate(meetingDate)) {
      res.status(400).json({ error: 'Valid meeting date (YYYY-MM-DD) is required.' });
      return;
    }
    if (location.length < 2) {
      res.status(400).json({ error: 'Meeting location is required.' });
      return;
    }
    if (subject.length < 3) {
      res.status(400).json({ error: 'Meeting subject is required.' });
      return;
    }
    if (nextMeetingDate && !isValidIsoDate(nextMeetingDate)) {
      res.status(400).json({ error: 'Next meeting date must be YYYY-MM-DD.' });
      return;
    }
    if (!isSafePhotoUrl(photoUrl)) {
      res.status(400).json({ error: 'Invalid meeting photo URL.' });
      return;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE committee_meetings
       SET village = ?, meeting_date = ?, location = ?, subject = ?,
           decisions = ?, resolutions_passed = ?, rules_passed = ?,
           next_meeting_date = ?, details = ?, photo_url = ?,
           is_important = ?, updated_at = ?
       WHERE id = ? AND committee_id = ?`
    ).run(
      village,
      meetingDate,
      location,
      subject,
      decisions,
      resolutionsPassed,
      rulesPassed,
      nextMeetingDate,
      details,
      photoUrl,
      isImportant ? 1 : 0,
      now,
      meetingId,
      activeCommitteeId
    );

    const updatedRow = db.prepare(`SELECT * FROM committee_meetings WHERE id = ?`).get(meetingId);
    const meeting = mapMeetingRow(updatedRow);

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'MEETING_UPDATED',
      entityType: 'committee_meeting',
      entityId: meetingId,
      beforeData: { subject: existing.subject, meetingDate: existing.meeting_date },
      afterData: { subject, meetingDate, location, isImportant },
      reason: 'Committee meeting record updated',
    });

    broadcastUpdate('meetings', activeCommitteeId);
    res.json({ ok: true, id: meetingId, meeting });
  });

  // DELETE /api/meetings/:id — Authorized Admin/Owner deletes a meeting of their own committee
  app.delete('/api/meetings/:id', requireAuth, (req, res) => {
    if (!isAdminRole(req.user!.role)) {
      res.status(403).json({ error: 'Only authorized administrators can delete committee meetings.' });
      return;
    }

    const activeCommitteeId = getActiveCommitteeId();
    const meetingId = String(req.params.id || '').trim();
    const existing = db
      .prepare(`SELECT * FROM committee_meetings WHERE id = ? AND committee_id = ?`)
      .get(meetingId, activeCommitteeId) as any;

    if (!existing) {
      res.status(404).json({ error: 'Meeting record not found in your committee.' });
      return;
    }

    const runDelete = db.transaction(() => {
      db.prepare(`DELETE FROM meeting_notice_dismissals WHERE meeting_id = ?`).run(meetingId);
      db.prepare(`DELETE FROM committee_meetings WHERE id = ? AND committee_id = ?`).run(meetingId, activeCommitteeId);
    });
    runDelete();

    addAuditLog({
      adminId: req.user!.id,
      adminName: req.user!.fullName,
      action: 'MEETING_DELETED',
      entityType: 'committee_meeting',
      entityId: meetingId,
      beforeData: {
        committeeId: activeCommitteeId,
        meetingDate: existing.meeting_date,
        subject: existing.subject,
      },
      reason: 'Committee meeting deleted by authorized administrator',
    });

    broadcastUpdate('meetings', activeCommitteeId);
    res.json({ ok: true, deletedId: meetingId });
  });

  // POST /api/meetings/dismiss — Member hides/dismisses notices ONLY from their own Home Notice Board
  app.post('/api/meetings/dismiss', requireAuth, (req, res) => {
    const activeCommitteeId = getActiveCommitteeId();
    const userId = String(req.user!.id);
    const body = req.body || {};
    const dismissAll = Boolean(body.dismissAll);
    const requestedIds = Array.isArray(body.meetingIds)
      ? body.meetingIds.map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 200)
      : [];

    const now = new Date().toISOString();

    let targetIds: string[] = requestedIds;
    if (dismissAll) {
      const rows = db
        .prepare(`SELECT id FROM committee_meetings WHERE committee_id = ?`)
        .all(activeCommitteeId) as Array<{ id: string }>;
      targetIds = rows.map((r) => String(r.id));
    } else if (targetIds.length > 0) {
      // Only allow dismissing meetings that actually belong to this committee
      const validRows = db
        .prepare(`SELECT id FROM committee_meetings WHERE committee_id = ?`)
        .all(activeCommitteeId) as Array<{ id: string }>;
      const validSet = new Set(validRows.map((r) => String(r.id)));
      targetIds = targetIds.filter((id: string) => validSet.has(id));
    }

    const insertDismiss = db.prepare(
      `INSERT OR REPLACE INTO meeting_notice_dismissals (user_id, meeting_id, dismissed_at)
       VALUES (?, ?, ?)`
    );
    const runDismiss = db.transaction(() => {
      for (const mid of targetIds) {
        insertDismiss.run(userId, mid, now);
      }
    });
    runDismiss();

    const dismissedRows = db
      .prepare(`SELECT meeting_id FROM meeting_notice_dismissals WHERE user_id = ?`)
      .all(userId) as Array<{ meeting_id: string }>;

    res.json({
      ok: true,
      dismissedMeetingIds: dismissedRows.map((r) => String(r.meeting_id)),
    });
  });

  // POST /api/meetings/restore-notice — Member can optionally restore hidden notices back to Home Notice Board
  app.post('/api/meetings/restore-notice', requireAuth, (req, res) => {
    const userId = String(req.user!.id);
    const body = req.body || {};
    const meetingId = typeof body.meetingId === 'string' ? body.meetingId.trim() : '';

    if (meetingId) {
      db.prepare(`DELETE FROM meeting_notice_dismissals WHERE user_id = ? AND meeting_id = ?`).run(userId, meetingId);
    } else {
      db.prepare(`DELETE FROM meeting_notice_dismissals WHERE user_id = ?`).run(userId);
    }

    const dismissedRows = db
      .prepare(`SELECT meeting_id FROM meeting_notice_dismissals WHERE user_id = ?`)
      .all(userId) as Array<{ meeting_id: string }>;

    res.json({
      ok: true,
      dismissedMeetingIds: dismissedRows.map((r) => String(r.meeting_id)),
    });
  });
}
