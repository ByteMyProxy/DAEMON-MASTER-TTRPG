// @vitest-environment jsdom
// #316: the replacement part is offered only for an injury that took one; an ear has no side.
import { it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReplacementPicker } from './ReplacementPicker';

const html = (name: string, side?: 'left') => renderToStaticMarkup(createElement(ReplacementPicker, { injury: { name, side }, value: { part: 'cloned', bought: false }, onChange: () => undefined }));

it('shows part, side and price only where they apply', () => {
  expect(html('Lost Eye')).toContain('Side of the lost part');
  expect(html('Lost Eye')).toContain('50eb');
  expect(html('Lost Ear')).toContain('Replacement part');
  expect(html('Lost Ear')).not.toContain('Side of the lost part');
  expect(html('Broken Arm')).toBe('');
  expect(html('Lost Eye', 'left')).not.toContain('Side of the lost part'); // #533: it goes where the part was lost
});
