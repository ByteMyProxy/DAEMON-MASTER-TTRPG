// @vitest-environment jsdom
// #784: the combat log: its tags, its size, and what of it survives a reload. Invented data.
import { beforeEach, describe, expect, it } from 'vitest';
import { LOG_MAX, readLog, resultTag, writeLog, type LogLine } from './combatLog';
import { logGmCombat } from './gmCombat';
import { useCombatStore } from '@/state/combatStore';
import { resetBoard } from '@/pages/__fixtures__/board';
import type { EncounterView } from '@shared/types/combat';

const store = () => useCombatStore.getState();
const fight = (id: string, more: Partial<EncounterView> = {}) => ({ id, campaign_id: 'c', round: 1, active_combatant_id: 'a', turn_version: 1, order: [], combatants: [], blast: null, ...more }) as unknown as EncounterView;
const hit = { attack: { hit: true }, hp_before: 20, hp_after: 13, damage: {} };

beforeEach(() => { resetBoard(); });

describe('resultTag', () => {
  it.each([
    [hit, '-7 HP'],
    [{ ...hit, attack: { hit: false } }, 'MISS'],
    [{ ...hit, hp_after: 20 }, 'ARMOR HELD'],
    [{ ...hit, hp_after: 20, damage: undefined }, 'NO DAMAGE'],
    [{ ...hit, hp_before: 0, hp_after: 0, damage: { penetrating_damage: 10 } }, 'HIT AT 0 HP'],
    [{ ...hit, hp_before: 0, hp_after: 0, damage: { penetrating_damage: 0, bonus_damage: 0 } }, 'ARMOR HELD'],
    [{ ...hit, hp_after: 20, damage: undefined, resist: { sleep: { minutes: 1 }, passed: false } }, 'ASLEEP'], // #600
    [{ ...hit, hp_after: 20, damage: undefined, resist: { sleep: { minutes: 1 }, passed: true } }, 'NO DAMAGE'],
    [{ ...hit, hp_after: 20, damage: undefined, resist: { sleep: { minutes: 1 }, passed: false, out_already: true } }, 'NO DAMAGE'],
    [{ ...hit, hp_after: 20, damage: undefined, resist: { disables: 2, passed: false } }, 'EMP'], // #601
    [{ ...hit, hp_after: 20, damage: undefined, resist: { disables: 2, passed: true } }, 'NO DAMAGE'],
    [{ area: 'blast', attack: { hit: true }, targets: [{ hp_before: 9, hp_after: 9 }, { hp_before: 9, hp_after: 9, resist: { sleep: { minutes: 1 }, passed: false } }] }, 'ASLEEP'],
    [{ ...hit, shield: {} }, 'SHIELD'],
    [{ ...hit, human_shield: { hp_before: 9, hp_after: 4 } }, '-5 HP, IN THE WAY'],
    [{ area: 'blast', attack: { hit: false }, targets: [] }, 'MISS'],
    [{ area: 'blast', placed: true, attack: { hit: false }, targets: [{ hp_before: 20, hp_after: 15 }, { hp_before: 9, hp_after: 0 }] }, '-14 HP'],
    [{ suppression: {}, targets: [{ must_take_cover: true }, { must_take_cover: false }] }, '1 TO COVER'],
    [{ suppression: {}, targets: [{ must_take_cover: false }] }, 'HOLD OUT'],
    [{ survived: false }, 'FAILED'],
    [null, undefined],
  ])('%j -> %s', (result, tag) => { expect(resultTag(result as never)).toBe(tag); });
});

describe('the log of a fight', () => {
  it('keeps the newest hundred lines, with their Round', () => {
    store().applyEncounter(fight('e'));
    for (let i = 0; i < LOG_MAX + 5; i++) store().addLogEntry(`line ${i}`);
    expect(store().combatLog).toHaveLength(LOG_MAX);
    expect(store().combatLog[0]).toEqual({ text: `line ${LOG_MAX + 4}`, round: 1, turn: 'e/1/a' });
  });

  it('is there again after a reload, one per fight, and gone when the fight is ended', async () => {
    store().applyEncounter(fight('e'));
    store().addLogEntry('kept', undefined, '-7 HP');
    useCombatStore.setState({ encounter: null, combatLog: [], logFor: null }); // the page loads again
    store().applyEncounter(fight('e'));
    expect(store().combatLog).toEqual([{ text: 'kept', round: 1, tag: '-7 HP', turn: 'e/1/a' }]);
    store().applyEncounter(fight('other'));
    expect(store().combatLog).toEqual([]);
    store().applyEncounter(fight('e'));
    expect(store().combatLog).toHaveLength(1);
    writeLog('e', []);
    expect(readLog('e')).toEqual([]);
  });

  it('takes over what another tab wrote, and leaves out an answer of the fight before', () => {
    store().applyEncounter(fight('e'));
    store().addLogEntry('mine');
    writeLog('e', [{ text: 'theirs', round: 1 }, ...store().combatLog]);
    window.dispatchEvent(new StorageEvent('storage', { key: 'daemon-combat-log' }));
    store().addLogEntry('mine again');
    expect(readLog('e').map((l) => l.text)).toEqual(['mine again', 'theirs', 'mine']);
    store().applyEncounter(fight('next'));
    store().setLastResult(null, 'late', undefined, 'e');
    useCombatStore.setState({ encounter: null, combatLog: [], logFor: null }); // between two fights
    store().addLogEntry('late', undefined, undefined, 'e');
    expect([store().last, store().combatLog]).toEqual([null, []]);
  });

  it('takes nothing from the storage that is not a line, and no more than five fights', () => {
    for (const stored of ['nonsense', '{}', '[null,1,{"fight":"e","lines":"x"}]']) {
      localStorage.setItem('daemon-combat-log', stored);
      expect(readLog('e'), stored).toEqual([]);
    }
    localStorage.setItem('daemon-combat-log', JSON.stringify([{ fight: 'e', lines: [null, { text: 5 }, { text: 'ok', round: 'x', tag: 7, html: '<b>' }] }]));
    expect(readLog('e')).toEqual([{ text: 'ok', round: null }] satisfies LogLine[]);
    for (let i = 0; i < 7; i++) writeLog(`f${i}`, [{ text: 'x', round: 1 }]);
    expect([readLog('e'), readLog('f1'), readLog('f2')].map((l) => l.length)).toEqual([0, 0, 1]);
  });

  it('has what the GM did to somebody, not what was refused', () => {
    const lines: unknown[] = [];
    logGmCombat([{ kind: 'applied', text: 'HP 30 → 25', tag: '-5 HP' }, { kind: 'refused', text: 'no' }], (...line) => lines.push(line));
    expect(lines).toEqual([['GM: HP 30 → 25', '-5 HP']]);
  });
});

describe('the last result', () => {
  it('is old once somebody else is chosen or the Turn moves on, not when the same Turn is read again', () => {
    const after = (what: () => void) => {
      store().applyEncounter(fight('e'));
      store().setLastResult(hit as never, 'hit');
      what();
      return store().last?.old;
    };
    expect(after(() => store().applyEncounter(fight('e', { turn_version: 2 })))).toBe(false);
    expect(after(() => store().setTarget('b'))).toBe(true);
    expect(after(() => store().setActor('b'))).toBe(true);
    expect(after(() => store().applyEncounter(fight('e', { active_combatant_id: 'b' })))).toBe(true);
    expect(after(() => store().applyEncounter(fight('e', { round: 2 })))).toBe(true);
  });
});
