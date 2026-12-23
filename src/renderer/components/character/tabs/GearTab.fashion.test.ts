// @vitest-environment jsdom
// #481: fashion bought at creation shows on the Gear tab; the sell button shows what the whole row pays.
import { it, expect, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { GearTab } from './GearTab';
import { useInventoryStore } from '@/state/inventoryStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const container = document.createElement('div');
const root = createRoot(container);
afterEach(() => { act(() => { root.unmount(); }); });

it('lists a fashion row and prices a stack as a whole', async () => {
  const row = { character_id: 'c', item_data: '{}', acquired_at: '2026-01-01T00:00:00Z', equipped: 0, slot: null };
  useInventoryStore.setState({
    items: [
      { ...row, id: '1', item_key: 'fashion:[EXAMPLE] Coat', item_name: '[EXAMPLE] Coat', item_category: 'fashion', quantity: 1, purchase_price: null },
      { ...row, id: '2', item_key: 'gear:[EXAMPLE] Lamp', item_name: '[EXAMPLE] Lamp', item_category: 'gear', quantity: 3, purchase_price: 20 },
    ],
    fetchInventory: async () => {},
  } as never);
  const character = { name: '[EXAMPLE] Vex', role: 'Solo', gear: [], weapons: [], cyberware: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(GearTab, { character, characterId: 'c' })); });
  expect(container.textContent).toContain('[EXAMPLE] Coat');
  expect([...container.querySelectorAll('button')].map((b) => b.textContent)).toContain('60eb');
});
