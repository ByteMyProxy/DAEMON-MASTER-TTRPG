// #564: Booster and Defender effects come from the catalog row's own text (Core PDF p.204, p.369-370); copies of a
// Booster stack (p.202). #411: a Speed Booster counts when Black ICE is met. Rows and numbers are invented [EXAMPLE] data.
import { describe, it, expect } from 'vitest';
import { attackDice, attackerReadable, abilityIn, boosterTerms, brainArmor, readPersonnelEffect, readProgramEffect } from './programEffects';
import type { ActiveProgram } from '../types/netrun';
import type { NetrunnerProgram } from '../types/gamedata';

const row = (name: string, type: NetrunnerProgram['type'], effect: string, over: Partial<NetrunnerProgram> = {}): NetrunnerProgram =>
  ({ name, type, cost: 10, effect, ...over });
const ROWS = [
  row('Hush', 'booster', 'Increases Cloak Checks by +3 while it runs.'),
  row('Farsight', 'booster', 'Increases every Pathfinder Check by +4.'),
  row('Drill', 'booster', 'While Rezzed it increases your Backdoor Checks by 3.'),
  row('Sprint', 'booster', 'Increases Speed by +3 while it runs.'),
  row('Husk', 'defender', 'Lowers all brain damage taken by 5. Once per Netrun.'),
];
const lookup = (name: string) => ROWS.find((r) => r.name.toLowerCase() === name.toLowerCase());
const prog = (name: string, status: ActiveProgram['status'] = 'rezzed') => ({ name, status, type: 'booster', active: false }) as ActiveProgram;

describe('boosterTerms', () => {
  it.each([
    ['Hush', 'cloak', 3], ['Farsight', 'pathfinder', 4], ['Drill', 'backdoor', 3], ['Sprint', 'speed', 3],
  ] as const)('%s raises only %s, by its own number, while Rezzed', (name, target, value) => {
    expect(boosterTerms([prog(name)], target, lookup)).toEqual([{ source: 'program', label: name, value }]);
    for (const other of ['cloak', 'pathfinder', 'backdoor', 'speed', 'zap'] as const) {
      if (other !== target) expect(boosterTerms([prog(name)], other, lookup)).toEqual([]);
    }
    for (const off of ['ready', 'derezzed', 'destroyed'] as const) expect(boosterTerms([prog(name, off)], target, lookup)).toEqual([]);
  });

  it('two copies stack into one named term; a sum over 10 is split into terms, never cut', () => {
    expect(boosterTerms([prog('Sprint'), prog('Sprint'), prog('Sprint', 'ready')], 'speed', lookup)).toEqual([{ source: 'program', label: 'Sprint x2', value: 6 }]);
    expect(boosterTerms([1, 2, 3, 4].map(() => prog('Sprint')), 'speed', lookup)).toEqual([
      { source: 'program', label: 'Sprint x4', value: 10 }, { source: 'program', label: 'Sprint x4', value: 2 },
    ]);
  });

  it('no programs and a program the catalog lacks give nothing', () => {
    expect(boosterTerms(undefined, 'speed', lookup)).toEqual([]);
    expect(boosterTerms([prog('Ghost')], 'cloak', lookup)).toEqual([]);
  });
});

describe('readProgramEffect', () => {
  it('wording it cannot read, a wrong type, an out-of-range number and an example row mean no effect', () => {
    for (const r of [
      row('a', 'booster', 'Helps with Cloak Checks.'), row('b', 'booster', 'Lowers Cloak Checks by 2.'), row('c', 'attacker', 'Increases Cloak Checks by +2.'),
      row('d', 'booster', 'Increases Cloak Checks by +40.'), row('e', 'booster', 'Increases Cloak Checks by +2.', { source: 'template' }),
      row('f', 'booster', 'Lowers all brain damage by 3.'), row('g', 'booster', undefined as never), undefined, null,
    ]) expect(readProgramEffect(r)).toEqual({ oncePerRun: false });
  });

  it('the Netrun limit is read from the effect or the notes', () => {
    expect(readProgramEffect(lookup('Husk'))).toEqual({ brainArmor: 5, oncePerRun: true });
    expect(readProgramEffect(row('h', 'attacker', 'x', { notes: 'Works once per Netrun' })).oncePerRun).toBe(true);
  });

  it('stays fast on hostile text', () => {
    const text = 'increases '.repeat(200_000);
    const start = Date.now();
    readProgramEffect(row('x', 'booster', text));
    readProgramEffect(row('x', 'defender', 'lowers all brain damage '.repeat(100_000)));
    expect(Date.now() - start).toBeLessThan(500);
  });
});

it('brainArmor finds the running program by its catalog text', () => {
  expect(brainArmor([prog('Hush'), prog('Husk')], lookup)).toEqual({ name: 'Husk', value: 5 });
  expect(brainArmor([prog('Husk', 'derezzed')], lookup)).toBeNull();
});

it.each([
  ['Pathfinder check', 'pathfinder'], ['Eye-Dee — Interface', 'eye-dee'], ['BACKDOOR vs the Password', 'backdoor'],
  ['Interface check', undefined], ['Cloak your Virus', undefined], ['Pathfinders', undefined],
])('abilityIn(%j) is %j', (text, ability) => { expect(abilityIn(text)).toBe(ability); });

describe('attackDice (#565, Core PDF p.369)', () => {
  const row = (effect: string, over = {}) => ({ name: '[EXAMPLE]', type: 'attacker', effect, ...over }) as never;
  it('reads the dice for each kind of target, whichever comes first', () => {
    const a = row('Does 5d6 REZ to a Black ICE Program, or 1d6 REZ to a Non-Black ICE Program.');
    const b = row('Does 5d6 REZ to a Non-Black ICE Program, or 1d10 REZ to a Black ICE Program.');
    expect([attackDice(a, true), attackDice(a, false)]).toEqual([{ count: 5, sides: 6 }, { count: 1, sides: 6 }]);
    expect([attackDice(b, true), attackDice(b, false)]).toEqual([{ count: 1, sides: 10 }, { count: 5, sides: 6 }]);
  });
  it('one set of dice for any program', () => {
    expect(attackDice(row('Deals 3d6 damage to a Program'), true)).toEqual({ count: 3, sides: 6 });
  });
  it.each([
    [undefined], [null], [row('Deals 2d6 damage to a Netrunner')], [row('Deals 3d8 damage to a Program')], [row('Deals 0d6 damage to a Program')],
    [row('Deals 3d6 damage to a Program', { source: 'template' })], [row(' '.repeat(3000) + 'Deals 3d6 damage to a Program')], [{ type: 'attacker' } as never],
  ])('anything else gives no dice (%#)', (r) => { expect(attackDice(r, true)).toBeNull(); });
});

describe('against Netrunners (#579, Core PDF p.204, p.369)', () => {
  const hits = (effect: string, over: Partial<NetrunnerProgram> = {}) => row('Test', 'attacker', effect, { class: 'Anti-Personnel Attacker', stats: { atk: 1, def: 0, rez: 0 }, ...over } as Partial<NetrunnerProgram>);
  it.each([
    ['Does 3d6 damage direct to a test brain.', { brain: { count: 3, sides: 6 } }],
    ['The deck will catch fire. Its owner takes 4 damage to their HP whenever they end their turn.', { fire: 4 }],
    ['Lowers the NET Actions of its victim on their next turn by 2.', { netActions: 2 }],
    ['The victim cannot progress deeper or leave for 2d6 Rounds.', { lock: { count: 2, sides: 6 } }],
    ['TECH, REF, and MOVE are each lowered by 1d6 for the next hour.', { lowers: ['REF', 'MOVE'] }],
    ['Destroys a single Non-Black ICE Program installed on the deck.', { destroysProgram: true }],
    ['The victim is forcibly and unsafely Jacked Out.', { ejects: true }],
  ])('%s', (text, effect) => {
    expect(readPersonnelEffect(hits(text))).toEqual(effect);
    expect(attackerReadable(hits(text))).toBe(true);
  });
  it('another wording, another class, a template row or no ATK is nothing the app can run', () => {
    const text = 'The victim is forcibly and unsafely Jacked Out.';
    for (const r of [hits('Annoys them.'), hits(text, { class: 'Anti-Program Attacker' }), hits(text, { source: 'template' }), hits(text, { type: 'defender' }), undefined]) expect(readPersonnelEffect(r)).toBeNull();
    expect(attackerReadable(hits(text, { stats: undefined }))).toBe(false);
    expect(attackerReadable(hits('Annoys them.'))).toBe(false);
  });
  it('Flak and Shield are Defenders only', () => {
    const [flak, shield] = ['Reduces the ATK of any Non-Black ICE Attacker Programs here to 0.', 'Stops the first Non-Black ICE Program Effect that deals brain damage.'];
    expect(readProgramEffect(row('F', 'defender', flak))).toMatchObject({ flak: true });
    expect(readProgramEffect(row('S', 'defender', shield))).toMatchObject({ shield: true });
    for (const text of [flak, shield]) expect(readProgramEffect(row('B', 'booster', text))).toEqual({ oncePerRun: false });
  });
});
