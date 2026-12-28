// @vitest-environment jsdom
// #742: the open sheet can be of another campaign than the active one. Its buttons act on its own campaign, and rolls,
// Improvement Points and the GM's context follow the active campaign. Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

vi.mock('@/components/character/AssignCharacterDialog', async () => {
  const { createElement: el } = await import('react');
  return { AssignCharacterDialog: ({ campaignId }: { campaignId: string }) => el('i', { 'data-assign-to': campaignId }) };
});

import { createElement, act } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { CharacterSheet } from '@/components/character/CharacterSheet';
import { ChatPanel } from '@/components/layout/ChatPanel';
import { DiceTrayPanel } from '@/components/layout/DiceTrayPanel';
import { WindowContext } from '@/components/layout/WindowFrame';
import { SnapshotManager } from '@/components/dashboard/SnapshotManager';
import { HistoryTab } from '@/components/ip/HistoryTab';
import { CharacterPage } from '@/pages/CharacterPage';
import { useBalance } from '@/lib/useInventoryRows';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useChatStore } from '@/state/chatStore';
import { useCombatStore } from '@/state/combatStore';
import { useDiceStore } from '@/state/diceStore';
import { useGMContextStore } from '@/state/gmContextStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { useNpcStore } from '@/state/npcStore';
import { useReputationStore } from '@/state/reputationStore';
import { useSessionStore } from '@/state/sessionStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SKILL = '[EXAMPLE] Juggling';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;

const sheet = (name: string, level: number) => ({
  name, role: 'Solo', role_ability_rank: 4, ip: 5000, money: 0, hp: { current: 40, max: 40 }, humanity: 50, gear: [],
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
  skills: [{ name: SKILL, level, stat: 'COOL' }],
}) as unknown as CyberpunkCharacter;
const SHEETS = { [A]: sheet('[EXAMPLE] Ada', 6), [B]: sheet('[EXAMPLE] Bo', 2) };
const roll = { d10Roll: 5, total: 16, critical: false, fumble: false, stat: 5, skill: 6, modifier: 0, applied_modifiers: [] };

const WINDOW = { windowId: 'w', pushHistory: () => {}, navigateHistory: () => {} };

let container: HTMLElement;
let root: Root;
let messages: object[];
const show = (el: ReactElement) => act(async () => { root.render(el); });
const activate = (id: string) => act(async () => { useCampaignStore.setState({ activeCampaign: { id, name: '[EXAMPLE]' } as never }); });
const button = (text: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent!.includes(text)).at(-1);
const posted = () => api.post.mock.calls.map(([url]) => url as string);

beforeEach(async () => {
  vi.resetAllMocks();
  messages = [];
  api.get.mockImplementation(async (url: string) => {
    const id = /^\/api\/game\/character\/(.+)$/.exec(url)?.[1];
    if (id) return { character: SHEETS[id], campaign_character_id: `char-${id}`, source_character_id: null };
    if (url.endsWith('/items')) return { items: [{ id: 'w', character_id: url.split('/')[3], item_key: 'weapons:x', item_name: `[EXAMPLE] of ${url.split('/')[3]}`, item_category: 'weapons', item_data: '{}', equipped: 1, quantity: 1, slot: null }] };
    if (url.endsWith('/balance')) return { balance: 0 };
    if (url.endsWith('/wishlist')) return { wishlist: [] };
    if (url === '/api/campaigns') return [{ id: A, name: 'A' }, { id: B, name: 'B' }];
    if (/^\/api\/(game\/)?characters/.test(url)) return [];
    if (url.includes('/messages')) return { messages };
    if (url.includes('/ip/history')) return { history: [], lifetimeEarned: 0 };
    if (url.includes('/ip/') || url.includes('/beats')) return [];
    return {};
  });
  setCatalogSnapshot({ skills: [{ name: SKILL, stat: 'COOL', category: 'performance', description: '[EXAMPLE]' }] } as never);
  useCampaignStore.setState({ activeCampaign: null, campaigns: [{ id: A, name: 'A' }, { id: B, name: 'B' }] as never });
  useCharacterStore.getState().clear();
  useSessionStore.setState({ currentSession: null, browsingSession: null });
  useChatStore.setState({ messages: [], isStreaming: false, streamingContent: '', error: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await activate(A);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.replaceChildren();
  setCatalogSnapshot({});
});

describe('the open sheet acts on its own campaign', () => {
  const sheetOf = (campaignId: string | undefined, defaultTab: string) =>
    show(createElement(CharacterSheet, { character: SHEETS[B], characterId: 'char', campaignId, defaultTab } as never));
  const upgrade = () => container.querySelector<HTMLButtonElement>('button[title^="Upgrade to"]');

  it('with campaign A active, the sheet of B raises a skill and the Role Ability in B', async () => {
    await sheetOf(B, 'skills');
    await act(async () => { upgrade()!.click(); });
    await sheetOf(B, 'overview');
    await act(async () => { upgrade()!.click(); });
    expect(posted()).toEqual([`/api/campaigns/${B}/ip/spend`, `/api/campaigns/${B}/ip/spend`]);
  });

  it('the sheet of a library character spends nothing, whatever campaign is active', async () => {
    await sheetOf(undefined, 'skills');
    expect(upgrade()!.disabled).toBe(true);
    await act(async () => { upgrade()!.click(); });
    await sheetOf(undefined, 'overview');
    expect(upgrade()!.disabled).toBe(true);
    await act(async () => { upgrade()!.click(); });
    expect(posted()).toEqual([]);
  });
});

it('the page of a campaign without a character assigns one to that campaign, not to the active one', async () => {
  const get = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (url: string) => (url.startsWith('/api/game/character/') ? { character: null, campaign_character_id: null, source_character_id: null } : get(url)));
  await show(createElement(WindowContext.Provider, { value: WINDOW as never }, createElement(CharacterPage, { campaignId: B })));
  expect(container.querySelector('[data-assign-to]')?.getAttribute('data-assign-to')).toBe(B);
});

it('a sheet of another campaign does not show the Reputation of the active one', async () => {
  useReputationStore.setState({ status: { base: 7, corpo_heat: { level: 8, consequence_tier: '[EXAMPLE] tier' } } as never });
  const overview = (campaignId: string) => show(createElement(CharacterSheet, { character: SHEETS[B], characterId: 'char', campaignId, defaultTab: 'overview' } as never));
  await overview(A);
  expect(container.textContent).toContain('[EXAMPLE] tier');
  await overview(B);
  expect(container.textContent).not.toContain('[EXAMPLE] tier');
});

describe('with the sheet of campaign B open, campaign A plays its own character', () => {
  beforeEach(async () => { await act(async () => { await useCharacterStore.getState().fetchCharacter(B); }); });

  it('Roll Now takes the level of A', async () => {
    messages = [{ id: 'gm', campaign_id: A, session_id: SESSION, role: 'assistant', created_at: '2026-01-01T00:00:00Z',
      content: `<!--ROLL_REQUEST\n${JSON.stringify({ label: '[EXAMPLE] Check', dice: '1d10', skill: SKILL })}\nROLL_REQUEST-->` }];
    useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as never });
    useChatStore.setState({ messages: messages as never });
    api.post.mockResolvedValue(roll);
    await show(createElement(ChatPanel));
    await act(async () => { button('Roll Now')!.click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/roll', expect.objectContaining({ campaign_id: A, skill: 6 }));
  });

  it('the Dice Tray lists the character of A, and starts over in the next campaign', async () => {
    await show(createElement(DiceTrayPanel));
    await act(async () => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    expect(container.textContent).toContain(`${SKILL}`);
    const option = () => [...container.querySelectorAll('option')].find((o) => o.textContent!.includes(SKILL));
    expect(option()!.textContent).toContain('6');
    await activate(B);
    expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  });

  it('the IP window shows the IP of A', async () => {
    SHEETS[A].ip = 77;
    await show(createElement(HistoryTab));
    expect(container.textContent).toContain('77');
    expect(container.textContent).not.toContain('5000');
    SHEETS[A].ip = 5000;
  });

  it('an assignment or a new combat status makes every reader ask again', async () => {
    await show(createElement(HistoryTab));
    const reads = () => api.get.mock.calls.filter(([url]) => url === `/api/game/character/${A}`).length;
    const before = reads();
    await act(async () => { useCombatStore.setState({ status: { hp: {} } as never }); });
    expect(reads()).toBe(before + 1);
    api.post.mockResolvedValue({});
    await act(async () => { await useCharacterStore.getState().unassignCharacter(B); });
    expect(reads()).toBeGreaterThan(before + 1);
  });

  it('the GM of A is not told about it, nor about equipped items of another character', async () => {
    useOnboardingStore.setState({ signal: { core_rulebook: 'loaded' }, settled: true } as never);
    const told = () => JSON.stringify(useGMContextStore.getState());
    await show(createElement(WindowContext.Provider, { value: WINDOW as never }, createElement(CharacterPage, { campaignId: B })));
    expect(container.textContent).toContain('[EXAMPLE] Bo');
    expect(told()).not.toContain('[EXAMPLE] Bo');
    await activate(B);
    expect(told()).toContain('[EXAMPLE] Bo');
    expect(told()).toContain(`[EXAMPLE] of char-${B}`);
    await act(async () => { useInventoryStore.setState({ items: [{ character_id: `char-${A}`, equipped: 1, item_category: 'weapons', item_name: '[EXAMPLE] Foreign' }] as never }); });
    expect(told()).not.toContain('Foreign');
  });
});

describe('a campaign switch', () => {
  it('takes the reputation, NPCs and combat of the old campaign away, also when the new one cannot be read', async () => {
    useReputationStore.setState({ status: { base: 7, faction_modifiers: {}, corpo_heat: { level: 8, consequence_tier: 'x' } } as never });
    useNpcStore.getState().addNpc({ id: 'n', campaign_id: A, name: '[EXAMPLE] Contact' } as never);
    useCombatStore.setState({ status: { hp: { current: 1, max: 1 } } as never, statusFor: A, encounter: { round: 2, combatants: [], order: [] } as never, combatLog: [{ text: '[EXAMPLE] hit', round: 2 }] });
    useGMContextStore.getState().registerContext('reputation', { base: 7 } as never);
    api.get.mockRejectedValue(new Error('down'));
    await activate(B);
    expect(useReputationStore.getState().status).toBeNull();
    expect(useNpcStore.getState().npcs).toEqual([]);
    expect(useCombatStore.getState()).toMatchObject({ status: null, statusFor: null, encounter: null, combatants: [], combatLog: [] });
    const { reputation, npc } = useGMContextStore.getState().contexts as Record<string, unknown>;
    expect([reputation, npc]).toEqual([undefined, undefined]);
  });

  it('ends the wait for a reply of the old campaign, also with the chat window closed', async () => {
    useChatStore.setState({ isStreaming: true, streamingContent: '[EXAMPLE]' });
    await activate(B);
    expect(useChatStore.getState()).toMatchObject({ isStreaming: false, streamingContent: '', messages: [] });
  });

  it('leaves no roll of the old campaign for the new GM', async () => {
    useDiceStore.setState({ pendingRoll: { total: 9 }, pendingIntentText: '[EXAMPLE]', sessionHistory: [{ total: 9 }] } as never);
    await activate(A); // the same campaign read again keeps them
    expect(useDiceStore.getState().pendingRoll).not.toBeNull();
    await activate(B);
    expect(useDiceStore.getState()).toMatchObject({ pendingRoll: null, pendingIntentText: null, sessionHistory: [] });
  });

  it('empties the IP window at once, its suggested outcome included, and drops late answers', async () => {
    const waiting: Record<string, (v: unknown) => void> = {};
    api.get.mockImplementation((url: string) => new Promise((ok) => { waiting[url] = ok; }));
    const ip = usePlayerIpStore.getState();
    const late = [ip.fetchHistory(A), ip.fetchMoments(A, SESSION), ip.fetchBeats(A, SESSION)];
    usePlayerIpStore.setState({ sessionOutcome: { tier: 80, rationale: '[EXAMPLE]' }, lifetimeEarned: 9, moments: [{}], beats: [{}], history: [{}] } as never);
    await activate(B);
    const empty = { sessionOutcome: null, lifetimeEarned: 0, moments: [], beats: [], history: [] };
    expect(usePlayerIpStore.getState()).toMatchObject(empty);
    for (const [url, ok] of Object.entries(waiting)) {
      if (url.includes(A)) ok(url.includes('history') ? { history: [{ id: 'old' }], lifetimeEarned: 7 } : [{ note: 'old' }]);
    }
    await Promise.all(late);
    expect(usePlayerIpStore.getState()).toMatchObject(empty);
  });

  it('reading another campaign\'s character takes the held one away first', async () => {
    const store = useCharacterStore.getState();
    await store.fetchCharacter(A);
    let answer: (v: unknown) => void = () => {};
    api.get.mockImplementationOnce(() => new Promise((ok) => { answer = ok; }));
    const done = store.fetchCharacter(B);
    expect(useCharacterStore.getState()).toMatchObject({ campaignId: B, activeCharacter: null, campaignCharacterId: null });
    answer({ character: SHEETS[B], campaign_character_id: 'x' });
    await done;
    expect(useCharacterStore.getState().activeCharacter).toBe(SHEETS[B]);
  });

  it('money or rows changed for one character never show as another one\'s, and the changed one is read again', async () => {
    const store = () => useInventoryStore.getState();
    useInventoryStore.setState({ characterId: 'char-b', balance: 5, items: [], transactions: [], wishlist: [] });
    const patch = (apiClient as unknown as Record<'patch', ReturnType<typeof vi.fn>>).patch;
    patch.mockResolvedValue({ balance: 900 });
    api.get.mockImplementation(async (url: string) => (url.endsWith('/balance') ? { balance: url.includes('char-a') ? 900 : 5 } : { items: [], wishlist: [], transactions: [{ id: 't' }] }));
    api.post.mockResolvedValue({ items: [{ id: 'row-of-a' }], newBalance: 900, uninstalled: [] });
    await show(createElement(function Money() { return createElement('b', null, String(useBalance('char-a'))); }));
    const reads = () => api.get.mock.calls.filter(([url]) => url === '/api/inventory/char-a/balance').length;
    const before = reads();
    await act(async () => { await store().adjustBalance('char-a', 895, '[EXAMPLE]'); });
    expect(reads()).toBe(before + 1);
    expect(container.textContent).toBe('900');
    await act(async () => { await store().refreshBalance('char-a'); }); // after an Architecture was bought
    expect(reads()).toBe(before + 3); // its own read, then the window's
    await act(async () => {
      await store().fetchTransactions('char-a');
      await store().checkout('char-a', []);
      await store().installProgram('char-a', 'p', 'd');
      await store().uninstallCyberware('char-a', 'c');
    });
    expect(store()).toMatchObject({ characterId: 'char-b', balance: 5, items: [], transactions: [] });
  });

  it('a late inventory answer does not replace the character opened after it', async () => {
    const slow: Record<string, (() => void)[]> = { one: [], two: [] };
    api.get.mockImplementation((url: string) => new Promise((ok) => {
      const id = url.split('/')[3];
      slow[id].push(() => ok(url.endsWith('/balance') ? { balance: id === 'one' ? 1 : 2 } : url.endsWith('/items') ? { items: [] } : { wishlist: [] }));
    }));
    const store = useInventoryStore.getState();
    const first = store.fetchInventory('one');
    const second = store.fetchInventory('two');
    slow.two.forEach((ok) => ok());
    await second;
    slow.one.forEach((ok) => ok());
    await first;
    expect(useInventoryStore.getState()).toMatchObject({ characterId: 'two', balance: 2 });
  });
});

describe('the chat window', () => {
  it('opens the session of a campaign that is activated while none was active', async () => {
    const fetchActiveSession = vi.fn(async () => undefined);
    const old = useSessionStore.getState().fetchActiveSession;
    await act(async () => { useCampaignStore.setState({ activeCampaign: null }); });
    useSessionStore.setState({ fetchActiveSession } as never);
    await show(createElement(ChatPanel));
    fetchActiveSession.mockClear();
    await activate(B);
    expect(fetchActiveSession).toHaveBeenCalledWith(B);
    useSessionStore.setState({ fetchActiveSession: old });
  });

  it.each([
    ['a mutation without a list', 'assistant', '<!--MECHANICS\n{"state_mutations":"x"}\nMECHANICS-->'],
    ['a roll that is a text', 'assistant', '<!--MECHANICS\n{"roll":"x","state_mutations":[{"field":{"a":1},"delta":{}}]}\nMECHANICS-->'],
    ['a result that cannot be read as text', 'assistant', '<!--MECHANICS\n{"roll":{"skill":"x","base":1,"dv":1,"result":{"toString":null}}}\nMECHANICS-->'],
    ['a value nested very deep', 'assistant', `<!--MECHANICS\n{"state_mutations":[{"field":"inventory.add","value":${'['.repeat(20_000)}${']'.repeat(20_000)}}]}\nMECHANICS-->`],
    ['an object where the card shows a word', 'player', '<!--PLAYER_ROLL\n{"label":{"a":1},"expression":"1d10","total":{"b":2}}\nPLAYER_ROLL-->'],
    ['a list for a roll', 'player', '<!--PLAYER_ROLL\n[1]\nPLAYER_ROLL-->'],
  ])('a stored message with %s does not break it', async (_name, role, fence) => {
    messages = [
      { id: 'bad', campaign_id: A, session_id: SESSION, role, content: `${fence}\n[EXAMPLE] first`, created_at: '2026-01-01T00:00:00Z' },
      { id: 'good', campaign_id: A, session_id: SESSION, role: 'player', content: '[EXAMPLE] second', created_at: '2026-01-01T00:00:01Z' },
    ];
    useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as never });
    useChatStore.setState({ messages: messages as never });
    await show(createElement(ChatPanel));
    expect(container.textContent).toContain('[EXAMPLE] first');
    expect(container.textContent).toContain('[EXAMPLE] second');
  });
});

it('a snapshot restore reads the combat status and the restored character\'s inventory again, never another one\'s', async () => {
  const fetchStatus = vi.fn(async () => { useCombatStore.setState({ status: { inventory_character_id: `char-${A}` } as never }); });
  const fetchInventory = vi.fn(async () => undefined);
  const fetchReputation = vi.fn(async () => undefined);
  const old = { combat: useCombatStore.getState().fetchStatus, inventory: useInventoryStore.getState().fetchInventory, reputation: useReputationStore.getState().fetch };
  useReputationStore.setState({ fetch: fetchReputation } as never);
  useCombatStore.setState({ fetchStatus } as never);
  useInventoryStore.setState({ characterId: `char-${A}`, fetchInventory } as never);
  useSessionStore.setState({ snapshots: [{ id: SESSION, name: '[EXAMPLE] Save', created_at: '2026-01-01T00:00:00Z' }] as never, fetchSnapshots: vi.fn(async () => undefined) as never });
  useCampaignStore.setState({ fetchActiveCampaign: vi.fn(async () => undefined) as never });
  api.post.mockResolvedValue({});
  await show(createElement(SnapshotManager));
  const restore = async () => {
    await act(async () => { button('Restore')!.click(); });
    await act(async () => { button('Restore')!.click(); });
  };
  usePlayerIpStore.setState({ awardedSessions: ['of the time since'] });
  api.get.mockClear();
  await restore();
  expect(usePlayerIpStore.getState().awardedSessions).toEqual([]);
  expect(api.get.mock.calls.map(([url]) => url)).toContain(`/api/campaigns/${A}/ip/history`);
  expect(fetchStatus).toHaveBeenCalledWith(A);
  expect(fetchReputation).toHaveBeenCalledWith(A);
  expect(fetchInventory.mock.calls).toEqual([[`char-${A}`]]);
  await act(async () => { useInventoryStore.setState({ characterId: 'somebody else' }); });
  await restore();
  expect(fetchInventory).toHaveBeenCalledTimes(1);
  useCombatStore.setState({ fetchStatus: old.combat });
  useInventoryStore.setState({ fetchInventory: old.inventory });
  useReputationStore.setState({ fetch: old.reputation });
});
