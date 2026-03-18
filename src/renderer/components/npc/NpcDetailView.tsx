import { useEffect, useState } from 'react';
import { useWindowContext } from '@/components/layout/WindowFrame';
import { useNpcStore } from '@/state/npcStore';
import { getNpc, updateNpc, deleteNpc } from '@/lib/api';
import { NpcDetailHeader } from './NpcDetailHeader';
import { OverviewTab } from './tabs/OverviewTab';
import { RelationsTab } from './tabs/RelationsTab';
import { InteractionsTab } from './tabs/InteractionsTab';
import { PlotHooksTab } from './tabs/PlotHooksTab';
import { StatsTab } from './tabs/StatsTab';
import { IntelTab } from './tabs/IntelTab';
import type { NpcRow, NpcCreatePayload } from '@shared/types/npc';

const TABS = ['Overview', 'Relations', 'Timeline', 'Plot Hooks', 'Stats', 'Intel'] as const;
type Tab = typeof TABS[number];

export function NpcDetailView({
  npcId,
  campaignId,
  defaultTab,
}: {
  npcId: string;
  campaignId: string;
  defaultTab?: string;
}) {
  const { navigateHistory } = useWindowContext();
  const [npc, setNpc] = useState<NpcRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>((defaultTab as Tab) ?? 'Overview');

  useEffect(() => {
    if (!campaignId || !npcId) return;
    setLoading(true);
    getNpc(campaignId, npcId)
      .then(setNpc)
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load NPC'))
      .finally(() => setLoading(false));
  }, [campaignId, npcId]);

  // B2: every mutation syncs both local state and the Zustand store
  const handleUpdate = async (updates: Partial<NpcCreatePayload>) => {
    if (!campaignId || !npcId) return;
    const updated = await updateNpc(campaignId, npcId, updates);
    setNpc(updated);
    useNpcStore.getState().updateNpc(updated.id, updated);
  };

  const handleDelete = async () => {
    if (!campaignId || !npcId) return;
    await deleteNpc(campaignId, npcId);
    useNpcStore.getState().removeNpc(npcId);
    navigateHistory(-1);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-text-muted text-sm">
        Loading...
      </div>
    );
  }

  if (error || !npc) {
    return (
      <div className="flex items-center justify-center h-full text-red-400 text-sm">
        {error ?? 'NPC not found'}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <NpcDetailHeader
        npc={npc}
        campaignId={campaignId}
        onUpdate={handleUpdate}
        onDelete={() => void handleDelete()}
      />

      {/* Tab strip */}
      <div className="flex border-b border-border overflow-x-auto flex-shrink-0 scrollbar-hide">
        {TABS.map((tab) => (
          <button
            key={tab}
            className={`px-3 py-2 text-xs font-mono whitespace-nowrap transition-colors flex-shrink-0 ${
              activeTab === tab
                ? 'text-neon-cyan border-b-2 border-neon-cyan'
                : 'text-text-muted hover:text-text border-b-2 border-transparent'
            }`}
            onClick={() => setActiveTab(tab)}
          >
            {tab.toUpperCase()}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-y-auto">
        {activeTab === 'Overview' && <OverviewTab npc={npc} campaignId={campaignId} onUpdate={handleUpdate} />}
        {activeTab === 'Relations' && <RelationsTab npc={npc} campaignId={campaignId} />}
        {activeTab === 'Timeline' && <InteractionsTab npc={npc} campaignId={campaignId} />}
        {activeTab === 'Plot Hooks' && <PlotHooksTab npc={npc} onUpdate={handleUpdate} />}
        {activeTab === 'Stats' && <StatsTab npc={npc} />}
        {activeTab === 'Intel' && <IntelTab npc={npc} campaignId={campaignId} />}
      </div>
    </div>
  );
}
