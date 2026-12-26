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

  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const reads = () => vi.mocked(apiClient.post).mock.calls;

  it('#522: a magazine is shown and reloaded with the chosen ammunition, or emptied', async () => {
    const loads = [{ item_id: 'a', name: 'Plain', rounds: 9 }, { item_id: 'b', name: 'Biting', rounds: 3 }];
    show(weapon({ damage: '2d6', rounds: { count: 5, size: 12 }, loaded: 'Biting', loads }));
    expect(container.textContent).toContain('Magazine: 5 of 12, Biting');
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Ammunition to reload with"]')!;
    expect(select.value).toBe('Biting'); // topped up unless something else is chosen
    act(() => { select.value = 'Plain'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    vi.mocked(apiClient.post).mockResolvedValueOnce({ items: [] } as never).mockRejectedValueOnce(new Error('No Action left'));
    await act(async () => { button('Reload').click(); });
    await act(async () => { button('Unload').click(); });
    expect(reads()).toEqual([['/api/inventory/c/weapons/w/reload', { item_id: 'a' }], ['/api/inventory/c/weapons/w/reload', { item_id: null }]]);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('No Action left');
  });

  it('#522: an empty magazine cannot shoot, a full one is not reloaded', () => {
    show(weapon({ damage: '2d6', empty: true, rounds: { count: 0, size: 12 }, loads: [] }));
    expect(container.textContent).toContain('You own no ammunition for it');
    expect(attack().disabled).toBe(true);
    expect(button('Unload')).toBeUndefined();
    show(weapon({ inventory_id: 'x', damage: '2d6', rounds: { count: 12, size: 12 }, loaded: 'Plain', loads: [{ item_id: 'a', name: 'Plain', rounds: 9 }] }));
    expect(button('Reload').disabled).toBe(true);
    expect(button('Unload').disabled).toBe(false);
  });

  it('#522: a bow says which arrow it draws; without one it cannot shoot', async () => {
    show(weapon({ damage: '2d6', arrows: [{ item_id: 'a', name: 'Plain', rounds: 9 }, { item_id: 'b', name: 'Biting', rounds: 3 }] }));
    const select = [...container.querySelectorAll('select')].find((s) => s.textContent?.includes('Biting'))!;
    act(() => { select.value = 'Biting'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await pickOption(container, 'attack-type-label', 'Pistol');
    await pickOption(container, 'attack-range-label', '0–9 m/yds');
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('Stub'));
    await act(async () => { attack().click(); });
    expect(reads()[0]).toEqual(['/api/game/attack', expect.objectContaining({ weapon_inventory_id: 'w', ammo_inventory_id: 'b' })]);
    // the row that was picked is used up: the choice stays the same ammunition
    show(weapon({ damage: '2d6', arrows: [{ item_id: 'a', name: 'Plain', rounds: 9 }, { item_id: 'c', name: 'Biting', rounds: 2 }] }));
    expect(select.value).toBe('Biting');
    show(weapon({ damage: '2d6', arrows: [] }));
    expect(attack().disabled).toBe(true);
  });

  it('#522: says when the app does not track the ammunition', () => {
    show(weapon({ damage: '2d6', untracked: true }));
    expect(container.textContent).toContain('does not track the ammunition');
    expect(button('Unload')).toBeUndefined();
    show(weapon({ damage: '2d6', untracked: true, rounds: { count: 3, size: null }, loaded: 'Plain' })); // the catalog changed
    expect(container.textContent).toContain('Magazine: 3, Plain');
    expect(button('Reload')).toBeUndefined();
    expect(button('Unload').disabled).toBe(false);
  });

  it('#557: while the GM plays the character, neither the attack nor loading is the player\'s', () => {
    show(weapon({ damage: '2d6', loaded: 'Biting' }), { gm_controlled: true });
    expect(attack().disabled).toBe(true);
    show(weapon({ damage: '2d6', empty: true, loads: [{ item_id: 'a', name: 'Biting' }] }), { gm_controlled: true });
    expect([...container.querySelectorAll('button')].find((b) => b.textContent === 'Load (Action)')!.disabled).toBe(true);
  });
});
