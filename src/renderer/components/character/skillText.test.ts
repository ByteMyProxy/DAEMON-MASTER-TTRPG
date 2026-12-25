// @vitest-environment jsdom
// #499: skills are grouped by category and show their description on demand, in the wizard and on the sheet. Invented catalog.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act, useReducer } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { StepSkills } from './create/StepSkills';
import { initialWizardState, wizardReducer } from './create/wizardState';
import type { WizardState } from './create/wizardState';
import { SkillsTab } from './tabs/SkillsTab';
import { skillDescription, skillParagraphs } from './skillText';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_SKILL_BODY, SYN_SKILL_EDUCATION, SYN_SKILL_SOCIAL, SYN_SKILL_X1 } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/lib/api', () => ({ apiClient: { get: vi.fn(async () => ({})), post: vi.fn(async () => undefined) }, ApiError: class extends Error {} }));

const FOUR = [SYN_SKILL_X1, SYN_SKILL_BODY, SYN_SKILL_EDUCATION, SYN_SKILL_SOCIAL];
const SCIENCE = { name: 'Science', stat: 'INT', category: 'education', description: '[EXAMPLE] One field\u202e of study.' };

function Wizard({ from }: { from: WizardState }) {
  const [state, dispatch] = useReducer(wizardReducer, from);
  return createElement(StepSkills, { state, dispatch, warnings: [] });
}

let root: Root;
let container: HTMLElement;
const show = (el: ReactElement) => act(async () => { root.render(createElement(TooltipProvider, null, el)); });
const about = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="About ${name}"]`);
const click = (el: HTMLElement) => act(async () => { el.click(); });
const paragraphs = () => [...container.querySelectorAll('p')].map((p) => p.textContent);

beforeEach(() => {
  setCatalogSnapshot({ skills: [...FOUR, SCIENCE] });
  useCatalogStore.setState({ snapshotVersion: 'v1' } as never);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => { root.unmount(); });
  setCatalogSnapshot({});
  document.body.replaceChildren();
});

/** Opens one skill's text, checks the paragraphs, that another one replaces it, and closes it. */
async function readsOnDemand(first: string, second: string) {
  expect(container.textContent).not.toContain('A synthetic ordinary skill.');
  expect(about(first)!.getAttribute('aria-expanded')).toBe('false');
  await click(about(first)!);
  expect(about(first)!.getAttribute('aria-expanded')).toBe('true');
  expect(document.getElementById(about(first)!.getAttribute('aria-controls')!)).not.toBeNull();
  expect(paragraphs()).toEqual(expect.arrayContaining([
    'A synthetic ordinary skill.', 'At a Base 10 it is new.', 'At a Base 14 it is good.', 'At a Base 18 it is a legend.',
  ]));
  await click(about(second)!);
  expect(paragraphs()).not.toContain('A synthetic ordinary skill.');
  await click(about(second)!);
  expect(container.querySelector('[aria-expanded="true"][aria-label^="About"]')).toBeNull();
}

describe('skill descriptions (#499)', () => {
  it('the wizard groups Awareness, Body, Education and Social skills and shows each linked STAT and text', async () => {
    await show(createElement(Wizard, { from: initialWizardState }));
    for (const [skill, label] of [[SYN_SKILL_X1, 'Awareness'], [SYN_SKILL_BODY, 'Body'], [SYN_SKILL_EDUCATION, 'Education'], [SYN_SKILL_SOCIAL, 'Social']] as const) {
      const group = [...container.querySelectorAll('.border')].find((g) => g.querySelector('span')?.textContent?.startsWith(`${label} (`))!;
      const row = group.querySelector(`[aria-label="About ${skill.name}"]`)!.parentElement!.parentElement!;
      expect([...row.querySelectorAll('span')].map((s) => s.textContent)).toContain(skill.stat);
    }
    await readsOnDemand(SYN_SKILL_X1.name, 'Science');
  });

  it('the sheet shows it; a skill the catalog does not list has no button', async () => {
    const character = { ip: 0, skills: [{ name: 'Science (Biology)', level: 2, stat: 'INT' }, { name: 'Homebrew', level: 1, stat: 'INT' }] } as unknown as CyberpunkCharacter;
    await show(createElement(SkillsTab, { character }));
    await readsOnDemand(SYN_SKILL_X1.name, 'Science (Biology)');
    await click(about('Science (Biology)')!);
    expect(paragraphs()).toContain('[EXAMPLE] One field of study.');
    expect(about('Homebrew')).toBeNull();
  });

  it('a specialty reads its base; other names find nothing', () => {
    const map = new Map([['science', 'S'], ['zero-g grappling', 'Z']]);
    expect(['Science (Biology)', 'SCIENCE', 'Homebrew', ''].map((n) => skillDescription(map, n))).toEqual(['S', 'S', undefined, undefined]);
    expect(skillParagraphs('')).toEqual([]);
  });
});
