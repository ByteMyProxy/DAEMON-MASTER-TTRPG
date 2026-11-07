import { useEffect, useState, useMemo } from 'react';
import { Shield, ShieldOff, Search, ChevronDown, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { CyberpunkCharacter, CharacterWeapon } from '@shared/types/character';
import { useInventoryStore, type InventoryItem } from '@/state/inventoryStore';
import { getWeaponByName, getCyberwareByName, getArmor, getProgramByName } from '@shared/data/GameDataLoader';
import type { ValidTab } from '../CharacterSheet';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { isShield, shieldHp } from '@shared/data/shields';

interface GearTabProps {
  character: CyberpunkCharacter;
  characterId?: string;
  onNavigate?: (tab: ValidTab, category?: string, search?: string) => void;
}

// ── Category presentation ──────────────────────────────────────────────────

const CATEGORY_STYLE: Record<string, { label: string; className: string }> = {
  weapon:    { label: 'Weapon',    className: 'text-danger   border-danger/40   bg-danger/10'   },
  armor:     { label: 'Armor',     className: 'text-warning  border-warning/40  bg-warning/10'  },
  cyberware: { label: 'Cyberware', className: 'text-neon-cyan border-neon-cyan/40 bg-neon-cyan/10' },
  programs:  { label: 'Program',   className: 'text-neon-green border-neon-green/40 bg-neon-green/10' },
  gear:      { label: 'Gear',      className: 'text-text-muted border-border    bg-surface-elevated' },
};

/** Fixed text for the server's 'two_handed_weapon' equip warning (#286, dormant until weapons carry `hands`). */
const TWO_HANDED_WARNING = 'Shield equipped while a two-handed weapon is equipped.';

// ── Category normalisation ─────────────────────────────────────────────────
// item_category is inconsistent: seeded items use singular ('weapon', 'armor', 'cyberware')
// while market-purchased items use plural catalog keys ('weapons', 'armor', 'ammunition', etc.)

function normalizeCategory(cat: string | null | undefined): string {
  if (!cat) return 'gear';
  const MAP: Record<string, string> = { weapons: 'weapon', ammunition: 'ammo' };
  return MAP[cat] ?? cat;
}

// Reverse: normalized singular → catalog plural key (used for "View in Market" navigation)
function toCatalogCategory(cat: string): string {
  const MAP: Record<string, string> = { weapon: 'weapons', ammo: 'ammunition' };
  return MAP[normalizeCategory(cat)] ?? normalizeCategory(cat);
}

const FILTER_CATEGORIES = [
  { label: 'ALL',      value: 'all'      },
  { label: 'WEAPONS',  value: 'weapon'   },
  { label: 'ARMOR',    value: 'armor'    },
  { label: 'AMMO',     value: 'ammo'     },
  { label: 'CYBERWARE',value: 'cyberware'},
  { label: 'GEAR',     value: 'gear'     },
  { label: 'FASHION',  value: 'fashion'  },
  { label: 'PROGRAMS', value: 'programs' },
] as const;

// Priority index derived from chip order (skipping 'all')
const CATEGORY_ORDER: Record<string, number> = Object.fromEntries(
  FILTER_CATEGORIES.filter(c => c.value !== 'all').map((c, i) => [c.value, i])
);

// ── Safe item_data parsing ─────────────────────────────────────────────────

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeParseItemData(raw: string): Record<string, unknown> {
  try {
    const result = JSON.parse(raw);
    if (typeof result !== 'object' || result === null) return {};
    // Strip prototype-pollution keys (A03 mitigation, consistent with CyberwareTab PROTO_KEYS)
    for (const key of PROTO_KEYS) delete result[key];
    return result as Record<string, unknown>;
  } catch { return {}; }
}

function isAmmoItem(parsed: Record<string, unknown>): boolean {
  // compatible_ammo_types exists exclusively on ammunition items (ammunition.json), not on weapons
  return Array.isArray(parsed.compatible_ammo_types);
}

/** A shield row is always an armor row whose item data passes isShield (#286). */
function isShieldRow(item: InventoryItem, parsed: Record<string, unknown>): boolean {
  return item.item_category === 'armor' && isShield(parsed);
}

function effectiveCategory(item: InventoryItem): string {
  const parsed = safeParseItemData(item.item_data);
  return isAmmoItem(parsed) ? 'ammo' : normalizeCategory(item.item_category);
}

function sortItems(items: InventoryItem[]): InventoryItem[] {
  return [...items].sort((a, b) => {
    const orderA = CATEGORY_ORDER[effectiveCategory(a)] ?? 999;
    const orderB = CATEGORY_ORDER[effectiveCategory(b)] ?? 999;
    if (orderA !== orderB) return orderA - orderB;
    return a.item_name.localeCompare(b.item_name);
  });
}

function CategoryBadge({ category }: { category: string }) {
  const style = CATEGORY_STYLE[category] ?? { label: category, className: 'text-text-muted border-border bg-surface-elevated' };
  return (
    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-none border tracking-wide uppercase shrink-0 ${style.className}`}>
      {style.label}
    </span>
  );
}

const INSTALL_STYLE: Record<string, string> = {
  mall:     'text-[#3a8a9a] border-[#3a8a9a]/30',
  clinic:   'text-warning  border-warning/30',
  hospital: 'text-danger   border-danger/30',
};

function StatChips({ item }: { item: InventoryItem }) {
  const cat = effectiveCategory(item);
  const mono = { fontFamily: "'JetBrains Mono', monospace" };

  if (cat === 'weapon') {
    // Catalog is authoritative; item_data is fallback for market-only items
    const entry = getWeaponByName(item.item_name);
    const p = safeParseItemData(item.item_data);
    const damage = entry?.damage ?? (typeof p.damage === 'string' ? p.damage : null);
    const rof = entry?.rof ?? (typeof p.rof === 'number' ? p.rof : null);
    if (!damage && rof === null) return null;
    return (
      <div className="flex items-center gap-1.5 shrink-0">
        {damage && <span className="text-[10px] font-semibold text-danger" style={mono}>{damage}</span>}
        {rof !== null && <span className="text-[10px] text-text-muted" style={mono}>ROF {rof}</span>}
      </div>
    );
  }

  if (cat === 'armor') {
    const p = safeParseItemData(item.item_data);
    // Shield rows (HP, no SP; Core Rulebook p.723/p.725): HP from the row's own item data
    const shield = isShieldRow(item, p) ? shieldHp(p) : null;
    if (shield) {
      return (
        <div className="flex items-center gap-1.5 shrink-0">
          <span className={`text-[10px] font-semibold ${shield.destroyed ? 'text-danger' : 'text-warning'}`} style={mono}>
            HP {shield.current}/{shield.max}{shield.destroyed ? ' destroyed' : ''}
          </span>
          <span className="text-[9px] font-semibold px-1 py-0.5 rounded-none border border-warning/30 text-warning/70 tracking-wide uppercase">
            SHIELD
          </span>
        </div>
      );
    }
    const entry = getArmor().find(a => a.name === item.item_name);
    const sp = entry?.sp ?? (typeof p.sp === 'number' ? p.sp : null);
    if (sp === null) return null;

    // Slot label: use stored slot column, or infer from covers/is_set
    let slotLabel: string | null = null;
    if (item.slot === 'set') slotLabel = 'SET';
    else if (item.slot === 'head') slotLabel = 'HEAD';
    else if (item.slot === 'body') slotLabel = 'BODY';
    else {
      // Infer from catalog or item_data when slot column is null (market purchases)
      const isSet = (entry as Record<string, unknown> | undefined)?.is_set === true || p.is_set === true;
      const covers = entry?.covers ?? (Array.isArray(p.covers) ? p.covers as string[] : []);
      if (isSet) slotLabel = 'SET';
      else if (covers.length === 1 && covers[0] === 'head') slotLabel = 'HEAD';
      else if (covers.length === 1 && covers[0] === 'body') slotLabel = 'BODY';
    }

    return (
      <div className="flex items-center gap-1.5 shrink-0">
        <span className="text-[10px] font-semibold text-warning" style={mono}>SP {sp}</span>
        {slotLabel && (
          <span className="text-[9px] font-semibold px-1 py-0.5 rounded-none border border-warning/30 text-warning/70 tracking-wide uppercase">
            {slotLabel}
          </span>
        )}
      </div>
    );
  }

  if (cat === 'cyberware') {
    const entry = getCyberwareByName(item.item_name);
    const p = safeParseItemData(item.item_data);
    const hl = entry?.humanity_loss ?? (typeof p.humanity_loss === 'string' ? p.humanity_loss : null);
    const install = entry?.install ?? (typeof p.install === 'string' ? p.install : null);
    const showHl = hl && hl !== '0';
    if (!showHl && !install) return null;
    return (
      <div className="flex items-center gap-1.5 shrink-0">
        {showHl && <span className="text-[10px] font-semibold text-danger" style={mono}>{hl} HL</span>}
        {install && (
          <span className={`text-[9px] px-1 py-0.5 rounded-none border tracking-wide uppercase ${INSTALL_STYLE[install] ?? 'text-text-muted border-border'}`}>
            {install}
          </span>
        )}
      </div>
    );
  }

  if (cat === 'programs') {
    const entry = getProgramByName(item.item_name);
    const p = safeParseItemData(item.item_data);
    const slotCost = entry?.slot_cost ?? (typeof p.slot_cost === 'number' ? p.slot_cost : null);
    const stats = entry?.stats ?? (p.stats as { atk?: number; def?: number; rez?: number } | null);
    if (slotCost === null && !stats) return null;
    return (
      <div className="flex items-center gap-1.5 shrink-0">
        {slotCost !== null && <span className="text-[10px] text-text-muted" style={mono}>{slotCost}sl</span>}
        {stats?.atk ? <span className="text-[10px] text-danger" style={mono}>ATK {stats.atk}</span> : null}
        {stats?.def ? <span className="text-[10px] text-neon-green" style={mono}>DEF {stats.def}</span> : null}
        {stats?.rez ? <span className="text-[10px] text-neon-cyan" style={mono}>REZ {stats.rez}</span> : null}
      </div>
    );
  }

  return null;
}

// ── Detail panel (expanded row) ────────────────────────────────────────────

function DetailPanel({ item, onNavigate }: { item: InventoryItem; onNavigate?: GearTabProps['onNavigate'] }) {
  const cat = effectiveCategory(item);
  const mono = { fontFamily: "'JetBrains Mono', monospace" };
  const raj  = { fontFamily: "'Rajdhani', sans-serif" };

  const weapon = cat === 'weapon'    ? getWeaponByName(item.item_name)                    : null;
  const armor  = cat === 'armor'     ? getArmor().find(a => a.name === item.item_name)     : null;
  const cw     = cat === 'cyberware' ? getCyberwareByName(item.item_name)                  : null;
  const prog   = cat === 'programs'  ? getProgramByName(item.item_name)                    : null;

  const p = safeParseItemData(item.item_data);
  const description =
    weapon?.description ?? armor?.description ?? cw?.description ??
    (typeof p.description === 'string' ? p.description : null);

  function StatRow({ label, value }: { label: string; value: React.ReactNode }) {
    return (
      <div className="flex items-baseline gap-2">
        <span className="text-[9px] uppercase tracking-[0.12em] text-[#3a5a6a] w-16 shrink-0" style={raj}>{label}</span>
        <span className="text-[10px] text-[#8ab4c4]" style={mono}>{value}</span>
      </div>
    );
  }

  const rows: React.ReactNode[] = [];
  if (weapon) {
    rows.push(<StatRow key="dmg"  label="Damage"   value={weapon.damage} />);
    rows.push(<StatRow key="rof"  label="ROF"      value={weapon.rof} />);
    if (weapon.magazine != null)
      rows.push(<StatRow key="mag"  label="Magazine" value={weapon.magazine} />);
    rows.push(<StatRow key="sk"   label="Skill"    value={weapon.skill} />);
    rows.push(<StatRow key="con"  label="Conceal"  value={weapon.concealable ? 'Yes' : 'No'} />);
  }
  const shield = isShieldRow(item, p) ? shieldHp(p) : null;
  if (shield) {
    rows.push(<StatRow key="hp" label="HP" value={`${shield.current}/${shield.max}${shield.destroyed ? ' destroyed' : ''}`} />);
  }
  if (armor) {
    if (armor.sp !== undefined) rows.push(<StatRow key="sp"  label="SP"     value={armor.sp} />);
    rows.push(<StatRow key="cov" label="Covers" value={armor.covers.join(' / ')} />);
    if (armor.penalty)
      rows.push(<StatRow key="pen" label="Penalty" value={`-${armor.penalty} REF/DEX`} />);
  }
  if (cw) {
    rows.push(<StatRow key="hl"   label="Hum. Loss" value={cw.humanity_loss === '0' ? 'None' : cw.humanity_loss} />);
    rows.push(<StatRow key="inst" label="Install"   value={cw.install} />);
    rows.push(<StatRow key="typ"  label="Type"      value={cw.type} />);
  }
  if (prog) {
    rows.push(<StatRow key="sl"  label="Slots" value={prog.slot_cost} />);
    if (prog.stats?.atk) rows.push(<StatRow key="atk" label="ATK" value={prog.stats.atk} />);
    if (prog.stats?.def) rows.push(<StatRow key="def" label="DEF" value={prog.stats.def} />);
    if (prog.stats?.rez) rows.push(<StatRow key="rez" label="REZ" value={prog.stats.rez} />);
  }
  if (item.purchase_price != null)
    rows.push(<StatRow key="val" label="Value" value={`${item.purchase_price}eb`} />);

  return (
    <div className="mt-0.5 mx-1 px-3 py-2.5 rounded-none border border-[#00f0ff]/10 bg-[#00f0ff]/3 space-y-2">
      {rows.length > 0 && (
        <div className="grid grid-cols-2 gap-x-6 gap-y-0.5">
          {rows}
        </div>
      )}
      {description && (
        <p className="text-[10px] text-[#3a5a6a] leading-relaxed line-clamp-3">{description}</p>
      )}
      {onNavigate && (
        <button
          onClick={() => onNavigate('market', toCatalogCategory(cat), item.item_name)}
          className="text-[9px] text-[#00f0ff]/50 border border-dashed border-[#00f0ff]/20 px-2 py-0.5 rounded-none hover:text-[#00f0ff]/80 hover:border-[#00f0ff]/40 transition-colors uppercase tracking-[0.12em]"
          style={raj}
        >
          View in Market
        </button>
      )}
    </div>
  );
}

// ── Inventory-driven view (DB source of truth) ─────────────────────────────

interface InventoryRowProps {
  item: InventoryItem;
  onEquip: (id: string, equipped: boolean, slot?: 'head' | 'body' | 'set' | 'left' | 'right') => void;
  onSell: (id: string) => void;
  expanded: boolean;
  onToggle: () => void;
  onNavigate?: GearTabProps['onNavigate'];
  /** Slots already occupied: item_name → set of 'left'|'right' taken by other equipped items */
  takenSlots?: Map<string, Set<string>>;
}

function InventoryRow({ item, onEquip, onSell, expanded, onToggle, onNavigate, takenSlots }: InventoryRowProps) {
  const isEquipped = item.equipped === 1;
  const parsed = safeParseItemData(item.item_data);
  const isAmmo = isAmmoItem(parsed);
  const showQty = item.quantity > 1 || isAmmo;
  // "Either-slot" armor: covers both head and body but is not a set (player picks the slot)
  const isShieldItem = isShieldRow(item, parsed);
  const isEitherSlotArmor = item.item_category === 'armor'
    && !isShieldItem
    && parsed.is_set !== true
    && Array.isArray(parsed.covers)
    && (parsed.covers as string[]).includes('head')
    && (parsed.covers as string[]).includes('body');
  // L/R picker applies to: foundations with max_per_character=2 (Cybereye, Cyberarm, Cyberleg),
  // and all non-foundation options that require a foundation (Chyron, TeleOptics, Virtuality, etc.)
  const isFoundationWithPair = item.item_category === 'cyberware'
    && parsed.foundational === true
    && parsed.max_per_character === 2;
  const isCyberwareOption = item.item_category === 'cyberware'
    && parsed.foundational !== true
    && typeof parsed.requires === 'string';
  const isPairedCyberware = isFoundationWithPair || isCyberwareOption;
  const cyberwareSlot = item.slot as 'left' | 'right' | null | undefined;
  // For foundation L/R guard: disable a side if another item of the same name already occupies it
  const occupied = takenSlots?.get(item.item_name);
  const leftTaken  = isFoundationWithPair && (occupied?.has('left')  ?? false);
  const rightTaken = isFoundationWithPair && (occupied?.has('right') ?? false);
  return (
    <div>
      <div
        className={`flex items-center gap-2 py-2 px-3 rounded-none border transition-colors cursor-pointer ${
          isEquipped
            ? 'border-neon-cyan/25 bg-neon-cyan/5'
            : 'border-border/50 bg-transparent hover:border-border'
        }`}
        onClick={onToggle}
      >
        <CategoryBadge category={effectiveCategory(item)} />
        <span className="flex-1 text-sm text-text truncate min-w-0">{item.item_name}</span>
        <StatChips item={item} />
        <div className="flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
          {showQty && (
            <span
              className="text-[10px] tabular-nums text-neon-cyan/70 px-1"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              ×{item.quantity}
            </span>
          )}
          {!isAmmo && (
            isPairedCyberware && !isEquipped ? (
              // Cyberware L/R slot picker — disabled when that side is already occupied
              <div className="flex gap-0.5">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={leftTaken}
                  className={`h-7 px-1.5 text-[10px] font-semibold transition-colors ${leftTaken ? 'text-[#1e3045] cursor-not-allowed' : 'text-text-muted hover:text-neon-cyan'}`}
                  title={leftTaken ? 'Left slot already occupied' : 'Equip to left slot'}
                  onClick={() => !leftTaken && onEquip(item.id, true, 'left')}
                >
                  L
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={rightTaken}
                  className={`h-7 px-1.5 text-[10px] font-semibold transition-colors ${rightTaken ? 'text-[#1e3045] cursor-not-allowed' : 'text-text-muted hover:text-neon-cyan'}`}
                  title={rightTaken ? 'Right slot already occupied' : 'Equip to right slot'}
                  onClick={() => !rightTaken && onEquip(item.id, true, 'right')}
                >
                  R
                </Button>
              </div>
            ) : isShieldItem ? (
              // Shield: equipping or dropping it takes an Action (Core Rulebook p.723); Drop keeps the item
              <Button
                variant="ghost"
                size="sm"
                className={`h-7 px-2 text-[10px] font-semibold transition-colors ${
                  isEquipped ? 'text-neon-cyan hover:text-neon-cyan/70' : 'text-text-muted hover:text-neon-cyan'
                }`}
                title={isEquipped ? 'Drop shield' : 'Equip shield'}
                onClick={() => onEquip(item.id, !isEquipped)}
              >
                {isEquipped ? 'Drop' : 'Equip'}
              </Button>
            ) : isEitherSlotArmor && !isEquipped ? (
              // Either-slot armor: show HEAD / BODY slot picker instead of generic equip
              <div className="flex gap-0.5">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-[10px] font-semibold text-text-muted hover:text-warning transition-colors"
                  title="Equip to head slot"
                  onClick={() => onEquip(item.id, true, 'head')}
                >
                  H
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-[10px] font-semibold text-text-muted hover:text-warning transition-colors"
                  title="Equip to body slot"
                  onClick={() => onEquip(item.id, true, 'body')}
                >
                  B
                </Button>
              </div>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className={`h-7 w-7 p-0 transition-colors ${
                  isEquipped
                    ? 'text-neon-cyan hover:text-neon-cyan/70'
                    : 'text-text-muted hover:text-neon-cyan'
                }`}
                title={isEquipped ? (cyberwareSlot ? `Unequip (${cyberwareSlot})` : 'Unequip') : 'Equip'}
                onClick={() => onEquip(item.id, !isEquipped)}
              >
                {isEquipped ? <Shield className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
              </Button>
            )
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-text-muted hover:text-neon-cyan"
            onClick={() => onSell(item.id)}
          >
            {item.purchase_price != null ? `${item.purchase_price}eb` : 'Sell'}
          </Button>
        </div>
        {expanded
          ? <ChevronDown className="w-3 h-3 text-[#3a5a6a] shrink-0" />
          : <ChevronRight className="w-3 h-3 text-[#3a5a6a] shrink-0" />
        }
      </div>
      {expanded && <DetailPanel item={item} onNavigate={onNavigate} />}
    </div>
  );
}

// ── Legacy view helpers (for library characters without inventory) ──────────

function isWeaponObject(item: string | CharacterWeapon): item is CharacterWeapon {
  return typeof item !== 'string';
}

function normalizeArmor(armor: CyberpunkCharacter['armor']): {
  head: { current: number; max: number };
  body: { current: number; max: number };
} | null {
  if (!armor) return null;
  return { head: armor.head_sp, body: armor.body_sp };
}

// ── Main component ─────────────────────────────────────────────────────────

export function GearTab({ character, characterId, onNavigate }: GearTabProps) {
  const { items: inventoryItems, balance, fetchInventory, sellItem, setEquipped } = useInventoryStore();
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [equipWarning, setEquipWarning] = useState<string | null>(null);

  useEffect(() => {
    if (characterId) void fetchInventory(characterId);
  }, [characterId, fetchInventory]);

  useEffect(() => { setExpandedId(null); }, [search, activeCategory]);

  const isFiltering = search.trim() !== '' || activeCategory !== 'all';

  const filteredItems = useMemo(() => {
    return inventoryItems.filter(item => {
      const cat = effectiveCategory(item);
      if (activeCategory !== 'all' && cat !== activeCategory) return false;
      if (search.trim()) return item.item_name.toLowerCase().includes(search.toLowerCase());
      return true;
    });
  }, [inventoryItems, search, activeCategory]);

  // Map: item_name → set of L/R slots already occupied by equipped cyberware foundations
  const takenSlots = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const inv of inventoryItems) {
      if (inv.item_category === 'cyberware' && inv.equipped === 1 && inv.slot) {
        if (!map.has(inv.item_name)) map.set(inv.item_name, new Set());
        map.get(inv.item_name)!.add(inv.slot);
      }
    }
    return map;
  }, [inventoryItems]);

  function handleToggle(id: string) {
    setExpandedId(prev => prev === id ? null : id);
  }

  async function handleEquip(inventoryId: string, equipped: boolean, slot?: 'head' | 'body' | 'set' | 'left' | 'right') {
    if (!characterId) return;
    const warnings = await setEquipped(characterId, inventoryId, equipped, slot);
    setEquipWarning(warnings.includes('two_handed_weapon') ? TWO_HANDED_WARNING : null);
  }

  async function handleSell(inventoryId: string) {
    if (!characterId) return;
    await sellItem(characterId, inventoryId);
  }

  // Use DB inventory when available
  if (characterId && inventoryItems.length > 0) {
    const equippedItems = sortItems(
      isFiltering
        ? filteredItems.filter(i => i.equipped === 1)
        // Exclude cyberware + programs from default Equipped view — CyberwareTab and CyberDeckTab own those.
        // Both still appear in Bag (sell-after-mission use case).
        : inventoryItems.filter(i => {
          const cat = effectiveCategory(i);
          return i.equipped === 1 && cat !== 'cyberware' && cat !== 'programs';
        })
    );
    const bagItems = sortItems(
      isFiltering
        ? filteredItems.filter(i => i.equipped === 0)
        : inventoryItems.filter(i => i.equipped === 0)
    );

    return (
      <div className="space-y-3 pt-3">
        {/* Top bar: search + filter chips + balance */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-[#3a5a6a] pointer-events-none" />
              <Input
                className="pl-8 h-7 text-xs bg-[#0a0e14] border-[#00f0ff]/15 text-[#8ab4c4] placeholder:text-[#2a4a5a] focus-visible:ring-[#00f0ff]/20"
                placeholder="Search inventory..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <span
              className="text-xs tabular-nums shrink-0"
              style={{ color: balance !== null ? 'var(--color-amber)' : '#3a5a6a', fontFamily: "'JetBrains Mono', monospace" }}
            >
              {balance !== null ? `${balance}eb` : '--'}
            </span>
          </div>

          {/* Category filter chips */}
          <div className="flex flex-wrap gap-1">
            {FILTER_CATEGORIES.map(({ label, value }) => (
              <button
                key={value}
                onClick={() => setActiveCategory(value)}
                className={`text-[9px] font-semibold tracking-[0.14em] uppercase px-2 py-0.5 rounded-none border transition-colors ${
                  activeCategory === value
                    ? 'border-[#00f0ff]/50 text-[#00f0ff] bg-[#00f0ff]/8'
                    : 'border-[#1a3040] text-[#3a5a6a] hover:text-[#5a8a9a] hover:border-[#2a4a5a]'
                }`}
                style={{ fontFamily: "'Rajdhani', sans-serif" }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {equipWarning && (
          <p className="text-xs text-warning px-1" role="status">{equipWarning}</p>
        )}

        {isFiltering ? (
          /* Flat filtered list */
          <ScanPanel>
            <SectionLabel label="Results" sub={`${filteredItems.length} items`} />
            <div className="px-2 py-2 space-y-1">
              {filteredItems.length === 0 ? (
                <p className="text-xs text-[#2a4a5a] px-1 py-2">No items match</p>
              ) : (
                sortItems(filteredItems).map(item => (
                  <InventoryRow key={item.id} item={item} onEquip={handleEquip} onSell={handleSell} expanded={expandedId === item.id} onToggle={() => handleToggle(item.id)} onNavigate={onNavigate} takenSlots={takenSlots} />
                ))
              )}
            </div>
          </ScanPanel>
        ) : (
          /* Default: Equipped / Bag split */
          <>
            <ScanPanel>
              <SectionLabel label="Equipped" sub={`${equippedItems.length} items`} />
              <div className="px-2 py-2 space-y-1">
                {equippedItems.length === 0 ? (
                  <p className="text-xs text-[#2a4a5a] px-1 py-2">Nothing equipped</p>
                ) : (
                  equippedItems.map(item => (
                    <InventoryRow key={item.id} item={item} onEquip={handleEquip} onSell={handleSell} expanded={expandedId === item.id} onToggle={() => handleToggle(item.id)} onNavigate={onNavigate} takenSlots={takenSlots} />
                  ))
                )}
              </div>
            </ScanPanel>

            {bagItems.length > 0 && (
              <ScanPanel>
                <SectionLabel label="Bag" sub={`${bagItems.length} items`} />
                <div className="px-2 py-2 space-y-1">
                  {bagItems.map(item => (
                    <InventoryRow key={item.id} item={item} onEquip={handleEquip} onSell={handleSell} expanded={expandedId === item.id} onToggle={() => handleToggle(item.id)} onNavigate={onNavigate} takenSlots={takenSlots} />
                  ))}
                </div>
              </ScanPanel>
            )}
          </>
        )}
      </div>
    );
  }

  // ── Legacy fallback for library-only characters ────────────────────────
  const weapons = character.weapons;
  const armor = normalizeArmor(character.armor);
  const gear = (character.gear ?? []).map(g => typeof g === 'string' ? g : g.name);
  const mono = { fontFamily: "'JetBrains Mono', monospace" };
  const raj  = { fontFamily: "'Rajdhani', sans-serif" };

  return (
    <div className="space-y-2 pt-3">

      {/* Weapons */}
      <ScanPanel>
        <SectionLabel label="Weapons" sub={weapons && weapons.length > 0 ? `${weapons.length}` : undefined} />
        <div className="px-3 py-2 space-y-1.5">
          {!weapons || weapons.length === 0 ? (
            <p className="text-[10px] tracking-[0.14em] uppercase text-[#2a4a5a]" style={raj}>No weapons</p>
          ) : (
            weapons.map((item, i) => !isWeaponObject(item) ? (
              <div key={i} className="flex items-center gap-2 min-h-[20px]">
                <span className="text-[#3a6a80] text-[10px]" style={mono}>›</span>
                <span className="text-[11px] text-[#a8c4d4] flex-1" style={mono}>{item}</span>
              </div>
            ) : (
              <div key={i} className="flex items-center gap-2 min-h-[20px] flex-wrap">
                <span className="text-[#3a6a80] text-[10px]" style={mono}>›</span>
                <span className="text-[11px] text-[#a8c4d4] flex-1" style={mono}>{item.name}</span>
                {item.type && <Badge variant="default">{item.type}</Badge>}
                {item.damage && (
                  <span className="text-[10px] font-semibold text-[#f03a47]" style={mono}>{item.damage}</span>
                )}
                {item.ammo && (
                  <span className="text-[10px] text-[#5a8a9a]" style={mono}>{item.ammo}</span>
                )}
              </div>
            ))
          )}
        </div>
      </ScanPanel>

      {/* Armor */}
      <ScanPanel>
        <SectionLabel label="Armor" />
        <div className="px-3 py-2 space-y-2">
          {!armor ? (
            <p className="text-[10px] tracking-[0.14em] uppercase text-[#2a4a5a]" style={raj}>No armor equipped</p>
          ) : (
            (['head', 'body'] as const).map(loc => {
              const sp = armor[loc];
              const pct = sp.max > 0 ? (sp.current / sp.max) * 100 : 0;
              return (
                <div key={loc} className="space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[9px] tracking-[0.16em] uppercase text-[#3a5a6a] capitalize" style={raj}>{loc} SP</span>
                    <span className="text-[10px] tabular-nums text-[#ffb627]" style={mono}>{sp.current} / {sp.max}</span>
                  </div>
                  <div className="h-1.5 w-full bg-[#0f1620] overflow-hidden">
                    <div
                      className="h-full transition-all"
                      style={{ width: `${Math.min(100, pct)}%`, backgroundColor: '#ffb627', boxShadow: '0 0 4px #ffb62750' }}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </ScanPanel>

      {/* Gear */}
      {gear.length > 0 && (
        <ScanPanel>
          <SectionLabel label="Gear" sub={`${gear.length}`} />
          <div className="px-3 py-2 space-y-0.5">
            {gear.map((item, i) => (
              <div key={i} className="flex items-start gap-1.5 min-h-[18px]">
                <span className="text-[#3a6a80] text-[10px] mt-px" style={mono}>›</span>
                <span className="text-[10px] text-[#a8c4d4]" style={mono}>{item}</span>
              </div>
            ))}
          </div>
        </ScanPanel>
      )}

    </div>
  );
}
