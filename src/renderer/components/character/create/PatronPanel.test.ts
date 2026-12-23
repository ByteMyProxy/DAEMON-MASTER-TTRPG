// @vitest-environment jsdom
// #483: opting in to a patron in the Cyberware step. Invented prices; the install's name is real (the rule names it).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { StepCyberware } from './StepCyberware';
import { StepReview } from './StepReview';
import { PurchasedItems } from './PurchasedItems';
import { buildCharacter } from './buildCharacter';
import { checkCompliance, computeEquipmentBudget } from './compliance';
import { buildWizardStateFromCharacter, initialWizardState, wizardReducer } from './wizardState';
import type { WizardState } from './wizardState';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { creationTotals, patronSpent, resolveCreationPurchases } from '@shared/data/creationPurchases';
import { validateCharacterData } from '@shared/schemas/character-library';
import { SYNTHETIC_CORE, SYN_CYBER_FOUNDATION } from '@shared/data/__fixtures__/syntheticCatalog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(window.HTMLElement.prototype, {
  scrollIntoView: () => {}, hasPointerCapture: () => false, releasePointerCapture: () => {}, setPointerCapture: () => {},
});
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const LINK = { ...SYN_CYBER_FOUNDATION, name: 'Neural Link', cost: 333, humanity_loss: '2d6' };
const GLAND = { name: '[EXAMPLE] Big Gland', type: 'internal', humanity_loss: '0', cost: 1000, install: 'clinic', description: 'Invented.' };
const CORE = { ...SYNTHETIC_CORE, cyberware: [...SYNTHETIC_CORE.cyberware, LINK, GLAND] };
const entry = (name: string) => ({ name, type: 'internal', humanity_cost: 0, active: true });

let state: WizardState;
function Step({ start }: { start: WizardState }) {
  const [s, dispatch] = useReducer(wizardReducer, start);
  state = s;
  return createElement(StepCyberware, { state: s, dispatch, warnings: checkCompliance(s) });
}

describe('patron in the wizard (#483)', () => {
  let container: HTMLElement;
  let root: Root;
  const render = (el: React.ReactElement) => act(async () => { root.render(createElement(TooltipProvider, null, el)); });
  const enter = (el: HTMLElement) => act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  const trigger = () => container.querySelector<HTMLElement>('[aria-labelledby="patron-label"]')!;
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const pick = async (label: string) => {
    await enter(trigger());
    await enter(options().find((o) => o.textContent === label)!);
  };
  const links = () => (state.character.cyberware ?? []).filter((c) => typeof c !== 'string' && c.name === LINK.name);

  beforeEach(() => {
    setCatalogSnapshot(CORE);
    useCatalogStore.setState({ status: 'ready' } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    setCatalogSnapshot({});
    document.body.replaceChildren();
  });

  it('starts without a patron; picking one adds the free Neural Link once and locks it', async () => {
    await render(createElement(Step, { start: initialWizardState }));
    expect(trigger().textContent).toBe('No patron');
    expect(container.textContent).not.toContain('Patron Budget');
    await pick('Corporation');
    await pick('Organized crime family');
    expect(state.character.patron?.kind).toBe('organized_crime');
    expect(links()).toHaveLength(1);
    expect(links()[0]).toMatchObject({ active: true, humanity_cost: 7 });
    expect(container.textContent).toContain('0 / 1500eb');
    expect(container.textContent).toContain('0 / 2550eb');
    expect(container.textContent).toContain('Paid by your patron');
    expect(wizardReducer(state, { type: 'REMOVE_CYBERWARE_CASCADE', foundationName: LINK.name })).toBe(state);
    expect(wizardReducer(state, { type: 'REMOVE_CYBERWARE', index: 0 })).toBe(state);
    await pick('No patron');
    expect(state.character.patron).toBeUndefined();
    expect(links()).toHaveLength(1);
    expect(container.textContent).toContain('333 / 2550eb');
  });

  it('without a Neural Link in the catalog only "No patron" can be chosen', async () => {
    setCatalogSnapshot(SYNTHETIC_CORE);
    await render(createElement(Step, { start: initialWizardState }));
    await enter(trigger());
    expect(options().filter((o) => !o.hasAttribute('data-disabled')).map((o) => o.textContent)).toEqual(['No patron']);
    expect(container.textContent).toContain('no patron can be chosen');
  });

  it('the wizard budget equals the server steps, and the build carries the cleaned patron', () => {
    const start = { ...initialWizardState, character: { ...initialWizardState.character, name: 'V', role: 'Solo' as const } };
    let s = wizardReducer(start, { type: 'SET_PATRON', patron: { kind: 'military', name: '  [EXAMPLE] Unit ' }, install: entry(LINK.name) });
    for (let i = 0; i < 2; i++) s = wizardReducer(s, { type: 'ADD_CYBERWARE', cyberware: entry(GLAND.name) });
    expect(computeEquipmentBudget(s)).toEqual({ spent: 500, fashionSpent: 0, unpriced: 0, patronSpent: 1500, patronInstallMissing: false });
    const built = buildCharacter(s);
    expect(built.patron).toEqual({ kind: 'military', name: '[EXAMPLE] Unit' });
    expect(built.money).toBe(2050);
    expect(validateCharacterData(JSON.parse(JSON.stringify(built)))).toBe(true);
    const rows = resolveCreationPurchases(built, (key) => {
      const item = CORE.cyberware.find((c) => key === `cyberware:${c.name}`);
      return item && { item: item as unknown as Record<string, unknown>, catalogCategory: 'cyberware' };
    });
    expect([creationTotals(rows).equipment, patronSpent(rows)]).toEqual([500, 1500]);
    expect(buildCharacter(wizardReducer(s, { type: 'SET_PATRON', patron: { kind: 'military', name: '  ' } })).patron).toEqual({ kind: 'military' });
    expect(buildCharacter(start).patron).toBeUndefined();
    const cleared = wizardReducer(s, { type: 'CLEAR_STEP', step: 5 });
    expect([cleared.character.patron, cleared.character.cyberware]).toEqual([undefined, []]);
  });

  it('a patron without the install blocks Finish with the server text', () => {
    const s = wizardReducer(initialWizardState, { type: 'SET_PATRON', patron: { kind: 'military' } });
    expect(checkCompliance(s)).toContainEqual({ field: 'patron', message: 'A patron requires an installed Neural Link', severity: 'error' });
  });

  it('Review and the read-only list of a saved character name the patron', async () => {
    const saved = buildWizardStateFromCharacter({ name: 'V', role: 'Solo', patron: { kind: 'corporation', name: '[EXAMPLE] Orbis', paid_eb: 10 } });
    await render(createElement(StepReview, { state: saved, dispatch: () => {}, warnings: [] }));
    expect(container.textContent).toContain('Patron: [EXAMPLE] Orbis (Corporation)');
    await render(createElement(PurchasedItems, { state: saved, step: 5 }));
    expect(container.textContent).toContain('[EXAMPLE] Orbis (Corporation)');
  });
});
