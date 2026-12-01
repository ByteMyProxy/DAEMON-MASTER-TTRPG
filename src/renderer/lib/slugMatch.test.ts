import { describe, it, expect } from 'vitest';
import { filenameToSlug } from './slugMatch.js';
import { hintMatch } from './sourcebookRegistry';

describe('filenameToSlug', () => {
  it('strips .pdf extension', () => {
    expect(filenameToSlug('black-chrome.pdf')).toBe('black-chrome');
  });

  it('lowercases and normalizes spaces', () => {
    expect(filenameToSlug('Black Chrome Plus.pdf')).toBe('black-chrome-plus');
  });

  it('handles special chars', () => {
    expect(filenameToSlug("Woodchipper's Garage.pdf")).toBe('woodchippers-garage');
  });

  it('collapses consecutive dashes', () => {
    expect(filenameToSlug('Cyberpunk--RED--Core.pdf')).toBe('cyberpunk-red-core');
  });

  it('strips leading and trailing dashes', () => {
    expect(filenameToSlug('-test-.pdf')).toBe('test');
  });
});

describe('hintMatch (moved from bestRegistryMatch, #255)', () => {
  it('returns exact slug match', () => {
    const result = hintMatch('black-chrome.pdf');
    expect(result?.hint.slug).toBe('black-chrome');
    expect(result?.kind).toBe('exact');
  });

  it('matches by partial containment', () => {
    const result = hintMatch('black-chrome-plus-v2.pdf');
    expect(result?.hint.slug).toBe('black-chrome-plus');
    expect(result?.kind).toBe('contained');
  });

  it('matches interface-red-vol-3 exactly after normalisation', () => {
    const result = hintMatch('Interface RED vol 3.pdf');
    expect(result?.hint.slug).toBe('interface-red-vol-3');
    expect(result?.kind).toBe('exact');
  });

  it('returns null for a single shared token', () => {
    expect(hintMatch('cyberpunk.pdf')).toBeNull();
  });

  it('returns null for completely unknown filename', () => {
    expect(hintMatch('my-notes-document.pdf')).toBeNull();
  });

  it('matches the core rulebook by containment', () => {
    const result = hintMatch('Cyberpunk RED Core Rulebook.pdf');
    expect(result?.hint.slug).toBe('cyberpunk-red');
    expect(result?.kind).toBe('contained');
  });

  it('matches RTG CamelCase black chrome filename', () => {
    expect(hintMatch('RTG-CPR-BlackChromev1.1.pdf')?.hint.slug).toBe('black-chrome');
  });

  it('matches RTG CamelCase interface red vol filename', () => {
    expect(hintMatch('RTG-CPR-InterfaceREDVol1.pdf')?.hint.slug).toBe('interface-red-vol-1');
  });

  it('no token-overlap matching: two shared tokens in a different order do not match', () => {
    // Under the removed token-overlap rule 'red-interface-vol-3' shared 4 tokens with interface-red-vol-3.
    expect(hintMatch('Red Interface Vol 3.pdf')).toBeNull();
  });
});
