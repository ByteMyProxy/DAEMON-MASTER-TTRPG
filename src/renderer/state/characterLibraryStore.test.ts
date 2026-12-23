// #473 Phase 1: the server's fixed budget refusal reaches the wizard as is; any other error keeps the generic text.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CREATION_ERRORS } from '@shared/schemas/moneyLimits';
import { VEHICLE_ERRORS } from '@shared/data/vehicles';
import { UNKNOWN_SHIELD_ERROR } from '@shared/data/creationPurchases';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));

vi.mock('@/lib/api', async () => {
  class ApiError extends Error {
    data: Record<string, unknown>;
    constructor(public status: number, message: string, data: Record<string, unknown> = {}) {
      super(message);
      this.name = 'ApiError';
      this.data = data;
    }
  }
  return {
    ApiError,
    apiClient: { get: vi.fn(), post, put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
    resolvedBaseUrl: '',
    getAuthHeaders: () => ({}),
  };
});

const DATA = { name: '[EXAMPLE] Vex', role: 'Solo' as const };

async function fresh() {
  vi.resetModules();
  const api = await import('@/lib/api');
  const store = (await import('./characterLibraryStore')).useCharacterLibraryStore;
  return { store, ApiError: api.ApiError };
}

beforeEach(() => {
  post.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('characterLibraryStore.createCharacter budget message (#473)', () => {
  it('a 400 Creation budget exceeded sets error to that text', async () => {
    const { store, ApiError } = await fresh();
    post.mockRejectedValueOnce(new ApiError(400, 'Creation budget exceeded'));
    await expect(store.getState().createCharacter(DATA)).rejects.toThrow();
    expect(store.getState().error).toBe(CREATION_ERRORS.BUDGET);
    expect(store.getState().error).toBe('Creation budget exceeded');
  });

  it('(#476 C4) a 400 per-room vehicle refusal sets error to that text', async () => {
    const { store, ApiError } = await fresh();
    post.mockRejectedValueOnce(new ApiError(400, VEHICLE_ERRORS.PER_ROOM));
    await expect(store.getState().createCharacter(DATA)).rejects.toThrow();
    expect(store.getState().error).toBe('This vehicle is priced per room and cannot be bought yet');
  });

  it('(epic #478) a 400 Too many creation items sets error to that text', async () => {
    const { store, ApiError } = await fresh();
    post.mockRejectedValueOnce(new ApiError(400, CREATION_ERRORS.TOO_MANY_ITEMS));
    await expect(store.getState().createCharacter(DATA)).rejects.toThrow();
    expect(store.getState().error).toBe('Too many creation items');
  });

  it('(epic #478) a 400 unknown shield refusal sets error to that text', async () => {
    const { store, ApiError } = await fresh();
    post.mockRejectedValueOnce(new ApiError(400, UNKNOWN_SHIELD_ERROR));
    await expect(store.getState().createCharacter(DATA)).rejects.toThrow();
    expect(store.getState().error).toBe(UNKNOWN_SHIELD_ERROR);
  });

  it('(#483) a 400 patron refusal sets error to that text', async () => {
    const { store, ApiError } = await fresh();
    post.mockRejectedValueOnce(new ApiError(400, CREATION_ERRORS.PATRON));
    await expect(store.getState().createCharacter(DATA)).rejects.toThrow();
    expect(store.getState().error).toBe('A patron requires an installed Neural Link');
  });

  it('a 400 with any other text sets the generic text', async () => {
    const { store, ApiError } = await fresh();
    post.mockRejectedValueOnce(new ApiError(400, 'Invalid character data'));
    await expect(store.getState().createCharacter(DATA)).rejects.toThrow();
    expect(store.getState().error).toBe('Failed to save character. Please try again.');
  });

  it('a non-ApiError carrying the budget text still sets the generic text', async () => {
    const { store } = await fresh();
    post.mockRejectedValueOnce(new Error('Creation budget exceeded'));
    await expect(store.getState().createCharacter(DATA)).rejects.toThrow();
    expect(store.getState().error).toBe('Failed to save character. Please try again.');
  });
});
