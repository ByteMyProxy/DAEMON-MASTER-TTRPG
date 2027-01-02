// @vitest-environment jsdom
// #582: the Attack form of a drone: its own weapons, only while an attack is due; and a drone as the target. Invented data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { goButton } from '@/pages/__fixtures__/pickOption';
import { YourAction } from '@/components/combat/board/YourAction';
import { defenseLogText, resistText, targetDodges } from '@/pages/combatHelpers';
import { useCampaignStore } from '@/state/campaignStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useCombatStore } from '@/state/combatStore';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import { FIRE_ERRORS } from '@shared/combat/fireModes';
import { AIM_ERRORS } from '@shared/combat/aimedShot';
import { DEFENSE_ERRORS } from '@shared/netrunning/defenses';
import type { Campaign } from '@shared/types/campaign';
import type { CombatantView, EncounterView } from '@shared/types/combat';
import { resetBoard, withResult } from '@/pages/__fixtures__/board';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { DefenseView } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const row = (id: string, extra: Partial<CombatantView> = {}) => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 }, armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } },
  stats: {}, skills: {}, critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: null, defeated: false, can_dodge: false,
  initiative: null, initiative_roll: null, defense_spot: null, ...extra,
}) as unknown as CombatantView;
const YOU = row('you', { kind: 'player', can_dodge: true });
const WALKER = row('walker');
const GUARD = row('guard', { stats: { REF: 5, DEX: 5 } });
const drone = (over: Partial<DefenseView> = {}): DefenseView => ({
  architecture: 'lab', id: 'def-1-0', level: '2', name: '[EXAMPLE] walker', kind: 'active', controller: 'demon', can_counter: false, combatant_id: 'walker', ready: 'demon',
  weapons: [{ name: 'Observation camera', problem: 'It only watches.' }, { name: '[EXAMPLE] Gun', kind: 'ranged', ammo: 1 }], ...over,
});
const encounter = (combatants: CombatantView[]) => ({ id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants }) as EncounterView;

let host: HTMLElement;
let root: Root;
const logged = vi.fn((...args: Parameters<ReturnType<typeof useCombatStore.getState>['setLastResult']>) => useCombatStore.getState().setLastResult(...args));
const show = (view: DefenseView, rows = [WALKER, YOU, GUARD]) => act(async () => {
  useNetrunningStore.setState({ defenses: [view] });
  root.render(withResult(CAMPAIGN, createElement(YourAction, {
    campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: encounter(rows), setLastResult: logged, onAttacked: async () => undefined, status: null,
  })));
});
const attackButton = () => goButton(host);
const type = (id: string, value: string) => act(async () => {
  const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  vi.clearAllMocks();
  useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN } as Campaign });
  useNetrunningStore.setState({ state: null, defenses: [], loading: false });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => { root.unmount(); }); host.remove(); resetBoard(); });

// The form's default attacker is the player, so the drone's form is reached with the drone alone in front
const alone = [WALKER, GUARD];

describe('a drone as the attacker', () => {
  it('is never aimed with a weapon whose text forbids it (#602)', async () => {
    const head = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Head'))!;
    await show(drone(), alone);
    await act(async () => { head().click(); });
    expect(head().getAttribute('aria-pressed')).toBe('true');
    await show(drone({ weapons: [{ name: '[EXAMPLE] Gun', kind: 'ranged', ammo: 1, no_aimed: true }] }), alone);
    expect([head().disabled, head().getAttribute('aria-pressed')]).toEqual([true, 'false']);
  });

  it('attacks with its own weapon and the DV; the server\'s answer is shown and logged', async () => {
    await show(drone(), alone);
    expect(host.textContent).toContain('[EXAMPLE] Gun (1 left)');
    expect(host.querySelector('#attack-damage')).toBeNull();
    await act(async () => { attackButton().click(); });
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('between 1 and 30');
    await type('drone-dv', '13');
    const result = { attack: { hit: true, dv: 13, rollResult: 16, d10Roll: 5, stat: 11, skill: 0, critical: false, fumble: false }, defense: { mode: 'dv', dv: 13 }, hp_before: 20, hp_after: 13, death_save_required: false, resist: { dv: 13, skill: 'Grit', dice: { count: 2, sides: 6 }, total: 9, passed: false, damage: 7 } };
    api.post.mockResolvedValue({ result, state: null, defenses: [drone({ ready: undefined })] });
    await act(async () => { attackButton().click(); });
    expect(api.post.mock.calls).toEqual([['/api/game/defense-attack', { campaign_id: CAMPAIGN, combatant_id: 'walker', target_id: 'guard', weapon: '[EXAMPLE] Gun', location: 'body', dv: 13 }]]);
    expect(host.textContent).toContain('Grit: 9 vs DV 13 — 7 straight to HP');
    expect(logged.mock.calls[0][1]).toContain('[EXAMPLE] walker → [EXAMPLE] guard with [EXAMPLE] Gun: HIT');
    expect(attackButton().disabled).toBe(true); // no attack is due any more
    expect(host.textContent).toContain(DEFENSE_ERRORS.NOT_READY);
  });

  it('a refusal ends with the Turn, what was typed in stays', async () => {
    useCombatStore.setState({ encounter: encounter(alone) });
    await show(drone(), alone);
    await type('drone-dv', '99');
    await act(async () => { attackButton().click(); });
    expect(host.textContent).toContain('DV must be a number');
    await act(async () => { useCombatStore.setState({ encounter: { ...encounter(alone), turn_version: 1 } }); });
    expect(host.textContent).not.toContain('DV must be a number');
    expect(host.querySelector<HTMLInputElement>('#drone-dv')!.value).toBe('99');
  });

  it('a weapon that hits an area is never aimed (#521, FAQ)', async () => {
    await show(drone({ weapons: [{ name: '[EXAMPLE] Rocket Tube with 2 Rockets', kind: 'ranged', ammo: 2, area: 'blast' }] }), alone);
    expect(host.textContent).toContain(AIM_ERRORS.AREA_ATTACK);
    await show(drone(), alone);
    expect(host.textContent).not.toContain(AIM_ERRORS.AREA_ATTACK);
  });

  it('is blocked with the reason while nobody controls it or it has nothing left', async () => {
    await show(drone({ controller: 'nobody', problem: DEFENSE_ERRORS.IDLE, ready: undefined }), alone);
    expect([attackButton().disabled, host.textContent!.includes(DEFENSE_ERRORS.IDLE)]).toEqual([true, true]);
    await show(drone({ weapons: [{ name: '[EXAMPLE] Gun', kind: 'ranged', ammo: 0 }] }), alone);
    expect([attackButton().disabled, host.textContent!.includes(DEFENSE_ERRORS.NO_WEAPON)]).toEqual([true, true]);
  });

  it('#557: while the GM plays the character, a Defense of theirs does not attack from here, one of a Demon does', async () => {
    useCombatStore.setState({ statusFor: CAMPAIGN, status: { gm_controlled: true } as never });
    await show(drone({ controller: 'runner' }), alone);
    expect(attackButton().disabled).toBe(true);
    expect(host.textContent).toContain(CONTROL_ERRORS.GM);
    await show(drone({ controller: 'demon' }), alone);
    expect(attackButton().disabled).toBe(false);
    useCombatStore.setState({ statusFor: null, status: null });
  });

  it('a turret keeps the ordinary form', async () => {
    await show(drone({ kind: 'emplaced', weapons: undefined }), alone);
    expect(host.querySelector('#attack-damage')).not.toBeNull();
  });
});

it('a drone dodges as whoever runs it', () => {
  const all = [YOU, WALKER, GUARD];
  expect(targetDodges(WALKER, all, [drone()])).toBe(true);
  expect(targetDodges(WALKER, all, [drone({ controller: 'runner' })])).toBe(true);
  expect(targetDodges(WALKER, [WALKER, GUARD], [drone({ controller: 'agent' })])).toBe(false);
  expect(targetDodges(WALKER, all, [drone({ controller: 'nobody', problem: DEFENSE_ERRORS.IDLE })])).toBe(false);
  expect(targetDodges(WALKER, all, [drone({ problem: DEFENSE_ERRORS.OFF })])).toBe(false);
  expect(targetDodges({ ...WALKER, stats: { DEX: 3 } }, all, [drone()])).toBe(false);
  expect(targetDodges(YOU, all, [])).toBe(true);
  // #533: an injury keeps the character from dodging, not the drone they run
  const lame = (REF: number) => ({ ...YOU, can_dodge: false, stats: { REF }, critical_injuries: [{ name: 'Lame', effect: 'You cannot dodge attacks.', treated: false, body_part: 'body' }] }) as CombatantView;
  expect([8, 7].map((ref) => targetDodges(WALKER, [WALKER, lame(ref)], [drone({ controller: 'runner' })]))).toEqual([true, false]);
  expect(targetDodges(lame(8), [lame(8)], [])).toBe(false);
  // #601: neither does a Cyberleg that is out; a REF lowered below 8 does, whatever the row says
  const slow = { ...YOU, can_dodge: false, stats: { REF: 8 }, critical_injuries: [] } as CombatantView;
  const by = (own: object) => targetDodges(WALKER, [WALKER, slow], [drone({ controller: 'runner' })], own as never);
  const legs_out = [{ name: 'Lame', effect: 'You cannot dodge attacks.', treated: false, side: 'left' }];
  expect([by({ legs_out, effective_stats: { REF: 8 } }), by({ legs_out, effective_stats: { REF: 5 } }), by({ legs_out: [], effective_stats: { REF: 5 } })]).toEqual([true, false, false]);
});

describe('a weapon that hits an area (#773)', () => {
  const LAUNCHER = { name: '[EXAMPLE] Rocket Tube with 2 Rockets', kind: 'ranged' as const, ammo: 2, area: 'blast' as const };
  const TORCH = { name: '[EXAMPLE] Torch', kind: 'ranged' as const, area: 'shell' as const };
  const box = (name: string) => [...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith(`[EXAMPLE] ${name}`))!.querySelector('button')!;
  const press = (el: HTMLElement) => act(async () => { el.click(); });
  const answer = (area: 'blast' | 'shell') => ({ result: {
    area, attacker_id: 'walker', attack: { hit: true, dv: 13, rollResult: 16, critical: false }, damage_rolls: [4, 4],
    targets: [{ target_id: 'guard', target_kind: 'npc', name: '[EXAMPLE] guard', hp_before: 20, hp_after: 12, death_save_required: false, ignited: 4, damage: { kind: 'attack', raw_damage: 8, armor_sp: 0, penetrating_damage: 8 } }],
  }, state: null, defenses: [drone({ ready: undefined })] });

  it('a blast asks for the DV of the square and who is there, itself included, with their cover', async () => {
    await show(drone({ weapons: [LAUNCHER] }), alone);
    expect(host.querySelector('#drone-target-label')).toBeNull();
    expect(host.querySelector('#drone-location-label')).toBeNull();
    await press(box('walker'));
    await press(box('guard'));
    await act(async () => {
      const input = host.querySelector<HTMLInputElement>('[aria-label="HP of the cover of [EXAMPLE] guard"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '10');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(attackButton());
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('between 1 and 30');
    await type('drone-dv', '13');
    api.post.mockResolvedValue(answer('blast'));
    await press(attackButton());
    expect(api.post.mock.calls).toEqual([['/api/game/defense-attack', {
      campaign_id: CAMPAIGN, combatant_id: 'walker', weapon: LAUNCHER.name, location: 'body', dv: 13, targets: [{ id: 'walker', dodge: false }, { id: 'guard', dodge: false, cover_hp: 10 }],
    }]]);
    expect(host.textContent).toContain('On fire: 4 straight to HP');
    expect(logged.mock.calls[0][1]).toContain('[EXAMPLE] walker');
    expect(logged.mock.calls[0][1]).toContain('HP 20 → 12');
  });

  it('#595: a passenger dodges with whoever steers their bike', async () => {
    const pal = row('pal', { aboard: 'bike', steered_by: { id: 'guard', name: '[EXAMPLE] guard' } });
    await show(drone({ weapons: [LAUNCHER] }), [WALKER, GUARD, pal]);
    await press(box('guard'));
    await press(box('pal'));
    expect(['guard', 'pal'].map((n) => host.querySelector(`[aria-label="[EXAMPLE] ${n} dodges"]`) !== null)).toEqual([false, true]);
  });

  it('shells have their own DV and need somebody in front, never the Defense itself', async () => {
    await show(drone({ weapons: [TORCH] }), alone);
    expect(host.querySelector('#drone-dv')).toBeNull();
    expect(host.textContent).not.toContain('behind cover');
    expect(host.textContent).toContain('Say who is in front of it');
    expect(attackButton().disabled).toBe(true);
    await press(box('guard'));
    api.post.mockResolvedValue(answer('shell'));
    await press(attackButton());
    expect(api.post.mock.calls[0][1]).toEqual({ campaign_id: CAMPAIGN, combatant_id: 'walker', weapon: TORCH.name, location: 'body', targets: [{ id: 'guard', dodge: false }] });
  });

  it('no second blast before the first has gone off', async () => {
    const waits = { ...encounter(alone), blast: { id: 'b', attacker_id: 'walker', by: 'x', weapon: 'y', total: 5, dv: 13 } } as unknown as EncounterView;
    act(() => { useCombatStore.setState({ encounter: waits }); });
    await show(drone({ weapons: [LAUNCHER] }), alone);
    expect([attackButton().disabled, host.textContent!.includes(FIRE_ERRORS.BLAST_WAITS)]).toEqual([true, true]);
    await show(drone({ weapons: [TORCH] }), alone);
    expect(host.textContent).not.toContain(FIRE_ERRORS.BLAST_WAITS);
    act(() => { useCombatStore.setState({ encounter: null }); });
  });
});

describe('a fixed weapon (#583)', () => {
  const gun = (over: Partial<DefenseView> = {}) => drone({ kind: 'emplaced', controller: 'nobody', ready: 'nobody', ...over });
  it('nobody controls it: its own Combat Number, at the player first', async () => {
    useCombatStore.setState({ actorId: 'walker' });
    await show(gun(), [WALKER, GUARD, YOU]);
    expect(host.textContent).toContain('With its own Combat Number');
    await type('drone-dv', '13');
    api.post.mockRejectedValue(new Error('x'));
    await act(async () => { attackButton().click(); });
    expect(api.post.mock.calls[0]).toEqual(['/api/game/defense-attack', expect.objectContaining({ combatant_id: 'walker', target_id: 'you', dv: 13 })]);
  });
  it('never dodges, also with a REF of 8 on its row', () => {
    const able = row('walker', { can_dodge: true, stats: { REF: 8, DEX: 8 } });
    expect(targetDodges(able, [able, YOU], [gun()])).toBe(false);
    expect(targetDodges(able, [able, YOU], [])).toBe(true);
  });
});

it('the lines of the log', () => {
  const attack = { hit: true, dv: 0, rollResult: 9 } as never;
  expect(defenseLogText({ attack, defense: { mode: 'none' } })).toBe('Defense: none, it cannot defend itself');
  expect(defenseLogText({ attack, defense: { mode: 'dodge', total: 15, d10Roll: 4, stat: 11, skill: 0, combat_number: true } })).toContain('(Combat Number)');
  expect(resistText({})).toBeNull();
  expect(resistText({ resist: { dv: 13, skill: 'Grit', dice: { count: 2, sides: 6 } } })).toBe('Grit DV 13, or 2d6 straight to HP: the GM settles it');
  expect(resistText({ resist: { dv: 13, skill: 'Grit', dice: { count: 2, sides: 6 }, total: 15, passed: true } })).toContain('resisted');
  // #773: injuries for a minute in place of damage
  const tears = { dv: 13, skill: 'Grit', injuries: ['Blurred Sight'], eyes: true as const };
  expect(resistText({ target_kind: 'npc', resist: { ...tears, total: 9, passed: false } })).toBe('Grit: 9 vs DV 13 — Blurred Sight for a minute (not with two cybereyes)');
  expect(resistText({ target_kind: 'player', resist: { ...tears, total: 9, passed: false } })).toBe('Grit: 9 vs DV 13 — Blurred Sight for a minute');
  const sleep = { dv: 13, skill: 'Grit', sleep: { minutes: 1 }, meat: true as const }; // #600
  expect(resistText({ resist: { ...sleep, total: 9, passed: false } })).toBe('Grit: 9 vs DV 13 — Prone and asleep for a minute, until damage or a touch wakes them');
  expect(resistText({ resist: { ...sleep, total: 9, passed: false, out_already: true } })).toBe('Grit: 9 vs DV 13 — Prone, and Unconscious already');
  expect(resistText({ resist: { ...sleep, sleep: { minutes: 3 } } })).toContain('or Prone and asleep for 3 minutes');
  expect(resistText({ resist: { ...sleep, immune: true, machine: true } })).toBe('A machine: it does nothing');
  expect(resistText({ target_kind: 'npc', resist: tears })).toBe('Grit DV 13, or Blurred Sight for a minute (not with two cybereyes): the GM settles it');
  expect(resistText({ target_kind: 'player', resist: { ...tears, immune: true } })).toBe('Both eyes are cyberware: it does nothing');
});
