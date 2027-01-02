// @vitest-environment jsdom
// #55, #488: the character quick view. Invented [EXAMPLE] data.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_PROGRAM_CYBERDECK, SYN_PROGRAM_DEFENDER } from '@shared/data/__fixtures__/syntheticCatalog';
import { REFRESH_DELAY_MS } from '@/lib/useQuickViewData';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { quickViewLayout, useQuickViewStore } from '@/state/quickViewStore';
import { useSessionStore } from '@/state/sessionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { CharacterQuickView } from './CharacterQuickView';
import { DesktopTopBar } from './DesktopTopBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DECK = '[EXAMPLE] Deck';

/** What the server answers, by campaign; a test changes it and lets the panel read again. */
let world: Record<string, { character: Record<string, unknown> | null; balance: number; hp: number }>;

function answer(url: string): unknown {
  const id = url.includes(B) || url.includes('char-b') ? B : A;
  const w = world[id];
  if (url.startsWith('/api/game/character/')) {
    return { character: w.character, reputation: { base: 4, deed: 'x', negative: true }, corpo_heat: { level: 2.5, decay: 0.1 }, source_character_id: null, campaign_character_id: id === A ? 'char-a' : 'char-b' };
  }
  if (url.startsWith('/api/game/combat-status/')) {
    return {
      hp: { current: w.hp, max: 40 }, armor: { head_sp: { current: 7, max: 7 }, body_sp: { current: 9, max: 11 } },
      weapons: [
        { inventory_id: 'w1', name: '[EXAMPLE] Pistol', damage: '2d6', quality: 'standard', jammed: true, equipped: true, quantity: 1 },
        { inventory_id: 'w2', name: '[EXAMPLE] Stowed Knife', quality: 'standard', jammed: false, equipped: false, quantity: 1 },
      ],
    };
  }
  if (url.endsWith('/balance')) return { balance: w.balance };
  if (url.endsWith('/items')) {
    return { items: [
      { id: 'd1', item_key: 'programs:deck', item_name: DECK, item_category: 'programs', item_data: '{}', equipped: 1, quantity: 1, slot: null },
      { id: 'p1', item_key: 'programs:p', item_name: '[EXAMPLE] Shield Program', item_category: 'programs', item_data: '{"installed_on":"d1"}', equipped: 1, quantity: 1, slot: null },
    ] };
  }
  throw new Error(`unexpected ${url}`);
}

let root: Root;
let host: HTMLElement;
const text = () => document.body.textContent ?? '';
const button = (name: string) => [...document.querySelectorAll('button')]
  .find((b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name) as HTMLButtonElement;
const focusWindow = (componentKey: string) => act(async () => {
  useWindowManagerStore.setState({ windows: [{ id: 'w', componentKey, focused: true, minimized: false, x: 0, y: 0, width: 400, height: 300, minWidth: 300, minHeight: 200, snappedTo: null, maximized: true } as never] });
});
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS + 10); });

async function render(width = 1400) {
  vi.stubGlobal('innerWidth', width);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root.render(createElement(CharacterQuickView)); });
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  world = {
    [A]: { character: { name: '[EXAMPLE] Vee Stone', role: 'Netrunner', role_ability_rank: 5, stats: { LUCK: 7, EMP: 6 }, current_luck: 3, humanity: 41, ip: 120 }, balance: 1500, hp: 25 },
    [B]: { character: { name: '[EXAMPLE] Other', role: 'Solo', role_ability_rank: 4, stats: { LUCK: 4, EMP: 4 } }, balance: 20, hp: 9 },
  };
  api.get.mockReset().mockImplementation(async (url: string) => answer(url));
  api.post.mockReset();
  setCatalogSnapshot({ programs: [
    { ...SYN_PROGRAM_CYBERDECK, name: DECK },
    { ...SYN_PROGRAM_DEFENDER, name: '[EXAMPLE] Shield Program' },
  ] } as never);
  useCampaignStore.setState({ activeCampaign: { id: A } as never });
  useSessionStore.setState({ currentSession: null });
  useCombatStore.setState({ encounter: null, status: null });
  useOnboardingStore.setState({ signal: { core_rulebook: 'loaded' }, settled: true } as never);
  useQuickViewStore.setState({ collapsed: false, open: false, reserved: 0 });
  useWindowManagerStore.setState({ windows: [], tabGroups: [] });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('content', () => {
  it('names the street drugs in the character (#611)', async () => {
    api.get.mockImplementation(async (url: string) => (url.startsWith('/api/game/combat-status/') ? { ...(answer(url) as object), street_drugs: [{ name: '[EXAMPLE] Fizz', hours_left: 1, ends: '2045-01-01T09' }] } : answer(url)));
    await render();
    expect(text()).toContain('[EXAMPLE] Fizz: 1 hour left');
  });

  it('shows name, role, HP, trackers, SP, money and IP of the active campaign, not of the open sheet', async () => {
    useCharacterStore.setState({ activeCharacter: { name: '[EXAMPLE] Sheet of another campaign' } as never });
    await render();
    for (const part of ['[EXAMPLE] Vee Stone', 'Netrunner · rank 5', 'HP25 / 40', 'Luck3 / 7', 'EMP4 / 6', 'Humanity41 / 60', 'Head SP7 / 7', 'Body SP9 / 11', '€$ 1,500', 'IP120']) {
      expect(text()).toContain(part);
    }
    expect(text()).not.toContain('another campaign');
  });

  it('reads again when a session starts, and only once for a burst of changes', async () => {
    await render();
    world[A].character!.current_luck = 7;
    api.get.mockClear();
    act(() => {
      useSessionStore.setState({ currentSession: { id: 's1' } as never });
      useCombatStore.setState({ status: { hp: { current: 25, max: 40 } } as never });
    });
    await settle();
    expect(text()).toContain('Luck7 / 7');
    expect(api.get.mock.calls.filter(([u]) => (u as string).startsWith('/api/game/character/'))).toHaveLength(1);
  });

  it('drops an answer for the campaign the player has left', async () => {
    await render();
    let late: (v: unknown) => void = () => {};
    api.get.mockImplementation((url: string) => url === `/api/game/character/${A}`
      ? new Promise((r) => { late = r; }) : Promise.resolve(answer(url)));
    act(() => { useSessionStore.setState({ currentSession: { id: 's2' } as never }); });
    await settle();
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: B } as never }); });
    await settle();
    await act(async () => { late(answer(`/api/game/character/${A}`)); });
    await settle();
    expect(text()).toContain('[EXAMPLE] Other');
    expect(text()).not.toContain('Vee Stone');
  });

  it('says so when no character is assigned or the request fails', async () => {
    world[A].character = null;
    await render();
    expect(text()).toContain('No character is assigned to this campaign.');
    await act(async () => { root.unmount(); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.get.mockRejectedValue(new Error('down'));
    await render();
    expect(text()).toContain('The character could not be loaded.');
  });
});

describe('sections by focused window', () => {
  it('Combat: Initiative of this campaign and equipped weapons', async () => {
    await render();
    expect(text()).not.toContain('Initiative');
    await focusWindow('combat');
    expect(text()).toContain('InitiativeNot rolled');
    expect(text()).toContain('[EXAMPLE] Pistol · 2d6 · jammed');
    expect(text()).not.toContain('Stowed Knife');
    act(() => { useCombatStore.setState({ encounter: { campaign_id: A, combatants: [{ kind: 'npc', initiative: 3 }, { kind: 'player', initiative: 14 }] } as never }); });
    expect(text()).toContain('Initiative14');
    act(() => { useCombatStore.setState({ encounter: { campaign_id: B, combatants: [{ kind: 'player', initiative: 9 }] } as never }); });
    expect(text()).toContain('InitiativeNot rolled');
  });

  it('Netrunning: Interface, deck and its programs', async () => {
    await render();
    await focusWindow('netrunning');
    await settle();
    expect(text()).toContain('Interface5');
    expect(text()).toContain(`Deck${DECK}`);
    expect(text()).toContain('[EXAMPLE] Shield Program');
  });

  it('a Netrunner who became something else keeps the Interface rank, and every Role is named (#503)', async () => {
    const gains = (n: number) => Array.from({ length: n }, () => ({}));
    const before = { ...world[A].character! };
    Object.assign(world[A].character!, { role: 'Solo', role_ability_rank: 1, role_ranks: [{ role: 'Netrunner', gains: gains(6) }, { role: 'Solo', gains: gains(1) }] });
    await render();
    await focusWindow('netrunning');
    await settle();
    expect(text()).toContain('Solo · rank 1, Netrunner · rank 6');
    expect(text()).toContain('Interface6');
    world[A].character = before as never;
  });

  it('Session Hub: session, Reputation and heat', async () => {
    useSessionStore.setState({ currentSession: { id: 's', name: '[EXAMPLE] Night one' } as never });
    await render();
    await focusWindow('dashboard');
    expect(text()).toContain('Session[EXAMPLE] Night one');
    expect(text()).toContain('Reputation4 (negative)');
    expect(text()).toContain('Corpo heat2.5');
  });
});

describe('actions', () => {
  it('Rest asks first, posts for this campaign and re-reads the combat status', async () => {
    const fetchStatus = vi.fn(async () => {});
    useCombatStore.setState({ fetchStatus });
    api.post.mockResolvedValue({ healed: 6, hp_before: 25, hp_after: 31, reverted: [], reopened: false });
    await render();
    await act(async () => { button('Rest').click(); });
    expect(api.post).not.toHaveBeenCalled();
    const confirm = [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Rest') as HTMLButtonElement;
    await act(async () => { confirm.click(); });
    expect(api.post.mock.calls).toEqual([['/api/game/rest', { campaign_id: A, pushed: false }]]);
    expect(fetchStatus.mock.calls).toEqual([[A]]);
    expect(text()).toContain('Healed 6 HP (25 to 31).');
  });

  it('#623: during a hospital visit the night in a bed is on the bill unless the player says otherwise', async () => {
    api.get.mockImplementation(async (url: string) => (url.startsWith('/api/game/combat-status/')
      ? { ...(answer(url) as object), hospital: { dv: 13, treated: ['x'], nights: 0, bill: null } } : answer(url)));
    api.post.mockResolvedValue({ healed: 0, hp_before: 25, hp_after: 25, reverted: [], reopened: false });
    await render();
    const rest = async (untick: boolean) => {
      await act(async () => { button('Rest').click(); });
      const inDialog = (sel: string) => [...document.querySelectorAll<HTMLElement>(`[role=dialog] ${sel}`)];
      if (untick) await act(async () => { inDialog('[role=checkbox]')[0].click(); });
      await act(async () => { inDialog('button').find((b) => b.textContent === 'Rest')!.click(); });
      await act(async () => { inDialog('button').find((b) => b.textContent === 'Close')!.click(); });
    };
    await rest(false);
    await rest(true);
    expect(api.post.mock.calls.map(([, body]) => body)).toEqual([{ campaign_id: A, pushed: false, in_hospital: true }, { campaign_id: A, pushed: false }]);
  });

  it('#742: Rest says which repairs got done and reads the inventory it holds again', async () => {
    api.post.mockResolvedValue({ reverted: [], healed: 0, hp_before: 30, hp_after: 30, reopened: false, repairs: [{ name: '[EXAMPLE] Vest', success: true }] });
    const fetchInventory = vi.fn(async () => undefined);
    const old = useInventoryStore.getState().fetchInventory;
    useInventoryStore.setState({ characterId: 'char-a', fetchInventory } as never);
    useCombatStore.setState({ status: null, fetchStatus: vi.fn(async () => { useCombatStore.setState({ status: { inventory_character_id: 'char-a' } as never }); }) });
    await render(); // the Combat window was never opened: no status yet
    await act(async () => { button('Rest').click(); });
    await act(async () => { ([...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Rest') as HTMLButtonElement).click(); });
    expect(text()).toContain('[EXAMPLE] Vest is repaired.');
    expect(fetchInventory).toHaveBeenCalledWith('char-a');
    useInventoryStore.setState({ fetchInventory: old });
  });

  it('a refused Rest shows the reason and can be tried again', async () => {
    api.post.mockRejectedValue(new Error('[EXAMPLE] refused'));
    await render();
    await act(async () => { button('Rest').click(); });
    const confirm = () => [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Rest') as HTMLButtonElement;
    await act(async () => { confirm().click(); });
    expect(document.querySelector('[role=alert]')?.textContent).toBe('[EXAMPLE] refused');
    expect(confirm().disabled).toBe(false);
  });

  it('Rest is off until the Core Rulebook is loaded, like Combat', async () => {
    useOnboardingStore.setState({ signal: { core_rulebook: 'not_imported' }, settled: true } as never);
    await render();
    expect(button('Rest').disabled).toBe(true);
  });

  it('Open sheet and Spend IP open their windows', async () => {
    const openWindow = vi.fn();
    useWindowManagerStore.setState({ openWindow });
    await render();
    await act(async () => { button('Open sheet').click(); button('Spend IP').click(); });
    expect(openWindow.mock.calls).toEqual([['character', { campaignId: A }], ['playerIp']]);
  });
});

describe('layout', () => {
  it('below 768 px the top-bar button opens the drawer, and opening the sheet closes it', async () => {
    useWindowManagerStore.setState({ openWindow: vi.fn() });
    await render(700);
    expect(host.childElementCount).toBe(0);
    const bar = createRoot(host.appendChild(document.createElement('div')));
    await act(async () => { bar.render(createElement(DesktopTopBar)); });
    await act(async () => { button('Character quick view').click(); });
    await settle();
    expect(document.querySelector('aside')?.textContent).toContain('Luck3 / 7');
    await act(async () => { button('Open sheet').click(); });
    expect(document.querySelector('aside')).toBeNull();
    await act(async () => { bar.unmount(); });
  });

  it('a damaged character breaks only the panel', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    world[A].character = { name: { bad: 1 }, stats: {} };
    await render();
    expect(document.querySelector('aside')?.textContent).toContain('Something went wrong');
  });

  it.each([
    [1280, false, false, 'wide', true, 256],
    [1280, true, false, 'wide', false, 48],
    [1279, false, false, 'strip', false, 48],
    [768, true, true, 'strip', true, 48],
    [767, false, false, 'drawer', false, 0],
    [767, false, true, 'drawer', true, 0],
  ] as const)('%i px, collapsed %s, open %s', (width, collapsed, open, mode, expanded, reserved) => {
    expect(quickViewLayout(width, collapsed, open)).toEqual({ mode, expanded, reserved });
  });

  it('collapses to a strip, remembers it and gives the canvas its room back', async () => {
    await render();
    await focusWindow('chat');
    expect(useQuickViewStore.getState().reserved).toBe(256);
    await act(async () => { button('Hide the character quick view').click(); });
    expect(text()).not.toContain('Luck');
    expect(localStorage.getItem('dm-quick-view-collapsed')).toBe('1');
    expect(useQuickViewStore.getState().reserved).toBe(48);
    expect(useWindowManagerStore.getState().windows[0].width).toBe(1400 - 96 - 48); // the maximized window follows
    await act(async () => { button('Show the character quick view').click(); });
    expect(text()).toContain('Luck3 / 7');
  });

  it('takes no room without an active campaign', async () => {
    useCampaignStore.setState({ activeCampaign: null });
    await render();
    expect(host.childElementCount).toBe(0);
    expect(useQuickViewStore.getState().reserved).toBe(0);
    expect(api.get).not.toHaveBeenCalled();
  });
});
