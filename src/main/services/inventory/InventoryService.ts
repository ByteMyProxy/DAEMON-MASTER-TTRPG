import { BARTER_ERRORS, tradeText, type Given, type Good } from '../../../shared/rules/barter.js';
import { CHARGES_KEY, STASIS_BROKEN_KEY, STASIS_ERRORS, chargesLeft, isDeviceBroken, readStasisGear, type StasisGear, type StasisKind } from '../../../shared/combat/stasis.js';
import { inQuality, otherQualities, pricedAs, type BoughtQuality } from '../../../shared/data/weaponQuality.js';
import { isBroken, listPrice, lotSize, salePrice, saleTitle, SALE_ERRORS } from '../../../shared/rules/selling.js';
import { TRANSACTION_TYPES, type TransactionType } from '../../../shared/types/ledger.js';
import { readAmmoEffect, readSenseGuard, type Resisted } from '../../../shared/combat/ammoEffects.js';
import { readRof } from '../../../shared/combat/attackAction.js';
import { rangeNamesOf } from '../../../shared/combat/rangeTable.js';
import { MOUNT_ERRORS, isNaturalSide, sideText } from '../../../shared/data/cyberwareMounts.js';
import { v4 as uuidv4 } from 'uuid';
import { LOCATION_FULL_TEXT } from '../../../shared/utils/cyberware.js';
import { SPEEDWARE_LIMIT_TEXT, type Fight, type Speedware } from '../../../shared/data/speedware.js';
import { fittingHours, needsConnection, readAttachmentBonus } from '../../../shared/data/attackBonus.js';
import { meaningNameKey } from '../../../shared/types/gamedata.js';
import { FRAME_ERRORS, frameEffect, readFrame, wornFrames, workingPlugs, type FrameView } from '../../../shared/data/linearFrame.js';
import { NO_ATTACK_GEAR, attackGear, isConnected, type AttackGear, type Connecting } from '../../../shared/data/attackGear.js';
import { chipGear, type ChipGear } from '../../../shared/data/chipGear.js';
import { CHIP_ERRORS, CHIP_SKILL_KEY, chipSkillOf, readChipSkill } from '../../../shared/data/skillChip.js';
import {
  CAME_WITH_KEY, COATED_KEY, COAT_ERRORS, CYBERWEAPON_ERRORS, IN_CYBERWARE_KEY, classWeapon, coatedWith, firesRound, fitsHolder, heldIn, isBasicAmmo, namedWeapon, vialPoison, type Cyberweapon, type CyberwareHolds,
} from '../../../shared/data/cyberweapon.js';
import { gearSkillBonuses, skillBonusViews, type SkillBonus, type SkillBonusView } from '../../../shared/data/skillBonus.js';
import { buildSkillCatalogMap, skillMultiplier } from '../../../shared/rules/improvement.js';
import { DatabaseService } from '../database/sqlite.js';
import { GameDataService } from '../GameDataService.js';
import { ValidationError, NotFoundError, ConflictError } from '../../../shared/errors.js';
import { validCost } from '../../../shared/data/catalogGuards.js';
import { BATTERY_ERRORS, BATTERY_KEY, batteryOf, batteryStatus, packBattery, shotsLeft, sparePacks, usedAfterHours, usedAfterShots, type Battery } from '../../../shared/data/battery.js';
import { ATTACHED_KEY, FIT_ERRORS, attachedMelee, attachmentsByWeapon, feedWith, fitProblem, fittedOn, implantFitProblem, isClip, readUnderbarrel, underbarrelOf, type FitWeapon } from '../../../shared/data/attachments.js';
import { BIOMETRIC_KEY, EXOTIC_LIMITS, EXOTIC_ERRORS, exoticRuleLines, exoticRulesOf } from '../../../shared/combat/exoticRules.js';
import { AMMO_ERRORS, ATTACHMENT_ERRORS, ammoRoundsPerPurchase, isBuyableAmmo, purchasableAmmoTypes, isLotRounds } from '../../../shared/data/ammoUnit.js';
import { MAX_ITEM_DATA_BYTES, catalogItemJson, exceedsItemDataCap } from '../../../shared/data/catalogItemJson.js';
import {
  cashPaid, creationBudget, creationCharge, creationTotals, exceedsCreationBudget, installedHumanityLoss, kitMissing, linkArmDecks, loadDeck,
  patronInstallMissing, patronSpent, resolveCreationPurchases,
} from '../../../shared/data/creationPurchases.js';
import {
  GM_GRANTED_KEY, GRANT_ERRORS, freeNameFits, grantLookupOrder, readGrant, type GrantRequest, type GrantResult,
} from '../../../shared/data/gmGrant.js';
import { isUnpricedKey, unpricedKey } from '../../../shared/data/unpricedKey.js';
import { isShield, shieldRowHp, type ShieldHp } from '../../../shared/data/shields.js';
import {
  REPAIR_ERRORS, REPAIR_JOB_KEY, REPAIR_SKILL, readRepairJob, repairCost, repairJob, repairRule,
  type RepairHelper, type RepairJob, type RepairKind, type RepairRule, type RepairSkill, type RepairView,
} from '../../../shared/data/itemRepair.js';
import { CURRENT_SDP_KEY, CURRENT_SP_KEY, VEHICLE_STATE_ERRORS, vehicleDamage, type WindowHit, sdpText, vehicleRepairRule, startProblem, vehicleState, vehicleTech, type VehicleHit, type VehicleState, type VehicleView } from '../../../shared/data/vehicleState.js';
import { assertPurchasable, isPerRoomVehicle, minRooms, roomsName, roomsOf, VEHICLE_ERRORS, withRooms, type SoldHit } from '../../../shared/data/vehicles.js';
import {
  CYBERWARE_DESTROYED_KEY, MEDICAL_GRADE_COST, MEDICAL_GRADE_KEY, isMedicalGradeFoundation,
  REPLACEMENT_ERRORS, SHORTED_ERRORS, SHORTED_KEY, isMedicalGradeRow, lostPartHasSide, readCyberwareCondition, readShorted, settledShorted, type Shorted,
} from '../../../shared/data/cyberwareCondition.js';
import {
  WORN_IN_KEY, cachedCyberwareLookup, hasNoPlace, isFitted, readCyberware, readWornIn, uninstallBlock, uninstallCascade, validateInstall, wornInstallError,
  type CyberwareRowInput, type CyberwareState, type InstallError, type InstallOptions, type Side,
} from '../../../shared/data/cyberwareInstall.js';
import { isSide } from '../../../shared/data/cyberwareMounts.js';
import { WORN_ERRORS, gloveSide, hostOf, hostProblem, keptByWearing, type WornHost } from '../../../shared/data/wornHosts.js';
import { safeNumber } from '../../../shared/utils/math.js';
import {
  addRecovery, recoveryAfterHours, THERAPY_ERRORS, THERAPY_LABELS, therapyDice, therapyOrderProblem, therapyPrice, therapyRow, type TherapyOrder,
} from '../../../shared/rules/therapy.js';
import { cleanChange, SCULPT_ERRORS, SCULPT_LABELS, sculptOrderProblem, sculptPrice, sculptRow, type SculptOrder } from '../../../shared/rules/bodysculpt.js';
import { isGmControlled, withHumanity } from '../../../shared/rules/cyberpsychosis.js';
import { comesOffFree, HARVEST_ERRORS, isQuickArm, type HarvestPiece } from '../../../shared/rules/harvest.js';
import {
  installNeed, installOrderProblem, installRow, paidBefore, SURGERY_ERRORS, surgeonProblem, venueOf, type SurgeryOrder,
} from '../../../shared/rules/surgery.js';
import { ACTION_STAT_ERRORS } from '../../../shared/combat/rules.js';
import type { RollModifier } from '../../../shared/dice/modifiers.js';
import type { HlDice } from '../../../shared/rules/humanity.js';
import { readAddictions, SHEET_LIMITS } from '../../../shared/data/sheetNotes.js';
import { DRUG_ERRORS, drugName, isAirhypo, readStreetDrug, withAddiction, type AirhypoView, type DrugDose, type DrugOver, type StreetDrug } from '../../../shared/rules/streetDrugs.js';
import { resolveSkillRoll } from '../rolls/modifierPipeline.js';
import {
  allowedArmorSlots, clampCurrentSp, cyberwareArmorParts, lostSpText, resolveArmorSlot, storedSp, wornArmorCovers, wornArmorParts,
  type ArmorLocation, type ArmorSlot, type ArmorSource, type WornRowInput,
} from '../../../shared/combat/armorSources.js';
import { asObject, ownValue, parseJsonObject } from '../../../shared/utils/rawObject.js';
import { capCodePoints, stripInvisible } from '../../../shared/utils/displayText.js';
import { limbKindOf } from '../../../shared/data/cyberwarePrereqs.js';
import { FIRED_KEY, IN_WEAPON_KEY, MAGAZINE_ERRORS, RELOAD_KEY, reloadActions, reloadBegun, ammoChoices, ammoKey, ammoName, inWeapon, isFired, isLoaded, isLoose, isShell, loadedRows, roundsOf, type AmmoChoice, type Feed } from '../../../shared/data/magazine.js';
import { AIM_ERRORS, DROPPED_KEY, isDropped } from '../../../shared/combat/aimedShot.js';
import { GRAPPLE_ERRORS, handsBusy } from '../../../shared/combat/grapple.js';
import { deadArms, whatFalls, type InjurySide } from '../../../shared/combat/injuredParts.js';
import type { ArmorSpChange, CombatantView } from '../../../shared/types/combat.js';
import { EncounterService } from '../combat/EncounterService.js';
import { isInvitation, NIGHT_MARKET_ERRORS, stockKey } from '../../../shared/rules/nightMarket.js';
import { MARKET_ERRORS, canBuy, marketAccess, type MarketAccess } from '../../../shared/rules/market.js';
import type { NpcRole } from '../../../shared/data/npcRole.js';
import { SHIELD_ERRORS } from '../../../shared/combat/shield.js';
import { hurtHands } from '../../../shared/combat/injuryEffects.js';
import { FAMILY_KEY, ON_VEHICLE_KEY, UPGRADE_ERRORS, familyProblem, upgradeProblem, isFamily, isUpgradeRow, motoRank, motorpool, onVehicle, upgradeKey, upgradeOf, upgradesByVehicle, upgradesOn, vehicleClass } from '../../../shared/data/vehicleUpgrades.js';
import { FACING_KEY, ON_MOUNT_KEY, VEHICLE_WEAPON_ERRORS, facingOf, gunSeat, mountOf, onboardWeapon, readVehicleWeapon, weaponOn, type Facing, type OnboardWeapon, type VehicleWeapon } from '../../../shared/data/vehicleWeapons.js';
import type { GunPlace } from '../../../shared/combat/vehicleGunner.js';
import { VEHICLE_TARGET_ERRORS, type VehicleMark } from '../../../shared/combat/vehicleTarget.js';
import { CLOAK_KEY, EJECTOR_KEY, NO_EFFECTS, SWITCH_ERRORS, effectsOf, isSpareFor, readUpgradeEffect, seatsOf, type SpikeStrip, type UpgradeEffect, type VehicleEffects, type VehicleSwitch } from '../../../shared/data/vehicleEffects.js';
import { KIT_ERRORS, NOS_HOURS, NOS_KEY, STRIP_KEY, nosHours, stripUsed, type VehicleKit } from '../../../shared/data/vehicleKit.js';
import { WINDOWS_KEY, readLost, windowLeft, windowsText } from '../../../shared/data/vehicleWindows.js';
import { DRIVING_ERRORS, vehicleLabel, vehicleMove } from '../../../shared/combat/driving.js';
import { CLOSE_ERRORS, canHold, handsFree, needsHurtHand, type WeaponHold } from '../../../shared/combat/closeCombat.js';
import { tooFewText } from '../../../shared/combat/fireModes.js';
import { inventoryArmorPenalty, weaponRowFacts, wornArmorPenalty, type WeaponRowFacts } from '../../../shared/combat/derivedStats.js';
import { CPR_STATS, WEAPON_ERRORS, type CprStat } from '../../../shared/combat/combatants.js';
import { defaultRng, type RngFn } from '../../../shared/dice/index.js';
import {
  canonicalCyberwareName, cyberpsychosisTier, loweredEmp, HL_PENDING_TTL_MS, HUMANITY_MIN, installedHlPieces,
  isValidHumanity, makeHumanityLossLookup, maxHumanity, parseHumanityLoss, rollHumanityLoss, rowHumanityCost, sameHlDice,
  therapyResult, type HlInstallRecord, type ParsedHl,
} from '../../../shared/rules/humanity.js';
import { derivedVitals, effectiveBody, shiftHp, type BodyEffects, type Vitals } from '../../../shared/rules/derived.js';
import { inventoryBodyEffects, raisedStats, unshorted } from '../../../shared/data/bodyEffects.js';
import { MAX_CHARACTER_DATA_LENGTH, MAX_CHARACTER_MONEY } from '../../../shared/schemas/character-library.js';
import { CREATION_ERRORS, CREATION_MAX_ROWS, EQUIPMENT_BUDGET } from '../../../shared/schemas/moneyLimits.js';
import {
  DECK_ERRORS, IN_OPTION_KEY, builtInDeck, clonedProgram, deckData, deckJobs, deckPlace, deckSide, installOf, installProblem, isArmDeckOption, isSaved, ownedDecks, pickDeckForArm, savedIn,
  type DeckJob, type DeckRow, type ProgramOf,
  installedOn,
  suitInUse, wearsSuit, type EquipRun,
} from '../../../shared/netrunning/deck.js';
import {
  HL_PAID_KEY, LOOSE_ARM_ERRORS, LOOSE_ARM_KEY, changesWithAnAction, comesOffWhole, isChip, isHlPaid, isQuickChangeMount, readLooseArm, wholeArm,
  type LooseArm,
} from '../../../shared/data/quickChange.js';
import { foreignLocks, readHardware } from '../../../shared/netrunning/hardware.js';
import { dedupNameKey, type NetrunnerProgram, type Skill, type Vehicle, type Weapon } from '../../../shared/types/gamedata.js';
import { sanitizeLog } from '../../utils/sanitizeLog.js';
import { guidedMethod, guidedTemplates, type GuidedTemplates } from '../../../shared/data/creationMethods.js';
import { completeKit, roleKit, type KitCatalog, type KitItem } from '../../../shared/data/roleKits.js';
import type { CyberpunkCharacter } from '../../../shared/types/character.js';
import type { EconomyRow, InstallServiceRow, InstallVenue } from '../../../shared/types/gamedata.js';
import type {
  ClearJamResult, InventoryWeaponStatus, RepairDone, ShieldInterposeResult, ShieldSummary, ShieldView, ShortedView,
} from '../../../shared/types/combat.js';
import type { HlInstallSummary, HlRollResult, HumanityLoss, SculptResult, SurgeryResult, TherapyResult } from '../../../shared/types/humanity.js';


// #288: fixed text per install error code (no item names, forwarded by ValidationError class).
const INSTALL_ERROR_MESSAGES: Readonly<{ [K in InstallError]: string }> = {
  already_installed: 'Already installed',
  side_required: 'Choose left or right',
  side_not_allowed: 'This cyberware has no side',
  side_taken: 'That side is already taken',
  max_per_character: 'Maximum installed for this cyberware',
  parent_missing: 'Install the required foundation first',
  no_free_slots: 'No free option slots',
  cross_slot_missing: 'Needs a free slot in another foundation',
  pair_needs_two: 'Paired cyberware needs both foundations installed',
  already_on_side: 'One copy per side',
  duplicate_in_parent: 'Already installed in this foundation',
  limb_options_overflow: "Installed limb options exceed this limb's slots",
  destroyed: 'Repair this cyberware before installing it',
  parent_destroyed: 'Repair the foundation first',
  parent_medical_grade: 'Medical-grade cyberware has no option slots',
  host_required: 'Choose which cyberlimb',
  host_not_allowed: 'This cyberware does not fit that foundation',
  natural_limb_taken: 'A natural limb holds only one piece of cyberware',
  requirement_missing: 'Install the required cyberware first',
  stat_too_low: 'A STAT requirement is not met',
  stat_unknown: 'Character STAT is not set',
  requirement_unreadable: "This cyberware's requirements could not be read",
  injury_active: 'Treat the Critical Injury first',
  location_full: LOCATION_FULL_TEXT,
  speedware_limit: SPEEDWARE_LIMIT_TEXT,
  mount_missing: MOUNT_ERRORS.MISSING,
  in_worn_item: WORN_ERRORS.TAKE_OUT,
};

/** The catalog program an inventory row resolves to, by its key only (S2: never by name; an `unpriced:` key never resolves). */
export const catalogProgramOf = (gameData: GameDataService): ProgramOf => (row) => {
  const hit = gameData.getItemByKey(row.item_key);
  return hit?.catalogCategory === 'programs' ? hit.item as unknown as NetrunnerProgram : undefined;
};

/** The TECH and the terms of the character's own surgery, for the Surgery level they have (#558). */
export type OwnSurgeon = (level: number) => { tech: number; terms: readonly RollModifier[] };

function assertItemDataCap(json: string): void {
  if (exceedsItemDataCap(json)) {
    throw new ValidationError(`Item data exceeds ${MAX_ITEM_DATA_BYTES} byte limit`);
  }
}

const cameWith = (itemData: string): boolean => ownValue(parseJsonObject(itemData), CAME_WITH_KEY) === true;

/** item_data without one key; every other key is kept. */
function withoutKey(itemData: string, key: string): string {
  const data = { ...parseJsonObject(itemData) };
  delete data[key];
  return JSON.stringify(data);
}

/** #526: who took the item out of the character's hand (a row of the fight). */
const TAKEN_KEY = 'taken_by';
const takenBy = (itemData: string | null): string | undefined => {
  const id = ownValue(parseJsonObject(itemData), TAKEN_KEY);
  return typeof id === 'string' ? id : undefined;
};
/** Out of the hand, and who has it (#521, #526), for the status of the character. */
const outOfHand = (itemData: string | null): { dropped?: true; taken_by?: string } => {
  if (!isDropped(parseJsonObject(itemData))) return {};
  const taker = takenBy(itemData);
  return { dropped: true, ...(taker ? { taken_by: taker } : {}) };
};
/** In the hand again: neither on the ground nor anybody else's. */
const inHandAgain = (itemData: string): string => withoutKey(withoutKey(itemData, DROPPED_KEY), TAKEN_KEY);

/** An item on its way into the inventory. */
interface ItemLine {
  key: string;
  name: string;
  category: string;
  itemJson: string;
  quantity: number;
  /** Per purchase; null = the catalog has no usable price. */
  price: number | null;
  /** One row per unit instead of one row with a quantity. */
  perUnit: boolean;
}

const storedPerUnit = (category: string, item: Record<string, unknown>): boolean =>
  category === 'cyberware' || category === 'weapon-attachments' || category === 'vehicles' || (category === 'armor' && isShield(item));

/** #597: new ammunition is bought or given for one calibre; a plain `bullet` exists only in data from before. */
function assertSoldAs(hit: { item: Record<string, unknown>; catalogCategory: string }, ammoType: string | undefined): void {
  if (hit.catalogCategory === 'ammunition' && !isBuyableAmmo(hit.item, ammoType)) throw new ValidationError(AMMO_ERRORS.TYPE);
}

/** The line of a catalog item, as the Market and the GM's gifts store it. Throws the fixed 400s. */
function catalogLine(
  key: string, hit: SoldHit, quantity: number, ammoType?: string, gmGranted = false,
): ItemLine {
  // #476, #587: a per-room vehicle is sold with its rooms only (fixed text).
  assertPurchasable(hit);
  // SEC: T4 — enforce 4KB cap on the stored item_data JSON (milestone requirement).
  // current_hp is stripped so a shield always starts at full HP (#286).
  let itemJson = catalogItemJson(hit.item);
  // #474: an ammo line is a (row, type) pair; the rounds per purchase come only from the catalog row.
  if (hit.catalogCategory === 'ammunition') {
    const rounds = ammoRoundsPerPurchase(hit.item, ammoType);
    if (rounds === null) throw new ValidationError(AMMO_ERRORS.TYPE);
    itemJson = JSON.stringify({ ...JSON.parse(itemJson), ammo_type: ammoType, rounds_per_unit: rounds });
  } else if (ammoType !== undefined) {
    throw new ValidationError(AMMO_ERRORS.TYPE);
  }
  if (hit.rooms !== undefined) itemJson = JSON.stringify({ ...JSON.parse(itemJson), rooms: hit.rooms });
  if (gmGranted) itemJson = JSON.stringify({ ...JSON.parse(itemJson), [GM_GRANTED_KEY]: true });
  assertItemDataCap(itemJson);
  return {
    key, name: typeof hit.item.name === 'string' ? hit.item.name : key, category: hit.catalogCategory, itemJson, quantity,
    price: validCost(hit.item.cost) ? hit.item.cost : null, perUnit: storedPerUnit(hit.catalogCategory, hit.item),
  };
}

/** The arms whose Cyberdeck option is among the cyberware taken out. */
const armDeckSides = (states: readonly { id: string; name: string; side: Side | null }[], ids: readonly string[]): (Side | null)[] =>
  states.filter((s) => ids.includes(s.id) && isArmDeckOption(s.name)).map((s) => s.side);

/** Parsed cyberware item_data as a plain object, else the fixed 400. */
function parseCyberwareData(json: string): Record<string, unknown> {
  const data = parseJsonObject(json);
  if (!data) throw new ValidationError('Item data is unreadable');
  return data;
}

/**
 * The one medical-grade item_data (#293): `destroyed` and an open repair of the old part (#495) dropped, `medical_grade: true`, fixed 0 `hl_install`. Used by the
 * mark pre-check and by the replacement, so both measure the same bytes (S2).
 */
function medicalGradeItemJson(data: Record<string, unknown>, at: string): string {
  const { [CYBERWARE_DESTROYED_KEY]: _destroyed, [SHORTED_KEY]: _shorted, [REPAIR_JOB_KEY]: _job, ...rest } = data;
  const hlInstall: HlInstallRecord = { expr: '0', choice: 'fixed', dice: [], rolled: null, total: 0, at };
  return JSON.stringify({ ...rest, [MEDICAL_GRADE_KEY]: true, hl_install: hlInstall });
}

/** #495: item data without its open repair. */
function withoutRepair(itemData: string | null): string | null {
  const data = itemData === null ? null : parseJsonObject(itemData);
  if (!data || !Object.hasOwn(data, REPAIR_JOB_KEY)) return itemData;
  const { [REPAIR_JOB_KEY]: _job, ...rest } = data;
  return JSON.stringify(rest);
}

/** #546: item data with the link to a loose arm set, or taken off (null); unreadable data is left alone. */
function withLooseArm(itemData: string, link: LooseArm | null): string {
  const data = parseJsonObject(itemData);
  if (!data) return itemData;
  const { [LOOSE_ARM_KEY]: _link, ...rest } = data;
  return JSON.stringify(link ? { ...rest, [LOOSE_ARM_KEY]: link } : rest);
}

const MAX_PENDING_KEY_LENGTH = 200;

/** #470 weapon status bounds (invented caps): rows per character and name code points. */
const MAX_WEAPON_STATUS_ROWS = 100;
const MAX_WEAPON_NAME = 100;
/** #495: damaged items listed (invented cap). */
const MAX_REPAIR_ROWS = 100;
/** The most outages one status names (#555). */
const SHORTED_LIST_MAX = 100;

/** The character row an inventory action works on (#292): parsed data, base EMP and current Humanity. */
interface CharacterHumanity {
  data: Record<string, unknown>;
  campaignId: string | null;
  baseEmp: number;
  humanity: number;
  /** #477: the character's own STATs that are integers 1-20 (`readCharacterStats`). */
  stats: Readonly<Partial<Record<CprStat, number>>>;
}

/**
 * #477 (AS3): the stored base STATs from the parsed `characters.data` record, for install prerequisites. Only own
 * `stats` keys from `CPR_STATS` holding an integer 1-20 are kept; anything else is absent (unknown, #252, never a
 * default). A null-prototype record, so no inherited key can read as a STAT.
 */
export function readCharacterStats(record: Readonly<Record<string, unknown>>): Partial<Record<CprStat, number>> {
  const out = Object.create(null) as Partial<Record<CprStat, number>>;
  const stats = Object.prototype.hasOwnProperty.call(record, 'stats') ? record.stats : undefined;
  if (stats === null || typeof stats !== 'object' || Array.isArray(stats)) return out;
  for (const stat of CPR_STATS) {
    if (!Object.prototype.hasOwnProperty.call(stats, stat)) continue;
    const v = (stats as Record<string, unknown>)[stat];
    if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 20) out[stat] = v;
  }
  return out;
}

interface PendingHlRow { expr: string; dice: string; total: number; expires_at: string }

type HlLookup = ReturnType<typeof makeHumanityLossLookup>;

/** Parsed pending dice array, or [] when the stored text is not a list of die values. */
function pendingDice(json: string): number[] {
  try {
    const v: unknown = JSON.parse(json);
    if (Array.isArray(v) && v.length <= 10 && v.every(d => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 20)) {
      return [...(v as number[])];
    }
  } catch { /* fall through */ }
  return [];
}

export interface InventoryItem {
  id: string;
  character_id: string;
  item_key: string;
  item_name: string;
  item_category: string;
  item_data: string;
  quantity: number;
  purchase_price: number | null;
  acquired_at: string;
  equipped: 0 | 1;
  slot: string | null;
}

export interface Transaction {
  id: string;
  character_id: string;
  type: TransactionType;
  amount: number;
  balance_after: number;
  description: string;
  item_ids: string | null;
  created_at: string;
}

export interface WishlistItem {
  id: string;
  character_id: string;
  item_key: string;
  item_name: string;
  item_data: string;
  added_at: string;
}

interface CheckoutRequestItem {
  itemKey: string;
  quantity: number;
  /** #474: the ammunition type of an ammo line (Ajv enum; checked against the row's own list). */
  ammoType?: string;
  /** #607: a weapon of this quality; absent = standard. */
  quality?: BoughtQuality;
  /** #587: the rooms of a craft that is priced per room. */
  rooms?: number;
}

/** #608: the gear that adds to Skills, by `dedupNameKey`; read once per catalog, since every check asks for it. */
const gearBonusCache = new WeakMap<readonly unknown[], ReadonlyMap<string, { name: string; bonuses: SkillBonus[] }>>();
function gearBonuses(gear: readonly unknown[]): ReadonlyMap<string, { name: string; bonuses: SkillBonus[] }> {
  let found = gearBonusCache.get(gear);
  if (!found) {
    const rows = new Map<string, { name: string; bonuses: SkillBonus[] }>();
    for (const row of gear) {
      const name = ownValue(row as object, 'name');
      if (typeof name !== 'string' || rows.has(dedupNameKey(name))) continue;
      const bonuses = gearSkillBonuses(name, ownValue(row as object, 'description'));
      if (bonuses.length > 0) rows.set(dedupNameKey(name), { name, bonuses });
    }
    gearBonusCache.set(gear, found = rows);
  }
  return found;
}

/** #601: out of order for a minute after an EMP; a cyberware row's is in its install state. */
const isShorted = (row: Pick<InventoryItem, 'item_data'>): boolean => readShorted(parseJsonObject(row.item_data)) !== null;
/** Room for the Round an outage gets later, too. */
const LONGEST_OUTAGE = (id: string): Shorted => ({ until: { encounter: id, round: Number.MAX_SAFE_INTEGER } });
const isWeapon = (row: Pick<InventoryItem, 'item_category'>): boolean => row.item_category === 'weapon' || row.item_category === 'weapons';
/** The catalog category of a weapon or gear row: weapons bought at creation say `weapon`. */
const catalogCategoryOf = (row: Pick<InventoryItem, 'item_category'>): string => (isWeapon(row) ? 'weapons' : row.item_category);

/** What an item is worth, `price` null when nothing says (#621). `lot`: the rounds of one, when the quantity counts lots of ammunition. */
export interface Worth { name: string; quantity: number; lot: number | null; price: number | null; broken: boolean }
export interface LedgerLine { type: 'sell' | 'purchase'; amount: number; text: string }
const thrownAway = ({ name }: Worth): LedgerLine[] => [{ type: 'sell', amount: 0, text: `Thrown away: ${name}` }];

export class InventoryService {
  private readonly rng: RngFn;
  private readonly now: () => number;

  constructor(
    private readonly db: DatabaseService,
    private readonly gameDataService: GameDataService,
    opts: { rng?: RngFn; now?: () => number } = {},
  ) {
    this.rng = opts.rng ?? defaultRng;
    this.now = opts.now ?? Date.now;
  }

  /** #480: skill cost multiplier from the server's skills catalog ((x2) gives 2, unresolved 1), as in the wizard. */
  skillCostMultiplier(): (name: string) => 1 | 2 {
    const map = buildSkillCatalogMap(this.gameDataService.getAll().skills);
    return (name) => skillMultiplier(map, name);
  }

  /** #484, #485: the role's templates from the server's catalog. */
  guidedTemplates(): (role: unknown) => GuidedTemplates {
    const rows = this.gameDataService.getRoleTemplates();
    return (role) => guidedTemplates(rows, role);
  }

  /** #616: the Lifestyle and housing rows of the player's own rulebook. */
  economy(): EconomyRow[] {
    return this.gameDataService.getEconomy();
  }

  /** #619: what the character can buy on the street, by themselves or through this Fixer. */
  marketAccess(characterId: string, fixer?: NpcRole): MarketAccess {
    if (fixer && fixer.role !== 'Fixer') throw new ValidationError(MARKET_ERRORS.NOT_A_FIXER);
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
    return marketAccess(fixer ?? parseJsonObject(row?.data) ?? {}, this.economy());
  }

  /** The catalog's item with this key, a weapon as it is sold in that quality (#607) and a craft with that many rooms (#587), or the fixed text why it is not. */
  private hitFor(key: string, quality?: BoughtQuality, rooms?: number): SoldHit | string | undefined {
    const hit = this.gameDataService.getItemByKey(key);
    if (hit && (isPerRoomVehicle(hit) ? quality === undefined : rooms !== undefined)) return withRooms(hit, rooms);
    if (!hit || quality === undefined) return hit;
    const item = inQuality(hit.item, hit.catalogCategory, quality, this.economy());
    return typeof item === 'string' ? item : { item, catalogCategory: hit.catalogCategory };
  }

  // ── Balance ────────────────────────────────────────────────────────────────

  getBalance(characterId: string): number {
    const row = this.db.getDatabase()
      .prepare('SELECT balance FROM character_money WHERE character_id = ?')
      .get(characterId) as { balance: number } | undefined;
    return row?.balance ?? 0;
  }

  /**
   * Adjust character balance by amount (positive = receive, negative = spend).
   * Creates a transaction record. Throws ValidationError if balance would go negative.
   */
  adjustBalance(characterId: string, amount: number, description: string, type: Transaction['type'] = 'adjustment'): number {
    let newBalance: number;
    this.db.getDatabase().transaction(() => {
      const current = this.getBalanceForUpdate(characterId);
      newBalance = current + amount;
      if (newBalance < 0) {
        throw new ValidationError('Insufficient funds');
      }
      const now = new Date().toISOString();
      this.db.getDatabase().prepare(
        'INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
      ).run(characterId, newBalance, now);
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
      `).run(uuidv4(), characterId, type, amount, newBalance, description, now);
    })();
    return newBalance!;
  }

  // ── Inventory ──────────────────────────────────────────────────────────────

  getInventory(characterId: string): InventoryItem[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM character_inventory WHERE character_id = ? ORDER BY acquired_at DESC')
      .all(characterId) as InventoryItem[];
  }

  /**
   * Atomic cart checkout. All items added and EB deducted in a single transaction.
   * Server derives prices from GameDataService — client-submitted prices are NEVER trusted.
   * TOCTOU-safe: balance read and deduction happen inside the same transaction.
   * `access` (#619): what this buyer can get; null only where nobody is at a market (fixtures).
   */
  checkout(characterId: string, items: CheckoutRequestItem[], source: 'street' | 'night_market', access: MarketAccess | ReadonlySet<string> | null): { items: InventoryItem[]; newBalance: number } {
    let newBalance: number;
    const insertedItems: InventoryItem[] = [];

    this.db.getDatabase().transaction(() => {
      // 1. Resolve all items and prices server-side
      let total = 0;
      const resolved: ItemLine[] = [];
      for (const req of items) {
        const result = this.hitFor(req.itemKey, req.quality, req.rooms);
        // SEC (#474 S3): fixed texts, the key is never echoed.
        if (!result) throw new ValidationError('Item not found');
        if (typeof result === 'string') throw new ValidationError(result);
        assertSoldAs(result, req.ammoType);
        const line = catalogLine(req.itemKey, result, req.quantity, req.ammoType);
        // SEC (S1): never price a checkout from a negative/non-finite catalog cost
        if (line.price === null) {
          throw new ValidationError('Invalid item price');
        }
        if (access instanceof Set) { // #620: a Night Market sells what is on its shelves, whatever it costs
          if (!access.has(stockKey(result.catalogCategory, String(result.item.name)))) throw new ValidationError(NIGHT_MARKET_ERRORS.NOT_ON_SHELVES);
        } else if (access && !canBuy(result.item, access as MarketAccess)) throw new ValidationError((access as MarketAccess).beyond);
        total += line.price * req.quantity;
        resolved.push(line);
      }

      // 2. Re-read balance inside the transaction (TOCTOU-safe)
      const balance = this.getBalanceForUpdate(characterId);
      if (balance < total) {
        throw new ValidationError('Insufficient funds');
      }

      // 3. Deduct balance
      newBalance = balance - total;
      const now = new Date().toISOString();
      this.db.getDatabase().prepare(
        'INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
      ).run(characterId, newBalance, now);

      // 4. Insert inventory items.
      insertedItems.push(...this.insertLines(characterId, resolved, now));

      // 5. Insert transaction record
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, 'purchase', ?, ?, ?, ?, ?)
      `).run(uuidv4(), characterId, -total, newBalance, `Purchased ${insertedItems.length} item(s) from ${source}`, JSON.stringify(insertedItems.map((i) => i.id)), now);
    })();

    return { items: insertedItems, newBalance: newBalance! };
  }

  /**
   * One row per line. Cyberware is always inserted as individual quantity=1 rows so each unit can be independently slotted
   * (e.g. left/right cybereye) and equipped. Shields likewise get one row per unit so each has its own HP (#286), and so do
   * weapon attachments (#474) and vehicles (#587). Runs inside the caller's transaction.
   */
  private insertLines(characterId: string, lines: readonly ItemLine[], now: string): InventoryItem[] {
    const insert = this.db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    return lines.flatMap((line) => Array.from({ length: line.perUnit ? line.quantity : 1 }, () => {
      const row: InventoryItem = {
        id: uuidv4(), character_id: characterId, item_key: line.key, item_name: line.name, item_category: line.category,
        item_data: line.itemJson, quantity: line.perUnit ? 1 : line.quantity, purchase_price: line.price,
        acquired_at: now, equipped: 0, slot: null,
      };
      insert.run(row.id, row.character_id, row.item_key, row.item_name, row.item_category, row.item_data, row.quantity, row.purchase_price, row.acquired_at);
      return row;
    }));
  }

  /**
   * #498: items the GM hands over (loot, a gift, a lifted wallet), free of charge. A catalog item keeps its catalog price,
   * which is what it sells for wherever it came from (FAQ); an item the catalog does not list is stored under an
   * `unpriced:` key without a price. A refused entry is dropped by itself, the others go in with one transaction.
   */
  grantItems(characterId: string, entries: readonly unknown[]): GrantResult[] {
    return this.db.getDatabase().transaction((): GrantResult[] => {
      const lines: ItemLine[] = [];
      const results = entries.map((entry): GrantResult => {
        const req = readGrant(entry);
        if (typeof req === 'string') return { status: 'refused', reason: req };
        try {
          const line = this.grantLine(req);
          lines.push(line);
          const data = parseJsonObject(line.itemJson);
          const rounds = data?.rounds_per_unit;
          return {
            status: 'granted', name: roomsName(line.name, roomsOf(data)), category: line.category, quantity: line.quantity, in_catalog: !isUnpricedKey(line.key),
            ...(typeof rounds === 'number' ? { rounds: rounds * line.quantity, ammo_type: String(data?.ammo_type) } : {}),
          };
        } catch (err) {
          if (!(err instanceof ValidationError)) throw err;
          return { status: 'refused', reason: err.message };
        }
      });
      if (lines.length > 0) {
        this.receive(characterId, lines, 'Received from the GM');
      }
      return results;
    })();
  }

  /** Adds items that cost nothing, with their record. Inside the caller's transaction. */
  private receive(characterId: string, lines: readonly ItemLine[], description: string): void {
    const now = new Date().toISOString();
    const rows = this.insertLines(characterId, lines, now);
    this.db.getDatabase().prepare(`
      INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
      VALUES (?, ?, 'adjustment', 0, ?, ?, ?, ?)
    `).run(uuidv4(), characterId, this.getBalanceForUpdate(characterId), description, JSON.stringify(rows.map((r) => r.id)), now);
  }

  private grantLine(req: GrantRequest): ItemLine {
    for (const category of grantLookupOrder(req)) {
      const hit = this.gameDataService.getItemByKey(`${category}:${req.name}`);
      if (!hit) continue;
      // The key comes from the row found, never from the GM's spelling
      const key = `${category}:${String(hit.item.name).toLowerCase()}`;
      assertSoldAs(hit, req.ammoType);
      // #587: a gift that is built from rooms has the fewest there are
      const sold = isPerRoomVehicle(hit) ? withRooms(hit, minRooms(hit.item) ?? undefined) : hit;
      if (typeof sold === 'string') throw new ValidationError(sold);
      return catalogLine(key, sold, req.quantity, category === 'ammunition' ? req.ammoType : undefined, true);
    }
    if (req.isKey) throw new ValidationError(GRANT_ERRORS.UNKNOWN);
    if (req.category === undefined) throw new ValidationError(GRANT_ERRORS.CATEGORY);
    if (!freeNameFits(req.name)) throw new ValidationError(GRANT_ERRORS.NAME);
    return {
      key: unpricedKey(req.category, req.name), name: req.name, category: req.category,
      itemJson: JSON.stringify({ name: req.name, [GM_GRANTED_KEY]: true }), quantity: req.quantity, price: null,
      perUnit: storedPerUnit(req.category, {}),
    };
  }

  /** #621: what `quantity` of a row (absent: all of it) are worth on the market, and whether they still work. */
  worthOf(characterId: string, inventoryId: string, quantity?: number): Worth {
    const item = this.db.getDatabase().prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?').get(inventoryId, characterId) as InventoryItem | undefined;
    if (!item) throw new NotFoundError('Inventory item');
    return this.worth({ ...item, quantity: quantity ?? item.quantity });
  }
  private worth(item: InventoryItem): Worth {
    // #553: an option goes with the shield in it, so a destroyed one breaks the sale
    const inside = item.item_category === 'cyberware' && cameWith(item.item_data) ? this.shieldThatGoes(item.character_id, item.id) : undefined;
    const priceOf = (row: InventoryItem): number | null => listPrice(row, pricedAs(parseJsonObject(row.item_data), this.gameDataService.getItemByKey(row.item_key)?.item ?? null, this.economy()));
    const rows = this.getInventory(item.character_id);
    return {
      name: saleTitle(item, rows), price: salePrice(item, rows, priceOf), quantity: item.quantity, lot: lotSize(item),
      broken: isBroken(item) || (inside !== undefined && isBroken(inside)),
    };
  }

  /** #553: the shield that leaves with its option: the option's own when it is at hand, since the one inside can be one the player paid for. */
  private shieldThatGoes(characterId: string, optionId: string): InventoryItem | undefined {
    const inside = this.heldBy(characterId, optionId);
    const own = !inside || inside.purchase_price === null ? undefined : this.getInventory(characterId)
      .find((r) => r.item_key === inside.item_key && r.purchase_price === null && !this.holderOf(characterId, r));
    return own ?? inside;
  }

  /**
   * An item leaves the inventory for good. `deal` says what it brings, as ledger lines, and comes after every refusal, so what it throws or rolls
   * decides last (#621); without one it is thrown away for nothing. With a `quantity` below the row's the rest stays, with everything linked to it.
   */
  sellItem(characterId: string, inventoryId: string, deal: (worth: Worth) => LedgerLine[] = thrownAway, quantity?: number): { sellPrice: number; newBalance: number } {
    return this.db.getDatabase().transaction(() => {
      let lines: LedgerLine[] = [];
      this.letGo(characterId, inventoryId, quantity, (worth) => { lines = deal(worth); });
      let newBalance = this.getBalanceForUpdate(characterId);
      const now = new Date().toISOString();
      for (const { type, amount, text } of lines) {
        newBalance += amount;
        this.db.getDatabase().prepare(`
          INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(uuidv4(), characterId, type, amount, newBalance, text, JSON.stringify([inventoryId]), now);
      }
      this.db.getDatabase().prepare('INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)').run(characterId, newBalance, now);
      return { sellPrice: lines.reduce((sum, l) => sum + l.amount, 0), newBalance };
    })();
  }

  /** Takes `quantity` of a row (absent: all of it) out of the inventory, with every refusal of a sale. `agree` comes after them and can still throw. */
  private letGo(characterId: string, inventoryId: string, quantity: number | undefined, agree: (worth: Worth) => void): void {
    this.db.getDatabase().transaction(() => {
      // SEC: Filter by BOTH id AND character_id to prevent cross-character inventory theft
      const item = this.db.getDatabase()
        .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?')
        .get(inventoryId, characterId) as InventoryItem | undefined;
      if (!item) throw new NotFoundError('Inventory item');
      // #288: selling an installed foundation would orphan its options.
      if (item.item_category === 'cyberware' && item.equipped === 1) {
        throw new ValidationError('Uninstall cyberware before selling');
      }
      if (isFamily(item.item_data) || upgradesOn(item.id, this.getInventory(characterId)).some((on) => isFamily(on.item_data))) throw new ValidationError(UPGRADE_ERRORS.FAMILY); // #592
      if (onVehicle(item, this.getInventory(characterId))) throw new ValidationError(UPGRADE_ERRORS.FIXED);
      const kept = keptByWearing(item, this.getInventory(characterId)); // #609
      if (kept) throw new ValidationError(kept);
      if (this.holderOf(characterId, item)) throw new ValidationError(CYBERWEAPON_ERRORS.HELD);
      if (mountOf(item, this.getInventory(characterId))) throw new ValidationError(VEHICLE_WEAPON_ERRORS.ON_MOUNT); // #594
      this.assertNotTaken(characterId, item.item_data); // #526
      const campaignId = item.item_category === 'vehicles' ? this.campaignOf(characterId) : null;
      const fight = campaignId === null ? null : new EncounterService(this.db);
      if (campaignId !== null && fight?.driverOf(campaignId, item.id)) throw new ValidationError(DRIVING_ERRORS.SALE); // #589
      if (campaignId !== null && fight?.vehicleRow(campaignId, item.id)) throw new ValidationError(VEHICLE_TARGET_ERRORS.SALE); // #590
      if (isDropped(parseJsonObject(item.item_data))) throw new ValidationError(AIM_ERRORS.SALE); // #521
      if (isFired(item.item_data)) throw new ValidationError(MAGAZINE_ERRORS.FIRED);
      if (fittedOn(item, this.getInventory(characterId))) throw new ValidationError(FIT_ERRORS.FITTED);
      if (!isLoose(item, this.getInventory(characterId))) throw new ValidationError(MAGAZINE_ERRORS.LOADED);
      if (quantity !== undefined && quantity > item.quantity) throw new ValidationError(SALE_ERRORS.QUANTITY);
      const rest = item.quantity - (quantity ?? item.quantity);
      const worth = this.worth({ ...item, quantity: item.quantity - rest });
      if (rest === 0) { // the rounds stay the seller's (#522), and so do the attachments (#604)
        this.emptyMagazine(characterId, item.id);
        const fitted = attachmentsByWeapon(this.getInventory(characterId)).get(item.id) ?? [];
        if (fitted.some((on) => fittingHours(this.attachmentItem(on)) > 0)) throw new ValidationError(FIT_ERRORS.HOUR_FIRST); // #605
        for (const on of fitted) this.takeOff(characterId, on);
        if (item.item_category === 'vehicles') for (const on of upgradesOn(item.id, this.getInventory(characterId))) { // #592: they go with it
          this.emptyMagazine(characterId, on.id); // #594: what is loaded and what is on a mount stays
          const gun = weaponOn(on.id, this.getInventory(characterId));
          if (gun) this.setItemData(characterId, gun.id, withoutKey(gun.item_data, ON_MOUNT_KEY));
          this.deleteRow(characterId, on.id);
        }
      }
      // #553: an option that brought its own shield goes with a shield in it, or a bought and sold one would leave a free shield
      const inside = this.heldBy(characterId, item.id);
      const withShield = item.item_category === 'cyberware' && cameWith(item.item_data);
      if (withShield && !inside) throw new ValidationError(CYBERWEAPON_ERRORS.SHIELD_GONE);
      if (inside && !withShield) throw new ValidationError(CYBERWEAPON_ERRORS.HOLDS);
      if (inside) {
        const goes = this.shieldThatGoes(characterId, item.id)!;
        if (goes.id !== inside.id) this.setItemData(characterId, inside.id, withoutKey(inside.item_data, IN_CYBERWARE_KEY));
        this.deleteRow(characterId, goes.id);
      }
      // #546: a Cyberarm that is off is sold with nothing in it; its pieces are not sold out of it
      const link = this.looseArmOf(characterId, item);
      if (link && link.arm !== item.id) throw new ValidationError(item.item_category === 'programs' ? DECK_ERRORS.ARM_SALE : LOOSE_ARM_ERRORS.PIECE);
      if (link) {
        const pieces = this.looseRows(characterId, link.arm);
        if (pieces.some((p) => p.item_category === 'programs')) throw new ValidationError(LOOSE_ARM_ERRORS.HOLDS_DECK);
        for (const p of pieces) this.setItemData(characterId, p.id, withLooseArm(p.item_data, null));
      }
      if (item.item_category === 'programs') {
        if (deckSide(item) !== null || deckPlace(item, this.getInventory(characterId))) throw new ValidationError(DECK_ERRORS.ARM_SALE);
        if (isSaved(item)) throw new ValidationError(DECK_ERRORS.IN_BACKUP);
        // Selling is no way past a DNA Lock: neither the deck nor what is on it
        this.assertUnlocked(characterId, this.getInventory(characterId), installOf(item)?.deck ?? item.id);
        if (rest === 0) {
          this.freePrograms(characterId, item.id);
          this.eraseSaved(characterId, item.id);
        }
      }

      agree(worth);
      if (rest > 0) this.db.getDatabase().prepare('UPDATE character_inventory SET quantity = ? WHERE id = ? AND character_id = ?').run(rest, inventoryId, characterId);
      else this.db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ? AND character_id = ?').run(inventoryId, characterId);
    })();
  }

  /** #122: what the market's item with this key can be traded for: ammunition once per type, a weapon once per quality (#607). Empty when it cannot be bought at all. */
  goodsOf(key: string): (Good & { price: number })[] {
    const hit = this.gameDataService.getItemByKey(key);
    if (!hit) return [];
    const forms: { item: Record<string, unknown>; ammo_type?: string; quality?: BoughtQuality }[] = hit.catalogCategory === 'ammunition'
      ? purchasableAmmoTypes(hit.item).map((ammo_type) => ({ item: hit.item, ammo_type }))
      : [{ item: hit.item }, ...otherQualities(hit.item, hit.catalogCategory, this.economy())];
    return forms.flatMap(({ item, ammo_type, quality }) => {
      try {
        const { name, price } = catalogLine(key, { ...hit, item }, 1, ammo_type);
        return price === null ? [] : [{ key, name, ...(ammo_type ? { ammo_type } : {}), ...(quality ? { quality } : {}), price }];
      } catch (err) {
        if (err instanceof ValidationError) return [];
        throw err;
      }
    });
  }

  /**
   * #122: gear for gear (FAQ p.8). Everything given leaves and everything taken arrives in one transaction, or nothing does; no money moves.
   * Returns what was given, and the sentence for the ledger.
   */
  barter(characterId: string, give: readonly Given[], goods: readonly Good[]): { gave: Worth[]; text: string } {
    return this.db.getDatabase().transaction(() => {
      const gave: Worth[] = [];
      // Said before anything leaves: a gun that goes first would put its rounds back among the loose ones
      const own = this.getInventory(characterId);
      if (own.some((r) => give.some((g) => g.inventoryId === r.id) && isLoaded(r, own))) throw new ValidationError(MAGAZINE_ERRORS.LOADED);
      if (own.some((r) => give.some((g) => g.inventoryId === r.id) && mountOf(r, own))) throw new ValidationError(VEHICLE_WEAPON_ERRORS.ON_MOUNT); // #594
      // #553: an implant goes last, or it would take along a loose shield that is offered by itself
      // #604: an attachment after the weapon it is on, which frees it
      const last = new Map(own.map((r) => [r.id, r.item_category === 'cyberware' ? 2 : r.item_category === 'weapon-attachments' ? 1 : 0]));
      const turn = (g: Given) => last.get(g.inventoryId) ?? 0;
      for (const { inventoryId, quantity } of [...give].sort((a, b) => turn(a) - turn(b))) {
        this.letGo(characterId, inventoryId, quantity, (worth) => {
          if (worth.broken) throw new ConflictError(BARTER_ERRORS.BROKEN);
          gave.push(worth);
        });
      }
      const now = new Date().toISOString();
      const rows = this.insertLines(characterId, goods.map((g) => {
        const hit = this.hitFor(g.key, g.quality);
        if (!hit || typeof hit === 'string') throw new ConflictError(BARTER_ERRORS.CHANGED);
        return catalogLine(g.key, hit, 1, g.ammo_type);
      }), now);
      const text = tradeText(gave.map((w) => w.name), goods);
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, 'barter', 0, ?, ?, ?, ?)
      `).run(uuidv4(), characterId, this.getBalanceForUpdate(characterId), `Traded ${text}`, JSON.stringify([...give.map((g) => g.inventoryId), ...rows.map((r) => r.id)]), now);
      return { gave, text };
    })();
  }

  /** Makes the trade and takes it back: whatever refuses it does so before the host is asked. */
  rehearseBarter(characterId: string, give: readonly Given[], goods: readonly Good[]): Worth[] {
    let gave: Worth[] = [];
    this.rehearse(() => { gave = this.barter(characterId, give, goods).gave; });
    return gave;
  }

  /**
   * Toggle equipped state for an inventory item.
   * SEC: Filters by BOTH id AND character_id to prevent cross-character access.
   * When equipping armor, auto-unequips any existing armor that covers the same slot.
   * Shields (#286) go to slot 'shield' (at most one equipped) and never evict or get evicted by head/body armor.
   * `actionsCount` (#525): in a fight or a run nothing is swapped for free, so a second shield is refused.
   * `run`: what a run that is going on uses: its deck (#609) and the hardware in the suit (#613).
   */
  setEquipped(characterId: string, inventoryId: string, equipped: boolean, forcedSlot?: 'head' | 'body' | 'set' | 'shield' | Side, actionsCount = false, run?: EquipRun): { equipped: InventoryItem; unequipped: InventoryItem[]; warnings?: string[] } {
    // SEC: ownership check — item must belong to this character
    const item = this.db.getDatabase()
      .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?')
      .get(inventoryId, characterId) as InventoryItem | undefined;
    if (!item) throw new NotFoundError('Inventory item');

    // SEC: reject bad forced slots BEFORE any slot assignment, on equip and unequip alike.
    const shieldRow = shieldRowHp(item) !== null;
    if (forcedSlot === 'shield' && !shieldRow) {
      throw new ValidationError('Only a shield fits the shield slot');
    }
    // #288: cyberware install state is written only by installCyberware/uninstallCyberware.
    if (item.item_category === 'cyberware') {
      throw new ValidationError('Install cyberware from the Cyberware tab');
    }
    // #474 A5: attachments are fitted to a weapon (#604), never equipped (equip and unequip alike).
    if (item.item_category === 'weapon-attachments') {
      throw new ValidationError(ATTACHMENT_ERRORS.EQUIP);
    }
    if (equipped && item.item_category === 'vehicles') throw new ValidationError(VEHICLE_ERRORS.EQUIP);
    if (equipped && upgradeOf(item, this.economy())) throw new ValidationError(UPGRADE_ERRORS.EQUIP); // #592
    if (equipped && mountOf(item, this.getInventory(characterId))) throw new ConflictError(VEHICLE_WEAPON_ERRORS.ON_MOUNT); // #594
    const host = this.wornHostOf(item);
    if (host || gloveSide(item) !== null) return this.wear(characterId, item, host?.kind ?? 'arm', equipped, forcedSlot, run?.deck);
    if (isSide(forcedSlot)) throw new ValidationError(WORN_ERRORS.NO_ARM);
    const holder = equipped ? this.holderOf(characterId, item) : undefined;
    if (holder && !shieldRow) throw new ValidationError(CYBERWEAPON_ERRORS.HELD);
    // #553 (Core PDF p.366): a Popup Shield comes out while its option works and it has HP left
    if (holder && !this.worksNow(characterId, holder.id)) throw new ConflictError(CYBERWEAPON_ERRORS.NOT_WORKING);
    if (holder && shieldRowHp(item)!.destroyed) throw new ConflictError(CYBERWEAPON_ERRORS.NO_SHIELD_HP);
    // #567: what is on a cyberdeck is written only by installProgram/uninstallProgram; a deck itself can be equipped
    if (item.item_category === 'programs' && (equipped || installOf(item)) && !this.isDeckRow(item)) {
      throw new ValidationError(DECK_ERRORS.USE_THE_TAB);
    }

    if (equipped && isDropped(parseJsonObject(item.item_data))) { // #521: picked up
      this.assertNotTaken(characterId, item.item_data);
      item.item_data = inHandAgain(item.item_data);
    }
    if (equipped && shieldRow && this.fighterOf(characterId)?.shield) throw new ConflictError(GRAPPLE_ERRORS.SHIELD); // #526: a person or a body

    const unequipped: InventoryItem[] = [];

    if (equipped && shieldRow) {
      // Shield: slot 'shield', evict other equipped shield rows (any slot), leave head/body armor alone.
      return this.db.getDatabase().transaction(() => {
        const equippedArmor = this.db.getDatabase()
          .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'armor' AND equipped = 1 AND id != ?`)
          .all(characterId, inventoryId) as InventoryItem[];
        for (const existing of equippedArmor) {
          if (!shieldRowHp(existing)) continue;
          if (actionsCount) throw new ConflictError(SHIELD_ERRORS.ONE);
          this.db.getDatabase()
            .prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ? AND character_id = ?')
            .run(existing.id, characterId);
          unequipped.push({ ...existing, equipped: 0, slot: null });
        }
        this.db.getDatabase()
          .prepare(`UPDATE character_inventory SET equipped = 1, slot = 'shield', item_data = ? WHERE id = ? AND character_id = ?`)
          .run(item.item_data, inventoryId, characterId);
        return { equipped: { ...item, equipped: 1 as const, slot: 'shield' }, unequipped, ...this.handsWarning(characterId) };
      })();
    }

    // Determine the slot to assign when equipping. #270: armor resolves through one rule (resolveArmorSlot); a forced
    // armor slot the row's allowed slots do not include is refused (fixed text). 'left'/'right' are never armor slots.
    let newSlot: string | null = item.slot ?? null;
    let incomingCovers: ArmorLocation[] = [];
    const wearingArmor = equipped && item.item_category === 'armor';
    if (wearingArmor) {
      const input = this.wornInput(item);
      const armorForced = forcedSlot === 'head' || forcedSlot === 'body' || forcedSlot === 'set' ? forcedSlot : undefined;
      if (armorForced !== undefined && !allowedArmorSlots(input).includes(armorForced)) {
        throw new ValidationError('Armor cannot be worn in that slot');
      }
      const resolved = resolveArmorSlot(input, armorForced);
      newSlot = resolved;
      incomingCovers = resolved === null ? [] : resolved === 'set' ? ['head', 'body'] : [resolved];
    }

    if (equipped && item.equipped !== 1 && isWeapon(item)) { // #525 (Core PDF p.183)
      const grip = this.bareGrip(characterId);
      const facts = this.weaponFacts(item);
      if (!canHold(facts, grip.free, grip.body) && canHold(facts, grip.shieldless, grip.body)) throw new ConflictError(SHIELD_ERRORS.NO_HAND);
    }

    const result = this.db.getDatabase().transaction(() => {
      const suit = suitInUse(run) ? this.wornSuit(characterId) : undefined;
      if (equipped && this.isFrame(item)) { // #610
        if (this.getInventory(characterId).some((r) => r.id !== inventoryId && r.equipped === 1 && this.isFrame(r))) throw new ConflictError(FRAME_ERRORS.ONE);
        this.splitStack(characterId, item);
        item.quantity = 1;
      }
      if (wearingArmor && incomingCovers.length > 0) {
        const equippedArmor = this.db.getDatabase()
          .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'armor' AND equipped = 1 AND id != ?`)
          .all(characterId, inventoryId) as InventoryItem[];
        for (const existing of equippedArmor) {
          // Shields are carried in addition to worn armor (p.723): never evicted by head/body armor.
          if (shieldRowHp(existing)) continue;
          // Coverage from the existing row's resolved slot; SP is not consulted.
          const existingCovers = wornArmorCovers(this.wornInput(existing));
          if (existingCovers.some(c => incomingCovers.includes(c))) {
            this.db.getDatabase()
              .prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ? AND character_id = ?')
              .run(existing.id, characterId);
            unequipped.push({ ...existing, equipped: 0, slot: null });
          }
        }
      }
      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET equipped = ?, slot = ?, item_data = ? WHERE id = ? AND character_id = ?')
        .run(equipped ? 1 : 0, equipped ? newSlot : null, item.item_data, inventoryId, characterId);
      if (suit !== undefined && this.wornSuit(characterId) !== suit) throw new ConflictError(DECK_ERRORS.SUIT_IN_RUN); // taken off, or other armor in its place
      return {
        equipped: { ...item, equipped: (equipped ? 1 : 0) as 0 | 1, slot: equipped ? newSlot : null },
        unequipped,
        ...(equipped && isWeapon(item) ? this.handsWarning(characterId, item.id) : {}),
      };
    })();

    return result;
  }

  /** The row of the Bodyweight Suit that is worn; never more than one (Core PDF p.350). */
  private wornSuit(characterId: string): string | undefined {
    return this.getInventory(characterId).find((r) => wearsSuit([r]))?.id;
  }

  /** Armor is put on or taken off while a suit is worn, which may go by it. */
  mayTakeSuitOff(characterId: string, inventoryId: string): boolean {
    const rows = this.getInventory(characterId);
    return rows.some((r) => r.id === inventoryId && r.item_category === 'armor') && wearsSuit(rows);
  }

  /** This row is the suit that is worn. */
  isWornSuit(characterId: string, inventoryId: string): boolean {
    return this.wornSuit(characterId) === inventoryId;
  }

  // ── Worn things that hold cyberware (#609, Core PDF p.348, p.355) ──────────

  /** What a row can hold while it is worn, by its live catalog row. */
  private wornHostOf(row: Pick<InventoryItem, 'item_key' | 'item_category'>): WornHost | null {
    if (row.item_category !== 'gear' && !isWeapon(row)) return null;
    const hit = this.gameDataService.getItemByKey(row.item_key);
    return hit && hit.catalogCategory === catalogCategoryOf(row) ? hostOf(hit.catalogCategory, hit.item) : null;
  }

  /** A weapon for a hand. A glove is listed as a weapon, but it is worn and no hand holds it. */
  private isHandWeapon(row: Pick<InventoryItem, 'item_key' | 'item_category' | 'item_data' | 'equipped' | 'slot'>): boolean {
    return isWeapon(row) && gloveSide(row) === null && this.wornHostOf(row) === null;
  }

  /** Whether putting this on or taking it off is an Action: a glove, and only when that changes something. */
  gloveTakesAction(characterId: string, id: string, equipped: boolean): boolean {
    const row = this.ownRow(characterId, id);
    return (gloveSide(row) !== null || this.wornHostOf(row)?.kind === 'arm') && (gloveSide(row) !== null) !== equipped;
  }

  /** The natural sides whose Cyberarm hangs there: destroyed or shorted out. */
  private static hangingArms(states: readonly CyberwareState[]): Set<Side> {
    return new Set(states.flatMap((s) => (s.installed && s.side !== null && isNaturalSide(s.side) && limbKindOf(s.name) === 'arm' && s.instanceKey !== null && (s.destroyed || s.shorted) ? [s.side] : [])));
  }

  /** Puts a glove or glasses on, or takes them off. Popup Shields in and under a glove follow (`withVitals`). */
  private wear(characterId: string, item: InventoryItem, kind: WornHost['kind'], equipped: boolean, slot: string | undefined, runDeck: string | undefined): { equipped: InventoryItem; unequipped: InventoryItem[] } {
    const side = gloveSide(item);
    const before = this.getInventory(characterId);
    this.db.getDatabase().transaction(() => this.withVitals(characterId, () => {
      const others = before.filter((r) => r.id !== item.id && r.equipped === 1);
      let place: Side | null = null;
      const deck = runDeck === undefined ? undefined : before.find((r) => r.id === runDeck);
      if (!equipped && deck && deckPlace(deck, before)?.host.id === item.id) throw new ConflictError(WORN_ERRORS.GLOVE_IN_USE); // #865
      if (equipped && kind === 'arm') {
        if (slot !== 'left' && slot !== 'right') throw new ValidationError(WORN_ERRORS.ARM);
        if (side !== null && side !== slot) throw new ConflictError(WORN_ERRORS.MOVE);
        if (others.some((r) => gloveSide(r) === slot)) throw new ConflictError(WORN_ERRORS.ARM_TAKEN);
        const states = this.cyberwareStates(characterId);
        if (this.armsOff(characterId, before, states).includes(slot)) throw new ConflictError(WORN_ERRORS.ARM_OFF);
        if (side === null && deck && deckSide(deck) === slot) throw new ConflictError(WORN_ERRORS.DECK_IN_USE);
        place = slot;
      } else {
        if (slot !== undefined && equipped) throw new ValidationError(WORN_ERRORS.NO_ARM);
        if (equipped && others.some((r) => this.wornHostOf(r)?.kind === kind)) throw new ConflictError(WORN_ERRORS.ONE_PAIR);
      }
      if (equipped) this.splitStack(characterId, item);
      const itemJson = equipped && isDropped(parseJsonObject(item.item_data)) ? inHandAgain(item.item_data) : item.item_data;
      if (itemJson !== item.item_data) this.assertNotTaken(characterId, item.item_data);
      this.db.getDatabase().prepare('UPDATE character_inventory SET equipped = ?, slot = ?, item_data = ? WHERE id = ? AND character_id = ?')
        .run(equipped ? 1 : 0, place, itemJson, item.id, characterId);
    }))();
    const now = this.getInventory(characterId);
    const folded = new Set(before.filter((r) => r.equipped === 1 && r.id !== item.id).map((r) => r.id));
    return { equipped: now.find((r) => r.id === item.id)!, unequipped: now.filter((r) => r.equipped !== 1 && folded.has(r.id)) };
  }

  /**
   * Puts a piece of cyberware into a glove or glasses, or takes it out. The first installation is in the price of the piece (Core PDF p.348: as in a
   * Cyberarm); one that was installed before costs the fee of its venue. Nothing goes into the body, so there is no Humanity Loss. Every refusal comes
   * before the money; taking out is never refused for what the catalog says. Not in a fight or a run: the caller's.
   */
  hostOption(characterId: string, hostId: string, itemId: string, on: boolean): { items: InventoryItem[]; price: number; balance: number } {
    return this.db.getDatabase().transaction(() => {
      const price = this.withVitals(characterId, () => {
        const host = this.ownRow(characterId, hostId);
        const item = this.ownedCyberwareRow(characterId, itemId);
        const { [WORN_IN_KEY]: inside, ...data } = parseCyberwareData(item.item_data);
        if (!on) {
          if (inside !== hostId || item.equipped === 1) throw new ConflictError(WORN_ERRORS.NOT_IN_IT);
          const deck = this.getInventory(characterId).find((r, _i, rows) => deckPlace(r, rows)?.option.id === itemId);
          if (deck) this.breakDeck(characterId, deck.id); // #865
          this.setItemData(characterId, itemId, data);
          return 0;
        }
        const holds = this.wornHostOf(host);
        if (!holds) throw new ValidationError(WORN_ERRORS.NO_HOST);
        if (isDropped(parseJsonObject(host.item_data))) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
        if (this.looseArmOf(characterId, item)) throw new ConflictError(LOOSE_ARM_ERRORS.PIECE);
        const states = this.cyberwareStates(characterId);
        const piece = states.find((s) => s.id === itemId)!;
        const problem = hostProblem(holds, piece, states.filter((s) => s.wornIn === hostId), cachedCyberwareLookup(this.gameDataService.getCyberware()));
        if (problem) throw new ConflictError(problem);
        const asked = wornInstallError(states, piece, this.installStats(characterId, readCharacterStats(this.readCharacterRecord(characterId).data)));
        if (asked) throw new ValidationError(INSTALL_ERROR_MESSAGES[asked]);
        const deck = this.deckForArm(characterId, itemId); // #865
        const fee = paidBefore(item.item_data) ? this.installVenue(item).row.cost : 0;
        if (fee > this.getBalanceForUpdate(characterId)) throw new ValidationError(SURGERY_ERRORS.FUNDS);
        delete data[LOOSE_ARM_KEY];
        delete data.installed_in;
        const itemJson = JSON.stringify({ ...data, [HL_PAID_KEY]: true, [WORN_IN_KEY]: hostId });
        assertItemDataCap(itemJson);
        this.splitStack(characterId, host);
        this.splitStack(characterId, item);
        this.setItemData(characterId, itemId, itemJson);
        if (deck) this.buildInDeck(characterId, deck, { [IN_OPTION_KEY]: itemId });
        if (fee > 0) this.adjustBalance(characterId, -fee, `Installation (${InventoryService.weaponName(item.item_name)})`);
        return fee;
      });
      return { items: this.getInventory(characterId), price, balance: this.getBalanceForUpdate(characterId) };
    })();
  }

  /** #526: the character's row in the campaign's fight: the Grapple they are in and the body they hold. */
  private fighterOf(characterId: string): CombatantView | undefined {
    const campaignId = this.campaignOf(characterId);
    return campaignId === null ? undefined : new EncounterService(this.db).getActive(campaignId)?.combatants.find((c) => c.kind === 'player');
  }

  private assertNotTaken(characterId: string, itemData: string): void {
    const campaignId = this.campaignOf(characterId);
    if (campaignId !== null && new EncounterService(this.db).holds(campaignId, takenBy(itemData))) throw new ConflictError(GRAPPLE_ERRORS.HELD);
  }

  // ── Linear Frames (#610, Core PDF p.355) ───────────────────────────────────

  private isFrame(row: Pick<InventoryItem, 'item_key' | 'item_category'>): boolean {
    return row.item_category === 'gear' && readFrame(this.gameDataService.gearText(row.item_key)) !== null;
  }

  /** The frames that are worn, the one that counts first. `runSets`: sets of Interface Plugs that a run takes. Synchronous. */
  frames(characterId: string, runSets = 0): FrameView[] {
    return wornFrames(this.cyberwareRows(characterId), cachedCyberwareLookup(this.gameDataService.getCyberware()), (r) => this.gameDataService.gearText(r.item_key), runSets);
  }

  /** The hands as the inventory has them, with the strength of a worn frame as outside a run; the attack asks again. Injuries are the fight's to say. */
  private bareGrip(characterId: string): ReturnType<InventoryService['grip']> {
    const stats = this.storedVitals(characterId)?.data.stats as CharacterHumanity['stats'] | undefined;
    const body = stats ? ownValue(this.installStats(characterId, stats), 'BODY') : undefined;
    return this.grip(characterId, { injuries: [], body: typeof body === 'number' ? effectiveBody(body, frameEffect(this.frames(characterId)[0])) : null });
  }

  /** #520: something in hand (or `only` this) that cannot be used as things are (a shield takes one arm). */
  private handsWarning(characterId: string, only?: string): { warnings?: string[] } {
    const grip = this.bareGrip(characterId);
    const stuck = this.getInventory(characterId).some((r) => (only === undefined ? r.equipped === 1 : r.id === only) && this.isHandWeapon(r) && !canHold(this.weaponFacts(r), grip.free, grip.body));
    return stuck ? { warnings: ['two_handed_weapon'] } : {};
  }

  // ── Cyberdeck: what is installed on it (#567) ──────────────────────────────

  private isDeckRow(row: InventoryItem): boolean {
    return (catalogProgramOf(this.gameDataService)(row)?.type ?? ownValue(parseJsonObject(row.item_data), 'type')) === 'cyberdeck';
  }

  /** `item_data` keys the server added itself may pass the size cap: freeing or finishing never fails. */
  private setDeckRow(characterId: string, id: string, equipped: 0 | 1, itemData: string): void {
    this.db.getDatabase().prepare('UPDATE character_inventory SET equipped = ?, slot = NULL, item_data = ? WHERE id = ? AND character_id = ?')
      .run(equipped, itemData, id, characterId);
  }

  /** Splits a stack: the given row keeps one, the rest goes into a new row, not equipped unless said. Same price per purchase. */
  private splitStack(characterId: string, row: InventoryItem, rest: 0 | 1 = 0): void {
    if (row.quantity <= 1) return;
    this.db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      SELECT ?, character_id, item_key, item_name, item_category, item_data, quantity - 1, purchase_price, acquired_at, ?, NULL
      FROM character_inventory WHERE id = ? AND character_id = ?
    `).run(uuidv4(), rest, row.id, characterId);
    this.db.getDatabase().prepare('UPDATE character_inventory SET quantity = 1 WHERE id = ? AND character_id = ?').run(row.id, characterId);
  }

  /** Everything that was on a deck comes off it; what its Backup Drives held is gone. */
  private freePrograms(characterId: string, deckId: string): void {
    for (const row of this.getInventory(characterId)) {
      if (row.item_category === 'programs' && installOf(row)?.deck === deckId) this.takeOffDeck(characterId, row);
    }
  }

  private takeOffDeck(characterId: string, row: Pick<InventoryItem, 'id' | 'item_data'>): void {
    this.setDeckRow(characterId, row.id, 0, deckData(row.item_data));
    this.eraseSaved(characterId, row.id);
  }

  /** A Backup Drive that leaves its deck erases what is in it (Core PDF p.209). */
  private eraseSaved(characterId: string, driveId: string): void {
    for (const row of savedIn(this.getInventory(characterId), driveId)) {
      this.db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ? AND character_id = ?').run(row.id, characterId);
    }
  }

  /** Nobody works on a deck whose DNA Lock keeps them out (#571). */
  private assertUnlocked(characterId: string, rows: readonly InventoryItem[], deckId: string): void {
    if (foreignLocks(rows, deckId, characterId, catalogProgramOf(this.gameDataService)).length > 0) throw new ConflictError(DECK_ERRORS.DECK_LOCKED);
  }

  /** The finished install: a DNA Lock answers to whoever put it in. */
  private putOnDeck(characterId: string, row: DeckRow, deckId: string): void {
    const locks = readHardware(catalogProgramOf(this.gameDataService)(row)).lockDv !== undefined;
    this.setDeckRow(characterId, row.id, 1, deckData(row.item_data, { installed_on: deckId, ...(locks ? { locked_to: characterId } : {}) }));
  }

  private ownedProgramRow(rows: readonly InventoryItem[], inventoryId: string): InventoryItem {
    const row = rows.find((r) => r.id === inventoryId);
    if (!row) throw new NotFoundError('Inventory item');
    if (row.item_category !== 'programs' || this.isDeckRow(row)) throw new ValidationError(DECK_ERRORS.NOT_IN_CATALOG);
    return row;
  }

  /** The hour of an install or uninstall starts, after the ones already under way. A character outside a campaign has no clock: done at once. */
  private startJob(characterId: string, rows: readonly InventoryItem[], kind: DeckJob['kind']): DeckJob | undefined {
    if (this.campaignOf(characterId) === null) return undefined;
    return { kind, order: (deckJobs(rows).at(-1)?.job.order ?? 0) + 1 };
  }

  /**
   * Installs one copy of a program, Black ICE or piece of hardware on an owned deck (Core PDF p.202, p.205, p.209): it takes
   * its slots now and can be used when the hour has passed. Calling off an open uninstall is free.
   */
  installProgram(characterId: string, inventoryId: string, deckId: string): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const rows = this.getInventory(characterId);
      const row = this.ownedProgramRow(rows, inventoryId);
      const programOf = catalogProgramOf(this.gameDataService);
      const deck = ownedDecks(rows, programOf, cachedCyberwareLookup(this.gameDataService.getCyberware())).find((d) => d.row.id === deckId);
      if (!deck) throw new NotFoundError('Cyberdeck');
      this.assertUnlocked(characterId, rows, deckId);
      const at = installOf(row);
      if (at?.deck === deckId && at.job?.kind === 'uninstall') {
        this.setDeckRow(characterId, row.id, 1, deckData(row.item_data, { installed_on: deckId }));
        return { items: this.getInventory(characterId) };
      }
      const problem = installProblem(row, deck, rows, programOf);
      if (problem) throw new ValidationError(problem);
      const job = this.startJob(characterId, rows, 'install');
      const itemData = deckData(row.item_data, { installed_on: deckId, ...(job && { deck_job: job }) });
      assertItemDataCap(itemData);
      this.splitStack(characterId, row);
      if (job) this.setDeckRow(characterId, row.id, 1, itemData);
      else this.putOnDeck(characterId, row, deckId);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** Takes an installed copy off its deck: it keeps its slots until the hour has passed. Calling off an open install is free. */
  uninstallProgram(characterId: string, inventoryId: string): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const rows = this.getInventory(characterId);
      const row = this.ownedProgramRow(rows, inventoryId);
      const at = installOf(row);
      if (!at) throw new ValidationError(DECK_ERRORS.NOT_INSTALLED);
      this.assertUnlocked(characterId, rows, at.deck);
      const job = at.job?.kind === 'install' ? undefined : at.job ?? this.startJob(characterId, rows, 'uninstall');
      if (job) this.setDeckRow(characterId, row.id, 1, deckData(row.item_data, { installed_on: at.deck, deck_job: job }));
      else this.takeOffDeck(characterId, row);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** Hours pass: one piece is installed or removed per hour, the oldest first. Synchronous; the caller decides that time can pass. */
  passDeckHours(characterId: string, hours: number): { name: string; kind: DeckJob['kind'] }[] {
    return this.db.getDatabase().transaction(() => deckJobs(this.getInventory(characterId)).slice(0, hours).map(({ row, job }) => {
      this.finishJob(characterId, row, job);
      return { name: row.item_name, kind: job.kind };
    }))();
  }

  private finishJob(characterId: string, row: DeckRow, job: DeckJob): void {
    const deck = installOf(row)?.deck;
    if (job.kind === 'install' && deck !== undefined) this.putOnDeck(characterId, row, deck);
    else this.takeOffDeck(characterId, row);
  }

  /** The loose deck a Cyberdeck option takes in (Core PDF p.365: the user provides it); undefined for other cyberware. */
  private deckForArm(characterId: string, inventoryId: string): InventoryItem | undefined {
    const state = this.cyberwareStates(characterId).find((s) => s.id === inventoryId);
    if (!state || !isArmDeckOption(state.name)) return undefined;
    const rows = this.getInventory(characterId);
    const deck = pickDeckForArm(ownedDecks(rows, catalogProgramOf(this.gameDataService), cachedCyberwareLookup(this.gameDataService.getCyberware())));
    if ('error' in deck) throw new ValidationError(deck.error);
    this.assertUnlocked(characterId, rows, deck.row.id);
    return deck.row;
  }

  /** Taking the option out of the arm breaks the deck in it; what was on the deck is recovered (Core PDF p.365). */
  private breakArmDecks(characterId: string, sides: readonly (Side | null)[]): void {
    for (const side of sides) {
      const deck = this.getInventory(characterId).find((r) => r.item_category === 'programs' && side !== null && deckSide(r) === side);
      if (deck) this.breakDeck(characterId, deck.id);
    }
  }

  private breakDeck(characterId: string, deckId: string): void {
    this.freePrograms(characterId, deckId);
    this.deleteRow(characterId, deckId);
  }

  /** One of the deck's stack goes into its option. Inside the caller's transaction. */
  private buildInDeck(characterId: string, deck: InventoryItem, place: Parameters<typeof builtInDeck>[1]): void {
    const itemJson = builtInDeck(deck.item_data, place);
    assertItemDataCap(itemJson);
    this.splitStack(characterId, deck);
    this.setItemData(characterId, deck.id, itemJson);
  }

  // ── A Cyberarm that is off (#546) ──────────────────────────────────────────

  /** The arm and everything that came off with it. */
  private looseRows(characterId: string, armId: string): InventoryItem[] {
    return this.getInventory(characterId).filter((r) => readLooseArm(r.item_data)?.arm === armId);
  }

  /** The loose arm a row is in; a link to an arm that is not there, or not off, counts as none. */
  private looseArmOf(characterId: string, item: InventoryItem): LooseArm | null {
    const link = item.equipped === 1 && item.item_category === 'cyberware' ? null : readLooseArm(item.item_data);
    if (!link || link.arm === item.id) return link;
    const arm = this.getInventory(characterId).find((r) => r.id === link.arm);
    return arm && arm.equipped !== 1 && readLooseArm(arm.item_data)?.arm === arm.id ? link : null;
  }

  /** Whether installing or uninstalling this row now is an Action instead of surgery (Core PDF p.360, p.366). */
  takesAnAction(characterId: string, inventoryId: string, change: 'install' | 'uninstall'): boolean {
    const item = this.ownedCyberwareRow(characterId, inventoryId);
    if ((item.equipped === 1) !== (change === 'uninstall')) return false; // nothing to do
    return changesWithAnAction(this.cyberwareStates(characterId), inventoryId, item.item_data, cachedCyberwareLookup(this.gameDataService.getCyberware()));
  }

  /** Takes the arm that is off apart: its pieces are loose again and a deck in it breaks, as with any other arm. */
  private takeApart(characterId: string, armId: string): void {
    for (const row of this.looseRows(characterId, armId)) {
      if (row.item_category === 'programs') {
        this.breakDeck(characterId, row.id);
      } else {
        this.setItemData(characterId, row.id, withLooseArm(row.item_data, null));
      }
    }
  }

  /** Puts everything in the arm back with it, on the side it came from. */
  private attachPieces(characterId: string, link: LooseArm): void {
    const place = this.db.getDatabase().prepare('UPDATE character_inventory SET equipped = 1, slot = ?, item_data = ? WHERE id = ? AND character_id = ?');
    for (const row of this.looseRows(characterId, link.arm)) {
      if (row.id === link.arm) continue;
      const free = withLooseArm(row.item_data, null);
      if (row.item_category === 'programs') this.setItemData(characterId, row.id, JSON.stringify({ ...parseJsonObject(free), in_cyberarm: link.side }));
      else place.run(link.side, free, row.id, characterId);
    }
  }

  // ── Cyberware install (#288) ───────────────────────────────────────────────

  /** The cyberware, and what the character can wear that holds some (#609). */
  private cyberwareRows(characterId: string): CyberwareRowInput[] {
    return this.db.getDatabase()
      .prepare(`SELECT id, item_name, item_key, item_category, item_data, equipped, slot, acquired_at FROM character_inventory
                WHERE character_id = ? AND item_category IN ('cyberware', 'gear', 'weapon', 'weapons')`)
      .all(characterId) as CyberwareRowInput[];
  }

  /** The character's cyberware rows as install-state input (inside the caller's transaction). */
  private cyberwareStates(characterId: string) {
    return readCyberware(this.cyberwareRows(characterId), cachedCyberwareLookup(this.gameDataService.getCyberware()));
  }

  // ── BODY implants, maximum HP and Death Save (#487) ───────────────────────

  /** What the character's installed cyberware does to BODY. Synchronous (also read inside `updateJson` updaters). */
  bodyEffects(characterId: string): BodyEffects {
    return inventoryBodyEffects(this.cyberwareRows(characterId), cachedCyberwareLookup(this.gameDataService.getCyberware()));
  }

  /** The same without the outages (#555): what the implants do once those are over. */
  bodyEffectsUnshorted(characterId: string): BodyEffects {
    return inventoryBodyEffects(unshorted(this.cyberwareRows(characterId)), cachedCyberwareLookup(this.gameDataService.getCyberware()));
  }

  /** #773 (FAQ): both eyes replaced leave none of flesh; whether they work does not matter. */
  hasMeatEye(characterId: string): boolean {
    const eye = canonicalCyberwareName('Cybereye');
    const gone = new Set(this.cyberwareStates(characterId).flatMap((s) => (s.installed && s.side !== null && isNaturalSide(s.side) && canonicalCyberwareName(s.name) === eye ? [s.side] : [])));
    return gone.size < 2;
  }

  /** #773 (Core PDF p.352, p.361, p.363): what working cyberware and worn gear keep out of a flashbang, by their catalog text. */
  senseGuard(characterId: string): { light?: true; noise?: true } {
    const working = new Set(this.cyberwareStates(characterId).flatMap((s) => (s.working && !s.medicalGrade ? [s.id] : [])));
    const worn = this.getInventory(characterId).filter((i) => working.has(i.id) || (i.item_category === 'gear' && i.equipped && !isShorted(i)));
    return Object.assign({}, ...worn.map((i) => readSenseGuard(this.gameDataService.getItemByKey(i.item_key)?.item.description)));
  }

  /** Whether a working piece of this name is in the body (#317); a medical-grade part is no cyberware for such a rule (Core PDF p.227). */
  hasWorkingCyberware(characterId: string, name: string): boolean {
    const wanted = canonicalCyberwareName(name);
    return this.cyberwareStates(characterId).some((s) => s.working && !s.medicalGrade && canonicalCyberwareName(s.name) === wanted);
  }

  /**
   * #538 (Core PDF p.182): what helps in a fall: a line that catches an edge (a working Grapple Hand, or a Grapple Gun the character still
   * has), and two working Cyberlegs, one on each side.
   */
  fallGear(characterId: string): { grapple: boolean; cyberlegs: boolean } {
    const leg = canonicalCyberwareName('Cyberleg');
    const legs = new Set(this.cyberwareStates(characterId).flatMap((s) => (s.working && !s.medicalGrade && s.side !== null && canonicalCyberwareName(s.name) === leg ? [s.side] : [])));
    const gun = this.getInventory(characterId).some((i) => i.item_category === 'gear' && dedupNameKey(i.item_name) === dedupNameKey('Grapple Gun') && !outOfHand(i.item_data).dropped && !isShorted(i));
    return { grapple: gun || this.hasWorkingCyberware(characterId, 'Grapple Hand'), cyberlegs: legs.size >= 2 };
  }

  /** #534: what is in the body, working or not. */
  installedCyberware(characterId: string): { name: string; side: string | null; medicalGrade: boolean }[] {
    return this.cyberwareStates(characterId).filter((s) => s.installed).map(({ name, side, medicalGrade }) => ({ name, side, medicalGrade }));
  }

  /** The working Speedware in the body (#548), null without one; there is never a second (`readCyberware`). */
  workingSpeedware(characterId: string): { id: string; name: string; speedware: Speedware } | null {
    for (const { id, name, working, medicalGrade, rules } of this.cyberwareStates(characterId)) {
      if (working && !medicalGrade && rules.speedware) return { id, name, speedware: rules.speedware };
    }
    return null;
  }

  /** The Skill bonuses of the working cyberware in the body (#549) and of the gear the character carries (#608). Broken, dropped or taken gear gives none. */
  skillBonuses(characterId: string): SkillBonusView[] {
    const gear = gearBonuses(this.gameDataService.getGear());
    const body = this.cyberwareStates(characterId);
    const carried = new Set(this.getInventory(characterId)
      .filter((i) => i.item_category === 'gear' && !isUnpricedKey(i.item_key) && !isShorted(i) && !outOfHand(i.item_data).dropped)
      .map((i) => dedupNameKey(i.item_name)));
    const inBody = body.flatMap((s) => (s.working && !s.medicalGrade && s.rules.works_as !== undefined ? [dedupNameKey(s.rules.works_as)] : []));
    const pieces = (keys: Iterable<string>, isGear: boolean) => [...keys].flatMap((k) => {
      const hit = gear.get(k);
      return hit ? [{ name: hit.name, working: true, gear: isGear, rules: { skill_bonuses: hit.bonuses } }] : [];
    });
    return skillBonusViews([...body, ...pieces(inBody, false), ...pieces(carried, true)], (this.gameDataService.getAll().skills as Skill[]).map((s) => s.name));
  }

  /** What the character's working Skill Chips and Pain Editor do (#550). Synchronous (also read inside `updateJson` updaters). */
  chipGear(characterId: string): ChipGear {
    return chipGear(this.cyberwareRows(characterId), cachedCyberwareLookup(this.gameDataService.getCyberware()));
  }

  /** What the character's working cyberware does to their attacks (#551). Synchronous (also read inside the attack unit). */
  attackGear(characterId: string): AttackGear {
    return attackGear(this.cyberwareRows(characterId), cachedCyberwareLookup(this.gameDataService.getCyberware()));
  }

  /**
   * #605 (Core PDF p.345, p.349): what is on this gun and adds to attacks with it, from the live catalog rows of what is fitted or built in.
   * A Smartgun Link that is not connected adds nothing, and a weapon that needs it does not fire.
   */
  private gunGear(row: InventoryItem, fitted: readonly InventoryItem[], gear: AttackGear, connecting: Connecting): Pick<InventoryWeaponStatus, 'attack_bonuses' | 'smartgun' | 'connection_problem'> {
    const hit = this.gameDataService.getItemByKey(row.item_key);
    const rules = hit?.catalogCategory === 'weapons' ? exoticRulesOf(hit.item) : undefined;
    const key = rules?.built_in === undefined ? '' : meaningNameKey(rules.built_in);
    const builtIn = key === '' ? undefined : (this.gameDataService.getAll()['weapon-attachments'] as { name: string }[]).find((a) => meaningNameKey(a.name) === key);
    const items = [...fitted.map(this.attachmentItem), ...(builtIn ? [builtIn] : [])];
    const smart = rules?.needs_connection === true || items.some(needsConnection);
    const connected = smart && isConnected(gear, connecting);
    const bonuses = items.flatMap((item) => { const bonus = connected || !needsConnection(item) ? readAttachmentBonus(item) : undefined; return bonus ? [bonus] : []; });
    return {
      ...(bonuses.length > 0 ? { attack_bonuses: bonuses } : {}),
      ...(smart ? { smartgun: connected ? 'connected' as const : 'unconnected' as const } : {}),
      ...(rules?.needs_connection && !connected ? { connection_problem: EXOTIC_ERRORS.NOT_CONNECTED } : {}),
    };
  }

  /** The hours it takes to fit this attachment of the character, or to take it off. */
  fittingHours(characterId: string, itemId: string): number {
    return fittingHours(this.attachmentItem(this.ownRow(characterId, itemId)));
  }

  /**
   * Says which Skill a Skill Chip was made for (#550, Core PDF p.361): once, in or out of its socket. The row is read
   * again in the transaction; no await may be added inside.
   */
  nameSkillChip(characterId: string, inventoryId: string, skill: unknown): InventoryItem {
    return this.db.getDatabase().transaction(() => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      const state = this.cyberwareStates(characterId).find((s) => s.id === inventoryId);
      if (state?.rules.chip_level === undefined) throw new ValidationError(CHIP_ERRORS.NOT_A_CHIP);
      if (chipSkillOf(item.item_data) !== undefined) throw new ConflictError(CHIP_ERRORS.NAMED);
      const chosen = readChipSkill(skill, state.name, buildSkillCatalogMap(this.gameDataService.getAll().skills));
      if ('error' in chosen) throw new ValidationError(chosen.error);
      const itemJson = JSON.stringify({ ...parseCyberwareData(item.item_data), [CHIP_SKILL_KEY]: chosen.skill });
      assertItemDataCap(itemJson);
      this.setItemData(characterId, inventoryId, itemJson);
      return { ...item, item_data: itemJson };
    })();
  }

  // ── What an implant holds (#552) ───────────────────────────────────────────

  /** The implant an item is in; a link to one that is not there counts as none. */
  private holderOf(characterId: string, item: Pick<InventoryItem, 'item_data'>): InventoryItem | undefined {
    const id = heldIn(item.item_data);
    return id === null ? undefined : this.getInventory(characterId).find((r) => r.id === id && r.item_category === 'cyberware');
  }

  private heldBy(characterId: string, holderId: string): InventoryItem | undefined {
    return this.getInventory(characterId).find((r) => heldIn(r.item_data) === holderId);
  }

  private fits(holds: CyberwareHolds, item: InventoryItem): boolean {
    const hit = this.gameDataService.getItemByKey(item.item_key);
    return hit !== undefined && hit !== null
      && fitsHolder(holds, hit.catalogCategory, hit.item, parseJsonObject(item.item_data), this.gameDataService.getAll().weapons as Weapon[]);
  }

  /** The loose rounds that fit a built-in gun, the first row of each ammunition. */
  private loadsFor(characterId: string, holds: CyberwareHolds): { item_id: string; name: string }[] {
    const byKey = new Map<string, InventoryItem>();
    for (const row of this.getInventory(characterId)) {
      if (row.item_category === 'ammunition' && !byKey.has(ammoKey(row)) && this.fits(holds, row) && this.isLooseRow(characterId, row)) byKey.set(ammoKey(row), row);
    }
    return [...byKey.values()].map((row) => ({ item_id: row.id, name: InventoryService.weaponName(row.item_name) }));
  }

  /** The round in a built-in gun; anything else that is linked to it is none, and is never used up. */
  private roundIn(characterId: string, holderId: string): InventoryItem | undefined {
    const row = this.heldBy(characterId, holderId);
    return row?.item_category === 'ammunition' ? row : undefined;
  }

  private worksNow(characterId: string, holderId: string): boolean {
    const state = this.cyberwareStates(characterId).find((s) => s.id === holderId);
    return state?.working === true && !state.medicalGrade;
  }

  private deleteRow(characterId: string, id: string): void {
    this.db.getDatabase().prepare('DELETE FROM character_inventory WHERE id = ? AND character_id = ?').run(id, characterId);
  }

  /** Whether an implant in the body is a gun with a single round: loading and unloading it is an Action (#553, Core PDF p.170). */
  isLoadable(characterId: string, holderId: string): boolean {
    const state = this.cyberwareStates(characterId).find((s) => s.id === holderId);
    return state !== undefined && isFitted(state) && state.rules.holds?.what === 'round';
  }

  /**
   * Leaves one round in the ammunition row (#553): the rest of its lot becomes a row of its own, and so do the other lots. The
   * price is shared, so all of it sells for what it cost.
   */
  private takeRound(characterId: string, row: InventoryItem): void {
    const data = parseJsonObject(row.item_data);
    const rounds = ownValue(data, 'rounds_per_unit');
    if (!isLotRounds(rounds)) throw new ValidationError(CYBERWEAPON_ERRORS.WRONG_ITEM);
    this.splitStack(characterId, row);
    if (rounds === 1) return;
    const price = row.purchase_price === null ? null : Math.floor(row.purchase_price / rounds);
    this.db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      SELECT ?, character_id, item_key, item_name, item_category, ?, 1, purchase_price - ?, acquired_at, 0, NULL
      FROM character_inventory WHERE id = ? AND character_id = ?
    `).run(uuidv4(), JSON.stringify({ ...data, rounds_per_unit: rounds - 1 }), price, row.id, characterId);
    this.db.getDatabase().prepare('UPDATE character_inventory SET purchase_price = ? WHERE id = ? AND character_id = ?').run(price, row.id, characterId);
  }

  /**
   * #553: gives an installed Popup Shield the shield it comes with, once (into the option, or loose when the player already put
   * one in), and folds away every held shield whose option does not work. Idempotent; runs inside the caller's transaction.
   */
  private settleShields(characterId: string): void {
    const states = this.cyberwareStates(characterId);
    const hanging = InventoryService.hangingArms(states);
    for (const state of states) {
      const { id, rules: { holds } } = state;
      if (holds?.what !== 'shield' || !isFitted(state)) continue;
      const option = this.ownedCyberwareRow(characterId, id);
      const key = `armor:${holds.name.toLowerCase()}`;
      const hit = this.gameDataService.getItemByKey(key);
      if (cameWith(option.item_data) || !hit || !isShield(hit.item)) continue;
      if (exceedsItemDataCap(catalogItemJson(hit.item))) continue; // #764: a row too large to store never refuses the change around it
      const [shield] = this.insertLines(characterId, [{ ...catalogLine(key, hit, 1), price: null }], new Date(this.now()).toISOString());
      if (!this.heldBy(characterId, id)) this.setItemData(characterId, shield.id, { ...parseJsonObject(shield.item_data), [IN_CYBERWARE_KEY]: id });
      this.setItemData(characterId, id, { ...parseJsonObject(option.item_data), [CAME_WITH_KEY]: true });
    }
    for (const row of this.getInventory(characterId)) {
      if (row.item_category !== 'armor' || row.equipped !== 1) continue;
      const holder = states.find((s) => s.id === heldIn(row.item_data));
      if (holder && (!holder.working || (holder.wornIn !== undefined && holder.side !== null && hanging.has(holder.side)))) this.fold(characterId, row.id);
    }
  }

  private fold(characterId: string, id: string): void {
    this.db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ? AND character_id = ?').run(id, characterId);
  }

  /** `settleShields` after a snapshot restore. */
  supplyShields(characterId: string): void {
    this.db.getDatabase().transaction(() => this.settleShields(characterId))();
  }

  /** At the start, for every character: options installed before #553 have no shield yet, in the body or in a glove (#609). One that fails is skipped. */
  supplyAllShields(): void {
    const ids = this.db.getDatabase()
      .prepare(`SELECT DISTINCT character_id AS id FROM character_inventory WHERE item_category = 'cyberware' AND (equipped = 1 OR json_extract(CASE WHEN json_valid(item_data) THEN item_data ELSE '{}' END, '$.worn_in') IS NOT NULL)`).all() as { id: string }[];
    for (const { id } of ids) {
      try { this.supplyShields(id); } catch { console.warn('[inventory] Popup Shield check failed for one character'); }
    }
  }

  /**
   * Puts an owned weapon or shield into a popup option, a round into a built-in gun, or a vial into the fangs (Core PDF p.113,
   * p.116, p.361-368). What the item is, its catalog row says. A round replaces the one inside. Synchronous, one transaction.
   */
  holdItem(characterId: string, holderId: string, itemId: string): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      this.ownedCyberwareRow(characterId, holderId);
      const state = this.cyberwareStates(characterId).find((s) => s.id === holderId);
      if (!state?.rules.holds) throw new ValidationError(CYBERWEAPON_ERRORS.NOT_A_HOLDER);
      if (state.destroyed) throw new ValidationError(CYBERWEAPON_ERRORS.BROKEN);
      if (state.covered) throw new ConflictError(WORN_ERRORS.COVERED);
      const inside = this.heldBy(characterId, holderId);
      const round = state.rules.holds.what === 'round';
      if (inside && !round) throw new ConflictError(CYBERWEAPON_ERRORS.FULL);
      const item = this.ownRow(characterId, itemId);
      if (this.holderOf(characterId, item)) throw new ConflictError(CYBERWEAPON_ERRORS.HELD);
      if (mountOf(item, this.getInventory(characterId))) throw new ConflictError(VEHICLE_WEAPON_ERRORS.ON_MOUNT); // #594
      if (!this.isLooseRow(characterId, item)) throw new ConflictError(isFired(item.item_data) ? MAGAZINE_ERRORS.FIRED : MAGAZINE_ERRORS.LOADED);
      if (!this.fits(state.rules.holds, item)) {
        throw new ValidationError(CYBERWEAPON_ERRORS.WRONG_ITEM);
      }
      this.assertNotTaken(characterId, item.item_data);
      const itemJson = JSON.stringify({ ...parseJsonObject(inHandAgain(item.item_data)), ...(round ? { rounds_per_unit: 1 } : {}), [IN_CYBERWARE_KEY]: holderId });
      assertItemDataCap(itemJson);
      if (inside) this.setItemData(characterId, inside.id, withoutKey(inside.item_data, IN_CYBERWARE_KEY));
      if (round) this.takeRound(characterId, item);
      else this.splitStack(characterId, item, item.equipped);
      this.db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, slot = NULL, item_data = ? WHERE id = ? AND character_id = ?')
        .run(itemJson, item.id, characterId);
      return { items: this.getInventory(characterId) };
    })();
  }

  releaseItem(characterId: string, holderId: string, itemId: string): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const holder = this.ownedCyberwareRow(characterId, holderId);
      const item = this.ownRow(characterId, itemId);
      if (heldIn(item.item_data) !== holderId) throw new NotFoundError('Inventory item');
      // #553 (Core PDF p.366): a ranged weapon is built in; an arm that is off still has its options in it
      const state = this.cyberwareStates(characterId).find((s) => s.id === holderId);
      if (state?.covered) throw new ConflictError(WORN_ERRORS.COVERED);
      if (state?.rules.holds?.what === 'ranged' && (isFitted(state) || this.looseArmOf(characterId, holder))) throw new ConflictError(CYBERWEAPON_ERRORS.FIXED);
      this.setItemData(characterId, itemId, withoutKey(item.item_data, IN_CYBERWARE_KEY));
      this.fold(characterId, itemId);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** The stored vial goes onto the fangs and is used up (Core PDF p.368), or its half hour is over. */
  setCoat(characterId: string, holderId: string, on: boolean): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const holder = this.ownedCyberwareRow(characterId, holderId);
      if (!on) {
        this.setItemData(characterId, holderId, withoutKey(holder.item_data, COATED_KEY));
        return { items: this.getInventory(characterId) };
      }
      const state = this.cyberwareStates(characterId).find((s) => s.id === holderId);
      if (state?.rules.holds?.what !== 'vial') throw new ValidationError(CYBERWEAPON_ERRORS.NOT_A_HOLDER);
      if (!state.working) throw new ConflictError(CYBERWEAPON_ERRORS.NOT_WORKING);
      const vial = this.heldBy(characterId, holderId);
      if (!vial) throw new ConflictError(CYBERWEAPON_ERRORS.NO_VIAL);
      const itemJson = JSON.stringify({ ...parseJsonObject(holder.item_data), [COATED_KEY]: InventoryService.weaponName(vial.item_name) });
      assertItemDataCap(itemJson);
      this.setItemData(characterId, holderId, itemJson);
      this.deleteRow(characterId, vial.id);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** What a vial does to whoever it gets into (#552): the ammunition of the same poison prints the check and the dice (Core PDF p.345, p.355). */
  poisonOf(vial: string): Resisted | undefined {
    const poison = vialPoison(vial);
    const row = poison === null ? undefined : this.gameDataService.getItemByKey(`ammunition:${poison} Ammunition`);
    return row?.catalogCategory === 'ammunition' && row.item.source !== 'template' ? readAmmoEffect(row.item.effect, row.item.name).resist : undefined;
  }

  /** The name of a loose vial, by its live catalog row: the book lists them as gear and as exotic weapons. Null: it is something else. */
  private vialName(characterId: string, row: InventoryItem): string | null {
    if ((row.item_category !== 'gear' && !isWeapon(row)) || row.quantity < 1 || this.holderOf(characterId, row)) return null;
    const hit = this.gameDataService.getItemByKey(row.item_key);
    return hit?.catalogCategory === catalogCategoryOf(row) && vialPoison(hit.item.name) !== null ? InventoryService.weaponName(String(hit.item.name)) : null;
  }

  /** #600: the vials a blade can be coated with. */
  vials(characterId: string): { item_id: string; name: string; quantity: number }[] {
    return this.getInventory(characterId).flatMap((row) => {
      const name = this.vialName(characterId, row);
      return name === null || outOfHand(row.item_data).dropped || this.poisonOf(name) === undefined ? [] : [{ item_id: row.id, name, quantity: row.quantity }];
    }).slice(0, MAX_WEAPON_STATUS_ROWS);
  }

  /** #600 (Core PDF p.356): any Light Melee Weapon, by its live catalog row; also an implant that is one, while it works (not one with vials of its own, #552). */
  private isLightBlade(characterId: string, row: InventoryItem, implant: CyberwareState | undefined, rows?: readonly InventoryItem[]): boolean {
    if (row.item_category === 'weapon-attachments') return this.mountedWeapon(characterId, row, rows) !== null && attachedMelee(this.attachmentItem(row)) === 'light';
    if (row.item_category === 'cyberware') {
      const piece = implant?.working && !implant.medicalGrade ? implant.rules.cyberweapon : undefined;
      return piece !== undefined && 'melee_class' in piece && piece.melee_class === 'light' && implant?.rules.holds?.what !== 'vial';
    }
    const hit = isWeapon(row) ? this.gameDataService.getItemByKey(row.item_key) : undefined;
    return hit?.catalogCategory === 'weapons' && hit.item.melee_class === 'light' && vialPoison(hit.item.name) === null;
  }

  /**
   * #600 (Core PDF p.356): a whole vial goes on an owned Light Melee Weapon, or (`vialId` null) what is on it has worn off. Every refusal comes before
   * the first write; the Action is the caller's. Synchronous, one transaction.
   */
  coatWeapon(characterId: string, weaponId: string, vialId: string | null): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const weapon = this.ownRow(characterId, weaponId);
      if (vialId === null) {
        if (coatedWith(weapon.item_data) !== null) this.setItemData(characterId, weaponId, withoutKey(weapon.item_data, COATED_KEY));
        return { items: this.getInventory(characterId) };
      }
      const implant = weapon.item_category === 'cyberware' ? this.cyberwareStates(characterId).find((s) => s.id === weaponId) : undefined;
      if (!this.isLightBlade(characterId, weapon, implant)) throw new ValidationError(COAT_ERRORS.NOT_LIGHT);
      const place = fittedOn(weapon, this.getInventory(characterId)) ?? weapon; // #604: a bayonet is where its gun is
      this.assertNotTaken(characterId, place.item_data);
      if (outOfHand(place.item_data).dropped) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
      if (coatedWith(weapon.item_data) !== null) throw new ConflictError(COAT_ERRORS.COATED);
      const vial = this.ownRow(characterId, vialId);
      const name = this.vialName(characterId, vial);
      if (name === null) throw new ValidationError(COAT_ERRORS.NO_VIAL);
      this.assertNotTaken(characterId, vial.item_data);
      if (outOfHand(vial.item_data).dropped) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
      if (this.poisonOf(name) === undefined) throw new ConflictError(COAT_ERRORS.UNREADABLE);
      const itemJson = JSON.stringify({ ...parseJsonObject(weapon.item_data), [COATED_KEY]: name });
      assertItemDataCap(InventoryService.jammedItemJson({ item_data: itemJson })); // a Poor blade can still jam
      this.splitStack(characterId, weapon, weapon.equipped);
      this.setItemData(characterId, weaponId, itemJson);
      this.useDose(characterId, vial.id);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** Hours pass: whatever was on the fangs or a blade is gone. Runs inside the caller's transaction. */
  endCoats(characterId: string): void {
    for (const row of this.getInventory(characterId)) {
      if (coatedWith(row.item_data) !== null) this.setItemData(characterId, row.id, withoutKey(row.item_data, COATED_KEY));
    }
  }

  /** The STATs an install prerequisite is checked against: BODY as raised by the working implants. */
  private installStats(characterId: string, stats: CharacterHumanity['stats']): CharacterHumanity['stats'] {
    return raisedStats(stats, this.bodyEffects(characterId));
  }

  private storedVitals(characterId: string): { data: Record<string, unknown>; vitals: Vitals } | null {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
    const data = row ? parseJsonObject(row.data) : null;
    return data && { data, vitals: derivedVitals(data, this.bodyEffects(characterId)) };
  }

  /**
   * Runs a cyberware change inside the caller's transaction and moves the stored maximum HP and Death Save when the
   * change moved the derived ones. A stored value that already differed from the rule is otherwise left alone.
   */
  private withVitals<T>(characterId: string, change: () => T): T {
    const before = this.storedVitals(characterId)?.vitals;
    const result = change();
    this.settleShields(characterId);
    const after = this.storedVitals(characterId);
    if (!before || !after) return result;
    const { data, vitals } = after;
    const hpMoved = vitals.hpMax !== null && vitals.hpMax !== before.hpMax;
    const saveMoved = vitals.deathSave !== null && vitals.deathSave !== before.deathSave;
    if (!hpMoved && !saveMoved) return result;
    if (hpMoved) data.hp = shiftHp(asObject(data.hp), vitals.hpMax as number);
    if (saveMoved) data.death_save = vitals.deathSave;
    const json = JSON.stringify(data);
    if (json.length > MAX_CHARACTER_DATA_LENGTH) throw new ValidationError('Character data exceeds size limit');
    this.db.getDatabase().prepare('UPDATE characters SET data = ?, updated_at = ? WHERE id = ?')
      .run(json, new Date(this.now()).toISOString(), characterId);
    return result;
  }

  /** The campaign a character row belongs to (null for a library character or an unknown id), for the route's mirror. */
  campaignOf(characterId: string): string | null {
    const row = this.db.getDatabase().prepare('SELECT campaign_id FROM characters WHERE id = ?').get(characterId) as { campaign_id: string | null } | undefined;
    return row?.campaign_id ?? null;
  }

  /** The Critical Injuries on the character row (a library character's), and its campaign, whose world-state wins. */
  storedInjuries(characterId: string): { campaignId: string | null; injuries: unknown } {
    const row = this.db.getDatabase().prepare('SELECT data, campaign_id FROM characters WHERE id = ?').get(characterId) as { data: string; campaign_id: string | null } | undefined;
    return { campaignId: row?.campaign_id ?? null, injuries: ownValue(asObject(parseJsonObject(row?.data)), 'critical_injuries') };
  }

  /** Owned cyberware row by id AND character_id (404 otherwise, 400 for a non-cyberware row). */
  private ownedCyberwareRow(characterId: string, inventoryId: string): InventoryItem {
    const item = this.db.getDatabase()
      .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?')
      .get(inventoryId, characterId) as InventoryItem | undefined;
    if (!item) throw new NotFoundError('Inventory item');
    if (item.item_category !== 'cyberware') throw new ValidationError('Not a cyberware item');
    return item;
  }

  // ── Humanity Loss (#292) ───────────────────────────────────────────────────

  /** Character row for an HL action (inside the caller's transaction). Fixed-text errors only. */
  private readCharacterHumanity(characterId: string): CharacterHumanity {
    const { data: record, campaignId } = this.readCharacterRecord(characterId);
    const stats = Object.prototype.hasOwnProperty.call(record, 'stats') ? record.stats : undefined;
    const emp = stats !== null && typeof stats === 'object' && !Array.isArray(stats)
      && Object.prototype.hasOwnProperty.call(stats, 'EMP') ? (stats as Record<string, unknown>).EMP : undefined;
    if (typeof emp !== 'number' || !Number.isInteger(emp) || emp < 1 || emp > 10) {
      throw new ValidationError('Character EMP is not set');
    }
    const stored = Object.prototype.hasOwnProperty.call(record, 'humanity') ? record.humanity : undefined;
    return {
      data: record, campaignId, baseEmp: emp, humanity: isValidHumanity(stored) ? stored : emp * 10,
      stats: readCharacterStats(record),
    };
  }

  /** The stored `characters.data` record. */
  private readCharacterRecord(characterId: string): { data: Record<string, unknown>; campaignId: string | null } {
    const row = this.db.getDatabase()
      .prepare('SELECT data, campaign_id FROM characters WHERE id = ?')
      .get(characterId) as { data: string; campaign_id: string | null } | undefined;
    if (!row) throw new NotFoundError('Character');
    let data: unknown;
    try { data = JSON.parse(row.data); } catch { data = null; }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new ValidationError('Character data is unreadable');
    return { data: data as Record<string, unknown>, campaignId: row.campaign_id };
  }

  /** Writes `characters.data` (inside the caller's transaction). */
  private writeCharacterRecord(characterId: string, data: Record<string, unknown>): void {
    const json = JSON.stringify(data);
    if (json.length > MAX_CHARACTER_DATA_LENGTH) throw new ValidationError('Character data exceeds size limit');
    this.db.getDatabase()
      .prepare('UPDATE characters SET data = ?, updated_at = ? WHERE id = ?')
      .run(json, new Date(this.now()).toISOString(), characterId);
  }

  /** Derived maximum Humanity over the character's `equipped = 1` cyberware rows (catalog-first, S3). */
  private characterMaxHumanity(characterId: string, baseEmp: number, hlLookup: HlLookup): number {
    const rows = this.db.getDatabase()
      .prepare(`SELECT item_name, item_data FROM character_inventory WHERE character_id = ? AND item_category = 'cyberware' AND equipped = 1`)
      .all(characterId) as Array<{ item_name: string; item_data: string }>;
    return maxHumanity(baseEmp, installedHlPieces(rows, hlLookup));
  }

  /**
   * Current HL of a cyberware row and its canonical pending key. Order: catalog (canonical name), row
   * `humanity_loss`, row `humanity_cost` (integer 0-100 after ceil), else reject. The key is validated first.
   */
  private resolveHumanityLoss(row: InventoryItem, hlLookup: HlLookup): { parsed: ParsedHl; key: string } {
    const name = canonicalCyberwareName(row.item_name);
    const key = `cyberware:${name}`;
    if (name === '' || key.length > MAX_PENDING_KEY_LENGTH) throw new ValidationError('Cyberware name is invalid');
    // Medical-grade replacement: no Humanity Loss (Core p.893, #293); fixed 0, no roll.
    if (isMedicalGradeRow(row.item_name, row.item_data)) return { parsed: { expr: '0', average: 0, dice: null }, key };
    const entry = hlLookup(row.item_name);
    let parsed = entry ? parseHumanityLoss(entry.humanity_loss) : null;
    if (!parsed) {
      const itemData = parseJsonObject(row.item_data);
      const own = itemData && Object.prototype.hasOwnProperty.call(itemData, 'humanity_loss') ? itemData.humanity_loss : undefined;
      parsed = parseHumanityLoss(own);
      if (!parsed) {
        const cost = rowHumanityCost(itemData);
        if (cost !== null) parsed = { expr: String(cost), average: cost, dice: null };
      }
    }
    if (!parsed) throw new ValidationError('Humanity Loss for this cyberware is unknown');
    return { parsed, key };
  }

  private pendingHl(characterId: string, key: string): PendingHlRow | undefined {
    return this.db.getDatabase()
      .prepare('SELECT expr, dice, total, expires_at FROM cyberware_hl_pending WHERE character_id = ? AND item_key = ?')
      .get(characterId, key) as PendingHlRow | undefined;
  }

  /**
   * What an install of this row would be: the checked placement, the arm that goes back whole (#546), and whether its
   * Humanity Loss was paid before (a used chip, or an arm put back with its Quick Change Mount; FAQ p.6). Throws the
   * fixed 400s; reads only.
   */
  private planInstall(characterId: string, item: InventoryItem, side: Side | undefined, host: string | undefined, injuries: unknown) {
    const stats = this.installStats(characterId, this.readCharacterHumanity(characterId).stats);
    const states = this.cyberwareStates(characterId);
    const link = this.looseArmOf(characterId, item);
    if (link && link.arm !== item.id) throw new ValidationError(LOOSE_ARM_ERRORS.PIECE);
    if (link && side !== undefined && side !== link.side) throw new ValidationError(LOOSE_ARM_ERRORS.SIDE);
    const check = validateInstall(states, item.id, link?.side ?? side, host === undefined ? { stats, injuries } : { host, stats, injuries });
    if (!check.ok) throw new ValidationError(INSTALL_ERROR_MESSAGES[check.reason]);
    if (link) {
      const inArm = new Set(this.looseRows(characterId, link.arm).map((r) => r.id));
      if (!states.some((s) => inArm.has(s.id) && isQuickChangeMount(s.name) && !s.destroyed)) throw new ValidationError(LOOSE_ARM_ERRORS.MOUNT);
    }
    const rules = states.find((s) => s.id === item.id)?.rules;
    if (rules?.chip_level !== undefined && chipSkillOf(item.item_data) === undefined) throw new ValidationError(CHIP_ERRORS.CHOOSE);
    const paid = link !== null || (rules !== undefined && isChip(rules, cachedCyberwareLookup(this.gameDataService.getCyberware())) && isHlPaid(item.item_data));
    return { check, link, paid, states };
  }

  /**
   * Server-held Humanity Loss roll before an install (#292). One synchronous transaction; no await may be added
   * inside. An unexpired roll for the same canonical key and the same dice is returned unchanged (no re-roll); one for
   * other dice is void and rolled anew (#546).
   */
  rollHumanityLossForInstall(characterId: string, inventoryId: string, side?: Side, host?: string, injuries?: unknown): HlRollResult {
    return this.db.getDatabase().transaction((): HlRollResult => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      const { paid } = this.planInstall(characterId, item, side, host, injuries);
      const nowIso = new Date(this.now()).toISOString();
      this.db.getDatabase()
        .prepare('DELETE FROM cyberware_hl_pending WHERE character_id = ? AND expires_at <= ?')
        .run(characterId, nowIso);
      this.deckForArm(characterId, inventoryId);
      if (paid) return { needs_choice: false, average: 0 };
      const { parsed, key } = this.resolveHumanityLoss(item, makeHumanityLossLookup(this.gameDataService.getCyberware()));
      if (!parsed.dice) return { needs_choice: false, average: parsed.average };

      const pending = this.pendingHl(characterId, key);
      if (pending && sameHlDice(parseHumanityLoss(pending.expr)?.dice ?? null, parsed.dice)) {
        return { needs_choice: true, expr: parsed.expr, average: parsed.average, dice: pendingDice(pending.dice), total: pending.total, expires_at: pending.expires_at };
      }

      const roll = rollHumanityLoss(parsed.dice, this.rng);
      const expiresAt = new Date(this.now() + HL_PENDING_TTL_MS).toISOString();
      this.db.getDatabase().prepare(`
        INSERT OR REPLACE INTO cyberware_hl_pending (character_id, item_key, inventory_id, expr, dice, total, average, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(characterId, key, inventoryId, parsed.expr, JSON.stringify(roll.dice), roll.total, parsed.average, nowIso, expiresAt);
      return { needs_choice: true, expr: parsed.expr, average: parsed.average, dice: roll.dice, total: roll.total, expires_at: expiresAt };
    })();
  }

  /** The Humanity Loss of this install: nothing for a piece paid before, the fixed value, else the pending roll (used up here). */
  private takeHumanityLoss(characterId: string, item: InventoryItem, paid: boolean, hlLookup: HlLookup): Omit<HlInstallRecord, 'at'> {
    if (paid) return { expr: '0', choice: 'fixed', dice: [], rolled: null, total: 0 };
    const { parsed, key } = this.resolveHumanityLoss(item, hlLookup);
    if (!parsed.dice) return { expr: parsed.expr, choice: 'fixed', dice: [], rolled: null, total: parsed.average };
    const pending = this.pendingHl(characterId, key);
    if (!pending) throw new ValidationError('Roll Humanity Loss first');
    if (pending.expires_at <= new Date(this.now()).toISOString()) throw new ValidationError('Humanity Loss roll expired, roll again');
    if (!sameHlDice(parseHumanityLoss(pending.expr)?.dice ?? null, parsed.dice)) throw new ValidationError('Humanity Loss changed, roll again');
    this.db.getDatabase()
      .prepare('DELETE FROM cyberware_hl_pending WHERE character_id = ? AND item_key = ?')
      .run(characterId, key);
    return { expr: parsed.expr, choice: 'roll', dice: pendingDice(pending.dice), rolled: pending.total, total: pending.total };
  }

  /** The character's own TECH from the sheet, without terms: what a library character operates with. */
  private ownSurgeon(characterId: string): OwnSurgeon {
    const tech = ownValue(asObject(this.readCharacterRecord(characterId).data.stats), 'TECH');
    if (typeof tech !== 'number' || !Number.isInteger(tech) || tech < 1 || tech > 20) throw new ConflictError(ACTION_STAT_ERRORS.TECH_MISSING);
    return () => ({ tech, terms: [] });
  }

  /** The Medtech's TECH + Surgery + 1d10 against `dv`, as a function: what can refuse it (no TECH on the sheet) is read now. */
  private surgeryCheck(characterId: string, order: SurgeryOrder, dv: number, own?: OwnSurgeon): () => NonNullable<SurgeryResult['check']> {
    const level = order.skill_level!;
    const { tech, terms } = order.method === 'self' ? (own ?? this.ownSurgeon(characterId))(level) : { tech: order.tech!, terms: [] };
    return () => ({ ...resolveSkillRoll(tech, level, [...terms], dv, this.rng), stat_name: 'TECH' as const, dv });
  }

  /** Runs `act` and undoes it, so that whatever it refuses is thrown before a die is rolled. */
  private rehearse(act: () => void): void {
    const undo = new Error('undo');
    try {
      this.db.getDatabase().transaction(() => { act(); throw undo; })();
    } catch (err) {
      if (err !== undo) throw err;
    }
  }

  /** Where a piece is installed and what that costs or asks for (#558); refused when the catalog does not say. */
  private installVenue(item: InventoryItem): { venue: InstallVenue; row: InstallServiceRow } {
    const hit = this.gameDataService.getItemByKey(item.item_key);
    const venue = venueOf(hit?.catalogCategory === 'cyberware' ? hit.item : null, item.item_data);
    if (!venue) throw new ConflictError(SURGERY_ERRORS.NO_VENUE);
    const row = installRow(this.gameDataService.getMedicalServices(), venue);
    if (!row) throw new ConflictError(SURGERY_ERRORS.NO_TABLE);
    return { venue, row };
  }

  /**
   * Installs one owned cyberware row. #558 (Core PDF p.111, p.227): what was bought and never installed is in its price; everything
   * else needs `order`: a hospital takes the fee of the venue, a Medtech rolls TECH + Surgery against its DV, and a failure
   * destroys the piece, which stays out of the body and costs no Humanity (`installed` null). `own`: the character's TECH and terms
   * in a campaign. Every refusal is thrown before the money and the die. One synchronous transaction; no await may be added inside.
   */
  installCyberware(characterId: string, inventoryId: string, side?: Side, host?: string, injuries?: unknown, order?: SurgeryOrder, own?: OwnSurgeon): {
    installed: InventoryItem | null; humanity: HlInstallSummary | null; surgery: SurgeryResult | null; campaignId: string | null;
  } {
    return this.db.getDatabase().transaction(() => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      const need = installNeed(this.cyberwareStates(characterId), inventoryId, item.item_data, cachedCyberwareLookup(this.gameDataService.getCyberware()));
      const putIn = () => this.putIn(characterId, inventoryId, side, host, injuries);
      if (need !== 'surgery') {
        if (order) throw new ValidationError(SURGERY_ERRORS.NOT_NEEDED);
        return { ...putIn(), surgery: null };
      }
      this.planInstall(characterId, item, side, host, injuries); // the placement is refused before anybody asks for a surgeon
      if (!order) throw new ValidationError(SURGERY_ERRORS.CHOOSE);
      const { venue, row } = this.installVenue(item);
      const { data, campaignId } = this.readCharacterRecord(characterId);
      const problem = installOrderProblem(order, venue, data);
      if (problem) throw new ValidationError(problem);

      if (order.method === 'hospital') {
        if (this.getBalanceForUpdate(characterId) < row.cost) throw new ValidationError(SURGERY_ERRORS.FUNDS);
        const done = putIn();
        const balance = this.adjustBalance(characterId, -row.cost, `Installation (${InventoryService.weaponName(item.item_name)})`);
        return { ...done, surgery: { method: order.method, price: row.cost, balance, check: null, success: true } };
      }
      const roll = this.surgeryCheck(characterId, order, row.dv, own);
      this.rehearse(putIn);
      this.rehearse(() => this.markCyberwareDestroyed(characterId, inventoryId));
      const check = roll();
      const surgery: SurgeryResult = { method: order.method, price: 0, balance: this.getBalanceForUpdate(characterId), check, success: check.success === true };
      if (surgery.success) return { ...putIn(), surgery };
      this.markCyberwareDestroyed(characterId, inventoryId);
      return { installed: null, humanity: null, surgery, campaignId };
    })();
  }

  /**
   * #558: takes one piece of cyberware out of a corpse (Core PDF p.227). A chip and a Cyberarm on a Quick Change Mount come off with
   * an Action (`order` absent) and whole, the arm with its mount; everything else takes a Medtech, whose failure destroys it. It is
   * stored like any other item from the GM. Every refusal is thrown here; the returned function rolls and adds the rows.
   */
  prepareHarvest(characterId: string, piece: HarvestPiece, order: SurgeryOrder | undefined, own?: OwnSurgeon): () => { name: string; success: boolean; check: SurgeryResult['check'] } {
    const lineOf = (name: string): { line: ItemLine; item: unknown } => {
      const hit = this.gameDataService.getItemByKey(`cyberware:${name}`);
      if (hit?.catalogCategory !== 'cyberware') throw new ConflictError(HARVEST_ERRORS.UNKNOWN);
      // The key comes from the row found, never from the GM's spelling
      return { line: catalogLine(`cyberware:${String(hit.item.name).toLowerCase()}`, hit, 1, undefined, true), item: hit.item };
    };
    const { line, item } = lineOf(piece.name);
    const lookup = cachedCyberwareLookup(this.gameDataService.getCyberware());
    const free = comesOffFree(piece, lookup);
    if (free && order) throw new ValidationError(HARVEST_ERRORS.NOT_NEEDED);
    if (!free && !order) throw new ValidationError(HARVEST_ERRORS.SURGEON);
    const lines = isQuickArm(piece, lookup) ? [line, lineOf('Quick Change Mount').line] : [line];
    const broken: ItemLine = { ...line, itemJson: JSON.stringify({ ...parseCyberwareData(line.itemJson), [CYBERWARE_DESTROYED_KEY]: true }) };
    let roll: (() => NonNullable<SurgeryResult['check']>) | null = null;
    if (order) {
      const venue = venueOf(item, null);
      if (!venue) throw new ConflictError(SURGERY_ERRORS.NO_VENUE);
      const row = installRow(this.gameDataService.getMedicalServices(), venue);
      if (!row) throw new ConflictError(SURGERY_ERRORS.NO_TABLE);
      const problem = surgeonProblem(order, this.readCharacterRecord(characterId).data);
      if (problem) throw new ValidationError(problem);
      assertItemDataCap(broken.itemJson);
      roll = this.surgeryCheck(characterId, order, row.dv, own);
    }
    return () => this.db.getDatabase().transaction(() => {
      const check = roll?.() ?? null;
      const success = check === null || check.success === true;
      this.receive(characterId, success ? lines : [broken], 'Harvested cyberware');
      return { name: line.name, success, check };
    })();
  }

  /**
   * Install one owned cyberware row (on `side` when it needs one) and apply its Humanity Loss: rolled after creation
   * (Core PDF p.112; the server holds the roll, #292), nothing for a piece paid before (#546). Validation, pending-roll
   * consumption, the HL record, the install and the Humanity write happen in one synchronous transaction; no await may
   * be added inside (that is what rules out a validate-then-write race). Every rejection is a plain throw, so nothing is
   * written and a pending roll is kept. `campaignId` is for the route's mirror only.
   * #477: the character (EMP, STATs) is read before the install rules, so a character without a valid EMP gets that
   * error first; `host` picks the foundation for an item with more than one possible host.
   * #315: `injuries` are the character's Critical Injuries (`CombatService.injuriesOf`, read by the route).
   */
  private putIn(characterId: string, inventoryId: string, side?: Side, host?: string, injuries?: unknown): {
    installed: InventoryItem; humanity: HlInstallSummary; campaignId: string | null;
  } {
    return this.db.getDatabase().transaction(() => this.withVitals(characterId, () => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      const character = this.readCharacterHumanity(characterId);
      const { check, link, paid, states } = this.planInstall(characterId, item, side, host, injuries);
      const armDeck = this.deckForArm(characterId, inventoryId);
      const hlLookup = makeHumanityLossLookup(this.gameDataService.getCyberware());
      const record = this.takeHumanityLoss(characterId, item, paid, hlLookup);

      const { [LOOSE_ARM_KEY]: _link, [WORN_IN_KEY]: _host, ...itemData } = parseCyberwareData(item.item_data); // #609: a link to an item that is gone
      // #477 (R-S5): the host is stored only for a cyberlimb or multi-host placement (`<host>:<side>`, or the bare
      // host when unsided); otherwise a stale `installed_in` is dropped so it never steers placement.
      if (check.host !== undefined) itemData.installed_in = check.side !== null ? `${check.host}:${check.side}` : check.host;
      else delete itemData.installed_in;
      itemData[HL_PAID_KEY] = true;
      // A piece paid before keeps the record of what it took then.
      if (!paid) itemData.hl_install = { ...record, at: new Date(this.now()).toISOString() } satisfies HlInstallRecord;
      const itemJson = JSON.stringify(itemData);
      if (!paid) assertItemDataCap(itemJson); // what was installed before fits again

      const maxBefore = this.characterMaxHumanity(characterId, character.baseEmp, hlLookup);
      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET equipped = 1, slot = ?, item_data = ? WHERE id = ? AND character_id = ?')
        .run(check.side, itemJson, inventoryId, characterId);
      if (link) {
        this.attachPieces(characterId, link);
        const misplaced = (list: typeof states) => list.filter((s) => s.inactiveReason === 'invalid_placement').map((s) => s.id);
        const before = new Set(misplaced(states));
        if (misplaced(this.cyberwareStates(characterId)).some((id) => !before.has(id))) throw new ValidationError(LOOSE_ARM_ERRORS.IN_THE_WAY);
      }
      if (armDeck && check.side !== null) this.buildInDeck(characterId, armDeck, { in_cyberarm: check.side });
      const maxAfter = this.characterMaxHumanity(characterId, character.baseEmp, hlLookup);
      const before = character.humanity;
      // #294: an install that costs Humanity never leaves it above the new maximum (min(humanity - HL, max)), nor does
      // putting back a piece paid before (#546); a 0-HL install (medical-grade, fashionware) leaves Humanity alone.
      const lowered = before - record.total;
      const after = Math.max(HUMANITY_MIN, record.total > 0 || paid ? Math.min(lowered, maxAfter) : lowered);
      this.writeCharacterRecord(characterId, withHumanity(character.data, after));

      return {
        installed: { ...item, item_data: itemJson, equipped: 1 as const, slot: check.side },
        humanity: {
          choice: record.choice, expr: record.expr, dice: record.dice, rolled: record.rolled, total: record.total,
          humanity_before: before, humanity_after: after,
          emp_before: loweredEmp(character.baseEmp, before), emp_after: loweredEmp(character.baseEmp, after),
          max_before: maxBefore, max_after: maxAfter, tier_after: cyberpsychosisTier(after),
        },
        campaignId: character.campaignId,
      };
    }))();
  }

  /**
   * Therapy (#556, Core PDF p.230-231). Every refusal is thrown here; the returned function pays, lets a Medtech roll, and gives
   * back Humanity or ends the addiction. A failed check keeps the money: the materials are gone. Synchronous: call it in the
   * same tick; `week` is what happens between paying and the roll (`CombatService.therapy`).
   */
  prepareTherapy(characterId: string, order: TherapyOrder): (week?: () => void) => TherapyResult {
    const row = therapyRow(this.gameDataService.getMedicalServices(), order.kind);
    if (!row) throw new ConflictError(THERAPY_ERRORS.NO_TABLE);
    const problem = therapyOrderProblem(order);
    if (problem) throw new ValidationError(problem);
    const { data } = this.readCharacterRecord(characterId);
    const key = dedupNameKey(order.addiction ?? '');
    const addiction = order.kind === 'addiction' ? readAddictions(data).find((a) => dedupNameKey(a) === key) : undefined;
    if (order.kind === 'addiction' && addiction === undefined) throw new ValidationError(THERAPY_ERRORS.ADDICTION);
    const humanityNow = () => {
      const character = this.readCharacterHumanity(characterId);
      return { character, max: this.characterMaxHumanity(characterId, character.baseEmp, makeHumanityLossLookup(this.gameDataService.getCyberware())) };
    };
    if (addiction === undefined) {
      const { character, max } = humanityNow();
      if (character.humanity >= max) throw new ValidationError(THERAPY_ERRORS.MAXIMUM);
    }
    const price = therapyPrice(row, order.by);
    if (this.getBalanceForUpdate(characterId) < price) throw new ValidationError(THERAPY_ERRORS.FUNDS);

    return (week) => this.db.getDatabase().transaction((): TherapyResult => {
      this.adjustBalance(characterId, -price, `Therapy (${THERAPY_LABELS[order.kind]})`);
      week?.();
      const balance = this.getBalanceForUpdate(characterId);
      const check = order.by === 'clinic' ? null : { ...resolveSkillRoll(order.tech!, order.skill_level!, [], row.dv, this.rng), stat_name: 'TECH' as const, dv: row.dv };
      const success = check === null || check.success === true;
      const result: TherapyResult = { kind: order.kind, by: order.by, price, balance, check, success, hours: 0 };
      if (!success) return result;
      if (addiction !== undefined) {
        const { data: now } = this.readCharacterRecord(characterId);
        const left = readAddictions(now).filter((a) => dedupNameKey(a) !== key);
        const { addictions: _old, ...rest } = now;
        this.writeCharacterRecord(characterId, { ...rest, ...(left.length > 0 ? { addictions: left } : {}), addiction_recovery: addRecovery(now.addiction_recovery, addiction) });
        return { ...result, addiction };
      }
      const { character, max } = humanityNow();
      const roll = rollHumanityLoss({ count: therapyDice(row), sides: 6, divisor: 1 }, this.rng);
      const { after, restored } = therapyResult(character.humanity, max, roll.total);
      this.writeCharacterRecord(characterId, withHumanity(character.data, after));
      return { ...result, humanity: { dice: roll.dice, rolled: roll.total, restored, before: character.humanity, after, max } };
    })();
  }

  /** 400 for a sheet that cannot lose Humanity, before anything else happens (#612). */
  assertHumanity(characterId: string): void {
    this.readCharacterHumanity(characterId);
  }

  /** What was lost for a time comes back (#612, Core PDF p.228), up to the maximum of now. False: the sheet has no Humanity the app can read. Inside the caller's transaction. */
  giveHumanityBack(characterId: string, lost: number): boolean {
    let character: CharacterHumanity;
    try { character = this.readCharacterHumanity(characterId); } catch (error) {
      if (error instanceof ValidationError) return false; // must not keep the hours from passing
      throw error;
    }
    const max = this.characterMaxHumanity(characterId, character.baseEmp, makeHumanityLossLookup(this.gameDataService.getCyberware()));
    const after = Math.max(character.humanity, Math.min(max, character.humanity + lost));
    this.writeCharacterRecord(characterId, withHumanity(character.data, after));
    return true;
  }

  /** An event or a surgery takes Humanity (#557, Core PDF p.227, p.232). Inside the caller's transaction. */
  loseHumanity(characterId: string, dice: HlDice): HumanityLoss {
    const character = this.readCharacterHumanity(characterId);
    const roll = rollHumanityLoss(dice, this.rng);
    const after = Math.max(HUMANITY_MIN, character.humanity - roll.total);
    const stored = withHumanity(character.data, after);
    this.writeCharacterRecord(characterId, stored);
    return { dice: roll.dice, rolled: roll.total, before: character.humanity, after, gm_controlled: isGmControlled(stored) };
  }

  /**
   * Bodysculpting (#557, Core PDF p.227-228), shaped like `prepareTherapy`: every refusal is thrown here; the returned function
   * pays, lets a Medtech roll and takes the Humanity of an exotic one. A failed check keeps the money and changes nothing else.
   */
  prepareBodysculpt(characterId: string, order: SculptOrder): () => SculptResult {
    const row = sculptRow(this.gameDataService.getMedicalServices(), order.type);
    const dice = row && order.type === 'exotic' ? parseHumanityLoss(row.humanity_loss)?.dice ?? null : null;
    if (!row || (order.type === 'exotic' && !dice)) throw new ConflictError(SCULPT_ERRORS.NO_TABLE);
    const problem = sculptOrderProblem(order);
    if (problem) throw new ValidationError(problem);
    this.readCharacterHumanity(characterId); // a sheet that cannot lose Humanity is refused before anything is paid
    const price = sculptPrice(row, order.by);
    if (this.getBalanceForUpdate(characterId) < price) throw new ValidationError(SCULPT_ERRORS.FUNDS);

    return () => this.db.getDatabase().transaction((): SculptResult => {
      const balance = this.adjustBalance(characterId, -price, SCULPT_LABELS[order.type]);
      const check = order.by === 'bought' ? null : { ...resolveSkillRoll(order.tech!, order.skill_level!, [], row.dv, this.rng), stat_name: 'TECH' as const, dv: row.dv };
      const success = check === null || check.success === true;
      return {
        type: order.type, by: order.by, price, balance, check, success, hours: 0, change: cleanChange(order.change),
        ...(success && dice && !order.therapeutic ? { humanity: this.loseHumanity(characterId, dice) } : {}),
      };
    })();
  }

  /** #557: at extreme cyberpsychosis the GM plays the character of a campaign (Core PDF p.233); never one of the library. */
  isGmControlled(characterId: string | null): boolean {
    if (characterId === null) return false;
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ? AND campaign_id IS NOT NULL').get(characterId) as { data: string } | undefined;
    return isGmControlled(row?.data);
  }

  // ── Street drugs (#611, Core PDF p.353, p.358) ──────────────────────────────

  /** A gear row as the dose it is, by its live catalog text; null: no drug the app can give. */
  private doseOf(row: InventoryItem): (StreetDrug & { name: string }) | null {
    const drug = row.item_category === 'gear' ? readStreetDrug(this.gameDataService.gearText(row.item_key)) : null;
    const name = drug ? drugName(this.gameDataService.getItemByKey(row.item_key)?.item.name) : '';
    return drug && name !== '' ? { ...drug, name } : null;
  }

  private isAirhypoRow(row: InventoryItem): boolean {
    return row.item_category === 'gear' && isAirhypo(this.gameDataService.gearText(row.item_key));
  }

  /** The doses at hand. */
  drugDoses(characterId: string): DrugDose[] {
    return this.getInventory(characterId).flatMap((row): DrugDose[] => {
      const dose = this.doseOf(row);
      return dose && !outOfHand(row.item_data).dropped ? [{ inventory_id: row.id, quantity: row.quantity, ...dose }] : [];
    }).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 50);
  }

  /** The Airhypo the character gives a dose with: one that works, or the first one with the reason why it does not; null: they own none. */
  airhypoOf(characterId: string, injuries: WeaponHold['injuries']): AirhypoView | null {
    const all = this.getInventory(characterId).filter((row) => this.isAirhypoRow(row));
    const works = all.find((row) => !isShorted(row) && !outOfHand(row.item_data).dropped);
    if (!works) return all.length > 0 ? { inventory_id: all[0].id, problem: DRUG_ERRORS.AIRHYPO_OUT } : null;
    return { inventory_id: works.id, ...(this.freeHands(characterId, injuries) < 1 ? { problem: CLOSE_ERRORS.HANDS } : {}) };
  }

  /** The row of an attack when it is an Airhypo: it works and a hand is free for it, else a 409. Null: another item. */
  airhypoRow(characterId: string, inventoryId: string, injuries: WeaponHold['injuries']): InventoryItem | null {
    const row = this.getInventory(characterId).find((r) => r.id === inventoryId);
    if (!row || !this.isAirhypoRow(row)) return null;
    this.assertNotTaken(characterId, row.item_data);
    if (isShorted(row) || outOfHand(row.item_data).dropped) throw new ConflictError(DRUG_ERRORS.AIRHYPO_OUT);
    if (this.freeHands(characterId, injuries) < 1) throw new ConflictError(CLOSE_ERRORS.HANDS);
    return row;
  }

  /** One of the character's doses; a foreign or unknown row is a 404, what the app cannot give a 409. */
  drugDose(characterId: string, itemId: string): StreetDrug & { name: string } {
    const row = this.ownRow(characterId, itemId);
    const dose = this.doseOf(row);
    if (!dose) throw new ConflictError(DRUG_ERRORS.UNREADABLE);
    this.assertNotTaken(characterId, row.item_data);
    if (outOfHand(row.item_data).dropped) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
    return dose;
  }

  /** A drug of the catalog by its name, for a dose that is not the character's own. */
  catalogDrug(name: string): (StreetDrug & { name: string }) | null {
    for (const item of this.gameDataService.getAll().gear as { name: string; description?: unknown }[]) {
      if (dedupNameKey(drugName(item.name)) !== dedupNameKey(drugName(name))) continue;
      const [drug, shown] = [readStreetDrug(ownValue(item, 'description')), drugName(item.name)];
      if (drug && shown !== '') return { ...drug, name: shown };
    }
    return null;
  }

  /** One dose is used up. Inside the caller's transaction. */
  useDose(characterId: string, itemId: string): void {
    const db = this.db.getDatabase();
    const left = db.prepare('UPDATE character_inventory SET quantity = quantity - 1 WHERE id = ? AND character_id = ? AND quantity > 1').run(itemId, characterId).changes;
    if (left === 1) return;
    if (db.prepare('DELETE FROM character_inventory WHERE id = ? AND character_id = ?').run(itemId, characterId).changes !== 1) throw new NotFoundError('Inventory item');
  }

  /** A Secondary Effect that was not resisted: an addiction on the sheet until therapy (#556). Inside the caller's transaction. */
  addAddiction(characterId: string, drug: string): NonNullable<DrugOver['addicted']> {
    const { data } = this.readCharacterRecord(characterId);
    const { addicted, list } = withAddiction(readAddictions(data), drug, SHEET_LIMITS.addictions);
    if (addicted === 'new') this.writeCharacterRecord(characterId, { ...data, addictions: list });
    return addicted;
  }

  /** Hours pass on the year after an addiction therapy (#556); true when the list changed. */
  passRecovery(characterId: string, hours: number): boolean {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
    const data = parseJsonObject(row?.data);
    if (data?.addiction_recovery === undefined) return false; // nothing to count, also in an unreadable record
    const left = recoveryAfterHours(data.addiction_recovery, hours);
    const { addiction_recovery: _old, ...rest } = data;
    this.writeCharacterRecord(characterId, { ...rest, ...(left.length > 0 ? { addiction_recovery: left } : {}) });
    return true;
  }

  /**
   * Uninstall one cyberware row and every option that depends on it, in one synchronous transaction
   * (no await inside). Every row keeps that its Humanity Loss was paid. #546: a Cyberarm with an intact Quick Change
   * Mount comes off whole, and uninstalling one that is off takes it apart.
   */
  uninstallCyberware(characterId: string, inventoryId: string): { uninstalled: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => this.withVitals(characterId, () => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      if (item.equipped !== 1) {
        if (this.looseArmOf(characterId, item)?.arm === inventoryId) this.takeApart(characterId, inventoryId);
        return { uninstalled: [] };
      }
      const states = this.cyberwareStates(characterId);
      const block = uninstallBlock(states, inventoryId); // #554
      if (block) throw new ValidationError(block);
      const arm = states.find((s) => s.id === inventoryId); // #609: nothing is left for the glove to be on
      if (arm && arm.side !== null && limbKindOf(arm.name) === 'arm' && this.getInventory(characterId).some((r) => gloveSide(r) === arm.side)) throw new ConflictError(WORN_ERRORS.GLOVE_ON);
      const ids = uninstallCascade(states, inventoryId);
      const side = states.find((s) => s.id === inventoryId)?.side ?? null;
      const link: LooseArm | null = side !== null && comesOffWhole(states, inventoryId) ? { arm: inventoryId, side } : null;
      const together = new Set(link ? wholeArm(states, inventoryId) : []);
      if (link && armDeckSides(states, [...together]).length > 0) {
        const deck = this.getInventory(characterId).find((r) => r.item_category === 'programs' && deckSide(r) === link.side);
        const { in_cyberarm: _side, ...data } = (deck && parseJsonObject(deck.item_data)) ?? {};
        if (deck) this.setItemData(characterId, deck.id, JSON.stringify({ ...data, [LOOSE_ARM_KEY]: link }));
      }
      this.breakArmDecks(characterId, armDeckSides(states, ids.filter((id) => !together.has(id))));
      const takeOut = this.db.getDatabase()
        .prepare('UPDATE character_inventory SET equipped = 0, slot = NULL, item_data = ? WHERE character_id = ? AND id = ?');
      for (const id of ids) {
        const json = this.ownedCyberwareRow(characterId, id).item_data;
        const data = parseJsonObject(json);
        if (data) delete data[COATED_KEY]; // #552: surgery takes longer than the poison lasts
        takeOut.run(data ? withLooseArm(JSON.stringify({ ...data, [HL_PAID_KEY]: true }), together.has(id) ? link : null) : json, characterId, id);
      }
      const select = this.db.getDatabase()
        .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?');
      return { uninstalled: ids.map(id => select.get(id, characterId) as InventoryItem) };
    }))();
  }

  // ── Cyberware condition (#293) ─────────────────────────────────────────────

  /**
   * Mark one owned cyberware row destroyed (`item_data.destroyed = true`); install columns untouched. Idempotent. A row
   * that could later be replaced with medical-grade is refused up front when that JSON would exceed the cap (S2). One
   * synchronous transaction; no await may be added inside.
   */
  markCyberwareDestroyed(characterId: string, inventoryId: string): { item: InventoryItem; changed: boolean } {
    return this.db.getDatabase().transaction(() => this.withVitals(characterId, () => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      const data = parseCyberwareData(item.item_data);
      if (readCyberwareCondition(data).destroyed) return { item, changed: false };
      const { [SHORTED_KEY]: _shorted, ...kept } = data; // #555: it does not come back by itself any more
      const itemJson = JSON.stringify({ ...kept, [CYBERWARE_DESTROYED_KEY]: true });
      // #495: a check made for lesser damage does not repair this; the hours of a failed one are still owed
      const stored = readRepairJob(data)?.failed ? itemJson : withoutRepair(itemJson)!;
      assertItemDataCap(itemJson);
      const state = this.cyberwareStates(characterId).find(s => s.id === inventoryId);
      if (state && state.rules.foundational === true && isMedicalGradeFoundation(state.name)) {
        assertItemDataCap(medicalGradeItemJson(data, new Date(this.now()).toISOString()));
      }
      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET item_data = ? WHERE id = ? AND character_id = ?')
        .run(stored, inventoryId, characterId);
      return { item: { ...item, item_data: stored }, changed: true };
    }))();
  }

  // ── Shorted out by an EMP (#555, Core PDF p.345, p.348) ───────────────────

  /**
   * Puts one piece out of order for a minute, or ends that (`shorted` null: never refused). Its Death Save and shield follow
   * through `withVitals`; the caller mirrors them. One synchronous transaction; no await may be added inside.
   */
  setShorted(characterId: string, inventoryId: string, shorted: Shorted | null): { item: InventoryItem } {
    return this.db.getDatabase().transaction(() => this.withVitals(characterId, () => {
      const item = this.ownRow(characterId, inventoryId);
      const { [SHORTED_KEY]: _was, ...data } = parseCyberwareData(item.item_data);
      if (!isShorted(item) && !this.canBeShorted(item)) throw new ValidationError(SHORTED_ERRORS.NOT_ELECTRONIC);
      if (shorted && isShorted(item)) throw new ConflictError(SHORTED_ERRORS.ALREADY);
      if (shorted && item.item_category !== 'cyberware') {
        // #601: carried electronics; which of it is electronic is the table's word
        if (item.item_category === 'programs' && this.isHardened(characterId, item.id)) throw new ValidationError(SHORTED_ERRORS.HARDENED);
        if (item.item_category === 'programs' && this.inShieldedArm(characterId, item)) throw new ValidationError(SHORTED_ERRORS.SHIELDED);
        assertItemDataCap(JSON.stringify({ ...data, [SHORTED_KEY]: LONGEST_OUTAGE(inventoryId) }));
        if (this.shieldedHost(characterId, item.id)) throw new ValidationError(SHORTED_ERRORS.SHIELDED);
        this.splitStack(characterId, item, this.wornHostOf(item) || this.isFrame(item) ? 0 : item.equipped); // what is worn once: the rest is not on
        item.quantity = 1;
      } else if (shorted) {
        const state = this.cyberwareStates(characterId).find((s) => s.id === inventoryId);
        if (!state || !isFitted(state) || state.inactiveReason === 'invalid_placement') throw new ValidationError(SHORTED_ERRORS.NOT_INSTALLED);
        if (state.destroyed) throw new ValidationError(SHORTED_ERRORS.DESTROYED);
        if (state.medicalGrade) throw new ValidationError(SHORTED_ERRORS.MEDICAL_GRADE);
        if (state.shielded) throw new ValidationError(SHORTED_ERRORS.SHIELDED);
        // Room for the Round it gets later, too
        assertItemDataCap(JSON.stringify({ ...data, [SHORTED_KEY]: LONGEST_OUTAGE(inventoryId) }));
      }
      const itemJson = JSON.stringify(shorted ? { ...data, [SHORTED_KEY]: shorted } : data);
      this.setItemData(characterId, inventoryId, itemJson);
      return { item: { ...item, item_data: itemJson } };
    }))();
  }

  /** #601: what an EMP can reach at all. */
  private canBeShorted(row: InventoryItem): boolean {
    return ['cyberware', 'gear', 'weapon', 'weapons'].includes(row.item_category) || (row.item_category === 'programs' && this.isDeckRow(row));
  }

  /** #601 (Core PDF p.350): the deck has a piece of hardware that keeps an EMP from it. */
  private isHardened(characterId: string, deckId: string): boolean {
    const programOf = catalogProgramOf(this.gameDataService);
    return installedOn(this.getInventory(characterId), deckId).some(({ row, job }) => job?.kind !== 'install' && readHardware(programOf(row)).hardened === true);
  }

  /** #559, #601: an implant's shield covers the whole Cyberarm, the deck in it too (Core PDF p.367), and a glove likewise. */
  private inShieldedArm(characterId: string, deck: InventoryItem): boolean {
    const side = deckSide(deck);
    const place = deckPlace(deck, this.getInventory(characterId));
    if (place) return this.shieldedHost(characterId, place.host.id); // #865
    return side !== null && this.cyberwareStates(characterId).some((s) => s.installed && s.side === side && s.shielded && limbKindOf(s.name) === 'arm');
  }

  /** #609: a glove with a shielding in it (Core PDF p.348, p.367). */
  private shieldedHost(characterId: string, hostId: string): boolean {
    return this.cyberwareStates(characterId).some((s) => s.wornIn === hostId && s.shielded);
  }

  /** #601: the piece the GM named: one in the body first, then a carried one; always one that still works. */
  findShortable(characterId: string, name: string, side?: Side): string {
    const wanted = dedupNameKey(name);
    const body = this.cyberwareStates(characterId).filter((s) => isFitted(s) && !s.shorted && !s.destroyed && !s.shielded && !s.medicalGrade && s.inactiveReason !== 'invalid_placement'
      && dedupNameKey(s.name) === wanted && (side === undefined || s.side === side));
    if (new Set(body.map((s) => s.side)).size > 1) throw new ConflictError(SHORTED_ERRORS.WHICH);
    const id = body[0]?.id ?? (side !== undefined ? undefined : this.getInventory(characterId).find((r) => r.item_category !== 'cyberware' && dedupNameKey(r.item_name) === wanted
      && this.canBeShorted(r) && !isShorted(r) && !this.shieldedHost(characterId, r.id) && !(r.item_category === 'programs' && (this.isHardened(characterId, r.id) || this.inShieldedArm(characterId, r))))?.id);
    if (id === undefined) throw new ConflictError(SHORTED_ERRORS.UNKNOWN);
    return id;
  }

  /** #601: the natural sides whose Cyberleg is out of order: it hangs there like a dismembered one (Core PDF p.346). */
  deadLegs(characterId: string): Side[] {
    return this.cyberwareStates(characterId).flatMap((s) => (s.installed && s.side !== null && isNaturalSide(s.side) && limbKindOf(s.name) === 'leg' && (s.destroyed || s.shorted) ? [s.side] : []));
  }

  /** Every piece that is out, also one that was taken out of the body meanwhile. */
  private shortedRows(characterId: string): { row: InventoryItem; shorted: Shorted }[] {
    return this.getInventory(characterId).flatMap((row) => {
      const shorted = readShorted(parseJsonObject(row.item_data));
      return shorted ? [{ row, shorted }] : [];
    });
  }

  getShorted(characterId: string): ShortedView[] {
    const rows = this.shortedRows(characterId);
    if (rows.length === 0) return [];
    // #559: a stored outage of a shielded limb is ignored; it still ends with the others
    const shielded = new Set(this.cyberwareStates(characterId).filter((s) => s.shielded).map((s) => s.id));
    return rows.filter(({ row }) => !shielded.has(row.id)).slice(0, SHORTED_LIST_MAX).map(({ row, shorted: { until } }) => ({
      id: row.id, name: row.item_name, ...(until?.round === undefined ? {} : { last_round: until.round - 1 }),
    }));
  }

  /** After a change of the fight, or with `over` once time has passed: outages get their Rounds or end. True when one did. */
  settleShorted(characterId: string, fight: Fight, over = false): boolean {
    const moved = this.shortedRows(characterId).flatMap(({ row, shorted }) => {
      const next = over ? null : settledShorted(shorted, fight);
      return next === shorted ? [] : [{ row, next }];
    });
    if (moved.length === 0) return false;
    this.db.getDatabase().transaction(() => this.withVitals(characterId, () => {
      for (const { row, next } of moved) {
        const { [SHORTED_KEY]: _was, ...data } = parseCyberwareData(row.item_data);
        this.setItemData(characterId, row.id, JSON.stringify(next ? { ...data, [SHORTED_KEY]: next } : data));
      }
    }))();
    return true;
  }

  /**
   * Replace an installed, destroyed Cybereye/Cyberaudio Suite/Cyberarm/Cyberleg with medical-grade (Core p.893, 50eb p.925): the same row
   * becomes medical-grade (0 option slots, fixed 0 HL, side kept), its options go back to inventory, 50eb is charged
   * as an adjustment. No Humanity read or write. Read, validation, item_data, cascade, money and transaction record in
   * one synchronous transaction; no await may be added inside. Cascade ids are bound placeholders.
   */
  replaceWithMedicalGrade(characterId: string, inventoryId: string): { item: InventoryItem; uninstalled: InventoryItem[]; cost: number; balance: number } {
    return this.db.getDatabase().transaction(() => this.withVitals(characterId, () => {
      const item = this.ownedCyberwareRow(characterId, inventoryId);
      const data = parseCyberwareData(item.item_data);
      if (!readCyberwareCondition(data).destroyed) throw new ValidationError('Only destroyed cyberware can be replaced');
      const states = this.cyberwareStates(characterId);
      const state = states.find(s => s.id === inventoryId);
      if (!state || !state.installed || state.rules.foundational !== true || !isMedicalGradeFoundation(state.name)) {
        throw new ValidationError('Only an installed Cybereye, Cyberaudio Suite, Cyberarm or Cyberleg can be replaced');
      }
      const balance = this.getBalanceForUpdate(characterId);
      if (balance < MEDICAL_GRADE_COST) throw new ValidationError('Insufficient funds');

      const ids = uninstallCascade(states, inventoryId).filter(id => id !== inventoryId);
      this.breakArmDecks(characterId, armDeckSides(states, ids));
      const nowIso = new Date(this.now()).toISOString();
      const itemJson = medicalGradeItemJson(data, nowIso);
      assertItemDataCap(itemJson);

      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET item_data = ?, purchase_price = ? WHERE id = ? AND character_id = ?')
        .run(itemJson, MEDICAL_GRADE_COST, inventoryId, characterId);
      if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(', ');
        this.db.getDatabase()
          .prepare(`UPDATE character_inventory SET equipped = 0, slot = NULL WHERE character_id = ? AND id IN (${placeholders})`)
          .run(characterId, ...ids);
        // #552: a coat ends with the surgery, as in uninstallCyberware
        for (const id of ids) {
          const data = parseJsonObject(this.ownedCyberwareRow(characterId, id).item_data);
          if (!data) continue;
          const { [COATED_KEY]: _coat, ...rest } = data;
          this.setItemData(characterId, id, { ...rest, [HL_PAID_KEY]: true }); // #558: it was in the body, so it needs a surgeon again
        }
      }
      const newBalance = balance - MEDICAL_GRADE_COST;
      this.db.getDatabase().prepare(
        'INSERT OR REPLACE INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
      ).run(characterId, newBalance, nowIso);
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, 'adjustment', ?, ?, 'Medical-grade replacement', ?, ?)
      `).run(uuidv4(), characterId, -MEDICAL_GRADE_COST, newBalance, JSON.stringify([inventoryId]), nowIso);

      const select = this.db.getDatabase()
        .prepare('SELECT * FROM character_inventory WHERE id = ? AND character_id = ?');
      return {
        item: select.get(inventoryId, characterId) as InventoryItem,
        uninstalled: ids.map(id => select.get(id, characterId) as InventoryItem),
        cost: MEDICAL_GRADE_COST,
        balance: newBalance,
      };
    }))();
  }

  /**
   * #316 (Core PDF p.110, p.226-227): the part that replaces a lost one at its Treatment. `foundation` null: a cloned part,
   * which is no item. Every refusal is thrown here, before the check is rolled; the returned function takes the 50eb of a
   * part `bought` by itself and puts the medical-grade row in place. Synchronous: call it in the same tick.
   */
  prepareReplacementPart(characterId: string, foundation: string | null, side: Side | null, bought: boolean): () => InventoryItem | null {
    if (bought && this.getBalanceForUpdate(characterId) < MEDICAL_GRADE_COST) throw new ValidationError('Insufficient funds');
    let line: ItemLine | null = null;
    const nowIso = new Date(this.now()).toISOString();
    if (foundation !== null) {
      const name = canonicalCyberwareName(foundation);
      const installed = this.cyberwareStates(characterId).filter((s) => s.installed && canonicalCyberwareName(s.name) === name);
      if (lostPartHasSide(foundation) ? installed.some((s) => s.side === side) : installed.filter((s) => s.medicalGrade).length >= 2) {
        throw new ConflictError(lostPartHasSide(foundation) ? REPLACEMENT_ERRORS.TAKEN : REPLACEMENT_ERRORS.EARS);
      }
      const key = `cyberware:${foundation.toLowerCase()}`;
      const hit = this.gameDataService.getItemByKey(key);
      if (!hit || hit.catalogCategory !== 'cyberware') throw new ConflictError(REPLACEMENT_ERRORS.NO_CATALOG);
      const base = catalogLine(key, hit, 1);
      line = { ...base, itemJson: medicalGradeItemJson(parseCyberwareData(base.itemJson), nowIso), price: bought ? MEDICAL_GRADE_COST : null };
      assertItemDataCap(line.itemJson);
    }
    return () => this.db.getDatabase().transaction(() => {
      if (bought) this.adjustBalance(characterId, -MEDICAL_GRADE_COST, line ? 'Medical-grade replacement' : 'Cloned replacement', 'purchase');
      if (!line) return null;
      const [row] = this.insertLines(characterId, [line], nowIso);
      this.db.getDatabase().prepare('UPDATE character_inventory SET equipped = 1, slot = ? WHERE id = ? AND character_id = ?').run(side, row.id, characterId);
      return { ...row, equipped: 1 as const, slot: side };
    })();
  }

  // ── Shields (#286) ─────────────────────────────────────────────────────────

  /** Every owned shield row with its parsed HP (newest first). */
  private shieldRows(characterId: string): Array<{ row: InventoryItem; hp: ShieldHp }> {
    const rows = this.db.getDatabase()
      .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND item_category = 'armor' ORDER BY acquired_at DESC, id DESC`)
      .all(characterId) as InventoryItem[];
    const result: Array<{ row: InventoryItem; hp: ShieldHp }> = [];
    for (const row of rows) {
      const hp = shieldRowHp(row);
      if (hp) result.push({ row, hp });
    }
    return result;
  }

  /** The equipped one. Prefers slot 'shield' over an older row without a slot, then the newest. */
  private equippedShield(characterId: string): { row: InventoryItem; hp: ShieldHp } | undefined {
    const worn = this.shieldRows(characterId).filter(({ row }) => row.equipped === 1);
    return worn.find(({ row }) => row.slot === 'shield') ?? worn[0];
  }

  /** #525: the shield the character could put in the way; one that is not part of an arm needs an arm to hold it, and a Grapple or a body has one already (#526). */
  shieldInHand(characterId: string, injuries: WeaponHold['injuries']): ShieldView | null {
    const shield = this.equippedShield(characterId);
    if (!shield) return null;
    const { row, hp } = shield;
    const grip = this.grip(characterId, { injuries, body: null });
    const option = this.holderOf(characterId, row);
    const state = option && this.cyberwareStates(characterId).find((s) => s.id === option.id);
    const in_hand = option ? !(state && InventoryService.inDeadArm(grip, state)) : grip.shieldless > 0;
    return { name: InventoryService.weaponName(row.item_name), current: hp.current, max: hp.max, in_hand };
  }

  isShieldRow(characterId: string, id: string): boolean {
    const row = this.getInventory(characterId).find((r) => r.id === id);
    return row !== undefined && shieldRowHp(row) !== null;
  }

  /** #525 (Core PDF p.127, p.366): whether taking this shield in hand, or dropping it, is an Action. A Popup Shield with HP left comes out and folds away without one. */
  shieldTakesAction(characterId: string, id: string, equipped: boolean): boolean {
    const row = this.getInventory(characterId).find((r) => r.id === id);
    const hp = row && shieldRowHp(row);
    if (!row || !hp || (row.equipped === 1) === equipped) return false;
    return hp.destroyed || this.holderOf(characterId, row) === undefined;
  }

  /** Owned shields with their HP, newest first. */
  getShields(characterId: string): ShieldSummary[] {
    const states = new Map(this.cyberwareStates(characterId).map((s) => [s.id, s]));
    return this.shieldRows(characterId).map(({ row, hp }) => {
      const holder = states.get(heldIn(row.item_data) ?? '');
      return {
        inventory_id: row.id, name: row.item_name, current: hp.current, max: hp.max, equipped: row.equipped === 1,
        ...(holder ? { held_in: InventoryService.weaponName(holder.name), usable: holder.working && !hp.destroyed } : {}),
        ...(row.equipped !== 1 ? outOfHand(row.item_data) : {}),
      };
    });
  }

  // ── Item repair (#495) ─────────────────────────────────────────────────────

  private static readonly DESTROYED = 'destroyed';

  // ── #540 Stasis gear (Core PDF p.353-354) ────────────────────────────────

  private gearOf(row: InventoryItem): StasisGear | null {
    if (row.item_category !== 'gear') return null;
    const hit = this.gameDataService.getItemByKey(row.item_key);
    return hit?.catalogCategory === 'gear' ? readStasisGear(ownValue(hit.item, 'description')) : null;
  }

  /** The Cryopumps and Cryotanks of a character, with what their catalog text says. */
  getStasisGear(characterId: string): { row: InventoryItem; gear: StasisGear }[] {
    return this.getInventory(characterId).flatMap((row) => {
      const gear = this.gearOf(row);
      return gear ? [{ row, gear }] : [];
    });
  }

  /** The first of its kind in the catalog, for an operator who brings their own. */
  catalogStasisGear(kind: StasisKind): { gear: StasisGear; name: string } | null {
    for (const item of this.gameDataService.getAll().gear as { name: string; description?: string; source?: string }[]) {
      if (item.source === 'template') continue;
      const gear = readStasisGear(item.description);
      if (gear?.kind === kind) return { gear, name: item.name };
    }
    return null;
  }

  /** One device of the character's; a foreign or unknown row is a 404, another item a 409. */
  stasisDevice(characterId: string, itemId: string): { row: InventoryItem; gear: StasisGear } {
    const row = this.getInventory(characterId).find((r) => r.id === itemId);
    if (!row) throw new NotFoundError('Inventory item');
    const gear = this.gearOf(row);
    if (!gear) throw new ConflictError(STASIS_ERRORS.NOT_GEAR);
    return { row, gear };
  }

  /** One device in use: split off a stack, a Cryopump with a charge less. Answers its row. Inside the caller's transaction. */
  useStasisDevice(characterId: string, row: InventoryItem, gear: StasisGear): string {
    return this.markDevice(characterId, row, gear.kind === 'pump' ? { [CHARGES_KEY]: chargesLeft(row.item_data, gear) - 1 } : {});
  }

  /** Shot to pieces, or working again on the table's word: the book has no rule for its repair. */
  setDeviceBroken(characterId: string, itemId: string, broken: boolean): void {
    this.db.getDatabase().transaction(() => {
      const row = this.getInventory(characterId).find((r) => r.id === itemId);
      if (!row) return; // it left the inventory meanwhile
      if (broken) this.markDevice(characterId, row, { [STASIS_BROKEN_KEY]: true });
      else this.setItemData(characterId, row.id, withoutKey(row.item_data, STASIS_BROKEN_KEY));
    })();
  }

  /** Charges for a Cryopump, paid at the price of its text; the new balance. */
  refuelPump(characterId: string, itemId: string, charges: number): number {
    return this.db.getDatabase().transaction(() => {
      const { row, gear } = this.stasisDevice(characterId, itemId);
      if (gear.kind !== 'pump') throw new ConflictError(STASIS_ERRORS.NOT_GEAR);
      if (isDeviceBroken(row.item_data)) throw new ConflictError(STASIS_ERRORS.BROKEN);
      const left = chargesLeft(row.item_data, gear);
      if (left + charges > gear.charges) throw new ConflictError(STASIS_ERRORS.FULL);
      const balance = this.adjustBalance(characterId, -gear.refuel_eb * charges, `Refuel: ${row.item_name}`, 'purchase');
      this.markDevice(characterId, row, { [CHARGES_KEY]: left + charges });
      return balance;
    })();
  }

  private markDevice(characterId: string, row: InventoryItem, marks: Record<string, unknown>): string {
    const stored = parseJsonObject(row.item_data) ?? {};
    const whole = JSON.stringify({ ...stored, ...marks });
    // Never a refusal, or a hit could not land: a row without room keeps the marks only, the rest is read from the catalog by its key
    const kept = Object.fromEntries([CHARGES_KEY, STASIS_BROKEN_KEY].flatMap((k) => (Object.hasOwn(stored, k) ? [[k, stored[k]]] : [])));
    const json = exceedsItemDataCap(whole) ? JSON.stringify({ ...kept, ...marks }) : whole;
    if (row.quantity <= 1) {
      this.setItemData(characterId, row.id, json);
      return row.id;
    }
    const db = this.db.getDatabase();
    db.prepare('UPDATE character_inventory SET quantity = quantity - 1 WHERE id = ? AND character_id = ?').run(row.id, characterId);
    const id = uuidv4();
    db.prepare(`INSERT INTO character_inventory
      (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 0, NULL)`)
      .run(id, characterId, row.item_key, row.item_name, row.item_category, json, row.purchase_price, row.acquired_at);
    return id;
  }

  /** What is wrong with an armor, shield or cyberware row (`damage` null: nothing); null for a row the app cannot repair. */
  private repairFacts(row: InventoryItem): { kind: Exclude<RepairKind, 'vehicle' | 'glass'>; damage: string | null } | null {
    if (row.item_category === 'cyberware') {
      const data = parseJsonObject(row.item_data) ?? {};
      if (readCyberwareCondition(data).destroyed) return { kind: 'cyberware', damage: InventoryService.DESTROYED };
      const hit = this.gameDataService.getItemByKey(row.item_key);
      return { kind: 'cyberware', damage: lostSpText(cyberwareArmorParts(data, hit?.catalogCategory === 'cyberware' ? hit.item : null)) };
    }
    if (row.item_category !== 'armor') return null;
    const hp = shieldRowHp(row);
    if (hp) return { kind: 'shield', damage: hp.current < hp.max ? `HP ${hp.current}/${hp.max}` : null };
    return { kind: 'armor', damage: lostSpText(wornArmorParts(this.wornInput(row))) };
  }

  // ── Vehicles (#588, Core PDF p.141, p.192) ───────────────────────────────

  private vehicleRow(row: Pick<InventoryItem, 'item_category' | 'item_key'>): Record<string, unknown> | null {
    const hit = row.item_category === 'vehicles' ? this.gameDataService.getItemByKey(row.item_key) : undefined;
    return hit?.catalogCategory === 'vehicles' ? hit.item : null;
  }

  /** #593: what the upgrades on a vehicle do to it, and the row that keeps its windows. `on`: the rows that are on it. */
  private effectsOn(on: readonly InventoryItem[]): { effects: VehicleEffects; glass: InventoryItem | null } {
    if (on.length === 0) return { effects: NO_EFFECTS, glass: null };
    const economy = this.economy();
    const known = on.flatMap((row) => { const upgrade = upgradeOf(row, economy); return upgrade ? [{ row, upgrade }] : []; });
    const panes = known.filter(({ upgrade }) => readUpgradeEffect(upgrade).glass).map(({ row }) => row).sort((a, b) => (a.id < b.id ? -1 : 1));
    // With two of them one keeps what was lost: the row that has it already
    const keeps = (row: InventoryItem): boolean => [WINDOWS_KEY, REPAIR_JOB_KEY].some((k) => Object.hasOwn(parseJsonObject(row.item_data) ?? {}, k));
    return { effects: effectsOf(known.map(({ upgrade }) => upgrade)), glass: panes.find(keeps) ?? panes[0] ?? null };
  }

  /** A vehicle as it is now; null when nobody knows its SDP. `on`: the upgrades on it. */
  private vehicleStateOf(row: InventoryItem, on: readonly InventoryItem[]): VehicleState | null {
    return vehicleState(row.item_data, this.vehicleRow(row), this.effectsOn(on).effects);
  }

  /** A vehicle of this character with what is on it; anything else is a 404. */
  private ownVehicle(characterId: string, inventoryId: string): { row: InventoryItem; on: InventoryItem[] } {
    const row = this.ownRow(characterId, inventoryId);
    if (row.item_category !== 'vehicles') throw new NotFoundError('Inventory item');
    return { row, on: upgradesOn(row.id, this.getInventory(characterId)) };
  }

  private vehicleView(row: InventoryItem, on: readonly InventoryItem[]): VehicleView | null {
    const [{ effects, glass }, live] = [this.effectsOn(on), this.vehicleRow(row)];
    const state = vehicleState(row.item_data, live, effects);
    if (!state) return null;
    const has = (key: string): boolean => ownValue(parseJsonObject(row.item_data), key) === true;
    return {
      inventory_id: row.id, name: InventoryService.weaponName(row.item_name), ...state, move: vehicleMove(row.item_data, live),
      upgrades: on.map((o) => ({ id: o.id, name: o.item_name })), ...(isFamily(row.item_data) ? { family: true as const } : {}), seats: seatsOf(row.item_data, live, effects),
      ...(effects.tow_tons === null ? {} : { tow_tons: effects.tow_tons }),
      ...(glass && effects.glass !== null ? { glass: { item: glass.id, max: effects.glass, lost: readLost(ownValue(parseJsonObject(glass.item_data), WINDOWS_KEY), effects.glass) } } : {}),
      ...(effects.ejector === null ? {} : { ejector_seats: has(EJECTOR_KEY) }),
      ...(effects.lock === null ? {} : { lock_dv: effects.lock.dv }),
      ...(effects.cloak === null ? {} : { cloak: { dv: effects.cloak, on: has(CLOAK_KEY) && !state.destroyed } }),
      ...((kit) => (Object.keys(kit).length > 0 ? { kit } : {}))(this.kitOf(on, effects)),
    };
  }

  /** #595: the upgrades on a vehicle whose text has this effect, the lowest id first. */
  private upgradesWith(on: readonly InventoryItem[], has: (effect: UpgradeEffect) => unknown): { row: InventoryItem; name: string; effect: UpgradeEffect }[] {
    const economy = this.economy();
    return on.flatMap((row) => {
      const upgrade = upgradeOf(row, economy);
      const effect = upgrade && readUpgradeEffect(upgrade);
      return upgrade && effect && has(effect) ? [{ row, name: upgrade.name, effect }] : [];
    }).sort((a, b) => (a.row.id < b.row.id ? -1 : 1));
  }

  private kitOf(on: readonly InventoryItem[], { plow, steering, strip }: VehicleEffects): VehicleKit {
    const tanks = this.upgradesWith(on, (e) => e.nos);
    const strips = strip ? this.upgradesWith(on, (e) => e.strip) : [];
    return {
      ...(plow ? { plow } : {}), ...(steering ? { steering: true as const } : {}),
      ...(tanks.length > 0 ? { nos: { left: tanks.filter(({ row }) => nosHours(row.item_data) === 0).length, total: tanks.length } } : {}),
      ...(strip ? { strips: { left: strips.filter(({ row }) => !stripUsed(row.item_data)).length, total: strips.length, dv: strip.dv } } : {}),
    };
  }

  private mark(characterId: string, row: InventoryItem, key: string, value?: unknown): void {
    const { [key]: _was, ...rest } = parseJsonObject(row.item_data) ?? {};
    this.setItemData(characterId, row.id, value === undefined ? rest : { ...rest, [key]: value });
  }

  /** #595 (Core PDF p.165): one tank of NOS is empty for a day. Inside the caller's transaction, which takes the Action. */
  useNos(characterId: string, vehicleId: string): void {
    const tanks = this.upgradesWith(this.ownVehicle(characterId, vehicleId).on, (e) => e.nos);
    if (tanks.length === 0) throw new ConflictError(KIT_ERRORS.NO_NOS);
    const full = tanks.find(({ row }) => nosHours(row.item_data) === 0);
    if (!full) throw new ConflictError(KIT_ERRORS.NOS_EMPTY);
    this.mark(characterId, full.row, NOS_KEY, NOS_HOURS);
  }

  /** #595: hours pass, and the tanks fill up. Inside the caller's transaction. */
  refillNos(characterId: string, hours: number): void {
    for (const row of this.getInventory(characterId)) {
      if (ownValue(parseJsonObject(row.item_data), NOS_KEY) === undefined) continue;
      const left = nosHours(row.item_data) - hours;
      this.mark(characterId, row, NOS_KEY, left > 0 ? left : undefined);
    }
  }

  /** #595 (Core PDF p.166): the next strip goes onto the road. Inside the caller's transaction, which takes the Action. */
  laySpikes(characterId: string, vehicleId: string): { strip: SpikeStrip; left: number } {
    const strips = this.upgradesWith(this.ownVehicle(characterId, vehicleId).on, (e) => e.strip);
    if (strips.length === 0) throw new ConflictError(KIT_ERRORS.NO_STRIPS);
    const ready = strips.filter(({ row }) => !stripUsed(row.item_data));
    if (ready.length === 0) throw new ConflictError(KIT_ERRORS.STRIPS_EMPTY);
    this.mark(characterId, ready[0].row, STRIP_KEY, true);
    return { strip: ready[0].effect.strip!, left: ready.length - 1 };
  }

  /** #595: spare strips go into the empty places, as many as there are. That the vehicle stands still is asked by the caller. */
  reloadSpikes(characterId: string, vehicleId: string): { items: InventoryItem[]; loaded: number } {
    return this.db.getDatabase().transaction(() => {
      const strips = this.upgradesWith(this.ownVehicle(characterId, vehicleId).on, (e) => e.strip);
      if (strips.length === 0) throw new ConflictError(KIT_ERRORS.NO_STRIPS);
      const empty = strips.filter(({ row }) => stripUsed(row.item_data));
      if (empty.length === 0) throw new ConflictError(KIT_ERRORS.LOADED);
      let loaded = 0;
      for (const { row, name } of empty) {
        const spare = this.getInventory(characterId).find((r) => isSpareFor(r, name) && !outOfHand(r.item_data).dropped);
        if (!spare) continue;
        this.useDose(characterId, spare.id);
        this.mark(characterId, row, STRIP_KEY);
        loaded++;
      }
      if (loaded === 0) throw new ConflictError(KIT_ERRORS.NO_SPARE);
      return { items: this.getInventory(characterId), loaded };
    })();
  }

  /** #589: a vehicle that can be started: not Destroyed, with a MOVE somebody knows. Anything that is no vehicle of this character is a 404. */
  vehicleToDrive(characterId: string, inventoryId: string): { name: string; move: number } {
    const { row, on } = this.ownVehicle(characterId, inventoryId);
    const state = this.vehicleStateOf(row, on);
    if (!state) throw new ConflictError(VEHICLE_STATE_ERRORS.UNKNOWN);
    const problem = startProblem(state);
    if (problem) throw new ConflictError(problem);
    const move = vehicleMove(row.item_data, this.vehicleRow(row));
    if (move === null) throw new ConflictError(DRIVING_ERRORS.NO_MOVE);
    return { name: vehicleLabel(row.item_name), move };
  }

  /** #590: a vehicle of this character as it joins a fight. */
  vehicleInFight(characterId: string, inventoryId: string): { name: string } & Pick<VehicleState, 'sdp' | 'sp'> & Pick<VehicleMark, 'glass' | 'cloaked' | 'kit'> {
    const view = this.vehicleOf(characterId, inventoryId);
    if (!view) throw new ConflictError(VEHICLE_STATE_ERRORS.UNKNOWN);
    return {
      name: vehicleLabel(this.ownRow(characterId, inventoryId).item_name), sdp: view.sdp, sp: view.sp,
      ...(view.glass ? { glass: { max: view.glass.max, lost: view.glass.lost } } : {}), ...(view.cloak?.on ? { cloaked: true as const } : {}), ...(view.kit ? { kit: view.kit } : {}),
    };
  }

  /** One vehicle of this character as the windows show it; null when nobody knows its SDP. */
  vehicleOf(characterId: string, inventoryId: string): VehicleView | null {
    const { row, on } = this.ownVehicle(characterId, inventoryId);
    return this.vehicleView(row, on);
  }

  /** #593: what its Security Upgrade and ejector seats are, from the catalog. */
  vehicleEffectsOf(characterId: string, inventoryId: string): { name: string; effects: VehicleEffects } {
    const { row, on } = this.ownVehicle(characterId, inventoryId);
    return { name: vehicleLabel(row.item_name), effects: this.effectsOn(on).effects };
  }

  /** #593: ejector seats and the cloak on or off. Off is never refused. */
  switchVehicle(characterId: string, inventoryId: string, what: VehicleSwitch, on: boolean): void {
    this.db.getDatabase().transaction(() => {
      const { row, on: fitted } = this.ownVehicle(characterId, inventoryId);
      if (on) {
        const { effects } = this.effectsOn(fitted);
        if ((what === 'cloak' ? effects.cloak : effects.ejector) === null) throw new ConflictError(what === 'cloak' ? SWITCH_ERRORS.NO_CLOAK : SWITCH_ERRORS.NO_SEATS);
        if (this.vehicleStateOf(row, fitted)?.destroyed) throw new ConflictError(SWITCH_ERRORS.WRECK);
      }
      const key = what === 'cloak' ? CLOAK_KEY : EJECTOR_KEY;
      const { [key]: _was, ...rest } = parseJsonObject(row.item_data) ?? {};
      if (on) this.splitStack(characterId, row); // a row from before #587 can hold several
      this.setItemData(characterId, row.id, on ? { ...rest, [key]: true } : rest);
    })();
  }

  /** Sets of Interface Plugs in the body that work. */
  plugSets(characterId: string): number {
    return workingPlugs(this.cyberwareStates(characterId));
  }

  getVehicles(characterId: string): VehicleView[] {
    const rows = this.getInventory(characterId);
    const fitted = upgradesByVehicle(rows);
    return rows.flatMap((row) => {
      const view = row.item_category === 'vehicles' ? this.vehicleView(row, fitted.get(row.id) ?? []) : null;
      return view ? [view] : [];
    }).slice(0, MAX_REPAIR_ROWS);
  }

  /** #592: what the character row says; the Family looks at Role and rank only. */
  private characterData(characterId: string): object | null {
    const row = this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(characterId) as { data: string } | undefined;
    if (!row) throw new NotFoundError('Character');
    return parseJsonObject(row.data);
  }

  /**
   * #592 (Core PDF p.162-166): an upgrade goes onto a vehicle for good: one the character has (`item_id`, whoever they are), or one from the
   * Nomad's Family (`family`: its name), for a Family vehicle only, free, and one of the picks of their Moto rank. Every refusal comes before
   * the first write; time and place are the caller's.
   */
  upgradeVehicle(characterId: string, vehicleId: string, from: ({ item_id: string } | { family: string }) & { /** #594: where an onboard weapon points. */ facing?: Facing }): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const vehicle = this.ownRow(characterId, vehicleId);
      if (vehicle.item_category !== 'vehicles') throw new NotFoundError('Inventory item');
      const [rows, economy] = [this.getInventory(characterId), this.economy()];
      const item = 'item_id' in from ? this.ownRow(characterId, from.item_id) : undefined;
      if (item && onVehicle(item, rows)) throw new ConflictError(UPGRADE_ERRORS.ON_IT);
      const upgrade = item ? upgradeOf(item, economy) : economy.filter(isUpgradeRow).find((r) => 'family' in from && r.name === from.family);
      if (!upgrade) throw new ConflictError(UPGRADE_ERRORS.NO_UPGRADE);
      if (!item) {
        const problem = familyProblem(this.characterData(characterId), upgrade.rank, rows) ?? (isFamily(vehicle.item_data) ? null : UPGRADE_ERRORS.NOT_FAMILY);
        if (problem) throw new ConflictError(problem);
      }
      if (item && isFamily(item.item_data) && !isFamily(vehicle.item_data)) throw new ConflictError(UPGRADE_ERRORS.NOT_FAMILY);
      const live = this.vehicleRow(vehicle);
      const problem = upgradeProblem(upgrade, { name: String(live?.name ?? vehicle.item_name), kind: vehicleClass(vehicle.item_name, vehicle.item_data, live) }, upgradesOn(vehicleId, rows).map((r) => upgradeOf(r, economy)?.name ?? r.item_name));
      if (problem) throw new ConflictError(problem);
      const gun = readVehicleWeapon(upgrade);
      if (from.facing !== undefined && !(gun?.kind === 'onboard' && gun.facings.includes(from.facing))) throw new ValidationError(VEHICLE_WEAPON_ERRORS.FACING);
      const placed = (json: string): string => {
        const itemJson = JSON.stringify({ ...parseJsonObject(json), [ON_VEHICLE_KEY]: vehicleId, ...(gun?.kind === 'onboard' ? { [FACING_KEY]: from.facing ?? gun.facings[0] } : {}) });
        assertItemDataCap(itemJson);
        return itemJson;
      };
      const before = this.vehicleStateOf(vehicle, upgradesOn(vehicleId, rows));
      this.splitStack(characterId, vehicle); // a row from before #587 can hold several
      if (item) {
        const itemJson = placed(item.item_data);
        this.splitStack(characterId, item);
        this.setItemData(characterId, item.id, itemJson);
      } else {
        const line = this.familyLine(upgradeKey(upgrade.name));
        this.receive(characterId, [{ ...line, itemJson: placed(line.itemJson) }], `${upgrade.name} from the Nomad Family`);
      }
      this.afterFitting(characterId, vehicleId, before, readUpgradeEffect(upgrade));
      return { items: this.getInventory(characterId) };
    })();
  }

  /** #593: more SDP counts for what is left too, but a Destroyed vehicle stays Destroyed; new glass has lost nothing. */
  private afterFitting(characterId: string, vehicleId: string, before: VehicleState | null, added: UpgradeEffect): void {
    const { row, on } = this.ownVehicle(characterId, vehicleId);
    const data = parseJsonObject(row.item_data) ?? {};
    const now = this.vehicleStateOf(row, on);
    if (before && now && before.sdp.current > 0 && now.sdp.max > before.sdp.max && Object.hasOwn(data, CURRENT_SDP_KEY)) {
      this.setItemData(characterId, row.id, { ...data, [CURRENT_SDP_KEY]: before.sdp.current + now.sdp.max - before.sdp.max });
    }
    if (!added.glass) return;
    for (const pane of on) {
      const { [WINDOWS_KEY]: lost, [REPAIR_JOB_KEY]: job, ...rest } = parseJsonObject(pane.item_data) ?? {};
      if (lost !== undefined || job !== undefined) this.setItemData(characterId, pane.id, rest);
    }
  }

  // ── Weapons of a vehicle (#594, Core PDF p.164-165) ──────────────────────

  /** What an upgrade row carries, by its live text. */
  private vehicleWeaponSpec(row: Pick<InventoryItem, 'item_key' | 'item_category'>): VehicleWeapon | null {
    const upgrade = upgradeOf(row, this.economy());
    return upgrade ? readVehicleWeapon(upgrade) : null;
  }
  /** The weapon an upgrade row is; null for every other row. */
  private onboardOf(row: Pick<InventoryItem, 'item_key' | 'item_category'>): (OnboardWeapon & { spec: Extract<VehicleWeapon, { kind: 'onboard' }> }) | null {
    const spec = row.item_category === 'gear' ? this.vehicleWeaponSpec(row) : null;
    return spec?.kind === 'onboard' ? { ...onboardWeapon(spec, this.gameDataService.getAll().weapons as Weapon[]), spec } : null;
  }
  /** The live catalog weapon behind a row that is fired: its own, or that of an onboard weapon. */
  private firedItem(row: Pick<InventoryItem, 'item_key' | 'item_category'>): unknown {
    return row.item_category === 'gear' ? this.onboardOf(row)?.weapon : this.gameDataService.getItemByKey(row.item_key)?.item;
  }

  /** The vehicle a row is part of and who uses it, by the links alone; null for a row that is on none, or is nobody's here. */
  vehicleWeaponOf(characterId: string, rowId: string): GunPlace | null {
    const rows = this.getInventory(characterId);
    const row = rows.find((r) => r.id === rowId);
    const place = row ? gunSeat(row, rows) : null;
    return place && { item: place.vehicle.id, seat: place.seat };
  }

  /**
   * A weapon goes onto the swivelling mount of a vehicle, or (null) off it into the inventory. One transaction; every refusal comes before the
   * first write. Taking one off never asks the catalog. The Action is the caller's.
   */
  mountWeapon(characterId: string, vehicleId: string, mountId: string, weaponId: string | null, byNpc = false): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const mount = this.ownVehicle(characterId, vehicleId).on.find((r) => r.id === mountId);
      const inside = mount && weaponOn(mount.id, this.getInventory(characterId));
      if (!mount || (weaponId !== null && this.vehicleWeaponSpec(mount)?.kind !== 'mount')) throw new ConflictError(VEHICLE_WEAPON_ERRORS.NO_MOUNT);
      if (weaponId === null) {
        if (!inside) throw new ConflictError(VEHICLE_WEAPON_ERRORS.MOUNT_EMPTY);
        this.setItemData(characterId, inside.id, withoutKey(inside.item_data, ON_MOUNT_KEY));
        return { items: this.getInventory(characterId) };
      }
      if (inside) throw new ConflictError(VEHICLE_WEAPON_ERRORS.MOUNT_TAKEN);
      const weapon = this.ownRow(characterId, weaponId);
      if (mountOf(weapon, this.getInventory(characterId))) throw new ConflictError(VEHICLE_WEAPON_ERRORS.ON_MOUNT);
      if (byNpc && weapon.equipped) throw new ConflictError(VEHICLE_WEAPON_ERRORS.IN_HAND);
      const facts = this.isHandWeapon(weapon) ? this.weaponFacts(weapon) : null;
      if (facts?.kind !== 'ranged' || facts.hands !== 2) throw new ValidationError(VEHICLE_WEAPON_ERRORS.TWO_HANDED);
      if (this.holderOf(characterId, weapon)) throw new ConflictError(CYBERWEAPON_ERRORS.HELD);
      this.assertNotTaken(characterId, weapon.item_data);
      if (isDropped(parseJsonObject(weapon.item_data))) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
      const itemJson = JSON.stringify({ ...parseJsonObject(weapon.item_data), [ON_MOUNT_KEY]: mount.id });
      assertItemDataCap(InventoryService.jammedItemJson({ item_data: itemJson }));
      this.splitStack(characterId, weapon, weapon.equipped);
      this.db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, slot = NULL, item_data = ? WHERE id = ? AND character_id = ?').run(itemJson, weapon.id, characterId);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** With the first mount a Nomad's Family gives one of the weapons its text names: the character's own, once (`family_gift`). A miss costs nothing. */
  takeFamilyGift(characterId: string, vehicleId: string, name: string): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const data = this.characterData(characterId);
      if (motoRank(data) === null) throw new ConflictError(VEHICLE_WEAPON_ERRORS.GIFT_NOMAD);
      if (ownValue(data, 'family_gift') === true) throw new ConflictError(VEHICLE_WEAPON_ERRORS.GIFT_HAD);
      const specs = this.ownVehicle(characterId, vehicleId).on.map((r) => this.vehicleWeaponSpec(r));
      const mounts = specs.flatMap((s) => (s?.kind === 'mount' ? [s] : []));
      if (mounts.length === 0) throw new ConflictError(VEHICLE_WEAPON_ERRORS.NO_MOUNT);
      const hit = mounts.some((m) => m.gifts.includes(name)) ? this.gameDataService.getItemByKey(`weapons:${name}`) : undefined;
      if (hit?.catalogCategory !== 'weapons') throw new ConflictError(VEHICLE_WEAPON_ERRORS.GIFT_NONE);
      const line = catalogLine(`weapons:${String(hit.item.name).toLowerCase()}`, hit, 1);
      this.receive(characterId, [{ ...line, price: null }], `${line.name} from the Nomad Family`);
      this.writeCharacterRecord(characterId, { ...data, family_gift: true });
      return { items: this.getInventory(characterId) };
    })();
  }

  /** #592 (Core PDF p.162-163): a stock vehicle, with the fewest rooms, of the motorpool a Nomad's rank reaches. It stays the Family's. */
  drawFamilyVehicle(characterId: string, printed: string): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const entry = motorpool(this.economy(), this.gameDataService.getAll().vehicles as Vehicle[]).find((e) => e.printed === printed);
      const problem = familyProblem(this.characterData(characterId), entry?.from ?? 1, this.getInventory(characterId));
      if (problem) throw new ConflictError(problem);
      if (!entry) throw new ConflictError(UPGRADE_ERRORS.NO_TABLE);
      if (!entry.vehicle) throw new ConflictError(UPGRADE_ERRORS.NO_VEHICLE);
      const line = this.familyLine(`vehicles:${entry.vehicle.name.toLowerCase()}`);
      this.receive(characterId, [line], `${line.name} from the Family Motorpool`);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** One item the Family lends: no price was paid, and it is marked as theirs. */
  private familyLine(key: string): ItemLine {
    const hit = this.gameDataService.getItemByKey(key);
    if (!hit) throw new ConflictError(UPGRADE_ERRORS.NO_VEHICLE);
    const sold = isPerRoomVehicle(hit) ? withRooms(hit, minRooms(hit.item) ?? undefined) : hit;
    if (typeof sold === 'string') throw new ConflictError(sold);
    const line = catalogLine(key, sold, 1);
    const itemJson = JSON.stringify({ ...parseJsonObject(line.itemJson), [FAMILY_KEY]: true });
    assertItemDataCap(itemJson);
    return { ...line, itemJson, price: null };
  }

  /**
   * A vehicle loses SDP, never below 0. Synchronous, in one transaction (a savepoint inside the caller's): whatever hits a vehicle calls
   * this. Once its SDP is known it never refuses. Worse damage ends the repair begun for less; the hours of a failed one are still owed.
   * `sp` (#593): what is left of its armor, when the hit wore it down.
   */
  damageVehicle(characterId: string, inventoryId: string, loss: number, sp?: number): VehicleHit {
    return this.db.getDatabase().transaction(() => {
      const { row, on } = this.ownVehicle(characterId, inventoryId);
      const state = this.vehicleStateOf(row, on);
      if (!state) throw new ConflictError(VEHICLE_STATE_ERRORS.UNKNOWN);
      const after = Math.max(0, state.sdp.current - Math.max(0, Math.floor(loss)));
      const armor = sp === undefined ? state.sp.current : Math.min(state.sp.current, Math.max(0, Math.floor(sp)));
      const damage = vehicleDamage({ current: after, max: state.sdp.max }, { current: armor, max: state.sp.max });
      const job = readRepairJob(row.item_data);
      const ends = job !== null && !job.failed && damage !== state.damage;
      if (after !== state.sdp.current || armor !== state.sp.current) {
        this.splitStack(characterId, row); // a row from before #587 can hold several
        // One number of the server's own may pass the size cap: a hit always lands
        this.setItemData(characterId, row.id, { ...(parseJsonObject(ends ? withoutRepair(row.item_data) : row.item_data) ?? {}), ...(after === state.sdp.current ? {} : { [CURRENT_SDP_KEY]: after }), ...(armor === state.sp.current ? {} : { [CURRENT_SP_KEY]: armor }) });
      }
      return { inventory_id: row.id, name: InventoryService.weaponName(row.item_name), before: state.sdp.current, after, max: state.sdp.max, damage, destroyed: damage === 'destroyed', repair_ended: ends, ...(state.sp.max > 0 ? { sp: armor } : {}) };
    })();
  }

  /** #593: one window of its bulletproof glass loses HP, never below 0. A hit on the one being repaired ends the work. */
  damageWindow(characterId: string, inventoryId: string, window: number, loss: number): WindowHit {
    return this.db.getDatabase().transaction(() => {
      const { row, on } = this.ownVehicle(characterId, inventoryId);
      const { effects, glass } = this.effectsOn(on);
      if (!glass || effects.glass === null) throw new ConflictError(VEHICLE_TARGET_ERRORS.NO_WINDOW);
      const max = effects.glass;
      const data = parseJsonObject(glass.item_data) ?? {};
      const lost = readLost(ownValue(data, WINDOWS_KEY), max);
      const before = windowLeft({ max, lost }, window);
      const after = Math.max(0, before - Math.max(0, Math.floor(loss)));
      if (after !== before) {
        const job = readRepairJob(data);
        const { [REPAIR_JOB_KEY]: _job, ...idle } = data;
        this.setItemData(characterId, glass.id, { ...(job?.window === window && !job.failed ? idle : data), [WINDOWS_KEY]: { ...lost, [String(window)]: max - after } });
      }
      return { vehicle: vehicleLabel(row.item_name), window, hp_before: before, hp_after: after, max };
    })();
  }

  /** The repair of a vehicle; one that is being worked on is always there, so that the work can be stopped. */
  private vehicleRepairView(row: InventoryItem, rows: readonly InventoryItem[]): RepairView | null {
    const state = this.vehicleStateOf(row, upgradesOn(row.id, rows));
    const job = readRepairJob(row.item_data);
    if (!state && !job) return null;
    const skill = vehicleTech(row.item_name, row.item_data, this.vehicleRow(row));
    const rule = !state ? { problem: VEHICLE_STATE_ERRORS.UNKNOWN } : !state.damage ? { problem: REPAIR_ERRORS.NOT_DAMAGED } : !skill ? { problem: VEHICLE_STATE_ERRORS.KIND } : vehicleRepairRule(state.damage, this.gameDataService.getVehicleRepair());
    return {
      inventory_id: row.id, name: InventoryService.weaponName(row.item_name), kind: 'vehicle', skill,
      state: !state ? 'SDP unknown' : state.damage ? sdpText(state) : 'intact', ...('rule' in rule ? { rule: rule.rule } : { rule: null, problem: rule.problem }), job,
    };
  }

  /** #593: the windows of a vehicle, on the row of its glass; each is repaired by itself. */
  private glassRepairView(row: InventoryItem, rows: readonly InventoryItem[]): RepairView | null {
    const vehicle = onVehicle(row, rows);
    if (!vehicle) return null;
    const job = readRepairJob(row.item_data);
    const { effects, glass } = this.effectsOn(upgradesOn(vehicle.id, rows));
    const max = glass?.id === row.id ? effects.glass : null;
    if (max === null && !job) return null;
    const lost = max === null ? null : readLost(ownValue(parseJsonObject(row.item_data), WINDOWS_KEY), max);
    const damaged = lost && max !== null ? windowsText({ max, lost }) : null;
    const skill = vehicleTech(vehicle.item_name, vehicle.item_data, this.vehicleRow(vehicle));
    const hit = this.gameDataService.getItemByKey(row.item_key);
    const rule = max === null ? { problem: REPAIR_ERRORS.NO_TABLE } : !skill ? { problem: VEHICLE_STATE_ERRORS.KIND }
      : repairRule(repairCost(row, hit?.catalogCategory === 'gear' ? hit.item : null), this.gameDataService.getItemRepair());
    return {
      inventory_id: row.id, name: `${InventoryService.weaponName(row.item_name)} (${InventoryService.weaponName(vehicle.item_name)})`, kind: 'glass', skill,
      state: max === null ? 'HP unknown' : damaged ?? 'intact', ...(damaged ? { windows: Object.keys(lost!).map(Number) } : {}), ...('rule' in rule ? { rule: rule.rule } : { rule: null, problem: rule.problem }), job,
    };
  }

  private repairView(row: InventoryItem, rows: readonly InventoryItem[]): RepairView | null {
    if (row.item_category === 'vehicles') return this.vehicleRepairView(row, rows);
    if (row.item_category === 'gear') return this.glassRepairView(row, rows);
    const facts = this.repairFacts(row);
    if (!facts) return null;
    const hit = this.gameDataService.getItemByKey(row.item_key);
    const catalogItem = hit?.catalogCategory === row.item_category ? hit.item : null;
    const job = readRepairJob(row.item_data);
    // #536: what armor in the body lost comes back by itself; work that was begun before goes on
    const itself = facts.kind === 'cyberware' && facts.damage !== null && facts.damage !== InventoryService.DESTROYED && !job;
    const rule = itself ? { problem: REPAIR_ERRORS.REPAIRS_ITSELF } : repairRule(repairCost(row, catalogItem), this.gameDataService.getItemRepair());
    return {
      inventory_id: row.id, name: InventoryService.weaponName(row.item_name), kind: facts.kind, skill: REPAIR_SKILL[facts.kind],
      state: facts.damage ?? 'intact', ...('rule' in rule ? { rule: rule.rule } : { rule: null, problem: rule.problem }), job,
    };
  }

  /** The character's damaged items and the ones being repaired (at most 100). */
  getRepairs(characterId: string): RepairView[] {
    const rows = this.getInventory(characterId);
    // Gear without a broken window or work on it is never in the list, and there can be a lot of it
    const plain = (row: InventoryItem) => row.item_category === 'gear' && !readRepairJob(row.item_data) && ownValue(parseJsonObject(row.item_data), WINDOWS_KEY) === undefined;
    return rows.flatMap((row) => (plain(row) ? [] : this.repairView(row, rows) ?? []))
      .filter((v) => v.job !== null || v.state !== 'intact').slice(0, MAX_REPAIR_ROWS);
  }

  private ownRow(characterId: string, inventoryId: string): InventoryItem {
    const row = this.getInventory(characterId).find((r) => r.id === inventoryId);
    if (!row) throw new NotFoundError('Inventory item');
    return row;
  }

  private setItemData(characterId: string, inventoryId: string, data: object | string): void {
    this.db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ? AND character_id = ?')
      .run(typeof data === 'string' ? data : JSON.stringify(data), inventoryId, characterId);
  }

  /**
   * Starts a repair (Core PDF p.141-143): everything that can refuse it does so before `check` rolls, then the work goes on the
   * item's row. Synchronous, in one transaction (a savepoint inside the caller's).
   */
  startRepair<T extends { success: boolean }>(
    characterId: string, inventoryId: string, helper: RepairHelper | null, check: (skill: RepairSkill, rule: RepairRule) => T, window?: number,
  ): { view: RepairView; skill: RepairSkill; rule: RepairRule; job: RepairJob; check: T } {
    return this.db.getDatabase().transaction(() => {
      const row = this.ownRow(characterId, inventoryId);
      const view = this.repairView(row, this.getInventory(characterId));
      if (view?.job) throw new ConflictError(REPAIR_ERRORS.UNDER_WAY);
      if (!view || view.state === 'intact') throw new ConflictError(REPAIR_ERRORS.NOT_DAMAGED);
      const { rule, skill } = view;
      if (!rule || !skill) throw new ConflictError(view.problem ?? REPAIR_ERRORS.NO_TABLE);
      const open = this.getInventory(characterId).map((r) => readRepairJob(r.item_data));
      if (!helper && open.some((j) => j?.by === 'self')) throw new ConflictError(REPAIR_ERRORS.BUSY);
      if (helper && open.some((j) => j?.helper?.id === helper.id)) throw new ConflictError(REPAIR_ERRORS.HELPER_BUSY);
      const data = parseJsonObject(row.item_data) ?? {};
      const damaged = view.kind === 'glass' ? Object.keys(readLost(ownValue(data, WINDOWS_KEY), Infinity)).map(Number) : [];
      if (window !== undefined && !damaged.includes(window)) throw new ValidationError(REPAIR_ERRORS.WINDOW);
      const pane = window ?? damaged[0]; // #593: one window at a time
      const withJob = (success: boolean) => ({ ...data, [REPAIR_JOB_KEY]: repairJob(rule, helper, success, pane) });
      if (exceedsItemDataCap(JSON.stringify(withJob(false)))) throw new ConflictError(REPAIR_ERRORS.TOO_LARGE);
      const rolled = check(skill, rule);
      this.setItemData(characterId, inventoryId, withJob(rolled.success));
      return { view, skill, rule, job: repairJob(rule, helper, rolled.success, pane), check: rolled };
    })();
  }

  /** Stops an open repair: the time spent is lost and the item stays as it is. A failed one cannot be stopped: its hours are the cost. */
  cancelRepair(characterId: string, inventoryId: string): RepairView {
    return this.db.getDatabase().transaction(() => {
      const row = this.ownRow(characterId, inventoryId);
      const view = this.repairView(row, this.getInventory(characterId));
      if (!view?.job) throw new ConflictError(REPAIR_ERRORS.NO_JOB);
      if (view.job.failed) throw new ConflictError(REPAIR_ERRORS.FAILED);
      const { [REPAIR_JOB_KEY]: _job, ...rest } = parseJsonObject(row.item_data) ?? {};
      this.setItemData(characterId, inventoryId, rest);
      return { ...view, job: null };
    })();
  }

  /**
   * Hours pass on the open repairs: `own` for what the character does, `others` for what somebody else does. A finished one
   * leaves the item whole (or as it was, when the check had failed). It only ever shrinks a row, so nothing here refuses.
   */
  passRepairHours(characterId: string, own: number, others: number): RepairDone[] {
    return this.db.getDatabase().transaction(() => this.withVitals(characterId, () => {
      const done: RepairDone[] = [];
      for (const row of this.getInventory(characterId)) {
        const job = readRepairJob(row.item_data);
        const hours = job?.by === 'self' ? own : others;
        if (!job || hours <= 0) continue;
        const { [REPAIR_JOB_KEY]: _job, ...rest } = parseJsonObject(row.item_data) ?? {};
        if (job.hours > hours) {
          this.setItemData(characterId, row.id, { ...rest, [REPAIR_JOB_KEY]: { ...job, hours: job.hours - hours } });
          continue;
        }
        if (job.window !== undefined) {
          if (!job.failed) rest[WINDOWS_KEY] = Object.fromEntries(Object.entries(readLost(ownValue(rest, WINDOWS_KEY), Infinity)).filter(([seat]) => seat !== String(job.window)));
        } else if (!job.failed) for (const key of ['current_sp', 'current_hp', CURRENT_SDP_KEY, CYBERWARE_DESTROYED_KEY]) delete rest[key];
        this.setItemData(characterId, row.id, rest);
        done.push({ name: InventoryService.weaponName(row.item_name), success: !job.failed });
      }
      return done;
    }))();
  }

  /**
   * Interpose the equipped shield: it takes the entire attack to its HP (Core Rulebook p.723).
   * Damage is floored and never negative, so HP can only go down; excess over 0 HP is lost.
   * The shield is read and written in one transaction. Throws ValidationError when no shield is
   * equipped or the equipped shield is at 0 HP.
   */
  damageEquippedShield(characterId: string, amount: number): ShieldInterposeResult {
    const dmg = Math.max(0, Math.floor(safeNumber(amount)));
    return this.db.getDatabase().transaction(() => {
      const found = this.equippedShield(characterId);
      if (!found) throw new ValidationError('No shield equipped');
      const { row: shield, hp } = found;
      if (hp.destroyed) throw new ValidationError('Shield is destroyed');

      const hpAfter = Math.min(hp.max, Math.max(0, hp.current - dmg));
      const parsed = JSON.parse(shield.item_data) as Record<string, unknown>;
      const itemJson = JSON.stringify({ ...parsed, current_hp: hpAfter });
      // SEC: T4 — re-check the 4KB cap on the stored string
      assertItemDataCap(itemJson);
      this.db.getDatabase()
        .prepare('UPDATE character_inventory SET item_data = ? WHERE id = ? AND character_id = ?')
        .run(itemJson, shield.id, characterId);
      return {
        inventory_id: shield.id,
        name: shield.item_name,
        hp_before: hp.current,
        hp_after: hpAfter,
        hp_max: hp.max,
        absorbed: hp.current - hpAfter,
        excess_lost: Math.max(0, dmg - hp.current),
        destroyed: hpAfter === 0,
      };
    })();
  }

  // ── Armor SP sources (#270) ────────────────────────────────────────────────

  /** A worn armor row as rules input: item_data parsed fail-closed, the live catalog row by stored item_key. */
  private wornInput(row: { item_data: string; slot?: string | null; item_key: string }): WornRowInput {
    const hit = this.gameDataService.getItemByKey(row.item_key);
    return {
      itemData: parseJsonObject(row.item_data) ?? {},
      slot: row.slot ?? null,
      // SEC (#474 S4): only an armor catalog row may supply SP/coverage, whatever category the stored key names.
      catalogItem: hit?.catalogCategory === 'armor' ? hit.item : null,
    };
  }

  /** One source per location (#613) with the row it came from, ordered by acquired_at, id. Inside or outside a transaction. */
  private armorSourceRows(characterId: string): Array<{ source: ArmorSource; row: InventoryItem }> {
    const rows = this.db.getDatabase()
      .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND equipped = 1
                AND item_category IN ('armor', 'cyberware') ORDER BY acquired_at, id`)
      .all(characterId) as InventoryItem[];
    const out: Array<{ source: ArmorSource; row: InventoryItem }> = [];
    const misplaced = new Set(rows.some((r) => r.item_category === 'cyberware')
      ? this.cyberwareStates(characterId).filter(hasNoPlace).map((s) => s.id) : []);
    for (const row of rows) {
      if (row.item_category === 'armor') {
        if (shieldRowHp(row)) continue;
        const input = this.wornInput(row);
        const penalty = wornArmorPenalty(input);
        for (const { loc, current, max } of wornArmorParts(input)) {
          const source: ArmorSource = { kind: 'worn', inventoryId: row.id, name: row.item_name, covers: [loc], current, max };
          if (penalty !== 0) source.penalty = penalty;
          out.push({ source, row });
        }
      } else {
        if (misplaced.has(row.id)) continue; // #764: no room, no foundation or no partner: it does nothing
        if (readShorted(parseJsonObject(row.item_data))) continue; // #555: it stops nothing until it works again (no limb option gives SP: a shielding, #559, plays no part)
        // SEC (#474 S4): the SP read takes the catalog row only when the key names a cyberware row.
        const hit = this.gameDataService.getItemByKey(row.item_key);
        for (const { loc, current, max } of cyberwareArmorParts(parseJsonObject(row.item_data) ?? {}, hit?.catalogCategory === 'cyberware' ? hit.item : null)) {
          out.push({ source: { kind: 'cyberware', inventoryId: row.id, name: row.item_name, covers: [loc], current, max }, row });
        }
      }
    }
    return out;
  }

  /**
   * The character's armor SP sources: equipped worn armor (not shields) with SP, and installed cyberware armor
   * that is neither destroyed, shorted out nor without a valid place (covers head and body, Core p.409). Order acquired_at, id.
   */
  getArmorSources(characterId: string): ArmorSource[] {
    return this.armorSourceRows(characterId).map(r => r.source);
  }

  /**
   * The worst worn-armor penalty (#470, Core Rulebook PDF p.97, p.185): the lowest penalty among equipped armor rows,
   * applied once to REF, DEX and MOVE. Shields carry none; SP is irrelevant (a row without readable SP still counts);
   * cyberware armor has no penalty. Synchronous: usable inside a transaction.
   */
  getArmorPenalty(characterId: string): number {
    const rows = this.db.getDatabase()
      .prepare(`SELECT item_key, item_category, item_data, equipped FROM character_inventory
                WHERE character_id = ? AND equipped = 1 AND item_category = 'armor'`)
      .all(characterId) as Array<Pick<InventoryItem, 'item_key' | 'item_category' | 'item_data' | 'equipped'>>;
    return inventoryArmorPenalty(rows, (key) => this.gameDataService.getItemByKey(key));
  }

  // ── Inventory weapons (#470) ───────────────────────────────────────────────

  /** A weapon row's facts: the live catalog weapon row first (by stored item_key), then the row's own item_data. */
  private weaponFacts(row: Pick<InventoryItem, 'item_key' | 'item_data'>): WeaponRowFacts {
    const entry = this.gameDataService.getItemByKey(row.item_key);
    const catalogItem = entry && entry.catalogCategory === 'weapons' ? entry.item : null;
    return weaponRowFacts(parseJsonObject(row.item_data) ?? {}, catalogItem);
  }

  private static isJammed(itemData: string): boolean {
    return ownValue(parseJsonObject(itemData), 'jammed') === true;
  }

  /** item_data with `jammed: true` added (every other key kept). */
  private static jammedItemJson(row: Pick<InventoryItem, 'item_data'>): string {
    return JSON.stringify({ ...(parseJsonObject(row.item_data) ?? {}), jammed: true });
  }

  /** #519: the names a weapon is looked up under in the range table: an exotic's counterpart, then its own. */
  private rangeNames(row: Pick<InventoryItem, 'item_key' | 'item_name'>, piece?: Cyberweapon): string[] {
    if (piece && 'weapon' in piece) return rangeNamesOf(namedWeapon(this.gameDataService.getAll().weapons as Weapon[], piece.weapon) ?? { name: piece.weapon });
    const entry = this.gameDataService.getItemByKey(row.item_key);
    return rangeNamesOf(entry?.catalogCategory === 'weapons' ? entry.item as unknown as Weapon : { name: row.item_name });
  }

  /** A cyberweapon as its text prints it; its dice may be those of its class. Nothing of it is read from item_data. */
  private cyberweaponFacts(piece: Cyberweapon): WeaponRowFacts {
    if ('weapon' in piece) { // #553: the catalog's weapon of that name
      const gun = namedWeapon(this.gameDataService.getAll().weapons as Weapon[], piece.weapon);
      return gun ? weaponRowFacts({}, gun as unknown as Record<string, unknown>) : { quality: 'standard', kind: 'ranged', damage_missing: true };
    }
    const { damage, melee_class, excellent } = piece;
    const dice = damage ?? classWeapon(this.gameDataService.getAll().weapons as Weapon[], melee_class)?.damage.trim().toLowerCase();
    return { quality: excellent ? 'excellent' : 'standard', kind: 'melee', skill: 'Melee Weapon', rof: readRof(undefined, melee_class), ...(dice === undefined ? { damage_missing: true } : { damage: dice }) };
  }

  /**
   * The character's weapon row for an attack: owned (`id AND character_id`), category weapon/weapons or a cyberweapon (#552),
   * quantity >= 1, else 404 `Inventory item`; not equipped, or its implant is not working -> 409. Returns the row, its facts and whether it is jammed (the caller
   * refuses a jammed weapon). Synchronous: the attack unit re-reads through it.
   */
  attackWeapon(characterId: string, inventoryId: string, hold: WeaponHold, arrowId?: string): { row: InventoryItem; facts: WeaponRowFacts; jammed: boolean; coat: string | null; round: InventoryItem | null; rangeNames: string[]; builtIn: boolean; /** #532 */ hurtHand: boolean; /** #603: shots left in its battery pack. */ charges?: number; /** #605 */ gear?: ReturnType<InventoryService['gunGear']> } {
    const grip = this.grip(characterId, hold);
    const held = (facts: WeaponRowFacts, by?: CyberwareState) => {
      const problem = InventoryService.gripProblem(grip, facts, by);
      if (problem !== null) throw new ConflictError(problem);
      return facts;
    };
    const row = this.db.getDatabase()
      .prepare(`SELECT * FROM character_inventory WHERE id = ? AND character_id = ?
                AND item_category IN ('weapon', 'weapons', 'cyberware', 'ammunition', 'weapon-attachments', 'gear') AND quantity >= 1`)
      .get(inventoryId, characterId) as InventoryItem | undefined;
    if (!row) throw new NotFoundError('Inventory item');
    if (arrowId !== undefined && !isWeapon(row)) throw new ValidationError(MAGAZINE_ERRORS.NO_CHOICE);
    if (isWeapon(row) && !this.isHandWeapon(row)) throw new NotFoundError('Inventory item'); // #609
    if (row.item_category === 'ammunition') {
      if (!this.isGrenade(characterId, row)) throw new NotFoundError('Inventory item');
      return { row, facts: held(this.grenadeFacts()), jammed: false, coat: null, round: row, rangeNames: [], builtIn: false, hurtHand: needsHurtHand(this.grenadeFacts(), grip.arms, grip.body, hold.injuries) };
    }
    if (row.item_category === 'weapon-attachments') {
      const mounted = this.mountedWeapon(characterId, row);
      if (!mounted) throw new NotFoundError('Inventory item');
      if (!mounted.usable) throw new ConflictError(WEAPON_ERRORS.NOT_EQUIPPED);
      if (mounted.under && isShorted(mounted.on)) throw new ConflictError(WEAPON_ERRORS.SHORTED);
      held(mounted.holds);
      return { row, facts: mounted.facts, jammed: false, coat: coatedWith(row.item_data), round: this.nextRound(characterId, row, mounted.facts, undefined), rangeNames: mounted.under ?? [], builtIn: true, hurtHand: needsHurtHand(mounted.holds, grip.arms, grip.body, hold.injuries),
        ...(mounted.under ? { gear: this.gunGear(mounted.on, attachmentsByWeapon(this.getInventory(characterId)).get(mounted.on.id) ?? [], this.attackGear(characterId), { ...grip, plugsInUse: hold.plugsInUse ?? 0, implant: false }) } : {}) };
    }
    if (row.item_category === 'gear') { // #594: an onboard weapon; no other gear is a weapon
      const onboard = onVehicle(row, this.getInventory(characterId)) ? this.onboardOf(row) : null;
      if (!onboard) throw new NotFoundError('Inventory item');
      if (isShorted(row)) throw new ConflictError(WEAPON_ERRORS.SHORTED);
      return { row, facts: onboard.facts, jammed: false, coat: null, round: this.nextRound(characterId, row, onboard.facts, undefined), rangeNames: onboard.rangeNames, builtIn: true, hurtHand: false };
    }
    if (mountOf(row, this.getInventory(characterId))) { // #594: the mount holds it, so only an arm is needed
      if (isShorted(row)) throw new ConflictError(WEAPON_ERRORS.SHORTED);
      if (grip.armless && !hold.npc) throw new ConflictError(CLOSE_ERRORS.HANDS);
      const facts = this.weaponFacts(row);
      const battery = this.batteryOfRow(row);
      const { connection_problem, ...gear } = this.mountGear(row, attachmentsByWeapon(this.getInventory(characterId)), hold.npc ? NO_ATTACK_GEAR : this.attackGear(characterId), { ...grip, plugsInUse: hold.plugsInUse ?? 0 });
      return { row, facts, jammed: InventoryService.isJammed(row.item_data), coat: null, round: this.nextRound(characterId, row, facts, arrowId), rangeNames: this.rangeNames(row), builtIn: true, hurtHand: false, ...(battery ? { charges: shotsLeft(row.item_data, battery) } : {}),
        gear: { ...gear, ...(connection_problem && !hold.npc ? { connection_problem } : {}) } }; // nobody knows an NPC's plugs
    }
    const implant = row.item_category === 'cyberware' ? row : this.holderOf(characterId, row);
    let by: CyberwareState | undefined;
    if (implant) {
      const state = by = this.cyberwareStates(characterId).find((s) => s.id === implant.id);
      if (implant === row && !state?.rules.cyberweapon) throw new NotFoundError('Inventory item');
      if (!state?.working || state.medicalGrade) throw new ConflictError(WEAPON_ERRORS.NOT_WORKING);
      if (implant === row) {
        const round = this.isLoadable(characterId, row.id) ? this.roundIn(characterId, row.id) : null;
        if (round === undefined) throw new ConflictError(WEAPON_ERRORS.EMPTY);
        const facts = held(this.cyberweaponFacts(state.rules.cyberweapon!), by);
        return { row, facts, jammed: false, coat: coatedWith(row.item_data), round, rangeNames: this.rangeNames(row, state.rules.cyberweapon), builtIn: true, hurtHand: false,
          ...(facts.kind === 'ranged' ? { gear: this.gunGear(row, attachmentsByWeapon(this.getInventory(characterId)).get(row.id) ?? [], this.attackGear(characterId), { ...grip, plugsInUse: hold.plugsInUse ?? 0, implant: true }) } : {}) }; // #872
      }
    } else if (row.equipped !== 1) throw new ConflictError(WEAPON_ERRORS.NOT_EQUIPPED);
    if (isShorted(row)) throw new ConflictError(WEAPON_ERRORS.SHORTED); // #601
    const facts = held(this.weaponFacts(row), by);
    const battery = facts.kind === 'ranged' ? this.batteryOfRow(row) : undefined;
    return { row, facts, jammed: InventoryService.isJammed(row.item_data), coat: coatedWith(row.item_data), round: this.nextRound(characterId, row, facts, arrowId), rangeNames: this.rangeNames(row), builtIn: implant !== undefined, hurtHand: implant === undefined && needsHurtHand(facts, grip.arms, grip.body, hold.injuries), ...(battery ? { charges: shotsLeft(row.item_data, battery) } : {}),
      ...(facts.kind === 'ranged' ? { gear: this.gunGear(row, attachmentsByWeapon(this.getInventory(characterId)).get(row.id) ?? [], this.attackGear(characterId), { ...grip, plugsInUse: hold.plugsInUse ?? 0, implant: implant !== undefined }) } : {}) };
  }

  /**
   * #604, #606 (Core PDF p.344): an attachment that is a weapon itself: what it does, the weapon it is on, and what the hands have to hold
   * (`holds`): a bayonet goes by that weapon, a launcher or shotgun under the barrel takes two whatever the gun takes. `under`: the names it has in
   * the range table, for an underbarrel only. Usable while the weapon is in hand. Null: a loose one, or an attachment that is no weapon.
   */
  private mountedWeapon(characterId: string, row: InventoryItem, rows?: readonly InventoryItem[]): { on: InventoryItem; holds: WeaponRowFacts; facts: WeaponRowFacts; usable: boolean; under?: string[] } | null {
    const item = this.attachmentItem(row);
    const melee_class = attachedMelee(item);
    const under = melee_class === undefined && readUnderbarrel(item) !== undefined;
    const on = melee_class !== undefined || under ? fittedOn(row, rows ?? this.getInventory(characterId)) : null;
    if (!on) return null;
    const usable = on.equipped === 1;
    if (melee_class !== undefined) return { on, holds: this.weaponFacts(on), facts: this.cyberweaponFacts({ melee_class }), usable };
    const weapon = underbarrelOf(item, this.gameDataService.getAll().weapons as Weapon[])?.weapon;
    const facts: WeaponRowFacts = weapon ? { ...weaponRowFacts({}, weapon as unknown as Record<string, unknown>), quality: 'standard', hands: 2 }
      : { quality: 'standard', kind: 'ranged', hands: 2, damage_missing: true };
    return { on, holds: facts, facts, usable, under: weapon ? rangeNamesOf(weapon) : [] };
  }

  /** #594: a gun on a vehicle's mount is in no hand, so a grip does not connect it; only plugs do. */
  private mountGear(row: InventoryItem, fitted: Map<string, InventoryItem[]>, gear: AttackGear, connecting: Omit<Connecting, 'implant'>): ReturnType<InventoryService['gunGear']> {
    return this.gunGear(row, fitted.get(row.id) ?? [], gear, { ...connecting, implant: true });
  }

  /** #520: what is free to hold a weapon, and the Cyberarm an extended popup shield takes up (Core PDF p.366). */
  private grip(characterId: string, hold: WeaponHold): {
    free: number; /** #533: the sides whose arm is out of use because of an injury. */ dead: ReadonlySet<Side>; /** #609: those of a Cyberarm out of order. */ hanging: ReadonlySet<Side>; /** #532: whatever they hold. */ arms: number; /** Without the shield. */ shieldless: number; armless: boolean; /** #605: arms out of use because of an injury that does not say which. */ lost: number; shieldArm: string | null; body: number | null; /** #526 */ grappling: boolean;
  } {
    const fighter = this.fighterOf(characterId);
    const states = this.cyberwareStates(characterId);
    const byHand = fighter?.driving?.plugs === true && workingPlugs(states) === 0 ? 1 : 0; // #589: the plugs went out, so a hand drives
    const busy = (fighter ? handsBusy(fighter) : 0) + byHand;
    const rows = this.getInventory(characterId);
    const shield = rows.find((r) => r.equipped === 1 && shieldRowHp(r) !== null);
    const option = shield && heldIn(shield.item_data);
    const off = this.armsOff(characterId, rows, states);
    const arms = handsFree(states, false, hold.injuries, off);
    const { sides: dead, unsided: lost } = deadArms(hold.injuries);
    const hanging = InventoryService.hangingArms(states);
    const holder = option && states.find((s) => s.id === option);
    const inTheWay = shield !== undefined && !(holder && InventoryService.inDeadArm({ dead, hanging }, holder)); // #533: that arm counts once
    return {
      free: Math.max(0, handsFree(states, inTheWay, hold.injuries, off) - busy),
      dead,
      hanging,
      arms,
      shieldless: Math.max(0, arms - busy),
      armless: arms === 0,
      lost,
      grappling: fighter?.grapple != null,
      shieldArm: (holder && holder.parentKey) || null,
      body: hold.body,
    };
  }

  /** The sides whose Cyberarm was taken off whole (#546). */
  private armsOff(characterId: string, rows: readonly InventoryItem[], states: readonly CyberwareState[]): Side[] {
    return rows.flatMap((r) => {
      const link = r.item_category === 'cyberware' ? this.looseArmOf(characterId, r) : null;
      return link?.arm === r.id && !states.some((s) => s.installed && s.side === link.side && limbKindOf(s.name) === 'arm') ? [link.side] : [];
    });
  }

  /** #533: built into an arm that an injury put out of use; #609: or in a glove over a Cyberarm that hangs there. */
  private static inDeadArm({ dead, hanging }: { dead: ReadonlySet<Side>; hanging: ReadonlySet<Side> }, { side, rules, wornIn }: Pick<CyberwareState, 'rules' | 'side' | 'wornIn'>): boolean {
    return side !== null && (dead.has(side) || (wornIn !== undefined && hanging.has(side))) && rules.hosts?.some((h) => limbKindOf(h) === 'arm') === true;
  }

  /** Why the character cannot use this weapon as things are; `implant`: what it is built into or held by. */
  private static gripProblem(grip: ReturnType<InventoryService['grip']>, facts: WeaponRowFacts, implant: Pick<CyberwareState, 'parentKey' | 'rules' | 'side' | 'wornIn'> | undefined): string | null {
    if (implant) {
      if (InventoryService.inDeadArm(grip, implant)) return CLOSE_ERRORS.HANDS;
      if (grip.shieldArm !== null && implant.parentKey === grip.shieldArm) return CLOSE_ERRORS.SHIELD_ARM;
      return grip.armless && implant.rules.hosts?.some((h) => limbKindOf(h) === 'arm') ? CLOSE_ERRORS.HANDS : null;
    }
    if (grip.grappling && !canHold(facts, 1, grip.body)) return GRAPPLE_ERRORS.TWO_HANDED;
    return canHold(facts, grip.free, grip.body) ? null : CLOSE_ERRORS.HANDS;
  }

  /** #532: the hands there are, whatever they hold. */
  arms(characterId: string, injuries: WeaponHold['injuries']): number {
    return this.grip(characterId, { injuries, body: null }).arms;
  }

  /** #526: hands that hold nothing the app knows to take one: a shield, the other side of a Grapple, a body. A weapon can be let go. */
  freeHands(characterId: string, injuries: WeaponHold['injuries']): number {
    return this.grip(characterId, { injuries, body: null }).free;
  }

  /** #271: a burst: that many rounds out of the magazine, which may be several rows. Inside the attack unit. */
  useRounds(characterId: string, weapon: InventoryItem, count: number): void {
    let left = count;
    for (const row of loadedRows(this.getInventory(characterId), weapon.id)) {
      const rounds = Math.min(left, roundsOf(row));
      if (rounds > 0) this.removeRounds(characterId, row, rounds);
      left -= rounds;
    }
    if (left > 0) throw new ConflictError(tooFewText(count));
  }

  /** One round is fired (#553, #522), or one grenade of a stack thrown (#497). A Basic Arrow is found again (p.175). Inside the attack unit. */
  useRound(characterId: string, round: InventoryItem): void {
    const price = this.removeRounds(characterId, round, 1);
    if (isBasicAmmo(round.item_name) && ownValue(parseJsonObject(round.item_data), 'ammo_type') === 'arrow') this.addRounds(characterId, round, 1, price, { [FIRED_KEY]: true });
  }

  // ── Magazines (#522, Core PDF p.170-171, p.175) ──

  private isLooseRow(characterId: string, row: InventoryItem): boolean {
    return isLoose(row, this.getInventory(characterId));
  }

  /** #604: `rows`: the character's inventory, or its attachments by weapon when many weapons are read. */
  private feedOfRow(row: Pick<InventoryItem, 'id' | 'item_key'>, rows: InventoryItem[] | Map<string, InventoryItem[]>): Feed | null {
    const hit = this.gameDataService.getItemByKey(row.item_key);
    if (hit?.catalogCategory === 'weapon-attachments') return underbarrelOf(hit.item, this.gameDataService.getAll().weapons as Weapon[])?.feed ?? null; // #606
    if (hit?.catalogCategory === 'gear') return this.onboardOf({ item_key: row.item_key, item_category: 'gear' })?.feed ?? null; // #594
    if (hit?.catalogCategory !== 'weapons') return null;
    const on = (rows instanceof Map ? rows : attachmentsByWeapon(rows)).get(row.id) ?? [];
    return feedWith(hit.item as unknown as FitWeapon, on.map(this.attachmentItem));
  }

  /** #604: the live catalog row of an attachment. */
  attachmentItem = (row: Pick<InventoryItem, 'item_key'>): Record<string, unknown> | undefined => {
    const hit = this.gameDataService.getItemByKey(row.item_key);
    return hit?.catalogCategory === 'weapon-attachments' ? hit.item : undefined;
  };

  private ammoItem = (row: Pick<InventoryItem, 'item_key'>): Record<string, unknown> | undefined => {
    const hit = this.gameDataService.getItemByKey(row.item_key);
    return hit?.catalogCategory === 'ammunition' ? hit.item : undefined;
  };

  /** #599: the second chance that this ammunition gives a single shot. */
  private secondOf(row: Pick<InventoryItem, 'item_key'>): Pick<InventoryWeaponStatus, 'second'> {
    const { second } = readAmmoEffect(this.ammoItem(row)?.effect);
    return second ? { second } : {};
  }

  private fitsFeed(feed: Feed, row: InventoryItem): boolean {
    const item = this.ammoItem(row);
    return row.item_category === 'ammunition' && item !== undefined && roundsOf(row) > 0 && firesRound(feed, item, row.item_data);
  }

  /** The size of the magazine of each of these weapons; null: it has none, or the catalog does not say. */
  magazineSizes(rows: InventoryItem[]): (row: Pick<InventoryItem, 'id' | 'item_key'>) => number | null {
    const by = attachmentsByWeapon(rows);
    return (row) => this.feedOfRow(row, by)?.size ?? null;
  }

  // ── Battery packs (#603, Core PDF p.349-350) ──

  private batteryOfRow(row: Pick<InventoryItem, 'item_key'>): Battery | undefined {
    const hit = this.gameDataService.getItemByKey(row.item_key);
    return hit?.catalogCategory === 'weapons' ? batteryOf(hit.item) : undefined;
  }

  private catalogName = (row: Pick<InventoryItem, 'item_key'>): string => String(this.gameDataService.getItemByKey(row.item_key)?.item.name);

  /** The battery pack in an owned weapon: its shots and what is left of them; null for every other weapon. */
  batteryLeft(row: Pick<InventoryItem, 'item_key' | 'item_data'>): { left: number; shots: number } | null {
    const battery = this.batteryOfRow(row);
    return battery ? { left: shotsLeft(row.item_data, battery), shots: battery.shots } : null;
  }

  private static withCharge(itemData: string, used: number | undefined): string {
    const { [BATTERY_KEY]: _used, ...data } = parseJsonObject(itemData) ?? {};
    return JSON.stringify(used === undefined ? data : { ...data, [BATTERY_KEY]: used });
  }

  /** Whether a shot, and a jam on top of it, can be written: asked before any die. */
  chargeFits(row: Pick<InventoryItem, 'item_data'>): boolean {
    return this.jamFits({ item_data: InventoryService.withCharge(row.item_data, EXOTIC_LIMITS.shots[1]) });
  }

  /** Shots fired out of the pack, hit or miss; one weapon of a stack. The row as it is now. Inside the attack unit. */
  spendCharge(characterId: string, row: InventoryItem, count: number): InventoryItem {
    const battery = this.batteryOfRow(row);
    if (!battery || shotsLeft(row.item_data, battery) < count) throw new ConflictError(WEAPON_ERRORS.CHANGED);
    this.splitStack(characterId, row, row.equipped);
    this.setItemData(characterId, row.id, InventoryService.withCharge(row.item_data, usedAfterShots(row.item_data, battery, count)));
    return this.ownRow(characterId, row.id);
  }

  /** The Reload Action of a weapon that runs on a battery: the pack in it changes places with this one. Inside `reloadWeapon`'s transaction. */
  private swapPack(characterId: string, weapon: InventoryItem, packId: string, battery: Battery): void {
    const pack = sparePacks(this.getInventory(characterId), this.catalogName(weapon), battery).find((p) => p.row.id === packId);
    if (!pack) throw new ValidationError(BATTERY_ERRORS.NOT_A_PACK);
    if (pack.left <= shotsLeft(weapon.item_data, battery)) throw new ConflictError(BATTERY_ERRORS.NO_BETTER);
    const [inside, spare] = [weapon, pack.row].map((r) => usedAfterHours(r.item_data, battery, 0));
    const [weaponJson, packJson] = [InventoryService.withCharge(weapon.item_data, spare), InventoryService.withCharge(pack.row.item_data, inside)];
    assertItemDataCap(InventoryService.jammedItemJson({ item_data: weaponJson }));
    assertItemDataCap(packJson);
    this.splitStack(characterId, weapon, weapon.equipped);
    this.splitStack(characterId, pack.row);
    this.setItemData(characterId, weapon.id, weaponJson);
    this.setItemData(characterId, pack.row.id, packJson);
  }

  /** Every pack recharges while time passes, in its weapon or not. Inside the caller's transaction. */
  rechargePacks(characterId: string, hours: number): void {
    const used = this.getInventory(characterId).filter((r) => (isWeapon(r) || r.item_category === 'gear') && ownValue(parseJsonObject(r.item_data), BATTERY_KEY) !== undefined);
    if (used.length === 0) return;
    const weapons = this.gameDataService.getAll().weapons as Weapon[];
    for (const row of used) {
      const battery = isWeapon(row) ? this.batteryOfRow(row) : packBattery(row, weapons);
      if (battery) this.setItemData(characterId, row.id, InventoryService.withCharge(row.item_data, usedAfterHours(row.item_data, battery, hours)));
    }
  }

  /** #598: what is special about an exotic, in plain words. */
  exoticLines(row: Pick<InventoryItem, 'item_key'>): string[] {
    const hit = this.gameDataService.getItemByKey(row.item_key);
    return hit?.catalogCategory === 'weapons' ? exoticRuleLines(hit.item) : [];
  }

  /** Rounds left in the magazine; undefined for a weapon without one that is tracked. */
  roundsLeft(characterId: string, row: InventoryItem): number | undefined {
    if (row.item_category === 'cyberware') return this.roundIn(characterId, row.id) ? 1 : 0;
    const battery = this.batteryLeft(row);
    if (battery) return battery.left;
    const rows = this.getInventory(characterId);
    return this.feedOfRow(row, rows)?.size == null ? undefined : loadedRows(rows, row.id).reduce((sum, r) => sum + roundsOf(r), 0);
  }

  /** What the next shot fires: the round in the magazine or an arrow; null when the weapon's ammunition is not tracked. */
  private nextRound(characterId: string, row: InventoryItem, facts: WeaponRowFacts, arrowId: string | undefined): InventoryItem | null {
    const rows = this.getInventory(characterId);
    const feed = facts.kind === 'ranged' ? this.feedOfRow(row, rows) : null;
    if (arrowId !== undefined && feed?.size !== null) throw new ValidationError(MAGAZINE_ERRORS.NO_CHOICE);
    if (!feed) return null;
    if (feed.size !== null) {
      const [round] = loadedRows(rows, row.id);
      if (!round) throw new ConflictError(MAGAZINE_ERRORS.EMPTY);
      return round;
    }
    const choices = arrowId === undefined ? ammoChoices(feed, rows, this.ammoItem) : [];
    if (choices.length > 1) throw new ValidationError(MAGAZINE_ERRORS.CHOOSE_ARROW);
    const arrow = rows.find((r) => r.id === (arrowId ?? choices[0]?.item_id));
    if (!arrow || !this.fitsFeed(feed, arrow) || !isLoose(arrow, rows)) throw new ConflictError(MAGAZINE_ERRORS.NO_ARROW);
    return arrow;
  }

  private copyRow(characterId: string, row: InventoryItem, itemJson: string, quantity: number, price: number | null): void {
    this.db.getDatabase().prepare(`
      INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
    `).run(uuidv4(), characterId, row.item_key, row.item_name, row.item_category, itemJson, quantity, price, row.acquired_at);
  }

  /**
   * Takes rounds out of an ammunition row and returns what one of them cost, rounded down; an opened lot keeps the rest of its
   * price, so splitting a lot never adds to what was paid for it.
   */
  private removeRounds(characterId: string, row: InventoryItem, rounds: number): number | null {
    const data = parseJsonObject(row.item_data);
    const per = ownValue(data, 'rounds_per_unit');
    if (!isLotRounds(per) || rounds > roundsOf(row)) throw new ConflictError(WEAPON_ERRORS.CHANGED);
    const price = row.purchase_price === null ? null : Math.floor(row.purchase_price / per);
    const part = rounds % per;
    const whole = row.quantity - Math.ceil(rounds / per); // lots nobody touched
    const db = this.db.getDatabase();
    const opened = part === 0 ? null : {
      json: JSON.stringify({ ...data, rounds_per_unit: per - part }), price: price === null ? null : row.purchase_price! - price * part,
    };
    if (whole > 0) {
      db.prepare('UPDATE character_inventory SET quantity = ? WHERE id = ? AND character_id = ?').run(whole, row.id, characterId);
      if (opened) this.copyRow(characterId, row, opened.json, 1, opened.price);
    } else if (opened) {
      db.prepare('UPDATE character_inventory SET quantity = 1, item_data = ?, purchase_price = ? WHERE id = ? AND character_id = ?')
        .run(opened.json, opened.price, row.id, characterId);
    } else this.deleteRow(characterId, row.id);
    return price;
  }

  /** Puts single rounds of the row's ammunition into the inventory, marked as `mark` says, onto a row that is the same in everything. */
  private addRounds(characterId: string, row: InventoryItem, rounds: number, price: number | null, mark: Record<string, unknown>): void {
    const { [IN_WEAPON_KEY]: _weapon, [FIRED_KEY]: _fired, [IN_CYBERWARE_KEY]: _implant, ...data } = parseJsonObject(row.item_data) ?? {};
    const itemJson = JSON.stringify({ ...data, rounds_per_unit: 1, ...mark });
    const same = this.getInventory(characterId).find((r) => r.item_key === row.item_key && r.purchase_price === price && r.item_data === itemJson);
    if (same) this.db.getDatabase().prepare('UPDATE character_inventory SET quantity = quantity + ? WHERE id = ? AND character_id = ?').run(rounds, same.id, characterId);
    else this.copyRow(characterId, row, itemJson, rounds, price);
  }

  /** Every round of the weapon lies loose in the inventory again; how many. Inside the caller's transaction. */
  private emptyMagazine(characterId: string, weaponId: string, but?: InventoryItem): number {
    const out = loadedRows(this.getInventory(characterId), weaponId).filter((r) => but === undefined || ammoKey(r) !== ammoKey(but));
    for (const row of out) this.addRounds(characterId, row, roundsOf(row), this.removeRounds(characterId, row, roundsOf(row)), {});
    return out.length;
  }

  /**
   * The Reload Action (Core PDF p.170-171): the magazine is filled with one ammunition, the one `itemId` is a row of, from everything
   * the character has of it. Other rounds in it go back to the inventory; without `itemId` it is only emptied. The Action is the caller's.
   * #602 (p.349-350): a weapon whose text asks for more Actions is only begun until the last of them. `scope`: where Actions count now
   * (`CombatService.actionScope`); null: nobody counts them, so it is done at once.
   */
  reloadWeapon(characterId: string, weaponId: string, itemId: string | null, scope: string | null = null): { items: InventoryItem[]; loaded: boolean; reload?: { done: number; of: number } } {
    return this.db.getDatabase().transaction(() => {
      const weapon = this.ownRow(characterId, weaponId);
      const on = isWeapon(weapon) ? weapon : fittedOn(weapon, this.getInventory(characterId)); // #606: an underbarrel is where its gun is
      if (!isWeapon(weapon)) { // what is in one comes out, whatever the catalog says of it by now
        const known = on !== null && readUnderbarrel(this.attachmentItem(weapon)) !== undefined;
        const onboard = itemId !== null && onVehicle(weapon, this.getInventory(characterId)) !== null && this.onboardOf(weapon) !== null; // #594
        const unloads = itemId === null && (weapon.item_category === 'weapon-attachments' || weapon.item_category === 'gear') && loadedRows(this.getInventory(characterId), weaponId).length > 0;
        if (!known && !onboard && !unloads) throw new NotFoundError('Inventory item');
      }
      if (on && isDropped(parseJsonObject(on.item_data))) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
      const battery = this.batteryOfRow(weapon);
      if (battery && itemId !== null) {
        this.swapPack(characterId, weapon, itemId, battery);
        return { items: this.getInventory(characterId), loaded: true };
      }
      if (battery && loadedRows(this.getInventory(characterId), weaponId).length === 0) throw new ConflictError(BATTERY_ERRORS.STAYS);
      if (itemId === null) { // never asks the catalog, which may have changed
        if (this.emptyMagazine(characterId, weaponId) === 0) throw new ConflictError(MAGAZINE_ERRORS.NOTHING_IN);
        this.dropReload(characterId, weaponId);
        return { items: this.getInventory(characterId), loaded: false };
      }
      const feed = this.feedOfRow(weapon, this.getInventory(characterId));
      if (!feed) throw new ConflictError(MAGAZINE_ERRORS.UNTRACKED);
      if (feed.size === null) throw new ValidationError(MAGAZINE_ERRORS.NO_MAGAZINE);
      const chosen = this.ownRow(characterId, itemId);
      if (!this.fitsFeed(feed, chosen)) throw new ValidationError(MAGAZINE_ERRORS.WRONG_ITEM);
      if (!this.isLooseRow(characterId, chosen)) throw new ConflictError(isFired(chosen.item_data) ? MAGAZINE_ERRORS.FIRED : MAGAZINE_ERRORS.LOADED);
      let room = feed.size - loadedRows(this.getInventory(characterId), weaponId).reduce((sum, r) => sum + (ammoKey(r) === ammoKey(chosen) ? roundsOf(r) : 0), 0);
      if (room <= 0) throw new ConflictError(MAGAZINE_ERRORS.FULL);
      const [of, done] = [reloadActions(this.firedItem(weapon)), reloadBegun(weapon.item_data, scope, ammoKey(chosen)) + 1];
      if (scope !== null && done < of) { // nothing moves yet
        const itemJson = JSON.stringify({ ...parseJsonObject(weapon.item_data), [RELOAD_KEY]: { with: ammoKey(chosen), done, at: scope } });
        assertItemDataCap(InventoryService.jammedItemJson({ item_data: itemJson })); // it can still jam
        this.splitStack(characterId, weapon, weapon.equipped);
        this.setItemData(characterId, weaponId, itemJson);
        return { items: this.getInventory(characterId), loaded: false, reload: { done, of } };
      }
      this.emptyMagazine(characterId, weaponId, chosen);
      const rows = this.getInventory(characterId);
      assertItemDataCap(JSON.stringify({ ...parseJsonObject(chosen.item_data), [IN_WEAPON_KEY]: weaponId }));
      this.splitStack(characterId, weapon, weapon.equipped); // each weapon has its own magazine
      for (const row of rows.filter((r) => ammoKey(r) === ammoKey(chosen) && this.fitsFeed(feed, r) && isLoose(r, rows))) {
        const rounds = Math.min(room, roundsOf(row));
        if (rounds === 0) break;
        this.addRounds(characterId, row, rounds, this.removeRounds(characterId, row, rounds), { [IN_WEAPON_KEY]: weaponId });
        room -= rounds;
      }
      this.dropReload(characterId, weaponId);
      return { items: this.getInventory(characterId), loaded: true };
    })();
  }

  // ── Attachments (#604, Core PDF p.343-345) ──

  /** The link goes, and what is in the attachment itself. Inside the caller's transaction. */
  private takeOff(characterId: string, attachment: InventoryItem): void {
    this.emptyMagazine(characterId, attachment.id);
    this.setItemData(characterId, attachment.id, withoutKey(attachment.item_data, ATTACHED_KEY));
  }

  /** A weapon of the character that can be worked on: here, and not part of an implant. Or cyberware with a gun that takes an attachment or has one on it (#872). */
  private workbench(characterId: string, weaponId: string): InventoryItem {
    const weapon = this.ownRow(characterId, weaponId);
    if (weapon.item_category === 'cyberware') {
      const state = this.cyberwareStates(characterId).find((s) => s.id === weaponId);
      if (state?.rules.takes === undefined && !attachmentsByWeapon(this.getInventory(characterId)).has(weaponId)) throw new NotFoundError('Inventory item');
      if (state?.covered) throw new ConflictError(WORN_ERRORS.COVERED);
      return weapon;
    }
    if (!this.isHandWeapon(weapon)) throw new NotFoundError('Inventory item');
    if (this.holderOf(characterId, weapon)) throw new ConflictError(FIT_ERRORS.BUILT_IN);
    this.assertNotTaken(characterId, weapon.item_data);
    if (isDropped(parseJsonObject(weapon.item_data))) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
    return weapon;
  }

  /** The magazine comes off with the rounds in it. */
  private changeClip(characterId: string, weaponId: string): void {
    this.emptyMagazine(characterId, weaponId);
    this.dropReload(characterId, weaponId);
  }

  /** Fits an attachment to a weapon: one of a stack of each. Every refusal comes before the first write; time and place are the caller's. */
  attach(characterId: string, weaponId: string, itemId: string): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const weapon = this.workbench(characterId, weaponId);
      const attachment = this.ownRow(characterId, itemId);
      const rows = this.getInventory(characterId);
      if (attachment.item_category !== 'weapon-attachments') throw new ValidationError(FIT_ERRORS.NO_ATTACHMENT);
      if (fittedOn(attachment, rows)) throw new ConflictError(FIT_ERRORS.FITTED);
      const hit = this.gameDataService.getItemByKey(weapon.item_key);
      const item = this.attachmentItem(attachment);
      const fitted = attachmentsByWeapon(rows).get(weaponId) ?? [];
      const implant = weapon.item_category === 'cyberware' ? this.cyberwareStates(characterId).find((s) => s.id === weaponId) : undefined;
      if (implant?.destroyed) throw new ConflictError(CYBERWEAPON_ERRORS.BROKEN);
      const problem = implant ? implantFitProblem(implant.rules.takes, item, fitted.length)
        : fitProblem(hit?.catalogCategory === 'weapons' ? hit.item as unknown as FitWeapon : undefined, item, fitted.map(this.attachmentItem));
      if (problem !== null) throw new ConflictError(problem);
      const itemJson = JSON.stringify({ ...parseJsonObject(attachment.item_data), [ATTACHED_KEY]: weaponId });
      assertItemDataCap(itemJson);
      if (isClip(item)) this.changeClip(characterId, weaponId);
      this.splitStack(characterId, this.ownRow(characterId, weaponId), weapon.equipped);
      this.splitStack(characterId, attachment);
      this.setItemData(characterId, itemId, itemJson);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** Takes an attachment off its weapon; what the catalog says of it is never a reason against that. */
  detach(characterId: string, weaponId: string, itemId: string): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      this.workbench(characterId, weaponId);
      const attachment = this.ownRow(characterId, itemId);
      if (fittedOn(attachment, this.getInventory(characterId))?.id !== weaponId) throw new ConflictError(FIT_ERRORS.NOT_ON_IT);
      const item = this.attachmentItem(attachment);
      if (!item || isClip(item)) this.changeClip(characterId, weaponId);
      this.takeOff(characterId, attachment);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** #602: a begun reload is lost. Reads the row again, so whatever was written to it meanwhile (a jam) stays. */
  dropReload(characterId: string, weaponId: string): void {
    const row = this.getInventory(characterId).find((r) => r.id === weaponId);
    if (row && ownValue(parseJsonObject(row.item_data), RELOAD_KEY) !== undefined) this.setItemData(characterId, weaponId, withoutKey(row.item_data, RELOAD_KEY));
  }
  /** Those begun where Actions were counted as `scope`. */
  dropReloads(characterId: string, scope: string): void {
    for (const row of this.getInventory(characterId)) if ((isWeapon(row) || row.item_category === 'gear') && reloadBegun(parseJsonObject(row.item_data), scope) > 0) this.dropReload(characterId, row.id);
  }

  /** #602 (Core PDF p.349): the biometric key of a weapon that has one is set to the character, or to nobody. No Action, the table's word. */
  setBiometricKey(characterId: string, weaponId: string, on: boolean): { items: InventoryItem[] } {
    return this.db.getDatabase().transaction(() => {
      const row = this.ownRow(characterId, weaponId);
      if (!isWeapon(row)) throw new NotFoundError('Inventory item');
      if (!on) {
        if (ownValue(parseJsonObject(row.item_data), BIOMETRIC_KEY) !== undefined) this.setItemData(characterId, weaponId, withoutKey(row.item_data, BIOMETRIC_KEY));
        return { items: this.getInventory(characterId) };
      }
      if (!this.weaponFacts(row).own?.needsKey) throw new ValidationError(EXOTIC_ERRORS.NO_KEY);
      this.assertNotTaken(characterId, row.item_data);
      if (outOfHand(row.item_data).dropped) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND);
      const itemJson = JSON.stringify({ ...parseJsonObject(row.item_data), [BIOMETRIC_KEY]: true });
      assertItemDataCap(InventoryService.jammedItemJson({ item_data: itemJson }));
      this.splitStack(characterId, row, row.equipped);
      this.setItemData(characterId, weaponId, itemJson);
      return { items: this.getInventory(characterId) };
    })();
  }

  /** The Basic Arrows that were shot are found again: the fight is over (p.175). */
  gatherArrows(characterId: string): void {
    this.db.getDatabase().transaction(() => {
      for (const row of this.getInventory(characterId)) {
        if (isFired(row.item_data) && roundsOf(row) > 0) this.addRounds(characterId, row, roundsOf(row), this.removeRounds(characterId, row, roundsOf(row)), {});
      }
    })();
  }

  /** #497: a grenade that can be thrown: bought as one, a live catalog row says so, and not loaded into an implant. */
  private isGrenade(characterId: string, row: InventoryItem): boolean {
    const data = parseJsonObject(row.item_data);
    if (ownValue(data, 'ammo_type') !== 'grenade' || ownValue(data, 'rounds_per_unit') !== 1 || !this.isLooseRow(characterId, row)) return false;
    const hit = this.gameDataService.getItemByKey(row.item_key);
    const types = hit?.catalogCategory === 'ammunition' ? ownValue(hit.item, 'compatible_ammo_types') : undefined;
    return Array.isArray(types) && types.includes('grenade');
  }

  /** A thrown grenade does what it does out of a launcher (Core PDF p.177), so its dice are those of the catalog's one (#252). */
  grenadeFacts(): WeaponRowFacts {
    const launcher = namedWeapon(this.gameDataService.getAll().weapons as Weapon[], 'Grenade Launcher');
    const damage = launcher && weaponRowFacts(null, { ...launcher }).damage;
    return { quality: 'standard', kind: 'thrown', skill: 'Athletics', ...(damage === undefined ? { damage_missing: true as const } : { damage }) };
  }

  /**
   * #497: one unit of the row leaves the hand; the rest of a stack stays equipped. It lies somewhere until it is picked up (#521).
   * Returns the row as it is now. Inside the attack unit.
   */
  throwWeapon(characterId: string, row: InventoryItem, taker?: string): InventoryItem {
    this.splitStack(characterId, row, row.equipped);
    this.fold(characterId, row.id);
    const itemJson = JSON.stringify({ ...parseJsonObject(row.item_data), [DROPPED_KEY]: true, ...(taker ? { [TAKEN_KEY]: taker } : {}) });
    // Left out when it would not leave room for the jam of a Poor weapon; what somebody took is never still there (#526)
    if (taker || !exceedsItemDataCap(InventoryService.jammedItemJson({ item_data: itemJson }))) this.setItemData(characterId, row.id, itemJson);
    return this.ownRow(characterId, row.id);
  }

  /** #521: an equipped weapon or shield in a hand: nothing that is part of an arm, and no other row. */
  private heldRow(characterId: string, id: string): InventoryItem | undefined {
    const row = this.getInventory(characterId).find((r) => r.id === id);
    return row && row.equipped === 1 && (this.isHandWeapon(row) || shieldRowHp(row) !== null) && !this.holderOf(characterId, row) ? row : undefined;
  }

  isHeld(characterId: string, id: string): boolean {
    return this.heldRow(characterId, id) !== undefined;
  }

  /** #521: the item is shot out of the hand, or somebody takes it (#526); its name. Inside the attack unit, which has just checked `isHeld`. */
  dropHeld(characterId: string, id: string, taker?: string): string {
    const row = this.heldRow(characterId, id);
    if (!row) throw new ConflictError(AIM_ERRORS.NOT_HELD);
    this.throwWeapon(characterId, row, taker);
    return InventoryService.weaponName(row.item_name);
  }

  /** #533: what falls when the hand on this side is lost to an injury, which is in `hold` already; their names. Inside the unit of the hit. */
  dropFromHand(characterId: string, hold: WeaponHold, side: InjurySide | undefined): string[] {
    const arms = this.grip(characterId, hold).arms;
    // In the order of `getWeaponStatus`, so that the first weapon is the first one the player sees
    const held = (this.db.getDatabase().prepare('SELECT * FROM character_inventory WHERE character_id = ? AND equipped = 1 ORDER BY acquired_at, id').all(characterId) as InventoryItem[])
      .filter((r) => this.isHeld(characterId, r.id));
    const weapons = held.filter(isWeapon).map((r) => {
      const facts = this.weaponFacts(r);
      return { id: r.id, oneHanded: canHold(facts, 1, hold.body), holdable: canHold(facts, arms, hold.body) };
    });
    return whatFalls(weapons, held.find((r) => shieldRowHp(r) !== null)?.id, side, arms).map((id) => this.dropHeld(characterId, id));
  }

  /** #526: the character's own item, in the hands of `taker`. */
  isTakenBy(characterId: string, id: string, taker: string): boolean {
    const row = this.getInventory(characterId).find((r) => r.id === id);
    return row !== undefined && row.equipped !== 1 && takenBy(row.item_data) === taker;
  }

  /** #526: won back, so it is in hand; its name. Inside the unit that has checked `isTakenBy`. */
  takeBack(characterId: string, id: string): string {
    const row = this.ownRow(characterId, id);
    this.db.getDatabase().prepare('UPDATE character_inventory SET equipped = 1, slot = ?, item_data = ? WHERE id = ? AND character_id = ?')
      .run(shieldRowHp(row) ? 'shield' : row.slot, inHandAgain(row.item_data), id, characterId);
    return InventoryService.weaponName(row.item_name);
  }

  /** #526: whether any shield is in the way of taking a person in front, a broken or popped-out one too. */
  hasShieldOut(characterId: string): boolean {
    return this.equippedShield(characterId) !== undefined;
  }

  /** #521: on the ground, so that taking it is an Action. */
  isOnTheGround(characterId: string, id: string): boolean {
    const row = this.getInventory(characterId).find((r) => r.id === id);
    return row !== undefined && isDropped(parseJsonObject(row.item_data));
  }

  /** True when the row's item_data with `jammed: true` stays within the 4 KB cap. */
  jamFits(row: Pick<InventoryItem, 'item_data'>): boolean {
    return !exceedsItemDataCap(InventoryService.jammedItemJson(row));
  }

  /**
   * Store a jam (#470, Poor Quality weapon on a Critical Failure, Core Rulebook PDF p.343) on one unit of the row and
   * return the id of the jammed row. No own transaction: it runs inside the attack unit, and any throw rolls it back.
   * A stack (quantity > 1) splits: a guarded `quantity - 1` UPDATE that must change exactly one row, then a copy with
   * quantity 1, `jammed: true` and the original's equipped/slot (weapons have no hand slot). A single unit is marked in
   * place. Over the 4 KB item_data cap -> ConflictError, never a silent skip.
   */
  markJammed(characterId: string, row: InventoryItem): string {
    const itemJson = InventoryService.jammedItemJson(row);
    if (exceedsItemDataCap(itemJson)) throw new ConflictError(WEAPON_ERRORS.JAM_TOO_LARGE);
    const db = this.db.getDatabase();
    if (row.quantity > 1) {
      const split = db.prepare(`UPDATE character_inventory SET quantity = quantity - 1
                                WHERE id = ? AND character_id = ? AND quantity > 1`).run(row.id, characterId);
      if (split.changes !== 1) throw new ConflictError(WEAPON_ERRORS.CHANGED);
      const id = uuidv4();
      db.prepare(`INSERT INTO character_inventory
        (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`)
        .run(id, characterId, row.item_key, row.item_name, row.item_category, itemJson, row.purchase_price,
          row.acquired_at, row.equipped, row.slot ?? null);
      return id;
    }
    const marked = db.prepare('UPDATE character_inventory SET item_data = ? WHERE id = ? AND character_id = ?')
      .run(itemJson, row.id, characterId);
    if (marked.changes !== 1) throw new ConflictError(WEAPON_ERRORS.CHANGED);
    return row.id;
  }

  /**
   * Clear a jam (#470, an Action, no check; Core Rulebook PDF p.343). Weapon rows only (armor and shields -> 404);
   * deletes only the own `jammed` key and writes only when it was present; every other key is kept as stored.
   */
  clearJam(characterId: string, inventoryId: string): ClearJamResult {
    return this.db.getDatabase().transaction(() => {
      const row = this.db.getDatabase()
        .prepare(`SELECT id, item_name, item_data FROM character_inventory WHERE id = ? AND character_id = ?
                  AND item_category IN ('weapon', 'weapons')`)
        .get(inventoryId, characterId) as Pick<InventoryItem, 'id' | 'item_name' | 'item_data'> | undefined;
      if (!row) throw new NotFoundError('Inventory item');
      const data = parseJsonObject(row.item_data);
      if (isDropped(data)) throw new ConflictError(MAGAZINE_ERRORS.ON_THE_GROUND); // #521, #526
      const wasJammed = ownValue(data, 'jammed') === true;
      if (data !== null && Object.hasOwn(data, 'jammed')) {
        delete data.jammed;
        this.db.getDatabase()
          .prepare('UPDATE character_inventory SET item_data = ? WHERE id = ? AND character_id = ?')
          .run(JSON.stringify(data), row.id, characterId);
      }
      return { inventory_id: row.id, name: InventoryService.weaponName(row.item_name), was_jammed: wasJammed };
    })();
  }

  /** An item name as the app shows it: cleaned and capped. */
  static weaponName(name: string): string {
    return capCodePoints(stripInvisible(name).trim(), MAX_WEAPON_NAME).trim();
  }

  /**
   * The character's weapon rows (#470) and working cyberweapons (#552): at most 100, the usable ones first (grenades after weapons in hand), then
   * acquired_at, id. Names cleaned and capped. A weapon in an implant is usable while the implant works.
   */
  getWeaponStatus(characterId: string, hold: WeaponHold, scope: string | null = null): InventoryWeaponStatus[] {
    const grip = this.grip(characterId, hold);
    const rows = this.db.getDatabase()
      .prepare(`SELECT * FROM character_inventory WHERE character_id = ? AND item_category IN ('weapon', 'weapons', 'cyberware', 'ammunition', 'weapon-attachments', 'gear')
                AND quantity >= 1 ORDER BY acquired_at, id`)
      .all(characterId) as InventoryItem[];
    const states = new Map(this.cyberwareStates(characterId).map((s) => [s.id, s]));
    const all = this.getInventory(characterId);
    const listed = rows.flatMap((row): { row: InventoryItem; implant?: CyberwareState; usable: boolean; mounted?: NonNullable<ReturnType<InventoryService['mountedWeapon']>>; /** #594 */ on?: { vehicle: InventoryItem; seat: GunPlace['seat'] }; onboard?: NonNullable<ReturnType<InventoryService['onboardOf']>> }[] => {
      if (row.item_category === 'gear') {
        const on = gunSeat(row, all);
        const onboard = on && this.onboardOf(row);
        return onboard ? [{ row, usable: false, on, onboard }] : [];
      }
      if (row.item_category === 'weapon-attachments') {
        const mounted = this.mountedWeapon(characterId, row, rows);
        // #606: one under a gun on the ground is not reloaded, and the row of the gun says where it is
        return mounted && !(mounted.under && isDropped(parseJsonObject(mounted.on.item_data))) ? [{ row, usable: mounted.usable, mounted }] : [];
      }
      if (row.item_category === 'ammunition') return this.isGrenade(characterId, row) ? [{ row, usable: true }] : [];
      if (isWeapon(row) && !this.isHandWeapon(row)) return []; // #609
      const on = gunSeat(row, all);
      if (on) return [{ row, usable: false, on }];
      const implant = states.get(row.item_category === 'cyberware' ? row.id : heldIn(row.item_data) ?? '');
      const works = implant?.working === true && !implant.medicalGrade;
      if (row.item_category === 'cyberware' && !(works && implant.rules.cyberweapon)) return [];
      return [{ row, implant, usable: implant ? works : row.equipped === 1 }];
    });
    // Grenades never push a weapon in hand off the list, and the gun comes before what is on it (#604)
    const order = (l: (typeof listed)[number]) => (l.row.item_category === 'ammunition' ? 2 : l.on ? 1 : !l.usable ? 3 : l.mounted ? 1 : 0);
    listed.sort((a, b) => order(a) - order(b));
    const fitted = attachmentsByWeapon(all);
    const choices = new Map<string, AmmoChoice[]>(); // the same for every weapon that is fed the same
    const fitting = (feed: Feed): AmmoChoice[] => {
      const key = JSON.stringify([feed.type, feed.also, feed.only]);
      if (!choices.has(key)) choices.set(key, ammoChoices(feed, all, this.ammoItem).map((c) => ({ ...c, name: InventoryService.weaponName(c.name), ...this.secondOf(all.find((r) => r.id === c.item_id)!) })));
      return choices.get(key)!;
    };
    /** #522: what is in the weapon, and what could be. */
    const magazine = (row: InventoryItem): Partial<InventoryWeaponStatus> => {
      const battery = this.batteryOfRow(row);
      if (battery) { // #603
        const { loads, ...pack } = batteryStatus(row.item_data, this.catalogName(row), battery, all);
        return { ...pack, loads: loads.map((l) => ({ ...l, name: InventoryService.weaponName(l.name) })), ...(pack.rounds.count === 0 ? { empty: true as const } : {}) };
      }
      const feed = this.feedOfRow(row, fitted);
      const inside = loadedRows(all, row.id);
      const loaded = inside.length > 0 ? { loaded: InventoryService.weaponName(ammoName(inside[0])), ...(isShell(inside[0]) ? { shell: true as const } : {}) } : {};
      const rounds = { count: inside.reduce((sum, r) => sum + roundsOf(r), 0), size: feed?.size ?? null };
      // Rounds in a weapon the catalog no longer gives a magazine can still be taken out
      if (!feed || feed.size === null) return { ...(feed ? { arrows: fitting(feed) } : { untracked: true as const }), ...(rounds.count > 0 ? { rounds, ...loaded } : {}) };
      const of = scope === null ? 1 : reloadActions(this.firedItem(row));
      const done = of > 1 ? reloadBegun(row.item_data, scope) : 0;
      const begun = done > 0 ? all.find((r) => r.item_category === 'ammunition' && reloadBegun(row.item_data, scope, ammoKey(r)) > 0) : undefined;
      const reload = of > 1 ? { reload: { done: begun ? Math.min(done, of - 1) : 0, of, ...(begun ? { with: InventoryService.weaponName(ammoName(begun)) } : {}) } } : {};
      return { rounds, ...reload, loads: fitting(feed), ...loaded, ...(rounds.count === 0 ? { empty: true as const } : this.secondOf(inside[0])) };
    };
    const handHurt = hurtHands(hold.injuries) > 0;
    const gear = this.attackGear(characterId);
    return listed.slice(0, MAX_WEAPON_STATUS_ROWS).map(({ row, implant, usable, mounted, on, onboard }) => {
      const own = row.item_category === 'cyberware';
      const grenade = row.item_category === 'ammunition';
      const facts = own ? this.cyberweaponFacts(implant!.rules.cyberweapon!) : grenade ? this.grenadeFacts() : mounted?.facts ?? onboard?.facts ?? this.weaponFacts(row);
      const where = [mounted?.on.item_name, own ? null : implant?.name, implant?.side && sideText(implant.side)].filter(Boolean).join(', ');
      const coat = coatedWith(row.item_data);
      const round = own && implant!.rules.holds?.what === 'round' ? this.roundIn(characterId, row.id) ?? null : undefined;
      const out: InventoryWeaponStatus = {
        inventory_id: row.id,
        name: InventoryService.weaponName(row.item_name) + (where ? ` (${InventoryService.weaponName(where)})` : grenade ? ' (grenade)' : ''),
        quality: facts.quality,
        jammed: !own && !mounted && InventoryService.isJammed(row.item_data),
        ...(!own && isShorted(mounted?.under ? mounted.on : row) ? { shorted: true as const } : {}),
        equipped: usable,
        quantity: row.quantity,
        ...(!usable && !mounted ? outOfHand(row.item_data) : {}), // #604: the row of the gun says where a bayonet is
        ...(mounted ? { attached: true as const } : {}),
        ...(on ? { vehicle: { item: on.vehicle.id, name: vehicleLabel(on.vehicle.item_name), seat: on.seat, ...(onboard ? { facing: facingOf(row.item_data, onboard.spec) } : {}) } } : {}),
        ...(grenade ? { grenade: true as const, ...this.secondOf(row) } : {}),
        ...(implant ? { cyberweapon: true as const } : {}),
        ...(coat !== null ? { coated_with: coat } : !on && (!mounted || usable) && this.isLightBlade(characterId, row, implant, rows) ? { coatable: true as const } : {}),
        ...(round ? { loaded: InventoryService.weaponName(round.item_name), ...this.secondOf(round) } : round === null ? { empty: true as const, loads: this.loadsFor(characterId, implant!.rules.holds!) } : {}),
      };
      if (!grenade && facts.kind === 'ranged') Object.assign(out, own ? {} : magazine(row), onboard ? {} : on ? this.mountGear(row, fitted, gear, { ...grip, plugsInUse: hold.plugsInUse ?? 0 }) : this.gunGear(mounted?.on ?? row, fitted.get(mounted?.on.id ?? row.id) ?? [], gear, { ...grip, plugsInUse: hold.plugsInUse ?? 0, implant: implant !== undefined }));
      const problem = usable ? InventoryService.gripProblem(grip, mounted?.holds ?? facts, implant) : on?.seat === 'passenger' && grip.armless ? CLOSE_ERRORS.HANDS : null;
      if (problem !== null) out.hands_problem = problem;
      if (handHurt && !implant && !on && needsHurtHand(mounted?.holds ?? facts, grip.arms, grip.body, hold.injuries)) out.hurt_hand = true;
      if (facts.damage !== undefined) out.damage = facts.damage;
      if (facts.damage_missing) out.damage_missing = true;
      if (facts.skill !== undefined) out.skill = facts.skill;
      if (facts.kind !== undefined) out.kind = facts.kind;
      if (facts.rof !== undefined) out.rof = facts.rof;
      if (!own && facts.autofire !== undefined) out.autofire = facts.autofire;
      if (!own && facts.suppressive) out.suppressive = true;
      if (facts.no_damage) out.no_damage = true;
      if (facts.filling !== undefined) out.filling = facts.filling;
      if (facts.limits) out.limits = facts.limits;
      if (facts.burst !== undefined) out.burst = facts.burst;
      if (facts.own?.needsKey) out.key = facts.keyed ? 'set' : 'unset';
      if (facts.shell_only) out.shell_only = true;
      if (!own && facts.shells && out.untracked) out.shells = true; // nothing says what is loaded, so the player does
      if (facts.kind !== 'melee' && facts.kind !== 'thrown') out.range_names = mounted?.under ?? onboard?.rangeNames ?? this.rangeNames(row, own ? implant!.rules.cyberweapon : undefined);
      return out;
    });
  }

  /**
   * The one writer of `item_data.current_sp`: every source `pick` takes moves by `by` SP (clamped to [0, max]), each row written once with
   * all its locations (#613), so the one that was not hit keeps its own. Skips a row whose result would exceed the 4 KB item_data cap.
   */
  private changeSp(characterId: string, by: number, pick: (source: ArmorSource) => boolean): ArmorSpChange[] {
    return this.db.getDatabase().transaction(() => {
      const byRow = new Map<string, ReturnType<InventoryService['armorSourceRows']>>();
      for (const e of this.armorSourceRows(characterId)) byRow.set(e.row.id, [...(byRow.get(e.row.id) ?? []), e]);
      return [...byRow.values()].flatMap((entries): ArmorSpChange[] => {
        const { row } = entries[0];
        const parts = entries.map(({ source: s }) => ({
          loc: s.covers[0], before: s.current, max: s.max, current: pick(s) ? clampCurrentSp(s.current + by, s.max) : s.current,
        }));
        const changed = parts.filter((p) => p.current !== p.before);
        if (changed.length === 0) return [];
        const stored = JSON.stringify({ ...(parseJsonObject(row.item_data) ?? {}), current_sp: storedSp(parts) });
        // #495: whole again by itself, so nothing is left to repair
        const itemJson = parts.every((p) => p.current >= p.max) ? withoutRepair(stored)! : stored;
        // SEC: T4 — re-check the 4KB cap on the stored string
        if (exceedsItemDataCap(itemJson)) {
          console.warn('[InventoryService] armor SP not written: item_data over the size cap');
          return [];
        }
        this.db.getDatabase().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ? AND character_id = ?').run(itemJson, row.id, characterId);
        return changed.map((p) => ({
          inventory_id: row.id, name: row.item_name, ...(parts.length > 1 ? { location: p.loc } : {}), sp_before: p.before, sp_after: p.current,
        }));
      });
    })();
  }

  /** Damage got through at `loc`: every source there with SP left loses 1, or `by` (Core p.821, p.409). One transaction. */
  ablateArmor(characterId: string, loc: ArmorLocation, by = 1): ArmorSpChange[] {
    return this.changeSp(characterId, -by, (s) => s.covers.includes(loc));
  }

  /** #527: every piece of worn armor loses `by` SP, at each location it covers; cyberware armor is not worn. One transaction. */
  ablateWorn(characterId: string, by: number): ArmorSpChange[] {
    return this.changeSp(characterId, -by, (s) => s.kind === 'worn');
  }

  /**
   * Rest: installed cyberware armor recovers `amount` SP (floored, default 1) at head and body, never above max (Core p.409). Worn armor
   * is untouched. Returns what changed. One transaction.
   */
  recoverCyberwareArmor(characterId: string, amount = 1): ArmorSpChange[] {
    return this.changeSp(characterId, Math.max(0, Math.floor(safeNumber(amount))), (s) => s.kind === 'cyberware');
  }

  getTransactions(characterId: string): Transaction[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM character_transactions WHERE character_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100')
      .all(characterId) as Transaction[];
  }

  // ── Wishlist ───────────────────────────────────────────────────────────────

  /** #121: the invitations to a Night Market the GM has given the character. */
  marketInvitations(characterId: string): { id: string; name: string }[] {
    const rows = this.db.getDatabase().prepare('SELECT id, item_name, item_data FROM character_inventory WHERE character_id = ? AND quantity > 0')
      .all(characterId) as { id: string; item_name: string; item_data: string }[];
    return rows.filter((r) => isInvitation(r.item_name) && parseJsonObject(r.item_data)?.gm_granted === true).map((r) => ({ id: r.id, name: r.item_name }));
  }

  /** One invitation is handed over at the entrance, inside the caller's transaction. */
  useMarketInvitation(characterId: string, inventoryId: string): void {
    const db = this.db.getDatabase();
    const left = db.prepare('UPDATE character_inventory SET quantity = quantity - 1 WHERE id = ? AND character_id = ? AND quantity > 1').run(inventoryId, characterId).changes;
    if (left === 0) db.prepare('DELETE FROM character_inventory WHERE id = ? AND character_id = ?').run(inventoryId, characterId);
  }

  getWishlist(characterId: string): WishlistItem[] {
    return this.db.getDatabase()
      .prepare('SELECT * FROM character_wishlist WHERE character_id = ? ORDER BY added_at DESC')
      .all(characterId) as WishlistItem[];
  }

  addWishlistItem(characterId: string, itemKey: string): WishlistItem {
    // Server derives item_name and item_data — never trust client-supplied values
    const result = this.gameDataService.getItemByKey(itemKey);
    if (!result) throw new NotFoundError('Catalog item');

    // SEC: T4 — enforce 4KB cap on item_data JSON
    const itemJson = JSON.stringify(result.item);
    assertItemDataCap(itemJson);

    const itemName = typeof result.item.name === 'string' ? result.item.name : itemKey;
    const now = new Date().toISOString();
    const id = uuidv4();

    // UNIQUE(character_id, item_key) — duplicate adds are silently ignored
    this.db.getDatabase().prepare(`
      INSERT OR IGNORE INTO character_wishlist (id, character_id, item_key, item_name, item_data, added_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, characterId, itemKey, itemName, itemJson, now);

    // Return the row (may be pre-existing if already wishlisted)
    const row = this.db.getDatabase()
      .prepare('SELECT * FROM character_wishlist WHERE character_id = ? AND item_key = ?')
      .get(characterId, itemKey) as WishlistItem;
    return row;
  }

  removeWishlistItem(characterId: string, wishlistId: string): void {
    const result = this.db.getDatabase()
      .prepare('DELETE FROM character_wishlist WHERE id = ? AND character_id = ?')
      .run(wishlistId, characterId);
    if (result.changes === 0) throw new NotFoundError('Wishlist item');
  }

  // ── Character Creation Seeding ─────────────────────────────────────────────

  /**
   * Seed character_money and character_inventory from creation wizard data (#473).
   * Called synchronously after character INSERT in CharacterManager.create(), inside its transaction.
   * Every purchase is resolved against the catalog (`resolveCreationPurchases`), the first deck is loaded
   * (`loadDeck`), and each becomes one inventory row.
   *
   * `opts.money` is server-only (never from request data):
   * - `'catalog'` (default): prices come from the catalog only. Fashion and fashionware use the 800eb fashion money
   *   first (p.106), then the 2550eb equipment money (p.43, p.105); a build that costs more is refused with the fixed
   *   400 and nothing is written. Cash is what is left of the 2550eb; unspent fashion money is lost. The client's
   *   `cost` and `money` are never read.
   * - `'payload'` (legacy campaign export without a character row): no budget check, the payload money is the real
   *   balance, and no seeded row stores a resale price (S5).
   * `purchase_price` is the equipment money paid per purchase (`cashPaid`): fashion money cannot become cash in a sale.
   * - #486: a guided character (`'catalog'` mode) must hold its role's whole starting kit, one choice per pick-one entry
   *   (`kit_choices`), which costs nothing; everything else comes out of the 500eb extra cash (p.99). `humanity` is then
   *   EMP x 10 less the preset loss of the installed cyberware.
   * Returns the seeded balance, or null when the character already has inventory rows (idempotent, nothing written).
   */
  seedFromCreation(
    characterId: string, data: CyberpunkCharacter, opts: { money?: 'catalog' | 'payload' } = {},
  ): { balance: number; patronSpent: number; humanity?: number } | null {
    const mode = opts.money ?? 'catalog';
    return this.db.getDatabase().transaction((): { balance: number; patronSpent: number; humanity?: number } | null => {
      // Idempotency guard: skip if inventory rows already exist for this character
      const existing = this.db.getDatabase()
        .prepare('SELECT COUNT(*) as count FROM character_inventory WHERE character_id = ?')
        .get(characterId) as { count: number };
      if (existing.count > 0) return null;

      const guided = mode === 'catalog' && guidedMethod(data.creation_method) !== undefined;
      const roleItems = guided ? this.startingKit(data) : [];
      const purchases = loadDeck(linkArmDecks(resolveCreationPurchases(
        data, key => this.gameDataService.getItemByKey(key), cachedCyberwareLookup(this.gameDataService.getCyberware()), roleItems,
        { checkPlacement: mode === 'catalog', skills: buildSkillCatalogMap(this.gameDataService.getAll().skills), economy: this.economy() },
      )));
      if (purchases.length > CREATION_MAX_ROWS) throw new ValidationError(CREATION_ERRORS.TOO_MANY_ITEMS);
      if (mode === 'catalog' && purchases.some((p) => p.notSold)) throw new ValidationError(CREATION_ERRORS.QUALITY); // #607
      if (mode === 'catalog' && data.patron && patronInstallMissing(purchases)) throw new ValidationError(CREATION_ERRORS.PATRON);
      if (kitMissing(purchases, roleItems)) throw new ValidationError(CREATION_ERRORS.KIT);
      const budget = creationBudget(data.creation_method);
      const totals = creationTotals(purchases);
      if (mode === 'catalog' && exceedsCreationBudget(totals, budget)) throw new ValidationError(CREATION_ERRORS.BUDGET);
      const seeded = mode === 'payload'
        ? Math.min(Math.max(0, data.money ?? EQUIPMENT_BUDGET), MAX_CHARACTER_MONEY)
        : budget.equipment - creationCharge(totals, budget).equipment;
      const now = new Date().toISOString();

      // INSERT OR IGNORE: safe for lazy migration calls on pre-existing characters
      this.db.getDatabase().prepare(`
        INSERT OR IGNORE INTO character_money (character_id, balance, updated_at)
        VALUES (?, ?, ?)
      `).run(characterId, seeded, now);
      const balance = this.getBalance(characterId);

      const insert = this.db.getDatabase().prepare(`
        INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, acquired_at, equipped, slot)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const paid = cashPaid(purchases, budget);
      const ids = purchases.map(() => uuidv4()).sort(); // sorted: rows of one moment are read in this order (#544)
      for (const [i, p] of purchases.entries()) {
        // #474: purchase_price is per purchase; quantity counts purchases (ammunition lots).
        const storedPrice = mode === 'payload' ? null : paid[i];
        const itemJson = p.onDeck === undefined ? p.itemJson : deckData(p.itemJson, { installed_on: ids[p.onDeck] });
        insert.run(ids[i], characterId, p.key, p.name, p.category, itemJson, p.quantity, storedPrice, now, p.equipped, p.slot);
      }
      this.settleShields(characterId);

      // Record a seed transaction
      this.db.getDatabase().prepare(`
        INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at)
        VALUES (?, ?, 'seed', 0, ?, 'Character creation seeding', NULL, ?)
      `).run(uuidv4(), characterId, balance, now);
      return {
        balance, patronSpent: patronSpent(purchases),
        ...(guided ? { humanity: Math.max(HUMANITY_MIN, (data.stats?.EMP ?? 0) * 10 - installedHumanityLoss(purchases)) } : {}),
      };
    })();
  }

  /** #486: the role's starting kit with the character's choices; refused when the catalog lacks it or a choice is wrong. */
  private startingKit(data: CyberpunkCharacter): KitItem[] {
    const kit = roleKit(this.gameDataService.getRoleTemplates(), data.role, this.gameDataService.getAll() as unknown as KitCatalog);
    const items = kit && completeKit(kit, data.kit_choices);
    if (!items) throw new ValidationError(CREATION_ERRORS.KIT);
    return items;
  }

  /**
   * Clone all inventory data from one character to another atomically.
   * Deletes existing data for `toId` first, then copies all rows from `fromId`.
   * Used when assigning a library character to a campaign (deep copy).
   */
  cloneInventory(fromId: string, toId: string): void {
    this.db.getDatabase().transaction(() => {
      const now = new Date().toISOString();

      // Clear existing data for target character
      this.db.getDatabase().prepare('DELETE FROM character_inventory WHERE character_id = ?').run(toId);
      this.db.getDatabase().prepare('DELETE FROM character_money WHERE character_id = ?').run(toId);
      this.db.getDatabase().prepare('DELETE FROM character_transactions WHERE character_id = ?').run(toId);
      this.db.getDatabase().prepare('DELETE FROM character_wishlist WHERE character_id = ?').run(toId);

      // Copy inventory items (including equipped/slot state)
      const items = this.db.getDatabase()
        .prepare('SELECT id, item_key, item_name, item_category, item_data, quantity, purchase_price, slot, equipped, acquired_at FROM character_inventory WHERE character_id = ?')
        .all(fromId) as Array<{ id: string; item_key: string; item_name: string; item_category: string; item_data: string | null; quantity: number; purchase_price: number | null; slot: string | null; equipped: 0 | 1; acquired_at: string }>;
      const insertItem = this.db.getDatabase().prepare(
        'INSERT INTO character_inventory (id, character_id, item_key, item_name, item_category, item_data, quantity, purchase_price, slot, equipped, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      // readCyberware breaks an acquired_at tie by id: hand out sorted fresh ids in (acquired_at, id) order so
      // the copy keeps the same valid placement. acquired_at is copied unchanged.
      items.sort((a, b) => (a.acquired_at !== b.acquired_at ? (a.acquired_at < b.acquired_at ? -1 : 1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const newIds = items.map(() => uuidv4()).sort();
      const idOf = new Map(items.map((item, i) => [item.id, newIds[i]]));
      const guns = items.flatMap((i) => (i.item_category.startsWith('weapon') || i.item_category === 'cyberware' ? [{ ...i, item_data: '' }] : []));
      items.forEach((item, i) => {
        const place = item.item_category === 'programs' && item.item_data !== null
          ? clonedProgram({ ...item, item_data: item.item_data }, items, idOf, fromId, toId) : { item_data: withoutRepair(item.item_data), equipped: item.equipped };
        if (!place) return; // held by a Backup Drive that does not come along
        const link = place.item_data === null ? null : readLooseArm(place.item_data);
        if (link) place.item_data = withLooseArm(place.item_data!, idOf.has(link.arm) ? { ...link, arm: idOf.get(link.arm)! } : null);
        const holder = heldIn(place.item_data);
        if (holder !== null) {
          const free = withoutKey(place.item_data!, IN_CYBERWARE_KEY);
          place.item_data = idOf.has(holder) ? JSON.stringify({ ...parseJsonObject(free), [IN_CYBERWARE_KEY]: idOf.get(holder) }) : free;
        }
        const weapon = inWeapon(place.item_data);
        if (weapon !== null) {
          const free = withoutKey(place.item_data!, IN_WEAPON_KEY);
          place.item_data = idOf.has(weapon) ? JSON.stringify({ ...parseJsonObject(free), [IN_WEAPON_KEY]: idOf.get(weapon) }) : free;
        }
        const host = place.item_data === null ? null : readWornIn(parseJsonObject(place.item_data)); // #609
        if (host !== null) {
          const free = withoutKey(place.item_data!, WORN_IN_KEY);
          place.item_data = idOf.has(host) ? JSON.stringify({ ...parseJsonObject(free), [WORN_IN_KEY]: idOf.get(host) }) : free;
        }
        const option = ownValue(parseJsonObject(place.item_data), IN_OPTION_KEY); // #865
        if (option !== undefined) {
          const free = withoutKey(place.item_data!, IN_OPTION_KEY);
          const copy = typeof option === 'string' ? idOf.get(option) : undefined;
          place.item_data = copy === undefined ? free : JSON.stringify({ ...parseJsonObject(free), [IN_OPTION_KEY]: copy });
        }
        const vehicle = ownValue(parseJsonObject(place.item_data), ON_VEHICLE_KEY); // #592
        if (vehicle !== undefined) {
          const free = withoutKey(place.item_data!, ON_VEHICLE_KEY);
          const copy = typeof vehicle === 'string' ? idOf.get(vehicle) : undefined;
          place.item_data = copy === undefined ? free : JSON.stringify({ ...parseJsonObject(free), [ON_VEHICLE_KEY]: copy });
        }
        const mount = ownValue(parseJsonObject(place.item_data), ON_MOUNT_KEY); // #594
        if (mount !== undefined) {
          const free = withoutKey(place.item_data!, ON_MOUNT_KEY);
          const copy = typeof mount === 'string' ? idOf.get(mount) : undefined;
          place.item_data = copy === undefined ? free : JSON.stringify({ ...parseJsonObject(free), [ON_MOUNT_KEY]: copy });
        }
        const gun = place.item_data === null ? null : fittedOn({ ...item, item_data: place.item_data }, guns); // #604
        if (gun) place.item_data = JSON.stringify({ ...parseJsonObject(place.item_data!), [ATTACHED_KEY]: idOf.get(gun.id) });
        else if (ownValue(parseJsonObject(place.item_data), ATTACHED_KEY) !== undefined) place.item_data = withoutKey(place.item_data!, ATTACHED_KEY);
        if (isFired(place.item_data)) place.item_data = withoutKey(place.item_data!, FIRED_KEY); // #522: a copy is in no fight
        if (isDropped(parseJsonObject(place.item_data))) place.item_data = inHandAgain(place.item_data!); // #521
        if (coatedWith(place.item_data) !== null) place.item_data = withoutKey(place.item_data!, COATED_KEY);
        if (ownValue(parseJsonObject(place.item_data), RELOAD_KEY) !== undefined) place.item_data = withoutKey(place.item_data!, RELOAD_KEY); // #602
        if (readShorted(parseJsonObject(place.item_data))) place.item_data = withoutKey(place.item_data!, SHORTED_KEY); // #555
        insertItem.run(newIds[i], toId, item.item_key, item.item_name, item.item_category, place.item_data, item.quantity, item.purchase_price, item.slot, place.equipped, item.acquired_at);
      });

      // #594: who takes over the inventory has had the gift of the Family too; an export is made from the world-state, where the flag of the character's row (`characterOverlay.ts`) may not be written yet
      const record = (id: string) => parseJsonObject((this.db.getDatabase().prepare('SELECT data FROM characters WHERE id = ?').get(id) as { data: string } | undefined)?.data ?? '');
      const copy = ownValue(record(fromId), 'family_gift') === true ? record(toId) : null;
      if (copy) this.writeCharacterRecord(toId, { ...copy, family_gift: true });

      // Copy balance
      const money = this.db.getDatabase()
        .prepare('SELECT balance FROM character_money WHERE character_id = ?')
        .get(fromId) as { balance: number } | undefined;
      if (money !== undefined) {
        this.db.getDatabase().prepare(
          'INSERT INTO character_money (character_id, balance, updated_at) VALUES (?, ?, ?)'
        ).run(toId, money.balance, now);
      }

      // Copy transactions — normalize any type not in the CHECK constraint to 'adjustment'
      // (e.g. 'gm_grant' written by the ChatPanel mechanics dispatcher)
      const VALID_TXN_TYPES = new Set<string>(TRANSACTION_TYPES);
      const txns = this.db.getDatabase()
        .prepare('SELECT type, amount, balance_after, description, item_ids, created_at FROM character_transactions WHERE character_id = ? ORDER BY created_at ASC, rowid ASC')
        .all(fromId) as Array<{ type: string; amount: number; balance_after: number; description: string | null; item_ids: string | null; created_at: string }>;
      const insertTxn = this.db.getDatabase().prepare(
        'INSERT INTO character_transactions (id, character_id, type, amount, balance_after, description, item_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const txn of txns) {
        const safeType = VALID_TXN_TYPES.has(txn.type) ? txn.type : 'adjustment';
        insertTxn.run(uuidv4(), toId, safeType, txn.amount, txn.balance_after, txn.description, txn.item_ids, txn.created_at);
      }

      // Copy wishlist
      const wishlist = this.db.getDatabase()
        .prepare('SELECT item_key, item_name, item_data, added_at FROM character_wishlist WHERE character_id = ?')
        .all(fromId) as Array<{ item_key: string; item_name: string; item_data: string | null; added_at: string }>;
      const insertWish = this.db.getDatabase().prepare(
        'INSERT INTO character_wishlist (id, character_id, item_key, item_name, item_data, added_at) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const wish of wishlist) {
        insertWish.run(uuidv4(), toId, wish.item_key, wish.item_name, wish.item_data, wish.added_at);
      }
    })();
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /**
   * Read balance inside a transaction. Returns 0 if no row exists yet.
   * Must be called within an active better-sqlite3 transaction context.
   */
  private getBalanceForUpdate(characterId: string): number {
    const row = this.db.getDatabase()
      .prepare('SELECT balance FROM character_money WHERE character_id = ?')
      .get(characterId) as { balance: number } | undefined;
    return row?.balance ?? 0;
  }
}
