// @vitest-environment jsdom
// #525: a shield in the way in the Attack form, in an area and for a Defense; the shield of an NPC in the tracker. Invented data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { YourAction } from '@/components/combat/board/YourAction';
import { ammoText, heldItems, shieldText } from './combatHelpers';
import { AreaTargets } from '@/components/combat/AreaTargets';
import { AttackOutcome } from '@/components/combat/AttackOutcome';
import { DefenseAttack, droneWeapon } from '@/components/combat/DefenseAttack';
import { ActionFrame } from '@/components/combat/board/ActionFrame';
import { areaTargetText, areaTargets, coverProblem, NOBODY, type AreaPick } from '@/lib/fireModes';
import { allDetails, resetBoard, withResult } from './__fixtures__/board';
import { goButton, pickOption } from './__fixtures__/pickOption';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE, SYN_WEAPON_PISTOL } from '@shared/data/__fixtures__/syntheticCatalog';
import { SHIELD_ERRORS } from '@shared/combat/shield';
import type { AreaAttackResult, AreaTargetResult, CombatResult, CombatantView, CombatStatus, EncounterView, ShieldInterposeResult, ShieldView } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { DefenseView } from '@shared/types/netrun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const held = (more: Partial<ShieldView> = {}): ShieldView => ({ name: 'Shield', current: 8, max: 10, in_hand: true, ...more });
const combatant = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 8, DEX: 6, WILL: 4 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], shield: null, turn_action: null,
  weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } },
  defeated: false, can_dodge: true, defense_spot: null, initiative: null, initiative_roll: null, ...extra,
} as CombatantView);
const YOU = combatant('you', { kind: 'player', weapons: null, skills: { handgun: 2 } });
const GUARD = combatant('guard', { sort: 2, shield: held() });
const view = (...combatants: CombatantView[]): EncounterView =>
  ({ id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants, blast: null }) as EncounterView;
const PISTOL = { inventory_id: 'w', name: '[EXAMPLE] Pistol', range_names: ['Pistol'], rof: 2, quality: 'standard', damage: '2d6', skill: 'Handgun', kind: 'ranged', jammed: false, equipped: true, quantity: 1, suppressive: true };
const status = { inventory_character_id: 'c', effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, weapons: [PISTOL], shields: [] } as unknown as CombatStatus;
const took = (more: Partial<ShieldInterposeResult> = {}): ShieldInterposeResult => ({ name: 'Shield', hp_before: 8, hp_after: 2, hp_max: 10, absorbed: 6, excess_lost: 0, destroyed: false, ...more });
const attack = { hit: true, rollResult: 15, dv: 13, d10Roll: 7, stat: 6, skill: 2 } as CombatResult['attack'];

let container: HTMLElement;
let root: Root;
const logged = vi.fn((...args: Parameters<ReturnType<typeof useCombatStore.getState>['setLastResult']>) => useCombatStore.getState().setLastResult(...args));
const click = (el: HTMLElement) => act(async () => { el.click(); });
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text))!;
/** The checkbox of the label that says this, or undefined. */
const box = (text: string) => [...container.querySelectorAll('label')].find((l) => l.textContent?.includes(text))?.querySelector('button') as HTMLButtonElement | undefined;
const render = (el: ReactElement) => act(async () => { root.render(el); });
const form = (e: EncounterView) => render(withResult(CAMPAIGN, createElement(YourAction, {
  campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter: e, setLastResult: logged, onAttacked: async () => undefined, status,
})));

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ character: { name: 'V' } });
  api.post.mockRejectedValue(new ApiError(409, 'Stub'));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => {
    setCatalogSnapshot({ weapons: [SYN_WEAPON_PISTOL], 'range-table': SYN_RANGE_TABLE } as never);
    useCatalogStore.setState({ snapshotVersion: `t-${Math.random()}`, status: 'ready' } as never);
    useNetrunningStore.setState({ state: null, defenses: [] });
  });
});
afterEach(() => {
  resetBoard();
  act(() => { root.unmount(); });
  container.remove();
  setCatalogSnapshot({});
  useCatalogStore.setState({ snapshotVersion: null });
});

const WAY = 'The target puts the shield in the way';

describe('the Attack form', () => {
  it('offers the shield next to the dodge, one or the other, and says what it took', async () => {
    await form(view(YOU, GUARD));
    expect(container.textContent).toContain(`${WAY} (Shield, HP 8/10)`);
    await click(box('The target dodges')!);
    await click(box(WAY)!);
    expect([box('The target dodges')!.getAttribute('aria-checked'), box(WAY)!.getAttribute('aria-checked')]).toEqual(['false', 'true']);
    await pickOption(container, 'attack-range-label', '0–');
    api.post.mockResolvedValue({ attack, defense: { mode: 'dv', dv: 13 }, shield: took(), hp_before: 20, hp_after: 20, death_save_required: false } as CombatResult);
    await click(goButton(container));
    expect(api.post.mock.calls[0]).toEqual(['/api/game/attack', expect.objectContaining({ target_id: 'guard', dodge: false, interpose: true })]);
    expect(container.textContent).toContain('Shield takes 6 (HP 8 → 2)');
    expect(logged.mock.calls[0][1]).toContain('; Shield takes 6 (HP 8 → 2)');
  });

  it('offers none that is broken or not in hand, and forgets the choice when it is gone', async () => {
    await form(view(YOU, GUARD));
    await click(box(WAY)!);
    for (const shield of [null, held({ current: 0 }), held({ in_hand: false })]) {
      await form(view(YOU, { ...GUARD, shield }));
      expect(box(WAY)).toBeUndefined();
    }
    await pickOption(container, 'attack-range-label', '0–');
    await click(goButton(container));
    expect(api.post.mock.calls[0][1]).not.toHaveProperty('interpose');
  });

  it('Suppressive Fire leaves out who is behind one, and says so', async () => {
    await form(view(YOU, GUARD, combatant('open', { sort: 3 })));
    await pickOption(container, 'attack-fire-label', 'Suppressive');
    const list = container.querySelector('fieldset')!;
    expect(list.textContent).toContain('[EXAMPLE] open');
    expect(list.textContent).not.toContain('[EXAMPLE] guard');
    expect(container.textContent).toContain(SHIELD_ERRORS.BEHIND);
  });
});

describe('an area', () => {
  it('asks who is behind their shield: then no dodge and no other cover', async () => {
    let pick: AreaPick = NOBODY;
    const show = () => render(createElement(AreaTargets, { label: 'In it', targets: [GUARD], canDodge: () => true, value: pick, onChange: (v) => { pick = v; }, cover: true, shield: true }));
    await show();
    expect(box('behind the shield')).toBeUndefined();
    await click(box('[EXAMPLE] guard')!); await show();
    await click(container.querySelector<HTMLElement>('[aria-label="[EXAMPLE] guard dodges"]')!); await show();
    await click(box('behind the shield (8 HP)')!); await show();
    expect([container.querySelector('[aria-label="[EXAMPLE] guard dodges"]'), container.querySelector('input')]).toEqual([null, null]);
    expect(areaTargets(pick, [GUARD], () => true)).toEqual([{ id: 'guard', dodge: false, interpose: true }]);
    expect(areaTargets(pick, [{ ...GUARD, shield: null }], () => true)).toEqual([{ id: 'guard', dodge: true }]); // the shield is gone
  });

  it('says what the shield did for each of them', () => {
    const line = (area: 'shell' | 'blast', more: Partial<AreaTargetResult>) => areaTargetText(
      { target_id: 'x', target_kind: 'npc', name: 'X', hp_before: 20, hp_after: 20, death_save_required: false, ...more }, { attack, area } as AreaAttackResult);
    const broken = took({ hp_after: 0, absorbed: 8, excess_lost: 6, destroyed: true });
    expect(line('blast', { shield: took() })).toBe('X: unhurt, Shield takes 6 (HP 8 → 2)');
    expect(line('shell', { shield: broken })).toBe('X: unhurt, Shield takes 8 (HP 8 → 0), destroyed; 6 lost');
    expect(line('blast', { shield: broken, hp_after: 6, damage: { kind: 'attack', raw_damage: 14, armor_sp: 0 } as never })).toBe('X: Shield takes 8 (HP 8 → 0), destroyed; 6 lost; 14 against SP 0; HP 20 → 6');
    expect(line('blast', { open: true })).toContain('the GM says whether it reaches them');
  });
});

describe('a choice belongs to its target', () => {
  it('is not kept for the next one when the first goes down', async () => {
    const next = combatant('next', { sort: 3, shield: held() });
    await form(view(YOU, GUARD, next));
    await click(box(WAY)!);
    expect(box(WAY)!.getAttribute('aria-checked')).toBe('true');
    await form(view(YOU, { ...GUARD, defeated: true }, next));
    expect(box(WAY)!.getAttribute('aria-checked')).toBe('false');
  });

  it('cover typed in before the shield went up does not count', () => {
    const pick: AreaPick = { ...NOBODY, hit: new Set(['guard']), cover: new Map([['guard', '0']]) };
    expect(coverProblem(pick, [GUARD])).not.toBe('');
    expect(coverProblem({ ...pick, shield: new Set(['guard']) }, [GUARD])).toBe('');
  });

  it('a shield that took a hit makes an open sheet read its items again', async () => {
    const fetchInventory = vi.fn(async () => undefined);
    useInventoryStore.setState({ characterId: 'c', fetchInventory } as never);
    const answer = (current: number) => api.get.mockResolvedValueOnce({ ...status, shields: [{ inventory_id: 's', current }] });
    answer(8); await act(async () => { await useCombatStore.getState().fetchStatus(CAMPAIGN); });
    fetchInventory.mockClear();
    answer(8); await act(async () => { await useCombatStore.getState().fetchStatus(CAMPAIGN); });
    expect(fetchInventory).not.toHaveBeenCalled();
    answer(2); await act(async () => { await useCombatStore.getState().fetchStatus(CAMPAIGN); });
    expect(fetchInventory).toHaveBeenCalledWith('c');
  });
});

describe('a Defense', () => {
  it('asks for the shield of its target too', async () => {
    const drone = { architecture: 'lab', id: 'def-1-0', level: '2', name: '[EXAMPLE] walker', kind: 'active', controller: 'demon', can_counter: false, combatant_id: 'walker', ready: 'demon', weapons: [{ name: '[EXAMPLE] Blade', kind: 'melee' }] } as DefenseView;
    await render(createElement(ActionFrame, null, createElement(DefenseAttack, {
      campaignId: CAMPAIGN, drone, attacker: combatant('walker'), targets: [GUARD], target: GUARD, weapon: droneWeapon(drone, ''), onWeapon: () => undefined, setLastResult: logged, onAttacked: async () => undefined,
    })));
    await click(box(WAY)!);
    await click(goButton(container));
    expect(api.post.mock.calls[0]).toEqual(['/api/game/defense-attack', { campaign_id: CAMPAIGN, combatant_id: 'walker', target_id: 'guard', weapon: '[EXAMPLE] Blade', location: 'body', interpose: true }]);
  });
});

describe('the details of a combatant', () => {
  const details = (...rows: CombatantView[]) => render(allDetails(CAMPAIGN, view(...rows)));

  it('shows who is behind a shield, and an NPC drops it or takes it up; a refusal is shown', async () => {
    await details({ ...YOU, shield: held({ name: '[EXAMPLE] Lid' }) }, GUARD);
    expect(container.textContent).toContain('[EXAMPLE] Lid HP 8/10 in hand: in cover');
    expect(container.querySelectorAll('[aria-label$="the shield"]')).toHaveLength(1); // the player's is an item
    api.get.mockResolvedValue({ encounter: null });
    await click(button('Drop (Action)'));
    expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/guard/shield`, { in_hand: false });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stub');
    await details(YOU, { ...GUARD, shield: held({ in_hand: false }) });
    expect(button('Take in hand (Action)')).toBeDefined();
  });
});

describe('texts', () => {
  it('a round that a shield stopped leaves nothing to the GM', () => {
    const ammo = { name: 'Odd', left: 3, gm: true as const };
    expect(ammoText({ ammo, attack, shield: took() } as CombatResult)).toBe('Fired: Odd; 3 left');
    expect(ammoText({ ammo, attack } as CombatResult)).toContain('The GM settles');
    expect(shieldText(undefined)).toBe('');
  });

  it('a melee attack at somebody behind a shield says why nothing defends', async () => {
    await render(createElement(AttackOutcome, { result: { attack, defense: { mode: 'none' }, shield: took(), hp_before: 20, hp_after: 20, death_save_required: false } as CombatResult }));
    expect(container.textContent).toContain('Defense: none, a shield is in the way');
  });

  it('an Aimed Shot can go for the shield of an NPC that has it in hand', () => {
    expect(heldItems(GUARD, null).at(-1)).toEqual({ value: 'shield', name: 'Shield' });
    expect(heldItems({ ...GUARD, shield: held({ in_hand: false }) }, null)).toHaveLength(2);
  });
});
