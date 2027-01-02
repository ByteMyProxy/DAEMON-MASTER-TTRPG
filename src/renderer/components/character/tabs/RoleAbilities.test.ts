// @vitest-environment jsdom
// #503: every Role Ability on the sheet, and a new Role for Improvement Points. Invented data; the network is a stub.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ROLE_ABILITIES } from '@shared/data/__fixtures__/syntheticCatalog';
import { AWARENESS_ERRORS } from '@shared/rules/combatAwareness';
import { ROLE_RANK_ERRORS } from '@shared/rules/roleRanks';
import type { CyberpunkCharacter } from '@shared/types/character';
import { RoleAbilities } from './RoleAbilities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ID = '11111111-1111-4111-8111-111111111111';
const post = vi.mocked(apiClient.post);
let box: HTMLElement;
let root: Root;
const show = async (ranks: [string, number][], { ip = 5000, library = false } = {}) => {
  const list = ranks.map(([role, n]) => ({ role, gains: Array.from({ length: n }, () => ({})) }));
  const [role, rank] = ranks[ranks.length - 1];
  const character = { name: '[EXAMPLE] V', role, role_ability_rank: rank, role_ranks: list, ip, stats: {}, skills: [] } as unknown as CyberpunkCharacter;
  await act(async () => { root.render(createElement(RoleAbilities, { character, characterId: ID, campaignId: library ? undefined : ID, onSaved: vi.fn() })); });
};
const picker = () => box.querySelector<HTMLSelectElement>('select[aria-label="New Role"]');
const buy = () => [...box.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Buy rank 1'));
const raise = (name: string) => box.querySelector<HTMLButtonElement>(`button[aria-label="Raise ${name}"]`)!;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.get).mockResolvedValue({});
  post.mockResolvedValue({});
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(() => { act(() => root.unmount()); box.remove(); });

it('shows every Role with its rank, the newest first, and raises the one that is clicked', async () => {
  await show([['Solo', 4], ['Nomad', 1]]);
  expect(box.textContent!.replace(/\s+/g, ' ')).toMatch(/Moto \(Nomad\).*Combat Awareness \(Solo\)/i);
  expect(box.textContent).toContain('The Role the Street sees.');
  await act(async () => { raise('Combat Awareness').click(); });
  expect(post).toHaveBeenLastCalledWith(`/api/campaigns/${ID}/ip/spend`, expect.objectContaining({ role: 'Solo', role_ability_rank_to: 5, cost: 300 }));
  expect(box.querySelector('select[aria-label="Starting rank"]')).toBeNull(); // a bought rank 1 is no missing start
});

it('sells rank 1 of a Role the character does not have', async () => {
  await show([['Solo', 4]]);
  expect([...picker()!.options].map((o) => o.value)).not.toContain('Solo');
  expect(buy()!.disabled).toBe(true);
  act(() => { picker()!.value = 'Nomad'; picker()!.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => { buy()!.click(); });
  expect(post).toHaveBeenCalledWith(`/api/campaigns/${ID}/ip/spend`, expect.objectContaining({ new_role: 'Nomad', cost: 60 }));
});

it('says why none can be bought, and shows a refusal', async () => {
  await show([['Solo', 4], ['Nomad', 3]]);
  expect(box.textContent).toContain(ROLE_RANK_ERRORS.NEXT_ROLE);
  expect(picker()!.disabled).toBe(true);
  await show([['Solo', 4]], { ip: 59 });
  expect(box.textContent).toContain('Needs 60 IP');
  post.mockRejectedValue(new ApiError(400, '[EXAMPLE] refused'));
  await show([['Solo', 4]]);
  await act(async () => { raise('Combat Awareness').click(); });
  expect(box.querySelector('[role="alert"]')!.textContent).toBe('[EXAMPLE] refused');
});

it('a library character can buy nothing', async () => {
  await show([['Solo', 4]], { library: true });
  expect(raise('Combat Awareness').disabled).toBe(true);
  expect(picker()).toBeNull();
});

it('a Solo splits the points of Combat Awareness here, without the book nobody does (#505)', async () => {
  const put = vi.mocked(apiClient.put).mockResolvedValue({});
  const step = (label: string) => box.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const save = () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Split like this');
  await show([['Solo', 4], ['Media', 2]], { library: true });
  expect(box.textContent).toContain(AWARENESS_ERRORS.NO_TABLE);
  act(() => { setCatalogSnapshot({ 'role-abilities': SYN_ROLE_ABILITIES } as never); useCatalogStore.setState({ snapshotVersion: 't-505' }); });
  expect(save()!.disabled).toBe(true);
  act(() => step('More Sharp Beak')!.click());
  act(() => step('More Hard Shell')!.click()); // 5 points: too many
  expect(box.textContent).toContain('2 of 4 points left');
  await act(async () => { save()!.click(); });
  expect(put).toHaveBeenCalledWith(`/api/inventory/${ID}/combat-awareness`, { split: { precision: 1 } });
  put.mockRejectedValue(new ApiError(409, '[EXAMPLE] refused'));
  act(() => step('More Owl Eyes')!.click());
  await act(async () => { save()!.click(); });
  expect(box.querySelector('[role="alert"]')!.textContent).toBe('[EXAMPLE] refused');
  await show([['Media', 4]]);
  expect(save()).toBeUndefined();
  act(() => { setCatalogSnapshot({}); useCatalogStore.setState({ snapshotVersion: null }); });
});
