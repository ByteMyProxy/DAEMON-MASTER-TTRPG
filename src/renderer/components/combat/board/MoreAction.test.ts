// @vitest-environment jsdom
// #786: every action besides an attack as a card of "Your Action". Invented [EXAMPLE] data; network calls are stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { inFight, logText, resetBoard } from '@/pages/__fixtures__/board';
import { goButton, openChoices, pickOption } from '@/pages/__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { signalCharacterChange } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useNpcStore } from '@/state/npcStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, SYN_ROLE_ABILITIES, SYN_WEAPON_PISTOL } from '@shared/data/__fixtures__/syntheticCatalog';
import { FACEDOWN_ERRORS } from '@shared/combat/facedown';
import { ATTACK_ERRORS } from '@shared/combat/attackAction';
import { CLOSE_ERRORS } from '@shared/combat/closeCombat';
import { DRUG_ERRORS } from '@shared/rules/streetDrugs';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import type { CombatStatus, CombatantView, EncounterView } from '@shared/types/combat';
import type { DefenseView } from '@shared/types/netrun';
import type { CyberpunkCharacter } from '@shared/types/character';
import { YourAction } from './YourAction';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post' | 'patch', ReturnType<typeof vi.fn>>;
const row = (id: string, extra: object = {}) => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 }, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } },
  stats: { REF: 6, DEX: 5, BODY: 5 }, skills: {}, critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, must_take_cover: false, defeated: false, can_dodge: false,
  defense_spot: null, initiative: null, initiative_roll: null, grapple: null, prone: false, unconscious: false, burning: null, hot_zone: null, breath: null, electric: null, can_move: true, ...extra,
}) as unknown as CombatantView;
const YOU = row('you', { kind: 'player', weapons: null });
const NPC = row('npc');
const USED = { round: 2, attacks: 0, more: false };
const gun = (id: string, more: object = {}) => ({ inventory_id: id, name: `[EXAMPLE] ${id}`, range_names: ['Pistol'], rof: 2, quality: 'standard', damage: '2d6', skill: 'Handgun', kind: 'ranged', jammed: false, equipped: true, quantity: 1, ...more });
const SHIELD = { inventory_id: 's', name: '[EXAMPLE] Shield', current: 8, max: 10, equipped: false };
const status = (more: object = {}) => ({
  inventory_character_id: 'c', hp: { current: 40, max: 40 }, wound_state: 'full', armor_penalty: 0, effective_stats: { REF: 7, DEX: 6, MOVE: 5, EMP: 5, BODY: 6 }, weapons: [], shields: [], on_fire: false, speedware: null, ...more,
}) as unknown as CombatStatus;
const AT = `/api/game/encounter/${CAMPAIGN}`;

let container: HTMLElement;
let root: Root;
const text = () => container.textContent!;
const why = () => container.querySelector('#go-why')?.textContent;
const click = (el: HTMLElement) => act(async () => { el.click(); });
const go = () => click(goButton(container));
const more = (card: string) => pickOption(container, 'more-action-label', card);
const choose = (what: string, option: string) => pickOption(container, `more-${what}-label`, option);
const cardsNow = () => [...container.querySelectorAll('[aria-labelledby="more-action-label"] button')].map((b) => b.querySelector('span')!.textContent);
const marked = () => [...container.querySelectorAll('[aria-labelledby$="action-label"] [aria-pressed="true"]')].map((b) => b.querySelector('span')!.textContent);
const type = (id: string, value: string) => act(async () => {
  const el = container.querySelector<HTMLInputElement>(`#${id}`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const done = vi.fn(async () => undefined);
const show = (s: CombatStatus, combatants: CombatantView[], round: number | null = null) => act(async () => {
  const encounter = { id: 'e', campaign_id: CAMPAIGN, round, active_combatant_id: null, turn_version: 0, order: [], combatants, blast: null, ambush: null } as unknown as EncounterView;
  root.render(inFight(createElement(YourAction, { campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter, setLastResult: () => undefined, onAttacked: done, status: s })));
});

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ character: { name: 'V', skills: [{ name: 'First Aid', level: 3, stat: 'TECH' }, { name: 'Paramedic', level: 5, stat: 'TECH' }] }, encounter: null, state: null });
  api.post.mockResolvedValue({});
  api.patch.mockResolvedValue({ equipped: { id: 's' }, unequipped: [], warnings: [] });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => {
    setCatalogSnapshot({ weapons: [{ ...SYN_WEAPON_PISTOL, name: 'Spray Gun', alt_fire: { suppressive_fire: true } }], 'range-table': SYN_RANGE_TABLE } as never);
    useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
    useNetrunningStore.setState({ state: null, defenses: [] });
  });
});
afterEach(() => {
  resetBoard();
  act(() => { root.unmount(); });
  container.remove();
  setCatalogSnapshot({});
  useCatalogStore.setState({ snapshotVersion: null });
});

describe('Combat Awareness (#505)', () => {
  const solo = { name: 'V', role: 'Solo', role_ability_rank: 5, combat_awareness: { precision: 2 }, skills: [] };
  const put = vi.mocked(apiClient.put);
  const step = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  beforeEach(() => {
    act(() => { setCatalogSnapshot({ weapons: [SYN_WEAPON_PISTOL], 'range-table': SYN_RANGE_TABLE, 'role-abilities': SYN_ROLE_ABILITIES } as never); });
    api.get.mockResolvedValue({ character: solo, campaign_character_id: 'c', encounter: null, state: null });
    put.mockResolvedValue({});
  });

  it('splits the points anew: only what the rank pays can be chosen', async () => {
    await show(status(), [YOU, NPC], 2);
    await more('Combat Awareness');
    expect(text()).toContain('1 of 5 points left');
    expect(why()).toBe('The points are split like this already.');
    expect([step('More Sharp Beak').disabled, step('More Owl Eyes').disabled, step('Less Owl Eyes').disabled]).toEqual([true, false, true]);
    await click(step('More Owl Eyes'));
    expect(step('More Owl Eyes').disabled).toBe(true);
    expect(goButton(container).textContent).toBe('Split like this (Action)');
    await go();
    expect(put).toHaveBeenCalledWith('/api/inventory/c/combat-awareness', { split: { precision: 2, detection: 1 } });
    expect(logText()).toContain('splits the points of Combat Awareness anew');
  });

  it('a draft is not taken over by another character', async () => {
    await show(status(), [YOU, NPC], 2);
    await more('Combat Awareness');
    await click(step('More Owl Eyes'));
    api.get.mockResolvedValue({ character: { ...solo, combat_awareness: {} }, campaign_character_id: 'd', encounter: null, state: null });
    await act(async () => { signalCharacterChange(); });
    expect(text()).toContain('5 of 5 points left');
  });

  it('is free before Initiative, off once the Action is used, and not there for an enemy', async () => {
    await show(status(), [YOU, NPC]);
    await more('Combat Awareness');
    await click(step('More Owl Eyes'));
    expect(goButton(container).textContent).toBe('Split like this');
    await show(status(), [{ ...YOU, turn_action: USED }, NPC], 2);
    expect(goButton(container).disabled).toBe(true);
    act(() => useCombatStore.setState({ actorId: 'npc', targetId: 'you' }));
    expect(cardsNow()).not.toContain('Combat Awareness');
  });
});

describe('the cards', () => {
  it('one is marked, its choices stand in the place of those of the attack, and the attack comes back', async () => {
    await show(status({ weapons: [gun('a')] }), [YOU, NPC]);
    expect(text()).toContain('Aim at');
    expect(marked()).toEqual(['[EXAMPLE] a']);
    const card = [...container.querySelectorAll<HTMLButtonElement>('[aria-labelledby="more-action-label"] button')].find((b) => b.textContent?.startsWith('Get up'))!;
    card.focus();
    await click(card);
    expect(document.activeElement).toBe(card); // not drawn anew
    expect(marked()).toEqual(['Get up']);
    expect(text()).not.toContain('Aim at');
    expect(container.querySelector('[data-odds]')).toBeNull();
    expect(container.querySelector('[aria-labelledby="attack-target-label"]')).toBeNull();
    await pickOption(container, 'attack-action-label', '[EXAMPLE] a');
    expect(text()).toContain('Aim at');
  });

  it('another one who acts starts with their attack', async () => {
    await show(status(), [YOU, NPC]);
    await more('Get up');
    await act(async () => { useCombatStore.getState().setActor('npc'); });
    expect(marked()).toEqual(['Ranged']);
    expect(goButton(container).textContent).toContain('Shoot');
  });

  it('nothing is done with an Action that is used, by somebody Unconscious, or while the GM plays the character', async () => {
    const down = { ...YOU, prone: true };
    await show(status(), [{ ...down, turn_action: USED } as CombatantView, NPC], 2);
    await more('Get up');
    expect(why()).toBe(`${ATTACK_ERRORS.USED}.`);
    await show(status(), [{ ...down, unconscious: true } as CombatantView, NPC], 2);
    expect(why()).toContain('Unconscious');
    await show(status({ gm_controlled: true }), [down, NPC], 2);
    expect(why()).toBe(`${CONTROL_ERRORS.GM}.`);
    await show(status(), [down, NPC], 2);
    await go();
    expect(api.post).toHaveBeenCalledWith(`${AT}/combatants/you/get-up`);
    expect(logText()).toContain('[EXAMPLE] you gets up');
    expect(done).toHaveBeenCalled();
  });

  it('a refusal is shown and nothing is logged', async () => {
    api.post.mockRejectedValue(new ApiError(409, 'Stub'));
    await show(status(), [{ ...YOU, prone: true } as CombatantView, NPC]);
    await more('Get up');
    await go();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub');
    expect(logText()).toBe('');
    expect(done).toHaveBeenCalled(); // what is on screen may be old
  });
});

it('into a vehicle with an Action, out of it without one, and the vehicle of somebody else is started (#590)', async () => {
  const van = row('van', { defense_spot: '', stats: {}, vehicle: { move: 20 } });
  await show(status({ vehicles: [] }), [YOU, NPC, van], 2);
  await more('Get in');
  await go();
  expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/board`, { vehicle_id: 'van' });
  const inside = { ...YOU, aboard: 'van' } as CombatantView;
  await show(status({ vehicles: [] }), [inside, NPC, van], 2);
  await more('Start vehicle');
  await go();
  expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/start-vehicle`, { vehicle_id: 'van' });
  await show(status({ vehicles: [] }), [{ ...inside, turn_action: USED } as CombatantView, NPC, van], 2);
  await more('Get out');
  await go();
  expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/condition`, { aboard: null });
});

describe('ramming (#591)', () => {
  const van = row('van', { defense_spot: '', stats: {}, hp: { current: 40, max: 40 }, vehicle: { move: 20, moving: true } });
  const driver = { ...YOU, aboard: 'van', driving: { item: 'van', name: 'Van', move: 20 } } as CombatantView;
  const result = { vehicle: { id: 'van', name: '[EXAMPLE] van' }, driver: '[EXAMPLE] you', target: { id: 'npc', name: '[EXAMPLE] npc', kind: 'person' }, hits: [], rolled: 13, goes_on: true, may_be_on_top: true };
  it('the target, who dodges unless somebody says no, then may be on top of it; or cover with HP', async () => {
    await show(status({ vehicles: [] }), [driver, NPC, van]);
    await more('Ram');
    api.post.mockResolvedValue(result);
    await go();
    expect(api.post).toHaveBeenCalledWith('/api/game/ram', { campaign_id: expect.any(String), vehicle_id: 'van', target_id: NPC.id, dodge: true });
    expect(logText()).toContain('13 damage to both');
    const top = [...document.querySelectorAll('button')].find((b) => b.textContent === 'On top of it')!;
    await act(async () => { top.click(); });
    expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/${NPC.id}/condition`, { aboard: 'van', outside: true });
    await choose('ram', 'Cover');
    expect(why()).toContain('HP of the cover');
  });
  it('on top of it: in with an Action, or off', async () => {
    await show(status({ vehicles: [] }), [{ ...YOU, aboard: 'van', outside: true } as CombatantView, NPC, van], 2);
    await more('Get in or off');
    await go();
    expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/board`, { vehicle_id: 'van' });
    const off = [...document.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Get off'))!;
    await act(async () => { off.click(); });
    expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/condition`, { aboard: null });
  });
});

describe('a vehicle (#589)', () => {
  const CAR = { inventory_id: 'car', name: '[EXAMPLE] Cart', destroyed: false, move: 20 };
  it('is chosen and started, with or without plugs; the driver stops it, and has no Run', async () => {
    await show(status({ vehicles: [{ ...CAR, inventory_id: 'wreck', name: '[EXAMPLE] Wreck', destroyed: true }, CAR] }), [YOU, NPC], 2);
    await more('Start vehicle');
    expect(text()).toContain('on top of the queue');
    await choose('vehicle', '[EXAMPLE] Wreck');
    expect(why()).toBe('Destroyed.');
    await choose('vehicle', '[EXAMPLE] Cart');
    await go();
    expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/start-vehicle`, { inventory_id: 'car' });
    expect(logText()).toContain('[EXAMPLE] you starts [EXAMPLE] Cart: MOVE 20');
    await click(container.querySelector<HTMLElement>('[role="checkbox"]')!);
    await go();
    expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/start-vehicle`, { inventory_id: 'car', plugs: true });
    await show(status({ vehicles: [CAR], effective_stats: { REF: 7, DEX: 6, MOVE: 20, EMP: 5, BODY: 6 } }), [{ ...YOU, driving: { item: 'car', name: '[EXAMPLE] Cart', move: 20 } } as CombatantView, NPC], 2);
    expect(text()).toContain('MOVE 20');
    await go();
    expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/stop-vehicle`);
    await more('Run');
    expect(why()).toBe('Nobody Runs while they drive.');
  });
  it('an NPC at the wheel has one hand for a two-handed weapon', async () => {
    act(() => { setCatalogSnapshot({ weapons: [{ ...SYN_WEAPON_PISTOL, name: '[EXAMPLE] Long Gun', hands: 2 }], 'range-table': SYN_RANGE_TABLE } as never); });
    const shooter = { ...NPC, weapons: { ranged: { quality: 'standard', jammed: false, name: '[EXAMPLE] Long Gun' }, melee: { quality: 'standard', jammed: false } } };
    const reason = async (more: object) => { await show(status(), [YOU, { ...shooter, ...more } as CombatantView]); await act(async () => { useCombatStore.getState().setActor('npc'); }); return text().includes(CLOSE_ERRORS.HANDS); };
    expect(await reason({})).toBe(false);
    expect(await reason({ driving: { item: 'i', name: 'Cart', move: 9 } })).toBe(true);
  });
  it('Run takes the Action', async () => {
    await show(status(), [YOU, NPC], 2);
    await more('Run');
    await go();
    expect(api.post).toHaveBeenCalledWith(`${AT}/combatants/you/run`);
  });
});

describe('a shield', () => {
  const send = () => api.patch.mock.calls.at(-1);
  it('is taken in hand and dropped with an Action, and a hand too few is said', async () => {
    api.patch.mockResolvedValue({ equipped: { id: 's' }, unequipped: [], warnings: ['two_handed_weapon'] });
    await show(status({ shields: [SHIELD] }), [YOU, NPC], 2);
    await more('Shield');
    expect(goButton(container).textContent).toBe('Take in hand (Action)');
    await go();
    expect(send()).toEqual(['/api/inventory/c/items/s', { equipped: true }]);
    expect(logText()).toMatch(/Take in hand, \[EXAMPLE\] Shield\. Not enough free hands/);
    await show(status({ shields: [{ ...SHIELD, equipped: true }] }), [{ ...YOU, turn_action: USED } as CombatantView, NPC], 2);
    expect([goButton(container).textContent, why()]).toEqual(['Drop (Action)', `${ATTACK_ERRORS.USED}.`]);
  });

  it('a popup shield comes out without one; one that is broken or taken does not', async () => {
    const popup = { ...SHIELD, held_in: 'Arm', usable: true };
    const used = [{ ...YOU, turn_action: USED } as CombatantView, NPC];
    await show(status({ shields: [popup] }), used, 2);
    await more('Shield');
    expect([goButton(container).textContent, goButton(container).disabled]).toEqual(['Bring out', false]);
    await show(status({ shields: [{ ...popup, current: 0, usable: false }] }), used, 2);
    expect(goButton(container).disabled).toBe(true);
    await show(status({ shields: [{ ...SHIELD, dropped: true, taken_by: 'npc' }] }), [YOU, NPC], 2);
    expect(why()).toBe('[EXAMPLE] npc took it: it takes a Grab to get it back.');
  });

  it('an NPC has its own', async () => {
    useCombatStore.setState({ actorId: 'npc' });
    await show(status(), [YOU, { ...NPC, shield: { name: 'Shield', current: 5, max: 5, in_hand: false } } as CombatantView]);
    await more('Shield');
    await go();
    expect(api.post).toHaveBeenCalledWith(`${AT}/combatants/npc/shield`, { in_hand: true });
  });
});

describe('ammunition', () => {
  const loads = [{ item_id: 'x', name: 'Plain', rounds: 20 }, { item_id: 'y', name: 'Hot', rounds: 5 }];
  it('goes into the weapon that needs it, the kind that was in it first, or comes out', async () => {
    await show(status({ weapons: [gun('full', { rounds: { count: 8, size: 8 }, loaded: 'Plain', loads }), gun('low', { rounds: { count: 1, size: 8 }, loaded: 'Hot', loads })] }), [YOU, NPC]);
    await more('Reload');
    expect(goButton(container).textContent).toBe('Reload [EXAMPLE] low (Action)');
    await go();
    expect(api.post).toHaveBeenLastCalledWith('/api/inventory/c/weapons/low/reload', { item_id: 'y' });
    expect(logText()).toContain('[EXAMPLE] you reloads [EXAMPLE] low with Hot');
    await choose('gun', '[EXAMPLE] full');
    expect(why()).toBe('It is fully loaded.');
    await choose('ammo', 'Hot');
    expect(goButton(container).disabled).toBe(false);
    await choose('ammo', 'Nothing');
    await go();
    expect(api.post).toHaveBeenLastCalledWith('/api/inventory/c/weapons/full/reload', { item_id: null });
  });

  it('a battery pack is changed for the spare one, and never unloaded (#603)', async () => {
    await show(status({ weapons: [gun('zap', { battery: true, rounds: { count: 2, size: 8 }, loads: [{ item_id: 'p', name: 'Spare', rounds: 8 }] })] }), [YOU, NPC]);
    await more('Reload');
    expect(container.textContent).toContain('2/8 shots');
    expect(container.textContent).not.toContain('take the rounds out');
    await go();
    expect(api.post).toHaveBeenLastCalledWith('/api/inventory/c/weapons/zap/reload', { item_id: 'p' });
  });

  it('a reload of two Actions says which one comes next, and the log what was done (#602)', async () => {
    const rail = (reload: object) => status({ weapons: [gun('rail', { rounds: { count: 0, size: 1 }, empty: true, loads, reload: { of: 2, ...reload } })] });
    await show(rail({ done: 0 }), [YOU, NPC]);
    await more('Reload');
    await choose('ammo', 'Hot');
    expect(goButton(container).textContent).toContain('Action 1 of 2');
    api.post.mockResolvedValueOnce({ items: [], loaded: false, reload: { done: 1, of: 2 } });
    await go();
    expect(logText()).toContain('[EXAMPLE] you reloads [EXAMPLE] rail: Action 1 of 2');
    expect(logText()).not.toContain('with Hot');
    await show(rail({ done: 1, with: 'Hot' }), [YOU, NPC]);
    await choose('ammo', 'Hot');
    expect(goButton(container).textContent).toContain('Action 2 of 2');
    await choose('ammo', 'Plain'); // begins again
    expect(goButton(container).textContent).toContain('Action 1 of 2');
  });

  it('several kinds for a magazine nobody loaded yet: the player says which', async () => {
    await show(status({ weapons: [gun('new', { rounds: { count: 0, size: 8 }, empty: true, loads })] }), [YOU, NPC]);
    await more('Reload');
    expect(why()).toBe('Choose the ammunition.');
  });

  it('a built-in gun takes one round', async () => {
    const single = loads.map(({ item_id, name }) => ({ item_id, name })); // what the server says for such a gun
    await show(status({ weapons: [gun('arm', { empty: true, loads: single })] }), [YOU, NPC]);
    await more('Reload');
    expect(text()).not.toContain('undefined');
    await go();
    expect(api.post).toHaveBeenLastCalledWith('/api/inventory/c/cyberware/arm/hold', { item_id: 'x' });
    await show(status({ weapons: [gun('arm')] }), [YOU, NPC]); // loaded: the card is gone, and the attack is back
    expect(cardsNow()).not.toContain('Reload');
    expect(marked()).toEqual(['[EXAMPLE] arm']);
    expect(goButton(container)).not.toBeNull();
  });
});

describe('ways to fire', () => {
  it('Suppressive Fire sets the attack up for a weapon that can', async () => {
    await show(status({ weapons: [gun('a'), gun('auto', { skill: 'Shoulder Arms', suppressive: true, untracked: true })] }), [YOU, NPC]);
    await more('Suppressive Fire');
    expect(marked()).toEqual(['[EXAMPLE] auto', 'Suppressive Fire']);
    expect(goButton(container).textContent).toBe('Suppressive Fire');
    expect(text()).toContain('at everybody in the area');
    expect(cardsNow()).not.toContain('Shotgun shell');
    await pickOption(container, 'attack-fire-label', 'Single');
    expect(marked()).toEqual(['[EXAMPLE] auto']);
  });

  it('also for an NPC with a catalog weapon; one with too few rounds says so and can still be chosen', async () => {
    useCombatStore.setState({ actorId: 'npc' });
    await show(status(), [YOU, NPC]);
    expect(cardsNow()).not.toContain('Suppressive Fire');
    await pickOption(container, 'attack-npc-weapon-label', 'Spray Gun');
    await more('Suppressive Fire');
    expect(goButton(container).textContent).toBe('Suppressive Fire');
    await act(async () => { useCombatStore.getState().setActor('you'); });
    await show(status({ weapons: [gun('auto', { suppressive: true, rounds: { count: 3, size: 25 } })] }), [YOU, NPC]);
    await more('Suppressive Fire');
    expect(goButton(container).disabled).toBe(true);
    expect(text()).toContain('Magazine: 3 of 25');
  });
});

describe('first aid', () => {
  const hurt = status({ hp: { current: 10, max: 40 }, wound_state: 'serious' });
  const result = { success: true, roll: 16, dv: 13, hp_before: 10, hp_after: 10 };

  it('of the character goes by the better skill of the sheet, also while the GM plays them', async () => {
    api.post.mockResolvedValue(result);
    await show({ ...hurt, gm_controlled: true } as CombatStatus, [YOU, NPC]);
    await more('First aid');
    expect(text()).toContain('Has to beat DV 13');
    expect(container.querySelector('#more-aid-tech')).toBeNull();
    await go();
    expect(api.post).toHaveBeenLastCalledWith('/api/game/stabilize', { campaign_id: CAMPAIGN, combatant_id: 'you', skill: 'Paramedic' });
    expect(logText()).toContain('[EXAMPLE] you: Stabilize (Paramedic): SUCCESS (roll 16 vs DV 13)');
  });

  it('of an NPC goes by its row, and asks for a TECH nobody entered', async () => {
    api.post.mockResolvedValue(result);
    useCombatStore.setState({ actorId: 'npc' });
    await show(hurt, [YOU, { ...NPC, skills: { 'First Aid': 2 } } as CombatantView]);
    await more('First aid');
    expect(why()).toBe('Their TECH is not known: type it, 1 to 20.');
    await type('more-aid-tech', '7');
    await go();
    expect(api.post).toHaveBeenLastCalledWith('/api/game/stabilize', { campaign_id: CAMPAIGN, combatant_id: 'npc', skill: 'First Aid', actor_tech: 7 });
    expect(container.querySelector('#more-aid-level')).toBeNull(); // on their row
  });
});

describe('what is on the ground, jammed or on fire', () => {
  it('is picked up unless somebody has it', async () => {
    await show(status({ weapons: [gun('lost', { equipped: false, dropped: true }), gun('gone', { equipped: false, dropped: true, taken_by: 'npc' })] }), [YOU, NPC]);
    await more('Pick up');
    await go();
    expect(api.patch).toHaveBeenLastCalledWith('/api/inventory/c/items/lost', { equipped: true });
    await choose('item', '[EXAMPLE] gone');
    expect(why()).toContain('it takes a Grab');
  });

  it('of an NPC too', async () => {
    useCombatStore.setState({ actorId: 'npc' });
    await show(status(), [YOU, { ...NPC, burning: 2, weapons: { ranged: { quality: 'poor', jammed: true }, melee: { quality: 'standard', jammed: false, dropped: true } } } as CombatantView]);
    await more('Pick up');
    await go();
    await more('Clear jam');
    await go();
    await more('Put out fire');
    await go();
    expect(api.post.mock.calls).toEqual([
      [`${AT}/combatants/npc/pick-up`, { attack_kind: 'melee' }], [`${AT}/combatants/npc/clear-jam`, { attack_kind: 'ranged' }], [`${AT}/combatants/npc/put-out`],
    ]);
  });

  it('a jam of the character, and a burning cyberdeck, also while the GM plays them', async () => {
    await show(status({ weapons: [gun('a', { jammed: true })], on_fire: true }), [YOU, NPC]);
    await more('Clear jam');
    await go();
    expect(api.post).toHaveBeenLastCalledWith('/api/game/clear-jam', { campaign_id: CAMPAIGN, inventory_id: 'a' });
    await show(status({ on_fire: true, gm_controlled: true }), [YOU, NPC]);
    await more('Put out fire');
    await go();
    expect(api.post).toHaveBeenLastCalledWith(`${AT}/combatants/you/put-out`);
  });
});

it('Speedware is switched on, and says when that comes too late for Initiative', async () => {
  const speedware = { name: '[EXAMPLE] Coil', kind: 'activated', bonus: 3, active: false, cooldown_hours: 0 };
  await show(status({ speedware }), [{ ...YOU, initiative: 12 } as CombatantView, NPC], 2);
  await more('Speedware');
  expect(text()).toContain('yours is already rolled');
  await go();
  expect(api.post).toHaveBeenLastCalledWith('/api/game/speedware', { campaign_id: CAMPAIGN });
});

it('a Facedown: no Action, the modifiers of the bar, and why it is not possible (#626)', async () => {
  const side = (total: number) => ({ cool: 5, reputation: 0, modifier: 0, total, applied_modifiers: [], d10Roll: total - 5 });
  api.post.mockResolvedValue({ id: 'f', name: '[EXAMPLE] npc', player: side(12), opponent: side(9), outcome: 'player', at: 'x' });
  await show(status(), [{ ...YOU, turn_action: USED } as CombatantView, NPC], 2);
  await more('Facedown');
  await go();
  expect(api.post).toHaveBeenCalledWith('/api/game/facedown', { campaign_id: CAMPAIGN, opponent_id: 'npc' });
  expect(logText()).toContain('You 12 (COOL 5 + 0 Reputation, die 7) vs [EXAMPLE] npc 9');
  await show(status({ facedown: { last: null, fears: [], done: null, decided: ['npc'] } }), [YOU, NPC], 2);
  expect(why()).toBe(`${FACEDOWN_ERRORS.DECIDED}.`);
  await show(status(), [YOU, { ...NPC, unconscious: true } as CombatantView], 2);
  expect(why()).toBe('Nobody to face down.');
});

it('the chance knows whom the actor is afraid of (#626)', async () => {
  const odds = () => container.querySelector('[data-odds]')!.textContent;
  await show(status(), [YOU, NPC]);
  await pickOption(container, 'attack-action-label', 'Grab');
  await act(async () => { container.querySelector<HTMLElement>('[role="checkbox"]')?.click(); });
  const beaten = async (fears: object[]) => {
    await act(async () => {
      const encounter = { id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants: [YOU, NPC], blast: null, ambush: null, fears } as unknown as EncounterView;
      root.render(inFight(createElement(YourAction, { campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter, setLastResult: () => undefined, onAttacked: done, status: status() })));
    });
    return odds();
  };
  expect([await beaten([]), await beaten([{ by: 'you', of: 'npc' }]), await beaten([{ by: 'npc', of: 'you' }])]).toEqual([expect.stringMatching(/against 1d10 \+5$/), expect.stringMatching(/against 1d10 \+7 \(5 \+ 2\)$/), expect.stringMatching(/against 1d10 \+5$/)]);
});

it('Defenses are used with their own buttons', async () => {
  act(() => { useNetrunningStore.setState({ defenses: [{ id: 'd', name: '[EXAMPLE] Gate', architecture: 'x', kind: 'active', controller: 'agent', can_counter: false }] as unknown as DefenseView[] }); });
  await show(status(), [YOU, NPC]);
  await more('Defenses');
  expect(container.querySelector('section[aria-label="Defenses"]')).not.toBeNull();
  expect(goButton(container)).toBeNull();
  expect(openChoices(container, 'more-action-label')).toContain('Defenses');
});

it('an ambush of a character the GM plays is refused, unless they are the victim', async () => {
  await show(status({ gm_controlled: true }), [YOU, NPC]);
  await more('Ambush');
  expect(why()).toBe(`${CONTROL_ERRORS.GM}.`);
  await click(container.querySelector<HTMLElement>('[aria-label="[EXAMPLE] npc: Lie in ambush"]')!);
  await click(container.querySelector<HTMLElement>('[aria-label="[EXAMPLE] you: Are ambushed"]')!);
  expect(goButton(container).disabled).toBe(false);
});

describe('stasis (#540)', () => {
  const PUMP = { item_id: 'p', name: 'Chill Case', kind: 'pump', quantity: 1, broken: false, occupied: false, charges: 1, max_charges: 1, refuel_eb: 40 };
  const DOC = row('doc', { npc_id: 'n', stats: { REF: 6 } });
  const npcs = (role: string) => act(async () => { useNpcStore.setState({ npcs: [{ id: 'n', campaign_id: CAMPAIGN, name: 'Doc', role, role_ability_rank: 4 }] as never, isLoading: false }); });
  afterEach(() => { useNpcStore.setState({ npcs: [] }); });

  it('is a card for a Medtech only', async () => {
    await npcs('Solo');
    await show(status({ stasis_gear: [PUMP] }), [YOU, NPC, DOC]);
    expect(cardsNow()).not.toContain('Stasis'); // V is a Solo
    await act(async () => { useCombatStore.getState().setActor('doc'); });
    expect(cardsNow()).not.toContain('Stasis');
    await npcs('Medtech');
    expect(cardsNow()).toContain('Stasis');
  });

  it('is a card for somebody who was a Medtech before, too (#503)', async () => {
    const gains = Array.from({ length: 4 }, () => ({}));
    api.get.mockResolvedValue({ character: { name: 'V', role: 'Solo', role_ability_rank: 4, role_ranks: [{ role: 'Medtech', gains }, { role: 'Solo', gains }], skills: [] }, encounter: null, state: null });
    await show(status({ stasis_gear: [PUMP] }), [YOU, NPC]);
    expect(cardsNow()).toContain('Stasis');
  });

  it('an NPC puts the target in: with their word when they are awake, the numbers only for a roll', async () => {
    await npcs('Medtech');
    await show(status({ stasis_gear: [PUMP] }), [YOU, NPC, DOC]);
    await act(async () => { useCombatStore.getState().setActor('doc'); useCombatStore.getState().setTarget('npc'); });
    await more('Stasis');
    expect(why()).toContain('awake');
    await click(container.querySelector('[data-more="stasis"] [role="checkbox"]')!);
    expect(why()).toBeFalsy();
    await choose('stasis', 'Their own Cryotank');
    expect(why()).toContain('TECH');
    await type('stasis-tech', '6');
    await type('stasis-level', '4');
    api.post.mockResolvedValueOnce({ patient: 'npc', by: 'Doc', device: 'Chill Vat', kind: 'tank', success: true, roll: 15, dv: 12 });
    await go();
    expect(api.post).toHaveBeenCalledWith('/api/game/stasis', { campaign_id: CAMPAIGN, patient_id: 'npc', gear: 'tank', combatant_id: 'doc', actor_tech: 6, skill_level: 4, willing: true });
    expect(logText()).toContain('Medical Tech 15 vs DV 12: in stasis');
  });
});

describe('Trauma Team (#542)', () => {
  const covered = (tier: string | null) => { api.get.mockResolvedValue({ character: { name: 'V', skills: [], ...(tier ? { living: { trauma_team: { tier } } } : {}) }, encounter: null, state: null }); };
  const HURT = { hp: { current: 5, max: 40 }, critical_injuries: [], stabilized: false, stasis: null };
  const callIs = (trauma_team: object | null) => act(async () => {
    const encounter = { id: 'e', campaign_id: CAMPAIGN, round: 2, active_combatant_id: null, turn_version: 0, order: [], combatants: [YOU, NPC], blast: null, ambush: null, trauma_team } as unknown as EncounterView;
    root.render(inFight(createElement(YourAction, { campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter, setLastResult: () => undefined, onAttacked: done, status: status(HURT) })));
  });

  it('is a card for a character with coverage only', async () => {
    covered(null);
    await show(status(HURT), [YOU, NPC], 2);
    expect(cardsNow()).not.toContain('Trauma Team');
  });

  it('is called by whoever acts, in a fight with Rounds, for somebody hurt', async () => {
    covered('silver');
    await show(status({ ...HURT, hp: { current: 40, max: 40 } }), [YOU, NPC], 2);
    await more('Trauma Team');
    expect(why()).toContain('injured');
    await show(status(HURT), [YOU, NPC]);
    expect(why()).toContain('Roll Initiative first');
    await show(status(HURT), [YOU, NPC], 2);
    expect([why(), text()]).toEqual([undefined, expect.stringContaining('All treatment but Surgery is paid for')]);
    api.post.mockResolvedValueOnce({ tier: 'silver', roll: 3, sides: 6, by: '[EXAMPLE] you' });
    await go();
    expect(api.post).toHaveBeenCalledWith('/api/game/trauma-team', { campaign_id: CAMPAIGN, combatant_id: 'you' });
    expect(logText()).toContain('they come in 3 Rounds (1d6)');
  });

  it('says when they come, and leaves with a character who is stable', async () => {
    covered('executive');
    await callIs({ tier: 'executive', rounds_left: 2, medic: false });
    await more('Trauma Team');
    expect([goButton(container).textContent, why()]).toEqual(['Call Trauma Team (Action)', expect.stringContaining('called in this fight already')]);
    await callIs({ tier: 'executive', rounds_left: null, medic: true });
    expect([goButton(container).textContent, why()]).toEqual(['Leave with Trauma Team', expect.stringContaining('stabilized or in stasis')]);
    HURT.stabilized = true;
    await callIs({ tier: 'executive', rounds_left: null, medic: true });
    HURT.stabilized = false;
    api.post.mockResolvedValueOnce({ event: null });
    await go();
    expect(api.post).toHaveBeenCalledWith('/api/game/trauma-team/leave', { campaign_id: CAMPAIGN });
    expect(logText()).toContain('left with the character');
  });

  it('their medic has a Cryopump of their own, and no Cryotank', async () => {
    covered('silver');
    await show(status({ ...HURT, stasis_gear: [] }), [YOU, NPC, row('doc', { trauma_team: 'medic' })], 2);
    await act(async () => { useCombatStore.getState().setActor('doc'); });
    await more('Stasis');
    expect([text().includes('Their own Cryopump'), text().includes('Their own Cryotank')]).toEqual([true, false]);
  });
});

describe('sleep and coated blades (#600)', () => {
  const VIALS = [{ item_id: 'v1', name: 'Vial of Poison', quantity: 2 }, { item_id: 'v2', name: 'Vial of Biotoxin', quantity: 1 }];
  const knife = (id: string, extra: object = {}) => gun(id, { kind: 'melee', skill: 'Melee Weapon', range_names: [], coatable: true, ...extra });
  const down = { prone: true, unconscious: true, asleep: true };

  it('Wake is there only while somebody else is asleep, and asks for reach', async () => {
    await show(status(), [YOU, NPC]);
    expect(cardsNow()).not.toContain('Wake');
    await show(status(), [YOU, row('npc', down), row('other', down)]);
    await more('Wake');
    expect(goButton(container).textContent).toContain('Wake [EXAMPLE] npc (Action)');
    await choose('wake', '[EXAMPLE] other');
    const reach = container.querySelector<HTMLElement>('[role="checkbox"][aria-checked="true"]')!;
    await click(reach);
    expect(why()).toContain('reach');
    await click(container.querySelector<HTMLElement>('[role="checkbox"][aria-checked="false"]')!);
    await go();
    expect(api.post).toHaveBeenCalledWith(`${AT}/combatants/you/wake`, { target_id: 'other', in_reach: true });
    expect(logText()).toContain('[EXAMPLE] you wakes [EXAMPLE] other');
  });

  it('a vial goes on a blade in hand; the vial is chosen when there are two', async () => {
    await show(status({ weapons: [knife('k')], vials: [] }), [YOU, NPC]);
    expect(cardsNow()).not.toContain('Coat a blade');
    await show(status({ weapons: [gun('a')], vials: VIALS }), [YOU, NPC]);
    expect(cardsNow()).not.toContain('Coat a blade');
    await show(status({ weapons: [knife('k')], vials: VIALS }), [YOU, NPC]);
    await more('Coat a blade');
    expect(why()).toBe('Choose the vial.');
    await choose('vial', 'Vial of Biotoxin');
    await go();
    expect(api.post).toHaveBeenCalledWith('/api/inventory/c/weapons/k/coat', { item_id: 'v2' });
    expect(logText()).toContain('coats [EXAMPLE] k with a Vial of Biotoxin');
    await show(status({ weapons: [knife('k', { coatable: undefined, coated_with: 'Vial of Poison' })], vials: VIALS }), [YOU, NPC]);
    expect(why()).toBe('Poison on it already.');
  });
});

describe('street drugs (#611)', () => {
  const FIZZ = { inventory_id: 'd1', name: '[EXAMPLE] Fizz', quantity: 2, hours: 4, dv: 13 };
  const ZAP = { inventory_id: 'd2', name: '[EXAMPLE] Zap', quantity: 1, hours: 24, dv: 15 };
  const owns = (more: object = {}) => status({ drug_doses: [FIZZ, ZAP], airhypo: { inventory_id: 'h' }, critical_injuries: [], hurt_hand: false, ...more });
  const checks = () => [...container.querySelectorAll<HTMLElement>('[role="checkbox"]')];
  const post = (url: string) => api.post.mock.calls.filter((c) => c[0] === url).map((c) => c[1]);

  it('is there while the character owns a dose; without an Airhypo it says so', async () => {
    await show(status(), [YOU, NPC]);
    expect(cardsNow()).not.toContain('Street drug');
    await show(owns({ airhypo: null }), [YOU, NPC]);
    await more('Street drug');
    await choose('dose', FIZZ.name);
    expect(why()).toBe('It takes a working Airhypo.');
    await show(owns({ airhypo: { inventory_id: 'h', problem: CLOSE_ERRORS.HANDS } }), [YOU, NPC]);
    expect(why()).toBe(`${CLOSE_ERRORS.HANDS}.`);
  });

  it('for oneself and for somebody who wants it: an Action without a roll', async () => {
    await show(owns(), [YOU, NPC]);
    await more('Street drug');
    expect(why()).toBe('Choose the dose.');
    await choose('dose', FIZZ.name);
    expect(container.querySelector('[data-odds]')).toBeNull();
    api.post.mockResolvedValue({ dosed: { name: 'V', drug: FIZZ.name, hours_left: 4 } });
    await go();
    expect(post('/api/game/street-drug')).toEqual([{ campaign_id: CAMPAIGN, item_id: 'd1' }]);
    expect(logText()).toContain('the Primary Effect lasts 4 hours');
    await choose('who', '[EXAMPLE] npcwants');
    await click(checks()[0]);
    expect(why()).toContain('reach');
    await click(checks()[0]);
    await go();
    expect(post('/api/game/street-drug')[1]).toEqual({ campaign_id: CAMPAIGN, item_id: 'd1', patient_id: 'npc' });
  });

  it('forced on somebody: the attack of the Airhypo with the dose, its chance, and their shield in the way', async () => {
    await show(owns(), [YOU, row('npc', { shield: { name: 'Shield', current: 10, max: 10, in_hand: true } })], 2);
    await more('Street drug');
    await choose('dose', ZAP.name);
    await choose('who', '[EXAMPLE] npcdoes not');
    expect(container.querySelector('[data-odds]')!.textContent).toMatch(/\d+%/);
    await click(checks()[1]);
    api.post.mockResolvedValue({ attack: { hit: true, rollResult: { total: 15 }, dv: 9 }, defense: { mode: 'none' }, dose_wasted: ZAP.name, hp_before: 20, hp_after: 20 });
    await go();
    expect(post('/api/game/attack')).toEqual([{
      campaign_id: CAMPAIGN, encounter_id: 'e', attacker_id: 'you', target_id: 'npc', attack_kind: 'melee', in_reach: true, weapon_inventory_id: 'h', drug_inventory_id: 'd2', interpose: true,
    }]);
    expect(logText()).toContain('Zap is used up and does nothing');
  });

  it('who cannot get it, and a used Action', async () => {
    await show(owns(), [YOU, row('npc', { machine: true })], 2);
    await more('Street drug');
    await choose('dose', FIZZ.name);
    await choose('who', '[EXAMPLE] npcwants');
    expect(why()).toBe(`${DRUG_ERRORS.MACHINE}.`);
    await show(owns(), [row('you', { kind: 'player', weapons: null, turn_action: USED }), NPC], 2);
    expect(why()).toBe(`${ATTACK_ERRORS.USED}.`);
  });
});
