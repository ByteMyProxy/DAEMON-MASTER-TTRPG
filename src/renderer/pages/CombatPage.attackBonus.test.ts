// @vitest-environment jsdom
// #551, #519: the Attack form asks for the exact distance only when a cyberoptic needs it, says what is added, and forgets the range
// when the target changes, also by itself. All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { YourAction } from '@/components/combat/board/YourAction';
import { goButton, pickOption } from './__fixtures__/pickOption';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { attackBonusLine } from './combatHelpers';
import { useCombatStore } from '@/state/combatStore';
import type { AttackBonusView } from '@shared/data/attackBonus';
import type { CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const [PLAYER, FIRST, SECOND, PISTOL] = ['3', '4', '5', '6'].map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`);
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const TELE: AttackBonusView = { name: 'TeleOptics', kind: 'range', min_range: 30, value: 3 };
const PISTOL_RANGE = { name: '[EXAMPLE] range', mode: 'single', weapon: 'Pistol', bands: [{ from: 0, to: 20, dv: 11 }, { from: 21, to: 40, dv: 12 }, { from: 41, to: 80, dv: 14 }, { from: 81, to: 99, dv: null }] };
const SCOPE: AttackBonusView = { name: 'Targeting Scope', kind: 'aimed', value: 2 };

const combatant = (id: string, extra: Partial<CombatantView> = {}): CombatantView => ({
  id, kind: 'npc', name: `[EXAMPLE] ${id.slice(0, 1)}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6 }, skills: {},
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: null,
  defeated: false, can_dodge: false, initiative: null, initiative_roll: null, ...extra,
} as CombatantView);
const view = (firstDown = false): EncounterView => ({
  id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [],
  combatants: [combatant(PLAYER, { kind: 'player' }), combatant(FIRST, { sort: 2, defeated: firstDown }), combatant(SECOND, { sort: 3 })],
});
const STATUS = {
  inventory_character_id: 'c', effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 },
  weapons: [{ inventory_id: PISTOL, name: '[EXAMPLE] Pistol', range_names: ['[EXAMPLE] Pistol'], quality: 'standard', damage: '2d6', skill: 'Handgun', kind: 'ranged', jammed: false, equipped: true }],
} as unknown as CombatStatus;

/** What the status says about the pistol besides. */
let more: Partial<CombatStatus['weapons'][number]> = {};
function Harness() {
  const encounter = useCombatStore((s) => s.encounter);
  return createElement(YourAction, {
    campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter,
    setLastResult: () => undefined, onAttacked: async () => undefined, status: { ...STATUS, weapons: [{ ...STATUS.weapons[0], ...more }] },
  });
}

describe('attackBonusLine', () => {
  it('still says what the distance would add when another bonus already counts', () => {
    const line = attackBonusLine([TELE, SCOPE], { kind: 'ranged', aimed: true, mode: 'single' });
    expect(line).toContain('Targeting Scope +2');
    expect(line).toContain('TeleOptics: +3 from 30 m/yds');
    expect(attackBonusLine([TELE, SCOPE], { kind: 'ranged', aimed: true, mode: 'single', distance: 5 })).toBe('Added by gear: Targeting Scope +2');
    expect(attackBonusLine([TELE, SCOPE], { kind: 'ranged', aimed: false, mode: 'autofire' })).toBe(''); // no distance asked for a burst
  });
});

describe('AttackForm with cyberoptics (#551)', () => {
  let container: HTMLElement;
  let root: Root;
  const field = () => container.querySelector<HTMLInputElement>('#attack-distance');
  const range = (option: string) => pickOption(container, 'attack-range-label', option);
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), text);
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const attack = () => act(async () => { goButton(container).click(); });
  const show = async (attack_bonuses: AttackBonusView[]) => {
    api.get.mockResolvedValue({ character: { name: 'V' }, attack_bonuses });
    await act(async () => {
      useCombatStore.getState().applyEncounter(view());
      root.render(createElement(Harness));
    });
  };

  beforeEach(() => {
    more = {};
    vi.clearAllMocks();
    setCatalogSnapshot({ 'range-table': [PISTOL_RANGE] } as never);
    api.post.mockRejectedValue(new ApiError(409, 'Stub'));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
  });

  it('a range that starts far enough gives the bonus by itself', async () => {
    await show([TELE]);
    expect(field()).toBeNull();
    expect(container.textContent).not.toContain('TeleOptics');
    await range('41–80');
    expect(field()).toBeNull();
    expect(container.textContent).toContain('Added by gear: TeleOptics +3');
    await attack();
    expect(api.post).toHaveBeenCalledWith('/api/game/attack', expect.objectContaining({ target_id: FIRST, distance: 41 }));
  });

  it('asks for the exact distance only in the range where the bonus begins, says what it does and sends it', async () => {
    await show([TELE, SCOPE]);
    await range('0–20');
    expect(field()).toBeNull();
    await range('21–40');
    expect(container.textContent).toContain('TeleOptics: +3 from 30 m/yds. Enter the distance to use it.');
    await type('29');
    expect(container.textContent).not.toContain('TeleOptics');
    await type('30');
    expect(container.textContent).toContain('Added by gear: TeleOptics +3');
    await attack();
    expect(api.post).toHaveBeenCalledWith('/api/game/attack', expect.objectContaining({ target_id: FIRST, distance: 30 }));
  });

  it('what is on the gun counts like cyberoptics, and says whether a Smartgun is connected (#605)', async () => {
    more = { smartgun: 'connected', attack_bonuses: [{ name: 'Smartgun Link', kind: 'ranged', value: 1 }, { name: 'Long Glass', kind: 'range', min_range: 30, value: 2 }] };
    await show([]);
    expect(container.textContent).toContain('Smartgun Link connected');
    expect(container.textContent).toContain('Added by gear: Smartgun Link +1');
    await range('21–40');
    await type('30');
    expect(container.textContent).toContain('Added by gear: Long Glass +2, Smartgun Link +1');
    expect(container.textContent).toContain('(12 - 3)');
  });

  it('an unconnected link adds nothing; a gun that needs it cannot be fired (#605)', async () => {
    more = { smartgun: 'unconnected' };
    await show([]);
    await range('0–20');
    expect(container.textContent).toContain('Smartgun Link not connected, so it adds nothing');
    expect(goButton(container).disabled).toBe(false);
    more = { smartgun: 'unconnected', connection_problem: '[EXAMPLE] Connect it' };
    await show([]);
    expect(container.textContent).toContain('[EXAMPLE] Connect it.');
    expect(container.textContent).toContain('Smartgun Link not connected');
    expect(goButton(container).disabled).toBe(true);
  });

  it.each(['far', '20', '41', '29.5'])('refuses %s: no whole number in the chosen range', async (text) => {
    await show([TELE]);
    await range('21–40');
    await type(text);
    await attack();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('The distance must be a whole number in this range (21–40 m/yds)');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('without the exact distance the start of the range is sent', async () => {
    await show([TELE]);
    await range('21–40');
    await attack();
    expect(api.post.mock.calls[0][1]).toMatchObject({ distance: 21 });
  });

  it('forgets the range when the target goes down and the next one takes its place', async () => {
    await show([TELE]);
    await range('41–80');
    await act(async () => { useCombatStore.getState().applyEncounter(view(true)); });
    expect(container.textContent).toContain('Choose the range');
    await attack();
    expect(api.post).not.toHaveBeenCalled();
    await range('21–40');
    await attack();
    expect(api.post.mock.calls[0][1]).toMatchObject({ target_id: SECOND, distance: 21 });
  });

  it('no field without a piece that needs it', async () => {
    await show([SCOPE]);
    expect(field()).toBeNull();
    expect(container.textContent).not.toContain('Targeting Scope'); // not an Aimed Shot
  });
});
