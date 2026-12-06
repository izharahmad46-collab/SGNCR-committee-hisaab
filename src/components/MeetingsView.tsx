import React, { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  MapPin,
  FileText,
  CheckSquare,
  Scale,
  Clock,
  UserCheck,
  Plus,
  Edit3,
  Trash2,
  Upload,
  X,
  ZoomIn,
  Search,
  Eye,
  EyeOff,
  Bold,
  List,
  ListOrdered,
  Heading2,
  Minus,
  Megaphone,
  BookOpen,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  isAdminRole,
  type AuthUser,
  type CommitteeMeetingRecord,
  type CommitteeProfile,
  type Language,
} from '../types';
import { FormattedMeetingText } from './MeetingNoticeBoardModal';

interface MeetingsViewProps {
  user: AuthUser;
  committee: CommitteeProfile | null;
  lang: Language;
  meetings: CommitteeMeetingRecord[];
  dismissedMeetingIds: string[];
  onRefreshMeetings: () => Promise<void>;
  onDismissSingle: (meetingId: string) => Promise<void>;
  onRestoreNotice: (meetingId?: string) => Promise<void>;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
  onFormDirtyChange?: (dirty: boolean) => void;
}

interface MeetingFormState {
  meetingDate: string;
  location: string;
  subject: string;
  decisions: string;
  resolutionsPassed: string;
  rulesPassed: string;
  nextMeetingDate: string;
  details: string;
  photoUrl: string;
  isImportant: boolean;
}

const getEmptyForm = (): MeetingFormState => ({
  meetingDate: new Date().toISOString().slice(0, 10),
  location: '',
  subject: '',
  decisions: '',
  resolutionsPassed: '',
  rulesPassed: '',
  nextMeetingDate: '',
  details: '',
  photoUrl: '',
  isImportant: true,
});

export function MeetingsView({
  user,
  committee,
  lang,
  meetings,
  dismissedMeetingIds,
  onRefreshMeetings,
  onDismissSingle,
  onRestoreNotice,
  onNotify,
  onFormDirtyChange,
}: MeetingsViewProps) {
  const isAdmin = isAdminRole(user.role);
  const dismissedSet = new Set(dismissedMeetingIds);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMeeting, setSelectedMeeting] = useState<CommitteeMeetingRecord | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<{ url: string; title: string } | null>(null);

  // Admin Create / Edit Form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<MeetingFormState>(getEmptyForm);
  const [initialFormSnapshot, setInitialFormSnapshot] = useState<string>('');
  const [previewDetails, setPreviewDetails] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CommitteeMeetingRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const detailsRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Notify App Back-Button Guard whenever admin has unsaved meeting form changes
  useEffect(() => {
    const dirty = formOpen && JSON.stringify(form) !== initialFormSnapshot;
    onFormDirtyChange?.(dirty);
    return () => {
      onFormDirtyChange?.(false);
    };
  }, [formOpen, form, initialFormSnapshot, onFormDirtyChange]);

  const openCreateForm = () => {
    const empty = getEmptyForm();
    setEditingId(null);
    setForm(empty);
    setInitialFormSnapshot(JSON.stringify(empty));
    setPreviewDetails(false);
    setFormOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openEditForm = (m: CommitteeMeetingRecord) => {
    const populated: MeetingFormState = {
      meetingDate: m.meetingDate,
      location: m.location,
      subject: m.subject,
      decisions: m.decisions,
      resolutionsPassed: m.resolutionsPassed,
      rulesPassed: m.rulesPassed,
      nextMeetingDate: m.nextMeetingDate || '',
      details: m.details,
      photoUrl: m.photoUrl || '',
      isImportant: m.isImportant,
    };
    setEditingId(m.id);
    setForm(populated);
    setInitialFormSnapshot(JSON.stringify(populated));
    setPreviewDetails(false);
    setFormOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setPreviewDetails(false);
    onFormDirtyChange?.(false);
  };

  const insertFormatting = (prefix: string, suffix = '', placeholder = '') => {
    const el = detailsRef.current;
    if (!el) {
      setForm((prev) => ({ ...prev, details: `${prev.details}${prefix}${placeholder}${suffix}` }));
      return;
    }
    const start = el.selectionStart ?? form.details.length;
    const end = el.selectionEnd ?? form.details.length;
    const selected = form.details.slice(start, end) || placeholder;
    const next = form.details.slice(0, start) + prefix + selected + suffix + form.details.slice(end);
    setForm((prev) => ({ ...prev, details: next }));
    setTimeout(() => {
      el.focus();
      const cursor = start + prefix.length + selected.length + suffix.length;
      el.setSelectionRange(cursor, cursor);
    }, 0);
  };

  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      onNotify(
        lang === 'hi'
          ? 'कृपया केवल PNG, JPG या WebP फोटो अपलोड करें।'
          : 'Please upload a PNG, JPG, or WebP image.',
        'error'
      );
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      onNotify(
        lang === 'hi' ? 'फोटो का आकार 3 MB से कम होना चाहिए।' : 'Photo size must be under 3 MB.',
        'error'
      );
      return;
    }

    setUploadingPhoto(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ url: string }>('/api/uploads/image', {
        method: 'POST',
        body: { dataUrl, purpose: 'meeting_photo' },
      });
      setForm((prev) => ({ ...prev, photoUrl: res.url }));
      onNotify(lang === 'hi' ? 'बैठक की फोटो अपलोड हो गई।' : 'Meeting photo uploaded.', 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Failed to upload photo.', 'error');
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSaveMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.meetingDate || form.location.trim().length < 2 || form.subject.trim().length < 3) {
      onNotify(
        lang === 'hi'
          ? 'कृपया बैठक की तारीख, स्थान और विषय सही से भरें।'
          : 'Please fill in meeting date, location, and subject.',
        'error'
      );
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...form,
        village: committee?.village || user.village || '',
      };
      if (editingId) {
        await apiRequest(`/api/meetings/${encodeURIComponent(editingId)}`, {
          method: 'PUT',
          body: payload,
        });
        onNotify(
          lang === 'hi' ? 'बैठक की जानकारी सफलतापूर्वक अपडेट की गई।' : 'Committee meeting updated successfully.',
          'success'
        );
      } else {
        await apiRequest('/api/meetings', {
          method: 'POST',
          body: payload,
        });
        onNotify(
          lang === 'hi'
            ? 'नई बैठक और फैसले सभी सदस्यों के लिए पोस्ट किए गए।'
            : 'New meeting & decisions posted for your committee members.',
          'success'
        );
      }
      setInitialFormSnapshot(JSON.stringify(form));
      closeForm();
      await onRefreshMeetings();
    } catch (err: any) {
      onNotify(err?.message || 'Failed to save meeting.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/meetings/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
      });
      onNotify(
        lang === 'hi' ? 'बैठक पोस्ट हटा दी गई।' : 'Meeting post deleted.',
        'success'
      );
      if (selectedMeeting?.id === deleteTarget.id) setSelectedMeeting(null);
      setDeleteTarget(null);
      await onRefreshMeetings();
    } catch (err: any) {
      onNotify(err?.message || 'Failed to delete meeting.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const filteredMeetings = meetings.filter((m) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      m.subject.toLowerCase().includes(q) ||
      m.location.toLowerCase().includes(q) ||
      m.decisions.toLowerCase().includes(q) ||
      m.resolutionsPassed.toLowerCase().includes(q) ||
      m.rulesPassed.toLowerCase().includes(q) ||
      m.details.toLowerCase().includes(q) ||
      m.postedByName.toLowerCase().includes(q) ||
      m.meetingDate.includes(q)
    );
  });

  const headingTitle =
    lang === 'ur'
      ? 'کمیٹی اجلاس اور فیصلے'
      : lang === 'en'
      ? 'Committee Meetings & Decisions'
      : 'कमिटी बैठक एवं फैसले';

  const headingSubtitle =
    lang === 'ur'
      ? 'صرف آپ کے گاؤں اور کمیٹی کے ممبران کے لیے محفوظ اجلاس ریکارڈ اور نوٹس بورڈ'
      : lang === 'en'
      ? 'Private meetings, passed resolutions, rules, and notice board strictly isolated to your village & committee'
      : 'केवल आपके गांव और कमिटी के सदस्यों के लिए सुरक्षित बैठकें, प्रस्ताव, नियम और निर्णय इतिहास';

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white dark:bg-[#111B16] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-xl bg-[#0B4F32]/10 dark:bg-emerald-900/40 text-[#0B4F32] dark:text-emerald-400 flex items-center justify-center shrink-0">
            <Megaphone className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white">{headingTitle}</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{headingSubtitle}</p>
            <div className="flex flex-wrap items-center gap-2 mt-2 text-[11px]">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-[#0B4F32] dark:text-emerald-300 font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                {committee?.committeeName || 'Committee'}
                {committee?.village ? ` · ${committee.village}` : ''}
              </span>
              <span className="text-slate-500 dark:text-slate-400 font-medium">
                {lang === 'hi'
                  ? `कुल रिकॉर्ड: ${meetings.length}`
                  : lang === 'ur'
                  ? `کل اجلاس: ${meetings.length}`
                  : `Total Records: ${meetings.length}`}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {dismissedMeetingIds.length > 0 && (
            <button
              type="button"
              onClick={() => onRestoreNotice()}
              className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <Eye className="w-4 h-4" />
              <span>
                {lang === 'hi'
                  ? 'होम नोटिस पुनः दिखाएं'
                  : lang === 'ur'
                  ? 'ہوم نوٹس دوبارہ دکھائیں'
                  : 'Show Hidden Notices on Home'}
              </span>
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={openCreateForm}
              className="min-h-[42px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#093d26] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 shadow-xs"
            >
              <Plus className="w-4 h-4" />
              <span>
                {lang === 'ur'
                  ? 'نیا اجلاس پوسٹ کریں'
                  : lang === 'en'
                  ? 'Post New Meeting'
                  : 'नई बैठक पोस्ट करें'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Admin-Only Create / Edit Meeting Form */}
      {isAdmin && formOpen && (
        <form
          onSubmit={handleSaveMeeting}
          className="bg-white dark:bg-[#111B16] rounded-2xl border-2 border-[#0B4F32]/30 dark:border-emerald-800/70 p-4 sm:p-6 space-y-5 shadow-sm"
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                {editingId
                  ? lang === 'hi'
                    ? 'बैठक की जानकारी संपादित करें (Edit Meeting)'
                    : 'Edit Committee Meeting'
                  : lang === 'hi'
                  ? 'नई कमिटी बैठक एवं फैसले पोस्ट करें'
                  : 'Post New Committee Meeting & Decisions'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {lang === 'hi'
                  ? 'पोस्ट करते ही आपके गांव/कमिटी के सभी सदस्यों को होम नोटिस बोर्ड पर दिखेगा।'
                  : 'Visible immediately on the Meeting & Notice Board strictly for your committee members.'}
              </p>
            </div>
            <button
              type="button"
              onClick={closeForm}
              className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-500"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* 1. बैठक की तारीख */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                1. बैठक की तारीख / Meeting Date *
              </label>
              <input
                type="date"
                required
                value={form.meetingDate}
                onChange={(e) => setForm((p) => ({ ...p, meetingDate: e.target.value }))}
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>

            {/* 2. बैठक का स्थान */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                2. बैठक का स्थान / Meeting Location *
              </label>
              <input
                type="text"
                required
                maxLength={200}
                placeholder="जैसे: नूरी जामा मस्जिद प्रांगण, रागडीह"
                value={form.location}
                onChange={(e) => setForm((p) => ({ ...p, location: e.target.value }))}
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>

            {/* 7. अगली बैठक की तारीख (optional) */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                7. अगली बैठक की तारीख / Next Meeting Date (Optional)
              </label>
              <input
                type="date"
                value={form.nextMeetingDate}
                onChange={(e) => setForm((p) => ({ ...p, nextMeetingDate: e.target.value }))}
                className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>
          </div>

          {/* 3. बैठक का विषय */}
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              3. बैठक का विषय / Meeting Subject *
            </label>
            <input
              type="text"
              required
              maxLength={240}
              placeholder="जैसे: मासिक कमिटी आम बैठक — मदरसा निर्माण एवं रमज़ान इंतज़ाम"
              value={form.subject}
              onChange={(e) => setForm((p) => ({ ...p, subject: e.target.value }))}
              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* 4. बैठक में लिए गए फैसले */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                4. बैठक में लिए गए फैसले / Decisions Taken
              </label>
              <textarea
                rows={4}
                maxLength={4000}
                placeholder="बैठक में सर्वसम्मति से लिए गए मुख्य फैसले लिखें..."
                value={form.decisions}
                onChange={(e) => setForm((p) => ({ ...p, decisions: e.target.value }))}
                className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>

            {/* 5. कौन-कौन से प्रस्ताव पास हुए */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                5. पास हुए प्रस्ताव / Resolutions Passed
              </label>
              <textarea
                rows={4}
                maxLength={4000}
                placeholder="कौन-कौन से प्रस्ताव पास किए गए, क्रमांक अनुसार लिखें..."
                value={form.resolutionsPassed}
                onChange={(e) => setForm((p) => ({ ...p, resolutionsPassed: e.target.value }))}
                className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>

            {/* 6. कौन से कानून या नियम पास किए गए */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                6. पास किए गए कानून या नियम / Rules & Laws Passed
              </label>
              <textarea
                rows={4}
                maxLength={4000}
                placeholder="कमिटी द्वारा पास नए नियम, अनुशासन या कानून लिखें..."
                value={form.rulesPassed}
                onChange={(e) => setForm((p) => ({ ...p, rulesPassed: e.target.value }))}
                className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            </div>
          </div>

          {/* 9. बैठक की पूरी जानकारी के लिए टेक्स्ट एडिटर */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                9. बैठक की पूरी जानकारी (टेक्स्ट एडिटर) / Full Meeting Details Editor
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => insertFormatting('\n## ', '\n', 'शीर्षक')}
                  title="Heading"
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Heading2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => insertFormatting('**', '**', 'महत्वपूर्ण बात')}
                  title="Bold"
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Bold className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => insertFormatting('\n• ', '', 'बिंदु लिखें')}
                  title="Bullet List"
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <List className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => insertFormatting('\n1. ', '', 'प्रस्ताव लिखें')}
                  title="Numbered List"
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ListOrdered className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => insertFormatting('\n---\n', '', '')}
                  title="Divider"
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewDetails((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                    previewDetails
                      ? 'bg-[#0B4F32] text-white border-[#0B4F32]'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {previewDetails ? 'Edit' : 'Preview'}
                </button>
              </div>
            </div>

            {previewDetails ? (
              <div className="min-h-[140px] p-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60">
                {form.details.trim() ? (
                  <FormattedMeetingText text={form.details} />
                ) : (
                  <p className="text-xs text-slate-400">Preview empty — write details in the editor.</p>
                )}
              </div>
            ) : (
              <textarea
                ref={detailsRef}
                rows={6}
                maxLength={12000}
                placeholder="बैठक का विस्तृत विवरण, उपस्थित सदस्य, चर्चा के मुख्य बिंदु और आगे की कार्ययोजना लिखें..."
                value={form.details}
                onChange={(e) => setForm((p) => ({ ...p, details: e.target.value }))}
                className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
            )}
          </div>

          {/* 8. बैठक की फोटो अपलोड */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                8. बैठक की फोटो अपलोड करें / Upload Meeting Photo (PNG/JPG/WebP, max 3MB)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handlePhotoFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[40px] px-3.5 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-[#0B4F32] dark:text-emerald-300 text-xs font-bold inline-flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" />
                  <span>{uploadingPhoto ? 'Uploading...' : 'फोटो चुनें / Upload Photo'}</span>
                </button>
                {form.photoUrl && (
                  <button
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, photoUrl: '' }))}
                    className="min-h-[40px] px-3 rounded-xl border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-400 text-xs font-semibold"
                  >
                    Remove Photo
                  </button>
                )}
              </div>
              {form.photoUrl && (
                <img
                  src={form.photoUrl}
                  alt="Meeting preview"
                  className="w-full max-h-48 object-cover rounded-xl border border-slate-200 dark:border-slate-700"
                />
              )}
            </div>

            <div className="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/50 space-y-2">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.isImportant}
                  onChange={(e) => setForm((p) => ({ ...p, isImportant: e.target.checked }))}
                  className="mt-1 w-4 h-4 rounded accent-[#0B4F32]"
                />
                <span className="text-xs text-slate-800 dark:text-slate-200">
                  <strong className="block font-bold">
                    महत्वपूर्ण बैठक — लॉगिन पर नोटिस बोर्ड दिखाएं (Important Notice)
                  </strong>
                  सदस्य के लॉगिन करते ही यह बैठक सबसे पहले Meeting & Notice Board पर दिखाई जाएगी।
                </span>
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={closeForm}
              className="min-h-[42px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold"
            >
              रद्द करें / Cancel
            </button>
            <button
              type="submit"
              disabled={saving || uploadingPhoto}
              className="min-h-[42px] px-5 rounded-xl bg-[#0B4F32] hover:bg-[#093d26] text-white text-xs sm:text-sm font-bold disabled:opacity-60"
            >
              {saving
                ? 'Saving...'
                : editingId
                ? 'परिवर्तन सहेजें / Save Changes'
                : 'बैठक पोस्ट करें / Publish Meeting'}
            </button>
          </div>
        </form>
      )}

      {/* Search Bar */}
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={
            lang === 'ur'
              ? 'موضوع، تاریخ، جگہ یا فیصلے تلاش کریں...'
              : lang === 'en'
              ? 'Search meetings by subject, date, location, decisions, or officer...'
              : 'बैठक का विषय, तारीख, स्थान, फैसले या पदाधिकारी का नाम खोजें...'
          }
          className="w-full min-h-[44px] pl-10 pr-4 rounded-xl bg-white dark:bg-[#111B16] border border-slate-200 dark:border-slate-800 text-sm"
        />
      </div>

      {/* Meetings List (Newest First) */}
      {filteredMeetings.length === 0 ? (
        <div className="bg-white dark:bg-[#111B16] rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-2">
          <Megaphone className="w-10 h-10 mx-auto text-slate-300 dark:text-slate-600" />
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
            {lang === 'ur'
              ? 'ابھی تک کوئی اجلاس پوسٹ نہیں کیا گیا'
              : lang === 'en'
              ? 'No committee meetings posted yet'
              : 'अभी तक कोई कमिटी बैठक पोस्ट नहीं की गई है'}
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {isAdmin
              ? 'ऊपर "नई बैठक पोस्ट करें" बटन पर क्लिक करके पहली बैठक, प्रस्ताव, नियम और फोटो जोड़ें।'
              : 'जब भी कमिटी के अधिकृत पदाधिकारी नई बैठक या फैसले पोस्ट करेंगे, वे यहाँ दिखाई देंगे।'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredMeetings.map((m) => {
            const isHiddenOnHome = dismissedSet.has(m.id);
            return (
              <article
                key={m.id}
                className="bg-white dark:bg-[#111B16] rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col justify-between shadow-xs"
              >
                <div className="p-4 sm:p-5 space-y-3">
                  {/* Top Meta */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-[#0B4F32] dark:text-emerald-300 font-bold">
                        <Calendar className="w-3.5 h-3.5" />
                        {m.meetingDate}
                      </span>
                      {m.isImportant && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200 text-[11px] font-bold">
                          {lang === 'hi' ? 'महत्वपूर्ण' : lang === 'ur' ? 'اہم' : 'Important'}
                        </span>
                      )}
                    </div>

                    {/* Authorized Admin-only Edit & Delete Controls */}
                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditForm(m)}
                          title="Edit Meeting"
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(m)}
                          title="Delete Meeting"
                          className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Subject */}
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-snug">
                    {m.subject}
                  </h3>

                  {/* Location + Posted By + Next Meeting */}
                  <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                    <div className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>{m.location}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <UserCheck className="w-3.5 h-3.5 text-[#0B4F32] dark:text-emerald-400" />
                        <span>
                          {lang === 'hi' ? 'पदाधिकारी:' : 'Posted by:'}{' '}
                          <strong className="text-slate-700 dark:text-slate-200">{m.postedByName}</strong>
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        {m.createdAt.slice(0, 10)}
                      </span>
                    </div>
                    {m.nextMeetingDate && (
                      <div className="inline-flex items-center gap-1.5 text-amber-800 dark:text-amber-300 font-semibold text-xs pt-0.5">
                        <Calendar className="w-3.5 h-3.5" />
                        <span>
                          {lang === 'hi'
                            ? `अगली बैठक की तारीख: ${m.nextMeetingDate}`
                            : `Next Meeting: ${m.nextMeetingDate}`}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Photo Thumbnail */}
                  {m.photoUrl && (
                    <button
                      type="button"
                      onClick={() => setLightboxPhoto({ url: m.photoUrl, title: m.subject })}
                      className="group relative w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 block"
                    >
                      <img
                        src={m.photoUrl}
                        alt={m.subject}
                        className="w-full h-44 object-cover group-hover:scale-[1.01] transition-transform"
                      />
                      <span className="absolute bottom-2 right-2 px-2 py-1 rounded-lg bg-black/70 text-white text-[11px] font-semibold inline-flex items-center gap-1">
                        <ZoomIn className="w-3.5 h-3.5" />
                        {lang === 'hi' ? 'बड़ी फोटो देखें' : 'Zoom'}
                      </span>
                    </button>
                  )}

                  {/* Brief Previews */}
                  {m.decisions && (
                    <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900/50">
                      <div className="text-[11px] font-bold text-[#0B4F32] dark:text-emerald-400 flex items-center gap-1 mb-0.5">
                        <CheckSquare className="w-3.5 h-3.5" />
                        {lang === 'hi' ? 'लिए गए फैसले' : 'Decisions Taken'}
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-200 line-clamp-3 whitespace-pre-wrap">
                        {m.decisions}
                      </p>
                    </div>
                  )}

                  {(m.resolutionsPassed || m.rulesPassed) && (
                    <div className="flex flex-wrap gap-2 text-[11px]">
                      {m.resolutionsPassed && (
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-300 font-semibold">
                          <FileText className="w-3 h-3" />
                          {lang === 'hi' ? 'प्रस्ताव पास हुए' : 'Resolutions Included'}
                        </span>
                      )}
                      {m.rulesPassed && (
                        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 font-semibold">
                          <Scale className="w-3 h-3" />
                          {lang === 'hi' ? 'नए नियम/कानून पास' : 'Rules/Laws Included'}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Card Footer */}
                <div className="px-4 sm:px-5 py-3 bg-slate-50 dark:bg-slate-900/50 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedMeeting(m)}
                    className="text-xs font-bold text-[#0B4F32] dark:text-emerald-400 hover:underline inline-flex items-center gap-1.5"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>{lang === 'hi' ? 'पूरी जानकारी पढ़ें' : 'Read Full Details'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => (isHiddenOnHome ? onRestoreNotice(m.id) : onDismissSingle(m.id))}
                    className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center gap-1"
                  >
                    {isHiddenOnHome ? (
                      <>
                        <Eye className="w-3.5 h-3.5" />
                        <span>{lang === 'hi' ? 'होम से छिपा है (पुनः दिखाएं)' : 'Hidden on Home (Restore)'}</span>
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        <span>{lang === 'hi' ? 'होम से छिपाएं' : 'Hide from Home'}</span>
                      </>
                    )}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Full Meeting Detail Modal */}
      {selectedMeeting && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setSelectedMeeting(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[90vh] bg-white dark:bg-[#111B16] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#0B4F32] text-white flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-100 mb-1">
                  <span className="inline-flex items-center gap-1 font-bold">
                    <Calendar className="w-3.5 h-3.5" />
                    {selectedMeeting.meetingDate}
                  </span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5" />
                    {selectedMeeting.location}
                  </span>
                </div>
                <h2 className="text-base sm:text-lg font-extrabold leading-snug">{selectedMeeting.subject}</h2>
                <div className="text-[11px] text-emerald-100/90 mt-1">
                  पदाधिकारी: <strong>{selectedMeeting.postedByName}</strong> · पोस्ट तारीख:{' '}
                  {selectedMeeting.createdAt.slice(0, 10)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedMeeting(null)}
                className="min-h-[36px] min-w-[36px] rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {selectedMeeting.nextMeetingDate && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs font-bold text-amber-900 dark:text-amber-300 flex items-center gap-2">
                  <Calendar className="w-4 h-4 shrink-0" />
                  <span>अगली बैठक की तारीख / Next Meeting: {selectedMeeting.nextMeetingDate}</span>
                </div>
              )}

              {selectedMeeting.photoUrl && (
                <button
                  type="button"
                  onClick={() => setLightboxPhoto({ url: selectedMeeting.photoUrl, title: selectedMeeting.subject })}
                  className="group relative w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 block"
                >
                  <img
                    src={selectedMeeting.photoUrl}
                    alt={selectedMeeting.subject}
                    className="w-full max-h-72 object-cover"
                  />
                  <span className="absolute bottom-2 right-2 px-2.5 py-1 rounded-lg bg-black/70 text-white text-xs font-semibold inline-flex items-center gap-1">
                    <ZoomIn className="w-3.5 h-3.5" />
                    फोटो बड़ी देखें
                  </span>
                </button>
              )}

              {selectedMeeting.decisions && (
                <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 space-y-1">
                  <div className="text-xs font-bold text-[#0B4F32] dark:text-emerald-400 flex items-center gap-1.5">
                    <CheckSquare className="w-4 h-4" />
                    बैठक में लिए गए फैसले / Decisions Taken
                  </div>
                  <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                    {selectedMeeting.decisions}
                  </p>
                </div>
              )}

              {selectedMeeting.resolutionsPassed && (
                <div className="p-3.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/25 border border-sky-200 dark:border-sky-900/50 space-y-1">
                  <div className="text-xs font-bold text-sky-900 dark:text-sky-300 flex items-center gap-1.5">
                    <FileText className="w-4 h-4" />
                    पास हुए प्रस्ताव / Resolutions Passed
                  </div>
                  <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                    {selectedMeeting.resolutionsPassed}
                  </p>
                </div>
              )}

              {selectedMeeting.rulesPassed && (
                <div className="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/50 space-y-1">
                  <div className="text-xs font-bold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                    <Scale className="w-4 h-4" />
                    पास किए गए कानून या नियम / Rules & Laws Passed
                  </div>
                  <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                    {selectedMeeting.rulesPassed}
                  </p>
                </div>
              )}

              {selectedMeeting.details && (
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <BookOpen className="w-4 h-4" />
                    बैठक की पूरी जानकारी / Complete Details
                  </div>
                  <FormattedMeetingText text={selectedMeeting.details} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Photo Lightbox */}
      {lightboxPhoto && (
        <div
          className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightboxPhoto(null)}
        >
          <div className="relative max-w-4xl w-full flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setLightboxPhoto(null)}
              aria-label="Close photo"
              className="self-end min-h-[40px] min-w-[40px] rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={lightboxPhoto.url}
              alt={lightboxPhoto.title}
              className="max-h-[82vh] max-w-full rounded-xl object-contain shadow-2xl"
            />
            <p className="text-xs sm:text-sm font-semibold text-white/90 text-center">{lightboxPhoto.title}</p>
          </div>
        </div>
      )}

      {/* Admin Delete Confirmation Modal */}
      {isAdmin && deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !deleting && setDeleteTarget(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-[#111B16] rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
              बैठक पोस्ट हटाएं? / Delete Meeting Post?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              क्या आप वाकई <strong>"{deleteTarget.subject}"</strong> ({deleteTarget.meetingDate}) को स्थायी रूप से हटाना चाहते हैं?
            </p>
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[40px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold"
              >
                रद्द करें / Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="min-h-[40px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
              >
                {deleting ? 'Deleting...' : 'हां, हटाएं / Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
