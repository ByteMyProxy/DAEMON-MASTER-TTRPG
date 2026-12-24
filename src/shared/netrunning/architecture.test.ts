import { readNetTables, readFloorEntry, rollFloors, rollShape, type FloorEntry } from './architecture';
import { floorLinks } from './rules';
import { lowestFloors } from './abilities';
import { SYN_NET_ARCHITECTURE } from '../data/__fixtures__/syntheticCatalog';
import type { NetArchitectureRow } from '../types/gamedata';
import type { NetFloor } from '../types/netrun';

const ROWS = SYN_NET_ARCHITECTURE as unknown as NetArchitectureRow[];
/** Answers the given faces in turn, then the lowest face for ever. */
const faces = (...given: number[]) => (min: number, max: number) => {
  const next = given.shift() ?? min;
  if (next < min || next > max) throw new Error(`face ${next} on a die ${min}-${max}`);
  return next;
};
/** Small seeded generator, so a failure can be repeated. */
const seeded = (seed: number) => (min: number, max: number) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return min + Math.floor((seed / 2 ** 32) * (max - min + 1));
};
const asFloors = (labels: string[]) => labels.map((level) => ({ level, floor_type: 'empty', ice: [] })) as NetFloor[];

describe('readFloorEntry', () => {
  it.each([
    ['File DV7', { floor_type: 'file', dv: 7 }],
    ['password DV 11', { floor_type: 'password', dv: 11 }],
    ['Control Node DV9', { floor_type: 'control_node', dv: 9 }],
    ['Raven', { floor_type: 'black_ice', ice: ['raven'] }],
    ['Raven x3', { floor_type: 'black_ice', ice: ['raven', 'raven', 'raven'] }],
    ['Asp x2, Wisp', { floor_type: 'black_ice', ice: ['asp', 'asp', 'wisp'] }],
  ])('%s', (text, want) => expect(readFloorEntry(text)).toEqual({ text, ...want }));

  it.each(['', 'File', 'File DV0', 'File DV31', 'Password DV8 x2', 'Raven x0', 'Raven x11', 'Raven x6, Asp x5', 'Raven,', 'Raven Asp', 'constructor', 'Imp',
    'Demon', `Raven${', Raven'.repeat(5000)}`, `File${' '.repeat(200_000)}DV7`])('%.30s is not read', (text) => expect(readFloorEntry(text)).toBeNull());
});

describe('readNetTables', () => {
  it('has the entries of one rating in roll order', () => {
    const t = readNetTables(ROWS, 'uncommon')!;
    expect([t.lobby.length, t.body.length]).toEqual([6, 16]);
    expect(t.lobby[1]).toEqual({ text: 'Password DV5', floor_type: 'password', dv: 5 });
    expect(t.body[2]).toEqual({ text: 'File DV13', floor_type: 'file', dv: 13 });
  });

  it.each<[string, NetArchitectureRow[]]>([
    ['nothing imported', []],
    ['a Lobby roll missing', ROWS.filter((r) => r.name !== 'Lobby floor, roll 4')],
    ['a Body roll missing', ROWS.filter((r) => r.name !== 'basic floor, roll 18')],
    ['an entry nobody can read', ROWS.map((r) => (r.name === 'basic floor, roll 9' ? { ...r, text: '[EXAMPLE] Goose' } as NetArchitectureRow : r))],
  ])('%s: no tables', (_, rows) => expect(readNetTables(rows, 'basic')).toBeNull());

  it('another rating is not touched by a gap', () => {
    expect(readNetTables(ROWS.filter((r) => r.name !== 'basic floor, roll 18'), 'advanced')).not.toBeNull();
  });
});

describe('rollShape', () => {
  it('3d6 floors and no branch below 7', () => {
    expect(rollShape(faces(2, 3, 4, 6))).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  });

  it('a 7 gives a branch and another roll; the floors are dealt out', () => {
    // 9 floors; 7: branch, 10: branch, 6: stop; main 4 + 1 + 1, three left: main, the first branch, main
    // main 6, a 2 floors long leaves floor 3, b 1 floor leaves floor 2
    expect(rollShape(faces(3, 3, 3, 7, 10, 6, 1, 2, 1, 2, 1))).toEqual(['1', '2', '3', '3b', '4', '4a', '5', '5a', '6']);
  });

  it('a branch is dropped when there are no floors for it', () => {
    expect(rollShape(faces(10, 10, 10), 4)).toEqual(['1', '2', '3', '4']);
    expect(rollShape(faces(10), 5)).toEqual(['1', '2', '3', '3a', '4']);
  });

  it('every shape: exact count, one bottom on the main line, no branch before the third floor, each floor linked as labelled', () => {
    let branched = 0;
    for (let floors = 1; floors <= 20; floors++) for (let seed = 0; seed < 300; seed++) {
      const labels = rollShape(seeded(seed * 21 + floors), floors);
      expect(new Set(labels).size).toBe(floors);
      expect(labels).toHaveLength(floors);
      const main = labels.filter((l) => /^\d+$/.test(l));
      expect(lowestFloors(asFloors(labels)).map((i) => labels[i])).toEqual([main.at(-1)]);
      expect(labels.slice(0, 2)).toEqual(['1', '2'].slice(0, floors));
      const links = floorLinks(asFloors(labels));
      labels.forEach((label, i) => {
        if (i === 0) return;
        const [, depth, branch] = /^(\d+)([a-z]?)$/.exec(label)!;
        const own = `${Number(depth) - 1}${branch}`;
        expect(links[i].map((at) => labels[at])).toEqual([labels.includes(own) ? own : `${Number(depth) - 1}`]);
      });
      if (main.length < floors) branched++;
    }
    expect(branched).toBeGreaterThan(1000);
  });
});

describe('rollFloors', () => {
  const tables = readNetTables(ROWS, 'standard')!;
  const texts = (floors: FloorEntry[]) => floors.map((f) => f.text);

  it('two floors from the Lobby, the rest from the Body table', () => {
    // Lobby 4 and 1; Body 3 and 18
    const floors = rollFloors(tables, ['1', '2', '3', '3a'], faces(4, 1, 1, 1, 1, 6, 6, 6));
    expect(floors).toEqual([
      { level: '1', text: 'Raven', floor_type: 'black_ice', ice: ['raven'] },
      { level: '2', text: 'File DV3', floor_type: 'file', dv: 3 },
      { level: '3', text: 'Skunk x2', floor_type: 'black_ice', ice: ['skunk', 'skunk'] },
      { level: '3a', text: 'File DV9', floor_type: 'file', dv: 9 },
    ]);
  });

  it('a Program or a Password already there is rolled again, over both tables; a File is not', () => {
    // Lobby: Asp, Asp again -> Password DV5. Body 9 = Asp again -> File, then File once more
    const floors = rollFloors(tables, ['1', '2', '3', '4'], faces(5, 5, 2, 3, 3, 3, 1, 1, 3, 1, 1, 3));
    expect(texts(floors)).toEqual(['Asp', 'Password DV5', 'File DV9', 'File DV9']);
  });

  it('an entry printed another way is the same entry', () => {
    const other = { lobby: tables.lobby, body: tables.body.map((e, i) => (i === 0 ? { text: 'raven', floor_type: 'black_ice', ice: ['raven'] } as const : e)) } as typeof tables;
    expect(texts(rollFloors(other, ['1', '2', '3'], faces(4, 1, 1, 1, 1, 1, 1, 3)))).toEqual(['Raven', 'File DV3', 'File DV9']);
  });

  it('no Program or Password entry twice in any Architecture', () => {
    for (let seed = 0; seed < 500; seed++) {
      const once = rollFloors(tables, rollShape(seeded(seed + 7), 20), seeded(seed)).filter((f) => f.floor_type !== 'file' && f.floor_type !== 'control_node');
      expect(new Set(texts(once)).size).toBe(once.length);
    }
  });

  it('dice that always fall the same way end; tables that run out repeat', () => {
    expect(texts(rollFloors(tables, ['1', '2', '3'], faces(4, ...Array<number>(101).fill(4))))).toEqual(['Raven', 'File DV3', 'Skunk x2']);
    const only = { lobby: tables.lobby.map(() => tables.lobby[3]), body: tables.body.map(() => tables.body[4]) };
    expect(texts(rollFloors(only, ['1', '2', '3', '4']))).toEqual(['Raven', 'Raven', 'Wisp', 'Wisp']);
  });
});
