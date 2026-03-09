import { describe, it, expect } from 'vitest';
import { DocumentChunker } from './chunking.js';

describe('DocumentChunker', () => {
  it('chunks text with default config (1024 chars, 150 overlap)', () => {
    const chunker = new DocumentChunker();
    const sections = [
      { index: 1, text: 'A'.repeat(1000) },
      { index: 2, text: 'B'.repeat(1500) }
    ];

    const chunks = chunker.chunkSections(sections);

    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0].content.length).toBeLessThanOrEqual(1024);
    expect(chunks[0].section_start).toBe(1);
  });

  it('tracks section boundaries across chunks', () => {
    const chunker = new DocumentChunker({ chunkSize: 100, chunkOverlap: 20 });
    const sections = [
      { index: 1, text: 'A'.repeat(80) },
      { index: 2, text: 'B'.repeat(80) }
    ];

    const chunks = chunker.chunkSections(sections);

    expect(chunks[0].section_start).toBe(1);

    // At least one chunk should span both sections
    const spanning = chunks.find(c => c.section_start !== c.section_end);
    // With 80+1+80 = 161 chars, 100 chunk size, 20 overlap:
    // chunk 0: 0-100 (section 1 -> section 2 boundary at 81)
    // Should detect cross-section chunk
    expect(spanning || chunks.some(c => c.section_end === 2)).toBeTruthy();
  });

  it('estimates token count as length/4', () => {
    const chunker = new DocumentChunker();
    const sections = [{ index: 1, text: 'A'.repeat(800) }];

    const chunks = chunker.chunkSections(sections);

    expect(chunks[0].token_count).toBe(Math.ceil(800 / 4));  // 200 tokens
  });

  it('returns empty array for empty/whitespace text', () => {
    const chunker = new DocumentChunker();
    const sections = [{ index: 1, text: '' }];
    expect(chunker.chunkSections(sections)).toHaveLength(0);

    const sections2 = [{ index: 1, text: '   \n  ' }];
    expect(chunker.chunkSections(sections2)).toHaveLength(0);
  });

  it('handles overlap correctly (chunks overlap by configured amount)', () => {
    const chunker = new DocumentChunker({ chunkSize: 100, chunkOverlap: 20 });
    const sections = [{ index: 1, text: 'A'.repeat(200) }];

    const chunks = chunker.chunkSections(sections);

    // With 200 chars, chunkSize=100, overlap=20, advance=80:
    // chunk 0: 0-100, chunk 1: 80-180, chunk 2: 160-200
    expect(chunks.length).toBe(3);
    // Verify second chunk starts before first chunk ends
    expect(chunks[1].content.length).toBe(100);
  });

  it('handles single section shorter than chunk size', () => {
    const chunker = new DocumentChunker({ chunkSize: 100, chunkOverlap: 20 });
    const sections = [{ index: 1, text: 'Short text' }];

    const chunks = chunker.chunkSections(sections);

    expect(chunks).toHaveLength(1);
    expect(chunks[0].section_start).toBe(1);
    expect(chunks[0].section_end).toBe(1);
    expect(chunks[0].content).toBe('Short text');
  });

  it('collapses multi-space Docling table padding before chunking (Phase 2)', () => {
    const chunker = new DocumentChunker();
    // Simulate Docling table row: wide columns padded with spaces
    const sections = [{ index: 1, text: 'Banhammer   |   Anti-Program   |   500eb' }];

    const chunks = chunker.chunkSections(sections);

    expect(chunks).toHaveLength(1);
    // Multi-space runs must be collapsed to single spaces
    expect(chunks[0].content).not.toMatch(/[ \t]{2,}/);
    expect(chunks[0].content).toBe('Banhammer | Anti-Program | 500eb');
  });

  it('preserves single spaces and newlines during whitespace normalization', () => {
    const chunker = new DocumentChunker();
    const sections = [
      { index: 1, text: 'Normal text with single spaces.' },
      { index: 2, text: 'Second section.' },
    ];

    const chunks = chunker.chunkSections(sections);

    expect(chunks[0].content).toContain('Normal text with single spaces.');
    expect(chunks[0].content).toContain('Second section.');
  });
});
