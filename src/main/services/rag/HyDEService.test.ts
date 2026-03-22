import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HyDEService } from './HyDEService.js';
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

  describe('isConceptualQuery', () => {
    it('returns true for a long lore query', () => {
      expect(svc.isConceptualQuery('describe the political factions in the Combat Zone')).toBe(true);
    });

    it('returns true for a short query with a lore keyword', () => {
      expect(svc.isConceptualQuery('what is Night City')).toBe(true);
    });

    it('returns true for a query with lore keyword and no mechanical terms', () => {
      expect(svc.isConceptualQuery('how does the black market operate in night city districts')).toBe(true);
    });

    it('returns true for a "what does" role query', () => {
      expect(svc.isConceptualQuery('what does the Corporate role do in Cyberpunk Red')).toBe(true);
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
  });

  describe('expand', () => {
    it('returns expanded hypothetical for a conceptual query', async () => {
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: 'In Night City, the black market is controlled by Fixers who broker deals at Night Markets.',
        provider: 'cli',
      });
      const result = await svc.expand('describe the Night City black market');
      expect(result).toBe('In Night City, the black market is controlled by Fixers who broker deals at Night Markets.');
    });

    it('wraps query in XML fence before LLM call (S1)', async () => {
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: 'Hypothetical passage.',
        provider: 'cli',
      });
      await svc.expand('describe the Night City black market');
      expect(mockLLMClient.complete).toHaveBeenCalledWith(
        expect.any(String),
        '<user_query>describe the Night City black market</user_query>'
      );
    });

    it('returns raw query for a mechanical query without calling LLM', async () => {
      const result = await svc.expand('DV for athletics roll');
      expect(mockLLMClient.complete).not.toHaveBeenCalled();
      expect(result).toBe('DV for athletics roll');
    });

    it('falls back to raw query on LLM error', async () => {
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('timeout'));
      const result = await svc.expand('describe Night City districts');
      expect(result).toBe('describe Night City districts');
    });

    it('falls back to raw query when hypothetical is too short', async () => {
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: 'Short.',
        provider: 'cli',
      });
      const result = await svc.expand('describe Night City districts');
      expect(result).toBe('describe Night City districts');
    });

    it('caps hypothetical at 500 chars (S4)', async () => {
      const longText = 'A'.repeat(600);
      (mockLLMClient.complete as ReturnType<typeof vi.fn>).mockResolvedValue({
        text: longText,
        provider: 'cli',
      });
      const result = await svc.expand('describe the Night City underworld factions and their territories');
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
