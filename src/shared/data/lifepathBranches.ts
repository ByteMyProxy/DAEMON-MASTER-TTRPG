/**
 * The questions the role lifepaths ask, and the tables that apply only to one answer (#491, Core Rulebook PDF p.54-70).
 * Pure; no result of the book is kept here. Tables are matched by role and slug (`canonicaliseRoleTables`), loosely,
 * because an import writes the slugs. A role table no question names always applies, so another book's tables stay.
 */
import type { CyberpunkRole } from '../types/character.js';

export type LifepathBranchId = 'act' | 'once_in_group' | 'partner' | 'pack';
export type LifepathBranches = Partial<Record<LifepathBranchId, string>>;

export interface LifepathBranch {
  id: LifepathBranchId;
  question: string;
  options: readonly { id: string; label: string }[];
  /** Asked only after this answer to an earlier question. */
  after?: { id: LifepathBranchId; answer: string };
  /** The tables that need an answer; the first match counts. */
  tables: readonly { slug: RegExp; answer: string }[];
}

const PARTNER: LifepathBranch = {
  id: 'partner', question: 'Partner or alone?',
  options: [{ id: 'partner', label: 'With a partner' }, { id: 'alone', label: 'Alone' }],
  tables: [{ slug: /_partners?(?:_|$)/, answer: 'partner' }],
};

const BRANCHES: ReadonlyMap<string, readonly LifepathBranch[]> = new Map<CyberpunkRole, readonly LifepathBranch[]>([
  ['Rockerboy', [
    { id: 'act', question: 'Group or solo act?', options: [{ id: 'group', label: 'In a group' }, { id: 'solo', label: 'Solo act' }], tables: [] },
    {
      id: 'once_in_group', question: 'Were you ever in a group?', after: { id: 'act', answer: 'solo' },
      options: [{ id: 'yes', label: 'Yes, once' }, { id: 'no', label: 'No, always solo' }],
      tables: [{ slug: /_(?:leave|leaving|left)(?:_|$)/, answer: 'yes' }],
    },
  ]],
  ['Netrunner', [PARTNER]],
  ['Tech', [PARTNER]],
  ['Medtech', [PARTNER]],
  ['Fixer', [PARTNER]],
  ['Nomad', [{
    id: 'pack', question: 'Where does your pack work?',
    options: [{ id: 'land', label: 'On land' }, { id: 'air', label: 'In the air' }, { id: 'sea', label: 'At sea' }],
    tables: [{ slug: /_land(?:_|$)/, answer: 'land' }, { slug: /_air(?:_|$)/, answer: 'air' }, { slug: /_(?:sea|water)(?:_|$)/, answer: 'sea' }],
  }]],
]);

const ALL: ReadonlyMap<string, LifepathBranch> = new Map([...BRANCHES.values()].flat().map((b) => [b.id, b]));

/** The role's questions that apply after the answers given so far, in the book's order. */
export function lifepathQuestions(role: CyberpunkRole | undefined, answers: LifepathBranches | undefined): LifepathBranch[] {
  return (BRANCHES.get(role ?? '') ?? []).filter((b) => !b.after || answers?.[b.after.id] === b.after.answer);
}

/** Whether a role's table applies: `open` while its question has no answer; `on` when no question of the role names it. */
export function branchOf(role: CyberpunkRole | undefined, slug: string, answers: LifepathBranches | undefined): 'on' | 'off' | 'open' {
  for (const { id, after, tables } of BRANCHES.get(role ?? '') ?? []) {
    const need = tables.find((t) => t.slug.test(slug));
    if (!need) continue;
    for (const [asked, answer] of [...(after ? [[after.id, after.answer] as const] : []), [id, need.answer] as const]) {
      if (answers?.[asked] === undefined) return 'open';
      if (answers[asked] !== answer) return 'off';
    }
    return 'on';
  }
  return 'on';
}

/** Stored answers, rebuilt: known questions and answers only, a follow-up only with the answer it needs. */
export function readBranches(read: (id: string) => unknown): LifepathBranches | undefined {
  const out: LifepathBranches = {};
  for (const [, b] of ALL) {
    const answer = b.options.find((o) => o.id === read(b.id))?.id;
    if (answer !== undefined && (!b.after || out[b.after.id] === b.after.answer)) out[b.id] = answer;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The JSON-schema properties of stored answers. */
export const BRANCH_SCHEMA = Object.fromEntries([...ALL.values()].map((b) => [b.id, { type: 'string' as const, enum: b.options.map((o) => o.id) }]));

/** The answers as question and label, in the book's order. */
export const branchLines = (answers: LifepathBranches | undefined): { id: LifepathBranchId; question: string; answer: string }[] =>
  [...ALL.values()].flatMap((b) => {
    const o = b.options.find((x) => x.id === answers?.[b.id]);
    return o ? [{ id: b.id, question: b.question, answer: o.label }] : [];
  });
