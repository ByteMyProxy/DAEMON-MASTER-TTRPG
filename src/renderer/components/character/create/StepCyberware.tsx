import { useState, useMemo } from 'react';
import { X, Brain, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CreationBudgets } from './CreationBudgets';
import { KitPanel } from './KitPanel';
import { isKitPiece } from './kitState';
import { ComplianceBadge } from './ComplianceBadge';
import { LuxuryTag } from './LuxuryTag';
import { PatronPanel } from './PatronPanel';
import {
  computeEquipmentBudget,
  getDerivedValues,
  fashionMoneyLeft,
  patronMoneyLeft,
  wizardMoney,
  getAffordabilityVariant,
} from './compliance';
import { parseDiceExpression } from './diceUtils';
import { clampSlotCount } from './slotCount';
import { CyberwareTooltip } from './ItemTooltip';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { ChipSkillPicker } from '../ChipSkillPicker';
import { useWizardCatalog } from './useWizardCatalog';
import { useCyberwareLookup } from '@/hooks/useCyberwareLookup';
import { prereqLabel } from '@shared/data/cyberwarePrereqs';
import { fitsLocation, limbKindOf, locationSlotSummary, type CyberwareLookup, type LimbKind } from '@shared/data/cyberwareInstall';
import {
  additions, blockCapacity, blockReasonText, borgwareBlockReason, buildStates, crossSlotsIn, foundationMissing, naturalLimbBlocked, naturalLimbKey, naturalLimbOptions,
  NATURAL_LIMB_FULL_TEXT, optionCost, optionsFor, placeable, rekeyIntoLimbOnAdd, rekeyNaturalOnRemove, usedSlotsIn,
  withoutSecondSpeedware,
} from './cyberwareLimbs';
import { LOCATION_FULL_TEXT } from '@shared/utils/cyberware';
import type { WizardState } from './wizardState';
import { catalogAvailability } from './wizardCatalog';
import type { StepProps } from './WizardShell';
import type { CharacterCyberware } from '@shared/types/character';
import type { Cyberware, CyberwareCategory } from '@shared/types/gamedata';

/* ─── CATEGORY METADATA ─── */

const CATEGORIES: Array<{
  type: CyberwareCategory;
  label: string;
  foundational: boolean;
  bodySlots?: boolean;
  // True when the foundational item installs as a left/right pair (e.g. eyes).
  // This is a code-level assertion so L/R rendering is never dependent on
  // API data quality (max_per_character may be absent from extraction output).
  twoFoundations?: boolean;
}> = [
  { type: 'neuralware', label: 'Neuralware', foundational: true },
  { type: 'cyberoptics', label: 'Cyberoptics', foundational: true, twoFoundations: true },
  { type: 'cyberaudio', label: 'Cyberaudio', foundational: true },
  { type: 'cyberlimbs', label: 'Cyberlimbs', foundational: true },
  { type: 'internal', label: 'Internal', foundational: false, bodySlots: true },
  { type: 'external', label: 'External', foundational: false, bodySlots: true },
  { type: 'fashionware', label: 'Fashionware', foundational: false, bodySlots: true },
  { type: 'borgware', label: 'Borgware', foundational: false },
];

/* ─── HELPER FUNCTIONS ─── */

function getInstalledByType(
  cyberware: (string | CharacterCyberware)[],
  type: string
): CharacterCyberware[] {
  return cyberware
    .filter((c): c is CharacterCyberware => typeof c !== 'string' && c.type === type);
}

function getOptionsIn(
  cyberware: (string | CharacterCyberware)[],
  foundationName: string,
  location?: 'left' | 'right'
): CharacterCyberware[] {
  const key = installedInKey(foundationName, location);
  return cyberware
    .filter((c): c is CharacterCyberware =>
      typeof c !== 'string' && c.installed_in === key
    );
}

function hasFoundation(
  cyberware: (string | CharacterCyberware)[],
  name: string,
  location?: 'left' | 'right'
): boolean {
  return cyberware.some(
    (c) =>
      typeof c !== 'string' &&
      c.name === name &&
      (location === undefined || c.location === location)
  );
}

function installedInKey(foundationName: string, location?: 'left' | 'right'): string {
  return location ? `${foundationName}:${location}` : foundationName;
}

/** The installed foundation came with the starting kit (#486). */
function isKitFoundation(cyberware: (string | CharacterCyberware)[], name: string, location?: 'left' | 'right'): boolean {
  return cyberware.some((c) => typeof c !== 'string' && isKitPiece(c) && c.name === name && (location === undefined || c.location === location));
}

/** A piece already installed there can be added once more (#545). */
function canRepeat(item: Cyberware, installedIn: string, cyberware: readonly (string | CharacterCyberware)[], lookup: CyberwareLookup): boolean {
  return placeable(cyberware, additions(item, installedIn, cyberware), lookup);
}

/* ─── INSTALL BADGE ─── */

function InstallBadge({ install }: { install: string }) {
  const cls =
    install === 'hospital' ? 'border-danger/50 text-danger' :
    install === 'clinic'   ? 'border-warning/50 text-warning' :
                             'border-neon-green/50 text-neon-green';
  return (
    <Badge variant="outline" className={`text-[10px] h-4 ${cls}`}>
      {install}
    </Badge>
  );
}

/* ─── SLOT BAR COMPONENT ─── */

function SlotBar({ used, total }: { used: number; total: number }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-text-muted">Slots:</span>
      <div className="flex gap-0.5">
        {Array.from({ length: clampSlotCount(total) }, (_, i) => (
          <div
            key={i}
            className={`w-3 h-3 border rounded-none ${
              i < used
                ? 'bg-neon-cyan border-neon-cyan'
                : 'bg-background border-border'
            }`}
          />
        ))}
      </div>
      <span className={used > total ? 'text-danger' : 'text-text-muted'}>
        {used}/{total}
      </span>
    </div>
  );
}

/* ─── CATEGORY BUTTON ─── */

function CategoryButton({
  label,
  count,
  isSelected,
  isFashion,
  onClick,
}: {
  label: string;
  count: number;
  isSelected: boolean;
  isFashion?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`
        px-3 py-2 rounded-none border text-left transition-all
        ${isSelected
          ? 'border-neon-cyan bg-neon-cyan/10 text-neon-cyan shadow-[0_0_10px_rgba(0,255,255,0.1)]'
          : 'border-border/60 bg-surface/80 text-text-muted hover:border-neon-cyan/40'}
      `}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-xs uppercase tracking-wider">{label}</span>
        {count > 0 && (
          <Badge variant="outline" className={`text-[10px] h-4 px-1 ${
            isSelected ? 'border-neon-cyan/50 text-neon-cyan' : ''
          }`}>
            {count}
          </Badge>
        )}
      </div>
      {isFashion && !isSelected && count === 0 && (
        <p className="text-[10px] text-warning/60 mt-0.5">fashion budget</p>
      )}
    </button>
  );
}

/* ─── OPTION ROW (shared for available items) ─── */

function OptionRow({
  opt,
  remaining,
  isExpanded,
  pairedBlocked,
  foundation,
  installedInValue,
  onAdd,
  onToggleExpand,
  lookup,
  blockedReason,
}: {
  opt: Cyberware;
  /** #477: derived prerequisites for the Requires line (never the raw `requires` text). */
  lookup: CyberwareLookup;
  /** #477: fixed text when the row cannot be added yet (Add disabled). */
  blockedReason?: string;
  remaining: number;
  isExpanded: boolean;
  pairedBlocked: boolean;
  foundation?: Cyberware;
  installedInValue: string;
  onAdd: (item: Cyberware, installedIn: string) => void;
  onToggleExpand: () => void;
}) {
  const dice = parseDiceExpression(opt.humanity_loss);
  const affordVariant = getAffordabilityVariant(opt.cost, remaining);
  const isPaired = !!opt.paired;
  const optRules = isExpanded ? lookup(opt.name) : undefined;
  const requiresLabel = optRules ? prereqLabel(optRules) : '';

  return (
    <div>
      <div
        className={`grid grid-cols-[1fr_3.5rem_5rem_auto] gap-2 items-center px-2 py-1.5 border rounded-none text-xs cursor-pointer transition-colors ${
          pairedBlocked
            ? 'border-danger/30 opacity-60 bg-background'
            : isExpanded
              ? 'bg-neon-cyan/5 border-neon-cyan/30'
              : 'bg-background border-border hover:border-neon-cyan/30'
        }`}
        onClick={() => !pairedBlocked && onToggleExpand()}
      >
        <div className="flex items-center gap-1 min-w-0">
          <span className="font-medium truncate">{opt.name}</span>
          {isPaired && (
            <Badge variant="outline" className="text-[10px] h-4 text-neon-cyan border-neon-cyan/50 flex-shrink-0">
              paired
            </Badge>
          )}
        </div>
        <span className={`text-right font-mono text-[10px] ${
          dice.display !== '0' ? 'text-danger' : 'text-text-muted'
        }`}>
          {dice.display !== '0' ? dice.display : '—'}
        </span>
        <span className="text-right text-[10px] text-text-muted">{opt.cost}eb<LuxuryTag item={opt} /></span>
        <Button
          variant="outline"
          size="sm"
          onClick={(e) => { e.stopPropagation(); onAdd(opt, installedInValue); }}
          disabled={pairedBlocked || blockedReason !== undefined}
          className={`h-6 px-2 text-xs ${
            affordVariant === 'warning'
              ? 'border-warning text-warning hover:border-warning hover:text-warning'
              : affordVariant === 'danger'
                ? 'border-danger text-danger hover:border-danger hover:text-danger'
                : ''
          }`}
        >
          <Plus className="w-3 h-3" />
        </Button>
      </div>
      {blockedReason !== undefined && !pairedBlocked && (
        <p className="px-2 text-[10px] text-warning">{blockedReason}</p>
      )}

      {isExpanded && (
        <div className="px-3 py-2 border border-t-0 border-neon-cyan/30 bg-neon-cyan/5 text-[10px] space-y-1.5 rounded-none">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-text-muted">
              Category: <span className="text-text-primary">{opt.type}</span>
            </span>
            {dice.display !== '0' && (
              <span className="text-text-muted">
                HL Formula: <span className="text-danger">{opt.humanity_loss}</span>
              </span>
            )}
            <InstallBadge install={opt.install} />
            {(opt.slot_cost ?? 1) > 1 && (
              <span className="text-text-muted">{opt.slot_cost} slots</span>
            )}
          </div>
          {requiresLabel && (
            <p className="text-text-muted">
              Requires: <span className="text-warning">{requiresLabel}</span>
            </p>
          )}
          {pairedBlocked && foundation && (
            <p className="text-danger">Requires both {foundation.name}s installed</p>
          )}
          {opt.description && (
            <p className="text-text-muted/80 leading-relaxed">{opt.description}</p>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── FOUNDATION BLOCK ─── */

function FoundationBlock({
  foundation,
  allCyberware,
  location,
  installed,
  children,
  catalog,
  otherSideInstalled,
  remaining,
  onAdd,
  onRemove,
  onRemoveFoundation,
  lookup,
  patronPaid,
  fromKit,
}: {
  /** #483: the patron requires and pays for it, so it cannot be removed. */
  patronPaid?: boolean;
  /** #486: it came with the starting kit, so it cannot be removed. */
  fromKit: boolean;
  foundation: Cyberware;
  allCyberware: readonly (string | CharacterCyberware)[];
  lookup: CyberwareLookup;
  location?: 'left' | 'right';
  installed: boolean;
  children: CharacterCyberware[];
  catalog: Cyberware[];
  otherSideInstalled?: boolean;
  remaining: number;
  onAdd: (item: Cyberware, installedIn: string) => void;
  onRemove: (item: CharacterCyberware) => void;
  onRemoveFoundation: () => void;
}) {
  const [expandedOptionName, setExpandedOptionName] = useState<string | null>(null);

  // #477 R-A1: capacity and costs from the derived rules (a Cyberleg without slots_provided gets its 3).
  const totalSlots = blockCapacity(lookup, foundation.name, children);
  const installedInValue = installedInKey(foundation.name, location);
  const usedSlots = usedSlotsIn(children, lookup) + crossSlotsIn(installedInValue, allCyberware, lookup);

  // Build a human-readable install button label for L/R foundations
  const simpleName = foundation.name.startsWith('Cyber')
    ? foundation.name.slice(5).replace(/^\w/, (c) => c.toUpperCase())
    : foundation.name;
  const installLabel = location
    ? `Install ${location.charAt(0).toUpperCase() + location.slice(1)} ${simpleName}`
    : 'Install';

  const locationLabel = location
    ? ` (${location.charAt(0).toUpperCase() + location.slice(1)})`
    : '';

  const foundationDice = parseDiceExpression(foundation.humanity_loss);

  // #477: options whose derived hosts include this foundation (coverings, shielding, meat-limb options, Standard Hand).
  const availableOptions = optionsFor(foundation.name, catalog, lookup).filter((c) => {
    if (optionCost(lookup, c.name) > totalSlots - usedSlots) return false;
    return !children.some((child) => child.name === c.name) || canRepeat(c, installedInValue, allCyberware, lookup);
  });

  return (
    <div className="border border-border rounded-none bg-surface/50">
      {/* Foundation header */}
      <div className="flex items-center justify-between px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold">
            {foundation.name}{locationLabel}
          </span>
          {foundation.paired && (
            <Badge variant="outline" className="text-[10px] h-4">paired</Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!installed && (
            <div className="flex items-center gap-1.5 text-[11px] text-text-muted">
              <span>{foundation.cost}eb</span>
              {foundationDice.display !== '0' && (
                <span>· HL {foundationDice.display}</span>
              )}
            </div>
          )}
          {installed && fromKit ? (
            <span className="text-xs text-text-muted">Starting kit</span>
          ) : installed && patronPaid ? (
            <span className="text-xs text-text-muted">Paid by your patron</span>
          ) : installed ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={onRemoveFoundation}
              className="h-6 px-2 text-xs text-danger hover:bg-danger/10 hover:text-danger"
            >
              Remove
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onAdd(foundation, location ?? '')}
              className="h-6 px-2 text-xs"
            >
              {installLabel}
            </Button>
          )}
        </div>
      </div>

      {installed && totalSlots > 0 && (
        <div className="px-3 pb-3 space-y-2">
          <SlotBar used={usedSlots} total={totalSlots} />

          {/* Installed options — 4-col grid */}
          {children.length > 0 && (
            <div className="space-y-1">
              {children.map((child, i) => {
                const childCat = catalog.find((c) => c.name === child.name);
                return (
                  <div
                    key={i}
                    className="grid grid-cols-[1fr_3.5rem_5rem_auto] gap-2 items-center px-2 py-1 bg-background/50 border border-border/50 rounded-none text-xs"
                  >
                    <div className="flex items-center gap-1 min-w-0">
                      {childCat ? (
                        <CyberwareTooltip item={childCat}>
                          <span className="cursor-help border-b border-dotted border-text-muted/30 truncate">
                            {child.name}
                          </span>
                        </CyberwareTooltip>
                      ) : (
                        <span className="truncate">{child.name}</span>
                      )}
                      {childCat?.paired && (
                        <Badge variant="outline" className="text-[10px] h-4 text-neon-cyan border-neon-cyan/50 flex-shrink-0">
                          paired
                        </Badge>
                      )}
                    </div>
                    <span className={`text-right font-mono text-[10px] ${
                      child.humanity_cost > 0 ? 'text-danger' : 'text-text-muted'
                    }`}>
                      {child.humanity_cost > 0 ? child.humanity_cost : '—'}
                    </span>
                    {childCat ? (
                      <span className="text-right text-[10px] text-text-muted">{childCat.cost}eb<LuxuryTag item={childCat} /></span>
                    ) : (
                      <span />
                    )}
                    {isKitPiece(child) ? <span className="text-xs text-text-muted">Starting kit</span> : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onRemove(child)}
                        className="h-5 w-5 p-0 text-danger hover:text-danger"
                      >
                        <X className="w-3 h-3" />
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Available options — 4-col grid with inline expansion */}
          {availableOptions.length > 0 && (
            <div className="space-y-0.5">
              <div className="grid grid-cols-[1fr_3.5rem_5rem_auto] gap-2 px-2 py-0.5 text-[10px] text-text-muted uppercase tracking-wider">
                <span>Name</span>
                <span className="text-right">HL</span>
                <span className="text-right">Cost</span>
                <span />
              </div>
              {availableOptions.map((opt) => {
                const isPaired = !!opt.paired;
                const pairedBlocked = !!(isPaired && location && !otherSideInstalled);
                return (
                  <OptionRow
                    lookup={lookup}
                    key={opt.name}
                    opt={opt}
                    remaining={remaining}
                    isExpanded={expandedOptionName === opt.name}
                    pairedBlocked={pairedBlocked}
                    foundation={foundation}
                    installedInValue={installedInValue}
                    onAdd={onAdd}
                    onToggleExpand={() =>
                      setExpandedOptionName(expandedOptionName === opt.name ? null : opt.name)
                    }
                  />
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── NATURAL LIMB BLOCK (#477) ─── */

/** A meat arm or leg on a side with no cyberlimb: holds one non-standard piece (Standard Hand/Foot never count). */
function NaturalLimbBlock({
  kind,
  side,
  catalog,
  children,
  blocked,
  lookup,
  remaining,
  onAdd,
  onRemove,
}: {
  kind: LimbKind;
  side: 'left' | 'right';
  catalog: Cyberware[];
  children: CharacterCyberware[];
  blocked: boolean;
  lookup: CyberwareLookup;
  remaining: number;
  onAdd: (item: Cyberware, installedIn: string) => void;
  onRemove: (item: CharacterCyberware) => void;
}) {
  const [expandedOptionName, setExpandedOptionName] = useState<string | null>(null);
  const installedInValue = naturalLimbKey(kind, side);
  const options = naturalLimbOptions(kind, catalog, lookup)
    .filter((c) => !children.some((child) => child.name === c.name));
  const title = `Natural ${kind} (${side === 'left' ? 'Left' : 'Right'})`;

  if (children.length === 0 && options.length === 0) return null;
  return (
    <div className="border border-border/60 rounded-none bg-background/30 px-3 py-2 space-y-1">
      <span className="text-xs font-semibold text-text-muted">{title}</span>
      {children.map((child, i) => (
        <div
          key={i}
          className="flex items-center justify-between px-2 py-1 bg-background/50 border border-border/50 rounded-none text-xs"
        >
          <span className="truncate">{child.name}</span>
          {isKitPiece(child) ? <span className="text-xs text-text-muted">Starting kit</span> : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onRemove(child)}
              className="h-5 w-5 p-0 text-danger hover:text-danger"
            >
              <X className="w-3 h-3" />
            </Button>
          )}
        </div>
      ))}
      {options.map((opt) => (
        <OptionRow
          lookup={lookup}
          key={opt.name}
          opt={opt}
          remaining={remaining}
          isExpanded={expandedOptionName === opt.name}
          pairedBlocked={false}
          blockedReason={blocked && lookup(opt.name)?.standard_end !== true ? NATURAL_LIMB_FULL_TEXT : undefined}
          installedInValue={installedInValue}
          onAdd={onAdd}
          onToggleExpand={() => setExpandedOptionName(expandedOptionName === opt.name ? null : opt.name)}
        />
      ))}
    </div>
  );
}

/* ─── CATEGORY PANEL ─── */

function CategoryPanel({
  category,
  catalog,
  installed,
  allCyberware,
  remaining,
  fashionRemaining,
  onAdd,
  onRemove,
  onRemoveFoundation,
  onChipSkill,
  lookup,
  wizardState,
}: {
  category: typeof CATEGORIES[number];
  lookup: CyberwareLookup;
  /** #477: the build (its own `character.stats` and selected cyberware) for the prerequisite gate. */
  wizardState: WizardState;
  catalog: Cyberware[];
  installed: CharacterCyberware[];
  allCyberware: (string | CharacterCyberware)[];
  remaining: number;
  fashionRemaining: number;
  onAdd: (item: Cyberware, installedIn: string) => void;
  onRemove: (item: CharacterCyberware) => void;
  onRemoveFoundation: (foundationName: string, location?: 'left' | 'right') => void;
  onChipSkill: (item: CharacterCyberware, skill?: string) => void;
}) {
  // Shared expansion state for body-slot and borgware sections
  const [expandedItemName, setExpandedItemName] = useState<string | null>(null);

  // #554: a piece that adds slots to a foundation (a Sensor Array, sold as borgware) is also listed with that foundation
  const slotHost = (c: Cyberware) => (lookup(c.name)?.extra_slots ? lookup(c.name)?.hosts?.[0] : undefined);
  const categoryCatalog = catalog.filter((c) => c.type === category.type
    || catalog.some((f) => f.foundational && f.type === category.type && slotHost(c) === f.name));
  const itemRemaining = category.type === 'fashionware' ? fashionRemaining : remaining;

  /* ─── NEURALWARE SPECIAL CASE ─── */
  if (category.type === 'neuralware') {
    const neuralLink = categoryCatalog.find((c) => c.name === 'Neural Link');
    const chipwareSocket = categoryCatalog.find((c) => c.chipware_socket);

    const hasNL = hasFoundation(allCyberware, 'Neural Link');
    const sockets = allCyberware.filter((c) => typeof c !== 'string' && c.name === chipwareSocket?.name).length;

    const nlChildren = getOptionsIn(allCyberware, 'Neural Link');
    const csChildren = chipwareSocket
      ? getOptionsIn(allCyberware, chipwareSocket.name)
      : [];

    const chipwareOptions = categoryCatalog.filter((c) => c.chipware);

    return (
      <div className="space-y-3">
        {neuralLink && (
          <FoundationBlock
            lookup={lookup}
            allCyberware={allCyberware}
            foundation={neuralLink}
            patronPaid={wizardState.character.patron !== undefined}
            installed={hasNL}
            fromKit={isKitFoundation(allCyberware, 'Neural Link')}
            children={nlChildren}
            catalog={categoryCatalog}
            remaining={remaining}
            onAdd={onAdd}
            onRemove={onRemove}
            onRemoveFoundation={() => onRemoveFoundation('Neural Link')}
          />
        )}

        {chipwareSocket && (
          <div className="border border-border rounded-none bg-surface/50">
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-sm font-semibold">{chipwareSocket.name}</span>
              <span className="text-xs text-text-muted">{sockets} installed</span>
            </div>

            {sockets === 0 && (
              <p className="text-[10px] text-warning px-3 pb-2">Add a socket to the Neural Link first</p>
            )}

            {sockets > 0 && (
              <div className="px-3 pb-3 space-y-2">
                {csChildren.length > 0 && (
                  <div className="space-y-1">
                    {csChildren.map((child, i) => {
                      const childCat = categoryCatalog.find((c) => c.name === child.name);
                      return (
                        <div
                          key={i}
                          className="grid grid-cols-[1fr_3.5rem_5rem_auto] gap-2 items-center px-2 py-1 bg-background/50 border border-border/50 rounded-none text-xs"
                        >
                          <div className="min-w-0">
                            {childCat ? (
                              <CyberwareTooltip item={childCat}>
                                <span className="cursor-help border-b border-dotted border-text-muted/30 truncate">
                                  {child.name}
                                </span>
                              </CyberwareTooltip>
                            ) : (
                              <span className="truncate">{child.name}</span>
                            )}
                          </div>
                          <span className={`text-right font-mono text-[10px] ${
                            child.humanity_cost > 0 ? 'text-danger' : 'text-text-muted'
                          }`}>
                            {child.humanity_cost > 0 ? child.humanity_cost : '—'}
                          </span>
                          {childCat ? (
                            <span className="text-right text-[10px] text-text-muted">{childCat.cost}eb<LuxuryTag item={childCat} /></span>
                          ) : (
                            <span />
                          )}
                          {isKitPiece(child) ? <span className="text-xs text-text-muted">Starting kit</span> : (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onRemove(child)}
                              className="h-5 w-5 p-0 text-danger hover:text-danger"
                            >
                              <X className="w-3 h-3" />
                            </Button>
                          )}
                          {lookup(child.name)?.chip_level !== undefined && (
                            <div className="col-span-4">
                              {child.chip_skill === undefined ? (
                                <ChipSkillPicker chipName={child.name} action="Set" onChoose={(skill) => onChipSkill(child, skill)} />
                              ) : (
                                <span className="text-text-muted">
                                  {child.chip_skill}{' '}
                                  <button type="button" className="underline" onClick={() => onChipSkill(child)}>Change</button>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {csChildren.length < sockets && chipwareOptions.length > 0 && (
                  <div className="space-y-0.5">
                    <div className="grid grid-cols-[1fr_3.5rem_5rem_auto] gap-2 px-2 py-0.5 text-[10px] text-text-muted uppercase tracking-wider">
                      <span>Chipware (1 per socket)</span>
                      <span className="text-right">HL</span>
                      <span className="text-right">Cost</span>
                      <span />
                    </div>
                    {chipwareOptions.map((opt) => {
                      const dice = parseDiceExpression(opt.humanity_loss);
                      const affordVariant = getAffordabilityVariant(opt.cost, remaining);
                      return (
                        <div
                          key={opt.name}
                          className="grid grid-cols-[1fr_3.5rem_5rem_auto] gap-2 items-center px-2 py-1.5 bg-background border border-border rounded-none text-xs"
                        >
                          <div className="min-w-0">
                            <CyberwareTooltip item={opt}>
                              <span className="font-medium cursor-help border-b border-dotted border-text-muted/30 truncate">
                                {opt.name}
                              </span>
                            </CyberwareTooltip>
                          </div>
                          <span className={`text-right font-mono text-[10px] ${
                            dice.display !== '0' ? 'text-danger' : 'text-text-muted'
                          }`}>
                            {dice.display !== '0' ? dice.display : '—'}
                          </span>
                          <span className="text-right text-[10px] text-text-muted">{opt.cost}eb<LuxuryTag item={opt} /></span>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => onAdd(opt, chipwareSocket.name)}
                            className={`h-6 px-2 text-xs ${
                              affordVariant === 'warning'
                                ? 'border-warning text-warning hover:border-warning hover:text-warning'
                                : affordVariant === 'danger'
                                  ? 'border-danger text-danger hover:border-danger hover:text-danger'
                                  : ''
                            }`}
                          >
                            <Plus className="w-3 h-3" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  /* ─── CYBERLIMBS SPECIAL CASE ─── */
  if (category.type === 'cyberlimbs') {
    const cyberarm = categoryCatalog.find((c) => c.name === 'Cyberarm');
    const cyberleg = categoryCatalog.find((c) => c.name === 'Cyberleg');

    // #477: each limb block lists the options whose derived hosts include it (coverings and shielding fit both);
    // a side with no cyberlimb gets a natural-limb block for the meat-limb options.
    const limbSection = (foundation: Cyberware, kind: LimbKind, heading: string) => (
      <div className="space-y-2">
        <h5 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
          {heading}
        </h5>
        <div className="grid grid-cols-2 gap-2">
          {(['left', 'right'] as const).map((loc) => {
            const installed = hasFoundation(allCyberware, foundation.name, loc);
            return (
              <div key={loc} className="space-y-2">
                <FoundationBlock
                  lookup={lookup}
                  allCyberware={allCyberware}
                  foundation={foundation}
                  location={loc}
                  installed={installed}
                  fromKit={isKitFoundation(allCyberware, foundation.name, loc)}
                  children={getOptionsIn(allCyberware, foundation.name, loc)}
                  catalog={categoryCatalog}
                  otherSideInstalled={hasFoundation(allCyberware, foundation.name, loc === 'left' ? 'right' : 'left')}
                  remaining={remaining}
                  onAdd={onAdd}
                  onRemove={onRemove}
                  onRemoveFoundation={() => onRemoveFoundation(foundation.name, loc)}
                />
                {!installed && (
                  <NaturalLimbBlock
                    kind={kind}
                    side={loc}
                    catalog={categoryCatalog}
                    children={getOptionsIn(allCyberware, `natural-${kind}`, loc)}
                    blocked={naturalLimbBlocked(kind, loc, allCyberware, lookup)}
                    lookup={lookup}
                    remaining={remaining}
                    onAdd={onAdd}
                    onRemove={onRemove}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );

    return (
      <div className="space-y-4">
        {cyberarm && limbSection(cyberarm, 'arm', 'Cyberarms')}
        {cyberleg && limbSection(cyberleg, 'leg', 'Cyberlegs')}
      </div>
    );
  }

  /* ─── FOUNDATIONS WITH LEFT/RIGHT ─── */
  // Uses category.twoFoundations (code-level assertion) as the primary check so
  // this never silently degrades when the extraction pipeline omits max_per_character.
  const foundation = categoryCatalog.find((c) => c.foundational);
  if (foundation && (category.twoFoundations || (foundation.max_per_character && foundation.max_per_character >= 2))) {
    return (
      <div className="grid grid-cols-2 gap-2">
        {(['left', 'right'] as const).map((loc) => (
          <FoundationBlock
            lookup={lookup}
            allCyberware={allCyberware}
            key={loc}
            foundation={foundation}
            location={loc}
            installed={hasFoundation(allCyberware, foundation.name, loc)}
            fromKit={isKitFoundation(allCyberware, foundation.name, loc)}
            children={getOptionsIn(allCyberware, foundation.name, loc)}
            catalog={categoryCatalog}
            otherSideInstalled={hasFoundation(allCyberware, foundation.name, loc === 'left' ? 'right' : 'left')}
            remaining={remaining}
            onAdd={onAdd}
            onRemove={onRemove}
            onRemoveFoundation={() => onRemoveFoundation(foundation.name, loc)}
          />
        ))}
      </div>
    );
  }

  /* ─── SINGLE FOUNDATION (Cyberaudio: max_per_character === 1) ─── */
  if (foundation) {
    return (
      <FoundationBlock
        lookup={lookup}
        allCyberware={allCyberware}
        foundation={foundation}
        installed={hasFoundation(allCyberware, foundation.name)}
        fromKit={isKitFoundation(allCyberware, foundation.name)}
        children={getOptionsIn(allCyberware, foundation.name)}
        catalog={categoryCatalog}
        remaining={remaining}
        onAdd={onAdd}
        onRemove={onRemove}
        onRemoveFoundation={() => onRemoveFoundation(foundation.name)}
      />
    );
  }

  /* ─── BODY SLOT CATEGORIES ─── */
  if (category.bodySlots) {
    const states = buildStates(allCyberware, lookup);
    const slots = locationSlotSummary(states).find((l) => l.location === category.type)!;

    return (
      <div className="space-y-3">
        <SlotBar used={slots.used} total={slots.limit} />

        {/* Installed */}
        {installed.length > 0 && (
          <div className="space-y-1">
            <span className="text-xs text-text-muted font-semibold">
              Installed ({installed.length})
            </span>
            {installed.map((item, i) => {
              const cat = categoryCatalog.find((c) => c.name === item.name);
              return (
                <div
                  key={i}
                  className="flex items-center justify-between px-2 py-1.5 bg-neon-cyan/5 border border-neon-cyan/20 rounded-none text-sm"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    {cat ? (
                      <CyberwareTooltip item={cat}>
                        <span className="cursor-help border-b border-dotted border-text-muted/30">{item.name}</span>
                      </CyberwareTooltip>
                    ) : (
                      <span>{item.name}</span>
                    )}
                    {item.humanity_cost > 0 && (
                      <Badge variant="outline" className="text-xs text-danger border-danger/50">
                        HL {item.humanity_cost}
                      </Badge>
                    )}
                    {cat && (
                      <Badge
                        variant="outline"
                        className={`text-xs ${
                          cat.type === 'fashionware'
                            ? 'text-warning border-warning/50'
                            : 'text-neon-green border-neon-green/50'
                        }`}
                      >
                        {cat.cost}eb<LuxuryTag item={cat} />
                      </Badge>
                    )}
                  </div>
                  {isKitPiece(item) ? <span className="text-xs text-text-muted">Starting kit</span> : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onRemove(item)}
                      className="h-6 w-6 p-0 text-danger hover:bg-danger/10 hover:text-danger"
                    >
                      <X className="w-3 h-3" />
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Available — OptionRow for consistent click-to-expand */}
        {categoryCatalog.length > 0 && (
          <div className="space-y-0.5">
            <div className="grid grid-cols-[1fr_3.5rem_5rem_auto] gap-2 px-2 py-0.5 text-[10px] text-text-muted uppercase tracking-wider">
              <span>Available ({categoryCatalog.length})</span>
              <span className="text-right">HL</span>
              <span className="text-right">Cost</span>
              <span />
            </div>
            {categoryCatalog.map((item) => {
              const alreadyInstalled = installed.some((c) => c.name === item.name);
              return (
                <OptionRow
                  lookup={lookup}
                  key={item.name}
                  opt={item}
                  remaining={itemRemaining}
                  isExpanded={expandedItemName === item.name}
                  pairedBlocked={alreadyInstalled && !canRepeat(item, '', allCyberware, lookup)}
                  installedInValue=""
                  blockedReason={fitsLocation(states, lookup(item.name) ?? { name: item.name }) ? undefined : LOCATION_FULL_TEXT}
                  onAdd={onAdd}
                  onToggleExpand={() =>
                    setExpandedItemName(expandedItemName === item.name ? null : item.name)
                  }
                />
              );
            })}
          </div>
        )}
      </div>
    );
  }

  /* ─── BORGWARE (no slot limit) ─── */
  return (
    <div className="space-y-3">
      {installed.length > 0 && (
        <div className="space-y-1">
          <span className="text-xs text-text-muted font-semibold">
            Installed ({installed.length})
          </span>
          {installed.map((item, i) => {
            const cat = categoryCatalog.find((c) => c.name === item.name);
            return (
              <div
                key={i}
                className="flex items-center justify-between px-2 py-1.5 bg-neon-cyan/5 border border-neon-cyan/20 rounded-none text-sm"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  {cat ? (
                    <CyberwareTooltip item={cat}>
                      <span className="cursor-help border-b border-dotted border-text-muted/30">{item.name}</span>
                    </CyberwareTooltip>
                  ) : (
                    <span>{item.name}</span>
                  )}
                  {item.humanity_cost > 0 && (
                    <Badge variant="outline" className="text-xs text-danger border-danger/50">
                      HL {item.humanity_cost}
                    </Badge>
                  )}
                  {cat && (
                    <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">
                      {cat.cost}eb<LuxuryTag item={cat} />
                    </Badge>
                  )}
                </div>
                {isKitPiece(item) ? <span className="text-xs text-text-muted">Starting kit</span> : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onRemove(item)}
                    className="h-6 w-6 p-0 text-danger hover:bg-danger/10 hover:text-danger"
                  >
                    <X className="w-3 h-3" />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Available — OptionRow for consistent click-to-expand */}
      {categoryCatalog.length > 0 && (
        <div className="space-y-0.5">
          <div className="grid grid-cols-[1fr_3.5rem_5rem_auto] gap-2 px-2 py-0.5 text-[10px] text-text-muted uppercase tracking-wider">
            <span>Available ({categoryCatalog.length})</span>
            <span className="text-right">HL</span>
            <span className="text-right">Cost</span>
            <span />
          </div>
          {categoryCatalog.map((item) => {
            const alreadyInstalled = installed.some((c) => c.name === item.name);
            const reason = borgwareBlockReason(item, wizardState, lookup)
              ?? (foundationMissing(item, slotHost(item) ?? '', allCyberware, lookup) ? 'needs' as const : null);
            return (
              <OptionRow
                lookup={lookup}
                key={item.name}
                opt={item}
                remaining={remaining}
                isExpanded={expandedItemName === item.name}
                pairedBlocked={alreadyInstalled && !canRepeat(item, '', allCyberware, lookup)}
                blockedReason={reason === null ? undefined : blockReasonText(reason)}
                installedInValue={slotHost(item) ?? ''}
                onAdd={onAdd}
                onToggleExpand={() =>
                  setExpandedItemName(expandedItemName === item.name ? null : item.name)
                }
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ─── MAIN STEP COMPONENT ─── */

export function StepCyberware({ state, dispatch, warnings }: StepProps) {
  const { catalog, status, snapshotVersion } = useWizardCatalog();
  const [selectedCategory, setSelectedCategory] = useState<CyberwareCategory | null>('neuralware');
  const [installFilter, setInstallFilter] = useState<'all' | 'mall' | 'clinic' | 'hospital'>('all');

  const cyberwareCatalog = catalog.cyberware;
  const lookup = useCyberwareLookup();

  const filteredCyberware = useMemo(() => {
    let result = cyberwareCatalog;
    if (state.sourcebookFilter !== 'all') {
      result = result.filter((c) => c.source === state.sourcebookFilter);
    }
    if (installFilter !== 'all') {
      result = result.filter((c) => c.install === installFilter);
    }
    return result;
  }, [cyberwareCatalog, state.sourcebookFilter, installFilter]);

  // snapshotVersion: computeEquipmentBudget prices from the snapshot, so a new snapshot re-prices the same state.
  const budget = useMemo(() => computeEquipmentBudget(state), [state, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  // A patron's money pays for cyberware of any kind (#483).
  const remaining = wizardMoney(state).equipment - budget.spent + patronMoneyLeft(budget);
  const fashionRemaining = fashionMoneyLeft(state, budget) + patronMoneyLeft(budget);

  const allCyberware = state.character.cyberware || [];
  const installedByCategory = useMemo(() => {
    const groups: Record<CyberwareCategory, CharacterCyberware[]> = {
      neuralware: [],
      cyberoptics: [],
      cyberaudio: [],
      cyberlimbs: [],
      internal: [],
      external: [],
      fashionware: [],
      borgware: [],
    };
    allCyberware.forEach((c) => {
      if (typeof c !== 'string') {
        groups[c.type as CyberwareCategory]?.push(c);
      }
    });
    return groups;
  }, [allCyberware]);

  const offered = useMemo(() => [...withoutSecondSpeedware(filteredCyberware, allCyberware, lookup)], [filteredCyberware, allCyberware, lookup]);

  // Humanity tracking
  const stats = state.character.stats ?? {};
  const derived = useMemo(() => getDerivedValues(stats), [stats]);
  const totalHL = useMemo(() => {
    return allCyberware.reduce((sum, c) => {
      if (typeof c !== 'string') {
        return sum + (c.humanity_cost ?? 0);
      }
      return sum;
    }, 0);
  }, [allCyberware]);
  const currentHumanity = derived.humanity - totalHL;
  const effectiveEmp = Math.max(0, Math.floor(currentHumanity / 10));
  const baseEmp = stats.EMP ?? 2;
  const empReduced = effectiveEmp < baseEmp;

  const handleAdd = (item: Cyberware, installedIn: string) => {
    const [newItem, pairedItem] = additions(item, installedIn, allCyberware);
    if (pairedItem) {
      dispatch({ type: 'ADD_CYBERWARE_PAIRED', item: newItem, pairedItem });
      return;
    }

    // #477 C1: adding a cyberlimb moves the natural-limb pieces of its kind and side into it.
    const side = newItem.location;
    const rekeyIntoLimb = item.foundational && side && limbKindOf(item.name)
      ? rekeyIntoLimbOnAdd(item.name, side, allCyberware, lookup)
      : undefined;
    dispatch({ type: 'ADD_CYBERWARE', cyberware: newItem, rekeyIntoLimb });
  };

  const handleRemove = (item: CharacterCyberware) => {
    // Paired options: remove from both sides at once
    const catalogItem = cyberwareCatalog.find((c) => c.name === item.name);
    if (catalogItem?.paired && item.installed_in && item.installed_in.includes(':')) {
      const foundationName = item.installed_in.split(':')[0];
      dispatch({ type: 'REMOVE_CYBERWARE_PAIRED', name: item.name, foundationName });
      return;
    }

    const index = allCyberware.indexOf(item); // the clicked copy, not the first of its name (#545)
    if (index !== -1) {
      dispatch({ type: 'REMOVE_CYBERWARE', index });
    }
  };

  const handleChipSkill = (item: CharacterCyberware, skill?: string) => {
    const index = allCyberware.indexOf(item);
    if (index !== -1) dispatch({ type: 'SET_CHIP_SKILL', index, skill });
  };

  const handleRemoveFoundation = (foundationName: string, location?: 'left' | 'right') => {
    // #477 R-A9: a removed cyberlimb's natural-limb pieces go back to the natural limb (at most one non-standard).
    dispatch({
      type: 'REMOVE_CYBERWARE_CASCADE',
      foundationName,
      location,
      rekeyNatural: location ? rekeyNaturalOnRemove(foundationName, location, allCyberware, lookup) : undefined,
    });
  };

  const toggleCategory = (type: CyberwareCategory) => {
    setSelectedCategory((prev) => (prev === type ? null : type));
  };

  const selectedCategoryData = selectedCategory
    ? CATEGORIES.find((c) => c.type === selectedCategory)
    : null;

  return (
    <div className="space-y-4">
      {/* Budget trackers */}
      <CreationBudgets state={state} budget={budget} />
      <KitPanel state={state} dispatch={dispatch} parts={['cyberware']} />
      <ComplianceBadge warnings={warnings} field="kit" />

      <PatronPanel state={state} dispatch={dispatch} catalog={cyberwareCatalog} />

      <ComplianceBadge warnings={warnings} field="patron" />
      <ComplianceBadge warnings={warnings} field="equipmentBudget" />
      <ComplianceBadge warnings={warnings} field="fashionSpill" />
      <ComplianceBadge warnings={warnings} field="catalogPricing" />
      <CatalogNotice
        availability={catalogAvailability(status, snapshotVersion, cyberwareCatalog)}
        label="cyberware"
        filteredEmpty={state.sourcebookFilter !== 'all' && cyberwareCatalog.every((c) => c.source !== state.sourcebookFilter)}
      />

      {/* Humanity tracker */}
      <div className="flex items-center gap-3 text-sm rounded-none border border-border bg-surface px-3 py-2">
        <Brain className="w-4 h-4 text-neon-cyan flex-shrink-0" />
        <span className="text-text-muted text-xs">Humanity</span>
        <span className="text-neon-cyan font-bold">{derived.humanity}</span>
        <span className="text-text-muted">&minus;</span>
        <span className="text-danger font-bold">{totalHL}</span>
        <span className="text-text-muted">=</span>
        <span
          className={`font-bold ${
            currentHumanity <= 0
              ? 'text-danger'
              : empReduced
                ? 'text-warning'
                : 'text-neon-green'
          }`}
        >
          {currentHumanity}
        </span>
        {empReduced && (
          <Badge variant="outline" className="text-xs text-warning border-warning/50 ml-auto">
            EMP {baseEmp} &rarr; {effectiveEmp}
          </Badge>
        )}
      </div>

      {/* Sidebar + detail panel */}
      <div className="grid grid-cols-[180px_1fr] gap-3 items-start">
        {/* Category sidebar */}
        <div className="flex flex-col gap-1">
          {CATEGORIES.map((cat) => (
            <CategoryButton
              key={cat.type}
              label={cat.label}
              count={installedByCategory[cat.type].length}
              isSelected={selectedCategory === cat.type}
              isFashion={cat.type === 'fashionware' && wizardMoney(state).fashion > 0}
              onClick={() => toggleCategory(cat.type)}
            />
          ))}
        </div>

        {/* Detail panel */}
        <div className="rounded-none border border-neon-cyan/30 bg-surface p-4 space-y-3 min-h-[300px]">
          {selectedCategoryData ? (
            <>
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold flex items-center gap-2">
                  {selectedCategoryData.label}
                  {selectedCategoryData.type === 'fashionware' && wizardMoney(state).fashion > 0 && (
                    <Badge variant="outline" className="text-xs text-warning border-warning/50">
                      Fashion budget
                    </Badge>
                  )}
                </h4>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-text-muted">Install:</span>
                  <Select
                    value={installFilter}
                    onValueChange={(v) => setInstallFilter(v as typeof installFilter)}
                  >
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

              <CategoryPanel
                category={selectedCategoryData}
                catalog={offered}
                installed={installedByCategory[selectedCategoryData.type]}
                allCyberware={allCyberware}
                remaining={remaining}
                fashionRemaining={fashionRemaining}
                onAdd={handleAdd}
                onRemove={handleRemove}
                onRemoveFoundation={handleRemoveFoundation}
                onChipSkill={handleChipSkill}
                lookup={lookup}
                wizardState={state}
              />
            </>
          ) : (
            <p className="text-center text-sm text-text-muted py-8">
              Select a category to browse and install cyberware
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
