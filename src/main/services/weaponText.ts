/**
 * #773: what an exotic weapon's own text says of its damage (Core Rulebook PDF p.348-350): the fire it sets and that it
 * causes no Critical Injury. The extracted description comes from the book's short list, which leaves both out. No LLM
 * and no book text here; a text that says neither gives nothing (#252).
 */
import { meaningNameKey } from '../../shared/types/gamedata.js';
import { readWeaponFacts } from '../../shared/combat/ammoEffects.js';

export type WeaponFacts = ReturnType<typeof readWeaponFacts>;

const MAX_LINE_CHARS = 6000;
const MAX_TEXT_CHARS = 2000;
const MAX_NAME_CHARS = 200;
const MAX_WEAPONS = 1000;

/** `meaningNameKey(name)` -> what the text under the heading of that name says. The first heading that says anything counts. */
export function parseWeaponFacts(markdown: string): Map<string, WeaponFacts> {
  const found = new Map<string, WeaponFacts>();
  let key = '';
  let text = '';
  const close = () => {
    const facts = key === '' || found.has(key) || found.size >= MAX_WEAPONS ? {} : readWeaponFacts(text);
    if (Object.keys(facts).length > 0) found.set(key, facts);
    [key, text] = ['', ''];
  };
  for (const line of markdown.split('\n')) {
    if (line.startsWith('#')) {
      close();
      if (line.length <= MAX_NAME_CHARS) key = meaningNameKey(line.replace(/[#▶]/g, ' '));
    } else if (key !== '' && line.length <= MAX_LINE_CHARS && !line.startsWith('|') && !line.startsWith('<!--') && text.length < MAX_TEXT_CHARS) {
      text += ` ${line.trim()}`;
    }
  }
  close();
  return found;
}

/** The exotic rows with what their own text says; every other row as it is. */
export function withWeaponFacts(rows: readonly unknown[], facts: ReadonlyMap<string, WeaponFacts>): unknown[] {
  return rows.map((row) => {
    const { name, type } = (row ?? {}) as { name?: unknown; type?: unknown };
    const own = type === 'exotic' && typeof name === 'string' ? facts.get(meaningNameKey(name)) : undefined;
    return own ? { ...(row as object), ...own } : row;
  });
}
