// #549: reading Skill bonuses out of cyberware texts (Core PDF p.359-368). Invented [EXAMPLE] names, Skills and numbers.
import { describe, it, expect } from 'vitest';
import { bonusSkills, bonusesFor, claimedNow, gearSkillBonuses, namesNoSkills, readSkillBonuses, readWorksAs, skillBonusTerms, skillBonusViews } from './skillBonus.js';

const SKILLS = ['Humming', 'Whistle Tune', 'Tune', 'Knots and Ropes', 'Ropes', 'Juggle (x2)', 'Play Kazoo'];
const read = (text: string, name = '[EXAMPLE] Tuner') => readSkillBonuses(name, text);

describe('readSkillBonuses', () => {
  it.each([
    ['one Skill', 'Adds +2 to Humming Skill Checks.', [{ value: 2, list: 'Humming' }]],
    ['a list', 'User adds +3 to their Humming, Whistle Tune, & Ropes Skills.', [{ value: 3, list: 'Humming, Whistle Tune, & Ropes' }]],
    ['no closing word', 'Adds +1 to Humming.', [{ value: 1, list: 'Humming' }]],
    ['two clauses', 'Adds +2 to Humming Checks and also adds +1 to Tune Skill.', [{ value: 2, list: 'Humming' }, { value: 1, list: 'Tune' }]],
    ['a condition behind it', 'Adds +2 to Humming Skill for Checks which include a crowd.', [{ value: 2, list: 'Humming', when: 'Checks which include a crowd' }]],
    ['a condition behind the last one', 'Adds +2 to Humming skill and also adds +1 to Tune Skill in rain.', [{ value: 2, list: 'Humming', when: 'in rain' }, { value: 1, list: 'Tune', when: 'in rain' }]],
    ['a condition before it', 'When humming in rain, the user adds +2 to Humming Skill.', [{ value: 2, list: 'Humming', when: 'When humming in rain' }]],
    ['copies', 'If three or more are installed, adds +2 to Humming.', [{ value: 2, list: 'Humming', copies: 3 }]],
    ['the other piece also in the body', 'Adds +2 to Humming if user also has [EXAMPLE] Reed.', [{ value: 2, list: 'Humming', with: '[EXAMPLE] Reed' }]],
    ['a sentence glued on without a period', 'Adds +2 to Humming Skill The case is blue.', [{ value: 2, list: 'Humming' }]],
  ])('%s', (_what, text, want) => expect(read(text)).toEqual(want));

  it('a pair printed on both pieces: the partner is the other one, neither is no bonus', () => {
    const text = 'A user with [EXAMPLE] Tuner and [EXAMPLE] Reed adds +2 to Humming Skill for having both.';
    expect(read(text)).toEqual([{ value: 2, list: 'Humming', with: '[EXAMPLE] Reed' }]);
    expect(read(text, '[EXAMPLE] Reed')).toEqual([{ value: 2, list: 'Humming', with: '[EXAMPLE] Tuner' }]);
    expect(read(text, '[EXAMPLE] Bow')).toEqual([]);
  });

  it.each(['involving a crowd', 'that need a crowd', 'made in a crowd', 'against a crowd'])('a condition it does not know ("%s") is still a condition', (rest) => {
    expect(read(`Adds +2 to Humming Skill Checks ${rest}.`)[0]).toHaveProperty('when');
    expect(read(`Adds +2 to Humming Checks ${rest} ${'x '.repeat(200)}.`)[0].when!.length).toBeLessThanOrEqual(60);
  });

  it.each([
    'Adds +2 to Humming Checks, which include a crowd.', 'Adds +2 to Humming Checks (crowds only).', 'Adds +2 to Humming Checks - crowds only.',
    'Adds +2 to Humming Checks Only for crowds.', 'Adds +2 to Humming Skill, crowds only.', 'For Checks involving a crowd, user adds +2 to Humming.',
    'On a stage, user adds +2 to Humming.', 'Underwater, user adds +2 to Humming.', `When ${'very '.repeat(60)}loud, user adds +2 to Humming.`,
  ])('is a condition: %s', (text) => {
    expect(read(text)).toHaveLength(1);
    expect(read(text)[0].when).toBeTruthy();
  });

  it('two bonuses joined by "and" have none', () => {
    expect(read('Adds +2 to Humming Skill, and +1 to Tune Skill.')).toEqual([{ value: 2, list: 'Humming' }, { value: 1, list: 'Tune' }]);
  });

  it('nothing without a text, with a value of 0 or over 10, and quickly for a long text', () => {
    for (const text of [undefined, 7, '', 'No bonus.', 'Adds +0 to Humming.', 'Adds +11 to Humming.']) expect(readSkillBonuses('x', text)).toEqual([]);
    const start = Date.now();
    readSkillBonuses('x', 'user with a and '.repeat(100_000) + '+2 to Humming');
    read('+1 to a if '.repeat(100_000));
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe('bonusSkills', () => {
  it.each([
    ['Humming', ['Humming']],
    ['Whistle Tune, Humming', ['Whistle Tune', 'Humming']],
    ['Humming & Tune', ['Humming', 'Tune']],
    ['Knots & Ropes', ['Knots and Ropes']],
    ['Juggle (x2) and Juggle', ['Juggle (x2)']],
    ['Humming and Chess', []],
    ['Initiative Rolls', []],
    ['and Humming', []],
    ['', []],
  ])('%s', (list, want) => expect(bonusSkills(list, SKILLS)).toEqual(want));
});

describe('the bonuses of a body', () => {
  const piece = (name: string, text: string, more: object = {}) => ({ name, working: true, rules: { skill_bonuses: readSkillBonuses(name, text) }, ...more });
  const views = (...pieces: ReturnType<typeof piece>[]) => skillBonusViews(pieces, SKILLS);
  const TUNER = piece('Tuner', 'Adds +2 to Humming.');

  it('only working pieces, a medical-grade one never, and copies once', () => {
    expect(views(TUNER, TUNER)).toEqual([{ name: 'Tuner', value: 2, skills: ['Humming'] }]);
    expect(views({ ...TUNER, working: false }, piece('Tuner', 'Adds +2 to Humming.', { medicalGrade: true }))).toEqual([]);
  });

  it('enough copies', () => {
    const p = piece('Bead', 'If three or more are installed, adds +2 to Humming.');
    expect(views(p, p)).toEqual([]);
    expect(views(p, p, { ...p, working: false })).toEqual([]);
    expect(views(p, p, p)).toHaveLength(1);
    expect(views(p, p, p, p)).toHaveLength(1);
  });

  it('a pair gives its bonus once, and nothing while one is missing or broken', () => {
    const text = 'A user with Reed and Bow adds +2 to Humming Skill for having both.';
    const reed = piece('Reed', text);
    const bow = piece('Bow', text);
    expect(views(reed)).toEqual([]);
    expect(views(bow, { ...reed, working: false })).toEqual([]);
    expect(views(reed, bow)).toEqual([{ name: 'Reed', value: 2, skills: ['Humming'] }]);
    // the text on one of the two is enough
    expect(views(piece('Reed', ''), bow)).toEqual([{ name: 'Bow', value: 2, skills: ['Humming'] }]);
  });

  it('the terms of a check: its Skill or specialty, conditions only when claimed, the three highest', () => {
    const all = views(TUNER, piece('Crowd Ear', 'Adds +4 to Humming Checks involving a crowd.'), piece('Kazoo Lip', 'Adds +3 to Play Kazoo.'),
      piece('A', 'Adds +1 to Humming.'), piece('B', 'Adds +3 to Humming.'));
    expect(skillBonusTerms(all, 'humming').map((t) => t.label)).toEqual(['B', 'Tuner', 'A']);
    expect(skillBonusTerms(all, 'Humming', ['Crowd Ear'])).toEqual([
      { source: 'cyberware', label: 'Crowd Ear', value: 4 }, { source: 'cyberware', label: 'B', value: 3 }, { source: 'cyberware', label: 'Tuner', value: 2 },
    ]);
    expect(claimedNow(bonusesFor(all, 'Humming'), ['Crowd Ear', 'Tuner', 'Kazoo Lip'])).toEqual(['Crowd Ear']);
    expect(bonusesFor(all, 'Tune')).toEqual([]);
    expect(bonusesFor(views(piece('Pick', 'Adds +2 to Play Instrument.')), 'Play Instrument (Lute)')).toEqual([]); // not a catalog Skill here
    const pick = skillBonusViews([piece('Pick', 'Adds +2 to Play Instrument.')], ['Play Instrument']);
    expect(skillBonusTerms(pick, 'Play Instrument (Lute)')).toHaveLength(1);
  });
});

it('namesNoSkills knows only a bonus to Skills the text leaves out', () => {
  expect(namesNoSkills('[EXAMPLE] Adds +2 to multiple odd Skills.')).toBe(true);
  for (const text of [undefined, 'Adds +2 to Humming and Tune Skills.', 'Adds +1 to Aimed Shots.', 'Adds +2 to Initiative Rolls. Many Skills help.', 'Adds +1 to several things. Skills are fun.']) {
    expect(namesNoSkills(text)).toBe(false);
  }
});

it('a condition without a comma behind it is still one', () => {
  expect(read('While humming in rain adds +2 to Humming Skill.')).toEqual([{ value: 2, list: 'Humming', when: 'While humming in rain adds' }]);
});

it('a text with more bonuses than any real one gives none, and a hostile book stays cheap (CWE-407)', () => {
  expect(read('Adds +1 to Humming, '.repeat(10))).toHaveLength(10);
  expect(read('Adds +1 to Humming, '.repeat(11))).toEqual([]);
  const many = `${'user with and and '.repeat(55)}${'+1 to a '.repeat(125)}`;
  const few = `${'user with and and '.repeat(100)}${'+1 to a '.repeat(10)}`;
  const start = performance.now();
  for (let i = 0; i < 500; i++) { read(many); read(few); }
  expect(performance.now() - start).toBeLessThan(3000);
});

it('a condition beside a copy count, in brackets or before a later bonus is kept', () => {
  expect(read('If two or more are installed, user adds +2 to Humming Checks which include rain.')).toEqual([{ value: 2, list: 'Humming', copies: 2, when: 'which include rain' }]);
  expect(read('Adds +2 to Humming Checks (Rain only).')[0].when).toBeDefined();
  expect(read('Adds +1 to Tune, and when singing +2 to Humming.').every((b) => b.when !== undefined)).toBe(true);
});

describe('gear (#608)', () => {
  const gear = (text: string) => gearSkillBonuses('[EXAMPLE] Horn', text);

  it('a look back is no condition, and "but only if" counts for its own bonus alone', () => {
    expect(gear('In addition to all this, it adds +2 to Humming Skill, and adds +3 to Tune Skill, but only if you wear the horn.'))
      .toEqual([{ value: 2, list: 'Humming' }, { value: 3, list: 'Tune', when: 'only if you wear the horn' }]);
    expect(gear('Adds +2 to Humming Skill, but only if you wear the horn.')).toEqual([{ value: 2, list: 'Humming', when: 'only if you wear the horn' }]);
  });

  it('a long condition is cut between two words', () => {
    const when = gear(`Adds +2 to Humming Skill if the horn is ${'very '.repeat(30)}loud.`)[0].when!;
    expect(when.length).toBeLessThanOrEqual(60);
    expect(when).toMatch(/ very$/);
  });

  it('a drug gives nothing for being owned', () => {
    expect(gear('Primary Effect: Adds +2 to Humming Skill.')).toEqual([]);
  });

  it('readWorksAs names the gear that an implant is', () => {
    expect(readWorksAs('Neat. Fully functional Odd Horn (see there) in the arm.')).toBe('Odd Horn');
    for (const text of ['Fully functional.', 'fully functional Odd Horn.', undefined, 7]) expect(readWorksAs(text)).toBeUndefined();
  });

  it('copies count once, also one in the body, and a carried one is a gear term', () => {
    const rules = { skill_bonuses: gear('Adds +2 to Humming Skill.') };
    const piece = (isGear: boolean) => ({ name: '[EXAMPLE] Horn', working: true, gear: isGear, rules });
    const carried = skillBonusViews([piece(true), piece(true)], SKILLS);
    expect(carried).toEqual([{ name: '[EXAMPLE] Horn', value: 2, skills: ['Humming'], gear: true }]);
    expect(skillBonusTerms(carried, 'Humming', [])).toEqual([{ source: 'gear', label: '[EXAMPLE] Horn', value: 2 }]);
    const both = skillBonusViews([piece(false), piece(true)], SKILLS);
    expect(skillBonusTerms(both, 'Humming', [])).toEqual([{ source: 'cyberware', label: '[EXAMPLE] Horn', value: 2 }]);
  });
});
