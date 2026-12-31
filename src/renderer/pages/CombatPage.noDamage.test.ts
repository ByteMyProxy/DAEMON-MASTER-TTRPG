// @vitest-environment jsdom
// #662: a catalog weapon without damage dice cannot attack: the Attack form says so, shows no damage input and never
// falls back to the Brawling dice. All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { goButton, pickOption } from './__fixtures__/pickOption';
import { YourAction } from '@/components/combat/board/YourAction';
import type { CombatantView, CombatStatus, EncounterView, InventoryWeaponStatus } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const NOTICE = 'This weapon has no damage dice in the catalog, so it cannot attack.';
const DAMAGE_INPUT = '#attack-damage';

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

describe('AttackForm with a weapon without damage (#662)', () => {
  let container: HTMLElement;
  let root: Root;
  const attack = () => goButton(container);
  const show = (w: InventoryWeaponStatus) => act(() => {
    root.render(createElement(YourAction, {
      campaignId: CAMPAIGN,
      character: { name: 'V', role: 'Solo', stats: { BODY: 6 } } as unknown as CyberpunkCharacter,
      encounter, setLastResult: () => undefined, onAttacked: async () => undefined,
      status: { inventory_character_id: 'c', weapons: [w] } as unknown as CombatStatus,
    }));
  });
  const chooseCard = (name: string) => pickOption(container, 'attack-action-label', name);

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
  });

  it('shows the reason, no damage input, and a disabled Attack', async () => {
    show(weapon({ damage_missing: true }));
    expect(container.textContent).toContain(NOTICE);
    expect(container.querySelector(DAMAGE_INPUT)).toBeNull();
    expect(attack().disabled).toBe(true);
    await act(async () => { attack().click(); });
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it('asks for no skill when the weapon has none', () => {
    show(weapon({ damage_missing: true, skill: undefined, kind: undefined }));
    expect(container.querySelector('[aria-labelledby="attack-skill-label"]')).toBeNull();
    expect(container.textContent).toContain(NOTICE);
  });

  it('an exotic that deals no damage attacks all the same, without dice (#598)', async () => {
    vi.mocked(apiClient.post).mockRejectedValue(new Error('stub'));
    show(weapon({ no_damage: true, skill: 'Melee Weapon', kind: 'melee' }));
    expect(container.textContent).not.toContain(NOTICE);
    expect(container.querySelector(DAMAGE_INPUT)).toBeNull();
    expect(container.textContent).toContain('Damage: none, the GM says what a hit does');
    expect(attack().disabled).toBe(false);
    await act(async () => { attack().click(); });
    const [url, body] = vi.mocked(apiClient.post).mock.calls[0];
    expect(url).toBe('/api/game/attack');
    expect(body).not.toHaveProperty('weapon_damage');
  });

  it('Brawling stays available and its dice do not leak back to the weapon', async () => {
    show(weapon({ damage_missing: true }));
    await chooseCard('Brawling');
    expect(container.textContent).not.toContain(NOTICE);
    expect(container.textContent).toMatch(/Damage: \dd6/);
    expect(attack().disabled).toBe(false);
    await chooseCard('[EXAMPLE]');
    expect(attack().disabled).toBe(true);
  });

  it('a weapon that is not in the catalog still takes typed damage', () => {
    show(weapon({}));
    expect(container.textContent).not.toContain(NOTICE);
    expect(container.querySelector(DAMAGE_INPUT)).not.toBeNull();
  });
});
