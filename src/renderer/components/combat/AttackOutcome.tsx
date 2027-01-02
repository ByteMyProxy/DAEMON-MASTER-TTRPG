import { windowHitText } from '@shared/data/vehicleState';
import type { CombatResult } from '@shared/types/combat';
import { injuryTitle } from '@shared/combat/injuredParts';
import { rangeText } from '@/lib/attackRange';
import { KNOCKED_OUT, loweredText } from '@/lib/damageText';
import { burstText } from '@/lib/fireModes';
import { humanShieldText } from '@/lib/grapple';
import { STABILIZATION_LOST_LINE, againstText, aimedText, ammoText, defenseLogText, poolBreakdown, resistText, shieldText, shooterText } from '@/pages/combatHelpers';

/** What the last attack did, die by die. */
export function AttackOutcome({ result }: { result: CombatResult }) {
  const defense = defenseLogText(result);
  const resisted = resistText(result);
  const ammo = ammoText(result);
  const table = rangeText(result);
  const aimed = aimedText(result);
  const burst = burstText(result);
  return (
    <div className="rounded border border-border p-3 space-y-1 text-sm font-mono bg-surface/30" aria-live="polite">
      <div className={result.attack.hit ? 'text-neon-green font-semibold' : 'text-danger font-semibold'}>
        {result.attack.hit ? '✓ HIT' : '✗ MISS'} — {poolBreakdown(result.attack, result.attack.rollResult)} {againstText(result)}
        {result.attack.critical && (
          <span className="ml-2 text-warning">[CRITICAL]</span>
        )}
        {result.attack.fumble && (
          <span className="ml-2 text-danger">[FUMBLE]</span>
        )}
      </div>
      {table && <div>{table}</div>}
      {defense && <div>{defense}</div>}
      {burst && <div>{burst}</div>}
      {result.attack.weapon_jammed && (
        <div className="text-warning font-semibold">[WEAPON JAMMED]</div>
      )}
      {ammo && <div>{ammo}</div>}
      {result.shield && <div>{shieldText(result.shield)}</div>}
      {result.window && <div className="text-warning">{windowHitText(result.window)}</div>}
      {result.human_shield && <div className="text-warning">{humanShieldText(result.human_shield)}</div>}
      {resisted && <div className="text-warning">{resisted}</div>}
      {result.damage?.armor_lowered && <div>The hit: {loweredText(result.damage)}</div>}
      {result.damage && !result.damage.armor_lowered && !resisted && (
        <>
          <div>
            Raw damage: {result.damage.raw_damage} | Armor SP:{' '}
            {result.damage.armor_sp}
            {result.damage.armor_ignored ? ' (ignored)' : result.damage.effective_sp !== undefined && result.damage.effective_sp !== result.damage.armor_sp
              ? ` (effective ${result.damage.effective_sp})`
              : ''}{' '}
            → {result.damage.sp_after_ablation}
          </div>
          <div>
            Penetrating:{' '}
            <span className="text-danger">{result.damage.penetrating_damage}</span>
            {result.damage.multiplier !== undefined && result.damage.multiplier > 1 && (
              <span className="ml-1 text-warning">(x{result.damage.multiplier})</span>
            )}
            {result.damage.bonus_damage ? (
              <span className="ml-2 text-warning">+{result.damage.bonus_damage} Critical Injury bonus</span>
            ) : null}
          </div>
        </>
      )}
      {result.critical_injuries?.map((injury, i) => (
        <div key={i} className="text-warning">Critical Injury: {injuryTitle(injury)}</div>
      ))}
      {result.unconscious && <div className="text-warning">{KNOCKED_OUT}: a stun weapon leaves nobody below that.</div>}
      {aimed && <div className="text-warning">{aimed}</div>}
      {result.shooter && <div className="text-warning">{shooterText(result.shooter)}</div>}
      {result.death_save_failed && <div className="text-danger font-semibold">A silent weapon from an unnoticed ambush: the Death Save fails at once.</div>}
      {result.stabilization_lost && <div className="text-warning">{STABILIZATION_LOST_LINE}</div>}
      {result.vehicle && result.attack.hit && <div className={result.vehicle.destroyed ? 'text-danger font-semibold' : ''}>SDP {result.hp_before} → {result.hp_after}{result.vehicle.destroyed ? ', Destroyed: no cover, does not move' : ''}</div>}
      {result.death_save_required && (
        <div className="text-danger font-semibold">⚠ Death save required!</div>
      )}
    </div>
  );
}
