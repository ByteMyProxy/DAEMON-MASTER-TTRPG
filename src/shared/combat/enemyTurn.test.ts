// #787: what an NPC can do, what of the GM's answer the app takes, and what is said of the result. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { ENEMY_LINE_MAX, ENEMY_TURN_ERRORS, actionLeft, enemyOptions, enemyWeapons, goesOn, letterOf, plainLine, readEnemyTurn, readIntent, turnFacts, type EnemyTurn } from './enemyTurn.js';
import type { CombatResult, CombatantView } from '../types/combat.js';
import type { RangeTableRow, Weapon } from '../types/gamedata.js';

const view = (id: string, more: object = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, hp: { current: 30, max: 30 }, stats: { REF: 6, DEX: 6, BODY: 6 }, skills: {}, critical_injuries: [], defeated: false, defense_spot: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, shield: null, turn_action: null, grapple: null,
  prone: false, burning: null, hot_zone: null, breath: null, electric: null, unconscious: false, must_take_cover: false, ...more,
} as unknown as CombatantView);
const RANGES = [
  { name: 'p', mode: 'single', weapon: 'Pistol', bands: [{ from: 0, to: 6, dv: 13 }, { from: 7, to: 50, dv: 15 }, { from: 51, to: 100, dv: null }] },
  { name: 'r', mode: 'single', weapon: 'Rifle', bands: [{ from: 0, to: 100, dv: 15 }] },
  { name: 'ra', mode: 'autofire', weapon: 'Rifle', bands: [{ from: 0, to: 20, dv: 17 }] },
  { name: 'g', mode: 'single', weapon: 'Grenade Launcher', bands: [{ from: 0, to: 100, dv: 15 }] },
] as RangeTableRow[];
const WEAPONS = [
  { name: '[EXAMPLE] Pistol', type: 'ranged', damage: '2d6', rof: 2, skill: 'Handgun', hands: 1 },
  { name: '[EXAMPLE] Rifle', type: 'ranged', damage: '5d6', rof: 1, skill: 'Shoulder Arms', hands: 2, alt_fire: { autofire: 4 } },
  { name: '[EXAMPLE] Grenade Launcher', type: 'ranged', damage: '6d6', rof: 1, skill: 'Heavy Weapons', hands: 2 },
  { name: '[EXAMPLE] Odd Gun', type: 'ranged', damage: '2d6', rof: 1, skill: 'Handgun' },
  { name: '[EXAMPLE] Knife', type: 'melee', damage: '1d6', melee_class: 'light' },
  { name: '[EXAMPLE] No Dice', type: 'melee', melee_class: 'light' },
] as unknown as Weapon[];
const ARMS = enemyWeapons(WEAPONS, RANGES);
const known = { handFree: true, arms: 2, taken: () => false };
const options = (me: CombatantView, others = [view('B')]) => enemyOptions(me, [me, ...others], ARMS, known);
const LETTERS = new Map([['A', 'B']]);
const read = (raw: unknown, me = view('X'), others?: CombatantView[]) => readIntent(raw, LETTERS, options(me, others), 'X');
const SHOT = { act: 'attack', target: 'A', kind: 'ranged', weapon: '[EXAMPLE] Pistol', distance: 10, line: 'X aims at you.' };

describe('what an NPC can do', () => {
  it('offers catalog weapons with dice and a range, never one that hits an area', () => {
    expect(ARMS.map((w) => [w.name, w.rof, w.burst !== undefined])).toEqual([['[EXAMPLE] Pistol', 2, false], ['[EXAMPLE] Rifle', 1, true], ['[EXAMPLE] Knife', 2, false]]);
  });

  it('goes by STATs, forms and what is in the hand', () => {
    expect(options(view('X')).acts).toEqual(['attack', 'grab', 'other']);
    expect(Object.keys(options(view('X')).kinds)).toEqual(['ranged', 'melee', 'brawling']);
    expect(Object.keys(options(view('X', { skills: { 'Martial Arts (Karate)': 2 } })).kinds)).toContain('martial_arts');
    expect(options(view('X', { stats: {} })).acts).toEqual(['other']);
    expect(Object.keys(options(view('X', { stats: { REF: 6 } })).kinds)).toEqual(['ranged']);
    const hurt = options(view('X', { prone: true, burning: 2, weapons: { ranged: { quality: 'poor', jammed: true }, melee: { quality: 'standard', jammed: false, dropped: true } }, shield: { name: 'Shield', current: 5, max: 10, in_hand: false } }));
    expect(hurt.acts).toEqual(['attack', 'grab', 'get_up', 'clear_jam', 'pick_up', 'put_out', 'shield', 'other']);
    expect(Object.keys(hurt.kinds)).toEqual(['brawling']);
    expect(enemyOptions(view('X', { weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false, dropped: true, taken_by: 'B' } } }), [view('B')], ARMS, { ...known, taken: (by) => by === 'B' }).dropped).toEqual([]);
  });

  it('Trauma Team goes for neither their client nor each other, with nothing but what they carry (#542)', () => {
    const armed = (ranged: object) => view('X', { trauma_team: 'crew', weapons: { ranged: { quality: 'standard', jammed: false, ...ranged }, melee: { quality: 'standard', jammed: false } } });
    const others = [view('B', { kind: 'player' }), view('C', { trauma_team: 'medic' }), view('D')];
    const mine = options(armed({ name: '[EXAMPLE] Pistol' }), others);
    expect([mine.targets.map((t) => t.id), mine.kinds.ranged?.map((w) => w.name), mine.kinds.melee]).toEqual([['D'], ['[EXAMPLE] Pistol'], undefined]);
    expect(options(armed({}), others).kinds.ranged).toBeUndefined();
    expect(options(view('X'), others).targets).toHaveLength(3);
  });

  it('a heavy exotic only for who has the BODY or a mount, never aimed where its text forbids it; one that only fires bursts is played by hand (#602)', () => {
    const heavy = (name: string, exotic_rules: object) => ({ name, type: 'exotic', counterpart: '[EXAMPLE] Rifle', damage: '5d6', rof: 1, skill: 'Shoulder Arms', hands: 2, exotic_rules }) as unknown as Weapon;
    const arms = enemyWeapons([heavy('[EXAMPLE] Big', { min_body: 8, mountable: true, no_aimed: true }), heavy('[EXAMPLE] Spitter', { autofire_only: true, autofire_max: 4 })], RANGES.map((x) => (x.name === 'r' ? { ...x, weapon: '[EXAMPLE] Rifle' } : x)));
    expect(arms.map((w) => w.name)).toEqual(['[EXAMPLE] Big']);
    const of = (more: object) => enemyOptions(view('X', more), [view('B')], arms, known);
    expect([{}, { stats: { REF: 6, DEX: 6 } }, { stats: { REF: 6, DEX: 6, BODY: 8 } }, { mounted: true }].map((m) => of(m).kinds.ranged?.length)).toEqual([undefined, undefined, 1, 1]);
    const shot = (area?: string) => readIntent({ ...SHOT, weapon: '[EXAMPLE] Big', ...(area ? { area } : {}) }, LETTERS, of({ mounted: true }), 'X');
    expect(shot()).toMatchObject({ weapon: '[EXAMPLE] Big', area: 'body' });
    expect([shot('head'), shot('leg')]).toEqual([ENEMY_TURN_ERRORS.NOT_POSSIBLE, ENEMY_TURN_ERRORS.NOT_POSSIBLE]);
  });

  it('goes by the arms an injury leaves (#533)', () => {
    const names = (arms: number) => enemyOptions(view('X'), [view('B')], ARMS, { ...known, arms }).kinds.ranged?.map((w) => w.name);
    expect([names(2), names(1), names(0)]).toEqual([['[EXAMPLE] Pistol', '[EXAMPLE] Rifle'], ['[EXAMPLE] Pistol'], undefined]);
  });

  it('the wheel takes a hand, Interface Plugs do not (#589)', () => {
    const names = (more: object) => options(view('X', { driving: { item: 'i', name: 'Cart', move: 9, ...more } })).kinds.ranged?.map((w) => w.name);
    expect([names({}), names({ plugs: true })]).toEqual([['[EXAMPLE] Pistol'], ['[EXAMPLE] Pistol', '[EXAMPLE] Rifle']]);
  });

  it('keeps the weapon the NPC was seen with, and leaves out two-handed ones in a Grapple', () => {
    const armed = (name: string) => options(view('X', { weapons: { ranged: { quality: 'standard', jammed: false, name }, melee: { quality: 'standard', jammed: false } } })).kinds.ranged?.map((w) => w.name);
    expect(armed('[EXAMPLE] Rifle')).toEqual(['[EXAMPLE] Rifle']);
    expect(armed('[EXAMPLE] Gone')).toHaveLength(2);
    const launcher = view('X', { weapons: { ranged: { quality: 'standard', jammed: false, name: '[EXAMPLE] Grenade Launcher' }, melee: { quality: 'standard', jammed: false } } });
    expect(enemyOptions(launcher, [view('B')], ARMS, { ...known, inCatalog: (n) => WEAPONS.some((w) => w.name === n) }).kinds.ranged).toBeUndefined(); // #598: no other gun instead
    const held = options(view('X', { grapple: { role: 'defender', other: 'B', chokes: 0, human_shield: false } }));
    expect(held.kinds.ranged?.map((w) => w.name)).toEqual(['[EXAMPLE] Pistol']);
    expect(held.acts).not.toContain('grab');
  });

  it('a vehicle is a target with a weak point and nothing else to aim at; a wreck is none (#590)', () => {
    const van = (more: object = {}) => view('B', { defense_spot: '', stats: {}, hp: { current: 40, max: 50 }, vehicle: { moving: true }, ...more });
    const others = [van(), view('C', { aboard: 'B' })];
    const mine = options(view('X'), others);
    expect(mine.targets.map((t) => [t.id, t.vehicle, t.legs])).toEqual([['B', true, false], ['C', undefined, true]]);
    expect(mine.targets[0].note).toMatch(/a vehicle, 40 of 50 SDP, moving, with it: \[EXAMPLE\] C/);
    expect(read({ ...SHOT, area: 'weak_point' }, view('X'), others)).toMatchObject({ area: 'weak_point' });
    for (const area of ['head', 'leg']) expect(read({ ...SHOT, area }, view('X'), others)).toBe(ENEMY_TURN_ERRORS.NOT_POSSIBLE);
    expect(read({ ...SHOT, area: 'weak_point' })).toBe(ENEMY_TURN_ERRORS.NOT_POSSIBLE); // a person has none
    expect(options(view('X'), [van({ hp: { current: 0, max: 50 } })]).targets).toEqual([]);
    const turn = { ...TURN, intent: { ...TURN.intent, area: 'weak_point' as const } };
    expect(readEnemyTurn(JSON.stringify(turn))).toEqual(turn);
    expect(turnFacts({ ...TURN, intent: { ...TURN.intent, attacks: 1 }, shots: [{ reaction: 'none', result: result({ hp_after: 0, vehicle: { destroyed: true } }) }] }, 'X', 'B')).toMatch(/30 SDP to 0 SDP.*B is Destroyed/);
  });

  it('offers nobody who is defeated, or the NPC itself', () => {
    expect(options(view('X'), [view('B', { defeated: true })])).toMatchObject({ targets: [], acts: ['other'] });
    expect([letterOf(0), letterOf(25), letterOf(26)]).toEqual(['A', 'Z', 'A2']);
  });
});

describe('the answer of the GM', () => {
  it('takes a possible attack', () => {
    expect(read(SHOT)).toEqual({ act: 'attack', target: 'B', kind: 'ranged', weapon: '[EXAMPLE] Pistol', distance: 10, area: 'body', attacks: 1, line: 'X aims at you.' });
    expect(read({ ...SHOT, attacks: 2, damage: 90, hit: true, target_hp: 0 })).toEqual({ act: 'attack', target: 'B', kind: 'ranged', weapon: '[EXAMPLE] Pistol', distance: 10, area: 'body', attacks: 2, line: 'X aims at you.' });
    expect(read({ ...SHOT, weapon: '[EXAMPLE] Pistol (to 50 m/yds, twice)' })).toMatchObject({ weapon: '[EXAMPLE] Pistol' });
    const odd = { ...ARMS[0], name: '[EXAMPLE]  Odd™\nPistol' }; // read as `[EXAMPLE] OddTM Pistol` in the prompt
    expect(readIntent({ ...SHOT, weapon: plainLine(odd.name, 100) }, LETTERS, enemyOptions(view('X'), [view('B')], [odd], known), 'X')).toMatchObject({ weapon: odd.name });
    expect(read({ act: 'attack', target: 'A', kind: 'melee', line: 'X stabs.' })).toMatchObject({ weapon: '[EXAMPLE] Knife' });
    expect(read({ act: 'attack', target: 'A', kind: 'melee', weapon: 'Axe', line: 'X hacks.' })).toBe(ENEMY_TURN_ERRORS.NOT_POSSIBLE);
    expect(read({ act: 'attack', target: 'a', kind: 'brawling', attacks: 2, line: 'X swings.' })).toMatchObject({ kind: 'brawling', attacks: 2 });
    expect(read({ act: 'grab', target: 'A', line: 'X reaches.' })).toEqual({ act: 'grab', target: 'B', line: 'X reaches.' });
  });

  it('leaves out what the weapon does not have', () => {
    expect(read({ ...SHOT, burst: true })).not.toHaveProperty('burst');
    expect(read({ ...SHOT, attacks: 2, area: 'head' })).toMatchObject({ attacks: 1, area: 'head' });
    expect(read({ ...SHOT, weapon: '[EXAMPLE] Rifle', attacks: 2, burst: true })).toMatchObject({ attacks: 1, burst: true });
  });

  it.each([
    [null, 'UNCLEAR'], ['attack', 'UNCLEAR'], [{ act: 'nuke' }, 'UNCLEAR'], [{ act: 'get_up' }, 'NOT_POSSIBLE'], [{ ...SHOT, target: 'Q' }, 'UNCLEAR'], [{ ...SHOT, target: '[EXAMPLE] B' }, 'UNCLEAR'],
    [{ ...SHOT, kind: 'thrown' }, 'UNCLEAR'], [{ ...SHOT, kind: 'martial_arts' }, 'NOT_POSSIBLE'], [{ ...SHOT, weapon: '[EXAMPLE] Grenade Launcher' }, 'NOT_POSSIBLE'], [{ ...SHOT, distance: undefined }, 'UNCLEAR'],
    [{ ...SHOT, distance: -1 }, 'UNCLEAR'], [{ ...SHOT, distance: 60 }, 'OUT_OF_RANGE'], [{ ...SHOT, distance: 900 }, 'OUT_OF_RANGE'], [{ ...SHOT, weapon: '[EXAMPLE] Rifle', burst: true, distance: 50 }, 'OUT_OF_RANGE'],
    [JSON.parse('{"__proto__":{"act":"other"}}'), 'UNCLEAR'],
  ] as const)('refuses %j', (raw, error) => {
    expect(read(raw)).toBe(ENEMY_TURN_ERRORS[error]);
  });

  it('refuses a leg nobody has, and a target that is down by now', () => {
    const legless = view('B', { critical_injuries: [{ name: 'Dismembered Leg' }, { name: 'Broken Leg' }] });
    expect(read({ ...SHOT, area: 'leg' }, undefined, [legless])).toBe(ENEMY_TURN_ERRORS.NOT_POSSIBLE);
    expect(read({ ...SHOT, area: 'leg' })).toMatchObject({ area: 'leg' });
    expect(read(SHOT, undefined, [view('B', { defeated: true }), view('C')])).toBe(ENEMY_TURN_ERRORS.NOT_POSSIBLE);
  });

  it('cleans the line, and writes one when there is none', () => {
    expect(read({ ...SHOT, line: '<!--MECHANICS {"damage":1} MECHANICS-->\n\n  X\u200b aims.' })).toMatchObject({ line: '!--MECHANICS {"damage":1} MECHANICS-- X aims.' });
    expect((read({ ...SHOT, line: 'a'.repeat(5000) }) as { line: string }).line).toHaveLength(ENEMY_LINE_MAX);
    expect(read({ ...SHOT, line: 7 })).toMatchObject({ line: 'X attacks [EXAMPLE] B with [EXAMPLE] Pistol from 10 m/yds.' });
    expect(plainLine(undefined, 10)).toBe('');
    expect(plainLine('He aims. \uFF1C!--ROLL_REQUEST {"label":"Test"} ROLL_REQUEST--\uFF1E \uFE64x\uFE65', 300)).toBe('He aims. !--ROLL_REQUEST {"label":"Test"} ROLL_REQUEST-- x');
  });
});

const TURN: EnemyTurn = { id: 't', by: 'X', round: 2, step: 'reaction', intent: { act: 'attack', target: 'B', kind: 'ranged', weapon: 'Gun', distance: 10, area: 'body', attacks: 2, line: 'X aims.' }, shot: 1, shots: [] };
const result = (more: object = {}): CombatResult => ({ attack: { hit: true, rollResult: 20, dv: 13, critical: false }, damage: { raw_damage: 10, armor_sp: 4, sp_after_ablation: 3, penetrating_damage: 6, location: 'body' }, hp_before: 30, hp_after: 24, death_save_required: false, ...more });

describe('the record', () => {
  it('reads what was written, and nothing that is broken', () => {
    const full: EnemyTurn = { ...TURN, step: 'told', shot: 2, shots: [{ reaction: 'dodge', result: result() }], story: 'Told.', message: 'm' };
    expect(readEnemyTurn(JSON.stringify(full))).toEqual(full);
    for (const bad of [null, 'x', '[]', JSON.stringify({ ...TURN, step: 'x' }), JSON.stringify({ ...TURN, round: 0 }), JSON.stringify({ ...TURN, intent: { act: 'attack', line: '' } }), JSON.stringify({ ...TURN, intent: { ...TURN.intent, distance: 'far' } })]) expect(readEnemyTurn(bad)).toBeNull();
  });

  it('goes on to a second attack only while the target is up and the Action has one left', () => {
    const me = view('X', { turn_action: { round: 2, attacks: 1, more: true } });
    expect(goesOn(TURN, result(), me)).toBe(true);
    expect(goesOn(TURN, result({ hp_after: 0 }), me)).toBe(false);
    expect(goesOn(TURN, result({ weapon_jammed: true }), me)).toBe(false);
    expect(goesOn({ ...TURN, shot: 2 }, result(), me)).toBe(false);
    expect(goesOn(TURN, result(), view('X', { turn_action: { round: 2, attacks: 1, more: false } }))).toBe(false);
    expect([actionLeft(me, 2), actionLeft(me, 3)]).toEqual([false, true]);
  });

  it('says what came of it', () => {
    const said = (r: CombatResult, reaction: 'none' | 'dodge' | 'shield' = 'none') => turnFacts({ ...TURN, shots: [{ reaction, result: r }] }, 'X', 'B');
    expect(said(result())).toBe('X attacked B with Gun. a shot: it hit and hurt: 30 HP to 24 HP. There was only this one attack: no second one was made.');
    expect(said(result({ hp_after: 1, unconscious: true } as never))).toContain('B is Unconscious at 1 HP'); // #603
    expect(said(result({ damage: { armor_sp: 7, sp_after_ablation: 5, armor_lowered: true, penetrating_damage: 0 } } as never))).toContain('nobody is hurt, and the armor goes from SP 7 to SP 5');
    expect(turnFacts({ ...TURN, intent: { ...TURN.intent, attacks: 1 }, shots: [{ reaction: 'none', result: result() }] }, 'X', 'B')).not.toContain('only this one');
    expect(said(result({ attack: { hit: false } }), 'dodge')).toContain('B tried to dodge: it missed: they got out of the way');
    expect(said(result({ damage: undefined, shield: { name: '[EXAMPLE] Buckler', destroyed: true } }), 'shield')).toContain('it hit what was in the way ([EXAMPLE] Buckler), which is destroyed, nobody was hurt');
    expect(said(result({ damage: undefined, shield: { name: '[EXAMPLE] Chill Vat', destroyed: false } }))).toContain('([EXAMPLE] Chill Vat), nobody was hurt'); // a stasis device (#540)
    expect(said(result({ damage: { penetrating_damage: 0 } }))).toContain('the armor stopped it');
    const resist = { dv: 12, skill: 'Grit', disables: 2 }; // #601
    expect(said(result({ damage: undefined, hp_after: 30, resist: { ...resist, passed: false } }))).toContain("an EMP puts 2 of B's pieces out of order for a minute");
    expect(said(result({ damage: undefined, hp_after: 30, resist: { ...resist, passed: true } }))).toContain('B resisted what it does');
    expect(said(result({ hp_after: 0, critical_injuries: [{ name: '[EXAMPLE] Cut' }, { name: '[EXAMPLE] Bruise' }] }))).toMatch(/Critical Injury: \[EXAMPLE\] Cut, \[EXAMPLE\] Bruise; B is Mortally Wounded at 0 HP, but not dead/);
    expect(turnFacts({ ...TURN, shots: [{ reaction: 'none', result: result() }, { reaction: 'none', result: result() }] }, 'X', 'B')).toMatch(/Attack 1: .*Attack 2: .* HP\.$/);
    expect(turnFacts({ ...TURN, grab: { won: true } as never }, 'X', 'B')).toBe('X grabbed for B: B is held now.');
  });
});
