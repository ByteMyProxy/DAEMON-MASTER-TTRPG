// #574: what the Interface Abilities see and touch (Core PDF p.200-201). Invented [EXAMPLE] data.
import { describe, it, expect } from 'vitest';
import type { ICENode, NetFloor } from '../types/netrun.js';
import { NETRUN_ERRORS } from './rules.js';
import { MAX_VIRUSES, VIRUS_LIMITS, abilityProblem, lowestFloors, mergeViruses, operateProblem, pathfinderSees, plainText, readVirusOffer, readViruses, withViruses } from './abilities.js';

const floor = (level: string, over: Partial<NetFloor> = {}): NetFloor => ({ level, floor_type: 'empty', ice: [], ...over });
const gate = (level: string, dv?: number, over: Partial<NetFloor> = {}) => floor(level, { floor_type: 'password', ...(dv === undefined ? {} : { dv }), ...over });
const dvOf = (f: NetFloor) => f.dv;
const sees = (floors: NetFloor[], total: number, current_floor = 0) => pathfinderSees({ floors, current_floor }, total, dvOf).map((i) => floors[i].level);

describe('pathfinderSees', () => {
  const plain = ['1', '2', '3', '4', '5'].map((l) => floor(l));
  it('shows as many floors as the check, from where the runner stands', () => {
    expect(sees(plain, 3)).toEqual(['2', '3', '4']);
    expect(sees(plain, 60)).toEqual(['2', '3', '4', '5']);
    expect(sees(plain, 1, 2)).toEqual(['4']);
    for (const none of [0, -3]) expect(sees(plain, none)).toEqual([]);
  });
  it('stops at the first Password with a DV higher than the check, which it still shows; a tie sees past it', () => {
    const tower = [floor('1'), gate('2', 9), floor('3')];
    expect(sees(tower, 8)).toEqual(['2']);
    expect(sees(tower, 9)).toEqual(['2', '3']);
    expect(sees([floor('1'), gate('2', 9, { opened: true }), floor('3')], 5)).toEqual(['2', '3']);
    expect(sees([floor('1'), gate('2'), floor('3')], 60)).toEqual(['2']); // nobody knows its DV
    expect(sees([gate('1', 9), floor('2')], 8)).toEqual([]);
  });
  it('goes down every branch, the nearest floors first, and a Password closes only its own', () => {
    const tree = [floor('1'), floor('2'), gate('3a', 12), floor('4a'), floor('3b'), floor('4b')];
    expect(sees(tree, 3)).toEqual(['2', '3a', '3b']);
    expect(sees(tree, 10)).toEqual(['2', '3a', '3b', '4b']);
    expect(sees(tree, 12)).toEqual(['2', '3a', '3b', '4a', '4b']);
  });
});

describe('where an ability works', () => {
  it('the lowest floors are those at the greatest depth, whatever their place in the list', () => {
    expect(lowestFloors([floor('1'), floor('2'), floor('3a'), floor('4a'), floor('3b')])).toEqual([3]);
    expect(lowestFloors([floor('1'), floor('2a'), floor('2b')])).toEqual([1, 2]);
    expect(lowestFloors([])).toEqual([]);
  });
  it('a Control Node of somebody else needs no DV of its own; without any DV it is refused', () => {
    const at = (over: Partial<NetFloor>) => abilityProblem({ floors: [floor('1', { floor_type: 'control_node', ...over })], current_floor: 0 }, 'control', dvOf);
    expect(at({ dv: 9 })).toBeNull();
    expect(at({})).toBe(NETRUN_ERRORS.DV_UNKNOWN);
    expect(at({ control: { by: '[EXAMPLE] Rival', check: 14 } })).toBeNull();
    expect(at({ dv: 9, control: { by: 'runner', check: 14 } })).toBe(NETRUN_ERRORS.NODE_HELD);
    expect(at({ dv: 9, broken: true })).toBe(NETRUN_ERRORS.NODE_BROKEN);
  });
  it('operating: only a node the runner holds that works and was not used this Turn', () => {
    const node = floor('1', { floor_type: 'control_node', control: { by: 'runner', check: 9 } });
    expect(operateProblem(node)).toBeNull();
    expect(operateProblem({ ...node, operated: true })).toBe(NETRUN_ERRORS.NODE_USED);
    expect(operateProblem({ ...node, broken: true })).toBe(NETRUN_ERRORS.NODE_BROKEN);
    expect(operateProblem({ ...node, control: { by: '[EXAMPLE] Rival', check: 9 } })).toBe(NETRUN_ERRORS.NODE_NOT_HELD);
    for (const none of [undefined, floor('1')]) expect(operateProblem(none)).toBe(NETRUN_ERRORS.NO_NODE);
  });
});

describe('Viruses', () => {
  const virus = (id: string, off?: string[]) => ({ id, dv: 12, date: '2026-01-01', changes: [{ text: '[EXAMPLE] quiet', ...(off ? { off } : {}) }] });
  it('switches off the Black ICE and the Control Node of the floors it names, and nothing else', () => {
    const ice = (id: string, status: string) => ({ id, name: '[EXAMPLE] Hound', status, pursuing: true, rez: { current: 5, max: 9 } }) as unknown as ICENode;
    const floors = [floor('1', { ice: [ice('a', 'active')] }), floor('2', { ice: [ice('b', 'active'), ice('c', 'destroyed')] }),
      floor('3', { floor_type: 'control_node', control: { by: 'runner', check: 9 } }), floor('4', { floor_type: 'file', files: ['x'] })];
    const next = withViruses(floors, [virus('v', ['2', '3']), virus('w', ['4', '9'])]);
    expect(next[0]).toBe(floors[0]);
    expect(next[1].ice).toMatchObject([{ status: 'derezzed', rez: { current: 0, max: 9 } }, { status: 'destroyed' }]);
    expect(next[1].ice[0]).not.toHaveProperty('pursuing');
    expect(next[2]).toEqual({ level: '3', floor_type: 'control_node', ice: [], broken: true });
    expect(next[3]).toEqual(floors[3]);
    expect(floors[1].ice[0].status).toBe('active');
  });
  it('finds Black ICE of its floor also where it was slid to, and leaves a visitor of that floor alone', () => {
    const ice = (id: string) => ({ id, name: '[EXAMPLE] Hound', status: 'active' }) as unknown as ICENode;
    const next = withViruses([floor('1'), floor('2', { ice: [ice('ice-2-0')] }), floor('3', { ice: [ice('ice-1-0')] })], [virus('v', ['2'])]);
    expect(next.map((f) => f.ice.map((i) => i.status))).toEqual([[], ['active'], ['derezzed']]);
  });
  it('reads a price only when every part is right', () => {
    const good = { changes: [{ text: ' [EXAMPLE]\n<b>doors</b> \u202estay\u0000 shut ', off: ['2', '2'] }], dv: 9, net_actions: 4 };
    expect(readVirusOffer(good)).toEqual({ changes: [{ text: '[EXAMPLE] bdoors/b stay shut', off: ['2'] }], dv: 9, cost: 4 });
    for (const bad of [{ dv: '9' }, { dv: NaN }, { net_actions: 0 }, { changes: [null] }, { changes: [{ text: '<>' }] }, { changes: [{ text: 'x', off: '2' }] },
      { changes: [{ text: 'x', off: ['12345678901'] }] }, { changes: [{ text: 'x', off: Array(VIRUS_LIMITS.floors + 1).fill('1') }] }]) {
      expect(readVirusOffer({ ...good, ...bad }), JSON.stringify(bad)).toBeNull();
    }
  });
  it('stored ones are rebuilt field by field and stay within the maximum', () => {
    expect(readViruses([virus('a'), { ...virus('b'), extra: 1 }, null, { ...virus('c'), dv: 'x' }, { ...virus(''), id: '' }])).toEqual([virus('a'), virus('b')]);
    for (const none of [undefined, 'x', {}]) expect(readViruses(none)).toEqual([]);
    const many = Array.from({ length: MAX_VIRUSES }, (_, i) => virus(`v${i}`));
    const merged = mergeViruses(many, [virus('v3'), virus('new')]);
    expect([merged.length, merged[0].id, merged.at(-1)!.id]).toEqual([MAX_VIRUSES, 'v1', 'new']);
  });
  it('plainText cuts by characters, never through one', () => {
    expect(plainText('😀'.repeat(5), 3)).toBe('😀😀😀');
    expect(plainText('\u200b \n', 10)).toBe('');
    expect(plainText('\uff1c!--X--\uff1e \ufe64b\ufe65', 50)).toBe('!--X-- b'); // wide brackets become plain ones
  });
});
