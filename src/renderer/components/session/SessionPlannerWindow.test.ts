// @vitest-environment jsdom
// #632: the Session Planner window. Invented [EXAMPLE] data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useBeatChartStore } from '@/state/beatChartStore';
import { useSessionStore } from '@/state/sessionStore';
import { BEAT_CHART_ERRORS, validateBeatChart } from '@shared/rules/beatChart';
import type { Campaign } from '@shared/types/campaign';
import type { BeatChart, Session } from '@shared/types/session';
import { pickOption } from '@/pages/__fixtures__/pickOption';
import { SessionPlannerWindow } from './SessionPlannerWindow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'get' | 'post' | 'patch' | 'put', ReturnType<typeof vi.fn>>;
const chartAt = (current_index: number): BeatChart => ({
  beats: [
    { type: 'hook', subtype: '[EXAMPLE] start', summary: '[EXAMPLE] <b>one</b>', completed: current_index > 0 },
    { type: 'development', subtype: '[EXAMPLE] clue', summary: '[EXAMPLE] two', completed: false },
    { type: 'climax', kind: 'Final Act', subtype: '[EXAMPLE] end', summary: '[EXAMPLE] three', completed: false },
    { type: 'resolution', kind: 'Happy Ending', subtype: '[EXAMPLE] after', summary: '[EXAMPLE] four', completed: false },
  ],
  current_index,
  session_start_iso: '2026-12-30T00:00:00.000Z',
});

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  useCampaignStore.setState({ activeCampaign: { id: 'a' } as Campaign });
  useSessionStore.setState({ currentSession: { id: 's1', campaign_id: 'a' } as Session, error: null });
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const show = async (answer: unknown) => {
  if (answer instanceof Error) api.get.mockRejectedValueOnce(answer); else api.get.mockResolvedValueOnce(answer);
  await act(async () => { root.render(createElement(SessionPlannerWindow)); });
};
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent === name);
const click = (name: string) => act(async () => { button(name)!.click(); });
const rows = () => [...host.querySelectorAll('li')];
const alert = () => host.querySelector('[role="alert"]')?.textContent;
const type = (id: string, text: string) => act(async () => {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!;
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('the chart', () => {
  it('is not shown for a session of another campaign', async () => {
    useSessionStore.setState({ currentSession: { id: 's1', campaign_id: 'b' } as Session, error: null });
    await act(async () => { root.render(createElement(SessionPlannerWindow)); });
    expect(host.textContent).toContain('No session is running.');
    expect(api.get).not.toHaveBeenCalled();
  });

  it('shows every beat with its type, kind and summary, the current one and the ones that are done', async () => {
    await show(chartAt(1));
    expect(rows()).toHaveLength(4);
    expect(rows()[0].textContent).toContain('Hook');
    expect(rows()[0].textContent).toContain('[EXAMPLE] <b>one</b>'); // text, never markup
    expect(rows()[2].textContent).toContain('Climax: Final Act');
    expect(rows().map((r) => [r.textContent!.includes('Done'), r.getAttribute('aria-current')])).toEqual([[true, null], [false, 'step'], [false, null], [false, null]]);
    expect(host.textContent).toContain('Beat 2 of 4');
  });

  it('moves on and back, and closes the last beat', async () => {
    await show(chartAt(0));
    expect(button('Step back')!.disabled).toBe(true);
    api.patch.mockResolvedValueOnce(chartAt(1));
    await click('Next beat');
    expect(rows()[1].getAttribute('aria-current')).toBe('step');
    api.patch.mockResolvedValueOnce(chartAt(3));
    await click('Step back');
    expect(button('Next beat')).toBeUndefined();
    const done = chartAt(3);
    done.beats[3].completed = true;
    api.patch.mockResolvedValueOnce(done);
    await click('Mark as done');
    expect(host.textContent).toContain('All beats played');
    expect(button('Open again')).toBeDefined();
  });

  it('keeps what was typed when the server refuses it, and says why', async () => {
    await show(chartAt(0));
    await click('Edit');
    await type('beat-1-summary', '[EXAMPLE] changed');
    await click('Add a beat');
    api.put.mockRejectedValueOnce(new ApiError(400, BEAT_CHART_ERRORS.SUBTYPE));
    await click('Save');
    expect(alert()).toBe(BEAT_CHART_ERRORS.SUBTYPE);
    expect(host.querySelector<HTMLTextAreaElement>('#beat-1-summary')!.value).toBe('[EXAMPLE] changed');
    await click('Remove beat 3');
    api.put.mockImplementationOnce(async (_path: string, body: unknown) => body);
    await click('Save');
    expect(api.put.mock.calls[1][1].beats[1]).toEqual({ type: 'development', subtype: '[EXAMPLE] clue', summary: '[EXAMPLE] changed', completed: false });
    expect(host.textContent).toContain('[EXAMPLE] changed');
    expect(alert()).toBeUndefined();
  });

  it('a Hook from before its kinds (#633) opens, and is asked for one when it is saved', async () => {
    await show(chartAt(1));
    expect(rows()[0].textContent).toContain('Hook');
    await click('Edit');
    // As the server: the one check of every chart
    api.put.mockImplementation(async (_path: string, body: BeatChart) => {
      const checked = validateBeatChart(body.beats);
      if ('error' in checked) throw new ApiError(400, checked.error);
      return { ...body, beats: checked.beats };
    });
    await click('Save');
    expect(alert()).toBe(BEAT_CHART_ERRORS.HOOK_KIND);
    await pickOption(host, 'Kind of Hook', 'Looming Threat');
    await click('Save');
    expect(alert()).toBeUndefined();
    expect(rows()[0].textContent).toContain('Hook: Looming Threat');
    expect(api.put.mock.calls[1][1]).toMatchObject({ current_index: 1, beats: [{ kind: 'Looming Threat', completed: true }, {}, {}, {}] });
  });

  it('a draft does not move to another session', async () => {
    await show(chartAt(0));
    await click('Edit');
    api.get.mockResolvedValueOnce(null);
    await act(async () => { useSessionStore.setState({ currentSession: { id: 's2', campaign_id: 'a' } as Session }); });
    expect(api.get).toHaveBeenLastCalledWith('/api/sessions/s2/beat-chart');
    expect(button('Save')).toBeUndefined();
    expect(button('Generate')).toBeDefined();
  });

  it('is replaced only from the form that says so', async () => {
    await show(chartAt(0));
    await click('Generate a new chart');
    expect(host.textContent).toContain('The new chart takes the place of the one you have.');
    expect(api.post).not.toHaveBeenCalled();
    api.post.mockResolvedValueOnce(chartAt(0));
    await click('Replace the chart');
    expect(api.post).toHaveBeenCalledWith('/api/sessions/s1/beat-chart/generate', { hours: 4 });
    expect(rows()).toHaveLength(4);
  });
});

describe('a chart that could not be read', () => {
  it('is not taken for none: it can only be read again', async () => {
    await show(new ApiError(500, 'x'));
    expect(alert()).toBe('The Beat Chart could not be read');
    expect([button('Generate'), button('Write it yourself')]).toEqual([undefined, undefined]);
    api.get.mockResolvedValueOnce(chartAt(1));
    await click('Try again');
    expect(rows()).toHaveLength(4);
  });
});

describe('no chart yet', () => {
  it('asks for the length and the idea', async () => {
    await show(null);
    await pickOption(host, 'planner-hours', '2.5 hours (5 beats)');
    await type('planner-idea', '[EXAMPLE] a heist');
    api.post.mockResolvedValueOnce(chartAt(0));
    await click('Generate');
    expect(api.post).toHaveBeenCalledWith('/api/sessions/s1/beat-chart/generate', { hours: 2.5, idea: '[EXAMPLE] a heist' });
    expect(rows()).toHaveLength(4);
  });

  it('a failure keeps the idea', async () => {
    await show(null);
    await type('planner-idea', '[EXAMPLE] a heist');
    api.post.mockRejectedValueOnce(new ApiError(503, BEAT_CHART_ERRORS.GENERATE));
    api.get.mockResolvedValueOnce(null);
    await click('Generate');
    expect(alert()).toBe(BEAT_CHART_ERRORS.GENERATE);
    expect(host.querySelector<HTMLTextAreaElement>('#planner-idea')!.value).toBe('[EXAMPLE] a heist');
  });

  it('a stored one that breaks the rules can be replaced by hand too', async () => {
    await show(new ApiError(400, BEAT_CHART_ERRORS.STORED));
    expect(alert()).toBe(BEAT_CHART_ERRORS.STORED);
    await click('Write it yourself');
    expect(rows()).toHaveLength(3);
    expect(rows()[1].textContent).toContain('Choose a kind');
  });
});

describe('no session', () => {
  it('begins one, and says when that fails', async () => {
    useSessionStore.setState({ currentSession: null, error: '[EXAMPLE] old' });
    await act(async () => { root.render(createElement(SessionPlannerWindow)); });
    expect(alert()).toBeUndefined();
    api.get.mockRejectedValueOnce(new ApiError(500, 'x'));
    await click('Begin a session');
    expect(alert()).toBe('The session could not be started.');
    api.get.mockResolvedValueOnce({ id: 's5', campaign_id: 'a', started_at: '2026-12-30T00:00:00.000Z' }).mockResolvedValueOnce(null);
    await click('Begin a session');
    expect(api.get).toHaveBeenLastCalledWith('/api/sessions/s5/beat-chart');
  });
});

describe('a job was taken meanwhile (#24)', () => {
  it.each<[string, unknown]>([['a chart for it', chartAt(0)], ['none, since there is one', new ApiError(409, BEAT_CHART_ERRORS.EXISTS)]])('typed text in the open editor stays when the answer is %s, and Save works all along', async (_name, answer) => {
    await show(null);
    await click('Write it yourself');
    const field = () => host.querySelector<HTMLInputElement>('input[id$="-label"]')!;
    await type(field().id, '[EXAMPLE] my own');
    let end!: () => void;
    api.post.mockImplementationOnce(() => new Promise((give, fail) => { end = () => (answer instanceof Error ? fail(answer) : give(answer)); }));
    let planned!: Promise<void>;
    await act(async () => { planned = useBeatChartStore.getState().planFor('s1', 'm1'); });
    expect([field().value, button('Save')!.disabled]).toEqual(['[EXAMPLE] my own', false]);
    api.get.mockResolvedValue(answer instanceof Error ? chartAt(0) : answer);
    await act(async () => { end(); await planned; });
    expect([field().value, button('Save')!.disabled]).toEqual(['[EXAMPLE] my own', false]);
  });

  it('only the Generate button waits', async () => {
    await show(null);
    api.post.mockImplementationOnce(() => new Promise(() => undefined));
    await act(async () => { void useBeatChartStore.getState().planFor('s1', 'm1'); });
    expect(button('Writing the chart...')!.disabled).toBe(true);
    expect(button('Write it yourself')!.disabled).toBe(false);
    useBeatChartStore.setState({ planning: new Set() });
  });
});
