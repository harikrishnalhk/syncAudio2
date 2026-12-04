import { useState } from 'react';
import { HomeLanding } from './components/HomeLanding';
import { ListenerConsole } from './components/ListenerConsole';
import { MasterConsole } from './components/MasterConsole';
import { SyncGuideModal } from './components/SyncGuideModal';
import { TopBar, type AppView } from './components/TopBar';
import { isValidRoomCode, normalizeRoomCode } from './lib/audioSync';

function getInitialRouteState(): {
  view: AppView;
  joinCode: string;
  autoJoin: boolean;
} {
  if (typeof window === 'undefined') {
    return { view: 'home', joinCode: '', autoJoin: false };
  }
  const params = new URLSearchParams(window.location.search);
  const joinParam = normalizeRoomCode(params.get('join') ?? '');
  if (isValidRoomCode(joinParam)) {
    return { view: 'listener', joinCode: joinParam, autoJoin: true };
  }
  const autostart = params.get('autostart');
  if (autostart === '1' || autostart === 'master') {
    return { view: 'master', joinCode: '', autoJoin: false };
  }
  if (autostart === 'listener') {
    return { view: 'listener', joinCode: '', autoJoin: false };
  }
  return { view: 'home', joinCode: '', autoJoin: false };
}

export default function App() {
  const [initial] = useState(getInitialRouteState);
  const [view, setView] = useState<AppView>(initial.view);
  const [joinCode, setJoinCode] = useState(initial.joinCode);
  const [autoJoin, setAutoJoin] = useState(initial.autoJoin);
  const [inActiveSession, setInActiveSession] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  const handleNavigate = (next: AppView) => {
    if (next === view) return;
    setAutoJoin(false);
    setInActiveSession(false);
    setView(next);
  };

  const handleJoinFromLanding = (code: string) => {
    setJoinCode(code);
    setAutoJoin(true);
    setView('listener');
  };

  const handlePrimaryAction = () => {
    if (inActiveSession) {
      setInActiveSession(false);
      setAutoJoin(false);
      setView('home');
    } else {
      setView('master');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFA] text-[#09090B]">
      <TopBar
        view={view}
        onNavigate={handleNavigate}
        onOpenGuide={() => setGuideOpen(true)}
        onPrimaryAction={handlePrimaryAction}
        inActiveSession={inActiveSession}
      />

      <div className="flex-1">
        {view === 'home' && (
          <HomeLanding
            initialJoinCode={joinCode}
            onStartMaster={() => handleNavigate('master')}
            onJoinWithCode={handleJoinFromLanding}
          />
        )}

        {view === 'master' && (
          <MasterConsole onSessionStateChange={setInActiveSession} />
        )}

        {view === 'listener' && (
          <ListenerConsole
            key={autoJoin ? `auto-${joinCode}` : 'manual-listener'}
            initialCode={joinCode}
            autoJoin={autoJoin}
            onSessionStateChange={setInActiveSession}
          />
        )}
      </div>

      <footer className="border-t border-[#E5E7EB] py-5 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#71717A]">
          <span>SyncAudio · Local-network WebRTC multi-device audio synchronization</span>
          <span>Compatible with iOS Safari, Android Chrome, and Desktop browsers</span>
        </div>
      </footer>

      <SyncGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  );
}
