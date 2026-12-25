import { usePlayerIpStore, type IpHistoryEntry } from '@/state/playerIpStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useCampaignCharacter } from '@/lib/campaignCharacter';

function EarnRow({ entry }: { entry: IpHistoryEntry }) {
  const parts: string[] = [];
  if (entry.warrior_ip)    parts.push(`W:${entry.warrior_ip}`);
  if (entry.socializer_ip) parts.push(`S:${entry.socializer_ip}`);
  if (entry.explorer_ip)   parts.push(`E:${entry.explorer_ip}`);
  if (entry.roleplayer_ip) parts.push(`R:${entry.roleplayer_ip}`);
  if (entry.group_ip)      parts.push(`G:${entry.group_ip}`);

  return (
    <div className="flex items-start justify-between gap-2 py-1.5 border-b border-white/5 text-xs">
      <div className="flex flex-col gap-0.5">
        <span className="text-neon-green font-mono font-bold">+{entry.total_ip} IP earned</span>
        {parts.length > 0 && (
          <span className="text-text-muted font-mono">{parts.join(' · ')}</span>
        )}
        {entry.notes && <span className="text-text-muted italic">{entry.notes}</span>}
      </div>
      <span className="text-text-muted shrink-0">
        {new Date(entry.created_at).toLocaleDateString()}
      </span>
    </div>
  );
}

function SpendRow({ entry }: { entry: IpHistoryEntry }) {
  const label = entry.skill_name
    ? `${entry.skill_name} ${entry.skill_level_from}→${entry.skill_level_to}`
    : entry.notes ?? 'IP spent';

  return (
    <div className="flex items-start justify-between gap-2 py-1.5 border-b border-white/5 text-xs">
      <div className="flex flex-col gap-0.5">
        <span className="text-red-400 font-mono font-bold">{entry.total_ip} IP spent</span>
        <span className="text-text-muted">{label}</span>
      </div>
      <span className="text-text-muted shrink-0">
        {new Date(entry.created_at).toLocaleDateString()}
      </span>
    </div>
  );
}

export function HistoryTab() {
  const history = usePlayerIpStore((s) => s.history);
  const lifetimeEarned = usePlayerIpStore((s) => s.lifetimeEarned);
  const balance = useCampaignCharacter(useCampaignStore((s) => s.activeCampaign?.id))?.character?.ip ?? 0;

  return (
    <div className="flex flex-col gap-3 p-4">
      {/* Balance header */}
      <div className="flex justify-between items-baseline border-b border-white/10 pb-2">
        <div className="text-xs text-text-muted">Current IP</div>
        <div className="text-xl font-bold font-mono text-neon-green">{balance}</div>
        <div className="text-xs text-text-muted">Lifetime: {lifetimeEarned}</div>
      </div>

      {/* History entries */}
      <div className="flex flex-col overflow-y-auto max-h-[400px]">
        {history.length === 0 ? (
          <p className="text-xs text-text-muted text-center py-4">No IP history yet.</p>
        ) : (
          history.map((entry) =>
            entry.type === 'earn'
              ? <EarnRow key={entry.id} entry={entry} />
              : <SpendRow key={entry.id} entry={entry} />
          )
        )}
      </div>
    </div>
  );
}
