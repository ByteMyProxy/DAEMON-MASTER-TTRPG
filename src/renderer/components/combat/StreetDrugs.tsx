// #611 (Core Rulebook PDF p.353, p.358): the street drugs in somebody, a dose of their own outside a fight, and one somebody else gave the character.
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiClient } from '@/lib/api';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf } from '@/state/inventoryStore';
import { getGear } from '@shared/data/GameDataLoader';
import { dosedText, DRUG_ERRORS, readStreetDrug, streetDrugText, type ActiveDrug, type Dosed, type StreetDrugView } from '@shared/rules/streetDrugs';
import { drugEffectLines, flashText, NO_DRUG_EFFECTS, NPC_DRUG_NOTE } from '@shared/rules/drugEffects';
import { useDrugEffects } from '@/lib/drugEffects';
import type { CombatStatus } from '@shared/types/combat';

const isView = (d: ActiveDrug | StreetDrugView): d is StreetDrugView => 'ends' in d;

/** `own`: the character can take their own doses here (outside a fight; in one that is a card). `given`: somebody else can give the character one. */
export function StreetDrugs({ campaignId, name, combatantId, drugs = [], own, given = false }: {
  campaignId: string; name: string; combatantId?: string; drugs?: readonly (ActiveDrug | StreetDrugView)[]; own?: CombatStatus | null; given?: boolean;
}) {
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  const known = useMemo(() => (given ? [...new Set(getGear().filter((g) => readStreetDrug(g.description) !== null).map((g) => g.name))].sort() : []), [catalogVersion, given]);
  // #612: the character's with their addictions, from the server; an NPC's from what is in them
  const mineNow = useCombatStore((s) => (s.statusFor === campaignId ? s.status?.drug_effects : undefined));
  const theirs = useMemo(() => ({ street_drugs: given ? [] : drugs }), [given, drugs]);
  const npcEffects = useDrugEffects(theirs);
  const effects = given ? mineNow ?? NO_DRUG_EFFECTS : npcEffects;
  const lines = drugEffectLines(effects);
  const [dose, setDose] = useState('');
  const [other, setOther] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const doses = own?.drug_doses ?? [];
  const mine = doses.find((d) => d.inventory_id === dose) ?? doses[0];
  const problem = own?.airhypo ? own.airhypo.problem : DRUG_ERRORS.NO_AIRHYPO;
  if (drugs.length === 0 && lines.length === 0 && doses.length === 0 && known.length === 0) return null;

  const send = async <T,>(path: string, body: object, text: (result: T) => string) => {
    setError('');
    setPending(true);
    const { setLastResult, refreshFight, logFor } = useCombatStore.getState();
    try {
      setLastResult(null, text(await apiClient.post<T>(`/api/game/${path}`, { campaign_id: campaignId, ...body })), campaignId, logFor ?? undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : DRUG_ERRORS.FAILED);
    } finally {
      await refreshFight(campaignId);
      await refreshInventoryOf(own?.inventory_character_id);
      setPending(false);
    }
  };
  const took = ({ dosed }: { dosed: Dosed }) => dosedText(dosed);

  return (
    <div className="space-y-1" role="group" aria-label={`Street drugs of ${name}`}>
      {drugs.map((d) => (
        <div key={d.name} className="flex flex-wrap items-center gap-2 text-sm text-warning">
          <span>On {isView(d) ? streetDrugText(d) : d.name}</span>
          <Button
            size="sm" variant="secondary" disabled={pending} aria-label={`${d.name}: worn off`} title="Without a check against its Secondary Effect"
            onClick={() => void send<{ ended: { name: string; drug: string; humanity?: number } }>('street-drug/end', { name: d.name, ...(combatantId === undefined ? {} : { combatant_id: combatantId }) }, ({ ended }) => `${ended.name} is no longer on ${ended.drug}.${ended.humanity === undefined ? '' : ` ${ended.humanity} Humanity comes back.`}`)}
          >Worn off</Button>
        </div>
      ))}
      {lines.map((line) => <p key={line} className="text-xs text-muted-foreground">{line}</p>)}
      {!given && lines.length > 0 && <p className="text-xs text-muted-foreground">{NPC_DRUG_NOTE}.</p>}
      {effects.flash && combatantId !== undefined && (
        <Button
          size="sm" variant="outline" disabled={pending} aria-label={`${name} flashes out`}
          onClick={() => void send<{ flashed: { name: string; now: boolean } }>('flash-out', { combatant_id: combatantId }, ({ flashed }) => flashText(flashed))}
        >Flashes out</Button>
      )}
      {mine && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={mine.inventory_id} onValueChange={setDose}>
            <SelectTrigger className="w-44" aria-label="Your dose"><SelectValue /></SelectTrigger>
            <SelectContent>{doses.map((d) => <SelectItem key={d.inventory_id} value={d.inventory_id}>{d.name} ({d.quantity})</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant="outline" disabled={pending || problem !== undefined} onClick={() => void send('street-drug', { item_id: mine.inventory_id }, took)}>Take the dose</Button>
          {problem !== undefined && <span className="text-xs text-muted-foreground">{problem}.</span>}
        </div>
      )}
      {known.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={known.includes(other) ? other : known[0]} onValueChange={setOther}>
            <SelectTrigger className="w-44" aria-label={`Street drug somebody else gives ${name}`}><SelectValue /></SelectTrigger>
            <SelectContent>{known.map((n) => <SelectItem key={n} value={n}>{n}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void send('street-drug', { name: known.includes(other) ? other : known[0] }, took)}>Somebody else gives it</Button>
        </div>
      )}
      {error && <p className="text-danger text-sm" role="alert">{error}</p>}
    </div>
  );
}
