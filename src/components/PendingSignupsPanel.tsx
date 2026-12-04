import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  MapPin,
  Phone,
  RefreshCw,
  UserCheck,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { MemberSignupRequest } from '../types';

interface PendingSignupsPanelProps {
  defaultMonthlyAmount?: number;
  onApproved: () => void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export const PendingSignupsPanel: React.FC<PendingSignupsPanelProps> = ({
  defaultMonthlyAmount = 500,
  onApproved,
  onNotify,
}) => {
  const [requests, setRequests] = useState<MemberSignupRequest[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'pending' | 'all'>('pending');

  // Inline Approve modal
  const [approvingReq, setApprovingReq] = useState<MemberSignupRequest | null>(null);
  const [monthlyInput, setMonthlyInput] = useState(String(defaultMonthlyAmount));
  const [customCodeInput, setCustomCodeInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Reject modal
  const [rejectingReq, setRejectingReq] = useState<MemberSignupRequest | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const loadRequests = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ requests: MemberSignupRequest[]; pendingCount: number }>(
        '/api/member-signups'
      );
      setRequests(res.requests || []);
      setPendingCount(res.pendingCount || 0);
    } catch {
      // Silently ignore if user lacks permission
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  async function handleConfirmApprove(e: React.FormEvent) {
    e.preventDefault();
    if (!approvingReq) return;
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; memberCode: string }>(
        `/api/member-signups/${encodeURIComponent(approvingReq.id)}/approve`,
        {
          method: 'POST',
          body: {
            monthlyAmount: Number(monthlyInput) || defaultMonthlyAmount,
            memberCode: customCodeInput.trim() ? customCodeInput.trim().toUpperCase() : undefined,
          },
        }
      );
      onNotify(`Approved ${approvingReq.fullName} — Assigned Member ID: ${res.memberCode}`, 'success');
      setApprovingReq(null);
      setCustomCodeInput('');
      await loadRequests();
      onApproved();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to approve signup request.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmReject(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectingReq) return;
    setSubmitting(true);
    try {
      await apiRequest(`/api/member-signups/${encodeURIComponent(rejectingReq.id)}/reject`, {
        method: 'POST',
        body: { reason: rejectReason.trim() || 'Not verified as a member of this committee.' },
      });
      onNotify(`Declined signup request from ${rejectingReq.fullName}.`, 'success');
      setRejectingReq(null);
      setRejectReason('');
      await loadRequests();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to reject signup request.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  const visibleRequests =
    statusFilter === 'pending' ? requests.filter((r) => r.status === 'pending') : requests;

  if (!loading && requests.length === 0) {
    return null;
  }

  return (
    <section className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-white dark:bg-slate-900 overflow-hidden">
      <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-amber-50/50 dark:bg-amber-950/20">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0">
            <UserPlus className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              Member Self-Signup Requests
              {pendingCount > 0 && (
                <span className="text-xs font-semibold tabular-nums text-amber-800 dark:text-amber-300">
                  ({pendingCount} pending)
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Approve verified village members to auto-generate their Member ID &amp; activate login.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setStatusFilter('pending')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                statusFilter === 'pending'
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Pending ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                statusFilter === 'all'
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              All ({requests.length})
            </button>
          </div>
          <button
            type="button"
            onClick={loadRequests}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            title="Refresh signup requests"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
          Loading member signup requests...
        </div>
      ) : visibleRequests.length === 0 ? (
        <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
          No pending member signup requests right now.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 dark:divide-slate-800">
          {visibleRequests.map((req) => (
            <div
              key={req.id}
              className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="text-sm font-bold text-slate-900 dark:text-white">{req.fullName}</span>
                  {req.fatherName && (
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      S/o {req.fatherName}
                    </span>
                  )}
                  {req.status === 'pending' ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400">
                      <Clock className="w-3.5 h-3.5" /> Pending
                    </span>
                  ) : req.status === 'approved' ? (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Approved ({req.assignedMemberCode})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400">
                      <XCircle className="w-3.5 h-3.5" /> Declined
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    {req.mobile}
                  </span>
                  {req.village && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-slate-400" />
                      {req.village}
                    </span>
                  )}
                  <span className="text-slate-400">
                    Applied {new Date(req.createdAt).toLocaleDateString()}
                  </span>
                </div>

                {req.address && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{req.address}</p>
                )}
                {req.status === 'rejected' && req.rejectionReason && (
                  <p className="text-xs text-red-600 dark:text-red-400">Reason: {req.rejectionReason}</p>
                )}
              </div>

              {req.status === 'pending' && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setApprovingReq(req);
                      setMonthlyInput(String(defaultMonthlyAmount));
                      setCustomCodeInput('');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRejectingReq(req);
                      setRejectReason('');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-semibold"
                  >
                    Decline
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Approve Modal */}
      {approvingReq && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-slate-900 dark:text-white">
                Approve Member Signup
              </h4>
              <button
                type="button"
                onClick={() => setApprovingReq(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-xs space-y-1">
              <p className="font-bold text-slate-900 dark:text-white">{approvingReq.fullName}</p>
              <p className="text-slate-600 dark:text-slate-400">
                Mobile: <span className="font-mono">{approvingReq.mobile}</span>
                {approvingReq.village ? ` • ${approvingReq.village}` : ''}
              </p>
            </div>

            <form onSubmit={handleConfirmApprove} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Monthly Contribution Amount (₹)
                </label>
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  value={monthlyInput}
                  onChange={(e) => setMonthlyInput(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Custom Member ID (Optional — leave blank to auto-assign M001, M002...)
                </label>
                <input
                  type="text"
                  value={customCodeInput}
                  onChange={(e) => setCustomCodeInput(e.target.value.toUpperCase())}
                  placeholder="Auto-generated (e.g. M001)"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono uppercase text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setApprovingReq(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold"
                >
                  {submitting ? 'Approving...' : 'Confirm & Activate Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectingReq && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-base font-bold text-slate-900 dark:text-white">
                Decline Signup Request
              </h4>
              <button
                type="button"
                onClick={() => setRejectingReq(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Provide a clear reason for declining <span className="font-semibold text-slate-900 dark:text-white">{rejectingReq.fullName}</span>.
            </p>
            <form onSubmit={handleConfirmReject} className="space-y-3">
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. Mobile number could not be verified with village register."
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                required
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectingReq(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-semibold"
                >
                  {submitting ? 'Declining...' : 'Decline Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
