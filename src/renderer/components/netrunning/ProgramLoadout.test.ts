// @vitest-environment jsdom
// #563: each copy has its own REZ / OFF button, disabled with the reason (Core PDF p.202). Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ProgramLoadout } from './ProgramLoadout';
import { NETRUN_ERRORS } from '@shared/netrunning/rules';
import type { ActiveProgram } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root;
const onSwitch = vi.fn();
const program = (id: string, over: Partial<ActiveProgram> = {}): ActiveProgram =>
  ({ id, name: '[EXAMPLE] Wall', type: 'defender', active: false, status: 'ready', rez: { current: 7, max: 7 }, slots: 1, ...over });
const show = (programs: ActiveProgram[], blocked: string | null = null) => act(() => {
  root.render(createElement(ProgramLoadout, { programs, blocked, onSwitch, slotsUsed: 0, totalSlots: 7 }));
});
const buttons = () => [...container.querySelectorAll('button')];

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

describe('ProgramLoadout', () => {
  it('two copies of one program: each button switches its own copy, without a duplicate-key warning', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    show([program('p1', { status: 'rezzed', type: 'booster' }), program('p2', { type: 'booster' })]);
    expect(buttons().map((b) => b.textContent)).toEqual(['OFF', 'REZ']);
    act(() => { buttons()[0].click(); buttons()[1].click(); });
    expect(onSwitch.mock.calls).toEqual([['p1', false], ['p2', true]]);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('a Derezzed program offers Deactivate; Attackers, hardware and Destroyed programs have no button', () => {
    show([
      program('p1', { status: 'derezzed' }), program('p2', { type: 'attacker' }),
      program('p3', { type: 'hardware' }), program('p4', { status: 'destroyed' }),
    ]);
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual(['Deactivate [EXAMPLE] Wall']);
  });

  it('a second Defender copy waits for the first; one used up in this Netrun can only be switched off (#564)', () => {
    show([program('p1', { status: 'derezzed', used_this_run: true }), program('p2')]);
    expect(buttons().map((b) => b.disabled)).toEqual([false, true]);
    expect(buttons()[0].title).toContain('for the rest of this Netrun');
    expect(buttons()[1].title).toBe(NETRUN_ERRORS.DEFENDER_RUNNING);
  });

  it('a used copy and a Turn without NET Actions disable the button and say why', () => {
    show([program('p1', { used_this_round: true })]);
    expect(buttons()[0].disabled).toBe(true);
    expect(buttons()[0].title).toBe(NETRUN_ERRORS.PROGRAM_USED);
    show([program('p1', { status: 'rezzed' })], NETRUN_ERRORS.NO_NET_ACTIONS);
    expect(buttons()[0].disabled).toBe(true);
    expect(buttons()[0].title).toBe(NETRUN_ERRORS.NO_NET_ACTIONS);
  });
});
