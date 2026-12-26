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
import { AttackForm } from '@/pages/CombatPage';
import { DefenseAttack } from './DefenseAttack';
import { defenseLogText, resistText, targetDodges } from '@/pages/combatHelpers';
import { useCampaignStore } from '@/state/campaignStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useCombatStore } from '@/state/combatStore';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import { AIM_ERRORS } from '@shared/combat/aimedShot';
import { DEFENSE_ERRORS } from '@shared/netrunning/defenses';
import type { Campaign } from '@shared/types/campaign';
import type { CombatantView, EncounterView } from '@shared/types/combat';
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
const logged = vi.fn();
const show = (view: DefenseView, rows = [WALKER, YOU, GUARD]) => act(async () => {
  useNetrunningStore.setState({ defenses: [view] });
  root.render(createElement(AttackForm, {
    campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: encounter(rows), setLastResult: logged, onAttacked: async () => undefined, status: null,
  }));
});
const attackButton = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Attack')!;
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
afterEach(() => { act(() => { root.unmount(); }); host.remove(); });

// The form's default attacker is the player, so the drone's form is reached with the drone alone in front
const alone = [WALKER, GUARD];

describe('a drone as the attacker', () => {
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

  it('a weapon that hits an area is never aimed (#521, FAQ)', async () => {
    await show(drone({ weapons: [{ name: '[EXAMPLE] Rocket Tube with 2 Rockets', kind: 'ranged', ammo: 2 }] }), alone);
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
});

describe('a fixed weapon (#583)', () => {
  const gun = (over: Partial<DefenseView> = {}) => drone({ kind: 'emplaced', controller: 'nobody', ready: 'nobody', ...over });
  it('nobody controls it: its own Combat Number, at the player first', async () => {
    await act(async () => {
      root.render(createElement(DefenseAttack, { campaignId: CAMPAIGN, drone: gun(), attacker: WALKER, targets: [GUARD, YOU], attackerField: null, setLastResult: logged, onAttacked: async () => undefined }));
    });
    expect(host.textContent).toContain('It attacks with its own Combat Number.');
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
});
