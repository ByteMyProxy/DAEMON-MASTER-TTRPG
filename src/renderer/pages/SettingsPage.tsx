import { Database } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { useWindowManagerStore } from '@/state/windowManagerStore';

export function SettingsPage() {
  const { openWindow } = useWindowManagerStore();

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <h2 className="text-2xl font-bold text-text">Settings</h2>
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
      </div>
    </div>
  );
}
