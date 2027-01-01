// @vitest-environment jsdom
// #481: buying in quantity, the Ammo and Attachments tabs, the Luxury note and the fashion note in the creation shop.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, act, useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { StepGearWeapons } from './StepGearWeapons';
import { checkCompliance } from './compliance';
import { initialWizardState, wizardReducer } from './wizardState';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { LUXURY_CAUTION } from '@shared/data/priceCategory';
import { SYNTHETIC_CORE, SYN_AMMO, SYN_ATTACHMENT, SYN_GEAR } from '@shared/data/__fixtures__/syntheticCatalog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const YACHT_KIT = { name: '[EXAMPLE] Gilt Kit', category: 'Tools', cost: 5000, availability: 'luxury', description: 'Invented.' };
const COAT = { name: '[EXAMPLE] Gold Coat', category: 'Jacket', style: '[EXAMPLE] Gilt', cost: 900, availability: 'very_expensive' };

function Shop() {
  const [state, dispatch] = useReducer(wizardReducer, initialWizardState);
  return createElement(StepGearWeapons, { state, dispatch, warnings: checkCompliance(state) });
}

describe('creation shop (#481)', () => {
  let container: HTMLElement;
  let root: Root;
  const text = () => container.textContent!;
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const click = (b: HTMLElement) => act(async () => { b.click(); });
  const tab = (name: string) => act(async () => {
    const t = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((e) => e.textContent!.startsWith(name))!;
    t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  });

  beforeEach(async () => {
    setCatalogSnapshot({ ...SYNTHETIC_CORE, gear: [SYN_GEAR, YACHT_KIT], fashion: [COAT] });
    useCatalogStore.setState({ status: 'ready' } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(createElement(TooltipProvider, null, createElement(Shop))); });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    setCatalogSnapshot({});
    container.remove();
  });

  it('each Add buys one more; the line shows its count and total, and its buttons change it', async () => {
    await tab('Gear');
    for (let i = 0; i < 3; i++) await click(button(`Add ${SYN_GEAR.name}`));
    expect(text()).toContain('Selected (1)');
    expect(text()).toContain(`${3 * SYN_GEAR.cost}eb`);
    expect(text()).toContain(`${3 * SYN_GEAR.cost} / 2550eb`);
    await click(button('One fewer'));
    expect(text()).toContain(`${2 * SYN_GEAR.cost} / 2550eb`);
    for (let i = 0; i < 8; i++) await click(button('One more'));
    expect(button('One more').disabled).toBe(true);
    expect(button(`Add ${SYN_GEAR.name}`).disabled).toBe(true);
    await click(button('Remove'));
    expect(text()).toContain('0 / 2550eb');
  });

  it('a weapon can be had in Poor and Excellent quality, each at its own price (#607)', async () => {
    await tab('Weapons');
    await click(button('Add Practice Baton (Excellent Quality), 90eb'));
    expect(text()).toContain('Practice Baton (Excellent Quality)');
    expect(text()).toContain('90 / 2550eb');
    await click(button('Add Practice Baton (Poor Quality), 15eb'));
    expect(text()).toContain('105 / 2550eb');
    expect(button('Add Practice Cleaver (Poor Quality), 15eb')).toBeNull(); // its price is not in the table
  });

  it('Demons are not for sale: they fit no cyberdeck (#576)', async () => {
    const demon = { name: '[EXAMPLE] Gremlin', type: 'demon' as const, cost: 1000, availability: 'very_expensive' as const };
    await act(async () => { setCatalogSnapshot({ ...SYNTHETIC_CORE, programs: [...SYNTHETIC_CORE.programs, demon] }); useCatalogStore.setState({ snapshotVersion: 'demons' } as never); });
    await tab('Programs');
    expect(text()).toContain('Boosters');
    expect(text()).not.toContain('Demons');
    expect(text()).not.toContain(demon.name);
  });

  it('ammunition and attachments have their own tabs and lists', async () => {
    await tab('Ammo');
    await click(button(`Add ${SYN_AMMO.name}`));
    await click(button(`Add ${SYN_AMMO.name}`));
    expect(text()).toContain(`${2 * SYN_AMMO.cost} / 2550eb`);
    expect(text()).toContain('Selected (1)');
    await tab('Attachments');
    expect(text()).not.toContain('Selected');
    await click(button(`Add ${SYN_ATTACHMENT.name}`));
    expect(text()).toContain('Selected (1)');
    await tab('Gear');
    expect(text()).not.toContain('Selected');
  });

  it('a Luxury item carries the note and can still be added', async () => {
    await tab('Gear');
    expect(text().split(LUXURY_CAUTION)).toHaveLength(2);
    expect(button(`Add ${YACHT_KIT.name}`).disabled).toBe(false);
  });

  it('fashion over its budget says what the equipment budget pays', async () => {
    await tab('Fashion');
    const add = [...container.querySelectorAll<HTMLButtonElement>('[role="tabpanel"] button')].at(-1)!;
    await click(add);
    expect(text()).toContain('100eb of fashion is over the fashion budget');
    expect(text()).toContain('100 / 2550eb');
    expect(text()).toContain('800 / 800eb');
  });
});
