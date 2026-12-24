// @vitest-environment jsdom
// #663: without an inventory character the Attack form reads world-state weapons by the inventory rule: the catalog row
// decides kind, skill and damage. All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { AttackForm } from './CombatPage';
import type { CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';
import type { CharacterWeapon, CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const PLAYER = '44444444-4444-4444-8444-444444444444';
const NPC = '55555555-5555-4555-8555-555555555555';
const NOTICE = 'This weapon has no damage dice in the catalog, so it cannot attack.';
const post = (apiClient as unknown as { post: ReturnType<typeof vi.fn> }).post;

const KNIFE = { name: '[EXAMPLE] Glow Knife', type: 'exotic', damage: '1d6', melee_class: 'light', cost: 60, availability: 'premium' };
const GLOVE = { name: '[EXAMPLE] Spark Glove', type: 'exotic', cost: 60, availability: 'premium' };

const combatant = (id: string, kind: 'player' | 'npc'): CombatantView => ({
  id, kind, name: `[EXAMPLE] ${kind}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6, BODY: 6 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [],
  weapons: kind === 'player' ? null : { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } },
  defeated: false, can_dodge: false, initiative: null, initiative_roll: null,
});
const encounter: EncounterView = {
  id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [],
  combatants: [combatant(PLAYER, 'player'), combatant(NPC, 'npc')],
};

describe('AttackForm with a world-state weapon (#663)', () => {
  let container: HTMLElement;
  let root: Root;
  const attack = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Attack ('))!;
  const show = (name: string, damage: string) => act(() => {
    const weapon: CharacterWeapon = { name, type: 'exotic', damage, equipped: true };
    root.render(createElement(AttackForm, {
      campaignId: CAMPAIGN,
      character: { name: 'V', role: 'Solo', stats: { BODY: 6 }, weapons: [weapon] } as unknown as CyberpunkCharacter,
      encounter, setLastResult: () => undefined, onAttacked: async () => undefined,
      status: { inventory_character_id: null, weapons: [] } as unknown as CombatStatus,
    }));
  });
  const choose = async (labelId: string, option: string) => {
    const key = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await act(async () => { key(container.querySelector(`[aria-labelledby="${labelId}"]`)!); });
    const found = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith(option))!;
    await act(async () => { key(found); });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ weapons: [KNIFE, GLOVE] });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
  });

  it('a melee-class exotic attacks in melee with the catalog damage', async () => {
    show(KNIFE.name, '6d6');
    expect(attack().textContent).toBe('Attack (1d6)');
    post.mockRejectedValueOnce(new ApiError(409, 'stub'));
    await act(async () => { attack().click(); });
    expect(post).toHaveBeenCalledTimes(1);
    const body = post.mock.calls[0][1] as Record<string, unknown>;
    expect(body).toMatchObject({ attack_kind: 'melee', weapon_damage: '1d6' });
    expect(body).not.toHaveProperty('weapon_inventory_id');
  });

  it('the catalog row is found in the canonical name form, as on the server', () => {
    show(` ${KNIFE.name.toUpperCase()} `, '6d6');
    expect(attack().textContent).toBe('Attack (1d6)');
  });

  it('a catalog weapon without damage cannot attack, whatever damage is stored', () => {
    show(GLOVE.name, '6d6');
    expect(container.textContent).toContain(NOTICE);
    expect(attack().disabled).toBe(true);
  });

  it('that weapon does not block an NPC attacker', async () => {
    show(GLOVE.name, '6d6');
    await choose('attack-attacker-label', '[EXAMPLE] npc');
    await choose('attack-kind-label', 'Melee');
    expect(container.textContent).not.toContain(NOTICE);
    const input = container.querySelector<HTMLInputElement>('#attack-damage')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2d6');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(attack().textContent).toBe('Attack (2d6)');
    expect(attack().disabled).toBe(false);
  });

  it('a weapon outside the catalog without stored dice asks for the damage', () => {
    show('[EXAMPLE] Heirloom', '');
    expect(container.querySelector('#attack-damage')).not.toBeNull();
    expect(container.textContent).not.toContain(NOTICE);
  });
});
