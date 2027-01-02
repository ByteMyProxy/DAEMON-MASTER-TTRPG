// @vitest-environment jsdom
// #487: wound tracker, Death Save as a target, the sheet areas, fashion rows and Reputation events. Invented
// [EXAMPLE] data; network calls are stubs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { apiClient } from '@/lib/api';
import { StatusTab } from './StatusTab';
import { OverviewTab } from './OverviewTab';
import { sheetPatch } from './SheetNotes';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { useCampaignStore } from '@/state/campaignStore';
import { useReputationStore } from '@/state/reputationStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ID = '11111111-1111-4111-8111-111111111111';
const CAMP = '33333333-3333-4333-8333-333333333333';
const api = apiClient as unknown as { get: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };
const MESH = {
  name: '[EXAMPLE] Marrow Mesh', type: 'borgware', humanity_loss: '7 (2d6)', cost: 100, availability: 'premium', install: 'clinic',
  description: 'Increases BODY by 2. This changes the HP and Death Save of the wearer.',
};
const row = (name: string, item_category: string, over: object = {}) => ({
  id: name, item_key: `${item_category}:${name.toLowerCase()}`, item_name: name, item_category, item_data: '{}', quantity: 1, equipped: 0, slot: null, ...over,
});
const sheet = (extra: Partial<CyberpunkCharacter> = {}): CyberpunkCharacter => ({
  name: '[EXAMPLE] V', role: 'Solo',
  stats: { INT: 5, REF: 5, DEX: 5, TECH: 5, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 5 },
  hp: { current: 40, max: 40 }, death_save: 6, skills: [], ...extra,
} as CyberpunkCharacter);

describe('sheet Status (#487)', () => {
  let container: HTMLElement;
  let root: Root;
  let items: unknown[];
  const render = async (props: Parameters<typeof StatusTab>[0]) => { await act(async () => { root.render(createElement(StatusTab, props)); }); };
  const tracker = () => container.querySelector('[data-testid="wound-tracker"]')?.textContent;
  const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label);
  const click = async (label: string) => { await act(async () => { button(label)!.click(); }); };
  const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    items = [];
    api.get.mockImplementation(async (url: string) => (url.endsWith('/items') ? { items } : { balance: 100 }));
    api.patch.mockResolvedValue({});
    setCatalogSnapshot({ cyberware: [MESH] } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
    setCatalogSnapshot({});
    useReputationStore.setState({ status: null });
    useCampaignStore.setState({ activeCampaign: null });
  });

  it('says what street drug the character is on, and until when (#611)', async () => {
    api.get.mockImplementation(async (url: string) => (url.endsWith('/items') ? { items } : url.includes('/game/character/')
      ? { character: sheet(), street_drugs: [{ name: '[EXAMPLE] Fizz', hours_left: 4, ends: '2045-01-01T12' }] } : { balance: 100 }));
    await render({ character: sheet(), characterId: ID, campaignId: CAMP });
    expect(container.textContent).toContain('On [EXAMPLE] Fizz: 4 hours left, until Sun, January 1, 2045');
  });

  it.each([
    [40, 'Full Health', 'No wound penalty'],
    [20, 'Lightly Wounded', 'No wound penalty'],
    [19, 'Seriously Wounded', '-2 to all Actions'],
    [0, 'Mortally Wounded', '-4 to all Actions'],
  ])('%i of 40 HP: %s, %s, on both tabs', async (current, state, penalty) => {
    await render({ character: sheet({ hp: { current, max: 40 } }) });
    expect(tracker()).toBe(`${current} / 40 HP${state}Seriously Wounded below 20 HP${penalty}`);
    await act(async () => { root.render(createElement(OverviewTab, { character: sheet({ hp: { current, max: 40 } }) })); });
    expect(tracker()).toBe(`${state}Seriously Wounded below 20 HP${penalty}`);
  });

  it('the Death Save is a target with its running penalty, outside combat too', async () => {
    await render({ character: sheet() });
    expect(container.textContent).toContain('Roll 1d10 under 6');
    expect(container.textContent).toContain('Death Save Penalty: 0');
    await render({
      character: sheet({
        death_save_penalty: 1,
        critical_injuries: [
          { name: '[EXAMPLE] Cut', body_part: 'body', effect: '', treated: false, death_save_penalty: 1 },
          { name: '[EXAMPLE] Old Cut', body_part: 'body', effect: '', treated: true, death_save_penalty: 1 },
        ] as never,
      }),
    });
    expect(container.textContent).toContain('Roll 1d10 + 2 under 6');
    expect(container.textContent).toContain('Death Save Penalty: 2');
  });

  it('a working BODY implant raises the target and BODY; a destroyed one does not', async () => {
    items = [row(MESH.name, 'cyberware', { equipped: 1 })];
    await render({ character: sheet(), characterId: ID });
    expect(container.textContent).toContain('under 8');
    await act(async () => { root.render(createElement(OverviewTab, { character: sheet(), characterId: ID })); });
    expect(container.textContent).toContain('BODY8(base 6)');
    items = [row(MESH.name, 'cyberware', { equipped: 1, item_data: '{"destroyed":true}' })];
    await act(async () => { root.render(createElement(StatusTab, { character: sheet(), characterId: ID, key: 'b' })); });
    expect(container.textContent).toContain('under 6');
  });

  it('fashion comes from the inventory', async () => {
    items = [row('[EXAMPLE] Coat', 'fashion', { quantity: 2, equipped: 1 }), row('[EXAMPLE] Rope', 'gear')];
    await render({ character: sheet({ fashion: [{ name: '[EXAMPLE] Sold Hat', cost: 0 }] as never }), characterId: ID });
    expect(container.textContent).toContain('[EXAMPLE] Coat x2 (worn)');
    expect(container.textContent).not.toContain('Sold Hat');
    expect(container.textContent).not.toContain('[EXAMPLE] Rope');
  });

  it('edits the sheet areas and re-reads the character', async () => {
    const onSheetSaved = vi.fn();
    await render({ character: sheet({ housing: '[EXAMPLE] Cube', rent_due_eb: 1500 }), characterId: ID, onSheetSaved });
    expect(container.textContent).toContain('[EXAMPLE] Cube');
    expect(container.textContent).toContain('1,500 eb');
    await click('Edit');
    await type(container.querySelector('textarea')!, '[EXAMPLE] Smoke\n\n[EXAMPLE] Synth');
    const inputs = [...container.querySelectorAll('input')];
    await type(inputs[0], '');
    await type(inputs[3], '50');
    await click('Save');
    expect(api.patch).toHaveBeenCalledWith(`/api/characters/${ID}/sheet`, {
      addictions: ['[EXAMPLE] Smoke', '[EXAMPLE] Synth'], housing: null, hp_max_override: 50, // only what changed
    });
    expect(onSheetSaved).toHaveBeenCalledTimes(1);
    expect(button('Save')).toBeUndefined();
  });

  it('stays open until the character is read again; an unchanged draft sends nothing', async () => {
    let read!: () => void;
    await render({ character: sheet(), characterId: ID, onSheetSaved: () => new Promise<void>((r) => { read = r; }) });
    await click('Edit');
    await click('Save');
    expect(api.patch).not.toHaveBeenCalled();
    await click('Edit');
    await type(container.querySelectorAll('input')[0], '[EXAMPLE] Cube');
    await click('Save');
    expect(api.patch).toHaveBeenCalledWith(`/api/characters/${ID}/sheet`, { housing: '[EXAMPLE] Cube' });
    expect(button('Edit')).toBeUndefined();
    await act(async () => { read(); });
    expect(button('Edit')).toBeDefined();
  });

  it('a failed save keeps the draft; without a save callback there is no Edit', async () => {
    api.patch.mockRejectedValue(new Error('boom'));
    await render({ character: sheet(), characterId: ID, onSheetSaved: vi.fn() });
    await click('Edit');
    await type(container.querySelectorAll('input')[0], '[EXAMPLE] Cube');
    await click('Save');
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Could not save the sheet');
    expect(button('Save')).toBeDefined();
    await act(async () => { root.render(createElement(StatusTab, { character: sheet(), characterId: ID, key: 'ro' })); });
    expect(button('Edit')).toBeUndefined();
  });

  describe('lifepath (#490)', () => {
    const lifepath_record = {
      counts: { enemies: { count: 1, roll: 8 } },
      entries: [
        { table: 'personality', label: 'Like?', result: '[EXAMPLE] Shy', how: 'rolled' as const, roll: 1 },
        { table: 'enemies_cause', label: 'Cause?', n: 1, result: '[EXAMPLE] Lied', how: 'chosen' as const },
      ],
    };
    const rows = [1, 2, 3, 4, 5, 6].map((n) => ({ table: 'personality', table_label: 'Like?', die: 6 as const, roll_min: n, roll_max: n, result: `[EXAMPLE] Mood ${n}` }));
    const select = (label: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    const pick = (label: string, value: string) => act(async () => {
      select(label).value = value;
      select(label).dispatchEvent(new Event('change', { bubbles: true }));
    });

    it('older characters show their free text; a record is grouped and shown above it', async () => {
      await render({ character: sheet({ lifepath: '[EXAMPLE] old text' }) });
      expect(container.textContent).toContain('[EXAMPLE] old text');
      expect(button('Edit lifepath')).toBeUndefined();
      await render({ character: sheet({ lifepath: '[EXAMPLE] notes', lifepath_record }) });
      expect(container.querySelector('section[aria-label="Enemy 1"]')!.textContent).toBe('Enemy 1Cause?[EXAMPLE] Lied');
      expect(container.textContent!.indexOf('[EXAMPLE] Shy')).toBeLessThan(container.textContent!.indexOf('[EXAMPLE] notes'));
    });

    it('edits each field and saves the whole record', async () => {
      setCatalogSnapshot({ lifepath: rows });
      const onSheetSaved = vi.fn();
      await render({ character: sheet({ lifepath_record }), characterId: ID, onSheetSaved });
      await click('Edit lifepath');
      expect(select('Like?').selectedOptions[0].text).toBe('[EXAMPLE] Shy'); // no longer in the catalog, still shown
      await pick('Like?', '4');
      await pick('Enemy 1: who was wronged?', 'them');
      await pick('Enemy 1: Cause?', '#write');
      await type(container.querySelector('input[aria-label="Enemy 1: Cause?, your own words"]')!, '[EXAMPLE] Stole a bike');
      await click('Save lifepath');
      expect(api.patch).toHaveBeenCalledWith(`/api/characters/${ID}/sheet`, { lifepath_record: {
        counts: lifepath_record.counts,
        entries: [
          { table: 'personality', label: 'Like?', result: '[EXAMPLE] Mood 4', how: 'chosen' },
          { table: 'enemies_cause', label: 'Cause?', n: 1, result: '[EXAMPLE] Stole a bike', how: 'written', wronged: 'them' },
        ],
      } });
      expect(onSheetSaved).toHaveBeenCalledTimes(1);
      expect(button('Save lifepath')).toBeUndefined();
    });

    it('belongs to the first Role: a later one brings no questions, and its answers cannot drop the results (#503)', async () => {
      const own = (role: string) => [1, 2, 3, 4, 5, 6].map((n) => ({ table: `role_${role.toLowerCase()}_why`, table_label: `${role} why?`, role, die: 6 as const, roll_min: n, roll_max: n, result: `[EXAMPLE] ${role} ${n}` }));
      setCatalogSnapshot({ lifepath: [...rows, ...own('Netrunner'), ...own('Tech')] as never });
      const gains = (n: number) => Array.from({ length: n }, () => ({}));
      await render({ character: sheet({ role: 'Tech', role_ability_rank: 1, role_ranks: [{ role: 'Netrunner', gains: gains(4) }, { role: 'Tech', gains: gains(1) }] }), characterId: ID, onSheetSaved: vi.fn() });
      await click('Edit lifepath');
      expect([!!select('Netrunner why?'), !!select('Tech why?')]).toEqual([true, false]);
    });

    it('a failed save keeps the draft', async () => {
      setCatalogSnapshot({ lifepath: rows });
      api.patch.mockRejectedValue(new Error('boom'));
      await render({ character: sheet({ lifepath_record }), characterId: ID, onSheetSaved: vi.fn() });
      await click('Edit lifepath');
      await pick('Like?', '');
      await click('Save lifepath');
      expect(container.querySelector('[role="alert"]')!.textContent).toBe('Could not save the lifepath');
      expect(select('Like?').value).toBe('');
    });
  });

  it('refuses a draft the server would refuse', () => {
    const d = { addictions: '', housing: '', lifestyle: '', rent: '', hpMax: '' };
    expect(sheetPatch({ ...d, rent: '1.5' }, d)).toBe('Rent must be a whole number of eb');
    expect(sheetPatch({ ...d, hpMax: '111' }, d)).toBe('Maximum HP must be a whole number from 1 to 110');
    expect(sheetPatch({ ...d, addictions: Array(21).fill('a').join('\n') }, d)).toBe('At most 20 addictions');
    const full = { addictions: 'a', housing: 'b', lifestyle: 'c', rent: '1', hpMax: '2' };
    expect(sheetPatch(d, full)).toEqual({ addictions: null, housing: null, lifestyle: null, rent_due_eb: null, hp_max_override: null });
  });

  it('Reputation events show newest first, for the active campaign only', async () => {
    const event = (at: string, amount: number, reason: string, faction?: string) => ({ at, amount, reason, ...(faction ? { faction } : {}) });
    await render({ character: sheet(), campaignId: CAMP });
    expect(container.textContent).toContain('Activate this campaign to see its Reputation');
    await act(async () => {
      useCampaignStore.setState({ activeCampaign: { id: CAMP } as never }); // starts the store's own fetch
    });
    await act(async () => {
      useReputationStore.setState({
        status: {
          base: 3, faction_modifiers: {}, corpo_heat: { level: 0, decay: 0, sources: [], consequence_tier: 'none' },
          events: [event('2026-12-01T10:00:00.000Z', 3, '[EXAMPLE] Deed'), event('2026-12-02T10:00:00.000Z', -1, '[EXAMPLE] Slip', '[EXAMPLE] Crew'), { at: '2026-12-03T10:00:00.000Z', reason: '[EXAMPLE] Fled', level: 4, negative: true, replaced: true }],
        },
      });
    });
    const lines = [...container.querySelectorAll('li')].map((l) => l.textContent);
    expect(lines).toEqual(['2026-12-03 Level 4 (negative) [EXAMPLE] Fled', '2026-12-02 -1 [EXAMPLE] Crew: [EXAMPLE] Slip', '2026-12-01 +3 [EXAMPLE] Deed']);
  });
});
