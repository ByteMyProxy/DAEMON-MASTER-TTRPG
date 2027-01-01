// @vitest-environment jsdom
// #611: the street drugs in somebody, one's own dose outside a fight, and one somebody else gave. Invented [EXAMPLE] data; network calls are stubs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { pickOption } from '@/pages/__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYNTHETIC_CORE } from '@shared/data/__fixtures__/syntheticCatalog';
import { NO_DRUG_EFFECTS, NPC_DRUG_NOTE } from '@shared/rules/drugEffects';
import { DRUG_ERRORS } from '@shared/rules/streetDrugs';
import type { CombatStatus } from '@shared/types/combat';
import { StreetDrugs } from './StreetDrugs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const A = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const drug = (name: string) => ({ name, category: 'Street Drugs', cost: 20, availability: 'everyday', description: 'Primary Effect: Lasts 4 Hours. [EXAMPLE]. Secondary Effect (DV13): [EXAMPLE]' });
let container: HTMLElement; let root: Root;
const show = (props: Partial<Parameters<typeof StreetDrugs>[0]>) => act(async () => { root.render(createElement(StreetDrugs, { campaignId: A, name: 'V', ...props })); });
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label);
const press = (label: string) => act(async () => { button(label)!.click(); });
const own = (more: object = {}) => ({ inventory_character_id: 'c', drug_doses: [{ inventory_id: 'd1', name: '[EXAMPLE] Fizz', quantity: 2, hours: 4, dv: 13 }], airhypo: { inventory_id: 'h' }, ...more }) as unknown as CombatStatus;

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockRejectedValue(new Error('[EXAMPLE] not here'));
  useCombatStore.setState({ encounter: null, last: null } as never);
  setCatalogSnapshot({ gear: [...SYNTHETIC_CORE.gear, drug('[EXAMPLE] Zap'), drug('[EXAMPLE] Fizz')] } as never);
  useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => { act(() => { root.unmount(); }); container.remove(); setCatalogSnapshot({}); });

it('an NPC: only what they are on, and that it has worn off', async () => {
  await show({ name: 'Guard', combatantId: 'g' });
  expect(container.textContent).toBe('');
  await show({ name: 'Guard', combatantId: 'g', drugs: [{ name: '[EXAMPLE] Zap', hours_left: 4 }] });
  expect(container.textContent).toBe('On [EXAMPLE] ZapWorn off'); // their hours are not counted
  api.post.mockResolvedValueOnce({ ended: { name: 'Guard', drug: '[EXAMPLE] Zap' } });
  await press('[EXAMPLE] Zap: worn off');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/street-drug/end', { campaign_id: A, name: '[EXAMPLE] Zap', combatant_id: 'g' });
  expect(useCombatStore.getState().last?.text).toBe('Guard is no longer on [EXAMPLE] Zap.');
});

it('the character: a dose of their own, and a drug of the catalog somebody else gives', async () => {
  await show({ own: own(), given: true, drugs: [{ name: '[EXAMPLE] Zap', hours_left: 4, ends: '2045-01-01T12' } as never] });
  expect(container.textContent).toContain('4 hours left, until Sun, January 1, 2045');
  api.post.mockResolvedValue({ dosed: { name: 'V', drug: '[EXAMPLE] Fizz', hours_left: 4 } });
  await press('Take the dose');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/street-drug', { campaign_id: A, item_id: 'd1' });
  await pickOption(container, 'Street drug somebody else gives V', '[EXAMPLE] Zap');
  api.post.mockRejectedValueOnce(new ApiError(409, DRUG_ERRORS.FULL));
  await press('Somebody else gives it');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/street-drug', { campaign_id: A, name: '[EXAMPLE] Zap' });
  expect(container.querySelector('[role="alert"]')!.textContent).toBe(DRUG_ERRORS.FULL);
});

it('without an Airhypo no dose of their own', async () => {
  await show({ own: own({ airhypo: null }) });
  expect(button('Take the dose')!.disabled).toBe(true);
  expect(container.textContent).toContain(DRUG_ERRORS.NO_AIRHYPO);
  expect(button('Somebody else gives it')).toBeUndefined();
});

it('what the drugs do (#612): of an NPC with a word that it is by hand, of the character as the server says; somebody flashes out', async () => {
  const prism = { ...drug('[EXAMPLE] Prism'), description: 'Primary Effect: Lasts 4 Hours. The GM will occasionally tell you when you are "flashing out," humming. You lose your ability to do an Action on a Turn while in this state. Secondary Effect (DV13): [EXAMPLE]' };
  setCatalogSnapshot({ gear: [...SYNTHETIC_CORE.gear, prism] } as never);
  await show({ name: 'Guard', combatantId: 'g', drugs: [{ name: '[EXAMPLE] Prism', hours_left: 4 }] });
  expect(container.textContent).toContain('Flashes out when the GM says so');
  expect(container.textContent).toContain(NPC_DRUG_NOTE);
  api.post.mockResolvedValueOnce({ flashed: { name: 'Guard', now: false } });
  await press('Guard flashes out');
  expect(api.post).toHaveBeenLastCalledWith('/api/game/flash-out', { campaign_id: A, combatant_id: 'g' });
  expect(useCombatStore.getState().last?.text).toBe('Guard flashes out and loses the Action of their next Turn.');
  useCombatStore.setState({ statusFor: A, status: { drug_effects: { ...NO_DRUG_EFFECTS, stats: [{ stat: 'REF', value: -3, drug: 'Veil', addicted: true }] } } } as never);
  await show({ name: 'V', combatantId: 'v', given: true, drugs: [] });
  expect(container.textContent).toContain('REF -3 (addicted to Veil)');
  expect(container.textContent).not.toContain(NPC_DRUG_NOTE);
  expect(button('V flashes out')).toBeUndefined();
});

it('#614: what the drugs of another campaign do is not shown', async () => {
  useCombatStore.setState({ statusFor: '22222222-2222-4222-8222-222222222222', status: { drug_effects: { ...NO_DRUG_EFFECTS, feels: [{ drug: '[EXAMPLE] Zap', kind: 'craving' }] } } } as never);
  await show({ given: true });
  expect(container.textContent).not.toMatch(/crav/i);
  await act(async () => { useCombatStore.setState({ statusFor: A } as never); });
  expect(container.textContent).toMatch(/crav/i);
});
