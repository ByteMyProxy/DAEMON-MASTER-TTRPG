import { slotArmors } from './armorSlots';

const mk = (name: string, covers: ('head' | 'body')[], extra: Record<string, unknown> = {}) =>
  ({ name, covers, ...extra }) as never;

describe('slotArmors (#267)', () => {
  const kevlar = mk('Kevlar', ['head', 'body'], { sp: 7 });
  const helmet = mk('Helmet', ['head'], { sp: 11 });
  const vest = mk('Vest', ['body'], { sp: 11 });
  // Core Rulebook: shields use HP and are carried in addition to worn armor, never a head/body slot item
  const shield = mk('Bulletproof Shield', ['body'], { hp: 10 });

  it('either-slot armor appears in both lists', () => {
    expect(slotArmors([kevlar], 'head')).toEqual([kevlar]);
    expect(slotArmors([kevlar], 'body')).toEqual([kevlar]);
  });
  it('head-only and body-only armor appear only in their slot', () => {
    expect(slotArmors([helmet, vest], 'head')).toEqual([helmet]);
    expect(slotArmors([helmet, vest], 'body')).toEqual([vest]);
  });
  it('a shield (hp, no sp) is never offered as head or body armor', () => {
    expect(slotArmors([shield, vest], 'body')).toEqual([vest]);
    expect(slotArmors([shield], 'head')).toEqual([]);
  });
  it('items without covers are excluded', () => {
    expect(slotArmors([mk('Odd', [] , { sp: 3 })], 'body')).toEqual([]);
  });
});
