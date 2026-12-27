// @vitest-environment jsdom
// #655: the NPC row's "−" opens a damage form that posts one hit to the server; the log line is the server's result.
// All data is invented; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { Board, logText, resetBoard } from './__fixtures__/board';
import { useCampaignStore } from '@/state/campaignStore';
import { useCombatStore } from '@/state/combatStore';
import type { CombatantView, CombatResult, EncounterView } from '@shared/types/combat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const CAMPAIGN_B = '22222222-2222-4222-8222-222222222222';
const A = '44444444-4444-4444-8444-444444444444';
const B = '55555555-5555-4555-8555-555555555555';
const api = apiClient as unknown as Record<'get' | 'post' | 'patch', ReturnType<typeof vi.fn>>;

function npc(id: string, name: string, extra: Partial<CombatantView> = {}): CombatantView {
  return {
    id, kind: 'npc', name, npc_id: null, sort: 1, hp: { current: 20, max: 20 },
    armor: { head: { current: 0, max: 0 }, body: { current: 11, max: 11 } }, stats: { REF: 6, DEX: 6 }, skills: {},
    critical_injuries: [], death_save_penalty: 0, armor_penalty: 0,
    weapons: { ranged: { quality: 'standard', jammed: false }, melee: { quality: 'standard', jammed: false } },
    defeated: false, can_dodge: false, initiative: null, initiative_roll: null, ...extra,
  };
}
const viewOf = (...combatants: CombatantView[]): EncounterView => ({
  id: 'e', campaign_id: CAMPAIGN, round: null, active_combatant_id: null, turn_version: 0, order: [], combatants,
});
const both = () => viewOf(npc(A, '[EXAMPLE] A'), npc(B, '[EXAMPLE] B', { sort: 2 }));

const bodyHit: CombatResult = {
  attack: { hit: true, rollResult: 0, dv: 0, critical: false }, hp_before: 20, hp_after: 16, death_save_required: false,
  damage: {
    raw_damage: 15, armor_sp: 11, sp_after_ablation: 10, penetrating_damage: 4,
    location: 'body', kind: 'attack', effective_sp: 11, multiplier: 1,
  },
};

describe('NPC damage form in the details (#655, #784)', () => {
  let container: HTMLElement;
  let root: Root;
  const labelled = <T extends HTMLElement = HTMLButtonElement>(label: string) =>
    document.querySelector<T>(`[aria-label="${label}"]`);
  const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text);
  const dialog = () => document.querySelector('[role="dialog"]');
  const close = () => act(async () => { [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === 'Close')!.click(); });
  const open = (name: string) => act(async () => { labelled(`Details of ${name}`)!.click(); });
  const type = (value: string) => act(async () => {
    const input = labelled<HTMLInputElement>('NPC damage amount')!;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const choose = async (label: string, option: string) => {
    const key = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await act(async () => { key(labelled(label)!); });
    const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith(option))!;
    await act(async () => { key(item); });
  };
  const apply = () => act(async () => { button('Apply damage')!.click(); });
  const render = (campaignId: string) => act(async () => { root.render(createElement(Board, { campaignId })); });

  beforeEach(async () => {
    vi.resetAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    resetBoard();
    useCombatStore.setState({ error: null });
    useCombatStore.getState().applyEncounter(both());
    await render(CAMPAIGN);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
  });

  it('opens for the one it was asked for and changes nothing by itself', async () => {
    await open('[EXAMPLE] A');
    expect(labelled('Damage to [EXAMPLE] A')).not.toBeNull();
    expect(labelled('Damage to [EXAMPLE] B')).toBeNull();
    await close();
    expect(labelled('NPC damage amount')).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
    expect(api.patch).not.toHaveBeenCalled();
    expect(logText()).toBe('');
  });

  it('Apply posts the hit, logs the server result, empties the form and shows the re-read HP', async () => {
    api.post.mockResolvedValueOnce(bodyHit);
    api.get.mockResolvedValueOnce({ encounter: viewOf(npc(A, '[EXAMPLE] A', { hp: { current: 16, max: 20 } })) });
    await open('[EXAMPLE] A');
    await type('15');
    await apply();
    expect(api.post).toHaveBeenCalledWith(
      `/api/game/encounter/${CAMPAIGN}/combatants/${A}/damage`, { amount: 15, location: 'body', attack_kind: 'ranged' },
    );
    expect(logText()).toContain('[EXAMPLE] A took raw 15 vs SP 11: HP 20 → 16');
    expect(labelled<HTMLInputElement>('NPC damage amount')!.value).toBe('');
    expect(dialog()!.textContent).toContain('16/20');
    expect(container.textContent).toContain('16/20');
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('Direct hides the attack kind and sends the amount only', async () => {
    api.post.mockResolvedValueOnce(bodyHit);
    api.get.mockResolvedValueOnce({ encounter: both() });
    await open('[EXAMPLE] A');
    await choose('NPC damage location', 'Direct');
    expect(labelled('NPC damage attack kind')).toBeNull();
    await type('4');
    await apply();
    expect(api.post.mock.calls[0][1]).toEqual({ amount: 4 });
  });

  it('an invalid amount is refused in the form without a request', async () => {
    await open('[EXAMPLE] A');
    await type('1.5');
    await apply();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe('Enter a whole damage amount from 1 to 1000');
    expect(api.post).not.toHaveBeenCalled();
  });

  it('while a request runs, nothing in the form can be pressed again', async () => {
    let settle!: (r: CombatResult) => void;
    api.post.mockReturnValueOnce(new Promise<CombatResult>((r) => { settle = r; }));
    api.get.mockResolvedValue({ encounter: both() });
    await open('[EXAMPLE] B');
    expect(labelled('Heal [EXAMPLE] B')!.disabled).toBe(true); // at full HP
    await close();
    act(() => { useCombatStore.getState().applyEncounter(viewOf(npc(A, '[EXAMPLE] A', { hp: { current: 16, max: 20 } }))); });
    await open('[EXAMPLE] A');
    expect(labelled('Heal [EXAMPLE] A')!.disabled).toBe(false);
    await type('5');
    await apply();
    expect([button('…')!.disabled, labelled('Heal [EXAMPLE] A')!.disabled, labelled<HTMLInputElement>('NPC damage amount')!.disabled]).toEqual([true, true, true]);
    await act(async () => { settle(bodyHit); });
    expect(button('Apply damage')!.disabled).toBe(false);
  });

  it('a hit whose dialog was closed meanwhile is still logged, a refusal too', async () => {
    let settle!: (r: CombatResult) => void;
    let refuse!: (e: Error) => void;
    api.post.mockReturnValueOnce(new Promise<CombatResult>((r) => { settle = r; })).mockReturnValueOnce(new Promise((_, r) => { refuse = r; }));
    api.get.mockResolvedValue({ encounter: both() });
    for (const end of [() => settle(bodyHit), () => refuse(new ApiError(409, 'Combatant is defeated'))]) {
      await open('[EXAMPLE] A');
      await type('5');
      await apply();
      await close();
      await act(async () => { end(); });
    }
    expect(logText()).toBe('[EXAMPLE] A: Combatant is defeated\n[EXAMPLE] A took raw 15 vs SP 11: HP 20 → 16');
    expect(useCombatStore.getState().combatLog[1].tag).toBe('-4 HP');
  });

  it('a refusal stays in the form; if the row is gone it goes to the log', async () => {
    api.post.mockRejectedValue(new ApiError(409, 'Combatant is defeated'));
    api.get.mockResolvedValueOnce({ encounter: both() });
    await open('[EXAMPLE] A');
    await type('5');
    await apply();
    expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe('Combatant is defeated');
    expect(labelled<HTMLInputElement>('NPC damage amount')!.value).toBe('5');
    expect(logText()).toBe('');

    api.get.mockResolvedValueOnce({ encounter: viewOf(npc(B, '[EXAMPLE] B')) });
    await apply();
    expect(labelled('NPC damage amount')).toBeNull();
    expect(logText()).toContain('[EXAMPLE] A: Combatant is defeated');
  });

  it('a refusal whose re-read also fails still shows the refusal', async () => {
    api.post.mockRejectedValueOnce(new ApiError(409, 'Combatant is defeated'));
    api.get.mockRejectedValueOnce(new ApiError(500, 'Internal server error'));
    await open('[EXAMPLE] A');
    await type('5');
    await apply();
    expect(document.querySelector('form [role="alert"]')?.textContent).toBe('Combatant is defeated');
    expect(logText()).toBe('');
  });

  it('a campaign switch during a request closes the form and logs nothing', async () => {
    let settle!: (r: CombatResult) => void;
    api.post.mockReturnValueOnce(new Promise<CombatResult>((r) => { settle = r; }));
    api.get.mockResolvedValue({ encounter: null });
    await open('[EXAMPLE] A');
    await type('5');
    await apply();
    await act(async () => { useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN_B } as never }); });
    await render(CAMPAIGN_B);
    expect(labelled('NPC damage amount')).toBeNull();
    await act(async () => { settle(bodyHit); });
    expect(logText()).toBe('');
    await act(async () => { useCampaignStore.setState({ activeCampaign: null }); });
  });

  it('says who has to get to cover, the player too; "In cover" takes it off and reads the fight again (#523)', async () => {
    const vee = npc(B, '[EXAMPLE] Vee', { kind: 'player', must_take_cover: true });
    await act(async () => { useCombatStore.getState().applyEncounter(viewOf(npc(A, '[EXAMPLE] A', { must_take_cover: true }), vee)); });
    expect(container.textContent!.match(/Has to get to cover/g)).toHaveLength(2); // in the status bar and on the card
    await open('[EXAMPLE] A');
    api.post.mockResolvedValueOnce({ must_take_cover: false });
    api.get.mockResolvedValue({ encounter: viewOf(npc(A, '[EXAMPLE] A'), vee) });
    await act(async () => { labelled('[EXAMPLE] A is in cover')!.click(); });
    expect(api.post.mock.calls).toEqual([[`/api/game/encounter/${CAMPAIGN}/combatants/${A}/cover`, { must: false }]]);
    expect(labelled('[EXAMPLE] A is in cover')).toBeNull();
    await close();
    await open('[EXAMPLE] V (you)');
    expect(labelled('[EXAMPLE] Vee is in cover')).not.toBeNull();
    await act(async () => { useCombatStore.getState().applyEncounter(viewOf(npc(A, '[EXAMPLE] A', { must_take_cover: true, defeated: true }))); });
    expect(container.textContent).not.toContain('Has to get to cover');
  });
});
