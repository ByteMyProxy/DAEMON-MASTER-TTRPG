// #487: a late character answer never replaces the campaign the player moved to.
import { it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn() } };
});

import { apiClient } from '@/lib/api';
import { useCharacterStore } from './characterStore';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

it('drops an answer once another fetch or a clear came after it', async () => {
  const answers: Array<(v: unknown) => void> = [];
  vi.mocked(apiClient.get).mockImplementation(() => new Promise((r) => { answers.push(r as never); }));
  const store = useCharacterStore.getState();
  const answer = (name: string) => ({ character: { name }, source_character_id: null, campaign_character_id: null });
  const first = store.fetchCharacter(A);
  const second = store.fetchCharacter(B);
  answers[1](answer('[EXAMPLE] B'));
  answers[0](answer('[EXAMPLE] A'));
  await Promise.all([first, second]);
  expect(useCharacterStore.getState()).toMatchObject({ activeCharacter: { name: '[EXAMPLE] B' }, loading: false });
  const third = store.fetchCharacter(A);
  store.clear();
  answers[2](answer('[EXAMPLE] A'));
  await third;
  expect(useCharacterStore.getState()).toMatchObject({ activeCharacter: null, loading: false });
});

it('an assign or unassign that settles after the player moved on leaves the shown character', async () => {
  const shown = { character: { name: '[EXAMPLE] B' }, source_character_id: null, campaign_character_id: null };
  const store = useCharacterStore.getState();
  for (const act of [() => store.assignCharacter(A, A), () => store.unassignCharacter(A)]) {
    for (const fails of [false, true]) {
      let settle: () => void = () => {};
      vi.mocked(apiClient.post).mockImplementation(() => new Promise((ok, no) => { settle = () => (fails ? no(new Error('x')) : ok({})); }) as never);
      vi.mocked(apiClient.get).mockImplementation(async (url: string) => (url.endsWith(B) ? shown : { ...shown, character: { name: '[EXAMPLE] A' } }) as never);
      const late = act().catch(() => {});
      await store.fetchCharacter(B);
      settle();
      await late;
      expect(useCharacterStore.getState()).toMatchObject({ activeCharacter: { name: '[EXAMPLE] B' }, loading: false, error: null });
    }
  }
});
