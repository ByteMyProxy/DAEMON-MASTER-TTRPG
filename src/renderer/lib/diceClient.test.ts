import { afterEach, describe, expect, it, vi } from 'vitest';
import { rollSkillCheck } from './diceClient';

// cryptoRng maps a Uint32 value v to (v % range) + min, so v = d10 - 1 yields that d10.
function stubD10(d10: number): void {
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(buf: T): T => {
    (buf as unknown as Uint32Array)[0] = d10 - 1;
    return buf;
  });
}

describe('rollSkillCheck DV comparison (ties go to the Defender)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('total equal to the DV => hit false', () => {
    stubD10(5);
    // 5 (d10) + 6 (stat) + 4 (skill) + 0 = 15 vs DV 15
    const block = rollSkillCheck('Test', 6, 4, 0, 15);
    expect(block.total).toBe(15);
    expect(block.hit).toBe(false);
  });

  it('total above the DV => hit true', () => {
    stubD10(6);
    const block = rollSkillCheck('Test', 6, 4, 0, 15);
    expect(block.total).toBe(16);
    expect(block.hit).toBe(true);
  });

  it('no DV => hit undefined', () => {
    stubD10(6);
    expect(rollSkillCheck('Test', 6, 4, 0).hit).toBeUndefined();
  });
});
