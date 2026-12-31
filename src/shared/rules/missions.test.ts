// #24: what a mission may hold, what the player sees and what the story does to it. Invented [EXAMPLE] data only.
import { describe, expect, it } from 'vitest';
import type { Mission, MissionState } from '../types/mission.js';
import { MISSION_ERRORS, MISSION_LIMITS, applyMissionStep, isKnown, jobsForGM, missionBoard, missionView, readMissionAnswer, readingForGM, readMissionStep, type MissionStep } from './missions.js';

let next = 0;
const newId = () => `id-${++next}`;
const answer = (patch: object = {}) => ({
  name: '[EXAMPLE] Night Run', fixer: '[EXAMPLE] Tam',
  objectives: [{ description: 'Get in', revealed: false }, { description: 'Get the chip', revealed: true }, { description: 'Get out', revealed: false }],
  npcs: [{ name: 'Ada', role: 'Guard', known_info: ['Works nights'], hidden_info: ['Owes money', 'Has a key'] }, { name: 'Bo', role: 'Driver', known_info: [], hidden_info: ['Is a cop'] }],
  complications: [{ description: 'The alarm', probability: 0.4, triggered: true }],
  rewards: [{ type: 'item', amount: 2, description: 'A key card' }, { type: 'eurobucks', amount: 5000, description: 'Money' }],
  ...patch,
});
const mission = (patch: Partial<Mission> = {}): Mission => ({
  ...readMissionAnswer(answer(), newId)!, id: crypto.randomUUID(), type: 'datasteal', status: 'active', created_at: '2045-01-01T00:00:00.000Z', danger: 'typical', pay: 620, ...patch,
});
const step = (patch: Partial<MissionStep>): MissionStep => ({ known: [], done: [], failed: [], told: [], happened: [], ...patch });

describe('readMissionAnswer', () => {
  it('keeps what a mission may hold; ids, booleans and money are not the model\'s', () => {
    const read = readMissionAnswer(answer({ id: 'obj-1', pay: 9, paid: 9, status: 'completed', revealed_info: ['x'], extra: 1 }), newId)!;
    expect(Object.keys(read).sort()).toEqual(['complications', 'fixer', 'name', 'npcs', 'objectives', 'revealed_info', 'rewards']);
    expect(read.objectives.map((o) => [o.description, o.status, o.revealed])).toEqual([['Get in', 'pending', true], ['Get the chip', 'pending', true], ['Get out', 'pending', false]]);
    expect(new Set(read.objectives.map((o) => o.id)).size).toBe(3);
    expect([read.complications, read.rewards, read.revealed_info]).toEqual([[{ description: 'The alarm', probability: 0.4, triggered: false }], [{ type: 'item', amount: 2, description: 'A key card' }], []]);
  });

  it('cuts lists and texts to their limits, on one line, without invisible characters', () => {
    const long = 'x'.repeat(5000);
    const person = { name: long, role: long, known_info: Array(9).fill(0).map((_, i) => `k${i}`), hidden_info: Array(9).fill(0).map((_, i) => `h${i}`) };
    const read = readMissionAnswer(answer({
      name: ` a\nb\u202e${long}`, fixer: 7, objectives: Array(40).fill(0).map((_, i) => ({ id: 'obj-1', description: i === 0 ? long : `Step ${i}` })),
      npcs: Array(9).fill(person), complications: Array(9).fill({ description: 'c', probability: 7 }), rewards: Array(9).fill({ type: 'item', amount: 500, description: 'r' }),
    }), newId)!;
    expect(read.name).toBe(`a b${'x'.repeat(MISSION_LIMITS.name - 3)}`);
    expect(read.fixer).toBe('Unknown Fixer');
    expect([read.objectives.length, read.npcs.length, read.complications.length, read.rewards.length]).toEqual([6, 5, 4, 4]);
    expect([read.objectives[0].description.length, read.npcs[0].role.length, read.npcs[0].known_info.length, read.npcs[0].hidden_info.length]).toEqual([300, 120, 3, 3]);
    expect([read.complications[0].probability, read.rewards[0].amount]).toEqual([0.3, 10]);
  });

  it('a secret stands once in the mission, and never next to the same known fact', () => {
    const npcs = [{ name: 'Ada', role: 'r', known_info: ['same'], hidden_info: ['same', 'one', 'one'] }, { name: 'Bo', role: 'r', hidden_info: ['one', 'two'] }];
    expect(readMissionAnswer(answer({ npcs }), newId)!.npcs.map((n) => n.hidden_info)).toEqual([['one'], ['two']]);
  });

  it('reads own keys only', () => {
    const read = readMissionAnswer(JSON.parse('{"__proto__":{"fixer":"evil"},"name":"n","objectives":[{"description":"o"},{"__proto__":{"description":"evil"}}]}'), newId)!;
    expect([read.fixer, read.objectives.length, read.npcs]).toEqual(['Unknown Fixer', 1, []]);
  });

  it.each([
    ['nothing', null], ['a list', []], ['a text', JSON.stringify({ name: 'n', objectives: [{ description: 'o' }] })], ['no name', answer({ name: ' \u200b' })], ['no objectives', answer({ objectives: [] })],
    ['objectives of the wrong shape', answer({ objectives: 'do it' })], ['only empty objectives', answer({ objectives: [{ description: '' }, 'x', null] })],
  ])('%s is no mission', (_name, raw) => { expect(readMissionAnswer(raw, newId)).toBeNull(); });
});

describe('missionView', () => {
  it('names what the player knows and only counts the rest', () => {
    const view = missionView(mission());
    expect(view.objectives).toEqual([{ n: 1, text: 'Get in', status: 'pending' }, { n: 2, text: 'Get the chip', status: 'pending' }]);
    expect(view.objectives_unknown).toBe(1);
    expect(view.people).toEqual([{ name: 'Ada', role: 'Guard', known: ['Works nights'], unknown: 2 }, { name: 'Bo', role: 'Driver', known: [], unknown: 1 }]);
    expect([view.complications, view.rewards]).toEqual([[], ['2 x A key card']]);
    expect(JSON.stringify(view)).not.toMatch(/Get out|Owes money|Has a key|Is a cop|alarm/);
  });

  it('an open gig has no people yet, and an older mission is decoded and its first objective known', () => {
    expect(missionView(mission({ status: 'available' })).people).toEqual([]);
    const old = mission({ name: 'Chip &amp; Run', objectives: [{ id: 'o', description: '&lt;b&gt;', status: 'pending', revealed: false }] });
    expect([missionView(old).name, missionView(old).objectives[0].text, isKnown(old, 0)]).toEqual(['Chip & Run', '<b>', true]);
  });

  it('money a mission from before the fixed pay holds is no item', () => {
    const old = mission({ rewards: [{ type: 'eurodollars', amount: 1000, description: 'Payment' }, { type: 'item', amount: 1, description: 'A key' }] });
    expect([missionView(old).rewards, jobsForGM({ active_missions: [old], available_gigs: [], completed: [] }).jobs[0].rewards]).toEqual([['A key'], ['A key']]);
  });

  it('the board has the newest first; finished ones are the newest 50, without people and complications', () => {
    const named = (name: string, status: Mission['status']) => mission({ name, status, complications: [{ description: 'c', probability: 1, triggered: true }] });
    const state: MissionState = { available_gigs: [named('a', 'available'), named('b', 'available')], active_missions: [named('c', 'active'), named('d', 'active')], completed: Array.from({ length: 60 }, (_, i) => named(`e${i}`, 'completed')) };
    const board = missionBoard(state);
    expect([board.open.map((m) => m.name), board.under_way.map((m) => m.name), board.ended.length, board.ended[0].name]).toEqual([['b', 'a'], ['d', 'c'], 50, 'e59']);
    expect([board.ended[0].people, board.ended[0].complications, board.under_way[0].complications]).toEqual([[], [], ['c']]);
  });
});

describe('readMissionStep', () => {
  const job = crypto.randomUUID();
  it('reads lists of numbers, each once', () => {
    expect(readMissionStep({ job, known: [2, 2, 1], done: [1] })).toEqual({ job, step: step({ known: [2, 1], done: [1] }) });
  });
  it.each([
    ['no job', { known: [1] }], ['a job that is no id', { job: 'x', known: [1] }], ['an unknown key', { job, known: [1], pay: 5 }], ['no number at all', { job, known: [] }],
    ['a number below 1', { job, known: [0] }], ['a fraction', { job, done: [1.5] }], ['a text', { job, told: ['1'] }], ['no list', { job, told: 1 }], ['too many', { job, told: Array(21).fill(1) }],
    ['inherited keys', Object.create({ job, known: [1] }) as object],
  ])('%s: null', (_name, raw) => { expect(readMissionStep(raw)).toBeNull(); });
});

describe('applyMissionStep', () => {
  it.each<[string, Partial<MissionStep>, unknown]>([
    ['makes an objective known', { known: [3] }, { changed: true }],
    ['knows one already', { known: [1, 2] }, { changed: false }],
    ['done and known together', { known: [3], done: [3] }, { changed: true }],
    ['no such objective', { known: [3, 9] }, { error: MISSION_ERRORS.STEP }],
    ['the same one done and failed', { done: [1], failed: [1] }, { error: MISSION_ERRORS.STEP }],
    ['no such secret', { told: [4] }, { error: MISSION_ERRORS.STEP }],
    ['no such complication', { known: [3], happened: [2] }, { error: MISSION_ERRORS.STEP }],
  ])('%s', (_name, patch, result) => {
    const m = mission();
    const before = structuredClone(m);
    expect(applyMissionStep(m, step(patch))).toEqual(result);
    if (!('changed' in (result as object)) || !(result as { changed: boolean }).changed) expect(m).toEqual(before);
  });

  it('done and failed make it known, and the newest statement counts', () => {
    const m = mission();
    applyMissionStep(m, step({ done: [3], failed: [1] }));
    expect(m.objectives.map((o) => [o.status, o.revealed])).toEqual([['failed', true], ['pending', true], ['completed', true]]);
    applyMissionStep(m, step({ failed: [3] }));
    expect(m.objectives[2].status).toBe('failed');
  });

  it('secrets count through the mission, keep their numbers and are told once', () => {
    const m = mission();
    expect(applyMissionStep(m, step({ told: [3], happened: [1] }))).toEqual({ changed: true });
    expect(applyMissionStep(m, step({ told: [3], happened: [1] }))).toEqual({ changed: false });
    expect([m.revealed_info, m.npcs[1].hidden_info]).toEqual([['Is a cop'], ['Is a cop']]);
    const view = missionView(m);
    expect([view.people[1], view.complications]).toEqual([{ name: 'Bo', role: 'Driver', known: ['Is a cop'], unknown: 0 }, ['The alarm']]);
  });

  it('more than 100 told secrets are refused; ones told already do not count', () => {
    const m = mission({ revealed_info: [...Array.from({ length: 98 }, (_, i) => `old ${i}`), 'Owes money'] });
    expect(applyMissionStep(m, step({ told: [1, 2, 3] }))).toEqual({ error: MISSION_ERRORS.STEP });
    expect(m.revealed_info).toHaveLength(99);
    expect(applyMissionStep(m, step({ told: [1, 2] }))).toEqual({ changed: true });
  });
});

describe('jobsForGM', () => {
  const state = (active_missions: Mission[]): MissionState => ({ active_missions, available_gigs: [], completed: [] });
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')).length;

  it('has the whole job: what is known, what is not, and the number of each', () => {
    const m = mission();
    applyMissionStep(m, step({ told: [1] }));
    expect(jobsForGM(state([m])).jobs).toEqual([{
      id: m.id, name: '[EXAMPLE] Night Run', type: 'datasteal', fixer: '[EXAMPLE] Tam', danger: 'typical', pay: 620,
      objectives: [{ n: 1, text: 'Get in', status: 'pending', known: true }, { n: 2, text: 'Get the chip', status: 'pending', known: true }, { n: 3, text: 'Get out', status: 'pending', known: false }],
      people: [{ name: 'Ada', role: 'Guard', told: ['Works nights', 'Owes money'], secrets: [{ n: 2, text: 'Has a key' }] }, { name: 'Bo', role: 'Driver', told: [], secrets: [{ n: 3, text: 'Is a cop' }] }],
      complications: [{ n: 1, text: 'The alarm', happened: false }], rewards: ['2 x A key card'],
    }]);
  });

  it('ten jobs at every limit all keep their id and objectives, within a fixed size', () => {
    const wide = (n: number) => '<'.repeat(n);
    const huge = () => mission({
      name: wide(120), fixer: wide(120), objectives: Array.from({ length: 6 }, () => ({ id: newId(), description: wide(300), status: 'pending' as const, revealed: false })),
      npcs: Array.from({ length: 5 }, () => ({ name: wide(120), role: wide(120), known_info: Array(3).fill(wide(300)) as string[], hidden_info: Array(3).fill(wide(300)) as string[] })),
      complications: Array.from({ length: 4 }, () => ({ description: wide(300), probability: 1, triggered: false })), rewards: Array.from({ length: 4 }, () => ({ type: 'item', amount: 1, description: wide(300) })),
    });
    const all = Array.from({ length: 10 }, huge);
    const { jobs } = jobsForGM(state(all));
    expect(jobs.map((j) => [j.id, j.objectives.length, j.objectives.every((o) => o.text.length > 0)])).toEqual(all.map((m) => [m.id, 6, true]));
    expect(bytes(jobs)).toBeLessThan(36_000);
  });

  it('an older state with more jobs than that: the newest ones and the open one', () => {
    const all = Array.from({ length: 13 }, (_, i) => mission({ name: `J${i}` }));
    const names = (open?: string) => jobsForGM(state(all), open).jobs.map((j) => j.name);
    expect(names()).toEqual(all.slice(3).map((m) => m.name));
    expect(names(all[1].id)).toEqual(['J1', ...all.slice(3).map((m) => m.name)]);
  });

  it('the job that is open comes first when the space is short, then the newest', () => {
    const big = (name: string) => mission({ name, npcs: Array.from({ length: 5 }, (_, i) => ({ name: `P${i}`, role: 'r', known_info: Array(3).fill('k'.repeat(300)) as string[], hidden_info: [0, 1, 2].map((s) => `${i}${s}${'h'.repeat(300)}`) })) });
    const all = [big('old'), big('mid'), big('new')];
    const people = (open?: string) => jobsForGM(state(all), open).jobs.map((j) => j.people?.length ?? 0);
    expect(people()).toEqual([0, 4, 5]);
    expect(people(all[0].id)[0]).toBe(5);
  });

  it('cuts the long texts of an old or restored state, for a gig that is read and for settled jobs too', () => {
    const long = mission({ name: 'n'.repeat(500), fixer: 'f'.repeat(500), objectives: [{ description: 'o'.repeat(500), status: 'pending' }] as Mission['objectives'], status: 'completed', paid: 5 });
    const { reading } = readingForGM({ active_missions: [], available_gigs: [long], completed: [] }, long.id) as { reading: { name: string; fixer: string; objectives: string[] } };
    expect([reading.name.length, reading.fixer.length, reading.objectives[0].length]).toEqual([120, 120, 150]);
    expect(jobsForGM({ active_missions: [], available_gigs: [], completed: [long] }).ended[0].name).toHaveLength(120);
  });

  it('names the ended jobs that were settled', () => {
    const done = mission({ status: 'completed', paid: 620, name: 'A &amp; B' });
    expect(jobsForGM({ active_missions: [], available_gigs: [], completed: [mission({ status: 'failed' }), done] }).ended).toEqual([{ name: 'A & B', success: true, paid: 620 }]);
  });
});
