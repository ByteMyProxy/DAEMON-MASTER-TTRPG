import { useEffect, useState } from 'react';
import { useCombatStore } from '@/state/combatStore';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useCampaignStore } from '@/state/campaignStore';
import { useCharacterStore } from '@/state/characterStore';
import { useGMContextStore } from '@/state/gmContextStore';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogTrigger, DialogFooter,
} from '@/components/ui/dialog';
import { getWeapons } from '@shared/data/GameDataLoader';
import { apiClient } from '@/lib/api';
import type {
  CombatResult, CombatStatus, HealResult, RepairResult, DeathSaveResult,
} from '@shared/types/combat';
import type { CharacterWeapon, CyberpunkCharacter } from '@shared/types/character';
import type { TreatInjuryResult, NpcCombatant } from '@/state/combatStore';

// CyberpunkCharacter.weapons is (string | CharacterWeapon)[] — type guard required
function isCharacterWeapon(w: string | CharacterWeapon): w is CharacterWeapon {
  return typeof w === 'object' && w !== null && 'name' in w;
}

// ──────────────────────────────────────────────────────────────────────────────
// HP / Wound helpers
// ──────────────────────────────────────────────────────────────────────────────

function getHpColor(current: number, max: number) {
  const pct = max > 0 ? current / max : 1;
  if (pct > 0.5) return 'bg-neon-green';
  if (pct > 0.25) return 'bg-warning';
  return 'bg-danger';
}

function getWoundBadge(current: number, max: number) {
  if (current <= 0) return { label: 'MORTALLY WOUNDED', cls: 'border-danger text-danger' };
  if (current <= Math.floor(max / 2)) return { label: 'SERIOUSLY WOUNDED', cls: 'border-warning text-warning' };
  return null;
}

// ──────────────────────────────────────────────────────────────────────────────
// Phase 3: Attack Resolution Form
// ──────────────────────────────────────────────────────────────────────────────

interface AttackFormProps {
  campaignId: string;
  character: CyberpunkCharacter;
  setLastResult: (result: CombatResult, logEntry: string) => void;
  fetchStatus: (campaignId: string) => Promise<void>;
}

function AttackForm({ campaignId, character, setLastResult, fetchStatus }: AttackFormProps) {
  const equipped = (character.weapons ?? []).filter(isCharacterWeapon).filter((w) => w.equipped);
  const [selectedWeapon, setSelectedWeapon] = useState(equipped[0]?.name ?? '');
  const [dv, setDv] = useState('15');
  const [location, setLocation] = useState<'head' | 'body'>('body');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLocalResult] = useState<CombatResult | null>(null);

  // Sync selected weapon when equipped list changes (e.g. character loads after mount)
  useEffect(() => {
    if (!selectedWeapon && equipped.length > 0) {
      setSelectedWeapon(equipped[0].name);
    }
  }, [equipped.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const weapon = equipped.find((w) => w.name === selectedWeapon);
  const catalogWeapons = getWeapons();
  const catalogMatch = catalogWeapons.find((w) => w.name === selectedWeapon);
  const skillName = catalogMatch?.skill ?? 'Athletics';
  const characterSkill = character.skills?.find((s) => s.name === skillName);
  const skillLevel = characterSkill?.level ?? 2;

  const handleAttack = async () => {
    if (!weapon) return;
    const parsedDv = parseInt(dv, 10);
    if (isNaN(parsedDv) || parsedDv < 1 || parsedDv > 30) {
      setError('DV must be a number between 1 and 30');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const result = await apiClient.post<CombatResult>('/api/game/attack', {
        campaign_id: campaignId,
        attacker_stat: character.stats?.REF ?? 6,
        attacker_skill: skillLevel,
        weapon_damage: weapon.damage,
        dv: parsedDv,
        location,
      });
      setLocalResult(result);
      const atk = result.attack;
      const breakdown = atk.d10Roll !== undefined
        ? `1d10(${atk.d10Roll})${atk.explodingD10 ? `+crit(${atk.explodingD10})` : ''}${atk.penaltyD10 ? `-fumble(${atk.penaltyD10})` : ''} + ${atk.stat ?? '?'} + ${atk.skill ?? '?'} = ${atk.rollResult}`
        : `roll ${atk.rollResult}`;
      setLastResult(
        result,
        `Attack with ${weapon.name}: ${atk.hit ? 'HIT' : 'MISS'} (${breakdown} vs DV ${parsedDv})${result.weapon_jammed ? ' [WEAPON JAMMED]' : ''}`,
      );
      await fetchStatus(campaignId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attack failed');
    } finally {
      setLoading(false);
    }
  };

  if (equipped.length === 0) {
    return (
      <Card>
        <CardContent className="p-4 text-sm text-muted-foreground">
          No equipped weapons. Equip a weapon on the character sheet first.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <h3 className="font-semibold">Attack</h3>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Weapon</label>
            <Select value={selectedWeapon} onValueChange={setSelectedWeapon}>
              <SelectTrigger>
                <SelectValue placeholder="Select weapon" />
              </SelectTrigger>
              <SelectContent>
                {equipped.map((w) => (
                  <SelectItem key={w.name} value={w.name}>
                    {w.name} ({w.damage})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Skill (auto)</label>
            <div className="h-9 flex items-center text-sm font-mono px-3 rounded border border-border bg-surface/50">
              {skillName} / lv {skillLevel}
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Target DV</label>
            <Input value={dv} onChange={(e) => setDv(e.target.value)} placeholder="15" />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Location</label>
            <Select value={location} onValueChange={(v) => setLocation(v as 'head' | 'body')}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="body">Body</SelectItem>
                <SelectItem value="head">Head</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {error && <p className="text-danger text-sm">{error}</p>}

        <Button onClick={handleAttack} disabled={loading || !weapon} className="w-full">
          {loading ? 'Rolling…' : `Attack (${weapon?.damage ?? '—'})`}
        </Button>

        {lastResult && (
          <div className="rounded border border-border p-3 space-y-1 text-sm font-mono bg-surface/30">
            <div className={lastResult.attack.hit ? 'text-neon-green font-semibold' : 'text-danger font-semibold'}>
              {lastResult.attack.hit ? '✓ HIT' : '✗ MISS'} — {lastResult.attack.d10Roll !== undefined
                ? `1d10(${lastResult.attack.d10Roll})${lastResult.attack.explodingD10 ? `+crit(${lastResult.attack.explodingD10})` : ''}${lastResult.attack.penaltyD10 ? `-fumble(${lastResult.attack.penaltyD10})` : ''} + ${lastResult.attack.stat ?? '?'} + ${lastResult.attack.skill ?? '?'} = ${lastResult.attack.rollResult}`
                : `Roll ${lastResult.attack.rollResult}`
              } vs DV{' '}
              {lastResult.attack.dv}
              {lastResult.attack.critical && (
                <span className="ml-2 text-warning">[CRITICAL]</span>
              )}
              {lastResult.attack.fumble && (
                <span className="ml-2 text-danger">[FUMBLE]</span>
              )}
            </div>
            {lastResult.attack.weapon_jammed && (
              <div className="text-warning font-semibold">[WEAPON JAMMED]</div>
            )}
            {lastResult.damage && (
              <>
                <div>
                  Raw damage: {lastResult.damage.raw_damage} | Armor SP:{' '}
                  {lastResult.damage.armor_sp} → {lastResult.damage.sp_after_ablation}
                </div>
                <div>
                  Penetrating:{' '}
                  <span className="text-danger">{lastResult.damage.penetrating_damage}</span>
                </div>
              </>
            )}
            {lastResult.critical_injury && (
              <div className="text-warning">Critical: {lastResult.critical_injury.name}</div>
            )}
            {lastResult.death_save_required && (
              <div className="text-danger font-semibold">⚠ Death save required!</div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Phase 4: Support Actions Panel
// ──────────────────────────────────────────────────────────────────────────────

interface SupportActionsPanelProps {
  campaignId: string;
  characterName: string;
  status: CombatStatus | null;
  setLastResult: (
    result: CombatResult | HealResult | RepairResult | DeathSaveResult | TreatInjuryResult,
    logEntry: string,
  ) => void;
  fetchStatus: (campaignId: string) => Promise<void>;
}

function SupportActionsPanel({ campaignId, characterName, status, setLastResult, fetchStatus }: SupportActionsPanelProps) {
  const [damageAmt, setDamageAmt] = useState('');
  const [damageLocation, setDamageLocation] = useState<'head' | 'body'>('body');
  const [damageLoading, setDamageLoading] = useState(false);
  const [damageError, setDamageError] = useState<string | null>(null);

  const [healAmt, setHealAmt] = useState('');
  const [healLoading, setHealLoading] = useState(false);
  const [healError, setHealError] = useState<string | null>(null);

  const [repairLocation, setRepairLocation] = useState<'head' | 'body'>('body');
  const [repairAmt, setRepairAmt] = useState('');
  const [repairLoading, setRepairLoading] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);

  const [selectedInjury, setSelectedInjury] = useState('');
  const [medtechSkill, setMedtechSkill] = useState('');
  const [treatLoading, setTreatLoading] = useState(false);
  const [treatError, setTreatError] = useState<string | null>(null);
  const [treatResult, setTreatResult] = useState<TreatInjuryResult | null>(null);

  const [dsLoading, setDsLoading] = useState(false);
  const [dsResult, setDsResult] = useState<DeathSaveResult | null>(null);

  const handleDamage = async () => {
    const parsed = parseInt(damageAmt, 10);
    if (isNaN(parsed) || parsed < 1) {
      setDamageError('Enter a positive damage amount');
      return;
    }
    setDamageError(null);
    setDamageLoading(true);
    try {
      const result = await apiClient.post<CombatResult>('/api/game/damage', {
        campaign_id: campaignId,
        amount: parsed,
        location: damageLocation,
      });
      setLastResult(result, `${characterName} took ${parsed} damage (${damageLocation}): HP ${result.hp_before} → ${result.hp_after}`);
      await fetchStatus(campaignId);
      setDamageAmt('');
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
      setLastResult(result, `${characterName} healed ${result.amount_healed} HP (${result.hp_before} → ${result.hp_after})`);
      await fetchStatus(campaignId);
      setHealAmt('');
    } catch (err) {
      setHealError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setHealLoading(false);
    }
  };

  const handleRepair = async () => {
    const parsed = repairAmt ? parseInt(repairAmt, 10) : undefined;
    if (parsed !== undefined && (isNaN(parsed) || parsed < 1)) {
      setRepairError('Enter a positive repair amount or leave blank for full repair');
      return;
    }
    setRepairError(null);
    setRepairLoading(true);
    try {
      const body: Record<string, unknown> = { campaign_id: campaignId, location: repairLocation };
      if (parsed !== undefined) body.amount = parsed;
      const result = await apiClient.post<RepairResult>('/api/game/repair-armor', body);
      setLastResult(result, `Repaired ${repairLocation} armor: SP ${result.sp_before} → ${result.sp_after}`);
      await fetchStatus(campaignId);
      setRepairAmt('');
    } catch (err) {
      setRepairError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setRepairLoading(false);
    }
  };

  const handleTreatInjury = async () => {
    if (!selectedInjury) { setTreatError('Select an injury to treat'); return; }
    const parsed = parseInt(medtechSkill, 10);
    if (isNaN(parsed) || parsed < 1 || parsed > 10) {
      setTreatError('Medtech skill must be 1–10');
      return;
    }
    setTreatError(null);
    setTreatLoading(true);
    try {
      const result = await apiClient.post<TreatInjuryResult>('/api/game/treat-injury', {
        campaign_id: campaignId,
        injury_name: selectedInjury,
        medtech_skill: parsed,
      });
      setTreatResult(result);
      setLastResult(
        result,
        `Treat "${selectedInjury}": ${result.success ? 'SUCCESS' : 'FAILED'} (roll ${result.roll} vs DV ${result.dv})`,
      );
      await fetchStatus(campaignId);
    } catch (err) {
      setTreatError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setTreatLoading(false);
    }
  };

  const handleDeathSave = async () => {
    setDsLoading(true);
    try {
      const result = await apiClient.post<DeathSaveResult>('/api/game/death-save', {
        campaign_id: campaignId,
      });
      setDsResult(result);
      setLastResult(
        result,
        `Death Save: roll ${result.roll} vs ${result.target} — ${result.survived ? 'SURVIVED' : 'FAILED'}`,
      );
      await fetchStatus(campaignId);
    } catch {
      // keep panel open on error
    } finally {
      setDsLoading(false);
    }
  };

  const untreatedInjuries = status?.critical_injuries.filter((i) => !i.treated) ?? [];

  return (
    <div className="space-y-3">
      {/* Death Save — TIER 1: explicit null guard before comparison */}
      {status && status.hp.current <= 0 && (
        <Card className="border-danger/50">
          <CardContent className="p-4 space-y-2">
            <h3 className="text-danger font-semibold">DEATH SAVE REQUIRED</h3>
            <p className="text-sm text-muted-foreground">Penalty: -{status.death_save_penalty}</p>
            <Button variant="destructive" onClick={handleDeathSave} disabled={dsLoading}>
              {dsLoading ? 'Rolling…' : 'Roll Death Save'}
            </Button>
            {dsResult && (
              <p className={`text-sm ${dsResult.survived ? 'text-neon-green' : 'text-danger'}`}>
                Rolled {dsResult.roll} vs {dsResult.target} —{' '}
                {dsResult.survived ? 'SURVIVED' : 'FAILED'}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-4">
          <Tabs defaultValue="damage">
            <TabsList className="w-full mb-3">
              <TabsTrigger value="damage" className="flex-1">Damage</TabsTrigger>
              <TabsTrigger value="heal" className="flex-1">Heal</TabsTrigger>
              <TabsTrigger value="repair" className="flex-1">Repair</TabsTrigger>
              <TabsTrigger value="treat" className="flex-1">Treat</TabsTrigger>
            </TabsList>

            <TabsContent value="damage" className="space-y-2">
              <div className="flex gap-2">
                <Input
                  value={damageAmt}
                  onChange={(e) => setDamageAmt(e.target.value)}
                  placeholder="Amount"
                  className="w-24"
                />
                <Select value={damageLocation} onValueChange={(v) => setDamageLocation(v as 'head' | 'body')}>
                  <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="body">Body</SelectItem>
                    <SelectItem value="head">Head</SelectItem>
                  </SelectContent>
                </Select>
                <Button onClick={handleDamage} disabled={damageLoading} variant="destructive">
                  {damageLoading ? '…' : 'Apply'}
                </Button>
              </div>
              {damageError && <p className="text-danger text-sm">{damageError}</p>}
            </TabsContent>

            <TabsContent value="heal" className="space-y-2">
              <div className="flex gap-2">
                <Input
                  value={healAmt}
                  onChange={(e) => setHealAmt(e.target.value)}
                  placeholder="Amount"
                  className="w-24"
                />
                <Button onClick={handleHeal} disabled={healLoading}>
                  {healLoading ? '…' : 'Heal'}
                </Button>
              </div>
              {healError && <p className="text-danger text-sm">{healError}</p>}
            </TabsContent>

            <TabsContent value="repair" className="space-y-2">
              <div className="flex gap-2 items-center">
                <Select value={repairLocation} onValueChange={(v) => setRepairLocation(v as 'head' | 'body')}>
                  <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="body">Body</SelectItem>
                    <SelectItem value="head">Head</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  value={repairAmt}
                  onChange={(e) => setRepairAmt(e.target.value)}
                  placeholder="Amount (blank = full)"
                  className="flex-1"
                />
                <Button onClick={handleRepair} disabled={repairLoading}>
                  {repairLoading ? '…' : 'Repair'}
                </Button>
              </div>
              {repairError && <p className="text-danger text-sm">{repairError}</p>}
            </TabsContent>

            <TabsContent value="treat" className="space-y-2">
              {untreatedInjuries.length === 0 ? (
                <p className="text-sm text-muted-foreground">No untreated injuries.</p>
              ) : (
                <>
                  <div className="flex gap-2">
                    <Select value={selectedInjury} onValueChange={setSelectedInjury}>
                      <SelectTrigger className="flex-1">
                        <SelectValue placeholder="Select injury" />
                      </SelectTrigger>
                      <SelectContent>
                        {untreatedInjuries.map((i) => (
                          <SelectItem key={i.name} value={i.name}>{i.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      value={medtechSkill}
                      onChange={(e) => setMedtechSkill(e.target.value)}
                      placeholder="Medtech (1-10)"
                      className="w-36"
                    />
                    <Button onClick={handleTreatInjury} disabled={treatLoading}>
                      {treatLoading ? '…' : 'Treat'}
                    </Button>
                  </div>
                  {treatError && <p className="text-danger text-sm">{treatError}</p>}
                  {treatResult && (
                    <p className={`text-sm ${treatResult.success ? 'text-neon-green' : 'text-danger'}`}>
                      {treatResult.success ? 'Treatment successful' : 'Treatment failed'} — Roll{' '}
                      {treatResult.roll} vs DV {treatResult.dv}
                    </p>
                  )}
                </>
              )}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Phase 5: Initiative Tracker + NPC Combatant Cards
// ──────────────────────────────────────────────────────────────────────────────

interface InitiativeTrackerProps {
  status: CombatStatus | null;
  character: CyberpunkCharacter | null;
  combatants: NpcCombatant[];
  round: number;
  activeTurnIndex: number;
  addNpc: (npc: Omit<NpcCombatant, 'id'>) => void;
  removeNpc: (id: string) => void;
  damageNpc: (id: string, amount: number) => void;
  healNpc: (id: string, amount: number) => void;
  addLogEntry: (entry: string) => void;
  nextTurn: () => void;
  startCombat: () => void;
  endCombat: () => void;
}

function InitiativeTracker({
  status, character, combatants, round, activeTurnIndex,
  addNpc, removeNpc, damageNpc, healNpc, addLogEntry, nextTurn, startCombat, endCombat,
}: InitiativeTrackerProps) {
  const openWindow = useWindowManagerStore((s) => s.openWindow)
  const [playerInit, setPlayerInit] = useState(0);
  const [initRolled, setInitRolled] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [npcName, setNpcName] = useState('');
  const [npcHp, setNpcHp] = useState('');
  const [npcHeadSp, setNpcHeadSp] = useState('0');
  const [npcBodySp, setNpcBodySp] = useState('0');
  const [npcInitiative, setNpcInitiative] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);

  const rollPlayerInit = () => {
    const ref = character?.stats?.REF ?? 6;
    const d10 = Math.floor(Math.random() * 10) + 1;
    setPlayerInit(ref + d10);
    setInitRolled(true);
  };

  // TIER 1: guard status access with explicit null check before comparison
  const playerDefeated = status ? status.hp.current <= 0 : false;

  const playerEntry = {
    id: 'player' as const,
    name: character?.name ?? 'Player',
    initiative: playerInit,
    isPlayer: true as const,
    hp: status?.hp ?? { current: 0, max: 0 },
    defeated: playerDefeated,
  };

  type AnyEntry = typeof playerEntry | NpcCombatant;
  const allCombatants: AnyEntry[] = ([playerEntry, ...combatants] as AnyEntry[]).sort(
    (a, b) => b.initiative - a.initiative,
  );

  const resetDialog = () => {
    setNpcName(''); setNpcHp(''); setNpcHeadSp('0'); setNpcBodySp('0');
    setNpcInitiative(''); setDialogError(null);
  };

  const handleAddNpc = () => {
    const trimmedName = npcName.trim();
    if (!trimmedName) { setDialogError('Name is required'); return; }
    if (trimmedName.length > 100) { setDialogError('Name must be 100 characters or fewer'); return; }

    const parsedHp = parseInt(npcHp, 10);
    if (isNaN(parsedHp) || parsedHp < 1 || parsedHp > 100) {
      setDialogError('HP must be a number between 1 and 100'); return;
    }
    const parsedHeadSp = parseInt(npcHeadSp, 10);
    if (isNaN(parsedHeadSp) || parsedHeadSp < 0 || parsedHeadSp > 20) {
      setDialogError('Head SP must be a number between 0 and 20'); return;
    }
    const parsedBodySp = parseInt(npcBodySp, 10);
    if (isNaN(parsedBodySp) || parsedBodySp < 0 || parsedBodySp > 20) {
      setDialogError('Body SP must be a number between 0 and 20'); return;
    }
    const parsedInit = parseInt(npcInitiative, 10);
    if (isNaN(parsedInit) || parsedInit < 1 || parsedInit > 30) {
      setDialogError('Initiative must be a number between 1 and 30'); return;
    }

    setDialogError(null);
    addNpc({
      name: trimmedName,
      hp: { current: parsedHp, max: parsedHp },
      armor: { head_sp: parsedHeadSp, body_sp: parsedBodySp },
      initiative: parsedInit,
      isPlayer: false,
      defeated: false,
    });
    resetDialog();
    setDialogOpen(false);
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Initiative — Round {round}</h3>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={startCombat}>New Combat</Button>
            <Button size="sm" variant="outline" onClick={endCombat}>End Combat</Button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Your initiative:</span>
          <span className="font-mono font-semibold">{initRolled ? playerInit : '—'}</span>
          <Button size="sm" variant="outline" onClick={rollPlayerInit}>Roll REF+1d10</Button>
        </div>

        <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) resetDialog(); setDialogOpen(open); }}>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline">+ Add NPC</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add NPC Combatant</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <label className="text-sm text-muted-foreground">Name *</label>
                <Input
                  value={npcName}
                  onChange={(e) => setNpcName(e.target.value)}
                  maxLength={100}
                  placeholder="NPC name"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-sm text-muted-foreground">Max HP (1–100)</label>
                  <Input value={npcHp} onChange={(e) => setNpcHp(e.target.value)} placeholder="20" />
                </div>
                <div>
                  <label className="text-sm text-muted-foreground">Initiative (1–30)</label>
                  <Input value={npcInitiative} onChange={(e) => setNpcInitiative(e.target.value)} placeholder="12" />
                </div>
                <div>
                  <label className="text-sm text-muted-foreground">Head SP (0–20)</label>
                  <Input value={npcHeadSp} onChange={(e) => setNpcHeadSp(e.target.value)} placeholder="0" />
                </div>
                <div>
                  <label className="text-sm text-muted-foreground">Body SP (0–20)</label>
                  <Input value={npcBodySp} onChange={(e) => setNpcBodySp(e.target.value)} placeholder="11" />
                </div>
              </div>
              {dialogError && <p className="text-danger text-sm">{dialogError}</p>}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { resetDialog(); setDialogOpen(false); }}>Cancel</Button>
              <Button onClick={handleAddNpc}>Add NPC</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <div className="space-y-2">
          {allCombatants.map((c, i) => {
            const isActive = i === activeTurnIndex;
            return (
              <div
                key={c.id}
                className={`rounded border p-2 text-sm flex items-center gap-3 ${
                  c.defeated ? 'opacity-50' : ''
                } ${isActive ? 'border-neon-green ring-1 ring-neon-green' : 'border-border'}`}
              >
                <span className="w-8 text-xs text-muted-foreground font-mono shrink-0">
                  {c.initiative || '—'}
                </span>
                <span
                  className={`flex-1 font-medium truncate ${c.defeated ? 'line-through' : (!c.isPlayer ? 'cursor-pointer hover:text-neon-cyan' : '')}`}
                  onClick={!c.isPlayer && !c.defeated ? () => openWindow('world', { npcName: c.name }) : undefined}
                >
                  {c.name}
                  {c.isPlayer && <span className="ml-1 text-xs text-muted-foreground">(you)</span>}
                  {c.defeated && (
                    <Badge variant="outline" className="ml-2 text-xs border-danger text-danger">
                      DEFEATED
                    </Badge>
                  )}
                </span>
                <span className="font-mono text-xs shrink-0">
                  {c.hp.current}/{c.hp.max} HP
                </span>
                {!c.isPlayer && (
                  <div className="flex gap-1 shrink-0">
                    <Button
                      size="sm" variant="ghost"
                      className="h-6 w-6 p-0 text-danger hover:text-danger"
                      onClick={() => { damageNpc(c.id, 1); addLogEntry(`${c.name.slice(0, 100)} took 1 damage (HP ${c.hp.current} → ${Math.max(0, c.hp.current - 1)})`); }}
                      aria-label={`Damage ${c.name}`}
                    >−</Button>
                    <Button
                      size="sm" variant="ghost"
                      className="h-6 w-6 p-0 text-neon-green hover:text-neon-green"
                      onClick={() => { healNpc(c.id, 1); addLogEntry(`${c.name.slice(0, 100)} healed 1 HP (HP ${c.hp.current} → ${Math.min(c.hp.max, c.hp.current + 1)})`); }}
                      aria-label={`Heal ${c.name}`}
                    >+</Button>
                    <Button
                      size="sm" variant="ghost"
                      className="h-6 w-6 p-0 text-muted-foreground"
                      onClick={() => removeNpc(c.id)}
                      aria-label={`Remove ${c.name}`}
                    >✕</Button>
                  </div>
                )}
              </div>
            );
          })}
          {allCombatants.length <= 1 && (
            <p className="text-sm text-muted-foreground italic">Add NPCs to track initiative.</p>
          )}
        </div>

        <Button onClick={nextTurn} className="w-full" variant="outline">
          Next Turn →
        </Button>
      </CardContent>
    </Card>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Main CombatPage (Phase 2 skeleton + Phase 6 log)
// ──────────────────────────────────────────────────────────────────────────────

export function CombatPage() {
  const {
    status, loading, error, fetchStatus, clearError,
    setLastResult, addLogEntry, combatLog, combatants, round, activeTurnIndex,
    addNpc, removeNpc, damageNpc, healNpc, nextTurn, startCombat, endCombat,
  } = useCombatStore();
  const { activeCampaign, fetchActiveCampaign } = useCampaignStore();
  const { activeCharacter, fetchCharacter } = useCharacterStore();
  const { registerContext, unregisterContext } = useGMContextStore();

  // Bootstrap activeCampaign on mount (handles direct navigation to /combat)
  useEffect(() => {
    if (!activeCampaign) {
      fetchActiveCampaign();
      return;
    }
    fetchStatus(activeCampaign.id);
  }, [activeCampaign?.id, fetchStatus, fetchActiveCampaign]);

  // Bootstrap activeCharacter when campaign is available but character is not loaded
  useEffect(() => {
    if (activeCampaign?.id && !activeCharacter) {
      fetchCharacter(activeCampaign.id);
    }
  }, [activeCampaign?.id, activeCharacter, fetchCharacter]);

  // Inject combat state into gmContextStore so the AI GM is aware of combat status
  useEffect(() => {
    if (!status) return;
    const { hp, armor, critical_injuries, death_save_penalty } = status;
    const woundState =
      hp.current >= hp.max                  ? 'Full Health'       :
      hp.current >= Math.ceil(hp.max / 2)   ? 'Lightly Wounded'  :
      hp.current > 0                         ? 'Seriously Wounded' :
                                               'Mortally Wounded';
    registerContext('combat', {
      playerHP: hp.current,
      playerMaxHP: hp.max,
      woundState,
      armorHead: { current: armor.head_sp.current, max: armor.head_sp.max },
      armorBody: { current: armor.body_sp.current, max: armor.body_sp.max },
      activeInjuries: critical_injuries.map(i => ({ name: i.name, treated: i.treated })),
      deathSaveActive: hp.current <= 0,
      deathSavePenalty: death_save_penalty,
    });
    return () => { unregisterContext('combat'); };
  }, [status, registerContext, unregisterContext]);

  if (!activeCampaign && !loading) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="p-6 text-center text-muted-foreground">
            No active campaign. Activate a campaign from the Dashboard.
          </CardContent>
        </Card>
      </div>
    );
  }

  if (loading) return <div className="p-6 text-muted-foreground">Loading combat status…</div>;

  const woundBadge = status ? getWoundBadge(status.hp.current, status.hp.max) : null;
  const hpPct = status ? Math.min(100, (status.hp.current / status.hp.max) * 100) : 0;

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      {error && (
        <div
          className="rounded-md border border-danger/50 bg-danger/10 p-3 text-danger text-sm flex items-center justify-between cursor-pointer"
          onClick={clearError}
        >
          <span>{error}</span>
          <span className="ml-4 text-xs opacity-70">✕ dismiss</span>
        </div>
      )}

      {/* Player Status Panel */}
      <Card>
        <CardContent className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">{activeCharacter?.name ?? 'Player'}</h2>
            {woundBadge && (
              <Badge variant="outline" className={woundBadge.cls}>
                {woundBadge.label}
              </Badge>
            )}
          </div>

          {/* HP Bar */}
          <div>
            <div className="flex justify-between text-sm mb-1">
              <span>HP</span>
              <span>
                {status?.hp.current ?? '—'} / {status?.hp.max ?? '—'}
              </span>
            </div>
            <div className="h-3 w-full rounded bg-surface border border-border">
              <div
                className={`h-full rounded transition-all ${getHpColor(
                  status?.hp.current ?? 1,
                  status?.hp.max ?? 1,
                )}`}
                style={{ width: `${hpPct}%` }}
              />
            </div>
          </div>

          {/* Armor SP */}
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <span className="text-muted-foreground">Head SP</span>
              <span className="ml-2 font-mono">
                {status?.armor.head_sp.current ?? '—'} / {status?.armor.head_sp.max ?? '—'}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground">Body SP</span>
              <span className="ml-2 font-mono">
                {status?.armor.body_sp.current ?? '—'} / {status?.armor.body_sp.max ?? '—'}
              </span>
            </div>
          </div>

          {/* Critical Injuries — TIER 1: explicit null guard */}
          {status && status.critical_injuries.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground uppercase tracking-wider">
                Critical Injuries
              </p>
              {status.critical_injuries.map((inj) => (
                <div key={inj.name} className="flex items-center gap-2 text-sm">
                  <span className={inj.treated ? 'text-muted-foreground line-through' : 'text-danger'}>
                    {inj.name}
                  </span>
                  <span className="text-xs text-muted-foreground">{inj.effect}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Phase 3: Attack Form — guard on character + campaign (advisory 3.4) */}
      {activeCharacter && activeCampaign && (
        <AttackForm
          campaignId={activeCampaign.id}
          character={activeCharacter}
          setLastResult={setLastResult}
          fetchStatus={fetchStatus}
        />
      )}

      {/* Phase 4: Support Actions */}
      {activeCampaign && (
        <SupportActionsPanel
          campaignId={activeCampaign.id}
          characterName={activeCharacter?.name ?? 'Player'}
          status={status}
          setLastResult={setLastResult}
          fetchStatus={fetchStatus}
        />
      )}

      {/* Phase 5: Initiative Tracker */}
      <InitiativeTracker
        status={status}
        character={activeCharacter}
        combatants={combatants}
        round={round}
        activeTurnIndex={activeTurnIndex}
        addNpc={addNpc}
        removeNpc={removeNpc}
        damageNpc={damageNpc}
        healNpc={healNpc}
        addLogEntry={addLogEntry}
        nextTurn={nextTurn}
        startCombat={startCombat}
        endCombat={endCombat}
      />

      {/* Phase 6: Combat Log */}
      <Card>
        <CardContent className="p-4 space-y-1">
          <p className="text-xs text-muted-foreground uppercase tracking-wider">Combat Log</p>
          {combatLog.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">No actions yet.</p>
          ) : (
            combatLog.map((entry, i) => (
              <p key={i} className="text-sm font-mono">{entry}</p>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
