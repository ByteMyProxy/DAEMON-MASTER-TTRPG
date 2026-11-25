import { useEffect } from 'react';
import { Map as MapIcon } from 'lucide-react';
import { PlaceholderPage } from './PlaceholderPage';
import { Button } from '@/components/ui/button';
import { useGMContextStore } from '@/state/gmContextStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';

interface WorldPageProps {
  npcName?: string;
}

export function WorldPage({ npcName }: WorldPageProps) {
  const { registerContext, unregisterContext } = useGMContextStore();
  const openWindow = useWindowManagerStore((s) => s.openWindow);

  useEffect(() => {
    if (npcName) {
      registerContext('world', { npcName });
    }
    return () => { unregisterContext('world'); };
  }, [npcName, registerContext, unregisterContext]);

  return (
    <div className="h-full flex flex-col">
      <div className="flex justify-end p-3 border-b border-border">
        <Button variant="outline" size="sm" onClick={() => openWindow('maps')}>
          <MapIcon />
          Location Maps
        </Button>
      </div>
      <div className="flex-1 min-h-0">
        <PlaceholderPage title="World Knowledge" issueNumber={25} />
      </div>
    </div>
  );
}
