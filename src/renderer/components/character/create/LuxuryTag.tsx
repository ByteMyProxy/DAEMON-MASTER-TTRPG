import { isLuxuryItem, LUXURY_CAUTION } from '@shared/data/priceCategory';

/** Short form of the Luxury price note, for cells too narrow for the full text. */
export function LuxuryTag({ item }: { item: { cost?: unknown; availability?: unknown } }) {
  if (!isLuxuryItem(item)) return null;
  return <span className="ml-1 text-[10px] text-warning cursor-help" title={LUXURY_CAUTION}>Luxury</span>;
}
