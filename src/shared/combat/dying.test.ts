import { describe, expect, it } from 'vitest';
import { DEATH_TEXT, deathOf } from './dying';

describe('deathOf (#531)', () => {
  it('reads what the character died of, also of hunger, and never takes a broken record for life', () => {
    expect(deathOf(null)).toBeNull();
    expect(deathOf({ hp: { current: 0, max: 40 } })).toBeNull();
    expect(deathOf({ dead: null })).toBeNull();
    expect(deathOf({ dead: { at: 'x', cause: 'silent_kill' } })).toBe('silent_kill');
    expect(deathOf({ dead: { cause: '__proto__' } })).toBe('death_save');
    expect(deathOf({ living: { hunger: { saves: 1, failed: true } } })).toBe('hunger');
    expect(deathOf({ living: { hunger: { saves: 1 } } })).toBeNull();
    expect(Object.values(DEATH_TEXT).every(Boolean)).toBe(true);
  });
});
