import { hasRole } from '@shared/rules/roleRanks';
import { useMemo, useState, type ReactNode } from 'react';
import { CatalogNotice } from '@/components/catalog/CatalogNotice';
import { catalogAvailability, withoutTemplates } from '@/components/catalog/catalogAvailability';
import { findCatalogByName } from '@/components/character/create/compliance';
import { AreaTargets } from '@/components/combat/AreaTargets';
import { DefenseAttack, droneWeapon } from '@/components/combat/DefenseAttack';
import { BehindGlass, InTheWay } from '@/components/combat/InTheWay';
import { LoadGun } from '@/components/combat/LoadGun';
import { KeyLine } from '@/components/combat/KeyLine';
import { MagazineLine } from '@/components/combat/MagazineLine';
import { useNpcRecord } from '@/components/combat/Stasis';
import { ModifierPicker } from '@/components/dice/ModifierPicker';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { leftOf, legacyCards, tooWeak, weaponCards, weaponKey, weaponProblem, type Shooter } from '@/lib/actionCards';
import { ambushStops, isUnseen } from '@/lib/ambush';
import { apiClient } from '@/lib/api';
import { attackLogText } from '@/lib/attackText';
import { areaOdds, attackOdds, statProblem, type Odds, type OwnFacts } from '@/lib/attackOdds';
import { NO_RANGE, RANGE_REQUIRED, actionLine, namedWeapons, rangeDistance, rangeView, type RangeChoice } from '@/lib/attackRange';
import { useCampaignCharacter } from '@/lib/campaignCharacter';
import {
  FIRE_CHIPS, NOBODY, SUPPRESSION_LABEL, areaLogText, areaTargets, burstProblem, coverProblem, fireModes, suppressionLogText, willNote,
  type AreaPick, type FireMode,
} from '@/lib/fireModes';
import { luckChanged, luckToSpend, useLuckPoints, useLuckPoolOf } from '@/lib/luckPool';
import { EMPTY_PICKER, buildRequestTerms, type ModifierPickerState } from '@/lib/modifierForm';
import { moreCards, traumaTier, type MoreKey } from '@/lib/moreActions';
import { reloadProblem, rideWeapons } from '@/lib/rideWeapons';
import { knownMoves } from '@/lib/specialMoves';
import {
  AREA_LABELS, ATTACK_KIND_LABELS, aimEffect, aimText, attackBody, attackBonusLine, smartgunText, attackStatName, blastBody,
  bodyDamageDice, currentPair, effectiveStatLine, heldItems, legacyWeaponFacts, npcAttackLine, npcWeaponFor,
  canAvoid, weaponAttackSkill, weaponChoices, weaponSkillNotice, weaponWays,
} from '@/pages/combatHelpers';
import { bonusesFor, type BonusMode } from '@shared/data/attackBonus';
import { useCatalogStore } from '@/state/catalogStore';
import { useCombatStore } from '@/state/combatStore';
import { refreshInventoryOf, useInventoryStore } from '@/state/inventoryStore';
import { useNetrunningStore } from '@/state/netrunningStore';
import { DYING_ERRORS } from '@shared/combat/dying';
import { isAfraid } from '@shared/combat/facedown';
import { useAwareness } from '@/lib/combatAwareness';
import { awarenessTerm } from '@shared/rules/combatAwareness';
import { ATTACK_ERRORS, actionNow } from '@shared/combat/attackAction';
import { VEHICLE_TARGET_ERRORS, glassBetween, ridersOf, steers } from '@shared/combat/vehicleTarget';
import { ATTACK_AREAS, areaProblem, isAimed, isAreaWeapon, type AttackArea } from '@shared/combat/aimedShot';
import { BLAST_AREA } from '@shared/combat/blast';
import { CLOSE_ERRORS, canHold, handsFree, isUnarmed, namedHurtHand, unarmedDice } from '@shared/combat/closeCombat';
import { wheelHands } from '@shared/combat/driving';
import { WEAPON_ERRORS, RANGED_WEAPON_SKILLS, attackSkillLevel, skillLookupFromMap } from '@shared/combat/combatants';
import { effectiveStat } from '@shared/combat/derivedStats';
import { INJURY_ERRORS } from '@shared/combat/injuredParts';
import { cannotDodge, withLegsOut } from '@shared/combat/injuryEffects';
import { AUTOFIRE_DICE, AUTOFIRE_SKILL, FIRE_ERRORS, SHELL } from '@shared/combat/fireModes';
import { limitProblem } from '@shared/combat/exoticRules';
import { GRAPPLE_ERRORS, GRAPPLE_PENALTY, shieldProblem } from '@shared/combat/grapple';
import { throwRow } from '@shared/combat/rangeTable';
import { npcWeaponKind, usesRange, type AttackKind } from '@shared/combat/rules';
import { SHIELD_ERRORS, shieldUp } from '@shared/combat/shield';
import { getRangeTables, getSituationalModifiers, getWeapons } from '@shared/data/GameDataLoader';
import { attackChipTerm } from '@shared/data/skillChip';
import { resolveSituational, type RequestTerm } from '@shared/dice/modifiers';
import { CONTROL_ERRORS } from '@shared/rules/cyberpsychosis';
import { luckTerms } from '@shared/rules/luck';
import type { CharacterWeapon, CyberpunkCharacter } from '@shared/types/character';
import type { AreaAttackResult, ClearJamResult, CombatResult, CombatStatus, CombatantView, EncounterView, InventoryWeaponStatus, SuppressionResult } from '@shared/types/combat';
import { ActionCards, Chips, type ActionCard } from './Chips';
import { ActionBar, ActionFrame, ActionPair, ChanceLine, GoButton, LuckStepper, PairFields } from './ActionFrame';
import { DistancePicker } from './DistancePicker';
import { GrabAction, grabStops, type RollExtras } from './GrabAction';
import { MoreAction, type MoreProps } from './MoreAction';

// CyberpunkCharacter.weapons is (string | CharacterWeapon)[]
const isCharacterWeapon = (w: string | CharacterWeapon): w is CharacterWeapon => typeof w === 'object' && w !== null && 'name' in w;

/** Not a weapon name: the dice and the skill are typed in. */
const OTHER_WEAPON = ' ';
const NO_RIDE = { of: '', key: '' };
const WAY_LABELS: Readonly<Partial<Record<AttackKind, string>>> = { ranged: 'Shoot', melee: 'Strike', thrown: 'Throw' };
const VERBS: Readonly<Record<AttackKind, string>> = { ranged: 'Shoot', thrown: 'Throw at', melee: 'Strike', brawling: 'Hit', martial_arts: 'Hit' };
const dice = ({ count, sides }: { count: number; sides: number }) => `${count}d${sides}`;

export interface YourActionProps {
  campaignId: string;
  /** Null while it is not known: then only `before` and `more` are there. */
  character: CyberpunkCharacter | null;
  /** The campaign's active encounter (#272); null shows the "start a combat" text. */
  encounter: EncounterView | null;
  setLastResult: (result: CombatResult | AreaAttackResult | SuppressionResult, logEntry: string, campaignId: string, fight?: string) => void;
  /** Re-reads the encounter and the player status after an attack. */
  onAttacked: () => Promise<void>;
  /** #470: inventory weapons, jam state and the effective STATs come from the combat status. */
  status: CombatStatus | null;
  /** What has to be seen to first, on top. */
  before?: ReactNode;
  /** Everything else somebody can do, under the choices. */
  more?: ReactNode;
}

/** #785, #786: the attack, Grab or other action that is set up now, with its chance and the button that does it. The server rolls and decides. */
export function YourAction({ before, more, ...form }: YourActionProps) {
  const { campaignId, character, encounter } = form;
  return (
    <ActionFrame before={before} more={more}>
      {character && encounter ? <ActionForm key={`${campaignId}/${encounter.id}`} {...form} character={character} encounter={encounter} />
        : !encounter && <p className="text-sm text-muted-foreground">Start a combat (New Combat) to attack.</p>}
    </ActionFrame>
  );
}

function ActionForm({ campaignId, character, encounter, setLastResult, onAttacked, status }: Omit<YourActionProps, 'before' | 'more'> & { character: CyberpunkCharacter; encounter: EncounterView }) {
  // #470: with an inventory character the weapons are its equipped inventory rows (keyed by inventory id); null =
  // no inventory character, so the legacy world-state list (keyed by name) applies. Until the status loads: none.
  const inOwnHand = useMemo(() => (status ? weaponChoices(status) : []), [status]);
  const equipped = useMemo(
    () => (inOwnHand === null ? (character.weapons ?? []).filter(isCharacterWeapon).filter((w) => w.equipped) : []),
    [inOwnHand, character.weapons],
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
  const { rangeTables, catalogWeapons, conditions } = useMemo(
    () => ({ rangeTables: getRangeTables(), catalogWeapons: withoutTemplates(getWeapons()), conditions: getSituationalModifiers() }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- catalogVersion invalidates the catalog reads
    [catalogVersion],
  );
  const [selectedWeapon, setSelectedWeapon] = useState('');
  const [rideChoice, setRideChoice] = useState(NO_RIDE); // #594: the weapon of a vehicle an NPC fires
  const actorId = useCombatStore((s) => s.actorId);
  const targetId = useCombatStore((s) => s.targetId);
  const setActor = useCombatStore((s) => s.setActor);
  const setTarget = useCombatStore((s) => s.setTarget);
  const [avoid, setAvoid] = useState<'dodge' | 'shield' | null>(null); // #525: one or the other
  // #519: the distance belongs to the pair, whatever the weapon; the target also changes by itself (a defeated one)
  const [range, setRange] = useState<{ of: string; band: string; to: number; exact: string }>({ of: '', band: '', to: 0, exact: '' });
  const [rangeType, setRangeType] = useState<ReadonlyMap<string, string>>(new Map()); // of a weapon that does not say it
  // #519: the catalog weapon of each NPC, by row and kind; none = its dice and skill are typed in
  const [npcWeapons, setNpcWeapons] = useState<ReadonlyMap<string, string>>(new Map());
  const [aimedAt, setLocation] = useState<AttackArea>('body');
  const [heldChoice, setHeldChoice] = useState('');
  const [arrowChoice, setArrowChoice] = useState('');
  const [picker, setPicker] = useState<ModifierPickerState>(EMPTY_PICKER);
  const [luck, setLuck] = useLuckPoints(campaignId);
  const [luckAside, setLuckAside] = useLuckPoints(campaignId); // #599: for the second chance
  const own = useCampaignCharacter(campaignId);
  const pool = useLuckPoolOf(own);
  const [chosenFor, setChosenFor] = useState<string | undefined>();
  const [openFor, setOpenFor] = useState<string | undefined>(); // #593: whose bulletproof glass is not in the way
  const [avoidOf, setAvoidOf] = useState<string | undefined>();
  const [errorOf, setErrorOf] = useState<string | undefined>();
  const [droneArm, setDroneArm] = useState('');
  const [kind, setKind] = useState<AttackKind | 'grab' | ''>('');
  /** #786: anything but an attack or a Grab; '' = one of those. */
  const [more, setMore] = useState<MoreKey | ''>('');
  // Chosen ranged weapon skill: the player's when the weapon's skill is unknown (never guessed), an NPC's always
  const [chosenSkill, setChosenSkill] = useState('');
  const [damageText, setDamageText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // #271: how the weapon fires, and who stands in front of a shotgun; both belong to the attacker and the weapon
  const [fire, setFire] = useState<{ of: string; mode: FireMode }>({ of: '', mode: 'single' });
  const [area, setArea] = useState<{ of: string; pick: AreaPick }>({ of: '', pick: NOBODY });
  const [reach, setReach] = useState({ of: '', ok: true });
  const [filledOf, setFilledOf] = useState(''); // #603: the weapon whose paintballs are filled
  const [npcArms, setNpcArms] = useState<ReadonlySet<string>>(new Set());
  const setCondition = useCombatStore((s) => s.setCondition);
  const clearNpcJam = useCombatStore((s) => s.clearNpcJam);
  const pickUpNpcWeapon = useCombatStore((s) => s.pickUpNpcWeapon);
  const setEquipped = useInventoryStore((s) => s.setEquipped);
  const defenses = useNetrunningStore((s) => s.defenses);
  const showResult = useCombatStore((s) => s.setLastResult);

  const { actors, live, attacker, targets, target } = currentPair(encounter, actorId, targetId, defenses);
  const record = useNpcRecord(campaignId, attacker?.kind === 'npc' ? attacker.npc_id : null);
  if (chosenFor !== attacker?.id) { // another attacker, maybe picked in another part of the board: their usual attack
    setChosenFor(attacker?.id);
    setRideChoice(NO_RIDE);
    setKind('');
    setMore('');
    setChosenSkill('');
    setDroneArm('');
    setAvoid(null);
  }
  if (avoidOf !== target?.id) { // another target: nobody has said what they do
    setAvoidOf(target?.id);
    setAvoid(null);
  }
  const moment = `${attacker?.id ?? ''}/${encounter.turn_version}`;
  if (errorOf !== moment) { // somebody else, another Turn or an undone one: what was refused is over
    setErrorOf(moment);
    setError(null);
  }
  const isPlayerAttacker = attacker?.kind === 'player';
  const gmControlled = isPlayerAttacker && status?.gm_controlled === true; // #557
  const pair = `${attacker?.id ?? ''}/${target?.id ?? ''}`;
  const attackerSkills = skillLookupFromMap(attacker?.skills ?? {});
  const awareness = useAwareness(own?.character); // #505
  const facts: OwnFacts = { status, own, precision: awarenessTerm(awareness.view, awareness.rows, 'precision') };

  // The selection follows the list (first option when the stored key is gone, e.g. a jam split or an unequip)
  const rides = rideWeapons(status, attacker, encounter.combatants); // #594
  const invChoices = isPlayerAttacker ? inOwnHand && [...inOwnHand, ...rides] : rides;
  const weaponKeys = invChoices === null ? legacyChoices.map((w) => w.name) : invChoices.map((w) => w.inventory_id);
  const ride = !isPlayerAttacker && rideChoice.of === attacker?.id ? rides.find((w) => w.inventory_id === rideChoice.key) : undefined;
  const selectedKey = !isPlayerAttacker ? ride?.inventory_id ?? '' : weaponKeys.includes(selectedWeapon) ? selectedWeapon : weaponKeys[0] ?? '';
  const invWeapon = ride ?? (isPlayerAttacker && invChoices !== null ? invChoices.find((w) => w.inventory_id === selectedKey) : undefined);
  /** The weapon is a row with facts of its own, not one the GM names or types in for an NPC. */
  const byRow = isPlayerAttacker || ride !== undefined;
  const legacyWeapon = isPlayerAttacker && invChoices === null ? legacyChoices.find((w) => w.name === selectedKey) : undefined;
  // One shape for both: an inventory row carries the server's facts, a world-state weapon the ones read above
  const ownFacts = invWeapon ?? legacyWeapon?.facts;
  const hasWeapon = ownFacts !== undefined;
  // #550: what a Skill Chip gives over the character's own level; the server adds it by itself
  const chipFor = (k: AttackKind, weapon: string | undefined, trained: number) =>
    (isPlayerAttacker ? attackChipTerm(own?.skillChips ?? [], k, weapon, trained) : null);
  const maTrained = attackSkillLevel('martial_arts', undefined, attackerSkills);
  const maLevel = maTrained + (chipFor('martial_arts', undefined, maTrained)?.value ?? 0);
  // Player: the weapon decides (its skill, else its type). NPC: every kind, Martial Arts only with the skill.
  const ways: AttackKind[] = hasWeapon ? weaponWays(ownFacts.skill, invWeapon ? invWeapon.kind : legacyWeapon?.facts.type, invWeapon?.cyberweapon || invWeapon?.attached || invWeapon?.vehicle !== undefined) : [];
  const unarmed: AttackKind[] = ['brawling', ...(maLevel >= 1 ? ['martial_arts' as const] : [])];
  const kindOptions: AttackKind[] = ride ? ways : isPlayerAttacker ? [...ways, ...unarmed.filter((k) => !ways.includes(k))] : ['ranged', 'melee', 'thrown', ...unarmed];
  // Default (and fallback when the weapon changes): the selected weapon's own kind, else unarmed Brawling
  const activeKind: AttackKind = kind !== '' && kind !== 'grab' && kindOptions.includes(kind) ? kind : kindOptions[0];
  const usesBody = isUnarmed(activeKind);
  const npcKey = `${attacker?.id ?? ''}/${activeKind}`;
  const npcChoices = byRow ? [] : namedWeapons(catalogWeapons, activeKind);
  /** The weapon picked for this NPC, else the one they were seen with (#787). */
  const npcWeaponOf = (k: AttackKind) => npcWeapons.get(`${attacker?.id ?? ''}/${k}`) ?? (k === 'ranged' || k === 'melee' ? attacker?.weapons?.[k].name : undefined);
  const npcWeapon = npcChoices.find((w) => w.name === npcWeaponOf(activeKind));
  const weaponFacts = usesBody ? undefined : byRow ? ownFacts : npcWeapon?.facts;
  const weaponSkillFact = weaponFacts?.skill;
  // #520: shown only; the server works out the dice from BODY itself. An NPC's Cyberarm is the GM's word.
  const npcArm = attacker !== undefined && npcArms.has(attacker.id);
  const bodyDice = isPlayerAttacker ? bodyDamageDice(activeKind, character, status) : unarmedDice(activeKind, attacker?.stats.BODY, npcArm);
  // #520: no map in the app, so the player says whether a Melee Attack reaches; asked again for every pair
  const closeUp = !usesRange(activeKind);
  const inReach = reach.of === pair ? reach.ok : true;

  // Player weapon kinds: the catalog skill, else Melee Weapon for melee, else the player's choice (null = must choose)
  const resolvedWeaponSkill = usesBody || (!byRow && !npcWeapon) ? null : weaponAttackSkill(activeKind, weaponSkillFact);
  // #662: the catalog lists the weapon without damage dice, so it cannot attack and nothing is asked for it
  const noDamage = byRow && weaponFacts?.damage_missing === true;
  const needsSkillChoice = !noDamage && activeKind === 'ranged' && resolvedWeaponSkill === null;
  const weaponSkill = resolvedWeaponSkill ?? chosenSkill;
  const weaponId = usesBody ? '' : invWeapon?.inventory_id ?? legacyWeapon?.name ?? npcWeapon?.name ?? '';
  const weaponOf = `${attacker?.id ?? ''}/${activeKind}/${weaponId}`;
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
  const gearMode: BonusMode = burst ? 'autofire' : shells ? 'shell' : suppress ? 'suppressive' : 'single';
  const weaponBonuses = byRow && !usesBody ? invWeapon?.attack_bonuses ?? [] : []; // #605
  const attackBonuses = isPlayerAttacker ? [...(own?.attackBonuses ?? []), ...weaponBonuses] : weaponBonuses;
  // #519: the DV of a shot is an entry of the range table, by the weapon's own type and the range the player chooses
  const ranged = usesRange(activeKind) && !noDamage && !fixedRange;
  // #497: a throw has its own entry of the table, as far as somebody can throw
  const thrown = activeKind === 'thrown';
  const rangeMode = burst ? 'autofire' : 'single';
  const rows = useMemo(
    () => (thrown ? [throwRow(rangeTables)].filter((r) => r !== undefined) : rangeTables.filter((r) => r.mode === rangeMode)), [thrown, rangeTables, rangeMode],
  );
  const weaponName = isPlayerAttacker ? legacyWeapon?.catalogName : npcWeapon?.name;
  const rangeNames = thrown ? rows.map((r) => r.weapon) : byRow ? ownFacts?.range_names ?? [] : npcWeapon?.rangeNames ?? [];
  const chosenType = rangeType.get(weaponOf) ?? '';
  const viewOf = (choice: RangeChoice) => rangeView(rows, rangeNames, choice, bonusesFor(attackBonuses, gearMode), rangeMode);
  // The distance said before counts for this weapon too when its table has the same band, and it reaches that far
  const said = range.of === pair && range.band !== '';
  const reaches = said && viewOf({ ...NO_RANGE, type: chosenType }).row?.bands.some((b) => String(b.from) === range.band && b.to === range.to && b.dv !== null) === true;
  const rangeChoice: RangeChoice = { type: chosenType, band: reaches ? range.band : '', exact: reaches ? range.exact : '' };
  const shot = viewOf(rangeChoice);
  // #524: a grenade or rocket is aimed at a place and hurts everybody around it
  const blast = (thrown && (invWeapon?.grenade === true || npcWeapon?.grenade === true)) || (ranged && shot.row !== undefined && isAreaWeapon(activeKind, shot.row.weapon));
  const wide = fixedRange || blast; // names everybody in an area instead of one target
  // #521: an area attack is never aimed (FAQ), and a drone has no legs or hands
  const held = heldItems(target, status);
  const aimOff = (a: AttackArea): string | undefined =>
    (a === 'body' ? undefined : target && areaProblem(a, target) !== null ? 'has none' : a === 'weak_point' && !target ? 'has none' : burst ? 'not a burst' : activeKind === 'ranged' && weaponFacts?.limits?.no_aimed ? 'not with this weapon' : a === 'head' || a === 'weak_point' ? undefined : target && target.defense_spot !== null ? 'has none' : a === 'held_item' && held.length === 0 ? 'nothing held' : undefined);
  const location: AttackArea = wide || aimOff(aimedAt) !== undefined ? 'body' : aimedAt;
  const heldItem = held.find((i) => i.value === heldChoice) ?? held[0];
  const distance = ranged && shot.band ? rangeDistance(shot, rangeChoice) : undefined;
  const bonusLine = attackBonusLine(attackBonuses, {
    mode: gearMode,
    kind: activeKind, aimed: isAimed(location),
    distance: shot.asksExact && rangeChoice.exact.trim() === '' ? undefined : distance?.ok ? distance.distance : 0,
  });
  const rof = burst || suppress ? 1 : weaponFacts?.rof;
  const action = attacker ? actionLine(attacker, encounter.round, { kind: activeKind, rof, aimed: isAimed(location) }) : { text: '', blocked: false };
  const statName = attackStatName(activeKind);
  // #470/#649: the STAT as the server will use it (worst armor penalty applied)
  const npcBaseStat = attacker?.stats[statName];
  const statValue = isPlayerAttacker && status?.effective_stats
    ? status.effective_stats[statName] ?? undefined
    : npcBaseStat !== undefined && attacker ? effectiveStat(statName, npcBaseStat, { armorPenalty: attacker.armor_penalty, timed: attacker.timed_penalties }) : undefined;
  // Not in the catalog and no stored damage: the player types it
  const asksDamage = !usesBody && !noDamage && weaponFacts?.damage === undefined && !weaponFacts?.no_damage && (hasWeapon || !isPlayerAttacker);
  const damage = usesBody ? bodyDice ?? '' : asksDamage ? damageText.trim() : weaponFacts?.damage ?? '';
  const filled = weaponFacts?.filling !== undefined && filledOf === weaponOf;
  const shownDamage = suppress ? 'none' : burst ? dice(AUTOFIRE_DICE) : shells ? dice(SHELL.dice) : damage || (!usesBody && weaponFacts?.no_damage ? (filled ? 'none, a hit takes SP off the armor' : 'none, the GM says what a hit does') : '—');
  const attackLabel = usesBody ? ATTACK_KIND_LABELS[activeKind] : byRow ? invWeapon?.name ?? legacyWeapon?.name ?? '—' : npcWeapon?.name ?? ATTACK_KIND_LABELS[activeKind];
  const dodges = (c: CombatantView) => canAvoid(c, attacker, isUnseen(encounter, c.id), live, defenses, status); // #528: nobody dodges what they do not sense
  const surprised = !wide && isUnseen(encounter, target?.id);
  const canDodge = !wide && usesRange(activeKind) && target !== undefined && dodges(target);
  const dodge = canDodge && avoid === 'dodge';
  const shield = !wide && !surprised && !target?.unconscious && shieldUp(target?.shield) ? target.shield : null;
  const glass = !wide && target ? glassBetween(target, attacker) : null; // #593
  const noGlass = glass !== null && openFor === target?.id;
  const cannotShield = shield && attacker ? shieldProblem(shield, { kind: activeKind, head: location === 'head', attackerId: attacker.id }) : null; // #526
  const interpose = shield !== null && cannotShield === null && avoid === 'shield';
  // Core PDF p.175: whoever has the REF can dodge a shell too, once it hits
  const areaPick = area.of === weaponOf ? area.pick : NOBODY;
  const inArea = (blast ? live : suppress ? targets.filter((c) => c.defense_spot === null && !c.unconscious && !shieldUp(c.shield)) : targets).map((c) => (isUnseen(encounter, c.id) ? { ...c, shield: null } : c)); // a blast can catch whoever threw it
  const canLeave = suppress ? () => false : dodges; // nobody dodges Suppressive Fire
  const inFront = areaTargets(areaPick, inArea, canLeave);
  // An NPC's own weapon of this kind; a grenade is none of them (#524)
  const npcOwn = byRow || npcWeapon?.grenade ? null : npcWeaponFor(attacker, activeKind);
  // One jam path for both attackers: the player's inventory row or the NPC's weapon of this kind (#649)
  const jammed = byRow ? !usesBody && invWeapon?.jammed === true : npcOwn?.jammed === true;
  // #521: on the ground: the NPC's weapon of this kind, or what the player lost hold of or threw
  const npcDropped = npcOwn?.dropped === true;
  // #526: what somebody took out of the hand comes back with a Grab, or like anything on the ground once they no longer hold it
  const takenBy = (id: string | undefined) => live.find((c) => c.id === id && !c.unconscious);
  const onTheGround = isPlayerAttacker && status?.inventory_character_id ? (status.weapons ?? []).filter((w) => w.dropped) : [];
  const empty = byRow && !usesBody && invWeapon?.empty === true; // #553
  // #522: a bow draws an arrow for every shot
  const arrows = byRow && activeKind === 'ranged' ? invWeapon?.arrows : undefined;
  const arrow = arrows?.find((a) => a.name === arrowChoice) ?? arrows?.[0];
  // #520; #526: an NPC in a Grapple has one hand for a weapon the catalog knows
  // #533: or fewer arms, because of an injury
  const armsLeft = !isPlayerAttacker && !usesBody && attacker ? handsFree([], false, attacker.critical_injuries) - wheelHands(attacker.driving) : 2;
  const npcHands = armsLeft <= 0 || (armsLeft === 1 && npcWeapon && !npcWeapon.grenade && !canHold(npcWeapon.facts, 1, attacker?.stats.BODY ?? null)) ? CLOSE_ERRORS.HANDS
    : !isPlayerAttacker && !usesBody && attacker?.grapple && npcWeapon && !npcWeapon.grenade && !canHold(npcWeapon.facts, 1, attacker.stats.BODY ?? null) ? GRAPPLE_ERRORS.TWO_HANDED : undefined;
  const handsProblem = byRow ? (usesBody ? undefined : invWeapon?.hands_problem) : npcHands;
  const inStasis = target?.stasis ?? null; // #540
  const lamed = target !== undefined && target.defense_spot === null && cannotDodge(target.kind === 'player' ? withLegsOut(target.critical_injuries, status?.legs_out) : target.critical_injuries); // #533, #601
  const vehicle = target?.vehicle !== undefined; // #590: it cannot dodge, and a Melee Attack lands but for the weak point of a moving one
  const steered = target !== undefined && steers(target, attacker); // #595: whoever drives the bike dodges for it and everybody on it
  const helpless = !steered && (target?.unconscious === true || lamed || vehicle || defenses.some((d) => d.combatant_id === target?.id && (d.kind === 'emplaced' || (d.controller === 'nobody' && target?.stats?.DEX === undefined)))); // a Melee Attack lands
  const derivedLine = !isPlayerAttacker
    ? attacker ? npcAttackLine(attacker, activeKind, byRow) : ''
    : status ? effectiveStatLine(status, character.stats ?? {}, attacker?.driving) : '';

  const gmPlays = gmControlled ? `${CONTROL_ERRORS.GM}.` : '';
  const out = !attacker ? 'Nobody can act.' : attacker.death_save_due ? `${DYING_ERRORS.DUE}.` : attacker.unconscious ? `${GRAPPLE_ERRORS.UNCONSCIOUS}: no Action.` : '';
  const stops = gmPlays || out;
  const ambushed = ambushStops(encounter, attacker?.id, blast ? null : wide ? [...areaPick.hit] : target ? [target.id] : null); // #528
  // #602: the BODY a heavy exotic takes, and how it may be fired
  const shooter: Shooter = { body: (isPlayerAttacker ? status?.effective_stats?.BODY : attacker?.stats.BODY) ?? null, mounted: attacker?.mounted === true || (attacker !== undefined && attacker.defense_spot !== null) };
  const limited = activeKind === 'ranged' ? limitProblem(weaponFacts?.limits, { mode: burst ? 'autofire' : wide ? 'area' : 'single', aimed: isAimed(location), ...shooter, mounted: shooter.mounted || invWeapon?.vehicle !== undefined }) : null;
  /** The first reason why the button is off. */
  const why = stops || [
    ambushed && `${ambushed}.`,
    attacker?.no_action && `${INJURY_ERRORS.NO_ACTION}.`, // #533
    action.blocked && action.text,
    noDamage && 'This weapon has no damage dice in the catalog, so it cannot attack.',
    byRow && !usesBody && invWeapon?.shorted && `${WEAPON_ERRORS.SHORTED}.`,
    jammed && 'The weapon is jammed.',
    npcDropped && 'The weapon is not in their hand.',
    handsProblem && `${handsProblem}.`,
    isPlayerAttacker && activeKind === 'ranged' && invWeapon?.connection_problem && `${invWeapon.connection_problem}.`, // #605
    empty && (invWeapon?.battery ? 'The battery pack is empty: change it or let it recharge.' : 'It is empty: load it first.'),
    arrows?.length === 0 && 'You have no arrow to shoot.',
    limited && `${limited}.`,
    (burst || suppress) && burstProblem(invWeapon, burst ? invWeapon?.burst : undefined) && `${burstProblem(invWeapon, burst ? invWeapon?.burst : undefined)}.`,
    usesBody && bodyDice === null && "The damage of this attack needs the attacker's BODY.",
    needsSkillChoice && chosenSkill === '' && 'Choose the weapon skill.',
    ranged && (rows.length === 0 ? 'The range table is missing.' : !shot.row ? 'Choose the weapon type.' : !shot.band && `${RANGE_REQUIRED}.`),
    blast && encounter.blast && `${FIRE_ERRORS.BLAST_WAITS}.`,
    blast && coverProblem(areaPick, inArea) && `${coverProblem(areaPick, inArea)}.`,
    suppress && inArea.some((c) => areaPick.hit.has(c.id) && !areaPick.open?.has(c.id) && glassBetween(c, attacker)) && `${VEHICLE_TARGET_ERRORS.BEHIND}.`, // #593
    wide ? !blast && inFront.length === 0 && 'Say who is in the area.' : !target && 'Nobody to attack.', // a blast can go off where nobody stands
    closeUp && !inReach && `${CLOSE_ERRORS.OUT_OF_REACH}.`,
  ].find((r): r is string => typeof r === 'string' && r !== '') || '';

  // #468: the attacker's named terms (the server adds Aimed Shot itself and resolves condition values)
  const ownRoll = isPlayerAttacker || more === 'ambush'; // in an ambush the character rolls too, whoever was chosen
  const extras: RollExtras = useMemo(() => {
    const built = buildRequestTerms(picker.selected, picker.manual);
    const spend = ownRoll ? luckToSpend(luck, pool) : 0;
    if (!built.ok) return { terms: [], resolved: [], spend, error: built.error };
    try {
      return { terms: built.terms, resolved: [...resolveSituational(built.terms, conditions), ...luckTerms(spend)], spend, error: '' };
    } catch { // the catalog changed under the form; the server says so
      return { terms: built.terms, resolved: luckTerms(spend), spend, error: '' };
    }
  }, [picker, conditions, ownRoll, luck, pool]);

  // #599 (Core PDF p.347): what is loaded rolls a single shot again that barely misses, with Luck of its own
  const second = isPlayerAttacker && usesRange(activeKind) && mode === 'single' && !isAimed(location) ? (arrow ?? invWeapon)?.second : undefined;
  const secondPool = pool && { ...pool, left: pool.left - extras.spend };
  const secondLuck = second ? luckToSpend(luckAside, secondPool) : 0;

  // #582, #583: a drone or a fixed weapon attacks with its own weapons only
  const drone = defenses.find((d) => d.combatant_id === attacker?.id && d.weapons !== undefined);
  const arm = drone && droneWeapon(drone, droneArm);
  const grabbing = more === '' && kind === 'grab' && attacker !== undefined;
  const attacking = more === '' && !grabbing;
  const everybody = drone ? arm?.area !== undefined : wide && !grabbing;
  const pairFields = (
    <ActionPair>
      <PairFields live={actors} attacker={attacker} targets={targets} target={target} instead={more !== '' ? (more === 'moves' || more === 'drug' ? undefined : '') : everybody ? 'at everybody in the area' : undefined} setActor={setActor} setTarget={setTarget} />
    </ActionPair>
  );
  if (drone && attacker) {
    return (
      <>
        {pairFields}
        <DefenseAttack
          key={attacker.id} campaignId={campaignId} drone={drone} attacker={attacker} targets={targets} target={target}
          weapon={arm} onWeapon={setDroneArm} setLastResult={setLastResult} onAttacked={onAttacked}
        />
      </>
    );
  }

  const cannotGrab = grabStops(attacker, target, status);
  const cards: ActionCard[] = attacker ? [
    ...(isPlayerAttacker ? (invChoices === null ? legacyCards(legacyChoices, attacker, encounter.round, shooter) : weaponCards(invChoices, attacker, encounter.round, shooter))
      : (['ranged', 'melee', 'thrown'] as const).map((k): ActionCard => {
          const weapon = npcWeaponOf(k);
          const mine = k === 'thrown' && weapon === 'Grenade' ? null : npcWeaponFor(attacker, k);
          return {
            key: k, name: ATTACK_KIND_LABELS[k], info: weapon && weapon !== OTHER_WEAPON ? weapon : 'Weapon not named',
            left: !ride && k === activeKind ? leftOf(attacker, encounter.round, { kind: k, rof: weaponFacts?.rof }) : null,
            problem: mine?.jammed ? 'Jammed' : mine?.dropped ? 'Not in the hand' : undefined,
          };
        }).concat(weaponCards(rides, attacker, encounter.round, shooter))),
    ...unarmed.map((k): ActionCard => ({
      key: k, name: ATTACK_KIND_LABELS[k], info: (isPlayerAttacker ? bodyDamageDice(k, character, status) : unarmedDice(k, attacker.stats.BODY, npcArm)) ?? 'BODY not known',
      left: leftOf(attacker, encounter.round, { kind: k }),
    })),
    { key: 'grab', name: 'Grab', info: 'Hold them, or take what they hold', problem: cannotGrab ? `${cannotGrab}.` : undefined },
  ] : [];
  const onWeapon = byRow && hasWeapon && !(usesBody && !ways.includes(activeKind));
  const chooseCard = (key: string) => {
    setError(null);
    setMore('');
    const weapon = weaponKeys.find((k) => weaponKey(k) === key);
    setRideChoice(weapon === undefined || isPlayerAttacker || !attacker ? NO_RIDE : { of: attacker.id, key: weapon });
    if (weapon === undefined) return setKind(key as AttackKind | 'grab');
    setKind('');
    if (!isPlayerAttacker) return; // the skill chosen for a weapon typed in stays with that one
    if (weapon !== selectedKey) setChosenSkill('');
    setSelectedWeapon(weapon);
  };
  // #786: a weapon in hand that can fire so: the chosen one, else one that can do it now
  const firing = (m: 'suppressive' | 'shell'): { key: string; name: string; problem?: string } | undefined => {
    const named = namedWeapons(catalogWeapons, 'ranged').find((w) => w.name === npcWeaponOf('ranged'));
    const ofRows = (rows: readonly InventoryWeaponStatus[]) => rows.map((w) => ({ key: w.inventory_id, name: w.name, facts: w, problem: weaponProblem(w) ?? tooWeak(w, shooter) ?? ((m === 'suppressive' && burstProblem(w)) || undefined) }));
    const guns: { key: string; name: string; facts: Parameters<typeof fireModes>[0]; problem?: string }[] = !isPlayerAttacker
      ? (named ? [{ key: named.name, name: named.name, facts: named.facts, problem: npcWeaponFor(attacker, 'ranged')?.jammed ? 'Jammed' : npcWeaponFor(attacker, 'ranged')?.dropped ? 'Not in the hand' : undefined }] : []).concat(ofRows(rides))
      : invChoices === null ? legacyChoices.map((w) => ({ key: w.name, name: w.name, facts: w.facts, problem: w.facts.damage_missing ? 'No damage' : tooWeak(w.facts, shooter) }))
        : ofRows(invChoices);
    const able = guns.filter((w) => fireModes(w.facts).includes(m));
    return able.find((w) => w.key === selectedKey && !w.problem) ?? able.find((w) => !w.problem) ?? able[0];
  };
  const isMedtech = hasRole(isPlayerAttacker ? own?.character ?? character : record, 'Medtech') || attacker?.trauma_team === 'medic'; // #540, #542
  const [suppressor, shotgun] = [firing('suppressive'), firing('shell')];
  const sheet = { character: own?.character ?? character, chips: own?.skillChips ?? [], status };
  const inHand = isPlayerAttacker ? inOwnHand ?? [] : [];
  const others: ActionCard[] = attacker ? moreCards(attacker, {
    encounter, status, medtech: isMedtech, awareness: isPlayerAttacker ? awareness.view : null, coverage: traumaTier(sheet.character), weapons: inHand, moves: knownMoves(attacker, sheet).length, fire: { suppressive: suppressor, shell: shotgun }, defenses: { count: defenses.length, due: defenses.some((d) => d.ready || d.on) },
  }) : [];
  if (more !== '' && !others.some((c) => c.key === more)) setMore(''); // done with it, e.g. the one gun it was for is loaded
  const chooseMore = (key: string) => {
    setError(null);
    const gun = key === 'suppressive' ? suppressor : key === 'shell' ? shotgun : undefined;
    if (!gun || !attacker) return setMore(key as MoreKey);
    // Ways to fire that weapon: the attack is set up for it
    setMore('');
    setKind('ranged');
    if (isPlayerAttacker && gun.key !== selectedKey) setChosenSkill('');
    if (isPlayerAttacker) setSelectedWeapon(gun.key);
    setRideChoice(!isPlayerAttacker && rides.some((w) => w.inventory_id === gun.key) ? { of: attacker.id, key: gun.key } : NO_RIDE);
    setFire({ of: `${attacker.id}/ranged/${gun.key}`, mode: key as FireMode });
  };
  const moreNow = more !== '' ? more : grabbing ? '' : suppress ? 'suppressive' : shells ? 'shell' : '';
  const cardGroup = (
    <div className="space-y-2">
      <ActionCards cards={cards} value={more !== '' ? '' : kind === 'grab' ? 'grab' : onWeapon ? weaponKey(selectedKey) : activeKind} onChange={chooseCard} />
      <ActionCards id="more-action-label" label="More actions" compact cards={others} value={moreNow} onChange={chooseMore} />
    </div>
  );
  const luckStepper = ownRoll ? <LuckStepper pool={pool} points={luck} onChange={setLuck} disabled={loading} /> : null;
  const terms = picker.selected.length + (picker.manual.label.trim() !== '' || picker.manual.value.trim() !== '' ? 1 : 0);
  const modifierField = (
    <details className="text-xs">
      <summary className="w-fit cursor-pointer text-sm text-text-secondary">Modifiers: {terms === 0 ? 'none' : terms}</summary>
      <div className="mt-2 max-w-xl"><ModifierPicker state={picker} onChange={setPicker} /></div>
    </details>
  );
  /** After a request that carried Luck: what is left of it is read again. */
  const luckAsked = (spend: number) => {
    if (spend === 0) return;
    setLuck(0);
    setLuckAside(0);
    luckChanged(campaignId);
  };

  const runMore: MoreProps['run'] = async (work, spend = 0) => {
    setError(null);
    setLoading(true);
    try {
      const { text, result } = await work();
      showResult(result ?? null, text, campaignId, encounter.id);
      if (more === 'moves' || more === 'ambush' || more === 'facedown' || more === 'drug') setPicker(EMPTY_PICKER); // conditions belong to one roll
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      const dive = useNetrunningStore.getState();
      await Promise.all([onAttacked(), dive.state?.active ? dive.fetchState(campaignId) : undefined]).catch(() => undefined);
      setLoading(false);
      luckAsked(spend);
    }
  };

  // #521: on the ground, for whatever is set up
  const groundRows = onTheGround.map((w) => (
    <div key={w.inventory_id} className="flex items-center justify-between gap-2 text-sm">
      <span className="text-warning" role="status">{takenBy(w.taken_by) ? `${takenBy(w.taken_by)!.name} took ${w.name}: it takes a Grab to get it back.` : `${w.name} is on the ground.`}</span>
      {!takenBy(w.taken_by) && <Button variant="outline" size="sm" onClick={() => void pickUp(w.inventory_id)} disabled={loading || gmControlled}>Pick it up (Action)</Button>}
    </div>
  ));

  // #470: clearing a jam is an Action with no check (Core Rulebook PDF p.343)
  const handleClearJam = async () => {
    if (!attacker || !jammed) return;
    setError(null);
    setLoading(true);
    try {
      if (invWeapon) {
        await apiClient.post<ClearJamResult>('/api/game/clear-jam', { campaign_id: campaignId, inventory_id: invWeapon.inventory_id, ...(ride ? { combatant_id: attacker.id } : {}) });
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
      campaignId, encounterId: encounter.id, attackerId: attacker.id, kind: activeKind, damage, distance, modifiers, luck: spend, secondLuck,
      weaponSkill: activeKind === 'ranged' ? weaponSkill : undefined, weaponType: ranged && !shot.known ? rangeChoice.type : undefined,
      weaponName: npcWeapon?.grenade ? undefined : weaponName, weaponInventoryId: invWeapon?.inventory_id,
    }, inFront) : {
      campaign_id: campaignId, encounter_id: encounter.id, attacker_id: attacker.id, mode, targets: suppress ? inFront.map(({ id }) => ({ id })) : inFront,
      ...(invWeapon ? { weapon_inventory_id: invWeapon.inventory_id } : { weapon_name: weaponName }),
      ...(modifiers.length > 0 ? { modifiers } : {}), ...(spend > 0 ? { luck_spent: spend } : {}),
    });
    setPicker(EMPTY_PICKER);
    setArea({ of: '', pick: NOBODY });
    setLastResult(result, 'suppression' in result ? suppressionLogText(attacker.name, attackLabel, result) : areaLogText(attacker.name, attackLabel, result), campaignId, encounter.id);
    await onAttacked();
    if ('thrown' in result) setKind(''); // the next weapon in the list is not thrown unless somebody says so
    if (result.ammo) await refreshInventoryOf(status?.inventory_character_id);
  };

  const handleAttack = async () => {
    if (!attacker || why) return;
    const far = ranged ? rangeDistance(shot, rangeChoice) : undefined;
    if (far && !far.ok) {
      setError(far.error);
      return;
    }
    if (!fixedRange && !(damage === '' && !usesBody && weaponFacts?.no_damage) && !/^\d{1,2}d\d{1,2}$/.test(damage)) {
      setError('Damage must be dice such as 2d6');
      return;
    }
    if (extras.error) {
      setError(extras.error);
      return;
    }
    const { terms: modifiers, spend } = extras;
    setError(null);
    setLoading(true);
    try {
      if (wide) {
        await fireWide(modifiers, spend, far?.distance);
        return;
      }
      if (!target) return;
      const result = await apiClient.post<CombatResult>('/api/game/attack', attackBody({
        campaignId, encounterId: encounter.id, attackerId: attacker.id, targetId: target.id, kind: activeKind, damage,
        location, heldItem: heldItem?.value, weaponSkill: activeKind === 'ranged' ? weaponSkill : undefined, dodge, interpose, noGlass,
        cyberarm: npcArm, distance: far?.distance, weaponType: ranged && !shot.known ? rangeChoice.type : undefined, weaponName,
        modifiers, luck: spend, secondLuck, weaponInventoryId: byRow && !usesBody ? invWeapon?.inventory_id : undefined,
        arrowId: arrow?.item_id, autofire: burst, filled: filled && !wide,
      }));
      setPicker(EMPTY_PICKER); // conditions and the aim belong to one roll
      setLocation('body');
      if (result.thrown) setKind(''); // #497: the next weapon in the list is not thrown unless somebody says so
      setLastResult(result, attackLogText(result, attacker.name, target.name, attackLabel, aimText(location)), campaignId, encounter.id);
      await onAttacked();
      if (result.ammo || result.thrown || result.dropped || result.dropped_by_injury) await refreshInventoryOf(status?.inventory_character_id); // the round is gone, or something left the hand
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Attack failed');
      // A refusal (e.g. a jam or an unequip elsewhere) may mean the weapon list changed
      await onAttacked().catch(() => undefined);
    } finally {
      setLoading(false);
      luckAsked(spend + secondLuck);
    }
  };

  // The chance, by the same plan as the server's (#785)
  const roll = {
    attackKind: activeKind, location, dodge, interpose, unseen: surprised, modifiers: extras.resolved,
    afraid: isAfraid(encounter.fears, attacker?.id, wide ? [...areaPick.hit] : target ? [target.id] : []), skill: rolledSkill || undefined, level, mode: gearMode, weaponBonuses,
    second: second && { by: second.by, bonus: second.adds + secondLuck },
    quality: usesBody ? undefined : byRow ? invWeapon?.quality ?? (legacyWeapon?.catalogName ? legacyWeapon.facts.quality : undefined) : npcOwn?.quality,
    distance: distance?.ok ? distance.distance : undefined, dv: shot.band?.dv ?? undefined,
    hurtHand: usesBody || !attacker ? false : invWeapon ? invWeapon.hurt_hand === true
      : namedHurtHand(catalogWeapons, weaponName ?? (ranged && !shot.known ? rangeChoice.type : undefined), (isPlayerAttacker ? status?.effective_stats?.BODY : attacker.stats.BODY) ?? null, isPlayerAttacker ? status?.critical_injuries ?? [] : attacker.critical_injuries),
  };
  const meleeOdds = (behind: boolean): Odds | null => (!attacker || !target ? null : extras.error ? { missing: extras.error } : attackOdds(attacker, target, { // #611
    attackKind: 'melee', location: 'body', dodge: false, interpose: behind, unseen: isUnseen(encounter, target.id), modifiers: extras.resolved, afraid: isAfraid(encounter.fears, attacker.id, [target.id]),
    skill: 'Melee Weapon', level: attackSkillLevel('melee', undefined, attackerSkills), mode: 'single', hurtHand: status?.hurt_hand === true,
  }, encounter.combatants, defenses, facts));
  const areaDv = shells ? SHELL.dv : roll.dv;
  const odds: Odds | null = !attacker || (!wide && !target) || suppress ? null
    : extras.error ? { missing: extras.error }
      : needsSkillChoice && chosenSkill === '' ? { missing: 'Choose the weapon skill' }
        : wide ? (areaDv === undefined ? { missing: 'Choose the distance' } : areaOdds(attacker, { ...roll, dv: areaDv }, facts))
          : attackOdds(attacker, target!, roll, encounter.combatants, defenses, facts);
  const stop = why || statProblem(odds);
  const left = attacker && !stop ? leftOf(attacker, encounter.round, { kind: activeKind, rof, aimed: isAimed(location) }) : null;
  const goLabel = suppress ? 'Suppressive Fire'
    : `${shells ? 'Fire the shell' : blast ? (thrown ? 'Throw it' : 'Fire it') : `${burst ? 'Burst at' : VERBS[activeKind]} ${target?.name ?? '—'}`}${left === null ? '' : ` (${left} left)`}`;

  const reachField = (label: string) => (
    <div className="space-y-1">
      <span className="text-xs text-muted-foreground">Distance</span>
      <label className="flex h-9 items-center gap-2 text-sm">
        <Checkbox checked={inReach} onCheckedChange={(v) => setReach({ of: pair, ok: v === true })} />
        {label}
      </label>
    </div>
  );

  return (
    <>
      {pairFields}
      {attacking && (
        <ActionBar>
          <ChanceLine odds={odds} other={suppress ? { need: 'Each of them rolls', numbers: 'REF + Autofire against WILL + Concentration' } : undefined} />
          {luckStepper}
          <GoButton label={goLabel} why={stop} busy={loading} onClick={() => void handleAttack()} />
        </ActionBar>
      )}
      {more !== '' && attacker ? (
        <div data-more={more} className="min-h-28 space-y-3">
          <MoreAction
            key={more} which={more} campaignId={campaignId} encounter={encounter} status={status} sheet={sheet} actor={attacker} target={target} weapons={inHand} weaponId={selectedKey}
            card={others.find((c) => c.key === more)} out={out} gm={gmPlays} used={actionNow(attacker.turn_action, encounter.round) !== null ? `${ATTACK_ERRORS.USED}.` : ''}
            extras={extras} luck={luckStepper} busy={loading} run={runMore} meleeOdds={meleeOdds}
          />
        </div>
      ) : <div className="grid items-start gap-3 @3xl:grid-cols-2">
        {grabbing ? reachField('The one to grab is within reach (2 m/yds)') : ranged && rows.length > 0 ? (
          <DistancePicker
            rows={rows} view={shot} choice={rangeChoice} lost={said && !reaches && shot.row !== undefined}
            onType={(type) => { setRangeType(new Map(rangeType).set(weaponOf, type)); setRange({ of: pair, band: '', to: 0, exact: '' }); }}
            onBand={(b) => setRange({ of: pair, band: String(b.from), to: b.to, exact: '' })} onExact={(exact) => setRange({ ...range, exact })}
          />
        ) : ranged ? (
          <CatalogNotice availability={catalogAvailability(catalogStatus, catalogVersion, rows)} label="range table" />
        ) : closeUp && reachField('The target is within reach (2 m/yds)')}
        {!grabbing && !wide && !noDamage && (
          <Chips
            id="attack-location-label" label="Aim at" value={location} onChange={setLocation}
            chips={ATTACK_AREAS.filter((a) => target === undefined ? a !== 'weak_point' : areaProblem(a, target) === null).map((a) => ({ value: a, label: AREA_LABELS[a], sub: isAimed(a) ? '-8' : 'not aimed', off: aimOff(a) }))}
          />
        )}
      </div>}
      {wide && attacking && (
        <AreaTargets
          cover={blast} shield={!suppress} attacker={attacker}
          label={blast ? `In the blast: within the ${BLAST_AREA} by ${BLAST_AREA} m/yds around the aimed-at square` : suppress ? SUPPRESSION_LABEL : `In front, within ${SHELL.range} m/yds and in sight (DV ${SHELL.dv})`} targets={inArea} canDodge={canLeave} value={areaPick}
          note={suppress ? willNote : undefined}
          onChange={(pick) => setArea({ of: weaponOf, pick })}
        />
      )}
      {cardGroup}
      {more !== '' ? null : grabbing ? (
        <GrabAction
          campaignId={campaignId} encounter={encounter} status={status} facts={facts} attacker={attacker} target={target} stops={stops} inReach={inReach} extras={extras}
          luck={luckStepper} busy={loading} setBusy={setLoading} setError={setError} onDone={onAttacked} onRefused={luckAsked}
          onRolled={(spend) => { setPicker(EMPTY_PICKER); luckAsked(spend); }}
        />
      ) : (
        <>
          {isPlayerAttacker && weaponKeys.length === 0 && (
            <p className="text-sm text-muted-foreground">No equipped weapons: unarmed attacks only. Equip a weapon on the character sheet for weapon attacks.</p>
          )}
          <div className="grid items-end gap-3 @3xl:grid-cols-2">
            {onWeapon && ways.length > 1 && (
              <Chips id="attack-way-label" label={`With ${attackLabel}`} columns="grid-cols-3" value={activeKind} onChange={setKind} chips={ways.map((k) => ({ value: k, label: WAY_LABELS[k] ?? ATTACK_KIND_LABELS[k] }))} />
            )}
            {modes.length > 1 && (
              <Chips id="attack-fire-label" label="Fire mode" columns="grid-cols-3" value={mode} onChange={(m) => setFire({ of: weaponOf, mode: m })} chips={modes.map((m) => ({ value: m, ...FIRE_CHIPS[m], ...(m === 'autofire' && weaponFacts?.burst !== undefined ? { sub: `${weaponFacts.burst} rounds` } : {}) }))} />
            )}
            {npcChoices.length > 0 && (
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground" id="attack-npc-weapon-label">Weapon</label>
                <Select value={npcWeapon?.name ?? OTHER_WEAPON} onValueChange={(v) => { setNpcWeapons(new Map(npcWeapons).set(npcKey, v)); setChosenSkill(''); }}>
                  <SelectTrigger aria-labelledby="attack-npc-weapon-label"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={OTHER_WEAPON}>Other (type it in)</SelectItem>
                    {npcChoices.map((w) => <SelectItem key={w.name} value={w.name}>{w.name} ({w.facts.damage ?? 'no damage'})</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            {needsSkillChoice && (
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground" id="attack-skill-label">Weapon skill</label>
                <Select value={chosenSkill} onValueChange={setChosenSkill}>
                  <SelectTrigger aria-labelledby="attack-skill-label" aria-required="true"><SelectValue placeholder="Choose a skill" /></SelectTrigger>
                  <SelectContent>
                    {RANGED_WEAPON_SKILLS.map((name) => <SelectItem key={name} value={name}>{name} ({attackSkillLevel('ranged', name, attackerSkills)})</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            {asksDamage && (
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground" htmlFor="attack-damage">Weapon damage</label>
                <Input id="attack-damage" value={damageText} onChange={(e) => setDamageText(e.target.value)} maxLength={5} placeholder="2d6" />
              </div>
            )}
            {location === 'held_item' && heldItem && (
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground" id="attack-held-label">Item</label>
                <Select value={heldItem.value} onValueChange={setHeldChoice}>
                  <SelectTrigger aria-labelledby="attack-held-label"><SelectValue /></SelectTrigger>
                  <SelectContent>{held.map((i) => <SelectItem key={i.value} value={i.value}>{i.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
          </div>

          {jammed && (
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-warning" role="status">Weapon jammed: clearing it takes an Action.</span>
              <Button variant="outline" size="sm" onClick={() => void handleClearJam()} disabled={loading || gmControlled}>Clear Jam (Action)</Button>
            </div>
          )}
          {npcDropped && (
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-warning" role="status">{takenBy(npcOwn?.taken_by) ? `${takenBy(npcOwn?.taken_by)!.name} took the weapon: it takes a Grab to get it back.` : 'The weapon is on the ground.'}</span>
              {!takenBy(npcOwn?.taken_by) && <Button variant="outline" size="sm" onClick={() => void pickUp()} disabled={loading}>Pick it up (Action)</Button>}
            </div>
          )}
          {activeKind === 'ranged' && invWeapon?.rounds && status?.inventory_character_id && (
            <MagazineLine
              key={invWeapon.inventory_id} characterId={status.inventory_character_id} weaponId={invWeapon.inventory_id} disabled={gmControlled || loading}
              rounds={invWeapon.rounds} loaded={invWeapon.loaded} loads={invWeapon.loads} reload={invWeapon.reload} battery={invWeapon.battery}
              combatantId={ride && attacker?.id} why={reloadProblem(invWeapon, attacker, encounter.combatants)}
            />
          )}
          {activeKind === 'ranged' && weaponFacts?.filling !== undefined && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={filled} disabled={loading} onCheckedChange={(v) => setFilledOf(v === true ? weaponOf : '')} />
              Filled with {weaponFacts.filling}: a hit takes SP off the armor there
            </label>
          )}
          {activeKind === 'ranged' && weaponFacts?.limits?.mountable && !invWeapon?.vehicle && attacker && attacker.defense_spot === null && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={attacker.mounted === true} disabled={loading}
                onCheckedChange={(v) => { setCondition(campaignId, attacker.id, { mounted: v === true }).catch((err: unknown) => setError(err instanceof Error ? err.message : 'Failed')); }}
              />
              It is mounted (takes BODY {weaponFacts.limits.min_body} otherwise)
            </label>
          )}
          {!isPlayerAttacker || activeKind !== 'melee' || !invWeapon?.key || !status?.inventory_character_id ? null : (
            <KeyLine characterId={status.inventory_character_id} weaponId={invWeapon.inventory_id} isSet={invWeapon.key === 'set'} disabled={gmControlled || loading} />
          )}
          {byRow && activeKind === 'ranged' && invWeapon?.untracked && (
            <p className="text-xs text-muted-foreground" role="status">The app does not track the ammunition of this weapon: count its shots with the GM.</p>
          )}
          {arrow && arrows && (
            <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              Arrow
              <select className="border border-border bg-transparent py-1 pl-2 pr-8 text-xs" value={arrow.name} onChange={(e) => setArrowChoice(e.target.value)}>
                {arrows.map((a) => <option key={a.name} value={a.name}>{a.name} ({a.rounds})</option>)}
              </select>
              No Reload needed.
            </label>
          )}
          {second && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>{arrow?.name ?? invWeapon?.loaded ?? attackLabel}: a miss by {second.by} or less is rolled once more, with 1d10 + {second.adds} and only the Luck you put aside now.</span>
              {pool && <LuckStepper second pool={secondPool} points={secondLuck} onChange={setLuckAside} disabled={loading} />}
            </div>
          )}
          {empty && !invWeapon?.rounds && invWeapon && status?.inventory_character_id && (
            <LoadGun
              key={invWeapon.inventory_id} disabled={gmControlled} campaignId={campaignId} characterId={status.inventory_character_id} gun={invWeapon}
              onLoaded={async () => { await onAttacked(); await refreshInventoryOf(status.inventory_character_id); }}
            />
          )}

          {canDodge && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={dodge} onCheckedChange={(v) => setAvoid(v === true ? 'dodge' : null)} />
              The target dodges (DEX + Evasion + 1d10 replaces the DV of the range table)
            </label>
          )}
          {shield && (
            <InTheWay
              shield={shield} problem={cannotShield} checked={interpose} onChange={(on) => setAvoid(on ? 'shield' : null)}
              nameOf={(id) => encounter.combatants.find((c) => c.id === id)?.name}
            />
          )}
          {glass && <BehindGlass glass={glass} open={noGlass} onChange={(open) => setOpenFor(open ? target?.id : undefined)} />}
          {activeKind === 'brawling' && !isPlayerAttacker && attacker && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={npcArm}
                onCheckedChange={(v) => setNpcArms((arms) => new Set(v === true ? [...arms, attacker.id] : [...arms].filter((id) => id !== attacker.id)))}
              />
              {attacker.name} has a Cyberarm
            </label>
          )}
        </>
      )}
      {more !== 'pick_up' && groundRows}
      {(more === '' || more === 'moves' || more === 'ambush' || more === 'drug') && modifierField}
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}

      {attacking && (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>
            Roll: {statName} {statValue ?? '—'} + {skillName || '—'} lv {level}{chip ? ` + ${chip.value} (Skill Chip)` : ''}. Damage: {shownDamage}
            {activeKind === 'brawling' ? ' (from BODY, at least 2d6 with a Cyberarm)' : usesBody ? ' (from BODY)' : ''}.
          </p>
          {!action.blocked && action.text && <p role="status">{action.text}</p>}
          {derivedLine && <p role="status">{derivedLine}</p>}
          {bonusLine && <p role="status">{bonusLine}</p>}
          {isPlayerAttacker && activeKind === 'ranged' && !suppress && invWeapon?.smartgun && !invWeapon.connection_problem && <p role="status">{smartgunText(invWeapon.smartgun)}</p>}
          {isPlayerAttacker && attacker?.grapple && <p role="status">In a Grapple: {GRAPPLE_PENALTY} to the attack.</p>}
          {!byRow && attacker?.grapple && !usesBody && !npcWeapon && <p role="status">The app does not know whether this weapon needs two hands. Nobody in a Grapple can use one that does.</p>}
          {!ambushed && surprised && <p role="status">{target?.name} does not sense this attack: no dodge{steered ? ' of their own' : ''}, no shield{closeUp && !steered ? ', and a Melee Attack lands' : ''}. At 0 HP from a silent weapon their Death Save fails at once{!byRow && activeKind === 'ranged' && !npcWeapon ? '; a typed ranged weapon counts as silent only with Archery' : ''}.</p>}
          {isPlayerAttacker && needsSkillChoice && <p role="status">{weaponSkillNotice(legacyWeapon?.listed === true)}</p>}
          {suppress && targets.some((c) => shieldUp(c.shield)) && <p role="status">{SHIELD_ERRORS.BEHIND}.</p>}
          {isAimed(location) && <p>Aimed Shot: -8 to hit, a whole Action. {aimEffect(location, target, attacker)}</p>}
          {burst && <p>{FIRE_ERRORS.AIMED}. A hit does 2d6, times how far it beats the DV (at most x{weaponFacts?.autofire}).</p>}
          {shells && <p>A shell cannot be aimed. One roll; everybody it hits takes the same damage on the body.</p>}
          {suppress && <p>REF + Autofire against the WILL + Concentration of each of them. Nobody is hurt; whoever loses has to get to cover.</p>}
          {blast && <p>Aimed at a place, never at a person. One roll of the damage for everybody in it, on the body; cover holds unless the damage destroys it. A miss still goes off, where the GM says.</p>}
          {vehicle && <p role="status">{steered ? '' : `A vehicle cannot dodge${closeUp && !(location === 'weak_point' && target?.vehicle?.moving) ? ': a Melee Attack lands' : ''}. `}{ridersOf(target!.id, live).length > 0 ? 'Who is inside is a target of their own.' : ''}</p>}
          {lamed && !surprised && !steered && <p role="status">An injury keeps {target?.name} from dodging{closeUp ? ': a Melee Attack lands' : ''}.</p>}
          {inStasis && <p>In stasis: the {inStasis.name} (HP {inStasis.hp}/{inStasis.max}) takes the hit.</p>}
          {steered && !interpose && <p role="status">{target?.steered_by?.name} steers the bike and dodges for everybody on it{closeUp ? ': DEX + Evasion + 1d10, ties go to them' : ''}.</p>}
          {closeUp && !interpose && !surprised && !helpless && !steered && <p>The target defends with DEX + Evasion + 1d10; ties go to the defender.</p>}
          {(activeKind === 'melee' || activeKind === 'martial_arts') && <p>Melee Weapon and Martial Arts attacks ignore half the target&apos;s SP (rounded up).</p>}
        </div>
      )}
    </>
  );
}
