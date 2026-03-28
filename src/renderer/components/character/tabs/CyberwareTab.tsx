import { useState, useEffect, useMemo } from 'react';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { countBodySlots, BODY_SLOT_LIMIT, FOUNDATION_SLOTS } from '@shared/utils/cyberware';
import type { CyberpunkCharacter } from '@shared/types/character';
import type { ValidTab } from '../CharacterSheet';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';

/* ── Local types ────────────────────────────────────────────────────────────── */

type InstallVenue = 'mall' | 'clinic' | 'hospital';

/**
 * Unified augmentation item — normalised from either:
 * - CharacterCyberware shape (wizard-seeded): has humanity_cost, installed_in, active
 * - Catalog Cyberware shape (market-purchased): has foundational, slots_provided, humanity_loss
 */
interface AugItem {
  inventoryId?: string;
  name: string;
  type: string;
  /** Number for seeded items; dice string (e.g. "2d6") for market items */
  humanityCost: number | string;
  active: boolean;
  location?: 'left' | 'right';
  installedIn?: string;
  install?: InstallVenue;
  foundational: boolean;
  slotsProvided?: number;
  slotCost: number;
}

/* ── Design constants ───────────────────────────────────────────────────────── */

// SCAN_LINES, ScanPanel, SectionLabel imported from @/components/ui/scan-panel

const HUMANITY_ZONES = [
  { min: 41, label: 'NOMINAL',        color: '#00f0ff' },
  { min: 21, label: 'DETACHED',       color: '#5ba4d8' },
  { min: 11, label: 'DISSOCIATIVE',   color: '#ffb627' },
  { min:  0, label: 'CYBERPSYCHOSIS', color: '#f03a47' },
] as const;

// FOUNDATION_SLOTS imported from @shared/utils/cyberware

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const VENUE_STYLE: Record<InstallVenue, string> = {
  mall:     'text-[#4a7a9a] border-[#4a7a9a]/50',
  clinic:   'text-[#ffb627] border-[#ffb627]/50',
  hospital: 'text-[#f03a47] border-[#f03a47]/50',
};

/* ── Normalisation ──────────────────────────────────────────────────────────── */

/**
 * Detect item_data shape and produce a unified AugItem.
 *
 * Seeded items store CharacterCyberware (has `humanity_cost: number`).
 * Market items store catalog Cyberware (has `humanity_loss: string`, `foundational: boolean`).
 */
function normalizeCyberwareItem(inv: InventoryItem): AugItem {
  let parsed: Record<string, unknown> = {};
  try {
    const result = JSON.parse(inv.item_data);
    if (typeof result === 'object' && result !== null) {
      // Strip prototype-pollution keys (A03 mitigation, consistent with PROTO_KEYS usage at line 54)
      for (const key of PROTO_KEYS) delete result[key];
      parsed = result as Record<string, unknown>;
    }
  } catch {
    /* ignore malformed JSON — use safe defaults */
  }

  const isSeededShape = 'humanity_cost' in parsed;

  if (isSeededShape) {
    return {
      inventoryId: inv.id,
      name: inv.item_name,
      type: (parsed.type as string) ?? 'Other',
      humanityCost: (parsed.humanity_cost as number) ?? 0,
      active: (parsed.active as boolean) ?? (inv.equipped === 1),
      location: parsed.location as 'left' | 'right' | undefined,
      installedIn: parsed.installed_in as string | undefined,
      install: parsed.install as InstallVenue | undefined,
      foundational: false,
      slotsProvided: undefined,
      slotCost: 1,
    };
  }

  // Catalog Cyberware shape (market-purchased)
  // Location comes from the slot column (set when equipping L/R from GearTab)
  const slotLocation = (inv.slot === 'left' || inv.slot === 'right') ? inv.slot : undefined;
  // Derive installedIn from `requires` field (e.g. "Cybereye") + L/R slot if present.
  // Only set when equipped — unequipped items are in the bag, not yet surgically installed.
  const requiresFoundation = parsed.requires as string | undefined;
  const installedIn =
    requiresFoundation && inv.equipped === 1
      ? slotLocation
        ? `${requiresFoundation}:${slotLocation}`
        : requiresFoundation
      : undefined;
  return {
    inventoryId: inv.id,
    name: inv.item_name,
    type: (parsed.type as string) ?? 'Other',
    humanityCost: (parsed.humanity_loss as string) ?? '?',
    active: inv.equipped === 1,
    location: slotLocation,
    installedIn,
    install: parsed.install as InstallVenue | undefined,
    foundational: (parsed.foundational as boolean) ?? false,
    slotsProvided: parsed.slots_provided as number | undefined,
    slotCost: (parsed.slot_cost as number) ?? 1,
  };
}

function hasInstalledChildren(foundation: AugItem, allItems: AugItem[]): boolean {
  const key = foundation.location
    ? `${foundation.name}:${foundation.location}`
    : foundation.name;
  return allItems.some((item) => item.installedIn === key);
}

/* ── Primitive components ───────────────────────────────────────────────────── */

// ScanPanel + SectionLabel imported from @/components/ui/scan-panel

function VenueBadge({ venue }: { venue: InstallVenue }) {
  return (
    <span
      className={`text-[8px] font-semibold tracking-[0.12em] uppercase border px-1 py-0.5 rounded-sm ${VENUE_STYLE[venue]}`}
      style={{ fontFamily: "'Rajdhani', sans-serif" }}
    >
      {venue}
    </span>
  );
}

function SlotBar({ used, total }: { used: number; total: number }) {
  const pct = total > 0 ? Math.min(used / total, 1) : 0;
  const color = pct >= 1 ? '#f03a47' : pct >= 0.75 ? '#ffb627' : '#00f0ff';
  return (
    <div className="flex items-center gap-1.5 flex-shrink-0">
      <div className="w-14 h-[3px] bg-[#1a2030] rounded-none overflow-hidden">
        <div
          className="h-full rounded-none transition-all duration-300"
          style={{ width: `${pct * 100}%`, backgroundColor: color, boxShadow: `0 0 4px ${color}60` }}
        />
      </div>
      <span
        className="text-[9px] tabular-nums"
        style={{ color, fontFamily: "'JetBrains Mono', monospace" }}
      >
        {used}/{total}
      </span>
    </div>
  );
}

/* ── Humanity Panel ─────────────────────────────────────────────────────────── */

function HumanityPanel({
  humanity,
  maxHumanity,
  totalHlCost,
  baseEmp,
}: {
  humanity?: number;
  maxHumanity: number;
  totalHlCost: number;
  baseEmp: number;
}) {
  const current = humanity ?? maxHumanity;
  const pct = Math.max(0, Math.min(current / maxHumanity, 1));
  const zone = HUMANITY_ZONES.find((z) => current > z.min) ?? HUMANITY_ZONES[3];
  const effectiveEmp = Math.floor(current / 10);

  return (
    <ScanPanel>
      <SectionLabel label="Humanity Status" />
      <div className="px-3 py-2.5 space-y-2">
        <div className="flex items-center gap-3">
          <div className="flex-1 h-1.5 bg-[#0f1620] rounded-none overflow-hidden">
            <div
              className="h-full rounded-none transition-all duration-500"
              style={{
                width: `${pct * 100}%`,
                backgroundColor: zone.color,
                boxShadow: `0 0 8px ${zone.color}60`,
              }}
            />
          </div>
          <span
            className="text-sm font-bold tabular-nums min-w-[2.5ch] text-right"
            style={{ color: zone.color, fontFamily: "'JetBrains Mono', monospace" }}
          >
            {current}/{maxHumanity}
          </span>
        </div>

        <div className="flex items-center justify-between">
          <div className="flex gap-5">
            <div>
              <span
                className="text-[10px] tracking-[0.12em] uppercase text-[#5a8a9a] block"
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                HL Cost
              </span>
              <span
                className="text-xs tabular-nums text-[#f03a47]"
                style={{ fontFamily: "'JetBrains Mono', monospace" }}
              >
                -{totalHlCost}
              </span>
            </div>
            <div>
              <span
                className="text-[10px] tracking-[0.12em] uppercase text-[#5a8a9a] block"
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                Remaining
              </span>
              <span
                className="text-xs tabular-nums"
                style={{ color: zone.color, fontFamily: "'JetBrains Mono', monospace" }}
              >
                {current}
              </span>
            </div>
            <div>
              <span
                className="text-[10px] tracking-[0.12em] uppercase text-[#5a8a9a] block"
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                EMP
              </span>
              <span
                className="text-xs tabular-nums text-[#a8c4d4]"
                style={{ fontFamily: "'JetBrains Mono', monospace" }}
              >
                {effectiveEmp}/{baseEmp}
              </span>
            </div>
          </div>
          <span
            className="text-[9px] font-semibold tracking-[0.16em] uppercase"
            style={{ color: zone.color, fontFamily: "'Rajdhani', sans-serif" }}
          >
            {zone.label}
          </span>
        </div>
      </div>
    </ScanPanel>
  );
}

/* ── EXTRACT confirm ────────────────────────────────────────────────────────── */

function ExtractConfirm({
  name,
  humanityCost,
  onConfirm,
  onAbort,
}: {
  name: string;
  humanityCost: number | string;
  onConfirm: () => void;
  onAbort: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 rounded-sm border border-[#f03a47]/40 bg-[#f03a47]/5 mt-0.5">
      <span
        className="text-[10px] tracking-[0.08em] uppercase flex-1 truncate text-[#f03a47]"
        style={{ fontFamily: "'Rajdhani', sans-serif" }}
      >
        EXTRACT {name}?{' '}
        <span className="text-[#ffb627]">+{humanityCost} HL</span>
      </span>
      <button
        onClick={onConfirm}
        className="text-[9px] font-semibold tracking-[0.1em] uppercase px-2 py-0.5 border border-[#f03a47]/60 text-[#f03a47] hover:bg-[#f03a47]/20 rounded-sm transition-colors flex-shrink-0"
        style={{ fontFamily: "'Rajdhani', sans-serif" }}
      >
        CONFIRM
      </button>
      <button
        onClick={onAbort}
        className="text-[9px] font-semibold tracking-[0.1em] uppercase px-2 py-0.5 border border-[#3a5a6a]/60 text-[#4a7a9a] hover:bg-[#4a7a9a]/10 rounded-sm transition-colors flex-shrink-0"
        style={{ fontFamily: "'Rajdhani', sans-serif" }}
      >
        ABORT
      </button>
    </div>
  );
}

/* ── Item Row ───────────────────────────────────────────────────────────────── */

interface ItemRowProps {
  item: AugItem;
  isFoundation?: boolean;
  isLast?: boolean;
  slotUsed?: number;
  slotTotal?: number;
  hasChildren?: boolean;
  canRemove: boolean;
  onRemove?: () => Promise<void>;
}

function ItemRow({
  item,
  isFoundation = false,
  isLast = false,
  slotUsed,
  slotTotal,
  hasChildren = false,
  canRemove,
  onRemove,
}: ItemRowProps) {
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);

  async function handleConfirm() {
    if (!onRemove) return;
    setPending(true);
    try {
      await onRemove();
    } finally {
      setPending(false);
      setRemoving(false);
    }
  }

  const hlDisplay =
    typeof item.humanityCost === 'number'
      ? `-${item.humanityCost}HL`
      : `-${item.humanityCost} HL`;

  return (
    <div>
      <div className="flex items-center gap-2 group min-h-[22px]">
        {!isFoundation && (
          <span
            className="text-[#1e3045] text-xs select-none w-4 flex-shrink-0"
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            {isLast ? '└─' : '├─'}
          </span>
        )}

        <span
          className={`text-xs flex-1 truncate ${isFoundation ? 'text-[#a8c4d4]' : 'text-[#5a7a8a]'}`}
          style={{ fontFamily: "'JetBrains Mono', monospace" }}
        >
          {item.name}
          {item.location ? ` (${item.location})` : ''}
        </span>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          {item.install && <VenueBadge venue={item.install} />}

          {!item.active && (
            <span
              className="text-[8px] tracking-[0.1em] uppercase border border-[#3a5a6a]/50 text-[#3a5a6a] px-1 py-0.5 rounded-sm"
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              OFF
            </span>
          )}

          <span
            className="text-[9px] tabular-nums text-[#f03a47]"
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            {hlDisplay}
          </span>

          {isFoundation && slotTotal !== undefined && slotUsed !== undefined && (
            <SlotBar used={slotUsed} total={slotTotal} />
          )}

          {canRemove && !removing && (
            hasChildren ? (
              <span
                className="text-[8px] text-[#2a4a5a] opacity-0 group-hover:opacity-100 w-4 text-center cursor-default transition-opacity"
                title="Remove installed options first"
              >
                ×
              </span>
            ) : (
              <button
                onClick={() => setRemoving(true)}
                disabled={pending}
                className="text-xs text-[#2a4a5a] hover:text-[#f03a47] opacity-0 group-hover:opacity-100 transition-all w-4 text-center leading-none"
                title={`Extract ${item.name}`}
                style={{ fontFamily: "'JetBrains Mono', monospace" }}
              >
                ×
              </button>
            )
          )}
        </div>
      </div>

      {removing && (
        <ExtractConfirm
          name={item.name}
          humanityCost={item.humanityCost}
          onConfirm={handleConfirm}
          onAbort={() => setRemoving(false)}
        />
      )}
    </div>
  );
}

/* ── Empty Slot Row ─────────────────────────────────────────────────────────── */

function EmptySlotRow({
  typeLabel,
  isLast = false,
  onInstall,
}: {
  typeLabel: string;
  isLast?: boolean;
  onInstall?: () => void;
}) {
  return (
    <div className="flex items-center gap-2 min-h-[22px]">
      <span
        className="text-[#1e3045] text-xs select-none w-4 flex-shrink-0"
        style={{ fontFamily: "'JetBrains Mono', monospace" }}
      >
        {isLast ? '└─' : '├─'}
      </span>
      <button
        onClick={onInstall}
        className="flex items-center gap-1 text-[10px] tracking-[0.1em] uppercase text-[#3a6a80] hover:text-[#00f0ff]/80 border border-dashed border-[#2a5a6a] hover:border-[#00f0ff]/40 rounded-sm px-2 py-0.5 transition-all"
        style={{ fontFamily: "'Rajdhani', sans-serif" }}
      >
        <span className="text-[8px]">+</span>
        INSTALL {typeLabel} OPTION
      </button>
    </div>
  );
}

/* ── Body Slot Panel ────────────────────────────────────────────────────────── */

function BodySlotPanel({ used, limit }: { used: number; limit: number }) {
  const pct = used / limit;
  const color = pct >= 1 ? '#f03a47' : pct >= 0.75 ? '#ffb627' : '#00f0ff';
  return (
    <ScanPanel>
      <div className="flex items-center gap-3 px-3 py-2">
        <span
          className="text-[9px] tracking-[0.18em] uppercase text-[#3a5a6a] w-20 flex-shrink-0"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          Body Slots
        </span>
        <div className="flex-1 h-[3px] bg-[#0f1620] rounded-none overflow-hidden">
          <div
            className="h-full rounded-none transition-all"
            style={{
              width: `${Math.min(pct, 1) * 100}%`,
              backgroundColor: color,
              boxShadow: `0 0 4px ${color}50`,
            }}
          />
        </div>
        <span
          className="text-[9px] tabular-nums"
          style={{ color, fontFamily: "'JetBrains Mono', monospace" }}
        >
          {used}/{limit}
        </span>
      </div>
    </ScanPanel>
  );
}

/* ── Main Component ─────────────────────────────────────────────────────────── */

interface CyberwareTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
  onNavigate?: (tab: ValidTab, category?: string, search?: string) => void;
}

export function CyberwareTab({ character, characterId, onNavigate }: CyberwareTabProps) {
  const { items, fetchInventory, sellItem } = useInventoryStore();
  const [activeFilter, setActiveFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (characterId) void fetchInventory(characterId);
  }, [characterId, fetchInventory]);

  /**
   * Resolve augmentation items.
   * When characterId present: inventoryStore is sole source (authoritative for post-creation state).
   * Fallback: character.cyberware blob (wizard chars without DB inventory).
   */
  const augItems: AugItem[] = useMemo(() => {
    if (characterId) {
      return items
        .filter((i) => i.item_category === 'cyberware')
        .map(normalizeCyberwareItem);
    }

    // Fallback: character.cyberware blob
    return (character.cyberware ?? []).flatMap<AugItem>((item) => {
      if (typeof item === 'string') return [];
      return [{
        name: item.name,
        type: item.type,
        humanityCost: item.humanity_cost,
        active: item.active,
        location: item.location,
        installedIn: item.installed_in,
        foundational: false,
        slotCost: 1,
      }];
    });
  }, [characterId, items, character.cyberware]);

  // Dynamic filter categories derived from actual augItem types
  const filterCategories = useMemo(() => [
    { label: 'All', value: 'all' },
    ...Array.from(new Set(augItems.map((a) => (a.type || 'other').toLowerCase())))
      .sort()
      .map((t) => ({ label: t.charAt(0).toUpperCase() + t.slice(1), value: t })),
  ], [augItems]);

  // Filter augItems by active type filter and search query.
  // When a child matches search, its foundation parent is also included to avoid orphaned tree connectors.
  const filteredItems = useMemo(() => {
    let result = augItems;

    if (activeFilter !== 'all') {
      result = result.filter((a) => (a.type || 'other').toLowerCase() === activeFilter);
    }

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const matchingNames = new Set(result.filter((a) => a.name.toLowerCase().includes(q)).map((a) => a.name));
      // Include foundation parents of any matched child
      for (const item of result) {
        if (item.installedIn && matchingNames.has(item.name)) {
          const parentName = item.installedIn.split(':')[0];
          const parent = augItems.find((p) => p.name === parentName);
          if (parent) matchingNames.add(parent.name);
        }
      }
      result = result.filter((a) => matchingNames.has(a.name));
    }

    return result;
  }, [augItems, activeFilter, searchQuery]);

  // Base EMP (never mutated by cyberware); effective EMP derived in HumanityPanel
  const baseEmp = character.stats?.EMP ?? 4;

  // Max humanity derived from character's EMP stat; fallback 40 (EMP 4 default)
  const maxHumanity = baseEmp * 10;

  // Total HL cost (only numeric values; dice strings excluded until #201)
  const totalHlCost = augItems.reduce((sum, c) => {
    return typeof c.humanityCost === 'number' ? sum + c.humanityCost : sum;
  }, 0);

  // Body slot count (internal + external + fashionware)
  const bodySlotUsed = countBodySlots(
    augItems.map((a) => ({ ...a, humanity_cost: 0, active: a.active, name: a.name, type: a.type }))
  );

  async function handleRemove(inventoryId: string) {
    if (!characterId) return;
    await sellItem(characterId, inventoryId);
  }

  /* Empty state — no augmentations at all */
  if (augItems.length === 0) {
    return (
      <div className="pt-8 flex flex-col items-center gap-3">
        <span
          className="text-[11px] tracking-[0.22em] uppercase text-[#1e3045]"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          No augmentations on record
        </span>
        {onNavigate && (
          <button
            onClick={() => onNavigate('market', 'cyberware')}
            className="text-[10px] tracking-[0.14em] uppercase border border-[#00f0ff]/25 text-[#00f0ff]/50 hover:text-[#00f0ff]/80 hover:border-[#00f0ff]/40 px-4 py-1.5 rounded-sm transition-all"
            style={{ fontFamily: "'Rajdhani', sans-serif" }}
          >
            + Browse Augmentations
          </button>
        )}
      </div>
    );
  }

  /* Group filtered items by type (null-prototype prevents prototype pollution) */
  const byType: Record<string, AugItem[]> = Object.create(null);
  for (const item of filteredItems) {
    const t = item.type || 'Other';
    if (PROTO_KEYS.has(t)) continue;
    if (!byType[t]) byType[t] = [];
    byType[t].push(item);
  }
  const sortedTypes = Object.keys(byType).sort();

  return (
    <div className="space-y-2 pt-3">
      {/* Humanity */}
      <HumanityPanel
        humanity={character.humanity}
        maxHumanity={maxHumanity}
        totalHlCost={totalHlCost}
        baseEmp={baseEmp}
      />

      {/* Filter chips + search */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1">
          {filterCategories.map((cat) => (
            <button
              key={cat.value}
              onClick={() => setActiveFilter(cat.value)}
              className={`text-[9px] tracking-[0.12em] uppercase px-2 py-0.5 border transition-colors ${
                activeFilter === cat.value
                  ? 'border-[#00f0ff]/60 text-[#00f0ff] bg-[#00f0ff]/10'
                  : 'border-[#2a4a5a] text-[#3a6a80] hover:border-[#00f0ff]/30 hover:text-[#00f0ff]/70'
              }`}
              style={{ fontFamily: "'Rajdhani', sans-serif" }}
            >
              {cat.label}
            </button>
          ))}
        </div>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search augmentations…"
          className="w-full bg-[#0a1018] border border-[#1a2a3a] text-[10px] text-[#5a8a9a] placeholder-[#2a4a5a] px-2 py-1 outline-none focus:border-[#00f0ff]/30 transition-colors"
          style={{ fontFamily: "'JetBrains Mono', monospace" }}
        />
      </div>

      {/* No-results state when filter/search yields nothing */}
      {sortedTypes.length === 0 && (
        <div className="pt-4 text-center">
          <span
            className="text-[10px] tracking-[0.16em] uppercase text-[#2a4a5a]"
            style={{ fontFamily: "'Rajdhani', sans-serif" }}
          >
            No results
          </span>
        </div>
      )}

      {/* Cyberware sections by type */}
      {sortedTypes.map((type) => {
        const members = byType[type];

        // Foundations: items with foundational=true OR name in FOUNDATION_SLOTS
        const foundations = members.filter(
          (m) => m.foundational || FOUNDATION_SLOTS[m.name] !== undefined
        );
        const isHierarchical = foundations.length > 0;

        // Human-readable label: camelCase or lowercase → Title Case
        const typeLabel = type
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .replace(/^./, (c) => c.toUpperCase());

        return (
          <ScanPanel key={type}>
            <SectionLabel label={typeLabel} sub={`${members.length} installed`} />
            <div className="px-3 py-2 space-y-2">
              {isHierarchical ? (
                foundations.map((foundation) => {
                  const parentKey = foundation.location
                    ? `${foundation.name}:${foundation.location}`
                    : foundation.name;
                  // Also capture options stored with only the foundation name (no L/R slot),
                  // assigning them to the first instance of that foundation name so they
                  // render under one eye rather than floating orphaned.
                  const isFirstInstanceOfName =
                    foundations.findIndex((f) => f.name === foundation.name) ===
                    foundations.indexOf(foundation);
                  const children = members.filter(
                    (m) =>
                      m.installedIn === parentKey ||
                      (isFirstInstanceOfName && m.installedIn === foundation.name),
                  );
                  const slotTotal =
                    foundation.slotsProvided ?? FOUNDATION_SLOTS[foundation.name];
                  const slotUsed = children.reduce((sum, c) => sum + c.slotCost, 0);
                  const emptySlots =
                    slotTotal !== undefined ? Math.max(0, slotTotal - slotUsed) : 0;
                  const foundationHasChildren = hasInstalledChildren(foundation, augItems);

                  return (
                    <div key={`${foundation.name}-${foundation.location ?? ''}`}>
                      <ItemRow
                        item={foundation}
                        isFoundation
                        slotUsed={slotUsed}
                        slotTotal={slotTotal}
                        hasChildren={foundationHasChildren}
                        canRemove={!!characterId && !!foundation.inventoryId}
                        onRemove={
                          foundation.inventoryId
                            ? () => handleRemove(foundation.inventoryId!)
                            : undefined
                        }
                      />

                      {(children.length > 0 || emptySlots > 0) && (
                        <div className="pl-1 mt-0.5 space-y-0.5">
                          {children.map((child, ci) => {
                            const isLastChild =
                              ci === children.length - 1 && emptySlots === 0;
                            return (
                              <ItemRow
                                key={`${child.name}-${ci}`}
                                item={child}
                                isLast={isLastChild}
                                canRemove={!!characterId && !!child.inventoryId}
                                onRemove={
                                  child.inventoryId
                                    ? () => handleRemove(child.inventoryId!)
                                    : undefined
                                }
                              />
                            );
                          })}

                          {onNavigate &&
                            slotTotal !== undefined &&
                            Array.from({ length: emptySlots }).map((_, ei) => (
                              <EmptySlotRow
                                key={`empty-${ei}`}
                                typeLabel={typeLabel.toUpperCase()}
                                isLast={ei === emptySlots - 1}
                                onInstall={() => onNavigate('market', 'cyberware')}
                              />
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                /* Flat list: internal/external/fashionware/borgware */
                members.map((item, i) => (
                  <ItemRow
                    key={`${item.name}-${i}`}
                    item={item}
                    isLast={i === members.length - 1}
                    canRemove={!!characterId && !!item.inventoryId}
                    onRemove={
                      item.inventoryId
                        ? () => handleRemove(item.inventoryId!)
                        : undefined
                    }
                  />
                ))
              )}
            </div>
          </ScanPanel>
        );
      })}

      {/* Body slot counter */}
      <BodySlotPanel used={bodySlotUsed} limit={BODY_SLOT_LIMIT} />

      {/* Install more CTA */}
      {onNavigate && (
        <button
          onClick={() => onNavigate('market', 'cyberware')}
          className="w-full text-[10px] tracking-[0.14em] uppercase border border-dashed border-[#00f0ff]/15 text-[#00f0ff]/35 hover:text-[#00f0ff]/60 hover:border-[#00f0ff]/30 py-2 rounded-sm transition-all"
          style={{ fontFamily: "'Rajdhani', sans-serif" }}
        >
          + Install More Augmentations
        </button>
      )}
    </div>
  );
}
