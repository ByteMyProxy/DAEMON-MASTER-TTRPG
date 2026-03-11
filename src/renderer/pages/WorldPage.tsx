import { useEffect } from 'react';
import { PlaceholderPage } from './PlaceholderPage';
import { useGMContextStore } from '@/state/gmContextStore';

interface WorldPageProps {
  npcName?: string;
}

export function WorldPage({ npcName }: WorldPageProps) {
  const { registerContext, unregisterContext } = useGMContextStore();

  useEffect(() => {
    if (npcName) {
      registerContext('world', { npcName });
    }
    return () => { unregisterContext('world'); };
  }, [npcName, registerContext, unregisterContext]);

  return <PlaceholderPage title="World Knowledge" issueNumber={25} />;
}
