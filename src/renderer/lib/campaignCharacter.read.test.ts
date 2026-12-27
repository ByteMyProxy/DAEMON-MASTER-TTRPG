// #784: forms that ask in the same moment share one request; a later one gets its own. Invented data.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/api')>(), apiClient: { get: vi.fn() } }));

import { apiClient } from '@/lib/api';
import { readCampaignCharacter } from './campaignCharacter';

const get = apiClient.get as ReturnType<typeof vi.fn>;
beforeEach(() => { get.mockReset(); });

it('one request for the same moment, one per campaign, and a new one afterwards', async () => {
  let n = 0;
  get.mockImplementation(async () => ({ character: { name: `[EXAMPLE] ${++n}` } }));
  const answers = await Promise.all([readCampaignCharacter('a'), readCampaignCharacter('a'), readCampaignCharacter('b')]);
  expect(answers.map((a) => a.character?.name)).toEqual(['[EXAMPLE] 1', '[EXAMPLE] 1', '[EXAMPLE] 2']);
  expect((await readCampaignCharacter('a')).character?.name).toBe('[EXAMPLE] 3');
});

it('does not join a request that is still open from before a change', async () => {
  get.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValueOnce({ character: { name: '[EXAMPLE] new' } });
  void readCampaignCharacter('a');
  await Promise.resolve();
  expect((await readCampaignCharacter('a')).character?.name).toBe('[EXAMPLE] new');
});

it('a failed read fails for everybody who shared it, and the next one is tried again', async () => {
  get.mockRejectedValueOnce(new Error('Stub')).mockResolvedValueOnce({});
  const both = await Promise.allSettled([readCampaignCharacter('a'), readCampaignCharacter('a')]);
  expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected']);
  await expect(readCampaignCharacter('a')).resolves.toMatchObject({ character: null });
});
