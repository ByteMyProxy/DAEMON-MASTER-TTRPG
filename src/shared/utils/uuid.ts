// #438 item 2: the one copy of each id rule, shared by the backend and the renderer. Every stored id comes from
// uuidv4/randomUUID; content hashes and region ids are lower-case SHA-256 hex.
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_SHAPE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HEX64_RE = /^[0-9a-f]{64}$/;

/** Strict v4 UUID. A plain boolean, not a `v is string` guard (that narrows a `string` argument to `never` when false). */
export function isValidUUID(v: unknown): boolean {
  return typeof v === 'string' && UUID_V4_RE.test(v);
}

/** Any-version UUID shape: only for fail-closed filters that must drop, never accept, a near-UUID. */
export function isUuidShaped(v: unknown): boolean {
  return typeof v === 'string' && UUID_SHAPE_RE.test(v);
}

/** 64 lower-case hex characters (a SHA-256 or a region id). */
export function isHex64(v: unknown): boolean {
  return typeof v === 'string' && HEX64_RE.test(v);
}
