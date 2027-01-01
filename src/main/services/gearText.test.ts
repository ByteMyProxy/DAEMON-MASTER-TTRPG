// #608: gear texts from the book's own list (Core PDF p.353-356). Invented [EXAMPLE] gear and texts.
import { describe, it, expect } from 'vitest';
import { GEAR_TEXT_MAX_CHARS, parseGearTexts, withGearTexts } from './gearText.js';

const NAMES = ['Tuning Fork', 'Rain Bell'];
const text = (lines: string[], name = 'tuning fork') => {
  const found = parseGearTexts(lines.join('\n'), NAMES);
  return [...found].find(([k]) => k.includes(name.split(' ')[1].toLowerCase()))?.[1];
};

describe('parseGearTexts', () => {
  it('reads the text, its list lines and the paragraphs behind it, up to the next entry', () => {
    expect(text(['Tuning Fork : Hums. It can:', '', '- hum low', '- hum &amp; ring', '', 'Adds +4 to Humming.', '', 'Rain Bell : Rings.'])).toBe('Hums. It can: - hum low - hum & ring Adds +4 to Humming.');
    expect(text(['Rain Bell : Rings.', 'Tuning Fork : Hums.'], 'rain bell')).toBe('Rings.');
  });

  it.each([
    ['a heading', '## Other things'], ['a table', '| a | b |'], ['gear nobody asked for', 'Odd Horn : Blares.'], ['a recovered block', '<!-- dm:block n r -->'],
  ])('ends at %s', (_what, line) => expect(text(['Tuning Fork : Hums.', line, 'Not its text.'])).toBe('Hums.'));

  it('goes on over one page break and the running header, not over two', () => {
    const top = ['## Page 2', '## RUNNING', 'a', '## Page 3', '## RUNNING', 'b'];
    expect(text([...top, 'Tuning Fork : Hums', '## Page 4', '## RUNNING', 'loudly.'])).toBe('Hums loudly.');
    expect(text([...top, 'Tuning Fork : Hums', '## Page 4', '## RUNNING', '## Page 5', 'Not its text.'])).toBe('Hums');
  });

  it('a text that is too long is kept without its list lines, or left out', () => {
    const list = Array.from({ length: 30 }, (_, i) => `- ${'x'.repeat(80)} ${i}`);
    expect(text(['Tuning Fork : Hums.', 'It can do this:', ...list, 'Adds +4 to Humming.'])).toBe('Hums. Adds +4 to Humming.');
    expect(text([`Tuning Fork : ${'x'.repeat(GEAR_TEXT_MAX_CHARS + 1)}`])).toBeUndefined();
  });

  it('the longest of several entries wins, and nothing is read without names', () => {
    expect(text(['Tuning Fork : Hums.', 'Tuning Fork : Hums for long.', 'Tuning Fork : Hum.'])).toBe('Hums for long.');
    expect(parseGearTexts('Tuning Fork : Hums.', ['']).size).toBe(0);
  });

  it('a hostile book stays cheap (CWE-407)', () => {
    const started = Date.now();
    parseGearTexts(`${'Tuning Fork : a\n'.repeat(50_000)}${'- b\n'.repeat(200_000)}${'x '.repeat(1_000_000)}`, NAMES);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

it('withGearTexts replaces a shorter description only and leaves every other row as it is', () => {
  const rows = [{ name: 'Tuning Fork', cost: 7, description: 'Hums.' }, { name: 'Rain Bell', description: 'A much longer description.' }, { name: 'Odd Horn' }, null, 'x'];
  const out = withGearTexts(rows, 'Tuning Fork : Hums and rings.\nRain Bell : Rings.');
  expect(out[0]).toEqual({ name: 'Tuning Fork', cost: 7, description: 'Hums and rings.' });
  for (let i = 1; i < rows.length; i++) expect(out[i]).toBe(rows[i]);
  expect(rows[0]).toHaveProperty('description', 'Hums.');
});
