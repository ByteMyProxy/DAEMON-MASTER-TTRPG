/**
 * What an exotic weapon's own text says of it (Core Rulebook PDF p.348-350): what its damage does (#773) and how it is loaded and
 * fired (#598). The extracted description comes from the book's short list, which leaves that out, and the numbers of the row are
 * those of the weapon it is like. No LLM and no book text here; a text that says nothing gives nothing (#252).
 */
import { meaningNameKey } from '../../shared/types/gamedata.js';
import { readWeaponFacts } from '../../shared/combat/ammoEffects.js';
import { readExoticText, type ExoticText } from '../../shared/combat/exoticRules.js';
import { isWeaponDamageDice } from '../../shared/combat/derivedStats.js';
import { RANGED_WEAPON_SKILLS } from '../../shared/combat/combatants.js';
import { pageTop } from './pageTop.js';

export type WeaponFacts = ReturnType<typeof readWeaponFacts> & { exotic?: ExoticText };

const MAX_LINE_CHARS = 6000;
const MAX_TEXT_CHARS = 2000;
const MAX_NAME_CHARS = 200;
const MAX_WEAPONS = 1000;
/** Only such a text is read in full. */
const EXOTIC_TEXT_RE = /\bExotic\b|\boption slots for\b/i;

/**
 * `meaningNameKey(name)` -> what the text under the heading of that name says. The first heading that says anything counts. A text
 * goes on over one page break and the running header behind it.
 */
export function parseWeaponFacts(markdown: string): Map<string, WeaponFacts> {
  const found = new Map<string, WeaponFacts>();
  const lines = markdown.split('\n');
  const top = pageTop(lines);
  let [key, text, read] = ['', '', 0];
  const close = () => {
    if (key !== '' && !found.has(key) && found.size < MAX_WEAPONS) {
      const exotic = EXOTIC_TEXT_RE.test(text) && read++ < MAX_WEAPONS ? readExoticText(text) : null;
      const facts = { ...readWeaponFacts(text), ...(exotic ? { exotic } : {}) };
      if (Object.keys(facts).length > 0) found.set(key, facts);
    }
    [key, text] = ['', ''];
    top.reset();
  };
  for (const line of lines) {
    const at = top(line);
    if (at === 'page') {
      if (top.pages() > 1) close();
      continue;
    }
    if (at === 'header') continue;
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

/** The row with what the text says over what the model and the weapon it is like gave it. */
function withExoticText(row: Record<string, unknown>, { rules, skill, hands, rof, damage, quality }: ExoticText, others: readonly unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...row,
    ...(skill && (RANGED_WEAPON_SKILLS as readonly string[]).includes(skill) ? { skill } : {}),
    ...(hands ? { hands } : {}), ...(rof ? { rof } : {}), ...(isWeaponDamageDice(damage) ? { damage } : {}), ...(quality !== 'average' ? { quality } : {}),
    ...(rules.magazine !== undefined ? { magazine: rules.magazine } : {}), ...(rules.loads ? { ammo_type: rules.loads.type } : {}),
  };
  // "holds" is no word of a magazine in the text of a weapon that is not fired
  const { feed_unclear: _unclear, ...rest } = rules;
  const fired = typeof out.skill === 'string' ? (RANGED_WEAPON_SKILLS as readonly string[]).includes(out.skill) : out.melee_class === undefined;
  out.exotic_rules = fired ? rules : rest;
  if (rules.battery) delete out.ammo_type;
  if (rules.battery || rules.feed_unclear) delete out.magazine; // that of the weapon it is like would be wrong
  if (rules.no_damage) delete out.damage;
  // It fires shells as the weapon it is like does, unless its text limits what goes in (never Autofire or Suppressive Fire: #602)
  const like = rules.loads || rules.battery || typeof row.counterpart !== 'string' ? undefined
    : others.find((o) => (o as { name?: unknown } | null)?.name === row.counterpart) as { alt_fire?: { shotgun_shell?: unknown } } | undefined;
  if (like?.alt_fire?.shotgun_shell === true && out.alt_fire === undefined) out.alt_fire = { shotgun_shell: true };
  return out;
}

/** The exotic rows with what their own text says; every other row as it is. `others`: more rows a counterpart can be among. */
export function withWeaponFacts(rows: readonly unknown[], facts: ReadonlyMap<string, WeaponFacts>, others: readonly unknown[] = []): unknown[] {
  const all = [...rows, ...others];
  return rows.map((row) => {
    const { name, type } = (row ?? {}) as { name?: unknown; type?: unknown };
    const said = type === 'exotic' && typeof name === 'string' ? facts.get(meaningNameKey(name)) : undefined;
    if (!said) return row;
    const { exotic, ...own } = said;
    const out = { ...(row as Record<string, unknown>), ...own };
    return exotic ? withExoticText(out, exotic, all) : out;
  });
}
