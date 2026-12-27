import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Tailwind writes no CSS for a color name the theme does not define, and says nothing:
// the button is there, without a fill.
const ROOT = path.resolve('src/renderer');
const NAMES = 'primary|secondary|muted|accent|destructive|card|popover|background|foreground|input|ring|border|void|danger|warning|success|amber|(?:surface|neon|text)(?:-[a-z]+)?';
const USED = new RegExp(`[\\s"'\`:!](?:bg|text|border(?:-[trblxyse])?|divide|ring|ring-offset|outline|shadow|accent|caret|decoration|placeholder|fill|stroke|from|to|via)-((?:${NAMES})(?:-foreground)?)(?:/(?:\\d+|\\[[^\\]]+\\]))?(?=[\\s"'\`])`, 'g');

const defined = new Set([...readFileSync(path.join(ROOT, 'index.css'), 'utf8').matchAll(/--color-([a-z-]+):/g)].map((m) => m[1]));

describe('theme colors', () => {
  it('defines every color name the components use', () => {
    const used = new Map<string, string>();
    for (const file of readdirSync(ROOT, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || file.endsWith('.test.ts')) continue;
      for (const m of readFileSync(path.join(ROOT, file), 'utf8').matchAll(USED)) used.set(m[1], file);
    }
    expect(used.size).toBeGreaterThan(20);
    expect([...used].filter(([name]) => !defined.has(name))).toEqual([]);
  });
});
