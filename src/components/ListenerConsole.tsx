import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Headphones,
  Minus,
  Plus,
  RotateCcw,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ChannelMode, RoomSnapshot } from '../../shared/protocol';
import type { AudioAnalysers } from '../lib/audioSources';
import {
  clampSyncTrimMs,
  formatRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
} from '../lib/audioSync';
import {
  WakeLockController,
  detectDeviceType,
  getDefaultDeviceName,
  supportsWakeLock,
} from '../lib/device';
import { SignalingClient, type SignalingStatus } from '../lib/signalingClient';
import { ListenerReceiver, type ListenerStats } from '../lib/webrtc';
import { AudioVisualizer } from './AudioVisualizer';

interface ListenerConsoleProps {
  initialCode?: string;
  autoJoin?: boolean;
  onSessionStateChange?: (active: boolean) => void;
}

export const ListenerConsole: React.FC<ListenerConsoleProps> = ({
  initialCode = '',
  autoJoin = false,
  onSessionStateChange,
}) => {
  const signalingRef = useRef<SignalingClient | null>(null);
  const receiverRef = useRef<ListenerReceiver | null>(null);
  const wakeLockRef = useRef<WakeLockController | null>(null);
  const autoJoinAttemptedRef = useRef(false);

  const [codeInput, setCodeInput] = useState(() =>
    initialCode ? formatRoomCode(initialCode) : ''
  );
  const [deviceName, setDeviceName] = useState(() => getDefaultDeviceName('listener'));
  const [wsStatus, setWsStatus] = useState<SignalingStatus>('connecting');
  const [joining, setJoining] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [peerId, setPeerId] = useState<string | null>(null);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [localMuted, setLocalMuted] = useState(false);
  const [mutedByMaster, setMutedByMaster] = useState(false);
  const [volumePct, setVolumePct] = useState(100);
  const [syncTrimMs, setSyncTrimMs] = useState(0);
  const [channelMode, setChannelMode] = useState<ChannelMode>('stereo');
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [wakeLockSupported] = useState(() => supportsWakeLock());

  const [analysers, setAnalysers] = useState<AudioAnalysers | null>(null);
  const [clockRttMs, setClockRttMs] = useState<number | null>(null);
  const [stats, setStats] = useState<ListenerStats>({
    connectionState: 'connecting',
    icePath: 'negotiating',
    rttMs: null,
    jitterMs: null,
    bitrateKbps: null,
    packetsLost: 0,
  });

  // Keep latest values accessible inside telemetry interval without recreating listeners
  const syncTrimRef = useRef(syncTrimMs);
  const channelModeRef = useRef(channelMode);
  const clockRttRef = useRef(clockRttMs);
  syncTrimRef.current = syncTrimMs;
  channelModeRef.current = channelMode;
  clockRttRef.current = clockRttMs;

  useEffect(() => {
    const signaling = new SignalingClient();
    const wakeLock = new WakeLockController((active) => setWakeLockActive(active));
    signalingRef.current = signaling;
    wakeLockRef.current = wakeLock;

    const unsubStatus = signaling.onStatus((status) => {
      setWsStatus(status);
      if (
        status === 'open' &&
        autoJoin &&
        initialCode &&
        isValidRoomCode(initialCode) &&
        !autoJoinAttemptedRef.current
      ) {
        autoJoinAttemptedRef.current = true;
        setJoining(true);
        signaling.send({
          type: 'room:join',
          code: normalizeRoomCode(initialCode),
          name: deviceName,
          deviceType: detectDeviceType(),
        });
      }
    });

    const unsubClock = signaling.onClockSync((est) => {
      setClockRttMs(est.rttMs);
    });

    const unsubMsg = signaling.onMessage((msg) => {
      switch (msg.type) {
        case 'room:joined': {
          setJoining(false);
          setErrorMsg(null);
          setRoom(msg.room);
          setPeerId(msg.peerId);
          setMutedByMaster(false);
          onSessionStateChange?.(true);

          receiverRef.current?.dispose();
          const receiver = new ListenerReceiver({
            signaling,
            networkMode: msg.room.networkMode,
            masterId: msg.masterId,
            onStats: (nextStats) => {
              setStats(nextStats);
              signaling.send({
                type: 'listener:telemetry',
                syncOffsetMs: syncTrimRef.current,
                channelMode: channelModeRef.current,
                rttMs: nextStats.rttMs ?? clockRttRef.current,
                icePath: nextStats.icePath,
                connectionState: nextStats.connectionState,
              });
            },
            onAudioUnlock: (unlocked) => {
              setAudioUnlocked(unlocked);
              setAnalysers(receiver.getAnalysers());
            },
            onMasterMute: (muted) => {
              setMutedByMaster(muted);
            },
          });
          receiver.setSyncTrimMs(syncTrimRef.current);
          receiver.setChannelMode(channelModeRef.current);
          receiver.setVolume(volumePct / 100);
          receiverRef.current = receiver;
          break;
        }
        case 'room:updated': {
          setRoom(msg.room);
          receiverRef.current?.setNetworkMode(msg.room.networkMode);
          break;
        }
        case 'signal:offer': {
          void receiverRef.current?.handleOffer(msg.fromId, msg.sdp).then(() => {
            setAnalysers(receiverRef.current?.getAnalysers() ?? null);
          });
          break;
        }
        case 'signal:ice': {
          void receiverRef.current?.handleIceCandidate(msg.candidate);
          break;
        }
        case 'listener:muted': {
          setMutedByMaster(msg.muted);
          receiverRef.current?.setMutedByMaster(msg.muted);
          break;
        }
        case 'listener:kicked': {
          setErrorMsg(msg.reason);
          cleanupActiveReceiver();
          break;
        }
        case 'room:closed': {
          setErrorMsg(msg.reason);
          cleanupActiveReceiver();
          break;
        }
        case 'error': {
          setJoining(false);
          setErrorMsg(msg.message);
          break;
        }
      }
    });

    signaling.connect();

    return () => {
      onSessionStateChange?.(false);
      unsubStatus();
      unsubClock();
      unsubMsg();
      signaling.send({ type: 'room:leave' });
      receiverRef.current?.dispose();
      wakeLock.dispose();
      signaling.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cleanupActiveReceiver = () => {
    receiverRef.current?.dispose();
    receiverRef.current = null;
    setRoom(null);
    setPeerId(null);
    setAudioUnlocked(false);
    setMutedByMaster(false);
    setAnalysers(null);
    void wakeLockRef.current?.disable();
    onSessionStateChange?.(false);
  };

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = normalizeRoomCode(codeInput);
    if (!isValidRoomCode(clean)) {
      setErrorMsg('Enter a valid 6-character session code shown on the Master device.');
      return;
    }
    setErrorMsg(null);
    setJoining(true);
    signalingRef.current?.send({
      type: 'room:join',
      code: clean,
      name: deviceName.trim() || getDefaultDeviceName('listener'),
      deviceType: detectDeviceType(),
    });
  };

  const handleDisconnect = () => {
    signalingRef.current?.send({ type: 'room:leave' });
    cleanupActiveReceiver();
    setErrorMsg(null);
  };

  const handleEnableOrToggleAudio = async () => {
    const receiver = receiverRef.current;
    if (!receiver) return;

    if (!audioUnlocked) {
      const ok = await receiver.unlockAudio();
      setAudioUnlocked(ok);
      setAnalysers(receiver.getAnalysers());
      return;
    }

    const nextMuted = !localMuted;
    setLocalMuted(nextMuted);
    receiver.setLocalMuted(nextMuted);
  };

  const pushTelemetryImmediate = (nextTrim: number, nextChannel: ChannelMode) => {
    const current = receiverRef.current?.getStatsSnapshot() ?? stats;
    signalingRef.current?.send({
      type: 'listener:telemetry',
      syncOffsetMs: nextTrim,
      channelMode: nextChannel,
      rttMs: current.rttMs ?? clockRttMs,
      icePath: current.icePath,
      connectionState: current.connectionState,
    });
  };

  const handleSyncTrimChange = (nextRaw: number) => {
    const clamped = clampSyncTrimMs(nextRaw);
    setSyncTrimMs(clamped);
    receiverRef.current?.setSyncTrimMs(clamped);
    pushTelemetryImmediate(clamped, channelMode);
  };

  const handleChannelChange = (mode: ChannelMode) => {
    setChannelMode(mode);
    receiverRef.current?.setChannelMode(mode);
    pushTelemetryImmediate(syncTrimMs, mode);
  };

  const handleVolumeChange = (pct: number) => {
    setVolumePct(pct);
    receiverRef.current?.setVolume(pct / 100);
  };

  const handleToggleWakeLock = async () => {
    if (!wakeLockRef.current) return;
    if (wakeLockActive) {
      await wakeLockRef.current.disable();
    } else {
      await wakeLockRef.current.enable();
    }
  };

  const selfListener = room?.listeners.find((l) => l.id === peerId) ?? null;
  const effectiveRtt = stats.rttMs ?? clockRttMs;

  if (!room) {
    return (
      <main className="max-w-xl mx-auto px-4 sm:px-6 py-10 sm:py-16">
        <section className="bg-white border border-[#E5E7EB] rounded-2xl p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#F4F4F5] text-[#09090B] flex items-center justify-center shrink-0">
              <Headphones className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#09090B]">
                Join Audio Session
              </h1>
              <p className="text-xs text-[#52525B] mt-0.5">
                Enter the 6-character code shown on the Master device
              </p>
            </div>
          </div>

          <form onSubmit={handleJoinSubmit} className="mt-6 space-y-5" noValidate>
            <div>
              <label
                htmlFor="listener-code-input"
                className="block text-xs font-medium text-[#52525B] mb-2"
              >
                Session code
              </label>
              <input
                id="listener-code-input"
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                placeholder="K4M-8P2"
                value={codeInput}
                onChange={(e) => {
                  const clean = normalizeRoomCode(e.target.value);
                  setCodeInput(formatRoomCode(clean));
                  if (errorMsg) setErrorMsg(null);
                }}
                aria-invalid={Boolean(errorMsg)}
                className="w-full min-h-[52px] px-4 rounded-xl border border-[#D4D4D8] bg-[#FAFAFA] font-mono text-2xl tracking-[0.16em] uppercase text-[#09090B] placeholder:text-[#A1A1AA] focus:outline-none focus:border-[#2563EB] focus:bg-white transition-colors"
              />
            </div>

            <div>
              <label
                htmlFor="listener-device-name"
                className="block text-xs font-medium text-[#52525B] mb-2"
              >
                Device name
              </label>
              <input
                id="listener-device-name"
                type="text"
                maxLength={32}
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="Kitchen Phone"
                className="w-full min-h-[46px] px-4 rounded-xl border border-[#D4D4D8] bg-[#FAFAFA] text-sm text-[#09090B] focus:outline-none focus:border-[#2563EB] focus:bg-white transition-colors"
              />
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="flex items-start gap-2.5 text-xs font-medium text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-3.5 py-3"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={joining || wsStatus !== 'open'}
              className="w-full min-h-[48px] px-5 py-3 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
            >
              {joining
                ? 'Connecting to Master...'
                : wsStatus !== 'open'
                ? 'Connecting to signaling...'
                : 'Connect to Broadcast'}
            </button>
          </form>

          <p className="mt-5 pt-4 border-t border-[#E5E7EB] text-xs text-[#52525B] leading-relaxed">
            Ensure this device is connected to the same Wi-Fi network as the Master host for direct
            sub-10 ms local audio synchronization.
          </p>
        </section>
      </main>
    );
  }

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
      {/* Header & Real Live Link Telemetry */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-[#E5E7EB]">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#09090B]">
            Listener Receiver
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-[#52525B]">
            <span className="font-mono font-semibold text-[#09090B]">
              {formatRoomCode(room.code)}
            </span>
            <span aria-hidden="true">·</span>
            <span>Host: {room.masterName}</span>
            <span aria-hidden="true">·</span>
            <span
              className={
                stats.connectionState === 'connected'
                  ? 'font-semibold text-[#16A34A]'
                  : stats.connectionState === 'reconnecting'
                  ? 'font-semibold text-[#D97706]'
                  : 'text-[#52525B]'
              }
            >
              {stats.connectionState === 'connected'
                ? 'Connected'
                : stats.connectionState === 'reconnecting'
                ? 'Reconnecting'
                : 'Negotiating P2P'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {stats.icePath === 'lan-direct'
                ? 'LAN Direct'
                : stats.icePath === 'stun'
                ? 'STUN P2P'
                : room.networkMode === 'lan-p2p'
                ? 'Local Wi-Fi P2P'
                : 'Hybrid STUN'}
            </span>
            {effectiveRtt !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{effectiveRtt} ms RTT</span>
              </>
            )}
            {stats.bitrateKbps !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{stats.bitrateKbps} kbps</span>
              </>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={handleDisconnect}
          className="min-h-[44px] px-4 py-2 text-xs font-medium text-[#52525B] hover:text-[#09090B] bg-white border border-[#D4D4D8] hover:bg-[#F4F4F5] rounded-xl transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer"
        >
          Disconnect
        </button>
      </div>

      {/* Same-Wi-Fi mismatch or Master Mute Alerts */}
      {selfListener && !selfListener.sameNetwork && room.networkMode === 'lan-p2p' && (
        <div
          role="status"
          className="mt-5 flex items-start gap-2.5 text-xs font-medium text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-xl px-4 py-3"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#D97706]" aria-hidden="true" />
          <span>
            Subnet differs from Master host. Connect both devices to the same Wi-Fi network, or ask
            the Master to switch to Hybrid STUN mode.
          </span>
        </div>
      )}

      {mutedByMaster && (
        <div
          role="alert"
          className="mt-5 flex items-start gap-2.5 text-sm font-medium text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-4 py-3"
        >
          <VolumeX className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>Audio output is currently muted by the Master host.</span>
        </div>
      )}

      {/* Main Two-Column Receiver Workspace */}
      <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (7 cols): Audio Unlock, Live Waveform & Volume */}
        <section className="lg:col-span-7 bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-base font-semibold text-[#09090B]">Live Stream</h2>
              <p className="text-xs text-[#52525B] mt-0.5">
                {room.broadcasting
                  ? `Receiving: ${room.sourceLabel}`
                  : 'Waiting for Master to start broadcasting'}
              </p>
            </div>
            <span className="font-mono tabular-nums text-xs text-[#52525B]">
              {room.listeners.length} / {room.maxListeners} devices
            </span>
          </div>

          <AudioVisualizer
            analysers={analysers}
            active={audioUnlocked && !localMuted && !mutedByMaster && room.broadcasting}
            label="Incoming synchronized stereo audio waveform"
            accentColor="#16A34A"
          />

          {/* Primary iOS / Android Autoplay Unlock + Playback Control */}
          <div className="mt-6">
            <button
              type="button"
              onClick={() => void handleEnableOrToggleAudio()}
              className={`w-full min-h-[52px] px-5 py-3.5 text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] ${
                !audioUnlocked
                  ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                  : localMuted
                  ? 'bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[#09090B]'
                  : 'bg-[#09090B] hover:bg-[#27272A] text-white'
              }`}
            >
              {!audioUnlocked ? (
                <>
                  <Volume2 className="w-5 h-5" aria-hidden="true" />
                  <span>Tap to Enable Audio Playback</span>
                </>
              ) : localMuted ? (
                <>
                  <VolumeX className="w-5 h-5" aria-hidden="true" />
                  <span>Local Playback Muted — Tap to Unmute</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-5 h-5" aria-hidden="true" />
                  <span>Playing Synchronized Audio — Tap to Mute</span>
                </>
              )}
            </button>
          </div>

          {/* Volume & Wake Lock Row */}
          <div className="mt-6 pt-5 border-t border-[#E5E7EB] grid grid-cols-1 sm:grid-cols-2 gap-5 items-center">
            <div>
              <div className="flex items-center justify-between text-xs mb-2">
                <label htmlFor="listener-volume" className="font-medium text-[#09090B]">
                  Speaker Volume
                </label>
                <span className="font-mono tabular-nums text-[#52525B]">{volumePct}%</span>
              </div>
              <input
                id="listener-volume"
                type="range"
                min={0}
                max={100}
                step={1}
                value={volumePct}
                onChange={(e) => handleVolumeChange(Number(e.target.value))}
                className="w-full sync-slider"
              />
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-3">
              <button
                type="button"
                onClick={() => void handleToggleWakeLock()}
                disabled={!wakeLockSupported}
                aria-pressed={wakeLockActive}
                className={`min-h-[44px] w-full sm:w-auto px-4 py-2 text-xs font-medium rounded-xl border transition-colors flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                  wakeLockActive
                    ? 'bg-[#EFF6FF] border-[#BFDBFE] text-[#2563EB]'
                    : 'bg-white border-[#D4D4D8] text-[#09090B] hover:bg-[#FAFAFA]'
                }`}
              >
                <Sun className="w-4 h-4" aria-hidden="true" />
                <span>
                  {wakeLockSupported
                    ? wakeLockActive
                      ? 'Screen Awake On'
                      : 'Keep Screen Awake'
                    : 'Wake Lock Unavailable'}
                </span>
              </button>
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN (5 cols): Millisecond Sync Trim & Stereo Channel Routing */}
        <div className="lg:col-span-5 space-y-6">
          {/* Acoustic Millisecond Sync Trim */}
          <section className="bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#09090B]">Acoustic Sync Trim</h2>
                <p className="text-xs text-[#52525B] mt-0.5">
                  Align this speaker in 1 ms steps to eliminate room echo
                </p>
              </div>
              <span
                data-testid="sync-trim-value"
                className="font-mono tabular-nums text-lg font-semibold text-[#09090B] whitespace-nowrap shrink-0"
              >
                {syncTrimMs >= 0 ? `+${syncTrimMs}` : syncTrimMs} ms
              </span>
            </div>

            <div className="mt-5">
              <input
                type="range"
                min={-50}
                max={200}
                step={1}
                value={syncTrimMs}
                onChange={(e) => handleSyncTrimChange(Number(e.target.value))}
                aria-label="Acoustic sync trim in milliseconds"
                className="w-full sync-slider"
              />
              <div className="mt-1.5 flex justify-between font-mono tabular-nums text-[11px] text-[#71717A]">
                <span>-50 ms (earlier)</span>
                <span>0 ms</span>
                <span>+200 ms (later)</span>
              </div>
            </div>

            {/* Precision 1ms / 5ms Nudge Buttons */}
            <div className="mt-4 grid grid-cols-5 gap-1.5">
              <button
                type="button"
                onClick={() => handleSyncTrimChange(syncTrimMs - 5)}
                aria-label="Decrease sync trim by 5 milliseconds"
                className="min-h-[44px] rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] hover:bg-[#F4F4F5] font-mono tabular-nums text-xs font-medium text-[#09090B] cursor-pointer"
              >
                -5
              </button>
              <button
                type="button"
                onClick={() => handleSyncTrimChange(syncTrimMs - 1)}
                aria-label="Decrease sync trim by 1 millisecond"
                className="min-h-[44px] rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] hover:bg-[#F4F4F5] font-mono tabular-nums text-xs font-medium text-[#09090B] flex items-center justify-center gap-0.5 cursor-pointer"
              >
                <Minus className="w-3 h-3" aria-hidden="true" />1
              </button>
              <button
                type="button"
                onClick={() => handleSyncTrimChange(0)}
                aria-label="Reset sync trim to 0 milliseconds"
                className="min-h-[44px] rounded-lg border border-[#E5E7EB] bg-white hover:bg-[#F4F4F5] text-xs font-medium text-[#52525B] flex items-center justify-center cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => handleSyncTrimChange(syncTrimMs + 1)}
                aria-label="Increase sync trim by 1 millisecond"
                className="min-h-[44px] rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] hover:bg-[#F4F4F5] font-mono tabular-nums text-xs font-medium text-[#09090B] flex items-center justify-center gap-0.5 cursor-pointer"
              >
                <Plus className="w-3 h-3" aria-hidden="true" />1
              </button>
              <button
                type="button"
                onClick={() => handleSyncTrimChange(syncTrimMs + 5)}
                aria-label="Increase sync trim by 5 milliseconds"
                className="min-h-[44px] rounded-lg border border-[#E5E7EB] bg-[#FAFAFA] hover:bg-[#F4F4F5] font-mono tabular-nums text-xs font-medium text-[#09090B] cursor-pointer"
              >
                +5
              </button>
            </div>

            {/* Quick Acoustic Presets */}
            <div className="mt-4 pt-4 border-t border-[#E5E7EB] flex flex-wrap gap-2">
              {(
                [
                  { label: 'Wired 0 ms', value: 0 },
                  { label: 'Phone +15 ms', value: 15 },
                  { label: 'Bluetooth +120 ms', value: 120 },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => handleSyncTrimChange(preset.value)}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer ${
                    syncTrimMs === preset.value
                      ? 'bg-[#EFF6FF] border-[#BFDBFE] text-[#2563EB]'
                      : 'bg-white border-[#E5E7EB] text-[#52525B] hover:text-[#09090B]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </section>

          {/* Stereo / Left / Right Channel Routing */}
          <section className="bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6">
            <h2 className="text-base font-semibold text-[#09090B]">Channel Routing</h2>
            <p className="text-xs text-[#52525B] mt-0.5">
              Turn multiple devices into a dedicated Left and Right stereo speaker array
            </p>

            <div
              role="group"
              aria-label="Speaker channel routing"
              className="mt-4 grid grid-cols-3 gap-1 p-1 bg-[#F4F4F5] rounded-xl"
            >
              {(
                [
                  { id: 'stereo', label: 'Stereo' },
                  { id: 'left', label: 'Left Only' },
                  { id: 'right', label: 'Right Only' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={channelMode === opt.id}
                  onClick={() => handleChannelChange(opt.id)}
                  className={`min-h-[44px] px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                    channelMode === opt.id
                      ? 'bg-white text-[#09090B] shadow-xs'
                      : 'text-[#52525B] hover:text-[#09090B]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
};
