import { CHIP_SOCKET, X2_NOTE, chipPriceTiers, requireSockets, splitChipTiers } from './chipRows.js';

// [EXAMPLE] invented prices and texts.
const chip = (over: Record<string, unknown> = {}) => ({
  name: 'Skill Chip', type: 'neuralware', cost: 30, humanity_loss: '1d6', install: 'mall', description: '[EXAMPLE] text', ...over,
});

describe('requireSockets (#547, Core Rulebook PDF p.360: chips go into a Chipware Socket)', () => {
  it('marks a Core chip whose row says nothing', () => {
    expect(requireSockets([chip({ name: 'Memory Chip' })])[0]).toMatchObject({ chipware: true, requires: CHIP_SOCKET });
  });

  it('marks a chip of any book whose text starts with Chipware, and one already marked', () => {
    const rows = requireSockets([
      chip({ name: 'Example Shard', description: 'Chipware. [EXAMPLE]' }), chip({ name: 'Example Wafer', chipware: true }),
    ]);
    for (const r of rows) expect(r).toMatchObject({ chipware: true, requires: CHIP_SOCKET });
  });

  it('a Core chip needs the socket whatever its row says', () => {
    for (const requires of ['Neural Link', '', undefined]) expect(requireSockets([chip({ requires })])[0]).toMatchObject({ requires: CHIP_SOCKET });
  });

  it('knows the dearer row of a Core chip by any (x2) spelling', () => {
    for (const name of ['Skill Chip (x2)', 'Skill Chip (x2 Skills)']) {
      expect(requireSockets([chip({ name, requires: 'Neural Link' })])[0]).toMatchObject({ chipware: true, requires: CHIP_SOCKET });
    }
  });

  it('marks the socket, so that it holds one chip', () => {
    expect(requireSockets([chip({ name: 'Chipware Socket' })])[0]).toMatchObject({ chipware_socket: true });
  });

  it('keeps another chip\'s own requirement and never changes its input', () => {
    const row = chip({ name: 'Example Shard', description: 'Chipware. [EXAMPLE]', requires: 'Neural Link' });
    expect(requireSockets([row])[0]).toMatchObject({ chipware: true, requires: 'Neural Link' });
    expect(row).not.toHaveProperty('chipware');
  });

  it('leaves the socket, other neuralware, other types and junk alone', () => {
    const rows = [
      chip({ name: 'Chipware Socket', chipware_socket: true }), chip({ name: 'Chipware Socket Option', description: 'Chipware holder' }),
      chip({ name: 'Example Plug', description: 'Neuralware. Not Chipware.' }), chip({ name: 'Memory Chip', type: 'internal' }), null, 7, [],
    ];
    expect(requireSockets(rows)).toEqual(rows);
  });
});

describe('splitChipTiers (#547, Core Rulebook PDF p.361: two prices for one chip)', () => {
  const NOTES = '30eb (Cheap) or 1,200eb (Dear), dearer with (x2).';

  it('reads the dearer price from the notes, thousands comma included', () => {
    const [base, x2] = splitChipTiers([chip({ notes: NOTES, availability: 'costly' })]) as Record<string, unknown>[];
    expect(base).toEqual(chip({ notes: NOTES, availability: 'costly' }));
    expect(x2).toEqual(chip({ name: 'Skill Chip (x2)', cost: 1200, notes: X2_NOTE }));
  });

  it('reads a description that names the dearer price first', () => {
    const rows = splitChipTiers([chip({ description: '[EXAMPLE] with (x2): 1,200eb. Otherwise: 30eb.' })]);
    expect(rows[1]).toMatchObject({ name: 'Skill Chip (x2)', cost: 1200 });
  });

  it('takes the table price first, also without any price in the row', () => {
    const tiers = chipPriceTiers([
      '| Name | Install | Description | Cost | HL |', '| --- | --- | --- | --- | --- |',
      '| Skill Chip | N/A | [EXAMPLE] with (x2) | 30eb (Cheap) or 1,200eb (V. Dear) | 1 |',
      '| Other | N/A | [EXAMPLE] | 5eb (Cheap) or 9eb (Dear) | 1 |',
    ].join('\n'));
    expect([...tiers.values()]).toEqual([1200]);
    expect(splitChipTiers([chip()], tiers)[1]).toMatchObject({ cost: 1200 });
  });

  it('is idempotent and accepts another spelling of the dearer row', () => {
    const once = splitChipTiers([chip({ notes: NOTES })]);
    expect(splitChipTiers(once)).toEqual(once);
    const spelled = [chip({ notes: NOTES }), chip({ name: 'Skill Chip (x2 Skills)', cost: 1200 })];
    expect(splitChipTiers(spelled)).toEqual(spelled);
  });

  it.each([
    ['one price', 'With (x2): 30eb.'],
    ['no (x2)', '30eb or 1,200eb.'],
    ['a lower second price', '30eb or 10eb with (x2).'],
    ['no number', 'Dearer with (x2).'],
    ['prices of something else', 'With (x2). Removal is 70eb or 400eb.'],
    ['prices of something else beside its own', '30eb. With (x2). Removal is 70eb or 400eb.'],
    ['a surcharge', 'With (x2) an extra 400eb.'],
    ['a price beyond any number', `30eb. With (x2): 1${',000'.repeat(110)}eb.`],
  ])('adds no row for %s', (_what, notes) => {
    expect(splitChipTiers([chip({ notes })])).toHaveLength(1);
  });

  it('adds no row for cyberware that is no chip', () => {
    expect(splitChipTiers([chip({ name: 'Example Plug', notes: NOTES })])).toHaveLength(1);
  });
});

it('stays fast on hostile text (CWE-1333)', () => {
  const t = Date.now();
  splitChipTiers([chip({ notes: `(x2) ${'1,'.repeat(990)}` }), chip({ notes: `(x2)${' ('.repeat(990)}` })]);
  splitChipTiers(Array.from({ length: 20_000 }, () => chip({ notes: '30eb or 90eb with (x2)' })));
  chipPriceTiers(`|${'(x2)1eb ('.repeat(400)}\n`.repeat(500));
  expect(Date.now() - t).toBeLessThan(2000);
});
