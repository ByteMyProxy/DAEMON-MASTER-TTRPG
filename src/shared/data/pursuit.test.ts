// #395 item 2: every pursuing node acts (RAW); the banner and GM context show the first 20 names plus the count of the rest.
import { describe, it, expect } from 'vitest';
import { PURSUIT_LIST_MAX, isPursuer, pursuitSummary, pursuitText } from './pursuit.js';

const node = (name: string, status: string, pursuing?: boolean) => ({ name, status, ...(pursuing === undefined ? {} : { pursuing }) });

describe('pursuitSummary (#395)', () => {
  it('25 active pursuers over 3 floors: the first 20 names in floor order and 5 more', () => {
    let n = 0;
    const floor = (k: number) => ({
      ice: [
        ...Array.from({ length: k }, () => node(`Example ICE ${++n}`, 'active', true)),
        node('Derezzed', 'derezzed', true), node('Idle', 'active', false), node('Unflagged', 'active'),
      ],
    });
    const out = pursuitSummary([floor(9), floor(9), floor(7)]);
    expect(PURSUIT_LIST_MAX).toBe(20);
    expect(out.names).toEqual(Array.from({ length: 20 }, (_, i) => `Example ICE ${i + 1}`));
    expect(out.more).toBe(5);
  });

  it('no pursuers -> no names, 0 more; a floor without an ice array is skipped', () => {
    expect(pursuitSummary([])).toEqual({ names: [], more: 0 });
    expect(pursuitSummary([{} as never, { ice: [node('A', 'active', true)] }])).toEqual({ names: ['A'], more: 0 });
  });

  it('isPursuer: active and pursuing === true only', () => {
    expect(isPursuer(node('A', 'active', true))).toBe(true);
    expect(isPursuer(node('A', 'active', false))).toBe(false);
    expect(isPursuer(node('A', 'bypassed', true))).toBe(false);
    expect(isPursuer({ name: 'A', status: 'active', pursuing: 'true' } as never)).toBe(false);
  });

  it('pursuitText', () => {
    expect(pursuitText(['A', 'B'], 0)).toBe('A, B');
    expect(pursuitText(['A'], 3)).toBe('A +3 more');
  });
});
