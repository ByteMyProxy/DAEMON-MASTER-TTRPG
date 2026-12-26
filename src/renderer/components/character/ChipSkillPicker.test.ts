// @vitest-environment jsdom
// #550: choosing the Skill of a Skill Chip, on the sheet and in the wizard, and what the sheet shows of it. Invented data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act, useReducer, type FunctionComponent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CyberwareTab } from './tabs/CyberwareTab';
import { SkillsTab } from './tabs/SkillsTab';
import { WoundTracker } from './tabs/WoundTracker';
import { checkCompliance } from './create/compliance';
import { StepCyberware } from './create/StepCyberware';
import { initialWizardState, wizardReducer, type WizardState } from './create/wizardState';
import { TooltipProvider } from '@/components/ui/tooltip';
import { apiClient } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import type { CharacterCyberware, CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cw = (name: string, more: object = {}) =>
  ({ name, type: 'neuralware', cost: 100, install: 'clinic', humanity_loss: '2', availability: 'premium', description: '[EXAMPLE] Invented.', ...more });
const chipRow = { requires: 'Chipware Socket', chipware: true, description: 'Chipware. User has one Skill at Level 4.' };
const CYBERWARE = [
  cw('Neural Link', { foundational: true, slots_provided: 5 }), cw('Chipware Socket', { requires: 'Neural Link', chipware_socket: true }),
  cw('Skill Chip', chipRow), cw('Skill Chip (x2)', chipRow),
];
const skill = (name: string, more: object = {}) => ({ name, stat: 'INT', category: 'education', description: '[EXAMPLE]', ...more });
const SKILLS = [skill('Humming'), skill('Juggle', { cost_multiplier: 2 }), skill('Science')];
const character = {
  name: '[EXAMPLE] Vex', role: 'Solo', humanity: 40, cyberware: [], ip: 0, skills: [{ name: 'Humming', level: 1, stat: 'INT' }],
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
} as unknown as CyberpunkCharacter;
const row = (id: string, name: string, equipped: 0 | 1, data: object = {}) => ({
  id, character_id: 'c', item_key: `cyberware:${name.toLowerCase()}`, item_name: name, item_category: 'cyberware', item_data: JSON.stringify(data),
  quantity: 1, purchase_price: null, acquired_at: `2026-01-01T00:00:0${id.length}Z`, equipped, slot: null,
});

let container: HTMLElement;
let root: Root;
const render = (c: FunctionComponent<never>, props: object) => act(async () => { root.render(createElement(TooltipProvider, null, createElement(c as FunctionComponent, props))); });
const pick = (index: number, value: string) => act(async () => {
  const el = container.querySelectorAll<HTMLSelectElement>('select[aria-label^="Skill of the"]')[index];
  el.value = value; el.dispatchEvent(new Event('change', { bubbles: true }));
});
const type = (value: string) => act(async () => {
  const el = container.querySelector<HTMLInputElement>('input[aria-label="Which field?"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;
const click = (label: string) => act(async () => { button(label).click(); });
const options = (index = 0) => [...container.querySelectorAll('select[aria-label^="Skill of the"]')[index].querySelectorAll('option')].map((o) => o.value).filter(Boolean);

beforeEach(() => {
  setCatalogSnapshot({ cyberware: CYBERWARE, skills: SKILLS } as never);
  useCatalogStore.setState({ status: 'ready', snapshotVersion: 'chips-1' } as never);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); vi.restoreAllMocks(); setCatalogSnapshot({}); });

describe('Cyberware tab', () => {
  const post = vi.fn();
  const show = async (...items: ReturnType<typeof row>[]) => {
    post.mockReset().mockResolvedValue({ item: items[0] });
    vi.spyOn(apiClient, 'post').mockImplementation(post);
    vi.spyOn(apiClient, 'get').mockResolvedValue({ items, balance: 0 });
    useInventoryStore.setState({ items, balance: 0, fetchInventory: async () => {} } as never);
    await render(CyberwareTab as never, { character, characterId: 'c' });
  };

  it('offers the Skills that fit the chip, and sends the chosen one', async () => {
    await show(row('a', 'Skill Chip', 0), row('bb', 'Skill Chip (x2)', 0));
    expect([options(0), options(1)]).toEqual([['Humming', 'Science'], ['Juggle']]);
    expect(button('Set for good').disabled).toBe(true);
    await pick(0, 'Science');
    expect(button('Set for good').disabled).toBe(true);
    await type('Tides');
    await click('Set for good');
    expect(post).toHaveBeenCalledExactlyOnceWith('/api/inventory/c/cyberware/a/chip-skill', { skill: 'Science (Tides)' });
  });

  it('a named chip is only shown', async () => {
    await show(row('a', 'Neural Link', 1), row('bb', 'Chipware Socket', 1), row('ccc', 'Skill Chip', 1, { chip_skill: 'Humming' }), row('dddd', 'Skill Chip', 0, { chip_skill: 'Science (Tides)' }));
    expect(container.querySelector('select[aria-label^="Skill of the"]')).toBeNull();
    expect(container.textContent).toContain('Skill Chip: Humming, level 4');
    expect(container.textContent).toContain('Skill Chip: Science (Tides), level 4 (not working)');
  });
});

it('the Skills tab names the level a chip gives', async () => {
  vi.spyOn(apiClient, 'get').mockResolvedValue({ items: [row('a', 'Neural Link', 1), row('bb', 'Chipware Socket', 1), row('ccc', 'Skill Chip', 1, { chip_skill: 'Humming' })] });
  await render(SkillsTab as never, { character, characterId: 'c' });
  expect(container.textContent).toContain('On Skill Chips: Humming 4');
  expect([...container.querySelectorAll('span')].filter((s) => s.textContent === 'chip 4')).toHaveLength(1);
});

it.each([
  [10, true, 'No wound penalty (Pain Editor)'], [10, false, '-2 to all Actions'], [0, true, '-4 to all Actions'], [40, true, 'No wound penalty'],
] as const)('wounds at %i HP with a Pain Editor %s', async (current, painless, text) => {
  await render(WoundTracker as never, { hp: { current, max: 40 }, painless });
  expect(container.textContent).toContain(text);
  expect(container.textContent!.includes('(Pain Editor)')).toBe(text.includes('Pain Editor'));
});

describe('wizard', () => {
  let state: WizardState;
  function Step({ from }: { from: WizardState }) {
    const [s, dispatch] = useReducer(wizardReducer, from);
    state = s;
    return createElement(StepCyberware, { state: s, dispatch, warnings: checkCompliance(s) });
  }
  const piece = (name: string, installed_in?: string) => ({ name, type: 'neuralware', humanity_cost: 2, active: true, ...(installed_in ? { installed_in } : {}) }) as CharacterCyberware;
  const open = (s: WizardState) => checkCompliance(s).filter((w) => w.message.includes('Skill yet'));

  it('sets the Skill of one chip, lets it be changed, and only notes an open one', async () => {
    const cyberware = [piece('Neural Link'), piece('Chipware Socket', 'Neural Link'), piece('Chipware Socket', 'Neural Link'), piece('Skill Chip', 'Chipware Socket'), piece('Skill Chip', 'Chipware Socket')];
    await render(Step as never, { from: { ...initialWizardState, character: { ...initialWizardState.character, cyberware } } });
    expect(open(state)).toMatchObject([{ severity: 'info', message: expect.stringContaining('2 Skill Chips have') }]);
    await pick(1, 'Humming');
    await act(async () => { [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Set')[1].click(); });
    const skills = () => (state.character.cyberware as CharacterCyberware[]).map((c) => c.chip_skill);
    expect(skills()).toEqual([undefined, undefined, undefined, undefined, 'Humming']);
    expect(open(state)).toMatchObject([{ message: expect.stringContaining('1 Skill Chip has') }]);
    await click('Change');
    expect(skills()).toEqual(Array(5).fill(undefined));
  });
});
