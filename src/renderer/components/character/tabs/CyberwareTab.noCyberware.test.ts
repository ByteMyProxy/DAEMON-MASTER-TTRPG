// @vitest-environment jsdom
// #557: Humanity can be lost without any cyberware, so the way back (therapy) must not depend on owning a piece.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CyberwareTab } from './CyberwareTab';
import { GmControlContext } from '../GmControl';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_MEDICAL } from '@shared/data/__fixtures__/syntheticCatalog';
import { useInventoryStore } from '@/state/inventoryStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const character = {
  name: '[EXAMPLE] Vex', role: 'Solo', humanity: -5, cyberware: [],
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
};

describe('CyberwareTab without cyberware', () => {
  const container = document.createElement('div');
  let root: Root;
  afterEach(() => { act(() => { root.unmount(); }); setCatalogSnapshot({}); });
  const show = (more: object) => act(async () => {
    setCatalogSnapshot({ 'medical-services': SYN_MEDICAL } as never);
    useInventoryStore.setState({ items: [], balance: 5000, fetchInventory: vi.fn(async () => {}) } as never);
    root = createRoot(container);
    root.render(createElement(GmControlContext.Provider, { value: true },
      createElement(CyberwareTab, { character, campaignId: '11111111-1111-4111-8111-111111111111', ...more } as never)));
  });

  it('shows Humanity and its treatments; under GM control therapy can start and Bodysculpting cannot', async () => {
    await show({ characterId: 'c' });
    expect(container.textContent).toContain('No augmentations on record');
    const starts = [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Start');
    // addiction (none on the sheet), standard and extreme therapy, then Bodysculpting
    expect(starts.map((b) => b.disabled)).toEqual([true, false, false, true]);
  });
  it('a sheet without an inventory character shows the empty state only', async () => {
    await show({});
    expect(container.textContent).toContain('No augmentations on record');
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });
});
