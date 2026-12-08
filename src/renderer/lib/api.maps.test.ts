// #438 item 4 (plan .omc/02_plans/resolved/issue-438.md Phase 3): the map client refuses ids that are not a v4 UUID
// and a 64-hex region id before building a URL or fetching. Expected values from the plan.
import { afterEach, beforeEach, vi } from 'vitest';
import { getMap, isMapImageIds, mapImageUrl, MAP_ID_ERROR } from './api';

const DOC = '0a1b2c3d-4e5f-4a6b-8c7d-0123456789ab';
const REGION = 'a'.repeat(64);
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('map id checks in the API client (#438 item 4)', () => {
  it("mapImageUrl throws 'Invalid map id' for dot segments and a bad region", () => {
    expect(MAP_ID_ERROR).toBe('Invalid map id');
    expect(() => mapImageUrl('..', '..')).toThrow('Invalid map id');
    expect(() => mapImageUrl(DOC, '..')).toThrow('Invalid map id');
  });

  it('getMap rejects without calling fetch for a bad id', async () => {
    await expect(getMap('..', REGION)).rejects.toThrow('Invalid map id');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('valid ids build the image URL', () => {
    expect(isMapImageIds(DOC, REGION)).toBe(true);
    expect(isMapImageIds('..', REGION)).toBe(false);
    expect(mapImageUrl(DOC, REGION).endsWith(`/api/maps/${DOC}/${REGION}/image`)).toBe(true);
  });
});
