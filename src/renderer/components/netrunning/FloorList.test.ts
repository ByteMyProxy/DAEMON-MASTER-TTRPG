// @vitest-environment jsdom
// #573: the floor list offers the floors one step away, hides what is behind them and says why a way is barred. Invented data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { FloorList } from './FloorList';
import { NETRUN_ERRORS } from '@shared/netrunning/rules';
import type { NetFloor, NetrunState } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;
const onNavigate = vi.fn();
const HOUND = { id: 'ice-1-0', name: '[EXAMPLE] Hound', type: 'hellhound', status: 'active' } as never;
const floors = (over: Partial<NetFloor> = {}): NetFloor[] => [
  { level: '1', floor_type: 'empty', ice: [] },
  { level: '2', floor_type: 'password', ice: [HOUND], ...over },
  { level: '3', floor_type: 'file', ice: [], files: ['[EXAMPLE] ledger'] },
  { level: '4', floor_type: 'empty', ice: [] },
];
const show = (over: Partial<NetrunState> = {}, busy = false) => act(() => {
  root.render(createElement(FloorList, {
    run: { floors: floors(), current_floor: 0, visited_floors: [0], scouted_floors: [], status_effects: [], turn_number: 1, ...over }, onNavigate, busy,
  }));
});
const buttons = () => [...container.querySelectorAll<HTMLElement>('button, [role="button"]')];

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

describe('FloorList', () => {
  it('on a fresh dive the next floor can be entered and shows nothing of what waits there', () => {
    show();
    expect(container.textContent).toContain('NEXT');
    expect(container.textContent).not.toMatch(/Hound|CLOSED|password|ledger/i);
    expect(buttons()).toHaveLength(1);
    act(() => { buttons()[0].click(); });
    expect(onNavigate.mock.calls).toEqual([[1]]);
  });

  it('a closed Password: the way back works, the way down does not and says why', () => {
    show({ floors: floors({ ice: [] }), current_floor: 1, visited_floors: [0, 1] });
    expect(container.textContent).toContain('CLOSED');
    expect(container.textContent!.match(/CLEARED/g)).toHaveLength(1); // floor 1 only
    expect(container.querySelector('[role="note"]')!.textContent).toBe(NETRUN_ERRORS.PASSWORD_CLOSED);
    buttons().forEach((b) => act(() => { b.click(); }));
    expect(onNavigate.mock.calls).toEqual([[0]]);
  });

  it('an open Password bars nothing', () => {
    show({ floors: floors({ opened: true }), current_floor: 1, visited_floors: [0, 1] });
    expect(container.textContent).toContain('OPEN');
    expect(container.querySelector('[role="note"]')).toBeNull();
    buttons().forEach((b) => act(() => { b.click(); }));
    expect(onNavigate.mock.calls).toEqual([[0], [2]]);
  });

  it("a Kraken's lock shows no floor further down than before", () => {
    const held = { type: 'movement_locked', value: 1, source: 'ice-9-9', expires_turn: 9 } as never;
    show({ floors: floors({ opened: true, ice: [] }), current_floor: 1, visited_floors: [0, 1], status_effects: [held] });
    expect(container.textContent!.match(/NEXT/g)).toHaveLength(1);
    expect(container.querySelector('[role="note"]')!.textContent).toBe(NETRUN_ERRORS.LOCKED_DOWN);
    buttons().forEach((b) => act(() => { b.click(); }));
    expect(onNavigate.mock.calls).toEqual([[0]]);
  });

  it('a scouted floor further down is shown and cannot be entered; nothing is clickable while busy', () => {
    show({ scouted_floors: ['3'] });
    expect(buttons()).toHaveLength(1);
    show({}, true);
    expect(buttons()).toEqual([]);
  });
});
