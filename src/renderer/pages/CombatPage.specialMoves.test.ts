// @vitest-environment jsdom
// #527: Special Moves of Martial Arts in the Combat window. Invented numbers; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { YourAction } from '@/components/combat/board/YourAction';
import { formLevel, moveResultText, moveText } from '@/lib/specialMoves';
import { LastResult } from '@/components/combat/board/LastResult';
import { inFight, logText, resetBoard } from './__fixtures__/board';
import { goButton, pickOption } from './__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_INJURIES_BODY, SYN_SPECIAL_MOVES } from '@shared/data/__fixtures__/syntheticCatalog';
import { ATTACK_ERRORS } from '@shared/combat/attackAction';
import { GRAPPLE_ERRORS } from '@shared/combat/grapple';
import { MOVE_ERRORS, type TurnLog } from '@shared/combat/specialMoves';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { CombatResult, CombatantView, CombatStatus, EncounterView, SpecialMoveResult } from '@shared/types/combat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const combatant = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 8, DEX: 6, BODY: 5, WILL: 6, MOVE: 6 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null, turn_log: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, must_take_cover: false,
  defeated: false, can_dodge: true, defense_spot: null, initiative: null, initiative_roll: null, grapple: null, prone: false, unconscious: false, can_move: true, ...extra,
});
const YOU = combatant('you', { kind: 'player', weapons: null, stats: {} });
const GUARD = combatant('guard', { sort: 2 });
const log = (more: Partial<TurnLog>): TurnLog => ({ round: 1, hits: [], used: [], faced: { hit: false, dodged: [] }, ...more });
const status = { inventory_character_id: null, hp: { current: 40, max: 40 }, effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, critical_injuries: [], weapons: [], shields: [] } as unknown as CombatStatus;
const roll = { stat: 6, skill: 4, d10Roll: 5, total: 15, applied_modifiers: [] } as unknown as SpecialMoveResult['roll'];
const row = (move: string) => SYN_SPECIAL_MOVES.find((r) => r.move === move)!;

let container: HTMLElement;
let root: Root;
const onDone = vi.fn(async () => undefined);
const click = (el: HTMLElement) => act(async () => { el.click(); });
const box = (text: string) => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes(text))?.querySelector('button') as HTMLButtonElement | undefined;
const problem = () => container.querySelector('#go-why')?.textContent;
const moves = () => [...container.querySelectorAll('[aria-labelledby="more-action-label"] button')].find((b) => b.textContent?.startsWith('Special Moves'));
const sheet = (skills: Record<string, number>, will = 6) =>
  api.get.mockResolvedValue({ character: { name: 'V', stats: { WILL: will }, skills: Object.entries(skills).map(([name, level]) => ({ name, level, stat: 'DEX' })) } });
const panel = async (combatants: CombatantView[], round: number | null = null, s: CombatStatus = status) => {
  const encounter = { id: 'e', campaign_id: CAMPAIGN, round, active_combatant_id: null, turn_version: 0, order: [], combatants, blast: null } as unknown as EncounterView;
  await act(async () => {
    root.render(inFight(createElement(YourAction, {
      campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter, setLastResult: () => undefined, onAttacked: onDone, status: s,
    })));
  });
  if (moves()?.getAttribute('aria-pressed') === 'false') await pickOption(container, 'more-action-label', 'Special Moves');
};

beforeEach(() => {
  vi.clearAllMocks();
  sheet({ 'Martial Arts (Karate)': 4, 'Martial Arts (Aikido)': 5 });
  api.post.mockRejectedValue(new ApiError(409, 'Stub'));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => {
    setCatalogSnapshot({ 'special-moves': SYN_SPECIAL_MOVES } as never);
    useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
    useCombatStore.setState({ combatLog: [] });
  });
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  setCatalogSnapshot({});
  useCatalogStore.setState({ snapshotVersion: null });
  resetBoard();
});

describe('the Special Moves card', () => {
  it('is not there when nobody has one of the forms; Aikido has no move here', async () => {
    sheet({ 'Martial Arts (Aikido)': 5, Brawling: 6 });
    await panel([YOU, GUARD]);
    expect(moves()).toBeUndefined();
  });

  it('strikes at the head with the injury of the head', async () => {
    await panel([YOU, GUARD]);
    await pickOption(container, 'more-move-label', 'Bone Breaking Strike');
    expect(container.textContent).toContain(row('bone_breaking').injury!);
    await click(box('At the head')!);
    expect(container.textContent).toContain('Cracked Skull');
    const strike = { attack: { hit: true, rollResult: 15, dv: 13, d10Roll: 5, stat: 6, skill: 4 }, aimed_injury: { name: 'Cracked Skull' }, special_move: 'bone_breaking' } as unknown as CombatResult;
    api.post.mockResolvedValue({ move: 'bone_breaking', attacker_id: 'you', target_id: 'guard', strike });
    expect(goButton(container).textContent).toBe('Bone Breaking Strike (Action)');
    await click(goButton(container));
    expect(api.post.mock.calls[0]).toEqual(['/api/game/special-move', { campaign_id: CAMPAIGN, attacker_id: 'you', target_id: 'guard', move: 'bone_breaking', in_reach: true, head: true }]);
    expect(logText()).toContain('Critical Injury: Cracked Skull');
    expect(onDone).toHaveBeenCalled();
    expect(box('At the head')!.getAttribute('aria-checked')).toBe('false'); // the next strike starts over
    await act(async () => { root.render(createElement(LastResult, { campaignId: CAMPAIGN })); });
    expect(container.textContent).toContain('HIT');
    expect(container.textContent).not.toContain('Aimed Shot)');
  });

  it('says what is missing: Initiative, the two hits, a second try, the STAT, the Action', async () => {
    await panel([YOU, GUARD]);
    expect(problem()).toBe(`${MOVE_ERRORS.NO_TURNS}.`);
    expect(goButton(container).disabled).toBe(true);
    await panel([{ ...YOU, turn_log: log({ hits: [{ target: 'guard', kind: 'melee' }] }) }, GUARD], 1);
    expect(problem()).toBe(`${MOVE_ERRORS.COMBO}.`);
    const hits: TurnLog['hits'] = [{ target: 'guard', kind: 'melee' }, { target: 'guard', kind: 'martial_arts' }];
    await panel([{ ...YOU, turn_log: log({ hits, used: ['armor_breaking'] }) }, GUARD], 1);
    expect(problem()).toBe(`${MOVE_ERRORS.USED}.`);
    const spent = { round: 1, count: 1, more: false } as never;
    await panel([{ ...YOU, turn_log: log({ hits }), turn_action: spent }, GUARD], 1);
    expect(problem()).toBeUndefined(); // no Action
    await pickOption(container, 'more-move-label', 'Bone Breaking Strike');
    expect(problem()).toBe(`${ATTACK_ERRORS.USED}.`);
  });

  it('Grab Escape breaks the arm that was chosen, never one that is broken (#533)', async () => {
    setCatalogSnapshot({ 'special-moves': SYN_SPECIAL_MOVES.map((m) => (m.move === 'grab_escape' ? { ...m, injury: 'Broken Arm' } : m)) } as never);
    sheet({ 'Martial Arts (Judo)': 4 });
    const hits: TurnLog['hits'] = [{ target: 'guard', kind: 'melee' }, { target: 'guard', kind: 'melee' }];
    const held = { ...YOU, turn_log: log({ hits }), grapple: { role: 'defender', other: 'guard', chokes: 0, human_shield: false } } as CombatantView;
    const hurt = { ...GUARD, critical_injuries: [{ name: 'Broken Arm', side: 'left', effect: 'x', treated: false, body_part: 'body' }] } as CombatantView;
    await panel([held, hurt], 1);
    await pickOption(container, 'more-move-label', 'Grab Escape');
    await expect(pickOption(container, 'more-side-label', 'Left')).rejects.toThrow('no choice');
    await pickOption(container, 'more-side-label', 'Right');
    api.post.mockResolvedValue({ move: 'grab_escape', attacker_id: 'you', target_id: 'guard', success: true, dv: 13, roll, injury: { name: 'Broken Arm', side: 'right' }, target: { damage: 5, hp_before: 20, hp_after: 15, dropped_by_injury: ['Gun'] } });
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).toMatchObject({ move: 'grab_escape', side: 'right' });
    expect(logText()).toContain('Critical Injury: Broken Arm (right); Drops: Gun');
  });

  it('asks for the run-up of a Flying Kick, and for reach', async () => {
    sheet({ 'Martial Arts (Taekwondo)': 3 }, 2);
    await panel([YOU, GUARD]);
    expect(problem()).toBe(`${MOVE_ERRORS.STAT}.`); // WILL 2
    await pickOption(container, 'more-move-label', 'Flying Kick');
    expect(problem()).toBe(`${MOVE_ERRORS.NOT_MOVED}.`);
    await click(box('Moved at least')!);
    expect(problem()).toBeUndefined();
    await click(box('within reach')!);
    expect(goButton(container).disabled).toBe(true);
  });

  it('an NPC goes by its own row; the GM plays the player, an Unconscious one does nothing', async () => {
    sheet({});
    useCombatStore.setState({ actorId: 'judoka' });
    const judoka = combatant('judoka', { skills: { 'Martial Arts (Judo)': 5 }, turn_log: log({ faced: { hit: false, dodged: ['you'] } }) });
    await panel([YOU, judoka], 1);
    expect(problem()).toBeUndefined();
    expect(goButton(container).disabled).toBe(false);
    await click(goButton(container));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub');
    await panel([YOU, { ...judoka, unconscious: true }], 1);
    expect(problem()).toBe(`${GRAPPLE_ERRORS.UNCONSCIOUS}: no Action.`);
  });

  it('holds the player back while the GM plays them', async () => {
    await panel([{ ...YOU, turn_log: log({ hits: [{ target: 'guard', kind: 'melee' }, { target: 'guard', kind: 'martial_arts' }] }) }, GUARD], 1, { ...status, gm_controlled: true } as CombatStatus);
    expect(goButton(container).disabled).toBe(true);
  });

  it('a shield can go in the way of a strike only', async () => {
    await panel([YOU, { ...GUARD, shield: { name: '[EXAMPLE] Shield', current: 5, max: 5, in_hand: true } as never }]);
    expect(box('in the way')).toBeUndefined();
    await pickOption(container, 'more-move-label', 'Bone Breaking Strike');
    await click(box('in the way')!);
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).toMatchObject({ interpose: true });
  });

  it('without the catalog rows it says so and offers nothing', async () => {
    act(() => { setCatalogSnapshot({}); useCatalogStore.setState({ snapshotVersion: 'none' } as never); });
    await panel([YOU, GUARD]);
    expect(container.textContent).toContain('Special Moves');
    expect(goButton(container).disabled).toBe(true);
    expect(container.textContent).not.toContain('within reach');
  });
});

describe('the texts', () => {
  it('has every number from the row', () => {
    expect(moveText('armor_breaking', { ...row('armor_breaking'), dv: 9, ablate: 7 }, false)).toMatch(/DV9.*7 SP/);
    expect(moveText('flying_kick', row('flying_kick'), false)).toMatch(/needs MOVE 4.*3 m\/yds.*2 m\/yds/);
  });

  it('says what the other moves did', () => {
    const base = { attacker_id: 'a', target_id: 'b', roll, dv: 13 };
    const t = (r: Partial<SpecialMoveResult>) => moveResultText({ ...base, ...r } as SpecialMoveResult, false, 'A', 'B');
    expect(t({ move: 'armor_breaking', success: false })).toContain('fails (');
    expect(t({ move: 'armor_breaking', success: true, ablated: [] })).toContain('no worn armor');
    expect(t({ move: 'grab_escape', success: true, injury: SYN_INJURIES_BODY[1] as never, target: { damage: 5, hp_before: 20, hp_after: 15 } as never })).toMatch(/out of the Grapple; Critical Injury: .*; 5 straight to HP \(20 → 15\)$/);
    expect(t({ move: 'counter_throw', success: true, target: { damage: 5, hp_before: 5, hp_after: 0, death_save_required: true } as never })).toContain('Prone; Death Save required');
  });

  it('counts a Skill Chip for its own form only', () => {
    const own = { character: { skills: [], stats: {} } as never, chips: [{ skill: 'Martial Arts (Judo)', level: 3 }] as never, status: null };
    expect(formLevel('counter_throw', YOU, own)).toBe(3);
    expect(formLevel('bone_breaking', YOU, own)).toBe(0);
  });
});
