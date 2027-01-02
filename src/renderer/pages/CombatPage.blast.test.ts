// @vitest-environment jsdom
// #524: grenades and rockets in the Attack form, and the panel for a blast that missed. All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { YourAction } from '@/components/combat/board/YourAction';
import { PlaceBlast } from '@/components/combat/PlaceBlast';
import { areaLogText, areaTargetText, coverProblem, NOBODY } from '@/lib/fireModes';
import { Board, resetBoard, withResult } from './__fixtures__/board';
import { goButton, pickOption } from './__fixtures__/pickOption';
import { LastResult } from '@/components/combat/board/LastResult';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, SYN_WEAPON_PISTOL } from '@shared/data/__fixtures__/syntheticCatalog';
import { FIRE_ERRORS } from '@shared/combat/fireModes';
import type { AreaAttackResult, AreaTargetResult, BlastView, CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';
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
const YOU = combatant('you', { kind: 'player', skills: { 'heavy weapons': 2 } });
const GANGER = combatant('ganger', { sort: 2, can_dodge: true });
const BLAST: BlastView = { id: 'b', attacker_id: 'you', attacker: '[EXAMPLE] you', weapon: '[EXAMPLE] Tube', total: 12 };
const view = (combatants: CombatantView[], blast: BlastView | null = null, round: number | null = null): EncounterView =>
  ({ id: 'e', campaign_id: CAMPAIGN, round, active_combatant_id: null, turn_version: 0, order: [], combatants, blast }) as EncounterView;
const LAUNCHER = { inventory_id: 'w', name: 'Grenade Launcher', range_names: ['Grenade Launcher'], rof: 1, quality: 'standard', damage: '6d6', skill: 'Heavy Weapons', kind: 'ranged', jammed: false, equipped: true, quantity: 1, rounds: { count: 2, size: 2 }, loaded: 'Plain' };
const GRENADE = { inventory_id: 'g', name: 'Plain (grenade)', range_names: [], rof: 1, quality: 'standard', damage: '6d6', skill: 'Athletics', kind: 'thrown', grenade: true, jammed: false, equipped: true, quantity: 1 };
const status = (weapon: object) => ({ inventory_character_id: 'c', effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, weapons: [weapon] }) as unknown as CombatStatus;
const target = (id: string, more: Partial<AreaTargetResult> = {}): AreaTargetResult =>
  ({ target_id: id, target_kind: 'npc', name: `[EXAMPLE] ${id}`, hp_before: 20, hp_after: 20, death_save_required: false, ...more });
const roll = { hit: true, rollResult: 15, dv: 13, d10Roll: 7, stat: 6, skill: 2 };

describe('explosives in the Combat window', () => {
  let container: HTMLElement;
  let root: Root;
  const logged = vi.fn((...args: Parameters<ReturnType<typeof useCombatStore.getState>['setLastResult']>) => useCombatStore.getState().setLastResult(...args));
  const field = (label: string) => container.querySelector(`[aria-labelledby="attack-${label}-label"]`);
  const pick = (label: string, option: string) => pickOption(container, `attack-${label}-label`, option);
  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!;
  const click = (el: HTMLElement) => act(async () => { el.click(); });
  const box = (name: string) => [...container.querySelectorAll('fieldset label')].find((l) => l.textContent?.startsWith(`[EXAMPLE] ${name}`))!.querySelector('button') as HTMLButtonElement;
  const cover = (name: string, hp: string) => act(async () => {
    const input = container.querySelector(`[aria-label="HP of the cover of [EXAMPLE] ${name}"]`) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, hp);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const render = (el: ReactElement) => act(async () => { root.render(el); });
  const show = (s: CombatStatus | null, e: EncounterView = view([YOU, GANGER])) => render(withResult(CAMPAIGN, createElement(YourAction, {
    campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: e, setLastResult: logged, onAttacked: async () => undefined, status: s,
  })));

  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ character: { name: 'V' } });
    api.post.mockRejectedValue(new ApiError(409, 'Stub'));
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    act(() => {
      setCatalogSnapshot({
        weapons: [{ ...SYN_WEAPON_PISTOL }, { ...SYN_WEAPON_PISTOL, name: 'Grenade Launcher', damage: '6d6', skill: 'Heavy Weapons', ammo_type: 'grenade' }],
        'range-table': [...SYN_RANGE_TABLE, { ...SYN_RANGE_TABLE[0], name: '[EXAMPLE] launcher', weapon: 'Grenade Launcher' }],
      } as never);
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

  it('a launcher asks for the range and for everybody in the blast with their cover, not for a target', async () => {
    await show(status(LAUNCHER));
    for (const label of ['target', 'location']) expect(field(label), label).toBeNull();
    await pick('range', '0–9');
    expect(container.textContent).toContain('Damage: 6d6');
    expect(goButton(container).disabled).toBe(false); // it may be aimed where nobody stands
    await click(box('you'));
    await click(box('ganger'));
    await click(container.querySelector('[aria-label="[EXAMPLE] ganger dodges"]') as HTMLElement);
    await cover('ganger', '1001');
    expect(container.textContent).toContain('Cover has 1 to 1000 HP');
    expect(goButton(container).disabled).toBe(true);
    await cover('ganger', '20');
    api.post.mockResolvedValueOnce({
      area: 'blast', attacker_id: 'you', attack: roll, damage_rolls: [3, 4], ammo: { name: 'Plain', left: 1 },
      targets: [target('ganger', { cover: { hp: 20, left: 13 } }), target('you', { hp_after: 13, damage: { raw_damage: 7, armor_sp: 0, sp_after_ablation: 0, penetrating_damage: 7 } as never })],
    } satisfies AreaAttackResult);
    await click(goButton(container));
    expect(api.post.mock.calls[0]).toEqual(['/api/game/area-attack', expect.objectContaining({
      mode: 'blast', attack_kind: 'ranged', distance: 0, weapon_inventory_id: 'w', targets: [{ id: 'you', dodge: false }, { id: 'ganger', dodge: true, cover_hp: 20 }],
    })]);
    for (const key of ['target_id', 'location', 'dodge']) expect(api.post.mock.calls[0][1]).not.toHaveProperty(key);
    expect(container.textContent).toContain('the cover holds (13 of 20 HP left)');
    expect(logged.mock.calls[0][1]).toContain('[EXAMPLE] you: 7 against SP 0; HP 20 → 13');
  });

  it('#595: a passenger dodges with their driver, in the form and where a blast lands, unless the driver did not sense it', async () => {
    const pal = combatant('pal', { sort: 3, aboard: 'bike', steered_by: { id: 'ganger', name: '[EXAMPLE] ganger' } });
    const offered = () => container.querySelector('[aria-label="[EXAMPLE] pal dodges"]') !== null;
    await show(status(LAUNCHER), view([YOU, GANGER, pal]));
    await click(box('pal'));
    expect(offered()).toBe(true);
    for (const [id, unseen, can] of [['b1', ['pal'], true], ['b2', ['ganger'], false]] as const) {
      await render(createElement(PlaceBlast, { campaignId: CAMPAIGN, encounter: view([YOU, GANGER, pal], { ...BLAST, id, unseen: [...unseen] }), onPlaced: async () => undefined }));
      await click(box('pal'));
      expect(offered(), id).toBe(can);
    }
  });

  it('a thrown grenade is one too, and an NPC can throw one whatever its weapons are', async () => {
    await show(status(GRENADE));
    expect(field('target')).toBeNull();
    await pick('range', '0–9');
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).toMatchObject({ mode: 'blast', attack_kind: 'thrown', weapon_inventory_id: 'g', targets: [] });
    const jammed = { quality: 'poor', jammed: true };
    await show(null, view([combatant('ganger', { weapons: { ranged: jammed, melee: jammed } as never }), YOU]));
    await pick('attacker', '[EXAMPLE] ganger');
    await pick('action', 'Thrown');
    await pick('npc-weapon', 'Grenade');
    await pick('range', '0–9');
    await click(goButton(container));
    expect(api.post.mock.calls[1][1]).toMatchObject({ mode: 'blast', attack_kind: 'thrown', attacker_id: 'ganger' });
    for (const key of ['weapon_name', 'weapon_inventory_id']) expect(api.post.mock.calls[1][1]).not.toHaveProperty(key);
  });

  it('no second one, and no next Turn, before the first has gone off', async () => {
    const waits = view([YOU, GANGER], BLAST, 1);
    await show(status(LAUNCHER), waits);
    await pick('range', '0–9');
    expect(container.textContent).toContain(FIRE_ERRORS.BLAST_WAITS);
    expect(goButton(container).disabled).toBe(true);
    await render(createElement(Board, { campaignId: CAMPAIGN, encounter: waits }));
    expect(button('End Turn').disabled).toBe(true);
    expect(container.textContent).toContain(FIRE_ERRORS.BLAST_WAITS);
  });

  it('the panel asks who is where it lands, sends that once and keeps what came of it', async () => {
    const onPlaced = vi.fn(async () => undefined);
    const panel = (e: EncounterView | null) => render(createElement(PlaceBlast, { campaignId: CAMPAIGN, encounter: e, onPlaced }));
    await panel(view([YOU, GANGER]));
    expect(container.textContent).toBe('');
    const waiting = view([YOU, GANGER, combatant('down', { sort: 3, defeated: true })], { ...BLAST, gm_rule: '[EXAMPLE] Odd Round' });
    act(() => { useCombatStore.getState().applyEncounter(waiting); });
    await panel(waiting);
    expect(container.textContent).toContain('[EXAMPLE] you missed with [EXAMPLE] Tube (12)');
    expect(container.textContent).toContain('[EXAMPLE] Odd Round has a rule of its own');
    expect(container.textContent).not.toContain('[EXAMPLE] down');
    await click(button('It goes off and hits nobody'));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub');
    await click(box('ganger'));
    api.post.mockResolvedValueOnce({ area: 'blast', placed: true, attacker_id: 'you', attack: { ...roll, hit: false }, targets: [target('ganger', { open: true })] } satisfies AreaAttackResult);
    await click(button('It goes off here'));
    expect(api.post.mock.calls).toEqual([
      [`/api/game/encounter/${CAMPAIGN}/blast`, { blast_id: 'b', targets: [] }], [`/api/game/encounter/${CAMPAIGN}/blast`, { blast_id: 'b', targets: [{ id: 'ganger', dodge: false }] }],
    ]);
    expect(onPlaced).toHaveBeenCalledTimes(2);
    // Settled in another tab: the form goes, and the refusal is on the board, where it can be dismissed
    onPlaced.mockImplementationOnce(async () => { useCombatStore.getState().applyEncounter(view([YOU, GANGER])); return undefined; });
    await click(button('It goes off here'));
    expect(useCombatStore.getState().error).toBe('Stub');
    await panel(view([YOU, GANGER]));
    expect(container.textContent).toBe('');
    // #784: the MISS on the board is replaced by what the blast did
    await render(createElement(LastResult, { campaignId: CAMPAIGN }));
    expect(container.textContent).toContain('the GM says whether it reaches them');
  });
});

describe('texts', () => {
  const attack = roll as AreaAttackResult['attack'];
  it('of one in the blast', () => {
    expect(areaTargetText(target('a', { cover: { hp: 5, left: 0 }, hp_after: 10, damage: { raw_damage: 10, armor_sp: 0 } as never }), attack)).toBe('[EXAMPLE] a: the cover is destroyed; 10 against SP 0; HP 20 → 10');
    expect(areaTargetText(target('a', { dodged: true, defense: { mode: 'dodge', total: 16 } as never }), attack)).toContain('out of the way');
  });
  it('of a miss, and of an empty area', () => {
    const miss: AreaAttackResult = { area: 'blast', attacker_id: 'a', attack: { ...attack, hit: false }, targets: [], waiting: BLAST };
    expect(areaLogText('V', 'Tube', miss)).toContain('It still goes off: the GM says where');
    expect(areaLogText('V', 'Tube', { ...miss, thrown: true, ammo: { name: 'Plain' } as never })).toContain('Thrown: Plain');
    expect(areaLogText('V', 'Tube', { ...miss, thrown: true })).not.toContain('in hand'); // an NPC's grenade is on no list
    expect(areaLogText('V', 'Tube', { ...miss, waiting: undefined, placed: true })).toContain('Nobody is in it');
  });
  it('of cover that cannot be sent; one of somebody no longer picked does not count', () => {
    const pick = (hp: string, hit = ['a'], there = [{ id: 'a' }]) => coverProblem({ ...NOBODY, hit: new Set(hit), cover: new Map([['a', hp]]) }, there);
    expect(['', '1', '1000'].map((hp) => pick(hp))).toEqual(['', '', '']);
    for (const hp of ['0', '1001', '-1', '1.5', 'x']) expect(pick(hp), hp).not.toBe('');
    expect(pick('x', [])).toBe('');
    expect(pick('x', ['a'], [])).toBe(''); // defeated since: nothing left on screen to correct
  });
});
