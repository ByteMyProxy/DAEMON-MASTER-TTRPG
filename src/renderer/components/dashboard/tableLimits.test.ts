// @vitest-environment jsdom
// #643: lines and veils in the window for a new campaign and in the Session Hub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { TABLE_ERRORS, TABLE_LIMITS } from '@shared/rules/tableRules';
import '@/pages/__fixtures__/pickOption'; // what jsdom lacks for a Select
import { CreateCampaignWindow } from './CreateCampaignWindow';
import { TableLimitsCard } from './TableLimitsCard';
import { limitsOf } from './TableLimitsFields';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; // the checkbox asks for it
const api = apiClient as unknown as Record<'get' | 'post' | 'patch', ReturnType<typeof vi.fn>>;
const campaign = { id: 'a', name: '[EXAMPLE]', tone: 'gritty', session_count: 0, last_played: null, character_name: null, lines: ['[EXAMPLE] spiders'], veils: [] } as never as import('@shared/types/campaign').Campaign;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  useCampaignStore.setState({ activeCampaign: campaign, campaigns: [], error: null });
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const show = (what: ReactElement) => act(async () => { root.render(what); });
const field = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const type = (label: string, text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(label), text);
  field(label).dispatchEvent(new Event('input', { bubbles: true }));
});
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent === name)!;
const click = (name: string) => act(async () => { button(name).click(); });

/** The card as the Session Hub shows it: from the store. */
function Hub() {
  const active = useCampaignStore((s) => s.activeCampaign);
  return active && createElement(TableLimitsCard, { key: active.id, campaign: active });
}

describe('the card in the Session Hub', () => {
  it('adds, edits and removes entries, and saves what was typed but not added', async () => {
    await show(createElement(Hub));
    expect(host.textContent).toContain('[EXAMPLE] spiders');
    await click('Edit');
    await type('Line 1', '[EXAMPLE] big spiders');
    await type('New line', '[EXAMPLE] clowns');
    await act(async () => { field('New line').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect([field('Line 2').value, field('New line').value]).toEqual(['[EXAMPLE] clowns', '']);
    await click('Remove line 2');
    await type('New veil', ' [EXAMPLE] surgery ');
    const saved = { lines: ['[EXAMPLE] big spiders'], veils: ['[EXAMPLE] surgery'] };
    api.patch.mockResolvedValue({ ...campaign, ...saved });
    await click('Save');
    expect(api.patch).toHaveBeenCalledWith('/api/campaigns/a', saved);
    expect(host.querySelector('input')).toBeNull();
    expect(host.textContent).toContain('[EXAMPLE] surgery');
  });

  it('says when nothing was saved, and keeps what was typed', async () => {
    await show(createElement(Hub));
    await click('Edit');
    await type('New veil', 'x');
    api.patch.mockRejectedValueOnce(new ApiError(429, 'Rate limited'));
    await click('Save');
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Not saved');
    expect(field('New veil').value).toBe('x');
    api.patch.mockRejectedValueOnce(new ApiError(400, TABLE_ERRORS.ENTRIES));
    await click('Save');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(TABLE_ERRORS.ENTRIES);
    await click('Cancel');
    expect(host.textContent).toContain('[EXAMPLE] spiders');
  });

  it('a save without an answer stays uncertain, also after Cancel, until that list is saved for certain', async () => {
    await show(createElement(Hub));
    await click('Edit');
    await click('Remove line 1');
    api.patch.mockRejectedValueOnce(new Error('offline'));
    await click('Save');
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('not certain');
    api.patch.mockRejectedValueOnce(new ApiError(429, 'Rate limited')); // says nothing about the first try
    await click('Save');
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('not certain');
    api.get.mockRejectedValue(new Error('offline'));
    await click('Cancel');
    expect(api.get).toHaveBeenCalled(); // what the server has after all
    await click('Edit');
    api.patch.mockResolvedValue(campaign);
    await click('Save');
    expect(api.patch).toHaveBeenLastCalledWith('/api/campaigns/a', { lines: campaign.lines });
    api.patch.mockClear();
    await click('Edit');
    await click('Save');
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('sends only the list that was changed, and nothing when none was', async () => {
    await show(createElement(Hub));
    await click('Edit');
    await click('Save');
    expect(api.patch).not.toHaveBeenCalled();
    expect(host.querySelector('input')).toBeNull();
    await click('Edit');
    await type('New veil', '[EXAMPLE] surgery');
    api.patch.mockResolvedValue({ ...campaign, veils: ['[EXAMPLE] surgery'] });
    await click('Save');
    expect(api.patch).toHaveBeenCalledWith('/api/campaigns/a', { veils: ['[EXAMPLE] surgery'] });
  });

  it('an answer for a campaign the player has left changes nothing, and no draft moves along', async () => {
    await show(createElement(Hub));
    await click('Edit');
    await type('New veil', 'x');
    let answer!: (c: unknown) => void;
    api.patch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await click('Save');
    await act(async () => { useCampaignStore.setState({ activeCampaign: { ...campaign, id: 'b', lines: ['[EXAMPLE] other'] } }); });
    await act(async () => { answer({ ...campaign, lines: [] }); });
    expect(useCampaignStore.getState().activeCampaign).toMatchObject({ id: 'b', lines: ['[EXAMPLE] other'] });
    expect(host.querySelector('input')).toBeNull();
  });

  it('takes no more than the server does', async () => {
    useCampaignStore.setState({ activeCampaign: { ...campaign, lines: Array.from({ length: TABLE_LIMITS.entries }, () => 'x') } });
    await show(createElement(Hub));
    await click('Edit');
    expect(field('New line')).toBeNull();
    expect(field('New veil').maxLength).toBe(TABLE_LIMITS.chars);
  });
});

it('says at the entry when the server would count it as too long', async () => {
  useCampaignStore.setState({ activeCampaign: { ...campaign, lines: ['x'] } });
  await show(createElement(Hub));
  await click('Edit');
  await type('Line 1', `${'a'.repeat(TABLE_LIMITS.chars - 2)}\u2026`);
  expect(field('Line 1').getAttribute('aria-invalid')).toBe('true');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('too long');
  await type('Line 1', 'a'.repeat(TABLE_LIMITS.chars));
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('an emptied entry is no limit', () => {
  expect(limitsOf({ lines: ['a', ' '], veils: [], newLine: ' ', newVeil: 'b' })).toEqual({ lines: ['a'], veils: ['b'] });
});

it('the window for a new campaign has both lists, and Enter in them does not send the form', async () => {
  await show(createElement(CreateCampaignWindow));
  expect(host.textContent).toContain('Lines (0 / 20)');
  await type('New line', '[EXAMPLE] spiders');
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  await act(async () => { field('New line').dispatchEvent(enter); });
  expect(enter.defaultPrevented).toBe(true);
  expect(field('Line 1').value).toBe('[EXAMPLE] spiders');
  expect(host.textContent).toContain('Veils (0 / 20)');
});

it('a new campaign is sent with its limits, and a refusal is shown in the window', async () => {
  await show(createElement(CreateCampaignWindow));
  await act(async () => {
    const name = host.querySelector<HTMLInputElement>('#campaign-name')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '[EXAMPLE] New');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const enter = (el: Element) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await enter(host.querySelector('#campaign-tone')!);
  await enter([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Survival')!);
  await type('New line', '[EXAMPLE] spiders'); // never added
  api.get.mockResolvedValue([]);
  api.post.mockRejectedValueOnce(new ApiError(400, TABLE_ERRORS.ENTRIES));
  await click('Create');
  expect(host.querySelector('[role="alert"]')!.textContent).toBe(TABLE_ERRORS.ENTRIES);
  api.post.mockResolvedValueOnce({ ...campaign, id: 'n' });
  await click('Create');
  expect(api.post).toHaveBeenLastCalledWith('/api/campaigns', { name: '[EXAMPLE] New', tone: 'survival', lines: ['[EXAMPLE] spiders'], veils: [] });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
