import { Database, ShieldAlert } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useDockStore } from '@/state/dockStore';
import { DATA_NOTICE, RTG_DISCLAIMER } from '@/lib/legalNotice';

export function SettingsPage() {
  const { openWindow } = useWindowManagerStore();
  const { showLabels, setShowLabels } = useDockStore();

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <h2 className="text-2xl font-bold text-text">Settings</h2>

      {/* Display Options */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-text-muted uppercase tracking-widest">Display Options</h3>
        <div className="rounded-lg border border-border bg-surface-raised p-4 space-y-4">
          <div>
            <p className="text-xs font-medium text-text-muted uppercase tracking-wide mb-3">Navigation</p>
            <label className="flex items-center justify-between gap-4 cursor-pointer group">
              <div>
                <p className="text-sm text-text group-hover:text-neon-cyan transition-colors">Dock labels</p>
                <p className="text-xs text-text-muted">Show icon labels in the left dock</p>
              </div>
              {/* Toggle switch */}
              <button
                role="switch"
                aria-checked={showLabels}
                onClick={() => setShowLabels(!showLabels)}
                className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan ${
                  showLabels
                    ? 'bg-neon-cyan/80 border-neon-cyan'
                    : 'bg-border border-border/60'
                }`}
              >
                <span
                  className={`pointer-events-none absolute top-0.5 h-4 w-4 rounded-full bg-void shadow transition-transform ${
                    showLabels ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </label>
          </div>
        </div>
      </section>

      {/* Data & Integrations */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-text-muted uppercase tracking-widest">Data &amp; Integrations</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <Card className="hover:border-neon-cyan/50 transition-colors cursor-pointer" onClick={() => openWindow('sourcebookCache')}>
            <CardContent className="flex items-center gap-3 p-4">
              <Database className="w-6 h-6 text-neon-cyan" />
              <div>
                <p className="font-medium text-text">Sourcebook Cache</p>
                <p className="text-xs text-text-muted">Manage Docling markdown cache</p>
              </div>
            </CardContent>
          </Card>
          <Card className="hover:border-neon-cyan/50 transition-colors cursor-pointer" onClick={() => openWindow('sourcebookAudit')}>
            <CardContent className="flex items-center gap-3 p-4">
              <ShieldAlert className="w-6 h-6 text-neon-cyan" />
              <div>
                <p className="font-medium text-text">Sourcebook Audit</p>
                <p className="text-xs text-text-muted">Review extraction flags &amp; drop log</p>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* About: R. Talsorian Games Homebrew Content Policy disclaimer (required wording, see NOTICE) */}
      <section className="space-y-3" aria-labelledby="settings-about">
        <h3 id="settings-about" className="text-sm font-semibold text-text-muted uppercase tracking-widest">About</h3>
        <Card>
          <CardContent className="space-y-2 p-4 text-sm text-text-muted">
            <p data-testid="rtg-disclaimer">{RTG_DISCLAIMER}</p>
            <p>{DATA_NOTICE}</p>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
