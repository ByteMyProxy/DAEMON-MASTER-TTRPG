// @vitest-environment jsdom
// #785: "Your Action": one panel for whatever is set up, its chance and the one button that does it. Invented [EXAMPLE] data; network calls are stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { MagazineLine } from '@/components/combat/MagazineLine';
import { resetBoard } from '@/pages/__fixtures__/board';
import { goButton, openChoices, pickOption } from '@/pages/__fixtures__/pickOption';
import { areaRollText } from '@/lib/fireModes';
import { againstText } from '@/pages/combatHelpers';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, atDv } from '@shared/data/__fixtures__/syntheticCatalog';
import type { AreaAttackResult, CombatResult, CombatStatus, CombatantView, EncounterView } from '@shared/types/combat';
import type { DefenseView } from '@shared/types/netrun';
import type { CyberpunkCharacter } from '@shared/types/character';
import { YourAction } from './YourAction';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const row = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 }, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } },
  stats: { REF: 6, DEX: 5, BODY: 5 }, skills: {}, critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, must_take_cover: false, defeated: false, can_dodge: false,
  defense_spot: null, initiative: null, initiative_roll: null, grapple: null, prone: false, unconscious: false, can_move: true, ...extra,
});
const YOU = row('you', { kind: 'player', weapons: null, skills: { Handgun: 4, Brawling: 2 } });
const view = (round: number | null, ...combatants: CombatantView[]) =>
  ({ id: 'e', campaign_id: CAMPAIGN, round, active_combatant_id: null, turn_version: 0, order: [], combatants, blast: null }) as unknown as EncounterView;
const gun = (id: string, more: object = {}) => ({ inventory_id: id, name: `[EXAMPLE] ${id}`, range_names: ['Pistol'], rof: 2, quality: 'standard', damage: '2d6', skill: 'Handgun', kind: 'ranged', jammed: false, equipped: true, quantity: 1, ...more });
const status = (...weapons: object[]) => ({
  inventory_character_id: 'c', wound_state: 'none', armor_penalty: 0, effective_stats: { REF: 7, DEX: 6, MOVE: 5, EMP: 5, BODY: 6 }, weapons, shields: [],
}) as unknown as CombatStatus;

let container: HTMLElement;
let root: Root;
const text = () => container.textContent!;
const card = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('[aria-labelledby="attack-action-label"] button')].find((b) => b.textContent?.startsWith(name))!;
const pick = (label: string, option: string) => pickOption(container, `attack-${label}-label`, option);
const pressed = (label: string) => container.querySelector(`[aria-labelledby="attack-${label}-label"] [aria-pressed="true"]`)?.querySelector('span')?.textContent;
const odds = () => container.querySelector('[data-odds]')!.textContent;
const click = (el: HTMLElement) => act(async () => { el.click(); });
const labelled = (label: string) => container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const show = (s: CombatStatus, e: EncounterView, more: object = {}) => act(async () => {
  root.render(createElement(YourAction, {
    campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: e, setLastResult: () => undefined, onAttacked: async () => undefined, status: s, ...more,
  }));
});

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ character: { name: 'V' } });
  api.post.mockRejectedValue(new ApiError(409, 'Stub'));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => {
    setCatalogSnapshot({ 'range-table': SYN_RANGE_TABLE } as never);
    useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
  });
});
const VAN = row('van', { defense_spot: '', stats: {}, weapons: null, hp: { current: 50, max: 50 }, vehicle: { move: 20 } } as Partial<CombatantView>);
it('a vehicle as the target (#590): its weak point and nothing else, no dodge, a blow lands; it never acts itself', async () => {
  await act(async () => { useCombatStore.setState({ targetId: 'van' }); });
  await show(status(gun('gun')), view(null, YOU, row('npc'), VAN, row('rider', { aboard: 'van' })));
  const areas = () => [...container.querySelectorAll('[aria-labelledby="attack-location-label"] button span:first-child')].map((e) => e.textContent);
  expect(areas()).toEqual(['Body', 'Weak point']);
  expect(text()).toContain('A vehicle cannot dodge');
  await click(card('Brawling'));
  expect(odds()).toContain('100%');
  await pick('location', 'Weak point');
  expect(odds()).toContain('100%');
  expect(text()).toContain('What gets past the SP counts 2 times');
  await show(status(gun('gun')), view(null, YOU, row('npc'), { ...VAN, vehicle: { move: 20, moving: true } } as CombatantView));
  expect(odds()).toContain('DV 21 (13 + 8)');
  await act(async () => { useCombatStore.setState({ actorId: 'van', targetId: '' }); });
  expect(pressed('location')).not.toBe('Weak point'); // the usual target is a person again
  expect(areas()).toEqual(['Body', 'Head', 'Leg', 'Held item']);
});

it('a bike its driver steers (#595): who dodges, for the bike and for a passenger, in place of what would keep them from it', async () => {
  const steered_by = { id: 'npc', name: '[EXAMPLE] npc' };
  const bike = { ...VAN, vehicle: { move: 20, moving: true }, steered_by } as CombatantView;
  const lame = [{ name: 'Lame', effect: 'You cannot dodge attacks.', treated: false, body_part: 'body' }];
  const pal = row('pal', { aboard: 'van', steered_by, critical_injuries: lame } as unknown as Partial<CombatantView>);
  for (const id of ['van', 'pal']) {
    await act(async () => { useCombatStore.setState({ targetId: id }); });
    await show(status(gun('gun')), view(null, YOU, row('npc'), bike, pal));
    await click(card('Brawling'));
    expect(text(), id).toContain('[EXAMPLE] npc steers the bike and dodges for everybody on it: DEX + Evasion + 1d10, ties go to them.');
    for (const wrong of ['cannot dodge', 'from dodging', 'The target defends']) expect(text(), id).not.toContain(wrong);
  }
  await show(status(gun('gun')), view(null, { ...YOU, aboard: 'van' } as CombatantView, row('npc'), bike, pal)); // from the same bike
  expect(text()).toContain('from dodging');
});
it('a target behind bulletproof glass (#593): said, and sent only when the window is open', async () => {
  const glass = { vehicle_id: 'van', vehicle: '[EXAMPLE] van', window: 2, left: 5, max: 9 };
  const rider = row('rider', { aboard: 'van', glass } as Partial<CombatantView>);
  await act(async () => { useCombatStore.setState({ targetId: 'rider' }); });
  await show(status(gun('gun')), view(null, YOU, VAN, rider));
  expect(text()).toContain('(window 2, HP 5/9): it takes all of a hit');
  await click(card('Brawling'));
  await click(goButton(container));
  expect(api.post.mock.calls.at(-1)![1]).not.toHaveProperty('no_glass');
  const box = [...container.querySelectorAll('label')].find((l) => l.textContent?.includes('bulletproof glass'))!.querySelector('button')!;
  await click(box);
  await click(goButton(container));
  expect(api.post.mock.calls.at(-1)![1]).toMatchObject({ no_glass: true });
  await show(status(gun('gun')), view(null, { ...YOU, aboard: 'van' } as CombatantView, VAN, rider)); // in the same vehicle
  expect(text()).not.toContain('bulletproof glass');
});

describe('a weapon of a vehicle (#594)', () => {
  const CAR = row('van', { defense_spot: '', stats: {}, weapons: null, hp: { current: 50, max: 50 }, vehicle: { item: 'car', move: 20, moving: true } } as Partial<CombatantView>);
  const ride = (id: string, seat: string, more: object = {}) => gun(id, { equipped: false, rof: 1, vehicle: { item: 'car', name: '[EXAMPLE] van', seat, ...(seat === 'driver' ? { facing: 'front' } : {}) }, rounds: { count: 4, size: 8 }, loaded: '[EXAMPLE] Round', loads: [{ item_id: 'lot', name: '[EXAMPLE] Round', rounds: 30 }], ...more });
  const guns = status(gun('own'), ride('hood', 'driver'), ride('ring', 'passenger', { hurt_hand: true, connection_problem: 'Not connected' }));
  const wheel = { driving: { item: 'car', name: 'van', move: 20 }, aboard: 'van' } as Partial<CombatantView>;

  it('is a card for the character who drives, and is not reloaded on the move', async () => {
    await act(async () => { useCombatStore.setState({ targetId: 'npc' }); });
    await show(guns, view(null, { ...YOU, ...wheel }, row('npc'), CAR));
    expect(card('[EXAMPLE] hood').textContent).toContain('on the [EXAMPLE] van, front');
    expect(card('[EXAMPLE] ring')).toBeUndefined();
    await click(card('[EXAMPLE] hood'));
    expect(text()).toContain('An onboard weapon is not reloaded while the vehicle moves.');
    const reload = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Reload')!;
    expect(reload().disabled).toBe(true);
    expect(card('Thrown')).toBeUndefined();
    await show(guns, view(null, { ...YOU, ...wheel }, row('npc'), { ...CAR, vehicle: { item: 'car', move: 20 } } as CombatantView));
    expect(reload().disabled).toBe(false);
  });

  it('is offered to an NPC next to their own, sent by its row, and reloaded by them', async () => {
    await act(async () => { useCombatStore.setState({ actorId: 'npc', targetId: 'other' }); });
    await show(guns, view(null, YOU, row('npc', { aboard: 'van' } as Partial<CombatantView>), row('other'), CAR));
    expect(card('[EXAMPLE] own')).toBeUndefined();
    await click(card('[EXAMPLE] ring'));
    expect(text()).not.toContain('Not connected');
    await pick('range', `${atDv(13) - 3}`);
    await click(goButton(container));
    expect(api.post.mock.calls.at(-1)).toEqual(['/api/game/attack', expect.objectContaining({ attacker_id: 'npc', weapon_inventory_id: 'ring', weapon_damage: '2d6' })]);
    expect(api.post.mock.calls.at(-1)![1]).not.toHaveProperty('weapon_name');
    await click([...container.querySelectorAll('button')].find((b) => b.textContent === 'Reload')!);
    expect(api.post).toHaveBeenCalledWith('/api/inventory/c/weapons/ring/reload', { item_id: 'lot', combatant_id: 'npc' });
    await act(async () => { useCombatStore.setState({ actorId: 'other', targetId: 'npc' }); });
    await act(async () => { useCombatStore.setState({ actorId: 'npc', targetId: 'other' }); });
    expect(text()).not.toContain('Magazine: 4 of 8'); // somebody else was picked in between
    await click(card('[EXAMPLE] ring'));
    expect(text()).toContain('Magazine: 4 of 8');
    await click(card('Ranged')); // their own again
    expect(text()).not.toContain('Magazine: 4 of 8');
  });
});

afterEach(() => {
  resetBoard();
  act(() => { root.unmount(); });
  container.remove();
  setCatalogSnapshot({});
  useCatalogStore.setState({ snapshotVersion: null });
});

describe('the chance', () => {
  it('is there as soon as the distance is, and follows the aim, a modifier and the Luck', async () => {
    api.get.mockResolvedValue({ character: { name: 'V', stats: { LUCK: 4 }, current_luck: 3 }, campaign_character_id: 'c' });
    await show(status(gun('a')), view(null, YOU, row('npc')));
    expect(odds()).toContain('Choose the distance');
    await pick('range', `${atDv(13) - 3}`);
    expect(odds()).toContain('Chance: 80%3+ on the die1d10 +11 against DV 13');
    await pick('location', 'Head');
    expect(odds()).toContain('1d10 +11 against DV 21 (13 + 8)');
    await click(labelled('More Luck'));
    await click(labelled('More Luck'));
    expect(odds()).toContain('1d10 +11 against DV 19 (13 + 6)');
    await click(labelled('Less Luck'));
    expect(odds()).toContain('1d10 +11 against DV 20 (13 + 7)');
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).toMatchObject({ luck_spent: 1, location: 'head' });
  });

  it('against the roll of the target up close, and none while something is unknown', async () => {
    await show(status(gun('a')), view(null, YOU, row('npc')));
    await pick('action', 'Brawling');
    expect(odds()).toContain('Beat their roll1d10 +8 against 1d10 +5');
    await show(status(gun('a')), view(null, YOU, row('npc', { stats: {} })));
    expect(odds()).toContain("—The target's DEX is not known");
    expect([goButton(container).disabled, text().includes("The target's DEX is not known.")]).toEqual([true, true]); // the server would refuse it
  });

  it('a stored weapon the catalog does not list has no quality: the server knows nothing of it', async () => {
    const old = { name: '[EXAMPLE] Old Gun', type: 'ranged', damage: '2d6', skill: 'Handgun', quality: 'excellent', equipped: true };
    await show({ ...status(), inventory_character_id: null } as unknown as CombatStatus, view(null, YOU, row('npc')), { character: { name: 'V', role: 'Solo', weapons: [old] } });
    await pick('type', 'Pistol');
    await pick('range', `${atDv(13) - 3}`);
    expect(odds()).toContain('1d10 +11 against DV 13');
  });

  it('a refused Grab keeps the modifiers; a dodge said for one target is not said for the next', async () => {
    const fast = { can_dodge: true, stats: { REF: 8, DEX: 6, BODY: 5 } };
    await show(status(gun('a')), view(null, YOU, row('npc', fast), row('other', { sort: 2, ...fast })));
    const dodges = () => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes('The target dodges'))!.querySelector<HTMLElement>('[role="checkbox"]')!;
    await click(dodges());
    expect(dodges().getAttribute('aria-checked')).toBe('true');
    act(() => { useCombatStore.getState().setTarget('other'); });
    act(() => { useCombatStore.getState().setTarget('npc'); });
    expect(dodges().getAttribute('aria-checked')).toBe('false');
    const fill = (label: string, value: string) => act(async () => {
      const input = (container.querySelector(`[aria-label="${label}"], [placeholder="${label}"]`)) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await fill('Other modifier (label)', 'Smoke');
    await fill('Other modifier value', '-3');
    await click(card('Grab'));
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).toMatchObject({ modifiers: [{ label: 'Smoke', value: -3 }] });
    expect(text()).toContain('Modifiers: 1');
  });
});

describe('what is around the choices', () => {
  const typed = (which: string) => container.querySelector<HTMLInputElement>(`#${which}`)!;
  it('stays as it is, with what was typed in it, when a Grab or a Defense is set up; and so does the focus', async () => {
    const around = { before: createElement('input', { id: 'before' }), more: createElement('input', { id: 'more' }) };
    const drone = { combatant_id: 'drone', name: '[EXAMPLE] drone', kind: 'active', controller: 'demon', ready: 'demon', weapons: [{ name: '[EXAMPLE] Blade', kind: 'melee' }] } as unknown as DefenseView;
    useNetrunningStore.setState({ defenses: [drone] });
    await show(status(gun('a')), view(null, YOU, row('npc'), row('drone', { defense_spot: 'top' })), around);
    typed('before').value = 'x';
    typed('more').value = 'y';
    const [grab, who] = [card('Grab'), container.querySelector<HTMLElement>('[aria-labelledby="attack-attacker-label"]')!];
    grab.focus();
    await click(grab);
    expect([goButton(container).textContent, document.activeElement === grab]).toEqual(['Grab [EXAMPLE] npc', true]);
    await click(card('[EXAMPLE] a'));
    act(() => { useCombatStore.getState().setActor('drone'); });
    expect(goButton(container).textContent).toContain('Attack ');
    expect(container.querySelector('[aria-labelledby="attack-attacker-label"]')).toBe(who);
    expect([typed('before').value, typed('more').value]).toEqual(['x', 'y']);
  });
});

describe('the cards', () => {
  it('say what each weapon has, and one that cannot shoot can still be chosen to be put right', async () => {
    await show(status(gun('a'), gun('b', { jammed: true, quality: 'poor', rounds: { count: 3, size: 8 }, loaded: 'Plain' })), view(1, YOU, row('npc')));
    expect(card('[EXAMPLE] a').textContent).toContain('2 left this Round');
    expect(card('[EXAMPLE] b').textContent).toContain('2d6 · Poor · 3/8 rounds · PlainJammed');
    expect(goButton(container).textContent).not.toContain('left'); // nothing can be done before the distance is there
    await pick('range', '0–9');
    expect(goButton(container).textContent).toBe('Shoot [EXAMPLE] npc (2 left)');
    await click(card('[EXAMPLE] b'));
    expect(pressed('action')).toBe('[EXAMPLE] b');
    expect([goButton(container).disabled, text().includes('The weapon is jammed.'), [...container.querySelectorAll('button')].some((b) => b.textContent?.startsWith('Clear Jam'))]).toEqual([true, true, true]);
  });

  it('exactly one is marked: a bare fist is not the gun', async () => {
    await show(status(gun('a')), view(null, YOU, row('npc')));
    expect(pressed('action')).toBe('[EXAMPLE] a');
    await pick('action', 'Brawling');
    expect(container.querySelectorAll('[aria-labelledby="attack-action-label"] [aria-pressed="true"]')).toHaveLength(1);
    expect(pressed('action')).toBe('Brawling (unarmed)');
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).not.toHaveProperty('weapon_inventory_id');
  });

  it('the distance stays with another weapon that has it, and is asked again for another target', async () => {
    const [a, b] = [row('npc'), row('other', { sort: 2 })];
    await show(status(gun('a'), gun('b')), view(null, YOU, a, b));
    await pick('range', '0–9');
    await click(card('[EXAMPLE] b'));
    expect([pressed('range'), goButton(container).disabled]).toEqual(['0–9', false]);
    act(() => { useCombatStore.getState().setTarget('other'); }); // a click on their contact card
    expect([pressed('range'), goButton(container).disabled, text().includes('Choose the range.')]).toEqual([undefined, true, true]);
  });

  it('what cannot be aimed at is off, with the reason', async () => {
    await show(status(gun('a')), view(null, YOU, row('npc', { defense_spot: 'top' })));
    expect(openChoices(container, 'attack-location-label')).toEqual(['Body', 'Head']);
    expect(text()).toContain('has none');
  });
});

describe('a refusal', () => {
  it('ends with the Turn it was given in, also when that Turn is taken back', async () => {
    const at = (turn_version: number) => ({ ...view(1, YOU, row('npc')), turn_version });
    await show(status(), at(1));
    await pick('action', 'Brawling');
    await click(goButton(container)); // the stub refuses
    expect(text()).toContain('Stub');
    await show(status(), at(1));
    expect(text()).toContain('Stub');
    await show(status(), at(2));
    expect(text()).not.toContain('Stub');
  });
});

describe('ammunition (#785)', () => {
  const line = (more: object) => act(async () => { root.render(createElement(MagazineLine, { characterId: 'c', weaponId: 'w9', rounds: { count: 2, size: 8 }, ...more } as never)); });
  const select = () => container.querySelector<HTMLSelectElement>('select[aria-label="Ammunition to reload with"]')!;
  const reload = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Reload')!;
  const [plain, biting] = [{ item_id: 'a', name: 'Plain', rounds: 9 }, { item_id: 'b', name: 'Biting', rounds: 3 }];

  it('an empty magazine is filled with what was in it, and never with another kind by itself', async () => {
    await line({ loaded: 'Biting', loads: [plain, biting] });
    await line({ rounds: { count: 0, size: 8 }, loads: [plain, biting] });
    expect(select().value).toBe('Biting');
    await line({ rounds: { count: 0, size: 8 }, loads: [plain] });
    expect([select().value, reload().disabled, text().includes('No more Biting.')]).toEqual(['', true, true]);
    await act(async () => { select().value = 'Plain'; select().dispatchEvent(new Event('change', { bubbles: true })); });
    expect(reload().disabled).toBe(false);
  });
});

describe('the texts of a result', () => {
  it('nothing defended: no DV of 0', () => {
    const attack = { hit: true, dv: 0, rollResult: 9 } as never;
    expect(againstText({ attack, defense: { mode: 'none' } } as CombatResult)).not.toContain('0');
    expect(againstText({ attack: { hit: true, dv: 13, rollResult: 15 }, defense: { mode: 'dv', dv: 13 } } as CombatResult)).toContain('13');
  });
  it('a blast that missed and was placed is no second miss', () => {
    const attack = { hit: false, dv: 13, rollResult: 9, d10Roll: 2, stat: 5, skill: 2 };
    const result = { area: 'blast', attack, targets: [], damage_rolls: [3], placed: true } as unknown as AreaAttackResult;
    expect(areaRollText(result)).toContain('The blast goes off where the GM said');
  });
});
