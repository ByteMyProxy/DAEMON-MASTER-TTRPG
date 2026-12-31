// #632: the Beat Chart while the player edits it. Invented [EXAMPLE] data only.
import { describe, expect, it } from 'vitest';
import { validateBeatChart } from '@shared/rules/beatChart';
import type { BeatChart, BeatEntry, BeatType } from '@shared/types/session';
import { addBeat, canMove, draftOf, moveBeat, removeBeat, setBeat, toSave } from './beatDraft';

const beat = (type: BeatType, summary: string, extra: Partial<BeatEntry> = {}): BeatEntry => ({ type, subtype: '[EXAMPLE]', summary, completed: false, ...extra });
const chart: BeatChart = {
  beats: [
    beat('hook', 'h', { completed: true }), beat('development', 'd', { completed: true }), beat('cliffhanger', 'c'),
    beat('climax', 'x', { kind: 'Final Act' }), beat('resolution', 'r', { kind: 'Happy Ending' }),
  ],
  current_index: 2,
  session_start_iso: '2026-12-30T00:00:00.000Z',
};
const types = (draft: { type: BeatType }[]) => draft.map((b) => b.type[0] + b.type[1]).join(' ');

describe('the draft', () => {
  it('saved as it is, it is the chart', () => expect(toSave(draftOf(chart), chart)).toEqual(chart));

  it('without a chart it is the three beats every chart has, and becomes one once they are filled in', () => {
    let draft = draftOf(null);
    expect(types(draft)).toBe('ho cl re');
    for (const { key } of draft) draft = setBeat(draft, key, { subtype: '[EXAMPLE]', summary: '[EXAMPLE]' });
    draft = [[0, 'Crisis'], [1, 'Final Battle'], [2, 'Happy Ending']].reduce((d, [key, kind]) => setBeat(d, key as number, { kind: kind as string }), draft);
    const saved = toSave(draft, null);
    expect(validateBeatChart(saved.beats)).toEqual({ beats: saved.beats });
    expect([saved.current_index, Number.isNaN(Date.parse(saved.session_start_iso))]).toEqual([0, false]);
  });

  it('new beats take turns ahead of the Climax, up to 24', () => {
    let draft = draftOf(null);
    draft = addBeat(addBeat(addBeat(draft)));
    expect(draft.map((b) => b.type)).toEqual(['hook', 'development', 'cliffhanger', 'development', 'climax', 'resolution']);
    expect(new Set(draft.map((b) => b.key)).size).toBe(6);
    for (let i = 0; i < 30; i++) draft = addBeat(draft);
    expect(draft).toHaveLength(24);
  });

  it('the Hook, the Climax and the Resolution keep their place', () => {
    const draft = draftOf(chart);
    for (const key of [0, 3, 4]) {
      expect(removeBeat(draft, key)).toEqual(draft);
      expect([canMove(draft, key, 1), canMove(draft, key, -1)]).toEqual([false, false]);
      expect(moveBeat(draft, key, 1)).toEqual(draft);
    }
    expect([canMove(draft, 1, -1), canMove(draft, 1, 1), canMove(draft, 2, 1)]).toEqual([false, true, false]);
    expect(moveBeat(draft, 1, 1).map((b) => b.summary).join('')).toBe('hcdxr');
  });
});

describe('what is saved', () => {
  it('keeps the beat the GM moved to while the player was typing', () => {
    const draft = setBeat(draftOf(chart), 4, { summary: 'new' });
    const moved = { ...chart, current_index: 3, beats: chart.beats.map((b, i) => (i === 2 ? { ...b, completed: true } : b)) };
    const saved = toSave(draft, moved);
    expect([saved.current_index, saved.beats[2].completed, saved.beats[4].summary]).toEqual([3, true, 'new']);
  });
  it('the current beat stays the current one when beats before it come or go', () => {
    expect(toSave(removeBeat(draftOf(chart), 1), chart)).toMatchObject({ current_index: 1, beats: [{ summary: 'h' }, { summary: 'c' }, {}, {}] });
  });
  it('a removed current beat passes to the next one that is left', () => {
    const saved = toSave(removeBeat(draftOf(chart), 2), chart);
    expect(saved.beats[saved.current_index].type).toBe('climax');
  });
  it('a new beat is not done, and a kind that was not chosen is left out', () => {
    const saved = toSave(setBeat(addBeat(draftOf(chart)), 3, { kind: '' }), chart);
    expect(saved.beats[3]).toEqual({ type: 'development', subtype: '', summary: '', completed: false });
    expect('kind' in saved.beats[4]).toBe(false);
  });
});
