import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { app, db, llmClient, chatService, campaignManager, inventoryService, ragSearch, netrunningService } from '../server.js';
import type { NetrunState } from '../../shared/types/netrun.js';

process.env.NODE_ENV = 'test';

// ── Helpers ────────────────────────────────────────────────────────────────

async function createCampaign(): Promise<string> {
  const res = await request(app).post('/api/campaigns').send({ name: 'Chat Test', tone: 'gritty' });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function startSession(campaignId: string): Promise<string> {
  const res = await request(app).post('/api/sessions/start').send({ campaign_id: campaignId });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

// Mock completeStream to avoid spawning Claude CLI
function mockCompleteStream(chunks: string[] = ['Hello, ', 'Night City!']) {
  vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
  return vi.spyOn(llmClient, 'completeStream').mockImplementation((_sys, _usr, onChunk) => {
    const promise = new Promise<{ inputTokens: number; outputTokens: number }>((resolve) => {
      setImmediate(() => {
        chunks.forEach((c) => onChunk(c));
        resolve({ inputTokens: 10, outputTokens: 20 });
      });
    });
    return { promise, abort: vi.fn() };
  });
}

// ── Input validation tests ─────────────────────────────────────────────────

describe('Chat API - input validation', () => {
  it('rejects non-UUID campaign ID', async () => {
    const res = await request(app)
      .post('/api/chat/not-a-uuid/message')
      .send({ session_id: '00000000-0000-4000-8000-000000000001', content: 'hello' });
    expect(res.status).toBe(400);
  });

  it('rejects missing content', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    const res = await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId });
    expect(res.status).toBe(400);
  });

  it('rejects empty content', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    const res = await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: '   ' });
    expect(res.status).toBe(400);
  });

  it('rejects content exceeding 8000 chars', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    const res = await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'a'.repeat(8001) });
    expect(res.status).toBe(400);
  });

  it('does not find a session of another campaign', async () => {
    const other = await startSession(await createCampaign());
    const campaignId = await createCampaign();
    const res = await request(app).post(`/api/chat/${campaignId}/message`).send({ session_id: other, content: 'hello' });
    expect(res.status).toBe(404);
    expect(db.getDatabase().prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ?').get(other)).toEqual({ n: 0 });
  });

  it('rejects non-UUID session_id', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: 'not-a-uuid', content: 'hello' });
    expect(res.status).toBe(400);
  });

  it('rejects unknown session_id (404)', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: '00000000-0000-4000-8000-000000000001', content: 'hello' });
    expect(res.status).toBe(404);
  });
});

// ── History tests ──────────────────────────────────────────────────────────

describe('Chat API - history', () => {
  it('returns empty messages for new session', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    const res = await request(app)
      .get(`/api/chat/${campaignId}/messages`)
      .query({ session_id: sessionId });
    expect(res.status).toBe(200);
    expect(res.body.messages).toEqual([]);
  });

  it('requires session_id query param', async () => {
    const campaignId = await createCampaign();
    const res = await request(app).get(`/api/chat/${campaignId}/messages`);
    expect(res.status).toBe(400);
  });

  it('rejects non-UUID session_id in history query', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .get(`/api/chat/${campaignId}/messages`)
      .query({ session_id: 'bad-id' });
    expect(res.status).toBe(400);
  });
});

// ── Message persistence ────────────────────────────────────────────────────

describe('Chat API - message persistence', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('persists player and assistant messages after streaming', async () => {
    mockCompleteStream(['The streets ', 'are dark.']);
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);

    const streamRes = await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'I look around.' });

    expect(streamRes.status).toBe(200);
    expect(streamRes.headers['content-type']).toMatch(/text\/event-stream/);

    // Verify messages persisted
    const historyRes = await request(app)
      .get(`/api/chat/${campaignId}/messages`)
      .query({ session_id: sessionId });

    expect(historyRes.status).toBe(200);
    expect(historyRes.body.messages).toHaveLength(2);
    expect(historyRes.body.messages[0].role).toBe('player');
    expect(historyRes.body.messages[0].content).toBe('I look around.');
    expect(historyRes.body.messages[1].role).toBe('assistant');
    expect(historyRes.body.messages[1].content).toBe('The streets are dark.');
  });

  it('(#477 security review) a stream failure sends the fixed error text, never the raw exception message', async () => {
    vi.spyOn(llmClient, 'complete').mockRejectedValue(new Error('[EXAMPLE] no title')); // the session title (#449)
    vi.spyOn(llmClient, 'completeStream').mockImplementation(() => ({
      promise: Promise.reject(new Error('spawn /home/[EXAMPLE]/secret-path ENOENT')),
      abort: vi.fn(),
    }));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);

    const res = await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'I look around.' });

    expect(res.status).toBe(200);
    expect(res.text).toContain(`data: ${JSON.stringify({ type: 'error', message: 'Stream failed' })}`);
    expect(res.text).not.toContain('secret-path');
    expect(errSpy.mock.calls.flat().join(' ')).not.toContain('secret-path');
  });
});

// ── Training data export ───────────────────────────────────────────────────

describe('Chat API - training data export', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns JSONL content type', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .get(`/api/chat/${campaignId}/export-training-data`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/x-ndjson/);
  });

  it('exports training triples for existing messages', async () => {
    mockCompleteStream(['The megacorp owns everything.']);
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);

    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'Who runs this city?' });

    const res = await request(app)
      .get(`/api/chat/${campaignId}/export-training-data`);

    expect(res.status).toBe(200);
    const lines = res.text.trim().split('\n').filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    const first = JSON.parse(lines[0]) as { question: string; answer: string; retrieved_passages: string[] };
    expect(first.question).toBe('Who runs this city?');
    expect(first.answer).toBe('The megacorp owns everything.');
    expect(Array.isArray(first.retrieved_passages)).toBe(true);
  });
});

// ── Feedback ───────────────────────────────────────────────────────────────

describe('Chat API - feedback', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('persists feedback on a message', async () => {
    mockCompleteStream(['Good response.']);
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);

    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'Test message' });

    const historyRes = await request(app)
      .get(`/api/chat/${campaignId}/messages`)
      .query({ session_id: sessionId });
    const assistantMsg = (historyRes.body.messages as Array<{ id: string; role: string }>)
      .find((m) => m.role === 'assistant');
    expect(assistantMsg).toBeDefined();

    const feedbackRes = await request(app)
      .patch(`/api/chat/${campaignId}/messages/${assistantMsg!.id}/feedback`)
      .send({ explicit_rating: 1 });
    expect(feedbackRes.status).toBe(200);
    expect(feedbackRes.body.success).toBe(true);
  });

  it('#742: changes only a message of the campaign in the path, and only the known fields', async () => {
    mockCompleteStream(['[EXAMPLE] reply']);
    const own = await createCampaign();
    const other = await createCampaign();
    const sessionId = await startSession(own);
    await request(app).post(`/api/chat/${own}/message`).send({ session_id: sessionId, content: '[EXAMPLE]' });
    const stored = () => db.getDatabase().prepare("SELECT id, feedback_json FROM messages WHERE campaign_id = ? AND role = 'assistant'")
      .get(own) as { id: string; feedback_json: string | null };
    const before = stored();
    const patch = (campaign: string, body: object) => request(app).patch(`/api/chat/${campaign}/messages/${before.id}/feedback`).send(body);

    expect((await patch(other, { explicit_rating: -1 })).status).toBe(404);
    for (const body of [
      { extra: 'x' }, { explicit_rating: 2 }, { explicit_rating: '1' }, { regenerated: 1 }, { follow_up_length: -1 },
      { follow_up_length: 1.5 }, { explicit_rating: 1, constructor: {} }, [1],
    ]) {
      const res = await patch(own, body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('Invalid feedback');
    }
    expect(stored()).toEqual(before);
    expect((await patch(own, { follow_up_length: 12 })).status).toBe(200);
    expect((await patch(own, { explicit_rating: null, regenerated: true })).status).toBe(200);
    expect(JSON.parse(stored().feedback_json!)).toEqual({ regenerated: true, follow_up_length: 12, explicit_rating: null });
  });

  it('rejects non-UUID message ID in feedback patch', async () => {
    const campaignId = await createCampaign();
    const res = await request(app)
      .patch(`/api/chat/${campaignId}/messages/bad-id/feedback`)
      .send({ explicit_rating: 1 });
    expect(res.status).toBe(400);
  });
});

// ── worldStateJson character injection ─────────────────────────────────────

describe('Chat API - worldState character injection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('includes character in worldStateJson when character is assigned', async () => {
    const mockChar = { name: 'Ghost', role: 'Solo', stats: { INT: 6, REF: 8 } };
    vi.spyOn(campaignManager, 'exportCharacter').mockResolvedValue(mockChar as unknown as never);

    let capturedSystem = '';
    vi.spyOn(chatService, 'buildSystemPrompt').mockImplementation(
      async (_hist, _ctx, _rag, worldState) => { capturedSystem = worldState; return 'prompt'; }
    );
    mockCompleteStream(['ok']);

    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'hello' });

    const parsed = JSON.parse(capturedSystem) as { character: typeof mockChar };
    expect(parsed.character).toEqual({ ...mockChar, role_ability_name: 'Combat Awareness' });
  });

  it('includes character:null in worldStateJson when no character assigned', async () => {
    vi.spyOn(campaignManager, 'exportCharacter').mockResolvedValue(null);

    let capturedSystem = '';
    vi.spyOn(chatService, 'buildSystemPrompt').mockImplementation(
      async (_hist, _ctx, _rag, worldState) => { capturedSystem = worldState; return 'prompt'; }
    );
    mockCompleteStream(['ok']);

    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'hello' });

    const parsed = JSON.parse(capturedSystem) as { character: null };
    expect(parsed.character).toBeNull();
  });

  it('includes inventory in worldStateJson when character has items', async () => {
    const campaignId = await createCampaign();
    const charId = randomUUID();
    const now = new Date().toISOString();
    db.getDatabase().prepare(
      'INSERT INTO characters (id, name, role, data, campaign_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(charId, 'Test', 'Solo', '{}', campaignId, now, now);
    vi.spyOn(inventoryService, 'getInventory').mockReturnValue(
      [{ id: 'item-1', item_name: 'Breacher', item_key: 'cyberware:Breacher', item_category: 'cyberware', item_data: '{}', quantity: 1, purchase_price: 500, character_id: charId, acquired_at: '2026-01-01T00:00:00Z', equipped: 0 },
       { id: 'item-2', item_name: '[EXAMPLE] Bike', item_key: 'vehicles:[example] bike', item_category: 'vehicles', item_data: '{"sdp":12,"current_sdp":5}', quantity: 1, purchase_price: 500, character_id: charId, acquired_at: '2026-01-01T00:00:00Z', equipped: 0 }]
    );

    let capturedSystem = '';
    vi.spyOn(chatService, 'buildSystemPrompt').mockImplementation(
      async (_hist, _ctx, _rag, worldState) => { capturedSystem = worldState; return 'prompt'; }
    );
    mockCompleteStream(['ok']);

    const sessionId = await startSession(campaignId);
    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'hello' });

    const parsed = JSON.parse(capturedSystem) as { inventory: Array<{ item_name: string }> };
    expect(parsed.inventory).toHaveLength(2);
    expect(parsed.inventory[1]).toMatchObject({ item_name: '[EXAMPLE] Bike', sdp: '5/12' }); // #588
    expect(parsed.inventory[0].item_name).toBe('Breacher');
  });
});

// ── #395: pursuit summary in the GM context ────────────────────────────────

describe('Chat API - pursuing ICE summary (#395)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /** An active run whose floors hold `n` active pursuing nodes (9 per floor); invented names. */
  function runWith(n: number): NetrunState {
    const floors = [];
    for (let start = 0; start < n; start += 9) {
      const ice = Array.from({ length: Math.min(9, n - start) }, (_, i) => ({
        id: `ice-${floors.length}-${i}`, name: `Example ICE ${start + i + 1}`, type: 'asp', status: 'active', pursuing: true,
        per: 1, spd: 1, atk: 1, def: 1, rez: { current: 5, max: 5 },
      }));
      floors.push({ level: String(floors.length), floor_type: 'black_ice', ice, files: [], controls: [] });
    }
    return {
      active: true, current_floor: 0, floor_count: floors.length, terminal_floor_levels: [], turn_number: 1, interface_rank: 4,
      net_actions_remaining: 3, net_actions_per_turn: 3, brain_damage: 0,
      pursuing_ice: Array.from({ length: Math.min(20, n) }, (_, i) => `Example ICE ${i + 1}`),
      status_effects: [], programs: [], floors, encounter_log: [],
    } as unknown as NetrunState;
  }

  async function worldStateFor(n: number, run = runWith(n)): Promise<{ netrun_state: Record<string, unknown> }> {
    vi.spyOn(netrunningService, 'getNetrunStatus').mockResolvedValue(run);
    let captured = '';
    vi.spyOn(chatService, 'buildSystemPrompt').mockImplementation(
      async (_hist, _ctx, _rag, worldState) => { captured = worldState; return 'prompt'; }
    );
    mockCompleteStream(['ok']);
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    await request(app).post(`/api/chat/${campaignId}/message`).send({ session_id: sessionId, content: 'hello' });
    return JSON.parse(captured);
  }

  it('25 pursuers: pursuing_ice holds 20 names and pursuing_ice_more is 5', async () => {
    const ws = await worldStateFor(25);
    expect(ws.netrun_state.pursuing_ice).toHaveLength(20);
    expect(ws.netrun_state.pursuing_ice_more).toBe(5);
  });

  it('#572: the GM gets the last 20 log lines and whether the Slide of this Turn is used', async () => {
    const run = { ...runWith(3), slide_failed_this_turn: true, encounter_log: Array.from({ length: 25 }, (_, i) => `line ${i}`) } as NetrunState;
    const ws = await worldStateFor(3, run);
    expect(ws.netrun_state).toMatchObject({ slide_used: true });
    expect((ws.netrun_state.encounter_log as string[])[0]).toBe('line 5');
  });

  it('#573: the GM gets the rating, the DV of each floor that has one, and whether a Password is open', async () => {
    const run = {
      ...runWith(0), difficulty: 'advanced',
      floors: [
        { level: '1', floor_type: 'password', dv: 7, opened: true, ice: [] },
        { level: '2', floor_type: 'password', dv: 9, ice: [] },
        { level: '3', floor_type: 'empty', ice: [] },
      ],
    } as unknown as NetrunState;
    const { netrun_state } = await worldStateFor(0, run);
    expect(netrun_state.difficulty).toBe('advanced');
    expect(netrun_state.floors).toEqual([
      { level: '1', floor_type: 'password', dv: 7, opened: true, ice: [] },
      { level: '2', floor_type: 'password', dv: 9, opened: false, ice: [] },
      { level: '3', floor_type: 'empty', ice: [] },
    ]);
  });

  it('#574: the GM gets what is in a File, who holds a Control Node, the Cloak and the Viruses', async () => {
    const changes = [{ text: '[EXAMPLE] cameras loop' }];
    const run = {
      ...runWith(0), scouted_floors: ['2'], cloak_dv: 14, virus: { changes, dv: 9, cost: 4, spent: 1 }, viruses: [{ id: 'v1', changes, dv: 12, date: 'd' }],
      current_loot_log: [{ turn: 1, floor: '1', type: 'data_file', target: 'x', summary: 'y', value_tier: null, hot: false }],
      floors: [
        { level: '1', floor_type: 'file', ice: [], files: ['[EXAMPLE] Ledger'], data: '[EXAMPLE] names', value: 'fixer', identified: true },
        { level: '2', floor_type: 'control_node', ice: [], controls: ['[EXAMPLE] Turret'], control: { by: 'runner', check: 12 }, operated: true },
        { level: '3', floor_type: 'control_node', ice: [], broken: true },
      ],
    } as unknown as NetrunState;
    const { netrun_state } = await worldStateFor(0, run);
    expect(netrun_state).toMatchObject({ scouted_floors: ['2'], cloak_dv: 14, virus: { dv: 9, cost: 4, spent: 1 }, viruses: [{ id: 'v1', changes, dv: 12 }] });
    expect(netrun_state.floors).toEqual([
      { level: '1', floor_type: 'file', ice: [], files: ['[EXAMPLE] Ledger'], data: '[EXAMPLE] names', value: 'fixer', identified: true, loot_logged: true },
      { level: '2', floor_type: 'control_node', ice: [], controls: ['[EXAMPLE] Turret'], control: { by: 'runner', check: 12 }, operated: true },
      { level: '3', floor_type: 'control_node', ice: [], broken: true },
    ]);
  });

  it('#576: the GM gets the Demon of a floor with its stats', async () => {
    const demon = { id: 'demon-0', name: '[EXAMPLE] Gremlin', status: 'active', rez: { current: 3, max: 12 }, interface: 5, net_actions: 2, combat_number: 11 };
    const run = { ...runWith(0), floors: [{ level: '1', floor_type: 'demon', ice: [], demon: { ...demon, met: 1 } }] } as unknown as NetrunState;
    expect((await worldStateFor(0, run)).netrun_state.floors).toEqual([{ level: '1', floor_type: 'demon', ice: [], demon }]);
    const waiting = { ...demon, waits_for: '4b' }; // #577: the GM has to know that it holds back
    const later = { ...runWith(0), floors: [{ level: '1', floor_type: 'demon', ice: [], demon: waiting }] } as unknown as NetrunState;
    expect((await worldStateFor(0, later)).netrun_state.floors[0].demon).toEqual(waiting);
  });

  it('#573: the Architecture list has each rating (Standard when none is stored) and its Passwords', async () => {
    vi.spyOn(netrunningService, 'listArchitecturesWithMeta').mockResolvedValue([
      { name: 'old', passwords: [{ level: '1', known: true }] }, { name: 'new', difficulty: 'basic' },
    ] as never);
    const ws = await worldStateFor(0) as unknown as { net_architectures: unknown };
    expect(ws.net_architectures).toEqual([
      { name: 'old', difficulty: 'standard', passwords: [{ level: '1', known: true }] }, { name: 'new', difficulty: 'basic' },
    ]);
  });

  it('3 pursuers: no pursuing_ice_more key', async () => {
    const ws = await worldStateFor(3);
    expect(ws.netrun_state.pursuing_ice).toEqual(['Example ICE 1', 'Example ICE 2', 'Example ICE 3']);
    expect(ws.netrun_state).not.toHaveProperty('pursuing_ice_more');
  });
});

/** The shortest chart the rules allow (#631). */
const SHORT_CHART = [
  { type: 'hook', kind: 'Discovery', subtype: 'Ambush', summary: 'Attacked leaving the bar', completed: false },
  { type: 'climax', kind: 'Final Battle', subtype: 'Showdown', summary: 'The last fight', completed: false },
  { type: 'resolution', kind: 'Happy Ending', subtype: 'Aftermath', summary: 'Everybody gets home', completed: false },
];

// ── beat_chart world state injection ───────────────────────────────────────

describe('Chat API - beat_chart world state injection', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('includes beat_chart in world state when session has one', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);

    const beatChart = {
      beats: SHORT_CHART,
      current_index: 0,
      session_start_iso: new Date().toISOString(),
    };
    await request(app)
      .put(`/api/sessions/${sessionId}/beat-chart`)
      .send(beatChart)
      .expect(200);

    let capturedWorldState = '';
    vi.spyOn(chatService, 'buildSystemPrompt').mockImplementation(
      async (_hist, _ctx, _rag, worldState) => { capturedWorldState = worldState; return 'prompt'; }
    );
    mockCompleteStream();

    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'What happens next?' });

    const worldState = JSON.parse(capturedWorldState) as {
      beat_chart: { current_index: number; beats: Array<{ type: string }> };
    };
    expect(worldState.beat_chart).toBeDefined();
    expect(worldState.beat_chart.current_index).toBe(0);
    expect(worldState.beat_chart.beats[0].type).toBe('hook');
  });

  it('omits beat_chart from world state when session has none', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);

    let capturedWorldState = '';
    vi.spyOn(chatService, 'buildSystemPrompt').mockImplementation(
      async (_hist, _ctx, _rag, worldState) => { capturedWorldState = worldState; return 'prompt'; }
    );
    mockCompleteStream();

    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'What happens next?' });

    const worldState = JSON.parse(capturedWorldState) as { beat_chart?: unknown };
    expect(worldState.beat_chart).toBeUndefined();
  });
});

// ── beat_chart RAG injection ────────────────────────────────────────────────

describe('Chat API - beat_chart RAG injection', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('calls getGMContext twice when session has beat_chart set', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);

    const beatChart = {
      beats: SHORT_CHART,
      current_index: 0,
      session_start_iso: new Date().toISOString(),
    };
    await request(app)
      .put(`/api/sessions/${sessionId}/beat-chart`)
      .send(beatChart)
      .expect(200);

    const gmContextSpy = vi.spyOn(ragSearch, 'getGMContext');
    mockCompleteStream();

    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'What happens next?' });

    expect(gmContextSpy).toHaveBeenCalledTimes(2);
    // Promise.all initiates calls left-to-right synchronously — player query is calls[0]
    const calls = gmContextSpy.mock.calls;
    expect(calls[0][0].query).toBe('What happens next?');
    expect(calls[0][1]).toBe(2000);
    expect(calls[1][0].query).toBe('hook beat how to start cyberpunk adventure');
    expect(calls[1][1]).toBe(2000);
  });

  it('asks for the rules of the beat the session is at, also right after a move (#632)', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    await request(app).put(`/api/sessions/${sessionId}/beat-chart`)
      .send({ beats: SHORT_CHART, current_index: 0, session_start_iso: new Date().toISOString() }).expect(200);
    const gmContextSpy = vi.spyOn(ragSearch, 'getGMContext');
    mockCompleteStream();
    const beatQuery = async () => {
      gmContextSpy.mockClear();
      await request(app).post(`/api/chat/${campaignId}/message`).send({ session_id: sessionId, content: 'What happens next?' });
      return gmContextSpy.mock.calls[1]?.[0].query;
    };
    const step = (to: number) => request(app).patch(`/api/sessions/${sessionId}/beat-chart`).send({ source: 'gm', current_index: to }).expect(200);
    await step(1);
    expect(await beatQuery()).toBe('climax final battle mission success failure');
    await step(2);
    expect(await beatQuery()).toBe('resolution aftermath consequences beat chart');
  });

  it('tells the GM nothing of a stored chart that breaks the rules, and cuts long texts (#632)', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    let state = '';
    vi.spyOn(chatService, 'buildSystemPrompt').mockImplementation(async (_h, _c, _r, worldState) => { state = worldState; return 'prompt'; });
    mockCompleteStream();
    const told = async (beats: object[]) => {
      db.getDatabase().prepare('UPDATE sessions SET beat_chart = ? WHERE id = ?').run(JSON.stringify({ beats, current_index: 0, session_start_iso: '2026-12-30T00:00:00.000Z' }), sessionId);
      await request(app).post(`/api/chat/${campaignId}/message`).send({ session_id: sessionId, content: 'Hm?' });
      return (JSON.parse(state) as { beat_chart?: { beats: { summary: string }[] } }).beat_chart;
    };
    expect(await told([{ ...SHORT_CHART[0], type: 'constructor' }, ...SHORT_CHART.slice(1)])).toBeUndefined();
    expect((await told([{ ...SHORT_CHART[0], summary: 'x'.repeat(2000) }, ...SHORT_CHART.slice(1)]))?.beats[0].summary).toHaveLength(500);
    // A chart saved before the Hook had a kind (#633) is still told.
    expect((await told([{ ...SHORT_CHART[0], kind: undefined }, ...SHORT_CHART.slice(1)]))?.beats).toHaveLength(SHORT_CHART.length);
  });

  it('calls getGMContext once with full 4000 limit when no beat_chart', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);

    const gmContextSpy = vi.spyOn(ragSearch, 'getGMContext');
    mockCompleteStream();

    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'Look around.' });

    expect(gmContextSpy).toHaveBeenCalledTimes(1);
    expect(gmContextSpy.mock.calls[0][1]).toBe(4000);
  });

  it('opts only the player query into map legends (#339 A12)', async () => {
    const campaignId = await createCampaign();
    const sessionId = await startSession(campaignId);
    await request(app)
      .put(`/api/sessions/${sessionId}/beat-chart`)
      .send({
        beats: SHORT_CHART,
        current_index: 0,
        session_start_iso: new Date().toISOString(),
      })
      .expect(200);

    // 'Where is ...' is a HyDE lore keyword: search() would spawn the real Claude CLI (~4 s) before
    // the vector lookup. The assertions only concern getGMContext's arguments, so stub the search.
    vi.spyOn(ragSearch, 'search').mockResolvedValue({ chunks: [], entities: [], query: '', total_results: 0 });
    const gmContextSpy = vi.spyOn(ragSearch, 'getGMContext');
    mockCompleteStream();

    await request(app)
      .post(`/api/chat/${campaignId}/message`)
      .send({ session_id: sessionId, content: 'Where is the dock?' });

    expect(gmContextSpy).toHaveBeenCalledTimes(2);
    const calls = gmContextSpy.mock.calls;
    expect(calls[0][0].query).toBe('Where is the dock?');
    expect(calls[0][2]).toEqual({ mapLegends: true });
    expect(calls[1][2]).toBeUndefined();
  });
});
