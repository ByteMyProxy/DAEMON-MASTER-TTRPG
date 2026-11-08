import type { CyberwareLookup } from '@shared/data/cyberwareInstall';

export interface InitialFoundationStep {
  apply: boolean;
  /** Value to keep as "last applied" (CatalogBrowser holds it in a ref). */
  nextApplied: string | undefined;
  /** Canonical catalog name to select; set only when `apply` is true. */
  foundation: string | undefined;
}

/**
 * Decides whether the "Buy more" foundation hint is applied: once per distinct value, only when the
 * catalog knows it as a foundation, and always as the canonical catalog spelling (never the raw hint).
 */
export function initialFoundationStep(
  initial: string | undefined,
  lastApplied: string | undefined,
  lookup: CyberwareLookup,
): InitialFoundationStep {
  if (initial === undefined) return { apply: false, nextApplied: undefined, foundation: undefined };
  if (initial === lastApplied) return { apply: false, nextApplied: lastApplied, foundation: undefined };
  const rules = lookup(initial);
  if (rules?.foundational === true) return { apply: true, nextApplied: initial, foundation: rules.name };
  return { apply: false, nextApplied: lastApplied, foundation: undefined };
}
