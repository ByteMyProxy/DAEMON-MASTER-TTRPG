// @vitest-environment jsdom
// #563: each copy has its own REZ / OFF button, disabled with the reason (Core PDF p.202). Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ProgramLoadout } from './ProgramLoadout';
import { NETRUN_ERRORS } from '@shared/netrunning/rules';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { TooltipProvider } from '@/components/ui/tooltip';
import { SYN_HARDWARE, SYN_ICE } from '@shared/data/__fixtures__/syntheticCatalog';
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
    expect(onSwitch.mock.calls).toEqual([['p1', false, undefined], ['p2', true, undefined]]);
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

  it('own Black ICE is sent at the enemy the runner aims at, or lies in wait, and says what it does (#578)', () => {
    const own = (id: string, over: Partial<ActiveProgram> = {}) => program(id, { name: '[EXAMPLE] Hound', type: 'black_ice', slots: 2, ...over });
    const draw = (programs: ActiveProgram[], prey: { id: string; name: string } | null, fighting = false) => act(() => {
      root.render(createElement(ProgramLoadout, {
        programs, preyOf: () => prey, fighting, enemyName: (id: string) => (id === 'ice-0-1' ? '[EXAMPLE] Raven' : undefined), blocked: null, onSwitch, slotsUsed: 0, totalSlots: 7,
      }));
    });
    draw([own('p1')], null);
    expect([buttons()[0].textContent, buttons()[0].title]).toEqual(['LURK', 'Let it lie in wait on this floor (1 NET Action)']);
    draw([own('p1')], { id: 'ice-0-1', name: '[EXAMPLE] Raven' });
    expect([buttons()[0].textContent, buttons()[0].title]).toEqual(['SEND', 'Send it at [EXAMPLE] Raven (1 NET Action)']);
    act(() => { buttons()[0].click(); });
    expect(onSwitch).toHaveBeenLastCalledWith('p1', true, 'ice-0-1');
    draw([
      own('p1', { status: 'rezzed', lies_on: '3a' }), own('p2', { status: 'rezzed', sent: { target: 'ice-0-1', met: 2 } }),
      own('p3', { status: 'rezzed', sent: { target: 'ice-9-9', met: 1 } }),
    ], null);
    expect(buttons().map((b) => b.textContent)).toEqual(['OFF', 'OFF', 'OFF']);
    for (const text of ['Lies in wait on floor 3a', 'Hunts [EXAMPLE] Raven', 'Its target is down']) expect(container.textContent).toContain(text);
  });

  it('own Black ICE that the server would refuse says why: no enemy in a fight, or a hunter of Netrunners (#578)', () => {
    setCatalogSnapshot({ programs: [SYN_ICE.killer, SYN_ICE.wisp] } as never);
    const draw = (name: string, prey: { id: string; name: string } | null, fighting: boolean) => {
      act(() => {
        root.render(createElement(TooltipProvider, null, createElement(ProgramLoadout, {
          programs: [program('p1', { name, type: 'black_ice' })], preyOf: () => prey, fighting, blocked: null, onSwitch, slotsUsed: 0, totalSlots: 7,
        })));
      });
      return [buttons()[0].textContent, buttons()[0].disabled ? buttons()[0].title : null];
    };
    const foe = { id: 'ice-0-1', name: '[EXAMPLE] Raven' };
    expect(draw(SYN_ICE.killer.name, null, true)).toEqual(['SEND', NETRUN_ERRORS.ICE_NEEDS_TARGET]);
    expect(draw(SYN_ICE.killer.name, foe, true)).toEqual(['SEND', null]);
    expect(draw(SYN_ICE.wisp.name, null, true)).toEqual(['SEND', NETRUN_ERRORS.ICE_PERSONNEL]);
    expect(draw(SYN_ICE.wisp.name, null, false)).toEqual(['LURK', null]);
    setCatalogSnapshot({});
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

  it('hardware shows what it does and where it is; saved programs can be put back, or the button says why not (#571)', () => {
    setCatalogSnapshot({ programs: [SYN_HARDWARE.insulated] } as never);
    const onRestore = vi.fn();
    const render = (restoreBlocked: string | null) => act(() => {
      root.render(createElement(ProgramLoadout, {
        programs: [], blocked: null, onSwitch, saved: [program('p1')], restoreBlocked, onRestore,
        hardware: [{ name: SYN_HARDWARE.insulated.name, slots: 1, in_suit: true }, { name: '[EXAMPLE] Unknown', slots: 2 }],
      }));
    });
    render(null);
    expect(container.textContent).toContain(`${SYN_HARDWARE.insulated.name}in the suitThe deck cannot catch fire`);
    expect(container.textContent).toContain('[EXAMPLE] Unknown2 slotsIn the Backup Drive: [EXAMPLE] Wall');
    act(() => { buttons()[0].click(); });
    expect(onRestore).toHaveBeenCalledTimes(1);
    render(NETRUN_ERRORS.NET_TAKEN);
    expect([buttons()[0].disabled, buttons()[0].title]).toEqual([true, NETRUN_ERRORS.NET_TAKEN]);
    setCatalogSnapshot({});
  });
});
