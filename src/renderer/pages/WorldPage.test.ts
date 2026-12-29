// @vitest-environment jsdom
// #25: the World window, its links and what it tells the GM. Invented [EXAMPLE] entries.
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, listWorld: vi.fn(), getWorldEntry: vi.fn(), searchWorld: vi.fn(), listWorldNames: vi.fn() };
});

import ReactMarkdown from 'react-markdown';
import { ApiError, getWorldEntry, listWorld, listWorldNames, searchWorld } from '@/lib/api';
import { GM_MARKDOWN_COMPONENTS, gmTransformLinkUri } from '@/lib/markdownComponents';
import { useGMContextStore } from '@/state/gmContextStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useWorldStore } from '@/state/worldStore';
import { registerComponents } from '@/components/layout/componentRegistry';
import { WorldPage } from './WorldPage';

registerComponents(); // the real allowlist of window props; the app does this at its start
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const entry = (id: string, name: string, type = 'npc') => ({ id, name, type, document_id: 'd1', book: 'example-book', page: 7, description: `About ${name}` });
const full = (id: string, name: string, type = 'npc') => ({ ...entry(id, name, type), facts: { role: 'Guard' }, excerpts: [{ text: `${name} in the book`, page: 9 }] });
const listing = (entries: unknown[], over = {}) => ({ entries, total: entries.length, books: [{ document_id: 'd1', book: 'example-book', count: 2 }], reading: { state: 'idle', parts_left: 0 }, ...over });
let host: HTMLDivElement;
let root: Root;
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const render = async (props = {}) => { await act(async () => { root.render(createElement(WorldPage, props)); }); await flush(); };
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!;
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const type = async (value: string) => {
  await act(async () => {
    const el = host.querySelector<HTMLInputElement>('input[type=search]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush(400);
};
const gm = () => useGMContextStore.getState().contexts.world;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(listWorld).mockReset().mockResolvedValue(listing([entry('e1', 'Mara'), entry('e2', 'Block 9', 'location')]) as never);
  vi.mocked(getWorldEntry).mockReset().mockImplementation(async (id) => full(id, id === 'e1' ? 'Mara' : 'Block 9') as never);
  vi.mocked(searchWorld).mockReset().mockResolvedValue({ entries: [entry('e1', 'Mara')], passages: [{ id: 'p1', document_id: 'd1', book: 'example-book', page: 3, section: 'Docks', text: 'The harbour <b>at night</b>' }] } as never);
  vi.mocked(listWorldNames).mockReset().mockResolvedValue({ entities: [] });
  useWorldStore.setState({ entities: [] });
  useWindowManagerStore.setState({ windows: [] });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.useRealTimers();
});

it('lists entries with kind, book and page, shows one with facts and the words of the book, and has no gear', async () => {
  await render();
  expect(host.querySelector('[aria-label=Entries]')!.textContent).toContain('MaraPerson · example-book · PDF p.7');
  expect([...host.querySelectorAll('[role=group] button')].map((b) => b.textContent)).toEqual(['All', 'People', 'Places', 'Corporations']);
  expect(gm()).toBeUndefined();
  await click(button('Mara'));
  const card = host.querySelector('article')!.textContent!;
  for (const text of ['Mara', 'About Mara', 'RoleGuard', 'Mara in the book', 'PDF p.9']) expect(card).toContain(text);
  expect(gm()).toEqual({ browsedEntity: { id: 'e1', name: 'Mara', type: 'npc', description: 'About Mara' } });
  await act(async () => { root.render(null); });
  expect(gm()).toBeUndefined();
});

it('filters by kind and book', async () => {
  await render();
  await click(button('Places'));
  expect(vi.mocked(listWorld).mock.lastCall!.slice(0, 2)).toEqual([{ type: 'location', documentId: undefined }, 0]);
  await act(async () => { const s = host.querySelector('select')!; s.value = 'd1'; s.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
  expect(vi.mocked(listWorld).mock.lastCall!.slice(0, 2)).toEqual([{ type: 'location', documentId: 'd1' }, 0]);
});

it('searches once for quick typing, shows entries and passages, and tells the GM', async () => {
  await render();
  await type('har');
  await type('harbour');
  expect(vi.mocked(searchWorld).mock.calls.map((c) => c[0])).toEqual(['har', 'harbour']);
  await click(host.querySelector('[aria-label="Book passages"] button')!);
  expect(host.textContent).toContain('Docks');
  expect(host.querySelector('b')).toBeNull();
  expect(gm()).toEqual({ lastSearch: 'harbour' });
  await type('');
  expect(gm()).toBeUndefined();
  expect(host.querySelector('[aria-label="Book passages"]')).toBeNull();
});

it('an answer for a filter the player has left changes nothing', async () => {
  let late!: (v: unknown) => void;
  await render();
  vi.mocked(listWorld).mockImplementationOnce(() => new Promise((r) => { late = r as never; }));
  await click(button('People'));
  vi.mocked(listWorld).mockResolvedValue(listing([entry('e3', 'Newest', 'corporation')]) as never);
  await click(button('Corporations'));
  await act(async () => { late(listing([entry('e4', 'Too late')])); });
  expect(host.querySelector('[aria-label=Entries]')!.textContent).toContain('Newest');
  expect(host.textContent).not.toContain('Too late');
});

it('loads more', async () => {
  vi.mocked(listWorld).mockResolvedValueOnce(listing([entry('e1', 'Mara')], { total: 2 }) as never)
    .mockResolvedValueOnce(listing([entry('e1', 'Mara'), entry('e2', 'Zoe')], { total: 2 }) as never);
  await render();
  await click(button('Load more (1 of 2)'));
  expect(vi.mocked(listWorld).mock.lastCall![1]).toBe(1);
  expect(host.querySelectorAll('[aria-label=Entries] li')).toHaveLength(2);
  expect(button('Load more')).toBeUndefined();
});

it.each([
  [{ state: 'reading', parts_left: 4 }, 'Reading your books: 4 passages left. New entries appear here as they are found.'],
  [{ state: 'waiting', parts_left: 1 }, 'Your books are not read to the end yet (1 passage left). It goes on by itself in the background.'],
  [{ state: 'off', parts_left: 4 }, 'Reading your books is switched off (4 passages left).'],
])('says how far the reading is: %j', async (reading, text) => {
  vi.mocked(listWorld).mockResolvedValue(listing([], { reading }) as never);
  await render();
  expect(host.querySelector('[role=status]')!.textContent).toBe(text);
  expect(host.textContent).toContain('No entries here yet.');
  const calls = vi.mocked(listWorld).mock.calls.length;
  await flush(30_000);
  expect(vi.mocked(listWorld).mock.calls.length - calls).toBe(reading.state === 'reading' ? 1 : 0);
});

it('names an error, and says when an entry is gone', async () => {
  vi.mocked(getWorldEntry).mockRejectedValue(new ApiError(404, 'x', {}));
  await render({ entityId: 'e9' });
  expect(host.querySelector('[role=alert]')!.textContent).toContain('This entry could not be loaded.');
  vi.mocked(listWorld).mockRejectedValue(new ApiError(429, 'x', {}));
  await click(host.querySelector('[aria-label="Reload entries"]')!);
  expect(host.textContent).toContain('Too many searches.');
});

describe('links in the chat', () => {
  const link = async (name: string) => {
    const el = document.body.appendChild(document.createElement('div'));
    const r = createRoot(el);
    await act(async () => { r.render(createElement(ReactMarkdown, { components: GM_MARKDOWN_COMPONENTS, transformLinkUri: gmTransformLinkUri, children: `[x](entity://world/${encodeURIComponent(name)})` })); });
    await act(async () => { el.querySelector('button')!.click(); });
    await act(async () => { r.unmount(); });
    el.remove();
    return useWindowManagerStore.getState().windows[0].initialProps as Record<string, string>;
  };

  it('opens the window with the entry, and again after the player has looked at another one', async () => {
    const names = [{ id: 'e1', name: 'Mara', type: 'npc' as const }];
    vi.mocked(listWorldNames).mockResolvedValue({ entities: names }); // the window reads them again
    useWorldStore.setState({ entities: names });
    const first = await link('Mara');
    expect(first).toMatchObject({ entityId: 'e1' });
    await render(first);
    await click(button('Block 9'));
    expect(host.querySelector('article')!.textContent).toContain('Block 9');
    await render(await link('Mara'));
    expect(host.querySelector('article h3')!.textContent).toBe('Mara');
  });

  it('the same name opened again from anywhere is searched again', async () => {
    const open = async () => {
      useWindowManagerStore.getState().openWindow('world', { npcName: 'Rex' });
      await render(useWindowManagerStore.getState().windows[0].initialProps as Record<string, string>);
    };
    await open();
    await type('harbour');
    await open();
    expect(host.querySelector<HTMLInputElement>('input[type=search]')!.value).toBe('Rex');
  });

  it('a name without an entry is searched', async () => {
    const props = await link('Somebody Else');
    expect(props).toMatchObject({ npcName: 'Somebody Else' });
    await render(props);
    expect(vi.mocked(searchWorld).mock.lastCall![0]).toBe('Somebody Else');
  });
});

it('the store keeps its names when a read fails, and knows them by name', async () => {
  vi.mocked(listWorldNames).mockResolvedValueOnce({ entities: [{ id: 'e1', name: 'Mara', type: 'npc' }] }).mockRejectedValueOnce(new Error('x'));
  await useWorldStore.getState().load();
  await useWorldStore.getState().load();
  expect(useWorldStore.getState().getEntityNames()).toEqual([{ name: 'Mara', type: 'npc' }]);
});
