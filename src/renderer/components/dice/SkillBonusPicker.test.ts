// @vitest-environment jsdom
// #549: cyberware bonuses on the two forms that roll a Skill. Invented [EXAMPLE] data; the API is a stub.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { ChatPanel } from '@/components/layout/ChatPanel';
import { DiceTrayPanel } from '@/components/layout/DiceTrayPanel';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useChatStore } from '@/state/chatStore';
import { useSessionStore } from '@/state/sessionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const ANSWER = { d10Roll: 5, total: 12, critical: false, fumble: false, stat: 5, skill: 2, modifier: 5, applied_modifiers: [{ source: 'cyberware', label: '[EXAMPLE] Skin', value: 3 }] };
const character = {
  role: 'Solo', role_ability_rank: 4, stats: { LUCK: 6, INT: 5, COOL: 4 },
  skills: [{ name: 'Signal Reading', level: 2, stat: 'INT' }, { name: 'Small Talk', level: 1, stat: 'COOL' }],
};
const BONUSES = [
  { name: '[EXAMPLE] Skin', value: 3, skills: ['Signal Reading'] },
  { name: '[EXAMPLE] Lens', value: 2, skills: ['Signal Reading'], when: 'Checks which include light' },
];
let container: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockImplementation(async (url: string) => {
    if (url.includes('/api/game/character/')) return { character, campaign_character_id: 'c-1', skill_bonuses: BONUSES };
    if (url.includes('/api/inventory')) return { items: [], balance: 0 };
    return url.includes(`session_id=${SESSION}`) ? { messages: useChatStore.getState().messages } : {};
  });
  api.post.mockResolvedValue(ANSWER);
  useCampaignStore.setState({ activeCampaign: { id: A } as never });
  useCharacterStore.setState({ activeCharacter: null });
  useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as never, browsingSession: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

const show = (el: ReactElement) => act(async () => { root.render(el); });
const list = () => container.querySelector('[aria-label="Cyberware bonuses"]');
const box = () => list()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const click = (el: HTMLElement) => act(async () => { el.click(); });
const button = (text: string) => [...container.querySelectorAll('button')].filter((b) => b.textContent!.includes(text)).at(-1)!;
const bodies = () => api.post.mock.calls.filter(([url]) => url.includes('/api/game/roll')).map(([, body]) => body);

describe('Roll Now', () => {
  const chat = async (fence: object) => {
    const content = `<!--ROLL_REQUEST\n${JSON.stringify({ label: '[EXAMPLE] Check', dice: '1d10', ...fence })}\nROLL_REQUEST-->`;
    useChatStore.setState({
      messages: [{ id: 'gm-1', campaign_id: A, session_id: SESSION, role: 'assistant', created_at: '2026-01-01T00:00:00Z', content }] as never,
      isStreaming: false, streamingContent: '', error: null,
    });
    await show(createElement(ChatPanel));
  };

  it('names what the app adds and sends a ticked condition for one roll', async () => {
    await chat({ skill: 'Signal Reading', stat: 'INT' });
    expect(list()!.textContent).toBe('+3 [EXAMPLE] Skin+2 [EXAMPLE] Lens: Checks which include light');
    expect(list()!.querySelectorAll('input')).toHaveLength(1);
    await click(box());
    await click(button('Roll Now'));
    expect(box().checked).toBe(false);
    await click(button('Roll Now'));
    expect(bodies()).toEqual([
      { campaign_id: A, stat_name: 'INT', skill: 2, skill_name: 'Signal Reading', cyberware: ['[EXAMPLE] Lens'] },
      { campaign_id: A, stat_name: 'INT', skill: 2, skill_name: 'Signal Reading' },
    ]);
  });

  it.each([[{ skill: 'Small Talk', stat: 'COOL' }], [{ stat: 'INT' }], [{ label: 'Damage', dice: '2d6' }]])('shows nothing for %j', async (fence) => {
    await chat(fence);
    expect(list()).toBeNull();
  });
});

describe('Dice Tray', () => {
  const pick = (text: string) => act(async () => {
    const select = [...container.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.textContent!.includes(text)))!;
    select.value = [...select.options].find((o) => o.textContent!.includes(text))!.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });

  it('shows the bonuses of the picked Skill; another Skill drops the tick', async () => {
    await show(createElement(DiceTrayPanel));
    await click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    expect(list()).toBeNull();
    await pick('Signal Reading');
    await click(box());
    await pick('Small Talk');
    expect(list()).toBeNull();
    await pick('Signal Reading');
    expect(box().checked).toBe(false);
    await click(box());
    await click(button('Roll'));
    expect(bodies()[0]).toMatchObject({ stat_name: 'INT', skill_name: 'Signal Reading', cyberware: ['[EXAMPLE] Lens'] });
    expect(box().checked).toBe(false);
  });
});
