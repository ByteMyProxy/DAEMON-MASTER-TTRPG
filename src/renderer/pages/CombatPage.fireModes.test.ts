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
import { YourAction } from '@/components/combat/board/YourAction';
import { resetBoard, withResult } from './__fixtures__/board';
import { goButton, openChoices, pickOption } from './__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, SYN_WEAPON_PISTOL } from '@shared/data/__fixtures__/syntheticCatalog';
import { FIRE_ERRORS, tooFewText } from '@shared/combat/fireModes';
import { ATTACK_ERRORS } from '@shared/combat/attackAction';
import { tooWeakText } from '@shared/combat/exoticRules';
import { useCombatStore } from '@/state/combatStore';
import type { AreaAttackResult, SuppressionResult, CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';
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
  const logged = vi.fn((...args: Parameters<ReturnType<typeof useCombatStore.getState>['setLastResult']>) => useCombatStore.getState().setLastResult(...args));
  const attack = () => goButton(container);
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const field = (label: string) => container.querySelector(`[aria-labelledby="attack-${label}-label"]`);
  const pick = (label: string, option: string) => pickOption(container, `attack-${label}-label`, option);
  const box = (text: string) => [...container.querySelectorAll('fieldset label')].find((l) => l.textContent?.startsWith(text))?.querySelector('button') as HTMLButtonElement | undefined;
  const show = (s: CombatStatus, e: EncounterView = view([YOU, GANGER, BRUISER])) => act(async () => {
    root.render(withResult(CAMPAIGN, createElement(YourAction, {
      campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: e, setLastResult: logged, onAttacked: async () => undefined, status: s,
    })));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ character: { name: 'V' } });
    api.post.mockRejectedValue(new ApiError(409, 'Stub'));
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    act(() => {
      setCatalogSnapshot({ weapons: [{ ...SYN_WEAPON_PISTOL }, { ...SYN_WEAPON_PISTOL, name: 'Burst Rifle', skill: 'Shoulder Arms', alt_fire: { autofire: 3, suppressive_fire: true } }, { ...SYN_WEAPON_PISTOL, name: 'Boomstick', skill: 'Shoulder Arms', ammo_type: 'slug', alt_fire: { shotgun_shell: true } }], 'range-table': SYN_RANGE_TABLE } as never);
      useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
    });
  });
  afterEach(() => {
    resetBoard();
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
    expect(container.textContent).toContain('Damage: 2d6');
    expect(container.textContent).toContain('at most x4');
    expect(openChoices(container, 'attack-location-label')).toEqual(['Body']);
    await pick('range', '30–39');
    await click(attack());
    expect(api.post.mock.calls[0]).toEqual(['/api/game/attack', expect.objectContaining({ fire_mode: 'autofire', distance: 30, location: 'body', weapon_inventory_id: 'w', weapon_damage: '5d6' })]);
  });

  it('says when the magazine is too low for a burst; a single shot still goes', async () => {
    await show(status({ ...RIFLE, rounds: { count: 9, size: 25 } }));
    await pick('fire', 'Autofire');
    await pick('range', '0–9');
    expect(container.textContent).toContain(tooFewText());
    expect(attack().disabled).toBe(true);
    await pick('fire', 'Single');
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
    expect(container.textContent).toContain('Damage: 3d6');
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

  it('Suppressive Fire asks who is out of cover, and nobody dodges it (#523)', async () => {
    const guard = combatant('guard', { sort: 4, stats: { REF: 6, WILL: 4 } });
    const turret = combatant('turret', { sort: 5, defense_spot: '' });
    const fight = view([YOU, GANGER, guard, turret]);
    useCombatStore.setState({ encounter: fight });
    api.get.mockResolvedValue({ character: { name: 'V' }, encounter: fight }); // nobody has the flag, whatever was said: a result asks once
    await show(status({ ...RIFLE, suppressive: true }), fight);
    await pick('fire', 'Suppressive Fire');
    for (const label of ['target', 'range', 'location', 'type']) expect(field(label), label).toBeNull();
    expect(container.textContent).toContain('+ Autofire lv 5');
    expect(attack().disabled).toBe(true);
    expect(box('[EXAMPLE] turret')).toBeUndefined();
    expect(container.textContent!.match(/WILL unknown/g)).toHaveLength(1);
    await click(box('[EXAMPLE] ganger')!);
    await click(box('[EXAMPLE] guard')!);
    expect(container.querySelector('[aria-label$=" dodges"]')).toBeNull();
    const roll = { d10Roll: 5, stat: 6, skill: 5, total: 16 };
    const result: SuppressionResult = {
      suppression: roll, attacker_id: 'you', ammo: { name: 'Plain', left: 15 },
      targets: [{ target_id: 'ganger', name: '[EXAMPLE] ganger', open: true, must_take_cover: false }, { target_id: 'guard', name: '[EXAMPLE] guard', must_take_cover: true, roll: { ...roll, stat: 4, skill: 0, total: 9 } }],
    };
    api.post.mockResolvedValueOnce(result);
    await click(attack());
    expect(api.post.mock.calls[0]).toEqual(['/api/game/area-attack', {
      campaign_id: CAMPAIGN, encounter_id: 'e', attacker_id: 'you', mode: 'suppressive', weapon_inventory_id: 'w', targets: [{ id: 'ganger' }, { id: 'guard' }],
    }]);
    for (const text of ['= 16', '[EXAMPLE] ganger: WILL unknown', '[EXAMPLE] guard: has to get to cover', '15 left']) expect(container.textContent).toContain(text);
    expect(logged.mock.calls[0][1]).toContain('has to get to cover');
    await click(container.querySelector('[aria-label="[EXAMPLE] ganger has to take cover"]') as HTMLElement); // the GM's word; the stub refuses it
    expect(api.post).toHaveBeenLastCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/ganger/cover`, { must: true });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub');
    expect(container.querySelector('[aria-label="[EXAMPLE] guard has to take cover"]')).toBeNull();
    api.post.mockResolvedValueOnce({ must_take_cover: true });
    await click(container.querySelector('[aria-label="[EXAMPLE] ganger has to take cover"]') as HTMLElement);
    expect(container.querySelector('[aria-label="[EXAMPLE] ganger has to take cover"]')).toBeNull();
  });

  it('an NPC lays it down with a weapon of the catalog', async () => {
    await show(status(RIFLE));
    await pick('attacker', '[EXAMPLE] ganger');
    await pick('npc-weapon', 'Burst Rifle');
    await pick('fire', 'Suppressive Fire');
    await click(box('[EXAMPLE] you')!);
    await click(attack());
    expect(api.post.mock.calls[0]).toEqual(['/api/game/area-attack', expect.objectContaining({ attacker_id: 'ganger', mode: 'suppressive', weapon_name: 'Burst Rifle', targets: [{ id: 'you' }] })]);
  });

  it('Suppressive Fire takes ten rounds and the whole Action too', async () => {
    const used = { ...YOU, turn_action: { round: 1, attacks: 1 as const, more: true } };
    const low = status({ ...RIFLE, rof: 2, suppressive: true, rounds: { count: 9, size: 25 } });
    await show(low, view([YOU, GANGER], 1));
    await pick('fire', 'Suppressive Fire');
    await click(box('[EXAMPLE] ganger')!);
    expect([attack().disabled, container.textContent!.includes(tooFewText())]).toEqual([true, true]);
    await show(low, view([used, GANGER], 1));
    expect([attack().disabled, container.textContent!.includes(ATTACK_ERRORS.ROF_ONE)]).toEqual([true, true]);
  });

  it('#603: paintballs are filled at a click, for this weapon and every shot until it is taken back', async () => {
    const paint = { ...RIFLE, name: 'Paint Gun', autofire: undefined, damage: undefined, no_damage: true, filling: 'acid' };
    const fill = () => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes('Filled with acid'))?.querySelector('button') as HTMLButtonElement | undefined;
    await show(status(paint));
    await pick('range', '0–9');
    await click(fill()!);
    expect(container.textContent).toContain('none, a hit takes SP off the armor');
    await click(attack());
    expect(api.post.mock.calls[0]).toEqual(['/api/game/attack', expect.objectContaining({ filled: true })]);
    await show(status(RIFLE));
    expect(fill()).toBeUndefined();
  });

  it('#603: an empty battery pack stops the attack and says why', async () => {
    const zap = { ...RIFLE, autofire: undefined, battery: true, rounds: { count: 0, size: 8 }, empty: true, loads: [] };
    await show({ ...status(zap), inventory_character_id: 'c' } as never);
    await pick('range', '0–9');
    expect(attack().disabled).toBe(true);
    for (const said of ['The battery pack is empty', 'Battery pack: 0 of 8 shots', 'You own no fuller spare pack', '0/8 shots']) expect(container.textContent).toContain(said);
    expect(container.textContent).not.toContain('Unload');
  });

  describe('heavy exotics (#602)', () => {
    const BIG = { ...RIFLE, name: 'Big Gun', autofire: undefined, limits: { min_body: 8, mountable: true, no_aimed: true } };
    const with_ = (weapon: object, BODY: number) => ({ ...status(weapon), effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5, BODY } }) as unknown as CombatStatus;
    const mountBox = () => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes('It is mounted'))?.querySelector('button') as HTMLButtonElement | undefined;

    it('says that the character is too weak, on the card and at the button; the mount is the table\'s word', async () => {
      const weak = tooWeakText(BIG.limits as never);
      await show(with_(BIG, 6));
      await pick('range', '0–9');
      expect([attack().disabled, container.textContent!.split(weak).length > 2]).toEqual([true, true]);
      await click(mountBox()!);
      expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/you/condition`, { mounted: true });
      await show(with_(BIG, 6), view([{ ...YOU, mounted: true }, GANGER, BRUISER]));
      expect([attack().disabled, container.textContent!.includes(weak)]).toEqual([false, false]);
      await show(with_(BIG, 8));
      expect(attack().disabled).toBe(false);
      await show(with_({ ...BIG, limits: undefined }, 6));
      expect(mountBox()).toBeUndefined();
    });

    it('offers no Aimed Shot where the text forbids it', async () => {
      await show(with_(BIG, 8));
      expect(openChoices(container, 'attack-location-label')).toEqual(['Body']);
      expect(container.textContent).toContain('not with this weapon');
    });

    it('one that only fires bursts has no other way, and takes its own number of rounds', async () => {
      const spitter = { ...RIFLE, limits: { autofire_only: true }, autofire: 5, burst: 20 };
      await show(with_({ ...spitter, rounds: { count: 19, size: 40 } }, 6));
      expect(field('fire')).toBeNull();
      await pick('range', '0–9');
      expect([attack().disabled, container.textContent!.includes(tooFewText(20))]).toEqual([true, true]);
      await show(with_({ ...spitter, rounds: { count: 20, size: 40 } }, 6));
      await click(attack());
      expect(api.post.mock.calls[0]).toEqual(['/api/game/attack', expect.objectContaining({ fire_mode: 'autofire' })]);
    });
  });
});
