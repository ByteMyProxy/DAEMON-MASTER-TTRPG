// @vitest-environment jsdom
// #610: a worn Linear Frame on the Gear tab and in the BODY of the Overview. Invented data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement, type FunctionComponent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GearTab } from '@/components/character/tabs/GearTab';
import { OverviewTab } from '@/components/character/tabs/OverviewTab';
import { DiceTrayPanel } from '@/components/layout/DiceTrayPanel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { apiClient } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { FRAME_ERRORS, frameLine } from '@shared/data/linearFrame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cw = (name: string, more: object) => ({ name, type: 'neuralware', cost: 10, install: 'clinic', humanity_loss: '0', availability: 'premium', description: '[EXAMPLE]', ...more });
const row = (id: string, category: string, name: string, equipped: 0 | 1) => ({
  id, character_id: 'c', item_key: `${category}:${name.toLowerCase()}`, item_name: name, item_category: category, item_data: '{}',
  quantity: 1, purchase_price: 10, acquired_at: '2026-01-01T00:00:00Z', equipped, slot: null,
});
const LINK = row('n', 'cyberware', 'Neural Link', 1);
const PLUGS = row('p', 'cyberware', 'Interface Plugs', 1);
const SUIT = row('s', 'gear', 'Tin Suit', 1);
const character = {
  name: '[EXAMPLE] Vex', role: 'Solo', humanity: 60, cyberware: [], ip: 0, skills: [], gear: [], weapons: [], hp: { current: 35, max: 35 },
  stats: { INT: 4, REF: 4, DEX: 4, TECH: 4, COOL: 4, WILL: 4, LUCK: 4, MOVE: 4, BODY: 5, EMP: 6 },
};
const view = (working: boolean) => ({ id: 's', name: 'Tin Suit', body: 11, plugs: 1, working, ...(working ? {} : { problem: FRAME_ERRORS.PLUGS_IN_USE }) });

let container: HTMLElement;
let root: Root;
const show = async (tab: unknown, ...items: object[]) => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items, balance: 0 } as never);
  useInventoryStore.setState({ items, characterId: 'c', fetchInventory: async () => {} } as never);
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(tab as FunctionComponent<object>, { character, characterId: 'c' }))); });
  return container.textContent!;
};
beforeEach(() => {
  setCatalogSnapshot({
    cyberware: [cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Interface Plugs', { requires: 'Neural Link' })],
    gear: [{ name: 'Tin Suit', category: 'Tools', cost: 50, availability: 'premium', description: "[EXAMPLE] User increases their BODY to 11 while plugged into the frame. This cannot increase the user's BODY to 12 or higher. This increase in BODY does not increase the user's HP or change their Death Save. Requires 1 installation of Interface Plugs to operate." }],
  } as never);
  useCatalogStore.setState({ status: 'ready', snapshotVersion: 'frames-1' } as never);
  useCombatStore.setState({ status: null } as never);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); useCombatStore.setState({ status: null } as never); vi.restoreAllMocks(); });

it('the Gear tab says what a worn frame does, or why it does nothing', async () => {
  expect(await show(GearTab, LINK, PLUGS, SUIT)).toContain(frameLine(view(true)));
  expect(await show(GearTab, LINK, SUIT)).toContain(FRAME_ERRORS.NO_PLUGS);
  expect(await show(GearTab, LINK, PLUGS, { ...SUIT, equipped: 0 })).not.toContain(frameLine(view(true)));
});

it('the combat status knows of a run, and counts only for its own character', async () => {
  useCombatStore.setState({ status: { inventory_character_id: 'c', frame: view(false) } } as never);
  expect(await show(GearTab, LINK, PLUGS, SUIT)).toContain(FRAME_ERRORS.PLUGS_IN_USE);
  await act(async () => { useCombatStore.setState({ status: { inventory_character_id: 'somebody', frame: view(false) } } as never); });
  expect(container.textContent).toContain(frameLine(view(true)));
});

it('the Overview shows BODY with the frame, and the own one next to it', async () => {
  expect(await show(OverviewTab, LINK, PLUGS, SUIT)).toMatch(/11\s*\(base 5\)/);
  expect(await show(OverviewTab, LINK, SUIT)).not.toContain('(base 5)');
});

it('the Dice Tray reads the rows again, and takes the word of the combat status that no frame is worn', async () => {
  setCatalogSnapshot({
    skills: [{ name: '[EXAMPLE] Lifting', stat: 'BODY', category: 'body', description: '[EXAMPLE]' }],
    cyberware: [cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Interface Plugs', { requires: 'Neural Link' })],
    gear: [{ name: 'Tin Suit', category: 'Tools', cost: 50, availability: 'premium', description: "[EXAMPLE] User increases their BODY to 11 while plugged into the frame. This increase in BODY does not increase the user's HP or change their Death Save. Requires 1 installation of Interface Plugs to operate." }],
  } as never);
  let items: object[] = [LINK, PLUGS, SUIT];
  vi.spyOn(apiClient, 'get').mockImplementation((async (url: string) => (url.startsWith('/api/game/character/')
    ? { character: { ...character, skills: [{ name: '[EXAMPLE] Lifting', level: 2, stat: 'BODY' }] }, campaign_character_id: 'c' } : { items })) as never);
  useCampaignStore.setState({ activeCampaign: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } as never });
  await act(async () => { root.render(createElement(DiceTrayPanel)); });
  await act(async () => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  const option = () => [...container.querySelectorAll('option')].find((o) => o.textContent!.includes('Lifting'))!.textContent;
  expect(option()).toContain('BODY: 11');
  await act(async () => { useCombatStore.setState({ status: { inventory_character_id: 'c', frame: null } } as never); }); // the rows still say that it is worn
  expect(option()).toContain('BODY: 5');
  await act(async () => { useCombatStore.setState({ status: null } as never); });
  expect(option()).toContain('BODY: 11');
  items = [LINK, PLUGS, { ...SUIT, equipped: 0 }];
  await act(async () => { useInventoryStore.setState((s) => ({ changes: s.changes + 1 })); });
  expect(option()).toContain('BODY: 5');
  await act(async () => { useCampaignStore.setState({ activeCampaign: null }); });
});
