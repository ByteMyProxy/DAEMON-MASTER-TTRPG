// @vitest-environment jsdom
// #528: an ambush in the tracker and in the Attack form. Invented data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { YourAction } from '@/components/combat/board/YourAction';
import { PlaceBlast } from '@/components/combat/PlaceBlast';
import { FightSetup } from '@/components/combat/board/FightSetup';
import { ambushLine, ambushStops, canTakePart, isUnseen } from '@/lib/ambush';
import { inFight, logText, resetBoard } from './__fixtures__/board';
import { goButton, pickOption } from './__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, SYN_ROLE_ABILITIES, SYN_WEAPON_PISTOL } from '@shared/data/__fixtures__/syntheticCatalog';
import { AMBUSH_ERRORS, type AmbushState } from '@shared/combat/ambush';
import type { CombatResult, CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const combatant = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 8, DEX: 6, INT: 4 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } },
  defeated: false, can_dodge: true, defense_spot: null, initiative: null, initiative_roll: null, unconscious: false, ...extra,
} as CombatantView);
const YOU = combatant('you', { kind: 'player', weapons: null });
const GUARD = combatant('guard', { sort: 2, shield: { name: 'Shield', current: 8, max: 10, in_hand: true } as never });
const THUG = combatant('thug', { sort: 3 });
const HIDDEN: AmbushState = { ambushers: ['you', 'thug'], victims: ['guard'], alarm: false, held: ['you', 'thug'], killed: [] };
const view = (ambush: AmbushState | null, round: number | null = null, combatants = [YOU, GUARD, THUG]): EncounterView =>
  ({ id: 'e', campaign_id: CAMPAIGN, round, active_combatant_id: null, turn_version: 0, order: [], combatants, blast: null, ambush }) as unknown as EncounterView;
const PISTOL = { inventory_id: 'w', name: '[EXAMPLE] Pistol', range_names: ['Pistol'], rof: 2, quality: 'standard', damage: '2d6', skill: 'Handgun', kind: 'ranged', jammed: false, equipped: true, quantity: 1 };
const status = { inventory_character_id: 'c', effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, weapons: [PISTOL], shields: [] } as unknown as CombatStatus;

let container: HTMLElement;
let root: Root;
const logged = vi.fn();
const click = (el: HTMLElement) => act(async () => { el.click(); });
const box = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
const render = (el: ReactElement) => act(async () => { root.render(el); });
const setup = (e: EncounterView) => render(createElement(FightSetup, { campaignId: CAMPAIGN, name: 'V', encounter: e }));
const form = (e: EncounterView) => render(inFight(createElement(YourAction, {
  campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: e, setLastResult: logged, onAttacked: async () => undefined, status,
})));
/** The Ambush card, chosen. */
const panel = async (e: EncounterView) => {
  await form(e);
  await pickOption(container, 'more-action-label', 'Ambush');
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ character: { name: 'V', stats: { LUCK: 5 }, current_luck: 4, skills: [] }, encounter: null });
  api.post.mockRejectedValue(new ApiError(409, 'Stub'));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => {
    setCatalogSnapshot({ weapons: [SYN_WEAPON_PISTOL], 'range-table': SYN_RANGE_TABLE } as never);
    useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
    useNetrunningStore.setState({ state: null, defenses: [] });
    useCombatStore.setState({ combatLog: [] });
  });
});
afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  setCatalogSnapshot({});
  useCatalogStore.setState({ snapshotVersion: null });
  resetBoard();
});

it('a Solo can split the points of Combat Awareness before Initiative is rolled (#505)', async () => {
  act(() => { setCatalogSnapshot({ 'role-abilities': SYN_ROLE_ABILITIES } as never); });
  api.get.mockResolvedValue({ character: { name: 'V', role: 'Solo', role_ability_rank: 5, combat_awareness: { detection: 2 }, skills: [] }, campaign_character_id: 'c', encounter: null });
  await setup(view(null));
  expect(container.querySelector('summary')!.textContent).toContain('2 of 5 points used');
  await act(async () => root.render(null));
  api.get.mockResolvedValue({ character: { name: 'V', role: 'Media', role_ability_rank: 5, skills: [] }, campaign_character_id: 'c', encounter: null });
  await setup(view(null));
  expect(container.querySelector('summary')).toBeNull();
});

describe('the Ambush card', () => {
  it('puts everybody on one side, sends the ids and tells every roll', async () => {
    await panel(view(null));
    expect(box('[EXAMPLE] you: Lie in ambush')!.getAttribute('aria-checked')).toBe('true');
    expect(box('[EXAMPLE] thug: Are ambushed')!.getAttribute('aria-checked')).toBe('true');
    await click(box('[EXAMPLE] thug: Lie in ambush')!);
    expect(box('[EXAMPLE] thug: Are ambushed')!.getAttribute('aria-checked')).toBe('false'); // never on both
    const roll = (id: string, side: string, total: number) => ({ id, name: `[EXAMPLE] ${id}`, side, stat: 5, skill: 2, d10Roll: total - 7, total, applied_modifiers: [] });
    api.post.mockResolvedValue({ alarm: true, noticed_by: ['guard'], rolls: [roll('you', 'ambusher', 12), roll('guard', 'victim', 13)] });
    await click(goButton(container));
    expect(api.post.mock.calls[0]).toEqual([`/api/game/encounter/${CAMPAIGN}/ambush`, { ambushers: ['you', 'thug'], victims: ['guard'] }]);
    expect(logText()).toMatch(/noticed by \[EXAMPLE\] guard \(\[EXAMPLE\] you Stealth .*; \[EXAMPLE\] guard Perception /);
  });

  it('needs both sides, and offers Luck only when the player rolls', async () => {
    await panel(view(null));
    expect(container.textContent).toContain('go into your own roll');
    await click(box('[EXAMPLE] you: Lie in ambush')!);
    expect(goButton(container).disabled).toBe(true);
    expect(container.textContent).not.toContain('go into your own roll');
    await click(box('[EXAMPLE] thug: Lie in ambush')!);
    expect(goButton(container).disabled).toBe(false);
    await click(goButton(container));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub');
  });

  it('is off once Initiative is rolled, and says what comes next until then', async () => {
    await panel(view(null, 1));
    expect(goButton(container).disabled).toBe(true);
    expect(container.textContent).toContain('Before Initiative only.');
    await form(view(HIDDEN));
    expect(container.textContent).toContain('Rolled already.');
    await setup(view(HIDDEN));
    expect(container.textContent).toContain('which [EXAMPLE] guard cannot dodge or block: [EXAMPLE] you, [EXAMPLE] thug');
    await setup(view(HIDDEN, 1));
    expect(container.textContent).not.toContain('ambush');
  });
});

describe('the Attack form', () => {
  it('offers no dodge and no shield to a victim, and says why', async () => {
    await form(view(HIDDEN));
    expect(container.textContent).toContain('[EXAMPLE] guard does not sense this attack: no dodge, no shield. At 0 HP from a silent weapon their Death Save fails at once.');
    expect(container.textContent).not.toContain('The target dodges');
    expect(container.textContent).not.toContain('puts the shield in the way');
    await pickOption(container, 'attack-range-label', '0–');
    api.post.mockResolvedValue({
      attack: { hit: true, rollResult: 15, dv: 13, d10Roll: 7, stat: 6, skill: 2 }, defense: { mode: 'dv', dv: 13 }, unseen: true, hp_before: 5, hp_after: 0, death_save_required: false, death_save_failed: true,
    } as unknown as CombatResult);
    await click(goButton(container));
    expect(api.post.mock.calls[0]).toEqual(['/api/game/attack', expect.objectContaining({ target_id: 'guard', dodge: false })]);
    expect(logged.mock.calls[0][1]).toContain('the Death Save fails at once');
    await form(view(HIDDEN, 1));
    expect(container.textContent).toContain('The target dodges');
  });

  it('holds back whoever has no attack from the ambush', async () => {
    await form(view({ ...HIDDEN, held: ['thug'] }));
    expect(container.textContent).toContain(`${AMBUSH_ERRORS.NOT_YET}.`);
    expect(goButton(container).disabled).toBe(true);
    await form(view({ ...HIDDEN, alarm: true, held: [] }));
    expect(container.textContent).toContain(`${AMBUSH_ERRORS.ROLL_INITIATIVE}.`);
  });
});

describe('the other panels', () => {
  it('a Grab waits like an attack, a blast that missed offers no dodge to who did not sense it', async () => {
    await form(view(HIDDEN));
    await pickOption(container, 'attack-action-label', 'Grab');
    expect(goButton(container).disabled).toBe(false);
    await form(view({ ...HIDDEN, held: ['thug'] }));
    expect(goButton(container).disabled).toBe(true);
    expect(container.textContent).toContain(AMBUSH_ERRORS.NOT_YET);
    const blast = { id: 'b', attacker_id: 'you', attacker: 'V', weapon: '[EXAMPLE] Tube', total: 7, unseen: ['guard'] };
    await render(createElement(PlaceBlast, { campaignId: CAMPAIGN, encounter: { ...view({ ...HIDDEN, held: [] }, 1), blast } as EncounterView, onPlaced: async () => undefined }));
    for (const name of ['guard', 'thug']) await click([...container.querySelectorAll('label')].find((l) => l.textContent?.includes(`[EXAMPLE] ${name}`))!.querySelector('button')!);
    expect([box('[EXAMPLE] guard dodges'), box('[EXAMPLE] thug dodges')].map((b) => b !== null)).toEqual([false, true]);
    expect(container.textContent).not.toContain('behind the shield');
  });
});

it('the texts and the rules behind them', () => {
  expect(ambushLine(view({ ...HIDDEN, alarm: true, held: [] }))).toBe('The ambush was noticed: roll Initiative.');
  expect(ambushLine(view({ ...HIDDEN, held: [] }))).toBe('Every attack from the ambush is made: roll Initiative.');
  expect(ambushLine(view(HIDDEN, null, [YOU]))).toContain('which the victims cannot');
  expect(ambushStops(view(HIDDEN), 'you', ['thug'])).toBe(AMBUSH_ERRORS.NOT_A_VICTIM);
  expect(ambushStops(view(HIDDEN), 'you', null)).toBe(''); // a blast goes at nobody in particular
  expect(ambushStops(view(HIDDEN, 1), 'guard', ['you'])).toBe('');
  expect([isUnseen(view(HIDDEN), 'guard'), isUnseen(view(HIDDEN), 'you'), isUnseen(view(HIDDEN, 1), 'guard'), isUnseen(null, 'guard')]).toEqual([true, false, false, false]);
  expect([canTakePart({ ...GUARD, unconscious: true }, 'victim'), canTakePart({ ...GUARD, unconscious: true }, 'ambusher'), canTakePart({ ...GUARD, defense_spot: '' }, 'victim')]).toEqual([true, false, false]);
});
