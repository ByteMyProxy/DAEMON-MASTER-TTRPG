// Issue #477 Phase 2 (plan .omc/02_plans/resolved/issue-477.md): the install engine over derived prerequisite rules.
// Rows are shaped like the live catalog rows with invented `[EXAMPLE]` names; real names appear only where a name rule
// keys on them (Cyberarm, Cyberleg, Neural Link, Standard Hand/Foot, Sensor Array). Expected values are literals.
import {
  cachedCyberwareLookup,
  fitsFoundation,
  foundationCapacity,
  foundationInstances,
  hostsOf,
  installCandidates,
  lookupResolverStats,
  makeCyberwareLookup,
  PREREQ_BUDGET_LOG,
  PREREQ_RESOLVER_BUDGET,
  readCyberware,
  validateInstall,
  type CyberwareLookup,
  type CyberwareRowInput,
  type CyberwareState,
} from './cyberwareInstall.js';

const ARM = { name: 'Cyberarm', foundational: true, slots_provided: 4, type: 'cyberlimbs', limb_type: 'arm' };
const LEG = { name: 'Cyberleg', foundational: true, slots_provided: 3, type: 'cyberlimbs', limb_type: 'leg' };
const LINK = { name: 'Neural Link', foundational: true, slots_provided: 5 };
const COVER = { name: '[EXAMPLE] Chrome Skin', type: 'cyberlimbs', requires: 'Cyberarm or Cyberleg', limb_type: 'covering', slot_cost: 0 };
const SHIELD = { name: '[EXAMPLE] Hardened Weave', type: 'cyberlimbs', requires: 'Cyberarm or Cyberleg', limb_type: 'both' };
const KIT = { name: '[EXAMPLE] Muscle Graft Kit', type: 'borgware', description: 'Multiple installations stack.' };
const FRAME = { name: '[EXAMPLE] Frame Omega', type: 'borgware', requires: 'BODY 8 and 2 [EXAMPLE] Muscle Graft Kits' };
const FRAME_BAD = { name: '[EXAMPLE] Frame Broken', type: 'borgware', requires: 'BODY 8 and [EXAMPLE] Unknown' };
const SPURS = { name: '[EXAMPLE] Knuckle Spurs', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 2 };
const CLAW = { name: '[EXAMPLE] Claw Kit', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm' };
const BIG = { name: '[EXAMPLE] Heavy Ram', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 5 };
const TALON = { name: '[EXAMPLE] Talon Kit', type: 'cyberlimbs', meat_limb: true, limb_type: 'leg' };
const HAND = { name: 'Standard Hand', type: 'cyberlimbs', meat_limb: true, limb_type: 'arm' };
const FOOT = { name: 'Standard Foot', type: 'cyberlimbs', meat_limb: true, limb_type: 'leg' };
const GRIP = { name: '[EXAMPLE] Grip Weave', type: 'cyberlimbs', requires: 'Neural Link', meat_limb: true, limb_type: 'arm' };
const SWAP = { name: '[EXAMPLE] Swap Mount', type: 'cyberlimbs', limb_type: 'arm' };
const BRACE = { name: '[EXAMPLE] Odd Brace', type: 'cyberlimbs', requires: 'Cyberarm and BODY 30', meat_limb: true, limb_type: 'arm' };
const TWIN = { name: '[EXAMPLE] Twin Plating', type: 'cyberlimbs', paired: true, requires: 'Cyberarm or Cyberleg', limb_type: 'covering', slot_cost: 0 };
const HUB_A = { name: '[EXAMPLE] Hub A', foundational: true, slots_provided: 2 };
const HUB_B = { name: '[EXAMPLE] Hub B', foundational: true, slots_provided: 2 };
const PLUG = { name: '[EXAMPLE] Hub Plug', requires: '[EXAMPLE] Hub A or [EXAMPLE] Hub B' };

const CATALOG = [ARM, LEG, LINK, COVER, SHIELD, KIT, FRAME, FRAME_BAD, SPURS, CLAW, BIG, TALON, HAND, FOOT, GRIP, SWAP,
  BRACE, TWIN, HUB_A, HUB_B, PLUG];
const lookup = makeCyberwareLookup(CATALOG);

let tick = 0;
function row(id: string, name: string, equipped: 0 | 1, slot: string | null, data: object | null = null): CyberwareRowInput {
  tick += 1;
  return {
    id, item_name: name, item_data: data === null ? null : JSON.stringify(data), equipped, slot,
    acquired_at: `2026-01-01T00:00:${String(tick).padStart(2, '0')}.000Z`,
  };
}
function read(rows: CyberwareRowInput[], l: CyberwareLookup = lookup): CyberwareState[] {
  return readCyberware(rows, l);
}
function byId(states: CyberwareState[], id: string): CyberwareState {
  const s = states.find(x => x.id === id);
  if (!s) throw new Error(`no state ${id}`);
  return s;
}
function inst(states: CyberwareState[], key: string) {
  return foundationInstances(states).find(f => f.key === key);
}

beforeEach(() => { tick = 0; });

describe('#477 covering (either limb, 0 slots)', () => {
  it('with only a Cyberleg on the left it installs into the leg and uses 0 slots', () => {
    const states = read([row('leg-l', 'Cyberleg', 1, 'left'), row('cov', COVER.name, 0, null)]);
    expect(validateInstall(states, 'cov', 'left')).toEqual({ ok: true, side: 'left', host: 'Cyberleg' });
    const after = read([row('leg-l', 'Cyberleg', 1, 'left'), row('cov', COVER.name, 1, 'left')]);
    expect(byId(after, 'cov')).toMatchObject({ parentKey: 'Cyberleg:left', working: true });
    expect(inst(after, 'Cyberleg:left')).toMatchObject({ used: 0, capacity: 3 });
  });

  it('with a Cyberarm and a Cyberleg on the left the host must be chosen', () => {
    const states = read([row('arm-l', 'Cyberarm', 1, 'left'), row('leg-l', 'Cyberleg', 1, 'left'), row('cov', COVER.name, 0, null)]);
    expect(validateInstall(states, 'cov', 'left')).toEqual({ ok: false, reason: 'host_required' });
    expect(validateInstall(states, 'cov', 'left', { host: 'Cyberleg' })).toEqual({ ok: true, side: 'left', host: 'Cyberleg' });
    expect(validateInstall(states, 'cov', 'left', { host: 'cyberleg' })).toEqual({ ok: true, side: 'left', host: 'Cyberleg' });
    expect(validateInstall(states, 'cov', 'left', { host: 'Neural Link' })).toEqual({ ok: false, reason: 'host_not_allowed' });
  });

  it('a stored row reads into the host its installed_in names; missing or wrong-side reads invalid_placement', () => {
    const base = () => [row('arm-l', 'Cyberarm', 1, 'left'), row('leg-l', 'Cyberleg', 1, 'left')];
    const leg = read([...base(), row('cov', COVER.name, 1, 'left', { installed_in: 'Cyberleg:left' })]);
    expect(byId(leg, 'cov')).toMatchObject({ parentKey: 'Cyberleg:left', working: true });
    tick = 0;
    const missing = read([...base(), row('cov', COVER.name, 1, 'left')]);
    expect(byId(missing, 'cov')).toMatchObject({ installed: true, working: false, inactiveReason: 'invalid_placement' });
    tick = 0;
    const wrong = read([...base(), row('cov', COVER.name, 1, 'left', { installed_in: 'Cyberleg:right' })]);
    expect(byId(wrong, 'cov')).toMatchObject({ installed: true, working: false, inactiveReason: 'invalid_placement' });
  });

  it('installCandidates lists it under both Cyberarm and Cyberleg', () => {
    const states = read([row('cov', COVER.name, 0, null)]);
    expect(installCandidates(states, { parentName: 'Cyberarm', side: 'left' }).map(s => s.id)).toEqual(['cov']);
    expect(installCandidates(states, { parentName: 'Cyberleg', side: 'right' }).map(s => s.id)).toEqual(['cov']);
    expect(installCandidates(states, { parentName: 'Neural Link', side: null })).toEqual([]);
  });
});

describe('#477 shielding (either limb, default 1 slot)', () => {
  it('uses 1 slot of the chosen limb', () => {
    const states = read([row('arm-l', 'Cyberarm', 1, 'left'), row('sh', SHIELD.name, 1, 'left')]);
    expect(byId(states, 'sh')).toMatchObject({ parentKey: 'Cyberarm:left', working: true });
    expect(inst(states, 'Cyberarm:left')).toMatchObject({ used: 1, free: 3 });
  });
});

describe('#477 frame (STAT minimum plus other cyberware)', () => {
  const kits = (n: number) => Array.from({ length: n }, (_, i) => row(`kit-${i}`, KIT.name, 1, null));

  it('checks the STAT: unknown without stats or with a string, too low below the minimum', () => {
    const states = read([...kits(2), row('frame', FRAME.name, 0, null)]);
    expect(validateInstall(states, 'frame')).toEqual({ ok: false, reason: 'stat_unknown' });
    expect(validateInstall(states, 'frame', undefined, { stats: { BODY: 7 } })).toEqual({ ok: false, reason: 'stat_too_low' });
    expect(validateInstall(states, 'frame', undefined, { stats: { BODY: '8' } })).toEqual({ ok: false, reason: 'stat_unknown' });
    expect(validateInstall(states, 'frame', undefined, { stats: { BODY: 21 } })).toEqual({ ok: false, reason: 'stat_unknown' });
  });

  it('needs two kits: one -> requirement_missing, two -> ok and unsided', () => {
    const one = read([...kits(1), row('frame', FRAME.name, 0, null)]);
    expect(validateInstall(one, 'frame', undefined, { stats: { BODY: 8 } })).toEqual({ ok: false, reason: 'requirement_missing' });
    tick = 0;
    const two = read([...kits(2), row('frame', FRAME.name, 0, null)]);
    expect(validateInstall(two, 'frame', undefined, { stats: { BODY: 8 } })).toEqual({ ok: true, side: null });
    expect(validateInstall(two, 'frame', 'left', { stats: { BODY: 8 } })).toEqual({ ok: false, reason: 'side_not_allowed' });
  });

  it('an installed frame reads requirement_missing after a kit is uninstalled, and stays installed', () => {
    const states = read([row('kit-0', KIT.name, 1, null), row('kit-1', KIT.name, 0, null), row('frame', FRAME.name, 1, null)]);
    expect(byId(states, 'frame')).toMatchObject({ installed: true, working: false, inactiveReason: 'requirement_missing' });
    tick = 0;
    const full = read([...kits(2), row('frame', FRAME.name, 1, null)]);
    expect(byId(full, 'frame')).toMatchObject({ working: true });
  });

  it('an unreadable frame prerequisite refuses the install', () => {
    const states = read([...kits(2), row('bad', FRAME_BAD.name, 0, null)]);
    expect(validateInstall(states, 'bad', undefined, { stats: { BODY: 9 } })).toEqual({ ok: false, reason: 'requirement_unreadable' });
  });

  it('(R-A4) needs count by meaning key, excluding destroyed rows (read time and install time agree)', () => {
    const plural = '[EXAMPLE] Muscle Graft Kits';
    const met = read([row('k1', plural, 1, null), row('k2', plural, 1, null), row('frame', FRAME.name, 1, null)]);
    expect(byId(met, 'frame')).toMatchObject({ working: true });
    tick = 0;
    const broken = read([row('k1', plural, 1, null), row('k2', plural, 1, null, { destroyed: true }), row('frame', FRAME.name, 1, null)]);
    expect(byId(broken, 'frame')).toMatchObject({ working: false, inactiveReason: 'requirement_missing' });
    tick = 0;
    const toInstall = read([row('k1', plural, 1, null), row('k2', plural, 1, null, { destroyed: true }), row('frame', FRAME.name, 0, null)]);
    expect(validateInstall(toInstall, 'frame', undefined, { stats: { BODY: 8 } })).toEqual({ ok: false, reason: 'requirement_missing' });
  });

  it('(security review) an unreadable or unplaced row never satisfies another row\'s needs (read and install agree)', () => {
    const odd = { name: '[EXAMPLE] Odd Kit', type: 'borgware', requires: 'BODY 3 and [EXAMPLE] Nothing Known' };
    const brace = { name: '[EXAMPLE] Arm Brace', type: 'cyberlimbs', requires: 'Cyberarm' };
    const needOdd = { name: '[EXAMPLE] Odd Frame', type: 'borgware', requires: 'BODY 2 and [EXAMPLE] Odd Kit' };
    const needBrace = { name: '[EXAMPLE] Brace Frame', type: 'borgware', requires: 'BODY 2 and [EXAMPLE] Arm Brace' };
    const l = makeCyberwareLookup([ARM, odd, brace, needOdd, needBrace]);

    const unreadable = read([row('odd', odd.name, 1, null), row('f1', needOdd.name, 1, null)], l);
    expect(byId(unreadable, 'odd')).toMatchObject({ working: false, inactiveReason: 'requirement_missing' });
    expect(byId(unreadable, 'f1')).toMatchObject({ working: false, inactiveReason: 'requirement_missing' });
    tick = 0;
    const unreadableInstall = read([row('odd', odd.name, 1, null), row('f1', needOdd.name, 0, null)], l);
    expect(validateInstall(unreadableInstall, 'f1', undefined, { stats: { BODY: 9 } })).toEqual({ ok: false, reason: 'requirement_missing' });

    tick = 0;
    const unplaced = read([row('br', brace.name, 1, 'left'), row('f2', needBrace.name, 1, null)], l);
    expect(byId(unplaced, 'br')).toMatchObject({ working: false, inactiveReason: 'parent_missing' });
    expect(byId(unplaced, 'f2')).toMatchObject({ working: false, inactiveReason: 'requirement_missing' });
    tick = 0;
    const unplacedInstall = read([row('br', brace.name, 1, 'left'), row('f2', needBrace.name, 0, null)], l);
    expect(validateInstall(unplacedInstall, 'f2', undefined, { stats: { BODY: 9 } })).toEqual({ ok: false, reason: 'requirement_missing' });

    tick = 0;
    const placed = read([row('arm', 'Cyberarm', 1, 'left'), row('br', brace.name, 1, 'left'), row('f2', needBrace.name, 1, null)], l);
    expect(byId(placed, 'f2')).toMatchObject({ working: true });
  });

  it('(security review) an unsided host whose name ends in ":left" is read from installed_in as that host, not as a side', () => {
    const rig = { name: '[EXAMPLE] Rig:left', foundational: true, slots_provided: 2 };
    const plug = { name: '[EXAMPLE] Twin Plug', requires: '[EXAMPLE] Hub A or [EXAMPLE] Rig:left' };
    const l = makeCyberwareLookup([HUB_A, rig, plug]);
    const states = read([
      row('a', HUB_A.name, 1, null), row('r', rig.name, 1, null),
      row('p', plug.name, 1, null, { installed_in: '[EXAMPLE] Rig:left' }),
    ], l);
    expect(byId(states, 'p')).toMatchObject({ working: true });
    expect(byId(states, 'p').inactiveReason).toBeUndefined();
  });
});

describe('#477 meat-limb option (cyberlimb if present, else the natural limb)', () => {
  it('with a Cyberarm on the left it goes into the arm and uses its slots', () => {
    const states = read([row('arm-l', 'Cyberarm', 1, 'left'), row('sp', SPURS.name, 0, null)]);
    expect(validateInstall(states, 'sp', 'left')).toEqual({ ok: true, side: 'left', host: 'Cyberarm' });
    tick = 0;
    const after = read([row('arm-l', 'Cyberarm', 1, 'left'), row('sp', SPURS.name, 1, 'left')]);
    expect(byId(after, 'sp')).toMatchObject({ parentKey: 'Cyberarm:left', working: true });
    expect(inst(after, 'Cyberarm:left')).toMatchObject({ used: 2 });
  });

  it('without a Cyberarm it goes into the natural left arm', () => {
    const states = read([row('sp', SPURS.name, 0, null)]);
    expect(validateInstall(states, 'sp', 'left')).toEqual({ ok: true, side: 'left' });
    tick = 0;
    const after = read([row('sp', SPURS.name, 1, 'left')]);
    expect(byId(after, 'sp')).toMatchObject({ parentKey: null, working: true });
  });

  it('a natural limb holds one piece: a second is refused, and a stored second reads invalid_placement', () => {
    const states = read([row('sp', SPURS.name, 1, 'left'), row('claw', CLAW.name, 0, null)]);
    expect(validateInstall(states, 'claw', 'left')).toEqual({ ok: false, reason: 'natural_limb_taken' });
    expect(validateInstall(states, 'claw', 'right')).toEqual({ ok: true, side: 'right' });
    tick = 0;
    const stored = read([row('sp', SPURS.name, 1, 'left'), row('claw', CLAW.name, 1, 'left')]);
    expect(byId(stored, 'sp')).toMatchObject({ working: true });
    expect(byId(stored, 'claw')).toMatchObject({ installed: true, working: false, inactiveReason: 'invalid_placement' });
  });

  it('Standard Hand does not count toward the one piece', () => {
    const states = read([row('hand', 'Standard Hand', 1, 'left'), row('sp', SPURS.name, 0, null)]);
    expect(validateInstall(states, 'sp', 'left')).toEqual({ ok: true, side: 'left' });
    tick = 0;
    const both = read([row('sp', SPURS.name, 1, 'left'), row('hand', 'Standard Hand', 1, 'left')]);
    expect(byId(both, 'sp').working).toBe(true);
    expect(byId(both, 'hand').working).toBe(true);
    tick = 0;
    const handAfter = read([row('sp', SPURS.name, 1, 'left'), row('hand', 'Standard Hand', 0, null)]);
    expect(validateInstall(handAfter, 'hand', 'left')).toEqual({ ok: true, side: 'left' });
  });

  it('natural limbs are keyed by side and kind: an arm option and a leg option on the left are both valid', () => {
    const states = read([row('sp', SPURS.name, 1, 'left'), row('tal', TALON.name, 1, 'left')]);
    expect(byId(states, 'sp').working).toBe(true);
    expect(byId(states, 'tal').working).toBe(true);
  });

  it('a Cyberarm installed on that side later takes the stored natural option', () => {
    const states = read([row('sp', SPURS.name, 1, 'left'), row('arm-l', 'Cyberarm', 1, 'left')]);
    expect(byId(states, 'sp')).toMatchObject({ parentKey: 'Cyberarm:left', working: true });
  });
});

describe('#477 natural option over a Cyberarm install (replaces cyberwareInstall.test.ts:180-193)', () => {
  it('a natural option of cost 5 blocks a Cyberarm on its side only', () => {
    const states = read([row('big', BIG.name, 1, 'left'), row('arm', 'Cyberarm', 0, null)]);
    expect(validateInstall(states, 'arm', 'left')).toEqual({ ok: false, reason: 'limb_options_overflow' });
    expect(validateInstall(states, 'arm', 'right')).toEqual({ ok: true, side: 'right' });
  });

  it('(R-A8) a medical-grade Cyberarm is never refused for limb_options_overflow', () => {
    const states = read([row('big', BIG.name, 1, 'left'), row('arm', 'Cyberarm', 0, null, { medical_grade: true })]);
    expect(validateInstall(states, 'arm', 'left')).toEqual({ ok: true, side: 'left' });
  });

  it('a leg option does not count against a Cyberarm (rekeyed by limb kind)', () => {
    const legLookup = makeCyberwareLookup([ARM, { ...TALON, slot_cost: 9 }]);
    const states = read([row('tal', TALON.name, 1, 'left'), row('arm', 'Cyberarm', 0, null)], legLookup);
    expect(validateInstall(states, 'arm', 'left')).toEqual({ ok: true, side: 'left' });
  });
});

describe('#477 Standard Foot and Cyberleg capacity', () => {
  it('Standard Foot in a Cyberleg uses 0 of 3 slots; a Cyberleg without slots_provided has capacity 3', () => {
    const bare = makeCyberwareLookup([{ name: 'Cyberleg', foundational: true }, FOOT]);
    expect(foundationCapacity(bare('Cyberleg')!)).toBe(3);
    const states = read([row('leg-l', 'Cyberleg', 1, 'left'), row('foot', 'Standard Foot', 1, 'left')], bare);
    expect(byId(states, 'foot')).toMatchObject({ parentKey: 'Cyberleg:left', working: true });
    expect(inst(states, 'Cyberleg:left')).toMatchObject({ used: 0, capacity: 3 });
  });
});

describe('#477 Subdermal-shaped option (Neural Link slot, arm placement)', () => {
  it('derives an arm host, a Neural Link cross slot and slot cost 0', () => {
    expect(lookup(GRIP.name)).toMatchObject({ hosts: ['Cyberarm'], cross_slots: ['Neural Link'], slot_cost: 0, natural_limb: 'arm' });
  });

  it('without a Neural Link it is refused: cross_slot_missing', () => {
    const states = read([row('grip', GRIP.name, 0, null)]);
    expect(validateInstall(states, 'grip', 'left')).toEqual({ ok: false, reason: 'cross_slot_missing' });
  });

  it('with a Neural Link and a Cyberarm it goes into the arm at 0 arm slots and takes 1 Neural Link slot', () => {
    const states = read([row('arm-l', 'Cyberarm', 1, 'left'), row('nl', 'Neural Link', 1, null), row('grip', GRIP.name, 1, 'left')]);
    expect(byId(states, 'grip')).toMatchObject({ parentKey: 'Cyberarm:left', working: true });
    expect(inst(states, 'Cyberarm:left')).toMatchObject({ used: 0 });
    expect(inst(states, 'Neural Link')).toMatchObject({ used: 1 });
  });

  it('with a Neural Link and no Cyberarm it goes into the natural arm and takes 1 Neural Link slot', () => {
    const states = read([row('nl', 'Neural Link', 1, null), row('grip', GRIP.name, 1, 'left')]);
    expect(byId(states, 'grip')).toMatchObject({ parentKey: null, working: true });
    expect(inst(states, 'Neural Link')).toMatchObject({ used: 1 });
  });
});

describe('#477 Quick-Change-shaped option (limb_type arm, no requires)', () => {
  it('needs a Cyberarm', () => {
    const none = read([row('swap', SWAP.name, 0, null)]);
    expect(validateInstall(none, 'swap', 'left')).toEqual({ ok: false, reason: 'parent_missing' });
    tick = 0;
    const withArm = read([row('arm-l', 'Cyberarm', 1, 'left'), row('swap', SWAP.name, 0, null)]);
    expect(validateInstall(withArm, 'swap', 'left')).toEqual({ ok: true, side: 'left', host: 'Cyberarm' });
  });
});

describe('#477 borgware one only (AS4)', () => {
  it('a second Sensor Array is refused; a catalog max_per_character 2 wins', () => {
    const one = makeCyberwareLookup([{ name: 'Sensor Array', type: 'borgware' }]);
    const states = read([row('s1', 'Sensor Array', 1, null), row('s2', 'Sensor Array', 0, null)], one);
    expect(validateInstall(states, 's2')).toEqual({ ok: false, reason: 'max_per_character' });
    tick = 0;
    const two = makeCyberwareLookup([{ name: 'Sensor Array', type: 'borgware', max_per_character: 2 }]);
    const states2 = read([row('s1', 'Sensor Array', 1, null), row('s2', 'Sensor Array', 0, null)], two);
    expect(validateInstall(states2, 's2')).toEqual({ ok: true, side: null });
  });
});

describe('#477 unreadable prerequisites (R-A3, C4)', () => {
  it('an installed unreadable row reads requirement_missing with slot NULL and with slot left next to a Cyberarm', () => {
    const nul = read([row('brace', BRACE.name, 1, null)]);
    expect(byId(nul, 'brace')).toMatchObject({ installed: true, working: false, inactiveReason: 'requirement_missing', parentKey: null });
    tick = 0;
    const left = read([row('arm-l', 'Cyberarm', 1, 'left'), row('brace', BRACE.name, 1, 'left')]);
    expect(byId(left, 'brace')).toMatchObject({ installed: true, working: false, inactiveReason: 'requirement_missing', parentKey: null });
    expect(inst(left, 'Cyberarm:left')).toMatchObject({ used: 0 });
  });

  it('takes no natural-limb place: a later natural option on that side is still valid', () => {
    const states = read([row('brace', BRACE.name, 1, 'left'), row('sp', SPURS.name, 1, 'left')]);
    expect(byId(states, 'brace').inactiveReason).toBe('requirement_missing');
    expect(byId(states, 'sp').working).toBe(true);
    tick = 0;
    const toInstall = read([row('brace', BRACE.name, 1, 'left'), row('sp', SPURS.name, 0, null)]);
    expect(validateInstall(toInstall, 'sp', 'left')).toEqual({ ok: true, side: 'left' });
  });

  it('validateInstall answers requirement_unreadable whatever the side', () => {
    const states = read([row('arm-l', 'Cyberarm', 1, 'left'), row('brace', BRACE.name, 0, null)]);
    for (const side of [undefined, 'left', 'right'] as const) {
      expect(validateInstall(states, 'brace', side)).toEqual({ ok: false, reason: 'requirement_unreadable' });
    }
  });
});

describe('#477 resolver budget (R-S1, C5)', () => {
  it('after the budget is spent exact names still resolve and meaning-key rows fail closed; the log prints once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const spenders = Array.from({ length: 12 }, (_, i) => ({ name: `[EXAMPLE] Spender ${i}`, requires: `[EXAMPLE] Nope ${i}` }));
      const l = makeCyberwareLookup([
        ARM, KIT, ...spenders,
        { name: '[EXAMPLE] Late Arm Option', requires: 'Cyberarm' },
        { name: '[EXAMPLE] Late Frame', requires: 'BODY 6 and [EXAMPLE] Muscle Graft Kits' },
      ], { budget: 10 });
      expect(lookupResolverStats(l)).toEqual({ meaningCalls: 10, spent: true });
      expect(l('[EXAMPLE] Late Arm Option')).toMatchObject({ hosts: ['Cyberarm'] });
      expect(l('[EXAMPLE] Late Arm Option')?.requires_unreadable).toBeUndefined();
      expect(l('[EXAMPLE] Late Frame')).toMatchObject({ requires_unreadable: true });
      expect(warn.mock.calls.filter(c => c[0] === PREREQ_BUDGET_LOG)).toHaveLength(1);

      // C5: a catalog-miss row's own requires resolves through the catalog without the spent build budget.
      const states = readCyberware([row('own', '[EXAMPLE] Own Frame', 0, null, { requires: 'BODY 6 and [EXAMPLE] Muscle Graft Kits' })], l);
      expect(byId(states, 'own').rules).toMatchObject({
        needs: [{ name: '[EXAMPLE] Muscle Graft Kit', count: 1 }], stat_min: [{ stat: 'BODY', min: 6 }],
      });
      expect(byId(states, 'own').rules.requires_unreadable).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it('a 5000-row adversarial catalog stays within PREREQ_RESOLVER_BUDGET and fails closed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const requires = Array(12).fill('[EXAMPLE] qq').join(' and ');
      expect(requires.length).toBeLessThanOrEqual(200);
      const rows = Array.from({ length: 5000 }, (_, i) => ({ name: `[EXAMPLE] Row ${i}`, requires }));
      const l = makeCyberwareLookup(rows);
      const stats = lookupResolverStats(l)!;
      expect(stats.meaningCalls).toBeLessThanOrEqual(PREREQ_RESOLVER_BUDGET);
      expect(stats.spent).toBe(true);
      expect(l('[EXAMPLE] Row 4999')).toMatchObject({ requires_unreadable: true });
      expect(rows.every(r => l(r.name)?.requires_unreadable === true)).toBe(true);
      expect(warn.mock.calls.filter(c => c[0] === PREREQ_BUDGET_LOG)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('cachedCyberwareLookup builds once per array and rebuilds for a new array', () => {
    const arr = [ARM, COVER];
    const a = cachedCyberwareLookup(arr);
    expect(cachedCyberwareLookup(arr)).toBe(a);
    const b = cachedCyberwareLookup([...arr]);
    expect(b).not.toBe(a);
    expect(a(COVER.name)).toBe(a(COVER.name)); // one rules object per name: built once
  });
});

describe('#477 paired options over the resolved host (R-A8)', () => {
  it('a paired covering with Cyberlegs on both sides and host Cyberleg installs; with one Cyberleg it is pair_needs_two', () => {
    const both = read([row('leg-l', 'Cyberleg', 1, 'left'), row('leg-r', 'Cyberleg', 1, 'right'), row('tw', TWIN.name, 0, null)]);
    expect(validateInstall(both, 'tw', 'left', { host: 'Cyberleg' })).toEqual({ ok: true, side: 'left', host: 'Cyberleg' });
    tick = 0;
    const one = read([row('leg-l', 'Cyberleg', 1, 'left'), row('arm-r', 'Cyberarm', 1, 'right'), row('tw', TWIN.name, 0, null)]);
    expect(validateInstall(one, 'tw', 'left', { host: 'Cyberleg' })).toEqual({ ok: false, reason: 'pair_needs_two' });
  });
});

describe('#477 unsided multi-host placement and installed_in parsing (R-S5)', () => {
  const hubs = () => [row('a', HUB_A.name, 1, null), row('b', HUB_B.name, 1, null)];

  it('a bare installed_in names the unsided host, matched canonically', () => {
    const exact = read([...hubs(), row('p', PLUG.name, 1, null, { installed_in: '[EXAMPLE] Hub B' })]);
    expect(byId(exact, 'p')).toMatchObject({ parentKey: '[EXAMPLE] Hub B', working: true });
    tick = 0;
    const loose = read([...hubs(), row('p', PLUG.name, 1, null, { installed_in: '[EXAMPLE] hub b ' })]);
    expect(byId(loose, 'p')).toMatchObject({ parentKey: '[EXAMPLE] Hub B', working: true });
    tick = 0;
    const toInstall = read([...hubs(), row('p', PLUG.name, 0, null)]);
    expect(validateInstall(toInstall, 'p')).toEqual({ ok: false, reason: 'host_required' });
    expect(validateInstall(toInstall, 'p', undefined, { host: '[EXAMPLE] Hub B' })).toEqual({ ok: true, side: null, host: '[EXAMPLE] Hub B' });
  });

  it('installed_in splits at the last colon', () => {
    const states = read([
      row('arm-r', 'Cyberarm', 1, 'right'), row('leg-r', 'Cyberleg', 1, 'right'),
      row('cov', COVER.name, 1, 'right', { installed_in: 'Cyberleg:left:right' }),
    ]);
    expect(byId(states, 'cov')).toMatchObject({ installed: true, working: false, inactiveReason: 'invalid_placement' });
  });
});

describe('#477 renderer helpers', () => {
  it('hostsOf and fitsFoundation read the derived hosts', () => {
    expect(hostsOf(lookup, COVER.name)).toEqual(['Cyberarm', 'Cyberleg']);
    expect(fitsFoundation(lookup, COVER.name, 'cyberleg')).toBe(true);
    expect(fitsFoundation(lookup, COVER.name, 'Cybereye')).toBe(false);
    expect(fitsFoundation(lookup, SPURS.name, 'Cyberarm')).toBe(true);
    expect(hostsOf(lookup, FRAME.name)).toEqual([]);
  });

  it('fitsFoundation: a covering fits both cyberlimbs, a chipware row fits the Chipware Socket (Market filter)', () => {
    expect(fitsFoundation(lookup, COVER.name, 'Cyberarm')).toBe(true);
    expect(fitsFoundation(lookup, COVER.name, 'Cyberleg')).toBe(true);
    const chip = makeCyberwareLookup([
      { name: 'Chipware Socket', chipware_socket: true },
      { name: '[EXAMPLE] Reflex Chip', chipware: true, requires: 'Chipware Socket' },
    ]);
    expect(fitsFoundation(chip, '[EXAMPLE] Reflex Chip', 'Chipware Socket')).toBe(true);
    expect(fitsFoundation(chip, '[EXAMPLE] Reflex Chip', 'Cyberarm')).toBe(false);
  });
});
