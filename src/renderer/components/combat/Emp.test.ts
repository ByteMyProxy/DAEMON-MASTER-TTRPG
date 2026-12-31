// @vitest-environment jsdom
// #601: the pieces an EMP puts out are picked in the fight or on the Gear tab, and what the rolls say of it. Invented data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()), apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
import { apiClient } from '@/lib/api';
import { empTargets } from '@/lib/emp';
import { shooterText, resistText, effectiveStatLine } from '@/pages/combatHelpers';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { SHORTED_ERRORS } from '@shared/data/cyberwareCondition';
import { EmpLine, EmpPicks } from './Emp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const row = (id: string, item_category: string, more: object = {}) => ({
  id, character_id: 'c', item_key: `${item_category}:${id}`, item_name: `[EXAMPLE] ${id}`, item_category, item_data: '{}', equipped: 0, slot: null, quantity: 1, purchase_price: null, acquired_at: '2026-01-01T00:00:00Z', ...more,
}) as InventoryItem;
const ROWS = [row('Radio', 'gear'), row('Vest', 'armor'), row('Leg', 'cyberware', { equipped: 1, slot: 'left' }), row('Spare', 'cyberware'), row('Gun', 'weapons', { item_data: '{"shorted":{}}' })];
const setShorted = vi.fn(async (): Promise<void> => {});
const refreshFight = vi.fn(async () => {});
let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.get).mockResolvedValue({ items: ROWS });
  useInventoryStore.setState({ setShorted } as never);
  useCombatStore.setState({ status: { inventory_character_id: 'c' }, statusFor: 'camp', refreshFight } as never);
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => { act(() => { root.unmount(); }); });
const press = (label: string) => act(async () => { [...container.querySelectorAll('button')].find((b) => b.textContent === label)!.click(); });

it('offers what works in the body first, then what is carried', () => {
  expect(empTargets(ROWS as never, () => undefined).map((p) => p.label)).toEqual(['[EXAMPLE] Leg (left)', '[EXAMPLE] Radio']);
});

it('a pick goes to the server, a refusal is shown, and the table can stop', async () => {
  const over = vi.fn();
  await act(async () => { root.render(createElement(EmpPicks, { campaignId: 'camp', characterId: 'c', text: 'EMP: 2 pieces still to pick', over })); });
  const select = container.querySelector('select')!;
  await act(async () => { select.value = 'Leg'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  setShorted.mockRejectedValueOnce(new Error(SHORTED_ERRORS.SHIELDED));
  await press('Out of order');
  expect(setShorted).toHaveBeenCalledWith('c', 'Leg', true);
  expect(container.querySelector('[role=alert]')!.textContent).toBe(SHORTED_ERRORS.SHIELDED);
  expect(refreshFight).toHaveBeenCalledWith('camp');
  await press('No more pieces');
  expect(over).toHaveBeenCalledOnce();
});

it('on the Gear tab one works again; nothing for armor, an implant or another campaign', async () => {
  const show = (item: InventoryItem) => act(async () => { root.render(createElement(EmpLine, { key: item.id, item })); });
  await show(ROWS[4]);
  await press('Works again');
  expect(setShorted).toHaveBeenLastCalledWith('c', 'Gun', false);
  await show(ROWS[0]);
  await press('Shorted out by an EMP');
  expect(setShorted).toHaveBeenLastCalledWith('c', 'Radio', true);
  for (const i of [1, 2]) { await show(ROWS[i]); expect(container.textContent).toBe(''); }
  await show({ ...ROWS[0], id: 'other', character_id: 'z' });
  expect(container.textContent).toBe('');
});

it('says what the rolls did', () => {
  const emp = { dv: 12, skill: 'Grit', disables: 2 };
  expect(resistText({ resist: emp, target_kind: 'npc' } as never)).toBe('Grit DV 12, or 2 pieces of cyberware or carried electronics out of order for a minute, the GM picks: the GM settles it');
  expect(resistText({ resist: { ...emp, total: 9, passed: false }, target_kind: 'npc' } as never)).toMatch(/^Grit: 9 vs DV 12 — 2 pieces/);
  expect(resistText({ resist: { dv: 12, skill: 'Grit', injury: 'Dull Ear', immune: true }, target_kind: 'player' } as never)).toBe('Protected against it: no Dull Ear');
  expect(resistText({ no_effect: true, target_kind: 'npc' } as never)).toBe('It does nothing to a Defense');
  const injury = 'Dull Ear';
  expect([undefined, { injury, protected: true as const }, { injury, open: true as const }, { injury, suffered: 'Dull Ear (left)', hp_after: 9 }, { injury, hp_after: 9 }, { injury, suffered: 'Dull Ear', hp_after: 9, stabilization_lost: true as const }].map(shooterText)).toEqual([
    null, 'The shooter is protected: no Dull Ear', 'The shooter suffers a Dull Ear unless they are protected: the GM settles it', 'The shooter is not protected: Dull Ear (left), HP 9', 'The shooter has a Dull Ear on both sides already', 'The shooter is not protected: Dull Ear, HP 9; no longer stabilized',
  ]);
});

it('MOVE names the leg that is out', () => {
  const legs_out = [{ name: 'Dismembered Leg', side: 'left', effect: '-6 to MOVE (minimum 1).', treated: false }];
  expect(effectiveStatLine({ effective_stats: { REF: 6, DEX: 6, MOVE: 1, EMP: 5 }, armor_penalty: 0, wound_state: null, wound_penalty: 0, critical_injuries: [], legs_out } as never, { MOVE: 7 })).toMatch(/MOVE 1 \(7, .*Dismembered Leg/);
});
