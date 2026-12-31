// @vitest-environment jsdom
// #704: a malformed npc link in GM text is plain text; it never throws while the chat renders.
import { it, expect } from 'vitest';
import { useCharacterLibraryStore } from '@/state/characterLibraryStore';
import { useMissionStore } from '@/state/missionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { COMPONENT_REGISTRY, registerComponents } from '@/components/layout/componentRegistry';
import { GM_MARKDOWN_COMPONENTS, gmTransformLinkUri } from './markdownComponents';

COMPONENT_REGISTRY.npc = () => null;
const html = (text: string) => renderToStaticMarkup(createElement(ReactMarkdown, {
  components: GM_MARKDOWN_COMPONENTS, urlTransform: gmTransformLinkUri, transformLinkUri: gmTransformLinkUri, children: text,
} as never));

it.each(['%ff', '50%off', '%E0%A4%A'])('entity://npc/%s renders its text without a button', (path) => {
  const out = html(`Talk to [Bob](entity://npc/${path}).`);
  expect(out).toContain('Bob');
  expect(out).not.toContain('<button');
});

it('a well-formed npc link stays a button', () => {
  expect(html('Talk to [Bob](entity://npc/Bob%20B).')).toMatch(/<button[^>]*>Bob<\/button>/);
});

it.each(['constructor', 'toString', '__proto__'])('the inherited name %s opens nothing', (key) => {
  expect(html(`[x](entity://${key}/1)`)).not.toContain('<button');
});

it('a person of a job opens that job on the Mission Board (#24)', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  registerComponents(); // with the props the window takes
  useMissionStore.setState({ board: { open: [], under_way: [{ id: 'm1', name: 'Run', people: [{ name: 'Ada B' }] }], ended: [] } as never });
  const box = document.createElement('div');
  const root = createRoot(box);
  await act(async () => { root.render(createElement(ReactMarkdown, { components: GM_MARKDOWN_COMPONENTS, urlTransform: gmTransformLinkUri, transformLinkUri: gmTransformLinkUri, children: '[Ada B](entity://missions/Ada%20B)' } as never)); });
  await act(async () => { box.querySelector('button')!.click(); });
  expect(useWindowManagerStore.getState().windows.map((w) => [w.componentKey, w.initialProps?.missionId])).toEqual([['missions', 'm1']]);
  await act(async () => { root.unmount(); });
});

it('a character of the library opens with their own id, not as a campaign (#117)', async () => {
  registerComponents();
  useWindowManagerStore.setState({ windows: [] });
  useCharacterLibraryStore.setState({ libraryCharacters: [{ id: 'lib-1', name: '[EXAMPLE] Vee' }] as never });
  const box = document.createElement('div');
  const root = createRoot(box);
  await act(async () => { root.render(createElement(ReactMarkdown, { components: GM_MARKDOWN_COMPONENTS, urlTransform: gmTransformLinkUri, transformLinkUri: gmTransformLinkUri, children: '[Vee](entity://character/%5BEXAMPLE%5D%20Vee)' } as never)); });
  await act(async () => { box.querySelector('button')!.click(); });
  const [w] = useWindowManagerStore.getState().windows;
  expect([w.componentKey, w.initialProps?.characterId, w.initialProps?.campaignId]).toEqual(['character', 'lib-1', undefined]);
  await act(async () => { root.unmount(); });
});
