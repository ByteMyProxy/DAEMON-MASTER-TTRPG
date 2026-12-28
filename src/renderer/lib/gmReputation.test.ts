// #625: Reputation awards of a GM message. Invented deeds.
import { describe, it, expect, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { applyGmReputation, awardLabel, hasGmReputation, isGmReputation } from '@/lib/gmReputation';
import { isValidMechanicsBlock } from '@/lib/mechanicsDispatcher';
import { validateMechanicsBlock } from '@shared/schemas/chat';
import { REPUTATION_ERRORS as E } from '@shared/rules/reputation';
import type { StateMutation } from '@shared/types/chat';

const award = (over: object = {}) => ({ field: 'reputation.award', level: 4, deed: '[EXAMPLE] deed', ...over }) as StateMutation;
const old: StateMutation = { field: 'reputation.base', delta: 1 };
const block = (...state_mutations: StateMutation[]) => ({ state_mutations });
const answer = (replaced: boolean) => ({ replaced, previous: { base: 2 }, current: replaced ? { base: 4, deed: '[EXAMPLE] deed', negative: true } : { base: 6, deed: 'x' } });

describe('GM Reputation (#625)', () => {
  it('sends the first award only, without anything that is not the GM\'s to say', async () => {
    const post = vi.fn().mockResolvedValue(answer(true));
    const out = await applyGmReputation('camp', block(award({ negative: true, replace: true, correction: true, delta: 3 }), award(), old), post);
    expect(post.mock.calls).toEqual([['/api/game/reputation', { campaign_id: 'camp', level: 4, deed: '[EXAMPLE] deed', negative: true, replace: true }]]);
    expect(out).toEqual([{ kind: 'applied', text: 'Reputation is now 4 (negative): [EXAMPLE] deed' }, { kind: 'refused', text: E.TOO_MANY }, { kind: 'refused', text: E.OLD }]);
  });

  it('an old delta sends nothing', async () => {
    const post = vi.fn();
    expect(await applyGmReputation('camp', block(old, old), post)).toEqual([{ kind: 'refused', text: E.OLD }]);
    expect(post).not.toHaveBeenCalled();
  });

  it('an award that changed nothing says so', async () => {
    expect(await applyGmReputation('camp', block(award()), vi.fn().mockResolvedValue(answer(false)))).toEqual([{ kind: 'note', text: 'Reputation stays 6' }]);
  });

  it.each([
    [new ApiError(400, E.LEVEL), E.LEVEL], [new ApiError(429, 'x'), 'Rate limited'], [new ApiError(500, 'secret'), E.FAILED], [new Error('x'), E.FAILED],
  ])('%s is one fixed line', async (err, text) => {
    expect(await applyGmReputation('camp', block(award()), vi.fn().mockRejectedValue(err))).toEqual([{ kind: 'refused', text }]);
  });

  it('is a valid block, and a bad award does not cost the message its other changes', () => {
    expect(validateMechanicsBlock(block(award({ negative: true, replace: null })))).toBe(true);
    expect(isValidMechanicsBlock(block(award({ level: 'x', delta: null }), { field: 'character.money', delta: 5 }))).toBe(true);
    expect(hasGmReputation(block({ field: 'reputation.heat', delta: 1 }))).toBe(false);
    expect([award(), old].every(isGmReputation)).toBe(true);
  });

  it('the card label takes any shape', () => {
    expect(awardLabel(award({ negative: true, deed: `a\u202e${'b'.repeat(300)}` }))).toBe(`Level 4 (negative) a${'b'.repeat(199)}`);
    expect(awardLabel(award({ level: {}, deed: [] }))).toBe('?');
  });
});
