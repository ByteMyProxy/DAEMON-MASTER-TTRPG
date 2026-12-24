// @vitest-environment jsdom
// #652: Interface Checks roll on the server (wound term), from both netrunning panels.
// Network calls are stubs; names and numbers are invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { InterfaceAbilitiesPanel } from './InterfaceAbilitiesPanel';
import { ICEEncounterPanel } from './ICEEncounterPanel';
import { useCombatStore } from '@/state/combatStore';
import { NETRUN_KEYWORDS } from '@/lib/chatDispatch';
import { dispatchNetrunAction, SCANNER_LABEL, useNetrunningStore } from '@/state/netrunningStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useCatalogStore } from '@/state/catalogStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_ICE, SYN_PROGRAM_ATTACKER_NODAMAGE, SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_BOOSTER } from '@shared/data/__fixtures__/syntheticCatalog';
import { NETRUN_ERRORS } from '@shared/netrunning/rules';
import { useDiceStore } from '@/state/diceStore';
import type { Campaign } from '@shared/types/campaign';
import type { ICENode, NetrunState } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const ICE = { id: 'ice-0-0', name: '[EXAMPLE] Hound', type: 'hellhound', status: 'active', per: 4, spd: 6, atk: 6, def: 2, rez: { current: 20, max: 20 } } as unknown as ICENode;
const WOUND = { source: 'wound', label: 'Seriously Wounded', value: -2 };
const ANSWER = { d10Roll: 5, total: 9, critical: false, fumble: false, stat: 0, skill: 6, modifier: -2, applied_modifiers: [WOUND] };

const dive = (over: Partial<NetrunState> = {}) => ({
  active: true, brain_damage: 0, current_floor: 0, encounter_log: [], interface_rank: 6, net_actions_remaining: 3, status_effects: [],
  floors: [{ level: '1', ice: [ICE] }], programs: [], ...over,
}) as unknown as NetrunState;
const pending = () => useDiceStore.getState().pendingRoll;
const rollBodies = () => api.post.mock.calls.filter(([url]) => url === '/api/game/roll').map(([, body]) => body);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

let container: HTMLElement;
let root: Root;
const buttons = (text: string) => [...container.querySelectorAll('button')].filter((b) => b.textContent!.includes(text));
const click = (text: string) => act(async () => { buttons(text)[0].click(); });

const panels = (netBlocked: string | null) => act(() => {
  root.render(createElement('div', null,
    createElement(InterfaceAbilitiesPanel, { interfaceRank: 6, netBlocked }),
    createElement(ICEEncounterPanel, { ice: ICE, lastRoll: null, netBlocked })));
});
beforeEach(() => {
  api.get.mockReset();
  api.post.mockReset();
  useCampaignStore.setState({ activeCampaign: { id: A } as Campaign });
  useDiceStore.setState({ pendingRoll: null });
  useNetrunningStore.setState({ state: dive(), loading: false, error: null, lastRoll: null, lastScan: null, scanError: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  panels(null);
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.restoreAllMocks();
});

describe('netrunning panels (#652)', () => {
  it('#561: when no NET Action can be spent nothing is usable', () => {
    panels(NETRUN_ERRORS.NO_NET_ACTIONS);
    for (const b of ['Attack', 'Slide', 'Backdoor', 'Virus', 'Zap']) expect(buttons(b)[0].disabled).toBe(true);
    expect(buttons('Defend')).toEqual([]); // #565: the server rolls the ICE's attack
    expect(buttons('Initiative')).toEqual([]); // #562: the server rolls the ambush
  });

  describe('Backdoor (#573)', () => {
    const gate = (over = {}) => [{ level: '1', floor_type: 'password', ice: [], dv: 9, ...over }] as never;
    const backdoor = () => buttons('Backdoor')[0];

    it('is one server roll: no total or DV is sent, the answer opens the floor', async () => {
      act(() => useNetrunningStore.setState({ state: dive({ floors: gate() }) }));
      api.post.mockResolvedValue({ result: { success: true, log: 'x', roll: ANSWER }, netrun_state: dive({ floors: gate({ opened: true }) }) });
      await click('Backdoor');
      expect(api.post.mock.calls).toEqual([[`/api/netrunning/abilities/backdoor/${A}`, {}]]);
      expect(backdoor().title).toBe(NETRUN_ERRORS.NO_PASSWORD);
      expect(pending()).toBeNull();
    });

    it('says why it cannot be used: no closed Password here, or no DV without the rulebook table', () => {
      expect([backdoor().disabled, backdoor().title]).toEqual([true, NETRUN_ERRORS.NO_PASSWORD]);
      act(() => useNetrunningStore.setState({ state: dive({ floors: gate({ dv: undefined }) }) }));
      expect([backdoor().disabled, backdoor().title]).toEqual([true, NETRUN_ERRORS.DV_UNKNOWN]);
      act(() => useNetrunningStore.setState({ state: dive({ floors: gate() }) }));
      expect(backdoor().disabled).toBe(false);
    });

    it('the GM fence is the intent only, whatever total it claims', async () => {
      useNetrunningStore.setState({ state: dive({ floors: gate() }) });
      api.post.mockResolvedValue({ result: { success: false, log: 'x', roll: ANSWER }, netrun_state: dive({ floors: gate() }) });
      await act(() => dispatchNetrunAction(A, { action: 'interface_ability', payload: { ability: 'backdoor', player_roll: 60, target_roll: 1 } }));
      expect(api.post.mock.calls).toEqual([[`/api/netrunning/abilities/backdoor/${A}`, {}]]);
    });

    it('password_known works without a run, and needs a floor', async () => {
      useNetrunningStore.setState({ state: null });
      api.post.mockResolvedValue({ architecture: 'net', netrun_state: null });
      api.get.mockResolvedValue({ architectures: [] });
      await act(() => dispatchNetrunAction(A, { action: 'password_known', payload: { level: '2', architecture: 'net' } }));
      await act(() => dispatchNetrunAction(A, { action: 'password_known', payload: { level: 2 } }));
      expect(api.post.mock.calls).toEqual([[`/api/netrunning/password-known/${A}`, { level: '2', architecture: 'net' }]]);
    });
  });

  it('#574: every ability is one server roll and injects no chip', async () => {
    api.post.mockResolvedValue({ result: { success: true, log: 'x', roll: ANSWER }, netrun_state: dive() });
    await click('Cloak');
    expect(api.post.mock.calls).toEqual([[`/api/netrunning/abilities/cloak/${A}`, {}]]);
    expect(useNetrunningStore.getState().lastRoll).toMatchObject({ label: 'Cloak', total: 9, modifiers: [WOUND] });
    expect(useNetrunningStore.getState().lastRoll).not.toHaveProperty('hit');
    expect(pending()).toBeNull();
  });

  it('#574: an ability with nothing to act on here is disabled and says why', () => {
    const why = (name: string) => { const b = buttons(name).find((e) => e.textContent!.startsWith(name))!; return [b.disabled, b.title]; };
    expect(why('Eye-Dee')).toEqual([true, NETRUN_ERRORS.NO_FILE]);
    expect(why('Control')).toEqual([true, NETRUN_ERRORS.NO_NODE]);
    expect(why('Pathfinder')).toEqual([true, NETRUN_ERRORS.NOTHING_BELOW]);
    expect(why('Virus')).toEqual([true, NETRUN_ERRORS.NO_VIRUS]);
    expect(why('Cloak')).toEqual([false, '']);
  });

  it('#574: a held Control Node has one button per device, none after its use this Turn', async () => {
    const node = (over = {}) => [{ level: '1', floor_type: 'control_node', ice: [], controls: ['[EXAMPLE] Turret', '[EXAMPLE] Door'], control: { by: 'runner', check: 12 }, ...over }] as never;
    act(() => useNetrunningStore.setState({ state: dive({ floors: node() }) }));
    api.post.mockResolvedValue({ netrun_state: dive({ floors: node({ operated: true }) }) });
    await click('Turret');
    expect(api.post.mock.calls).toEqual([[`/api/netrunning/operate-node/${A}`, { level: '1', device: '[EXAMPLE] Turret' }]]);
    expect(buttons('Door')[0].title).toBe(NETRUN_ERRORS.NODE_USED);
    act(() => useNetrunningStore.setState({ state: dive({ floors: node({ controls: [], control: { by: '[EXAMPLE] Rival', check: 9 } }) }) }));
    expect(buttons('Operate')).toEqual([]);
  });

  it('#574: a priced Virus shows what it does and its progress, never the DV; work and drop post', async () => {
    const virus = { changes: [{ text: '[EXAMPLE] the lights go pink' }], dv: 27, cost: 5, spent: 2 };
    act(() => useNetrunningStore.setState({ state: dive({ virus }) }));
    const box = container.querySelector('[aria-label="Virus"]')!;
    expect(box.textContent).toContain('the lights go pink');
    expect(box.textContent).toContain('2 of 5 NET Actions done');
    expect(container.textContent).not.toContain('27');
    api.post.mockResolvedValue({ result: { log: 'x' }, netrun_state: dive({ virus: { ...virus, spent: 3 } }) });
    await click('Work 1');
    expect(useNetrunningStore.getState().lastRoll).toBeNull(); // not finished: no roll yet
    await click('Work all');
    api.post.mockResolvedValue({ netrun_state: dive() });
    await click('Drop');
    expect(api.post.mock.calls).toEqual([[`/api/netrunning/virus/work/${A}`, { net_actions: 1 }], [`/api/netrunning/virus/work/${A}`, {}], [`/api/netrunning/virus/drop/${A}`, {}]]);
    expect(container.querySelector('[aria-label="Virus"]')).toBeNull();
  });

  it('#564: the badge shows a Rezzed Booster by its catalog text, on its own ability only', () => {
    const row = SYN_PROGRAM_BOOSTER;
    setCatalogSnapshot({ programs: [row] } as never);
    const copy = (id: string, status: string) => ({ id, name: row.name, type: 'booster', active: false, status });
    act(() => {
      useCatalogStore.setState({ snapshotVersion: 'test-564' });
      useNetrunningStore.setState({ state: dive({ programs: [copy('p1', 'rezzed'), copy('p2', 'rezzed'), copy('p3', 'ready')] as never }) });
    });
    expect(buttons('Pathfinder')[0].textContent).toContain('+6');
    expect(buttons('Backdoor')[0].textContent).not.toContain('+');
  });

  describe('attacks are rolled by the server (#565)', () => {
    const copy = (id: string, row: { name: string }, status = 'ready') => ({ id, name: row.name, type: 'attacker', active: false, status });
    const RESULT = {
      result: { success: true, iceRoll: 7, damage: 4, log: '', roll: { d10Roll: 5, total: 11, critical: false, fumble: false, modifier: 0, applied_modifiers: [] } },
      netrun_state: dive({ net_actions_remaining: 2 }),
    };
    const load = (...programs: unknown[]) => {
      setCatalogSnapshot({ programs: [SYN_PROGRAM_ATTACKER_SIMPLE, SYN_PROGRAM_ATTACKER_NODAMAGE] } as never);
      act(() => {
        useCatalogStore.setState({ snapshotVersion: 'test-565' });
        useNetrunningStore.setState({ state: dive({ programs: programs as never }) });
      });
      api.post.mockResolvedValue(RESULT);
    };

    it('Attack names the program copy and the ICE, sends no roll and shows both totals', async () => {
      load(copy('p1', SYN_PROGRAM_ATTACKER_SIMPLE, 'spent'), copy('p2', SYN_PROGRAM_ATTACKER_SIMPLE));
      await click('Attack');
      expect(api.post.mock.calls).toEqual([[`/api/netrunning/ice-action/${A}`, {
        iceId: 'ice-0-0', action: 'attack', programId: 'p2', programName: SYN_PROGRAM_ATTACKER_SIMPLE.name,
      }]]);
      expect(useNetrunningStore.getState()).toMatchObject({ state: { net_actions_remaining: 2 }, lastRoll: { total: 11, dv: 7, hit: true } });
      expect(pending()).toBeNull();
    });

    it('several ready: pick one', async () => {
      load(copy('p1', SYN_PROGRAM_ATTACKER_SIMPLE), copy('p2', SYN_PROGRAM_ATTACKER_SIMPLE));
      await click('Attack');
      expect(api.post).not.toHaveBeenCalled();
      await act(async () => { buttons(SYN_PROGRAM_ATTACKER_SIMPLE.name)[1].click(); });
      expect(api.post.mock.calls[0][1]).toMatchObject({ programId: 'p2' });
    });

    it('a program that cannot hurt Black ICE is not offered, and the button says why', () => {
      load(copy('p1', SYN_PROGRAM_ATTACKER_NODAMAGE));
      expect(buttons('Attack')[0]).toMatchObject({ disabled: true, title: NETRUN_ERRORS.ATTACK_UNKNOWN });
    });

    it.each([0, 1])('both Zap buttons attack at once (%i); without ICE in reach the ability is off', async (at) => {
      load();
      await act(async () => { buttons('Zap')[at].click(); });
      expect(api.post.mock.calls).toEqual([[`/api/netrunning/ice-action/${A}`, { iceId: 'ice-0-0', action: 'zap' }]]);
      act(() => useNetrunningStore.setState({ state: dive({ floors: [{ level: '1', ice: [] }] as never }) }));
      expect(buttons('Zap')[0]).toMatchObject({ disabled: true, title: NETRUN_ERRORS.NO_ICE });
    });
  });

  it.each([
    ['a natural 1 that still hits', { hit: true, fumble: true }, 'HIT'],
    ['a natural 10 that misses', { hit: false, crit: true }, 'MISS'],
    ['a fumble without a known result', { fumble: true }, 'FUMBLE'],
  ])('#565: the roll card says what happened, also with no ICE left: %s', (_name, over, badge) => {
    const block = { label: '[EXAMPLE] Attack', total: 9, stat: 0, skill: 6, modifier: 0, d10: 1, crit: false, fumble: false, ...over };
    act(() => root.render(createElement(ICEEncounterPanel, { ice: null, lastRoll: block as never, netBlocked: null })));
    expect(container.textContent).toContain('No Active Threat');
    expect(container.textContent!.match(/HIT|MISS|CRITICAL|FUMBLE/g)).toEqual([badge]);
  });

  it('#566: the class badge is the catalog\'s; without the row there is none', () => {
    const show = (type: string) => act(() => root.render(createElement(ICEEncounterPanel, { ice: { ...ICE, type } as ICENode, lastRoll: null, netBlocked: null })));
    setCatalogSnapshot({ programs: [{ ...SYN_ICE.hellhound, class: 'Anti-Program Black ICE' }] } as never);
    act(() => useCatalogStore.setState({ snapshotVersion: 'test-566' }));
    show('hellhound');
    expect(container.textContent).toContain('anti program');
    show('killer');
    expect(container.textContent).not.toContain('anti');
  });

  describe('Slide and Scanner are rolled by the server (#572)', () => {
    const ROLL = { d10Roll: 5, total: 11, critical: false, fumble: false, modifier: 0, applied_modifiers: [] };
    const slid = (success: boolean) => ({ result: { success, iceRoll: 7, playerTotal: 11, log: '', roll: ROLL }, netrun_state: dive({ net_actions_remaining: 2 }) });
    const at = (levels: string[], current_floor: number, over: Partial<NetrunState> = {}) =>
      act(() => useNetrunningStore.setState({ state: dive({ floors: levels.map((level) => ({ level, ice: [ICE] })) as never, current_floor, ...over }) }));

    it('one floor next door: Slide goes there at once, sends no roll and re-reads the HP', async () => {
      const fetchStatus = vi.fn().mockResolvedValue(undefined);
      useCombatStore.setState({ fetchStatus });
      at(['1', '2'], 0);
      api.post.mockResolvedValue(slid(true));
      await click('Slide');
      expect(api.post.mock.calls).toEqual([[`/api/netrunning/ice-action/${A}`, { action: 'slide', iceId: 'ice-0-0', floor: 1 }]]);
      expect(useNetrunningStore.getState()).toMatchObject({ state: { net_actions_remaining: 2 }, lastRoll: { total: 11, dv: 7, hit: true } });
      expect(fetchStatus).toHaveBeenCalled();
      expect(pending()).toBeNull();
    });

    it('two floors next door: the player picks one', async () => {
      at(['1', '2', '3'], 1);
      api.post.mockResolvedValue(slid(false));
      await click('Slide');
      expect(api.post).not.toHaveBeenCalled();
      expect(buttons('to floor').map((b) => b.textContent)).toEqual(['Up to floor 1', 'Down to floor 3']);
      await click('Down to floor 3');
      expect(api.post.mock.calls[0][1]).toEqual({ action: 'slide', iceId: 'ice-0-0', floor: 2 });
      expect(buttons('to floor')).toEqual([]);
    });

    it('it is off without a floor to go to and after a try, and says why', () => {
      expect(buttons('Slide')[0]).toMatchObject({ disabled: true, title: NETRUN_ERRORS.SLIDE_NOWHERE });
      at(['1', '2'], 0, { slide_failed_this_turn: true });
      expect(buttons('Slide')[0]).toMatchObject({ disabled: true, title: NETRUN_ERRORS.SLIDE_USED });
    });

    it.each([[true, 'ESCAPED'], [false, 'CAUGHT']])('the roll card of a Slide (%s) says %s', (hit, word) => {
      const block = { label: 'Slide vs [EXAMPLE] Hound PER', total: 9, stat: 0, skill: 6, modifier: 0, d10: 5, crit: false, fumble: false, hit };
      act(() => root.render(createElement(ICEEncounterPanel, { ice: null, lastRoll: block as never, netBlocked: null })));
      expect(container.textContent!.match(/HIT|MISS|ESCAPED|CAUGHT/g)).toEqual([word]);
    });

    const scanned = { roll: ROLL, rank: 6, architectures: [{ name: 'net', display: '[EXAMPLE] Tower' }, { name: '[EXAMPLE] Annex' }] };

    it('Scanner sends no number, lists what is placed and gives the GM the roll card', async () => {
      api.post.mockResolvedValue({ ...scanned, netrun_state: dive({ net_actions_remaining: 0 }) });
      await click('Scanner');
      expect(api.post.mock.calls).toEqual([[`/api/netrunning/abilities/scanner/${A}`, {}]]);
      expect(container.querySelector('[role="status"]')!.textContent).toContain('[EXAMPLE] Tower, [EXAMPLE] Annex');
      expect(pending()).toMatchObject({ label: SCANNER_LABEL, total: 11, skill: 6 });
      expect(useNetrunningStore.getState().state!.net_actions_remaining).toBe(0);
    });

    it('a refused Scanner check says so at its button only and does not follow the player to another campaign', async () => {
      api.post.mockRejectedValueOnce(new ApiError(409, NETRUN_ERRORS.MEAT_USED));
      await click('Scanner');
      expect([...container.querySelectorAll('[role="alert"]')].map((e) => e.textContent)).toEqual([NETRUN_ERRORS.MEAT_USED]);
      expect(useNetrunningStore.getState().error).toBeNull();
      expect(pending()).toBeNull();
      act(() => useCampaignStore.setState({ activeCampaign: { id: B } as Campaign }));
      expect(container.querySelector('[role="alert"]')).toBeNull();
    });

    it('Scanner is off with the reason when no Meat Action is possible', () => {
      act(() => root.render(createElement(InterfaceAbilitiesPanel, { interfaceRank: 6, netBlocked: null, meatBlocked: '[EXAMPLE] blind' })));
      expect(buttons('Scanner')[0]).toMatchObject({ disabled: true, title: '[EXAMPLE] blind' });
      expect(buttons('Cloak')[0].disabled).toBe(false);
    });
  });

  it('#574: one request at a time', async () => {
    const answer = deferred<unknown>();
    api.post.mockReturnValue(answer.promise);
    act(() => { buttons('Cloak')[0].click(); });
    expect(buttons('Cloak')[0].disabled).toBe(true);
    await act(async () => { answer.resolve({ result: { success: true, log: 'x', roll: ANSWER }, netrun_state: dive() }); });
    expect(buttons('Cloak')[0].disabled).toBe(false);
  });
});

describe('GM netrun fences (#652)', () => {
  it('#565: attack and Zap fences carry the intent only', async () => {
    api.get.mockResolvedValue({ state: dive() });
    api.post.mockResolvedValue({});
    const fence = (payload: Record<string, unknown>) => dispatchNetrunAction(A, { action: 'ice_combat', payload });
    await fence({ action: 'attack', program_name: '[EXAMPLE] Sword', ice_id: 'ice-0-0', player_roll: 60 });
    await fence({ action: 'zap' });
    await fence({ action: 'slide', ice_id: 'ice-0-0', player_roll: 9 }); // #572: an old total is ignored
    expect(api.post.mock.calls.map(([url, body]) => [url, body])).toEqual([
      { action: 'attack', programName: '[EXAMPLE] Sword', iceId: 'ice-0-0' }, { action: 'zap' }, { action: 'slide', iceId: 'ice-0-0' },
    ].map((body) => [`/api/netrunning/ice-action/${A}`, body]));
    expect(pending()).toBeNull();
  });

  it('#565: the old defend and damage fences, a bad ICE id and a Zap as an ability do nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const payload of [{ action: 'defend', player_roll: 9 }, { action: 'damage', player_roll: 9 }, { action: 'zap', ice_id: 'Raven' }]) {
      await dispatchNetrunAction(A, { action: 'ice_combat', payload });
    }
    await dispatchNetrunAction(A, { action: 'interface_ability', payload: { ability: 'zap', player_roll: 9, target_roll: 5 } });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('#572: a Slide fence names the floor by its level; another floor posts nothing, and the HP is re-read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchStatus = vi.fn().mockResolvedValue(undefined);
    useCombatStore.setState({ fetchStatus });
    const state = dive({ floors: ['1', '2', '3', '4'].map((level) => ({ level, ice: [] })) as never, current_floor: 1 });
    useNetrunningStore.setState({ state });
    api.get.mockResolvedValue({ state });
    api.post.mockResolvedValue({});
    await dispatchNetrunAction(A, { action: 'ice_combat', payload: { action: 'slide', level: '4' } });
    expect(api.post).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    await dispatchNetrunAction(A, { action: 'ice_combat', payload: { action: 'slide', level: 3 } });
    expect(api.post.mock.calls).toEqual([[`/api/netrunning/ice-action/${A}`, { action: 'slide', floor: 2 }]]);
    expect(fetchStatus).toHaveBeenCalledWith(A);
  });

  it('#572: a Scanner fence works without a run, leaves the last log and sets a card the chat reads as netrunning', async () => {
    const over = dive({ active: false });
    useNetrunningStore.setState({ state: over });
    api.post.mockResolvedValue({ roll: ANSWER, rank: 6, architectures: [] });
    await dispatchNetrunAction(A, { action: 'interface_ability', payload: { ability: 'scanner' } });
    expect(api.post.mock.calls).toEqual([[`/api/netrunning/abilities/scanner/${A}`, {}]]);
    expect(useNetrunningStore.getState()).toMatchObject({ state: over, lastScan: { total: 9, architectures: [] } });
    expect(pending()?.label).toBe(SCANNER_LABEL);
    expect(SCANNER_LABEL).toMatch(NETRUN_KEYWORDS);
    api.post.mockClear();
    await dispatchNetrunAction(B, { action: 'interface_ability', payload: { ability: 'scanner' } });
    expect(api.post).not.toHaveBeenCalled();
  });

  it('#565: move_floor goes to the floor it names, not to the first one below', async () => {
    useNetrunningStore.setState({ state: dive({ floors: ['0', '1', '2a', '2b'].map((level) => ({ level, ice: [] })) as never, current_floor: 1 }) });
    api.post.mockResolvedValue({ state: dive({ current_floor: 3 }) });
    await dispatchNetrunAction(A, { action: 'move_floor', payload: { level: '2b' } });
    expect(api.post).toHaveBeenCalledWith(`/api/netrunning/navigate/${A}`, { targetIndex: 3 });
  });

  it.each([
    ['ice_combat', { action: 'zap' }, 'ZAP: You 9'],
    ['interface_ability', { ability: 'interface_check', player_roll: 9, target_roll: 5 }, 'INTERFACE: Player 9'],
    ['interface_ability', { ability: 'cloak' }, 'CLOAK: You 9'],
    ['interface_ability', { ability: 'virus' }, 'VIRUS: You 9'],
    ['virus_offer', { changes: [], dv: 9, net_actions: 2 }, 'VIRUS: It takes 2'],
    ['virus_removed', { id: 'v1' }, 'VIRUS: One of yours'],
    ['operate_node', { level: '1' }, 'CONTROL: You operate'],
    ['interface_ability', { ability: 'backdoor' }, 'BACKDOOR: You 9'],
    ['password_known', { level: '1' }, 'PASSWORD: You know'],
    ['end_turn', {}, ''],
  ])('%s: an answer after a campaign switch leaves the other campaign its dive and injects no chip', async (action, payload, line) => {
    const late = dive({ encounter_log: [line] as never, interface_rank: 2 });
    const other = dive({ interface_rank: 9 });
    const switched = () => {
      if (useCampaignStore.getState().activeCampaign?.id === B) return;
      useCampaignStore.setState({ activeCampaign: { id: B } as Campaign });
      useNetrunningStore.setState({ state: other });
    };
    api.get.mockImplementation(async (url: string) => { if (url.includes(B)) return { state: other }; switched(); return { state: late }; });
    api.post.mockImplementation(async () => { if (['end_turn', 'operate_node'].includes(action) || (action === 'interface_ability' && payload.ability !== 'interface_check')) switched(); return { netrun_state: late, result: { success: true, roll: ANSWER } }; });
    await dispatchNetrunAction(A, { action, payload });
    await vi.waitFor(() => expect(useNetrunningStore.getState()).toMatchObject({ state: other, loading: false }));
    expect(pending()).toBeNull();
  });

  it('#574: the ability, Virus and Control Node fences carry the intent only', async () => {
    api.get.mockResolvedValue({ state: dive(), architectures: [] });
    api.post.mockResolvedValue({ result: { success: true, log: 'x', roll: ANSWER }, netrun_state: dive() });
    const changes = [{ text: '[EXAMPLE] cameras loop' }];
    await dispatchNetrunAction(A, { action: 'interface_ability', payload: { ability: 'eye-dee', player_roll: 60, target_roll: 1 } });
    await dispatchNetrunAction(A, { action: 'interface_ability', payload: { ability: 'virus', player_roll: 60, target_roll: 1 } });
    await dispatchNetrunAction(A, { action: 'interface_ability', payload: { ability: 'interface_check', player_roll: 9, target_roll: 5 } });
    await dispatchNetrunAction(A, { action: 'virus_offer', payload: { changes, dv: 9, net_actions: 4, extra: 1 } });
    await dispatchNetrunAction(A, { action: 'operate_node', payload: { level: '1', device: '[EXAMPLE] Turret' } });
    useNetrunningStore.setState({ state: null }); // destroyed between runs
    await dispatchNetrunAction(A, { action: 'virus_removed', payload: { id: 'v1', architecture: 'net' } });
    expect(api.post.mock.calls).toEqual([
      ['abilities/eye-dee', {}], ['virus/work', {}], ['abilities/interface_check', { playerRoll: 9, targetRoll: 5 }], ['virus/offer', { changes, dv: 9, net_actions: 4 }],
      ['operate-node', { level: '1', device: '[EXAMPLE] Turret' }], ['virus/remove', { id: 'v1', architecture: 'net' }],
    ].map(([p, body]) => [`/api/netrunning/${p as string}/${A}`, body]));
  });

  it('#574: a virus_offer without a payload does nothing and does not throw', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await dispatchNetrunAction(A, { action: 'virus_offer' } as never);
    expect(api.post).not.toHaveBeenCalled();
  });

  it('a refused ice_combat post re-reads the dive, injects no chip and does not reject', async () => {
    const state = dive();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    api.get.mockResolvedValue({ state });
    api.post.mockRejectedValue(new ApiError(400, 'refused'));
    await dispatchNetrunAction(A, { action: 'ice_combat', payload: { action: 'zap' } });
    expect(api.get).toHaveBeenCalledWith(`/api/netrunning/status/${A}`);
    expect(pending()).toBeNull();
    expect(warn.mock.calls).toEqual([['[netrunning] ice_combat refused']]);
  });
});
