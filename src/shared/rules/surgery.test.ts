// #558: who installs or harvests cyberware (Core PDF p.111, p.150, p.227) and the GM's offer of a body. Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import type { CyberwareLookup } from '../data/cyberwareInstall.js';
import { comesOffFree, harvestForGM, harvestPast, readHarvestFence, withoutHarvestFences, type HarvestRecord } from './harvest.js';
import { installNeed, installOrderProblem, surgeonProblem, SURGERY_ERRORS, venueOf } from './surgery.js';

const medtech = (role_ability_rank: unknown) => ({ role: 'Medtech', role_ability_rank });

describe('who may operate', () => {
  it('another Medtech needs both numbers in range', () => {
    expect(surgeonProblem({ method: 'medtech', tech: 6, skill_level: 4 }, null)).toBeNull();
    for (const bad of [{}, { tech: 6 }, { skill_level: 4 }, { tech: 0, skill_level: 4 }, { tech: 21, skill_level: 4 }, { tech: 6, skill_level: 11 }, { tech: 6.5, skill_level: 4 }]) {
      expect(surgeonProblem({ method: 'medtech', ...bad }, null)).toBe(SURGERY_ERRORS.MEDTECH);
    }
  });

  it('the character needs the Medtech Role, and at most twice its rank', () => {
    expect(surgeonProblem({ method: 'self', skill_level: 8 }, medtech(4))).toBeNull();
    expect(surgeonProblem({ method: 'self', skill_level: 10 }, medtech(9))).toBeNull();
    for (const [level, rank] of [[9, 4], [11, 9], [0, 4], [undefined, 4], [1, '4'], [1, undefined]]) {
      expect(surgeonProblem({ method: 'self', skill_level: level as number }, medtech(rank))).toBe(SURGERY_ERRORS.LEVEL);
    }
    for (const sheet of [null, {}, { role: 'Tech', role_ability_rank: 4 }]) expect(surgeonProblem({ method: 'self', skill_level: 2 }, sheet)).toBe(SURGERY_ERRORS.NOT_A_MEDTECH);
  });

  it('operates on their own body only for a Mall installation', () => {
    const own = { method: 'self' as const, skill_level: 4 };
    expect(installOrderProblem(own, 'mall', medtech(4))).toBeNull();
    for (const venue of ['clinic', 'hospital'] as const) expect(installOrderProblem(own, venue, medtech(4))).toBe(SURGERY_ERRORS.SELF);
    expect(installOrderProblem({ method: 'hospital' }, 'hospital', null)).toBeNull();
  });

  it('reads the venue from the catalog row, then from the stored copy', () => {
    expect(venueOf({ install: 'mall' }, '{"install":"clinic"}')).toBe('mall');
    expect(venueOf(null, '{"install":"clinic"}')).toBe('clinic');
    for (const [live, stored] of [[null, null], [{}, '{}'], [null, '{"install":"N/A"}'], [{ install: 'street' }, '{"install":"mall"}']]) expect(venueOf(live, stored)).toBeNull();
  });

  it('only what was bought and never installed has its installation paid', () => {
    const need = (data: object) => installNeed([], 'x', JSON.stringify(data), () => undefined);
    expect(need({ install: 'clinic' })).toBe('included');
    for (const data of [{ hl_paid: true }, { active: true }, { gm_granted: true }]) expect(need(data)).toBe('surgery');
  });
});

describe('the HARVEST fence', () => {
  const fence = (body: unknown) => `Dead.\n<!--HARVEST\n${JSON.stringify(body)}\nHARVEST-->`;
  it('gives the pieces, at most six, and leaves out what is no name', () => {
    expect(readHarvestFence(fence({ cyberware: [{ name: ' Example\n Eye ' }, { name: 'Example Arm', quick_change: true }, { name: 'x', quick_change: 'yes' }] })))
      .toEqual([{ name: 'Example Eye' }, { name: 'Example Arm', quick_change: true }, { name: 'x' }]);
    expect(readHarvestFence(fence({ cyberware: ['Eye', { name: 7 }, { name: '' }, { name: '__proto__' }, { name: 'a<b' }, { name: 'x'.repeat(201) }] }))).toBeNull();
    expect(readHarvestFence(fence({ cyberware: Array.from({ length: 9 }, (_, i) => ({ name: `Eye ${i}` })) }))).toHaveLength(6);
  });
  it('#764: a name that grows when it is cleaned keeps to the limit, so its record can be stored', () => {
    const [piece] = readHarvestFence(fence({ cyberware: [{ name: '\uFB03'.repeat(150) }] }))!; // one sign becomes three letters
    expect(piece.name).toBe('ffi'.repeat(67).slice(0, 200));
  });
  it('reads nothing from other text, and the first readable one wins', () => {
    for (const text of ['', '<!--HARVEST {"cyberware":[{"name":"x"}]}', fence([]), fence({ cyberware: {} }), fence(null), '<!--HARVEST x HARVEST-->']) expect(readHarvestFence(text)).toBeNull();
    expect(readHarvestFence(`<!--HARVEST x HARVEST-->${fence({ cyberware: [{ name: 'Eye' }] })}${fence({ cyberware: [{ name: 'Ear' }] })}`)).toEqual([{ name: 'Eye' }]);
    expect(withoutHarvestFences(`A<!--HARVEST x HARVEST-->B`)).toBe('AB');
  });

  const lookup = ((name: string) => ({ 'Example Chip': { chipware: true }, Cyberarm: { foundational: true }, Cyberleg: { foundational: true }, 'Example Eye': {} } as Record<string, object>)[name]) as unknown as CyberwareLookup;
  it('only a chip and a Cyberarm on a Quick Change Mount come off with an Action', () => {
    expect(comesOffFree({ name: 'Example Chip' }, lookup)).toBe(true);
    expect(comesOffFree({ name: 'Cyberarm', quick_change: true }, lookup)).toBe(true);
    for (const piece of [{ name: 'Cyberarm' }, { name: 'Cyberleg', quick_change: true as const }, { name: 'Example Eye', quick_change: true as const }, { name: 'Nothing', quick_change: true as const }]) {
      expect(comesOffFree(piece, lookup)).toBe(false);
    }
  });
});

describe('the record of a harvested body', () => {
  const done: HarvestRecord = { message_id: 'm1', at: '2045-01-02T00:00:00.000Z', offered: ['Eye', 'Ear', 'Arm'], taken: [{ index: 2, success: false }, { index: 0, success: true }] };
  it('is told as taken and left, and not at all once its character is gone', () => {
    expect(harvestForGM(done)).toEqual({ taken: [{ cyberware: 'Arm', intact: false }, { cyberware: 'Eye', intact: true }], left: ['Ear'] });
    expect(harvestForGM({ ...done, offered: undefined })).toBeUndefined();
    expect(harvestForGM(undefined)).toBeUndefined();
  });
  it('closes older messages, never its own or a newer one', () => {
    expect(harvestPast(done, { id: 'm1', created_at: '2045-01-01T00:00:00.000Z' })).toBe(false);
    expect(harvestPast(done, { id: 'm0', created_at: '2045-01-01T00:00:00.000Z' })).toBe(true);
    expect(harvestPast(done, { id: 'm2', created_at: '2045-01-03T00:00:00.000Z' })).toBe(false);
    expect(harvestPast(undefined, { id: 'm2', created_at: 'x' })).toBe(false);
  });
});
