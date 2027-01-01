// #537: what a GM message says about hazards. Invented names.
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { applyGmHazards, hasGmHazard, hazardLabel } from '@/lib/gmHazards';
import { GM_COMBAT_ERRORS } from '@/lib/gmCombat';
import { activeHazards, HAZARD_CHOICES, hazardResultText } from '@/lib/hazards';
import { HAZARD_ERRORS as E, readHazardRequest } from '@shared/combat/hazards';
import { SHORTED_ERRORS } from '@shared/data/cyberwareCondition';
import { FLASH_ERRORS } from '@shared/rules/drugEffects';
import type { StateMutation } from '@shared/types/chat';
import type { HazardResult } from '@shared/types/combat';

const block = (...state_mutations: StateMutation[]) => ({ state_mutations });
const m = (field: string, value: unknown) => ({ field, value }) as StateMutation;
const V = '[EXAMPLE] V';

describe('GM hazards (#537)', () => {
  it('go to the server as they are meant, and the card says what they did', async () => {
    const post = vi.fn(async (_url: string, body: unknown) => ({ combatant_id: 'x', name: V, hazard: (body as { hazard: string }).hazard }));
    const out = await applyGmHazards('camp', block(m('hazard.fire.mild', V), m('hazard.drowning.now', V), m('hazard.end.radiation', V)), post);
    expect(post.mock.calls).toEqual([
      ['/api/game/hazard', { campaign_id: 'camp', name: V, hazard: 'fire', level: 'mild' }],
      ['/api/game/hazard', { campaign_id: 'camp', name: V, hazard: 'drowning', out_of_breath: true }],
      ['/api/game/hazard/end', { campaign_id: 'camp', name: V, hazard: 'radiation' }],
    ]);
    expect(out).toEqual([`${V} is on fire`, `${V} has no air`, `${V}: out of the hot zone`].map((text) => ({ kind: 'applied', text })));
  });

  it('falls and exposure (#538)', async () => {
    const post = vi.fn(async (url: string) => (url.endsWith('fall') ? { combatant_id: null, name: V, distance: 12, landing: 'short' } : {}));
    const out = await applyGmHazards('camp', block(m('fall.12.edge.grapple', V), m('fall.fatal', V), m('hazard.exposure', V)), post);
    expect(post.mock.calls).toEqual([
      ['/api/game/fall', { campaign_id: 'camp', name: V, distance: 12, edge: true, grapple: true }], ['/api/game/fall', { campaign_id: 'camp', name: V, fatal: true }],
      ['/api/game/exposure', { campaign_id: 'camp', name: V, on: true }],
    ]);
    expect(out.map((o) => o.text)).toEqual([`${V} falls 12 m/yds. Too short to hurt.`, `${V} falls 12 m/yds. Too short to hurt.`, `${V}: exposed to the elements`]);
    post.mockClear();
    expect((await applyGmHazards('camp', block(m('hazard.end.exposure', V), m('fall.high', V), m('fall.12.wings', V)), post)).map((o) => o.text)).toEqual([`${V}: no longer exposed to the elements`, E.INVALID, E.INVALID]);
    expect(post.mock.calls).toEqual([['/api/game/exposure', { campaign_id: 'camp', name: V, on: false }]]);
    expect((await applyGmHazards('camp', block(m('hazard.exposure.now', V), m('fall', V)), post)).map((o) => o.text)).toEqual([E.INVALID]);
  });

  it('poisons and drugs (#539)', async () => {
    const post = vi.fn(async (url: string) => (url.endsWith('end') ? { name: V, ended: [{ intensity: 'mild', effect: 'Giggles' }] } : { combatant_id: null, name: V, kind: 'poison', intensity: 'strong', check: { total: 14, dv: 12, passed: true } }));
    const out = await applyGmHazards('camp', block(m('dose.poison.strong', V), m('dose.end', V), m('dose.end.mild', V)), post);
    expect(post.mock.calls).toEqual([
      ['/api/game/dose', { campaign_id: 'camp', name: V, kind: 'poison', intensity: 'strong' }],
      ['/api/game/dose/end', { campaign_id: 'camp', name: V }], ['/api/game/dose/end', { campaign_id: 'camp', name: V, intensity: 'mild' }],
    ]);
    expect(out[0].text).toContain('14 vs DV 12, resisted');
    expect(out[1].text).toContain('no longer under the effect of a drug (Giggles)');
    post.mockClear();
    expect((await applyGmHazards('camp', block(m('dose.poison.strong.now', V), m('dose.drug.mild', '')), post)).map((o) => o.text)).toEqual([E.INVALID, E.INVALID]);
    expect(post).not.toHaveBeenCalled();
  });

  it('somebody flashes out (#612)', async () => {
    const post = vi.fn(async (_url: string, body: unknown) => ({ flashed: { name: (body as { name: string }).name, now: true } })).mockResolvedValueOnce({ flashed: { name: V, now: false } }).mockRejectedValueOnce(new ApiError(409, FLASH_ERRORS.LOST));
    const out = await applyGmHazards('camp', block(m('drug.flash', V), m('drug.flash', V), m('drug.flash', 'Guard')), post);
    expect(post.mock.calls[0]).toEqual(['/api/game/flash-out', { campaign_id: 'camp', name: V }]);
    expect(out.map((o) => o.text)).toEqual([`${V} flashes out and loses the Action of their next Turn.`, FLASH_ERRORS.LOST, 'Guard flashes out and loses the Action of this Turn.']);
    post.mockClear();
    expect((await applyGmHazards('camp', block(m('drug.flash.now', V), m('drug.zip', V), m('drug.flash', '')), post)).map((o) => o.text)).toEqual([E.INVALID, E.INVALID, E.INVALID]);
    expect(post).not.toHaveBeenCalled();
  });

  it('what an EMP puts out (#601)', async () => {
    const post = vi.fn(async (_url: string, body: unknown) => ({ name: (body as { name: string }).name, left: 1 })).mockResolvedValueOnce({ name: 'Odd Leg', left: 0 });
    const out = await applyGmHazards('camp', block(m('emp.out.left', 'Odd Leg'), m('emp.out', 'Odd Lamp')), post);
    expect(post.mock.calls).toEqual([['/api/game/emp', { campaign_id: 'camp', name: 'Odd Leg', side: 'left' }], ['/api/game/emp', { campaign_id: 'camp', name: 'Odd Lamp' }]]);
    expect(out.map((o) => o.text)).toEqual(['Shorted out: Odd Leg', 'Shorted out: Odd Lamp; 1 more to pick']);
    post.mockClear();
    expect((await applyGmHazards('camp', block(m('emp.in', 'x'), m('emp.out.up', 'x'), m('emp.out.left.now', 'x')), post)).map((o) => o.text)).toEqual([E.INVALID, E.INVALID, E.INVALID]);
    expect(post).not.toHaveBeenCalled();
    expect((await applyGmHazards('camp', block(m('emp.out', 'x')), vi.fn().mockRejectedValue(new ApiError(409, SHORTED_ERRORS.NONE_DUE)))).map((o) => o.text)).toEqual([SHORTED_ERRORS.NONE_DUE]);
  });

  it('anything else is refused without a request, and only three are taken', async () => {
    const post = vi.fn();
    const bad = [m('hazard.lava', V), m('hazard.fire.mild', 5), m('hazard.fire.mild.more', V), m('hazard.vacuum', V)];
    expect(await applyGmHazards('camp', block(...bad), post)).toEqual([E.INVALID, E.INVALID, E.INVALID, E.TOO_MANY].map((text) => ({ kind: 'refused', text })));
    expect(post).not.toHaveBeenCalled();
    expect([hazardLabel(bad[0]), hazardLabel(bad[1])]).toEqual([V, '?']);
    expect([hasGmHazard(block(m('combat.hp', 1))), hasGmHazard({})]).toEqual([false, false]);
  });

  it('shows only the texts it knows, and stops at the rate limit', async () => {
    const post = vi.fn().mockRejectedValueOnce(new ApiError(409, E.WHO)).mockRejectedValueOnce(new ApiError(500, 'secret')).mockRejectedValueOnce(new ApiError(429, 'slow'));
    const fire = m('hazard.fire.mild', V);
    expect((await applyGmHazards('camp', block(fire, fire, fire), post)).map((o) => o.text)).toEqual([E.WHO, E.FAILED, GM_COMBAT_ERRORS.RATE_LIMITED]);
  });
});

describe('the window (#537)', () => {
  it('every choice is a request the server takes', () => {
    for (const { body } of HAZARD_CHOICES) expect(readHazardRequest({ campaign_id: 'c', combatant_id: 'x', ...body }, () => true)).not.toBeNull();
  });
  it('says what a hit of the current did, and how much breath is left', () => {
    const hit = { damage: { raw_damage: 16, penetrating_damage: 12 }, hp_after: 8, stabilization_lost: true };
    expect(hazardResultText({ combatant_id: 'x', name: V, hazard: 'electrocution', hit } as unknown as HazardResult, false)).toMatch(/is electrocuted: 16 damage, 12 through armor, HP 8, /);
    expect(activeHazards({ breath: { rounds_left: 9, vacuum: null } })).toEqual([{ hazard: 'drowning', text: 'Under water: 9 Rounds of breath left', end: 'Has air again' }]);
    expect(activeHazards({})).toEqual([]);
  });
});
