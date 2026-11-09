/**
 * Prototype-safe reads of untrusted objects (item_data and similar JSON blobs). Shared by server and renderer.
 */

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** A JSON string parsed to a plain object; null for a non-string, unparsable JSON, a non-object or an array. */
export function parseJsonObject(json: unknown): Record<string, unknown> | null {
  if (typeof json !== 'string') return null;
  let v: unknown;
  try { v = JSON.parse(json); } catch { return null; }
  return isPlainObject(v) ? v : null;
}

/** item_data (object or JSON string) as a plain object, or null. */
export function asObject(itemData: unknown): object | null {
  if (typeof itemData === 'string') return parseJsonObject(itemData);
  return isPlainObject(itemData) ? itemData : null;
}

/** An own property of `o`; undefined when `o` is null or the key is absent or inherited. */
export function ownValue(o: object | null, key: string): unknown {
  return o && hasOwn(o, key) ? (o as { readonly [k: string]: unknown })[key] : undefined;
}
