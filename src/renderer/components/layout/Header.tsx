import { useCampaignStore } from '@/state/campaignStore';

export function Header() {
  const activeCampaign = useCampaignStore((s) => s.activeCampaign);

  return (
    <header className="h-12 bg-surface border-b border-border flex items-center justify-between px-4">
      <h1 className="text-sm font-bold text-neon-cyan tracking-wider">
        DAEMON//MASTER
      </h1>
      {activeCampaign && (
        <span className="text-xs text-text-muted truncate max-w-xs">
          {activeCampaign.name}
        </span>
      )}
    </header>
  );
}
