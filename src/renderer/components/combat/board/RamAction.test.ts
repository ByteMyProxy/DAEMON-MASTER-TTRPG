// @vitest-environment jsdom
// #591: what a vehicle out of control hits, from its details. Invented [EXAMPLE] data.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CombatantView, EncounterView } from '@shared/types/combat';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), apiClient: api }));
import { pickOption } from '@/pages/__fixtures__/pickOption';
import { useCombatStore } from '@/state/combatStore';
import { OutOfControl } from './RamAction';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const row = (id: string, more: object = {}) => ({ id, name: `[EXAMPLE] ${id}`, kind: 'npc', defeated: false, defense_spot: null, unconscious: false, grapple: null, shield: null, critical_injuries: [], stats: { DEX: 6 }, hp: { current: 9, max: 9 }, ...more }) as unknown as CombatantView;
const van = row('van', { defense_spot: '', vehicle: { move: 9, moving: true } });
let [container, root]: [HTMLElement, Root] = [null!, null!];
const show = (more: object = {}, vehicle = van) => act(async () => {
  root.render(createElement(OutOfControl, { campaignId: 'c', vehicle, encounter: { id: 'e', round: 2, active_combatant_id: null, ambush: null, combatants: [vehicle, row('ann'), row('bo'), row('blank', { stats: {} }), row('cy', { aboard: 'van' })], ...more } as unknown as EncounterView }));
});
const click = (label: string) => act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === label)!.click(); });
const box = () => container.querySelector<HTMLButtonElement>('[role="checkbox"]');
beforeEach(() => {
  vi.clearAllMocks();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  useCombatStore.setState({ refreshFight: vi.fn(async () => undefined), setLastResult: vi.fn(), logFor: 'e' } as never);
  api.post.mockResolvedValue({ vehicle: { id: 'van', name: 'Van' }, lost_control: true, target: { id: 'bo', name: 'Bo', kind: 'person' }, hits: [], rolled: 13, goes_on: true });
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

it('no dodge said for one person does not hold for the next', async () => {
  await show();
  await pickOption(container, 'What [EXAMPLE] van hits', '[EXAMPLE] ann');
  await act(async () => { box()!.click(); });
  expect(box()!.getAttribute('aria-checked')).toBe('false');
  await pickOption(container, 'What [EXAMPLE] van hits', '[EXAMPLE] bo');
  await click('Hits it');
  expect(api.post).toHaveBeenCalledWith('/api/game/ram', { campaign_id: 'c', vehicle_id: 'van', target_id: 'bo', dodge: true, lost_control: true });
  expect(useCombatStore.getState().setLastResult).toHaveBeenCalledWith(null, expect.stringContaining('13 damage to both. The vehicle goes on.'), 'c', 'e');
});

it('who cannot dodge is not asked; its own people are no target', async () => {
  await show();
  await pickOption(container, 'What [EXAMPLE] van hits', '[EXAMPLE] blank');
  expect(box()).toBeNull();
  await expect(pickOption(container, 'What [EXAMPLE] van hits', '[EXAMPLE] cy')).rejects.toThrow('no option');
});

it('a vehicle that stands hits nothing', async () => {
  await show({}, row('van', { defense_spot: '', vehicle: { move: 9 } }));
  expect(container.textContent).toBe('');
});
