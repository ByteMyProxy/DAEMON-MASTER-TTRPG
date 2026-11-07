import { stripProtoKeys } from '../../shared/data/catalogGuards.js';

/** Fixed reason recorded in dropped_routing_items for a shield row that carries sp instead of hp (#282). */
export const SHIELD_SP_REASON = 'shield row has sp and no hp; shields use hp (not converted)';

export interface RoutedArmorResult {
  /** Copy of the input, with `covers` set when it was missing or invalid. Never the input object. */
  item: Record<string, unknown>;
  /** True only when `covers` was inferred from the name (a collapsed duplicate does not count). */
  coversInferred: boolean;
  /** Set when the row must not be kept as armor; the caller records it in dropped_routing_items. */
  dropReason?: string;
}

const ZONES = ['head', 'body'] as const;
// Fixed, non-backtracking word lists; whole words with an optional plural "s" so "Headstrong", "Hooded",
// "Hoodie" and "Hatchback" do not match.
const HEAD_RE = /\b(?:helmets?|helms?|heads?|headgear|hats?|visors?|hoods?)\b/i;
const BODY_RE = /\b(?:bod(?:y|ies)|torsos?)\b/i;
const SHIELD_RE = /\bshields?\b/i;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Valid covers: a non-empty array of head/body only. Duplicates collapse. Anything else returns undefined. */
function validCovers(covers: unknown): Array<'head' | 'body'> | undefined {
  if (!Array.isArray(covers) || covers.length === 0) return undefined;
  const out: Array<'head' | 'body'> = [];
  for (const c of covers) {
    if (c !== 'head' && c !== 'body') return undefined;
    if (!out.includes(c)) out.push(c);
  }
  return out.length >= 1 && out.length <= ZONES.length ? out : undefined;
}

/**
 * A gear row routed to the armor bucket must carry `covers` (ARMOR_SCHEMA), but the gear schema leaves it
 * optional. Instead of a blanket default, the zone is inferred from the row's own `name` ONLY (a description
 * such as "does not protect the head" must not turn a vest into a helmet). Head word -> ['head'], head and
 * body words -> ['head','body'] (fits either slot), otherwise ['body'].
 *
 * - Rows with neither a numeric `sp` nor `hp` get no `covers`; ARMOR_SCHEMA then drops and records them.
 * - A shield (`hp`, no `sp`) is kept as a shield. A row named like a shield that carries `sp` and no `hp` is
 *   reported through `dropReason`; `sp` is never converted to `hp`.
 * - Never mutates the input; the copy goes through `stripProtoKeys`.
 */
export function normalizeRoutedArmor(input: Record<string, unknown>): RoutedArmorResult {
  const item = stripProtoKeys(input);
  const name = typeof item.name === 'string' ? item.name : '';

  if (SHIELD_RE.test(name) && isNum(item.sp) && !isNum(item.hp)) {
    return { item, coversInferred: false, dropReason: SHIELD_SP_REASON };
  }

  const existing = validCovers(item.covers);
  if (existing) {
    item.covers = existing;
    return { item, coversInferred: false };
  }

  // Nothing to infer for a row that cannot be armor: leave it as it is and let ARMOR_SCHEMA drop and record it.
  if (!isNum(item.sp) && !isNum(item.hp)) return { item, coversInferred: false };

  const head = HEAD_RE.test(name);
  const body = BODY_RE.test(name);
  item.covers = head && body ? ['head', 'body'] : head ? ['head'] : ['body'];
  return { item, coversInferred: true };
}
