import http from 'http';
import crypto from 'crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { addNotification, db, getAppSettings } from './db.ts';
import { getCommitteeById, resolveGlobalSession, runWithCommitteeDb } from './committeeRegistry.ts';

interface AuthedCallSocket {
  ws: WebSocket;
  committeeId: string;
  committeeName: string;
  userId: string;
  memberId: string | null;
  fullName: string;
  username: string;
  role: string;
  profilePhotoUrl: string;
  isAlive: boolean;
}

interface ActiveCallSession {
  callId: string;
  committeeId: string;
  committeeName: string;
  callType: 'in_app_audio' | 'in_app_video';
  callerUserId: string;
  callerMemberId: string | null;
  callerName: string;
  callerUsername: string;
  callerRole: string;
  callerPhotoUrl: string;
  calleeUserId: string;
  calleeMemberId: string | null;
  calleeName: string;
  calleeUsername: string;
  startedAtMs: number;
  answeredAtMs: number | null;
  ringTimer: ReturnType<typeof setTimeout> | null;
}

export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_STUN_SERVERS: IceServerEntry[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

/**
 * Builds WebRTC ICE server configuration strictly server-side so optional TURN
 * credentials never live in frontend source code.
 */
export function getIceServersConfig(): { iceServers: IceServerEntry[]; hasTurnServer: boolean } {
  const iceServers: IceServerEntry[] = [...DEFAULT_STUN_SERVERS];
  const rawTurnUrls = String(process.env.TURN_URLS || '').trim();
  const turnUsername = String(process.env.TURN_USERNAME || '').trim();
  const turnCredential = String(process.env.TURN_CREDENTIAL || '').trim();
  let hasTurnServer = false;

  if (rawTurnUrls) {
    const urls = rawTurnUrls
      .split(',')
      .map((u) => u.trim())
      .filter((u) => /^(turn|turns):/i.test(u));
    if (urls.length > 0) {
      const entry: IceServerEntry = { urls: urls.length === 1 ? urls[0] : urls };
      if (turnUsername) entry.username = turnUsername;
      if (turnCredential) entry.credential = turnCredential;
      iceServers.push(entry);
      hasTurnServer = true;
    }
  }

  return { iceServers, hasTurnServer };
}

// Strict committee-isolated room map: committeeId -> userId -> Set<AuthedCallSocket>
const committeeRooms = new Map<string, Map<string, Set<AuthedCallSocket>>>();
const activeCalls = new Map<string, ActiveCallSession>();

const RING_TIMEOUT_MS = 45_000;

export function getOnlineUserIds(committeeId: string): string[] {
  const room = committeeRooms.get(committeeId);
  if (!room) return [];
  const online: string[] = [];
  for (const [uid, sockets] of room.entries()) {
    if (sockets.size > 0) online.push(uid);
  }
  return online;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore transient write errors on closing sockets
    }
  }
}

function sendToUserInCommittee(
  committeeId: string,
  targetUserId: string,
  payload: Record<string, unknown>
): boolean {
  const room = committeeRooms.get(committeeId);
  if (!room) return false;
  const targets = room.get(targetUserId);
  if (!targets || targets.size === 0) return false;
  let delivered = false;
  for (const peer of targets) {
    if (peer.ws.readyState === WebSocket.OPEN) {
      sendJson(peer.ws, payload);
      delivered = true;
    }
  }
  return delivered;
}

function broadcastPresence(committeeId: string): void {
  const room = committeeRooms.get(committeeId);
  if (!room) return;
  const onlineUserIds = getOnlineUserIds(committeeId);
  const payload = { type: 'presence:update', onlineUserIds };
  for (const sockets of room.values()) {
    for (const sock of sockets) {
      sendJson(sock.ws, payload);
    }
  }
}

function clearSessionTimer(session: ActiveCallSession): void {
  if (session.ringTimer) {
    clearTimeout(session.ringTimer);
    session.ringTimer = null;
  }
}

function recordCallLogInTenant(
  committeeId: string,
  session: ActiveCallSession,
  status: 'initiated' | 'answered' | 'missed' | 'declined' | 'ended',
  endedAt?: string,
  durationSeconds?: number
): void {
  try {
    runWithCommitteeDb(committeeId, () => {
      const existing = db.prepare(`SELECT id FROM call_logs WHERE id = ?`).get(session.callId);
      if (!existing) {
        db.prepare(
          `INSERT INTO call_logs (
             id, call_type, caller_user_id, caller_name, callee_user_id, callee_name,
             status, started_at, ended_at, duration_seconds
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          session.callId,
          session.callType,
          session.callerUserId,
          session.callerName,
          session.calleeUserId,
          session.calleeName,
          status,
          new Date(session.startedAtMs).toISOString(),
          endedAt || null,
          Math.max(0, Math.round(durationSeconds || 0))
        );
      } else {
        db.prepare(
          `UPDATE call_logs
           SET status = ?, ended_at = COALESCE(?, ended_at), duration_seconds = ?
           WHERE id = ?`
        ).run(status, endedAt || null, Math.max(0, Math.round(durationSeconds || 0)), session.callId);
      }
    });
  } catch {
    // Non-fatal logging error
  }
}

function recordMissedCallNotification(committeeId: string, session: ActiveCallSession): void {
  try {
    runWithCommitteeDb(committeeId, () => {
      const callLabel = session.callType === 'in_app_video' ? 'Video Call' : 'Audio Call';
      addNotification({
        type: 'missed_call',
        title: `Missed ${callLabel} from ${session.callerName}`,
        message: `${session.callerName} (${session.callerUsername}) called you via ${callLabel} in ${session.committeeName}. Open Calling Hub to call back.`,
        targetRole: 'member',
        targetMemberId: session.calleeUserId,
      });
    });
  } catch {
    // Non-fatal notification write
  }
}

export function attachCallingSignalingServer(httpServer: http.Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

  // Handle ONLY /ws/calling upgrades so Vite or other paths are completely untouched
  httpServer.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', 'http://localhost');
    if (reqUrl.pathname !== '/ws/calling') {
      return;
    }

    const token = String(reqUrl.searchParams.get('token') || '').trim();
    if (!token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const globalSession = resolveGlobalSession(token);
    if (!globalSession) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    let authedUser: {
      id: string;
      memberId: string | null;
      fullName: string;
      username: string;
      role: string;
      profilePhotoUrl: string;
      committeeName: string;
    } | null = null;
    try {
      const committeeMeta = getCommitteeById(globalSession.committeeId);
      authedUser = runWithCommitteeDb(globalSession.committeeId, () => {
        const row = db
          .prepare(
            `SELECT u.id, u.member_id, u.full_name, u.username, u.role, u.is_active, u.account_status, u.profile_photo_url
             FROM sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token = ? AND s.expires_at > ?`
          )
          .get(token, new Date().toISOString()) as any;
        if (!row || !row.is_active || (row.account_status && row.account_status !== 'active')) {
          return null;
        }
        const settings = getAppSettings();
        return {
          id: String(row.id),
          memberId: row.member_id ? String(row.member_id) : null,
          fullName: String(row.full_name),
          username: String(row.username),
          role: String(row.role),
          profilePhotoUrl: String(row.profile_photo_url || ''),
          committeeName: String(settings.committeeName || committeeMeta?.committeeName || 'Committee'),
        };
      });
    } catch {
      authedUser = null;
    }

    if (!authedUser) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const committeeId = globalSession.committeeId;
    const userSnapshot = authedUser;

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, { committeeId, user: userSnapshot });
    });
  });

  wss.on(
    'connection',
    (
      ws: WebSocket,
      ctx: {
        committeeId: string;
        user: {
          id: string;
          memberId: string | null;
          fullName: string;
          username: string;
          role: string;
          profilePhotoUrl: string;
          committeeName: string;
        };
      }
    ) => {
      const client: AuthedCallSocket = {
        ws,
        committeeId: ctx.committeeId,
        committeeName: ctx.user.committeeName,
        userId: ctx.user.id,
        memberId: ctx.user.memberId,
        fullName: ctx.user.fullName,
        username: ctx.user.username,
        role: ctx.user.role,
        profilePhotoUrl: ctx.user.profilePhotoUrl,
        isAlive: true,
      };

      let room = committeeRooms.get(client.committeeId);
      if (!room) {
        room = new Map();
        committeeRooms.set(client.committeeId, room);
      }
      let userSockets = room.get(client.userId);
      if (!userSockets) {
        userSockets = new Set();
        room.set(client.userId, userSockets);
      }
      userSockets.add(client);

      sendJson(ws, {
        type: 'connected',
        committeeId: client.committeeId,
        committeeName: client.committeeName,
        userId: client.userId,
        onlineUserIds: getOnlineUserIds(client.committeeId),
      });
      broadcastPresence(client.committeeId);

      ws.on('pong', () => {
        client.isAlive = true;
      });

      ws.on('message', (raw) => {
        let msg: any;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          sendJson(ws, { type: 'call:error', error: 'Invalid signaling payload.' });
          return;
        }

        const msgType = String(msg?.type || '');
        if (msgType === 'ping') {
          sendJson(ws, { type: 'pong' });
          return;
        }

        // Reject any cross-committee payload tampering immediately
        if (msg?.committeeId && String(msg.committeeId).trim().toUpperCase() !== client.committeeId) {
          sendJson(ws, {
            type: 'call:error',
            callId: typeof msg.callId === 'string' ? msg.callId : null,
            code: 'CROSS_COMMITTEE_DENIED',
            error: 'Cross-committee calling is strictly prohibited.',
          });
          return;
        }

        if (msgType === 'call:offer') {
          const targetUserId = String(msg.targetUserId || '').trim();
          const callType: 'in_app_audio' | 'in_app_video' =
            msg.callType === 'in_app_video' ? 'in_app_video' : 'in_app_audio';
          const sdp = msg.sdp;

          if (!targetUserId || targetUserId === client.userId || !sdp) {
            sendJson(ws, { type: 'call:error', error: 'Invalid call target or WebRTC offer.' });
            return;
          }

          // Verify target user belongs strictly to the SAME committee & is active
          let targetUser: { id: string; memberId: string | null; fullName: string; username: string } | null = null;
          try {
            targetUser = runWithCommitteeDb(client.committeeId, () => {
              const row = db
                .prepare(`SELECT id, member_id, full_name, username, is_active, account_status FROM users WHERE id = ?`)
                .get(targetUserId) as any;
              if (!row || !row.is_active || (row.account_status && row.account_status !== 'active')) {
                return null;
              }
              return {
                id: String(row.id),
                memberId: row.member_id ? String(row.member_id) : null,
                fullName: String(row.full_name),
                username: String(row.username || ''),
              };
            });
          } catch {
            targetUser = null;
          }

          if (!targetUser) {
            sendJson(ws, {
              type: 'call:error',
              callId: typeof msg.callId === 'string' ? msg.callId : null,
              code: 'TARGET_NOT_IN_COMMITTEE',
              error: 'Target user does not exist in your committee or is inactive. Cross-committee calling is blocked.',
            });
            return;
          }

          const callId =
            typeof msg.callId === 'string' && /^call_[a-zA-Z0-9_-]{6,64}$/.test(msg.callId)
              ? msg.callId
              : `call_${crypto.randomBytes(8).toString('hex')}`;

          const session: ActiveCallSession = {
            callId,
            committeeId: client.committeeId,
            committeeName: client.committeeName,
            callType,
            callerUserId: client.userId,
            callerMemberId: client.memberId,
            callerName: client.fullName,
            callerUsername: client.username,
            callerRole: client.role,
            callerPhotoUrl: client.profilePhotoUrl,
            calleeUserId: targetUser.id,
            calleeMemberId: targetUser.memberId,
            calleeName: targetUser.fullName,
            calleeUsername: targetUser.username,
            startedAtMs: Date.now(),
            answeredAtMs: null,
            ringTimer: null,
          };
          activeCalls.set(callId, session);

          const delivered = sendToUserInCommittee(client.committeeId, targetUser.id, {
            type: 'call:incoming',
            callId,
            callType,
            committeeId: client.committeeId,
            committeeName: client.committeeName,
            fromUserId: client.userId,
            fromUsername: client.username,
            fromName: client.fullName,
            fromRole: client.role,
            fromPhotoUrl: client.profilePhotoUrl,
            sdp,
          });

          if (!delivered) {
            recordCallLogInTenant(client.committeeId, session, 'missed', new Date().toISOString(), 0);
            recordMissedCallNotification(client.committeeId, session);
            activeCalls.delete(callId);
            sendJson(ws, {
              type: 'call:unavailable',
              code: 'OFFLINE',
              callId,
              targetUserId: targetUser.id,
              error: `${targetUser.fullName} is currently offline in the app. A missed call alert has been saved, or you can use Direct Phone / WhatsApp Call.`,
            });
            return;
          }

          // Auto-timeout ringing calls after 45s -> mark missed & notify callee
          session.ringTimer = setTimeout(() => {
            const current = activeCalls.get(callId);
            if (!current || current.answeredAtMs !== null) return;
            const nowIso = new Date().toISOString();
            recordCallLogInTenant(current.committeeId, current, 'missed', nowIso, 0);
            recordMissedCallNotification(current.committeeId, current);
            sendToUserInCommittee(current.committeeId, current.callerUserId, {
              type: 'call:missed',
              callId,
              reason: `${current.calleeName} did not answer.`,
            });
            sendToUserInCommittee(current.committeeId, current.calleeUserId, {
              type: 'call:missed',
              callId,
              fromName: current.callerName,
              callType: current.callType,
              reason: `Missed ${current.callType === 'in_app_video' ? 'video' : 'audio'} call from ${current.callerName}.`,
            });
            activeCalls.delete(callId);
          }, RING_TIMEOUT_MS);

          recordCallLogInTenant(client.committeeId, session, 'initiated');
          sendJson(ws, {
            type: 'call:ringing',
            callId,
            targetUserId: targetUser.id,
            targetName: targetUser.fullName,
          });
          return;
        }

        if (msgType === 'call:answer') {
          const callId = String(msg.callId || '').trim();
          const sdp = msg.sdp;
          const session = activeCalls.get(callId);
          if (!session || session.committeeId !== client.committeeId) {
            sendJson(ws, { type: 'call:error', error: 'Call session not found in your committee.' });
            return;
          }
          if (session.calleeUserId !== client.userId) {
            sendJson(ws, { type: 'call:error', error: 'Only the called participant can answer.' });
            return;
          }
          clearSessionTimer(session);
          session.answeredAtMs = Date.now();
          recordCallLogInTenant(client.committeeId, session, 'answered');
          sendToUserInCommittee(client.committeeId, session.callerUserId, {
            type: 'call:answered',
            callId,
            fromUserId: client.userId,
            fromName: client.fullName,
            fromPhotoUrl: client.profilePhotoUrl,
            sdp,
          });
          return;
        }

        if (msgType === 'call:renegotiate') {
          // Used for WebRTC ICE restart / network recovery on weak mobile internet
          const callId = String(msg.callId || '').trim();
          const sdp = msg.sdp;
          const session = activeCalls.get(callId);
          if (!session || session.committeeId !== client.committeeId || !sdp) return;
          if (client.userId !== session.callerUserId && client.userId !== session.calleeUserId) return;
          const peerId = client.userId === session.callerUserId ? session.calleeUserId : session.callerUserId;
          sendToUserInCommittee(client.committeeId, peerId, {
            type: 'call:renegotiate',
            callId,
            fromUserId: client.userId,
            sdp,
          });
          return;
        }

        if (msgType === 'call:renegotiate_answer') {
          const callId = String(msg.callId || '').trim();
          const sdp = msg.sdp;
          const session = activeCalls.get(callId);
          if (!session || session.committeeId !== client.committeeId || !sdp) return;
          if (client.userId !== session.callerUserId && client.userId !== session.calleeUserId) return;
          const peerId = client.userId === session.callerUserId ? session.calleeUserId : session.callerUserId;
          sendToUserInCommittee(client.committeeId, peerId, {
            type: 'call:renegotiate_answer',
            callId,
            fromUserId: client.userId,
            sdp,
          });
          return;
        }

        if (msgType === 'call:ice') {
          const callId = String(msg.callId || '').trim();
          const candidate = msg.candidate;
          const session = activeCalls.get(callId);
          if (!session || session.committeeId !== client.committeeId || !candidate) return;
          if (client.userId !== session.callerUserId && client.userId !== session.calleeUserId) return;
          const peerId = client.userId === session.callerUserId ? session.calleeUserId : session.callerUserId;
          sendToUserInCommittee(client.committeeId, peerId, {
            type: 'call:ice',
            callId,
            fromUserId: client.userId,
            candidate,
          });
          return;
        }

        if (msgType === 'call:decline') {
          const callId = String(msg.callId || '').trim();
          const session = activeCalls.get(callId);
          if (!session || session.committeeId !== client.committeeId) return;
          if (client.userId !== session.calleeUserId && client.userId !== session.callerUserId) return;
          clearSessionTimer(session);
          recordCallLogInTenant(client.committeeId, session, 'declined', new Date().toISOString(), 0);
          const peerId = client.userId === session.callerUserId ? session.calleeUserId : session.callerUserId;
          sendToUserInCommittee(client.committeeId, peerId, {
            type: 'call:declined',
            callId,
            fromUserId: client.userId,
            reason: String(msg.reason || 'Call declined'),
          });
          activeCalls.delete(callId);
          return;
        }

        if (msgType === 'call:hangup') {
          const callId = String(msg.callId || '').trim();
          const session = activeCalls.get(callId);
          if (!session || session.committeeId !== client.committeeId) return;
          if (client.userId !== session.callerUserId && client.userId !== session.calleeUserId) return;
          clearSessionTimer(session);
          const nowMs = Date.now();
          const durationSeconds = session.answeredAtMs
            ? Math.max(1, Math.round((nowMs - session.answeredAtMs) / 1000))
            : 0;
          const finalStatus = session.answeredAtMs ? 'ended' : 'missed';
          recordCallLogInTenant(client.committeeId, session, finalStatus, new Date(nowMs).toISOString(), durationSeconds);
          if (finalStatus === 'missed') {
            recordMissedCallNotification(client.committeeId, session);
          }
          const peerId = client.userId === session.callerUserId ? session.calleeUserId : session.callerUserId;
          sendToUserInCommittee(client.committeeId, peerId, {
            type: 'call:ended',
            callId,
            fromUserId: client.userId,
            durationSeconds,
            finalStatus,
          });
          activeCalls.delete(callId);
          return;
        }
      });

      ws.on('close', () => {
        const curRoom = committeeRooms.get(client.committeeId);
        if (curRoom) {
          const set = curRoom.get(client.userId);
          if (set) {
            set.delete(client);
            if (set.size === 0) curRoom.delete(client.userId);
          }
          if (curRoom.size === 0) committeeRooms.delete(client.committeeId);
        }

        // Cleanly end any active call involving this disconnected user if they have no other open sockets
        if (!getOnlineUserIds(client.committeeId).includes(client.userId)) {
          for (const [callId, session] of activeCalls.entries()) {
            if (
              session.committeeId === client.committeeId &&
              (session.callerUserId === client.userId || session.calleeUserId === client.userId)
            ) {
              clearSessionTimer(session);
              const nowMs = Date.now();
              const durationSeconds = session.answeredAtMs
                ? Math.max(1, Math.round((nowMs - session.answeredAtMs) / 1000))
                : 0;
              const finalStatus = session.answeredAtMs ? 'ended' : 'missed';
              recordCallLogInTenant(
                client.committeeId,
                session,
                finalStatus,
                new Date(nowMs).toISOString(),
                durationSeconds
              );
              if (finalStatus === 'missed') {
                recordMissedCallNotification(client.committeeId, session);
              }
              const peerId = client.userId === session.callerUserId ? session.calleeUserId : session.callerUserId;
              sendToUserInCommittee(client.committeeId, peerId, {
                type: 'call:ended',
                callId,
                fromUserId: client.userId,
                durationSeconds,
                reason: 'Participant disconnected',
              });
              activeCalls.delete(callId);
            }
          }
        }

        broadcastPresence(client.committeeId);
      });
    }
  );

  // Heartbeat keeps dead mobile sockets cleaned up automatically
  const heartbeat = setInterval(() => {
    for (const room of committeeRooms.values()) {
      for (const sockets of room.values()) {
        for (const sock of sockets) {
          if (!sock.isAlive) {
            sock.ws.terminate();
            continue;
          }
          sock.isAlive = false;
          try {
            sock.ws.ping();
          } catch {
            // ignore
          }
        }
      }
    }
  }, 30_000);

  wss.on('close', () => clearInterval(heartbeat));
  return wss;
}
