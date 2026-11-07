// Issue #286 (plan: .omc/02_plans/resolved/issue-286.md, Phase 5).
import { armorSections } from './armorSections';

const SHIELD = { name: 'Bulletproof Shield', hp: 10, covers: ['body'] };
const KEVLAR = { name: 'Kevlar', sp: 11, covers: ['body'] };
const HELMET = { name: 'Helmet', sp: 11, covers: ['head'] };

describe('armorSections', () => {
  it('puts shields only in the shields section', () => {
    expect(armorSections([SHIELD, KEVLAR, HELMET])).toEqual({
      head: [HELMET],
      body: [KEVLAR],
      shields: [SHIELD],
    });
  });

  it('lists either-slot armor under both head and body', () => {
    const either = { name: 'Light Armorjack', sp: 7, covers: ['head', 'body'] };
    const sections = armorSections([either]);
    expect(sections.head).toEqual([either]);
    expect(sections.body).toEqual([either]);
    expect(sections.shields).toEqual([]);
  });

  it('treats an entry with an explicit sp: undefined key and hp as a shield', () => {
    // Market CatalogEntry copies sp explicitly, so a shield entry has an sp key set to undefined
    const entry = { name: 'Bulletproof Shield', sp: undefined, hp: 10, covers: ['body'] };
    expect(armorSections([entry])).toEqual({ head: [], body: [], shields: [entry] });
  });
});
