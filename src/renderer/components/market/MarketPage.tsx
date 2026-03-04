import { useEffect } from 'react';
import { Heart, Trash2, Shield, ShieldOff } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useInventoryStore } from '@/state/inventoryStore';
import type { Transaction } from '@/state/inventoryStore';
import { CatalogBrowser } from './CatalogBrowser';
import { CartPanel } from './CartPanel';

interface MarketPageProps {
  characterId: string;
}

export function MarketPage({ characterId }: MarketPageProps) {
  const { balance, wishlist, items, transactions, fetchInventory, fetchTransactions, removeFromWishlist, sellItem, setEquipped } = useInventoryStore();

  useEffect(() => {
    fetchInventory(characterId);
  }, [characterId, fetchInventory]);

  async function handleSell(inventoryId: string) {
    await sellItem(characterId, inventoryId);
  }

  async function handleEquip(inventoryId: string, equipped: boolean) {
    await setEquipped(characterId, inventoryId, equipped);
  }

  async function handleRemoveWishlist(wishlistId: string) {
    await removeFromWishlist(characterId, wishlistId);
  }

  return (
    <div className="pt-4 space-y-4">
      {/* Balance banner */}
      <div className="flex items-center justify-between px-1">
        <h3 className="text-sm font-semibold text-text">Night Market</h3>
        {balance !== null && (
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-text-muted">Balance:</span>
            <Badge variant="default" className="font-mono text-neon-cyan bg-neon-cyan/10 border-neon-cyan/30">
              {balance}eb
            </Badge>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left: Catalog + Inventory tabs */}
        <div className="lg:col-span-2">
          <Tabs defaultValue="shop">
            <TabsList>
              <TabsTrigger value="shop">Shop</TabsTrigger>
              <TabsTrigger value="inventory">
                Inventory {items.length > 0 && `(${items.length})`}
              </TabsTrigger>
              <TabsTrigger value="wishlist">
                Wishlist {wishlist.length > 0 && `(${wishlist.length})`}
              </TabsTrigger>
              <TabsTrigger value="ledger">Ledger</TabsTrigger>
            </TabsList>

            <TabsContent value="shop" className="mt-3">
              <CatalogBrowser characterId={characterId} />
            </TabsContent>

            <TabsContent value="inventory" className="mt-3">
              <InventoryPanel items={items} onSell={handleSell} onEquip={handleEquip} />
            </TabsContent>

            <TabsContent value="wishlist" className="mt-3">
              <WishlistPanel wishlist={wishlist} onRemove={handleRemoveWishlist} />
            </TabsContent>

            <TabsContent value="ledger" className="mt-3">
              <LedgerPanel characterId={characterId} transactions={transactions} fetchTransactions={fetchTransactions} />
            </TabsContent>
          </Tabs>
        </div>

        {/* Right: Cart */}
        <div className="lg:col-span-1">
          <CartPanel characterId={characterId} />
        </div>
      </div>
    </div>
  );
}

// ── Inventory sub-panel ────────────────────────────────────────────────────

interface InventoryItem {
  id: string;
  item_name: string;
  item_category: string;
  quantity: number;
  purchase_price: number | null;
  acquired_at: string;
  equipped: 0 | 1;
}

interface InventoryPanelProps {
  items: InventoryItem[];
  onSell: (inventoryId: string) => Promise<void>;
  onEquip: (inventoryId: string, equipped: boolean) => Promise<void>;
}

function InventoryPanel({ items, onSell, onEquip }: InventoryPanelProps) {
  if (items.length === 0) {
    return <p className="text-sm text-text-muted py-4">No items in inventory</p>;
  }

  return (
    <div className="space-y-2">
      {items.map((item) => (
        <Card key={item.id} className={`border-border bg-surface ${item.equipped ? 'border-neon-cyan/40' : ''}`}>
          <CardContent className="p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="text-sm text-text truncate">{item.item_name}</p>
                  {item.equipped === 1 && (
                    <Badge variant="default" className="text-xs font-mono bg-neon-cyan/10 text-neon-cyan border-neon-cyan/30 shrink-0">
                      equipped
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <Badge variant="default" className="text-xs">{item.item_category}</Badge>
                  {item.purchase_price !== null && (
                    <span className="text-xs text-text-muted font-mono">
                      Bought for {item.purchase_price}eb
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className={`h-7 w-7 p-0 ${item.equipped ? 'text-neon-cyan' : 'text-text-muted hover:text-neon-cyan'}`}
                  title={item.equipped ? 'Unequip' : 'Equip'}
                  onClick={() => onEquip(item.id, !item.equipped)}
                >
                  {item.equipped ? <Shield className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-neon-cyan hover:text-neon-cyan/80 text-xs h-7 px-2"
                  onClick={() => onSell(item.id)}
                >
                  Sell ({item.purchase_price ?? 0}eb)
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ── Wishlist sub-panel ─────────────────────────────────────────────────────

interface WishlistItem {
  id: string;
  item_name: string;
  item_key: string;
  item_data: string;
}

interface WishlistPanelProps {
  wishlist: WishlistItem[];
  onRemove: (wishlistId: string) => Promise<void>;
}

function WishlistPanel({ wishlist, onRemove }: WishlistPanelProps) {
  if (wishlist.length === 0) {
    return (
      <div className="text-center py-8 space-y-2">
        <Heart className="w-8 h-8 text-text-muted/30 mx-auto" />
        <p className="text-sm text-text-muted">No wishlist items yet</p>
        <p className="text-xs text-text-muted/60">
          Browse the shop and click the heart icon to save items for later
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {wishlist.map((item) => (
        <Card key={item.id} className="border-border bg-surface">
          <CardContent className="p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex-1 min-w-0">
                <p className="text-sm text-text truncate">{item.item_name}</p>
                <p className="text-xs text-text-muted font-mono truncate">{item.item_key}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0 text-text-muted hover:text-danger"
                onClick={() => onRemove(item.id)}
              >
                <Trash2 className="w-3 h-3" />
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ── Ledger sub-panel ───────────────────────────────────────────────────────

const TYPE_LABELS: Record<string, string> = {
  purchase: 'Purchase',
  sell: 'Sale',
  adjustment: 'Adjustment',
  seed: 'Starting Funds',
};

interface LedgerPanelProps {
  characterId: string;
  transactions: Transaction[];
  fetchTransactions: (characterId: string) => Promise<void>;
}

function LedgerPanel({ characterId, transactions, fetchTransactions }: LedgerPanelProps) {
  useEffect(() => {
    fetchTransactions(characterId);
  }, [characterId, fetchTransactions]);

  if (transactions.length === 0) {
    return <p className="text-sm text-text-muted py-4">No transactions yet</p>;
  }

  return (
    <div className="space-y-2">
      {transactions.map((tx) => (
        <Card key={tx.id} className="border-border bg-surface">
          <CardContent className="p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <Badge variant="default" className="text-xs shrink-0">
                    {TYPE_LABELS[tx.type] ?? tx.type}
                  </Badge>
                  {/* SEC: description is rendered as text node (JSX auto-escaping). Do NOT use dangerouslySetInnerHTML. */}
                  <p className="text-sm text-text truncate">{tx.description}</p>
                </div>
                <p className="text-xs text-text-muted">
                  {new Date(tx.created_at).toLocaleString()} · Balance after: {tx.balance_after.toLocaleString()}eb
                </p>
              </div>
              <span className={`text-sm font-mono font-semibold shrink-0 ${tx.amount >= 0 ? 'text-neon-green' : 'text-danger'}`}>
                {tx.amount >= 0 ? '+' : ''}{tx.amount.toLocaleString()}eb
              </span>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
