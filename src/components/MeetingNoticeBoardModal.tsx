import React, { useState } from 'react';
import {
  Calendar,
  MapPin,
  FileText,
  CheckSquare,
  Scale,
  Clock,
  UserCheck,
  EyeOff,
  X,
  ZoomIn,
  ChevronDown,
  ChevronUp,
  Megaphone,
  ArrowRight,
  BookOpen,
} from 'lucide-react';
import type { CommitteeMeetingRecord, Language } from '../types';

/**
 * Safely renders structured rich-text lines (headings, bullet points, numbered points, bold spans)
 * purely via React elements — never uses raw HTML injection.
 */
export function FormattedMeetingText({ text }: { text: string }) {
  if (!text.trim()) return null;
  const lines = text.split('\n');

  const renderInlineBold = (line: string) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return parts.map((part, idx) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return (
          <strong key={idx} className="font-bold text-slate-900 dark:text-slate-100">
            {part.slice(2, -2)}
          </strong>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  };

  return (
    <div className="space-y-1.5 text-sm leading-relaxed text-slate-700 dark:text-slate-200">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="h-1" />;
        if (line === '---') {
          return <hr key={idx} className="border-slate-200 dark:border-slate-700 my-2" />;
        }
        if (line.startsWith('## ')) {
          return (
            <h4 key={idx} className="text-sm font-extrabold text-[#0B4F32] dark:text-emerald-400 pt-1">
              {line.slice(3)}
            </h4>
          );
        }
        if (line.startsWith('• ') || line.startsWith('- ') || line.startsWith('* ')) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="text-[#0B4F32] dark:text-emerald-400 font-bold mt-0.5">•</span>
              <span className="flex-1">{renderInlineBold(line.slice(2))}</span>
            </div>
          );
        }
        return (
          <p key={idx} className="whitespace-pre-wrap">
            {renderInlineBold(rawLine)}
          </p>
        );
      })}
    </div>
  );
}

interface MeetingNoticeBoardModalProps {
  lang: Language;
  committeeName: string;
  village?: string;
  meetings: CommitteeMeetingRecord[];
  onDismissSingle: (meetingId: string) => Promise<void>;
  onDismissAllFromHome: () => Promise<void>;
  onCloseTemporary: () => void;
  onOpenAllMeetings: () => void;
}

export function MeetingNoticeBoardModal({
  lang,
  committeeName,
  village,
  meetings,
  onDismissSingle,
  onDismissAllFromHome,
  onCloseTemporary,
  onOpenAllMeetings,
}: MeetingNoticeBoardModalProps) {
  const [expandedId, setExpandedId] = useState<string | null>(meetings[0]?.id || null);
  const [lightboxPhoto, setLightboxPhoto] = useState<{ url: string; title: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [hidingAll, setHidingAll] = useState(false);

  if (meetings.length === 0) return null;

  const titleText =
    lang === 'ur'
      ? 'کمیٹی اجلاس اور اہم فیصلے (نوٹس بورڈ)'
      : lang === 'en'
      ? 'Committee Meetings & Important Decisions'
      : 'कमिटी बैठक एवं महत्वपूर्ण फैसले (नोटिस बोर्ड)';

  const subText =
    lang === 'ur'
      ? 'اپنی کمیٹی کے تازہ ترین اجلاس، منظور شدہ تجاویز اور قوانین دیکھیں'
      : lang === 'en'
      ? 'Latest official meetings, resolutions passed, and rules for your committee'
      : 'आपकी कमिटी की ताज़ा बैठकें, पास हुए प्रस्ताव, नियम और महत्वपूर्ण फैसले';

  const handleHideOne = async (id: string) => {
    setBusyId(id);
    try {
      await onDismissSingle(id);
    } finally {
      setBusyId(null);
    }
  };

  const handleHideAll = async () => {
    setHidingAll(true);
    try {
      await onDismissAllFromHome();
    } finally {
      setHidingAll(false);
    }
  };

  return (
    <div className="no-print fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
      <div className="w-full max-w-3xl max-h-[92vh] bg-white dark:bg-[#111B16] rounded-2xl shadow-2xl border border-emerald-200 dark:border-emerald-900/60 flex flex-col overflow-hidden">
        {/* Top Header */}
        <div className="px-4 sm:px-6 py-4 bg-[#0B4F32] text-white flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0 mt-0.5">
              <Megaphone className="w-5 h-5 text-amber-300" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold leading-snug">{titleText}</h2>
              <p className="text-xs text-emerald-100/90 mt-0.5 truncate">
                {committeeName}
                {village ? ` · ${village}` : ''}
              </p>
              <p className="text-[11px] text-emerald-100/80 mt-0.5 hidden sm:block">{subText}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCloseTemporary}
            aria-label="Close Notice Board"
            className="min-h-[36px] min-w-[36px] rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Meetings Feed (Newest at top) */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-[#F6F8F7] dark:bg-[#0B120F]">
          {meetings.map((m, index) => {
            const isExpanded = expandedId === m.id;
            return (
              <article
                key={m.id}
                className="bg-white dark:bg-[#131F19] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden"
              >
                <div className="p-4 sm:p-5 space-y-3">
                  {/* Meta Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {index === 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200 font-bold">
                          {lang === 'ur' ? 'تازہ ترین' : lang === 'en' ? 'Latest Notice' : 'नई बैठक'}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 font-semibold text-[#0B4F32] dark:text-emerald-400">
                        <Calendar className="w-3.5 h-3.5" />
                        {m.meetingDate}
                      </span>
                      <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300">
                        <MapPin className="w-3.5 h-3.5 text-slate-400" />
                        {m.location}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === m.id}
                      onClick={() => handleHideOne(m.id)}
                      className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <EyeOff className="w-3.5 h-3.5" />
                      <span>
                        {lang === 'ur'
                          ? 'ہوم سے چھپائیں'
                          : lang === 'en'
                          ? 'Hide from Home'
                          : 'होम से छिपाएं'}
                      </span>
                    </button>
                  </div>

                  {/* Subject */}
                  <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white leading-snug">
                    {m.subject}
                  </h3>

                  {/* Posted By & Timestamp */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <UserCheck className="w-3.5 h-3.5 text-[#0B4F32] dark:text-emerald-400" />
                      {lang === 'ur' ? 'پوسٹ کردہ:' : lang === 'en' ? 'Posted by:' : 'पदाधिकारी:'}{' '}
                      <strong className="text-slate-700 dark:text-slate-200">{m.postedByName}</strong>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      {m.createdAt.slice(0, 10)}
                    </span>
                    {m.nextMeetingDate && (
                      <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300 font-semibold">
                        <Calendar className="w-3.5 h-3.5" />
                        {lang === 'ur'
                          ? `اگلا اجلاس: ${m.nextMeetingDate}`
                          : lang === 'en'
                          ? `Next Meeting: ${m.nextMeetingDate}`
                          : `अगली बैठक: ${m.nextMeetingDate}`}
                      </span>
                    )}
                  </div>

                  {/* Meeting Photo Thumbnail (Click to Zoom Lightbox) */}
                  {m.photoUrl && (
                    <button
                      type="button"
                      onClick={() => setLightboxPhoto({ url: m.photoUrl, title: m.subject })}
                      className="group relative w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 block text-left"
                    >
                      <img
                        src={m.photoUrl}
                        alt={m.subject}
                        className="w-full max-h-60 object-cover group-hover:scale-[1.01] transition-transform"
                      />
                      <span className="absolute bottom-2 right-2 px-2.5 py-1 rounded-lg bg-black/70 text-white text-[11px] font-semibold inline-flex items-center gap-1">
                        <ZoomIn className="w-3.5 h-3.5" />
                        {lang === 'ur' ? 'تصویر بڑی دیکھیں' : lang === 'en' ? 'Tap to zoom' : 'फोटो बड़ी देखें'}
                      </span>
                    </button>
                  )}

                  {/* Quick Summary Highlights */}
                  {m.decisions && (
                    <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900/50">
                      <div className="text-xs font-bold text-[#0B4F32] dark:text-emerald-400 flex items-center gap-1.5 mb-1">
                        <CheckSquare className="w-3.5 h-3.5" />
                        {lang === 'ur' ? 'اہم فیصلے' : lang === 'en' ? 'Decisions Taken' : 'बैठक में लिए गए फैसले'}
                      </div>
                      <p className={`text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap ${!isExpanded ? 'line-clamp-3' : ''}`}>
                        {m.decisions}
                      </p>
                    </div>
                  )}

                  {/* Expanded Full Details */}
                  {isExpanded && (
                    <div className="space-y-3 pt-1">
                      {m.resolutionsPassed && (
                        <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/25 border border-sky-200/70 dark:border-sky-900/50">
                          <div className="text-xs font-bold text-sky-900 dark:text-sky-300 flex items-center gap-1.5 mb-1">
                            <FileText className="w-3.5 h-3.5" />
                            {lang === 'ur'
                              ? 'منظور شدہ تجاویز'
                              : lang === 'en'
                              ? 'Resolutions Passed'
                              : 'पास हुए प्रस्ताव'}
                          </div>
                          <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                            {m.resolutionsPassed}
                          </p>
                        </div>
                      )}

                      {m.rulesPassed && (
                        <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200/70 dark:border-amber-900/50">
                          <div className="text-xs font-bold text-amber-900 dark:text-amber-300 flex items-center gap-1.5 mb-1">
                            <Scale className="w-3.5 h-3.5" />
                            {lang === 'ur'
                              ? 'منظور شدہ قوانین و ضوابط'
                              : lang === 'en'
                              ? 'Rules & Bylaws Passed'
                              : 'पास किए गए कानून एवं नियम'}
                          </div>
                          <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                            {m.rulesPassed}
                          </p>
                        </div>
                      )}

                      {m.details && (
                        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
                          <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 mb-2">
                            <BookOpen className="w-3.5 h-3.5" />
                            {lang === 'ur'
                              ? 'مکمل تفصیلات'
                              : lang === 'en'
                              ? 'Complete Meeting Details'
                              : 'बैठक की पूरी जानकारी'}
                          </div>
                          <FormattedMeetingText text={m.details} />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Read Full Details Toggle */}
                  <div className="pt-1 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : m.id)}
                      className="text-xs font-bold text-[#0B4F32] dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                    >
                      {isExpanded ? (
                        <>
                          <ChevronUp className="w-4 h-4" />
                          {lang === 'ur' ? 'کم دکھائیں' : lang === 'en' ? 'Show Less' : 'संक्षिप्त देखें'}
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-4 h-4" />
                          {lang === 'ur'
                            ? 'مکمل معلومات پڑھیں'
                            : lang === 'en'
                            ? 'Read Full Details'
                            : 'पूरी जानकारी पढ़ें'}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>

        {/* Footer Controls */}
        <div className="px-4 sm:px-6 py-3.5 bg-white dark:bg-[#111B16] border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={hidingAll}
              onClick={handleHideAll}
              className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <EyeOff className="w-4 h-4" />
              <span>
                {lang === 'ur'
                  ? 'میرے ہوم پیج سے چھپائیں'
                  : lang === 'en'
                  ? 'Hide Notice Board from My Home'
                  : 'होम पेज से नोटिस बोर्ड छिपाएं'}
              </span>
            </button>
            <button
              type="button"
              onClick={onOpenAllMeetings}
              className="min-h-[40px] px-3.5 rounded-xl border border-emerald-200 dark:border-emerald-800 text-[#0B4F32] dark:text-emerald-400 text-xs font-bold hover:bg-emerald-50 dark:hover:bg-emerald-950/40 inline-flex items-center gap-1.5"
            >
              <BookOpen className="w-4 h-4" />
              <span>
                {lang === 'ur' ? 'تمام اجلاس دیکھیں' : lang === 'en' ? 'View All Meetings' : 'सभी बैठकें देखें'}
              </span>
            </button>
          </div>
          <button
            type="button"
            onClick={onCloseTemporary}
            className="min-h-[40px] px-4 rounded-xl bg-[#0B4F32] hover:bg-[#093d26] text-white text-xs font-bold inline-flex items-center gap-1.5"
          >
            <span>
              {lang === 'ur' ? 'ہوم پیج پر جائیں' : lang === 'en' ? 'Continue to Home' : 'होम पेज पर जाएं'}
            </span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Photo Lightbox Overlay */}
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
              className="max-h-[80vh] max-w-full rounded-xl object-contain shadow-2xl"
            />
            <p className="text-xs sm:text-sm font-semibold text-white/90 text-center">{lightboxPhoto.title}</p>
          </div>
        </div>
      )}
    </div>
  );
}
