import { act } from 'react';

(window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView ??= () => {};

/** Chooses an option of a Radix Select in a jsdom test: by the id of its label and the start of the option's text. */
export async function pickOption(container: HTMLElement, labelId: string, option: string): Promise<void> {
  const key = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await act(async () => { key(container.querySelector(`[aria-labelledby="${labelId}"]`)!); });
  const found = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith(option));
  if (!found) throw new Error(`no option ${option} in ${labelId}`);
  await act(async () => { key(found); });
}
