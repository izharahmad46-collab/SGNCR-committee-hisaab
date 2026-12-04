import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  HeartHandshake,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { syncMarriageFundEntryToFirestore } from '../lib/firestoreSync';
import { formatINR } from '../i18n/translations';
import {
  isAdminRole,
  isOwnerRole,
  type AuthUser,
  type Language,
  type MarriageFundEntry,
  type MarriageFundSummary,
  type MemberSummary,
  type NumeralSystem,
} from '../types';

interface MarriageFundViewProps {
  user: AuthUser;
  committeeName: string;
  committeeId: string;
  lang: Language;
  numerals: NumeralSystem;
  members: MemberSummary[];
  onNotify: (msg: string, type?: 'success' | 'error') => void;
}

export const MarriageFundView: React.FC<MarriageFundViewProps> = ({
  user,
  committeeName,
  committeeId,
  numerals,
  members,
  onNotify,
}) => {
  const isOwner = isOwnerRole(user.role);
  const canManage = isOwner || (isAdminRole(user.role) && Boolean(user.permissions?.canManageAccounting));
  const canApprove = isOwner || (isAdminRole(user.role) && Boolean(user.permissions?.canApproveTransactions));

  const [summary, setSummary] = useState<MarriageFundSummary>({
    totalCollected: 0,
    totalDisbursed: 0,
    availableBalance: 0,
    pendingPayoutAmount: 0,
    collectionCount: 0,
    payoutCount: 0,
    pendingApprovalsCount: 0,
  });
  const [entries, setEntries] = useState<MarriageFundEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'collection' | 'payout' | 'pending'>('all');

  // Collection modal
  const [showCollectionModal, setShowCollectionModal] = useState(false);
  const [colDate, setColDate] = useState(new Date().toISOString().slice(0, 10));
  const [colMemberId, setColMemberId] = useState('');
  const [colPartyName, setColPartyName] = useState('');
  const [colGuardianName, setColGuardianName] = useState('');
  const [colMobile, setColMobile] = useState('');
  const [colAmount, setColAmount] = useState('');
  const [colMethod, setColMethod] = useState<'Cash' | 'UPI' | 'Bank'>('Cash');
  const [colReference, setColReference] = useState('');
  const [colNotes, setColNotes] = useState('');

  // Payout modal
  const [showPayoutModal, setShowPayoutModal] = useState(false);
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payBeneficiary, setPayBeneficiary] = useState('');
  const [payGuardian, setPayGuardian] = useState('');
  const [payMobile, setPayMobile] = useState('');
  const [payMarriageDate, setPayMarriageDate] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'Cash' | 'UPI' | 'Bank'>('Cash');
  const [payReference, setPayReference] = useState('');
  const [payNotes, setPayNotes] = useState('');

  // Reject payout modal
  const [rejectEntry, setRejectEntry] = useState<MarriageFundEntry | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Printable receipt modal
  const [receiptEntry, setReceiptEntry] = useState<MarriageFundEntry | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ summary: MarriageFundSummary; entries: MarriageFundEntry[] }>(
        '/api/marriage-fund'
      );
      setSummary(res.summary);
      setEntries(res.entries || []);
    } catch (err: any) {
      onNotify(err?.message || 'Failed to load Marriage Fund ledger.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const pendingEntries = useMemo(
    () => entries.filter((e) => e.status === 'pending_approval'),
    [entries]
  );

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      if (filterType === 'collection' && e.entryType !== 'collection') return false;
      if (filterType === 'payout' && e.entryType !== 'payout') return false;
      if (filterType === 'pending' && e.status !== 'pending_approval') return false;
      if (
        q &&
        !(
          e.receiptNo.toLowerCase().includes(q) ||
          e.partyName.toLowerCase().includes(q) ||
          e.guardianName.toLowerCase().includes(q) ||
          e.referenceNo.toLowerCase().includes(q) ||
          e.notes.toLowerCase().includes(q)
        )
      ) {
        return false;
      }
      return true;
    });
  }, [entries, filterType, search]);

  function handleMemberPick(memberId: string) {
    setColMemberId(memberId);
    const found = members.find((m) => m.id === memberId);
    if (found) {
      setColPartyName(found.fullName);
      setColMobile(found.phone || '');
    }
  }

  async function handleRecordCollection(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; id: string; receiptNo: string; summary: MarriageFundSummary }>(
        '/api/marriage-fund/collection',
        {
          method: 'POST',
          body: {
            date: colDate,
            amount: Number(colAmount),
            paymentMethod: colMethod,
            memberId: colMemberId || undefined,
            partyName: colPartyName.trim(),
            guardianName: colGuardianName.trim(),
            partyMobile: colMobile.trim(),
            referenceNo: colReference.trim(),
            notes: colNotes.trim(),
          },
        }
      );

      syncMarriageFundEntryToFirestore({
        id: res.id,
        committeeId,
        receiptNumber: res.receiptNo,
        entryType: 'collection',
        date: colDate,
        monthKey: colDate.slice(0, 7),
        amount: Number(colAmount),
        paymentMethod: colMethod,
        donorName: colPartyName.trim(),
        guardianName: colGuardianName.trim(),
        notes: colNotes.trim(),
        status: 'approved',
        createdByName: user.fullName,
      }).catch(() => {});

      onNotify(`Marriage Fund collection recorded (${res.receiptNo}).`, 'success');
      setShowCollectionModal(false);
      setColMemberId('');
      setColPartyName('');
      setColGuardianName('');
      setColMobile('');
      setColAmount('');
      setColReference('');
      setColNotes('');
      await loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to record collection.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRecordPayout(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        id: string;
        receiptNo: string;
        status: 'approved' | 'pending_approval';
      }>('/api/marriage-fund/payout', {
        method: 'POST',
        body: {
          date: payDate,
          amount: Number(payAmount),
          paymentMethod: payMethod,
          partyName: payBeneficiary.trim(),
          guardianName: payGuardian.trim(),
          partyMobile: payMobile.trim(),
          marriageDate: payMarriageDate,
          referenceNo: payReference.trim(),
          notes: payNotes.trim(),
        },
      });

      syncMarriageFundEntryToFirestore({
        id: res.id,
        committeeId,
        receiptNumber: res.receiptNo,
        entryType: 'payout',
        date: payDate,
        monthKey: payDate.slice(0, 7),
        amount: Number(payAmount),
        paymentMethod: payMethod,
        beneficiaryName: payBeneficiary.trim(),
        guardianName: payGuardian.trim(),
        marriageDate: payMarriageDate,
        notes: payNotes.trim(),
        status: res.status,
        createdByName: user.fullName,
      }).catch(() => {});

      onNotify(
        res.status === 'pending_approval'
          ? `Shadi payout ${res.receiptNo} submitted for Dual-Admin approval.`
          : `Shadi payout disbursed (${res.receiptNo}).`,
        'success'
      );
      setShowPayoutModal(false);
      setPayBeneficiary('');
      setPayGuardian('');
      setPayMobile('');
      setPayMarriageDate('');
      setPayAmount('');
      setPayReference('');
      setPayNotes('');
      await loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to record Shadi payout.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleApprovePayout(entry: MarriageFundEntry) {
    setSubmitting(true);
    try {
      await apiRequest(`/api/marriage-fund/${encodeURIComponent(entry.id)}/approve`, {
        method: 'POST',
      });
      onNotify(`Approved Shadi payout ${entry.receiptNo}.`, 'success');
      await loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to approve payout.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRejectPayout(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectEntry) return;
    setSubmitting(true);
    try {
      await apiRequest(`/api/marriage-fund/${encodeURIComponent(rejectEntry.id)}/reject`, {
        method: 'POST',
        body: { reason: rejectReason.trim() || 'Rejected during verification.' },
      });
      onNotify(`Rejected Shadi payout ${rejectEntry.receiptNo}.`, 'success');
      setRejectEntry(null);
      setRejectReason('');
      await loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Unable to reject payout.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  function exportCsv() {
    const headers = [
      'Receipt No',
      'Date',
      'Type',
      'Party / Beneficiary',
      'Guardian',
      'Marriage Date',
      'Method',
      'Amount (INR)',
      'Status',
      'Reference',
      'Recorded By',
      'Notes',
    ];
    const rows = filteredEntries.map((e) => [
      e.receiptNo,
      e.date,
      e.entryType,
      e.partyName,
      e.guardianName,
      e.marriageDate,
      e.paymentMethod,
      String(e.amount),
      e.status,
      e.referenceNo,
      e.createdByName,
      e.notes,
    ]);
    const csv = [headers, ...rows]
      .map((row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `marriage-fund-${committeeId.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <HeartHandshake className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
            Marriage Fund (Shadi Sahayata Ledger)
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Dedicated isolated fund for village marriage collections and verified family payouts — completely separate from Masjid &amp; Madrasa general accounts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <>
              <button
                type="button"
                onClick={() => setShowCollectionModal(true)}
                className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Record Collection
              </button>
              <button
                type="button"
                onClick={() => setShowPayoutModal(true)}
                className="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                Record Shadi Payout
              </button>
            </>
          )}
          <button
            type="button"
            onClick={exportCsv}
            disabled={filteredEntries.length === 0}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={loadData}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            title="Refresh Marriage Fund"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Available Marriage Fund Balance</p>
          <p className="text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
            {formatINR(summary.availableBalance, numerals)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Isolated Shadi Fund balance
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Collected</p>
          <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">
            {formatINR(summary.totalCollected, numerals)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {summary.collectionCount} approved receipts
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Shadi Payouts Disbursed</p>
          <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">
            {formatINR(summary.totalDisbursed, numerals)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {summary.payoutCount} families assisted
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Pending Dual-Admin Approvals</p>
          <p className="text-2xl font-bold tabular-nums text-amber-700 dark:text-amber-400 mt-1">
            {formatINR(summary.pendingPayoutAmount, numerals)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {summary.pendingApprovalsCount} payout(s) awaiting 2nd admin
          </p>
        </div>
      </div>

      {/* Pending Dual-Admin Payout Queue */}
      {canApprove && pendingEntries.length > 0 && (
        <section className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-amber-50/50 dark:bg-amber-950/20 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Payouts Awaiting Second Admin Approval ({pendingEntries.length})
              </h2>
            </div>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {pendingEntries.map((item) => {
              const isCreator = item.createdBy === user.id;
              return (
                <div
                  key={item.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-600 dark:text-slate-400">
                        {item.receiptNo}
                      </span>
                      <span className="text-sm font-bold text-slate-900 dark:text-white">
                        {item.partyName}
                      </span>
                      {item.guardianName && (
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          (Guardian: {item.guardianName})
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Amount:{' '}
                      <span className="font-bold tabular-nums text-slate-900 dark:text-white">
                        {formatINR(item.amount, numerals)}
                      </span>{' '}
                      • {item.paymentMethod} • Entered by {item.createdByName}
                      {item.marriageDate ? ` • Marriage Date: ${item.marriageDate}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {isCreator && !isOwner ? (
                      <span className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                        Awaiting another Admin / Owner
                      </span>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => handleApprovePayout(item)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold"
                        >
                          Approve Payout
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => {
                            setRejectEntry(item);
                            setRejectReason('');
                          }}
                          className="px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-semibold"
                        >
                          Reject
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Search & Filter Toolbar + Ledger Table */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search receipt no, donor, beneficiary, guardian..."
              className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-1 text-xs">
            {(
              [
                ['all', 'All'],
                ['collection', 'Collections'],
                ['payout', 'Payouts'],
                ['pending', 'Pending'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterType(key)}
                className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                  filterType === key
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
            Loading Marriage Fund ledger...
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <HeartHandshake className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
              {entries.length === 0
                ? 'No Marriage Fund entries recorded yet'
                : 'No entries match your current search or filter'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
              {canManage && entries.length === 0
                ? 'Record your first Marriage Fund collection to start tracking Shadi Sahayata balance and receipts.'
                : 'All verified Marriage Fund collections and payouts for your committee will appear here transparently.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Receipt &amp; Date</th>
                  <th className="py-3 px-4">Type</th>
                  <th className="py-3 px-4">Donor / Beneficiary</th>
                  <th className="py-3 px-4">Method &amp; Ref</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {filteredEntries.map((item) => (
                  <tr
                    key={item.id}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono font-semibold text-slate-900 dark:text-white">
                        {item.receiptNo}
                      </div>
                      <div className="text-slate-500 dark:text-slate-400 tabular-nums">{item.date}</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {item.entryType === 'collection' ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                          <ArrowDownLeft className="w-3.5 h-3.5" /> Collection
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-indigo-700 dark:text-indigo-400">
                          <ArrowUpRight className="w-3.5 h-3.5" /> Shadi Payout
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 dark:text-white">{item.partyName}</div>
                      <div className="text-slate-500 dark:text-slate-400 flex flex-wrap gap-x-2">
                        {item.guardianName && <span>Guardian: {item.guardianName}</span>}
                        {item.marriageDate && (
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="w-3 h-3" /> {item.marriageDate}
                          </span>
                        )}
                      </div>
                      {item.notes && (
                        <div className="text-slate-500 dark:text-slate-400 truncate max-w-xs mt-0.5">
                          {item.notes}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-slate-600 dark:text-slate-300">
                      <div>{item.paymentMethod}</div>
                      {item.referenceNo && (
                        <div className="font-mono text-[11px] text-slate-400">{item.referenceNo}</div>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-right font-bold tabular-nums">
                      <span
                        className={
                          item.entryType === 'collection'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-900 dark:text-white'
                        }
                      >
                        {item.entryType === 'collection' ? '+' : '-'}
                        {formatINR(item.amount, numerals)}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {item.status === 'approved' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Approved
                        </span>
                      ) : item.status === 'pending_approval' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400">
                          <Clock className="w-3.5 h-3.5" /> Pending
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
                          <XCircle className="w-3.5 h-3.5" /> Rejected
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-right">
                      <button
                        type="button"
                        onClick={() => setReceiptEntry(item)}
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="View & Print Receipt"
                      >
                        <Printer className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Record Collection Modal */}
      {showCollectionModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Record Marriage Fund Collection
              </h3>
              <button
                type="button"
                onClick={() => setShowCollectionModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRecordCollection} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Date *
                  </label>
                  <input
                    type="date"
                    value={colDate}
                    onChange={(e) => setColDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Select Member (Optional)
                  </label>
                  <select
                    value={colMemberId}
                    onChange={(e) => handleMemberPick(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="">External / Village Donor</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.memberCode} — {m.fullName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Donor / Member Name *
                  </label>
                  <input
                    type="text"
                    value={colPartyName}
                    onChange={(e) => setColPartyName(e.target.value)}
                    placeholder="Full name"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Father / Guardian Name
                  </label>
                  <input
                    type="text"
                    value={colGuardianName}
                    onChange={(e) => setColGuardianName(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Amount (₹) *
                  </label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    value={colAmount}
                    onChange={(e) => setColAmount(e.target.value)}
                    placeholder="500"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Method *
                  </label>
                  <select
                    value={colMethod}
                    onChange={(e) => setColMethod(e.target.value as 'Cash' | 'UPI' | 'Bank')}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="Cash">Cash</option>
                    <option value="UPI">UPI</option>
                    <option value="Bank">Bank</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Mobile
                  </label>
                  <input
                    type="tel"
                    value={colMobile}
                    onChange={(e) => setColMobile(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    UTR / Reference No
                  </label>
                  <input
                    type="text"
                    value={colReference}
                    onChange={(e) => setColReference(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Notes
                  </label>
                  <input
                    type="text"
                    value={colNotes}
                    onChange={(e) => setColNotes(e.target.value)}
                    placeholder="Shadi fund contribution"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCollectionModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-semibold"
                >
                  {submitting ? 'Saving...' : 'Save Collection Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Payout Modal */}
      {showPayoutModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Record Shadi Sahayata Payout
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  Available Balance: {formatINR(summary.availableBalance, numerals)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPayoutModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRecordPayout} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Payout Date *
                  </label>
                  <input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Marriage Date
                  </label>
                  <input
                    type="date"
                    value={payMarriageDate}
                    onChange={(e) => setPayMarriageDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Beneficiary Name *
                  </label>
                  <input
                    type="text"
                    value={payBeneficiary}
                    onChange={(e) => setPayBeneficiary(e.target.value)}
                    placeholder="Bride / Groom / Family Head"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Father / Guardian Name *
                  </label>
                  <input
                    type="text"
                    value={payGuardian}
                    onChange={(e) => setPayGuardian(e.target.value)}
                    placeholder="Guardian name"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Payout Amount (₹) *
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, summary.availableBalance)}
                    step="0.01"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="10000"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Method *
                  </label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as 'Cash' | 'UPI' | 'Bank')}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="Cash">Cash</option>
                    <option value="UPI">UPI</option>
                    <option value="Bank">Bank</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Contact Mobile
                  </label>
                  <input
                    type="tel"
                    value={payMobile}
                    onChange={(e) => setPayMobile(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Reference / Voucher No
                  </label>
                  <input
                    type="text"
                    value={payReference}
                    onChange={(e) => setPayReference(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Notes / Resolution Details
                  </label>
                  <input
                    type="text"
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                    placeholder="Committee approval note"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowPayoutModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || summary.availableBalance <= 0}
                  className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 disabled:opacity-50 text-xs font-semibold"
                >
                  {submitting ? 'Recording...' : 'Record Shadi Payout'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Payout Modal */}
      {rejectEntry && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Reject Shadi Payout ({rejectEntry.receiptNo})
              </h3>
              <button
                type="button"
                onClick={() => setRejectEntry(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRejectPayout} className="space-y-3">
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Reason for rejecting this payout..."
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white"
                required
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectEntry(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                >
                  Confirm Rejection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Official Printable Receipt Modal */}
      {receiptEntry && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
                  Official Marriage Fund {receiptEntry.entryType === 'collection' ? 'Receipt' : 'Payout Voucher'}
                </p>
                <h3 className="text-base font-bold text-slate-900 dark:text-white mt-0.5">
                  {committeeName}
                </h3>
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  Committee ID: {committeeId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptEntry(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 print:hidden"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Receipt No:</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">{receiptEntry.receiptNo}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Date:</span>
                <span className="tabular-nums text-slate-900 dark:text-white">{receiptEntry.date}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">
                  {receiptEntry.entryType === 'collection' ? 'Received From:' : 'Paid To (Beneficiary):'}
                </span>
                <span className="font-semibold text-slate-900 dark:text-white">{receiptEntry.partyName}</span>
              </div>
              {receiptEntry.guardianName && (
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Father / Guardian:</span>
                  <span className="text-slate-900 dark:text-white">{receiptEntry.guardianName}</span>
                </div>
              )}
              {receiptEntry.marriageDate && (
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Marriage Date:</span>
                  <span className="tabular-nums text-slate-900 dark:text-white">{receiptEntry.marriageDate}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Payment Mode:</span>
                <span className="text-slate-900 dark:text-white">
                  {receiptEntry.paymentMethod}
                  {receiptEntry.referenceNo ? ` (${receiptEntry.referenceNo})` : ''}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-sm">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Amount:</span>
                <span className="font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                  {formatINR(receiptEntry.amount, numerals)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Recorded By:</span>
                <span className="text-slate-900 dark:text-white">{receiptEntry.createdByName}</span>
              </div>
              {receiptEntry.approvedByName && (
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Approved By:</span>
                  <span className="text-slate-900 dark:text-white">{receiptEntry.approvedByName}</span>
                </div>
              )}
              {receiptEntry.notes && (
                <div className="pt-1 text-slate-600 dark:text-slate-400">
                  Note: {receiptEntry.notes}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 print:hidden">
              <button
                type="button"
                onClick={() => setReceiptEntry(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Receipt
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
