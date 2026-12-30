import { describe, expect, it } from 'vitest';
import type { Involves } from '@shared/combat/injuryEffects';
import { involvedAtFirst, involvesToSend } from './involves';

const open = (...of: Involves[]) => of.map((involves) => ({ involves, text: '-1 [EXAMPLE]' }));

describe('what a check involves (#532)', () => {
  it('is both senses at first, or what the GM said', () => {
    expect([involvedAtFirst(undefined), involvedAtFirst(['hand']), involvedAtFirst([])]).toEqual([['vision', 'hearing'], ['hand'], []]);
  });
  it.each<[string, ReturnType<typeof open>, Involves[] | null, Involves[] | undefined, Involves[] | undefined]>([
    ['nothing to ask, nothing said', open(), null, undefined, undefined],
    ['nothing to ask: what the GM said, for the opponent', open(), null, ['hearing'], ['hearing']],
    ['asked and left as it was', open('vision', 'hearing'), null, undefined, ['vision', 'hearing']],
    ['asked and unticked', open('vision'), [], undefined, []],
    ['asked about one, the GM said the other', open('vision'), ['vision'], ['hearing'], ['vision', 'hearing']],
    ['speech is off until somebody says so', open('speech'), null, undefined, []],
  ])('%s', (_what, asked, ticked, said, sent) => { expect(involvesToSend(asked, ticked, said)).toEqual(sent); });
});
