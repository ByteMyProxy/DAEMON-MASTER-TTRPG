// #255 Phase 4 (S2): projectFilename is the only form in which documents.filename leaves the server.
import { describe, it, expect } from 'vitest';
import { projectFilename } from './projectFilename.js';

describe('projectFilename (#255)', () => {
  it('a 500-char name is cut to 120 code points', () => {
    const out = projectFilename('x'.repeat(500));
    expect(out).not.toBeNull();
    expect(Array.from(out!).length).toBe(120);
  });

  it('controls only -> null', () => {
    expect(projectFilename('\u0001\u0002\u007F')).toBeNull();
  });

  it('two Hangul fillers -> null', () => {
    expect(projectFilename('\u3164\u3164')).toBeNull();
  });

  it('non-strings -> null', () => {
    expect(projectFilename(undefined)).toBeNull();
    expect(projectFilename(42)).toBeNull();
  });

  it('strips a bidi override and trims', () => {
    expect(projectFilename('  Evil\u202Egnp.md ')).toBe('Evilgnp.md');
  });
});
