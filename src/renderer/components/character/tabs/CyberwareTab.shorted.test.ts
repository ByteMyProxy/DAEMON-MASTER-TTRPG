// @vitest-environment jsdom
// #555: "Short out (EMP)" and "Works again" on the Cyberware tab. Invented [EXAMPLE] rows under the structural names.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CyberwareTab } from './CyberwareTab';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cw = (name: string, more: object = {}) =>
  ({ name, type: 'cyberlimbs', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)', availability: 'premium', description: '[EXAMPLE] Invented.', ...more });
const CATALOG = [cw('Cyberarm', { foundational: true, slots_provided: 4, limb_type: 'arm' }), cw('[EXAMPLE] Tool', { requires: 'Cyberarm', slot_cost: 1 }),
  cw('[EXAMPLE] Weave', { requires: 'Cyberarm', description: '[EXAMPLE] Cyberlimb and installed options cannot be made inoperable by EMP bursts.' })];
const character = {
  name: '[EXAMPLE] Vex', role: 'Solo', humanity: 40, cyberware: [],
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
} as unknown as CyberpunkCharacter;
const row = (id: string, name: string, slot: 'left' | 'off', data: object = {}) => ({
  id, character_id: 'c', item_key: `cyberware:${name.toLowerCase()}`, item_name: name, item_category: 'cyberware', item_data: JSON.stringify(data),
  quantity: 1, purchase_price: null, acquired_at: `2026-01-01T00:00:0${id.length}Z`, equipped: slot === 'off' ? 0 : 1, slot: slot === 'off' ? null : slot,
});
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';

describe('CyberwareTab: shorted out', () => {
  let container: HTMLElement;
  let root: Root;
  const setShorted = vi.fn(async () => {});
  const fetchStatus = vi.fn(async () => {});
  const changed = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ cyberware: CATALOG } as never);
    useCombatStore.setState({ fetchStatus } as never);
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => { act(() => { root.unmount(); }); setCatalogSnapshot({}); });

  const show = async (campaignId: string | undefined, ...items: ReturnType<typeof row>[]) => {
    useInventoryStore.setState({ items, balance: 5000, fetchInventory: async () => {}, setShorted } as never);
    await act(async () => { root.render(createElement(CyberwareTab, { character, characterId: 'c', campaignId, onCharacterChanged: changed } as never)); });
  };
  const button = (label: string) => [...container.querySelectorAll('button')].filter((b) => b.textContent === label);
  const click = (label: string) => act(async () => { button(label)[0].click(); });

  it('switches one piece, and the combat status and the sheet follow', async () => {
    await show(CAMPAIGN, row('a', 'Cyberarm', 'left'));
    await click('Short out (EMP)');
    expect(setShorted).toHaveBeenCalledWith('c', 'a', true);
    expect(fetchStatus).toHaveBeenCalledWith(CAMPAIGN);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('is shorted out');
  });
  it('a shorted arm says so, its option too, and it can be ended', async () => {
    await show(CAMPAIGN, row('a', 'Cyberarm', 'left', { shorted: {} }), row('bb', '[EXAMPLE] Tool', 'left'));
    expect(container.textContent).toContain('inactive: shorted out');
    expect(container.textContent).toContain('inactive: its foundation does not work');
    expect(button('Short out (EMP)')).toHaveLength(1); // the tool only
    await click('Works again');
    expect(setShorted).toHaveBeenCalledWith('c', 'a', false);
  });
  it('a shielded arm says so and has no switch, nor has what is in it (#559)', async () => {
    await show(CAMPAIGN, row('a', 'Cyberarm', 'left'), row('bb', '[EXAMPLE] Tool', 'left'), row('ccc', '[EXAMPLE] Weave', 'left'));
    expect(container.textContent!.split('EMP-shielded')).toHaveLength(2); // on the arm only
    expect(button('Short out (EMP)')).toHaveLength(0);
  });
  it('a piece out of the body keeps its badge and can still be ended', async () => {
    await show(CAMPAIGN, row('a', 'Cyberarm', 'off', { shorted: {} }));
    expect(container.textContent).toContain('Shorted out');
    expect([button('Short out (EMP)').length, button('Works again').length]).toEqual([0, 1]);
  });
  it('a destroyed piece, a medical-grade one and a Library character have no switch', async () => {
    await show(CAMPAIGN, row('a', 'Cyberarm', 'left', { destroyed: true }));
    expect(button('Short out (EMP)')).toHaveLength(0);
    await show(CAMPAIGN, row('a', 'Cyberarm', 'left', { medical_grade: true }));
    expect(button('Short out (EMP)')).toHaveLength(0);
    await show(undefined, row('a', 'Cyberarm', 'left'));
    expect(button('Short out (EMP)')).toHaveLength(0);
  });
});
