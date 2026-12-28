import { ApiError } from '@/lib/api';
import type { WorldReading, WorldType } from '@shared/world/entries';

export const TYPE_TABS: ReadonlyArray<{ type: WorldType | undefined; label: string }> = [
  { type: undefined, label: 'All' },
  { type: 'npc', label: 'People' },
  { type: 'location', label: 'Places' },
  { type: 'corporation', label: 'Corporations' },
];

export const TYPE_NAMES: Record<WorldType, string> = { npc: 'Person', location: 'Place', corporation: 'Corporation' };

export const FACT_NAMES = new Map([
  ['role', 'Role'], ['affiliation', 'Affiliation'], ['kind', 'Kind'], ['area', 'Area'],
  ['industry', 'Business'], ['headquarters', 'Headquarters'],
]);

/** What the reader is doing, or null when there is nothing to say. */
export function readingText({ state, parts_left: left }: WorldReading): string | null {
  if (left === 0) return null;
  const parts = `${left} ${left === 1 ? 'passage' : 'passages'} left`;
  if (state === 'reading') return `Reading your books: ${parts}. New entries appear here as they are found.`;
  if (state === 'off') return `Reading your books is switched off (${parts}).`;
  return `Your books are not read to the end yet (${parts}). It goes on by itself in the background.`;
}

export function errorText(err: unknown, what: string): string {
  if (err instanceof ApiError && err.status === 429) return 'Too many searches. Wait a moment and try again.';
  return `Could not load ${what}.`;
}
