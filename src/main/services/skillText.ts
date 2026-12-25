/**
 * #499: reads each skill's own text from the book's full skill list (Core Rulebook PDF p.132-143): what the skill covers,
 * then what a Base of 10, 14 and 18 can do. No LLM and no book text here. An entry that cannot be read whole is left out
 * (the row keeps its extracted description), so nothing is patched together (#252).
 */
import { CHARACTER_STATS } from '../../shared/data/catalogGuards.js';
import { dedupNameKey } from '../../shared/types/gamedata.js';

/** Longest description a skill row can hold (schema and guard). */
export const SKILL_TEXT_MAX_CHARS = 2000;
/** A longer line is no list heading. */
const MAX_HEADING_CHARS = 300;
/** More lines than this under one heading are no skill entry (the book needs far fewer). */
const MAX_ENTRY_LINES = 40;
/** `<name> ..... STAT`, one or more on a line (two columns). Bounded and anchored. */
const ENTRY_RE = new RegExp(`^\\s{0,4}([A-Za-z][^.|]{0,79}?)\\s{0,4}\\.{3,120}\\s{0,4}(?:${CHARACTER_STATS.join('|')})(?=\\s|$)`);
const BASE_LEVEL_RE = /\bBase (?:of )?(10|14|18)\b/g;

/** True when a description says once each what a Base of 10, 14 and 18 can do, in that order. */
export function hasBaseGuidance(text: string): boolean {
  return Array.from(text.matchAll(BASE_LEVEL_RE), (m) => m[1]).join() === '10,14,18';
}

/** The key a skill's text is filed under: the name without its `(x2)` marker. */
export const skillTextKey = (name: string): string => dedupNameKey(name.replace(/&amp;/g, '&').replace(/\(x2\)/gi, ''));

function entryNames(line: string): string[] {
  if (line.length > MAX_HEADING_CHARS) return [];
  let rest = line.replace(/^#{1,4} /, '');
  const names: string[] = [];
  for (let m = ENTRY_RE.exec(rest); m; m = ENTRY_RE.exec(rest)) {
    names.push(skillTextKey(m[1]));
    rest = rest.slice(m[0].length);
  }
  return rest.trim() === '' ? names : [];
}

const endsSentence = (text: string): boolean => /[.!?]["'”’)]?$/.test(text.slice(-2));

/**
 * Skill key -> its text on one line. The first whole entry of a name wins. A heading with two names (two columns) has the
 * second one's text further down, with no heading of its own; they are used only when there are exactly as many such
 * texts as names, else one was lost and the others would move to the wrong skill.
 */
export function parseSkillTexts(markdown: string): Map<string, string> {
  const texts = new Map<string, string>();
  const second: string[] = []; // the further names of two-column headings, in order
  const headless: string[] = []; // whole texts without a heading of their own, in order
  let open: { name?: string; text: string; lines: number; base: boolean } | undefined;
  let aside = false; // another heading (a running title, a box) came between
  let recovered = false;

  const whole = (): boolean => open !== undefined && open.base && endsSentence(open.text);
  const file = (): void => {
    // A text that starts with its Base levels has lost what the skill covers, or belongs to the entry above.
    if (open && whole() && open.text.length <= SKILL_TEXT_MAX_CHARS && !/^(?:At a )?Base /.test(open.text)) {
      if (open.name === undefined) headless.push(open.text);
      else if (!texts.has(open.name)) texts.set(open.name, open.text);
    }
    open = undefined;
  };

  for (const raw of markdown.split('\n')) {
    if (raw.startsWith('<!-- dm:block ')) { recovered = true; continue; }
    if (raw.startsWith('<!-- /dm:block ')) { recovered = false; continue; }
    if (recovered || raw.startsWith('|') || raw.startsWith('## Page ')) continue;
    const names = entryNames(raw);
    if (names.length > 0) {
      file();
      open = { name: names[0], text: '', lines: 0, base: false };
      second.push(...names.slice(1));
      aside = false;
      continue;
    }
    if (raw.startsWith('#')) {
      if (whole()) file();
      aside = true;
      continue;
    }
    if (raw.length > SKILL_TEXT_MAX_CHARS) { open = undefined; continue; }
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!/[a-z]/.test(line)) continue; // blank, an artist's credit, a running title without its mark
    // The book starts an entry's text with the word Skill: a second one means the first was cut or a heading was lost.
    if (whole() || (open && open.text !== '' && line.startsWith('Skill '))) file();
    if (!open) {
      if (aside || second.length === 0) continue;
      open = { text: '', lines: 0, base: false };
    } else if (aside) {
      // Behind a box or a running title only the rest of a cut sentence, or the Base text, still belongs to the entry.
      const complete = open.text !== '' && endsSentence(open.text);
      if (!(complete ? /^At a Base/ : /^(?:[a-z]|Base )/).test(line)) {
        if (complete) open = undefined; // its own Base text is not coming any more
        continue;
      }
      aside = false;
    }
    open.text = open.text === '' ? line : `${open.text} ${line}`;
    open.lines++;
    if (open.lines > MAX_ENTRY_LINES || open.text.length > SKILL_TEXT_MAX_CHARS) { open = undefined; continue; }
    if (line.includes('Base') || line.includes('1')) open.base = hasBaseGuidance(open.text);
  }
  file();
  if (headless.length === second.length) {
    headless.forEach((text, i) => { if (!texts.has(second[i])) texts.set(second[i], text); });
  }
  return new Map([...texts].map(([key, value]) => [key, value.replace(/&amp;/g, '&')]));
}
