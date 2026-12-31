// #631: the Beat Chart the model writes. Invented [EXAMPLE] data only.
import crypto from 'crypto';
import { describe, it, expect, vi } from 'vitest';
import { campaignManager, db, llmClient } from '../../server.js';
import { BEAT_CHART_ERRORS, HOOK_KINDS } from '../../../shared/rules/beatChart.js';
import { generateSessionChart, sessionStory, type BeatChartDeps } from './beatChartGenerator.js';

const STORY = '[EXAMPLE] The "Quiet" Job';
const complete = vi.fn();
const deps = (): BeatChartDeps => ({ db, llm: { complete, parseJSON: (text) => llmClient.parseJSON(text) }, rag: { getGMContext: async () => '' } });

describe('generateSessionChart', () => {
  type Beat = Record<string, unknown> & { type: string };
  const makeBeats = (count: number): Beat[] => [
    { type: 'hook', kind: 'Murder', subtype: 'Opening', summary: 'Ambush at the meet', completed: false },
    ...Array.from({ length: count - 3 }, (_, i) => ({ type: i % 2 === 0 ? 'development' : 'cliffhanger', subtype: 'Mid', summary: 'Things happen', completed: false })),
    { type: 'climax', kind: 'Final Battle', subtype: 'Showdown', summary: 'Final confrontation', completed: false },
    { type: 'resolution', kind: 'Pyrrhic Victory', subtype: 'Aftermath', summary: 'Consequences play out', completed: false },
  ];

  /** These answers; a function runs while the model writes. */
  const answers = (...charts: Array<unknown[] | string | (() => unknown[])>) => {
    complete.mockReset();
    for (const chart of charts) {
      complete.mockImplementationOnce(async () => {
        const beats = typeof chart === 'function' ? chart() : chart;
        return { text: typeof beats === 'string' ? beats : JSON.stringify(beats) };
      });
    }
  };
  /** The questions about the chart: [system part, user part]. */
  const asked = () => complete.mock.calls as Array<[string, string]>;

  async function withSession(): Promise<{ campaignId: string; sessionId: string }> {
    const campaign = await campaignManager.create({ name: '[EXAMPLE] Charts', tone: 'gritty' });
    const sessionId = crypto.randomUUID();
    db.getDatabase().prepare(
      'INSERT INTO sessions (id, campaign_id, started_at, name, name_locked) VALUES (?, ?, ?, ?, ?)'
    ).run(sessionId, campaign.id, new Date().toISOString(), 'Test Session', 0);
    return { campaignId: campaign.id, sessionId };
  }
  const chartOf = (sessionId: string) => {
    const { beat_chart } = db.getDatabase().prepare('SELECT beat_chart FROM sessions WHERE id = ?').get(sessionId) as { beat_chart: string | null };
    return beat_chart === null ? null : JSON.parse(beat_chart) as { beats: Beat[]; current_index: number };
  };
  const generate = (ids: { campaignId: string; sessionId: string }, hours = 2, onlyIfNone?: boolean) => generateSessionChart(deps(), { ...ids, hours, story: STORY, onlyIfNone });

  // Core PDF p.396: a beat is half an hour, six hours are twelve beats
  it.each([[1.5, 3], [4, 8], [6, 12], [12, 24]])('%s hours: asks for %s beats and stores them', async (hours, count) => {
    const ids = await withSession();
    answers(makeBeats(count));
    expect(await generate(ids, hours)).not.toBeNull();
    expect(asked()).toHaveLength(1);
    expect(asked()[0][0]).toContain(`Exactly ${count} beats`);
    const chart = chartOf(ids.sessionId)!;
    expect(chart.beats).toHaveLength(count);
    expect(chart.beats[0]).toMatchObject({ type: 'hook', kind: 'Murder' });
    for (const kind of HOOK_KINDS) expect(asked()[0][0]).toContain(kind);
    expect(chart.beats.at(-2)!.kind).toBe('Final Battle');
    expect(chart.current_index).toBe(0);
  });

  it('a call that fails is not repeated', async () => {
    const ids = await withSession();
    answers();
    complete.mockRejectedValueOnce(new Error('LLM timeout'));
    await expect(generate(ids)).rejects.toThrow('LLM timeout');
    expect(asked()).toHaveLength(1);
    expect(chartOf(ids.sessionId)).toBeNull();
  });

  it('a wrong number of beats is asked for again once, with the reason', async () => {
    const ids = await withSession();
    answers(makeBeats(5), makeBeats(4));
    expect(await generate(ids)).not.toBeNull();
    expect(asked()).toHaveLength(2);
    expect(asked()[0][1]).not.toContain('refused');
    expect(asked()[1][1]).toContain('The Beat Chart must have exactly 4 beats');
    expect(chartOf(ids.sessionId)!.beats).toHaveLength(4);
  });

  const changed = (index: number, change: Record<string, unknown>) => makeBeats(4).map((beat, i) => (i === index ? { ...beat, ...change } : beat));
  it.each<[string, unknown[] | string, string]>([
    ['no JSON', 'Here is your chart!', BEAT_CHART_ERRORS.UNREADABLE],
    ['no list', '{"beats":[]}', BEAT_CHART_ERRORS.COUNT],
    ['no leading Hook', changed(0, { type: 'cliffhanger' }), BEAT_CHART_ERRORS.HOOK_FIRST],
    ['a second Hook', changed(1, { type: 'hook' }), BEAT_CHART_ERRORS.ONE_HOOK],
    ['a Hook of its own invention', changed(0, { kind: 'Big party' }), BEAT_CHART_ERRORS.HOOK_KIND],
    ['no Climax', changed(2, { type: 'cliffhanger' }), BEAT_CHART_ERRORS.ONE_CLIMAX],
    ['a Climax of its own invention', changed(2, { kind: 'Boss fight' }), BEAT_CHART_ERRORS.CLIMAX_KIND],
    ['no kind of Resolution', changed(3, { kind: undefined }), BEAT_CHART_ERRORS.RESOLUTION_KIND],
    ['a summary of invisible characters', changed(1, { summary: '\u200b\u202e' }), BEAT_CHART_ERRORS.SUMMARY],
  ])('%s twice: no chart', async (_name, wrong, reason) => {
    const ids = await withSession();
    answers(wrong as string, wrong as string);
    await expect(generate(ids)).rejects.toThrow(BEAT_CHART_ERRORS.GENERATE);
    expect(asked()).toHaveLength(2);
    expect(asked()[1][1]).toContain(reason);
    expect(chartOf(ids.sessionId)).toBeNull();
  });

  const [HOOK, DEVELOPMENT, CLIFFHANGER, CLIMAX, RESOLUTION] = makeBeats(5);
  it.each([
    ['two Developments in a row', [HOOK, DEVELOPMENT, DEVELOPMENT, CLIMAX, RESOLUTION], BEAT_CHART_ERRORS.ALTERNATE],
    ['two Cliffhangers in a row', [HOOK, CLIFFHANGER, CLIFFHANGER, CLIMAX, RESOLUTION], BEAT_CHART_ERRORS.ALTERNATE],
    ['a beat between Climax and Resolution', [HOOK, DEVELOPMENT, CLIMAX, CLIFFHANGER, RESOLUTION], BEAT_CHART_ERRORS.ENDING],
    ['a beat after the Resolution', [HOOK, DEVELOPMENT, CLIMAX, RESOLUTION, CLIFFHANGER], BEAT_CHART_ERRORS.ENDING],
  ])('%s are refused', async (_name, wrong, reason) => {
    const ids = await withSession();
    answers(wrong, wrong);
    await expect(generate(ids, 2.5)).rejects.toThrow(BEAT_CHART_ERRORS.GENERATE);
    expect(asked()[1][1]).toContain(reason);
    expect(chartOf(ids.sessionId)).toBeNull();
  });

  it('far too few beats are told the number too', async () => {
    const ids = await withSession();
    answers([HOOK, RESOLUTION], makeBeats(4));
    await generate(ids);
    expect(asked()[1][1]).toContain('The Beat Chart must have exactly 4 beats');
  });

  it('stores the texts plain, on one line, within the length asked for, and nothing completed', async () => {
    const ids = await withSession();
    answers(changed(1, { subtype: 'x'.repeat(150), summary: ' "Quoted"\n<b>&\u202e text ', completed: true, note: 'x' }));
    await generate(ids);
    expect(chartOf(ids.sessionId)!.beats[1]).toEqual({ type: 'development', subtype: 'x'.repeat(100), summary: '"Quoted" <b>& text', completed: false });
  });

  it('the story reaches the model in the user part only', async () => {
    const ids = await withSession();
    answers(makeBeats(4));
    await generate(ids);
    expect(asked()[0][1]).toContain(STORY);
    expect(asked()[0][0]).not.toContain('Quiet');
  });

  it('a veil added while the model writes counts for the second question', async () => {
    const ids = await withSession();
    answers(() => {
      db.getDatabase().prepare('UPDATE campaigns SET veils = ? WHERE id = ?').run('["[EXAMPLE] surgery"]', ids.campaignId);
      return makeBeats(9);
    }, makeBeats(4));
    await generate(ids);
    expect(asked()[0][0]).not.toContain('[EXAMPLE] surgery');
    expect(asked()[1][0]).toContain('[EXAMPLE] surgery');
  });

  it('a chart the player wrote meanwhile stays', async () => {
    const ids = await withSession();
    answers(() => {
      db.getDatabase().prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run('{"mine":true}', ids.sessionId);
      return makeBeats(4);
    });
    expect(await generate(ids)).toBeNull();
    expect(chartOf(ids.sessionId)).toEqual({ mine: true });
  });

  it('a new chart replaces the one before, unless it is only asked for where there is none', async () => {
    const ids = await withSession();
    db.getDatabase().prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run('{"old":true}', ids.sessionId);
    answers(makeBeats(4));
    expect(await generate(ids)).not.toBeNull();
    expect(chartOf(ids.sessionId)!.beats).toHaveLength(4);
    db.getDatabase().prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run('{"mine":true}', ids.sessionId);
    answers(makeBeats(4));
    expect(await generate(ids, 2, true)).toBeNull();
    expect(chartOf(ids.sessionId)).toEqual({ mine: true });
  });

  it('a session that ended meanwhile gets none', async () => {
    const ids = await withSession();
    answers(() => {
      db.getDatabase().prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(new Date().toISOString(), ids.sessionId);
      return makeBeats(4);
    });
    expect(await generate(ids)).toBeNull();
    expect(chartOf(ids.sessionId)).toBeNull();
  });
});

describe('sessionStory', () => {
  const job = (name: string, revealed: boolean[] = [false]) => ({ id: name, name, type: 'datasteal' as const, objectives: revealed.map((r, i) => ({ id: `${i}`, description: `${name}${i}`, status: 'pending' as const, revealed: r })) });
  const told = (missions: ReturnType<typeof job>[], first?: string) => [...sessionStory({ idea: '', missions, character: null, first }).matchAll(/Mission under way: (\S+)/g)].map((m) => m[1]);

  it('tells the newest three missions, the one just taken before them', () => {
    const all = ['a', 'b', 'c', 'd'].map((n) => job(n));
    expect(told(all)).toEqual(['d', 'c', 'b']);
    expect(told(all, 'a')).toEqual(['a', 'd', 'c']);
    expect(told(all, 'unknown')).toEqual(['d', 'c', 'b']);
  });

  it('knows the first objective, and no other one that is not known yet', () => {
    const story = sessionStory({ idea: '', missions: [job('a', [false, false, true])], character: null });
    expect(story).toContain('Objectives: a0; a2');
    expect(story).not.toContain('a1');
  });
});
