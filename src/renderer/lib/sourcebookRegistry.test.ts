// #255 Phases 4-5 (plan .omc/02_plans/resolved/issue-255.md; milestone S1, S2, F3, F4, F5, A1, A2): the one registry
// accessor, filename-derived slugs and display names, and the pure upload gate. Expected values come from the plan;
// invisible characters are written as escapes.
import { describe, it, expect } from 'vitest';
import {
  SOURCE_NAME_REGEX, deriveSlug, displayNameFor, fileStem, findHint, hintMatch, registryHints, rowConfirm,
  uploadBlocked, type ListState, type PendingRow,
} from './sourcebookRegistry';

const loaded = (items: ListState['items'] = []): ListState => ({ status: 'loaded', items });
const failed: ListState = { status: 'failed', items: [] };
const loading: ListState = { status: 'loading', items: [] };

function pending(fileName: string, over: Partial<PendingRow> = {}): PendingRow {
  const d = deriveSlug(fileName);
  return { slug: d.slug, fileName, kind: d.kind, confirmed: null, ...over };
}

describe('registry hints (#255 Phase 4)', () => {
  it('has 18 hints carrying only the hint fields (the baseline flag is gone)', () => {
    const allowed = new Set(['slug', 'display_name', 'publisher', 'categories', 'consolidated_in']);
    expect(registryHints()).toHaveLength(18);
    for (const h of registryHints()) for (const k of Object.keys(h)) expect(allowed.has(k)).toBe(true);
  });

  it('findHint looks up by slug only (no prototype keys)', () => {
    expect(findHint('black-chrome')?.display_name).toBe('Black Chrome');
    expect(findHint('constructor')).toBeUndefined();
    expect(findHint('__proto__')).toBeUndefined();
    expect(findHint(null)).toBeUndefined();
  });
});

describe('hintMatch (#255 F3)', () => {
  it('Core plus another contained hint: the Core slug is dropped', () => {
    expect(hintMatch('Cyberpunk RED Black Chrome.pdf')?.hint.slug).toBe('black-chrome');
  });

  it('pinned contained match: ...InterfaceRED_Vol12.pdf -> interface-red-vol-1', () => {
    const m = hintMatch('CyberpunkRED_InterfaceRED_Vol12.pdf');
    expect(m?.hint.slug).toBe('interface-red-vol-1');
    expect(m?.kind).toBe('contained');
  });

  it('no token overlap: Black Market Notes does not match black-chrome', () => {
    expect(hintMatch('Black Market Notes.pdf')).toBeNull();
    expect(deriveSlug('Black Market Notes.pdf').hint).toBeNull();
  });
});

describe('deriveSlug (#255)', () => {
  it('uses the hint slug when the filename contains a hint', () => {
    const d = deriveSlug('RTG-CPR-DLC-BlackChromePlusv1_21.pdf');
    expect(d.slug).toBe('black-chrome-plus');
    expect(d.kind).toBe('contained');
  });

  it('an unmatched Core filename has no hint', () => {
    expect(deriveSlug('CPR_Core_v1.25.pdf').hint).toBeNull();
  });

  it('falls back to the filename', () => {
    expect(deriveSlug('My Homebrew Book.pdf').slug).toBe('my-homebrew-book');
  });

  it('caps at 45 chars on a hyphen boundary and matches the slug regex', () => {
    const name = 'Word '.repeat(24).trim() + '.pdf';
    expect(name.length).toBeGreaterThanOrEqual(120);
    const { slug } = deriveSlug(name);
    expect(slug.length).toBeLessThanOrEqual(45);
    expect(slug.endsWith('-')).toBe(false);
    expect(SOURCE_NAME_REGEX.test(slug)).toBe(true);
  });

  it('a hyphen-less segment over 45 is hard-cut at 45', () => {
    expect(deriveSlug('a'.repeat(60) + '.pdf').slug).toBe('a'.repeat(45));
  });

  it('returns an empty slug for reserved or empty results', () => {
    expect(deriveSlug('gamedata.pdf').slug).toBe('');
    expect(deriveSlug('template.pdf').slug).toBe('');
    expect(deriveSlug('★★.pdf').slug).toBe('');
  });
});

describe('displayNameFor and fileStem (#255 S2)', () => {
  it('hint first', () => {
    expect(displayNameFor('cyberpunk-red')).toBe('Cyberpunk RED Core Rulebook');
  });

  it('then the humanised filename', () => {
    expect(displayNameFor('my-homebrew-book', 'My Homebrew Book.md')).toBe('My Homebrew Book');
  });

  it('strips a bidi override from the filename', () => {
    expect(displayNameFor('x', 'a\u202Eb.md')).toBe('ab');
  });

  it('an invisible-only filename falls back to the source name', () => {
    expect(displayNameFor('x', '\u3164\u200B.md')).toBe('x');
  });

  it('nothing known -> fixed fallback', () => {
    expect(displayNameFor(null)).toBe('Unknown Sourcebook');
  });

  it('caps at 80 code points', () => {
    expect(Array.from(displayNameFor('x', 'B'.repeat(200) + '.md')).length).toBe(80);
  });

  it('fileStem ignores .md/.pdf and case', () => {
    expect(fileStem('X.md')).toBe(fileStem('x.PDF'));
  });
});

describe('rowConfirm (#255 S1)', () => {
  const core = (filename: string) => ({ source_name: 'cyberpunk-red', filename });

  it('contained Core match: core on an empty loaded list, replace when Core is imported under another stem', () => {
    const row = pending('Cyberpunk RED Jumpstart Kit.pdf');
    expect(row.slug).toBe('cyberpunk-red');
    expect(row.kind).toBe('contained');
    expect(rowConfirm(row, loaded())).toEqual({ reason: 'core', name: 'cyberpunk-red' });
    expect(rowConfirm(row, loaded([core('CPR Core.md')]))?.reason).toBe('replace');
  });

  it('exact Core match needs nothing on an empty loaded list', () => {
    const row = pending('cyberpunk-red.pdf');
    expect(row.kind).toBe('exact');
    expect(rowConfirm(row, loaded())).toBeNull();
  });

  it('F4: a manual Core choice needs no core box, but still replace', () => {
    const row: PendingRow = { slug: 'cyberpunk-red', fileName: 'Whatever.pdf', kind: null, confirmed: null };
    expect(rowConfirm(row, loaded())).toBeNull();
    expect(rowConfirm(row, loaded([core('CPR Core.md')]))).toEqual({ reason: 'replace', name: 'Cyberpunk RED Core Rulebook' });
  });

  it('a slug equal to an imported name with a different stem -> replace', () => {
    const row: PendingRow = { slug: 'my-book', fileName: 'Other.pdf', kind: null, confirmed: null };
    expect(rowConfirm(row, loaded([{ source_name: 'my-book', filename: 'Book.md' }]))?.reason).toBe('replace');
  });

  it('same stem (Book.pdf vs stored Book.md) -> null', () => {
    const row: PendingRow = { slug: 'my-book', fileName: 'Book.pdf', kind: null, confirmed: null };
    expect(rowConfirm(row, loaded([{ source_name: 'my-book', filename: 'Book.md' }]))).toBeNull();
  });

  it('F5: two imported rows with the name, one same stem and one different -> replace', () => {
    const row: PendingRow = { slug: 'my-book', fileName: 'Book.pdf', kind: null, confirmed: null };
    const list = loaded([{ source_name: 'my-book', filename: 'Book.md' }, { source_name: 'my-book', filename: 'Book v2.md' }]);
    expect(rowConfirm(row, list)?.reason).toBe('replace');
  });

  it('a missing stored filename counts as different (fail-closed)', () => {
    const row: PendingRow = { slug: 'my-book', fileName: 'Book.pdf', kind: null, confirmed: null };
    expect(rowConfirm(row, loaded([{ source_name: 'my-book', filename: null }]))?.reason).toBe('replace');
    expect(rowConfirm(row, loaded([{ source_name: 'my-book' }]))?.reason).toBe('replace');
  });

  it('F5: the optimistic row (filename = staged file name) matches a re-stage of the same file', () => {
    const row: PendingRow = { slug: 'my-book', fileName: 'Book.pdf', kind: null, confirmed: null };
    expect(rowConfirm(row, loaded([{ source_name: 'my-book', filename: 'Book.pdf' }]))).toBeNull();
  });

  it('A2: the first differing-stem row in list order names the replace', () => {
    const row: PendingRow = { slug: 'my-book', fileName: 'My Book New.pdf', kind: null, confirmed: null };
    const list = loaded([
      { source_name: 'my-book', filename: 'My Book New.md' },
      { source_name: 'my-book', filename: 'My Book Second.md' },
      { source_name: 'my-book', filename: 'My Book First.md' },
    ]);
    expect(rowConfirm(row, list)).toEqual({ reason: 'replace', name: 'My Book Second' });
  });

  it('A1: a name over 120 code points compares equal to its server projection', () => {
    const stem = 'Long'.repeat(40); // 160 code points
    const serverFilename = (stem + '.md').slice(0, 120); // what projectFilename returns for it
    const row: PendingRow = { slug: 'long-book', fileName: stem + '.pdf', kind: null, confirmed: null };
    expect(rowConfirm(row, loaded([{ source_name: 'long-book', filename: serverFilename }]))).toBeNull();
  });

  it('A1: an invisible character in the staged name compares equal to the stripped server name', () => {
    const row: PendingRow = { slug: 'my-book', fileName: 'Bo\u200Bok.pdf', kind: null, confirmed: null };
    expect(rowConfirm(row, loaded([{ source_name: 'my-book', filename: 'Book.md' }]))).toBeNull();
  });

  it('list failed: any non-empty slug needs an unverified confirmation', () => {
    expect(rowConfirm(pending('My Homebrew Book.pdf'), failed)).toEqual({ reason: 'unverified', name: 'my-homebrew-book' });
  });
});

describe('uploadBlocked (#255 S1, S1d)', () => {
  it('S1d: an unverified tick does not cover a later replace', () => {
    const row = pending('My Homebrew Book.pdf');
    const ticked: PendingRow = { ...row, confirmed: rowConfirm(row, failed) };
    expect(uploadBlocked([ticked], failed)).toBe(false);
    const later = loaded([{ source_name: 'my-homebrew-book', filename: 'Older Homebrew.md' }]);
    expect(rowConfirm(ticked, later)?.reason).toBe('replace');
    expect(uploadBlocked([ticked], later)).toBe(true);
  });

  it('S1d: a core tick does not cover a later replace', () => {
    const row = pending('Cyberpunk RED Jumpstart Kit.pdf');
    const ticked: PendingRow = { ...row, confirmed: rowConfirm(row, loaded()) };
    expect(uploadBlocked([ticked], loaded())).toBe(false);
    const later = loaded([{ source_name: 'cyberpunk-red', filename: 'CPR Core.md' }]);
    expect(rowConfirm(ticked, later)?.reason).toBe('replace');
    expect(uploadBlocked([ticked], later)).toBe(true);
  });

  it('list loading blocks a hint row', () => {
    expect(uploadBlocked([pending('black-chrome.pdf')], loading)).toBe(true);
  });

  it('list failed blocks an unticked non-empty slug', () => {
    expect(uploadBlocked([pending('My Homebrew Book.pdf')], failed)).toBe(true);
  });

  it('two rows with the same slug block', () => {
    const a: PendingRow = { slug: 'my-book', fileName: 'A.pdf', kind: null, confirmed: null };
    const b: PendingRow = { slug: 'my-book', fileName: 'B.pdf', kind: null, confirmed: null };
    expect(uploadBlocked([a, b], loaded())).toBe(true);
  });

  it("the '__custom' sentinel blocks", () => {
    expect(uploadBlocked([{ slug: '__custom', fileName: 'A.pdf', kind: null, confirmed: null }], loaded())).toBe(true);
  });

  it('a slug failing the regex blocks', () => {
    expect(uploadBlocked([{ slug: 'Bad Slug', fileName: 'A.pdf', kind: null, confirmed: null }], loaded())).toBe(true);
  });

  it('an empty slug blocks', () => {
    expect(uploadBlocked([pending('gamedata.pdf')], loaded())).toBe(true);
  });

  it('one confirmed valid row on a loaded list is not blocked', () => {
    const row = pending('Cyberpunk RED Jumpstart Kit.pdf');
    const ticked: PendingRow = { ...row, confirmed: rowConfirm(row, loaded()) };
    expect(uploadBlocked([ticked], loaded())).toBe(false);
  });
});

describe('rowConfirm stem with a double quote (epic #249 final review)', () => {
  it('a staged `The "Big" Book.pdf` matches its stored `The %22Big%22 Book.md` (no false replace)', () => {
    const row: PendingRow = { slug: 'big-book', fileName: 'The "Big" Book.pdf', kind: null, confirmed: null };
    expect(rowConfirm(row, loaded([{ source_name: 'big-book', filename: 'The %22Big%22 Book.md' }]))).toBeNull();
  });
});
