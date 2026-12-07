// #416: the outage probe prompt is fixed text: frozen, no `@` (the CLI inlines `@<path>` mentions), asks for {"ok":true}.
import { describe, it, expect } from 'vitest';
import { PROBE_PROMPT } from './prompt.js';

describe('PROBE_PROMPT (#416)', () => {
  it('is frozen, contains no @, and asks for the ok object', () => {
    expect(Object.isFrozen(PROBE_PROMPT)).toBe(true);
    expect(`${PROBE_PROMPT.system}${PROBE_PROMPT.user}`).not.toContain('@');
    expect(`${PROBE_PROMPT.system}${PROBE_PROMPT.user}`).toContain('{"ok":true}');
  });
});
