import { useMemo, useState } from 'react';
import { withoutTemplates } from '@/components/catalog/catalogAvailability';
import { AttackKindSelect, DamageTargetSelect } from '@/components/combat/DamagePickers';
import { StreetDrugs } from '@/components/combat/StreetDrugs';
import { DoseForm } from '@/components/combat/Doses';
import { ExposureSwitch, FallForm } from '@/components/combat/Falling';
import { HospitalNight } from '@/components/combat/HospitalNight';
import { HospitalPanel } from '@/components/combat/HospitalPanel';
import { VehicleSecurity } from '@/components/combat/VehicleSecurity';
import { VehiclePanel } from '@/components/combat/VehiclePanel';
import { RepairPanel } from '@/components/combat/RepairPanel';
import { ReplacementPicker } from '@/components/combat/ReplacementPicker';
import { StasisPanel } from '@/components/combat/Stasis';
import { NO_TREATER, SELF, TreaterPicker, treaterBody, treaterProblem, useTreaters, type Treater } from '@/components/combat/TreaterPicker';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { apiClient } from '@/lib/api';
import { timePassed, useCampaignCharacter } from '@/lib/campaignCharacter';
import { DAMAGE_AMOUNT_ERROR, damageRequestBody, damageResultText, parseDamageAmount, type DamageTarget } from '@/lib/damageText';
import { eventLines } from '@/lib/livingText';
import { repairDoneText } from '@/lib/repairText';
import {
  INCLUDED_CLONE, formatArmorRecovered, formatTreatmentOptions, replacedText, replacementBody, stabilizeDvFor, stabilizeText, treatableChoices, treatableInjury,
  restState, treatmentChoice, woundLabel,
} from '@/pages/combatHelpers';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore, type CombatActionResult } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { exposureText } from '@shared/combat/exposure';
import { stasisOverText } from '@shared/combat/stasis';
import { DAMAGE_ROUTE_ERRORS } from '@shared/combat/damageErrors';
import { injurySide, injuryTitle } from '@shared/combat/injuredParts';
import { CARE_TIME, askTreater, careOptions, knowsSkill, type CareSkill } from '@shared/combat/care';
import { skillLookupFromList } from '@shared/combat/combatants';
import { STABILIZE_SKILLS, type AttackKind, type StabilizeSkill, type TreatmentKind } from '@shared/combat/rules';
import type { PartReplacement } from '@shared/data/cyberwareCondition';
import { getCriticalInjuries } from '@shared/data/GameDataLoader';
import { TWO_HANDED_WARNING } from '@shared/data/shields';
import type { CombatResult, CombatStatus, HealResult, RestResult, StabilizeResult, TreatInjuryResult } from '@shared/types/combat';

const KIND_LABELS: Readonly<Record<TreatmentKind, string>> = { quick_fix: 'Quick Fix', treatment: 'Treatment' };

interface CarePanelProps {
  campaignId: string;
  characterName: string;
  status: CombatStatus | null;
  setLastResult: (result: CombatActionResult, logEntry: string, campaignId: string, fight?: string) => void;
  /** Reads the combat status and the encounter again. */
  refreshFight: (campaignId: string) => Promise<void>;
}

/**
 * What is not an Action of somebody on the board: a hit or healing the GM names, repairs, injuries and rest, and first aid by somebody who
 * is not in the fight. Outside a fight the shields too; during one they are a card of "Your Action" (#786).
 */
export function CarePanel({ campaignId, characterName, status, setLastResult: show, refreshFight }: CarePanelProps) {
  // With the fight as it was at the click; without one these work too
  const fight = useCombatStore((s) => s.encounter?.id);
  const setLastResult: typeof show = (result, text, campaign) => show(result, text, campaign, fight);
  const [damageAmt, setDamageAmt] = useState('');
  const [damageLocation, setDamageLocation] = useState<DamageTarget>('body');
  const [damageKind, setDamageKind] = useState<AttackKind>('ranged');
  const [damageLoading, setDamageLoading] = useState(false);
  const [damageError, setDamageError] = useState<string | null>(null);
  const [interposeShield, setInterposeShield] = useState(false);
  const [shieldBusy, setShieldBusy] = useState(false);
  const [shieldError, setShieldError] = useState<string | null>(null);
  const [shieldWarning, setShieldWarning] = useState<string | null>(null);
  const setEquipped = useInventoryStore((s) => s.setEquipped);
  // #258 example rows are never used as treatment text; re-read when the catalog snapshot changes
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  const injuryCatalog = useMemo(() => withoutTemplates(getCriticalInjuries()), [catalogVersion]);

  // Shield state comes only from the combat status (the campaign character's inventory), never from
  // inventoryStore.items, which may hold another character's inventory.
  const shields = status?.shields ?? [];
  const inventoryCharacterId = status?.inventory_character_id ?? null;
  const equippedShield = shields.find((s) => s.equipped);
  // #526: a person or a body held in front counts too; what the encounter says wins over the shields owned
  const heldInFront = useCombatStore((s) => s.encounter?.combatants.find((c) => c.kind === 'player')?.shield);
  const front = heldInFront?.kind ? heldInFront : null;
  const inHand = front ?? equippedShield;
  const canInterpose = inHand !== undefined && front?.kind !== 'human' && inHand.current > 0;

  const handleShieldEquip = async (inventoryId: string, equip: boolean) => {
    if (!inventoryCharacterId) return;
    setShieldError(null);
    setShieldBusy(true);
    try {
      const warnings = await setEquipped(inventoryCharacterId, inventoryId, equip);
      setShieldWarning(warnings.includes('two_handed_weapon') ? TWO_HANDED_WARNING : null);
    } catch (err) {
      setShieldError(err instanceof Error ? err.message : 'Failed');
    } finally {
      await refreshFight(campaignId); // picking one up takes the Action (#521)
      setShieldBusy(false);
    }
  };

  const [healAmt, setHealAmt] = useState('');
  const [healLoading, setHealLoading] = useState(false);
  const [healError, setHealError] = useState<string | null>(null);

  const [selectedInjury, setSelectedInjury] = useState(''); // injuryKey: `${body_part}:${name}`
  const [treatKind, setTreatKind] = useState<TreatmentKind>('quick_fix');
  const [treatSkill, setTreatSkill] = useState<CareSkill | ''>('');
  const [treater, setTreater] = useState<Treater>({ ...NO_TREATER, id: SELF });
  const treaters = useTreaters(campaignId);
  const character = useCampaignCharacter(campaignId)?.character;
  const [replacement, setReplacement] = useState<PartReplacement>(INCLUDED_CLONE);
  const [treatLoading, setTreatLoading] = useState(false);
  const [treatError, setTreatError] = useState<string | null>(null);
  const [treatResult, setTreatResult] = useState<TreatInjuryResult | null>(null);

  const [restPushed, setRestPushed] = useState(false);
  const [inBed, setInBed] = useState(true);
  const [restLoading, setRestLoading] = useState(false);
  const [restError, setRestError] = useState<string | null>(null);
  const [restResult, setRestResult] = useState<RestResult | null>(null);

  const [stabSkill, setStabSkill] = useState<StabilizeSkill>('First Aid');
  const [stabHelper, setStabHelper] = useState<Treater>({ ...NO_TREATER, id: SELF });
  const [stabLoading, setStabLoading] = useState(false);
  const [stabError, setStabError] = useState<string | null>(null);
  const [stabResult, setStabResult] = useState<StabilizeResult | null>(null);

  const handleDamage = async () => {
    const parsed = parseDamageAmount(damageAmt);
    if (parsed === null) {
      setDamageError(DAMAGE_AMOUNT_ERROR);
      return;
    }
    setDamageError(null);
    setDamageLoading(true);
    try {
      const interpose = interposeShield && canInterpose;
      const result = await apiClient.post<CombatResult>(
        '/api/game/damage', damageRequestBody(campaignId, parsed, damageLocation, damageKind, interpose),
      );
      if (interpose && result.shield) {
        const s = result.shield;
        const tail = s.destroyed
          ? `${s.excess_lost > 0 ? ` (${s.excess_lost} excess lost)` : ''} - destroyed`
          : '';
        setLastResult(result, `${s.name} absorbed ${s.absorbed}: HP ${s.hp_before} → ${s.hp_after}${tail}`, campaignId);
      } else {
        setLastResult(result, damageResultText(result, characterName), campaignId);
      }
      await refreshFight(campaignId);
      setDamageAmt('');
      setDamageLocation('body');
      setInterposeShield(false);
    } catch (err) {
      setDamageError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setDamageLoading(false);
    }
  };

  const handleHeal = async () => {
    const parsed = parseInt(healAmt, 10);
    if (isNaN(parsed) || parsed < 1) {
      setHealError('Enter a positive heal amount');
      return;
    }
    setHealError(null);
    setHealLoading(true);
    try {
      const result = await apiClient.post<HealResult>('/api/game/heal', {
        campaign_id: campaignId,
        amount: parsed,
      });
      setLastResult(result, `${characterName} healed ${result.amount_healed} HP (${result.hp_before} → ${result.hp_after})`, campaignId);
      await refreshFight(campaignId);
      setHealAmt('');
    } catch (err) {
      setHealError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setHealLoading(false);
    }
  };

  // Treatable = not permanently treated (active or quick-fixed)
  const treatable = treatableChoices(status?.critical_injuries ?? []);
  const injury = treatableInjury(status?.critical_injuries ?? [], selectedInjury, treatKind);
  const choice = injury ? treatmentChoice(injury, treatKind, injuryCatalog) : null;
  const allOptions = choice?.ok ? careOptions(choice.options, injury?.cyber) : [];
  // #534: nobody treats themselves for good, and Surgery is offered only to somebody who has it
  const who = treatKind === 'treatment' && treater.id === SELF ? NO_TREATER : treater;
  const treatNpc = treaters.find((n) => n.id === who.id);
  const treatOptions = allOptions.filter((o) => (who.id === SELF ? knowsSkill(o.skill, skillLookupFromList(character?.skills)(o.skill)) : treatNpc ? !askTreater(treatNpc, o.skill).never : o.skill !== 'Surgery'));
  const activeTreatSkill = treatOptions.some((o) => o.skill === treatSkill) ? treatSkill : treatOptions[0]?.skill ?? '';
  const treatDv = treatOptions.find((o) => o.skill === activeTreatSkill)?.dv;

  const handleTreatInjury = async () => {
    if (!injury) { setTreatError('Select an injury to treat'); return; }
    if (!choice?.ok || activeTreatSkill === '') { setTreatError(choice && !choice.ok ? choice.reason : 'Select a skill'); return; }
    const problem = treaterProblem(who, treatNpc, activeTreatSkill);
    if (problem) { setTreatError(problem); return; }
    setTreatError(null);
    setTreatLoading(true);
    try {
      const body: Record<string, unknown> = {
        campaign_id: campaignId,
        injury_name: injury.name,
        body_part: injury.body_part,
        kind: treatKind,
        skill: activeTreatSkill,
        ...treaterBody(who, treatNpc, activeTreatSkill),
      };
      if (injurySide(injury)) body.side = injurySide(injury); // #533
      const part = replacementBody(injury, treatKind, activeTreatSkill === 'Cybertech', replacement);
      if (part) body.replacement = part;
      const result = await apiClient.post<TreatInjuryResult>('/api/game/treat-injury', body);
      setTreatResult(result);
      setLastResult(
        result,
        `${KIND_LABELS[result.kind]} "${injuryTitle(injury)}" (${injury.body_part}) with ${result.skill_used}: ${result.success ? 'SUCCESS' : 'FAILED'} (roll ${result.roll} vs DV ${result.dv}), ${result.time}${replacedText(result.injury)}`,
        campaignId,
      );
      if (result.success) setReplacement(INCLUDED_CLONE); // a failed one keeps the choice for the next try
      await timePassed(campaignId); // #316: a medical-grade part is a new inventory row
    } catch (err) {
      setTreatError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setTreatLoading(false);
    }
  };

  const handleRest = async () => {
    setRestError(null);
    setRestLoading(true);
    try {
      const result = await apiClient.post<RestResult>('/api/game/rest', { campaign_id: campaignId, pushed: restPushed, ...(status?.hospital && inBed ? { in_hospital: true } : {}) });
      setRestResult(result);
      setRestPushed(false);
      const parts = [`${result.reverted.length} injury effect${result.reverted.length === 1 ? '' : 's'} return`];
      if (result.reopened) parts.push('pushed it: wounds reopened, no healing');
      else parts.push(`healed ${result.healed} HP (${result.hp_before} → ${result.hp_before + result.healed})`);
      if (result.armor_recovered && result.armor_recovered.length > 0) {
        parts.push(`armor SP recovered: ${formatArmorRecovered(result.armor_recovered)}`);
      }
      if (result.exposure) parts.push(exposureText(result.exposure));
      if (result.stasis_over) parts.push(stasisOverText(result.stasis_over));
      parts.push(...(result.repairs ?? []).map(repairDoneText));
      setLastResult(result, `Rest (end of day): ${parts.join('; ')}`, campaignId);
      await timePassed(campaignId); // #495: a day of work may have finished a repair
    } catch (err) {
      setRestError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setRestLoading(false);
    }
  };

  const stabDv = status ? stabilizeDvFor(status.hp.current, status.hp.max) : null;

  const stabWho = fight && stabHelper.id === SELF ? NO_TREATER : stabHelper; // in a fight it is a card on the board
  const stabNpc = treaters.find((n) => n.id === stabWho.id);

  const handleStabilize = async () => {
    const problem = treaterProblem(stabWho, stabNpc, stabSkill);
    if (problem) { setStabError(problem); return; }
    setStabError(null);
    setStabLoading(true);
    try {
      const body = { campaign_id: campaignId, skill: stabSkill, ...treaterBody(stabWho, stabNpc, stabSkill) };
      const result = await apiClient.post<StabilizeResult>('/api/game/stabilize', body);
      setStabResult(result);
      setLastResult(
        result,
        stabilizeText(stabSkill, result),
        campaignId,
      );
      const dive = useNetrunningStore.getState(); // their own first aid is the Turn's Meat Action in a run
      await Promise.all([refreshFight(campaignId), dive.state?.active ? dive.fetchState(campaignId) : undefined]);
    } catch (err) {
      setStabError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setStabLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Shields (Core Rulebook p.723: equipping or dropping a shield takes an Action; Drop keeps the item) */}
      {!fight && inventoryCharacterId && shields.length > 0 && (
        <Card>
          <CardContent className="p-4 space-y-2">
            {shields.map((s) => (
              <div key={s.inventory_id} className="flex items-center gap-2 text-sm">
                <span className="flex-1 truncate">{s.name}{s.held_in && !s.equipped ? ` (folded into the ${s.held_in})` : ''}{s.taken_by ? ' (taken)' : s.dropped ? ' (on the ground)' : ''}</span>
                <span className={`font-mono text-xs ${s.current === 0 ? 'text-danger' : 'text-muted-foreground'}`}>
                  HP {s.current}/{s.max}{s.current === 0 ? ' destroyed' : ''}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={shieldBusy || status?.gm_controlled === true || (!s.equipped && s.usable === false)}
                  onClick={() => void handleShieldEquip(s.inventory_id, !s.equipped)}
                >
                  {s.held_in && !s.dropped ? (s.equipped ? (s.current === 0 ? 'Fold away (Action)' : 'Fold away') : 'Bring out') : s.equipped ? 'Drop (Action)' : s.dropped ? 'Pick up (Action)' : 'Take in hand (Action)'}
                </Button>
              </div>
            ))}
            {shieldWarning && <p className="text-warning text-sm" role="status">{shieldWarning}</p>}
            {shieldError && <p className="text-danger text-sm" role="alert">{shieldError}</p>}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-4">
          <Tabs defaultValue="damage">
            <TabsList className="w-full mb-3 flex-wrap h-auto">
              <TabsTrigger value="damage" className="flex-1">Damage</TabsTrigger>
              <TabsTrigger value="heal" className="flex-1">Heal</TabsTrigger>
              <TabsTrigger value="repair" className="flex-1">Repair</TabsTrigger>
              <TabsTrigger value="treat" className="flex-1">Treat</TabsTrigger>
              <TabsTrigger value="stabilize" className="flex-1">Stabilize</TabsTrigger>
              <TabsTrigger value="rest" className="flex-1">Rest</TabsTrigger>
              <TabsTrigger value="hospital" className="flex-1">Hospital</TabsTrigger>
              <TabsTrigger value="stasis" className="flex-1">Stasis</TabsTrigger>
              <TabsTrigger value="hazards" className="flex-1">Fall, weather, poison</TabsTrigger>
            </TabsList>

            <TabsContent value="damage" className="space-y-2">
              <div className="flex gap-2">
                <Input
                  value={damageAmt}
                  onChange={(e) => setDamageAmt(e.target.value)}
                  placeholder="Amount"
                  aria-label="Damage amount"
                  className="w-24"
                />
                {!(interposeShield && canInterpose) && (
                  <DamageTargetSelect value={damageLocation} onChange={setDamageLocation} label="Damage location" />
                )}
                {!(interposeShield && canInterpose) && damageLocation !== 'direct' && (
                  <AttackKindSelect value={damageKind} onChange={setDamageKind} label="Attack kind" />
                )}
                <Button onClick={handleDamage} disabled={damageLoading} variant="destructive">
                  {damageLoading ? '…' : 'Apply'}
                </Button>
              </div>
              {/* Interpose (Core Rulebook p.723): the shield takes the entire attack to its HP; no dodge */}
              {front?.kind === 'human' && <p className="text-xs text-muted-foreground" role="status">{DAMAGE_ROUTE_ERRORS.HUMAN_SHIELD}.</p>}
              {inHand && front?.kind !== 'human' && (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="interpose-shield"
                    checked={interposeShield && canInterpose}
                    disabled={!canInterpose}
                    onCheckedChange={(v) => setInterposeShield(v === true)}
                  />
                  <label htmlFor="interpose-shield" className={`text-sm ${canInterpose ? '' : 'text-muted-foreground'}`}>
                    Interpose {front ? 'body' : 'shield'} ({inHand.name}, HP {inHand.current}/{inHand.max})
                    {!canInterpose && <span className="text-danger"> - destroyed</span>}
                  </label>
                </div>
              )}
              {damageError && <p className="text-danger text-sm">{damageError}</p>}
            </TabsContent>

            <TabsContent value="heal" className="space-y-2">
              <div className="flex gap-2">
                <Input
                  value={healAmt}
                  onChange={(e) => setHealAmt(e.target.value)}
                  placeholder="Amount"
                  aria-label="Heal amount"
                  className="w-24"
                />
                <Button onClick={handleHeal} disabled={healLoading}>
                  {healLoading ? '…' : 'Heal'}
                </Button>
              </div>
              {healError && <p className="text-danger text-sm">{healError}</p>}
            </TabsContent>

            <TabsContent value="repair" className="space-y-4">
              <VehiclePanel campaignId={campaignId} status={status} />
              <VehicleSecurity campaignId={campaignId} status={status} />
              <RepairPanel campaignId={campaignId} status={status} setLastResult={setLastResult} />
            </TabsContent>

            <TabsContent value="treat" className="space-y-2">
              {treatable.length === 0 ? (
                <p className="text-sm text-muted-foreground">No untreated injuries.</p>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <Select value={selectedInjury} onValueChange={(v) => { setSelectedInjury(v); setTreatSkill(''); setReplacement(INCLUDED_CLONE); }}>
                      <SelectTrigger aria-label="Injury to treat">
                        <SelectValue placeholder="Select injury" />
                      </SelectTrigger>
                      <SelectContent>
                        {treatable.map((i) => <SelectItem key={i.key} value={i.key}>{i.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Select value={treatKind} onValueChange={(v) => { setTreatKind(v as TreatmentKind); setTreatSkill(''); }}>
                      <SelectTrigger aria-label="Quick Fix or Treatment"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="quick_fix">Quick Fix (until end of day)</SelectItem>
                        <SelectItem value="treatment">Treatment (permanent)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {choice && !choice.ok && (
                    <p className="text-sm text-warning" role="status">
                      {choice.reason}
                      {choice.raw !== undefined && <span className="block text-xs text-muted-foreground">Table text: {choice.raw}</span>}
                    </p>
                  )}

                  {choice?.ok && (
                    <>
                      <p className="text-xs text-muted-foreground">
                        Options: {formatTreatmentOptions(treatOptions)}
                        {`. An attempt takes ${CARE_TIME[treatKind]}, whether it works or not.`}
                        {treatKind === 'treatment' && ' Nobody can do it on themselves.'}
                      </p>
                      <TreaterPicker npcs={treaters} value={who} onChange={(next) => { if (next.id !== who.id) setTreatSkill(''); setTreater(next); }} skill={activeTreatSkill || undefined} self={treatKind === 'quick_fix'} />
                      {treatOptions.length > 0 ? (
                        <Select value={activeTreatSkill} onValueChange={(v) => { setTreatSkill(v as CareSkill); setTreater({ ...who, level: '' }); }}>
                          <SelectTrigger aria-label="Treatment skill"><SelectValue placeholder="Skill" /></SelectTrigger>
                          <SelectContent>
                            {treatOptions.map((o) => <SelectItem key={o.skill} value={o.skill}>{o.skill} DV{o.dv}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      ) : (
                        <p className="text-sm text-warning" role="status">This injury needs Surgery, which only a Medtech has: choose one, or use the Hospital tab.</p>
                      )}
                      {injury && treatKind === 'treatment' && injury.cyber !== 'cyber' && activeTreatSkill !== 'Cybertech' && (
                        <ReplacementPicker injury={injury} value={replacement} onChange={setReplacement} />
                      )}
                      {fight && <p className="text-sm text-warning" role="status">Not during a fight.</p>}
                      <Button onClick={handleTreatInjury} disabled={treatLoading || fight !== undefined || activeTreatSkill === ''}>
                        {treatLoading ? '…' : `${KIND_LABELS[treatKind]}${treatDv !== undefined ? ` (DV${treatDv})` : ''}`}
                      </Button>
                    </>
                  )}
                </>
              )}
              {treatError && <p className="text-danger text-sm" role="alert">{treatError}</p>}
              {treatResult && (
                <p className={`text-sm ${treatResult.success ? 'text-neon-green' : 'text-danger'}`} aria-live="polite">
                  {KIND_LABELS[treatResult.kind]} {treatResult.success ? 'successful' : 'failed'} ({treatResult.skill_used}) — Roll{' '}
                  {treatResult.roll} vs DV {treatResult.dv}, {treatResult.time}
                  {treatResult.success && (treatResult.injury.treated ? `: effect removed permanently${replacedText(treatResult.injury)}` : ': effect removed until Rest')}
                  {treatResult.living && eventLines(treatResult.living).map((line, i) => <span key={`${i}-${line}`} className="block">{line}</span>)}
                </p>
              )}
            </TabsContent>

            <TabsContent value="stabilize" className="space-y-2">
              {stabDv === null ? (
                <p className="text-sm text-muted-foreground">Not wounded: nothing to stabilize.</p>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">
                    {status ? woundLabel(status.hp.current, status.hp.max) : ''}: TECH + {stabSkill} + 1d10 must beat DV {stabDv}.{' '}
                    {fight ? 'For somebody who is not on the board; whoever is has the First aid card.' : 'You can stabilize yourself.'}
                  </p>
                  <TreaterPicker npcs={treaters} value={stabWho} onChange={setStabHelper} skill={stabSkill} self={!fight} />
                  <Select value={stabSkill} onValueChange={(v) => { setStabSkill(v as StabilizeSkill); setStabHelper({ ...stabHelper, level: '' }); }}>
                    <SelectTrigger aria-label="Stabilization skill"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {STABILIZE_SKILLS.map((sk) => <SelectItem key={sk} value={sk}>{sk}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button onClick={handleStabilize} disabled={stabLoading}>
                    {stabLoading ? '…' : `Stabilize (DV${stabDv})`}
                  </Button>
                </>
              )}
              {stabError && <p className="text-danger text-sm" role="alert">{stabError}</p>}
              {stabResult && (
                <p className={`text-sm ${stabResult.success ? 'text-neon-green' : 'text-danger'}`} aria-live="polite">
                  {stabResult.success ? 'Stabilized' : 'Stabilization failed'} — Roll {stabResult.roll} vs DV {stabResult.dv}
                  {stabResult.unconscious && `: HP ${stabResult.hp_before} → ${stabResult.hp_after}, Unconscious for 1 minute`}
                  {stabResult.success && !stabResult.unconscious && ': natural healing applies on Rest'}
                </p>
              )}
            </TabsContent>

            <TabsContent value="hazards" className="space-y-4">
              {fight ? <p className="text-sm text-muted-foreground">In a fight, falls, poisons and drugs are in the details of whoever gets them.</p> : (
                <>
                  <FallForm campaignId={campaignId} name="your character" />
                  <DoseForm campaignId={campaignId} name="your character" drugged={status?.drugged} />
                  <StreetDrugs campaignId={campaignId} name="your character" drugs={status?.street_drugs} own={status} given />
                </>
              )}
              <ExposureSwitch campaignId={campaignId} exposed={status?.exposed} />
            </TabsContent>

            <TabsContent value="stasis">
              <StasisPanel campaignId={campaignId} characterName={characterName} status={status} inFight={fight !== undefined} />
            </TabsContent>

            <TabsContent value="hospital">
              <HospitalPanel campaignId={campaignId} status={status} inFight={fight !== undefined} />
            </TabsContent>

            <TabsContent value="rest" className="space-y-2">
              <p className="text-xs text-muted-foreground">
                End of day: Quick Fixes wear off. If stabilized, heal BODY HP (x2 with Enhanced Antibodies).
              </p>
              {restState(status) && <p className="text-xs text-warning" role="status">{restState(status)!.text}</p>}
              <div className="flex items-center gap-2">
                <Checkbox id="rest-pushed" checked={restPushed} onCheckedChange={(v) => setRestPushed(v === true)} />
                <label htmlFor="rest-pushed" className="text-sm">Pushed it today (strenuous activity: no healing, wounds reopen)</label>
              </div>
              <HospitalNight visit={status?.hospital} checked={inBed} onChange={setInBed} />
              <Button onClick={handleRest} disabled={restLoading}>
                {restLoading ? '…' : 'Rest (end of day)'}
              </Button>
              {restError && <p className="text-danger text-sm" role="alert">{restError}</p>}
              {restResult && (
                <div className="text-sm space-y-1" aria-live="polite">
                  <p>
                    {restResult.reverted.length} injury effect{restResult.reverted.length === 1 ? '' : 's'} return
                    {restResult.reverted.length > 0 && `: ${restResult.reverted.map((r) => `${r.name} (${r.body_part})`).join(', ')}`}
                  </p>
                  {restResult.reopened ? (
                    <p className="text-warning">Pushed it: wounds reopened, no healing. Stabilize again to heal.</p>
                  ) : (
                    <p>Healed {restResult.healed} HP ({restResult.hp_before} → {restResult.hp_before + restResult.healed})</p>
                  )}
                  {restResult.stasis_over && <p>{stasisOverText(restResult.stasis_over)}</p>}
                  {restResult.exposure && <p className="text-danger">{exposureText(restResult.exposure)}</p>}
                  {restResult.armor_recovered && restResult.armor_recovered.length > 0 && (
                    <p>Armor SP recovered: {formatArmorRecovered(restResult.armor_recovered)}</p>
                  )}
                  {restResult.repairs?.map((r, i) => <p key={i}>{repairDoneText(r)}</p>)}
                  {restResult.living && eventLines(restResult.living).map((line, i) => <p key={`${i}-${line}`}>{line}</p>)}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}
