// @vitest-environment jsdom
// #704: a malformed npc link in GM text is plain text; it never throws while the chat renders.
import { it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { COMPONENT_REGISTRY } from '@/components/layout/componentRegistry';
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
