import { useEffect } from 'react';
import { useAppStore } from '../state/appStore';

export function HomePage() {
  const { isConnected, checkHealth } = useAppStore();

  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  return (
    <div className="flex items-center justify-center h-full">
      <div className="text-center">
        <h1 className="text-4xl font-bold text-neon-cyan mb-4">
          DAEMON//MASTER
        </h1>
        <p className="text-text-muted mb-2">
          AI-Driven Game Master for Cyberpunk Red
        </p>
        <div className="flex items-center justify-center gap-2 mt-4">
          <div className={`w-2 h-2 rounded-full ${isConnected ? 'bg-neon-green' : 'bg-danger'}`} />
          <span className="text-sm text-text-muted">
            {isConnected ? 'Backend Connected' : 'Backend Disconnected'}
          </span>
        </div>
      </div>
    </div>
  );
}
