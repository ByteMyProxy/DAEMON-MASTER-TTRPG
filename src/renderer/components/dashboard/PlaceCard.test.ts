// @vitest-environment jsdom
// #636: where the character is, in the Session Hub. Invented [EXAMPLE] data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } };
});

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ApiError, apiClient } from '@/lib/api';
import { useCampaignStore } from '@/state/campaignStore';
import { PLACE_ERRORS, type PlacesView } from '@shared/rules/places';
import type { Campaign } from '@shared/types/campaign';
import { PlaceCard } from './PlaceCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const api = apiClient as unknown as Record<'get' | 'post', ReturnType<typeof vi.fn>>;

let host: HTMLElement;
let root: Root;
let views: Record<string, PlacesView>;
const to = (id: string | null) => act(async () => { useCampaignStore.setState({ activeCampaign: id === null ? null : { id } as Campaign }); });
beforeEach(async () => {
  await to(null);
  views = {
    a: { current: 'Dock', places: [{ name: 'Dock', threat_rating: 'Combat' }, { name: 'Tower', danger: 'high' }] },
    b: { current: null, places: [] },
  };
  api.get.mockReset().mockImplementation(async (url: string) => views[url.split('/').at(-1)!] ?? {});
  api.post.mockReset().mockResolvedValue({});
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await to('a');
  await act(async () => { root.render(createElement(PlaceCard)); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const labelled = <T extends HTMLElement>(label: string) => host.querySelector<T>(`[aria-label="${label}"]`)!;
const set = (el: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
});
const click = (label: string) => act(async () => { labelled<HTMLButtonElement>(label).click(); });

describe('the card', () => {
  it('says where the character is, the rating and what an older place said about itself', () => {
    expect(host.querySelector('[data-current]')!.textContent).toBe('Dock (Combat)');
    expect(host.textContent).toContain('high');
    expect(labelled('Go to Dock')).toBeNull();
  });

  it('a rating chosen for a place is saved without going there; none takes it away', async () => {
    await set(labelled<HTMLSelectElement>('Threat Rating of Tower'), 'Corporate');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/place', { campaign_id: 'a', name: 'Tower', threat_rating: 'Corporate', here: false });
    await set(labelled<HTMLSelectElement>('Threat Rating of Dock'), '');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/place', { campaign_id: 'a', name: 'Dock', threat_rating: null, here: false });
  });

  it('goes to a known place and to a new one, and shows the server\'s answer', async () => {
    await click('Go to Tower');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/place', { campaign_id: 'a', name: 'Tower', here: true });
    views.a = { current: 'Market', places: [{ name: 'Market', threat_rating: 'Moderate' }] };
    await set(labelled<HTMLInputElement>('Name of the place'), 'Market');
    await set(labelled<HTMLSelectElement>('Threat Rating of the place'), 'Moderate');
    await click('Go there');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/place', { campaign_id: 'a', name: 'Market', threat_rating: 'Moderate', here: true });
    expect(host.querySelector('[data-current]')!.textContent).toBe('Market (Moderate)');
    expect(labelled<HTMLInputElement>('Name of the place').value).toBe('');
  });

  it('removes a place, and a refusal keeps what was typed', async () => {
    await click('Remove Tower');
    expect(api.post).toHaveBeenLastCalledWith('/api/game/place/remove', { campaign_id: 'a', name: 'Tower' });
    api.post.mockRejectedValue(new ApiError(409, PLACE_ERRORS.FULL));
    await set(labelled<HTMLInputElement>('Name of the place'), 'Market');
    await click('Go there');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(PLACE_ERRORS.FULL);
    expect(labelled<HTMLInputElement>('Name of the place').value).toBe('Market');
  });

  it('has nothing of the old campaign after a switch', async () => {
    await to('b');
    expect(host.textContent).not.toContain('Dock');
    expect(host.querySelector('[data-current]')!.textContent).toBe('Nobody has said yet');
  });
});
