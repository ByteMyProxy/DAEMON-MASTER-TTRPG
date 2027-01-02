import { FACINGS } from '../data/vehicleWeapons.js';
import { BILLS, MONTHLY_BILLS } from '../rules/livingEvents.js';
import { TRAUMA_TIERS } from '../rules/traumaTeam.js';
import { HOME_ACTS, LIVING_NAME_MAX } from '../rules/living.js';
import { HARVEST_LIMITS } from '../rules/harvest.js';
import { WAYS_IN } from '../rules/nightMarket.js';
import { SURGERY_METHODS } from '../rules/surgery.js';
import { SCULPT_TYPES } from '../types/gamedata.js';
import { SCULPT_BY, SCULPT_CHANGE_MAX } from '../rules/bodysculpt.js';
import { RECOVERY_LIMITS, THERAPY_BY } from '../rules/therapy.js';
import { THERAPY_KINDS } from '../types/gamedata.js';
import Ajv from 'ajv';
import { CHECKOUT_MAX_QUANTITY } from './checkoutLimits.js';
import { VEHICLE_LIMITS, WEAPON_AMMO_TYPES } from '../data/catalogGuards.js';
import { BOUGHT_QUALITIES } from '../data/weaponQuality.js';
import { SIDES } from '../data/cyberwareMounts.js';

// SEC: UUID pattern for validating itemKey UUIDs in request bodies
const UUID_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

// SEC: itemKey pattern — category:name, e.g. "weapons:knife"
// Allows chars actually present in catalog item names: ()/.&'β∑ plus standard alphanum/space/hyphen/underscore
// and, since #549, quotes, trademark signs and accented small letters: without them those items could not be bought.
// ('[' and ']' are allowed in names; kept as defense-in-depth only).
// Primary security control is catalog lookup (server rejects unknown keys); this is defense-in-depth.
// #474: the category part is hyphen-separated lowercase runs (`weapon-attachments`). The separator '-' is outside
// [a-z], so the runs never overlap (no nested quantifier over overlapping classes, CWE-1333).
export const ITEM_KEY_CATEGORY_PATTERN = '[a-z]+(?:-[a-z]+)*';
export const ITEM_KEY_PATTERN = `^${ITEM_KEY_CATEGORY_PATTERN}:[a-z0-9 ()/&'"._\\[\\]\u00a9\u00ae\u2120\u2122\u00df-\u00f6\u00f8-\u00ff\u03b2\u2211-]+$`;
/** Catalog names are <= 200 characters (catalogGuards `base`), so a key never needs more. */
export const ITEM_KEY_MAX_LENGTH = 256;

export const CheckoutItemSchema = {
  type: 'object' as const,
  required: ['itemKey', 'quantity'] as const,
  properties: {
    itemKey: { type: 'string' as const, pattern: ITEM_KEY_PATTERN, maxLength: ITEM_KEY_MAX_LENGTH },
    quantity: { type: 'integer' as const, minimum: 1, maximum: CHECKOUT_MAX_QUANTITY },
    // #474: the ammunition type of an ammo line; the service checks it against the row's own list.
    ammoType: { type: 'string' as const, enum: WEAPON_AMMO_TYPES.filter((t) => t !== 'bullet') },
    // #607: absent = standard quality
    quality: { type: 'string' as const, enum: [...BOUGHT_QUALITIES] },
    // #587: the rooms of a craft that is priced per room
    rooms: { type: 'integer' as const, minimum: VEHICLE_LIMITS.rooms.min, maximum: VEHICLE_LIMITS.rooms.max },
  },
  additionalProperties: false,
};

export const CheckoutSchema = {
  type: 'object' as const,
  required: ['items', 'source'] as const,
  properties: {
    items: {
      type: 'array' as const,
      minItems: 1,
      maxItems: 50,
      items: CheckoutItemSchema,
    },
    source: { type: 'string' as const, enum: ['street', 'night_market'] as const },
    // #619: the Fixer it is bought through
    npc_id: { type: 'string' as const, pattern: UUID_PATTERN },
  },
  additionalProperties: false,
};

export const WishlistSchema = {
  type: 'object' as const,
  required: ['itemKey'] as const,
  properties: {
    itemKey: { type: 'string' as const, pattern: ITEM_KEY_PATTERN, maxLength: ITEM_KEY_MAX_LENGTH },
  },
  additionalProperties: false,
};

export const BalancePatchSchema = {
  type: 'object' as const,
  required: ['amount', 'description'] as const,
  properties: {
    amount: { type: 'integer' as const, minimum: -100000, maximum: 100000 },
    description: { type: 'string' as const, minLength: 1, maxLength: 200 },
    // SEC: source enum provides audit trail for balance adjustments (distinguishes GM grants from corrections)
    source: { type: 'string' as const, enum: ['gm_grant', 'mission_reward', 'correction', 'other'] as const },
  },
  additionalProperties: false,
};

export const EquipSchema = {
  type: 'object' as const,
  required: ['equipped'] as const,
  properties: {
    equipped: { type: 'boolean' as const },
    // Optional: caller-specified slot. Armor: 'head' | 'body' | 'set'. Shields: 'shield'. Cyberware: a side.
    // Not used to place the item when equipped=false, but a bad value ('shield' on a non-shield,
    // a non-side value on cyberware) is rejected on unequip too.
    slot: { type: 'string' as const, enum: ['head', 'body', 'set', 'shield', ...SIDES] },
  },
  additionalProperties: false,
};

// #288: cyberware install/uninstall bodies. No client-supplied parent, slot count or catalog field.
// #546: no Humanity Loss choice: after creation it is rolled, and the server holds the roll (no total, dice, amount or Humanity).
export const CyberwareInstallSchema = {
  type: 'object' as const,
  properties: {
    side: { type: 'string' as const, enum: SIDES },
    // #477: the chosen host foundation for an item with more than one possible host (canonical match server-side).
    host: { type: 'string' as const, minLength: 1, maxLength: 200 },
    // #558: who installs cyberware that was not bought for it; `installOrderProblem` checks what belongs together.
    method: { type: 'string' as const, enum: SURGERY_METHODS },
    tech: { type: 'integer' as const, minimum: 1, maximum: 20 },
    skill_level: { type: 'integer' as const, minimum: 1, maximum: 10 },
  },
  dependencies: { tech: ['method'], skill_level: ['method'] },
  additionalProperties: false,
};

// #292: hl-roll body (same side and host rules as install).
export const CyberwareHlRollSchema = {
  type: 'object' as const,
  properties: {
    side: { type: 'string' as const, enum: SIDES },
    host: { type: 'string' as const, minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
};

// #292, #556: therapy (Core PDF p.230-231); `therapyOrderProblem` checks what belongs together.
export const HumanityTherapySchema = {
  type: 'object' as const,
  required: ['kind', 'by'] as const,
  properties: {
    kind: { type: 'string' as const, enum: THERAPY_KINDS },
    by: { type: 'string' as const, enum: [...THERAPY_BY, 'self'] as const },
    tech: { type: 'integer' as const },
    skill_level: { type: 'integer' as const },
    addiction: { type: 'string' as const, minLength: 1, maxLength: RECOVERY_LIMITS.name },
  },
  additionalProperties: false,
};

// #557: Bodysculpting (Core PDF p.227-228); `sculptOrderProblem` checks what belongs together.
const BodysculptSchema = {
  type: 'object' as const,
  required: ['type', 'by', 'change'] as const,
  properties: {
    type: { type: 'string' as const, enum: SCULPT_TYPES },
    by: { type: 'string' as const, enum: [...SCULPT_BY, 'self'] as const },
    tech: { type: 'integer' as const },
    skill_level: { type: 'integer' as const },
    therapeutic: { type: 'boolean' as const },
    change: { type: 'string' as const, maxLength: SCULPT_CHANGE_MAX },
  },
  additionalProperties: false,
};

export const CyberwareUninstallSchema = {
  type: 'object' as const,
  properties: {},
  additionalProperties: false,
};

// #293: destroy / repair / medical-grade take no input (body `{}` only).
export const CyberwareConditionSchema = {
  type: 'object' as const,
  properties: {},
  additionalProperties: false,
};

const ajv = new Ajv();
export const validateCheckout = ajv.compile(CheckoutSchema);
export const validateWishlist = ajv.compile(WishlistSchema);
export const validateBalancePatch = ajv.compile(BalancePatchSchema);
export const validateEquip = ajv.compile(EquipSchema);
export const validateCyberwareInstall = ajv.compile(CyberwareInstallSchema);
export const validateCyberwareUninstall = ajv.compile(CyberwareUninstallSchema);
export const validateCyberwareHlRoll = ajv.compile(CyberwareHlRollSchema);
/** #550: the Skill a chip was made for; `readChipSkill` checks the name. */
export const validateChipSkill = ajv.compile({
  type: 'object',
  required: ['skill'],
  additionalProperties: false,
  properties: { skill: { type: 'string', maxLength: 60 } },
});
/** #552: the owned item (its inventory row id) that goes into an implant or comes out of it. */
export const validateHeldItem = ajv.compile({
  type: 'object',
  required: ['item_id'],
  additionalProperties: false,
  properties: { item_id: { type: 'string', maxLength: 60 } },
});
const FACING = { type: 'string', enum: [...FACINGS] };
/** #592: a bought upgrade for a vehicle, or one from the Family by name; `facing`: where an onboard weapon points (#594). */
export const validateVehicleUpgrade = ajv.compile({
  oneOf: [
    { type: 'object', required: ['item_id'], additionalProperties: false, properties: { item_id: { type: 'string', maxLength: 60 }, facing: FACING } },
    { type: 'object', required: ['family'], additionalProperties: false, properties: { family: { type: 'string', minLength: 1, maxLength: 100 }, facing: FACING } },
  ],
});
/** #594: a weapon onto the mount of a vehicle, or (null) off it; `combatant_id`: an NPC of the fight does it. */
export const validateMount = ajv.compile({
  type: 'object',
  required: ['mount_id', 'weapon_id'],
  additionalProperties: false,
  properties: { mount_id: { type: 'string', maxLength: 60 }, weapon_id: { type: ['string', 'null'], maxLength: 60 }, combatant_id: { type: 'string', maxLength: 60 } },
});
/** #594: the weapon a Nomad's Family gives, by its printed name. */
export const validateFamilyGift = ajv.compile({
  type: 'object',
  required: ['weapon'],
  additionalProperties: false,
  properties: { weapon: { type: 'string', minLength: 1, maxLength: 100 } },
});
/** #592: a vehicle of the Family Motorpool, by its printed name. */
export const validateMotorpool = ajv.compile({
  type: 'object',
  required: ['vehicle'],
  additionalProperties: false,
  properties: { vehicle: { type: 'string', minLength: 1, maxLength: 100 } },
});
/** #609: the piece of cyberware that goes into something worn (`on`) or comes out of it. */
export const validateHostOption = ajv.compile({
  type: 'object',
  required: ['item_id', 'on'],
  additionalProperties: false,
  properties: { item_id: { type: 'string', maxLength: 60 }, on: { type: 'boolean' } },
});
/** #594: the same for the Reload Action, which an NPC can take on a weapon of a vehicle. */
export const validateReloadAction = ajv.compile({
  type: 'object',
  required: ['item_id'],
  additionalProperties: false,
  properties: { item_id: { type: ['string', 'null'], maxLength: 60 }, combatant_id: { type: 'string', maxLength: 60 } },
});
/** #522: the ammunition to reload with, null to empty the magazine. */
export const validateReload = ajv.compile({
  type: 'object',
  required: ['item_id'],
  additionalProperties: false,
  properties: { item_id: { type: ['string', 'null'], maxLength: 60 } },
});
/** #552: apply the stored vial, or its half hour is over. */
export const validateCoat = ajv.compile({
  type: 'object',
  required: ['on'],
  additionalProperties: false,
  properties: { on: { type: 'boolean' } },
});
/** #616: the Lifestyle to pay from the next month on, by name. */
export const validateLifestyle = ajv.compile({
  type: 'object',
  required: ['name'],
  additionalProperties: false,
  properties: { name: { type: 'string', minLength: 1, maxLength: LIVING_NAME_MAX } },
});
/** #617: rent, buy or move into a home, by name. */
export const validateHome = ajv.compile({
  type: 'object',
  required: ['act', 'name'],
  additionalProperties: false,
  properties: { act: { type: 'string', enum: [...HOME_ACTS] }, name: { type: 'string', minLength: 1, maxLength: LIVING_NAME_MAX } },
});
/** #617: whether the Exec has a Corporation. */
export const validateCorporation = ajv.compile({
  type: 'object', required: ['member'], additionalProperties: false, properties: { member: { type: 'boolean' } },
});
/** #618: which of the two monthly bills comes first. */
export const validatePayFirst = ajv.compile({
  type: 'object', required: ['what'], additionalProperties: false, properties: { what: { type: 'string', enum: [...MONTHLY_BILLS] } },
});
/** #541 */
export const validateCoverage = ajv.compile({
  type: 'object', required: ['tier'], additionalProperties: false, properties: { tier: { type: 'string', enum: [...TRAUMA_TIERS, 'none'] } },
});
/** Which bill that is due (#618, #623). */
export const validateBill = ajv.compile({
  type: 'object', required: ['what'], additionalProperties: false, properties: { what: { type: 'string', enum: BILLS.filter((b) => b !== 'trauma_team') } }, // #541: coverage lapses, it is never paid late
});
/** #555: shorted out, or working again. */
export const validateShorted = validateCoat;
/** #567: install on this deck (its inventory row id). */
export const validateDeckInstall = ajv.compile({
  type: 'object',
  required: ['deckId'],
  additionalProperties: false,
  properties: { deckId: { type: 'string', maxLength: 60 } },
});
/** #121: `POST /api/game/night-market`; `id` names the contact or the invitation. */
export const validateMarketEntry = ajv.compile({
  type: 'object',
  required: ['campaign_id', 'message_id', 'by'],
  additionalProperties: false,
  properties: {
    campaign_id: { type: 'string', maxLength: 60 }, message_id: { type: 'string', maxLength: 60 }, id: { type: 'string', maxLength: 60 },
    by: { type: 'string', enum: [...WAYS_IN] },
  },
});
/** #558: `POST /api/game/harvest`; without `by` the piece comes off with an Action. */
export const validateHarvest = ajv.compile({
  type: 'object',
  required: ['campaign_id', 'message_id', 'index'],
  dependencies: { tech: ['by'], skill_level: ['by'] },
  additionalProperties: false,
  properties: {
    campaign_id: { type: 'string', maxLength: 60 },
    message_id: { type: 'string', maxLength: 60 },
    index: { type: 'integer', minimum: 0, maximum: HARVEST_LIMITS.pieces - 1 },
    by: { type: 'string', enum: ['medtech', 'self'] },
    tech: { type: 'integer', minimum: 1, maximum: 20 },
    skill_level: { type: 'integer', minimum: 1, maximum: 10 },
  },
});
export const validateBodysculpt = ajv.compile(BodysculptSchema);
export const validateHumanityTherapy = ajv.compile(HumanityTherapySchema);
export const validateCyberwareDestroy = ajv.compile(CyberwareConditionSchema);
export const validateCyberwareMedicalGrade = ajv.compile(CyberwareConditionSchema);

export function formatInventoryValidationErrors(errors: typeof validateCheckout.errors): string {
  if (!errors || errors.length === 0) return 'Unknown validation error';
  return errors
    .map(e => `${e.instancePath || '/'} ${e.message}`)
    .join('; ');
}
