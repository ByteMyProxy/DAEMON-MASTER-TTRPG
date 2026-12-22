// Issue #250 Phases 3 and 5: loader snapshot API.
// Every test loads a fresh module instance (vi.resetModules + dynamic import) so snapshot state
// never leaks between tests.
import { readFileSync } from 'fs';
import { describe, it, expect, vi, afterEach } from 'vitest';

type Loader = typeof import('./GameDataLoader.js');

async function freshLoader(): Promise<Loader> {
  vi.resetModules();
  return import('./GameDataLoader.js');
}

function silenceWarn() {
  return vi.spyOn(console, 'warn').mockImplementation(() => {});
}

afterEach(() => {
  vi.restoreAllMocks();
});

const weapon = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, availability: 'costly', skill: 'Handgun', concealable: true };
const tableWeapon = { name: 'Table Rifle', type: 'ranged', damage: '5d6', rof: 1, cost: 500, availability: 'expensive' };
const armor = { name: 'Test Kevlar', covers: ['head', 'body'], sp: 7, penalty: 0, cost: 50, availability: 'costly' };
const shield = { name: 'Test Shield', covers: ['body'], hp: 10, penalty: 0, cost: 100, availability: 'premium' };
const cyberware = { name: 'Test Link', type: 'neuralware', humanity_loss: '1d6', cost: 500, install: 'clinic', description: 'A link' };
const cyberwareNoDesc = { name: 'Test Socket', type: 'neuralware', humanity_loss: '2', cost: 100, install: 'clinic' };
const gear = { name: 'Test Agent', category: 'electronics', cost: 100, availability: 'costly' };
const fashion = { name: 'Test Jacket', category: 'jacket', style: 'Urban Flash', cost: 20, availability: 'everyday' };
const skill = { name: 'Brawling', stat: 'DEX', category: 'fighting', description: 'Punching' };
const ammo = { name: 'Test Ammo', cost: 10, cost_unit: 'per_10_units', availability: 'everyday', compatible_ammo_types: ['bullet'], effect: 'None' };
const attachment = { name: 'Test Scope', cost: 100, availability: 'costly', slot_cost: 1, eligible_weapons: ['Rifle'], prevents_concealment: false, effect: 'Aim' };
const vehicle = { name: 'Test Bike', cost: 10000, availability: 'luxury' };
const killer = { name: 'Killer', type: 'black_ice', class: 'Anti-Program Black ICE', cost: 1000, availability: 'expensive', slot_cost: 2, stats: { atk: 4, def: 8, rez: 15, per: 4, spd: 4 }, effect: 'Kills programs' };
const eraser = { name: 'Eraser', type: 'booster', class: 'Booster', cost: 20, availability: 'costly', slot_cost: 1, stats: { atk: 0, def: 0, rez: 7 }, effect: '+2 Cloak' };
const deckNoSlotCost = { name: 'Test Deck', type: 'cyberdeck', class: 'Cyberdeck', cost: 500, availability: 'premium', slots: 7 };

function injuryRows() {
  const rows: Array<Record<string, unknown>> = [];
  for (const location of ['body', 'head'] as const) {
    const prefix = location === 'body' ? 'B' : 'H';
    for (let r = 2; r <= 12; r++) {
      rows.push({ name: `${prefix}${r}`, location, roll: r, effect: `${prefix} effect ${r}`, quick_fix: 'Paramedic DV13', treatment: 'Surgery DV15', death_save_penalty: 1 });
    }
  }
  return rows;
}

describe('GameDataLoader snapshot API (#250 phase 3)', () => {
  it('setCatalogSnapshot drops invalid items and reports per-category counts instead of throwing', async () => {
    const L = await freshLoader();
    silenceWarn();
    let report: ReturnType<Loader['setCatalogSnapshot']> | undefined;
    expect(() => {
      report = L.setCatalogSnapshot({ weapons: [weapon, { name: '' }, 42], skills: [skill] });
    }).not.toThrow();
    expect(L.getWeapons()).toHaveLength(1);
    expect(L.getWeapons()[0].name).toBe('Test Pistol');
    expect(report?.dropped.weapons).toBe(2);
    expect(report?.dropped.skills).toBe(0);
    expect(L.getCatalogReport().dropped.weapons).toBe(2);
  });

  it('a non-array category value yields [] without throwing', async () => {
    const L = await freshLoader();
    silenceWarn();
    expect(() => L.setCatalogSnapshot({ weapons: { name: 'not an array' } })).not.toThrow();
    expect(L.getWeapons()).toEqual([]);
  });

  it('setCatalogSnapshot replaces the previous snapshot rather than merging', async () => {
    const L = await freshLoader();
    silenceWarn();
    L.setCatalogSnapshot({
      weapons: [weapon, { ...weapon, name: 'Two' }, { ...weapon, name: 'Three' }],
      skills: [skill],
    });
    expect(L.getWeapons()).toHaveLength(3);
    L.setCatalogSnapshot({ weapons: [{ ...weapon, name: 'Only' }] });
    expect(L.getWeapons().map(w => w.name)).toEqual(['Only']);
    // A category absent from the second payload is emptied, not kept from the first.
    expect(L.getSkills()).toEqual([]);
  });

  it('stores vehicles (#669): getVehicles returns them, the other 10 list accessors return []; an invalid one is dropped and counted', async () => {
    const L = await freshLoader();
    silenceWarn();
    expect(L.setCatalogSnapshot({ vehicles: [vehicle, { ...vehicle, cost: -1 }] }).dropped.vehicles).toBe(1);
    expect(L.getVehicles()).toEqual([vehicle]);
    const lists = [
      L.getWeapons(), L.getArmor(), L.getCyberware(), L.getCriticalInjuries(), L.getSkills(),
      L.getNetrunnerPrograms(), L.getGear(), L.getFashion(), L.getAmmunition(), L.getWeaponAttachments(),
    ];
    expect(lists).toHaveLength(10);
    for (const list of lists) expect(list).toEqual([]);
  });

  it('ignores unexpected top-level keys such as __proto__ and constructor', async () => {
    const L = await freshLoader();
    silenceWarn();
    const protoKeysBefore = Object.keys(Object.prototype);
    const payload = JSON.parse(
      `{"__proto__": {"polluted": true}, "constructor": {"polluted": true}, "toString": [1], "bogus": [1], "weapons": ${JSON.stringify([weapon])}}`,
    );
    expect(Object.prototype.hasOwnProperty.call(payload, '__proto__')).toBe(true);
    const report = L.setCatalogSnapshot(payload);
    expect(L.getWeapons()).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual(protoKeysBefore);
    expect(Object.keys(report.dropped).sort()).toEqual(['weapons']);
  });

  it('accessors keep their signatures: getWeaponByName, getProgramByName, getBlackICEByType (case-insensitive), getCyberwareByCategory', async () => {
    const L = await freshLoader();
    silenceWarn();
    L.setCatalogSnapshot({
      weapons: [weapon],
      programs: [killer, eraser],
      cyberware: [cyberware, { ...cyberware, name: 'Test Eye', type: 'cyberoptics' }, { ...cyberwareNoDesc, requires: 'Test Link' }],
    });
    expect(L.getWeaponByName('Test Pistol')?.damage).toBe('2d6');
    expect(L.getWeaponByName('Nope')).toBeUndefined();
    expect(L.getProgramByName('Eraser')?.type).toBe('booster');
    expect(L.getProgramByName('eraser')).toBeUndefined();
    expect(L.getBlackICEByType('killer')).toEqual(L.getBlackICEByType('Killer'));
    expect(L.getBlackICEByType('KILLER')?.name).toBe('Killer');
    expect(L.getBlackICEByType('Eraser')).toBeUndefined();
    expect(L.getBlackICEByType('Hellhound')).toBeUndefined();
    expect(L.getBlackICE().map(p => p.name)).toEqual(['Killer']);
    expect(L.getProgramsByType('booster').map(p => p.name)).toEqual(['Eraser']);
    expect(L.getCyberwareByCategory('cyberoptics').map(c => c.name)).toEqual(['Test Eye']);
    expect(L.getCyberwareByName('Test Link')?.install).toBe('clinic');
  });

  it('getCriticalInjuries returns a flat array of records and getCriticalInjury(location, roll) looks one up', async () => {
    const L = await freshLoader();
    silenceWarn();
    L.setCatalogSnapshot({ 'critical-injuries': injuryRows() });
    const records = L.getCriticalInjuries();
    expect(records).toHaveLength(22);
    expect(records.every(r => (r.location === 'body' || r.location === 'head') && r.roll >= 2 && r.roll <= 12)).toBe(true);
    expect(L.getCriticalInjury('head', 12).name).toBe('H12');
    expect(L.getCriticalInjury('body', 2).name).toBe('B2');
    // clamp 2-12
    expect(L.getCriticalInjury('body', 1).name).toBe('B2');
    expect(L.getCriticalInjury('head', 99).name).toBe('H12');

    // A missing location+roll throws as before.
    L.setCatalogSnapshot({
      'critical-injuries': [{ name: 'Only Body', location: 'body', roll: 3, effect: 'x', quick_fix: 'N/A', treatment: 'Surgery DV17', death_save_penalty: 0 }],
    });
    expect(L.getCriticalInjuries()).toHaveLength(1);
    expect(L.getCriticalInjury('body', 3).name).toBe('Only Body');
    expect(() => L.getCriticalInjury('head', 3)).toThrow(/No critical injury found for head roll 3/);
  });

  it('the legacy {body,head} injury table is not accepted: getCriticalInjuries() is []', async () => {
    const L = await freshLoader();
    silenceWarn();
    L.setCatalogSnapshot({
      'critical-injuries': { body: { '1': { name: 'B1', effect: 'x', death_save_penalty: 0, treatment_dv: 13 } }, head: {} },
    });
    expect(L.getCriticalInjuries()).toEqual([]);
  });

  it('empty read before hydration returns [] and warns once per category', async () => {
    const L = await freshLoader();
    const warn = silenceWarn();
    warn.mockClear();
    expect(L.getSkills()).toEqual([]);
    expect(L.getSkills()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(L.getWeapons()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('getCatalogReport().hydrated is false until setCatalogSnapshot is called, true afterwards', async () => {
    const L = await freshLoader();
    silenceWarn();
    expect(L.getCatalogReport().hydrated).toBe(false);
    const report = L.setCatalogSnapshot({});
    expect(report.hydrated).toBe(true);
    expect(L.getCatalogReport().hydrated).toBe(true);
  });

  it('keeps shields (hp only), cyberware without description, cyberdecks without slot_cost, weapons without skill/concealable', async () => {
    const L = await freshLoader();
    silenceWarn();
    const report = L.setCatalogSnapshot({
      armor: [armor, shield],
      cyberware: [cyberwareNoDesc],
      programs: [deckNoSlotCost],
      weapons: [tableWeapon],
    });
    expect(L.getArmor().map(a => a.name)).toEqual(['Test Kevlar', 'Test Shield']);
    expect(L.getCyberware().map(c => c.name)).toEqual(['Test Socket']);
    expect(L.getNetrunnerPrograms().map(p => p.name)).toEqual(['Test Deck']);
    expect(L.getWeapons().map(w => w.name)).toEqual(['Table Rifle']);
    expect(report.dropped).toEqual({ armor: 0, cyberware: 0, programs: 0, weapons: 0 });
  });

  it('drops items with negative cost and reports the count', async () => {
    const L = await freshLoader();
    silenceWarn();
    const report = L.setCatalogSnapshot({
      weapons: [weapon, { ...weapon, name: 'Negative Gun', cost: -5 }],
      gear: [gear, { ...gear, name: 'Neg A', cost: -1 }, { ...gear, name: 'Neg B', cost: -100 }],
      ammunition: [ammo],
      'weapon-attachments': [attachment],
    });
    expect(L.getWeapons().map(w => w.name)).toEqual(['Test Pistol']);
    expect(L.getGear().map(g => g.name)).toEqual(['Test Agent']);
    expect(report.dropped.weapons).toBe(1);
    expect(report.dropped.gear).toBe(2);
    expect(report.dropped.ammunition).toBe(0);
    expect(report.dropped['weapon-attachments']).toBe(0);
  });

  it("drops and counts cyberware type 'constructor', fashion style '__proto__', gear category 'constructor', skill category 'toString'", async () => {
    const L = await freshLoader();
    silenceWarn();
    const protoKeysBefore = Object.keys(Object.prototype);
    const report = L.setCatalogSnapshot({
      cyberware: [cyberware, { ...cyberware, name: 'Bad Ware', type: 'constructor' }],
      fashion: [fashion, { ...fashion, name: 'Bad Fashion', style: '__proto__' }],
      gear: [gear, { ...gear, name: 'Bad Gear', category: 'constructor' }],
      skills: [skill, { ...skill, name: 'Bad Skill', category: 'toString' }],
    });
    expect(L.getCyberware().map(c => c.name)).toEqual(['Test Link']);
    expect(L.getFashion().map(f => f.name)).toEqual(['Test Jacket']);
    expect(L.getGear().map(g => g.name)).toEqual(['Test Agent']);
    expect(L.getSkills().map(s => s.name)).toEqual(['Brawling']);
    expect(report.dropped).toEqual({ cyberware: 1, fashion: 1, gear: 1, skills: 1 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual(protoKeysBefore);
  });
});

describe('GameDataLoader static import removal (#250 phase 5)', () => {
  it('GameDataLoader.ts contains no import from ./cyberpunk-red/*.json', () => {
    const source = readFileSync(new URL('./GameDataLoader.ts', import.meta.url), 'utf8');
    expect(source.match(/from\s+['"]\.\/cyberpunk-red\/[^'"]*\.json['"]/g) ?? []).toEqual([]);
  });

  it('snapshot starts empty: every list accessor returns [] before any hydration, and vehicles fill only getVehicles', async () => {
    const L = await freshLoader();
    silenceWarn();
    const lists = () => [
      L.getWeapons(), L.getArmor(), L.getCyberware(), L.getCriticalInjuries(), L.getSkills(),
      L.getNetrunnerPrograms(), L.getGear(), L.getFashion(), L.getAmmunition(), L.getWeaponAttachments(),
    ];
    expect(L.getCatalogReport().hydrated).toBe(false);
    for (const list of lists()) expect(list).toEqual([]);
    expect(L.getVehicles()).toEqual([]);
    L.setCatalogSnapshot({ vehicles: [vehicle] });
    for (const list of lists()) expect(list).toEqual([]);
    expect(L.getVehicles()).toHaveLength(1);
  });
});
