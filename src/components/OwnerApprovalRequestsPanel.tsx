import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Edit3,
  IndianRupee,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatINR } from '../i18n/translations';
import {
  isOwnerRole,
  type AuthUser,
  type Language,
  type NumeralSystem,
  type OwnerApprovalRequestRecord,
} from '../types';

interface OwnerApprovalRequestsPanelProps {
  user: AuthUser;
  lang: Language;
  numerals: NumeralSystem;
  onRefresh: () => Promise<void> | void;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
  compact?: boolean;
}

export const OwnerApprovalRequestsPanel: React.FC<OwnerApprovalRequestsPanelProps> = ({
  user,
  lang,
  numerals,
  onRefresh,
  onNotify,
  compact = false,
}) => {
  const isOwner = isOwnerRole(user.role);
  const [requests, setRequests] = useState<OwnerApprovalRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [decisionTarget, setDecisionTarget] = useState<{
    req: OwnerApprovalRequestRecord;
    decision: 'approve' | 'reject';
  } | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [busy, setBusy] = useState(false);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ requests: OwnerApprovalRequestRecord[]; pendingCount: number }>(
        '/api/approval-requests'
      );
      setRequests(Array.isArray(res.requests) ? res.requests : []);
    } catch {
      // Keep existing list on transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const pendingCount = useMemo(() => requests.filter((r) => r.status === 'pending').length, [requests]);

  const filtered = useMemo(() => {
    if (filter === 'all') return requests;
    return requests.filter((r) => r.status === filter);
  }, [requests, filter]);

  async function handleConfirmDecision(e: React.FormEvent) {
    e.preventDefault();
    if (!decisionTarget || !isOwner) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ ok: boolean; request: OwnerApprovalRequestRecord }>(
        `/api/approval-requests/${decisionTarget.req.id}/decision`,
        {
          method: 'POST',
          body: {
            decision: decisionTarget.decision,
            reviewNote: reviewNote.trim() || undefined,
          },
        }
      );
      setDecisionTarget(null);
      setReviewNote('');
      await loadRequests();
      await onRefresh();
      onNotify(
        decisionTarget.decision === 'approve'
          ? res.request?.appliedResult || 'Request approved and applied successfully.'
          : 'Request rejected. Existing member and fund records remain unchanged.',
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Failed to process approval decision.', 'error');
    } finally {
      setBusy(false);
    }
  }

  function renderTypeBadge(type: OwnerApprovalRequestRecord['requestType']) {
    if (type === 'member_amount_change') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[11px] font-bold">
          <IndianRupee className="w-3 h-3" />
          {lang === 'hi' ? 'राशि बदलाव अनुरोध' : 'Member Amount Change'}
        </span>
      );
    }
    if (type === 'member_edit') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-100 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 text-[11px] font-bold">
          <Edit3 className="w-3 h-3" />
          {lang === 'hi' ? 'सदस्य संपादन अनुरोध' : 'Member Edit Request'}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 text-[11px] font-bold">
        <Trash2 className="w-3 h-3" />
        {lang === 'hi' ? 'सदस्य हटाने का अनुरोध' : 'Member Delete Request'}
      </span>
    );
  }

  function renderProposedSummary(r: OwnerApprovalRequestRecord) {
    const p = r.proposedChanges || {};
    const b = r.beforeSnapshot || {};

    if (r.requestType === 'member_amount_change') {
      if (p.targetScope === 'monthly_plan') {
        return (
          <div className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900/60 rounded-lg p-2.5 border border-slate-200/80 dark:border-slate-800">
            <span className="font-semibold">Monthly Contribution Plan:</span>{' '}
            <span className="font-data line-through text-slate-400">
              {formatINR(Number(p.currentMonthlyAmount ?? b.monthlyAmount ?? 0), numerals)}
            </span>{' '}
            →{' '}
            <span className="font-data font-bold text-[#0B4F32] dark:text-emerald-400">
              {formatINR(Number(p.newMonthlyAmount || 0), numerals)}
            </span>
          </div>
        );
      }
      const isInc = p.adjustmentDirection !== 'decrease';
      return (
        <div className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900/60 rounded-lg p-2.5 border border-slate-200/80 dark:border-slate-800 space-y-1">
          <div>
            <span className="font-semibold">Deposited Amount Adjustment:</span>{' '}
            <span className={`font-data font-bold ${isInc ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
              {isInc ? '+' : '-'}
              {formatINR(Number(p.adjustmentAmount || 0), numerals)}
            </span>{' '}
            ({isInc ? 'Increase' : 'Decrease'}) · Fund: <strong>{p.fundName || p.fundId || 'General Fund'}</strong> ·{' '}
            {p.paymentMethod || 'Cash'}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-data">
            Current Paid: {formatINR(Number(p.currentTotalPaid ?? b.totalPaid ?? 0), numerals)} → Projected:{' '}
            <strong>{formatINR(Number(p.projectedTotalPaid ?? 0), numerals)}</strong>
          </div>
        </div>
      );
    }

    if (r.requestType === 'member_edit') {
      const entries = Object.entries(p);
      return (
        <div className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900/60 rounded-lg p-2.5 border border-slate-200/80 dark:border-slate-800 space-y-1">
          <div className="font-semibold text-[11px] uppercase tracking-wider text-slate-500">
            Requested Changes (Before → After)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {entries.map(([key, val]) => (
              <div key={key} className="text-[11px]">
                <span className="font-semibold capitalize">{key}:</span>{' '}
                <span className="text-slate-400 line-through">{String(b[key] ?? '—')}</span> →{' '}
                <span className="font-semibold text-[#0B4F32] dark:text-emerald-400">{String(val)}</span>
              </div>
            ))}
          </div>
        </div>
      );
    }

    return (
      <div className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50/70 dark:bg-rose-950/20 rounded-lg p-2.5 border border-rose-200 dark:border-rose-900/50">
        Requests removal/deactivation of <strong>{r.targetMemberName}</strong> ({r.targetMemberCode}). Existing payment
        history is automatically preserved if payments exist.
      </div>
    );
  }

  return (
    <section className="rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {lang === 'hi'
                ? 'Owner Approval Requests (एडमिन अनुमति अनुरोध)'
                : 'Owner Approval Requests (Admin → Owner)'}
            </h2>
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-amber-600 text-white text-[11px] font-bold font-data">
                {pendingCount} Pending
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {isOwner
              ? 'Review Admin requests to edit members, delete members, or adjust member amounts. Changes apply ONLY after your approval.'
              : 'Track your Member Edit, Delete, and Amount Change approval requests submitted to the Committee Owner.'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900">
            {(
              [
                ['pending', `Pending (${pendingCount})`],
                ['approved', 'Approved'],
                ['rejected', 'Rejected'],
                ['all', 'History'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold min-h-[34px] whitespace-nowrap ${
                  filter === k
                    ? 'bg-white dark:bg-[#192822] text-[#0B4F32] dark:text-emerald-300 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => void loadRequests()}
            className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {loading && requests.length === 0 ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading approval requests...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
          No {filter === 'all' ? '' : filter} Owner approval requests found.
        </div>
      ) : (
        <div className={`space-y-3 ${compact ? 'max-h-[420px] overflow-y-auto pr-1' : ''}`}>
          {filtered.map((r) => (
            <div
              key={r.id}
              className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1612]/60 space-y-2.5"
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    {renderTypeBadge(r.requestType)}
                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {r.targetMemberName}{' '}
                      <span className="text-xs font-mono text-slate-500">({r.targetMemberCode})</span>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                        r.status === 'approved'
                          ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                          : r.status === 'rejected'
                          ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                          : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
                    <Clock className="w-3 h-3" />
                    <span>
                      Requested by <strong>{r.requestedByName}</strong> · {new Date(r.createdAt).toLocaleString()}
                    </span>
                  </div>
                </div>

                {r.status === 'pending' && isOwner && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDecisionTarget({ req: r, decision: 'approve' });
                        setReviewNote('');
                      }}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#0B4F32] hover:bg-[#093F28] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Approve & Apply</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDecisionTarget({ req: r, decision: 'reject' });
                        setReviewNote('');
                      }}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                  </div>
                )}
              </div>

              {renderProposedSummary(r)}

              <div className="text-xs text-slate-700 dark:text-slate-300">
                <span className="font-semibold">Admin Reason:</span> {r.reason}
              </div>

              {r.status !== 'pending' && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
                  <div>
                    <strong>{r.status === 'approved' ? 'Approved' : 'Rejected'}</strong> by{' '}
                    <strong>{r.reviewedByName || 'Owner'}</strong>
                    {r.reviewedAt ? ` · ${new Date(r.reviewedAt).toLocaleString()}` : ''}
                  </div>
                  {r.appliedResult && <div className="text-emerald-700 dark:text-emerald-400">{r.appliedResult}</div>}
                  {r.reviewNote && <div>Owner Note: {r.reviewNote}</div>}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Owner Decision Confirmation Modal */}
      {decisionTarget && isOwner && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#121D18] border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {decisionTarget.decision === 'approve'
                ? 'Confirm Owner Approval & Apply Change'
                : 'Confirm Rejection'}
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {decisionTarget.decision === 'approve'
                ? `Approving will immediately apply the requested change for ${decisionTarget.req.targetMemberName} (${decisionTarget.req.targetMemberCode}) and record it in the permanent Audit Log.`
                : `Rejecting will keep all existing records for ${decisionTarget.req.targetMemberName} completely unchanged.`}
            </p>
            <form onSubmit={handleConfirmDecision} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Owner Review Note (optional)
                </label>
                <textarea
                  rows={2}
                  maxLength={500}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder="Optional remark for audit trail..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDecisionTarget(null)}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className={`min-h-[40px] px-4 py-2 rounded-xl text-white text-xs font-semibold disabled:opacity-60 ${
                    decisionTarget.decision === 'approve'
                      ? 'bg-[#0B4F32] hover:bg-[#093F28]'
                      : 'bg-rose-600 hover:bg-rose-700'
                  }`}
                >
                  {busy
                    ? 'Processing...'
                    : decisionTarget.decision === 'approve'
                    ? 'Approve & Apply Now'
                    : 'Confirm Reject'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
