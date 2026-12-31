// #117: the character's Agent, their phone. Each tile says how one thing stands and opens the window that does the work.
// Names come from the model, the books and the player: React text only.
import { useDeferredValue, useEffect, useState } from 'react';
import {
  BookOpen, Contact, Database, Globe, HeartPulse, ListTree, Map as MapIcon, MapPin, ShoppingCart, Target, TrendingUp, type LucideIcon,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { agentTiles, searchAgent, type AgentFacts, type AgentTileId, type Known, type Opens } from '@/lib/agentTiles';
import { listIntel } from '@/lib/api';
import { useMarketDoor } from '@/lib/nightMarket';
import { useCampaignStore } from '@/state/campaignStore';
import { useIntelRevisionStore } from '@/state/intelRevisionStore';
import { useMissionStore } from '@/state/missionStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useNpcStore } from '@/state/npcStore';
import { usePlaceStore } from '@/state/placeStore';
import { useRestoreRevisionStore } from '@/state/restoreRevisionStore';
import { useSessionStore } from '@/state/sessionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useWorldStore } from '@/state/worldStore';

const ICONS: Record<AgentTileId, LucideIcon> = {
  contacts: Contact, intel: Database, objectives: Target, planner: ListTree, notes: BookOpen, places: MapPin,
  maps: MapIcon, world: Globe, goods: ShoppingCart, services: HeartPulse, reputation: TrendingUp,
};

/** Pieces of intel nobody has dealt with yet; a later read that fails keeps the last answer. */
function useOpenIntel(campaignId: string | null): Known<number> {
  const [found, setFound] = useState<{ campaignId: string; open: number | 'failed' } | null>(null);
  const changed = useIntelRevisionStore((s) => s.revision);
  const restored = useRestoreRevisionStore((s) => s.revision);
  const inRun = useNetrunningStore((s) => s.state?.active === true); // the loot of a run becomes intel when it ends
  useEffect(() => {
    if (campaignId === null) return undefined;
    let gone = false;
    listIntel(campaignId).then(
      (rows) => { if (!gone) setFound({ campaignId, open: rows.filter((r) => !r.resolved_at).length }); },
      () => { if (!gone) setFound((was) => (was?.campaignId === campaignId ? was : { campaignId, open: 'failed' })); },
    );
    return () => { gone = true; };
  }, [campaignId, changed, restored, inRun]);
  return found?.campaignId === campaignId ? found.open : null;
}

/** What the stores hold of the active campaign, and nothing of one that was left. */
function useAgentFacts(): AgentFacts {
  const campaignId = useCampaignStore((s) => s.activeCampaign?.id ?? null);
  const { npcs, isLoading, error } = useNpcStore();
  const missions = useMissionStore();
  const places = usePlaceStore();
  const worldNames = useWorldStore((s) => s.entities);
  const session = useSessionStore((s) => s.currentSession);
  const door = useMarketDoor(campaignId ?? undefined);
  const intel = useOpenIntel(campaignId);

  const mine = npcs.filter((n) => n.campaign_id === campaignId);
  const read = <T,>(held: string | null, value: T | null, unread: boolean): Known<T> => (held !== campaignId ? null : value ?? (unread ? 'failed' : null));
  return {
    campaignId,
    npcs: mine.length > 0 ? mine : isLoading ? null : error !== null ? 'failed' : mine,
    intel,
    board: read(missions.campaignId, missions.board, missions.unread),
    places: read(places.campaignId, places.view, places.unread),
    worldNames,
    door,
    session: session !== null && session.campaign_id === campaignId && !session.ended_at,
  };
}

export function AgentPage() {
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const facts = useAgentFacts();
  const [query, setQuery] = useState('');
  const asked = useDeferredValue(query).trim(); // the books can hold thousands of names
  const { tiles, hits, more } = asked === '' ? { tiles: agentTiles(facts), hits: [], more: 0 } : searchAgent(asked, facts);
  useEffect(() => { void useWorldStore.getState().load(); }, []); // without a campaign nobody else asks for them
  const open = ({ key, props }: Opens): void => openWindow(key, props);

  return (
    <div className="@container p-4 space-y-4 h-full overflow-y-auto">
      <h2 className="text-xl font-bold text-text">Agent</h2>
      <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search contacts, jobs, places and your books" aria-label="Search your Agent" maxLength={100} />

      {hits.length > 0 && (
        <ul aria-label="Found" className="border border-border divide-y divide-border">
          {hits.map((hit) => (
            <li key={hit.id}>
              <button type="button" onClick={() => open(hit.opens)} className="flex w-full items-baseline gap-3 px-3 py-2 text-left text-sm hover:bg-neon-cyan/5">
                <span className="min-w-0 truncate text-text">{hit.name}</span>
                <span className="ml-auto max-w-[50%] shrink-0 truncate text-xs text-text-muted">{hit.what}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <p className="text-xs text-text-muted">and {more} more</p>}
      {asked !== '' && hits.length === 0 && tiles.length === 0 && (
        <p role="status" className="text-sm text-text-muted">
          No matches.{' '}
          <button type="button" onClick={() => openWindow('world', { npcName: asked })} className="text-neon-cyan hover:underline">Look it up in World</button>
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 @lg:grid-cols-3 @3xl:grid-cols-4">
        {tiles.map((tile) => {
          const Icon = ICONS[tile.id];
          return (
            <button key={tile.id} type="button" onClick={() => open(tile.opens)} className="flex min-h-28 min-w-0 flex-col gap-1 border border-border bg-surface p-3 text-left transition-colors hover:border-neon-cyan/50 hover:bg-neon-cyan/5">
              <Icon aria-hidden className="h-5 w-5 text-neon-cyan" />
              <span className="font-medium text-text">{tile.label}</span>
              <span className="line-clamp-2 break-words text-xs text-text-muted">{tile.line}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
