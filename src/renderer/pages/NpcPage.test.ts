// @vitest-environment jsdom
// #117: the contacts window goes where each link says. The window store and its allowlist are the real ones. Invented [EXAMPLE] data only.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { registerComponents } from '@/components/layout/componentRegistry';
import { WindowContext } from '@/components/layout/WindowFrame';
import { useCampaignStore } from '@/state/campaignStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import type { Campaign } from '@shared/types/campaign';
import { NpcPage } from './NpcPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NPCS = ['Ada', 'Bo'].map((name) => ({ id: name.toLowerCase(), campaign_id: 'k1', name: `[EXAMPLE] ${name}`, organization: null, position: null, role: null, relationship: 'neutral', attitude_score: 0, tags: null, plot_hooks: null, last_interaction: null, stats: null, skills: null, pinned: false }));

let host: HTMLElement; let root: Root; let deleted: string[];
const store = () => useWindowManagerStore.getState();
const win = () => store().windows[0];
/** The page as `WindowFrame` renders it. */
function Frame({ restored }: { restored: number }) {
  const w = useWindowManagerStore((s) => s.windows[0]);
  if (!w) return null;
  const value = { windowId: w.id, pushHistory: (r: string) => store().pushHistory(w.id, r), navigateHistory: (d: -1 | 1) => store().navigateHistory(w.id, d) };
  return createElement(WindowContext.Provider, { value: value as never }, createElement(NpcPage, { key: restored, ...w.initialProps }));
}
const render = (restored = 0) => act(async () => { root.render(createElement(Frame, { restored })); });
const link = (props?: Record<string, string>) => act(async () => { store().openWindow('npc', props); });
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent!.trim() === text || b.title === text)!;
const tab = () => [...host.querySelectorAll('button')].find((b) => /border-cyan-400|border-neon-cyan/.test(b.className) && b.className.includes('border-b-2'))?.textContent;
const at = () => [win().history[win().historyIndex], win().history.length];

beforeEach(async () => {
  registerComponents();
  deleted = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') { deleted.push(url); return new Response(null, { status: 204 }); }
    if (url.endsWith('/npcs/gone')) return new Response('{}', { status: 404 });
    const one = NPCS.find((n) => url.endsWith(`/npcs/${n.id}`));
    return new Response(JSON.stringify(url.endsWith('/npcs') ? NPCS : one ?? []), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  useWindowManagerStore.setState({ windows: [] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { useCampaignStore.setState({ activeCampaign: { id: 'k1' } as Campaign }); });
  await render();
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); useCampaignStore.setState({ activeCampaign: null }); });

it('the Intel tile opens the tab: in a new window, in an open one, and every time', async () => {
  await link({ defaultTab: 'Intel' });
  expect([tab(), ...at()]).toEqual(['Intel', 'npc-list', 1]);
  await act(async () => { button('Contacts').click(); });
  expect(tab()).toBe('Contacts');
  await link({ defaultTab: 'Intel' });
  expect([tab(), ...at()]).toEqual(['Intel', 'npc-list', 1]);
  await link({ defaultTab: 'Contacts' });
  expect(tab()).toBe('Contacts');
});

it('with a person open the tile goes to the list, and back leads to the person', async () => {
  await link({ npcId: 'ada' });
  expect(at()).toEqual(['npc:ada', 1]);
  await link({ defaultTab: 'Intel' });
  expect([tab(), ...at()]).toEqual(['Intel', 'npc-list', 2]);
  await act(async () => { store().navigateHistory(win().id, -1); });
  expect(host.textContent).toContain('[EXAMPLE] Ada');
});

it('the first link into a window opened without one is followed too', async () => {
  await link();
  await link({ npcId: 'bo' });
  expect(at()).toEqual(['npc:bo', 2]);
});

it('the same person twice is one entry, so a delete goes back to the list', async () => {
  await link({ defaultTab: 'Contacts' });
  await link({ npcId: 'ada' });
  await link({ npcId: 'ada' });
  expect(at()).toEqual(['npc:ada', 2]);
  await act(async () => { button('Delete NPC').click(); });
  await act(async () => { button('Yes').click(); });
  expect(deleted).toHaveLength(1);
  expect(at()[0]).toBe('npc-list');
  expect(host.textContent).not.toContain('[EXAMPLE] Ada');
});

it('a person picked after the Intel tile opens on the Overview, and the next one without the last one\'s error', async () => {
  await link({ defaultTab: 'Intel' });
  await act(async () => { store().pushHistory(win().id, 'npc:gone'); });
  expect(host.textContent).not.toContain('[EXAMPLE]'); // this one could not be read
  await act(async () => { store().pushHistory(win().id, 'npc:bo'); });
  expect([tab(), host.textContent!.includes('[EXAMPLE] Bo')]).toEqual(['OVERVIEW', true]);
});

it('a restored snapshot begins the window anew with one more entry', async () => {
  await link({ defaultTab: 'Intel' });
  await render(1);
  expect([tab(), ...at()]).toEqual(['Intel', 'npc-list', 2]);
});
