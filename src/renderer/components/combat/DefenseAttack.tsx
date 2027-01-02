import { windowHitText } from '@shared/data/vehicleState';
import { useState } from 'react';
import { useCombatStore } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { EMPTY_PICKER, buildRequestTerms, type ModifierPickerState } from '@/lib/modifierForm';
import { againstText, aimedText, defenseLogText, poolBreakdown, resistText, shieldText, canAvoid } from '@/pages/combatHelpers';
import { AIM_ERRORS } from '@shared/combat/aimedShot';
import { BLAST_AREA } from '@shared/combat/blast';
import { FIRE_ERRORS, SHELL } from '@shared/combat/fireModes';
import { STABILIZATION_LOST } from '@shared/combat/rules';
import { shieldUp } from '@shared/combat/shield';
import { shieldProblem } from '@shared/combat/grapple';
import { ambushStops } from '@/lib/ambush';
import { areaLogText, areaTargets, coverProblem, NOBODY, type AreaPick } from '@/lib/fireModes';
import { hitDamageText } from '@/lib/combatLog';
import { humanShieldText } from '@/lib/grapple';
import { BehindGlass, InTheWay } from './InTheWay';
import { DEFENSE_ERRORS } from '@shared/netrunning/defenses';
import type { AreaAttackResult, CombatResult, CombatantView } from '@shared/types/combat';
import type { DefenseView, DefenseWeaponView } from '@shared/types/netrun';
import { useGmControlled } from '@/components/character/GmControl';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import { AreaTargets } from './AreaTargets';
import { glassBetween } from '@shared/combat/vehicleTarget';
import { ActionBar, ChanceLine, GoButton } from './board/ActionFrame';
import { Chips } from './board/Chips';

const weaponLabel = (w: DefenseWeaponView): string => (w.problem ? `${w.name} (${w.problem})` : w.ammo === undefined ? w.name : `${w.name} (${w.ammo} left)`);

const usable = (w: DefenseWeaponView): boolean => !w.problem && w.ammo !== 0;
/** The weapon a drone attacks with: the one named while it can be used, else the first that can. */
export function droneWeapon(drone: DefenseView, name: string): DefenseWeaponView | undefined {
  const can = (drone.weapons ?? []).filter(usable);
  return can.find((w) => w.name === name) ?? can[0];
}

/** "Your Action" for a drone or a fixed weapon (#582, #583, Core PDF p.214-215): its own weapons, and only while an attack is due. The server rolls with the Combat Number or the character's Skills. */
export function DefenseAttack({ campaignId, drone, attacker, targets, target, weapon, onWeapon, setLastResult, onAttacked }: {
  campaignId: string; drone: DefenseView; attacker: CombatantView; targets: CombatantView[]; target?: CombatantView;
  /** The one chosen, `droneWeapon`. */
  weapon?: DefenseWeaponView; onWeapon: (name: string) => void;
  setLastResult: (result: CombatResult | AreaAttackResult, logEntry: string, campaignId: string, fight?: string) => void; onAttacked: () => Promise<void>;
}) {
  const defenses = useNetrunningStore((s) => s.defenses);
  const own = useCombatStore((s) => (s.statusFor === campaignId ? s.status : null));
  const attack = useNetrunningStore((s) => s.defenseAttack);
  const encounter = useCombatStore((s) => s.encounter);
  const [dv, setDv] = useState('');
  const [avoid, setAvoid] = useState<{ of?: string; how: 'dodge' | 'shield' } | null>(null); // #525: one or the other, and only of the target it was chosen for
  const [aimedAt, setLocation] = useState<'head' | 'body'>('body');
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [area, setArea] = useState<{ of?: string; pick: AreaPick }>({ pick: NOBODY });

  const [chosenFor, setChosenFor] = useState(target?.id);
  const [openFor, setOpenFor] = useState<string | undefined>(); // #593
  if (chosenFor !== target?.id) { // another target: nobody has said what they do
    setChosenFor(target?.id);
    setAvoid(null);
  }

  const [errorOf, setErrorOf] = useState(encounter?.turn_version);
  if (errorOf !== encounter?.turn_version) { // another Turn, or an undone one: what was refused is over
    setErrorOf(encounter?.turn_version);
    setError(null);
  }

  const weapons = drone.weapons ?? [];
  const byItself = drone.controller === 'demon' || drone.controller === 'nobody';
  const gmControlled = useGmControlled(campaignId) && !byItself; // #557: what the character runs is played by the GM too
  const ranged = weapon?.kind === 'ranged';
  const areaAttack = weapon?.area !== undefined; // #773: everybody in an area; #521: never aimed (FAQ)
  const blast = weapon?.area === 'blast';
  const inArea = blast ? [attacker, ...targets] : targets; // a blast can catch the Defense itself
  const pick = area.of === weapon?.name ? area.pick : NOBODY;
  const dodges = (c: CombatantView) => canAvoid(c, attacker, false, [attacker, ...targets], defenses, own);
  const location = areaAttack || weapon?.no_aimed || target?.vehicle ? 'body' : aimedAt; // #602, #590: a vehicle has no head
  const canDodge = ranged && !areaAttack && target !== undefined && dodges(target);
  const avoids = avoid?.of === target?.id ? avoid?.how : undefined; // the target also changes by itself
  const dodge = canDodge && avoids === 'dodge';
  const shield = !areaAttack && !target?.unconscious && shieldUp(target?.shield) ? target.shield : null;
  const glass = !areaAttack && target ? glassBetween(target, attacker) : null; // #593
  const noGlass = glass !== null && openFor === target?.id;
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
        ...(canDodge ? { dodge } : {}), ...(interpose ? { interpose } : {}), ...(noGlass ? { no_glass: true } : {}), ...(built.terms.length > 0 ? { modifiers: built.terms } : {}),
      });
      setPicker(EMPTY_PICKER); // conditions and the aim belong to one roll
      setLocation('body');
      if ('area' in done) {
        setArea({ pick: NOBODY });
        setLastResult(done, areaLogText(attacker.name, weapon.name, done), campaignId, encounter?.id);
        await onAttacked();
        return;
      }
      const also = [defenseLogText(done), hitDamageText(done), done.window && windowHitText(done.window), shieldText(done.shield), humanShieldText(done.human_shield), resistText(done), aimedText(done), done.stabilization_lost && STABILIZATION_LOST].filter(Boolean).join('; ');
      setLastResult(done, `${attacker.name.slice(0, 100)} → ${target!.name.slice(0, 100)} with ${weapon.name}${location === 'head' ? ' (Aimed Shot, head)' : ''}: ${done.attack.hit ? 'HIT' : 'MISS'} (${poolBreakdown(done.attack, done.attack.rollResult)} ${againstText(done)})${also ? `; ${also}` : ''}`, campaignId, encounter?.id);
      await onAttacked();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attack failed');
      await onAttacked().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ActionBar>
        <ChanceLine odds={null} other={{ need: 'The server rolls', numbers: drone.controller === 'demon' ? 'With the Combat Number of its Demon' : byItself ? 'With its own Combat Number' : 'With your own Skills' }} />
        <GoButton
          label={areaAttack ? 'Attack' : `Attack ${target?.name ?? ''}`} busy={busy} onClick={() => void strike()}
          why={why ?? areaProblem ?? (areaAttack || target ? '' : 'Nobody to attack.')}
        />
      </ActionBar>
      <div className="grid items-start gap-3 @3xl:grid-cols-2">
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" id="drone-weapon-label">Weapon</label>
          <Select value={weapon?.name ?? ''} onValueChange={onWeapon}>
            <SelectTrigger aria-labelledby="drone-weapon-label" className="text-left"><SelectValue placeholder="None" /></SelectTrigger>
            <SelectContent>
              {weapons.map((w) => <SelectItem key={w.name} value={w.name} disabled={!usable(w)}>{weaponLabel(w)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {!areaAttack && (
          <Chips
            id="drone-location-label" label="Aim at" columns="grid-cols-2" value={location} onChange={setLocation}
            chips={[{ value: 'body', label: 'Body', sub: 'not aimed' }, { value: 'head', label: 'Head', sub: '-8', ...(target?.vehicle ? { off: 'has none' } : weapon?.no_aimed ? { off: 'not with this weapon' } : {}) }]}
          />
        )}
        {ranged && weapon.area !== 'shell' && (
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="drone-dv">{blast ? 'DV to hit the square' : 'DV to hit'}</label>
            <Input id="drone-dv" value={dv} onChange={(e) => setDv(e.target.value)} maxLength={2} placeholder="15" />
          </div>
        )}
      </div>
      {areaAttack && (
        <>
          <AreaTargets
            label={blast ? `In the blast: within the ${BLAST_AREA} by ${BLAST_AREA} m/yds around the aimed-at square` : `In front, within ${SHELL.range} m/yds and in sight (DV ${SHELL.dv})`}
            targets={inArea} canDodge={dodges} cover={blast} shield attacker={attacker} value={pick} onChange={(next) => setArea({ of: weapon.name, pick: next })}
          />
          <p className="text-xs text-muted-foreground">{AIM_ERRORS.AREA_ATTACK}.{blast ? ' One roll of the damage for everybody in it; cover holds unless the damage destroys it. A miss still goes off, where the GM says.' : ''}</p>
        </>
      )}
      <div className="max-w-xl text-xs"><ModifierPicker state={picker} onChange={setPicker} /></div>
      {canDodge && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={dodge} onCheckedChange={(v) => setAvoid(v === true ? { of: target?.id, how: 'dodge' } : null)} />
          The target dodges (its roll replaces the DV)
        </label>
      )}
      {shield && (
        <InTheWay shield={shield} problem={cannot} checked={interpose} onChange={(on) => setAvoid(on ? { of: target?.id, how: 'shield' } : null)} nameOf={(id) => targets.find((c) => c.id === id)?.name} />
      )}
      {glass && <BehindGlass glass={glass} open={noGlass} onChange={(open) => setOpenFor(open ? target?.id : undefined)} />}
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </>
  );
}
