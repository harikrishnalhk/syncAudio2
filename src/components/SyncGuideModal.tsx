import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface SyncGuideModalProps {
  open: boolean;
  onClose: () => void;
}

export const SyncGuideModal: React.FC<SyncGuideModalProps> = ({ open, onClose }) => {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#09090B]/35 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sync-guide-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-white border border-[#E5E7EB] rounded-2xl p-6 sm:p-8 max-h-[88vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4 pb-5 border-b border-[#E5E7EB]">
          <div>
            <h2
              id="sync-guide-title"
              className="text-xl font-bold tracking-tight text-[#09090B]"
            >
              Low-Latency Local Sync Guide
            </h2>
            <p className="text-sm text-[#52525B] mt-1">
              How to achieve sub-10 ms multi-device alignment on local Wi-Fi across iOS, Android, and laptops.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sync guide"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#52525B] hover:text-[#09090B] hover:bg-[#F4F4F5] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="divide-y divide-[#E5E7EB]">
          <section className="py-5">
            <h3 className="text-sm font-semibold text-[#09090B]">
              1. Local Wi-Fi P2P vs. Hybrid STUN
            </h3>
            <p className="text-sm text-[#52525B] mt-1.5 leading-relaxed">
              Connect all devices to the same 5 GHz Wi-Fi network and keep{' '}
              <strong className="font-medium text-[#09090B]">Local Wi-Fi P2P</strong> active.
              Audio travels directly between devices on your router with 10 ms Opus frames and zero
              external STUN hops. Switch to{' '}
              <strong className="font-medium text-[#09090B]">Hybrid STUN</strong> only if your Wi-Fi
              router enables AP client isolation or devices span different subnets.
            </p>
          </section>

          <section className="py-5">
            <h3 className="text-sm font-semibold text-[#09090B]">
              2. Acoustic Alignment with Sync Trim
            </h3>
            <p className="text-sm text-[#52525B] mt-1.5 leading-relaxed">
              Start the built-in <strong className="font-medium text-[#09090B]">Sync Test Tone</strong>{' '}
              on the Master device so every speaker clicks on the beat. On any Listener that sounds
              slightly ahead or behind, nudge{' '}
              <strong className="font-medium text-[#09090B]">Sync Trim (-50 ms to +200 ms)</strong>{' '}
              in 1 ms increments until the clicks fuse into a single crisp pulse. Bluetooth speakers
              typically need +100 ms to +150 ms on wired sibling devices, or pull Bluetooth negative.
            </p>
          </section>

          <section className="py-5">
            <h3 className="text-sm font-semibold text-[#09090B]">
              3. iOS Safari & Android Playback Tips
            </h3>
            <p className="text-sm text-[#52525B] mt-1.5 leading-relaxed">
              Mobile browsers require a direct tap before playing WebRTC audio. Tap{' '}
              <strong className="font-medium text-[#09090B]">Enable Audio</strong> once after
              joining, ensure your iPhone physical ring/silent switch is not muted if using external
              output, and turn on{' '}
              <strong className="font-medium text-[#09090B]">Keep Screen Awake</strong> so the device
              does not suspend background playback.
            </p>
          </section>

          <section className="pt-5">
            <h3 className="text-sm font-semibold text-[#09090B]">
              4. True Multi-Device Stereo Array
            </h3>
            <p className="text-sm text-[#52525B] mt-1.5 leading-relaxed">
              Place two phones or laptops on opposite sides of a room and set one to{' '}
              <strong className="font-medium text-[#09090B]">Left Only</strong> and the other to{' '}
              <strong className="font-medium text-[#09090B]">Right Only</strong> using the Channel
              Routing selector in the Listener Console.
            </p>
          </section>
        </div>

        <div className="mt-6 pt-4 border-t border-[#E5E7EB] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-5 py-2.5 text-sm font-medium bg-[#09090B] text-white rounded-lg hover:bg-[#27272A] transition-colors cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
