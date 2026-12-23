// #480: a new character's Role Ability rank is shown, not picked (Core PDF p.43); a saved one keeps its -/+.
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StepStats } from './StepStats';
import { initialWizardState } from './wizardState';

describe('StepStats Role Ability rank', () => {
  const panel = (editing: boolean) => {
    const state = { ...initialWizardState, editing, character: { ...initialWizardState.character, role: 'Solo' as const } };
    const html = renderToStaticMarkup(createElement(StepStats, { state, dispatch: () => {}, warnings: [] }));
    return html.slice(html.indexOf('>Role Ability<'));
  };

  it('create mode has no rank buttons and says why', () => {
    expect(panel(false)).not.toContain('<button');
    expect(panel(false)).toContain('starts at rank 4');
  });

  it('edit mode keeps both buttons', () => {
    expect(panel(true).match(/<button/g)).toHaveLength(2);
    expect(panel(true)).not.toContain('starts at rank');
  });
});
