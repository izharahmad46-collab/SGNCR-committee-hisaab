import React, { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  MessageCircle,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneCall,
  PhoneOff,
  Shield,
  SwitchCamera,
  Video,
  VideoOff,
  WifiOff,
  X,
} from 'lucide-react';
import { callingClient, type ActiveCallSnapshot } from '../lib/callingClient';

interface WebRTCCallOverlayProps {
  call: ActiveCallSnapshot;
  committeeName?: string;
}

function formatDuration(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatRoleLabel(role: string): string {
  if (role === 'owner') return 'Owner';
  if (role === 'admin_main') return 'Primary Admin';
  if (role === 'admin_secondary') return 'Secondary Admin';
  if (role === 'committee_admin') return 'Committee Admin';
  return 'Member';
}

export const WebRTCCallOverlay: React.FC<WebRTCCallOverlayProps> = ({
  call,
  committeeName,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [isExpandedFullScreen, setIsExpandedFullScreen] = useState(false);

  const effectiveCommitteeName = call.committeeName || committeeName || 'Committee Call';
  const isVideo = call.callType === 'in_app_video';
  const isTerminal =
    call.phase === 'ended' || call.phase === 'unavailable' || call.phase === 'error';

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = call.localStream;
    }
  }, [call.localStream, call.phase, call.facingMode, isExpandedFullScreen]);

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = call.remoteStream;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = call.remoteStream;
    }
  }, [call.remoteStream, call.phase, isExpandedFullScreen]);

  useEffect(() => {
    if (call.phase !== 'connected' || !call.connectedAtMs) {
      setElapsedSec(0);
      return;
    }
    const tick = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - call.connectedAtMs!) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [call.phase, call.connectedAtMs]);

  useEffect(() => {
    if (call.phase === 'idle') {
      setIsExpandedFullScreen(false);
    }
  }, [call.phase]);

  const toggleFullScreen = async () => {
    const next = !isExpandedFullScreen;
    setIsExpandedFullScreen(next);
    try {
      if (next && containerRef.current && containerRef.current.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      } else if (!next && document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Viewport full-screen state still works cleanly even if native Fullscreen API is blocked in iframe
    }
  };

  if (call.phase === 'idle') {
    return null;
  }

  const peerInitial = (call.peerName || 'C').slice(0, 1).toUpperCase();
  const hasRemoteVideoTrack = Boolean(
    call.remoteStream && call.remoteStream.getVideoTracks().length > 0
  );

  // =========================================================================
  // WHATSAPP-STYLE FULL-SCREEN INCOMING CALL SCREEN (MOBILE & DESKTOP)
  // =========================================================================
  if (call.phase === 'incoming_ringing') {
    return (
      <div className="fixed inset-0 z-[80] h-dvh w-screen bg-slate-950/95 backdrop-blur-md flex items-center justify-center p-4">
        <div className="w-full max-w-md h-full max-h-[680px] rounded-3xl border border-emerald-800/60 bg-gradient-to-b from-slate-900 via-slate-900 to-emerald-950/80 text-white shadow-2xl flex flex-col justify-between p-6 sm:p-8">
          {/* Top Call Type & Committee Identity */}
          <div className="text-center space-y-2 pt-2">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold tracking-wide uppercase">
              {isVideo ? (
                <Video className="w-3.5 h-3.5 animate-pulse" />
              ) : (
                <PhoneCall className="w-3.5 h-3.5 animate-pulse" />
              )}
              Incoming {isVideo ? 'Video Call' : 'Audio Call'}
            </div>
            <p className="text-xs font-medium text-slate-300 truncate px-2">
              {effectiveCommitteeName}
            </p>
          </div>

          {/* Caller Avatar / Photo + Name + User ID */}
          <div className="flex flex-col items-center text-center space-y-4 my-4">
            <div className="relative">
              <div className="absolute -inset-3 rounded-full bg-emerald-500/20 animate-ping" />
              <div className="relative w-28 h-28 rounded-full border-2 border-emerald-400/70 bg-slate-800 overflow-hidden flex items-center justify-center shadow-xl">
                {call.peerPhotoUrl ? (
                  <img
                    src={call.peerPhotoUrl}
                    alt={call.peerName}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-4xl font-bold text-emerald-300">{peerInitial}</span>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <h2 className="text-2xl font-bold text-white tracking-tight">
                {call.peerName}
              </h2>
              <p className="text-xs text-slate-300 flex items-center justify-center gap-2">
                {call.peerUsername && (
                  <span className="font-mono text-emerald-300">@{call.peerUsername}</span>
                )}
                <span>•</span>
                <span>{formatRoleLabel(call.peerRole)}</span>
              </p>
            </div>

            <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
              <Shield className="w-3.5 h-3.5 text-emerald-400" />
              Same-committee encrypted WebRTC call
            </div>
          </div>

          {/* Large Rural-Friendly Reject / Accept Buttons */}
          <div className="grid grid-cols-2 gap-6 pb-4">
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => callingClient.declineIncomingCall()}
                className="w-16 h-16 rounded-full bg-red-600 hover:bg-red-700 active:scale-95 text-white flex items-center justify-center shadow-lg shadow-red-900/40 transition-transform"
                aria-label="Reject Call"
              >
                <PhoneOff className="w-7 h-7" />
              </button>
              <span className="text-xs font-semibold text-red-300">Reject</span>
            </div>

            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => void callingClient.acceptIncomingCall()}
                className="w-16 h-16 rounded-full bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white flex items-center justify-center shadow-lg shadow-emerald-900/40 transition-transform animate-pulse"
                aria-label="Accept Call"
              >
                {isVideo ? <Video className="w-7 h-7" /> : <Phone className="w-7 h-7" />}
              </button>
              <span className="text-xs font-semibold text-emerald-300">Accept</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // ACTIVE / CONNECTING / ENDED AUDIO & VIDEO CALL SCREEN
  // =========================================================================
  const cleanDigits = call.peerPhoneCallable.replace(/\D/g, '');
  const waDigits = cleanDigits.length === 10 ? `91${cleanDigits}` : cleanDigits;

  const statusText = (() => {
    if (call.phase === 'outgoing_ringing') return 'Ringing...';
    if (call.phase === 'connecting') return 'Connecting...';
    if (call.phase === 'connected') return `Connected • ${formatDuration(elapsedSec)}`;
    if (call.phase === 'unavailable') return 'Offline in App';
    if (call.phase === 'ended') return 'Call Ended';
    if (call.phase === 'error') return 'Call Disconnected';
    return '';
  })();

  return (
    <div
      ref={containerRef}
      className={`fixed inset-0 z-[80] bg-slate-950/95 flex items-center justify-center ${
        isExpandedFullScreen ? 'p-0' : 'p-0 sm:p-4'
      }`}
    >
      <div
        className={`w-full bg-slate-900 text-white flex flex-col overflow-hidden shadow-2xl ${
          isExpandedFullScreen
            ? 'h-dvh w-screen rounded-none border-0'
            : 'h-dvh sm:h-auto sm:max-h-[90dvh] sm:max-w-3xl sm:rounded-2xl sm:border sm:border-slate-700'
        }`}
      >
        {/* Top Bar */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800 bg-slate-900/95 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full bg-emerald-900/60 border border-emerald-700/50 overflow-hidden flex items-center justify-center shrink-0">
              {call.peerPhotoUrl ? (
                <img
                  src={call.peerPhotoUrl}
                  alt={call.peerName}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-sm font-bold text-emerald-300">{peerInitial}</span>
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <p className="text-sm sm:text-base font-bold text-white truncate">{call.peerName}</p>
                {call.peerUsername && (
                  <span className="hidden sm:inline text-xs font-mono text-slate-400">
                    @{call.peerUsername}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 tabular-nums truncate">
                {effectiveCommitteeName} •{' '}
                <span
                  className={
                    call.phase === 'connected'
                      ? 'text-emerald-400 font-semibold'
                      : call.phase === 'error'
                      ? 'text-red-400 font-semibold'
                      : 'text-slate-300'
                  }
                >
                  {statusText}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isVideo && !isTerminal && (
              <button
                type="button"
                onClick={() => void toggleFullScreen()}
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
                title={isExpandedFullScreen ? 'Exit full screen' : 'Full screen video'}
                aria-label={isExpandedFullScreen ? 'Exit full screen' : 'Full screen video'}
              >
                {isExpandedFullScreen ? (
                  <Minimize2 className="w-4 h-4" />
                ) : (
                  <Maximize2 className="w-4 h-4" />
                )}
              </button>
            )}
            {isTerminal && (
              <button
                type="button"
                onClick={() => callingClient.dismissOverlay()}
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800"
                aria-label="Close call window"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>

        {/* Weak Network / Internet Disconnected Status Banner */}
        {(call.networkQuality === 'reconnecting' ||
          call.networkQuality === 'weak' ||
          call.networkQuality === 'disconnected' ||
          call.isOffline) &&
          !isTerminal && (
            <div
              className={`px-4 py-2 text-xs font-semibold flex items-center justify-center gap-2 shrink-0 ${
                call.networkQuality === 'disconnected' || call.isOffline
                  ? 'bg-red-600/90 text-white'
                  : 'bg-amber-600/90 text-white'
              }`}
            >
              <WifiOff className="w-4 h-4 shrink-0" />
              <span>
                {call.networkQuality === 'disconnected' || call.isOffline
                  ? 'Call Disconnected — Internet connection lost. Checking network...'
                  : 'Weak network detected — Reconnecting audio/video...'}
              </span>
            </div>
          )}

        {/* Media Stage */}
        <div className="relative flex-1 bg-slate-950 min-h-[300px] sm:min-h-[380px] flex items-center justify-center overflow-hidden">
          <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

          {isVideo && !isTerminal ? (
            <div className="relative w-full h-full min-h-[300px] sm:min-h-[420px] bg-slate-950">
              {/* Remote Live Video */}
              <video
                ref={remoteVideoRef}
                autoPlay
                playsInline
                className="w-full h-full object-cover"
              />

              {/* Waiting / No Remote Video Placeholder */}
              {!hasRemoteVideoTrack && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/85 text-center p-6 space-y-3">
                  <div className="w-24 h-24 rounded-full border-2 border-emerald-500/50 bg-slate-800 overflow-hidden flex items-center justify-center">
                    {call.peerPhotoUrl ? (
                      <img
                        src={call.peerPhotoUrl}
                        alt={call.peerName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className="text-3xl font-bold text-emerald-300">{peerInitial}</span>
                    )}
                  </div>
                  <p className="text-base font-bold text-white">{call.peerName}</p>
                  <p className="text-xs text-slate-400">
                    {call.phase === 'connected'
                      ? 'Waiting for remote video stream...'
                      : 'Calling participant on video...'}
                  </p>
                </div>
              )}

              {/* Local Camera PiP Preview */}
              <div className="absolute bottom-4 right-4 w-28 sm:w-40 aspect-[3/4] sm:aspect-video rounded-xl overflow-hidden border-2 border-slate-600/80 bg-slate-900 shadow-2xl">
                <video
                  ref={localVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className={`w-full h-full object-cover ${
                    call.facingMode === 'user' ? '-scale-x-100' : ''
                  } ${call.cameraOff ? 'opacity-0' : 'opacity-100'}`}
                />
                {call.cameraOff && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900 text-slate-400 text-[11px] font-medium gap-1">
                    <VideoOff className="w-5 h-5" />
                    Camera Off
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="text-center space-y-4 max-w-md p-6">
              <div className="relative mx-auto w-28 h-28">
                {call.phase === 'outgoing_ringing' && (
                  <div className="absolute -inset-2 rounded-full bg-emerald-500/20 animate-ping" />
                )}
                <div className="relative w-28 h-28 rounded-full bg-emerald-900/50 border-2 border-emerald-600/60 overflow-hidden flex items-center justify-center text-3xl font-bold text-emerald-300 shadow-lg">
                  {call.peerPhotoUrl ? (
                    <img
                      src={call.peerPhotoUrl}
                      alt={call.peerName}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    peerInitial
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <p className="text-xl font-bold text-white">{call.peerName}</p>
                <p className="text-xs text-slate-400">
                  {call.peerUsername ? `@${call.peerUsername} • ` : ''}
                  {formatRoleLabel(call.peerRole)}
                </p>
              </div>

              {call.phase === 'connected' && (
                <p className="text-2xl font-mono font-bold tabular-nums text-emerald-400">
                  {formatDuration(elapsedSec)}
                </p>
              )}

              {call.errorMessage ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/40 px-4 py-3 text-xs text-amber-200 leading-relaxed">
                  {call.errorMessage}
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  {call.phase === 'connected'
                    ? 'Committee Audio Call Active'
                    : call.phase === 'connecting'
                    ? 'Establishing secure audio connection...'
                    : 'Ringing inside committee...'}
                </p>
              )}

              {isTerminal && cleanDigits.length >= 10 && (
                <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
                  <a
                    href={`tel:${call.peerPhoneCallable}`}
                    className="px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Phone className="w-4 h-4" />
                    Direct Phone Call
                  </a>
                  <a
                    href={`https://wa.me/${waDigits}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <MessageCircle className="w-4 h-4 text-emerald-400" />
                    WhatsApp Call
                  </a>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Large Rural-Friendly Controls Footer */}
        <div className="px-4 sm:px-6 py-4 sm:py-5 border-t border-slate-800 bg-slate-900 shrink-0">
          {!isTerminal ? (
            <div className="flex items-center justify-center gap-4 sm:gap-6 flex-wrap">
              {/* Mute / Unmute */}
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => callingClient.toggleMute()}
                  className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
                    call.muted
                      ? 'bg-amber-600 text-white'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
                  }`}
                  title={call.muted ? 'Unmute microphone' : 'Mute microphone'}
                  aria-label={call.muted ? 'Unmute microphone' : 'Mute microphone'}
                >
                  {call.muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
                </button>
                <span className="text-[11px] font-medium text-slate-300">
                  {call.muted ? 'Unmute' : 'Mute'}
                </span>
              </div>

              {/* Camera On/Off (Video Calls) */}
              {isVideo && (
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => callingClient.toggleCamera()}
                    className={`w-14 h-14 rounded-full flex items-center justify-center transition-colors ${
                      call.cameraOff
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
                    }`}
                    title={call.cameraOff ? 'Turn camera on' : 'Turn camera off'}
                    aria-label={call.cameraOff ? 'Turn camera on' : 'Turn camera off'}
                  >
                    {call.cameraOff ? (
                      <VideoOff className="w-6 h-6" />
                    ) : (
                      <Video className="w-6 h-6" />
                    )}
                  </button>
                  <span className="text-[11px] font-medium text-slate-300">
                    {call.cameraOff ? 'Cam Off' : 'Camera'}
                  </span>
                </div>
              )}

              {/* Front / Back Camera Switch (Video Calls) */}
              {isVideo && (
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    disabled={call.switchingCamera}
                    onClick={() => void callingClient.switchCamera()}
                    className="w-14 h-14 rounded-full bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100 flex items-center justify-center transition-colors"
                    title="Switch between Front and Back Camera"
                    aria-label="Switch Camera"
                  >
                    <SwitchCamera
                      className={`w-6 h-6 ${call.switchingCamera ? 'animate-spin' : ''}`}
                    />
                  </button>
                  <span className="text-[11px] font-medium text-slate-300">
                    {call.facingMode === 'user' ? 'Back Cam' : 'Front Cam'}
                  </span>
                </div>
              )}

              {/* End Call */}
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => callingClient.hangup()}
                  className="w-14 h-14 rounded-full bg-red-600 hover:bg-red-700 active:scale-95 text-white flex items-center justify-center shadow-lg shadow-red-900/40 transition-transform"
                  title="End Call"
                  aria-label="End Call"
                >
                  <PhoneOff className="w-6 h-6" />
                </button>
                <span className="text-[11px] font-semibold text-red-300">End Call</span>
              </div>
            </div>
          ) : (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => callingClient.dismissOverlay()}
                className="px-6 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-semibold"
              >
                Close Call Screen
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
