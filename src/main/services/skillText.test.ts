// #499: the reader for the book's full skill list. All skills and texts here are invented.
import { describe, it, expect } from 'vitest';
import { hasBaseGuidance, parseSkillTexts, SKILL_TEXT_MAX_CHARS } from './skillText.js';

const scope = (n: string) => `Skill of [EXAMPLE] ${n}, which covers sample work.`;
const base = (n: string) => `At a Base 10 ${n} is new. At a Base 14 ${n} is good. At a Base 18 ${n} is a legend.`;
const text = (n: string) => `${scope(n)} ${base(n)}`;
const entry = (n: string, stat = 'INT') => [`## ${n} ..... ${stat}`, '', scope(n), '', base(n), ''];
const read = (...lines: (string | string[])[]) => Object.fromEntries(parseSkillTexts(lines.flat().join('\n')));

describe('parseSkillTexts (#499)', () => {
  it('reads each entry, without its (x2) marker, and decodes &amp;', () => {
    expect(read(entry('Glow Reading'), '## Rust &amp; Paint (x2) ..... TECH', scope('Rust &amp; Paint'), base('Rust &amp; Paint'))).toEqual({
      'glow reading': text('Glow Reading'), 'rust & paint': text('Rust & Paint'),
    });
  });

  it('joins a text cut by a page, a running title, a box, a credit, a table and a recovered block', () => {
    expect(read(
      '## Glow Reading ..... INT', 'Skill of [EXAMPLE] Glow Reading, which covers', '## Page 9', '## GETTING IT DONE', 'BY A. SAMPLE', '| a | b |',
      '## Boxed Hint', 'A hint that belongs to the box.', 'sample work.',
      '<!-- dm:block abc p1-r1 -->', '| x | y |', 'recovered words', '<!-- /dm:block abc p1-r1 -->',
      '## GETTING IT DONE', 'Another box sentence.',
    )).toEqual({});
    expect(read(
      '## Glow Reading ..... INT', 'Skill of [EXAMPLE] Glow Reading, which covers', '## Page 9', '## GETTING IT DONE', 'BY A. SAMPLE', '| a | b |',
      'sample work.', '<!-- dm:block abc p1-r1 -->', 'recovered words', '<!-- /dm:block abc p1-r1 -->',
      '## GETTING IT DONE', base('Glow Reading'),
    )).toEqual({ 'glow reading': text('Glow Reading') });
  });

  it('gives the second name of a two-column heading the text that has no heading of its own', () => {
    expect(read('## Spin ..... DEX Hush ..... DEX', scope('Spin'), base('Spin'), entry('Lift', 'BODY'), scope('Hush'), base('Hush'), entry('Haul', 'BODY'))).toEqual({
      spin: text('Spin'), lift: text('Lift'), hush: text('Hush'), haul: text('Haul'),
    });
  });

  it('never files another skill\'s text when a heading was lost', () => {
    // Lift has no heading: two headless texts for one waiting name
    expect(read('## Spin ..... DEX Hush ..... DEX', scope('Spin'), base('Spin'), scope('Lift'), base('Lift'), scope('Hush'), base('Hush'), entry('Haul', 'BODY')))
      .toEqual({ spin: text('Spin'), haul: text('Haul') });
    // a short-list entry is still open when a heading without its STAT follows
    expect(read('## Haul ..... BODY', scope('Haul'), '## Lift', scope('Lift'), base('Lift'), entry('Haul', 'BODY'))).toEqual({ haul: text('Haul') });
  });

  it('never moves a text to another skill when one is cut', () => {
    const cut = 'At a Base 10 it is new. At a Base 14 it is good.';
    const roll = ['## Jump ..... DEX Roll ..... DEX', scope('Jump'), base('Jump'), scope('Roll'), base('Roll')];
    // the second text of the first pair is unreadable, or missing
    for (const hush of [[scope('Hush'), cut], []]) {
      expect(read('## Spin ..... DEX Hush ..... DEX', scope('Spin'), base('Spin'), hush, roll)).toEqual({ spin: text('Spin'), jump: text('Jump') });
    }
    // Spin's own Base text is missing: what follows is Hush's
    expect(read('## Spin ..... DEX', scope('Spin'), scope('Hush'), base('Hush'))).toEqual({});
    // Lift's heading sits a paragraph too early
    expect(read('## Spin ..... DEX', scope('Spin'), '## Lift ..... BODY', base('Spin'), scope('Lift'), base('Lift'))).toEqual({});
    // a heading that was read as plain text
    expect(read('## Haul ..... BODY', scope('Haul'), 'Lift', scope('Lift'), base('Lift'))).toEqual({});
  });

  it('keeps a description of two paragraphs', () => {
    expect(read('## Haul ..... BODY', scope('Haul'), 'You pick what to haul.', base('Haul'))).toEqual({ haul: `${scope('Haul')} You pick what to haul. ${base('Haul')}` });
  });

  it('leaves out an entry that is not whole or too long', () => {
    expect(read('## A ..... INT', scope('A'))).toEqual({});
    expect(read('## A ..... INT', scope('A'), 'At a Base 10 x. At a Base 14 y.')).toEqual({});
    expect(read('## A ..... INT', scope('A'), base('A').replace(/\.$/, ' and'))).toEqual({});
    expect(read('## A ..... INT', `${'word '.repeat(SKILL_TEXT_MAX_CHARS / 5 - 5)}.`, base('A'))).toEqual({});
    expect(read('## A ..... LUCKY', scope('A'), base('A'))).toEqual({});
  });

  it('needs each Base level once, in order', () => {
    expect(hasBaseGuidance(base('A'))).toBe(true);
    expect(hasBaseGuidance(`${base('A')} ${base('B')}`)).toBe(false);
    expect(hasBaseGuidance('Base 14, Base 10, Base 18')).toBe(false);
  });

  it('stays linear on hostile text', () => {
    for (const body of ['.\n', 'Base 10\n', '1\n']) {
      const md = `## A ..... INT\n${body.repeat(1990)}`.repeat(Math.ceil(4e6 / (body.length * 1990)));
      const start = performance.now();
      parseSkillTexts(md);
      parseSkillTexts(`## ${'.'.repeat(2e6)}\n${' '.repeat(2e6)}`);
      expect(performance.now() - start).toBeLessThan(3000);
    }
  });
});
