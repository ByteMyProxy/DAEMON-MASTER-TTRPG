// @vitest-environment jsdom
// #554: the places on a mount and an array's slots on the Cyberware tab. Invented [EXAMPLE] rows under the structural names.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CyberwareTab } from './CyberwareTab';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { MOUNT_ERRORS } from '@shared/data/cyberwareMounts';
import { useInventoryStore } from '@/state/inventoryStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cw = (name: string, more: object = {}) =>
  ({ name, type: 'neuralware', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)', availability: 'premium', description: '[EXAMPLE] Invented.', ...more });
const CATALOG = [
  cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm' }),
  cw('Quick Change Mount', { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1 }),
  cw('Cyberaudio Suite', { type: 'cyberaudio', foundational: true, slots_provided: 1 }),
  cw('[EXAMPLE] Tuner', { type: 'cyberaudio', requires: 'Cyberaudio Suite' }),
  cw('[EXAMPLE] Arm Mount', { type: 'borgware', description: '[EXAMPLE] The wearer can mount 2 Cyberarms below the others.' }),
  cw('[EXAMPLE] Array', { type: 'borgware', requires: 'Cyberaudio Suite', description: '[EXAMPLE] Whoever wears it can install 5 additional Cyberaudio Options, and it does not take up a Cyberaudio Option Slot.' }),
];
const character = {
  name: '[EXAMPLE] Vex', role: 'Solo', humanity: 40, cyberware: [],
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
} as unknown as CyberpunkCharacter;
const row = (id: string, name: string, slot: 'left' | 'right' | 'lower-left' | null | 'off', data: object = {}, category = 'cyberware') => ({
  id, character_id: 'c', item_key: `${category}:${name.toLowerCase()}`, item_name: name, item_category: category, item_data: JSON.stringify(data),
  quantity: 1, purchase_price: null, acquired_at: `2026-01-01T00:00:0${id.length}Z`, equipped: slot === 'off' ? 0 : 1, slot: slot === 'off' ? null : slot,
});

describe('CyberwareTab: mounts', () => {
  let container: HTMLElement;
  let root: Root;
  const install = vi.fn();
  const uninstall = vi.fn(async () => {});
  const hlRoll = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ cyberware: CATALOG } as never);
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => { act(() => { root.unmount(); }); setCatalogSnapshot({}); });

  const show = async (...items: ReturnType<typeof row>[]) => {
    useInventoryStore.setState({
      items, balance: 5000, fetchInventory: async () => {}, installCyberware: install, uninstallCyberware: uninstall, hlRoll,
    } as never);
    await act(async () => { root.render(createElement(CyberwareTab, { character, characterId: 'c' })); });
  };
  const button = (label: string) => [...container.querySelectorAll('button')].filter((b) => b.textContent === label);

  it('a spare arm has buttons for left and right only, until there is a mount', async () => {
    await show(row('a', 'Cyberarm', 'left'), row('x', 'Cyberarm', 'off'));
    expect(['Install L', 'Install R', 'Install lower left'].map((l) => button(l).length)).toEqual([1, 1, 0]);
    await show(row('m', '[EXAMPLE] Arm Mount', null), row('a', 'Cyberarm', 'left'), row('ll', 'Cyberarm', 'lower-left'), row('x', 'Cyberarm', 'off'));
    expect(['Install L', 'Install R', 'Install lower left', 'Install lower right'].map((l) => button(l)[0].disabled)).toEqual([true, false, true, false]);
    expect(container.textContent).toContain('Cyberarm (lower left)');
    hlRoll.mockResolvedValue({ needs_choice: false, average: 7 });
    await act(async () => { button('Install lower right')[0].click(); });
    expect(JSON.stringify([...hlRoll.mock.calls, ...install.mock.calls])).toContain('"lower-right"');
  });

  it('a mount in use cannot be uninstalled, and says why', async () => {
    await show(row('m', '[EXAMPLE] Arm Mount', null), row('ll', 'Cyberarm', 'lower-left'));
    const blocked = button('Uninstall').filter((b) => b.disabled);
    expect(blocked.map((b) => b.title)).toEqual([MOUNT_ERRORS.IN_USE]);
  });

  it('a full suite still offers the array, and nothing else', async () => {
    await show(row('s', 'Cyberaudio Suite', null), row('t', '[EXAMPLE] Tuner', null), row('x', '[EXAMPLE] Array', 'off'));
    const open = [...container.querySelectorAll('button')].find((b) => /install/i.test(b.textContent ?? '') && /option|\+/i.test(b.textContent ?? ''));
    expect(open).toBeDefined();
    await act(async () => { open!.click(); });
    expect(button('Install').some((b) => !b.disabled)).toBe(true);
  });

  it('an arm on a destroyed mount says so', async () => {
    await show(row('m', '[EXAMPLE] Arm Mount', null, { destroyed: true }), row('ll', 'Cyberarm', 'lower-left'));
    expect(container.textContent).toContain('inactive: its mount does not work');
  });

  it('a loose arm whose mount is gone can only be taken apart', async () => {
    const loose_arm = { arm: 'a', side: 'lower-left' };
    await show(row('a', 'Cyberarm', 'off', { loose_arm }), row('mm', 'Quick Change Mount', 'off', { loose_arm }));
    expect(button('Put on lower left (Action)')[0]).toMatchObject({ disabled: true, title: MOUNT_ERRORS.MISSING });
    expect(button('Take apart')[0].disabled).toBe(false);
  });
});
