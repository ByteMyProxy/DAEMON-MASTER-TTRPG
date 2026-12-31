import { act } from 'react';

(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView ??= () => {};

/** Chooses an option in a jsdom test, of a Radix Select or of a group of chips or cards: by the id of its label or its aria-label, and the start of the option's text. */
export async function pickOption(container: HTMLElement, labelId: string, option: string): Promise<void> {
  const field = container.querySelector(`[aria-labelledby="${labelId}"], [aria-label="${labelId}"]`);
  if (!field) throw new Error(`no ${labelId}`);
  if (field.getAttribute('role') === 'group') {
    const chip = [...field.querySelectorAll('button')].find((b) => b.textContent?.startsWith(option));
    if (!chip || chip.disabled) throw new Error(`no choice ${option} in ${labelId}`);
    await act(async () => { chip.click(); });
    return;
  }
  const key = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await act(async () => { key(field); });
  const found = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith(option));
  if (!found) throw new Error(`no option ${option} in ${labelId}`);
  await act(async () => { key(found); });
}

/** The one button that does what is set up in "Your Action". */
export const goButton = (container: HTMLElement): HTMLButtonElement => container.querySelector<HTMLButtonElement>('[data-action="go"]')!;
/** The choices of a group that can be made now, by the start of their text. */
export const openChoices = (container: HTMLElement, labelId: string): string[] =>
  [...container.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-labelledby="${labelId}"] button`)].filter((b) => !b.disabled).map((b) => b.querySelector('span')!.textContent!);
