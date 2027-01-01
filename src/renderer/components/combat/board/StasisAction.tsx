// #540: a Medtech in the fight puts the target into a Cryopump or a Cryotank.
import { useState } from 'react';
import { StasisNumbers, useNpcRecord } from '@/components/combat/Stasis';
import { Checkbox } from '@/components/ui/checkbox';
import { apiClient } from '@/lib/api';
import { deviceChoices, stasisAsk, stasisBody, stasisProblem } from '@/lib/stasis';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { skillLookupFromList } from '@shared/combat/combatants';
import { STASIS_ERRORS, STASIS_SKILL, stasisText } from '@shared/combat/stasis';
import { CARE_TARGET } from '@/lib/moreActions';
import type { StasisResult } from '@shared/types/combat';
import { ActionBar, ChanceLine, GoButton } from './ActionFrame';
import { Chips } from './Chips';
import { firstOf, type MoreProps } from './MoreAction';

export function StasisAction({ campaignId, status, sheet, actor, target, out, gm, used, busy, run }: MoreProps) {
  const own = actor.kind === 'player';
  const record = useNpcRecord(campaignId, own ? null : actor.npc_id);
  const [chosen, setChosen] = useState('');
  const [typed, setTyped] = useState({ tech: '', level: '' });
  const [willing, setWilling] = useState('');
  const devices = actor.trauma_team ? deviceChoices([], true, ['pump']) : deviceChoices(status?.stasis_gear ?? [], !own); // #542
  const device = devices.find((d) => d.value === chosen && d.off === undefined) ?? devices.find((d) => d.off === undefined);
  const sheetLevel = own ? skillLookupFromList(sheet.character?.skills)(STASIS_SKILL) ?? 0 : 0;
  const ask = !device ? { tech: false, level: false } : own ? { tech: false, level: device.kind === 'tank' && sheetLevel < 1 } : stasisAsk(device.kind, actor);
  const needsWord = target?.kind === 'npc' && !target.unconscious && target.hp?.current !== 0;
  const agreed = needsWord && willing === target?.id;
  const why = firstOf(
    own && gm, out, !target && CARE_TARGET, target?.defense_spot !== null && 'A Defense or a vehicle is no patient.', target?.stasis && `${STASIS_ERRORS.ALREADY}.`,
    !device && (devices.length > 0 ? `None of the devices can be used: ${devices.map((d) => d.off?.toLowerCase()).join(', ')}.` : 'No Cryopump or Cryotank.'),
    needsWord && !agreed && `${STASIS_ERRORS.AWAKE}.`, ask && stasisProblem(ask, typed, own ? null : record?.role_ability_rank), used,
  );
  const go = () => run(async () => {
    const result = await apiClient.post<StasisResult>('/api/game/stasis', {
      campaign_id: campaignId, patient_id: target!.id, ...stasisBody(device!.value, { combatant_id: actor.id }, ask, typed), ...(agreed ? { willing: true } : {}),
    });
    if (result.success) await refreshInventoryOf(status?.inventory_character_id); // a charge is gone
    return { text: stasisText(result) };
  });
  const tank = device?.kind === 'tank';
  return (
    <>
      <ActionBar>
        <ChanceLine odds={null} other={{ need: tank ? device.sub as string : 'No roll', numbers: tank ? `TECH + ${STASIS_SKILL} + 1d10` : 'One charge' }} />
        <GoButton label="Into stasis (Action)" why={why} busy={busy} onClick={() => void go()} />
      </ActionBar>
      <div className="grid items-end gap-3 @3xl:grid-cols-2">
        <Chips id="more-stasis-label" label="Device" columns="grid-cols-2" value={device?.value ?? ''} onChange={setChosen} chips={devices} />
        <StasisNumbers ask={ask} value={typed} onChange={(next) => setTyped({ ...typed, ...next })} />
      </div>
      {needsWord && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={agreed} onCheckedChange={(v) => setWilling(v === true ? target.id : '')} />
          {target.name} is willing
        </label>
      )}
      <p className="text-xs text-muted-foreground">In stasis nobody rolls Death Saves or acts, and the device takes the hits meant for them.</p>
    </>
  );
}
