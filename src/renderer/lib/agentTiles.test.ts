// #117: what the tiles of the Agent say and what its search finds. Invented [EXAMPLE] data only.
import { describe, expect, it } from 'vitest';
import type { MissionView } from '@shared/rules/missions';
import { agentTiles, searchAgent, type AgentFacts, type AgentTileId } from './agentTiles';

const npc = (id: string, name: string, more: object = {}) => ({ id, name, organization: null, position: null, role: null, ...more }) as never;
const job = (id: string, name: string, objectives: [string, string][], people: string[] = []) =>
  ({ id, name, objectives: objectives.map(([text, status], i) => ({ n: i + 1, text, status })), people: people.map((p) => ({ name: p })) }) as unknown as MissionView;
const FULL: AgentFacts = {
  campaignId: 'c1',
  npcs: [npc('n1', 'Ada', { organization: 'Dock Union', role: 'Fixer' }), npc('n2', 'Bo', { position: 'Fixer of radios' })],
  intel: 3,
  board: { open: [], under_way: [job('m2', 'Night Run', [['Find a way in', 'completed'], ['Copy the ledger', 'pending']], ['Cass']), job('m1', 'Crates', [['Burn them', 'pending']])] },
  places: { current: 'Dock Nine', places: [{ name: 'Dock Nine', threat_rating: 'Combat' }, { name: 'Tower' }] },
  worldNames: [{ id: 'w1', name: 'Adamant Works', type: 'corporation' }] as never,
  door: { market: null },
  session: true,
};
const tile = (id: AgentTileId, more: Partial<AgentFacts> = {}) => agentTiles({ ...FULL, ...more }).find((t) => t.id === id)!;
const line = (id: AgentTileId, more: Partial<AgentFacts> = {}) => tile(id, more).line;

describe('the tiles', () => {
  it('come in one order and open their windows', () => {
    const goods = { key: 'character', props: { defaultTab: 'market', campaignId: 'c1' } };
    expect(agentTiles(FULL).map((t) => [t.label, t.opens])).toEqual([
      ['Contacts', { key: 'npc', props: { defaultTab: 'Contacts' } }], ['Data Pool', { key: 'npc', props: { defaultTab: 'Intel' } }],
      ['Objectives', { key: 'missions', props: { missionId: 'm2' } }], ['Session Planner', { key: 'sessionPlanner' }], ['Notes', { key: 'journal' }],
      ['Places', { key: 'dashboard' }], ['Maps', { key: 'maps' }], ['World', { key: 'world' }],
      ['Goods', goods], ['Services', { key: 'character', props: { defaultTab: 'status', campaignId: 'c1' } }], ['Reputation', { key: 'reputation' }],
    ]);
  });

  it('say how things are', () => {
    expect([line('contacts'), line('intel'), line('objectives'), line('planner'), line('places'), line('goods')]).toEqual([
      '2 people you know', '3 pieces of intel to use', 'Night Run: Copy the ledger', 'The beats of this session', 'You are at Dock Nine (Combat)', '1 Fixer you know', // Bo only works as one
    ]);
    expect([line('contacts', { npcs: [npc('n', 'X')] }), line('intel', { intel: 1 })]).toEqual(['1 person you know', '1 piece of intel to use']);
    expect(line('places', { places: { current: null, places: [{ name: 'Tower' }] } })).toBe('1 place known');
    expect(line('goods', { door: { market: { place: 'Pier 4' } } })).toBe('Night Market: Pier 4');
  });

  it('say when there is nothing', () => {
    expect([line('contacts', { npcs: [] }), line('intel', { intel: 0 }), line('places', { places: { current: null, places: [] } }), line('goods', { npcs: [] }), line('planner', { session: false })])
      .toEqual(['Nobody yet', 'No intel to use', 'No place yet', 'The Street Market', 'Plan the beats of a session']);
    expect(line('objectives', { board: { open: [], under_way: [] } })).toBe('No job');
    expect(line('objectives', { board: { open: [job('g', 'G', [])], under_way: [] } })).toBe('1 gig on offer');
  });

  it('name only an objective that is still open', () => {
    const board = (...o: [string, string][]) => ({ board: { open: [], under_way: [job('m', 'Run', o)] } });
    expect(line('objectives', board(['a', 'failed'], ['b', 'completed'], ['c', 'pending']))).toBe('Run: c');
    expect(line('objectives', board(['a', 'failed'], ['b', 'completed']))).toBe('Run');
  });

  it('never give a wrong zero while something is not known', () => {
    for (const [id, key] of [['contacts', 'npcs'], ['intel', 'intel'], ['objectives', 'board'], ['places', 'places']] as const) {
      expect([line(id, { [key]: null }), line(id, { [key]: 'failed' })]).toEqual(['...', 'Could not be read']);
      expect(tile(id, { [key]: null }).opens.key).toBeTruthy();
    }
    expect([line('goods', { door: null }), line('goods', { npcs: null }), line('goods', { npcs: 'failed' })]).toEqual(['...', '...', 'The Street Market']);
  });

  it('without a campaign say so, whatever is still held, and open their windows without one', () => {
    const none = agentTiles({ ...FULL, campaignId: null });
    expect(none.filter((t) => t.line !== 'No active campaign').map((t) => t.label)).toEqual(['Maps', 'World']);
    expect(none.find((t) => t.id === 'goods')!.opens).toEqual({ key: 'character', props: { defaultTab: 'market' } });
    expect(none.find((t) => t.id === 'objectives')!.opens).toEqual({ key: 'missions' });
  });
});

describe('the search', () => {
  const names = (q: string, more: Partial<AgentFacts> = {}) => searchAgent(q, { ...FULL, ...more }).hits.map((h) => [h.name, h.what, h.opens]);

  it('finds contacts, jobs and their people, places and names of the books, each with its own link', () => {
    expect(names('union')).toEqual([['Ada', 'Dock Union', { key: 'npc', props: { npcId: 'n1' } }]]);
    expect(names('CASS ')).toEqual([['Cass', 'Night Run', { key: 'missions', props: { missionId: 'm2' } }]]);
    expect(names('crat')).toEqual([['Crates', 'Job', { key: 'missions', props: { missionId: 'm1' } }]]);
    expect(names('nine')).toEqual([['Dock Nine', 'Place (Combat)', { key: 'dashboard' }]]);
    expect(names('ada').map(([n, w]) => [n, w])).toEqual([['Ada', 'Dock Union'], ['Adamant Works', 'In your books']]);
  });

  it('finds a tile by its label or another word for it; an empty query gives all of them and no hits', () => {
    expect(searchAgent('quest', FULL).tiles.map((t) => t.id)).toEqual(['objectives']);
    expect(searchAgent('rating', FULL).tiles.map((t) => t.id)).toEqual(['places']);
    expect(searchAgent('  ', FULL)).toMatchObject({ hits: [], more: 0 });
    expect(searchAgent('  ', FULL).tiles).toHaveLength(11);
  });

  it('takes a query as plain text and cuts a long one', () => {
    expect(searchAgent('.*(', FULL)).toEqual({ tiles: [], hits: [], more: 0 });
    expect(searchAgent(`${'x'.repeat(100)}yyy`, { ...FULL, npcs: [npc('n', 'x'.repeat(100))] }).hits).toHaveLength(1);
  });

  it('puts names that begin with it first and stops at 30', () => {
    const many = Array.from({ length: 30 }, (_, i) => npc(`n${i}`, `The Dock ${i}`));
    const found = searchAgent('dock', { ...FULL, places: null, board: null, npcs: [...many, npc('first', 'Dock Hand')] });
    expect([found.hits.length, found.more, found.hits[0].name]).toEqual([30, 1, 'Dock Hand']);
  });

  it('without a campaign knows the books only', () => {
    expect(names('a', { campaignId: null }).map(([n]) => n)).toEqual(['Adamant Works']);
  });
});
