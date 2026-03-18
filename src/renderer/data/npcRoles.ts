/** Canonical separator between base role and flavor. Must be consistent across the codebase. */
export const ROLE_SEPARATOR = ' — ';

/** Standard Cyberpunk Red NPC roles used in the role picker. */
export const NPC_ROLES = [
  'Exec',
  'Fixer',
  'Ganger',
  'Lawman',
  'Media',
  'Medtech',
  'Netrunner',
  'Nomad',
  'NCPD',
  'Ripperdoc',
  'Rockerboy',
  'Solo',
  'Tech',
  'Civilian',
  'Other',
] as const;

export type NpcBaseRole = typeof NPC_ROLES[number];

/** Parse a position string into base role + flavor. */
export function parseRole(position: string | null): { base: string; flavor: string } {
  if (!position) return { base: '', flavor: '' };
  const idx = position.indexOf(ROLE_SEPARATOR);
  if (idx === -1) return { base: position, flavor: '' };
  return { base: position.slice(0, idx), flavor: position.slice(idx + ROLE_SEPARATOR.length) };
}

/** Combine base role + flavor into a position string. */
export function buildRole(base: string, flavor: string): string | null {
  const b = base.trim();
  const f = flavor.trim();
  if (!b) return f || null;
  return f ? `${b}${ROLE_SEPARATOR}${f}` : b;
}

/** Extract just the base role from a position string (for filtering). */
export function baseRole(position: string | null): string {
  return parseRole(position).base;
}
