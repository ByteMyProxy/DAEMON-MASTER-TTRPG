import { SellDialog } from '../SellDialog';
import { useGmControlledSheet } from '../GmControl';
import { useEffect, useState, useMemo } from 'react';
import { Shield, ShieldOff, Search, ChevronDown, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { CyberpunkCharacter, CharacterWeapon } from '@shared/types/character';
import { useInventoryStore, type EquipSlot, type InventoryItem } from '@/state/inventoryStore';
import { getWeaponByName, getCyberwareByName, getAmmunition, getWeapons, getArmor, getProgramByName, getVehicles, getEconomy } from '@shared/data/GameDataLoader';
import type { Weapon, Armor, Cyberware, NetrunnerProgram, Vehicle } from '@shared/types/gamedata';
import { useCombatStore } from '@/state/combatStore';
import { useCatalogStore } from '@/state/catalogStore';
import { safeParseItemData, detailStatRows, detailDescription, detailRules, armorSlotChoice } from './gearDetail';
import { findCatalogByName } from '../create/compliance';
import type { ValidTab } from '../CharacterSheet';
import { ScanPanel, SectionLabel } from '@/components/ui/scan-panel';
import { coatedWith, heldIn, vialPoison } from '@shared/data/cyberweapon';
import { shieldRowHp, TWO_HANDED_WARNING } from '@shared/data/shields';
import { isDropped } from '@shared/combat/aimedShot';
import { GM_GRANTED_KEY } from '@shared/data/gmGrant';
import { batteryOf, batteryStatus, packBattery, shotsLeft } from '@shared/data/battery';
import { attachedMelee, endsConcealment, feedWith, fittedOn, underbarrelOf } from '@shared/data/attachments';
import { MotorpoolPanel, VehicleUpgradeLine } from './VehicleUpgrades';
import { isFamily, upgradeOf } from '@shared/data/vehicleUpgrades';
import { gunSeat, onboardWeapon, readVehicleWeapon } from '@shared/data/vehicleWeapons';
import { AttachmentLine } from './AttachmentLine';
import { WornHostLine } from './WornHostLine';
import { wornHost } from '@/lib/wornHosts';
import { useFrames } from '@/lib/frames';
import { frameLine } from '@shared/data/linearFrame';
import { characterChanged } from '@/lib/campaignCharacter';
import { gloveSide } from '@shared/data/wornHosts';
import { attachmentEntry, useFitted } from '@/lib/attachments';
import { ammoChoices, ammoName, inWeapon, isFired, loadedRows, roundsOf } from '@shared/data/magazine';
import { looseVials } from '@/lib/vials';
import { readShorted } from '@shared/data/cyberwareCondition';
import { EmpLine } from '@/components/combat/Emp';
import { CoatLine } from '@/components/combat/CoatLine';
import { KeyLine } from '@/components/combat/KeyLine';
import { MagazineLine } from '@/components/combat/MagazineLine';
import { isUnpricedKey } from '@shared/data/unpricedKey';
import { ammoHoldingText } from '@shared/data/ammoUnit';
import { weaponRowFacts } from '@shared/combat/derivedStats';
import { vehicleEffects } from '@shared/data/vehicleEffects';
import { sdpText, vehicleState } from '@shared/data/vehicleState';
import { roomsName, roomsOf } from '@shared/data/vehicles';
import { boughtQuality, qualityName } from '@shared/data/weaponQuality';
import { parseJsonObject } from '@shared/utils/rawObject';
import { classifyDeckRow } from './deckView';
import { isEquippableCategory, normalizeCategory, toCatalogCategory } from './gearCategory';

interface GearTabProps {
  /** Of the character on the sheet; none for a library character, who has no Fixer to sell to. */
  campaignId?: string;
  character: CyberpunkCharacter;
  characterId?: string;
  onNavigate?: (tab: ValidTab, category?: string, search?: string, foundation?: string) => void;
}

// ── Category presentation ──────────────────────────────────────────────────

const CATEGORY_STYLE: Record<string, { label: string; className: string }> = {
  weapon:    { label: 'Weapon',    className: 'text-danger   border-danger/40   bg-danger/10'   },
  armor:     { label: 'Armor',     className: 'text-warning  border-warning/40  bg-warning/10'  },
  cyberware: { label: 'Cyberware', className: 'text-neon-cyan border-neon-cyan/40 bg-neon-cyan/10' },
  programs:  { label: 'Program',   className: 'text-neon-green border-neon-green/40 bg-neon-green/10' },
  gear:      { label: 'Gear',      className: 'text-text-muted border-border    bg-surface-elevated' },
  attachment:{ label: 'Attach',    className: 'text-warning  border-warning/40  bg-warning/10'  },
  vehicles:  { label: 'Vehicle',   className: 'text-neon-cyan border-neon-cyan/40 bg-neon-cyan/10' },
};

// ── Category normalisation ─────────────────────────────────────────────────
// normalizeCategory / toCatalogCategory / isEquippableCategory live in ./gearCategory (pure, tested)

const FILTER_CATEGORIES = [
  { label: 'ALL',      value: 'all'      },
  { label: 'WEAPONS',  value: 'weapon'   },
  { label: 'ARMOR',    value: 'armor'    },
  { label: 'AMMO',     value: 'ammo'     },
  { label: 'ATTACH',   value: 'attachment' },
  { label: 'CYBERWARE',value: 'cyberware'},
  { label: 'GEAR',     value: 'gear'     },
  { label: 'FASHION',  value: 'fashion'  },
  { label: 'PROGRAMS', value: 'programs' },
  { label: 'VEHICLES', value: 'vehicles' },
] as const;

// Priority index derived from chip order (skipping 'all')
const CATEGORY_ORDER: Record<string, number> = Object.fromEntries(
  FILTER_CATEGORIES.filter(c => c.value !== 'all').map((c, i) => [c.value, i])
);

// ── Safe item_data parsing ─────────────────────────────────────────────────

// safeParseItemData lives in ./gearDetail (shared with the CyberDeck tab)

/** Catalog entry for a normalised category, or undefined (the row then falls back to its stored item_data). */
function catalogEntryFor(cat: string, name: string): Weapon | Armor | Cyberware | NetrunnerProgram | Vehicle | undefined {
  if (cat === 'weapon') return getWeaponByName(name);
  if (cat === 'armor') return getArmor().find(a => a.name === name);
  if (cat === 'cyberware') return getCyberwareByName(name);
  if (cat === 'programs') return getProgramByName(name);
  if (cat === 'vehicles') return getVehicles().find(v => v.name === name); // #588
  return undefined;
}

/**
 * Catalog entry re-read when the catalog snapshot changes. An `unpriced:` row (#473, a creation purchase the catalog
 * lacked) never gets one, even after a later import names it (S3): it shows its stored item_data only.
 */
function useCatalogEntry(cat: string, item: Pick<InventoryItem, 'item_name' | 'item_key'>) {
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const unpriced = isUnpricedKey(item.item_key);
  const name = item.item_name;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  return useMemo(() => (unpriced ? undefined : catalogEntryFor(cat, name)), [cat, name, unpriced, catalogVersion]);
}

function isAmmoItem(parsed: Record<string, unknown>): boolean {
  // compatible_ammo_types exists exclusively on ammunition items (ammunition.json), not on weapons
  return Array.isArray(parsed.compatible_ammo_types);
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
  const catalogEntry = useCatalogEntry(cat, item);
  const rows = useInventoryStore((s) => (cat === 'vehicles' ? s.items : NO_ITEMS));
  const mono = { fontFamily: "'JetBrains Mono', monospace" };

  if (cat === 'weapon') {
    // Catalog is authoritative; item_data is fallback for market-only items
    const entry = catalogEntry as Weapon | undefined;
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

  if (cat === 'vehicles') { // #588
    const state = vehicleState(item.item_data, catalogEntry ?? null, vehicleEffects(item.id, rows, getEconomy()));
    return state && <span className={`text-[10px] shrink-0 font-semibold ${state.destroyed ? 'text-danger' : state.damage ? 'text-warning' : 'text-text-muted'}`} style={mono}>{sdpText(state)}{state.destroyed && ': cannot move, no cover'}</span>;
  }

  if (cat === 'armor') {
    const p = safeParseItemData(item.item_data);
    // Shield rows (HP, no SP; Core Rulebook p.723/p.725): HP from the row's own item data
    const shield = shieldRowHp({ item_category: item.item_category, item_data: p });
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
    const entry = catalogEntry as Armor | undefined;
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
    const entry = catalogEntry as Cyberware | undefined;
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
    const entry = catalogEntry as NetrunnerProgram | undefined;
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

  const entry = useCatalogEntry(cat, item);

  const p = safeParseItemData(item.item_data);
  const description = detailDescription(entry, p);
  const fitted = useFitted(item);
  const inImplant = useHolderName(item) !== null; // #604: a popup option is concealed with whatever is on its weapon (Core PDF p.366)

  function StatRow({ label, value }: { label: string; value: React.ReactNode }) {
    return (
      <div className="flex items-baseline gap-2">
        <span className="text-[9px] uppercase tracking-[0.12em] text-[#3a5a6a] w-16 shrink-0" style={raj}>{label}</span>
        <span className="text-[10px] text-[#8ab4c4]" style={mono}>{value}</span>
      </div>
    );
  }

  const rows: React.ReactNode[] = [];
  const shield = shieldRowHp({ item_category: item.item_category, item_data: p });
  if (shield) {
    rows.push(<StatRow key="hp" label="HP" value={`${shield.current}/${shield.max}${shield.destroyed ? ' destroyed' : ''}`} />);
  }
  for (const r of detailStatRows(cat, entry, p, cat !== 'weapon' || fitted.length === 0 ? {} : {
    magazine: feedWith(entry as Weapon | undefined, fitted.map((f) => f.entry))?.size, notConcealable: !inImplant && fitted.some((f) => endsConcealment(f.entry)),
  })) {
    rows.push(<StatRow key={r.key} label={r.label} value={r.value} />);
  }
  if (item.purchase_price != null)
    rows.push(<StatRow key="val" label="Paid" value={`${item.purchase_price}eb${item.quantity > 1 ? ' each' : ''}`} />);

  return (
    <div className="mt-0.5 mx-1 px-3 py-2.5 rounded-none border border-[#00f0ff]/10 bg-[#00f0ff]/3 space-y-2">
      {rows.length > 0 && (
        <div className="grid grid-cols-2 gap-x-6 gap-y-0.5">
          {rows}
        </div>
      )}
      {cat === 'weapon' && detailRules(entry).map((r) => <p key={r} className="text-[10px] text-text-muted leading-relaxed">{r}</p>)}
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

const NO_ITEMS: readonly InventoryItem[] = [];

interface InventoryRowProps {
  campaignId?: string;
  item: InventoryItem;
  onEquip: (id: string, equipped: boolean, slot?: EquipSlot) => void;
  stats: CyberpunkCharacter['stats'] | undefined;
  character: CyberpunkCharacter;
  onSell: (item: InventoryItem) => void;
  expanded: boolean;
  onToggle: () => void;
  onNavigate?: GearTabProps['onNavigate'];
}

/** #552: the implant a row is in, or the weapon a round is in (#522) or an attachment is on (#604), or the vehicle it is part of (#592, #594); its link counts only while that is owned. */
function useHolderName(item: InventoryItem): string | null {
  return useInventoryStore((s) => (fittedOn(item, s.items) ?? gunSeat(item, s.items)?.vehicle)?.item_name ?? s.items.find((i) => (i.item_category === 'cyberware' && i.id === heldIn(item.item_data))
    || (item.item_category === 'ammunition' && i.id === inWeapon(item.item_data)))?.item_name ?? null);
}

/** #594: the weapon that an upgrade on a vehicle is; null for any other row. */
function onboardOf(item: InventoryItem, rows: readonly InventoryItem[]) {
  const upgrade = item.item_category === 'gear' && gunSeat(item, rows) ? upgradeOf(item, getEconomy()) : undefined;
  const spec = upgrade && readVehicleWeapon(upgrade);
  return spec?.kind === 'onboard' ? onboardWeapon(spec, getWeapons()) : null;
}

/** #522: a weapon's magazine as the server reads it, or that of a fitted underbarrel (#606) or an onboard weapon (#594); null for a row without one. */
function useMagazine(item: InventoryItem, entry: unknown) {
  const rows = useInventoryStore((s) => s.items);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  return useMemo(() => {
    const on = fittedOn(item, rows);
    const onboard = onboardOf(item, rows);
    if (effectiveCategory(item) !== 'weapon' && !on && !onboard) return null;
    const battery = on || onboard ? undefined : batteryOf(entry);
    if (battery) return { ...batteryStatus(item.item_data, (entry as Weapon).name, battery, rows), loaded: undefined }; // #603
    const feed = onboard ? onboard.feed : on ? underbarrelOf(attachmentEntry(item), getWeapons())?.feed : feedWith(entry as Weapon | undefined, rows.filter((r) => fittedOn(r, [item])).map(attachmentEntry));
    const inside = loadedRows(rows, item.id);
    if (!feed?.size && inside.length === 0) return null;
    const ammunition = getAmmunition();
    return {
      rounds: { count: inside.reduce((sum, r) => sum + roundsOf(r), 0), size: feed?.size ?? null },
      loaded: inside[0] && ammoName(inside[0]),
      loads: !feed?.size ? [] : ammoChoices(feed, rows, (row) => (isUnpricedKey(row.item_key) ? undefined
        : findCatalogByName(ammunition, row.item_name) as unknown as Record<string, unknown> | undefined)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  }, [item, entry, rows, catalogVersion]);
}

/** #603: what is left in a spare battery pack, since two of them look the same; null for any other row. */
function usePackCharge(item: InventoryItem): string | null {
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  return useMemo(() => {
    const battery = packBattery(item, getWeapons());
    return battery ? `${shotsLeft(item.item_data, battery)}/${battery.shots} shots` : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  }, [item, catalogVersion]);
}

/** #600: what is on a Light Melee Weapon, and the vials that can go on it; null for any other row. */
function useCoat(item: InventoryItem, entry: unknown) {
  const rows = useInventoryStore((s) => s.items);
  return useMemo(() => {
    const coat = coatedWith(item.item_data);
    const light = fittedOn(item, rows) ? attachedMelee(attachmentEntry(item)) === 'light' // #604: a bayonet
      : effectiveCategory(item) === 'weapon' && !isUnpricedKey(item.item_key) && (entry as Weapon | undefined)?.melee_class === 'light' && vialPoison(item.item_name) === null;
    if (item.item_category === 'cyberware' || (coat === null && !light)) return null;
    const vials = looseVials(rows);
    return coat === null && vials.length === 0 ? null : { coat, vials };
  }, [item, entry, rows]);
}

function InventoryRow({ campaignId, item, stats, character, onEquip, onSell, expanded, onToggle, onNavigate }: InventoryRowProps) {
  const isEquipped = item.equipped === 1;
  const parsed = safeParseItemData(item.item_data);
  const isAmmo = isAmmoItem(parsed);
  const showQty = item.quantity > 1 || isAmmo;
  // #474: an ammunition purchase records its type and rounds per purchase; show the rounds held
  const holding = isAmmo ? ammoHoldingText(parsed, item.quantity) : null;
  // #474 A5: attachments are fitted, not equipped (the server refuses); no Equip for them or for ammunition
  const canEquip = isEquippableCategory(effectiveCategory(item), classifyDeckRow(item, getProgramByName) === 'cyberdeck') && upgradeOf(item, getEconomy()) === undefined; // #592
  // "Either-slot" armor: may be worn on head or body (player picks the slot); the live catalog entry decides first (#270)
  const armorEntry = useCatalogEntry('armor', item);
  const isShieldItem = shieldRowHp({ item_category: item.item_category, item_data: parsed }) !== null;
  const isEitherSlotArmor = item.item_category === 'armor'
    && !isShieldItem
    && armorSlotChoice(parsed, armorEntry) === 'either';
  // Cyberware install state is owned by the Cyberware tab (#288): no equip or sell here.
  const isCyberware = item.item_category === 'cyberware';
  const holder = useHolderName(item);
  const onVehicle = useInventoryStore((s) => gunSeat(item, s.items) !== null); // #592, #594
  const gmControlled = useGmControlledSheet(); // #557
  const onTheGround = !isEquipped && isDropped(parsed); // #521
  const gunOnTheGround = useInventoryStore((s) => { const on = fittedOn(item, s.items); return on !== null && on.equipped !== 1 && isDropped(safeParseItemData(on.item_data)); }); // #606
  const fired = isFired(item.item_data); // #522
  const entry = useCatalogEntry(effectiveCategory(item), item);
  const host = useMemo(() => wornHost(item), [item, entry]); // eslint-disable-line react-hooks/exhaustive-deps -- #609; `entry` changes with the catalog
  const glove = gloveSide(item);
  const frame = useFrames(item.character_id, useInventoryStore((s) => (isEquipped && item.item_category === 'gear' ? s.items : NO_ITEMS))).find((f) => isEquipped && f.id === item.id); // #610
  const magazine = useMagazine(item, entry);
  const packCharge = usePackCharge(item);
  const coat = useCoat(item, entry);
  // #602: a reload that takes several Actions, as the running fight counts them, and the biometric key
  const reload = useCombatStore((s) => (s.status?.inventory_character_id === item.character_id ? s.status.weapons?.find((w) => w.inventory_id === item.id)?.reload : undefined));
  const facts = effectiveCategory(item) === 'weapon' && entry ? weaponRowFacts(parseJsonObject(item.item_data), entry as unknown as Record<string, unknown>) : undefined;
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
        <span className="flex-1 text-sm text-text truncate min-w-0">
          {effectiveCategory(item) === 'weapon' ? qualityName(item.item_name, boughtQuality(parsed)) : roomsName(item.item_name, effectiveCategory(item) === 'vehicles' ? roomsOf(parsed) : null)}
          {isUnpricedKey(item.item_key) && <span className="ml-1.5 text-[10px] text-warning font-mono">(not in catalog)</span>}
          {parsed[GM_GRANTED_KEY] === true && <span className="ml-1.5 text-[10px] text-text-muted font-mono">(from the GM)</span>}
          {fired && <span className="ml-1.5 text-[10px] text-warning font-mono">(shot: found again after the fight)</span>}
          {readShorted(parsed) && <span className="ml-1.5 text-[10px] text-warning font-mono">(shorted out)</span>}
          {isFamily(parsed) && <span className="ml-1.5 text-[10px] text-text-muted font-mono">(the Family's)</span>}
          {onTheGround && <span className="ml-1.5 text-[10px] text-warning font-mono">(on the ground)</span>}
          {glove && <span className="ml-1.5 text-[10px] text-neon-cyan font-mono">(on the {glove} arm)</span>}
        </span>
        <StatChips item={item} />
        {packCharge && <span className="text-[10px] shrink-0 font-mono text-text-muted">{packCharge}</span>}
        {magazine && (
          <span className={`text-[10px] shrink-0 font-mono ${magazine.rounds.count === 0 ? 'text-warning' : 'text-text-muted'}`}>
            {magazine.rounds.count}{magazine.rounds.size === null ? '' : `/${magazine.rounds.size}`}{'battery' in magazine ? ' shots' : magazine.loaded ? ` ${magazine.loaded}` : ' empty'}
          </span>
        )}
        <div className="flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
          {showQty && (
            <span
              className="text-[10px] tabular-nums text-neon-cyan/70 px-1"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              ×{item.quantity}{holding !== null && ` (${holding})`}
            </span>
          )}
          {holder !== null && <span className="text-[10px] text-text-muted font-mono px-1">{item.item_category === 'weapon-attachments' || onVehicle ? 'On' : 'In'} {holder}</span>}
          {holder !== null && !isShieldItem ? null : isCyberware ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[10px] text-text-muted hover:text-neon-cyan"
              onClick={() => onNavigate?.('cyberware')}
            >
              Install from the Cyberware tab
            </Button>
          ) : canEquip && (
            onTheGround ? (
              <Button
                variant="ghost" size="sm" className="h-7 px-2 text-[10px] font-semibold text-text-muted hover:text-neon-cyan"
                title="An Action in combat" disabled={gmControlled} onClick={() => onEquip(item.id, true)}
              >
                Pick up
              </Button>
            ) : isShieldItem ? (
              // Shield: equipping or dropping it takes an Action (Core Rulebook p.723); Drop keeps the item
              <Button
                variant="ghost"
                size="sm"
                className={`h-7 px-2 text-[10px] font-semibold transition-colors ${
                  isEquipped ? 'text-neon-cyan hover:text-neon-cyan/70' : 'text-text-muted hover:text-neon-cyan'
                }`}
                title={isEquipped ? 'Drop shield' : 'Equip shield'}
                disabled={gmControlled}
                onClick={() => onEquip(item.id, !isEquipped)}
              >
                {isEquipped ? 'Drop' : 'Equip'}
              </Button>
            ) : host?.kind === 'arm' && glove === null ? (
              // #609: a glove goes on one arm, an Action in combat (Core PDF p.348)
              <div className="flex gap-0.5">
                {(['left', 'right'] as const).map((side) => (
                  <Button
                    key={side} variant="ghost" size="sm" className="h-7 px-1.5 text-[10px] font-semibold text-text-muted hover:text-warning transition-colors"
                    title={`Put it on the ${side} arm: an Action in combat; the options in that arm do not work under it`} disabled={gmControlled} onClick={() => onEquip(item.id, true, side)}
                  >
                    {side === 'left' ? 'Left' : 'Right'}
                  </Button>
                ))}
              </div>
            ) : isEitherSlotArmor && !isEquipped ? (
              // Either-slot armor: show HEAD / BODY slot picker instead of generic equip
              <div className="flex gap-0.5">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-[10px] font-semibold text-text-muted hover:text-warning transition-colors"
                  title="Equip to head slot"
                  disabled={gmControlled}
                  onClick={() => onEquip(item.id, true, 'head')}
                >
                  H
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-1.5 text-[10px] font-semibold text-text-muted hover:text-warning transition-colors"
                  title="Equip to body slot"
                  disabled={gmControlled}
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
                title={isEquipped ? 'Unequip' : 'Equip'}
                disabled={gmControlled}
                onClick={() => onEquip(item.id, !isEquipped)}
              >
                {isEquipped ? <Shield className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
              </Button>
            )
          )}
          {!isCyberware && holder === null && !fired && !isFamily(parsed) && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-text-muted hover:text-neon-cyan"
              onClick={() => onSell(item)}
            >
              Sell
            </Button>
          )}
        </div>
        {expanded
          ? <ChevronDown className="w-3 h-3 text-[#3a5a6a] shrink-0" />
          : <ChevronRight className="w-3 h-3 text-[#3a5a6a] shrink-0" />
        }
      </div>
      {expanded && magazine && !onTheGround && !gunOnTheGround && (
        <div className="mt-0.5 mx-1 px-3 py-1.5">
          <MagazineLine characterId={item.character_id} weaponId={item.id} disabled={gmControlled} reload={reload} {...magazine} />
        </div>
      )}
      {frame && <p className={`mx-4 py-1 text-xs ${frame.working ? 'text-muted-foreground' : 'text-warning'}`}>{frameLine(frame)}</p>}
      {expanded && <WornHostLine campaignId={campaignId} item={item} stats={stats} disabled={gmControlled} />}
      {expanded && effectiveCategory(item) === 'weapon' && !host && !onTheGround && <AttachmentLine campaignId={campaignId} weapon={item} entry={entry as Weapon | undefined} builtIn={holder !== null && !onVehicle} disabled={gmControlled} />}
      {expanded && effectiveCategory(item) === 'vehicles' && <VehicleUpgradeLine campaignId={campaignId} vehicle={item} entry={entry as Vehicle | undefined} character={character} disabled={gmControlled} />}
      {expanded && facts?.own?.needsKey && !onTheGround && (
        <div className="mt-0.5 mx-1 px-3 py-1.5">
          <KeyLine characterId={item.character_id} weaponId={item.id} isSet={facts.keyed === true} disabled={gmControlled} />
        </div>
      )}
      {expanded && coat && !onTheGround && (
        <div className="mt-0.5 mx-1 px-3 py-1.5">
          <CoatLine characterId={item.character_id} weaponId={item.id} disabled={gmControlled} {...coat} />
        </div>
      )}
      {expanded && <EmpLine item={item} />}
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

export function GearTab({ campaignId, ...props }: GearTabProps) {
  const [selling, setSelling] = useState<{ id: string; name: string } | null>(null);
  return (
    <>
      <GearList {...props} campaignId={campaignId} onSell={(item) => setSelling({ id: item.id, name: item.item_name })} />
      {props.characterId && <div className="mt-3"><MotorpoolPanel character={props.character} characterId={props.characterId} /></div>}
      {/* Here, not in the list, whose rows change with the sale (#621) */}
      {selling && props.characterId && <SellDialog key={selling.id} item={selling} characterId={props.characterId} campaignId={campaignId} onClose={() => setSelling(null)} />}
    </>
  );
}

function GearList({ campaignId, character, characterId, onNavigate, onSell }: GearTabProps & { onSell: (item: InventoryItem) => void }) {
  const { items: inventoryItems, balance, fetchInventory, setEquipped } = useInventoryStore();
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [equipWarning, setEquipWarning] = useState<string | null>(null);
  const [equipError, setEquipError] = useState<string | null>(null);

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

  function handleToggle(id: string) {
    setExpandedId(prev => prev === id ? null : id);
  }

  async function handleEquip(inventoryId: string, equipped: boolean, slot?: EquipSlot) {
    if (!characterId) return;
    setEquipError(null);
    try {
      const warnings = await setEquipped(characterId, inventoryId, equipped, slot);
      setEquipWarning(warnings.includes('two_handed_weapon') ? TWO_HANDED_WARNING : null);
    } catch (err) {
      setEquipError(err instanceof Error ? err.message : 'Failed'); // e.g. no Action left to pick something up (#521)
    }
    const row = inventoryItems.find((i) => i.id === inventoryId);
    if (campaignId !== undefined && row && wornHost(row)) await characterChanged(campaignId).catch(() => undefined); // #609: its options may add to Skills
    // #520: an open Attack form reads weapons, armor and free hands from the combat status, and the Action from the encounter (#521)
    const { status, statusFor, fetchStatus, fetchEncounter } = useCombatStore.getState();
    if (statusFor && status?.inventory_character_id === characterId) {
      void fetchStatus(statusFor);
      void fetchEncounter(statusFor);
    }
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

        {equipError && <p className="text-xs text-danger px-1" role="alert">{equipError}</p>}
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
                  <InventoryRow
                    stats={character.stats} character={character} key={item.id} campaignId={campaignId} item={item} onEquip={handleEquip} onSell={onSell} expanded={expandedId === item.id} onToggle={() => handleToggle(item.id)} onNavigate={onNavigate} />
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
                    <InventoryRow
                    stats={character.stats} character={character} key={item.id} campaignId={campaignId} item={item} onEquip={handleEquip} onSell={onSell} expanded={expandedId === item.id} onToggle={() => handleToggle(item.id)} onNavigate={onNavigate} />
                  ))
                )}
              </div>
            </ScanPanel>

            {bagItems.length > 0 && (
              <ScanPanel>
                <SectionLabel label="Bag" sub={`${bagItems.length} items`} />
                <div className="px-2 py-2 space-y-1">
                  {bagItems.map(item => (
                    <InventoryRow
                    stats={character.stats} character={character} key={item.id} campaignId={campaignId} item={item} onEquip={handleEquip} onSell={onSell} expanded={expandedId === item.id} onToggle={() => handleToggle(item.id)} onNavigate={onNavigate} />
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
                <span className="text-[11px] text-[#a8c4d4] flex-1" style={mono}>{qualityName(item.name, item.quality)}</span>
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
