// #486: reading a printed starting kit against the catalog (Core PDF p.99, p.104, p.118). Invented rows and texts only.
import { describe, it, expect } from 'vitest';
import { completeKit, emptyKitChoices, KIT_UNPICKED, kitItems, kitPicks, roleKit, type KitCatalog, type KitItem } from './roleKits.js';
import type { RoleTemplate } from '../types/gamedata.js';

const named = (...names: string[]) => names.map((name) => ({ name, cost: 10 }));
const catalog = {
  weapons: named('Drill Pistol', 'Heavy Drill Pistol', 'Drill Blade', 'Drill Launcher'),
  armor: [{ name: 'Quilt', sp: 7, covers: ['head', 'body'], penalty: 0 }, { name: 'Tin Lid', hp: 10, covers: ['body'], penalty: 0 }],
  cyberware: [
    { name: 'Spine', humanity_loss: '2d6', type: 'neuralware' }, { name: 'Tap', humanity_loss: '1d6', type: 'neuralware', description: 'A reflex Tap wire' },
    { name: 'Hook', humanity_loss: '1d6', type: 'neuralware' }, { name: 'Glow', humanity_loss: '0', type: 'fashionware' },
  ],
  gear: named('Pocket Lamp', 'Radio Scanner / Player', 'Fold Ladder', 'Fold Chair', 'Agent'),
  fashion: ['Plain Weave', 'Loud'].flatMap((style) => ['Top', 'Bottoms', 'Footwear', 'Contact Lenses'].map((category) => ({ name: `${style} ${category}`, style, category }))),
  programs: [{ name: 'Deck (Plain)', type: 'cyberdeck', slots: 7 }, { name: 'Deck (Fine)', type: 'cyberdeck', slots: 9 }, { name: 'Wall', type: 'defender' }, { name: 'Spike', type: 'attacker' }],
  ammunition: [
    { name: 'Plain Ammunition', cost_unit: 'per_10_units', compatible_ammo_types: ['bullet', 'slug', 'shell'] },
    { name: 'Smoke Ammunition', cost_unit: 'per_unit', compatible_ammo_types: ['grenade'] },
  ],
} as unknown as KitCatalog;

const rows = (over: { weapons?: string; outfit?: string; cyberware?: string; loss?: number } = {}): RoleTemplate[] => [
  { name: 'a', role: 'Solo', kind: 'kit-weapons', text: over.weapons ?? 'Drill Blade' },
  { name: 'b', role: 'Solo', kind: 'kit-outfit', text: over.outfit ?? 'Agent' },
  { name: 'c', role: 'Solo', kind: 'kit-cyberware', text: over.cyberware ?? 'Glow', humanity_loss: over.loss ?? 0 },
];
const show = (i: KitItem) => [i.name, i.quantity > 1 ? `x${i.quantity}` : '', i.ammo_type ?? '', i.slot ? `@${i.slot}` : ''].filter(Boolean).join(' ');
const read = (part: 'weapons' | 'outfit' | 'cyberware', text: string, loss?: number) =>
  roleKit(rows({ [part]: text, loss }), 'Solo', catalog)?.[part].map((e) => e.map(show).join(' | '));

describe('roleKit', () => {
  it('weapons: longest name, counts, pick-one entries, ammunition lots and worn armor', () => {
    expect(read('weapons', 'Heavy Drill Pistol or Drill Blade x2 Plain VH Pistol Ammunition x50 Quilt Body Armor (SP7) Quilt Head Armor (SP7)'))
      .toEqual(['Heavy Drill Pistol | Drill Blade x2', 'Plain Ammunition x5 very_heavy_pistol', 'Quilt @body', 'Quilt @head']);
    expect(read('weapons', 'Drill Launcher or Tin Lid Smoke Grenade x2 Plain Shotgun Shell Ammunition x20')).toEqual(['Drill Launcher | Tin Lid', 'Smoke Ammunition x2 grenade', 'Plain Ammunition x2 shell']);
    expect(read('weapons', 'Plain H Pistol Ammunition x50 Plain Rifle Ammunition x20')).toEqual(['Plain Ammunition x5 heavy_pistol', 'Plain Ammunition x2 rifle']);
    // an armor piece without a location takes the one that is left
    expect(read('weapons', 'Drill Blade Quilt Body Armor (SP7) Quilt (SP7)')).toEqual(['Drill Blade', 'Quilt @body', 'Quilt @head']);
    // the printed text of the ammunition tells which weapon it is for
    expect(roleKit(rows({ weapons: 'Plain M Pistol Ammunition x50' }), 'Solo', catalog)!.weapons[0][0].label).toBe('Plain M Pistol Ammunition x50');
  });

  it.each([
    ['an unknown weapon', 'Drill Blade Moon Laser'], ['another printed SP', 'Quilt Body Armor (SP11)'],
    ['rounds for a pistol of no size', 'Plain Pistol Ammunition x50'], ['rounds that are no whole lot', 'Plain Rifle Ammunition x15'], ['ammunition of an unclear type', 'Plain Moon Ammunition x50'],
    ['an open or', 'Drill Blade or'], ['a count without an item', 'x2 Drill Blade'], ['a count of 0', 'Drill Blade x0'],
    ['a count over the purchase cap', 'Drill Blade x999'], ['two pieces without a location', 'Quilt Quilt'],
    ['an ambiguous short name', 'Drill'], ['two counts', 'Drill Blade x2 x3'],
  ])('weapons with %s are no kit', (_label, text) => {
    expect(read('weapons', text)).toBeUndefined();
  });

  it('outfit: fashion by style, decks by slots, programs, short names, and unlisted items as printed', () => {
    expect(read('outfit', 'Agent, Pocket Lamp x3 Lucky Coin x2 Plain Weave: Top x4, Contact Lenses Loud: Footwear'))
      .toEqual(['Agent', 'Pocket Lamp x3', 'Lucky Coin x2', 'Plain Weave Top x4', 'Plain Weave Contact Lenses', 'Loud Footwear']);
    expect(read('outfit', 'Cyberdeck (7 Slots) Program: Wall Program: Wall or Spike Agent')).toEqual(['Deck (Plain)', 'Wall', 'Wall | Spike', 'Agent']);
    expect(read('outfit', 'Radio Scanner/Player Pocket Lam')).toEqual(['Radio Scanner / Player', 'Pocket Lamp']);
    expect(read('outfit', 'Cyberdeck (8 Slots)')).toBeUndefined();
    expect(read('outfit', 'Program: Moonbeam')).toBeUndefined();
  });

  it('cyberware: every choice costs the printed Humanity; a descriptive word after a name is not an item', () => {
    expect(read('cyberware', 'Tap reflex wire or Hook Spine', 10)).toEqual(['Tap | Hook', 'Spine']);
    expect(read('cyberware', 'Tap Spine', 11)).toBeUndefined();
    expect(read('cyberware', 'Hook x2', 6)).toEqual(['Hook x2']); // a count multiplies the loss
    expect(read('cyberware', 'Hook x2', 3)).toBeUndefined();
    expect(read('cyberware', 'Tap or Glow Spine', 10)).toBeUndefined(); // the options cost different Humanity
    expect(read('cyberware', 'Spine Moon Chip', 7)).toBeUndefined();
  });

  it('needs all three tables of the role', () => {
    expect(roleKit(rows(), 'Solo', catalog)).toBeDefined();
    expect(roleKit(rows(), 'Media', catalog)).toBeUndefined();
    expect(roleKit(rows().slice(1), 'Solo', catalog)).toBeUndefined();
  });

  it('stays fast on the longest text the guard allows', () => {
    const start = performance.now();
    for (const text of ['a '.repeat(750), 'Drill '.repeat(250), 'Plain '.repeat(250), 'x9 '.repeat(500)]) {
      for (const part of ['weapons', 'outfit', 'cyberware'] as const) read(part, text);
    }
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('kit choices', () => {
  const kit = roleKit(rows({ weapons: 'Drill Blade or Drill Pistol Tin Lid Drill Launcher or Drill Blade' }), 'Solo', catalog)!;
  it('each pick-one entry takes exactly one option', () => {
    expect(kitPicks(kit, 'weapons')).toHaveLength(2);
    const open = emptyKitChoices(kit);
    expect(open).toEqual({ weapons: [KIT_UNPICKED, KIT_UNPICKED], outfit: [], cyberware: [] });
    expect(kitItems(kit, open, 'weapons').map(show)).toEqual(['Tin Lid']);
    expect(completeKit(kit, open)).toBeUndefined();
    expect(completeKit(kit, { ...open, weapons: [1, 0] })!.map(show)).toEqual(['Drill Pistol', 'Tin Lid', 'Drill Launcher', 'Agent', 'Glow']);
  });

  it.each([
    [undefined], [null], ['x'], [[]], [{}], [{ weapons: [1, 0] }], [{ weapons: [1], outfit: [], cyberware: [] }], [{ weapons: [1, 0, 0], outfit: [], cyberware: [] }],
    [{ weapons: [1, 2], outfit: [], cyberware: [] }], [{ weapons: [1, '0'], outfit: [], cyberware: [] }], [{ weapons: [1, 0.5], outfit: [], cyberware: [] }],
    [{ weapons: [1, 0], outfit: [0], cyberware: [] }], [Object.create({ weapons: [1, 0], outfit: [], cyberware: [] })],
  ])('refuses untrusted choices %j', (choices) => {
    expect(completeKit(kit, choices)).toBeUndefined();
  });
});
