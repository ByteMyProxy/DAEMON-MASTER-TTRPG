// @vitest-environment jsdom
// #504: Charismatic Impact in the windows: the fences, the block of a roll, the Dice Tray, Roll Now and the fan mark. Invented [EXAMPLE] data.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { serializePlayerRoll } from '@/lib/diceClient';
import { playerRollFromServer } from '@/lib/diceTrayRoll';
import { parseAllNpcMentionFences, parseAllNpcUpdateFences, parsePlayerRollFence, parseRollRequestFence } from '@/lib/mechanicsDispatcher';
import { NpcDetailHeader } from '@/components/npc/NpcDetailHeader';
import { useCampaignStore } from '@/state/campaignStore';
import { useChatStore } from '@/state/chatStore';
import { useCombatStore } from '@/state/combatStore';
import { useDiceStore } from '@/state/diceStore';
import { useNpcStore } from '@/state/npcStore';
import { useSessionStore } from '@/state/sessionStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ROLE_ABILITIES } from '@shared/data/__fixtures__/syntheticCatalog';
import { IMPACT_ERRORS } from '@shared/rules/charismaticImpact';
import type { NpcRow } from '@shared/types/npc';
import { ChatPanel } from './ChatPanel';
import { DiceTrayPanel } from './DiceTrayPanel';
import { WindowContext } from './WindowFrame';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ADA = '11111111-1111-4111-8111-111111111111';
const BO = '22222222-2222-4222-8222-222222222222';
const WIN = { act: 'win', audience: 'single' } as const;
const npc = (id: string, name: string, over: object = {}) => ({ id, campaign_id: A, name, organization: null, position: null, role: null, relationship: 'neutral', attitude_score: 0, tags: null, plot_hooks: null, last_interaction: null, stats: null, skills: null, pinned: false, fan: false, ...over }) as unknown as NpcRow;
const answer = (impact?: object, over: object = {}) => ({ d10Roll: 9, total: 13, critical: false, fumble: false, success: true, stat: 0, skill: 4, modifier: 0, applied_modifiers: [], impact, ...over });

describe('fences and blocks', () => {
  const request = (body: object) => parseRollRequestFence(`x\n<!--ROLL_REQUEST\n${JSON.stringify({ label: '[EXAMPLE] Gig', dice: '1d10', ...body })}\nROLL_REQUEST-->`)!;
  it('a request says what the check is for, with this ability only', () => {
    expect(request({ skill: 'Charismatic Impact', impact: { ...WIN, npc: 'Ada' } }).impact).toEqual({ ...WIN, npc: 'Ada' });
    expect(request({ skill: 'charismatic impact', impact: { act: 'charm', audience: 'single' } })).not.toHaveProperty('impact');
    for (const skill of ['Credibility', 'Persuasion', undefined]) expect(request({ skill, impact: WIN })).not.toHaveProperty('impact');
  });
  it('a fan is true or false, anything else is left out', () => {
    const mention = (b: object) => parseAllNpcMentionFences(`<!--NPC_MENTION\n${JSON.stringify(b)}\nNPC_MENTION-->`)[0];
    const update = (b: object) => parseAllNpcUpdateFences(`<!--NPC_UPDATE\n${JSON.stringify(b)}\nNPC_UPDATE-->`);
    expect([mention({ name: 'Ada', fan: true }), mention({ name: 'Ada', fan: 'yes' })]).toEqual([{ name: 'Ada', fan: true }, { name: 'Ada' }]);
    expect([update({ name: 'Ada', fan: false }), update({ name: 'Ada', fan: 1 })]).toEqual([[{ name: 'Ada', fan: false }], []]);
  });
  it('the block has the DV the server used, never the one that was sent, and survives the chat', () => {
    const { block } = playerRollFromServer(answer({ ...WIN, dv: 16, npc: { id: BO, name: 'Bo', fan: false, dislikes: true } }, { success: false }) as never, 'Charismatic Impact: win over one person', 9, 7);
    expect(block).toMatchObject({ dv: 16, hit: false, skill: 4, impact: { ...WIN, npc_id: BO, dislikes: true } });
    expect(parsePlayerRollFence(serializePlayerRoll(block))).toMatchObject({ dv: 16, hit: false, impact: { ...WIN, npc_id: BO, dislikes: true } });
    const forged = parsePlayerRollFence(serializePlayerRoll({ ...block, impact: { act: 'rob', audience: 'single' } as never }))!;
    expect(forged).not.toHaveProperty('impact');
  });
});

describe('windows', () => {
  let host: HTMLElement; let root: Root;
  const show = async (el: ReactElement) => { await act(async () => { root.render(el); }); };
  const select = (label: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  const pick = (el: HTMLSelectElement, value: string) => act(async () => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); });
  const texts = (el: HTMLSelectElement) => [...el.options].map((o) => o.textContent);
  let character: object;

  beforeEach(() => {
    character = { role: 'Rockerboy', role_ability_rank: 4, stats: {}, skills: [] };
    api.post.mockReset();
    api.get.mockReset().mockImplementation(async (url: string) => (url === `/api/game/character/${A}` ? { character, campaign_character_id: 'c-1' } : url.endsWith('/npcs') ? useNpcStore.getState().npcs : { items: [], messages: [] }));
    setCatalogSnapshot({ 'role-abilities': SYN_ROLE_ABILITIES } as never);
    useCampaignStore.setState({ activeCampaign: { id: A } as never });
    useNpcStore.setState({ npcs: [npc(ADA, '[EXAMPLE] Ada', { fan: true }), npc(BO, '[EXAMPLE] Bo', { relationship: 'hostile' })] });
    useCombatStore.setState({ encounter: null });
    useDiceStore.setState({ sessionHistory: [], pendingRoll: null });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); setCatalogSnapshot({} as never); useCombatStore.setState({ encounter: null }); useNpcStore.setState({ npcs: [] }); });

  async function tray() {
    await show(createElement(DiceTrayPanel));
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const skills = [...host.querySelectorAll('select')].find((s) => s.textContent!.includes('Charismatic Impact'))!;
    await pick(skills, [...skills.options].find((o) => o.textContent!.includes('Charismatic Impact'))!.value);
    return () => [...host.querySelectorAll('button')].filter((b) => /roll/i.test(b.textContent!)).at(-1)!;
  }

  it('the Dice Tray asks who it is aimed at, and the DV is the book\'s', async () => {
    const roll = await tray();
    expect(texts(select('Audience')).map((t) => /DV \d+/.exec(t!)?.[0])).toEqual(['DV 7', 'DV 11', 'DV 16']);
    expect(host.querySelector('input[placeholder*="DV"]')).toBeNull();
    expect(texts(select('Who'))).toEqual(['Somebody who is not on the list', '[EXAMPLE] Bo']);
    await pick(select('Who'), BO);
    expect(host.textContent).toContain('[EXAMPLE] Bo dislikes the character');
    await pick(select('What for'), 'favor'); // somebody else can be asked now
    expect([select('Who').value, ...texts(select('Who'))]).toEqual(['', 'A fan who is not on the list', '[EXAMPLE] Ada']);
    await pick(select('Who'), ADA);
    api.post.mockResolvedValue(answer({ act: 'favor', audience: 'single', dv: 7, npc: { id: ADA, name: '[EXAMPLE] Ada', fan: true } }));
    await act(async () => { roll().click(); });
    expect(api.post).toHaveBeenCalledWith('/api/game/roll', { role_ability: true, role: 'Rockerboy', campaign_id: A, impact: { act: 'favor', audience: 'single', npc_id: ADA } });
    expect(useDiceStore.getState().sessionHistory.at(-1)).toMatchObject({ dv: 7, hit: true, skill: 4, impact: { act: 'favor' } });
    await pick(select('Audience'), 'huge');
    expect(select('Who')).toBeNull();
  });

  it('whoever is won is a fan on screen at once', async () => {
    useNpcStore.setState({ npcs: [npc(BO, '[EXAMPLE] Bo')] });
    const roll = await tray();
    await pick(select('Who'), BO);
    api.post.mockResolvedValue(answer({ ...WIN, dv: 7, npc: { id: BO, name: '[EXAMPLE] Bo', fan: true } }));
    await act(async () => { roll().click(); });
    expect(useNpcStore.getState().npcs[0].fan).toBe(true);
    expect(host.textContent).toContain('They are fans now.');
    // Bo is not on the list any more, so the next check is not about Bo
    expect(select('Who').value).toBe('');
    await act(async () => { roll().click(); });
    expect(api.post.mock.calls.map(([, body]) => (body as { impact: object }).impact)).toEqual([{ ...WIN, npc_id: BO }, WIN]);
  });

  it('nobody of another campaign is meant after a switch', async () => {
    const roll = await tray();
    await pick(select('Who'), BO);
    await act(async () => { useNpcStore.setState({ npcs: [npc(ADA, '[EXAMPLE] Cy')] }); });
    api.post.mockResolvedValue(answer({ ...WIN, dv: 7 }));
    await act(async () => { roll().click(); });
    expect(api.post.mock.calls[0][1]).toMatchObject({ impact: WIN });
    expect(api.post.mock.calls[0][1].impact).not.toHaveProperty('npc_id');
  });

  it('in a fight the button is off and says why', async () => {
    const roll = await tray();
    expect(roll().disabled).toBe(false);
    await act(async () => { useCombatStore.setState({ encounter: { id: 'e', combatants: [] } as never }); });
    expect([roll().disabled, host.textContent!.includes(IMPACT_ERRORS.IN_FIGHT)]).toEqual([true, true]);
  });

  it('Roll Now shows the DV of the book, not the GM\'s, and sends what the check is for', async () => {
    const content = `<!--ROLL_REQUEST\n${JSON.stringify({ label: '[EXAMPLE] Gig', dice: '1d10', skill: 'Charismatic Impact', dv: 25, impact: { ...WIN, npc: '[EXAMPLE] Bo' } })}\nROLL_REQUEST-->`;
    const message = { id: 'gm-1', campaign_id: A, session_id: SESSION, role: 'assistant', content, created_at: '2026-01-01T00:00:00Z' };
    const before = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (url: string) => (url.includes(`session_id=${SESSION}`) ? { messages: [message] } : before(url)));
    useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as never, browsingSession: null });
    useChatStore.setState({ messages: [message] as never, isStreaming: false, streamingContent: '', error: null });
    await show(createElement(ChatPanel));
    expect(host.textContent).toContain('[EXAMPLE] Bo');
    expect(host.textContent).toMatch(/DV\s*7/);
    expect(host.textContent).not.toMatch(/DV\s*25/);
    api.post.mockResolvedValue(answer({ ...WIN, dv: 7, npc: { id: BO, name: '[EXAMPLE] Bo', fan: false, dislikes: true } }, { success: false }));
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent!.includes('Roll Now'))!.click(); });
    expect(api.post.mock.calls.find(([url]) => url === '/api/game/roll')?.[1]).toMatchObject({ role_ability: true, role: 'Rockerboy', campaign_id: A, impact: { ...WIN, npc: '[EXAMPLE] Bo' } });
    expect(useDiceStore.getState().pendingRoll).toMatchObject({ dv: 7, hit: false, impact: { ...WIN, npc_id: BO, dislikes: true } });
  });

  it('the fan mark of an NPC is there for a Rockerboy, and for whoever is a fan already', async () => {
    const onUpdate = vi.fn(async () => {});
    const box = () => [...host.querySelectorAll('label')].find((l) => l.textContent!.includes('A fan of the character'))?.querySelector('input');
    const header = (who: NpcRow) => show(createElement(WindowContext.Provider, { value: { windowId: 'w', pushHistory: () => {}, navigateHistory: () => {} } as never },
      createElement(NpcDetailHeader, { key: who.id, npc: who, campaignId: A, onUpdate, onDelete: () => {} })));
    await header(npc(BO, '[EXAMPLE] Bo'));
    expect(box()!.checked).toBe(false);
    await act(async () => { box()!.click(); });
    expect(onUpdate).toHaveBeenCalledWith({ fan: true });
    character = { role: 'Solo', role_ability_rank: 4, stats: {}, skills: [] };
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await header(npc(BO, '[EXAMPLE] Bo'));
    expect(box()).toBeUndefined();
    await header(npc(ADA, '[EXAMPLE] Ada', { fan: true }));
    expect(box()!.checked).toBe(true);
  });
});
