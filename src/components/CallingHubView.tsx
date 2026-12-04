import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Clock,
  History,
  Lock,
  MessageCircle,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  Search,
  Shield,
  Users,
  Video,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { callingClient, type InAppCallType } from '../lib/callingClient';
import { syncCallLogToFirestore } from '../lib/firestoreSync';
import type { AuthUser, CallingDirectoryContact, CallLogRecord } from '../types';

interface CallingHubViewProps {
  user: AuthUser;
  committeeId: string;
  committeeName?: string;
  onlineUserIds: string[];
  wsConnected: boolean;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '0s';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m === 0) return `${s}s`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function formatRoleLabel(role: string): string {
  if (role === 'owner') return 'Owner';
  if (role === 'admin_main') return 'Primary Admin';
  if (role === 'admin_secondary') return 'Secondary Admin';
  if (role === 'committee_admin') return 'Committee Admin';
  return 'Member';
}

export const CallingHubView: React.FC<CallingHubViewProps> = ({
  user,
  committeeId,
  committeeName,
  onlineUserIds,
  wsConnected,
  onNotify,
}) => {
  const [contacts, setContacts] = useState<CallingDirectoryContact[]>([]);
  const [logs, setLogs] = useState<CallLogRecord[]>([]);
  const [canViewCommitteeActivity, setCanViewCommitteeActivity] = useState(
    user.role === 'owner' || user.role === 'admin_main'
  );
  const [historyScope, setHistoryScope] = useState<'mine' | 'committee'>('mine');
  const [historyFilter, setHistoryFilter] = useState<
    'all' | 'incoming' | 'outgoing' | 'missed' | 'declined'
  >('all');
  const [missedCallsCount, setMissedCallsCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'admins' | 'members' | 'online'>('all');
  const [activeSubTab, setActiveSubTab] = useState<'directory' | 'history'>('directory');
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });

  const loadCallingData = useCallback(async () => {
    setLoading(true);
    try {
      const [dirRes, logRes] = await Promise.all([
        apiRequest<{ contacts: CallingDirectoryContact[] }>('/api/calling/directory'),
        apiRequest<{
          logs: CallLogRecord[];
          canViewCommitteeActivity?: boolean;
          missedCallsCount?: number;
        }>(`/api/calling/logs?scope=${historyScope}`),
      ]);
      setContacts(dirRes.contacts || []);
      setLogs(logRes.logs || []);
      if (typeof logRes.canViewCommitteeActivity === 'boolean') {
        setCanViewCommitteeActivity(logRes.canViewCommitteeActivity);
      }
      setMissedCallsCount(Number(logRes.missedCallsCount || 0));
    } catch (err: any) {
      onNotify(err?.message || 'Unable to load Committee Calling Hub.', 'error');
    } finally {
      setLoading(false);
    }
  }, [historyScope, onNotify]);

  useEffect(() => {
    void loadCallingData();
  }, [loadCallingData]);

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);

  const mergedContacts = useMemo(() => {
    return contacts
      .filter((c) => !c.isSelf)
      .map((c) => ({
        ...c,
        isOnline: c.isOnline || onlineSet.has(c.id),
      }));
  }, [contacts, onlineSet]);

  const contactById = useMemo(() => {
    const map = new Map<string, CallingDirectoryContact>();
    for (const c of mergedContacts) {
      map.set(c.id, c);
    }
    return map;
  }, [mergedContacts]);

  const filteredContacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mergedContacts.filter((c) => {
      if (roleFilter === 'admins' && c.role === 'member') return false;
      if (roleFilter === 'members' && c.role !== 'member') return false;
      if (roleFilter === 'online' && !c.isOnline) return false;
      if (
        q &&
        !(
          c.fullName.toLowerCase().includes(q) ||
          c.username.toLowerCase().includes(q) ||
          (c.memberCode || '').toLowerCase().includes(q) ||
          c.village.toLowerCase().includes(q)
        )
      ) {
        return false;
      }
      return true;
    });
  }, [mergedContacts, roleFilter, search]);

  const filteredLogs = useMemo(() => {
    return logs.filter((l) => {
      if (historyFilter === 'incoming') return l.direction === 'incoming';
      if (historyFilter === 'outgoing') return l.direction === 'outgoing';
      if (historyFilter === 'missed') return l.status === 'missed';
      if (historyFilter === 'declined') return l.status === 'declined';
      return true;
    });
  }, [logs, historyFilter]);

  const onlineOthersCount = useMemo(
    () => mergedContacts.filter((c) => c.isOnline).length,
    [mergedContacts]
  );

  async function handleEnableCallAlerts() {
    const res = await callingClient.requestNotificationPermission();
    setNotifPermission(res);
    if (res === 'granted') {
      onNotify('Incoming call browser alerts enabled.', 'success');
    } else if (res === 'denied') {
      onNotify('Browser notifications are blocked. Enable them in browser settings to receive background call alerts.', 'error');
    }
  }

  async function handleStartInAppCall(contact: CallingDirectoryContact, callType: InAppCallType) {
    await callingClient.startOutgoingCall({
      targetUserId: contact.id,
      targetName: contact.fullName,
      targetUsername: contact.username,
      targetRole: contact.role,
      targetPhotoUrl: contact.profilePhotoUrl || '',
      targetPhoneCallable: contact.phoneCallable,
      committeeId: contact.committeeId || committeeId,
      committeeName: contact.committeeName || committeeName || '',
      callType,
    });
  }

  async function logExternalCall(contact: CallingDirectoryContact, callType: 'phone' | 'whatsapp') {
    try {
      const res = await apiRequest<{ ok: boolean; id: string }>('/api/calling/logs', {
        method: 'POST',
        body: {
          calleeUserId: contact.id,
          callType,
        },
      });
      syncCallLogToFirestore({
        id: res.id,
        committeeId,
        callType: callType === 'phone' ? 'direct_phone' : 'whatsapp',
        callerName: user.fullName,
        calleeUserId: contact.id,
        calleeName: contact.fullName,
        calleePhoneMasked: contact.phoneDisplay,
        status: 'initiated',
        startedAt: new Date().toISOString(),
      }).catch(() => {});
      void loadCallingData();
    } catch {
      // Non-blocking audit log
    }
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <PhoneCall className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
            Committee Audio &amp; Video Calling
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Real-time WebRTC Internet Audio &amp; Video calling strictly inside{' '}
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              {committeeName || committeeId}
            </span>
            . Cross-committee calling is blocked.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {notifPermission === 'default' && (
            <button
              type="button"
              onClick={() => void handleEnableCallAlerts()}
              className="px-3 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
            >
              <Bell className="w-3.5 h-3.5" />
              Enable Call Alerts
            </button>
          )}

          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 text-xs">
            <button
              type="button"
              onClick={() => setActiveSubTab('directory')}
              className={`px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 transition-colors ${
                activeSubTab === 'directory'
                  ? 'bg-emerald-700 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Directory ({mergedContacts.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveSubTab('history')}
              className={`px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 transition-colors ${
                activeSubTab === 'history'
                  ? 'bg-emerald-700 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Call History ({logs.length})
              {missedCallsCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.5 rounded-md bg-red-600 text-white text-[10px] font-bold tabular-nums">
                  {missedCallsCount}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadCallingData()}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            title="Refresh directory & call logs"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Quick Presence Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Online Now (In-App)</p>
          <p className="text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
            {onlineOthersCount}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-emerald-500' : 'bg-amber-500'}`}
            />
            {wsConnected ? 'WebRTC Audio & Video Ready' : 'Reconnecting signaling...'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Committee Contacts</p>
          <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">
            {mergedContacts.length}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Committee ID: <span className="font-mono">{committeeId}</span>
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            {historyScope === 'committee' ? 'Committee Calls' : 'Your Call History'}
          </p>
          <div className="flex items-baseline gap-2.5 mt-1">
            <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
              {logs.length}
            </p>
            {missedCallsCount > 0 && (
              <span className="text-xs font-semibold text-red-600 dark:text-red-400 tabular-nums">
                {missedCallsCount} missed
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1">
            <Shield className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
            Private per-user history &amp; committee isolation
          </p>
        </div>
      </div>

      {activeSubTab === 'directory' ? (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search member name, User ID, or village..."
                className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-1 text-xs">
              {(
                [
                  ['all', 'All'],
                  ['online', 'Online'],
                  ['admins', 'Owner & Admins'],
                  ['members', 'Members'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRoleFilter(key)}
                  className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                    roleFilter === key
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              Loading committee calling directory...
            </div>
          ) : filteredContacts.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Users className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                No contacts match your current filter
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Active Owner, Admins, and approved Members inside {committeeId} appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredContacts.map((c) => {
                const digits = c.phoneCallable.replace(/\D/g, '');
                const waNumber = digits.length === 10 ? `91${digits}` : digits;
                const canExternalCall = !c.phoneMasked && digits.length >= 10;

                return (
                  <div
                    key={c.id}
                    className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="relative w-11 h-11 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden flex items-center justify-center font-bold text-sm text-slate-700 dark:text-slate-200 shrink-0">
                        {c.profilePhotoUrl ? (
                          <img
                            src={c.profilePhotoUrl}
                            alt={c.fullName}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          c.fullName.slice(0, 1).toUpperCase()
                        )}
                        <span
                          className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-white dark:border-slate-900 ${
                            c.isOnline ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                          }`}
                          title={c.isOnline ? 'Online in app' : 'Offline in app'}
                        />
                      </div>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                            {c.fullName}
                          </span>
                          <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                            {formatRoleLabel(c.role)}
                          </span>
                          <span className="text-xs font-mono text-slate-400">@{c.username}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          <span className={c.isOnline ? 'text-emerald-600 dark:text-emerald-400 font-medium' : ''}>
                            {c.isOnline ? 'Online now' : 'Offline in app'}
                          </span>
                          {c.village && <span>{c.village}</span>}
                          {c.phoneDisplay && (
                            <span className="font-mono">
                              {c.phoneDisplay}
                              {c.phoneMasked ? ' (Protected)' : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleStartInAppCall(c, 'in_app_audio')}
                        className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                        title="In-App Internet Audio Call"
                      >
                        <PhoneCall className="w-3.5 h-3.5" />
                        Audio Call
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleStartInAppCall(c, 'in_app_video')}
                        className="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 text-xs font-semibold inline-flex items-center gap-1.5"
                        title="In-App Internet Video Call"
                      >
                        <Video className="w-3.5 h-3.5" />
                        Video Call
                      </button>

                      {canExternalCall && (
                        <>
                          <a
                            href={`tel:${c.phoneCallable}`}
                            onClick={() => void logExternalCall(c, 'phone')}
                            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-1.5"
                            title="Direct Phone Call"
                          >
                            <Phone className="w-3.5 h-3.5" />
                            Phone
                          </a>

                          <a
                            href={`https://wa.me/${waNumber}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => void logExternalCall(c, 'whatsapp')}
                            className="px-3 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 text-xs font-semibold inline-flex items-center gap-1.5"
                            title="WhatsApp Call / Message"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            WhatsApp
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {/* History Controls Bar */}
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              {canViewCommitteeActivity ? (
                <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setHistoryScope('mine')}
                    className={`px-3 py-1 rounded-lg font-semibold transition-colors ${
                      historyScope === 'mine'
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    My Call History
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryScope('committee')}
                    className={`px-3 py-1 rounded-lg font-semibold transition-colors ${
                      historyScope === 'committee'
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Committee Activity (Owner)
                  </button>
                </div>
              ) : (
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  Private Call History (Visible only to you &amp; Committee Owner)
                </div>
              )}
            </div>

            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-1 text-xs flex-wrap">
              {(
                [
                  ['all', 'All'],
                  ['incoming', 'Incoming'],
                  ['outgoing', 'Outgoing'],
                  ['missed', 'Missed'],
                  ['declined', 'Rejected'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setHistoryFilter(key)}
                  className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                    historyFilter === key
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
              Loading call history...
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Clock className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                No call records found
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Incoming, outgoing, missed, and rejected Audio/Video calls appear here with date, time, and duration.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredLogs.map((l) => {
                const isIncoming = l.direction === 'incoming';
                const isOutgoing = l.direction === 'outgoing';
                const isMissed = l.status === 'missed';
                const isDeclined = l.status === 'declined';

                const peerUserId = isIncoming ? l.callerUserId : l.calleeUserId;
                const peerName = isIncoming ? l.callerName : l.calleeName;
                const peerUsername = isIncoming ? l.callerUsername : l.calleeUsername;
                const peerPhoto = isIncoming ? l.callerPhotoUrl : l.calleePhotoUrl;
                const linkedContact = peerUserId ? contactById.get(peerUserId) : undefined;

                const startedDate = new Date(l.startedAt);
                const dateStr = startedDate.toLocaleDateString('en-IN', {
                  day: '2-digit',
                  month: 'short',
                  year: 'numeric',
                });
                const timeStr = startedDate.toLocaleTimeString('en-IN', {
                  hour: '2-digit',
                  minute: '2-digit',
                });

                const directionLabel = isMissed
                  ? isIncoming
                    ? 'Missed Incoming'
                    : 'Unanswered Outgoing'
                  : isDeclined
                  ? 'Rejected'
                  : isIncoming
                  ? 'Incoming'
                  : isOutgoing
                  ? 'Outgoing'
                  : `${l.callerName} → ${l.calleeName}`;

                return (
                  <div
                    key={l.id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden flex items-center justify-center text-sm font-bold text-slate-700 dark:text-slate-200 shrink-0">
                        {peerPhoto ? (
                          <img
                            src={peerPhoto}
                            alt={peerName}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          (peerName || 'C').slice(0, 1).toUpperCase()
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                            {historyScope === 'committee'
                              ? `${l.callerName} → ${l.calleeName}`
                              : peerName}
                          </span>
                          {peerUsername && historyScope === 'mine' && (
                            <span className="text-xs font-mono text-slate-400">@{peerUsername}</span>
                          )}
                          <span className="text-xs font-medium text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                            {l.callType === 'in_app_video' ? (
                              <>
                                <Video className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                Video
                              </>
                            ) : l.callType === 'in_app_audio' ? (
                              <>
                                <PhoneCall className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                Audio
                              </>
                            ) : l.callType === 'whatsapp' ? (
                              'WhatsApp'
                            ) : (
                              'Direct Phone'
                            )}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs mt-0.5">
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              isMissed
                                ? 'text-red-600 dark:text-red-400'
                                : isDeclined
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {isMissed ? (
                              <PhoneMissed className="w-3.5 h-3.5" />
                            ) : isDeclined ? (
                              <PhoneOff className="w-3.5 h-3.5" />
                            ) : isIncoming ? (
                              <PhoneIncoming className="w-3.5 h-3.5" />
                            ) : (
                              <PhoneOutgoing className="w-3.5 h-3.5" />
                            )}
                            {directionLabel}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                            {dateStr} • {timeStr}
                          </span>
                          <span className="text-slate-600 dark:text-slate-300 tabular-nums font-medium">
                            Duration: {formatDuration(l.durationSeconds)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {linkedContact && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleStartInAppCall(linkedContact, 'in_app_audio')}
                          className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/60"
                          title={`Audio Call ${linkedContact.fullName}`}
                          aria-label={`Audio Call ${linkedContact.fullName}`}
                        >
                          <PhoneCall className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleStartInAppCall(linkedContact, 'in_app_video')}
                          className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                          title={`Video Call ${linkedContact.fullName}`}
                          aria-label={`Video Call ${linkedContact.fullName}`}
                        >
                          <Video className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
