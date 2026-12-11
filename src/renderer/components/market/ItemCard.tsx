import { ShoppingCart, Heart, ExternalLink } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useCartStore } from '@/state/cartStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';

interface ItemCardProps {
  itemKey: string;
  name: string;
  cost: number;
  category: string;
  availability?: string;
  covers?: ('head' | 'body')[];
  is_set?: boolean;
  characterId: string;
}

function armorSlotLabel(covers: ('head' | 'body')[], is_set?: boolean): string {
  if (is_set) return 'Set';
  if (covers.length === 1) return covers[0] === 'head' ? 'Head' : 'Body';
  return 'Head or Body';
}

export function ItemCard({ itemKey, name, cost, category, availability, covers, is_set, characterId }: ItemCardProps) {
  const { wishlist, addToWishlist, removeFromWishlist } = useInventoryStore();
  const openWindow = useWindowManagerStore((s) => s.openWindow)

  const wishlistEntry = wishlist.find((w) => w.item_key === itemKey);
  const isWishlisted = !!wishlistEntry;

  function handleAddToCart() {
    useCartStore.getState().addItem({ itemKey, lineKey: itemKey, name, cost, category });
  }

  async function handleToggleWishlist() {
    if (isWishlisted && wishlistEntry) {
      await removeFromWishlist(characterId, wishlistEntry.id);
    } else {
      await addToWishlist(characterId, itemKey);
    }
  }

  return (
    <Card className="border-border bg-surface hover:border-neon-cyan/30 transition-colors">
      <CardContent className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-text truncate">{name}</p>
            <div className="flex items-center gap-1 mt-1">
              <Badge variant="default" className="text-xs">{category}</Badge>
              {covers && covers.length > 0 && (
                <Badge variant="outline" className="text-xs">{armorSlotLabel(covers, is_set)}</Badge>
              )}
              {availability && (
                <span className="text-xs text-text-muted">{availability}</span>
              )}
            </div>
          </div>
          <div className="flex flex-col items-end gap-1 shrink-0">
            <span className="text-sm font-mono text-neon-cyan">{cost}eb</span>
            <div className="flex gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleToggleWishlist}
                className={`h-6 w-6 p-0 ${isWishlisted ? 'text-neon-magenta' : 'text-text-muted hover:text-neon-magenta'}`}
                title={isWishlisted ? 'Remove from wishlist' : 'Add to wishlist'}
              >
                <Heart className="w-3 h-3" fill={isWishlisted ? 'currentColor' : 'none'} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleAddToCart}
                className="h-6 w-6 p-0 text-text-muted hover:text-neon-cyan"
                title="Add to cart"
              >
                <ShoppingCart className="w-3 h-3" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openWindow('sourcebookCatalog', { itemKey, itemName: name })}
                className="h-6 w-6 p-0 text-text-muted hover:text-neon-cyan"
                title="Open in window"
              >
                <ExternalLink className="w-3 h-3" />
              </Button>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
