import { useState } from 'react';
import { InTheWay } from '@/components/combat/InTheWay';
import { Checkbox } from '@/components/ui/checkbox';
import { ambushStops, isUnseen } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { statProblem } from '@/lib/attackOdds';
import { attackLogText } from '@/lib/attackText';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { CLOSE_ERRORS } from '@shared/combat/closeCombat';
import { shieldProblem } from '@shared/combat/grapple';
import { shieldUp } from '@shared/combat/shield';
import { STASIS_ERRORS } from '@shared/combat/stasis';
import { dosedText, DRUG_ERRORS, type Dosed } from '@shared/rules/streetDrugs';
import type { CombatResult } from '@shared/types/combat';
import { ActionBar, ChanceLine, GoButton } from './ActionFrame';
import { Chips } from './Chips';
import { firstOf, type MoreProps } from './MoreAction';

type Who = 'self' | 'willing' | 'forced';

/** #611 (Core PDF p.353): a dose out of the Airhypo, for oneself, for somebody who wants it, or forced on them with a Melee Attack. */
export function StreetDrugAction({ campaignId, encounter, status, actor, target, out, gm, used, extras, luck, meleeOdds, busy, run }: MoreProps) {
  const [picked, setPicked] = useState('');
  const [who, setWho] = useState<Who>('self');
  const [said, setSaid] = useState({ of: '', reach: true, interpose: false });
  const doses = status?.drug_doses ?? [];
  const airhypo = status?.airhypo;
  const dose = doses.find((d) => d.inventory_id === picked) ?? (doses.length === 1 ? doses[0] : undefined);
  const forced = who === 'forced';
  const gets = who === 'self' ? actor : target;
  const now = said.of === (target?.id ?? '') ? said : { of: target?.id ?? '', reach: true, interpose: false }; // another target starts over
  const shield = forced && target && !isUnseen(encounter, target.id) && !target.unconscious && shieldUp(target.shield) ? target.shield : null;
  const shieldStops = shield && shieldProblem(shield, { kind: 'melee', head: false, attackerId: actor.id });
  const interpose = now.interpose && shield !== null && shieldStops === null;
  const odds = forced ? meleeOdds(interpose) : null;
  const problem = firstOf(
    !dose && 'Choose the dose', airhypo ? airhypo.problem : DRUG_ERRORS.NO_AIRHYPO, !gets && 'Nobody to give it to',
    gets && gets.defense_spot !== null && DRUG_ERRORS.DEFENSE, gets?.machine && DRUG_ERRORS.MACHINE, gets?.stasis && STASIS_ERRORS.INSIDE,
    forced && target && ambushStops(encounter, actor.id, [target.id]), who !== 'self' && !now.reach && CLOSE_ERRORS.OUT_OF_REACH,
  );
  const why = firstOf(out, gm, problem && `${problem}.`, used, forced && statProblem(odds));

  const go = () => gets && dose && airhypo && run(async () => {
    if (!forced) {
      const { dosed } = await apiClient.post<{ dosed: Dosed }>('/api/game/street-drug', { campaign_id: campaignId, item_id: dose.inventory_id, ...(who === 'self' ? {} : { patient_id: gets.id }) });
      await refreshInventoryOf(status?.inventory_character_id);
      return { text: dosedText(dosed) };
    }
    const result = await apiClient.post<CombatResult>('/api/game/attack', {
      campaign_id: campaignId, encounter_id: encounter.id, attacker_id: actor.id, target_id: gets.id, attack_kind: 'melee', in_reach: true,
      weapon_inventory_id: airhypo.inventory_id, drug_inventory_id: dose.inventory_id, ...(interpose ? { interpose: true } : {}),
      ...(extras.terms.length > 0 ? { modifiers: extras.terms } : {}), ...(extras.spend > 0 ? { luck_spent: extras.spend } : {}),
    });
    setSaid({ of: '', reach: true, interpose: false });
    await refreshInventoryOf(status?.inventory_character_id);
    return { text: attackLogText(result, actor.name, gets.name, `Airhypo (${dose.name})`, ''), result };
  }, forced ? extras.spend : 0);

  const name = target?.name ?? 'the target';
  return (
    <>
      <ActionBar>
        {forced && <ChanceLine odds={odds} />}
        {forced && luck}
        <GoButton label={`${who === 'self' ? 'Take' : forced ? 'Force' : 'Give'} the dose (Action)`} why={why} busy={busy} onClick={() => void go()} />
      </ActionBar>
      <div className="grid items-start gap-3 @3xl:grid-cols-2">
        <Chips id="more-dose-label" label="Dose" columns="grid-cols-2" value={dose?.inventory_id ?? ''} onChange={setPicked} chips={doses.map((d) => ({ value: d.inventory_id, label: d.name, sub: `${d.quantity} owned, ${d.hours} h, DV ${d.dv}` }))} />
        <Chips
          id="more-who-label" label="For" columns="grid-cols-3" value={who} onChange={setWho}
          chips={[{ value: 'self' as const, label: 'Yourself' }, { value: 'willing' as const, label: name, sub: 'wants it' }, { value: 'forced' as const, label: name, sub: 'does not want it' }]}
        />
      </div>
      {who !== 'self' && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={now.reach} onCheckedChange={(v) => setSaid({ ...now, reach: v === true })} />
          Within reach (2 m/yds)
        </label>
      )}
      {shield && <InTheWay shield={shield} problem={shieldStops} checked={interpose} onChange={(on) => setSaid({ ...now, interpose: on })} nameOf={(id) => encounter.combatants.find((c) => c.id === id)?.name} />}
      <p className="text-xs text-muted-foreground">
        {forced ? 'A Melee Attack without damage. A miss keeps the dose; a hit uses it up, also when a shield takes it.' : 'No roll. Another dose of the same drug makes it last longer. When it wears off, you resist its Secondary Effect.'}
      </p>
    </>
  );
}
