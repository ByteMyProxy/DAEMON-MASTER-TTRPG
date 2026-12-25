// @vitest-environment jsdom
// #486 (Core PDF p.99, p.104, p.106, p.118): the starting kit of the guided methods, on invented kits.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { buildCharacter } from './buildCharacter';
import { checkCompliance, computeEquipmentBudget, KIT_MISSING_TEXT } from './compliance';
import { CYBERWARE_PREREQ_ERROR } from './cyberwareLimbs';
import { KitPanel } from './KitPanel';
import { StepArmor } from './StepArmor';
import { StepGearWeapons } from './StepGearWeapons';
import { StepCyberware } from './StepCyberware';
import { StepReview } from './StepReview';
import { buildWizardStateFromCharacter, initialWizardState, wizardReducer } from './wizardState';
import type { WizardState } from './wizardState';
import type { StepProps } from './WizardShell';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { validateCharacterData } from '@shared/schemas/character-library';
import { CREATION_ERRORS } from '@shared/schemas/moneyLimits';
import { SYNTHETIC_CORE, SYN_CYBER_FOUNDATION, SYN_CYBER_OPTION, SYN_KIT_CHOICES, SYN_KIT_LOSS } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CreationMethod } from '@shared/data/creationMethods';
import type { CyberpunkRole } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Action = Parameters<typeof wizardReducer>[1];
const apply = (s: WizardState, ...actions: Action[]) => actions.reduce(wizardReducer, s);
const start = (role: CyberpunkRole | undefined, method: CreationMethod = 'streetrat'): WizardState => apply(
  { ...initialWizardState, character: { ...initialWizardState.character, name: '[EXAMPLE] Vex', role } }, { type: 'SET_METHOD', method });
const choose = (option: number, entry = 0): Action => ({ type: 'SET_KIT_CHOICE', part: 'weapons', entry, option });
const role = (value: CyberpunkRole): Action => ({ type: 'SET_FIELD', field: 'role', value });
const errors = (s: WizardState, field = 'kit') => checkCompliance(s).filter((w) => w.field === field && w.severity === 'error').map((w) => w.message);
const names = (list: readonly (string | { name: string })[] | undefined) => (list ?? []).map((i) => (typeof i === 'string' ? i : i.name));
const cyber = (row: { name: string; type: string }, more = {}) => ({ name: row.name, type: row.type, humanity_cost: 3, active: true, ...more });

let state: WizardState;
/** A new key per render: a kept component would ignore the new start state. */
let shown = 0;
function Step({ of, from }: { of: React.ComponentType<StepProps>; from: WizardState }) {
  const [s, dispatch] = useReducer(wizardReducer, from);
  state = s;
  return createElement(of, { state: s, dispatch, warnings: checkCompliance(s) });
}
const Panel = (props: StepProps) => createElement(KitPanel, { ...props, parts: ['weapons', 'outfit', 'cyberware'] });

describe('starting kit (#486)', () => {
  let container: HTMLElement;
  let root: Root;
  const show = (of: React.ComponentType<StepProps>, from: WizardState) =>
    act(async () => { root.render(createElement(TooltipProvider, null, createElement(Step, { key: ++shown, of, from }))); });
  const radios = () => [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];

  beforeEach(() => {
    setCatalogSnapshot(SYNTHETIC_CORE);
    useCatalogStore.setState({ status: 'ready', snapshotVersion: 'test-1' } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
  });

  it('shows the fixed items and one choice per pick-one entry; Finish is blocked until it is made', async () => {
    await show(Panel, start('Solo'));
    expect(container.textContent).toContain('Padded Vest (body), Padded Cap (head)');
    expect(container.textContent).toContain('Pocket Lamp x2');
    expect(radios().map((r) => [r.parentElement!.textContent, r.checked])).toEqual([['Training Sidearm', false], ['Practice Cleaver', false]]);
    expect(errors(state)).toEqual([`${CREATION_ERRORS.KIT} (1 left)`]);
    for (const [i, weapon] of [[1, 'Practice Cleaver'], [0, 'Training Sidearm']] as const) {
      await act(async () => { radios()[i].click(); });
      expect(radios().filter((r) => r.checked)).toHaveLength(1);
      expect(names(buildCharacter(state).weapons)).toEqual([weapon]);
      expect(errors(state)).toEqual([]);
    }
  });

  it('the saved character has the kit, its Humanity Loss, 500eb and the choices', () => {
    const built = buildCharacter(apply(start('Solo'), choose(0)));
    expect(validateCharacterData(JSON.parse(JSON.stringify(built)))).toBe(true);
    expect(built).toMatchObject({ money: 500, humanity: 20 - SYN_KIT_LOSS, kit_choices: SYN_KIT_CHOICES });
    expect(built.armor).toMatchObject({ body_name: 'Padded Vest', head_name: 'Padded Cap', body_sp: { current: 7, max: 7 } });
    expect(names(built.fashion)).toEqual(['Plain Weave Top', 'Plain Weave Top', 'Plain Weave Footwear']);
    expect(names(built.gear)).toEqual(['Pocket Lamp', 'Lucky Coin', 'Fold Ladder']);
    expect(built.cyberware).toEqual([
      { name: 'Synapse Spine', type: 'neuralware', humanity_cost: 7, active: true },
      { name: 'Reflex Tap', type: 'neuralware', humanity_cost: 3, active: true, installed_in: 'Synapse Spine' },
    ]);
    // the wizard's own mark is never saved
    expect(JSON.stringify(built)).not.toContain('fromKit');
    // edit mode reads it back once, without adding the kit again
    const again = buildCharacter(buildWizardStateFromCharacter(built));
    expect(names(again.weapons)).toEqual(['Training Sidearm']);
    expect(again).toMatchObject({ kit_choices: SYN_KIT_CHOICES, humanity: 20 - SYN_KIT_LOSS });
    expect(again.cyberware).toHaveLength(2);
  });

  it('kit items are free; bought ones come out of the 500eb and an overspend is an error', () => {
    const kit = apply(start('Solo'), choose(0));
    expect(computeEquipmentBudget(kit)).toMatchObject({ spent: 0, fashionSpent: 0, unpriced: 0 });
    const lamp = { name: 'Pocket Lamp', cost: 20, category: 'Tools' };
    const bought = apply(kit, { type: 'ADD_GEAR', item: { ...lamp, quantity: 3 } }, { type: 'ADD_FASHION', item: { name: 'Plain Weave Top', cost: 20 } });
    expect(computeEquipmentBudget(bought).spent).toBe(80);
    expect(errors(bought, 'equipmentBudget')).toEqual([]);
    expect(buildCharacter(bought).money).toBe(420);
    const over = apply(bought, { type: 'ADD_CYBERWARE', cyberware: cyber(SYN_CYBER_FOUNDATION) });
    expect(errors(over, 'equipmentBudget')).toHaveLength(1);
    // the Complete Package keeps its budgets and has no kit
    const complete = buildCharacter(apply(bought, { type: 'SET_METHOD', method: 'complete-package' }));
    expect(complete.kit_choices).toBeUndefined();
    expect(names(complete.weapons)).toEqual([]);
    expect(names(complete.cyberware)).toEqual([]);
    expect(complete.money).toBe(2550 - 60);
  });

  it('kit cyberware cannot be removed; bought cyberware can', () => {
    const kit = apply(start('Solo'), choose(0));
    expect(apply(kit, { type: 'REMOVE_CYBERWARE', index: 0 }, { type: 'REMOVE_CYBERWARE', index: 1 })).toEqual(kit);
    expect(apply(kit, { type: 'REMOVE_CYBERWARE_CASCADE', foundationName: SYN_CYBER_FOUNDATION.name })).toEqual(kit);
    const more = apply(kit, { type: 'ADD_CYBERWARE', cyberware: cyber(SYN_CYBER_OPTION, { installed_in: SYN_CYBER_FOUNDATION.name }) });
    expect(more.character.cyberware).toHaveLength(3);
    const at = more.character.cyberware!.length - 1;
    expect(names(apply(more, { type: 'REMOVE_CYBERWARE', index: at }).character.cyberware)).toEqual(names(kit.character.cyberware));
    expect(names(apply(more, { type: 'CLEAR_STEP', step: 5 }).character.cyberware)).toEqual(names(kit.character.cyberware));
  });

  it('bought armor is worn instead of the kit piece, which goes into the gear', async () => {
    const kit = apply(start('Solo'), choose(0), { type: 'SELECT_ARMOR', slot: 'body', armorName: 'Padded Vest', sp: 7 });
    const built = buildCharacter(kit);
    expect(built.armor).toMatchObject({ body_name: 'Padded Vest', head_name: 'Padded Cap' });
    expect(built.gear!.filter((g) => g.name === 'Padded Vest')).toMatchObject([{ category: 'Armor', quantity: 1 }]);
    expect(computeEquipmentBudget(kit).spent).toBe(90); // one of the two is bought
    await show(StepArmor, kit);
    expect(container.textContent).toContain('Your starting kit already has Padded Vest (body), Padded Cap (head)');
  });

  it('a kit item the build cannot hold is an error in the wizard, not only at the server', () => {
    const kit = apply(start('Solo'), choose(0));
    const without = { ...kit, character: { ...kit.character, cyberware: [] } };
    expect(errors(without)).toEqual([KIT_MISSING_TEXT]);
  });

  it('another role starts its choices over, another guided method keeps them', () => {
    const kit = apply(start('Solo'), choose(1));
    expect(apply(kit, { type: 'SET_METHOD', method: 'edgerunner' }).character.kit_choices).toEqual({ ...SYN_KIT_CHOICES, weapons: [1] });
    const media = apply(kit, role('Media'));
    expect(errors(media)).toHaveLength(1);
    expect(names(media.character.cyberware)).toEqual(names(kit.character.cyberware)); // no second copy
    expect(errors(start(undefined))).toEqual([]); // the missing role is its own error
  });

  it('reading the kit again keeps a bought second copy only of a piece that may be there twice (#545)', () => {
    const second: Action = { type: 'ADD_CYBERWARE', cyberware: cyber(SYN_CYBER_OPTION, { installed_in: SYN_CYBER_FOUNDATION.name }) };
    const reread = () => names(apply(start('Solo'), choose(0), second, { type: 'READ_KIT' }).character.cyberware);
    expect(reread()).toEqual([SYN_CYBER_FOUNDATION.name, SYN_CYBER_OPTION.name]);
    setCatalogSnapshot({ ...SYNTHETIC_CORE, cyberware: SYNTHETIC_CORE.cyberware.map((c) =>
      (c.name === SYN_CYBER_OPTION.name ? { ...c, description: 'Multiple installations stack.' } : c)) });
    expect(reread()).toEqual([SYN_CYBER_FOUNDATION.name, SYN_CYBER_OPTION.name, SYN_CYBER_OPTION.name]);
  });

  it('without the role\'s kit nothing can be saved; an import brings it back', async () => {
    const templates = SYNTHETIC_CORE['role-templates'];
    setCatalogSnapshot({ ...SYNTHETIC_CORE, 'role-templates': templates.filter((t) => t.kind !== 'kit-outfit') });
    await show(Panel, start('Solo'));
    expect(container.textContent).toContain(KIT_MISSING_TEXT);
    expect(errors(state)).toEqual([KIT_MISSING_TEXT]);
    setCatalogSnapshot(SYNTHETIC_CORE);
    const read = apply(state, { type: 'READ_KIT' });
    expect(errors(read)).toEqual([`${CREATION_ERRORS.KIT} (1 left)`]);
    expect(names(read.character.cyberware)).toEqual(['Synapse Spine', 'Reflex Tap']);
  });

  it('the gear step shows the extra cash, the review the whole kit', async () => {
    const kit = apply(start('Solo'), choose(0));
    await show(StepGearWeapons, kit);
    expect(container.textContent).toContain('Extra Cash');
    expect(container.textContent).not.toContain('Fashion Budget');
    await show(StepCyberware, kit);
    expect(container.textContent).not.toMatch(/fashion budget/i);
    await show(StepReview, apply(kit, { type: 'ADD_GEAR', item: { name: 'Lead Ammunition', cost: 10, category: 'Ammunition', quantity: 2, ammo_type: 'slug' } }));
    expect(container.textContent).toContain('Lead Ammunition (slug) x2');
    for (const text of ['Training Sidearm', 'Padded Vest', 'Lucky Coin', 'Reflex Tap']) expect(container.textContent).toContain(text);
  });

  it('going back to the Complete Package drops everything that hung on the kit piece, not only its first level', () => {
    const SOCKET = { ...SYN_CYBER_OPTION, name: '[EXAMPLE] Shard Socket', chipware_socket: true };
    const SHARD = { ...SYN_CYBER_OPTION, name: '[EXAMPLE] Shard', requires: SOCKET.name, chipware: true };
    setCatalogSnapshot({ ...SYNTHETIC_CORE, cyberware: [...SYNTHETIC_CORE.cyberware, SOCKET, SHARD] });
    const add = (row: typeof SOCKET | typeof SHARD, host: string): Action => ({ type: 'ADD_CYBERWARE', cyberware: cyber(row, { installed_in: host }) });
    const kit = apply(start('Solo'), add(SOCKET, SYN_CYBER_FOUNDATION.name), add(SHARD, SOCKET.name));
    expect(names(kit.character.cyberware)).toEqual([SYN_CYBER_FOUNDATION.name, SYN_CYBER_OPTION.name, SOCKET.name, SHARD.name]);
    expect(names(apply(kit, { type: 'SET_METHOD', method: 'complete-package' }).character.cyberware)).toEqual([]);
  });

  it('kit options that overfill a foundation the player had filled block Finish', () => {
    const extra = [1, 2, 3, 4].map((n) => ({ ...SYN_CYBER_OPTION, name: `[EXAMPLE] Tap ${n}` }));
    setCatalogSnapshot({ ...SYNTHETIC_CORE, cyberware: [...SYNTHETIC_CORE.cyberware, ...extra] });
    const full = apply(start('Solo', 'complete-package'), { type: 'ADD_CYBERWARE', cyberware: cyber(SYN_CYBER_FOUNDATION) },
      ...extra.map((r): Action => ({ type: 'ADD_CYBERWARE', cyberware: cyber(r, { installed_in: SYN_CYBER_FOUNDATION.name }) })));
    const problems = (s: WizardState) => checkCompliance(s).filter((w) => w.severity === 'error' && w.message === CYBERWARE_PREREQ_ERROR).length;
    expect(problems(full)).toBe(0);
    const kit = apply(full, { type: 'SET_METHOD', method: 'streetrat' });
    expect(kit.character.cyberware).toHaveLength(6);
    expect(problems(kit)).toBe(1);
    expect(problems(apply(kit, { type: 'REMOVE_CYBERWARE', index: 5 }))).toBe(0);
  });

  it('the review says what an edited character\'s HP leaves out', async () => {
    const NOTE = 'From the STATs alone.';
    await show(StepReview, { ...start('Solo', 'complete-package'), editing: true });
    expect(container.textContent).toContain(NOTE);
    await show(StepReview, start('Solo', 'complete-package'));
    expect(container.textContent).not.toContain(NOTE);
  });
});
