// @vitest-environment jsdom
// #117: the Agent page with the real stores; the network is a stub. Invented [EXAMPLE] data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  const calls = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() };
  return { ...actual, apiClient: calls, listWorldNames: async () => ({ entities: [{ id: 'w1', name: 'Quill Works', type: 'corporation' }] }),
    listNpcs: (id: string) => calls.get(`/npcs/${id}`), listIntel: (id: string) => calls.get(`/intel/${id}`),
    createIntel: (id: string, body: unknown) => calls.post(`/intel/${id}`, body), resolveIntel: (id: string, item: string) => calls.patch(`/intel/${id}/${item}`), deleteIntel: (id: string, item: string) => calls.delete(`/intel/${id}/${item}`) };
});

import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CampaignIntelTab } from '@/components/npc/CampaignIntelTab';
import { apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { useNpcStore } from '@/state/npcStore';
import { useRestoreRevisionStore } from '@/state/restoreRevisionStore';
import { useSessionStore } from '@/state/sessionStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useWorldStore } from '@/state/worldStore';
import type { Campaign } from '@shared/types/campaign';
import { AgentPage } from './AgentPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'get' | 'post' | 'patch' | 'delete', ReturnType<typeof vi.fn>>;

const npc = (campaign: string, id: string, name: string, more: object = {}) => ({ id, campaign_id: campaign, name, organization: null, position: null, role: null, relationship: 'neutral', ...more });
const intel = (id: string, more: object = {}) => ({ id, campaign_id: 'a', source: 'manual', source_ref: null, description: `[EXAMPLE] ${id}`, estimated_value: null, hot: false, acquired_at: '2045-01-01', attributed_npc_id: 'n1', resolved_at: null, ...more });
const job = { id: 'm1', name: 'Night Run', type: 'theft', status: 'active', objectives: [{ n: 1, text: 'Copy the ledger', status: 'pending' }], objectives_unknown: 0, people: [{ name: 'Cass', role: 'Guard', known: [], unknown: 0 }], complications: [], rewards: [] };

let host: HTMLElement; let root: Root; let answers: Record<string, unknown>;
const openWindow = vi.fn();
const to = (id: string | null) => act(async () => { useCampaignStore.setState({ activeCampaign: id === null ? null : { id } as Campaign }); });
const buttons = () => [...host.querySelectorAll('button')];
const starting = (text: string) => buttons().find((b) => b.textContent!.startsWith(text))!;
const press = (text: string) => act(async () => { starting(text).click(); });
const type = (text: string) => act(async () => {
  const field = host.querySelector<HTMLInputElement>('[aria-label="Search your Agent"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const field = (el: Element | null, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el!.dispatchEvent(new Event('input', { bubbles: true }));
});
const show = (...children: ReturnType<typeof createElement>[]) => act(async () => { root.render(createElement(Fragment, null, createElement(AgentPage), ...children)); });

beforeEach(async () => {
  vi.resetAllMocks();
  await to(null);
  answers = {
    '/npcs/a': [npc('a', 'n1', 'Ada', { organization: 'Dock Union', role: 'Fixer' })], '/intel/a': [intel('i1'), intel('i2'), intel('old', { resolved_at: '2045-01-02' })],
    '/api/missions/board/a': { open: [], under_way: [job], ended: [] }, '/api/game/places/a': { current: 'Dock Nine', places: [{ name: 'Dock Nine', threat_rating: 'Combat' }] },
    '/api/game/night-market/a': { market: null, ways: [], been: null },
    '/npcs/b': [], '/intel/b': [], '/api/missions/board/b': { open: [], under_way: [], ended: [] }, '/api/game/places/b': { current: null, places: [] }, '/api/game/night-market/b': { market: null, ways: [], been: null },
  };
  api.get.mockImplementation(async (url: string) => {
    const answer = await answers[url];
    if (answer instanceof Error) throw answer;
    return answer ?? {};
  });
  useWindowManagerStore.setState({ openWindow });
  useSessionStore.setState({ currentSession: null });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

describe('the tiles', () => {
  it('are buttons that open their windows, each with its own line', async () => {
    await to('a');
    await show();
    const goods = { defaultTab: 'market', campaignId: 'a' };
    for (const [label, line, key, props] of [
      ['Contacts', '1 person you know', 'npc', { defaultTab: 'Contacts' }], ['Data Pool', '2 pieces of intel to use', 'npc', { defaultTab: 'Intel' }],
      ['Objectives', 'Night Run: Copy the ledger', 'missions', { missionId: 'm1' }], ['Session Planner', 'Plan the beats of a session', 'sessionPlanner', undefined],
      ['Notes', 'Your journal', 'journal', undefined], ['Places', 'You are at Dock Nine (Combat)', 'dashboard', undefined], ['Maps', 'The maps', 'maps', undefined], ['World', 'People', 'world', undefined],
      ['Goods', '1 Fixer you know', 'character', goods], ['Services', 'Rent', 'character', { ...goods, defaultTab: 'status' }], ['Reputation', 'What the street', 'reputation', undefined],
    ] as const) {
      expect(starting(label).textContent).toContain(line);
      await press(label);
      expect(openWindow, label).toHaveBeenLastCalledWith(key, props);
    }
    expect(buttons()).toHaveLength(11);
  });

  it('know the session of this campaign only, while it goes on', async () => {
    await to('a');
    await show();
    const session = (campaign_id: string, ended_at: string | null) => act(async () => { useSessionStore.setState({ currentSession: { id: 's', campaign_id, ended_at } as never }); });
    const seen: string[] = [];
    for (const [campaign, ended] of [['b', null], ['a', '2045-01-01'], ['a', null]] as const) { await session(campaign, ended); seen.push(starting('Session Planner').textContent!); }
    expect(seen.map((t) => t.includes('The beats of this session'))).toEqual([false, false, true]);
  });

  it('a failed read says so and is no zero', async () => {
    for (const url of ['/npcs/a', '/intel/a', '/api/missions/board/a', '/api/game/places/a']) answers[url] = new Error('down');
    await to('a');
    await show();
    for (const label of ['Contacts', 'Data Pool', 'Objectives', 'Places']) expect(starting(label).textContent).toBe(`${label}Could not be read`);
  });

  it('contacts that are still being read are no zero', async () => {
    answers['/npcs/a'] = new Promise(() => undefined);
    await to('a');
    await show();
    expect(starting('Contacts').textContent).toBe('Contacts...');
  });

  it('without a campaign the windows still open', async () => {
    await show();
    expect(starting('Contacts').textContent).toContain('No active campaign');
    await press('Goods');
    expect(openWindow).toHaveBeenLastCalledWith('character', { defaultTab: 'market' });
  });
});

describe('the count of intel', () => {
  const count = () => starting('Data Pool').textContent!.replace('Data Pool', '');

  it('follows the Intel tab: resolved, deleted and added', async () => {
    api.patch.mockImplementation(async () => { answers['/intel/a'] = [intel('i1', { resolved_at: 'now' }), intel('i2')]; return intel('i1', { resolved_at: 'now' }); });
    api.delete.mockImplementation(async () => { answers['/intel/a'] = []; });
    api.post.mockImplementation(async () => { answers['/intel/a'] = [intel('i3')]; return intel('i3'); });
    await to('a');
    await show(createElement(CampaignIntelTab));
    expect(count()).toBe('2 pieces of intel to use');
    await press('Mark Resolved');
    expect(count()).toBe('1 piece of intel to use');
    await act(async () => { host.querySelector<HTMLButtonElement>('[title="Delete intel item"]')!.click(); });
    await press('Confirm');
    expect(count()).toBe('No intel to use');
    await press('+ Add manually');
    await field(host.querySelector('textarea'), '[EXAMPLE] A name');
    await press('Save Intel');
    expect(count()).toBe('1 piece of intel to use');
  });

  it('is read again when a run ends and after a restored snapshot', async () => {
    await to('a');
    await show();
    await act(async () => { useNetrunningStore.setState({ state: { active: true } as never }); });
    answers['/intel/a'] = [intel('i1')];
    await act(async () => { useNetrunningStore.setState({ state: { active: false } as never }); });
    expect(count()).toBe('1 piece of intel to use');
    answers['/intel/a'] = [];
    await act(async () => { useRestoreRevisionStore.getState().bump(); });
    expect(count()).toBe('No intel to use');
  });

  it('a later read that fails keeps the number', async () => {
    await to('a');
    await show();
    answers['/intel/a'] = new Error('down');
    await act(async () => { useRestoreRevisionStore.getState().bump(); });
    expect(count()).toBe('2 pieces of intel to use');
  });

  it('never comes from a campaign that was left', async () => {
    let late!: (rows: unknown) => void;
    await to('a');
    await show();
    answers['/intel/b'] = new Error('down');
    await to('b');
    expect(count()).toBe('Could not be read');
    answers['/intel/a'] = new Promise((r) => { late = r; });
    await to('a');
    expect(count()).toBe('...');
    answers['/intel/b'] = [intel('b1')];
    await to('b');
    await act(async () => { late([intel('i1'), intel('i2')]); });
    expect(count()).toBe('1 piece of intel to use');
  });
});

it('the Intel tab never shows the rows of a campaign that was left', async () => {
  let late!: (rows: unknown) => void;
  await to('a');
  await show(createElement(CampaignIntelTab));
  expect(host.textContent).toContain('[EXAMPLE] i1');
  answers['/intel/b'] = new Promise(() => undefined);
  await to('b');
  expect(host.textContent).not.toContain('[EXAMPLE] i1');
  answers['/intel/a'] = new Promise((r) => { late = r; });
  await to('a');
  answers['/intel/b'] = [intel('b1')];
  await to('b');
  await act(async () => { late([intel('i1')]); });
  expect([host.textContent!.includes('[EXAMPLE] b1'), host.textContent!.includes('[EXAMPLE] i1')]).toEqual([true, false]);
  answers['/intel/a'] = new Error('down');
  await to('a');
  await to('b');
  expect(host.textContent).toContain('[EXAMPLE] b1');
});

describe('the search', () => {
  it('lists what it finds, and each hit opens its own entry', async () => {
    await to('a');
    await show();
    for (const [query, name, what, key, props] of [
      ['union', 'Ada', 'Dock Union', 'npc', { npcId: 'n1' }], ['cass', 'Cass', 'Night Run', 'missions', { missionId: 'm1' }],
      ['nine', 'Dock Nine', 'Place (Combat)', 'dashboard', undefined], ['quill', 'Quill Works', 'In your books', 'world', { entityId: 'w1' }],
    ] as const) {
      await type(query);
      expect(buttons().map((b) => b.textContent)).toEqual([`${name}${what}`]);
      await press(name);
      expect(openWindow, query).toHaveBeenLastCalledWith(key, props);
    }
  });

  it('without a campaign asks for the names of the books itself', async () => {
    useWorldStore.setState({ entities: [] });
    await show();
    await type('quill');
    expect(buttons().map((b) => b.textContent)).toEqual(['Quill WorksIn your books']);
  });

  it('offers World when it finds nothing', async () => {
    await to('a');
    await show();
    await type(' .*( ');
    expect(host.textContent).toContain('No matches.');
    await press('Look it up in World');
    expect(openWindow).toHaveBeenLastCalledWith('world', { npcName: '.*(' });
  });

  it('says how many it left out', async () => {
    answers['/npcs/a'] = Array.from({ length: 31 }, (_, i) => npc('a', `n${i}`, `Zed ${i}`));
    await to('a');
    await show();
    await type('zed');
    expect([buttons().length, host.textContent!.includes('and 1 more')]).toEqual([30, true]);
  });

  it('knows nothing of a campaign that was left, also when the new one cannot be read, nor without a campaign', async () => {
    await to('a');
    await show();
    await type('n');
    expect(host.textContent).toContain('Dock Nine');
    for (const url of ['/npcs/b', '/intel/b', '/api/missions/board/b', '/api/game/places/b']) answers[url] = new Error('down');
    for (const next of ['b', null]) {
      await to(next);
      await act(async () => { useNpcStore.setState({ npcs: [npc('a', 'n1', 'Nan')] as never }); }); // one that came late
      for (const query of ['n', '']) {
        await type(query);
        expect(host.textContent).not.toMatch(/Nan|Dock Nine|Night Run|Cass|1 person/);
      }
    }
  });
});
