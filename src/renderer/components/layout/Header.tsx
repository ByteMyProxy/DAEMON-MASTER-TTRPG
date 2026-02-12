import { useSessionStore } from '@/state/sessionStore';

export function Header() {
  const currentSession = useSessionStore((s) => s.currentSession);

  return (
    <header className="h-12 bg-surface border-b border-border flex items-center justify-between px-4">
      <h1 className="text-sm font-bold text-neon-cyan tracking-wider">
        DAEMON//MASTER
      </h1>
      <div className="flex items-center gap-2">
        <div className={`w-2 h-2 rounded-full ${currentSession ? 'bg-neon-green' : 'bg-text-muted/50'}`} />
        <span className={`text-xs ${currentSession ? 'text-neon-green' : 'text-text-muted'}`}>
          {currentSession ? 'Session Active' : 'No active session'}
        </span>
      </div>
    </header>
  );
}
