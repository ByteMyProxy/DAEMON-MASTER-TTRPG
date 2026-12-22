// @vitest-environment jsdom
// #658: editing a character offers no purchase change: steps 3-5 are read-only lists, Review has no Edit button on the
// purchase sections and no Budget Summary, and Save returns the loaded purchases. Invented [EXAMPLE] data only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { WizardShell } from './WizardShell';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { useSourcebookStore } from '@/state/sourcebookStore';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const POINTER = 'Chosen at creation; this is not the current inventory. To buy or sell items, use the Market and';
const sp = (n: number) => ({ current: n, max: n });
const STORED = {
  name: '[EXAMPLE] Vex', role: 'Solo',
  stats: { INT: 6, REF: 6, DEX: 6, TECH: 6, COOL: 6, WILL: 6, LUCK: 6, MOVE: 6, BODY: 7, EMP: 7 },
  hp: { current: 45, max: 45 }, humanity: 70, death_save: 7, money: 1234,
  skills: [{ name: 'Stealth', level: 4, stat: 'DEX' }],
  weapons: ['[EXAMPLE] Loose Pipe', { name: '[EXAMPLE] Lost Pistol', damage: '2d6', type: 'ranged' }],
  gear: [
    '[EXAMPLE] Loose Rope',
    { name: '[EXAMPLE] Rounds', cost: 0, category: 'Ammunition', ammo_type: 'bullet', quantity: 3 },
    { name: '[EXAMPLE] Tool Deck', cost: 0, category: 'Tools' },
    { name: '[EXAMPLE] Sold Deck', cost: 0, category: 'Program' },
  ],
  fashion: [{ name: '[EXAMPLE] Coat', cost: 0 }],
  armor: { head_sp: sp(4), body_sp: sp(4), name: '[EXAMPLE] Old Coat' },
  cyberware: ['[EXAMPLE] Loose Eye', { name: '[EXAMPLE] Arm', humanity_cost: 0, location: 'left' }],
} as unknown as CyberpunkCharacter;

describe('WizardShell edit mode (#658)', () => {
  let container: HTMLElement;
  let root: Root;
  const onComplete = vi.fn();

  const mount = async (initialCharacter?: CyberpunkCharacter) => {
    await act(async () => {
      root.render(createElement(WizardShell, { onComplete, onCancel: vi.fn(), initialCharacter, editMode: !!initialCharacter }));
    });
  };
  const buttons = () => [...container.querySelectorAll('button')];
  const labels = () => buttons().map((b) => b.textContent!.trim());
  const click = async (b: HTMLElement) => { await act(async () => { b.click(); }); };
  const press = (label: string) => click(buttons().find((b) => b.textContent!.trim() === label)!);
  /** The progress dots are the first seven buttons. */
  const dot = (step: number) => click(buttons()[step]);
  const content = () => container.querySelector('.min-h-\\[300px\\]') as HTMLElement;
  const list = (title: string) => {
    const h = [...content().querySelectorAll('h3')].find((e) => e.textContent === title)!;
    return [...h.parentElement!.querySelectorAll('li, p')].map((e) => e.textContent);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({});
    useSourcebookStore.setState({ sourcebooks: [{ id: 'sb', enabled: true, status: 'ready', source_name: 'example-book' }] } as never);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    useSourcebookStore.setState({ sourcebooks: [] });
    container.remove();
    vi.restoreAllMocks();
  });

  const expectReadOnly = () => {
    expect(content().querySelectorAll('button, input, select, textarea')).toHaveLength(0);
    expect(labels().filter((l) => l.startsWith('Clear'))).toEqual([]);
    expect(content().textContent).toContain(POINTER);
    expect(content().textContent).not.toContain('Filter by sourcebook');
  };

  it('steps 3, 4 and 5 list the stored purchases, with the pointer and no control (Next)', async () => {
    await mount(STORED);
    await press('Next'); await press('Next'); await press('Next');
    expectReadOnly();
    expect(content().textContent).toContain('Market and Gear tabs of the character sheet.');
    expect(list('Weapons')).toEqual(['[EXAMPLE] Loose Pipe', '[EXAMPLE] Lost Pistol']);
    expect(list('Gear')).toEqual(['[EXAMPLE] Loose Rope', '[EXAMPLE] Rounds x3', '[EXAMPLE] Tool Deck']);
    expect(list('Programs and cyberdecks')).toEqual(['[EXAMPLE] Sold Deck']);
    expect(list('Fashion')).toEqual(['[EXAMPLE] Coat']);
    await press('Next');
    expectReadOnly();
    expect(list('Head')).toEqual(['[EXAMPLE] Old Coat']);
    expect(list('Body')).toEqual(['[EXAMPLE] Old Coat']);
    expect(list('Shield')).toEqual(['None']);
    await press('Next');
    expectReadOnly();
    expect(content().textContent).toContain('Market and Cyberware tabs of the character sheet.');
    expect(list('Cyberware')).toEqual(['[EXAMPLE] Loose Eye', '[EXAMPLE] Arm (left)']);
  });

  it('the progress dots reach the same read-only steps; empty lists say None', async () => {
    await mount({ ...STORED, weapons: [], gear: [], fashion: undefined, armor: undefined, cyberware: undefined });
    for (const [step, titles] of [[3, ['Weapons', 'Gear', 'Programs and cyberdecks', 'Fashion']], [4, ['Head', 'Body', 'Shield']], [5, ['Cyberware']]] as const) {
      await dot(step);
      expectReadOnly();
      for (const t of titles) expect(list(t), t).toEqual(['None']);
    }
    await dot(1);
    expect(labels()).toContain('Clear Stats');
  });

  it('Review: Edit on Identity, Stats and Skills only, no Budget Summary; Save keeps the purchases', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await mount(STORED);
    const name = content().querySelector('input') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '[EXAMPLE] Renamed');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await dot(6);
    const withEdit = [...content().querySelectorAll('h3')]
      .filter((h) => h.parentElement!.querySelector('button')).map((h) => h.textContent!.replace(/ \(\d+\)$/, ''));
    expect(withEdit).toEqual(['Identity', 'Stats', 'Skills']);
    expect(content().textContent).not.toContain('Budget');
    await press('Save Changes');
    expect(onComplete).toHaveBeenCalledTimes(1);
    const saved = onComplete.mock.calls[0][0] as CyberpunkCharacter;
    expect(saved).toMatchObject({ name: '[EXAMPLE] Renamed', money: 1234, weapons: STORED.weapons, armor: STORED.armor, cyberware: STORED.cyberware, fashion: STORED.fashion });
    expect(saved.gear!.map((g) => (typeof g === 'string' ? g : g.name))).toEqual(
      ['[EXAMPLE] Loose Rope', '[EXAMPLE] Rounds', '[EXAMPLE] Tool Deck', '[EXAMPLE] Sold Deck']);
    expect(saved).not.toHaveProperty('editing');
  });

  it('create mode keeps the filter, Clear and the Budget Summary', async () => {
    await mount();
    await dot(4);
    expect(content().textContent).not.toContain(POINTER);
    expect(content().textContent).toContain('Filter by sourcebook');
    expect(labels()).toContain('Clear Armor');
    await dot(6);
    expect(content().textContent).toContain('Budget Summary');
    expect([...content().querySelectorAll('button')].filter((b) => b.textContent!.trim() === 'Edit')).toHaveLength(6);
  });
});
