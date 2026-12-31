// @vitest-environment jsdom
// #117: the character window goes where each link says. The window store, its allowlist and the sheet's tabs are the real ones. Invented [EXAMPLE] data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});
vi.mock('@/components/character/tabs/OverviewTab', () => ({ OverviewTab: () => null }));
vi.mock('@/components/character/tabs/SkillsTab', () => ({ SkillsTab: () => null }));
vi.mock('@/components/character/tabs/GearTab', () => ({ GearTab: () => null }));
vi.mock('@/components/character/tabs/CyberwareTab', () => ({ CyberwareTab: () => null }));
vi.mock('@/components/character/tabs/StatusTab', () => ({ StatusTab: () => null }));
vi.mock('@/components/market/MarketPage', () => ({ MarketPage: () => null }));
vi.mock('./CharacterCreatePage', async () => {
  const { createElement: el } = await import('react');
  return { CharacterCreatePage: ({ onDone }: { onDone: () => void }) => el('button', { onClick: onDone }, 'Leave the wizard') };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { registerComponents } from '@/components/layout/componentRegistry';
import { WindowContext } from '@/components/layout/WindowFrame';
import { apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { CharacterPage } from './CharacterPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const LIB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sheet = (name: string) => ({ name: `[EXAMPLE] ${name}`, role: 'Solo', stats: {}, skills: [] });
const LIB2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const inLibrary = (id: string, name: string) => ({ id, name: `[EXAMPLE] ${name}`, origin: 'template', created_at: '2045-01-01T00:00:00Z', updated_at: '2045-01-01T00:00:00Z', data: sheet(name) });
const LIBRARY = [inLibrary(LIB, 'Shelf'), inLibrary(LIB2, 'Rack')];
const api = apiClient as unknown as Record<'get', ReturnType<typeof vi.fn>>;

let host: HTMLElement; let root: Root;
const store = () => useWindowManagerStore.getState();
const win = () => store().windows[0];
/** The page as `WindowFrame` renders it. */
function Frame() {
  const w = useWindowManagerStore((s) => s.windows[0]);
  if (!w) return null;
  const value = { windowId: w.id, pushHistory: (r: string) => store().pushHistory(w.id, r), navigateHistory: (d: -1 | 1) => store().navigateHistory(w.id, d) };
  return createElement(WindowContext.Provider, { value: value as never }, createElement(CharacterPage, w.initialProps));
}
const link = (props?: Record<string, string>) => act(async () => { store().openWindow('character', props); });
const back = () => act(async () => { store().navigateHistory(win().id, -1); });
const name = () => host.querySelector('h3.text-primary')?.textContent;
const tab = () => host.querySelector('[role=tab][data-state=active]')?.textContent;
const pick = (label: string) => act(async () => {
  [...host.querySelectorAll('[role=tab]')].find((t) => t.textContent === label)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
});
const press = (label: string) => act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent!.trim() === label)!.click(); });
const history = () => win().history;

beforeEach(async () => {
  registerComponents();
  api.get.mockReset().mockImplementation(async (url: string) => {
    if (url === `/api/game/character/${A}`) return { character: sheet('Ada'), campaign_character_id: 'ca', source_character_id: null };
    if (url === `/api/game/character/${B}`) return { character: sheet('Bo'), campaign_character_id: 'cb', source_character_id: null };
    if (url === '/api/campaigns') return [{ id: A, name: 'A' }, { id: B, name: 'B' }];
    if (url === '/api/characters') return LIBRARY;
    if (url.startsWith('/api/inventory/')) return { items: [], balance: 0 };
    return {};
  });
  useWindowManagerStore.setState({ windows: [] });
  useCharacterLibraryStore.setState({ libraryCharacters: LIBRARY as never });
  useCampaignStore.setState({ activeCampaign: { id: A, name: 'A' } as never, campaigns: [] });
  useOnboardingStore.setState({ signal: { core_rulebook: 'loaded' }, settled: true } as never);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(createElement(Frame)); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); document.body.replaceChildren(); });

describe('a link to a campaign\'s character', () => {
  it('opens a new window on the asked tab', async () => {
    await link({ defaultTab: 'market', campaignId: A });
    expect([name(), tab(), history()]).toEqual(['[EXAMPLE] Ada', 'Market', ['library', `campaign:${A}`]]);
  });

  it('into a window opened without one adds one entry, and back goes to the library', async () => {
    await link();
    await link({ defaultTab: 'market', campaignId: A });
    expect([tab(), history()]).toEqual(['Market', ['library', `campaign:${A}`]]);
    await back();
    expect(name()).toBeUndefined();
  });

  it('leaves a library character or another campaign for the one that was asked for', async () => {
    await link({ characterId: LIB });
    await link({ defaultTab: 'status', campaignId: A });
    expect([name(), tab()]).toEqual(['[EXAMPLE] Ada', 'Status']);
    await link({ campaignId: B });
    expect([name(), history().at(-1)]).toEqual(['[EXAMPLE] Bo', `campaign:${B}`]);
    await link({ campaignId: A });
    expect(name()).toBe('[EXAMPLE] Ada');
  });

  it('twice brings back the asked tab without another entry; one without a tab keeps the one that is open', async () => {
    await link({ defaultTab: 'market', campaignId: A });
    await pick('Skills');
    expect(tab()).toBe('Skills');
    await link({ campaignId: A });
    expect(tab()).toBe('Skills');
    await link({ defaultTab: 'market', campaignId: A });
    expect([tab(), history()]).toEqual(['Market', ['library', `campaign:${A}`]]);
    await pick('Skills');
    await link({ defaultTab: 'market', campaignId: A });
    expect([tab(), history().length]).toEqual(['Market', 2]);
  });

  it('works again after back', async () => {
    await link({ defaultTab: 'market', campaignId: A });
    await back();
    await link({ defaultTab: 'market', campaignId: A });
    expect([name(), tab()]).toEqual(['[EXAMPLE] Ada', 'Market']);
  });
});

describe('a link to a library character', () => {
  it('shows the library sheet, in a new window and over a campaign\'s sheet, and never asks for it as a campaign', async () => {
    await link({ characterId: LIB });
    expect([name(), history()]).toEqual(['[EXAMPLE] Shelf', ['library', `lib:${LIB}`]]);
    await link({ campaignId: A });
    await link({ characterId: LIB });
    expect(name()).toBe('[EXAMPLE] Shelf');
    expect(api.get.mock.calls.some(([url]) => url === `/api/game/character/${LIB}`)).toBe(false);
  });

  it('from one to the next begins the sheet anew', async () => {
    await link({ characterId: LIB });
    await pick('Skills');
    await link({ characterId: LIB2 });
    expect([name(), tab()]).toEqual(['[EXAMPLE] Rack', 'Overview']);
  });

  it('that is gone changes nothing', async () => {
    await link({ campaignId: A });
    await link({ characterId: 'gone' });
    expect([name(), history()]).toEqual(['[EXAMPLE] Ada', ['library', `campaign:${A}`]]);
  });
});

it('an open wizard keeps its work; the sheet is there when it is left', async () => {
  await link();
  await press('Create Character');
  await link({ defaultTab: 'market', campaignId: A });
  expect(host.textContent).toBe('Leave the wizard');
  await press('Leave the wizard');
  expect([name(), tab()]).toEqual(['[EXAMPLE] Ada', 'Market']);
});
