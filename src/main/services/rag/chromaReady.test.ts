// #254 Phase 5: waitForChromaDB moved out of the removed core-rulebook boot seeder. Fake timers; { isHealthy } stub.
// Expected values from the defaults (3 attempts, 5000 ms between them).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { waitForChromaDB } from './chromaReady.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('waitForChromaDB (#254 move)', () => {
  it('healthy on the 2nd attempt -> true after one 5000 ms wait', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const isHealthy = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const p = waitForChromaDB({ isHealthy });
    await vi.advanceTimersByTimeAsync(4999);
    expect(isHealthy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBe(true);
    expect(isHealthy).toHaveBeenCalledTimes(2);
  });

  it('never healthy -> false after 3 attempts and two waits', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const isHealthy = vi.fn().mockResolvedValue(false);
    const p = waitForChromaDB({ isHealthy });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(p).resolves.toBe(false);
    expect(isHealthy).toHaveBeenCalledTimes(3);
  });
});
