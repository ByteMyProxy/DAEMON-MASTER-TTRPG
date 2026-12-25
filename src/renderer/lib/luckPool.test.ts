// @vitest-environment jsdom
// #494: spending Luck before a roll, in every window that offers it. Invented [EXAMPLE] data; the API is a stub that keeps a pool.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { ChatPanel } from '@/components/layout/ChatPanel';
import { DiceTrayPanel } from '@/components/layout/DiceTrayPanel';
import { AttackForm, InitiativeTracker } from '@/pages/CombatPage';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useChatStore } from '@/state/chatStore';
import { useCombatStore } from '@/state/combatStore';
import { useSessionStore } from '@/state/sessionStore';
import { LUCK_ERRORS } from '@shared/rules/luck';
import { ROLE_ABILITIES } from '@shared/types/character';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { CombatantView, EncounterView } from '@shared/types/combat';
import { luckChanged, luckToSpend, takesLuck, withLuck } from './luckPool';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const ANSWER = { d10Roll: 5, total: 12, critical: false, fumble: false, stat: 4, skill: 0, modifier: 3, applied_modifiers: [{ source: 'luck', label: 'LUCK', value: 3 }] };

let left: Record<string, number>;
let role: string;
let container: HTMLElement;
let root: Root;
const sheet = (id: string) => ({ role, role_ability_rank: 4, stats: { LUCK: 6, COOL: 4, REF: 6, DEX: 6 }, current_luck: left[id], skills: [] });
const message = (fence: object) => ({
  id: 'gm-1', campaign_id: A, session_id: SESSION, role: 'assistant', created_at: '2026-01-01T00:00:00Z',
  content: `<!--ROLL_REQUEST\n${JSON.stringify({ label: '[EXAMPLE] Check', dice: '1d10', ...fence })}\nROLL_REQUEST-->`,
});

beforeEach(() => {
  vi.resetAllMocks();
  left = { [A]: 6, [B]: 2 };
  role = 'Solo';
  api.get.mockImplementation(async (url: string) => {
    const id = /\/api\/game\/character\/(.+)$/.exec(url)?.[1];
    if (id) return { character: sheet(id), campaign_character_id: 'c-1' };
    if (url.includes('/api/inventory')) return { items: [], balance: 0 };
    return url.includes(`session_id=${SESSION}`) ? { messages: useChatStore.getState().messages } : {};
  });
  useCampaignStore.setState({ activeCampaign: { id: A } as never });
  useCharacterStore.setState({ activeCharacter: null });
  useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as never, browsingSession: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

const show = (el: ReactElement) => act(async () => { root.render(el); });
const spinner = () => container.querySelector<HTMLInputElement>('[aria-label="Luck to spend on this roll"]');
const button = (text: string) => [...container.querySelectorAll('button')].filter((b) => b.textContent!.includes(text)).at(-1)!;
const type = (el: HTMLInputElement, n: number) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(n));
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const spend = (n: number) => type(spinner()!, n);
const bodyOf = (path: string) => api.post.mock.calls.find(([url]) => url.includes(path))?.[1];

describe('helpers', () => {
  it('holds the points to the pool and adds them only when there are any', () => {
    expect([luckToSpend(9, { left: 4, role: '' }), luckToSpend(-2, { left: 4, role: '' }), luckToSpend(3, null)]).toEqual([4, 0, 0]);
    expect(withLuck({ a: 1 }, 0)).toEqual({ a: 1 });
    expect(withLuck({ a: 1 }, 2)).toEqual({ a: 1, luck_spent: 2 });
  });
  it('knows which GM requests take it', () => {
    const takes = (r: object, who = 'Solo') => takesLuck({ label: 'x', dice: '1d10', ...r } as never, who);
    expect(takes({ stat: 'COOL' })).toBe(true);
    expect(takes({ skill: '[EXAMPLE] Skill' })).toBe(true);
    expect(takes({})).toBe(false);
    expect(takes({ stat: 'BODY', dice: '2d6' })).toBe(false);
    expect(takes({ stat: 'BODY', label: 'Death Save' })).toBe(false);
    expect(takes({ skill: ROLE_ABILITIES.Solo.name })).toBe(false);
    expect(takes({ skill: ROLE_ABILITIES.Rockerboy.name }, 'Rockerboy')).toBe(true);
    expect(takes({ skill: ROLE_ABILITIES.Netrunner.name }, 'Netrunner')).toBe(true);
  });
});

describe('Roll Now', () => {
  const chat = async (fence: object) => {
    useChatStore.setState({ messages: [message(fence)] as never, isStreaming: false, streamingContent: '', error: null });
    await show(createElement(ChatPanel));
  };

  it('offers the pool with no sheet open, sends the points once and reads the pool again', async () => {
    await chat({ stat: 'COOL' });
    expect(container.textContent).toContain('6 left');
    await spend(3);
    api.post.mockImplementation(async () => { left[A] = 3; return ANSWER; });
    await act(async () => { button('Roll Now').click(); });
    expect(bodyOf('/api/game/roll')).toMatchObject({ stat_name: 'COOL', campaign_id: A, luck_spent: 3 });
    expect(container.textContent).toContain('3 left');
    expect(spinner()!.value).toBe('0');
  });

  it('a refused spend shows the reason and the pool as it is now', async () => {
    await chat({ stat: 'COOL' });
    await spend(5);
    api.post.mockImplementation(async () => { left[A] = 1; throw new ApiError(400, LUCK_ERRORS.TOO_MUCH); });
    await act(async () => { button('Roll Now').click(); });
    expect(container.textContent).toContain(LUCK_ERRORS.TOO_MUCH);
    expect(container.textContent).toContain('1 left');
  });

  it('is not offered on a Death Save', async () => {
    await chat({ label: 'Death Save' });
    expect(button('Roll Now')).toBeTruthy();
    expect(spinner()).toBeNull();
  });

  it('follows a new session and a campaign switch; an empty pool cannot be spent', async () => {
    left[A] = 0;
    await chat({ stat: 'COOL' });
    expect(spinner()!.disabled).toBe(true);
    left[A] = 6;
    await act(async () => { useSessionStore.setState({ currentSession: { id: 'next', campaign_id: A } as never }); });
    expect(container.textContent).toContain('6 left');
  });
});

describe('Dice Tray', () => {
  const pick = (text: string) => act(async () => {
    const select = [...container.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent!.includes(text)))!;
    select.value = [...select.options].find((o) => o.textContent!.includes(text))!.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const tray = async () => {
    useCharacterStore.setState({ activeCharacter: sheet(A) as never });
    await show(createElement(DiceTrayPanel));
    await act(async () => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  };

  it('a STAT check spends it and starts over at 0', async () => {
    await tray();
    await pick('COOL');
    await type(container.querySelector<HTMLInputElement>('input[placeholder="4"]')!, 3); // the skill level
    await spend(2);
    api.post.mockResolvedValue(ANSWER);
    await act(async () => { button('Roll').click(); });
    expect(bodyOf('/api/game/roll')).toMatchObject({ stat_name: 'COOL', luck_spent: 2 });
    expect(spinner()!.value).toBe('0');
  });

  it('points typed in one campaign are not offered to the next one', async () => {
    await tray();
    await pick('COOL');
    await spend(3);
    expect(spinner()!.value).toBe('3');
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: B } as never }); });
    expect(spinner()).toBeNull(); // the tray starts over (#742)
    await act(async () => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    await pick('COOL');
    expect(container.textContent).toContain('2 left');
    expect(spinner()!.value).toBe('0');
  });

  it.each([['Solo', false], ['Rockerboy', true]] as const)('the Role Ability of a %s: %s', async (who, offered) => {
    role = who;
    await tray();
    await pick(ROLE_ABILITIES[who].name);
    expect(spinner() !== null).toBe(offered);
  });
});

describe('Combat', () => {
  const row = (id: string, kind: 'player' | 'npc') => ({
    id, kind, name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
    armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6, BODY: 6 }, skills: {}, critical_injuries: [],
    death_save_penalty: 0, armor_penalty: 0, timed_penalties: [],
    weapons: kind === 'npc' ? { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } } : null,
    defeated: false, can_dodge: false, initiative: null, initiative_roll: null,
  }) as unknown as CombatantView;
  const encounter = (...combatants: CombatantView[]) => ({
    id: 'e', campaign_id: A, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants,
  }) as unknown as EncounterView;

  it.each([['the player', ['you', 'foe'], true], ['an NPC', ['foe', 'foe2'], false]] as const)('the Attack form offers it to %s', async (_who, ids, offered) => {
    const e = encounter(...ids.map((id) => row(id, id === 'you' ? 'player' : 'npc')));
    await show(createElement(AttackForm, {
      campaignId: A, character: sheet(A) as unknown as CyberpunkCharacter, encounter: e, setLastResult: () => undefined, onAttacked: async () => undefined, status: null,
    }));
    expect(spinner() !== null).toBe(offered);
  });

  it('Roll Initiative sends it', async () => {
    const e = encounter(row('you', 'player'), row('foe', 'npc'));
    const s = useCombatStore.getState();
    await show(createElement(InitiativeTracker, {
      campaignId: A, character: null, encounter: e, rollInitiative: s.rollInitiative, addNpc: s.addNpc, removeNpc: s.removeNpc, damageNpc: s.damageNpc,
      healNpc: s.healNpc, patchCombatant: s.patchCombatant, addLogEntry: s.addLogEntry, nextTurn: s.nextTurn, startCombat: s.startCombat, endCombat: s.endCombat,
    }));
    await spend(4);
    api.post.mockImplementation(async () => { left[A] = 2; return { encounter: e }; });
    await act(async () => { button('Roll Initiative').click(); });
    expect(bodyOf('/initiative')).toMatchObject({ luck_spent: 4 });
    expect(container.textContent).toContain('2 left');
  });
});

it('a snapshot restore reads the pool again', async () => {
  useChatStore.setState({ messages: [message({ stat: 'COOL' })] as never, isStreaming: false, streamingContent: '', error: null });
  await show(createElement(ChatPanel));
  left[A] = 5;
  api.post.mockResolvedValue({});
  await act(async () => { await useSessionStore.getState().restoreSnapshot(SESSION, A); });
  expect(container.textContent).toContain('5 left');
});

it('a spend in the active campaign leaves the open sheet of another one alone, and re-reads its own', async () => {
  useCharacterStore.setState({ activeCharacter: null });
  await useCharacterStore.getState().fetchCharacter(B);
  const shown = useCharacterStore.getState().activeCharacter;
  expect(shown).toMatchObject({ current_luck: 2 });
  await act(async () => { luckChanged(A); });
  expect(useCharacterStore.getState().activeCharacter).toBe(shown);
  left[B] = 1;
  await act(async () => { luckChanged(B); });
  expect(useCharacterStore.getState().activeCharacter).toMatchObject({ current_luck: 1 });
});
