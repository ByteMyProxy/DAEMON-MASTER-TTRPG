// #540 (Core Rulebook PDF p.150, p.353-354): the Cryopumps and Cryotanks of the character, who is in one, and a Medtech who puts them in. The
// server decides and rolls; a Medtech on the board has the Stasis card instead.
import { useEffect, useState } from 'react';
import { Chips } from '@/components/combat/board/Chips';
import { TreaterPicker, NO_TREATER, useTreaters, type Treater } from '@/components/combat/TreaterPicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiClient } from '@/lib/api';
import { deviceChoices, stasisAsk, stasisBody, stasisProblem } from '@/lib/stasis';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { useNpcStore } from '@/state/npcStore';
import { STASIS_ERRORS, STASIS_KINDS, stasisLine, stasisText, type Stasis } from '@shared/combat/stasis';
import type { CombatStatus, StasisGearView, StasisResult } from '@shared/types/combat';
import type { NpcRow } from '@shared/types/npc';

/** The record of an NPC in the fight; read from the server when nothing has read the list yet. */
export function useNpcRecord(campaignId: string, npcId: string | null | undefined): NpcRow | undefined {
  const { npcs, fetch } = useNpcStore();
  useEffect(() => {
    const { npcs: known, isLoading } = useNpcStore.getState();
    if (npcId && known.length === 0 && !isLoading) void fetch(campaignId);
  }, [campaignId, npcId, fetch]);
  return npcId ? npcs.find((n) => n.id === npcId && n.campaign_id === campaignId) : undefined;
}

/** Sends, logs and reads the fight and the devices again. */
function useSend(campaignId: string, characterId: string | null | undefined) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const send = async (path: string, body: object, text: (result: unknown) => string): Promise<boolean> => {
    setError('');
    setPending(true);
    const { setLastResult, refreshFight, logFor } = useCombatStore.getState();
    try {
      const result = await apiClient.post(`/api/game/${path}`, { campaign_id: campaignId, ...body });
      setLastResult(null, text(result), campaignId, logFor ?? undefined);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : STASIS_ERRORS.FAILED);
      return false;
    } finally {
      await refreshFight(campaignId);
      await refreshInventoryOf(characterId);
      setPending(false);
    }
  };
  return { pending, error, send };
}

const Problem = ({ text }: { text: string }) => (text ? <p className="text-danger text-sm" role="alert">{text}</p> : null);

/** `patientId` on the board, absent for the character. */
export function InStasis({ campaignId, stasis, name, patientId }: { campaignId: string; stasis: Stasis; name: string; patientId?: string }) {
  const { pending, error, send } = useSend(campaignId, null);
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-warning" role="status">{stasisLine(stasis)}</span>
        <Button
          size="sm" variant="outline" disabled={pending} aria-label={`Take ${name} out of stasis`}
          onClick={() => void send('stasis/end', patientId === undefined ? {} : { patient_id: patientId }, (r) => `${(r as { patient: string }).patient} is out of the ${(r as { device: string }).device}.`)}
        >Take out</Button>
      </div>
      <p className="text-xs text-muted-foreground">No Death Saves and no Actions; the device takes the hits.</p>
      <Problem text={error} />
    </div>
  );
}

function Device({ campaignId, characterId, item, inFight }: { campaignId: string; characterId: string | null; item: StasisGearView; inFight: boolean }) {
  const { pending, error, send } = useSend(campaignId, characterId);
  const [count, setCount] = useState('1');
  const room = item.kind === 'pump' ? (item.max_charges ?? 0) - (item.charges ?? 0) : 0;
  const charges = /^\d{1,2}$/.test(count.trim()) ? Number(count) : 0;
  return (
    <li className="space-y-1 border border-border p-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{item.name}{item.quantity > 1 ? ` x${item.quantity}` : ''}</span>
        <span className="text-muted-foreground">{[item.kind === 'pump' ? `${item.charges}/${item.max_charges} charges` : `DV ${item.dv}`, item.occupied && 'in use', item.broken && 'broken', item.shorted && 'shorted out'].filter(Boolean).join(', ')}</span>
        {item.broken && (
          <Button size="sm" variant="outline" disabled={pending} aria-label={`${item.name} works again`} onClick={() => void send('stasis/mend', { item_id: item.item_id }, () => `${item.name} works again.`)}>Works again</Button>
        )}
      </div>
      {room > 0 && !item.broken && !item.shorted && (
        <div className="flex flex-wrap items-center gap-2">
          <Input className="w-16" inputMode="numeric" maxLength={2} value={count} onChange={(e) => setCount(e.target.value)} aria-label={`Charges for the ${item.name}`} />
          <Button
            size="sm" variant="outline" disabled={pending || inFight || charges < 1 || charges > room} aria-label={`Refuel the ${item.name}`}
            onClick={() => void send('stasis/refuel', { item_id: item.item_id, charges }, (r) => `${item.name} refueled for ${charges * (item.refuel_eb ?? 0)}eb: ${(r as { charges: number }).charges} charges.`)}
          >Refuel ({charges * (item.refuel_eb ?? 0)}eb)</Button>
          <span className="text-xs text-muted-foreground">{inFight ? 'Not during a fight.' : `At most ${room}.`}</span>
        </div>
      )}
      <Problem text={error} />
    </li>
  );
}

/** A Medtech who is not on the board puts the character in. */
function PutIn({ campaignId, status }: { campaignId: string; status: CombatStatus }) {
  const medtechs = useTreaters(campaignId).filter((n) => n.role === 'Medtech');
  const [who, setWho] = useState<Treater>(NO_TREATER);
  const [chosen, setChosen] = useState('');
  const { pending, error, send } = useSend(campaignId, status.inventory_character_id);
  const npc = medtechs.find((n) => n.id === who.id);
  const devices = deviceChoices(status.stasis_gear ?? [], true);
  const device = devices.find((d) => d.value === chosen && d.off === undefined) ?? devices.find((d) => d.off === undefined);
  const ask = npc && device ? stasisAsk(device.kind, npc) : null;
  const why = !npc ? 'Choose the Medtech' : !device ? 'No device' : stasisProblem(ask!, who, npc.role_ability_rank);
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">Only a Medtech can operate it, and nobody puts themselves in.</p>
      <TreaterPicker npcs={medtechs} value={who} onChange={setWho} self={false} />
      <Chips id="stasis-device-label" label="Device" columns="grid-cols-2" value={device?.value ?? ''} onChange={setChosen} chips={devices} />
      {ask && <StasisNumbers ask={ask} value={who} onChange={(next) => setWho({ ...who, ...next })} />}
      <Button
        disabled={pending || why !== null}
        onClick={() => void send('stasis', stasisBody(device!.value, { treater_id: npc!.id }, ask!, who), (r) => stasisText(r as StasisResult))}
      >Put into stasis</Button>
      {why && <p className="text-xs text-muted-foreground">{why}.</p>}
      <Problem text={error} />
    </div>
  );
}

/** What nobody entered for the NPC who operates a Cryotank. */
export function StasisNumbers({ ask, value, onChange }: { ask: { tech: boolean; level: boolean }; value: { tech: string; level: string }; onChange: (next: { tech?: string; level?: string }) => void }) {
  if (!ask.tech && !ask.level) return null;
  const field = (key: 'tech' | 'level', label: string) => (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground" htmlFor={`stasis-${key}`}>{label}</label>
      <Input id={`stasis-${key}`} inputMode="numeric" maxLength={2} value={value[key]} onChange={(e) => onChange({ [key]: e.target.value })} />
    </div>
  );
  return <div className="grid grid-cols-2 gap-3">{ask.tech && field('tech', 'TECH')}{ask.level && field('level', 'Medical Tech')}</div>;
}

/** The tab of "Care and repairs". */
export function StasisPanel({ campaignId, characterName, status, inFight }: { campaignId: string; characterName: string; status: CombatStatus | null; inFight: boolean }) {
  if (!status) return null;
  const devices = status.stasis_gear ?? [];
  return (
    <div className="space-y-4">
      {status.stasis ? <InStasis campaignId={campaignId} stasis={status.stasis} name={characterName} /> : <PutIn campaignId={campaignId} status={status} />}
      {devices.length > 0 ? (
        <ul className="space-y-2" aria-label="Your devices">
          {devices.map((d) => <Device key={d.item_id} campaignId={campaignId} characterId={status.inventory_character_id} item={d} inFight={inFight} />)}
        </ul>
      ) : <p className="text-xs text-muted-foreground">Your character owns no {STASIS_KINDS.map((k) => `Cryo${k}`).join(' or ')}.</p>}
    </div>
  );
}
