import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LockToggle } from './LockToggle';
import { ComplianceBadge } from './ComplianceBadge';
import { RolledStats } from './RolledStats';
import { STAT_NAMES, activeGuidedMethod, hasSeveralRoles, isFieldLocked } from './wizardState';
import { creationBodyEffects, EDIT_DERIVED_NOTE, getDerivedValues } from './compliance';
import { useCatalogStore } from '@/state/catalogStore';
import { withKit } from './kitState';
import {
  CREATION_STAT_MAX, CREATION_STAT_MIN, DEFAULT_STAT_RANK, STAT_RANKS, statPointBudget,
} from '@shared/data/creationRules';
import { MAX_RANK, START_RANK } from '@shared/rules/roleRanks';
import type { StepProps } from './WizardShell';
import type { CharacterStats, CyberpunkRole } from '@shared/types/character';
import { guidedMethod } from '@shared/data/creationMethods';
import { ROLE_ABILITIES } from '@shared/types/character';

export function StepStats({ state, dispatch, warnings }: StepProps) {
  const stats = state.character.stats ?? {};
  const guided = activeGuidedMethod(state);
  // A saved character with rolled STATs never had a point pool (#484).
  const pointBuy = guidedMethod(state.character.creation_method) === undefined;
  const role = state.character.role as CyberpunkRole | undefined;
  const roleAbility = role ? ROLE_ABILITIES[role] : undefined;
  const roleAbilityRank = state.character.role_ability_rank;
  const lowest = hasSeveralRoles(state) ? 1 : START_RANK; // #503: a bought Role began at 1

  // Calculate points remaining
  const pointsUsed = useMemo(() => {
    return STAT_NAMES.reduce((sum, stat) => sum + (stats[stat] ?? 2), 0);
  }, [stats]);

  const statPoints = statPointBudget(state.character.stat_rank);
  const pointsRemaining = statPoints - pointsUsed;

  // Calculate derived values (BODY implants of the build included, #487)
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const derivedValues = useMemo(() => {
    return getDerivedValues(stats, creationBodyEffects(withKit(state)));
  }, [state, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // Determine points counter color
  const pointsColor =
    pointsRemaining === 0
      ? 'text-neon-green'
      : pointsRemaining > 0
        ? 'text-neon-cyan'
        : 'text-danger';

  const handleStatChange = (stat: keyof CharacterStats, delta: number) => {
    const currentValue = stats[stat] ?? 2;
    const newValue = currentValue + delta;

    dispatch({
      type: 'SET_STAT',
      stat,
      value: newValue,
    });
  };

  return (
    <div className="space-y-6">
      {guided ? (
        <RolledStats state={state} dispatch={dispatch} warnings={warnings} method={guided} />
      ) : (
        <>
          {/* STAT points by rank of character (#482): chosen once, for a new character */}
          {!state.editing && (
            <div>
              <span id="stat-rank-label" className="text-sm font-medium text-text-muted mb-1 block">Rank of character</span>
              <Select
                value={state.character.stat_rank ?? DEFAULT_STAT_RANK}
                onValueChange={(value) => dispatch({ type: 'SET_FIELD', field: 'stat_rank', value })}
              >
                <SelectTrigger aria-labelledby="stat-rank-label" className="max-w-md">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STAT_RANKS.map((r) => (
                    <SelectItem key={r.id} value={r.id}>{r.label} ({r.points} points)</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-text-muted">
                The book recommends Starting Character for a new character; another rank changes the play balance (Core PDF p.79).
              </p>
            </div>
          )}

          {/* Points Counter */}
          <div className="flex items-center justify-between">
            {pointBuy ? (
              <h3 className="text-xl font-bold text-text">
                Points Remaining:{' '}
                <span className={pointsColor}>
                  {pointsRemaining} / {statPoints}
                </span>
              </h3>
            ) : (
              <h3 className="text-xl font-bold text-text">STATs rolled at creation</h3>
            )}
            <ComplianceBadge warnings={warnings} field="stats" />
          </div>

          {/* Stat Allocation Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {STAT_NAMES.map((stat) => {
              const value = stats[stat] ?? 2;
              const locked = isFieldLocked(state, stat);
              const canDecrease = value > CREATION_STAT_MIN && !locked;
              const canIncrease = value < CREATION_STAT_MAX && (!pointBuy || pointsRemaining > 0) && !locked;

              return (
                <div key={stat} className="flex items-center gap-2">
                  {/* Stat Label */}
                  <span className="w-16 text-text font-medium">{stat}</span>

                  {/* Minus Button */}
                  <Button
                    variant="outline"
                    size="icon"
                    disabled={!canDecrease}
                    onClick={() => handleStatChange(stat, -1)}
                  >
                    −
                  </Button>

                  {/* Value Display */}
                  <div className="w-10 text-center text-neon-cyan font-bold text-lg">
                    {value}
                  </div>

                  {/* Plus Button */}
                  <Button
                    variant="outline"
                    size="icon"
                    disabled={!canIncrease}
                    onClick={() => handleStatChange(stat, 1)}
                  >
                    +
                  </Button>

                  {/* Lock Toggle */}
                  <LockToggle
                    locked={locked}
                    onToggle={() =>
                      dispatch({ type: 'TOGGLE_LOCK', field: stat })
                    }
                  />
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Derived Values Panel */}
      <div className="rounded-none border border-border bg-surface p-4">
        <h4 className="text-lg font-bold text-text mb-4">Derived Values</h4>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <span className="text-text-muted">HP:</span>{' '}
            <span className="text-neon-cyan font-bold">{derivedValues.hp}</span>
          </div>
          <div>
            <span className="text-text-muted">Seriously Wounded:</span>{' '}
            <span className="text-neon-cyan font-bold">
              {derivedValues.seriouslyWoundedThreshold}
            </span>
          </div>
          <div>
            <span className="text-text-muted">Death Save:</span>{' '}
            <span className="text-neon-cyan font-bold">
              {derivedValues.deathSave}
            </span>
          </div>
          <div>
            <span className="text-text-muted">Humanity:</span>{' '}
            <span className="text-neon-cyan font-bold">
              {derivedValues.humanity}
            </span>
          </div>
        </div>
        {state.editing && (
          <p className="text-xs text-text-muted mt-3">
            {EDIT_DERIVED_NOTE}
          </p>
        )}
      </div>

      {/* Role Ability Rank */}
      {roleAbility && (
        <div className="rounded-none border border-border bg-surface p-4">
          <h4 className="text-lg font-bold text-text mb-4">Role Ability</h4>
          <div className="flex items-center gap-2">
            <span className="w-40 text-text font-medium">
              {roleAbility.name}
            </span>
            <Button
              variant="outline"
              size="icon"
              aria-label="Lower the rank"
              disabled={roleAbilityRank === undefined || roleAbilityRank <= lowest}
              onClick={() => dispatch({ type: 'SET_FIELD', field: 'role_ability_rank', value: roleAbilityRank! - 1 })}
            >
              −
            </Button>
            <div className={`${roleAbilityRank === undefined ? 'px-2' : 'w-10'} text-center text-neon-cyan font-bold text-lg`}>
              {roleAbilityRank ?? 'not set'}
            </div>
            <Button
              variant="outline"
              size="icon"
              aria-label="Raise the rank"
              disabled={roleAbilityRank !== undefined && roleAbilityRank >= MAX_RANK}
              onClick={() => dispatch({ type: 'SET_FIELD', field: 'role_ability_rank', value: Math.max(lowest, (roleAbilityRank ?? 0) + 1) })}
            >
              +
            </Button>
          </div>
          {!state.editing && (
            <p className="mt-2 text-xs text-text-muted">
              Every new character starts at rank {START_RANK} (Core PDF p.43). More only with your GM's permission, less never (p.143).
            </p>
          )}
        </div>
      )}
    </div>
  );
}
