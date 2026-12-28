import { useState } from 'react';
import { SellDialog } from '@/components/character/SellDialog';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import { useInventoryRows, useInventoryVersion, type InventoryRow } from '@/lib/useInventoryRows';
import { isDropped } from '@shared/combat/aimedShot';
import { isLoose } from '@shared/data/magazine';
import { isBroken, saleName, type SaleOffer } from '@shared/rules/selling';
import { dedupNameKey } from '@shared/types/gamedata';
import { parseJsonObject } from '@shared/utils/rawObject';

/**
 * The rows the GM can mean, one of each kind (ammunition by its type): what is loaded, held, on the ground or installed is not sold as it is, and
 * a broken or worn one comes after a good spare. When none can be sold the first is offered all the same, and the server says why not.
 */
function offered(rows: InventoryRow[], { item, quantity = 1 }: SaleOffer): { id: string; name: string }[] {
  const named = rows.filter((r) => dedupNameKey(r.item_name) === dedupNameKey(item));
  const loose = named.filter((r) => isLoose(r, rows) && !isDropped(parseJsonObject(r.item_data)) && !(r.item_category === 'cyberware' && r.equipped));
  const nameOf = (r: InventoryRow): string => saleName({ ...r, quantity: Math.min(quantity, r.quantity) });
  const last = (r: InventoryRow): number => (isBroken(r) ? 2 : 0) + (r.equipped ? 1 : 0);
  const byName = new Map<string, string>();
  for (const r of [...loose].sort((a, b) => last(a) - last(b) || b.quantity - a.quantity)) if (!byName.has(nameOf(r))) byName.set(nameOf(r), r.id);
  const found = [...byName].map(([name, id]) => ({ id, name }));
  return found.length > 0 ? found.slice(0, 6) : named.slice(0, 1).map((r) => ({ id: r.id, name: nameOf(r) }));
}

/** #621: the sale the GM's newest message proposes. Nothing is sold before the player has seen the numbers and says so. */
export function SaleOfferButton({ campaignId, offer, newest }: { campaignId: string; offer: SaleOffer; newest: boolean }) {
  const own = useCampaignCharacter(newest ? campaignId : null);
  const characterId = own?.campaignCharacterId ?? undefined;
  const { rows, status } = useInventoryRows(characterId, useInventoryVersion());
  const [open, setOpen] = useState<{ id: string; name: string } | null>(null);
  const [sold, setSold] = useState<string | null>(null);

  const items = offered(rows, offer);
  const ready = newest && characterId !== undefined && status === 'ready';
  return (
    <>
      {sold ? <p role="status" className="mt-2 text-xs font-mono text-text-muted break-words">Sold: {sold}</p>
        : ready && !open && items.length === 0 ? <p role="status" className="mt-2 text-xs font-mono text-text-muted break-words">{offer.item} is not in the inventory.</p>
          : ready && items.map((item) => (
            <button
              key={item.id} type="button" onClick={() => setOpen(item)}
              className="mt-2 mr-2 px-3 py-1.5 text-xs border border-neon-cyan/50 text-neon-cyan hover:bg-neon-cyan/10 transition-colors font-mono break-words"
            >
              {`Sell ${item.name} ${offer.route === 'direct' ? 'to' : 'through'} ${offer.fixer}…`}
            </button>
          ))}
      {open && characterId && (
        <SellDialog item={open} characterId={characterId} campaignId={campaignId} offer={offer} onClose={() => setOpen(null)} onSold={(r) => { if (r.route !== 'discard') setSold(r.text); }} />
      )}
    </>
  );
}
