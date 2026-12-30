// @vitest-environment jsdom
// #788: an enemy's Turn on the board, from End Turn to Continue. Invented [EXAMPLE] data; the server is a stub that answers like #787.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { readRestored } from '@/lib/readAgain';
import { dispatchedMessageIds } from '@/lib/chatDispatch';
import { useCampaignStore } from '@/state/campaignStore';
import { useCatalogStore } from '@/state/catalogStore';
import { useChatStore } from '@/state/chatStore';
import { useCombatStore } from '@/state/combatStore';
import { useEnemyTurnStore } from '@/state/enemyTurnStore';
import { useSessionStore } from '@/state/sessionStore';
import { ENEMY_TURN_ERRORS, type EnemyTurnView } from '@shared/combat/enemyTurn';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, SYN_WEAPON_PISTOL } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CombatResult, CombatantView, EncounterView } from '@shared/types/combat';
import { logText, resetBoard } from './__fixtures__/board';
import { goButton } from './__fixtures__/pickOption';
import { CombatPage } from './CombatPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const SESSION = '33333333-3333-4333-8333-333333333333';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const STATUS = {
  hp: { current: 30, max: 40 }, on_fire: false, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } }, critical_injuries: [], death_save_penalty: 0,
  inventory_character_id: null, shields: [], repairs: [], timed_penalties: [], armor_penalty: 0, wound_state: 'light', wound_penalty: 0,
  effective_stats: { REF: 8, DEX: 6, MOVE: 5, EMP: 5, BODY: 6 }, cyberarm: false, weapons: [],
};
const row = (id: string, more: object = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 }, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } },
  stats: { REF: 6, DEX: 6, BODY: 6 }, skills: { Handgun: 4 }, critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, defeated: false, can_dodge: true, defense_spot: null, initiative: 9,
  initiative_roll: null, turn_log: null, grapple: null, prone: false, burning: null, hot_zone: null, breath: null, electric: null, unconscious: false, must_take_cover: false, can_move: true, ...more,
} as unknown as CombatantView);
const ORDER = ['you', 'ganger', 'boss'];
const LINE = 'The ganger levels a gun at you.';
const result = (more: object = {}): CombatResult => ({
  attack: { hit: true, rollResult: 18, dv: 15, d10Roll: 8, stat: 6, skill: 4 }, defense: { mode: 'dv', dv: 15 }, hp_before: 30, hp_after: 26, death_save_required: false,
  damage: { kind: 'attack', location: 'body', raw_damage: 4, armor_sp: 0, penetrating_damage: 4 }, ...more } as unknown as CombatResult);

let container: HTMLElement;
let root: Root;
/** The server's fight. */
let view: EncounterView;
/** What the model answers with next: the Turn, an error, or never. */
let gm: Array<(signal?: AbortSignal) => Promise<unknown>>;
let session: { id: string; campaign_id: string } | null;

/** Every Turn of the server has an id of its own, over all tests. */
let run = 0;
const tid = (version: number) => `t${run}-${version}`;
const message = (content: string) => (session ? { message: { id: `m-${view.enemy_turn!.id}`, campaign_id: A, session_id: SESSION, role: 'assistant', content, metadata: { enemy_turn: true }, created_at: '2026-01-01T00:00:00Z' } } : {});
const answer = (extra: object = {}) => ({ encounter: structuredClone(view), ...extra });
const set = (enemy_turn: EnemyTurnView | null) => { view = { ...view, enemy_turn }; };
const shoots = (more: object = {}, turn: object = {}) => async () => {
  set({ id: tid(view.turn_version), by: view.active_combatant_id!, round: view.round!, step: 'reaction', shot: 1, shots: [], reactions: { dodge: true, shield: 'No shield in hand' },
    intent: { act: 'attack', kind: 'ranged', target: 'you', weapon: SYN_WEAPON_PISTOL.name, distance: 5, area: 'body', attacks: 1, line: LINE, ...more }, ...turn } as EnemyTurnView);
  return answer(message(LINE));
};
const waitsForever = (signal?: AbortSignal) => new Promise((_, no) => { signal?.addEventListener('abort', () => no(new DOMException('x', 'AbortError'))); });
const fails = (text: string, status = 503) => async () => { throw new ApiError(status, text); };

const server = async (url: string, body: { reaction?: 'none' | 'dodge' | 'shield' }, signal?: AbortSignal): Promise<unknown> => {
  const turn = view.enemy_turn!;
  if (url.endsWith('/next-turn')) {
    const at = (ORDER.indexOf(view.active_combatant_id!) + 1) % ORDER.length;
    view = { ...view, active_combatant_id: ORDER[at], turn_version: view.turn_version + 1, round: view.round! + (at === 0 ? 1 : 0), enemy_turn: null };
    return answer();
  }
  if (url.endsWith('/enemy-turn')) return gm.shift()!(signal);
  if (url.endsWith('/react')) {
    const hit = body.reaction !== 'dodge';
    const shots = [...turn.shots, { reaction: body.reaction!, result: result(hit ? {} : { attack: { ...result().attack, hit: false } }) }];
    set({ ...turn, shots, ...(turn.intent.attacks === 2 && shots.length === 1 ? { shot: 2 } : { step: 'story' }) });
    return answer();
  }
  if (url.endsWith('/story')) { set({ ...turn, step: 'told', story: 'It hurts.' }); return answer(message(`${LINE}\n\nIt hurts.`)); }
  if (url.endsWith('/undo')) { view = { ...view, enemy_turn: null, turn_version: view.turn_version + 1 }; return answer(); }
  if (url.endsWith('/stop')) { set(null); return answer(); }
  throw new Error(`[EXAMPLE] ${url}`);
};
const asked = (end: string) => api.post.mock.calls.filter(([url]) => (url as string).endsWith(end));

const click = (el: HTMLElement | null | undefined) => act(async () => { el!.click(); });
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text);
const endTurn = () => container.querySelector<HTMLButtonElement>('[data-end-turn]')!;
const panel = () => container.querySelector<HTMLElement>('[data-stage]');
const stage = () => panel()?.dataset.stage;
const reaction = (r: string) => container.querySelector<HTMLButtonElement>(`[data-reaction="${r}"]`)!;
const yourAction = () => goButton(container).closest<HTMLElement>('div[hidden], .min-h-0.flex-1.flex-col:not(section)')!;
const activate = (id: string) => act(async () => { useCampaignStore.setState({ activeCampaign: { id, name: '[EXAMPLE]' } } as never); });
const open = async (active = 'you') => {
  view = { ...view, active_combatant_id: active };
  await activate(A);
  if (session) act(() => { useSessionStore.setState({ currentSession: session } as never); });
  await act(async () => { root.render(createElement(CombatPage)); });
};

beforeEach(() => {
  vi.clearAllMocks();
  resetBoard();
  run++;
  session = { id: SESSION, campaign_id: A };
  gm = [shoots()];
  view = { id: 'e', campaign_id: A, round: 1, active_combatant_id: 'you', turn_version: 0, order: ORDER, combatants: [row('you', { kind: 'player', weapons: null, sort: 0 }), row('ganger'), row('boss', { sort: 2 })], blast: null, enemy_turn: null } as unknown as EncounterView;
  api.get.mockImplementation(async (url: string) => {
    if (url.includes('/combat-status/')) return { ...STATUS };
    if (url.includes('/encounter/')) return { encounter: url.includes(A) ? structuredClone(view) : null };
    if (url.includes('/api/game/character/')) return { character: { name: '[EXAMPLE] V', role: 'Solo' } };
    throw new Error('[EXAMPLE] not here');
  });
  api.post.mockImplementation(server);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => {
    setCatalogSnapshot({ weapons: [SYN_WEAPON_PISTOL], 'range-table': SYN_RANGE_TABLE } as never);
    useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
    useCombatStore.setState({ status: null, statusFor: null, error: null });
  });
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  act(() => { useCampaignStore.setState({ activeCampaign: null }); useSessionStore.setState({ currentSession: null }); });
  setCatalogSnapshot({});
});

describe('an enemy at 0 HP (#531)', () => {
  const dying = () => { view = { ...view, combatants: view.combatants.map((c) => (c.id === 'ganger' ? { ...c, hp: { current: 0, max: 30 }, death_save_due: true } : c)) }; };
  const saves = (survived: boolean) => {
    api.post.mockImplementation(async (url: string, body: never, signal?: AbortSignal) => {
      if (!url.endsWith('/death-save')) return server(url, body, signal);
      view = { ...view, combatants: view.combatants.map((c) => (c.id === 'ganger' ? { ...c, death_save_due: false, ...(survived ? {} : { dead: true, defeated: true }) } : c)) };
      return { roll: survived ? 2 : 9, target: 6, survived, name: '[EXAMPLE] ganger' };
    });
  };

  it('makes their Death Save first, and then the GM plays them', async () => {
    dying();
    saves(true);
    await open();
    await click(endTurn());
    expect(asked('/death-save')[0][1]).toEqual({ campaign_id: A, combatant_id: 'ganger' });
    expect([asked('/enemy-turn').length, stage()]).toEqual([1, 'ask/1']);
    expect(logText()).toBe('[EXAMPLE] ganger, Death Save: rolled 2, must roll under 6 — SURVIVED');
  });

  it('that dies has no Turn: the GM is not asked, and the player goes on', async () => {
    dying();
    saves(false);
    await open();
    await click(endTurn());
    expect([asked('/enemy-turn').length, stage()]).toEqual([0, 'idle']);
    expect(panel()!.textContent).toContain('They are dead.');
    expect(logText()).toContain('DEAD');
    await click(button('Continue'));
    expect(asked('/next-turn')).toHaveLength(2);
  });

  it('played by hand has the button above the actions, and End Turn waits for it', async () => {
    dying();
    await open('ganger');
    expect(endTurn().disabled).toBe(true);
    expect(panel()!.textContent).toContain('a Death Save comes first');
    await click(button('Play it by hand'));
    saves(true);
    await click(button('Roll Death Save'));
    expect(asked('/death-save')[0][1]).toEqual({ campaign_id: A, combatant_id: 'ganger' });
    expect(endTurn().disabled).toBe(false);
  });
});

it('a Trauma Team medic does not begin by itself, so that their first aid can be played by hand (#542)', async () => {
  view = { ...view, combatants: view.combatants.map((c) => (c.id === 'ganger' ? { ...c, trauma_team: 'medic' } : c)), trauma_team: { tier: 'silver', rounds_left: null, medic: true } };
  await open();
  expect(container.textContent).toContain('Trauma Team is here');
  await click(endTurn());
  expect([asked('/enemy-turn').length, stage()]).toEqual([0, 'idle']);
  expect(panel()!.textContent).toContain('Play them by hand for first aid or the Cryopump');
});

describe('an enemy attacks the player', () => {
  it('from End Turn to Continue: line, reaction, result, story, next enemy', async () => {
    await open();
    expect([stage(), yourAction().hidden]).toEqual([undefined, false]);
    await click(endTurn());
    expect(asked('/enemy-turn')[0][1]).toEqual({ expected_active_id: 'ganger', expected_version: 1, session_id: SESSION });
    expect([stage(), yourAction().hidden, endTurn().disabled]).toEqual(['ask/1', true, true]);
    expect(panel()!.textContent).toContain(LINE);
    expect(panel()!.textContent).toContain('Aimed at you');
    expect(panel()!.textContent).toContain(`${SYN_WEAPON_PISTOL.name} · from 5 m/yds · 2d6 damage against 0 SP`);
    expect(container.textContent).toContain(ENEMY_TURN_ERRORS.OPEN);
    expect(reaction('none').textContent).toMatch(/\d+% to be hit/);
    expect([reaction('none').disabled, reaction('dodge').disabled, reaction('shield').disabled]).toEqual([false, false, true]);
    expect(reaction('shield').textContent).toContain('No shield in hand');
    expect(document.activeElement).toBe(reaction('none'));
    expect(logText()).toBe('');

    await click(reaction('none'));
    expect(asked('/react')[0][1]).toEqual({ id: tid(1), shot: 1, reaction: 'none' });
    expect([stage(), endTurn().disabled]).toEqual(['done', false]);
    expect(panel()!.textContent).toContain('You lose 4 HP');
    expect(logText()).toMatch(/^\[EXAMPLE\] ganger → \[EXAMPLE\] you with Training Sidearm: HIT/);
    expect(logText()).not.toContain('levels a gun');
    expect(useCombatStore.getState().last?.old).toBe(false);
    // One message: the line, then the same one with the story behind it
    expect(asked('/story')).toHaveLength(1);
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual([`${LINE}\n\nIt hurts.`]);
    expect(dispatchedMessageIds.has(`m-${tid(1)}`)).toBe(true);
    expect(panel()!.textContent).not.toContain('It hurts');

    gm = [shoots({ line: 'The boss joins in.' })];
    expect(document.activeElement).toBe(button('Continue'));
    await click(button('Continue'));
    expect([asked('/next-turn').length, stage()]).toEqual([2, 'ask/1']);
    expect(panel()!.textContent).toContain('The boss joins in.');
    await click(reaction('dodge'));
    expect(panel()!.textContent).toContain('You dodge it');
    await click(button('Continue'));
    expect([stage(), yourAction().hidden, asked('/enemy-turn').length]).toEqual([undefined, false, 2]);
    expect(logText().split('\n')).toHaveLength(2);
  });

  it('asks again for the second shot, and says how the first one went', async () => {
    gm = [shoots({ attacks: 2 })];
    await open();
    await click(endTurn());
    expect(panel()!.textContent).toContain('attack 1 of 2');
    await click(reaction('none'));
    expect(stage()).toBe('ask/2');
    expect(panel()!.textContent).toContain('First attack: You lose 4 HP');
    await click(reaction('dodge'));
    expect(asked('/react').map(([, b]) => b.shot)).toEqual([1, 2]);
    expect(stage()).toBe('done');
    expect(logText().split('\n')).toHaveLength(2);
  });

  it('takes the focus to the next question also when it is drawn before the buttons are on again', async () => {
    gm = [shoots({ attacks: 2 })];
    await open();
    await click(endTurn());
    // The fight comes first, the status read after the roll later
    let done!: () => void;
    const late = new Promise<void>((r) => { done = r; });
    const get = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (url: string) => { if (url.includes('/combat-status/')) await late; return get(url); });
    await click(reaction('none'));
    expect([stage(), reaction('none').disabled]).toEqual(['ask/2', true]);
    // A browser takes the focus from a button that goes off; jsdom leaves it there
    const other = document.body.appendChild(document.createElement('button'));
    act(() => { other.focus(); other.remove(); });
    expect(document.activeElement).toBe(document.body);
    await act(async () => { done(); });
    expect(reaction('none').disabled).toBe(false);
    expect(document.activeElement).toBe(reaction('none'));
  });

  it('keeps what was set up in "Your Action"', async () => {
    await open();
    const field = () => container.querySelector<HTMLInputElement>('[aria-label="Luck to spend on this roll"], details summary');
    const before = field();
    expect(before).not.toBeNull();
    await click(endTurn());
    await click(reaction('none'));
    expect(field()).toBe(before);
  });

  it('does not take the focus from somebody who is typing', async () => {
    await open();
    const chat = document.body.appendChild(document.createElement('textarea'));
    chat.focus();
    await act(async () => { await useCombatStore.getState().nextTurn(A); });
    expect(stage()).toBe('ask/1');
    expect(document.activeElement).toBe(chat);
    chat.remove();
  });
});

describe('the GM thinks, or does not answer', () => {
  it('opening the board in the middle of a Turn asks the GM nothing', async () => {
    await open('ganger');
    expect([stage(), asked('/enemy-turn').length]).toEqual(['idle', 0]);
    await click(button('Let the GM play it'));
    expect(stage()).toBe('ask/1');
  });

  it('a Turn that was left at its reaction, or untold, goes on where it was', async () => {
    await shoots()();
    await open('ganger');
    expect([stage(), asked('/enemy-turn').length]).toEqual(['ask/1', 0]);
    await click(reaction('none'));
    expect(asked('/story')).toHaveLength(1);
  });

  it('says that it is thinking; playing by hand ends the question', async () => {
    let signal: AbortSignal | undefined;
    gm = [(s) => { signal = s; return waitsForever(s); }];
    await open();
    await click(endTurn());
    expect([stage(), endTurn().disabled]).toEqual(['thinking', true]);
    expect(panel()!.textContent).toContain('The GM decides what [EXAMPLE] ganger does');
    await click(button('Play it by hand'));
    expect([signal?.aborted, stage(), yourAction().hidden, endTurn().disabled]).toEqual([true, undefined, false, false]);
    expect(container.textContent).toContain('You play the Turn of [EXAMPLE] ganger by hand');
    expect(useCombatStore.getState().actorId).toBe('ganger');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    // The way back, and by hand counts for this Turn only
    gm = [shoots()];
    await click(button('Let the GM play it'));
    expect(stage()).toBe('ask/1');
  });

  it('by hand when the answer was already on its way: what the server stored is read, and the attack taken back', async () => {
    gm = [async (s) => { await shoots()(); return waitsForever(s); }];
    await open();
    await click(endTurn());
    await click(button('Play it by hand'));
    expect(asked('/stop')).toHaveLength(1);
    expect([stage(), yourAction().hidden, view.enemy_turn]).toEqual([undefined, false, null]);
  });

  it('by hand when it was rolled at once: the roll is shown, and stands', async () => {
    gm = [async (s) => { await shoots({}, { step: 'story', shots: [{ reaction: 'none', result: result() }] })(); return waitsForever(s); }];
    await open();
    await click(endTurn());
    await click(button('Play it by hand'));
    expect(asked('/stop')).toHaveLength(0);
    expect(logText().split('\n')).toHaveLength(1);
  });

  it('a reaction this window does not know of is asked when End Turn is refused for it', async () => {
    await open();
    await act(async () => { await shoots()(); });
    api.post.mockImplementationOnce(fails(ENEMY_TURN_ERRORS.OPEN, 409));
    await click(endTurn());
    expect(stage()).toBe('ask/1');
  });

  it('who was played by hand does not act any more in the next Turn', async () => {
    await open('boss');
    await click(button('Play it by hand'));
    expect(useCombatStore.getState().actorId).toBe('boss');
    await click(endTurn());
    expect([view.active_combatant_id, useCombatStore.getState().actorId]).toEqual(['you', '']);
  });

  it('while the dice are on their way it is too late to play it by hand', async () => {
    await open();
    await click(endTurn());
    let roll!: () => void;
    api.post.mockImplementationOnce((url, body) => new Promise((yes) => { roll = () => void server(url, body).then(yes); }));
    await click(reaction('none'));
    expect(button('Play it by hand instead')!.disabled).toBe(true);
    await act(async () => { await useEnemyTurnStore.getState().playByHand(A); });
    await act(async () => { roll(); });
    expect([stage(), asked('/stop').length, logText().split('\n').length]).toEqual(['done', 0, 1]);
  });

  it('a failure is said, with another try and the way by hand', async () => {
    gm = [fails(ENEMY_TURN_ERRORS.GM_DOWN), shoots()];
    await open();
    await click(endTurn());
    expect([stage(), panel()!.querySelector('[role="alert"]')!.textContent]).toEqual(['idle', ENEMY_TURN_ERRORS.GM_DOWN]);
    expect(button('Play it by hand')).toBeDefined();
    await click(button('Try again'));
    expect([stage(), panel()!.querySelector('[role="alert"]')]).toEqual(['ask/1', null]);
  });

  it('by hand before the roll takes the attack back', async () => {
    await open();
    await click(endTurn());
    await click(button('Play it by hand instead'));
    expect(asked('/stop')[0][1]).toEqual({ id: tid(1) });
    expect([stage(), endTurn().disabled, logText()]).toEqual([undefined, false, '']);
  });

  it('a roll whose answer got lost is shown all the same', async () => {
    await open();
    await click(endTurn());
    api.post.mockImplementationOnce(async (url, body) => { await server(url, body); throw new TypeError('Failed to fetch'); });
    await click(reaction('none'));
    expect(stage()).toBe('done');
    expect(logText()).toContain('HIT');
  });

  it('somebody Unconscious is passed over without the GM', async () => {
    view = { ...view, combatants: view.combatants.map((c) => (c.id === 'ganger' ? { ...c, unconscious: true } : c)) };
    await open();
    await click(endTurn());
    expect([stage(), asked('/enemy-turn').length]).toEqual(['idle', 0]);
    expect(panel()!.textContent).toContain('no Action');
    await click(button('Continue'));
    expect(view.active_combatant_id).toBe('boss');
  });
});

describe('without a roll or a chat', () => {
  it('something else is only read, and an Action can be given by hand', async () => {
    session = null;
    gm = [async () => { await shoots({ act: 'other', kind: undefined, target: undefined, line: 'The ganger backs away.' }, { step: 'told', reactions: undefined })(); return answer(); }];
    await open();
    await click(endTurn());
    expect(asked('/enemy-turn')[0][1]).not.toHaveProperty('session_id');
    expect(stage()).toBe('done');
    expect(panel()!.textContent).toContain('The ganger backs away.');
    expect([logText(), asked('/story').length, useChatStore.getState().messages.length]).toEqual(['[EXAMPLE] ganger holds back.', 0, 0]);
    await click(button('Give them an Action by hand'));
    expect(yourAction().hidden).toBe(false);
  });
});

describe('late answers', () => {
  it('of a campaign the player has left change nothing', async () => {
    let done!: () => void;
    gm = [() => new Promise((yes) => { done = () => void shoots()().then(yes); })];
    await open();
    await click(endTurn());
    await activate(B);
    // Its question is not the one that playing by hand ends in the campaign that is open now
    view = { ...view, campaign_id: B };
    await act(async () => { useCombatStore.getState().applyEncounter(structuredClone(view)); await useEnemyTurnStore.getState().playByHand(B); });
    expect((api.post.mock.calls.find(([url]) => (url as string).endsWith('/enemy-turn'))![2] as AbortSignal).aborted).toBe(false);
    act(() => { useCombatStore.getState().applyEncounter(null); useEnemyTurnStore.setState({ byHand: '' }); });
    await act(async () => { done(); });
    expect(useCombatStore.getState().encounter).toBeNull();
    expect(useChatStore.getState().messages).toEqual([]);
    expect(useEnemyTurnStore.getState()).toMatchObject({ busy: null, error: null, byHand: '' });
  });

  it('of a story after the next Turn began only reach the chat', async () => {
    await open();
    await click(endTurn());
    let tell!: () => void;
    const late = api.post.getMockImplementation()!;
    api.post.mockImplementation((url: string, body: never, signal?: AbortSignal) => {
      if (!url.endsWith('/story')) return late(url, body, signal);
      const old = structuredClone(view);
      return new Promise((yes) => { tell = () => yes({ encounter: old, message: { id: `m-${tid(1)}`, campaign_id: A, session_id: SESSION, role: 'assistant', content: 'Late.', created_at: '' } }); });
    });
    await click(reaction('none'));
    gm = [shoots({ line: 'The boss joins in.' })];
    await click(button('Continue'));
    await act(async () => { tell(); });
    expect([stage(), useCombatStore.getState().encounter?.active_combatant_id]).toEqual(['ask/1', 'boss']);
    expect(useChatStore.getState().messages.map((m) => m.content)).toEqual(['Late.', LINE]);
    expect(logText().split('\n')).toHaveLength(1);
  });

  it('of a story that brings the next enemy\'s roll along: each roll once in the log', async () => {
    await open();
    await click(endTurn());
    let tell!: () => void;
    api.post.mockImplementation((url: string, body: never, signal?: AbortSignal) => (
      url.endsWith('/story') && !tell ? new Promise((yes) => { tell = () => yes(answer()); }) : server(url, body, signal)));
    await click(reaction('none'));
    gm = [shoots({ line: 'The boss joins in.' }, { step: 'told', shots: [{ reaction: 'none', result: result() }] })];
    await click(button('Continue'));
    expect(logText().split('\n')).toHaveLength(2);
    await act(async () => { tell(); });
    expect(logText().split('\n')).toHaveLength(2);
  });

  it('a story of the session before does not land in a new chat', () => {
    useSessionStore.setState({ currentSession: null } as never);
    useChatStore.getState().receiveMessage(A, { id: 'x', campaign_id: A, session_id: SESSION, role: 'assistant', content: 'x', created_at: '' });
    expect(useChatStore.getState().messages).toEqual([]);
  });

  it('a message of a session that is not on screen waits for its own', () => {
    useSessionStore.setState({ currentSession: { id: 'other' } } as never);
    useChatStore.getState().receiveMessage(A, { id: 'x', campaign_id: A, session_id: SESSION, role: 'assistant', content: 'x', created_at: '' });
    expect(useChatStore.getState().messages).toEqual([]);
  });
});

describe('undo (#789)', () => {
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const inDialog = (text: string) => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === text)!;

  it('asks first, then takes the lines of the Turn and the result away; the enemy waits for the button', async () => {
    view = { ...view, undo: true } as EncounterView;
    await open();
    act(() => { useCombatStore.getState().addLogEntry('mine', A); });
    await click(endTurn());
    expect(button('Undo Turn')!.disabled).toBe(false); // also while the reaction waits
    await click(reaction('none'));
    act(() => { useChatStore.setState({ messages: [{ id: 'm', session_id: 'older' }] as never }); });
    const loadHistory = vi.spyOn(useChatStore.getState(), 'loadHistory').mockResolvedValue(undefined);
    useChatStore.setState({ loadHistory });
    await click(button('Undo Turn'));
    expect(dialog()!.textContent).toContain('Take back the Turn of [EXAMPLE] ganger?');
    expect(dialog()!.textContent).toContain('The same dice come again');
    expect(asked('/undo')).toHaveLength(0);
    await click(inDialog('Undo Turn'));
    expect(asked('/undo')[0][1]).toEqual({ expected_active_id: 'ganger', expected_version: 1, session_id: SESSION });
    expect(dialog()).toBeNull();
    expect(logText().split('\n')).toEqual(['The Turn of [EXAMPLE] ganger was taken back.', 'mine']);
    expect(useCombatStore.getState().last).toBeNull();
    expect(loadHistory).toHaveBeenCalledWith(A, 'older');
    expect([stage(), asked('/enemy-turn').length]).toEqual(['idle', 1]);
  });

  it('takes the result of a Death Save off the screen too', async () => {
    view = { ...view, undo: true } as EncounterView;
    const get = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (url: string) => (url.includes('/combat-status/') ? { ...STATUS, hp: { current: 0, max: 40 } } : get(url)));
    api.post.mockImplementation(async (url: string, body: never) => (url.endsWith('/death-save') ? { roll: 9, target: 6, survived: false } : server(url, body)));
    await open();
    await click(button('Roll Death Save'));
    const save = () => container.querySelector('[aria-label="Death Save"]')!.textContent;
    expect(save()).toContain('rolled 9');
    await click(button('Undo Turn'));
    await click(inDialog('Undo Turn'));
    expect(save()).not.toContain('rolled 9');
  });

  it('the refusal of a waiting blast does not come back with the next one', async () => {
    const waits = (id: string) => ({ ...view, blast: { id, attacker_id: 'you', attacker: '[EXAMPLE] you', weapon: '[EXAMPLE] Tube', total: 12 } }) as EncounterView;
    view = waits('one');
    await open();
    api.post.mockRejectedValueOnce(new ApiError(429, 'Too many requests'));
    await click([...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith('It goes off')));
    expect(container.textContent).toContain('Too many requests');
    act(() => { useCombatStore.getState().applyEncounter({ ...view, blast: null } as EncounterView); });
    act(() => { useCombatStore.getState().applyEncounter(waits('two')); });
    expect(container.textContent).toContain('A blast is still to go off');
    expect(container.textContent).not.toContain('Too many requests');
  });

  it('says why not in the dialog, and is off without a Turn to undo or while the GM thinks or writes', async () => {
    view = { ...view, undo: true } as EncounterView;
    gm = [waitsForever];
    await open();
    await click(button('Undo Turn'));
    api.post.mockRejectedValueOnce(new ApiError(409, 'Nothing has happened'));
    await click(inDialog('Undo Turn'));
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe('Nothing has happened');
    await click(inDialog('Keep it'));
    expect(dialog()).toBeNull();
    act(() => { useChatStore.setState({ isStreaming: true }); });
    expect(button('Undo Turn')!.disabled).toBe(true);
    act(() => { useChatStore.setState({ isStreaming: false }); });
    await click(endTurn());
    expect([stage(), button('Undo Turn')!.disabled]).toEqual(['thinking', true]);
    act(() => { useCombatStore.getState().applyEncounter({ ...view, active_combatant_id: 'you', undo: false } as EncounterView); });
    expect(button('Undo Turn')!.disabled).toBe(true);
    act(() => { useCombatStore.getState().applyEncounter({ ...view, round: null } as EncounterView); });
    expect(button('Undo Turn')).toBeUndefined();
  });
});

it('a restored snapshot that is in an enemy\'s Turn waits for the button; the next enemy comes by themselves again (#812)', async () => {
  await open('you');
  view = { ...view, active_combatant_id: 'ganger', turn_version: view.turn_version + 5 };
  await act(async () => { await readRestored(A); });
  expect([asked('/enemy-turn').length, stage() !== undefined]).toEqual([0, true]);
  await click(endTurn());
  expect(view.active_combatant_id).toBe('boss');
  expect(asked('/enemy-turn')).toHaveLength(1);
});
