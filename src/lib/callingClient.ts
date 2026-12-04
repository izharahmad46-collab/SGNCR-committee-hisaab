import { apiRequest, getAuthToken } from './api';
import {
  cleanupEphemeralCallSignalInFirestore,
  syncEphemeralCallSignalToFirestore,
} from './firestoreSync';

export type InAppCallType = 'in_app_audio' | 'in_app_video';

export type CallUiPhase =
  | 'idle'
  | 'outgoing_ringing'
  | 'incoming_ringing'
  | 'connecting'
  | 'connected'
  | 'ended'
  | 'unavailable'
  | 'error';

export type NetworkQuality = 'good' | 'weak' | 'reconnecting' | 'disconnected';

export interface ActiveCallSnapshot {
  phase: CallUiPhase;
  callId: string | null;
  callType: InAppCallType;
  peerUserId: string | null;
  peerName: string;
  peerUsername: string;
  peerRole: string;
  peerPhotoUrl: string;
  peerPhoneCallable: string;
  committeeId: string;
  committeeName: string;
  connectedAtMs: number | null;
  muted: boolean;
  cameraOff: boolean;
  facingMode: 'user' | 'environment';
  switchingCamera: boolean;
  networkQuality: NetworkQuality;
  isOffline: boolean;
  errorMessage: string;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
}

export interface CallingClientState {
  wsConnected: boolean;
  onlineUserIds: string[];
  hasTurnServer: boolean;
  committeeId: string;
  committeeName: string;
  call: ActiveCallSnapshot;
}

type StateListener = (state: CallingClientState) => void;

const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

function createIdleCall(): ActiveCallSnapshot {
  return {
    phase: 'idle',
    callId: null,
    callType: 'in_app_audio',
    peerUserId: null,
    peerName: '',
    peerUsername: '',
    peerRole: '',
    peerPhotoUrl: '',
    peerPhoneCallable: '',
    committeeId: '',
    committeeName: '',
    connectedAtMs: null,
    muted: false,
    cameraOff: false,
    facingMode: 'user',
    switchingCamera: false,
    networkQuality: 'good',
    isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
    errorMessage: '',
    localStream: null,
    remoteStream: null,
  };
}

class CommitteeCallingClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private intentionalClose = false;
  private pc: RTCPeerConnection | null = null;
  private pendingOfferSdp: RTCSessionDescriptionInit | null = null;
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private listeners = new Set<StateListener>();

  // Dynamic ICE configuration (fetched securely from /api/calling/ice-config)
  private cachedIceServers: RTCIceServer[] | null = null;
  private hasTurnServer = false;

  // Ringtone, vibration, and background browser notification handles
  private audioCtx: AudioContext | null = null;
  private ringInterval: number | null = null;
  private activeNotification: Notification | null = null;

  // Network recovery timers
  private iceRestartTimer: number | null = null;
  private offlineGraceTimer: number | null = null;
  private iceRestartAttempts = 0;

  private state: CallingClientState = {
    wsConnected: false,
    onlineUserIds: [],
    hasTurnServer: false,
    committeeId: '',
    committeeName: '',
    call: createIdleCall(),
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', this.handleBrowserOffline);
      window.addEventListener('online', this.handleBrowserOnline);
    }
  }

  private handleBrowserOffline = (): void => {
    this.state.call.isOffline = true;
    const phase = this.state.call.phase;
    if (
      phase === 'outgoing_ringing' ||
      phase === 'incoming_ringing' ||
      phase === 'connecting' ||
      phase === 'connected'
    ) {
      this.state.call.networkQuality = 'disconnected';
      this.state.call.errorMessage = 'Call Disconnected — Internet connection lost.';
      this.emit();

      if (this.offlineGraceTimer !== null) {
        window.clearTimeout(this.offlineGraceTimer);
      }
      this.offlineGraceTimer = window.setTimeout(() => {
        this.offlineGraceTimer = null;
        if (typeof navigator !== 'undefined' && !navigator.onLine && this.state.call.phase !== 'idle') {
          const cid = this.state.call.committeeId || this.state.committeeId;
          const callId = this.state.call.callId;
          if (cid && callId) {
            void cleanupEphemeralCallSignalInFirestore(cid, callId);
          }
          this.stopAllAlerts();
          this.cleanupPeerConnection(true);
          this.state.call.localStream = null;
          this.state.call.remoteStream = null;
          this.state.call.phase = 'error';
          this.state.call.networkQuality = 'disconnected';
          this.state.call.errorMessage =
            'Call Disconnected — Internet connection lost. Please check mobile data or Wi-Fi and try again.';
          this.emit();
        }
      }, 6000);
    }
  };

  private handleBrowserOnline = (): void => {
    this.state.call.isOffline = false;
    if (this.offlineGraceTimer !== null) {
      window.clearTimeout(this.offlineGraceTimer);
      this.offlineGraceTimer = null;
    }

    if (!this.intentionalClose && getAuthToken() && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      this.connect();
    }

    if (this.state.call.phase === 'connected' || this.state.call.phase === 'connecting') {
      if (this.pc && (this.pc.iceConnectionState === 'disconnected' || this.pc.iceConnectionState === 'failed')) {
        this.state.call.networkQuality = 'reconnecting';
        this.emit();
        void this.attemptIceRestart();
      } else {
        this.state.call.networkQuality = 'good';
        this.state.call.errorMessage = '';
        this.emit();
      }
    }
  };

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): CallingClientState {
    return {
      wsConnected: this.state.wsConnected,
      onlineUserIds: [...this.state.onlineUserIds],
      hasTurnServer: this.state.hasTurnServer,
      committeeId: this.state.committeeId,
      committeeName: this.state.committeeName,
      call: { ...this.state.call },
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  // =========================================================================
  // RINGTONE, VIBRATION & BACKGROUND BROWSER NOTIFICATIONS
  // =========================================================================

  private playToneBurst(freq1: number, freq2: number, durationMs: number, volume = 0.08): void {
    if (typeof window === 'undefined') return;
    try {
      const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioContextCtor) return;
      if (!this.audioCtx) {
        this.audioCtx = new AudioContextCtor();
      }
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }
      const ctx = this.audioCtx;
      const now = ctx.currentTime;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(volume, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationMs / 1000);
      gain.connect(ctx.destination);

      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc1.type = 'sine';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(freq1, now);
      osc2.frequency.setValueAtTime(freq2, now);
      osc1.connect(gain);
      osc2.connect(gain);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + durationMs / 1000 + 0.02);
      osc2.stop(now + durationMs / 1000 + 0.02);
    } catch {
      // Ignore Web Audio autoplay restrictions cleanly
    }
  }

  private startIncomingAlerts(callerName: string, committeeName: string, callType: InAppCallType): void {
    this.stopAllAlerts();

    const pulseRing = () => {
      // Pleasant WhatsApp-inspired double-chime cadence
      this.playToneBurst(523.25, 659.25, 360, 0.09);
      window.setTimeout(() => {
        if (this.state.call.phase === 'incoming_ringing') {
          this.playToneBurst(587.33, 783.99, 420, 0.09);
        }
      }, 420);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate([320, 160, 320]);
        } catch {
          // Ignore unsupported vibrate
        }
      }
    };

    pulseRing();
    this.ringInterval = window.setInterval(pulseRing, 2400);

    // Show native Browser Notification if user granted permission and app is backgrounded/unfocused
    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted' &&
      (document.hidden || !document.hasFocus())
    ) {
      try {
        const label = callType === 'in_app_video' ? 'Incoming Video Call' : 'Incoming Audio Call';
        const notif = new Notification(`${label} — ${callerName}`, {
          body: `${committeeName || 'Committee'} • Tap to answer or decline`,
          tag: `committee-call-${this.state.call.callId || 'ring'}`,
          requireInteraction: true,
        });
        notif.onclick = () => {
          window.focus();
          notif.close();
        };
        this.activeNotification = notif;
      } catch {
        // Ignore Notification errors on restricted mobile WebViews
      }
    }
  }

  private startOutgoingRingback(): void {
    this.stopAllAlerts();
    const pulse = () => {
      this.playToneBurst(440, 480, 650, 0.035);
    };
    pulse();
    this.ringInterval = window.setInterval(pulse, 3000);
  }

  private stopAllAlerts(): void {
    if (this.ringInterval !== null) {
      window.clearInterval(this.ringInterval);
      this.ringInterval = null;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(0);
      } catch {
        // Ignore
      }
    }
    if (this.activeNotification) {
      try {
        this.activeNotification.close();
      } catch {
        // Ignore
      }
      this.activeNotification = null;
    }
  }

  async requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }
    try {
      return await Notification.requestPermission();
    } catch {
      return Notification.permission;
    }
  }

  // =========================================================================
  // SECURE ICE / STUN / OPTIONAL TURN CONFIG
  // =========================================================================

  async loadIceConfig(force = false): Promise<RTCIceServer[]> {
    if (!force && this.cachedIceServers && this.cachedIceServers.length > 0) {
      return this.cachedIceServers;
    }
    try {
      const res = await apiRequest<{
        committeeId?: string;
        iceServers: RTCIceServer[];
        hasTurnServer?: boolean;
      }>('/api/calling/ice-config');
      if (Array.isArray(res.iceServers) && res.iceServers.length > 0) {
        this.cachedIceServers = res.iceServers;
        this.hasTurnServer = Boolean(res.hasTurnServer);
        this.state.hasTurnServer = this.hasTurnServer;
        this.emit();
        return this.cachedIceServers;
      }
    } catch {
      // Fallback to free Google STUN servers cleanly
    }
    this.cachedIceServers = FALLBACK_ICE_SERVERS;
    return FALLBACK_ICE_SERVERS;
  }

  // =========================================================================
  // WEBSOCKET CONNECTION LIFECYCLE
  // =========================================================================

  connect(): void {
    const token = getAuthToken();
    if (!token) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.intentionalClose = false;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws/calling?token=${encodeURIComponent(token)}`;

    try {
      const socket = new WebSocket(url);
      this.ws = socket;

      socket.onopen = () => {
        this.state.wsConnected = true;
        this.emit();
        void this.loadIceConfig();
      };

      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          void this.handleServerMessage(msg);
        } catch {
          // Ignore invalid JSON frames
        }
      };

      socket.onclose = () => {
        if (this.ws === socket) {
          this.ws = null;
        }
        this.state.wsConnected = false;
        this.emit();

        if (!this.intentionalClose && getAuthToken()) {
          if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, 3000);
        }
      };

      socket.onerror = () => {
        // Let onclose handle reconnect cleanly
      };
    } catch {
      this.state.wsConnected = false;
      this.emit();
    }
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.stopAllAlerts();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.offlineGraceTimer !== null) {
      window.clearTimeout(this.offlineGraceTimer);
      this.offlineGraceTimer = null;
    }
    this.cleanupPeerConnection(true);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    this.cachedIceServers = null;
    this.state = {
      wsConnected: false,
      onlineUserIds: [],
      hasTurnServer: false,
      committeeId: '',
      committeeName: '',
      call: createIdleCall(),
    };
    this.emit();
  }

  private send(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  // =========================================================================
  // ON-DEMAND CAMERA / MICROPHONE ACQUISITION & FRONT/BACK SWITCH
  // =========================================================================

  private async acquireMedia(
    callType: InAppCallType,
    facingMode: 'user' | 'environment' = 'user'
  ): Promise<MediaStream> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Microphone/Camera API is unavailable in this browser context. Use Direct Phone or WhatsApp Call instead.'
      );
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video:
          callType === 'in_app_video'
            ? {
                facingMode: { ideal: facingMode },
                width: { ideal: 640 },
                height: { ideal: 480 },
              }
            : false,
      });
    } catch {
      throw new Error(
        callType === 'in_app_video'
          ? 'Camera or microphone permission was denied. Please allow access in browser settings or use Direct Phone / WhatsApp.'
          : 'Microphone permission was denied. Please allow microphone access or use Direct Phone / WhatsApp.'
      );
    }
  }

  async switchCamera(): Promise<void> {
    if (
      this.state.call.callType !== 'in_app_video' ||
      !this.state.call.localStream ||
      this.state.call.switchingCamera
    ) {
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return;
    }

    const nextFacing: 'user' | 'environment' =
      this.state.call.facingMode === 'user' ? 'environment' : 'user';
    this.state.call.switchingCamera = true;
    this.emit();

    try {
      const newVideoStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: nextFacing },
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
      });
      const newVideoTrack = newVideoStream.getVideoTracks()[0];
      if (!newVideoTrack) {
        throw new Error('Could not open alternate camera.');
      }

      // Preserve current camera on/off state
      newVideoTrack.enabled = !this.state.call.cameraOff;

      // Seamlessly replace outgoing RTP video track without dropping the call
      if (this.pc) {
        const videoSender = this.pc
          .getSenders()
          .find((sender) => sender.track && sender.track.kind === 'video');
        if (videoSender) {
          await videoSender.replaceTrack(newVideoTrack);
        }
      }

      // Stop old video tracks & compose fresh MediaStream so <video> rebinds immediately
      const oldStream = this.state.call.localStream;
      const existingAudioTracks = oldStream ? oldStream.getAudioTracks() : [];
      if (oldStream) {
        for (const oldVideoTrack of oldStream.getVideoTracks()) {
          try {
            oldVideoTrack.stop();
          } catch {
            // Ignore
          }
        }
      }

      const updatedStream = new MediaStream([...existingAudioTracks, newVideoTrack]);
      this.state.call.localStream = updatedStream;
      this.state.call.facingMode = nextFacing;
      this.state.call.switchingCamera = false;
      this.emit();
    } catch {
      // Gracefully recover if device only has 1 camera (e.g. desktop webcam)
      this.state.call.switchingCamera = false;
      this.emit();
    }
  }

  // =========================================================================
  // WEBRTC PEER CONNECTION & NETWORK RECOVERY (ICE RESTART)
  // =========================================================================

  private createPeerConnection(
    callId: string,
    localStream: MediaStream,
    iceServers: RTCIceServer[]
  ): RTCPeerConnection {
    this.cleanupPeerConnection(false);

    const pc = new RTCPeerConnection({
      iceServers: iceServers.length > 0 ? iceServers : FALLBACK_ICE_SERVERS,
      iceCandidatePoolSize: 4,
    });
    this.pc = pc;
    this.iceRestartAttempts = 0;

    for (const track of localStream.getTracks()) {
      pc.addTrack(track, localStream);
    }

    const remoteStream = new MediaStream();
    this.state.call.remoteStream = remoteStream;

    pc.ontrack = (event) => {
      if (event.streams && event.streams[0]) {
        this.state.call.remoteStream = event.streams[0];
      } else {
        remoteStream.addTrack(event.track);
        this.state.call.remoteStream = remoteStream;
      }
      this.emit();
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.send({
          type: 'call:ice',
          callId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState;
      if (iceState === 'connected' || iceState === 'completed') {
        if (this.iceRestartTimer !== null) {
          window.clearTimeout(this.iceRestartTimer);
          this.iceRestartTimer = null;
        }
        this.iceRestartAttempts = 0;
        this.state.call.networkQuality = 'good';
        this.state.call.phase = 'connected';
        if (!this.state.call.connectedAtMs) {
          this.state.call.connectedAtMs = Date.now();
        }
        this.state.call.errorMessage = '';
        this.emit();
      } else if (iceState === 'disconnected') {
        this.state.call.networkQuality = 'reconnecting';
        this.emit();
        if (this.iceRestartTimer === null) {
          this.iceRestartTimer = window.setTimeout(() => {
            this.iceRestartTimer = null;
            if (this.pc === pc && pc.iceConnectionState === 'disconnected') {
              void this.attemptIceRestart();
            }
          }, 2500);
        }
      } else if (iceState === 'failed') {
        if (this.iceRestartAttempts < 2 && navigator.onLine) {
          this.state.call.networkQuality = 'reconnecting';
          this.emit();
          void this.attemptIceRestart();
        } else {
          this.state.call.networkQuality = 'disconnected';
          this.state.call.phase = 'error';
          this.state.call.errorMessage =
            'Call Disconnected — Weak or blocked network prevented audio/video connection. Try again or use Direct Phone / WhatsApp.';
          this.emit();
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        this.state.call.phase = 'connected';
        this.state.call.networkQuality = 'good';
        if (!this.state.call.connectedAtMs) {
          this.state.call.connectedAtMs = Date.now();
        }
        this.emit();
      } else if (pc.connectionState === 'failed') {
        if (this.iceRestartAttempts >= 2 || !navigator.onLine) {
          this.state.call.networkQuality = 'disconnected';
          this.state.call.phase = 'error';
          this.state.call.errorMessage = !navigator.onLine
            ? 'Call Disconnected — Internet connection lost.'
            : 'Call Disconnected — Could not maintain audio/video connection on this network.';
          this.emit();
        }
      }
    };

    return pc;
  }

  private async attemptIceRestart(): Promise<void> {
    if (!this.pc || !this.state.call.callId || this.iceRestartAttempts >= 2) return;
    this.iceRestartAttempts += 1;
    try {
      const offer = await this.pc.createOffer({ iceRestart: true });
      await this.pc.setLocalDescription(offer);
      this.send({
        type: 'call:renegotiate',
        callId: this.state.call.callId,
        sdp: offer,
      });
    } catch {
      // Ignore renegotiation failure; oniceconnectionstatechange will handle fallback
    }
  }

  private async flushPendingIce(): Promise<void> {
    if (!this.pc || !this.pc.remoteDescription) return;
    const queued = [...this.pendingIceCandidates];
    this.pendingIceCandidates = [];
    for (const cand of queued) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // Ignore stale ICE candidates
      }
    }
  }

  private cleanupPeerConnection(stopLocal = true): void {
    if (this.iceRestartTimer !== null) {
      window.clearTimeout(this.iceRestartTimer);
      this.iceRestartTimer = null;
    }
    if (this.pc) {
      try {
        this.pc.ontrack = null;
        this.pc.onicecandidate = null;
        this.pc.onconnectionstatechange = null;
        this.pc.oniceconnectionstatechange = null;
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }
    if (stopLocal && this.state.call.localStream) {
      for (const track of this.state.call.localStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
    }
    this.pendingIceCandidates = [];
    this.pendingOfferSdp = null;
    this.iceRestartAttempts = 0;
  }

  // =========================================================================
  // CALL ACTIONS (INITIATE, ACCEPT, REJECT, HANGUP, MUTE, CAMERA)
  // =========================================================================

  async startOutgoingCall(params: {
    targetUserId: string;
    targetName: string;
    targetUsername?: string;
    targetRole: string;
    targetPhotoUrl?: string;
    targetPhoneCallable?: string;
    committeeId?: string;
    committeeName?: string;
    callType: InAppCallType;
  }): Promise<void> {
    if (this.state.call.phase !== 'idle') {
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.state.call = {
        ...createIdleCall(),
        phase: 'error',
        callType: params.callType,
        peerUserId: params.targetUserId,
        peerName: params.targetName,
        peerUsername: params.targetUsername || '',
        peerRole: params.targetRole,
        peerPhotoUrl: params.targetPhotoUrl || '',
        peerPhoneCallable: params.targetPhoneCallable || '',
        committeeId: params.committeeId || this.state.committeeId,
        committeeName: params.committeeName || this.state.committeeName,
        networkQuality: 'disconnected',
        isOffline: true,
        errorMessage: 'Call Disconnected — Internet connection lost. Please turn on Mobile Data or Wi-Fi.',
      };
      this.emit();
      return;
    }

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.connect();
    }

    const callId = `call_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const activeCommitteeId = params.committeeId || this.state.committeeId;
    const activeCommitteeName = params.committeeName || this.state.committeeName;

    this.state.call = {
      ...createIdleCall(),
      phase: 'outgoing_ringing',
      callId,
      callType: params.callType,
      peerUserId: params.targetUserId,
      peerName: params.targetName,
      peerUsername: params.targetUsername || '',
      peerRole: params.targetRole,
      peerPhotoUrl: params.targetPhotoUrl || '',
      peerPhoneCallable: params.targetPhoneCallable || '',
      committeeId: activeCommitteeId,
      committeeName: activeCommitteeName,
      facingMode: 'user',
      networkQuality: 'good',
    };
    this.emit();

    try {
      const [iceServers, localStream] = await Promise.all([
        this.loadIceConfig(),
        this.acquireMedia(params.callType, 'user'),
      ]);
      this.state.call.localStream = localStream;
      const pc = this.createPeerConnection(callId, localStream, iceServers);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const sent = this.send({
        type: 'call:offer',
        callId,
        targetUserId: params.targetUserId,
        callType: params.callType,
        sdp: offer,
      });

      if (!sent) {
        throw new Error('Calling signaling connection is offline. Please try again or use Phone / WhatsApp.');
      }

      this.startOutgoingRingback();

      // Best-effort ephemeral Firestore signaling mirror (automatically deleted on call end)
      if (activeCommitteeId) {
        void syncEphemeralCallSignalToFirestore({
          callId,
          committeeId: activeCommitteeId,
          callType: params.callType,
          callerName: 'Committee Member',
          calleeUid: params.targetUserId,
          calleeName: params.targetName,
          committeeName: activeCommitteeName,
          status: 'ringing',
          offerSdp: offer.sdp ? offer.sdp.slice(0, 15000) : undefined,
        });
      }

      this.emit();
    } catch (err: any) {
      this.stopAllAlerts();
      this.cleanupPeerConnection(true);
      this.state.call.localStream = null;
      this.state.call.remoteStream = null;
      this.state.call.phase = 'error';
      this.state.call.errorMessage = err?.message || 'Unable to start in-app call.';
      this.emit();
    }
  }

  async acceptIncomingCall(): Promise<void> {
    if (this.state.call.phase !== 'incoming_ringing' || !this.state.call.callId || !this.pendingOfferSdp) {
      return;
    }

    this.stopAllAlerts();
    const callId = this.state.call.callId;
    const callType = this.state.call.callType;
    const offerSdp = this.pendingOfferSdp;
    const cid = this.state.call.committeeId || this.state.committeeId;

    this.state.call.phase = 'connecting';
    this.emit();

    try {
      const [iceServers, localStream] = await Promise.all([
        this.loadIceConfig(),
        this.acquireMedia(callType, 'user'),
      ]);
      this.state.call.localStream = localStream;
      const pc = this.createPeerConnection(callId, localStream, iceServers);

      await pc.setRemoteDescription(new RTCSessionDescription(offerSdp));
      await this.flushPendingIce();

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      this.send({
        type: 'call:answer',
        callId,
        sdp: answer,
      });

      if (cid && this.state.call.peerUserId) {
        void syncEphemeralCallSignalToFirestore({
          callId,
          committeeId: cid,
          callType,
          callerName: this.state.call.peerName,
          calleeUid: this.state.call.peerUserId,
          calleeName: 'Self',
          status: 'answered',
          answerSdp: answer.sdp ? answer.sdp.slice(0, 15000) : undefined,
          isUpdate: true,
        });
      }

      this.state.call.phase = 'connected';
      this.state.call.connectedAtMs = Date.now();
      this.emit();
    } catch (err: any) {
      this.stopAllAlerts();
      this.send({ type: 'call:decline', callId, reason: 'Media permission denied' });
      if (cid) void cleanupEphemeralCallSignalInFirestore(cid, callId);
      this.cleanupPeerConnection(true);
      this.state.call.localStream = null;
      this.state.call.remoteStream = null;
      this.state.call.phase = 'error';
      this.state.call.errorMessage = err?.message || 'Unable to answer call.';
      this.emit();
    }
  }

  declineIncomingCall(): void {
    this.stopAllAlerts();
    const callId = this.state.call.callId;
    const cid = this.state.call.committeeId || this.state.committeeId;
    if (callId) {
      this.send({ type: 'call:decline', callId, reason: 'Call rejected' });
      if (cid) void cleanupEphemeralCallSignalInFirestore(cid, callId);
    }
    this.cleanupPeerConnection(true);
    this.state.call = createIdleCall();
    this.emit();
  }

  hangup(): void {
    this.stopAllAlerts();
    const callId = this.state.call.callId;
    const cid = this.state.call.committeeId || this.state.committeeId;
    if (
      callId &&
      (this.state.call.phase === 'outgoing_ringing' ||
        this.state.call.phase === 'connecting' ||
        this.state.call.phase === 'connected')
    ) {
      this.send({ type: 'call:hangup', callId });
    }
    if (cid && callId) {
      void cleanupEphemeralCallSignalInFirestore(cid, callId);
    }
    this.cleanupPeerConnection(true);
    this.state.call = createIdleCall();
    this.emit();
  }

  dismissOverlay(): void {
    this.stopAllAlerts();
    const callId = this.state.call.callId;
    const cid = this.state.call.committeeId || this.state.committeeId;
    if (cid && callId) {
      void cleanupEphemeralCallSignalInFirestore(cid, callId);
    }
    this.cleanupPeerConnection(true);
    this.state.call = createIdleCall();
    this.emit();
  }

  toggleMute(): void {
    const stream = this.state.call.localStream;
    if (!stream) return;
    const nextMuted = !this.state.call.muted;
    for (const track of stream.getAudioTracks()) {
      track.enabled = !nextMuted;
    }
    this.state.call.muted = nextMuted;
    this.emit();
  }

  toggleCamera(): void {
    const stream = this.state.call.localStream;
    if (!stream) return;
    const nextOff = !this.state.call.cameraOff;
    for (const track of stream.getVideoTracks()) {
      track.enabled = !nextOff;
    }
    this.state.call.cameraOff = nextOff;
    this.emit();
  }

  // =========================================================================
  // SERVER SIGNALING MESSAGE HANDLER
  // =========================================================================

  private async handleServerMessage(msg: any): Promise<void> {
    const type = String(msg?.type || '');

    if (type === 'connected' || type === 'presence:update') {
      if (msg.committeeId) this.state.committeeId = String(msg.committeeId);
      if (msg.committeeName) this.state.committeeName = String(msg.committeeName);
      if (Array.isArray(msg.onlineUserIds)) {
        this.state.onlineUserIds = msg.onlineUserIds.map(String);
      }
      this.emit();
      return;
    }

    if (type === 'call:incoming') {
      if (this.state.call.phase !== 'idle') {
        this.send({ type: 'call:decline', callId: msg.callId, reason: 'Participant is busy on another call' });
        return;
      }
      this.pendingOfferSdp = msg.sdp || null;
      this.pendingIceCandidates = [];
      const callType: InAppCallType = msg.callType === 'in_app_video' ? 'in_app_video' : 'in_app_audio';
      const callerName = String(msg.fromName || 'Committee Member');
      const committeeName = String(msg.committeeName || this.state.committeeName || '');

      this.state.call = {
        ...createIdleCall(),
        phase: 'incoming_ringing',
        callId: String(msg.callId || ''),
        callType,
        peerUserId: String(msg.fromUserId || ''),
        peerName: callerName,
        peerUsername: String(msg.fromUsername || ''),
        peerRole: String(msg.fromRole || 'member'),
        peerPhotoUrl: String(msg.fromPhotoUrl || ''),
        committeeId: String(msg.committeeId || this.state.committeeId || ''),
        committeeName,
      };
      this.emit();
      this.startIncomingAlerts(callerName, committeeName, callType);
      return;
    }

    if (type === 'call:ringing') {
      if (msg.callId && this.state.call.callId === msg.callId) {
        this.state.call.phase = 'outgoing_ringing';
        this.emit();
      }
      return;
    }

    if (type === 'call:answered') {
      this.stopAllAlerts();
      if (this.pc && msg.sdp && this.state.call.callId === msg.callId) {
        try {
          await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          await this.flushPendingIce();
          this.state.call.phase = 'connected';
          this.state.call.networkQuality = 'good';
          this.state.call.connectedAtMs = Date.now();
          this.emit();
        } catch {
          this.state.call.phase = 'error';
          this.state.call.errorMessage = 'Failed to negotiate WebRTC answer.';
          this.emit();
        }
      }
      return;
    }

    if (type === 'call:renegotiate') {
      if (this.pc && msg.sdp && this.state.call.callId === msg.callId) {
        try {
          await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          this.send({
            type: 'call:renegotiate_answer',
            callId: msg.callId,
            sdp: answer,
          });
        } catch {
          // Ignore transient renegotiation failure
        }
      }
      return;
    }

    if (type === 'call:renegotiate_answer') {
      if (this.pc && msg.sdp && this.state.call.callId === msg.callId) {
        try {
          await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        } catch {
          // Ignore transient answer errors
        }
      }
      return;
    }

    if (type === 'call:ice') {
      if (msg.candidate && this.state.call.callId === msg.callId) {
        if (this.pc && this.pc.remoteDescription) {
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          } catch {
            // Ignore ICE errors
          }
        } else {
          this.pendingIceCandidates.push(msg.candidate);
        }
      }
      return;
    }

    if (type === 'call:unavailable') {
      if (this.state.call.callId === msg.callId || !msg.callId) {
        this.stopAllAlerts();
        const cid = this.state.call.committeeId || this.state.committeeId;
        if (cid && msg.callId) void cleanupEphemeralCallSignalInFirestore(cid, String(msg.callId));
        this.cleanupPeerConnection(true);
        this.state.call.localStream = null;
        this.state.call.remoteStream = null;
        this.state.call.phase = 'unavailable';
        this.state.call.errorMessage = String(
          msg.error || 'Member is currently offline in the app. Use Direct Phone or WhatsApp Call instead.'
        );
        this.emit();
      }
      return;
    }

    if (type === 'call:declined') {
      if (this.state.call.callId === msg.callId) {
        this.stopAllAlerts();
        const cid = this.state.call.committeeId || this.state.committeeId;
        if (cid && msg.callId) void cleanupEphemeralCallSignalInFirestore(cid, String(msg.callId));
        this.cleanupPeerConnection(true);
        this.state.call.localStream = null;
        this.state.call.remoteStream = null;
        this.state.call.phase = 'ended';
        this.state.call.errorMessage = String(msg.reason || 'Call rejected by recipient.');
        this.emit();
      }
      return;
    }

    if (type === 'call:missed') {
      if (this.state.call.callId === msg.callId) {
        this.stopAllAlerts();
        const cid = this.state.call.committeeId || this.state.committeeId;
        if (cid && msg.callId) void cleanupEphemeralCallSignalInFirestore(cid, String(msg.callId));
        this.cleanupPeerConnection(true);
        this.state.call.localStream = null;
        this.state.call.remoteStream = null;
        this.state.call.phase = 'ended';
        this.state.call.errorMessage = String(msg.reason || 'Missed Call — No answer.');
        this.emit();
      }
      return;
    }

    if (type === 'call:ended') {
      if (this.state.call.callId === msg.callId) {
        this.stopAllAlerts();
        const cid = this.state.call.committeeId || this.state.committeeId;
        if (cid && msg.callId) void cleanupEphemeralCallSignalInFirestore(cid, String(msg.callId));
        this.cleanupPeerConnection(true);
        this.state.call.localStream = null;
        this.state.call.remoteStream = null;
        this.state.call.phase = 'ended';
        this.state.call.errorMessage = msg.reason ? String(msg.reason) : 'Call ended.';
        this.emit();
      }
      return;
    }

    if (type === 'call:error') {
      if (this.state.call.phase !== 'idle') {
        this.stopAllAlerts();
        const cid = this.state.call.committeeId || this.state.committeeId;
        if (cid && this.state.call.callId) {
          void cleanupEphemeralCallSignalInFirestore(cid, this.state.call.callId);
        }
        this.cleanupPeerConnection(true);
        this.state.call.localStream = null;
        this.state.call.remoteStream = null;
        this.state.call.phase = 'error';
        this.state.call.errorMessage = String(msg.error || 'Call signaling error.');
        this.emit();
      }
    }
  }
}

export const callingClient = new CommitteeCallingClient();
