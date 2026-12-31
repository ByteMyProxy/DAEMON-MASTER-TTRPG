// #24: the MISSION fence of the GM.
import { describe, expect, it } from 'vitest';
import { parseMissionFences, stripMissionFences } from './mechanicsDispatcher';

const job = '0b2f7a52-7f6e-4d8a-9c57-3d1f6f1f0a01';
const fence = (json: string) => `<!--MISSION\n${json}\nMISSION-->`;
const step = { known: [], done: [], failed: [], told: [], happened: [] };

describe('MISSION', () => {
  it('names the job and the numbers, two jobs at most, and is not shown', () => {
    const text = `[EXAMPLE] Bo talks.\n${fence(`{"job":"${job}","told":[2],"known":[1,1]}`)}${fence(`{"job":"${job}","done":[1]}`)}${fence(`{"job":"${job}","done":[2]}`)}`;
    expect(parseMissionFences(text)).toEqual([{ job, step: { ...step, told: [2], known: [1] } }, { job, step: { ...step, done: [1] } }]);
    expect(stripMissionFences(text)).toBe('[EXAMPLE] Bo talks.');
  });
  it.each(['{"job":"x","done":[1]}', `{"job":"${job}"}`, `{"job":"${job}","done":[0]}`, `{"job":"${job}","done":[1],"pay":5}`, '[1]', 'null', '"job"', '{"job":'])('%s is none, and still not shown', (json) => {
    expect(parseMissionFences(fence(json))).toEqual([]);
    expect(stripMissionFences(fence(json))).toBe('');
  });
});
