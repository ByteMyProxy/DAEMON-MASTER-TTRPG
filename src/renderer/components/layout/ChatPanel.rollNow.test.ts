// @vitest-environment jsdom
// #652: Roll Now on a role-ability request, through the real ChatPanel: it posts `role_ability`, shows the server's
// block (rank as skill, wound term), drops an answer for another campaign and shows a refusal. Invented data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { ChatPanel } from './ChatPanel';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { useChatStore } from '@/state/chatStore';
import { useCharacterStore } from '@/state/characterStore';
import { useDiceStore } from '@/state/diceStore';
import type { Campaign } from '@shared/types/campaign';
import type { Session } from '@shared/types/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const REQUEST = '<!--ROLL_REQUEST\n{"label":"[EXAMPLE] Sense","dice":"1d10","skill":"ROLE","dv":13}\nROLL_REQUEST-->';
const WOUND = { source: 'wound', label: 'Seriously Wounded', value: -2 };
const ANSWER = { d10Roll: 5, total: 7, critical: false, fumble: false, success: false, stat: 0, skill: 4, modifier: -2, applied_modifiers: [WOUND] };

let container: HTMLElement;
let root: Root;
const rollNow = () => [...container.querySelectorAll('button')].find((b) => b.textContent!.includes('Roll Now'))!;

beforeEach(async () => {
  api.get.mockReset();
  api.post.mockReset();
  const { ROLE_ABILITIES } = await import('@shared/types/character');
  const content = REQUEST.replace("ROLE", ROLE_ABILITIES.Media.name);
  const message = { id: 'gm-1', campaign_id: A, session_id: SESSION, role: 'assistant', content, created_at: '2026-01-01T00:00:00Z' };
  api.get.mockImplementation(async (url: string) => (url.includes(`session_id=${SESSION}`) ? { messages: [message] }
    : url === `/api/game/character/${A}` ? { character: { role: 'Media', role_ability_rank: 4, stats: {}, skills: [] }, campaign_character_id: 'c-1' } : {}));
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as Session, browsingSession: null });
  useCharacterStore.setState({ activeCharacter: null });
  useDiceStore.setState({ pendingRoll: null });
  useChatStore.setState({ messages: [message] as never, isStreaming: false, streamingContent: '', error: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(createElement(ChatPanel)); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe('Roll Now: role ability (#652)', () => {
  it('posts the rank and shows the server block', async () => {
    api.post.mockResolvedValue(ANSWER);
    await act(async () => { rollNow().click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/roll', { role_ability: true, role: 'Media', skill: 4, campaign_id: A, dv: 13 });
    expect(useDiceStore.getState().pendingRoll).toMatchObject({ total: 7, stat: 0, skill: 4, dv: 13, hit: false, modifiers: [WOUND] });
  });

  it('asks about an injury that only counts for some checks, ticked as the GM said (#532)', async () => {
    const jaw = { name: '[EXAMPLE] Jaw', effect: '-3 to all Actions involving speech.', treated: false, body_part: 'head' };
    api.get.mockImplementation(async (url: string) => (url === `/api/game/character/${A}`
      ? { character: { role: 'Media', role_ability_rank: 4, stats: {}, skills: [], critical_injuries: [jaw] }, campaign_character_id: 'c-1' } : {}));
    const [message] = useChatStore.getState().messages;
    await act(async () => { root.unmount(); });
    useChatStore.setState({ messages: [{ ...message, content: message.content.replace('"dv":13', '"dv":13,"involves":["speech"]') }] as never });
    root = createRoot(container);
    await act(async () => { root.render(createElement(ChatPanel)); });
    api.post.mockResolvedValue(ANSWER);
    const box = container.querySelector<HTMLInputElement>('[aria-label="Critical Injuries"] input')!;
    expect([box.checked, box.closest('label')!.textContent]).toEqual([true, '-3 [EXAMPLE] Jaw: this check needs speech']);
    await act(async () => { rollNow().click(); });
    expect(api.post).toHaveBeenLastCalledWith('/api/game/roll', { role_ability: true, role: 'Media', skill: 4, campaign_id: A, dv: 13, involves: ['speech'] });
    await act(async () => { container.querySelector<HTMLInputElement>('[aria-label="Critical Injuries"] input')!.click(); });
    await act(async () => { rollNow().click(); });
    expect(api.post).toHaveBeenLastCalledWith('/api/game/roll', { role_ability: true, role: 'Media', skill: 4, campaign_id: A, dv: 13, involves: [] });
  });

  it('drops an answer that arrives after a campaign switch', async () => {
    let answer!: (v: unknown) => void;
    api.post.mockReturnValue(new Promise((r) => { answer = r; }));
    await act(async () => { rollNow().click(); });
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: B } as Campaign }); });
    await act(async () => { answer(ANSWER); });
    expect(useDiceStore.getState().pendingRoll).toBeNull();
  });

  it('shows the refusal text and sets no roll', async () => {
    api.post.mockRejectedValue(new ApiError(400, '[EXAMPLE] refused'));
    await act(async () => { rollNow().click(); });
    expect(container.textContent).toContain('[EXAMPLE] refused');
    expect(useDiceStore.getState().pendingRoll).toBeNull();
  });
});

describe('Roll Now: against a person (#493)', () => {
  it('names the opponent on the button, posts the request and shows both rolls', async () => {
    const content = '<!--ROLL_REQUEST\n{"label":"Fast Talk","dice":"1d10","stat":"COOL","dv":15,"opposed":{"opponent":"Doorman","skill":"Human Perception","stat_value":5}}\nROLL_REQUEST-->';
    const message = { ...useChatStore.getState().messages[0], id: 'gm-2', content };
    await act(async () => { useChatStore.setState({ messages: [message] as never }); });
    expect(rollNow().textContent).toContain('vs Doorman, Human Perception');
    expect(rollNow().textContent).not.toContain('DV');
    api.post.mockResolvedValue({
      ...ANSWER, total: 9, stat: 4, skill: 0, modifier: 0, applied_modifiers: [], success: false,
      opposed: { side: 'attacker', opponent: { name: 'Doorman', skill_name: 'Human Perception', total: 9, d10Roll: 4, critical: false, fumble: false, stat: 5, skill: 0, modifier: 0, applied_modifiers: [] } },
    });
    await act(async () => { rollNow().click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/roll', {
      campaign_id: A, stat_name: 'COOL', skill: 0, opposed: { opponent: 'Doorman', skill: 'Human Perception', stat_value: 5 },
    });
    expect(container.textContent).toContain('Doorman, Human Perception: d10(4) + stat(5) + skill(0) = 9');
    expect(container.textContent).toContain('9 vs 9 — LOST (the Defender wins a tie)');
  });
});
