import { frameEffect, type FrameView } from '../../../shared/data/linearFrame.js';
import { MARKET_ERRORS } from '../../../shared/rules/market.js';
import { STAT_BLOCK_ERRORS, freeName, fromRecord, npcTemplates, templateNamed, type BlockRequest, type NpcTemplate } from '../../../shared/combat/statBlocks.js';
import { GROUP_LIMITS, buildGroup, groupSize, type GroupSpec, type StoredGroup } from '../../../shared/combat/encounterGroup.js';
import { blockCatalog } from '../blockCatalog.js';
import { STASIS_ERRORS, STASIS_SKILL, chargesLeft, deviceText, isDeviceBroken, readStasis, stasisIn, stasisLevel, type Stasis, type StasisRequest } from '../../../shared/combat/stasis.js';
import type { StasisGearView, StasisResult } from '../../../shared/types/combat.js';
import { hasRole, isRole, rankIn, ROLE_RANK_ERRORS } from '../../../shared/rules/roleRanks.js';
import { dislikes, IMPACT_ERRORS, IMPACT_ROLE, impactDvs } from '../../../shared/rules/charismaticImpact.js';
import type { ImpactOutcome, ImpactRequest } from '../../../shared/rules/charismaticImpact.js';
import { hasRoleCheck } from '../../../shared/types/character.js';
import type { CyberpunkRole } from '../../../shared/types/character.js';
import { npcAbilityRank, type NpcRole } from '../../../shared/data/npcRole.js';
import {
  consignmentFee, consignmentRates, cutRange, lessCut, SALE_ERRORS, saleText, type Haggle, type HaggleSide, type SaleOrder, type SaleResult,
} from '../../../shared/rules/selling.js';
import { OTHER_ACTION, actionNow, attackRof, type Rof } from '../../../shared/combat/attackAction.js';
import { AMBUSH_ERRORS, isSilent, notices, notYet } from '../../../shared/combat/ambush.js';
import { RANGE_ERRORS, bandAt, rangeNamesOf, rangeRowByLabel, rangeRowFor, throwRow } from '../../../shared/combat/rangeTable.js';
import { actionTaken } from '../../../shared/netrunning/rules.js';
import { readRecovery, THERAPY_HOURS, therapyForGM, type TherapyOrder } from '../../../shared/rules/therapy.js';
import { SCULPT_FAILED_HOURS, SCULPT_HOURS, sculptForGM, type SculptOrder } from '../../../shared/rules/bodysculpt.js';
import { CONTROL_ERRORS } from '../../../shared/rules/cyberpsychosis.js';
import { readHumanityLossFence, TRAUMA_ERRORS, traumaForGM, traumaRow, traumaTaken } from '../../../shared/rules/trauma.js';
import type { Side } from '../../../shared/data/cyberwareInstall.js';
import { HARVEST_ERRORS, harvestForGM, harvestPast, readHarvestFence, type HarvestPiece, type HarvestRecord } from '../../../shared/rules/harvest.js';
import { SURGERY_FAILED_HOURS, SURGERY_HOURS, type SurgeryOrder } from '../../../shared/rules/surgery.js';
import type { HarvestResult, InstallResult, SculptResult, TherapyResult, TraumaResult } from '../../../shared/types/humanity.js';
import { boosterTerms } from '../../../shared/netrunning/programEffects.js';
import { DECK_ERRORS, suitInUse } from '../../../shared/netrunning/deck.js';
import { isBurning } from '../../../shared/netrunning/rules.js';
import type { InterfaceAbility } from '../../../shared/netrunning/programEffects.js';
import path from 'path';
import { randomUUID } from 'crypto';
import Ajv from 'ajv';
import { CampaignManager } from '../campaign/CampaignManager.js';
import { DatabaseService } from '../database/sqlite.js';
import { updateJson, readJson } from '../../utils/json.js';
import { AppError, ValidationError, NotFoundError, ConflictError } from '../../../shared/errors.js';
import { WorldStateSchema } from '../../../shared/schemas/world-state.js';
import type { Ammunition, Armor, Skill, Weapon } from '../../../shared/types/gamedata.js';
import type { WorldState } from '../../../shared/types/session.js';
import type { NetrunState } from '../../../shared/types/netrun.js';
import type { ActiveCriticalInjury } from '../../../shared/types/character.js';
import type {
  AreaAttackResult, AreaTargetResult, SuppressionResult, SuppressionRoll,
  CombatResult,
  DeathSaveResult,
  HealResult,
  RepairResult,
  CombatStatus,
  DamageBreakdown,
  AttackResolution,
  TreatInjuryResult,
  RestResult,
  PassTimeResult,
  StabilizeResult,
  CombatantView,
  DefenseResolution,
  EncounterView,
  ClearJamResult,
  SkillRollResponse, OpponentRoll,
  NpcWeaponKind, NpcWeapons, ResistOutcome, AmbushResult, GrabResult, GrappleResult, SpecialMoveResult, ArmorSpChange, ShieldView,
  BlastView,
  DoseResult, DrugEndResult, FallCheck, FallResult, HazardResult, RamHit, RamResult, SpikeResult,
} from '../../../shared/types/combat.js';
import { effectiveSp as effectiveArmorSp } from '../../../shared/combat/armorSources.js';
import type { ArmorLocation, ArmorSource } from '../../../shared/combat/armorSources.js';
import { safeNumber } from '../../../shared/utils/math.js';
import { LivingService } from '../inventory/LivingService.js';
import { readLiving } from '../../../shared/rules/living.js';
import { chargedDv, TIER_TEXT } from '../../../shared/rules/traumaTeam.js';
import { CALL_ERRORS, callProblem, isHurt, leaveProblem, traumaTeam, type TraumaCallResult } from '../../../shared/combat/traumaCall.js';
import { marketAfterHours } from '../../../shared/rules/nightMarket.js';
import { comeDue } from '../../../shared/rules/consequences.js';
import { addHours, CLOCK_ERRORS, dateOf, hoursUntil } from '../../../shared/rules/calendar.js';
import type { DeathSaveRoll } from '../../../shared/rules/settlement.js';
import type { LivingEvent } from '../../../shared/rules/livingEvents.js';
import { HUSTLE_HOURS, JOB_ERRORS, hustleFor, hustleResult } from '../../../shared/rules/jobs.js';
import { rollPool, rollDamage, rollDice, rollD6, rollD10, checkAgainstDV } from '../../../shared/dice/index.js';
import {
  COMBATANT_LIMITS, CPR_STATS, DODGE_MIN_REF, ENCOUNTER_ERRORS, TURN_ERRORS, RANGED_WEAPON_SKILLS, WEAPON_ERRORS, attackSkillLevel, attackStatName,
  cleanCombatantSkills, cleanCombatantStats, npcArmorSources, skillLookupFromList, skillLookupFromMap,
} from '../../../shared/combat/combatants.js';
import { effectiveStat, weaponRowFacts, type EffectiveStatContext } from '../../../shared/combat/derivedStats.js';
import { readAmmoEffect, readAmmoNeeds, weaponEffect, type AmmoEffect, type WeaponDamage, type Resisted, type ResistedDamage, type SecondChance } from '../../../shared/combat/ammoEffects.js';
import { CYBERWEAPON_ERRORS, classWeapon, namedWeapon } from '../../../shared/data/cyberweapon.js';
import type { DefenseArm, TrapEffect } from '../../../shared/netrunning/defenseStats.js';
import { defensePool } from '../../../shared/netrunning/defenses.js';
import { breathUntil, diceText, fireDamage, hazardDice, HAZARD_ERRORS, readDice, vacuumKills, VACUUM_STATS, withoutVacuum, withVacuum, type HazardName, type HazardRequest } from '../../../shared/combat/hazards.js';
import { vehicleKey } from '../../../shared/combat/vehicleTarget.js';
import { seatProblem, workProblem, type GunPlace } from '../../../shared/combat/vehicleGunner.js';
import { VEHICLE_WEAPON_ERRORS } from '../../../shared/data/vehicleWeapons.js';
import { canJumpAside, crewOf, DODGE_SKILL, goesOn, RAM_ERRORS, ramKind, ramProblem, ramText, type RamRequest } from '../../../shared/combat/ramming.js';
import { FALL_ERRORS, FALL_SKILL, fallText, fallTimes, type FallRequest } from '../../../shared/combat/falling.js';
import { DOSE_ERRORS, doseRule, doseText, readDrugged, RESIST_SKILL, type DoseRequest, type Drugged, type DrugEndRequest } from '../../../shared/combat/doses.js';
import { afterHours, dosedText, DRUG_ERRORS, drugOverText, readActiveDrugs, withAddiction, withDose, type ActiveDrug, type Dosed, type DrugOver, type DrugRequest, type StreetDrug, type StreetDrugView } from '../../../shared/rules/streetDrugs.js';
import { readAddictions, SHEET_LIMITS } from '../../../shared/data/sheetNotes.js';
import { tell, toldForGM } from '../../../shared/utils/toldOnce.js';
import { capCodePoints } from '../../../shared/utils/displayText.js';
import { EXPOSURE_ERRORS, exposureDice, readExposure, weatherOf, type ExposureDone, type Weather } from '../../../shared/combat/exposure.js';
import { readTimedPenalties, type TimedPenalty } from '../../../shared/combat/timedPenalties.js';
import { carriedDamage, effectiveBody, healCarried, type BodyEffect } from '../../../shared/rules/derived.js';
import { DAMAGE_ROUTE_ERRORS } from '../../../shared/combat/damageErrors.js';
import type { WeaponQuality, WeaponRowFacts } from '../../../shared/combat/derivedStats.js';
import type { CprStat, DefenseMode, SkillLookup } from '../../../shared/combat/combatants.js';
import { asObject, parseJsonObject, ownValue } from '../../../shared/utils/rawObject.js';
import { EncounterService } from './EncounterService.js';
import { ENEMY_TURN_ERRORS, type EnemyTurn, type EnemyTurnView } from '../../../shared/combat/enemyTurn.js';
import { newestGmMessage } from '../chat/gmReply.js';
import {
  afterCare, HOSPITAL_ERRORS, HOSPITAL_LIMITS, HOSPITAL_TREATMENT_HOURS, hospitalBill, hospitalView, priceService, readServiceOffer, servicePast, serviceText,
  SERVICE_ERRORS, type HospitalCare, type HospitalCareResult, type HospitalCheckout, type ServiceOffer,
} from '../../../shared/rules/services.js';
import {
  addFear, choosesNow, cleanName, FACEDOWN_ERRORS, facedownView, fears as anyFear, fearTerm, isAfraid, loserOf, outcomeOf, readFacedownCall, signedReputation,
  type ChoiceRequest, type Facedown, type FacedownCall, type FacedownRequest, type FacedownRoll, type FacedownSide, type FacedownState, type FacedownView, type Opponent, type OverRequest,
} from '../../../shared/combat/facedown.js';
import { readReputation } from '../../../shared/rules/reputation.js';
import { asOpponent, aside, diceStream } from '../../utils/turnDice.js';
import type { NpcHitUpdate, TurnKey } from './EncounterService.js';
import { buildAppliedModifiers, resolveSkillRoll, type ModifierContext } from '../rolls/modifierPipeline.js';
import type { SkillRollResult } from '../rolls/modifierPipeline.js';
import {
  defensePlan, npcAttackerSide, npcSide, planAttack, viewWound, type AttackRollProblem, type AttackerSide, type DefenderSide, type Pool,
} from '../../../shared/combat/attackRoll.js';
import { buildSkillCatalogMap, isSpecialisationBase, normSkillName, parseSpecialised, resolveCatalogSkill } from '../../../shared/rules/improvement.js';
import { dedupNameKey } from '../../../shared/types/gamedata.js';
import { isValidHumanity, parseHumanityLoss } from '../../../shared/rules/humanity.js';
import { combineTerms, sumModifiers } from '../../../shared/dice/modifiers.js';
import type { RollModifier } from '../../../shared/dice/modifiers.js';
import type { RngFn } from '../../../shared/dice/index.js';
import { OPPOSED_ERRORS, opposedSide, playerWinsOpposed, shownName } from '../../../shared/dice/opposed.js';
import type { OpposedRequest } from '../../../shared/dice/opposed.js';
import {
  ACTION_STAT_ERRORS,
  parseTreatmentOptions,
  type TreatmentOption,
  woundState,
  stabilizationDv,
  AID_ERRORS,
  clampInt,
  injuryEffectActive,
  deathSavePenalty,
  MAX_INJURY_PENALTY,
  MAX_RUNNING_PENALTY,
  hasCyberarm,
  hasEnhancedAntibodies,
  woundActionPenalty,
  initiativeRef,
  CRITICAL_BONUS_DAMAGE,
  ROUNDS_PER_MINUTE,
  STABILIZE_SKILLS,
  TREATMENT_KINDS,
  npcWeaponKind,
  usesRange, STABILIZATION_LOST } from '../../../shared/combat/rules.js';
import type { AttackKind, StabilizeSkill, TreatmentKind, WoundState } from '../../../shared/combat/rules.js';
import { MAGAZINE_ERRORS, ammoName, isShell } from '../../../shared/data/magazine.js';
import { AUTOFIRE_DICE, AUTOFIRE_SKILL, BURST_ROUNDS, FIRE_ERRORS, SHELL, SUPPRESSION, autofireProblem, autofireTimes, tooFewText, type AreaMode } from '../../../shared/combat/fireModes.js';
import { EXOTIC_ERRORS, limitProblem, type ShotLimits } from '../../../shared/combat/exoticRules.js';
import { blastView, coverLeft, type Blast, type WaitingBlast } from '../../../shared/combat/blast.js';
import { AIM_ERRORS, areaProblem, hasWholeLeg, hitLocation, isAimed, isAreaWeapon, isBrokenLeg, type AttackArea } from '../../../shared/combat/aimedShot.js';
import type { SpecialMoveRow } from '../../../shared/types/gamedata.js';
import { MOVE_ERRORS, SPECIAL_MOVES, formSkill, isMeleeAttack, isStrike, moveProblem, type SpecialMoveId } from '../../../shared/combat/specialMoves.js';
import { SHIELD_ERRORS, shieldUp } from '../../../shared/combat/shield.js';
import { isBoosted, isWreck, rowStartProblem, steererOf, VEHICLE_TARGET_ERRORS, glassBetween, vehicleOf, type GlassView, WEAK_POINT, type NewVehicle } from '../../../shared/combat/vehicleTarget.js';
import { KIT_ERRORS } from '../../../shared/data/vehicleKit.js';
import { spikeText, STRIP_ERRORS, trailProblem, type StripRequest } from '../../../shared/combat/spikeStrip.js';
import { DRIVING_ERRORS, nosText, vehicleMove, wheelHands, wheelPlugs } from '../../../shared/combat/driving.js';
import { CLOSE_ERRORS, canHold, grabHurtHand, handsFree, isUnarmed, namedHurtHand, unarmedDice, type WeaponHold } from '../../../shared/combat/closeCombat.js';
import { CARE_DONE_MAX, CARE_ERRORS, CARE_SKILLS, CARE_TIME, careForGM, careOptions, knowsSkill, treaterNumbers, type CareDone, type CareSkill, type HelperSkill, type TreaterRecord, careName, isInFight } from '../../../shared/combat/care.js';
import { DYING_ERRORS, UNCONSCIOUS_MINUTES, deathOf, type DeathCause } from '../../../shared/combat/dying.js';
import { endsWithTime, readStreetEncounter, tableAt } from '../../../shared/combat/encounterRoll.js';
import { POLICE_DIE, policeCall, policeDue, policeGroups, policeHere, policeLines, policeRow } from '../../../shared/combat/corpPolice.js';
import { currentPlace } from '../../../shared/rules/places.js';
import { cannotDodge, headMultiplier, hurtByMoving, isSense, readInjuryEffects, stoppedByMoving, withLegsOut, type Involves } from '../../../shared/combat/injuryEffects.js';
import { INJURY_ERRORS, injurySide, injuryTitle, openSides, whatFalls, type Held, type InjurySide } from '../../../shared/combat/injuredParts.js';
import { canSuffer, isSuffered, withInjuries } from '../../../shared/combat/injuries.js';
import { BATTERY_ERRORS } from '../../../shared/data/battery.js';
import { GRAPPLE_ERRORS, KNOCKOUT_CHOKES, chokeSpares, npcHands, isHumanShield, shieldProblem, type GrabGoal, type GrappleAct } from '../../../shared/combat/grapple.js';
import type { GameDataService } from '../GameDataService.js';
import { spendLuck } from '../rolls/luckPool.js';
import { REPLACEMENT_ERRORS, SHORTED_ERRORS, injuredCyberware, lostPartFoundation, lostPartHasSide, readReplacement, readShorted, settledShorted, type InjuredCyberware } from '../../../shared/data/cyberwareCondition.js';
import { vehicleState, type VehicleHit, type WindowHit } from '../../../shared/data/vehicleState.js';
import { MELEE_CLASSES } from '../../../shared/data/catalogGuards.js';
import { NO_EFFECTS, readUpgradeEffect, type VehicleLock, type VehicleSwitch } from '../../../shared/data/vehicleEffects.js';
import { isUpgradeRow } from '../../../shared/data/vehicleUpgrades.js';
import { LOCK_SKILL, SECURITY_ERRORS, SPOT_SKILL, ejectText, lockText, spotText, type EjectResult, type LockRequest, type LockResult, type SpotRequest, type SpotResult, type VehicleCheck } from '../../../shared/combat/vehicleSecurity.js';
import { REPAIR_ERRORS, type RepairSkill, type RepairView } from '../../../shared/data/itemRepair.js';
import { mirrorHumanity, mirrorVitals } from '../../utils/characterOverlay.js';
import { LUCK_ERRORS } from '../../../shared/rules/luck.js';
import {
  SPEEDWARE_ERRORS, readSpeedwareState, settledSpeedware, speedwareAfterHours, speedwareTerm, speedwareView, switchedOn, type SpeedwareView,
} from '../../../shared/data/speedware.js';
import { drugLookup, drugTerms, FLASH_ERRORS, shiftStat, streetDrugEffects, type DrugEffects, type DrugRules } from '../../../shared/rules/drugEffects.js';
import { NO_CHIP_GEAR, type ChipGear } from '../../../shared/data/chipGear.js';
import { attackBonusTerms, type AttackBonusView } from '../../../shared/data/attackBonus.js';
import { NO_ATTACK_GEAR, type AttackGear } from '../../../shared/data/attackGear.js';
import { awarenessTerm, awarenessView, isPerception } from '../../../shared/rules/combatAwareness.js';
import { attackChipTerm, chipTerm } from '../../../shared/data/skillChip.js';
import { SKILL_BONUS_ERRORS, bonusesFor, skillBonusTerms, type SkillBonusView } from '../../../shared/data/skillBonus.js';
import { InventoryService } from '../inventory/InventoryService.js';
import type { InventoryItem, OwnSurgeon } from '../inventory/InventoryService.js';
import { getDataDir } from '../../utils/dataDir.js';
import { overlayAuthoritativeCharacterFields } from '../../utils/characterOverlay.js';

const ajv = new Ajv();
const validateWorldState = ajv.compile(WorldStateSchema);

const HOURS_PER_DAY = 24;
const MAX_INJURY_SAMPLES = 1000;
/** Upper bound of a fixed `{ amount }` hit (invented cap, not a rule; guards #472 callers). */
const MAX_HIT_AMOUNT = 1000;

/** One encounter attack (#272). Attacker STAT/skill and defender values are read on the server, never sent. */
export interface AttackRequest {
  encounterId: string;
  attackerId: string;
  targetId: string;
  /** `NdM`; with `weaponInventoryId` the row's damage wins (a differing value -> 400), else required. */
  weaponDamage?: string;
  /** Ranged only: one of RANGED_WEAPON_SKILLS; with `weaponInventoryId` the row's skill wins (a differing value -> 400). */
  weaponSkill?: string;
  /** Ranged and thrown: how far away the target is, in m/yds. The range table gives the DV (#519). */
  distance?: number;
  /** Ranged only: the weapon type in the range table, for a weapon the catalog cannot place. */
  weaponType?: string;
  /** #519: a weapon of the catalog, for an attacker without an inventory row: its dice, Skill, Rate of Fire and range. */
  weaponName?: string;
  /** Everything but `body` is an Aimed Shot (#521). */
  location: AttackArea;
  /** #521, with `held_item`: the player's inventory row, or which weapon of an NPC. */
  heldItem?: string;
  attackKind: AttackKind;
  /** #271: absent = one shot at one target. */
  fireMode?: 'autofire' | AreaMode;
  dodge: boolean;
  /** #525: the target puts their shield in the way instead of dodging. */
  interpose?: boolean;
  /** #593: the target's bulletproof window is open, as the table says. */
  noGlass?: boolean;
  /**
   * #470: the player's inventory weapon row (required for a ranged/melee player attack in a campaign with a linked
   * character). Quality, damage, skill and kind come from the row (catalog first), re-read inside the atomic unit.
   */
  weaponInventoryId?: string;
  /** #522: which owned arrow a bow shoots; needed when the character has several kinds. */
  arrowId?: string;
  /** #611: the dose the character forces on the target; `weaponInventoryId` is then their Airhypo. */
  drugId?: string;
  /** Request terms already validated and resolved by the route (#468); attacker pool only. */
  modifiers?: RollModifier[];
  /** #494: points of Luck the player spends on this attack. */
  luck?: number;
  /** #599: Luck put aside for the second chance of a Smart round. */
  secondLuck?: number;
  /** #520: an NPC with a Cyberarm (Brawling only); the server knows the player's. */
  cyberarm?: boolean;
  /** #603: the paintballs are filled with what the weapon's text names, as whoever fires it says: both cost the same. */
  filled?: boolean;
  /** #527: a strike of Martial Arts instead of an ordinary attack; set by `specialMove` only. */
  move?: { id: SpecialMoveId; moved: boolean };
  /** #787: this is the attack of an enemy Turn that waits for its reaction. */
  turn?: TurnKey;
  /** #787: runs in the attack's own transaction once it is resolved: what it writes is there when the attack is, and only then. */
  commit?: (result: CombatResult) => void;
}

/** What is asked of the weapon of an attack. */
type WeaponRequest = Pick<AttackRequest, 'weaponInventoryId' | 'weaponDamage' | 'weaponSkill' | 'arrowId' | 'attackKind' | 'location' | 'fireMode' | 'drugId'>;

/** #271: one attack at everybody in an area. The caller says who that is, since the app has no map. */
export interface AreaAttackRequest extends Pick<AttackRequest, 'encounterId' | 'attackerId' | 'weaponInventoryId' | 'weaponName' | 'modifiers' | 'luck' | 'secondLuck'
  | 'distance' | 'weaponType' | 'weaponSkill' | 'weaponDamage'> {
  mode: AreaMode;
  /** #524: a blast is shot (the default) or a grenade thrown. Its distance is that of the aimed-at square. */
  attackKind?: 'ranged' | 'thrown';
  targets: readonly AreaTarget[];
}
/** `cover_hp` (#524): the HP of what they are behind, as the GM says; only a blast reads it. `interpose` (#525): their own shield instead. `no_glass` (#593): their bulletproof window is open. */
export interface AreaTarget { id: string; dodge: boolean; cover_hp?: number; interpose?: boolean; no_glass?: boolean }

/** Somebody in an area, read before anything is spent. */
interface InArea { view: CombatantView; /** #595: the bike whose driver dodges for it. */ bike?: string; defender: DefenderSide; /** The roll of whoever dodges. */ evades: Pool | null; cover?: number; interpose?: boolean; glass: GlassView | null }

/** STAT, Skill level and named terms of one roll, before the die. */
interface OwnPool { stat: number; skill: number; terms: RollModifier[] }

/** #527. `head` and `interpose` are for a strike only, `moved` for a Flying Kick. */
export interface SpecialMoveRequest extends Pick<AttackRequest, 'attackerId' | 'targetId' | 'interpose' | 'noGlass' | 'modifiers' | 'luck'> {
  move: SpecialMoveId;
  head?: boolean;
  /** #533: which arm a Grab Escape breaks; absent: rolled. */
  side?: InjurySide;
  moved?: boolean;
}
/** #528: ids of both sides, without repeats. */
export interface AmbushRequest { ambushers: readonly string[]; victims: readonly string[]; modifiers?: readonly RollModifier[]; luck?: number }

/** #526: `item` (goal `take`): `ranged`, `melee` or `shield` of an NPC, or a row of the player's inventory; what the target took from an NPC attacker is `own:<kind>`. */
export interface GrabRequest { attackerId: string; targetId: string; goal: GrabGoal; item?: string; modifiers?: RollModifier[]; luck?: number; turn?: TurnKey; commit?: (result: GrabResult) => void }

/** What an attack is to somebody who may put a shield in its way (#525, #526). */
type InTheWay = Parameters<typeof shieldProblem>[1];

/** A Fixer to deal with (#621). */
interface Haggler extends NpcRole { id: string; name: string }
const HAGGLE_SKILL = 'Trading';
const OPERATOR = 'Operator';
/** #601: the Critical Injury a Cyberleg out of order stands for. */
const DEAD_LEG = 'Dismembered Leg';

/** What the player rolls in `characterRoll`: a named STAT, or a Role Ability without one (#652). */
type PlayerCheck = ({
  statName: CprStat; roleAbility?: undefined;
  /** #549: the Skill, for the cyberware that adds to it, and the pieces whose condition the player says is met. */
  skillName?: string; cyberware?: readonly string[];
} | { statName?: undefined; roleAbility: true; interfaceAbility?: InterfaceAbility; /** #503: absent: the current Role. */ role?: CyberpunkRole; /** #504 */ impact?: ImpactRequest })
  & { skill: number; dv?: number; terms: readonly RollModifier[]; luck?: number; /** #621: a Fixer adds their Operator rank to the Skill. */ operator?: number; /** #626 */ afraid?: boolean; /** #532: what it involves, as somebody said. */ involves?: readonly Involves[] };

/** The weapon an attack uses after the row facts are applied (#470 Assumption 8b). */
interface AttackWeapon {
  damage: string | undefined;
  skill: string | undefined;
  quality: WeaponQuality;
  rof?: Rof;
  autofire?: number;
  shells?: true;
  suppressive?: true;
  /** #598, exotics only: it fires nothing but shells; what its own text says of its damage. */
  shellOnly?: true;
  own?: WeaponDamage;
  /** #602, exotics only: what firing it asks for, the rounds of its bursts, and that it is in the hand its biometric key is set to. */
  limits?: ShotLimits;
  burst?: number;
  keyed?: boolean;
  /** #532: needs the hand that is hurt. */
  hurtHand?: boolean;
  /** #594: a vehicle holds it. */
  mounted?: true;
}

const BATTERY_NAME = 'Battery pack';

const sum = (rolls: readonly number[]): number => rolls.reduce((total, r) => total + r, 0);

const RANGED_SKILL_ERROR = 'weapon_skill must be one of: Archery, Handgun, Heavy Weapons, Shoulder Arms';

/**
 * Merge a weapon row's facts with the request (#470 Assumption 8b): a fact the row yields wins, and a client value that
 * differs from it -> 400 `Weapon does not match the attack`. A ranged attack needs a ranged row skill when the row has
 * one. Fields the row lacks keep the client value.
 */
function mergeWeaponFacts(facts: WeaponRowFacts, req: WeaponRequest): AttackWeapon {
  const mismatch = () => new ValidationError(WEAPON_ERRORS.MISMATCH);
  const thrown = req.attackKind === 'thrown' && facts.kind === 'melee'; // #497: any melee weapon can be thrown
  if (facts.kind !== undefined && facts.kind !== req.attackKind && !thrown) throw mismatch();
  let damage = facts.own?.noDamage ? undefined : req.weaponDamage;
  if (facts.damage !== undefined) {
    if (damage !== undefined && damage.trim().toLowerCase() !== facts.damage) throw mismatch();
    damage = facts.damage;
  }
  let skill = req.weaponSkill;
  if (req.attackKind === 'ranged' && facts.skill !== undefined) {
    if (!(RANGED_WEAPON_SKILLS as readonly string[]).includes(facts.skill)) throw mismatch();
    if (skill !== undefined && skill.trim().toLowerCase() !== facts.skill.toLowerCase()) throw mismatch();
    skill = facts.skill;
  }
  return { damage, skill, quality: facts.quality, rof: facts.rof, autofire: facts.autofire, shells: facts.shells, suppressive: facts.suppressive, shellOnly: facts.shell_only, own: facts.own, limits: facts.limits, burst: facts.burst, keyed: facts.keyed === true && !thrown };
}

/** `CombatService.actionScope` in the NET. */
const RUN_SCOPE = 'run';

/** What one burst takes; an exotic may say its own number (#602). */
const burstRounds = (weapon: AttackWeapon | null): number => weapon?.burst ?? BURST_ROUNDS;

/** #271: refuses a way of firing the weapon does not have, or what is loaded is not for. `left`: rounds in a magazine the app tracks. */
function checkFire(mode: AttackRequest['fireMode'], weapon: AttackWeapon | null, round?: InventoryItem, left?: number): void {
  if (mode === 'autofire' || mode === 'suppressive') {
    if (mode === 'autofire' ? weapon?.autofire === undefined : !weapon?.suppressive) throw new ConflictError(mode === 'autofire' ? FIRE_ERRORS.NO_AUTOFIRE : FIRE_ERRORS.NO_SUPPRESSIVE);
    const takes = burstRounds(mode === 'autofire' ? weapon : null);
    if (left !== undefined && left < takes) throw new ConflictError(tooFewText(takes));
  }
  if (mode === 'shell') {
    if (!weapon?.shells) throw new ConflictError(FIRE_ERRORS.NO_SHELLS);
    if (round && !isShell(round)) throw new ConflictError(FIRE_ERRORS.SLUG_LOADED);
  } else if (weapon?.shellOnly || (round && isShell(round))) throw new ConflictError(FIRE_ERRORS.SHELL_LOADED);
}

/** `NdM` with 1-20 dice of 2-12 sides, else 400 (fixed text). */
function parseWeaponDamage(damage: string | undefined): { count: number; sides: number } {
  const m = typeof damage === 'string' ? /^(\d+)d(\d+)$/.exec(damage) : null;
  if (!m) throw new ValidationError('Invalid weapon damage format');
  const count = parseInt(m[1], 10);
  const sides = parseInt(m[2], 10);
  if (count < 1 || count > 20 || sides < 2 || sides > 12) {
    throw new ValidationError('Dice count must be 1-20 and sides must be 2-12');
  }
  return { count, sides };
}

/** The dice of a weapon; those of one that deals no damage are never rolled (#598). */
const weaponDice = ({ damage, own }: AttackWeapon): { count: number; sides: number } => (own?.noDamage ? { count: 1, sides: 6 } : parseWeaponDamage(damage));

/** A typed damage amount as a hit: with a location an attack hit (default ranged), else direct damage (#472, #655). */
function manualHit(amount: number, location?: 'head' | 'body' | 'weak_point', attackKind?: AttackKind): HitInput {
  return location !== undefined
    ? { kind: 'attack', damage: { amount }, location: hitLocation(location), attackKind: attackKind ?? 'ranged', ...(location === 'weak_point' ? { aim: location } : {}) }
    : { kind: 'direct', damage: { amount } };
}

/** What a trap did to one target (#584). `open`: the GM settles it, nothing was rolled for it. */
export interface TrapOutcome {
  /** #540: what they are in took the hit. */
  device?: NonNullable<CombatResult['shield']>;
  id: string; name: string; open?: true;
  check?: { skill: string; dv: number; total: number; passed: boolean; applied_modifiers?: RollModifier[] };
  damage?: DamageBreakdown; hp_after?: number; critical_injuries?: ActiveCriticalInjury[]; dropped_by_injury?: string[]; stabilization_lost?: boolean;
  injuries?: string[];
}

/** What a hit left, for a line of the log. */
const leftText = (hit: { hp_after: number; stabilization_lost?: boolean; device?: Parameters<typeof deviceText>[0] }): string => hit.device ? deviceText(hit.device) : `${hit.hp_after} left${hit.stabilization_lost ? `, ${STABILIZATION_LOST}` : ''}`;

/** What an area attack did to one combatant. */
export interface AreaOutcome { name: string; resist: ResistOutcome; hp_after?: number; stabilization_lost?: boolean }

type RolledAttack = Pick<CombatResult, 'attack' | 'defense' | 'attacker_id' | 'target_id' | 'target_kind'> & { /** A natural 1 on the first roll: a second chance (#599) does not decide a jam. */ fumble: boolean };
/** #599: a second chance, and what takes its Luck right before the die. */
type SecondRoll = SecondChance & { luck: () => RollModifier[] };

/** One attack of a drone (#582). Without `combatNumber` the campaign's character makes it. */
export interface DefenseStrike {
  combatantId: string;
  targetId: string;
  arm: DefenseArm;
  combatNumber?: number;
  dv?: number;
  dodge: boolean;
  /** #525 */
  interpose?: boolean;
  /** #593 */
  noGlass?: boolean;
  location: 'head' | 'body';
  modifiers?: RollModifier[];
}

/** #773: its attack on everybody in an area. `dv`: to hit the square a blast is aimed at; a shell has its own. */
export interface DefenseAreaStrike extends Pick<DefenseStrike, 'combatantId' | 'arm' | 'combatNumber' | 'dv' | 'modifiers'> { targets: readonly AreaTarget[] }

/** The player's weapon row for an attack; `round` and `ammo`: what a built-in gun fires with it (#553). */
interface CheckedWeapon { row: InventoryItem; weapon: AttackWeapon; rangeNames: string[]; coat: string | null; round?: InventoryItem; ammo?: AmmoEffect; /** #603: it shoots out of its battery pack. */ powered?: true; /** #605: what is on it and adds to its attacks. */ bonuses: readonly AttackBonusView[] }

/** What a hit reads from its target (#272 `applyHit`). */
/** #589, #590: an inventory row of the character, or a row of the fight. */
export type VehicleChoice = { item: string; row?: undefined } | { row: string; item?: undefined };

export interface HitTarget {
  hp: { current: number; max: number };
  sources: ArmorSource[];
  injuries: ActiveCriticalInjury[];
  /** Running Death Save Penalty (0-50). */
  deathSavePenalty: number;
  /** #533: whose die says which side an injury is on. */
  id: string;
  /** #590: no Critical Injury, and nothing more for somebody Mortally Wounded: those are about bodies. */
  vehicle?: true;
}

/**
 * One hit (#472). `attack` is a Melee or Ranged Attack hit: location SP, ablation, head x2, crits and the Mortally
 * Wounded rule. `direct` (damage that ignores armor) and `brain` (netrunning brain damage) lower HP only.
 */
export type HitInput =
  | {
    kind: 'attack';
    /** Rolled dice (the caller rolls them; a crit reads them) or a fixed amount (integer 0-1000, never crits). */
    damage: { rolls: number[]; sides: number; /** #271: a burst multiplies its dice (Core PDF p.174) */ times?: number } | { amount: number };
    location: 'head' | 'body';
    attackKind: AttackKind;
    /** SP lost when armor ablates: 1, or what the ammunition says (#582, Core PDF p.345); 0 for a trap that spares it (#584, p.216). */
    ablate?: number;
    /** #584: a trap's damage is no Attack: no Critical Injury, and nothing more for somebody Mortally Wounded (p.187). */
    hazard?: true;
    /** #553: Rubber (Core PDF p.345): no Critical Injury, and a target above 1 HP is left at 1 instead of dropping below 0. */
    spares?: true;
    /** #773: what the weapon says: no Critical Injury (Core PDF p.349). */
    noInjury?: true;
    /** #599: Expansive (Core PDF p.346): this injury is followed by another one. */
    again?: string;
    /** #602: armor whose SP is lower counts for nothing and is not worn down (Core PDF p.349-350). */
    ignoresBelow?: number;
    /** #603: a stun weapon: whoever it would leave below 1 HP is Unconscious at 1 HP instead (Core PDF p.350). */
    stuns?: true;
    /** #603: the armor at the location loses `ablate` SP although nothing gets through (acid, Core PDF p.348). */
    armorOnly?: true;
    /** #521: aimed at a leg, so damage through SP breaks it. #590: at the weak point of a vehicle, where it counts twice. */
    aim?: 'leg' | 'weak_point';
    /** #527: a Critical Injury this hit gives whatever armor stops, unless the target has it untreated (Core PDF p.180-181). */
    named?: ActiveCriticalInjury;
  }
  | { kind: 'direct' | 'brain'; damage: { amount: number }; named?: ActiveCriticalInjury; /** #526: a Choke leaves somebody at 1 HP instead of below 0. */ chokes?: true };

export interface HitOutcome {
  /** `armor_source` is the covering source's name; `ablated` is left to the caller. */
  damage: DamageBreakdown;
  hpAfter: number;
  /** Rolled on the Injury Table (#530): one for double sixes, one for a target that was Mortally Wounded. */
  injuries: ActiveCriticalInjury[];
  /** #521: the leg an Aimed Shot broke, or the injury a strike names (#527), next to `injuries`. */
  aimedInjury?: ActiveCriticalInjury;
  deathSavePenaltyAfter: number;
  /** The target was Mortally Wounded and damaged (the running penalty rose). */
  mortal: boolean;
  /** Damage got through SP: every covering source loses 1 (or the hit's `ablate`). */
  ablate: boolean;
  /** Damage reached HP (through SP, or the Critical Injury bonus); the one definition (#472 A7). */
  damaged: boolean;
  /** #603: left at 1 HP by a stun weapon, and Unconscious: the caller's to write (`knockOut`). */
  stunned?: true;
}

/** One hit written to the player's world-state (#472 `applyHitToPlayer`). */
export interface PlayerHit {
  outcome: HitOutcome;
  damage: DamageBreakdown;
  /** `stabilized` was set and this hit cleared it. */
  stabilizationLost: boolean;
  /**
   * Call exactly once, inside the same `updateJson` updater, right after its final `validateAndWrite` and before
   * `return`. Inventory-mode attack hits ablate there (a validation throw ablates nothing); a no-op otherwise. A strike of a
   * Defense (#582) calls it at once: it runs in a SQLite transaction that a throw rolls back. Gives what fell because of an injury (#533).
   */
  finalize: () => Pick<CombatResult, 'dropped_by_injury'>;
}

export interface CombatServiceOptions {
  /** Tests only (`server.ts` never passes it): runs as the first statement of an attack's atomic unit. */
  beforeUnit?: (targetKind: 'player' | 'npc') => void;
}

type InjuryRow = {
  name: string;
  location: 'head' | 'body';
  roll: number;
  effect?: unknown;
  quick_fix?: unknown;
  treatment?: unknown;
  death_save_penalty?: unknown;
};

/** What 0 HP mean: somebody has a Death Save to make, a vehicle is Destroyed (#590). */
const endOf = (target: Pick<CombatantView, 'vehicle'>, hpAfter: number): Pick<CombatResult, 'death_save_required' | 'vehicle'> =>
  (target.vehicle ? { death_save_required: false, vehicle: { destroyed: hpAfter <= 0 } } : { death_save_required: hpAfter <= 0 });

/** #626: a roll of a Facedown as it is kept; the Reputation is what a Skill level is elsewhere. */
function facedownRoll({ stat, skill, modifier, total, applied_modifiers, d10Roll, explodingD10, penaltyD10 }: SkillRollResult): FacedownRoll {
  return {
    cool: stat, reputation: skill, modifier, total, applied_modifiers, d10Roll,
    ...(explodingD10 === undefined ? {} : { explodingD10 }), ...(penaltyD10 === undefined ? {} : { penaltyD10 }),
  };
}

/** Every Critical Injury a hit gave. */
const newInjuries = ({ injuries, aimedInjury }: HitOutcome): ActiveCriticalInjury[] => (aimedInjury ? [...injuries, aimedInjury] : injuries);

/** What a round changes of an ordinary hit. */
const roundOf = ({ ablate, spares, noInjury, again, ignoresBelow, stuns }: AmmoEffect): Pick<Extract<HitInput, { kind: 'attack' }>, 'ablate' | 'spares' | 'noInjury' | 'again' | 'ignoresBelow' | 'stuns'> => ({ ablate, spares, noInjury, again, ignoresBelow, stuns });

/** #530: the injuries of a hit as its answer lists them; absent without any. */
const injuriesSaid = ({ injuries }: HitOutcome): Pick<CombatResult, 'critical_injuries'> => (injuries.length > 0 ? { critical_injuries: injuries.map((i) => ({ ...i })) } : {});

/** #533: absent when nothing fell. */
const droppedSaid = (names: string[]): Pick<CombatResult, 'dropped_by_injury'> => (names.length > 0 ? { dropped_by_injury: names } : {});

function isIntIn(value: unknown, lo: number, hi: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= lo && value <= hi;
}

/** The running Death Save Penalty after one more step (bounded 0-50). */
function nextPenalty(n: unknown): number {
  return clampInt(clampInt(n, 0, MAX_RUNNING_PENALTY) + 1, 0, MAX_RUNNING_PENALTY);
}

/** 2d6 probability weight of a roll 2-12 (2 and 12 => 1, 7 => 6). */
function twoD6Weight(roll: number): number {
  return 6 - Math.abs(roll - 7);
}

const DEFAULT_WORLD_STATE: WorldState = {
  character: null,
  npcs: [],
  locations: [],
  facts: [],
  reputation: { base: 0, faction_modifiers: {} },
  corpo_heat: { level: 0, decay: 0.1, sources: [] },
};

/**
 * An opponent's stored level of the skill a roll names (#742). A skill learned per specialty can be stored or asked for
 * without it: a named one falls back to the bare skill, a bare one to the only specialty (Martial Arts: the best form).
 */
function opponentLevel(skills: Record<string, number>, name: string): number | undefined {
  const level = skillLookupFromMap(skills);
  const exact = level(name);
  if (exact !== undefined) return exact;
  const named = parseSpecialised(name.trim());
  if (named) return level(named.base);
  if (!isSpecialisationBase(name)) return undefined;
  const base = normSkillName(name);
  const own = Object.keys(skills).filter((k) => normSkillName(parseSpecialised(k.trim())?.base ?? '') === base).map((k) => level(k) ?? 0);
  return own.length === 1 || base === 'martial arts' ? own.sort((a, b) => b - a)[0] : undefined;
}

export class CombatService {
  private db: DatabaseService;
  private campaignManager: CampaignManager;
  private gameDataService: GameDataService;
  private dataDir: string;
  private inventoryService: InventoryService;
  private livingService: LivingService;
  /** The encounter store (#272); `server.ts` passes the instance the routes use. */
  readonly encounters: EncounterService;
  private beforeUnit?: (targetKind: 'player' | 'npc') => void;

  constructor(
    db: DatabaseService,
    campaignManager: CampaignManager,
    gameDataService: GameDataService,
    dataDir: string = getDataDir(),
    inventoryService: InventoryService = new InventoryService(db, gameDataService),
    encounterService: EncounterService = new EncounterService(db),
    options: CombatServiceOptions = {},
  ) {
    this.db = db;
    this.campaignManager = campaignManager;
    this.gameDataService = gameDataService;
    this.dataDir = dataDir;
    this.inventoryService = inventoryService;
    this.livingService = new LivingService(db, inventoryService);
    this.encounters = encounterService;
    this.beforeUnit = options.beforeUnit;
    this.encounters.onVehicleHit = (campaignId, item, loss, sp) => this.ofOwned(() => this.hitVehicle(campaignId, item, loss, sp)); // #590
    this.encounters.onWindowHit = (campaignId, item, window, loss) => this.ofOwned(() => this.inventoryService.damageWindow(this.ownerOf(campaignId), item, window, loss)); // #593
    this.encounters.onVehicleMoves = (campaignId, item) => this.ofOwned(() => this.inventoryService.switchVehicle(this.ownerOf(campaignId), item, 'cloak', false));
  }

  private getWorldStatePath(campaignId: string): string {
    return path.join(this.dataDir, 'campaigns', campaignId, 'world-state.json'); // nosemgrep: path-join-resolve-traversal -- campaignId is a UUID validated at route layer (isValidUUID middleware); UUIDs cannot contain path traversal sequences
  }

  private async validateCampaign(campaignId: string): Promise<void> {
    const campaign = await this.campaignManager.get(campaignId);
    if (!campaign) throw new NotFoundError('Campaign');
  }

  private validateAndWrite(state: WorldState): WorldState {
    if (!validateWorldState(state)) {
      // Ajv detail stays in the server log; the client gets fixed text
      console.error('[combat] world state invalid', ajv.errorsText(validateWorldState.errors));
      throw new ValidationError(DAMAGE_ROUTE_ERRORS.WORLD_STATE);
    }
    return state;
  }

  private getCharacterHp(state: WorldState): { current: number; max: number } {
    const hp = state.character?.hp;
    return {
      current: hp?.current ?? 40,
      max: hp?.max ?? 40,
    };
  }

  private getArmorSp(
    state: WorldState,
  ): {
    head: { current: number; max: number };
    body: { current: number; max: number };
  } {
    const armor = state.character?.armor;
    if (armor && 'head_sp' in armor) {
      const structured = armor as {
        head_sp: { current: number; max: number };
        body_sp: { current: number; max: number };
      };
      return { head: structured.head_sp, body: structured.body_sp };
    }
    const flat = armor as { head?: number; body?: number } | undefined;
    const headSp = flat?.head ?? 0;
    const bodySp = flat?.body ?? 0;
    return {
      head: { current: headSp, max: headSp },
      body: { current: bodySp, max: bodySp },
    };
  }

  /**
   * Armor SP sources for the campaign (#270): the linked inventory character's equipped worn armor and installed
   * cyberware armor; without a linked character, the world-state armor as two `legacy` sources (characterId null).
   */
  private armorSources(campaignId: string, state: WorldState): { characterId: string | null; sources: ArmorSource[] } {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId) return { characterId, sources: this.inventoryService.getArmorSources(characterId) };
    const sp = this.getArmorSp(state);
    return {
      characterId: null,
      sources: [
        { kind: 'legacy', inventoryId: null, name: 'Armor', covers: ['head'], current: sp.head.current, max: sp.head.max },
        { kind: 'legacy', inventoryId: null, name: 'Armor', covers: ['body'], current: sp.body.current, max: sp.body.max },
      ],
    };
  }

  private getInjuries(state: WorldState): ActiveCriticalInjury[] {
    const injuries = state.character?.critical_injuries;
    return Array.isArray(injuries) ? injuries.filter(i => i && typeof i === 'object') : [];
  }

  /** #601 (Core PDF p.346): a Cyberleg that is out of order acts as a dismembered leg, which stands in for whatever else is wrong with that leg. */
  private legsOut(campaignId: string, state: WorldState): ActiveCriticalInjury[] {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const legs = characterId === null ? [] : this.inventoryService.deadLegs(characterId);
    const gone = legs.length > 0 ? this.lastingInjury(DEAD_LEG) : undefined;
    const has = (side: Side) => this.getInjuries(state).some((i) => i.name === gone?.name && injuryEffectActive(i) && injurySide(i) === side);
    return gone ? legs.filter((side) => !has(side)).map((side) => ({ ...gone, side: side as 'left' | 'right' })) : [];
  }

  /** The injuries as they count for dodging and MOVE, a leg that is out of order (#601) included. Never stored, treated or shown as an injury. */
  private mobilityInjuries(campaignId: string, state: WorldState): ActiveCriticalInjury[] {
    return withLegsOut(this.getInjuries(state), this.legsOut(campaignId, state));
  }

  /** Running penalty (0-50) + the Base penalty of every injury whose effect is active (0-10 each). */
  private getDeathSavePenalty(state: WorldState): number {
    return deathSavePenalty(state.character?.death_save_penalty, this.getInjuries(state));
  }

  private injuryRows(): InjuryRow[] {
    const rows: unknown = this.gameDataService.getAll()['critical-injuries'];
    if (!Array.isArray(rows)) return [];
    return rows.filter((r): r is InjuryRow => {
      if (!r || typeof r !== 'object') return false;
      const row = r as Record<string, unknown>;
      // #258 example rows are placeholders, not the Core Rulebook table: never rolled or used as treatment text
      return row.source !== 'template' && typeof row.name === 'string' && (row.location === 'head' || row.location === 'body') && isIntIn(row.roll, 2, 12);
    });
  }

  private catalogInjury(location: 'head' | 'body', name: string): InjuryRow | undefined {
    return this.injuryRows().find(r => r.location === location && r.name === name);
  }

  /**
   * Roll 2d6 on the location table until the result is an injury the target is not already suffering
   * (a quick-fixed one counts as held, a healed one does not, #530). After MAX_INJURY_SAMPLES rejections, pick among the
   * unheld rows weighted by their 2d6 probability. Returns undefined when nothing is left to suffer.
   */
  private rollUnheldInjury(location: 'head' | 'body', injuries: ActiveCriticalInjury[], rng?: RngFn): ActiveCriticalInjury | undefined {
    if (!canSuffer(injuries)) return undefined;
    const held = new Set(
      injuries
        .filter(i => isSuffered(i) && typeof i.name === 'string' && typeof i.body_part === 'string')
        .map(i => `${i.body_part}:${i.name}`.toLowerCase()),
    );
    const candidates = this.injuryRows().filter(r =>
      r.location === location && !held.has(`${r.location}:${r.name.slice(0, 200)}`.toLowerCase()));
    if (candidates.length === 0) {
      // Never throw mid-combat: an empty/partial/exhausted table just skips the injury record
      console.warn(`[CombatService] No unheld critical injury in catalog for ${location}; skipping injury`);
      return undefined;
    }

    let row: InjuryRow | undefined;
    for (let attempt = 0; attempt < MAX_INJURY_SAMPLES && !row; attempt++) {
      const roll = rollDice(2, 6, rng).total;
      row = candidates.find(c => c.roll === roll);
    }
    if (!row) {
      const total = candidates.reduce((sum, c) => sum + twoD6Weight(c.roll), 0);
      let pick = clampInt(rollDice(1, total, rng).total, 1, total);
      row = candidates.find(c => (pick -= twoD6Weight(c.roll)) <= 0) ?? candidates[0];
    }

    return CombatService.injuryRecord(row);
  }

  private brokenLegRow(): InjuryRow | undefined {
    return this.injuryRows().find((r) => r.location === 'body' && isBrokenLeg(r.name));
  }

  /** #521: a leg breaks while one is whole and the record fits; the Injury Table is not rolled on. */
  private brokenLeg(injuries: ActiveCriticalInjury[]): ActiveCriticalInjury | undefined {
    const row = this.brokenLegRow();
    return row && canSuffer(injuries) && hasWholeLeg(injuries) ? CombatService.injuryRecord(row) : undefined;
  }

  /**
   * #533: the injury with its side, when it is to a part there are two of: one that is still there, rolled with a die of its own. With none
   * left the injury was rolled all the same and is on either.
   */
  private static sided(injury: ActiveCriticalInjury, injuries: readonly ActiveCriticalInjury[], id: string): ActiveCriticalInjury {
    if (injurySide(injury) || openSides(injury.name, []).length === 0) return injury;
    const open = openSides(injury.name, injuries);
    const sides = open.length > 0 ? open : openSides(injury.name, []);
    return { ...injury, side: sides.length === 1 ? sides[0] : sides[aside(`injury-side/${id}`, () => rollDice(1, sides.length).total) - 1] };
  }

  /** #527: the injury a strike or a Grab Escape names, unless the target has it already: on the same side, or on one nobody noted. */
  private static namedInjury(named: ActiveCriticalInjury | undefined, injuries: readonly ActiveCriticalInjury[], id: string): ActiveCriticalInjury | undefined {
    if (!named || !canSuffer(injuries)) return undefined;
    const same = injuries.filter((i) => isSuffered(i) && i.body_part === named.body_part && typeof i.name === 'string' && i.name.toLowerCase() === named.name.toLowerCase());
    if (openSides(named.name, []).length === 0) return same.length === 0 ? named : undefined;
    const open = openSides(named.name, injuries);
    if (same.some((i) => !injurySide(i)) || open.length === 0 || (named.side && !open.includes(named.side))) return undefined;
    return CombatService.sided(named, injuries, id);
  }

  /**
   * #533: what new Critical Injuries cost at once, next to their numbers: the Action of the next Turn, what the hand held, and the hold on
   * somebody when no hand is left. `before`: the injuries they had. A fight is needed only for what belongs to it. Synchronous, inside the
   * SQLite transaction of the hit; changes no `state`. Gives the names of what fell.
   */
  private loseParts(campaignId: string, state: WorldState, id: string | undefined, before: readonly ActiveCriticalInjury[], added: readonly ActiveCriticalInjury[]): string[] {
    const row = id === undefined ? undefined : this.inFight(campaignId, id); // as it is now: an Aimed Shot may have taken something already
    if (row && row.defense_spot !== null) return [];
    const effects = added.map((injury) => ({ injury, does: readInjuryEffects(injury.effect) }));
    if (row && effects.some(({ does }) => does?.noNextAction)) this.encounters.loseAction(campaignId, row.id);
    const characterId = row?.kind === 'npc' ? null : this.campaignManager.getCampaignCharacterId(campaignId);
    const armsWith = (injuries: readonly ActiveCriticalInjury[]) => (characterId !== null ? this.inventoryService.arms(characterId, injuries) : handsFree([], false, injuries));
    const fell: string[] = [];
    let known = [...before];
    for (const { injury, does } of effects) {
      const had = armsWith(known);
      known = [...known, injury];
      const arms = armsWith(known);
      if (!does?.drops || arms === had) continue; // that hand was out of use before
      const side = injurySide(injury);
      if (characterId !== null) fell.push(...this.inventoryService.dropFromHand(characterId, { injuries: known, body: this.playerBody(campaignId, state) }, side));
      else if (row?.kind === 'npc') fell.push(...this.npcDrops(campaignId, row.id, side, arms));
      if (arms > 0 || !row) continue;
      if (row.grapple?.role === 'attacker') this.encounters.endGrapple(campaignId, row.id);
      if (row.shield?.kind === 'corpse') this.encounters.dropCorpse(campaignId, row.id);
    }
    return fell;
  }

  /** What falls out of an NPC's hands: a shield, and weapons the app knows by name (#252: of any other nobody can say in which hand it is). */
  private npcDrops(campaignId: string, id: string, side: InjurySide | undefined, arms: number): string[] {
    const me = this.inFight(campaignId, id);
    const catalog = this.gameDataService.getAll().weapons as Weapon[];
    const names = new Map<string, string>();
    const held = (['ranged', 'melee'] as const).flatMap((kind): Held[] => {
      const { name, dropped } = me.weapons?.[kind] ?? {};
      const found = name === undefined || dropped ? undefined : namedWeapon(catalog, name);
      if (!found) return [];
      const facts = weaponRowFacts(null, found as unknown as Record<string, unknown>);
      names.set(kind, name!);
      return [{ id: kind, oneHanded: canHold(facts, 1, me.stats.BODY ?? null), holdable: canHold(facts, arms, me.stats.BODY ?? null) }];
    });
    if (me.shield?.in_hand && !me.shield.kind) names.set('shield', me.shield.name);
    return whatFalls(held, names.has('shield') ? 'shield' : undefined, side, arms).map((what) => {
      if (what === 'shield') this.encounters.dropShield(campaignId, id);
      else this.encounters.markNpcDropped(campaignId, this.encounters.getActive(campaignId)!.id, id, what as NpcWeaponKind);
      return names.get(what)!;
    });
  }

  private static injuryRecord(row: InjuryRow): ActiveCriticalInjury {
    const record: ActiveCriticalInjury = {
      name: row.name.slice(0, 200),
      effect: typeof row.effect === 'string' ? row.effect.slice(0, 500) : '',
      body_part: row.location,
      treated: false,
      roll: row.roll,
    };
    if (typeof row.quick_fix === 'string') record.quick_fix = row.quick_fix.slice(0, 500);
    if (typeof row.treatment === 'string') record.treatment = row.treatment.slice(0, 500);
    if (isIntIn(row.death_save_penalty, 0, MAX_INJURY_PENALTY)) record.death_save_penalty = row.death_save_penalty;
    return record;
  }

  /** Player skills (mirrors getCharacterData): `characters.data.skills` when that row defines skills, else world-state. */
  private playerSkillList(campaignId: string, state: WorldState): unknown {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as
      { data: string | null } | undefined;
    if (row) {
      const skills = ownValue(parseJsonObject(row.data), 'skills');
      if (skills !== undefined) return skills;
    }
    return state.character?.skills;
  }

  /** A world-state STAT as an integer 1-20, else null (never a default, #252). */
  private playerStat(state: WorldState, stat: CprStat): number | null {
    const stats = state.character?.stats;
    const v = stats && typeof stats === 'object' ? ownValue(stats, stat) : undefined;
    return isIntIn(v, COMBATANT_LIMITS.stat[0], COMBATANT_LIMITS.stat[1]) ? v : null;
  }

  /** What the campaign character's working implants do to BODY (#487); none without a character row. Synchronous. */
  private implantEffects(campaignId: string): readonly BodyEffect[] {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return characterId ? this.inventoryService.bodyEffects(characterId).working : [];
  }

  /** The same with a Linear Frame the character is plugged into (#610). Not for the Death Save or for healing (Core PDF p.355). */
  private bodyEffects(campaignId: string, state: WorldState): readonly BodyEffect[] {
    return [...this.implantEffects(campaignId), ...frameEffect(this.framesOf(campaignId, state)[0])];
  }

  /** #610: the Linear Frames the character wears, the one that counts first. */
  framesOf(campaignId: string, state: Pick<WorldState, 'netrun_state'>): FrameView[] {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return characterId ? this.inventoryService.frames(characterId, this.setsTaken(campaignId, state)) : [];
  }

  /** Sets of Interface Plugs in a cyberdeck or a vehicle: a run of this character takes one (#605, Core PDF p.116), driving with them another (#589). */
  private setsTaken(campaignId: string, { netrun_state: run }: Pick<WorldState, 'netrun_state'>): number {
    const inRun = run?.active === true && (run.runner_id === undefined || run.runner_id === this.campaignManager.getCampaignCharacterId(campaignId));
    return (inRun ? 1 : 0) + wheelPlugs(this.playerRow(campaignId)?.driving);
  }

  /** #602: a reload begun in an earlier run is lost. */
  dropRunReloads(campaignId: string): void {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId) this.inventoryService.dropReloads(characterId, RUN_SCOPE);
  }

  /** Where Actions are counted now: the id of a fight with Initiative that the character is in, `run` in the NET; null: nobody counts. */
  actionScope(campaignId: string, state: Pick<WorldState, 'netrun_state'>): string | null {
    const view = this.encounters.getActive(campaignId);
    if (view && view.round !== null && view.combatants.some((c) => c.kind === 'player')) return view.id;
    return state.netrun_state?.active ? RUN_SCOPE : null;
  }

  /** BODY as raised by working implants (#487) and a Linear Frame (#610), else null (never a default, #252). */
  private playerBody(campaignId: string, state: WorldState): number | null {
    const base = this.playerStat(state, 'BODY');
    return base === null ? null : effectiveBody(base, this.bodyEffects(campaignId, state));
  }

  /** BODY without the frame: for the Death Save and for healing. */
  private ownBody(campaignId: string, state: WorldState): number | null {
    const base = this.playerStat(state, 'BODY');
    return base === null ? null : effectiveBody(base, this.implantEffects(campaignId));
  }

  /** #317: a piece the combat rules ask for: a character row's inventory decides alone, else the stored list. */
  private hasCyberware(campaignId: string, state: WorldState, piece: 'Cyberarm' | 'Enhanced Antibodies'): boolean {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId) return this.inventoryService.hasWorkingCyberware(characterId, piece);
    return piece === 'Cyberarm' ? hasCyberarm(state.character) : hasEnhancedAntibodies(state.character);
  }

  /** #650: the character's own TECH for an action; missing -> 409. */
  private actionTech(state: WorldState): number {
    const tech = this.playerStat(state, 'TECH');
    if (tech === null) throw new ConflictError(ACTION_STAT_ERRORS.TECH_MISSING);
    return tech;
  }

  private static statOrThrow(v: number | null | undefined): number {
    if (v === null || v === undefined) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    return v;
  }

  /** #649: an NPC's weapon for an armed attack kind (null for the player or an unarmed attack); a jam -> 409. */
  private static npcWeapon(c: CombatantView, kind: AttackKind): NpcWeapons[NpcWeaponKind] | null {
    const which = npcWeaponKind(kind);
    if (c.weapons === null || which === null) return null;
    if (c.weapons[which].dropped) throw new ConflictError(AIM_ERRORS.DROPPED); // #521
    if (c.weapons[which].jammed) throw new ConflictError(WEAPON_ERRORS.JAMMED);
    return c.weapons[which];
  }

  /**
   * #521: refuses an Aimed Shot at a leg or a held item that is not there; for a held item, what makes the target drop it (a write,
   * inside the attack unit). Read early and again in the unit.
   */
  private checkAim(campaignId: string, target: CombatantView, req: AttackRequest): (() => { name: string }) | null {
    const wrong = areaProblem(req.location, target);
    if (wrong) throw new ConflictError(wrong); // #590
    if (req.location !== 'leg' && req.location !== 'held_item') return null;
    if (target.defense_spot !== null) throw new ConflictError(AIM_ERRORS.NO_LIMBS);
    if (req.location === 'leg') {
      if (!this.brokenLegRow()) throw new ConflictError(AIM_ERRORS.NO_INJURY);
      return null;
    }
    if (target.kind === 'npc') {
      const kind = req.heldItem;
      if (kind === 'shield') {
        if (!target.shield?.in_hand || target.shield.kind) throw new ConflictError(AIM_ERRORS.NOT_HELD);
        return () => {
          this.encounters.dropShield(campaignId, target.id);
          return { name: target.shield!.name };
        };
      }
      if (kind !== 'ranged' && kind !== 'melee') throw new ValidationError(AIM_ERRORS.ITEM_REQUIRED);
      if (!target.weapons || target.weapons[kind].dropped || target.weapons[kind].none) throw new ConflictError(AIM_ERRORS.NOT_HELD);
      return () => {
        this.encounters.markNpcDropped(campaignId, req.encounterId, target.id, kind);
        return { name: kind === 'ranged' ? 'Ranged weapon' : 'Melee weapon' };
      };
    }
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const id = req.heldItem as string;
    if (characterId === null || !this.inventoryService.isHeld(characterId, id)) throw new ConflictError(AIM_ERRORS.NOT_HELD);
    return () => ({ name: this.inventoryService.dropHeld(characterId, id) });
  }

  /** #525: the shield a combatant could put in the way now; the player's is the equipped one of the inventory. A person or a body they hold goes first (#526). */
  shieldOf(campaignId: string, state: WorldState, view: CombatantView): ShieldView | null {
    if (view.kind === 'npc' || view.shield?.kind) return view.shield;
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return characterId === null || !state.character ? null : this.inventoryService.shieldInHand(characterId, this.getInjuries(state));
  }

  /** #525: refuses a shield in the way that is not there, or next to a dodge or other cover. */
  private checkInterpose(campaignId: string, state: WorldState, view: CombatantView, req: { interpose?: boolean; dodge: boolean; cover_hp?: number }, attack: InTheWay): void {
    if (!req.interpose) return;
    if (req.dodge || req.cover_hp !== undefined) throw new ValidationError(SHIELD_ERRORS.NOT_BOTH);
    const shield = this.shieldOf(campaignId, state, view);
    if (view.unconscious || !shieldUp(shield)) throw new ConflictError(SHIELD_ERRORS.NONE);
    const problem = shieldProblem(shield, attack);
    if (problem !== null) throw new ConflictError(problem);
    if (shield.kind !== 'human') return;
    const person = this.inFight(campaignId, shield.of!);
    if (person.kind === 'player' ? !state.character : person.hp === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
  }

  /** #593 (Core PDF p.164): the bulletproof glass an attack meets before anything else, of somebody in a vehicle. `open`: the table says the window is. */
  private glassFor(campaignId: string, targetId: string, attackerId: string, open = false): GlassView | null {
    const all = this.encounters.getActive(campaignId)?.combatants ?? [];
    const target = all.find((c) => c.id === targetId);
    if (open && (target?.aboard === undefined || target.outside)) throw new ValidationError(VEHICLE_TARGET_ERRORS.GLASS);
    return open || !target ? null : glassBetween(target, all.find((c) => c.id === attackerId));
  }

  /** #528: whoever does not sense an attack does nothing against it. */
  private static checkUnseen(unseen: readonly string[], id: string, { dodge, interpose }: { dodge: boolean; interpose?: boolean }): void {
    if ((dodge || interpose) && unseen.includes(id)) throw new ConflictError(AMBUSH_ERRORS.UNSEEN);
  }

  private inFight(campaignId: string, id: string): CombatantView {
    const found = this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === id);
    if (!found) throw new NotFoundError('Combatant');
    return found;
  }

  /** The player's row of the fight there is. */
  private playerRow(campaignId: string): CombatantView | undefined {
    return this.encounters.getActive(campaignId)?.combatants.find((c) => c.kind === 'player');
  }

  /**
   * What is in the way takes the hit, written at once, inside the attack unit: a shield or a body loses HP, and what it cannot take is lost
   * (#525); a person takes it on the body as anybody would (#526, Core PDF p.185). Glass (#593) is the outermost.
   */
  private hitInTheWay(campaignId: string, state: WorldState, view: CombatantView, dice: { rolls: number[]; sides: number; times?: number; attackKind: AttackKind }, effect: AmmoEffect, glass: GlassView | null, rng?: RngFn): Pick<CombatResult, 'shield' | 'human_shield' | 'window'> {
    if (glass) return { window: this.encounters.hitWindow(campaignId, glass, effect.noDamage ? 0 : sum(dice.rolls) * (dice.times ?? 1)) };
    const inside = this.stasisOf(campaignId, state, view); // #540: whatever else they could hold in the way
    if (inside) return { shield: this.hitDevice(campaignId, state, view, inside, effect.noDamage ? 0 : sum(dice.rolls) * (dice.times ?? 1)) };
    const held = this.shieldOf(campaignId, state, view)!;
    if (held.kind === 'human') {
      const person = this.inFight(campaignId, held.of!);
      const hp = person.kind === 'player' ? this.getCharacterHp(state).current : person.hp!.current;
      const { damage, hp_after, critical_injuries, dropped_by_injury, resist, ignited, stabilization_lost, death_save_required, unconscious } = this.landRound(campaignId, state, person, { ...dice, location: 'body' }, effect, rng);
      return { human_shield: {
        id: person.id, name: person.name, hp_before: hp, hp_after: hp_after ?? hp, death_save_required: death_save_required ?? false,
        ...(damage ? { damage } : {}), ...(critical_injuries ? { critical_injuries } : {}), ...(dropped_by_injury ? { dropped_by_injury } : {}), ...(resist ? { resist } : {}), ...(ignited ? { ignited } : {}), ...(unconscious ? { unconscious } : {}), ...(stabilization_lost ? { stabilization_lost } : {}),
      } };
    }
    const amount = effect.noDamage ? 0 : sum(dice.rolls) * (dice.times ?? 1);
    if (view.kind === 'npc' || held.kind) return { shield: this.encounters.damageShield(campaignId, view.id, amount) };
    return { shield: this.inventoryService.damageEquippedShield(this.campaignManager.getCampaignCharacterId(campaignId)!, amount) };
  }

  private static liveOrThrow(c: CombatantView): void {
    if (c.defeated) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_DEFEATED);
  }

  /**
   * The player's weapon row for an attack (#470), synchronous (also run inside the attack unit): owned and equipped
   * (`attackWeapon`), not jammed (409), with damage dice when the catalog lists it (409, #662), its facts merged with the request (400 on a contradiction), and for a Poor
   * weapon the jam must fit the 4 KB item_data cap (409, checked before any roll).
   */
  private checkedWeaponRow(characterId: string, hold: WeaponHold, req: WeaponRequest, mounted = false): CheckedWeapon {
    const airhypo = mounted ? null : this.airhypoAttack(characterId, hold, req);
    if (airhypo) return airhypo;
    const { row, facts, jammed, coat, round, rangeNames, builtIn, hurtHand, charges, gear } = this.inventoryService.attackWeapon(characterId, req.weaponInventoryId as string, hold, req.arrowId);
    if (builtIn && req.attackKind === 'thrown') throw new ValidationError(WEAPON_ERRORS.NOT_THROWN);
    if (jammed) throw new ConflictError(WEAPON_ERRORS.JAMMED);
    if (gear?.connection_problem && req.attackKind === 'ranged') throw new ConflictError(gear.connection_problem); // #605
    if (facts.damage_missing) throw new ConflictError(WEAPON_ERRORS.NO_DAMAGE);
    const weapon: AttackWeapon = { ...mergeWeaponFacts(facts, req), hurtHand, ...(mounted ? { mounted } : {}) };
    if (hold.npc) weapon.keyed = false; // #594: its key is set to the character, or to nobody
    checkFire(req.fireMode, weapon, round ?? undefined, round ? this.inventoryService.roundsLeft(characterId, row) : charges);
    const powered = charges !== undefined && req.attackKind === 'ranged'; // #603
    if (powered && charges < 1) throw new ConflictError(BATTERY_ERRORS.EMPTY);
    if (powered && !this.inventoryService.chargeFits(row)) throw new ConflictError(WEAPON_ERRORS.JAM_TOO_LARGE);
    if (req.attackKind === 'thrown' && (round !== null) !== (req.fireMode === 'blast')) throw new ValidationError(round ? FIRE_ERRORS.BLAST_ONLY : FIRE_ERRORS.NO_BLAST); // #524
    if (weapon.quality === 'poor' && !this.inventoryService.jamFits(row)) throw new ConflictError(WEAPON_ERRORS.JAM_TOO_LARGE);
    return { row, weapon, coat, rangeNames, bonuses: gear?.attack_bonuses ?? [], ...(powered ? { powered } : {}), ...(round ? { round, ammo: this.roundEffect(characterId, round, hold.npc) } : {}) };
  }

  /**
   * The row an attack names: the character's own weapon, or one of a vehicle of theirs (#594), which whoever sits right for it can fire, an NPC
   * too: with their own hands, wounds and BODY, and nothing of the character but the weapon and its rounds.
   */
  private namedRow(campaignId: string, state: WorldState, view: CombatantView, req: WeaponRequest): { characterId: string } & CheckedWeapon {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const gun = characterId === null ? null : this.inventoryService.vehicleWeaponOf(characterId, req.weaponInventoryId as string);
    const npc = view.kind !== 'player';
    if (npc && (!gun || req.drugId !== undefined)) throw new ValidationError(WEAPON_ERRORS.NPC_ATTACKER);
    if (characterId === null) throw new NotFoundError('Inventory item');
    if (gun) {
      if (req.drugId !== undefined) throw new ValidationError(DRUG_ERRORS.AIRHYPO_ONLY);
      const problem = seatProblem(gun, view, this.encounters.getActive(campaignId)?.combatants ?? []);
      if (problem !== null) throw new ConflictError(problem);
      if (npc && gun.seat === 'passenger' && handsFree([], false, view.critical_injuries) === 0) throw new ConflictError(CLOSE_ERRORS.HANDS);
    }
    const hold: WeaponHold = npc ? { injuries: view.critical_injuries, body: view.stats.BODY ?? null, npc: true } : this.holdOf(campaignId, state);
    return { characterId, ...this.checkedWeaponRow(characterId, hold, req, gun !== null) };
  }

  /**
   * #594: an NPC in the fight works on a weapon of the vehicle they are in: reloads it, clears its jam, puts it on the mount or takes it off.
   * Their Action, unless nothing was there to do (`needed`); a refusal takes all of it back.
   */
  async workAs<T>(campaignId: string, combatantId: string, place: () => GunPlace | null, work: (scope: string | null) => T, needed: (done: T) => boolean = () => true): Promise<T> {
    return this.inUnit(campaignId, () => {
      const gun = place(); // read here: it can come off its mount while this waits
      if (!gun) throw new ValidationError(VEHICLE_WEAPON_ERRORS.NPC_WORK);
      const fight = this.encounters.getActive(campaignId)!;
      const problem = workProblem(gun, this.inFight(campaignId, combatantId), fight.combatants, true);
      if (problem !== null) throw new ConflictError(problem);
      const done = work(fight.round === null ? null : fight.id);
      if (needed(done)) this.encounters.takeAidAction(campaignId, combatantId);
      return done;
    });
  }

  /** #594: whether the character can work on it where they are; outside a fight, and for what is on no vehicle, nothing is in the way. */
  assertCanWork(campaignId: string, gun: GunPlace | null): void {
    const fight = gun && this.encounters.getActive(campaignId);
    if (!fight) return;
    const me = fight.combatants.find((c) => c.kind === 'player') ?? { id: '' };
    const problem = workProblem(gun, me, fight.combatants);
    if (problem !== null) throw new ConflictError(problem);
  }

  /** #611 (Core PDF p.353): an Airhypo forces a dose on somebody with a Melee Attack of its own, without damage. Null: another weapon. */
  private airhypoAttack(characterId: string, hold: WeaponHold, req: WeaponRequest): CheckedWeapon | null {
    const row = this.inventoryService.airhypoRow(characterId, req.weaponInventoryId as string, hold.injuries);
    if (!row && req.drugId === undefined) return null;
    if (!row || req.attackKind !== 'melee' || isAimed(req.location) || req.fireMode !== undefined || req.weaponDamage !== undefined || req.arrowId !== undefined) throw new ValidationError(DRUG_ERRORS.AIRHYPO_ONLY);
    if (req.drugId === undefined) throw new ValidationError(DRUG_ERRORS.NO_DOSE);
    this.inventoryService.drugDose(characterId, req.drugId);
    const weapon: AttackWeapon = { damage: '', skill: 'Melee Weapon', rof: 1, own: { noDamage: true }, hurtHand: grabHurtHand(this.inventoryService.arms(characterId, hold.injuries), hold.injuries) } as AttackWeapon;
    return { row, weapon, coat: null, rangeNames: [], bonuses: [] };
  }

  /** What the character's hands, arms and plugs are like for a weapon. A run and a Linear Frame take their sets of Interface Plugs (#605, #610). */
  private holdOf(campaignId: string, state: WorldState): WeaponHold {
    const [frame] = this.framesOf(campaignId, state);
    return { injuries: this.getInjuries(state), body: this.playerBody(campaignId, state), plugsInUse: this.setsTaken(campaignId, state) + (frame?.working ? frame.plugs : 0) };
  }

  /** #519: a weapon of the catalog by its name; its facts go before what the client typed. */
  private namedCatalogWeapon(name: string, req: WeaponRequest): { weapon: AttackWeapon; rangeNames: string[] } {
    const found = namedWeapon(this.gameDataService.getAll().weapons as Weapon[], name);
    if (!found) throw new ValidationError(WEAPON_ERRORS.NAME);
    const facts = weaponRowFacts(null, found as unknown as Record<string, unknown>);
    if (facts.damage_missing) throw new ConflictError(WEAPON_ERRORS.NO_DAMAGE);
    const weapon = mergeWeaponFacts(facts, req);
    checkFire(req.fireMode, weapon);
    return { weapon: { ...weapon, keyed: req.attackKind !== 'thrown' }, rangeNames: rangeNamesOf(found) }; // #602: their own key, as far as anybody knows
  }

  /** #602 (Core PDF p.349-350): how a heavy exotic may be fired, and the BODY it takes. Before the attack counts; a Defense is a mount. */
  private checkLimits(campaignId: string, state: WorldState, view: CombatantView, weapon: AttackWeapon | null, { attackKind, fireMode, location }: Pick<WeaponRequest, 'attackKind' | 'fireMode' | 'location'>): void {
    if (attackKind !== 'ranged' || !weapon?.limits) return;
    const problem = limitProblem(weapon.limits, {
      mode: fireMode === undefined ? 'single' : fireMode === 'autofire' ? 'autofire' : 'area', aimed: isAimed(location),
      body: view.kind === 'player' ? this.playerBody(campaignId, state) : view.stats.BODY ?? null, mounted: view.mounted === true || view.defense_spot !== null || weapon.mounted === true,
    });
    if (problem !== null) throw new ConflictError(problem);
  }

  /**
   * #533: nor anybody with an arm out of use one that needs both, or any without a hand left.
   * #526: nobody in a Grapple uses a weapon that needs two hands. For one without an inventory row (that one is checked with its row), known by
   * its catalog name or the type somebody typed; what the catalog does not know stays unchecked.
   */
  private checkGrappled(campaignId: string, state: WorldState, view: CombatantView, { weaponName, weaponType, attackKind }: Pick<AttackRequest, 'weaponName' | 'weaponType'> & { attackKind?: AttackKind }): void {
    const name = weaponName ?? weaponType;
    // The character's own row was checked with what is in it; a Defense has no hands
    const arms = view.kind === 'player' || view.defense_spot !== null ? 2 : handsFree([], false, view.critical_injuries);
    if (arms === 0 && npcWeaponKind(attackKind ?? 'ranged') !== null) throw new ConflictError(CLOSE_ERRORS.HANDS);
    const wheel = view.kind === 'npc' || this.campaignManager.getCampaignCharacterId(campaignId) === null ? wheelHands(view.driving) : 0; // #589
    if (arms - wheel <= 0 && npcWeaponKind(attackKind ?? 'ranged') !== null) throw new ConflictError(CLOSE_ERRORS.HANDS);
    if ((view.grapple === null && arms - wheel >= 2) || name === undefined) return;
    const found = namedWeapon(this.gameDataService.getAll().weapons as Weapon[], name);
    const body = view.kind === 'player' ? this.playerBody(campaignId, state) : view.stats.BODY ?? null;
    if (found && !canHold(weaponRowFacts(null, found as unknown as Record<string, unknown>), 1, body)) throw new ConflictError(view.grapple ? GRAPPLE_ERRORS.TWO_HANDED : CLOSE_ERRORS.HANDS);
  }

  /** #519: the entry of the range table for a ranged attack (Core PDF p.173-174). The weapon says its type, else the client does; a throw has its own (#497). */
  private rangeOf(req: Pick<AttackRequest, 'attackKind' | 'fireMode' | 'weaponType' | 'distance'>, names: readonly string[]): NonNullable<CombatResult['range']> {
    const rows = this.gameDataService.getRangeTables();
    const mode = req.fireMode === 'autofire' ? 'autofire' : 'single'; // #271: its own entries (p.174)
    if (!rows.some((r) => r.mode === mode)) throw new ConflictError(RANGE_ERRORS.NO_TABLE);
    const thrown = req.attackKind === 'thrown' ? throwRow(rows) : undefined;
    if (req.attackKind === 'thrown' && !thrown) throw new ConflictError(RANGE_ERRORS.NO_TABLE);
    const own = thrown ?? rangeRowFor(rows, names, mode);
    const said = req.weaponType === undefined ? undefined : rangeRowByLabel(rows, req.weaponType, mode);
    if (req.weaponType !== undefined && !said) throw new ValidationError(RANGE_ERRORS.TYPE_INVALID);
    if (own && said && own !== said) throw new ValidationError(WEAPON_ERRORS.MISMATCH);
    const row = own ?? said;
    if (!row) throw new ConflictError(RANGE_ERRORS.TYPE_UNKNOWN);
    // #524: what explodes hurts everybody around its target, and nothing else does; a thrown grenade is known by its row
    if (req.attackKind === 'ranged' && isAreaWeapon(req.attackKind, row.weapon) !== (req.fireMode === 'blast')) throw new ValidationError(req.fireMode === 'blast' ? FIRE_ERRORS.NO_BLAST : FIRE_ERRORS.BLAST_ONLY);
    if (req.distance === undefined) throw new ValidationError(RANGE_ERRORS.DISTANCE_REQUIRED);
    const band = bandAt(row, req.distance);
    if (!band || band.dv === null) throw new ConflictError(RANGE_ERRORS.OUT_OF_RANGE);
    return { weapon: row.weapon, from: band.from, to: band.to, dv: band.dv };
  }

  /** What a round does (#553, #522), by its catalog row; one that does not fire for this character is refused. */
  private roundEffect(characterId: string, round: InventoryItem, npc = false): AmmoEffect {
    const hit = this.gameDataService.getItemByKey(round.item_key);
    if (hit?.catalogCategory !== 'ammunition') return { other: true };
    const needs = readAmmoNeeds(hit.item.requirements);
    if (needs !== undefined && (npc || !this.inventoryService.hasWorkingCyberware(characterId, needs))) throw new ConflictError(WEAPON_ERRORS.AMMO_NEEDS);
    return readAmmoEffect(hit.item.effect, hit.item.name);
  }

  /**
   * Apply one hit to a target (#272, #472). Synchronous, no I/O, never mutates `target`.
   *
   * `direct` and `brain` hits take a fixed `{ amount }` straight off HP: no SP, no ablation, multiplier 1, no crit
   * and no Mortally Wounded rule (Core p.187, p.221: that rule is for a Melee or Ranged Attack).
   *
   * `attack`: highest current SP among the sources covering the location (Core p.343/p.821); melee weapons and
   * Martial Arts halve that SP rounding up (Core PDF p.759, p.775), Brawling and ranged use it whole (p.766); the armor
   * ablates by 1 only when damage got through. An Aimed head shot multiplies the damage through SP by 2 (x3 with an
   * active Cracked Skull, evaluated before this hit's injury). Two or more 6s on d6 damage dice are a Critical Injury.
   * A Mortally Wounded target that is damaged (through SP or by a crit) suffers an injury of its own next to that of the crit (#530) and
   * its running Death Save Penalty rises by 1. A Critical Injury, rolled or Mortally Wounded, deals 5 Bonus Damage straight to HP (Core
   * p.188, FAQ p.5); HP floors at 0. The leg an Aimed Shot broke comes on top (#521, with its own Bonus Damage, FAQ). `{ amount }` never crits.
   */
  applyHit(target: HitTarget, hit: HitInput, rng?: RngFn): HitOutcome {
    let raw: number;
    let rolls: number[] = [];
    let sides = 0;
    if ('amount' in hit.damage) {
      const amount = hit.damage.amount;
      if (!isIntIn(amount, 0, MAX_HIT_AMOUNT)) throw new ValidationError('Invalid damage amount');
      raw = amount;
    } else {
      if (hit.kind !== 'attack') throw new ValidationError('Invalid damage dice');
      ({ rolls, sides } = hit.damage);
      if (!isIntIn(sides, 2, 12) || !Array.isArray(rolls) || rolls.length < 1 || rolls.length > 20
        || !rolls.every((r) => isIntIn(r, 1, sides))) {
        throw new ValidationError('Invalid damage dice');
      }
      const times = hit.damage.times ?? 1;
      if (!isIntIn(times, 1, 10)) throw new ValidationError('Invalid damage dice');
      raw = rolls.reduce((sum, r) => sum + r, 0) * times;
    }

    const hpBefore = target.hp.current;
    const named = CombatService.namedInjury(hit.named, target.injuries, target.id);
    const namedBonus = named ? CRITICAL_BONUS_DAMAGE : 0;
    if (hit.kind !== 'attack') {
      return {
        damage: {
          kind: hit.kind,
          raw_damage: raw,
          armor_sp: 0,
          effective_sp: 0,
          sp_after_ablation: 0,
          multiplier: 1,
          penetrating_damage: raw,
          bonus_damage: namedBonus,
          armor_source: null,
          ablated: [],
        },
        hpAfter: safeNumber(hit.chokes && chokeSpares(hpBefore, raw) ? 1 : Math.max(0, hpBefore - raw - namedBonus)),
        injuries: [],
        ...(named ? { aimedInjury: named } : {}),
        deathSavePenaltyAfter: target.deathSavePenalty,
        mortal: false,
        ablate: false,
        damaged: raw + namedBonus > 0,
      };
    }

    const { location, attackKind } = hit;
    const locationArmor = effectiveArmorSp(target.sources, location);
    const currentSp = locationArmor.current;
    const halves = attackKind === 'melee' || attackKind === 'martial_arts';
    // #602: compared with what is there, before a Melee Attack halves it
    const ignored = hit.ignoresBelow !== undefined && currentSp > 0 && currentSp < hit.ignoresBelow;
    const effectiveSp = ignored ? 0 : halves ? Math.ceil(currentSp / 2) : currentSp;
    const throughSp = safeNumber(Math.max(0, raw - effectiveSp));
    // Armor ablates only "if you ended up taking any damage"
    const ablate = hit.armorOnly ? currentSp > 0 : throughSp > 0 && !ignored && hit.ablate !== 0;
    const newSp = ablate ? safeNumber(Math.max(0, currentSp - (hit.ablate ?? 1))) : currentSp;
    const aimed = location === 'head';
    const multiplier = aimed ? headMultiplier(target.injuries) : hit.aim === 'weak_point' ? WEAK_POINT.times : 1;
    const penetrating = safeNumber(throughSp * multiplier);

    const sixes = sides === 6 ? rolls.filter(r => r === 6).length : 0;
    const critical = !target.vehicle && !hit.hazard && !hit.spares && !hit.noInjury && sixes >= 2;
    const mortal = !target.vehicle && !hit.hazard && hpBefore <= 0 && (penetrating > 0 || critical || named !== undefined);
    // #530: every trigger gives an injury of its own (FAQ p.5), and none that the target has by then: first what the strike names (#527),
    // then the double sixes, then the one somebody Mortally Wounded suffers whenever they are damaged
    let suffered = named ? [...target.injuries, named] : target.injuries;
    const injuries: ActiveCriticalInjury[] = [];
    const suffer = (): boolean => {
      const rolled = this.rollUnheldInjury(location, suffered, rng);
      if (!rolled) return false;
      const injury = CombatService.sided(rolled, suffered, target.id);
      injuries.push(injury);
      suffered = [...suffered, injury];
      // #599: another one, which cannot be the same again since the target has that now; it brings no Bonus Damage
      if (hit.again !== undefined && injury.name.toLowerCase() === hit.again.toLowerCase()) suffer();
      return true;
    };
    if (critical) suffer();
    const another = mortal && !hit.spares && !hit.noInjury && suffer();
    // Every Critical Injury deals its Bonus Damage (A8), the double sixes also when the table has nothing left to give
    let bonus = CRITICAL_BONUS_DAMAGE * ((critical ? 1 : 0) + (another ? 1 : 0));
    const leg = !named && hit.aim === 'leg' && penetrating > 0 && !hit.spares && !hit.noInjury ? this.brokenLeg(suffered) : undefined;
    const aimedInjury = named ?? (leg && CombatService.sided(leg, suffered, target.id));
    if (aimedInjury) bonus += CRITICAL_BONUS_DAMAGE;
    const left = hpBefore - penetrating - bonus;
    const stunned = hit.stuns === true && hpBefore >= 1 && left < 1;
    const hpAfter = safeNumber(stunned || (hit.spares && hpBefore > 1 && left < 0) ? 1 : Math.max(0, left));

    return {
      damage: {
        kind: 'attack',
        raw_damage: raw,
        armor_sp: currentSp,
        ...(ignored ? { armor_ignored: true as const } : {}), ...(hit.armorOnly ? { armor_lowered: true as const } : {}),
        effective_sp: effectiveSp,
        sp_after_ablation: newSp,
        multiplier,
        penetrating_damage: penetrating,
        bonus_damage: bonus,
        attack_kind: attackKind,
        location,
        armor_source: locationArmor.source?.name ?? null,
        ablated: [],
      },
      hpAfter,
      injuries,
      ...(aimedInjury ? { aimedInjury } : {}),
      deathSavePenaltyAfter: mortal ? nextPenalty(target.deathSavePenalty) : target.deathSavePenalty,
      mortal,
      ablate,
      damaged: penetrating > 0 || bonus > 0,
      ...(stunned ? { stunned: true as const } : {}),
    };
  }

  /**
   * The one writer of a hit on the player (#472). Synchronous: runs inside the caller's own `updateJson` updater
   * (never a nested `updateJson`, no `await`). Mutates `state.character`: legacy world-state armor ablation (attack
   * hits without a linked inventory character), the Mortally Wounded penalty, the injury, HP, and clears `stabilized`
   * whenever the hit `damaged` (owner ruling F-S07-025, also at HP 0). The caller must call `finalize()` exactly once,
   * after its final `validateAndWrite`, inside the updater. No world-state character -> 400 `No character in campaign`.
   */
  applyHitToPlayer(campaignId: string, state: WorldState, hit: HitInput, rng?: RngFn): PlayerHit {
    if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    const character = state.character;
    const hp = this.getCharacterHp(state);
    const armor = hit.kind === 'attack'
      ? this.armorSources(campaignId, state)
      : { characterId: null, sources: [] as ArmorSource[] };
    const inventoryCharacterId = armor.characterId;
    const before = this.getInjuries(state);
    const running = clampInt(character.death_save_penalty, 0, MAX_RUNNING_PENALTY);
    const out = this.applyHit(
      { hp, sources: armor.sources, injuries: before, deathSavePenalty: running, id: 'player' },
      hit,
      rng,
    );

    const location = hit.kind === 'attack' ? hit.location : null;
    const newSp = out.damage.sp_after_ablation;
    if (location !== null && inventoryCharacterId === null && newSp !== out.damage.armor_sp) {
      if (!character.armor || typeof character.armor !== 'object') {
        character.armor = {
          head_sp: { current: 0, max: 0 },
          body_sp: { current: 0, max: 0 },
        };
      }
      const structured = character.armor as {
        head_sp: { current: number; max: number };
        body_sp: { current: number; max: number };
      };
      if (location === 'head') structured.head_sp.current = newSp;
      else structured.body_sp.current = newSp;
    }
    if (out.mortal) character.death_save_penalty = out.deathSavePenaltyAfter;
    const added = newInjuries(out);
    if (added.length > 0) character.critical_injuries = withInjuries(this.getInjuries(state), added);
    if (!character.hp) character.hp = { current: 40, max: 40 };
    character.hp.current = out.hpAfter;
    const stabilizationLost = out.damaged && character.stabilized === true;
    if (out.damaged && character.stabilized !== undefined) delete character.stabilized;
    if (out.damaged || added.length > 0) this.endCovered(state);
    const row = out.damaged ? this.playerRow(campaignId) : undefined;
    if (row) this.encounters.wakeSleeper(campaignId, row.id); // #600

    const damage: DamageBreakdown = {
      ...out.damage,
      armor_source: inventoryCharacterId !== null ? out.damage.armor_source ?? null : null,
      ablated: [],
    };
    let finalized = false;
    const finalize = (): Pick<CombatResult, 'dropped_by_injury'> => {
      if (finalized) return {};
      finalized = true;
      // Inventory mode: ablate after validation; synchronous, no await since the sources were read. Every covering
      // source with SP left loses 1 (or the hit's `ablate`).
      if (location !== null && inventoryCharacterId !== null && out.ablate) {
        damage.ablated = this.inventoryService.ablateArmor(inventoryCharacterId, location, hit.kind === 'attack' ? hit.ablate : undefined);
        damage.sp_after_ablation = effectiveArmorSp(this.inventoryService.getArmorSources(inventoryCharacterId), location).current;
      }
      return droppedSaid(added.length > 0 ? this.loseParts(campaignId, state, this.playerRow(campaignId)?.id, before, added) : []);
    };
    return { outcome: out, damage, stabilizationLost, finalize };
  }

  /** #532: whether a weapon without an inventory row needs the hurt hand; likewise only one the catalog knows. */
  private typedHurtHand(campaignId: string, state: WorldState, view: CombatantView, { weaponName, weaponType }: Pick<AttackRequest, 'weaponName' | 'weaponType'>): boolean {
    const player = view.kind === 'player';
    return namedHurtHand(this.gameDataService.getAll().weapons as Weapon[], weaponName ?? weaponType, player ? this.playerBody(campaignId, state) : view.stats.BODY ?? null, player ? this.getInjuries(state) : view.critical_injuries);
  }

  /** A character's side of an attack: STATs after armor, wounds and lowered STATs, and their own Skills (#470, #570). */
  private characterSide(campaignId: string, state: WorldState, view: CombatantView): DefenderSide {
    const hp = this.getCharacterHp(state);
    const wound = woundState(hp.current, hp.max);
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const armorPenalty = characterId !== null ? this.inventoryService.getArmorPenalty(characterId) : 0;
    const shifts = this.statShifts(state);
    const effective = (name: 'REF' | 'DEX'): number | null => {
      const base = this.playerStat(state, name);
      return base === null ? null : effectiveStat(name, base, { armorPenalty, wound, ...shifts });
    };
    return {
      view, ref: effective('REF'), dex: effective('DEX'), skills: skillLookupFromList(this.playerSkillList(campaignId, state)), wound, armorPenalty,
      grappled: this.grappled(campaignId), injuries: this.mobilityInjuries(campaignId, state), ...this.gearNow(campaignId, state),
    };
  }

  /** An NPC row as the target. A drone (#582) defends as whoever runs it, unless the GM gave its row a DEX of its own; an emplaced one (#583) stands still. */
  private npcDefender(campaignId: string, state: WorldState, view: CombatantView): DefenderSide {
    if (view.vehicle) return npcSide(view); // #590: `planAttack` gives it no defense
    const pool = defensePool(state, view.id);
    if (pool === null || (view.stats.DEX !== undefined && !(pool.by === 'nobody' && pool.still))) return npcSide(view);
    const none: DefenderSide = { view, ref: null, dex: null, skills: skillLookupFromMap({}), wound: null };
    if (pool.by === 'nobody' || (pool.by === 'character' && this.playerRow(campaignId)?.unconscious)) return { ...none, helpless: true }; // #526
    if (pool.by === 'character') return state.character ? this.characterSide(campaignId, state, view) : none;
    return { ...none, combatNumber: pool.combat_number };
  }

  /** Whether a combatant could put a shield in the way now, of this attack or of any, so somebody has to say if they do (#525). */
  canInterpose(campaignId: string, state: WorldState, view: CombatantView, attack?: InTheWay): boolean {
    const shield = view.unconscious ? null : this.shieldOf(campaignId, state, view);
    return shieldUp(shield) && (attack === undefined || shieldProblem(shield, attack) === null);
  }

  /**
   * #595 (Core PDF p.166): who dodges for the bike this is, or is on, and can: REF 8, awake, aware of it, and the character only while a set of
   * Interface Plugs works (an NPC's are the table's word). Read before the attack counts, as `unseen` is. `bike`: the row of the vehicle.
   */
  private steerer(campaignId: string, state: WorldState, target: CombatantView, attackerId?: string, all: readonly CombatantView[] = this.encounters.getActive(campaignId)?.combatants ?? []): { driver: CombatantView; bike: string } | null {
    const found = steererOf(target, all, all.find((c) => c.id === attackerId));
    if (!found || this.encounters.unseen(campaignId).includes(found.driver.id) || !this.dodgesAlone(campaignId, state, found.driver)) return null;
    if (found.driver.kind === 'player') {
      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      if (!characterId || this.inventoryService.plugSets(characterId) === 0) return null;
    }
    return found;
  }

  /** The side of whoever is attacked; with a steerer that one's, for the target. */
  private defenderOf(campaignId: string, state: WorldState, view: CombatantView, steerer: { driver: CombatantView } | null): DefenderSide {
    const who = steerer?.driver ?? view;
    const side = who.kind === 'player' ? this.characterSide(campaignId, state, who) : this.npcDefender(campaignId, state, who);
    return who.id === view.id ? side : { ...side, view, steerer: who };
  }

  /** Whether a combatant can dodge a shot now, so somebody has to say if they do (REF 8, a drone as whoever runs it), or the driver of their bike for them (#595). */
  canDodge(campaignId: string, state: WorldState, view: CombatantView, attackerId?: string): boolean {
    return this.steerer(campaignId, state, view, attackerId) !== null || this.dodgesAlone(campaignId, state, view);
  }

  private dodgesAlone(campaignId: string, state: WorldState, view: CombatantView): boolean {
    if (view.unconscious || view.vehicle || isHumanShield(view)) return false; // #526, #590
    if (view.defense_spot === null && cannotDodge(view.kind === 'player' ? this.mobilityInjuries(campaignId, state) : view.critical_injuries)) return false; // #533
    const side = view.kind === 'player' ? this.characterSide(campaignId, state, view) : this.npcDefender(campaignId, state, view);
    return !side.helpless && (side.combatNumber !== undefined || (side.ref ?? 0) >= DODGE_MIN_REF);
  }

  /** #787: what the target of an enemy's attack that waits can do about it. Against a Melee Attack or a Grab they roll anyway. */
  private withReactions(campaignId: string, state: WorldState, view: EncounterView, turn: EnemyTurn): EnemyTurnView {
    const target = turn.step === 'reaction' ? view.combatants.find((c) => c.id === turn.intent.target) : undefined;
    const { kind, area, act } = turn.intent;
    if (!target || act !== 'attack' || !kind) return turn;
    const attack: InTheWay = { kind, head: area === 'head', attackerId: turn.by };
    const shield = target.unconscious ? null : this.shieldOf(campaignId, state, target);
    return {
      ...turn,
      reactions: {
        dodge: this.steerer(campaignId, state, target, turn.by) === null && target.defense_spot === null && cannotDodge(target.kind === 'player' ? this.mobilityInjuries(campaignId, state) : target.critical_injuries) ? ENEMY_TURN_ERRORS.HURT // #533
          : !usesRange(kind) ? ENEMY_TURN_ERRORS.OPPOSED : this.canDodge(campaignId, state, target, turn.by) || ENEMY_TURN_ERRORS.NO_DODGE,
        shield: this.canInterpose(campaignId, state, target, attack) || (shieldUp(shield) && shieldProblem(shield, attack)) || SHIELD_ERRORS.NONE,
      },
    };
  }

  /**
   * The rolls of one attack, shared by every attack (#272, #582): the defender's d10, if they roll one, then the attacker's (FAQ p.13:
   * a dodge is rolled first and is the DV), both with criticals; the caller rolls the damage. Synchronous.
   */
  private rollAttack(campaignId: string, attacker: AttackerSide, defender: DefenderSide, req: Pick<AttackRequest, 'attackKind' | 'location' | 'dodge' | 'interpose' | 'modifiers'> & { dv?: number; unseen?: boolean; at?: readonly string[]; second?: SecondRoll; glass?: boolean }, rng?: RngFn): RolledAttack {
    const { attackKind } = req;
    const by = attacker.runBy ?? attacker.view.id; // #626: a Defense is not afraid, the character who runs it is
    const afraid = this.afraid(campaignId, by, req.at ?? [defender.view.id]);
    const plan = planAttack(attacker, defender, { ...req, afraid }, buildAppliedModifiers); // #785: the window shows its odds by the same plan
    if ('problem' in plan) throw CombatService.noRoll(plan.problem);
    const { mode, attack: own } = plan;
    const roll = (mine: () => Pool): { attack: AttackResolution; defense: DefenseResolution } => {
      if (!plan.defense) CombatService.noDefense(defender, rng);
      const defense: DefenseResolution = plan.defense ? CombatService.rollDefense(defender, mode, plan.defense, rng) : mode === 'dv' ? { mode, dv: plan.dv } : { mode };
      const threshold = defense.total !== undefined ? Math.max(defense.total, plan.floor ?? -Infinity) : plan.dv ?? 0;
      const { stat, skill, terms } = mine();
      const modifier = sumModifiers(terms);
      const pool = rollPool(stat, skill, modifier, rng);
      return { defense, attack: {
        hit: mode === 'none' || checkAgainstDV(pool.total, threshold),
        rollResult: pool.total,
        dv: threshold,
        critical: pool.critical,
        fumble: pool.fumble,
        d10Roll: pool.d10Roll,
        stat,
        skill,
        modifier,
        applied_modifiers: terms,
        explodingD10: pool.explodingD10,
        penaltyD10: pool.penaltyD10,
      } };
    };
    let { attack, defense } = roll(() => own);
    const fumble = attack.fumble === true;
    if (attacker.armorPenalty !== undefined) attack.armor_penalty = attacker.armorPenalty;
    const { second } = req;
    if (second && !attack.hit && attack.dv - attack.rollResult <= second.by) {
      const missed = { first: attack.rollResult, dv: attack.dv };
      ({ attack, defense } = roll(() => ({ stat: second.adds, skill: 0, terms: second.luck() }))); // #599: nothing else of the first roll counts
      attack.second_chance = missed;
    }
    if (isMeleeAttack(attackKind)) this.encounters.logMelee(campaignId, attacker.view.id, defender.view.id, attackKind, { hit: attack.hit, landed: attack.hit && !req.interpose && !req.glass }); // #527
    return { attack, defense, fumble, attacker_id: attacker.view.id, target_id: defender.view.id, target_kind: defender.view.kind };
  }

  private static noRoll(problem: AttackRollProblem): Error {
    if (problem === 'held') return new ConflictError(GRAPPLE_ERRORS.NO_DODGE);
    if (problem === 'cannot_dodge') return new ConflictError(ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
    return problem === 'stat_missing' ? new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING) : new ValidationError('dv is required for ranged attacks');
  }

  /** #789: whoever does not defend uses up the die they would have rolled, so after an undo nobody saves a good one for the next attack. */
  private static noDefense(defender: { view: Pick<CombatantView, 'id'>; steerer?: Pick<CombatantView, 'id'> }, rng?: RngFn): undefined {
    if (!rng && diceStream()) asOpponent((defender.steerer ?? defender.view).id, () => rollPool(0, 0, 0));
  }

  /** The defender's own roll (`defensePlan`) + 1d10. */
  private static rollDefense(defender: DefenderSide, mode: DefenseMode, { stat, skill, terms }: Pool, rng?: RngFn): DefenseResolution {
    const d = asOpponent((defender.steerer ?? defender.view).id, () => rollPool(stat, skill, sumModifiers(terms), rng));
    return {
      mode, total: d.total, d10Roll: d.d10Roll, explodingD10: d.explodingD10, penaltyD10: d.penaltyD10,
      stat, skill, applied_modifiers: terms,
      ...(defender.combatNumber !== undefined ? { combat_number: true as const } : {}),
      ...(defender.armorPenalty !== undefined ? { armor_penalty: defender.armorPenalty } : {}), ...(defender.steerer ? { steered_by: defender.steerer.name } : {}),
    };
  }

  /**
   * One attack of a drone (#582, Core PDF p.214): its Combat Number, or the Skills of the character who runs it. Synchronous,
   * inside the caller's `updateJson` updater AND a SQLite transaction; it changes `state.character` and the encounter, so a
   * caller that catches what this throws restores both. No weapon quality, no wounds of its own; every refusal comes before
   * the first die.
   */
  defenseStrike(campaignId: string, state: WorldState, strike: DefenseStrike, rng?: RngFn): CombatResult {
    const { arm, location } = strike;
    if (arm.kind === undefined || arm.damage === undefined || arm.problem !== undefined || arm.area !== undefined) throw new ConflictError(ENCOUNTER_ERRORS.DEFENSE_WEAPON);
    if (arm.no_aimed && isAimed(location)) throw new ConflictError(EXOTIC_ERRORS.AIMED); // #602
    const { count, sides } = parseWeaponDamage(arm.damage);
    const view = this.actingDefense(campaignId, strike.combatantId);
    const target = this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === strike.targetId);
    if (!target) throw new NotFoundError('Combatant');
    if (view.id === target.id) throw new ValidationError(ENCOUNTER_ERRORS.SAME_COMBATANT);
    CombatService.liveOrThrow(target);
    if (target.kind === 'player' && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    if (target.kind === 'npc' && target.hp === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    const wrong = areaProblem(location, target);
    if (wrong) throw new ConflictError(wrong); // #590
    this.checkInterpose(campaignId, state, target, strike, { kind: arm.kind, head: isAimed(location), attackerId: view.id });
    const glass = this.glassFor(campaignId, target.id, view.id, strike.noGlass);

    const attacker = this.defenseAttacker(campaignId, state, view, strike);
    const defender = this.defenderOf(campaignId, state, target, this.steerer(campaignId, state, target, view.id));
    const { fumble: _first, ...r } = this.rollAttack(campaignId, attacker, defender, { attackKind: arm.kind, location, dodge: strike.dodge, interpose: strike.interpose, glass: glass !== null, dv: strike.dv, modifiers: strike.modifiers }, rng);

    const hpBefore = target.kind === 'player' ? this.getCharacterHp(state).current : target.hp!.current;
    const result: CombatResult = { ...r, hp_before: hpBefore, hp_after: hpBefore, death_save_required: false };
    if (!r.attack.hit) return result;
    const rolls = arm.effect.noDamage ? [] : rollDamage(count, sides, rng).rolls;
    if (glass || strike.interpose || target.stasis) return { ...result, ...this.hitInTheWay(campaignId, state, target, { rolls, sides, attackKind: arm.kind }, arm.effect, glass, rng) };
    this.touched(campaignId, target.id, arm.kind);
    return { ...result, ...this.landRound(campaignId, state, target, { rolls, sides, location, attackKind: arm.kind }, arm.effect, rng) };
  }

  /** The row of a Defense that attacks now. */
  private actingDefense(campaignId: string, id: string): CombatantView {
    const view = this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === id);
    if (!view) throw new NotFoundError('Combatant');
    CombatService.liveOrThrow(view);
    const ambush = this.encounters.openAmbush(campaignId);
    if (ambush) throw new ConflictError(notYet(ambush)); // #528: a Defense is on no side of an ambush
    return view;
  }

  /** Who rolls for a Defense: a Combat Number, or the character who runs it with their own STAT and Skills (Core PDF p.214-215). */
  private defenseAttacker(campaignId: string, state: WorldState, view: CombatantView, { arm, combatNumber }: Pick<DefenseStrike, 'arm' | 'combatNumber'>): AttackerSide {
    if (combatNumber !== undefined) return { view, stat: combatNumber, skill: 0, wound: null };
    const [kind, own] = [arm.kind!, this.characterSide(campaignId, state, view)];
    const stat = CombatService.statOrThrow(attackStatName(kind) === 'REF' ? own.ref : own.dex);
    const skill = attackSkillLevel(kind, arm.skill, own.skills);
    return {
      view, runBy: this.playerRow(campaignId)?.id, stat, skill, wound: own.wound, armorPenalty: own.armorPenalty,
      chip: attackChipTerm(own.chips ?? [], kind, arm.skill, skill), painless: own.painless, grappled: own.grappled, injuries: own.injuries, role: this.roleTerm(campaignId, 'precision'),
    };
  }

  /**
   * A Defense fires a grenade, a rocket or a shotgun shell (#773, Core PDF p.175, p.214-215): one attack roll, by whoever `defenseStrike` says,
   * then everything of `areaAttack`. A blast that misses waits for the GM like any other. Same terms as `defenseStrike`.
   */
  defenseArea(campaignId: string, state: WorldState, strike: DefenseAreaStrike, rng?: RngFn): AreaAttackResult {
    const { arm } = strike;
    if (arm.kind !== 'ranged' || arm.damage === undefined || arm.problem !== undefined || arm.area === undefined) throw new ConflictError(ENCOUNTER_ERRORS.DEFENSE_WEAPON);
    const mode = arm.area;
    const blast = mode === 'blast';
    const view = this.actingDefense(campaignId, strike.combatantId);
    if (blast && this.encounters.waitingBlast(campaignId)) throw new ConflictError(FIRE_ERRORS.BLAST_WAITS);
    if (!blast && strike.targets.some((t) => t.id === view.id)) throw new ValidationError(ENCOUNTER_ERRORS.SAME_COMBATANT);
    if (!blast && (strike.targets.length === 0 || strike.targets.some((t) => t.cover_hp !== undefined))) throw new ValidationError(FIRE_ERRORS.TARGETS);
    if (blast && strike.dv === undefined) throw new ValidationError('dv is required for ranged attacks');
    const inArea = this.inArea(campaignId, state, this.encounters.getActive(campaignId)!.id, strike.targets, { kind: 'ranged', attackerId: view.id }, []);
    const targets = this.withoutHeld(campaignId, state, inArea, blast);

    const { attack } = this.rollAttack(campaignId, this.defenseAttacker(campaignId, state, view, strike), CombatService.square(view), {
      attackKind: 'ranged', location: 'body', dodge: false, dv: blast ? strike.dv : SHELL.dv, modifiers: strike.modifiers, at: strike.targets.map((t) => t.id),
    }, rng);
    const result: AreaAttackResult = {
      area: mode, attacker_id: view.id, attack, targets: [],
      ...(arm.ammo ? { ammo: { name: InventoryService.weaponName(arm.ammo), ...(arm.effect.other ? { gm: true as const } : {}) } } : {}),
    };
    const lands: Blast = { total: attack.rollResult, dv: attack.dv, attackKind: 'ranged', dice: blast ? parseWeaponDamage(arm.damage) : SHELL.dice, effect: arm.effect };
    if (attack.hit) return { ...result, ...this.landArea(campaignId, state, mode, targets, lands, rng) };
    if (!blast) return result;
    return { ...result, waiting: this.keepBlast(campaignId, { ...lands, attacker_id: view.id, attacker: view.name, weapon: InventoryService.weaponName(arm.name), ...(arm.ammo ? { ammo: InventoryService.weaponName(arm.ammo) } : {}) }) };
  }

  /** The missed blast waits until somebody says where it goes off (#524). */
  private keepBlast(campaignId: string, blast: Omit<WaitingBlast, 'id'>): BlastView {
    const waiting = { ...blast, id: randomUUID() };
    this.encounters.setWaitingBlast(campaignId, waiting);
    return blastView(waiting);
  }

  /** An area attack is aimed at a place, so nobody defends before the DV is beaten. */
  private static square(view: CombatantView): DefenderSide {
    return { view, ref: null, dex: null, skills: skillLookupFromMap({}), wound: null };
  }

  /** #526: whoever is held in the way of a shell is hit there, once. */
  private withoutHeld(campaignId: string, state: WorldState, inArea: readonly InArea[], blast: boolean): readonly InArea[] {
    const held = blast ? [] : inArea.flatMap(({ view, interpose }) => (interpose ? this.shieldOf(campaignId, state, view)?.of ?? [] : []));
    return inArea.filter(({ view }) => !held.includes(view.id));
  }

  /** #603 (Core PDF p.348): the armor at that place loses SP, and nobody is hurt. */
  private static acid(by: number, location: 'head' | 'body', attackKind: AttackKind): HitInput {
    return { kind: 'attack', damage: { amount: 0 }, location, attackKind, ablate: by, armorOnly: true };
  }

  /** #603 (Core PDF p.350): Unconscious at 1 HP, for a minute as after a Choke. There is nobody in a Defense to go out. After the hit is written. */
  private knockOut(campaignId: string, view: Pick<CombatantView, 'id' | 'defense_spot'>, { stunned }: HitOutcome, state?: WorldState): Pick<CombatResult, 'unconscious'> {
    if (!stunned || typeof view.defense_spot === 'string') return {};
    if (state?.character && !this.playerRow(campaignId)) state.character.unconscious = { at: new Date().toISOString(), minutes: UNCONSCIOUS_MINUTES }; // #593: outside a fight the character keeps it
    else this.encounters.setUnconscious(campaignId, view.id, true);
    return { unconscious: true };
  }

  /** #603: what a shot takes out of the battery pack, hit or miss; undefined for a weapon without one. Inside the attack unit; `own.row` is read again. */
  private spendCharge(own: CheckedWeapon & { characterId: string }, count: number): CombatResult['ammo'] {
    if (!own.powered) return undefined;
    own.row = this.inventoryService.spendCharge(own.characterId, own.row, count);
    return { name: BATTERY_NAME, left: this.inventoryService.roundsLeft(own.characterId, own.row) };
  }

  /** What a round that hits does to its target, written at once: its dice, or the check its text asks for (no dice are needed then). Same terms as `land`. */
  private landRound(
    campaignId: string, state: WorldState, target: CombatantView, dice: { rolls: number[]; sides: number; times?: number; location: 'head' | 'body'; attackKind: AttackKind }, effect: AmmoEffect, rng?: RngFn,
  ): Partial<CombatResult> {
    const { rolls, sides, times, location, attackKind } = dice;
    if (!effect.noDamage) {
      const hit = this.land(campaignId, state, target, { kind: 'attack', damage: { rolls, sides, times }, location, attackKind, ...roundOf(effect) }, rng);
      return { ...hit, ...this.catchFire(campaignId, target.id, effect, hit.damage) };
    }
    if (effect.lowersSp !== undefined) return this.land(campaignId, state, target, CombatService.acid(effect.lowersSp, location, attackKind), rng); // #603
    if (!effect.resist) return {};
    if (target.defense_spot !== null) return { no_effect: true }; // nothing that lives in a Defense, and no cyberware (FAQ p.4)
    const resist = this.resistCheck(campaignId, state, target, effect.resist, rng);
    const hit = this.failedHit(resist);
    return { resist, ...(hit ? this.land(campaignId, state, target, hit, rng) : {}) };
  }

  /** #773 (Core PDF p.347): damage that got through armor sets the target on fire when the ammunition does that. */
  private catchFire(campaignId: string, id: string, { burns }: AmmoEffect, damage: DamageBreakdown | undefined): { ignited?: number } {
    if (burns === undefined || !damage || damage.penetrating_damage <= 0) return {};
    this.encounters.ignite(campaignId, id, burns);
    return { ignited: burns };
  }

  /**
   * #773 (Core PDF p.180, p.347): the end of a Turn hurts whoever is on fire, straight to HP. A Defense that acts on somebody else's Turn burns
   * when a new Round begins. `already`: what another fire did to them at the end of this Turn (a burning cyberdeck); only the worse one counts.
   * Changes `state`; a line for each.
   */
  burn(campaignId: string, state: WorldState, { ended, newRound }: { ended: string | null; newRound: boolean }, already: (view: CombatantView) => number): string[] {
    const lines: string[] = [];
    for (const c of this.encounters.getActive(campaignId)?.combatants ?? []) {
      const fire = Math.max(c.burning ?? 0, c.hot_zone ?? 0); // #537: a hot zone is a fire, and only the worst one counts
      if (fire === 0 || c.defeated || isWreck(c) || !(c.id === ended || (newRound && c.defense_spot === ''))) continue;
      if (c.kind === 'player' ? !state.character : c.hp === null) continue;
      const amount = fire - already(c);
      if (amount <= 0) continue;
      const hit = this.land(campaignId, state, c, { kind: 'direct', damage: { amount } });
      lines.push(`${c.name.slice(0, 60)} ${c.hot_zone !== null && c.hot_zone >= (c.burning ?? 0) ? 'is in a hot zone' : 'is on fire'}: ${amount} straight to HP (${leftText(hit)})`);
    }
    return lines;
  }

  // ── #537 Hazards (Core PDF p.181-182) ────────────────────────────────────

  /**
   * A hazard begins for somebody in the fight, on the table's word: no Action, never the Turn. Named by the GM while no fight is on, the
   * character's own starts one, since only a fight counts Turns. Electricity hits at once. Every refusal comes before any change.
   * Changes `state`; synchronous, inside the caller's transaction.
   */
  startHazard(campaignId: string, state: WorldState, { who, hazard, level, now }: HazardRequest, rng?: RngFn): HazardResult {
    const target = this.exposed(campaignId, state, who);
    if (target.defense_spot !== null) throw new ConflictError(HAZARD_ERRORS.DEFENSE);
    if (target.defeated) throw new ConflictError(HAZARD_ERRORS.DOWN);
    this.hpOrThrow(state, target);
    const { id } = target;
    const rows = this.gameDataService.getHazards();
    const on = this.encounters.hazardsOf(campaignId, id);
    const result: HazardResult = { combatant_id: id, name: target.name, hazard };
    const { round, active_combatant_id: active } = this.encounters.getActive(campaignId)!;
    if (hazard === 'fire' || hazard === 'radiation') {
      const damage = fireDamage(rows, hazard, level);
      if (damage === null) throw new ConflictError(HAZARD_ERRORS.NO_DATA);
      if (hazard === 'fire' ? damage <= (on.burning ?? 0) : damage === on.hot_zone) throw new ConflictError(HAZARD_ERRORS.ALREADY);
      if (hazard === 'fire') this.encounters.ignite(campaignId, id, damage);
      else this.encounters.setHazard(campaignId, id, { hot_zone: damage });
      return result;
    }
    if (hazard === 'electrocution') {
      const dice = hazardDice(rows, hazard);
      if (!dice) throw new ConflictError(HAZARD_ERRORS.NO_DATA);
      if (on.electric) throw new ConflictError(HAZARD_ERRORS.ALREADY);
      // In their own Turn it begins again with the next one
      this.encounters.setHazard(campaignId, id, { electric: { ...dice, ...(round !== null && active === id ? { skip: true as const } : {}) } });
      return { ...result, hit: this.electrocute(campaignId, state, target, dice, rng) };
    }
    const body = this.bodyOf(campaignId, state, target);
    const vacuum = hazard === 'vacuum' ? hazardDice(rows, hazard) : null;
    if (hazard === 'vacuum' && !vacuum) throw new ConflictError(HAZARD_ERRORS.NO_DATA);
    if (hazard === 'vacuum' && this.intOf(state, target) === null) throw new ConflictError(HAZARD_ERRORS.INT);
    // Said again, the breath they hold goes on: it can only get shorter
    const until = Math.min(on.breath?.until ?? Infinity, breathUntil(round, body, now));
    if (on.breath && (vacuum !== null) === (on.breath.vacuum !== undefined) && until === on.breath.until) throw new ConflictError(HAZARD_ERRORS.ALREADY);
    this.setBreath(campaignId, state, target, { until, ...(vacuum ? { vacuum } : {}) });
    return result;
  }

  /** It is over: the fire is out, they left the zone, breathe again (which gives back what the vacuum took) or are away from the source. */
  endHazard(campaignId: string, state: WorldState, { who, hazard }: HazardRequest): HazardResult {
    const target = this.exposed(campaignId, state, who);
    const { id } = target;
    const on = this.encounters.hazardsOf(campaignId, id);
    const there: Record<HazardName, boolean> = {
      fire: on.burning !== undefined, radiation: on.hot_zone !== undefined, electrocution: on.electric !== undefined,
      drowning: on.breath !== undefined && !on.breath.vacuum, vacuum: on.breath?.vacuum !== undefined,
    };
    if (!there[hazard]) throw new ConflictError(HAZARD_ERRORS.NOT_ON);
    if (hazard === 'fire' && there.radiation) throw new ConflictError(HAZARD_ERRORS.HOT_ZONE);
    if (hazard === 'fire') this.encounters.smother(campaignId, id);
    else if (hazard === 'radiation') this.encounters.setHazard(campaignId, id, { hot_zone: undefined });
    else if (hazard === 'electrocution') this.encounters.setHazard(campaignId, id, { electric: undefined });
    else this.setBreath(campaignId, state, target, undefined);
    return { combatant_id: id, name: target.name, hazard };
  }

  /** The combatant a hazard is about. A name nobody in the fight has can still be the character's, whose fight begins with it. */
  private exposed(campaignId: string, state: WorldState, who: HazardRequest['who']): CombatantView {
    const found = this.meant(campaignId, state, who);
    if (found) return found;
    this.startFight(campaignId, state);
    const me = this.playerRow(campaignId);
    if (!me) throw new ConflictError(HAZARD_ERRORS.WHO);
    return me;
  }

  /** The combatant somebody means, by id or by name; null: the character, who is not on the board. */
  private meant(campaignId: string, state: WorldState, who: HazardRequest['who']): CombatantView | null {
    if ('id' in who) return this.inFight(campaignId, who.id);
    const key = dedupNameKey(who.name);
    const all = (this.encounters.getActive(campaignId)?.combatants ?? []).filter((c) => dedupNameKey(c.name) === key);
    const up = all.filter((c) => !c.defeated);
    const found = up.length > 0 ? up : all;
    if (found.length > 1) throw new ConflictError(HAZARD_ERRORS.WHICH);
    if (found.length === 1) return found[0];
    if (!state.character || dedupNameKey(state.character.name ?? '') !== key) throw new ConflictError(HAZARD_ERRORS.WHO);
    this.assertAlive(state);
    return null;
  }

  /** Whom a fall or a dose is about; `row` null: the character, not on the board, whose checks and hits need no more of a view than whose it is. */
  private victim(campaignId: string, state: WorldState, who: HazardRequest['who'] | undefined): { row: CombatantView | null; target: CombatantView } {
    if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    const row = who === undefined ? this.playerRow(campaignId) ?? null : this.meant(campaignId, state, who);
    return { row, target: row ?? { id: 'player', kind: 'player', name: capCodePoints(state.character.name ?? 'The character', 100), unconscious: CombatService.isOutOfIt(state.character) } as unknown as CombatantView };
  }

  /**
   * #539 (Core PDF p.182): somebody gets a poison or a drug, on the table's word: no Action, and no fight begins. They resist it, Unconscious
   * or not; a poison's dice go straight to HP, a drug's effect stays until the table ends it. Every refusal comes before the dice.
   * Synchronous, inside the caller's transaction.
   */
  dose(campaignId: string, state: WorldState, { who, kind, intensity }: DoseRequest, rng?: RngFn): DoseResult {
    const { row, target } = this.victim(campaignId, state, who);
    if (target.kind === 'player') this.assertAlive(state);
    if (row && row.defense_spot !== null) throw new ConflictError(HAZARD_ERRORS.DEFENSE);
    if (row?.machine) throw new ConflictError(DOSE_ERRORS.MACHINE);
    if (row?.defeated) throw new ConflictError(HAZARD_ERRORS.DOWN);
    this.hpOrThrow(state, target);
    const rule = doseRule(this.gameDataService.getHazards(), kind, intensity);
    const dice = rule?.kind === 'poison' ? readDice(rule.dice) : null;
    const drug = rule?.kind === 'drug' ? readDrugged([rule])[0] : undefined;
    if (!rule || !(dice ?? drug)) throw new ConflictError(DOSE_ERRORS.NO_DATA);
    const before = this.drugsOf(state, target);
    if (drug && before.some((d) => d.intensity === intensity)) throw new ConflictError(DOSE_ERRORS.ALREADY);
    const roll = this.ownCheck(campaignId, state, target, { dv: rule.dv, skill: RESIST_SKILL }, rng);
    if (roll === null) throw new ConflictError(DOSE_ERRORS.STAT);
    const result: DoseResult = { combatant_id: row?.id ?? null, name: target.name, kind, intensity, check: { dv: rule.dv, ...roll } };
    if (!roll.passed && drug) {
      this.setDrugs(campaignId, state, target, [...before, drug]);
      result.effect = drug.effect;
    } else if (!roll.passed && dice) {
      const amount = aside(`dose/${target.id}`, () => rollDice(dice.count, dice.sides, rng).total);
      const hit = this.land(campaignId, state, target, { kind: 'direct', damage: { amount } }, rng);
      Object.assign(result, { damage: amount, hp_after: hit.hp_after, ...(hit.stabilization_lost ? { stabilization_lost: true as const } : {}) });
    }
    state.doses_done = tell(state.doses_done, doseText(result));
    return result;
  }

  /** #539: a drug is over, or all of them, for anybody it is in. */
  endDrug(campaignId: string, state: WorldState, { who, intensity }: DrugEndRequest): DrugEndResult {
    const { row, target } = this.victim(campaignId, state, who);
    const before = this.drugsOf(state, target);
    const ended = before.filter((d) => intensity === undefined || d.intensity === intensity);
    if (ended.length === 0) throw new ConflictError(DOSE_ERRORS.NOT_ON);
    this.setDrugs(campaignId, state, target, before.filter((d) => !ended.includes(d)));
    return { combatant_id: row?.id ?? null, name: target.name, ended };
  }

  // ── Street drugs (#611, Core PDF p.353, p.358) ──────────────────────────────

  private drugRules(name: string): DrugRules | undefined {
    return drugLookup(this.gameDataService.getAll().gear as { name: string; description?: unknown }[])(name);
  }

  /** #612: what the drugs in the character and their addictions do to them now. An NPC's are the GM's. */
  drugsNow(state: Pick<WorldState, 'character'>): DrugEffects {
    return streetDrugEffects(state.character, (name) => this.drugRules(name), () => (this.gameDataService.getAll().skills as Skill[]).map((s) => s.name));
  }

  /** What moves the character's own STATs besides armor, wounds and cyberware: lowered for an hour (#570), and drugs (#612). */
  private statShifts(state: WorldState): { timed: readonly TimedPenalty[]; drugs: DrugEffects['stats'] } {
    return { timed: readTimedPenalties(state.character?.timed_penalties), drugs: this.drugsNow(state).stats };
  }

  /** The working chips, and whether anything lets the character ignore Seriously Wounded: a Pain Editor (#550) or a drug (#612). */
  private gearNow(campaignId: string, state: WorldState): ChipGear {
    const gear = this.chipGear(campaignId);
    return gear.painless || this.drugsNow(state).painless === undefined ? gear : { ...gear, painless: true };
  }

  /** #612: the character gets back what the doses of a drug took. Gives how much, if anything was. Inside the caller's transaction. */
  private giveHumanityBack(campaignId: string, { humanity }: ActiveDrug): number | undefined {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (humanity === undefined || characterId === null) return undefined;
    return this.inventoryService.giveHumanityBack(characterId, humanity) ? humanity : undefined;
  }

  /**
   * #612 (Core PDF p.229): the GM says that somebody flashes out: no Action on this Turn of theirs, or on the next one when it is not their Turn or
   * its Action is used. Only whom a drug or an addiction does that to; an NPC's addictions nobody knows. No Action and no dice.
   */
  async flashOut(campaignId: string, who: HazardRequest['who'] | undefined): Promise<{ name: string; now: boolean }> {
    return this.inCareWrite(campaignId, (state) => {
      const { row, target } = this.victim(campaignId, state, who);
      if (!row) throw new ConflictError(FLASH_ERRORS.NOT_IN_FIGHT);
      const player = row.kind === 'player';
      if (player) this.assertAlive(state);
      if (row.defeated) throw new ConflictError(HAZARD_ERRORS.DOWN);
      if (!(player ? this.drugsNow(state).flash : row.street_drugs.some((d) => this.drugRules(d.name)?.primary.flash))) throw new ConflictError(FLASH_ERRORS.NO_CAUSE);
      const fight = this.encounters.getActive(campaignId)!;
      const used = player && actionTaken(state, fight.round === null ? undefined : `${fight.id}:${fight.round}`) !== undefined;
      return { name: target.name, now: this.encounters.flashOut(campaignId, row.id, used) };
    });
  }

  private streetDrugsOf(state: WorldState, target: CombatantView): ActiveDrug[] {
    return target.kind === 'player' ? readActiveDrugs(state.character?.street_drugs) : target.street_drugs ?? [];
  }

  private setStreetDrugs(campaignId: string, state: WorldState, target: CombatantView, drugs: ActiveDrug[]): void {
    if (target.kind !== 'player') this.encounters.setStreetDrugs(campaignId, target.id, drugs);
    else if (drugs.length > 0) state.character!.street_drugs = drugs;
    else delete state.character!.street_drugs;
  }

  /** The list with one more dose, or a 409: a machine, somebody in stasis, somebody down, too many. Changes nothing. */
  private checkDrug(campaignId: string, state: WorldState, target: CombatantView, { name, hours }: StreetDrug & { name: string }): ActiveDrug[] {
    if (target.kind === 'player') this.assertAlive(state);
    else if (target.defense_spot !== null) throw new ConflictError(DRUG_ERRORS.DEFENSE);
    if (target.machine) throw new ConflictError(DRUG_ERRORS.MACHINE);
    if (target.defeated) throw new ConflictError(HAZARD_ERRORS.DOWN);
    if (target.kind === 'player' ? readStasis(state.character?.stasis) : target.stasis) throw new ConflictError(STASIS_ERRORS.INSIDE);
    const list = withDose(this.streetDrugsOf(state, target), name, hours);
    if (typeof list === 'string') throw new ConflictError(list);
    const characterId = target.kind === 'player' ? this.campaignManager.getCampaignCharacterId(campaignId) : null;
    if (characterId !== null && this.drugRules(name)?.primary.humanity) this.inventoryService.assertHumanity(characterId); // #612
    return list;
  }

  /** The one way a dose gets into somebody, asked for or not; the GM hears of it once. #612: what it costs the character in Humanity is taken at once. */
  private giveDrug(campaignId: string, state: WorldState, target: CombatantView, drug: StreetDrug & { name: string }): Dosed {
    const list = this.checkDrug(campaignId, state, target, drug);
    const entry = list.find((d) => dedupNameKey(d.name) === dedupNameKey(drug.name))!;
    const dosed: Dosed = { name: target.name, drug: drug.name, ...(target.kind === 'player' ? { hours_left: entry.hours_left } : {}) };
    const dice = target.kind === 'player' ? this.drugRules(drug.name)?.primary.humanity : undefined;
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (dice && characterId === null) dosed.humanity = diceText(dice);
    else if (dice) {
      const { before, after } = aside('street-drug/humanity', () => this.inventoryService.loseHumanity(characterId!, dice));
      dosed.humanity = before - after; // what was really lost: Humanity has a lowest number
      if (before > after) entry.humanity = (entry.humanity ?? 0) + before - after;
      this.mirrorRow(characterId!, state);
    }
    this.setStreetDrugs(campaignId, state, target, list);
    state.doses_done = tell(state.doses_done, dosedText(dosed));
    return dosed;
  }

  /**
   * #611: a dose somebody wants: out of the character's own things with their Airhypo, for themself or a combatant (their Action in a fight); or a
   * drug somebody else gave the character, on the table's word, which costs nothing. Every refusal comes before the Action and the dose.
   */
  async streetDrug(campaignId: string, req: DrugRequest): Promise<Dosed> {
    return this.inCareWrite(campaignId, (state) => {
      const own = 'item' in req;
      const { row, target } = this.victim(campaignId, state, own && req.patient !== undefined ? { id: req.patient } : undefined);
      if (!own) {
        const drug = this.inventoryService.catalogDrug(req.name);
        if (!drug) throw new ConflictError(DRUG_ERRORS.UNKNOWN);
        if (row) this.encounters.wakeSleeper(campaignId, row.id);
        return this.giveDrug(campaignId, state, target, drug);
      }
      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      if (characterId === null) throw new NotFoundError('Inventory item');
      this.assertPlayerControls(characterId, state);
      const dose = this.inventoryService.drugDose(characterId, req.item);
      const airhypo = this.inventoryService.airhypoOf(characterId, this.getInjuries(state));
      if (!airhypo) throw new ConflictError(DRUG_ERRORS.NO_AIRHYPO);
      if (airhypo.problem) throw new ConflictError(airhypo.problem);
      this.checkDrug(campaignId, state, target, dose);
      const me = this.playerRow(campaignId);
      if (me) this.encounters.takeAidAction(campaignId, me.id);
      if (row) this.encounters.wakeSleeper(campaignId, row.id); // #600: a touch
      this.inventoryService.useDose(characterId, req.item);
      return this.giveDrug(campaignId, state, target, dose);
    });
  }

  /** #611: a street drug is out of somebody, on the table's word: no roll. */
  async endStreetDrug(campaignId: string, { name, combatant }: { name: string; combatant?: string }): Promise<{ name: string; drug: string; humanity?: number }> {
    return this.inCareWrite(campaignId, (state) => {
      const { target } = this.victim(campaignId, state, combatant === undefined ? undefined : { id: combatant });
      const before = this.streetDrugsOf(state, target);
      const ended = before.find((d) => dedupNameKey(d.name) === dedupNameKey(name));
      if (!ended) throw new ConflictError(DRUG_ERRORS.NOT_ON);
      this.setStreetDrugs(campaignId, state, target, before.filter((d) => d !== ended));
      const humanity = target.kind === 'player' ? this.giveHumanityBack(campaignId, ended) : undefined; // #612: no Secondary Effect
      if (humanity !== undefined) this.mirrorRow(this.campaignManager.getCampaignCharacterId(campaignId)!, state);
      return { name: target.name, drug: ended.name, ...(humanity === undefined ? {} : { humanity }) };
    });
  }

  /** The street drugs in the character, with the game time at which each ends. */
  streetDrugs(campaignId: string, character: { street_drugs?: unknown } | null | undefined): StreetDrugView[] {
    const now = this.campaignManager.gameTime(campaignId);
    return readActiveDrugs(character?.street_drugs).map((d) => ({ ...d, ends: addHours(now, d.hours_left) }));
  }

  /**
   * #611: the Primary Effects that end in these hours, in that order, each taken off before the character resists its Secondary Effect. Less than a
   * year after therapy nobody resists (Core PDF p.230). Answers what came of each; the addictions and the Humanity are the caller's to write down.
   */
  private drugsWearOff(campaignId: string, state: WorldState, hours: number): (DrugOver & { hours: number })[] {
    const character = state.character;
    if (!character || character.street_drugs === undefined || deathOf(character) !== null) return [];
    const { over, left } = afterHours(readActiveDrugs(character.street_drugs), hours);
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const clean = readRecovery((characterId ? this.characterData(characterId) : character)?.addiction_recovery);
    const { target } = this.victim(campaignId, state, undefined);
    const settled = (d: ActiveDrug, out: DrugOver): DrugOver & { hours: number } =>
      ({ ...out, hours: d.hours_left, ...(d.humanity === undefined ? {} : { humanity: d.humanity, returned: !CombatService.failedDrug(out) }) });
    const done = over.map((d, i) => {
      this.setStreetDrugs(campaignId, state, target, [...over.slice(i + 1), ...left]);
      if (clean.some((r) => dedupNameKey(r.name) === dedupNameKey(d.name) && r.hours_left >= d.hours_left)) return settled(d, { drug: d.name, check: null, clean: true });
      const dv = this.inventoryService.catalogDrug(d.name)?.dv;
      const roll = dv === undefined ? null : this.ownCheck(campaignId, state, target, { dv, skill: RESIST_SKILL });
      return settled(d, { drug: d.name, ...(dv === undefined ? {} : { dv }), check: roll && { total: roll.total, passed: roll.passed } });
    });
    if (over.length === 0) this.setStreetDrugs(campaignId, state, target, left);
    return done;
  }
  private static failedDrug = (d: DrugOver): boolean => d.clean === true || d.check?.passed === false;

  /** The character's drugs outlast a fight, an NPC's go with their row. */
  private drugsOf(state: WorldState, target: CombatantView): Drugged[] {
    return target.kind === 'player' ? readDrugged(state.character?.drugged) : target.drugged;
  }

  private setDrugs(campaignId: string, state: WorldState, target: CombatantView, drugs: Drugged[]): void {
    if (target.kind !== 'player') this.encounters.setDrugs(campaignId, target.id, drugs);
    else if (drugs.length > 0) state.character!.drugged = drugs;
    else delete state.character!.drugged;
  }

  // ── #540 Stasis: a Cryopump or a Cryotank (Core PDF p.353-354) ─────────

  /** What somebody is in now, read again from where it is kept. */
  private stasisOf(campaignId: string, state: WorldState, target: CombatantView): Stasis | null {
    if (target.kind === 'player') return readStasis(state.character?.stasis);
    return this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === target.id)?.stasis ?? null;
  }

  /** The one writer: the character's on the world state and their row, an NPC's on the row. `row` null: the character, wherever they are. */
  private setStasis(campaignId: string, state: WorldState, row: CombatantView | null, stasis: Stasis | null, starts = false): void {
    if ((row === null || row.kind === 'player') && state.character) {
      if (stasis) state.character.stasis = stasis;
      else delete state.character.stasis;
    }
    const id = row?.id ?? this.playerRow(campaignId)?.id;
    if (id !== undefined && id !== 'player') this.encounters.setStasis(campaignId, id, stasis, starts);
  }

  /** The device takes the hit; what it cannot take is lost, and without HP it keeps nobody in stasis any more. */
  private hitDevice(campaignId: string, state: WorldState, target: CombatantView, inside: Stasis, amount: number): NonNullable<CombatResult['shield']> {
    const after = Math.max(0, inside.hp - amount);
    this.setStasis(campaignId, state, target.kind === 'player' ? null : target, after > 0 ? { ...inside, hp: after } : null);
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (after === 0 && inside.item !== undefined && characterId !== null) this.inventoryService.setDeviceBroken(characterId, inside.item, true);
    return { name: inside.name, hp_before: inside.hp, hp_after: after, hp_max: inside.max, absorbed: inside.hp - after, excess_lost: Math.max(0, amount - inside.hp), destroyed: after === 0 };
  }

  /** A hit somebody typed in, at whoever is in stasis; null: it is theirs. */
  private manualDeviceHit(campaignId: string, state: WorldState, row: CombatantView | null, hit: HitInput): Pick<CombatResult, 'attack' | 'damage' | 'shield' | 'death_save_required'> | null {
    if (hit.kind !== 'attack' || !('amount' in hit.damage) || (row?.kind !== 'npc' && !state.character)) return null;
    const target = row ?? ({ id: 'player', kind: 'player' } as unknown as CombatantView);
    const inside = this.stasisOf(campaignId, state, target);
    if (!inside) return null;
    const { amount } = hit.damage;
    return {
      attack: { hit: true, rollResult: 0, dv: 0, critical: false },
      damage: { raw_damage: amount, armor_sp: 0, sp_after_ablation: 0, penetrating_damage: 0, location: hit.location },
      shield: this.hitDevice(campaignId, state, target, inside, amount), death_save_required: false,
    };
  }

  /** The devices of the character that somebody is in. */
  private occupied(campaignId: string, state: WorldState): Set<string> {
    const all = [readStasis(state.character?.stasis), ...(this.encounters.getActive(campaignId)?.combatants ?? []).map((c) => c.stasis)];
    return new Set(all.flatMap((s) => (s?.item === undefined ? [] : [s.item])));
  }

  private stasisGear(characterId: string, occupied: ReadonlySet<string>): StasisGearView[] {
    return this.inventoryService.getStasisGear(characterId).map(({ row, gear }) => ({
      item_id: row.id, name: row.item_name, kind: gear.kind, quantity: row.quantity, broken: isDeviceBroken(row.item_data), occupied: occupied.has(row.id),
      ...(readShorted(parseJsonObject(row.item_data)) ? { shorted: true as const } : {}),
      ...(gear.kind === 'pump' ? { charges: chargesLeft(row.item_data, gear), max_charges: gear.charges, refuel_eb: gear.refuel_eb } : { dv: gear.dv }),
    }));
  }

  /** Who operates the device: a Medtech, awake, with the numbers stored for them; `tech` and `level` only where nobody stored one. The Action is not taken yet. */
  private stasisOperator(campaignId: string, state: WorldState, req: StasisRequest, tank: boolean): { name: string; own: boolean; pool: { tech: number; level: number; terms: RollModifier[] } | null } {
    const level = (stored: number | undefined, rank: number | null | undefined): number => {
      const found = stasisLevel(stored, req.level, rank ?? undefined);
      if (found === null) throw new ValidationError(STASIS_ERRORS.LEVEL);
      return found;
    };
    const row = req.combatant === undefined ? undefined : this.inFight(campaignId, req.combatant);
    if (req.treater !== undefined || row?.kind === 'npc') {
      if (row?.trauma_team === 'medic' && (req.item !== undefined || tank)) throw new ConflictError(STASIS_ERRORS.TEAM); // #542: a Cryopump is what they carry
      const record = row?.trauma_team === 'medic' ? { role: 'Medtech', role_ability_rank: null } : row ? this.npcRole(campaignId, row.npc_id) : this.helperRecord(campaignId, req.treater!);
      if (record?.role !== 'Medtech') throw new ConflictError(STASIS_ERRORS.MEDTECH);
      const name = careName(row?.name ?? this.helperRecord(campaignId, req.treater!).name);
      if (!tank) return { name, own: false, pool: null };
      const stats = row ? row.stats : cleanCombatantStats((record as TreaterRecord).stats);
      const skills = row ? row.skills : cleanCombatantSkills((record as TreaterRecord).skills);
      const tech = stats.TECH ?? req.tech;
      if (tech === undefined) throw new ValidationError(AID_ERRORS.THEIR_TECH);
      return {
        name, own: false,
        pool: { tech, level: level(skillLookupFromMap(skills)(STASIS_SKILL), record.role_ability_rank), terms: row ? buildAppliedModifiers('skill_check', { combatant: row, wound: viewWound(row), skill: STASIS_SKILL }, []) : [] },
      };
    }
    const me = state.character;
    if (!me) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    if (!hasRole(me, 'Medtech')) throw new ConflictError(STASIS_ERRORS.MEDTECH);
    if (req.item === undefined) throw new ValidationError(STASIS_ERRORS.DEVICE);
    if (req.tech !== undefined) throw new ValidationError(AID_ERRORS.OWN_TECH);
    const name = capCodePoints(me.name ?? 'The character', 60);
    if (!tank) return { name, own: true, pool: null };
    const known = level(skillLookupFromList(this.playerSkillList(campaignId, state))(STASIS_SKILL), rankIn(me, 'Medtech'));
    const hp = this.getCharacterHp(state);
    return {
      name, own: true,
      pool: {
        tech: this.actionTech(state), level: known,
        terms: buildAppliedModifiers('skill_check', {
          wound: woundState(hp.current, hp.max), grappled: this.grappled(campaignId), injuries: this.getInjuries(state), skill: STASIS_SKILL, ...this.ownGear(campaignId, state, STASIS_SKILL, known),
        }, []),
      },
    };
  }

  /** The Role of the NPC record behind a row. */
  private npcRole(campaignId: string, npcId: string | null): NpcRole | undefined {
    return npcId === null ? undefined : this.db.getDatabase().prepare('SELECT role, role_ability_rank FROM npcs WHERE id = ? AND campaign_id = ?').get(npcId, campaignId) as NpcRole | undefined;
  }

  /**
   * #540: a Medtech puts somebody who is willing or Unconscious into a Cryopump (a charge, no roll) or a Cryotank (a Medical Tech Check), an
   * Action in a fight. The device is the character's own row, or one an NPC brings along, which the app does not count. Every refusal comes
   * before the Action, the charge and the die. One write.
   */
  async putInStasis(campaignId: string, req: StasisRequest, rng?: RngFn): Promise<StasisResult> {
    return this.inCareWrite(campaignId, (state) => {
      const row = req.patient === undefined ? this.playerRow(campaignId) ?? null : this.inFight(campaignId, req.patient);
      const player = row === null || row.kind === 'player';
      if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      if (player) this.assertAlive(state);
      if (row && row.defense_spot !== null) throw new ConflictError(HAZARD_ERRORS.DEFENSE);
      if (row?.defeated) throw new ConflictError(HAZARD_ERRORS.DOWN);
      const self = row === null ? req.combatant === undefined && req.treater === undefined : (req.combatant ?? (req.treater === undefined ? this.playerRow(campaignId)?.id : undefined)) === row.id;
      if (self) throw new ConflictError(STASIS_ERRORS.SELF);
      if (player ? readStasis(state.character.stasis) : row.stasis) throw new ConflictError(STASIS_ERRORS.ALREADY);
      const out = row ? row.unconscious || row.hp?.current === 0 : true;
      if (!player && !out && !req.willing) throw new ConflictError(STASIS_ERRORS.AWAKE);

      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      const own = req.item === undefined ? null : this.inventoryService.stasisDevice(characterId ?? '', req.item);
      const found = own ? { gear: own.gear, name: own.row.item_name } : this.inventoryService.catalogStasisGear(req.gear!);
      if (!found) throw new ConflictError(STASIS_ERRORS.NO_DATA);
      const { gear, name } = found;
      if (own) {
        if (isDeviceBroken(own.row.item_data)) throw new ConflictError(STASIS_ERRORS.BROKEN);
        if (readShorted(parseJsonObject(own.row.item_data))) throw new ConflictError(STASIS_ERRORS.SHORTED); // #601
        if (this.occupied(campaignId, state).has(own.row.id)) throw new ConflictError(STASIS_ERRORS.OCCUPIED);
        if (gear.kind === 'pump' && chargesLeft(own.row.item_data, gear) < 1) throw new ConflictError(STASIS_ERRORS.EMPTY);
      }
      const operator = this.stasisOperator(campaignId, state, req, gear.kind === 'tank');
      const actor = req.combatant ?? (operator.own ? this.playerRow(campaignId)?.id : undefined);
      if (actor !== undefined) this.encounters.takeAidAction(campaignId, actor);
      if (row) this.encounters.wakeSleeper(campaignId, row.id); // #600: a touch, also when it fails

      const result: StasisResult = { patient: row?.name ?? capCodePoints(state.character.name ?? 'The character', 60), by: operator.name, device: name, kind: gear.kind, success: true };
      if (gear.kind === 'tank') {
        const { tech, level, terms } = operator.pool!;
        const { total } = rollPool(tech, level, sumModifiers(terms), rng);
        Object.assign(result, { roll: total, dv: gear.dv, success: checkAgainstDV(total, gear.dv), ...(terms.length > 0 ? { applied_modifiers: terms } : {}) });
        if (!result.success) return result;
      }
      const item = own ? this.inventoryService.useStasisDevice(characterId!, own.row, gear) : undefined;
      this.setStasis(campaignId, state, row, stasisIn(gear, name, item), true);
      return result;
    });
  }

  /** #540: out of the device, on the table's word: no Action. */
  async endStasis(campaignId: string, patient?: string): Promise<{ patient: string; device: string }> {
    return this.inCareWrite(campaignId, (state) => {
      const row = patient === undefined ? this.playerRow(campaignId) ?? null : this.inFight(campaignId, patient);
      const inside = row === null || row.kind === 'player' ? readStasis(state.character?.stasis) : row.stasis;
      if (!inside) throw new ConflictError(STASIS_ERRORS.NOT_IN);
      this.setStasis(campaignId, state, row, null);
      return { patient: row?.name ?? capCodePoints(state.character?.name ?? 'The character', 60), device: inside.name };
    });
  }

  /** #540: new charges for a Cryopump of the character's, at the price its text names. Not in a fight or a run. */
  async refuelPump(campaignId: string, itemId: string, charges: number): Promise<{ charges: number; balance: number }> {
    return this.spendTime(campaignId, (state, characterId) => {
      this.assertPlayerControls(characterId, state);
      this.assertTimeCanPass(campaignId, state);
      const balance = this.inventoryService.refuelPump(characterId, itemId, charges);
      const { row, gear } = this.inventoryService.stasisDevice(characterId, itemId);
      return { result: { charges: chargesLeft(row.item_data, gear), balance }, next: state };
    });
  }

  /** #540: a device that was shot to pieces works again, on the table's word. */
  async mendDevice(campaignId: string, itemId: string): Promise<void> {
    await this.spendTime(campaignId, (state, characterId) => {
      if (!isDeviceBroken(this.inventoryService.stasisDevice(characterId, itemId).row.item_data)) throw new ConflictError(STASIS_ERRORS.NOT_BROKEN);
      this.inventoryService.setDeviceBroken(characterId, itemId, false);
      return { result: undefined, next: state };
    });
  }

  /**
   * #542 (Core PDF p.224-225): somebody in the fight calls Trauma Team for the character, their Action; a die says how many Rounds later the team
   * is there. `callerId`: a combatant; absent: the character. Every refusal comes before the Action and the die.
   */
  async callTraumaTeam(campaignId: string, callerId?: string, rng?: RngFn): Promise<TraumaCallResult> {
    return this.inCareWrite(campaignId, (state) => {
      if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      this.assertAlive(state);
      const fight = this.encounters.getActive(campaignId);
      const tier = readLiving(state.character.living)?.trauma_team?.tier;
      const problem = callProblem(tier, isHurt(this.getCharacterHp(state), this.getInjuries(state)), fight?.round ?? null, fight?.trauma_team);
      if (problem !== null) throw new ConflictError(problem);
      const { weapons, armor } = this.gameDataService.getAll();
      const found = traumaTeam(this.gameDataService.getMedicalServices(), weapons as Weapon[], armor as Armor[]);
      if (!found) throw new ConflictError(CALL_ERRORS.NO_DATA);
      const caller = this.encounters.takeAidAction(campaignId, callerId ?? this.playerRow(campaignId)!.id);
      const roll = rollDice(1, found.sides, rng).total;
      this.encounters.setTraumaCall(campaignId, { tier: tier!, round: fight!.round! + roll, team: found.team });
      return { tier: tier!, roll, sides: found.sides, by: caller.name };
    });
  }

  /**
   * #542: the team takes the character along, on the table's word: out of the device, stabilized, and in a hospital where the coverage pays its
   * part. The caller ends the fight in the same write. Synchronous, inside the caller's transaction.
   */
  leaveWithTraumaTeam(campaignId: string, state: WorldState): LivingEvent | null {
    this.encounters.assertNoReaction(campaignId);
    if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    this.assertAlive(state);
    const hp = this.getCharacterHp(state);
    const wound = woundState(hp.current, hp.max);
    const stasis = readStasis(state.character.stasis) !== null;
    const problem = leaveProblem(this.encounters.getActive(campaignId)?.trauma_team, {
      hp, stabilized: state.character.stabilized === true, stasis, held: this.playerRow(campaignId)?.grapple?.role === 'defender', jackedIn: state.netrun_state?.active === true,
    });
    if (problem !== null) throw new ConflictError(problem);
    const { tier } = this.encounters.traumaCall(campaignId)!;
    const visit = afterCare(state.hospital, `Trauma Team (${TIER_TEXT[tier]})`, 0);
    if (typeof visit === 'string') throw new ConflictError(visit);
    state.hospital = { ...visit, covered: tier };
    delete state.character.exposed; // #538: a hospital is no place out in the weather
    if (stasis) {
      this.setStasis(campaignId, state, null, null);
      if (wound !== 'full') this.markStabilized(campaignId, state, wound === 'mortal'); // what the ambulance did not have to roll for, the hospital does
    }
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId === null) return null;
    const event = this.livingService.rescued(characterId, dateOf(this.campaignManager.gameTime(campaignId)), TIER_TEXT[tier]);
    this.mirrorRow(characterId, state);
    return event;
  }

  /** One write of the world state and the rows, not while an attack waits for a reaction. */
  private async inCareWrite<T>(campaignId: string, act: (state: WorldState) => T): Promise<T> {
    await this.validateCampaign(campaignId);
    let result!: T;
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => this.db.getDatabase().transaction(() => {
      this.encounters.assertNoReaction(campaignId); // #787
      result = act(state);
      return this.validateAndWrite(state);
    })(), DEFAULT_WORLD_STATE, this.dataDir);
    return result;
  }

  /**
   * #538 (Core PDF p.182): somebody falls, on the table's word: no Action. First the one try to catch an edge, then the damage of the distance
   * through body armor, then the check against a Broken Leg, as they are after that damage. Every refusal comes before the dice. Outside a fight
   * only the character, and no fight begins. Synchronous, inside the caller's transaction.
   */
  fall(campaignId: string, state: WorldState, req: FallRequest, rng?: RngFn): FallResult {
    const { row, target } = this.victim(campaignId, state, req.who);
    const player = target.kind === 'player';
    if (player) this.assertAlive(state);
    if (row && row.defense_spot !== null) throw new ConflictError(HAZARD_ERRORS.DEFENSE);
    if (row?.defeated) throw new ConflictError(HAZARD_ERRORS.DOWN);
    this.hpOrThrow(state, target);
    const rules = this.gameDataService.getHazards().flatMap((r) => (r.kind === 'fall' ? [r] : []))[0];
    const dice = readDice(rules?.dice);
    if (!rules || !dice) throw new ConflictError(FALL_ERRORS.NO_DATA);

    const awake = !target.unconscious;
    const characterId = player ? this.campaignManager.getCampaignCharacterId(campaignId) : null;
    const own = characterId === null ? null : this.inventoryService.fallGear(characterId);
    const line = req.grapple ?? own?.grapple ?? false;
    const legs = (own ? own.cyberlegs : req.cyberlegs === true) && req.distance <= rules.cyberleg_limit;
    const times = req.fatal ? 0 : fallTimes(rules, req.distance);
    const hurts = times > 0 && !legs;
    const { edge_dv, landing_dv } = rules;
    const roll = (dv: number): FallCheck => {
      const check = this.ownCheck(campaignId, state, row ? this.inFight(campaignId, row.id) : target, { dv, skill: FALL_SKILL }, rng);
      if (check === null) throw new ConflictError(FALL_ERRORS.STAT);
      return { dv, ...check };
    };
    const stat = CPR_STATS.find((s) => s === (this.gameDataService.getAll().skills as Skill[]).find((k) => k.name.toLowerCase() === FALL_SKILL.toLowerCase())?.stat);
    if (awake && ((req.edge && !line) || hurts) && this.ownPool(campaignId, state, target, { stat, skill: FALL_SKILL }) === null) throw new ConflictError(FALL_ERRORS.STAT);
    const broken = this.brokenLegRow();
    if (hurts && !broken) throw new ConflictError(FALL_ERRORS.NO_INJURY);

    const result: FallResult = { combatant_id: row?.id ?? null, name: target.name, distance: req.distance, landing: 'caught' };
    if (req.edge) {
      const check = awake && !line ? roll(edge_dv) : undefined;
      result.edge = { caught: awake && (check?.passed ?? true), by: !awake ? 'out' : check ? 'check' : 'grapple', ...(check ? { check } : {}) };
    }
    if (result.edge?.caught) return this.fell(state, result);
    if (req.fatal) {
      if (player) this.rollDeathSave(campaignId, state, { forceFail: 'fall' });
      else this.encounters.die(campaignId, target.id);
      return this.fell(state, { ...result, landing: 'dead' });
    }
    if (!hurts) return this.fell(state, { ...result, landing: times === 0 ? 'short' : 'cyberlegs' });

    const amount = Math.min(MAX_HIT_AMOUNT, aside(`fall/${target.id}`, () => rollDice(times * dice.count, dice.sides, rng).total));
    const hit = this.land(campaignId, state, target, { kind: 'attack', damage: { amount }, location: 'body', attackKind: 'ranged', hazard: true }, rng);
    if (hit.shield) return this.fell(state, { ...result, landing: 'device', device: hit.shield, hp_after: hit.hp_after }); // #540
    const check = awake ? roll(landing_dv) : undefined;
    const leg = check?.passed ? undefined : this.land(campaignId, state, target, { kind: 'direct', damage: { amount: 0 }, named: CombatService.injuryRecord(broken!) }, rng);
    return this.fell(state, {
      ...result, landing: 'hurt', damage: hit.damage, hp_after: leg?.hp_after ?? hit.hp_after, ...(check ? { check } : {}),
      ...(leg?.aimed_injury ? { injury: leg.aimed_injury } : {}), ...(leg?.dropped_by_injury ? { dropped_by_injury: leg.dropped_by_injury } : {}),
      ...(hit.stabilization_lost || leg?.stabilization_lost ? { stabilization_lost: true as const } : {}),
    });
  }

  /** The GM hears of it with their next message. */
  private fell(state: WorldState, result: FallResult): FallResult {
    state.falls_done = tell(state.falls_done, fallText(result));
    return result;
  }

  /**
   * #591 (Core PDF p.193): a vehicle hits a combatant or a piece of cover. Somebody on foot can dodge first. Then one roll of the damage is for
   * the vehicle and for what it hit, and everybody in the crash suffers the injury of the catalog row with its Bonus Damage (FAQ p.5). It is no
   * Attack and takes no Action. Out of control (`lost`), neither the Turn nor who plays the driver matters. Every refusal comes before the dice.
   * Synchronous, inside the caller's transaction.
   */
  ram(campaignId: string, state: WorldState, { vehicle: vehicleId, at, dodge, lost, front }: RamRequest, rng?: RngFn): RamResult {
    this.encounters.assertNoReaction(campaignId); // #787
    const { combatants: all, round, active_combatant_id: active } = this.encounters.getActive(campaignId) ?? { combatants: [], round: null, active_combatant_id: null };
    const find = (id: string): CombatantView => {
      const view = all.find((c) => c.id === id);
      if (!view) throw new NotFoundError('Combatant');
      return view;
    };
    const vehicle = find(vehicleId);
    const target = 'id' in at ? find(at.id) : null;
    const driver = vehicle.vehicle && (this.encounters.driverOf(campaignId, vehicleKey(vehicle)) ?? undefined);
    const problem = ramProblem(vehicle, target, { driver, round, active, lost });
    if (problem) throw new ConflictError(problem);
    if (driver && !lost) {
      if (driver.death_save_due) throw new ConflictError(DYING_ERRORS.DUE);
      if (driver.kind === 'player') this.assertPlayerControls(this.campaignManager.getCampaignCharacterId(campaignId), state);
    }

    const rules = this.gameDataService.getHazards().flatMap((r) => (r.kind === 'ram' ? [r] : []))[0];
    const dice = readDice(rules?.dice);
    if (!rules || !dice) throw new ConflictError(RAM_ERRORS.NO_DATA);
    const row = this.injuryRows().find((r) => r.name.toLowerCase() === rules.injury.toLowerCase());
    if (!row) throw new ConflictError(RAM_ERRORS.NO_INJURY);
    const kind = ramKind(target);
    // Who is in the crash as it begins: a wreck loses its driver
    const theirs = target && kind === 'vehicle' ? crewOf(target, all) : [];
    const crew = [...crewOf(vehicle, all), ...theirs];
    for (const c of [vehicle, ...(target ? [target] : []), ...crew]) {
      if (c.kind === 'player') this.assertAlive(state);
      if (c.kind === 'player' ? !state.character : c.hp === null) throw new ConflictError(RAM_ERRORS.HP);
    }
    if (dodge) {
      if (target === null || kind !== 'person') throw new ConflictError(RAM_ERRORS.ONLY_ON_FOOT);
      const injuries = target.kind === 'player' ? this.mobilityInjuries(campaignId, state) : target.critical_injuries;
      if (!canJumpAside(target, injuries) || this.encounters.unseen(campaignId).includes(target.id)) throw new ConflictError(RAM_ERRORS.NO_DODGE);
      if (this.ownPool(campaignId, state, target, { stat: 'DEX', skill: DODGE_SKILL }) === null) throw new ConflictError(RAM_ERRORS.STAT);
    }
    // A vehicle nobody drives is the table's word, as a trap is: no attack that somebody holds
    if (driver) this.encounters.ramHeld(campaignId, driver.id, target ? [target.id, ...theirs.map((c) => c.id)] : undefined); // #528

    const result: RamResult = {
      vehicle: { id: vehicle.id, name: vehicle.name }, ...(driver ? { driver: driver.name } : {}), ...(lost ? { lost_control: true as const } : {}),
      target: { id: target?.id ?? null, name: target?.name ?? 'cover', kind }, hits: [], goes_on: true,
    };
    if (dodge) result.dodge = { dv: rules.dodge_dv, ...this.ownCheck(campaignId, state, target!, { dv: rules.dodge_dv, skill: DODGE_SKILL, stat: 'DEX' }, rng)! };
    else if (target && kind === 'person') CombatService.noDefense({ view: target }, rng); // #789
    if (result.dodge?.passed) {
      this.encounters.setCrash(campaignId, vehicle.id, target!.id, false);
      return this.rammed(state, { ...result, may_be_on_top: true });
    }

    // #595 (Core PDF p.165): a plow in front takes the blow for the vehicle and for everybody in it, not for who is on top
    const plow = front ? vehicle.vehicle!.kit?.plow : undefined;
    const more = plow && isBoosted(vehicle.vehicle, round, active) ? readDice(plow.extra) : null;
    const extra = more?.sides === dice.sides ? more.count : 0; // other dice than the ram's: nobody knows how to add them
    const { rolls, total } = aside(`ram/${vehicle.id}`, () => rollDice(dice.count + extra, dice.sides, rng));
    if (plow) result.plow = true;
    if (extra > 0) result.boost = sum(rolls.slice(dice.count));
    const inStasis = (c: CombatantView) => this.stasisOf(campaignId, state, c) !== null;
    const spared = new Set([...(target ? [target] : []), ...crew].filter(inStasis).map((c) => c.id));
    const strike = (c: CombatantView): RamHit => {
      const hit = this.land(campaignId, state, c, { kind: 'attack', damage: { rolls, sides: dice.sides }, location: 'body', attackKind: 'ranged', hazard: true }, rng);
      return { id: c.id, name: c.name, left: hit.hp_after, ...(c.vehicle ? { sdp: true as const } : {}), ...(hit.shield ? { device: hit.shield } : { damage: hit.damage }), ...(hit.stabilization_lost ? { stabilization_lost: true as const } : {}) };
    };
    const hurt = (c: CombatantView): Omit<RamHit, 'id' | 'name' | 'damage'> => {
      const left = () => (c.kind === 'player' ? this.getCharacterHp(state).current : this.inFight(campaignId, c.id).hp?.current ?? 0);
      if (spared.has(c.id)) return { left: left(), spared: 'stasis' };
      if (plow && safe.has(c.id)) return { left: left(), spared: 'plow' };
      const hit = this.land(campaignId, state, c, { kind: 'direct', damage: { amount: 0 }, named: CombatService.injuryRecord(row) }, rng);
      return {
        left: hit.hp_after, ...(hit.aimed_injury ? { injury: hit.aimed_injury } : { spared: 'has_it' as const }),
        ...(hit.dropped_by_injury ? { dropped_by_injury: hit.dropped_by_injury } : {}), ...(hit.stabilization_lost ? { stabilization_lost: true as const } : {}),
      };
    };
    const safe = new Set(crewOf(vehicle, all).filter((c) => !c.outside).map((c) => c.id));
    const own: RamHit = plow ? { id: vehicle.id, name: vehicle.name, left: vehicle.hp!.current, sdp: true } : strike(vehicle);
    const other = target && strike(target);
    const victim = other && kind === 'person' && !other.device ? { ...other, ...hurt(target!) } : other;
    result.hits = [own, ...(victim ? [victim] : []), ...crew.map((c) => ({ id: c.id, name: c.name, ...hurt(c) }))];
    if ('cover' in at) result.cover = { hp: at.cover, left: Math.max(0, at.cover - total) };
    const left = result.cover?.left ?? victim!.left;
    result.goes_on = goesOn(kind, left, own.left);
    if (kind === 'person' && left > 0 && result.goes_on && !victim!.device) result.may_be_on_top = true;
    this.encounters.setCrash(campaignId, vehicle.id, target?.id ?? null, !result.goes_on);
    if (!result.goes_on && !driver) this.encounters.setMoving(campaignId, vehicle.id, false); // nobody drives it on in the next Round
    return this.rammed(state, { ...result, rolled: total });
  }

  /** The GM hears of it with their next message. */
  private rammed(state: WorldState, result: RamResult): RamResult {
    state.rams_done = tell(state.rams_done, ramText(result));
    return result;
  }

  /** #538: the character is out in extreme cold or heat, or safe from it again. Begins a day of its own. */
  setExposed(campaignId: string, state: WorldState, on: boolean, name?: string): void {
    if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    if (name !== undefined && dedupNameKey(name) !== dedupNameKey(state.character.name ?? '')) throw new ConflictError(EXPOSURE_ERRORS.WHO);
    const now = readExposure(state.character.exposed);
    if (!on) {
      if (!now) throw new ConflictError(EXPOSURE_ERRORS.NOT_ON);
      delete state.character.exposed;
      return;
    }
    this.assertAlive(state);
    if (now) throw new ConflictError(EXPOSURE_ERRORS.ALREADY);
    const dice = exposureDice(this.gameDataService.getHazards());
    if (!dice) throw new ConflictError(EXPOSURE_ERRORS.NO_DATA);
    state.character.exposed = { ...dice, hours: 0 };
  }

  /** #538: what `hours` outside bring, rolled once; null: not exposed, or dead. Changes nothing. */
  private weather(state: WorldState, hours: number): Weather | null {
    const exposed = deathOf(state.character) === null ? readExposure(state.character?.exposed) : null;
    return exposed && weatherOf(exposed, this.getCharacterHp(state).current, hours, () => rollDice(exposed.count, exposed.sides).total);
  }

  private intOf(state: WorldState, view: CombatantView): number | null {
    const own = view.kind === 'player' ? this.playerStat(state, 'INT') : view.stats.INT ?? null;
    return own !== null && view.kind === 'player' ? shiftStat('INT', own, this.drugsNow(state).stats) : own; // #612
  }

  private setBreath(campaignId: string, state: WorldState, target: CombatantView, breath: { until: number; vacuum?: { count: number; sides: number } } | undefined): void {
    this.encounters.setHazard(campaignId, target.id, { breath });
    if (target.kind === 'player' && !breath?.vacuum) this.breatheAgain(state);
  }

  /** The character has air: the STATs the vacuum took are back (p.181). True when there were any. */
  breatheAgain(state: WorldState): boolean {
    const before = readTimedPenalties(state.character?.timed_penalties);
    const left = withoutVacuum(before);
    if (!state.character || left.length === before.length) return false;
    if (left.length > 0) state.character.timed_penalties = left;
    else delete state.character.timed_penalties;
    return true;
  }

  /** One hit of the current: body armor soaks and ablates as it does for a shot (p.181), but it is no Attack. */
  private electrocute(campaignId: string, state: WorldState, target: CombatantView, { count, sides }: { count: number; sides: number }, rng?: RngFn): NonNullable<HazardResult['hit']> {
    const { rolls } = aside(`hazard/electrocution/${target.id}`, () => rollDice(count, sides, rng));
    const { damage, hp_after, stabilization_lost, shield } = this.land(campaignId, state, target, { kind: 'attack', damage: { rolls, sides }, location: 'body', attackKind: 'ranged', hazard: true }, rng);
    return { ...(damage ? { damage } : {}), ...(shield ? { device: shield } : {}), hp_after, ...(stabilization_lost ? { stabilization_lost } : {}) };
  }

  /**
   * The end of a Turn: the current hits again, and space takes from the STATs of whoever has no breath left. `newRound`: the Round
   * counts one more than in the Turn that ended. A gap in what is known is no refusal here: the Turns go on. Changes `state`; a line for each.
   */
  endOfTurnHazards(campaignId: string, state: WorldState, { ended, newRound }: { ended: string | null; newRound: boolean }, rng?: RngFn): string[] {
    const lines: string[] = [];
    const now = () => this.encounters.getActive(campaignId)?.combatants.find((o) => o.id === ended);
    const c = now();
    if (!c || c.defeated || (c.kind === 'player' ? !state.character : c.hp === null)) return lines;
    const name = c.name.slice(0, 60);
    const { electric, breath } = this.encounters.hazardsOf(campaignId, c.id);
    if (electric?.skip) this.encounters.setHazard(campaignId, c.id, { electric: { count: electric.count, sides: electric.sides } });
    else if (electric) lines.push(`${name} is still electrocuted: ${leftText(this.electrocute(campaignId, state, c, electric, rng))}`);
    const round = (this.encounters.getActive(campaignId)?.round ?? 1) - (newRound ? 1 : 0);
    const int = this.intOf(state, c);
    if (!breath?.vacuum || round <= breath.until || int === null || now()?.defeated) return lines;
    const { count, sides } = breath.vacuum;
    const loss = aside(`hazard/vacuum/${c.id}`, () => rollDice(count, sides, rng)).total;
    let lowered: readonly TimedPenalty[];
    if (c.kind === 'player') lowered = state.character!.timed_penalties = withVacuum(state.character!.timed_penalties, loss);
    else lowered = this.encounters.loseToVacuum(campaignId, c.id, loss);
    lines.push(`${name} is in the vacuum: ${VACUUM_STATS.join(', ')} -${loss} (${diceText(breath.vacuum)})`);
    if (!vacuumKills(int, lowered)) return lines;
    if (c.kind === 'player') this.rollDeathSave(campaignId, state, { forceFail: 'vacuum' });
    else this.encounters.die(campaignId, c.id);
    lines.push(`${name} is dead: INT is at 0`);
    return lines;
  }

  /** The beginning of a Turn, before the Death Save it may bring: whoever has no breath left drowns, BODY straight to HP. */
  drown(campaignId: string, state: WorldState, reached: string | null): string[] {
    const c = this.encounters.getActive(campaignId)?.combatants.find((o) => o.id === reached);
    if (!c?.breath || c.breath.rounds_left > 0 || c.defeated || (c.kind === 'player' ? !state.character : c.hp === null)) return [];
    const body = c.kind === 'player' ? this.playerBody(campaignId, state) : c.stats.BODY ?? null;
    if (body === null) return [];
    const hit = this.land(campaignId, state, c, { kind: 'direct', damage: { amount: body } });
    return [`${c.name.slice(0, 60)} has no air: ${body} straight to HP (${leftText(hit)})`];
  }

  /**
   * #533 (Core PDF p.187-189): the end of a Turn in which somebody went far on foot: an injury that says so deals its Bonus Damage again,
   * straight to HP, or costs the Move Action of the next Turn. The distance is what somebody entered (no map). Changes `state`; a line for each.
   */
  afterMoving(campaignId: string, state: WorldState, ended: string | null): string[] {
    const moved = ended === null ? null : this.encounters.takeMoved(campaignId, ended);
    const c = moved && this.encounters.getActive(campaignId)?.combatants.find((o) => o.id === ended);
    if (!c || c.defeated || (c.kind === 'player' ? !state.character : false)) return [];
    const injuries = c.kind === 'player' ? this.getInjuries(state) : c.critical_injuries;
    const name = c.name.slice(0, 60);
    const lines: string[] = [];
    const [hurt, stopped] = [hurtByMoving(injuries, moved.m), stoppedByMoving(injuries, moved.m)];
    if (hurt.length > 0 && (c.kind === 'player' || c.hp !== null)) {
      const amount = Math.min(CRITICAL_BONUS_DAMAGE * hurt.length, MAX_HIT_AMOUNT);
      const hit = this.land(campaignId, state, c, { kind: 'direct', damage: { amount } });
      lines.push(`${name} went ${moved.m} m/yds with ${hurt.join(', ')}: ${amount} straight to HP (${leftText(hit)})`);
    }
    if (stopped.length > 0) {
      this.encounters.loseMove(campaignId, c.id, moved.round + 1);
      lines.push(`${name} went ${moved.m} m/yds with ${stopped.join(', ')}: no Move Action in the next Turn`);
    }
    return lines;
  }

  /**
   * One attack on everybody of flesh in an area (#583, Core PDF p.215): each makes their own check or takes the dice straight to HP, armor
   * neither helps nor suffers. One whose sheet cannot say how is left to the GM (`resist` without a total), the others go on.
   * Synchronous, under the same terms as `defenseStrike`.
   */
  areaStrike(campaignId: string, state: WorldState, targets: readonly string[], resist: ResistedDamage, rng?: RngFn): AreaOutcome[] {
    return [...new Set(targets)].flatMap((id): AreaOutcome[] => {
      const target = this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === id);
      if (!target || target.defeated || state.defenses?.some((d) => d.combatant?.id === id)) return [];
      if (target.kind === 'player' ? !state.character : target.hp === null) return [{ name: target.name, resist: { ...resist } }];
      const outcome = this.resistCheck(campaignId, state, target, resist, rng);
      if (outcome.damage === undefined) return [{ name: target.name, resist: outcome }];
      const { hp_after, stabilization_lost } = this.land(campaignId, state, target, { kind: 'direct', damage: { amount: outcome.damage } }, rng);
      return [{ name: target.name, resist: outcome, hp_after, ...(stabilization_lost ? { stabilization_lost } : {}) }];
    });
  }

  /**
   * A trap goes off at everybody it caught (#584, Core PDF p.216-217). Each makes the check that saves them, if there is one, else takes the
   * dice on the body armor, the hit of a Melee Weapon, or the Critical Injuries. Same terms as `areaStrike`.
   */
  trapStrike(
    campaignId: string, state: WorldState, targets: readonly string[], trap: TrapEffect, { perceived, spikes, rng }: { perceived?: boolean; spikes?: boolean; rng?: RngFn },
  ): TrapOutcome[] {
    // Read before anybody rolls: what the rulebook data does not say refuses the whole trap (#252)
    const weapon = trap.melee && classWeapon(this.gameDataService.getAll().weapons as Weapon[], trap.melee);
    if (trap.melee !== undefined && !weapon) throw new ConflictError(ENCOUNTER_ERRORS.DEFENSE_WEAPON);
    const rows = (trap.injuries ?? []).map((name) => {
      const found = this.injuryRows().filter((r) => r.name.toLowerCase() === name.toLowerCase());
      if (found.length !== 1) throw new ConflictError(ENCOUNTER_ERRORS.TRAP_INJURY);
      return found[0];
    });
    const dice = weapon ? parseWeaponDamage(weapon.damage) : trap.maybe && !spikes ? undefined : trap.dice;
    const check = trap.check && (!trap.check.ifPerceived || perceived) ? trap.check : undefined;
    return [...new Set(targets)].flatMap((id): TrapOutcome[] => {
      const target = this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === id);
      if (!target || target.defeated || state.defenses?.some((d) => d.combatant?.id === id)) return [];
      const who = { id, name: target.name };
      if (target.kind === 'player' ? !state.character : dice !== undefined && target.hp === null) return [{ ...who, open: true }];
      const rolled = check && !target.unconscious ? this.ownCheck(campaignId, state, target, check, rng) : undefined; // #526: the Unconscious avoid nothing
      if (rolled === null) return [{ ...who, open: true }];
      const out: TrapOutcome = { ...who, ...(check && rolled ? { check: { ...check, ...rolled } } : {}) };
      if (rolled?.passed) return [out];
      if (dice) {
        const { damage, hp_after, critical_injuries, dropped_by_injury, stabilization_lost, shield } = this.land(campaignId, state, target, {
          kind: 'attack', damage: { rolls: rollDice(dice.count, dice.sides, rng).rolls, sides: dice.sides }, location: 'body',
          ...(weapon ? { attackKind: 'melee' } : { attackKind: 'ranged', hazard: true, ...(trap.spares ? { ablate: 0 } : {}) }),
        }, rng);
        Object.assign(out, { damage, hp_after, ...(shield ? { device: shield } : {}), ...(critical_injuries ? { critical_injuries } : {}), ...(dropped_by_injury ? { dropped_by_injury } : {}), ...(stabilization_lost ? { stabilization_lost } : {}) });
      }
      if (rows.length > 0 && !target.stasis) out.injuries = this.sufferForAMinute(campaignId, state, id, rows);
      return [out];
    });
  }

  /** Critical Injuries for the next minute, 20 Rounds (Core PDF p.127, p.217), without their Bonus Damage. Answers what became of each. */
  private sufferForAMinute(campaignId: string, state: WorldState, id: string, rows: readonly InjuryRow[]): string[] {
    const view = this.encounters.getActive(campaignId)!;
    const target = view.combatants.find((c) => c.id === id)!;
    const until = { encounter: view.id, round: (view.round ?? 1) + ROUNDS_PER_MINUTE };
    const before = target.kind === 'player' ? this.getInjuries(state) : target.critical_injuries;
    let list = before;
    const added: ActiveCriticalInjury[] = [];
    const said = rows.map((row) => {
      const same = (i: ActiveCriticalInjury) => i.body_part === row.location && i.name === row.name.slice(0, 200);
      if (list.some((i) => same(i) && !i.until && injuryEffectActive(i))) return `${row.name} already`;
      list = list.filter((i) => !(same(i) && i.until)); // a new minute begins
      if (!canSuffer(list)) return `${row.name}: no more injuries can be noted`;
      // The same trap hurts the same arm again (#533)
      const again = before.find((i) => same(i) && i.until && injurySide(i));
      const injury = { ...(again ? { ...CombatService.injuryRecord(row), side: injurySide(again) } : CombatService.sided(CombatService.injuryRecord(row), list, id)), until };
      list = withInjuries(list, [injury]);
      added.push(injury);
      return injuryTitle(injury);
    });
    if (target.kind === 'player') state.character = { ...state.character!, critical_injuries: list };
    else this.encounters.setInjuries(campaignId, id, list);
    const fell = added.length > 0 ? this.loseParts(campaignId, state, id, before, added) : [];
    return fell.length > 0 ? said.map((s) => (s === injuryTitle(added[0]) ? `${s} (drops ${fell.join(', ')})` : s)) : said;
  }

  /** The minute is over, or the fight it was counted in: those Critical Injuries are gone. Changes `state`; true when anybody lost one. */
  expireInjuries(campaignId: string, state: WorldState): boolean {
    const view = this.encounters.getActive(campaignId);
    const stays = ({ until }: ActiveCriticalInjury) => !until || (view?.id === until.encounter && (view.round ?? 0) < until.round);
    let changed = false;
    const mine = this.getInjuries(state);
    if (state.character && !mine.every(stays)) {
      state.character = { ...state.character, critical_injuries: mine.filter(stays) };
      changed = true;
    }
    for (const c of view?.combatants ?? []) {
      if (c.kind !== 'npc' || c.critical_injuries.every(stays)) continue;
      this.encounters.setInjuries(campaignId, c.id, c.critical_injuries.filter(stays));
      changed = true;
    }
    return changed;
  }

  /** What the character's cyberware adds to Skills now (#549); [] without a character row, which has no inventory. */
  skillBonuses(campaignId: string): SkillBonusView[] {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return characterId === null ? [] : this.inventoryService.skillBonuses(characterId);
  }

  /** What the character's Skill Chips and Pain Editor do now (#550, Core PDF p.361); nothing without a character row. */
  chipGear(campaignId: string): ChipGear {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return characterId === null ? NO_CHIP_GEAR : this.inventoryService.chipGear(characterId);
  }

  /** What the character's cyberware does to their attacks now (#551); nothing without a character row. */
  attackGear(campaignId: string): AttackGear {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return characterId === null ? NO_ATTACK_GEAR : this.inventoryService.attackGear(characterId);
  }

  /** The terms of cyberware (#551) and of what is on the weapon (#605) for one attack, out of one call: some do not stack with each other. */
  private gearTerms(campaignId: string, onWeapon: readonly AttackBonusView[] = [], attack: Parameters<typeof attackBonusTerms>[1]): RollModifier[] {
    return attackBonusTerms([...this.attackGear(campaignId).bonuses, ...onWeapon], attack);
  }

  /** What the cyberware does to the character's own check with a Skill they have at `own` (#549, #550). */
  private ownGear(campaignId: string, state: WorldState, skill: string, own: number, claimed?: readonly string[]): Pick<ModifierContext, 'cyberware' | 'drug' | 'chip' | 'painless' | 'role'> {
    const { chips, painless } = this.gearNow(campaignId, state);
    return { cyberware: this.cyberwareTerms(campaignId, skill, claimed), drug: drugTerms(this.drugsNow(state), skill), chip: chipTerm(chips, skill, own), painless, role: isPerception(skill) ? this.roleTerm(campaignId, 'detection') : undefined };
  }

  /** #505: what the Combat Awareness of the campaign's character adds. Rank and split are read from their row at every roll; the world state can lag behind. */
  private roleTerm(campaignId: string, ability: 'initiative' | 'precision' | 'detection'): RollModifier | undefined {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string } | undefined;
    if (!row) return undefined;
    const rows = this.gameDataService.getRoleAbilities();
    return awarenessTerm(awarenessView(parseJsonObject(row.data), rows), rows, ability);
  }

  /** Its terms on the character's own check with a Skill. A bonus for certain checks only counts when `claimed` names its piece. */
  private cyberwareTerms(campaignId: string, skill: string, claimed: readonly string[] = []): RollModifier[] {
    const views = this.skillBonuses(campaignId);
    if (claimed.some((name) => !bonusesFor(views, skill).some((v) => v.name === name && v.when !== undefined))) {
      throw new ConflictError(SKILL_BONUS_ERRORS.NONE);
    }
    return skillBonusTerms(views, skill, claimed);
  }

  /** The character's working Speedware as it is now, null without one (#548). Changes nothing. */
  speedwareNow(campaignId: string, state: WorldState): SpeedwareView | null {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const piece = characterId === null ? null : this.inventoryService.workingSpeedware(characterId);
    return piece && speedwareView(piece, state.speedware, this.encounters.getActive(campaignId));
  }

  // ── Cyberware shorted out by an EMP (#555, Core PDF p.345, p.348, FAQ p.6) ──

  /** The GM says a piece is out of order for a minute, or that it works again. The rows and `state` change together. */
  async setShorted(characterId: string, inventoryId: string, on: boolean): Promise<{ item: InventoryItem }> {
    const campaignId = this.inventoryService.campaignOf(characterId);
    if (campaignId === null) throw new ValidationError(SHORTED_ERRORS.NEEDS_CAMPAIGN);
    let result: { item: InventoryItem } | undefined;
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => this.db.getDatabase().transaction(() => {
      result = on ? this.shortOut(campaignId, characterId, inventoryId) : this.inventoryService.setShorted(characterId, inventoryId, null);
      this.mirrorCharacterVitals(characterId, state);
      return this.validateAndWrite(state);
    })(), DEFAULT_WORLD_STATE, this.dataDir);
    return result!;
  }

  /** One piece goes out. #601: with a failed check waiting, it is one of its pieces and comes back with that minute. Inside the caller's transaction. */
  private shortOut(campaignId: string, characterId: string, inventoryId: string): { item: InventoryItem } {
    const fight = this.encounters.getActive(campaignId);
    const player = this.playerRow(campaignId)?.id;
    const due = player === undefined ? null : this.encounters.nextOutage(campaignId, player);
    const done = this.inventoryService.setShorted(characterId, inventoryId, due && fight ? { until: { encounter: fight.id, ...(due.until > 0 ? { round: due.until + 1 } : {}) } } : settledShorted({}, fight));
    if (due) this.encounters.nextOutage(campaignId, player!, true);
    return done;
  }

  /** #601 (Core PDF p.346): the GM names a piece that a failed check against an EMP puts out. Only while one waits for it. */
  async pickShorted(campaignId: string, name: string, side?: Side): Promise<{ name: string; left: number }> {
    await this.validateCampaign(campaignId);
    let picked: { name: string; left: number } | undefined;
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => this.db.getDatabase().transaction(() => {
      const [characterId, player] = [this.campaignManager.getCampaignCharacterId(campaignId), this.playerRow(campaignId)];
      if (characterId === null || !player?.outage) throw new ConflictError(SHORTED_ERRORS.NONE_DUE);
      const { item } = this.shortOut(campaignId, characterId, this.inventoryService.findShortable(characterId, name, side));
      this.mirrorCharacterVitals(characterId, state);
      picked = { name: InventoryService.weaponName(item.item_name), left: sum((this.playerRow(campaignId)?.outage ?? []).map((o) => o.pieces)) };
      return this.validateAndWrite(state);
    })(), DEFAULT_WORLD_STATE, this.dataDir);
    return picked!;
  }

  /** After a change of the fight, or with `over` when hours pass: outages get their Rounds or end. True when it changed `state`. */
  settleShorted(campaignId: string, state: WorldState, over = false): boolean {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId === null || !this.inventoryService.settleShorted(characterId, this.encounters.getActive(campaignId), over)) return false;
    this.mirrorCharacterVitals(characterId, state);
    return true;
  }

  /** The same by itself, for a caller that writes no world-state (a snapshot restore). */
  async settleShortedNow(campaignId: string): Promise<void> {
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => this.db.getDatabase().transaction(() => {
      this.settleShorted(campaignId, state);
      return this.validateAndWrite(state);
    })(), DEFAULT_WORLD_STATE, this.dataDir);
  }

  /** The stored maximum HP and Death Save onto the world-state character (a copy: what the caller read stays as it was). */
  private mirrorCharacterVitals(characterId: string, state: WorldState): void {
    if (!state.character) return;
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
    const data = parseJsonObject(row?.data);
    if (!data) return;
    state.character = { ...state.character };
    mirrorVitals(data, state.character);
  }

  /** #522: the fight is over, so the Basic Arrows that were shot are found again. */
  gatherArrows(campaignId: string): void {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId !== null) this.inventoryService.gatherArrows(characterId);
  }

  async getSpeedware(campaignId: string): Promise<SpeedwareView | null> {
    return this.speedwareNow(campaignId, await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir));
  }

  /** What happened to the character's body and mind since the GM last spoke, so each is told once: therapy (#556), an event and Bodysculpting (#557). */
  async treatmentsForGM(campaignId: string, since: string | undefined) {
    const state = await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    return {
      therapy: therapyForGM(state.therapy_done, since),
      treatments: careForGM(state.care_done, since), // #534
      falls: toldForGM(state.falls_done, since), // #538
      crashes: toldForGM(state.rams_done, since), // #591
      vehicleNews: toldForGM(state.vehicles_done, since), // #593
      doses: toldForGM(state.doses_done, since), // #539
      trauma: traumaForGM(state.trauma_done, since),
      bodysculpting: sculptForGM(state.bodysculpt_done, since),
      hospital: this.visit(state) ?? undefined, // #623: as long as the visit is not paid
      harvest: harvestForGM(state.harvest), // #558: as long as that body is the last one
    };
  }

  /** #557: a request in which the player acts as the character is refused while the GM plays them (Core PDF p.233). */
  assertPlayerControls(characterId: string | null, state: WorldState): void {
    if (this.inventoryService.isGmControlled(characterId)) throw new ConflictError(CONTROL_ERRORS.GM);
    const campaignId = characterId === null ? null : this.inventoryService.campaignOf(characterId);
    if (campaignId !== null) this.assertPlayerAwake(campaignId, state);
  }

  /** `assertPlayerControls` for a route, which has no world state in hand. A library character is nobody's in play. */
  async checkPlayer(characterId: string | null): Promise<void> {
    const campaignId = characterId === null ? null : this.inventoryService.campaignOf(characterId);
    this.assertPlayerControls(characterId, campaignId === null ? DEFAULT_WORLD_STATE : await this.worldState(campaignId));
  }

  /** The same by the campaign, also without a character row. */
  async checkByPlayer(campaignId: string): Promise<void> {
    const state = await this.worldState(campaignId);
    this.assertPlayerControls(this.campaignManager.getCampaignCharacterId(campaignId), state);
    this.assertPlayerAwake(campaignId, state);
  }

  /** 409 for a dead character, for a route. A library character is nobody's in play. */
  async checkAlive(characterId: string): Promise<void> {
    const campaignId = this.inventoryService.campaignOf(characterId);
    if (campaignId !== null) this.assertAlive(await this.worldState(campaignId));
  }

  /** `assertPlayerAwake` for a route. */
  async checkPlayerAwake(campaignId: string): Promise<void> {
    this.assertPlayerAwake(campaignId, await this.worldState(campaignId));
  }

  private worldState(campaignId: string): Promise<WorldState> {
    return readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
  }

  /**
   * #526, #531: who is dead or Unconscious does nothing, not to themselves either; nor does anybody before they have reacted to the attack that
   * waits (#787), or before the Death Save their Turn begins with.
   */
  assertPlayerAwake(campaignId: string, state: WorldState): void {
    this.assertAlive(state);
    this.encounters.assertNoReaction(campaignId);
    const row = this.playerRow(campaignId);
    if (row?.death_save_due && this.getCharacterHp(state).current <= 0) throw new ConflictError(DYING_ERRORS.DUE);
    if (row?.stasis || readStasis(state.character?.stasis)) throw new ConflictError(STASIS_ERRORS.OUT); // #540
    if (row ? row.unconscious : state.character?.unconscious !== undefined) throw new ConflictError(GRAPPLE_ERRORS.UNCONSCIOUS);
  }

  // ── #531 Death Saves, death and being out for a minute (Core PDF p.189, p.223-224) ──

  /** Outside a fight, where the row has nothing to say: out for a minute (#531) or in stasis (#540). */
  private static isOutOfIt(character: WorldState['character']): boolean {
    return character?.unconscious !== undefined || readStasis(character?.stasis) !== null;
  }

  /** 409 for a dead character: nothing brings them back. */
  private assertAlive(state: WorldState): void {
    if (deathOf(state.character) !== null) throw new ConflictError(DYING_ERRORS.DEAD);
  }

  /**
   * The player's row of the fight as the world state has it: dead or not, no Death Save due once they are above 0 HP, and out for a minute when that began
   * before the fight. Changes `state`; true when it did. Synchronous, inside the caller's transaction; safe to repeat.
   */
  settleDying(campaignId: string, state: WorldState): boolean {
    const row = this.playerRow(campaignId);
    if (!row || !state.character) return false;
    const dead = deathOf(state.character) !== null;
    if (dead && !row.dead) this.encounters.die(campaignId, row.id);
    else if (!dead && row.dead) this.encounters.comeBack(campaignId, row.id);
    const inside = dead ? null : readStasis(state.character.stasis); // #540: the world state says it
    if (JSON.stringify(inside) !== JSON.stringify(row.stasis)) this.encounters.setStasis(campaignId, row.id, inside);
    if (row.death_save_due && !this.dying(campaignId, state, row)) this.encounters.setSaveDue(campaignId, row.id, false);
    if (state.character.unconscious === undefined) return false;
    const { unconscious: _out, ...character } = state.character;
    state.character = character;
    if (!dead && (row.asleep || !this.encounters.isOutForAMinute(campaignId, row.id))) this.encounters.setUnconscious(campaignId, row.id, true);
    return true;
  }

  /** The same by itself, for a caller that writes no world state (a snapshot restore). */
  async settleDyingNow(campaignId: string): Promise<void> {
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (stored) => this.db.getDatabase().transaction(() => {
      const state = { ...stored };
      return this.settleDying(campaignId, state) ? this.validateAndWrite(state) : stored;
    })(), DEFAULT_WORLD_STATE, this.dataDir);
  }

  /** The active fight, started when there is none, with the character in it as they are. Synchronous, inside a write of `state`. */
  startFight(campaignId: string, state: WorldState): { created: boolean; encounter: EncounterView } {
    const { created, encounter } = this.encounters.start(campaignId, state.character?.name);
    if (!created) return { created, encounter };
    this.settleDying(campaignId, state);
    this.endCovered(state);
    // #640: once, by where it breaks out
    if (currentPlace(state)?.threat_rating === 'Corporate') this.encounters.setCorpPolice(campaignId, policeCall(aside('corp-police/roll', () => rollDice(1, POLICE_DIE).total)));
    return { created, encounter: this.encounters.getActive(campaignId)! };
  }

  /** #542: what happens to the character from now on is no part of the rescue that Trauma Team's coverage pays for. */
  private endCovered(state: WorldState): void {
    if (!state.hospital?.covered) return;
    const { covered: _covered, ...visit } = state.hospital;
    state.hospital = visit;
  }

  /** Mortally Wounded with a BODY to roll under. A Defense has no Death Save; without a BODY the GM settles it (#252). */
  private dying(campaignId: string, state: WorldState, view: CombatantView): boolean {
    if (view.defeated || view.defense_spot !== null || this.stasisOf(campaignId, state, view)) return false; // #540
    if (view.kind === 'npc') return view.hp?.current === 0 && view.stats.BODY !== undefined;
    return state.character !== null && deathOf(state.character) === null && this.getCharacterHp(state).current <= 0 && this.deathSaveThreshold(campaignId, state) !== null;
  }

  /** The Turn of this combatant begins: at 0 HP with a Death Save. True when one is due. Synchronous, inside the caller's transaction. */
  beginTurn(campaignId: string, state: WorldState, id: string): boolean {
    const view = this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === id);
    if (!view || !this.dying(campaignId, state, view)) return false;
    return this.encounters.setSaveDue(campaignId, id, true);
  }

  /** A minute has passed without a fight: the character comes round. */
  async wake(campaignId: string): Promise<void> {
    await this.validateCampaign(campaignId);
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => {
      if (this.encounters.getActive(campaignId)) throw new ConflictError(DYING_ERRORS.IN_FIGHT);
      if (state.character?.unconscious === undefined) throw new ConflictError(DYING_ERRORS.NOT_OUT);
      delete state.character.unconscious;
      return this.validateAndWrite(state);
    }, DEFAULT_WORLD_STATE, this.dataDir);
  }

  /** Switches the character's Speedware on (#548, Core PDF p.360) and says its name; every refusal is before any change. The Action is the caller's. */
  switchSpeedwareOn(campaignId: string, state: WorldState): string {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const piece = characterId === null ? null : this.inventoryService.workingSpeedware(characterId);
    if (!piece) throw new ConflictError(SPEEDWARE_ERRORS.NONE);
    if (piece.speedware.kind === 'always_on') throw new ConflictError(SPEEDWARE_ERRORS.ALWAYS_ON);
    if (piece.speedware.kind === 'unreadable') throw new ConflictError(SPEEDWARE_ERRORS.UNREADABLE);
    const fight = this.encounters.getActive(campaignId);
    const now = speedwareView(piece, state.speedware, fight);
    if (now.active) throw new ConflictError(SPEEDWARE_ERRORS.ACTIVE);
    if (now.cooldown_hours > 0) throw new ConflictError(SPEEDWARE_ERRORS.COOLDOWN);
    state.speedware = switchedOn(piece.id, piece.speedware, fight);
    return piece.name;
  }

  /** The fight moved on or ended: an activated Speedware gets its last Round, or is off (#548). Changes `state`; true when it did. */
  settleSpeedware(campaignId: string, state: WorldState): boolean {
    const stored = readSpeedwareState(state.speedware);
    const next = stored && settledSpeedware(stored, this.encounters.getActive(campaignId));
    if (!next || next === stored) return false;
    state.speedware = next;
    return true;
  }

  /** The target's own check against what a hit carries (a poison, Core PDF p.345): beaten, nothing happens; else the damage it deals, or they fall asleep (#600). */
  private resistCheck(campaignId: string, state: WorldState, target: CombatantView, asked: Resisted, rng?: RngFn): ResistOutcome {
    const { dv, skill, dice, eyes, flash, sleep, meat, disables, injury } = asked;
    if ((meat || eyes) && target.machine) return { ...asked, immune: true, machine: true }; // #600 (FAQ p.10)
    const guard = flash && target.kind === 'player' ? this.senseGuard(campaignId) : {};
    const injuries = asked.injuries?.filter((n) => !(guard.light && /\beye\b/i.test(n)) && !(guard.noise && /\bear\b/i.test(n)));
    if (asked.injuries && injuries?.length === 0) return { ...asked, immune: true };
    if (injuries) asked = { ...asked, injuries };
    if (eyes && target.kind === 'player' && !this.hasMeatEye(campaignId)) return { ...asked, immune: true };
    if (injury !== undefined && target.kind === 'player' && this.senseGuard(campaignId)[/\beye\b/i.test(injury) ? 'light' : 'noise'] && /\b(?:eye|ear)\b/i.test(injury)) return { ...asked, immune: true }; // #601
    if (injury !== undefined && !this.lastingInjury(injury)) return { ...asked };
    const rows = (injuries ?? []).flatMap((name) => this.injuryRows().filter((r) => r.name.toLowerCase() === name.toLowerCase()).slice(0, 1));
    if (rows.length !== (injuries?.length ?? 0)) return { ...asked }; // the table is not imported: the GM's to settle (#252)
    const roll = this.ownCheck(campaignId, state, target, { dv, skill }, rng);
    if (!roll) return { ...asked };
    if (roll.passed) return { ...asked, ...roll };
    if (disables !== undefined) this.encounters.addOutage(campaignId, target.id, disables); // #601
    return {
      ...asked, ...roll, ...(sleep && !this.encounters.fallAsleep(campaignId, target.id, sleep.minutes) ? { out_already: true as const } : {}), ...(dice ? { damage: rollDice(dice.count, dice.sides, rng).total } : {}),
      ...(rows.length > 0 ? { injuries: this.sufferForAMinute(campaignId, state, target.id, rows) } : {}),
    };
  }

  /** #601: the catalog's Critical Injury of this name as a hit gives it; undefined without its row (#252). */
  private lastingInjury(name: string): ActiveCriticalInjury | undefined {
    const row = this.injuryRows().find((r) => r.name.toLowerCase() === name.toLowerCase());
    return row && CombatService.injuryRecord(row);
  }

  /** What a failed check then does as a hit of its own: straight to HP, or an injury that lasts, with its Bonus Damage (#601); null: neither. */
  private failedHit({ damage, injury, passed }: ResistOutcome): HitInput | null {
    if (damage !== undefined) return { kind: 'direct', damage: { amount: damage } };
    const named = injury !== undefined && passed === false ? this.lastingInjury(injury) : undefined;
    return named ? { kind: 'direct', damage: { amount: 0 }, named } : null;
  }

  /**
   * #601 (Core PDF p.350): what every shot of such a weapon does to whoever fires it without protection, hit or miss. Nobody knows what an
   * NPC wears, or a character without an inventory. Changes `state`; inside the attack unit, after everything else.
   */
  private shooterSuffers(campaignId: string, state: WorldState, id: string, { without, injury }: NonNullable<WeaponDamage['shooter']>, rng?: RngFn): NonNullable<CombatResult['shooter']> {
    const view = this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === id);
    const named = this.lastingInjury(injury);
    if (view?.kind !== 'player' || !named || this.campaignManager.getCampaignCharacterId(campaignId) === null) return { injury, open: true };
    if (this.senseGuard(campaignId)[without === 'ear' ? 'noise' : 'light']) return { injury, protected: true };
    const hit = this.land(campaignId, state, view, { kind: 'direct', damage: { amount: 0 }, named }, rng);
    return { injury, hp_after: hit.hp_after, ...(hit.aimed_injury ? { suffered: injuryTitle(hit.aimed_injury) } : {}), ...(hit.stabilization_lost ? { stabilization_lost: true as const } : {}) };
  }

  /** What of a flashbang does not reach the character (#773). */
  private senseGuard(campaignId: string): { light?: true; noise?: true } {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return characterId === null ? {} : this.inventoryService.senseGuard(characterId);
  }

  /** Whether the character has an eye of flesh left (Core PDF p.347, FAQ); without a character row nobody knows better. */
  private hasMeatEye(campaignId: string): boolean {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return characterId === null || this.inventoryService.hasMeatEye(characterId);
  }

  private statOfSkill(skill: string): CprStat | undefined {
    const name = (this.gameDataService.getAll().skills as Skill[]).find((s) => s.name.toLowerCase() === skill.toLowerCase())?.stat;
    return CPR_STATS.find((s) => s === name);
  }

  /** A combatant's own STAT + Skill + 1d10 against a DV (a tie fails); null when their sheet does not say the STAT (#252). `stat`: when the rule names it; else the Skill's. */
  private ownCheck(campaignId: string, state: WorldState, target: CombatantView, { dv, skill, stat }: { dv: number; skill: string; stat?: CprStat }, rng?: RngFn): { total: number; passed: boolean; applied_modifiers?: RollModifier[] } | null {
    const pool = this.ownPool(campaignId, state, target, { stat: stat ?? this.statOfSkill(skill), skill });
    if (pool === null) return null;
    const { total, applied_modifiers } = asOpponent(target.id, () => CombatService.rollOwn(pool, rng));
    return { total, passed: checkAgainstDV(total, dv), ...(pool.terms.length > 0 ? { applied_modifiers } : {}) };
  }

  /**
   * What a combatant rolls with a STAT and a Skill of their own: wounds, lowered STATs and cyberware included, `terms` on top. Null when
   * their sheet does not say the STAT (#252). `at`: whom the Action goes at (#626); never given for resisting something.
   * `involves`: what of a Critical Injury counts (#532). No dice.
   */
  private ownPool(campaignId: string, state: WorldState, target: CombatantView, { stat, skill }: { stat: CprStat | undefined; skill: string }, terms: readonly RollModifier[] = [], at: readonly string[] = [], involves?: readonly Involves[]): OwnPool | null {
    let own: { injuries?: ActiveCriticalInjury[]; base: number | null | undefined; skills: SkillLookup; wound: WoundState | null; armorPenalty: number; timed: readonly TimedPenalty[]; drugs?: DrugEffects['stats']; body?: readonly BodyEffect[] };
    if (target.kind === 'player') {
      const side = this.characterSide(campaignId, state, target);
      own = {
        injuries: this.getInjuries(state),
        base: stat && this.playerStat(state, stat), skills: side.skills, wound: side.wound, armorPenalty: side.armorPenalty ?? 0,
        ...this.statShifts(state), ...(stat === 'BODY' ? { body: this.bodyEffects(campaignId, state) } : {}),
      };
    } else own = { base: stat && target.stats[stat], skills: skillLookupFromMap(target.skills), wound: viewWound(target), armorPenalty: target.armor_penalty, timed: target.timed_penalties, injuries: target.defense_spot === null ? target.critical_injuries : [] };
    if (!stat || own.base === null || own.base === undefined) return null;
    const level = own.skills(skill) ?? 0;
    const gear = target.kind === 'player' ? this.ownGear(campaignId, state, skill, level) : {};
    return { stat: effectiveStat(stat, own.base, own), skill: level, terms: buildAppliedModifiers('skill_check', { combatant: target, wound: own.wound, injuries: own.injuries, skill, involves, afraid: at.length > 0 && this.afraid(campaignId, target.id, at), ...gear }, terms) };
  }

  private static rollOwn({ stat, skill, terms }: OwnPool, rng?: RngFn): SuppressionRoll {
    const { total, d10Roll, explodingD10, penaltyD10 } = rollPool(stat, skill, sumModifiers(terms), rng);
    return { stat, skill, total, d10Roll, explodingD10, penaltyD10, applied_modifiers: terms };
  }

  /** `loseParts` for a hit on an NPC, whose new injuries are not written yet. */
  private npcLosesParts(campaignId: string, state: WorldState, row: CombatantView, out: HitOutcome): Pick<CombatResult, 'dropped_by_injury'> {
    const added = newInjuries(out);
    return droppedSaid(added.length > 0 ? this.loseParts(campaignId, state, row.id, row.critical_injuries, added) : []);
  }

  /** One hit on any combatant, written at once: only inside a SQLite transaction that a later throw rolls back. */
  private land(campaignId: string, state: WorldState, target: CombatantView, hit: HitInput, rng?: RngFn): Partial<CombatResult> & { hp_after: number; death_save_required: boolean } {
    const inside = hit.kind === 'attack' ? this.stasisOf(campaignId, state, target) : null;
    if (inside && hit.kind === 'attack') { // #540: a trap, a fall or a current meets the device first
      const amount = 'amount' in hit.damage ? hit.damage.amount : sum(hit.damage.rolls) * (hit.damage.times ?? 1);
      return { shield: this.hitDevice(campaignId, state, target, inside, amount), hp_after: target.kind === 'player' ? this.getCharacterHp(state).current : target.hp?.current ?? 0, death_save_required: false };
    }
    if (target.kind === 'player') {
      const applied = this.applyHitToPlayer(campaignId, state, hit, rng);
      const fell = applied.finalize();
      return {
        ...fell, ...this.knockOut(campaignId, target, applied.outcome, state), damage: applied.damage, hp_after: applied.outcome.hpAfter, ...injuriesSaid(applied.outcome), aimed_injury: applied.outcome.aimedInjury,
        death_save_required: applied.outcome.hpAfter <= 0, ...(applied.stabilizationLost ? { stabilization_lost: true } : {}),
      };
    }
    return this.encounters.withActiveNpc(campaignId, target.id, (row) => {
      const { out, damage, update } = this.npcHit(row, hit, rng);
      return { result: { damage, hp_after: out.hpAfter, ...injuriesSaid(out), ...this.knockOut(campaignId, row, out), ...this.npcLosesParts(campaignId, state, row, out), aimed_injury: out.aimedInjury, ...endOf(row, out.hpAfter) }, update };
    });
  }

  /**
   * One attack between two combatants of the campaign's active encounter (#272). The server reads the attacker's
   * STAT/skill and rolls the defense (Core PDF p.741, p.759, p.763, FAQ p.13): melee kinds are opposed by the
   * defender's DEX + Evasion + 1d10; ranged beats the DV of the range table (#519), or with `dodge` and defender REF >= 8 the defender's
   * DEX + Evasion + 1d10. The defender wins ties. RNG order: defender d10 (+ extra die), attacker d10 (+ extra die),
   * damage dice, injury 2d6.
   *
   * #470: STATs are effective (`effectiveStat`: the worst worn-armor penalty lowers a player's REF/DEX, also for the
   * dodge REF >= 8 check); the attacker and defender pools take their `wound` term; a player attacker's ranged/melee
   * weapon is an inventory row (`weaponInventoryId`) whose facts win, whose Excellent quality adds +1 and whose Poor
   * quality jams on a natural 1 (hit or miss; Core PDF p.343, FAQ p.2), stored in the attack transaction.
   *
   * #649: an NPC's STATs take its row's armor penalty; its ranged/melee attack takes the row's weapon quality of that
   * kind, a jam of that kind refuses it, and a Poor weapon's natural 1 stores the jam on the row (hit or miss).
   *
   * #497 (Core PDF p.177): `thrown` is a Ranged Attack with DEX + Athletics on its own entry of the range table; the weapon
   * leaves the hand. A grenade is a blast (`areaAttack`, #524).
   *
   * #520: Brawling and Martial Arts dice come from the attacker's BODY, never from the client; a weapon needs its free hands.
   *
   * #519: one attack of the attacker's Attack Action, counted on its row in the same unit (`takeAttack`).
   *
   * Pre-checks run outside the atomic unit; inside it (player target: the `updateJson` updater; NPC target: the
   * `withNpcTarget` transaction; no `await` in either) the encounter and both rows are re-read and re-checked: an
   * ended or gone encounter is 404 `Encounter`, a defeated combatant 409 `COMBATANT_DEFEATED`. An NPC attacker's
   * STAT/skill come from that re-read row; a player attacker hitting an NPC is read before the transaction
   * (world-state is async), so a concurrent character edit applies from the next attack. The weapon row (character
   * id, facts, quality, jam) is re-read inside the transaction and decides.
   */
  async resolveAttack(campaignId: string, req: AttackRequest, rng?: RngFn): Promise<CombatResult> {
    await this.validateCampaign(campaignId);
    if (req.weaponDamage !== undefined) parseWeaponDamage(req.weaponDamage);
    if (req.attackerId === req.targetId) throw new ValidationError(ENCOUNTER_ERRORS.SAME_COMBATANT);
    const unarmed = isUnarmed(req.attackKind);
    const armed = !unarmed;
    if (unarmed && req.weaponDamage !== undefined) throw new ValidationError(CLOSE_ERRORS.DICE);
    if ((req.weaponInventoryId !== undefined || req.weaponName !== undefined) && !armed) throw new ValidationError(WEAPON_ERRORS.UNARMED);
    if (req.weaponInventoryId !== undefined && req.weaponName !== undefined) throw new ValidationError(WEAPON_ERRORS.NAME_AND_ROW);
    if (req.drugId !== undefined && req.weaponInventoryId === undefined) throw new ValidationError(DRUG_ERRORS.AIRHYPO_ONLY);

    const { encounterId, attackerId, targetId, attackKind, location } = req;
    const burst = req.fireMode === 'autofire'; // #271
    const noBurst = burst ? autofireProblem(attackKind, location) : null;
    if (noBurst !== null) throw new ValidationError(noBurst);
    if (req.interpose && req.dodge) throw new ValidationError(SHIELD_ERRORS.NOT_BOTH);
    if ((location === 'held_item') !== (req.heldItem !== undefined)) throw new ValidationError(location === 'held_item' ? AIM_ERRORS.ITEM_REQUIRED : AIM_ERRORS.ITEM_ONLY);
    this.encounters.requireActive(campaignId, encounterId);
    const attacker0 = this.encounters.getCombatant(campaignId, encounterId, attackerId);
    const target0 = this.encounters.getCombatant(campaignId, encounterId, targetId);
    CombatService.liveOrThrow(attacker0);
    CombatService.liveOrThrow(target0);
    if ((req.luck || req.secondLuck) && attacker0.kind !== 'player') throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
    if (req.arrowId !== undefined && req.weaponInventoryId === undefined) throw new ValidationError(MAGAZINE_ERRORS.NO_CHOICE);
    const gunner = req.weaponInventoryId !== undefined && attacker0.kind !== 'player'; // #594: an NPC in a vehicle of the character
    if (req.cyberarm !== undefined && (attackKind !== 'brawling' || attacker0.kind === 'player')) throw new ValidationError(CLOSE_ERRORS.CYBERARM);
    if (!gunner) CombatService.npcWeapon(attacker0, attackKind); // a jam refuses early; the re-read row decides in the unit

    this.checkAim(campaignId, target0, req);

    const statName = attackStatName(attackKind);
    const wsPath = this.getWorldStatePath(campaignId);
    // Player attacker (target is then an NPC): base STAT, skill list and wound read here, outside the SQLite
    // transaction; the weapon row is checked here for fast refusals and, like the armor penalty, re-read inside it
    let playerAttack: { baseStat: number; skills: SkillLookup; wound: WoundState; shifts: Pick<EffectiveStatContext, 'timed' | 'drugs'>; injuries: ActiveCriticalInjury[] } | null = null;
    let weapon0: AttackWeapon | null = null;
    let rangeNames: readonly string[] = [];
    let state0: WorldState = DEFAULT_WORLD_STATE; // for the check of an NPC a coated weapon hits (#552)
    if (attacker0.kind === 'player' || target0.kind === 'player' || target0.vehicle || target0.aboard !== undefined || attacker0.defense_spot !== null || target0.defense_spot !== null || gunner) {
      const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);
      state0 = state;
      // #582: a drone attacks with its own weapons, through `defenseStrike` only
      if (state.defenses?.some((d) => d.combatant?.id === attackerId && d.weapons !== undefined)) throw new ConflictError(ENCOUNTER_ERRORS.DEFENSE_ATTACKS);
      if (attacker0.kind !== 'player') {
        if (target0.kind !== 'player') CombatService.statOrThrow(attacker0.stats[statName]);
        if (gunner) ({ weapon: weapon0, rangeNames } = this.namedRow(campaignId, state, attacker0, req));
        if (gunner && target0.kind === 'player') throw new ValidationError(VEHICLE_WEAPON_ERRORS.AT_CHARACTER);
      }
      if ((attacker0.kind === 'player' || target0.kind === 'player') && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      if (attacker0.kind === 'player' && state.character) {
        const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
        if (req.weaponInventoryId !== undefined) {
          ({ weapon: weapon0, rangeNames } = this.namedRow(campaignId, state, attacker0, req));
        } else if (armed && characterId !== null) {
          throw new ValidationError(WEAPON_ERRORS.REQUIRED);
        }
        const hp = this.getCharacterHp(state);
        const wound = woundState(hp.current, hp.max);
        playerAttack = {
          baseStat: CombatService.statOrThrow(this.playerStat(state, statName)),
          skills: skillLookupFromList(this.playerSkillList(campaignId, state)),
          wound,
          shifts: this.statShifts(state),
          injuries: this.getInjuries(state),
        };
      }
    } else {
      CombatService.statOrThrow(attacker0.stats[statName]);
    }
    if (req.weaponName !== undefined) ({ weapon: weapon0, rangeNames } = this.namedCatalogWeapon(req.weaponName, req));
    if (burst) checkFire('autofire', weapon0);
    this.checkLimits(campaignId, state0, attacker0, weapon0, req);
    if (req.filled && weapon0?.own?.lowersSp?.with === undefined) throw new ValidationError(EXOTIC_ERRORS.NOT_FILLED); // #603
    const shooter = weapon0?.own?.shooter; // #601
    const damage0 = unarmed ? null : weapon0 !== null ? weaponDice(weapon0) : parseWeaponDamage(req.weaponDamage);
    const skill0 = weapon0?.skill ?? req.weaponSkill;
    if (attackKind === 'ranged' && !(RANGED_WEAPON_SKILLS as readonly string[]).includes(skill0 ?? '')) {
      throw new ValidationError(RANGED_SKILL_ERROR);
    }
    const ranged = usesRange(attackKind);
    const inTheWay: InTheWay = { kind: attackKind, head: location === 'head', attackerId };
    let range = ranged ? this.rangeOf(req, rangeNames) : undefined;
    const takeAttack = (weapon: AttackWeapon | null) => {
      this.encounters.takeAttack(campaignId, encounterId, attackerId, { rof: burst ? 1 : attackRof(attackKind, weapon?.rof), aimed: isAimed(location), at: [targetId], turn: req.turn, ...(req.move ? { alone: MOVE_ERRORS.WHOLE_ACTION } : {}) });
      const seen = npcWeaponKind(attackKind);
      if (req.weaponName !== undefined && attackKind !== 'thrown' && seen !== null) this.encounters.rememberWeapon(campaignId, attackerId, seen, req.weaponName); // #787
    };
    // #527: a strike uses its own form, never the best one
    const levelOf = (weaponSkill: string | undefined, skills: SkillLookup): number => (req.move ? skills(formSkill(req.move.id)) ?? 0 : attackSkillLevel(attackKind, weaponSkill, skills));

    // #521: a leg and a held item are hit behind the body armor
    const landing = { location: hitLocation(location), ...(location === 'leg' || location === 'weak_point' ? { aim: location } : {}) };
    // #528: whether the target senses it, read at the top of the unit, before the attack counts
    let steerer: { driver: CombatantView } | null = null; // #595: likewise
    const checkSurprise = (state: WorldState, target: CombatantView): boolean => {
      const unseen = this.encounters.unseen(campaignId);
      steerer = this.steerer(campaignId, state, target, attackerId);
      CombatService.checkUnseen(unseen, targetId, { dodge: req.dodge && steerer === null, interpose: req.interpose });
      return unseen.includes(targetId);
    };
    // #528 (FAQ p.3): a silent weapon that takes the victim of a perfect ambush to 0 HP fails the Death Save at once
    const silentKill = (unseen: boolean, before: number, after: number, skill: string | undefined): boolean => {
      if (!unseen || before <= 0 || after > 0 || !isSilent(attackKind, skill, rangeNames)) return false;
      this.encounters.killUnseen(campaignId, targetId);
      return true;
    };
    let glass: GlassView | null = null; // #593: read in the unit, before the attack counts
    const roll = (attacker: AttackerSide, defender: DefenderSide, unseen: boolean, luck: readonly RollModifier[] = [], second?: SecondRoll) => this.rollAttack(
      campaignId, attacker, defender, { attackKind, location, dodge: req.dodge, interpose: req.interpose, glass: glass !== null, dv: range?.dv, unseen, modifiers: [...(req.modifiers ?? []), ...luck], second }, rng,
    );
    // #271 (Core PDF p.174): a burst rolls its own dice and multiplies them by how far the attack beat its DV
    const burstOf = (attack: AttackResolution, weapon: AttackWeapon | null): Pick<CombatResult, 'autofire'> => (burst
      ? { autofire: { rounds: burstRounds(weapon), max: weapon!.autofire!, ...(attack.hit ? { times: autofireTimes(attack.rollResult, attack.dv, weapon!.autofire!) } : {}) } } : {});
    const npcAttacker = (view: CombatantView, gun?: CheckedWeapon | null): AttackerSide => {
      const side = npcAttackerSide(view, attackKind, levelOf(burst ? AUTOFIRE_SKILL : gun?.weapon.skill ?? skill0, skillLookupFromMap(view.skills)), gun ? gun.weapon.quality : CombatService.npcWeapon(view, attackKind)?.quality);
      if (side === null) throw CombatService.noRoll('stat_missing');
      if (gun) return { ...side, attackGear: attackBonusTerms(gun.bonuses, { kind: attackKind, aimed: isAimed(location), distance: req.distance, mode: burst ? 'autofire' : 'single' }) }; // #594
      return { ...side, hurtHand: this.typedHurtHand(campaignId, state0, view, req) };
    };
    // #520: the dice of an unarmed attack come from the attacker's BODY as it is in the unit; refused before the attack counts
    const damageOf = (side: AttackerSide, state: WorldState): { count: number; sides: number } => {
      if (burst) return AUTOFIRE_DICE;
      if (damage0 !== null) return damage0;
      if (attackKind === 'martial_arts' && side.skill + (side.chip?.value ?? 0) < 1) throw new ConflictError(CLOSE_ERRORS.NO_FORM);
      const player = side.view.kind === 'player';
      const dice = unarmedDice(attackKind, player ? this.playerBody(campaignId, state) : side.view.stats.BODY, player ? this.hasCyberware(campaignId, state, 'Cyberarm') : req.cyberarm === true);
      if (dice === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
      return parseWeaponDamage(dice);
    };
    // #649: a Poor NPC weapon jams on a natural 1, hit or miss. True when stored on the attacker's row.
    const jamNpc = (attacker: AttackerSide, attack: AttackResolution): boolean => {
      if (gunner || attacker.view.kind !== 'npc' || attacker.quality !== 'poor' || attack.fumble !== true) return false; // an NPC's rounds have no second chance
      const which = npcWeaponKind(attackKind);
      if (which === null) return false;
      this.encounters.markNpcJammed(campaignId, encounterId, attacker.view.id, which);
      attack.weapon_jammed = true;
      return true;
    };

    if (target0.kind === 'npc') {
      const rollUnit = () => this.encounters.withNpcTarget<CombatResult>(campaignId, encounterId, targetId, (target) => {
        CombatService.liveOrThrow(target);
        const attacker = this.encounters.getCombatant(campaignId, encounterId, attackerId);
        CombatService.liveOrThrow(attacker);
        if (target.hp === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
        const drop = this.checkAim(campaignId, target, req);
        const unseen = checkSurprise(state0, target);
        this.checkInterpose(campaignId, state0, target, req, inTheWay);
        glass = this.glassFor(campaignId, targetId, attackerId, req.noGlass);

        // #470 (A4): the weapon row and the worn-armor penalty re-read here are authoritative (character id, facts,
        // quality, jam, cap; armor equipped while the attack awaited)
        let weaponRow: { characterId: string } & CheckedWeapon | null = null;
        const unitCharacterId = playerAttack !== null ? this.campaignManager.getCampaignCharacterId(campaignId) : null;
        if (req.weaponInventoryId !== undefined) {
          weaponRow = this.namedRow(campaignId, state0, attacker, req);
          if (ranged) range = this.rangeOf(req, weaponRow.rangeNames);
        }
        let side: AttackerSide;
        if (playerAttack !== null) {
          const armorPenalty = unitCharacterId !== null ? this.inventoryService.getArmorPenalty(unitCharacterId) : 0;
          const weaponSkill = burst ? AUTOFIRE_SKILL : weaponRow?.weapon.skill ?? skill0;
          const skill = levelOf(weaponSkill, playerAttack.skills);
          const { chips, painless } = this.gearNow(campaignId, state0);
          side = {
            view: attacker,
            stat: effectiveStat(statName, playerAttack.baseStat, { armorPenalty, wound: playerAttack.wound, ...playerAttack.shifts }),
            skill,
            chip: req.move ? chipTerm(chips, formSkill(req.move.id), skill) : attackChipTerm(chips, attackKind, weaponSkill, skill),
            painless,
            role: this.roleTerm(campaignId, 'precision'),
            attackGear: this.gearTerms(campaignId, weaponRow?.bonuses, { kind: attackKind, aimed: isAimed(location), distance: req.distance, mode: burst ? 'autofire' : 'single' }),
            wound: playerAttack.wound,
            injuries: playerAttack.injuries,
            hurtHand: weaponRow ? weaponRow.weapon.hurtHand : this.typedHurtHand(campaignId, state0, attacker, req),
            armorPenalty,
            quality: (weaponRow?.weapon ?? weapon0)?.quality,
          };
        } else {
          side = npcAttacker(attacker, weaponRow);
        }
        if (!weaponRow?.weapon.mounted) this.checkGrappled(campaignId, state0, attacker, req);
        const named = this.strikeInjury(campaignId, state0, attacker, target, req);
        const dmg = weaponRow !== null && !burst ? weaponDice(weaponRow.weapon) : damageOf(side, state0);
        const coat = weaponRow?.coat ?? null;
        const own = (weaponRow?.weapon ?? weapon0)?.own;
        if (own?.shooter && !shooter) throw new ConflictError(WEAPON_ERRORS.CHANGED);
        const effect: AmmoEffect = coat !== null ? { noDamage: true } : weaponEffect(weaponRow?.ammo ?? {}, own, (weaponRow?.weapon ?? weapon0)?.keyed, req.filled); // #598, #603
        const second = this.secondRoll(campaignId, burst || gunner || isAimed(location) ? undefined : effect.second, req.secondLuck);
        this.checkLimits(campaignId, state0, attacker, weaponRow?.weapon ?? weapon0, req);
        const dose = req.drugId !== undefined && weaponRow ? this.inventoryService.drugDose(weaponRow.characterId, req.drugId) : null; // #611
        if (dose) this.checkDrug(campaignId, state0, target, dose);
        takeAttack(weaponRow?.weapon ?? weapon0);
        const r = roll(side, this.defenderOf(campaignId, state0, target, steerer), unseen, spendLuck(this.db.getDatabase(), campaignId, req.luck ?? 0, 'attack', req.secondLuck), second);
        const thrown = attackKind === 'thrown';
        // #497: out of the hand, hit or miss, and before a jam, which is then on the thrown one
        if (weaponRow !== null && thrown) weaponRow.row = this.inventoryService.throwWeapon(weaponRow.characterId, weaponRow.row);
        const charge = weaponRow && this.spendCharge(weaponRow, burst ? burstRounds(weaponRow.weapon) : 1); // before a jam, which is then on the same one
        // A Poor weapon jams on a natural 1, hit or miss (stored before the miss return)
        let jammedId: string | undefined;
        if (weaponRow !== null && weaponRow.weapon.quality === 'poor' && r.fumble) {
          jammedId = this.inventoryService.markJammed(weaponRow.characterId, weaponRow.row);
          r.attack.weapon_jammed = true;
        }
        const npcJammed = jamNpc(side, r.attack);
        const hpBefore = target.hp.current;
        const common: Omit<CombatResult, 'hp_after' | 'death_save_required'> = {
          attack: r.attack, defense: r.defense, attacker_id: r.attacker_id, target_id: r.target_id,
          target_kind: r.target_kind, hp_before: hpBefore, ...(target.vehicle ? { vehicle: { destroyed: hpBefore === 0 } } : {}), ...(req.move ? { special_move: req.move.id } : {}), ...(range ? { range } : {}), ...(thrown ? { thrown: true as const } : {}),
          ...(unarmed ? { damage_dice: `${dmg.count}d${dmg.sides}` } : {}), ...burstOf(r.attack, weaponRow?.weapon ?? weapon0), ...(unseen ? { unseen: true as const } : {}),
        };
        if (jammedId !== undefined) {
          common.weapon_jammed = true;
          common.jammed_inventory_id = jammedId;
        }
        if (npcJammed) common.weapon_jammed = true;
        if (charge) common.ammo = charge;
        if (weaponRow?.round) { // #553, #522: fired, hit or miss
          if (burst) this.inventoryService.useRounds(weaponRow.characterId, weaponRow.row, burstRounds(weaponRow.weapon));
          else this.inventoryService.useRound(weaponRow.characterId, weaponRow.round);
          this.inventoryService.dropReload(weaponRow.characterId, weaponRow.row.id); // #602
          common.ammo = this.firedRound(weaponRow.characterId, { ...weaponRow, ammo: effect });
        }
        if (!r.attack.hit) return { result: { ...common, hp_after: hpBefore, death_save_required: false } };

        if (dose && weaponRow) { // #611: used up by a hit, whatever it lands in
          this.inventoryService.useDose(weaponRow.characterId, req.drugId!);
          if (req.interpose || glass) common.dose_wasted = dose.name; // a person held in the way stops no Melee Attack
          else common.dosed = this.giveDrug(campaignId, state0, target, dose);
        }
        let hit: HitInput | null;
        if (glass || req.interpose || target.stasis) { // #525, #540, #593: neither the poison nor what the round does gets past the shield
          const dice = { rolls: effect.noDamage ? [] : rollDamage(dmg.count, dmg.sides, rng).rolls, sides: dmg.sides, times: common.autofire?.times, attackKind };
          return { result: { ...common, ...this.hitInTheWay(campaignId, state0, target, dice, effect, glass, rng), hp_after: hpBefore, death_save_required: false } };
        }
        this.touched(campaignId, targetId, attackKind); // before what is on the blade, which may put them to sleep again
        if (own?.noDamage && !own.check && effect.lowersSp === undefined && !dose) common.gm_effect = true;
        if (effect.noDamage) {
          // #552, #553 (Core PDF p.345, p.355, FAQ): the poison instead of the weapon's damage, and only for what is alive
          if (coat !== null) common.coated_with = coat;
          const poison = target.defense_spot !== null ? undefined : coat !== null ? this.inventoryService.poisonOf(coat) : effect.resist;
          if (poison) common.resist = this.resistCheck(campaignId, state0, target, poison, rng);
          else if (effect.resist && target.defense_spot !== null) common.no_effect = true;
          hit = common.resist ? this.failedHit(common.resist) : effect.lowersSp !== undefined ? CombatService.acid(effect.lowersSp, landing.location, attackKind) : null; // #603
        } else hit = { kind: 'attack', damage: { rolls: rollDamage(dmg.count, dmg.sides, rng).rolls, sides: dmg.sides, times: common.autofire?.times }, ...landing, attackKind, ...roundOf(effect), named };
        if (hit === null) return { result: { ...common, hp_after: hpBefore, death_save_required: false } };
        const applied = this.npcHit(target, hit, rng);
        const result: CombatResult = {
          ...common,
          damage: applied.damage,
          hp_after: applied.out.hpAfter,
          ...injuriesSaid(applied.out),
          ...(applied.out.aimedInjury ? { aimed_injury: { ...applied.out.aimedInjury } } : {}),
          ...endOf(target, applied.out.hpAfter),
          ...(hit.kind === 'attack' ? this.catchFire(campaignId, targetId, effect, applied.damage) : {}),
        };
        Object.assign(result, this.knockOut(campaignId, target, applied.out)); // #603
        if (silentKill(unseen, hpBefore, applied.out.hpAfter, weaponRow?.weapon.skill ?? skill0)) Object.assign(result, { death_save_required: false, death_save_failed: true });
        if (req.move?.id === 'flying_kick') { this.encounters.setProne(campaignId, targetId, true); result.prone = true; }
        if (drop && hit.kind === 'attack' && applied.damage.penetrating_damage > 0) result.dropped = drop();
        Object.assign(result, this.npcLosesParts(campaignId, state0, target, applied.out)); // #533: of what is still in hand
        return { result, update: applied.update };
      }, this.beforeUnit ? () => this.beforeUnit?.('npc') : undefined);
      const unit = () => this.db.getDatabase().transaction(() => {
        const done = rollUnit();
        if (shooter) done.shooter = this.shooterSuffers(campaignId, state0, attackerId, shooter, rng);
        req.commit?.(done);
        return done;
      })();
      if (!req.interpose && !shooter && req.drugId === undefined) return unit();
      // #611: what a dose did is told through the world-state. #526: the person in the way may be the player, and so may the shooter (#601), whose HP are in the world-state
      let inWay: CombatResult | undefined;
      await updateJson<WorldState>(wsPath, (state) => this.db.getDatabase().transaction(() => {
        state0 = state;
        inWay = unit();
        return this.validateAndWrite(state);
      })(), DEFAULT_WORLD_STATE, this.dataDir);
      return inWay!;
    }

    let result: CombatResult | undefined;
    const rollAtPlayer = (state: WorldState): WorldState => {
      this.beforeUnit?.('player');
      this.encounters.requireActive(campaignId, encounterId);
      const attacker = this.encounters.getCombatant(campaignId, encounterId, attackerId);
      const target = this.encounters.getCombatant(campaignId, encounterId, targetId);
      CombatService.liveOrThrow(attacker);
      CombatService.liveOrThrow(target);
      if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      const drop = this.checkAim(campaignId, target, req);
      const unseen = checkSurprise(state, target);
      this.checkInterpose(campaignId, state, target, req, inTheWay);
      glass = this.glassFor(campaignId, targetId, attackerId, req.noGlass);
      this.checkGrappled(campaignId, state, attacker, req);

      const hp = this.getCharacterHp(state);
      const side = npcAttacker(attacker);
      const named = this.strikeInjury(campaignId, state, attacker, target, req);
      const dmg = damageOf(side, state);
      this.checkLimits(campaignId, state, attacker, weapon0, req);
      takeAttack(weapon0);
      const r = roll(side, this.defenderOf(campaignId, state, target, steerer), unseen);
      const common = {
        attack: r.attack, defense: r.defense, attacker_id: r.attacker_id, target_id: r.target_id,
        target_kind: r.target_kind, hp_before: hp.current, ...(req.move ? { special_move: req.move.id } : {}), ...(range ? { range } : {}), ...(attackKind === 'thrown' ? { thrown: true as const } : {}),
        ...(unarmed ? { damage_dice: `${dmg.count}d${dmg.sides}` } : {}), ...burstOf(r.attack, weapon0), ...(unseen ? { unseen: true as const } : {}),
        ...(shooter ? { shooter: { injury: shooter.injury, open: true as const } } : {}), // #601: who shoots at the character is an NPC
      };
      if (!r.attack.hit) {
        // A miss changes nothing (updateJson rewrites the same content)
        result = { ...common, hp_after: hp.current, death_save_required: false };
        if (jamNpc(side, r.attack)) result.weapon_jammed = true;
        return state;
      }

      const effect = weaponEffect({}, weapon0?.own, weapon0?.keyed, req.filled); // #598, #603
      const rolls = effect.noDamage ? [] : rollDamage(dmg.count, dmg.sides, rng).rolls;
      if (glass || req.interpose || target.stasis) {
        result = {
          ...common, ...this.hitInTheWay(campaignId, state, target, { rolls, sides: dmg.sides, times: common.autofire?.times, attackKind }, effect, glass, rng),
          hp_after: hp.current, death_save_required: false,
        };
        if (jamNpc(side, r.attack)) result.weapon_jammed = true;
        return this.validateAndWrite(state);
      }
      this.touched(campaignId, targetId, attackKind);
      if (effect.noDamage) {
        result = {
          ...common, ...(effect.resist || effect.lowersSp !== undefined ? {} : { gm_effect: true as const }), hp_after: hp.current, death_save_required: false,
          ...this.landRound(campaignId, state, target, { rolls, sides: dmg.sides, location: landing.location, attackKind }, effect, rng), // #601
        };
        if (jamNpc(side, r.attack)) result.weapon_jammed = true;
        return this.validateAndWrite(state);
      }
      const applied = this.applyHitToPlayer(
        campaignId, state, { kind: 'attack', damage: { rolls, sides: dmg.sides, times: common.autofire?.times }, ...landing, attackKind, ...roundOf(effect), named }, rng,
      );
      result = {
        ...common,
        damage: applied.damage,
        hp_after: applied.outcome.hpAfter,
        ...injuriesSaid(applied.outcome),
        ...(applied.outcome.aimedInjury ? { aimed_injury: { ...applied.outcome.aimedInjury } } : {}),
        death_save_required: applied.outcome.hpAfter <= 0,
        ...this.catchFire(campaignId, targetId, effect, applied.damage),
      };
      Object.assign(result, this.knockOut(campaignId, target, applied.outcome)); // #603
      if (silentKill(unseen, hp.current, applied.outcome.hpAfter, skill0)) {
        Object.assign(result, { death_save_required: false, death_save_failed: true });
        this.rollDeathSave(campaignId, state, { forceFail: 'silent_kill' });
      }
      if (applied.stabilizationLost) result.stabilization_lost = true;
      if (req.move?.id === 'flying_kick') { this.encounters.setProne(campaignId, targetId, true); result.prone = true; }

      const next = this.validateAndWrite(state);
      if (drop && applied.damage.penetrating_damage > 0) result.dropped = drop();
      if (jamNpc(side, r.attack)) result.weapon_jammed = true;
      Object.assign(result, applied.finalize());
      return next;
    };
    await updateJson<WorldState>(
      wsPath,
      // One SQLite transaction too: a refusal takes back the attack it counted (#519)
      (state) => this.db.getDatabase().transaction(() => {
        const next = rollAtPlayer(state);
        req.commit?.(result!);
        return next;
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return result!;
  }

  /** #600 (Core PDF p.347): a Melee Attack that hits is an Action that touches, so it wakes who sleeps, also when armor stops it. */
  private touched(campaignId: string, id: string, kind: AttackKind): void {
    if (!usesRange(kind)) this.encounters.wakeSleeper(campaignId, id);
  }

  /** #599: the second chance of this shot, or a refusal when Luck was put aside for one there is not. Its Luck is taken only when it is rolled. */
  private secondRoll(campaignId: string, rule: SecondChance | undefined, points = 0): SecondRoll | undefined {
    if (!rule && points > 0) throw new ValidationError(LUCK_ERRORS.NO_SECOND);
    return rule && { ...rule, luck: () => spendLuck(this.db.getDatabase(), campaignId, points, 'attack') };
  }

  /** #599 (Core PDF p.346): Armor-Piercing is the standard round of grenades and rockets. Without its row the hit is an ordinary one. */
  private standardBlast(launcher: string): AmmoEffect {
    const type = /grenade/i.test(launcher) ? 'grenade' : 'rocket';
    const row = (this.gameDataService.getAll().ammunition as Ammunition[]).find((a) => (a as { source?: string }).source !== 'template' && /^armor[- ]piercing\b/i.test(a.name) && a.compatible_ammo_types?.includes(type));
    const ablate = row && readAmmoEffect(row.effect).ablate;
    return ablate === undefined ? {} : { ablate };
  }

  /** What a shot reports of its round, which is spent by now. */
  private firedRound(characterId: string, { row, round, ammo }: CheckedWeapon, thrown = false): NonNullable<CombatResult['ammo']> {
    const left = thrown ? undefined : this.inventoryService.roundsLeft(characterId, row);
    return { name: InventoryService.weaponName(ammoName(round!)), ...(ammo?.other ? { gm: true as const } : {}), ...(left === undefined ? {} : { left }) };
  }

  /**
   * One attack at everybody in an area (#271, #524, Core PDF p.175, FAQ p.2, p.5): a shotgun shell against its fixed DV, or a grenade or rocket
   * against the DV of the range table for the aimed-at square. One attack roll; when it
   * hits, whoever can dodge a shot rolls against that same roll (a tie is dodged), and one roll of the damage lands on the body of everybody else,
   * each with a Critical Injury of their own on two 6s. One Attack Action and one round, hit or miss. Never aimed. A blast that misses
   * goes off all the same, where the GM says: it waits for `placeBlast`.
   *
   * All of it is one `updateJson` updater and one SQLite transaction, and every refusal comes before the Action, the Luck and the first die.
   * RNG order: attacker, each dodger as listed, damage, then per target what `applyHit` rolls.
   */
  async areaAttack(campaignId: string, req: AreaAttackRequest, rng?: RngFn): Promise<AreaAttackResult | SuppressionResult> {
    await this.validateCampaign(campaignId);
    let result: AreaAttackResult | SuppressionResult | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        result = this.areaAttackUnit(campaignId, state, req, rng);
        return this.validateAndWrite(state);
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return result!;
  }

  private areaAttackUnit(campaignId: string, state: WorldState, req: AreaAttackRequest, rng?: RngFn): AreaAttackResult | SuppressionResult {
    const { encounterId, attackerId } = req;
    this.encounters.requireActive(campaignId, encounterId);
    const attacker = this.encounters.getCombatant(campaignId, encounterId, attackerId);
    CombatService.liveOrThrow(attacker);
    if (state.defenses?.some((d) => d.combatant?.id === attackerId && d.weapons !== undefined)) throw new ConflictError(ENCOUNTER_ERRORS.DEFENSE_ATTACKS);
    const { side, weapon, own, range } = this.areaAttacker(campaignId, state, attacker, req);
    if (req.mode === 'suppressive' && req.secondLuck) throw new ValidationError(LUCK_ERRORS.NO_SECOND);
    if (req.mode === 'suppressive') return this.suppress(campaignId, state, attacker, own, req, rng);
    const blast = req.mode === 'blast';
    if (blast && this.encounters.waitingBlast(campaignId)) throw new ConflictError(FIRE_ERRORS.BLAST_WAITS);
    const attackKind = req.attackKind ?? 'ranged';
    const dice = blast ? weaponDice(weapon) : SHELL.dice;
    // #598; #599: a grenade or rocket nobody has a row for is the standard one, unless an exotic weapon's text may say otherwise
    const effect = weaponEffect(own?.ammo ?? (blast && (!weapon.own || weapon.own.read) ? this.standardBlast(attackKind === 'thrown' ? 'grenade' : range!.weapon) : {}), weapon.own, weapon.keyed);
    const second = this.secondRoll(campaignId, blast && attacker.kind === 'player' ? effect.second : undefined, req.secondLuck);
    const unseen = this.encounters.unseen(campaignId); // #528
    const targets = this.withoutHeld(campaignId, state, this.inArea(campaignId, state, encounterId, req.targets, { kind: attackKind, attackerId }, unseen), blast);

    this.encounters.takeAttack(campaignId, encounterId, attackerId, { rof: attackRof(attackKind, weapon.rof), aimed: false, ...(blast ? {} : { at: req.targets.map((t) => t.id) }) });
    const luck = spendLuck(this.db.getDatabase(), campaignId, req.luck ?? 0, 'attack', req.secondLuck);
    const { attack, fumble } = this.rollAttack(campaignId, side, CombatService.square(attacker), { attackKind, location: 'body', dodge: false, dv: range?.dv ?? SHELL.dv, modifiers: [...(req.modifiers ?? []), ...luck], at: req.targets.map((t) => t.id), second }, rng);
    const result: AreaAttackResult = { area: req.mode, attacker_id: attackerId, attack, targets: [], ...(range ? { range } : {}), ...(attackKind === 'thrown' ? { thrown: true as const } : {}) };
    const charge = own && this.spendCharge(own, 1); // #603
    if (charge) result.ammo = charge;
    if (weapon.quality === 'poor' && fumble && (own || attacker.kind === 'npc')) { // a weapon without a row has no jam to keep
      if (own) result.jammed_inventory_id = this.inventoryService.markJammed(own.characterId, own.row);
      else this.encounters.markNpcJammed(campaignId, encounterId, attackerId, 'ranged');
      attack.weapon_jammed = result.weapon_jammed = true;
    }
    if (own?.round) {
      this.inventoryService.useRound(own.characterId, own.round);
      this.inventoryService.dropReload(own.characterId, own.row.id); // #602
      result.ammo = this.firedRound(own.characterId, { ...own, ammo: effect }, attackKind === 'thrown');
    }
    const lands: Blast = { total: attack.rollResult, dv: attack.dv, attackKind, dice, effect };
    if (weapon.own?.noDamage && !weapon.own.check && (attack.hit || blast)) result.gm_effect = true;
    const { shooter } = weapon.own ?? {};
    // After everybody else, as with a single shot
    const done = (all: AreaAttackResult): AreaAttackResult => (shooter ? { ...all, shooter: this.shooterSuffers(campaignId, state, attackerId, shooter, rng) } : all);
    if (attack.hit) return done({ ...result, ...this.landArea(campaignId, state, req.mode, targets, lands, rng) });
    if (!blast) return done(result);
    const generic = attackKind === 'thrown' ? 'Grenade' : range!.weapon;
    const name = own ? own.row.item_name : req.weaponName ?? generic;
    return done({ ...result, waiting: this.keepBlast(campaignId, { ...lands, attacker_id: attackerId, attacker: attacker.name, weapon: InventoryService.weaponName(name) || generic, ...(result.ammo ? { ammo: result.ammo.name } : {}), ...(unseen.length > 0 ? { unseen: [...unseen] } : {}) }) });
  }

  /** Who is in the area: there, standing, with HP to lose, and quick enough when they mean to dodge; else the whole attack is refused. */
  private inArea(campaignId: string, state: WorldState, encounterId: string, targets: readonly AreaTarget[], attack: InTheWay, unseen: readonly string[]): InArea[] {
    const all = this.encounters.getActive(campaignId)?.combatants ?? [];
    const steerers = new Map(targets.map(({ id }) => {
      const found = this.steerer(campaignId, state, this.encounters.getCombatant(campaignId, encounterId, id), attack.attackerId, all);
      return [id, found && !unseen.includes(found.driver.id) ? found : null] as const; // `unseen` of a blast that missed is from when it was fired
    }));
    // #595: one dodge moves the bike with everybody on it, whatever else they would have done
    const swerving = new Set(targets.flatMap(({ id, dodge }) => (dodge ? [steerers.get(id)?.bike] : [])));
    return targets.map((asked) => {
      const steerer = steerers.get(asked.id) ?? null;
      const target: AreaTarget = steerer && swerving.has(steerer.bike) ? { id: asked.id, dodge: true, ...(asked.no_glass ? { no_glass: true } : {}) } : asked; // an open window is the table's word, no defense
      const { id, dodge, cover_hp, interpose, no_glass } = target;
      const view = this.encounters.getCombatant(campaignId, encounterId, id);
      CombatService.liveOrThrow(view);
      if (view.kind === 'player' && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      if (view.kind === 'npc' && view.hp === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
      const defender = this.defenderOf(campaignId, state, view, steerer);
      CombatService.checkUnseen(unseen, id, { dodge: dodge && steerer === null, interpose });
      if (dodge && steerer === null && !this.dodgesAlone(campaignId, state, view)) throw new ConflictError(isHumanShield(view) ? GRAPPLE_ERRORS.NO_DODGE : ENCOUNTER_ERRORS.DEFENDER_CANNOT_DODGE);
      this.checkInterpose(campaignId, state, view, target, attack);
      const evades = dodge ? defensePlan(defender, { aimed: false, attackKind: attack.kind }, buildAppliedModifiers) : undefined;
      if (evades === null) throw CombatService.noRoll('stat_missing');
      const glass = this.glassFor(campaignId, id, attack.attackerId, no_glass);
      return { view, ...(steerer ? { bike: steerer.bike } : {}), defender, evades: evades ?? null, cover: cover_hp, interpose, glass: cover_hp === undefined ? glass : null }; // #593: what the GM says they are behind takes its place
    });
  }

  /**
   * What an area attack does to everybody in it (Core PDF p.175): each dodge against the one attack roll (a tie dodges a
   * shell; a blast has to be beaten, p.175), one roll of the damage, then each on
   * their own. Cover holds unless the damage would destroy it, and against a blast a shield is no more than cover (#525). Synchronous, inside
   * the attack unit.
   */
  private landArea(campaignId: string, state: WorldState, mode: AreaMode, targets: readonly InArea[], { total, attackKind, dice, effect }: Blast, rng?: RngFn): Pick<AreaAttackResult, 'damage_rolls' | 'targets'> {
    const rolled = new Map<string, DefenseResolution | undefined>(); // #595: one die for a bike, rolled or not
    const dodges = targets.map(({ bike, defender, evades }) => {
      if (bike !== undefined && rolled.has(bike)) return rolled.get(bike);
      const defense = evades === null ? CombatService.noDefense(defender, rng) : CombatService.rollDefense(defender, 'dodge', evades, rng);
      if (bike !== undefined) rolled.set(bike, defense);
      return defense;
    });
    const { sides } = dice;
    const rolls = effect.noDamage || targets.length === 0 ? [] : rollDamage(dice.count, sides, rng).rolls;
    const damage = sum(rolls);
    return { ...(rolls.length > 0 ? { damage_rolls: rolls } : {}), targets: targets.map(({ view, cover: coverHp, interpose, glass }, i): AreaTargetResult => {
      const defense = dodges[i];
      const hp = view.kind === 'player' ? this.getCharacterHp(state).current : view.hp!.current;
      const who: AreaTargetResult = { target_id: view.id, target_kind: view.kind, name: view.name, hp_before: hp, hp_after: hp, death_save_required: false, ...(view.vehicle ? { vehicle: { destroyed: hp === 0 } } : {}), ...(defense ? { defense } : {}) };
      if (defense && (mode === 'blast' ? defense.total! > total : defense.total! >= total)) return { ...who, dodged: true };
      const inside = view.stasis !== null; // #540
      if ((coverHp !== undefined || ((glass || interpose || inside) && mode === 'blast')) && effect.noDamage) return { ...who, open: true };
      if (glass && this.encounters.hasGlass(campaignId, glass.vehicle_id)) { // #593: cover like any other, so only a blast that breaks it goes on
        who.window = this.encounters.hitWindow(campaignId, glass, damage);
        if (mode !== 'blast' || who.window.hp_after > 0) return who;
      }
      if (interpose && mode === 'blast' && this.shieldOf(campaignId, state, view)?.kind === 'human') return { ...who, open: true }; // #526
      const cover = coverHp === undefined ? {} : { cover: { hp: coverHp, left: coverLeft(coverHp, damage) } };
      if (cover.cover && cover.cover.left > 0) return { ...who, ...cover };
      const shield = interpose || inside ? this.hitInTheWay(campaignId, state, view, { rolls, sides, attackKind }, effect, null, rng) : {};
      if (shield.human_shield || (shield.shield && (mode !== 'blast' || !shield.shield.destroyed))) return { ...who, ...cover, ...shield };
      return { ...who, ...cover, ...shield, ...this.landRound(campaignId, state, view, { rolls, sides, location: 'body', attackKind }, effect, rng) };
    }) };
  }

  /** #524: the blast that missed goes off where the GM says, at whoever is there. It was rolled and paid for with the attack, so whoever made it is not looked at again. */
  async placeBlast(campaignId: string, blastId: string, targets: readonly AreaTarget[], rng?: RngFn): Promise<AreaAttackResult> {
    await this.validateCampaign(campaignId);
    let result: AreaAttackResult | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        this.encounters.assertNoReaction(campaignId); // #787
        const encounter = this.encounters.getActive(campaignId);
        const blast = this.encounters.waitingBlast(campaignId);
        if (!encounter || blast?.id !== blastId) throw new ConflictError(FIRE_ERRORS.BLAST_GONE);
        const there = this.inArea(campaignId, state, encounter.id, targets, { kind: blast.attackKind, attackerId: blast.attacker_id }, blast.unseen ?? []);
        this.encounters.setWaitingBlast(campaignId, null);
        result = { area: 'blast', placed: true, attacker_id: blast.attacker_id, attack: { hit: false, rollResult: blast.total, dv: blast.dv, critical: false }, ...this.landArea(campaignId, state, 'blast', there, blast, rng) };
        return this.validateAndWrite(state);
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return result!;
  }

  /**
   * Suppressive Fire (#523, Core PDF p.175): an Action and ten rounds. One roll of REF + Autofire against WILL + Concentration of everybody
   * who is on foot, near enough, in sight and out of cover, as the caller says; who loses has to get to cover (a tie is held out). It is
   * no attack: no DV, no damage, nothing for an Excellent weapon and no jam. A target whose WILL nobody knows is the GM's to settle (#252).
   * RNG order: shooter, then the targets as listed.
   */
  private suppress(campaignId: string, state: WorldState, attacker: CombatantView, own: (CheckedWeapon & { characterId: string }) | undefined, req: AreaAttackRequest, rng?: RngFn): SuppressionResult {
    const hurtHand = own ? own.weapon.hurtHand : this.typedHurtHand(campaignId, state, attacker, req);
    const shooter = this.ownPool(campaignId, state, attacker, { stat: 'REF', skill: AUTOFIRE_SKILL }, req.modifiers, req.targets.map((t) => t.id), hurtHand ? ['hand'] : []);
    if (shooter === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    const targets = req.targets.map(({ id, dodge, interpose, no_glass }) => {
      if (dodge || interpose) throw new ValidationError(FIRE_ERRORS.NO_DODGE);
      const view = this.encounters.getCombatant(campaignId, req.encounterId, id);
      CombatService.liveOrThrow(view);
      if (view.defense_spot !== null) throw new ConflictError(FIRE_ERRORS.NOT_ON_FOOT);
      if (view.unconscious) throw new ConflictError(FIRE_ERRORS.UNCONSCIOUS); // #526
      if (view.kind === 'player' && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      if (this.canInterpose(campaignId, state, view)) throw new ConflictError(SHIELD_ERRORS.BEHIND);
      if (this.glassFor(campaignId, id, req.attackerId, no_glass)) throw new ConflictError(VEHICLE_TARGET_ERRORS.BEHIND); // #593
      return { view, pool: this.ownPool(campaignId, state, view, { stat: 'WILL', skill: SUPPRESSION.skill }) };
    });

    this.encounters.takeAttack(campaignId, req.encounterId, req.attackerId, { rof: 1, aimed: false, at: req.targets.map((t) => t.id) });
    const luck = spendLuck(this.db.getDatabase(), campaignId, req.luck ?? 0, 'skill_check');
    const suppression = CombatService.rollOwn({ ...shooter, terms: [...shooter.terms, ...luck] }, rng);
    const result: SuppressionResult = { suppression, attacker_id: req.attackerId, targets: [] };
    const charge = own && this.spendCharge(own, BURST_ROUNDS); // #603
    if (charge) result.ammo = charge;
    if (own?.round) {
      this.inventoryService.useRounds(own.characterId, own.row, BURST_ROUNDS);
      this.inventoryService.dropReload(own.characterId, own.row.id); // #602
      result.ammo = this.firedRound(own.characterId, { ...own, ammo: {} }); // nobody is hit, so what the round does is no matter
    }
    result.targets = targets.map(({ view, pool }) => {
      const roll = pool === null ? undefined : asOpponent(view.id, () => CombatService.rollOwn(pool, rng));
      const lost = roll !== undefined && playerWinsOpposed('attacker', suppression.total, roll.total);
      if (lost) this.encounters.setCover(campaignId, view.id, true);
      return { target_id: view.id, name: view.name, must_take_cover: lost, ...(roll ? { roll } : { open: true as const }) };
    });
    return result;
  }

  /**
   * Who makes an area attack, and with what: the player's own weapon row, a weapon of the catalog by its name, or for a blast typed dice of a
   * type in the range table. A grenade nobody owns a row of has the dice of the catalog's launcher (#497).
   */
  private areaAttacker(campaignId: string, state: WorldState, view: CombatantView, req: AreaAttackRequest): { side: AttackerSide; weapon: AttackWeapon; own?: CheckedWeapon & { characterId: string }; range?: NonNullable<CombatResult['range']> } {
    const player = view.kind === 'player';
    const blast = req.mode === 'blast';
    const attackKind = req.attackKind ?? 'ranged';
    if ((req.luck || req.secondLuck) && !player) throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
    if (player && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    const npcWeapon = attackKind === 'thrown' || req.weaponInventoryId !== undefined ? null : CombatService.npcWeapon(view, attackKind); // refuses one that is jammed or on the ground; a grenade is neither of its weapons
    const { weaponInventoryId, weaponDamage, weaponSkill } = req;
    const asked: WeaponRequest = { weaponInventoryId, attackKind, location: 'body', fireMode: req.mode, ...(blast ? { weaponDamage, weaponSkill } : {}) };
    const characterId = player ? this.campaignManager.getCampaignCharacterId(campaignId) : null;
    if (characterId !== null && weaponInventoryId === undefined) throw new ValidationError(WEAPON_ERRORS.REQUIRED);
    const own = weaponInventoryId === undefined ? undefined : this.namedRow(campaignId, state, view, asked);
    const { weapon, rangeNames } = own ?? this.areaWeapon(req, asked);
    if (!own) this.checkGrappled(campaignId, state, view, req);
    this.checkLimits(campaignId, state, view, weapon, asked);
    if (attackKind === 'ranged' && !(RANGED_WEAPON_SKILLS as readonly string[]).includes(weapon.skill ?? '')) throw new ValidationError(RANGED_SKILL_ERROR);
    const range = blast ? this.rangeOf({ attackKind, fireMode: req.mode, weaponType: req.weaponType, distance: req.distance }, rangeNames) : undefined;
    const statName = attackStatName(attackKind);
    const fitted = { kind: attackKind, aimed: false, distance: req.distance, mode: blast ? 'single' : req.mode === 'shell' ? 'shell' : 'suppressive' } as const;
    if (!player) {
      const side = npcAttackerSide(view, attackKind, attackSkillLevel(attackKind, weapon.skill, skillLookupFromMap(view.skills)), own ? weapon.quality : npcWeapon?.quality);
      if (side === null) throw CombatService.noRoll('stat_missing');
      if (own) return { weapon, own, range, side: { ...side, attackGear: attackBonusTerms(own.bonuses, fitted) } }; // #594
      return { weapon: { ...weapon, quality: npcWeapon?.quality ?? 'standard' }, range, side: { ...side, hurtHand: this.typedHurtHand(campaignId, state, view, req) } };
    }
    const { ref, dex, skills, wound, armorPenalty, chips, painless, grappled, injuries } = this.characterSide(campaignId, state, view);
    const skill = attackSkillLevel(attackKind, weapon.skill, skills);
    return { weapon, own, range, side: {
      view, quality: weapon.quality, stat: CombatService.statOrThrow(statName === 'REF' ? ref : dex), skill, wound, armorPenalty, chip: attackChipTerm(chips ?? [], attackKind, weapon.skill, skill), painless, grappled, injuries,
      hurtHand: own ? weapon.hurtHand : this.typedHurtHand(campaignId, state, view, req),
      attackGear: this.gearTerms(campaignId, own?.bonuses, fitted), role: this.roleTerm(campaignId, 'precision'),
    } };
  }

  private areaWeapon(req: AreaAttackRequest, asked: WeaponRequest): { weapon: AttackWeapon; rangeNames: string[] } {
    if (req.attackKind === 'thrown') {
      if (req.weaponName !== undefined) throw new ValidationError(FIRE_ERRORS.NO_BLAST);
      const facts = this.inventoryService.grenadeFacts();
      if (facts.damage_missing) throw new ConflictError(WEAPON_ERRORS.NO_DAMAGE);
      return { weapon: mergeWeaponFacts(facts, asked), rangeNames: [] };
    }
    if (req.weaponName !== undefined) return this.namedCatalogWeapon(req.weaponName, asked);
    if (req.mode !== 'blast' || req.weaponDamage === undefined) throw new ValidationError(FIRE_ERRORS.WEAPON);
    return { weapon: mergeWeaponFacts({ quality: 'standard' }, asked), rangeNames: [] };
  }

  /**
   * `POST /api/game/damage` (#472). With `location` the amount is a Melee or Ranged Attack hit (`attackKind`, default
   * ranged): location SP, ablation, head x2, the Mortally Wounded injury. Without one it is direct damage (HP only).
   * `amount` is an integer 0-1000 (`applyHit` refuses anything else before any write). `rng` is for tests only.
   * `interposeShield` sends the whole amount to the equipped shield instead (#286; reports `location ?? 'body'`).
   */
  async applyDamage(
    campaignId: string,
    amount: number,
    location?: 'head' | 'body',
    opts: { interposeShield?: boolean; attackKind?: AttackKind; /** From a block in a chat message. */ byGm?: boolean } = {},
    rng?: RngFn,
  ): Promise<CombatResult> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    // #787: the app itself rolls the attack of the enemy whose Turn it is: the GM's hit would count twice. Asked right before the write.
    const refuse = () => {
      if (opts.byGm && ['attack', 'grab'].includes(this.encounters.enemyTurn(campaignId)?.intent.act ?? '')) throw new ConflictError(DAMAGE_ROUTE_ERRORS.ENEMY_TURN);
    };

    if (opts.interposeShield === true) {
      // Core Rulebook p.723: the shield takes the entire attack to its HP; the character takes none.
      // World state is only read, never written, so no lock is needed; the shield read and write
      // happen in one SQLite transaction inside damageEquippedShield. `location` is ignored.
      const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);
      if (!state.character) throw new ValidationError(DAMAGE_ROUTE_ERRORS.NO_CHARACTER);
      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      const me = this.playerRow(campaignId);
      if (me?.shield?.kind === 'human') throw new ValidationError(DAMAGE_ROUTE_ERRORS.HUMAN_SHIELD); // #526
      const body = me?.shield?.kind === 'corpse' ? me.id : null;
      if ((body === null && !characterId) || me?.unconscious) throw new ValidationError(DAMAGE_ROUTE_ERRORS.NO_SHIELD);
      // #525: without an arm to hold it, a shield is in nobody's way
      if (body === null && this.inventoryService.shieldInHand(characterId!, this.getInjuries(state))?.in_hand === false) throw new ValidationError(DAMAGE_ROUTE_ERRORS.NO_SHIELD);
      const dmg = Math.max(0, Math.floor(safeNumber(amount)));
      refuse();
      const shield = body !== null ? this.encounters.damageShield(campaignId, body, dmg) : this.inventoryService.damageEquippedShield(characterId!, dmg);
      const hpNow = this.getCharacterHp(state).current;
      return {
        attack: { hit: true, rollResult: 0, dv: 0, critical: false },
        damage: {
          raw_damage: dmg,
          armor_sp: 0,
          sp_after_ablation: 0,
          penetrating_damage: 0,
          location: location ?? 'body',
        },
        hp_before: hpNow,
        hp_after: hpNow,
        death_save_required: false,
        shield,
      };
    }

    const hit = manualHit(amount, location, opts.attackKind);
    let result: CombatResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => this.db.getDatabase().transaction(() => {
        refuse();
        const hpBefore = this.getCharacterHp(state).current;
        const device = this.manualDeviceHit(campaignId, state, this.playerRow(campaignId) ?? null, hit); // #540
        if (device) {
          result = { ...device, hp_before: hpBefore, hp_after: hpBefore };
          return this.validateAndWrite(state);
        }
        const applied = this.applyHitToPlayer(campaignId, state, hit, rng);
        result = {
          attack: { hit: true, rollResult: 0, dv: 0, critical: false },
          damage: applied.damage,
          hp_before: hpBefore,
          hp_after: applied.outcome.hpAfter,
          ...injuriesSaid(applied.outcome),
          death_save_required: applied.outcome.hpAfter <= 0 && deathOf(state.character) === null,
        };
        if (applied.stabilizationLost) result.stabilization_lost = true;

        const next = this.validateAndWrite(state);
        Object.assign(result, applied.finalize());
        return next;
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  /**
   * One hit on an NPC row (#655: the one place, for attacks and GM-entered damage): the shared `applyHit` over the row's
   * armor, plus the columns to write. Writes nothing. A row with unreadable HP -> 409 (never a default, #252).
   */
  private npcHit(target: CombatantView, hit: HitInput, rng?: RngFn): { out: HitOutcome; damage: DamageBreakdown; update: NpcHitUpdate } {
    if (target.hp === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    const out = this.applyHit(
      {
        hp: target.hp, sources: npcArmorSources(target.armor), injuries: target.critical_injuries,
        deathSavePenalty: target.death_save_penalty, id: target.id, ...(target.vehicle ? { vehicle: true as const } : {}),
      },
      hit,
      rng,
    );
    const armor = { head: { ...target.armor.head }, body: { ...target.armor.body } };
    const ablates = out.ablate && hit.kind === 'attack';
    if (ablates) armor[hit.location].current = out.damage.sp_after_ablation;
    return {
      out,
      damage: {
        ...out.damage,
        armor_source: null,
        ablated: ablates
          ? [{ inventory_id: null, name: 'Armor', sp_before: out.damage.armor_sp, sp_after: out.damage.sp_after_ablation }]
          : [],
      },
      update: {
        hp_current: out.hpAfter,
        armor,
        critical_injuries: withInjuries(target.critical_injuries, newInjuries(out)),
        death_save_penalty: out.deathSavePenaltyAfter,
        damaged: out.damaged,
      },
    };
  }

  /**
   * GM-entered damage on an NPC of the active encounter (#655), with the `applyDamage` rules: a location makes it an
   * attack hit (SP, ablation, head x2, `attackKind`), none makes it direct damage. One transaction; never sets
   * `defeated`, and a defeated row can still be damaged (`/attack` refuses one). Player row -> 409 PLAYER_LOCKED.
   */
  async applyNpcDamage(
    campaignId: string, combatantId: string, amount: number, location?: 'head' | 'body' | 'weak_point', attackKind?: AttackKind, rng?: RngFn,
  ): Promise<CombatResult> {
    await this.validateCampaign(campaignId);
    const state = await this.worldState(campaignId);
    return this.encounters.withActiveNpc<CombatResult>(campaignId, combatantId, (target) => {
      const wrong = areaProblem(location ?? 'body', target);
      if (wrong) throw new ConflictError(wrong); // #590
      const hit = manualHit(amount, location, attackKind);
      const device = this.manualDeviceHit(campaignId, state, target, hit); // #540
      if (device) return { result: { ...device, target_id: target.id, target_kind: 'npc' as const, hp_before: target.hp?.current ?? 0, hp_after: target.hp?.current ?? 0 } };
      const { out, damage, update } = this.npcHit(target, hit, rng);
      const result: CombatResult = {
        attack: { hit: true, rollResult: 0, dv: 0, critical: false },
        target_id: target.id,
        target_kind: 'npc',
        damage,
        hp_before: target.hp?.current ?? 0,
        hp_after: out.hpAfter,
        ...injuriesSaid(out),
        ...this.npcLosesParts(campaignId, state, target, out),
        ...endOf(target, out.hpAfter),
      };
      return { result, update };
    });
  }

  /** #585: money of a character for a service without an inventory of its own; throws when there is too little. Returns the new balance. */
  adjustMoney(characterId: string, amount: number, description: string, type: 'purchase' | 'adjustment'): number {
    return this.inventoryService.adjustBalance(characterId, amount, description, type);
  }

  /** #579: damage in the NET to an NPC of the active encounter (`direct`: a burning cyberdeck), inside the caller's transaction. Returns the HP left. */
  netHitNpc(campaignId: string, combatantId: string, amount: number, kind: 'brain' | 'direct'): number {
    return this.encounters.withActiveNpc(campaignId, combatantId, (target) => {
      const { out, update } = this.npcHit(target, { kind, damage: { amount } });
      return { result: out.hpAfter, update };
    });
  }

  async heal(campaignId: string, amount: number): Promise<HealResult> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let result: HealResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => this.db.getDatabase().transaction(() => {
        if (!state.character) throw new ValidationError('No character in campaign');

        const hp = this.getCharacterHp(state);
        const hpBefore = hp.current;
        this.assertAlive(state); // #531
        const newHp = safeNumber(Math.min(hp.max, hpBefore + amount));

        if (!state.character.hp) state.character.hp = { current: 40, max: 40 };
        state.character.hp.current = newHp;
        healCarried(state.character.hp, hpBefore + amount - newHp); // #487
        this.settleDying(campaignId, state);

        result = {
          hp_before: hpBefore,
          hp_after: newHp,
          amount_healed: safeNumber(newHp - hpBefore),
        };

        return this.validateAndWrite(state);
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  /**
   * The injury somebody treats, the skills and DVs that do it, and what to do when it works: `finish` marks it, `fit` (#316) then
   * pays for the part and puts it in place. Refuses before anything changes. `lasting`: the injury is gone for good.
   */
  private injuryCare(
    campaignId: string, state: WorldState,
    { injuryName, bodyPart, side, kind, cybertech, replacement: wanted }: { injuryName: string; bodyPart: 'head' | 'body'; side?: InjurySide; kind: TreatmentKind; cybertech?: boolean; replacement?: unknown },
  ): { injury: ActiveCriticalInjury; options: TreatmentOption[]; cyber: InjuredCyberware; lasting: boolean; fit: (() => unknown) | null; finish: () => void } {
    // #521: two Broken Legs are two records: a Quick Fix goes to the one that has none yet
    const open = this.getInjuries(state).filter((i) => i.name === injuryName && i.body_part === bodyPart && !i.treated && !i.until && (side === undefined || injurySide(i) === side));
    const injury = (kind === 'quick_fix' ? open.find((i) => !i.quick_fixed) : undefined) ?? open[0];
    if (!injury) throw new NotFoundError('Injury');

    const row = this.catalogInjury(bodyPart, injuryName);
    const quickFixText = typeof injury.quick_fix === 'string' ? injury.quick_fix : row?.quick_fix;
    const treatmentText = typeof injury.treatment === 'string' ? injury.treatment : row?.treatment;

    const options = parseTreatmentOptions(kind === 'quick_fix' ? quickFixText : treatmentText);
    if (options === 'N/A') throw new ValidationError('No Quick Fix/Treatment for this injury');
    if (options === 'permanent') {
      if (kind === 'treatment') throw new ValidationError('A Quick Fix heals this injury permanently');
      throw new ValidationError('Treatment text not machine-readable');
    }
    if (options === null) throw new ValidationError('Treatment text not machine-readable');
    if (kind === 'quick_fix' && injury.quick_fixed) throw new ValidationError('Injury already has a Quick Fix');

    // #316: a Treatment of a lost part replaces it. An injured cyberware part is not lost flesh (#534).
    const cyber = this.injuredCyberware(campaignId)(injury);
    const lost = kind === 'treatment' && cybertech !== true && cyber !== 'cyber' ? lostPartFoundation(injury.name) : undefined;
    if (wanted !== undefined && lost === undefined) throw new ValidationError(REPLACEMENT_ERRORS.NOT_LOST);
    // #533: it goes where the part was lost, when somebody noted that
    const place = lost !== undefined && lostPartHasSide(lost) ? injurySide(injury) : undefined;
    const asked = asObject(wanted === undefined ? { part: 'cloned' } : wanted);
    if (place && ownValue(asked, 'side') !== undefined && ownValue(asked, 'side') !== place) throw new ValidationError(REPLACEMENT_ERRORS.OTHER_SIDE);
    const replacement = lost === undefined ? undefined : readReplacement(asked && place ? { ...asked, side: place } : asked, injury.name);
    if (typeof replacement === 'string') throw new ValidationError(replacement);
    let fitPart: (() => unknown) | null = null;
    if (lost !== undefined && replacement && (replacement.part === 'medical_grade' || replacement.bought)) {
      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      if (!characterId) throw new ConflictError(REPLACEMENT_ERRORS.NO_CHARACTER);
      if (state.netrun_state?.active) throw new ConflictError(DECK_ERRORS.SURGERY_IN_RUN);
      fitPart = this.inventoryService.prepareReplacementPart(
        characterId, replacement.part === 'medical_grade' ? lost : null, replacement.side ?? null, replacement.bought);
    }
    const lasting = kind === 'treatment' || parseTreatmentOptions(treatmentText) === 'permanent';
    const finish = (): void => {
      if (!lasting) { injury.quick_fixed = true; return; }
      injury.treated = true;
      delete injury.quick_fixed;
      if (!replacement) return;
      injury.replaced_by = replacement.part;
      if (replacement.side) injury.side = replacement.side;
    };
    return { injury, options, cyber, lasting, fit: fitPart, finish };
  }

  /** #534: whether that body part of the character is cyberware; nobody knows without a character row. */
  private injuredCyberware(campaignId: string): (injury: ActiveCriticalInjury) => InjuredCyberware {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const installed = characterId ? this.inventoryService.installedCyberware(characterId) : [];
    return (injury) => injuredCyberware(injury, installed);
  }

  /** The injuries as the client reads them; `cyber` is worked out here and never stored. */
  private withCyber(campaignId: string, injuries: ActiveCriticalInjury[]): (ActiveCriticalInjury & { cyber?: InjuredCyberware })[] {
    const cyberOf = this.injuredCyberware(campaignId);
    return injuries.map((i) => { const cyber = cyberOf(i); return cyber ? { ...i, cyber } : i; });
  }

  /** #534: an NPC of the campaign who helps; not one who is in the fight. */
  private helperRecord(campaignId: string, id: string): { id: string; name: string } & TreaterRecord {
    const npc = this.db.getDatabase().prepare('SELECT id, name, stats, skills, role, role_ability_rank FROM npcs WHERE id = ? AND campaign_id = ?')
      .get(id, campaignId) as ({ id: string; name: string; stats: string | null; skills: string | null } & NpcRole) | undefined;
    if (!npc) throw new NotFoundError('Treater');
    if (isInFight(npc, this.encounters.getActive(campaignId)?.combatants ?? [])) throw new ConflictError(CARE_ERRORS.IN_FIGHT);
    return { ...npc, stats: parseJsonObject(npc.stats), skills: parseJsonObject(npc.skills) };
  }

  /** #634: somebody from a stat block joins the fight, or an NPC of the campaign who was made from one. Synchronous; `unread` is what the block says and the board cannot hold. */
  addFromBlock(campaignId: string, who: BlockRequest, rng?: RngFn): { combatant: CombatantView; unread: string[] } {
    const rows = this.encounters.getActive(campaignId)?.combatants ?? [];
    const catalog = blockCatalog(this.gameDataService);
    let made: Pick<NpcTemplate, 'row' | 'weapons' | 'unread'>;
    if ('npc_id' in who) {
      const npc = this.db.getDatabase().prepare('SELECT id, name, stats, skills, stat_block FROM npcs WHERE id = ? AND campaign_id = ?')
        .get(who.npc_id, campaignId) as { id: string; name: string; stats: string | null; skills: string | null; stat_block: string | null } | undefined;
      if (!npc) throw new NotFoundError('NPC');
      const own = fromRecord({ name: npc.name, stats: parseJsonObject(npc.stats), skills: parseJsonObject(npc.skills), stat_block: npc.stat_block }, catalog);
      if (!own) throw new ConflictError(STAT_BLOCK_ERRORS.NO_BLOCK);
      if (isInFight(npc, rows.filter((c) => !c.defeated))) throw new ConflictError(STAT_BLOCK_ERRORS.IN_FIGHT);
      made = { ...own, row: { ...own.row, npc_id: npc.id } };
    } else {
      const block = templateNamed(npcTemplates(catalog), who.block);
      if (!block) throw new ConflictError(STAT_BLOCK_ERRORS.UNKNOWN);
      made = { ...block, row: { ...block.row, name: who.name ?? freeName(block.name, rows.map((c) => c.name)) } };
    }
    return { combatant: this.encounters.addNpc(campaignId, made.row, rng, undefined, made.weapons), unread: made.unread };
  }

  /**
   * #635: the groups of an encounter entry come into the running fight, all of them or nobody. Synchronous; inside `withTurn`, like every write
   * that can move the Turn. The entries are data of a sourcebook, so their numbers are checked before anything is built.
   */
  addGroups(campaignId: string, specs: readonly GroupSpec[], rng?: RngFn): { groups: (StoredGroup & { combatants: CombatantView[] })[] } {
    const fight = this.encounters.getActive(campaignId);
    if (!fight) throw new NotFoundError('Encounter');
    const max = COMBATANT_LIMITS.combatants;
    const sizes = specs.map((s) => groupSize(s.size));
    if (specs.length < 1 || specs.length > GROUP_LIMITS.groups || specs.some((s) => (s.changes?.length ?? 0) > GROUP_LIMITS.changes)
      || !sizes.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= max)) throw new ValidationError(STAT_BLOCK_ERRORS.INVALID);
    if (fight.combatants.length + sizes.reduce((a, b) => a + b, 0) > max) throw new ConflictError(ENCOUNTER_ERRORS.ENCOUNTER_FULL);
    const catalog = blockCatalog(this.gameDataService);
    const built = specs.map((s) => {
      const group = buildGroup(s, catalog);
      if (!group) throw new ConflictError(STAT_BLOCK_ERRORS.UNKNOWN);
      return group;
    });
    const taken = fight.combatants.map((c) => c.name);
    return this.db.getDatabase().transaction(() => {
      const groups = built.map(({ template, size, name, block, changes, left_to_gm }) => {
        const combatants = Array.from({ length: size }, () => {
          const own = freeName(name, taken);
          taken.push(own);
          return this.encounters.addNpc(campaignId, { ...template.row, name: own }, rng, undefined, template.weapons);
        });
        return { name, block, changes, left_to_gm, members: combatants.map((c) => c.id), combatants };
      });
      this.encounters.rememberGroups(campaignId, groups);
      return { groups };
    })();
  }

  /** #640: the Round of the Corporate police is on, and they are not here yet. */
  policeDue(campaignId: string): boolean {
    const call = this.encounters.corpPolice(campaignId);
    return policeDue(call, call && this.encounters.getActive(campaignId)!.round);
  }

  /**
   * #640: they come, by their entry in the table of the hour. Whoever cannot be put on the board is named, and no Turn stops because of it; in a
   * full tracker they wait for room. Synchronous, a step of the queue (`turnStep`).
   */
  policeArrive(campaignId: string, rng?: RngFn): void {
    const [call, fight] = [this.encounters.corpPolice(campaignId), this.encounters.getActive(campaignId)];
    if (!call || !fight || fight.round === null) return;
    const catalog = { ...blockCatalog(this.gameDataService), defenses: this.gameDataService.getNetArchitecture() };
    const people = policeGroups(policeRow(this.gameDataService.getEncounters(), tableAt(this.campaignManager.gameTime(campaignId))), catalog);
    const here = (ids: string[], left: string[]) => this.encounters.setCorpPolice(campaignId, policeHere(call, fight.round!, ids, left));
    const count = people.specs.reduce((n, s) => n + groupSize(s.size), 0);
    if (count < 1 || count > COMBATANT_LIMITS.combatants - 1) return here([], policeLines(people)); // there is never room for so many next to the character
    let ids: string[];
    try {
      ids = aside('corp-police/arrive', () => this.addGroups(campaignId, people.specs, rng)).groups.flatMap((g) => g.members);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      if (error.message === ENCOUNTER_ERRORS.ENCOUNTER_FULL) return;
      console.warn('[Combat] the Corporate police could not be put on the board');
      return here([], policeLines(people));
    }
    here(ids, people.left);
  }

  /**
   * #534: the numbers somebody treats or stabilizes the character with: their own stored ones (wounds, chip and cyberware count), or those of
   * an NPC who is not in the fight. `actorTech` and `skillLevel` only fill in what nobody stored for the NPC.
   */
  private careRoll(
    campaignId: string, state: WorldState, skill: HelperSkill, who: { treaterId?: string; actorTech?: number; skillLevel?: number },
  ): { tech: number; level: number; terms: RollModifier[]; by?: string } {
    if (who.treaterId !== undefined) {
      const npc = this.helperRecord(campaignId, who.treaterId);
      const numbers = treaterNumbers(npc, skill, { tech: who.actorTech, level: who.skillLevel });
      if (typeof numbers === 'string') throw numbers === AID_ERRORS.THEIR_TECH ? new ValidationError(numbers) : new ConflictError(numbers);
      return { ...numbers, terms: [], by: careName(npc.name) };
    }
    if (who.actorTech !== undefined) throw new ValidationError(AID_ERRORS.OWN_TECH);
    const level = skillLookupFromList(this.playerSkillList(campaignId, state))(skill) ?? 0;
    if (!knowsSkill(skill, level)) throw new ConflictError(CARE_ERRORS.SURGERY);
    const hp = this.getCharacterHp(state);
    return {
      tech: this.actionTech(state), level,
      terms: buildAppliedModifiers('skill_check', { // #470: their own wounds and all the rest
        wound: woundState(hp.current, hp.max), grappled: this.grappled(campaignId), injuries: this.getInjuries(state), skill, ...this.ownGear(campaignId, state, skill, level),
      }, []),
    };
  }

  /**
   * Quick Fix (a minute; removes the Injury Effect until the end of the day, self allowed) or Treatment (four hours, whether it works or not;
   * removes it permanently, never on oneself). Skill and DV come from the injury's table text (stored copy, else the catalog row); Cybertech
   * is one more way, at the lowest of those DVs, when the body part is cyberware (#534). Neither works in a fight or a run.
   */
  async treatInjury(
    campaignId: string,
    opts: {
      injuryName: string;
      bodyPart: 'head' | 'body';
      /** #533: of two injuries with one name. */
      side?: InjurySide;
      kind: TreatmentKind;
      skill: CareSkill;
      /** An NPC of the campaign; absent: the character. */
      treaterId?: string;
      actorTech?: number;
      skillLevel?: number;
      /** #316: what replaces a lost part (untrusted; `readReplacement`). Absent: a cloned part of the hospital visit. */
      replacement?: unknown;
    },
    rng?: RngFn,
  ): Promise<TreatInjuryResult> {
    const { kind, skill, treaterId } = opts;
    if (!TREATMENT_KINDS.includes(kind)) throw new ValidationError('Invalid treatment kind');
    if (!CARE_SKILLS.includes(skill)) throw new ValidationError('Invalid treatment skill');
    if (kind === 'treatment' && treaterId === undefined) throw new ValidationError(CARE_ERRORS.OWN_TREATMENT);
    await this.validateCampaign(campaignId);

    let treatResult: TreatInjuryResult | undefined;

    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        this.encounters.assertNoReaction(campaignId); // #787
        if (!state.character) throw new ValidationError('No character in campaign');
        if (treaterId === undefined) this.assertPlayerAwake(campaignId, state); // #526
        else this.assertAlive(state); // #531
        this.assertTimeCanPass(campaignId, state);
        if (kind === 'treatment') this.settleShorted(campaignId, state, true); // #555: it replaces `state.character`

        const { injury, options, cyber, fit, finish } = this.injuryCare(campaignId, state, { ...opts, cybertech: skill === 'Cybertech' });
        const option = careOptions(options, cyber).find((o) => o.skill === skill);
        if (!option) throw skill === 'Cybertech' ? new ConflictError(CARE_ERRORS.NOT_CYBER) : new ValidationError('Skill is not an option for this injury');
        const { tech, level, terms, by } = this.careRoll(campaignId, state, skill, opts);
        const modifier = sumModifiers(terms);
        const poolResult = rollPool(tech, level, modifier, rng);
        const success = checkAgainstDV(poolResult.total, option.dv);
        if (success) {
          finish();
          fit?.(); // the part is paid for and put in place only when the Treatment works
        }
        const treated = { ...injury };
        const { next, living } = kind === 'treatment' ? this.hoursPass(campaignId, state, HOSPITAL_TREATMENT_HOURS, { busy: true }) : { next: state, living: [] };
        treatResult = {
          success,
          roll: poolResult.total,
          dv: option.dv,
          kind,
          skill_used: skill,
          injury: treated,
          time: CARE_TIME[kind],
          modifier,
          applied_modifiers: terms,
          ...(living.length > 0 ? { living } : {}),
        };
        const done: CareDone = { injury: injuryTitle(treated), kind, ...(by !== undefined ? { by } : {}), skill, success, at: new Date().toISOString() };
        next.care_done = [...(next.care_done ?? []), done].slice(-CARE_DONE_MAX);
        const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
        if (characterId && kind === 'treatment') this.mirrorRow(characterId, next);
        return this.validateAndWrite(next);
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return treatResult!;
  }

  /**
   * End of day: every Quick Fix wears off. A stabilized character heals BODY HP (x2 with Enhanced
   * Antibodies) up to max; `pushed` (did not rest) heals nothing and reopens the wounds (stabilization lost).
   */
  async rest(campaignId: string, { pushed = false, inHospital = false }: { pushed?: boolean; inHospital?: boolean } = {}): Promise<RestResult> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let result: RestResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => this.db.getDatabase().transaction(() => {
        if (!state.character) throw new ValidationError('No character in campaign');
        this.assertAlive(state); // #531
        this.assertTimeCanPass(campaignId, state);
        this.settleShorted(campaignId, state, true); // #555: before the rest heals; it replaces `state.character`
        const character = state.character;
        const inside = readStasis(character.stasis); // #540
        if (pushed && inside) throw new ConflictError(STASIS_ERRORS.PUSHED);

        const hp = this.getCharacterHp(state);
        const hpBefore = hp.current;
        let hpAfter = hpBefore;
        let reopened = false;
        const outside = !inHospital && readExposure(character.exposed) !== null; // #538: no natural healing
        if (pushed) {
          delete character.stabilized;
          reopened = true;
        } else if (character.stabilized === true && !outside) {
          let rate = 0;
          if (hpBefore < hp.max || carriedDamage(character.hp) > 0) {
            const body = this.ownBody(campaignId, state);
            if (body === null) throw new ConflictError(ACTION_STAT_ERRORS.BODY_MISSING); // #650
            rate = body * (this.hasCyberware(campaignId, state, 'Enhanced Antibodies') ? 2 : 1) * (inside?.healing ?? 1);
          }
          hpAfter = safeNumber(Math.max(hpBefore, Math.min(hp.max, hpBefore + rate)));
          if (hpAfter !== hpBefore) {
            if (!character.hp) character.hp = { current: 40, max: 40 };
            character.hp.current = hpAfter;
          }
          if (character.hp) healCarried(character.hp, hpBefore + rate - hpAfter); // #487: also at a lowered maximum
          if (hpAfter >= hp.max && carriedDamage(character.hp) === 0) delete character.stabilized;
        }

        if (inHospital) { // #623: a night in a bed there, billed at the checkout
          if (!state.hospital) throw new ConflictError(HOSPITAL_ERRORS.NOT_THERE);
          state.hospital.nights = Math.min(HOSPITAL_LIMITS.nights, state.hospital.nights + 1);
        }
        const { next, reverted, repairs, living, exposure, stasis_over } = this.hoursPass(campaignId, state, HOURS_PER_DAY, { indoors: inHospital }); // a day is over, pushed or not
        result = { living, reverted, healed: safeNumber(hpAfter - hpBefore), hp_before: hpBefore, hp_after: exposure?.hp_after ?? hpAfter, reopened, armor_recovered: [], repairs, ...(exposure ? { exposure } : {}), ...(stasis_over ? { stasis_over } : {}) };
        // Installed cyberware armor recovers 1 SP per day of rest (Core p.409); a pushed rest recovers none
        if (!pushed && !outside) {
          const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
          if (characterId) result.armor_recovered = this.inventoryService.recoverCyberwareArmor(characterId);
        }
        return next;
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  /** The active run of this character. */
  private async runOf(characterId: string): Promise<NetrunState | null> {
    const campaignId = this.inventoryService.campaignOf(characterId);
    if (campaignId === null) return null;
    const run = (await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir)).netrun_state;
    return run?.active && run.runner_id === characterId ? run : null;
  }

  /** The Critical Injuries a character has: in play the campaign's, else the character's own (untrusted; #315). */
  async injuriesOf(characterId: string): Promise<unknown> {
    const { campaignId, injuries } = this.inventoryService.storedInjuries(characterId);
    if (campaignId === null) return injuries;
    return this.getInjuries(await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir));
  }

  /** No cyberware goes in or comes out in a run: the deck in the arm would go with it, or the Neural Link. */
  async assertNoSurgeryInRun(characterId: string): Promise<void> {
    if (await this.runOf(characterId)) throw new ConflictError(DECK_ERRORS.SURGERY_IN_RUN);
  }

  /** #552, #553: a weapon, a shield or a vial goes into an implant, or comes out of it, in calm moments only. */
  async assertNoFightOrRun(characterId: string): Promise<void> {
    const campaignId = this.inventoryService.campaignOf(characterId);
    if (await this.runOf(characterId) || (campaignId !== null && this.encounters.getActive(campaignId))) throw new ConflictError(CYBERWEAPON_ERRORS.IN_COMBAT);
  }

  /** #567: the deck of a run and what is loaded on it cannot be sold before Jack Out. */
  async assertNotInRun(characterId: string, inventoryId: string): Promise<void> {
    const campaignId = this.inventoryService.campaignOf(characterId);
    const run = await this.runOf(characterId);
    if (run && (run.deck === inventoryId || [...run.programs, ...(run.hardware ?? [])].some((p) => p.item_id === inventoryId)
      || (suitInUse(run) && this.inventoryService.isWornSuit(characterId, inventoryId)))) throw new ConflictError(DECK_ERRORS.SALE_IN_RUN);
    if (campaignId !== null && this.occupied(campaignId, await this.worldState(campaignId)).has(inventoryId)) throw new ConflictError(STASIS_ERRORS.OCCUPIED); // #540: read last
  }

  /** #623: the hospital visit under way. It ends with the character: the dead get no bill. */
  private visit(state: WorldState): ReturnType<typeof hospitalView> {
    return deathOf(state.character) === null ? hospitalView(state.hospital, this.inventoryService.economy()) : null;
  }

  /** Neither an hour nor a day passes while jacked in, in combat (#567) or on fire (#569). */
  assertTimeCanPass(campaignId: string, state: WorldState): void {
    if (state.netrun_state?.active) throw new ConflictError(DECK_ERRORS.TIME_IN_RUN);
    if (this.encounters.getActive(campaignId)) throw new ConflictError(DECK_ERRORS.TIME_IN_COMBAT);
    // Nobody puts out the fire of a dead runner, and it holds nobody up
    if (deathOf(state.character) === null && isBurning(state.netrun_state, this.campaignManager.getCampaignCharacterId(campaignId))) throw new ConflictError(DECK_ERRORS.TIME_ON_FIRE);
  }

  /**
   * What passing hours do. The one place for it: a rest (24 hours) and `passTime` come here. The caller writes `next`; it is
   * checked before the deck and repair hours pass, which are saved at once. An hour of work on the deck is no hour of the
   * character's own repair (#495). `busy`: the character does neither in these hours (#556), and is indoors (#538). `weather`: what these hours
   * outside bring, when the caller had to know it first.
   */
  private hoursPass(campaignId: string, state: WorldState, hours: number, { busy = false, indoors = busy, weather = indoors ? null : this.weather(state, hours) }: { busy?: boolean; indoors?: boolean; weather?: Weather | null } = {}): Omit<PassTimeResult, 'hours'> & { next: WorldState } {
    const reverted: RestResult['reverted'] = [];
    if (hours >= HOURS_PER_DAY) { // a Quick Fix lasts for the rest of the day
      for (const injury of this.getInjuries(state)) {
        if (!injury.quick_fixed) continue;
        delete injury.quick_fixed;
        reverted.push({ name: injury.name, body_part: injury.body_part });
      }
    }
    // Time passes in whole hours, and a Liche or Scorpion lowers a STAT for one (#570, Core PDF p.208)
    if (state.character) delete state.character.timed_penalties;
    if (state.character) delete state.character.unconscious; // #531
    const inside = readStasis(state.character?.stasis); // #540: neither at work nor asked for a Death Save meanwhile
    const over = inside?.hours !== undefined && inside.hours <= hours;
    if (inside?.hours !== undefined) this.setStasis(campaignId, state, null, over ? null : { ...inside, hours: inside.hours - hours });
    if (state.speedware !== undefined) state.speedware = speedwareAfterHours(state.speedware, hours); // #548
    this.expireInjuries(campaignId, state); // no fight is on: every minute is over (#584)
    let exposure: ExposureDone | undefined;
    if (weather && state.character) { // #538
      state.character.exposed = { ...readExposure(state.character.exposed)!, hours: weather.left };
      if (weather.rolls.length > 0) {
        const hit = this.applyHitToPlayer(campaignId, state, { kind: 'direct', damage: { amount: Math.min(MAX_HIT_AMOUNT, weather.rolls.reduce((sum, r) => sum + r, 0)) } });
        hit.finalize();
        exposure = { days: weather.rolls.length, damage: hit.damage.raw_damage, hp_after: hit.outcome.hpAfter, ...(hit.stabilizationLost ? { stabilization_lost: true } : {}) };
      }
    }
    const before = this.campaignManager.gameTime(campaignId);
    const time = addHours(before, hours); // #618
    comeDue(state, dateOf(time)); // #849
    if (state.night_market) state.night_market = marketAfterHours(state.night_market, hours); // #121
    if (endsWithTime(readStreetEncounter(state.street_encounter), hours)) delete state.street_encounter; // #638: whoever was in the street has gone
    const wornOff = this.drugsWearOff(campaignId, state, hours); // #611
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) { // nobody but the world-state keeps their addictions
      for (const drug of wornOff) {
        if (CombatService.failedDrug(drug)) {
          const { addicted, list } = withAddiction(readAddictions(state.character!), drug.drug, SHEET_LIMITS.addictions);
          Object.assign(drug, { addicted });
          state.character!.addictions = list;
        }
        state.doses_done = tell(state.doses_done, drugOverText(drug));
      }
    }
    const next = this.validateAndWrite(state);
    return this.db.getDatabase().transaction(() => {
      this.campaignManager.setGameTime(campaignId, time);
      const date = dateOf(time);
      const weathered = { ...(exposure ? { exposure } : {}), ...(over ? { stasis_over: inside!.name } : {}) };
      const idle = busy || inside !== null;
      if (!characterId) return { next, reverted, date, living: [], deck_jobs: [], repairs: [], ...weathered };
      this.inventoryService.endCoats(characterId);
      this.inventoryService.gatherArrows(characterId);
      this.inventoryService.rechargePacks(characterId, hours); // #603
      this.inventoryService.refillNos(characterId, hours); // #595
      const deck_jobs = idle ? [] : this.inventoryService.passDeckHours(characterId, hours);
      const repairs = this.inventoryService.passRepairHours(characterId, idle ? 0 : hours - deck_jobs.length, hours);
      const recovering = this.inventoryService.passRecovery(characterId, hours); // #556
      // Whoever is dead owes nothing and does not starve, whatever they died of
      const living = deathOf(next.character) !== null ? { changed: false, events: [] } : this.livingService.passDays(characterId, before, time, inside ? undefined : (rolls) => this.rollHungerSave(campaignId, next, rolls)); // #618
      // #611: whoever starved meanwhile resists nothing any more
      const starved = wornOff.length > 0 && readLiving(this.characterData(characterId)?.living)?.hunger?.failed === true;
      const drugs = (starved ? [] : wornOff).map((drug) => {
        if (CombatService.failedDrug(drug)) drug.addicted = this.inventoryService.addAddiction(characterId, drug.drug);
        else if (drug.humanity !== undefined) drug.returned = this.inventoryService.giveHumanityBack(characterId, drug.humanity); // #612
        return this.livingService.woreOff(characterId, dateOf(addHours(before, drug.hours)), drugOverText(drug));
      });
      // A repaired implant can move the maximum HP and the Death Save (#487)
      const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
      const data = parseJsonObject(row?.data);
      if ((repairs.length > 0 || recovering || living.changed || drugs.length > 0) && data && next.character) mirrorVitals(data, next.character);
      if (drugs.length > 0 && data && next.character) mirrorHumanity(data, next.character); // #612
      const events = drugs.length === 0 ? living.events : [...living.events, ...drugs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      return { next, reverted, date, living: events, deck_jobs, repairs, ...weathered };
    })();
  }

  /** #618: a Death Save for hunger (Core PDF p.378, p.187) after `rolls` others; null when nobody knows the BODY. */
  private rollHungerSave(campaignId: string, state: WorldState, rolls: number): DeathSaveRoll | null {
    const threshold = this.deathSaveThreshold(campaignId, state);
    if (threshold === null) return null;
    const target = threshold - this.getDeathSavePenalty(state) - rolls;
    const roll = rollD10();
    return { roll, target, survived: roll !== 10 && roll < target };
  }

  /** #618: says what day it is. No time passes and what is paid stays paid; refused while something is due, in a run and in a fight (which can be undone). */
  async setDate(campaignId: string, date: string): Promise<{ date: string }> {
    await this.validateCampaign(campaignId);
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        this.assertTimeCanPass(campaignId, state);
        const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
        if (characterId) this.livingService.redate(characterId, dateOf(this.campaignManager.gameTime(campaignId)), date, deathOf(state.character) === null);
        this.campaignManager.setGameTime(campaignId, `${date}T08`);
        comeDue(state, date);
        if (characterId) this.mirrorRow(characterId, state);
        return this.validateAndWrite(state);
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return { date };
  }

  /**
   * #567: the player or the GM says that hours pass. Not while jacked in or in combat. Time stops on the first day something cannot be
   * paid, and on every day of a Death Save for hunger (#618). `from`: the date the caller saw, so that the same day never passes twice.
   */
  async passTime(campaignId: string, asked: number, from?: string): Promise<PassTimeResult> {
    await this.validateCampaign(campaignId);
    let result: PassTimeResult | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        this.assertTimeCanPass(campaignId, state);
        const now = this.campaignManager.gameTime(campaignId);
        if (from !== undefined && from !== dateOf(now)) throw new ConflictError(CLOCK_ERRORS.MOVED);
        const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
        const inside = readStasis(state.character?.stasis); // #540: time stops when the charge of a Cryopump is used up
        const short = characterId && deathOf(state.character) === null ? this.livingService.firstStop(characterId, now, addHours(now, asked), inside === null) : undefined;
        this.settleShorted(campaignId, state, true); // #555
        const open = Math.min(asked, inside?.hours ?? asked, short === undefined ? asked : hoursUntil(now, short));
        const weather = this.weather(state, open);
        const hours = weather?.hours ?? open; // #538: time stops where exposure brings the character down
        const { next, ...passed } = this.hoursPass(campaignId, state, hours, { weather });
        result = { hours, ...(hours < asked ? { stopped: true as const } : {}), ...passed };
        return next;
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return result!;
  }

  /**
   * #622: a free week in which the character hustles (Core PDF p.382): a d6 on the table of their Role, paid by their rank at the end of it.
   * What falls due in the week is settled first. One write; a refusal lets no time pass. `from`: as in `passTime`.
   */
  async hustle(campaignId: string, from?: string): Promise<PassTimeResult> {
    await this.validateCampaign(campaignId);
    let result: PassTimeResult | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
        if (!characterId) throw new ConflictError(JOB_ERRORS.NO_CHARACTER);
        this.assertPlayerControls(characterId, state);
        this.assertTimeCanPass(campaignId, state);
        if (from !== undefined && from !== dateOf(this.campaignManager.gameTime(campaignId))) throw new ConflictError(CLOCK_ERRORS.MOVED);
        const found = hustleFor(this.characterData(characterId) ?? {}, this.inventoryService.economy());
        if (typeof found === 'string') throw new ConflictError(found);
        this.settleShorted(campaignId, state, true);
        const { next, ...passed } = this.hoursPass(campaignId, state, HUSTLE_HOURS, { busy: true });
        if (!readLiving(this.characterData(characterId)?.living)?.hunger?.failed) { // who starved during the week earns nothing
          const roll = rollD6();
          const { text, eb } = hustleResult(found, roll);
          passed.living = [...passed.living, this.livingService.hustled(characterId, passed.date, roll, text, eb)];
        }
        this.mirrorRow(characterId, next);
        result = { hours: HUSTLE_HOURS, ...passed };
        return next;
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return result!;
  }

  /** One write in which a character of the player's with an inventory row spends money (#623); whether it can be done in a fight or a run is up to `act`. */
  private async spendTime<T>(campaignId: string, act: (state: WorldState, characterId: string) => { result: T; next: WorldState }): Promise<T> {
    await this.validateCampaign(campaignId);
    let done: { result: T } | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
        if (characterId === null || !state.character) throw new ConflictError(SERVICE_ERRORS.NO_CHARACTER);
        const { result, next } = act(state, characterId);
        this.mirrorRow(characterId, next);
        done = { result };
        return this.validateAndWrite(next);
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return done!.result;
  }

  /**
   * #623: hospital care (Core PDF p.226): it works without a roll, a Treatment takes 4 hours, and the visit is paid at the checkout by
   * the highest DV that was needed. Of several ways to treat an injury the hospital takes the easiest.
   */
  async hospitalCare(campaignId: string, care: HospitalCare): Promise<HospitalCareResult> {
    return this.spendTime(campaignId, (state, characterId) => {
      this.assertAlive(state); // #531
      this.assertTimeCanPass(campaignId, state);
      const priced = hospitalBill(this.inventoryService.economy(), { dv: 1, nights: 0 });
      if (typeof priced === 'string') throw new ConflictError(priced);
      const admit = (what: string, dv: number): void => {
        const visit = afterCare(state.hospital, what, dv);
        if (typeof visit === 'string') throw new ConflictError(visit);
        state.hospital = visit;
      };
      if (care.care === 'stabilize') {
        const hp = this.getCharacterHp(state);
        const wound = woundState(hp.current, hp.max);
        if (wound === 'full') throw new ValidationError('Not wounded');
        if (state.character!.stabilized) throw new ConflictError(HOSPITAL_ERRORS.STABLE);
        admit('Stabilization', state.hospital?.covered ? 0 : stabilizationDv[wound]);
        this.markStabilized(campaignId, state, wound === 'mortal');
        return { result: { care: 'Stabilization', dv: stabilizationDv[wound] }, next: state };
      }
      this.settleShorted(campaignId, state, true);
      const [text] = this.getInjuries(state).filter((i) => i.name === care.injury_name && i.body_part === care.body_part && !i.treated && !i.until && (care.side === undefined || injurySide(i) === care.side))
        .map((i) => (typeof i.treatment === 'string' ? i.treatment : this.catalogInjury(i.body_part, i.name)?.treatment));
      const kind = parseTreatmentOptions(text) === 'permanent' ? 'quick_fix' : 'treatment'; // where the Quick Fix is all it takes
      if (ownValue(care.replacement as object ?? null, 'bought') === true) throw new ValidationError(HOSPITAL_ERRORS.INCLUDED);
      const { injury, options, fit, finish } = this.injuryCare(campaignId, state, {
        injuryName: care.injury_name, bodyPart: care.body_part, side: care.side, kind, replacement: care.replacement,
      });
      const { dv, charged } = chargedDv(state.hospital?.covered, options);
      admit(injury.name, charged);
      finish();
      fit?.();
      const { next, living } = this.hoursPass(campaignId, state, HOSPITAL_TREATMENT_HOURS, { busy: true });
      return { result: { care: injury.name, dv, injury: { ...injury }, ...(living.length > 0 ? { living } : {}) }, next };
    });
  }

  /** #623: the visit ends with its bill; what the money does not cover is due when the next month begins. */
  async hospitalCheckout(campaignId: string): Promise<HospitalCheckout> {
    return this.spendTime(campaignId, (state, characterId) => {
      this.assertAlive(state); // the dead are billed for nothing
      if (!state.hospital) throw new ConflictError(HOSPITAL_ERRORS.NOT_THERE);
      const { nights, dv } = state.hospital;
      const bill = hospitalBill(this.inventoryService.economy(), state.hospital);
      if (typeof bill === 'string') throw new ConflictError(bill);
      const text = `${dv === 0 ? 'treatment by Trauma Team' : `DV${dv} treatment`}${nights === 0 ? '' : `, ${nights} ${nights === 1 ? 'night' : 'nights'} in bed`}`;
      const event = this.livingService.payHospital(characterId, dateOf(this.campaignManager.gameTime(campaignId)), text, bill.eb);
      delete state.hospital;
      return { result: { bill, event, balance: this.inventoryService.getBalance(characterId) }, next: state };
    });
  }

  /** #623: pays something from the services list, or what the GM's newest message offers of it (read here, so a client invents nothing). */
  async buyService(campaignId: string, order: ServiceOffer | { message_id: string }): Promise<{ event: LivingEvent; balance: number }> {
    return this.spendTime(campaignId, (state, characterId) => {
      this.assertPlayerControls(characterId, state);
      let wanted: ServiceOffer;
      if ('message_id' in order) {
        const message = this.newestGmMessage(campaignId);
        if (message?.id !== order.message_id) throw new ConflictError(SERVICE_ERRORS.NOT_NEWEST);
        const offer = readServiceOffer(message.content);
        if (!offer) throw new ConflictError(SERVICE_ERRORS.NO_OFFER);
        if (servicePast(state.service_done, message)) throw new ConflictError(SERVICE_ERRORS.DONE);
        state.service_done = { message_id: message.id, at: new Date().toISOString() };
        wanted = offer;
      } else wanted = order;
      const priced = priceService(this.inventoryService.economy(), wanted);
      if (typeof priced === 'string') throw new ConflictError(priced);
      const event = this.livingService.payService(characterId, dateOf(this.campaignManager.gameTime(campaignId)), serviceText(priced.row.name, wanted.quantity), priced.eb);
      return { result: { event, balance: this.inventoryService.getBalance(characterId) }, next: state };
    });
  }

  /** #122: one write of a trade at the Night Market. Not in a fight, a netrun or on fire. */
  async atMarket<T>(campaignId: string, act: (state: WorldState, characterId: string, date: string) => T): Promise<T> {
    return this.spendTime(campaignId, (state, characterId) => {
      this.assertPlayerControls(characterId, state); // also when that changed while the host was thinking
      this.assertTimeCanPass(campaignId, state);
      return { result: act(state, characterId, dateOf(this.campaignManager.gameTime(campaignId))), next: state };
    });
  }

  /**
   * #621: sells an item to a Fixer of the campaign or through one (Core PDF p.386, FAQ p.7-8). Every refusal comes before the Luck and
   * the dice; the item, the money, the Luck and the note change in one write.
   */
  async sell(campaignId: string, characterId: string, order: Exclude<SaleOrder, { route: 'discard' }>, luck = 0, rng?: RngFn): Promise<SaleResult> {
    return this.spendTime(campaignId, (state, own) => {
      if (own !== characterId) throw new NotFoundError('Character');
      this.assertAlive(state); // #531
      this.assertTimeCanPass(campaignId, state);
      if (this.occupied(campaignId, state).has(order.inventoryId)) throw new ConflictError(STASIS_ERRORS.OCCUPIED); // #540
      const fixer = this.db.getDatabase().prepare('SELECT id, name, role, role_ability_rank FROM npcs WHERE id = ? AND campaign_id = ?')
        .get(order.npc_id, campaignId) as Haggler | undefined;
      if (!fixer) throw new NotFoundError('NPC');
      if (fixer.role !== 'Fixer') throw new ValidationError(MARKET_ERRORS.NOT_A_FIXER);
      const rows = this.inventoryService.economy();
      let sale: Omit<SaleResult, 'newBalance'> | undefined;
      const { newBalance } = this.inventoryService.sellItem(characterId, order.inventoryId, ({ name, quantity, price, broken }) => {
        if (broken) throw new ConflictError(SALE_ERRORS.BROKEN);
        if (price !== null && order.value !== undefined) throw new ValidationError(SALE_ERRORS.PRICED);
        if (price === null && order.value === undefined) throw new ConflictError(SALE_ERRORS.NO_PRICE);
        const base = price ?? order.value! * quantity;
        if (base < 1) throw new ConflictError(SALE_ERRORS.WORTHLESS);
        if (order.route === 'consignment') {
          const rates = consignmentRates(rows);
          if (rates.length === 0) throw new ConflictError(SALE_ERRORS.NO_TABLE);
          const rate = order.rate === undefined ? rates[0] : rates.find((r) => r.name === order.rate);
          if (!rate) throw new ValidationError(SALE_ERRORS.RATE);
          const fee = consignmentFee(rate.cost, order.hours!);
          if (fee > base) throw new ValidationError(SALE_ERRORS.FEE);
          const done = { route: order.route, base, eb: base - fee, fee };
          sale = { ...done, text: saleText(name, fixer.name, done) };
          return [
            { type: 'sell', amount: base, text: `Sold ${name} through ${fixer.name}` },
            { type: 'purchase', amount: -fee, text: `Fee of ${fixer.name} for selling ${name}` },
          ];
        }
        const cut = order.cut!;
        const range = fixer.role_ability_rank === null ? null : cutRange(fixer.role_ability_rank, rows);
        if (fixer.role_ability_rank === null) throw new ConflictError(SALE_ERRORS.NO_RANK);
        if (!range) throw new ConflictError(SALE_ERRORS.NO_TABLE);
        if (cut < range[0] || cut > range[1]) throw new ValidationError(SALE_ERRORS.CUT);
        const haggle = this.haggle(campaignId, state, characterId, fixer, { cool: order.cool, trading: order.trading }, luck, rng);
        const done = { route: order.route, base, eb: haggle.won ? base : lessCut(base, cut), cut, haggle };
        sale = { ...done, text: saleText(name, fixer.name, done) };
        return [{ type: 'sell', amount: done.eb, text: `Sold ${name} to ${fixer.name}` }];
      }, order.quantity);
      this.livingService.sold(characterId, dateOf(this.campaignManager.gameTime(campaignId)), sale!.text, sale!.eb);
      return { result: { ...sale!, newBalance }, next: state };
    });
  }

  /**
   * #621: COOL + Trading against a Fixer's, each side with its Operator rank (FAQ p.7-8; the owner's ruling: the character is the Attacker, so the
   * Fixer wins a tie). For any deal with a Fixer. Inside the caller's transaction; the refusals come before the Luck and the dice.
   */
  private haggle(campaignId: string, state: WorldState, characterId: string, fixer: Haggler, gm: { cool?: number; trading?: number }, luck: number, rng?: RngFn): Haggle {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
    const sheet = parseJsonObject(row?.data) ?? {};
    const mine = hasRole(sheet, 'Fixer') ? rankIn(sheet, 'Fixer') : 0;
    const operator = npcAbilityRank(fixer, OPERATOR);
    if (typeof mine !== 'number' || typeof operator !== 'number') throw new ConflictError(SALE_ERRORS.NO_RANK);
    const against = this.findOpponent(campaignId, { opponent_id: fixer.id, skill: HAGGLE_SKILL, stat: 'COOL', stat_value: gm.cool, skill_value: gm.trading }, undefined, ['speech']); // #532: nobody haggles without speaking
    const skill = skillLookupFromList(this.playerSkillList(campaignId, state))(HAGGLE_SKILL) ?? 0;
    const roll = this.ownRollIn(campaignId, state, { statName: 'COOL', skillName: HAGGLE_SKILL, skill, operator: mine, terms: [], involves: ['speech'], afraid: this.fears(campaignId, 'player', against.who) }, rng);
    const player = roll(spendLuck(this.db.getDatabase(), campaignId, luck, 'skill_check'));
    const other = asOpponent('npc', () => resolveSkillRoll(against.stat, against.level + operator, against.terms, undefined, rng));
    const side = (name: string, r: SkillRollResult, level: number, rank: number): HaggleSide => ({ name, total: r.total, d10: r.d10Roll, stat: r.stat, skill: level, operator: rank, modifier: r.modifier });
    return {
      won: playerWinsOpposed('attacker', player.total, other.total),
      player: side(String(ownValue(sheet, 'name') ?? ''), player, skill, mine), fixer: side(fixer.name, other, against.level, operator),
    };
  }

  /**
   * #556: therapy in a campaign (Core PDF p.230-231). A week passes in which the character does nothing else; the Medtech rolls
   * at its end. One write: a refusal leaves the money, the hours and everybody's work alone.
   */
  async therapy(campaignId: string, characterId: string, order: TherapyOrder): Promise<TherapyResult> {
    await this.validateCampaign(campaignId);
    let result: TherapyResult | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        if (this.campaignManager.getCampaignCharacterId(campaignId) !== characterId) throw new NotFoundError('Character');
        this.assertAlive(state); // #531
        if (readStasis(state.character?.stasis)) throw new ConflictError(STASIS_ERRORS.OUT); // #540
        this.assertTimeCanPass(campaignId, state);
        this.settleShorted(campaignId, state, true);
        const finish = this.inventoryService.prepareTherapy(characterId, order);
        // Paid before the week, whose first of a month may take the rent (#618)
        let week: ReturnType<CombatService['hoursPass']> | undefined;
        const done = finish(() => { week = this.hoursPass(campaignId, state, THERAPY_HOURS, { busy: true }); });
        const { next, living } = week!;
        result = { ...done, hours: THERAPY_HOURS, ...(living.length > 0 ? { living } : {}) };
        next.therapy_done = { kind: order.kind, by: order.by, success: result.success, at: new Date().toISOString() };
        this.mirrorRow(characterId, next);
        return next;
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return result!;
  }

  private characterData(characterId: string): Record<string, unknown> | null {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
    return parseJsonObject(row?.data);
  }

  /** The stored Humanity, HP and what goes with them onto the world state (mutated), inside the write that changed the row. */
  private mirrorRow(characterId: string, state: WorldState): void {
    const data = this.characterData(characterId);
    if (!data || !state.character) return;
    mirrorHumanity(data, state.character);
    mirrorVitals(data, state.character);
  }

  /**
   * An operation in a campaign (Core PDF p.227-228): `act` pays, rolls and changes the rows, then the hours it says pass, in which the
   * character does nothing else, and `record` notes it. One write; a refusal leaves everything as it was.
   */
  private async operate<T extends object>(
    campaignId: string, characterId: string, act: (state: WorldState) => { result: T; hours: number }, record?: (next: WorldState, result: T) => void,
  ): Promise<T & { living?: LivingEvent[] }> {
    await this.validateCampaign(campaignId);
    let done: T & { living?: LivingEvent[] } | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        if (this.campaignManager.getCampaignCharacterId(campaignId) !== characterId) throw new NotFoundError('Character');
        this.assertPlayerControls(characterId, state);
        this.assertTimeCanPass(campaignId, state);
        this.settleShorted(campaignId, state, true);
        const { result, hours } = act(state);
        const { next, living } = this.hoursPass(campaignId, state, hours, { busy: true });
        done = { ...result, ...(living.length > 0 ? { living } : {}) };
        record?.(next, result);
        this.mirrorRow(characterId, next);
        return record ? this.validateAndWrite(next) : next;
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return done!;
  }

  /** #557: Bodysculpting in a campaign; fewer hours when the Medtech's check fails. */
  async bodysculpt(campaignId: string, characterId: string, order: SculptOrder): Promise<SculptResult> {
    return this.operate(campaignId, characterId, () => {
      const done = this.inventoryService.prepareBodysculpt(characterId, order)();
      const hours = done.success ? SCULPT_HOURS : SCULPT_FAILED_HOURS;
      return { result: { ...done, hours }, hours };
    }, (next, done) => {
      next.bodysculpt_done = { type: done.type, by: done.by, success: done.success, change: done.change, lost: done.humanity?.rolled ?? 0, at: new Date().toISOString() };
    });
  }

  /** #526: the character's side of a Grapple, for a check of their own that is not made through their row. */
  private grappled(campaignId: string): ModifierContext['grappled'] {
    return this.playerRow(campaignId)?.grapple?.role;
  }

  /** The character's own Surgery (#558): lowered TECH, the wound term, chips and cyberware, as on every check of their own; no Luck. */
  private ownSurgeon(campaignId: string, state: WorldState): OwnSurgeon {
    return (level) => {
      const hp = this.getCharacterHp(state);
      const terms = buildAppliedModifiers('skill_check', { wound: woundState(hp.current, hp.max), grappled: this.grappled(campaignId), injuries: this.getInjuries(state), skill: 'Surgery', ...this.ownGear(campaignId, state, 'Surgery', level) }, []);
      return { tech: this.actionTech(state), terms };
    };
  }

  /** #609: a piece of cyberware goes into a glove or glasses, or comes out: outside a fight and a run, in no time. */
  async hostOption(characterId: string, hostId: string, itemId: string, on: boolean): Promise<ReturnType<InventoryService['hostOption']>> {
    const campaignId = this.inventoryService.campaignOf(characterId);
    if (campaignId === null) return this.inventoryService.hostOption(characterId, hostId, itemId, on);
    return this.spendTime(campaignId, (state, own) => {
      if (own !== characterId) throw new NotFoundError('Character');
      this.assertPlayerControls(characterId, state);
      this.assertTimeCanPass(campaignId, state);
      return { result: this.inventoryService.hostOption(characterId, hostId, itemId, on), next: state };
    });
  }

  /** #592: an upgrade onto a vehicle, or a vehicle from the Family Motorpool: outside a fight and a run; the book names no time for either. */
  async workOnVehicles(characterId: string, work: () => { items: InventoryItem[] }): Promise<{ items: InventoryItem[] }> {
    const campaignId = this.inventoryService.campaignOf(characterId);
    if (campaignId === null) return work();
    return this.spendTime(campaignId, (state, own) => {
      if (own !== characterId) throw new NotFoundError('Character');
      this.assertPlayerControls(characterId, state);
      this.assertTimeCanPass(campaignId, state);
      return { result: work(), next: state };
    });
  }

  /**
   * #604, #605: an attachment goes onto a weapon or comes off it, outside a fight and a run. In a campaign an hour passes for one that takes an
   * hour (a Smartgun Link, Core PDF p.345); the character does nothing else in it.
   */
  async changeAttachment(characterId: string, change: 'attach' | 'detach', weaponId: string, itemId: string): Promise<{ items: InventoryItem[]; hours?: number; living?: LivingEvent[] }> {
    await this.assertNoFightOrRun(characterId); // the last await before the write
    const campaignId = this.inventoryService.campaignOf(characterId);
    const hours = this.inventoryService.fittingHours(characterId, itemId);
    if (campaignId === null || hours === 0) return this.inventoryService[change](characterId, weaponId, itemId);
    const done = await this.operate(campaignId, characterId, () => {
      this.inventoryService[change](characterId, weaponId, itemId);
      return { result: { hours }, hours };
    });
    return { items: this.inventoryService.getInventory(characterId), ...done };
  }

  /** #558: an install that is surgery, in a campaign (Core PDF p.111, p.227): 4 hours, 2 when it fails. */
  async installCyberware(campaignId: string, characterId: string, inventoryId: string, opts: { side?: Side; host?: string; order?: SurgeryOrder }): Promise<InstallResult> {
    return this.operate(campaignId, characterId, (state) => {
      const { campaignId: _campaign, ...done } = this.inventoryService.installCyberware(
        characterId, inventoryId, opts.side, opts.host, this.getInjuries(state), opts.order, this.ownSurgeon(campaignId, state),
      );
      const hours = done.installed ? SURGERY_HOURS : SURGERY_FAILED_HOURS;
      return { result: { ...done, hours }, hours };
    });
  }

  /** The body in the GM's newest message (#558), read here so that a client can invent nothing. Refuses a piece that is gone. */
  private offeredPiece(campaignId: string, state: WorldState, messageId: string, index: number): { characterId: string; pieces: HarvestPiece[]; piece: HarvestPiece } {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId === null) throw new ConflictError(HARVEST_ERRORS.NO_CHARACTER);
    const message = this.newestGmMessage(campaignId);
    if (message?.id !== messageId || harvestPast(state.harvest, message)) throw new ConflictError(HARVEST_ERRORS.NOT_NEWEST);
    const pieces = readHarvestFence(message.content);
    const piece = pieces?.[index];
    if (!pieces || !piece) throw new ConflictError(HARVEST_ERRORS.NOTHING);
    if (state.harvest?.message_id === messageId && state.harvest.taken.some((t) => t.index === index)) throw new ConflictError(HARVEST_ERRORS.TAKEN);
    return { characterId, pieces, piece };
  }

  /** `state` remembers that the piece is gone. */
  private noteHarvest(state: WorldState, messageId: string, pieces: readonly HarvestPiece[], taken: HarvestRecord['taken'][number]): void {
    const before = state.harvest?.message_id === messageId ? state.harvest.taken : [];
    state.harvest = { message_id: messageId, at: new Date().toISOString(), offered: pieces.map((p) => p.name), taken: [...before, taken] };
  }

  /** A Medtech takes a piece of cyberware out of the body the GM offers (#558, Core PDF p.227): as long as an installation. */
  async harvest(campaignId: string, messageId: string, index: number, order: SurgeryOrder): Promise<HarvestResult> {
    await this.validateCampaign(campaignId);
    const owner = this.campaignManager.getCampaignCharacterId(campaignId);
    if (owner === null) throw new ConflictError(HARVEST_ERRORS.NO_CHARACTER);
    let pieces: HarvestPiece[] = [];
    return this.operate(campaignId, owner, (state) => {
      const offer = this.offeredPiece(campaignId, state, messageId, index);
      pieces = offer.pieces;
      const { name, check, success } = this.inventoryService.prepareHarvest(offer.characterId, offer.piece, order, this.ownSurgeon(campaignId, state))();
      const hours = success ? SURGERY_HOURS : SURGERY_FAILED_HOURS;
      return { result: { character_id: offer.characterId, cyberware: name, check, success, hours }, hours };
    }, (next, { success }) => this.noteHarvest(next, messageId, pieces, { index, success }));
  }

  /** The same with an Action (a chip, a Cyberarm on a Quick Change Mount), inside the caller's write of `state`. No hour passes. */
  harvestWithAnAction(campaignId: string, state: WorldState, messageId: string, index: number): HarvestResult {
    const { characterId, pieces, piece } = this.offeredPiece(campaignId, state, messageId, index);
    this.assertPlayerControls(characterId, state);
    const { name, check, success } = this.inventoryService.prepareHarvest(characterId, piece, undefined)();
    this.noteHarvest(state, messageId, pieces, { index, success });
    return { character_id: characterId, cyberware: name, check, success, hours: 0 };
  }

  private newestGmMessage(campaignId: string): { id: string; content: string; created_at: string } | undefined {
    return newestGmMessage(this.db.getDatabase(), campaignId);
  }

  /**
   * #557: the Humanity Loss of an event the GM named in their newest message (Core PDF p.232). The message is read here, so a
   * client can neither invent an event nor its dice; one message costs Humanity once, also when the session of a later one is gone.
   */
  async takeHumanityLoss(campaignId: string, messageId: string): Promise<TraumaResult> {
    await this.validateCampaign(campaignId);
    let result: TraumaResult | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
        if (characterId === null) throw new ConflictError(TRAUMA_ERRORS.NO_CHARACTER);
        const message = this.newestGmMessage(campaignId);
        if (message?.id !== messageId) throw new ConflictError(TRAUMA_ERRORS.NOT_NEWEST);
        const event = readHumanityLossFence(message.content);
        if (event === null) throw new ConflictError(TRAUMA_ERRORS.NO_EVENT);
        if (traumaTaken(state.trauma_done, message)) throw new ConflictError(TRAUMA_ERRORS.TAKEN);
        const row = traumaRow(this.gameDataService.getMedicalServices(), event);
        const dice = row && parseHumanityLoss(row.humanity_loss)?.dice;
        if (!row || !dice) throw new ConflictError(TRAUMA_ERRORS.NO_TABLE);
        result = { character_id: characterId, event: row.name, ...this.inventoryService.loseHumanity(characterId, dice) };
        state.trauma_done = { message_id: messageId, event: row.name, lost: result.rolled, humanity: result.after, at: new Date().toISOString() };
        this.mirrorRow(characterId, state);
        return this.validateAndWrite(state);
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return result!;
  }

  /** `mortal`: back at 1 HP and Unconscious for a minute, which a fight counts (#526); without one it is on the character (#531). */
  private markStabilized(campaignId: string, state: WorldState, mortal: boolean): void {
    const character = state.character!;
    character.stabilized = true;
    if (!mortal) return;
    if (!character.hp) character.hp = { current: 40, max: 40 };
    character.hp.current = 1;
    delete character.death_save_penalty;
    character.unconscious = { at: new Date().toISOString(), minutes: UNCONSCIOUS_MINUTES };
    this.settleDying(campaignId, state);
  }

  /**
   * Stabilization (an Action): TECH + First Aid or Paramedic + 1d10 vs DV10/13/15 by Wound State. Success
   * marks the patient stabilized; from Mortally Wounded it heals to 1 HP (Unconscious for 1 minute,
   * #526, #531) and resets the running Death Save Penalty to Base (the injury penalties).
   * `combatantId`: who does it, when they are in the fight (#786): it uses up their Action, and an NPC's own wounds and Grapple count.
   * What is stored counts (#531): the character's own TECH and level, an NPC's TECH and level of their row; `actorTech` and `skillLevel` are for
   * what nobody entered there. `treaterId`: an NPC of the campaign who is not on the board (#534). Without either it is the character.
   */
  async stabilize(
    campaignId: string,
    opts: { skill: StabilizeSkill; skillLevel?: number; actorTech?: number; combatantId?: string; treaterId?: string },
    rng?: RngFn,
  ): Promise<StabilizeResult> {
    if (!STABILIZE_SKILLS.includes(opts.skill)) throw new ValidationError('Stabilization uses First Aid or Paramedic');
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);

    let result: StabilizeResult | undefined;

    await updateJson<WorldState>(
      wsPath,
      (state) => this.db.getDatabase().transaction(() => {
        this.encounters.assertNoReaction(campaignId); // #787
        if (!state.character) throw new ValidationError('No character in campaign');
        if (opts.combatantId === undefined && opts.treaterId === undefined) this.assertPlayerAwake(campaignId, state); // #526
        else this.assertAlive(state); // #531

        const hp = this.getCharacterHp(state);
        const ws = woundState(hp.current, hp.max);
        if (ws === 'full') throw new ValidationError('Not wounded');
        const dv = stabilizationDv[ws];

        const aider = opts.combatantId === undefined ? undefined : this.encounters.takeAidAction(campaignId, opts.combatantId);
        const patient = opts.combatantId === undefined && opts.treaterId === undefined ? undefined : this.playerRow(campaignId);
        if (patient) this.encounters.wakeSleeper(campaignId, patient.id); // #600: a touch, also when it fails
        const npc = aider?.kind === 'npc' ? aider : undefined;
        const { tech, level, terms } = npc ? CombatService.npcAid(npc, opts) : this.careRoll(campaignId, state, opts.skill, opts);
        const modifier = sumModifiers(terms);
        const poolResult = rollPool(tech, level, modifier, rng);
        const success = checkAgainstDV(poolResult.total, dv);

        const unconscious = success && ws === 'mortal';
        if (success) this.markStabilized(campaignId, state, unconscious);
        const hpAfter = unconscious ? 1 : hp.current;

        result = {
          success,
          roll: poolResult.total,
          dv,
          wound_state: ws,
          hp_before: hp.current,
          hp_after: hpAfter,
          unconscious,
          modifier,
          applied_modifiers: terms,
        };
        return this.validateAndWrite(state);
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );

    return result!;
  }

  /** First aid by an NPC of the fight: the numbers of their row, with their own wounds. */
  private static npcAid(npc: CombatantView, opts: { skill: StabilizeSkill; skillLevel?: number; actorTech?: number }): { tech: number; level: number; terms: RollModifier[] } {
    const tech = npc.stats.TECH ?? opts.actorTech;
    if (tech === undefined) throw new ValidationError(AID_ERRORS.THEIR_TECH);
    return {
      tech, level: skillLookupFromMap(npc.skills)(opts.skill) ?? opts.skillLevel ?? 0,
      terms: buildAppliedModifiers('skill_check', { combatant: npc, wound: viewWound(npc), skill: opts.skill }, []),
    };
  }

  /**
   * #495: starts the repair of one damaged item (Core PDF p.141-143): TECH + the skill for that item + 1d10 against the DV of its
   * Price Category, rolled now; the hours then pass with `passTime` or a rest. `helper`: an NPC of the campaign does the work with the
   * numbers stored for them (#536; `actorTech` and `skillLevel` only where nobody entered one; no Luck, not the character's wounds). Refusals come before the Luck and the die.
   */
  async repair(
    campaignId: string,
    opts: { inventoryId: string; /** #593 */ window?: number; skill?: RepairSkill; helper?: { treaterId: string; actorTech?: number; skillLevel?: number }; terms: readonly RollModifier[]; luck?: number },
    rng?: RngFn,
  ): Promise<RepairResult> {
    await this.validateCampaign(campaignId);
    let result: RepairResult | undefined;
    await updateJson<WorldState>(
      this.getWorldStatePath(campaignId),
      (state) => this.db.getDatabase().transaction(() => {
        const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
        if (!characterId) throw new NotFoundError('Inventory item');
        this.assertTimeCanPass(campaignId, state);
        if (!opts.helper) this.assertPlayerControls(characterId, state);
        const npc = opts.helper ? this.helperRecord(campaignId, opts.helper.treaterId) : null;
        const { view, skill, rule, job, check } = this.inventoryService.startRepair(characterId, opts.inventoryId, npc && { id: npc.id, name: careName(npc.name) }, (skill, { dv }) => {
          if (opts.skill !== undefined && opts.skill !== skill) throw new ValidationError(REPAIR_ERRORS.WRONG_SKILL);
          const { tech, level, terms: own } = this.careRoll(campaignId, state, skill, opts.helper ?? {});
          const luck = opts.helper ? [] : spendLuck(this.db.getDatabase(), campaignId, opts.luck ?? 0, 'skill_check');
          return CombatService.repairCheck(tech, level, [...combineTerms([...own, ...opts.terms]), ...luck], dv, rng);
        }, opts.window);
        result = { inventory_id: view.inventory_id, name: view.name, skill, check, rule, success: check.success, job };
        return state;
      })(),
      DEFAULT_WORLD_STATE,
      this.dataDir,
    );
    return result!;
  }

  private static repairCheck(tech: number, level: number, terms: readonly RollModifier[], dv: number, rng?: RngFn): SkillRollResponse & { success: boolean } {
    const roll = resolveSkillRoll(tech, level, [...terms], dv, rng);
    return { ...roll, stat_name: 'TECH', success: roll.success === true };
  }

  /** #588: a vehicle of the character loses SDP on the table's word: no Action. Attacks call `hitVehicle` in their own write. */
  async damageVehicle(campaignId: string, inventoryId: string, loss: number): Promise<VehicleHit> {
    await this.validateCampaign(campaignId);
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) throw new NotFoundError('Inventory item');
    return this.hitVehicle(campaignId, inventoryId, loss);
  }

  /** #593: one window of bulletproof glass loses HP on the table's word: of a vehicle of the character, or of one in the fight. */
  async damageWindow(campaignId: string, which: { item: string } | { row: string }, window: number, loss: number): Promise<WindowHit> {
    await this.validateCampaign(campaignId);
    return this.db.getDatabase().transaction(() => {
      if ('row' in which) {
        const view = this.inFight(campaignId, which.row);
        if (!view.vehicle) throw new ConflictError(VEHICLE_TARGET_ERRORS.NOT_A_VEHICLE);
        return this.encounters.hitWindow(campaignId, { vehicle_id: view.id, vehicle: view.name, window, left: 0, max: 0 }, loss);
      }
      const characterId = this.ownerOf(campaignId);
      const hit = this.inventoryService.damageWindow(characterId, which.item, window, loss);
      this.ofOwned(() => this.encounters.syncVehicle(campaignId, which.item, this.inventoryService.vehicleInFight(characterId, which.item)));
      return hit;
    })();
  }

  /** #593: ejector seats or the cloak on, outside a fight and a run (the cloak takes a minute, p.165), or off, which is never refused. */
  async switchVehicle(characterId: string, inventoryId: string, what: VehicleSwitch, on: boolean): Promise<{ items: InventoryItem[] }> {
    const work = (): { items: InventoryItem[] } => {
      this.inventoryService.switchVehicle(characterId, inventoryId, what, on);
      return { items: this.inventoryService.getInventory(characterId) };
    };
    if (on) return this.workOnVehicles(characterId, work);
    const campaignId = this.inventoryService.campaignOf(characterId);
    return this.db.getDatabase().transaction(() => {
      const done = work();
      if (campaignId !== null) this.ofOwned(() => this.encounters.syncVehicle(campaignId, inventoryId, this.inventoryService.vehicleInFight(characterId, inventoryId)));
      return done;
    })();
  }

  /** #593: the Security Upgrade of a vehicle of the character, or the one the catalog knows, for a vehicle of somebody else. */
  private securityOf(campaignId: string, item: string | undefined): { vehicle: string; lock: VehicleLock | null; cloak: number | null; cloaked: boolean } {
    if (item !== undefined) {
      const { name, effects } = this.inventoryService.vehicleEffectsOf(this.ownerOf(campaignId), item);
      return { vehicle: name, lock: effects.lock, cloak: effects.cloak, cloaked: this.inventoryService.vehicleOf(this.ownerOf(campaignId), item)?.cloak?.on === true };
    }
    const known = this.gameDataService.getEconomy().filter(isUpgradeRow).map(readUpgradeEffect).find((e) => e.lock && e.cloak);
    if (!known) throw new ConflictError(SECURITY_ERRORS.NO_DATA);
    return { vehicle: 'the vehicle', lock: known.lock!, cloak: known.cloak!, cloaked: true };
  }

  /** #593: who tries something on a vehicle, on their feet; `row` null: the character, outside a fight. */
  private whoTries(campaignId: string, state: WorldState, combatant: string | undefined, luck: number): { row: CombatantView | null; target: CombatantView } {
    const { row, target } = this.victim(campaignId, state, combatant === undefined ? undefined : { id: combatant });
    if (row && row.defense_spot !== null) throw new ConflictError(HAZARD_ERRORS.DEFENSE);
    if (row?.defeated) throw new ConflictError(HAZARD_ERRORS.DOWN);
    if (target.kind === 'player') this.assertPlayerAwake(campaignId, state);
    else if (luck > 0) throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
    else if (target.unconscious) throw new ConflictError(GRAPPLE_ERRORS.UNCONSCIOUS);
    return { row, target };
  }

  private static vehicleCheck(dv: number, { total, d10Roll = 0, explodingD10, penaltyD10, applied_modifiers = [] }: SuppressionRoll): VehicleCheck {
    return { dv, total, d10Roll, ...(explodingD10 === undefined ? {} : { explodingD10 }), ...(penaltyD10 === undefined ? {} : { penaltyD10 }), applied_modifiers };
  }

  /**
   * #593 (Core PDF p.165): opening a vehicle with a Security Upgrade without its key, an Action: TECH + Electronics/Security Tech against the DV of
   * the upgrade's text. A failure, or the wrong key, near the vehicle is a hit of the weapon that text names on the body of whoever tried. Every
   * refusal comes before the Action, the Luck and the die.
   */
  async openVehicle(campaignId: string, req: LockRequest, { terms = [], luck = 0 }: { terms?: readonly RollModifier[]; luck?: number } = {}, rng?: RngFn): Promise<LockResult> {
    return this.inCareWrite(campaignId, (state) => {
      const { row, target } = this.whoTries(campaignId, state, req.combatant, luck);
      if (req.wrongKey && (terms.length > 0 || luck > 0)) throw new ValidationError(SECURITY_ERRORS.NO_ROLL);
      const { vehicle, lock } = this.securityOf(campaignId, req.item);
      if (!lock) throw new ConflictError(SECURITY_ERRORS.NO_LOCK);
      if (!namedWeapon(this.gameDataService.getAll().weapons as Weapon[], lock.weapon)) throw new ConflictError(SECURITY_ERRORS.NO_WEAPON);
      const { weapon } = this.namedCatalogWeapon(lock.weapon, { attackKind: 'melee', location: 'body' });
      this.hpOrThrow(state, target);
      const pool = req.wrongKey ? null : this.ownPool(campaignId, state, target, { stat: 'TECH', skill: LOCK_SKILL }, terms);
      if (!req.wrongKey && pool === null) throw new ConflictError(SECURITY_ERRORS.STAT);

      if (row) this.encounters.takeAidAction(campaignId, row.id);
      const spent = spendLuck(this.db.getDatabase(), campaignId, luck, 'skill_check');
      const check = pool ? CombatService.vehicleCheck(lock.dv, CombatService.rollOwn({ ...pool, terms: [...pool.terms, ...spent] }, rng)) : undefined;
      const opened = check !== undefined && checkAgainstDV(check.total, lock.dv);
      const result: LockResult = { combatant_id: row?.id ?? null, name: target.name, vehicle, opened, ...(check ? { check } : {}) };
      if (!opened && req.near) {
        const { count, sides } = weaponDice(weapon);
        const effect = weaponEffect({}, weapon.own, weapon.keyed);
        const rolls = effect.noDamage ? [] : aside('vehicle-lock', () => rollDamage(count, sides, rng).rolls);
        const hit = this.landRound(campaignId, state, row ? this.inFight(campaignId, row.id) : target, { rolls, sides, location: 'body', attackKind: 'melee' }, effect, rng);
        result.shock = { ...hit, weapon: lock.weapon, hp_after: hit.hp_after ?? this.hpNow(state, target) };
      }
      state.vehicles_done = tell(state.vehicles_done, lockText(result));
      return result;
    });
  }

  private hpNow(state: WorldState, target: CombatantView): number {
    return target.kind === 'player' ? this.getCharacterHp(state).current : target.hp?.current ?? 0;
  }

  /** #593 (Core PDF p.165): seeing through the cloak of a vehicle that stands still: INT + Perception against the DV of its text. No Action. */
  async spotVehicle(campaignId: string, req: SpotRequest, { terms = [], luck = 0 }: { terms?: readonly RollModifier[]; luck?: number } = {}, rng?: RngFn): Promise<SpotResult> {
    return this.inCareWrite(campaignId, (state) => {
      const { row, target } = this.whoTries(campaignId, state, req.combatant, luck);
      const { vehicle, cloak, cloaked } = this.securityOf(campaignId, req.item);
      if (cloak === null) throw new ConflictError(SECURITY_ERRORS.NO_LOCK);
      if (!cloaked) throw new ConflictError(SECURITY_ERRORS.NOT_CLOAKED);
      const pool = this.ownPool(campaignId, state, target, { stat: 'INT', skill: SPOT_SKILL }, terms);
      if (pool === null) throw new ConflictError(SECURITY_ERRORS.STAT);
      const spent = spendLuck(this.db.getDatabase(), campaignId, luck, 'skill_check');
      const check = CombatService.vehicleCheck(cloak, asOpponent(target.id, () => CombatService.rollOwn({ ...pool, terms: [...pool.terms, ...spent] }, rng)));
      const result: SpotResult = { combatant_id: row?.id ?? null, name: target.name, vehicle, seen: checkAgainstDV(check.total, cloak), check };
      state.vehicles_done = tell(state.vehicles_done, spotText(result));
      return result;
    });
  }

  /**
   * #593 (Core PDF p.165): somebody leaves a vehicle on an ejector seat, on the table's word: no Action. A driver drives no more, and the vehicle goes
   * on. `rotor`: a blade hits them on the way out, like the weapon class the upgrade's text names. Every refusal comes before anything happens.
   * Synchronous, inside the caller's transaction.
   */
  eject(campaignId: string, state: WorldState, id: string, rotor: boolean, rng?: RngFn): EjectResult {
    this.encounters.assertNoReaction(campaignId); // #787
    const view = this.inFight(campaignId, id);
    if (view.kind === 'player') this.assertAlive(state);
    if (view.defeated) throw new ConflictError(HAZARD_ERRORS.DOWN);
    const vehicle = view.outside ? undefined : vehicleOf(view, this.encounters.getActive(campaignId)!.combatants);
    if (!vehicle) throw new ConflictError(VEHICLE_TARGET_ERRORS.NOT_IN_ONE);
    const item = vehicle.vehicle?.item;
    if (item !== undefined) { // of anybody else's vehicle the table knows what seats it has
      const seats = this.inventoryService.vehicleOf(this.ownerOf(campaignId), item)?.ejector_seats;
      if (seats !== true) throw new ConflictError(seats === undefined ? VEHICLE_TARGET_ERRORS.NO_EJECTOR : SECURITY_ERRORS.SEATS_OFF);
    }
    const blade = !rotor ? undefined : this.gameDataService.getEconomy().filter(isUpgradeRow).map(readUpgradeEffect).find((e) => e.ejector)?.ejector;
    const cls = blade && MELEE_CLASSES.find((c) => blade.toLowerCase() === `${c.replace('_', ' ')} melee weapon`);
    const weapon = cls && classWeapon(this.gameDataService.getAll().weapons as Weapon[], cls);
    if (rotor && (!weapon || !blade)) throw new ConflictError(VEHICLE_TARGET_ERRORS.NO_ROTOR);
    if (rotor) this.hpOrThrow(state, view);

    this.encounters.leaveSeat(campaignId, id);
    const result: EjectResult = { combatant_id: id, name: view.name, vehicle: vehicle.name };
    if (weapon) {
      const { count, sides } = parseWeaponDamage(weapon.damage);
      const { rolls } = aside(`eject/${id}`, () => rollDamage(count, sides, rng));
      result.rotor = { ...this.land(campaignId, state, this.inFight(campaignId, id), { kind: 'attack', damage: { rolls, sides }, location: 'body', attackKind: 'melee' }, rng), weapon: blade! };
    }
    state.vehicles_done = tell(state.vehicles_done, ejectText(result));
    return result;
  }

  /** #588, #589: a vehicle of the campaign's character loses SDP; Destroyed, nobody drives it any more. Synchronous, in one transaction (a savepoint inside the caller's). */
  hitVehicle(campaignId: string, inventoryId: string, loss: number, sp?: number): VehicleHit {
    return this.db.getDatabase().transaction(() => {
      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      if (!characterId) throw new NotFoundError('Inventory item');
      const hit = this.inventoryService.damageVehicle(characterId, inventoryId, loss, sp);
      this.encounters.syncVehicle(campaignId, inventoryId, this.inventoryService.vehicleInFight(characterId, inventoryId)); // #590
      if (hit.destroyed) this.encounters.vehicleStopped(campaignId, inventoryId);
      return hit;
    })();
  }

  private ownerOf(campaignId: string): string {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) throw new NotFoundError('Inventory item');
    return characterId;
  }

  /** #590: something happened to the row of an owned vehicle. When the vehicle is gone, or nobody knows its SDP any more, the row stands alone: a hit or a fire never stops a Turn. */
  private ofOwned(write: () => unknown): void {
    try {
      write();
    } catch (err) {
      if (!(err instanceof NotFoundError) && !(err instanceof ConflictError)) throw err;
    }
  }

  /** #590: after a restore the row of an owned vehicle says what its inventory row says. */
  settleVehicles(campaignId: string): void {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) return;
    for (const { vehicle } of this.encounters.getActive(campaignId)?.combatants ?? []) {
      if (vehicle?.item === undefined) continue;
      try {
        const facts = this.inventoryService.vehicleInFight(characterId, vehicle.item);
        this.encounters.syncVehicle(campaignId, vehicle.item, facts);
        if (facts.sdp.current === 0) this.encounters.vehicleStopped(campaignId, vehicle.item);
      } catch (err) { // gone with the restore, or of unknown SDP: the row stands alone
        if (!(err instanceof NotFoundError) && !(err instanceof ConflictError)) throw err;
      }
    }
  }

  /** #590: a vehicle joins the fight: the character's own, one of the catalog, or one the table describes. */
  async addVehicle(campaignId: string, wanted: NewVehicle): Promise<CombatantView> {
    return this.inUnit(campaignId, () => this.encounters.addVehicle(campaignId, 'inventory_id' in wanted ? this.ownVehicle(campaignId, wanted.inventory_id) : this.otherVehicle(wanted)));
  }

  private ownVehicle(campaignId: string, item: string): Parameters<EncounterService['addVehicle']>[1] {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) throw new NotFoundError('Inventory item');
    const { name, sdp, sp, ...mark } = this.inventoryService.vehicleInFight(characterId, item);
    return { name, sdp, sp, mark: { item, ...mark } };
  }

  private otherVehicle(wanted: Exclude<NewVehicle, { inventory_id: string }>): Parameters<EncounterService['addVehicle']>[1] {
    const of = (name: string, max: number, move: number | null, sp = 0) => ({ name, sdp: { current: max, max }, sp: { current: sp, max: sp }, mark: { ...(move === null ? {} : { move }), ...(wanted.glass === undefined ? {} : { glass: { max: wanted.glass } }) } });
    if ('name' in wanted) return of(wanted.name, wanted.sdp, wanted.move ?? null, wanted.sp);
    const key = dedupNameKey(wanted.catalog);
    const row = (this.gameDataService.getAll().vehicles as { name: string }[]).find((v) => dedupNameKey(v.name) === key);
    const state = row ? vehicleState(null, row, NO_EFFECTS) : null;
    if (!row || !state) throw new ConflictError(VEHICLE_TARGET_ERRORS.NOT_IN_CATALOG);
    return of(row.name, state.sdp.max, vehicleMove(null, row), wanted.sp);
  }

  /** #590 (Core PDF p.192): getting into a vehicle of the fight, an Action. */
  async board(campaignId: string, combatantId: string, vehicleId: string): Promise<CombatantView> {
    return this.inUnit(campaignId, (state) => {
      if (this.inFight(campaignId, combatantId).kind === 'player') this.assertPlayerControls(this.campaignManager.getCampaignCharacterId(campaignId), state);
      return this.encounters.board(campaignId, combatantId, vehicleId);
    });
  }

  /** What is started: the character's own vehicle, which comes onto the board with it while there is room, or a vehicle of the fight (#590). */
  private toDrive(campaignId: string, characterId: string | null, { item, row }: VehicleChoice): { key: string; name: string; move: number; brought: boolean } {
    const view = row === undefined ? null : this.inFight(campaignId, row);
    if (view && !view.vehicle) throw new ConflictError(VEHICLE_TARGET_ERRORS.NOT_A_VEHICLE);
    const own = item ?? view?.vehicle?.item;
    if (own === undefined) {
      const problem = rowStartProblem(view!);
      if (problem) throw new ConflictError(problem);
      return { key: view!.id, name: view!.name, move: view!.vehicle!.move!, brought: false };
    }
    if (!characterId) throw new NotFoundError('Inventory item');
    const facts = this.inventoryService.vehicleToDrive(characterId, own);
    const there = this.encounters.vehicleRow(campaignId, own);
    if (there?.defeated) throw new ConflictError(VEHICLE_TARGET_ERRORS.DESTROYED);
    const brought = there === null && this.encounters.getActive(campaignId)!.combatants.length < COMBATANT_LIMITS.combatants;
    return { key: own, ...facts, brought };
  }

  /**
   * #589 (Core PDF p.129, p.193): somebody in the fight starts a vehicle of the character's, their Action. That they sit in it and have its key is
   * the table's word, and so are an NPC's Interface Plugs. Every refusal comes before the Action.
   */
  async startVehicle(campaignId: string, combatantId: string, which: VehicleChoice, plugs: boolean): Promise<CombatantView> {
    return this.inUnit(campaignId, (state) => {
      const view = this.inFight(campaignId, combatantId);
      const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
      if (view.kind === 'player') this.assertPlayerControls(characterId, state);
      const { key, name, move, brought } = this.toDrive(campaignId, characterId, which);
      if (!plugs && this.handsFor(campaignId, state, view) < 1) throw new ConflictError(DRIVING_ERRORS.NO_HAND);
      if (plugs && view.kind === 'player') {
        if (!characterId) throw new ConflictError(DRIVING_ERRORS.NO_PLUGS);
        const [frame] = this.framesOf(campaignId, state);
        if (this.inventoryService.plugSets(characterId) - this.setsTaken(campaignId, state) - (frame?.working ? frame.plugs : 0) < 1) throw new ConflictError(DRIVING_ERRORS.NO_PLUGS);
      }
      if (brought) this.encounters.addVehicle(campaignId, this.ownVehicle(campaignId, key));
      return this.encounters.startVehicle(campaignId, combatantId, { item: key, name, move, ...(plugs ? { plugs: true as const } : {}) }, brought);
    });
  }

  /** #595: an upgrade of an owned vehicle was used up or reloaded: its row in the fight says so too. */
  private syncOwned(campaignId: string, characterId: string, item: string): void {
    if (this.encounters.getActive(campaignId)) this.encounters.syncVehicle(campaignId, item, this.inventoryService.vehicleInFight(characterId, item));
  }

  /** #595 (Core PDF p.165): a tank of NOS for one more Move Action, the Action of whoever drives a vehicle of the character's. A ram of this Turn with a plow profits. */
  async useNos(campaignId: string, combatantId: string): Promise<CombatantView> {
    return this.inUnit(campaignId, (state) => {
      const view = this.inFight(campaignId, combatantId);
      if (view.kind === 'player') this.assertPlayerControls(this.campaignManager.getCampaignCharacterId(campaignId), state);
      const done = this.encounters.boost(campaignId, combatantId, (item) => {
        const characterId = this.ownerOf(campaignId);
        this.inventoryService.useNos(characterId, item);
        this.syncOwned(campaignId, characterId, item);
      });
      state.vehicles_done = tell(state.vehicles_done, nosText(done));
      return done;
    });
  }

  /**
   * #595 (Core PDF p.166): the driver lays a spike strip, their Action. The driver of every vehicle that follows closely makes the check of the
   * upgrade's text; who fails takes its dice to the weak point. Every refusal comes before the Action and the dice.
   */
  async laySpikes(campaignId: string, { driver: driverId, targets }: StripRequest, rng?: RngFn): Promise<SpikeResult> {
    return this.inUnit(campaignId, (state) => {
      const all = this.encounters.getActive(campaignId)!.combatants;
      const driver = this.inFight(campaignId, driverId);
      if (driver.kind === 'player') this.assertPlayerControls(this.campaignManager.getCampaignCharacterId(campaignId), state);
      if (!driver.driving) throw new ConflictError(DRIVING_ERRORS.NOT_DRIVING);
      const own = driver.driving.item;
      const views = targets.map((id) => this.inFight(campaignId, id));
      if (all.some((c) => c.id === own)) throw new ConflictError(KIT_ERRORS.NO_STRIPS); // somebody else's vehicle has no upgrades here
      const characterId = this.ownerOf(campaignId);
      const { strip, left } = this.inventoryService.laySpikes(characterId, own); // undone with everything that is refused below
      const stat = this.statOfSkill(strip.skill);
      if (!stat) throw new ConflictError(STRIP_ERRORS.NO_SKILL);
      const followers = views.map((view) => {
        const problem = trailProblem(view, own, all);
        if (problem) throw new ConflictError(problem);
        const who = all.find((c) => c.driving?.item === vehicleKey(view))!;
        if (this.ownPool(campaignId, state, who, { stat, skill: strip.skill }) === null) throw new ConflictError(STRIP_ERRORS.STAT);
        return { view, who };
      });
      this.encounters.takeAction(campaignId, driverId, followers.flatMap(({ view }) => crewOf(view, all).map((c) => c.id)));
      this.syncOwned(campaignId, characterId, own);
      const result: SpikeResult = {
        driver: driver.name, vehicle: driver.driving.name, skill: strip.skill, dv: strip.dv, left,
        targets: followers.map(({ view, who }) => {
          const base = { id: view.id, name: view.name, driver: who.name };
          const check = this.ownCheck(campaignId, state, who, { dv: strip.dv, skill: strip.skill }, rng)!;
          if (check.passed) return { ...base, check, left: view.hp!.current };
          const { rolls, total } = aside(`spike/${view.id}`, () => rollDice(strip.dice.count, strip.dice.sides, rng));
          const hit = this.land(campaignId, state, view, { kind: 'attack', damage: { rolls, sides: strip.dice.sides }, location: 'body', aim: 'weak_point', attackKind: 'ranged', hazard: true }, rng);
          return { ...base, check, rolled: total, ...(hit.damage ? { damage: hit.damage } : {}), left: hit.hp_after };
        }),
      };
      state.vehicles_done = tell(state.vehicles_done, spikeText(result));
      return result;
    });
  }

  /** #595: spare strips go into the vehicle, which has to stand still. In a fight the caller takes the character's Action. Synchronous. */
  reloadSpikes(campaignId: string, characterId: string, inventoryId: string): { items: InventoryItem[]; loaded: number } {
    // One that did not fit onto the board moves while somebody drives it
    const there = this.encounters.vehicleRow(campaignId, inventoryId);
    if (there ? there.vehicle?.moving : this.encounters.driverOf(campaignId, inventoryId)) throw new ConflictError(KIT_ERRORS.MOVING);
    const done = this.inventoryService.reloadSpikes(characterId, inventoryId);
    this.syncOwned(campaignId, characterId, inventoryId);
    return done;
  }

  /** #495: stops an open repair; the hours spent are lost. */
  async cancelRepair(campaignId: string, inventoryId: string): Promise<RepairView> {
    await this.validateCampaign(campaignId);
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) throw new NotFoundError('Inventory item');
    return this.inventoryService.cancelRepair(characterId, inventoryId);
  }

  /** #495: the open repairs for the GM, without ids. */
  repairsForGM(campaignId: string): { item: string; skill?: RepairSkill; hours_left: number; by: string; failed?: true }[] {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) return [];
    return this.inventoryService.getRepairs(characterId).flatMap(({ name, skill, job }) => (job
      ? [{ item: name, ...(skill ? { skill } : {}), hours_left: job.hours, by: job.by === 'self' ? 'the character' : job.helper?.name || 'somebody else', ...(job.failed ? { failed: true as const } : {}) }] : []));
  }

  private deathSaveThreshold(campaignId: string, state: WorldState): number | null {
    const stored = state.character?.death_save;
    return (state.character ? this.ownBody(campaignId, state) : null)
      ?? (isIntIn(stored, COMBATANT_LIMITS.stat[0], COMBATANT_LIMITS.stat[1]) ? stored : null);
  }

  /**
   * One Death Save (Core PDF p.189, p.223): 1d10 + the penalty has to stay under BODY, a natural 10 always fails, every save adds 1 to the running
   * penalty, and a single failure is death. Of the player, or of an NPC (`combatantId`). Once Initiative is rolled it is due only at the start of the own
   * Turn, once; else it is rolled by hand. `forceFail` (server only): it fails without a roll (FAQ p.3). Changes `state`; synchronous, inside
   * the caller's transaction.
   */
  rollDeathSave(campaignId: string, state: WorldState, { combatantId, forceFail }: { combatantId?: string; forceFail?: DeathCause } = {}, rng?: RngFn): DeathSaveResult | null {
    if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    const row = combatantId === undefined ? this.playerRow(campaignId) : this.inFight(campaignId, combatantId);
    const npc = row?.kind === 'npc' ? row : null;
    const die = (cause: DeathCause): void => {
      if (!npc) {
        state.character!.dead = { at: new Date().toISOString(), cause };
        delete state.character!.stasis; // #540
      }
      if (row && !row.dead) this.encounters.die(campaignId, row.id);
    };
    if (forceFail) {
      die(forceFail);
      return null;
    }
    this.encounters.assertNoReaction(campaignId); // #787
    if (!npc) this.assertAlive(state);
    else if (npc.defense_spot !== null) throw new ConflictError(DYING_ERRORS.DEFENSE);
    else if (npc.dead) throw new ConflictError(DYING_ERRORS.THEY_ARE_DEAD);
    const hp = npc ? npc.hp?.current : state.character.hp?.current;
    if (npc ? npc.stasis : readStasis(state.character.stasis)) throw new ConflictError(STASIS_ERRORS.SAVE); // #540
    if (typeof hp !== 'number' || hp > 0) throw new ValidationError(DYING_ERRORS.HP);
    // #650: BODY, else a stored death_save (a legacy value can exceed BODY); neither -> 409, never an automatic failure
    const threshold = npc ? npc.stats.BODY ?? null : this.deathSaveThreshold(campaignId, state);
    if (threshold === null) throw new ConflictError(npc ? GRAPPLE_ERRORS.NO_BODY : ACTION_STAT_ERRORS.BODY_MISSING);
    if (row && typeof this.encounters.getActive(campaignId)?.round === 'number' && !row.death_save_due) throw new ConflictError(DYING_ERRORS.NOT_NOW);

    const penalty = npc ? deathSavePenalty(npc.death_save_penalty, npc.critical_injuries) : this.getDeathSavePenalty(state);
    const roll = rollD10(rng);
    const survived = roll !== 10 && roll + penalty < threshold;
    if (!npc) state.character.death_save_penalty = nextPenalty(state.character.death_save_penalty);
    if (row) this.encounters.saved(campaignId, row.id, npc && nextPenalty(npc.death_save_penalty));
    if (!survived) die('death_save');
    return { roll, target: threshold - penalty, survived, ...(npc ? { name: npc.name } : {}) };
  }

  /** `rollDeathSave` as one write of its own. In play it goes through `NetrunningService.deathSave`, which also ends the run of a dead character. */
  async deathSave(campaignId: string, rng?: RngFn): Promise<DeathSaveResult> {
    await this.validateCampaign(campaignId);
    let result: DeathSaveResult | null = null;
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => this.db.getDatabase().transaction(() => {
      result = this.rollDeathSave(campaignId, state, {}, rng);
      return this.validateAndWrite(state);
    })(), DEFAULT_WORLD_STATE, this.dataDir);
    return result!;
  }

  async getCharacterData(campaignId: string): Promise<{
    character: import('../../../shared/types/character.js').CyberpunkCharacter | null;
    reputation: import('../../../shared/types/session.js').ReputationState;
    corpo_heat: import('../../../shared/types/session.js').CorpoHeatState;
    source_character_id: string | null;
    campaign_character_id: string | null;
  }> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);
    const campChar = this.db.getDatabase()
      .prepare('SELECT id, source_character_id, data FROM characters WHERE campaign_id = ?')
      .get(campaignId) as { id: string; source_character_id: string | null; data: string | null } | undefined;

    // characters.data is authoritative for ip/skills/role_ability_rank (IpService) and humanity (#292).
    // Overlay those fields onto the world-state character so stale world-state.json values never win.
    if (state.character && campChar) {
      overlayAuthoritativeCharacterFields(state.character, campChar.data);
    }

    return {
      character: state.character,
      reputation: state.reputation,
      corpo_heat: state.corpo_heat,
      source_character_id: campChar?.source_character_id ?? null,
      campaign_character_id: campChar?.id ?? null,
    };
  }

  async getCharacterSummary(campaignId: string): Promise<{
    name: string;
    role: import('../../../shared/types/character.js').CyberpunkRole;
    handle?: string;
  } | null> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);
    if (!state.character) return null;
    return {
      name: state.character.name,
      role: state.character.role,
      handle: state.character.handle,
    };
  }

  /**
   * The campaign's active encounter (#272) with the player row resolved live: HP, armor, injuries and penalty from
   * getStatus, STATs from world-state, skills by the same rule as an attack. 400 without a world-state character.
   */
  async getEncounterView(campaignId: string): Promise<EncounterView | null> {
    const status = await this.getStatus(campaignId);
    const view = this.encounters.getActive(campaignId);
    if (!view) return null;
    const state = await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    const stats = cleanCombatantStats(state.character.stats);
    const skills = Object.create(null) as Record<string, number>;
    const list = this.playerSkillList(campaignId, state);
    const lookup = skillLookupFromList(list);
    if (Array.isArray(list)) {
      for (const entry of list) {
        const name = entry !== null && typeof entry === 'object' ? ownValue(entry, 'name') : undefined;
        if (typeof name !== 'string') continue;
        const level = lookup(name);
        const key = name.trim();
        if (level !== undefined && key && !(key in skills)) skills[key] = level;
      }
    }
    // #595: told for the bike and its passengers; who drives it dodges anyway
    const steeredBy = (c: CombatantView): Pick<CombatantView, 'steered_by'> => {
      const driver = this.steerer(campaignId, state, c, undefined, view.combatants)?.driver;
      return driver && driver.id !== c.id ? { steered_by: { id: driver.id, name: driver.name } } : {};
    };
    const combatants = view.combatants.some((c) => c.vehicle?.kit?.steering) ? view.combatants.map((c) => ({ ...c, ...steeredBy(c) })) : view.combatants;
    return {
      ...view,
      enemy_turn: view.enemy_turn && this.withReactions(campaignId, state, view, view.enemy_turn),
      combatants: combatants.map((c) => c.kind !== 'player' ? c : {
        ...c,
        hp: { ...status.hp },
        armor: { head: { ...status.armor.head_sp }, body: { ...status.armor.body_sp } },
        stats,
        skills,
        critical_injuries: status.critical_injuries,
        drugged: status.drugged, // #539
        street_drugs: status.street_drugs, // #611
        death_save_penalty: status.death_save_penalty,
        armor_penalty: status.armor_penalty,
        weapons: null,
        shield: this.shieldOf(campaignId, state, c),
        can_dodge: !c.unconscious && !isHumanShield(c) && !cannotDodge(withLegsOut(status.critical_injuries, status.legs_out)) && status.effective_stats.REF !== null && status.effective_stats.REF >= DODGE_MIN_REF,
        // #519: any other Action of the Round counts too
        turn_action: actionNow(c.turn_action, view.round) ?? (view.round !== null && actionTaken(state, `${view.id}:${view.round}`) ? OTHER_ACTION(view.round) : null),
      }),
    };
  }

  /**
   * #469: roll Initiative for every unrolled row of the active encounter. The player's REF comes from the world-state
   * character (`initiativeRef`, no fallback) and `terms` apply to the player's roll only. Without a world-state
   * character the REF is "not read": 400 NO_CHARACTER only when the player row is still unrolled; an NPC-only roll
   * proceeds (and the view is then the stored one). The rng is never passed from here (default CSPRNG).
   * `turn` wraps the write itself: a run in progress starts its Round with it (#562, `NetrunningService.withTurn`).
   */
  async rollInitiative(
    campaignId: string, terms: readonly RollModifier[], turn: (act: () => EncounterView) => Promise<EncounterView> = async (act) => act(), luck = 0,
  ): Promise<EncounterView | null> {
    await this.validateCampaign(campaignId);
    const state = await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    const before = this.encounters.getActive(campaignId);
    if (before === null) throw new NotFoundError('Encounter');
    if (!state.character && before.combatants.some((c) => c.kind === 'player' && c.initiative === null)) {
      throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    }
    // #470: the player's REF after the worst worn-armor penalty (floor 0); never a wound term (FAQ p.2)
    const baseRef = state.character ? initiativeRef(state.character.stats) : null;
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const playerArmorPenalty = characterId !== null ? this.inventoryService.getArmorPenalty(characterId) : 0;
    const playerRef = baseRef === null ? null : effectiveStat('REF', baseRef, {
      armorPenalty: playerArmorPenalty, ...this.statShifts(state),
    });
    const speedware = this.speedwareNow(campaignId, state);
    const view = await turn(() => this.encounters.rollInitiative(campaignId, { playerRef, playerTerms: terms, playerArmorPenalty, playerLuck: luck, playerSpeedware: speedwareTerm(speedware), playerRole: this.roleTerm(campaignId, 'initiative') }));
    return state.character ? this.getEncounterView(campaignId) : view;
  }

  /**
   * An ambush (#528, Core PDF p.400, FAQ p.3), before Initiative: one Stealth roll of every ambusher, one Perception roll of every victim, each
   * against all of the other side. One victim who notices one ambusher raises the alarm; else every ambusher holds one attack nobody senses.
   * Every refusal comes before the Luck and the dice, a missing REF too: afterwards only Initiative leads on. RNG order: ambushers, victims.
   */
  ambush(campaignId: string, req: AmbushRequest, rng?: RngFn): Promise<AmbushResult> {
    return this.inUnit(campaignId, (state) => {
      const fight = this.encounters.getActive(campaignId)!;
      const refuse = (text: string) => new ConflictError(text);
      if (fight.round !== null) throw refuse(AMBUSH_ERRORS.TOO_LATE);
      if (fight.ambush) throw refuse(AMBUSH_ERRORS.ROLLED);
      if (fight.blast) throw refuse(FIRE_ERRORS.BLAST_WAITS);
      if (req.ambushers.some((id) => req.victims.includes(id))) throw new ValidationError(AMBUSH_ERRORS.BOTH);
      const everybody = fight.combatants.filter((c) => c.defense_spot === null);
      const sides = ([['ambusher', req.ambushers], ['victim', req.victims]] as const).flatMap(([side, ids]) => ids.map((id) => {
        const view = this.inFight(campaignId, id);
        CombatService.liveOrThrow(view);
        if (view.defense_spot !== null) throw refuse(AMBUSH_ERRORS.DEFENSE);
        if (view.kind === 'player' && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
        if (side === 'ambusher' && view.unconscious) throw refuse(AMBUSH_ERRORS.OUT);
        if (side === 'ambusher' && view.kind === 'player') this.assertPlayerControls(this.campaignManager.getCampaignCharacterId(campaignId), state); // #557
        return { side, view };
      }));
      if (everybody.some((c) => initiativeRef(c.kind === 'player' ? state.character?.stats : c.stats) === null)) throw refuse(TURN_ERRORS.INITIATIVE_REF_MISSING);
      const skills = this.gameDataService.getAll().skills as Skill[];
      const statOf = (name: string): CprStat => {
        const stat = CPR_STATS.find((s) => s === skills.find((row) => row.name === name)?.stat);
        if (!stat) throw refuse(AMBUSH_ERRORS.NO_SKILLS);
        return stat;
      };
      const checks = { ambusher: { stat: statOf('Stealth'), skill: 'Stealth' }, victim: { stat: statOf('Perception'), skill: 'Perception' } };
      const rolling = sides.filter(({ view }) => !view.unconscious).map(({ side, view }) => {
        const pool = this.ownPool(campaignId, state, view, checks[side], view.kind === 'player' ? req.modifiers : [], side === 'ambusher' ? req.victims : []);
        if (pool === null) throw refuse(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
        return { side, view, pool };
      });
      if ((req.luck || req.modifiers?.length) && !rolling.some(({ view }) => view.kind === 'player')) throw new ValidationError(AMBUSH_ERRORS.NOT_IN);

      const luck = spendLuck(this.db.getDatabase(), campaignId, req.luck ?? 0, 'skill_check');
      const rolls = rolling.map(({ side, view, pool }) => ({
        id: view.id, name: view.name, side, ...CombatService.rollOwn(view.kind === 'player' ? { ...pool, terms: [...pool.terms, ...luck] } : pool, rng),
      }));
      const stealths = rolls.filter((r) => r.side === 'ambusher').map((r) => r.total);
      const noticedBy = rolls.filter((r) => r.side === 'victim' && notices(r.total, stealths)).map((r) => r.id);
      const alarm = noticedBy.length > 0;
      this.encounters.setAmbush(campaignId, { ambushers: [...req.ambushers], victims: [...req.victims], alarm, held: alarm ? [] : [...req.ambushers], killed: [] });
      return { alarm, rolls, noticed_by: noticedBy };
    });
  }

  /** Start (or return) the campaign's active encounter; the player row is named after the world-state character. */
  async startEncounter(campaignId: string): Promise<{ created: boolean; encounter: EncounterView | null }> {
    await this.validateCampaign(campaignId);
    let created = false;
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (stored) => this.db.getDatabase().transaction(() => {
      if (!stored.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      const state = { ...stored };
      ({ created } = this.startFight(campaignId, state));
      return state.character === stored.character && state.hospital === stored.hospital ? stored : this.validateAndWrite(state);
    })(), DEFAULT_WORLD_STATE, this.dataDir);
    return { created, encounter: await this.getEncounterView(campaignId) };
  }

  async getStatus(campaignId: string): Promise<CombatStatus> {
    await this.validateCampaign(campaignId);
    const wsPath = this.getWorldStatePath(campaignId);
    const state = await readJson<WorldState>(wsPath, DEFAULT_WORLD_STATE, this.dataDir);

    if (!state.character) throw new ValidationError('No character in campaign');

    const hp = this.getCharacterHp(state);
    const armor = this.armorSources(campaignId, state);
    const inventoryCharacterId = armor.characterId;
    const at = (loc: ArmorLocation) => {
      const e = effectiveArmorSp(armor.sources, loc);
      return { sp: { current: e.current, max: e.max }, source: e.source && inventoryCharacterId ? { name: e.source.name, kind: e.source.kind } : null };
    };
    const head = at('head');
    const body = at('body');
    // #470: derived inputs the client shows (the server applies them on every roll)
    const armorPenalty = inventoryCharacterId ? this.inventoryService.getArmorPenalty(inventoryCharacterId) : 0;
    const wound = woundState(hp.current, hp.max);
    const woundIgnored = wound === 'serious' && this.gearNow(campaignId, state).painless;
    const timed = readTimedPenalties(state.character.timed_penalties);
    const drugEffects = this.drugsNow(state);
    const ctx = { armorPenalty, wound, humanity: this.playerHumanity(campaignId, state), body: this.bodyEffects(campaignId, state), timed, drugs: drugEffects.stats, injuries: this.mobilityInjuries(campaignId, state) };
    const effectiveOf = (name: 'INT' | 'REF' | 'DEX' | 'MOVE' | 'EMP' | 'BODY'): number | null => {
      const base = this.playerStat(state, name);
      return base === null ? null : effectiveStat(name, base, ctx);
    };

    return {
      facedown: facedownView(this.encounters.facedowns.read(campaignId)),
      game_date: dateOf(this.campaignManager.gameTime(campaignId)),
      hp: { current: hp.current, max: hp.max },
      frame: this.framesOf(campaignId, state)[0] ?? null,
      exposed: readExposure(state.character?.exposed), // #538
      drugged: readDrugged(state.character?.drugged), // #539
      street_drugs: this.streetDrugs(campaignId, state.character), // #611
      drug_effects: drugEffects, // #612
      drug_doses: inventoryCharacterId ? this.inventoryService.drugDoses(inventoryCharacterId) : [],
      airhypo: inventoryCharacterId ? this.inventoryService.airhypoOf(inventoryCharacterId, this.getInjuries(state)) : null,
      stasis: readStasis(state.character?.stasis), // #540
      stasis_gear: inventoryCharacterId ? this.stasisGear(inventoryCharacterId, this.occupied(campaignId, state)) : [],
      on_fire: deathOf(state.character) === null && (isBurning(state.netrun_state, inventoryCharacterId ?? null) || typeof this.playerRow(campaignId)?.burning === 'number'), // #773
      armor: {
        head_sp: head.sp,
        body_sp: body.sp,
        head_source: head.source,
        body_source: body.source,
        sources: inventoryCharacterId
          ? armor.sources.map(s => ({
            inventory_id: s.inventoryId, name: s.name, kind: s.kind, covers: [...s.covers], current: s.current, max: s.max,
          }))
          : [],
      },
      critical_injuries: this.withCyber(campaignId, this.getInjuries(state)),
      stabilized: state.character?.stabilized === true,
      dead: deathOf(state.character),
      unconscious: this.playerRow(campaignId)?.unconscious ?? CombatService.isOutOfIt(state.character),
      death_save_due: typeof this.encounters.getActive(campaignId)?.round === 'number' ? this.playerRow(campaignId)?.death_save_due === true && hp.current <= 0 : null,
      death_save_penalty: this.getDeathSavePenalty(state),
      inventory_character_id: inventoryCharacterId,
      shields: inventoryCharacterId ? this.inventoryService.getShields(inventoryCharacterId) : [],
      in_cover: shieldUp(this.playerRow(campaignId)?.shield) || inventoryCharacterId !== null && shieldUp(this.inventoryService.shieldInHand(inventoryCharacterId, this.getInjuries(state))),
      hospital: this.visit(state),
      service_done: state.service_done?.message_id ?? null,
      repairs: inventoryCharacterId ? this.inventoryService.getRepairs(inventoryCharacterId) : [],
      vehicles: inventoryCharacterId ? this.inventoryService.getVehicles(inventoryCharacterId) : [],
      armor_penalty: armorPenalty,
      wound_state: wound,
      wound_penalty: woundIgnored ? 0 : woundActionPenalty(wound),
      wound_ignored: woundIgnored,
      hurt_hand: grabHurtHand(this.armsOf(campaignId, state), this.getInjuries(state)),
      timed_penalties: timed,
      speedware: this.speedwareNow(campaignId, state),
      effective_stats: { INT: effectiveOf('INT'), REF: effectiveOf('REF'), DEX: effectiveOf('DEX'), MOVE: this.playerRow(campaignId)?.driving?.move ?? effectiveOf('MOVE'), EMP: effectiveOf('EMP'), BODY: effectiveOf('BODY') },
      own_move: effectiveOf('MOVE'),
      cyberarm: this.hasCyberware(campaignId, state, 'Cyberarm'),
      shorted: inventoryCharacterId ? this.inventoryService.getShorted(inventoryCharacterId) : [],
      legs_out: this.legsOut(campaignId, state),
      gm_controlled: this.inventoryService.isGmControlled(inventoryCharacterId),
      trauma_message_id: state.trauma_done?.message_id ?? null,
      harvest: state.harvest ? { message_id: state.harvest.message_id, taken: state.harvest.taken } : null,
      vials: inventoryCharacterId ? this.inventoryService.vials(inventoryCharacterId) : [],
      weapons: inventoryCharacterId ? this.inventoryService.getWeaponStatus(inventoryCharacterId, this.holdOf(campaignId, state), this.actionScope(campaignId, state)) : [],
    };
  }

  /**
   * The character's current Humanity (#292 rule of `overlayAuthoritativeCharacterFields`): with a campaign character
   * row, its `characters.data.humanity` (invalid or absent -> null); else the world-state value when valid.
   */
  private playerHumanity(campaignId: string, state: WorldState): number | null {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as
      { data: string | null } | undefined;
    const h = row ? ownValue(parseJsonObject(row.data), 'humanity') : state.character?.humanity;
    return isValidHumanity(h) ? h : null;
  }

  /**
   * The character's wound term for a check (#470), that of a Grapple (#526) and those of Critical Injuries (#532), [] without a world-state character (#652: a dive can run without
   * one). Synchronous: NetrunningService calls it inside its `updateJson` updater.
   */
  woundTerms(campaignId: string, state: WorldState, involves?: readonly Involves[]): RollModifier[] {
    if (!state.character) return [];
    const { current, max } = this.getCharacterHp(state);
    return buildAppliedModifiers('skill_check', { wound: woundState(current, max), painless: this.gearNow(campaignId, state).painless, grappled: this.grappled(campaignId), injuries: this.getInjuries(state), involves }, []);
  }

  /** The wound term of any NPC with these HP (Core PDF p.187). */
  woundTermsFor({ current, max }: { current: number; max: number }): RollModifier[] {
    return buildAppliedModifiers('skill_check', { wound: woundState(current, max) }, []);
  }

  /** The player's level in a skill, 0 without it (#571). */
  async playerSkillLevel(campaignId: string, skill: string): Promise<number> {
    const state = await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    return skillLookupFromList(this.playerSkillList(campaignId, state))(skill) ?? 0;
  }

  /**
   * POST /api/game/roll with a campaign (#470 Assumption 4). With `statName` the world-state character is required
   * (400), the STAT is read here (integer 1-20, else 409 COMBATANT_STAT_MISSING) and made effective (REF/DEX/MOVE
   * worst armor penalty, MOVE mortal wound, EMP from Humanity). With `roleAbility` (#652) no STAT applies and the rank is
   * the character's own, never the client's `skill` (#504). Either way the `skill_check` providers add the wound term. With `opposed` (#493) the opponent is
   * looked up first, rolls after the player, and `success` says whether the player won. Luck (#494) is spent in one
   * transaction with the dice, after everything that can refuse the roll.
   */
  async characterRoll(
    campaignId: string,
    opts: PlayerCheck & { opposed?: OpposedRequest },
    rng?: RngFn,
  ): Promise<SkillRollResponse> {
    await this.validateCampaign(campaignId);
    const side = opts.opposed && opposedSide(opts.opposed.player_skill, opts.opposed.skill, opts.opposed.side);
    const against = opts.opposed && this.findOpponent(campaignId, opts.opposed, undefined, opts.involves?.some(isSense) ? opts.involves.filter(isSense) : undefined); // #532: how the player speaks or acts is not theirs
    // #626: only who acts is held back, never who defends
    const held = (by: FacedownSide): boolean => against !== undefined && side === (by === 'player' ? 'attacker' : 'defender') && this.fears(campaignId, by, against.who);
    const state = await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    if (against && held('npc')) against.terms.push(fearTerm());
    const roll = this.db.getDatabase().transaction((): SkillRollResponse => {
      const ability = opts.roleAbility ? this.ownAbility(campaignId, state, opts) : undefined;
      const impact = ability && this.impactOf(campaignId, ability.role, opts.roleAbility ? opts.impact : undefined, opts.dv);
      const rollOwn = this.ownRollIn(campaignId, state, { ...opts, ...(ability ? { skill: ability.rank } : {}), ...(impact ? { dv: impact.dv } : {}), afraid: held('player') }, rng);
      const rolled = rollOwn(spendLuck(this.db.getDatabase(), campaignId, opts.luck ?? 0, ability ? { ability: ability.role } : 'skill_check'));
      return impact ? this.impactDone(campaignId, impact, rolled) : rolled;
    })();
    if (!side || !against) return roll;
    const opponent: OpponentRoll = { ...against.info, ...asOpponent('npc', () => resolveSkillRoll(against.stat, against.level, against.terms, undefined, rng)) };
    return { ...roll, success: playerWinsOpposed(side, roll.total, opponent.total), opposed: { side, opponent } };
  }

  /** #504: the Role Ability a check is made with and its rank, as stored: of the campaign's character, or of the world state where there is no such row. Refuses before any die. */
  private ownAbility(campaignId: string, state: WorldState, opts: { role?: CyberpunkRole; interfaceAbility?: InterfaceAbility }): { role: CyberpunkRole; rank: number } {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE campaign_id = ?').get(campaignId) as { data: string } | undefined;
    const record = row ? parseJsonObject(row.data) : state.character;
    if (!record) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    const role = opts.role ?? (opts.interfaceAbility !== undefined ? 'Netrunner' : ownValue(record, 'role'));
    if (!isRole(role) || !hasRole(record, role)) throw new ValidationError(ROLE_RANK_ERRORS.NOT_OWNED);
    if (!hasRoleCheck(role)) throw new ValidationError(ROLE_RANK_ERRORS.NO_CHECK);
    const rank = rankIn(record, role);
    if (rank === null) throw new ConflictError(ROLE_RANK_ERRORS.NOT_SET);
    return { role, rank };
  }

  /** #504: what a Charismatic Impact check is for, with the DV of its audience and the person who is meant. Refuses before any die. */
  private impactOf(campaignId: string, role: CyberpunkRole, req: ImpactRequest | undefined, said: number | undefined): ImpactOutcome | undefined {
    if (role !== IMPACT_ROLE) {
      if (req) throw new ValidationError(IMPACT_ERRORS.ROLE);
      return undefined;
    }
    if (this.encounters.getActive(campaignId)) throw new ConflictError(IMPACT_ERRORS.IN_FIGHT);
    if (!req) return undefined;
    const dv = impactDvs(this.gameDataService.getRoleAbilities())?.[req.audience].dv ?? said;
    if (dv === undefined) throw new ConflictError(IMPACT_ERRORS.NO_DV);
    const out: ImpactOutcome = { act: req.act, audience: req.audience, dv };
    if (req.npc_id === undefined && req.npc === undefined) return out;
    const npcs = this.db.getDatabase().prepare('SELECT id, name, relationship, fan FROM npcs WHERE campaign_id = ?').all(campaignId) as { id: string; name: string; relationship: string; fan: number }[];
    const key = req.npc === undefined ? undefined : dedupNameKey(req.npc);
    const meant = npcs.filter((n) => (req.npc_id !== undefined ? n.id === req.npc_id : dedupNameKey(n.name) === key));
    if (req.npc_id !== undefined && meant.length === 0) throw new NotFoundError('NPC');
    if (meant.length !== 1) return out; // nobody, or several of that name: somebody the app does not know
    const [npc] = meant;
    if (req.act === 'favor' && npc.fan !== 1) throw new ConflictError(IMPACT_ERRORS.NOT_A_FAN);
    return { ...out, npc: { id: npc.id, name: shownName(npc.name), fan: npc.fan === 1, ...(req.act === 'win' && dislikes(npc) ? { dislikes: true as const } : {}) } };
  }

  /** Whoever was won is a fan from now on. Somebody who dislikes the character is not won, whatever was rolled. */
  private impactDone(campaignId: string, impact: ImpactOutcome, roll: SkillRollResponse): SkillRollResponse {
    const { npc } = impact;
    const success = roll.success === true && !npc?.dislikes;
    if (!npc || impact.act !== 'win' || !success) return { ...roll, success, impact };
    this.db.getDatabase().prepare('UPDATE npcs SET fan = 1, updated_at = ? WHERE id = ? AND campaign_id = ?').run(new Date().toISOString(), npc.id, campaignId);
    return { ...roll, success, impact: { ...impact, npc: { ...npc, fan: true } } };
  }

  /**
   * Who the player rolls against (#493): an NPC of the active encounter (by id, else by name, the ones still standing and awake first), then
   * the campaign's NPC record. Their stored STAT and Skill count before the GM's numbers; without a STAT the roll is refused
   * (409, #252), without the Skill it is level 0 (Core PDF p.130). An NPC in a fight rolls with its own wounds, armor
   * and lowered STATs, as in `ownCheck`. Synchronous, no dice.
   */
  private findOpponent(campaignId: string, req: OpposedRequest, refuse: { stat: string; unconscious: string } = { stat: OPPOSED_ERRORS.NO_STAT, unconscious: OPPOSED_ERRORS.UNCONSCIOUS }, involves?: readonly Involves[]): { info: Omit<OpponentRoll, keyof SkillRollResult>; stat: number; level: number; terms: RollModifier[]; who: Opponent; fighter?: CombatantView } {
    const key = req.opponent === undefined ? undefined : dedupNameKey(req.opponent);
    const isThem = (id: string, name: string): boolean => (req.opponent_id !== undefined ? id === req.opponent_id : key !== undefined && dedupNameKey(name) === key);
    const fighters = (this.encounters.getActive(campaignId)?.combatants ?? []).filter((c) => c.kind === 'npc'
      && (isThem(c.id, c.name) || (c.npc_id !== null && c.npc_id === req.opponent_id)));
    const standing = fighters.filter((c) => !c.defeated);
    const fighter = standing.find((c) => !c.unconscious) ?? standing[0] ?? fighters[0];
    if (fighter?.unconscious) throw new ConflictError(refuse.unconscious); // #526
    const records = this.db.getDatabase().prepare('SELECT id, name, stats, skills FROM npcs WHERE campaign_id = ? ORDER BY name, id')
      .all(campaignId) as Array<{ id: string; name: string; stats: string | null; skills: string | null }>;
    const record = records.find((n) => (fighter?.npc_id ? n.id === fighter.npc_id : isThem(n.id, n.name)));
    if (req.opponent_id !== undefined && !fighter && !record) throw new NotFoundError('Opponent');

    const listed = resolveCatalogSkill(buildSkillCatalogMap(this.gameDataService.getAll().skills), req.skill)?.stat;
    const statName = CPR_STATS.find((s) => s === listed) ?? req.stat;
    const recordStats = cleanCombatantStats(record ? parseJsonObject(record.stats) : null);
    const base = (statName && fighter?.stats[statName]) ?? (statName && recordStats[statName]) ?? req.stat_value;
    if (base === undefined) throw new ConflictError(refuse.stat);
    const level = (fighter && opponentLevel(fighter.skills, req.skill))
      ?? (record && opponentLevel(cleanCombatantSkills(parseJsonObject(record.skills)), req.skill)) ?? req.skill_value ?? 0;
    const wound = fighter ? viewWound(fighter) : null;
    return {
      info: { name: shownName(fighter?.name ?? record?.name ?? req.opponent), skill_name: req.skill, ...(statName ? { stat_name: statName } : {}) },
      stat: statName && fighter
        ? effectiveStat(statName, base, { armorPenalty: fighter.armor_penalty, wound, timed: fighter.timed_penalties, injuries: fighter.critical_injuries }) : base,
      level,
      terms: buildAppliedModifiers('skill_check', { combatant: fighter, wound, skill: req.skill, involves }, []),
      who: { row: fighter?.id, npc_id: fighter?.npc_id ?? record?.id, name: fighter?.name ?? record?.name ?? req.opponent ?? '' },
      fighter,
    };
  }

  /** The player's own part of `characterRoll`: reads and refuses first, and gives back the roll itself, which takes the Luck terms. For a roll inside a write of the caller. */
  async ownRoll(campaignId: string, opts: PlayerCheck, rng?: RngFn): Promise<(luck: readonly RollModifier[]) => SkillRollResponse> {
    return this.ownRollIn(campaignId, await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir), opts, rng);
  }

  /** The same with a state that is already read, e.g. inside a write. */
  private ownRollIn(campaignId: string, state: WorldState, opts: PlayerCheck, rng?: RngFn): (luck: readonly RollModifier[]) => SkillRollResponse {
    if (opts.roleAbility) {
      // #564: the Rezzed Boosters of the active run on that Interface Ability (Core PDF p.204)
      const boosts = opts.interfaceAbility !== undefined && state.netrun_state?.active
        ? boosterTerms(state.netrun_state.programs, opts.interfaceAbility, (name) => this.gameDataService.getProgramByName(name))
        : [];
      return (luck) => resolveSkillRoll(0, opts.skill, combineTerms([...this.woundTerms(campaignId, state, opts.involves), ...boosts, ...(opts.afraid ? [fearTerm()] : []), ...opts.terms, ...luck]), opts.dv, rng);
    }
    if (!state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
    const hp = this.getCharacterHp(state);
    const wound = woundState(hp.current, hp.max);
    const gear = opts.skillName === undefined ? { painless: this.gearNow(campaignId, state).painless } : this.ownGear(campaignId, state, opts.skillName, opts.skill, opts.cyberware);
    const applied = buildAppliedModifiers('skill_check', { wound, grappled: this.grappled(campaignId), injuries: this.getInjuries(state), skill: opts.skillName, involves: opts.involves, afraid: opts.afraid, ...gear }, opts.terms);
    const baseStat = CombatService.statOrThrow(this.playerStat(state, opts.statName));
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    const armorPenalty = characterId !== null ? this.inventoryService.getArmorPenalty(characterId) : 0;
    const stat = effectiveStat(opts.statName, baseStat, {
      armorPenalty, wound, humanity: opts.statName === 'EMP' ? this.playerHumanity(campaignId, state) : null,
      body: opts.statName === 'BODY' ? this.bodyEffects(campaignId, state) : [],
      ...this.statShifts(state), injuries: this.mobilityInjuries(campaignId, state),
    });
    return (luck) => ({
      ...resolveSkillRoll(stat, opts.skill + (opts.operator ?? 0), [...applied, ...luck], opts.dv, rng),
      stat_name: opts.statName,
      base_stat: baseStat,
      armor_penalty: armorPenalty,
    });
  }

  // ── Facedowns (#626, Core PDF p.194-195) ─────────────────────────────────

  /** Whether an Action of this combatant against these takes the penalty. */
  private afraid(campaignId: string, by: string, at: readonly string[]): boolean {
    return isAfraid(this.encounters.getActive(campaignId)?.fears, by, at);
  }

  /** The same for somebody who may have no row in a fight: an NPC record, an enemy Netrunner. */
  fears(campaignId: string, by: FacedownSide, who: Opponent): boolean {
    return anyFear(this.encounters.facedowns.read(campaignId).fears, by, who);
  }

  /**
   * One Facedown: COOL + Reputation + 1d10 on both sides, a tie changes nothing. The player starts one against somebody in the fight, once for each
   * of them; else the GM's newest message calls it, once. It takes no Action and no Luck. Whoever loses is held back from then on, unless they back
   * down, and until they have defeated the other. Every refusal comes before the dice.
   */
  async facedown(campaignId: string, req: FacedownRequest, modifiers: readonly RollModifier[] = [], rng?: RngFn): Promise<Facedown> {
    await this.validateCampaign(campaignId);
    const state = await readJson<WorldState>(this.getWorldStatePath(campaignId), DEFAULT_WORLD_STATE, this.dataDir);
    return this.db.getDatabase().transaction((): Facedown => {
      this.assertPlayerAwake(campaignId, state);
      const { facedowns } = this.encounters;
      const stored = facedowns.read(campaignId);
      let call: FacedownCall | undefined;
      let row: string | undefined;
      let done = stored.done;
      if ('message_id' in req) {
        const message = this.newestGmMessage(campaignId);
        if (message?.id !== req.message_id) throw new ConflictError(FACEDOWN_ERRORS.NOT_NEWEST);
        call = readFacedownCall(message.content) ?? undefined;
        if (!call) throw new ConflictError(FACEDOWN_ERRORS.NO_CALL);
        if (servicePast(stored.done, message)) throw new ConflictError(FACEDOWN_ERRORS.DONE);
        done = { message_id: message.id, at: new Date().toISOString() };
      } else {
        const view = this.encounters.getActive(campaignId)?.combatants.find((c) => c.id === req.opponent_id);
        if (!view) throw new NotFoundError('Opponent');
        if (view.kind === 'player') throw new ConflictError(FACEDOWN_ERRORS.SELF);
        if (stored.decided?.includes(view.id)) throw new ConflictError(FACEDOWN_ERRORS.DECIDED);
        row = view.id;
      }
      const against = this.findOpponent(campaignId, {
        skill: 'Facedown', stat: 'COOL', stat_value: call?.cool, ...(row ? { opponent_id: row } : { opponent: call!.opponent }),
      }, { stat: FACEDOWN_ERRORS.NO_COOL, unconscious: FACEDOWN_ERRORS.UNCONSCIOUS });
      const { fighter, who } = against;
      const own = this.playerRow(campaignId);
      for (const c of [fighter, own]) if (c) CombatService.liveOrThrow(c);
      if (fighter && fighter.defense_spot !== null) throw new ConflictError(FACEDOWN_ERRORS.DEFENSE);
      const reputation = { player: signedReputation(readReputation(state.reputation)), npc: fighter?.reputation ?? call?.reputation ?? 0 };
      const mine = this.ownRollIn(campaignId, state, { statName: 'COOL', skill: reputation.player, terms: modifiers, afraid: this.fears(campaignId, 'player', who) }, rng)([]);
      const terms = this.fears(campaignId, 'npc', who) ? [...against.terms, fearTerm()] : against.terms;
      const theirs = asOpponent(fighter?.id ?? 'npc', () => resolveSkillRoll(against.stat, reputation.npc, terms, undefined, rng));

      const outcome = outcomeOf(mine.total, theirs.total);
      const at = new Date().toISOString();
      const name = cleanName(who.name) || against.info.name; // as it is written, since a fear outside a fight goes by the name
      const last: Facedown = {
        id: randomUUID(), name, player: facedownRoll(mine), opponent: facedownRoll(theirs), outcome, at,
        ...('message_id' in req ? { message_id: req.message_id } : {}), ...(outcome === 'tie' ? {} : { fear_id: randomUUID() }),
      };
      const loser = loserOf(last);
      facedowns.write(campaignId, {
        ...stored, ...(done ? { done } : {}), last,
        ...(loser ? {
          fears: addFear(stored.fears, { id: last.fear_id!, by: loser, name, ...(who.npc_id ? { npc_id: who.npc_id } : {}), ...(who.row ? { row: who.row } : {}), at }),
          ...(who.row ? { decided: [...new Set([...(stored.decided ?? []), who.row])] } : {}),
        } : {}),
      });
      return last;
    })();
  }

  /** What the loser of the last Facedown does. Said once; who says nothing stands firm. */
  async facedownChoice(campaignId: string, req: ChoiceRequest): Promise<FacedownView> {
    const { choice } = req;
    return this.changeFacedowns(campaignId, (stored) => {
      const { last } = stored;
      if (!last || choosesNow(stored) !== req.by || (req.by === 'player' ? req.id !== last.id : dedupNameKey(req.name) !== dedupNameKey(last.name))) throw new ConflictError(FACEDOWN_ERRORS.NO_CHOICE);
      return {
        ...stored, last: { ...last, choice, chosen_at: new Date().toISOString() },
        fears: stored.fears.map((f) => (f.id === last.fear_id && choice === 'back_down' ? { ...f, backed_down: true as const } : f)),
      };
    });
  }

  /** Somebody defeated the opponent who held them back: by hand, or as the GM tells it. Of several of one name the newest entry goes. */
  async facedownOver(campaignId: string, over: OverRequest): Promise<FacedownView> {
    return this.changeFacedowns(campaignId, (stored) => {
      const gone = 'fear_id' in over ? stored.fears.find((f) => f.id === over.fear_id)
        : stored.fears.filter((f) => f.by === over.winner && dedupNameKey(f.name) === dedupNameKey(over.name)).at(-1);
      if (!gone) throw new ConflictError(FACEDOWN_ERRORS.NOT_AFRAID);
      return { ...stored, fears: stored.fears.filter((f) => f !== gone) };
    });
  }

  private async changeFacedowns(campaignId: string, step: (stored: FacedownState) => FacedownState): Promise<FacedownView> {
    await this.validateCampaign(campaignId);
    return this.db.getDatabase().transaction(() => {
      const next = step(this.encounters.facedowns.read(campaignId));
      this.encounters.facedowns.write(campaignId, next);
      return facedownView(next);
    })();
  }

  // ── Grab, Grapple, Choke, Throw, Human Shield (#526, Core PDF p.128-129, p.177-178, p.184-185, FAQ p.4) ──

  /** One change of the fight and the world-state together; a refusal or an error leaves both as they were. */
  private async inUnit<T>(campaignId: string, unit: (state: WorldState) => T): Promise<T> {
    await this.validateCampaign(campaignId);
    let answer: { result: T } | undefined;
    await updateJson<WorldState>(this.getWorldStatePath(campaignId), (state) => this.db.getDatabase().transaction(() => {
      if (!this.encounters.getActive(campaignId)) throw new NotFoundError('Encounter');
      answer = { result: unit(state) };
      return this.validateAndWrite(state);
    })(), DEFAULT_WORLD_STATE, this.dataDir);
    return answer!.result;
  }

  /** Hands that are free for a Grab. A weapon does not count: it can be let go at any time (p.127). */
  private handsFor(campaignId: string, state: WorldState, view: CombatantView): number {
    const characterId = view.kind === 'player' ? this.campaignManager.getCampaignCharacterId(campaignId) : null;
    if (characterId !== null) return this.inventoryService.freeHands(characterId, this.getInjuries(state));
    return npcHands(view.kind === 'player' ? { ...view, critical_injuries: this.getInjuries(state) } : view);
  }

  /** #532: the hands somebody has, whatever they hold; without `view` the character's. */
  private armsOf(campaignId: string, state: WorldState, view?: CombatantView): number {
    const characterId = view?.kind === 'npc' ? null : this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId !== null) return this.inventoryService.arms(characterId, this.getInjuries(state));
    return handsFree([], false, view?.kind === 'npc' ? view.critical_injuries : this.getInjuries(state));
  }

  /** What a Grab for an object is after, and what winning it does. The attacker gets no item from it: what they do with it is the GM's (#498). Their own comes back into their hand. */
  private grabItem(campaignId: string, attacker: CombatantView, target: CombatantView, item: string | undefined): () => string {
    if (item === undefined) throw new ValidationError(GRAPPLE_ERRORS.ITEM);
    const gone = () => new ConflictError(GRAPPLE_ERRORS.NOT_IN_HAND);
    const named = { ranged: 'Ranged weapon', melee: 'Melee weapon', shield: 'Shield' };
    const kind = (['ranged', 'melee', 'shield'] as const).find((k) => item === k || item === `own:${k}`);
    if (kind !== undefined) {
      const own = item !== kind;
      const owner = own ? attacker : target;
      if (owner.kind !== 'npc') throw gone();
      const held = kind === 'shield' ? owner.shield : owner.weapons?.[kind];
      if (own ? held?.taken_by !== target.id : !held || (kind === 'shield' ? owner.shield!.kind !== undefined || !owner.shield!.in_hand : owner.weapons![kind].dropped || owner.weapons![kind].none)) throw gone();
      if (own && kind === 'shield' && owner.shield?.kind) throw new ConflictError(GRAPPLE_ERRORS.SHIELD);
      return () => {
        this.encounters.moveNpcItem(campaignId, owner.id, kind, own ? null : attacker.id);
        return named[kind];
      };
    }
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId === null) throw gone();
    if (target.kind === 'player') {
      if (!this.inventoryService.isHeld(characterId, item)) throw gone();
      return () => this.inventoryService.dropHeld(characterId, item, attacker.id);
    }
    if (attacker.kind !== 'player' || !this.inventoryService.isTakenBy(characterId, item, target.id)) throw gone();
    if (this.inventoryService.isShieldRow(characterId, item) && (attacker.shield || this.inventoryService.hasShieldOut(characterId))) throw new ConflictError(GRAPPLE_ERRORS.SHIELD);
    return () => this.inventoryService.takeBack(characterId, item);
  }

  /**
   * A Grab (p.177): an Action with a free hand, DEX + Brawling + 1d10 of both; the defender wins a tie. Winning it holds the target in a
   * Grapple, takes something out of their hand, or frees somebody from the Grapple the target holds. Who is Unconscious cannot resist.
   * Every refusal comes before the Action, the Luck and the dice. RNG order: attacker, target.
   */
  grab(campaignId: string, req: GrabRequest, rng?: RngFn): Promise<GrabResult> {
    return this.inUnit(campaignId, (state) => {
      const { attackerId, targetId, goal } = req;
      if (attackerId === targetId) throw new ConflictError(GRAPPLE_ERRORS.SELF);
      if ((goal === 'take') !== (req.item !== undefined)) throw new ValidationError(GRAPPLE_ERRORS.ITEM);
      const [attacker, target] = [this.inFight(campaignId, attackerId), this.inFight(campaignId, targetId)];
      for (const c of [attacker, target]) {
        CombatService.liveOrThrow(c);
        if (c.defense_spot !== null) throw new ConflictError(GRAPPLE_ERRORS.DEFENSE);
        if (c.kind === 'player' && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      }
      if (req.luck && attacker.kind !== 'player') throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
      if (attacker.unconscious) throw new ConflictError(GRAPPLE_ERRORS.UNCONSCIOUS);
      if (target.stasis) throw new ConflictError(STASIS_ERRORS.INSIDE); // #540
      if (goal === 'hold' && (attacker.grapple || target.grapple)) throw new ConflictError(GRAPPLE_ERRORS.BUSY);
      if (goal === 'break' && target.grapple?.role !== 'attacker') throw new ConflictError(GRAPPLE_ERRORS.NOTHING_TO_BREAK);
      if (this.handsFor(campaignId, state, attacker) < 1) throw new ConflictError(GRAPPLE_ERRORS.NO_HAND);
      const take = goal === 'take' ? this.grabItem(campaignId, attacker, target, req.item) : null;
      const brawl = { stat: 'DEX', skill: 'Brawling' } as const;
      const hurtHand = grabHurtHand(this.armsOf(campaignId, state, attacker), attacker.kind === 'player' ? this.getInjuries(state) : attacker.critical_injuries);
      const mine = this.ownPool(campaignId, state, attacker, brawl, req.modifiers, [targetId], hurtHand ? ['hand'] : []);
      // #528: nor can who does not sense it
      const theirs = target.unconscious || this.encounters.unseen(campaignId).includes(targetId) ? undefined : this.ownPool(campaignId, state, target, brawl);
      if (mine === null || theirs === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);

      this.encounters.takeAction(campaignId, attackerId, goal === 'break' ? undefined : [targetId], req.turn);
      const luck = spendLuck(this.db.getDatabase(), campaignId, req.luck ?? 0, 'skill_check');
      const roll = CombatService.rollOwn({ ...mine, terms: [...mine.terms, ...luck] }, rng);
      const opponent = theirs && asOpponent(targetId, () => CombatService.rollOwn(theirs, rng));
      const won = opponent === undefined || playerWinsOpposed('attacker', roll.total, opponent.total);
      if (won) this.encounters.wakeSleeper(campaignId, targetId); // #600: a touch
      const result: GrabResult = { attacker_id: attackerId, target_id: targetId, goal, won, roll, ...(opponent ? { opponent } : {}) };
      if (won && goal === 'hold') this.encounters.startGrapple(campaignId, attackerId, targetId);
      else if (won && goal === 'break') this.encounters.endGrapple(campaignId, targetId);
      else if (won) result.item = take!();
      req.commit?.(result);
      return result;
    });
  }

  /**
   * What the attacker in a Grapple does without a roll, each an Action (p.178, p.184): a Choke or a Throw deals their BODY straight to HP,
   * a Human Shield puts the target in front of them. Letting go is free; dropping the body of a dead Human Shield is an Action.
   */
  grappleAct(campaignId: string, id: string, act: GrappleAct, rng?: RngFn): Promise<GrappleResult> {
    return this.inUnit(campaignId, (state) => {
      this.encounters.assertNoReaction(campaignId); // #787: letting go takes no Action
      const me = this.inFight(campaignId, id);
      CombatService.liveOrThrow(me);
      if (me.kind === 'player' && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      const result: GrappleResult = { combatant_id: id, act };
      if (act === 'drop_body') {
        if (me.shield?.kind !== 'corpse') throw new ConflictError(GRAPPLE_ERRORS.NO_CORPSE);
        this.encounters.takeAction(campaignId, id);
        this.encounters.dropCorpse(campaignId, id);
        return result;
      }
      if (me.grapple?.role !== 'attacker') throw new ConflictError(GRAPPLE_ERRORS.NOT_ATTACKER);
      if (act === 'release') {
        this.encounters.endGrapple(campaignId, id);
        return result;
      }
      const target = this.inFight(campaignId, me.grapple.other);
      if (act === 'human_shield') {
        const characterId = me.kind === 'player' ? this.campaignManager.getCampaignCharacterId(campaignId) : null;
        if (me.grapple.human_shield || me.shield?.in_hand || (characterId !== null && this.inventoryService.hasShieldOut(characterId))) throw new ConflictError(GRAPPLE_ERRORS.SHIELD);
        const body = Math.min(COMBATANT_LIMITS.stat[1], this.bodyOf(campaignId, state, target));
        this.encounters.takeAction(campaignId, id);
        this.encounters.wakeSleeper(campaignId, target.id); // #600
        this.encounters.equipHumanShield(campaignId, id, body);
        return result;
      }
      const damage = this.bodyOf(campaignId, state, me);
      const before = this.hpOrThrow(state, target);
      this.encounters.takeAction(campaignId, id, [target.id]);
      const choke = act === 'choke';
      if (!choke) {
        this.encounters.endGrapple(campaignId, id);
        result.target = this.throwDown(campaignId, state, target, damage, rng);
        return result;
      }
      result.target = this.takes(campaignId, state, target, { kind: 'direct', damage: { amount: damage }, chokes: true }, rng).took;
      result.chokes = this.encounters.countChoke(campaignId, id);
      if (chokeSpares(before, damage) || result.chokes >= KNOCKOUT_CHOKES) {
        this.encounters.setUnconscious(campaignId, target.id, true);
        result.unconscious = true;
      }
      return result;
    });
  }

  private bodyOf(campaignId: string, state: WorldState, view: CombatantView): number {
    const body = view.kind === 'player' ? this.playerBody(campaignId, state) : view.stats.BODY;
    if (body === null || body === undefined) throw new ConflictError(GRAPPLE_ERRORS.NO_BODY);
    return body;
  }

  private hpOrThrow(state: WorldState, view: CombatantView): number {
    if (view.kind === 'player' ? !state.character : view.hp === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);
    return view.kind === 'player' ? this.getCharacterHp(state).current : view.hp!.current;
  }

  /** A hit without an attack roll, and what is said of it. Same terms as `land`. */
  private takes(campaignId: string, state: WorldState, target: CombatantView, hit: Extract<HitInput, { kind: 'direct' | 'brain' }>, rng?: RngFn): { took: NonNullable<GrappleResult['target']>; injury?: ActiveCriticalInjury } {
    const before = this.hpOrThrow(state, target);
    const { hp_after, death_save_required, stabilization_lost, damage, aimed_injury, dropped_by_injury } = this.land(campaignId, state, target, hit, rng);
    return {
      took: {
        id: target.id, name: target.name, damage: hit.damage.amount + (damage?.bonus_damage ?? 0), hp_before: before, hp_after, death_save_required,
        ...(stabilization_lost ? { stabilization_lost: true as const } : {}), ...(dropped_by_injury ? { dropped_by_injury } : {}),
      },
      injury: aimed_injury,
    };
  }

  /** The Throw of p.178: BODY straight to HP, and Prone. */
  private throwDown(campaignId: string, state: WorldState, target: CombatantView, body: number, rng?: RngFn): NonNullable<GrappleResult['target']> {
    const { took } = this.takes(campaignId, state, target, { kind: 'direct', damage: { amount: body } }, rng);
    this.encounters.setProne(campaignId, target.id, true);
    return took;
  }

  // ── Martial Arts Special Moves (#527, Core PDF p.179-181, FAQ p.4-5) ──

  /** Refuses a Special Move that cannot be tried (`moveProblem`), else its catalog row and the injury it gives. Changes nothing. */
  private moveReady(campaignId: string, state: WorldState, me: CombatantView, target: CombatantView, { id, moved, head, side }: { id: SpecialMoveId; moved?: boolean; head?: boolean; side?: InjurySide }): { row: SpecialMoveRow; named?: ActiveCriticalInjury } {
    if (me.defense_spot !== null) throw new ConflictError(MOVE_ERRORS.BY_DEFENSE);
    const row = this.gameDataService.getSpecialMoves().find((r) => r.move === id);
    const form = formSkill(id);
    const own = me.kind === 'player' ? this.characterSide(campaignId, state, me) : npcSide(me);
    const level = own.skills(form) ?? 0;
    const problem = moveProblem(id, {
      row, log: me.turn_log, canMove: me.can_move, moved: moved === true,
      level: level + (chipTerm(own.chips ?? [], form, level)?.value ?? 0),
      stat: row?.requires && this.ownPool(campaignId, state, me, { stat: row.requires.stat, skill: form })?.stat,
      target: { id: target.id, defense: target.defense_spot !== null, vehicle: target.vehicle !== undefined },
      heldBy: me.grapple?.role === 'defender' ? me.grapple.other : null,
    });
    if (problem !== null) throw new ConflictError(problem);
    const name = head ? row!.head_injury : row!.injury;
    if (name === undefined) return { row: row! };
    const injury = this.injuryRows().find((r) => r.location === (head ? 'head' : 'body') && r.name.toLowerCase() === name.toLowerCase());
    if (!injury) throw new ConflictError(MOVE_ERRORS.NO_INJURY);
    const suffered = target.kind === 'player' ? this.getInjuries(state) : target.critical_injuries;
    if (side && !openSides(injury.name, suffered).includes(side)) throw new ConflictError(INJURY_ERRORS.SIDE_TAKEN); // #533
    return { row: row!, named: { ...CombatService.injuryRecord(injury), ...(side ? { side } : {}) } };
  }

  /** What a strike adds to the attack; also its last check, on the rows of the atomic unit. */
  private strikeInjury(campaignId: string, state: WorldState, me: CombatantView, target: CombatantView, req: AttackRequest): ActiveCriticalInjury | undefined {
    return req.move && this.moveReady(campaignId, state, me, target, { ...req.move, head: req.location === 'head' }).named;
  }

  /**
   * A Special Move. A strike is the whole Attack Action and an attack like any other (`resolveAttack`); a combination or a Grab Escape takes no
   * Action, a Counter Throw one: DEX + the form + 1d10 against the move's DV, once per Turn, also when it fails. Every refusal comes before
   * the Action, the Luck and the dice.
   */
  async specialMove(campaignId: string, req: SpecialMoveRequest, rng?: RngFn): Promise<SpecialMoveResult> {
    const { attackerId, targetId, move, head, modifiers, luck } = req;
    const said = { move, attacker_id: attackerId, target_id: targetId };
    if (attackerId === targetId) throw new ValidationError(ENCOUNTER_ERRORS.SAME_COMBATANT);
    if (head && SPECIAL_MOVES[move].needs.every((n) => n !== 'head_injury')) throw new ValidationError(MOVE_ERRORS.HEAD);
    if (isStrike(move)) {
      await this.validateCampaign(campaignId);
      const encounterId = this.encounters.getActive(campaignId)?.id;
      if (encounterId === undefined) throw new NotFoundError('Encounter');
      return { ...said, strike: await this.resolveAttack(campaignId, {
        encounterId, attackerId, targetId, location: head ? 'head' : 'body', attackKind: 'martial_arts', dodge: false, interpose: req.interpose, noGlass: req.noGlass, modifiers, luck, move: { id: move, moved: req.moved === true },
      }, rng) };
    }
    if (req.interpose) throw new ValidationError(MOVE_ERRORS.NO_SHIELD);
    if (req.noGlass) throw new ValidationError(MOVE_ERRORS.NO_GLASS); // #593: like a Grab, these go by who is within reach
    return this.inUnit(campaignId, (state) => {
      const [me, target] = [this.inFight(campaignId, attackerId), this.inFight(campaignId, targetId)];
      for (const c of [me, target]) {
        CombatService.liveOrThrow(c);
        if (c.kind === 'player' && !state.character) throw new ValidationError(ENCOUNTER_ERRORS.NO_CHARACTER);
      }
      if (luck && me.kind !== 'player') throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
      const { row, named } = this.moveReady(campaignId, state, me, target, { id: move, side: req.side });
      const body = move === 'counter_throw' ? this.bodyOf(campaignId, state, me) : 0;
      if (target.stasis) throw new ConflictError(STASIS_ERRORS.INSIDE); // #540
      if (move !== 'armor_breaking') this.hpOrThrow(state, target);
      const pool = this.ownPool(campaignId, state, me, { stat: 'DEX', skill: formSkill(move) }, modifiers, [targetId]);
      if (pool === null) throw new ConflictError(ENCOUNTER_ERRORS.COMBATANT_STAT_MISSING);

      if (SPECIAL_MOVES[move].kind === 'action') this.encounters.takeAction(campaignId, attackerId, [targetId]);
      this.encounters.useMove(campaignId, attackerId, move);
      const spent = spendLuck(this.db.getDatabase(), campaignId, luck ?? 0, 'skill_check');
      const roll = CombatService.rollOwn({ ...pool, terms: [...pool.terms, ...spent] }, rng);
      const result: SpecialMoveResult = { ...said, roll, dv: row.dv!, success: checkAgainstDV(roll.total, row.dv!) };
      if (!result.success) return result;
      this.encounters.wakeSleeper(campaignId, target.id); // #600
      if (move === 'armor_breaking') return { ...result, ablated: this.ablateWorn(campaignId, state, target, row.ablate!) };
      if (me.grapple?.other === target.id) this.encounters.endGrapple(campaignId, attackerId);
      if (move === 'counter_throw') return { ...result, target: this.throwDown(campaignId, state, target, body, rng) };
      const { took, injury } = this.takes(campaignId, state, target, { kind: 'direct', damage: { amount: 0 }, named }, rng);
      return { ...result, target: took, ...(injury ? { injury } : {}) };
    });
  }

  /** All worn armor of somebody loses SP: every worn piece once, of a character without an inventory what the sheet says. */
  private ablateWorn(campaignId: string, state: WorldState, target: CombatantView, by: number): ArmorSpChange[] {
    if (target.kind === 'npc') return this.encounters.ablateWorn(campaignId, target.id, by);
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (characterId !== null) return this.inventoryService.ablateWorn(characterId, by);
    return this.armorSources(campaignId, state).sources.flatMap((s): ArmorSpChange[] => {
      const stored = (state.character!.armor as Record<string, { current: number } | undefined> | undefined)?.[`${s.covers[0]}_sp`];
      if (!stored || s.current <= 0) return [];
      stored.current = Math.max(0, s.current - by);
      return [{ inventory_id: null, name: s.name, sp_before: s.current, sp_after: stored.current }];
    });
  }

  /** #594: an NPC clears the jam of a weapon on the mount of the vehicle they are in: their Action, when there was one. */
  async clearJamAs(campaignId: string, combatantId: string, inventoryId: string): Promise<ClearJamResult> {
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    return this.workAs(campaignId, combatantId, () => (characterId ? this.inventoryService.vehicleWeaponOf(characterId, inventoryId) : null), () => this.inventoryService.clearJam(characterId!, inventoryId), (done) => done.was_jammed);
  }

  /** POST /api/game/clear-jam (#470): clear one weapon row's jam; no campaign character -> 404 like a foreign row. */
  async clearJam(campaignId: string, inventoryId: string): Promise<ClearJamResult> {
    await this.validateCampaign(campaignId);
    const characterId = this.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) throw new NotFoundError('Inventory item');
    this.assertCanWork(campaignId, this.inventoryService.vehicleWeaponOf(characterId, inventoryId));
    return this.inventoryService.clearJam(characterId, inventoryId);
  }
}
