// @vitest-environment jsdom
// #553: an empty built-in gun is loaded in the Attack form. All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { AttackForm } from './CombatPage';
import { pickOption } from './__fixtures__/pickOption';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CombatantView, CombatStatus, EncounterView, InventoryWeaponStatus } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';

const combatant = (id: string, kind: 'player' | 'npc'): CombatantView => ({
  id, kind, name: `[EXAMPLE] ${kind}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6, BODY: 6 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, weapons: null,
  defeated: false, can_dodge: false, initiative: null, initiative_roll: null,
});
const encounter: EncounterView = {
  id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [],
  combatants: [combatant('44444444-4444-4444-8444-444444444444', 'player'), combatant('55555555-5555-4555-8555-555555555555', 'npc')],
};
const weapon = (over: Partial<InventoryWeaponStatus>): InventoryWeaponStatus => ({
  inventory_id: 'w', name: '[EXAMPLE] Spark Glove', skill: 'Handgun', kind: 'ranged', quality: 'standard',
  jammed: false, equipped: true, quantity: 1, ...over,
});

describe('AttackForm with a built-in gun (#553)', () => {
  let container: HTMLElement;
  let root: Root;
  const onAttacked = vi.fn(async () => undefined);
  const attack = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Attack ('))!;
  const show = (w: InventoryWeaponStatus, more: Partial<CombatStatus> = {}) => act(() => {
    root.render(createElement(AttackForm, {
      campaignId: CAMPAIGN,
      character: { name: 'V', role: 'Solo', stats: { BODY: 6 } } as unknown as CyberpunkCharacter,
      encounter, setLastResult: () => undefined, onAttacked,
      status: { inventory_character_id: 'c', weapons: [w], ...more } as unknown as CombatStatus,
    }));
  });
  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ 'range-table': SYN_RANGE_TABLE } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
  });

  it('offers the rounds that fit, loads the chosen one and reads again', async () => {
    show(weapon({ damage: '2d6', empty: true, loads: [{ item_id: 'a', name: 'Biting' }, { item_id: 'b', name: 'Itching' }] }));
    expect(attack().disabled).toBe(true);
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Round to load"]')!;
    act(() => { select.value = 'b'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    const load = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Load (Action)')!;
    vi.mocked(apiClient.post).mockResolvedValueOnce({ items: [] } as never).mockRejectedValueOnce(new Error('No Action left'));
    await act(async () => { load.click(); });
    expect(vi.mocked(apiClient.post).mock.calls).toEqual([['/api/inventory/c/cyberware/w/hold', { item_id: 'b' }]]);
    expect(onAttacked).toHaveBeenCalledTimes(1);
    await act(async () => { load.click(); });
    expect(container.textContent).toContain('No Action left');
  });

  it('says so when nothing fits; a loaded one attacks', async () => {
    show(weapon({ damage: '2d6', empty: true, loads: [] }));
    expect(container.textContent).toContain('you own no loose ammunition for it');
    show(weapon({ damage: '2d6', loaded: 'Biting' }));
    expect(container.textContent).not.toContain('Empty');
    await pickOption(container, 'attack-type-label', 'Pistol');
    await pickOption(container, 'attack-range-label', '0–9 m/yds');
    expect(attack().disabled).toBe(false);
  });

  it('#557: while the GM plays the character, neither the attack nor loading is the player\'s', () => {
    show(weapon({ damage: '2d6', loaded: 'Biting' }), { gm_controlled: true });
    expect(attack().disabled).toBe(true);
    show(weapon({ damage: '2d6', empty: true, loads: [{ item_id: 'a', name: 'Biting' }] }), { gm_controlled: true });
    expect([...container.querySelectorAll('button')].find((b) => b.textContent === 'Load (Action)')!.disabled).toBe(true);
  });
});
