// @vitest-environment jsdom
// #658: the Cyberdeck tab of a non-Netrunner follows the decks owned now, not the creation gear. [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { CharacterSheet } from './CharacterSheet';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_PROGRAM_CYBERDECK } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHAR = '22222222-2222-4222-8222-222222222222';
const DECK = '[EXAMPLE] Deck';
const get = apiClient.get as unknown as ReturnType<typeof vi.fn>;
const row = { id: 'd', item_key: `programs:${DECK}`, item_name: DECK, item_category: 'programs', item_data: '{}', equipped: 0, quantity: 1, slot: null };
const solo = (gear: CyberpunkCharacter['gear']) => ({
  name: '[EXAMPLE] V', role: 'Solo', hp: { current: 40, max: 40 }, skills: [], gear,
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 },
} as CyberpunkCharacter);
const CREATED_WITH_DECK = solo([{ name: DECK, cost: 0, category: 'Program' }]);

describe('CharacterSheet Cyberdeck tab (#658)', () => {
  let container: HTMLElement;
  let root: Root;
  const mount = async (character: CyberpunkCharacter, props: Record<string, unknown> = {}) => {
    await act(async () => { root.render(createElement(CharacterSheet, { character, characterId: CHAR, ...props })); });
  };
  const tabs = () => [...container.querySelectorAll('[role="tab"]')];
  const names = () => tabs().map((t) => t.textContent);
  const selected = () => tabs().find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;

  beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue({ items: [] });
    setCatalogSnapshot({ programs: [{ ...SYN_PROGRAM_CYBERDECK, name: DECK }] } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
  });

  it('a deck bought on the Market shows after a tab change', async () => {
    await mount(solo([]));
    expect(names()).not.toContain('Cyberdeck');
    get.mockResolvedValue({ items: [row] });
    await mount(solo([]), { defaultTab: 'skills' });
    expect(names()).toContain('Cyberdeck');
  });

  it('a creation deck that was sold does not show, and an open Cyberdeck tab becomes the Overview', async () => {
    await mount(CREATED_WITH_DECK, { defaultTab: 'cyberdeck' });
    expect(names()).not.toContain('Cyberdeck');
    expect(selected()).toBe('Overview');
  });

  it('without a character id the creation gear decides', async () => {
    await mount(CREATED_WITH_DECK, { characterId: undefined });
    expect(names()).toContain('Cyberdeck');
    expect(get).not.toHaveBeenCalled();
  });
});
