// #498: GM items from the message to the server and back onto the card. Invented names.
import { describe, it, expect, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { applyGmGrant, grantLabel, hasGmGrant } from '@/lib/gmGrant';
import { isValidMechanicsBlock } from '@/lib/mechanicsDispatcher';
import { validateMechanicsBlock } from '@shared/schemas/chat';
import { GRANT_ERRORS } from '@shared/data/gmGrant';
import type { MechanicsBlock, StateMutation } from '@shared/types/chat';

const add = (value: unknown, over: object = {}) => ({ field: 'inventory.add', value, category: 'gear', delta: 1, ...over }) as StateMutation;
const block = (...state_mutations: StateMutation[]): MechanicsBlock => ({ state_mutations });
const granted = (over: object) => ({ status: 'granted', name: '[EXAMPLE] Card', category: 'gear', quantity: 1, in_catalog: true, ...over });

describe('GM items (#498)', () => {
  it('sends only the item fields, at most four, for the message campaign', async () => {
    const post = vi.fn().mockResolvedValue({ character_id: 'c1', results: [granted({}), granted({ quantity: 3, in_catalog: false }), granted({ quantity: 2, rounds: 20, ammo_type: 'bullet' }), { status: 'refused', reason: GRANT_ERRORS.UNKNOWN }] });
    const money: StateMutation = { field: 'character.money', delta: 5 };
    const out = await applyGmGrant('camp', block(money, add('a', { price: 1 }), add('b'), add('c'), add('d'), add('e')), post);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/api/game/grant-items', { campaign_id: 'camp', items: ['a', 'b', 'c', 'd'].map((value) => ({ value, category: 'gear', delta: 1, ammo_type: undefined })) });
    expect(out).toEqual({ characterId: 'c1', outcomes: [
      { kind: 'applied', text: 'Received [EXAMPLE] Card' },
      { kind: 'applied', text: 'Received [EXAMPLE] Card ×3 (not in catalog)' },
      { kind: 'applied', text: 'Received [EXAMPLE] Card (20 rounds, bullet)' },
      { kind: 'refused', text: GRANT_ERRORS.UNKNOWN },
      { kind: 'refused', text: GRANT_ERRORS.TOO_MANY },
    ] });
  });

  it('an unknown refusal text is never shown, and nothing granted names no character', async () => {
    const post = vi.fn().mockResolvedValue({ character_id: 'c1', results: [{ status: 'refused', reason: 'raw text' }] });
    expect(await applyGmGrant('camp', block(add('a')), post)).toEqual({ characterId: null, outcomes: [{ kind: 'refused', text: GRANT_ERRORS.FAILED }] });
  });

  it.each([
    [new ApiError(429, 'x'), 'Rate limited'],
    [new ApiError(409, GRANT_ERRORS.NO_CHARACTER), GRANT_ERRORS.NO_CHARACTER],
    [new ApiError(500, 'secret detail'), GRANT_ERRORS.FAILED],
    [new Error('x'), GRANT_ERRORS.FAILED],
  ])('a failed request (%s) is one fixed line', async (err, text) => {
    expect((await applyGmGrant('camp', block(add('a')), vi.fn().mockRejectedValue(err))).outcomes).toEqual([{ kind: 'refused', text }]);
  });

  it('#742: a failed request still says that the fifth item was not taken', async () => {
    const many = block(add('a'), add('b'), add('c'), add('d'), add('e'));
    expect((await applyGmGrant('camp', many, vi.fn().mockRejectedValue(new Error('x')))).outcomes)
      .toEqual([{ kind: 'refused', text: GRANT_ERRORS.FAILED }, { kind: 'refused', text: GRANT_ERRORS.TOO_MANY }]);
  });

  it('one odd item does not cost the message its other changes', () => {
    const odd = { state_mutations: [{ field: 'combat.hp', delta: -3 }, add('a', { delta: null, ammo_type: null }), add(['x'], { category: 7 })] };
    expect(isValidMechanicsBlock(odd)).toBe(true);
    expect(isValidMechanicsBlock({ state_mutations: [{ field: 'character.money', delta: null }] })).toBe(false);
    expect(isValidMechanicsBlock(JSON.parse('{"state_mutations":[{"field":"inventory.add","__proto__":{"value":"x"}}]}'))).toBe(false);
    expect(validateMechanicsBlock({ state_mutations: [add('a', { ammo_type: null })] })).toBe(true);
  });

  it('only the exact field is an item, and the card shows a clean short name', () => {
    expect(hasGmGrant(block({ field: 'inventory.balance', delta: 1 }))).toBe(false);
    expect(hasGmGrant(block(add('a')))).toBe(true);
    expect(grantLabel(add(` a\u202E${'b'.repeat(100)}`))).toBe(`a${'b'.repeat(79)}`);
    expect(grantLabel(add({}))).toBe('?');
  });
});
