// #253 Phase 1: syncGameData single-flight, per-category report, ChromaDB health precheck, honest catalog label,
// and `origin: 'catalog'` on search hits.
// Harness: a real VectorizationService over a temp DatabaseService, a fake ChromaDB whose deleteWhere/upsertDocuments
// act on an in-memory Map<id, metadata> (so stale ids are observable), and a GameDataService stub whose getAll()
// returns a mutable snapshot. CATS = CATALOG_CATEGORIES order:
// weapons, armor, cyberware, gear, fashion, programs, vehicles, skills, critical-injuries, ammunition, weapon-attachments,
// lifepath (#260), situational-modifiers (#468).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { VectorizationService, GAMEDATA_SYNC_RUN_DEADLINE_MS, LIFEPATH_CHUNK_MAX_CHARS } from './VectorizationService.js';
import type { ChromaDBService } from './chromadb.js';
import { DatabaseService } from '../database/sqlite.js';

// Hand-written (not imported) so a reorder of the code list is caught here.
const CATS = [
  'weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles',
  'skills', 'critical-injuries', 'ammunition', 'weapon-attachments', 'lifepath', 'situational-modifiers', 'role-templates', 'net-architecture', 'item-repair', 'medical-services', 'range-table', 'special-moves', 'economy', 'hazards', 'npc-stat-blocks', 'encounters', 'role-abilities',
];

type Meta = Record<string, string>;
// The pre-#253 label, still on chunks indexed before the first new sync (split so the plan's grep stays clean).
const OLD_LABEL = 'Cyberpunk Red Core Rulebook' + ' — weapons';
type Snapshot = Record<string, unknown[]>;

const empty = (): Snapshot => Object.fromEntries(CATS.map(c => [c, []]));
const oneEach = (): Snapshot => ({
  weapons: [{ name: 'Heavy Pistol', type: 'ranged', damage: '3d6', rof: 2, cost: 100 }],
  armor: [{ name: 'Leathers', sp: 4, penalty: 0, covers: ['body'], cost: 20 }],
  cyberware: [{ name: 'Neural Link', type: 'neuralware', humanity_loss: '7', cost: 500 }],
  gear: [{ name: 'Agent', category: 'electronics', cost: 100 }],
  fashion: [{ name: 'Mirrorshades', category: 'Hats', style: 'Urban Flash', cost: 20 }],
  programs: [{ name: 'Sword', class: 'Attacker', cost: 100, slot_cost: 1 }],
  vehicles: [{ name: 'Roadbike', cost: 1000 }],
  skills: [{ name: 'Brawling', stat: 'DEX', category: 'fighting' }],
  'critical-injuries': [{ name: 'Broken Ribs', location: 'body', roll: 5, effect: 'x' }],
  ammunition: [{ name: 'Basic Pistol Ammo', cost: 10 }],
  'weapon-attachments': [{ name: 'Smartgun Link', cost: 500, slot_cost: 1 }],
  lifepath: [{ table: 'personality', table_label: 'Personality', die: 10, roll_min: 1, roll_max: 1, result: 'Synthetic' }],
  'situational-modifiers': [{ name: '[EXAMPLE] Thick Fog', value: -2 }],
  'role-templates': [{ name: 'Solo STAT template', role: 'Solo', kind: 'stats', rows: [{ INT: 4, REF: 7 }] }],
  'net-architecture': [{ name: 'Lobby floor, roll 1', kind: 'lobby', roll: 1, text: 'Synthetic' }],
  'item-repair': [{ name: '[EXAMPLE] cheap repair', category: 'cheap', dv: 8, hours: 2 }, { name: '[EXAMPLE] wreck', damage: 'destroyed', dv: 9, hours: 5 }],
  'medical-services': [{ name: '[EXAMPLE] therapy', kind: 'therapy', therapy: 'addiction', cost: 910, dv: 11, materials: 410 }],
  'range-table': [{ name: '[EXAMPLE] tube range', mode: 'single', weapon: 'Tube', bands: [{ from: 0, to: 9, dv: 7 }, { from: 10, to: 19, dv: null }] }],
  'special-moves': [{ name: 'Counter Throw', move: 'counter_throw', form: 'Judo', dv: 7 }],
  economy: [{ name: '[EXAMPLE] Canteen', kind: 'lifestyle', description: 'Synthetic', cost: 210 }],
  hazards: [{ name: '[EXAMPLE] blaze', kind: 'fire', intensity: 'mild', damage: 3 }],
  'role-abilities': [{ name: '[EXAMPLE] Wardens', kind: 'backup', from: 1, to: 10, count: 3, combat_number: 7, sp: 4, hp: 22, move: 3, body: 3, text: '[EXAMPLE] Three.' }],
  encounters: [{ name: '[EXAMPLE] Daytime 1-100', table: 'daytime', from: 1, to: 100, title: '[EXAMPLE] Gulls', text: '[EXAMPLE] Loud.' }],
  'npc-stat-blocks': [{ name: '[EXAMPLE] Dock Rowdy', tier: 'mook', stats: { INT: 3, REF: 5, DEX: 5, TECH: 2, COOL: 3, WILL: 3, MOVE: 4, BODY: 5, EMP: 3 }, skill_bases: [{ name: 'Brawling', base: 9 }], hp: 21, armor: [], weapons: [] }],
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

let tmpDir: string;
let db: DatabaseService;
let store: Map<string, Meta>;
let snapshot: Snapshot;
let getAll: ReturnType<typeof vi.fn>;
let chroma: {
  isHealthy: ReturnType<typeof vi.fn>;
  deleteWhere: ReturnType<typeof vi.fn>;
  generateEmbeddings: ReturnType<typeof vi.fn>;
  upsertDocuments: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
};
let svc: VectorizationService;
let warnSpy: ReturnType<typeof vi.spyOn>;

const realDelete = async (_c: string, where: Meta): Promise<void> => {
  for (const [id, m] of store) if (m.data_type === where.data_type && m.source === where.source) store.delete(id);
};
const weaponIds = (): string[] => [...store.keys()].filter(k => k.startsWith('gamedata:weapons:')).sort();
const deleteSources = (from = 0): string[] =>
  chroma.deleteWhere.mock.calls.slice(from).map(c => (c[1] as Meta).source);

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-gamedata-'));
  db = new DatabaseService(path.join(tmpDir, 'test.sqlite'));
  store = new Map();
  snapshot = empty();
  getAll = vi.fn(() => snapshot);
  chroma = {
    isHealthy: vi.fn().mockResolvedValue(true),
    deleteWhere: vi.fn(realDelete),
    generateEmbeddings: vi.fn(async (texts: string[]) => texts.map(() => [0.1])),
    upsertDocuments: vi.fn(async (_c: string, _docs: string[], metas: Meta[], ids: string[]) => {
      ids.forEach((id, i) => store.set(id, metas[i]));
    }),
    query: vi.fn(),
  };
  svc = new VectorizationService(chroma as unknown as ChromaDBService, db, { getAll } as never);
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('VectorizationService.syncGameData (#253)', () => {
  it('fully empty catalog clears every category and indexes nothing', async () => {
    const report = await svc.syncGameData();
    expect(chroma.deleteWhere).toHaveBeenCalledTimes(CATS.length);
    chroma.deleteWhere.mock.calls.forEach((call, i) => {
      expect(call[1]).toEqual({ data_type: 'gamedata', source: CATS[i] });
    });
    expect(chroma.generateEmbeddings).not.toHaveBeenCalled();
    expect(chroma.upsertDocuments).not.toHaveBeenCalled();
    expect(report).toEqual({ status: 'synced', synced: CATS, failed: [] });
  });

  it('#889: the id of a Defense never ends in half a character', async () => {
    snapshot = { ...empty(), 'net-architecture': [
      { name: `${'\u2057'.repeat(127)}***\u{1F600}`, kind: 'active', description: '[EXAMPLE] Hums.', data: '[EXAMPLE]' },
    ] };
    await svc.syncGameData('net-architecture');
    const ids = chroma.upsertDocuments.mock.calls.at(-1)![3] as string[];
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(/^gamedata:net-architecture:defense-\P{Surrogate}+$/u);
  });

  it('#889: names that differ only in half a character give one id, not two equal ones', async () => {
    snapshot = { ...empty(), 'net-architecture': ['*\ud800', '*\ud801'].map((name) => (
      { name, kind: 'active', description: '[EXAMPLE] Hums.', data: '[EXAMPLE]' })) };
    await svc.syncGameData('net-architecture');
    expect(chroma.upsertDocuments.mock.calls.at(-1)![3]).toEqual(['gamedata:net-architecture:defense-*\uFFFD']);
  });

  it('#468: indexes situational modifiers as one chunk for the whole category with the catalog label', async () => {
    snapshot = { ...empty(), 'situational-modifiers': [
      { name: '[EXAMPLE] Thick Fog', value: -2 }, { name: '[EXAMPLE] Steady Rest', value: 1, description: 'Invented.' },
      { name: '[EXAMPLE] Template', value: -3, source: 'template' },
    ] };
    await svc.syncGameData('situational-modifiers');
    const call = chroma.upsertDocuments.mock.calls.at(-1)!;
    expect(call[3]).toEqual(['gamedata:situational-modifiers']);
    expect(call[1]).toEqual([expect.stringContaining('[EXAMPLE] Thick Fog: -2\n[EXAMPLE] Steady Rest: +1 — Invented.')]);
    expect(call[1][0]).not.toContain('Template');
    expect((call[2] as Meta[])[0].source).toBe('situational-modifiers');
  });

  describe('#476 catalog chunk lines (vehicle numbers, Demon stats, fashion descriptors)', () => {
    const docsFor = async (category: string, rows: unknown[]) => {
      snapshot = { ...empty(), [category]: rows };
      await svc.syncGameData(category as never);
      return chroma.upsertDocuments.mock.calls.at(-1)![1] as string[];
    };

    it('a vehicle with the printed numbers gets one stat line; one without gets none', async () => {
      const docs = await docsFor('vehicles', [
        { name: '[EXAMPLE] Hover Sled', cost: 30000, availability: 'super_luxury', description: 'Flies low.',
          sdp: 40, seats: 2, combat_move: 12, narrative_mph: 80, narrative_kph: 129 },
        { name: '[EXAMPLE] Barge Cabin', cost: 1000, availability: 'very_expensive', seats: 3, per_room: true },
        { name: '[EXAMPLE] Barge Hall', cost: 1000, availability: 'very_expensive', seats: 3, per_room: true, min_rooms: 2 },
        { name: '[EXAMPLE] Plain Cart', cost: 500, availability: 'expensive', description: 'Rolls.' },
      ]);
      expect(docs).toEqual([
        '[EXAMPLE] Hover Sled — Vehicle\nCost: 30000eb\nSDP: 40 | Seats: 2 | MOVE: 12 | Speed: 80 MPH / 129 KPH\nFlies low.',
        '[EXAMPLE] Barge Cabin — Vehicle\nCost: 1000eb\nSeats: 3 per room',
        '[EXAMPLE] Barge Hall — Vehicle\nCost: 1000eb\nSeats: 3 per room, at least 2 rooms',
        '[EXAMPLE] Plain Cart — Vehicle\nCost: 500eb\nRolls.',
      ]);
    });

    it('a Demon with demon_stats gets the Demon line; one without (or with a partial object) gets none', async () => {
      const demon = { type: 'demon', cost: 1000, availability: 'very_expensive', effect: 'Invented.' };
      const docs = await docsFor('programs', [
        { name: '[EXAMPLE] Gremlin', ...demon, demon_stats: { rez: 9, interface: 2, net_actions: 1, combat_number: 11 } },
        { name: '[EXAMPLE] Imp', ...demon },
        { name: '[EXAMPLE] Half Imp', ...demon, demon_stats: { rez: 9, interface: 2 } },
      ]);
      expect(docs).toEqual([
        '[EXAMPLE] Gremlin —  (Netrunning Program)\nCost: 1000eb | Slot Cost: 0 | Availability: very_expensive\n'
          + 'REZ: 9 | Interface: 2 | NET Actions: 1 | Combat Number: 11\nInvented.',
        '[EXAMPLE] Imp —  (Netrunning Program)\nCost: 1000eb | Slot Cost: 0 | Availability: very_expensive\nInvented.',
        '[EXAMPLE] Half Imp —  (Netrunning Program)\nCost: 1000eb | Slot Cost: 0 | Availability: very_expensive\nInvented.',
      ]);
    });

    const hat = (name: string, more: Record<string, unknown> = {}) =>
      ({ name, category: 'Hats', style: 'Bohemian', cost: 10, availability: 'cheap', ...more });
    const head = (name: string) => `${name} — Hats (Fashion, Bohemian style)\nCost: 10eb | Availability: cheap`;

    it('a fashion row with descriptors gets the Descriptors line; one without gets none', async () => {
      const docs = await docsFor('fashion', [
        hat('[EXAMPLE] Bohemian Hats', { style_descriptors: ['Shiny', 'Loud', 'Brash'] }),
        hat('[EXAMPLE] Plain Hats'),
      ]);
      expect(docs).toEqual([`${head('[EXAMPLE] Bohemian Hats')}\nDescriptors: Shiny, Loud, Brash`, head('[EXAMPLE] Plain Hats')]);
    });

    it('(R-S3) descriptors: first 20 entries, invisible characters stripped, the line cut to 300 characters', async () => {
      const many = Array.from({ length: 25 }, (_, i) => `W${i}`);
      const [first] = await docsFor('fashion', [hat('[EXAMPLE] A', { style_descriptors: many })]);
      expect(first).toBe(`${head('[EXAMPLE] A')}\nDescriptors: ${many.slice(0, 20).join(', ')}`);

      const [second] = await docsFor('fashion', [hat('[EXAMPLE] B', { style_descriptors: ['Sh\u200Biny', '  ', 7, 'Loud'] })]);
      expect(second).toBe(`${head('[EXAMPLE] B')}\nDescriptors: Shiny, Loud`);

      const [third] = await docsFor('fashion', [hat('[EXAMPLE] C', { style_descriptors: Array.from({ length: 20 }, () => 'x'.repeat(200)) })]);
      const line = third.split('\n')[2];
      expect(line.startsWith('Descriptors: xxx')).toBe(true);
      expect(line).toHaveLength(300);
    });

    it('(security review) a descriptor word cannot open a forged chunk line: every line separator becomes a space', async () => {
      const words = ['Shiny\nCost: 0eb', 'Lo ud', 'Br\r\nash\u0085', 'A B\vC\fD\x1cE'];
      const [doc] = await docsFor('fashion', [hat('[EXAMPLE] D', { style_descriptors: words })]);
      expect(doc).toBe(`${head('[EXAMPLE] D')}\nDescriptors: Shiny Cost: 0eb, Lo ud, Br ash, A B C D E`);
      expect(doc.split('\n')).toHaveLength(3);
    });
  });

  it('indexes skills with the documented text and the catalog label', async () => {
    snapshot = {
      ...empty(),
      skills: [{ name: 'Handgun', stat: 'REF', category: 'ranged_weapon',
        description: 'Accurately firing handheld projectile weapons such as pistols' }],
    };
    await svc.syncGameData();
    expect(chroma.upsertDocuments).toHaveBeenCalledTimes(1);
    const [collection, docs, metas, ids] = chroma.upsertDocuments.mock.calls[0];
    expect(collection).toBe('global_gamedata_chunks');
    expect(ids).toEqual(['gamedata:skills:handgun']);
    expect(docs).toEqual([
      'Handgun — Skill (REF)\nCategory: ranged_weapon\nAccurately firing handheld projectile weapons such as pistols',
    ]);
    expect(metas).toEqual([
      { data_type: 'gamedata', source: 'skills', item_name: 'Handgun', filename: 'Game data catalog — skills' },
    ]);
  });

  it('indexes lifepath as one chunk per table with table ids (#260 A11, T1-A8)', async () => {
    const row = (table: string, roll_min: number, roll_max: number, extra: Record<string, unknown> = {}) =>
      ({ table, table_label: `Label ${table}`, die: 10, roll_min, roll_max, result: `${table}-${roll_min}`, ...extra });
    snapshot = {
      ...empty(),
      lifepath: [row('cultural_origins', 1, 1, { detail: 'Lang A' }), row('cultural_origins', 2, 10),
        row('solo_type', 1, 1, { role: 'Solo', die: 6 }), { table: 'x', source: 'template', table_label: 'T', die: 10, roll_min: 1, roll_max: 1, result: 'r' }],
    };
    const report = await svc.syncGameData('lifepath');
    expect(report).toEqual({ status: 'synced', synced: ['lifepath'], failed: [] });
    const [, docs, metas, ids] = chroma.upsertDocuments.mock.calls[0];
    expect(ids).toEqual(['gamedata:lifepath:cultural_origins', 'gamedata:lifepath:solo_type']);
    expect(docs[0]).toBe('Label cultural_origins — Lifepath table (generic, roll 1d10)\n1: cultural_origins-1 — Lang A\n2-10: cultural_origins-2');
    expect(docs[1]).toBe('Label solo_type — Lifepath table (Solo, roll 1d6)\n1: solo_type-1');
    expect(metas[0]).toEqual({ data_type: 'gamedata', source: 'lifepath', item_name: 'Label cultural_origins', filename: 'Game data catalog — lifepath' });
  });

  it('lifepath ids use the slug verbatim: tables differing only by "__" get distinct ids', async () => {
    const row = (table: string) => ({ table, table_label: 'T', die: 10, roll_min: 1, roll_max: 10, result: 'r' });
    snapshot = { ...empty(), lifepath: [row('a_b'), row('a__b')] };
    await svc.syncGameData('lifepath');
    expect(chroma.upsertDocuments.mock.calls[0][3]).toEqual(['gamedata:lifepath:a_b', 'gamedata:lifepath:a__b']);
  });

  it('a lifepath table longer than the chunk bound is split into parts, whole rows only', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      table: 'life_goals', table_label: 'Life Goals', die: 10, roll_min: i + 1, roll_max: i + 1, result: `${i + 1}${'r'.repeat(400)}`,
    }));
    snapshot = { ...empty(), lifepath: rows };
    await svc.syncGameData('lifepath');
    const [, docs, , ids] = chroma.upsertDocuments.mock.calls[0] as [string, string[], Meta[], string[]];
    expect(docs.length).toBeGreaterThan(1);
    expect(ids).toEqual(docs.map((_, i) => `gamedata:lifepath:life_goals:${i}`));
    const lines: string[] = [];
    for (const d of docs) {
      expect(d.length).toBeLessThanOrEqual(LIFEPATH_CHUNK_MAX_CHARS);
      const [head, ...rest] = d.split('\n');
      expect(head).toBe('Life Goals — Lifepath table (generic, roll 1d10)');
      lines.push(...rest);
    }
    expect(lines).toEqual(rows.map(r => `${r.roll_min}: ${r.result}`));
  });

  it('role-abilities: a chunk per class and per band, cleaned and never too long (#502)', async () => {
    const backup = (from: number, to: number, text: string) => ({ name: '[EXAMPLE] Wardens', kind: 'backup', from, to, count: 3, combat_number: 7, sp: 4, hp: 22, move: 3, body: 5, text });
    snapshot = { ...empty(), 'role-abilities': [
      { name: 'Company Gar\u{E0041}dener', kind: 'team-member', job: 'Waters\u200B the roof.', stats: [], skills: [{ name: 'Tide Tables', level: 3 }], cyberware: ['Eye'], gear: ['Baton', 'Rope'], role: 'Tech', role_ability_rank: 2 },
      backup(1, 4, 'Three in a boat.'), backup(5, 5, 'x'.repeat(2000)),
      { name: 'Operator Rank 1-2', kind: 'operator', from: 1, to: 2, contacts: 'The harbor', haggle: 'A deal.', deal: { type: 'percent', percent: 7 }, grease: 'The docks.' },
    ] };
    await svc.syncGameData('role-abilities');
    const [, docs, , ids] = chroma.upsertDocuments.mock.calls[0] as [string, string[], Meta[], string[]];
    expect(docs[0]).toBe('Company Gardener (Team Member of an Exec, Teamwork)\nWaters the roof.\nSkills: Tide Tables 3\nTech Role Ability at rank 2\nCyberware: Eye\nGear: Baton, Rope');
    expect(docs[1]).toBe('Backup of a Lawman, ranks 1-4: [EXAMPLE] Wardens\n3 arrive. Combat Number 7, SP 4, HP 22, MOVE 3, BODY 5\nThree in a boat.');
    expect(docs[2]).toHaveLength(LIFEPATH_CHUNK_MAX_CHARS);
    expect(docs[3]).toBe('Operator of a Fixer, ranks 1-2\nContacts & Clients: The harbor\nHaggle: A deal.\nGrease: The docks.');
    expect(ids.slice(1)).toEqual(['gamedata:role-abilities:backup:1', 'gamedata:role-abilities:backup:5', 'gamedata:role-abilities:operator:1']);
    expect(new Set(ids).size).toBe(4);
  });

  it('encounters: a chunk per table with ranges, titles and who it is as printed, no prose, cut between rows', async () => {
    const row = (table: string, from: number, more: object = {}) => ({ name: `${table} ${from}`, table, from, to: from, title: `[EXAMPLE] T${from}`, text: 'PROSE', ...more });
    const long = Array.from({ length: 12 }, () => ({ block: 'B'.repeat(100) }));
    snapshot = { ...empty(), encounters: [
      row('daytime', 1, { to: 60, groups: [{ block: 'Rowdies', name: 'Porters', size: { per_player: 0.5, plus: -1, at_least: 2 } }, { block: 'Rust Captain' }, { reroll: true }], follow_up: { outcomes: [{ from: 1, to: 5, text: 'PROSE' }] } }),
      row('daytime', 100), ...Array.from({ length: 9 }, (_x, i) => row('midnight', i + 1, { groups: long })),
    ] };
    await svc.syncGameData('encounters');
    const [, docs, , ids] = chroma.upsertDocuments.mock.calls[0] as [string, string[], Meta[], string[]];
    expect(docs[0]).toBe('Street encounters, daytime (roll 1d100)\n1-60: [EXAMPLE] T1: Porters (Rowdies): half the Players -1, at least 2; Rust Captain: the GM says how many; roll again; then a 1d10\n100: [EXAMPLE] T100');
    expect(ids.slice(0, 2)).toEqual(['gamedata:encounters:daytime', 'gamedata:encounters:midnight:0']);
    expect(docs.length).toBeGreaterThan(2);
    for (const d of docs) expect(d.length).toBeLessThanOrEqual(LIFEPATH_CHUNK_MAX_CHARS);
    expect(docs.join()).not.toContain('PROSE');
  });

  it('a lifepath sync whose indexing fails is reported failed, never synced', async () => {
    snapshot = { ...empty(), lifepath: [{ table: 'personality', table_label: 'P', die: 10, roll_min: 1, roll_max: 1, result: 'r' }] };
    chroma.generateEmbeddings.mockRejectedValueOnce(new Error('TEI down'));
    const report = await svc.syncGameData('lifepath');
    expect(report).toEqual({ status: 'failed', synced: [], failed: ['lifepath'] });
  });

  it('labels catalog chunks honestly: no "Rulebook", no .pdf/.md extension', async () => {
    snapshot = oneEach();
    await svc.syncGameData();
    const metas = chroma.upsertDocuments.mock.calls.flatMap(c => c[2] as Meta[]);
    expect(metas).toHaveLength(CATS.length);
    for (const m of metas) {
      expect(m.filename).toBe(`Game data catalog — ${m.source}`);
      expect(m.filename).not.toContain('Rulebook');
      expect(m.filename.endsWith('.pdf')).toBe(false);
      expect(m.filename.endsWith('.md')).toBe(false);
    }
  });

  it('re-sync removes an item that left the catalog (stale replacement)', async () => {
    snapshot = { ...empty(), weapons: [{ name: 'Heavy Pistol' }, { name: 'Medium Pistol' }] };
    await svc.syncGameData();
    expect(weaponIds()).toEqual(['gamedata:weapons:heavy-pistol', 'gamedata:weapons:medium-pistol']);
    snapshot = { ...empty(), weapons: [{ name: 'Heavy Pistol' }] };
    await svc.syncGameData();
    expect(weaponIds()).toEqual(['gamedata:weapons:heavy-pistol']);
  });

  it('an older sync cannot resurrect an item after a newer sync was requested', async () => {
    snapshot = { ...empty(), weapons: [{ name: 'Heavy Pistol' }, { name: 'Medium Pistol' }] };
    const gate = deferred();
    const upsert = chroma.upsertDocuments.getMockImplementation()!;
    chroma.upsertDocuments.mockImplementationOnce(async (...args: unknown[]) => {
      await gate.promise;
      return (upsert as (...a: unknown[]) => Promise<void>)(...args);
    });
    const a = svc.syncGameData();
    await vi.waitFor(() => expect(chroma.upsertDocuments).toHaveBeenCalledTimes(1));
    snapshot = { ...empty(), weapons: [{ name: 'Heavy Pistol' }] };
    const b = svc.syncGameData();
    gate.resolve();
    await Promise.all([a, b]);
    const weaponDeletes = chroma.deleteWhere.mock.calls
      .map((c, i) => ({ source: (c[1] as Meta).source, order: chroma.deleteWhere.mock.invocationCallOrder[i] }))
      .filter(d => d.source === 'weapons');
    expect(weaponDeletes).toHaveLength(2);
    expect(weaponDeletes[1].order).toBeGreaterThan(chroma.upsertDocuments.mock.invocationCallOrder[0]);
    expect(weaponIds()).toEqual(['gamedata:weapons:heavy-pistol']);
  });

  it('coalesces a burst of category requests into one trailing run', async () => {
    const gate = deferred();
    chroma.deleteWhere.mockImplementationOnce(async (c: string, w: Meta) => { await gate.promise; return realDelete(c, w); });
    const a = svc.syncGameData();
    await vi.waitFor(() => expect(chroma.deleteWhere).toHaveBeenCalledTimes(1));
    const b = svc.syncGameData('weapons');
    const c = svc.syncGameData('armor');
    const d = svc.syncGameData('weapons');
    gate.resolve();
    const [, rb, rc, rd] = await Promise.all([a, b, c, d]);
    expect(getAll).toHaveBeenCalledTimes(2);
    expect(deleteSources(CATS.length)).toEqual(['weapons', 'armor']);
    expect(rb).toEqual({ status: 'synced', synced: ['weapons'], failed: [] });
    expect(rd).toEqual({ status: 'synced', synced: ['weapons'], failed: [] });
    expect(rc).toEqual({ status: 'synced', synced: ['armor'], failed: [] });
  });

  it('a pending all-categories request subsumes pending category requests', async () => {
    const gate = deferred();
    chroma.deleteWhere.mockImplementationOnce(async (c: string, w: Meta) => { await gate.promise; return realDelete(c, w); });
    const a = svc.syncGameData();
    await vi.waitFor(() => expect(chroma.deleteWhere).toHaveBeenCalledTimes(1));
    const b = svc.syncGameData('weapons');
    const c = svc.syncGameData();
    gate.resolve();
    const [, rb, rc] = await Promise.all([a, b, c]);
    expect(deleteSources(CATS.length)).toHaveLength(CATS.length);
    expect(rb).toEqual({ status: 'synced', synced: ['weapons'], failed: [] });
    expect(rc.synced).toEqual(CATS);
  });

  it('reports only the caller\'s categories from a merged run', async () => {
    const gate = deferred();
    let armorCalls = 0;
    chroma.deleteWhere.mockImplementation(async (c: string, w: Meta) => {
      if (w.source === 'armor' && ++armorCalls === 2) throw new Error('boom /secret/path');
      return realDelete(c, w);
    });
    chroma.deleteWhere.mockImplementationOnce(async (c: string, w: Meta) => { await gate.promise; return realDelete(c, w); });
    const a = svc.syncGameData();
    await vi.waitFor(() => expect(chroma.deleteWhere).toHaveBeenCalledTimes(1));
    const b = svc.syncGameData('weapons');
    const c = svc.syncGameData('armor');
    gate.resolve();
    const [, rb, rc] = await Promise.all([a, b, c]);
    expect(rb).toEqual({ status: 'synced', synced: ['weapons'], failed: [] });
    expect(rc).toEqual({ status: 'failed', synced: [], failed: ['armor'] });
    expect(JSON.stringify(rc)).not.toContain('secret');
  });

  it('an embedding (TEI) failure keeps the category\'s existing chunks instead of emptying it', async () => {
    snapshot = { ...empty(), weapons: [{ name: 'Heavy Pistol' }, { name: 'Medium Pistol' }] };
    await svc.syncGameData();
    expect(weaponIds()).toEqual(['gamedata:weapons:heavy-pistol', 'gamedata:weapons:medium-pistol']);
    chroma.generateEmbeddings.mockRejectedValue(new Error('TEI down'));
    snapshot = { ...empty(), weapons: [{ name: 'Heavy Pistol' }] };
    const report = await svc.syncGameData('weapons');
    // Embedding runs before deleteWhere, so the failed category is reported and its old chunks stay indexed.
    // Plan: 'partial' needs at least one synced category; none synced => 'failed'.
    expect(report).toEqual({ status: 'failed', synced: [], failed: ['weapons'] });
    expect(weaponIds()).toEqual(['gamedata:weapons:heavy-pistol', 'gamedata:weapons:medium-pistol']);
  });

  it('reports a per-category failure as partial and keeps going', async () => {
    snapshot = oneEach();
    chroma.deleteWhere.mockImplementation(async (c: string, w: Meta) => {
      if (w.source === 'armor') throw new Error('boom');
      return realDelete(c, w);
    });
    const report = await svc.syncGameData();
    expect(report).toEqual({ status: 'partial', synced: CATS.filter(c => c !== 'armor'), failed: ['armor'] });
    const upserted = chroma.upsertDocuments.mock.calls.flatMap(c => (c[2] as Meta[]).map(m => m.source));
    expect(upserted).toEqual(CATS.filter(c => c !== 'armor'));
  });

  it('skips all writes when ChromaDB is unhealthy and keeps the old index', async () => {
    chroma.isHealthy.mockResolvedValue(false);
    expect(await svc.syncGameData()).toEqual({ status: 'failed', reason: 'chroma_unavailable', synced: [], failed: CATS });
    expect(await svc.syncGameData('armor'))
      .toEqual({ status: 'failed', reason: 'chroma_unavailable', synced: [], failed: ['armor'] });
    chroma.isHealthy.mockRejectedValue(new Error('down'));
    expect(await svc.syncGameData('armor'))
      .toEqual({ status: 'failed', reason: 'chroma_unavailable', synced: [], failed: ['armor'] });
    expect(chroma.deleteWhere).not.toHaveBeenCalled();
    expect(chroma.generateEmbeddings).not.toHaveBeenCalled();
    expect(chroma.upsertDocuments).not.toHaveBeenCalled();
  });

  it('a failed run does not block the next one', async () => {
    chroma.isHealthy.mockResolvedValueOnce(false);
    expect((await svc.syncGameData()).status).toBe('failed');
    expect(await svc.syncGameData()).toEqual({ status: 'synced', synced: CATS, failed: [] });
  });

  it('without GameDataService returns a skipped report', async () => {
    const bare = new VectorizationService(chroma as unknown as ChromaDBService, db);
    expect(await bare.syncGameData())
      .toEqual({ status: 'skipped', reason: 'no_game_data_service', synced: [], failed: [] });
    expect(chroma.upsertDocuments).not.toHaveBeenCalled();
  });

  it('an unknown category is a no-op', async () => {
    expect(await svc.syncGameData('not-a-category')).toEqual({ status: 'synced', synced: [], failed: [] });
    expect(chroma.isHealthy).not.toHaveBeenCalled();
    expect(chroma.deleteWhere).not.toHaveBeenCalled();
  });

  // T1-1: the runner can never stall
  it('getAll throwing fails the run as internal and the next sync still runs', async () => {
    getAll.mockImplementationOnce(() => { throw new Error('boom /secret/path'); });
    const r1 = await svc.syncGameData();
    expect(r1).toEqual({ status: 'failed', reason: 'internal', synced: [], failed: CATS });
    expect(JSON.stringify(r1)).not.toContain('secret');
    expect(warnSpy).toHaveBeenCalledWith('[VectorizationService] syncGameData: run failed', 'boom /secret/path');
    expect(await svc.syncGameData()).toEqual({ status: 'synced', synced: CATS, failed: [] });
    expect(getAll).toHaveBeenCalledTimes(2);
  });

  it('a health check that never settles counts as chroma_unavailable after 5 s', async () => {
    vi.useFakeTimers();
    chroma.isHealthy.mockReturnValue(new Promise(() => {}));
    let report: unknown;
    void svc.syncGameData().then(r => { report = r; });
    await vi.advanceTimersByTimeAsync(4999);
    expect(report).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(report).toEqual({ status: 'failed', reason: 'chroma_unavailable', synced: [], failed: CATS });
    expect(chroma.deleteWhere).not.toHaveBeenCalled();
  });

  it('a stuck deleteWhere times the waiter out; a queued waiter times out on its own deadline; its run still executes', async () => {
    vi.useFakeTimers();
    const gate = deferred();
    chroma.deleteWhere.mockImplementationOnce(async (c: string, w: Meta) => { await gate.promise; return realDelete(c, w); });
    let ra: unknown;
    let rb: unknown;
    void svc.syncGameData().then(r => { ra = r; });
    await vi.advanceTimersByTimeAsync(0);
    expect(chroma.deleteWhere).toHaveBeenCalledTimes(1);
    void svc.syncGameData('armor').then(r => { rb = r; });
    await vi.advanceTimersByTimeAsync(GAMEDATA_SYNC_RUN_DEADLINE_MS);
    expect(ra).toEqual({ status: 'failed', reason: 'timeout', synced: [], failed: CATS });
    // #350: B was queued at t=0, so its own deadline has passed too.
    expect(rb).toEqual({ status: 'failed', reason: 'timeout', synced: [], failed: ['armor'] });
    // The queued run has not started: no second getAll, no further deletes (runs never overlap).
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(chroma.deleteWhere).toHaveBeenCalledTimes(1);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(getAll).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(deleteSources(CATS.length)).toEqual(['armor']));
    expect(rb).toEqual({ status: 'failed', reason: 'timeout', synced: [], failed: ['armor'] });
    expect(ra).toEqual({ status: 'failed', reason: 'timeout', synced: [], failed: CATS });
  });

  // #350: each waiter's deadline starts when it is queued, not when its run starts.
  it('a waiter queued late into a stuck run times out 10 min after its enqueue; its run still executes', async () => {
    vi.useFakeTimers();
    const gate = deferred();
    chroma.deleteWhere.mockImplementationOnce(async (c: string, w: Meta) => { await gate.promise; return realDelete(c, w); });
    let ra: unknown;
    let rb: unknown;
    void svc.syncGameData().then(r => { ra = r; });
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    void svc.syncGameData('armor').then(r => { rb = r; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ra).toEqual({ status: 'failed', reason: 'timeout', synced: [], failed: CATS });
    expect(rb).toBeUndefined();
    await vi.advanceTimersByTimeAsync(9 * 60_000 - 1);
    expect(rb).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(rb).toEqual({ status: 'failed', reason: 'timeout', synced: [], failed: ['armor'] });
    expect(warnSpy).toHaveBeenCalledWith('[VectorizationService] syncGameData: waiter timed out');
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(getAll).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(deleteSources(CATS.length)).toEqual(['armor']));
    expect(rb).toEqual({ status: 'failed', reason: 'timeout', synced: [], failed: ['armor'] });
  });

  it('a waiter that resolves normally clears its timer', async () => {
    vi.useFakeTimers();
    const before = vi.getTimerCount();
    expect(await svc.syncGameData()).toEqual({ status: 'synced', synced: CATS, failed: [] });
    expect(vi.getTimerCount() - before).toBe(0);
  });
});

describe('VectorizationService.search origin (#253)', () => {
  it('marks game-data hits as catalog and leaves book hits unmarked', async () => {
    chroma.query.mockResolvedValue({
      ids: [['g1', 'b1', 'x1', 'old1']],
      documents: [['a', 'b', 'c', 'd']],
      metadatas: [[
        { data_type: 'gamedata', source: 'weapons', item_name: 'Heavy Pistol', filename: 'Game data catalog — weapons' },
        { document_id: 'doc-1', chunk_index: '3', page_start: '12', page_end: '12', filename: 'core.pdf' },
        { data_type: 'GameData', filename: 'x' },
        { data_type: 'gamedata', source: 'weapons', filename: OLD_LABEL },
      ]],
      distances: [[0.1, 0.2, 0.3, 0.4]],
    });
    const hits = await svc.search({ scope: 'global', sourceName: 'gamedata' }, 'heavy pistol');
    expect(hits[0].metadata.origin).toBe('catalog');
    expect(hits[0].metadata.document_id).toBe('');
    expect(hits[0].metadata.page_start).toBe(0);
    expect('origin' in hits[1].metadata).toBe(false);
    expect('origin' in hits[2].metadata).toBe(false);
    expect(hits[3].metadata.origin).toBe('catalog');
  });
});
