// @vitest-environment jsdom
// #567: the tab installs one owned copy on the chosen deck, shows the hours left and lets an hour pass.
// Invented [EXAMPLE] data; network calls are stubs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { CyberDeckTab } from './CyberDeckTab';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useStreetEncounterChanges } from '@/lib/streetEncounterChanges';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { DECK_ERRORS } from '@shared/netrunning/deck';
import { SYN_HARDWARE, SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER, SYN_PROGRAM_HARDWARE } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DECK = { ...SYN_PROGRAM_CYBERDECK, slots: 3 };
const WALL = SYN_PROGRAM_DEFENDER.name;
const BOX = SYN_PROGRAM_HARDWARE.name; // 2 slots
const row = (id: string, item_name: string, data: object = {}, over: object = {}) => ({
  id, character_id: 'x', item_key: `programs:${item_name}`, item_name, item_category: 'programs', item_data: JSON.stringify(data), quantity: 1,
  purchase_price: 1, acquired_at: id, equipped: 'installed_on' in data ? 1 : 0, slot: null, ...over,
});
let items: ReturnType<typeof row>[];
let root: Root;
let host: HTMLElement;
const post = vi.mocked(apiClient.post);
const text = () => host.textContent ?? '';
const button = (name: string, nth = 0) => [...host.querySelectorAll('button')].filter((b) => b.textContent?.trim() === name)[nth] as HTMLButtonElement;
const click = (name: string, nth = 0) => act(async () => { button(name, nth).click(); });
const render = (props: { campaignId?: string; characterId?: string } = { campaignId: 'c', characterId: 'x' }, gear: unknown[] = []) => act(async () => {
  root.render(createElement(TooltipProvider, null, createElement(CyberDeckTab, { character: { gear } as unknown as CyberpunkCharacter, ...props })));
});

beforeEach(() => {
  vi.clearAllMocks();
  setCatalogSnapshot({ programs: [DECK, SYN_PROGRAM_DEFENDER, SYN_PROGRAM_HARDWARE, SYN_HARDWARE.drive, SYN_HARDWARE.lock] } as never);
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => (url.endsWith('/items') ? { items } : { balance: 0 }));
  useInventoryStore.setState({ items: [] } as never);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setCatalogSnapshot({});
});

describe('CyberDeck tab', () => {
  it('Install posts the copy and the deck and shows the server\'s inventory', async () => {
    items = [row('d', DECK.name), row('w', WALL)];
    post.mockResolvedValue({ items: [items[0], row('w', WALL, { installed_on: 'd', deck_job: { kind: 'install', order: 1 } })] });
    await render();
    expect(text()).toContain('0 / 3');
    await click('Install');
    expect(post.mock.calls).toEqual([['/api/inventory/x/programs/w/install', { deckId: 'd' }]]);
    expect(text()).toContain('1 / 3');
    expect(text()).toContain('Installing: 1 hour left');
    expect(button('Cancel install')).toBeDefined();
  });

  it('counts the hours in order and lets one pass', async () => {
    items = [row('d', DECK.name), row('a', WALL, { installed_on: 'd', deck_job: { kind: 'uninstall', order: 2 } }), row('b', WALL, { installed_on: 'd', deck_job: { kind: 'install', order: 1 } })];
    post.mockResolvedValue({ hours: 1, deck_jobs: [] });
    await render();
    expect(text()).toContain('Removing: 2 hours left');
    expect(text()).toContain('Installing: 1 hour left');
    items = [items[0], items[1], row('b', WALL, { installed_on: 'd' })];
    const changes = useStreetEncounterChanges.getState().n;
    await click('1 hour passes');
    expect(post.mock.calls).toEqual([['/api/game/pass-time', { campaign_id: 'c', hours: 1 }]]);
    expect(vi.mocked(apiClient.get).mock.calls.map(([u]) => u)).toContain('/api/game/combat-status/c'); // an hour also ends a lowered STAT (#570)
    expect(useStreetEncounterChanges.getState()).toMatchObject({ campaignId: 'c', n: changes + 1 }); // and a street encounter (#638)
    expect(text()).toContain('Removing: 1 hour left');
    expect(button('Uninstall')).toBeDefined();
  });

  it('a rest taken elsewhere shows at once', async () => {
    items = [row('d', DECK.name), row('b', WALL, { installed_on: 'd', deck_job: { kind: 'install', order: 1 } })];
    await render();
    items = [items[0], row('b', WALL, { installed_on: 'd' })];
    await act(async () => { useCombatStore.setState({ status: {} } as never); });
    expect(text()).not.toContain('left');
    expect(button('Uninstall')).toBeDefined();
  });

  it('says why something does not fit, and shows a refusal of the server', async () => {
    items = [row('d', DECK.name), row('w', WALL, { installed_on: 'd' }), row('b1', BOX, { installed_on: 'd' }), row('b2', BOX)];
    await render();
    expect(text()).toContain(DECK_ERRORS.NO_ROOM);
    expect(button('Install').disabled).toBe(true);
    post.mockRejectedValue(new Error('Refused by [EXAMPLE]'));
    await click('Uninstall');
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Refused by [EXAMPLE]');
  });

  it('two decks: the other one\'s programs name it, and it can be picked', async () => {
    items = [row('d1', DECK.name), row('d2', DECK.name, {}, { equipped: 1 }), row('w', WALL, { installed_on: 'd1' })];
    await render();
    expect(text()).toContain(`On ${DECK.name} #1`);
    expect(text()).toContain('0 / 3');
    await click(`${DECK.name} #1`);
    expect(text()).toContain('1 / 3');
    expect(button('Uninstall')).toBeDefined();
  });

  it('a library character has no hour button, a campaign without an inventory no buttons at all', async () => {
    items = [row('d', DECK.name), row('w', WALL, { installed_on: 'd', deck_job: { kind: 'install', order: 1 } })];
    await render({ characterId: 'x' });
    expect(button('1 hour passes')).toBeUndefined();
    await render({ campaignId: 'c' }, [{ name: DECK.name }, { name: WALL }, { name: 'Rope' }]);
    expect(text()).toContain(WALL);
    expect(text()).not.toContain('Rope');
    expect(host.querySelectorAll('button')).toHaveLength(0);
  });

  it('a Backup Drive: what it holds, putting it back, and what uninstalling costs (#571)', async () => {
    items = [row('d', DECK.name), row('b', SYN_HARDWARE.drive.name, { installed_on: 'd' }), row('w', WALL, { saved_on: 'b' })];
    post.mockResolvedValue({});
    await render();
    expect(text()).toContain(`The Backup Drive saved: ${WALL}`);
    expect(text()).toContain('Uninstalling it erases 1 saved program');
    expect(button('Install')).toBeUndefined();
    items = [items[0], items[1], row('w', WALL, { installed_on: 'd' })];
    await click('Put back (Meat Action)');
    expect(post.mock.calls).toEqual([['/api/netrunning/restore-programs/c', {}]]);
    expect(text()).not.toContain('The Backup Drive saved');
  });

  it('a lock that answers to somebody else: nothing can be changed, only picked (#571)', async () => {
    items = [row('d', DECK.name), row('l', SYN_HARDWARE.lock.name, { installed_on: 'd', locked_to: 'other' }), row('w', WALL)];
    await render();
    expect(text()).toContain(DECK_ERRORS.DECK_LOCKED);
    expect(button('Install') ?? button('Uninstall')).toBeUndefined();
    post.mockResolvedValueOnce({ unlocked: false, dv: 14, roll: { total: 9 } });
    await click('Pick the lock (Electronics/Security Tech)');
    expect(post.mock.calls).toEqual([['/api/netrunning/unlock-deck/c', { deck: 'd' }]]);
    expect(text()).toContain('9 against DV 14: the lock holds');
    post.mockResolvedValueOnce({ unlocked: true, dv: 14, roll: { total: 15 } });
    items = [items[0], row('l', SYN_HARDWARE.lock.name, { installed_on: 'd', locked_to: 'x' }), items[2]];
    await click('Pick the lock (Electronics/Security Tech)');
    expect(text()).toContain('the lock now answers to you');
    expect(button('Install')).toBeDefined();
  });

  it('a worn Bodyweight Suit is mentioned', async () => {
    items = [row('d', DECK.name), row('s', 'Bodyweight Suit', { is_set: true }, { item_category: 'armor', item_key: 'armor:Bodyweight Suit', equipped: 1 })];
    await render();
    expect(text()).toContain('Bodyweight Suit has room');
  });
});
