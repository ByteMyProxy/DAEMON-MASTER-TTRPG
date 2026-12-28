// @vitest-environment jsdom
// #812: what the windows show after a snapshot was restored. Invented [EXAMPLE] data, a stubbed server.
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});
import { ApiError, apiClient } from '@/lib/api';
import { readRestored } from '@/lib/readAgain';
import { readLog } from '@/lib/combatLog';
import { GeneralJournalTab } from '@/components/journal/GeneralJournalTab';
import { SnapshotManager } from '@/components/dashboard/SnapshotManager';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useChatStore } from '@/state/chatStore';
import { useCombatStore } from '@/state/combatStore';
import { useEnemyTurnStore } from '@/state/enemyTurnStore';
import { useNpcStore } from '@/state/npcStore';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { useContentKey, useRestoreRevisionStore } from '@/state/restoreRevisionStore';
import { useSessionStore } from '@/state/sessionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const get = vi.mocked(apiClient.get);
const post = vi.mocked(apiClient.post);
const [K, OTHER] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const fight = (id: string) => ({ id, campaign_id: K, round: 1, active_combatant_id: 'c1', turn_version: 3, combatants: [{ id: 'c1', kind: 'player', name: '[EXAMPLE] V' }] });
let encounter: unknown;
let campaign: string;
let box: HTMLElement;
let root: Root;

const answer = async (url: string): Promise<unknown> => {
  if (url === '/api/campaigns/active/current') return { id: campaign };
  if (url === `/api/sessions/active/${K}`) return { id: 's-then', campaign_id: K, started_at: '2026-01-01T00:00:00Z' };
  if (url === `/api/game/encounter/${K}`) return { encounter };
  if (url === `/api/game/character/${K}`) return { character: { name: '[EXAMPLE] V' }, campaign_character_id: 'c-then' };
  if (url.includes('combat-status')) return { inventory_character_id: 'c-then' };
  if (url.includes('/messages') || url.includes('/chat/')) return { messages: [] };
  throw new Error('down');
};
const show = async (el: ReactElement) => { await act(async () => { root.render(el); }); };
const button = (text: string) => [...document.querySelectorAll('button')].filter((b) => b.textContent === text).at(-1)!;

beforeEach(() => {
  localStorage.clear();
  campaign = K;
  encounter = null;
  get.mockReset().mockImplementation(answer as never);
  post.mockReset().mockResolvedValue({});
  useCampaignStore.setState({ activeCampaign: { id: K } as never });
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(async () => { await act(async () => { root.unmount(); }); box.remove(); });

it('everything the campaign shows is read again, also a character and a session that were not there', async () => {
  useCharacterStore.setState({ campaignId: K, activeCharacter: null });
  useSessionStore.setState({ browsingSession: { id: 's-gone' } as never, currentSession: { id: 's-gone', campaign_id: K } as never });
  const people = vi.fn(async () => undefined);
  const { fetch } = useNpcStore.getState();
  useNpcStore.setState({ fetch: people });
  await act(async () => { await readRestored(K); });
  useNpcStore.setState({ fetch });
  expect(people).toHaveBeenCalledWith(K);
  const urls = get.mock.calls.map(([url]) => url);
  for (const part of ['/api/campaigns/active/current', `/api/sessions/active/${K}`, `/api/sessions/${K}/history`, `/api/game/encounter/${K}`, 'combat-status', `/api/netrunning/`, '/ip/history', '/ip/moments', 'reputation']) {
    expect(urls.some((u) => u.includes(part)), part).toBe(true);
  }
  expect(useSessionStore.getState()).toMatchObject({ browsingSession: null, currentSession: { id: 's-then' } });
  expect(useCharacterStore.getState().activeCharacter).toEqual({ name: '[EXAMPLE] V' });
});

it('with a snapshot from before the character nobody\'s HP stay on screen', async () => {
  useCombatStore.setState({ status: { inventory_character_id: 'gone' } as never, statusFor: K });
  get.mockImplementation((async (url: string) => { if (url.includes('combat-status')) throw new ApiError(400, 'No character'); return answer(url); }) as never);
  await act(async () => { await readRestored(K); });
  expect(useCombatStore.getState().status).toBeNull();
});

it('an enemy\'s Turn that is open again is told again', async () => {
  const at = (step: string) => ({ ...fight('f-then'), enemy_turn: { id: 't1', by: 'c1', intent: { act: 'other', line: '[EXAMPLE]' }, step, shot: 1, shots: [], reactions: {} } });
  const board = useCombatStore.getState();
  board.applyEncounter(at('story') as never);
  post.mockResolvedValue({ encounter: at('told') });
  await act(async () => { await useEnemyTurnStore.getState().story(K); });
  encounter = at('story');
  await act(async () => { await readRestored(K); });
  await act(async () => { await useEnemyTurnStore.getState().story(K); });
  expect(post.mock.calls.filter(([url]) => url.endsWith('/enemy-turn/story'))).toHaveLength(2);
});

it('what was typed in the journal just before the restore is not saved over it', async () => {
  vi.useFakeTimers();
  try {
    get.mockImplementation((async (url: string) => (url.endsWith('/journal') ? { pages: { Notes: 'then' } } : answer(url))) as never);
    await show(createElement(GeneralJournalTab, { campaignId: K }));
    const area = box.querySelector('textarea')!;
    const type = async (text: string) => { await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
      area.dispatchEvent(new Event('input', { bubbles: true }));
    }); };
    const saved = vi.mocked(apiClient.patch).mockReset().mockResolvedValue({});
    await type('a');
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(saved).toHaveBeenCalledTimes(1);
    await type('b');
    await act(async () => { await readRestored(K); vi.advanceTimersByTime(600); });
    expect(saved).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('the log of the fight begins anew: it can hold what came after the snapshot', async () => {
  const board = useCombatStore.getState();
  board.applyEncounter(fight('f-then') as never);
  board.addLogEntry('[EXAMPLE] later');
  board.applyEncounter(fight('f-new') as never);
  board.addLogEntry('[EXAMPLE] in the new one');
  encounter = fight('f-then');
  await act(async () => { await readRestored(K); });
  expect(useCombatStore.getState().combatLog.map((l) => l.text)).toEqual(['A snapshot was restored.']);
  expect(readLog('f-then').map((l) => l.text)).toEqual(['A snapshot was restored.']);
  expect(readLog('f-new')).toEqual([]);
});

it('an answer for a campaign the player has left changes nothing', async () => {
  campaign = OTHER;
  const history = vi.fn();
  const { loadHistory } = useChatStore.getState();
  useChatStore.setState({ loadHistory: history });
  useCampaignStore.setState({ activeCampaign: { id: OTHER } as never });
  usePlayerIpStore.setState({ awardedSessions: ['s-other'] });
  const clearLog = vi.spyOn(useCombatStore.getState(), 'forgetLog');
  const revision = useRestoreRevisionStore.getState().revision;
  await act(async () => { await readRestored(K); });
  useChatStore.setState({ loadHistory });
  expect(history).not.toHaveBeenCalled();
  expect(clearLog).not.toHaveBeenCalled();
  expect(usePlayerIpStore.getState().awardedSessions).toEqual(['s-other']);
  expect(useRestoreRevisionStore.getState().revision).toBe(revision);
});

it('windows that read the campaign on their own begin anew, the others keep what was typed', async () => {
  const Keys = () => createElement('p', null, `${useContentKey('journal')} ${useContentKey('npc')} ${useContentKey('sourcebooks')} ${useContentKey('character')}`);
  await show(createElement(Keys));
  const before = box.textContent!.split(' ');
  await act(async () => { await readRestored(K); });
  const after = box.textContent!.split(' ');
  expect(after.map((k, i) => k === before[i])).toEqual([false, false, true, true]);
});

it('a refused restore or save says why', async () => {
  useSessionStore.setState({ snapshots: [{ id: 'x', name: '[EXAMPLE] Save', created_at: '2026-01-01T00:00:00Z' }] as never, fetchSnapshots: vi.fn(async () => undefined) });
  await show(createElement(SnapshotManager));
  post.mockRejectedValueOnce(new ApiError(409, 'The GM is still writing. Wait for the answer, then try again.'));
  await act(async () => { button('Restore').click(); });
  expect(document.body.textContent).toContain('character, gear, sessions and chat, fight, NET Architectures, people and journal');
  get.mockClear();
  await act(async () => { button('Restore').click(); });
  expect(box.querySelector('[role=alert]')!.textContent).toContain('The GM is still writing');
  expect(get).not.toHaveBeenCalled();
});
