/**
 * #117: the tiles of the character's Agent (their phone) and its search. Pure: the page gathers the facts and draws.
 * Names come from the model, the books and the player: they are compared as plain text, never as a pattern or a key.
 */
import type { ComponentKey } from '@/components/layout/componentRegistry';
import { placeText } from '@/lib/gmPlace';
import type { MissionBoard } from '@shared/rules/missions';
import type { PlacesView } from '@shared/rules/places';
import type { NpcRow } from '@shared/types/npc';
import type { WorldName } from '@shared/world/entries';

/** Null: not read yet. `failed`: a read failed and there is nothing older to show. */
export type Known<T> = T | null | 'failed';
export interface AgentFacts {
  /** The active campaign. Without one nothing below but the books' names is used. */
  campaignId: string | null;
  /** Only what a contact's card shows: their notes and plot hooks are not for a search. */
  npcs: Known<readonly Pick<NpcRow, 'id' | 'name' | 'organization' | 'position' | 'role'>[]>;
  /** Pieces of intel nobody has dealt with yet. */
  intel: Known<number>;
  board: Known<Pick<MissionBoard, 'open' | 'under_way'>>;
  places: Known<PlacesView>;
  worldNames: readonly WorldName[];
  /** `market: null`: none is open. */
  door: Known<{ market: { place: string } | null }>;
  /** A session of this campaign is known to be going on. */
  session: boolean;
}

export type AgentTileId = 'contacts' | 'intel' | 'objectives' | 'planner' | 'notes' | 'places' | 'maps' | 'world' | 'goods' | 'services' | 'reputation';
export interface Opens { key: ComponentKey; props?: Record<string, string> }
export interface AgentTile { id: AgentTileId; label: string; line: string; /** More words the search finds it by. */ words: string; opens: Opens }
export interface AgentHit { id: string; name: string; what: string; opens: Opens }

/** Invented limits: characters of a query, and hits shown. */
const QUERY_MAX = 100;
const HITS_MAX = 30;

const said = <T>(known: Known<T>, say: (value: T) => string): string => (known === null ? '...' : known === 'failed' ? 'Could not be read' : say(known));
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const isKnown = <T>(known: Known<T>): known is T => known !== null && known !== 'failed';

function objectiveLine({ open, under_way: [job] }: Pick<MissionBoard, 'open' | 'under_way'>): string {
  if (!job) return open.length > 0 ? `${count(open.length, 'gig', 'gigs')} on offer` : 'No job';
  const next = job.objectives.find((o) => o.status === 'pending');
  return next ? `${job.name}: ${next.text}` : job.name;
}

function placeLine({ current, places }: PlacesView): string {
  const here = places.find((p) => p.name === current);
  if (here) return `You are at ${placeText(here)}`;
  return places.length > 0 ? `${count(places.length, 'place', 'places')} known` : 'No place yet';
}

function goodsLine({ door, npcs }: AgentFacts): string {
  if (isKnown(door) && door.market) return `Night Market: ${door.market.place}`;
  if (door === null || npcs === null) return '...';
  const fixers = isKnown(npcs) ? npcs.filter((n) => n.role === 'Fixer').length : 0;
  return fixers > 0 ? `${count(fixers, 'Fixer', 'Fixers')} you know` : 'The Street Market';
}

export function agentTiles(facts: AgentFacts): AgentTile[] {
  const { campaignId, npcs, intel, board, places, session } = facts;
  const job = campaignId !== null && isKnown(board) ? board.under_way[0] : undefined;
  const sheet = (defaultTab: string): Opens => ({ key: 'character', props: { defaultTab, ...(campaignId === null ? {} : { campaignId }) } });
  const own = (id: AgentTileId, label: string, words: string, opens: Opens, line: string): AgentTile => ({ id, label, words, opens, line: campaignId === null ? 'No active campaign' : line });
  return [
    own('contacts', 'Contacts', 'people npc friends', { key: 'npc', props: { defaultTab: 'Contacts' } }, said(npcs, (n) => (n.length > 0 ? `${count(n.length, 'person', 'people')} you know` : 'Nobody yet'))),
    own('intel', 'Data Pool', 'intel information loot files', { key: 'npc', props: { defaultTab: 'Intel' } }, said(intel, (n) => (n > 0 ? `${count(n, 'piece', 'pieces')} of intel to use` : 'No intel to use'))),
    own('objectives', 'Objectives', 'missions jobs gigs quests goals', { key: 'missions', ...(job ? { props: { missionId: job.id } } : {}) }, said(board, objectiveLine)),
    own('planner', 'Session Planner', 'beat chart story', { key: 'sessionPlanner' }, session ? 'The beats of this session' : 'Plan the beats of a session'),
    own('notes', 'Notes', 'journal diary log', { key: 'journal' }, 'Your journal'),
    own('places', 'Places', 'locations areas threat rating danger', { key: 'dashboard' }, said(places, placeLine)),
    { id: 'maps', label: 'Maps', words: 'locations buildings floor plans', opens: { key: 'maps' }, line: 'The maps of your books' },
    { id: 'world', label: 'World', words: 'lore corporations factions history', opens: { key: 'world' }, line: 'People, places and corporations of your books' },
    own('goods', 'Goods', 'shop buy night market street fixers gear', sheet('market'), goodsLine(facts)),
    own('services', 'Services', 'rent lifestyle hospital trauma team bills hustle', sheet('status'), 'Rent, doctors and other bills'),
    own('reputation', 'Reputation', 'street cred heat facedown', { key: 'reputation' }, 'What the street says about you'),
  ];
}

/** The tiles and entries a query finds; contacts first, the books' names last. `more`: hits left out. */
export function searchAgent(query: string, facts: AgentFacts): { tiles: AgentTile[]; hits: AgentHit[]; more: number } {
  const q = query.trim().slice(0, QUERY_MAX).trim().toLowerCase();
  const tiles = agentTiles(facts);
  if (q === '') return { tiles, hits: [], more: 0 };
  const has = (...texts: (string | null)[]): boolean => texts.some((t) => t !== null && t.toLowerCase().includes(q));
  const first = (kind: AgentHit[]): AgentHit[] => {
    const begins = (h: AgentHit) => h.name.toLowerCase().startsWith(q);
    return [...kind.filter(begins), ...kind.filter((h) => !begins(h))];
  };
  const { campaignId, npcs, board, places, worldNames } = facts;
  const mine = <T>(known: Known<T>, none: T): T => (campaignId !== null && isKnown(known) ? known : none);

  const found = [
    ...first(mine(npcs, []).filter((n) => has(n.name, n.organization, n.position)).map((n) => ({ id: `npc:${n.id}`, name: n.name, what: n.position || n.organization || 'Contact', opens: { key: 'npc', props: { npcId: n.id } } }))),
    ...first(mine(board, { open: [], under_way: [] }).under_way.flatMap((job) => [{ name: job.name, what: 'Job' }, ...job.people.map((p) => ({ name: p.name, what: job.name }))]
      .filter((h) => has(h.name)).map((h, i): AgentHit => ({ id: `job:${job.id}:${i}`, ...h, opens: { key: 'missions', props: { missionId: job.id } } })))),
    ...first(mine(places, { current: null, places: [] }).places.filter((p) => has(p.name)).map((p) => ({ id: `place:${p.name}`, name: p.name, what: p.threat_rating ? `Place (${p.threat_rating})` : 'Place', opens: { key: 'dashboard' } }))),
    ...first(worldNames.filter((w) => has(w.name)).map((w) => ({ id: `world:${w.id}`, name: w.name, what: 'In your books', opens: { key: 'world', props: { entityId: w.id } } }))),
  ];
  return { tiles: tiles.filter((t) => has(t.label, t.words)), hits: found.slice(0, HITS_MAX), more: Math.max(0, found.length - HITS_MAX) };
}
