// @vitest-environment jsdom
// #599: a Smart round in the Attack form: the second chance in the odds, and Luck put aside for it. All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { YourAction } from '@/components/combat/board/YourAction';
import { goButton, pickOption } from './__fixtures__/pickOption';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { SYN_RANGE_TABLE } from '@shared/data/__fixtures__/syntheticCatalog';
import type { CombatantView, CombatStatus, EncounterView } from '@shared/types/combat';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const combatant = (id: string, kind: 'player' | 'npc'): CombatantView => ({
  id, kind, name: `[EXAMPLE] ${id}`, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
  armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 6, DEX: 6 }, skills: { handgun: 2 },
  critical_injuries: [], death_save_penalty: 0, armor_penalty: 0, timed_penalties: [], weapons: null, turn_action: null,
  defeated: false, can_dodge: false, defense_spot: null, initiative: null, initiative_roll: null,
} as unknown as CombatantView);
const encounter = { id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants: [combatant('you', 'player'), combatant('ganger', 'npc')], blast: null } as unknown as EncounterView;
const second = { by: 3, adds: 8 };
const gun = (more: object = {}) => ({
  inventory_id: 'w', name: 'Gun', range_names: ['Pistol'], rof: 2, quality: 'standard', damage: '2d6', skill: 'Handgun', kind: 'ranged', jammed: false, equipped: true, quantity: 1,
  rounds: { count: 8, size: 8 }, loaded: 'Wise', second, ...more,
});

describe('a round with a second chance', () => {
  let container: HTMLElement;
  let root: Root;
  const label = (text: string) => container.querySelector<HTMLElement>(`[aria-label="${text}"]`);
  const value = (text: string) => (label(text) as HTMLInputElement).value;
  const click = (text: string, times = 1) => act(async () => { for (let i = 0; i < times; i++) label(text)!.click(); });
  const press = async (text: string, times: number) => { for (let i = 0; i < times; i++) await click(text); };
  const show = async (weapon: object) => {
    await act(async () => { root.render(createElement(YourAction, {
      campaignId: CAMPAIGN, character: { name: 'V', role: 'Solo' } as CyberpunkCharacter, encounter, setLastResult: vi.fn(), onAttacked: async () => undefined,
      status: { inventory_character_id: 'c', effective_stats: { REF: 6, DEX: 6, MOVE: 5, EMP: 5 }, weapons: [weapon] } as unknown as CombatStatus,
    })); });
    await pickOption(container, 'attack-range-label', '80–89'); // DV 13
  };
  const chance = () => container.querySelector('[data-odds]')!.textContent!;
  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ character: { name: 'V', role: 'Solo', stats: { LUCK: 5 }, current_luck: 5 }, campaign_character_id: 'c' });
    api.post.mockRejectedValue(new ApiError(409, 'Stub'));
    setCatalogSnapshot({ 'range-table': SYN_RANGE_TABLE } as never);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => { act(() => { root.unmount(); }); container.remove(); setCatalogSnapshot({}); });

  it('counts in the chance, more so with Luck put aside', async () => {
    await show(gun({ second: undefined }));
    expect(chance()).toContain('50%'); // 6 or more: 8 + die against 13
    expect(label('Luck to put aside for the second chance')).toBeNull();
    await show(gun());
    expect(container.textContent).toContain('Wise: a miss by 3 or less is rolled once more, with 1d10 + 8');
    expect(chance()).toMatch(/70%.*6\+ on the die, or the second chance/); // and 2 to 5 miss by 0 to 3: 4 in 10 times 5 in 10
    await press('More Luck for the second chance', 3);
    expect(chance()).toContain('82%'); // 3 or more
  });

  it('both kinds of Luck share the pool and go with the attack', async () => {
    await show(gun());
    await press('More Luck for the second chance', 6);
    expect(value('Luck to put aside for the second chance')).toBe('5');
    await press('More Luck', 2);
    expect([value('Luck to spend on this roll'), value('Luck to put aside for the second chance')]).toEqual(['2', '3']);
    await act(async () => { goButton(container).click(); });
    expect(api.post.mock.calls.at(-1)).toMatchObject(['/api/game/attack', { luck_spent: 2, second_luck_spent: 3 }]);
    expect([value('Luck to spend on this roll'), value('Luck to put aside for the second chance')]).toEqual(['0', '0']);
  });

  it('is gone with an Aimed Shot, and so is its Luck', async () => {
    await show(gun());
    await press('More Luck for the second chance', 2);
    await pickOption(container, 'attack-location-label', 'Head');
    expect(label('Luck to put aside for the second chance')).toBeNull();
    expect(chance()).not.toContain('second chance');
    await act(async () => { goButton(container).click(); });
    expect(api.post.mock.calls.at(-1)![1]).not.toHaveProperty('second_luck_spent');
  });

  it('is that of the arrow somebody draws', async () => {
    await show(gun({ second: undefined, loaded: undefined, rounds: undefined, arrows: [{ item_id: 'a', name: 'Plain', rounds: 5 }, { item_id: 'b', name: 'Wise', rounds: 5, second }] }));
    expect(chance()).not.toContain('second chance');
    const select = container.querySelector('select')!;
    act(() => { select.value = 'Wise'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(chance()).toContain('or the second chance');
  });
});
