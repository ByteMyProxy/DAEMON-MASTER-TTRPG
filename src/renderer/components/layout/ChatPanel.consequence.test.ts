// @vitest-environment jsdom
// #849: the player sees nothing of what the GM plans, through the real ChatPanel. Invented [EXAMPLE] data.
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
import type { Campaign } from '@shared/types/campaign';
import type { Session } from '@shared/types/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const plan = { name: 'XNAME', text: 'XONE --> XTWO', in_days: 3 };
const body = `Rain falls.\n\n<!--CONSEQUENCE\n${JSON.stringify(plan)}\n`;
const whole = `${body}CONSEQUENCE-->`;
const says = (id: string, content: string) => ({ id, campaign_id: A, session_id: SESSION, role: 'assistant', content, created_at: '2026-01-01T00:00:00Z' });

let box: HTMLElement; let root: Root; let n = 0;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const show = async (state: object, history: object[] = []) => {
  api.get.mockImplementation(async (url: string) => (url.includes(`session_id=${SESSION}`) ? { messages: history } : {}));
  useChatStore.setState({ messages: history as never, isStreaming: false, streamingContent: '', error: null, lastCommittedId: null });
  await act(async () => { root.render(createElement(ChatPanel)); });
  await settle();
  await act(async () => { useChatStore.setState(state as never); });
  await settle();
};

beforeEach(() => {
  api.get.mockReset(); api.post.mockReset().mockResolvedValue({ ok: true });
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as Session, browsingSession: null });
  box = document.body.appendChild(document.createElement('div')); root = createRoot(box);
});
afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); vi.restoreAllMocks(); });

describe('a plan of the GM', () => {
  it('never shows while the answer is written, whatever has arrived of it', async () => {
    await show({ isStreaming: true, streamingContent: 'Rain falls.' });
    expect(box.textContent).toContain('Rain falls.');
    for (let i = 'Rain falls.'.length; i <= whole.length; i++) {
      await act(async () => { useChatStore.setState({ streamingContent: whole.slice(0, i) }); });
      expect(box.textContent, whole.slice(0, i)).toContain('Rain falls.');
      expect(box.textContent, whole.slice(0, i)).not.toMatch(/X|CONSEQ|<!|-->/);
    }
  });

  it.each([['closed', whole], ['never closed', body], ['opened with a space', whole.replace('<!--', '<!-- ')]])('never shows in the finished message (%s)', async (_what, content) => {
    await show({}, [says('m-read', content)]);
    expect(box.textContent).toContain('Rain falls.');
    expect(box.textContent).not.toMatch(/XNAME|XONE|XTWO|CONSEQ/);
    expect(api.post).not.toHaveBeenCalled(); // read from the history: nothing is planned again
  });

  it('is sent, and a refusal says nothing, neither to the player nor in the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.post.mockRejectedValue(new ApiError(409, 'Too many planned consequences'));
    const id = `m-new-${n++}`;
    await show({ messages: [says(id, whole)], lastCommittedId: id });
    await vi.waitFor(() => expect(api.post).toHaveBeenCalledWith(`/api/consequences/${A}`, plan));
    await settle();
    expect(box.textContent).not.toMatch(/XNAME|XONE|XTWO|planned consequence/i);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/XNAME|XONE/);
  });
});
