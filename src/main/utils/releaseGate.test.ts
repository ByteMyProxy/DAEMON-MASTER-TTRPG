// #311 Phase 1: the pure release-gate rules (scripts/release-gate.ts). Expected values come from the issue, the
// owner decisions (baseline counts 2026-11-28) and the approved plan, never from running the code.
import { createHash } from 'crypto';
import fs from 'fs';
import { fileURLToPath } from 'url';
import {
  askableParams, ASKABLE_WHERE, KEPT_MISMATCH_WHERE, keptMismatchParams,
} from '../services/recovery/llmAssist/eligibility.js';
import { cliEnv, cliSettings } from '../services/llm/LLMClient.js';
import { CATALOG_CATEGORIES, type CatalogCategory } from '../../shared/types/gamedata.js';
import { GAME_DATA_ERROR_MESSAGE, OUTAGE_ERROR, OUTAGE_KEPT_MESSAGE } from './expansionMetadata.js';
import {
  backupPaths, classifyAskable, CLI_ENV_NAMES, CLI_PROBE_PROMPT, cliOutage, correctionsDiffer, distHash, droppedRows,
  dumpAllowed, evaluateRun, guardMessage, otherBookIds, parseAllowlist, parseManifest, parseTargets, probeSettings, staleRegressions,
  validateCorrectionsDump, type EvaluateInput, type TableColumn,
} from '../../../scripts/release-gate.js';
import { SYN_ECONOMY, SYN_HAZARDS, SYN_ITEM_REPAIR, SYN_MEDICAL, SYN_NET_ARCHITECTURE, SYN_RANGE_TABLE, SYN_SPECIAL_MOVES, SYN_ENCOUNTERS, SYN_ROLE_ABILITIES, SYN_STAT_BLOCKS, SYN_ROLE_TEMPLATES } from '../../shared/data/__fixtures__/syntheticCatalog.js';

const repoFile = (rel: string): string => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
const readJson = (rel: string): unknown => JSON.parse(fs.readFileSync(repoFile(rel), 'utf-8'));
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

// One valid row per category: the template fixtures (schema examples) plus hand-made lifepath and situational rows.
function goodRow(cat: CatalogCategory): Record<string, unknown> {
  if (cat === 'situational-modifiers') return { name: '[EXAMPLE] Thick Fog', value: -2 }; // #468: no template file
  if (cat === 'role-templates') return { ...SYN_ROLE_TEMPLATES[0] }; // #484: no template file
  if (cat === 'net-architecture') return { ...SYN_NET_ARCHITECTURE[0] }; // #573: no template file
  if (cat === 'item-repair') return { ...SYN_ITEM_REPAIR[0] }; // #495: no template file
  if (cat === 'medical-services') return { ...SYN_MEDICAL[0] }; // #556: no template file
  if (cat === 'range-table') return { ...SYN_RANGE_TABLE[0] }; // #519: no template file
  if (cat === 'special-moves') return { ...SYN_SPECIAL_MOVES[0] }; // #527: likewise
  if (cat === 'economy') return { ...SYN_ECONOMY[0] }; // #616: likewise
  if (cat === 'encounters') return { ...SYN_ENCOUNTERS[0] }; // #637: likewise
  if (cat === 'role-abilities') return { ...SYN_ROLE_ABILITIES[0] }; // #502: likewise
  if (cat === 'npc-stat-blocks') return { ...SYN_STAT_BLOCKS[0] }; // #634: likewise
  if (cat === 'hazards') return { ...SYN_HAZARDS[0] }; // #537: likewise
  if (cat === 'lifepath') {
    return { table: 'cultural_origins', table_label: 'Cultural Origins', die: 10, roll_min: 1, roll_max: 1, result: 'North American' };
  }
  const rows = readJson(`src/shared/data/templates/${cat}.json`) as Record<string, unknown>[];
  return { ...rows[0] };
}

function goodRows(): Record<CatalogCategory, unknown[]> {
  const out = {} as Record<CatalogCategory, unknown[]>;
  for (const c of CATALOG_CATEGORIES) out[c] = [goodRow(c)];
  return out;
}

function goodMetadata(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const c of CATALOG_CATEGORIES) out[c] = { status: 'success', count: 1, failed_chunks: 0, table_only_count: 0 };
  return out;
}

function goodInput(): EvaluateInput {
  const targets = {} as Record<CatalogCategory, number>;
  for (const c of CATALOG_CATEGORIES) targets[c] = 1;
  return {
    status: 'ready',
    gameDataStatus: 'extraction_complete',
    stageActive: false,
    metadata: goodMetadata(),
    rows: goodRows(),
    regions: [
      { page: 10, class: 'table', outcome: 'table_high' },
      { page: 11, class: 'composite', outcome: 'table_llm' },
      { page: 12, class: 'unknown', outcome: 'skipped_duplicate' },
      { page: 13, class: 'map', outcome: 'lines_low' },
    ],
    recovery: { recovery: 'ok', compose: 'ok', current: true, partial_reasons: [] },
    regionBaseline: 4,
    pending: { askable: 0, unapplied: 0, neverAskable: [], hashMismatch: [], capExhausted: false, timedOut: false, cliUnavailable: false },
    cliProbeAfter: true,
    targets,
    allowlist: [],
  };
}

describe('release gate: tracked inputs', () => {
  it('targets.json parses to the owner baseline counts', () => {
    expect(parseTargets(readJson('scripts/release-gate/targets.json'))).toEqual({
      weapons: 29, armor: 9, cyberware: 96, gear: 56, fashion: 90, programs: 39, vehicles: 14, skills: 66,
      'critical-injuries': 22, ammunition: 13, 'weapon-attachments': 8, lifepath: 522, 'situational-modifiers': 10, 'role-templates': 20, 'net-architecture': 74, 'item-repair': 11, 'medical-services': 12, 'range-table': 10, 'special-moves': 6, economy: 85, hazards: 16, 'npc-stat-blocks': 10, encounters: 55, 'role-abilities': 17,
    });
  });

  it('targets without situational-modifiers throw (#468)', () => {
    const t = readJson('scripts/release-gate/targets.json') as { targets: Record<string, number> };
    delete t.targets['situational-modifiers'];
    expect(() => parseTargets(t)).toThrow('every catalog category');
  });

  it('targets with a missing category throw', () => {
    const t = readJson('scripts/release-gate/targets.json') as { targets: Record<string, number> };
    delete t.targets.lifepath;
    expect(() => parseTargets(t)).toThrow();
  });

  it('targets with a negative or fractional count throw', () => {
    const t = readJson('scripts/release-gate/targets.json') as { targets: Record<string, number> };
    expect(() => parseTargets({ ...t, targets: { ...t.targets, weapons: -1 } })).toThrow();
    expect(() => parseTargets({ ...t, targets: { ...t.targets, weapons: 1.5 } })).toThrow();
    expect(() => parseTargets({ ...t, targets: { ...t.targets, extra: 1 } })).toThrow();
  });

  it('allowlist.json holds exactly the owner-approved pages (2026-11-29)', () => {
    const pages = parseAllowlist(readJson('scripts/release-gate/allowlist.json')).map((e) => e.page);
    expect(pages).toEqual([43, 55, 59, 67, 79, 342, 371]);
  });

  it('otherBookIds lists every valid non-Core id and never the Core slug', () => {
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    const core = '33333333-3333-4333-8333-333333333333';
    expect(otherBookIds([
      { id: a, source_name: 'black-chrome' }, { id: core, source_name: 'cyberpunk-red' },
      { id: 'not-a-uuid', source_name: 'x' }, null, { id: b, source_name: 'night-city-2045' },
    ], 'cyberpunk-red')).toEqual([a, b]);
    expect(otherBookIds(undefined, 'cyberpunk-red')).toEqual([]);
  });

  it('allowlist entries need a positive page and a reason', () => {
    expect(parseAllowlist([{ page: 95, reason: 'art table' }])).toEqual([{ page: 95, reason: 'art table' }]);
    expect(() => parseAllowlist([{ page: 0, reason: 'x' }])).toThrow();
    expect(() => parseAllowlist([{ page: 95, reason: '' }])).toThrow();
    expect(() => parseAllowlist({})).toThrow();
  });
});

describe('release gate: shared askable predicate', () => {
  it('askable placeholder count equals the params length', () => {
    expect((ASKABLE_WHERE.match(/\?/g) ?? []).length).toBe(askableParams(1, 'm').length);
  });

  const line = (text: string, y: number): unknown[] => [0, 0, 0, 100, y, 300, y + 10, text, null];
  const bbox = JSON.stringify([0, 0, 1000, 1000]);

  it('a 1-line region is never askable; a 2-line one is', () => {
    const out = classifyAskable([
      { id: 'a', page: 7, lines_json: JSON.stringify([line('only', 10)]), bbox_json: bbox },
      { id: 'b', page: 8, lines_json: JSON.stringify([line('one', 10), line('two', 30)]), bbox_json: bbox },
    ]);
    expect(out.askable).toBe(1);
    expect(out.neverAskable).toEqual([{ page: 7 }]);
  });

  it('#397 S3: a split line counts once (S1 alone never askable; S1 + a second line askable)', () => {
    const ch = (c: string, x0: number, x1: number): unknown[] => [c, x0, x1, 0, 100, 0];
    const s1 = [0, 0, 0, 100, 200, 840, 300, 'Zed 12 34',
      [ch('Z', 100, 160), ch('e', 160, 220), ch('d', 220, 280), ch('1', 600, 650), ch('2', 650, 700), ch('3', 740, 790), ch('4', 790, 840)]];
    const out = classifyAskable([
      { id: 'a', page: 7, lines_json: JSON.stringify([s1]), bbox_json: JSON.stringify([0, 0, 2000, 1000]) },
      { id: 'b', page: 8, lines_json: JSON.stringify([s1, line('Foo', 400)]), bbox_json: JSON.stringify([0, 0, 2000, 1000]) },
    ]);
    expect(out).toEqual({ askable: 1, neverAskable: [{ page: 7 }] });
  });

  it('an unparsable lines_json row is never askable', () => {
    const out = classifyAskable([{ id: 'a', page: 9, lines_json: '{not json', bbox_json: bbox }]);
    expect(out).toEqual({ askable: 0, neverAskable: [{ page: 9 }] });
  });
});

describe('release gate: loader drops', () => {
  it('valid rows are all kept', () => {
    for (const c of CATALOG_CATEGORIES) expect(droppedRows(c, [goodRow(c)])).toEqual({ kept: 1, dropped: 0 });
  });

  it('a negative weapon cost is dropped', () => {
    expect(droppedRows('weapons', [goodRow('weapons'), { ...goodRow('weapons'), name: 'B', cost: -5 }])).toEqual({ kept: 1, dropped: 1 });
  });

  it('a nameless weapon is dropped', () => {
    const { name: _n, ...nameless } = goodRow('weapons');
    expect(droppedRows('weapons', [nameless])).toEqual({ kept: 0, dropped: 1 });
  });

  it('a null lifepath row is dropped', () => {
    expect(droppedRows('lifepath', [goodRow('lifepath'), null])).toEqual({ kept: 1, dropped: 1 });
  });

  it('a critical injury with roll 13 is dropped', () => {
    expect(droppedRows('critical-injuries', [{ ...goodRow('critical-injuries'), roll: 13 }])).toEqual({ kept: 0, dropped: 1 });
  });

  it('two case-folded equal skills drop one', () => {
    const s = goodRow('skills');
    expect(droppedRows('skills', [s, { ...s, name: String(s.name).toUpperCase() }])).toEqual({ kept: 1, dropped: 1 });
  });
});

describe('release gate: CLI probe', () => {
  it('the probe prompt has no @ and does not start with /', () => {
    expect(CLI_PROBE_PROMPT).toBe('Reply with the single word OK.');
    expect(CLI_PROBE_PROMPT.includes('@')).toBe(false);
    expect(CLI_PROBE_PROMPT.startsWith('/')).toBe(false);
  });

  it('the env allowlist equals the app CLI env allowlist', () => {
    const saved: Record<string, string | undefined> = {};
    const names = ['PATH', 'HOME', 'USER', 'LANG', 'TZ', 'NODE_EXTRA_CA_CERTS', 'ADMIN_TOKEN', 'CHROMADB_TOKEN'];
    for (const n of names) { saved[n] = process.env[n]; process.env[n] = 'x'; }
    try {
      expect([...CLI_ENV_NAMES].sort()).toEqual(Object.keys(cliEnv()).sort());
      // The probe passes these values as `env -i NAME=value` argv (visible in ps): never a secret-looking name.
      for (const n of CLI_ENV_NAMES) expect(n).not.toMatch(/TOKEN|KEY|SECRET|PASS/);
    } finally {
      for (const n of names) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
    }
  });

  it('the probe settings equal the app settings for DATA_DIR=/app/data', () => {
    const saved = process.env.DATA_DIR;
    process.env.DATA_DIR = '/app/data';
    try {
      expect(probeSettings('/app/data')).toBe(cliSettings());
    } finally {
      if (saved === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = saved;
    }
  });
});

describe('release gate: backup manifest and corrections', () => {
  const ts = '20261129T120000Z';
  const columns: TableColumn[] = [
    { name: 'id', notnull: 0, dflt_value: null, pk: 1 },
    { name: 'sourcebook_slug', notnull: 1, dflt_value: null, pk: 0 },
    { name: 'category', notnull: 1, dflt_value: null, pk: 0 },
    { name: 'item_name', notnull: 1, dflt_value: null, pk: 0 },
    { name: 'field', notnull: 1, dflt_value: null, pk: 0 },
    { name: 'old_value', notnull: 1, dflt_value: null, pk: 0 },
    { name: 'new_value', notnull: 1, dflt_value: null, pk: 0 },
    { name: 'source', notnull: 1, dflt_value: null, pk: 0 },
    { name: 'approved_at', notnull: 1, dflt_value: null, pk: 0 },
    { name: 'applied_at', notnull: 0, dflt_value: null, pk: 0 },
    { name: 'stale', notnull: 1, dflt_value: '0', pk: 0 },
    { name: 'stale_reason', notnull: 0, dflt_value: null, pk: 0 },
    { name: 'correction_type', notnull: 1, dflt_value: "'field_patch'", pk: 0 },
    { name: 'item_json', notnull: 0, dflt_value: null, pk: 0 },
  ];
  const row = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id, sourcebook_slug: 'cyberpunk-red', category: 'weapons', item_name: 'Pistol', field: 'cost', old_value: '50',
    new_value: '100', source: 'admin', approved_at: '2026-11-01T00:00:00Z', applied_at: '2026-11-02T00:00:00Z',
    stale: 0, stale_reason: null, correction_type: 'field_patch', item_json: null, ...extra,
  });
  const dumpOf = (rows: unknown[], ids = ['c1', 'c2']): { bytes: Buffer; manifest: { ts: string; ids: string[]; sha256: string } } => {
    const bytes = Buffer.from(JSON.stringify(rows));
    return { bytes, manifest: { ts, ids, sha256: sha(bytes) } };
  };

  it('backupPaths rebuilds every path from ts and constants', () => {
    expect(backupPaths(ts)).toEqual({
      db: `/app/data/database.sqlite.bak-311-${ts}`,
      expansions: `/app/data/expansions.bak-311-${ts}.tgz`,
      corrections: `/app/data/corrections-cyberpunk-red.bak-311-${ts}.json`,
      hostDump: `.omc/state/batch-review/issue-311-corrections-${ts}.json`,
    });
    expect(() => backupPaths('../x')).toThrow();
  });

  it('parseManifest accepts the exact shape', () => {
    const m = { ts, ids: ['c1'], sha256: 'a'.repeat(64) };
    expect(parseManifest(m)).toEqual(m);
  });

  it('parseManifest rejects a ts of ../x, a path-bearing extra key and a non-hex sha', () => {
    expect(() => parseManifest({ ts: '../x', ids: ['c1'], sha256: 'a'.repeat(64) })).toThrow();
    expect(() => parseManifest({ ts, ids: ['c1'], sha256: 'a'.repeat(64), path: '/etc/passwd' })).toThrow();
    expect(() => parseManifest({ ts, ids: ['c1'], sha256: 'g'.repeat(64) })).toThrow();
    expect(() => parseManifest({ ts, ids: ['c1'], sha256: 'A'.repeat(64) })).toThrow();
    expect(() => parseManifest({ ts, ids: ['c1', 'c1'], sha256: 'a'.repeat(64) })).toThrow();
  });

  it('a valid dump passes', () => {
    const { bytes, manifest } = dumpOf([row('c1'), row('c2')]);
    expect(validateCorrectionsDump(bytes, manifest, columns)).toHaveLength(2);
  });

  it('a dump with an extra id is rejected', () => {
    const { bytes, manifest } = dumpOf([row('c1'), row('c2'), row('c3')]);
    expect(() => validateCorrectionsDump(bytes, manifest, columns)).toThrow();
  });

  it('a dump with a wrong slug is rejected', () => {
    const { bytes, manifest } = dumpOf([row('c1'), row('c2', { sourcebook_slug: 'black-chrome' })]);
    expect(() => validateCorrectionsDump(bytes, manifest, columns)).toThrow();
  });

  it('a dump with an object value is rejected', () => {
    const { bytes, manifest } = dumpOf([row('c1'), row('c2', { item_json: { a: 1 } })]);
    expect(() => validateCorrectionsDump(bytes, manifest, columns)).toThrow();
  });

  it('a dump with an unknown key is rejected', () => {
    const { bytes, manifest } = dumpOf([row('c1'), row('c2', { evil: 'x' })]);
    expect(() => validateCorrectionsDump(bytes, manifest, columns)).toThrow();
  });

  it('a dump missing a NOT NULL column is rejected', () => {
    const r = row('c2');
    delete r.field;
    const { bytes, manifest } = dumpOf([row('c1'), r]);
    expect(() => validateCorrectionsDump(bytes, manifest, columns)).toThrow();
  });

  it('a dump with a bad sha is rejected', () => {
    const { bytes, manifest } = dumpOf([row('c1'), row('c2')]);
    const tampered = Buffer.from(bytes);
    tampered[tampered.length - 2] ^= 1;
    expect(() => validateCorrectionsDump(tampered, manifest, columns)).toThrow();
  });

  it('correctionsDiffer ignores applied_at, stale and stale_reason', () => {
    const d = correctionsDiffer([row('c1', { applied_at: null, stale: 1, stale_reason: 'gone' })], [row('c1')]);
    expect(d).toEqual({ missingLive: [], extraLive: [], changed: [] });
  });

  it('correctionsDiffer reports extra, missing and changed ids', () => {
    expect(correctionsDiffer([row('c1'), row('c9')], [row('c1')]).extraLive).toEqual(['c9']);
    expect(correctionsDiffer([row('c1')], [row('c1'), row('c2')]).missingLive).toEqual(['c2']);
    expect(correctionsDiffer([row('c1', { item_json: '{"a":2}' })], [row('c1', { item_json: '{"a":1}' })]).changed).toEqual(['c1']);
    expect(correctionsDiffer([row('c1', { correction_type: 'item_upsert' })], [row('c1')]).changed).toEqual(['c1']);
    const oneSided = row('c1');
    delete oneSided.item_json;
    expect(correctionsDiffer([oneSided], [row('c1')]).changed).toEqual(['c1']);
  });

  it('staleRegressions returns only 0 -> 1 ids', () => {
    const dump = [row('a', { stale: 0 }), row('b', { stale: 1 }), row('c', { stale: 0 })];
    const live = [row('a', { stale: 1 }), row('b', { stale: 1 }), row('c', { stale: 0 })];
    expect(staleRegressions(dump, live)).toEqual(['a']);
  });

  it('guardMessage: missing ids give the restore text, never dump-corrections', () => {
    const msg = guardMessage({ missingLive: ['c1'], extraLive: ['c9'], changed: [] });
    expect(msg).toBe('Core corrections missing; run `release-gate.ts restore-corrections`');
    expect(msg!.includes('dump-corrections')).toBe(false);
  });

  it('guardMessage: extra-only and changed-only give the dump text; no diff gives null', () => {
    const dumpText = 'Core corrections changed since the gate backup; run `release-gate.ts dump-corrections`, then retry';
    expect(guardMessage({ missingLive: [], extraLive: ['c9'], changed: [] })).toBe(dumpText);
    expect(guardMessage({ missingLive: [], extraLive: [], changed: ['c1'] })).toBe(dumpText);
    expect(guardMessage({ missingLive: [], extraLive: [], changed: [] })).toBeNull();
  });

  it('dumpAllowed refuses to shrink unless allowShrink', () => {
    expect(dumpAllowed(['c1', 'c2'], ['c1'], false)).toBe(false);
    expect(dumpAllowed(['c1', 'c2'], ['c1'], true)).toBe(true);
    expect(dumpAllowed(['c1'], ['c1', 'c2'], false)).toBe(true);
  });
});

describe('release gate: distHash', () => {
  const a = { path: 'main/a.js', bytes: Buffer.from('aaa') };
  const b = { path: 'shared/b.js', bytes: Buffer.from('bbb') };

  it('is equal for the same files in two orders', () => {
    expect(distHash([a, b])).toBe(distHash([b, a]));
  });

  it('differs for a renamed file or one changed byte', () => {
    expect(distHash([a, { ...b, path: 'shared/c.js' }])).not.toBe(distHash([a, b]));
    expect(distHash([a, { ...b, bytes: Buffer.from('bbc') }])).not.toBe(distHash([a, b]));
  });
});

describe('release gate: CLI outage signature', () => {
  function outageA(): Record<string, Record<string, unknown>> {
    const m: Record<string, Record<string, unknown>> = {};
    for (const c of CATALOG_CATEGORIES) {
      m[c] = { status: 'failed', count: 0, failed_chunks: 5, error: 'LLM extraction failed for 5 of 5 chunks' };
    }
    // fashion is table-only (no LLM call); its count matches the one fixture row, as a real table-only pass would
    m.fashion = { status: 'success', count: 1, table_only_count: 1, failed_chunks: 0 };
    return m;
  }

  it('(a) all LLM categories 5 of 5 failed + fashion table-only success -> outage, inconclusive(cli)', () => {
    expect(cliOutage(outageA())).toBe(true);
    const r = evaluateRun({ ...goodInput(), metadata: outageA() });
    expect(r.verdict).toBe('inconclusive');
    expect(r.reason).toBe('cli');
  });

  it('(a) one category 2 of 5 -> not an outage, and the run fails', () => {
    const m = goodMetadata();
    m.weapons = { status: 'failed', count: 0, failed_chunks: 2, error: 'LLM extraction failed for 2 of 5 chunks' };
    expect(cliOutage(m)).toBe(false);
    expect(evaluateRun({ ...goodInput(), metadata: m }).verdict).toBe('fail');
  });

  it('(a) a success category with LLM rows -> not an outage', () => {
    const m = outageA();
    m.fashion = { status: 'success', count: 90, table_only_count: 0, failed_chunks: 0 };
    expect(cliOutage(m)).toBe(false);
  });

  function outageB(count: number): Record<string, Record<string, unknown>> {
    const m = goodMetadata();
    m.weapons = { status: 'success', count, table_only_count: 10, failed_chunks: 3 };
    return m;
  }

  it('(b) failed chunks with only table rows left -> outage, inconclusive(cli)', () => {
    expect(cliOutage(outageB(10))).toBe(true);
    const r = evaluateRun({ ...goodInput(), metadata: outageB(10) });
    expect(r.verdict).toBe('inconclusive');
    expect(r.reason).toBe('cli');
  });

  it('(b) a schema-dropped table row (count 9 of 10) is still an outage', () => {
    expect(cliOutage(outageB(9))).toBe(true);
  });

  it('(b) LLM rows kept (count 11 of 10) -> not an outage, and the run fails', () => {
    expect(cliOutage(outageB(11))).toBe(false);
    expect(evaluateRun({ ...goodInput(), metadata: outageB(11) }).verdict).toBe('fail');
  });

  it('a clean run is not an outage', () => {
    expect(cliOutage(goodMetadata())).toBe(false);
  });

  it('cliProbeAfter false: a failure in a category whose chunks failed -> inconclusive(cli)', () => {
    const input = goodInput();
    input.metadata!.weapons = { ...input.metadata!.weapons, status: 'suspicious', failed_chunks: 2 };
    const r = evaluateRun({ ...input, cliProbeAfter: false });
    expect(r.verdict).toBe('inconclusive');
    expect(r.reason).toBe('cli');
  });

  // Epic #249 audit run-2: a CLI signal never masks a failure the CLI cannot cause (a wrong count in a category whose
  // LLM calls all succeeded), so it can never keep a broken extractor from resetting the consecutive-pass counter.
  it('cliProbeAfter false: a failure in a category with no failed chunks -> fail', () => {
    const input = goodInput();
    input.metadata!.weapons.status = 'suspicious';
    expect(evaluateRun({ ...input, cliProbeAfter: false }).verdict).toBe('fail');
  });

  it('outage signature (b) on weapons plus a cyberware count 97 vs 96 -> fail, not inconclusive', () => {
    const input = goodInput();
    input.metadata = outageB(10);
    input.targets = { ...input.targets, cyberware: input.rows.cyberware.length - 1 };
    const r = evaluateRun(input);
    expect(r.verdict).toBe('fail');
    expect(r.notes).toContain('a CLI signal was present, but some failures lie outside the categories it explains');
  });

  it('an outage category over its target is never excused (an outage cannot add rows) -> fail', () => {
    const input = goodInput();
    input.metadata!.cyberware = { ...input.metadata!.cyberware, failed_chunks: 1 };
    input.targets = { ...input.targets, cyberware: input.rows.cyberware.length - 1 };
    expect(evaluateRun({ ...input, cliProbeAfter: false }).verdict).toBe('fail');
  });

  it('an unrebuilt image table under a failed probe alone -> fail; with the queue reporting the CLI unavailable -> inconclusive', () => {
    const input = goodInput();
    input.regions = [...input.regions, { page: 43, class: 'table', outcome: 'lines_low' }];
    expect(evaluateRun({ ...input, cliProbeAfter: false }).verdict).toBe('fail');
    const r = evaluateRun({ ...input, pending: { ...input.pending, cliUnavailable: true } });
    expect(r.verdict).toBe('inconclusive');
    expect(r.reason).toBe('cli');
  });

  it('cliUnavailable plus a recovery failure -> fail', () => {
    const input = goodInput();
    input.recovery = { ...input.recovery, compose: 'fallback' };
    expect(evaluateRun({ ...input, pending: { ...input.pending, cliUnavailable: true } }).verdict).toBe('fail');
  });
});

describe('release gate: evaluateRun', () => {
  it('an all-good input passes', () => {
    const r = evaluateRun(goodInput());
    expect(r.failures).toEqual([]);
    expect(r.verdict).toBe('pass');
  });

  it('a suspicious category fails', () => {
    const input = goodInput();
    input.metadata!.armor = { ...input.metadata!.armor, status: 'suspicious', suspicious_reason: 'x' };
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it('failed_chunks 2 fails', () => {
    const input = goodInput();
    input.metadata!.gear.failed_chunks = 2;
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it('carried_from_snapshot fails', () => {
    const input = goodInput();
    input.metadata!.gear.carried_from_snapshot = true;
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it('count_corrected_from 97 fails', () => {
    const input = goodInput();
    input.metadata!.cyberware.count_corrected_from = 97;
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it('a row that is not ready, not extraction_complete or still staged fails', () => {
    expect(evaluateRun({ ...goodInput(), status: 'vectorizing' }).verdict).toBe('fail');
    expect(evaluateRun({ ...goodInput(), gameDataStatus: 'extraction_failed' }).verdict).toBe('fail');
    expect(evaluateRun({ ...goodInput(), stageActive: true }).verdict).toBe('fail');
  });

  it('a metadata count unequal to the row count fails', () => {
    const input = goodInput();
    input.metadata!.weapons.count = 2;
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it('a dropped row fails', () => {
    const input = goodInput();
    input.rows.weapons = [goodRow('weapons'), { ...goodRow('weapons'), name: 'Bad', cost: -5 }];
    input.metadata!.weapons.count = 2;
    input.targets.weapons = 1;
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it('count 95 vs target 96 fails', () => {
    const input = goodInput();
    input.targets.cyberware = 96;
    input.rows.cyberware = Array.from({ length: 95 }, (_, i) => ({ ...goodRow('cyberware'), name: `Ware ${i}` }));
    input.metadata!.cyberware.count = 95;
    const r = evaluateRun(input);
    expect(r.verdict).toBe('fail');
  });

  it('lines_low table on p.95 fails, passes allowlisted, passes as table_llm', () => {
    const input = goodInput();
    input.regions = [...input.regions, { page: 95, class: 'table', outcome: 'lines_low' }];
    input.regionBaseline = 5;
    expect(evaluateRun(input).verdict).toBe('fail');
    expect(evaluateRun({ ...input, allowlist: [{ page: 95, reason: 'art' }] }).verdict).toBe('pass');
    const llm = { ...input, regions: [...goodInput().regions, { page: 95, class: 'table', outcome: 'table_llm' }] };
    expect(evaluateRun(llm).verdict).toBe('pass');
  });

  it('lines_low unknown fails', () => {
    const input = goodInput();
    input.regions = [...input.regions, { page: 40, class: 'unknown', outcome: 'lines_low' }];
    input.regionBaseline = 5;
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it('#397 A8a: a kept-hash mismatch is a note, never a failure (its image-rule failure is not counted twice)', () => {
    const input = goodInput();
    input.regions = [...input.regions, { page: 59, class: 'table', outcome: 'lines_low' }];
    input.regionBaseline = 5;
    const base = evaluateRun(input);
    const v = evaluateRun({ ...input, pending: { ...input.pending, hashMismatch: [{ page: 59 }] } });
    expect(v.notes).toContain('kept-hash mismatch region(s) on page(s) 59 (never asked, #332 A11)');
    expect(v.verdict).toBe(base.verdict);
    expect(v.failures).toEqual(base.failures);
    expect(base.notes.some((n) => n.startsWith('kept-hash mismatch'))).toBe(false);
    const allowed = evaluateRun({ ...input, allowlist: [{ page: 59, reason: 'lifepath' }], pending: { ...input.pending, hashMismatch: [{ page: 59 }] } });
    expect(allowed.verdict).toBe('pass');
    expect(allowed.notes).toContain('kept-hash mismatch region(s) on page(s) 59 (never asked, #332 A11)');
  });

  it('#397: KEPT_MISMATCH_WHERE placeholder count equals the params length', () => {
    expect((KEPT_MISMATCH_WHERE.match(/\?/g) ?? []).length).toBe(keptMismatchParams().length);
  });

  it('an unknown region with no text layer is listed, not failed; a table with no text still fails', () => {
    const input = goodInput();
    input.regions = [...input.regions, { page: 1, class: 'unknown', outcome: 'no_text' }, { page: 458, class: 'unknown', outcome: 'no_text' }];
    input.regionBaseline = 5;
    const v = evaluateRun(input);
    expect(v.verdict).toBe('pass');
    expect(v.notes).toContain('2 unknown region(s) with no text layer on page(s) 1, 458');
    input.regions = [...input.regions, { page: 60, class: 'table', outcome: 'no_text' }];
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it('an unknown no-text region rebuilt by OCR (text_ocr) is listed, not failed; a table outcome text_ocr still fails', () => {
    const input = goodInput();
    input.regions = [...input.regions, { page: 427, class: 'unknown', outcome: 'text_ocr' }];
    input.regionBaseline = 5;
    const v = evaluateRun(input);
    expect(v.verdict).toBe('pass');
    expect(v.notes).toContain('1 unknown region(s) with OCR text on page(s) 427');
    input.regions = [...input.regions, { page: 60, class: 'table', outcome: 'text_ocr' }];
    expect(evaluateRun(input).verdict).toBe('fail');
  });

  it("recovery 'not_run', compose 'fallback' and current false fail", () => {
    const base = goodInput();
    expect(evaluateRun({ ...base, recovery: { ...base.recovery, recovery: 'not_run' } }).verdict).toBe('fail');
    expect(evaluateRun({ ...base, recovery: { ...base.recovery, compose: 'fallback' } }).verdict).toBe('fail');
    expect(evaluateRun({ ...base, recovery: { ...base.recovery, current: false } }).verdict).toBe('fail');
    expect(evaluateRun({ ...base, recovery: { ...base.recovery, partial_reasons: ['pages'] } }).verdict).toBe('fail');
  });

  it('a region total below the baseline fails', () => {
    expect(evaluateRun({ ...goodInput(), regionBaseline: 5 }).verdict).toBe('fail');
  });

  it('pending 3 with a cap hit is inconclusive', () => {
    const input = goodInput();
    const r = evaluateRun({ ...input, pending: { ...input.pending, askable: 3, capExhausted: true } });
    expect(r.verdict).toBe('inconclusive');
  });

  it('pending 3 alone fails', () => {
    const input = goodInput();
    expect(evaluateRun({ ...input, pending: { ...input.pending, askable: 2, unapplied: 1 } }).verdict).toBe('fail');
  });

  it('cliUnavailable with regions still pending is inconclusive(cli)', () => {
    const input = goodInput();
    const r = evaluateRun({ ...input, pending: { ...input.pending, askable: 2, cliUnavailable: true } });
    expect(r.verdict).toBe('inconclusive');
    expect(r.reason).toBe('cli');
  });

  it('a 1-line askable-by-SQL region and nothing else pending fails on the image rule (passes allowlisted)', () => {
    const line = [0, 0, 0, 100, 10, 300, 20, 'lone line', null];
    const cls = classifyAskable([{ id: 'r1', page: 77, lines_json: JSON.stringify([line]), bbox_json: JSON.stringify([0, 0, 1000, 1000]) }]);
    expect(cls).toEqual({ askable: 0, neverAskable: [{ page: 77 }] });
    const input = goodInput();
    input.regions = [...input.regions, { page: 77, class: 'table', outcome: 'lines_low' }];
    input.regionBaseline = 5;
    input.pending = { ...input.pending, askable: cls.askable, neverAskable: cls.neverAskable };
    const r = evaluateRun(input);
    expect(r.verdict).toBe('fail');
    expect(r.notes.some((n) => n.includes('77'))).toBe(true);
    expect(evaluateRun({ ...input, allowlist: [{ page: 77, reason: 'art' }] }).verdict).toBe('pass');
  });
});

// #415: an OUTAGE text in the status response is a CLI signal for every category; such a run never passes.
describe('release gate: extractor outage texts (#415)', () => {
  it('OUTAGE_ERROR, extraction_failed, no metadata -> inconclusive(cli)', () => {
    const input = goodInput();
    const r = evaluateRun({ ...input, gameDataStatus: 'extraction_failed', errorMessage: OUTAGE_ERROR, metadata: null, rows: {} });
    expect(r.verdict).toBe('inconclusive');
    expect(r.reason).toBe('cli');
  });

  it('extraction_complete + OUTAGE_KEPT_MESSAGE with passing old metadata -> inconclusive(cli), never pass', () => {
    expect(evaluateRun(goodInput()).verdict).toBe('pass'); // the same input without the text passes
    const r = evaluateRun({ ...goodInput(), errorMessage: OUTAGE_KEPT_MESSAGE });
    expect(r.verdict).toBe('inconclusive');
    expect(r.reason).toBe('cli');
  });

  it('an OUTAGE text with a failure that has no category (recovery) -> fail', () => {
    const input = goodInput();
    input.recovery = { ...input.recovery, recovery: 'not_run' };
    expect(evaluateRun({ ...input, errorMessage: OUTAGE_ERROR }).verdict).toBe('fail');
  });

  it('any other error_message is no CLI signal', () => {
    expect(evaluateRun({ ...goodInput(), errorMessage: GAME_DATA_ERROR_MESSAGE }).verdict).toBe('pass');
  });
});
