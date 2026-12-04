import React from 'react';

export type AppView = 'home' | 'master' | 'listener';

interface TopBarProps {
  view: AppView;
  onNavigate: (next: AppView) => void;
  onOpenGuide: () => void;
  onPrimaryAction: () => void;
  inActiveSession: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  view,
  onNavigate,
  onOpenGuide,
  onPrimaryAction,
  inActiveSession,
}) => {
  return (
    <header className="sticky top-0 z-30 h-14 bg-[#FAFAFA]/95 backdrop-blur-sm border-b border-[#E5E7EB]">
      <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-8">
        {/* Zone 1: Single-line wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="font-display text-lg font-bold tracking-tight text-[#09090B] hover:text-[#2563EB] transition-colors whitespace-nowrap shrink-0 min-h-[44px] flex items-center cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] rounded-md"
        >
          SyncAudio
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav
          aria-label="Primary navigation"
          className="hidden sm:flex items-center gap-6 text-sm font-medium text-[#52525B]"
        >
          <button
            type="button"
            onClick={() => onNavigate('master')}
            className={`min-h-[44px] px-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#2563EB] ${
              view === 'master'
                ? 'border-[#2563EB] text-[#09090B]'
                : 'border-transparent hover:text-[#09090B]'
            }`}
          >
            Broadcast
          </button>
          <button
            type="button"
            onClick={() => onNavigate('listener')}
            className={`min-h-[44px] px-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#2563EB] ${
              view === 'listener'
                ? 'border-[#2563EB] text-[#09090B]'
                : 'border-transparent hover:text-[#09090B]'
            }`}
          >
            Join Session
          </button>
          <button
            type="button"
            onClick={onOpenGuide}
            className="min-h-[44px] px-1 border-b-2 border-transparent hover:text-[#09090B] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[#2563EB]"
          >
            Sync Guide
          </button>
        </nav>

        {/* Zone 3: Single primary contextual CTA */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenGuide}
            className="sm:hidden min-h-[44px] px-2 text-sm font-medium text-[#52525B] hover:text-[#09090B] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Guide
          </button>
          <button
            type="button"
            onClick={onPrimaryAction}
            className={`min-h-[40px] sm:min-h-[38px] px-4 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] ${
              inActiveSession
                ? 'bg-white text-[#09090B] border border-[#D4D4D8] hover:bg-[#F4F4F5]'
                : 'bg-[#2563EB] text-white hover:bg-[#1D4ED8]'
            }`}
          >
            {inActiveSession ? 'Leave Session' : 'Host Audio'}
          </button>
        </div>
      </div>
    </header>
  );
};
