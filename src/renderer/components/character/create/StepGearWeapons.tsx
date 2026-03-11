import { useState, useEffect, useMemo } from 'react';
import { Plus, X, ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { BudgetTracker } from './BudgetTracker';
import { CatalogCard } from './CatalogCard';
import { ComplianceBadge } from './ComplianceBadge';
import { computeEquipmentBudget, EQUIPMENT_BUDGET, FASHION_BUDGET } from './compliance';
import { WeaponTooltip } from './ItemTooltip';
import { apiClient } from '@/lib/api';
import { useSourcebookStore } from '@/state/sourcebookStore';
import type { StepProps } from './WizardShell';
import type { CharacterWeapon } from '@shared/types/character';
import type { Weapon } from '@shared/types/gamedata';

const WEAPON_TYPE_LABELS: Record<string, string> = {
  ranged: 'Ranged',
  melee: 'Melee',
  exotic: 'Exotic',
};

export function StepGearWeapons({ state, dispatch, warnings }: StepProps) {
  const catalogVersion = useSourcebookStore(s => s.catalogVersion);
  const [catalogOpen, setCatalogOpen] = useState(true);
  const [gearInput, setGearInput] = useState('');
  const [fashionName, setFashionName] = useState('');
  const [fashionCost, setFashionCost] = useState('');

  const [weaponsCatalog, setWeaponsCatalog] = useState<Weapon[]>([]);
  useEffect(() => {
    let cancelled = false;
    apiClient.get<{ items: Weapon[] }>('/api/sourcebooks/catalog?category=weapons')
      .then((data) => { if (!cancelled) setWeaponsCatalog(data.items); })
      .catch((err) => { console.warn('[StepGearWeapons] catalog fetch failed:', err); });
    return () => { cancelled = true; };
  }, [catalogVersion]);
  const weapons = useMemo(() => {
    if (state.sourcebookFilter === 'all') return weaponsCatalog;
    return weaponsCatalog.filter((w) => w.source === state.sourcebookFilter);
  }, [weaponsCatalog, state.sourcebookFilter]);
  const budget = useMemo(() => computeEquipmentBudget(state), [state]);

  const selectedWeapons = (state.character.weapons || []).filter(
    (w): w is CharacterWeapon => typeof w !== 'string'
  );

  const groupedWeapons = useMemo(() => {
    const groups: Record<string, Weapon[]> = {};
    weapons.forEach((w) => {
      if (!groups[w.type]) groups[w.type] = [];
      groups[w.type].push(w);
    });
    return groups;
  }, [weapons]);

  const handleAddWeapon = (w: Weapon) => {
    dispatch({
      type: 'ADD_WEAPON',
      weapon: {
        name: w.name,
        type: w.type,
        damage: w.damage,
        ammo: w.magazine,
        equipped: true,
      },
    });
  };

  const handleAddGear = () => {
    const trimmed = gearInput.trim();
    if (!trimmed) return;

    // Security: Input validation
    if (trimmed.length > 100) {
      console.warn('Gear input exceeds 100 characters');
      return;
    }

    // Basic sanitization: reject inputs with control characters
    if (/[\x00-\x1F\x7F]/.test(trimmed)) {
      console.warn('Gear input contains invalid control characters');
      return;
    }

    dispatch({ type: 'ADD_GEAR', item: trimmed });
    setGearInput('');
  };

  const handleAddFashion = () => {
    const trimmedName = fashionName.trim();
    const cost = parseInt(fashionCost, 10);
    if (!trimmedName || isNaN(cost) || cost < 0) return;

    // Security: Input validation (consistent with gear validation)
    if (trimmedName.length > 100) {
      console.warn('Fashion name exceeds 100 characters');
      return;
    }

    // Basic sanitization: reject inputs with control characters
    if (/[\x00-\x1F\x7F]/.test(trimmedName)) {
      console.warn('Fashion name contains invalid control characters');
      return;
    }

    dispatch({ type: 'ADD_FASHION', item: { name: trimmedName, cost } });
    setFashionName('');
    setFashionCost('');
  };

  return (
    <div className="space-y-6">
      {/* Budget Trackers */}
      <div className="space-y-2">
        <BudgetTracker label="Equipment Budget" budget={EQUIPMENT_BUDGET} spent={budget.spent} />
        <BudgetTracker label="Fashion Budget" budget={FASHION_BUDGET} spent={budget.fashionSpent} />
      </div>

      <ComplianceBadge warnings={warnings} field="equipmentBudget" />

      {/* Weapon Catalog */}
      <div className="border border-border rounded-none">
        <button
          type="button"
          onClick={() => setCatalogOpen(!catalogOpen)}
          className="flex items-center gap-2 w-full px-4 py-2 bg-surface hover:bg-surface/80 transition-colors"
        >
          {catalogOpen ? (
            <ChevronDown className="w-4 h-4 text-text-muted" />
          ) : (
            <ChevronRight className="w-4 h-4 text-text-muted" />
          )}
          <span className="font-semibold text-sm">Weapon Catalog ({weapons.length})</span>
        </button>
        {catalogOpen && (
          <div className="p-3 space-y-4">
            {Object.entries(groupedWeapons).map(([type, items]) => (
              <div key={type}>
                <h4 className="text-xs font-semibold text-text-muted mb-2 uppercase tracking-wider">
                  {WEAPON_TYPE_LABELS[type] || type}
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {items.map((w) => (
                    <CatalogCard
                      key={w.name}
                      name={w.name}
                      cost={w.cost}
                      onAdd={() => handleAddWeapon(w)}
                      notes={w.notes}
                    >
                      <p>
                        DMG {w.damage} &middot; ROF {w.rof}
                        {w.magazine ? ` \u00b7 Mag ${w.magazine}` : ''}
                        {' \u00b7 '}
                        {w.skill}
                      </p>
                      <p>
                        <Badge variant="outline" className="text-xs">
                          {w.concealable ? 'Yes' : 'No'}
                        </Badge>
                      </p>
                    </CatalogCard>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Selected Weapons */}
      {selectedWeapons.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-sm font-semibold text-text-muted">Selected Weapons</h4>
          {selectedWeapons.map((w, i) => {
            const cat = weaponsCatalog.find((cw) => cw.name === w.name);
            return (
              <div
                key={`${w.name}-${i}`}
                className="flex items-center justify-between px-3 py-1.5 bg-surface rounded-none text-sm"
              >
                <div className="flex items-center gap-2">
                  {cat ? (
                    <WeaponTooltip item={cat}>
                      <span className="cursor-help border-b border-dotted border-text-muted/30">{w.name}</span>
                    </WeaponTooltip>
                  ) : (
                    <span>{w.name}</span>
                  )}
                  <span className="text-xs text-text-muted">
                    DMG {w.damage}
                    {w.ammo ? ` \u00b7 Ammo ${w.ammo}` : ''}
                  </span>
                  {cat && (
                    <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">
                      {cat.cost}eb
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

      {/* General Gear */}
      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-text-muted">General Gear</h4>
        <div className="flex gap-2">
          <Input
            placeholder="Add gear item..."
            value={gearInput}
            onChange={(e) => setGearInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAddGear()}
            className="flex-1"
          />
          <Button variant="outline" size="sm" onClick={handleAddGear} disabled={!gearInput.trim()}>
            <Plus className="w-4 h-4" />
          </Button>
        </div>
        {(state.character.gear || []).map((item, i) => (
          <div
            key={`gear-${i}`}
            className="flex items-center justify-between px-3 py-1.5 bg-surface rounded-none text-sm"
          >
            <span>{item}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => dispatch({ type: 'REMOVE_GEAR', index: i })}
              className="h-6 w-6 p-0 text-danger hover:text-danger"
            >
              <X className="w-3 h-3" />
            </Button>
          </div>
        ))}
      </div>

      {/* Fashion Items */}
      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-text-muted">
          Fashion Items
          <span className="ml-2 text-xs font-normal text-warning">
            Unspent fashion eb are lost
          </span>
        </h4>
        <ComplianceBadge warnings={warnings} field="fashionBudget" />
        <div className="flex gap-2">
          <Input
            placeholder="Fashion item..."
            value={fashionName}
            onChange={(e) => setFashionName(e.target.value)}
            className="flex-1"
          />
          <Input
            type="number"
            placeholder="Cost"
            value={fashionCost}
            onChange={(e) => setFashionCost(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAddFashion()}
            className="w-24"
            min={0}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={handleAddFashion}
            disabled={!fashionName.trim() || !fashionCost}
          >
            <Plus className="w-4 h-4" />
          </Button>
        </div>
        {state.fashionItems.map((item, i) => (
          <div
            key={`fashion-${i}`}
            className="flex items-center justify-between px-3 py-1.5 bg-surface rounded-none text-sm"
          >
            <div className="flex items-center gap-2">
              <span>{item.name}</span>
              <Badge variant="outline" className="text-xs text-neon-green border-neon-green/50">
                {item.cost}eb
              </Badge>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => dispatch({ type: 'REMOVE_FASHION', index: i })}
              className="h-6 w-6 p-0 text-danger hover:text-danger"
            >
              <X className="w-3 h-3" />
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
