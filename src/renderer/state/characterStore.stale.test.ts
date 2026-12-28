// #487: a late character answer never replaces the campaign the player moved to.
import { it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn() } };
});

import { apiClient } from '@/lib/api';
import { useCharacterStore } from './characterStore';
import { useCombatStore } from './combatStore';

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

it('an assign or unassign answer still counts when the same campaign was read meanwhile', async () => {
  const store = useCharacterStore.getState();
  const answer = (name: string | null) => ({ character: name && { name }, source_character_id: null, campaign_character_id: null });
  let onServer: string | null = null;
  vi.mocked(apiClient.get).mockImplementation(async () => answer(onServer) as never);
  for (const [act, after] of [[() => store.assignCharacter(A, A), '[EXAMPLE] A'], [() => store.unassignCharacter(A), null]] as const) {
    let settle: () => void = () => {};
    vi.mocked(apiClient.post).mockImplementation(() => new Promise((ok) => { settle = () => { onServer = after; ok({}); }; }) as never);
    const change = act();
    await store.fetchCharacter(A);
    settle();
    await change;
    expect(useCharacterStore.getState()).toMatchObject({ activeCharacter: after && { name: after }, loading: false });
  }
});

it('a refused assign to another campaign keeps the read it overtook out; of two changes the later one counts', async () => {
  const store = useCharacterStore.getState();
  store.clear();
  const gets: Array<(v: unknown) => void> = [];
  // The fight is read again as well; only the sheets count here
  vi.mocked(apiClient.get).mockImplementation((url: string) => new Promise((r) => { if (url.startsWith('/api/game/character/')) gets.push(r as never); }));
  const late = { character: { name: '[EXAMPLE] late' }, source_character_id: null, campaign_character_id: null };
  vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('x'));
  const read = store.fetchCharacter(B);
  await store.assignCharacter(A, A).catch(() => {});
  gets[0](late);
  await read;
  expect(useCharacterStore.getState()).toMatchObject({ activeCharacter: null, loading: false });
  vi.mocked(apiClient.post).mockResolvedValue({});
  const assign = store.assignCharacter(A, A);
  await vi.waitFor(() => expect(gets).toHaveLength(2));
  await store.unassignCharacter(A);
  gets[1](late);
  await assign;
  expect(useCharacterStore.getState()).toMatchObject({ activeCharacter: null, loading: false });
});

it('another character on the campaign reads its fight again: who fears whom belongs to the character (#626)', async () => {
  const old = useCombatStore.getState().refreshFight;
  const refreshFight = vi.fn(async () => undefined);
  const status = { facedown: { fears: [] } } as never;
  useCombatStore.setState({ refreshFight, status, statusFor: A });
  vi.mocked(apiClient.post).mockResolvedValue({} as never);
  vi.mocked(apiClient.get).mockResolvedValue({ character: null, source_character_id: null, campaign_character_id: null } as never);
  await useCharacterStore.getState().assignCharacter(A, A);
  expect(useCombatStore.getState().status).toBe(status);
  // Without a character the server has no status to answer with, so the old one has to go by itself
  await useCharacterStore.getState().unassignCharacter(A);
  expect(useCombatStore.getState()).toMatchObject({ status: null, statusFor: null });
  expect(refreshFight.mock.calls).toEqual([[A], [A]]);
  useCombatStore.setState({ refreshFight: old });
});
