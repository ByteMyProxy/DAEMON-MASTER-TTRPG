/**
 * Patron-funded cyberware at creation (#483, Core PDF p.119-120): an employer pays for cyberware and a mandatory
 * Neural Link, and the character owes them open-ended service. Pure and Ajv-free: shared by the wizard, the server
 * and the GM context.
 */
import { PATRON_CYBERWARE_BUDGET } from '../schemas/moneyLimits.js';
import { canonicalCyberwareName } from '../utils/cyberware.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';

export const PATRON_KINDS = [
  { id: 'military', label: 'Covert military force' },
  { id: 'organized_crime', label: 'Organized crime family' },
  { id: 'corporation', label: 'Corporation' },
] as const;

export type PatronKind = (typeof PATRON_KINDS)[number]['id'];

export interface Patron {
  kind: PatronKind;
  /** The organization's name, picked by the player. */
  name?: string;
  /** Cyberware value paid out of the patron budget (server-set; the free Neural Link is not part of it). */
  paid_eb?: number;
}

/** #641: what a patron can have over the character (Core Rulebook PDF p.120, names only). Which one is the GM's secret. */
export const PATRON_HOLDS = ['Hostages', 'Blackmail', 'Sabotage Cybernetics', 'Monitored', 'Command Kill', 'Company Safeguard', 'Remote Detonator'] as const;
export type PatronHold = (typeof PATRON_HOLDS)[number];
export const isPatronHold = (v: unknown): v is PatronHold => (PATRON_HOLDS as readonly unknown[]).includes(v);

/** The install every patron requires and pays for. */
export const PATRON_INSTALL = 'Neural Link';
export const PATRON_NAME_MAX = 60;

const INSTALL_KEY = canonicalCyberwareName(PATRON_INSTALL);
export const isPatronInstall = (name: string): boolean => canonicalCyberwareName(name) === INSTALL_KEY;

/** The name as shown, stored by the wizard and given to the GM; undefined when nothing is left. */
export function cleanPatronName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const spaced = (s: string): string => s.replace(/\s+/g, ' ');
  // Line breaks become spaces first: stripInvisible would otherwise join the words around them.
  const clean = spaced(stripInvisible(spaced(name.slice(0, 4 * PATRON_NAME_MAX)))).trim();
  return capCodePoints(clean, PATRON_NAME_MAX).trim() || undefined;
}

/** What the GM (and the sheet) may read of a stored patron, built field by field; undefined for anything else. `hold` is for the GM alone. */
export function patronForGM(value: unknown, hold?: unknown): { kind: string; name?: string; cyberware_paid_eb?: number; secret_hold?: PatronHold } | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const own = (k: string): unknown => (Object.hasOwn(value, k) ? (value as Record<string, unknown>)[k] : undefined);
  const kind = PATRON_KINDS.find((k) => k.id === own('kind'));
  if (!kind) return undefined;
  const name = cleanPatronName(own('name'));
  const paid = own('paid_eb');
  return {
    kind: kind.label,
    ...(name !== undefined ? { name } : {}),
    ...(typeof paid === 'number' && paid >= 0 && paid <= PATRON_CYBERWARE_BUDGET ? { cyberware_paid_eb: paid } : {}),
    ...(isPatronHold(hold) ? { secret_hold: hold } : {}),
  };
}

/** One line for the sheet and the wizard: "Name (Kind)" or the kind. */
export function patronText(value: unknown): string | undefined {
  const p = patronForGM(value);
  return p && (p.name !== undefined ? `${p.name} (${p.kind})` : p.kind);
}
