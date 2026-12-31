// #472 (S1, S4): a committed GM message's fences are dispatched once per message id, GM combat runs only for the
// message's own (active) campaign, a message of another campaign dispatches no fence, and at most 3 NETRUN_ACTION
// fences run.
import { describe, it, expect, vi } from 'vitest';
import type { ChatMessage } from '@shared/types/chat';
import { dispatchCommittedMessage, MAX_NETRUN_ACTIONS_PER_MESSAGE } from './chatDispatch';
import type { ChatDispatchDeps } from './chatDispatch';
import { NETRUN_ACTIONS } from './mechanicsDispatcher';
import { GM_COMBAT_ERRORS, runGmCombat } from './gmCombat';
import { applyGmFacedowns } from './gmFacedown';
import { useRestoreRevisionStore } from '@/state/restoreRevisionStore';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const fence = (name: string, body: unknown) => `<!--${name}\n${JSON.stringify(body)}\n${name}-->`;

const mechanics = fence('MECHANICS', {
  roll: { skill: '[EXAMPLE] Handgun', base: 17, dv: 15, result: 'HIT' },
  damage: { amount: 8, location: 'body' },
  state_mutations: [{ field: 'character.money', delta: 50 }, { field: 'reputation.heat', delta: 1 }],
});
const netrun = (n: number) => Array.from({ length: n }, () => fence('NETRUN_ACTION', { action: 'end_turn', payload: {} })).join('\n');
const diveLog = fence('DIVE_LOG', { type: 'ice_encounter', floor: '1', turn: 1, detail: '[EXAMPLE] a wall', success: false });
const lootLog = fence('LOOT_LOG', { type: 'data', target: '[EXAMPLE] data shard', summary: '[EXAMPLE] files', value_tier: null, hot: false });
const mention = fence('NPC_MENTION', { name: '[EXAMPLE] Fixer' });
const allFences = `Narration.\n${mechanics}\n${netrun(1)}\n${diveLog}\n${lootLog}\n${mention}`;

function message(id: string, content: string, campaign = CAMPAIGN): ChatMessage {
  return { id, campaign_id: campaign, session_id: 's', role: 'assistant', content, created_at: '2026-01-01T00:00:00Z' };
}

function deps(over: Partial<ChatDispatchDeps> = {}): ChatDispatchDeps {
  return {
    dispatched: new Set<string>(),
    activeCampaignId: CAMPAIGN,
    currentCampaignId: () => CAMPAIGN,
    mechanics: vi.fn(),
    runCombat: vi.fn().mockResolvedValue([{ kind: 'applied', text: 'HP 30 → 22' }]),
    grantItems: vi.fn().mockResolvedValue([{ kind: 'applied', text: 'Received Keycard' }]),
    awardReputation: vi.fn().mockResolvedValue([{ kind: 'applied', text: 'Reputation is now 4' }]),
    changeFacedowns: vi.fn().mockResolvedValue([{ kind: 'applied', text: 'The opponent stands firm' }]),
    changeHazards: vi.fn().mockResolvedValue([{ kind: 'applied', text: 'V is on fire' }]),
    movePlace: vi.fn().mockResolvedValue([{ kind: 'applied', text: 'Now at Dock' }]),
    encounter: vi.fn().mockResolvedValue([{ kind: 'applied', text: 'Rolled an encounter' }]),
    daysPassed: vi.fn().mockResolvedValue(undefined),
    planConsequence: vi.fn().mockResolvedValue(undefined),
    onCombatOutcomes: vi.fn(),
    netrunAction: vi.fn().mockResolvedValue(undefined),
    post: vi.fn().mockResolvedValue({}),
    createNpc: vi.fn(),
    other: vi.fn(),
    ...over,
  };
}

describe('dispatchCommittedMessage (#472)', () => {
  it.each(NETRUN_ACTIONS)('a %s fence reaches the app (#581)', async (action) => {
    const d = deps();
    await dispatchCommittedMessage(message('f1', `Narration.\n${fence('NETRUN_ACTION', { action, payload: { defense: 'def-1-0' } })}`), d);
    expect(vi.mocked(d.netrunAction).mock.calls.flat()).toContainEqual(expect.objectContaining({ action }));
  });

  it('dispatching the same message three times calls each dep once in total', async () => {
    const d = deps();
    const msg = message('m1', `Narration.\n${mechanics}\n${netrun(1)}\n${diveLog}\n${mention}`);
    // first commit, then a loadHistory and a snapshot restore re-set `messages` with the same last id
    for (let i = 0; i < 3; i++) await dispatchCommittedMessage(msg, d);
    expect(d.mechanics).toHaveBeenCalledTimes(1);
    expect(d.runCombat).toHaveBeenCalledTimes(1);
    expect(d.runCombat).toHaveBeenCalledWith(CAMPAIGN, expect.objectContaining({ damage: { amount: 8, location: 'body' } }));
    expect(d.onCombatOutcomes).toHaveBeenCalledTimes(1);
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('m1', [{ kind: 'applied', text: 'HP 30 → 22' }]);
    expect(d.netrunAction).toHaveBeenCalledTimes(1);
    expect(d.post).toHaveBeenCalledTimes(1);
    expect(d.post).toHaveBeenCalledWith(`/api/netrunning/${CAMPAIGN}/dive-log`, expect.any(Object));
    expect(d.createNpc).toHaveBeenCalledTimes(1);
    expect(d.other).toHaveBeenCalledTimes(1);
  });

  it('an award of Reputation reaches the server once, for the message campaign, and its line the card (#625)', async () => {
    const d = deps();
    const msg = message('r1', fence('MECHANICS', { state_mutations: [{ field: 'reputation.award', level: 4, deed: '[EXAMPLE] deed', negative: true }] }));
    for (let i = 0; i < 2; i++) await dispatchCommittedMessage(msg, d);
    expect(d.awardReputation).toHaveBeenCalledTimes(1);
    expect(d.awardReputation).toHaveBeenCalledWith(CAMPAIGN, expect.objectContaining({ state_mutations: [expect.objectContaining({ level: 4, negative: true })] }));
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('r1', [{ kind: 'applied', text: 'Reputation is now 4' }]);
  });

  it('a change of a Facedown reaches the server once, for the message campaign (#626)', async () => {
    const d = deps();
    const msg = message('f1', fence('MECHANICS', { state_mutations: [{ field: 'facedown.stands', value: '[EXAMPLE] Boss' }] }));
    for (let i = 0; i < 2; i++) await dispatchCommittedMessage(msg, d);
    expect(d.changeFacedowns).toHaveBeenCalledTimes(1);
    expect(d.changeFacedowns).toHaveBeenCalledWith(CAMPAIGN, expect.objectContaining({ state_mutations: [{ field: 'facedown.stands', value: '[EXAMPLE] Boss' }] }));
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('f1', [{ kind: 'applied', text: 'The opponent stands firm' }]);
  });

  it('a hazard reaches the server once, for the message campaign, and an odd one costs the message nothing else (#537)', async () => {
    const d = deps();
    const msg = message('h1', fence('MECHANICS', { damage: { amount: 8, location: 'body' }, state_mutations: [{ field: 'hazard.fire.mild', value: { odd: true } }] }));
    for (let i = 0; i < 2; i++) await dispatchCommittedMessage(msg, d);
    expect(d.changeHazards).toHaveBeenCalledTimes(1);
    expect(d.changeHazards).toHaveBeenCalledWith(CAMPAIGN, expect.objectContaining({ state_mutations: [{ field: 'hazard.fire.mild', value: { odd: true } }] }));
    expect(d.runCombat).toHaveBeenCalledTimes(1);
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('h1', [{ kind: 'applied', text: 'V is on fire' }]);
  });

  it('where the character is goes to the server once, also when the entry is bad (#636)', async () => {
    const d = deps();
    const msg = message('p1', fence('MECHANICS', { state_mutations: [{ field: 'location.current', value: 'Dock', threat_rating: 7 }, { field: 'character.money', delta: 5 }] }));
    for (let i = 0; i < 2; i++) await dispatchCommittedMessage(msg, d);
    expect(d.movePlace).toHaveBeenCalledTimes(1);
    expect(d.movePlace).toHaveBeenCalledWith(CAMPAIGN, expect.objectContaining({ state_mutations: [{ field: 'location.current', value: 'Dock', threat_rating: 7 }, { field: 'character.money', delta: 5 }] }));
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('p1', [{ kind: 'applied', text: 'Now at Dock' }]);
    expect(d.mechanics).toHaveBeenCalledTimes(1);
  });

  it('a different message id dispatches again', async () => {
    const d = deps();
    await dispatchCommittedMessage(message('m1', mechanics), d);
    await dispatchCommittedMessage(message('m2', mechanics), d);
    expect(d.mechanics).toHaveBeenCalledTimes(2);
    expect(d.runCombat).toHaveBeenCalledTimes(2);
  });

  it('a message of another campaign calls no dep and records NO_CAMPAIGN', async () => {
    const d = deps({ activeCampaignId: OTHER });
    await dispatchCommittedMessage(message('m1', allFences, CAMPAIGN), d);
    for (const dep of [d.mechanics, d.runCombat, d.netrunAction, d.post, d.createNpc, d.other]) {
      expect(dep).not.toHaveBeenCalled();
    }
    expect(d.onCombatOutcomes).toHaveBeenCalledTimes(1);
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('m1', [{ kind: 'refused', text: GM_COMBAT_ERRORS.NO_CAMPAIGN }]);
    expect(d.dispatched.has('m1')).toBe(true);
  });

  it('no active campaign calls no dep and records NO_CAMPAIGN', async () => {
    const d = deps({ activeCampaignId: null });
    await dispatchCommittedMessage(message('m1', allFences), d);
    for (const dep of [d.mechanics, d.runCombat, d.netrunAction, d.post, d.createNpc, d.other]) {
      expect(dep).not.toHaveBeenCalled();
    }
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('m1', [{ kind: 'refused', text: GM_COMBAT_ERRORS.NO_CAMPAIGN }]);
    expect(d.dispatched.has('m1')).toBe(true);
  });

  it("a message of the active campaign calls each dep once with the message's campaign", async () => {
    const d = deps();
    const msg = message('m1', allFences);
    await dispatchCommittedMessage(msg, d);
    expect(d.mechanics).toHaveBeenCalledTimes(1);
    expect(d.mechanics).toHaveBeenCalledWith(CAMPAIGN, expect.objectContaining({ state_mutations: expect.any(Array) }));
    expect(d.runCombat).toHaveBeenCalledTimes(1);
    expect(d.runCombat).toHaveBeenCalledWith(CAMPAIGN, expect.any(Object));
    expect(d.onCombatOutcomes).toHaveBeenCalledTimes(1);
    expect(d.netrunAction).toHaveBeenCalledTimes(1);
    expect(d.post).toHaveBeenCalledTimes(2);
    expect(d.post).toHaveBeenCalledWith(`/api/netrunning/${CAMPAIGN}/dive-log`, expect.any(Object));
    expect(d.post).toHaveBeenCalledWith(`/api/netrunning/${CAMPAIGN}/loot-log`, expect.any(Object));
    expect(d.createNpc).toHaveBeenCalledTimes(1);
    expect(d.createNpc).toHaveBeenCalledWith(CAMPAIGN, expect.objectContaining({ name: '[EXAMPLE] Fixer' }));
    expect(d.other).toHaveBeenCalledTimes(1);
    expect(d.other).toHaveBeenCalledWith(msg, CAMPAIGN);
  });

  it(`a message with 5 NETRUN_ACTION fences dispatches ${MAX_NETRUN_ACTIONS_PER_MESSAGE}`, async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps();
    await dispatchCommittedMessage(message('m1', netrun(5)), d);
    expect(d.netrunAction).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('what a message still has to change is dropped once a snapshot was restored (#812)', async () => {
    const restore = async () => { useRestoreRevisionStore.getState().bump(); };
    const d = deps({ netrunAction: vi.fn(restore) });
    await dispatchCommittedMessage(message('r1', netrun(3)), d);
    expect(d.netrunAction).toHaveBeenCalledTimes(1);
    const post = vi.fn(restore);
    const hit = { path: '/api/game/damage' as const, body: { amount: 1 } };
    expect(await runGmCombat(CAMPAIGN, [hit, hit], post)).toHaveLength(1);
    expect(await applyGmFacedowns(CAMPAIGN, { state_mutations: ['A', 'B'].map((value) => ({ field: 'facedown.stands', value })) } as never, post)).toHaveLength(1);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('an invalid MECHANICS block runs neither mechanics nor combat', async () => {
    const d = deps();
    await dispatchCommittedMessage(message('m1', fence('MECHANICS', { damage: { amount: 8, location: 'body', armor_remaining: 'x' } })), d);
    expect(d.mechanics).not.toHaveBeenCalled();
    expect(d.runCombat).not.toHaveBeenCalled();
  });

  it('a block without combat changes does not call runCombat', async () => {
    const d = deps();
    await dispatchCommittedMessage(message('m1', fence('MECHANICS', { state_mutations: [{ field: 'character.money', delta: 5 }] })), d);
    expect(d.mechanics).toHaveBeenCalledTimes(1);
    expect(d.runCombat).not.toHaveBeenCalled();
    expect(d.onCombatOutcomes).not.toHaveBeenCalled();
  });

  it('#498: items go to the message campaign once, beside combat; another campaign gets none', async () => {
    const d = deps();
    const text = fence('MECHANICS', { state_mutations: [{ field: 'combat.hp', delta: -3 }, { field: 'inventory.add', value: 'Keycard', category: 'gear' }] });
    for (let i = 0; i < 2; i++) await dispatchCommittedMessage(message('m1', text), d);
    expect(d.grantItems).toHaveBeenCalledTimes(1);
    expect(vi.mocked(d.grantItems).mock.calls[0][0]).toBe(CAMPAIGN);
    expect(vi.mocked(d.onCombatOutcomes).mock.calls).toEqual(expect.arrayContaining([
      ['m1', [{ kind: 'applied', text: 'HP 30 → 22' }]], ['m1', [{ kind: 'applied', text: 'Received Keycard' }]],
    ]));
    const other = deps({ activeCampaignId: 'other' });
    await dispatchCommittedMessage(message('m2', text), other);
    expect(other.grantItems).not.toHaveBeenCalled();
  });

  it('a failed combat run shows Change failed', async () => {
    const d = deps({ runCombat: vi.fn().mockRejectedValue(new Error('x')) });
    await dispatchCommittedMessage(message('m1', mechanics), d);
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('m1', [{ kind: 'refused', text: GM_COMBAT_ERRORS.FAILED }]);
  });
});

describe('a bounty (#639)', () => {
  const bounty = '<!--ENCOUNTER {"act":"bounty","id":"0a1b2c3d","eb":300} ENCOUNTER-->';
  const days = fence('MECHANICS', { state_mutations: [{ field: 'time.days', delta: 2 }] });
  it('is paid before anything else of the message, also when that lets days pass', async () => {
    const done: string[] = [];
    const encounter = vi.fn(async () => { await Promise.resolve(); done.push('bounty'); return [{ kind: 'applied' as const, text: 'Bounty paid: 300 eb' }]; });
    const d = deps({ encounter, mechanics: vi.fn(() => { done.push('mechanics'); }), other: vi.fn(() => { done.push('other'); }) });
    await dispatchCommittedMessage(message('bounty-days', `${days}\n${bounty}`), d);
    expect(done).toEqual(['bounty', 'mechanics', 'other']);
    expect(encounter.mock.calls).toEqual([[CAMPAIGN, 's', { act: 'bounty', id: '0a1b2c3d', eb: 300 }]]);
    expect(d.onCombatOutcomes).toHaveBeenCalledWith('bounty-days', [{ kind: 'applied', text: 'Bounty paid: 300 eb' }]);
    await dispatchCommittedMessage(message('bounty-days', bounty), d);
    expect(encounter).toHaveBeenCalledTimes(1);
  });
  it('that is refused costs the message nothing else', async () => {
    const d = deps({ encounter: vi.fn().mockResolvedValue([{ kind: 'refused', text: 'no' }]) });
    await dispatchCommittedMessage(message('bounty-refused', `${days}\n${bounty}`), d);
    expect(d.mechanics).toHaveBeenCalledTimes(1);
  });
  it('dispatches nothing more once the campaign has changed or a snapshot was restored', async () => {
    let campaign: string = CAMPAIGN;
    const switched = deps({ currentCampaignId: () => campaign, encounter: vi.fn(async () => { campaign = OTHER; return []; }) });
    const restored = deps({ encounter: vi.fn(async () => { useRestoreRevisionStore.getState().bump(); return []; }) });
    await dispatchCommittedMessage(message('bounty-switch', `${days}\n${bounty}`), switched);
    await dispatchCommittedMessage(message('bounty-restore', `${days}\n${bounty}`), restored);
    for (const d of [switched, restored]) expect([d.mechanics, d.other].map((f) => (f as ReturnType<typeof vi.fn>).mock.calls.length)).toEqual([0, 0]);
  });
});

describe('a street encounter (#638)', () => {
  const street = fence('ENCOUNTER', { act: 'roll', time: 'evening' });
  const place = fence('MECHANICS', { state_mutations: [{ field: 'location.current', value: '[EXAMPLE] Dock', threat_rating: 'Combat' }] });
  it.each([['before', `${street}\n${place}`], ['after', `${place}\n${street}`]])('is rolled when the place and the days of the message are done, also when it stands %s them', async (_where, text) => {
    const done: string[] = [];
    const later = (name: string, out: unknown) => vi.fn(() => new Promise<never>((r) => { setTimeout(() => { done.push(name); r(out as never); }, 5); }));
    const d = deps({ movePlace: later('place', []), daysPassed: later('days', undefined), encounter: later('encounter', [{ kind: 'applied', text: 'Rolled' }]) });
    await dispatchCommittedMessage(message(`e-${_where}`, text), d);
    expect(done).toEqual(['place', 'days', 'encounter']);
    expect(d.encounter).toHaveBeenCalledWith(CAMPAIGN, 's', { act: 'roll', time: 'evening' });
    expect(d.onCombatOutcomes).toHaveBeenLastCalledWith(`e-${_where}`, [{ kind: 'applied', text: 'Rolled' }]);
  });
  it('happens once per message, and only one of several fences', async () => {
    const d = deps();
    const msg = message('e1', `${street}\n${street}\n${fence('ENCOUNTER', { act: 'over', id: '0a1b2c3d' })}`);
    for (let i = 0; i < 2; i++) await dispatchCommittedMessage(msg, d);
    expect(d.encounter).toHaveBeenCalledTimes(1);
  });
  it('not after a switch of the campaign or a restored snapshot meanwhile, nor for a message of another campaign', async () => {
    let active: string = CAMPAIGN;
    const switched = deps({ currentCampaignId: () => active, daysPassed: async () => { active = OTHER; } });
    await dispatchCommittedMessage(message('e2', street), switched);
    const restored = deps({ daysPassed: async () => { useRestoreRevisionStore.getState().bump(); } });
    await dispatchCommittedMessage(message('e3', street), restored);
    const foreign = deps();
    await dispatchCommittedMessage(message('e4', street, OTHER), foreign);
    for (const d of [switched, restored, foreign]) expect(d.encounter).not.toHaveBeenCalled();
  });
});

describe('a planned consequence (#849)', () => {
  const plan = { name: '[EXAMPLE] Debt', text: '[EXAMPLE] They call it in.', in_days: 5 };
  const days = fence('MECHANICS', { state_mutations: [{ field: 'time.days', delta: 7 }, { field: 'reputation.heat', delta: 1 }] });
  const street = fence('ENCOUNTER', { act: 'roll' });
  const order = () => {
    const done: string[] = [];
    const later = (name: string) => vi.fn(() => new Promise<never>((r) => { setTimeout(() => { done.push(name); r([] as never); }, 5); }));
    return { done, d: deps({ mechanics: vi.fn(() => { done.push('mechanics'); }), other: vi.fn(() => { done.push('other'); }), daysPassed: later('days'), encounter: later('encounter'), planConsequence: later('plan') }) };
  };

  it('is sent when the days of its message have passed, with and without an encounter, and says nothing on the card', async () => {
    const { done, d } = order();
    await dispatchCommittedMessage(message('c1', `${fence('CONSEQUENCE', plan)}\n${days}`), d);
    expect(done).toEqual(['mechanics', 'other', 'days', 'plan']);
    expect(vi.mocked(d.planConsequence).mock.calls).toEqual([[CAMPAIGN, plan]]);
    expect(d.onCombatOutcomes).not.toHaveBeenCalled();
    const both = order();
    await dispatchCommittedMessage(message('c2', `${fence('CONSEQUENCE', plan)}\n${street}`), both.d);
    expect(both.done).toEqual(['other', 'days', 'plan', 'encounter']);
  });
  it('is dropped before days or heat of the same message can bring it about', async () => {
    const { done, d } = order();
    await dispatchCommittedMessage(message('c3', `${days}\n${fence('CONSEQUENCE', { drop: '[EXAMPLE] Debt' })}\n${fence('ENCOUNTER', { act: 'bounty', id: '0a1b2c3d', eb: 3 })}`), d);
    expect(done).toEqual(['plan', 'encounter', 'mechanics', 'other']);
    expect(vi.mocked(d.planConsequence).mock.calls).toEqual([[CAMPAIGN, { drop: '[EXAMPLE] Debt' }]]);
  });
  it('is sent once per message, the first readable one, and not for one that nobody can read', async () => {
    const d = deps();
    const msg = message('c4', `${fence('CONSEQUENCE', { ...plan, in_days: 0 })}\n${fence('CONSEQUENCE', plan)}\n${fence('CONSEQUENCE', { ...plan, name: 'Second' })}`);
    for (let i = 0; i < 2; i++) await dispatchCommittedMessage(msg, d);
    await dispatchCommittedMessage(message('c5', fence('CONSEQUENCE', { name: 'x' })), d);
    expect(vi.mocked(d.planConsequence).mock.calls).toEqual([[CAMPAIGN, plan]]);
  });
  it('not after a switch of the campaign or a restored snapshot meanwhile, nor for a message of another campaign', async () => {
    let active: string = CAMPAIGN;
    const text = fence('CONSEQUENCE', plan);
    const switched = deps({ currentCampaignId: () => active, daysPassed: async () => { active = OTHER; } });
    await dispatchCommittedMessage(message('c6', text), switched);
    const restored = deps({ daysPassed: async () => { useRestoreRevisionStore.getState().bump(); } });
    await dispatchCommittedMessage(message('c7', text), restored);
    const foreign = deps();
    await dispatchCommittedMessage(message('c8', text, OTHER), foreign);
    for (const d of [switched, restored, foreign]) expect(d.planConsequence).not.toHaveBeenCalled();
    const dropped = deps({ planConsequence: vi.fn(async () => { useRestoreRevisionStore.getState().bump(); }) });
    await dispatchCommittedMessage(message('c9', `${days}\n${fence('CONSEQUENCE', { drop: 'x' })}`), dropped);
    expect(dropped.mechanics).not.toHaveBeenCalled();
  });
});

// Final review of #642: the rating of the place decides whether the Corporate police come to a fight, and a hazard or a Defense can begin one.
describe('a place in the same message as something that can begin a fight', () => {
  const move = { field: 'location.current', value: '[EXAMPLE] Tower', threat_rating: 'Corporate' };
  const block = fence('MECHANICS', { state_mutations: [{ field: 'hazard.fire.strong', value: 'V' }, move] });
  const slow = (done: string[], name: string, out: unknown, then = () => {}) => vi.fn(() => new Promise<never>((r) => { setTimeout(() => { done.push(name); then(); r(out as never); }, 5); }));
  const spy = (done: string[], name: string) => vi.fn(async () => { done.push(name); return [] as never; });

  it('is reached before the hazard and the netrunning actions are sent', async () => {
    const done: string[] = [];
    const d = deps({ movePlace: slow(done, 'place', []), changeHazards: spy(done, 'hazard'), netrunAction: spy(done, 'netrun') });
    await dispatchCommittedMessage(message('p1', `${block}\n${netrun(2)}`), d);
    expect(done[0]).toBe('place');
    expect([...done].sort()).toEqual(['hazard', 'netrun', 'netrun', 'place']);
  });
  it('holds them back for nothing when it cannot be reached', async () => {
    const d = deps({ movePlace: vi.fn().mockRejectedValue(new Error('x')) });
    await dispatchCommittedMessage(message('p2', `${block}\n${netrun(1)}`), d);
    expect(d.changeHazards).toHaveBeenCalledTimes(1);
    expect(d.netrunAction).toHaveBeenCalledTimes(1);
  });
  it('sends neither once the campaign has changed or a snapshot was restored meanwhile', async () => {
    let active: string = CAMPAIGN;
    const switched = deps({ currentCampaignId: () => active, movePlace: slow([], '', [], () => { active = OTHER; }) });
    const restored = deps({ movePlace: slow([], '', [], () => useRestoreRevisionStore.getState().bump()) });
    await dispatchCommittedMessage(message('p3', `${block}\n${netrun(1)}`), switched);
    await dispatchCommittedMessage(message('p4', `${block}\n${netrun(1)}`), restored);
    for (const d of [switched, restored]) {
      expect(d.changeHazards).not.toHaveBeenCalled();
      expect(d.netrunAction).not.toHaveBeenCalled();
    }
  });
});
