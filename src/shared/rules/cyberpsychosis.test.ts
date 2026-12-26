import { clearHumanity, copyHumanity, cyberpsychosisForGM, isGmControlled, withHumanity } from './cyberpsychosis.js';
import { humanityEventsForGM, readHumanityLossFence, traumaForGM, traumaRow, traumaTaken, withoutHumanityLossFences } from './trauma.js';
import { cleanChange, sculptForGM, sculptOrderProblem, sculptRow, SCULPT_ERRORS } from './bodysculpt.js';
import { SYN_MEDICAL } from '../data/__fixtures__/syntheticCatalog.js';

describe('who plays the character (#557, Core PDF p.233)', () => {
  it.each([
    [{ humanity: 5 }, 0, false], [{ humanity: 5 }, -1, true], [{ humanity: -3 }, 0, true], [{ humanity: -3 }, 1, false],
    [{ humanity: 0, gm_controlled: true }, 0, true], [{ humanity: 0, gm_controlled: true }, 1, false], [{ humanity: 0 }, 0, false],
    [{}, 0, false], [{ humanity: 5, gm_controlled: true }, 0, false],
  ])('%j to %i: the GM plays them = %s', (record, after, controlled) => {
    const next = withHumanity({ name: 'x', ...record }, after);
    expect(next).toEqual({ name: 'x', humanity: after, ...(controlled ? { gm_controlled: true } : {}) });
    expect(isGmControlled(next)).toBe(controlled);
    expect(isGmControlled(JSON.stringify(next))).toBe(controlled);
  });

  it('unreadable records are nobody\'s', () => {
    for (const raw of [null, undefined, 'x', [], { humanity: '-5' }, { humanity: -500 }, { gm_controlled: true }, { humanity: 0, gm_controlled: 'true' }]) expect(isGmControlled(raw)).toBe(false);
  });

  it('copies the pair or nothing', () => {
    const to: Record<string, unknown> = { humanity: 0, gm_controlled: true };
    expect([copyHumanity({ humanity: 'x', gm_controlled: false }, to), to]).toEqual([false, { humanity: 0, gm_controlled: true }]);
    expect([copyHumanity({ humanity: 0 }, to), to]).toEqual([true, { humanity: 0 }]);
    copyHumanity({ humanity: -2 }, to);
    expect(to).toEqual({ humanity: -2, gm_controlled: true });
    clearHumanity(to);
    expect(to).toEqual({});
  });

  it('the GM reads the tier only from Empathy 2 down', () => {
    expect([30, 29, 19, 9, 0, -1].map((humanity) => cyberpsychosisForGM({ humanity }, true))).toEqual([
      undefined, { tier: 'borderline_dissociative' }, { tier: 'borderline_cyberpsychosis' }, { tier: 'cyberpsychosis' }, { tier: 'cyberpsychosis' },
      { tier: 'extreme', gm_controlled: true },
    ]);
    expect(cyberpsychosisForGM({ humanity: 0, gm_controlled: true }, true)).toEqual({ tier: 'cyberpsychosis', gm_controlled: true });
    expect(cyberpsychosisForGM({ humanity: -1 }, false)).toEqual({ tier: 'extreme' });
    expect(cyberpsychosisForGM({}, true)).toBeUndefined();
  });
});

describe('the HUMANITY_LOSS fence', () => {
  const fence = (json: string) => `<!--HUMANITY_LOSS\n${json}\nHUMANITY_LOSS-->`;
  it('takes the first valid one', () => {
    expect(readHumanityLossFence(`a ${fence('{"event":" Bad  day\\u200b "}')} b ${fence('{"event":"Other"}')}`)).toBe('Bad day');
    expect(readHumanityLossFence(`${fence('{nope')}${fence('[]')}${fence('{"event":3}')}${fence('{"event":" "}')}${fence('{"event":"Bad day"}')}`)).toBe('Bad day');
    for (const text of ['', 'HUMANITY_LOSS', '<!--HUMANITY_LOSS {"event":"x"}', fence('{"events":"x"}'), fence(`{"event":"${'x'.repeat(201)}"}`), fence('{"__proto__":{"event":"x"}}')]) {
      expect(readHumanityLossFence(text)).toBeNull();
    }
  });
  it('stays linear on many openings', () => {
    const start = performance.now();
    readHumanityLossFence('<!--HUMANITY_LOSS'.repeat(60_000));
    readHumanityLossFence('<!--HUMANITY_LOSS HUMANITY_LOSS-->'.repeat(30_000));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
  it('finds the row however the model writes it, never another kind of row', () => {
    expect(traumaRow(SYN_MEDICAL, '[example] TRAUMA 2')?.humanity_loss).toBe('2d6');
    for (const event of ['', 'the', '[EXAMPLE] exotic bodysculpting', '[EXAMPLE] trauma 9']) expect(traumaRow(SYN_MEDICAL, event)).toBeUndefined();
    expect(humanityEventsForGM([])).toBeUndefined();
    expect(humanityEventsForGM(SYN_MEDICAL)).toHaveLength(4);
  });
  it('is shown without its fences, however they are written', () => {
    expect(withoutHumanityLossFences('A<!--HUMANITY_LOSS x HUMANITY_LOSS-->B<!--HUMANITY_LOSS HUMANITY_LOSS--> ')).toBe('AB');
    expect(withoutHumanityLossFences('A <!--HUMANITY_LOSS open')).toBe('A <!--HUMANITY_LOSS open');
  });
  it('is taken once, and an older message never after it', () => {
    const at = '2026-01-02T00:00:00.000Z';
    const done = { message_id: 'm', event: 'x', lost: 1, humanity: 2, at };
    expect(traumaTaken(done, { id: 'm', created_at: '2026-01-03T00:00:00.000Z' })).toBe(true);
    expect(traumaTaken(done, { id: 'n', created_at: at })).toBe(true);
    expect(traumaTaken(done, { id: 'n', created_at: '2026-01-02T00:00:00.001Z' })).toBe(false);
    expect(traumaTaken(undefined, { id: 'n', created_at: at })).toBe(false);
    expect(traumaForGM(done, undefined)).toEqual({ event: 'x', humanity_lost: 1, humanity: 2 });
    expect([traumaForGM(done, at), traumaForGM({ ...done, lost: 'x' }, undefined), traumaForGM(null, undefined)]).toEqual([undefined, undefined, undefined]);
  });
});

describe('a Bodysculpting order', () => {
  it('says what is wrong with it', () => {
    const order = { type: 'exotic', by: 'medtech', tech: 6, skill_level: 4, change: 'x' } as const;
    expect(sculptOrderProblem(order)).toBeNull();
    expect(sculptOrderProblem({ ...order, by: 'self' })).toBe(SCULPT_ERRORS.SELF);
    for (const bad of [{ tech: 0 }, { tech: 21 }, { skill_level: 11 }, { skill_level: undefined }, { tech: 1.5 }]) expect(sculptOrderProblem({ ...order, ...bad })).toBe(SCULPT_ERRORS.MEDTECH);
    expect(sculptOrderProblem({ ...order, type: 'standard', therapeutic: true })).toBe(SCULPT_ERRORS.THERAPEUTIC);
    expect(sculptOrderProblem({ ...order, change: '\n\u200b' })).toBe(SCULPT_ERRORS.CHANGE);
    expect(cleanChange(`a\n\n b ${'x'.repeat(500)}`)).toHaveLength(200);
  });
  it('an exotic row without its dice is no row (#252)', () => {
    const rows = SYN_MEDICAL.map((r) => (r.kind === 'bodysculpt' ? { ...r, humanity_loss: undefined } : r));
    expect([sculptRow(rows, 'standard')?.cost, sculptRow(rows, 'exotic')]).toEqual([440, undefined]);
  });
  it('is told once, and only when readable', () => {
    const done = { type: 'exotic', by: 'medtech', success: false, change: 'x\ny', lost: 0, at: '2026-01-02T00:00:00.000Z' };
    expect(sculptForGM(done, undefined)).toEqual({ bodysculpting: 'Exotic Bodysculpting', by: 'another Medtech', success: false, change: 'x y', humanity_lost: 0, hours: 2 });
    expect([sculptForGM(done, done.at), sculptForGM({ ...done, by: 'x' }, undefined)]).toEqual([undefined, undefined]);
  });
});
