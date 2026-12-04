import type { AudioSourceKind } from '../../shared/protocol';

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
}

export interface FileDeckState {
  fileName: string | null;
  playing: boolean;
  loop: boolean;
  currentTime: number;
  duration: number;
}

export interface AudioAnalysers {
  combined: AnalyserNode;
  left: AnalyserNode;
  right: AnalyserNode;
}

/**
 * Manages the Master Web Audio bus.
 * All four audio sources route into a persistent MediaStreamAudioDestinationNode so switching
 * sources mid-session never drops connected WebRTC listeners.
 */
export class MasterAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private combinedAnalyser: AnalyserNode | null = null;
  private leftAnalyser: AnalyserNode | null = null;
  private rightAnalyser: AnalyserNode | null = null;

  private activeSourceKind: AudioSourceKind = 'tone';
  private activeSourceNode: AudioNode | null = null;
  private activeMediaStream: MediaStream | null = null;

  // Built-in calibration synth state
  private toneTimer: number | null = null;
  private toneStep = 0;
  private toneBus: GainNode | null = null;

  // Local audio file deck state
  private fileElement: HTMLAudioElement | null = null;
  private fileSourceNode: MediaElementAudioSourceNode | null = null;
  private fileObjectUrl: string | null = null;
  private fileName: string | null = null;
  private fileListeners = new Set<(state: FileDeckState) => void>();

  private gainValue = 1.0;
  private localMonitorEnabled = false;
  private broadcasting = false;

  private ensureGraph(): AudioContext {
    if (this.ctx) {
      return this.ctx;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'interactive' });

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.gainValue;

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = this.localMonitorEnabled ? 0.65 : 0;

    const streamDest = ctx.createMediaStreamDestination();
    streamDest.channelCount = 2;

    const combinedAnalyser = ctx.createAnalyser();
    combinedAnalyser.fftSize = 1024;
    combinedAnalyser.smoothingTimeConstant = 0.72;

    const splitter = ctx.createChannelSplitter(2);
    const leftAnalyser = ctx.createAnalyser();
    leftAnalyser.fftSize = 256;
    leftAnalyser.smoothingTimeConstant = 0.75;
    const rightAnalyser = ctx.createAnalyser();
    rightAnalyser.fftSize = 256;
    rightAnalyser.smoothingTimeConstant = 0.75;

    masterGain.connect(streamDest);
    masterGain.connect(combinedAnalyser);
    masterGain.connect(splitter);
    splitter.connect(leftAnalyser, 0);
    splitter.connect(rightAnalyser, 1);

    masterGain.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    this.ctx = ctx;
    this.masterGain = masterGain;
    this.monitorGain = monitorGain;
    this.streamDest = streamDest;
    this.combinedAnalyser = combinedAnalyser;
    this.leftAnalyser = leftAnalyser;
    this.rightAnalyser = rightAnalyser;

    return ctx;
  }

  async prepare(): Promise<MediaStream> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return this.streamDest!.stream;
  }

  getOutputStream(): MediaStream | null {
    return this.streamDest?.stream ?? null;
  }

  getAnalysers(): AudioAnalysers | null {
    if (!this.combinedAnalyser || !this.leftAnalyser || !this.rightAnalyser) {
      return null;
    }
    return {
      combined: this.combinedAnalyser,
      left: this.leftAnalyser,
      right: this.rightAnalyser,
    };
  }

  getSampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  setMasterGain(value: number): void {
    this.gainValue = Math.max(0, Math.min(1.5, value));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.gainValue, this.ctx.currentTime, 0.015);
    }
  }

  setLocalMonitor(enabled: boolean): void {
    this.localMonitorEnabled = enabled;
    if (this.monitorGain && this.ctx) {
      this.monitorGain.gain.setTargetAtTime(enabled ? 0.65 : 0, this.ctx.currentTime, 0.02);
    }
  }

  isLocalMonitorEnabled(): boolean {
    return this.localMonitorEnabled;
  }

  async listAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, index) => ({
        deviceId: d.deviceId,
        label: d.label || `Audio Input ${index + 1}`,
      }));
  }

  /**
   * Captures System or Browser Tab audio via getDisplayMedia with DSP disabled for music fidelity.
   */
  async startSystemAudio(): Promise<{ stream: MediaStream; label: string }> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') await ctx.resume();

    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error(
        'System and tab audio capture is not supported in this browser. Try Line-In/Mic, File Deck, or Sync Test Tone.'
      );
    }

    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
      } as MediaTrackConstraints,
    });

    // Stop unneeded video track so we only stream low-latency audio
    for (const vTrack of displayStream.getVideoTracks()) {
      vTrack.stop();
    }

    const audioTracks = displayStream.getAudioTracks();
    if (audioTracks.length === 0) {
      throw new Error(
        'No audio track was shared. Enable "Share tab audio" or "Share system audio" in the browser picker.'
      );
    }

    this.stopActiveSourceOnly();
    const audioOnlyStream = new MediaStream(audioTracks);
    const sourceNode = ctx.createMediaStreamSource(audioOnlyStream);
    sourceNode.connect(this.masterGain!);

    this.activeSourceKind = 'system';
    this.activeSourceNode = sourceNode;
    this.activeMediaStream = audioOnlyStream;
    this.broadcasting = true;

    const trackLabel = audioTracks[0].label || 'System / Tab Audio';
    return { stream: this.streamDest!.stream, label: trackLabel };
  }

  /**
   * Captures Audio Jack / Line-In / Microphone input with voice processing turned off.
   */
  async startLineInAudio(deviceId?: string): Promise<{ stream: MediaStream; label: string }> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') await ctx.resume();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Audio input capture is unavailable in this browser context.');
    }

    const mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
        sampleRate: 48000,
      },
      video: false,
    });

    this.stopActiveSourceOnly();
    const sourceNode = ctx.createMediaStreamSource(mediaStream);
    sourceNode.connect(this.masterGain!);

    this.activeSourceKind = 'line-in';
    this.activeSourceNode = sourceNode;
    this.activeMediaStream = mediaStream;
    this.broadcasting = true;

    const trackLabel = mediaStream.getAudioTracks()[0]?.label || 'Audio Jack / Line-In';
    return { stream: this.streamDest!.stream, label: trackLabel };
  }

  /**
   * Loads a local audio file into the Master File Player Deck.
   */
  loadAudioFile(file: File): FileDeckState {
    const ctx = this.ensureGraph();
    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
    }
    this.fileObjectUrl = URL.createObjectURL(file);
    this.fileName = file.name;

    if (!this.fileElement) {
      const audio = new Audio();
      audio.crossOrigin = 'anonymous';
      audio.preload = 'auto';
      audio.loop = true;
      audio.addEventListener('timeupdate', () => this.emitFileState());
      audio.addEventListener('loadedmetadata', () => this.emitFileState());
      audio.addEventListener('play', () => this.emitFileState());
      audio.addEventListener('pause', () => this.emitFileState());
      audio.addEventListener('ended', () => this.emitFileState());
      this.fileElement = audio;
      this.fileSourceNode = ctx.createMediaElementSource(audio);
    }

    this.fileElement.src = this.fileObjectUrl;
    this.fileElement.load();
    this.emitFileState();
    return this.getFileDeckState();
  }

  async startFileDeck(): Promise<{ stream: MediaStream; label: string }> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') await ctx.resume();

    if (!this.fileElement || !this.fileSourceNode || !this.fileName) {
      throw new Error('Select an audio file (.mp3, .wav, .flac, .ogg, or .m4a) first.');
    }

    this.stopActiveSourceOnly();
    this.fileSourceNode.connect(this.masterGain!);
    this.activeSourceKind = 'file';
    this.activeSourceNode = this.fileSourceNode;
    this.broadcasting = true;

    await this.fileElement.play();
    this.emitFileState();
    return { stream: this.streamDest!.stream, label: this.fileName };
  }

  async toggleFilePlayback(): Promise<void> {
    if (!this.fileElement) return;
    if (this.ctx?.state === 'suspended') {
      await this.ctx.resume();
    }
    if (this.fileElement.paused) {
      await this.fileElement.play();
    } else {
      this.fileElement.pause();
    }
    this.emitFileState();
  }

  seekFile(seconds: number): void {
    if (!this.fileElement || !Number.isFinite(seconds)) return;
    this.fileElement.currentTime = Math.max(
      0,
      Math.min(this.fileElement.duration || 0, seconds)
    );
    this.emitFileState();
  }

  setFileLoop(loop: boolean): void {
    if (!this.fileElement) return;
    this.fileElement.loop = loop;
    this.emitFileState();
  }

  getFileDeckState(): FileDeckState {
    return {
      fileName: this.fileName,
      playing: Boolean(this.fileElement && !this.fileElement.paused),
      loop: this.fileElement ? this.fileElement.loop : true,
      currentTime: this.fileElement?.currentTime ?? 0,
      duration:
        this.fileElement && Number.isFinite(this.fileElement.duration)
          ? this.fileElement.duration
          : 0,
    };
  }

  onFileDeckChange(cb: (state: FileDeckState) => void): () => void {
    this.fileListeners.add(cb);
    cb(this.getFileDeckState());
    return () => this.fileListeners.delete(cb);
  }

  private emitFileState(): void {
    const state = this.getFileDeckState();
    for (const cb of this.fileListeners) {
      cb(state);
    }
  }

  /**
   * Starts the built-in Web Audio calibration sync pulse & stereo reference signal.
   * Beat 1 = Crisp 1200 Hz center sync tick; Beats 2-4 = warm alternating L/R calibration pulses.
   */
  async startSyncTestTone(): Promise<{ stream: MediaStream; label: string }> {
    const ctx = this.ensureGraph();
    if (ctx.state === 'suspended') await ctx.resume();

    this.stopActiveSourceOnly();

    const toneBus = ctx.createGain();
    toneBus.gain.value = 0.8;
    toneBus.connect(this.masterGain!);

    this.toneBus = toneBus;
    this.toneStep = 0;
    this.activeSourceKind = 'tone';
    this.activeSourceNode = toneBus;
    this.broadcasting = true;

    const triggerPulse = () => {
      if (!this.ctx || !this.toneBus) return;
      const now = this.ctx.currentTime;
      const beat = this.toneStep % 4;
      this.toneStep += 1;

      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      const panner =
        typeof this.ctx.createStereoPanner === 'function'
          ? this.ctx.createStereoPanner()
          : null;

      if (beat === 0) {
        // Sharp downbeat sync tick (center) for instant millisecond echo check
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1046.5, now);
        env.gain.setValueAtTime(0.0001, now);
        env.gain.exponentialRampToValueAtTime(0.45, now + 0.004);
        env.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
        if (panner) panner.pan.setValueAtTime(0, now);
      } else {
        // Warm stereo reference chord tones alternating Left / Right / Center
        const freqs = [440, 554.37, 659.25];
        const pans = [-0.85, 0.85, 0];
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freqs[beat - 1], now);
        env.gain.setValueAtTime(0.0001, now);
        env.gain.exponentialRampToValueAtTime(0.28, now + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
        if (panner) panner.pan.setValueAtTime(pans[beat - 1], now);
      }

      osc.connect(env);
      if (panner) {
        env.connect(panner);
        panner.connect(this.toneBus);
      } else {
        env.connect(this.toneBus);
      }

      osc.start(now);
      osc.stop(now + 0.24);
    };

    triggerPulse();
    this.toneTimer = window.setInterval(triggerPulse, 500);

    return { stream: this.streamDest!.stream, label: 'Sync Test Tone (120 BPM Stereo)' };
  }

  stopBroadcast(): void {
    this.stopActiveSourceOnly();
    this.broadcasting = false;
  }

  isBroadcasting(): boolean {
    return this.broadcasting;
  }

  getActiveSourceKind(): AudioSourceKind {
    return this.activeSourceKind;
  }

  private stopActiveSourceOnly(): void {
    if (this.toneTimer !== null) {
      window.clearInterval(this.toneTimer);
      this.toneTimer = null;
    }

    if (this.toneBus) {
      try {
        this.toneBus.disconnect();
      } catch {
        // Ignore
      }
      this.toneBus = null;
    }

    if (this.activeSourceNode) {
      try {
        this.activeSourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.activeSourceNode = null;
    }

    if (this.activeMediaStream) {
      for (const track of this.activeMediaStream.getTracks()) {
        track.stop();
      }
      this.activeMediaStream = null;
    }

    if (this.fileElement && !this.fileElement.paused) {
      this.fileElement.pause();
      this.emitFileState();
    }
  }

  dispose(): void {
    this.stopBroadcast();
    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
      this.fileObjectUrl = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
