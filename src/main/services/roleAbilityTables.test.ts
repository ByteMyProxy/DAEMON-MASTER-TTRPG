// #502: Team Members, Backup and Operator read from the text of a book. Every class, name, number and sentence of what somebody carries is
// invented; the forms (labels, headings in odd capitals, split numbers) are the ones the book uses.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { CORE_ROLE_ABILITY_ROW_COUNT, parseRoleAbilities } from './roleAbilityTables.js';
import { chunkHasEvidence } from './extractorRules.js';
import { GameDataExtractor, ROLE_ABILITY_GUARD_ERROR, UPGRADE_VERSION, normalizeDoclingMarkdown, withPreviousRows } from './GameDataExtractor.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { projectStatusMetadata } from '../utils/expansionMetadata.js';
import { SYN_HAZARDS, SYN_ROLE_ABILITIES } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { CATALOG_VALIDATORS, ROLE_ABILITY_LIMITS as L } from '../../shared/data/catalogGuards.js';
import { CATALOG_CATEGORIES, precedenceKey, type BackupRow, type OperatorRankRow, type RoleAbilityRow, type TeamMemberRow } from '../../shared/types/gamedata.js';
import { bookFiles } from './__fixtures__/bookFiles.js';

const CAT = 'role-abilities';
const HEADER = '|   Roll |   INT |   REF |   DEX |   TECH |   COOL |   WILL |   MOVE |   BODY |   EMP |';
const TABLE = [HEADER, '|---|---|---|---|---|---|---|---|---|---|', ...[1, 2, 3, 4, 5, 6].map((n) => `| ${n} | ${n} | 9 | 2 | 3 | 4 | 5 | 6 | 7 | 1 0 |`)].join('\n');
const CREDIT = '<!-- dm:block 0123 abcd -->\n[Recovered text, PDF p.2, low confidence]\nBY NOBODY\n<!-- /dm:block 0123 -->';
/** The labels of a class in every form that occurs: behind a bullet without a space, alone on a line, cut by a page. */
const MEMBER = (name: string, change: (s: string) => string = (s) => s): string => change([
  `## ▶ Company ${name}`,
  'Cover Jobs : Florist, Choir Singer ·True Job : Waters the roof.',
  'Skills at +3 : Tide Tables, Knots (Sea, River), Lamp Care (x2)',
  TABLE,
  '## Page 7', '## GETTING IT DONE',
  'Skills at +5 : Small Talk &amp; Gossip',
  'Cyberware', ': Example Eye, Example Ear (Left, Right)',
  'Gear', ': Practice Baton, Padded Coat (SP1 1), Rope x50',
  CREDIT,
].join('\n\n'));
const members = (text: string): TeamMemberRow[] => parseRoleAbilities(text) as TeamMemberRow[];

const BACKUP = [
  '## ▶ Backup RAnk 1 AnD 2', 'Combat Number : 7 • SP : 4 • HP : 22• MOVE &amp; BODY : 3', 'Harbor Wardens . Three wardens in two rowing boats. They carry Practice Batons.',
  '## ▶ Backup RAnk 3 thRu 8', 'Combat Number : 9• SP : 1 2 • HP : 31 • MOVE &amp; BODY : 5', "Lighthouse Keeper's Aunt . Nobody argues with her. One arrives on a Training Skiff.",
  '## Page 8',
  '## ▶ Backup RAnk 9', 'Combat Number : 12 · SP : 9 · HP : 33 · MOVE &amp; BODY : 5', 'F-LEET . Four divers from the deep.',
  '## ▶ Backup RAnk 10', 'Combat Number : 11 • SP : 8 • HP : 30 • MOVE & BODY : 4', 'Night Ferry/Day Ferry . These never sleep. They travel in pairs.',
  'They stay after the fight.', 'Ferry crews can use their Combat Number for these Skills: Tide Tables, Small Talk/Gossip, and Knots.',
].join('\n\n');
const rank = (title: string, haggle: string, grease: string): string => [`## ▶ Operator RAnk${title}`, 'Contacts &amp; Clients : The harbor master. Reach : Everything up to ropes.', `Haggle : ${haggle}`, `Grease : ${grease}`].join('\n\n');
const LANGUAGE = '[EXAMPLE] You wave at 1 other culture as well as a single language of that culture at Skill Level 3.';
const LANGUAGES = '[EXAMPLE] Wave at 4 additional cultures (9 in total) as well as a single language of each culture at Skill Level 5.';
const OPERATOR = [
  rank('s 1 AnD 2', 'If successful, you get 7% less or more than the market price when selling or buying.', 'You know the docks.'),
  rank('s 3 AnD 5', 'If successful, when you buy 8 or more of one item, you get one more for free.', LANGUAGE),
  '## ▶ Operator Ranks ◀',
  rank('s 6 AnD 7', 'If successful, you negotiate the pay per person up 15%.', LANGUAGES), CREDIT,
  rank(' 8', 'If successful, when buying a Costly or Very Expensive item, you pay half now and half in two months. Nobody forgets.', 'You know the sea.'),
  rank(' 9', 'If successful, when buying a Luxury item, you pay half now and half in one month.', 'You know the sky.'),
  rank(' 10', 'If successful, you double the pay per person for a Dangerous Job.', 'You know everybody.'),
].join('\n\n');
/** #504: the one sentence of Charismatic Impact, with other numbers than the book's. */
const IMPACT = 'Ashore, you can wave at people (unless they look away) by rolling Charismatic Impact + 1d10 vs. a DV7 for a Single Passenger, DV11 for a Small Group of up to 4, or DV16 for a Huge Group.';
/** Invented costs. The example box in front of the heading names abilities too. */
const SOLO = [
  '## Combat awareness in acTion', 'Her points:', '-  Damage Deflection 1 (9 points)', '## ▶ Damage Deflection', 'For 1 points, decrease the first damage you take this Round by 9.',
  '## Combat Awareness (solo Role Ability)', 'When the bell rings, a Solo may divide their points.',
  '## ▶ Damage Deflection', 'Roll with it.', '-  For 5 points, decrease the first damage you take this Round by 1.\n-  For 10 points, decrease the first damage you take this Round by 2.',
  '## ▶ Fumble Recovery', 'You recover. For 3 points, you ignore critical failures (1s) you roll while attacking.',
  '## ▶ initiAtive Reaction', 'You are quick. Each point adds a +1 to Initiative rolls made.',
  '## ▶ Precision Attack', 'You aim.', [1, 2, 3, 4].map((n) => `-  For ${2 * n} points, you add a +${n} to any Attacks made.`).join('\n'),
  '## ▶ sPot weAkness', 'You look. Each point adds a +1 to the damage (before armor) of your first successful Attack in a Round.',
  '## Page 9', '## ▶ Threat Detection', 'You see. Each point adds a +1 to any Perception Checks made.',
].join('\n\n');
const BOOK = ['## Charismatic imPACt (rockerboy Role Ability)', IMPACT, SOLO, '## Teamwork (exeC Role Ability)', ...['GARDENER', 'Lamp LighteR', 'Cook', 'Porter', 'Piper'].map((n) => MEMBER(n)), '## Backup (lawman Role Ability)', BACKUP, '## Operator (FixeR Role Ability)', OPERATOR, '## The End'].join('\n\n');
/** As many rows as the Core has: six bands of Backup. */
const CORE_BOOK = BOOK.replace('## ▶ Backup RAnk 3 thRu 8', ['3', '4 thRu 7'].map((n) => `## ▶ Backup RAnk ${n}\n\nCombat Number : 8 • SP : 4 • HP : 25 • MOVE & BODY : 4\n\nTwo Oars . Two rowers.`).join('\n\n') + '\n\n## ▶ Backup RAnk 8');
const backups = (text: string): BackupRow[] => parseRoleAbilities(text) as BackupRow[];
const operators = (text: string): OperatorRankRow[] => parseRoleAbilities(text) as OperatorRankRow[];

describe('Team Members', () => {
  it('reads a class whatever cuts it apart', () => {
    expect(members(MEMBER('GARDENER'))).toEqual([{
      name: 'Company Gardener', kind: 'team-member', job: 'Waters the roof.', cover: 'Florist, Choir Singer',
      stats: [1, 2, 3, 4, 5, 6].map((INT) => ({ INT, REF: 9, DEX: 2, TECH: 3, COOL: 4, WILL: 5, MOVE: 6, BODY: 7, EMP: 10 })),
      skills: [{ name: 'Tide Tables', level: 3 }, { name: 'Knots (Sea, River)', level: 3 }, { name: 'Lamp Care', level: 3 }, { name: 'Small Talk & Gossip', level: 5 }],
      cyberware: ['Example Eye', 'Example Ear (Left, Right)'], gear: ['Practice Baton', 'Padded Coat (SP11)', 'Rope x50'],
    }]);
  });
  it('reads a label whose number stands apart, colons in brackets, and lines that end in CRLF', () => {
    const text = MEMBER('Cook', (s) => s.replace('at +5', 'at + 5').replace('Practice Baton', 'Box (2 slots: Rope, Lamp)'));
    expect(members(text)).toMatchObject([{ gear: ['Box (2 slots: Rope, Lamp)', 'Padded Coat (SP11)', 'Rope x50'], skills: [{}, {}, {}, { name: 'Small Talk & Gossip', level: 5 }] }]);
    expect(parseRoleAbilities(BOOK.replace(/\n/g, '\r\n'))).toEqual(parseRoleAbilities(BOOK));
  });
  it('takes a Role Ability among the Skills as the Role and its rank', () => {
    const [r] = members(MEMBER('Piper', (s) => s.replace('Tide Tables,', 'Interface (Netrunner Role Ability) , Tide Tables,')));
    expect([r.role, r.role_ability_rank, r.skills[0].name]).toEqual(['Netrunner', 3, 'Tide Tables']);
  });
  it.each<[string, (s: string) => string]>([
    ['a roll', (s) => s.replace(/^\| 4 .*\n/m, '')],
    ['the order of the rolls', (s) => s.replace('| 4 | 4 |', '| 5 | 4 |')],
    ['a STAT', (s) => s.replace('| 3 | 3 | 9 |', '| 3 | 3 |  |')],
    ['a STAT in its range', (s) => s.replace('| 3 | 3 | 9 |', '| 3 | 3 | 11 |')],
    ['a column', (s) => s.replace('|   WILL ', '|   LUCK ')],
    ['the gear', (s) => s.replace('Gear\n\n: ', '')],
    ['the cyberware', (s) => s.replace('Cyberware\n\n: ', '')],
    ['the job', (s) => s.replace('True Job :', 'Job of')],
    ['every Skill', (s) => s.replace('Skills at +3 :', 'Skills :').replace('Skills at +5 :', 'Skills :')],
    ['one Skill for each name', (s) => s.replace('Small Talk', 'Tide Tables, Small Talk')],
    ['one list for each label', (s) => s.replace('Skills at +5 :', 'Skills at +3 :')],
    ['an entry between two commas', (s) => s.replace('Tide Tables, ', 'Tide Tables, , ')],
    ['a label that can be read', (s) => s.replace('Skills at +5 :', 'Skills for +5 :')],
    ['the colon of a label', (s) => s.replace('Skills at +5 :', 'Skills at +5')],
    ['the colon of its first label', (s) => s.replace('Skills at +3 :', 'Skills at +3')],
    ['a bracket that closes', (s) => s.replace('(SP1 1)', '(SP1 1')],
    ['a bracket that opens', (s) => s.replace('(SP1 1)', 'SP1 1)')],
    ['its list alone', (s) => s.replace('Rope x50', 'Rope x50 BY SOMEBODY ELSE')],
    ['one Role', (s) => s.replace('Tide Tables,', 'Interface (Netrunner Role Ability), Maker (Tech Role Ability),')],
  ])('leaves out a class without %s, and only that one (#252)', (_what, change) => {
    expect(change(MEMBER('Cook'))).not.toBe(MEMBER('Cook'));
    expect(members([MEMBER('Cook', change), MEMBER('Porter')].join('\n\n')).map((r) => r.name)).toEqual(['Company Porter']);
  });
  it('keeps the first whole copy of a class', () => {
    const rows = members([MEMBER('Cook', (s) => s.replace('Gear\n\n: ', '')), MEMBER('COOK'), MEMBER('Cook', (s) => s.replace('Waters', 'Sweeps'))].join('\n\n'));
    expect(rows.map((r) => [r.name, r.job])).toEqual([['Company Cook', 'Waters the roof.']]);
  });
  it('never cuts a section that is too long', () => {
    expect(members(MEMBER('Cook', (s) => s.replace('Rope', `Rope${' rope'.repeat(1300)}`)))).toEqual([]);
    expect(members(MEMBER('Cook', (s) => `${s}${'\nmore'.repeat(401)}`))).toEqual([]);
    expect(members(MEMBER('Cook', (s) => s.replace('Rope', 'r'.repeat(2001))))).toEqual([]);
  });
  it('reads the text before it is normalized: a label that stands alone is lost there', () => {
    expect(members(normalizeDoclingMarkdown(MEMBER('Cook')).markdown)).toEqual([]);
  });
});

describe('Backup', () => {
  it('reads who comes, how many, and what they are', () => {
    const rows = backups(BACKUP);
    expect(rows.map((r) => [r.from, r.to, r.name, r.count, r.combat_number, r.sp, r.hp, r.move, r.body])).toEqual([
      [1, 2, 'Harbor Wardens', 3, 7, 4, 22, 3, 3], [3, 8, "Lighthouse Keeper's Aunt", 1, 9, 12, 31, 5, 5], [9, 9, 'F-LEET', 4, 12, 9, 33, 5, 5], [10, 10, 'Night Ferry/Day Ferry', 2, 11, 8, 30, 4, 4],
    ]);
    expect(rows[0].text).toBe('Three wardens in two rowing boats. They carry Practice Batons.');
    expect(rows[3].text).toMatch(/^These never sleep\. .*They stay after the fight\. .*and Knots\.$/);
    expect(rows.map((r) => r.skills)).toEqual([undefined, undefined, undefined, ['Tide Tables', 'Small Talk/Gossip', 'Knots']]);
  });
  it.each<[string, string, string]>([
    ['nobody says how many come', 'Three wardens in two', 'Wardens in two'],
    ['a number is missing', 'SP : 4', 'SP : none'],
    ['a number is out of range', 'HP : 22', 'HP : 0'],
    ['a band is missing', '## ▶ Backup RAnk 9', '## Somebody else'],
    ['two bands overlap', 'RAnk 9', 'RAnk 8'],
    ['a band goes backwards', '3 thRu 8', '8 thRu 3'],
    ['nobody has a name', 'F-LEET . ', ''],
  ])('has no row at all when %s', (_what, a, b) => {
    expect(BACKUP).toContain(a);
    expect(backups(BACKUP.replace(a, b))).toEqual([]);
  });
  it('leaves the other kinds alone', () => {
    const rows = parseRoleAbilities(BOOK.replace('SP : 4', 'SP : none'));
    expect([rows.filter((r) => r.kind === 'team-member').length, rows.filter((r) => r.kind === 'backup').length, rows.filter((r) => r.kind === 'operator').length]).toEqual([5, 0, 6]);
  });
});

describe('Operator', () => {
  it('reads every kind of deal, and what is newly gained', () => {
    const rows = operators(OPERATOR);
    expect(rows.map((r) => [r.name, r.deal, r.grease_gain])).toEqual([
      ['Operator Rank 1-2', { type: 'percent', percent: 7 }, undefined],
      ['Operator Rank 3-5', { type: 'extra_item', per: 8 }, { cultures: 1, language_level: 3 }],
      ['Operator Rank 6-7', { type: 'job_pay', percent: 15 }, { cultures: 4, language_level: 5 }],
      ['Operator Rank 8', { type: 'half_later', categories: ['costly', 'very_expensive'], months: 2 }, undefined],
      ['Operator Rank 9', { type: 'half_later', categories: ['luxury'], months: 1 }, undefined],
      ['Operator Rank 10', { type: 'job_pay', percent: 100, dangerous: true }, undefined],
    ]);
    expect([rows[0].contacts, rows[0].grease, rows[2].grease]).toEqual(['The harbor master.', 'You know the docks.', LANGUAGES]);
  });
  it.each<[string, string, string]>([
    ['no percent', 'you get 7%', 'you do not get 7%'],
    ['no item for free', 'you get one more', 'you never get one more'],
    ['items of several kinds', 'of one item', 'of any items'],
    ['no raise', 'you negotiate the pay', 'you cannot negotiate the pay'],
    ['no double pay', 'you double the', 'you can no longer double the'],
    ['half of a sale', 'when buying a Luxury', 'when selling a Luxury'],
    ['no half', 'a Luxury item, you pay', 'a Luxury item, you cannot pay'],
    ['no language', 'as well as a single language of each', 'but no single language of each'],
    ['no cultures', 'You wave at 1', 'You do not wave at 1'],
    ['a deal nobody knows', 'when you buy 8 or more', 'when you sell 8 or more'],
    ['a deal with a condition nobody knows', 'for free.', 'for free, on Sundays.'],
    ['a price category nobody knows', 'Costly or Very', 'Costly or Shiny Very'],
    ['a language nobody can count', '1 other culture', 'some other cultures'],
    ['a level that is cut in two', 'at Skill Level 3', 'at Skill Level 1 0'],
    ['a deal of one kind of Job only', 'pay per person up', 'pay per person for a Dangerous Job up'],
    ['a language without a level', 'at Skill Level 3', 'at a good Skill Level'],
    ['no contacts', 'Contacts &amp; Clients', 'Friends'],
  ])('has no row at all with %s', (_what, a, b) => {
    expect(OPERATOR).toContain(a);
    expect(operators(OPERATOR.replace(a, b))).toEqual([]);
  });
});

it('stays linear on hostile text (CWE-1333), and a block that never ends costs its section only', () => {
  const big = [
    ...Array.from({ length: 300 }, () => `## Company ${'A '.repeat(40)}\n${'Gear : '.repeat(200)}\n${'('.repeat(1900)}`),
    ...Array.from({ length: 300 }, () => `## Backup Rank 1\nCombat Number : 1 • SP : 1 • HP : 1 • MOVE & BODY : 1 A${' a'.repeat(900)}`),
    ...Array.from({ length: 300 }, () => `## Operator Rank 1\nGrease : ${'1 other culture as well as '.repeat(70)}\nHaggle : If successful, you can get ${'1 '.repeat(900)}`),
  ].join('\n');
  const t = performance.now();
  expect(parseRoleAbilities(big)).toEqual([]);
  expect(performance.now() - t).toBeLessThan(1500);
  expect(parseRoleAbilities(MEMBER('Cook').replace('<!-- /dm:block 0123 -->', '') + `\n\n${'x\n'.repeat(500)}${MEMBER('Porter')}`).map((r) => r.name)).toEqual(['Company Porter']);
});

it('a section does not walk past page headings without an end (#502 security)', () => {
  // Twenty headings in front of one tail: each of them used to read all of it
  const open = Array.from({ length: 20 }, () => '## Company Cook\n<!-- dm:block 1 -->').join('\n');
  const lines = `${open}\n<!-- /dm:block 1 -->\n${'## Page 1\n'.repeat(5000)}`.split('\n');
  let read = 0;
  const counted = new Proxy(lines, { get: (t, k, r) => { if (typeof k === 'string' && /^\d+$/.test(k)) read++; return Reflect.get(t, k, r); } });
  expect(parseRoleAbilities({ split: () => counted } as never)).toEqual([]);
  expect(read).toBeLessThan(40_000);
});

describe('guard and schema', () => {
  const { validateItem } = { validateItem: (row: unknown) => new GameDataExtractor({ getDatabase: () => ({}) } as never, {} as never).validateItem(CAT, row) };
  const of = (kind: string, n = 0): Record<string, unknown> => ({ ...SYN_ROLE_ABILITIES.filter((r) => r.kind === kind)[n] });
  it('take the same rows, up to every limit', () => {
    const text = (n: number): string => 'x'.repeat(n);
    const full = [
      { ...of('team-member'), name: text(L.name), job: text(L.line), cover: text(L.line), skills: Array.from({ length: L.list }, () => ({ name: text(L.entry), level: L.level })), gear: Array(L.list).fill(text(L.entry)), source: 'a-book' },
      { ...of('backup'), from: 10, to: 10, count: L.count, combat_number: L.combatNumber, sp: L.sp, hp: L.hp, move: L.body, body: L.body, text: text(L.text) },
      { ...of('operator'), deal: { type: 'percent', percent: L.percent }, grease: text(L.line), grease_gain: { cultures: L.count, language_level: L.level } },
      { ...of('impact', 1), dv: L.dv, up_to: L.people },
      { ...of('awareness'), cost: L.rank, max: 1 }, { ...of('awareness'), cost: 1, max: L.rank },
    ];
    for (const row of [...SYN_ROLE_ABILITIES, ...full]) expect([CATALOG_VALIDATORS[CAT](row), validateItem(row)]).toEqual([true, { valid: true, errors: [] }]);
  });
  it.each<[string, Record<string, unknown>]>([
    ['another field', { ...of('backup'), deal: {} }],
    ['another kind', { ...of('backup'), kind: 'moto' }],
    ['a name that is a prototype key', { ...of('backup'), name: 'constructor' }],
    ['an entry that is a prototype key', { ...of('team-member'), gear: ['__proto__'] }],
    ['a STAT too many', { ...of('team-member'), stats: (of('team-member').stats as object[]).map((s) => ({ ...s, LUCK: 5 })) }],
    ['five rolls', { ...of('team-member'), stats: (of('team-member').stats as object[]).slice(1) }],
    ['a Skill with another field', { ...of('team-member'), skills: [{ name: 'a', level: 1, x: 1 }] }],
    ['a level that is no integer', { ...of('team-member'), skills: [{ name: 'a', level: 1.5 }] }],
    ['a Role nobody has', { ...of('team-member'), role: 'Pirate', role_ability_rank: 2 }],
    ['a Role without a rank', { ...of('team-member'), role: 'Tech' }],
    ['a rank without a Role', { ...of('team-member'), role_ability_rank: 2 }],
    ['ranks that go backwards', { ...of('operator'), from: 5, to: 4 }],
    ['rank 11', { ...of('operator'), to: 11 }],
    ['a deal with the field of another', { ...of('operator'), deal: { type: 'percent', percent: 5, per: 2 } }],
    ['a deal nobody knows', { ...of('operator'), deal: { type: 'free' } }],
    ['a deal without a category', { ...of('operator'), deal: { type: 'half_later', categories: [], months: 1 } }],
    ['a gain with half of its fields', { ...of('operator'), grease_gain: { cultures: 1 } }],
    ['an audience nobody knows', { ...of('impact'), audience: 'everybody' }],
    ['DV 0', { ...of('impact'), dv: 0 }],
    ['DV 100', { ...of('impact'), dv: 100 }],
    ['a small group without its size', { ...of('impact', 1), up_to: undefined }],
    ['one person with a size', { ...of('impact'), up_to: 3 }],
    ['an ability nobody knows', { ...of('awareness'), ability: 'luck' }],
    ['an ability for free', { ...of('awareness'), cost: 0 }],
    ['more steps than the highest rank pays', { ...of('awareness'), cost: 5, max: 3 }],
    ['too long a text', { ...of('backup'), text: 'x'.repeat(L.text + 1) }],
  ])('refuse %s', (_what, row) => {
    expect(CATALOG_VALIDATORS[CAT](row)).toBe(false);
    expect(validateItem(row).valid).toBe(false);
  });
  it('a row only the guard refuses gets a fixed text', () => {
    expect(validateItem({ ...of('operator'), from: 5, to: 4 }).errors).toEqual([ROLE_ABILITY_GUARD_ERROR]);
  });
});

describe('Charismatic Impact (#504)', () => {
  const rows = (text: string) => parseRoleAbilities(text).map((r) => (r.kind === 'impact' ? [r.audience, r.dv, r.up_to] : r.kind));
  const ALL = [['single', 7, undefined], ['small', 11, 4], ['huge', 16, undefined]];

  it('reads the three DVs from the one sentence, also when it stands there twice', () => {
    expect(rows(IMPACT)).toEqual(ALL);
    expect(parseRoleAbilities(IMPACT).map((r) => r.name)).toEqual(['Single Passenger', 'Small Group', 'Huge Group']);
    expect(rows([IMPACT, 'He rolls 4 (his Charismatic Impact Rank) + 1d10 vs. DV9.', IMPACT].join('\n\n'))).toEqual(ALL);
  });
  it.each([
    ['one number missing', IMPACT.replace('DV11 for', 'some for')], ['other words', IMPACT.replace('vs. a', 'vs. almost a')], ['a DV out of range', IMPACT.replace('DV7', 'DV0')],
    ['cut by the end of the line', IMPACT.replace(', or DV16', '\nor DV16')], ['a group that is not the one', IMPACT.replace('Huge Group', 'Huge Groupie')],
    ['two sentences that disagree', `${IMPACT}\n\n${IMPACT.replace('DV16', 'DV17')}`], ['a second one nobody can read', `${IMPACT}\n\nby rolling Charismatic Impact as usual`],
  ])('none of them with %s (#252)', (_what, text) => {
    expect(rows(text)).toEqual([]);
  });
  it('is over quickly with a line or a book made of it', () => {
    const start = Date.now();
    parseRoleAbilities(`${'rolling Charismatic Impact + 1d10 vs. a DV7 for a Single '.repeat(30)}\n`.repeat(20_000));
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe('Combat Awareness (#505)', () => {
  const rows = (text: string) => parseRoleAbilities(text).map((r) => (r.kind === 'awareness' ? [r.ability, r.cost, r.max] : r.kind));
  const ALL = [['deflection', 5, 2], ['fumble', 3, 1], ['initiative', 1, undefined], ['precision', 2, 4], ['weakness', 1, undefined], ['detection', 1, undefined]];
  it('reads what each of the six abilities costs, and nothing of the example in front of them', () => {
    expect(rows(SOLO)).toEqual(ALL);
    expect(rows(`${SOLO}\n\n${SOLO.slice(SOLO.indexOf('## Combat Awareness (solo'))}`)).toEqual(ALL); // printed twice
    expect(new Set(parseRoleAbilities(SOLO).map((r) => precedenceKey(CAT, r))).size).toBe(6);
  });
  it.each<[string, string, string]>([
    ['no heading of the ability', 'Combat Awareness (solo Role Ability)', 'Combat Awareness'], ['one ability missing', '## ▶ Threat Detection', '## Somebody else'],
    ['steps that do not go up evenly', 'For 6 points, you add a +3', 'For 7 points, you add a +3'], ['a step worth two', 'For 4 points, you add a +2', 'For 4 points, you add a +3'],
    ['a last step in other words', 'For 8 points, you add', 'For 8 points you add'], ['a last step without its end', 'you take this Round by 2.', 'you take this Round by 2'], ['a step in other words', 'you add a +1 to any Attacks made', 'you add a +1 to most Attacks made'], ['a point worth two', 'adds a +1 to Initiative', 'adds a +2 to Initiative'],
    ['an ability that is no longer bought once', 'you ignore critical failures', 'you like critical failures'], ['more steps than the rank can pay', 'For 10 points, decrease the first damage you take this Round by 2', 'For 10 points, decrease the first damage you take this Round by 2. For 15 points, decrease the first damage you take this Round by 3'],
    ['two texts that disagree', '## Page 9', '## ▶ Fumble Recovery\n\nFor 4 points, you ignore critical failures.'],
  ])('has no row at all with %s', (_what, a, b) => {
    expect(SOLO).toContain(a);
    expect(rows(SOLO.replace(a, b))).toEqual([]);
  });
  it('stays linear, also with headings without an end (CWE-407)', () => {
    const start = Date.now();
    expect(rows(`## Combat Awareness (solo Role Ability)\n${'## Threat Detection\n<!-- dm:block 1 -->\n'.repeat(100_000)}`)).toEqual([]);
    expect(rows(`## Combat Awareness (solo Role Ability)\n## Precision Attack\n${'For 1 points, a '.repeat(360)}`)).toEqual([]);
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe('role-abilities extraction', () => {
  const CORE = 'cyberpunk-red';
  const complete = vi.fn(async () => { throw new Error('no LLM call is allowed'); });
  async function extract(slug: string, text: string, before?: object): Promise<Record<string, any>> {
    const { staging, output } = bookFiles(slug);
    await fs.mkdir(path.dirname(staging), { recursive: true });
    await fs.writeFile(staging, text, 'utf-8');
    if (before) await fs.writeFile(output, JSON.stringify(before), 'utf-8');
    const stmt = { run: vi.fn(() => ({ changes: 1 })), get: vi.fn(() => undefined), all: vi.fn(() => []) };
    await new GameDataExtractor({ getDatabase: () => ({ prepare: () => stmt }) } as never, { complete, parseJSON: (t: string) => JSON.parse(t) } as never)
      .extract('12345678-1234-4234-8234-123456789012', staging, [CAT]);
    const out = JSON.parse(await fs.readFile(output, 'utf-8'));
    await fs.rm(staging, { force: true });
    await fs.rm(output, { force: true });
    return out;
  }
  beforeEach(() => { complete.mockClear(); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('needs the heading of one of the three Role Abilities, and never the LLM', async () => {
    expect(['## Teamwork (exeC Role Ability)', '## Backup (lawman Role Ability)', '### ▶ Operator (FixeR Role Ability)'].map((l) => chunkHasEvidence(CAT, l))).toEqual([true, true, true]);
    expect(['## Backup in acTion', 'The Role Ability is Backup (Lawman Role Ability)', '## Moto (nomAD Role Ability)'].map((l) => chunkHasEvidence(CAT, l))).toEqual([false, false, false]);
    const out = await extract(CORE, CORE_BOOK);
    expect(out.extraction_metadata[CAT]).toMatchObject({ status: 'success', count: CORE_ROLE_ABILITY_ROW_COUNT });
    expect(out[CAT].map((r: RoleAbilityRow) => r.kind)).toEqual([...Array(5).fill('team-member'), ...Array(6).fill('backup'), ...Array(6).fill('operator'), ...Array(3).fill('impact'), ...Array(6).fill('awareness')]);
    expect((await extract('example-supplement', '# Empty')).extraction_metadata[CAT]).toMatchObject({ status: 'success', count: 0 });
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([['a class', 'True Job :', 25], ['a band of Backup', 'SP : 4', 20], ['the Operator ranks', 'Grease :', 20], ['the DVs of Charismatic Impact', 'rolling Charismatic Impact', 23], ['the cost of an ability', 'Each point adds', 20]])('the Core without %s is suspicious, with fixed public texts and no second look', async (_what, cut, count) => {
    const out = await extract(CORE, CORE_BOOK.replace(cut, 'Nothing'));
    const shown = (projectStatusMetadata(out.extraction_metadata) as Record<string, any>)[CAT];
    expect(shown).toMatchObject({ status: 'suspicious', count, suspicious_reason: 'Core Rulebook Role Ability tables missing or incomplete', incomplete_reason: `${count} of 26 Core Rulebook Role Ability rows extracted` });
    expect(out.extraction_metadata[CAT]).not.toHaveProperty('auto_retried');
    expect(vi.mocked(console.log).mock.calls.flat().filter((l) => /retry/i.test(String(l)))).toEqual([]);
    expect((await extract('example-supplement', CORE_BOOK.replace(cut, 'Nothing'))).extraction_metadata[CAT].status).toBe('success');
    expect(complete).not.toHaveBeenCalled();
  });

  it('of the run before it keeps classes by name, and the ranks of a kind as a whole', () => {
    const own = [...members(MEMBER('Cook')), ...backups(BACKUP)];
    const old = [...members([MEMBER('COOK'), MEMBER('Porter')].join('\n\n')), { ...own[1], from: 5, to: 5, name: 'old' }, ...operators(OPERATOR)];
    expect(withPreviousRows(CAT, own, old).map((r) => (r as RoleAbilityRow).name)).toEqual([...own, old[1], ...operators(OPERATOR)].map((r) => r.name));
  });

  it('a run for this category leaves the others as they were', async () => {
    const out = await extract(CORE, CORE_BOOK, { hazards: SYN_HAZARDS, extraction_metadata: { hazards: { status: 'success', count: SYN_HAZARDS.length }, normalization_version: 1 } });
    expect(out.hazards).toEqual(SYN_HAZARDS);
    expect(out[CAT]).toHaveLength(26);
  });

  it('UPGRADE_VERSION 42 re-extracts only this category, for a Core file without its entry', () => {
    expect(UPGRADE_VERSION).toBeGreaterThanOrEqual(42);
    const meta = { ...Object.fromEntries(CATALOG_CATEGORIES.filter((c) => c !== CAT).map((c) => [c, {}])), upgrade_version: 41 };
    expect(upgradeCategories({ extraction_metadata: meta }, 42, CORE)).toEqual([CAT]);
    expect(upgradeCategories({ extraction_metadata: meta }, 42, 'example-supplement')).toEqual([]);
    expect(upgradeCategories({ extraction_metadata: { ...meta, [CAT]: {} } }, 42, CORE)).toEqual([]);
  });

  it('UPGRADE_VERSION 43 reads it again while it has rows and no DV of Charismatic Impact (#504)', () => {
    const meta = { ...Object.fromEntries(CATALOG_CATEGORIES.map((c) => [c, {}])), upgrade_version: 42 };
    const file = (rows: readonly RoleAbilityRow[]) => ({ extraction_metadata: meta, [CAT]: rows });
    const before = SYN_ROLE_ABILITIES.filter((r) => r.kind !== 'impact');
    expect(upgradeCategories(file(before), 43, CORE)).toEqual([CAT]);
    expect(upgradeCategories(file(before), 43, 'example-supplement')).toEqual([]);
    expect(upgradeCategories(file(SYN_ROLE_ABILITIES), 43, CORE)).toEqual([]);
  });

  it('UPGRADE_VERSION 44 likewise without the costs of Combat Awareness (#505)', () => {
    const meta = { ...Object.fromEntries(CATALOG_CATEGORIES.map((c) => [c, {}])), upgrade_version: 43 };
    const file = (rows: readonly RoleAbilityRow[]) => ({ extraction_metadata: meta, [CAT]: rows });
    expect(upgradeCategories(file(SYN_ROLE_ABILITIES.filter((r) => r.kind !== 'awareness')), 44, CORE)).toEqual([CAT]);
    expect(upgradeCategories(file(SYN_ROLE_ABILITIES), 44, CORE)).toEqual([]);
  });
});
