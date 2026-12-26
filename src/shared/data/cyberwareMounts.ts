/**
 * Where cyberware sits on the body, and the borgware that adds places and slots (#554; Core PDF p.117, p.368). Pure,
 * server and renderer.
 *
 * A mount adds places for arms or eyes beside left and right; a Sensor Array adds Option Slots to the foundation it is
 * in. What a piece adds is read from its catalog text at use time; other wording adds nothing (#252).
 */
export const NATURAL_SIDES = ['left', 'right'] as const;
const LOWER_ARMS = ['lower-left', 'lower-right'] as const;
const MOUNTED_EYES = ['mount-1', 'mount-2', 'mount-3', 'mount-4', 'mount-5'] as const;

/** The value of `character_inventory.slot` for cyberware. */
export const SIDES = [...NATURAL_SIDES, ...LOWER_ARMS, ...MOUNTED_EYES] as const;
export type Side = typeof SIDES[number];

export const isSide = (v: unknown): v is Side => (SIDES as readonly unknown[]).includes(v);
/** A place where a natural limb or eye is (or was). */
export const isNaturalSide = (side: Side): boolean => (NATURAL_SIDES as readonly Side[]).includes(side);

/** "left", "lower right", "mount 3". */
export const sideText = (side: Side): string => side.replace('-', ' ');
/** " (left)", or '' without a side. */
export const sideSuffix = (side: Side | null | undefined): string => (side ? ` (${sideText(side)})` : '');
/** For buttons: L, R, "lower left", "mount 3". */
export const sideShort = (side: Side): string => (side === 'left' ? 'L' : side === 'right' ? 'R' : sideText(side));

/** Fixed 400 texts. */
export const MOUNT_ERRORS = {
  MISSING: 'Install a mount for it first',
  IN_USE: 'Take out what is on this mount first',
  SLOTS_IN_USE: 'Take out the options in its extra slots first',
} as const;

export interface Mount { foundation: string; sides: readonly Side[] }

const PLACES: ReadonlyMap<string, readonly Side[]> = new Map<string, readonly Side[]>([['Cyberarm', LOWER_ARMS], ['Cybereye', MOUNTED_EYES]]);

const MOUNT_RE = /\bcan mount (?:up to )?(\d{1,2}) (?:additional |extra )?(cyberarm|cybereye)s\b/i;
const SLOTS_RE = /\bcan install (?:up to )?(\d{1,2}) additional ([a-z]{1,20}) options\b/i;
const NO_SLOT_RE = /\b(?:does not|doesn['’]t) take up an? [a-z]{1,20} option slot\b/i;

/** The text to search: at most 4000 characters, whitespace as single spaces. */
const textOf = (description: unknown): string =>
  typeof description === 'string' ? description.slice(0, 4000).split(/\s+/).join(' ') : '';

/** The arms or eyes a piece can carry beside the natural ones, at most as many as there are places for. */
export function readMount(description: unknown): Mount | undefined {
  const m = MOUNT_RE.exec(textOf(description));
  if (!m) return undefined;
  const foundation = m[2].toLowerCase() === 'cyberarm' ? 'Cyberarm' : 'Cybereye';
  const sides = (PLACES.get(foundation) ?? []).slice(0, Number(m[1]));
  return sides.length > 0 ? { foundation, sides } : undefined;
}

export interface ExtraSlots { count: number; /** First word of the options it is for, lowercase. */ kind: string; free: boolean }

/** The Option Slots a piece adds to the foundation it is in, and whether it takes none itself. */
export function readExtraSlots(description: unknown): ExtraSlots | undefined {
  const text = textOf(description);
  const m = SLOTS_RE.exec(text);
  const count = m ? Number(m[1]) : 0;
  return m && count >= 1 && count <= 10 ? { count, kind: m[2].toLowerCase(), free: NO_SLOT_RE.test(text) } : undefined;
}
