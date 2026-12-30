// @vitest-environment jsdom
// #534: who treats the character is somebody the app knows; only numbers nobody stored are asked for. Invented [EXAMPLE] data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { useNpcStore } from '@/state/npcStore';
import { useCombatStore } from '@/state/combatStore';
import { CarePanel } from './CarePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView ??= () => {};
const A = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const npc = (id: string, name: string, more: object) => ({ id, campaign_id: A, name, role: null, role_ability_rank: null, stats: {}, skills: {}, ...more });
const NPCS = [
  npc('n1', '[EXAMPLE] Bo', { role: 'Solo', stats: { TECH: 5 }, skills: { Paramedic: 3 } }),
  npc('n2', '[EXAMPLE] Doc', { role: 'Medtech', role_ability_rank: 2, stats: { TECH: 6 } }),
];
const arm = (more: object = {}) => ({ name: 'Broken Arm', effect: '[EXAMPLE]', body_part: 'body', treated: false, quick_fix: 'Paramedic DV13', treatment: 'Paramedic DV15 or Surgery DV13', ...more });
const status = (...critical_injuries: object[]) => ({
  hp: { current: 30, max: 40 }, on_fire: false, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, critical_injuries, death_save_penalty: 0,
  inventory_character_id: null, shields: [], repairs: [], timed_penalties: [], armor_penalty: 0, wound_state: 'light', wound_penalty: 0,
  effective_stats: { REF: null, DEX: null, MOVE: null, EMP: null, BODY: null }, cyberarm: false, weapons: [],
});

let container: HTMLElement; let root: Root;
const show = async (...injuries: object[]) => {
  await act(async () => { root.render(createElement(CarePanel, { campaignId: A, characterName: 'V', status: status(...injuries) as never, setLastResult: () => undefined, refreshFight: async () => undefined } as never)); });
  const tab = [...container.querySelectorAll('[role="tab"]')].find((b) => b.textContent === 'Treat')!;
  await act(async () => { tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
  await pick('Injury to treat', 'Broken Arm');
};
const key = (el: Element, k = 'Enter') => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
const options = async (label: string) => {
  await key(container.querySelector(`[aria-label="${label}"]`)!);
  const list = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent!);
  await key(document.querySelector('[role="listbox"]') ?? document.body, 'Escape');
  return list;
};
const pick = async (label: string, text: string) => {
  await key(container.querySelector(`[aria-label="${label}"]`)!);
  await key([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent!.startsWith(text))!);
};
const type = (label: string, value: string) => act(async () => {
  const field = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const button = () => [...container.querySelectorAll('[role="tabpanel"] button')].filter((b) => b.getAttribute('role') !== 'combobox').at(-1) as HTMLButtonElement;
const has = (label: string) => container.querySelector(`[aria-label="${label}"]`) !== null;

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockRejectedValue(new Error('[EXAMPLE] not here'));
  api.post.mockResolvedValue({ success: false, roll: 9, dv: 13, kind: 'treatment', skill_used: 'Surgery', time: '4 hours', injury: arm(), modifier: 0, applied_modifiers: [] });
  useNpcStore.setState({ npcs: NPCS as never, isLoading: false });
  useCombatStore.setState({ encounter: null } as never);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => { act(() => { root.unmount(); }); container.remove(); useNpcStore.setState({ npcs: [] }); });

it('a Quick Fix can be the character\'s own and sends no numbers', async () => {
  await show(arm());
  expect(await options('Who helps')).toEqual(['Yourself', '[EXAMPLE] Doc', '[EXAMPLE] Bo'].map((name) => expect.stringContaining(name))); // Medtechs first
  await act(async () => { button().click(); });
  expect(api.post).toHaveBeenCalledWith('/api/game/treat-injury', { campaign_id: A, injury_name: 'Broken Arm', body_part: 'body', kind: 'quick_fix', skill: 'Paramedic' });
});

it('a Treatment is somebody else\'s; Surgery only a Medtech\'s, whose unknown level is asked for', async () => {
  await show(arm());
  await pick('Quick Fix or Treatment', 'Treatment');
  expect(await options('Who helps')).not.toContain('Yourself');
  await pick('Who helps', '[EXAMPLE] Bo');
  expect((await options('Treatment skill')).map((t) => t.split(' ')[0])).toEqual(['Paramedic']);
  expect([has('Their TECH'), has('Their Paramedic level')]).toEqual([false, false]);
  await pick('Who helps', '[EXAMPLE] Doc');
  await pick('Treatment skill', 'Surgery');
  expect([has('Their TECH'), has('Their Surgery level')]).toEqual([false, true]);
  await type('Their Surgery level', '9');
  await act(async () => { button().click(); });
  expect(api.post).not.toHaveBeenCalled(); // more than twice the rank
  await type('Their Surgery level', '4');
  await act(async () => { button().click(); });
  expect(api.post).toHaveBeenCalledWith('/api/game/treat-injury', { campaign_id: A, injury_name: 'Broken Arm', body_part: 'body', kind: 'treatment', skill: 'Surgery', treater_id: 'n2', skill_level: 4 });
  expect(container.textContent).toContain('4 hours');
});

it('Cybertech is offered only for a part that is cyberware', async () => {
  await show(arm());
  expect((await options('Treatment skill')).join()).not.toContain('Cybertech');
  await show(arm({ cyber: 'cyber' }));
  expect((await options('Treatment skill')).join()).toContain('Cybertech DV13');
});
