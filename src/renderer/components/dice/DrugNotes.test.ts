// @vitest-environment jsdom
// #612: what street drugs do is seen before a roll and on the sheet: Overview, Skills, Status, Dice Tray, Roll Now. Invented [EXAMPLE] data; network calls are stubs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { ChatPanel } from '@/components/layout/ChatPanel';
import { DiceTrayPanel } from '@/components/layout/DiceTrayPanel';
import { OverviewTab } from '@/components/character/tabs/OverviewTab';
import { SkillsTab } from '@/components/character/tabs/SkillsTab';
import { StatusTab } from '@/components/character/tabs/StatusTab';
import { useCampaignStore } from '@/state/campaignStore';
import { useCatalogStore } from '@/state/catalogStore';
import { useChatStore } from '@/state/chatStore';
import { useSessionStore } from '@/state/sessionStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const P = 'For the duration of the Primary Effect, ';
const drug = (name: string, primary: string, secondary: string) => ({ name, category: 'Street Drugs', cost: 20, availability: 'everyday', description: `Primary Effect: Lasts 4 Hours. ${primary} Secondary Effect (DV13): ${secondary}` });
const CHARACTER = {
  name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4, stats: { INT: 5, REF: 8, DEX: 6, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 5, EMP: 5 }, hp: { current: 12, max: 40 },
  skills: [{ name: 'Perception', level: 3, stat: 'INT' }], addictions: ['Zip'], street_drugs: [{ name: 'Veil', hours_left: 4 }, { name: 'Spark', hours_left: 4 }, { name: 'Froth', hours_left: 4 }],
};
let container: HTMLElement; let root: Root;
const show = async (component: ComponentType<never>, props: object = {}) => { await act(async () => { root.render(createElement(component as ComponentType<object>, props)); }); };
const text = () => container.textContent ?? '';
const sheet = { character: CHARACTER, characterId: 'c-1', campaignId: A };

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockImplementation(async (url: string) => (url.endsWith('/items') ? { items: [] } : url === `/api/game/character/${A}` ? { character: CHARACTER, campaign_character_id: 'c-1' } : {}));
  setCatalogSnapshot({
    skills: [{ name: 'Perception', stat: 'INT', category: 'awareness', description: '[EXAMPLE]' }, { name: 'Tracking', stat: 'INT', category: 'awareness', description: '[EXAMPLE]' }],
    gear: [
      drug('Veil', `${P}the user ignores the effects of the Seriously Wounded Wound State.`, '[EXAMPLE]'), drug('Spark', `${P}the user's INT increases by 3 points.`, '[EXAMPLE]'),
      drug('Froth', `${P}this gives the user +2 to the following Skills: Perception.`, '[EXAMPLE]'), drug('Zip', '[EXAMPLE]', 'While addicted, their REF is lowered by 4 points.'),
    ],
  } as never);
  useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
  useCampaignStore.setState({ activeCampaign: { id: A } as never });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => { act(() => { root.unmount(); }); container.remove(); setCatalogSnapshot({}); });

it('the Overview: STATs with their base, no wound penalty; a Library sheet shows its own', async () => {
  const cell = (stat: string) => [...container.querySelectorAll('.grid-cols-5 span')].find((s) => s.textContent === stat)!.parentElement!.textContent!.slice(stat.length);
  await show(OverviewTab as never, sheet);
  expect([cell('INT'), cell('REF'), cell('DEX')]).toEqual(['8(base 5)', '4(base 8)', '6']);
  expect(text()).toContain('No wound penalty (ignored)');
  await show(OverviewTab as never, { ...sheet, campaignId: undefined });
  expect([cell('INT'), cell('REF')]).toEqual(['5', '8']);
  expect(text()).toContain('-2 to all Actions');
});

it('the Skills tab marks the Skills a drug changes', async () => {
  await show(SkillsTab as never, sheet);
  expect([...container.querySelectorAll('[title^="Street drugs"]')].map((e) => [e.textContent, e.getAttribute('title')])).toEqual([['drug +2', expect.stringContaining('Froth +2')]]);
});

it('the Status tab says all of it', async () => {
  await show(StatusTab as never, sheet);
  for (const line of ['INT +3 (Spark)', 'REF -4 (addicted to Zip)', '+2 to Perception (Froth)', 'Ignores Seriously Wounded (Veil)']) expect(text()).toContain(line);
});

it('the Dice Tray fills in the raised STAT and names the drugs before the roll', async () => {
  await show(DiceTrayPanel as never);
  act(() => { container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  const select = [...container.querySelectorAll('select')].find((s) => s.textContent!.includes('Perception'))!;
  expect(select.textContent).toContain('Perception (INT: 8');
  act(() => { select.value = 'Perception'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(container.querySelector('[aria-label="Street drugs on this check"]')!.textContent).toBe('+2 FrothINT: Spark +3');
});

it('Roll Now names them too, by the linked STAT of the Skill', async () => {
  const message = { id: 'gm-1', campaign_id: A, session_id: SESSION, role: 'assistant', created_at: '2026-01-01T00:00:00Z', content: '<!--ROLL_REQUEST\n{"label":"[EXAMPLE] Look","dice":"1d10","skill":"Perception","stat":"REF","dv":13}\nROLL_REQUEST-->' };
  useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as never, browsingSession: null });
  useChatStore.setState({ messages: [message] as never, isStreaming: false, streamingContent: '', error: null });
  await show(ChatPanel as never);
  expect(container.querySelector('[aria-label="Street drugs on this check"]')!.textContent).toBe('+2 FrothINT: Spark +3');
});
