import { describe, expect, it } from 'vitest';
import { MAX_STORED_INJURIES, canSuffer, injuryNames, isSuffered, withInjuries } from './injuries.js';
import type { ActiveCriticalInjury } from '../types/character.js';

const injury = (name: string, more: Partial<ActiveCriticalInjury> = {}): ActiveCriticalInjury => ({ name, effect: '', body_part: 'body', treated: false, ...more });
const many = (n: number, more: Partial<ActiveCriticalInjury> = {}) => Array.from({ length: n }, (_, i) => injury(`[EXAMPLE] ${i}`, more));

describe('the Critical Injuries somebody has (#530)', () => {
  it('counts what is active, Quick-Fixed or for a minute, and nothing that is healed', () => {
    expect([injury('a'), injury('b', { quick_fixed: true }), injury('c', { until: { encounter: 'e', round: 3 } })].every(isSuffered)).toBe(true);
    expect(isSuffered(injury('d', { treated: true }))).toBe(false);
  });

  it('has room as long as fewer than the limit are suffered, however many are healed', () => {
    expect(canSuffer(many(MAX_STORED_INJURIES, { treated: true }))).toBe(true);
    expect(canSuffer(many(MAX_STORED_INJURIES - 1))).toBe(true);
    expect(canSuffer(many(MAX_STORED_INJURIES))).toBe(false);
  });

  it('drops the oldest healed ones when the record is full, and never one that is suffered', () => {
    const old = injury('old', { treated: true });
    const newer = injury('newer', { treated: true });
    const list = [old, ...many(MAX_STORED_INJURIES - 2), newer];
    const next = withInjuries(list, [injury('fresh')]);
    expect(next).toHaveLength(MAX_STORED_INJURIES);
    expect(next).not.toContain(old);
    expect(next.slice(-2).map((i) => i.name)).toEqual(['newer', 'fresh']);
    expect(withInjuries([old], [injury('fresh')]).map((i) => i.name)).toEqual(['old', 'fresh']);
    expect(withInjuries(many(MAX_STORED_INJURIES), [injury('fresh')])).toHaveLength(MAX_STORED_INJURIES + 1);
    expect(list).toHaveLength(MAX_STORED_INJURIES); // the list itself is left alone
  });

  it('names them for a text', () => {
    expect(injuryNames([injury('A'), injury('B')])).toBe('A, B');
    expect(injuryNames(undefined)).toBe('');
  });
});
