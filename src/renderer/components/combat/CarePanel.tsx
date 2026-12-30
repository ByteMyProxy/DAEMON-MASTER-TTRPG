import { useMemo, useState } from 'react';
import { withoutTemplates } from '@/components/catalog/catalogAvailability';
import { AttackKindSelect, DamageTargetSelect } from '@/components/combat/DamagePickers';
import { HospitalNight } from '@/components/combat/HospitalNight';
import { HospitalPanel } from '@/components/combat/HospitalPanel';
import { RepairPanel } from '@/components/combat/RepairPanel';
import { ReplacementPicker } from '@/components/combat/ReplacementPicker';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { apiClient } from '@/lib/api';
import { timePassed } from '@/lib/campaignCharacter';
import { DAMAGE_AMOUNT_ERROR, damageRequestBody, damageResultText, parseDamageAmount, type DamageTarget } from '@/lib/damageText';
import { eventLines } from '@/lib/livingText';
import { repairDoneText } from '@/lib/repairText';
import {
  INCLUDED_CLONE, formatArmorRecovered, formatTreatmentOptions, replacedText, replacementBody, stabilizeDvFor, stabilizeText, treatableChoices, treatableInjury,
  treatmentChoice, woundLabel,
} from '@/pages/combatHelpers';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore, type CombatActionResult } from '@/state/combatStore';
import { useInventoryStore } from '@/state/inventoryStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { DAMAGE_ROUTE_ERRORS } from '@shared/combat/damageErrors';
import { injurySide, injuryTitle } from '@shared/combat/injuredParts';
import { STABILIZE_SKILLS, type AttackKind, type HealSkill, type StabilizeSkill, type TreatmentKind } from '@shared/combat/rules';
import type { PartReplacement } from '@shared/data/cyberwareCondition';
import { getCriticalInjuries } from '@shared/data/GameDataLoader';
import { TWO_HANDED_WARNING } from '@shared/data/shields';
import type { CombatResult, CombatStatus, HealResult, RestResult, StabilizeResult, TreatInjuryResult } from '@shared/types/combat';

/** Integer in [min, max] parsed from a text input, or null. */
function parseIntIn(value: string, min: number, max: number): number | null {
  const t = value.trim();
  if (t.length < 1 || t.length > 2 || ![...t].every((ch) => ch >= '0' && ch <= '9')) return null;
  const n = parseInt(t, 10);
  return n >= min && n <= max ? n : null;
}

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
  const [treatSkill, setTreatSkill] = useState<HealSkill | ''>('');
  const [treatLevel, setTreatLevel] = useState('');
  const [treatTech, setTreatTech] = useState('');
  const [treatCybertech, setTreatCybertech] = useState(false);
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
  const [stabLevel, setStabLevel] = useState('');
  const [stabTech, setStabTech] = useState('');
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
  const treatOptions = choice?.ok ? choice.options : [];
  const activeTreatSkill = treatOptions.some((o) => o.skill === treatSkill) ? treatSkill : treatOptions[0]?.skill ?? '';
  const treatDv = treatOptions.find((o) => o.skill === activeTreatSkill)?.dv;

  const handleTreatInjury = async () => {
    if (!injury) { setTreatError('Select an injury to treat'); return; }
    if (!choice?.ok || activeTreatSkill === '') { setTreatError(choice && !choice.ok ? choice.reason : 'Select a skill'); return; }
    const level = parseIntIn(treatLevel, 0, 10);
    if (level === null) { setTreatError(`${treatCybertech ? 'Cybertech' : 'Skill'} level must be 0–10`); return; }
    const tech = treatTech.trim() === '' ? null : parseIntIn(treatTech, 1, 10);
    if (treatTech.trim() !== '' && tech === null) { setTreatError("Treater's TECH must be 1–10"); return; }
    if (treatKind === 'treatment' && tech === null) {
      setTreatError("A Treatment is performed by another actor: enter the treater's TECH");
      return;
    }
    setTreatError(null);
    setTreatLoading(true);
    try {
      const body: Record<string, unknown> = {
        campaign_id: campaignId,
        injury_name: injury.name,
        body_part: injury.body_part,
        kind: treatKind,
        skill: activeTreatSkill,
        skill_level: level,
      };
      if (injurySide(injury)) body.side = injurySide(injury); // #533
      if (tech !== null) body.actor_tech = tech;
      if (treatCybertech) body.cybertech = true;
      const part = replacementBody(injury, treatKind, treatCybertech, replacement);
      if (part) body.replacement = part;
      const result = await apiClient.post<TreatInjuryResult>('/api/game/treat-injury', body);
      setTreatResult(result);
      setLastResult(
        result,
        `${KIND_LABELS[result.kind]} "${injuryTitle(injury)}" (${injury.body_part}) with ${result.skill_used}: ${result.success ? 'SUCCESS' : 'FAILED'} (roll ${result.roll} vs DV ${result.dv})${replacedText(result.injury)}`,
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
      else parts.push(`healed ${result.healed} HP (${result.hp_before} → ${result.hp_after})`);
      if (result.armor_recovered && result.armor_recovered.length > 0) {
        parts.push(`armor SP recovered: ${formatArmorRecovered(result.armor_recovered)}`);
      }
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

  const handleStabilize = async () => {
    const tech = stabTech.trim() === '' ? null : parseIntIn(stabTech, 1, 10);
    const level = parseIntIn(stabLevel, 0, 10);
    if (tech !== null && level === null) { setStabError(`${stabSkill} level must be 0–10`); return; }
    if ((fight || stabTech.trim() !== '') && tech === null) { setStabError('TECH must be 1–10'); return; }
    setStabError(null);
    setStabLoading(true);
    try {
      const body: Record<string, unknown> = { campaign_id: campaignId, skill: stabSkill }; // the server knows the character's own numbers
      if (tech !== null) Object.assign(body, { actor_tech: tech, skill_level: level });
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

            <TabsContent value="repair">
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
                        {treatKind === 'treatment' && ". Treatment is performed by another actor (4 hours); it can't be done on yourself."}
                      </p>
                      <div className="grid grid-cols-3 gap-2">
                        <Select value={activeTreatSkill} onValueChange={(v) => setTreatSkill(v as HealSkill)}>
                          <SelectTrigger aria-label="Treatment skill"><SelectValue placeholder="Skill" /></SelectTrigger>
                          <SelectContent>
                            {treatOptions.map((o) => (
                              <SelectItem key={o.skill} value={o.skill}>{o.skill} DV{o.dv}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Input
                          value={treatLevel}
                          onChange={(e) => setTreatLevel(e.target.value)}
                          placeholder={treatCybertech ? 'Cybertech (0-10)' : 'Skill level (0-10)'}
                          aria-label={treatCybertech ? 'Cybertech level' : 'Skill level'}
                        />
                        <Input
                          value={treatTech}
                          onChange={(e) => setTreatTech(e.target.value)}
                          placeholder={treatKind === 'treatment' ? "Treater's TECH *" : 'TECH (blank = yours)'}
                          aria-label="Treater's TECH"
                          aria-required={treatKind === 'treatment'}
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id="treat-cybertech"
                          checked={treatCybertech}
                          onCheckedChange={(v) => setTreatCybertech(v === true)}
                        />
                        <label htmlFor="treat-cybertech" className="text-sm">
                          Injured body part is cyberware (roll Cybertech against the same DV)
                        </label>
                      </div>
                      {injury && treatKind === 'treatment' && !treatCybertech && (
                        <ReplacementPicker injury={injury} value={replacement} onChange={setReplacement} />
                      )}
                      {activeTreatSkill === 'Surgery' && !treatCybertech && (
                        <p className="text-xs text-muted-foreground">Surgery: Medtech only (usually an NPC Medtech).</p>
                      )}
                      <Button onClick={handleTreatInjury} disabled={treatLoading}>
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
                  {treatResult.roll} vs DV {treatResult.dv}
                  {treatResult.success && (treatResult.injury.treated ? `: effect removed permanently${replacedText(treatResult.injury)}` : ': effect removed until Rest')}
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
                    {fight ? 'For somebody who is not on the board; whoever is has the First aid card.' : 'You can stabilize yourself, by your sheet: leave both numbers blank.'}
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    <Select value={stabSkill} onValueChange={(v) => setStabSkill(v as StabilizeSkill)}>
                      <SelectTrigger aria-label="Stabilization skill"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {STABILIZE_SKILLS.map((sk) => (
                          <SelectItem key={sk} value={sk}>{sk}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      value={stabLevel}
                      onChange={(e) => setStabLevel(e.target.value)}
                      placeholder={fight ? 'Skill level (0-10)' : 'Skill level (blank = yours)'}
                      aria-label="Stabilization skill level"
                    />
                    <Input
                      value={stabTech}
                      onChange={(e) => setStabTech(e.target.value)}
                      placeholder={fight ? 'TECH (1-10)' : 'TECH (blank = yours)'}
                      aria-label="Stabilizer's TECH"
                    />
                  </div>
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

            <TabsContent value="hospital">
              <HospitalPanel campaignId={campaignId} status={status} inFight={fight !== undefined} />
            </TabsContent>

            <TabsContent value="rest" className="space-y-2">
              <p className="text-xs text-muted-foreground">
                End of day: Quick Fixes wear off. If stabilized, heal BODY HP (x2 with Enhanced Antibodies).
              </p>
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
                    <p>Healed {restResult.healed} HP ({restResult.hp_before} → {restResult.hp_after})</p>
                  )}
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
