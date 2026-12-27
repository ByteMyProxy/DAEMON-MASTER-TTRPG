// @vitest-environment jsdom
// #521: the Attack form offers the areas an Aimed Shot can go for, says what a hit does, and has the way to pick up what lies on
// the ground. All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { AttackForm } from './CombatPage';
import { resetBoard } from './__fixtures__/board';
import { pickOption } from './__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE } from '@shared/data/__fixtures__/syntheticCatalog';
import type { ActiveCriticalInjury, CyberpunkCharacter } from '@shared/types/character';
import type { CombatantView, CombatStatus } from '@shared/types/combat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };
const inHand = (melee: object = {}) => ({ ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false, ...melee } }) as CombatantView['weapons'];
const combatant = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: inHand(), turn_action: null,
  defeated: false, can_dodge: false, initiative: null, initiative_roll: null, defense_spot: null, ...extra,
} as CombatantView);
const YOU = combatant('you', { kind: 'player', weapons: null });
const BLADE = { inventory_id: 'w', name: 'Blade', rof: 2, quality: 'standard', damage: '2d6', skill: 'Melee Weapon', kind: 'melee', jammed: false, equipped: true, quantity: 1 };
const LAUNCHER = { ...BLADE, inventory_id: 'l', name: 'Tube', range_names: ['Rocket Launcher'], skill: 'Heavy Weapons', kind: 'ranged', rof: 1 };
const status = (weapons: object[] = [BLADE]) => ({
  inventory_character_id: 'c', effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, weapons,
  shields: [{ inventory_id: 's', name: 'Tin Shield', equipped: true, current: 5, max: 5 }],
}) as unknown as CombatStatus;

describe('Aimed Shots in the Attack form (#521)', () => {
  let container: HTMLElement;
  let root: Root;
  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text));
  const click = (text: string) => act(async () => { button(text)!.click(); });
  const pick = (label: string, option: string) => pickOption(container, `attack-${label}-label`, option);
  const options = async (label: string) => {
    const trigger = container.querySelector(`[aria-labelledby="attack-${label}-label"]`)!;
    await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    const list = [...document.querySelectorAll('[role="option"]')];
    const texts = list.map((o) => o.textContent);
    await act(async () => { list[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    return texts;
  };
  const show = (combatants: CombatantView[], s: CombatStatus | null = status()) => act(async () => {
    root.render(createElement(AttackForm, {
      campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, setLastResult: () => undefined, onAttacked: async () => undefined, status: s,
      encounter: { id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants },
    }));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ character: { name: 'V' } });
    api.post.mockRejectedValue(new ApiError(409, 'Stub'));
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    act(() => {
      setCatalogSnapshot({ 'range-table': [...SYN_RANGE_TABLE, { ...SYN_RANGE_TABLE[0], name: '[EXAMPLE] rocket range', weapon: 'Rocket Launcher' }] } as never);
      useCatalogStore.setState({ snapshotVersion: 't-aim', status: 'ready' } as never);
    });
  });
  afterEach(() => {
    resetBoard();
    act(() => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
    useCatalogStore.setState({ snapshotVersion: null });
  });

  it('four areas; a leg says what it does, and when there is none left to break', async () => {
    await show([YOU, combatant('ganger', { sort: 2 })]);
    expect(await options('location')).toEqual(['Body', 'Head (Aimed Shot, -8)', 'Leg (Aimed Shot, -8)', 'Held item (Aimed Shot, -8)']);
    await pick('location', 'Leg');
    expect(container.textContent).toContain('Any damage through body SP breaks a leg');
    await click('Attack (');
    expect(api.post.mock.calls[0][1]).toMatchObject({ location: 'leg' });
    expect(api.post.mock.calls[0][1]).not.toHaveProperty('held_item');
    const broken: ActiveCriticalInjury = { name: 'Broken Leg', effect: '', body_part: 'body', treated: false };
    await show([YOU, combatant('ganger', { sort: 2, critical_injuries: [broken, broken] })]);
    expect(container.textContent).toContain('Both legs are broken or gone already');
  });

  it("an item is chosen from what the target holds: an NPC's weapon by kind, the player's rows and shield", async () => {
    const ganger = combatant('ganger', { sort: 2 });
    await show([YOU, ganger]);
    await pick('location', 'Held item');
    await pick('held', 'Melee weapon');
    await click('Attack (');
    expect(api.post.mock.calls[0][1]).toMatchObject({ location: 'held_item', held_item: 'melee' });
    await pick('attacker', '[EXAMPLE] ganger');
    await pick('kind', 'Brawling');
    await pick('location', 'Held item');
    expect(await options('held')).toEqual(['Blade', 'Tin Shield']);
    await show([YOU, ganger], { ...status([{ ...BLADE, equipped: false }]), shields: [] } as CombatStatus);
    expect(container.textContent).toContain('The target holds nothing to aim at.');
    expect(button('Attack (')?.disabled).toBe(true);
  });

  it('a Defense has no legs or hands, and an explosive is never aimed at a person (#524)', async () => {
    await show([YOU, combatant('turret', { sort: 2, defense_spot: 'top' })]);
    expect(await options('location')).toEqual(['Body', 'Head (Aimed Shot, -8)']);
    await show([YOU, combatant('ganger', { sort: 2 })], status([LAUNCHER]));
    for (const field of ['location', 'target']) expect(container.querySelector(`[aria-labelledby="attack-${field}-label"]`), field).toBeNull();
    expect(container.textContent).toContain('never at a person');
  });

  it("an NPC's weapon on the ground stops the attack until it is picked up", async () => {
    await show([combatant('ganger', { weapons: inHand({ dropped: true }) }), combatant('other', { sort: 2 })], null);
    expect(container.textContent).not.toContain('on the ground'); // the gun is still in hand
    await pick('kind', 'Melee');
    expect(container.textContent).toContain('The weapon is on the ground.');
    expect(button('Attack (')?.disabled).toBe(true);
    await click('Pick it up');
    expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/ganger/pick-up`, { attack_kind: 'melee' });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub'); // a refusal is shown
  });

  it("the player's own is equipped again", async () => {
    api.patch.mockResolvedValue({ warnings: [] });
    await show([YOU, combatant('ganger', { sort: 2 })], status([{ ...BLADE, equipped: false, dropped: true }]));
    expect(container.textContent).toContain('Blade is on the ground.');
    await click('Pick it up');
    expect(api.patch).toHaveBeenCalledWith('/api/inventory/c/items/w', { equipped: true });
  });
});
