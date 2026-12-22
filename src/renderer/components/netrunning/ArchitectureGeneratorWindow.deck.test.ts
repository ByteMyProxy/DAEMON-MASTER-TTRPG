// @vitest-environment jsdom
// #658: the jack-in deck is one the character owns now, not the one bought at creation. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { ArchitectureGeneratorWindow } from './ArchitectureGeneratorWindow';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_PROGRAM_CYBERDECK } from '@shared/data/__fixtures__/syntheticCatalog';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useNetrunningStore } from '@/state/netrunningStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMP = '11111111-1111-4111-8111-111111111111';
const CHAR = '22222222-2222-4222-8222-222222222222';
const OLD = '[EXAMPLE] Old Deck';
const NEW = '[EXAMPLE] New Deck';
const get = apiClient.get as unknown as ReturnType<typeof vi.fn>;
const jackIn = vi.fn(async () => undefined);
const deckRow = (name: string, equipped = 0) =>
  ({ item_key: `programs:${name}`, item_name: name, item_category: 'programs', item_data: JSON.stringify({ name, type: 'cyberdeck' }), equipped });

describe('jack-in window deck (#658)', () => {
  let container: HTMLElement;
  let root: Root;
  let inventory: () => Promise<unknown>;

  const mount = async () => { await act(async () => { root.render(createElement(ArchitectureGeneratorWindow)); }); };
  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.trim().endsWith(text)) as HTMLButtonElement;
  const pickArchitecture = async () => { await act(async () => { button('net-1').click(); }); };
  const dive = async () => { await act(async () => { button('Start Dive').click(); }); };

  beforeEach(() => {
    vi.clearAllMocks();
    inventory = async () => ({ items: [] });
    get.mockImplementation((url: string) => (url.startsWith('/api/inventory/') ? inventory() : Promise.resolve({ architectures: [] })));
    const deck = (name: string) => ({ ...SYN_PROGRAM_CYBERDECK, name });
    setCatalogSnapshot({ programs: [deck(OLD), deck(NEW)] } as never);
    useCampaignStore.setState({ activeCampaign: { id: CAMP } } as never);
    useCharacterStore.setState({
      activeCharacter: { name: '[EXAMPLE] V', role: 'Netrunner', role_ability_rank: 4, gear: [{ name: OLD, cost: 0, category: 'Program' }] },
      campaignCharacterId: CHAR, sourceCharacterId: null,
    } as never);
    useNetrunningStore.setState({
      architectureList: [{ name: 'net-1', dive_count: 0 }], fetchArchitectures: vi.fn(async () => undefined), jackIn,
      loading: false, error: null, state: null,
    } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    vi.restoreAllMocks();
    setCatalogSnapshot({});
  });

  it('creation deck sold, another bought: the dive uses the new deck', async () => {
    inventory = async () => ({ items: [deckRow(NEW)] });
    await mount();
    expect(get).toHaveBeenCalledWith(`/api/inventory/${CHAR}/items`);
    await pickArchitecture();
    await dive();
    expect(jackIn.mock.calls).toEqual([[CAMP, 'net-1', 4, NEW]]);
  });

  it('two decks: the equipped one is preselected and the other can be picked', async () => {
    inventory = async () => ({ items: [deckRow(OLD), deckRow(NEW, 1)] });
    await mount();
    await pickArchitecture();
    await dive();
    await act(async () => { button(OLD).click(); });
    await dive();
    expect(jackIn.mock.calls.map((c) => (c as unknown[])[3])).toEqual([NEW, OLD]);
  });

  it('no deck owned: no deck name is sent', async () => {
    await mount();
    await pickArchitecture();
    await dive();
    expect(jackIn.mock.calls).toEqual([[CAMP, 'net-1', 4, undefined]]);
  });

  it('Start Dive waits for the rows', async () => {
    let answer!: (v: unknown) => void;
    inventory = () => new Promise((r) => { answer = r; });
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(true);
    await act(async () => { answer({ items: [deckRow(NEW)] }); });
    expect(button('Start Dive').disabled).toBe(false);
  });

  it('after a failed request the dive is allowed without a deck name', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    inventory = async () => { throw new Error('boom [EXAMPLE] detail'); };
    await mount();
    await pickArchitecture();
    expect(button('Start Dive').disabled).toBe(false);
    await dive();
    expect(jackIn.mock.calls).toEqual([[CAMP, 'net-1', 4, undefined]]);
    expect(log.mock.calls).toEqual([['[inventory] rows request failed']]);
  });
});
