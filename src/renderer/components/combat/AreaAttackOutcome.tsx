import type { AreaAttackResult } from '@shared/types/combat';
import { ammoText, shooterText } from '@/pages/combatHelpers';
import { areaRollText, areaTargetText } from '@/lib/fireModes';

/** #271: what an area attack did: one roll, one damage, a line for everybody in it. */
export function AreaAttackOutcome({ result }: { result: AreaAttackResult }) {
  const ammo = ammoText({ ammo: result.ammo, thrown: result.ammo && result.thrown });
  return (
    <div className="rounded border border-border p-3 space-y-1 text-sm font-mono bg-surface/30" aria-live="polite">
      <div className={`font-semibold ${result.attack.hit ? 'text-neon-green' : result.placed ? 'text-warning' : 'text-danger'}`}>{areaRollText(result)}</div>
      {result.damage_rolls && <div>Damage for everybody hit: {result.damage_rolls.join(' + ')}</div>}
      {result.targets.map((t) => <div key={t.target_id}>{areaTargetText(t, result)}</div>)}
      {ammo && <div>{ammo}</div>}
      {result.shooter && <div className="text-warning">{shooterText(result.shooter)}</div>}
      {result.weapon_jammed && <div className="text-warning font-semibold">[WEAPON JAMMED]</div>}
    </div>
  );
}
