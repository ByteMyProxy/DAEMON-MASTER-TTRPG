import { useState, type ReactNode } from 'react';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { EMPTY_PICKER, buildRequestTerms, type ModifierPickerState } from '@/lib/modifierForm';
import { aimedText, defenseLogText, poolBreakdown, resistText, shieldText, targetDodges } from '@/pages/combatHelpers';
import { AIM_ERRORS } from '@shared/combat/aimedShot';
import { BLAST_AREA } from '@shared/combat/blast';
import { FIRE_ERRORS, SHELL } from '@shared/combat/fireModes';
import { shieldUp } from '@shared/combat/shield';
import { shieldProblem } from '@shared/combat/grapple';
import { ambushStops } from '@/lib/ambush';
import { areaLogText, areaTargets, coverProblem, NOBODY, type AreaPick } from '@/lib/fireModes';
import { humanShieldText } from '@/lib/grapple';
import { InTheWay } from './InTheWay';
import { DEFENSE_ERRORS } from '@shared/netrunning/defenses';
import type { AreaAttackResult, CombatResult, CombatantView } from '@shared/types/combat';
import type { DefenseView, DefenseWeaponView } from '@shared/types/netrun';
import { useGmControlled } from '@/components/character/GmControl';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import { AreaAttackOutcome } from './AreaAttackOutcome';
import { AreaTargets } from './AreaTargets';
import { AttackOutcome } from './AttackOutcome';

const weaponLabel = (w: DefenseWeaponView): string => (w.problem ? `${w.name} (${w.problem})` : w.ammo === undefined ? w.name : `${w.name} (${w.ammo} left)`);

/** The Attack form of a drone or a fixed weapon (#582, #583, Core PDF p.214-215): its own weapons, and only while an attack is due. The server rolls with the Combat Number or the character's Skills. */
export function DefenseAttack({ campaignId, drone, attacker, targets, attackerField, setLastResult, onAttacked }: {
  campaignId: string; drone: DefenseView; attacker: CombatantView; targets: CombatantView[]; attackerField: ReactNode;
  setLastResult: (result: CombatResult | AreaAttackResult, logEntry: string, campaignId: string) => void; onAttacked: () => Promise<void>;
}) {
  const defenses = useNetrunningStore((s) => s.defenses);
  const attack = useNetrunningStore((s) => s.defenseAttack);
  const encounter = useCombatStore((s) => s.encounter);
  const [weaponName, setWeaponName] = useState('');
  const [targetId, setTargetId] = useState('');
  const [dv, setDv] = useState('');
  const [avoid, setAvoid] = useState<{ of?: string; how: 'dodge' | 'shield' } | null>(null); // #525: one or the other, and only of the target it was chosen for
  const [aimedAt, setLocation] = useState<'head' | 'body'>('body');
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CombatResult | AreaAttackResult | null>(null);
  const [area, setArea] = useState<{ of?: string; pick: AreaPick }>({ pick: NOBODY });

  const weapons = drone.weapons ?? [];
  const usable = weapons.filter((w) => !w.problem && w.ammo !== 0);
  const weapon = usable.find((w) => w.name === weaponName) ?? usable[0];
  const byItself = drone.controller === 'demon' || drone.controller === 'nobody';
  const gmControlled = useGmControlled(campaignId) && !byItself; // #557: what the character runs is played by the GM too
  // The player's own goes for the others, any other for the player
  const target = targets.find((c) => c.id === targetId) ?? targets.find((c) => (c.kind === 'player') === byItself) ?? targets[0];
  const ranged = weapon?.kind === 'ranged';
  const areaAttack = weapon?.area !== undefined; // #773: everybody in an area; #521: never aimed (FAQ)
  const blast = weapon?.area === 'blast';
  const inArea = blast ? [attacker, ...targets] : targets; // a blast can catch the Defense itself
  const pick = area.of === weapon?.name ? area.pick : NOBODY;
  const dodges = (c: CombatantView) => targetDodges(c, [attacker, ...targets], defenses);
  const location = areaAttack ? 'body' : aimedAt;
  const canDodge = ranged && !areaAttack && target !== undefined && dodges(target);
  const avoids = avoid?.of === target?.id ? avoid?.how : undefined; // the target also changes by itself
  const dodge = canDodge && avoids === 'dodge';
  const shield = !areaAttack && !target?.unconscious && shieldUp(target?.shield) ? target.shield : null;
  const cannot = shield && weapon ? shieldProblem(shield, { kind: weapon.kind ?? 'melee', head: location === 'head', attackerId: attacker.id }) : null;
  const interpose = shield !== null && cannot === null && avoids === 'shield';
  const ambushed = encounter ? ambushStops(encounter, attacker.id, null) : ''; // #528: no Defense attacks from an ambush
  const hit = areaTargets(pick, inArea, dodges);
  const areaProblem = !areaAttack ? null : blast && encounter?.blast ? FIRE_ERRORS.BLAST_WAITS : (blast ? coverProblem(pick, inArea) : hit.length === 0 ? 'Say who is in front of it' : '') || null;
  const why = gmControlled ? CONTROL_ERRORS.GM : ambushed !== '' ? ambushed : drone.problem ?? (weapon ? (drone.ready ? null : DEFENSE_ERRORS.NOT_READY) : DEFENSE_ERRORS.NO_WEAPON);

  const strike = async () => {
    if (!weapon || why || areaProblem || (!areaAttack && !target)) return;
    const n = Number(dv);
    const needsDv = ranged && weapon.area !== 'shell';
    if (needsDv && !(/^\d{1,2}$/.test(dv.trim()) && n >= 1 && n <= 30)) return setError('DV must be a number between 1 and 30');
    const built = buildRequestTerms(picker.selected, picker.manual);
    if (!built.ok) return setError(built.error);
    setError(null);
    setBusy(true);
    try {
      const done = await attack(campaignId, {
        combatant_id: attacker.id, ...(areaAttack ? { targets: hit } : { target_id: target!.id }), weapon: weapon.name, location, ...(needsDv ? { dv: n } : {}),
        ...(canDodge ? { dodge } : {}), ...(interpose ? { interpose } : {}), ...(built.terms.length > 0 ? { modifiers: built.terms } : {}),
      });
      setResult(done);
      setPicker(EMPTY_PICKER); // conditions and the aim belong to one roll
      setLocation('body');
      if ('area' in done) {
        setArea({ pick: NOBODY });
        setLastResult(done, areaLogText(attacker.name, weapon.name, done), campaignId);
        await onAttacked();
        return;
      }
      const also = [defenseLogText(done), shieldText(done.shield), humanShieldText(done.human_shield), resistText(done), aimedText(done)].filter(Boolean).join('; ');
      setLastResult(done, `${attacker.name.slice(0, 100)} → ${target!.name.slice(0, 100)} with ${weapon.name}${location === 'head' ? ' (Aimed Shot, head)' : ''}: ${done.attack.hit ? 'HIT' : 'MISS'} (${poolBreakdown(done.attack, done.attack.rollResult)} vs ${done.attack.dv})${also ? `; ${also}` : ''}`, campaignId);
      await onAttacked();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attack failed');
      await onAttacked().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <h3 className="font-semibold">Attack</h3>
        <div className="grid grid-cols-2 gap-3">
          {attackerField}
          {!areaAttack && <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="drone-target-label">Target</label>
            <Select value={target?.id ?? ''} onValueChange={(v) => { setTargetId(v); setAvoid(null); }}>
              <SelectTrigger aria-labelledby="drone-target-label"><SelectValue placeholder="No target" /></SelectTrigger>
              <SelectContent>
                {targets.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.kind === 'player' ? ' (you)' : ''}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>}
          <div className="space-y-1 col-span-2">
            <label className="text-xs text-muted-foreground" id="drone-weapon-label">Weapon</label>
            <Select value={weapon?.name ?? ''} onValueChange={setWeaponName}>
              <SelectTrigger aria-labelledby="drone-weapon-label" className="text-left"><SelectValue placeholder="None" /></SelectTrigger>
              <SelectContent>
                {weapons.map((w) => <SelectItem key={w.name} value={w.name} disabled={!usable.includes(w)}>{weaponLabel(w)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {!areaAttack && <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="drone-location-label">Location</label>
            <Select value={location} onValueChange={(v) => setLocation(v as 'head' | 'body')}>
              <SelectTrigger aria-labelledby="drone-location-label"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="body">Body</SelectItem>
                <SelectItem value="head">Head (Aimed Shot, -8)</SelectItem>
              </SelectContent>
            </Select>
          </div>}
          {ranged && weapon.area !== 'shell' && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" htmlFor="drone-dv">{blast ? 'DV to hit the square' : 'DV to hit'}</label>
              <Input id="drone-dv" value={dv} onChange={(e) => setDv(e.target.value)} maxLength={2} placeholder="15" />
            </div>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {drone.controller === 'demon' ? 'It attacks with the Combat Number of its Demon.' : byItself ? 'It attacks with its own Combat Number.' : 'It attacks with your own Skills.'} The server rolls.
        </p>
        {areaAttack && (
          <>
            <AreaTargets
              label={blast ? `In the blast: within the ${BLAST_AREA} by ${BLAST_AREA} m/yds around the aimed-at square` : `In front, within ${SHELL.range} m/yds and in sight (DV ${SHELL.dv})`}
              targets={inArea} canDodge={dodges} cover={blast} shield value={pick} onChange={(next) => setArea({ of: weapon.name, pick: next })}
            />
            <p className="text-xs text-muted-foreground">{AIM_ERRORS.AREA_ATTACK}.{blast ? ' One roll of the damage for everybody in it; cover holds unless the damage destroys it. A miss still goes off, where the GM says.' : ''}</p>
          </>
        )}
        <div className="text-xs"><ModifierPicker state={picker} onChange={setPicker} /></div>
        {canDodge && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={dodge} onCheckedChange={(v) => setAvoid(v === true ? { of: target?.id, how: 'dodge' } : null)} />
            The target dodges (its roll replaces the DV)
          </label>
        )}
        {shield && (
          <InTheWay shield={shield} problem={cannot} checked={interpose} onChange={(on) => setAvoid(on ? { of: target?.id, how: 'shield' } : null)} nameOf={(id) => targets.find((c) => c.id === id)?.name} />
        )}
        {(why ?? areaProblem) && <p className="text-xs text-warning" role="status">{why ?? areaProblem}</p>}
        {error && <p className="text-danger text-sm" role="alert">{error}</p>}
        <Button onClick={() => void strike()} disabled={busy || why !== null || areaProblem !== null || (!areaAttack && !target)} className="w-full">{busy ? 'Rolling…' : 'Attack'}</Button>
        {result && ('area' in result ? <AreaAttackOutcome result={result} /> : <AttackOutcome result={result} />)}
      </CardContent>
    </Card>
  );
}
