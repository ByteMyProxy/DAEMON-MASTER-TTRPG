import { hasRole } from '@shared/rules/roleRanks';
import { useEffect, useMemo, useState } from 'react';
import { Heart, Trash2, ShoppingCart } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { useInventoryStore } from '@/state/inventoryStore';
import type { Transaction } from '@/state/inventoryStore';
import { useCartStore } from '@/state/cartStore';
import { CatalogBrowser } from './CatalogBrowser';
import { CartPanel } from './CartPanel';
import { wishlistCartLine, type CatalogEntry } from './marketCatalog';
import { MarketRuleContext, TradeContext, atNightMarket, fixerText, onTheStreet, useMarketAccess } from './marketAccess';
import { NightMarketShelves } from './NightMarketShelves';
import { TradeDialog } from './TradeDialog';
import { useMarketDoor } from '@/lib/nightMarket';
import { stockOf } from '@shared/rules/nightMarket';
import type { CyberpunkCharacter } from '@shared/types/character';

interface MarketPageProps {
  character: CyberpunkCharacter;
  campaignId?: string;
  characterId: string;
  initialCategory?: string;
  initialSearch?: string;
  /** "Buy more" from a Cyberware tab foundation: pre-selects that foundation's options. */
  initialFoundation?: string;
}

export function MarketPage({ character, campaignId, characterId, initialCategory, initialSearch, initialFoundation }: MarketPageProps) {
  const { balance, wishlist, transactions, fetchInventory, fetchTransactions, removeFromWishlist } = useInventoryStore();
  const [tab, setTab] = useState<'shop' | 'wishlist' | 'ledger'>('shop');

  const { fixers, fixer, access, choose } = useMarketAccess(character, campaignId);
  // #620: while a Night Market is open the player goes to either of the two
  const door = useMarketDoor(campaignId);
  const market = door?.market ?? null;
  const [atNight, setAtNight] = useState<string | null>(null); // the id of the market the player went to, '' when there was none
  // Another market is another place to go to
  useEffect(() => { if (market) setAtNight((at) => (at === '' || at === market.id ? market.id : null)); }, [market]);
  const night = market !== null && atNight === market.id;
  const noMarket = door !== null && market === null && atNight !== null;
  const stock = useMemo(() => (market ? stockOf(market) : new Set<string>()), [market]);
  const rule = useMemo(() => (night ? atNightMarket(stock) : onTheStreet(access)), [night, stock, access]);

  const [trade, setTrade] = useState<{ market: string; entry: CatalogEntry } | null>(null); // #122
  const tradeFor = night && trade?.market === market.id ? trade.entry : null;
  const openTrade = useMemo(() => (night ? (entry: CatalogEntry) => setTrade({ market: market.id, entry }) : null), [night, market?.id]);

  useEffect(() => {
    fetchInventory(characterId);
  }, [characterId, fetchInventory]);

  async function handleRemoveWishlist(wishlistId: string) {
    await removeFromWishlist(characterId, wishlistId);
  }

  return (
    <MarketRuleContext.Provider value={rule}>
    <TradeContext.Provider value={openTrade}>
    <div className="pt-4 space-y-4">
      {/* Balance banner */}
      <div className="flex items-center justify-between px-1">
        <span
          className="text-[10px] font-semibold tracking-[0.22em] uppercase text-[#00f0ff]"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          {night || noMarket ? 'Night Market' : 'Street Market'}
        </span>
        {balance !== null && (
          <span
            className="text-sm font-bold tabular-nums text-[#ffb627]"
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            {balance.toLocaleString()}
            <span
              className="text-xs ml-1 text-[#ffb627]/70"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              eb
            </span>
          </span>
        )}
      </div>

      {campaignId !== undefined && (
        <div className="flex gap-2 px-1" role="group" aria-label="Where to buy">
          <Button size="sm" variant={night || noMarket ? 'outline' : 'default'} aria-pressed={!night && !noMarket} onClick={() => setAtNight(null)}>Street Market</Button>
          <Button size="sm" variant={night || noMarket ? 'default' : 'outline'} aria-pressed={night || noMarket} onClick={() => setAtNight(market?.id ?? '')}>Night Market</Button>
        </div>
      )}
      {night && <NightMarketShelves market={market} />}
      {market && tradeFor && campaignId !== undefined && (
        <TradeDialog
          key={`${market.id}|${tradeFor.lineKey}`} want={{ key: tradeFor.itemKey, name: tradeFor.name, cost: tradeFor.cost, ...(tradeFor.ammoType === undefined ? {} : { ammo_type: tradeFor.ammoType }), ...(tradeFor.quality === undefined ? {} : { quality: tradeFor.quality }) }}
          host={market.host} campaignId={campaignId} characterId={characterId} onClose={() => setTrade(null)}
        />
      )}
      {noMarket && (
        <div className="border border-border bg-surface p-4 space-y-2 text-sm text-text-muted">
          <p className="text-text">No Night Market tonight.</p>
          <p>They spring up without warning and are gone within hours. Ask a Fixer in the GM chat, or ask around. A friendly Fixer, an invitation or the password gets you in. What is on your wishlist is more likely to turn up there.</p>
        </div>
      )}

      {/* #619: without a Fixer the street has items up to Premium only (Core PDF p.386) */}
      {!night && !noMarket && <div className="flex flex-wrap items-center gap-2 px-1 text-xs text-text-muted">
        {fixers.length > 0 && (
          <label className="flex items-center gap-2">
            Buying through
            <select
              value={fixer?.id ?? ''}
              onChange={(e) => choose(e.target.value)}
              className="h-9 w-auto bg-surface border border-border px-2 py-1 pr-8 text-xs text-text"
            >
              <option value="">{hasRole(character, 'Fixer') ? 'Your own contacts' : 'Nobody'}</option>
              {fixers.map((n) => <option key={n.id} value={n.id}>{fixerText(n)}</option>)}
            </select>
          </label>
        )}
        <span>Items up to {access.limit.replace('_', ' ')}. {access.limit !== 'super_luxury' && `${access.beyond}.`}</span>
      </div>}

      {!noMarket && <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left: Catalog + Inventory tabs */}
        <div className="lg:col-span-2">
          <Tabs value={tab} onValueChange={(v) => { if (v === 'shop' || v === 'wishlist' || v === 'ledger') setTab(v); }}>
            <TabsList className="rounded-none bg-[#0a0e14] border border-[#1a2a3a] h-auto p-0 gap-0">
              {(['shop', 'wishlist', 'ledger'] as const).map((tab) => (
                <TabsTrigger
                  key={tab}
                  value={tab}
                  className="rounded-none text-[10px] font-semibold tracking-[0.18em] uppercase px-4 py-2 text-[#3a6a80] data-[state=active]:bg-[#00f0ff]/8 data-[state=active]:text-[#00f0ff] data-[state=active]:border-[#1a2a3a] data-[state=active]:shadow-none border-r border-[#1a2a3a] last:border-r-0"
                  style={{ fontFamily: "'Rajdhani', sans-serif" }}
                >
                  {tab === 'wishlist' && wishlist.length > 0
                    ? `Wishlist (${wishlist.length})`
                    : tab.charAt(0).toUpperCase() + tab.slice(1)}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="shop" className="mt-3">
              <CatalogBrowser characterId={characterId} initialCategory={initialCategory} initialSearch={initialSearch} initialFoundation={initialFoundation} only={night ? stock : undefined} />
            </TabsContent>

            <TabsContent value="wishlist" className="mt-3">
              <WishlistPanel wishlist={wishlist} onRemove={handleRemoveWishlist} onChooseType={() => setTab('shop')} />
            </TabsContent>

            <TabsContent value="ledger" className="mt-3">
              <LedgerPanel characterId={characterId} transactions={transactions} fetchTransactions={fetchTransactions} />
            </TabsContent>
          </Tabs>
        </div>

        {/* Right: Cart */}
        <div className="lg:col-span-1">
          <CartPanel characterId={characterId} npcId={fixer?.id} nightMarket={night} />
        </div>
      </div>}
    </div>
    </TradeContext.Provider>
    </MarketRuleContext.Provider>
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
  /** #474 A1: an ammo row with 0 or 2+ purchasable types is bought from the Market catalog, where the type is chosen. */
  onChooseType: () => void;
}

function WishlistPanel({ wishlist, onRemove, onChooseType }: WishlistPanelProps) {
  const addToCart = useCartStore((s) => s.addItem);

  if (wishlist.length === 0) {
    return (
      <div className="flex flex-col items-center py-8 gap-2">
        <Heart className="w-6 h-6 text-[#1a3a4a]" />
        <p
          className="text-[10px] tracking-[0.16em] uppercase text-[#2a4a5a]"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          No wishlist items yet
        </p>
        <p
          className="text-[10px] text-[#1a3a4a] text-center max-w-[220px]"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          Browse the shop and click the heart icon to save items for later
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {wishlist.map((item) => (
        <div
          key={item.id}
          className="flex items-center gap-2 px-3 py-2 border border-[#1a2a3a] bg-[#0a0e14]"
        >
          <div className="flex-1 min-w-0">
            <p
              className="text-[11px] text-[#a8c4d4] truncate"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {item.item_name}
            </p>
            <p
              className="text-[9px] text-[#3a5a6a] truncate"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {item.item_key}
            </p>
          </div>
          {(() => {
            const cart = wishlistCartLine(item);
            if ('refused' in cart) return <span className="max-w-[200px] text-[9px] text-warning">{cart.refused}</span>;
            return 'chooseType' in cart ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[9px] text-[#3a5a6a] hover:text-[#00f0ff] hover:bg-[#00f0ff]/10"
                onClick={onChooseType}
              >
                Choose type in the Market
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 text-[#3a5a6a] hover:text-[#00f0ff] hover:bg-[#00f0ff]/10"
                title="Add to cart"
                onClick={() => addToCart(cart.line)}
              >
                <ShoppingCart className="w-3 h-3" />
              </Button>
            );
          })()}
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0 text-[#3a5a6a] hover:text-[#f03a47] hover:bg-[#f03a47]/10"
            title="Remove from wishlist"
            onClick={() => onRemove(item.id)}
          >
            <Trash2 className="w-3 h-3" />
          </Button>
        </div>
      ))}
    </div>
  );
}

// ── Ledger sub-panel ───────────────────────────────────────────────────────

const TYPE_COLOR: Record<string, string> = {
  purchase: 'text-[#f03a47] border-[#f03a47]/30 bg-[#f03a47]/8',
  sell:     'text-[#00f0ff] border-[#00f0ff]/30 bg-[#00f0ff]/8',
  adjustment: 'text-[#ffb627] border-[#ffb627]/30 bg-[#ffb627]/8',
  seed:     'text-[#5ba4d8] border-[#5ba4d8]/30 bg-[#5ba4d8]/8',
  barter:   'text-[#5ba4d8] border-[#5ba4d8]/30 bg-[#5ba4d8]/8',
  income:   'text-[#00f0ff] border-[#00f0ff]/30 bg-[#00f0ff]/8',
};

const TYPE_LABELS: Record<string, string> = {
  purchase: 'Buy',
  sell: 'Sell',
  adjustment: 'Adj',
  seed: 'Seed',
  income: 'Pay',
  barter: 'Barter',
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
    return (
      <p
        className="text-[10px] tracking-[0.16em] uppercase text-[#2a4a5a] py-4"
        style={{ fontFamily: "'Rajdhani', sans-serif" }}
      >
        No transactions yet
      </p>
    );
  }

  return (
    <div className="space-y-1.5">
      {transactions.map((tx) => (
        <div
          key={tx.id}
          className="flex items-start gap-3 px-3 py-2 border border-[#1a2a3a] bg-[#0a0e14]"
        >
          {/* Type badge */}
          <span
            className={`text-[9px] font-semibold tracking-[0.14em] uppercase px-1.5 py-0.5 border shrink-0 mt-0.5 ${TYPE_COLOR[tx.type] ?? 'text-[#5a8a9a] border-[#1a2a3a] bg-transparent'}`}
            style={{ fontFamily: "'Rajdhani', sans-serif" }}
          >
            {TYPE_LABELS[tx.type] ?? tx.type}
          </span>

          {/* Description + timestamp */}
          <div className="flex-1 min-w-0 space-y-0.5">
            {/* SEC: description rendered as text node (JSX auto-escaping). Do NOT use dangerouslySetInnerHTML. */}
            <p
              className="text-[11px] text-[#a8c4d4] truncate"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {tx.description}
            </p>
            <p
              className="text-[9px] text-[#3a5a6a]"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              {new Date(tx.created_at).toLocaleString()} · after: {tx.balance_after.toLocaleString()}eb
            </p>
          </div>

          {/* Amount */}
          <span
            className={`text-[11px] font-bold tabular-nums shrink-0 ${tx.amount >= 0 ? 'text-[#00e676]' : 'text-[#f03a47]'}`}
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            {tx.amount >= 0 ? '+' : ''}{tx.amount.toLocaleString()}eb
          </span>
        </div>
      ))}
    </div>
  );
}
