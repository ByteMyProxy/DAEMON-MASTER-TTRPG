// @vitest-environment jsdom
// #557: the Humanity Loss button of the GM's newest message and the notice in the chat, through the real ChatPanel. Invented data.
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
import { useCombatStore } from '@/state/combatStore';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import type { Campaign } from '@shared/types/campaign';
import type { Session } from '@shared/types/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const FENCE = '<!--HUMANITY_LOSS\n{"event":"[EXAMPLE] Trauma 2"}\nHUMANITY_LOSS-->';
const GM = '11111111-1111-4111-8111-111111111111';
const GM2 = '22222222-2222-4222-8222-222222222222';
const says = (id: string, content: string, role = 'assistant') => ({ id, campaign_id: A, session_id: SESSION, role, content, created_at: '2026-01-01T00:00:00Z' });

let container: HTMLElement;
let root: Root;
let status: Record<string, unknown>;
const rollButton = () => [...container.querySelectorAll('button')].filter((b) => b.textContent!.includes('Roll Humanity Loss'));
const open = async (...messages: ReturnType<typeof says>[]) => {
  api.get.mockImplementation(async (url: string) => (url.includes(`session_id=${SESSION}`) ? { messages }
    : url === `/api/game/combat-status/${A}` ? status : {}));
  useChatStore.setState({ messages: messages as never, isStreaming: false, streamingContent: '', error: null, lastCommittedId: null });
  await act(async () => { root.render(createElement(ChatPanel)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  status = { gm_controlled: false, trauma_message_id: null };
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as Session, browsingSession: null });
  useCharacterStore.setState({ activeCharacter: null, campaignId: null, campaignCharacterId: null });
  useCombatStore.setState({ status: null, statusFor: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe('the Humanity Loss button', () => {
  it('is there after a reload, posts the message only, and shows what the dice took', async () => {
    await open(says('p', 'hi', 'player'), says(GM, `It hurts. ${FENCE}`));
    expect(container.textContent).toContain('It hurts.');
    expect(container.textContent).not.toContain('HUMANITY_LOSS');
    expect(rollButton().map((b) => b.textContent)).toEqual(['Roll Humanity Loss: [EXAMPLE] Trauma 2']);
    api.post.mockResolvedValue({ character_id: 'c', event: '[EXAMPLE] Trauma 2', dice: [3, 5], rolled: 8, before: 30, after: 22, gm_controlled: false });
    status = { gm_controlled: false, trauma_message_id: GM };
    await act(async () => { rollButton()[0].click(); });
    expect(api.post.mock.calls).toEqual([['/api/game/humanity-loss', { campaign_id: A, message_id: GM }]]);
    expect(container.textContent).toContain('rolled 3 + 5 = 8. Humanity 30 -> 22.');
    expect(rollButton()).toEqual([]);
    status = { gm_controlled: false, trauma_message_id: null }; // a snapshot from before it was restored
    await act(async () => { await useCombatStore.getState().fetchStatus(A); });
    expect(container.textContent).not.toContain('rolled 3 + 5');
    expect(rollButton()).toHaveLength(1);
  });
  it('another character of the campaign: who plays it is read again', async () => {
    status = { gm_controlled: true, trauma_message_id: null, inventory_character_id: 'old' };
    await open(says(GM, 'x'));
    expect(container.textContent).toContain(CONTROL_ERRORS.GM);
    status = { gm_controlled: false, trauma_message_id: null, inventory_character_id: 'new' };
    await act(async () => { useCharacterStore.setState({ campaignId: A, campaignCharacterId: 'new' }); });
    expect(container.textContent).not.toContain(CONTROL_ERRORS.GM);
  });
  it('only the newest message of the GM has one, and not a second time', async () => {
    await open(says(GM, `One. ${FENCE}`), says(GM2, `Two. ${FENCE}`));
    expect(rollButton()).toHaveLength(1);
    await open(says(GM, `One. ${FENCE}`), says('p', 'next', 'player'));
    expect(rollButton()).toEqual([]);
    status = { gm_controlled: false, trauma_message_id: GM };
    await act(async () => { await useCombatStore.getState().fetchStatus(A); });
    await open(says(GM, `One. ${FENCE}`));
    expect(rollButton()).toEqual([]);
    expect(container.textContent).toContain('Humanity Loss taken');
  });
  it('not in an old session, not while the GM writes, not in a message of the player; the text never shows', async () => {
    useSessionStore.setState({ browsingSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as Session });
    await open(says(GM, `One. ${FENCE}`));
    expect(rollButton()).toEqual([]);
    act(() => { useSessionStore.setState({ browsingSession: null }); });
    expect(rollButton()).toHaveLength(1);
    act(() => { useChatStore.setState({ isStreaming: true, streamingContent: `More. ${FENCE}` }); });
    expect(rollButton()).toEqual([]);
    expect(container.textContent).not.toContain('HUMANITY_LOSS');
    act(() => { useChatStore.setState({ isStreaming: false, messages: [says('p', FENCE, 'player')] as never }); });
    expect(rollButton()).toEqual([]);
  });
  it('a refusal is shown and leaves the button; a message of the fence alone is no "action processed"', async () => {
    await open(says(GM, FENCE));
    expect(container.textContent).not.toContain('[action processed]');
    api.post.mockRejectedValue(new ApiError(409, '[EXAMPLE] refused'));
    await act(async () => { rollButton()[0].click(); });
    expect(container.textContent).toContain('[EXAMPLE] refused');
    expect(rollButton()).toHaveLength(1);
  });
  it('says when the GM plays the character', async () => {
    status = { gm_controlled: true, trauma_message_id: null };
    await open(says(GM, 'x'));
    expect(container.textContent).toContain(CONTROL_ERRORS.GM);
  });
});

describe('a Turn that was undone (#789)', () => {
  it('stays readable without its buttons, and the message before it is the newest again', async () => {
    await open(
      says(GM, `One. ${FENCE}`),
      { ...says('p', 'I shoot', 'player'), metadata: { undone: true } } as never,
      { ...says(GM2, `Two. ${FENCE} <!--ROLL_REQUEST\n{"label":"[EXAMPLE] Check","stat":"REF","dice":"1d10"}\nROLL_REQUEST-->`), metadata: { undone: true } } as never,
      { ...says('n', 'The Turn of [EXAMPLE] V was taken back.'), metadata: { undo: true } } as never,
    );
    expect(container.textContent).toContain('Two.');
    expect(container.textContent!.match(/Turn undone/g)).toHaveLength(2);
    expect(container.textContent).toContain('was taken back.');
    expect(container.textContent).not.toContain('Roll Now');
    expect(rollButton()).toHaveLength(1);
  });
});
