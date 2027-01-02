import { BILLS, EVENT_NAME_MAX, LIVING_EVENTS_MAX, LIVING_EVENT_KINDS } from '../rules/livingEvents.js';
import { TRAUMA_TIERS } from '../rules/traumaTeam.js';
import { DEBT_MAX, HOSPITAL_DEBTS_MAX, HUNGER_SAVES_MAX, LIVING_NAME_MAX, MONTH_PATTERN, OWNED_HOMES_MAX, TENURES } from '../rules/living.js';
import Ajv from 'ajv';
import { DEATH_CAUSES } from '../combat/dying.js';
import { CLEAN_HOURS, RECOVERY_LIMITS } from '../rules/therapy.js';
import { BRANCH_SCHEMA } from '../data/lifepathBranches.js';
import { CHARACTER_STATS, WEAPON_AMMO_TYPES } from '../data/catalogGuards.js';
import { CREATION_METHODS } from '../data/creationMethods.js';
import { STAT_RANKS } from '../data/creationRules.js';
import { KIT_PARTS } from '../data/roleKits.js';
import { ORIGIN_TEXT_MAX } from '../data/culturalOrigin.js';
import { BOUGHT_QUALITIES } from '../data/weaponQuality.js';
import { PATRON_KINDS, PATRON_NAME_MAX } from '../data/patron.js';
import { CHECKOUT_MAX_QUANTITY } from './checkoutLimits.js';
import { SHEET_FIELDS, SHEET_LIMITS } from '../data/sheetNotes.js';
import { LIFEPATH_LIMITS } from '../data/lifepath.js';
import { MAX_RANK, PICK_LIMITS } from '../rules/roleRanks.js';
import { CYBERPUNK_ROLES } from '../types/character.js';
import { LIFEPATH_SLUG_RE } from '../types/gamedata.js';
import { HP_MAX_LIMIT } from '../rules/derived.js';

// Sub-schemas for mixed-type arrays (string | object) matching CyberpunkCharacter types

const cyberwareItemSchema = {
  oneOf: [
    { type: 'string' as const, maxLength: 200 },
    {
      type: 'object' as const,
      required: ['name', 'type', 'humanity_cost', 'active'] as const,
      properties: {
        name: { type: 'string' as const, maxLength: 200 },
        type: { type: 'string' as const, maxLength: 100 },
        humanity_cost: { type: 'number' as const, minimum: 0, maximum: 100 },
        active: { type: 'boolean' as const },
        location: { type: 'string' as const, enum: ['left', 'right'] },
        installed_in: { type: 'string' as const, maxLength: 200 },
        chip_skill: { type: 'string' as const, maxLength: 60 } // #550
      },
      additionalProperties: false
    }
  ]
};

// #490: shape and size only; `readLifepath` rebuilds the stored value
const lifepathCountSchema = {
  type: 'object' as const,
  required: ['count'] as const,
  properties: {
    count: { type: 'integer' as const, minimum: 0, maximum: LIFEPATH_LIMITS.group },
    roll: { type: 'integer' as const, minimum: 1, maximum: 10 }
  },
  additionalProperties: false
};
const lifepathRecordSchema = {
  type: 'object' as const,
  required: ['entries'] as const,
  properties: {
    counts: {
      type: 'object' as const,
      properties: { friends: lifepathCountSchema, enemies: lifepathCountSchema, loves: lifepathCountSchema },
      additionalProperties: false
    },
    branches: { type: 'object' as const, properties: BRANCH_SCHEMA, additionalProperties: false },
    entries: {
      type: 'array' as const,
      maxItems: LIFEPATH_LIMITS.entries,
      items: {
        type: 'object' as const,
        required: ['table', 'label', 'result', 'how'] as const,
        properties: {
          table: { type: 'string' as const, pattern: LIFEPATH_SLUG_RE.source },
          label: { type: 'string' as const, maxLength: LIFEPATH_LIMITS.label },
          role: { type: 'string' as const, enum: CYBERPUNK_ROLES },
          n: { type: 'integer' as const, minimum: 1, maximum: LIFEPATH_LIMITS.group },
          roll: { type: 'integer' as const, minimum: 1, maximum: 10 },
          result: { type: 'string' as const, maxLength: LIFEPATH_LIMITS.text },
          detail: { type: 'string' as const, maxLength: LIFEPATH_LIMITS.text },
          how: { type: 'string' as const, enum: ['rolled', 'chosen', 'written'] },
          dice: {
            type: 'array' as const,
            maxItems: LIFEPATH_LIMITS.dice,
            items: {
              type: 'object' as const,
              required: ['dice', 'total'] as const,
              properties: {
                dice: { type: 'string' as const, maxLength: LIFEPATH_LIMITS.diceText },
                total: { type: 'integer' as const, minimum: 0, maximum: LIFEPATH_LIMITS.diceTotal }
              },
              additionalProperties: false
            }
          },
          wronged: { type: 'string' as const, enum: ['you', 'them'] }
        },
        additionalProperties: false
      }
    }
  },
  additionalProperties: false
};

const weaponItemSchema = {
  oneOf: [
    { type: 'string' as const, maxLength: 200 },
    {
      type: 'object' as const,
      required: ['name', 'type', 'damage', 'equipped'] as const,
      properties: {
        name: { type: 'string' as const, maxLength: 200 },
        type: { type: 'string' as const, enum: ['melee', 'ranged', 'exotic'] },
        damage: { type: 'string' as const, maxLength: 100 },
        ammo: { type: 'number' as const, minimum: 0, maximum: 1000 },
        equipped: { type: 'boolean' as const },
        quality: { type: 'string' as const, enum: [...BOUGHT_QUALITIES] } // #607: absent = standard
      },
      additionalProperties: false
    }
  ]
};

const skillItemSchema = {
  type: 'object' as const,
  required: ['name', 'level', 'stat'] as const,
  properties: {
    name: { type: 'string' as const, maxLength: 200 },
    level: { type: 'number' as const, minimum: 0, maximum: 10 },
    stat: { type: 'string' as const, maxLength: 50 },
    ip_spent: { type: 'number' as const, minimum: 0, maximum: 10000 }
  },
  additionalProperties: false
};

const criticalInjuryItemSchema = {
  type: 'object' as const,
  required: ['name', 'effect', 'body_part', 'treated'] as const,
  properties: {
    name: { type: 'string' as const, maxLength: 200 },
    effect: { type: 'string' as const, maxLength: 500 },
    body_part: { type: 'string' as const, enum: ['head', 'body'] },
    treated: { type: 'boolean' as const },
    roll: { type: 'integer' as const, minimum: 2, maximum: 12 },
    death_save_penalty: { type: 'integer' as const, minimum: 0, maximum: 10 },
    quick_fix: { type: 'string' as const, maxLength: 500 },
    treatment: { type: 'string' as const, maxLength: 500 },
    quick_fixed: { type: 'boolean' as const },
    replaced_by: { type: 'string' as const, enum: ['cloned', 'medical_grade'] },
    side: { type: 'string' as const, enum: ['left', 'right'] }
  },
  additionalProperties: false
};

const spValueSchema = {
  type: 'object' as const,
  required: ['current', 'max'] as const,
  properties: {
    current: { type: 'number' as const, minimum: 0, maximum: 100 },
    max: { type: 'number' as const, minimum: 0, maximum: 100 }
  },
  additionalProperties: false
};

const armorSchema = {
  type: 'object' as const,
  properties: {
    head_sp: spValueSchema,
    body_sp: spValueSchema,
    head_name: { type: 'string' as const, maxLength: 100 },
    body_name: { type: 'string' as const, maxLength: 100 },
    shield_name: { type: 'string' as const, maxLength: 100 },
  },
  additionalProperties: false
};

// Lives in an Ajv-free module so the renderer can import it (#344); re-exported for the server callers.
import { MAX_CHARACTER_MONEY, PATRON_CYBERWARE_BUDGET } from './moneyLimits.js';
export { MAX_CHARACTER_MONEY };

/** characters.data CHECK(length(data) <= 65536). Compare with JS `length` (UTF-16 units >= SQLite characters): stricter. */
export const MAX_CHARACTER_DATA_LENGTH = 65536;

export const LibraryCharacterSchema = {
  type: 'object' as const,
  required: ['name', 'role'] as const,
  properties: {
    name: { type: 'string' as const, minLength: 1, maxLength: 100 },
    role: {
      type: 'string' as const,
      enum: ['Solo', 'Netrunner', 'Tech', 'Medtech', 'Media', 'Exec', 'Lawman', 'Fixer', 'Nomad', 'Rockerboy']
    },
    handle: { type: 'string' as const, maxLength: 100 },
    stats: {
      type: 'object' as const,
      propertyNames: {
        enum: [...CHARACTER_STATS]
      },
      additionalProperties: { type: 'number' as const, minimum: 0, maximum: 20 }
    },
    creation_method: { type: 'string' as const, enum: CREATION_METHODS.map((m) => m.id) },
    stat_rank: { type: 'string' as const, enum: STAT_RANKS.map((r) => r.id) },
    patron: {
      type: 'object' as const,
      required: ['kind'] as const,
      properties: {
        kind: { type: 'string' as const, enum: PATRON_KINDS.map((k) => k.id) },
        name: { type: 'string' as const, minLength: 1, maxLength: PATRON_NAME_MAX },
        paid_eb: { type: 'number' as const, minimum: 0, maximum: PATRON_CYBERWARE_BUDGET }
      },
      additionalProperties: false
    },
    cultural_origin: {
      type: 'object' as const,
      required: ['language'] as const,
      properties: {
        region: { type: 'string' as const, minLength: 1, maxLength: ORIGIN_TEXT_MAX },
        language: { type: 'string' as const, minLength: 1, maxLength: ORIGIN_TEXT_MAX }
      },
      additionalProperties: false
    },
    // #486: one option index per pick-one entry; the caps are invented, the server checks them against the role's kit
    kit_choices: {
      type: 'object' as const,
      required: [...KIT_PARTS],
      properties: Object.fromEntries(KIT_PARTS.map((part) => [part, {
        type: 'array' as const, maxItems: 20, items: { type: 'integer' as const, minimum: 0, maximum: 9 },
      }])),
      additionalProperties: false
    },
    hp: {
      type: 'object' as const,
      properties: {
        current: { type: 'number' as const, minimum: -10, maximum: HP_MAX_LIMIT },
        max: { type: 'number' as const, minimum: 0, maximum: HP_MAX_LIMIT },
        carried_damage: { type: 'integer' as const, minimum: 1, maximum: HP_MAX_LIMIT }
      },
      maxProperties: 3,
      additionalProperties: false
    },
    skills: { type: 'array' as const, maxItems: 100, items: skillItemSchema },
    cyberware: { type: 'array' as const, maxItems: 100, items: cyberwareItemSchema },
    gear: { type: 'array' as const, maxItems: 100, items: { oneOf: [
      { type: 'string' as const, maxLength: 200 },
      {
        type: 'object' as const,
        required: ['name', 'cost', 'category'] as const,
        properties: {
          name: { type: 'string' as const, maxLength: 200 },
          cost: { type: 'number' as const, minimum: 0, maximum: 1000000 },
          category: { type: 'string' as const, maxLength: 100 },
          // #474: an ammunition entry's type, and the purchase count (re-derived by creationQty)
          ammo_type: { type: 'string' as const, enum: [...WEAPON_AMMO_TYPES] },
          quantity: { type: 'integer' as const, minimum: 1, maximum: CHECKOUT_MAX_QUANTITY }
        },
        additionalProperties: false
      }
    ] } },
    fashion: { type: 'array' as const, maxItems: 100, items: {
      type: 'object' as const,
      required: ['name', 'cost'] as const,
      properties: {
        name: { type: 'string' as const, maxLength: 200 },
        cost: { type: 'number' as const, minimum: 0, maximum: 100000 }
      },
      additionalProperties: false
    } },
    weapons: { type: 'array' as const, maxItems: 50, items: weaponItemSchema },
    armor: armorSchema,
    money: { type: 'number' as const, minimum: 0, maximum: MAX_CHARACTER_MONEY },
    lifepath: { type: 'string' as const, maxLength: 5000 },
    humanity: { type: 'number' as const, minimum: -100, maximum: 100 },
    current_luck: { type: 'integer' as const, minimum: 0, maximum: 20 }, // #488: server-owned, a client value is ignored
    // Death Save threshold = BODY with implants (#487); a STAT is at most 20 here
    death_save: { type: 'number' as const, minimum: 0, maximum: 20 },
    death_save_penalty: { type: 'integer' as const, minimum: 0, maximum: 50 },
    stabilized: { type: 'boolean' as const },
    // #531: in play only (world-state)
    dead: { type: 'object' as const, additionalProperties: false, required: ['at', 'cause'], properties: { at: { type: 'string' as const, maxLength: 40 }, cause: { type: 'string' as const, enum: [...DEATH_CAUSES] } } },
    unconscious: { type: 'object' as const, additionalProperties: false, required: ['at', 'minutes'], properties: { at: { type: 'string' as const, maxLength: 40 }, minutes: { type: 'integer' as const, minimum: 1, maximum: 60 } } },
    ip: { type: 'number' as const, minimum: 0, maximum: 10000 },
    wounds: { type: 'array' as const, maxItems: 50, items: { type: 'string' as const, maxLength: 200 } },
    conditions: { type: 'array' as const, maxItems: 50, items: { type: 'string' as const, maxLength: 200 } },
    critical_injuries: { type: 'array' as const, maxItems: 50, items: criticalInjuryItemSchema },
    role_ability_rank: { type: 'integer' as const, minimum: 1, maximum: MAX_RANK },
    // #501: server-owned, a client value is ignored
    role_ranks: {
      type: 'array' as const, maxItems: CYBERPUNK_ROLES.length, items: {
        type: 'object' as const, required: ['role', 'gains'] as const, additionalProperties: false,
        properties: {
          role: { type: 'string' as const, enum: [...CYBERPUNK_ROLES] },
          gains: {
            type: 'array' as const, minItems: 1, maxItems: MAX_RANK, items: {
              type: 'object' as const, additionalProperties: false,
              properties: { picks: { type: 'array' as const, maxItems: PICK_LIMITS.perGain, items: { type: 'string' as const, maxLength: PICK_LIMITS.length } } },
            }
          },
        }
      }
    },
    // #505: server-owned, a client value is ignored; whether it fits is asked at use time (`awarenessView`)
    combat_awareness: { type: 'object' as const, maxProperties: 20 },
    // #487: the player-kept sheet areas and the GM's maximum-HP override
    addictions: { type: 'array' as const, maxItems: SHEET_LIMITS.addictions, items: { type: 'string' as const, maxLength: SHEET_LIMITS.text } },
    housing: { type: 'string' as const, maxLength: SHEET_LIMITS.text },
    lifestyle: { type: 'string' as const, maxLength: SHEET_LIMITS.text },
    rent_due_eb: { type: 'integer' as const, minimum: 0, maximum: SHEET_LIMITS.rent },
    hp_max_override: { type: 'integer' as const, minimum: 1, maximum: SHEET_LIMITS.hpMax },
    lifepath_record: lifepathRecordSchema,
    // #556: server-owned, a client value is ignored
    addiction_recovery: {
      type: 'array' as const, maxItems: RECOVERY_LIMITS.entries, items: {
        type: 'object' as const, required: ['name', 'hours_left'] as const, additionalProperties: false,
        properties: { name: { type: 'string' as const, maxLength: RECOVERY_LIMITS.name }, hours_left: { type: 'integer' as const, minimum: 1, maximum: CLEAN_HOURS } }
      }
    },
    // #557: server-owned, a client value is ignored
    gm_controlled: { type: 'boolean' as const },
    // #594: likewise
    family_gift: { type: 'boolean' as const },
    // #616: likewise
    living: {
      type: 'object' as const, additionalProperties: false,
      properties: {
        lifestyle: {
          type: 'object' as const, required: ['name'] as const, additionalProperties: false,
          properties: {
            name: { type: 'string' as const, maxLength: LIVING_NAME_MAX }, next: { type: 'string' as const, maxLength: LIVING_NAME_MAX },
            paid_through: { type: 'string' as const, pattern: MONTH_PATTERN },
          },
        },
        home: {
          type: 'object' as const, required: ['name', 'tenure'] as const, additionalProperties: false,
          properties: {
            name: { type: 'string' as const, maxLength: LIVING_NAME_MAX }, tenure: { type: 'string' as const, enum: [...TENURES] },
            paid_through: { type: 'string' as const, pattern: MONTH_PATTERN },
          },
        },
        owned: { type: 'array' as const, maxItems: OWNED_HOMES_MAX, items: { type: 'string' as const, maxLength: LIVING_NAME_MAX } },
        left_corporation: { type: 'boolean' as const },
        pay_first: { type: 'string' as const, enum: ['rent'] },
        trauma_team: { // #541
          type: 'object' as const, required: ['tier'] as const, additionalProperties: false,
          properties: {
            tier: { type: 'string' as const, enum: [...TRAUMA_TIERS] }, next: { type: 'string' as const, enum: [...TRAUMA_TIERS, 'none'] },
            since: { type: 'string' as const, maxLength: 10 }, paid_through: { type: 'string' as const, pattern: MONTH_PATTERN },
          },
        },
        hospital_debts: { // #623
          type: 'array' as const, maxItems: HOSPITAL_DEBTS_MAX,
          items: {
            type: 'object' as const, required: ['eb', 'due'] as const, additionalProperties: false,
            properties: { eb: { type: 'integer' as const, minimum: 1, maximum: DEBT_MAX }, due: { type: 'string' as const, pattern: MONTH_PATTERN } },
          },
        },
        hunger: {
          type: 'object' as const, required: ['saves'] as const, additionalProperties: false,
          properties: { saves: { type: 'integer' as const, minimum: 1, maximum: HUNGER_SAVES_MAX }, failed: { type: 'boolean' as const } },
        },
        events: {
          type: 'array' as const, maxItems: LIVING_EVENTS_MAX,
          items: {
            type: 'object' as const, required: ['date', 'kind', 'at'] as const, additionalProperties: false,
            properties: {
              date: { type: 'string' as const, maxLength: 10 }, at: { type: 'string' as const, maxLength: 40 },
              kind: { type: 'string' as const, enum: [...LIVING_EVENT_KINDS] }, what: { type: 'string' as const, enum: [...BILLS] },
              name: { type: 'string' as const, maxLength: EVENT_NAME_MAX }, eb: { type: 'integer' as const, minimum: 0 }, owed: { type: 'integer' as const, minimum: 1 },
              roll: { type: 'integer' as const, minimum: 1, maximum: 10 }, target: { type: 'integer' as const }, survived: { type: 'boolean' as const },
            },
          },
        },
      },
    }
  },
  additionalProperties: false,
  maxProperties: 50
};

/** Body of `PATCH /api/characters/:id/sheet` (#487): at least one sheet field; null clears it. */
const nullable = <T extends { type: string }>(schema: T) => ({ anyOf: [schema, { type: 'null' as const }] });
const sheetProperties = LibraryCharacterSchema.properties;
export const SheetPatchSchema = {
  type: 'object' as const,
  minProperties: 1,
  properties: Object.fromEntries(SHEET_FIELDS.map((f) => [f, nullable(sheetProperties[f])])),
  additionalProperties: false
};

const ajv = new Ajv();
export const validateCharacterData = ajv.compile(LibraryCharacterSchema);
export const validateSheetPatch = ajv.compile(SheetPatchSchema);

/**
 * Format Ajv validation errors into a human-readable summary.
 * Used by CharacterManager to produce clear error messages.
 */
export function formatValidationErrors(errors: typeof validateCharacterData.errors): string {
  if (!errors || errors.length === 0) return 'Unknown validation error';
  return errors
    .map(e => `${e.instancePath || '/'} ${e.message}`)
    .join('; ');
}
