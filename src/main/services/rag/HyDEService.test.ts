import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HyDEService, detectNamedEntityPhrase } from './HyDEService.js';
import type { LLMClient } from '../llm/LLMClient.js';

const mockLLMClient = {
  complete: vi.fn(),
} as unknown as LLMClient;

describe('HyDEService', () => {
  let svc: HyDEService;

  beforeEach(() => {
    svc = new HyDEService(mockLLMClient);
    vi.clearAllMocks();
    delete process.env.HYDE_ENABLED;
  });

  afterEach(() => {
    delete process.env.HYDE_ENABLED;
  });

  describe('detectNamedEntityPhrase', () => {
    it('detects two-word named entity in lore-phrased query', () => {
      expect(detectNamedEntityPhrase('What can you tell me about Culper Ring faction?')).toBe('Culper Ring');
    });

    it('detects three-word named entity', () => {
      expect(detectNamedEntityPhrase('describe the Black Hand Society tactics')).toBe('Black Hand Society');
    });

    it('returns null for sentence-initial title-case word followed by lowercase', () => {
      expect(detectNamedEntityPhrase('describe the history of night city')).toBeNull();
    });

    it('returns null when no title-case sequence present', () => {
      expect(detectNamedEntityPhrase('DV to reload')).toBeNull();
    });

    it('returns null for single title-case word not at sentence start', () => {
      expect(detectNamedEntityPhrase('who is Maelstrom')).toBeNull();
    });
  });

  describe('isConceptualQuery', () => {
    it('returns false for a lore query containing a named entity', () => {
      expect(svc.isConceptualQuery('describe the political factions in the Combat Zone')).toBe(false);
    });

    it('returns false for a short lore query containing a named entity', () => {
      expect(svc.isConceptualQuery('what is Night City')).toBe(false);
    });

    it('returns true for a query with lore keyword and no mechanical terms', () => {
      expect(svc.isConceptualQuery('how does the black market operate in night city districts')).toBe(true);
    });

    it('returns false for a lore query containing a named entity (Cyberpunk Red)', () => {
      expect(svc.isConceptualQuery('what does the Corporate role do in Cyberpunk Red')).toBe(false);
    });

    it('returns false for a short mechanical query', () => {
      expect(svc.isConceptualQuery('DV to attack')).toBe(false);
    });

    it('returns false when mechanical terms are present', () => {
      expect(svc.isConceptualQuery('how does damage work when rolling')).toBe(false);
    });

    it('returns false for a rules query (armor equipping)', () => {
      expect(svc.isConceptualQuery('What are the rules for equipping armor')).toBe(false);
    });

    it('returns false for a query with no lore keywords regardless of length', () => {
      expect(svc.isConceptualQuery('Maelstrom gang')).toBe(false);
    });

    it('returns false for lore-phrased query containing a named entity (Culper Ring)', () => {
      expect(svc.isConceptualQuery('What can you tell me about Culper Ring faction?')).toBe(false);
    });

    it('returns true for lore keyword query with no named entity (all lowercase)', () => {
      expect(svc.isConceptualQuery('what are the political factions in the combat zone')).toBe(true);
    });
  });

  describe('expand', () => {
    it('returns expanded hypothetical for a conceptual query', async () => {
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: 'In the sprawl, the black market is controlled by Fixers who broker deals at night markets.',
        provider: 'cli',
      });
      const result = await svc.expand('describe the black market operation');
      expect(result).toBe('In the sprawl, the black market is controlled by Fixers who broker deals at night markets.');
    });

    it('wraps query in XML fence before LLM call (S1)', async () => {
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: 'Hypothetical passage.',
        provider: 'cli',
      });
      await svc.expand('describe the black market operation');
      expect(mockLLMClient.complete).toHaveBeenCalledWith(
        expect.any(String),
        '<user_query>describe the black market operation</user_query>'
      );
    });

    it('returns raw query for a mechanical query without calling LLM', async () => {
      const result = await svc.expand('DV for athletics roll');
      expect(mockLLMClient.complete).not.toHaveBeenCalled();
      expect(result).toBe('DV for athletics roll');
    });

    it('falls back to raw query on LLM error', async () => {
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('timeout'));
      const result = await svc.expand('describe the black market districts');
      expect(result).toBe('describe the black market districts');
    });

    it('falls back to raw query when hypothetical is too short', async () => {
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: 'Short.',
        provider: 'cli',
      });
      const result = await svc.expand('describe the black market districts');
      expect(result).toBe('describe the black market districts');
    });

    it('caps hypothetical at 500 chars (S4)', async () => {
      const longText = 'A'.repeat(600);
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: longText,
        provider: 'cli',
      });
      const result = await svc.expand('describe the underworld factions and their territories');
      expect(result).toHaveLength(500);
    });

    it('respects HYDE_ENABLED=false (S3)', async () => {
      process.env.HYDE_ENABLED = 'false';
      const result = await svc.expand('describe the political factions in the Combat Zone');
      expect(mockLLMClient.complete).not.toHaveBeenCalled();
      expect(result).toBe('describe the political factions in the Combat Zone');
    });

    it('respects HYDE_ENABLED=0 (S3 broadened check)', async () => {
      process.env.HYDE_ENABLED = '0';
      const result = await svc.expand('describe the political factions in the Combat Zone');
      expect(mockLLMClient.complete).not.toHaveBeenCalled();
      expect(result).toBe('describe the political factions in the Combat Zone');
    });

    it('respects HYDE_ENABLED=no (S3 broadened check)', async () => {
      process.env.HYDE_ENABLED = 'no';
      const result = await svc.expand('describe the political factions in the Combat Zone');
      expect(mockLLMClient.complete).not.toHaveBeenCalled();
      expect(result).toBe('describe the political factions in the Combat Zone');
    });

    it('returns empty string for null/undefined input (A1)', async () => {
      // @ts-expect-error testing invalid input
      const result = await svc.expand(null);
      expect(mockLLMClient.complete).not.toHaveBeenCalled();
      expect(result).toBe('');
    });
  });
});
