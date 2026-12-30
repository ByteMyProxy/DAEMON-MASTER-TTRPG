// @vitest-environment jsdom
// #540: stasis gear outside the board and the card of a Medtech. Invented [EXAMPLE] data; network calls are stubs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { deviceChoices, stasisAsk, stasisProblem } from '@/lib/stasis';
import { conditionLine } from '@/lib/grapple';
import { useCombatStore } from '@/state/combatStore';
import { useNpcStore } from '@/state/npcStore';
import { STASIS_ERRORS } from '@shared/combat/stasis';
import type { CombatStatus } from '@shared/types/combat';
import { DeathSave } from './DeathSave';
import { StasisPanel } from './Stasis';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView ??= () => {};
const A = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const PUMP = { item_id: 'p', name: 'Chill Case', kind: 'pump' as const, quantity: 1, broken: false, occupied: false, charges: 1, max_charges: 2, refuel_eb: 40 };
const TANK = { item_id: 't', name: 'Chill Vat', kind: 'tank' as const, quantity: 1, broken: false, occupied: false, dv: 12 };
const STAY = { kind: 'pump' as const, name: 'Chill Case', hp: 9, max: 9, hours: 24 };
const status = (more: object) => ({ hp: { current: 0, max: 40 }, death_save_penalty: 0, inventory_character_id: null, unconscious: false, stasis: null, stasis_gear: [PUMP, TANK], ...more }) as unknown as CombatStatus;
const npc = (id: string, name: string, more: object) => ({ id, campaign_id: A, name, role: null, role_ability_rank: null, stats: {}, skills: {}, ...more });

let container: HTMLElement; let root: Root;
const show = (el: ReactElement) => act(async () => { root.render(el); });
const panel = (more: object = {}, inFight = false) => show(createElement(StasisPanel, { campaignId: A, characterName: 'V', status: status(more), inFight }));
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent)!.startsWith(label))!;
const press = (label: string) => act(async () => { button(label).click(); });
const key = (el: Element) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
const type = (id: string, value: string) => act(async () => {
  const field = container.querySelector<HTMLInputElement>(`#${id}`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockRejectedValue(new Error('[EXAMPLE] not here'));
  useNpcStore.setState({ npcs: [npc('n1', '[EXAMPLE] Bo', { role: 'Solo' }), npc('n2', '[EXAMPLE] Doc', { role: 'Medtech', role_ability_rank: 4, stats: { TECH: 6 } })] as never, isLoading: false });
  useCombatStore.setState({ encounter: null, last: null } as never);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => { act(() => { root.unmount(); }); container.remove(); useNpcStore.setState({ npcs: [] }); });

it('a Medtech of the campaign puts the character in: only Medtechs, and only numbers nobody entered', async () => {
  await panel();
  expect(button('Put into stasis').disabled).toBe(true);
  await key(container.querySelector('[aria-label="Who helps"]')!);
  const options = [...document.querySelectorAll('[role="option"]')];
  expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining('[EXAMPLE] Doc')]);
  await key(options[0]);
  expect(container.querySelector('#stasis-level')).toBeNull(); // a Cryopump has no roll
  api.post.mockResolvedValueOnce({ patient: 'V', by: 'Doc', device: 'Chill Case', kind: 'pump', success: true });
  await press('Put into stasis');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/stasis', { campaign_id: A, item_id: 'p', treater_id: 'n2' });
  expect(useCombatStore.getState().last?.text).toBe('Doc puts V into a Chill Case: in stasis.');
  await press('Their own Cryotank');
  expect(container.textContent).toContain('The level of Medical Tech is not known: type it, 1 to 4.');
  await type('stasis-level', '4');
  api.post.mockRejectedValueOnce(new ApiError(409, STASIS_ERRORS.ALREADY));
  await press('Put into stasis');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/stasis', { campaign_id: A, gear: 'tank', treater_id: 'n2', skill_level: 4 });
  expect(container.querySelector('[role="alert"]')!.textContent).toBe(STASIS_ERRORS.ALREADY);
});

it('takes the character out, refuels and mends', async () => {
  await panel({ stasis: STAY, stasis_gear: [{ ...PUMP, occupied: true }, { ...TANK, broken: true }] });
  expect(container.textContent).toContain('In stasis: Chill Case, HP 9/9, 1 day left');
  api.post.mockResolvedValue({ patient: 'V', device: 'Chill Case', charges: 2 });
  await press('Take V out of stasis');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/stasis/end', { campaign_id: A });
  await press('Refuel the Chill Case');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/stasis/refuel', { campaign_id: A, item_id: 'p', charges: 1 });
  expect(useCombatStore.getState().last?.text).toBe('Chill Case refueled for 40eb: 2 charges.');
  await press('Chill Vat works again');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/stasis/mend', { campaign_id: A, item_id: 't' });
  await panel({ stasis: STAY }, true);
  expect(button('Refuel the Chill Case').disabled).toBe(true);
});

it('no Death Save is asked for while the character is in stasis', async () => {
  const save = (stasis: object | null) => show(createElement(DeathSave, { campaignId: A, status: status({ stasis, unconscious: stasis !== null }), onDone: async () => undefined }));
  await save(null);
  expect(container.textContent).toContain('DEATH SAVE REQUIRED');
  await save(STAY);
  expect(container.textContent).toContain('IN STASIS');
  expect(container.textContent).not.toContain('DEATH SAVE');
  expect(container.textContent).not.toContain('A minute has passed');
});

it('which devices can be used, and which numbers are asked for', () => {
  expect(deviceChoices([{ ...PUMP, charges: 0 }, { ...TANK, occupied: true }, { ...TANK, broken: true }], true).map((d) => [d.label, d.off])).toEqual([
    ['Chill Case', 'No charge left'], ['Chill Vat', 'In use'], ['Chill Vat', 'Broken'], ['Their own Cryopump', undefined], ['Their own Cryotank', undefined]]);
  expect([stasisAsk('pump', { stats: {}, skills: {} }), stasisAsk('tank', { stats: { TECH: 5 }, skills: { 'Medical Tech': 2 } }), stasisAsk('tank', { stats: {}, skills: { 'Medical Tech': 0 } })])
    .toEqual([{ tech: false, level: false }, { tech: false, level: false }, { tech: true, level: true }]);
  expect(stasisProblem({ tech: true, level: true }, { tech: '21', level: '' }, 4)).toContain('TECH');
  expect(stasisProblem({ tech: true, level: true }, { tech: '6', level: '5' }, 4)).toContain('1 to 4');
  expect(stasisProblem({ tech: true, level: true }, { tech: '6', level: '5' }, null)).toBeNull();
  expect(conditionLine({ grapple: null, prone: false, unconscious: true, can_move: true, shield: null, stasis: STAY } as never, () => '?')).toBe('In stasis: Chill Case, HP 9/9, 1 day left');
});
