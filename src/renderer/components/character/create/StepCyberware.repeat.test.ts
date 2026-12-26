// @vitest-environment jsdom
// #545: the wizard adds and removes single copies of cyberware by the same rules as the server. Invented rows; real
// names only where a name rule keys on them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { checkCompliance, CYBERWARE_PREREQ_ERROR } from './compliance';
import { StepCyberware } from './StepCyberware';
import { initialWizardState, wizardReducer, type WizardState } from './wizardState';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYNTHETIC_CORE } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CharacterCyberware } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cw = (name: string, type: string, more = {}) => ({
  name, type, humanity_loss: '2', cost: 100, availability: 'premium', install: 'clinic', description: '[EXAMPLE]', ...more,
});
const CATALOG = [
  cw('Neural Link', 'neuralware', { foundational: true, slots_provided: 5 }),
  cw('Chipware Socket', 'neuralware', { requires: 'Neural Link', chipware_socket: true }),
  cw('[EXAMPLE] Chip', 'neuralware', { requires: 'Chipware Socket', chipware: true }),
  cw('[EXAMPLE] Bus', 'neuralware', { requires: 'Neural Link', chipware_socket: true }),
  cw('[EXAMPLE] Bus Chip', 'neuralware', { requires: '[EXAMPLE] Bus' }),
  cw('Interface Plugs', 'neuralware', { requires: 'Neural Link' }),
  cw('[EXAMPLE] Reflex', 'neuralware', { requires: 'Neural Link' }),
  cw('[EXAMPLE] Nerve', 'neuralware', { requires: 'Neural Link', description: 'Always-on Speedware. [EXAMPLE]' }),
  cw('[EXAMPLE] Coil', 'neuralware', { requires: 'Neural Link', description: 'Speedware. [EXAMPLE]' }),
  cw('Cybereye', 'cyberoptics', { foundational: true, slots_provided: 3 }),
  cw('Image Enhance', 'cyberoptics', { requires: 'Two Cybereyes', paired: true }),
  cw('Cyberaudio Suite', 'cyberaudio', { foundational: true, slots_provided: 1 }),
  cw('[EXAMPLE] Tuner', 'cyberaudio', { requires: 'Cyberaudio Suite' }),
  cw('[EXAMPLE] Radio', 'cyberaudio', { requires: 'Cyberaudio Suite' }),
  cw('[EXAMPLE] Array', 'borgware', { requires: 'Cyberaudio Suite',
    description: '[EXAMPLE] Whoever wears it can install 5 additional Cyberaudio Options, and it does not take up a Cyberaudio Option Slot.' }),
  cw('[EXAMPLE] Gill Set', 'internal'),
  cw('Cyberarm', 'cyberlimbs', { foundational: true, slots_provided: 4, limb_type: 'arm' }),
  cw('[EXAMPLE] Spurs', 'cyberlimbs', { meat_limb: true, limb_type: 'arm' }),
  cw('[EXAMPLE] Claws', 'cyberlimbs', { meat_limb: true, limb_type: 'arm' }),
  cw('Standard Hand', 'cyberlimbs', { meat_limb: true, limb_type: 'arm' }),
  cw('Toxin Binders', 'internal'),
  cw('[EXAMPLE] Muscle Kit', 'borgware', { description: 'Multiple installations stack.' }),
  cw('[EXAMPLE] Frame', 'borgware', { requires: 'BODY 2 and 2 [EXAMPLE] Muscle Kits' }),
];
const piece = (name: string, more: Partial<CharacterCyberware> & { fromKit?: true } = {}): CharacterCyberware =>
  ({ name, type: CATALOG.find((c) => c.name === name)!.type, humanity_cost: 2, active: true, ...more }) as CharacterCyberware;

let state: WizardState;
function Step({ from }: { from: WizardState }) {
  const [s, dispatch] = useReducer(wizardReducer, from);
  state = s;
  return createElement(StepCyberware, { state: s, dispatch, warnings: checkCompliance(s) });
}

describe('StepCyberware: several copies', () => {
  let container: HTMLElement;
  let root: Root;
  let shown = 0;
  const show = (...cyberware: CharacterCyberware[]) => act(async () => {
    const from = { ...initialWizardState, character: { ...initialWizardState.character, cyberware } };
    root.render(createElement(TooltipProvider, null, createElement(Step, { key: ++shown, from })));
  });
  const build = () => (state.character.cyberware as CharacterCyberware[]).map((c) => (c.installed_in ? `${c.name}>${c.installed_in}` : c.name));
  const category = (label: string) => act(async () => {
    [...container.querySelectorAll('button')].find((b) => b.textContent!.startsWith(label))!.click();
  });
  /** Rows with a button whose text starts with the name: `add` = offered, `x` = installed. */
  const buttons = (name: string, icon: 'plus' | 'x') => [...container.querySelectorAll<HTMLButtonElement>('button')]
    .filter((b) => b.querySelector(`svg.lucide-${icon}`) && b.parentElement!.textContent!.startsWith(name));
  const click = (b: HTMLButtonElement) => act(async () => { b.click(); });
  const add = (name: string, at = 0) => click(buttons(name, 'plus')[at]);

  beforeEach(() => {
    setCatalogSnapshot({ ...SYNTHETIC_CORE, cyberware: CATALOG } as never);
    useCatalogStore.setState({ status: 'ready', snapshotVersion: 'repeat-1' } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
  });

  it('offers no second Speedware (#548)', async () => {
    await show(piece('Neural Link'));
    expect([buttons('[EXAMPLE] Nerve', 'plus').length, buttons('[EXAMPLE] Coil', 'plus').length]).toEqual([1, 1]);
    await add('[EXAMPLE] Nerve');
    expect(buttons('[EXAMPLE] Coil', 'plus')).toHaveLength(0);
    await click(buttons('[EXAMPLE] Nerve', 'x')[0]);
    expect(buttons('[EXAMPLE] Coil', 'plus')).toHaveLength(1);
  });

  it('a natural arm takes one piece, and a Standard Hand beside it (#559)', async () => {
    await show();
    await category('Cyberlimbs');
    await add('[EXAMPLE] Spurs');
    expect(build()).toEqual(['[EXAMPLE] Spurs>natural-arm:left']);
    expect(checkCompliance(state).some((w) => w.message === CYBERWARE_PREREQ_ERROR)).toBe(false);
    expect(buttons('[EXAMPLE] Claws', 'plus').map((b) => b.disabled)).toEqual([true, false]); // the right arm is free
    expect(container.textContent).toContain('A natural limb holds only one piece of cyberware');
    expect(buttons('Standard Hand', 'plus').map((b) => b.disabled)).toEqual([false, false]);
  });

  it('a Sensor Array is offered only with its Suite (#559)', async () => {
    await show();
    await category('Borgware');
    expect(buttons('[EXAMPLE] Array', 'plus').map((b) => b.disabled)).toEqual([true]);
    expect(container.textContent).toContain('Needs other cyberware first');
    await show(piece('Cyberaudio Suite'));
    await category('Borgware');
    expect(buttons('[EXAMPLE] Array', 'plus').map((b) => b.disabled)).toEqual([false]);
  });

  it('a repeatable option can be taken again, another one not', async () => {
    await show(piece('Neural Link'));
    await add('Interface Plugs');
    await add('Interface Plugs');
    await add('[EXAMPLE] Reflex');
    expect(build()).toEqual(['Neural Link', 'Interface Plugs>Neural Link', 'Interface Plugs>Neural Link', '[EXAMPLE] Reflex>Neural Link']);
    expect(buttons('[EXAMPLE] Reflex', 'plus')).toEqual([]);
    await add('Interface Plugs');
    await add('Interface Plugs');
    expect(buttons('Interface Plugs', 'plus')).toEqual([]); // five slots taken
    expect(container.textContent).toContain('5/5');
  });

  it('one chip per socket; a removed socket takes the last chip with it, the Neural Link all', async () => {
    await show(piece('Neural Link'));
    expect(buttons('[EXAMPLE] Chip', 'plus')).toEqual([]);
    await add('Chipware Socket');
    await add('[EXAMPLE] Chip');
    expect(buttons('[EXAMPLE] Chip', 'plus')).toEqual([]);
    await add('Chipware Socket');
    await add('[EXAMPLE] Chip');
    expect(container.textContent).toContain('2 installed');
    expect(container.textContent).toContain('2/5');
    expect(checkCompliance(state).some((w) => w.field === 'cyberware' && w.severity === 'error')).toBe(false);
    await click(buttons('Chipware Socket', 'x')[1]);
    expect(build()).toEqual(['Neural Link', 'Chipware Socket>Neural Link', '[EXAMPLE] Chip>Chipware Socket']);
    await click([...container.querySelectorAll('button')].find((b) => b.textContent === 'Remove')!);
    expect(build()).toEqual([]);
  });

  it('#546: a socket is known by its catalog mark, not by its name', async () => {
    await show(piece('Neural Link'), piece('[EXAMPLE] Bus', { installed_in: 'Neural Link' }), piece('[EXAMPLE] Bus Chip', { installed_in: '[EXAMPLE] Bus' }));
    await click(buttons('[EXAMPLE] Bus', 'x')[0]);
    expect(build()).toEqual(['Neural Link']);
  });

  it('a paired repeat goes into both eyes and leaves them one copy per side', async () => {
    await show(piece('Cybereye', { location: 'left' }), piece('Cybereye', { location: 'right' }));
    await category('Cyberoptics');
    await add('Image Enhance');
    await add('Image Enhance', 1);
    const copies = () => ['left', 'right'].map((s) => build().filter((b) => b === `Image Enhance>Cybereye:${s}`).length);
    expect(copies()).toEqual([2, 2]);
    await click(buttons('Image Enhance', 'x')[0]);
    expect(copies()).toEqual([1, 1]);
  });

  it('a paired repeat is not offered when one eye is full', async () => {
    const at = (side: string) => piece('Image Enhance', { installed_in: `Cybereye:${side}` });
    await show(piece('Cybereye', { location: 'left' }), piece('Cybereye', { location: 'right' }),
      ...Array.from({ length: 3 }, () => at('right')), at('left'));
    await category('Cyberoptics');
    expect(buttons('Image Enhance', 'plus').length).toBe(1); // the left one alone catches up
    await add('Image Enhance');
    expect(build().filter((b) => b.endsWith(':left'))).toHaveLength(2);
    expect(build().filter((b) => b.endsWith(':right'))).toHaveLength(3);
  });

  it('Remove takes the bought copy, never the kit piece', async () => {
    await show(piece('Neural Link', { fromKit: true }), piece('Interface Plugs', { installed_in: 'Neural Link', fromKit: true }),
      piece('Interface Plugs', { installed_in: 'Neural Link' }));
    const [x, ...rest] = buttons('Interface Plugs', 'x');
    expect(rest).toEqual([]);
    await click(x);
    expect(state.character.cyberware).toHaveLength(2);
    expect(state.character.cyberware!.every((c) => (c as { fromKit?: true }).fromKit)).toBe(true);
  });

  it('pieces without a foundation, and two grafts for a frame', async () => {
    await show();
    await category('Internal');
    await add('[EXAMPLE] Gill Set');
    await add('Toxin Binders');
    await add('Toxin Binders');
    expect(buttons('[EXAMPLE] Gill Set', 'plus')[0].disabled).toBe(true);
    expect(buttons('Toxin Binders', 'plus')[0].disabled).toBe(false);
    await category('Borgware');
    await add('[EXAMPLE] Muscle Kit');
    expect(buttons('[EXAMPLE] Frame', 'plus')[0].disabled).toBe(true);
    await add('[EXAMPLE] Muscle Kit');
    await add('[EXAMPLE] Frame');
    expect(checkCompliance(state).some((w) => w.field === 'cyberware' && w.severity === 'error')).toBe(false);
    expect(build()).toEqual(['[EXAMPLE] Gill Set', 'Toxin Binders', 'Toxin Binders', '[EXAMPLE] Muscle Kit', '[EXAMPLE] Muscle Kit', '[EXAMPLE] Frame']);
  });

  it.each(['Borgware', 'Cyberaudio'])('an array added under %s makes room in a full suite (#554)', async (from) => {
    await show(piece('Cyberaudio Suite'), piece('[EXAMPLE] Tuner', { installed_in: 'Cyberaudio Suite' }));
    await category('Cyberaudio');
    expect(buttons('[EXAMPLE] Radio', 'plus')).toHaveLength(0);
    if (from !== 'Cyberaudio') await category(from); // a second click closes it
    await add('[EXAMPLE] Array');
    if (from !== 'Cyberaudio') await category('Cyberaudio');
    await add('[EXAMPLE] Radio');
    expect(build()).toEqual(['Cyberaudio Suite', ...['Tuner', 'Array', 'Radio'].map((n) => `[EXAMPLE] ${n}>Cyberaudio Suite`)]);
    expect(checkCompliance(state).filter((w) => w.severity === 'error').map((w) => w.message)).not.toContain('Cyberware prerequisites or placement not met');
    await click(buttons('[EXAMPLE] Array', 'x')[0]);
    expect(checkCompliance(state).map((w) => w.message)).toContain('Cyberware prerequisites or placement not met');
  });
});
