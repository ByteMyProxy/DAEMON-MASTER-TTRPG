import { useState } from 'react';
import { TrendingUp } from 'lucide-react';
import { CurrentSessionTab } from './CurrentSessionTab';
import { HistoryTab } from './HistoryTab';
import { ArcTab } from './ArcTab';
import { IpAwardPanel } from './IpAwardPanel';
import { useCampaignStore } from '@/state/campaignStore';

type Tab = 'session' | 'arc' | 'history';

const TAB_LABEL: Record<Tab, string> = {
  session: 'Session',
  arc:     'Arc',
  history: 'History',
};

export function PlayerIpWindow() {
  const [activeTab, setActiveTab] = useState<Tab>('session');
  const [awardOpen, setAwardOpen] = useState(false);
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id);

  return (
    <div className="flex flex-col h-full bg-surface text-text font-mono">
      {/* Tab strip + Award button */}
      <div className="flex items-center border-b border-white/10">
        {(['session', 'arc', 'history'] as Tab[]).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 text-xs uppercase tracking-wider font-mono transition-colors ${
              activeTab === tab
                ? 'border-b-2 border-neon-cyan text-neon-cyan'
                : 'text-text-muted hover:text-text'
            }`}
          >
            {TAB_LABEL[tab]}
          </button>
        ))}
        <div className="ml-auto pr-2">
          <button
            onClick={() => setAwardOpen(true)}
            className="flex items-center gap-1 px-2 py-1 text-xs font-mono text-neon-cyan border border-neon-cyan/30 rounded hover:bg-neon-cyan/10 transition-colors"
            title="Award Session IP"
          >
            <TrendingUp className="w-3.5 h-3.5" />
            Award IP
          </button>
        </div>
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-y-auto">
        {activeTab === 'session' && <CurrentSessionTab />}
        {activeTab === 'arc' && <ArcTab />}
        {activeTab === 'history' && <HistoryTab />}
      </div>

      <IpAwardPanel key={campaignId} isOpen={awardOpen} onClose={() => setAwardOpen(false)} />
    </div>
  );
}
