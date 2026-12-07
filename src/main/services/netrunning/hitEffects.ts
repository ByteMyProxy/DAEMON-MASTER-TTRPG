// #387 (owner ruling 2026-12-07, Core Rulebook PDF p.934, Black ICE table): repeated hits from the same ICE keep one
// status-effect entry per (type, source). A re-hit keeps the larger value (a Liche/Scorpion re-roll never weakens the
// penalty; a Skunk repeat changes nothing) and the later expiry (Wisp, Kraken: the duration restarts). Different
// sources stay separate (different Skunks stack, RAW). The `source` of a Liche/Scorpion entry carries its stat
// (`<node id>:<STAT>`), so stats stay separate too. Hellhound fire keeps its own "no second fire" pre-filter (#369).
import type { NetStatusEffect } from '../../../shared/types/netrun.js';

const keyOf = (e: NetStatusEffect): string => `${e.type}\u0000${e.source}`;

/**
 * Folds `[...existing, ...incoming]` into one entry per (type, source), in first-occurrence order: `value` is the
 * larger, `expires_turn` the later, and an entry without expiry on either side stays without (no expiry wins). Pure:
 * the inputs are not mutated. Expired entries must be filtered by the caller before merging.
 */
export function mergeHitEffects(existing: readonly NetStatusEffect[], incoming: readonly NetStatusEffect[]): NetStatusEffect[] {
  const merged = new Map<string, NetStatusEffect>();
  for (const e of [...existing, ...incoming]) {
    const key = keyOf(e);
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { ...e });
      continue;
    }
    const next: NetStatusEffect = { type: prev.type, value: Math.max(prev.value, e.value), source: prev.source };
    if (prev.expires_turn !== undefined && e.expires_turn !== undefined) next.expires_turn = Math.max(prev.expires_turn, e.expires_turn);
    merged.set(key, next);
  }
  return [...merged.values()];
}
