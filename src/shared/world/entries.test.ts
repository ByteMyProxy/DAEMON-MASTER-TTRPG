// #25: what of a model's answer is kept. Invented names only.
import { excerptAround, findFolded, foldText, pageAt, readWorldAnswer, WORLD_LIMITS, worldNameKey } from './entries.js';

const TEXT = ['The EXAMPLE TOWER stands over Sample   Street. Mara Example’s crew guards it.', 'Exampletech builds doors.'];
const entry = (over: Record<string, unknown> = {}) => ({ passage: 1, name: 'Example Tower', type: 'location', description: 'A tower.', kind: 'office', ...over });
const names = (entries: unknown[]) => readWorldAnswer({ entries }, TEXT)?.map((e) => e.name);

describe('readWorldAnswer', () => {
  it('keeps an entry whose name stands in a passage, whatever its capitals, spaces and apostrophes', () => {
    expect(readWorldAnswer({ entries: [entry()] }, TEXT)).toEqual([
      { name: 'Example Tower', type: 'location', description: 'A tower.', facts: { kind: 'office' }, passage: 0 },
    ]);
    expect(names([entry({ name: 'Sample Street' }), entry({ name: 'Mara Example', type: 'npc' })])).toEqual(['Sample Street', 'Mara Example']);
  });

  it('finds the right passage when the answer names a wrong one', () => {
    expect(readWorldAnswer({ entries: [entry({ name: 'Exampletech', type: 'corporation', passage: 1 }), entry({ name: 'Exampletech', type: 'corporation', passage: 99 })] }, TEXT)!.map((e) => e.passage)).toEqual([1, 1]);
  });

  it.each([
    ['is not in the passages', { name: 'Invented Plaza' }],
    ['is only part of a word', { name: 'Example Tow' }],
    ['is too short', { name: 'It' }],
    ['is too long', { name: 'E'.repeat(WORLD_LIMITS.name + 1) }],
    ['is no proper name', { name: 'crew' }],
    ['is gear', { type: 'gear' }],
    ['has an unknown type', { type: 'constructor' }],
    ['has no description', { description: ' ' }],
    ['has a description that is no text', { description: 5 }],
  ])('drops an entry that %s', (_, over) => {
    expect(names([entry(over), entry()])).toEqual(['Example Tower']);
  });

  it('caps texts, cleans them and takes only the facts of the type', () => {
    const [e] = readWorldAnswer({ entries: [entry({ description: 'x\u202e'.repeat(2000), kind: 'k'.repeat(500), role: 'no', area: 7 })] }, TEXT)!;
    expect(e.description).toBe('x'.repeat(WORLD_LIMITS.description));
    expect(e.facts).toEqual({ kind: 'k'.repeat(WORLD_LIMITS.fact) });
  });

  it.each([null, 'text', [], {}, { entries: 'x' }, { error: 'usage limit' }])('refuses %j as an answer', (v) => {
    expect(readWorldAnswer(v, TEXT)).toBeNull();
  });
  it('survives entries of any shape', () => { expect(readWorldAnswer({ entries: [null, 5, [], {}] }, TEXT)).toEqual([]); });
});

it('worldNameKey joins spellings of one name', () => {
  expect(new Set(['The Example-Tower', 'example tower', 'EXAMPLE TOWER'].map(worldNameKey)).size).toBe(1);
});

it('findFolded wants whole words, and takes names that end in a sign', () => {
  expect(findFolded(foldText('Strand, N. was here'), foldText('Strand, N.'))).toBe(0);
  expect(findFolded(foldText('exampletechnical, exampletech'), 'exampletech')).toBe(18);
  expect(findFolded('nothing', '')).toBe(-1);
});

it('excerptAround shows the part with the name, on word borders, within its bound', () => {
  const x = excerptAround(`${'before '.repeat(200)}Mara Example ${'after '.repeat(200)}`, 'Mara Example', 200);
  expect(x).toContain('Mara Example');
  expect(x).toMatch(/^… before .* after …$/);
  expect(x.length).toBeLessThanOrEqual(204);
  expect(excerptAround('short', 'zzz')).toBe('short');
  expect(excerptAround('## Page 67\n\n## Docks\nMara #1 sells fish', 'Mara')).toBe('Docks Mara #1 sells fish'); // marks of the conversion
});

it.each([
  ['Mara waits.\n\n## Page 13\n\nZoe sells fish.', 'Mara', 12],
  ['Mara waits.\n\n## Page 13\n\nZoe sells fish.', 'Zoe', 13],
  ['Mara waits.\n\n## Page 13\n\nZoe sells fish.', 'nobody', 12],
  ['\n## Page 13\n\nZoe sells fish.', 'nobody', 13],
  ['See ## Page 99 and Zoe', 'Zoe', 12],
])('pageAt: the page a name stands on, in %j for %s', (text, name, page) => {
  expect(pageAt(text, 12, name)).toBe(page);
});

it('findFolded skips to the next word, and finds a name behind a look-alike', () => {
  expect(findFolded('aaab aab, aa', 'aa')).toBe(10);
  expect(findFolded('new york-new york city', 'york city')).toBe(13);
  expect(findFolded('maraa mara', 'mara')).toBe(6);
});
