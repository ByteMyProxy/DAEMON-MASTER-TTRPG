import { exoticRuleLines } from '@shared/combat/exoticRules';
import { useState, useMemo } from 'react';
import { Plus, X, Check, ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { CreationBudgets } from './CreationBudgets';
import { KitPanel } from './KitPanel';
import { CatalogCard } from './CatalogCard';
import { ComplianceBadge } from './ComplianceBadge';
import { LuxuryTag } from './LuxuryTag';
import { isLuxuryItem, LUXURY_CAUTION } from '@shared/data/priceCategory';
import { getEconomy } from '@shared/data/GameDataLoader';
import { otherQualities, pricedAs, qualityName, type BoughtQuality } from '@shared/data/weaponQuality';
import {
  computeEquipmentBudget,
  findCatalogByName,
  fashionMoneyLeft,
  wizardMoney,
  getAffordabilityVariant,
} from './compliance';
import { WeaponTooltip } from './ItemTooltip';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { useWizardCatalog } from './useWizardCatalog';
import { catalogAvailability } from './wizardCatalog';
import { programSlots } from './slotCount';
import { fashionColumnOf, fashionColumns } from './fashionGrid';
import type { StepProps } from './WizardShell';
import type { CharacterWeapon, GearItem } from '@shared/types/character';
import type { Weapon, NetrunnerProgram, Gear, Fashion, Ammunition, WeaponAttachment } from '@shared/types/gamedata';
import { CREATION_AMMO_CATEGORY, CREATION_ATTACHMENT_CATEGORY, creationQty } from '@shared/data/creationPurchases';
import { ammoRoundsPerPurchase, ammoTypeText, ammoUnitText, purchasableAmmoTypes, type AmmoType } from '@shared/data/ammoUnit';
import { gearLineKey } from './gearQuantity';
import { ShopRow, SelectedGear } from './GearShop';

/* ─── CONSTANTS ─── */

const WEAPON_TYPE_ORDER = ['melee', 'ranged', 'exotic'];
const WEAPON_TYPE_LABELS: Record<string, string> = {
  ranged: 'Ranged',
  melee: 'Melee',
  exotic: 'Exotic',
};

/** #474: catalog gear categories that name the new purchase lists; the ordinary gear Add sends them as plain Gear. */
const RESERVED_GEAR_CATEGORIES: ReadonlySet<string> = new Set([CREATION_AMMO_CATEGORY, CREATION_ATTACHMENT_CATEGORY]);
const gearAddCategory = (category: string): string => (RESERVED_GEAR_CATEGORIES.has(category) ? 'Gear' : category);

/** One purchasable (ammunition row, type) line. */
interface AmmoLine { row: Ammunition; type: AmmoType; unitText: string }

/** The shop tab that lists a gear entry. */
type GearTabId = 'gear' | 'ammo' | 'attachments';
const gearTabOf = (e: string | GearItem): GearTabId => {
  if (typeof e === 'string') return 'gear';
  if (e.category === CREATION_AMMO_CATEGORY) return 'ammo';
  return e.category === CREATION_ATTACHMENT_CATEGORY ? 'attachments' : 'gear';
};

const ofSource = (row: object, source: string): boolean => (row as Record<string, unknown>).source === source;

/* ─── COMPONENT ─── */

export function StepGearWeapons({ state, dispatch, warnings }: StepProps) {
  const { catalog, status, snapshotVersion } = useWizardCatalog();
  const [gearSearch, setGearSearch] = useState('');
  const [collapsedWeaponTypes, setCollapsedWeaponTypes] = useState<Set<string>>(new Set());

  // One shared catalog snapshot (also used by compliance pricing), re-read on every new snapshot.
  const weaponsCatalog = catalog.weapons;
  const programsCatalog = catalog.programs;
  const gearCatalog = catalog.gear;
  const fashionCatalog = catalog.fashion;
  const ammoCatalog = catalog.ammunition;
  const attachmentCatalog = catalog.weaponAttachments;
  const sourceFiltered = state.sourcebookFilter !== 'all';

  // snapshotVersion: computeEquipmentBudget prices from the snapshot, so a new snapshot re-prices the same state.
  const budget = useMemo(() => computeEquipmentBudget(state), [state, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const remaining = wizardMoney(state).equipment - budget.spent;
  const fashionRemaining = fashionMoneyLeft(state, budget);

  /* ── Weapons ── */

  const weapons = useMemo(() => {
    if (state.sourcebookFilter === 'all') return weaponsCatalog;
    return weaponsCatalog.filter((w) => w.source === state.sourcebookFilter);
  }, [weaponsCatalog, state.sourcebookFilter]);

  const groupedWeapons = useMemo(() => {
    // F1: null-prototype map — catalog strings are used as keys
    const groups = Object.create(null) as Record<string, Weapon[]>;
    weapons.forEach((w) => {
      if (!groups[w.type]) groups[w.type] = [];
      groups[w.type].push(w);
    });
    return groups;
  }, [weapons]);

  const selectedWeapons = (state.character.weapons || []).filter(
    (w): w is CharacterWeapon => typeof w !== 'string'
  );

  const economy = useMemo(() => getEconomy(), [snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleAddWeapon = (w: Weapon, quality?: BoughtQuality) => {
    dispatch({
      type: 'ADD_WEAPON',
      weapon: { name: w.name, type: w.type, damage: w.damage ?? '', ammo: w.magazine, equipped: true, ...(quality ? { quality } : {}) },
    });
  };

  /* ── Gear ── */

  const filteredGear = useMemo(() => {
    const q = gearSearch.toLowerCase().trim();
    let items: Gear[] = state.sourcebookFilter === 'all'
      ? gearCatalog
      : gearCatalog.filter((g) => g.source === state.sourcebookFilter);
    if (q) items = items.filter(
      (g) => g.name.toLowerCase().includes(q) || g.category.toLowerCase().includes(q)
    );
    return items;
  }, [gearCatalog, gearSearch, state.sourcebookFilter]);

  const groupedGear = useMemo(() => {
    // F1: null-prototype map — catalog strings are used as keys
    const groups = Object.create(null) as Record<string, Gear[]>;
    filteredGear.forEach((g) => {
      if (!groups[g.category]) groups[g.category] = [];
      groups[g.category].push(g);
    });
    return groups;
  }, [filteredGear]);

  // Purchases per line (category, canonical name, ammunition type)
  const gear = state.character.gear || [];
  const boughtQuantities = useMemo(
    () => new Map(gear.flatMap((g) => (typeof g === 'string' ? [] : [[gearLineKey(g), creationQty(g)] as const]))),
    [gear],
  );
  /** A catalog line: Add buys one more of `item`. */
  const shopLine = (item: GearItem) => ({
    affordability: getAffordabilityVariant(item.cost, remaining),
    quantity: boughtQuantities.get(gearLineKey(item)) ?? 0,
    onAdd: () => dispatch({ type: 'ADD_GEAR', item }),
  });

  /* ── Ammunition and attachments (#474) ── */

  // One line per (row, purchasable type); a row with no purchasable type has no line (#252)
  const ammoLines = useMemo(() => {
    const rows = sourceFiltered ? ammoCatalog.filter((a) => ofSource(a, state.sourcebookFilter)) : ammoCatalog;
    const lines: AmmoLine[] = [];
    for (const row of rows) {
      const rec = row as unknown as Record<string, unknown>;
      for (const type of purchasableAmmoTypes(rec)) {
        lines.push({ row, type, unitText: ammoUnitText(ammoRoundsPerPurchase(rec, type)!) });
      }
    }
    return lines;
  }, [ammoCatalog, sourceFiltered, state.sourcebookFilter]);

  const attachments = useMemo(
    () => (sourceFiltered ? attachmentCatalog.filter((a) => ofSource(a, state.sourcebookFilter)) : attachmentCatalog),
    [attachmentCatalog, sourceFiltered, state.sourcebookFilter],
  );

  /**
   * Catalog charge (price x purchases) and unit of a selected line, as the server resolves it: display only, the
   * budget comes from compliance. An attachment the attachment list lacks is bought as gear (A2).
   */
  const linePrice = (item: GearItem, qty: number): { total: number; unit?: string } | null => {
    if (item.category === CREATION_AMMO_CATEGORY) {
      const row = findCatalogByName(ammoCatalog, item.name);
      const rounds = row ? ammoRoundsPerPurchase(row as unknown as Record<string, unknown>, item.ammo_type) : null;
      return row && rounds !== null ? { total: row.cost * qty, unit: ammoUnitText(rounds) } : null;
    }
    const row = (item.category === CREATION_ATTACHMENT_CATEGORY ? findCatalogByName(attachmentCatalog, item.name) : undefined)
      ?? findCatalogByName(gearCatalog, item.name);
    return row ? { total: row.cost * qty } : null;
  };
  const selectedGear = (tab: GearTabId) => (
    <SelectedGear gear={gear} shows={(e) => gearTabOf(e) === tab} priceOf={linePrice} dispatch={dispatch} />
  );
  const boughtCount = (tab: GearTabId): number =>
    gear.reduce((n, e) => (gearTabOf(e) === tab ? n + (typeof e === 'string' ? 1 : creationQty(e)) : n), 0);

  /* ── Fashion matrix ── */

  const filteredFashion = useMemo(() => {
    if (state.sourcebookFilter === 'all') return fashionCatalog;
    return fashionCatalog.filter((f) => f.source === state.sourcebookFilter);
  }, [fashionCatalog, state.sourcebookFilter]);

  // Dynamic style rows derived from catalog — DLC expansion is automatic
  const fashionStyles = useMemo(
    () => [...new Set(filteredFashion.map((f) => f.style))],
    [filteredFashion],
  );

  // #473: the printed slots, then any extra catalog slot (catalog slot names, src/shared/data/fashion.ts)
  const fashionCols = useMemo(() => fashionColumns(filteredFashion), [filteredFashion]);

  // style → column → Fashion item (first row wins)
  const fashionMatrix = useMemo(() => {
    const map = Object.create(null) as Record<string, Record<string, Fashion>>;
    filteredFashion.forEach((f) => {
      const col = fashionColumnOf(f.category, fashionCols);
      if (col === undefined) return;
      if (!map[f.style]) map[f.style] = Object.create(null) as Record<string, Fashion>;
      if (!map[f.style][col]) map[f.style][col] = f;
    });
    return map;
  }, [filteredFashion, fashionCols]);
  const fashionGridTemplate = `160px repeat(${fashionCols.length}, minmax(80px, 1fr))`;

  // style → joined descriptor string (e.g. "Shiny · Loud")
  const fashionDescriptors = useMemo(() => {
    const map = Object.create(null) as Record<string, string>;
    fashionCatalog.forEach((f) => {
      if (f.style_descriptors && f.style_descriptors.length > 0 && !map[f.style]) {
        map[f.style] = f.style_descriptors.join(' · ');
      }
    });
    return map;
  }, [fashionCatalog]);

  const selectedFashionNames = useMemo(
    () => new Set(state.fashionItems.map((f) => f.name)),
    [state.fashionItems],
  );

  /* ── Programs ── */

  const filteredPrograms = useMemo(() => {
    if (state.sourcebookFilter === 'all') return programsCatalog;
    return programsCatalog.filter(
      (p) => (p as unknown as Record<string, unknown>).source === state.sourcebookFilter
    );
  }, [programsCatalog, state.sourcebookFilter]);

  const groupedPrograms = useMemo(() => {
    // No Demons: they live in NET Architectures and fit no cyberdeck (Core PDF p.206, p.219)
    const TYPE_ORDER = ['cyberdeck', 'booster', 'defender', 'attacker', 'black_ice', 'hardware'];
    const TYPE_LABELS: Record<string, string> = {
      cyberdeck: 'Cyberdecks', booster: 'Boosters', defender: 'Defenders',
      attacker: 'Attackers', black_ice: 'Black ICE', hardware: 'Hardware',
    };
    const groups: { type: string; label: string; items: NetrunnerProgram[] }[] = [];
    for (const t of TYPE_ORDER) {
      const items = filteredPrograms.filter((p) => p.type === t);
      if (items.length > 0) groups.push({ type: t, label: TYPE_LABELS[t] ?? t, items });
    }
    return groups;
  }, [filteredPrograms]);

  const selectedProgramNames = useMemo(
    () => new Set(state.programSelections.map((p) => p.name)),
    [state.programSelections],
  );

  /* ── Render ── */

  return (
    <div className="space-y-4">
      {/* Budget trackers */}
      <CreationBudgets state={state} budget={budget} />
      <KitPanel state={state} dispatch={dispatch} parts={['weapons', 'outfit']} />
      <ComplianceBadge warnings={warnings} field="kit" />

      <ComplianceBadge warnings={warnings} field="equipmentBudget" />
      <ComplianceBadge warnings={warnings} field="vehiclePurchase" />
      <ComplianceBadge warnings={warnings} field="catalogPricing" />

      <Tabs defaultValue="weapons">
        <TabsList className="w-full grid grid-cols-3 md:grid-cols-6 h-auto bg-transparent gap-1 p-0">
          {(
            [
              { value: 'weapons', label: 'Weapons', count: selectedWeapons.length },
              { value: 'gear', label: 'Gear', count: boughtCount('gear') },
              { value: 'ammo', label: 'Ammo', count: boughtCount('ammo') },
              { value: 'attachments', label: 'Attachments', count: boughtCount('attachments') },
              { value: 'fashion', label: 'Fashion', count: state.fashionItems.length },
              { value: 'programs', label: 'Programs', count: state.programSelections.length },
            ] as const
          ).map(({ value, label, count }) => (
            <TabsTrigger
              key={value}
              value={value}
              className="
                rounded-none border border-border bg-surface text-text-muted
                py-2 px-3 text-xs font-semibold uppercase tracking-wider gap-1.5
                transition-all after:hidden
                data-[state=active]:border-neon-cyan data-[state=active]:bg-neon-cyan/10
                data-[state=active]:text-neon-cyan data-[state=active]:shadow-[0_0_8px_rgba(0,255,255,0.1)]
                hover:border-neon-cyan/40 hover:text-text-primary
              "
            >
              {label}
              {count > 0 && (
                <Badge variant="outline" className="text-[10px] h-4 px-1 border-current">{count}</Badge>
              )}
            </TabsTrigger>
          ))}
        </TabsList>

        {/* ─── WEAPONS ─── */}
        <TabsContent value="weapons" className="space-y-2 mt-3">
          <CatalogNotice
            availability={catalogAvailability(status, snapshotVersion, weaponsCatalog)}
            label="weapons"
            filteredEmpty={sourceFiltered && weapons.length === 0}
          />
          {Object.entries(groupedWeapons).sort(([a], [b]) => {
            const ai = WEAPON_TYPE_ORDER.indexOf(a);
            const bi = WEAPON_TYPE_ORDER.indexOf(b);
            return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
          }).map(([type, items]) => {
            const collapsed = collapsedWeaponTypes.has(type);
            const toggle = () => setCollapsedWeaponTypes((prev) => {
              const next = new Set(prev);
              next.has(type) ? next.delete(type) : next.add(type);
              return next;
            });
            return (
              <div key={type}>
                <button
                  type="button"
                  onClick={toggle}
                  className="flex items-center gap-2 w-full px-2 py-1.5 text-left hover:bg-surface/60 transition-colors"
                >
                  {collapsed
                    ? <ChevronRight className="w-3 h-3 text-text-muted flex-shrink-0" />
                    : <ChevronDown className="w-3 h-3 text-text-muted flex-shrink-0" />}
                  <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                    {WEAPON_TYPE_LABELS[type] || type}
                  </span>
                  <span className="text-[10px] text-text-muted/60 ml-1">({items.length})</span>
                </button>
                {!collapsed && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-1">
                    {items.map((w) => {
                      const affordVariant = getAffordabilityVariant(w.cost, remaining);
                      return (
                        <CatalogCard
                          key={w.name}
                          name={w.name}
                          cost={w.cost}
                          costVariant={affordVariant}
                          onAdd={() => handleAddWeapon(w)}
                          notes={w.notes}
                          luxury={isLuxuryItem(w)}
                        >
                          <WeaponTooltip item={w}>
                            <p className="cursor-help">
                              DMG {w.damage ?? '—'} &middot; ROF {w.rof ?? '—'}
                              {w.magazine ? ` · Mag ${w.magazine}` : ''}
                              {' · '}{w.skill}
                            </p>
                          </WeaponTooltip>
                          {exoticRuleLines(w).map((r) => <p key={r}>{r}</p>)}
                          <div>
                            <Badge variant="outline" className="text-xs">
                              {w.concealable ? 'Concealable' : 'Not concealable'}
                            </Badge>
                          </div>
                          {/* #607 */}
                          <div className="flex flex-wrap gap-1">
                            {otherQualities(w as unknown as Record<string, unknown>, 'weapons', economy).map(({ quality, item }) => (
                              <Button
                                key={quality} type="button" variant="outline" size="sm"
                                className={`h-6 px-2 text-[11px] ${(item.cost as number) > remaining ? 'border-danger text-danger' : ''}`}
                                title={isLuxuryItem(item) ? LUXURY_CAUTION : undefined}
                                aria-label={`Add ${qualityName(w.name, quality)}, ${item.cost}eb`}
                                onClick={() => handleAddWeapon(w, quality)}
                              >
                                + {quality === 'poor' ? 'Poor' : 'Excellent'} {item.cost as number}eb
                              </Button>
                            ))}
                          </div>
                        </CatalogCard>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {selectedWeapons.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-border">
              <span className="text-xs font-semibold text-text-muted">
                Selected ({selectedWeapons.length})
              </span>
              {selectedWeapons.map((w, i) => {
                const cat = weaponsCatalog.find((cw) => cw.name === w.name);
                const cost = pricedAs(w, (cat ?? null) as Record<string, unknown> | null, economy)?.cost;
                const name = qualityName(w.name, w.quality);
                return (
                  <div
                    key={`${w.name}-${i}`}
                    className="flex items-center justify-between px-3 py-1.5 bg-surface rounded-none text-sm"
                  >
                    <div className="flex items-center gap-2">
                      {cat ? (
                        <WeaponTooltip item={cat}>
                          <span className="cursor-help border-b border-dotted border-text-muted/30">
                            {name}
                          </span>
                        </WeaponTooltip>
                      ) : (
                        <span>{name}</span>
                      )}
                      <span className="text-xs text-text-muted">
                        DMG {w.damage || '—'}{w.ammo ? ` · Magazine ${w.ammo}` : ''}
                      </span>
                      {typeof cost === 'number' && (
                        <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">
                          {cost}eb
                        </Badge>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => dispatch({ type: 'REMOVE_WEAPON', index: i })}
                      className="h-6 w-6 p-0 text-danger hover:text-danger"
                    >
                      <X className="w-3 h-3" />
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* ─── GEAR ─── */}
        <TabsContent value="gear" className="space-y-3 mt-3">
          <CatalogNotice
            availability={catalogAvailability(status, snapshotVersion, gearCatalog)}
            label="gear"
            filteredEmpty={sourceFiltered && gearCatalog.every((g) => g.source !== state.sourcebookFilter)}
          />
          <Input
            placeholder="Search gear..."
            value={gearSearch}
            onChange={(e) => setGearSearch(e.target.value)}
          />

          {Object.entries(groupedGear).map(([category, items]) => (
            <div key={category}>
              <h4 className="text-xs font-semibold text-text-muted mb-1.5 uppercase tracking-wider">
                {category}
              </h4>
              <div className="space-y-0.5">
                {items.map((g) => (
                  <ShopRow
                    key={g.name}
                    item={g}
                    description={g.description}
                    {...shopLine({ name: g.name, cost: g.cost, category: gearAddCategory(g.category) })}
                  />
                ))}
              </div>
            </div>
          ))}

          {filteredGear.length === 0 && (
            <p className="text-center text-sm text-text-muted py-6">No gear matches your search</p>
          )}

          {selectedGear('gear')}
        </TabsContent>

        {/* ─── AMMUNITION ─── one line per purchasable type (Core PDF p.345, p.95) */}
        <TabsContent value="ammo" className="space-y-3 mt-3">
          <CatalogNotice
            availability={catalogAvailability(status, snapshotVersion, ammoCatalog as unknown as readonly { source?: unknown }[])}
            label="ammunition"
            filteredEmpty={sourceFiltered && ammoLines.length === 0}
          />
          <div className="space-y-0.5">
            {ammoLines.map(({ row, type, unitText }) => (
              <ShopRow
                key={`${row.name}|${type}`}
                item={row}
                detail={ammoTypeText(type)}
                unit={unitText}
                {...shopLine({ name: row.name, cost: row.cost, category: CREATION_AMMO_CATEGORY, ammo_type: type })}
              />
            ))}
          </div>
          {selectedGear('ammo')}
        </TabsContent>

        {/* ─── ATTACHMENTS ─── one inventory row per purchase (#474) */}
        <TabsContent value="attachments" className="space-y-3 mt-3">
          <CatalogNotice
            availability={catalogAvailability(status, snapshotVersion, attachmentCatalog as unknown as readonly { source?: unknown }[])}
            label="attachments"
            filteredEmpty={sourceFiltered && attachments.length === 0}
          />
          <div className="space-y-0.5">
            {attachments.map((a: WeaponAttachment) => (
              <ShopRow
                key={a.name}
                item={a}
                detail={typeof a.slot_cost === 'number' ? `${a.slot_cost} slot${a.slot_cost !== 1 ? 's' : ''}` : undefined}
                {...shopLine({ name: a.name, cost: a.cost, category: CREATION_ATTACHMENT_CATEGORY })}
              />
            ))}
          </div>
          {selectedGear('attachments')}
        </TabsContent>

        {/* ─── FASHION ─── */}
        <TabsContent value="fashion" className="mt-3">
          <div className="space-y-3">
            <CatalogNotice
              availability={catalogAvailability(status, snapshotVersion, fashionCatalog)}
              label="fashion"
              filteredEmpty={sourceFiltered && filteredFashion.length === 0}
            />
            <div className="flex items-center justify-between">
              <span className="text-xs text-warning">
                {wizardMoney(state).fashion > 0 ? 'Unspent fashion eb are lost at creation' : 'Paid from your extra cash'}
              </span>
              <ComplianceBadge warnings={warnings} field="fashionSpill" />
            </div>

            <div className="overflow-x-auto">
              <div className="min-w-max">
                {/* Column headers */}
                <div
                  className="grid gap-1 mb-1"
                  style={{ gridTemplateColumns: fashionGridTemplate }}
                >
                  <span />
                  {fashionCols.map((cat) => (
                    <span
                      key={cat}
                      className="text-[10px] font-semibold uppercase tracking-wider text-text-muted text-center px-1"
                    >
                      {cat}
                    </span>
                  ))}
                </div>
                <div className="border-b border-border mb-2" />

                {/* Style rows */}
                {fashionStyles.map((style) => (
                  <div key={style} className="mb-4">
                    <div
                      className="grid gap-1 items-start"
                      style={{ gridTemplateColumns: fashionGridTemplate }}
                    >
                      {/* Style label + descriptors */}
                      <div className="py-1 pr-2">
                        <span className="text-xs font-semibold">{style}</span>
                        {fashionDescriptors[style] && (
                          <p className="text-[10px] text-text-muted/60 leading-tight mt-0.5">
                            {fashionDescriptors[style]}
                          </p>
                        )}
                      </div>

                      {/* One cell per slot column */}
                      {fashionCols.map((cat) => {
                        const item = fashionMatrix[style]?.[cat];
                        if (!item) {
                          return (
                            <div
                              key={cat}
                              className="flex items-center justify-center h-10 text-text-muted/30 text-xs"
                            >
                              —
                            </div>
                          );
                        }
                        const isSelected = selectedFashionNames.has(item.name);
                        const affordVariant = getAffordabilityVariant(item.cost, fashionRemaining);
                        return (
                          <div key={cat} className="flex flex-col items-center gap-0.5">
                            <span className={`text-[10px] font-mono ${
                              affordVariant === 'danger' ? 'text-danger' :
                              affordVariant === 'warning' ? 'text-warning' : 'text-neon-green'
                            }`}>
                              {item.cost}eb
                            </span>
                            <LuxuryTag item={item} />
                            {isSelected ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  const idx = state.fashionItems.findIndex((f) => f.name === item.name);
                                  if (idx !== -1) dispatch({ type: 'REMOVE_FASHION', index: idx });
                                }}
                                className="h-6 w-6 p-0 text-neon-cyan hover:text-danger"
                              >
                                <Check className="w-3 h-3" />
                              </Button>
                            ) : (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => dispatch({
                                  type: 'ADD_FASHION',
                                  item: { name: item.name, cost: item.cost },
                                })}
                                className={`h-6 px-1 text-[10px] ${
                                  affordVariant === 'warning'
                                    ? 'border-warning text-warning hover:border-warning hover:text-warning'
                                    : affordVariant === 'danger'
                                      ? 'border-danger text-danger hover:border-danger hover:text-danger'
                                      : ''
                                }`}
                              >
                                <Plus className="w-3 h-3" />
                              </Button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}

                {fashionStyles.length === 0 && (
                  <p className="text-center text-sm text-text-muted py-6">No fashion items available</p>
                )}
              </div>
            </div>
          </div>
        </TabsContent>

        {/* ─── PROGRAMS ─── */}
        <TabsContent value="programs" className="space-y-4 mt-3">
          <CatalogNotice
            availability={catalogAvailability(status, snapshotVersion, programsCatalog)}
            label="programs"
            filteredEmpty={sourceFiltered && filteredPrograms.length === 0}
          />
          {groupedPrograms.map(({ type, label, items }) => (
            <div key={type}>
              <h4 className="text-xs font-semibold text-text-muted mb-2 uppercase tracking-wider">
                {label}
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {items.map((p) => {
                  const alreadySelected = selectedProgramNames.has(p.name);
                  const affordVariant = getAffordabilityVariant(p.cost, remaining);
                  return (
                    <CatalogCard
                      key={p.name}
                      name={p.name}
                      cost={p.cost}
                      costVariant={affordVariant}
                      selected={alreadySelected}
                      luxury={isLuxuryItem(p)}
                      onAdd={alreadySelected ? undefined : () => dispatch({
                        type: 'ADD_PROGRAM',
                        program: { name: p.name, cost: p.cost, type: p.type, slot_cost: programSlots(p) },
                      })}
                      onRemove={alreadySelected ? () => {
                        const idx = state.programSelections.findIndex((s) => s.name === p.name);
                        if (idx !== -1) dispatch({ type: 'REMOVE_PROGRAM', index: idx });
                      } : undefined}
                    >
                      <p className="text-xs text-text-muted line-clamp-2">{p.effect}</p>
                      <div className="flex gap-1 flex-wrap mt-1">
                        <Badge variant="outline" className="text-xs">{p.class}</Badge>
                        {programSlots(p) > 0 && (
                          <Badge variant="outline" className="text-xs">
                            {programSlots(p)} slot{programSlots(p) !== 1 ? 's' : ''}
                          </Badge>
                        )}
                        {p.stats && (
                          <Badge variant="outline" className="text-xs font-mono">
                            ATK {p.stats.atk} / DEF {p.stats.def} / REZ {p.stats.rez}
                          </Badge>
                        )}
                      </div>
                    </CatalogCard>
                  );
                })}
              </div>
            </div>
          ))}

          {state.programSelections.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-border">
              <span className="text-xs font-semibold text-text-muted">
                Selected ({state.programSelections.length})
              </span>
              {state.programSelections.map((p, i) => (
                <div
                  key={`prog-${i}`}
                  className="flex items-center justify-between px-3 py-1.5 bg-surface rounded-none text-sm"
                >
                  <div className="flex items-center gap-2">
                    <span>{p.name}</span>
                    <Badge variant="outline" className="text-xs text-text-muted">{p.type}</Badge>
                    <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">
                      {p.cost}eb
                    </Badge>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => dispatch({ type: 'REMOVE_PROGRAM', index: i })}
                    className="h-6 w-6 p-0 text-danger hover:text-danger"
                  >
                    <X className="w-3 h-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
