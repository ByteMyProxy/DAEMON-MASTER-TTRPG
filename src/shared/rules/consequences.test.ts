// #849: what the GM plans for later. Invented texts.
import { describe, it, expect } from 'vitest';
import type { WorldState } from '../types/session.js';
import type { Consequence } from '../types/consequence.js';
import { promptBytes } from '../utils/promptBytes.js';
import { withoutComments, withoutOpenFence } from '../utils/chatFence.js';
import {
  applyPlan, comeDue, CONSEQUENCE_BYTES, CONSEQUENCE_ERRORS, CONSEQUENCE_LIMITS, dueForGM, plannedForGM, readConsequenceFence, readPlan, withoutConsequenceFences,
} from './consequences.js';

const world = (level = 0): WorldState => ({ character: null, npcs: [], locations: [], facts: [], reputation: { base: 0, faction_modifiers: {} }, corpo_heat: { level, decay: 0.1, sources: [] } });
const DAY = '2045-01-10';
const add = (state: WorldState, raw: object) => applyPlan(state, readPlan(raw)!, DAY);
const names = (state: WorldState) => state.consequence_state?.active.map((c) => c.name) ?? [];
const row = (over: Partial<Consequence>): Consequence => ({ id: 'x', name: '[EXAMPLE] odd', description: 'd', trigger_type: 'reactive', effects: [], status: 'pending', created_at: '2045', ...over });
const heatRow = (condition: object) => row({ reactive_conditions: [{ field: 'corpo_heat.level', operator: 'gte', value: 1, ...condition } as never] });

describe('readPlan', () => {
  it('takes a day, a heat or a drop, with cleaned texts', () => {
    expect(readPlan({ name: ' The\u202E debt ', text: 'They\ncall it in.', in_days: 3 })).toEqual({ name: 'The debt', text: 'They call it in.', in_days: 3 });
    expect(readPlan({ name: 'Raid', text: 'A raid.', heat: 10 })).toEqual({ name: 'Raid', text: 'A raid.', heat: 10 });
    expect(readPlan({ drop: 'Raid' })).toEqual({ drop: 'Raid' });
  });

  it.each([
    {}, { name: 'a', text: 'b' }, { name: 'a', text: 'b', in_days: 1, heat: 1 }, { name: 'a', text: 'b', in_days: 0 }, { name: 'a', text: 'b', in_days: 366 }, { name: 'a', text: 'b', in_days: 1.5 },
    { name: 'a', text: 'b', in_days: '3' }, { name: 'a', text: 'b', heat: 0 }, { name: 'a', text: 'b', heat: 11 }, { name: 'a', in_days: 1 }, { text: 'b', in_days: 1 }, { name: '\u200B', text: 'b', in_days: 1 },
    { name: 'a', text: ' ', in_days: 1 }, { name: 'a'.repeat(81), text: 'b', in_days: 1 }, { name: 'a', text: 'b'.repeat(401), in_days: 1 }, { name: 'a', text: 'b', in_days: 1, effects: [] },
    { drop: '' }, { drop: 3 }, { drop: 'a', name: 'a' }, { name: ['a'], text: 'b', in_days: 1 }, Object.create({ drop: 'inherited' }) as object,
  ])('refuses %j', (raw) => expect(readPlan(raw)).toBeNull());
});

describe('applyPlan', () => {
  it('stores the day it counted from the date, and a heat as a condition', () => {
    const s = world();
    add(s, { name: 'Debt', text: 'Paid in blood.', in_days: 25 });
    add(s, { name: 'Raid', text: 'A raid.', heat: 6 });
    expect(s.consequence_state!.active).toMatchObject([
      { name: 'Debt', description: 'Paid in blood.', trigger_type: 'time_based', time_trigger: { type: 'in_game_time', trigger_time: '2045-02-04' }, effects: [], status: 'pending' },
      { name: 'Raid', trigger_type: 'reactive', reactive_conditions: [{ field: 'corpo_heat.level', operator: 'gte', value: 6 }], effects: [] },
    ]);
  });

  it('a plan of the same name takes the place of the old one, also when the list is full', () => {
    const s = world();
    for (let i = 0; i < CONSEQUENCE_LIMITS.open; i++) add(s, { name: `Plan ${i}`, text: 't', in_days: 1 });
    expect(() => add(s, { name: 'One more', text: 't', in_days: 1 })).toThrow(CONSEQUENCE_ERRORS.FULL);
    add(s, { name: 'PLAN  3', text: 'new', heat: 4 });
    expect(s.consequence_state!.active).toHaveLength(CONSEQUENCE_LIMITS.open);
    expect(s.consequence_state!.active.at(-1)).toMatchObject({ name: 'PLAN 3', description: 'new', trigger_type: 'reactive' });
    expect(names(s)).not.toContain('Plan 3');
  });

  it('drops by name; an unknown one is refused; rows nobody can read take no place and stay', () => {
    const s = world();
    s.consequence_state = { active: Array.from({ length: CONSEQUENCE_LIMITS.open }, () => heatRow({ operator: 'lt' })), triggered_history: [] };
    add(s, { name: 'Debt', text: 't', in_days: 1 });
    add(s, { drop: ' debt' });
    expect(s.consequence_state.active).toHaveLength(CONSEQUENCE_LIMITS.open);
    expect(() => add(s, { drop: 'Debt' })).toThrow(CONSEQUENCE_ERRORS.UNKNOWN);
    expect(() => add(s, { drop: '[EXAMPLE] odd' })).toThrow(CONSEQUENCE_ERRORS.UNKNOWN);
  });
});

describe('comeDue', () => {
  it('on the day and after it, not before', () => {
    const s = world();
    add(s, { name: 'Debt', text: 't', in_days: 2 });
    comeDue(s, '2045-01-11');
    expect(names(s)).toEqual(['Debt']);
    comeDue(s); // the heat has changed, no day is known
    expect(names(s)).toEqual(['Debt']);
    comeDue(s, '2045-01-12');
    expect([names(s), s.consequence_state!.triggered_history[0]!.status]).toEqual([[], 'triggered']);
  });

  it('when the heat is at the level or above it', () => {
    const s = world(5.9);
    add(s, { name: 'Raid', text: 't', heat: 6 });
    comeDue(s, DAY);
    expect(names(s)).toEqual(['Raid']);
    s.corpo_heat.level = 6;
    comeDue(s);
    expect(names(s)).toEqual([]);
  });

  it('leaves every other stored shape alone and never throws', () => {
    const s = world(10);
    const odd = [
      row({}), row({ reactive_conditions: [] }), heatRow({ operator: 'gt' }), heatRow({ value: '1' }), heatRow({ value: Number.NaN }), heatRow({ field: 'reputation.base' }), heatRow({ field: '__proto__' }),
      row({ reactive_conditions: [heatRow({}).reactive_conditions![0]!, heatRow({}).reactive_conditions![0]!] }),
      row({ trigger_type: 'time_based' }), row({ trigger_type: 'time_based', time_trigger: { type: 'sessions_delay', delay_sessions: 0 } }), row({ trigger_type: 'time_based', time_trigger: { type: 'in_game_time', trigger_time: 'soon' } }),
    ];
    s.consequence_state = { active: odd, triggered_history: [] };
    comeDue(s, '2999-01-01');
    expect(s.consequence_state.active).toHaveLength(odd.length);
    delete (s as { corpo_heat?: unknown }).corpo_heat;
    s.consequence_state.active.push(heatRow({}));
    expect(() => comeDue(s, DAY)).not.toThrow();
    comeDue({ ...world() }, DAY);
  });

  it('a full history makes room', () => {
    const s = world();
    s.consequence_state = { active: [], triggered_history: Array.from({ length: 500 }, (_, i) => row({ id: `old-${i}`, status: 'triggered' })) };
    add(s, { name: 'Debt', text: 't', in_days: 1 });
    comeDue(s, '2045-02-01');
    expect([s.consequence_state.triggered_history.length, s.consequence_state.triggered_history[0]!.id, s.consequence_state.triggered_history.at(-1)!.name]).toEqual([500, 'old-1', 'Debt']);
  });
});

describe('what the GM reads', () => {
  it('the open plans with when they come, and nothing without one', () => {
    const s = world();
    expect(plannedForGM(s)).toBeUndefined();
    add(s, { name: 'Debt', text: 'Paid in blood.', in_days: 3 });
    add(s, { name: 'Raid', text: 'A raid.', heat: 6 });
    s.consequence_state!.active.push(heatRow({ operator: 'lt' }));
    expect(plannedForGM(s)).toEqual([{ name: 'Debt', when: 'Fri, January 13, 2045', text: 'Paid in blood.' }, { name: 'Raid', when: 'corpo heat 6', text: 'A raid.' }]);
  });

  it('what came due since it spoke, once, with cleaned texts', () => {
    const s = world();
    s.consequence_state = { active: [row({ name: 'De\u202Ebt', description: 'Called\u200B in.', effects: ['visit'], trigger_type: 'time_based', time_trigger: { type: 'in_game_time', trigger_time: DAY } }), heatRow({ value: 1 })], triggered_history: [row({ status: 'resolved', triggered_at: '2999-01-01T00:00:00Z' })] };
    s.corpo_heat.level = 1;
    const before = new Date(Date.now() - 1000).toISOString();
    comeDue(s, DAY);
    expect(dueForGM(s, before)).toEqual([{ name: 'Debt', text: 'Called in.', effects: ['visit'] }, { name: '[EXAMPLE] odd', text: 'd' }]);
    expect(dueForGM(s, undefined)).toHaveLength(2);
    expect(dueForGM(s, new Date(Date.now() + 1000).toISOString())).toBeUndefined();
  });

  it('every name fits, of the longest plans too, and ordinary full plans fit whole', () => {
    const fill = (c: string) => {
      const s = world();
      for (let i = 0; i < CONSEQUENCE_LIMITS.open; i++) add(s, { name: `${String(i).padStart(2, '0')}${c.repeat(CONSEQUENCE_LIMITS.name - 2)}`, text: c.repeat(CONSEQUENCE_LIMITS.text), in_days: 1 });
      return s;
    };
    for (const c of ['<', 'e']) {
      const s = fill(c);
      const planned = plannedForGM(s)!;
      comeDue(s, '2045-02-01');
      const due = dueForGM(s, undefined)!;
      for (const list of [planned, due]) {
        expect(list).toHaveLength(CONSEQUENCE_LIMITS.open);
        expect(list.every((p) => p.name.length === CONSEQUENCE_LIMITS.name)).toBe(true);
        expect(promptBytes(list)).toBeLessThanOrEqual(CONSEQUENCE_BYTES);
        if (c === 'e') expect(list.every((p) => p.text?.length === CONSEQUENCE_LIMITS.text)).toBe(true);
      }
    }
  });
});

describe('the fence in a message', () => {
  const fence = '<!--CONSEQUENCE\n{"name":"SECRETNAME","text":"SECRETONE --> SECRETTWO","in_days":3}\nCONSEQUENCE-->';
  const message = `The rain falls.\n\n${fence}`;

  it('is read, the first valid one, and taken out', () => {
    expect(readConsequenceFence(`<!--CONSEQUENCE {"drop":3} CONSEQUENCE-->${message}`)).toEqual({ name: 'SECRETNAME', text: 'SECRETONE --> SECRETTWO', in_days: 3 });
    expect(readConsequenceFence('The rain falls.')).toBeNull();
    expect(withoutConsequenceFences(message)).toBe('The rain falls.');
  });

  it('no beginning of a streamed message shows any of it', () => {
    for (let i = 0; i <= message.length; i++) {
      const shown = withoutComments(withoutConsequenceFences(message.slice(0, i)));
      expect('The rain falls.'.startsWith(shown.trim()), JSON.stringify(shown)).toBe(true);
    }
  });

  it.each(['<!-- CONSEQUENCE\n{B}\nCONSEQUENCE -->', '<!--consequence {B} consequence-->', '<!--\nConsequence {B} Consequence\n-->'])('is the same block with spaces or small letters in its marks: %j', (shape) => {
    const text = `The rain falls. ${shape.replace('{B}', '{"name":"SECRETNAME","text":"SECRET","in_days":3}')} It stops.`;
    expect(readConsequenceFence(text)).toEqual({ name: 'SECRETNAME', text: 'SECRET', in_days: 3 });
    expect(withoutConsequenceFences(text)).toBe('The rain falls.  It stops.');
  });

  it('a block that is never closed, or opened with spaces, is not shown for good either', () => {
    for (const open of ['<!--CONSEQUENCE', '<!-- CONSEQUENCE', '<!--\nCONSEQUENCE']) {
      expect(withoutConsequenceFences(`The rain falls. ${open} {"name":"SECRETNAME","text":"a --> SECRET"`)).toBe('The rain falls.');
      expect(withoutConsequenceFences(`The rain falls. ${open} {"name":"SECRETNAME"} CONSEQUENCE--> It stops.`)).not.toContain('SECRET');
    }
  });
});

describe('hiding blocks', () => {
  it('leaves ordinary text alone', () => {
    const prose = 'a < b, 3 <!- 4, x --> y\n\n- <b>bold</b>';
    expect(withoutComments(prose)).toBe(prose);
    expect(withoutOpenFence(prose, 'CONSEQUENCE')).toBe(prose);
  });
  it('takes out whole comments and a beginning at the end', () => {
    expect(withoutComments('a<!--MISSION {"x":1} MISSION-->b<!--SALE {')).toBe('ab');
    for (const start of ['<', '<!', '<!-', '<!--']) expect(withoutComments(`a${start}`)).toBe('a');
  });
  it('is linear in hostile text', () => {
    const t = Date.now();
    withoutComments('<!--'.repeat(200_000)); withoutOpenFence('<!-- '.repeat(200_000), 'CONSEQUENCE'); withoutOpenFence(`<!--${' '.repeat(500_000)}`, 'CONSEQUENCE');
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
