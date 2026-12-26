// @vitest-environment jsdom
// #557: the sheet of a character the GM plays. Invented [EXAMPLE] rows under the structural names.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(async () => ({})), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CharacterSheet } from './CharacterSheet';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_MEDICAL } from '@shared/data/__fixtures__/syntheticCatalog';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import { useInventoryStore } from '@/state/inventoryStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const row = (id: string, name: string, category: string, equipped: 0 | 1 = 0) => ({
  id, character_id: 'c', item_key: `${category}:${name.toLowerCase()}`, item_name: name, item_category: category, item_data: '{}',
  quantity: 1, purchase_price: 50, acquired_at: '2026-01-01T00:00:01Z', equipped, slot: null,
});

describe('CharacterSheet: who plays the character', () => {
  let container: HTMLElement;
  let root: Root;
  beforeEach(() => {
    setCatalogSnapshot({
      'medical-services': SYN_MEDICAL,
      cyberware: [{ name: '[EXAMPLE] Lung', type: 'internal', cost: 100, install: 'clinic', humanity_loss: '7 (2d6)', availability: 'premium', description: 'Invented.' }],
    } as never);
    useInventoryStore.setState({ items: [row('w', '[EXAMPLE] Club', 'weapons'), row('l', '[EXAMPLE] Lung', 'cyberware')], balance: 5000, fetchInventory: async () => {} } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => { act(() => { root.unmount(); }); container.remove(); setCatalogSnapshot({}); });
  const show = async (tab: string, humanity: number, more: object = {}, campaignId: string | undefined = CAMPAIGN) => {
    const character = { name: '[EXAMPLE] Vex', role: 'Solo', humanity, cyberware: [], gear: [], skills: [], stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 }, hp: { current: 40, max: 40 }, ...more };
    await act(async () => { root.render(createElement(CharacterSheet, { key: `${tab}${humanity}`, character, characterId: 'c', campaignId, defaultTab: tab } as never)); });
  };
  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text || b.title === text || b.getAttribute('aria-label') === text)!;

  it('the GM: installing, equipping and Bodysculpting are off; therapy and sale stay', async () => {
    await show('cyberware', -4);
    expect(container.querySelector('[role="status"]')!.textContent).toContain(CONTROL_ERRORS.GM);
    expect(button('Install').disabled).toBe(true);
    expect(button('Start Standard Bodysculpting').disabled).toBe(true);
    expect(button('Start therapy: Standard Humanity Loss').disabled).toBe(false);
    expect(button('Sell').disabled).toBe(false);
    await show('gear', 0, { gm_controlled: true });
    expect(button('Equip').disabled).toBe(true);
  });
  it.each([[0, CAMPAIGN], [-4, undefined]])('the player: Humanity %i, campaign %s', async (humanity, campaign) => {
    // the default parameter would turn undefined into the campaign
    const character = { name: '[EXAMPLE] Vex', role: 'Solo', humanity, cyberware: [], gear: [], skills: [], stats: { EMP: 6, BODY: 6, WILL: 5 }, hp: { current: 40, max: 40 } };
    await act(async () => { root.render(createElement(CharacterSheet, { character, characterId: 'c', campaignId: campaign, defaultTab: 'gear' } as never)); });
    expect(container.textContent).not.toContain(CONTROL_ERRORS.GM);
    expect(button('Equip').disabled).toBe(false);
  });
});
