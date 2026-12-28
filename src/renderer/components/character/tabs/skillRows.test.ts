// Issue #259 2b-12: SkillsTab rows and spend payloads per the "Skill naming rules".
// Costs: Typical 20 x next level (printed p.411), (x2) 40 x next level (md :15708).
import { describe, it, expect } from 'vitest';
import { buildSkillRows, spendPayload, skillUpgradeOptions } from './skillRows';
import { SKILL_PRICE_UNKNOWN, buildSkillCatalogMap, buildSpecialisedName } from '@shared/rules/improvement';

const CATALOG = [
  { name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'x' },
  { name: 'Martial Arts', stat: 'DEX', category: 'fighting', description: 'x', cost_multiplier: 2 },
  { name: 'Language', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Local Expert', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Science', stat: 'INT', category: 'education', description: 'x' },
  { name: 'Play Instrument', stat: 'TECH', category: 'technique', description: 'x' },
];

const byName = (rows: ReturnType<typeof buildSkillRows>, name: string) => rows.filter(r => r.name === name);

describe('buildSkillRows', () => {
  it('the catalog Language row shows the stored Language (Streetslang) level and spends under that name', () => {
    const rows = buildSkillRows(CATALOG, [{ name: 'Language (Streetslang)', level: 3, stat: 'INT' }]);
    const lang = rows.filter(r => r.spendName === 'Language (Streetslang)');
    expect(lang).toHaveLength(1);
    expect(lang[0].level).toBe(3);
    expect(lang[0].cost).toBe(80);
    expect(byName(rows, 'Language')).toHaveLength(0);
  });

  it('with no stored Streetslang the Language row shows 0 and spends Language (Streetslang)', () => {
    const rows = buildSkillRows(CATALOG, []);
    const lang = rows.filter(r => r.spendName === 'Language (Streetslang)');
    expect(lang).toHaveLength(1);
    expect(lang[0].level).toBe(0);
    expect(lang[0].buyable).toBe(true);
    expect(rows.some(r => r.spendName === 'Language')).toBe(false);
    expect(rows.find(r => r.spendName === 'Local Expert (Your Home)')?.level).toBe(0);
  });

  it('a legacy stored bare Language 1 is its own extra row', () => {
    const rows = buildSkillRows(CATALOG, [{ name: 'Language', level: 1, stat: 'INT' }]);
    expect(rows.filter(r => r.spendName === 'Language')).toHaveLength(1);
    expect(rows.find(r => r.spendName === 'Language')?.level).toBe(1);
    expect(rows.find(r => r.spendName === 'Language (Streetslang)')?.level).toBe(0);
  });

  it('Streetslang 2 + Cultural Origin 4 + Language (Japanese) 1 => three rows with levels 2, 4, 1', () => {
    const rows = buildSkillRows(CATALOG, [
      { name: 'Language (Streetslang)', level: 2, stat: 'INT' },
      { name: 'Language (Based on Cultural Origin)', level: 4, stat: 'INT' },
      { name: 'Language (Japanese)', level: 1, stat: 'INT' },
    ]);
    const langs = rows.filter(r => r.spendName.startsWith('Language'));
    expect(langs.map(r => [r.spendName, r.level])).toEqual([
      ['Language (Streetslang)', 2],
      ['Language (Based on Cultural Origin)', 4],
      ['Language (Japanese)', 1],
    ]);
    expect(new Set(rows.map(r => r.key)).size).toBe(rows.length);
  });

  it('a Martial Arts (Karate) 3 row costs 160 (x2)', () => {
    const rows = buildSkillRows(CATALOG, [{ name: 'Martial Arts (Karate)', level: 3, stat: 'DEX' }]);
    const karate = rows.find(r => r.spendName === 'Martial Arts (Karate)')!;
    expect(karate.mult).toBe(2);
    expect(karate.cost).toBe(160);
  });

  it('unmatched Science / Martial Arts / Play Instrument rows are not buyable; a stored bare Martial Arts 2 has to be named first (#496)', () => {
    const rows = buildSkillRows(CATALOG, []);
    for (const name of ['Science', 'Martial Arts', 'Play Instrument']) {
      const row = rows.find(r => r.spendName === name)!;
      expect(row.buyable).toBe(false);
      expect(row.hint).toBe('choose a specialisation: Add specialised skill');
      expect(spendPayload(row)).toBeNull();
    }
    const stored = buildSkillRows(CATALOG, [{ name: 'Martial Arts', level: 2, stat: 'DEX' }]);
    const ma = stored.find(r => r.spendName === 'Martial Arts')!;
    expect(ma).toMatchObject({ buyable: false, unnamed: true, level: 2, hint: 'name this skill first' });
    expect(spendPayload(ma)).toBeNull();
    expect(rows.some(r => r.unnamed)).toBe(false);
  });

  it('a Level-10 row has cost null and no payload', () => {
    const rows = buildSkillRows(CATALOG, [{ name: 'Brawling', level: 10, stat: 'DEX' }]);
    const row = rows.find(r => r.spendName === 'Brawling')!;
    expect(row.cost).toBeNull();
    expect(spendPayload(row)).toBeNull();
  });

  it('a held skill the catalog does not list has no price and cannot be raised (#629)', () => {
    const rows = buildSkillRows(CATALOG.filter((s) => s.name !== 'Martial Arts' && s.name !== 'Science'), [
      { name: '[EXAMPLE] Homebrew', level: 4, stat: 'INT' },
      { name: 'Martial Arts (Karate)', level: 2, stat: 'DEX' },
      { name: 'Science', level: 3, stat: 'INT' },
      { name: '[EXAMPLE] Mastered', level: 10, stat: 'INT' },
    ]);
    const row = (name: string) => rows.find((r) => r.spendName === name)!;
    for (const name of ['[EXAMPLE] Homebrew', 'Martial Arts (Karate)']) {
      expect(row(name)).toMatchObject({ cost: null, buyable: false, unpriced: true, hint: SKILL_PRICE_UNKNOWN });
      expect(row(name).unnamed).toBeUndefined();
      expect(spendPayload(row(name))).toBeNull();
    }
    expect(row('Science')).toMatchObject({ unnamed: true, buyable: false, hint: 'name this skill first' });
    expect(row('Science').unpriced).toBeUndefined();
    expect(row('[EXAMPLE] Mastered').cost).toBeNull();
    expect(row('[EXAMPLE] Mastered').unpriced).toBeUndefined();
    expect(row('Brawling').unpriced).toBeUndefined();
  });

  it('skips null entries and non-string names; matches case-insensitively and keeps the stored name', () => {
    const rows = buildSkillRows(CATALOG, [null, { name: 5, level: 2 }, { name: 'brawling', level: 4, stat: 'DEX' }]);
    const brawl = rows.filter(r => r.spendName.toLowerCase() === 'brawling');
    expect(brawl).toHaveLength(1);
    expect(brawl[0].spendName).toBe('brawling');
    expect(brawl[0].level).toBe(4);
    expect(brawl[0].cost).toBe(100);
  });
});

describe('skillUpgradeOptions (OverviewTab)', () => {
  it('drops null costs and sorts by cost', () => {
    const map = buildSkillCatalogMap(CATALOG);
    const options = skillUpgradeOptions([
      { name: 'Brawling', level: 10, stat: 'DEX' },
      { name: 'Martial Arts (Karate)', level: 2, stat: 'DEX' },
      { name: 'Science', level: 1, stat: 'INT' },
      { name: '[EXAMPLE] Homebrew', level: 1, stat: 'INT' }, // not in the catalog: no price (#629)
      { name: 'Language (Streetslang)', level: 4, stat: 'INT' },
      null,
    ], map);
    expect(options).toEqual([
      { label: 'Language (Streetslang) (4→5)', cost: 100 },
      { label: 'Martial Arts (Karate) (2→3)', cost: 120 },
    ]);
  });
});

describe('spendPayload', () => {
  it('includes skill_stat only when from === 0', () => {
    const rows = buildSkillRows(CATALOG, [{ name: 'Brawling', level: 4, stat: 'DEX' }]);
    expect(spendPayload(rows.find(r => r.spendName === 'Brawling')!)).toEqual({
      skill_name: 'Brawling', skill_level_from: 4, skill_level_to: 5, cost: 100,
    });
    expect(spendPayload(rows.find(r => r.spendName === 'Language (Streetslang)')!)).toEqual({
      skill_name: 'Language (Streetslang)', skill_stat: 'INT', skill_level_from: 0, skill_level_to: 1, cost: 20,
    });
  });
});

describe('buildSpecialisedName (Add specialised skill)', () => {
  it('builds Language (Japanese)', () => {
    expect(buildSpecialisedName('Language', 'Japanese', [])).toBe('Language (Japanese)');
  });

  it('rejects invalid input and already-held names', () => {
    expect(buildSpecialisedName('Handgun', 'x', [])).toBeNull();
    expect(buildSpecialisedName('Language', '', [])).toBeNull();
    expect(buildSpecialisedName('Language', 'a(b)', [])).toBeNull();
    expect(buildSpecialisedName('Language', 'a'.repeat(101), [])).toBeNull();
    expect(buildSpecialisedName('Language', 'japanese', [{ name: 'Language (Japanese)' }])).toBeNull();
  });
});
