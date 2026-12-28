// @vitest-environment jsdom
// #653: the Overview grid shows REF, DEX and MOVE after the worst worn-armor penalty and the Mortally Wounded MOVE
// change, with the base. All items are invented [EXAMPLE] data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { OverviewTab } from './OverviewTab';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { useCatalogStore } from '@/state/catalogStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useReputationStore } from '@/state/reputationStore';
import { useInventoryStore } from '@/state/inventoryStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHAR_A = '11111111-1111-4111-8111-111111111111';
const CHAR_B = '22222222-2222-4222-8222-222222222222';
const get = (apiClient as unknown as { get: ReturnType<typeof vi.fn> }).get;

const armorRow = (name: string, penalty: number, equipped = 1) => ({
  id: name, item_key: `armor:${name}`, item_name: name, item_category: 'armor', quantity: 1, equipped,
  slot: null, item_data: JSON.stringify({ name, sp: 11, penalty }),
});
const VEST = armorRow('[EXAMPLE] Heavy Vest', -2);
const HELM = armorRow('[EXAMPLE] Steel Helm', -4);

const sheet = (extra: Partial<CyberpunkCharacter> = {}, stats: Partial<CyberpunkCharacter['stats']> = {}): CyberpunkCharacter => ({
  name: '[EXAMPLE] V', role: 'Solo',
  stats: { INT: 7, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5, ...stats },
  hp: { current: 40, max: 40 }, skills: [], ...extra,
} as CyberpunkCharacter);

describe('Overview STAT grid (#653)', () => {
  let container: HTMLElement;
  let root: Root;

  const render = async (character: CyberpunkCharacter, characterId?: string) => {
    await act(async () => { root.render(createElement(OverviewTab, { character, characterId })); });
  };
  /** `'4(base 8)'` for a lowered STAT, `'7'` for an unchanged one. */
  const cell = (stat: string): string => {
    const label = [...container.querySelectorAll('.grid-cols-5 span')].find((s) => s.textContent === stat)!;
    return label.parentElement!.textContent!.slice(stat.length);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue({ items: [] });
    setCatalogSnapshot({});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    vi.restoreAllMocks();
  });

  it('shows a STAT a Liche or a Scorpion lowered, with its base (#570)', async () => {
    await render(sheet({ timed_penalties: [
      { stat: 'INT', value: 3, source: 'net/ice-0-0', label: '[EXAMPLE] Liche' }, { stat: 'MOVE', value: 6, source: 'net/ice-0-1', label: '[EXAMPLE] Scorpion' },
    ] }));
    expect([cell('INT'), cell('MOVE'), cell('REF')]).toEqual(['4(base 7)', '1(base 5)', '8']);
  });

  it('shows the Reputation with its deed and says that it is negative (#625)', async () => {
    const status = { faction_modifiers: {}, events: [], corpo_heat: { level: 0, decay: 0.1, sources: [], consequence_tier: 'none' as const } };
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'camp' } as never }); }); // the store holds the active campaign only
    useReputationStore.setState({ status: { ...status, base: 4, deed: '[EXAMPLE] Ran away', negative: true } });
    await act(async () => { root.render(createElement(OverviewTab, { character: sheet(), campaignId: 'camp' })); });
    expect(container.textContent).toContain('4NEGATIVE[EXAMPLE] Ran away');
    await act(async () => { useReputationStore.setState({ status: { ...status, base: 3 } }); });
    expect(container.textContent).toContain('3Deed unknown');
    await act(async () => { useCampaignStore.setState({ activeCampaign: null }); });
  });

  it('names the patron who paid for the cyberware (#483), and nothing without one', async () => {
    await render(sheet({ patron: { kind: 'corporation', name: '[EXAMPLE] Orbis', paid_eb: 900 } }));
    expect(container.textContent).toContain('[EXAMPLE] Orbis (Corporation). They paid for your cyberware');
    await render(sheet());
    expect(container.textContent).not.toContain('Patron');
  });

  it('shows LUCK, EMP and Humanity as current / maximum (#488)', async () => {
    setCatalogSnapshot({ cyberware: [{ name: '[EXAMPLE] Eye', type: 'cyberoptics', cost: 100, humanity_loss: '7 (2d6)', description: 'x', install: 'clinic' }] } as never);
    get.mockResolvedValue({ items: [{ ...VEST, id: 'eye', item_key: 'cyberware:eye', item_name: '[EXAMPLE] Eye', item_category: 'cyberware', item_data: '{}' }] });
    await render(sheet({ current_luck: 2, humanity: 33 }), CHAR_A);
    expect(cell('LUCK')).toBe('2 / 5');
    expect(cell('EMP')).toBe('3 / 5');
    expect(container.textContent).toContain('Humanity 33 / 48');
    await render(sheet({ humanity: 33 })); // no inventory: the maximum is not known
    expect(cell('LUCK')).toBe('5 / 5');
    expect(container.textContent).toContain('Humanity 33 / —');
  });

  it('lowers REF, DEX and MOVE by the worst worn penalty, once, and shows the base', async () => {
    get.mockResolvedValue({ items: [VEST, HELM] });
    const before = useInventoryStore.getState();
    await render(sheet(), CHAR_A);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR_A}/items`);
    expect(cell('REF')).toBe('4(base 8)');
    expect(cell('DEX')).toBe('2(base 6)');
    expect(cell('MOVE')).toBe('1(base 5)');
    expect(cell('INT')).toBe('7');
    expect(useInventoryStore.getState()).toBe(before);
  });

  it('never shows a STAT below 0', async () => {
    get.mockResolvedValue({ items: [HELM] });
    await render(sheet({}, { REF: 3 }), CHAR_A);
    expect(cell('REF')).toBe('0(base 3)');
  });

  it('Mortally Wounded lowers MOVE (minimum 1), with and without armor; Seriously Wounded does not', async () => {
    await render(sheet({ hp: { current: 0, max: 40 } }, { MOVE: 6 }), CHAR_A);
    expect(cell('MOVE')).toBe('1(base 6)');
    expect(cell('REF')).toBe('8');
    get.mockResolvedValue({ items: [VEST] });
    await render(sheet({ hp: { current: 0, max: 40 } }, { MOVE: 6 }), CHAR_B);
    expect(cell('MOVE')).toBe('1(base 6)');
    expect(cell('REF')).toBe('6(base 8)');
    get.mockResolvedValue({ items: [] });
    await render(sheet({ hp: { current: 5, max: 40 } }, { MOVE: 6 }), CHAR_A);
    expect(cell('MOVE')).toBe('6');
  });

  it('incomplete HP gives no wound change', async () => {
    await render(sheet({ hp: { max: 40 } }), CHAR_A);
    expect(cell('MOVE')).toBe('5');
  });

  it('without a character id it shows base values and requests nothing', async () => {
    await render(sheet());
    expect(get).not.toHaveBeenCalled();
    expect(cell('REF')).toBe('8');
  });

  it('a failed request keeps the base values', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    get.mockRejectedValue(new Error('boom [EXAMPLE] detail'));
    await render(sheet(), CHAR_A);
    expect(cell('REF')).toBe('8');
    expect(log.mock.calls).toEqual([['[inventory] rows request failed']]);
  });

  it('a late answer for the previous character is ignored', async () => {
    let answerA!: (v: unknown) => void;
    get.mockImplementationOnce(() => new Promise((r) => { answerA = r; }));
    await render(sheet(), CHAR_A);
    get.mockResolvedValueOnce({ items: [HELM] });
    await render(sheet(), CHAR_B);
    expect(cell('REF')).toBe('4(base 8)');
    await act(async () => { answerA({ items: [VEST] }); });
    expect(cell('REF')).toBe('4(base 8)');
  });

  it('switching or clearing the character drops the old penalty at once', async () => {
    get.mockResolvedValueOnce({ items: [HELM] });
    await render(sheet(), CHAR_A);
    expect(cell('REF')).toBe('4(base 8)');
    get.mockImplementationOnce(() => new Promise(() => undefined));
    await render(sheet(), CHAR_B);
    expect(cell('REF')).toBe('8');
    get.mockResolvedValueOnce({ items: [HELM] });
    await render(sheet(), CHAR_A);
    expect(cell('REF')).toBe('4(base 8)');
    await render(sheet());
    expect(cell('REF')).toBe('8');
  });

  it('a new catalog snapshot re-reads the penalty', async () => {
    get.mockResolvedValue({ items: [HELM] });
    await render(sheet(), CHAR_A);
    expect(cell('REF')).toBe('4(base 8)');
    await act(async () => {
      setCatalogSnapshot({ armor: [{ name: '[EXAMPLE] Steel Helm', sp: 11, penalty: -1, covers: ['head'], cost: 50, availability: 'cheap', description: '[EXAMPLE]' }] });
      useCatalogStore.setState({ snapshotVersion: 'test-653' } as never);
    });
    expect(cell('REF')).toBe('7(base 8)');
    expect(get).toHaveBeenCalledTimes(1);
  });
});
