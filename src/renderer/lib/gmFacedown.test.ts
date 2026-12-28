// #626: what a GM message says about Facedowns. Invented names.
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { applyGmFacedowns, hasGmFacedown } from '@/lib/gmFacedown';
import { stripOfferFences } from '@/lib/mechanicsDispatcher';
import { FACEDOWN_ERRORS as E } from '@shared/combat/facedown';
import type { StateMutation } from '@shared/types/chat';

const block = (...state_mutations: StateMutation[]) => ({ state_mutations });
const m = (field: string, value: unknown) => ({ field, value }) as StateMutation;

describe('GM Facedowns (#626)', () => {
  it('the changes go to the server as they are meant', async () => {
    const post = vi.fn().mockResolvedValue({});
    const out = await applyGmFacedowns('camp', block(m('facedown.stands', '[EXAMPLE] Boss'), m('facedown.defeated', '[EXAMPLE] Boss'), m('facedown.defeated_by', '[EXAMPLE] Thug')), post);
    expect(post.mock.calls).toEqual([
      ['/api/game/facedown/choice', { campaign_id: 'camp', by: 'gm', name: '[EXAMPLE] Boss', choice: 'stand' }],
      ['/api/game/facedown/over', { campaign_id: 'camp', name: '[EXAMPLE] Boss', winner: 'player' }],
      ['/api/game/facedown/over', { campaign_id: 'camp', name: '[EXAMPLE] Thug', winner: 'npc' }],
    ]);
    expect(out.map((o) => o.kind)).toEqual(['applied', 'applied', 'applied']);
    await applyGmFacedowns('camp', block(m('facedown.backs_down', '[EXAMPLE] Boss')), post);
    expect(post).toHaveBeenLastCalledWith('/api/game/facedown/choice', { campaign_id: 'camp', by: 'gm', name: '[EXAMPLE] Boss', choice: 'back_down' });
  });

  it('anything else is refused without a request, and only three are taken', async () => {
    const post = vi.fn().mockResolvedValue({});
    const bad = [m('facedown.stands', ' '), m('facedown.defeated', 5), m('facedown.choice', 'stand'), m('facedown.stands', 'x')];
    expect(await applyGmFacedowns('camp', block(...bad), post)).toEqual([E.INVALID, E.INVALID, E.INVALID, E.TOO_MANY].map((text) => ({ kind: 'refused', text })));
    expect(post).not.toHaveBeenCalled();
  });

  it('a refusal is one fixed line, and a rate limit stops the rest', async () => {
    const run = (err: Error) => applyGmFacedowns('camp', block(m('facedown.stands', 'x'), m('facedown.stands', 'x')), vi.fn().mockRejectedValue(err));
    expect((await run(new ApiError(409, E.NO_CHOICE))).map((o) => o.text)).toEqual([E.NO_CHOICE, E.NO_CHOICE]);
    expect((await run(new ApiError(500, 'secret'))).map((o) => o.text)).toEqual([E.FAILED, E.FAILED]);
    expect((await run(new ApiError(429, 'x'))).map((o) => o.text)).toEqual(['Rate limited']);
  });

  it('is told from other changes, and the call is never text', () => {
    expect([hasGmFacedown(block(m('facedown.stands', 'x'))), hasGmFacedown(block(m('combat.hp', 1))), hasGmFacedown({})]).toEqual([true, false, false]);
    expect(stripOfferFences('A.\n<!--FACEDOWN {"opponent":"B"} FACEDOWN-->').trim()).toBe('A.');
  });
});
