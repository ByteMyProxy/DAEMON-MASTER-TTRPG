// @vitest-environment jsdom
// #495: the Repair tab of the Combat window and the Repair button of the Cyberware tab. Invented [EXAMPLE] data; the API is a stub.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { CyberwareTab } from '@/components/character/tabs/CyberwareTab';
import { useInventoryStore } from '@/state/inventoryStore';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYNTHETIC_CORE, SYN_ITEM_REPAIR } from '@shared/data/__fixtures__/syntheticCatalog';
import { REPAIR_ERRORS } from '@shared/data/itemRepair';
import type { RepairView } from '@shared/data/itemRepair';
import type { CombatStatus } from '@shared/types/combat';
import { useCombatStore } from '@/state/combatStore';
import { useNpcStore } from '@/state/npcStore';
import { RepairPanel } from './RepairPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const RULE = { category: 'premium' as const, dv: 11, hours: 26, source: 'example-book' };
const vest = (over: Partial<RepairView> = {}): RepairView => ({
  inventory_id: 'vest', name: '[EXAMPLE] Vest', kind: 'armor', skill: 'Basic Tech', state: 'SP 3/7', rule: RULE, job: null, ...over,
});
const ANSWER = {
  inventory_id: 'vest', name: '[EXAMPLE] Vest', skill: 'Basic Tech', check: { total: 14 }, rule: RULE, success: true, job: { hours: 26, by: 'self' },
};

let container: HTMLElement;
let root: Root;
const setLastResult = vi.fn();
const fetchStatus = vi.fn(async () => undefined);
const render = async (el: ReactElement) => act(async () => { root.render(el); });
const panel = (repairs: RepairView[]) => render(createElement(RepairPanel, {
  campaignId: A, status: { repairs, inventory_character_id: 'c-1' } as unknown as CombatStatus, setLastResult,
}));
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text);
const click = (text: string) => act(async () => { button(text)!.click(); });
const type = async (label: string, value: string) => act(async () => {
  const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  vi.resetAllMocks();
  fetchStatus.mockResolvedValue(undefined);
  useCombatStore.setState({ fetchStatus });
  api.get.mockImplementation(async (url: string) => (url.startsWith('/api/game/character/')
    ? { character: { role: 'Tech', stats: { LUCK: 6 }, current_luck: 4 }, campaign_character_id: 'c-1' } : { items: [], balance: 0 }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => { act(() => { root.unmount(); }); container.remove(); });

describe('RepairPanel', () => {
  it('shows what the check needs, sends the Luck, and says what the roll started', async () => {
    api.post.mockResolvedValue(ANSWER);
    await panel([vest()]);
    expect(container.textContent).toContain('Basic Tech check, DV11, 1 day 2 hours (example-book, Item Repair)');
    await type('Luck to spend on this roll', '2');
    await click('Roll the repair check');
    expect(api.post).toHaveBeenCalledWith('/api/game/repair', { campaign_id: A, inventory_id: 'vest', skill: 'Basic Tech', luck_spent: 2 });
    expect([...container.querySelectorAll('[role="status"]')].at(-1)!.textContent).toBe('[EXAMPLE] Vest: Basic Tech 14 vs DV11. Success: repaired after 1 day 2 hours of work.');
    expect(setLastResult).toHaveBeenCalledTimes(1);
    expect(fetchStatus).toHaveBeenCalledWith(A);
    expect(container.querySelector<HTMLInputElement>('[aria-label="Luck to spend on this roll"]')!.value).toBe('0');
  });

  it('an NPC repairs it: no Luck, and only what nobody entered is asked for', async () => {
    (window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView ??= () => {};
    const npc = (id: string, name: string, more: object) => ({ id, campaign_id: A, name, role: null, role_ability_rank: null, stats: {}, skills: {}, ...more });
    useNpcStore.setState({ npcs: [npc('n1', '[EXAMPLE] Bo', { stats: { TECH: 5 } }), npc('n2', '[EXAMPLE] Fix', { role: 'Tech', stats: { TECH: 7 }, skills: { 'Basic Tech': 6 } })] as never, isLoading: false });
    try {
      api.post.mockResolvedValue({ ...ANSWER, job: { hours: 26, by: 'other', helper: { id: 'n1', name: '[EXAMPLE] Bo' } } });
      await panel([vest(), vest({ inventory_id: 'x', job: { hours: 5, by: 'other', helper: { id: 'n2', name: '[EXAMPLE] Fix' } } })]);
      expect(container.textContent).toContain('5 hours of work left, by [EXAMPLE] Fix');
      const key = (el: Element) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
      await key(container.querySelector('[aria-label="Who helps"]')!);
      const options = [...document.querySelectorAll('[role="option"]')];
      expect(options.map((o) => o.textContent!.split(',')[0])).toEqual(['Yourself', '[EXAMPLE] Fix', '[EXAMPLE] Bo']); // Techs first
      await key(options[2]);
      expect(button('Roll the repair check')!.disabled).toBe(true);
      expect(container.querySelector('[aria-label="Luck to spend on this roll"]')).toBeNull();
      await type('Their Basic Tech level', '4');
      await click('Roll the repair check');
      expect(api.post).toHaveBeenCalledWith('/api/game/repair', { campaign_id: A, inventory_id: 'vest', skill: 'Basic Tech', treater_id: 'n1', skill_level: 4 });
      expect([...container.querySelectorAll('[role="status"]')].at(-1)!.textContent).toContain('[EXAMPLE] Vest: [EXAMPLE] Bo, Basic Tech 14');
    } finally { useNpcStore.setState({ npcs: [] }); }
  });

  it('a refusal is shown and the status read again', async () => {
    api.post.mockRejectedValue(new ApiError(409, REPAIR_ERRORS.BUSY));
    await panel([vest()]);
    await click('Roll the repair check');
    expect(container.querySelector('[role="alert"]')!.textContent).toBe(REPAIR_ERRORS.BUSY);
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(setLastResult).not.toHaveBeenCalled();
  });

  it('an item without a rule says why and offers no roll; nothing damaged says so', async () => {
    await panel([vest({ rule: null, problem: REPAIR_ERRORS.NO_TABLE })]);
    expect(container.textContent).toContain(REPAIR_ERRORS.NO_TABLE);
    expect(button('Roll the repair check')).toBeUndefined();
    await panel([]);
    expect(container.textContent).toContain('No damaged armor, shield, cyberware, vehicle or bulletproof glass.');
  });

  it('#593: one window of bulletproof glass at a time', async () => {
    api.post.mockResolvedValue(ANSWER);
    await panel([vest({ kind: 'glass', skill: 'Land Vehicle Tech', state: 'window 2: 1/9, window 4: 0/9', windows: [2, 4] })]);
    await act(async () => {
      const s = container.querySelector('select')!;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(s, '4');
      s.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click('Roll the repair check');
    expect(api.post.mock.calls.find(([url]) => url === '/api/game/repair')![1]).toMatchObject({ inventory_id: 'vest', window: 4, skill: 'Land Vehicle Tech' });
    await panel([vest({ kind: 'glass', windows: [4], job: { hours: 3, by: 'self', window: 4 } })]);
    expect(container.textContent).toContain('Vest, window 4: 3 hours of work left');
  });

  it('open work: the hours left, letting them pass, and stopping', async () => {
    api.post.mockResolvedValue({ hours: 26, deck_jobs: [], repairs: [{ name: '[EXAMPLE] Vest', success: true }], reverted: [] });
    await panel([vest({ job: { hours: 26, by: 'self' } })]);
    expect(container.textContent).toContain('1 day 2 hours of work left');
    expect(button('Roll the repair check')).toBeUndefined();
    await click('Let the time pass');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/pass-time', { campaign_id: A, hours: 26 });
    expect([...container.querySelectorAll('[role="status"]')].at(-1)!.textContent).toBe('1 day 2 hours passed. [EXAMPLE] Vest is repaired.');
    await click('Stop');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/repair/cancel', { campaign_id: A, inventory_id: 'vest' });
  });

  it('a very long repair passes a year at a time', async () => {
    api.post.mockResolvedValue({ hours: 8760, deck_jobs: [], repairs: [], reverted: [{ name: 'x', body_part: 'body' }] });
    await panel([vest({ job: { hours: 20_000, by: 'other', failed: true } })]);
    expect(container.textContent).toContain('the work is wasted');
    expect(button('Stop')).toBeUndefined();
    await click('Let the time pass');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/pass-time', { campaign_id: A, hours: 8760 });
    expect([...container.querySelectorAll('[role="status"]')].at(-1)!.textContent).toContain('1 Quick Fix ended');
  });
});

describe('Cyberware tab', () => {
  const EYE = { name: 'Cybereye', type: 'cyberoptics', humanity_loss: '7', cost: 100, install: 'clinic', foundational: true, slots_provided: 3 };
  const show = async (campaignId: string | undefined, data: object = {}) => {
    const item = {
      id: 'eye', character_id: 'c-1', item_key: 'cyberware:cybereye', item_name: 'Cybereye', item_category: 'cyberware', quantity: 1, purchase_price: 100,
      acquired_at: 'now', equipped: 1, slot: 'left', item_data: JSON.stringify({ ...EYE, destroyed: true, ...data }),
    };
    setCatalogSnapshot({ ...SYNTHETIC_CORE, cyberware: [EYE] } as never);
    useCatalogStore.setState({ status: 'ready', snapshotVersion: 'repair-test' } as never);
    api.get.mockImplementation(async (url: string) => (url.endsWith('/items') ? { items: [item] } : url.endsWith('/balance') ? { balance: 0 } : { items: [item], balance: 0 }));
    useInventoryStore.setState({ items: [item as never], balance: 0, loading: false } as never);
    await render(createElement(CyberwareTab, { character: { stats: { BODY: 6 }, cyberware: [] } as never, characterId: 'c-1', campaignId }));
  };

  it("Repair rolls the character's own check in the campaign", async () => {
    api.post.mockResolvedValue({ ...ANSWER, name: 'Cybereye', skill: 'Cybertech', success: false, job: { hours: 13, by: 'self', failed: true } });
    await show(A);
    expect(container.textContent).toContain(`Repair: Cybertech check, DV${SYN_ITEM_REPAIR[3].dv}, `);
    await click('Repair');
    expect(api.post).toHaveBeenCalledWith('/api/game/repair', { campaign_id: A, inventory_id: 'eye', skill: 'Cybertech' });
    expect(container.textContent).toContain('Failure: noticed after 13 hours, then the work starts over.');
  });

  it('one that is being repaired shows the hours and offers no second roll', async () => {
    await show(A, { repair_job: { hours: 5, by: 'self' } });
    expect(button('Being repaired')!.disabled).toBe(true);
    expect(container.textContent).toContain('Being repaired: 5 hours left');
  });

  it('a library character repairs nothing', async () => {
    await show(undefined);
    expect(button('Repair')!.disabled).toBe(true);
    expect(container.textContent).toContain('only for a character in a campaign');
  });
});
