// @vitest-environment jsdom
// #588: the vehicles on the Repair tab. Invented [EXAMPLE] data; the API is a stub.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import type { CombatStatus } from '@shared/types/combat';
import { VehiclePanel } from './VehiclePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const post = apiClient.post as unknown as ReturnType<typeof vi.fn>;
const refreshFight = vi.fn(async () => undefined);
const setLastResult = vi.fn();
const fetchInventory = vi.fn(async () => undefined);
let container: HTMLElement;
let root: Root;
const bike = (over: object = {}) => ({ inventory_id: 'v', name: 'Scrap Bike', sdp: { current: 8, max: 12 }, sp: { current: 0, max: 0 }, damage: 'minor', destroyed: false, ...over });
const render = (vehicles: object[]) => act(async () => { root.render(createElement(VehiclePanel, { campaignId: 'a', status: { vehicles, inventory_character_id: 'c' } as unknown as CombatStatus })); });
const button = () => container.querySelector<HTMLButtonElement>('[aria-label="Damage Scrap Bike"]')!;
const lose = (value: string) => act(async () => {
  const input = container.querySelector<HTMLInputElement>('[aria-label="SDP Scrap Bike loses"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  vi.clearAllMocks();
  useCombatStore.setState({ refreshFight, setLastResult } as never);
  useInventoryStore.setState({ characterId: 'c', fetchInventory } as never);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it('nothing without a vehicle; a Destroyed one says what that means and takes no more', async () => {
  await render([]);
  expect(container.textContent).toBe('');
  await render([bike({ sdp: { current: 0, max: 12 }, damage: 'destroyed', destroyed: true })]);
  expect(container.textContent).toContain('SDP 0/12, Destroyed: cannot move, no cover');
  await lose('3');
  expect(button().disabled).toBe(true);
});

it('sends the loss, says what it did, and reads the fight and the sheet again', async () => {
  post.mockResolvedValue({ inventory_id: 'v', name: 'Scrap Bike', before: 8, after: 5, max: 12, damage: 'major', destroyed: false, repair_ended: false });
  await render([bike()]);
  await lose('x');
  await act(async () => button().click());
  expect(post).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')!.textContent).toContain('1 to 1000');
  await lose('3');
  await act(async () => button().click());
  expect(post).toHaveBeenCalledWith('/api/game/vehicle-damage', { campaign_id: 'a', inventory_id: 'v', amount: 3 });
  const text = 'Scrap Bike loses 3 SDP: 5/12 left, Major Damage.';
  expect(container.querySelector('[role="status"]')!.textContent).toBe(text);
  expect(setLastResult.mock.calls[0].slice(0, 3)).toEqual([null, text, 'a']);
  expect(refreshFight).toHaveBeenCalledWith('a');
  expect(fetchInventory).toHaveBeenCalled();
});

it('#593: a window instead of the vehicle, also of a wreck', async () => {
  post.mockResolvedValue({ vehicle: 'your Scrap Bike', window: 2, hp_before: 9, hp_after: 6, max: 9 });
  await render([bike({ sdp: { current: 0, max: 12 }, damage: 'destroyed', destroyed: true, seats: 3, glass: { item: 'g', max: 9, lost: { 3: 4 } } })]);
  expect(container.textContent).toContain('Bulletproof glass, HP 9 per window (window 3: 5/9)');
  const s = container.querySelector('select')!;
  expect(s.options).toHaveLength(4);
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(s, '2'); s.dispatchEvent(new Event('change', { bubbles: true })); });
  await lose('3');
  await act(async () => button().click());
  expect(post).toHaveBeenCalledWith('/api/game/vehicle-damage', { campaign_id: 'a', inventory_id: 'v', amount: 3, window: 2 });
  expect(container.querySelector('[role="status"]')!.textContent).toBe('The bulletproof glass of your Scrap Bike (window 2) holds, HP 6/9.');
});
