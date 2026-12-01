// The in-app disclaimer must keep the wording the R. Talsorian Games Homebrew Content Policy requires.
import { describe, it, expect } from 'vitest';
import { RTG_DISCLAIMER, DATA_NOTICE } from './legalNotice';

describe('Settings > About legal notice', () => {
  it('carries the Homebrew Content Policy disclaimer with this app as the title', () => {
    expect(RTG_DISCLAIMER).toBe(
      'DAEMON//MASTER is unofficial content provided under the Homebrew Content Policy of R. Talsorian Games and is not '
      + 'approved or endorsed by RTG. This content references materials that are the property of R. Talsorian Games and '
      + 'its licensees.',
    );
  });

  it('states that no sourcebooks or catalogs ship and that AI features use the Claude CLI', () => {
    expect(DATA_NOTICE).toContain('No R. Talsorian sourcebooks or item catalogs are included');
    expect(DATA_NOTICE).toContain('Claude CLI');
  });
});
