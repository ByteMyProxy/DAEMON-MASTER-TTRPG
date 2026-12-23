// Issue #477 Phase 1 (plan .omc/02_plans/resolved/issue-477.md): the prerequisite parser. Rows are invented
// `[EXAMPLE]` names plus the structural foundation names a name rule keys on; expected values are literals.
import {
  makeNameResolver,
  parseRequires,
  prereqLabel,
  type NameResolver,
} from './cyberwarePrereqs.js';

const ROWS = [
  { name: 'Cyberarm', foundational: true },
  { name: 'Cyberleg', foundational: true },
  { name: 'Cyberaudio Suite', foundational: true },
  { name: 'Neural Link', foundational: true },
  { name: 'Chipware Socket', chipware_socket: true },
  { name: '[EXAMPLE] Muscle Graft Kit' },
  { name: '[EXAMPLE] Bone and Sinew Weave' },
  { name: '[EXAMPLE] Thing Optic' },
];

/** Counts every resolver call (exact and meaning). */
function counting(inner: NameResolver): NameResolver & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    exact: run => { calls.push(`exact:${run}`); return inner.exact(run); },
    meaning: run => { calls.push(`meaning:${run}`); return inner.meaning(run); },
  };
}

const resolver = () => makeNameResolver(ROWS);

describe('parseRequires: single names and alternatives', () => {
  it('a single foundation is one host, in the catalog spelling', () => {
    expect(parseRequires('Cyberarm', resolver())).toEqual({ hosts: ['Cyberarm'] });
    expect(parseRequires('cyberarm ', resolver())).toEqual({ hosts: ['Cyberarm'] });
  });

  it('"A or B" foundations are alternative hosts', () => {
    expect(parseRequires('Cyberarm or Cyberleg', resolver())).toEqual({ hosts: ['Cyberarm', 'Cyberleg'] });
  });

  it('a parent that is not foundational (Chipware Socket) and a foundation are hosts; a non-parent is a need', () => {
    expect(parseRequires('Chipware Socket', resolver())).toEqual({ hosts: ['Chipware Socket'] });
    expect(parseRequires('Cyberaudio Suite', resolver())).toEqual({ hosts: ['Cyberaudio Suite'] });
    expect(parseRequires('[EXAMPLE] Thing Optic', resolver())).toEqual({ needs: [{ name: '[EXAMPLE] Thing Optic', count: 1 }] });
  });

  it('a single unresolved name keeps the pre-#477 single-host behaviour', () => {
    expect(parseRequires('[EXAMPLE] Lost Frame', resolver())).toEqual({ hosts: ['[EXAMPLE] Lost Frame'] });
  });

  it('an alternative that does not resolve to a foundation makes the text unreadable', () => {
    expect(parseRequires('Cyberarm or [EXAMPLE] Nowhere', resolver())).toEqual({ unreadable: true });
    expect(parseRequires('Cyberarm or Chipware Socket', resolver())).toEqual({ unreadable: true });
  });
});

describe('parseRequires: two of one foundation', () => {
  it.each([['two Cyberarms', 'Cyberarm'], ['Two Cyberlegs', 'Cyberleg'], ['2 Cyberlegs', 'Cyberleg']])('%s: one per side', (text, host) => {
    expect(parseRequires(text, resolver())).toEqual({ hosts: [host], paired: true });
  });

  it.each(['three Cyberarms', 'two [EXAMPLE] Lost Frames', 'two Chipware Sockets'])('%s stays an unknown host', (text) => {
    expect(parseRequires(text, resolver())).toEqual({ hosts: [text] });
  });
});

describe('parseRequires: STAT minimums and other cyberware', () => {
  it('a STAT plus a plural spelling of a row resolves (meaning key on a single piece)', () => {
    expect(parseRequires('BODY 6 and [EXAMPLE] Muscle Graft Kits', resolver())).toEqual({
      stat_min: [{ stat: 'BODY', min: 6 }],
      needs: [{ name: '[EXAMPLE] Muscle Graft Kit', count: 1 }],
    });
  });

  it('a counted name that itself contains "and" stays one name (digit and word counts)', () => {
    const expected = { stat_min: [{ stat: 'BODY', min: 8 }], needs: [{ name: '[EXAMPLE] Bone and Sinew Weave', count: 2 }] };
    expect(parseRequires('BODY 8 and 2 [EXAMPLE] Bone and Sinew Weave', resolver())).toEqual(expected);
    expect(parseRequires('BODY 8 and Two [EXAMPLE] Bone and Sinew Weave', resolver())).toEqual(expected);
  });

  it('fails closed: an unresolved piece, a STAT out of range, a repeated STAT', () => {
    expect(parseRequires('REF 6 and [EXAMPLE] Unknown Thing', resolver())).toEqual({ unreadable: true });
    expect(parseRequires('BODY 21 and [EXAMPLE] Muscle Graft Kit', resolver())).toEqual({ unreadable: true });
    expect(parseRequires('BODY 0 and [EXAMPLE] Muscle Graft Kit', resolver())).toEqual({ unreadable: true });
    expect(parseRequires('BODY 6 and BODY 7', resolver())).toEqual({ unreadable: true });
  });

  it('a lone STAT is a STAT minimum', () => {
    expect(parseRequires('body 6', resolver())).toEqual({ stat_min: [{ stat: 'BODY', min: 6 }] });
  });
});

describe('parseRequires: bounds (CWE-1333)', () => {
  it('13 " and "-joined pieces are unreadable; input over 200 characters gives {}', () => {
    expect(parseRequires(Array(13).fill('a').join(' and '), resolver())).toEqual({ unreadable: true });
    expect(parseRequires('x'.repeat(201), resolver())).toEqual({});
  });

  it.each([
    ['"a and " x33', 'a and '.repeat(33), { unreadable: true }],
    ['BODY + 195 digits', 'BODY ' + '9'.repeat(195), { hosts: ['BODY ' + '9'.repeat(195)] }],
    ['" or " run', 'a or '.repeat(40), { unreadable: true }],
    ['12 unresolvable pieces', Array(12).fill('[EXAMPLE] zz').join(' and '), { unreadable: true }],
  ])('adversarial %s is bounded in time and resolver calls', (_label, text, expected) => {
    expect(text.length).toBeLessThanOrEqual(200);
    const r = counting(resolver());
    const t0 = performance.now();
    const out = parseRequires(text, r);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(out).toEqual(expected);
    expect(r.calls.length).toBeLessThanOrEqual(78);
  });

  it('a resolver that resolves only single pieces cannot drive more than 78 calls', () => {
    const single = makeNameResolver(Array.from({ length: 12 }, (_, i) => ({ name: `p${i}` })));
    const r = counting(single);
    const text = Array.from({ length: 12 }, (_, i) => `p${i}`).join(' and ');
    expect(parseRequires(text, r)).toEqual({ unreadable: true });
    expect(r.calls.length).toBeLessThanOrEqual(78);
  });

  it('(R-S2) the length is re-checked after NFKC: 60 x U+FDFA is unreadable', () => {
    const text = 'ﷺ'.repeat(60);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.normalize('NFKC').length).toBeGreaterThan(200);
    expect(parseRequires(text, resolver())).toEqual({ unreadable: true });
  });
});

describe('parseRequires: name matching cannot be steered (R-S3, R-A5)', () => {
  it('"Cyberarm or Cyberleg" never resolves to a row named like both', () => {
    const r = makeNameResolver([...ROWS, { name: '[EXAMPLE] Cyberarm Cyberleg', foundational: true }]);
    expect(parseRequires('Cyberarm or Cyberleg', r)).toEqual({ hosts: ['Cyberarm', 'Cyberleg'] });
  });

  it('a STAT piece never joins a row name that contains it', () => {
    const withKit = makeNameResolver([...ROWS, { name: '[EXAMPLE] BODY 2 Kit' }, { name: '[EXAMPLE] Kit' }]);
    expect(parseRequires('BODY 2 and [EXAMPLE] Kit', withKit)).toEqual({
      stat_min: [{ stat: 'BODY', min: 2 }], needs: [{ name: '[EXAMPLE] Kit', count: 1 }],
    });
    const withoutKit = makeNameResolver([...ROWS, { name: '[EXAMPLE] BODY 2 Kit' }]);
    expect(parseRequires('BODY 2 and [EXAMPLE] Kit', withoutKit)).toEqual({ unreadable: true });
  });

  it('a whole text that matches only by meaning key goes through the single-piece path, not step 2', () => {
    const r = counting(resolver());
    expect(parseRequires('[EXAMPLE] Muscle Graft Kits', r)).toEqual({ needs: [{ name: '[EXAMPLE] Muscle Graft Kit', count: 1 }] });
    expect(r.calls[0]).toBe('exact:[EXAMPLE] Muscle Graft Kits');
    expect(r.calls).toContain('meaning:[EXAMPLE] Muscle Graft Kits');
  });

  it('a rejoined run meaning-matches only a row with the same " and " count', () => {
    // "Kits and Weave" (one " and ") must not meaning-match a row with no " and ".
    const r = makeNameResolver([{ name: '[EXAMPLE] Kit Weave' }]);
    expect(parseRequires('BODY 4 and [EXAMPLE] Kits and Weave', r)).toEqual({ unreadable: true });
  });

  it('(R-A5) a rejoined run never crosses a removed STAT piece', () => {
    const r = makeNameResolver([...ROWS, { name: '[EXAMPLE] Plate and BODY 6 Rig' }, { name: '[EXAMPLE] Plate' }]);
    expect(parseRequires('[EXAMPLE] Plate and BODY 6 and Rig', r)).toEqual({ unreadable: true });
  });

  it('rows named __proto__ and constructor are plain names (Map-backed); Object.prototype is unchanged', () => {
    const r = makeNameResolver([{ name: '__proto__', foundational: true }, { name: 'constructor' }]);
    expect(parseRequires('__proto__', r)).toEqual({ hosts: ['__proto__'] });
    expect(parseRequires('constructor', r)).toEqual({ needs: [{ name: 'constructor', count: 1 }] });
    expect(parseRequires('toString', r)).toEqual({ hosts: ['toString'] });
    expect(parseRequires('BODY 6 and hasOwnProperty', r)).toEqual({ unreadable: true });
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(({} as Record<string, unknown>).foundational).toBeUndefined();
  });
});

describe('prereqLabel', () => {
  it('hosts only', () => {
    expect(prereqLabel({ hosts: ['Cyberarm', 'Cyberleg'] })).toBe('Cyberarm or Cyberleg');
  });

  it('a STAT plus needs with a count', () => {
    expect(prereqLabel({ stat_min: [{ stat: 'BODY', min: 8 }], needs: [{ name: '[EXAMPLE] Muscle Graft Kit', count: 2 }] }))
      .toBe('BODY 8, 2x [EXAMPLE] Muscle Graft Kit');
  });

  it('unreadable rules', () => {
    expect(prereqLabel({ requires_unreadable: true, hosts: ['Cyberarm'] })).toBe('requirements unreadable');
    expect(prereqLabel({ unreadable: true })).toBe('requirements unreadable');
  });

  it('is capped at 200 characters', () => {
    expect(prereqLabel({ hosts: ['x'.repeat(150), 'y'.repeat(150)] }).length).toBe(200);
  });
});
