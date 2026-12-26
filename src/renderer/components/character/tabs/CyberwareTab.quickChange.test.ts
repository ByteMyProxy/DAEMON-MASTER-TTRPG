// @vitest-environment jsdom
// #546: chips and a Cyberarm on a Quick Change Mount are changed with an Action, and a rolled Humanity Loss is the only one
// offered. Invented [EXAMPLE] rows under the structural names.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CyberwareTab } from './CyberwareTab';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { useInventoryStore } from '@/state/inventoryStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cw = (name: string, more: object = {}) =>
  ({ name, type: 'neuralware', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)', availability: 'premium', description: '[EXAMPLE] Invented.', ...more });
const CATALOG = [
  cw('Neural Link', { foundational: true, slots_provided: 5 }),
  cw('Chipware Socket', { requires: 'Neural Link', chipware_socket: true }),
  cw('[EXAMPLE] Chip', { requires: 'Chipware Socket' }),
  cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm' }),
  cw('Quick Change Mount', { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1 }),
  cw('[EXAMPLE] Gadget', { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1 }),
];
const character = {
  name: '[EXAMPLE] Vex', role: 'Solo', humanity: 40, cyberware: [],
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
} as unknown as CyberpunkCharacter;
const row = (id: string, name: string, slot: 'left' | null | 'off', data: object = {}, category = 'cyberware') => ({
  id, character_id: 'c', item_key: `${category}:${name.toLowerCase()}`, item_name: name, item_category: category, item_data: JSON.stringify(data),
  quantity: 1, purchase_price: null, acquired_at: `2026-01-01T00:00:0${id.length}Z`, equipped: slot === 'off' ? 0 : 1, slot: slot === 'off' ? null : slot,
});

describe('CyberwareTab: changed with an Action', () => {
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
  const click = async (label: string) => { expect(button(label), label).toHaveLength(1); await act(async () => { button(label)[0].click(); }); };

  it('an arm with a Mount comes off whole, without a warning about its options', async () => {
    await show(row('a', 'Cyberarm', 'left'), row('mm', 'Quick Change Mount', 'left'), row('ggg', '[EXAMPLE] Gadget', 'left'));
    await click('Take off (Action)');
    expect(uninstall).toHaveBeenCalledWith('c', 'a');
  });

  it('an arm without one is an ordinary uninstall that asks first', async () => {
    await show(row('a', 'Cyberarm', 'left'), row('ggg', '[EXAMPLE] Gadget', 'left'));
    expect(button('Take off (Action)')).toEqual([]);
    await act(async () => { button('Uninstall')[0].click(); });
    expect(uninstall).not.toHaveBeenCalled();
  });

  it('a loose arm: put on its side, or taken apart after a question; its pieces have no buttons', async () => {
    const loose_arm = { arm: 'a', side: 'left' };
    hlRoll.mockResolvedValue({ needs_choice: false, average: 0 });
    install.mockResolvedValue({ installed: {}, humanity: { choice: 'fixed', total: 0 }, surgery: null, hours: 0 });
    await show(row('a', 'Cyberarm', 'off', { loose_arm }), row('mm', 'Quick Change Mount', 'off', { loose_arm }), row('ggg', '[EXAMPLE] Gadget', 'off', { loose_arm }),
      row('dddd', '[EXAMPLE] Deck', 'off', { loose_arm }, 'programs'));
    expect(button('Install')).toEqual([]);
    expect(container.textContent?.match(/In the Cyberarm that is off \(left\)/g)).toHaveLength(2);
    expect(button('Sell').map((b) => b.disabled)).toEqual([true]); // it holds a deck
    await click('Put on L (Action)');
    expect(install).toHaveBeenCalledWith('c', 'a', 'left', undefined, undefined);
    await click('Take apart');
    expect(container.textContent).toContain('The cyberdeck in the Cyberarm breaks for good');
    expect(uninstall).not.toHaveBeenCalled();
    await click('Confirm');
    expect(uninstall).toHaveBeenCalledWith('c', 'a');
  });

  it('a chip goes in and out with an Action', async () => {
    const base = [row('a', 'Neural Link', null), row('ss', 'Chipware Socket', null)];
    await show(...base, row('ccc', '[EXAMPLE] Chip', null));
    await click('Take out (Action)');
    expect(uninstall).toHaveBeenCalledWith('c', 'ccc');
    await show(...base, row('ccc', '[EXAMPLE] Chip', 'off'));
    await click('+Install OTHER option (1 free)');
    expect(button('Put in (Action)')).toHaveLength(1);
  });

  it('a new piece shows the roll and offers nothing but to take it', async () => {
    hlRoll.mockResolvedValue({ needs_choice: true, expr: '7 (2d6)', average: 7, dice: [5, 6], total: 11, expires_at: 'x' });
    install.mockResolvedValue({ installed: {}, humanity: { choice: 'roll', total: 11 }, surgery: null, hours: 4 });
    await show(row('a', 'Neural Link', 'off'));
    await click('Install');
    expect(container.textContent).toContain('Humanity Loss 7 (2d6): 5 + 6 = 11');
    expect(container.textContent).not.toMatch(/average/i);
    expect(install).not.toHaveBeenCalled();
    await click('Install (-11)');
    expect(install).toHaveBeenCalledWith('c', 'a', undefined, undefined, undefined);
  });
});
