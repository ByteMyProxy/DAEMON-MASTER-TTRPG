// #604: the Clip Chart reader (Core Rulebook PDF p.345). Invented numbers in the shape of the converted table.
import { describe, expect, it } from 'vitest';
import { parseClipChart, withClipSizes } from './clipChart.js';

const chart = (rows: string[], header = '| Type | Standard | Extended | Drum |') => ['## CliP Chart', '', header, header.replace(/[^|]+/g, '---'), ...rows, '', '## Ammunition'].join('\n');
const ROWS = ['| Pop Pistol | 3 | 7 | 9 |', '| HeavySMG |  11 | 13 | 17 |'];

describe('parseClipChart', () => {
  it('reads both columns by weapon type, a name whose space was lost too', () => {
    const read = parseClipChart(chart(ROWS));
    expect(read.get('Extended')).toEqual([{ weapon: 'Pop Pistol', size: 7 }, { weapon: 'Heavy SMG', size: 13 }]);
    expect(read.get('Drum')).toEqual([{ weapon: 'Pop Pistol', size: 9 }, { weapon: 'Heavy SMG', size: 17 }]);
  });

  it('goes by the header, whatever the order; one column is enough', () => {
    expect([...parseClipChart(chart(['| Pop | 9 | 7 |'], '| Type | Drum | Extended |'))]).toEqual([['Extended', [{ weapon: 'Pop', size: 7 }]], ['Drum', [{ weapon: 'Pop', size: 9 }]]]);
    expect([...parseClipChart(chart(['| Pop | 9 |'], '| Type | Drum |'))]).toEqual([['Drum', [{ weapon: 'Pop', size: 9 }]]]);
  });

  it.each([
    ['a cell that is no number', [...ROWS, '| Long Gun | 3 | x | 9 |']],
    ['an empty cell', [...ROWS, '| Long Gun | 3 |  | 9 |']],
    ['a missing cell', [...ROWS, '| Long Gun | 3 | 9 |']],
    ['no rounds at all', [...ROWS, '| Long Gun | 3 | 0 | 9 |']],
    ['more than any magazine holds', [...ROWS, '| Long Gun | 3 | 201 | 9 |']],
    ['one type twice', [...ROWS, '| pop pistol | 3 | 7 | 9 |']],
    ['no name', [...ROWS, '|  | 3 | 7 | 9 |']],
    ['no rows', []],
    ['a row that is too long', [...ROWS, `| ${'x'.repeat(5000)} | 3 | 7 | 9 |`]],
    ['too many rows', Array.from({ length: 41 }, (_, i) => `| Gun ${String.fromCharCode(97 + (i % 26))}${i} | 3 | 7 | 9 |`)],
  ])('%s: no chart at all', (_what, rows) => {
    expect(parseClipChart(chart(rows)).size).toBe(0);
  });

  it('takes the first table that is the chart; other tables with a type are passed over', () => {
    expect(parseClipChart(`| Type | Cost |\n|---|---|\n| a | 1 |\n\n${chart(['| Pop | x | 7 | 9 |'])}\n${chart(ROWS)}`).get('Drum')).toHaveLength(2);
    expect(parseClipChart('no table here').size).toBe(0);
  });

  it('stays fast on hostile text', () => {
    const start = performance.now();
    parseClipChart(`${'| Type | Extended |\n'.repeat(100_000)}${'|'.repeat(1_000_000)}`);
    parseClipChart(`| Type | Extended |\n|---|---|\n${'| a | 1 |\n'.repeat(100_000)}`);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('withClipSizes', () => {
  const text = (column: string) => `[EXAMPLE] It holds shots equal to its ${column} entry on the Clip Chart.`;
  it('gives each magazine its column, and drops whatever the model said', () => {
    const invented = [{ weapon: 'Pop', size: 99 }];
    const rows = [{ name: 'Big', effect: text('Extended'), clip_sizes: invented }, { name: 'Round', effect: text('Drum') }, { name: 'Scope', effect: '[EXAMPLE]', clip_sizes: invented }, null, 'x'];
    const read = parseClipChart(chart(['| Pop | 3 | 7 | 9 |']));
    expect(withClipSizes(rows, read)).toEqual([
      { name: 'Big', effect: text('Extended'), clip_sizes: [{ weapon: 'Pop', size: 7 }] }, { name: 'Round', effect: text('Drum'), clip_sizes: [{ weapon: 'Pop', size: 9 }] },
      { name: 'Scope', effect: '[EXAMPLE]' }, null, 'x',
    ]);
    expect(withClipSizes(rows, new Map())).toEqual([{ name: 'Big', effect: text('Extended') }, { name: 'Round', effect: text('Drum') }, { name: 'Scope', effect: '[EXAMPLE]' }, null, 'x']);
    expect(rows[0]).toHaveProperty('clip_sizes', invented);
  });
});
