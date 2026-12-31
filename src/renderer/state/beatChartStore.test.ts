// #632: load, edit, move and generate the Beat Chart, and the GM's step next to them. Invented [EXAMPLE] data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { ApiError, apiClient } from '@/lib/api';
import { draftOf, setBeat } from '@/lib/beatDraft';
import { BEAT_CHART_ERRORS } from '@shared/rules/beatChart';
import type { BeatChart } from '@shared/types/session';
import type { Campaign } from '@shared/types/campaign';
import { useBeatChartStore } from './beatChartStore';
import { useCampaignStore } from './campaignStore';
import { useRestoreRevisionStore } from './restoreRevisionStore';

const api = apiClient as unknown as Record<'get' | 'post' | 'patch' | 'put', ReturnType<typeof vi.fn>>;
const chartAt = (current_index: number, summary = '[EXAMPLE]'): BeatChart => ({
  beats: [
    { type: 'hook', subtype: '[EXAMPLE]', summary, completed: current_index > 0 },
    { type: 'climax', kind: 'Final Act', subtype: '[EXAMPLE]', summary: '[EXAMPLE]', completed: current_index > 1 },
    { type: 'resolution', kind: 'Happy Ending', subtype: '[EXAMPLE]', summary: '[EXAMPLE]', completed: false },
  ],
  current_index,
  session_start_iso: '2026-12-30T00:00:00.000Z',
});
const URL = '/api/sessions/s1/beat-chart';
const store = () => useBeatChartStore.getState();
const held = <T>() => { let give!: (value: T) => void; let fail!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { give = a; fail = b; }); return { promise, give, fail }; };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  vi.resetAllMocks();
  useCampaignStore.setState({ activeCampaign: null });
  useCampaignStore.setState({ activeCampaign: { id: 'a' } as Campaign });
  api.get.mockResolvedValueOnce(chartAt(0));
  await store().load('s1');
});

describe('the player', () => {
  it('loads, edits and moves the chart with GET, PUT and PATCH', async () => {
    expect(api.get).toHaveBeenCalledWith(URL);
    expect(store()).toMatchObject({ chart: chartAt(0), loading: false, error: null });

    api.put.mockResolvedValueOnce(chartAt(0, 'new'));
    expect(await store().save(setBeat(draftOf(store().chart), 0, { summary: 'new' }))).toBe(true);
    expect(api.put).toHaveBeenCalledWith(URL, chartAt(0, 'new'));

    api.patch.mockResolvedValueOnce(chartAt(1));
    expect(await store().move(1)).toBe(true);
    expect(api.patch).toHaveBeenLastCalledWith(URL, { current_index: 1, beat_index: 0, completed: true });
    expect(store().chart?.current_index).toBe(1);

    api.patch.mockResolvedValueOnce(chartAt(0));
    await store().move(-1);
    expect(api.patch).toHaveBeenLastCalledWith(URL, { current_index: 0, beat_index: 0, completed: false });

    api.patch.mockResolvedValueOnce(chartAt(2));
    await store().finish(true);
    expect(api.patch).toHaveBeenLastCalledWith(URL, { beat_index: 2, completed: true });
  });

  it('cannot step back from the Hook', async () => {
    expect(await store().move(-1)).toBe(false);
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('reads why a save was refused; the chart stays', async () => {
    api.put.mockRejectedValueOnce(new ApiError(400, BEAT_CHART_ERRORS.ALTERNATE));
    expect(await store().save(draftOf(chartAt(0)))).toBe(false);
    expect(store()).toMatchObject({ error: BEAT_CHART_ERRORS.ALTERNATE, chart: chartAt(0), working: false });
    api.put.mockRejectedValueOnce(new ApiError(400, '[EXAMPLE] something else'));
    await store().save(draftOf(chartAt(0)));
    expect(store().error).toBe('Not saved');
  });

  it('reads the chart again when it is not certain that a change was saved', async () => {
    api.patch.mockRejectedValueOnce(new TypeError('network'));
    api.get.mockResolvedValueOnce(chartAt(1));
    expect(await store().move(1)).toBe(false);
    expect(store()).toMatchObject({ chart: chartAt(1), error: 'It is not certain that this was saved' });
  });

  it('a save whose answer was lost is one when the server has it', async () => {
    const draft = setBeat(draftOf(chartAt(0)), 0, { summary: 'new' });
    api.put.mockRejectedValueOnce(new TypeError('network'));
    api.get.mockResolvedValueOnce(chartAt(1, 'new')); // and the GM has moved on
    expect(await store().save(draft)).toBe(true);
    expect(store()).toMatchObject({ chart: chartAt(1, 'new'), error: null });
    api.put.mockRejectedValueOnce(new TypeError('network'));
    api.get.mockResolvedValueOnce(chartAt(1, 'old'));
    expect(await store().save(draft)).toBe(false);
    expect(store().error).toBe('It is not certain that this was saved');
  });

  it('puts nothing in the place of a chart that could not be read', async () => {
    api.get.mockRejectedValueOnce(new ApiError(500, 'x'));
    await store().load('s1');
    expect(store()).toMatchObject({ chart: null, unread: true, error: 'The Beat Chart could not be read' });
    expect([await store().generate(4, ''), await store().save(draftOf(null))]).toEqual([false, false]);
    expect([api.post.mock.calls.length, api.put.mock.calls.length]).toEqual([0, 0]);
    api.get.mockResolvedValueOnce(chartAt(1));
    await store().load('s1');
    expect(store()).toMatchObject({ chart: chartAt(1), unread: false, error: null });
  });

  it('knows that nothing was read when a step of the GM overtook the first read and the next one failed', async () => {
    const first = held<BeatChart>();
    api.get.mockReturnValueOnce(first.promise);
    const loading = store().load('s1');
    api.patch.mockRejectedValueOnce(new TypeError('network'));
    api.get.mockRejectedValueOnce(new TypeError('network'));
    await store().gmAdvance('a', 's1', 1);
    first.give(chartAt(0));
    await loading;
    expect(store()).toMatchObject({ chart: null, loading: false, unread: true, error: 'The Beat Chart could not be read' });
    api.patch.mockRejectedValueOnce(new TypeError('network'));
    api.get.mockResolvedValueOnce(chartAt(1));
    await store().gmAdvance('a', 's1', 1);
    expect(store()).toMatchObject({ chart: chartAt(1), unread: false, error: null });
  });

  it('hears that a stored chart has to be replaced', async () => {
    api.get.mockRejectedValueOnce(new ApiError(400, BEAT_CHART_ERRORS.STORED));
    await store().load('s1');
    expect(store()).toMatchObject({ chart: null, error: BEAT_CHART_ERRORS.STORED, loading: false, unread: false });
  });
});

describe('answers that come too late', () => {
  it('a chart of another session changes nothing', async () => {
    const late = held<BeatChart>();
    api.get.mockReturnValueOnce(late.promise).mockResolvedValueOnce(null);
    const first = store().load('s2');
    await store().load('s3');
    late.give(chartAt(2));
    await first;
    expect(store()).toMatchObject({ sessionId: 's3', chart: null });
  });

  it('a save of the session that was left changes nothing', async () => {
    const late = held<BeatChart>();
    api.put.mockReturnValueOnce(late.promise);
    const saving = store().save(draftOf(chartAt(0)));
    await settle();
    api.get.mockResolvedValueOnce(null);
    await store().load('s2');
    late.give(chartAt(2));
    await saving;
    expect(store()).toMatchObject({ sessionId: 's2', chart: null, error: null });
  });

  it('a read that a change overtook is dropped', async () => {
    const read = held<BeatChart>();
    api.get.mockReturnValueOnce(read.promise);
    const loading = store().load('s1');
    api.patch.mockResolvedValueOnce(chartAt(1));
    await store().gmAdvance('a', 's1', 1);
    read.give(chartAt(0));
    await loading;
    expect(store()).toMatchObject({ chart: chartAt(1), loading: false });
  });

  it('another campaign empties the store', () => {
    useCampaignStore.setState({ activeCampaign: { id: 'b' } as Campaign });
    expect(store()).toMatchObject({ sessionId: null, chart: null });
  });

  it('what was sent before a snapshot was restored is not shown', async () => {
    const late = held<BeatChart>();
    api.patch.mockReturnValueOnce(late.promise);
    const moving = store().move(1);
    await settle();
    useRestoreRevisionStore.getState().bump();
    late.give(chartAt(1));
    await moving;
    expect(store().chart).toEqual(chartAt(0));
  });
});

describe('the GM', () => {
  it('moves the session its message belongs to, also when the planner was never opened', async () => {
    api.patch.mockResolvedValueOnce(chartAt(1));
    await store().gmAdvance('a', 's9', 1);
    expect(api.patch).toHaveBeenCalledWith('/api/sessions/s9/beat-chart', { source: 'gm', current_index: 1 });
    expect(store().chart).toEqual(chartAt(0)); // the one on screen is another session's
  });

  it('is refused without a word to the player, and does nothing for a campaign that was left', async () => {
    api.patch.mockRejectedValueOnce(new ApiError(409, BEAT_CHART_ERRORS.GM_STEP));
    await store().gmAdvance('a', 's1', 2);
    expect(store()).toMatchObject({ chart: chartAt(0), error: null });
    await store().gmAdvance('b', 's1', 1);
    expect(api.patch).toHaveBeenCalledTimes(1);
  });

  it('a save waits for the step under way and keeps it', async () => {
    const step = held<BeatChart>();
    api.patch.mockReturnValueOnce(step.promise);
    const moving = store().gmAdvance('a', 's1', 1);
    api.put.mockImplementationOnce(async (_path: string, body: unknown) => body);
    const saving = store().save(setBeat(draftOf(chartAt(0)), 2, { summary: 'new' }));
    await settle();
    expect(api.put).not.toHaveBeenCalled();
    step.give(chartAt(1));
    await Promise.all([moving, saving]);
    expect(api.put.mock.calls[0][1]).toMatchObject({ current_index: 1, beats: [{ completed: true }, {}, { summary: 'new' }] });
  });

  it('a step that failed does not hold up the next change', async () => {
    api.patch.mockRejectedValueOnce(new ApiError(500, 'x')).mockResolvedValueOnce(chartAt(1));
    api.get.mockResolvedValueOnce(chartAt(0));
    await store().gmAdvance('a', 's1', 1);
    expect(await store().move(1)).toBe(true);
  });
});

describe('a chart from the model', () => {
  it('is asked for with the length and the idea, and shown', async () => {
    api.post.mockResolvedValueOnce(chartAt(0, 'made'));
    expect(await store().generate(1.5, '  [EXAMPLE] idea ')).toBe(true);
    expect(api.post).toHaveBeenCalledWith(`${URL}/generate`, { hours: 1.5, idea: '[EXAMPLE] idea' });
    expect(store()).toMatchObject({ chart: chartAt(0, 'made'), error: null });
  });

  it('while it is written nothing moves the old one, and afterwards the GM can go on', async () => {
    const answer = held<BeatChart>();
    api.post.mockReturnValueOnce(answer.promise);
    const making = store().generate(1.5, '');
    await settle();
    expect(store().generating.has('s1')).toBe(true);
    await store().gmAdvance('a', 's1', 1);
    expect(await store().move(1)).toBe(false);
    expect(await store().generate(4, '')).toBe(false);
    expect([api.patch.mock.calls.length, api.post.mock.calls.length]).toEqual([0, 1]);
    answer.give(chartAt(0, 'made'));
    await making;
    api.patch.mockResolvedValueOnce(chartAt(1));
    await store().gmAdvance('a', 's1', 1);
    expect(store().chart?.current_index).toBe(1);
  });

  it('a failure is said, the chart is read again, and the session is free again', async () => {
    api.post.mockRejectedValueOnce(new ApiError(409, BEAT_CHART_ERRORS.CHANGED));
    api.get.mockResolvedValueOnce(chartAt(0, 'other'));
    expect(await store().generate(4, '')).toBe(false);
    expect(store()).toMatchObject({ error: BEAT_CHART_ERRORS.CHANGED, chart: chartAt(0, 'other') });
    expect(store().generating.size).toBe(0);
  });

  it('of a session that was left does not show, and that session is free again', async () => {
    const answer = held<BeatChart>();
    api.post.mockReturnValueOnce(answer.promise);
    const making = store().generate(4, '');
    await settle();
    api.get.mockResolvedValueOnce(null);
    await store().load('s2');
    answer.give(chartAt(0, 'made'));
    await making;
    expect(store()).toMatchObject({ sessionId: 's2', chart: null });
    expect(store().generating.size).toBe(0);
  });

  it('that finishes after a restore is read from the server', async () => {
    const answer = held<BeatChart>();
    api.post.mockReturnValueOnce(answer.promise);
    const making = store().generate(4, '');
    await settle();
    useRestoreRevisionStore.getState().bump();
    api.get.mockResolvedValueOnce(chartAt(1, 'restored'));
    answer.give(chartAt(0, 'made'));
    await making;
    expect(store().chart).toEqual(chartAt(1, 'restored'));
  });
});

describe('a job was taken (#24)', () => {
  const body = { only_if_none: true, mission_id: 'm1' };
  const none = async () => { api.get.mockResolvedValueOnce(null); await store().load('s1'); };

  it('writes the first chart and shows it; the player can save meanwhile, but not ask for another', async () => {
    await none();
    const answer = held<BeatChart>();
    api.post.mockReturnValueOnce(answer.promise);
    const planned = store().planFor('s1', 'm1');
    expect([[...store().planning], await store().generate(4, '')]).toEqual([['s1'], false]);
    expect(api.post.mock.calls).toEqual([[`${URL}/generate`, body]]);
    answer.give(chartAt(0));
    await planned;
    expect([store().chart, store().planning.size]).toEqual([chartAt(0), 0]);
  });

  it('what the player saved meanwhile stays on screen, whatever comes back', async () => {
    for (const late of [chartAt(0, 'late'), new ApiError(409, BEAT_CHART_ERRORS.EXISTS)]) {
      await none();
      const answer = held<BeatChart>();
      api.post.mockReturnValueOnce(answer.promise);
      const planned = store().planFor('s1', 'm1');
      api.put.mockResolvedValueOnce(chartAt(0, 'mine'));
      expect(await store().save(draftOf(chartAt(0, 'mine')))).toBe(true);
      api.get.mockResolvedValueOnce(chartAt(0, 'mine'));
      if (late instanceof Error) answer.fail(late); else answer.give(late);
      await planned;
      expect(store()).toMatchObject({ chart: chartAt(0, 'mine'), error: null });
      api.get.mockReset();
    }
  });

  it('a session that has a chart already is silent; one without says that none could be written', async () => {
    api.post.mockRejectedValueOnce(new ApiError(409, BEAT_CHART_ERRORS.EXISTS));
    await store().planFor('s1', 'm1');
    expect(store()).toMatchObject({ chart: chartAt(0), error: null });
    await none();
    api.post.mockRejectedValueOnce(new ApiError(409, BEAT_CHART_ERRORS.EXISTS));
    api.get.mockResolvedValueOnce(chartAt(1));
    await store().planFor('s1', 'm1');
    expect(store()).toMatchObject({ chart: chartAt(1), error: null });
    await none();
    api.post.mockRejectedValueOnce(new ApiError(503, BEAT_CHART_ERRORS.GENERATE));
    api.get.mockResolvedValueOnce(null);
    await store().planFor('s1', 'm1');
    expect(store()).toMatchObject({ chart: null, error: BEAT_CHART_ERRORS.GENERATE });
  });

  it('after a restored snapshot the stored chart counts, and a campaign switch leaves nothing behind', async () => {
    await none();
    api.post.mockImplementationOnce(async () => { useRestoreRevisionStore.getState().bump(); return chartAt(0, 'late'); });
    api.get.mockResolvedValueOnce(chartAt(1));
    await store().planFor('s1', 'm1');
    expect([store().chart, store().planning.size]).toEqual([chartAt(1), 0]);
    api.post.mockImplementationOnce(async () => { useCampaignStore.setState({ activeCampaign: { id: 'b' } as Campaign }); return chartAt(0, 'late'); });
    await store().planFor('s1', 'm1');
    expect(store()).toMatchObject({ sessionId: null, chart: null });
    expect(store().planning.size).toBe(0);
  });

  it('another session\'s chart is not touched', async () => {
    api.post.mockResolvedValueOnce(chartAt(0, 'other'));
    await store().planFor('s2', 'm1');
    expect(store()).toMatchObject({ sessionId: 's1', chart: chartAt(0) });
  });
});
