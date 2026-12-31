// @vitest-environment jsdom
// Epic #478 audit (run-1): GM fences dispatched by the real ChatPanel are bound to the stream that committed them and
// to the message's own campaign.
// - A failed stream after a mid-stream history browse dispatches nothing (the browsed session's last stored GM reply
//   is not the message the stream committed; `lastCommittedId`), and ids loaded by `loadHistory` never dispatch.
// - GM money (`character.money`, `inventory.balance`) goes to the message campaign's own character, resolved from
//   the server, never to the character the shared characterStore holds; nothing when that campaign has none.
// All network is an in-process fetch stub; ids and text are invented.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatPanel } from './ChatPanel';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { useChatStore } from '@/state/chatStore';
import { useCharacterStore } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { useIntelRevisionStore } from '@/state/intelRevisionStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useNpcStore } from '@/state/npcStore';
import { usePlaceStore } from '@/state/placeStore';
import { useStreetEncounterStore } from '@/state/streetEncounterStore';
import { useRestoreRevisionStore } from '@/state/restoreRevisionStore';
import type { Campaign } from '@shared/types/campaign';
import type { ChatMessage } from '@shared/types/chat';
import type { Session } from '@shared/types/session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const S_OLD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const S_NOW = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CHAR_A = '44444444-4444-4444-8444-444444444444';
const CHAR_B = '55555555-5555-4555-8555-555555555555';
// Fresh message ids per run: ChatPanel's dispatch-once Set is module scope and outlives a test.
let runNo = 0;
let OLD_GM = '';
let NEW_GM = '';
let [daysDone, rolledAfterDays] = [false, false];
let shown = ''; // what the last run left on screen

const fence = (body: unknown) => `<!--MECHANICS\n${JSON.stringify(body)}\nMECHANICS-->`;
const damageAndMoney = `[EXAMPLE] reply.\n${fence({ state_mutations: [{ field: 'combat.hp', delta: -7 }, { field: 'character.money', delta: 123 }] })}`;
const moneyOnly = `[EXAMPLE] You pay the fixer.\n${fence({ state_mutations: [{ field: 'character.money', delta: -900 }, { field: 'inventory.balance', delta: -100 }] })}`;

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const enc = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n`);

interface Stub {
  /** State-changing requests other than the chat POST itself. */
  writes: string[];
  release: () => void;
  released: boolean;
}

type ChatMode = 'http500' | 'sse-error' | 'success';

function stubFetch(mode: ChatMode, gmText: string, characters: Record<string, string | null>, campaign = A): Stub {
  const stub: Stub = { writes: [], release: () => { throw new Error('no chat request'); }, released: false };
  let moved = false;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const isChatPost = url.endsWith(`/api/chat/${campaign}/message`);
    if (method !== 'GET' && !isChatPost) stub.writes.push(`${method} ${url}`);
    for (const [owner, charId] of Object.entries(characters)) {
      if (url.endsWith(`/api/game/character/${owner}`)) {
        return json({ character: { name: '[EXAMPLE]' }, source_character_id: null, campaign_character_id: charId });
      }
    }
    if (url.includes(`session_id=${S_OLD}`)) {
      return json({ messages: [
        { id: 'p-old', campaign_id: A, session_id: S_OLD, role: 'player', content: 'x', created_at: '2026-01-01T00:00:00Z' },
        { id: OLD_GM, campaign_id: A, session_id: S_OLD, role: 'assistant', content: damageAndMoney, created_at: '2026-01-01T00:00:01Z' },
      ] });
    }
    if (url.includes(`session_id=${S_NOW}`)) {
      // after a successful stream, the reloaded current session holds the committed GM reply under the same id
      return json({ messages: mode === 'success' && stub.released
        ? [{ id: NEW_GM, campaign_id: A, session_id: S_NOW, role: 'assistant', content: gmText, created_at: '2026-01-02T00:00:01Z' }]
        : [] });
    }
    if (isChatPost) {
      if (mode === 'http500') {
        return new Promise<Response>((res) => { stub.release = () => res(json({ error: 'Internal error' }, 500)); });
      }
      let ctl!: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
      stub.release = () => {
        stub.released = true;
        if (mode === 'sse-error') {
          ctl.enqueue(enc({ type: 'error', message: 'x' }));
        } else {
          ctl.enqueue(enc({ type: 'chunk', text: gmText }));
          ctl.enqueue(enc({ type: 'done', messageId: NEW_GM }));
        }
        ctl.close();
      };
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (url.includes('/balance')) return json({ balance: 1000 });
    if (url.endsWith('/api/game/pass-time')) { await tick(30); daysDone = true; return json({}); }
    if (url.includes('/api/encounters/')) {
      if (method === 'POST') rolledAfterDays = daysDone;
      const encounter = { id: '0a1b2c3d', at: 'x', table: 'evening', rolls: [{ tens: 0, ones: 7, total: 7 }], from: 1, to: 9, title: '[EXAMPLE] Pier', text: '[EXAMPLE]', row_key: '00000000' };
      return json({ encounter, now: 'evening', people: null, ...(method === 'POST' ? { message: { id: `street-${runNo}`, campaign_id: campaign, session_id: S_NOW, role: 'assistant', content: 'Street encounter, evening\n1d100: 07\n1-9: [EXAMPLE] *Pier*', metadata: { encounter: true }, created_at: '2026-01-02T00:00:02Z' } } : {}) });
    }
    if (url.includes('/api/game/damage')) return json({});
    if (url.endsWith('/api/game/reputation')) return json({ replaced: false, previous: { base: 5 }, current: { base: 5, deed: '[EXAMPLE] old' } });
    if (url.endsWith('/api/game/place')) moved = true;
    if (method === 'POST' && url.endsWith('/intel')) return json({ id: 'i1' }, 201); // who it is about cannot be stored (404)
    if (/\/api\/game\/places?(\/|$)/.test(url)) return json({ current: moved ? '[EXAMPLE] Dock' : null, places: [{ name: '[EXAMPLE] Dock', threat_rating: 'Combat' }] });
    if (url.includes('/api/game/grant-items')) return json({ character_id: CHAR_A, results: [{ status: 'granted', name: '[EXAMPLE] Card', category: 'gear', quantity: 1, in_catalog: false }] }, 201);
    return json({}, 404);
  });
  return stub;
}

interface Scenario {
  /** Active campaign (default A). */
  campaign?: string;
  mode: ChatMode;
  gmText: string;
  browse: boolean;
  /** Campaign id -> its campaign character id (null = no character). */
  characters: Record<string, string | null>;
  /** Campaign whose character the shared characterStore holds (as CharacterPage leaves it). */
  storeHolds: string;
  /** After the stream: reload the current session's history (the committed reply comes back under its id). */
  reloadAfter?: boolean;
}

async function run(s: Scenario): Promise<string[]> {
  runNo += 1;
  OLD_GM = `old-gm-${runNo}`;
  NEW_GM = `new-gm-${runNo}`;
  const campaign = s.campaign ?? A;
  const stub = stubFetch(s.mode, s.gmText, s.characters, campaign);
  useChatStore.setState({ messages: [], isStreaming: false, streamingContent: '', error: null });
  useCampaignStore.setState({ activeCampaign: { id: campaign, name: '[EXAMPLE]' } as Campaign });
  useSessionStore.setState({
    currentSession: { id: S_NOW, campaign_id: campaign, started_at: '2026-01-02T00:00:00Z' } as Session,
    browsingSession: null,
  });
  useCharacterStore.setState({ campaignCharacterId: null, sourceCharacterId: null, activeCharacter: null });
  await useCharacterStore.getState().fetchCharacter(s.storeHolds);

  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(createElement(ChatPanel)); await tick(); });
  stub.writes.length = 0;

  let sent: Promise<void> = Promise.resolve();
  await act(async () => { sent = useChatStore.getState().sendMessage(campaign, S_NOW, 'turn', {}); await tick(); });
  if (s.browse) {
    await act(async () => {
      useSessionStore.getState().setBrowsingSession({ id: S_OLD, campaign_id: A, started_at: '2026-01-01T00:00:00Z' } as Session);
      await tick();
    });
    expect(useChatStore.getState().messages.at(-1)?.id).toBe(OLD_GM);
  }
  await act(async () => { stub.release(); await sent; await tick(80); });
  await act(async () => { await tick(80); });
  if (s.reloadAfter) {
    await act(async () => { await useChatStore.getState().loadHistory(A, S_NOW); await tick(80); });
  }
  shown = el.textContent ?? '';
  await act(async () => { root.unmount(); });
  el.remove();
  return stub.writes;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('ChatPanel GM dispatch is bound to the committing stream (epic #478 audit)', () => {
  for (const mode of ['http500', 'sse-error'] as const) {
    it(`a failed stream (${mode}) after browsing a past session sends no state-changing request`, async () => {
      const writes = await run({ mode, gmText: damageAndMoney, browse: true, characters: { [A]: CHAR_A }, storeHolds: A });
      expect(writes).toEqual([]);
    });
  }

  it('a successful stream dispatches its own reply once, and reloading that history does not re-apply it', async () => {
    const writes = await run({
      mode: 'success', gmText: damageAndMoney, browse: false, characters: { [A]: CHAR_A }, storeHolds: A, reloadAfter: true,
    });
    expect(writes.filter((w) => w.includes('/api/game/damage'))).toHaveLength(1);
    expect(writes.filter((w) => w === `PATCH /api/inventory/${CHAR_A}/balance`)).toHaveLength(1);
    expect(writes).toHaveLength(2);
  });
});

describe('ChatPanel GM money targets the message campaign character (epic #478 audit)', () => {
  it('with campaign B\'s character in characterStore, a campaign-A money mutation patches campaign A\'s character only', async () => {
    const writes = await run({
      mode: 'success', gmText: moneyOnly, browse: false, characters: { [A]: CHAR_A, [B]: CHAR_B }, storeHolds: B,
    });
    expect(useCharacterStore.getState().campaignCharacterId).toBe(CHAR_B);
    expect(writes).toEqual([`PATCH /api/inventory/${CHAR_A}/balance`, `PATCH /api/inventory/${CHAR_A}/balance`]);
  });

  it('drops the money mutation when the message campaign has no character', async () => {
    const writes = await run({
      mode: 'success', gmText: moneyOnly, browse: false, characters: { [A]: null, [B]: CHAR_B }, storeHolds: B,
    });
    expect(writes).toEqual([]);
  });
});

describe('ChatPanel GM items (#498)', () => {
  it.each([[CHAR_A, 1], [CHAR_B, 0], [null, 0]])('with the inventory of %s open, a granted item reads it again %i times', async (open, times) => {
    const fetchInventory = vi.fn().mockResolvedValue(undefined);
    const fetchStatus = vi.fn().mockResolvedValue(undefined);
    const old = { inventory: useInventoryStore.getState(), combat: useCombatStore.getState() };
    useInventoryStore.setState({ characterId: open, fetchInventory });
    useCombatStore.setState({ fetchStatus });
    const gmText = `[EXAMPLE] You palm it.\n${fence({ state_mutations: [{ field: 'inventory.add', value: '[EXAMPLE] Card', category: 'gear' }] })}`;
    const writes = await run({ mode: 'success', gmText, browse: false, characters: { [A]: CHAR_A, [B]: CHAR_B }, storeHolds: B });
    useInventoryStore.setState(old.inventory);
    useCombatStore.setState(old.combat);
    expect(writes).toEqual(['POST /api/game/grant-items']);
    expect(fetchInventory.mock.calls).toEqual(Array(times).fill([CHAR_A]));
    expect(fetchStatus).toHaveBeenCalledWith(A);
  });
});

describe('ChatPanel GM beats (#632)', () => {
  it('BEAT_ADVANCE moves the chart of the message\'s own session once, and is not shown', async () => {
    const writes = await run({ mode: 'success', gmText: '[EXAMPLE] Dawn breaks.\n<!--BEAT_ADVANCE\n{"to":2}\nBEAT_ADVANCE-->', browse: false, characters: { [A]: CHAR_A }, storeHolds: A, reloadAfter: true });
    expect(writes).toEqual([`PATCH /api/sessions/${S_NOW}/beat-chart`]);
    expect(shown).toContain('Dawn breaks.');
    expect(shown).not.toContain('BEAT_ADVANCE');
  });
});

describe('ChatPanel GM jobs (#24)', () => {
  const job = '0b2f7a52-7f6e-4d8a-9c57-3d1f6f1f0a01';
  const mission = (body: object) => `<!--MISSION\n${JSON.stringify(body)}\nMISSION-->`;
  it('MISSION fences go to the message\'s campaign, two at most, once and in order, and are not shown', async () => {
    const gmText = `[EXAMPLE] She talks.\n${mission({ job, told: [1] })}${mission({ job: 'x', told: [1] })}${mission({ job, done: [2] })}${mission({ job, done: [3] })}`;
    const writes = await run({ mode: 'success', gmText, browse: false, characters: { [A]: CHAR_A }, storeHolds: A, reloadAfter: true });
    expect(writes).toEqual([`POST /api/missions/story/${A}/${job}`, `POST /api/missions/story/${A}/${job}`]);
    expect(shown).toContain('She talks.');
    expect(shown).not.toContain('MISSION');
  });
});

describe('ChatPanel GM Reputation (#625)', () => {
  it.each([
    [{ field: 'reputation.award', level: 4, deed: '[EXAMPLE] Ran', negative: true }, ['POST /api/game/reputation'], ['reputation.award: Level 4 (negative) [EXAMPLE] Ran', 'Reputation stays 5']],
    [{ field: 'reputation.base', delta: 2 }, [], ['Refused: Reputation is awarded for a deed, not added up']],
  ])('%j sends its request, and the card never says that it applied', async (mutation, requests, lines) => {
    const writes = await run({ mode: 'success', gmText: `[EXAMPLE] Word spreads.\n${fence({ state_mutations: [mutation] })}`, browse: false, characters: { [A]: CHAR_A }, storeHolds: A });
    expect(writes).toEqual(requests);
    for (const line of lines) expect(shown).toContain(line);
    expect(shown).not.toContain('Applied');
  });
});

describe('ChatPanel GM places (#636)', () => {
  it('moves the character once, names the place on the card and reads the places again', async () => {
    const writes = await run({ mode: 'success', gmText: `[EXAMPLE] You arrive.\n${fence({ state_mutations: [{ field: 'location.current', value: '[EXAMPLE] Dock', threat_rating: 'Combat' }] })}`, browse: false, characters: { [A]: CHAR_A }, storeHolds: A });
    expect(writes).toEqual(['POST /api/game/place']);
    for (const line of ['location.current: [EXAMPLE] Dock (Combat)', 'Applied: Now at [EXAMPLE] Dock (Combat)']) expect(shown).toContain(line);
    expect(shown).not.toMatch(/Applied(?!:)/);
    expect(usePlaceStore.getState().view?.current).toBe('[EXAMPLE] Dock');
  });
});

describe('ChatPanel GM street encounters (#638)', () => {
  const street = (body: object) => `<!--ENCOUNTER\n${JSON.stringify(body)}\nENCOUNTER-->`;
  const go = (gmText: string, more: Partial<Scenario> = {}) => run({ mode: 'success', gmText, browse: false, characters: { [A]: CHAR_A }, storeHolds: A, ...more });
  it('goes to the place, lets the days pass, then rolls once; the dice are shown as they are and the fence is not', async () => {
    const mutations = fence({ state_mutations: [{ field: 'time.days', delta: 1 }, { field: 'location.current', value: '[EXAMPLE] Dock', threat_rating: 'Combat' }] });
    const writes = await go(`[EXAMPLE] You walk on.\n${street({ act: 'roll' })}\n${mutations}`, { reloadAfter: true });
    expect([writes.at(-1), rolledAfterDays]).toEqual([`POST /api/encounters/roll/${A}`, true]);
    expect([...writes].sort()).toEqual([`POST /api/encounters/roll/${A}`, 'POST /api/game/pass-time', 'POST /api/game/place'].sort());
    expect(shown).toContain('Applied: Rolled an encounter: evening, 1d100 07');
    expect(shown).not.toContain('ENCOUNTER');
  });
  it('a reply that was only the fence is no empty bubble once it is read from the history', async () => {
    useChatStore.setState({ isStreaming: false, streamingContent: '', error: null, messages: [{ id: 'read-back', campaign_id: A, session_id: S_NOW, role: 'assistant', content: street({ act: 'roll' }), created_at: '2026-01-02T00:00:01Z' } as ChatMessage] });
    useCampaignStore.setState({ activeCampaign: { id: A, name: '[EXAMPLE]' } as Campaign });
    useSessionStore.setState({ currentSession: null, browsingSession: null });
    stubFetch('success', '', { [A]: CHAR_A }, A);
    const el = document.createElement('div');
    const root = createRoot(el);
    await act(async () => { root.render(createElement(ChatPanel)); });
    expect(el.textContent).toContain('[action processed]');
    await act(async () => { root.unmount(); });
  });
  it('the roll stands in the chat as text, no Markdown', async () => {
    await go(`[EXAMPLE] You walk on.\n${street({ act: 'roll' })}`);
    expect(shown).toContain('1-9: [EXAMPLE] *Pier*');
    expect(shown).toContain('Applied: Rolled an encounter');
    expect(useStreetEncounterStore.getState().view?.encounter?.id).toBe('0a1b2c3d');
  });
});

describe('ChatPanel GM intel (#117)', () => {
  it('a new piece counts at once, also when it could not be given to its contact', async () => {
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: A, name: '[EXAMPLE]' } as Campaign }); });
    useNpcStore.setState({ npcs: [{ id: 'n1', campaign_id: A, name: '[EXAMPLE] Ada' }] as never });
    const before = useIntelRevisionStore.getState().revision;
    const writes = await run({ mode: 'success', gmText: `[EXAMPLE] She talks.\n<!--NPC_UPDATE\n${JSON.stringify({ name: '[EXAMPLE] Ada', add_intel: { description: '[EXAMPLE] A door code' } })}\nNPC_UPDATE-->`, browse: false, characters: { [A]: CHAR_A }, storeHolds: A });
    expect(writes).toEqual([`POST /api/campaigns/${A}/intel`, `PATCH /api/campaigns/${A}/intel/i1`]);
    expect(useIntelRevisionStore.getState().revision).toBe(before + 1);
  });
});

describe('ChatPanel GM Facedowns (#626)', () => {
  it.each([{ value: { a: 1 } }, { value: '[EXAMPLE] Boss', delta: {} }, { delta: null }])('a malformed one (%j) costs the message none of its other changes, and the card still shows', async (odd) => {
    const gmText = `[EXAMPLE] They stare.\n${fence({ state_mutations: [{ field: 'facedown.stands', ...odd }, { field: 'character.money', delta: 50 }] })}`;
    const writes = await run({ mode: 'success', gmText, browse: false, characters: { [A]: CHAR_A }, storeHolds: A });
    expect(writes).toContain(`PATCH /api/inventory/${CHAR_A}/balance`);
    expect(shown).toContain(`facedown.stands: ${typeof odd.value === 'string' ? odd.value : '?'}`);
  });
});

describe('ChatPanel GM days (#618)', () => {
  it.each([[3, 1], [0, 0], [32, 0], [1.5, 0]])('time.days %s passes time %i times, however often it is written', async (delta, times) => {
    const day = { field: 'time.days', delta };
    const writes = await run({ mode: 'success', gmText: `[EXAMPLE] Later.\n${fence({ state_mutations: [day, day] })}`, browse: false, characters: { [A]: CHAR_A }, storeHolds: A });
    expect(writes).toEqual(Array(times).fill('POST /api/game/pass-time'));
  });

  it('the money of the same message is taken first, wherever it stands', async () => {
    const gmText = `[EXAMPLE] Payday.\n${fence({ state_mutations: [{ field: 'time.days', delta: 3 }, { field: 'character.money', delta: 50 }, { field: 'inventory.balance', delta: 7 }] })}`;
    const writes = await run({ mode: 'success', gmText, browse: false, characters: { [A]: CHAR_A }, storeHolds: A });
    expect(writes).toEqual([`PATCH /api/inventory/${CHAR_A}/balance`, `PATCH /api/inventory/${CHAR_A}/balance`, 'POST /api/game/pass-time']);
  });

  it('a snapshot restored in between drops the rest of the money and the days (#812)', async () => {
    const { adjustBalance } = useInventoryStore.getState();
    useInventoryStore.setState({ adjustBalance: async (...args) => { const done = await adjustBalance(...args); useRestoreRevisionStore.getState().bump(); return done; } });
    const gmText = `[EXAMPLE] Payday.\n${fence({ state_mutations: [{ field: 'character.money', delta: 50 }, { field: 'character.money', delta: 7 }, { field: 'time.days', delta: 3 }] })}`;
    const writes = await run({ mode: 'success', gmText, browse: false, characters: { [A]: CHAR_A }, storeHolds: A });
    useInventoryStore.setState({ adjustBalance });
    expect(writes).toEqual([`PATCH /api/inventory/${CHAR_A}/balance`]);
  });

  it.each([[false, 1], [true, 0]])('leaving the Corporation, with a snapshot restored while the character is read: %s', async (restored, times) => {
    const read = vi.spyOn(Response.prototype, 'json').mockImplementation(async function (this: Response) {
      const body = JSON.parse(await this.text()) as { campaign_character_id?: string };
      if (restored && body.campaign_character_id) useRestoreRevisionStore.getState().bump();
      return body;
    });
    const gmText = `[EXAMPLE] Fired.\n${fence({ state_mutations: [{ field: 'living.corporation', value: 'left' }] })}`;
    const writes = await run({ mode: 'success', gmText, browse: false, characters: { [A]: CHAR_A }, storeHolds: A });
    read.mockRestore();
    expect(writes.filter((w) => w.endsWith('/corporation'))).toHaveLength(times);
  });
});

describe('ChatPanel GM NPC mentions (epic #675 final review)', () => {
  it('an NPC named in one campaign is still created when another campaign names it, and once per campaign', async () => {
    const gmText = `[EXAMPLE] A fixer waves.\n<!--NPC_MENTION\n${JSON.stringify({ name: '[EXAMPLE] Rook' })}\nNPC_MENTION-->`;
    const scenario = { mode: 'success', gmText, browse: false, characters: { [A]: null, [B]: null } } as const;
    const creates = async (campaign: string) => (await run({ ...scenario, campaign, storeHolds: campaign })).filter((w) => w.startsWith('POST') && w.includes('npc'));
    const first = await creates(A);
    expect(first).toHaveLength(1);
    expect(await creates(A)).toHaveLength(0);
    expect(await creates(B)).toHaveLength(1);
    useRestoreRevisionStore.getState().bump(); // a restored snapshot can be from before they were met (#812)
    expect(await creates(B)).toHaveLength(1);
  });
});

describe('switching away and back while the GM still replies (#742)', () => {
  it('a later message keeps its fences when the earlier reply ends first, and both are applied once', async () => {
    const hits: unknown[] = [];
    const replies: ((id: string, text: string) => void)[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/chat/${A}/message`)) {
        let ctl!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
        replies.push((id, text) => { ctl.enqueue(enc({ type: 'chunk', text })); ctl.enqueue(enc({ type: 'done', messageId: id })); ctl.close(); });
        return new Response(body, { status: 200 });
      }
      if (url.includes('/api/game/damage')) { hits.push((JSON.parse(String(init?.body)) as { amount: number }).amount); return json({}); }
      if (url.includes('/messages')) return json({ messages: [] });
      if (url.includes('/sessions')) return json({ id: S_NOW, campaign_id: url.includes(B) ? B : A, started_at: '2026-01-02T00:00:00Z' });
      return json({}, 404);
    });
    const activate = (id: string) => act(async () => { useCampaignStore.setState({ activeCampaign: { id, name: '[EXAMPLE]' } as Campaign }); await tick(); });
    const hit = (delta: number) => `[EXAMPLE] reply.\n${fence({ state_mutations: [{ field: 'combat.hp', delta }] })}`;
    const el = document.createElement('div');
    const root = createRoot(el);
    await activate(A);
    await act(async () => { root.render(createElement(ChatPanel)); await tick(); });
    const send = () => act(async () => { void useChatStore.getState().sendMessage(A, S_NOW, 'turn', {}); await tick(); });

    await send();
    await activate(B);
    await activate(A);
    await send();
    await act(async () => { replies[0]!('first-reply', hit(-3)); await tick(80); });
    expect(useChatStore.getState().isStreaming).toBe(true); // the second reply is still on its way
    await act(async () => { replies[1]!('second-reply', hit(-7)); await tick(80); });
    expect(useChatStore.getState().isStreaming).toBe(false);
    expect(hits).toEqual([3, 7]);
    await act(async () => { root.unmount(); });
  });
});
