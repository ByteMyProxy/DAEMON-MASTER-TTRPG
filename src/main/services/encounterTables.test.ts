// #637: the street encounter tables read from the text of a book. Every entry, name and number here is invented; the forms are the ones the book uses.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { parseEncounterTables } from './encounterTables.js';
import { chunkHasEvidence } from './extractorRules.js';
import { ENCOUNTER_GUARD_ERROR, GameDataExtractor, UPGRADE_VERSION, withPreviousRows } from './GameDataExtractor.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ENCOUNTERS, SYN_HAZARDS } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { completeTables } from '../../shared/combat/encounters.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { CATALOG_CATEGORIES, type EncounterRow } from '../../shared/types/gamedata.js';

/** Three full tables of one entry. */
const hostile = (body: string): string => ['Daytime', 'Evening', 'Midnight'].map((t) => `## ${t} Encounters in X\n${`(1-5) A : ${body}\n`.repeat(100)}`).join('');
const HEAD = '## DAytime Encounters in HArbor City';
const read = (...lines: string[]): EncounterRow[] => parseEncounterTables([HEAD, ...lines].join('\n\n'));
/** The one entry of a table. */
const one = (body: string, title = '[EXAMPLE] Pier'): EncounterRow => { const rows = read(`(1-9) ${title} : ${body}`); expect(rows).toHaveLength(1); return rows[0]; };
const groups = (body: string, title?: string) => one(body, title).groups;
const sizes = (body: string, title?: string) => (groups(body, title) ?? []).map((g) => g.size ?? null);
const changes = (list: string) => groups(`They wait. (Use Rowdies ; ${list})`)![0].changes;
const all = { per_player: 1 }, half = { per_player: 0.5 };
const count = (n: number) => ({ count: n });

describe('entries and their ranges', () => {
  it('reads three tables, whatever case the headings came out in, and numbers written in every way', () => {
    const rows = parseEncounterTables([
      '# [EXAMPLE] Harbor', HEAD, '(1-59) [EXAMPLE] Gulls : Loud. (Use Rowdies.)', '- (60-94 ) [EXAMPLE] Crabs: Fast. (Use Rowdies .)', '(95-00) [EXAMPLE] Whale : Big. (Use Rowdies)',
      '## eveninG Encounters in HArbor City', '(1-98) [EXAMPLE] Gulls : Asleep. (Use Rowdies.)', '(99-100) [EXAMPLE] Owl : Awake. (Use Rowdies.)',
      '## Midnight Encounters in HArbor City', '(1-73) [EXAMPLE] Rats : Many. (Use Rowdies.)', '(74) [EXAMPLE] Cat : One. (Use Rowdies.)', '(75-99)  [EXAMPLE]  Dogs :   None. (Use Rowdies.)', '(00) [EXAMPLE] Moon : Full. (Use Rowdies.)',
    ].join('\n\n'));
    expect(rows.map((r) => r.name)).toEqual([
      'Daytime 1-59: [EXAMPLE] Gulls', 'Daytime 60-94: [EXAMPLE] Crabs', 'Daytime 95-100: [EXAMPLE] Whale', 'Evening 1-98: [EXAMPLE] Gulls', 'Evening 99-100: [EXAMPLE] Owl',
      'Midnight 1-73: [EXAMPLE] Rats', 'Midnight 74: [EXAMPLE] Cat', 'Midnight 75-99: [EXAMPLE] Dogs', 'Midnight 100: [EXAMPLE] Moon',
    ]);
    expect(completeTables(rows)).toEqual(['daytime', 'evening', 'midnight']);
    expect(rows.every((r) => CATALOG_VALIDATORS.encounters(r))).toBe(true);
    expect(rows[1]).toEqual({ name: 'Daytime 60-94: [EXAMPLE] Crabs', table: 'daytime', from: 60, to: 94, title: '[EXAMPLE] Crabs', text: 'Fast. (Use Rowdies.)', groups: [{ block: 'Rowdies' }] });
  });

  it('gives a number that is printed twice to the first entry, and mends nothing else', () => {
    const table = (second: string) => read('(1-50) [EXAMPLE] A : x. (Use Rowdies.)', `(${second}-100) [EXAMPLE] B : x. (Use Rowdies.)`);
    expect(table('50').map((r) => [r.from, r.to])).toEqual([[1, 50], [51, 100]]);
    expect(completeTables(table('50'))).toEqual(['daytime']);
    for (const second of ['49', '52']) {
      expect(table(second)[1].from).toBe(Number(second));
      expect(completeTables(table(second))).toEqual([]);
    }
    expect(read('(1-50) [EXAMPLE] A : x. (Use Rowdies.)', '(50) [EXAMPLE] B : x. (Use Rowdies.)').map((r) => r.from)).toEqual([1, 50]); // nothing would be left of it
  });

  it('puts an entry together again that pages, headers, credits and recovered blocks cut apart', () => {
    const rows = read(
      '(1-5) [EXAMPLE] Raft : A raft with', '## Page 12', '## [EXAMPLE] RUNNING HEADER', 'a number of rowers equal to half the Players',
      '<!-- dm:block abc 1 -->\n[Recovered text, PDF p.12, low confidence]\n(6-9) [EXAMPLE] Not an entry : x. (Use Nobody.)\n<!-- /dm:block abc -->',
      'BY SOME PAINTER', '(Minimum 2)', 'on board. (Use Rowdies ; Add', 'Rope and Oar.)', '[EXAMPLE] A lot of these people live by the sea. They like it.', '(6-9) [EXAMPLE] Kite : A kite. (Use Rowdies.)',
    );
    expect(rows.map((r) => r.text)).toEqual(['A raft with a number of rowers equal to half the Players (Minimum 2) on board. (Use Rowdies; Add Rope and Oar.)', 'A kite. (Use Rowdies.)']);
    expect(rows[0].groups).toEqual([{ block: 'Rowdies', size: { per_player: 0.5, at_least: 2 }, changes: [{ kind: 'add', item: 'Rope' }, { kind: 'add', item: 'Oar' }] }]);
  });

  it('ends a table with the next heading, and takes the first table of each time', () => {
    const rows = parseEncounterTables([HEAD, '(1-5) [EXAMPLE] A : x. (Use Rowdies.)', '## Newspapers', '(6-9) [EXAMPLE] B : x. (Use Rowdies.)', HEAD, '(1-5) [EXAMPLE] C : x. (Use Rowdies.)', '## Page 9', '## Evening Encounters in HArbor City', '(1-5) [EXAMPLE] D : x. (Use Rowdies.)'].join('\n'));
    expect(rows.map((r) => r.title)).toEqual(['[EXAMPLE] A', '[EXAMPLE] D']);
  });

  it('keeps an entry without a bracket, and drops what cannot be a row', () => {
    expect(read('(1-5) [EXAMPLE] Fog : Only fog.')[0]).not.toHaveProperty('groups');
    expect(read('(5-1) [EXAMPLE] A : x.', '(0-5) [EXAMPLE] B : x.', '(1-101) [EXAMPLE] C : x.', '(1-5) constructor : x.', '(1-5) no colon', `(1-5) [EXAMPLE] D : ${'word '.repeat(390)}`, ...Array.from({ length: 3 }, () => 'word '.repeat(300)))).toEqual([]);
    expect(read(`(1-5) ${'T'.repeat(110)} : x. (Use Rowdies.)`)).toMatchObject([{ title: 'T'.repeat(100), groups: [{ block: 'Rowdies' }] }]); // a long title is cut, not the entry
    expect(read(`(1-5) ${'T'.repeat(99)}\u{1F600}x : x. (Use Rowdies.)`)[0].title).toBe('T'.repeat(99)); // never through the middle of a character
    expect(parseEncounterTables('# [EXAMPLE] Nothing\n\n(1-5) [EXAMPLE] A : x. (Use Rowdies.)')).toEqual([]);
  });

  it.each([12, 60])('shares out numbers among %i groups that all fit in bounded time (CWE-407)', (n) => {
    const entry = `Folk. ${'6 folk wave. '.repeat(40)}(${'Folk; use Folk. '.repeat(n)})`;
    const start = Date.now();
    const rows = parseEncounterTables(['daytime', 'evening', 'midnight'].map((t) => `## ${t} encounters in X\n${Array.from({ length: 100 }, (_x, i) => `(${(i + 1) % 100 || '00'}) [EXAMPLE] A : ${entry}`).join('\n')}`).join('\n').replace(/\((\d)\)/g, '(0$1)'));
    expect(rows).toHaveLength(300);
    expect(rows[0].groups?.length).toBe(n > 12 ? undefined : n); // more than a row holds: they stay in the text
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it.each<[string, () => string]>([
    ['many short lines in an open bracket, over the cap of entries', () => `${HEAD}\n${`(1-5) A : (${'see '.repeat(480)}\n${'()\n'.repeat(660)}`.repeat(150)}`],
    ['a long list replaced with a long list', () => hostile(`(Use X; Replace ${'a and '.repeat(310)}\na with ${'b, '.repeat(620)})`)],
    ['names of any length', () => hostile(`${'bbb '.repeat(460)}Roll 1d10. 1-5 q. (\n${'aaa '.repeat(460)}; use a thug${'; x to two of them'.repeat(11)})`)],
    ['twelve long names', () => hostile(`${'bbb '.repeat(450)}Roll 1d10. 1-5 q. (\n${`${'aaa '.repeat(24)}; use a thug. `.repeat(12)})`)],
  ])('reads %s once, not again and again (CWE-407)', (_what, text) => {
    const md = text();
    const start = Date.now();
    parseEncounterTables(md);
    expect(Date.now() - start).toBeLessThan(1500);
  });

  it('stays linear on hostile text (CWE-1333), and a block that never ends costs entries only', () => {
    const start = Date.now();
    parseEncounterTables(`${HEAD}\n${`(1-5) A : ${'equal to the Players minus 1, a number of two three '.repeat(35)}\n`.repeat(1200)}${`(1-5) A : (Use X ; ${'Replace A with B and '.repeat(85)}\n`.repeat(1200)}${`(1-5) A : ${'('.repeat(1900)}\n`.repeat(600)}${`## Evening encounters in X\n${`(1-5) A : ${'4 '.repeat(995)}\n${'4 '.repeat(995)}\n`.repeat(100)}`}${`(1-5) A : Roll 1d10. ${'1-2, a. '.repeat(230)}\n`.repeat(600)}`);
    expect(Date.now() - start).toBeLessThan(3000);
    expect(read('(1-5) [EXAMPLE] A : x. (Use Rowdies.)', '<!-- dm:block abc 1 -->', '(6-9) [EXAMPLE] B : x. (Use Rowdies.)')).toHaveLength(1);
  });
});

describe('who it is', () => {
  it('reads one block, named groups, and references that are no block', () => {
    expect(groups('They wait. (use Rowdies)')).toEqual([{ block: 'Rowdies' }]);
    expect(groups('They wait. ( Porters; use Rowdies ; Remove Baton. Captain : Use Rust Captain ; Add a Lamp. )')).toEqual([{ block: 'Rowdies', name: 'Porters', changes: [{ kind: 'remove', item: 'Baton' }] }, { block: 'Rust Captain', name: 'Captain', changes: [{ kind: 'add', item: 'Lamp' }] }]);
    expect(groups('They wait. (Guards; use Rowdies . Fixed Gun ; use [EXAMPLE] Fixed Gun on pg. 77 )')).toEqual([{ block: 'Rowdies', name: 'Guards' }, { block: '[EXAMPLE] Fixed Gun', name: 'Fixed Gun' }]);
    expect(groups('They wait. (Porter; use Rowdies. Somebody; Roll again on the Encounter Table.)')).toEqual([{ block: 'Rowdies', name: 'Porter' }, { reroll: true, name: 'Somebody' }]);
  });
  it('gives a team no size, whatever the text counts', () => {
    expect(groups('They land after a loud storm with 6 people. (See Trauma Team on pg. 88 for all of them.)')).toEqual([{ block: 'Trauma Team' }]);
  });
  it('is closed by the bracket that names them, however many lines it takes', () => {
    expect(read('(1-5) [EXAMPLE] A : They wait (all (of) them', ') here. (Use Rowdies ; Add', 'a Lamp (', 'red', ')).', 'Printed beside it.').map((r) => r.text)).toEqual(['They wait (all (of) them) here. (Use Rowdies; Add a Lamp (red)).']);
  });
  it('is not closed by a hint at another entry', () => {
    expect(groups('They call for help (see Porters, above). Then they wait. (Use Rowdies.)')).toEqual([{ block: 'Rowdies' }]);
  });
  it('takes sizes, and two blocks for one list of changes, from the bracket', () => {
    const lamp = [{ kind: 'add', item: 'Lamp' }];
    expect(groups('A number of them. (Use a number of Rowdies equal to half the players and 2 Rust Captains ; Add Lamp)')).toEqual([{ block: 'Rowdies', size: half, changes: lamp }, { block: 'Rust Captains', size: count(2), changes: lamp }]);
    expect(groups('Six of them. (Use  6 Rowdies ; Add Lamp)')).toEqual([{ block: 'Rowdies', size: count(6), changes: lamp }]);
  });
  it('names the people of a bracket in the middle after the entry', () => {
    expect(groups('Two young people from the pier side. (Use Rowdies ; Remove Baton.) Roll 1d10. 1-5, they sing. 6-10, a number of divers equal to the Players from the Blue Tin gang wave. ( Blue Tin; use Rust Captains .)', 'Pier Folk')).toEqual([
      { block: 'Rowdies', name: 'Pier Folk', size: count(2), changes: [{ kind: 'remove', item: 'Baton' }] }, { block: 'Rust Captains', name: 'Blue Tin', size: all, on: 6 },
    ]);
  });
});

describe('what is different about them', () => {
  const rep = (item: string, w: string) => ({ kind: 'replace', item, with: w });
  const add = (item: string) => ({ kind: 'add', item });
  const remove = (item: string) => ({ kind: 'remove', item });
  const note = (text: string) => ({ kind: 'note', text });
  it.each<[string, object[]]>([
    ['Replace Baton ®  with Poor Quality Cleavers.', [rep('Baton', 'Poor Quality Cleavers')]],
    ['Replace Vest with Dock Plate and Sidearms with Heavy Sidearms; Remove Horn', [rep('Vest', 'Dock Plate'), rep('Sidearms', 'Heavy Sidearms'), remove('Horn')]],
    ['Replace Poor Quality Rifles and Rifles with Bows', [rep('Poor Quality Rifles', 'Bows'), rep('Rifles', 'Bows')]],
    ['Replace Baton with Cleavers, and remove Sidearm and Vest Armor.', [rep('Baton', 'Cleavers'), remove('Sidearm'), remove('Vest Armor')]],
    ['Replace Baton with Cleavers and remove Sidearm.', [rep('Baton', 'Cleavers'), remove('Sidearm')]],
    ['Replace Baton with Cleavers and a Lamp', [rep('Baton', 'Cleavers'), add('Lamp')]],
    ['Replace Rifles with Bows, Add Plugs and Smart Link', [rep('Rifles', 'Bows'), add('Plugs'), add('Smart Link')]],
    ['Remove Tent &amp; Camping Things, Bow; Add Lamp, Neural Knot, &amp; Kite', [remove('Tent & Camping Things'), remove('Bow'), add('Lamp'), add('Neural Knot'), add('Kite')]],
    ['Add Radio /Music Box', [add('Radio/Music Box')]],
    ['Add 2 Arms with Shiny Cover, a Radio/ Music Box, and an Eye in one socket', [add('2 Arms with Shiny Cover'), add('Radio/Music Box'), add('Eye in one socket')]],
    ['Add Bow with 20 Arrows and a Long Arms Skill Base of 10.', [add('Bow with 20 Arrows'), { kind: 'skill', skill: 'Long Arms', base: 10 }]],
    ['Swap Bow Skill for Long Arms Skill.', [{ kind: 'swap_skill', skill: 'Bow', with: 'Long Arms' }]],
    ['Add two lamps of your choice; Add Kite', [note('Add two lamps of your choice'), add('Kite')]],
    ['Keep Baton or replace with other sticks as desired.', [note('Keep Baton or replace with other sticks as desired')]],
    ['Replace Baton with Sticks as desired', [note('Replace Baton with Sticks as desired')]],
    ["Remove Vest. They're all asleep [ see page 9 ] and feel no Seriously Wounded Wound State.", [remove('Vest'), note("They're all asleep [ see page 9 ] and feel no Seriously Wounded Wound State")]],
    ['Replace Baton', [note('Replace Baton')]],
  ])('%s', (list, expected) => { expect(changes(list)).toEqual(expected); });

  it('says that there is more when a change does not fit a row, and keeps the entry', () => {
    const more = note('More is different about them: see the entry');
    expect(changes(`Remove Vest; Add ${'x'.repeat(201)}`)).toEqual([remove('Vest'), more]);
    expect(changes('Add a Long Arms Skill Base of 99')).toEqual([more]);
    expect(changes(`Add ${Array.from({ length: 25 }, (_x, i) => `item${i}`).join(', ')}`)).toEqual([...Array.from({ length: 19 }, (_x, i) => add(`item${i}`)), more]);
    expect(groups('They wait. (Use 40 Rowdies.)')).toEqual([{ block: 'Rowdies' }]);
    expect(one(`They wait. (Use Rowdies ${'x'.repeat(101)}.)`)).not.toHaveProperty('groups');
  });

  it('makes a group of its own of those only some of them get', () => {
    expect(groups('A group of them equal to the Players is waiting. Two more Divers stand back. ( Divers; use Rowdies ; Remove Vest ; Add Air Guns with 20 Paint Balls to two of them.)')).toEqual([
      { block: 'Rowdies', name: 'Divers', size: all, changes: [remove('Vest')] }, { block: 'Rowdies', name: 'Divers', size: count(2), changes: [remove('Vest'), add('Air Guns with 20 Paint Balls')] },
    ]);
  });
});

describe('how many', () => {
  const USE = '(Use Rowdies.)';
  it.each<[string, object | null]>([
    ['A number of divers equal to the Players.', all], ['A group of divers equal to Players, waiting.', all], ['A number equal to half the Players', half], ['Divers equal to the players minus 2 with a boat', { ...all, plus: -2 }],
    ['Divers equal to half the Players minus 2on their raft', { ...half, plus: -2 }], ['Divers equal to the Players plus 2', { ...all, plus: 2 }], ['Divers equal to the Players minus 4 (Minimum 3) waiting', { ...all, plus: -4, at_least: 3 }],
    ['A group of hardcore divers. These equal the Players in number, wearing wet hats.', all], ['A group of divers. These outnumber the Players by 2, on two rafts.', { ...all, plus: 2 }],
    ['A number of officers equal to half the Players. They call for backup (3 officers).', half], ['Six cheerful rowdies in a boat.', count(6)], ['A single rowdy with four oars and two boats.', count(1)],
    ['A group of divers after a recent storm.', null], ['Divers equal to the Players and sailors equal to half the Players.', null], ['A diver hums.', null], ['Two rowdies here. Three rowdies there.', null], ['A rowdy (1d6 + 1 Rounds away).', count(1)],
    // a number the app cannot read is none, never the part of it that it can
    ...['A dozen rowdies.', 'A pair of rowdies.', 'A few rowdies.', 'A small mob of rowdies.', 'Half a dozen rowdies.', 'Two dozen rowdies.', 'Twenty two rowdies.', '2 or 3 rowdies.', '3 to 5 rowdies.', '40 rowdies.', 'Rowdies equal to the Players plus 1d6.', 'Rowdies equal to the Players plus two.', 'Rowdies equal to the Players, plus 2.', 'Rowdies equal to the Players times 2.', 'Rowdies equal to the Players plus 20.', 'Rowdies equal to the Players (Minimum 40).',
      'A dozen and a half rowdies.', 'Two and a half rowdies.', 'One hundred and five rowdies.', '2.5 rowdies.', '1,000 rowdies.', 'Between two and four rowdies.', 'Six or so rowdies.', 'A couple dozen rowdies.', 'A trio of rowdies.', 'A rowdy trio.', 'A gaggle of rowdies.', 'An entire platoon of rowdies.', 'A great many rowdies.', 'A rowdy patrol.', 'A rowdy convoy.', 'A rowdy or two.', 'A rowdy and 3 others.', 'At least 4 rowdies.', 'More than 4 rowdies.', 'Over 4 rowdies.', 'Up to 4 rowdies.', '4 rowdies per Player.', '4 rowdies for each Player.', '4 more rowdies than Players.',
      ...['+2', '+ 2', '- 1', '– 1', 'x2', '×2', '/2', '(plus 2)', '(Maximum 3)', '(Minimum 2) plus 1', 'and one more', 'and 2 more', 'with 2 extra', ', doubled', 'multiplied by 2', 'less 1', '- two', ', up to 4', ', rounded up', 'or so', ', and then some', 'and 2 others', 'and 1d6', 'to a maximum of 4'].map((more) => `Rowdies equal to the Players ${more}.`)]
      .map((body): [string, null] => [body, null]),
    ['Five lamps and a rowdy.', count(1)],
    ['Divers equal to the Players and a loud song begins.', all], ['Divers equal to the Players and a half.', null],
  ])('%s', (body, size) => { expect(sizes(`${body} ${USE}`)).toEqual([size]); });
  it('takes no share from a bracket it does not read to the end', () => {
    expect(groups('They wait. (Use a number of Rowdies equal to the Players +2)')).toEqual([{ block: 'Rowdies' }]);
    expect(sizes('Each side has a number of swimmers equal to the Players, doubled. (Use Rowdies.)')).toEqual([null]);
  });
  it('tells words apart that only begin alike', () => {
    expect(sizes('A single waterdancer with four waterwheels. (Use Rowdies.)', 'Waterdancer Night')).toEqual([count(1)]);
  });
  it('knows somebody by the initials of the title, and not a thing they carry', () => {
    expect(sizes('A HM armed with a Heavy Rowdy Stick. (Use Rust Captains.)', 'Harbor Master')).toEqual([count(1)]);
  });

  const two = (body: string, a: string, b: string) => sizes(`${body} (${a}; use Rowdies . ${b}; use Rust Captain .)`);
  it.each<[string, string, string, string, (object | null)[]]>([
    ['shared words', 'Some porters equal to the Players minus 2 in a boat, and 1 chief.', 'Porters', 'Porter Chief', [{ ...all, plus: -2 }, count(1)]],
    ['a leader', "Divers equal to the Players minus 2 in a boat. Behind them swims a veteran Diver.", 'Divers', 'Veteran Diver', [{ ...all, plus: -2 }, count(1)]],
    ['guards and guns', 'A group of dock guards equal to the Players and 2 dock cannons.', 'Dock', 'Dock Cannon', [all, count(2)]],
    ['a share in brackets', 'Singers equal to half the Players, with some Diver bodyguards (equal to half the Players) and their Barber cook.', 'Singers', 'Bodyguards', [half, half]],
    ['their somebody', 'Two Singers and their Barber cook.', 'Singers', 'Barber', [count(2), count(1)]],
    ['a couple', 'Divers equal to the Players plus 2 rowing past a Harborside couple.', 'Divers', 'Harborsiders', [{ ...all, plus: 2 }, count(2)]],
    ['one word for a job', 'A Watchman and their deputized friend.', 'Watchman', 'Deputy', [count(1), count(1)]],
    ['what somebody carries', 'One loud sailor wielding a Drum, leading a group of divers equal to the Players.', 'Drum Sailor', 'Divers', [count(1), all]],
    ['the gang after the number', 'A number of folk equal to the Players from the Blue Tin gang and one Barber.', 'Blue Tin', 'Barber', [all, count(1)]],
  ])('%s', (_what, body, a, b, expected) => { expect(two(body, a, b)).toEqual(expected); });
  it('finds the group of a leader by its block', () => {
    expect(sizes('One loud sailor with a Bigdrum, leading a group of Rowdies equal to the Players minus 4 (Minimum 3). (Bigdrum Sailor; use Rust Captain . Sailors; use Rowdies .)')).toEqual([count(1), { ...all, plus: -4, at_least: 3 }]);
  });
  it('gives the one number of people that is left to the one group that is left', () => {
    expect(sizes('A 3-person kite and rope crew. Roll 1d10. On 1-5, they are seen by their story-subject. (Media; use Rowdies. Story-Subject; Roll again on the Encounter Table.)', 'Medias')).toEqual([count(3), null]);
    expect(sizes('One teen from the hills. Roll 1d10. 1-5, a number of divers equal to the Players are coming. 6-10, nobody. (Divers; use Rowdies. Aunt; use Rust Captain.)')).toEqual([all, null]); // the teen is no group
    expect(sizes('The Tin Flutes play. Roll 1d10. 1-5, three of them sing, but a group of divers equal to the Players are booing. 6-10, three of them dance with three or four chairs. (Tin Flutes; use Rowdies. Divers; use Rust Captain.)')).toEqual([count(3), all]);
  });
  it('gives both sides the same number, and a leader each', () => {
    const r = one('Each side has a number of swimmers equal to the Players in wet hats. 1 leader blows a horn. (Grunts; use Rowdies. Leaders; use Rust Captain.)');
    expect([r.sides, r.groups!.map((g) => g.size)]).toEqual([2, [all, count(1)]]);
  });
});

describe('the second roll', () => {
  const outcomes = (body: string) => one(`${body} (Use Rowdies.)`).follow_up?.outcomes.map((o) => [o.from, o.to, o.text]);
  it.each<[string, unknown[] | undefined]>([
    ['Roll 1d10. 1-2, they sing. 3-5 , they hum. 6-10, they nod.', [[1, 2, 'they sing.'], [3, 5, 'they hum.'], [6, 10, 'they nod.']]],
    ['Roll 1d10. On 1-5, they sing. On a 6-10, they hum. They stop.', [[1, 5, 'they sing.'], [6, 10, 'they hum. They stop.']]],
    ['Roll 1d10. 1-5, they sing; 6-9 they hum. 10-10: they nod.', [[1, 5, 'they sing'], [6, 9, 'they hum.'], [10, 10, 'they nod.']]],
    ['They may hum (Roll 1d10: 1-3, Loud; 4-10, Soft).', [[1, 3, 'Loud'], [4, 10, 'Soft']]],
    ['If you shout, they will: 1-5, sing; 6-10, hum.', [[1, 5, 'sing'], [6, 10, 'hum.']]],
    ['Roll 1d10. On 1-5, they sing.', [[1, 5, 'they sing.']]],
    ['Roll 1d10. 1-5, they sing 3-4 songs. 6-10, they hum.', [[1, 5, 'they sing 3-4 songs.'], [6, 10, 'they hum.']]],
    ['They have 1-2 boats.', undefined], ['Roll 1d10. 2-5, they sing.', undefined],
  ])('%s', (body, expected) => { expect(outcomes(body)).toEqual(expected); });

  it('is rolled for each side, and says who that side is', () => {
    const r = one("Roll 1d10 for each of the sides. 1-5, it's the 9th Street, in 6 boats. 6-10, it's the Tin Flutes. Each side has a number of singers equal to the Players (Minimum 5) on a raft. ( 9th Street; use Rowdies . Tin Flutes; use Rust Captains .)");
    expect(r).not.toHaveProperty('sides');
    expect(r.follow_up).toEqual({ each_side: true, outcomes: [{ from: 1, to: 5, text: "it's the 9th Street, in 6 boats." }, { from: 6, to: 10, text: "it's the Tin Flutes." }] });
    expect(r.groups).toEqual([{ block: 'Rowdies', name: '9th Street', size: { ...all, at_least: 5 }, on: 1 }, { block: 'Rust Captains', name: 'Tin Flutes', size: { ...all, at_least: 5 }, on: 6 }]);
  });

  const on = (body: string) => groups(body)!.map((g) => g.on ?? null);
  it('says who only turns up with one result, and says nothing in doubt', () => {
    expect(on('Two Singers. Roll 1d10. 1-5, a group of dock guards equal to the Players are shouting. 6-10, they think you are from the dock and fire 2 dock cannons. (Singers; use Rowdies. Dock; use Rowdies. Dock Cannon; use Rust Captain.)')).toEqual([null, 1, 6]);
    expect(on('A Watchman and their deputized friend. Roll 1d10. 1-5, the Watchman waves. 6-10, the Watchman and their deputy leave. (Watchman; use Rowdies. Deputy; use Rowdies.)')).toEqual([null, null]);
    expect(on('A 3-person crew. Roll 1d10. On 1-5, their story-subject comes. (Media; use Rowdies. StorySubject; Roll again on the Encounter Table.)')).toEqual([null, 1]);
    expect(on('Singers. Roll 1d10. 1-5, divers come. 6-10, divers go. (Singers; use Rowdies. Divers; use Rowdies.)')).toEqual([null, null]);
  });
});

describe('encounters extraction', () => {
  const CAT = 'encounters';
  const CORE = 'cyberpunk-red';
  const EXPANSIONS = path.resolve(getDataDir(), 'expansions');
  const BOOK = ['Daytime', 'Evening', 'Midnight'].map((t) => `## ${t} Encounters in HArbor City\n\n(1-50) [EXAMPLE] Gulls : Divers equal to the Players. (Use Rowdies.)\n\n(51-00) [EXAMPLE] Crabs : Loud. (Use Nobody Known.)`).join('\n\n');
  const complete = vi.fn(async () => { throw new Error('no LLM call is allowed'); });
  const extractor = () => {
    const stmt = { run: vi.fn(() => ({ changes: 1 })), get: vi.fn(() => undefined), all: vi.fn(() => []) };
    return new GameDataExtractor({ getDatabase: () => ({ prepare: () => stmt }) } as never, { complete, parseJSON: (t: string) => JSON.parse(t) } as never);
  };
  async function extract(slug: string, text: string, before?: object): Promise<Record<string, any>> {
    const staging = path.join(EXPANSIONS, 'staging', `${slug}.md`);
    const output = path.join(EXPANSIONS, `${slug}.json`);
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, text, 'utf-8');
    if (before) await fs.writeFile(output, JSON.stringify(before), 'utf-8');
    await extractor().extract('12345678-1234-4234-8234-123456789012', staging, [CAT]);
    const out = JSON.parse(await fs.readFile(output, 'utf-8'));
    await fs.rm(staging, { force: true });
    await fs.rm(output, { force: true });
    return out;
  }
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { complete.mockClear(); log = vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('needs the heading of a table, and never the LLM', async () => {
    expect(['## DAytime Encounters in HArbor City', '### eveninG Encounters in X'].map((l) => chunkHasEvidence(CAT, l))).toEqual([true, true]);
    expect(['## Encounters in the City', 'Midnight encounters in the dark'].map((l) => chunkHasEvidence(CAT, l))).toEqual([false, false]);
    const out = await extract(CORE, BOOK);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 6 });
    expect(out[CAT][1]).toMatchObject({ groups: [{ block: 'Nobody Known' }] }); // kept as printed, nobody else in its place
    expect((await extract('example-supplement', '# Empty')).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([['a gap', '(51-00)', '(53-00)'], ['an overlap', '(51-00)', '(49-00)'], ['a missing table', '## Evening Encounters in', '## Something in']])('the Core with %s is suspicious, with fixed public texts and no second look', async (_what, a, b) => {
    const out = await extract(CORE, BOOK.replace(a, b));
    const shown = (projectStatusMetadata(out.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', suspicious_reason: 'Core Rulebook encounter tables missing or incomplete', incomplete_reason: '2 of 3 Core Rulebook encounter tables extracted' });
    expect(log.mock.calls.flat().filter((l) => /retry/i.test(String(l)))).toEqual([]);
    expect((await extract('example-supplement', BOOK.replace(a, b))).extraction_metadata[CAT].status).toBe('success');
    expect(complete).not.toHaveBeenCalled();
  });

  it('a table of the run before stays whole or goes', () => {
    const [a, b] = parseEncounterTables(BOOK);
    const old = [{ ...a, from: 1, to: 30, name: 'old 1' }, { ...b, from: 31, to: 100, name: 'old 2' }, { ...a, table: 'midnight', name: 'old 3' }];
    expect(withPreviousRows(CAT, [a, b], old).map((r) => (r as EncounterRow).name)).toEqual([a.name, b.name, 'old 3']);
  });

  it('a run for this category leaves the others as they were', async () => {
    const out = await extract(CORE, BOOK, { hazards: SYN_HAZARDS, extraction_metadata: { hazards: { status: 'success', count: SYN_HAZARDS.length }, normalization_version: 1 } });
    expect(out.hazards).toEqual(SYN_HAZARDS);
    expect(out[CAT]).toHaveLength(6);
  });

  it('an admin row the guard refuses gets a fixed text', () => {
    const v = extractor();
    for (const row of SYN_ENCOUNTERS) expect(v.validateItem(CAT, row)).toEqual({ valid: true, errors: [] });
    const [r] = SYN_ENCOUNTERS; // the schema by itself takes everything the guard takes
    const full = { ...r, groups: [{ block: 'X', name: 'Y', on: 5, size: { per_player: 0.5, plus: -10, at_least: 30 }, changes: [{ kind: 'replace', item: 'a', with: 'b' }, { kind: 'skill', skill: 'a', base: 40 }, { kind: 'swap_skill', skill: 'a', with: 'b' }, { kind: 'note', text: 'x'.repeat(200) }] }, { reroll: true }], text: 'x'.repeat(4000) };
    expect([CATALOG_VALIDATORS.encounters(full), v.validateItem(CAT, full)]).toEqual([true, { valid: true, errors: [] }]);
    expect(v.validateItem(CAT, { ...SYN_ENCOUNTERS[0], to: SYN_ENCOUNTERS[0].from - 1 || 1, from: 2 }).errors).toEqual([ENCOUNTER_GUARD_ERROR]);
  });

  it('UPGRADE_VERSION 32 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(32);
    const meta = { ...Object.fromEntries(CATALOG_CATEGORIES.filter((c) => c !== CAT).map((c) => [c, {}])), upgrade_version: 31 };
    expect(upgradeCategories({ extraction_metadata: meta }, 32, CORE)).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 32, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 32, CORE)).toEqual([]);
  });
});
