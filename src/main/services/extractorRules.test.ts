// Pure extraction rules for the #259 categories (skills, critical-injuries, ammunition, weapon-attachments).
// Fixtures are synthetic rows in the shape of the Core Rulebook's Docling output (Critical Injury tables:
// `## ▶ Critical Injuries to the boDy` heading, `Roll (2d6) | Injury | Injury Effect | Quick Fix | Treatment`
// header, "Base Death Save Penalty is increased by 1 ." effect text). They are not RTG prose.
import { describe, it, expect } from 'vitest';
import {
  COSTED_CATEGORIES,
  EVIDENCE_CATEGORIES,
  collapseX2Names,
  canonicalCyberdeckName,
  canonicalCyberarmDeckName,
  dedupKey,
  meaningItemKey,
  dedupNameKey,
  deriveFields,
  evidenceLineIndices,
  chunkHasEvidence,
  hasEvidence,
  parseCriticalInjuryTables,
  parseFashionMatrix,
  parseFashionTrendTable,
  applyFashionTrend,
  FASHION_TREND_MAX_ENTRIES,
  WEAPON_CELL_MAX_CHARS,
  ammoTypeFromKind,
  mergeRepeatedWeaponRows,
  parseAltFire,
  parseConcealCell,
  parseHandsCell,
  parseMagazineCell,
  parseMeleeClassCell,
  parseWeaponSkillCell,
  repairLigatures,
  finishWeaponRows,
  foldWords,
  stripLlmWeaponFacts,
  MAX_COUNTERPART_CANDIDATES,
  MAX_EXOTICS_RESOLVED,
  MAX_METADATA_NAMES,
} from './extractorRules.js';

const HEADER = '|   Roll (2d6) | Injury | Injury Effect | Quick Fix | Treatment |';
const SEP = '|---|---|---|---|---|';
const row = (roll: number, name: string, effect = `Synthetic effect ${roll}.`, qf = 'Paramedic DV13', tr = 'Surgery DV15') =>
  `| ${roll} | ${name} | ${effect} | ${qf} | ${tr} |`;

function table(heading: string, rolls: number[], prefix: string): string {
  return [heading, '', HEADER, SEP, ...rolls.map(r => row(r, `${prefix} ${r}`)), ''].join('\n');
}

const ALL_ROLLS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

describe('category sets', () => {
  it('Cost: rule applies to the 7 original categories plus ammunition and weapon-attachments only', () => {
    expect([...COSTED_CATEGORIES].sort()).toEqual(
      ['ammunition', 'armor', 'cyberware', 'fashion', 'gear', 'programs', 'vehicles', 'weapon-attachments', 'weapons'],
    );
    expect([...EVIDENCE_CATEGORIES].sort()).toEqual(['critical-injuries', 'economy', 'encounters', 'hazards', 'item-repair', 'lifepath', 'medical-services', 'net-architecture', 'npc-stat-blocks', 'range-table', 'role-abilities', 'role-templates', 'situational-modifiers', 'skills', 'special-moves']);
  });
});

describe('parseCriticalInjuryTables', () => {
  it('parses both tables under the real Docling heading form into 22 rows (11 per location, rolls 2-12)', () => {
    const md = table('## ▶ Critical Injuries to the boDy', ALL_ROLLS, 'Body')
      + '\n## Page 38\n\n## FRIDAY NIGHT FIREFIGHT\n\n'
      + table('## ▶ Critical Injuries to the heAD', ALL_ROLLS, 'Head');
    const rows = parseCriticalInjuryTables(md);
    expect(rows).toHaveLength(22);
    expect(rows.filter(r => r.location === 'body').map(r => r.roll)).toEqual(ALL_ROLLS);
    expect(rows.filter(r => r.location === 'head').map(r => r.roll)).toEqual(ALL_ROLLS);
    expect(rows[0]).toEqual({
      name: 'Body 2', location: 'body', roll: 2, effect: 'Synthetic effect 2.', quick_fix: 'Paramedic DV13', treatment: 'Surgery DV15',
    });
  });

  it('keeps the first row per location|roll when the table is printed twice', () => {
    const md = table('## ▶ Critical Injuries to the boDy', [2, 3], 'First')
      + table('## ▶ Critical Injuries to the boDy', [2, 3], 'Second');
    const rows = parseCriticalInjuryTables(md);
    expect(rows.map(r => r.name)).toEqual(['First 2', 'First 3']);
  });

  it('keeps the head location for a continuation table under an unrelated heading (## TRAUMA TEAM)', () => {
    const md = table('## ▶ Critical Injuries to the heAD', [2, 3, 4, 5, 6], 'Head')
      + '\n## Page 22\n\n## TRAUMA TEAM\n\n'
      + [HEADER, SEP, ...[7, 8, 9, 10, 11, 12].map(r => row(r, `Head ${r}`))].join('\n');
    const rows = parseCriticalInjuryTables(md);
    expect(rows).toHaveLength(11);
    expect(rows.every(r => r.location === 'head')).toBe(true);
  });

  it('ignores tables before any injuries heading and prose / table-cell mentions of the heading text', () => {
    const md = [
      HEADER, SEP, row(2, 'Orphan'), '',
      'If you were not aiming, roll on the Critical Injuries to the Body Table.',
      '| ## Critical Injuries to the Body | x |',
      HEADER, SEP, row(3, 'Still orphan'),
    ].join('\n');
    expect(parseCriticalInjuryTables(md)).toEqual([]);
  });

  it('skips rows with a roll outside 2-12 or a non-integer roll', () => {
    const md = ['## Critical Injuries to the Body', HEADER, SEP, row(1, 'One'), row(13, 'Thirteen'), '| 7.5 | Half | e | q | t |', row(7, 'Seven')].join('\n');
    expect(parseCriticalInjuryTables(md).map(r => r.name)).toEqual(['Seven']);
  });

  it('requires all five header columns (roll, injury, effect, quick fix, treatment)', () => {
    const md = ['## Critical Injuries to the Body', '| Roll | Injury | Injury Effect | Quick Fix |', '|---|---|---|---|', '| 2 | A | e | q |'].join('\n');
    expect(parseCriticalInjuryTables(md)).toEqual([]);
  });

  it('skips lines longer than 2000 chars', () => {
    const md = ['## Critical Injuries to the Body', HEADER, SEP, row(2, 'Long', 'x'.repeat(2100)), row(3, 'Short')].join('\n');
    expect(parseCriticalInjuryTables(md).map(r => r.name)).toEqual(['Short']);
  });

  it('runs on 1 MB of adversarial input in < 100 ms', () => {
    const inputs = [
      '#'.repeat(1_000_000),
      ('# ' + 'critical injuries to the '.repeat(70) + '\n').repeat(500),
      ('|' + ' |'.repeat(999) + '\n').repeat(500),
    ];
    for (const md of inputs) {
      const t0 = performance.now();
      parseCriticalInjuryTables(md);
      expect(performance.now() - t0).toBeLessThan(100);
    }
  });
});

describe('hasEvidence / evidenceLineIndices', () => {
  it('skills: "Concentration ..... WILL" is evidence; prose is not', () => {
    expect(hasEvidence('skills', '## Concentration ..... WILL')).toBe(true);
    expect(hasEvidence('skills', 'Conversation....................................... EMP')).toBe(true);
    expect(hasEvidence('skills', 'Roll your WILL against the DV.')).toBe(false);
  });

  it('critical-injuries: only a markdown heading counts', () => {
    expect(hasEvidence('critical-injuries', '## ▶ Critical Injuries to the boDy')).toBe(true);
    expect(hasEvidence('critical-injuries', 'roll on the Critical Injuries to the Body Table.')).toBe(false);
    expect(hasEvidence('critical-injuries', '| ## Critical Injuries to the heAD |')).toBe(false);
  });

  it('costed categories have no evidence regex', () => {
    expect(hasEvidence('weapons', '## Concentration ..... WILL')).toBe(false);
  });

  it('returns the matching line indices', () => {
    const lines = ['intro', 'Stealth ......... DEX', 'text', '## Critical Injuries to the Head'];
    expect(evidenceLineIndices('skills', lines)).toEqual([1]);
    expect(evidenceLineIndices('critical-injuries', lines)).toEqual([3]);
  });

  it('skips lines over 2000 chars', () => {
    expect(hasEvidence('skills', 'x'.repeat(2001) + '... WILL')).toBe(false);
  });

  it('ReDoS: 1 MB of "." and ". . ." (one line and 2000-char lines) evaluates in < 100 ms', () => {
    const inputs = [
      '.'.repeat(1_000_000),
      '. '.repeat(500_000),
      ('.'.repeat(1999) + '\n').repeat(500),
      ('. '.repeat(999) + '\n').repeat(500),
      ('...' + ' '.repeat(1990) + '\n').repeat(500),
    ];
    for (const md of inputs) {
      for (const cat of EVIDENCE_CATEGORIES) {
        const t0 = performance.now();
        hasEvidence(cat, md);
        expect(performance.now() - t0).toBeLessThan(100);
      }
    }
  });
});

describe('dedupKey', () => {
  it('uses location|roll for injuries, lowercase name for skills, the meaning key otherwise (#357)', () => {
    expect(dedupKey('critical-injuries', { name: 'Foreign Object', location: 'body', roll: 7 })).toBe('body|7');
    expect(dedupKey('skills', { name: 'Martial Arts' })).toBe('martial arts');
    expect(dedupKey('weapons', { name: 'Heavy Pistol' })).toBe('heavy pistol');
    expect(dedupKey('gear', { name: 'Rope (60m/yds)' })).toBe(dedupKey('gear', { name: 'Rope (60m/yd)' }));
    expect(dedupKey('gear', { name: '   ' })).toBeUndefined();
    // #261 S1a: programs are a precedence category keyed by programNameKey (whitespace removed since #257)
    expect(dedupKey('programs', { name: 'Hell\u00ae Hound ' })).toBe('hellhound');
  });

  it('returns undefined for object-valued key parts and non-objects', () => {
    expect(dedupKey('critical-injuries', { name: 'x', location: { toString: () => 'body' }, roll: [7] })).toBeUndefined();
    expect(dedupKey('skills', { name: {} })).toBeUndefined();
    expect(dedupKey('weapons', { name: 5 })).toBeUndefined();
    expect(dedupKey('weapons', null)).toBeUndefined();
  });
});

describe('collapseX2Names', () => {
  it('strips a trailing (x2) and records the lowercased name', () => {
    const { items, x2Names } = collapseX2Names([{ name: 'Martial Arts (x2)' }, { name: 'Brawling' }, { name: 'Paramedic  (X2) ' }]);
    expect(items.map(i => i.name)).toEqual(['Martial Arts', 'Brawling', 'Paramedic']);
    expect([...x2Names].sort()).toEqual(['martial arts', 'paramedic']);
  });

  it('leaves non-string names untouched', () => {
    const { items, x2Names } = collapseX2Names([{ name: 7 }]);
    expect(items[0].name).toBe(7);
    expect(x2Names.size).toBe(0);
  });

  it('ReDoS: a 1 MB name of spaces before "(x2" evaluates in < 100 ms', () => {
    const t0 = performance.now();
    collapseX2Names([{ name: ' '.repeat(1_000_000) + '(x2' }, { name: '\t'.repeat(1_000_000) }]);
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe('deriveFields armor (#379, Core Rulebook p.350: a Bodyweight Suit is worn on both body and head)', () => {
  const armor = (name: string, extra: Record<string, unknown> = {}) => ({
    name, sp: 11, penalty: 0, covers: ['body'], cost: 1000, availability: 'very_expensive', ...extra,
  });

  it('a Bodyweight Suit gets covers head+body and is_set true, and the fields are announced', () => {
    const { items, derivedFields } = deriveFields('armor', [armor('Bodyweight Suit'), armor('Kevlar ®', { sp: 7 })]);
    expect(items[0]).toEqual(armor('Bodyweight Suit', { covers: ['head', 'body'], is_set: true }));
    expect(items[1]).toEqual(armor('Kevlar ®', { sp: 7 }));
    expect(derivedFields).toEqual(['covers', 'is_set']);
  });

  it('a supplement suit is matched by its printed type "Bodyweight Suit (Body & Head)", not by a passing mention', () => {
    const { items } = deriveFields('armor', [
      armor('Lotos Netsuit', { sp: 13, notes: 'Bodyweight Suit (Body & Head)' }),
      armor('Street Jacket', { description: 'Often worn over a Bodyweight Suit.' }),
    ]);
    expect(items[0]).toMatchObject({ covers: ['head', 'body'], is_set: true });
    expect(items[1]).toEqual(armor('Street Jacket', { description: 'Often worn over a Bodyweight Suit.' }));
  });

  it('an LLM is_set on any other row is dropped; no suit means no derived fields', () => {
    const { items, derivedFields } = deriveFields('armor', [armor('Light Armorjack', { covers: ['head', 'body'], is_set: true })]);
    expect(items[0]).toEqual(armor('Light Armorjack', { covers: ['head', 'body'] }));
    expect(derivedFields).toEqual([]);
  });
});

describe('deriveFields', () => {
  const injury =(effect: string, extra: Record<string, unknown> = {}) => ({
    name: 'X', location: 'head', roll: 2, effect, quick_fix: 'N/A', treatment: 'Surgery DV17', ...extra,
  });

  it('injuries: "increased by 1 ." => 1, absent => 0, LLM value overwritten', () => {
    const { items } = deriveFields('critical-injuries', [
      injury('The Lost Eye is gone. Base Death Save Penalty is increased by 1 .'),
      injury('-2 to Ranged Attacks & Perception Checks involving vision.', { death_save_penalty: 4 }),
      injury('Base Death Save Penalty increased by 2'),
    ]);
    expect(items.map(i => (i as Record<string, unknown>).death_save_penalty)).toEqual([1, 0, 2]);
  });

  it('injuries: death save regex is bounded (1 MB effect < 100 ms)', () => {
    const t0 = performance.now();
    deriveFields('critical-injuries', [injury('Death Save Penalty is increased by '.repeat(30_000))]);
    expect(performance.now() - t0).toBeLessThan(100);
  });

  it('coerces integer strings for the 4 new categories only', () => {
    const inj = deriveFields('critical-injuries', [injury('e', { roll: '7' })]).items[0] as Record<string, unknown>;
    expect(inj.roll).toBe(7);
    const att = deriveFields('weapon-attachments', [{ name: 'Scope', slot_cost: '2', cost: '100' }]).items[0] as Record<string, unknown>;
    expect(att.slot_cost).toBe(2);
    expect(att.cost).toBe(100);
    const weapon = deriveFields('weapons', [{ name: 'Pistol', cost: '50' }]).items[0] as Record<string, unknown>;
    expect(weapon.cost).toBe('50');
    const neg = deriveFields('ammunition', [{ name: 'A', cost: '-5' }, { name: 'B', cost: '1.5' }, { name: 'C', cost: '1234567' }]).items as Record<string, unknown>[];
    expect(neg.map(i => i.cost)).toEqual(['-5', '1.5', '1234567']);
  });

  it('skills: cost_multiplier set on every row from x2Names, overwriting the LLM value', () => {
    const { items } = deriveFields('skills', [
      { name: 'Martial Arts', cost_multiplier: 1 },
      { name: 'Brawling', cost_multiplier: 2 },
      { name: 'Stealth' },
    ], new Set(['martial arts']));
    expect(items.map(i => (i as Record<string, unknown>).cost_multiplier)).toEqual([2, 1, 1]);
  });

  it('ammunition cost_unit: "for 10" => per_10_units, grenades-only => per_unit, default per_10_units; derived_fields reported', () => {
    const { items, derivedFields } = deriveFields('ammunition', [
      { name: 'Hollow Point', description: 'Sold for 10 rounds', compatible_ammo_types: ['grenade'] },
      { name: 'Smoke', compatible_ammo_types: ['grenade'] },
      { name: 'Frag Rocket', compatible_ammo_types: [] },
      { name: 'Armor-Piercing', compatible_ammo_types: ['bullet', 'grenade', 'rocket'] },
      { name: 'Rubber', compatible_ammo_types: ['bullet'], cost_unit: 'per_unit' },
      { name: 'Boxed', effect: 'Comes in a box of 10' },
    ]);
    expect(items.map(i => (i as Record<string, unknown>).cost_unit)).toEqual([
      'per_10_units', 'per_unit', 'per_unit', 'per_10_units', 'per_10_units', 'per_10_units',
    ]);
    expect(derivedFields).toEqual(['cost_unit']);
  });

  it('passes non-object items through unchanged and never throws', () => {
    expect(() => deriveFields('skills', [null, 5, 'x', [1]] as unknown[])).not.toThrow();
    expect(deriveFields('ammunition', [null]).items).toEqual([null]);
  });

  it('original categories pass through untouched with no derived fields', () => {
    const item = { name: 'Pistol', cost: 50 };
    const { items, derivedFields } = deriveFields('weapons', [item]);
    expect(items[0]).toEqual(item);
    expect(derivedFields).toEqual([]);
  });
});

// #282: gear-vs-other-category dedup key. Expected values are hand-written from the plan.
describe('dedupNameKey', () => {
  it('treats "Kevlar ®" and "Kevlar®" as the same name', () => {
    expect(dedupNameKey('Kevlar ®')).toBe('kevlar');
    expect(dedupNameKey('Kevlar®')).toBe('kevlar');
  });

  it('strips the trademark sign BEFORE NFKC: "Foo™" is "foo", while a literal "Foo TM" stays "foo tm"', () => {
    expect(dedupNameKey('Foo™')).toBe('foo');
    expect(dedupNameKey('Foo TM')).toBe('foo tm');
    expect(dedupNameKey('Foo™')).not.toBe(dedupNameKey('Foo TM'));
  });

  it('strips ©, ℠ and ®', () => {
    expect(dedupNameKey('Foo©')).toBe('foo');
    expect(dedupNameKey('Foo℠')).toBe('foo');
    expect(dedupNameKey('Foo ®')).toBe('foo');
  });

  it('collapses whitespace runs, trims and lowercases', () => {
    expect(dedupNameKey('  Light   Armorjack ')).toBe('light armorjack');
    expect(dedupNameKey('LIGHT ARMORJACK')).toBe('light armorjack');
  });

  it('folds fullwidth compatibility forms via NFKC', () => {
    expect(dedupNameKey('Ｋｅｖｌａｒ')).toBe('kevlar');
  });

  it('keeps distinct names distinct', () => {
    expect(dedupNameKey('Kevlar')).not.toBe(dedupNameKey('Kevlar Vest'));
    expect(dedupNameKey('Light Armorjack')).not.toBe(dedupNameKey('Heavy Armorjack'));
  });
});

describe('lifepath rules (#260)', () => {
  it('document evidence is a Lifepath heading; chunk evidence also accepts a Roll 1d6/1d10 line', () => {
    expect(hasEvidence('lifepath', '## ▶ Synthetic Lifepath ◀')).toBe(true);
    expect(hasEvidence('lifepath', '## Role-Based Lifepaths')).toBe(true);
    expect(hasEvidence('lifepath', 'Your lifepath, in prose.')).toBe(false);
    expect(hasEvidence('lifepath', '## Roll 1d10 or choose one.')).toBe(false);
    expect(chunkHasEvidence('lifepath', '## Roll 1d10 or choose one.')).toBe(true);
    expect(chunkHasEvidence('lifepath', 'Roll 1d6 or choose one.')).toBe(true);
    expect(chunkHasEvidence('lifepath', 'Roll 2d6 for damage.')).toBe(false);
    expect(evidenceLineIndices('lifepath', ['x', '## Lifepath', 'Roll 1d10 or choose one.', 'y'])).toEqual([1, 2]);
  });

  it('dedupKey is table|roll_min', () => {
    expect(dedupKey('lifepath', { table: 'friends', roll_min: 3 })).toBe('friends|3');
    expect(dedupKey('lifepath', { name: 'x' })).toBeUndefined();
  });

  it('deriveFields coerces integer strings and maps roles case-insensitively (T1-A7)', () => {
    const { items } = deriveFields('lifepath', [
      { table: 'solo_type', die: '6', roll_min: '2', roll_max: '3', role: 'solo' },
      { table: 'x_type', role: 'Wizard' },
    ]);
    expect(items[0]).toMatchObject({ die: 6, roll_min: 2, roll_max: 3, role: 'Solo' });
    expect(items[1]).toMatchObject({ role: 'Wizard' });
  });
});

describe('deriveFields programs (#261, slot rule PDF p.371)', () => {
  const combat = (type: string, extra: Record<string, unknown> = {}) =>
    ({ name: `Synthetic ${type}`, type, cost: 100, availability: 'premium', stats: { atk: 1, def: 0, rez: 0 }, ...extra });
  const one = (item: Record<string, unknown>) => {
    const { items, derivedFields } = deriveFields('programs', [item]);
    return { item: items[0] as Record<string, unknown>, derivedFields };
  };

  it('Black ICE takes 2 option slots; booster, defender and attacker take 1', () => {
    expect(one(combat('black_ice', { stats: { per: 2, spd: 2, atk: 2, def: 2, rez: 10 } })).item.slot_cost).toBe(2);
    expect(one(combat('booster')).item.slot_cost).toBe(1);
    expect(one(combat('defender')).item.slot_cost).toBe(1);
    expect(one(combat('attacker')).item.slot_cost).toBe(1);
    expect(one(combat('booster')).derivedFields).toContain('slot_cost');
  });

  it('an LLM slot_cost on a combat program is overwritten', () => {
    expect(one(combat('attacker', { slot_cost: 3 })).item.slot_cost).toBe(1);
    expect(one(combat('black_ice', { slot_cost: '1' })).item.slot_cost).toBe(2);
  });

  it('hardware keeps its extracted slot_cost; a cyberdeck keeps none', () => {
    const hw = one({ name: 'Synthetic Hardware', type: 'hardware', cost: 100, availability: 'premium', slot_cost: 2 });
    expect(hw.item.slot_cost).toBe(2);
    expect(hw.derivedFields).not.toContain('slot_cost');
    expect(one({ name: 'Synthetic Deck', type: 'cyberdeck', cost: 100, availability: 'premium' }).item.slot_cost).toBeUndefined();
  });

  it('stats are removed from non-combat types and announced only when one was removed', () => {
    const demonStats = { rez: 9, interface: 2, net_actions: 1, combat_number: 11 };
    const demon = one({ name: 'Synthetic Demon', type: 'demon', cost: 1000, availability: 'expensive', stats: { rez: 15 }, slot_cost: 1, demon_stats: demonStats });
    expect(demon.item.stats).toBeUndefined();
    // #476 AS11: a Demon keeps its printed demon_stats and loses any slot_cost
    expect(demon.item.demon_stats).toEqual(demonStats);
    expect(Object.hasOwn(demon.item, 'slot_cost')).toBe(false);
    expect(demon.derivedFields).toContain('stats');
    expect(demon.derivedFields).toContain('slot_cost');
    expect(one({ name: 'Synthetic Demon', type: 'demon', cost: 1000, availability: 'expensive' }).derivedFields).not.toContain('slot_cost');
    const deck = one({ name: 'Synthetic Deck', type: 'cyberdeck', cost: 100, availability: 'premium' });
    expect(deck.derivedFields).not.toContain('stats');
  });

  it('integer strings inside stats become numbers; other strings are left for Ajv', () => {
    const r = one(combat('black_ice', { stats: { per: '6', spd: '4', atk: '3', def: '2', rez: '20' } })).item;
    expect(r.stats).toEqual({ per: 6, spd: 4, atk: 3, def: 2, rez: 20 });
    const bad = one(combat('attacker', { stats: { atk: '1.5', def: '-1', rez: '0' } })).item;
    expect(bad.stats).toEqual({ atk: '1.5', def: '-1', rez: 0 });
  });

  it('cost integer strings become numbers; non-object items pass through', () => {
    expect(one(combat('booster', { cost: '100' })).item.cost).toBe(100);
    expect(deriveFields('programs', [null, 'x']).items).toEqual([null, 'x']);
  });
});

describe('meaningItemKey and canonicalCyberdeckName (#357)', () => {
  it('meaningItemKey keys a non-blank string name and drops everything else', () => {
    expect(meaningItemKey({ name: 'Tent & Camping Equipment' })).toBe(meaningItemKey({ name: 'Tent and Camping Equipment' }));
    expect(meaningItemKey({ name: '' })).toBeUndefined();
    expect(meaningItemKey({ name: 7 })).toBeUndefined();
    expect(meaningItemKey('Tent')).toBeUndefined();
  });

  it.each([
    ['Cyberdeck', 'Cyberdeck (Standard Quality)'],
    ['Poor Quality Cyberdeck', 'Cyberdeck (Poor Quality)'],
    ['Cyberdeck (Excellent Quality)', 'Cyberdeck (Excellent Quality)'],
    ['Cyberdecks', 'Cyberdeck (Standard Quality)'],
  ])('canonicalCyberdeckName(%s) = %s', (name, expected) => {
    expect(canonicalCyberdeckName(name)).toBe(expected);
  });

  it.each(['Cyberdeck Cyberarm Option', 'Poor Excellent Cyberdeck', 'Backup Drive', 'Quality'])(
    'canonicalCyberdeckName(%s) is undefined', name => {
      expect(canonicalCyberdeckName(name)).toBeUndefined();
    });

  // #311 run 1: the programs chapter's cross-reference "Cyberdeck Cyberarm Option ... see pg. 364" came back as a
  // second cyberware row next to the cyberarm "Cyberdeck" (Core Rulebook p.364): one item, one row.
  it.each([
    ['Cyberdeck Cyberarm Option', 'Cyberdeck'],
    ['Cyberarm Cyberdeck', 'Cyberdeck'],
    ['Cyberdeck (Cyberarm Option)', 'Cyberdeck'],
    ['Cyber-Arm Cyberdeck Option', 'Cyberdeck'],
    ['Cyberdeck installed in Cyberarm', 'Cyberdeck'],
  ])('canonicalCyberarmDeckName(%s) = %s', (name, expected) => {
    expect(canonicalCyberarmDeckName(name)).toBe(expected);
  });

  it.each(['Cyberdeck', 'Cyberarm', 'Popup Ranged Weapon', 'Cyberdeck (Poor Quality)', 'Cyberarm Popup Shield Cyberdeck Mount'])(
    'canonicalCyberarmDeckName(%s) is undefined', name => {
      expect(canonicalCyberarmDeckName(name)).toBeUndefined();
    });
});

describe('parseFashionMatrix (#362, Core Rulebook p.103 / p.357 price table)', () => {
  const HEAD = '|  | Bottoms | Top | Jacket | Footwear | Jewelry | Mirrorshades | Glasses | Contact Lenses | Hats |';
  const SEP = '|---|---|---|---|---|---|---|---|---|---|';
  const EMPTY = '|  |  |  |  |  |  |  |  |  |';
  const BAG = '| 20eb (Everyday) | 10eb (Cheap) | 20eb (Everyday) | 20eb (Everyday) | 20eb (Everyday) | 20eb (Everyday) | 10eb (Cheap) | 10eb (Cheap) | 10eb (Cheap) |';
  const GANG = '| 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 50eb (Costly) | 20eb (Everyday) | 20eb (Everyday) | 10eb (Cheap) | 10eb (Cheap) |';
  const HIGH = '| 1,000eb (V. Expensive) | 500eb (Expensive) | 1,000eb (V. Expensive) | 5,000eb (Luxury) | 50,000eb (Luxury) | 1,000eb (V. Expensive) | 1,000eb (V. Expensive) | 1,000eb (V. Expensive) | 5,000eb (Luxury) |';
  // The Docling shape of p.103: style names split from or shifted across their price rows.
  const P103 = [HEAD, SEP,
    `| Bag Lady Chic Dusty Frayed ${BAG}`,
    `| Gang Colors ${EMPTY}`,
    `| Feral Loud Restless ${GANG}`,
    `| High Fashion ${EMPTY}`,
    `| Gilded Rare Tailored ${HIGH}`,
    '', 'Prose.'].join('\n');

  it('one row per style x slot; a style split from its price row takes the empty row before it; "Feral" is not a style', () => {
    const { rows, complete } = parseFashionMatrix(P103);
    expect(complete).toBe(true);
    expect(rows).toHaveLength(27);
    expect([...new Set(rows.map(r => r.style))]).toEqual(['Bag Lady Chic', 'Gang Colors', 'High Fashion']);
    expect(rows.find(r => r.name === 'Gang Colors Jacket')).toEqual({ name: 'Gang Colors Jacket', category: 'Jacket', style: 'Gang Colors', cost: 50, availability: 'costly' });
    expect(rows.find(r => r.name === 'High Fashion Jewelry')).toMatchObject({ cost: 50000, availability: 'luxury' });
    expect(rows.find(r => r.name === 'High Fashion Bottoms')).toMatchObject({ cost: 1000, availability: 'very_expensive' });
  });

  it('a word shifted from the row above ("Snapjoint Bohemian ...", "Sprinter Nomad Leathers ...") keeps the row style', () => {
    const md = [HEAD, SEP, `| Snapjoint Bohemian Driftwood Patchy ${GANG}`, `| Sprinter Nomad Leathers Dustbowl ${GANG}`].join('\n');
    const { rows, complete } = parseFashionMatrix(md);
    expect(complete).toBe(true);
    expect([...new Set(rows.map(r => r.style))]).toEqual(['Bohemian', 'Nomad Leathers']);
  });

  it('the repeated table adds nothing; a repeat with another price is not complete', () => {
    expect(parseFashionMatrix(`${P103}\n\n${P103}`).rows).toHaveLength(27);
    const other = P103.replace('| Bag Lady Chic Dusty Frayed | 20eb', '| Bag Lady Chic Dusty Frayed | 30eb');
    expect(parseFashionMatrix(`${P103}\n\n${other}`).complete).toBe(false);
  });

  it('not complete (LLM pass runs) for an unknown style, an unparsable cell, a missing cell, or no table', () => {
    expect(parseFashionMatrix([HEAD, SEP, `| Corporate Island ${GANG}`].join('\n')).complete).toBe(false);
    expect(parseFashionMatrix([HEAD, SEP, `| Bohemian ${GANG.replace('50eb (Costly)', 'see p.12')}`].join('\n')).complete).toBe(false);
    expect(parseFashionMatrix([HEAD, SEP, `| Bohemian | 50eb (Costly) | 20eb (Everyday) |`].join('\n')).complete).toBe(false);
    expect(parseFashionMatrix('| Name | Cost |\n|---|---|\n| Kevlar | 50eb (Costly) |')).toEqual({ rows: [], complete: false });
  });
});

// ── #476 Fashion Trend table (invented header, styles' words invented) ───────
describe('#476 parseFashionTrendTable', () => {
  const HEAD = '| [EXAMPLE] Trend | Style Words |';
  const SEP = '|---|---|';
  const trend = (rows: string[]) => [HEAD, SEP, ...rows].join('\n');

  it('reads one entry per style: whitespace words, comma words (hyphens kept); sub-row and empty cells add nothing', () => {
    const out = parseFashionTrendTable(trend([
      '| Style | |', '| Bohemian | Shiny Loud Brash |', '| Urban Flash | Quiet, Neat, Sharp-Edged |', '| | Orphan Words |',
    ]));
    expect([...out.entries()]).toEqual([
      ['bohemian', ['Shiny', 'Loud', 'Brash']],
      ['urbanflash', ['Quiet', 'Neat', 'Sharp-Edged']],
    ]);
  });

  it('the first table wins on a repeated style; a header without a separator is not a table', () => {
    const md = `${trend(['| Bohemian | Shiny Loud Brash |'])}\n\n${trend(['| Bohemian | Other Words Here |'])}`;
    expect(parseFashionTrendTable(md).get('bohemian')).toEqual(['Shiny', 'Loud', 'Brash']);
    expect(parseFashionTrendTable(`${HEAD}\n| Bohemian | Shiny Loud Brash |`).size).toBe(0);
    expect(parseFashionTrendTable('| Name | Words |\n|---|---|\n| Bohemian | Shiny |').size).toBe(0);
  });

  it('bounds: descriptor cell capped to 200 before the split (<= 20 words); a 150-char style is skipped', () => {
    const words = Array.from({ length: 200 }, (_, i) => `w${i}`).join(' '); // > 200 chars, many words
    const long = parseFashionTrendTable(trend([`| Bohemian | ${'a'.repeat(1000)} |`, `| Urban Flash | ${words} |`]));
    expect(long.get('bohemian')).toEqual(['a'.repeat(200)]);
    expect(long.get('urbanflash')!.length).toBe(20);
    expect(long.get('urbanflash')!.join(' ').length).toBeLessThanOrEqual(200);
    expect(parseFashionTrendTable(trend([`| ${'S'.repeat(150)} | Shiny |`])).size).toBe(0);
  });

  it('(R-S1) a line over 1024 chars is skipped; at most FASHION_TREND_MAX_ENTRIES entries; hostile input is empty', () => {
    const over = parseFashionTrendTable(trend([`| Bohemian | Shiny ${' '.repeat(1100)} |`, '| Urban Flash | Neat |']));
    expect(over.has('bohemian')).toBe(false);
    expect(over.get('urbanflash')).toEqual(['Neat']);
    const letters = (n: number) => n.toString(26).split('').map(d => String.fromCharCode(97 + parseInt(d, 26))).join('');
    const many = parseFashionTrendTable(trend(Array.from({ length: 5000 }, (_, i) => `| Style ${letters(i)} | Shiny |`)));
    expect(FASHION_TREND_MAX_ENTRIES).toBe(100);
    expect(many.size).toBe(100);
    expect(parseFashionTrendTable('| a |'.repeat(5000)).size).toBe(0);
  });

  it('applyFashionTrend: rows of a listed style get a copy of the words; other rows and the input are unchanged', () => {
    const map = parseFashionTrendTable(trend(['| Bohemian | Shiny Loud Brash |']));
    const rows = [{ name: 'Bohemian Hats', style: 'Bohemian', style_descriptors: ['X'] }, { name: 'Urban Flash Hats', style: 'Urban Flash' }, 'junk'];
    const before = JSON.stringify(rows);
    const { rows: out, applied } = applyFashionTrend(rows, map);
    expect(applied).toBe(true);
    expect(out[0]).toEqual({ name: 'Bohemian Hats', style: 'Bohemian', style_descriptors: ['Shiny', 'Loud', 'Brash'] });
    expect(out[1]).toBe(rows[1]);
    expect(out[2]).toBe('junk');
    expect(JSON.stringify(rows)).toBe(before);
    (out[0] as { style_descriptors: string[] }).style_descriptors.push('Y');
    expect(map.get('bohemian')).toEqual(['Shiny', 'Loud', 'Brash']);
    expect(applyFashionTrend([{ style: 'Urban Flash' }], map).applied).toBe(false);
  });
});

// ── #475 weapon table cells (invented [EXAMPLE] values) ──────────────────────
describe('#475 weapon cell parsers', () => {
  it('repairLigatures joins Docling-split fi/fl and leaves prose unchanged', () => {
    expect(repairLigatures('Autofi re')).toBe('Autofire');
    expect(repairLigatures('Pocket Rif l e')).toBe('Pocket Rifle');
    expect(repairLigatures('Pocket Rifl e')).toBe('Pocket Rifle');
    for (const prose of ['of interest', 'half life', 'self lock', 'If I']) expect(repairLigatures(prose)).toBe(prose);
  });

  it('parseMagazineCell reads a count, a count with a kind, or N/A with a kind', () => {
    expect(parseMagazineCell('9 (Pocket Pistol)')).toEqual({ magazine: 9, kind: 'Pocket Pistol' });
    expect(parseMagazineCell('2')).toEqual({ magazine: 2 });
    expect(parseMagazineCell('N/A (Arrow)')).toEqual({ kind: 'Arrow' });
    expect(parseMagazineCell('na (Arrow)')).toEqual({ kind: 'Arrow' });
    expect(parseMagazineCell('see text')).toEqual({});
    expect(parseMagazineCell('12345')).toEqual({});
  });

  it('ammoTypeFromKind: a pistol or rifle by its calibre (#597), without a size a bullet; singular ammo kinds map, others none', () => {
    expect(ammoTypeFromKind('Pocket Pistol')).toBe('bullet');
    expect(ammoTypeFromKind('Pocket Rif l e')).toBe('rifle');
    expect(['M Pistol', 'H Pistol', 'VH Pistol', 'Very Heavy Pistol', 'Pistol or Rifle'].map(ammoTypeFromKind)).toEqual(['medium_pistol', 'heavy_pistol', 'very_heavy_pistol', 'very_heavy_pistol', 'bullet']);
    expect(ammoTypeFromKind('Slug')).toBe('slug');
    expect(ammoTypeFromKind('Arrows')).toBe('arrow');
    expect(ammoTypeFromKind('Rocket')).toBe('rocket');
    expect(ammoTypeFromKind('Plasma')).toBeUndefined();
    expect(ammoTypeFromKind('__proto__')).toBeUndefined();
  });

  it('ammoTypeFromKind: the last word of a kind, minus one trailing s, is tried after the whole kind', () => {
    expect(ammoTypeFromKind('Shotgun Shell')).toBe('shell');
    expect(ammoTypeFromKind('Shotgun Shells')).toBe('shell');
    expect(ammoTypeFromKind('Heavy Slugs')).toBe('slug');
    expect(ammoTypeFromKind('Shotgun Shel l s')).toBeUndefined(); // a split word is no ammo word
    expect(ammoTypeFromKind('Plasma Cell')).toBeUndefined();
    expect(ammoTypeFromKind('Shotgun Slugss')).toBeUndefined(); // only one trailing s is removed
    expect(ammoTypeFromKind('x '.repeat(5000) + 'Shell')).toBeUndefined(); // capped before the split: the word is past the cap
  });

  it('skill, hands, conceal and melee class cells parse only their exact shapes', () => {
    expect(parseWeaponSkillCell(' shoulder  arms ')).toBe('Shoulder Arms');
    expect(parseWeaponSkillCell('Melee Weapon')).toBeUndefined();
    expect(parseHandsCell('2')).toBe(2);
    expect(parseHandsCell('Varies by type')).toBeUndefined();
    expect(parseHandsCell('3')).toBeUndefined();
    expect(parseConcealCell('YES')).toBe(true);
    expect(parseConcealCell('no')).toBe(false);
    expect(parseConcealCell('maybe')).toBeUndefined();
    expect(parseMeleeClassCell('Very  Heavy Melee Weapon')).toBe('very_heavy');
    expect(parseMeleeClassCell('Light Melee Weapons')).toBe('light');
    expect(parseMeleeClassCell('[EXAMPLE] Heavy Pipe')).toBeUndefined();
  });

  it('parseAltFire strips the label, repairs ligatures and keeps autofire 2-10 only', () => {
    expect(parseAltFire('Alt. Fire Modes & Special Features: Autofi re (4) • Suppressive Fire'))
      .toEqual({ autofire: 4, suppressive_fire: true });
    expect(parseAltFire('Shotgun Shell')).toEqual({ shotgun_shell: true });
    expect(parseAltFire('Explosive')).toEqual({ explosive: true });
    expect(parseAltFire('Alt. Fire Modes & Special Features: None')).toBeUndefined();
    expect(parseAltFire('Autofire (11)')).toBeUndefined();
    expect(parseAltFire('Autofire (1) • Explosive')).toEqual({ explosive: true });
  });

  it('ReDoS shapes give the expected results, and a 10 000-character cell is truncated before matching', () => {
    expect(repairLigatures('f '.repeat(150))).toBe('f '.repeat(150));
    expect(parseMagazineCell('('.repeat(300))).toEqual({});
    expect(parseAltFire('autofire ('.repeat(30))).toBeUndefined();
    expect(repairLigatures('a'.repeat(10_000))).toHaveLength(WEAPON_CELL_MAX_CHARS);
    // the mode word sits past the cap, so it is never seen
    expect(parseAltFire('x'.repeat(10_000) + ' Explosive')).toBeUndefined();
    expect(parseHandsCell('1' + ' '.repeat(10_000))).toBe(1);
    expect(parseConcealCell(' '.repeat(WEAPON_CELL_MAX_CHARS) + 'yes')).toBeUndefined();
  });
});

describe('#475 mergeRepeatedWeaponRows', () => {
  it('fills the first copy from later copies and keeps the later copies in place', () => {
    const a = { name: 'Pocket Pistol', damage: '3d4', cost: 70 };
    const b = { name: 'pocket pistol', damage: '9d9', alt_fire: { autofire: 4 } };
    const other = { name: 'Scatter Tube', damage: '4d4' };
    const out = mergeRepeatedWeaponRows([a, other, b]);
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual({ name: 'Pocket Pistol', damage: '3d4', cost: 70, alt_fire: { autofire: 4 } });
    expect(out[1]).toBe(other);
    expect(out[2]).toBe(b);
    expect(a).toEqual({ name: 'Pocket Pistol', damage: '3d4', cost: 70 });
  });
});

// ── #475 Phase 3: LLM fact strip and exotic counterparts (invented rows) ──────
describe('#475 stripLlmWeaponFacts', () => {
  it('deletes alt_fire, ammo_type, melee_class and counterpart, keeps the rest, and returns a new object', () => {
    const row = {
      name: '[EXAMPLE] Pocket Pistol', type: 'ranged', damage: '3d4', alt_fire: { autofire: 3 }, ammo_type: 'rocket',
      melee_class: 'light', counterpart: 'X', description: 'kept',
    };
    const out = stripLlmWeaponFacts(row);
    expect(out).toEqual({ name: '[EXAMPLE] Pocket Pistol', type: 'ranged', damage: '3d4', description: 'kept' });
    expect(row.alt_fire).toEqual({ autofire: 3 });
    expect(stripLlmWeaponFacts('x')).toBe('x');
  });
});

describe('#475 finishWeaponRows', () => {
  const POCKET = { name: 'Pocket Pistol', type: 'ranged', damage: '3d4', skill: 'Handgun', rof: 2, magazine: 9, ammo_type: 'bullet', hands: 1, alt_fire: { autofire: 4 }, cost: 70, availability: 'costly' };
  const HEAVY = { name: 'Heavy Pocket Pistol', type: 'ranged', damage: '4d4', skill: 'Handgun', rof: 1, cost: 100, availability: 'premium' };
  const SCATTER = { name: 'Scatter Tube', type: 'ranged', damage: '4d4', skill: 'Shoulder Arms', rof: 1, cost: 400, availability: 'expensive' };
  const exotic = (extra: Record<string, unknown>) => ({ name: '[EXAMPLE] Glow Repeater', type: 'exotic', cost: 500, availability: 'luxury', ...extra });
  const finish = (row: Record<string, unknown>, cands: unknown[] = [POCKET, HEAVY, SCATTER]) => finishWeaponRows([row], cands);

  it('foldWords: NFKC, lowercase, non-alphanumeric runs to one space, trimmed', () => {
    expect(foldWords('  Ｈeavy--Pocket   Pistol! ')).toBe('heavy pocket pistol');
    expect(foldWords('***')).toBe('');
  });

  it('fills an exotic from the named counterpart: damage, skill, rof; counterpart and average quality set', () => {
    const r = finish(exotic({ damage: 'special', description: 'Works like a heavy pocket pistol but glows.' }));
    expect(r.rows[0]).toMatchObject({ damage: '4d4', skill: 'Handgun', rof: 1, counterpart: 'Heavy Pocket Pistol', quality: 'average' });
    expect(r.derivedFields).toEqual(expect.arrayContaining(['counterpart', 'quality']));
    expect(r.unresolvedNames).toEqual([]);
  });

  it('leftmost, then longest, counterpart wins (A6); a plural mention counts', () => {
    expect(finish(exotic({ description: 'Built like a pocket pistol, stocked like a scatter tube.' })).rows[0])
      .toMatchObject({ counterpart: 'Pocket Pistol', damage: '3d4' });
    expect(finish(exotic({ notes: 'Two scatter tubes welded together.' })).rows[0]).toMatchObject({ counterpart: 'Scatter Tube' });
  });

  it('own dice damage is kept and the rest inherited; own non-dice damage with a digit is kept, not filled, and listed (A5)', () => {
    expect(finish(exotic({ damage: '5d4', description: 'A pocket pistol.' })).rows[0])
      .toMatchObject({ damage: '5d4', skill: 'Handgun', rof: 2 });
    const r = finish(exotic({ damage: '2d6+2', description: 'A pocket pistol.' }));
    expect(r.rows[0]).toMatchObject({ damage: '2d6+2', skill: 'Handgun', counterpart: 'Pocket Pistol' });
    expect(r.unresolvedNames).toEqual(['[EXAMPLE] Glow Repeater']);
  });

  it('a resolving hint wins over the text; the hint keys are removed', () => {
    const r = finish(exotic({ counterpart_hint: 'pocket pistol', description: 'Unlike a scatter tube.' }));
    expect(r.rows[0]).toMatchObject({ counterpart: 'Pocket Pistol', damage: '3d4' });
    expect(Object.hasOwn(r.rows[0] as object, 'counterpart_hint')).toBe(false);
    expect(finish(exotic({ counterpart_hint: 'Unknown Gun', description: 'Like a scatter tube.' })).rows[0])
      .toMatchObject({ counterpart: 'Scatter Tube' });
  });

  it('no counterpart: nothing invented and the row is listed; deals_no_damage inherits no damage', () => {
    const none = finish({ name: '[EXAMPLE] Spark Glove', type: 'exotic', cost: 50, availability: 'premium', damage: 'special', description: 'Holds tools.' });
    expect(none.rows[0]).not.toHaveProperty('damage');
    expect(none.rows[0]).not.toHaveProperty('skill');
    expect(none.rows[0]).not.toHaveProperty('counterpart');
    expect(none.unresolvedNames).toEqual(['[EXAMPLE] Spark Glove']);
    const nd = finish(exotic({ deals_no_damage: true, description: 'Looks like a pocket pistol.' }));
    expect(nd.rows[0]).not.toHaveProperty('damage');
    expect(nd.rows[0]).not.toHaveProperty('deals_no_damage');
    expect(nd.rows[0]).toMatchObject({ skill: 'Handgun', counterpart: 'Pocket Pistol' });
    expect(nd.unresolvedNames).toEqual(['[EXAMPLE] Glow Repeater']);
  });

  it('never inherits alt_fire or quality; inherits ammo_type and hands', () => {
    const r = finish(exotic({ description: 'A pocket pistol.' })).rows[0];
    expect(r).toMatchObject({ ammo_type: 'bullet', hands: 1, magazine: 9, quality: 'average' });
    expect(r).not.toHaveProperty('alt_fire');
  });

  it('only a printed quality counts (#598); past the 4000-char cap it is average; ordinary rows get none', () => {
    expect(finish(exotic({ quality: 'average', description: 'It is an Excellent Quality pocket pistol.' })).rows[0])
      .toMatchObject({ quality: 'excellent' });
    expect(finish(exotic({ notes: 'A Poor  Quality copy.' })).rows[0]).toMatchObject({ quality: 'poor' });
    expect(finish(exotic({ quality: 'excellent', description: 'A pocket pistol.' })).rows[0]).toMatchObject({ quality: 'average' }); // #598
    expect(finish(exotic({ description: 'x'.repeat(4000) + ' Excellent Quality' })).rows[0]).toMatchObject({ quality: 'average' });
    const plain = finishWeaponRows([{ ...POCKET }], []).rows[0];
    expect(plain).not.toHaveProperty('quality');
    expect(plain).toEqual(POCKET);
  });

  it('an LLM quality on an ordinary row is dropped (AS6)', () => {
    const r = finishWeaponRows([{ ...SCATTER, quality: 'excellent' }, { ...HEAVY, type: 'melee', quality: 'poor' }], []);
    expect(r.rows[0]).not.toHaveProperty('quality');
    expect(r.rows[1]).not.toHaveProperty('quality');
    expect(r.rows[0]).toEqual(SCATTER);
  });

  it('a candidate failing the weapons guard lends nothing and is no key; the exotic is listed, not dropped', () => {
    const bad = { ...POCKET, hands: 3 };
    const r = finish(exotic({ description: 'A pocket pistol.' }), [bad]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).not.toHaveProperty('counterpart');
    expect(r.rows[0]).not.toHaveProperty('damage');
    expect(r.unresolvedNames).toEqual(['[EXAMPLE] Glow Repeater']);
    // the next valid key still resolves (a bad first copy does not shadow a later good one)
    expect(finish(exotic({ description: 'A pocket pistol.' }), [bad, POCKET]).rows[0]).toMatchObject({ counterpart: 'Pocket Pistol', hands: 1 });
  });

  it('this run\'s rows are candidates before the caller\'s; first key wins', () => {
    const local = { ...POCKET, damage: '2d4' };
    const r = finishWeaponRows([local, exotic({ description: 'A pocket pistol.' })], [POCKET]);
    expect(r.rows[1]).toMatchObject({ damage: '2d4' });
  });

  it('bounds: an empty folded name is no key; 500 candidates used; the 201st exotic is listed, not filled; 50 names', () => {
    const blank = { ...POCKET, name: '!!!' };
    expect(finish(exotic({ description: 'a ! b' }), [blank]).rows[0]).not.toHaveProperty('counterpart');
    const cands = Array.from({ length: 600 }, (_, i) => ({ ...POCKET, name: `Gun ${i}` }));
    expect(MAX_COUNTERPART_CANDIDATES).toBe(500);
    expect(finish(exotic({ description: 'like gun 499' }), cands).rows[0]).toMatchObject({ counterpart: 'Gun 499' });
    expect(finish(exotic({ description: 'like gun 500' }), cands).rows[0]).not.toHaveProperty('counterpart');
    const many = Array.from({ length: MAX_EXOTICS_RESOLVED + 1 }, (_, i) => exotic({ name: `X${i}`, description: 'A pocket pistol.' }));
    const r = finishWeaponRows(many, [POCKET]);
    expect(r.rows[MAX_EXOTICS_RESOLVED - 1]).toMatchObject({ counterpart: 'Pocket Pistol' });
    expect(r.rows[MAX_EXOTICS_RESOLVED]).not.toHaveProperty('counterpart');
    expect(r.rows[MAX_EXOTICS_RESOLVED]).not.toHaveProperty('damage');
    expect(r.unresolvedNames).toEqual([`X${MAX_EXOTICS_RESOLVED}`]);
    const unresolved = finishWeaponRows(Array.from({ length: 60 }, (_, i) => exotic({ name: `N${i}` })), []);
    expect(unresolved.unresolvedNames).toHaveLength(MAX_METADATA_NAMES);
  });
});
