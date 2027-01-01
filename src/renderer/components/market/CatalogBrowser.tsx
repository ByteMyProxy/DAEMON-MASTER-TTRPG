import { sideShort, sideSuffix } from '@shared/data/cyberwareMounts';
import { useState, useContext, useEffect, useMemo, useRef } from 'react';
import { Heart, ExternalLink, Search, ShoppingCart } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useInventoryStore } from '@/state/inventoryStore';
import { useCartStore } from '@/state/cartStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useCyberwareLookup } from '@/hooks/useCyberwareLookup';
import { FOUNDATION_SLOTS } from '@shared/utils/cyberware';
import { readCyberware, foundationSlotSummary, fitsFoundation, type CyberwareLookup } from '@shared/data/cyberwareInstall';
import { qualityName } from '@shared/data/weaponQuality';
import { roomsText } from '@shared/data/vehicles';
import { ammoTypeText } from '@shared/data/ammoUnit';
import { prereqLabel } from '@shared/data/cyberwarePrereqs';
import { armorSections } from './armorSections';
import { initialFoundationStep } from './initialFoundation';
import { TradeContext, useCannotBuy } from './marketAccess';
import { canAddPair } from './pairedAdd';
import { ownsGlasses } from '@/lib/wornHosts';
import { PURCHASEABLE_CATEGORIES, ammoWeapons, buildCatalogEntries, fitsWeapon, ownedCopies, ownedLimit, snapshotCategories, type CatalogEntry } from './marketCatalog';
import { useCatalogStore } from '@/state/catalogStore';
import { catalogAvailability } from '@/components/catalog/catalogAvailability';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';

/* ── Interfaces ─────────────────────────────────────────────────────────────── */

interface CatalogBrowserProps {
  characterId: string;
  initialCategory?: string;
  initialSearch?: string;
  /** "Buy more" hint from the Cyberware tab; applied once per distinct value (#288). */
  initialFoundation?: string;
  /** #620: only these items are shown (the shelves of a Night Market). */
  only?: ReadonlySet<string>;
}

/* ── Constants ──────────────────────────────────────────────────────────────── */

const SIDEBAR_LABELS: Record<string, string> = {
  all: 'ALL',
  weapons: 'WEAPONS',
  armor: 'ARMOR',
  gear: 'GEAR',
  cyberware: 'CYBERWARE',
  programs: 'PROGRAMS',
  fashion: 'FASHION',
  'weapon-attachments': 'ATTACHMENTS',
  ammunition: 'AMMO',
  vehicles: 'VEHICLES',
};

/** Per-item affordability helper (mirrors getAffordabilityVariant in compliance.ts) */
function affordVariant(cost: number, remaining: number | null): 'default' | 'warning' | 'danger' {
  if (remaining === null) return 'default';
  if (cost > remaining) return 'danger';
  if (cost >= remaining * 0.75) return 'warning';
  return 'default';
}

/* ── Sub-components ─────────────────────────────────────────────────────────── */

/** Sidebar category button — adapted from StepCyberware.tsx CategoryButton */
function CategoryButton({ label, count, isSelected, onClick }: {
  label: string; count?: number; isSelected: boolean; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center justify-between gap-1 px-2 py-1.5 text-xs
        border transition-colors text-left rounded-none
        ${isSelected
          ? 'border-neon-cyan bg-neon-cyan/10 text-neon-cyan'
          : 'border-border/60 bg-surface/80 text-text-muted hover:border-neon-cyan/40 hover:text-text'
        }`}
    >
      <span className="truncate font-mono tracking-wide">{label}</span>
      {count !== undefined && (
        <span className={`text-[10px] font-mono shrink-0 ${isSelected ? 'text-neon-cyan/70' : 'text-text-muted/60'}`}>
          {count}
        </span>
      )}
    </button>
  );
}

/** Cyberware foundation sub-item in sidebar */
function FoundationSubItem({ name, usedSlots, totalSlots, isOwned, isSelected, onClick }: {
  name: string; usedSlots: number; totalSlots: number;
  isOwned: boolean; isSelected: boolean; onClick: () => void;
}) {
  const slotColor = usedSlots >= totalSlots
    ? 'text-danger'
    : usedSlots >= totalSlots * 0.75
      ? 'text-warning'
      : 'text-neon-cyan/70';
  return (
    <button
      onClick={onClick}
      className={`w-full flex items-center justify-between gap-1 pl-5 pr-2 py-1 text-[10px]
        border-l border-b border-r transition-colors text-left rounded-none
        ${isSelected
          ? 'border-neon-cyan/40 bg-neon-cyan/5 text-neon-cyan'
          : 'border-border/40 bg-surface/60 text-text-muted hover:border-neon-cyan/20 hover:text-text'
        }`}
    >
      <span className="truncate font-mono">▸ {name}</span>
      {isOwned ? (
        <span className={`text-[9px] font-mono shrink-0 tabular-nums ${slotColor}`}>
          {usedSlots}/{totalSlots}
        </span>
      ) : (
        <span className="text-[9px] font-mono shrink-0 text-text-muted/50">—</span>
      )}
    </button>
  );
}

/** Column header strip for the labeled-row layout */
function ColumnHeader({ statLabel }: { statLabel: string }) {
  return (
    <div className="grid grid-cols-[1fr_4rem_5rem_8rem] gap-2 px-2 py-1
         text-[10px] text-text-muted uppercase tracking-wider border-b border-border">
      <span>Name</span>
      <span className="text-right">{statLabel}</span>
      <span className="text-right">Cost</span>
      <span />
    </div>
  );
}

const VENUE_COLOR: Record<string, string> = {
  mall:     'text-neon-green border-neon-green/50',
  clinic:   'text-warning border-warning/50',
  hospital: 'text-danger border-danger/50',
};

/** One item row with click-to-expand detail panel */
function CatalogRow({ entry, characterId, statLabel, remaining, isExpanded, onToggle, lookup }: {
  entry: CatalogEntry;
  characterId: string;
  /** #477: derived cyberware prerequisites for the Requires line (never the raw `requires` text). */
  lookup: CyberwareLookup;
  statLabel: string;
  remaining: number | null;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const { wishlist, addToWishlist, removeFromWishlist, items: inventoryItems } = useInventoryStore();
  const openWindow = useWindowManagerStore((s) => s.openWindow);
  const cwRules = isExpanded && entry.category === 'cyberware' ? lookup(entry.name) : undefined;
  const requiresLabel = cwRules ? prereqLabel(cwRules) : '';

  const wishlistEntry = wishlist.find((w) => w.item_key === entry.itemKey);
  const isWishlisted = !!wishlistEntry;

  // A4: respect max_per_character for paired items (e.g. Cybereye max=2).
  // Only items with an explicit limit become INSTALLED; others always allow CART.
  const ownedCount = ownedCopies(inventoryItems, entry.itemKey);
  const limit = ownedLimit(entry, inventoryItems, lookup);
  const isOwned = limit !== undefined && ownedCount >= limit;

  // Paired cyberware (one per eye/leg) is sold as a two-copy pair at the per-copy price (#288).
  // #609 (Core PDF p.355): in glasses one copy is a pair, so whoever has some buys single ones.
  const pairedEntry = entry.category === 'cyberware' && entry.paired === true;
  const single = pairedEntry && fitsFoundation(lookup, entry.name, 'Cybereye') && ownsGlasses(inventoryItems);
  const isPaired = pairedEntry && !single;
  // A pair is two copies: never offer it when only one more copy fits under the limit.
  const pairBlocked = isPaired && !isOwned && !canAddPair(ownedCount, limit);

  const cannotBuy = useCannotBuy();
  const beyond = entry.refused ?? cannotBuy(entry); // #587, #619
  const trade = useContext(TradeContext); // #122
  const variant = isOwned ? 'default' : affordVariant(entry.cost, remaining);

  function handleAddToCart(e: React.MouseEvent) {
    e.stopPropagation();
    useCartStore.getState().addItem({
      itemKey: entry.itemKey, lineKey: entry.lineKey, name: qualityName(entry.name, entry.quality), cost: entry.cost, category: entry.category,
      ...(entry.availability !== undefined && { availability: entry.availability }),
      ...(isPaired && { paired: true }),
      ...(entry.quality !== undefined && { quality: entry.quality }),
      ...(entry.craft !== undefined && { craft: entry.craft }),
      ...(entry.ammoType !== undefined && { ammoType: entry.ammoType, unitText: entry.unitText }),
    });
  }

  async function handleToggleWishlist(e: React.MouseEvent) {
    e.stopPropagation();
    if (isWishlisted && wishlistEntry) {
      await removeFromWishlist(characterId, wishlistEntry.id);
    } else {
      await addToWishlist(characterId, entry.itemKey);
    }
  }

  function handleOpenWindow(e: React.MouseEvent) {
    e.stopPropagation();
    openWindow('sourcebookCatalog', { itemKey: entry.itemKey, itemName: entry.name });
  }

  let statValue = '—';
  if (statLabel === 'Damage' && entry.damage) statValue = entry.damage;
  else if (statLabel === 'SP' && entry.sp !== undefined) statValue = String(entry.sp);
  else if (statLabel === 'HP' && entry.hp !== undefined) statValue = String(entry.hp);
  else if (statLabel === 'HL' && entry.humanity_loss) statValue = entry.humanity_loss;
  else if (statLabel === 'Type' && entry.ammoType) statValue = ammoTypeText(entry.ammoType);
  else if (statLabel === 'SDP' && entry.sdp !== undefined) statValue = String(entry.sdp);
  else if (statLabel === 'Slots' && entry.slot_cost !== undefined) statValue = String(entry.slot_cost);

  return (
    <div className={`border-b border-border last:border-b-0 ${isExpanded ? 'bg-neon-cyan/5' : 'bg-surface hover:bg-surface/80'}`}>
      {/* Collapsed row — click anywhere to expand */}
      <div
        className="grid grid-cols-[1fr_4rem_5rem_8rem] gap-2 items-center px-2 py-2 cursor-pointer"
        onClick={onToggle}
      >
        <span className={`font-medium truncate text-xs ${beyond ? 'text-text-muted/60' : isExpanded ? 'text-neon-cyan' : 'text-text'}`}>{qualityName(entry.name, entry.quality)}</span>
        <span className="text-right text-danger font-mono text-[10px]">{statValue}</span>
        <span className="text-right font-mono text-neon-cyan text-[11px]">
          {entry.cost}eb
          {isPaired && <span className="block text-[9px] text-text-muted">per copy</span>}
          {(entry.craft || entry.refused) && <span className="block text-[9px] text-text-muted">{entry.craft ? `for ${roomsText(entry.craft.rooms)}` : 'per room'}</span>}
          {entry.unitText && <span className="block text-[9px] text-text-muted">{entry.unitText}</span>}
        </span>
        <div className="flex gap-1 items-center shrink-0">
          <Button
            variant="ghost"
            size="sm"
            disabled={entry.quality !== undefined}
            onClick={handleToggleWishlist}
            className={`h-6 w-6 p-0 ${entry.quality !== undefined ? 'invisible' : isWishlisted ? 'text-neon-magenta' : 'text-text-muted hover:text-neon-magenta'}`}
            title={isWishlisted ? 'Remove from wishlist' : 'Add to wishlist'}
          >
            <Heart className="w-3 h-3" fill={isWishlisted ? 'currentColor' : 'none'} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleOpenWindow}
            className="h-6 w-6 p-0 text-text-muted hover:text-neon-cyan"
            title="Open in window"
          >
            <ExternalLink className="w-3 h-3" />
          </Button>
          {isOwned ? (
            <Button
              variant="outline"
              size="sm"
              disabled
              className="h-6 px-2 text-[10px] font-mono text-text-muted border-border/40 cursor-default"
              onClick={(e) => e.stopPropagation()}
            >
              INSTALLED
            </Button>
          ) : beyond || pairBlocked ? (
            // Disabled buttons ignore pointer events, so the tooltip sits on a wrapper.
            <span title={beyond ?? `A pair would exceed the limit of ${limit} per character`} onClick={(e) => e.stopPropagation()}>
              <Button
                variant="outline"
                size="sm"
                disabled
                className="h-6 px-2 text-[10px] font-mono text-text-muted border-border/40 cursor-default"
              >
                {beyond ? 'Not for sale' : 'Add pair (2)'}
              </Button>
            </span>
          ) : (
            <Button
              variant={variant === 'default' ? 'ghost' : 'outline'}
              size="sm"
              onClick={handleAddToCart}
              className={`h-6 px-2 text-[10px] font-mono
                ${variant === 'warning' ? 'border-warning text-warning hover:border-warning hover:text-warning' : ''}
                ${variant === 'danger' ? 'border-danger text-danger hover:border-danger hover:text-danger' : ''}
                ${variant === 'default' ? 'text-text-muted hover:text-neon-cyan' : ''}
              `}
              title={isPaired ? 'Add a pair (one per side) to cart' : single ? 'Add one to cart: enough for glasses, your own eyes need two' : 'Add to cart'}
            >
              {isPaired ? 'Add pair (2)' : (
                <>
                  <ShoppingCart className="w-3 h-3 mr-1" />
                  CART
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      {/* Expanded detail panel */}
      {isExpanded && (
        <div className="px-3 pb-3 pt-1 space-y-1.5 border-t border-neon-cyan/20">
          <div className="flex flex-wrap items-center gap-2 text-[10px]">
            {entry.category && (
              <span className="text-text-muted font-mono">{entry.category}</span>
            )}
            {entry.install && (
              <span className={`border px-1.5 py-0.5 rounded-sm text-[9px] font-semibold uppercase tracking-wider ${(Object.prototype.hasOwnProperty.call(VENUE_COLOR, entry.install) ? VENUE_COLOR[entry.install] : undefined) ?? 'text-text-muted border-border'}`}>
                {entry.install}
              </span>
            )}
            {entry.damage && statLabel !== 'Damage' && (
              <span className="text-text-muted">DMG: <span className="text-danger font-mono">{entry.damage}</span></span>
            )}
            {entry.rof !== undefined && (
              <span className="text-text-muted">ROF: <span className="text-text font-mono">{entry.rof}</span></span>
            )}
            {entry.sp !== undefined && statLabel !== 'SP' && (
              <span className="text-text-muted">SP: <span className="text-text font-mono">{entry.sp}</span></span>
            )}
            {entry.hp !== undefined && statLabel !== 'HP' && (
              <span className="text-text-muted">HP: <span className="text-text font-mono">{entry.hp}</span></span>
            )}
            {entry.humanity_loss && statLabel !== 'HL' && (
              <span className="text-text-muted">HL: <span className="text-danger font-mono">{entry.humanity_loss}</span></span>
            )}
            {entry.sdp !== undefined && statLabel !== 'SDP' && (
              <span className="text-text-muted">SDP: <span className="text-text font-mono">{entry.sdp}</span></span>
            )}
            {entry.vehicle?.map((v) => <span key={v} className="text-text-muted">{v}</span>)}
            {entry.availability && (
              <span className="text-text-muted/70">{entry.availability.replaceAll('_', ' ')}</span>
            )}
          </div>
          {entry.craft && <p className="text-[10px] text-text-muted">Built from rooms at {Number(entry.craft.row.cost)}eb each, at least {roomsText(entry.craft.rooms)}. Choose the number in the cart.</p>}
          {beyond && <p className="text-[10px] text-warning">{beyond}.</p>}
          {requiresLabel && (
            <p className="text-[10px] text-text-muted">
              Requires: <span className="text-neon-cyan">{requiresLabel}</span>
            </p>
          )}
          {entry.quality && <p className="text-[10px] text-text-muted">{QUALITY_NOTES[entry.quality]}</p>}
          {entry.description && (
            <p className="text-[10px] text-text-muted/80 leading-relaxed">{entry.description}</p>
          )}
          {entry.rules?.map((r) => <p key={r} className="text-[10px] text-text-muted leading-relaxed">{r}</p>)}
          {trade && !beyond && !isOwned && (
            <Button variant="outline" size="sm" className="h-7 px-2 text-[10px]" onClick={() => trade(entry)}>Offer trade…</Button>
          )}
        </div>
      )}
    </div>
  );
}

/** #607 (Core Rulebook PDF p.343, in our own words) */
const QUALITY_NOTES = { poor: 'Jams on a natural 1 on the attack; clearing it takes an Action.', excellent: '+1 to attacks with it.' } as const;

/** The choice of the ammunition filter that is no weapon's name. */
const EVERY_WEAPON = ' every';

/* ── Main component ─────────────────────────────────────────────────────────── */

export function CatalogBrowser({ characterId, initialCategory, initialSearch, initialFoundation, only }: CatalogBrowserProps) {
  // #254: the market reads the shared, validated catalog snapshot; snapshotVersion changes on every applied load.
  const catalogStatus = useCatalogStore((st) => st.status);
  const snapshotVersion = useCatalogStore((st) => st.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- snapshotVersion is the snapshot's identity
  const everything = useMemo(() => buildCatalogEntries(snapshotCategories()), [snapshotVersion]);
  const catalog = useMemo(() => (only ? everything.filter((e) => only.has(e.itemKey)) : everything), [everything, only]);
  const availability = catalogAvailability(catalogStatus, snapshotVersion, everything);
  const [search, setSearch] = useState(initialSearch ?? '');
  const [selectedCategory, setSelectedCategory] = useState<string>(initialCategory ?? 'all');
  const [cyberwareExpanded, setCyberwareExpanded] = useState(initialCategory === 'cyberware');
  const [selectedFoundation, setSelectedFoundation] = useState<string | null>(null);
  const [installFilter, setInstallFilter] = useState<'all' | 'mall' | 'clinic' | 'hospital'>('all');
  const [selectedBorgware, setSelectedBorgware] = useState(false);
  const [expandedItemKey, setExpandedItemKey] = useState<string | null>(null);
  const [ammoFor, setAmmoFor] = useState(EVERY_WEAPON); // #597

  const { balance, items: inventoryItems } = useInventoryStore();
  const cartTotal = useCartStore((s) => s.total);
  const lookup = useCyberwareLookup();
  // Last applied "Buy more" foundation hint: each distinct value is applied once, so a catalog
  // refresh (new lookup) never overrides the player's own foundation choice.
  const appliedFoundation = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (initialCategory) {
      setSelectedCategory(initialCategory);
      if (initialCategory === 'cyberware') setCyberwareExpanded(true);
    }
  }, [initialCategory]);

  useEffect(() => {
    const step = initialFoundationStep(initialFoundation, appliedFoundation.current, lookup);
    appliedFoundation.current = step.nextApplied;
    if (step.apply && step.foundation !== undefined) {
      setSelectedCategory('cyberware');
      setCyberwareExpanded(true);
      setSelectedBorgware(false);
      setSelectedFoundation(step.foundation);
    }
  }, [initialFoundation, lookup]);

  useEffect(() => {
    if (initialSearch !== undefined) setSearch(initialSearch);
  }, [initialSearch]);

  // Install state of the owned cyberware, shared with the Cyberware tab (#288)
  const cyberwareStates = useMemo(() =>
    readCyberware(
      inventoryItems.map((i) => ({ ...i, slot: i.slot ?? null })),
      lookup,
    ),
    [inventoryItems, lookup]
  );

  // Distinct foundation names from catalog — restricted to FOUNDATION_SLOTS keys to
  // exclude borgware items that happen to have foundational:true in the data
  const foundations = useMemo(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const e of catalog) {
      if (e.category === 'cyberware' && e.foundational && Object.prototype.hasOwnProperty.call(FOUNDATION_SLOTS, e.name) && !seen.has(e.name)) {
        seen.add(e.name);
        result.push(e.name);
      }
    }
    return result;
  }, [catalog]);

  // Category item counts for sidebar badges
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of catalog) {
      counts[e.category] = (counts[e.category] ?? 0) + 1;
    }
    return counts;
  }, [catalog]);

  // #597: the owned weapons to buy ammunition for; a choice counts only while that weapon is owned
  // eslint-disable-next-line react-hooks/exhaustive-deps -- snapshotVersion is the snapshot's identity
  const weapons = useMemo(() => ammoWeapons(inventoryItems, lookup), [inventoryItems, lookup, snapshotVersion]);
  const loading = selectedCategory === 'ammunition' ? weapons.find((w) => w.name === ammoFor) : undefined;

  // Filtered items for right panel (non-foundation mode)
  const filtered = useMemo(() => {
    return catalog.filter((e) => {
      if (selectedCategory !== 'all' && e.category !== selectedCategory) return false;
      if (loading && !fitsWeapon(e, loading.feed)) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return e.name.toLowerCase().includes(q) || e.category.includes(q);
      }
      return true;
    });
  }, [catalog, selectedCategory, search, loading]);

  // Foundation detail panel items (Phase 4)
  const foundationItems = useMemo(() => {
    if (!selectedFoundation) return [];
    return catalog.filter((e) =>
      e.category === 'cyberware'
      && fitsFoundation(lookup, e.name, selectedFoundation)
      && (installFilter === 'all' || e.install === installFilter)
      && (search.trim() === '' || e.name.toLowerCase().includes(search.toLowerCase()))
    );
  }, [catalog, selectedFoundation, installFilter, search, lookup]);

  const armorBySection = useMemo(() => armorSections(filtered), [filtered]);

  // Effective balance after existing cart (affordability)
  const remaining = balance !== null ? balance - cartTotal : null;

  // Stat label for column header
  const statLabel = selectedCategory === 'weapons' ? 'Damage'
    : selectedCategory === 'armor' ? 'SP'
    : selectedCategory === 'cyberware' ? 'HL'
    : selectedCategory === 'ammunition' ? 'Type'
    : selectedCategory === 'weapon-attachments' ? 'Slots'
    : selectedCategory === 'vehicles' ? 'SDP'
    : '—';

  // Category change handler (A1: reset selectedFoundation)
  function handleCategoryChange(cat: string) {
    setSelectedCategory(cat);
    setSelectedFoundation(null);
    setSelectedBorgware(false);
    setInstallFilter('all');
    if (cat === 'cyberware') {
      setCyberwareExpanded(true);
    } else {
      setCyberwareExpanded(false);
    }
  }

  // Foundation selection handler
  function handleFoundationSelect(foundationName: string) {
    setSelectedFoundation(foundationName);
    setSelectedBorgware(false);
    setSelectedCategory('cyberware');
    setCyberwareExpanded(true);
    setInstallFilter('all');
  }

  // Borgware selection handler
  function handleBorgwareSelect() {
    setSelectedBorgware(true);
    setSelectedFoundation(null);
    setSelectedCategory('cyberware');
    setCyberwareExpanded(true);
  }

  // A9: loading, error and an empty market explain themselves; "No items found" is only a filter miss.
  if (availability === 'loading' || availability === 'error' || availability === 'empty') {
    return <CatalogNotice availability={availability} label="market items" />;
  }

  // Foundation detail panel state: same counters as the sidebar and the Cyberware tab (#288)
  const foundationSlots = selectedFoundation ? foundationSlotSummary(cyberwareStates, selectedFoundation, lookup) : [];
  const foundationOwnedCount = selectedFoundation
    ? inventoryItems.filter((i) => i.item_category === 'cyberware'
      && i.item_name.toLowerCase() === selectedFoundation.toLowerCase()).length
    : 0;
  const isFoundationOwned = foundationOwnedCount > 0;
  const foundationCatalogEntry = selectedFoundation
    ? catalog.find((e) => e.category === 'cyberware' && e.name === selectedFoundation && e.foundational)
    : undefined;

  return (
    <div className="space-y-3">
    {availability === 'examples' && <CatalogNotice availability={availability} label="market items" />}
    <div className="flex gap-3 items-start">
      {/* Left-rail sidebar */}
      <div className="flex flex-col gap-0.5 w-[200px] shrink-0">
        {['all', ...PURCHASEABLE_CATEGORIES].map((cat) => (
          <div key={cat}>
            <CategoryButton
              label={SIDEBAR_LABELS[cat] ?? cat.toUpperCase()}
              count={cat === 'all' ? undefined : categoryCounts[cat]}
              isSelected={selectedCategory === cat && !selectedFoundation && !selectedBorgware}
              onClick={() => handleCategoryChange(cat)}
            />
            {/* Cyberware foundation sub-items (inline expansion) */}
            {cat === 'cyberware' && cyberwareExpanded && (
              <>
                {foundations.flatMap((foundationName) => {
                  const entries = foundationSlotSummary(cyberwareStates, foundationName, lookup);
                  if (entries[0].side !== null) {
                    // Sided foundation (Cybereye, Cyberarm, Cyberleg): one sub-item per place (more with a mount, #554)
                    return entries.map((entry) => {
                      // A valid installed instance on that side (not merely owned)
                      const isOwnedThisSide = entry.installed;
                      return (
                        <FoundationSubItem
                          key={entry.key}
                          name={`${foundationName}${sideSuffix(entry.side)}`}
                          usedSlots={entry.used}
                          totalSlots={entry.capacity}
                          isOwned={isOwnedThisSide}
                          isSelected={selectedFoundation === foundationName}
                          onClick={() => handleFoundationSelect(foundationName)}
                        />
                      );
                    });
                  }
                  const [entry] = entries;
                  const ownedCount = inventoryItems.filter(
                    (i) => i.item_category === 'cyberware' && i.item_name.toLowerCase() === foundationName.toLowerCase()
                  ).length;
                  return [
                    <FoundationSubItem
                      key={foundationName}
                      name={foundationName}
                      usedSlots={entry.used}
                      totalSlots={entry.capacity}
                      isOwned={ownedCount > 0}
                      isSelected={selectedFoundation === foundationName}
                      onClick={() => handleFoundationSelect(foundationName)}
                    />,
                  ];
                })}
                <button
                  onClick={handleBorgwareSelect}
                  className={`w-full flex items-center gap-1 pl-5 pr-2 py-1 text-[10px]
                    border-l border-b border-r transition-colors text-left rounded-none
                    ${selectedBorgware
                      ? 'border-neon-cyan/40 bg-neon-cyan/5 text-neon-cyan'
                      : 'border-border/40 bg-surface/60 text-text-muted hover:border-neon-cyan/20 hover:text-text'
                    }`}
                >
                  <span className="font-mono">▸ BORGWARE</span>
                </button>
              </>
            )}
          </div>
        ))}
      </div>

      {/* Right panel */}
      <div className="flex-1 min-w-0 space-y-2">
        {/* Search bar */}
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-text-muted pointer-events-none" />
          <Input
            className="pl-8 h-8 text-sm"
            placeholder="Search items..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {/* Borgware panel */}
        {selectedBorgware ? (
          <div>
            <p className="text-xs text-text-muted mb-1 font-mono uppercase tracking-wider">Borgware</p>
            <ColumnHeader statLabel="HL" />
            {catalog
              .filter((e) =>
                e.category === 'cyberware'
                && e.cyberware_type === 'borgware'
                && (search.trim() === '' || e.name.toLowerCase().includes(search.toLowerCase()))
              )
              .map((entry) => (
                <CatalogRow
                  key={entry.lineKey}
                  entry={entry}
                  characterId={characterId}
                  lookup={lookup}
                  statLabel="HL"
                  remaining={remaining}
                  isExpanded={expandedItemKey === entry.lineKey}
                  onToggle={() => setExpandedItemKey(expandedItemKey === entry.lineKey ? null : entry.lineKey)}
                />
              ))}
          </div>
        ) : selectedFoundation ? (
          <div>
            {/* Foundation header with slot count + install filter */}
            <div className="flex items-center justify-between mb-2 pb-2 border-b border-border">
              <h4 className="text-sm font-semibold text-text font-mono">
                {selectedFoundation}
                <span className="ml-2 text-xs text-text-muted font-mono">
                  {foundationSlots.map((s) => (s.side === null ? `${s.used} / ${s.capacity} Slots` : `${sideShort(s.side)}: ${s.used}/${s.capacity}`)).join(' · ')}
                </span>
              </h4>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-text-muted">Install:</span>
                <Select value={installFilter} onValueChange={(v) => setInstallFilter(v as typeof installFilter)}>
                  <SelectTrigger className="h-7 w-28 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="mall">Mall</SelectItem>
                    <SelectItem value="clinic">Clinic</SelectItem>
                    <SelectItem value="hospital">Hospital</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {!isFoundationOwned ? (
              /* Foundation not owned: purchase prompt + foundation row */
              <div>
                <p className="text-sm text-text-muted py-2">
                  Purchase <span className="text-neon-cyan">{selectedFoundation}</span> to unlock options.
                </p>
                {foundationCatalogEntry && (
                  <div>
                    <ColumnHeader statLabel="HL" />
                    <CatalogRow
                      entry={foundationCatalogEntry}
                      characterId={characterId}
                      lookup={lookup}
                      statLabel="HL"
                      remaining={remaining}
                      isExpanded={expandedItemKey === foundationCatalogEntry.lineKey}
                      onToggle={() => setExpandedItemKey(expandedItemKey === foundationCatalogEntry.lineKey ? null : foundationCatalogEntry.lineKey)}
                    />
                  </div>
                )}
              </div>
            ) : (
              /* Foundation owned: show options */
              <div>
                <ColumnHeader statLabel="HL" />
                {foundationItems.length === 0 ? (
                  <p className="text-sm text-text-muted text-center py-6">No options match current filter</p>
                ) : (
                  foundationItems.map((entry) => (
                    <CatalogRow
                      key={entry.lineKey}
                      entry={entry}
                      characterId={characterId}
                      lookup={lookup}
                      statLabel="HL"
                      remaining={remaining}
                      isExpanded={expandedItemKey === entry.lineKey}
                      onToggle={() => setExpandedItemKey(expandedItemKey === entry.lineKey ? null : entry.lineKey)}
                    />
                  ))
                )}
              </div>
            )}
          </div>
        ) : (
          /* Standard right panel — all items for selected category */
          <div>
            {selectedCategory === 'ammunition' && weapons.length > 0 && (
              <div className="flex items-center gap-1.5 mb-2">
                <span id="ammo-for" className="text-[11px] text-text-muted">Fits:</span>
                <Select value={loading?.name ?? EVERY_WEAPON} onValueChange={setAmmoFor}>
                  <SelectTrigger aria-labelledby="ammo-for" className="h-7 w-56 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={EVERY_WEAPON}>Every weapon</SelectItem>
                    {weapons.map((w) => <SelectItem key={w.name} value={w.name}>{w.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <p className="text-xs text-text-muted mb-1">
              {filtered.length} item{filtered.length !== 1 ? 's' : ''}
            </p>

            {/* A3: Preserve armor head/body subsection split; shields (HP, no SP) get their own (#286) */}
            {selectedCategory === 'armor' && filtered.length > 0 ? (
              <div className="space-y-4">
                {(['head', 'body', 'shields'] as const).map((section) => {
                  const sectionItems = armorBySection[section];
                  if (sectionItems.length === 0) return null;
                  const sectionStat = section === 'shields' ? 'HP' : 'SP';
                  return (
                    <div key={section}>
                      <p className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-1">
                        {section === 'head' ? 'Head Armor' : section === 'body' ? 'Body Armor' : 'Shields'}
                      </p>
                      <ColumnHeader statLabel={sectionStat} />
                      {sectionItems.map((entry) => (
                        <CatalogRow
                          key={entry.lineKey}
                          entry={entry}
                          characterId={characterId}
                          lookup={lookup}
                          statLabel={sectionStat}
                          remaining={remaining}
                          isExpanded={expandedItemKey === entry.lineKey}
                          onToggle={() => setExpandedItemKey(expandedItemKey === entry.lineKey ? null : entry.lineKey)}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div>
                <ColumnHeader statLabel={statLabel} />
                {filtered.map((entry) => (
                  <CatalogRow
                    key={entry.lineKey}
                    entry={entry}
                    characterId={characterId}
                    lookup={lookup}
                    statLabel={statLabel}
                    remaining={remaining}
                    isExpanded={expandedItemKey === entry.lineKey}
                    onToggle={() => setExpandedItemKey(expandedItemKey === entry.lineKey ? null : entry.lineKey)}
                  />
                ))}
                {filtered.length === 0 && (
                  <p className="text-sm text-text-muted text-center py-8">No items found</p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
    </div>
  );
}
