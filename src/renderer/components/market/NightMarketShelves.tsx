import { useMemo } from 'react';
import { stockKey, type NightMarket, type StockedItem } from '@shared/rules/nightMarket';
import type { CatalogCategory } from '@shared/types/gamedata';
import { useCatalogStore } from '@/state/catalogStore';
import { snapshotCategories } from './marketCatalog';

/** #620: what the Night Market has, shelf by shelf, with the dice that decided it. */
export function NightMarketShelves({ market }: { market: NightMarket }) {
  const version = useCatalogStore((s) => s.snapshotVersion);
  // What is paid is the catalog's price; the one printed in the generator can differ
  const costs = useMemo(() => new Map(Object.entries(snapshotCategories()).flatMap(([category, rows]) =>
    rows.map((r) => [stockKey(category as CatalogCategory, String(r.name)), r.cost] as const))), [version]);
  const label = (i: StockedItem): string => {
    const cost = costs.get(i.key);
    return `${i.name}${typeof cost === 'number' ? ` ${cost.toLocaleString('en-US')}eb` : ''}${i.with ? ' (needed for it)' : ''}`;
  };
  return (
    <>
    <p className="px-1 text-xs text-text-muted break-words">{market.place}. Run by {market.host}. Packs up in {market.hours_left} {market.hours_left === 1 ? 'hour' : 'hours'}, or with the end of the session. Buy with money, or open an item below and offer gear in trade.</p>
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
      {market.shelves.map((shelf) => (
        <section key={shelf.goods} aria-label={shelf.goods} className="border border-border bg-surface p-3 space-y-2 text-xs">
          <h3 className="flex items-baseline justify-between gap-2 text-sm font-semibold text-neon-cyan">
            {shelf.goods}
            <span className="text-[10px] font-mono font-normal text-text-muted">d6: {shelf.roll} · d10: {shelf.count}</span>
          </h3>
          <p className="text-text-muted">{shelf.note}</p>
          <ul className="space-y-1">
            {shelf.entries.map((entry) => (
              <li key={entry.text} className="flex gap-2">
                <span className="w-8 shrink-0 text-right font-mono text-text-muted" title="d100">{entry.roll}</span>
                <span className="min-w-0">
                  <span className="text-text">{entry.text}</span>
                  <span className="block text-text-muted">
                    {entry.items.length === 0
                      ? 'Not in the catalog: ask the GM'
                      : entry.items.map(label).join(', ')}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
    </>
  );
}
