// @vitest-environment jsdom
// #595: the cards of somebody who drives, NOS and the spike strip, and a ram with a plow. Invented [EXAMPLE] data.
import { act, createElement, type FunctionComponent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CombatantView, EncounterView } from '@shared/types/combat';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<object>()), apiClient: api }));
vi.mock('./ActionFrame', async () => {
  const { createElement: h } = await import('react');
  return { ActionBar: ({ children }: { children: unknown }) => h('div', null, children as never), GoButton: ({ label, why, onClick }: { label: string; why: string; onClick: () => void }) => h('button', { disabled: why !== '', title: why, onClick }, label) };
});
import { NosAction, SpikeAction } from './DrivingUpgrades';
import { RamAction } from './RamAction';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const row = (id: string, more: object = {}) => ({ id, name: `[EXAMPLE] ${id}`, kind: 'npc', defeated: false, defense_spot: null, unconscious: false, grapple: null, shield: null, critical_injuries: [], stats: { DEX: 6 }, hp: { current: 9, max: 9 }, ...more }) as unknown as CombatantView;
const ride = (id: string, more: object = {}) => row(id, { defense_spot: '', vehicle: { moving: true, ...more } });
const ann = row('ann', { aboard: 'car', driving: { item: 'item', name: 'Car', move: 9 } });
const car = (more: object = {}) => ride('car', { item: 'item', kit: { plow: { extra: '2d4' }, nos: { left: 1, total: 1 }, strips: { left: 1, total: 1, dv: 15 } }, ...more });
const others = [ride('b'), row('bo', { driving: { item: 'b', name: 'B', move: 9 } }), ride('c'), row('cy', { driving: { item: 'c', name: 'C', move: 9 } }), ride('parked', { moving: undefined })];
let [container, root]: [HTMLElement, Root] = [null!, null!];
let text = '';
const show = (what: FunctionComponent<never>, more: object = {}, own = car()) => act(async () => {
  root.render(createElement(what as FunctionComponent<object>, {
    campaignId: 'c', encounter: { id: 'e', round: 2, active_combatant_id: 'ann', ambush: null, combatants: [ann, own, ...others] } as unknown as EncounterView, status: null, actor: ann, out: '', gm: '', used: '', busy: false,
    run: async (work: () => Promise<{ text: string }>) => { text = (await work()).text; }, ...more,
  }));
});
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;
const click = (label: string) => act(async () => { button(label).click(); });
const boxes = () => [...container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
beforeEach(() => { vi.clearAllMocks(); container = document.body.appendChild(document.createElement('div')); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

it('NOS: what it does, and why it cannot be used', async () => {
  await show(NosAction as never);
  expect(container.textContent).toContain('A ram with the plow in this Turn does 2d4 more damage.');
  await click('Use NOS (Action)');
  expect(api.post).toHaveBeenCalledWith('/api/game/encounter/c/combatants/ann/nos', {});
  expect(text).toBe('[EXAMPLE] ann uses NOS in Car: one more Move Action in this Turn');
  await show(NosAction as never, { card: { problem: 'Used today' } });
  expect(button('Use NOS (Action)').title).toBe('Used today.');
});

it('the strip: everybody who can follow is ticked, and nobody else is asked', async () => {
  api.post.mockResolvedValue({ driver: 'Ann', vehicle: 'Car', skill: 'Cart Steering', dv: 15, left: 0, targets: [{ id: 'c', name: 'C', driver: 'Cy', check: { total: 9, passed: false }, rolled: 7, left: 2 }] });
  await show(SpikeAction as never);
  expect([...container.querySelectorAll('fieldset label')].map((l) => l.textContent)).toEqual(['[EXAMPLE] b', '[EXAMPLE] c']);
  await act(async () => { boxes()[0].click(); });
  await click('Lay a spike strip (Action)');
  expect(api.post).toHaveBeenCalledWith('/api/game/spike-strip', { campaign_id: 'c', combatant_id: 'ann', targets: ['c'] });
  expect(text).toBe('Ann lays a spike strip behind Car (0 left): 1 of 1 vehicle drives over it. Cart Steering vs DV 15. Cy in C: 9, 7 damage to the weak point, SDP 2.');
  await act(async () => { boxes()[1].click(); });
  expect(button('Lay a spike strip (Action)').title).toBe('Choose who follows closely.');
});

it('a ram: with its front unless somebody says otherwise, asked only with a plow', async () => {
  api.post.mockResolvedValue({ vehicle: { id: 'car', name: 'Car' }, target: { id: 'zed', name: 'Zed', kind: 'person' }, hits: [], rolled: 9, plow: true, goes_on: true });
  const zed = row('zed', { stats: {} });
  await show(RamAction as never, { target: zed }, car({ boosted: { round: 2, by: 'ann' } }));
  expect(container.textContent).toContain('With its front: the plow spares [EXAMPLE] car and everybody in it, and NOS adds 2d4 damage');
  await click('Ram [EXAMPLE] zed');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/ram', { campaign_id: 'c', vehicle_id: 'car', target_id: 'zed', front: true });
  await act(async () => { boxes()[0].click(); });
  await click('Ram [EXAMPLE] zed');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/ram', { campaign_id: 'c', vehicle_id: 'car', target_id: 'zed' });
  await show(RamAction as never, { target: zed }, car({ kit: undefined }));
  expect(boxes()).toHaveLength(0);
});
