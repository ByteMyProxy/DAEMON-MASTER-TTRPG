import { readLifepath } from '@shared/data/lifepath';
import { LifepathView } from '../LifepathView';
import { useMemo } from 'react';
import { Pencil, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CreationBudgets } from './CreationBudgets';
import { withKit } from './kitState';
import {
  creationBodyEffects,
  EDIT_DERIVED_NOTE,
  getDerivedValues,
  computeEquipmentBudget,
  startingMoney,
  wizardMoney,
  severityTextClass,
  blockingErrors,
} from './compliance';
import { useCatalogStore } from '@/state/catalogStore';
import { qualityName } from '@shared/data/weaponQuality';
import { ammoTypeText } from '@shared/data/ammoUnit';
import { creationQty } from '@shared/data/creationPurchases';
import { patronText } from '@shared/data/patron';
import { STAT_NAMES } from './wizardState';
import { getArmor, getEconomy } from '@shared/data/GameDataLoader';
import { startingLiving } from '@shared/rules/living';
import { originText } from '@shared/data/culturalOrigin';
import { CREATION_METHODS, DEFAULT_CREATION_METHOD } from '@shared/data/creationMethods';
import type { StepProps } from './WizardShell';
import type {
  CharacterWeapon,
  CharacterCyberware,
  CharacterArmor,
} from '@shared/types/character';

function SectionHeader({ title, onEdit }: { title: string; onEdit?: () => void }) {
  return (
    <div className="flex items-center justify-between border-b border-border pb-1 mb-2">
      <h3 className="text-sm font-semibold text-neon-cyan uppercase tracking-wider">{title}</h3>
      {onEdit && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onEdit}
          className="h-6 px-2 text-xs text-text-muted hover:text-neon-cyan"
        >
          <Pencil className="w-3 h-3 mr-1" />
          Edit
        </Button>
      )}
    </div>
  );
}

export function StepReview({ state: wizard, dispatch, warnings }: StepProps) {
  // snapshotVersion: the kit (#486) and the prices are read from the snapshot, so a new one re-reads the same state.
  const snapshotVersion = useCatalogStore((s) => s.snapshotVersion);
  const state = useMemo(() => withKit(wizard), [wizard, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const stats = state.character.stats ?? {};
  const derived = useMemo(() => getDerivedValues(stats, creationBodyEffects(state)), [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const budget = useMemo(() => computeEquipmentBudget(wizard), [wizard, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // #616: what the server gives the new character
  const start = useMemo(() => (wizard.editing ? undefined : startingLiving(wizard.character.role ?? '', getEconomy())), [wizard, snapshotVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const skills = state.character.skills ?? [];
  const weapons = (state.character.weapons ?? []).filter(
    (w): w is CharacterWeapon => typeof w !== 'string'
  );
  const cyberware = (state.character.cyberware ?? []).filter(
    (c): c is CharacterCyberware => typeof c !== 'string'
  );
  const gear = (state.character.gear ?? []).map((g) => {
    if (typeof g === 'string') return g;
    const quantity = creationQty(g);
    const name = g.ammo_type ? `${g.name} (${ammoTypeText(g.ammo_type)})` : g.name;
    return quantity > 1 ? `${name} x${quantity}` : name;
  });

  const armorData =
    state.character.armor && 'head_sp' in state.character.armor
      ? (state.character.armor as CharacterArmor)
      : null;

  const patron = patronText(state.character.patron);
  const problems = blockingErrors(warnings).length;

  const goToStep = (step: number) => dispatch({ type: 'SET_STEP', step });
  // #658: purchases are read-only when editing, so their sections have no Edit button.
  const editPurchases = (step: number) => (state.editing ? undefined : () => goToStep(step));

  // Humanity & effective EMP (CPR rule: current EMP = floor(currentHumanity / 10))
  const cyberwareCost = cyberware.reduce((sum, c) => sum + (c.humanity_cost ?? 0), 0);
  const baseEmp = stats.EMP ?? 2;
  const startingHumanity = baseEmp * 10;
  const currentHumanity = startingHumanity - cyberwareCost;
  const effectiveEmp = Math.max(0, Math.floor(currentHumanity / 10));

  // Fashion budget remaining
  const fashionRemaining = wizardMoney(state).fashion - budget.fashionSpent;

  // Allocated skills (level > 0), sorted by level desc then name
  const allocatedSkills = useMemo(
    () =>
      skills
        .filter((s) => s.level > 0)
        .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name)),
    [skills]
  );

  // Remaining money (same rule as the saved character, see startingMoney)
  const moneyRemaining = startingMoney(wizard, budget);

  return (
    <div className="space-y-6">
      {/* Compliance Warnings */}
      {warnings.length > 0 && (
        <div className="rounded-none border border-yellow-400/50 bg-yellow-400/5 p-3 space-y-1">
          <h3 className="text-sm font-semibold text-yellow-400 mb-2">
            <AlertTriangle className="w-4 h-4 inline mr-1" />
            {problems > 0 ? `${problems} to fix before you can finish` : 'Notes'}
          </h3>
          {warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-2 text-sm">
              <AlertTriangle
                className={`w-3 h-3 mt-0.5 flex-shrink-0 ${
                  severityTextClass(w.severity)
                }`}
              />
              <span className={severityTextClass(w.severity)}>
                {w.message}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Identity */}
      <div>
        <SectionHeader title="Identity" onEdit={() => goToStep(0)} />
        <div className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-2 text-sm">
          <div>
            <span className="text-text-muted">Name:</span>{' '}
            <span className="text-text font-medium">{state.character.name || '\u2014'}</span>
          </div>
          <div>
            <span className="text-text-muted">Role:</span>{' '}
            <span className="text-text font-medium">{state.character.role || '\u2014'}</span>
          </div>
          <div>
            <span className="text-text-muted">Method:</span>{' '}
            <span className="text-text font-medium">
              {CREATION_METHODS.find((m) => m.id === (state.character.creation_method ?? DEFAULT_CREATION_METHOD))?.label}
            </span>
          </div>
          {start && (
            <div className="col-span-2 md:col-span-3">
              <span className="text-text-muted">Starts in:</span>{' '}
              <span className="text-text font-medium">{start.home?.name}, Lifestyle {start.lifestyle?.name}</span>
              <span className="text-text-muted"> (first month paid)</span>
            </div>
          )}
          {originText(state.character.cultural_origin) && (
            <div>
              <span className="text-text-muted">Origin:</span>{' '}
              <span className="text-text font-medium">{originText(state.character.cultural_origin)}</span>
            </div>
          )}
          {state.character.handle && (
            <div>
              <span className="text-text-muted">Handle:</span>{' '}
              <span className="text-text font-medium">{state.character.handle}</span>
            </div>
          )}
        </div>
      </div>

      {/* Stats + Derived Values */}
      <div>
        <SectionHeader title="Stats" onEdit={() => goToStep(1)} />
        <div className="grid grid-cols-5 gap-2 text-sm mb-3">
          {STAT_NAMES.map((stat) => {
            const base = stats[stat] ?? 2;
            const isEmpReduced = stat === 'EMP' && effectiveEmp < baseEmp;
            return (
              <div key={stat} className="bg-surface rounded-none px-2 py-1 text-center">
                <div className="text-xs text-text-muted">{stat}</div>
                {isEmpReduced ? (
                  <>
                    <div className="text-lg font-bold text-warning">{effectiveEmp}</div>
                    <div className="text-xs text-text-muted line-through">{base}</div>
                  </>
                ) : (
                  <div className="text-lg font-bold text-neon-cyan">{base}</div>
                )}
              </div>
            );
          })}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
          <div className="bg-surface rounded-none px-2 py-1.5">
            <span className="text-text-muted text-xs">HP:</span>{' '}
            <span className="font-medium">{derived.hp}</span>
          </div>
          <div className="bg-surface rounded-none px-2 py-1.5">
            <span className="text-text-muted text-xs">Seriously Wounded:</span>{' '}
            <span className="font-medium">{derived.seriouslyWoundedThreshold}</span>
          </div>
          <div className="bg-surface rounded-none px-2 py-1.5">
            <span className="text-text-muted text-xs">Death Save:</span>{' '}
            <span className="font-medium">
              {derived.deathSave}
            </span>
          </div>
          <div className="bg-surface rounded-none px-2 py-1.5">
            <span className="text-text-muted text-xs">Humanity:</span>{' '}
            <span
              className={`font-medium ${
                currentHumanity < startingHumanity ? 'text-warning' : ''
              }`}
            >
              {currentHumanity} / {startingHumanity}
            </span>
          </div>
        </div>
        {state.editing && <p className="text-xs text-text-muted mt-2">{EDIT_DERIVED_NOTE}</p>}
      </div>

      {/* Skills */}
      <div>
        <SectionHeader
          title={`Skills (${allocatedSkills.length})`}
          onEdit={() => goToStep(2)}
        />
        {allocatedSkills.length > 0 ? (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-x-4 gap-y-0.5 text-sm">
            {allocatedSkills.map((s) => (
              <div key={s.name} className="flex items-center justify-between">
                <span className="text-text-muted truncate">{s.name}</span>
                <span className="font-medium text-neon-cyan ml-2">{s.level}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-text-muted text-sm">No skills allocated</p>
        )}
      </div>

      {/* Weapons & Gear */}
      <div>
        <SectionHeader title="Weapons & Gear" onEdit={editPurchases(3)} />
        {weapons.length > 0 ? (
          <div className="space-y-1 mb-3">
            {weapons.map((w, i) => (
              <div
                key={`w-${i}`}
                className="flex items-center justify-between bg-surface rounded-none px-3 py-1 text-sm"
              >
                <span className="font-medium">{qualityName(w.name, w.quality)}</span>
                <span className="text-text-muted text-xs">
                  DMG {w.damage} &middot; {w.type}
                  {w.ammo ? ` \u00b7 Magazine ${w.ammo}` : ''}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-text-muted text-sm mb-3">No weapons selected</p>
        )}

        {gear.length > 0 && (
          <>
            <h4 className="text-xs font-semibold text-text-muted uppercase mb-1">General Gear</h4>
            <div className="flex flex-wrap gap-1 mb-3">
              {gear.map((g, i) => (
                <Badge key={`g-${i}`} variant="outline" className="text-xs">
                  {g}
                </Badge>
              ))}
            </div>
          </>
        )}

        {state.fashionItems.length > 0 && (
          <>
            <h4 className="text-xs font-semibold text-text-muted uppercase mb-1">Fashion Items</h4>
            <div className="flex flex-wrap gap-1">
              {state.fashionItems.map((f, i) => (
                <Badge key={`f-${i}`} variant="outline" className="text-xs">
                  {f.name} ({f.cost}eb)
                </Badge>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Armor */}
      <div>
        <SectionHeader title="Armor" onEdit={editPurchases(4)} />
        {armorData ? (
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="bg-surface rounded-none px-3 py-1.5">
              <span className="text-text-muted text-xs">Head SP:</span>{' '}
              <span className="font-medium">
                {armorData.head_sp.max || '\u2014'}
              </span>
              {state.armorSelections.head && (
                <span className="text-text-muted text-xs ml-1">
                  ({state.armorSelections.head})
                </span>
              )}
            </div>
            <div className="bg-surface rounded-none px-3 py-1.5">
              <span className="text-text-muted text-xs">Body SP:</span>{' '}
              <span className="font-medium">
                {armorData.body_sp.max || '\u2014'}
              </span>
              {state.armorSelections.body && (
                <span className="text-text-muted text-xs ml-1">
                  ({state.armorSelections.body})
                </span>
              )}
            </div>
            {state.armorSelections.shield && (
              <div className="bg-surface rounded-none px-3 py-1.5 col-span-2">
                <span className="text-text-muted text-xs">Shield HP:</span>{' '}
                <span className="font-medium">
                  {getArmor().find((a) => a.name === state.armorSelections.shield)?.hp ?? '—'}
                </span>
                <span className="text-text-muted text-xs ml-1">
                  ({state.armorSelections.shield})
                </span>
              </div>
            )}
          </div>
        ) : (
          <p className="text-text-muted text-sm">No armor selected</p>
        )}
      </div>

      {/* Cyberware */}
      <div>
        <SectionHeader
          title={`Cyberware (${cyberware.length})`}
          onEdit={editPurchases(5)}
        />
        {cyberware.length > 0 ? (
          <div className="space-y-1">
            {cyberware.map((c, i) => (
              <div
                key={`c-${i}`}
                className="flex items-center justify-between bg-surface rounded-none px-3 py-1 text-sm"
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium">{c.name}</span>
                  {c.location && (
                    <Badge variant="outline" className="text-xs">
                      {c.location}
                    </Badge>
                  )}
                  {c.installed_in && (
                    <span className="text-xs text-text-muted">in {c.installed_in}</span>
                  )}
                </div>
                <span className="text-text-muted text-xs">HL {c.humanity_cost}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-text-muted text-sm">No cyberware installed</p>
        )}
        {patron && <p className="text-sm text-warning mt-1">Patron: {patron}</p>}
      </div>

      {/* Lifepath */}
      {(state.character.lifepath || readLifepath(state.character.lifepath_record)) && (
        <div>
          <SectionHeader title="Lifepath" onEdit={() => goToStep(0)} />
          <LifepathView record={state.character.lifepath_record} />
          {state.character.lifepath && (
            <p className="mt-2 text-sm text-text whitespace-pre-wrap bg-surface rounded-none p-3">
              {state.character.lifepath}
            </p>
          )}
        </div>
      )}

      {/* Budget Summary: creation only (#658: the saved money is not the live balance) */}
      {!state.editing && (
        <div>
          <h3 className="text-sm font-semibold text-neon-cyan uppercase tracking-wider border-b border-border pb-1 mb-2">
            Budget Summary
          </h3>
          <div className="space-y-2">
            <CreationBudgets state={state} budget={budget} />
            <div className="text-sm">
              <span className="text-text-muted">Starting Money:</span>{' '}
              <span className="font-medium text-neon-green">{moneyRemaining}eb</span>
            </div>
            {fashionRemaining > 0 && (
              <div className="text-sm text-warning flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" />
                You'll lose {fashionRemaining}eb of unspent fashion budget
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
