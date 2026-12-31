// #636: where a GM message says the character is. Invented places.
import { describe, it, expect, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { applyGmPlace, hasGmPlace, isGmPlace, placeLabel } from '@/lib/gmPlace';
import { isValidMechanicsBlock } from '@/lib/mechanicsDispatcher';
import { PLACE_ERRORS as E } from '@shared/rules/places';
import { validateMechanicsBlock } from '@shared/schemas/chat';
import type { StateMutation } from '@shared/types/chat';

const move = (over: object = {}) => ({ field: 'location.current', value: '[EXAMPLE] Dock Nine', threat_rating: 'Combat', ...over }) as StateMutation;
const block = (...state_mutations: StateMutation[]) => ({ state_mutations });
const view = { current: 'Dock', places: [{ name: 'Dock', threat_rating: 'Combat' }, { name: 'B' }] };

describe('the GM moves the character (#636)', () => {
  it('sends the first one only, and nothing that is not the GM\'s to say', async () => {
    const post = vi.fn().mockResolvedValue(view);
    const out = await applyGmPlace('camp', block(move({ here: false, delta: 3, name: 'x' }), move()), post);
    expect(post.mock.calls).toEqual([['/api/game/place', { campaign_id: 'camp', name: '[EXAMPLE] Dock Nine', threat_rating: 'Combat', here: true }]]);
    expect(out).toEqual([{ kind: 'applied', text: 'Now at Dock (Combat)' }, { kind: 'refused', text: E.TOO_MANY }]);
  });
  it('a place without a rating says only its name', async () => {
    expect(await applyGmPlace('camp', block(move({ threat_rating: undefined })), vi.fn().mockResolvedValue({ ...view, current: 'B' }))).toEqual([{ kind: 'applied', text: 'Now at B' }]);
  });
  it.each([
    [new ApiError(400, E.RATING), E.RATING], [new ApiError(429, 'x'), 'Rate limited'], [new ApiError(500, 'secret'), E.FAILED], [new Error('x'), E.FAILED],
  ])('%s is one fixed line', async (err, text) => {
    expect(await applyGmPlace('camp', block(move()), vi.fn().mockRejectedValue(err))).toEqual([{ kind: 'refused', text }]);
  });
  it('is a valid block, and a bad one does not cost the message its other changes', () => {
    expect(validateMechanicsBlock(block(move(), move({ threat_rating: null })))).toBe(true);
    expect(isValidMechanicsBlock(block(move({ value: { a: 1 }, threat_rating: 5 }), { field: 'character.money', delta: 5 }))).toBe(true);
    expect([hasGmPlace(block(move())), hasGmPlace(block({ field: 'location.x', value: 'a' })), isGmPlace(move())]).toEqual([true, false, true]);
  });
  it('the card label takes any shape', () => {
    expect(placeLabel(move({ value: `a\u202e${'b'.repeat(300)}` }))).toBe(`a${'b'.repeat(99)} (Combat)`);
    expect(placeLabel(move({ value: {}, threat_rating: [] }))).toBe('?');
  });
});
