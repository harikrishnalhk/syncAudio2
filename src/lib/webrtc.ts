import type {
  ChannelMode,
  IcePathType,
  NetworkMode,
  PeerConnectionStatus,
  SignalCandidatePayload,
  SignalDescriptionPayload,
} from '../../shared/protocol';
import {
  clampSyncTrimMs,
  optimizeOpusSdp,
  trimMsToDelaySeconds,
} from './audioSync';
import type { SignalingClient } from './signalingClient';

export function getRtcConfiguration(mode: NetworkMode): RTCConfiguration {
  if (mode === 'lan-p2p') {
    return {
      iceServers: [],
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    };
  }
  return {
    iceServers: [
      { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    ],
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
  };
}

interface MasterPeerEntry {
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  pendingCandidates: SignalCandidatePayload[];
  remoteDescriptionSet: boolean;
}

/**
 * WebRTC Star-Topology Broadcaster for the Master device.
 * Maintains up to 16 dedicated RTCPeerConnections + low-latency DataChannels.
 */
export class MasterBroadcaster {
  private signaling: SignalingClient;
  private networkMode: NetworkMode;
  private stream: MediaStream | null = null;
  private peers = new Map<string, MasterPeerEntry>();

  constructor(signaling: SignalingClient, networkMode: NetworkMode) {
    this.signaling = signaling;
    this.networkMode = networkMode;
  }

  setNetworkMode(mode: NetworkMode): void {
    this.networkMode = mode;
  }

  setStream(stream: MediaStream | null): void {
    this.stream = stream;
    const newTrack = stream?.getAudioTracks()[0] ?? null;

    for (const entry of this.peers.values()) {
      const audioSender = entry.pc
        .getSenders()
        .find((s) => s.track?.kind === 'audio' || s.track === null);
      if (audioSender && newTrack) {
        void audioSender.replaceTrack(newTrack).catch(() => {});
      }
    }
  }

  async connectListener(listenerId: string): Promise<void> {
    this.removeListener(listenerId);

    const pc = new RTCPeerConnection(getRtcConfiguration(this.networkMode));
    const entry: MasterPeerEntry = {
      pc,
      dc: null,
      pendingCandidates: [],
      remoteDescriptionSet: false,
    };
    this.peers.set(listenerId, entry);

    if (this.stream) {
      const audioTrack = this.stream.getAudioTracks()[0];
      if (audioTrack) {
        const sender = pc.addTrack(audioTrack, this.stream);
        this.tuneAudioSender(sender);
      }
    }

    const dc = pc.createDataChannel('syncaudio-ctrl', {
      ordered: false,
      maxRetransmits: 0,
    });
    entry.dc = dc;

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.signaling.send({
          type: 'signal:ice',
          targetId: listenerId,
          candidate: {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
          },
        });
      }
    };

    try {
      const offer = await pc.createOffer({
        offerToReceiveAudio: false,
        offerToReceiveVideo: false,
      });
      const optimizedSdp = optimizeOpusSdp(offer.sdp ?? '', {
        bitrateKbps: 256,
        ptimeMs: 10,
        stereo: true,
      });
      let finalSdp = optimizedSdp;
      try {
        await pc.setLocalDescription({ type: 'offer', sdp: optimizedSdp });
      } catch {
        finalSdp = offer.sdp ?? '';
        await pc.setLocalDescription(offer);
      }

      this.signaling.send({
        type: 'signal:offer',
        targetId: listenerId,
        sdp: { type: 'offer', sdp: finalSdp },
      });
    } catch {
      this.removeListener(listenerId);
    }
  }

  async handleAnswer(fromId: string, sdp: SignalDescriptionPayload): Promise<void> {
    const entry = this.peers.get(fromId);
    if (!entry) return;

    try {
      const optimizedSdp = optimizeOpusSdp(sdp.sdp, {
        bitrateKbps: 256,
        ptimeMs: 10,
        stereo: true,
      });
      try {
        await entry.pc.setRemoteDescription({ type: 'answer', sdp: optimizedSdp });
      } catch {
        await entry.pc.setRemoteDescription({ type: 'answer', sdp: sdp.sdp });
      }
      entry.remoteDescriptionSet = true;

      for (const candidate of entry.pendingCandidates) {
        await entry.pc.addIceCandidate(candidate).catch(() => {});
      }
      entry.pendingCandidates = [];
    } catch {
      // Ignore transient negotiation race
    }
  }

  async handleIceCandidate(fromId: string, candidate: SignalCandidatePayload): Promise<void> {
    const entry = this.peers.get(fromId);
    if (!entry) return;
    if (!entry.remoteDescriptionSet) {
      entry.pendingCandidates.push(candidate);
      return;
    }
    try {
      await entry.pc.addIceCandidate(candidate);
    } catch {
      // Ignore late candidates
    }
  }

  sendMuteHint(listenerId: string, muted: boolean): void {
    const entry = this.peers.get(listenerId);
    if (entry?.dc && entry.dc.readyState === 'open') {
      try {
        entry.dc.send(JSON.stringify({ type: 'mute', muted }));
      } catch {
        // Fallback already sent over WebSocket signaling
      }
    }
  }

  removeListener(listenerId: string): void {
    const entry = this.peers.get(listenerId);
    if (!entry) return;
    this.peers.delete(listenerId);
    try {
      entry.dc?.close();
    } catch {
      // Ignore
    }
    try {
      entry.pc.close();
    } catch {
      // Ignore
    }
  }

  dispose(): void {
    for (const id of Array.from(this.peers.keys())) {
      this.removeListener(id);
    }
  }

  private tuneAudioSender(sender: RTCRtpSender): void {
    if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
      return;
    }
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = 256_000;
      if ('priority' in params.encodings[0]) {
        (params.encodings[0] as RTCRtpEncodingParameters & { priority?: string }).priority = 'high';
      }
      void sender.setParameters(params).catch(() => {});
    } catch {
      // Browser may restrict certain sender parameter updates
    }
  }
}

export interface ListenerStats {
  connectionState: PeerConnectionStatus;
  icePath: IcePathType;
  rttMs: number | null;
  jitterMs: number | null;
  bitrateKbps: number | null;
  packetsLost: number;
}

/**
 * WebRTC Receiver + Web Audio Playback Graph for each Listener device.
 * Handles iOS/Android autoplay unlock, real-time DelayNode millisecond sync trim,
 * Stereo/Left/Right channel routing, volume, mute, and live RTCPeerConnection stats.
 */
export class ListenerReceiver {
  private signaling: SignalingClient;
  private networkMode: NetworkMode;
  private masterId: string;

  private pc: RTCPeerConnection | null = null;
  private pendingCandidates: SignalCandidatePayload[] = [];
  private remoteDescriptionSet = false;
  private remoteStream: MediaStream | null = null;

  // Hidden <audio> sink ensures WebRTC starts decoding audio packets in Chromium & Safari
  private sinkAudioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private delayNode: DelayNode | null = null;
  private splitterNode: ChannelSplitterNode | null = null;
  private mergerNode: ChannelMergerNode | null = null;
  private gainNode: GainNode | null = null;
  private combinedAnalyser: AnalyserNode | null = null;
  private leftAnalyser: AnalyserNode | null = null;
  private rightAnalyser: AnalyserNode | null = null;

  private syncTrimMs = 0;
  private channelMode: ChannelMode = 'stereo';
  private volume = 1.0;
  private localMuted = false;
  private mutedByMaster = false;
  private audioUnlocked = false;

  private statsTimer: number | null = null;
  private lastBytesReceived = 0;
  private lastStatsTimestamp = 0;
  private currentStats: ListenerStats = {
    connectionState: 'connecting',
    icePath: 'negotiating',
    rttMs: null,
    jitterMs: null,
    bitrateKbps: null,
    packetsLost: 0,
  };

  private onStatsCallback?: (stats: ListenerStats) => void;
  private onAudioUnlockCallback?: (unlocked: boolean) => void;
  private onMasterMuteCallback?: (muted: boolean) => void;

  constructor(options: {
    signaling: SignalingClient;
    networkMode: NetworkMode;
    masterId: string;
    onStats?: (stats: ListenerStats) => void;
    onAudioUnlock?: (unlocked: boolean) => void;
    onMasterMute?: (muted: boolean) => void;
  }) {
    this.signaling = options.signaling;
    this.networkMode = options.networkMode;
    this.masterId = options.masterId;
    this.onStatsCallback = options.onStats;
    this.onAudioUnlockCallback = options.onAudioUnlock;
    this.onMasterMuteCallback = options.onMasterMute;
  }

  setNetworkMode(mode: NetworkMode): void {
    this.networkMode = mode;
  }

  getAnalysers() {
    if (!this.combinedAnalyser || !this.leftAnalyser || !this.rightAnalyser) {
      return null;
    }
    return {
      combined: this.combinedAnalyser,
      left: this.leftAnalyser,
      right: this.rightAnalyser,
    };
  }

  getStatsSnapshot(): ListenerStats {
    return this.currentStats;
  }

  isAudioUnlocked(): boolean {
    return this.audioUnlocked;
  }

  /**
   * Must be invoked from a direct user tap/click on iOS Safari and Android Chrome to unlock playback.
   */
  async unlockAudio(): Promise<boolean> {
    const ctx = this.ensureAudioGraph();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (this.sinkAudioEl && this.remoteStream) {
      try {
        await this.sinkAudioEl.play();
      } catch {
        // Sink element is muted; Web Audio drives actual output
      }
    }
    this.audioUnlocked = ctx.state === 'running';
    this.onAudioUnlockCallback?.(this.audioUnlocked);
    this.applyGain();
    return this.audioUnlocked;
  }

  setSyncTrimMs(trimMs: number): void {
    this.syncTrimMs = clampSyncTrimMs(trimMs);
    if (this.delayNode && this.audioCtx) {
      this.delayNode.delayTime.setTargetAtTime(
        trimMsToDelaySeconds(this.syncTrimMs),
        this.audioCtx.currentTime,
        0.02
      );
    }
  }

  setChannelMode(mode: ChannelMode): void {
    this.channelMode = mode;
    this.wireChannelRouting();
  }

  setVolume(value: number): void {
    this.volume = Math.max(0, Math.min(1, value));
    this.applyGain();
  }

  setLocalMuted(muted: boolean): void {
    this.localMuted = muted;
    this.applyGain();
  }

  setMutedByMaster(muted: boolean): void {
    this.mutedByMaster = muted;
    this.applyGain();
  }

  async handleOffer(fromId: string, sdp: SignalDescriptionPayload): Promise<void> {
    this.masterId = fromId;
    this.closePeerOnly();

    const pc = new RTCPeerConnection(getRtcConfiguration(this.networkMode));
    this.pc = pc;
    this.remoteDescriptionSet = false;

    const updatePeerState = () => {
      const conn = pc.connectionState;
      const ice = pc.iceConnectionState;
      let mapped: PeerConnectionStatus = 'connecting';
      if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
        mapped = 'connected';
      } else if (conn === 'disconnected' || ice === 'disconnected') {
        mapped = 'reconnecting';
      } else if (conn === 'failed' || conn === 'closed' || ice === 'failed' || ice === 'closed') {
        mapped = 'disconnected';
      }

      if (mapped !== this.currentStats.connectionState) {
        this.currentStats = { ...this.currentStats, connectionState: mapped };
        this.onStatsCallback?.(this.currentStats);
        if (mapped === 'connected') {
          void this.collectStatsOnce();
        }
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.signaling.send({
          type: 'signal:ice',
          targetId: this.masterId,
          candidate: {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
          },
        });
      }
    };

    pc.ondatachannel = (event) => {
      event.channel.onmessage = (msgEvent) => {
        try {
          const parsed = JSON.parse(String(msgEvent.data)) as { type?: string; muted?: boolean };
          if (parsed.type === 'mute' && typeof parsed.muted === 'boolean') {
            this.setMutedByMaster(parsed.muted);
            this.onMasterMuteCallback?.(parsed.muted);
          }
        } catch {
          // Ignore non-JSON control messages
        }
      };
    };

    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      this.attachRemoteStream(stream);

      const receiver = event.receiver as RTCRtpReceiver & { jitterBufferTarget?: number };
      if ('jitterBufferTarget' in receiver) {
        try {
          receiver.jitterBufferTarget = 15;
        } catch {
          // Ignore if browser rejects target
        }
      }
    };

    pc.onconnectionstatechange = updatePeerState;
    pc.oniceconnectionstatechange = updatePeerState;

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: sdp.sdp });
      this.remoteDescriptionSet = true;

      const queued = this.pendingCandidates.splice(0, this.pendingCandidates.length);
      for (const candidate of queued) {
        await pc.addIceCandidate(candidate).catch(() => {});
      }

      const answer = await pc.createAnswer();
      const optimizedSdp = optimizeOpusSdp(answer.sdp ?? '', {
        bitrateKbps: 256,
        ptimeMs: 10,
        stereo: true,
      });
      let finalSdp = optimizedSdp;
      try {
        await pc.setLocalDescription({ type: 'answer', sdp: optimizedSdp });
      } catch {
        finalSdp = answer.sdp ?? '';
        await pc.setLocalDescription(answer);
      }

      this.signaling.send({
        type: 'signal:answer',
        targetId: this.masterId,
        sdp: { type: 'answer', sdp: finalSdp },
      });

      this.startStatsPolling();
    } catch {
      this.currentStats = { ...this.currentStats, connectionState: 'disconnected' };
      this.onStatsCallback?.(this.currentStats);
    }
  }

  async handleIceCandidate(candidate: SignalCandidatePayload): Promise<void> {
    if (!this.pc || !this.remoteDescriptionSet) {
      this.pendingCandidates.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(candidate);
    } catch {
      // Ignore late candidates
    }
  }

  private ensureAudioGraph(): AudioContext {
    if (this.audioCtx) {
      return this.audioCtx;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });

    const delayNode = ctx.createDelay(0.5);
    delayNode.delayTime.value = trimMsToDelaySeconds(this.syncTrimMs);

    const splitterNode = ctx.createChannelSplitter(2);
    const mergerNode = ctx.createChannelMerger(2);

    const gainNode = ctx.createGain();
    gainNode.gain.value = 0;

    const combinedAnalyser = ctx.createAnalyser();
    combinedAnalyser.fftSize = 1024;
    combinedAnalyser.smoothingTimeConstant = 0.72;

    const meterSplitter = ctx.createChannelSplitter(2);
    const leftAnalyser = ctx.createAnalyser();
    leftAnalyser.fftSize = 256;
    leftAnalyser.smoothingTimeConstant = 0.75;
    const rightAnalyser = ctx.createAnalyser();
    rightAnalyser.fftSize = 256;
    rightAnalyser.smoothingTimeConstant = 0.75;

    delayNode.connect(splitterNode);
    mergerNode.connect(gainNode);
    gainNode.connect(combinedAnalyser);
    gainNode.connect(meterSplitter);
    meterSplitter.connect(leftAnalyser, 0);
    meterSplitter.connect(rightAnalyser, 1);
    gainNode.connect(ctx.destination);

    this.audioCtx = ctx;
    this.delayNode = delayNode;
    this.splitterNode = splitterNode;
    this.mergerNode = mergerNode;
    this.gainNode = gainNode;
    this.combinedAnalyser = combinedAnalyser;
    this.leftAnalyser = leftAnalyser;
    this.rightAnalyser = rightAnalyser;

    this.wireChannelRouting();
    this.audioUnlocked = ctx.state === 'running';
    this.onAudioUnlockCallback?.(this.audioUnlocked);
    this.applyGain();

    return ctx;
  }

  private wireChannelRouting(): void {
    if (!this.splitterNode || !this.mergerNode) return;
    try {
      this.splitterNode.disconnect();
    } catch {
      // Ignore if not connected yet
    }

    if (this.channelMode === 'stereo') {
      this.splitterNode.connect(this.mergerNode, 0, 0);
      this.splitterNode.connect(this.mergerNode, 1, 1);
    } else if (this.channelMode === 'left') {
      // Route Left channel to both speaker outputs
      this.splitterNode.connect(this.mergerNode, 0, 0);
      this.splitterNode.connect(this.mergerNode, 0, 1);
    } else {
      // Route Right channel to both speaker outputs
      this.splitterNode.connect(this.mergerNode, 1, 0);
      this.splitterNode.connect(this.mergerNode, 1, 1);
    }
  }

  private attachRemoteStream(stream: MediaStream): void {
    this.remoteStream = stream;

    // Attach to a muted inline <audio> element so Chromium/WebKit continuously pumps the remote MediaStream
    if (!this.sinkAudioEl) {
      const audio = document.createElement('audio');
      audio.muted = true;
      audio.autoplay = true;
      audio.setAttribute('playsinline', 'true');
      this.sinkAudioEl = audio;
    }
    this.sinkAudioEl.srcObject = stream;
    void this.sinkAudioEl.play().catch(() => {});

    const ctx = this.ensureAudioGraph();
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore
      }
    }
    this.sourceNode = ctx.createMediaStreamSource(stream);
    this.sourceNode.connect(this.delayNode!);

    if (ctx.state === 'running') {
      this.audioUnlocked = true;
      this.onAudioUnlockCallback?.(true);
    }
    this.applyGain();
  }

  private applyGain(): void {
    if (!this.gainNode || !this.audioCtx) return;
    const effective =
      this.audioUnlocked && !this.localMuted && !this.mutedByMaster ? this.volume : 0;
    this.gainNode.gain.setTargetAtTime(effective, this.audioCtx.currentTime, 0.015);
  }

  private startStatsPolling(): void {
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
    }

    this.statsTimer = window.setInterval(() => {
      void this.collectStatsOnce();
    }, 1200);
  }

  private async collectStatsOnce(): Promise<void> {
    if (!this.pc) return;
    try {
      const stats = await this.pc.getStats();
      let rttMs: number | null = this.currentStats.rttMs;
      let jitterMs: number | null = null;
      let packetsLost = 0;
      let bitrateKbps: number | null = this.currentStats.bitrateKbps;
      let icePath: IcePathType = this.currentStats.icePath;

      const localCandidates = new Map<string, string>();
      let selectedPairLocalId: string | null = null;

      stats.forEach((report) => {
        if (report.type === 'local-candidate' && report.id && report.candidateType) {
          localCandidates.set(report.id, String(report.candidateType));
        }
      });

      stats.forEach((report) => {
        if (
          report.type === 'candidate-pair' &&
          (report.selected || report.state === 'succeeded')
        ) {
          if (typeof report.currentRoundTripTime === 'number') {
            rttMs = Math.round(report.currentRoundTripTime * 1000 * 10) / 10;
          }
          if (report.localCandidateId) {
            selectedPairLocalId = String(report.localCandidateId);
          }
        }

        if (report.type === 'inbound-rtp' && report.kind === 'audio') {
          if (typeof report.jitter === 'number') {
            jitterMs = Math.round(report.jitter * 1000 * 10) / 10;
          }
          if (typeof report.packetsLost === 'number') {
            packetsLost = report.packetsLost;
          }
          if (typeof report.bytesReceived === 'number' && typeof report.timestamp === 'number') {
            if (this.lastStatsTimestamp > 0 && report.timestamp > this.lastStatsTimestamp) {
              const deltaBytes = report.bytesReceived - this.lastBytesReceived;
              const deltaSec = (report.timestamp - this.lastStatsTimestamp) / 1000;
              if (deltaBytes >= 0 && deltaSec > 0) {
                bitrateKbps = Math.round((deltaBytes * 8) / deltaSec / 1000);
              }
            }
            this.lastBytesReceived = report.bytesReceived;
            this.lastStatsTimestamp = report.timestamp;
          }
        }
      });

      if (selectedPairLocalId) {
        const candType = localCandidates.get(selectedPairLocalId);
        if (candType === 'host') icePath = 'lan-direct';
        else if (candType === 'srflx' || candType === 'prflx') icePath = 'stun';
        else if (candType === 'relay') icePath = 'relay';
      }

      this.currentStats = {
        ...this.currentStats,
        rttMs,
        jitterMs,
        bitrateKbps,
        packetsLost,
        icePath,
      };
      this.onStatsCallback?.(this.currentStats);
    } catch {
      // Ignore transient stats errors
    }
  }

  private closePeerOnly(): void {
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }
  }

  dispose(): void {
    this.closePeerOnly();
    if (this.sinkAudioEl) {
      this.sinkAudioEl.pause();
      this.sinkAudioEl.srcObject = null;
      this.sinkAudioEl = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
  }
}
