// @vitest-environment jsdom
// #634: the two lists of stock opponents, in the NPC window and on the Combat Board. Invented data; network calls are stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, createNpc: vi.fn(), listNpcs: vi.fn(async () => []), apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient, createNpc } from '@/lib/api';
import { AddNpc } from '@/components/combat/board/AddNpc';
import { useCampaignStore } from '@/state/campaignStore';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { useNpcStore } from '@/state/npcStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_MEDICAL, SYN_STAT_BLOCKS, SYNTHETIC_CORE } from '@shared/data/__fixtures__/syntheticCatalog';
import { npcTemplates } from '@shared/combat/statBlocks';
import type { NpcRow } from '@shared/types/npc';
import { NpcCreateModal } from './NpcCreateModal';
import { StatsTab } from './tabs/StatsTab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const create = createNpc as unknown as ReturnType<typeof vi.fn>;
const CORE = { ...SYNTHETIC_CORE, 'medical-services': SYN_MEDICAL, 'npc-stat-blocks': SYN_STAT_BLOCKS };
const imported = (version: string, core: object = CORE) => { setCatalogSnapshot(core as never); useCatalogStore.setState({ snapshotVersion: version, status: 'ready' } as never); };
const keep = npcTemplates({ blocks: SYN_STAT_BLOCKS, medical: [], weapons: SYNTHETIC_CORE.weapons, armor: [], cyberware: [], skills: SYNTHETIC_CORE.skills } as never)[0].keep;
const BO = { id: 'n1', campaign_id: CAMPAIGN, name: 'Old Bo', relationship: 'hostile', role: null, stats: { REF: 5 }, skills: { Handgun: 4 }, stat_block: keep } as unknown as NpcRow;

let container: HTMLElement;
let root: Root;
const show = (el: ReactElement) => act(async () => { root.render(el); });
const by = (label: string) => document.querySelector<HTMLSelectElement & HTMLInputElement>(`[aria-label="${label}"]`)!;
const choices = () => [...by('Stat block').querySelectorAll('option')].map((o) => o.textContent!);
const set = (el: HTMLElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});
const press = (text: string) => act(async () => { [...document.querySelectorAll('button')].find((b) => b.textContent === text)!.click(); });

beforeEach(() => {
  vi.resetAllMocks();
  useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN, name: '[EXAMPLE]' } } as never);
  useCombatStore.setState({ encounter: { id: 'e', campaign_id: CAMPAIGN, combatants: [] } as never });
  useNpcStore.setState({ npcs: [], isLoading: false });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  setCatalogSnapshot({});
  useCatalogStore.setState({ snapshotVersion: null } as never);
  useCampaignStore.setState({ activeCampaign: null });
  useCombatStore.setState({ encounter: null });
  useNpcStore.setState({ npcs: [] });
});

describe('the NPC window', () => {
  it('sends the name of the block and none of its numbers', async () => {
    imported('a');
    create.mockResolvedValue(BO);
    await show(createElement(NpcCreateModal, { onClose: () => {} }));
    await set(by('Stat block'), 'Wire Ghost');
    expect(document.body.textContent).toContain(`${SYN_STAT_BLOCKS[2].hp} HP`);
    expect(document.body.textContent).toContain('Netrunner');
    await press('Create');
    const [campaign, body] = create.mock.calls[0] as [string, Record<string, unknown>];
    expect([campaign, body.from_block, body.name, body.relationship]).toEqual([CAMPAIGN, 'Wire Ghost', 'Wire Ghost', 'hostile']);
    for (const key of ['stats', 'skills', 'role', 'role_ability_rank']) expect(body).not.toHaveProperty(key);
  });

  it('follows an import without a reload, and says when there is nothing to choose from', async () => {
    imported('a', { ...CORE, 'npc-stat-blocks': [], 'medical-services': [] });
    await show(createElement(NpcCreateModal, { onClose: () => {} }));
    expect(by('Stat block')).toBeNull();
    expect(document.body.textContent).toContain('No stat blocks in the catalog yet');
    await act(async () => { imported('b'); });
    expect(choices()).toEqual(expect.arrayContaining(['Dock Rowdy', 'Tall Order']));
  });

  it('an archetype fills in the form', async () => {
    imported('a');
    create.mockResolvedValue(BO);
    await show(createElement(NpcCreateModal, { onClose: () => {} }));
    await set(document.querySelector<HTMLInputElement>('input[placeholder="Name *"]')!, 'Bo');
    await press('Fixer');
    await press('Create');
    expect(create.mock.calls[0][1]).toMatchObject({ name: 'Bo', position: expect.stringMatching(/fixer/i) as unknown });
  });

  it('shows what an NPC keeps of a block', async () => {
    await show(createElement(StatsTab, { npc: BO }));
    for (const text of ['26 HP', 'Padded Vest', 'Practice Baton', String(SYN_STAT_BLOCKS[0].gear)]) expect(container.textContent).toContain(text);
  });
});

describe('the Combat Board', () => {
  const open = async () => { await show(createElement(AddNpc, { campaignId: CAMPAIGN })); await press('+ Add NPC'); };
  const answer = (name: string) => { api.post.mockResolvedValue({ combatant: { id: 'c', name }, unread: [] }); api.get.mockResolvedValue({ encounter: useCombatStore.getState().encounter }); };

  it('adds a block by name, says who came in and stays open for the next one', async () => {
    imported('a');
    answer('Dock Rowdy 2');
    await open();
    await set(by('Stat block'), 'Dock Rowdy');
    await press('Add to the fight');
    expect(api.post).toHaveBeenLastCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/from-block`, { block: 'Dock Rowdy' });
    expect(document.body.textContent).toContain('Dock Rowdy 2 is in the fight');
    await set(by('Name in the fight'), 'Boss Bo');
    await press('Add to the fight');
    expect(api.post.mock.lastCall![1]).toEqual({ block: 'Dock Rowdy', name: 'Boss Bo' });
  });

  it('offers Trauma Team and the NPCs who have a block, but nobody twice', async () => {
    imported('a');
    answer('Old Bo');
    useNpcStore.setState({ npcs: [BO, { ...BO, id: 'n2', name: 'No Block', stat_block: null }] });
    await open();
    expect(choices()).toEqual(expect.arrayContaining(['Old Bo', 'Tall Order']));
    expect(choices()).not.toContain('No Block');
    expect(choices().length).toBe(1 + 1 + SYN_STAT_BLOCKS.length + SYN_MEDICAL.filter((r) => r.kind === 'team').length);
    await set(by('Stat block'), 'npc:n1');
    await press('Add to the fight');
    expect(api.post.mock.lastCall![1]).toEqual({ npc_id: 'n1' });
    await act(async () => { useCombatStore.setState({ encounter: { id: 'e', campaign_id: CAMPAIGN, combatants: [{ id: 'x', kind: 'npc', npc_id: 'n1', name: 'Old Bo', defeated: false }] } as never }); });
    expect(choices()).not.toContain('Old Bo');
  });

  it('says beforehand what of a block the board cannot hold', async () => {
    imported('a');
    await open();
    await set(by('Stat block'), 'Tall Order');
    expect(document.body.textContent).toContain('Not used by the app: EMP 0, Tide Tables 3, Claw Arm');
  });
});
