// @vitest-environment jsdom
// #628: the award panel keeps to the house rule the server checks. Invented [EXAMPLE] data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { IpAwardPanel } from './IpAwardPanel';
import { usePlayerIpStore } from '@/state/playerIpStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useSessionStore } from '@/state/sessionStore';
import { IP_AWARD_ERRORS } from '@shared/rules/ipAward';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CAMPAIGN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;
const moment = (playstyle: string, tier: number) => ({ playstyle, tier, note: '[EXAMPLE]', created_at: 'now' });

let container: HTMLElement;
let root: Root;
let awarded: string[];
let moments: object[];
const onClose = vi.fn();
const box = (name: string) => [...container.querySelectorAll('label')].find((l) => l.textContent!.includes(name))!.querySelector('input')!;
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!;
const click = (el: HTMLElement) => act(async () => { el.click(); });

async function open() {
  await act(async () => {
    useCampaignStore.setState({ activeCampaign: { id: CAMPAIGN, name: '[EXAMPLE]' } as never });
    useSessionStore.setState({ currentSession: { id: SESSION, campaign_id: CAMPAIGN } as never });
  });
  await act(async () => { root.render(createElement(IpAwardPanel, { isOpen: true, onClose })); });
}

beforeEach(() => {
  vi.resetAllMocks();
  awarded = [];
  moments = [moment('warrior', 40), moment('explorer', 30), moment('roleplayer', 20)];
  api.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/ip/history')) return { history: [], lifetimeEarned: 0, awardedSessions: awarded };
    if (url.includes('/ip/moments')) return moments;
    if (url.includes('/beats')) return [];
    return {};
  });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  await act(async () => { useSessionStore.setState({ currentSession: null }); useCampaignStore.setState({ activeCampaign: null }); });
});

describe('IpAwardPanel', () => {
  it('ticks the top two, and lets neither a third playstyle nor one without a moment be ticked', async () => {
    await open();
    expect(['Warrior', 'Explorer', 'Roleplayer', 'Socializer'].map((n) => [box(n).checked, box(n).disabled]))
      .toEqual([[true, false], [true, false], [false, true], [false, true]]);
    await click(box('Explorer'));
    expect(box('Roleplayer').disabled).toBe(false);
    expect(box('Socializer').disabled).toBe(true);
    await click(box('Roleplayer'));
    await click(button('30'));
    await click(button('Award '));
    expect(api.post).toHaveBeenCalledWith(`/api/campaigns/${CAMPAIGN}/ip/award`, { session_id: SESSION, warrior_ip: 40, roleplayer_ip: 20, group_ip: 30, total_ip: 90, notes: undefined });
  });

  it('says that a session is awarded and offers no second award', async () => {
    awarded = [SESSION];
    await open();
    expect(container.textContent).toContain(IP_AWARD_ERRORS.AWARDED);
    expect(button('Award ').disabled).toBe(true);
  });

  it('shows the refusal of a session awarded meanwhile, once, and turns the button off', async () => {
    await open();
    expect(button('Award ').disabled).toBe(false);
    awarded = [SESSION];
    api.post.mockRejectedValue(new ApiError(409, IP_AWARD_ERRORS.AWARDED));
    await click(button('Award '));
    expect(container.textContent!.split(IP_AWARD_ERRORS.AWARDED)).toHaveLength(2);
    expect(button('Award ').disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // The panel stays mounted: a new session starts without the old refusal
    await act(async () => { root.render(createElement(IpAwardPanel, { isOpen: false, onClose })); });
    await act(async () => { useSessionStore.setState({ currentSession: { id: CAMPAIGN, campaign_id: CAMPAIGN } as never }); });
    await act(async () => { root.render(createElement(IpAwardPanel, { isOpen: true, onClose })); });
    expect(container.textContent).not.toContain(IP_AWARD_ERRORS.AWARDED);
    expect(button('Award ').disabled).toBe(false);
  });

  it('has the group column in the reference table', async () => {
    await open();
    await click(button('Full Earning Table'));
    const row = [...container.querySelectorAll('tbody tr')].at(-1)!;
    expect(row.querySelectorAll('td')).toHaveLength(9);
    expect(row.textContent).toContain('Group');
    expect(row.textContent).toContain('Legendary');
  });
});
