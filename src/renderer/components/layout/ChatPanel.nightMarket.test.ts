// @vitest-environment jsdom
// #121: the entrance of the Night Market in the GM's newest message, through the real ChatPanel. Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { ChatPanel } from './ChatPanel';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { useChatStore } from '@/state/chatStore';
import { useCombatStore } from '@/state/combatStore';
import { NIGHT_MARKET_ERRORS } from '@shared/rules/nightMarket';
import type { Campaign } from '@shared/types/campaign';
import type { Session } from '@shared/types/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const [GM, GM2] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const fence = (more = '') => `[EXAMPLE] The gate.\n<!--NIGHT_MARKET\n{"host":"Rook","place":"Old pier","hours":6${more}}\nNIGHT_MARKET-->`;
const says = (id: string, content: string) => ({ id, campaign_id: A, session_id: SESSION, role: 'assistant', content, created_at: '2026-01-01T00:00:00Z' });

let box: HTMLElement; let root: Root;
let door: { market: unknown; ways: object[]; been: string | null };
const button = (label: string) => [...box.querySelectorAll('button')].filter((b) => b.textContent === label);
const open = async (...messages: ReturnType<typeof says>[]) => {
  api.get.mockImplementation(async (url: string) => (url.includes(`session_id=${SESSION}`) ? { messages } : url === `/api/game/night-market/${A}` ? door : {}));
  useChatStore.setState({ messages: messages as never, isStreaming: false, streamingContent: '', error: null, lastCommittedId: null });
  await act(async () => { root.render(createElement(ChatPanel)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

beforeEach(() => {
  api.get.mockReset(); api.post.mockReset();
  door = { market: null, ways: [], been: null };
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as Session, browsingSession: null });
  useCombatStore.setState({ status: null, statusFor: null });
  box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
});
afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); });

describe('the entrance in the newest message', () => {
  it('shows every way in, sends the one taken, and says that the character is in', async () => {
    door.ways = [{ by: 'contact', id: 'n1', name: 'Mira' }, { by: 'invitation', id: 'i1', name: 'Night Market invitation' }];
    await open(says(GM, fence(',"password":true')));
    expect(box.textContent).toContain('Night Market: Old pier. Run by Rook, open for 6 hours.');
    expect(box.textContent).not.toContain('NIGHT_MARKET');
    expect([button('Give the password'), button('Hand over: Night Market invitation')].map((b) => b.length)).toEqual([1, 1]);
    api.post.mockImplementation(async () => { door = { ...door, market: { id: 'm' }, been: GM }; return {}; });
    await act(async () => { button('Mira vouches for you')[0].click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/night-market', { campaign_id: A, message_id: GM, by: 'contact', id: 'n1' });
    expect(box.textContent).toContain('You are in.');
    expect(button('Give the password')).toHaveLength(0);
  });

  it('nobody to vouch, no invitation and no password: says so', async () => {
    await open(says(GM, fence()));
    expect(box.textContent).toContain(NIGHT_MARKET_ERRORS.NO_WAY_IN);
  });

  it('shows a refusal, and an older message offers nothing', async () => {
    await open(says(GM, fence(',"password":true')), says(GM2, fence(',"password":true')));
    expect(button('Give the password')).toHaveLength(1);
    api.post.mockRejectedValue(new ApiError(409, NIGHT_MARKET_ERRORS.NO_TABLES));
    await act(async () => { button('Give the password')[0].click(); });
    expect(box.querySelector('[role="alert"]')!.textContent).toBe(NIGHT_MARKET_ERRORS.NO_TABLES);
  });
});
