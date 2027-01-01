import { signalCharacterChange } from '@/state/characterStore';
import { useState } from 'react';
import { ShoppingCart, Trash2, Minus, Plus } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useCartStore, quantityStep } from '@/state/cartStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useCyberwareLookup } from '@/hooks/useCyberwareLookup';
import { minRooms, roomsText } from '@shared/data/vehicles';
import { VEHICLE_LIMITS } from '@shared/data/catalogGuards';
import { ammoTypeText } from '@shared/data/ammoUnit';
import { hostsOf } from '@shared/data/cyberwareInstall';
import { pairedHint } from './pairedHint';
import { useCannotBuy } from './marketAccess';
import { nightMarketChanged } from '@/lib/nightMarket';
import { checkoutLines } from './marketCatalog';
import { useGmControlledSheet } from '@/components/character/GmControl';

interface CartPanelProps {
  characterId: string;
  /** #619: the Fixer it is bought through. */
  npcId?: string;
  /** #620: bought at the open Night Market. */
  nightMarket?: boolean;
}

export function CartPanel({ characterId, npcId, nightMarket = false }: CartPanelProps) {
  const { items, total, updateQuantity, updateRooms, removeItem, clear } = useCartStore();
  const lookup = useCyberwareLookup();
  const { balance, checkout } = useInventoryStore();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCheckout() {
    if (items.length === 0) return;
    setError(null);
    setChecking(true);
    try {
      await checkout(characterId, checkoutLines(items), nightMarket ? { nightMarket } : { npcId });
      clear();
      signalCharacterChange(); // #608: what the character carries now can add to their rolls
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed');
      if (nightMarket) nightMarketChanged(); // it may have closed
    } finally {
      setChecking(false);
    }
  }

  const gmControlled = useGmControlledSheet(); // #557
  const cannotBuy = useCannotBuy();
  const refused = items.map(cannotBuy).find((r) => r !== undefined);
  const canAfford = balance !== null && balance >= total;

  return (
    <Card className="border-border bg-surface sticky top-0">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <ShoppingCart className="w-4 h-4 text-neon-cyan" />
          Cart
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {items.length === 0 ? (
          <p className="text-xs text-text-muted">Cart is empty</p>
        ) : (
          <div className="space-y-2">
            {items.map((item) => (
              <div key={item.lineKey} className="flex items-center gap-2 text-xs">
                <div className="flex-1 min-w-0">
                  <p className="text-text truncate">{item.name}</p>
                  {item.ammoType !== undefined && (
                    <p className="text-text-muted">{ammoTypeText(item.ammoType)} · {item.unitText}</p>
                  )}
                  <p className="text-text-muted font-mono">{item.cost}eb {item.ammoType !== undefined ? 'per purchase' : 'each'}</p>
                  {item.craft && (
                    <div className="flex items-center gap-1 text-text-muted">
                      <Button variant="ghost" size="sm" className="h-5 w-5 p-0" aria-label={`${item.name}: one room less`} disabled={item.craft.rooms <= (minRooms(item.craft.row) ?? 1)} onClick={() => updateRooms(item.lineKey, item.craft!.rooms - 1)}>
                        <Minus className="w-3 h-3" />
                      </Button>
                      <span>{roomsText(item.craft.rooms)}</span>
                      <Button variant="ghost" size="sm" className="h-5 w-5 p-0" aria-label={`${item.name}: one room more`} disabled={item.craft.rooms >= VEHICLE_LIMITS.rooms.max} onClick={() => updateRooms(item.lineKey, item.craft!.rooms + 1)}>
                        <Plus className="w-3 h-3" />
                      </Button>
                    </div>
                  )}
                  {cannotBuy(item) && <p className="text-warning">Not to be had right now</p>}
                  {item.paired && (
                    <p className="text-text-muted">
                      {pairedHint(hostsOf(lookup, item.name)[0])}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-5 w-5 p-0 text-text-muted"
                    onClick={() => updateQuantity(item.lineKey, item.quantity - quantityStep(item))}
                  >
                    <Minus className="w-3 h-3" />
                  </Button>
                  <span className="w-4 text-center text-text">{item.quantity}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-5 w-5 p-0 text-text-muted"
                    onClick={() => updateQuantity(item.lineKey, item.quantity + quantityStep(item))}
                  >
                    <Plus className="w-3 h-3" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-5 w-5 p-0 text-danger hover:bg-danger/10 hover:text-danger"
                    onClick={() => removeItem(item.lineKey)}
                  >
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="border-t border-border/50 pt-2 space-y-1">
          <div className="flex justify-between text-xs">
            <span className="text-text-muted">Total</span>
            <span className="font-mono text-text">{total}eb</span>
          </div>
          {balance !== null && (
            <div className="flex justify-between text-xs">
              <span className="text-text-muted">Balance</span>
              <span className={`font-mono ${canAfford ? 'text-neon-cyan' : 'text-danger'}`}>
                {balance}eb
              </span>
            </div>
          )}
        </div>

        {refused && <p className="text-xs text-warning">{refused}.</p>}
        {error && (
          <p className="text-xs text-danger">{error}</p>
        )}

        <Button
          size="sm"
          className="w-full"
          disabled={items.length === 0 || !canAfford || checking || gmControlled || refused !== undefined}
          onClick={handleCheckout}
        >
          {checking ? 'Processing...' : `Buy (${total}eb)`}
        </Button>

        {items.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="w-full text-text-muted text-xs"
            onClick={clear}
          >
            Clear cart
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
