// @vitest-environment jsdom
// #487: an open campaign sheet follows Combat.
import { it, expect, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { useFollowCombatStatus } from './useFollowCombatStatus';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useCombatStore } from '@/state/combatStore';
import { useSessionStore } from '@/state/sessionStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe({ id }: { id: string | null }) {
  useFollowCombatStatus(id);
  return null;
}

it('re-reads the shown campaign character on a new combat status only', async () => {
  const fetchCharacter = vi.fn(async () => {});
  useCharacterStore.setState({ fetchCharacter });
  useCampaignStore.setState({ activeCampaign: { id: 'a' } as never });
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Probe, { id: 'a' })); });
  act(() => { useCombatStore.setState({ status: { hp: { current: 5, max: 40 } } as never }); });
  expect(fetchCharacter.mock.calls).toEqual([['a']]);
  act(() => { useCombatStore.setState({ loading: true }); });
  act(() => { useCombatStore.setState({ status: null }); });
  expect(fetchCharacter).toHaveBeenCalledTimes(1);
  await act(async () => { root.render(createElement(Probe, { id: 'b' })); }); // the sheet of another campaign
  act(() => { useCombatStore.setState({ status: { hp: { current: 4, max: 40 } } as never }); });
  await act(async () => { root.unmount(); });
  act(() => { useCombatStore.setState({ status: { hp: { current: 3, max: 40 } } as never }); });
  expect(fetchCharacter).toHaveBeenCalledTimes(1);
});

it('re-reads it when another session starts, which refills Luck (#488)', async () => {
  const fetchCharacter = vi.fn(async () => {});
  useCharacterStore.setState({ fetchCharacter });
  useCampaignStore.setState({ activeCampaign: { id: 'a' } as never });
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Probe, { id: 'a' })); });
  act(() => { useSessionStore.setState({ currentSession: { id: 's1', name: 'One' } as never }); });
  expect(fetchCharacter.mock.calls).toEqual([['a']]);
  act(() => { useSessionStore.setState({ currentSession: { id: 's1', name: 'Renamed' } as never }); });
  act(() => { useSessionStore.setState({ currentSession: null }); });
  expect(fetchCharacter).toHaveBeenCalledTimes(1);
  await act(async () => { root.unmount(); });
  act(() => { useSessionStore.setState({ currentSession: { id: 's2' } as never }); });
  expect(fetchCharacter).toHaveBeenCalledTimes(1);
});
