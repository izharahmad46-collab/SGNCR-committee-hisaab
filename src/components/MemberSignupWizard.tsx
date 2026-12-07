import React, { useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  MapPin,
  Phone,
  Search,
  ShieldCheck,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

interface LookupCommittee {
  committeeId: string;
  committeeName: string;
  village: string;
  address: string;
  logoUrl: string;
}

interface MemberSignupWizardProps {
  onBackToLogin: (prefillCommitteeId?: string, prefillUsername?: string) => void;
}

export const MemberSignupWizard: React.FC<MemberSignupWizardProps> = ({ onBackToLogin }) => {
  const [mode, setMode] = useState<'signup' | 'status'>('signup');

  // Step 1: Committee Lookup
  const [committeeIdInput, setCommitteeIdInput] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [verifiedCommittee, setVerifiedCommittee] = useState<LookupCommittee | null>(null);
  const [lookupError, setLookupError] = useState('');

  // Step 2: Member Details
  const [fullName, setFullName] = useState('');
  const [fatherName, setFatherName] = useState('');
  const [mobile, setMobile] = useState('');
  const [village, setVillage] = useState('');
  const [address, setAddress] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submittedResult, setSubmittedResult] = useState<{
    requestId: string;
    committeeId: string;
    committeeName: string;
  } | null>(null);

  // Status Checker
  const [statusCid, setStatusCid] = useState('');
  const [statusMobile, setStatusMobile] = useState('');
  const [statusRequestId, setStatusRequestId] = useState('');
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [statusResult, setStatusResult] = useState<{
    requestId: string;
    committeeId: string;
    committeeName: string;
    fullName: string;
    status: 'pending' | 'approved' | 'rejected';
    assignedMemberCode: string | null;
    rejectionReason: string;
    createdAt: string;
    reviewedAt: string | null;
  } | null>(null);

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    const cid = committeeIdInput.trim().toUpperCase();
    if (!cid) {
      setLookupError('Please enter your Unique Committee ID (e.g. CMT-RAG-1024).');
      return;
    }
    setLookupError('');
    setLookingUp(true);
    try {
      const res = await apiRequest<{ committee: LookupCommittee }>(
        `/api/public/committees/${encodeURIComponent(cid)}/lookup`,
        { skipAuth: true }
      );
      setVerifiedCommittee(res.committee);
      if (!village && res.committee.village) {
        setVillage(res.committee.village);
      }
    } catch (err: any) {
      setVerifiedCommittee(null);
      setLookupError(err?.message || 'Committee not found. Please verify the Committee ID with your Owner/Admin.');
    } finally {
      setLookingUp(false);
    }
  }

  async function handleSignupSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!verifiedCommittee) return;
    setSubmitError('');

    if (fullName.trim().length < 2) {
      setSubmitError('Please enter your full name.');
      return;
    }
    const digits = mobile.replace(/\D/g, '');
    if (digits.length < 10) {
      setSubmitError('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (password.length < 6) {
      setSubmitError('Password must be at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setSubmitError('Password and Confirm Password do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        requestId: string;
        committeeId: string;
        committeeName: string;
      }>(`/api/public/committees/${encodeURIComponent(verifiedCommittee.committeeId)}/member-signup`, {
        method: 'POST',
        skipAuth: true,
        body: {
          fullName: fullName.trim(),
          fatherName: fatherName.trim(),
          mobile: digits,
          village: village.trim(),
          address: address.trim(),
          password,
        },
      });
      setSubmittedResult({
        requestId: res.requestId,
        committeeId: res.committeeId,
        committeeName: res.committeeName,
      });
    } catch (err: any) {
      setSubmitError(err?.message || 'Unable to submit signup request.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCheckStatus(e: React.FormEvent) {
    e.preventDefault();
    setStatusError('');
    setStatusResult(null);
    const cid = statusCid.trim().toUpperCase();
    if (!cid) {
      setStatusError('Enter the Unique Committee ID you applied to.');
      return;
    }
    if (!statusMobile.replace(/\D/g, '') && !statusRequestId.trim()) {
      setStatusError('Enter your registered Mobile Number or Request ID.');
      return;
    }

    setCheckingStatus(true);
    try {
      const res = await apiRequest<any>(
        `/api/public/committees/${encodeURIComponent(cid)}/signup-status`,
        {
          method: 'POST',
          skipAuth: true,
          body: {
            mobile: statusMobile.replace(/\D/g, ''),
            requestId: statusRequestId.trim(),
          },
        }
      );
      setStatusResult(res);
    } catch (err: any) {
      setStatusError(err?.message || 'No signup request found with those details.');
    } finally {
      setCheckingStatus(false);
    }
  }

  if (submittedResult) {
    return (
      <div className="space-y-5">
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 p-5 text-center space-y-3">
          <div className="mx-auto w-12 h-12 rounded-full bg-emerald-100 dark:bg-emerald-900/60 flex items-center justify-center text-emerald-700 dark:text-emerald-300">
            <Clock className="w-6 h-6" />
          </div>
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Signup Request Submitted — Pending Approval
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto">
            Your request to join <span className="font-semibold text-slate-900 dark:text-white">{submittedResult.committeeName}</span> has been sent to the Committee Owner &amp; Admin.
          </p>

          <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-900 p-3 text-left text-xs space-y-1.5 max-w-sm mx-auto">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Committee ID:</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white">{submittedResult.committeeId}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Request ID:</span>
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">{submittedResult.requestId}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500 dark:text-slate-400">Status:</span>
              <span className="font-semibold text-amber-700 dark:text-amber-300">Pending Admin Approval</span>
            </div>
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Once approved, you will receive your Member ID (e.g. M001) and can log in with either your Member ID or Mobile Number.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            onClick={() => {
              setStatusCid(submittedResult.committeeId);
              setStatusRequestId(submittedResult.requestId);
              setStatusMobile(mobile);
              setSubmittedResult(null);
              setMode('status');
            }}
            className="flex-1 py-2.5 px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            Check Approval Status
          </button>
          <button
            type="button"
            onClick={() => onBackToLogin(submittedResult.committeeId, mobile.replace(/\D/g, ''))}
            className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold transition-colors"
          >
            Go to Member Login
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Sub-mode Toggle */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
            Join Your Village Committee
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Enter your Committee ID to request membership. Access activates after Admin approval.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setMode(mode === 'signup' ? 'status' : 'signup')}
          className="shrink-0 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
        >
          {mode === 'signup' ? 'Check Status' : 'New Signup'}
        </button>
      </div>

      {mode === 'status' ? (
        <div className="space-y-4">
          <form onSubmit={handleCheckStatus} className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Unique Committee ID
              </label>
              <input
                type="text"
                value={statusCid}
                onChange={(e) => setStatusCid(e.target.value.toUpperCase())}
                placeholder="e.g. SGNCR, RAGDIIH, or CMT-SGN-0001"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono uppercase text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                required
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Registered Mobile Number
                </label>
                <input
                  type="tel"
                  value={statusMobile}
                  onChange={(e) => setStatusMobile(e.target.value)}
                  placeholder="10-digit mobile"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Or Request ID
                </label>
                <input
                  type="text"
                  value={statusRequestId}
                  onChange={(e) => setStatusRequestId(e.target.value)}
                  placeholder="sreq_..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            </div>

            {statusError && (
              <div className="rounded-lg border border-red-200 dark:border-red-800/70 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                {statusError}
              </div>
            )}

            <button
              type="submit"
              disabled={checkingStatus}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2"
            >
              <Search className="w-4 h-4" />
              {checkingStatus ? 'Checking Status...' : 'Check Request Status'}
            </button>
          </form>

          {statusResult && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-bold text-slate-900 dark:text-white">{statusResult.fullName}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {statusResult.committeeName} ({statusResult.committeeId})
                  </p>
                </div>
                {statusResult.status === 'approved' ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="w-4 h-4" /> Approved
                  </span>
                ) : statusResult.status === 'rejected' ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400">
                    <XCircle className="w-4 h-4" /> Declined
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400">
                    <Clock className="w-4 h-4" /> Pending Approval
                  </span>
                )}
              </div>

              {statusResult.status === 'approved' && statusResult.assignedMemberCode && (
                <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-900 p-3 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Assigned Member ID</p>
                    <p className="text-base font-mono font-bold text-emerald-700 dark:text-emerald-300">
                      {statusResult.assignedMemberCode}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onBackToLogin(statusResult.committeeId, statusResult.assignedMemberCode || '')}
                    className="px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold"
                  >
                    Login Now
                  </button>
                </div>
              )}

              {statusResult.status === 'rejected' && statusResult.rejectionReason && (
                <p className="text-xs text-red-700 dark:text-red-300">
                  Reason: {statusResult.rejectionReason}
                </p>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Step 1: Verify Committee ID */}
          <form onSubmit={handleLookup} className="space-y-2.5">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Step 1 — Enter Unique Committee ID
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={committeeIdInput}
                onChange={(e) => {
                  setCommitteeIdInput(e.target.value.toUpperCase());
                  if (verifiedCommittee) setVerifiedCommittee(null);
                }}
                placeholder="e.g. SGNCR, RAGDIIH, or CMT-SGN-0001"
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono uppercase text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                required
              />
              <button
                type="submit"
                disabled={lookingUp}
                className="px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:opacity-90 disabled:opacity-60 transition-opacity shrink-0"
              >
                {lookingUp ? 'Verifying...' : 'Verify ID'}
              </button>
            </div>
            {lookupError && (
              <p className="text-xs text-red-600 dark:text-red-400">{lookupError}</p>
            )}
          </form>

          {verifiedCommittee && (
            <>
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/60 dark:bg-emerald-950/30 p-3.5 flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shrink-0 overflow-hidden">
                  {verifiedCommittee.logoUrl ? (
                    <img
                      src={verifiedCommittee.logoUrl}
                      alt={verifiedCommittee.committeeName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Building2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                    {verifiedCommittee.committeeName}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-1 truncate">
                    <MapPin className="w-3.5 h-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                    {verifiedCommittee.village || verifiedCommittee.address || verifiedCommittee.committeeId}
                  </p>
                </div>
                <ShieldCheck className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
              </div>

              {/* Step 2: Member Details Form */}
              <form onSubmit={handleSignupSubmit} className="space-y-3">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Step 2 — Your Member Registration Details
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Full Name *
                    </label>
                    <input
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g. Mohammed Arshad"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Father / Guardian Name
                    </label>
                    <input
                      type="text"
                      value={fatherName}
                      onChange={(e) => setFatherName(e.target.value)}
                      placeholder="e.g. Abdul Rahim"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Mobile Number *
                    </label>
                    <div className="relative">
                      <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="tel"
                        value={mobile}
                        onChange={(e) => setMobile(e.target.value)}
                        placeholder="10-digit mobile"
                        className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        required
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Village / Mohalla
                    </label>
                    <input
                      type="text"
                      value={village}
                      onChange={(e) => setVillage(e.target.value)}
                      placeholder="Village name"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Address (Optional)
                  </label>
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="House / Street / Post Office"
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Create Secure Password *
                    </label>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Min 6 characters"
                        className="w-full pl-9 pr-9 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        required
                        minLength={6}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        aria-label="Toggle password visibility"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Confirm Password *
                    </label>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      required
                      minLength={6}
                    />
                  </div>
                </div>

                {submitError && (
                  <div className="rounded-lg border border-red-200 dark:border-red-800/70 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                    {submitError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
                >
                  {submitting ? 'Submitting Request...' : 'Submit Member Signup Request'}
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
};
