// @vitest-environment jsdom
// #315: an untreated Critical Injury disables the install buttons of related cyberware, the foundation's picker included.
import { it, expect, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { CyberwareTab } from './CyberwareTab';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { useInventoryStore } from '@/state/inventoryStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CW = { type: 'cyberoptics', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)', availability: 'premium', description: 'x' };
const container = document.createElement('div');
const root = createRoot(container);
afterEach(() => { act(() => { root.unmount(); }); setCatalogSnapshot({}); });

it('says why, in the picker and on the foundation, until the injury is treated', async () => {
  setCatalogSnapshot({ cyberware: [
    { ...CW, name: 'Cybereye', foundational: true, slots_provided: 3 },
    { ...CW, name: '[EXAMPLE] Iris', requires: 'Cybereye' },
  ] } as never);
  const row = (id: string, name: string, equipped: 0 | 1, slot: string | null) => ({
    id, character_id: 'c', item_key: `cyberware:${name.toLowerCase()}`, item_name: name, item_category: 'cyberware', item_data: '{}',
    quantity: 1, purchase_price: null, acquired_at: `2026-01-01T00:00:0${id}Z`, equipped, slot,
  });
  useInventoryStore.setState({
    items: [row('1', 'Cybereye', 1, 'left'), row('2', 'Cybereye', 0, null), row('3', '[EXAMPLE] Iris', 0, null)],
    balance: 5000, fetchInventory: async () => {},
  } as never);
  const buttons = () => [...container.querySelectorAll('button')];
  const show = async (treated: boolean) => {
    const character = {
      name: '[EXAMPLE] Vex', role: 'Solo', humanity: 40, cyberware: [],
      stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
      critical_injuries: [{ name: 'Lost Eye', effect: 'x', body_part: 'head', treated }],
    } as unknown as CyberpunkCharacter;
    await act(async () => { root.render(createElement(CyberwareTab, { key: String(treated), character, characterId: 'c' })); });
    await act(async () => { buttons().find((b) => /free\)/.test(b.textContent ?? ''))!.click(); });
    return ['Install', 'Install R'].map((label) => buttons().find((b) => b.textContent === label)!);
  };
  for (const b of await show(false)) {
    expect(b.disabled).toBe(true);
    expect(b.title).toBe('Treat the Critical Injury first');
  }
  expect(container.textContent).toContain('Lost Eye: treat it before installing a Cybereye');
  for (const b of await show(true)) expect(b.disabled).toBe(false);
  expect(container.textContent).not.toContain('Lost Eye');
});
