// @vitest-environment jsdom
// #649: the Attack form of an NPC attacker shows its lowered STAT, weapon quality and jam, blocks the attack while
// jammed, and clears the jam through the NPC route. All data is invented; network calls are stubs.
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
import { SYN_RANGE_TABLE } from '@shared/data/__fixtures__/syntheticCatalog';
import { useCombatStore } from '@/state/combatStore';
import type { CombatantView, EncounterView } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const NPC = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };

function npc(id: string, extra: Partial<CombatantView> = {}): CombatantView {
  return {
    id, kind: 'npc', name: `[EXAMPLE] ${id.slice(0, 1)}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
    armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6 }, skills: {},
    critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [],
    weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } },
    defeated: false, can_dodge: false, initiative: null, initiative_roll: null, ...extra,
  };
}

const viewOf = (jammed: boolean): EncounterView => ({
  id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [],
  combatants: [
    npc(NPC, { armor_penalty: -2, weapons: { ranged: { quality: 'poor', jammed }, melee: { quality: 'standard', jammed: false } } }),
    npc(OTHER, { sort: 2 }),
  ],
});

/** The form as CombatPage renders it: the encounter comes from the store. */
function Harness() {
  const encounter = useCombatStore((s) => s.encounter);
  return createElement(YourAction, {
    campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter,
    setLastResult: () => undefined, onAttacked: async () => undefined, status: null,
  });
}

describe('AttackForm with an NPC attacker (#649)', () => {
  let container: HTMLElement;
  let root: Root;
  const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text));

  /** An NPC's ranged attack needs a skill choice, which disables Attack by itself: choose one so only the jam can. */
  const chooseHandgun = async () => {
    await pickOption(container, 'attack-skill-label', 'Handgun');
    await pickOption(container, 'attack-type-label', 'Pistol'); // #519: a typed-in weapon says no type
    await pickOption(container, 'attack-range-label', '0–9');
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ 'range-table': SYN_RANGE_TABLE } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      useCombatStore.getState().applyEncounter(viewOf(true));
      root.render(createElement(Harness));
    });
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
  });

  it('shows the lowered STAT, the quality and the jam, and blocks the attack', async () => {
    await chooseHandgun();
    expect(container.textContent).toContain('+ Handgun lv 0');
    expect(container.textContent).toContain('REF 4 (6, armor -2) · Poor weapon · Jammed');
    expect(container.textContent).toContain('Weapon jammed: clearing it takes an Action.');
    expect(goButton(container).disabled).toBe(true);
  });

  it('Clear Jam posts to the NPC route, the notice goes away and Attack is enabled', async () => {
    await chooseHandgun();
    api.post.mockResolvedValueOnce({ was_jammed: true });
    api.get.mockResolvedValueOnce({ encounter: viewOf(false) });
    await act(async () => { button('Clear Jam')!.click(); });
    expect(api.post).toHaveBeenCalledWith(`/api/game/encounter/${CAMPAIGN}/combatants/${NPC}/clear-jam`, { attack_kind: 'ranged' });
    expect(container.textContent).not.toContain('Weapon jammed');
    expect(goButton(container).disabled).toBe(false);
  });

  it('a refusal is shown and the jam stays', async () => {
    api.post.mockRejectedValueOnce(new ApiError(404, 'Combatant not found'));
    api.get.mockResolvedValueOnce({ encounter: viewOf(true) });
    await act(async () => { button('Clear Jam')!.click(); });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Combatant not found');
    expect(container.textContent).toContain('Weapon jammed');
  });
});
