import { useEffect, useMemo, useRef, useState } from 'react';
import { useCombatStore, queueRows } from '@/state/combatStore';
import type { CombatActionResult, CombatantPatch, NewNpcInput, NpcDamageInput } from '@/state/combatStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { iceQueue, unrolledRunners } from '@shared/netrunning/rules';
import { isRunnerId } from '@shared/types/netrun';
import { useWindowManagerStore } from '@/state/windowManagerStore';
import { useCampaignStore } from '@/state/campaignStore';
import { timePassed, useCampaignCharacter } from '@/lib/campaignCharacter';
import { repairDoneText } from '@/lib/repairText';
import { refreshInventoryOf, useInventoryStore } from '@/state/inventoryStore';
import { MagazineLine } from '@/components/combat/MagazineLine';
import { LoadGun } from '@/components/combat/LoadGun';
import { useGMContextStore } from '@/state/gmContextStore';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
  DialogTrigger, DialogFooter,
} from '@/components/ui/dialog';
import { getCriticalInjuries, getRangeTables, getWeapons } from '@shared/data/GameDataLoader';
import { useCatalogStore } from '@/state/catalogStore';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { GmControlNotice, useGmControlled } from '@/components/character/GmControl';
import { FireNotice } from '@/components/netrunning/FireNotice';
import { RangePicker } from '@/components/combat/RangePicker';
import { AreaTargets } from '@/components/combat/AreaTargets';
import { AreaAttackOutcome } from '@/components/combat/AreaAttackOutcome';
import { PlaceBlast } from '@/components/combat/PlaceBlast';
import { SuppressionOutcome } from '@/components/combat/SuppressionOutcome';
import { COVER_TEXT, FIRE_LABELS, NOBODY, SUPPRESSION_LABEL, areaLogText, areaTargets, burstProblem, burstText, coverProblem, fireModes, suppressionLogText, willNote, type AreaPick, type FireMode } from '@/lib/fireModes';
import { AUTOFIRE_DICE, AUTOFIRE_SKILL, FIRE_ERRORS, SHELL } from '@shared/combat/fireModes';
import { NO_RANGE, actionLine, namedWeapons, rangeDistance, rangeText, rangeView, type RangeChoice } from '@/lib/attackRange';
import { AttackOutcome } from '@/components/combat/AttackOutcome';
import { DefenseAttack } from '@/components/combat/DefenseAttack';
import { SpeedwareLine } from '@/components/combat/SpeedwareLine';
import { ShortedLine } from '@/components/combat/ShortedLine';
import { RepairPanel } from '@/components/combat/RepairPanel';
import { ReplacementPicker } from '@/components/combat/ReplacementPicker';
import { DefensePanel } from '@/components/netrunning/DefensePanel';
import { TimedPenaltyNotice } from '@/components/netrunning/TimedPenaltyNotice';
import { catalogAvailability, withoutTemplates } from '@/components/catalog/catalogAvailability';
import { findCatalogByName } from '@/components/character/create/compliance';
import { apiClient } from '@/lib/api';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { LuckSpinner } from '@/components/dice/LuckSpinner';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPool, useLuckPoolOf } from '@/lib/luckPool';
import { attackChipTerm } from '@shared/data/skillChip';
import { EMPTY_PICKER, buildRequestTerms } from '@/lib/modifierForm';
import type { ModifierPickerState } from '@/lib/modifierForm';
import { formatModifiers } from '@shared/dice/modifiers';
import type { RequestTerm } from '@shared/dice/modifiers';
import { BLAST_AREA } from '@shared/combat/blast';
import { ATTACK_AREAS, isAimed, isAreaWeapon, type AttackArea } from '@shared/combat/aimedShot';
import { CLOSE_ERRORS, canHold, isUnarmed, unarmedDice } from '@shared/combat/closeCombat';
import { ATTACK_KINDS, STABILIZE_SKILLS, npcWeaponKind, usesRange } from '@shared/combat/rules';
import { throwRow } from '@shared/combat/rangeTable';
import { COMBATANT_LIMITS, RANGED_WEAPON_SKILLS, attackSkillLevel, skillLookupFromMap } from '@shared/combat/combatants';
import { ARMOR_PENALTY_RANGE, WEAPON_QUALITIES, effectiveStat } from '@shared/combat/derivedStats';
import type { AttackKind, HealSkill, StabilizeSkill, TreatmentKind } from '@shared/combat/rules';
import type {
  AreaAttackResult, SuppressionResult, CombatResult, CombatStatus, CombatantView, EncounterView, HealResult, DeathSaveResult, TreatInjuryResult, RestResult,
  StabilizeResult, ClearJamResult,
} from '@shared/types/combat';
import type { PartReplacement } from '@shared/data/cyberwareCondition';
import { NPC_SHIELD_HP, SHIELD_ERRORS, shieldUp } from '@shared/combat/shield';
import { GRAPPLE_ERRORS, GRAPPLE_PENALTY, shieldProblem } from '@shared/combat/grapple';
import { humanShieldText } from '@/lib/grapple';
import { DAMAGE_ROUTE_ERRORS } from '@shared/combat/damageErrors';
import { AmbushPanel } from '@/components/combat/AmbushPanel';
import { ambushStops, isUnseen } from '@/lib/ambush';
import { GrapplePanel } from '@/components/combat/GrapplePanel';
import { SpecialMoves } from '@/components/combat/SpecialMoves';
import { InTheWay } from '@/components/combat/InTheWay';
import { TWO_HANDED_WARNING } from '@shared/data/shields';
import type { CharacterWeapon, CyberpunkCharacter } from '@shared/types/character';
import {
  ATTACK_KIND_LABELS, INCLUDED_CLONE, NPC_DIALOG_SKILLS, QUALITY_LABELS, armorSourceLabel, attackBody, attackBonusLine, attackKindOptions,
  ammoText, attackStatName, blastBody, bodyDamageDice, defaultTarget, targetDodges, defenseLogText, resistText, shieldText, effectiveStatLine, formatArmorRecovered, formatTreatmentOptions,
  AREA_LABELS, aimEffect, aimText, aimedText, getWoundBadge, heldItems, injuryKey, injuryStatus, legacyWeaponFacts, legacyWeaponLabel, parseNpcDialog, poolBreakdown,
  npcAttackLine, npcWeaponFor, replacedText, replacementBody, rollInitiativeBlocker,
  stabilizeDvFor, treatableChoices, treatableInjury, treatmentChoice, weaponAttackSkill, weaponChoiceLabel, weaponChoices, weaponSkillNotice, woundLabel,
} from './combatHelpers';
import type { NpcDialogFields } from './combatHelpers';
import { DAMAGE_AMOUNT_ERROR, damageRequestBody, damageResultText, parseDamageAmount } from '@/lib/damageText';
import type { DamageTarget } from '@/lib/damageText';

// CyberpunkCharacter.weapons is (string | CharacterWeapon)[] — type guard required
function isCharacterWeapon(w: string | CharacterWeapon): w is CharacterWeapon {
  return typeof w === 'object' && w !== null && 'name' in w;
}

/** Location choice of a typed damage amount (Damage tab, NPC tracker). */
function DamageTargetSelect({ value, onChange, label, disabled }: {
  value: DamageTarget; onChange: (v: DamageTarget) => void; label: string; disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as DamageTarget)} disabled={disabled}>
      <SelectTrigger className="w-44" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="body">Body</SelectItem>
        <SelectItem value="head">Head (aimed, x2 after SP)</SelectItem>
        <SelectItem value="direct">Direct (ignores armor)</SelectItem>
      </SelectContent>
    </Select>
  );
}

function AttackKindSelect({ value, onChange, label, disabled }: {
  value: AttackKind; onChange: (v: AttackKind) => void; label: string; disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as AttackKind)} disabled={disabled}>
      <SelectTrigger className="w-32" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        {ATTACK_KINDS.map((k) => (
          <SelectItem key={k} value={k}>{ATTACK_KIND_LABELS[k]}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Integer in [min, max] parsed from a text input, or null. */
function parseIntIn(value: string, min: number, max: number): number | null {
  const t = value.trim();
  if (t.length < 1 || t.length > 2 || ![...t].every((ch) => ch >= '0' && ch <= '9')) return null;
  const n = parseInt(t, 10);
  return n >= min && n <= max ? n : null;
}

const KIND_LABELS: Readonly<Record<TreatmentKind, string>> = { quick_fix: 'Quick Fix', treatment: 'Treatment' };

// ──────────────────────────────────────────────────────────────────────────────
// HP / Wound helpers
// ──────────────────────────────────────────────────────────────────────────────

function getHpColor(current: number, max: number) {
  const pct = max > 0 ? current / max : 1;
  if (pct > 0.5) return 'bg-neon-green';
  if (pct > 0.25) return 'bg-warning';
  return 'bg-danger';
}

// ──────────────────────────────────────────────────────────────────────────────
// Phase 3: Attack Resolution Form
// ──────────────────────────────────────────────────────────────────────────────

interface AttackFormProps {
  campaignId: string;
  character: CyberpunkCharacter;
  /** The campaign's active encounter (#272); null shows the "start a combat" text. */
  encounter: EncounterView | null;
  setLastResult: (result: CombatResult | AreaAttackResult | SuppressionResult, logEntry: string, campaignId: string) => void;
  /** Re-reads the encounter and the player status after an attack. */
  onAttacked: () => Promise<void>;
  /** #470: inventory weapons, jam state and the effective STATs come from the combat status. */
  status: CombatStatus | null;
}

/** Not a weapon name: the dice and the skill are typed in. */
const OTHER_WEAPON = ' ';

/** Exported for its component test. */
export function AttackForm({ campaignId, character, encounter, setLastResult, onAttacked, status }: AttackFormProps) {
  // #470: with an inventory character the weapons are its equipped inventory rows (keyed by inventory id); null =
  // no inventory character, so the legacy world-state list (keyed by name) applies. Until the status loads: none.
  const invChoices = useMemo(() => (status ? weaponChoices(status) : []), [status]);
  const equipped = useMemo(
    () => (invChoices === null ? (character.weapons ?? []).filter(isCharacterWeapon).filter((w) => w.equipped) : []),
    [invChoices, character.weapons],
  );
  // #663: a world-state weapon is read by the same rule as an inventory row, on the catalog row of its name
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const legacyChoices = useMemo(() => {
    const catalog = equipped.length > 0 ? getWeapons() : [];
    return equipped.map((weapon) => {
      const row = findCatalogByName(catalog, weapon.name);
      return { name: weapon.name, listed: row !== undefined, catalogName: row?.name, facts: legacyWeaponFacts(weapon, row) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  }, [equipped, catalogVersion]);
  const catalogStatus = useCatalogStore((s) => s.status);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  const rangeTables = useMemo(() => getRangeTables(), [catalogVersion]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog read
  const catalogWeapons = useMemo(() => withoutTemplates(getWeapons()), [catalogVersion]);
  const weaponOptions = invChoices === null
    ? legacyChoices.map((w) => ({ key: w.name, label: legacyWeaponLabel(w.name, w.facts) }))
    : invChoices.map((w) => ({ key: w.inventory_id, label: weaponChoiceLabel(w) }));
  const [selectedWeapon, setSelectedWeapon] = useState('');
  const [attackerId, setAttackerId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [avoid, setAvoid] = useState<{ of?: string; how: 'dodge' | 'shield' } | null>(null); // #525: one or the other, and only of the target it was chosen for
  // #519: belongs to the pair and the weapon it was chosen for; the target also changes by itself (a defeated one)
  const [range, setRange] = useState<{ of: string; choice: RangeChoice }>({ of: '', choice: NO_RANGE });
  // #519: the catalog weapon of each NPC, by row and kind; none = its dice and skill are typed in
  const [npcWeapons, setNpcWeapons] = useState<ReadonlyMap<string, string>>(new Map());
  const [aimedAt, setLocation] = useState<AttackArea>('body');
  const [heldChoice, setHeldChoice] = useState('');
  const [arrowChoice, setArrowChoice] = useState('');
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [luck, setLuck] = useLuckPoints(campaignId);
  const own = useCampaignCharacter(campaignId);
  const pool = useLuckPoolOf(own);
  const [kind, setKind] = useState<AttackKind | ''>('');
  // Chosen ranged weapon skill: the player's when the weapon's skill is unknown (never guessed), an NPC's always
  const [chosenSkill, setChosenSkill] = useState('');
  const [damageText, setDamageText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLocalResult] = useState<CombatResult | AreaAttackResult | SuppressionResult | null>(null);
  // #271: how the weapon fires, and who stands in front of a shotgun; both belong to the attacker and the weapon
  const [fire, setFire] = useState<{ of: string; mode: FireMode }>({ of: '', mode: 'single' });
  const [area, setArea] = useState<{ of: string; pick: AreaPick }>({ of: '', pick: NOBODY });
  const [reach, setReach] = useState({ of: '', ok: true });
  const [npcArms, setNpcArms] = useState<ReadonlySet<string>>(new Set());
  const clearNpcJam = useCombatStore((s) => s.clearNpcJam);
  const pickUpNpcWeapon = useCombatStore((s) => s.pickUpNpcWeapon);
  const setEquipped = useInventoryStore((s) => s.setEquipped);
  const defenses = useNetrunningStore((s) => s.defenses);

  // Attacker and target: non-defeated encounter rows; the attacker defaults to the player, the target per defaultTarget
  const live = (encounter?.combatants ?? []).filter((c) => !c.defeated);
  const attacker = live.find((c) => c.id === attackerId) ?? live.find((c) => c.kind === 'player') ?? live[0];
  const targets = live.filter((c) => c.id !== attacker?.id);
  const target = targets.find((c) => c.id === targetId)
    ?? (attacker ? defaultTarget(encounter, attacker.id) : null) ?? targets[0];
  const isPlayerAttacker = attacker?.kind === 'player';
  const gmControlled = isPlayerAttacker && status?.gm_controlled === true; // #557
  const pair = `${attacker?.id ?? ''}/${target?.id ?? ''}`;
  const attackerSkills = skillLookupFromMap(attacker?.skills ?? {});

  // The selection follows the list (first option when the stored key is gone, e.g. a jam split or an unequip)
  const selectedKey = weaponOptions.some((o) => o.key === selectedWeapon) ? selectedWeapon : weaponOptions[0]?.key ?? '';
  const invWeapon = isPlayerAttacker && invChoices !== null ? invChoices.find((w) => w.inventory_id === selectedKey) : undefined;
  const legacyWeapon = isPlayerAttacker && invChoices === null ? legacyChoices.find((w) => w.name === selectedKey) : undefined;
  // One shape for both: an inventory row carries the server's facts, a world-state weapon the ones read above
  const ownFacts = invWeapon ?? legacyWeapon?.facts;
  const hasWeapon = ownFacts !== undefined;
  const grenade = invWeapon?.grenade === true;
  const weaponTypeFact = invWeapon ? invWeapon.kind : legacyWeapon?.facts.type;
  // #550: what a Skill Chip gives over the character's own level; the server adds it by itself
  const chipFor = (k: AttackKind, weapon: string | undefined, trained: number) =>
    (isPlayerAttacker ? attackChipTerm(own?.skillChips ?? [], k, weapon, trained) : null);
  const maTrained = attackSkillLevel('martial_arts', undefined, attackerSkills);
  const maLevel = maTrained + (chipFor('martial_arts', undefined, maTrained)?.value ?? 0);
  // Player: the weapon decides (its skill, else its type). NPC: every kind, Martial Arts only with the skill.
  const kindOptions: AttackKind[] = isPlayerAttacker
    ? attackKindOptions(ownFacts?.skill, hasWeapon, maLevel, weaponTypeFact, invWeapon?.cyberweapon === true)
    : ['ranged', 'melee', 'thrown', 'brawling', ...(maLevel >= 1 ? ['martial_arts' as const] : [])];
  // Default (and fallback when the weapon changes): the selected weapon's own kind, else unarmed Brawling
  const defaultKind = isPlayerAttacker && !hasWeapon ? 'brawling' : kindOptions[0];
  const activeKind: AttackKind = kind !== '' && kindOptions.includes(kind) ? kind : defaultKind;
  const usesBody = isUnarmed(activeKind);
  const npcKey = `${attacker?.id ?? ''}/${activeKind}`;
  const npcChoices = isPlayerAttacker ? [] : namedWeapons(catalogWeapons, activeKind);
  const npcWeapon = npcChoices.find((w) => w.name === npcWeapons.get(npcKey));
  const weaponFacts = isPlayerAttacker ? ownFacts : npcWeapon?.facts;
  const weaponSkillFact = weaponFacts?.skill;
  // #520: shown only; the server works out the dice from BODY itself. An NPC's Cyberarm is the GM's word.
  const npcArm = attacker !== undefined && npcArms.has(attacker.id);
  const bodyDice = isPlayerAttacker ? bodyDamageDice(activeKind, character, status) : unarmedDice(activeKind, attacker?.stats.BODY, npcArm);
  // #520: no map in the app, so the player says whether a Melee Attack reaches; asked again for every pair
  const closeUp = !usesRange(activeKind);
  const inReach = reach.of === pair ? reach.ok : true;

  // Player weapon kinds: the catalog skill, else Melee Weapon for melee, else the player's choice (null = must choose)
  const resolvedWeaponSkill = usesBody || (!isPlayerAttacker && !npcWeapon) ? null : weaponAttackSkill(activeKind, weaponSkillFact);
  // #662: the catalog lists the weapon without damage dice, so it cannot attack and nothing is asked for it
  const noDamage = isPlayerAttacker && !usesBody && weaponFacts?.damage_missing === true;
  const needsSkillChoice = !noDamage && activeKind === 'ranged'
    && resolvedWeaponSkill === null && (hasWeapon || !isPlayerAttacker);
  const weaponSkill = resolvedWeaponSkill ?? chosenSkill;
  const weaponOf = `${attacker?.id ?? ''}/${activeKind}/${invWeapon?.inventory_id ?? legacyWeapon?.name ?? npcWeapon?.name ?? ''}`;
  const modes = activeKind === 'ranged' && !noDamage ? fireModes(weaponFacts) : (['single'] as const);
  const mode = modes.find((m) => fire.of === weaponOf && m === fire.mode) ?? modes[0];
  const burst = mode === 'autofire';
  const shells = mode === 'shell';
  const suppress = mode === 'suppressive'; // #523
  const fixedRange = shells || suppress; // everybody in front, whatever the range table says
  const rolledSkill = burst || suppress ? AUTOFIRE_SKILL : weaponSkill;
  const skillName =
    activeKind === 'brawling' ? 'Brawling'
      : activeKind === 'martial_arts' ? 'Martial Arts'
        : activeKind === 'thrown' ? 'Athletics' : activeKind === 'melee' ? 'Melee Weapon' : rolledSkill;
  // Shown only: the server reads the attacker's STAT and skill itself (a missing STAT is refused, never defaulted)
  const level = attackSkillLevel(activeKind, rolledSkill || undefined, attackerSkills);
  const chip = chipFor(activeKind, rolledSkill || undefined, level);
  const attackBonuses = isPlayerAttacker ? own?.attackBonuses ?? [] : [];
  // #519: the DV of a shot is an entry of the range table, by the weapon's own type and the range the player chooses
  const ranged = usesRange(activeKind) && !noDamage && !fixedRange;
  // #497: a throw has its own entry of the table, as far as somebody can throw
  const thrown = activeKind === 'thrown';
  const rangeMode = burst ? 'autofire' : 'single';
  const rows = useMemo(
    () => (thrown ? [throwRow(rangeTables)].filter((r) => r !== undefined) : rangeTables.filter((r) => r.mode === rangeMode)), [thrown, rangeTables, rangeMode],
  );
  const weaponName = isPlayerAttacker ? legacyWeapon?.catalogName : npcWeapon?.name;
  const rangeOf = `${pair}/${thrown}/${mode}/${invWeapon?.inventory_id ?? legacyWeapon?.name ?? npcWeapon?.name ?? ''}`;
  const rangeChoice = range.of === rangeOf ? range.choice : NO_RANGE;
  const shot = rangeView(rows, thrown ? rows.map((r) => r.weapon) : isPlayerAttacker ? ownFacts?.range_names ?? [] : npcWeapon?.rangeNames ?? [], rangeChoice, burst ? [] : attackBonuses, rangeMode);
  // #524: a grenade or rocket is aimed at a place and hurts everybody around it
  const blast = (thrown && (grenade || npcWeapon?.grenade === true)) || (shot.row !== undefined && isAreaWeapon(activeKind, shot.row.weapon));
  const wide = fixedRange || blast; // names everybody in an area instead of one target
  // #521: an area attack is never aimed (FAQ), and a drone has no legs or hands
  const areas = burst || wide ? (['body'] as const) : target && target.defense_spot !== null ? (['body', 'head'] as const) : ATTACK_AREAS;
  const location: AttackArea = areas.find((a) => a === aimedAt) ?? 'body';
  const held = heldItems(target, status);
  const heldItem = held.find((i) => i.value === heldChoice) ?? held[0];
  const distance = ranged && shot.band ? rangeDistance(shot, rangeChoice) : undefined;
  const bonusLine = burst || fixedRange ? '' : attackBonusLine(attackBonuses, {
    kind: activeKind, aimed: isAimed(location),
    distance: shot.asksExact && rangeChoice.exact.trim() === '' ? undefined : distance?.ok ? distance.distance : 0,
  });
  const action = attacker ? actionLine(attacker, encounter?.round ?? null, { kind: activeKind, rof: burst || suppress ? 1 : weaponFacts?.rof, aimed: isAimed(location) }) : { text: '', blocked: false };
  const statName = attackStatName(activeKind);
  // #470/#649: the STAT as the server will use it (worst armor penalty applied)
  const npcBaseStat = attacker?.stats[statName];
  const statValue = isPlayerAttacker && status?.effective_stats
    ? status.effective_stats[statName] ?? undefined
    : npcBaseStat !== undefined && attacker ? effectiveStat(statName, npcBaseStat, { armorPenalty: attacker.armor_penalty, timed: attacker.timed_penalties }) : undefined;
  // Not in the catalog and no stored damage: the player types it
  const rowDamageMissing = weaponFacts !== undefined && weaponFacts.damage === undefined && !noDamage;
  const damage = usesBody ? bodyDice ?? '' : isPlayerAttacker || npcWeapon
    ? weaponFacts?.damage ?? (rowDamageMissing ? damageText.trim() : '')
    : damageText.trim();
  const dice = ({ count, sides }: { count: number; sides: number }) => `${count}d${sides}`;
  const shownDamage = burst ? dice(AUTOFIRE_DICE) : shells ? dice(SHELL.dice) : damage;
  const attackLabel = npcWeapon && !usesBody ? npcWeapon.name : isPlayerAttacker && !usesBody ? invWeapon?.name ?? legacyWeapon?.name ?? '—' : ATTACK_KIND_LABELS[activeKind];
  // #582, #583: a drone or a fixed weapon attacks with its own weapons only
  const drone = defenses.find((d) => d.combatant_id === attacker?.id && d.weapons !== undefined);
  const dodges = (c: CombatantView) => !isUnseen(encounter, c.id) && targetDodges(c, live, defenses); // #528: nobody dodges what they do not sense
  const surprised = !wide && isUnseen(encounter, target?.id);
  const canDodge = usesRange(activeKind) && target !== undefined && dodges(target);
  const avoids = avoid?.of === target?.id ? avoid?.how : undefined; // the target also changes by itself
  const dodge = canDodge && avoids === 'dodge';
  const shield = !wide && !surprised && !target?.unconscious && shieldUp(target?.shield) ? target.shield : null;
  const cannotShield = shield && attacker ? shieldProblem(shield, { kind: activeKind, head: location === 'head', attackerId: attacker.id }) : null; // #526
  const interpose = shield !== null && cannotShield === null && avoids === 'shield';
  // Core PDF p.175: whoever has the REF can dodge a shell too, once it hits
  const areaPick = area.of === weaponOf ? area.pick : NOBODY;
  const inArea = (blast ? live : suppress ? targets.filter((c) => c.defense_spot === null && !c.unconscious && !shieldUp(c.shield)) : targets).map((c) => (isUnseen(encounter, c.id) ? { ...c, shield: null } : c)); // a blast can catch whoever threw it
  const canLeave = suppress ? () => false : dodges; // nobody dodges Suppressive Fire
  const ambushed = encounter ? ambushStops(encounter, attacker?.id, blast ? null : wide ? [...areaPick.hit] : target ? [target.id] : null) : ''; // #528
  const inFront = areaTargets(areaPick, inArea, canLeave);
  const nobody = wide ? !blast && inFront.length === 0 : !target; // a blast can go off where nobody stands
  const blastProblem = blast ? (encounter?.blast ? FIRE_ERRORS.BLAST_WAITS : coverProblem(areaPick, inArea)) : '';
  const missingWeapon = isPlayerAttacker && !usesBody && !hasWeapon;
  // An NPC's own weapon of this kind; a grenade is none of them (#524)
  const npcOwn = isPlayerAttacker || npcWeapon?.grenade ? null : npcWeaponFor(attacker, activeKind);
  // One jam path for both attackers: the player's inventory row or the NPC's weapon of this kind (#649)
  const jammed = isPlayerAttacker ? !usesBody && invWeapon?.jammed === true : npcOwn?.jammed === true;
  // #521: on the ground: the NPC's weapon of this kind, or what the player lost hold of or threw
  const npcDropped = npcOwn?.dropped === true;
  // #526: what somebody took out of the hand comes back with a Grab, or like anything on the ground once they no longer hold it
  const takenBy = (id: string | undefined) => live.find((c) => c.id === id && !c.unconscious);
  const onTheGround = isPlayerAttacker && status?.inventory_character_id ? (status.weapons ?? []).filter((w) => w.dropped) : [];
  const empty = isPlayerAttacker && !usesBody && invWeapon?.empty === true; // #553
  // #522: a bow draws an arrow for every shot
  const arrows = isPlayerAttacker && activeKind === 'ranged' ? invWeapon?.arrows : undefined;
  const arrow = arrows?.find((a) => a.name === arrowChoice) ?? arrows?.[0];
  // #520; #526: an NPC in a Grapple has one hand for a weapon the catalog knows
  const npcHands = !isPlayerAttacker && !usesBody && attacker?.grapple && npcWeapon && !npcWeapon.grenade && !canHold(npcWeapon.facts, 1, attacker.stats.BODY ?? null) ? GRAPPLE_ERRORS.TWO_HANDED : undefined;
  const handsProblem = isPlayerAttacker && !usesBody ? invWeapon?.hands_problem : npcHands;
  const helpless = target?.unconscious === true || defenses.some((d) => d.combatant_id === target?.id && (d.kind === 'emplaced' || (d.controller === 'nobody' && target?.stats?.DEX === undefined))); // a Melee Attack lands
  const magazineProblem = burst || suppress ? burstProblem(invWeapon) : ''; // #271
  const stopped = ambushed !== '' || attacker?.unconscious === true || magazineProblem !== '' || blastProblem !== '' || missingWeapon || jammed || npcDropped || (location === 'held_item' && !heldItem) || empty || arrows?.length === 0 || noDamage || handsProblem !== undefined || (usesBody && bodyDice === null) || (closeUp && !inReach);
  const derivedLine = !isPlayerAttacker
    ? attacker ? npcAttackLine(attacker, activeKind) : ''
    : status ? effectiveStatLine(status, character.stats ?? {}) : '';

  if (!encounter) {
    return (
      <Card>
        <CardContent className="p-4 space-y-3">
          <h3 className="font-semibold">Attack</h3>
          <p className="text-sm text-muted-foreground">Start a combat (New Combat) to attack.</p>
        </CardContent>
      </Card>
    );
  }

  const attackerField = (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground" id="attack-attacker-label">Attacker</label>
      <Select value={attacker?.id ?? ''} onValueChange={(v) => { setAttackerId(v); setTargetId(''); setKind(''); setChosenSkill(''); setAvoid(null); }}>
        <SelectTrigger aria-labelledby="attack-attacker-label">
          <SelectValue placeholder="Choose the attacker" />
        </SelectTrigger>
        <SelectContent>
          {live.map((c) => (
            <SelectItem key={c.id} value={c.id}>{c.name}{c.kind === 'player' ? ' (you)' : ''}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
  if (drone && attacker) {
    return (
      <DefenseAttack
        key={attacker.id} campaignId={campaignId} drone={drone} attacker={attacker} targets={targets} attackerField={attackerField}
        setLastResult={setLastResult} onAttacked={onAttacked}
      />
    );
  }

  // #470: clearing a jam is an Action with no check (Core Rulebook PDF p.343)
  const handleClearJam = async () => {
    if (!attacker || !jammed) return;
    setError(null);
    setLoading(true);
    try {
      if (invWeapon) {
        await apiClient.post<ClearJamResult>('/api/game/clear-jam', { campaign_id: campaignId, inventory_id: invWeapon.inventory_id });
        await onAttacked();
      } else {
        const which = npcWeaponKind(activeKind);
        if (which !== null) await clearNpcJam(campaignId, attacker.id, which);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Clear jam failed');
    } finally {
      setLoading(false);
    }
  };

  const pickUp = async (inventoryId?: string) => {
    const characterId = status?.inventory_character_id;
    const which = npcWeaponKind(activeKind);
    setError(null);
    setLoading(true);
    try {
      if (inventoryId !== undefined && characterId) await setEquipped(characterId, inventoryId, true);
      else if (attacker && which !== null) await pickUpNpcWeapon(campaignId, attacker.id, which);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Picking it up failed');
    } finally {
      await onAttacked().catch(() => undefined);
      setLoading(false);
    }
  };

  // #271: one attack at everybody in front of the shotgun; #523: Suppressive Fire; #524: a blast
  const fireWide = async (modifiers: RequestTerm[], spend: number, distance: number | undefined): Promise<void> => {
    if (!attacker) return;
    const result = await apiClient.post<AreaAttackResult | SuppressionResult>('/api/game/area-attack', blast ? blastBody({
      campaignId, encounterId: encounter.id, attackerId: attacker.id, kind: activeKind, damage, distance, modifiers, luck: spend,
      weaponSkill: activeKind === 'ranged' ? weaponSkill : undefined, weaponType: ranged && !shot.known ? rangeChoice.type : undefined,
      weaponName: npcWeapon?.grenade ? undefined : weaponName, weaponInventoryId: invWeapon?.inventory_id,
    }, inFront) : {
      campaign_id: campaignId, encounter_id: encounter.id, attacker_id: attacker.id, mode, targets: suppress ? inFront.map(({ id }) => ({ id })) : inFront,
      ...(invWeapon ? { weapon_inventory_id: invWeapon.inventory_id } : { weapon_name: weaponName }),
      ...(modifiers.length > 0 ? { modifiers } : {}), ...(spend > 0 ? { luck_spent: spend } : {}),
    });
    setLocalResult(result);
    setPicker(EMPTY_PICKER);
    setArea({ of: '', pick: NOBODY });
    setLastResult(result, 'suppression' in result ? suppressionLogText(attacker.name, attackLabel, result) : areaLogText(attacker.name, attackLabel, result), campaignId);
    await onAttacked();
    if ('thrown' in result) setKind(''); // the next weapon in the list is not thrown unless somebody says so
    if (result.ammo) await refreshInventoryOf(status?.inventory_character_id);
  };

  const handleAttack = async () => {
    if (!attacker || stopped || nobody) return;
    if (needsSkillChoice && chosenSkill === '') return;
    const far = ranged ? rangeDistance(shot, rangeChoice) : undefined;
    if (far && !far.ok) {
      setError(far.error);
      return;
    }
    if (!fixedRange && !/^\d{1,2}d\d{1,2}$/.test(damage)) {
      setError('Damage must be dice such as 2d6');
      return;
    }
    // #468: the attacker's named terms (the server adds Aimed Shot itself and resolves condition values)
    const built = buildRequestTerms(picker.selected, picker.manual);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    const spend = isPlayerAttacker ? luckToSpend(luck, pool) : 0;
    setError(null);
    setLoading(true);
    try {
      if (wide) {
        await fireWide(built.terms, spend, far?.distance);
        return;
      }
      if (!target) return;
      const result = await apiClient.post<CombatResult>('/api/game/attack', attackBody({
        campaignId, encounterId: encounter.id, attackerId: attacker.id, targetId: target.id, kind: activeKind, damage,
        location, heldItem: heldItem?.value, weaponSkill: activeKind === 'ranged' ? weaponSkill : undefined, dodge, interpose,
        cyberarm: npcArm, distance: far?.distance, weaponType: ranged && !shot.known ? rangeChoice.type : undefined, weaponName,
        modifiers: built.terms, luck: spend, weaponInventoryId: isPlayerAttacker && !usesBody ? invWeapon?.inventory_id : undefined,
        arrowId: arrow?.item_id, autofire: burst,
      }));
      setLocalResult(result);
      setPicker(EMPTY_PICKER); // conditions and the aim belong to one roll
      setLocation('body');
      if (result.thrown) setKind(''); // #497: the next weapon in the list is not thrown unless somebody says so
      const atk = result.attack;
      const defense = defenseLogText(result);
      const resisted = resistText(result);
      const ammo = ammoText(result);
      const table = rangeText(result);
      setLastResult(
        result,
        `${attacker.name.slice(0, 100)} → ${target.name.slice(0, 100)} with ${attackLabel}${result.damage_dice ? ` (${result.damage_dice})` : ''}${aimText(location)}: ${atk.hit ? 'HIT' : 'MISS'} (${poolBreakdown(atk, atk.rollResult)} vs ${atk.dv})${table ? `; ${table}` : ''}${defense ? `; ${defense}` : ''}${result.shield ? `; ${shieldText(result.shield)}` : ''}${result.human_shield ? `; ${humanShieldText(result.human_shield)}` : ''}${result.autofire ? `; ${burstText(result)}` : ''}${resisted ? `; ${resisted}` : ''}${ammo ? `; ${ammo}` : ''}${aimedText(result) ? `; ${aimedText(result)}` : ''}${result.death_save_failed ? '; the Death Save fails at once' : ''}${result.weapon_jammed ? ' [WEAPON JAMMED]' : ''}`,
        campaignId,
      );
      await onAttacked();
      if (result.ammo || result.thrown || result.dropped) await refreshInventoryOf(status?.inventory_character_id); // the round is gone, or something left the hand
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attack failed');
      // A refusal (e.g. a jam or an unequip elsewhere) may mean the weapon list changed
      await onAttacked().catch(() => undefined);
    } finally {
      setLoading(false);
      if (spend > 0) {
        setLuck(0);
        luckChanged(campaignId);
      }
    }
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <h3 className="font-semibold">Attack</h3>
        {isPlayerAttacker && weaponOptions.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No equipped weapons: unarmed attacks only. Equip a weapon on the character sheet for weapon attacks.
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          {attackerField}
          {!wide && <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="attack-target-label">Target</label>
            <Select value={target?.id ?? ''} onValueChange={(v) => { setTargetId(v); setAvoid(null); }}>
              <SelectTrigger aria-labelledby="attack-target-label">
                <SelectValue placeholder="No target" />
              </SelectTrigger>
              <SelectContent>
                {targets.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.name}{c.kind === 'player' ? ' (you)' : ''}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>}
          {isPlayerAttacker && weaponOptions.length > 0 && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" id="attack-weapon-label">Weapon</label>
              <Select value={selectedKey} onValueChange={(v) => { setSelectedWeapon(v); setKind(''); setChosenSkill(''); }}>
                <SelectTrigger aria-labelledby="attack-weapon-label">
                  <SelectValue placeholder="Select weapon" />
                </SelectTrigger>
                <SelectContent>
                  {weaponOptions.map((o) => (
                    <SelectItem key={o.key} value={o.key}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="attack-kind-label">Attack type</label>
            <Select value={activeKind} onValueChange={(v) => setKind(v as AttackKind)}>
              <SelectTrigger aria-labelledby="attack-kind-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kindOptions.map((k) => (
                  <SelectItem key={k} value={k}>{ATTACK_KIND_LABELS[k]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {npcChoices.length > 0 && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" id="attack-npc-weapon-label">Weapon</label>
              <Select value={npcWeapon?.name ?? OTHER_WEAPON} onValueChange={(v) => { setNpcWeapons(new Map(npcWeapons).set(npcKey, v)); setChosenSkill(''); }}>
                <SelectTrigger aria-labelledby="attack-npc-weapon-label">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={OTHER_WEAPON}>Other (type it in)</SelectItem>
                  {npcChoices.map((w) => (
                    <SelectItem key={w.name} value={w.name}>{w.name} ({w.facts.damage})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {modes.length > 1 && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" id="attack-fire-label">Fire mode</label>
              <Select value={mode} onValueChange={(v) => setFire({ of: weaponOf, mode: v as FireMode })}>
                <SelectTrigger aria-labelledby="attack-fire-label"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {modes.map((m) => <SelectItem key={m} value={m}>{FIRE_LABELS[m]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">Skill (auto)</label>
            <div className="h-9 flex items-center text-sm font-mono px-3 rounded border border-border bg-surface/50">
              {statName} {statValue ?? '—'} + {skillName || '—'} lv {level}{chip ? ` + ${chip.value} (Skill Chip)` : ''}
            </div>
          </div>
          {needsSkillChoice && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" id="attack-skill-label">Weapon skill</label>
              <Select value={chosenSkill} onValueChange={setChosenSkill}>
                <SelectTrigger aria-labelledby="attack-skill-label" aria-required="true">
                  <SelectValue placeholder="Choose a skill" />
                </SelectTrigger>
                <SelectContent>
                  {RANGED_WEAPON_SKILLS.map((name) => (
                    <SelectItem key={name} value={name}>{name} ({attackSkillLevel('ranged', name, attackerSkills)})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {usesBody && (
            <div className="space-y-1">
              <span className="text-xs text-muted-foreground">Damage (from BODY{activeKind === 'brawling' ? ', at least 2d6 with a Cyberarm' : ''})</span>
              <div className="h-9 flex items-center text-sm font-mono px-3 rounded border border-border bg-surface/50">{bodyDice ?? '—'}</div>
            </div>
          )}
          {!usesBody && ((!isPlayerAttacker && !npcWeapon) || rowDamageMissing) && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" htmlFor="attack-damage">Weapon damage</label>
              <Input
                id="attack-damage"
                value={damageText}
                onChange={(e) => setDamageText(e.target.value)}
                maxLength={5}
                placeholder="2d6"
              />
            </div>
          )}
          {ranged && rows.length > 0 && (
            <RangePicker rows={rows} view={shot} choice={rangeChoice} onChange={(choice) => setRange({ of: rangeOf, choice })} />
          )}
          {!wide && <div className="space-y-1">
            <label className="text-xs text-muted-foreground" id="attack-location-label">Location</label>
            <Select value={location} onValueChange={(v) => setLocation(v as AttackArea)}>
              <SelectTrigger aria-labelledby="attack-location-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {areas.map((a) => <SelectItem key={a} value={a}>{AREA_LABELS[a]}{isAimed(a) ? ' (Aimed Shot, -8)' : ''}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>}
          {location === 'held_item' && heldItem && (
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" id="attack-held-label">Item</label>
              <Select value={heldItem.value} onValueChange={setHeldChoice}>
                <SelectTrigger aria-labelledby="attack-held-label"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {held.map((i) => <SelectItem key={i.value} value={i.value}>{i.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        {wide && (
          <AreaTargets
            cover={blast} shield={!suppress}
            label={blast ? `In the blast: within the ${BLAST_AREA} by ${BLAST_AREA} m/yds around the aimed-at square` : suppress ? SUPPRESSION_LABEL : `In front, within ${SHELL.range} m/yds and in sight (DV ${SHELL.dv})`} targets={inArea} canDodge={canLeave} value={areaPick}
            note={suppress ? willNote : undefined}
            onChange={(pick) => setArea({ of: weaponOf, pick })}
          />
        )}
        {suppress && targets.some((c) => shieldUp(c.shield)) && <p className="text-xs text-muted-foreground" role="status">{SHIELD_ERRORS.BEHIND}.</p>}
        {ranged && rows.length === 0 && (
          <CatalogNotice availability={catalogAvailability(catalogStatus, catalogVersion, rows)} label="range table" />
        )}
        {action.text && <p className={`text-xs ${action.blocked ? 'text-warning' : 'text-muted-foreground'}`} role="status">{action.text}</p>}
        {bonusLine && <p className="text-xs text-muted-foreground" role="status">{bonusLine}</p>}
        {isPlayerAttacker && attacker?.grapple && <p className="text-xs text-muted-foreground" role="status">In a Grapple: {GRAPPLE_PENALTY} to the attack.</p>}
        {attacker?.unconscious && <p className="text-xs text-warning" role="status">{GRAPPLE_ERRORS.UNCONSCIOUS}: no Action.</p>}
        {!isPlayerAttacker && attacker?.grapple && !usesBody && !npcWeapon && <p className="text-xs text-muted-foreground" role="status">The app does not know whether this weapon needs two hands. Nobody in a Grapple can use one that does.</p>}
        {derivedLine && <p className="text-xs text-muted-foreground" role="status">{derivedLine}</p>}
        {ambushed && <p className="text-xs text-warning" role="status">{ambushed}.</p>}
        {!ambushed && surprised && <p className="text-xs text-muted-foreground" role="status">{target?.name} does not sense this attack: no dodge, no shield{closeUp ? ', and a Melee Attack lands' : ''}. At 0 HP from a silent weapon their Death Save fails at once{!isPlayerAttacker && activeKind === 'ranged' && !npcWeapon ? '; a typed ranged weapon counts as silent only with Archery' : ''}.</p>}
        <div className="text-xs">
          <ModifierPicker state={picker} onChange={setPicker} />
        </div>
        {isPlayerAttacker && <LuckSpinner pool={pool} points={luck} onChange={setLuck} disabled={loading} />}

        {canDodge && !wide && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={dodge} onCheckedChange={(v) => setAvoid(v === true ? { of: target?.id, how: 'dodge' } : null)} />
            The target dodges (DEX + Evasion + 1d10 replaces the DV of the range table)
          </label>
        )}
        {shield && (
          <InTheWay
            shield={shield} problem={cannotShield} checked={interpose} onChange={(on) => setAvoid(on ? { of: target?.id, how: 'shield' } : null)}
            nameOf={(id) => encounter.combatants.find((c) => c.id === id)?.name}
          />
        )}
        {closeUp && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={inReach} onCheckedChange={(v) => setReach({ of: pair, ok: v === true })} />
            The target is within reach (2 m/yds)
          </label>
        )}
        {closeUp && !inReach && <p className="text-xs text-warning" role="status">{CLOSE_ERRORS.OUT_OF_REACH}.</p>}
        {activeKind === 'brawling' && !isPlayerAttacker && attacker && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={npcArm}
              onCheckedChange={(v) => setNpcArms((arms) => new Set(v === true ? [...arms, attacker.id] : [...arms].filter((id) => id !== attacker.id)))}
            />
            {attacker.name} has a Cyberarm
          </label>
        )}
        {usesBody && bodyDice === null && attacker && <p className="text-xs text-warning" role="status">The damage of this attack needs the attacker&apos;s BODY.</p>}
        {handsProblem && <p className="text-xs text-warning" role="status">{handsProblem}.</p>}
        {isPlayerAttacker && needsSkillChoice && (
          <p className="text-xs text-warning" role="status">{weaponSkillNotice(legacyWeapon?.listed === true)}</p>
        )}
        {isAimed(location) && <p className="text-xs text-muted-foreground">Aimed Shot: -8 to hit, a whole Action. {aimEffect(location, target)}</p>}
        {burst && <p className="text-xs text-muted-foreground">{FIRE_ERRORS.AIMED}. A hit does 2d6, times how far it beats the DV (at most x{weaponFacts?.autofire}).</p>}
        {shells && <p className="text-xs text-muted-foreground">A shell cannot be aimed. One roll; everybody it hits takes the same damage on the body.</p>}
        {suppress && <p className="text-xs text-muted-foreground">REF + Autofire against the WILL + Concentration of each of them. Nobody is hurt; whoever loses has to get to cover.</p>}
        {magazineProblem && <p className="text-xs text-warning" role="status">{magazineProblem}.</p>}
        {blast && <p className="text-xs text-muted-foreground">Aimed at a place, never at a person. One roll of the damage for everybody in it, on the body; cover holds unless the damage destroys it. A miss still goes off, where the GM says.</p>}
        {blastProblem && <p className="text-xs text-warning" role="status">{blastProblem}.</p>}
        {location === 'held_item' && !heldItem && <p className="text-xs text-warning" role="status">The target holds nothing to aim at.</p>}
        {!usesRange(activeKind) && !interpose && !surprised && !helpless && (
          <p className="text-xs text-muted-foreground">The target defends with DEX + Evasion + 1d10; ties go to the defender.</p>
        )}
        {(activeKind === 'melee' || activeKind === 'martial_arts') && (
          <p className="text-xs text-muted-foreground">Melee Weapon and Martial Arts attacks ignore half the target&apos;s SP (rounded up).</p>
        )}

        {error && <p className="text-danger text-sm" role="alert">{error}</p>}

        {noDamage && (
          <p className="text-warning text-sm" role="status">This weapon has no damage dice in the catalog, so it cannot attack.</p>
        )}

        {isPlayerAttacker && activeKind === 'ranged' && invWeapon?.rounds && status?.inventory_character_id && (
          <MagazineLine
            key={invWeapon.inventory_id} characterId={status.inventory_character_id} weaponId={invWeapon.inventory_id} disabled={gmControlled || loading}
            rounds={invWeapon.rounds} loaded={invWeapon.loaded} loads={invWeapon.loads}
          />
        )}
        {isPlayerAttacker && activeKind === 'ranged' && invWeapon?.untracked && (
          <p className="text-xs text-muted-foreground" role="status">The app does not track the ammunition of this weapon: count its shots with the GM.</p>
        )}
        {arrows && (arrow ? (
          <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            Arrow
            <select className="bg-transparent border border-border py-1 pl-2 pr-8 text-xs" value={arrow.name} onChange={(e) => setArrowChoice(e.target.value)}>
              {arrows.map((a) => <option key={a.name} value={a.name}>{a.name} ({a.rounds})</option>)}
            </select>
            No Reload needed.
          </label>
        ) : <p className="text-xs text-warning" role="status">You have no arrow to shoot.</p>)}
        {empty && !invWeapon?.rounds && invWeapon && status?.inventory_character_id && (
          <LoadGun
            key={invWeapon.inventory_id} disabled={gmControlled} campaignId={campaignId} characterId={status.inventory_character_id} gun={invWeapon}
            onLoaded={async () => { await onAttacked(); await refreshInventoryOf(status.inventory_character_id); }}
          />
        )}
        {jammed && (
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-warning" role="status">Weapon jammed: clearing it takes an Action.</span>
            <Button variant="outline" size="sm" onClick={handleClearJam} disabled={loading || gmControlled}>Clear Jam (Action)</Button>
          </div>
        )}

        {npcDropped && (
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-warning" role="status">{takenBy(npcOwn?.taken_by) ? `${takenBy(npcOwn?.taken_by)!.name} took the weapon: it takes a Grab to get it back.` : 'The weapon is on the ground.'}</span>
            {!takenBy(npcOwn?.taken_by) && <Button variant="outline" size="sm" onClick={() => void pickUp()} disabled={loading}>Pick it up (Action)</Button>}
          </div>
        )}
        {onTheGround.map((w) => (
          <div key={w.inventory_id} className="flex items-center justify-between gap-2 text-sm">
            <span className="text-warning" role="status">{takenBy(w.taken_by) ? `${takenBy(w.taken_by)!.name} took ${w.name}: it takes a Grab to get it back.` : `${w.name} is on the ground.`}</span>
            {!takenBy(w.taken_by) && <Button variant="outline" size="sm" onClick={() => void pickUp(w.inventory_id)} disabled={loading || gmControlled}>Pick it up (Action)</Button>}
          </div>
        ))}

        <Button onClick={handleAttack} disabled={loading || gmControlled || !attacker || nobody || stopped || action.blocked || (ranged && !shot.band) || (needsSkillChoice && chosenSkill === '')} className="w-full">
          {loading ? 'Rolling…' : suppress ? 'Suppressive Fire' : `Attack (${shownDamage || '—'})`}
        </Button>

        {lastResult && ('suppression' in lastResult ? <SuppressionOutcome campaignId={campaignId} result={lastResult} /> : 'area' in lastResult ? <AreaAttackOutcome result={lastResult} /> : <AttackOutcome result={lastResult} />)}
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
  setLastResult: (result: CombatActionResult, logEntry: string, campaignId: string) => void;
  /** Reads the combat status and the encounter again. */
  refreshFight: (campaignId: string) => Promise<void>;
}

export function SupportActionsPanel({ campaignId, characterName, status, setLastResult, refreshFight }: SupportActionsPanelProps) {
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
  const [restLoading, setRestLoading] = useState(false);
  const [restError, setRestError] = useState<string | null>(null);
  const [restResult, setRestResult] = useState<RestResult | null>(null);

  const [stabSkill, setStabSkill] = useState<StabilizeSkill>('First Aid');
  const [stabLevel, setStabLevel] = useState('');
  const [stabTech, setStabTech] = useState('');
  const [stabLoading, setStabLoading] = useState(false);
  const [stabError, setStabError] = useState<string | null>(null);
  const [stabResult, setStabResult] = useState<StabilizeResult | null>(null);

  const [dsLoading, setDsLoading] = useState(false);
  const [dsResult, setDsResult] = useState<DeathSaveResult | null>(null);
  const [dsError, setDsError] = useState<string | null>(null);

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
      if (tech !== null) body.actor_tech = tech;
      if (treatCybertech) body.cybertech = true;
      const part = replacementBody(injury.name, treatKind, treatCybertech, replacement);
      if (part) body.replacement = part;
      const result = await apiClient.post<TreatInjuryResult>('/api/game/treat-injury', body);
      setTreatResult(result);
      setLastResult(
        result,
        `${KIND_LABELS[result.kind]} "${injury.name}" (${injury.body_part}) with ${result.skill_used}: ${result.success ? 'SUCCESS' : 'FAILED'} (roll ${result.roll} vs DV ${result.dv})${replacedText(result.injury)}`,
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
      const result = await apiClient.post<RestResult>('/api/game/rest', { campaign_id: campaignId, pushed: restPushed });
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
    const level = parseIntIn(stabLevel, 0, 10);
    if (level === null) { setStabError(`${stabSkill} level must be 0–10`); return; }
    const tech = stabTech.trim() === '' ? null : parseIntIn(stabTech, 1, 10);
    if (stabTech.trim() !== '' && tech === null) { setStabError('TECH must be 1–10'); return; }
    setStabError(null);
    setStabLoading(true);
    try {
      const body: Record<string, unknown> = { campaign_id: campaignId, skill: stabSkill, skill_level: level };
      if (tech !== null) body.actor_tech = tech;
      const result = await apiClient.post<StabilizeResult>('/api/game/stabilize', body);
      setStabResult(result);
      setLastResult(
        result,
        `Stabilize (${stabSkill}): ${result.success ? 'SUCCESS' : 'FAILED'} (roll ${result.roll} vs DV ${result.dv})${result.unconscious ? `; HP ${result.hp_before} → ${result.hp_after}, unconscious for 1 minute` : ''}`,
        campaignId,
      );
      await refreshFight(campaignId);
    } catch (err) {
      setStabError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setStabLoading(false);
    }
  };

  const handleDeathSave = async () => {
    setDsError(null);
    setDsResult(null);
    setDsLoading(true);
    try {
      const result = await apiClient.post<DeathSaveResult>('/api/game/death-save', {
        campaign_id: campaignId,
      });
      setDsResult(result);
      setLastResult(
        result,
        `Death Save: rolled ${result.roll}, must roll under ${result.target} — ${result.survived ? 'SURVIVED' : 'FAILED'}`,
        campaignId,
      );
      await refreshFight(campaignId);
    } catch (err) {
      setDsError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setDsLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* Death Save — TIER 1: explicit null guard before comparison */}
      {status && status.hp.current <= 0 && (
        <Card className="border-danger/50">
          <CardContent className="p-4 space-y-2">
            <h3 className="text-danger font-semibold">DEATH SAVE REQUIRED</h3>
            <p className="text-sm text-muted-foreground">
              Penalty: +{status.death_save_penalty} to roll. A successful Stabilize (DV15) brings you to 1 HP.
            </p>
            <Button variant="destructive" onClick={handleDeathSave} disabled={dsLoading}>
              {dsLoading ? 'Rolling…' : 'Roll Death Save'}
            </Button>
            {dsError && <p className="text-danger text-sm" role="alert">{dsError}</p>}
            {dsResult && (
              <p className={`text-sm ${dsResult.survived ? 'text-neon-green' : 'text-danger'}`} aria-live="polite">
                Rolled {dsResult.roll}, must roll under {dsResult.target} —{' '}
                {dsResult.survived ? 'SURVIVED' : 'FAILED'}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {/* Shields (Core Rulebook p.723: equipping or dropping a shield takes an Action; Drop keeps the item) */}
      {inventoryCharacterId && shields.length > 0 && (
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
                        <ReplacementPicker injuryName={injury.name} value={replacement} onChange={setReplacement} />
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
                    {status ? woundLabel(status.hp.current, status.hp.max) : ''}: TECH + {stabSkill} + 1d10 must beat DV{stabDv}.
                    You can stabilize yourself.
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
                      placeholder="Skill level (0-10)"
                      aria-label="Stabilization skill level"
                    />
                    <Input
                      value={stabTech}
                      onChange={(e) => setStabTech(e.target.value)}
                      placeholder="TECH (blank = yours)"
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

            <TabsContent value="rest" className="space-y-2">
              <p className="text-xs text-muted-foreground">
                End of day: Quick Fixes wear off. If stabilized, heal BODY HP (x2 with Enhanced Antibodies).
              </p>
              <div className="flex items-center gap-2">
                <Checkbox id="rest-pushed" checked={restPushed} onCheckedChange={(v) => setRestPushed(v === true)} />
                <label htmlFor="rest-pushed" className="text-sm">Pushed it today (strenuous activity: no healing, wounds reopen)</label>
              </div>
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
                </div>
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
  campaignId: string | null;
  character: CyberpunkCharacter | null;
  encounter: EncounterView | null;
  rollInitiative: (campaignId: string, modifiers?: RequestTerm[], luck?: number) => Promise<void>;
  addNpc: (campaignId: string, input: NewNpcInput) => Promise<boolean>;
  removeNpc: (campaignId: string, id: string) => Promise<void>;
  damageNpc: (campaignId: string, id: string, hit: NpcDamageInput) => Promise<CombatResult>;
  healNpc: (campaignId: string, id: string, amount: number) => Promise<void>;
  patchCombatant: (campaignId: string, id: string, patch: CombatantPatch) => Promise<void>;
  addLogEntry: (entry: string, campaignId?: string) => void;
  nextTurn: (campaignId: string) => Promise<void>;
  startCombat: (campaignId: string) => Promise<void>;
  endCombat: (campaignId: string) => Promise<void>;
}

const EMPTY_NPC_DIALOG: NpcDialogFields = {
  name: '', hp: '', headSp: '0', bodySp: '0', ref: '', dex: '', body: '', evasion: '', will: '', move: '', concentration: '', autofire: '',
  weaponSkill: '', weaponSkillLevel: '', armorPenalty: '', rangedQuality: '', meleeQuality: '', shieldHp: '',
};

const NPC_DIALOG_NUMBER_FIELDS: ReadonlyArray<{ key: keyof NpcDialogFields; label: string; placeholder: string }> = [
  { key: 'hp', label: `Max HP (${COMBATANT_LIMITS.hpMax[0]}–${COMBATANT_LIMITS.hpMax[1]})`, placeholder: '20' },
  { key: 'headSp', label: `Head SP (${COMBATANT_LIMITS.sp[0]}–${COMBATANT_LIMITS.sp[1]})`, placeholder: '0' },
  { key: 'bodySp', label: `Body SP (${COMBATANT_LIMITS.sp[0]}–${COMBATANT_LIMITS.sp[1]})`, placeholder: '11' },
  { key: 'ref', label: 'REF (1–20, needed for Initiative)', placeholder: '6' },
  { key: 'dex', label: 'DEX (1–20, blank = unknown)', placeholder: '6' },
  { key: 'body', label: 'BODY (1–20, blank = unknown)', placeholder: '6' },
  { key: 'evasion', label: 'Evasion (0–10, blank = none)', placeholder: '4' },
  { key: 'will', label: 'WILL (1–20, blank = unknown)', placeholder: '4' },
  { key: 'move', label: 'MOVE (1–20, blank = unknown)', placeholder: '5' },
  { key: 'concentration', label: 'Concentration (0–10, blank = none)', placeholder: '2' },
  { key: 'autofire', label: 'Autofire (0–10, blank = none)', placeholder: '4' },
  {
    key: 'armorPenalty',
    label: `Armor penalty (${ARMOR_PENALTY_RANGE[0]} to ${ARMOR_PENALTY_RANGE[1]}; only if REF/DEX above are not already lowered)`,
    placeholder: '0',
  },
  { key: 'shieldHp', label: `Shield HP (${NPC_SHIELD_HP[0]}–${NPC_SHIELD_HP[1]}, blank = no shield)`, placeholder: '10' },
];

const NPC_DIALOG_QUALITY_FIELDS: ReadonlyArray<{ key: 'rangedQuality' | 'meleeQuality'; label: string }> = [
  { key: 'rangedQuality', label: 'Ranged weapon quality' },
  { key: 'meleeQuality', label: 'Melee weapon quality' },
];

/** #655: the open NPC damage form (one at a time). */
interface NpcDamageForm {
  id: string;
  name: string;
  amount: string;
  target: DamageTarget;
  attackKind: AttackKind;
  error: string | null;
}

/** Exported for its component test. */
export function InitiativeTracker({
  campaignId, character, encounter, rollInitiative, addNpc, removeNpc, damageNpc, healNpc,
  patchCombatant, addLogEntry, nextTurn, startCombat, endCombat,
}: InitiativeTrackerProps) {
  const openWindow = useWindowManagerStore((s) => s.openWindow)
  const setCover = useCombatStore((s) => s.setCover);
  const setNpcShield = useCombatStore((s) => s.setNpcShield);
  const putOut = useCombatStore((s) => s.putOut);
  const setCondition = useCombatStore((s) => s.setCondition);
  const [shieldProblem, setShieldProblem] = useState<{ id: string; text: string } | null>(null);
  const holdShield = async (id: string, inHand: boolean) => {
    if (!campaignId) return;
    setShieldProblem(null);
    try {
      await setNpcShield(campaignId, id, inHand);
    } catch (err) {
      setShieldProblem({ id, text: err instanceof Error ? err.message : 'Failed' });
    }
  };
  const [fireProblem, setFireProblem] = useState<{ id: string; text: string } | null>(null);
  const putOutFire = async (id: string) => {
    if (!campaignId) return;
    setFireProblem(null);
    try {
      await putOut(campaignId, id);
      void useNetrunningStore.getState().fetchState(campaignId); // the player's own can be the fire of a deck too
    } catch (err) {
      setFireProblem({ id, text: err instanceof Error ? err.message : 'Failed' });
    }
  };
  const [dialogOpen, setDialogOpen] = useState(false);
  const [fields, setFields] = useState<NpcDialogFields>(EMPTY_NPC_DIALOG);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // #655: `hitRequest` numbers the requests, so an answer from before a campaign switch changes nothing here
  const [damageForm, setDamageForm] = useState<NpcDamageForm | null>(null);
  const [damagePending, setDamagePending] = useState(false);
  const hitRequest = useRef(0);
  useEffect(() => () => {
    hitRequest.current += 1;
    setDamageForm(null);
    setDamagePending(false);
  }, [campaignId]);
  const setField = (key: keyof NpcDialogFields, value: string) => setFields((f) => ({ ...f, [key]: value }));

  // #469: the server owns the queue, the round and the active turn; rows are derived here, never in a selector
  const rows = useMemo(() => queueRows(encounter), [encounter]);
  const round = encounter?.round ?? null;
  // #562, #576: Black ICE the runner has met and Demons act first each Round
  const dive = useNetrunningStore((s) => s.state);
  const ice = useMemo(() => {
    if (!encounter || !dive?.active) return [];
    const rolled = rows.flatMap((r) => r.initiative ?? []);
    return iceQueue(dive, rolled.length > 0 ? Math.max(...rolled) : null, unrolledRunners(dive.netrunners, encounter.combatants));
  }, [encounter, dive, rows]);
  const rollBlocker = rollInitiativeBlocker(encounter !== null, rows);
  const player = rows.find((r) => r.kind === 'player');
  // #494: Luck goes into the player's own roll, so only while that row has not rolled
  const [luck, setLuck] = useLuckPoints(campaignId);
  const pool = useLuckPool(campaignId);
  const luckPool = player && player.initiative === null && rollBlocker === null ? pool : null;

  const handleRollInitiative = async () => {
    if (!campaignId) return;
    await rollInitiative(campaignId, undefined, luckToSpend(luck, luckPool));
    setLuck(0);
    const rolled = useCombatStore.getState().encounter?.combatants.find((c) => c.kind === 'player');
    if (rolled && rolled.initiative !== null) {
      const terms = formatModifiers(rolled.initiative_roll?.applied_modifiers ?? []);
      addLogEntry(`Initiative: ${(character?.name ?? rolled.name).slice(0, 100)} rolled ${rolled.initiative}${terms ? ` (${terms})` : ''}`);
    }
  };

  // #655: the typed hit goes through the server's hit function (SP, ablation, injuries), never a client HP write
  const handleNpcDamage = async () => {
    if (!campaignId || !damageForm || damagePending) return;
    const { id, name, target, attackKind } = damageForm;
    const amount = parseDamageAmount(damageForm.amount);
    if (amount === null) { setDamageForm({ ...damageForm, error: DAMAGE_AMOUNT_ERROR }); return; }
    const request = ++hitRequest.current;
    setDamageForm({ ...damageForm, error: null });
    setDamagePending(true);
    let line: string | null = null;
    let refusal = '';
    try {
      line = damageResultText(await damageNpc(campaignId, id, { amount, target, attackKind }), name);
    } catch (err) {
      refusal = err instanceof Error ? err.message : 'Damage failed';
    }
    if (request !== hitRequest.current) return;
    setDamagePending(false);
    if (line !== null) {
      addLogEntry(line, campaignId);
      setDamageForm(null);
      return;
    }
    const rowLeft = useCombatStore.getState().encounter?.combatants.some((c) => c.id === id) === true;
    if (!rowLeft) addLogEntry(`${name.slice(0, 100)}: ${refusal}`, campaignId);
    setDamageForm((f) => (rowLeft && f ? { ...f, error: refusal } : null));
  };

  // Max SP per NPC row
  const armorMax = new Map((encounter?.combatants ?? []).map((c) => [c.id, c.armor]));

  const resetDialog = () => { setFields(EMPTY_NPC_DIALOG); setDialogError(null); };

  const handleAddNpc = async () => {
    if (!campaignId) return;
    const parsed = parseNpcDialog(fields);
    if (!parsed.ok) { setDialogError(parsed.error); return; }
    setDialogError(null);
    setAdding(true);
    const ok = await addNpc(campaignId, parsed.input);
    setAdding(false);
    if (!ok) { setDialogError('The NPC was not added'); return; }
    resetDialog();
    setDialogOpen(false);
  };

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">{round !== null ? `Initiative — Round ${round}` : 'Initiative not rolled'}</h3>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={!campaignId} onClick={() => { if (campaignId) void startCombat(campaignId); }}>New Combat</Button>
            <Button size="sm" variant="outline" disabled={!campaignId || !encounter} onClick={() => { if (campaignId) void endCombat(campaignId); }}>End Combat</Button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Your initiative:</span>
          <span className="font-mono font-semibold">{player?.initiative ?? '—'}</span>
          <span title={rollBlocker ?? undefined}>
            <Button
              size="sm" variant="outline"
              disabled={!campaignId || rollBlocker !== null}
              onClick={() => { void handleRollInitiative(); }}
            >Roll Initiative</Button>
          </span>
          <LuckSpinner pool={luckPool} points={luck} onChange={setLuck} />
          {rollBlocker && <span className="text-xs text-muted-foreground">{rollBlocker}</span>}
        </div>
        {campaignId && encounter && <AmbushPanel key={encounter.id} campaignId={campaignId} encounter={encounter} />}
        {campaignId && <ShortedLine campaignId={campaignId} />}
        {campaignId && <SpeedwareLine key={campaignId} campaignId={campaignId} rolled={player != null && player.initiative !== null} />}

        <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) resetDialog(); setDialogOpen(open); }}>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline" disabled={!campaignId}>+ Add NPC</Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Add NPC Combatant</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <label className="text-sm text-muted-foreground" htmlFor="npc-name">Name *</label>
                <Input
                  id="npc-name"
                  value={fields.name}
                  onChange={(e) => setField('name', e.target.value)}
                  maxLength={COMBATANT_LIMITS.name}
                  placeholder="NPC name"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                {NPC_DIALOG_NUMBER_FIELDS.map(({ key, label, placeholder }) => (
                  <div key={key}>
                    <label className="text-sm text-muted-foreground" htmlFor={`npc-${key}`}>{label}</label>
                    <Input id={`npc-${key}`} value={fields[key]} onChange={(e) => setField(key, e.target.value)} placeholder={placeholder} />
                  </div>
                ))}
                <div>
                  <label className="text-sm text-muted-foreground" id="npc-weapon-skill-label">Weapon skill</label>
                  <Select value={fields.weaponSkill || 'none'} onValueChange={(v) => setField('weaponSkill', v === 'none' ? '' : v)}>
                    <SelectTrigger aria-labelledby="npc-weapon-skill-label">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">None</SelectItem>
                      {NPC_DIALOG_SKILLS.map((name) => (
                        <SelectItem key={name} value={name}>{name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-sm text-muted-foreground" htmlFor="npc-weapon-skill-level">Skill level (0–10)</label>
                  <Input
                    id="npc-weapon-skill-level"
                    value={fields.weaponSkillLevel}
                    onChange={(e) => setField('weaponSkillLevel', e.target.value)}
                    disabled={fields.weaponSkill === ''}
                    placeholder="4"
                  />
                </div>
                {NPC_DIALOG_QUALITY_FIELDS.map(({ key, label }) => (
                  <div key={key}>
                    <label className="text-sm text-muted-foreground" id={`npc-${key}-label`}>{label}</label>
                    <Select value={fields[key] || 'standard'} onValueChange={(v) => setField(key, v)}>
                      <SelectTrigger aria-labelledby={`npc-${key}-label`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {WEAPON_QUALITIES.map((q) => (
                          <SelectItem key={q} value={q}>{QUALITY_LABELS[q]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
              {dialogError && <p className="text-danger text-sm" role="alert">{dialogError}</p>}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => { resetDialog(); setDialogOpen(false); }}>Cancel</Button>
              <Button onClick={() => { void handleAddNpc(); }} disabled={adding}>Add NPC</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <div className="space-y-2">
          {ice.map((i) => (
            <div key={i.id} data-testid="ice-row" className={`rounded border p-2 text-sm flex items-center gap-3 ${i.own ? 'border-[#00FF94]/50' : 'border-danger/50'}`}>
              <span className="w-8 text-xs text-muted-foreground font-mono shrink-0">{i.initiative ?? '—'}</span>
              <span className="flex-1 font-medium truncate">{i.name}</span>
              <Badge variant="outline" className={`text-xs ${i.own ? 'border-[#00FF94] text-[#00FF94]' : 'border-danger text-danger'}`}>{i.own ? 'Your Black ICE' : i.id.startsWith('demon-') ? 'Demon' : isRunnerId(i.id) ? 'Netrunner' : 'Black ICE'}</Badge>
            </div>
          ))}
          {rows.map((c) => {
            const isPlayer = c.kind === 'player';
            const isActive = c.isActive;
            const sp = isPlayer ? undefined : armorMax.get(c.id);
            return (
              <div
                key={c.id}
                className={`rounded border p-2 text-sm space-y-2 ${
                  c.defeated ? 'opacity-50' : ''
                } ${isActive ? 'border-neon-green ring-1 ring-neon-green' : 'border-border'}`}
              >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span
                  className="w-8 text-xs text-muted-foreground font-mono shrink-0"
                  title={c.tie_breaks.length > 0 ? `Tie-break rolls: ${c.tie_breaks.join(', ')}` : undefined}
                >
                  {c.initiative ?? '—'}
                </span>
                <span
                  className={`flex-1 min-w-36 font-medium break-words ${c.defeated ? 'line-through' : (!isPlayer ? 'cursor-pointer hover:text-neon-cyan' : '')}`}
                  onClick={!isPlayer && !c.defeated ? () => openWindow('world', { npcName: c.name }) : undefined}
                >
                  {c.name}
                  {isPlayer && <span className="ml-1 text-xs text-muted-foreground">(you)</span>}
                  {c.defense && <Badge variant="outline" className="ml-2 text-xs">Defense</Badge>}
                  {round === null && encounter?.ambush?.held.includes(c.id) && <Badge variant="outline" className="ml-2 text-xs border-warning text-warning">Attack from the ambush</Badge>}
                  {c.refMissing && (
                    <Badge variant="outline" className="ml-2 text-xs">REF needed</Badge>
                  )}
                  {c.defeated && (
                    <Badge variant="outline" className="ml-2 text-xs border-danger text-danger">
                      DEFEATED
                    </Badge>
                  )}
                </span>
                {sp && (
                  <span className="font-mono text-xs shrink-0 text-muted-foreground">
                    SP H {sp.head.current}/{sp.head.max} B {sp.body.current}/{sp.body.max}
                  </span>
                )}
                <span className="font-mono text-xs shrink-0">
                  {c.hp.current}/{c.hp.max} HP
                </span>
                {campaignId && (
                  <div className="flex gap-1 shrink-0">
                    {!isPlayer && <>
                      <Button
                        size="sm" variant="ghost"
                        className="h-6 w-6 p-0 text-danger hover:bg-danger/10 hover:text-danger"
                        onClick={() => setDamageForm(damageForm?.id === c.id
                          ? null
                          : { id: c.id, name: c.name, amount: '', target: 'body', attackKind: 'ranged', error: null })}
                        disabled={damagePending}
                        aria-expanded={damageForm?.id === c.id}
                        aria-label={`Damage ${c.name}`}
                      >−</Button>
                      <Button
                        size="sm" variant="ghost"
                        className="h-6 w-6 p-0 text-neon-green hover:text-neon-green"
                        onClick={() => { void healNpc(campaignId, c.id, 1); addLogEntry(`${c.name.slice(0, 100)} healed 1 HP (HP ${c.hp.current} → ${Math.min(c.hp.max, c.hp.current + 1)})`); }}
                        disabled={damagePending && damageForm?.id === c.id}
                        aria-label={`Heal ${c.name}`}
                      >+</Button>
                    </>}
                    <Button
                      size="sm" variant="ghost"
                      className="h-6 px-1 text-xs text-muted-foreground"
                      onClick={() => { void patchCombatant(campaignId, c.id, { defeated: !c.defeated }); }}
                      aria-pressed={c.defeated}
                      aria-label={c.defeated ? `Mark ${c.name} not defeated` : `Mark ${c.name} defeated`}
                    >{c.defeated ? 'Revive' : 'Defeated'}</Button>
                    {!isPlayer && (
                      <Button
                        size="sm" variant="ghost"
                        className="h-6 w-6 p-0 text-muted-foreground"
                        onClick={() => { void removeNpc(campaignId, c.id); }}
                        aria-label={`Remove ${c.name}`}
                      >✕</Button>
                    )}
                  </div>
                )}
              </div>
              {c.applied_modifiers.length > 0 && <p className="text-xs text-muted-foreground">Initiative: {formatModifiers(c.applied_modifiers)}</p>}
              {c.lowered.length > 0 && <p className="text-xs text-muted-foreground">Lowered for an hour: {c.lowered.join(', ')}</p>}
              {c.defense && c.burning && <p className="text-xs text-warning" role="status">{c.condition}</p>}
              {!c.defeated && !c.defense && campaignId && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-warning" role="status">{c.condition}</span>
                  <span className="flex gap-1">
                    {c.burning && <Button size="sm" variant="outline" className="h-6 px-1 text-xs" onClick={() => void putOutFire(c.id)} aria-label={`${c.name} puts out the fire`}>Put out (Action)</Button>}
                    {(['prone', 'unconscious'] as const).map((k) => (
                      <Button
                        key={k} size="sm" variant="ghost" className={`h-6 px-1 text-xs ${c[k] ? 'text-warning' : 'text-muted-foreground'}`} aria-pressed={c[k]}
                        onClick={() => { setCondition(campaignId, c.id, { [k]: !c[k] }).catch(() => undefined); }}
                        aria-label={`${c.name}: ${c[k] ? `no longer ${k}` : k}`}
                      >{k === 'prone' ? 'Prone' : 'Unconscious'}</Button>
                    ))}
                  </span>
                  {fireProblem?.id === c.id && c.burning && <span className="w-full text-danger" role="alert">{fireProblem.text}</span>}
                </div>
              )}
              {c.shield && !c.shield.kind && campaignId && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-muted-foreground">
                    {c.shield.name} <span className="font-mono">HP {c.shield.current}/{c.shield.max}</span>
                    {c.shield.current === 0 ? ' destroyed' : c.shield.in_hand ? ' in hand: in cover' : ' not in hand'}
                  </span>
                  {!isPlayer && !c.defeated && (
                    <Button size="sm" variant="outline" onClick={() => void holdShield(c.id, !c.shield?.in_hand)} aria-label={`${c.name} ${c.shield.in_hand ? 'drops the shield' : 'takes the shield'}`}>
                      {c.shield.in_hand ? 'Drop (Action)' : 'Take in hand (Action)'}
                    </Button>
                  )}
                  {shieldProblem?.id === c.id && <span className="w-full text-danger" role="alert">{shieldProblem.text}</span>}
                </div>
              )}
              {c.mustTakeCover && campaignId && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-warning" role="status">{COVER_TEXT}.</span>
                  <Button size="sm" variant="outline" onClick={() => { setCover(campaignId, c.id, false).catch(() => undefined); }} aria-label={`${c.name} is in cover`}>In cover</Button>
                </div>
              )}
              {!isPlayer && campaignId && damageForm?.id === c.id && (
                <form
                  className="space-y-1"
                  aria-label={`Damage to ${c.name}`}
                  onSubmit={(e) => { e.preventDefault(); void handleNpcDamage(); }}
                >
                  <div className="flex flex-wrap gap-2">
                    <Input
                      value={damageForm.amount}
                      onChange={(e) => { const amount = e.target.value; setDamageForm((f) => (f ? { ...f, amount } : f)); }}
                      placeholder="Amount"
                      aria-label="NPC damage amount"
                      className="w-24"
                      disabled={damagePending}
                      autoFocus
                    />
                    <DamageTargetSelect
                      value={damageForm.target} label="NPC damage location" disabled={damagePending}
                      onChange={(target) => setDamageForm((f) => (f ? { ...f, target } : f))}
                    />
                    {damageForm.target !== 'direct' && (
                      <AttackKindSelect
                        value={damageForm.attackKind} label="NPC damage attack kind" disabled={damagePending}
                        onChange={(attackKind) => setDamageForm((f) => (f ? { ...f, attackKind } : f))}
                      />
                    )}
                    <Button type="submit" variant="destructive" disabled={damagePending}>{damagePending ? '…' : 'Apply'}</Button>
                    <Button type="button" variant="outline" disabled={damagePending} onClick={() => setDamageForm(null)}>Cancel</Button>
                  </div>
                  {damageForm.error && <p className="text-danger text-sm" role="alert">{damageForm.error}</p>}
                </form>
              )}
              </div>
            );
          })}
          {rows.length <= 1 && (
            <p className="text-sm text-muted-foreground italic">Add NPCs to track initiative.</p>
          )}
        </div>

        <Button
          onClick={() => { if (campaignId) void nextTurn(campaignId); }}
          disabled={!campaignId || round === null || !!encounter?.blast}
          className="w-full" variant="outline"
        >
          Next Turn →
        </Button>
        {encounter?.blast && <p className="text-xs text-warning" role="status">{FIRE_ERRORS.BLAST_WAITS}.</p>}
      </CardContent>
    </Card>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Main CombatPage (Phase 2 skeleton + Phase 6 log)
// ──────────────────────────────────────────────────────────────────────────────

export function CombatPage() {
  const status = useCombatStore((s) => s.status);
  const loading = useCombatStore((s) => s.loading);
  const error = useCombatStore((s) => s.error);
  const fetchStatus = useCombatStore((s) => s.fetchStatus);
  const fetchEncounter = useCombatStore((s) => s.fetchEncounter);
  const refreshFight = useCombatStore((s) => s.refreshFight);
  const clearError = useCombatStore((s) => s.clearError);
  const setLastResult = useCombatStore((s) => s.setLastResult);
  const addLogEntry = useCombatStore((s) => s.addLogEntry);
  const combatLog = useCombatStore((s) => s.combatLog);
  const encounter = useCombatStore((s) => s.encounter);
  const addNpc = useCombatStore((s) => s.addNpc);
  const removeNpc = useCombatStore((s) => s.removeNpc);
  const damageNpc = useCombatStore((s) => s.damageNpc);
  const healNpc = useCombatStore((s) => s.healNpc);
  const patchCombatant = useCombatStore((s) => s.patchCombatant);
  const nextTurn = useCombatStore((s) => s.nextTurn);
  const startCombat = useCombatStore((s) => s.startCombat);
  const endCombat = useCombatStore((s) => s.endCombat);
  const rollInitiative = useCombatStore((s) => s.rollInitiative);
  const { activeCampaign, fetchActiveCampaign } = useCampaignStore();
  const gmPlays = useGmControlled(activeCampaign?.id);
  const activeCharacter = useCampaignCharacter(activeCampaign?.id)?.character ?? null;
  const { registerContext, unregisterContext } = useGMContextStore();
  const catalogStatus = useCatalogStore((s) => s.status);
  const catalogVersion = useCatalogStore((s) => s.snapshotVersion);
  const catalogRows = useMemo(
    () => ({ weapons: getWeapons(), injuries: getCriticalInjuries() }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog reads
    [catalogVersion],
  );

  // Bootstrap activeCampaign on mount (handles direct navigation to /combat)
  useEffect(() => {
    if (!activeCampaign) {
      fetchActiveCampaign();
      return;
    }
    fetchStatus(activeCampaign.id);
    fetchEncounter(activeCampaign.id);
    void useNetrunningStore.getState().fetchState(activeCampaign.id); // #562: Black ICE rows in the tracker
  }, [activeCampaign?.id, fetchStatus, fetchEncounter, fetchActiveCampaign]);

  // Inject combat state into gmContextStore so the AI GM is aware of combat status
  useEffect(() => {
    if (!status) return;
    const { hp, armor, critical_injuries, death_save_penalty } = status;
    registerContext('combat', {
      playerHP: hp.current,
      playerMaxHP: hp.max,
      woundState: woundLabel(hp.current, hp.max),
      armorHead: { current: armor.head_sp.current, max: armor.head_sp.max },
      armorBody: { current: armor.body_sp.current, max: armor.body_sp.max },
      activeInjuries: critical_injuries.map(i => ({ name: i.name, treated: i.treated, quick_fixed: i.quick_fixed === true })),
      deathSaveActive: hp.current <= 0,
      deathSavePenaltyTotal: death_save_penalty,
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

  // Only the first load: a refresh must not unmount the open tab, the typed fields and the result of the last action
  if (loading && !status) return <div className="p-6 text-muted-foreground">Loading combat status…</div>;

  const woundBadge = status ? getWoundBadge(status.hp.current, status.hp.max) : null;
  const hpPct = status ? Math.min(100, (status.hp.current / status.hp.max) * 100) : 0;

  return (
    <div className="p-6 space-y-6 h-full overflow-y-auto">
      <CatalogNotice availability={catalogAvailability(catalogStatus, catalogVersion, catalogRows.weapons)} label="weapons" />
      <CatalogNotice
        availability={catalogAvailability(catalogStatus, catalogVersion, catalogRows.injuries)}
        label="critical injuries"
        detail="Critical Injuries from combat are not recorded until the table is in the catalog."
      />
      {error && (
        <div
          className="rounded-md border border-danger/50 bg-danger/10 p-3 text-danger text-sm flex items-center justify-between cursor-pointer"
          onClick={clearError}
        >
          <span>{error}</span>
          <span className="ml-4 text-xs opacity-70">✕ dismiss</span>
        </div>
      )}

      <GmControlNotice controlled={gmPlays} />
      {activeCampaign && <FireNotice campaignId={activeCampaign.id} />}
      {activeCampaign && <TimedPenaltyNotice campaignId={activeCampaign.id} />}
      {activeCampaign && <DefensePanel key={activeCampaign.id} campaignId={activeCampaign.id} />}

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

          {/* Armor SP: effective SP per location and the source that sets it (#270) */}
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <span className="text-muted-foreground">Head SP</span>
              <span className="ml-2 font-mono">
                {status?.armor.head_sp.current ?? '—'} / {status?.armor.head_sp.max ?? '—'}
              </span>
              {status && armorSourceLabel(status.armor.head_sp, status.armor.head_source, status.armor.sources) && (
                <span className="ml-2 text-xs text-muted-foreground">
                  {armorSourceLabel(status.armor.head_sp, status.armor.head_source, status.armor.sources)}
                </span>
              )}
            </div>
            <div>
              <span className="text-muted-foreground">Body SP</span>
              <span className="ml-2 font-mono">
                {status?.armor.body_sp.current ?? '—'} / {status?.armor.body_sp.max ?? '—'}
              </span>
              {status && armorSourceLabel(status.armor.body_sp, status.armor.body_source, status.armor.sources) && (
                <span className="ml-2 text-xs text-muted-foreground">
                  {armorSourceLabel(status.armor.body_sp, status.armor.body_source, status.armor.sources)}
                </span>
              )}
            </div>
          </div>

          {/* Critical Injuries — TIER 1: explicit null guard */}
          {status && status.critical_injuries.length > 0 && (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground uppercase tracking-wider">
                Critical Injuries
              </p>
              {status.critical_injuries.map((inj, index) => {
                const injStatus = injuryStatus(inj);
                return (
                  <div key={`${injuryKey(inj)}:${index}`} className="text-sm space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className={injStatus === 'active' ? 'text-danger' : 'text-muted-foreground line-through'}>
                        {inj.name}
                      </span>
                      <span className="text-xs text-muted-foreground">({inj.body_part})</span>
                      {inj.until && <span className="text-xs text-warning">for a minute (until Round {inj.until.round})</span>}
                      <Badge
                        variant="outline"
                        className={`text-xs ${injStatus === 'active' ? 'border-danger text-danger' : injStatus === 'quick-fixed' ? 'border-warning text-warning' : 'border-neon-green text-neon-green'}`}
                      >
                        {injStatus}
                      </Badge>
                      {inj.replaced_by && <span className="text-xs text-muted-foreground">{replacedText(inj).slice(2)}</span>}
                      {typeof inj.death_save_penalty === 'number' && inj.death_save_penalty > 0 && injStatus === 'active' && (
                        <span className="text-xs text-danger">+{inj.death_save_penalty} Death Save</span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground">{inj.effect}</div>
                    {(inj.quick_fix || inj.treatment) && (
                      <div className="text-xs text-muted-foreground">
                        {inj.quick_fix && <span>Quick Fix: {inj.quick_fix}</span>}
                        {inj.quick_fix && inj.treatment && <span> · </span>}
                        {inj.treatment && <span>Treatment: {inj.treatment}</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {activeCampaign && (
        <PlaceBlast
          key={activeCampaign.id} campaignId={activeCampaign.id} encounter={encounter}
          onPlaced={() => refreshFight(activeCampaign.id)}
        />
      )}

      {/* Phase 3: Attack Form — guard on character + campaign (advisory 3.4) */}
      {activeCharacter && activeCampaign && (
        <AttackForm
          key={`attack/${activeCampaign.id}/${encounter?.id ?? ''}`}
          campaignId={activeCampaign.id}
          character={activeCharacter}
          encounter={encounter}
          setLastResult={setLastResult}
          status={status}
          onAttacked={() => refreshFight(activeCampaign.id)}
        />
      )}

      {activeCampaign && (
        <GrapplePanel
          key={`grapple/${activeCampaign.id}/${encounter?.id ?? ''}`} campaignId={activeCampaign.id} encounter={encounter} status={status}
          onDone={() => refreshFight(activeCampaign.id)}
        />
      )}

      {activeCampaign && (
        <SpecialMoves
          key={`moves/${activeCampaign.id}/${encounter?.id ?? ''}`} campaignId={activeCampaign.id} encounter={encounter} status={status}
          onDone={() => refreshFight(activeCampaign.id)}
        />
      )}

      {/* Phase 4: Support Actions */}
      {activeCampaign && (
        <SupportActionsPanel
          campaignId={activeCampaign.id}
          characterName={activeCharacter?.name ?? 'Player'}
          status={status}
          setLastResult={setLastResult}
          refreshFight={refreshFight}
        />
      )}

      {/* Phase 5: Initiative Tracker */}
      <InitiativeTracker
        campaignId={activeCampaign?.id ?? null}
        character={activeCharacter}
        encounter={encounter}
        rollInitiative={rollInitiative}
        addNpc={addNpc}
        removeNpc={removeNpc}
        damageNpc={damageNpc}
        healNpc={healNpc}
        patchCombatant={patchCombatant}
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
