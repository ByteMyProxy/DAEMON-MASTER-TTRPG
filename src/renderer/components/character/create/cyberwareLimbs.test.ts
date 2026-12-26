// Issue #477 Phase 5 (plan .omc/02_plans/resolved/issue-477.md): wizard cyberlimb helpers over the derived rules.
// Invented `[EXAMPLE]` rows shaped like the live catalog; real names only where a name rule keys on them
// (Cyberarm, Cyberleg, Neural Link, Standard Hand/Foot). Expected values are literals.
import { describe, it, expect } from 'vitest';
import {
  foundationCapacity, makeCyberwareLookup, readCyberware, seededInstallColumns, type CyberwareRowInput,
} from '@shared/data/cyberwareInstall';
import type { CharacterCyberware } from '@shared/types/character';
import type { Cyberware } from '@shared/types/gamedata';
import {
  blockCapacity, borgwareBlockReason, crossSlotsIn, cyberwarePrereqProblems, naturalLimbBlocked, naturalLimbOptions, optionCost,
  optionsFor, rekeyIntoLimbOnAdd, rekeyNaturalOnRemove, usedSlotsIn, withoutSecondSpeedware,
} from './cyberwareLimbs';
import { initialWizardState, type WizardState } from './wizardState';

const row = (r: Record<string, unknown>) =>
  ({ humanity_loss: '0', cost: 100, install: 'clinic', type: 'cyberlimbs', ...r }) as unknown as Cyberware;

const ARM = row({ name: 'Cyberarm', foundational: true, slots_provided: 4, limb_type: 'arm' });
const LEG = row({ name: 'Cyberleg', foundational: true, limb_type: 'leg' });
const LINK = row({ name: 'Neural Link', type: 'neuralware', foundational: true, slots_provided: 5 });
const COVER = row({ name: '[EXAMPLE] Chrome Skin', requires: 'Cyberarm or Cyberleg', limb_type: 'covering', slot_cost: 0 });
const SHIELD = row({ name: '[EXAMPLE] Hardened Weave', requires: 'Cyberarm or Cyberleg', limb_type: 'both' });
const SPURS = row({ name: '[EXAMPLE] Knuckle Spurs', meat_limb: true, limb_type: 'arm', slot_cost: 1 });
const CLAW = row({ name: '[EXAMPLE] Claw Kit', meat_limb: true, limb_type: 'arm' });
const TALON = row({ name: '[EXAMPLE] Talon Kit', meat_limb: true, limb_type: 'leg' });
const HAND = row({ name: 'Standard Hand', meat_limb: true, limb_type: 'arm' });
const FOOT = row({ name: 'Standard Foot', meat_limb: true, limb_type: 'leg' });
const GRIP = row({ name: '[EXAMPLE] Grip Weave', requires: 'Neural Link', meat_limb: true, limb_type: 'arm' });
const SWAP = row({ name: '[EXAMPLE] Swap Mount', limb_type: 'arm' });
const OPT_A = row({ name: '[EXAMPLE] Arm Option A', limb_type: 'arm', slot_cost: 1 });
const OPT_B = row({ name: '[EXAMPLE] Arm Option B', limb_type: 'arm', slot_cost: 1 });
const OPT_C = row({ name: '[EXAMPLE] Arm Option C', limb_type: 'arm', slot_cost: 1 });
const OPT_D = row({ name: '[EXAMPLE] Arm Option D', limb_type: 'arm', slot_cost: 1 });
const OPT_E = row({ name: '[EXAMPLE] Arm Option E', limb_type: 'arm', slot_cost: 1 });
const KIT = row({ name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', description: 'Multiple installations stack.' });
const FRAME = row({ name: '[EXAMPLE] Frame Omega', type: 'borgware', requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits' });

const CATALOG = [ARM, LEG, LINK, COVER, SHIELD, SPURS, CLAW, TALON, HAND, FOOT, GRIP, SWAP, OPT_A, OPT_B, OPT_C, OPT_D,
  OPT_E, KIT, FRAME];
const lookup = makeCyberwareLookup(CATALOG);

const cw = (name: string, extra: Partial<CharacterCyberware> = {}): CharacterCyberware =>
  ({ name, type: 'cyberlimbs', humanity_cost: 0, active: true, ...extra });

function stateWith(cyberware: CharacterCyberware[], stats: Record<string, unknown> = {}): WizardState {
  return {
    ...initialWizardState,
    character: {
      ...initialWizardState.character,
      stats: { ...initialWizardState.character.stats!, ...stats } as WizardState['character']['stats'],
      cyberware,
    },
  };
}

const names = (rows: readonly Cyberware[]) => rows.map((r) => r.name);

describe('foundation capacity (R-A6)', () => {
  it('Cyberleg without slots_provided is 3 and Cyberarm is 4', () => {
    expect(foundationCapacity({ name: 'Cyberleg', foundational: true })).toBe(3);
    expect(foundationCapacity({ name: 'Cyberarm', foundational: true })).toBe(4);
    expect(blockCapacity(lookup, 'Cyberleg')).toBe(3);
  });

  it('a catalog slots_provided of 10 wins; 99 is dropped and the name fallback applies', () => {
    const ten = makeCyberwareLookup([{ name: 'Cyberarm', foundational: true, slots_provided: 10 }]);
    const bad = makeCyberwareLookup([{ name: 'Cyberarm', foundational: true, slots_provided: 99 }]);
    expect(foundationCapacity(ten('Cyberarm')!)).toBe(10);
    expect(foundationCapacity(bad('Cyberarm')!)).toBe(4);
    expect(blockCapacity(ten, 'Cyberarm')).toBe(10);
    expect(blockCapacity(bad, 'Cyberarm')).toBe(4);
  });
});

describe('slot counting from the derived rules (R-A1)', () => {
  const children = [HAND, OPT_A, OPT_B, OPT_C, OPT_D].map((r) => cw(r.name, { installed_in: 'Cyberarm:left' }));

  it('Standard Hand plus four 1-slot options fill a Cyberarm exactly (4/4, no overflow)', () => {
    expect(usedSlotsIn(children, lookup)).toBe(4);
    expect(blockCapacity(lookup, 'Cyberarm')).toBe(4);
    const state = stateWith([cw('Cyberarm', { location: 'left' }), ...children]);
    expect(cyberwarePrereqProblems(state, lookup)).toBe(0);
  });

  it('a fifth 1-slot option no longer fits', () => {
    const free = blockCapacity(lookup, 'Cyberarm') - usedSlotsIn(children, lookup);
    expect(optionCost(lookup, OPT_E.name) <= free).toBe(false);
  });

  it('the live-shaped grip (Neural Link cross slot) costs 0 in the arm', () => {
    expect(optionCost(lookup, GRIP.name)).toBe(0);
    expect(optionCost(lookup, COVER.name)).toBe(0);
    expect(optionCost(lookup, SHIELD.name)).toBe(1);
    const grip = cw(GRIP.name, { installed_in: 'natural-arm:left' });
    expect(crossSlotsIn('Neural Link', [cw('Neural Link'), grip], lookup)).toBe(1);
    expect(crossSlotsIn('Neural Link', [cw('Neural Link')], lookup)).toBe(0);
  });
});

describe('over-full foundations (#704)', () => {
  const EYE = row({ name: '[EXAMPLE] Eye', type: 'cyberoptics', foundational: true, slots_provided: 1, max_per_character: 2 });
  const SOCKET = row({ name: '[EXAMPLE] Socket', type: 'neuralware', requires: 'Neural Link', chipware_socket: true });
  const chips = ['A', 'B'].map((n) => row({ name: `[EXAMPLE] Chip ${n}`, requires: SOCKET.name, chipware: true }));
  const lenses = ['A', 'B'].map((n) => row({ name: `[EXAMPLE] Lens ${n}`, type: 'cyberoptics', requires: EYE.name }));
  const gland = row({ name: '[EXAMPLE] Gland', type: 'internal', slot_cost: 4 });
  const skins = ['A', 'B'].map((n) => row({ name: `[EXAMPLE] Skin ${n}`, type: 'external', slot_cost: 4 }));
  const more = makeCyberwareLookup([...CATALOG, EYE, SOCKET, ...chips, ...lenses, gland, ...skins]);
  const problems = (...c: CharacterCyberware[]) => cyberwarePrereqProblems(stateWith(c), more);
  const link = cw('Neural Link');
  const socket = cw(SOCKET.name, { installed_in: 'Neural Link' });
  const chip = (n: 0 | 1) => cw(chips[n].name, { installed_in: SOCKET.name });

  it('one chip fits a socket', () => {
    expect(problems(link, socket, chip(0))).toBe(0);
    expect(problems(link, socket, chip(0), chip(1))).toBe(1);
  });

  it('each side of a sided foundation counts on its own', () => {
    const eye = (location: 'left' | 'right') => cw(EYE.name, { location });
    const lens = (n: 0 | 1, side: string) => cw(lenses[n].name, { installed_in: `${EYE.name}:${side}` });
    expect(problems(eye('left'), eye('right'), lens(0, 'left'), lens(1, 'right'))).toBe(0);
    expect(problems(eye('left'), eye('right'), lens(0, 'left'), lens(1, 'left'))).toBe(1);
  });

  it('each body location counts its own slots by slot cost (#544)', () => {
    const skin = (n: 0 | 1) => cw(skins[n].name);
    expect(problems(cw(gland.name), skin(0))).toBe(0);
    expect(problems(cw(gland.name), skin(0), skin(1))).toBe(1);
  });
});

describe('only one Speedware (#548)', () => {
  const nerve = row({ name: '[EXAMPLE] Nerve', type: 'neuralware', requires: 'Neural Link', description: 'Always-on Speedware. [EXAMPLE]' });
  const coil = row({ name: '[EXAMPLE] Coil', type: 'neuralware', requires: 'Neural Link', description: 'Speedware. [EXAMPLE]' });
  const catalog = [LINK, nerve, coil];
  const speed = makeCyberwareLookup(catalog);
  const link = cw('Neural Link');
  const inLink = (name: string) => cw(name, { installed_in: 'Neural Link' });
  const offered = (...c: CharacterCyberware[]) => withoutSecondSpeedware(catalog, c, speed).map((c) => c.name);

  it('with one in the build the other is not offered', () => {
    expect(offered(link)).toEqual(['Neural Link', nerve.name, coil.name]);
    expect(offered(link, inLink(coil.name))).toEqual(['Neural Link', coil.name]);
  });

  it('a build with two is a problem', () => {
    expect(cyberwarePrereqProblems(stateWith([link, inLink(nerve.name)]), speed)).toBe(0);
    expect(cyberwarePrereqProblems(stateWith([link, inLink(nerve.name), inLink(coil.name)]), speed)).toBe(1);
  });
});

describe('optionsFor / naturalLimbOptions', () => {
  it('Cyberarm offers the covering, shielding, meat arm option, Standard Hand and Swap Mount, not the leg option', () => {
    const arm = names(optionsFor('Cyberarm', CATALOG, lookup));
    for (const n of [COVER.name, SHIELD.name, SPURS.name, HAND.name, SWAP.name]) expect(arm).toContain(n);
    expect(arm).not.toContain(TALON.name);
    expect(arm).not.toContain(FOOT.name);
  });

  it('Cyberleg offers the covering, shielding and Standard Foot', () => {
    const leg = names(optionsFor('Cyberleg', CATALOG, lookup));
    for (const n of [COVER.name, SHIELD.name, FOOT.name, TALON.name]) expect(leg).toContain(n);
    expect(leg).not.toContain(SPURS.name);
  });

  it('natural arm options are the meat arm rows only', () => {
    const arm = names(naturalLimbOptions('arm', CATALOG, lookup));
    expect(arm).toEqual(expect.arrayContaining([SPURS.name, CLAW.name, HAND.name, GRIP.name]));
    expect(arm).not.toContain(TALON.name);
    expect(arm).not.toContain(COVER.name);
    expect(arm).not.toContain(SWAP.name);
  });
});

describe('naturalLimbBlocked', () => {
  it('a non-standard piece blocks that side only; Standard Hand never does', () => {
    expect(naturalLimbBlocked('arm', 'left', [cw(SPURS.name, { installed_in: 'natural-arm:left' })], lookup)).toBe(true);
    expect(naturalLimbBlocked('arm', 'left', [cw(HAND.name, { installed_in: 'natural-arm:left' })], lookup)).toBe(false);
    expect(naturalLimbBlocked('arm', 'right', [cw(SPURS.name, { installed_in: 'natural-arm:left' })], lookup)).toBe(false);
  });
});

describe('re-key lists (R-A9, C1, C3)', () => {
  it('a removed Cyberarm keeps Standard Hand and the first meat arm piece, never the leg option', () => {
    const list = [
      cw('Cyberarm', { location: 'left' }),
      cw(HAND.name, { installed_in: 'Cyberarm:left' }),
      cw(SPURS.name, { installed_in: 'Cyberarm:left' }),
      cw(CLAW.name, { installed_in: 'Cyberarm:left' }),
      cw(COVER.name, { installed_in: 'Cyberarm:left' }),
      cw(TALON.name, { installed_in: 'Cyberarm:left' }),
    ];
    expect(rekeyNaturalOnRemove('Cyberarm', 'left', list, lookup)).toEqual(['Standard Hand', '[EXAMPLE] Knuckle Spurs']);
  });

  it('adding a Cyberleg takes only the natural leg entries of its side', () => {
    const list = [
      cw(SPURS.name, { installed_in: 'natural-arm:left' }),
      cw(TALON.name, { installed_in: 'natural-leg:left' }),
      cw(FOOT.name, { installed_in: 'natural-leg:right' }),
    ];
    expect(rekeyIntoLimbOnAdd('Cyberleg', 'left', list, lookup)).toEqual([TALON.name]);
  });
});

describe('borgwareBlockReason (R-A7)', () => {
  const frame = { name: FRAME.name };
  it('reads the build stats and the selected cyberware', () => {
    expect(borgwareBlockReason(frame, stateWith([cw(KIT.name), cw(KIT.name)], { BODY: 7 }), lookup)).toBe('stat');
    expect(borgwareBlockReason(frame, stateWith([cw(KIT.name)], { BODY: 8 }), lookup)).toBe('needs');
    expect(borgwareBlockReason(frame, stateWith([cw(KIT.name), cw(KIT.name)], { BODY: 8 }), lookup)).toBeNull();
    expect(borgwareBlockReason(frame, stateWith([cw(KIT.name), cw(KIT.name)], { BODY: '8' }), lookup)).toBe('stat');
  });
});

describe('seed round trip', () => {
  it('a natural-limb token seeds its side and seeded rows read valid', () => {
    expect(seededInstallColumns({ installed_in: 'natural-arm:left', active: true })).toEqual({ equipped: 1, slot: 'left' });
    const seeded = (id: string, name: string, data: Record<string, unknown>, ts: string): CyberwareRowInput => {
      const full = { humanity_cost: 0, active: true, ...data };
      const cols = seededInstallColumns(full);
      return { id, item_name: name, item_data: JSON.stringify(full), equipped: cols.equipped, slot: cols.slot, acquired_at: ts };
    };
    const states = readCyberware([
      seeded('a', 'Cyberleg', { location: 'left' }, '2026-01-01T00:00:01.000Z'),
      seeded('b', COVER.name, { installed_in: 'Cyberleg:left' }, '2026-01-01T00:00:02.000Z'),
      seeded('c', SPURS.name, { installed_in: 'natural-arm:right' }, '2026-01-01T00:00:03.000Z'),
    ], lookup);
    const by = (id: string) => states.find((s) => s.id === id)!;
    expect(by('b')).toMatchObject({ installed: true, side: 'left', working: true });
    expect(by('b').inactiveReason).toBeUndefined();
    expect(by('c')).toMatchObject({ installed: true, side: 'right', working: true });
    expect(by('c').inactiveReason).toBeUndefined();
  });
});

it('an array adds its slots to the block it is in and takes none (#554)', () => {
  const SUITE = row({ name: 'Cyberaudio Suite', type: 'cyberaudio', foundational: true, slots_provided: 3 });
  const ARRAY = row({ name: '[EXAMPLE] Array', type: 'borgware', requires: 'Cyberaudio Suite',
    description: '[EXAMPLE] Whoever wears it can install 5 additional Cyberaudio Options, and it does not take up a Cyberaudio Option Slot.' });
  const look = makeCyberwareLookup([SUITE, ARRAY]);
  const child = { name: ARRAY.name, installed_in: SUITE.name } as unknown as CharacterCyberware;
  expect([blockCapacity(look, SUITE.name), blockCapacity(look, SUITE.name, [child]), optionCost(look, ARRAY.name)]).toEqual([3, 8, 0]);
  expect(optionsFor(SUITE.name, [SUITE, ARRAY], look)).toEqual([ARRAY]);
});

it('a piece without its foundation or its partner is a problem, a natural-limb piece is not (#559)', () => {
  const SOLE = row({ name: '[EXAMPLE] Sticky Sole', requires: 'two Cyberlegs', paired: true, limb_type: 'leg' });
  const look = makeCyberwareLookup([...CATALOG, SOLE]);
  const problems = (...build: CharacterCyberware[]) => cyberwarePrereqProblems(stateWith(build), look);
  const leg = (side: 'left' | 'right') => [cw(LEG.name, { location: side }), cw(SOLE.name, { installed_in: `Cyberleg:${side}` })];
  expect(problems(...leg('left'), ...leg('right'))).toBe(0);
  expect(problems(...leg('right'))).toBe(1);
  expect(problems(cw(OPT_A.name, { installed_in: 'Cyberarm:left' }))).toBe(1);
  expect(problems(cw(SPURS.name, { installed_in: 'natural-arm:left' }))).toBe(0);
});
