import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileAudio,
  Link2,
  Mic,
  MonitorSpeaker,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Square,
  Upload,
  UserX,
  Volume2,
  VolumeX,
  Waves,
} from 'lucide-react';
import type {
  AudioSourceKind,
  ListenerSnapshot,
  NetworkInfoResponse,
  NetworkMode,
  RoomSnapshot,
} from '../../shared/protocol';
import {
  MasterAudioEngine,
  type AudioAnalysers,
  type AudioInputDeviceInfo,
  type FileDeckState,
} from '../lib/audioSources';
import { formatRoomCode } from '../lib/audioSync';
import { getDefaultDeviceName, supportsDisplayAudioCapture } from '../lib/device';
import { SignalingClient, type SignalingStatus } from '../lib/signalingClient';
import { MasterBroadcaster } from '../lib/webrtc';
import { AudioVisualizer } from './AudioVisualizer';

interface MasterConsoleProps {
  onSessionStateChange?: (active: boolean) => void;
}

function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const MasterConsole: React.FC<MasterConsoleProps> = ({ onSessionStateChange }) => {
  const signalingRef = useRef<SignalingClient | null>(null);
  const audioEngineRef = useRef<MasterAudioEngine | null>(null);
  const broadcasterRef = useRef<MasterBroadcaster | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [wsStatus, setWsStatus] = useState<SignalingStatus>('connecting');
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [networkInfo, setNetworkInfo] = useState<NetworkInfoResponse | null>(null);
  const [masterName] = useState(() => getDefaultDeviceName('master'));
  const [networkMode, setNetworkMode] = useState<NetworkMode>('lan-p2p');

  const [selectedSource, setSelectedSource] = useState<AudioSourceKind>('tone');
  const [broadcasting, setBroadcasting] = useState(false);
  const [activeSourceLabel, setActiveSourceLabel] = useState('Idle');
  const [analysers, setAnalysers] = useState<AudioAnalysers | null>(null);
  const [masterGainPct, setMasterGainPct] = useState(100);
  const [localMonitor, setLocalMonitor] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);

  const [audioInputs, setAudioInputs] = useState<AudioInputDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [fileDeck, setFileDeck] = useState<FileDeckState>({
    fileName: null,
    playing: false,
    loop: true,
    currentTime: 0,
    duration: 0,
  });

  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [clockRttMs, setClockRttMs] = useState<number | null>(null);

  const displayCaptureSupported = supportsDisplayAudioCapture();

  useEffect(() => {
    let active = true;
    fetch('/api/network-info')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: NetworkInfoResponse | null) => {
        if (active && data) setNetworkInfo(data);
      })
      .catch(() => {});

    const signaling = new SignalingClient();
    const audioEngine = new MasterAudioEngine();
    const broadcaster = new MasterBroadcaster(signaling, 'lan-p2p');

    signalingRef.current = signaling;
    audioEngineRef.current = audioEngine;
    broadcasterRef.current = broadcaster;

    const unsubFile = audioEngine.onFileDeckChange((state) => {
      setFileDeck(state);
    });

    const unsubStatus = signaling.onStatus((status) => {
      setWsStatus(status);
      if (status === 'open') {
        signaling.send({
          type: 'room:create',
          masterName,
          networkMode,
        });
      }
    });

    const unsubClock = signaling.onClockSync((est) => {
      setClockRttMs(est.rttMs);
    });

    const unsubMsg = signaling.onMessage((msg) => {
      switch (msg.type) {
        case 'room:created': {
          setRoom(msg.room);
          onSessionStateChange?.(true);
          break;
        }
        case 'room:updated': {
          setRoom(msg.room);
          break;
        }
        case 'listener:joined': {
          setRoom(msg.room);
          // Immediately establish WebRTC P2P link with the new listener
          void (async () => {
            const stream = await audioEngine.prepare();
            broadcaster.setStream(stream);
            setAnalysers(audioEngine.getAnalysers());
            await broadcaster.connectListener(msg.listener.id);
          })();
          break;
        }
        case 'listener:left': {
          setRoom(msg.room);
          broadcaster.removeListener(msg.listenerId);
          break;
        }
        case 'signal:answer': {
          void broadcaster.handleAnswer(msg.fromId, msg.sdp);
          break;
        }
        case 'signal:ice': {
          void broadcaster.handleIceCandidate(msg.fromId, msg.candidate);
          break;
        }
      }
    });

    signaling.connect();

    // Populate available microphones / line-in jacks
    void audioEngine.listAudioInputDevices().then((devices) => {
      if (!active) return;
      setAudioInputs(devices);
      if (devices.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(devices[0].deviceId);
      }
    });

    return () => {
      active = false;
      onSessionStateChange?.(false);
      unsubFile();
      unsubStatus();
      unsubClock();
      unsubMsg();
      signaling.send({ type: 'room:leave' });
      broadcaster.dispose();
      audioEngine.dispose();
      signaling.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshDevices = async () => {
    const engine = audioEngineRef.current;
    if (!engine) return;
    const devices = await engine.listAudioInputDevices();
    setAudioInputs(devices);
    if (devices.length > 0 && !devices.some((d) => d.deviceId === selectedDeviceId)) {
      setSelectedDeviceId(devices[0].deviceId);
    }
  };

  const handleStartSource = async (kind: AudioSourceKind) => {
    const engine = audioEngineRef.current;
    const broadcaster = broadcasterRef.current;
    const signaling = signalingRef.current;
    if (!engine || !broadcaster || !signaling) return;

    setSourceError(null);
    try {
      let result: { stream: MediaStream; label: string };
      if (kind === 'system') {
        result = await engine.startSystemAudio();
      } else if (kind === 'line-in') {
        result = await engine.startLineInAudio(selectedDeviceId || undefined);
        // Re-enumerate to show full human-readable labels after permission grant
        void refreshDevices();
      } else if (kind === 'file') {
        result = await engine.startFileDeck();
      } else {
        result = await engine.startSyncTestTone();
      }

      broadcaster.setStream(result.stream);
      setAnalysers(engine.getAnalysers());
      setBroadcasting(true);
      setActiveSourceLabel(result.label);

      signaling.send({
        type: 'room:broadcast-state',
        broadcasting: true,
        sourceKind: kind,
        sourceLabel: result.label,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not start the selected audio input.';
      setSourceError(msg);
    }
  };

  const handleStopBroadcast = () => {
    const engine = audioEngineRef.current;
    const signaling = signalingRef.current;
    engine?.stopBroadcast();
    setBroadcasting(false);
    setActiveSourceLabel('Idle');
    signaling?.send({
      type: 'room:broadcast-state',
      broadcasting: false,
      sourceKind: selectedSource,
      sourceLabel: 'Paused',
    });
  };

  const handleSelectSourceTab = (kind: AudioSourceKind) => {
    setSelectedSource(kind);
    setSourceError(null);
    if (broadcasting && (kind === 'tone' || (kind === 'file' && fileDeck.fileName))) {
      void handleStartSource(kind);
    }
  };

  const handleNetworkModeChange = (mode: NetworkMode) => {
    setNetworkMode(mode);
    broadcasterRef.current?.setNetworkMode(mode);
    signalingRef.current?.send({ type: 'room:mode', networkMode: mode });
  };

  const handleGainChange = (pct: number) => {
    setMasterGainPct(pct);
    audioEngineRef.current?.setMasterGain(pct / 100);
  };

  const handleToggleLocalMonitor = () => {
    const next = !localMonitor;
    setLocalMonitor(next);
    audioEngineRef.current?.setLocalMonitor(next);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !audioEngineRef.current) return;
    setSourceError(null);
    audioEngineRef.current.loadAudioFile(file);
    if (broadcasting && selectedSource === 'file') {
      void handleStartSource('file');
    }
  };

  const handleCopy = async (kind: 'code' | 'link') => {
    if (!room) return;
    const text =
      kind === 'code'
        ? formatRoomCode(room.code)
        : `${window.location.origin}/?join=${room.code}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(kind);
      window.setTimeout(() => setCopiedType(null), 1800);
    } catch {
      // Fallback if clipboard API blocked in non-HTTPS iframe
      setCopiedType(kind);
      window.setTimeout(() => setCopiedType(null), 1800);
    }
  };

  const handleToggleMuteListener = (listener: ListenerSnapshot) => {
    const nextMuted = !listener.mutedByMaster;
    broadcasterRef.current?.sendMuteHint(listener.id, nextMuted);
    signalingRef.current?.send({
      type: 'listener:mute',
      listenerId: listener.id,
      muted: nextMuted,
    });
  };

  const handleKickListener = (listener: ListenerSnapshot) => {
    broadcasterRef.current?.removeListener(listener.id);
    signalingRef.current?.send({
      type: 'listener:kick',
      listenerId: listener.id,
    });
  };

  const formattedCode = room ? formatRoomCode(room.code) : '------';
  const listeners = room?.listeners ?? [];
  const primaryLanIp = networkInfo?.lanAddresses[0] ?? null;

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      {/* Page Title & Unboxed Live Status Summary */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-[#E5E7EB]">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#09090B]">
            Master Broadcast Console
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-[#52525B]">
            <span className={broadcasting ? 'font-semibold text-[#16A34A]' : 'text-[#52525B]'}>
              {broadcasting ? 'Broadcasting Live' : 'Standby'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{activeSourceLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">48 kHz Opus 256 kbps</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">10 ms frame</span>
            {clockRttMs !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">Sync {clockRttMs} ms</span>
              </>
            )}
          </div>
        </div>

        <div className="text-xs sm:text-sm text-[#52525B]">
          {wsStatus === 'open' ? (
            <span>Signaling Connected</span>
          ) : wsStatus === 'reconnecting' ? (
            <span className="text-[#D97706] font-medium">Reconnecting signaling...</span>
          ) : (
            <span>Connecting to signaling server...</span>
          )}
        </div>
      </div>

      {/* Main Two-Column Workstation */}
      <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (7 cols): Audio Source Deck & Live Stereo Monitor */}
        <section className="lg:col-span-7 bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-[#09090B]">Audio Input Source</h2>
            <div
              role="tablist"
              aria-label="Audio source selection"
              className="grid grid-cols-2 sm:flex items-center gap-1 p-1 bg-[#F4F4F5] rounded-xl"
            >
              {(
                [
                  { id: 'tone', label: 'Sync Tone', Icon: Waves },
                  { id: 'system', label: 'System / Tab', Icon: MonitorSpeaker },
                  { id: 'line-in', label: 'Audio Jack', Icon: Mic },
                  { id: 'file', label: 'Audio File', Icon: FileAudio },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = selectedSource === id;
                return (
                  <button
                    key={id}
                    role="tab"
                    type="button"
                    aria-selected={active}
                    onClick={() => handleSelectSourceTab(id)}
                    className={`min-h-[40px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#2563EB] ${
                      active
                        ? 'bg-white text-[#09090B] shadow-xs'
                        : 'text-[#52525B] hover:text-[#09090B]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Contextual Source Configuration Area */}
          <div className="mt-5 pt-5 border-t border-[#E5E7EB]">
            {selectedSource === 'tone' && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-[#09090B]">
                  Built-in Sync Test Tone (120 BPM Stereo)
                </p>
                <p className="text-sm text-[#52525B] leading-relaxed">
                  Generates a crisp downbeat sync click followed by alternating Left and Right
                  reference tones. Ideal for locking millisecond trim across every phone and laptop
                  before switching to music.
                </p>
              </div>
            )}

            {selectedSource === 'system' && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-[#09090B]">
                  System or Browser Tab Audio Capture
                </p>
                <p className="text-sm text-[#52525B] leading-relaxed">
                  Stream Spotify, YouTube, DAW output, or any browser tab directly from a laptop or
                  desktop. When prompted, select a tab or screen and check{' '}
                  <strong className="font-medium text-[#09090B]">Also share audio</strong>.
                </p>
                {!displayCaptureSupported && (
                  <p className="text-xs font-medium text-[#D97706] pt-1">
                    This mobile browser does not expose system capture. Use Audio Jack / Mic, Audio
                    File Deck, or Sync Tone on mobile.
                  </p>
                )}
              </div>
            )}

            {selectedSource === 'line-in' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="master-audio-input"
                    className="text-sm font-medium text-[#09090B]"
                  >
                    Audio Jack / Line-In / Microphone
                  </label>
                  <button
                    type="button"
                    onClick={() => void refreshDevices()}
                    className="min-h-[36px] px-2.5 text-xs font-medium text-[#52525B] hover:text-[#09090B] flex items-center gap-1.5 rounded-lg hover:bg-[#F4F4F5] transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Refresh Inputs</span>
                  </button>
                </div>
                <select
                  id="master-audio-input"
                  value={selectedDeviceId}
                  onChange={(e) => setSelectedDeviceId(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#D4D4D8] bg-[#FAFAFA] text-sm text-[#09090B] focus:outline-none focus:border-[#2563EB] focus:bg-white"
                >
                  {audioInputs.length === 0 ? (
                    <option value="">Default System Audio Input</option>
                  ) : (
                    audioInputs.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))
                  )}
                </select>
                <p className="text-xs text-[#52525B]">
                  Echo cancellation, noise suppression, and auto-gain are disabled automatically for
                  uncompressed music fidelity.
                </p>
              </div>
            )}

            {selectedSource === 'file' && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#09090B] truncate">
                      {fileDeck.fileName ?? 'Local Audio File Deck'}
                    </p>
                    <p className="text-xs text-[#52525B] mt-0.5">
                      Supports MP3, WAV, FLAC, OGG, and M4A · Decoded locally on Master
                    </p>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*"
                    onChange={handleFileChange}
                    className="hidden"
                    aria-label="Choose local audio file"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[44px] px-4 py-2 text-sm font-medium bg-[#FAFAFA] hover:bg-[#F4F4F5] text-[#09090B] border border-[#D4D4D8] rounded-xl flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Upload className="w-4 h-4" aria-hidden="true" />
                    <span>{fileDeck.fileName ? 'Change File' : 'Choose Audio File'}</span>
                  </button>
                </div>

                {fileDeck.fileName && (
                  <div className="pt-3 border-t border-[#E5E7EB] space-y-3">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void audioEngineRef.current?.toggleFilePlayback()}
                        aria-label={fileDeck.playing ? 'Pause track' : 'Play track'}
                        className="min-h-[44px] min-w-[44px] rounded-xl bg-[#09090B] text-white hover:bg-[#27272A] flex items-center justify-center shrink-0 cursor-pointer"
                      >
                        {fileDeck.playing ? (
                          <Pause className="w-4 h-4" />
                        ) : (
                          <Play className="w-4 h-4" />
                        )}
                      </button>
                      <div className="flex-1 min-w-0">
                        <input
                          type="range"
                          min={0}
                          max={fileDeck.duration || 100}
                          step={0.1}
                          value={fileDeck.currentTime}
                          onChange={(e) =>
                            audioEngineRef.current?.seekFile(Number(e.target.value))
                          }
                          aria-label="Track playback position"
                          className="w-full sync-slider"
                        />
                        <div className="mt-1 flex justify-between font-mono tabular-nums text-xs text-[#52525B]">
                          <span>{formatSeconds(fileDeck.currentTime)}</span>
                          <span>{formatSeconds(fileDeck.duration)}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => audioEngineRef.current?.setFileLoop(!fileDeck.loop)}
                        aria-pressed={fileDeck.loop}
                        className={`min-h-[40px] px-3 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          fileDeck.loop
                            ? 'bg-[#EFF6FF] border-[#BFDBFE] text-[#2563EB]'
                            : 'bg-white border-[#E5E7EB] text-[#52525B]'
                        }`}
                      >
                        Loop {fileDeck.loop ? 'On' : 'Off'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {sourceError && (
              <p
                role="alert"
                className="mt-3 text-xs font-medium text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2"
              >
                {sourceError}
              </p>
            )}
          </div>

          {/* Real-Time Stereo Monitor Canvas */}
          <div className="mt-6">
            <div className="flex items-center justify-between text-xs text-[#52525B] mb-2">
              <span className="font-medium text-[#09090B]">Master Bus Monitor</span>
              <span className="font-mono tabular-nums">
                {broadcasting ? 'Live Stereo Signal' : 'Idle · Ready'}
              </span>
            </div>
            <AudioVisualizer
              analysers={analysers}
              active={broadcasting}
              label="Master stereo audio output waveform and peak meter"
            />
          </div>

          {/* Primary Broadcast Action & Output Gain */}
          <div className="mt-6 pt-5 border-t border-[#E5E7EB] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              {!broadcasting ? (
                <button
                  type="button"
                  onClick={() => void handleStartSource(selectedSource)}
                  className="min-h-[48px] px-6 py-3 bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold rounded-xl transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                >
                  <Radio className="w-4 h-4" aria-hidden="true" />
                  <span>Start Broadcast</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStopBroadcast}
                  className="min-h-[48px] px-6 py-3 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-sm font-semibold rounded-xl transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#DC2626]"
                >
                  <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                  <span>Stop Broadcast</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleToggleLocalMonitor}
                aria-pressed={localMonitor}
                className={`min-h-[48px] px-4 py-2.5 text-sm font-medium rounded-xl border transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer ${
                  localMonitor
                    ? 'bg-[#EFF6FF] border-[#BFDBFE] text-[#2563EB]'
                    : 'bg-white border-[#D4D4D8] text-[#09090B] hover:bg-[#FAFAFA]'
                }`}
              >
                {localMonitor ? (
                  <Volume2 className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <VolumeX className="w-4 h-4" aria-hidden="true" />
                )}
                <span>Local Monitor {localMonitor ? 'On' : 'Off'}</span>
              </button>
            </div>

            <div className="w-full sm:w-44">
              <div className="flex items-center justify-between text-xs mb-1">
                <label htmlFor="master-gain" className="font-medium text-[#52525B]">
                  Output Gain
                </label>
                <span className="font-mono tabular-nums text-[#09090B]">{masterGainPct}%</span>
              </div>
              <input
                id="master-gain"
                type="range"
                min={0}
                max={150}
                step={1}
                value={masterGainPct}
                onChange={(e) => handleGainChange(Number(e.target.value))}
                className="w-full sync-slider"
              />
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN (5 cols): Session Code Pairing & Connected Devices Rack */}
        <div className="lg:col-span-5 space-y-6">
          {/* Session Code & Network Mode */}
          <section className="bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#09090B]">Session Pairing Code</h2>
              <span className="text-xs text-[#52525B]">Share on same Wi-Fi</span>
            </div>

            <div className="mt-4 py-4 px-5 rounded-xl bg-[#FAFAFA] border border-[#E5E7EB] flex items-center justify-between gap-4">
              <span
                data-testid="master-session-code"
                className="font-mono tabular-nums text-3xl sm:text-4xl font-semibold tracking-[0.14em] text-[#09090B]"
              >
                {formattedCode}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopy('code')}
                  disabled={!room}
                  aria-label="Copy session code"
                  className="min-h-[44px] px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#09090B] hover:bg-[#27272A] disabled:opacity-40 text-white transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  {copiedType === 'code' ? (
                    <>
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleCopy('link')}
                disabled={!room}
                className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-[#2563EB] hover:bg-[#EFF6FF] rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                {copiedType === 'link' ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Join Link Copied</span>
                  </>
                ) : (
                  <>
                    <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Copy Direct Join Link</span>
                  </>
                )}
              </button>

              {primaryLanIp && (
                <span className="font-mono tabular-nums text-xs text-[#52525B]">
                  LAN {primaryLanIp}:{networkInfo?.port ?? 3000}
                </span>
              )}
            </div>

            {/* Connectivity Mode Switcher */}
            <div className="mt-5 pt-5 border-t border-[#E5E7EB]">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <span className="text-xs font-semibold text-[#09090B]">Connectivity Mode</span>
                <span className="text-xs text-[#52525B]">
                  {networkMode === 'lan-p2p' ? 'Host candidates only' : 'LAN + STUN traversal'}
                </span>
              </div>
              <div
                role="group"
                aria-label="WebRTC connectivity mode"
                className="grid grid-cols-2 gap-1 p-1 bg-[#F4F4F5] rounded-xl"
              >
                <button
                  type="button"
                  aria-pressed={networkMode === 'lan-p2p'}
                  onClick={() => handleNetworkModeChange('lan-p2p')}
                  className={`min-h-[44px] px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    networkMode === 'lan-p2p'
                      ? 'bg-white text-[#09090B] shadow-xs'
                      : 'text-[#52525B] hover:text-[#09090B]'
                  }`}
                >
                  Local Wi-Fi P2P
                </button>
                <button
                  type="button"
                  aria-pressed={networkMode === 'hybrid-stun'}
                  onClick={() => handleNetworkModeChange('hybrid-stun')}
                  className={`min-h-[44px] px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    networkMode === 'hybrid-stun'
                      ? 'bg-white text-[#09090B] shadow-xs'
                      : 'text-[#52525B] hover:text-[#09090B]'
                  }`}
                >
                  Hybrid STUN
                </button>
              </div>
            </div>
          </section>

          {/* Connected Listeners Rack (up to 16 devices) */}
          <section className="bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#E5E7EB]">
              <h2 className="text-base font-semibold text-[#09090B]">Connected Devices</h2>
              <span
                data-testid="listener-count"
                className="font-mono tabular-nums text-xs font-medium text-[#52525B]"
              >
                {listeners.length} / {room?.maxListeners ?? 16} listeners
              </span>
            </div>

            {listeners.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-sm font-medium text-[#09090B]">Waiting for listeners</p>
                <p className="mt-1 text-xs text-[#52525B] max-w-xs mx-auto leading-relaxed">
                  Open SyncAudio on any phone, tablet, or laptop on the same Wi-Fi and enter{' '}
                  <span className="font-mono font-semibold text-[#09090B]">{formattedCode}</span>.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[#E5E7EB]" aria-label="Connected listener devices">
                {listeners.map((listener) => (
                  <li
                    key={listener.id}
                    className="py-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-[#09090B] truncate">
                          {listener.name}
                        </span>
                        {listener.mutedByMaster && (
                          <span className="text-xs font-medium text-[#DC2626] whitespace-nowrap">
                            Muted
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[#52525B]">
                        <span
                          className={`whitespace-nowrap ${
                            listener.connectionState === 'connected'
                              ? 'text-[#16A34A] font-medium'
                              : listener.connectionState === 'reconnecting'
                              ? 'text-[#D97706] font-medium'
                              : 'text-[#52525B]'
                          }`}
                        >
                          {listener.connectionState === 'connected'
                            ? 'Connected'
                            : listener.connectionState === 'reconnecting'
                            ? 'Reconnecting'
                            : 'Connecting'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="whitespace-nowrap">
                          {listener.icePath === 'lan-direct'
                            ? 'LAN Direct'
                            : listener.icePath === 'stun'
                            ? 'STUN'
                            : listener.sameNetwork
                            ? 'Same Wi-Fi'
                            : 'Diff subnet'}
                        </span>
                        {listener.rttMs !== null && (
                          <span className="font-mono tabular-nums whitespace-nowrap">
                            · {listener.rttMs} ms
                          </span>
                        )}
                        <span className="font-mono tabular-nums whitespace-nowrap">
                          · {listener.syncOffsetMs >= 0 ? '+' : ''}
                          {listener.syncOffsetMs} ms
                        </span>
                        <span className="capitalize whitespace-nowrap">
                          · {listener.channelMode}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleToggleMuteListener(listener)}
                        aria-label={`${listener.mutedByMaster ? 'Unmute' : 'Mute'} ${listener.name}`}
                        aria-pressed={listener.mutedByMaster}
                        className={`min-h-[40px] min-w-[40px] px-2.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                          listener.mutedByMaster
                            ? 'bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]'
                            : 'bg-white border-[#E5E7EB] text-[#52525B] hover:text-[#09090B] hover:bg-[#FAFAFA]'
                        }`}
                      >
                        {listener.mutedByMaster ? (
                          <VolumeX className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <Volume2 className="w-4 h-4" aria-hidden="true" />
                        )}
                        <span className="hidden sm:inline">
                          {listener.mutedByMaster ? 'Unmute' : 'Mute'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleKickListener(listener)}
                        aria-label={`Kick ${listener.name}`}
                        className="min-h-[40px] min-w-[40px] px-2.5 rounded-lg border border-[#E5E7EB] bg-white text-[#52525B] hover:text-[#DC2626] hover:border-[#FECACA] hover:bg-[#FEF2F2] text-xs font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer"
                      >
                        <UserX className="w-4 h-4" aria-hidden="true" />
                        <span className="hidden sm:inline">Kick</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </main>
  );
};
