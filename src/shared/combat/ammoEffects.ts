/**
 * What an ammunition does beyond the weapon's damage (#582, Core PDF p.344-346), read from the catalog row's own text at use
 * time; the wording this cannot read is said to the GM, never guessed (#252). Pure.
 */
const TEXT_MAX = 2000;

export interface ResistedDamage { dv: number; skill: string; dice: { count: number; sides: 6 | 10 } }

export interface AmmoEffect {
  /** SP lost when armor ablates, instead of 1. */
  ablate?: number;
  /** The hit itself deals no damage. */
  noDamage?: true;
  /** The target beats the DV or takes the dice straight to HP. */
  resist?: ResistedDamage;
  /** It does something the server does not work out: the GM's to describe. */
  other?: true;
}

const ABLATE_RE = /\bablate armor by ([2-9]) instead of 1\b/i;
const NO_DAMAGE_RE = /\bdeal no damage\b/i;
const CHECK_RE = /\b(?:beat|succeed at) an? DV ?(\d{1,2}) {1,3}([A-Z][A-Za-z/ ]{2,40}?) Check\b/;
const FAILED_RE = /\bfails is dealt (\d{1,2})d(6|10) damage directly to their HP\b/i;
const PLAIN_RE = /\bno special features\b/i;

/** A check to resist, and the damage straight to HP for whoever fails it. */
export function readResist(text: string): ResistedDamage | null {
  const t = text.slice(0, TEXT_MAX).replace(/\/ /g, '/'); // the PDF breaks "A/B" after the slash
  const check = CHECK_RE.exec(t);
  const failed = FAILED_RE.exec(t);
  const [dv, count] = [Number(check?.[1]), Number(failed?.[1])];
  return check && failed && dv > 0 && count > 0 && count <= 20 ? { dv, skill: check[2], dice: { count, sides: Number(failed[2]) as 6 | 10 } } : null;
}

export function readAmmoEffect(effect: unknown): AmmoEffect {
  if (typeof effect !== 'string') return { other: true };
  const text = effect.slice(0, TEXT_MAX);
  if (NO_DAMAGE_RE.test(text)) {
    const resist = readResist(text);
    return { noDamage: true, ...(resist ? { resist } : { other: true }) };
  }
  const ablate = ABLATE_RE.exec(text);
  if (ablate) return { ablate: Number(ablate[1]) };
  return PLAIN_RE.test(text) ? {} : { other: true };
}
