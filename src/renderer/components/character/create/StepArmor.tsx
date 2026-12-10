import { useMemo } from 'react';
import { Shield, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { BudgetTracker } from './BudgetTracker';
import { CatalogCard } from './CatalogCard';
import { ComplianceBadge } from './ComplianceBadge';
import { shieldArmors, slotArmors } from './armorSlots';
import { computeEquipmentBudget, EQUIPMENT_BUDGET, getAffordabilityVariant } from './compliance';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { useWizardCatalog } from './useWizardCatalog';
import { catalogAvailability } from './wizardCatalog';
import type { StepProps } from './WizardShell';
import type { Armor } from '@shared/types/gamedata';
import { worstArmorPenalty } from '@shared/combat/derivedStats';

export function StepArmor({ state, dispatch, warnings }: StepProps) {
  const { catalog, status, snapshotVersion } = useWizardCatalog();
  const armorCatalog = catalog.armor;
  const filteredArmor = useMemo(() => {
    if (state.sourcebookFilter === 'all') return armorCatalog;
    return armorCatalog.filter((a) => a.source === state.sourcebookFilter);
  }, [armorCatalog, state.sourcebookFilter]);
  // snapshotVersion: computeEquipmentBudget prices from the snapshot, so a new snapshot re-prices the same state.
  const budget = useMemo(() => computeEquipmentBudget(state), [state, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const remaining = EQUIPMENT_BUDGET - budget.spent;

  const headArmors = useMemo(() => slotArmors(filteredArmor, 'head'), [filteredArmor]);
  const bodyArmors = useMemo(() => slotArmors(filteredArmor, 'body'), [filteredArmor]);
  const shields = useMemo(() => shieldArmors(filteredArmor), [filteredArmor]);

  const selectedHead = state.armorSelections.head;
  const selectedBody = state.armorSelections.body;
  const selectedShield = state.armorSelections.shield;
  const selectedShieldItem = selectedShield
    ? armorCatalog.find((a) => a.name === selectedShield)
    : undefined;

  // Use full catalog for tooltip/detail lookups so selected items remain visible
  // even when a sourcebook filter is active
  const selectedHeadItem = selectedHead
    ? armorCatalog.find((a) => a.name === selectedHead)
    : undefined;
  const selectedBodyItem = selectedBody
    ? armorCatalog.find((a) => a.name === selectedBody)
    : undefined;

  // #470 (Core Rulebook PDF p.97, p.185): only the single worst worn penalty applies, once
  const wornPenalty = worstArmorPenalty([selectedHeadItem?.penalty ?? 0, selectedBodyItem?.penalty ?? 0]);

  // A "set" is armor that simultaneously covers BOTH head and body (e.g. Bodyweight Suit).
  // Items with covers: ["head","body"] but is_set absent/false fit in EITHER slot (player's choice).
  const isFullBodyArmor = (armor: Armor) => armor.is_set === true;

  const handleSelect = (_slot: 'head' | 'body', armor: Armor) => {
    if (isFullBodyArmor(armor)) {
      // Fill both slots simultaneously — dedup in compliance prevents double cost
      dispatch({ type: 'SELECT_ARMOR', slot: 'head', armorName: armor.name, sp: armor.sp ?? 0 });
      dispatch({ type: 'SELECT_ARMOR', slot: 'body', armorName: armor.name, sp: armor.sp ?? 0 });
    } else {
      dispatch({ type: 'SELECT_ARMOR', slot: _slot, armorName: armor.name, sp: armor.sp ?? 0 });
    }
  };

  const handleDeselect = (slot: 'head' | 'body') => {
    const currentName = slot === 'head' ? selectedHead : selectedBody;
    const armorItem = currentName ? armorCatalog.find((a) => a.name === currentName) : undefined;
    // Same name in both slots is one item (compliance charges it once): clear both, even when the
    // catalog no longer lists it (a set saved under a name the current catalog lacks).
    if ((armorItem && isFullBodyArmor(armorItem)) || (selectedHead !== undefined && selectedHead === selectedBody)) {
      // Clear both slots together for full-body armor
      dispatch({ type: 'SELECT_ARMOR', slot: 'head', armorName: null, sp: 0 });
      dispatch({ type: 'SELECT_ARMOR', slot: 'body', armorName: null, sp: 0 });
    } else {
      dispatch({ type: 'SELECT_ARMOR', slot, armorName: null, sp: 0 });
    }
  };

  /** A saved selection the current catalog does not list: keep it visible and removable. */
  const renderMissingSelection = (name: string, onRemove: () => void) => (
    <div className="flex items-center justify-between px-3 py-2 bg-surface-raised border border-warning/50 rounded-none text-sm">
      <div className="flex items-center gap-2">
        <span className="font-semibold">{name}</span>
        {/* Before any catalog has loaded every saved item would look missing; the section notice explains instead. */}
        {snapshotVersion !== null && (
          <Badge variant="outline" className="text-xs text-warning border-warning/50">
            not in catalog
          </Badge>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        onClick={onRemove}
        className="h-6 w-6 p-0 text-danger hover:text-danger"
        title="Remove"
      >
        <X className="w-3 h-3" />
      </Button>
    </div>
  );

  const renderSlot = (
    slot: 'head' | 'body',
    label: string,
    items: Armor[],
    selectedName: string | undefined,
    selectedItem: Armor | undefined
  ) => (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Shield className="w-4 h-4 text-text-muted" />
        <h4 className="text-sm font-semibold">{label} Armor</h4>
      </div>

      {/* Current selection */}
      {selectedItem ? (
        <div className="flex items-center justify-between px-3 py-2 bg-neon-cyan/5 border border-neon-cyan rounded-none text-sm">
          <div className="flex items-center gap-2">
            <span className="font-semibold">{selectedItem.name}</span>
            <Badge variant="outline" className="text-xs">
              SP {selectedItem.sp}
            </Badge>
            {selectedItem.penalty !== 0 && (
              <Badge variant="outline" className="text-xs text-danger border-danger/50">
                {selectedItem.penalty} REF/DEX/MOVE
              </Badge>
            )}
            <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">
              {selectedItem.cost}eb
            </Badge>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => handleDeselect(slot)}
            className="h-6 w-6 p-0 text-danger hover:text-danger"
            title="Remove"
          >
            <X className="w-3 h-3" />
          </Button>
        </div>
      ) : selectedName ? (
        renderMissingSelection(selectedName, () => handleDeselect(slot))
      ) : (
        <p className="text-xs text-text-muted italic px-3">No {label.toLowerCase()} armor selected</p>
      )}

      {/* Catalog */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {items.map((a) => {
          const isSelected = a.name === selectedName;
          const costAffordability = isSelected
            ? 'default'
            : getAffordabilityVariant(a.cost, remaining);
          return (
            <CatalogCard
              key={a.name}
              name={a.name}
              cost={a.cost}
              selected={isSelected}
              onAdd={isSelected ? undefined : () => handleSelect(slot, a)}
              onRemove={isSelected ? () => handleDeselect(slot) : undefined}
              notes={a.notes}
              costVariant={costAffordability}
            >
              <p>
                SP {a.sp}
                {a.penalty !== 0 ? ` \u00b7 Penalty ${a.penalty}` : ''}
              </p>
            </CatalogCard>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      <BudgetTracker label="Equipment Budget" budget={EQUIPMENT_BUDGET} spent={budget.spent} />
      <ComplianceBadge warnings={warnings} field="equipmentBudget" />
      <ComplianceBadge warnings={warnings} field="catalogPricing" />
      <CatalogNotice
        availability={catalogAvailability(status, snapshotVersion, armorCatalog)}
        label="armor"
        filteredEmpty={state.sourcebookFilter !== 'all' && filteredArmor.length === 0}
      />

      {renderSlot('head', 'Head', headArmors, selectedHead, selectedHeadItem)}
      {renderSlot('body', 'Body', bodyArmors, selectedBody, selectedBodyItem)}
      {wornPenalty !== 0 && (
        <p className="text-xs text-text-muted">
          Armor penalty {wornPenalty} REF/DEX/MOVE. Only the worst penalty applies.
        </p>
      )}

      {/* Shield (optional, one at most; HP instead of SP, Core Rulebook p.725) */}
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-text-muted" />
          <h4 className="text-sm font-semibold">Shield</h4>
        </div>

        {selectedShieldItem ? (
          <div className="flex items-center justify-between px-3 py-2 bg-neon-cyan/5 border border-neon-cyan rounded-none text-sm">
            <div className="flex items-center gap-2">
              <span className="font-semibold">{selectedShieldItem.name}</span>
              <Badge variant="outline" className="text-xs">
                HP {selectedShieldItem.hp}
              </Badge>
              <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">
                {selectedShieldItem.cost}eb
              </Badge>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => dispatch({ type: 'SELECT_SHIELD', shieldName: null })}
              className="h-6 w-6 p-0 text-danger hover:text-danger"
              title="Remove"
            >
              <X className="w-3 h-3" />
            </Button>
          </div>
        ) : selectedShield ? (
          renderMissingSelection(selectedShield, () => dispatch({ type: 'SELECT_SHIELD', shieldName: null }))
        ) : (
          <p className="text-xs text-text-muted italic px-3">No shield selected</p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {shields.map((a) => {
            const isSelected = a.name === selectedShield;
            return (
              <CatalogCard
                key={a.name}
                name={a.name}
                cost={a.cost}
                selected={isSelected}
                onAdd={isSelected ? undefined : () => dispatch({ type: 'SELECT_SHIELD', shieldName: a.name })}
                onRemove={isSelected ? () => dispatch({ type: 'SELECT_SHIELD', shieldName: null }) : undefined}
                notes={a.notes}
                costVariant={isSelected ? 'default' : getAffordabilityVariant(a.cost, remaining)}
              >
                <p>HP {a.hp}</p>
              </CatalogCard>
            );
          })}
        </div>
      </div>
    </div>
  );
}
