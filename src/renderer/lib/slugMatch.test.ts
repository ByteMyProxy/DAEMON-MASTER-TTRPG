import { describe, it, expect } from 'vitest';
import { filenameToSlug, bestRegistryMatch } from './slugMatch.js';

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

describe('bestRegistryMatch', () => {
  it('returns exact slug match', () => {
    const result = bestRegistryMatch('black-chrome.pdf');
    expect(result?.slug).toBe('black-chrome');
  });

  it('matches by partial containment', () => {
    const result = bestRegistryMatch('black-chrome-plus-v2.pdf');
    expect(result?.slug).toBe('black-chrome-plus');
  });

  it('matches interface-red-vol-3 by token overlap', () => {
    const result = bestRegistryMatch('Interface RED vol 3.pdf');
    expect(result?.slug).toBe('interface-red-vol-3');
  });

  it('returns null for single-token match (threshold enforcement)', () => {
    // Single token "cyberpunk" must not produce a match
    const result = bestRegistryMatch('cyberpunk.pdf');
    expect(result).toBeNull();
  });

  it('returns null for completely unknown filename', () => {
    const result = bestRegistryMatch('my-notes-document.pdf');
    expect(result).toBeNull();
  });

  it('matches cyberpunk-red core rulebook by token overlap', () => {
    const result = bestRegistryMatch('Cyberpunk RED Core Rulebook.pdf');
    expect(result?.slug).toBe('cyberpunk-red');
  });

  it('matches RTG CamelCase black chrome filename', () => {
    const result = bestRegistryMatch('RTG-CPR-BlackChromev1.1.pdf');
    expect(result?.slug).toBe('black-chrome');
  });

  it('matches RTG CamelCase interface red vol filename', () => {
    const result = bestRegistryMatch('RTG-CPR-InterfaceREDVol1.pdf');
    expect(result?.slug).toBe('interface-red-vol-1');
  });
});
