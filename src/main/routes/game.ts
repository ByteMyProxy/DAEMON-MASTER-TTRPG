import { STAT_BLOCK_ERRORS, readBlockRequest } from '../../shared/combat/statBlocks.js';
import { FACEDOWN_ERRORS, readChoice, readFacedownRequest, readOver } from '../../shared/combat/facedown.js';
import { CALL_ERRORS } from '../../shared/combat/traumaCall.js';
import { STASIS_ERRORS, readStasisRequest } from '../../shared/combat/stasis.js';
import { INVOLVES_ERROR, readInvolves } from '../../shared/combat/injuryEffects.js';
import { INJURY_ERRORS, INJURY_SIDES, MOVED_MAX, type InjurySide } from '../../shared/combat/injuredParts.js';
import { MOVE_ERRORS, SPECIAL_MOVES, SPECIAL_MOVE_IDS, isStrike } from '../../shared/combat/specialMoves.js';
import { RANGE_ERRORS } from '../../shared/combat/rangeTable.js';
import { INTERFACE_ABILITIES } from '../../shared/netrunning/programEffects.js';
import { Router, Request, Response, NextFunction } from 'express';
import { ConflictError, ValidationError, NotFoundError } from '../../shared/errors.js';
import { BARTER_ERRORS, readTradeOffer } from '../../shared/rules/barter.js';
import type { WayIn } from '../../shared/rules/nightMarket.js';
import type { ServiceRequest } from '../server.js';
import { isValidUUID } from '../server.js';
import { validateRequestModifiers, resolveSituational, ModifierError, MODIFIER_ERRORS } from '../../shared/dice/modifiers.js';
import type { RollModifier, ValidateRequestOptions } from '../../shared/dice/modifiers.js';
import { IMPACT_ERRORS, readImpact } from '../../shared/rules/charismaticImpact.js';
import { OPPOSED_ERRORS, readOpposed } from '../../shared/dice/opposed.js';
import { buildAppliedModifiers, resolveSkillRoll } from '../services/rolls/modifierPipeline.js';
import { AID_ERRORS, ATTACK_KINDS, STABILIZE_SKILLS, TREATMENT_KINDS, usesRange } from '../../shared/combat/rules.js';
import type { AttackKind, StabilizeSkill, TreatmentKind } from '../../shared/combat/rules.js';
import { AREA_MODES, FIRE_ERRORS, type AreaMode } from '../../shared/combat/fireModes.js';
import { COVER_HP_MAX } from '../../shared/combat/blast.js';
import type { AreaAttackRequest, AreaTarget } from '../services/combat/CombatService.js';
import { asObject, ownValue } from '../../shared/utils/rawObject.js';
import { isSide } from '../../shared/data/cyberwareMounts.js';
import { SHORTED_ERRORS } from '../../shared/data/cyberwareCondition.js';
import { VEHICLE_TARGET_ERRORS, readNewVehicle } from '../../shared/combat/vehicleTarget.js';
import { AIM_ERRORS, ATTACK_AREAS } from '../../shared/combat/aimedShot.js';
import { DOSE_ERRORS, readDoseRequest, readDrugEnd } from '../../shared/combat/doses.js';
import { FLASH_ERRORS, readFlashRequest } from '../../shared/rules/drugEffects.js';
import { DRUG_ERRORS, readDrugOver, readDrugRequest } from '../../shared/rules/streetDrugs.js';
import { EXPOSURE_ERRORS } from '../../shared/combat/exposure.js';
import { FALL_ERRORS, readFallRequest } from '../../shared/combat/falling.js';
import { KIT_ERRORS } from '../../shared/data/vehicleKit.js';
import { readStripRequest, STRIP_ERRORS } from '../../shared/combat/spikeStrip.js';
import { RAM_ERRORS, readRamRequest } from '../../shared/combat/ramming.js';
import { HAZARD_ERRORS, readHazardRequest } from '../../shared/combat/hazards.js';
import { GRAB_GOALS, GRAPPLE_ACTS, GRAPPLE_ERRORS } from '../../shared/combat/grapple.js';
import { ENEMY_REACTIONS, ENEMY_TURN_ERRORS } from '../../shared/combat/enemyTurn.js';
import { requireOwnSession } from '../utils/ownSession.js';
import { AMBUSH_ERRORS } from '../../shared/combat/ambush.js';
import { CLOSE_ERRORS, isUnarmed } from '../../shared/combat/closeCombat.js';
import { COMBATANT_LIMITS, CPR_STATS, ENCOUNTER_ERRORS, RANGED_WEAPON_SKILLS, SKILL_NAME_RE, WEAPON_ERRORS } from '../../shared/combat/combatants.js';
import { DISTANCE_ERROR, MAX_DISTANCE } from '../../shared/data/attackBonus.js';
import { SKILL_BONUS_ERRORS, SKILL_BONUS_LIMITS } from '../../shared/data/skillBonus.js';
import type { CprStat } from '../../shared/combat/combatants.js';
import { DAMAGE_ROUTE_ERRORS } from '../../shared/combat/damageErrors.js';
import { CYBERPUNK_ROLES } from '../../shared/types/character.js';
import { LUCK_ERRORS, readLuckSpent } from '../../shared/rules/luck.js';
import { VEHICLE_STATE_ERRORS } from '../../shared/data/vehicleState.js';
import { isWindow } from '../../shared/data/vehicleWindows.js';
import { SECURITY_ERRORS, readLockRequest, readSpotRequest } from '../../shared/combat/vehicleSecurity.js';
import { PASS_HOURS_MAX, REPAIR_ERRORS, REPAIR_SKILLS } from '../../shared/data/itemRepair.js';
import { GRANT_ERRORS, GRANT_LIMITS } from '../../shared/data/gmGrant.js';
import { formatInventoryValidationErrors, validateHarvest, validateMarketEntry } from '../../shared/schemas/inventory.js';
import { readPlaceChange } from '../../shared/rules/places.js';
import { readAward } from '../../shared/rules/reputation.js';
import { CARE_SKILLS, type CareSkill } from '../../shared/combat/care.js';
import { HOSPITAL_ERRORS, SERVICE_ERRORS, SERVICE_QUANTITY_MAX } from '../../shared/rules/services.js';
import { CLOCK_ERRORS, dateOf, isGameDate } from '../../shared/rules/calendar.js';
import { mirrorSheet } from '../utils/mirrorSheet.js';

const router = Router();

// Validation constants
const MAX_REASON_LENGTH = 500;
const MAX_FACTION_LENGTH = 100;
const MAX_INJURY_NAME_LENGTH = 200;
const FACTION_NAME_REGEX = /^[a-zA-Z0-9 \-']+$/;
const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Validation helpers
function validateCampaignId(id: unknown): string {
  if (!id || typeof id !== 'string') throw new ValidationError('campaign_id required');
  if (!isValidUUID(id)) throw new ValidationError('Invalid campaign_id format');
  return id;
}

/** A required v4 UUID (body field or path parameter; fixed text). */
function validateUuidField(id: unknown, name: string): string {
  if (typeof id !== 'string' || !isValidUUID(id)) throw new ValidationError(`Invalid ${name} format`);
  return id;
}

function validateInventoryId(id: unknown): string {
  if (!id || typeof id !== 'string') throw new ValidationError('inventory_id required');
  if (!isValidUUID(id)) throw new ValidationError('Invalid inventory_id format');
  return id;
}

function validateStat(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 10) {
    throw new ValidationError(`${name} must be a number between 1 and 10`);
  }
  return value;
}

/** Skill level 0-10 (integer). RAW "When You Don't Have A Skill": STAT + 1d10, i.e. level 0. */
function validateSkillLevel(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10) {
    throw new ValidationError(`${name} must be an integer between 0 and 10`);
  }
  return value;
}

function validatePositiveNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ValidationError(`${name} must be a positive number`);
  }
  return value;
}

/** Integer in [lo, hi], else 400 with the given fixed text. */
function validateIntIn(value: unknown, lo: number, hi: number, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < lo || value > hi) {
    throw new ValidationError(message);
  }
  return value;
}

function validateString(value: unknown, name: string, maxLength: number = MAX_REASON_LENGTH): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new ValidationError(`${name} must be a string of 1-${maxLength} characters`);
  }
  return value;
}

function validateFactionName(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FACTION_LENGTH) {
    throw new ValidationError('Faction name must be 1-100 characters');
  }
  if (PROTOTYPE_POLLUTION_KEYS.has(value)) throw new ValidationError('Invalid faction name');
  if (!FACTION_NAME_REGEX.test(value)) throw new ValidationError('Faction name contains invalid characters');
  return value;
}

function validateLocation(value: unknown): 'head' | 'body' {
  return validateOptionalLocation(value) ?? 'body';
}

/** `head` | `body` | absent (#472: `/damage` without a location is direct damage, so no default). */
function validateOptionalLocation(value: unknown): 'head' | 'body' | undefined {
  if (value !== undefined && value !== 'head' && value !== 'body') {
    throw new ValidationError(DAMAGE_ROUTE_ERRORS.LOCATION);
  }
  return value as 'head' | 'body' | undefined;
}

/** Integer skill level 0-10. */
function validateLevel(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 10) {
    throw new ValidationError(`${name} must be an integer between 0 and 10`);
  }
  return value;
}

/** Optional integer TECH of the person performing the action: 1-10, somebody in the tracker 1-20. */
function validateOptionalTech(value: unknown, max = 10): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new ValidationError(`actor_tech must be an integer between 1 and ${max}`);
  }
  return value;
}

function validateOptionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new ValidationError(`${name} must be a boolean`);
  return value;
}

/** Strict membership check against a fixed array (no object-key lookup); fixed error text. */
function validateOneOf<T extends string | number>(value: unknown, allowed: readonly T[], message: string): T {
  const found = allowed.find(a => a === value);
  if (found === undefined) throw new ValidationError(message);
  return found;
}

/**
 * Request `modifiers` (#468): validated, then situational names resolved against the catalog (the catalog value and
 * label win). A ModifierError becomes a ValidationError with its fixed text (a plain Error would be a 500).
 */
function parseModifiers(
  body: Record<string, unknown>,
  svc: ServiceRequest['services'],
  opts: ValidateRequestOptions = {},
): RollModifier[] {
  try {
    const terms = validateRequestModifiers(Object.hasOwn(body, 'modifiers') ? body.modifiers : undefined, opts);
    if (terms.length === 0) return [];
    return resolveSituational(terms, svc.gameDataService.getSituationalModifiers());
  } catch (error) {
    if (error instanceof ModifierError) throw new ValidationError(MODIFIER_ERRORS[error.code]);
    throw error;
  }
}

/** Points of Luck the player spends on this roll (#494), or puts aside for its second chance (#599); 0 is the same as none. */
function parseLuck(body: unknown, field: 'luck_spent' | 'second_luck_spent' = 'luck_spent'): number {
  const luck = readLuckSpent(typeof body === 'object' && body !== null && Object.hasOwn(body, field) ? (body as Record<string, unknown>)[field] : undefined);
  if (luck === null) throw new ValidationError(LUCK_ERRORS.INVALID);
  return luck;
}

/** The routes that take Luck; every other one of this router refuses it (a Death Save, damage, a drone's attack), never drops it silently. */
const LUCK_PATHS = /^\/(?:roll|attack|area-attack|grab|special-move|repair|vehicle-lock|vehicle-spot|encounter\/[^/]+\/(?:initiative|ambush))\/?$/i;
const SECOND_LUCK_PATHS = /^\/(?:attack|area-attack)\/?$/i;
router.use((req: Request, _res: Response, next: NextFunction) => {
  try {
    if (!LUCK_PATHS.test(req.path) && parseLuck(req.body) > 0) throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
    if (!SECOND_LUCK_PATHS.test(req.path) && parseLuck(req.body, 'second_luck_spent') > 0) throw new ValidationError(LUCK_ERRORS.NO_SECOND);
    next();
  } catch (error) { next(error); }
});

/** #549: the Skill of a campaign check and the conditional pieces claimed for it; fixed 400 for anything else. */
function readRolledSkill(body: Record<string, unknown>, hasStat: boolean): { skillName?: string; cyberware?: string[] } {
  if (!Object.hasOwn(body, 'skill_name')) {
    if (Object.hasOwn(body, 'cyberware')) throw new ValidationError(SKILL_BONUS_ERRORS.INVALID);
    return {};
  }
  const { skill_name: skillName, cyberware = [] } = body;
  if (!hasStat || typeof skillName !== 'string' || !SKILL_NAME_RE.test(skillName) || !Array.isArray(cyberware)
    || cyberware.length > SKILL_BONUS_LIMITS.claimed || !cyberware.every((n) => typeof n === 'string' && n.length <= 200)) {
    throw new ValidationError(SKILL_BONUS_ERRORS.INVALID);
  }
  return { skillName, cyberware };
}

// #626: a Facedown (Core PDF p.195). The player starts one against somebody in the fight, or the GM's newest message calls it; the server rolls both sides.
router.post('/facedown', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readFacedownRequest(req.body);
    if (!request) throw new ValidationError(FACEDOWN_ERRORS.INVALID);
    res.json(await svc.combatService.facedown(campaignId, request, parseModifiers(req.body, svc)));
  } catch (error) { next(error); }
});

// What its loser does: the player for the character, the GM (`by: 'gm'`) for the opponent.
router.post('/facedown/choice', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readChoice(req.body);
    if (!request) throw new ValidationError(FACEDOWN_ERRORS.INVALID);
    res.json(await (req as ServiceRequest).services.combatService.facedownChoice(campaignId, request));
  } catch (error) { next(error); }
});

// The loser defeated that opponent outside the tracker.
router.post('/facedown/over', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readOver(req.body);
    if (!request) throw new ValidationError(FACEDOWN_ERRORS.INVALID);
    res.json(await (req as ServiceRequest).services.combatService.facedownOver(campaignId, request));
  } catch (error) { next(error); }
});

// 1. POST /roll - Dice roll. `modifiers` is a named term list (#468); the old numeric `modifier` is refused.
// #470 (Assumption 4, validation order S5): `stat_name` and `campaign_id` go together (400 before any I/O) and
// `stat_name` is one of CPR_STATS; with them the server adds the wound term, reads the STAT itself (a client `stat` is
// ignored) and applies the armor penalty / Humanity; without `campaign_id` the roll is the old free roll.
// #471: `dv` is optional (absent -> no `success` in the answer) and `gm` terms are accepted here only (`allowGm`).
// #652: `role_ability: true` is a role-ability check (Interface, Charismatic Impact, ...): 1d10 + rank, no STAT. With a campaign
// the server reads the rank of the character (#504) and adds the wound term; without one `skill` is the rank.
// #564: `interface_ability` (role ability of a campaign) also adds the Rezzed Boosters of the active run.
// A client `program` term is refused everywhere.
// #549: `skill_name` (with `stat_name`) adds the Skill bonuses of the character's cyberware; `cyberware` names the pieces
// whose condition ("Checks which include sight") the player says this check meets.
// #494: `luck_spent` points of the campaign character's Luck Pool go into a check (campaign rolls only).
router.post('/roll', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const body = req.body as Record<string, unknown>;
    const { stat, skill, dv } = body;
    if (Object.hasOwn(body, 'modifier')) throw new ValidationError(MODIFIER_ERRORS.LEGACY);
    const hasCampaign = Object.hasOwn(body, 'campaign_id');
    const hasStatName = Object.hasOwn(body, 'stat_name');
    const roleAbility = Object.hasOwn(body, 'role_ability');
    if (roleAbility && body.role_ability !== true) throw new ValidationError('role_ability must be true');
    if (roleAbility && (hasStatName || Object.hasOwn(body, 'stat'))) throw new ValidationError('role_ability takes no STAT');
    const interfaceAbility = Object.hasOwn(body, 'interface_ability')
      ? validateOneOf(body.interface_ability, INTERFACE_ABILITIES, `interface_ability must be one of: ${INTERFACE_ABILITIES.join(', ')}`)
      : undefined;
    if (interfaceAbility !== undefined && (!roleAbility || !hasCampaign)) throw new ValidationError('interface_ability requires role_ability and campaign_id');
    // #503: whose ability it is, for somebody with several Roles; absent: the current one
    const role = Object.hasOwn(body, 'role') ? validateOneOf(body.role, CYBERPUNK_ROLES, 'role must be one of the ten Roles') : undefined;
    if (role !== undefined && !roleAbility) throw new ValidationError('role requires role_ability');
    if (interfaceAbility !== undefined && role !== undefined && role !== 'Netrunner') throw new ValidationError('interface_ability is a Netrunner\'s');
    // #504: what a Charismatic Impact check is for; the audience gives its DV
    const impact = Object.hasOwn(body, 'impact') ? readImpact(body.impact) : undefined;
    if (impact === null) throw new ValidationError(IMPACT_ERRORS.INVALID);
    if (impact && (!roleAbility || !hasCampaign || interfaceAbility !== undefined || Object.hasOwn(body, 'opposed'))) throw new ValidationError(IMPACT_ERRORS.NOT_THIS_CHECK);
    if (hasStatName && !hasCampaign) throw new ValidationError('stat_name requires campaign_id');
    // A client `stat` never pairs with the server-derived terms (wound) of a campaign roll
    if (hasCampaign && !hasStatName && !roleAbility) throw new ValidationError('stat_name is required with campaign_id');
    const statName: CprStat | undefined = hasStatName
      ? validateOneOf(body.stat_name, CPR_STATS, 'stat_name must be one of: INT, REF, DEX, TECH, COOL, WILL, LUCK, MOVE, BODY, EMP')
      : undefined;
    const campaignId = hasCampaign ? validateCampaignId(body.campaign_id) : undefined;

    const validStat = roleAbility ? 0 : statName === undefined ? validateStat(stat, 'stat') : undefined;
    // #504: of a campaign's character the server reads the rank itself
    const validSkill = roleAbility && hasCampaign ? 0 : validateSkillLevel(skill, 'skill');
    const validDv = Object.hasOwn(body, 'dv') ? validatePositiveNumber(dv, 'dv') : undefined;
    // #493: against a person their own roll takes the place of the DV
    const opposed = Object.hasOwn(body, 'opposed') ? readOpposed(body.opposed) : undefined;
    if (opposed === null) throw new ValidationError(OPPOSED_ERRORS.INVALID);
    if (opposed && validDv !== undefined) throw new ValidationError(OPPOSED_ERRORS.WITH_DV);
    if (opposed && !hasCampaign) throw new ValidationError(OPPOSED_ERRORS.CAMPAIGN);
    if (opposed && interfaceAbility !== undefined) throw new ValidationError(OPPOSED_ERRORS.NET);
    const resolved = parseModifiers(body, svc, { allowGm: true });
    const luck = parseLuck(body);
    const own = readRolledSkill(body, statName !== undefined);
    const involves = readInvolves(body.involves);
    if (involves === null || (involves && !hasCampaign)) throw new ValidationError(INVOLVES_ERROR);

    if (campaignId !== undefined) {
      const rolled = await svc.combatService.characterRoll(campaignId, {
        ...(statName !== undefined ? { statName, ...own } : { roleAbility: true, interfaceAbility, role, impact }), skill: validSkill, dv: validDv, terms: resolved, opposed, luck, involves,
      });
      if (luck > 0) await mirrorSheet(svc, campaignId);
      res.json(rolled);
      return;
    }
    if (luck > 0) throw new ValidationError(LUCK_ERRORS.ROLL_TYPE);
    const applied = buildAppliedModifiers('skill_check', {}, resolved);
    res.json(resolveSkillRoll(validStat as number, validSkill, applied, validDv));
  } catch (error) {
    next(error);
  }
});

const WEAPON_DAMAGE_FORMAT_ERROR = 'weapon_damage must be in format XdY (e.g., "3d6")';
const RANGED_SKILL_ERROR = 'weapon_skill must be one of: Archery, Handgun, Heavy Weapons, Shoulder Arms';

/** #557: while the GM plays the campaign's character (extreme cyberpsychosis), the player does not act as them. */
function checkByPlayer(svc: ServiceRequest['services'], campaignId: string): Promise<void> {
  return svc.combatService.checkByPlayer(campaignId);
}

/** A short name that is only looked up, never shown back. */
function optionalName(value: unknown, error: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '' || value.length > 200) throw new ValidationError(error);
  return value;
}

/** What the client says of the weapon itself: its dice, and for a ranged one its Skill and type; needed (`all`) when it names neither a row nor a catalog weapon. */
function readTypedWeapon({ weapon_damage, weapon_skill, weapon_type }: Record<'weapon_damage' | 'weapon_skill' | 'weapon_type', unknown>, kind: AttackKind, all: boolean): { weaponDamage?: string; weaponSkill?: string; weaponType?: string } {
  let weaponSkill: string | undefined;
  let weaponType: string | undefined;
  if (kind === 'ranged') {
    weaponType = optionalName(weapon_type, RANGE_ERRORS.TYPE_INVALID);
    if (weapon_skill !== undefined || all) weaponSkill = validateOneOf(weapon_skill, RANGED_WEAPON_SKILLS, RANGED_SKILL_ERROR);
  }
  if (isUnarmed(kind)) {
    if (weapon_damage !== undefined) throw new ValidationError(CLOSE_ERRORS.DICE); // #520
    return { weaponSkill, weaponType };
  }
  if (weapon_damage === undefined && !all) return { weaponSkill, weaponType };
  const dice = typeof weapon_damage === 'string' ? /^(\d+)d(\d+)$/.exec(weapon_damage) : null;
  if (!dice) throw new ValidationError(WEAPON_DAMAGE_FORMAT_ERROR);
  if (parseInt(dice[1], 10) > 20 || parseInt(dice[2], 10) > 12) throw new ValidationError('Dice count must be 1-20 and sides must be 2-12');
  return { weaponDamage: weapon_damage as string, weaponSkill, weaponType };
}

// 2. POST /attack - Resolve an attack between two combatants of the campaign's active encounter (#272).
// The attacker's STAT/skill and the defender's values are read on the server; attacker_stat/attacker_skill are ignored.
// #470: a player's ranged/melee attack names its inventory weapon (`weapon_inventory_id`); the row's damage, skill and
// kind win (a differing client value -> 400), so with an id (or the `weapon_name` of a catalog weapon, #519) `weapon_damage`/`weapon_skill` are checked only when sent
// and the service validates the final values. `weapon_quality` is never read.
// #519: the DV of a ranged attack comes from the range table by `distance`; one request is one attack, and the attacker's Attack
// Action takes a second one only from a weapon with ROF 2.
router.post('/attack', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const {
      campaign_id, encounter_id, attacker_id, target_id, weapon_damage, weapon_skill, dv, location, attack_kind, dodge,
      weapon_inventory_id, no_glass, distance, weapon_type, weapon_name, in_reach, cyberarm, held_item, ammo_inventory_id, fire_mode, interpose, filled, drug_inventory_id,
    } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    if (encounter_id === undefined || attacker_id === undefined || target_id === undefined) {
      throw new ValidationError(ENCOUNTER_ERRORS.IDS_REQUIRED);
    }
    const encounterId = validateUuidField(encounter_id, 'encounter_id');
    const attackerId = validateUuidField(attacker_id, 'attacker_id');
    const targetId = validateUuidField(target_id, 'target_id');
    const weaponInventoryId = weapon_inventory_id === undefined
      ? undefined
      : validateUuidField(weapon_inventory_id, 'weapon_inventory_id');
    const arrowId = ammo_inventory_id === undefined ? undefined : validateUuidField(ammo_inventory_id, 'ammo_inventory_id'); // #522
    const drugId = drug_inventory_id === undefined ? undefined : validateUuidField(drug_inventory_id, 'drug_inventory_id'); // #611
    if (dv !== undefined) throw new ValidationError(RANGE_ERRORS.DV_FROM_TABLE); // #519
    const weaponName = optionalName(weapon_name, WEAPON_ERRORS.NAME);
    const area = location === undefined ? 'body' : validateOneOf(location, ATTACK_AREAS, AIM_ERRORS.AREA);
    // #521: an NPC's weapon by its kind, or the player's inventory row; whose it is, the service checks
    if (area !== 'held_item' && held_item !== undefined) throw new ValidationError(AIM_ERRORS.ITEM_ONLY);
    if (area === 'held_item' && held_item !== 'ranged' && held_item !== 'melee' && held_item !== 'shield' && !isValidUUID(held_item as string)) throw new ValidationError(AIM_ERRORS.ITEM_REQUIRED);
    const validKind: AttackKind = attack_kind === undefined
      ? 'ranged'
      : validateOneOf(attack_kind, ATTACK_KINDS, DAMAGE_ROUTE_ERRORS.ATTACK_KIND);
    const fireMode = fire_mode === undefined ? undefined : validateOneOf(fire_mode, ['autofire'] as const, FIRE_ERRORS.MODE); // #271
    let validDistance: number | undefined;
    if (usesRange(validKind)) {
      if (distance === undefined) throw new ValidationError(RANGE_ERRORS.DISTANCE_REQUIRED);
      validDistance = validateIntIn(distance, 0, MAX_DISTANCE, DISTANCE_ERROR); // #519, #551
    } else { // #520: the app has no map, so whoever attacks says it
      if (typeof in_reach !== 'boolean') throw new ValidationError(CLOSE_ERRORS.REACH_REQUIRED);
      if (!in_reach) throw new ConflictError(CLOSE_ERRORS.OUT_OF_REACH);
    }
    const validDodge = validateOptionalBoolean(dodge, 'dodge') ?? false;
    const npcCyberarm = validateOptionalBoolean(cyberarm, 'cyberarm');
    const modifiers = parseModifiers(req.body as Record<string, unknown>, svc);
    const luck = parseLuck(req.body);
    const secondLuck = parseLuck(req.body, 'second_luck_spent');

    const { weaponDamage, weaponSkill, weaponType } = readTypedWeapon({ weapon_damage, weapon_skill, weapon_type }, validKind, weaponInventoryId === undefined && weaponName === undefined);

    const attack = () => svc.combatService.resolveAttack(validCampaignId, {
      encounterId, attackerId, targetId, weaponDamage, weaponSkill, weaponName, weaponType, distance: validDistance,
      location: area, heldItem: held_item as string | undefined, attackKind: validKind, fireMode, dodge: validDodge, interpose: validateOptionalBoolean(interpose, 'interpose'), noGlass: validateOptionalBoolean(no_glass, 'no_glass'), modifiers, weaponInventoryId, arrowId, drugId, luck, secondLuck, cyberarm: npcCyberarm, filled: validateOptionalBoolean(filled, 'filled'), // #603
    });
    const result = await rowAction(svc, validCampaignId, attackerId, attack, false, true);
    await afterSilentKill(svc, validCampaignId, result);
    if (luck + secondLuck > 0) await mirrorSheet(svc, validCampaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

/** #271, #524: who stands in the area, as the player says it; fixed 400 for anything else. A blast may hit nobody, or whoever threw it, and asks for cover. */
function readAreaTargets(raw: unknown, mode: AreaMode, attackerId?: string): AreaTarget[] {
  const blast = mode === 'blast';
  const refuse = () => new ValidationError(blast ? FIRE_ERRORS.BLAST_TARGETS : FIRE_ERRORS.TARGETS);
  if (!Array.isArray(raw) || raw.length < (blast ? 0 : 1) || raw.length > COMBATANT_LIMITS.combatants) throw refuse();
  const targets = raw.map((t: unknown): AreaTarget => {
    const o = asObject(t);
    const [id, dodge, cover, interpose, open] = [ownValue(o, 'id'), ownValue(o, 'dodge'), ownValue(o, 'cover_hp'), ownValue(o, 'interpose'), ownValue(o, 'no_glass')];
    if (typeof t === 'string' || !isValidUUID(id as string) || (dodge !== undefined && typeof dodge !== 'boolean')) throw refuse();
    if (cover !== undefined && (!blast || typeof cover !== 'number' || !Number.isInteger(cover) || cover < 1 || cover > COVER_HP_MAX)) throw refuse();
    if ([interpose, open].some((v) => v !== undefined && typeof v !== 'boolean')) throw refuse();
    return { id: id as string, dodge: dodge === true, ...(interpose === true ? { interpose: true } : {}), ...(open === true ? { no_glass: true } : {}), ...(cover === undefined ? {} : { cover_hp: cover as number }) };
  });
  if (new Set(targets.map((t) => t.id)).size !== targets.length) throw refuse();
  if (!blast && targets.some((t) => t.id === attackerId)) throw new ValidationError(ENCOUNTER_ERRORS.SAME_COMBATANT);
  return targets;
}

/** #524: how a blast gets to the square it is aimed at. The DV comes from the range table (#519); a grenade's dice from the catalog. */
function readBlastShot(body: Record<string, unknown>, unnamed: boolean): Pick<AreaAttackRequest, 'attackKind' | 'distance' | 'weaponDamage' | 'weaponSkill' | 'weaponType'> {
  if (body.dv !== undefined) throw new ValidationError(RANGE_ERRORS.DV_FROM_TABLE);
  const attackKind = body.attack_kind === undefined ? 'ranged' : validateOneOf(body.attack_kind, ['ranged', 'thrown'] as const, FIRE_ERRORS.BLAST_KIND);
  if (body.distance === undefined) throw new ValidationError(RANGE_ERRORS.DISTANCE_REQUIRED);
  const { weapon_damage, weapon_skill, weapon_type } = body;
  return {
    attackKind, distance: validateIntIn(body.distance, 0, MAX_DISTANCE, DISTANCE_ERROR),
    ...readTypedWeapon({ weapon_damage, weapon_skill, weapon_type }, attackKind, attackKind === 'ranged' && unnamed),
  };
}

// #271: one attack at everybody in an area (Core PDF p.175). The server rolls everything; the client says who stands in it.
router.post('/area-attack', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const body = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(body.campaign_id);
    const attackerId = validateUuidField(body.attacker_id, 'attacker_id');
    const luck = parseLuck(req.body);
    const secondLuck = parseLuck(req.body, 'second_luck_spent');
    const mode = validateOneOf(body.mode, AREA_MODES, FIRE_ERRORS.AREA_MODE);
    const weaponInventoryId = body.weapon_inventory_id === undefined ? undefined : validateUuidField(body.weapon_inventory_id, 'weapon_inventory_id');
    const weaponName = optionalName(body.weapon_name, WEAPON_ERRORS.NAME);
    const request: AreaAttackRequest = {
      encounterId: validateUuidField(body.encounter_id, 'encounter_id'), attackerId, mode, weaponInventoryId, weaponName,
      targets: readAreaTargets(body.targets, mode, attackerId),
      ...(mode === 'blast' ? readBlastShot(body, weaponInventoryId === undefined && weaponName === undefined) : {}),
      modifiers: parseModifiers(body, svc), luck, secondLuck,
    };
    if (request.weaponInventoryId !== undefined && request.weaponName !== undefined) throw new ValidationError(WEAPON_ERRORS.NAME_AND_ROW);
    const attack = () => svc.combatService.areaAttack(campaignId, request);
    const result = await rowAction(svc, campaignId, attackerId, attack, false, true);
    if (luck + secondLuck > 0) await mirrorSheet(svc, campaignId);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/** What a combatant does: the player's is theirs to do, and the Meat Action of a run (#562) unless it is `free` (#526). `attack`: one that may follow another. */
async function rowAction<T>(svc: ServiceRequest['services'], campaignId: string, id: string, act: () => Promise<T>, free = false, attack = false): Promise<T> {
  const byPlayer = svc.encounterService.getActive(campaignId)?.combatants.some((c) => c.kind === 'player' && c.id === id);
  if (!byPlayer) return act();
  await checkByPlayer(svc, campaignId);
  return free ? act() : svc.netrunningService.meatAction(campaignId, act, undefined, attack ? () => svc.encounterService.attackGoesOn(campaignId) : undefined);
}

/** #531: a silent weapon killed somebody (#528). When it was the character, their run ends with them; this write sees to it. */
async function afterSilentKill(svc: ServiceRequest['services'], campaignId: string, result: { death_save_failed?: boolean }): Promise<void> {
  if (result.death_save_failed) await svc.netrunningService.withTurn(campaignId, () => undefined);
}

// #526 (Core PDF p.128, p.177): a Grab, an opposed check that holds somebody, takes what they hold, or breaks a Grapple. The server rolls both.
router.post('/grab', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const body = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(body.campaign_id);
    const attackerId = validateUuidField(body.attacker_id, 'attacker_id');
    const targetId = validateUuidField(body.target_id, 'target_id');
    const goal = validateOneOf(body.goal, GRAB_GOALS, GRAPPLE_ERRORS.GOAL);
    const item = body.item;
    if (item !== undefined && !isValidUUID(item as string) && !(typeof item === 'string' && /^(?:own:)?(?:ranged|melee|shield)$/.test(item))) throw new ValidationError(GRAPPLE_ERRORS.ITEM);
    if (typeof body.in_reach !== 'boolean') throw new ValidationError(CLOSE_ERRORS.REACH_REQUIRED);
    if (!body.in_reach) throw new ConflictError(CLOSE_ERRORS.OUT_OF_REACH);
    const luck = parseLuck(req.body);
    const modifiers = parseModifiers(body, svc);
    const result = await rowAction(svc, campaignId, attackerId, () => svc.combatService.grab(campaignId, { attackerId, targetId, goal, item: item as string | undefined, modifiers, luck }));
    if (luck > 0) await mirrorSheet(svc, campaignId);
    res.json(result);
  } catch (error) { next(error); }
});

/** #533: the side of an injury, where one can be said; absent: rolled, or whichever there is. */
function readSide(raw: unknown, allowed = true): InjurySide | undefined {
  if (raw === undefined) return undefined;
  const side = INJURY_SIDES.find((s) => s === raw);
  if (!side || !allowed) throw new ValidationError(INJURY_ERRORS.SIDE);
  return side;
}

// #527 (p.179-181): the Special Moves of Martial Arts. The strikes are attacks, Counter Throw is an Action, the others take none.
router.post('/special-move', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const body = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(body.campaign_id);
    const attackerId = validateUuidField(body.attacker_id, 'attacker_id');
    const targetId = validateUuidField(body.target_id, 'target_id');
    const move = validateOneOf(body.move, SPECIAL_MOVE_IDS, MOVE_ERRORS.MOVE);
    if (typeof body.in_reach !== 'boolean') throw new ValidationError(CLOSE_ERRORS.REACH_REQUIRED);
    if (!body.in_reach) throw new ConflictError(CLOSE_ERRORS.OUT_OF_REACH);
    if (body.moved !== undefined && (move !== 'flying_kick' || typeof body.moved !== 'boolean')) throw new ValidationError(MOVE_ERRORS.MOVED);
    const head = validateOptionalBoolean(body.head, 'head');
    const side = readSide(body.side, move === 'grab_escape'); // #533
    const interpose = validateOptionalBoolean(body.interpose, 'interpose');
    const noGlass = validateOptionalBoolean(body.no_glass, 'no_glass');
    const luck = parseLuck(req.body);
    const modifiers = parseModifiers(body, svc);
    const act = () => svc.combatService.specialMove(campaignId, { attackerId, targetId, move, head, side, moved: body.moved as boolean | undefined, interpose, noGlass, modifiers, luck });
    const result = await rowAction(svc, campaignId, attackerId, act, SPECIAL_MOVES[move].kind === 'combo', isStrike(move));
    await afterSilentKill(svc, campaignId, result.strike ?? {});
    if (luck > 0) await mirrorSheet(svc, campaignId);
    res.json(result);
  } catch (error) { next(error); }
});

// #526 (p.178, p.184): Choke, Throw, Human Shield, letting go, dropping a body. No roll.
router.post('/grapple', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const body = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(body.campaign_id);
    const id = validateUuidField(body.combatant_id, 'combatant_id');
    const act = validateOneOf(body.act, GRAPPLE_ACTS, GRAPPLE_ERRORS.ACT);
    if (body.modifiers !== undefined) throw new ValidationError(GRAPPLE_ERRORS.NO_ROLL);
    res.json(await rowAction(svc, campaignId, id, () => svc.combatService.grappleAct(campaignId, id, act), act === 'release'));
  } catch (error) { next(error); }
});

// #582: an attack of a drone that is due (Core PDF p.214), with its own weapon. The order was the Action, so this costs none.
router.post('/defense-attack', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { weapon, dv, dodge, interpose, no_glass } = body;
    const campaignId = validateCampaignId(body.campaign_id);
    const combatantId = validateUuidField(body.combatant_id, 'combatant_id');
    // #773: everybody in the area of a grenade, rocket or shell; the server knows which it is and refuses what does not fit
    const targets = body.targets === undefined ? undefined : readAreaTargets(body.targets, 'blast');
    if (targets && body.target_id !== undefined) throw new ValidationError('Give target_id or targets, not both');
    const targetId = targets ? undefined : validateUuidField(body.target_id, 'target_id');
    if (typeof weapon !== 'string' || weapon === '' || weapon.length > 100) throw new ValidationError('weapon must be a string with max 100 characters');
    if (dv !== undefined && (typeof dv !== 'number' || !Number.isInteger(dv) || dv < 1 || dv > 30)) throw new ValidationError('dv must be an integer from 1 to 30');
    res.json(await svc.netrunningService.defenseAttack(campaignId, {
      combatantId, targetId, targets, weapon, dv, dodge: validateOptionalBoolean(dodge, 'dodge') ?? false, interpose: validateOptionalBoolean(interpose, 'interpose'), noGlass: validateOptionalBoolean(no_glass, 'no_glass'),
      location: validateLocation(body.location), modifiers: parseModifiers(body, svc),
    }));
  } catch (error) {
    next(error);
  }
});

// 2b. Encounters (#272): the campaign's active encounter and its combatants.
router.get('/encounter/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    res.set('Cache-Control', 'no-store');
    res.json({ encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

router.post('/encounter', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateCampaignId((req.body as Record<string, unknown>).campaign_id);
    const { created, encounter } = await svc.combatService.startEncounter(campaignId);
    res.status(created ? 201 : 200).json({ encounter });
  } catch (error) { next(error); }
});

// #524: the GM says where a blast that missed goes off, so who is in it. No attack of its own, and no Action.
router.post('/encounter/:campaignId/blast', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const blastId = validateUuidField(body.blast_id, 'blast_id');
    res.json(await svc.combatService.placeBlast(campaignId, blastId, readAreaTargets(body.targets, 'blast')));
  } catch (error) { next(error); }
});

router.post('/encounter/:campaignId/combatants', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    res.status(201).json({ combatant: await svc.netrunningService.withTurn(campaignId, () => svc.encounterService.addNpc(campaignId, req.body)) });
  } catch (error) { next(error); }
});

// #634: a stat block, somebody of Trauma Team, or an NPC of the campaign who was made from one
router.post('/encounter/:campaignId/combatants/from-block', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const who = readBlockRequest(req.body);
    if (!who) throw new ValidationError(STAT_BLOCK_ERRORS.INVALID);
    if ('npc_id' in who) validateUuidField(who.npc_id, 'npc_id');
    res.status(201).json(await svc.netrunningService.withTurn(campaignId, () => svc.combatService.addFromBlock(campaignId, who)));
  } catch (error) { next(error); }
});

router.patch('/encounter/:campaignId/combatants/:combatantId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    res.json({ combatant: await svc.netrunningService.withTurn(campaignId, () => svc.encounterService.patch(campaignId, combatantId, req.body)) });
  } catch (error) { next(error); }
});

router.delete('/encounter/:campaignId/combatants/:combatantId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    await svc.netrunningService.withTurn(campaignId, () => svc.encounterService.remove(campaignId, combatantId));
    res.status(204).end();
  } catch (error) { next(error); }
});

// #649: clear the jam of an NPC's ranged or melee weapon (an Action, no check). Body: exactly `attack_kind`.
for (const change of ['clear-jam', 'pick-up'] as const) router.post(`/encounter/:campaignId/combatants/:combatantId/${change}`, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const raw: unknown = req.body;
    const body = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const kind = Object.hasOwn(body, 'attack_kind') ? body.attack_kind : undefined;
    if ((kind !== 'ranged' && kind !== 'melee') || Object.keys(body).length !== 1) {
      throw new ValidationError('attack_kind must be ranged or melee');
    }
    res.json(svc.encounterService[change === 'clear-jam' ? 'clearNpcJam' : 'pickUpNpcWeapon'](campaignId, combatantId, kind));
  } catch (error) { next(error); }
});

// #525: an NPC takes their shield in hand or drops it (an Action). The player's is an inventory item.
router.post('/encounter/:campaignId/combatants/:combatantId/shield', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const inHand = ownValue(asObject(req.body), 'in_hand');
    if (typeof inHand !== 'boolean') throw new ValidationError('in_hand must be true or false');
    res.json({ combatant: svc.encounterService.setShield(campaignId, combatantId, inHand) });
  } catch (error) { next(error); }
});

// #523: this combatant has to get to cover, or is there. Bookkeeping of what the table says, for the player's row too: no Action, no Turn.
router.post('/encounter/:campaignId/combatants/:combatantId/cover', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const must = ownValue(asObject(req.body), 'must');
    if (typeof must !== 'boolean') throw new ValidationError('must must be true or false');
    svc.encounterService.setCover(campaignId, combatantId, must);
    res.json({ must_take_cover: must });
  } catch (error) { next(error); }
});

// #533 (Core PDF p.187-189): how far this combatant went on foot in this Turn, all of it, for the injuries that ask. No Action, never the Turn.
router.post('/encounter/:campaignId/combatants/:combatantId/moved', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const distance = ownValue(asObject(req.body), 'distance');
    if (typeof distance !== 'number' || !Number.isInteger(distance) || distance < 0 || distance > MOVED_MAX) throw new ValidationError(INJURY_ERRORS.DISTANCE);
    res.json({ moved: svc.encounterService.setMoved(campaignId, combatantId, distance).moved });
  } catch (error) { next(error); }
});

// #773 (Core PDF p.180, p.347): putting out the fire on oneself, an Action.
router.post('/encounter/:campaignId/combatants/:combatantId/put-out', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const player = svc.encounterService.getActive(campaignId)?.combatants.some((c) => c.kind === 'player' && c.id === combatantId);
    if (player) await svc.netrunningService.extinguishFire(campaignId);
    else svc.encounterService.putOut(campaignId, combatantId);
    res.json({ encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

// #526 (Core PDF p.128): Get Up, an Action.
router.post('/encounter/:campaignId/combatants/:combatantId/get-up', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    await rowAction(svc, campaignId, combatantId, async () => svc.encounterService.getUp(campaignId, combatantId));
    res.json({ prone: false });
  } catch (error) { next(error); }
});

// #589 (Core PDF p.128-129, p.193): starting a vehicle, stopping it, and Run: an Action each.
router.post('/encounter/:campaignId/combatants/:combatantId/start-vehicle', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const body = asObject(req.body);
    const [owned, row] = [ownValue(body, 'inventory_id'), ownValue(body, 'vehicle_id')];
    if (owned !== undefined && row !== undefined) throw new ValidationError(VEHICLE_TARGET_ERRORS.ONE_ID); // #590
    const which = row === undefined ? { item: validateInventoryId(owned) } : { row: readVehicleId(row) };
    const plugs = validateOptionalBoolean(ownValue(body, 'plugs'), 'plugs') ?? false;
    const { driving } = await rowAction(svc, campaignId, combatantId, () => svc.combatService.startVehicle(campaignId, combatantId, which, plugs));
    res.json({ driving });
  } catch (error) { next(error); }
});

function readVehicleId(value: unknown): string {
  if (typeof value !== 'string' || !isValidUUID(value)) throw new ValidationError(VEHICLE_TARGET_ERRORS.VEHICLE_ID);
  return value;
}

// #590 (Core PDF p.192): a vehicle joins the fight as a row without a Turn; getting into one is an Action.
router.post('/encounter/:campaignId/vehicles', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const wanted = readNewVehicle(req.body);
    if (!wanted) throw new ValidationError(VEHICLE_TARGET_ERRORS.REQUEST);
    res.status(201).json({ combatant: await svc.combatService.addVehicle(campaignId, wanted) });
  } catch (error) { next(error); }
});
router.post('/encounter/:campaignId/combatants/:combatantId/board', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const vehicleId = readVehicleId(ownValue(asObject(req.body), 'vehicle_id'));
    const { aboard } = await rowAction(svc, campaignId, combatantId, () => svc.combatService.board(campaignId, combatantId, vehicleId));
    res.json({ aboard });
  } catch (error) { next(error); }
});
for (const [path, act] of [['stop-vehicle', 'stopVehicle'], ['run', 'run']] as const) {
  router.post(`/encounter/:campaignId/combatants/:combatantId/${path}`, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const svc = (req as ServiceRequest).services;
      const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
      const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
      await rowAction(svc, campaignId, combatantId, async () => svc.encounterService[act](campaignId, combatantId));
      res.json({ done: true });
    } catch (error) { next(error); }
  });
}

// #593 (Core PDF p.165): out of a vehicle on an ejector seat, on the table's word: no Action.
router.post('/encounter/:campaignId/combatants/:combatantId/eject', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const { rotor, ...rest } = (req.body ?? {}) as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || (rotor !== undefined && typeof rotor !== 'boolean')) throw new ValidationError(SECURITY_ERRORS.EJECT);
    const result = await svc.netrunningService.eject(campaignId, combatantId, rotor === true);
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

// #600 (Core PDF p.347): waking somebody who sleeps, the Action of whoever touches them.
router.post('/encounter/:campaignId/combatants/:combatantId/wake', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const body = asObject(req.body);
    const [targetId, reach] = [ownValue(body, 'target_id'), ownValue(body, 'in_reach')];
    if (typeof targetId !== 'string' || !isValidUUID(targetId)) throw new ValidationError(GRAPPLE_ERRORS.WAKE);
    if (typeof reach !== 'boolean') throw new ValidationError(CLOSE_ERRORS.REACH_REQUIRED);
    if (!reach) throw new ConflictError(CLOSE_ERRORS.OUT_OF_REACH);
    await rowAction(svc, campaignId, combatantId, async () => svc.encounterService.wakeUp(campaignId, combatantId, targetId));
    res.json({ asleep: false });
  } catch (error) { next(error); }
});

// #537 (Core PDF p.181-182): a hazard that hurts every Turn begins or ends for a combatant (by id, or by the name the GM uses): no Action, no Turn.
for (const end of [false, true]) {
  router.post(end ? '/hazard/end' : '/hazard', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const campaignId = validateCampaignId(req.body?.campaign_id);
      const request = readHazardRequest(req.body, isValidUUID, end);
      if (!request) throw new ValidationError(HAZARD_ERRORS.INVALID);
      const svc = (req as ServiceRequest).services;
      const result = await svc.netrunningService.hazard(campaignId, request, end);
      res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
    } catch (error) { next(error); }
  });
}

// #538 (Core PDF p.182): somebody falls: the edge, the damage and the Broken Leg in one go. No Action, no Turn.
router.post('/fall', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readFallRequest(req.body, isValidUUID);
    if (!request) throw new ValidationError(FALL_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const result = await svc.netrunningService.fall(campaignId, request);
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

// #591 (Core PDF p.193): a vehicle hits something: one roll for both sides, and the injury of everybody in the crash. No Action, no Turn.
router.post('/ram', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readRamRequest(req.body);
    if (!request) throw new ValidationError(RAM_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const result = await svc.netrunningService.ram(campaignId, request);
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

// #595 (Core PDF p.165): a tank of NOS, the driver's Action for one more Move Action.
router.post('/encounter/:campaignId/combatants/:combatantId/nos', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    if (Object.keys((req.body ?? {}) as object).length > 0) throw new ValidationError(KIT_ERRORS.INVALID);
    res.json({ combatant: await rowAction(svc, campaignId, combatantId, () => svc.combatService.useNos(campaignId, combatantId)) });
  } catch (error) { next(error); }
});

// #595 (Core PDF p.166): a spike strip behind the vehicle, the driver's Action. The server rolls for every driver who follows.
router.post('/spike-strip', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readStripRequest(req.body);
    if (!request) throw new ValidationError(STRIP_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const result = await rowAction(svc, campaignId, request.driver, () => svc.combatService.laySpikes(campaignId, request));
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

// #601 (Core PDF p.346): the GM names a piece that a failed check against an EMP puts out of order. No Action, no Turn.
router.post('/emp', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const [name, side] = [ownValue(asObject(req.body), 'name'), ownValue(asObject(req.body), 'side')];
    if (typeof name !== 'string' || name.trim() === '' || name.length > 200 || (side !== undefined && !isSide(side))) throw new ValidationError(SHORTED_ERRORS.INVALID);
    res.json(await (req as ServiceRequest).services.combatService.pickShorted(campaignId, name, side));
  } catch (error) { next(error); }
});

// #539 (Core PDF p.182): somebody gets a poison or a drug and has to resist it, or a drug is over. No Action, no Turn.
router.post('/dose', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readDoseRequest(req.body, isValidUUID);
    if (!request) throw new ValidationError(DOSE_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const result = await svc.netrunningService.dose(campaignId, request);
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});
router.post('/dose/end', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readDrugEnd(req.body, isValidUUID);
    if (!request) throw new ValidationError(DOSE_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const result = await svc.netrunningService.endDrug(campaignId, request);
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

// #611: a street drug somebody wants (the character's own dose, their Action in a fight), or one the table says the character was given. Forced on somebody: `/attack`.
router.post('/street-drug', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readDrugRequest(req.body, isValidUUID);
    if (!request) throw new ValidationError(DRUG_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const act = () => svc.combatService.streetDrug(campaignId, request);
    if ('item' in request) await checkByPlayer(svc, campaignId);
    const dosed = await ('item' in request ? svc.netrunningService.meatAction(campaignId, act) : act());
    res.json({ dosed, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});
router.post('/street-drug/end', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readDrugOver(req.body, isValidUUID);
    if (!request) throw new ValidationError(DRUG_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const ended = await svc.combatService.endStreetDrug(campaignId, request);
    res.json({ ended, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

// #612: the GM says that somebody flashes out: an Action is lost. None is taken and no Turn moves.
router.post('/flash-out', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const who = readFlashRequest(req.body, isValidUUID);
    if (!who) throw new ValidationError(FLASH_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const flashed = await svc.combatService.flashOut(campaignId, who);
    res.json({ flashed, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

// #538: the character is out in extreme cold or heat, or safe from it again. What that costs comes with the days that pass.
router.post('/exposure', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, on, name, ...rest } = req.body ?? {};
    const campaignId = validateCampaignId(campaign_id);
    if (typeof on !== 'boolean' || (name !== undefined && (typeof name !== 'string' || name.length > 200)) || Object.keys(rest).length > 0) throw new ValidationError(EXPOSURE_ERRORS.INVALID);
    await (req as ServiceRequest).services.netrunningService.exposure(campaignId, on, name);
    res.json({ exposed: on });
  } catch (error) { next(error); }
});

// #526: somebody goes down or out for a reason the app does not roll, or is awake again. What the table says, for the player's row too: no Action, no Turn.
router.post('/encounter/:campaignId/combatants/:combatantId/condition', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const body = asObject(req.body);
    const flag = (key: 'prone' | 'unconscious' | 'asleep' | 'machine' | 'mounted') => validateOptionalBoolean(ownValue(body, key), key);
    const [aboard, moving, outside] = [ownValue(body, 'aboard'), ownValue(body, 'moving'), ownValue(body, 'outside')]; // #590, #591
    if ((outside !== undefined && (typeof outside !== 'boolean' || typeof aboard !== 'string')) || (aboard !== undefined && aboard !== null && !(typeof aboard === 'string' && isValidUUID(aboard))) || (moving !== undefined && typeof moving !== 'boolean')) throw new ValidationError(VEHICLE_TARGET_ERRORS.CONDITION);
    const change = { aboard: aboard as string | null | undefined, outside, moving, prone: flag('prone'), unconscious: flag('unconscious'), asleep: flag('asleep'), machine: flag('machine'), mounted: flag('mounted'), outage: ownValue(body, 'outage') as false | undefined };
    if (change.outage !== undefined && change.outage !== false) throw new ValidationError(GRAPPLE_ERRORS.CONDITION); // #601: a failed check begins one
    if (Object.values(change).every((v) => v === undefined)) throw new ValidationError(GRAPPLE_ERRORS.CONDITION);
    if (change.unconscious !== undefined && change.asleep !== undefined) throw new ValidationError(GRAPPLE_ERRORS.CONTRADICTION);
    const { prone, unconscious, asleep, machine, mounted, aboard: inside, outside: onTop, vehicle } = svc.encounterService.setCondition(campaignId, combatantId, change);
    res.json({ prone, unconscious, asleep: asleep === true, machine: machine === true, mounted: mounted === true, ...(inside ? { aboard: inside, ...(onTop ? { outside: true } : {}) } : {}), ...(vehicle ? { moving: vehicle.moving === true } : {}) });
  } catch (error) { next(error); }
});

const NPC_DAMAGE_KEYS: ReadonlySet<string> = new Set(['amount', 'location', 'attack_kind']);

// #655: GM-entered damage on an NPC, with the `/damage` body rules and texts (a location = an attack hit, none =
// direct damage), written through the shared hit function. Any other key -> 400.
router.post('/encounter/:campaignId/combatants/:combatantId/damage', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const combatantId = validateUuidField(req.params.combatantId, 'combatant_id');
    const raw: unknown = req.body;
    const body = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (Object.keys(body).some((k) => !NPC_DAMAGE_KEYS.has(k))) throw new ValidationError('Invalid damage request');
    const own = (k: string): unknown => (Object.hasOwn(body, k) ? body[k] : undefined);
    const amount = validateIntIn(own('amount'), 0, 1000, DAMAGE_ROUTE_ERRORS.AMOUNT);
    const location = own('location') === 'weak_point' ? 'weak_point' as const : validateOptionalLocation(own('location')); // #590: of a vehicle
    const kind = own('attack_kind');
    const attackKind: AttackKind | undefined = kind === undefined
      ? undefined
      : validateOneOf(kind, ATTACK_KINDS, DAMAGE_ROUTE_ERRORS.ATTACK_KIND);
    res.json(await svc.combatService.applyNpcDamage(campaignId, combatantId, amount, location, attackKind));
  } catch (error) { next(error); }
});

// #469: roll Initiative for every unrolled row; `modifiers` (#468) apply to the player's roll only.
router.post('/encounter/:campaignId/initiative', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const terms = parseModifiers((req.body ?? {}) as Record<string, unknown>, svc);
    const luck = parseLuck(req.body);
    const encounter = await svc.combatService.rollInitiative(campaignId, terms, (act) => svc.netrunningService.withTurn(campaignId, act), luck);
    if (luck > 0) await mirrorSheet(svc, campaignId);
    res.json({ encounter });
  } catch (error) { next(error); }
});

// #528: an ambush, before Initiative. `modifiers` and Luck go into the player's own roll.
router.post('/encounter/:campaignId/ambush', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const side = (raw: unknown): string[] => {
      if (!Array.isArray(raw) || raw.length < 1 || raw.length > COMBATANT_LIMITS.combatants || !raw.every((id) => typeof id === 'string' && isValidUUID(id))) throw new ValidationError(AMBUSH_ERRORS.SIDES);
      return [...new Set(raw as string[])];
    };
    const [ambushers, victims] = [side(body.ambushers), side(body.victims)];
    const modifiers = parseModifiers(body, svc);
    const luck = parseLuck(req.body);
    const result = await svc.combatService.ambush(campaignId, { ambushers, victims, modifiers, luck });
    if (luck > 0) await mirrorSheet(svc, campaignId);
    res.json(result);
  } catch (error) { next(error); }
});

const TURN_VERSION_MAX = 2147483647;

/** The Turn the client saw. */
function readExpectedVersion(version: unknown): number {
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0 || version > TURN_VERSION_MAX) {
    throw new ValidationError('expected_version must be a non-negative integer');
  }
  return version;
}

// #787: the GM plays the active NPC's Turn in steps. The model is asked in the first and the third; the server rolls in between.
router.post('/encounter/:campaignId/enemy-turn', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const body = asObject(req.body);
    const activeId = validateUuidField(ownValue(body, 'expected_active_id'), 'expected_active_id');
    const version = readExpectedVersion(ownValue(body, 'expected_version'));
    const sessionId = ownValue(body, 'session_id');
    if (sessionId !== undefined) await requireOwnSession(req, campaignId, sessionId);
    // #788: whoever plays the Turn by hand after all ends the request; the GM's answer then does nothing
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableEnded) gone.abort(); });
    res.json(await svc.enemyTurnService.begin(campaignId, { activeId, version }, sessionId as string | undefined, gone.signal));
  } catch (error) { next(error); }
});

for (const step of ['react', 'story', 'stop'] as const) router.post(`/encounter/:campaignId/enemy-turn/${step}`, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const body = asObject(req.body);
    const id = validateUuidField(ownValue(body, 'id'), 'id');
    if (step !== 'react') return void res.json(await svc.enemyTurnService[step](campaignId, id));
    const shot = validateOneOf(ownValue(body, 'shot'), [1, 2] as const, ENEMY_TURN_ERRORS.SHOT);
    const reaction = validateOneOf(ownValue(body, 'reaction'), ENEMY_REACTIONS, ENEMY_TURN_ERRORS.REACTION);
    res.json(await svc.enemyTurnService.react(campaignId, { id, shot, reaction }));
  } catch (error) { next(error); }
});

// #789: back to the beginning of the Turn that is going on.
router.post('/encounter/:campaignId/undo', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const body = asObject(req.body);
    const activeId = validateUuidField(ownValue(body, 'expected_active_id'), 'expected_active_id');
    const version = readExpectedVersion(ownValue(body, 'expected_version'));
    const sessionId = ownValue(body, 'session_id');
    if (sessionId !== undefined) await requireOwnSession(req, campaignId, sessionId);
    const message = await svc.turnUndoService.undo(campaignId, { activeId, version }, sessionId as string | undefined);
    res.json({ encounter: await svc.combatService.getEncounterView(campaignId), ...(message ? { message } : {}) });
  } catch (error) { next(error); }
});

// #469: end the active turn. Compare-and-swap on the turn the client saw (both keys required; `null` = no active row).
router.post('/encounter/:campaignId/next-turn', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    const raw: unknown = req.body;
    const body = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (!Object.hasOwn(body, 'expected_active_id') || !Object.hasOwn(body, 'expected_version')) {
      throw new ValidationError('expected_active_id and expected_version are required');
    }
    if (Object.keys(body).some((k) => k !== 'expected_active_id' && k !== 'expected_version')) {
      throw new ValidationError('Invalid next-turn request');
    }
    const activeId = body.expected_active_id;
    if (activeId !== null && (typeof activeId !== 'string' || !isValidUUID(activeId))) {
      throw new ValidationError('Invalid expected_active_id');
    }
    const version = readExpectedVersion(body.expected_version);
    await svc.netrunningService.withTurn(campaignId, () => svc.encounterService.nextTurn(campaignId, { activeId, version }));
    res.json({ encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});

router.post('/encounter/:campaignId/end', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateUuidField(req.params.campaignId, 'campaign_id');
    await svc.netrunningService.endFight(campaignId);
    res.json({ encounter: null });
  } catch (error) { next(error); }
});

// 3. POST /damage (#472). `amount` is an integer 0-1000. With `location` it is a Melee or Ranged Attack hit (SP,
// ablation, head x2 as an Aimed Shot, the Mortally Wounded injury; `attack_kind` optional, default ranged); without
// one it is direct damage (HP only; `attack_kind` is ignored). `interpose_shield` sends it to the equipped shield.
router.post('/damage', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, amount, location, attack_kind, interpose_shield, source } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    if (source !== undefined && source !== 'gm') throw new ValidationError(DAMAGE_ROUTE_ERRORS.SOURCE);
    const validAmount = validateIntIn(amount, 0, 1000, DAMAGE_ROUTE_ERRORS.AMOUNT);
    const validLocation = validateOptionalLocation(location);
    const attackKind: AttackKind | undefined = attack_kind === undefined
      ? undefined
      : validateOneOf(attack_kind, ATTACK_KINDS, DAMAGE_ROUTE_ERRORS.ATTACK_KIND);
    const interposeShield = validateOptionalBoolean(interpose_shield, 'interpose_shield');

    const result = await svc.combatService.applyDamage(validCampaignId, validAmount, validLocation, { interposeShield, attackKind, byGm: source === 'gm' });

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 4. POST /heal - Heal (#472: `amount` an integer 1-1000)
router.post('/heal', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, amount } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validAmount = validateIntIn(amount, 1, 1000, DAMAGE_ROUTE_ERRORS.HEAL_AMOUNT);

    const result = await svc.combatService.heal(validCampaignId, validAmount);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 5. POST /treat-injury - Quick Fix or Treatment of a Critical Injury (skill + DV from the injury table) by an NPC of the campaign
// (`treater_id`, #534) or, a Quick Fix only, by the character. `actor_tech` and `skill_level` only count where nothing is stored for the NPC.
router.post('/treat-injury', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, injury_name, body_part, kind, skill, skill_level, actor_tech, treater_id, replacement, side } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validInjuryName = validateString(injury_name, 'injury_name', MAX_INJURY_NAME_LENGTH);
    const validBodyPart = validateOneOf(body_part, ['head', 'body'] as const, 'body_part must be "head" or "body"');
    const validKind: TreatmentKind = validateOneOf(kind, TREATMENT_KINDS, 'kind must be "quick_fix" or "treatment"');
    const validSkill: CareSkill = validateOneOf(skill, CARE_SKILLS, `skill must be one of: ${CARE_SKILLS.join(', ')}`);
    const treaterId = treater_id === undefined ? undefined : validateUuidField(treater_id, 'treater_id');
    const validLevel = skill_level === undefined ? undefined : validateLevel(skill_level, 'skill_level');
    const validTech = validateOptionalTech(actor_tech, 20);

    if (treaterId === undefined && validKind === 'quick_fix') await svc.combatService.checkPlayerAwake(validCampaignId); // #526
    const result = await svc.combatService.treatInjury(validCampaignId, {
      injuryName: validInjuryName,
      bodyPart: validBodyPart,
      side: readSide(side),
      kind: validKind,
      skill: validSkill,
      treaterId,
      skillLevel: validLevel,
      actorTech: validTech,
      replacement, // #316: checked by `readReplacement` against the injury
    });

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 5b. POST /rest - End of day: Quick Fixes wear off; natural healing when stabilized (pushed => wounds reopen)
router.post('/rest', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, pushed, in_hospital } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validPushed = validateOptionalBoolean(pushed, 'pushed') ?? false;

    const result = await svc.combatService.rest(validCampaignId, { pushed: validPushed, inHospital: validateOptionalBoolean(in_hospital, 'in_hospital') });

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// POST /pass-time - Hours pass outside combat and the NET (#567): cyberdeck installs and repairs (#495) get done
router.post('/pass-time', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, hours, from } = req.body as Record<string, unknown>;
    const validCampaignId = validateCampaignId(campaign_id);
    const validHours = validateIntIn(hours, 1, PASS_HOURS_MAX, REPAIR_ERRORS.HOURS);
    if (from !== undefined && !isGameDate(from)) throw new ValidationError(CLOCK_ERRORS.DATE);
    res.json(await (req as ServiceRequest).services.combatService.passTime(validCampaignId, validHours, from));
  } catch (error) {
    next(error);
  }
});

// POST /hustle - The character works a free week (#622): the server rolls on the table of their Role and pays
router.post('/hustle', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, from } = req.body as Record<string, unknown>;
    const validCampaignId = validateCampaignId(campaign_id);
    if (from !== undefined && !isGameDate(from)) throw new ValidationError(CLOCK_ERRORS.DATE);
    res.json(await (req as ServiceRequest).services.combatService.hustle(validCampaignId, from));
  } catch (error) {
    next(error);
  }
});

// POST /service - Pays something from the services list (#623): `name` and `quantity`, or `message_id` for what the GM's newest message offers
router.post('/service', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, name, quantity, message_id } = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(campaign_id);
    if (message_id !== undefined && (name !== undefined || quantity !== undefined)) throw new ValidationError(SERVICE_ERRORS.INVALID);
    const order = message_id !== undefined ? { message_id: validateUuidField(message_id, 'message_id') } : {
      name: validateString(name, 'name', 200), quantity: validateIntIn(quantity ?? 1, 1, SERVICE_QUANTITY_MAX, SERVICE_ERRORS.QUANTITY),
    };
    const svc = (req as ServiceRequest).services;
    const done = await svc.combatService.buyService(campaignId, order);
    res.json(done);
  } catch (error) {
    next(error);
  }
});

// POST /hospital - Hospital care (#623, Core Rulebook PDF p.226): `care` stabilize, or treat with the injury and what replaces a lost part
router.post('/hospital', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, care, injury_name, body_part, replacement, side } = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(campaign_id);
    const what = validateOneOf(care, ['stabilize', 'treat'] as const, HOSPITAL_ERRORS.CARE);
    res.json(await (req as ServiceRequest).services.combatService.hospitalCare(campaignId, what === 'stabilize' ? { care: what } : {
      care: what,
      injury_name: validateString(injury_name, 'injury_name', MAX_INJURY_NAME_LENGTH),
      body_part: validateOneOf(body_part, ['head', 'body'] as const, 'body_part must be "head" or "body"'),
      side: readSide(side),
      replacement, // #316: checked by `readReplacement` against the injury
    }));
  } catch (error) {
    next(error);
  }
});

// POST /hospital/checkout - The visit ends and is paid; what the money does not cover is due when the next month begins (#623)
router.post('/hospital/checkout', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await (req as ServiceRequest).services.combatService.hospitalCheckout(validateCampaignId((req.body as Record<string, unknown>).campaign_id)));
  } catch (error) {
    next(error);
  }
});

// PUT /date - Says what day it is in the game (#618); no time passes
router.put('/date', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, date } = req.body as Record<string, unknown>;
    const validCampaignId = validateCampaignId(campaign_id);
    if (!isGameDate(date)) throw new ValidationError(CLOCK_ERRORS.DATE);
    res.json(await (req as ServiceRequest).services.combatService.setDate(validCampaignId, date));
  } catch (error) {
    next(error);
  }
});

// GET /night-market/:campaignId - The open Night Market (#620) or null, and the ways into another one (#121)
router.get('/night-market/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await (req as ServiceRequest).services.nightMarketService.read(validateCampaignId(req.params.campaignId)));
  } catch (error) {
    next(error);
  }
});

// POST /night-market - The character enters the Night Market of the GM's newest message (#121): `by` a Fixer contact or an
// invitation (`id`), or the password. The server rolls what it has.
router.post('/night-market', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!validateMarketEntry(req.body)) throw new ValidationError(formatInventoryValidationErrors(validateMarketEntry.errors));
    const { campaign_id, message_id, by, id } = req.body as { campaign_id: string; message_id: string; by: WayIn; id?: string };
    const campaignId = validateCampaignId(campaign_id);
    const svc = (req as ServiceRequest).services;
    await checkByPlayer(svc, campaignId);
    res.status(201).json({ market: await svc.nightMarketService.enter(campaignId, validateUuidField(message_id, 'message_id'), { by, id }) });
  } catch (error) {
    next(error);
  }
});

// POST /night-market/:campaignId/trade - Offers gear for something on the shelves (#122); the host accepts, declines or names something else
router.post('/night-market/:campaignId/trade', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.params.campaignId);
    const offer = readTradeOffer(req.body);
    if (!offer) throw new ValidationError(BARTER_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    await checkByPlayer(svc, campaignId);
    res.json(await svc.barterService.offer(campaignId, offer));
  } catch (error) {
    next(error);
  }
});

// POST /night-market/:campaignId/trade/:tradeId/take - Takes what the host offered instead (#122)
router.post('/night-market/:campaignId/trade/:tradeId/take', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const campaignId = validateCampaignId(req.params.campaignId);
    const svc = (req as ServiceRequest).services;
    await checkByPlayer(svc, campaignId);
    res.json(await svc.barterService.take(campaignId, validateUuidField(req.params.tradeId, 'tradeId')));
  } catch (error) {
    next(error);
  }
});

// POST /night-market/:campaignId/close - The market packs up (#620)
router.post('/night-market/:campaignId/close', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await (req as ServiceRequest).services.nightMarketService.close(validateCampaignId(req.params.campaignId));
    res.json({ market: null });
  } catch (error) {
    next(error);
  }
});

// POST /grant-items - Items the GM puts into the campaign character's inventory (#498), free of charge. The entries are
// model output: each is refused by itself, with a fixed text; the log never holds one.
router.post('/grant-items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, items } = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(campaign_id);
    if (!Array.isArray(items) || items.length === 0) throw new ValidationError('Invalid items');
    if (items.length > GRANT_LIMITS.items) throw new ValidationError(GRANT_ERRORS.TOO_MANY);
    const characterId = svc.campaignManager.getCampaignCharacterId(campaignId);
    if (!characterId) throw new ConflictError(GRANT_ERRORS.NO_CHARACTER);
    const results = svc.inventoryService.grantItems(characterId, items);
    if (results.some((r) => r.status === 'refused')) console.warn('[game] GM item refused');
    res.status(201).json({ character_id: characterId, results });
  } catch (error) {
    next(error);
  }
});

// POST /humanity-loss - the Humanity Loss of an event in the GM's newest message (#557, Core Rulebook PDF p.232): the player takes it,
// the server reads the message, rolls and applies. 409 `TRAUMA_ERRORS` for any other message, a second time, or without catalog data.
router.post('/humanity-loss', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, message_id } = (req.body ?? {}) as Record<string, unknown>;
    const campaignId = validateCampaignId(campaign_id);
    res.json(await (req as ServiceRequest).services.combatService.takeHumanityLoss(campaignId, validateUuidField(message_id, 'message_id')));
  } catch (error) {
    next(error);
  }
});

// POST /harvest - one piece of cyberware out of the body in the GM's newest message (#558, Core Rulebook PDF p.227). With a surgeon (`by`)
// hours pass; a chip or a Cyberarm on a Quick Change Mount takes an Action. The offer is read from the stored message.
router.post('/harvest', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!validateHarvest(req.body)) throw new ValidationError(formatInventoryValidationErrors(validateHarvest.errors));
    const { campaign_id, message_id, index, by, tech, skill_level } = req.body as { campaign_id: string; message_id: string; index: number; by?: 'medtech' | 'self'; tech?: number; skill_level?: number };
    const campaignId = validateCampaignId(campaign_id);
    const messageId = validateUuidField(message_id, 'message_id');
    const { combatService, netrunningService, campaignManager } = (req as ServiceRequest).services;
    if (by) {
      res.json(await combatService.harvest(campaignId, messageId, index, { method: by, tech, skill_level }));
      return;
    }
    const owner = campaignManager.getCampaignCharacterId(campaignId) ?? '';
    res.json(await netrunningService.changeCyberware(campaignId, owner, () => true, (state) => combatService.harvestWithAnAction(campaignId, state, messageId, index)));
  } catch (error) {
    next(error);
  }
});

// 5c. POST /stabilize - TECH + First Aid or Paramedic + 1d10 vs the Wound State DV. `combatant_id` (#786): who in the fight does it,
// their Action; `treater_id` (#534): an NPC of the campaign who is not in it; neither: the character. The numbers stored for them count (#531);
// `actor_tech` and `skill_level` are what the GM says where nothing is stored.
router.post('/stabilize', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, skill, skill_level, actor_tech, combatant_id, treater_id } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validSkill: StabilizeSkill = validateOneOf(skill, STABILIZE_SKILLS, 'skill must be "First Aid" or "Paramedic"');
    const validLevel = skill_level === undefined ? undefined : validateLevel(skill_level, 'skill_level');
    const validTech = validateOptionalTech(actor_tech, 20);
    const treaterId = treater_id === undefined ? undefined : validateUuidField(treater_id, 'treater_id');
    if (treaterId !== undefined && combatant_id !== undefined) throw new ValidationError(AID_ERRORS.ONE_HELPER);
    const playerId = svc.encounterService.getActive(validCampaignId)?.combatants.find((c) => c.kind === 'player')?.id;
    // Nobody named: the character, whose Action it is in a fight too
    const combatantId = combatant_id !== undefined ? validateUuidField(combatant_id, 'combatant_id') : treaterId === undefined ? playerId : undefined;

    const own = treaterId === undefined && combatantId === playerId; // in a run too it is the Meat Action of the Turn
    if (own && validTech !== undefined) throw new ValidationError(AID_ERRORS.OWN_TECH);
    if (own) await svc.combatService.checkPlayerAwake(validCampaignId); // #526
    const aid = () => svc.combatService.stabilize(validCampaignId, { skill: validSkill, skillLevel: validLevel, actorTech: validTech, combatantId, treaterId });
    res.json(await (own ? svc.netrunningService.meatAction(validCampaignId, aid) : aid()));
  } catch (error) {
    next(error);
  }
});

// #542 (Core PDF p.224-225): a call for Trauma Team, an Action in a fight, by the character or (`combatant_id`) somebody else in it; and the
// team leaving with the character, on the table's word.
router.post('/trauma-team', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, combatant_id, ...rest } = req.body ?? {};
    const campaignId = validateCampaignId(campaign_id);
    if (Object.keys(rest).length > 0) throw new ValidationError(CALL_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const callerId = combatant_id === undefined ? undefined : validateUuidField(combatant_id, 'combatant_id');
    const own = callerId === undefined || callerId === svc.encounterService.getActive(campaignId)?.combatants.find((c) => c.kind === 'player')?.id;
    if (own) await checkByPlayer(svc, campaignId);
    const act = () => svc.combatService.callTraumaTeam(campaignId, callerId);
    const result = await (own ? svc.netrunningService.meatAction(campaignId, act) : act());
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});
router.post('/trauma-team/leave', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, ...rest } = req.body ?? {};
    const campaignId = validateCampaignId(campaign_id);
    if (Object.keys(rest).length > 0) throw new ValidationError(CALL_ERRORS.INVALID);
    res.json({ event: await (req as ServiceRequest).services.netrunningService.leaveWithTraumaTeam(campaignId) });
  } catch (error) { next(error); }
});

// #540 (Core PDF p.353-354): a Medtech puts somebody into a Cryopump or a Cryotank, an Action in a fight like first aid; out of it, new
// charges and a device that works again are no Actions.
router.post('/stasis', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readStasisRequest(req.body);
    if (!request) throw new ValidationError(STASIS_ERRORS.INVALID);
    const playerId = svc.encounterService.getActive(campaignId)?.combatants.find((c) => c.kind === 'player')?.id;
    const own = request.treater === undefined && (request.combatant === undefined || request.combatant === playerId);
    if (own) await checkByPlayer(svc, campaignId);
    const act = () => svc.combatService.putInStasis(campaignId, request);
    const result = await (own ? svc.netrunningService.meatAction(campaignId, act) : act());
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});
router.post('/stasis/end', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, patient_id, ...rest } = req.body ?? {};
    const campaignId = validateCampaignId(campaign_id);
    if (Object.keys(rest).length > 0) throw new ValidationError(STASIS_ERRORS.INVALID);
    const svc = (req as ServiceRequest).services;
    const result = await svc.combatService.endStasis(campaignId, patient_id === undefined ? undefined : validateUuidField(patient_id, 'patient_id'));
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});
router.post('/stasis/refuel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, item_id, charges, ...rest } = req.body ?? {};
    const campaignId = validateCampaignId(campaign_id);
    if (Object.keys(rest).length > 0) throw new ValidationError(STASIS_ERRORS.INVALID);
    res.json(await (req as ServiceRequest).services.combatService.refuelPump(campaignId, validateInventoryId(item_id), validateIntIn(charges, 1, 20, STASIS_ERRORS.INVALID)));
  } catch (error) { next(error); }
});
router.post('/stasis/mend', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, item_id, ...rest } = req.body ?? {};
    const campaignId = validateCampaignId(campaign_id);
    if (Object.keys(rest).length > 0) throw new ValidationError(STASIS_ERRORS.INVALID);
    await (req as ServiceRequest).services.combatService.mendDevice(campaignId, validateInventoryId(item_id));
    res.json({ broken: false });
  } catch (error) { next(error); }
});

// 6. POST /repair - Start repairing one damaged item (#495, Core Rulebook PDF p.141-143): a TECH check against the DV of its Price
// Category, rolled now; the hours pass with /pass-time or /rest. The character does it (own TECH and skill, read here, Luck
// allowed), or an NPC of the campaign (`treater_id`, #536; `actor_tech` and
// `skill_level` only count where nothing is stored for them). A foreign or unknown row and a campaign without a character
// row -> 404 'Inventory item'.
router.post('/repair', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, inventory_id, window, skill, treater_id, actor_tech, skill_level } = req.body as Record<string, unknown>;
    const validCampaignId = validateCampaignId(campaign_id);
    if (window !== undefined && !isWindow(window)) throw new ValidationError(REPAIR_ERRORS.WINDOW); // #593
    const inventoryId = validateInventoryId(inventory_id);
    const validSkill = skill === undefined ? undefined : validateOneOf(skill, REPAIR_SKILLS, REPAIR_ERRORS.WRONG_SKILL);
    if (treater_id === undefined && (actor_tech !== undefined || skill_level !== undefined)) throw new ValidationError(REPAIR_ERRORS.HELPER);
    const helper = treater_id === undefined ? undefined : {
      treaterId: validateUuidField(treater_id, 'treater_id'),
      ...(actor_tech === undefined ? {} : { actorTech: validateIntIn(actor_tech, 1, 20, REPAIR_ERRORS.HELPER) }),
      ...(skill_level === undefined ? {} : { skillLevel: validateIntIn(skill_level, 0, 10, REPAIR_ERRORS.HELPER) }),
    };
    if (!helper) await checkByPlayer(svc, validCampaignId);
    const luck = parseLuck(req.body);
    if (helper && luck > 0) throw new ValidationError(REPAIR_ERRORS.HELPER_LUCK);
    const terms = parseModifiers(req.body as Record<string, unknown>, svc);
    const result = await svc.combatService.repair(validCampaignId, { inventoryId, window, skill: validSkill, helper, terms, luck });
    if (luck > 0) await mirrorSheet(svc, validCampaignId);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 6b. POST /repair/cancel - Stop an open repair; the hours spent are lost.
router.post('/repair/cancel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, inventory_id } = req.body as Record<string, unknown>;
    res.json(await (req as ServiceRequest).services.combatService.cancelRepair(validateCampaignId(campaign_id), validateInventoryId(inventory_id)));
  } catch (error) {
    next(error);
  }
});

// #588: a vehicle of the character loses SDP (Core Rulebook PDF p.192), on the table's word: no Action.
router.post('/vehicle-damage', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, inventory_id, vehicle_id, amount, window, ...rest } = (req.body ?? {}) as Record<string, unknown>;
    const { combatService } = (req as ServiceRequest).services;
    const campaignId = validateCampaignId(campaign_id);
    if (Object.keys(rest).length > 0) throw new ValidationError(VEHICLE_TARGET_ERRORS.REQUEST);
    if (vehicle_id !== undefined && inventory_id !== undefined) throw new ValidationError(VEHICLE_TARGET_ERRORS.ONE_ID);
    const loss = validateIntIn(amount, 1, 1000, VEHICLE_STATE_ERRORS.AMOUNT);
    if (window === undefined && vehicle_id === undefined) {
      res.json(await combatService.damageVehicle(campaignId, validateInventoryId(inventory_id), loss));
      return;
    }
    if (!isWindow(window)) throw new ValidationError(VEHICLE_TARGET_ERRORS.WINDOW); // #593
    res.json(await combatService.damageWindow(campaignId, vehicle_id === undefined ? { item: validateInventoryId(inventory_id) } : { row: readVehicleId(vehicle_id) }, window, loss));
  } catch (error) {
    next(error);
  }
});

// #593 (Core PDF p.165): opening a vehicle with a Security Upgrade without its key, an Action; and seeing through its cloak, which is none.
router.post('/vehicle-lock', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readLockRequest(req.body);
    if (!request) throw new ValidationError(SECURITY_ERRORS.LOCK);
    const playerId = svc.encounterService.getActive(campaignId)?.combatants.find((c) => c.kind === 'player')?.id;
    const own = request.combatant === undefined || request.combatant === playerId;
    if (own) await checkByPlayer(svc, campaignId);
    const [terms, luck] = [parseModifiers(req.body as Record<string, unknown>, svc), parseLuck(req.body)];
    const act = () => svc.combatService.openVehicle(campaignId, request, { terms, luck });
    const result = await (own ? svc.netrunningService.meatAction(campaignId, act) : act());
    if (luck > 0) await mirrorSheet(svc, campaignId);
    res.json({ ...result, encounter: await svc.combatService.getEncounterView(campaignId) });
  } catch (error) { next(error); }
});
router.post('/vehicle-spot', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateCampaignId(req.body?.campaign_id);
    const request = readSpotRequest(req.body);
    if (!request) throw new ValidationError(SECURITY_ERRORS.SPOT);
    const [terms, luck] = [parseModifiers(req.body as Record<string, unknown>, svc), parseLuck(req.body)];
    const result = await svc.combatService.spotVehicle(campaignId, request, { terms, luck });
    if (luck > 0) await mirrorSheet(svc, campaignId);
    res.json(result);
  } catch (error) { next(error); }
});

// 6c. POST /clear-jam - Clear one owned weapon's jam (#470, an Action, no check; Core Rulebook PDF p.343). Reads only
// campaign_id and inventory_id; a foreign row, a non-weapon row and a campaign without a character -> 404 'Inventory item'.
router.post('/clear-jam', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, inventory_id, combatant_id } = req.body as Record<string, unknown>;
    const validCampaignId = validateCampaignId(campaign_id);
    const validInventoryId = validateInventoryId(inventory_id);
    if (combatant_id !== undefined) { // #594: an NPC clears the jam of a weapon on the mount of the vehicle they are in
      const combatantId = validateUuidField(combatant_id, 'combatant_id');
      const row = svc.encounterService.getActive(validCampaignId)?.combatants.find((c) => c.id === combatantId);
      if (!row) throw new NotFoundError('Combatant');
      if (row.kind !== 'player') {
        res.json(await svc.combatService.clearJamAs(validCampaignId, combatantId, validInventoryId));
        return;
      }
    }
    await checkByPlayer(svc, validCampaignId);
    res.json(await svc.netrunningService.meatAction(validCampaignId, () => svc.combatService.clearJam(validCampaignId, validInventoryId), (r) => r.was_jammed));
  } catch (error) {
    next(error);
  }
});

// #548: switches the character's Speedware on, a Meat Action. The body is the campaign only.
router.post('/speedware', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaignId = validateCampaignId((req.body as Record<string, unknown>).campaign_id);
    await checkByPlayer(svc, campaignId);
    res.json(await svc.netrunningService.activateSpeedware(campaignId));
  } catch (error) {
    next(error);
  }
});

// 7. POST /death-save - A Death Save (#531): of the character, or of an NPC in the fight (`combatant_id`, by its own BODY)
router.post('/death-save', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, combatant_id } = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(campaign_id);
    const combatantId = combatant_id === undefined ? undefined : validateUuidField(combatant_id, 'combatant_id');
    res.json(await (req as ServiceRequest).services.netrunningService.deathSave(campaignId, combatantId));
  } catch (error) {
    next(error);
  }
});

// 7b. POST /wake - A minute has passed outside a fight: the character is no longer Unconscious (#531)
router.post('/wake', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await (req as ServiceRequest).services.combatService.wake(validateCampaignId((req.body as Record<string, unknown>).campaign_id));
    res.json({ unconscious: false });
  } catch (error) {
    next(error);
  }
});

// 8. GET /combat-status/:campaignId - Combat status
router.get('/combat-status/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const result = await svc.combatService.getStatus(req.params.campaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 8b. GET /characters - All character summaries across campaigns
// IMPORTANT: This parameterless route MUST be registered BEFORE /character/:campaignId
// to prevent Express from matching "characters" as a :campaignId parameter.
const MAX_CHARACTER_LIST = 50;
router.get('/characters', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const campaigns = await svc.campaignManager.list();
    const characters = [];
    let iterations = 0;
    for (const c of campaigns) {
      if (++iterations > MAX_CHARACTER_LIST) break;
      try {
        const summary = await svc.combatService.getCharacterSummary(c.id);
        if (summary) {
          characters.push({
            campaign_id: c.id,
            campaign_name: c.name,
            campaign_tone: c.tone,
            ...summary,
          });
        }
      } catch (err) {
        if (err instanceof NotFoundError) continue;
        console.error(`[characters] Failed to read campaign ${c.id}: ${err instanceof Error ? err.message : 'Unknown error'}`);
      }
    }
    res.set('Cache-Control', 'no-store');
    res.json(characters);
  } catch (error) { next(error); }
});

// 8c. GET /character/:campaignId - Full character for one campaign
router.get('/character/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }
    const campaignId = req.params.campaignId;
    const data = await svc.combatService.getCharacterData(campaignId);

    // Safety-net: V24 migration creates DB rows for all existing campaigns.
    // If a row is missing here it is a post-migration anomaly — log and continue.
    if (data.character && !data.campaign_character_id) {
      console.warn(`[lazy-migrate] No campaign character row found for campaign ${campaignId} after V24 migration`);
    }

    res.set('Cache-Control', 'no-store');
    res.json({
      character: data.character,
      reputation: data.reputation,
      corpo_heat: data.corpo_heat,
      source_character_id: data.source_character_id,
      campaign_character_id: data.campaign_character_id,
      game_date: dateOf(svc.campaignManager.gameTime(campaignId)), // #618
      street_drugs: svc.combatService.streetDrugs(campaignId, data.character), // #611
      skill_bonuses: svc.combatService.skillBonuses(campaignId), // #549: what the cyberware adds to Skills
      attack_bonuses: svc.combatService.attackGear(campaignId).bonuses, // #551: what cyberoptics add to attacks
      skill_chips: svc.combatService.chipGear(campaignId).chips, // #550: the Skills on working Skill Chips
    });
  } catch (error) { next(error); }
});

// 9. POST /reputation - Award a Reputation Level for a deed, or correct it (#625)
router.post('/reputation', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, ...body } = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(campaign_id);
    const award = readAward(body);
    if (typeof award === 'string') throw new ValidationError(award);
    res.json(await (req as ServiceRequest).services.reputationService.award(campaignId, award));
  } catch (error) {
    next(error);
  }
});

// #636: the places of the campaign, their Threat Rating and where the character is
router.get('/places/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await (req as ServiceRequest).services.placeService.view(validateCampaignId(req.params.campaignId)));
  } catch (error) {
    next(error);
  }
});

router.post('/place', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, ...body } = req.body as Record<string, unknown>;
    const campaignId = validateCampaignId(campaign_id);
    const change = readPlaceChange(body);
    if (typeof change === 'string') throw new ValidationError(change);
    res.json(await (req as ServiceRequest).services.placeService.change(campaignId, change));
  } catch (error) {
    next(error);
  }
});

router.post('/place/remove', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { campaign_id, name } = req.body as Record<string, unknown>;
    res.json(await (req as ServiceRequest).services.placeService.remove(validateCampaignId(campaign_id), name));
  } catch (error) {
    next(error);
  }
});

// 10. POST /faction-rep - Modify faction rep
router.post('/faction-rep', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, faction, amount, reason } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validFaction = validateFactionName(faction);
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      throw new ValidationError('amount must be a finite number');
    }
    const validReason = validateString(reason, 'reason', MAX_REASON_LENGTH);

    const result = await svc.reputationService.modifyFactionRep(validCampaignId, validFaction, amount, validReason);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 11. POST /heat - Add corpo heat
router.post('/heat', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id, amount, source } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);
    const validAmount = validatePositiveNumber(amount, 'amount');
    const validSource = validateString(source, 'source', MAX_REASON_LENGTH);

    const result = await svc.reputationService.addCorpoHeat(validCampaignId, validAmount, validSource);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 12. POST /heat-decay - Apply heat decay
router.post('/heat-decay', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { campaign_id } = req.body as Record<string, unknown>;

    const validCampaignId = validateCampaignId(campaign_id);

    const result = await svc.reputationService.applyHeatDecay(validCampaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 13. GET /reputation-status/:campaignId - Reputation status
router.get('/reputation-status/:campaignId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;

    if (!isValidUUID(req.params.campaignId)) {
      throw new ValidationError('Invalid campaign_id format');
    }

    const result = await svc.reputationService.getReputation(req.params.campaignId);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;
