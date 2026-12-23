// @vitest-environment jsdom
// #487: the Install button counts BODY with the implants already working, as the server does. Invented [EXAMPLE] rows.
import { it, expect, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { CyberwareTab } from './CyberwareTab';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { useInventoryStore } from '@/state/inventoryStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REACHES = 'This changes the HP and Death Save of the wearer.';
const CW = { type: 'borgware', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)', availability: 'premium' };
const container = document.createElement('div');
const root = createRoot(container);
afterEach(() => { act(() => { root.unmount(); }); setCatalogSnapshot({}); });

it('a frame that needs BODY 8 can be installed once the mesh works', async () => {
  setCatalogSnapshot({ cyberware: [
    { ...CW, name: '[EXAMPLE] Marrow Mesh', description: `Increases BODY by 2. ${REACHES}` },
    { ...CW, name: '[EXAMPLE] Frame Nine', description: `Increases BODY to 12. ${REACHES}`, requires: 'BODY 8' },
  ] } as never);
  const row = (id: string, name: string, equipped: 0 | 1, item_data = '{}') => ({
    id, character_id: 'c', item_key: `cyberware:${name.toLowerCase()}`, item_name: name, item_category: 'cyberware', item_data,
    quantity: 1, purchase_price: null, acquired_at: '2026-01-01T00:00:00Z', equipped, slot: null,
  });
  const character = {
    name: '[EXAMPLE] Vex', role: 'Solo', humanity: 40, cyberware: [],
    stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
  } as unknown as CyberpunkCharacter;
  const show = async (key: string, mesh: ReturnType<typeof row>) => {
    useInventoryStore.setState({
      items: [mesh, row('2', '[EXAMPLE] Frame Nine', 0)], balance: 5000, fetchInventory: async () => {},
    } as never);
    await act(async () => { root.render(createElement(CyberwareTab, { key, character, characterId: 'c' })); });
    return [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Install');
  };
  const working = await show('a', row('1', '[EXAMPLE] Marrow Mesh', 1));
  expect(working).toHaveLength(1);
  expect(working[0].disabled).toBe(false);
  const destroyed = await show('b', row('1', '[EXAMPLE] Marrow Mesh', 1, '{"destroyed":true}'));
  expect(destroyed).toHaveLength(1);
  expect(destroyed[0].disabled).toBe(true);
});
