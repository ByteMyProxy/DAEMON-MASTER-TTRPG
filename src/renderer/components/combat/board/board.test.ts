// @vitest-environment jsdom
// #784: the frame of the Combat Board. Invented data; network calls are stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { CombatPage } from '@/pages/CombatPage';
import { resetBoard } from '@/pages/__fixtures__/board';
import { useCampaignStore } from '@/state/campaignStore';
import { queueRows, useCombatStore } from '@/state/combatStore';
import { INJURY_ERRORS } from '@shared/combat/injuredParts';
import { INJURY_UNREAD } from '@shared/combat/injuryEffects';
import type { CombatantView, EncounterView } from '@shared/types/combat';
import { CROWDED_FROM, contactOrder } from './ContactCards';
import { vehicleRequest } from './AddVehicle';
import { actionLeft } from './StatusBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView ??= () => {};
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const npc = (id: string, extra: Partial<CombatantView> = {}) => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 }, armor: { head: { current: 7, max: 11 }, body: { current: 11, max: 11 } },
  stats: { REF: 6, DEX: 6 }, skills: {}, critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } }, defeated: false, can_dodge: false, initiative: null, initiative_roll: null, defense_spot: null, ...extra,
}) as unknown as CombatantView;
const YOU = npc('you', { kind: 'player', weapons: null });
const view = (combatants: CombatantView[], more: Partial<EncounterView> = {}) =>
  ({ id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants, blast: null, ...more }) as unknown as EncounterView;
const STATUS = {
  hp: { current: 32, max: 40 }, armor: { head_sp: { current: 7, max: 7 }, body_sp: { current: 9, max: 11 }, sources: [] }, critical_injuries: [], death_save_penalty: 0, inventory_character_id: null,
  shields: [], repairs: [], timed_penalties: [], armor_penalty: 0, effective_stats: { REF: 6, DEX: 6, MOVE: 6, EMP: 6, BODY: 6 }, weapons: [],
};

let container: HTMLElement;
let root: Root;
const labelled = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const card = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('li > button[aria-pressed]')].find((b) => b.textContent?.includes(name))!;
const click = (el: HTMLElement) => act(async () => { el.click(); });
const board = async (encounter: EncounterView | null) => {
  api.get.mockImplementation((url: string) => Promise.resolve(
    url.includes('/combat-status/') ? STATUS : url.includes('/encounter/') ? { encounter } : url.includes('/api/game/character/') ? { character: { name: 'V', role: 'Solo', stats: { REF: 6 }, skills: [], weapons: [] } } : {}));
  await act(async () => { root.render(createElement(CombatPage)); });
};

beforeEach(() => {
  vi.resetAllMocks();
  resetBoard();
  useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN, name: '[EXAMPLE]' } } as never);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  resetBoard();
  useCampaignStore.setState({ activeCampaign: null });
  useCombatStore.setState({ status: null, statusFor: null });
});

it('contacts: the player is none of them, the defeated come last', () => {
  const rows = queueRows(view([YOU, npc('a', { defeated: true }), npc('b', { sort: 2 }), npc('c', { sort: 3, defeated: true })]));
  expect(contactOrder(rows).map((r) => r.id)).toEqual(['b', 'a', 'c']);
});

it('what is asked before a vehicle joins (#590)', () => {
  const f = { name: ' Van ', sdp: '40', sp: '', move: '', glass: '' };
  expect(vehicleRequest('own:x', f)).toEqual({ inventory_id: 'x' });
  expect(vehicleRequest('catalog:Cart', { ...f, sp: '7' })).toEqual({ catalog: 'Cart', sp: 7 });
  expect(vehicleRequest('other', f)).toEqual({ name: 'Van', sdp: 40 });
  expect(vehicleRequest('other', { ...f, move: '20' })).toEqual({ name: 'Van', sdp: 40, move: 20 });
  expect(vehicleRequest('catalog:Cart', { ...f, glass: '15' })).toEqual({ catalog: 'Cart', glass: 15 }); // #593
  expect(vehicleRequest('other', { ...f, glass: '15' })).toEqual({ name: 'Van', sdp: 40, glass: 15 });
  for (const bad of [{ glass: '0' }, { glass: '101' }, { name: ' ' }, { sdp: '' }, { sdp: '0' }, { sdp: '1001' }, { sdp: '4.5' }, { sp: '51' }, { move: '101' }]) expect(typeof vehicleRequest('other', { ...f, ...bad }), JSON.stringify(bad)).toBe('string');
  expect(typeof vehicleRequest('', f)).toBe('string');
});

it('the Action that is left', () => {
  const of = (turn_action: object | null, round: number | null = 2) => actionLeft(view([{ ...YOU, turn_action } as CombatantView], { round }));
  expect([of(null, null), of(null), of({ round: 1, attacks: 0, more: false }), of({ round: 2, attacks: 1, more: true }), of({ round: 2, attacks: 0, more: false })])
    .toEqual(['—', '1 left', '1 left', '1 more attack', 'used']);
});

it('a lost Action is said as that (#533, #612)', () => {
  expect(actionLeft(view([{ ...YOU, no_action: true, turn_action: { round: 2, attacks: 0, more: false } } as CombatantView], { round: 2 }))).toBe('lost');
});

describe('the board', () => {
  it('asks for the distance on foot only when an injury of whoever has the Turn goes by it (#533)', async () => {
    const dizzy = [{ name: '[EXAMPLE] Dizzy', effect: 'Whenever you move further than 4m/yds on foot in a Turn, you cannot take a Move Action on your next Turn.', treated: false, body_part: 'body' }] as never;
    const field = () => container.querySelector<HTMLInputElement>('#moved-on-foot');
    await board(view([YOU, npc('a', { critical_injuries: dizzy, moved: 0 })], { round: 2, active_combatant_id: 'you' }));
    expect(field()).toBeNull();
    const his = view([YOU, npc('a', { critical_injuries: dizzy, moved: 3 })], { round: 2, active_combatant_id: 'a' });
    api.post.mockResolvedValue({ moved: 6 });
    act(() => { root.unmount(); });
    root = createRoot(container);
    await board(view([YOU, npc('a', { critical_injuries: dizzy, moved: 0, can_move: true, driving: { item: 'i', name: 'Cart', move: 9 } })], { round: 2, active_combatant_id: 'a' })); // #589
    expect(field()).toBeNull();
    act(() => { root.unmount(); });
    root = createRoot(container);
    await board(his);
    api.post.mockClear(); // the GM was asked for their Turn
    expect(field()!.value).toBe('3');
    const type = (text: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), text); field()!.dispatchEvent(new Event('input', { bubbles: true })); });
    const set = () => click([...container.querySelectorAll('button')].find((b) => b.textContent === 'Set')!);
    await type('far');
    await set();
    expect(container.querySelector('[role="alert"]')!.textContent).toBe(INJURY_ERRORS.DISTANCE);
    expect(api.post).not.toHaveBeenCalled();
    await type('6');
    await set();
    expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/a/moved`, { distance: 6 });
  });

  it('says in the turn order who is on top, or will be, and what somebody drives (#589)', async () => {
    const driving = { item: 'i', name: 'Cart', move: 9 };
    const order = () => [...container.querySelectorAll('[aria-label="Turn order"] li')].map((l) => l.textContent);
    await board(view([YOU, npc('a', { initiative: 3, driving, on_top: { seq: 1, from: 2 } }), npc('b', { initiative: 9, on_top: { seq: 2, from: 3 } })], { round: 2, active_combatant_id: 'you', order: ['a', 'b'] }));
    expect(order().slice(0, 2)).toEqual([expect.stringMatching(/^3.*on top$/), expect.stringMatching(/^9.*top next Round$/)]);
    expect(container.textContent).toContain('Drives Cart, MOVE 9');
  });

  it('a vehicle (#590): a card with its SDP and who is inside, no Turn, and details of its own', async () => {
    const van = npc('van', { sort: 3, stats: {}, weapons: null, defense_spot: '', hp: { current: 30, max: 50 }, vehicle: { item: 'i', moving: true }, burning: 3 } as Partial<CombatantView>);
    const ann = npc('ann', { aboard: 'van', driving: { item: 'i', name: 'Van', move: 9 } } as Partial<CombatantView>);
    await board(view([YOU, ann, van], { round: 1, order: ['you', 'ann'] }));
    expect(container.querySelector('[aria-label="Turn order"]')!.textContent).not.toContain('] van');
    for (const part of ['30/50 SDP', 'Moving', 'Inside: [EXAMPLE] ann (drives)', 'On fire']) expect(card('van').textContent).toContain(part);
    expect(card('van').textContent).not.toMatch(/Wounded|HP unknown/);
    expect(card('ann').textContent).toContain('20/20 HP');
    api.post.mockResolvedValue({});
    await click(labelled('Details of [EXAMPLE] van'));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('ann drives it');
    expect(dialog.textContent).not.toMatch(/Prone|Head SP|COOL|\+1/);
    expect(dialog.textContent).toContain('Out of control, it hits:'); // #591
    await click(labelled('[EXAMPLE] van: stands still'));
    expect(api.post).toHaveBeenLastCalledWith(expect.stringContaining('/combatants/van/condition'), { moving: false });
    await click(labelled('[EXAMPLE] you is in [EXAMPLE] van'));
    expect(api.post).toHaveBeenLastCalledWith(expect.stringContaining('/combatants/you/condition'), { aboard: 'van' });
  });

  it('#593: the windows of a vehicle and who sits behind them, damage to one, and the ejector seat', async () => {
    const van = npc('van', { sort: 3, stats: {}, weapons: null, defense_spot: '', hp: { current: 30, max: 50 }, vehicle: { move: 9, cloaked: true, glass: { max: 9, lost: { 2: 4 } } } } as Partial<CombatantView>);
    const ann = npc('ann', { aboard: 'van', glass: { vehicle_id: 'van', vehicle: '[EXAMPLE] van', window: 2, left: 5, max: 9 } } as Partial<CombatantView>);
    await board(view([YOU, ann, van]));
    await click(labelled('Details of [EXAMPLE] van'));
    const dialog = document.querySelector('[role="dialog"]')!;
    for (const part of ['ann, behind window 2 (HP 5/9)', 'Bulletproof glass, HP 9 per window (window 2: 5/9)', 'Cloaked while it stands still']) expect(dialog.textContent).toContain(part);
    api.post.mockResolvedValue({ vehicle: '[EXAMPLE] van', window: 1, hp_before: 9, hp_after: 6, max: 9 });
    await act(async () => {
      const input = labelled('HP the window loses') as unknown as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '3');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Damage window')!);
    expect(api.post).toHaveBeenLastCalledWith('/api/game/vehicle-damage', { campaign_id: CAMPAIGN, vehicle_id: 'van', window: 1, amount: 3 });
    api.post.mockResolvedValue({ combatant_id: 'ann', name: '[EXAMPLE] ann', vehicle: '[EXAMPLE] van' });
    await click(labelled('[EXAMPLE] ann is ejected into the rotor of [EXAMPLE] van'));
    expect(api.post).toHaveBeenLastCalledWith(expect.stringContaining('/combatants/ann/eject'), { rotor: true });
    await click(labelled('[EXAMPLE] ann is ejected from [EXAMPLE] van'));
    expect(api.post).toHaveBeenLastCalledWith(expect.stringContaining('/combatants/ann/eject'), {});
  });

  it('has the character in its first line', async () => {
    await board(view([YOU, npc('a')], { round: 3, active_combatant_id: 'you' }));
    const line = container.querySelector('header')!.textContent!;
    for (const text of ['Round 3', 'Your Turn', 'Action 1 left', 'HP 32/40', 'Head SP 7/7', 'Body SP 9/11']) expect(line).toContain(text);
  });

  it('says that Corporate police are here, and whom of them the app could not add, as plain text (#640)', async () => {
    const line = () => container.querySelector('header')!;
    await board(view([YOU, npc('a')], { round: 3 }));
    expect(line().textContent).not.toMatch(/police/i);
    await act(async () => { useCombatStore.setState({ encounter: view([YOU, npc('a')], { round: 3, corp_police: { since: 3, left: [] } }) }); });
    expect(line().textContent).toContain('Corporate police are here');
    expect(line().textContent).not.toContain('could not add');
    await act(async () => { useCombatStore.setState({ encounter: view([YOU, npc('a')], { round: 3, corp_police: { since: 3, left: ['[EXAMPLE] <b>Guard</b>: 2', '[EXAMPLE] Dog: 1'] } }) }); });
    expect(line().textContent).toContain('Corporate police the app could not add: [EXAMPLE] <b>Guard</b>: 2; [EXAMPLE] Dog: 1');
  });

  it('a card says how somebody is, and a click on it chooses the target of every panel', async () => {
    await board(view([YOU, npc('a'), npc('b', { sort: 2, hp: { current: 4, max: 20 }, prone: true })]));
    expect(card('b').textContent).toContain('4/20 HP');
    expect(card('b').textContent).toContain('SP H 7/11 B 11/11');
    expect(card('b').textContent).toContain('Prone');
    expect(card('a').getAttribute('aria-pressed')).toBe('true'); // somebody is always chosen
    await click(card('b'));
    expect([card('a'), card('b')].map((c) => c.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    expect(container.querySelector('[aria-labelledby="attack-target-label"]')!.textContent).toBe('[EXAMPLE] b');
  });

  it('a card names the injuries somebody suffers, not those that are healed (#530)', async () => {
    const wound = (name: string, treated: boolean) => ({ name, effect: '', body_part: 'body', treated });
    await board(view([YOU, npc('a', { critical_injuries: [wound('Old Cut', true), wound('Bruise', false)] as never }), npc('b', { critical_injuries: [wound('Old Cut', true)] as never })]));
    expect(card('] a').textContent).toContain('Injured: Bruise');
    expect(card('] b').textContent).not.toContain('Injured');
  });

  it('the details say what of a Critical Injury the app applies, and what not (#532)', async () => {
    const injury = (name: string, effect: string, more: object = {}) => ({ name, effect, treated: false, body_part: 'body', ...more });
    await board(view([YOU, npc('a', { critical_injuries: [
      injury('[EXAMPLE] Limp', '-4 to MOVE (minimum 1). You cannot dodge attacks.'), injury('[EXAMPLE] Mute', 'You cannot speak.'), injury('[EXAMPLE] Odd', 'You glow in the dark.'), injury('[EXAMPLE] Old', '-2 to all Actions.', { quick_fixed: true }),
    ] as never })]));
    await click(labelled('Details of [EXAMPLE] a'));
    const text = document.body.textContent!;
    expect(text).toContain('Applied: -4 to MOVE (at least 1); no dodging.');
    expect(text).toContain('Not applied by the app: no speech.');
    expect(text.split(INJURY_UNREAD)).toHaveLength(2);
    expect(text).not.toContain('Applied: -2 to all Actions');
  });

  it('a defeated one is no target, but its details stay open to the GM', async () => {
    await board(view([YOU, npc('a'), npc('b', { sort: 2, defeated: true })]));
    expect(card('b').disabled).toBe(true);
    await click(labelled('Details of [EXAMPLE] b'));
    expect(labelled('Mark [EXAMPLE] b not defeated')).not.toBeNull();
    // Lists and dialogs open outside the board: they carry its colors along
    expect(document.querySelector('[role="dialog"]')!.classList.contains('combat-board')).toBe(true);
  });

  it('without a fight the injuries and armor of the character can still be read', async () => {
    const hurt = { ...STATUS, critical_injuries: [{ name: '[EXAMPLE] Bent Thumb', body_part: 'body', effect: '[EXAMPLE] it hurts', quick_fix: '[EXAMPLE] tape', treatment: '[EXAMPLE] rest', treated: false }] };
    await board(null);
    act(() => { useCombatStore.setState({ status: hurt as never }); });
    await click(labelled('Details of V (you)'));
    for (const text of ['[EXAMPLE] Bent Thumb', '[EXAMPLE] it hurts', 'Quick Fix: [EXAMPLE] tape', 'Treatment: [EXAMPLE] rest', '9/11']) expect(document.querySelector('[role="dialog"]')!.textContent).toContain(text);
  });

  it('what is set by hand on somebody: a refusal is said in the dialog, and a removal hands on the focus', async () => {
    await board(view([YOU, npc('a'), npc('b', { sort: 2 })]));
    await click(labelled('Details of [EXAMPLE] b'));
    await click(labelled('[EXAMPLE] b has to take cover')); // the GM's word for somebody without a known WILL
    expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/b/cover`, { must: true });
    const patch = (apiClient as unknown as { patch: ReturnType<typeof vi.fn> }).patch;
    patch.mockRejectedValue(new Error('[EXAMPLE] refused'));
    await click(labelled('Mark [EXAMPLE] b defeated'));
    expect(document.querySelector('[role="dialog"] [role="alert"]')).not.toBeNull();
    api.get.mockImplementation((url: string) => Promise.resolve(url.includes('/encounter/') ? { encounter: view([YOU, npc('a')]) } : STATUS));
    await click(labelled('Remove [EXAMPLE] b'));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement?.id).toBe('combat-contacts');
  });

  it('the last attack says who it was and at whom, whoever is picked now', async () => {
    await board(view([YOU, npc('a'), npc('b', { sort: 2 })]));
    const result = { attack: { hit: false, total: 5, dv: 13, d10Roll: 2, rollResult: 5, attackerStat: 6, attackerSkill: 0 }, defense: { mode: 'range', total: 13 }, hp_before: 20, hp_after: 20 };
    act(() => { useCombatStore.getState().setLastResult(result as never, 'V → [EXAMPLE] a with Knife: MISS (5 vs 13)'); });
    await click(card('b'));
    expect(container.querySelector('[data-old]')!.textContent).toContain('V → [EXAMPLE] a with Knife');
  });

  it('whoever is in a Grapple goes for the one who holds them, on the card too', async () => {
    await board(view([{ ...YOU, grapple: { role: 'defender', other: 'b' } } as never, npc('a'), npc('b', { sort: 2, grapple: { role: 'attacker', other: 'you' } } as never)]));
    expect(card('b').getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[aria-labelledby="attack-target-label"]')!.textContent).toBe('[EXAMPLE] b');
  });

  it('leaves out the pictures when it gets crowded', async () => {
    const many = (n: number) => view([YOU, ...Array.from({ length: n }, (_, i) => npc(`n${i}`, { sort: i + 1 }))]);
    await board(many(CROWDED_FROM - 1));
    expect(card('n0').querySelector('svg')).not.toBeNull();
    act(() => { useCombatStore.getState().applyEncounter(many(CROWDED_FROM)); });
    expect(card('n0').querySelector('svg')).toBeNull();
  });

  it('the last result is marked as soon as somebody sets up the next attack', async () => {
    await board(view([YOU, npc('a')]));
    act(() => { useCombatStore.getState().setLastResult(null, '[EXAMPLE] it hit'); });
    expect(container.querySelector('[data-old]')).toBeNull();
    await click(container.querySelector<HTMLElement>('[aria-labelledby="attack-action-label"] button')!);
    expect(container.querySelector('[data-old]')!.textContent).toContain('[EXAMPLE] it hit');
    expect(container.querySelector('[aria-label="Combat log"]')!.textContent).toContain('[EXAMPLE] it hit');
  });
});
