// @vitest-environment jsdom
// #488: a campaign's saved windows are fitted to the canvas the quick view leaves. Invented [EXAMPLE] data.
import { it, expect, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(() => new Promise(() => {})), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});
vi.mock('./componentRegistry', () => ({ registerComponents: () => {}, COMPONENT_REGISTRY: {} }));
vi.mock('./DesktopCanvas', () => ({ DesktopCanvas: () => null }));
vi.mock('./Dock', () => ({ Dock: () => null }));
vi.mock('@/components/CommandPalette', () => ({ CommandPalette: () => null }));

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopShell } from './DesktopShell';
import { saveLayout } from '@/lib/layout-persistence';
import { useCampaignStore } from '@/state/campaignStore';
import { useQuickViewStore } from '@/state/quickViewStore';
import { COMPONENT_DEFAULTS, useWindowManagerStore } from '@/state/windowManagerStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('restores maximized and snapped windows at the current canvas width', async () => {
  vi.stubGlobal('innerWidth', 1400);
  vi.stubGlobal('innerHeight', 840);
  const CAMPAIGN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  COMPONENT_DEFAULTS.chat = { title: 'Chat', defaultWidth: 480, defaultHeight: 700, minWidth: 320, minHeight: 400 };
  const saved = { componentKey: 'chat', y: 0, height: 800, minimized: false, maximized: false, snappedTo: null };
  saveLayout(CAMPAIGN, { windows: [
    { ...saved, x: 0, width: 1304, maximized: true }, // saved before the panel existed
    { ...saved, x: 652, width: 652, snappedTo: 'right' },
  ], tabGroups: [] });
  useCampaignStore.setState({ activeCampaign: null });
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(createElement(DesktopShell)); });
  await act(async () => { useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN, name: '[EXAMPLE]' } as never }); });
  expect(useQuickViewStore.getState().reserved).toBe(256);
  expect(useWindowManagerStore.getState().windows.map((w) => [w.x, w.width])).toEqual([[0, 1048], [524, 524]]);
  await act(async () => { root.unmount(); });
  vi.unstubAllGlobals();
});
