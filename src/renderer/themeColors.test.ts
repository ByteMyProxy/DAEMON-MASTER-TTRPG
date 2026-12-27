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

  // #784: `--color-x: var(--color-y)` is worked out where it is defined, so a part of the app with its own colors has to name the alias too
  it('the board names every color whose base it changes, and no unknown one', () => {
    const css = readFileSync(path.join(ROOT, 'index.css'), 'utf8');
    const block = /^\.combat-board \{([^}]*)\}/m.exec(css)![1];
    const own = new Set([...block.matchAll(/--color-([a-z-]+):/g)].map((m) => m[1]));
    const theme = css.replace(block, '');
    const themed = new Set([...theme.matchAll(/--color-([a-z-]+):/g)].map((m) => m[1]));
    expect([...own].filter((name) => !themed.has(name))).toEqual([]);
    const aliases = [...theme.matchAll(/--color-([a-z-]+):\s*var\(--color-([a-z-]+)\)/g)];
    expect(aliases.filter(([, name, base]) => own.has(base) && !own.has(name)).map(([, name]) => name)).toEqual([]);
  });
});
