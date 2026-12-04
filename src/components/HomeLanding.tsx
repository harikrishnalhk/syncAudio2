import React, { useState } from 'react';
import { ArrowRight, Radio, Headphones } from 'lucide-react';
import { formatRoomCode, isValidRoomCode, normalizeRoomCode } from '../lib/audioSync';

interface HomeLandingProps {
  initialJoinCode?: string;
  onStartMaster: () => void;
  onJoinWithCode: (code: string) => void;
}

export const HomeLanding: React.FC<HomeLandingProps> = ({
  initialJoinCode = '',
  onStartMaster,
  onJoinWithCode,
}) => {
  const [codeInput, setCodeInput] = useState(() =>
    initialJoinCode ? formatRoomCode(initialJoinCode) : ''
  );
  const [error, setError] = useState<string | null>(null);

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = normalizeRoomCode(e.target.value);
    setCodeInput(formatRoomCode(raw));
    if (error) setError(null);
  };

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = normalizeRoomCode(codeInput);
    if (!isValidRoomCode(clean)) {
      setError('Enter a 6-character session code shown on the Master device.');
      return;
    }
    setError(null);
    onJoinWithCode(clean);
  };

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-16">
      {/* Hero Intro */}
      <div className="max-w-3xl">
        <p className="text-sm font-medium text-[#52525B]">
          WebRTC Local Audio Broadcast · Up to 16 Devices · iOS, Android & Desktop
        </p>
        <h1 className="mt-3 text-3xl sm:text-5xl font-bold tracking-tight text-[#09090B] leading-[1.12]">
          Real-time audio synced across every device on your Wi-Fi.
        </h1>
        <p className="mt-4 text-base sm:text-lg text-[#52525B] leading-relaxed max-w-2xl">
          Turn one laptop or phone into a low-latency Master audio jack and pair listeners
          instantly with a 6-character session code. Engineered with 10 ms stereo Opus frames and
          per-speaker millisecond trim.
        </p>
      </div>

      {/* Primary Two-Column Action Workspace */}
      <div className="mt-10 grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Master Entry */}
        <section className="bg-white border border-[#E5E7EB] rounded-2xl p-6 sm:p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center shrink-0">
                <Radio className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-[#09090B]">Master Audio Host</h2>
                <p className="text-xs text-[#52525B] mt-0.5">
                  Broadcast live audio · Generate session code
                </p>
              </div>
            </div>

            <p className="mt-5 text-sm text-[#52525B] leading-relaxed">
              Capture system or browser tab audio, plug into a line-in/microphone audio jack, play
              local files from the deck, or run the built-in sync test tone. Manage up to 16
              connected devices with per-listener mute and kick controls.
            </p>

            <div className="mt-6">
              <p className="text-xs font-medium text-[#52525B] mb-2">Instant broadcast</p>
              <button
                type="button"
                onClick={onStartMaster}
                className="w-full min-h-[48px] px-5 py-3 bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
              >
                <span>Host Audio Session</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="mt-6 pt-5 border-t border-[#E5E7EB] flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#52525B]">
            <span>Local Wi-Fi P2P</span>
            <span aria-hidden="true">·</span>
            <span>Hybrid STUN</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">256 kbps Opus</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">10 ms frames</span>
          </div>
        </section>

        {/* Listener Entry */}
        <section className="bg-white border border-[#E5E7EB] rounded-2xl p-6 sm:p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#F4F4F5] text-[#09090B] flex items-center justify-center shrink-0">
                <Headphones className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-[#09090B]">Join as Listener</h2>
                <p className="text-xs text-[#52525B] mt-0.5">
                  Instant pairing · Millisecond acoustic trim
                </p>
              </div>
            </div>

            <p className="mt-5 text-sm text-[#52525B] leading-relaxed">
              Enter the 6-character session code shown on the Master device to receive live stereo
              audio directly over your local Wi-Fi. Fine-tune speaker delay in 1 ms steps or assign
              Left / Right stereo channels.
            </p>

            <form onSubmit={handleJoinSubmit} className="mt-6" noValidate>
              <label
                htmlFor="landing-session-code"
                className="block text-xs font-medium text-[#52525B] mb-2"
              >
                Session code
              </label>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  id="landing-session-code"
                  type="text"
                  inputMode="text"
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="K4M-8P2"
                  value={codeInput}
                  onChange={handleCodeChange}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'landing-code-error' : undefined}
                  className="flex-1 min-h-[48px] px-4 rounded-xl border border-[#D4D4D8] bg-[#FAFAFA] font-mono text-lg tracking-widest uppercase text-[#09090B] placeholder:text-[#A1A1AA] focus:outline-none focus:border-[#2563EB] focus:bg-white transition-colors"
                />
                <button
                  type="submit"
                  className="min-h-[48px] px-6 py-3 bg-[#09090B] hover:bg-[#27272A] text-white text-sm font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                >
                  Join Session
                </button>
              </div>
              {error && (
                <p
                  id="landing-code-error"
                  role="alert"
                  className="mt-2 text-xs font-medium text-[#DC2626]"
                >
                  {error}
                </p>
              )}
            </form>
          </div>

          <div className="mt-6 pt-5 border-t border-[#E5E7EB] flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#52525B]">
            <span>iOS Safari & Android Ready</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">-50 to +200 ms Trim</span>
            <span aria-hidden="true">·</span>
            <span>Stereo / L / R Routing</span>
          </div>
        </section>
      </div>

      {/* Crisp Technical Specification Strip */}
      <section
        aria-label="Core capabilities"
        className="mt-10 pt-8 border-t border-[#E5E7EB] grid grid-cols-1 md:grid-cols-3 gap-8"
      >
        <div>
          <h3 className="text-sm font-semibold text-[#09090B]">
            01. Direct Local Wi-Fi Transport
          </h3>
          <p className="mt-1.5 text-sm text-[#52525B] leading-relaxed">
            Pure LAN host-candidate WebRTC bypasses external relay servers when devices share the
            same router, with one-click Hybrid STUN switching whenever subnets differ.
          </p>
        </div>
        <div>
          <h3 className="text-sm font-semibold text-[#09090B]">
            02. Acoustic Millisecond Alignment
          </h3>
          <p className="mt-1.5 text-sm text-[#52525B] leading-relaxed">
            Every receiver runs a live Web Audio delay line anchored at a 50 ms neutral baseline so
            wired laptops, phone speakers, and Bluetooth speakers align without echo.
          </p>
        </div>
        <div>
          <h3 className="text-sm font-semibold text-[#09090B]">
            03. Seamless Source Switching
          </h3>
          <p className="mt-1.5 text-sm text-[#52525B] leading-relaxed">
            Swap between System/Tab capture, Line-In audio jack, local audio files, or the sync
            test tone on the Master bus without disconnecting any of your 16 listeners.
          </p>
        </div>
      </section>
    </main>
  );
};
