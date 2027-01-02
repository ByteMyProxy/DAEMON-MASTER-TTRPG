import type { ImpactOutcome } from '../rules/charismaticImpact.js';
import type { Driving, OnTop } from '../combat/driving.js';
import type { VehicleView, WindowHit } from '../data/vehicleState.js';
import type { GlassView, VehicleMark } from '../combat/vehicleTarget.js';
import type { FrameView } from '../data/linearFrame.js';
import type { TraumaTier } from '../rules/traumaTeam.js';
import type { HazardIntensity } from './gamedata.js';
import type { DoseKind, Drugged } from '../combat/doses.js';
import type { Exposure, ExposureDone } from '../combat/exposure.js';
import type { Stasis, StasisKind } from '../combat/stasis.js';
import type { DrugEffects } from '../rules/drugEffects.js';
import type { ActiveDrug, AirhypoView, Dosed, DrugDose, StreetDrugView } from '../rules/streetDrugs.js';
import type { HazardName } from '../combat/hazards.js';
import type { HospitalView } from '../rules/services.js';
import type { LivingEvent } from '../rules/livingEvents.js';
import type { AttackBonusView } from '../data/attackBonus.js';
import type { Rof, TurnAction } from '../combat/attackAction.js';
import type { HarvestRecord } from '../rules/harvest.js';
import type { ActiveCriticalInjury } from './character.js';
import type { AreaMode } from '../combat/fireModes.js';
import type { ShotLimits } from '../combat/exoticRules.js';
import type { DeathCause } from '../combat/dying.js';
import type { CareSkill } from '../combat/care.js';
import type { InjuredCyberware } from '../data/cyberwareCondition.js';
import type { SpecialMoveId, TurnLog } from '../combat/specialMoves.js';
import type { EnemyTurnView } from '../combat/enemyTurn.js';
import type { FacedownView, FearPair } from '../combat/facedown.js';
import type { AmbushState } from '../combat/ambush.js';
import type { AttackKind, TreatmentKind, WoundState } from '../combat/rules.js';
import type { CprStat, DefenseMode } from '../combat/combatants.js';
import type { WeaponQuality } from '../combat/derivedStats.js';
import type { TimedPenalty } from '../combat/timedPenalties.js';
import type { RollModifier } from '../dice/modifiers.js';
import type { OpposedSide } from '../dice/opposed.js';
import type { SpeedwareView } from '../data/speedware.js';
import type { RepairJob, RepairRule, RepairSkill, RepairView } from '../data/itemRepair.js';
import type { PoliceView } from '../combat/corpPolice.js';

/** Encounter attacks: `rollResult` against `dv`. */
export interface AttackResolution {
  hit: boolean;
  rollResult: number;   // final total (backwards-compat)
  dv: number;
  critical: boolean;
  fumble?: boolean;
  d10Roll?: number;
  stat?: number;
  skill?: number;
  modifier?: number;   // sum of applied_modifiers (back-compat)
  /** #468: the named terms applied to the attacker's pool, in order. */
  applied_modifiers?: RollModifier[];
  explodingD10?: number;
  penaltyD10?: number;
  weapon_jammed?: boolean;
  /** #599: this is the second chance of a Smart round (Core PDF p.347); the roll that missed, and what it had to beat. */
  second_chance?: { first: number; dv: number };
  /** #470: the worst worn-armor penalty already applied to the attacker's STAT (#649: for an NPC only when non-zero). */
  armor_penalty?: number;
}

/** #472 hit kinds: only `attack` reads armor and the Critical Injury / Mortally Wounded rules. */
export type HitKind = 'attack' | 'direct' | 'brain';

export interface DamageBreakdown {
  raw_damage: number;
  armor_sp: number;
  sp_after_ablation: number;
  penetrating_damage: number;   // damage through SP after the hit-location multiplier (bonus excluded)
  /** Hit location; absent for a non-attack hit (#472 `direct`/`brain`: no SP, no multiplier). */
  location?: 'head' | 'body';
  /** #472: `attack` (SP, ablation, head x2, crits, Mortally Wounded), `direct` or `brain` (HP only). */
  kind?: HitKind;
  armor_lowered?: true;         // #603: no damage; the hit only takes SP off the armor (`ablated`, `sp_after_ablation`)
  armor_ignored?: true;         // #602: the weapon ignores armor this weak; it keeps its SP
  effective_sp?: number;        // SP used for this hit (half, rounded up, for melee / Martial Arts)
  multiplier?: number;          // 1, or 2 / 3 for an Aimed Shot to the head
  bonus_damage?: number;        // 5 per Critical Injury of the hit: 0, 5 or 10 (#521); never multiplied, never ablates
  attack_kind?: AttackKind;   // attacks only
  /** Name of the inventory source that set the SP (#270); null without one or in world-state (legacy) mode. */
  armor_source?: string | null;
  /** Inventory armor rows ablated by this hit (#270); empty when nothing got through or in legacy mode. */
  ablated?: ArmorSpChange[];
}

/** One armor row whose current SP changed (ablation, rest recovery, repair; #270). */
export interface ArmorSpChange {
  /** Null for an NPC combatant's armor (#272: no inventory row). */
  inventory_id: string | null;
  name: string;
  /** #613: which part, for a piece that covers head and body. */
  location?: 'head' | 'body';
  sp_before: number;
  sp_after: number;
}

/** One armor SP source reported by combat status (#270): one per location of a piece (#613). */
export interface ArmorSourceSummary {
  inventory_id: string | null;
  name: string;
  kind: 'worn' | 'cyberware' | 'legacy' | 'npc';
  covers: Array<'head' | 'body'>;
  current: number;
  max: number;
}

export interface CombatResult {
  /** #590: the target is a vehicle: the HP here are its SDP. */
  vehicle?: { destroyed: boolean };
  attack: AttackResolution;
  damage?: DamageBreakdown;
  hp_before: number;
  hp_after: number;
  /** Rolled on the Injury Table; two when double sixes hit somebody Mortally Wounded (#530). Absent without any. */
  critical_injuries?: ActiveCriticalInjury[];
  /** #521: the leg an Aimed Shot broke; #527: the injury a strike of Martial Arts always gives. */
  aimed_injury?: ActiveCriticalInjury;
  /** #527: which Special Move this attack was, and that it put the target Prone. */
  special_move?: SpecialMoveId;
  prone?: true;
  /** #521: what the target lost hold of. */
  dropped?: { name: string };
  /** #533: what fell because of a Critical Injury to the hand or arm. */
  dropped_by_injury?: string[];
  death_save_required: boolean;
  /** #528: a silent weapon from a perfect ambush: the Death Save fails at once. */
  death_save_failed?: true;
  /** #528: the target did not sense this attack. */
  unseen?: true;
  weapon_jammed?: boolean;
  /** #470: the inventory row that holds the jam (a stacked row splits one jammed unit off). */
  jammed_inventory_id?: string;
  /** Present only when the hit was interposed with a shield (issue #286). */
  shield?: ShieldInterposeResult;
  /** #526: the person the target held in the way took the hit instead. */
  human_shield?: HumanShieldHit;
  /** #593: the bulletproof glass of their vehicle took the hit instead. */
  window?: WindowHit;
  /** #472: true when this hit damaged a stabilized player, which cleared `stabilized`; absent otherwise. */
  stabilization_lost?: boolean;
  /** Encounter attacks (#272): how the defender resisted; `attack.dv` is the threshold beaten (DV or defense total). */
  defense?: DefenseResolution;
  attacker_id?: string;
  target_id?: string;
  target_kind?: CombatantKind;
  /** #582: the target's check against what the hit carries, instead of damage. */
  resist?: ResistOutcome;
  /** #773: the hit set the target on fire: HP at the end of each of their Turns. */
  ignited?: number;
  /** #598: the weapon deals no damage, so the GM says what the hit does. */
  gm_effect?: true;
  /** #603: a stun weapon left the target Unconscious at 1 HP. */
  unconscious?: true;
  /** #601: what the hit does cannot reach a Defense. */
  no_effect?: true;
  /** #601: what the shot did to the shooter. `protected`: their ears or eyes are; `open`: nobody knows, the GM's. Else `hp_after`, and `suffered` unless both sides are hurt already. */
  shooter?: { injury: string; protected?: true; open?: true; suffered?: string; hp_after?: number; stabilization_lost?: true };
  /** #552: the hit carried this poison instead of the weapon's damage. Without `resist`: nothing alive was hit, or the GM settles it. */
  coated_with?: string;
  /** #611: the dose the Airhypo gave. */
  dosed?: Dosed;
  /** #611: the dose went into the shield, and is used up. */
  dose_wasted?: string;
  /** #497: the weapon is out of the attacker's hands now, or the grenade in `ammo` is used up. */
  thrown?: true;
  /** #520: the dice of an unarmed attack, by the attacker's BODY. */
  damage_dice?: string;
  /** #553, #522: the round that was fired, also on a miss. `gm`: it does more than the server works out; `left`: in the magazine. */
  ammo?: { name: string; gm?: true; left?: number };
  /** #271: a burst; `times`: what its dice were multiplied by, on a hit. */
  autofire?: { rounds: number; max: number; times?: number };
  /** #519: the entry of the range table a ranged attack was made on (`dv`: what a target that does not dodge defends with). */
  range?: { weapon: string; from: number; to: number; dv: number };
}

/** #271: what an area attack did to one combatant. */
export interface AreaTargetResult extends Pick<CombatResult, 'vehicle' | 'damage' | 'unconscious' | 'resist' | 'no_effect' | 'ignited' | 'critical_injuries' | 'aimed_injury' | 'dropped_by_injury' | 'stabilization_lost' | 'defense' | 'hp_before' | 'hp_after' | 'death_save_required'> {
  target_id: string;
  target_kind: CombatantKind;
  name: string;
  /** Out of the area in time: nothing happened to them. */
  dodged?: true;
  /** #524: the HP the cover had and has; as long as some are left, whoever is behind it is unhurt. */
  cover?: { hp: number; left: number };
  /** #525: they put their shield in the way. A blast that destroys it hurts them as well. */
  shield?: ShieldInterposeResult;
  /** #526 */
  human_shield?: HumanShieldHit;
  /** #593: a blast that breaks it hurts them as well. */
  window?: WindowHit;
  /** #524: a blast without damage against somebody in cover, or any against somebody behind a Human Shield (#526): whether it reaches them is the GM's to say. */
  open?: true;
}

/** #271: `POST /api/game/area-attack`: one attack roll, one roll of the damage, everybody in the area. */
export interface AreaAttackResult extends Pick<CombatResult, 'attack' | 'ammo' | 'gm_effect' | 'shooter' | 'weapon_jammed' | 'jammed_inventory_id' | 'range' | 'thrown'> {
  area: AreaMode;
  attacker_id: string;
  /** As rolled, the same for everybody; absent when the attack missed. */
  damage_rolls?: number[];
  /** Empty when the attack missed. */
  targets: AreaTargetResult[];
  /** #524: a blast that missed: the GM says where it lands, and then it hurts who is there. */
  waiting?: BlastView;
  /** #524: that blast, now that somebody has said who is in it. */
  placed?: true;
}

/** #523: one roll of Suppressive Fire, as `poolBreakdown` prints it. */
export interface SuppressionRoll extends Pick<AttackResolution, 'd10Roll' | 'explodingD10' | 'penaltyD10' | 'applied_modifiers'> {
  stat: number;
  skill: number;
  total: number;
}

/** #523: `POST /api/game/area-attack` with `mode: 'suppressive'`: the shooter's one roll against everybody's own. Hurts nobody. */
export interface SuppressionResult extends Pick<CombatResult, 'ammo'> {
  suppression: SuppressionRoll;
  attacker_id: string;
  /** `open`: nobody knows their WILL, so the GM says what they do. `must_take_cover`: they lost. */
  targets: { target_id: string; name: string; roll?: SuppressionRoll; open?: true; must_take_cover: boolean }[];
}

/** #582: a check against a poison and the like. Without `total` the target's STAT or the skill is unknown: the GM's to settle. */
export interface ResistOutcome {
  dv: number;
  skill: string;
  dice?: { count: number; sides: number };
  /** #773: Critical Injuries for a minute instead of dice: asked for, or once failed what became of each. */
  injuries?: string[];
  /** #773: only for eyes of flesh. */
  eyes?: true;
  /** #773: a flashbang; the injuries leave out what the target is protected from. */
  flash?: true;
  /** #600: Prone and asleep for so many minutes; `out_already`: Unconscious for another reason, so they are only Prone. */
  sleep?: { minutes: number };
  out_already?: true;
  meat?: true;
  /** #601: so many pieces of cyberware or carried electronics for a minute; the GM picks them. */
  disables?: number;
  /** #601: one Critical Injury that lasts. */
  injury?: string;
  /** #773: nothing to resist: they have no such eye, or both senses are protected. `machine` (#600): nothing of them is flesh. */
  immune?: true;
  machine?: true;
  total?: number;
  passed?: boolean;
  /** Wounds and cyberware in that check, when there are any. */
  applied_modifiers?: RollModifier[];
  /** Straight to HP. */
  damage?: number;
}

// ── Encounters (#272) ───────────────────────────────────────────────────────

export type CombatantKind = 'player' | 'npc';

/** Armor of an NPC combatant: one SP pair per location (integers 0-50, current <= max). */
export interface CombatantArmor {
  head: { current: number; max: number };
  body: { current: number; max: number };
}

/** #649: an NPC's weapon per armed attack kind. Only a Poor weapon can be jammed (Core PDF p.343). */
export type NpcWeaponKind = Extract<AttackKind, 'ranged' | 'melee'>;
export type NpcWeapons = Record<NpcWeaponKind, { quality: WeaponQuality; jammed: boolean; /** #521: on the ground */ dropped?: true; /** #526: who took it out of their hand (the row's id) */ taken_by?: string; /** #787: the catalog weapon they were seen with */ name?: string; /** #634: their stat block says that they have none */ none?: true }>;

/** One encounter combatant as the client sees it. The player row resolves live from the world-state character. */
export interface CombatantView {
  id: string;
  kind: CombatantKind;
  name: string;
  npc_id: string | null;
  /** Insertion order (player 0); listing tiebreak only (the queue falls back to it for invalid records). */
  sort: number;
  /** Null when the row has no usable `hp_max` (an attack on it answers 409 COMBATANT_STAT_MISSING). */
  hp: { current: number; max: number } | null;
  armor: CombatantArmor;
  stats: Partial<Record<CprStat, number>>;
  skills: Record<string, number>;
  critical_injuries: ActiveCriticalInjury[];
  death_save_penalty: number;
  defeated: boolean;
  /** The worst worn-armor penalty (-10..0): the player's from the inventory, an NPC's as entered (#649). `stats` are unlowered. */
  armor_penalty: number;
  /** #580: an NPC's STATs lowered for an hour. The player's are on the character: always empty here. */
  timed_penalties: TimedPenalty[];
  /** #649: NPC weapon quality and jam; null for the player, whose weapons are inventory rows. */
  weapons: NpcWeapons | null;
  /** #525: what they carry against attacks (`shieldUp`); the player's from the inventory, an NPC's as entered. */
  shield: ShieldView | null;
  /** REF >= 8 after the armor penalty (FAQ p.13): the combatant may dodge ranged attacks. */
  can_dodge: boolean;
  /** Initiative total (#469); null until rolled. Tie-breaks never change it. */
  initiative: number | null;
  /** #581: the row of a Defense has no Initiative: null for anybody else, '' without a Turn of its own, 'top', or the row it comes after. */
  defense_spot: string | null;
  /** How the Initiative was rolled; null when unrolled or the stored record is invalid. */
  initiative_roll: InitiativeRoll | null;
  /** #523: lost against Suppressive Fire: has to get to cover with the next Move Action. Ends with the end of their next Turn, or when somebody says so. */
  must_take_cover: boolean;
  /** #519: what became of the Action in its Round (`actionNow`); null: never used. */
  turn_action: TurnAction | null;
  /** #527: what they hit, tried and faced in this Round, for the Special Moves; null: nobody counts Rounds. */
  turn_log: TurnLog | null;
  /** #526: the Grapple they are in, or null. */
  grapple: GrappleView | null;
  prone: boolean;
  /** #773: on fire: what they lose straight to HP at the end of each of their Turns, until an Action puts it out; null: not. */
  burning: number | null;
  /** #539 */
  drugged: Drugged[];
  /** #611: the street drugs in them; the hours of an NPC's are not counted. */
  street_drugs: ActiveDrug[];
  /** #540 */
  stasis: Stasis | null;
  /** #542: came with Trauma Team; `medic`: a Medtech with a Cryopump. */
  trauma_team?: 'medic' | 'crew';
  /** #537: in a hot zone: the same loss each Turn, but nothing puts it out before they leave; null: not. */
  hot_zone: number | null;
  /** #537: without air. `rounds_left` 0: they drown. `vacuum`: what each Turn then also takes from INT, REF and DEX. */
  breath: { rounds_left: number; vacuum: string | null } | null;
  /** #537: at a source of electricity: the dice at the end of each of their Turns; null: not. */
  electric: string | null;
  /** #626: an NPC's, negative for cowardice; null: nobody entered one, or the player's row (theirs is in the world state). */
  reputation: number | null;
  /** #526: out for a minute: no Action, no defense of their own. */
  unconscious: boolean;
  /** #600: `unconscious` because they sleep: damage or somebody's touching Action wakes them. */
  asleep?: true;
  /** #600 (FAQ p.10): an NPC with nothing of flesh, as the table said; a Defense is one without this. */
  machine?: true;
  /** #602, on the table's word: whatever they fire is mounted, so its weight needs no BODY. */
  mounted?: true;
  /** #601: an EMP: pieces of the character the GM still has to pick, or of an NPC that are out. One entry per failed check. */
  outage?: { pieces: number; last_round?: number }[];
  /** #531: dead, so `defeated` too. */
  dead: boolean;
  /** #531: their Turn began at 0 HP: a Death Save comes before anything else they do, and before the Turn ends. */
  death_save_due: boolean;
  /** #526: false while held, Prone or Unconscious, and in a Turn whose Move Action an injury costs (#533). The app counts no Move Actions: shown, and told to the GM. */
  can_move: boolean;
  /** #533: a Critical Injury costs the Action of this Round; `turn_action` says used then. */
  no_action: boolean;
  /** #533: a Critical Injury costs the Move Action of this Round. */
  no_move: boolean;
  /** #533: m/yds on foot in this Turn, as somebody entered them. */
  moved: number;
  /** #590: this row is a vehicle; its HP are its SDP. */
  vehicle?: VehicleMark;
  /** #590: the row of the vehicle they are in, which is no cover by itself. */
  aboard?: string;
  /** #593: with `aboard`: their seat, whose window is theirs. */
  seat?: number;
  /** #593: the bulletproof window next to them, while it holds. */
  glass?: GlassView;
  /** #591: on top of it, not in it. Only with `aboard`. */
  outside?: true;
  /** #595: whoever drives the bike they are, or are on, can dodge for them. */
  steered_by?: { id: string; name: string };
  /** #589: the vehicle they drive: its MOVE is theirs. */
  driving?: Driving;
  /** #589: placed on top of the Initiative Queue. */
  on_top?: OnTop;
}

/** #526: one side of a Grapple. `chokes`: successive Rounds the attacker has Choked. */
export interface GrappleView { role: 'attacker' | 'defender'; other: string; chokes: number; human_shield: boolean }

/** One stored Initiative roll (#469): REF + 1d10 + the applied terms (Core PDF p.127-128, FAQ p.2 criticals). */
export interface InitiativeRoll {
  /** The REF used (`initiativeRef` lowered by the armor penalty, 0-20, #470); tie-break re-rolls reuse it. */
  ref: number;
  d10: number;
  exploding_d10?: number;
  penalty_d10?: number;
  applied_modifiers: RollModifier[];
  /** Tie-break Initiative totals in depth order; ordering only (owner ruling F-S06-001). */
  tie_breaks: number[];
  /** #470: the worst worn-armor penalty already in `ref` (integer -10..-1; absent when 0). */
  armor_penalty?: number;
}

export interface EncounterView {
  id: string;
  campaign_id: string;
  combatants: CombatantView[];
  /** Null until Initiative is first rolled. */
  round: number | null;
  /** The combatant whose turn it is; null when none (or the stored id names no row). */
  active_combatant_id: string | null;
  /** Bumped by every turn-state write; the next-turn compare-and-swap token. */
  turn_version: number;
  /** Rolled combatant ids in queue order (defeated included). */
  order: string[];
  /** #524: a grenade or rocket that missed: it still goes off, once somebody says where. */
  blast: BlastView | null;
  /** #528: how the fight began; it binds until Initiative is rolled. */
  ambush: AmbushState | null;
  /** #626: who lost a Facedown to whom, both in this fight. */
  fears: FearPair[];
  /** #787: the Turn the GM plays for the active NPC, step by step; null: played by hand, or not begun. */
  enemy_turn: EnemyTurnView | null;
  /** #789: this Turn can be taken back to its beginning. */
  undo: boolean;
  /** #542: Trauma Team was called in this fight. */
  trauma_team?: TraumaCallView | null;
  /** #640: Corporate police are here; absent as long as they are not, whatever the server knows. */
  corp_police?: PoliceView;
}

/** #542: `rounds_left` null: they are here. `medic`: one of their medics is on their feet. */
export interface TraumaCallView { tier: TraumaTier; rounds_left: number | null; medic: boolean }

/** #528: `POST .../ambush`: everybody's own roll. An Unconscious victim has none and notices nothing. */
export interface AmbushResult {
  alarm: boolean;
  rolls: (SuppressionRoll & { id: string; name: string; side: 'ambusher' | 'victim' })[];
  noticed_by: string[];
}

/** #524: what is known of a blast that waits to be placed. */
export interface BlastView {
  id: string;
  attacker_id: string;
  attacker: string;
  weapon: string;
  /** The attack roll a dodge has to beat. */
  total: number;
  /** The ammunition, when it has a rule the app does not know: the GM settles that first. */
  gm_rule?: string;
  /** #528: who did not sense it coming. */
  unseen?: string[];
}

/** The defender's side of an attack (#272). */
export interface DefenseResolution {
  mode: DefenseMode;
  dv?: number;
  total?: number;
  d10Roll?: number;
  explodingD10?: number;
  penaltyD10?: number;
  stat?: number;
  skill?: number;
  /** #582: `stat` is the Combat Number of the Demon that runs this drone. */
  combat_number?: true;
  /** #468: derived terms applied to the defender's pool (request terms never apply here). */
  applied_modifiers?: RollModifier[];
  /** #595: who dodged for the target: the driver of the bike. */
  steered_by?: string;
  /** #470: the worst worn-armor penalty already applied to a player defender's DEX (absent for an NPC). */
  armor_penalty?: number;
}

/** #525: the shield of a combatant. */
export interface ShieldView {
  name: string;
  current: number;
  max: number;
  in_hand: boolean;
  /** #526: a person held in the way (no HP of its own here: the hit is theirs), or the body one left; absent: an ordinary shield. */
  kind?: 'human' | 'corpse';
  /** #526: whose body it is. */
  of?: string;
  /** #526: an NPC's shield, out of their hand: who took it. */
  taken_by?: string;
}

/** #526: what the person held as a Human Shield took (Core PDF p.185). */
/** #537: a hazard that began or ended; `hit`: what the current did at once. */
export interface HazardResult { combatant_id: string; name: string; hazard: HazardName; hit?: { damage?: DamageBreakdown; /** #540: what they are in took it. */ device?: ShieldInterposeResult; hp_after: number; stabilization_lost?: true } }

/** #538: `POST /api/game/fall`. `edge`: the try to catch something; `landing`: what the ground did; `check`: the one against a Broken Leg. */
export interface FallResult {
  /** Null outside a fight. */
  combatant_id: string | null;
  name: string;
  /** m/yds; 0 for a deadly fall. */
  distance: number;
  edge?: { caught: boolean; by: 'grapple' | 'check' | 'out'; check?: FallCheck };
  landing: 'caught' | 'short' | 'cyberlegs' | 'hurt' | 'dead' | 'device';
  /** #540: what they are in took the fall. */
  device?: ShieldInterposeResult;
  damage?: DamageBreakdown;
  hp_after?: number;
  check?: FallCheck;
  injury?: ActiveCriticalInjury;
  dropped_by_injury?: string[];
  stabilization_lost?: true;
}
/** #591: what a crash did to one of them. `sdp`: a vehicle, whose HP are its SDP; `left`: afterwards. */
export interface RamHit {
  id: string;
  name: string;
  left: number;
  sdp?: true;
  /** Absent for somebody in a vehicle: they only suffer the injury. */
  damage?: DamageBreakdown;
  injury?: ActiveCriticalInjury;
  /** Why the injury did not come. */
  spared?: 'has_it' | 'stasis' | 'plow';
  /** #540: what they are in took it. */
  device?: ShieldInterposeResult;
  dropped_by_injury?: string[];
  stabilization_lost?: true;
}

/** #591: `POST /api/game/ram`. After a dodge that worked nothing is rolled and nobody is hit. */
export interface RamResult {
  vehicle: { id: string; name: string };
  driver?: string;
  lost_control?: true;
  target: { id: string | null; name: string; kind: 'person' | 'vehicle' | 'defense' | 'cover' };
  dodge?: FallCheck;
  /** The one roll of the damage, for both sides. */
  rolled?: number;
  /** #595: the own vehicle took nothing; `boost`: what of the roll is from NOS. */
  plow?: true;
  boost?: number;
  hits: RamHit[];
  cover?: { hp: number; left: number };
  goes_on: boolean;
  /** Somebody on foot with HP left may be on top of the vehicle now. */
  may_be_on_top?: true;
}

/** #595: `POST /api/game/spike-strip`. `left`: strips that are still in place, and the SDP of a vehicle that drove over it. */
export interface SpikeResult {
  driver: string;
  vehicle: string;
  skill: string;
  dv: number;
  left: number;
  targets: { id: string; name: string; driver: string; check: { total: number; passed: boolean; applied_modifiers?: RollModifier[] }; rolled?: number; damage?: DamageBreakdown; left: number }[];
}

/** #540: a Cryopump or Cryotank of the character's. */
export interface StasisGearView {
  item_id: string;
  name: string;
  kind: StasisKind;
  quantity: number;
  broken: boolean;
  /** #601: an EMP put it out of order for a minute. */
  shorted?: true;
  /** Somebody is in it. */
  occupied: boolean;
  charges?: number;
  max_charges?: number;
  refuel_eb?: number;
  dv?: number;
}
/** `POST /api/game/stasis`. A Cryopump has no roll. */
export interface StasisResult { patient: string; by: string; device: string; kind: StasisKind; success: boolean; roll?: number; dv?: number; applied_modifiers?: RollModifier[] }

/** #539: `POST /api/game/dose`. `effect`: of a drug that was not resisted; `damage`: of a poison, straight to HP. */
export interface DoseResult {
  /** Null outside a fight. */
  combatant_id: string | null;
  name: string;
  kind: DoseKind;
  intensity: HazardIntensity;
  check: FallCheck;
  damage?: number;
  hp_after?: number;
  effect?: string;
  stabilization_lost?: true;
}
export interface DrugEndResult { combatant_id: string | null; name: string; ended: Drugged[] }
export interface FallCheck { total: number; dv: number; passed: boolean; applied_modifiers?: RollModifier[] }

export interface HumanShieldHit extends Pick<CombatResult, 'hp_before' | 'hp_after' | 'death_save_required' | 'damage' | 'critical_injuries' | 'dropped_by_injury' | 'resist' | 'ignited' | 'stabilization_lost' | 'unconscious'> {
  id: string;
  name: string;
}

/** #526: `POST /api/game/grab`. `opponent` is absent when the target is Unconscious and cannot resist. */
export interface GrabResult {
  attacker_id: string;
  target_id: string;
  goal: 'hold' | 'take' | 'break';
  won: boolean;
  roll: SuppressionRoll;
  opponent?: SuppressionRoll;
  /** What changed hands. */
  item?: string;
}

/** #526: `POST /api/game/grapple`. */
export interface GrappleResult {
  combatant_id: string;
  act: 'choke' | 'throw' | 'human_shield' | 'release' | 'drop_body';
  /** Choke and Throw: what the target took, straight off HP. */
  target?: { id: string; name: string; damage: number; hp_before: number; hp_after: number; death_save_required: boolean; stabilization_lost?: true; dropped_by_injury?: string[] };
  /** Successive Rounds of Choking; 0 before Initiative. */
  chokes?: number;
  unconscious?: true;
}

/** #527: `POST /api/game/special-move`. A strike is an attack and has only `strike`; everything else is one roll against the move's DV. */
export interface SpecialMoveResult {
  move: SpecialMoveId;
  attacker_id: string;
  target_id: string;
  strike?: CombatResult;
  roll?: SuppressionRoll;
  dv?: number;
  success?: boolean;
  /** Armor Breaking: what the worn armor lost. */
  ablated?: ArmorSpChange[];
  /** Counter Throw and Grab Escape: what the target took, straight off HP. */
  target?: NonNullable<GrappleResult['target']>;
  injury?: ActiveCriticalInjury;
}

/** Outcome of interposing the equipped shield (Core Rulebook p.723: the shield takes the entire attack). */
export interface ShieldInterposeResult {
  /** Absent for an NPC's. */
  inventory_id?: string;
  name: string;
  hp_before: number;
  hp_after: number;
  hp_max: number;
  absorbed: number;
  excess_lost: number;
  destroyed: boolean;
}

/** One owned shield row with its own HP. */
export interface ShieldSummary {
  inventory_id: string;
  name: string;
  current: number;
  max: number;
  equipped: boolean;
  /** #553: the option it is folded into, and whether it can come out of it (that works, and there is HP left). */
  held_in?: string;
  usable?: boolean;
  /** #521: on the ground; picking it up takes an Action. */
  dropped?: true;
  /** #526: the combatant who took it out of the hand. */
  taken_by?: string;
}

/** One owned weapon row of the campaign character (#470): facts from the live catalog row, else its item_data. */
export interface InventoryWeaponStatus {
  inventory_id: string;
  name: string;
  damage?: string;
  /** #662: the catalog lists it without damage dice, so an attack is refused. */
  damage_missing?: true;
  /** #601: an EMP put it out of order for a minute. */
  shorted?: true;
  skill?: string;
  kind?: 'ranged' | 'thrown' | 'melee';
  /** #519: Rate of Fire, when the catalog (or the row) says it. */
  rof?: Rof;
  /** #519: the weapon types of the range table it is looked up under, the first that fits (`rangeRowFor`); ranged weapons only. */
  range_names?: string[];
  quality: 'poor' | 'standard' | 'excellent';
  jammed: boolean;
  equipped: boolean;
  /** #604: on a weapon that is listed by itself, a bayonet or an underbarrel (#606): never thrown, and nobody takes it out of a hand. */
  attached?: true;
  /** #594: part of a vehicle (`item`: its inventory row), in no hand (`equipped` false); who uses it (`seatProblem`), where it points. */
  vehicle?: { item: string; name: string; seat: 'driver' | 'passenger'; facing?: 'front' | 'side' | 'back' };
  /** #521: on the ground; picking it up takes an Action. */
  dropped?: true;
  /** #526: the combatant who took it out of the hand. */
  taken_by?: string;
  quantity: number;
  /** #497: a grenade to throw; never aimed. */
  grenade?: true;
  /** #552: an implant, or a weapon held by one. */
  cyberweapon?: true;
  /** #552, #600: the vial that was applied to it. */
  coated_with?: string;
  /** #600: a Light Melee Weapon without a coat, so a vial can go on it. */
  coatable?: true;
  /** #553, #522: what is in the gun, or that nothing is. */
  loaded?: string;
  empty?: true;
  /** #599: the second chance of the round that is fired next, for a single shot; of a bow each arrow says it. */
  second?: { by: number; adds: number };
  /** #522: the magazine; absent for a built-in gun with its one round. `size` null: rounds left in a weapon that has none in the catalog any more. */
  rounds?: { count: number; size: number | null };
  /** #603: `rounds` are the shots in its battery pack, `loads` a spare pack that holds more. */
  battery?: true;
  /** #522: a bow: the owned arrows, one entry per kind. */
  arrows?: { item_id: string; name: string; rounds: number; second?: { by: number; adds: number } }[];
  /** #522: a ranged weapon whose ammunition the app does not track, since the catalog does not say it (exotics, #598). */
  untracked?: true;
  /** #271: its Autofire number; and whether a shotgun shell is loaded, so it hits everybody in front. */
  autofire?: number;
  shell?: true;
  /** #271: fires shells and slugs, and the app does not know what is loaded (`untracked`). */
  shells?: true;
  /** #598: an exotic that fires nothing but shells; one that deals no damage. */
  shell_only?: true;
  no_damage?: true;
  /** #603: what it can be filled with (acid), said with each shot. */
  filling?: string;
  /** #523: can lay down Suppressive Fire. */
  suppressive?: true;
  /** #520: why it cannot be used now (`CLOSE_ERRORS`): not enough free hands, or its arm is busy. */
  hands_problem?: string;
  /** #602, exotics: what firing it asks for, the rounds of a burst when they are its own, whether its biometric key is set to the character. */
  limits?: ShotLimits;
  burst?: number;
  key?: 'set' | 'unset';
  /** #602: a reload that takes several Actions, while somebody counts them; `with`: the ammunition it was begun with. */
  reload?: { done: number; of: number; with?: string };
  /** #605: what is on the weapon and adds to attacks with it, as things are now. */
  attack_bonuses?: AttackBonusView[];
  /** #605: on a Smartgun: whether its Link is connected to the character. */
  smartgun?: 'connected' | 'unconnected';
  /** #605: why it does not fire at all without that. */
  connection_problem?: string;
  /** #532: it needs the hand a Critical Injury has hurt. */
  hurt_hand?: true;
  /** Of a gun with a magazine, or an empty built-in one: the owned loose rounds that fit, one entry per ammunition. */
  loads?: { item_id: string; name: string; rounds?: number }[];
}

/** POST /api/game/clear-jam (#470). */
export interface ClearJamResult {
  inventory_id: string;
  name: string;
  was_jammed: boolean;
}

export interface DeathSaveResult {
  roll: number;
  target: number;
  survived: boolean;
  /** #531: whose, when it was an NPC's. */
  name?: string;
}

export interface TreatInjuryResult {
  success: boolean;
  roll: number;
  dv: number;
  kind: TreatmentKind;
  skill_used: CareSkill;
  injury: ActiveCriticalInjury;
  /** #534: what the attempt took, whether it worked or not ("1 minute", "4 hours"). */
  time: string;
  /** What fell due in those hours (#618). */
  living?: LivingEvent[];
  /** #470: sum of `applied_modifiers` (the wound term of a self-performed Quick Fix). */
  modifier: number;
  applied_modifiers: RollModifier[];
}

export interface RestResult {
  reverted: { name: string; body_part: 'head' | 'body' }[];
  healed: number;
  hp_before: number;
  hp_after: number;
  reopened: boolean;
  /** Installed cyberware armor that recovered SP (#270); empty for a pushed rest or without an inventory character. */
  armor_recovered?: ArmorSpChange[];
  /** Repairs that got done during the day (#495). */
  repairs?: RepairDone[];
  /** #618: what the new days brought. */
  living?: LivingEvent[];
  /** #538: the character spent the day exposed: no natural healing, and what it cost. */
  exposure?: ExposureDone;
  /** #540: the charge of this Cryopump is used up, and nobody is in stasis any more. */
  stasis_over?: string;
}

/** `POST /api/game/pass-time` (#567). */
export interface PassTimeResult {
  /** Fewer than asked for when time stopped (`stopped`): on the day a bill could not be paid (#618), or exposure brought the character to 0 HP (#538). */
  hours: number;
  stopped?: true;
  /** The in-game date now, and what the new days brought (#618). */
  date: string;
  living: LivingEvent[];
  /** Programs and hardware whose install or removal got done. */
  deck_jobs: { name: string; kind: 'install' | 'uninstall' }[];
  repairs: RepairDone[];
  /** Quick Fixes that wore off: a day or more passed. */
  reverted: RestResult['reverted'];
  exposure?: ExposureDone;
  stasis_over?: string;
}

export interface StabilizeResult {
  success: boolean;
  roll: number;
  dv: number;
  wound_state: Exclude<WoundState, 'full'>;
  hp_before: number;
  hp_after: number;
  unconscious: boolean;
  /** #470: sum of `applied_modifiers` (the wound term of a self-performed Stabilization). */
  modifier: number;
  applied_modifiers: RollModifier[];
}

export interface HealResult {
  hp_before: number;
  hp_after: number;
  amount_healed: number;
}

/** `POST /api/game/repair` (#495): the check that starts a repair, and the work it started. */
export interface RepairResult {
  inventory_id: string;
  name: string;
  skill: RepairSkill;
  check: SkillRollResponse;
  rule: RepairRule;
  success: boolean;
  job: RepairJob;
}

/** A repair whose hours are over (#495): the item is whole, or the work was wasted. */
export interface RepairDone {
  name: string;
  success: boolean;
}

export interface CombatStatus {
  /** #626 */
  facedown: FacedownView;
  /** #618: the in-game date. */
  game_date: string;
  hp: { current: number; max: number };
  /** #569: a burning cyberdeck hurts at the end of each Turn, jacked in or not, until a Meat Action puts it out. */
  on_fire: boolean;
  /** #538: out in extreme cold or heat, with what each day costs; null: not. */
  exposed: Exposure | null;
  /** #539: the drugs in the character, until the table ends them. */
  drugged: Drugged[];
  /** #611: the street drugs in the character, the doses they own and the Airhypo that gives them; null: they own none. */
  street_drugs: StreetDrugView[];
  /** #612: what these drugs and the character's addictions do to them now. */
  drug_effects: DrugEffects;
  drug_doses: DrugDose[];
  airhypo: AirhypoView | null;
  /** #540: what the character is in, and the devices they own. */
  stasis: Stasis | null;
  stasis_gear: StasisGearView[];
  armor: {
    head_sp: { current: number; max: number };
    body_sp: { current: number; max: number };
    /** Source of the effective SP per location (#270); null without one or in world-state (legacy) mode. */
    head_source?: { name: string; kind: ArmorSourceSummary['kind'] } | null;
    body_source?: { name: string; kind: ArmorSourceSummary['kind'] } | null;
    /** Every inventory armor source (#270); empty in world-state (legacy) mode. */
    sources?: ArmorSourceSummary[];
  };
  /** `cyber` (#534): the injured part is cyberware, or may be. */
  critical_injuries: (ActiveCriticalInjury & { cyber?: InjuredCyberware })[];
  /** Natural healing applies on a rest. */
  stabilized: boolean;
  /** #531: what the character died of; null: alive. */
  dead: DeathCause | 'hunger' | null;
  /** #531: in a fight or outside one. */
  unconscious: boolean;
  /** #531: null while no Initiative counts Turns: the Death Save is then rolled by hand. */
  death_save_due: boolean | null;
  /** Total: running penalty (0-50) + death_save_penalty of every injury whose effect is active. */
  death_save_penalty: number;
  /** Campaign character's inventory id (null when the campaign has no character row). */
  inventory_character_id: string | null;
  /** Owned shields of the campaign character (empty without a character row). */
  shields: ShieldSummary[];
  /** #525: behind a shield in hand that has HP left. */
  in_cover: boolean;
  /** #623: the hospital visit under way with its bill so far, and the message whose service was paid last. */
  hospital: HospitalView | null;
  service_done: string | null;
  /** Damaged items and open repairs (#495; empty without a character row). */
  repairs: RepairView[];
  /** #588: the character's vehicles whose SDP is known (at most 100). */
  vehicles: VehicleView[];
  /** #470: the worst worn-armor penalty (-10..0; 0 without a character row). */
  armor_penalty: number;
  /** #470: the world-state wound state and its Action penalty (0, -2 or -4). */
  wound_state: WoundState;
  wound_penalty: number;
  /** #550: Seriously Wounded, but a Pain Editor makes the character ignore it (`wound_penalty` is 0). */
  wound_ignored: boolean;
  /** #532: a Grab needs the hand a Critical Injury has hurt. */
  hurt_hand: boolean;
  /** #570: STATs a Liche or a Scorpion lowered, until an hour passes. */
  timed_penalties: TimedPenalty[];
  /** #548: the character's working Speedware, null without one (or without a character row). */
  speedware: SpeedwareView | null;
  /**
   * #470: INT, REF, DEX, MOVE and EMP after timed penalties (#570), armor, wound and Humanity, and BODY as raised by working implants (#487); null
   * when the base STAT is missing.
   */
  effective_stats: Record<'INT' | 'REF' | 'DEX' | 'MOVE' | 'EMP' | 'BODY', number | null>;
  /** #589: the character's own MOVE. While they drive, `effective_stats.MOVE` is the vehicle's. */
  own_move: number | null;
  /** #317: a working Cyberarm (Brawling then does at least 2d6). */
  cyberarm: boolean;
  /** #610: the Linear Frame that is worn and counts, and whether it works; its BODY is in `effective_stats` then. */
  frame: FrameView | null;
  /** #555: cyberware that is out of order after an EMP (at most 100). */
  shorted: ShortedView[];
  /** #601: a Cyberleg that is out of order acts as a dismembered leg: for dodging and MOVE, next to `critical_injuries`. */
  legs_out: ActiveCriticalInjury[];
  /** #557: extreme cyberpsychosis: the GM plays the character. */
  gm_controlled: boolean;
  /** #557: the message whose Humanity Loss was taken last; null without one. */
  trauma_message_id: string | null;
  /** #558: the body the last cyberware was taken from, and which of its pieces are gone. */
  harvest: Pick<HarvestRecord, 'message_id' | 'taken'> | null;
  /** #470: the character's weapon rows (at most 100, equipped first; empty without a character row). */
  weapons: InventoryWeaponStatus[];
  /** #600: loose vials whose check the catalog knows. */
  vials: { item_id: string; name: string; quantity: number }[];
}

/** Cyberware or carried electronics (#601) an EMP shorted out (#555). `last_round`: the last Round of this fight it is out; absent while no Rounds count. */
export interface ShortedView { id: string; name: string; last_round?: number }

/** The other side of an opposed check (#493): their own STAT + Skill + 1d10 with criticals. */
export interface OpponentRoll {
  name: string;
  skill_name: string;
  stat_name?: CprStat;
  total: number;
  d10Roll: number;
  critical: boolean;
  fumble: boolean;
  explodingD10?: number;
  penaltyD10?: number;
  stat: number;
  skill: number;
  modifier: number;
  applied_modifiers: RollModifier[];
}

/** POST /api/game/roll (#468, #470): the pool, success, the terms and, for a named STAT, its base and armor penalty. */
export interface SkillRollResponse {
  total: number;
  d10Roll: number;
  critical: boolean;
  fumble: boolean;
  explodingD10?: number;
  penaltyD10?: number;
  /** Present only when the request carried a DV (#471). */
  success?: boolean;
  stat: number;
  skill: number;
  modifier: number;
  applied_modifiers: RollModifier[];
  stat_name?: CprStat;
  base_stat?: number;
  armor_penalty?: number;
  /** #493: the opponent's own roll; `success` then says whether the player won. */
  opposed?: { side: OpposedSide; opponent: OpponentRoll };
  /** #504: what a Charismatic Impact check was for; `success` then says whether it worked. */
  impact?: ImpactOutcome;
}
