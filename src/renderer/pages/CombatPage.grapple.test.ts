// @vitest-environment jsdom
// #526: Grab and Grapple in the Combat window: the panel, the tracker, a person or a body in the way of an attack. Invented data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { YourAction } from '@/components/combat/board/YourAction';
import { CarePanel } from '@/components/combat/CarePanel';
import { ammoText, heldItems } from './combatHelpers';
import { AttackOutcome } from '@/components/combat/AttackOutcome';
import { areaTargetText } from '@/lib/fireModes';
import { actText, conditionLine, grabGoals, grabItems, grabText, humanShieldText } from '@/lib/grapple';
import { allDetails, logText, resetBoard, withResult } from './__fixtures__/board';
import { goButton, openChoices, pickOption } from './__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, SYN_WEAPON_PISTOL } from '@shared/data/__fixtures__/syntheticCatalog';
import { ATTACK_ERRORS } from '@shared/combat/attackAction';
import { DAMAGE_ROUTE_ERRORS } from '@shared/combat/damageErrors';
import { GRAPPLE_ERRORS } from '@shared/combat/grapple';
import type { AreaAttackResult, AreaTargetResult, CombatResult, CombatantView, CombatStatus, EncounterView, GrabResult, HumanShieldHit } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const combatant = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 8, DEX: 6, BODY: 5 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, must_take_cover: false,
  defeated: false, can_dodge: true, defense_spot: null, initiative: null, initiative_roll: null, grapple: null, prone: false, unconscious: false, can_move: true, ...extra,
});
const YOU = combatant('you', { kind: 'player', weapons: null });
const GUARD = combatant('guard', { sort: 2 });
const THUG = combatant('thug', { sort: 3 });
const holding = (other: string, human_shield = false) => ({ role: 'attacker' as const, other, chokes: 0, human_shield });
const heldBy = (other: string, human_shield = false) => ({ role: 'defender' as const, other, chokes: 0, human_shield });
const PERSON = { name: 'Human Shield', current: 0, max: 0, in_hand: true, kind: 'human' as const, of: 'thug' };
const BODY = { name: 'Corpse shield', current: 3, max: 5, in_hand: true, kind: 'corpse' as const, of: 'thug' };
const view = (combatants: CombatantView[], more: Partial<EncounterView> = {}): EncounterView =>
  ({ id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants, blast: null, ...more }) as EncounterView;
const PISTOL = { inventory_id: 'w', name: '[EXAMPLE] Pistol', range_names: ['Pistol'], rof: 2, quality: 'standard', damage: '2d6', skill: 'Handgun', kind: 'ranged', jammed: false, equipped: true, quantity: 1 };
const status = { inventory_character_id: null, hp: { current: 40, max: 40 }, effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, critical_injuries: [], weapons: [PISTOL], shields: [] } as unknown as CombatStatus;
const pool = (total: number) => ({ stat: 6, skill: 4, d10Roll: 5, total, applied_modifiers: [] }) as unknown as GrabResult['roll'];
const grabbed = (more: Partial<GrabResult> = {}): GrabResult => ({ attacker_id: 'you', target_id: 'guard', goal: 'hold', won: true, roll: pool(15), opponent: pool(12), ...more });
const attack = { hit: true, rollResult: 15, dv: 13, d10Roll: 7, stat: 6, skill: 2 } as CombatResult['attack'];
const took: HumanShieldHit = { id: 'thug', name: '[EXAMPLE] thug', hp_before: 20, hp_after: 11, death_save_required: false, damage: { kind: 'attack', raw_damage: 13, armor_sp: 4 } as never };

let container: HTMLElement;
let root: Root;
const logged = vi.fn((...args: Parameters<ReturnType<typeof useCombatStore.getState>['setLastResult']>) => useCombatStore.getState().setLastResult(...args));
const click = (el: HTMLElement) => act(async () => { el.click(); });
const box = (text: string) => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes(text))?.querySelector('button') as HTMLButtonElement | undefined;
const render = (el: ReactElement) => act(async () => { root.render(el); });
const board = (encounter: EncounterView, s: CombatStatus) => render(withResult(CAMPAIGN, createElement(YourAction, {
  campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter, setLastResult: logged, onAttacked: async () => undefined, status: { ...s, inventory_character_id: 'c' },
})));
const form = (...combatants: CombatantView[]) => board(view(combatants), status);
const pickMore = (card: string) => pickOption(container, 'more-action-label', card);
const choose = (what: string) => pickOption(container, 'more-grapple-label', what);
/** The Grapple card, chosen. */
const panel = async (combatants: CombatantView[], more: Partial<EncounterView> = {}, s: CombatStatus = status) => {
  await board(view(combatants, more), s);
  await pickMore('Grapple');
};
const grab = async (...combatants: CombatantView[]) => {
  await form(...combatants);
  await pickOption(container, 'attack-action-label', 'Grab');
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ character: { name: 'V' } });
  api.post.mockRejectedValue(new ApiError(409, 'Stub'));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => {
    setCatalogSnapshot({ weapons: [SYN_WEAPON_PISTOL], 'range-table': SYN_RANGE_TABLE } as never);
    useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
    useNetrunningStore.setState({ state: null, defenses: [] });
    useCombatStore.setState({ combatLog: [] });
  });
});
afterEach(() => {
  resetBoard();
  act(() => { root.unmount(); });
  container.remove();
  setCatalogSnapshot({});
  useCatalogStore.setState({ snapshotVersion: null });
});

describe('the Grapple card', () => {
  it('whoever holds somebody can Choke, Throw, use them as a Human Shield or let go', async () => {
    await panel([{ ...YOU, grapple: holding('guard') }, { ...GUARD, grapple: heldBy('you') }]);
    expect(container.textContent).toContain('Holds [EXAMPLE] guard. -2 to every Action of both');
    api.post.mockResolvedValue({ combatant_id: 'you', act: 'choke', chokes: 2, target: { id: 'guard', name: '[EXAMPLE] guard', damage: 6, hp_before: 20, hp_after: 14, death_save_required: false } });
    await click(goButton(container));
    expect(api.post.mock.calls[0]).toEqual(['/api/game/grapple', { campaign_id: CAMPAIGN, combatant_id: 'you', act: 'choke' }]);
    expect(container.textContent).toContain('chokes [EXAMPLE] guard: 6 straight to HP (20 → 14); Round 2 of choking');
    expect(openChoices(container, 'more-grapple-label')).toEqual(['Choke', 'Throw', 'Human Shield', 'Let go']);
  });

  it('after the Action only letting go is left', async () => {
    const used = { round: 2, attacks: 0 as const, more: false };
    await panel([{ ...YOU, grapple: holding('guard', true), turn_action: used }, { ...GUARD, grapple: heldBy('you', true) }], { round: 2 });
    expect(container.textContent).toContain(ATTACK_ERRORS.USED);
    expect(openChoices(container, 'more-grapple-label')).toEqual(['Choke', 'Throw', 'Let go']); // a Human Shield already
    const off: boolean[] = [];
    for (const what of ['Choke', 'Throw', 'Let go']) {
      await choose(what);
      off.push(goButton(container).disabled);
    }
    expect(off).toEqual([true, true, false]);
  });

  it('whoever is held goes for the one who holds them, and gets up when Prone; Unconscious nothing', async () => {
    const others = [{ ...THUG, grapple: holding('you') }, GUARD];
    await panel([{ ...YOU, grapple: heldBy('thug'), prone: true, can_move: false }, ...others]);
    expect(container.textContent).toContain('Held by [EXAMPLE] thug · Prone · cannot move');
    api.post.mockResolvedValue({ prone: false });
    expect(goButton(container).disabled).toBe(true);
    expect(container.textContent).toContain('Held: Grab to break free.');
    await pickMore('Get up');
    await click(goButton(container));
    expect(api.post.mock.calls[0][0]).toBe(`/api/game/encounter/${CAMPAIGN}/combatants/you/get-up`);
    await panel([{ ...YOU, prone: true, unconscious: true }, GUARD]);
    expect(container.textContent).toContain(GRAPPLE_ERRORS.UNCONSCIOUS);
    await pickMore('Get up');
    expect(goButton(container).disabled).toBe(true);
    await grab({ ...YOU, grapple: heldBy('thug') }, ...others);
    api.post.mockResolvedValue(grabbed({ goal: 'break' }));
    await click(goButton(container));
    expect(api.post.mock.calls[1][1]).toMatchObject({ target_id: 'thug', goal: 'break' });
  });

  it('a character the GM plays does nothing here', async () => {
    const held = [{ ...YOU, grapple: holding('guard') }, { ...GUARD, grapple: heldBy('you') }];
    await panel(held);
    expect(goButton(container).disabled).toBe(false);
    await panel(held, {}, { ...status, gm_controlled: true });
    expect(goButton(container).disabled).toBe(true);
  });

  it('says so when nobody is in a Grapple or down', async () => {
    await panel([YOU, GUARD]);
    expect(goButton(container).disabled).toBe(true);
    expect(container.querySelector('#go-why')?.textContent).toBe('Nobody grabbed.');
    await pickMore('Get up');
    expect(container.querySelector('#go-why')?.textContent).toBe('Standing.');
  });
});

describe('the Grab card', () => {
  it('grabs to hold, and says both rolls', async () => {
    await grab(YOU, GUARD);
    api.post.mockResolvedValue(grabbed());
    await click(goButton(container));
    expect(api.post.mock.calls[0]).toEqual(['/api/game/grab', { campaign_id: CAMPAIGN, attacker_id: 'you', target_id: 'guard', goal: 'hold', in_reach: true }]);
    expect(container.textContent).toContain('[EXAMPLE] you holds [EXAMPLE] guard (1d10(5) + 6 + 4 = 15 vs 1d10(5) + 6 + 4 = 12)');
    expect(logText()).toContain('Grab, [EXAMPLE] you');
  });

  it('takes the chosen item', async () => {
    await grab(YOU, GUARD);
    await pickOption(container, 'grapple-goal-label', 'Take');
    await pickOption(container, 'grapple-item-label', 'Melee weapon');
    api.post.mockResolvedValue(grabbed({ goal: 'take', item: 'Melee weapon' }));
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).toMatchObject({ goal: 'take', item: 'melee' });
    expect(container.textContent).toContain('takes: Melee weapon');
  });

  it('out of reach nothing is sent; a refusal is shown', async () => {
    await grab(YOU, GUARD);
    await click(box('within reach')!);
    expect(goButton(container).disabled).toBe(true);
    await click(box('within reach')!);
    await click(goButton(container));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub');
  });
});

describe('what a Grab can be for', () => {
  it('depends on who is in a Grapple and what is in hand', () => {
    expect(grabGoals(YOU, GUARD, 2)).toEqual(['hold', 'take']);
    expect(grabGoals(YOU, { ...GUARD, grapple: holding('thug') }, 0)).toEqual(['break']);
    expect(grabGoals({ ...YOU, grapple: holding('thug') }, GUARD, 0)).toEqual([]);
    expect(grabGoals(YOU, undefined, 0)).toEqual([]);
  });

  it('an item somebody took can be won back from them only', () => {
    const lost = { ...status, weapons: [{ ...PISTOL, equipped: false, dropped: true, taken_by: 'guard' }] } as unknown as CombatStatus;
    expect(grabItems(YOU, GUARD, lost).at(-1)).toEqual({ value: 'w', name: '[EXAMPLE] Pistol (your own)' });
    expect(grabItems(YOU, THUG, lost).some((i) => i.value === 'w')).toBe(false);
    const bare = { ...GUARD, weapons: { ...GUARD.weapons!, melee: { quality: 'standard' as const, jammed: false, dropped: true as const, taken_by: 'thug' } } };
    expect(grabItems(bare, THUG, null).at(-1)?.value).toBe('own:melee');
    expect(heldItems({ ...GUARD, shield: PERSON }, null).map((i) => i.value)).toEqual(['ranged', 'melee']); // nobody shoots a person out of a hand
  });
});

describe('the details of a combatant', () => {
  it('shows who holds whom, and the GM sets Prone and Unconscious', async () => {
    await render(allDetails(CAMPAIGN, view([{ ...YOU, shield: PERSON, grapple: holding('thug', true) }, { ...THUG, prone: true, grapple: heldBy('you', true), can_move: false }])));
    expect(container.textContent).toContain('Holds as a Human Shield: [EXAMPLE] thug');
    expect(container.textContent).toContain('Human Shield of [EXAMPLE] you · Prone · cannot move');
    expect(container.textContent).not.toContain('HP 0/0'); // no shield with HP
    api.get.mockResolvedValue({ encounter: null });
    await click(container.querySelector<HTMLElement>('[aria-label="[EXAMPLE] thug: no longer prone"]')!);
    expect(api.post).toHaveBeenLastCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/thug/condition`, { prone: false });
    await click(container.querySelector<HTMLElement>('[aria-label="[EXAMPLE] you: unconscious"]')!);
    expect(api.post).toHaveBeenLastCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/you/condition`, { unconscious: true });
  });

  it('what an EMP put out, and that it is over (#601)', async () => {
    await render(allDetails(CAMPAIGN, view([YOU, { ...THUG, outage: [{ pieces: 2, last_round: 7 }, { pieces: 1, last_round: 9 }] }])));
    expect(container.textContent).toContain('EMP: 3 pieces out of order (until the end of Round 9)');
    api.get.mockResolvedValue({ encounter: null });
    await click(container.querySelector<HTMLElement>('[aria-label="[EXAMPLE] thug: the EMP is over"]')!);
    expect(api.post).toHaveBeenLastCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/thug/condition`, { outage: false });
  });

  it('Asleep and Machine, on the table\'s word (#600)', async () => {
    await render(allDetails(CAMPAIGN, view([YOU, { ...THUG, prone: true, unconscious: true, asleep: true }, { ...GUARD, machine: true }])));
    expect(container.textContent).toContain('Prone · Asleep');
    const press = async (who: string, what: string, body: object) => {
      api.get.mockResolvedValue({ encounter: null });
      await click(container.querySelector<HTMLElement>(`[aria-label="[EXAMPLE] ${who}: ${what}"]`)!);
      expect(api.post).toHaveBeenLastCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/${who}/condition`, body);
    };
    expect(container.querySelector('[aria-label="[EXAMPLE] you: a machine"]')).toBeNull();
    await press('thug', 'no longer asleep', { asleep: false });
    await press('guard', 'no longer a machine', { machine: false });
    await press('you', 'asleep', { asleep: true });
  });
});

describe('an attack', () => {
  const WAY = 'holds [EXAMPLE] thug in the way';

  it('offers the person in the way of a shot at the body only', async () => {
    const guard = { ...GUARD, shield: PERSON, grapple: holding('thug', true) };
    await form(YOU, guard, { ...THUG, grapple: heldBy('guard', true) });
    await click(box(WAY)!);
    await pickOption(container, 'attack-range-label', '0–');
    api.post.mockResolvedValue({ attack, defense: { mode: 'dv', dv: 13 }, human_shield: took, hp_before: 20, hp_after: 20, death_save_required: false } as CombatResult);
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).toMatchObject({ target_id: 'guard', interpose: true });
    expect(container.textContent).toContain('[EXAMPLE] thug is in the way and takes the hit: 13 against SP 4; HP 20 → 11');
    expect(logged.mock.calls[0][1]).toContain('is in the way and takes the hit');
    await click(box(WAY)!);
    await pickOption(container, 'attack-location-label', 'Head');
    expect(box(WAY)).toBeUndefined();
    expect(container.textContent).toContain(GRAPPLE_ERRORS.HEAD);
    await pickOption(container, 'attack-action-label', 'Brawling');
    expect(container.textContent).toContain(GRAPPLE_ERRORS.MELEE);
  });

  it('says the -2, and an Unconscious attacker has none', async () => {
    await form({ ...YOU, grapple: heldBy('guard') }, GUARD);
    expect(container.textContent).toContain('In a Grapple: -2 to the attack');
    await form({ ...YOU, unconscious: true }, GUARD);
    expect(container.textContent).toContain(GRAPPLE_ERRORS.UNCONSCIOUS);
    expect(goButton(container).disabled).toBe(true);
  });

  it('an NPC in a Grapple is told before the roll that a weapon needs two hands', async () => {
    setCatalogSnapshot({ weapons: [{ ...SYN_WEAPON_PISTOL, name: 'Long Gun', hands: 2 }], 'range-table': SYN_RANGE_TABLE } as never);
    act(() => { useCatalogStore.setState({ snapshotVersion: 'two-hands' } as never); });
    await form(YOU, { ...GUARD, grapple: heldBy('you') });
    await pickOption(container, 'attack-attacker-label', '[EXAMPLE] guard');
    await pickOption(container, 'attack-npc-weapon-label', 'Long Gun');
    expect(container.textContent).toContain(GRAPPLE_ERRORS.TWO_HANDED);
    expect(goButton(container).disabled).toBe(true);
  });

  it('promises no defense of somebody Unconscious', async () => {
    const line = 'The target defends with DEX';
    await form(YOU, GUARD);
    await pickOption(container, 'attack-action-label', 'Brawling');
    expect(container.textContent).toContain(line);
    await form(YOU, { ...GUARD, unconscious: true });
    expect(container.textContent).not.toContain(line);
  });

  it('a hit typed in goes to the body in the way, never to a person', async () => {
    const support = () => render(createElement(CarePanel, { campaignId: CAMPAIGN, characterName: 'V', status, setLastResult: logged, refreshFight: async () => undefined }));
    act(() => { useCombatStore.setState({ encounter: view([{ ...YOU, shield: BODY }]) }); });
    await support();
    expect(container.textContent).toContain('Interpose body (Corpse shield, HP 3/5)');
    await act(async () => { useCombatStore.setState({ encounter: view([{ ...YOU, shield: PERSON }]) }); });
    expect(container.textContent).toContain(DAMAGE_ROUTE_ERRORS.HUMAN_SHIELD);
    expect(container.textContent).not.toContain('Interpose');
  });
});

describe('texts', () => {
  it('a Grab and what follows', () => {
    expect(grabText(grabbed({ won: false }), 'A', 'B')).toContain('B gets away');
    expect(grabText(grabbed({ opponent: undefined }), 'A', 'B')).toContain('vs no resistance');
    expect(actText({ combatant_id: 'a', act: 'throw', target: { id: 'b', name: 'B', damage: 6, hp_before: 6, hp_after: 0, death_save_required: true } }, 'A', 'B')).toBe('A throws B: 6 straight to HP (6 → 0); Prone, and out of the Grapple; Death Save required');
    expect([actText({ combatant_id: 'a', act: 'release' }, 'A', 'B'), actText({ combatant_id: 'a', act: 'drop_body' }, 'A', '?')]).toEqual(['A lets go of B', 'A drops the body']);
    expect(conditionLine({ ...GUARD, shield: BODY }, () => '?')).toBe('Behind a body (HP 3/5)');
  });

  it('who took the hit for somebody, and that nothing is left to the GM', async () => {
    const line = (t: Partial<AreaTargetResult>, area: 'shell' | 'blast' = 'shell') => areaTargetText({ target_id: 'x', target_kind: 'npc', name: 'X', hp_before: 20, hp_after: 20, death_save_required: false, ...t }, { attack, area } as AreaAttackResult);
    expect(line({ human_shield: took })).toBe('X: unhurt; [EXAMPLE] thug is in the way and takes the hit: 13 against SP 4; HP 20 → 11');
    expect(line({ critical_injuries: [{ name: 'Odd' }, { name: 'Worse' }] as never })).toContain('Critical Injury: Odd, Worse');
    expect(line({ open: true }, 'blast')).toContain('the GM says whether it reaches them');
    expect(humanShieldText({ ...took, death_save_required: true, critical_injuries: [{ name: 'Odd' }, { name: 'Worse' }] as never })).toContain('Critical Injury: Odd, Worse; Death Save required');
    expect(ammoText({ ammo: { name: 'Odd', left: 3 }, attack, human_shield: took } as CombatResult)).toBe('Fired: Odd; 3 left');
    await render(createElement(AttackOutcome, { result: { attack, critical_injuries: [{ name: 'Odd' }, { name: 'Worse' }], hp_before: 0, hp_after: 0, death_save_required: true } as never }));
    expect(container.textContent).toMatch(/Critical Injury: Odd.*Critical Injury: Worse/); // #530: one line for each
    await render(createElement(AttackOutcome, { result: { attack, defense: { mode: 'dv', dv: 13 }, human_shield: took, hp_before: 20, hp_after: 20, death_save_required: false } as CombatResult }));
    expect(container.textContent).toContain('takes the hit');
  });
});
