// @vitest-environment jsdom
// #519: the Attack form takes the DV of a shot from the range table, offers an NPC the weapons of the catalog, and says what is
// left of the Action. All data is invented; network calls are stubs.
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
import { SYN_RANGE_TABLE, SYN_WEAPON_PISTOL, atDv } from '@shared/data/__fixtures__/syntheticCatalog';
import { ATTACK_ERRORS } from '@shared/combat/attackAction';
import { CLOSE_ERRORS } from '@shared/combat/closeCombat';
import { RANGE_ERRORS } from '@shared/combat/rangeTable';
import type { CombatantView, CombatResult, CombatStatus, EncounterView } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const combatant = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: null, turn_action: null,
  defeated: false, can_dodge: false, initiative: null, initiative_roll: null, ...extra,
} as CombatantView);
const YOU = combatant('you', { kind: 'player' });
const GANGER = combatant('ganger', { sort: 2 });
const view = (combatants: CombatantView[], round: number | null = null): EncounterView => ({
  id: 'e', campaign_id: CAMPAIGN, round, active_combatant_id: null, turn_version: 0, order: [], combatants,
});
const GUN = { inventory_id: 'w', name: 'Pistol', range_names: ['Pistol'], rof: 2, quality: 'standard', damage: '2d6', skill: 'Handgun', kind: 'ranged', jammed: false, equipped: true, quantity: 1 };
const status = (over: object = {}) => ({
  inventory_character_id: 'c', effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, weapons: [{ ...GUN, ...over }],
}) as unknown as CombatStatus;

describe('AttackForm and the range table (#519)', () => {
  let container: HTMLElement;
  let root: Root;
  const logged = vi.fn();
  const attack = () => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Attack ('))!;
  const click = () => act(async () => { attack().click(); });
  const pick = (label: string, option: string) => pickOption(container, `attack-${label}-label`, option);
  const show = (e: EncounterView, s: CombatStatus | null = status()) => act(async () => {
    root.render(createElement(AttackForm, {
      campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: e, setLastResult: logged, onAttacked: async () => undefined, status: s,
    }));
  });
  const catalog = (rows: object) => act(() => {
    setCatalogSnapshot(rows as never);
    useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ character: { name: 'V' } });
    api.post.mockRejectedValue(new ApiError(409, 'Stub'));
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    catalog({ weapons: [{ ...SYN_WEAPON_PISTOL }], 'range-table': SYN_RANGE_TABLE });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
    useCatalogStore.setState({ snapshotVersion: null });
  });

  it('asks for the range, never for a DV; the weapon says its own type', async () => {
    await show(view([YOU, GANGER]));
    expect(container.querySelector('#attack-dv')).toBeNull();
    expect(container.querySelector('[aria-labelledby="attack-type-label"]')).toBeNull();
    expect(attack().disabled).toBe(true);
    await pick('range', `${atDv(13) - 3}–${atDv(13) + 6} m/yds (DV 13)`);
    await click();
    const body = api.post.mock.calls[0][1];
    expect(body).toMatchObject({ distance: atDv(13) - 3, weapon_inventory_id: 'w' });
    for (const key of ['dv', 'weapon_type', 'weapon_name']) expect(body).not.toHaveProperty(key);
  });

  it('a weapon of no known type needs one; another type starts the range over', async () => {
    await show(view([YOU, GANGER]), status({ name: '[EXAMPLE] Whatsit', range_names: ['[EXAMPLE] Whatsit'] }));
    await pick('type', 'Rifle');
    await pick('range', '0–9');
    await pick('type', 'Pistol');
    expect(attack().disabled).toBe(true);
    await pick('range', '10–19');
    await click();
    expect(api.post.mock.calls[0][1]).toMatchObject({ distance: 10, weapon_type: 'Pistol' });
  });

  it('a weapon of a campaign without an inventory: its type is asked, or the catalog name goes along', async () => {
    const legacy = { inventory_character_id: null, weapons: [], effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 } } as unknown as CombatStatus;
    const showOwn = (name: string) => act(async () => {
      const weapon = { name, type: 'ranged', damage: '2d6', skill: 'Handgun', equipped: true };
      root.render(createElement(AttackForm, {
        campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo', weapons: [weapon] } as unknown as CyberpunkCharacter,
        encounter: view([YOU, GANGER]), setLastResult: logged, onAttacked: async () => undefined, status: legacy,
      }));
    });
    await showOwn("[EXAMPLE] Grandpa's Pistol"); // not in the catalog: the server knows no name for it
    await pick('type', 'Pistol');
    await pick('range', '0–');
    await click();
    expect(api.post.mock.calls.at(-1)![1]).toMatchObject({ weapon_type: 'Pistol' });
    expect(api.post.mock.calls.at(-1)![1]).not.toHaveProperty('weapon_name');
    catalog({ weapons: [{ ...SYN_WEAPON_PISTOL, name: 'Pistol®' }], 'range-table': SYN_RANGE_TABLE });
    await showOwn('pistol ®');
    await pick('range', '0–');
    await click();
    expect(api.post.mock.calls.at(-1)![1]).toMatchObject({ weapon_name: 'Pistol®' });
  });

  it('close combat (#520): the player says whether the blow reaches, for each pair; the dice come from BODY', async () => {
    const box = (text: string) => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes(text))?.querySelector('button');
    const thug = combatant('thug', { sort: 3, stats: { DEX: 6 } });
    const strong = combatant('strong', { sort: 2, stats: { DEX: 6, BODY: 3 } });
    await show(view([YOU, strong, thug]));
    expect(box('within reach')).toBeUndefined(); // a shot asks for the range
    await pick('kind', 'Brawling');
    expect(attack().disabled).toBe(true); // no BODY known for V here: no dice
    expect(container.textContent).toContain("needs the attacker's BODY");
    await pick('attacker', '[EXAMPLE] strong');
    await pick('kind', 'Brawling');
    expect(container.querySelector('#attack-damage')).toBeNull();
    expect(container.textContent).toContain('1d6');
    await act(async () => { box('has a Cyberarm')!.click(); });
    expect(container.textContent).toContain('2d6');
    await act(async () => { box('within reach')!.click(); });
    expect(attack().disabled).toBe(true);
    expect(container.textContent).toContain(CLOSE_ERRORS.OUT_OF_REACH);
    await pick('target', '[EXAMPLE] thug'); // another pair is asked again
    expect(attack().disabled).toBe(false);
    await click();
    const body = api.post.mock.calls[0][1];
    expect(body).toMatchObject({ attack_kind: 'brawling', in_reach: true, cyberarm: true });
    expect(body).not.toHaveProperty('weapon_damage');
  });

  it('a weapon the hands cannot hold says why, and does not attack (#520)', async () => {
    await show(view([YOU, GANGER]), status({ name: 'Pole', kind: 'melee', skill: 'Melee Weapon', range_names: undefined, hands_problem: CLOSE_ERRORS.HANDS }));
    expect(container.textContent).toContain(CLOSE_ERRORS.HANDS);
    expect(attack().disabled).toBe(true);
  });

  it('a melee weapon can be thrown: its own ranges up to 25 m, and the dodge of the target (#497)', async () => {
    const launcher = { name: '[EXAMPLE] l', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 9, dv: 6 }, { from: 10, to: 60, dv: 9 }] };
    const knife = { name: 'Knife', kind: 'melee', skill: 'Melee Weapon', range_names: undefined };
    catalog({ weapons: [], 'range-table': [...SYN_RANGE_TABLE, launcher] });
    await show(view([YOU, combatant('ganger', { sort: 2, can_dodge: true })]), status(knife));
    expect(container.querySelector('[aria-labelledby="attack-range-label"]')).toBeNull();
    await pick('kind', 'Thrown');
    expect(container.textContent).toContain('DEX 6 + Athletics lv 0');
    expect(container.textContent).toContain('The target dodges');
    await pick('range', '10–25 m/yds (DV 9)');
    await click();
    expect(api.post.mock.calls[0][1]).toMatchObject({ attack_kind: 'thrown', distance: 10, weapon_inventory_id: 'w' });
    api.post.mockResolvedValueOnce({ attack: { hit: false, rollResult: 9, dv: 13, applied_modifiers: [] }, thrown: true } as unknown as CombatResult);
    await click();
    expect(container.textContent).not.toContain('Athletics'); // back to the weapon's own kind: the next one is not thrown by itself
    expect(logged.mock.calls[0][1]).toContain('no longer in hand');
    await pick('kind', 'Thrown');
    catalog({ weapons: [], 'range-table': SYN_RANGE_TABLE });
    expect(container.textContent).toContain('No range table in the catalog yet');
  });

  it('a grenade is thrown and never aimed (#497)', async () => {
    const boom = { name: '[EXAMPLE] Boom (grenade)', kind: 'thrown', skill: 'Athletics', grenade: true };
    const locations = async () => {
      await act(async () => { container.querySelector('[aria-labelledby="attack-location-label"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
      return [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    };
    await show(view([YOU, GANGER]), status(boom));
    expect(container.textContent).toContain('Athletics lv 0');
    const offered = await locations();
    expect(offered).toHaveLength(1);
    expect(offered[0]).toContain('Body');
  });

  it('without the table it says what to import and no shot can be made', async () => {
    catalog({ weapons: [] });
    await show(view([YOU, GANGER]));
    expect(container.textContent).toContain('No range table in the catalog yet');
    expect(attack().disabled).toBe(true);
    await pick('kind', 'Brawling');
    expect(container.textContent).not.toContain('No range table');
  });

  it('shows and logs where the DV came from, and what the server refuses', async () => {
    await show(view([YOU, GANGER]));
    await pick('range', '0–9');
    await click();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub');
    api.post.mockRejectedValueOnce(new ApiError(409, RANGE_ERRORS.OUT_OF_RANGE));
    await click();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(RANGE_ERRORS.OUT_OF_RANGE);
    api.post.mockResolvedValueOnce({ attack: { hit: false, rollResult: 9, dv: 13, applied_modifiers: [] }, range: { weapon: 'Pistol', from: 0, to: 9, dv: 13 } } as unknown as CombatResult);
    await click();
    expect(container.textContent).toContain('Range table: Pistol, 0–9 m/yds, DV 13');
    expect(logged.mock.calls[0][1]).toContain('Range table: Pistol, 0–9 m/yds, DV 13');
  });

  it('dodging is offered only by a target that can, and off until it is chosen', async () => {
    await show(view([YOU, GANGER]));
    expect(container.textContent).not.toContain('The target dodges');
    await show(view([YOU, combatant('ganger', { sort: 2, can_dodge: true })]));
    expect(container.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')).toBe('false');
  });

  it('an NPC takes a weapon of the catalog: its dice, its skill and its row of the table', async () => {
    await show(view([combatant('ganger'), combatant('other', { sort: 2 })]), null);
    expect(container.querySelector('#attack-damage')).not.toBeNull();
    await pick('npc-weapon', SYN_WEAPON_PISTOL.name);
    expect(container.querySelector('#attack-damage')).toBeNull();
    expect(container.querySelector('[aria-labelledby="attack-skill-label"]')).toBeNull();
    await pick('range', '0–9');
    await click();
    expect(api.post.mock.calls[0][1]).toMatchObject({ weapon_name: SYN_WEAPON_PISTOL.name, weapon_damage: SYN_WEAPON_PISTOL.damage, weapon_skill: SYN_WEAPON_PISTOL.skill, distance: 0 });
    await pick('npc-weapon', 'Other');
    expect(container.querySelector('#attack-damage')).not.toBeNull();
  });

  it('says what is left of the Action, and stops where the server would', async () => {
    const acted = (turn_action: CombatantView['turn_action'], round = 2) => view([combatant('you', { kind: 'player', turn_action }), GANGER], round);
    await show(acted({ round: 2, attacks: 1, more: true }));
    await pick('range', '0–9');
    expect(container.textContent).toContain('One more attack in this Action.');
    expect(attack().disabled).toBe(false);
    await show(acted({ round: 2, attacks: 1, more: true }), status({ rof: 1 }));
    expect(container.textContent).toContain(ATTACK_ERRORS.ROF_ONE);
    expect(attack().disabled).toBe(true);
    await show(acted({ round: 2, attacks: 2, more: false }));
    expect(container.textContent).toContain(ATTACK_ERRORS.USED);
    await show(acted({ round: 2, attacks: 2, more: false }, 3)); // a new Round
    expect(container.textContent).not.toContain(ATTACK_ERRORS.USED);
    expect(attack().disabled).toBe(false);
  });
});
