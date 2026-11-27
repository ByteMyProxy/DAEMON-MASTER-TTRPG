// #353 (plan .omc/02_plans/issue-353.md, Phase 1). Owner decision on #254 (2026-11-08): wizard, combat, netrunning,
// market, inventory and sheets are gated until the Core Rulebook is imported; chat, dice, settings, Sourcebooks and
// campaign/session management stay open; chat shows an import reminder. Expected values are from the plan's tables.
import { describe, it, expect } from 'vitest';
import {
  GATED_WINDOW_KEYS, isGatedWindow, coreGateState, chatReminderVisible, gateKind,
} from './featureGate';

describe('featureGate (#353)', () => {
  it('gates exactly the combat and netrunning windows at the window frame', () => {
    expect([...GATED_WINDOW_KEYS].sort()).toEqual(['architectureGenerator', 'combat', 'netrunning', 'netrunningWindow']);
  });

  it('never gates open features at the window frame (Dossier is gated inside the page)', () => {
    for (const k of ['chat', 'diceTray', 'sourcebooks', 'createCampaign', 'assignCharacter', 'dashboard', 'character', 'settings']) {
      expect(isGatedWindow(k)).toBe(false);
    }
    expect(isGatedWindow('combat')).toBe(true);
    expect(isGatedWindow('__proto__')).toBe(false);
  });

  it('coreGateState: loaded opens, not_imported/no_items gate, unknown checks then fails open', () => {
    expect(coreGateState({ core_rulebook: 'loaded' }, true)).toBe('open');
    expect(coreGateState({ core_rulebook: 'not_imported' }, true)).toBe('gated');
    expect(coreGateState({ core_rulebook: 'no_items' }, true)).toBe('gated');
    expect(coreGateState(null, false)).toBe('checking');
    expect(coreGateState(null, true)).toBe('open');
  });

  it('chatReminderVisible only when the core is known not usable', () => {
    expect(chatReminderVisible({ core_rulebook: 'not_imported' })).toBe(true);
    expect(chatReminderVisible({ core_rulebook: 'no_items' })).toBe(true);
    expect(chatReminderVisible({ core_rulebook: 'loaded' })).toBe(false);
    expect(chatReminderVisible(null)).toBe(false);
  });

  it('gateKind maps hidden to needs_core and keeps the other kinds', () => {
    expect(gateKind({ kind: 'hidden' })).toBe('needs_core');
    expect(gateKind({ kind: 'importing_core' })).toBe('importing_core');
    expect(gateKind({ kind: 'core_disabled' })).toBe('core_disabled');
    expect(gateKind({ kind: 'core_error' })).toBe('core_error');
    expect(gateKind({ kind: 'core_no_items' })).toBe('core_no_items');
    expect(gateKind({ kind: 'needs_core' })).toBe('needs_core');
  });
});
