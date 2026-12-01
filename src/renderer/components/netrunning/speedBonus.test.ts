// #411: Speedy Gonzalvez raises the Netrunner's Speed (Core Rulebook PDF p.204), and Speed applies to the Black ICE
// encounter check: Interface + any active SPEED bonus + 1d10 vs the ICE's SPEED + 1d10 (PDF p.206). Not to Slide.
import { describe, it, expect } from 'vitest';
import { activeSpeedBonus } from './speedBonus';

const prog = (name: string, status: string) => ({ name, status }) as never;

describe('activeSpeedBonus (#411)', () => {
  it('is +2 while Speedy Gonzalvez is rezzed', () => {
    expect(activeSpeedBonus([prog('Speedy Gonzalvez', 'rezzed')])).toBe(2);
  });

  it('is 0 when Speedy Gonzalvez is derezzed or absent', () => {
    expect(activeSpeedBonus([prog('Speedy Gonzalvez', 'derezzed')])).toBe(0);
    expect(activeSpeedBonus([prog('Eraser', 'rezzed')])).toBe(0);
    expect(activeSpeedBonus(undefined)).toBe(0);
  });
});
