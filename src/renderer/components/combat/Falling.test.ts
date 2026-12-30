// @vitest-environment jsdom
// #538: the fall form and the exposure switch. Invented [EXAMPLE] data; network calls are stubs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { passedText } from '@/lib/livingText';
import { restState } from '@/pages/combatHelpers';
import { useCombatStore } from '@/state/combatStore';
import { FALL_ERRORS } from '@shared/combat/falling';
import { ExposureSwitch, FallForm } from './Falling';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const A = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
let container: HTMLElement; let root: Root;
const show = (el: ReactElement) => act(async () => { root.render(el); });
const type = (value: string) => act(async () => {
  const field = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const tick = (label: string) => act(async () => { document.getElementById([...container.querySelectorAll('label')].find((l) => l.textContent!.startsWith(label))!.htmlFor)!.click(); });
const labels = () => [...container.querySelectorAll('label')].map((l) => l.textContent);
const press = () => act(async () => { container.querySelector<HTMLButtonElement>('button:not([role])')!.click(); });

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockRejectedValue(new Error('[EXAMPLE] not here'));
  api.post.mockResolvedValue({ combatant_id: null, name: '[EXAMPLE] V', distance: 12, landing: 'short' });
  useCombatStore.setState({ encounter: null, last: null } as never);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => { act(() => { root.unmount(); }); container.remove(); });

it('sends the distance and what helps, and shows what happened', async () => {
  await show(createElement(FallForm, { campaignId: A, name: 'V' }));
  expect(labels()).not.toContain('Has two Cyberlegs'); // the app knows the character's own
  await press();
  expect([api.post.mock.calls.length, container.textContent]).toEqual([0, expect.stringContaining(FALL_ERRORS.DISTANCE)]);
  await type('12');
  await tick('An edge');
  await tick('A line');
  await press();
  expect(api.post).toHaveBeenCalledWith('/api/game/fall', { campaign_id: A, distance: 12, edge: true, grapple: true });
  expect(useCombatStore.getState().last?.text).toBe('[EXAMPLE] V falls 12 m/yds. Too short to hurt.');
});

it('an NPC: by id, with the Cyberlegs the table knows of; a deadly fall needs no distance; a refusal is shown', async () => {
  await show(createElement(FallForm, { campaignId: A, name: 'Guard', combatantId: 'g', npc: true }));
  await tick('Has two');
  await tick('From a height');
  api.post.mockRejectedValueOnce(new ApiError(409, FALL_ERRORS.STAT));
  await press();
  expect(api.post).toHaveBeenCalledWith('/api/game/fall', { campaign_id: A, combatant_id: 'g', fatal: true, cyberlegs: true });
  expect(container.querySelector('[role="alert"]')!.textContent).toBe(FALL_ERRORS.STAT);
});

it('exposure is switched on and off, and says what a rest does', async () => {
  await show(createElement(ExposureSwitch, { campaignId: A, exposed: null }));
  await press();
  expect(api.post).toHaveBeenLastCalledWith('/api/game/exposure', { campaign_id: A, on: true });
  const exposed = { count: 1, sides: 6, hours: 0 };
  await show(createElement(ExposureSwitch, { campaignId: A, exposed }));
  expect(container.textContent).toContain('1d6 HP at the end of each day');
  await press();
  expect(api.post).toHaveBeenLastCalledWith('/api/game/exposure', { campaign_id: A, on: false });
  const status = { hp: { current: 5, max: 40 }, stabilized: true, dead: null, exposed };
  expect(restState(status as never)?.label).toBe('Exposed');
  expect(restState({ ...status, exposed: null } as never)?.label).toBe('Stabilized');
  expect(passedText({ date: '2045-01-02', living: [], stopped: true, exposure: { days: 1, damage: 5, hp_after: 0 } })).toContain('Exposure: 5 HP lost in a day, HP 0.');
});
