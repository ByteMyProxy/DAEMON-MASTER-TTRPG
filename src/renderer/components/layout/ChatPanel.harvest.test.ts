// @vitest-environment jsdom
// #558: the cyberware of the body in the GM's newest message, through the real ChatPanel. Invented [EXAMPLE] data.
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
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_MEDICAL } from '@shared/data/__fixtures__/syntheticCatalog';
import { HARVEST_ERRORS } from '@shared/rules/harvest';
import type { Campaign } from '@shared/types/campaign';
import type { Session } from '@shared/types/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const FENCE = '<!--HARVEST\n{"cyberware":[{"name":"Skin Lamp"},{"name":"Cyberarm","quick_change":true},{"name":"Unheard Of"}]}\nHARVEST-->';
const cw = (name: string, more: object = {}) => ({ name, type: 'fashionware', cost: 100, install: 'clinic', humanity_loss: '0', availability: 'premium', description: '[EXAMPLE] Invented.', ...more });
const GM = '11111111-1111-4111-8111-111111111111';
const GM2 = '22222222-2222-4222-8222-222222222222';
const says = (id: string, content: string, role = 'assistant') => ({ id, campaign_id: A, session_id: SESSION, role, content, created_at: '2026-01-01T00:00:00Z' });

let container: HTMLElement;
let root: Root;
let status: Record<string, unknown>;
const button = (label: string) => [...container.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? b.textContent) === label);
const press = (label: string) => act(async () => { button(label)[0].click(); });
const input = (label: string, value: string) => act(async () => {
  const el = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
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
  status = { gm_controlled: false, trauma_message_id: null, harvest: null };
  setCatalogSnapshot({ cyberware: [cw('Skin Lamp'), cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm' })], 'medical-services': SYN_MEDICAL } as never);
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
  setCatalogSnapshot({});
});

describe('the body in the newest message', () => {
  it('a surgeon takes a piece out; what was taken is marked, and a restore offers it again', async () => {
    await open(says(GM, `He is dead. ${FENCE}`));
    expect(container.textContent).toContain('He is dead.');
    expect(container.textContent).not.toContain('HARVEST');
    expect(container.textContent).toContain(HARVEST_ERRORS.UNKNOWN);
    await press('Take Skin Lamp');
    expect(container.textContent).toContain('over DV12, a failure destroys the cyberware. 4 hours pass.');
    expect(button('Operate')[0].disabled).toBe(true);
    await input("Surgeon's TECH", '5');
    await input("Surgeon's Surgery level", '4');
    api.post.mockResolvedValue({ character_id: 'c', cyberware: 'Skin Lamp', check: { total: 11, dv: 12 }, success: false, hours: 2 });
    status = { gm_controlled: false, trauma_message_id: null, harvest: { message_id: GM, taken: [{ index: 0, success: false }] } };
    await press('Operate');
    expect(api.post.mock.calls).toEqual([['/api/game/harvest', { campaign_id: A, message_id: GM, index: 0, by: 'medtech', tech: 5, skill_level: 4 }]]);
    expect(container.textContent).toContain('rolled 11 against DV12. Skin Lamp was destroyed on the way out. 2 hours passed.');
    expect(button('Take Skin Lamp')).toEqual([]);
    expect(button('Take Cyberarm')).toHaveLength(1);
    status = { ...status, harvest: null };
    await act(async () => { await useCombatStore.getState().fetchStatus(A); });
    expect(container.textContent).not.toContain('was destroyed');
    expect(button('Take Skin Lamp')).toHaveLength(1);
  });
  it('an arm on a Quick Change Mount comes off with an Action, and a refusal is shown', async () => {
    await open(says(GM, FENCE));
    expect(container.textContent).not.toContain('[action processed]');
    api.post.mockRejectedValueOnce(new ApiError(409, '[EXAMPLE] refused'));
    await press('Take Cyberarm');
    expect(api.post).toHaveBeenCalledWith('/api/game/harvest', { campaign_id: A, message_id: GM, index: 1 });
    expect(container.textContent).toContain('[EXAMPLE] refused');
    expect(button('Take Cyberarm')[0].disabled).toBe(false);
  });
  it('an offer of a sale alone is no action that was processed (#621)', async () => {
    await open(says(GM, '<!--SALE\n{"item":"Skin Lamp","fixer":"Rook","route":"direct","cut":20}\nSALE-->'));
    expect(container.textContent).not.toContain('[action processed]');
  });
  it('an older message only says what was taken; the GM playing the character stops it', async () => {
    status = { ...status, harvest: { message_id: GM, taken: [{ index: 1, success: true }] } };
    await open(says(GM, FENCE), says(GM2, 'On we go.'));
    expect(container.textContent).toContain('Taken');
    expect(button('Take Skin Lamp')).toEqual([]);
    status = { gm_controlled: true, trauma_message_id: null, harvest: null };
    await act(async () => { await useCombatStore.getState().fetchStatus(A); });
    expect(container.textContent).not.toContain('Cyberware in the body');
    await open(says(GM, FENCE));
    expect(button('Take Cyberarm')[0].disabled).toBe(true);
  });
  it('the text never shows while the GM writes, and a player cannot make one', async () => {
    await open(says('p', FENCE, 'player'));
    expect(container.textContent).not.toContain('Cyberware in the body');
    act(() => { useChatStore.setState({ isStreaming: true, messages: [], streamingContent: `More. ${FENCE}` }); });
    expect(container.textContent).not.toContain('HARVEST');
  });
});
