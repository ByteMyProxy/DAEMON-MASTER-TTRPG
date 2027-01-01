// @vitest-environment jsdom
// #658: the jack-in deck is one the character owns now, not the one bought at creation. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { BLACK_ICE_DATA_MISSING_ERROR, NET_TABLES_MISSING_ERROR } from '@shared/data/iceStats';
import { ArchitectureGeneratorWindow } from './ArchitectureGeneratorWindow';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_HARDWARE, SYN_NET_ARCHITECTURE, SYN_PROGRAM_CYBERDECK } from '@shared/data/__fixtures__/syntheticCatalog';
import { DECK_ERRORS } from '@shared/netrunning/deck';
import { BLIND_IN_MEATSPACE, NETRUN_ERRORS } from '@shared/netrunning/rules';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useNetrunningStore } from '@/state/netrunningStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMP = '11111111-1111-4111-8111-111111111111';
const CHAR = '22222222-2222-4222-8222-222222222222';
const OLD = '[EXAMPLE] Old Deck';
const NEW = '[EXAMPLE] New Deck';
const get = apiClient.get as unknown as ReturnType<typeof vi.fn>;
const jackIn = vi.fn(async () => undefined);
const kitRow = (item_category: string, item_name: string, data = {}) =>
  ({ id: item_name, item_key: `${item_category}:${item_name}`, item_name, item_category, item_data: JSON.stringify({ name: item_name, ...data }), equipped: item_category === 'cyberware' ? 1 : 0, slot: null });
const LINK = kitRow('cyberware', 'Neural Link', { foundational: true, slots_provided: 5 });
const PLUGS = kitRow('cyberware', 'Interface Plugs', { requires: 'Neural Link', slot_cost: 1 });
const GOGGLES = kitRow('gear', 'Virtuality Goggles');
const KIT = [LINK, PLUGS, GOGGLES];
const deckRow = (name: string, equipped = 0) =>
  ({ id: `row ${name}`, item_key: `programs:${name}`, item_name: name, item_category: 'programs', item_data: JSON.stringify({ name, type: 'cyberdeck' }), equipped });

describe('jack-in window deck (#658)', () => {
  let container: HTMLElement;
  let root: Root;
  let inventory: () => Promise<unknown>;
  let sheet: object;

  const mount = async () => { await act(async () => { root.render(createElement(ArchitectureGeneratorWindow)); }); };
  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.trim().endsWith(text)) as HTMLButtonElement;
  const pickArchitecture = async () => { await act(async () => { container.querySelector<HTMLButtonElement>('[title^="Select net-1"]')!.click(); }); };
  const dive = async () => { await act(async () => { button('Start Dive').click(); }); };

  it('#573: the rating shows the rank the imported table suggests, and nothing without that table', async () => {
    await mount();
    expect(container.querySelector('[data-testid="rating-advice"]')).toBeNull();
    act(() => { root.unmount(); });
    root = createRoot(container);
    setCatalogSnapshot({ 'net-architecture': SYN_NET_ARCHITECTURE } as never);
    await mount();
    await act(async () => { button('advanced').click(); });
    const row = SYN_NET_ARCHITECTURE.find((r) => r.kind === 'difficulty' && r.rating === 'advanced') as { rank: number; risky_rank: number };
    const advice = container.querySelector('[data-testid="rating-advice"]')!.textContent;
    expect(advice).toContain(`rank ${row.rank}`);
    expect(advice).toContain(`rank ${row.risky_rank}`);
  });

  it('another campaign starts without the picked Architecture and without a delete waiting for its second click', async () => {
    useNetrunningStore.setState((s) => ({ architectureList: s.architectureList.map((a) => ({ ...a, owned: true })) }));
    await mount();
    await pickArchitecture();
    await act(async () => { container.querySelector<HTMLButtonElement>('[title^="Delete architecture"]')!.click(); });
    expect(button('Delete yours?')).toBeTruthy();
    const list = useNetrunningStore.getState().architectureList;
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: '33333333-3333-4333-8333-333333333333' } as never }); });
    await act(async () => { useNetrunningStore.setState({ architectureList: list }); });
    expect(button('Delete yours?')).toBeUndefined();
    expect(button('Start Dive')).toHaveProperty('disabled', true);
  });

  it('#575: says that the tables are missing, also when one row of the chosen rating is', async () => {
    const notice = () => container.textContent!.includes('No NET Architecture tables in the catalog yet');
    const show = async (rows: readonly unknown[]) => {
      act(() => { root.unmount(); });
      root = createRoot(container);
      setCatalogSnapshot({ 'net-architecture': rows } as never);
      useCatalogStore.setState((c) => ({ status: 'ready', snapshotVersion: `${c.snapshotVersion}+` }));
      await mount();
    };
    await show([]);
    expect(notice()).toBe(true);
    await show(SYN_NET_ARCHITECTURE);
    expect(notice()).toBe(false);
    await show(SYN_NET_ARCHITECTURE.filter((r) => r.name !== 'advanced floor, roll 8'));
    expect(notice()).toBe(false);
    await act(async () => { button('advanced').click(); });
    expect(notice()).toBe(true);
  });

  it.each([NET_TABLES_MISSING_ERROR, BLACK_ICE_DATA_MISSING_ERROR])('#575: a refusal for missing data shows its fixed text: %.30s', async (text) => {
    (apiClient.post as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new ApiError(409, text));
    await mount();
    await act(async () => { expect(await useNetrunningStore.getState().generateArchitecture(CAMP, 'x', 'basic')).toEqual({ ok: false, dataMissing: true }); });
    expect([...container.querySelectorAll('[role="status"]')].map((e) => e.textContent)).toContain(text);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    inventory = async () => ({ items: [] });
    get.mockImplementation((url: string) => (url.startsWith('/api/inventory/') ? inventory()
      : url === `/api/game/character/${CAMP}` ? Promise.resolve({ character: sheet, campaign_character_id: CHAR }) : Promise.resolve({ architectures: [] })));
    const deck = (name: string) => ({ ...SYN_PROGRAM_CYBERDECK, name });
    setCatalogSnapshot({ programs: [deck(OLD), deck(NEW), SYN_HARDWARE.range, SYN_HARDWARE.lock] } as never);
    useCampaignStore.setState({ activeCampaign: { id: CAMP } } as never);
    sheet = { name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4, gear: [{ name: OLD, cost: 0, category: 'Program' }] };
    // #742: the open sheet is another campaign's, and never counts here
    useCharacterStore.setState({ activeCharacter: { name: '[EXAMPLE] Other', role: 'Solo' }, campaignCharacterId: 'other', sourceCharacterId: null } as never);
    useNetrunningStore.setState({
      architectureList: [{ name: 'net-1', dive_count: 0 }], fetchArchitectures: vi.fn(async () => undefined), jackIn,
      loading: false, error: null, state: null,
    } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    vi.restoreAllMocks();
    setCatalogSnapshot({});
  });

  it('creation deck sold, another bought: the dive uses the new deck', async () => {
    inventory = async () => ({ items: [...KIT, deckRow(NEW)] });
    await mount();
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR}/items`);
    await pickArchitecture();
    await dive();
    expect(jackIn.mock.calls).toEqual([[CAMP, 'net-1', `row ${NEW}`]]);
  });

  it('two decks: the equipped one is preselected and the other can be picked', async () => {
    inventory = async () => ({ items: [...KIT, deckRow(OLD), deckRow(NEW, 1)] });
    await mount();
    await pickArchitecture();
    await dive();
    await act(async () => { button(OLD).click(); });
    await dive();
    expect(jackIn.mock.calls.map((c) => (c as unknown[])[2])).toEqual([`row ${NEW}`, `row ${OLD}`]);
  });

  it('a deck bought while the window is open can be used at once (#586)', async () => {
    inventory = async () => ({ items: KIT });
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(true);
    inventory = async () => ({ items: [...KIT, deckRow(NEW)] });
    await act(async () => { useInventoryStore.setState({ items: [] }); });
    expect(button('Start Dive').disabled).toBe(false);
  });

  it.each([
    ['no deck', KIT, NETRUN_ERRORS.NO_DECK],
    ['no Neural Link', [PLUGS, GOGGLES, deckRow(NEW)], NETRUN_ERRORS.NO_NEURAL_LINK],
    ['no Interface Plugs', [LINK, GOGGLES, deckRow(NEW)], NETRUN_ERRORS.NO_PLUGS],
  ])('%s: Start Dive is disabled with the reason (#561)', async (_name, items, text) => {
    inventory = async () => ({ items });
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(true);
    expect(container.querySelector('[role=note]')?.textContent).toBe(text);
  });

  it('the vehicle the character drives has the only Interface Plugs (#589)', async () => {
    inventory = async () => ({ items: [...KIT, deckRow(NEW)] });
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(false);
    await act(async () => { useCombatStore.setState({ encounter: { combatants: [{ kind: 'player', driving: { item: 'i', name: 'Cart', move: 9, plugs: true } }] } as never }); });
    expect(button('Start Dive').disabled).toBe(true);
    expect(container.querySelector('[role=note]')?.textContent).toBe(NETRUN_ERRORS.PLUGS_IN_USE);
    await act(async () => { useCombatStore.setState({ encounter: null }); });
  });

  it('a worn Linear Frame has the only Interface Plugs (#610)', async () => {
    const before = useCatalogStore.getState();
    setCatalogSnapshot({ programs: [SYN_PROGRAM_CYBERDECK], gear: [{ name: 'Tin Suit', category: 'Tools', cost: 50, availability: 'premium', description: "[EXAMPLE] User increases their BODY to 11 while plugged into the frame. This increase in BODY does not increase the user's HP or change their Death Save. Requires 1 installation of Interface Plugs to operate." }] } as never);
    useCatalogStore.setState({ snapshotVersion: 'frame' });
    inventory = async () => ({ items: [...KIT, deckRow(NEW), { ...kitRow('gear', 'Tin Suit'), equipped: 1 }] });
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(true);
    expect(container.querySelector('[role=note]')?.textContent).toBe(NETRUN_ERRORS.PLUGS_IN_USE);
    useCatalogStore.setState({ snapshotVersion: before.snapshotVersion });
  });

  it('no goggles: the dive is allowed with a warning', async () => {
    inventory = async () => ({ items: [LINK, PLUGS, deckRow(NEW)] });
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(false);
    expect(container.querySelector('[role=note]')?.textContent).toBe(BLIND_IN_MEATSPACE);
  });

  it.each([
    ['another Role', { role: 'Solo', role_ability_rank: 4 }, NETRUN_ERRORS.NOT_NETRUNNER, '—'],
    ['no rank', { role: 'Netrunner' }, NETRUN_ERRORS.RANK_MISSING, '—'],
    ['rank 3', { role: 'Netrunner', role_ability_rank: 3 }, undefined, '3 (2 NET Actions)'],
  ])('the Interface rank is read from the sheet: %s', async (_name, own, text, rank) => {
    sheet = { name: '[EXAMPLE] V', gear: [], ...own };
    inventory = async () => ({ items: [...KIT, deckRow(NEW)] });
    await mount();
    expect(container.querySelector('[data-testid=interface-rank]')?.textContent).toBe(rank);
    expect(container.querySelector('input[type=number]')).toBeNull();
    expect(container.querySelector('[role=note]')?.textContent).toBe(text);
  });

  it('shows how far the access point can be, and refuses a deck locked to somebody else (#571)', async () => {
    const on = (name: string, data = {}) => ({ ...deckRow(name, 1), item_data: JSON.stringify({ installed_on: `row ${NEW}`, ...data }) });
    inventory = async () => ({ items: [...KIT, deckRow(NEW), deckRow(OLD), on(SYN_HARDWARE.range.name), on(SYN_HARDWARE.lock.name, { locked_to: 'other' })] });
    await mount();
    await pickArchitecture();
    const range = () => container.querySelector('[data-testid=access-range]')?.textContent;
    await act(async () => { button(NEW).click(); });
    expect(range()).toBe('11 m');
    expect(button('Start Dive').disabled).toBe(true);
    expect(container.querySelector('[role=note]')?.textContent).toBe(DECK_ERRORS.DECK_LOCKED);
    await act(async () => { button(OLD).click(); });
    expect(range()).toBe('6 m');
    expect(button('Start Dive').disabled).toBe(false);
  });

  it('Start Dive waits for the rows', async () => {
    let answer!: (v: unknown) => void;
    inventory = () => new Promise((r) => { answer = r; });
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(true);
    await act(async () => { answer({ items: [...KIT, deckRow(NEW)] }); });
    expect(button('Start Dive').disabled).toBe(false);
  });

  it('after a failed request the dive is allowed without a deck', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    inventory = async () => { throw new Error('boom [EXAMPLE] detail'); };
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(false);
    await dive();
    expect(jackIn.mock.calls).toEqual([[CAMP, 'net-1', undefined]]);
    expect(log.mock.calls).toEqual([['[inventory] rows request failed']]);
  });
});
