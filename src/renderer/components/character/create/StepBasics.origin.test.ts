// @vitest-environment jsdom
// #489 (Core PDF p.45-46): roll or choose a region, then one of its languages or any other; the language names the free
// Language skill of the saved character. Invented regions and languages.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { WizardShell } from './WizardShell';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { legalBuild } from '@shared/data/__fixtures__/legalCharacter';
import type { CyberpunkCharacter } from '@shared/types/character';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const REGIONS = Array.from({ length: 10 }, (_, i) => ({
  table: 'cultural_origins', table_label: 'Cultural Origins', die: 10 as const, roll_min: i + 1, roll_max: i + 1,
  result: `[EXAMPLE] Region ${i + 1}`, detail: `Lang${'ABCDEFGHIJ'[i]}, Sharedish`,
}));
const PLACEHOLDER = 'Language (Based on Cultural Origin)';
const SAVED = {
  name: '[EXAMPLE] Vex', role: 'Solo', ...legalBuild(), hp: { current: 40, max: 40 }, money: 0, weapons: [], gear: [], cyberware: [],
} as unknown as CyberpunkCharacter;
const OLDER = {
  ...SAVED, cultural_origin: undefined,
  skills: [{ name: PLACEHOLDER, level: 5, stat: 'INT' }, { name: 'Language (LangA)', level: 2, stat: 'INT' }],
} as CyberpunkCharacter;

describe('cultural origin in the wizard (#489)', () => {
  let container: HTMLElement;
  let root: Root;
  const onComplete = vi.fn();
  const mount = (initialCharacter?: CyberpunkCharacter) => act(async () => {
    root.render(createElement(WizardShell, { onComplete, onCancel: vi.fn(), initialCharacter, editMode: !!initialCharacter }));
  });
  const select = (label: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  const typed = () => container.querySelector<HTMLInputElement>('input[aria-label="Which language?"]');
  const pick = (label: string, text: string) => act(async () => {
    const el = select(label);
    el.value = [...el.options].find((o) => o.text.startsWith(text))!.value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(typed()!, text);
    typed()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(label))!;
  const click = (label: string) => act(async () => { button(label).click(); });
  const languages = () => [...select('Native language').options].map((o) => o.text);
  const save = async () => {
    await act(async () => { container.querySelectorAll('button')[6].click(); });
    await click('Save Changes');
    return onComplete.mock.calls[0][0] as CyberpunkCharacter;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setCatalogSnapshot({ lifepath: REGIONS });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => { root.unmount(); });
    vi.restoreAllMocks();
    setCatalogSnapshot({});
    document.body.replaceChildren();
  });

  it('the region gives the languages; another region drops a language it does not list and keeps one it does', async () => {
    await mount();
    expect(languages()).toEqual(['Choose a native language', 'Another language']);
    await pick('Cultural region', '[EXAMPLE] Region 1');
    expect(languages()).toEqual(['Choose a native language', 'LangA', 'Sharedish', 'Another language']);
    await pick('Native language', 'LangA');
    await pick('Cultural region', '[EXAMPLE] Region 2');
    expect(select('Native language').value).toBe('');
    await pick('Native language', 'Sharedish');
    await pick('Cultural region', '[EXAMPLE] Region 3');
    expect(select('Native language').value).toBe('Sharedish');
  });

  it('rolls 1d10 for the region and shows the roll', async () => {
    vi.spyOn(crypto, 'getRandomValues').mockImplementation((a) => { (a as Uint32Array)[0] = 13; return a; });
    await mount();
    await click('Roll');
    expect(select('Cultural region').value).toBe('[EXAMPLE] Region 4');
    expect(container.textContent).toContain('Rolled 4 on 1d10');
  });

  it('the chosen language names the free skill, in the skills step and in Review', async () => {
    await mount();
    await pick('Cultural region', '[EXAMPLE] Region 1');
    await pick('Native language', 'LangA');
    await act(async () => { container.querySelectorAll('button')[6].click(); });
    expect(container.textContent).toContain('Origin: [EXAMPLE] Region 1, native language: LangA');
    expect(container.textContent).toContain('Language (LangA)4');
    expect(container.textContent).not.toContain(PLACEHOLDER);
    expect(container.textContent).not.toContain('Choose a native language');
  });

  it('any other language can be typed, with or without a region; bad text and Streetslang are explained', async () => {
    await mount();
    await pick('Native language', 'Another language');
    await type('A/B');
    expect(container.textContent).toContain("Letters, numbers, spaces, - and ' only");
    await type('streetslang');
    expect(container.textContent).toContain('Everyone speaks Streetslang already');
    await type('Elsewherish');
    await pick('Cultural region', '[EXAMPLE] Region 1');
    expect(typed()!.value).toBe('Elsewherish');
    await act(async () => { container.querySelectorAll('button')[6].click(); });
    expect(container.textContent).toContain('Origin: [EXAMPLE] Region 1, native language: Elsewherish');
  });

  it('Clear Basics empties the typed language too', async () => {
    await mount();
    await pick('Native language', 'Another language');
    await type('Elsewherish');
    await click('Clear Basics');
    expect(typed()).toBeNull();
    expect(select('Native language').value).toBe('');
    expect(container.textContent).not.toContain('Letters, numbers');
  });

  it('typing past a language that is already on the sheet loses nothing', async () => {
    await mount(OLDER);
    await pick('Native language', 'Another language');
    await type('LangA');
    expect(container.textContent).toContain('This language is already on the sheet');
    await type('LangA North');
    const saved = await save();
    expect(saved.skills.map((s) => [s.name, s.level])).toEqual([['Language (LangA North)', 5], ['Language (LangA)', 2]]);
  });

  it('without the table: no regions, no roll, a typed language still works', async () => {
    setCatalogSnapshot({ lifepath: [] });
    await mount();
    expect(select('Cultural region').disabled).toBe(true);
    expect(button('Roll').disabled).toBe(true);
    await pick('Native language', 'Another language');
    await type('Elsewherish');
    await act(async () => { container.querySelectorAll('button')[6].click(); });
    expect(container.textContent).toContain('Language (Elsewherish)4');
  });

  it('a lock keeps the choice through Clear', async () => {
    await mount();
    await pick('Cultural region', '[EXAMPLE] Region 1');
    await pick('Native language', 'LangA');
    await act(async () => { select('Native language').closest('fieldset')!.parentElement!.querySelector<HTMLButtonElement>('[data-origin-lock] button')!.click(); });
    await click('Clear Basics');
    expect(select('Native language').value).toBe('LangA');
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-origin-lock] button')!.click(); });
    await click('Clear Basics');
    expect(select('Native language').value).toBe('');
  });

  it('a saved origin is shown, not edited', async () => {
    await mount(SAVED);
    expect(select('Cultural region')).toBeNull();
    expect(container.textContent).toContain('Cultural origin: [EXAMPLE] Region, native language: Examplese');
  });

  it('an older character names its free language once; its level stays and a known language is not offered', async () => {
    await mount(OLDER);
    await pick('Cultural region', '[EXAMPLE] Region 1');
    const known = [...select('Native language').options].find((o) => o.text.startsWith('LangA'))!;
    expect([known.disabled, known.text]).toEqual([true, 'LangA (already on the sheet)']);
    await pick('Native language', 'Sharedish');
    const saved = await save();
    expect(saved.cultural_origin).toEqual({ region: '[EXAMPLE] Region 1', language: 'Sharedish' });
    expect(saved.skills).toEqual([{ name: 'Language (Sharedish)', level: 5, stat: 'INT' }, { name: 'Language (LangA)', level: 2, stat: 'INT' }]);
  });

  it('an older character can still be saved without naming it', async () => {
    await mount(OLDER);
    const saved = await save();
    expect(saved.cultural_origin).toBeUndefined();
    expect(saved.skills).toEqual(OLDER.skills);
  });
});
