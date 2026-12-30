// @vitest-environment jsdom
// #539: the form for poisons and drugs. Invented [EXAMPLE] data; network calls are stubs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { DOSE_ERRORS } from '@shared/combat/doses';
import { DoseForm } from './Doses';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const A = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
let container: HTMLElement; let root: Root;
const show = (el: ReactElement) => act(async () => { root.render(el); });
const press = (label: string) => act(async () => { [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)!.click(); });

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockRejectedValue(new Error('[EXAMPLE] not here'));
  useCombatStore.setState({ encounter: null, last: null } as never);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => { act(() => { root.unmount(); }); container.remove(); });

it('sends what somebody gets, shows the check, and ends a drug', async () => {
  api.post.mockResolvedValueOnce({ combatant_id: 'g', name: 'Guard', kind: 'poison', intensity: 'mild', check: { total: 5, dv: 9, passed: false }, damage: 3, hp_after: 7 });
  await show(createElement(DoseForm, { campaignId: A, name: 'Guard', combatantId: 'g', drugged: [{ intensity: 'strong', effect: '[EXAMPLE] Tells secrets' }] }));
  await press('Has to resist it');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/dose', { campaign_id: A, combatant_id: 'g', kind: 'poison', intensity: 'mild' });
  expect(useCombatStore.getState().last?.text).toBe('Guard gets a mild poison: Resist Torture/Drugs 5 vs DV 9, not resisted. 3 straight to HP, HP 7.');
  api.post.mockResolvedValueOnce({ combatant_id: 'g', name: 'Guard', ended: [{ intensity: 'strong', effect: '[EXAMPLE] Tells secrets' }] });
  expect(container.textContent).toContain('Drugged: [EXAMPLE] Tells secrets');
  await press('[EXAMPLE] Tells secrets: worn off');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/dose/end', { campaign_id: A, combatant_id: 'g', intensity: 'strong' });
});

it('outside a fight it is the character; a refusal is shown', async () => {
  await show(createElement(DoseForm, { campaignId: A, name: 'V' }));
  api.post.mockRejectedValueOnce(new ApiError(409, DOSE_ERRORS.NO_DATA));
  await press('Has to resist it');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/dose', { campaign_id: A, kind: 'poison', intensity: 'mild' });
  expect(container.querySelector('[role="alert"]')!.textContent).toBe(DOSE_ERRORS.NO_DATA);
});
