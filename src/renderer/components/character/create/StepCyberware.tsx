import { useState, useEffect, useMemo } from 'react';
import { X, Brain, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { BudgetTracker } from './BudgetTracker';
import { ComplianceBadge } from './ComplianceBadge';
import {
  computeEquipmentBudget,
  getDerivedValues,
  EQUIPMENT_BUDGET,
  FASHION_BUDGET,
} from './compliance';
import { parseDiceExpression } from './diceUtils';
import { CyberwareTooltip } from './ItemTooltip';
import { apiClient } from '@/lib/api';
import { useSourcebookStore } from '@/state/sourcebookStore';
import type { StepProps } from './WizardShell';
import type { CharacterCyberware } from '@shared/types/character';
import type { Cyberware, CyberwareCategory } from '@shared/types/gamedata';

/* ─── CATEGORY METADATA ─── */

const CATEGORIES: Array<{
  type: CyberwareCategory;
  label: string;
  foundational: boolean;
  bodySlots?: boolean;
}> = [
  { type: 'neuralware', label: 'Neuralware', foundational: true },
  { type: 'cyberoptics', label: 'Cyberoptics', foundational: true },
  { type: 'cyberaudio', label: 'Cyberaudio', foundational: true },
  { type: 'cyberlimbs', label: 'Cyberlimbs', foundational: true },
  { type: 'internal', label: 'Internal', foundational: false, bodySlots: true },
  { type: 'external', label: 'External', foundational: false, bodySlots: true },
  { type: 'fashionware', label: 'Fashionware', foundational: false, bodySlots: true },
  { type: 'borgware', label: 'Borgware', foundational: false },
];

const BODY_SLOT_LIMIT = 7;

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

function countUsedSlots(children: CharacterCyberware[], catalog: Cyberware[]): number {
  return children.reduce((sum, child) => {
    const cat = catalog.find((c) => c.name === child.name);
    return sum + (cat?.slot_cost ?? 1);
  }, 0);
}

function installedInKey(foundationName: string, location?: 'left' | 'right'): string {
  return location ? `${foundationName}:${location}` : foundationName;
}

function countBodySlots(cyberware: (string | CharacterCyberware)[]): number {
  // Count items with body slot cost (internal, external, fashionware)
  return cyberware.filter((c) =>
    typeof c !== 'string' &&
    ['internal', 'external', 'fashionware'].includes(c.type)
  ).length;
}

/* ─── SLOT BAR COMPONENT ─── */

function SlotBar({ used, total }: { used: number; total: number }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-text-muted">Slots:</span>
      <div className="flex gap-0.5">
        {Array.from({ length: total }, (_, i) => (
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

/* ─── FOUNDATION BLOCK ─── */

function FoundationBlock({
  foundation,
  location,
  installed,
  children,
  catalog,
  otherSideInstalled,
  onAdd,
  onRemove,
  onRemoveFoundation,
}: {
  foundation: Cyberware;
  location?: 'left' | 'right';
  installed: boolean;
  children: CharacterCyberware[];
  catalog: Cyberware[];
  otherSideInstalled?: boolean;
  onAdd: (item: Cyberware, installedIn: string) => void;
  onRemove: (item: CharacterCyberware) => void;
  onRemoveFoundation: () => void;
}) {
  const totalSlots = foundation.slots_provided ?? 0;
  const usedSlots = countUsedSlots(children, catalog);
  const hasSpace = usedSlots < totalSlots;
  const locationLabel = location ? ` (${location.charAt(0).toUpperCase() + location.slice(1)})` : '';
  const installedInValue = installedInKey(foundation.name, location);

  // Get available options for this foundation
  const availableOptions = catalog.filter((c) => {
    const matchesRequires = c.requires === foundation.name;
    const notInstalled = !children.some((child) => child.name === c.name);
    const fitsSlots = (c.slot_cost ?? 1) <= (totalSlots - usedSlots);
    return matchesRequires && notInstalled && fitsSlots;
  });

  return (
    <div className="border border-border rounded-none p-3 bg-surface/50 space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold">
            {foundation.name}{locationLabel}
          </span>
          {foundation.paired && (
            <Badge variant="outline" className="text-[10px] h-4">paired</Badge>
          )}
        </div>
        {installed ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={onRemoveFoundation}
            className="h-6 px-2 text-xs text-danger hover:text-danger"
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
            Install
          </Button>
        )}
      </div>

      {installed && totalSlots > 0 && (
        <>
          <SlotBar used={usedSlots} total={totalSlots} />

          {/* Installed options */}
          {children.length > 0 && (
            <div className="space-y-1">
              {children.map((child, i) => {
                const childCat = catalog.find((c) => c.name === child.name);
                return (
                  <div
                    key={i}
                    className="flex items-center justify-between px-2 py-1 bg-background/50 border border-border/50 rounded-none text-xs"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      {childCat ? (
                        <CyberwareTooltip item={childCat}>
                          <span className="cursor-help border-b border-dotted border-text-muted/30">{child.name}</span>
                        </CyberwareTooltip>
                      ) : (
                        <span>{child.name}</span>
                      )}
                      {childCat?.paired && (
                        <Badge variant="outline" className="text-[10px] h-4 text-neon-cyan border-neon-cyan/50">
                          paired
                        </Badge>
                      )}
                      {child.humanity_cost > 0 && (
                        <Badge variant="outline" className="text-[10px] text-danger border-danger/50">
                          HL {child.humanity_cost}
                        </Badge>
                      )}
                      {childCat && (
                        <Badge variant="outline" className="text-[10px] text-neon-green border-neon-green/50">
                          {childCat.cost}eb
                        </Badge>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onRemove(child)}
                      className="h-5 w-5 p-0 text-danger hover:text-danger"
                    >
                      <X className="w-3 h-3" />
                    </Button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Available options */}
          {hasSpace && availableOptions.length > 0 && (
            <div className="space-y-1">
              <span className="text-[10px] text-text-muted uppercase tracking-wider">
                Available Options
              </span>
              <div className="space-y-1">
                {availableOptions.map((opt) => {
                  const dice = parseDiceExpression(opt.humanity_loss);
                  const isPaired = !!opt.paired;
                  const pairedBlocked = isPaired && location && !otherSideInstalled;
                  return (
                    <div
                      key={opt.name}
                      className={`flex items-center justify-between px-2 py-1.5 bg-background border rounded-none text-xs ${
                        pairedBlocked ? 'border-danger/30 opacity-60' : 'border-border'
                      }`}
                    >
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-1">
                          <CyberwareTooltip item={opt}>
                            <span className="font-medium cursor-help border-b border-dotted border-text-muted/30">{opt.name}</span>
                          </CyberwareTooltip>
                          {isPaired && (
                            <Badge variant="outline" className="text-[10px] h-4 text-neon-cyan border-neon-cyan/50">
                              paired
                            </Badge>
                          )}
                        </div>
                        <span className="text-[10px] text-text-muted">
                          HL: {dice.display} • {opt.cost}eb
                          {(opt.slot_cost ?? 1) > 1 && ` • ${opt.slot_cost} slots`}
                          {isPaired && ' • syncs to both'}
                        </span>
                        {pairedBlocked && (
                          <span className="text-[10px] text-danger">
                            Requires both {foundation.name}s installed
                          </span>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onAdd(opt, installedInValue)}
                        disabled={!!pairedBlocked}
                        className="h-6 px-2 text-xs"
                      >
                        <Plus className="w-3 h-3" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ─── CATEGORY PANEL ─── */

function CategoryPanel({
  category,
  catalog,
  installed,
  allCyberware,
  onAdd,
  onRemove,
  onRemoveFoundation,
}: {
  category: typeof CATEGORIES[number];
  catalog: Cyberware[];
  installed: CharacterCyberware[];
  allCyberware: (string | CharacterCyberware)[];
  onAdd: (item: Cyberware, installedIn: string) => void;
  onRemove: (item: CharacterCyberware) => void;
  onRemoveFoundation: (foundationName: string, location?: 'left' | 'right') => void;
}) {
  const categoryCatalog = catalog.filter((c) => c.type === category.type);

  /* ─── NEURALWARE SPECIAL CASE ─── */
  if (category.type === 'neuralware') {
    const neuralLink = categoryCatalog.find((c) => c.name === 'Neural Link');
    const chipwareSocket = categoryCatalog.find((c) => c.chipware_socket);

    const hasNL = hasFoundation(allCyberware, 'Neural Link');
    const hasCS = hasFoundation(allCyberware, chipwareSocket?.name ?? '');

    const nlChildren = getOptionsIn(allCyberware, 'Neural Link');
    const csChildren = chipwareSocket
      ? getOptionsIn(allCyberware, chipwareSocket.name)
      : [];

    const chipwareOptions = categoryCatalog.filter((c) => c.chipware);

    return (
      <div className="space-y-3">
        {neuralLink && (
          <FoundationBlock
            foundation={neuralLink}
            installed={hasNL}
            children={nlChildren}
            catalog={categoryCatalog}
            onAdd={onAdd}
            onRemove={onRemove}
            onRemoveFoundation={() => onRemoveFoundation('Neural Link')}
          />
        )}

        {chipwareSocket && (
          <div className="border border-border rounded-none p-3 bg-surface/50 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">{chipwareSocket.name}</span>
              {hasCS ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onRemoveFoundation(chipwareSocket.name)}
                  className="h-6 px-2 text-xs text-danger hover:text-danger"
                >
                  Remove
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onAdd(chipwareSocket, '')}
                  disabled={!hasNL}
                  className="h-6 px-2 text-xs"
                >
                  Install
                </Button>
              )}
            </div>

            {!hasNL && (
              <p className="text-[10px] text-warning">Requires Neural Link</p>
            )}

            {hasCS && (
              <>
                {csChildren.length > 0 && (
                  <div className="space-y-1">
                    {csChildren.map((child, i) => {
                      const childCat = categoryCatalog.find((c) => c.name === child.name);
                      return (
                        <div
                          key={i}
                          className="flex items-center justify-between px-2 py-1 bg-background/50 border border-border/50 rounded-none text-xs"
                        >
                          {childCat ? (
                            <CyberwareTooltip item={childCat}>
                              <span className="cursor-help border-b border-dotted border-text-muted/30">{child.name}</span>
                            </CyberwareTooltip>
                          ) : (
                            <span>{child.name}</span>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onRemove(child)}
                            className="h-5 w-5 p-0 text-danger hover:text-danger"
                          >
                            <X className="w-3 h-3" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {csChildren.length === 0 && chipwareOptions.length > 0 && (
                  <div className="space-y-1">
                    <span className="text-[10px] text-text-muted uppercase tracking-wider">
                      Available Chipware (1 at a time)
                    </span>
                    <div className="space-y-1">
                      {chipwareOptions.map((opt) => {
                        const dice = parseDiceExpression(opt.humanity_loss);
                        return (
                          <div
                            key={opt.name}
                            className="flex items-center justify-between px-2 py-1.5 bg-background border border-border rounded-none text-xs"
                          >
                            <div className="flex flex-col gap-0.5">
                              <CyberwareTooltip item={opt}>
                                <span className="font-medium cursor-help border-b border-dotted border-text-muted/30">{opt.name}</span>
                              </CyberwareTooltip>
                              <span className="text-[10px] text-text-muted">
                                HL: {dice.display} • {opt.cost}eb
                              </span>
                            </div>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => onAdd(opt, chipwareSocket.name)}
                              className="h-6 px-2 text-xs"
                            >
                              <Plus className="w-3 h-3" />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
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

    const armOptions = categoryCatalog.filter((c) => c.limb_type === 'arm');
    const legOptions = categoryCatalog.filter((c) => c.limb_type === 'leg');
    const coverings = categoryCatalog.filter((c) => c.limb_type === 'covering');

    return (
      <div className="space-y-4">
        {/* Arms */}
        {cyberarm && (
          <div className="space-y-2">
            <h5 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              Cyberarms
            </h5>
            <div className="grid grid-cols-2 gap-2">
              {(['left', 'right'] as const).map((loc) => (
                <FoundationBlock
                  key={loc}
                  foundation={cyberarm}
                  location={loc}
                  installed={hasFoundation(allCyberware, 'Cyberarm', loc)}
                  children={getOptionsIn(allCyberware, 'Cyberarm', loc)}
                  catalog={armOptions}
                  otherSideInstalled={hasFoundation(allCyberware, 'Cyberarm', loc === 'left' ? 'right' : 'left')}
                  onAdd={onAdd}
                  onRemove={onRemove}
                  onRemoveFoundation={() => onRemoveFoundation('Cyberarm', loc)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Legs */}
        {cyberleg && (
          <div className="space-y-2">
            <h5 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              Cyberlegs
            </h5>
            <div className="grid grid-cols-2 gap-2">
              {(['left', 'right'] as const).map((loc) => (
                <FoundationBlock
                  key={loc}
                  foundation={cyberleg}
                  location={loc}
                  installed={hasFoundation(allCyberware, 'Cyberleg', loc)}
                  children={getOptionsIn(allCyberware, 'Cyberleg', loc)}
                  catalog={legOptions}
                  otherSideInstalled={hasFoundation(allCyberware, 'Cyberleg', loc === 'left' ? 'right' : 'left')}
                  onAdd={onAdd}
                  onRemove={onRemove}
                  onRemoveFoundation={() => onRemoveFoundation('Cyberleg', loc)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Coverings */}
        {coverings.length > 0 && (
          <div className="space-y-2">
            <h5 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              Cyberlimb Coverings
            </h5>
            <div className="space-y-1">
              {coverings.map((opt) => {
                const dice = parseDiceExpression(opt.humanity_loss);
                return (
                  <div
                    key={opt.name}
                    className="flex items-center justify-between px-2 py-1.5 bg-background border border-border rounded-none text-xs"
                  >
                    <div className="flex flex-col gap-0.5">
                      <CyberwareTooltip item={opt}>
                        <span className="font-medium cursor-help border-b border-dotted border-text-muted/30">{opt.name}</span>
                      </CyberwareTooltip>
                      <span className="text-[10px] text-text-muted">
                        HL: {dice.display} • {opt.cost}eb
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onAdd(opt, '')}
                      className="h-6 px-2 text-xs"
                    >
                      <Plus className="w-3 h-3" />
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  }

  /* ─── FOUNDATIONS WITH LEFT/RIGHT (Cyberoptics: max_per_character >= 2) ─── */
  const foundation = categoryCatalog.find((c) => c.foundational);
  if (foundation && foundation.max_per_character && foundation.max_per_character >= 2) {
    return (
      <div className="grid grid-cols-2 gap-2">
        {(['left', 'right'] as const).map((loc) => (
          <FoundationBlock
            key={loc}
            foundation={foundation}
            location={loc}
            installed={hasFoundation(allCyberware, foundation.name, loc)}
            children={getOptionsIn(allCyberware, foundation.name, loc)}
            catalog={categoryCatalog}
            otherSideInstalled={hasFoundation(allCyberware, foundation.name, loc === 'left' ? 'right' : 'left')}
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
        foundation={foundation}
        installed={hasFoundation(allCyberware, foundation.name)}
        children={getOptionsIn(allCyberware, foundation.name)}
        catalog={categoryCatalog}
        onAdd={onAdd}
        onRemove={onRemove}
        onRemoveFoundation={() => onRemoveFoundation(foundation.name)}
      />
    );
  }

  /* ─── BODY SLOT CATEGORIES ─── */
  if (category.bodySlots) {
    const usedSlots = countBodySlots(allCyberware);
    const hasSpace = usedSlots < BODY_SLOT_LIMIT;

    return (
      <div className="space-y-3">
        <SlotBar used={usedSlots} total={BODY_SLOT_LIMIT} />

        {/* Installed */}
        {installed.length > 0 && (
          <div className="space-y-1">
            <span className="text-xs text-text-muted font-semibold">
              Installed ({installed.length})
            </span>
            {installed.map((item) => {
              const cat = categoryCatalog.find((c) => c.name === item.name);
              return (
                <div
                  key={item.name}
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
                        {cat.cost}eb
                      </Badge>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onRemove(item)}
                    className="h-6 w-6 p-0 text-danger hover:text-danger"
                  >
                    <X className="w-3 h-3" />
                  </Button>
                </div>
              );
            })}
          </div>
        )}

        {/* Available */}
        {hasSpace && categoryCatalog.length > 0 && (
          <div className="space-y-1">
            <span className="text-xs text-text-muted font-semibold">
              Available ({categoryCatalog.length})
            </span>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {categoryCatalog.map((item) => {
                const dice = parseDiceExpression(item.humanity_loss);
                const alreadyInstalled = installed.some((c) => c.name === item.name);
                return (
                  <div
                    key={item.name}
                    className="flex items-center justify-between px-2 py-1.5 bg-background border border-border rounded-none text-xs"
                  >
                    <div className="flex flex-col gap-0.5">
                      <CyberwareTooltip item={item}>
                        <span className="font-medium cursor-help border-b border-dotted border-text-muted/30">{item.name}</span>
                      </CyberwareTooltip>
                      <span className="text-[10px] text-text-muted">
                        HL: {dice.display} • {item.cost}eb
                      </span>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onAdd(item, '')}
                      disabled={alreadyInstalled}
                      className="h-6 px-2 text-xs"
                    >
                      <Plus className="w-3 h-3" />
                    </Button>
                  </div>
                );
              })}
            </div>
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
          {installed.map((item) => {
            const cat = categoryCatalog.find((c) => c.name === item.name);
            return (
              <div
                key={item.name}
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
                      {cat.cost}eb
                    </Badge>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onRemove(item)}
                  className="h-6 w-6 p-0 text-danger hover:text-danger"
                >
                  <X className="w-3 h-3" />
                </Button>
              </div>
            );
          })}
        </div>
      )}

      {categoryCatalog.length > 0 && (
        <div className="space-y-1">
          <span className="text-xs text-text-muted font-semibold">
            Available ({categoryCatalog.length})
          </span>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {categoryCatalog.map((item) => {
              const dice = parseDiceExpression(item.humanity_loss);
              const alreadyInstalled = installed.some((c) => c.name === item.name);
              return (
                <div
                  key={item.name}
                  className="flex items-center justify-between px-2 py-1.5 bg-background border border-border rounded-none text-xs"
                >
                  <div className="flex flex-col gap-0.5">
                    <CyberwareTooltip item={item}>
                      <span className="font-medium cursor-help border-b border-dotted border-text-muted/30">{item.name}</span>
                    </CyberwareTooltip>
                    <span className="text-[10px] text-text-muted">
                      HL: {dice.display} • {item.cost}eb
                    </span>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onAdd(item, '')}
                    disabled={alreadyInstalled}
                    className="h-6 px-2 text-xs"
                  >
                    <Plus className="w-3 h-3" />
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── MAIN STEP COMPONENT ─── */

export function StepCyberware({ state, dispatch, warnings }: StepProps) {
  const catalogVersion = useSourcebookStore(s => s.catalogVersion);
  const [selectedCategory, setSelectedCategory] = useState<CyberwareCategory | null>(null);

  const [cyberwareCatalog, setCyberwareCatalog] = useState<Cyberware[]>([]);
  useEffect(() => {
    let cancelled = false;
    apiClient.get<{ items: Cyberware[] }>('/api/sourcebooks/catalog?category=cyberware')
      .then((data) => { if (!cancelled) setCyberwareCatalog(data.items); })
      .catch((err) => { console.warn('[StepCyberware] catalog fetch failed:', err); });
    return () => { cancelled = true; };
  }, [catalogVersion]);
  const filteredCyberware = useMemo(() => {
    if (state.sourcebookFilter === 'all') return cyberwareCatalog;
    return cyberwareCatalog.filter((c) => c.source === state.sourcebookFilter);
  }, [cyberwareCatalog, state.sourcebookFilter]);
  const budget = useMemo(() => computeEquipmentBudget(state), [state]);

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
    const dice = parseDiceExpression(item.humanity_loss);
    const hl = dice.preset;
    const newItem: CharacterCyberware = {
      name: item.name,
      type: item.type,
      humanity_cost: hl,
      active: true,
    };

    if (item.foundational) {
      // Foundation install: installedIn carries the side ('left'/'right' or '')
      if (installedIn === 'left' || installedIn === 'right') {
        newItem.location = installedIn;
      }
    } else if (installedIn) {
      // Option/standalone: installedIn is the parent key (e.g., "Neural Link", "Cybereye:left")
      newItem.installed_in = installedIn;
    }

    // Paired options: add to both sides simultaneously
    if (item.paired && installedIn && installedIn.includes(':')) {
      const [foundationName, side] = installedIn.split(':');
      const otherSide = side === 'left' ? 'right' : 'left';
      const otherKey = `${foundationName}:${otherSide}`;
      const otherExists = hasFoundation(allCyberware, foundationName, otherSide as 'left' | 'right');
      const alreadyInOther = allCyberware.some(
        (c) => typeof c !== 'string' && c.name === item.name && c.installed_in === otherKey
      );

      if (otherExists && !alreadyInOther) {
        const pairedItem: CharacterCyberware = {
          name: item.name,
          type: item.type,
          humanity_cost: hl,
          active: true,
          installed_in: otherKey,
        };
        dispatch({ type: 'ADD_CYBERWARE_PAIRED', item: newItem, pairedItem });
        return;
      }
    }

    dispatch({ type: 'ADD_CYBERWARE', cyberware: newItem });
  };

  const handleRemove = (item: CharacterCyberware) => {
    // Paired options: remove from both sides at once
    const catalogItem = cyberwareCatalog.find((c) => c.name === item.name);
    if (catalogItem?.paired && item.installed_in && item.installed_in.includes(':')) {
      const foundationName = item.installed_in.split(':')[0];
      dispatch({ type: 'REMOVE_CYBERWARE_PAIRED', name: item.name, foundationName });
      return;
    }

    const index = allCyberware.findIndex((c) =>
      typeof c !== 'string' &&
      c.name === item.name &&
      c.location === item.location &&
      c.installed_in === item.installed_in
    );
    if (index !== -1) {
      dispatch({ type: 'REMOVE_CYBERWARE', index });
    }
  };

  const handleRemoveFoundation = (foundationName: string, location?: 'left' | 'right') => {
    dispatch({
      type: 'REMOVE_CYBERWARE_CASCADE',
      foundationName,
      location,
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
      <div className="grid grid-cols-2 gap-2">
        <BudgetTracker label="Equipment Budget" budget={EQUIPMENT_BUDGET} spent={budget.spent} />
        <BudgetTracker label="Fashion Budget" budget={FASHION_BUDGET} spent={budget.fashionSpent} />
      </div>

      <ComplianceBadge warnings={warnings} field="equipmentBudget" />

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

      {/* Category grid */}
      <div className="grid grid-cols-4 gap-2">
        {CATEGORIES.map((cat) => (
          <CategoryButton
            key={cat.type}
            label={cat.label}
            count={installedByCategory[cat.type].length}
            isSelected={selectedCategory === cat.type}
            isFashion={cat.type === 'fashionware'}
            onClick={() => toggleCategory(cat.type)}
          />
        ))}
      </div>

      {/* Detail panel */}
      {selectedCategoryData && (
        <div className="rounded-none border border-neon-cyan/30 bg-surface p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold flex items-center gap-2">
              {selectedCategoryData.label}
              {selectedCategoryData.type === 'fashionware' && (
                <Badge variant="outline" className="text-xs text-warning border-warning/50">
                  Fashion budget
                </Badge>
              )}
            </h4>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectedCategory(null)}
              className="h-6 w-6 p-0 text-text-muted"
            >
              <X className="w-3 h-3" />
            </Button>
          </div>

          <CategoryPanel
            category={selectedCategoryData}
            catalog={filteredCyberware}
            installed={installedByCategory[selectedCategoryData.type]}
            allCyberware={allCyberware}
            onAdd={handleAdd}
            onRemove={handleRemove}
            onRemoveFoundation={handleRemoveFoundation}
          />
        </div>
      )}

      {/* Prompt when nothing selected */}
      {!selectedCategory && (
        <p className="text-center text-sm text-text-muted py-2">
          Select a category above to browse and install cyberware
        </p>
      )}
    </div>
  );
}
