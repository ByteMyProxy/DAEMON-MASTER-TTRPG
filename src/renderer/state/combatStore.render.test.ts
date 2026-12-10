// @vitest-environment jsdom
// #469 Phase 4 (A5): the Combat window's selectors are stable under Zustand v5. A component reading `s.encounter`
// and deriving the rows with `useMemo(queueRows)` (as CombatPage does), and the CommandPalette's scalar round
// selector, render once per relevant state change and not at all when an unrelated store field changes.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createElement, useMemo, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { useCombatStore, queueRows } from './combatStore';
import type { CombatantView, EncounterView } from '@shared/types/combat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function view(round: number | null, version: number): EncounterView {
  const player: CombatantView = {
    id: 'p', kind: 'player', name: '[EXAMPLE] V', npc_id: null, sort: 0, hp: { current: 40, max: 40 },
    armor: { head: { current: 0, max: 0 }, body: { current: 0, max: 0 } }, stats: { REF: 8 }, skills: {},
    critical_injuries: [], death_save_penalty: 0, defeated: false, can_dodge: true,
    initiative: round === null ? null : 14, initiative_roll: null,
  };
  return {
    id: 'e', campaign_id: 'c', combatants: [player], round,
    active_combatant_id: round === null ? null : 'p', turn_version: version, order: round === null ? [] : ['p'],
  };
}

let renders = { tracker: 0, palette: 0 };
let lastRows: unknown = null;

function Tracker() {
  const encounter = useCombatStore((s) => s.encounter);
  const rows = useMemo(() => queueRows(encounter), [encounter]);
  renders.tracker += 1;
  lastRows = rows;
  return null;
}

function Palette() {
  const round = useCombatStore((s) => s.encounter?.round ?? null);
  renders.palette += 1;
  return createElement('span', null, String(round));
}

describe('combatStore render-count stability (A5)', () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    useCombatStore.setState({ encounter: null, combatants: [], combatLog: [], error: null });
    renders = { tracker: 0, palette: 0 };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => { root.render(createElement('div', null, createElement(Tracker), createElement(Palette))); });
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
  });

  it('one render per encounter change, none for an unrelated field', () => {
    expect(renders).toEqual({ tracker: 1, palette: 1 });

    act(() => { useCombatStore.getState().addLogEntry('[EXAMPLE] unrelated'); });
    act(() => { useCombatStore.setState({ error: '[EXAMPLE] other' }); });
    expect(renders).toEqual({ tracker: 1, palette: 1 });

    act(() => { useCombatStore.getState().applyEncounter(view(null, 0)); });
    expect(renders.tracker).toBe(2);
    expect(renders.palette).toBe(1); // round still null: the scalar selector does not re-render
    const rowsAfterFirst = lastRows;

    act(() => { useCombatStore.getState().applyEncounter(view(1, 1)); });
    expect(renders).toEqual({ tracker: 3, palette: 2 });
    expect(lastRows).not.toBe(rowsAfterFirst);

    act(() => { useCombatStore.getState().applyEncounter(view(1, 2)); });
    expect(renders).toEqual({ tracker: 4, palette: 2 }); // same round: the palette stays put

    const rowsBefore = lastRows;
    act(() => { useCombatStore.getState().addLogEntry('[EXAMPLE] unrelated again'); });
    expect(renders).toEqual({ tracker: 4, palette: 2 });
    expect(lastRows).toBe(rowsBefore);
    expect(container.textContent).toBe('1');
  });
});
