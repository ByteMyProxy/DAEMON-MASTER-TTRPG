// Issue #252. Bounds = world-state schema: per/spd/atk/def 0-20, rez.max 1-100, 0 <= rez.current <= rez.max.
import { describe, it, expect } from 'vitest';
import { iceStatsComplete, catalogIceStatsComplete, BLACK_ICE_DATA_MISSING_ERROR } from './iceStats';

const ASP = { per: 4, spd: 6, atk: 2, def: 2, rez: { current: 15, max: 15 } };

describe('iceStatsComplete', () => {
  it('{per:4,spd:6,atk:2,def:2,rez:{current:15,max:15}}', () => {
    expect(iceStatsComplete(ASP)).toBe(true);
  });
  it('{per:0,spd:0,atk:0,def:0,rez:{current:0,max:1}}', () => {
    expect(iceStatsComplete({ per: 0, spd: 0, atk: 0, def: 0, rez: { current: 0, max: 1 } })).toBe(true);
  });
  it('missing per; per NaN; per 21; per "4"', () => {
    const { per: _per, ...noPer } = ASP;
    expect(iceStatsComplete(noPer)).toBe(false);
    expect(iceStatsComplete({ ...ASP, per: NaN })).toBe(false);
    expect(iceStatsComplete({ ...ASP, per: 21 })).toBe(false);
    expect(iceStatsComplete({ ...ASP, per: '4' })).toBe(false);
  });
  it('rez missing; rez.max 0; rez.max 101; rez.current 16 with max 15', () => {
    const { rez: _rez, ...noRez } = ASP;
    expect(iceStatsComplete(noRez)).toBe(false);
    expect(iceStatsComplete({ ...ASP, rez: { current: 0, max: 0 } })).toBe(false);
    expect(iceStatsComplete({ ...ASP, rez: { current: 15, max: 101 } })).toBe(false);
    expect(iceStatsComplete({ ...ASP, rez: { current: 16, max: 15 } })).toBe(false);
  });
});

describe('catalogIceStatsComplete', () => {
  it('Kraken stats {per:6,spd:2,atk:8,def:4,rez:30}', () => {
    expect(catalogIceStatsComplete({ per: 6, spd: 2, atk: 8, def: 4, rez: 30 })).toBe(true);
  });
  it('{atk:8,def:4,rez:30} (per/spd absent, validator-legal)', () => {
    expect(catalogIceStatsComplete({ atk: 8, def: 4, rez: 30 })).toBe(false);
  });
  it('undefined; {per:6,spd:2,atk:8,def:4,rez:0}', () => {
    expect(catalogIceStatsComplete(undefined)).toBe(false);
    expect(catalogIceStatsComplete({ per: 6, spd: 2, atk: 8, def: 4, rez: 0 })).toBe(false);
  });
});

describe('BLACK_ICE_DATA_MISSING_ERROR', () => {
  it('constant text', () => {
    expect(BLACK_ICE_DATA_MISSING_ERROR).toBe('Black ICE data is missing from the catalog. Import or re-extract the Core Rulebook in Sourcebooks to run this architecture.');
  });
});
