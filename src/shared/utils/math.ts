/**
 * Returns fallback when value is not a finite number (guards against NaN, Infinity, -Infinity).
 */
export function safeNumber(value: number, fallback: number = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Clamp value within min/max range, using safeNumber internally.
 */
export function clamp(value: number, min: number, max: number): number {
  const safe = safeNumber(value, min);
  return Math.max(min, Math.min(max, safe));
}
