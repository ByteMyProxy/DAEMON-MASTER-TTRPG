// @vitest-environment jsdom
// #271: Autofire and shotgun shells in the Attack form. All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { AttackForm } from './CombatPage';
import { pickOption } from './__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, SYN_WEAPON_PISTOL } from '@shared/data/__fixtures__/syntheticCatalog';
import { FIRE_ERRORS } from '@shared/combat/fireModes';
import { ATTACK_ERRORS } from '@shared/combat/attackAction';
import type { AreaAttackResult, CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const combatant = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: null, turn_action: null,
  defeated: false, can_dodge: false, defense_spot: null, initiative: null, initiative_roll: null, ...extra,
} as CombatantView);
const YOU = combatant('you', { kind: 'player', skills: { autofire: 5, 'shoulder arms': 2 } });
const GANGER = combatant('ganger', { sort: 2, can_dodge: true });
const BRUISER = combatant('bruiser', { sort: 3 });
const view = (combatants: CombatantView[], round: number | null = null): EncounterView => ({
  id: 'e', campaign_id: CAMPAIGN, round, active_combatant_id: null, turn_version: 0, order: [], combatants,
});
const RIFLE = { inventory_id: 'w', name: 'Burst Rifle', range_names: ['Rifle'], rof: 1, quality: 'standard', damage: '5d6', skill: 'Shoulder Arms', kind: 'ranged', jammed: false, equipped: true, quantity: 1, autofire: 4, rounds: { count: 25, size: 25 }, loaded: 'Plain' };
const SHOTGUN = { ...RIFLE, autofire: undefined, name: 'Boomstick', damage: '4d6', range_names: ['Boomstick'], loaded: 'Plain (shell)', shell: true, rounds: { count: 4, size: 4 } };
const status = (weapon: object) => ({ inventory_character_id: 'c', effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, weapons: [weapon] }) as unknown as CombatStatus;

describe('AttackForm: ways to fire (#271)', () => {
  let container: HTMLElement;
  let root: Root;
  const logged = vi.fn();
  const attack = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Attack ('))!;
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const field = (label: string) => container.querySelector(`[aria-labelledby="attack-${label}-label"]`);
  const pick = (label: string, option: string) => pickOption(container, `attack-${label}-label`, option);
  const box = (text: string) => [...container.querySelectorAll('fieldset label')].find((l) => l.textContent?.startsWith(text))?.querySelector('button') as HTMLButtonElement | undefined;
  const show = (s: CombatStatus, e: EncounterView = view([YOU, GANGER, BRUISER])) => act(async () => {
    root.render(createElement(AttackForm, {
      campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: e, setLastResult: logged, onAttacked: async () => undefined, status: s,
    }));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ character: { name: 'V' } });
    api.post.mockRejectedValue(new ApiError(409, 'Stub'));
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    act(() => {
      setCatalogSnapshot({ weapons: [{ ...SYN_WEAPON_PISTOL }, { ...SYN_WEAPON_PISTOL, name: 'Burst Rifle', skill: 'Shoulder Arms', alt_fire: { autofire: 3 } }, { ...SYN_WEAPON_PISTOL, name: 'Boomstick', skill: 'Shoulder Arms', ammo_type: 'slug', alt_fire: { shotgun_shell: true } }], 'range-table': SYN_RANGE_TABLE } as never);
      useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
    });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
    useCatalogStore.setState({ snapshotVersion: null });
  });

  it('a burst has its own skill, dice and ranges, and is never aimed', async () => {
    await show(status(RIFLE));
    await pick('location', 'Head');
    await pick('fire', 'Autofire');
    expect(container.textContent).toContain('+ Autofire lv 5');
    expect(attack().textContent).toBe('Attack (2d6)');
    expect(container.textContent).toContain('at most x4');
    await act(async () => { field('location')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Body']);
    await act(async () => { document.querySelector('[role="option"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await pick('range', '30–39 m/yds (DV 16)');
    await click(attack());
    expect(api.post.mock.calls[0]).toEqual(['/api/game/attack', expect.objectContaining({ fire_mode: 'autofire', distance: 30, location: 'body', weapon_inventory_id: 'w', weapon_damage: '5d6' })]);
  });

  it('says when the magazine is too low for a burst; a single shot still goes', async () => {
    await show(status({ ...RIFLE, rounds: { count: 9, size: 25 } }));
    await pick('fire', 'Autofire');
    await pick('range', '0–9');
    expect(container.textContent).toContain(FIRE_ERRORS.TOO_FEW);
    expect(attack().disabled).toBe(true);
    await pick('fire', 'Single shot');
    await pick('range', '0–9');
    expect(attack().disabled).toBe(false);
    await click(attack());
    expect(api.post.mock.calls[0][1]).not.toHaveProperty('fire_mode');
  });

  it('a burst is a whole Action, also with a fast weapon', async () => {
    const used = { ...YOU, turn_action: { round: 1, attacks: 1 as const, more: true } };
    await show(status({ ...RIFLE, rof: 2 }), view([used, GANGER], 1));
    expect(container.textContent).toContain('One more attack in this Action');
    await pick('fire', 'Autofire');
    expect(container.textContent).toContain(ATTACK_ERRORS.ROF_ONE);
    expect(attack().disabled).toBe(true);
  });

  it('a loaded shell asks who stands in front and who dodges, not for a target, range or location', async () => {
    await show(status(SHOTGUN));
    for (const label of ['fire', 'target', 'range', 'location', 'type']) expect(field(label), label).toBeNull();
    expect(attack().textContent).toBe('Attack (3d6)');
    expect(attack().disabled).toBe(true);
    await click(box('[EXAMPLE] ganger')!);
    await click(box('[EXAMPLE] bruiser')!);
    expect([...container.querySelectorAll('[aria-label$=" dodges"]')].map((b) => b.getAttribute('aria-label'))).toEqual(['[EXAMPLE] ganger dodges']); // only who can
    await click(container.querySelector('[aria-label="[EXAMPLE] ganger dodges"]') as HTMLElement);
    const roll = { hit: true, rollResult: 15, dv: 13, d10Roll: 7, stat: 6, skill: 2 };
    const result: AreaAttackResult = {
      area: 'shell', attacker_id: 'you', attack: roll, damage_rolls: [3, 4, 5], ammo: { name: 'Plain (shell)', left: 3 },
      targets: [
        { target_id: 'ganger', target_kind: 'npc', name: '[EXAMPLE] ganger', hp_before: 20, hp_after: 20, death_save_required: false, dodged: true, defense: { mode: 'dodge', total: 15 } },
        { target_id: 'bruiser', target_kind: 'npc', name: '[EXAMPLE] bruiser', hp_before: 20, hp_after: 8, death_save_required: false, damage: { raw_damage: 12, armor_sp: 0, sp_after_ablation: 0, penetrating_damage: 12 } as never },
      ],
    };
    api.post.mockResolvedValueOnce(result);
    await click(attack());
    expect(api.post.mock.calls[0]).toEqual(['/api/game/area-attack', {
      campaign_id: CAMPAIGN, encounter_id: 'e', attacker_id: 'you', mode: 'shell', weapon_inventory_id: 'w', targets: [{ id: 'ganger', dodge: true }, { id: 'bruiser', dodge: false }],
    }]);
    for (const text of ['HIT', '3 + 4 + 5', '[EXAMPLE] ganger: out of the way', '[EXAMPLE] bruiser: 12 against SP 0; HP 20 → 8', '3 left']) expect(container.textContent).toContain(text);
    expect(container.textContent).not.toContain('The GM settles');
    expect(logged.mock.calls[0][1]).toContain('fires a shotgun shell with Boomstick: HIT');
    expect(attack().disabled).toBe(true); // the next shell asks again
  });

  it('an own shotgun nobody counts the rounds of can do either; so can an NPC\'s rifle fire a burst', async () => {
    await show(status({ ...SHOTGUN, shell: undefined, loaded: undefined, rounds: undefined, untracked: true, shells: true }));
    await pick('fire', 'Shotgun shell');
    await click(box('[EXAMPLE] ganger')!);
    expect(attack().disabled).toBe(false);
    await pick('attacker', '[EXAMPLE] ganger');
    expect(field('fire')).toBeNull(); // the choice stays with its weapon
    await pick('npc-weapon', 'Burst Rifle');
    await pick('fire', 'Autofire');
    await pick('range', '0–9');
    await click(attack());
    expect(api.post.mock.calls[0]).toEqual(['/api/game/attack', expect.objectContaining({ attacker_id: 'ganger', weapon_name: 'Burst Rifle', fire_mode: 'autofire' })]);
  });

  it('a shotgun with slugs shoots one target; an NPC\'s can do either', async () => {
    await show(status({ ...SHOTGUN, shell: undefined, loaded: 'Plain (slug)' }));
    expect(field('fire')).toBeNull();
    expect(field('target')).not.toBeNull();
    await pick('attacker', '[EXAMPLE] ganger');
    await pick('npc-weapon', 'Boomstick');
    await pick('fire', 'Shotgun shell');
    await click(box('[EXAMPLE] you')!);
    await click(attack());
    expect(api.post.mock.calls[0]).toEqual(['/api/game/area-attack', expect.objectContaining({ attacker_id: 'ganger', weapon_name: 'Boomstick', targets: [{ id: 'you', dodge: false }] })]);
  });
});
