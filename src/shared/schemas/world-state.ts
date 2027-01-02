import { TRAUMA_TIERS } from '../rules/traumaTeam.js';
import { MAX_TIMED_PENALTIES, TIMED_STATS } from '../combat/timedPenalties.js';
import { COMPLETED_MISSIONS_MAX } from '../types/mission.js';
import { SCULPT_BY, SCULPT_CHANGE_MAX } from '../rules/bodysculpt.js';
import { HARVEST_LIMITS } from '../rules/harvest.js';
import { ENCOUNTER_ID, STREET_LIMITS } from '../combat/encounterRoll.js';
import { THREAT_RATINGS } from '../rules/places.js';
import { JOB_PAY_MAX } from '../rules/jobs.js';
import { HOSPITAL_LIMITS } from '../rules/services.js';
import { MARKET_ENTRY_ITEMS_MAX, MARKET_GOODS, MARKET_OFFER_LIMITS } from '../rules/nightMarket.js';
import { BARTER_LIMITS, DECISIONS } from '../rules/barter.js';
import { BOUGHT_QUALITIES } from '../data/weaponQuality.js';
import { WEAPON_AMMO_TYPES } from '../data/catalogGuards.js';
import { ECONOMY_LIMITS } from '../data/catalogGuards.js';
import { HUMANITY_MAX, HUMANITY_MIN } from '../rules/humanity.js';
import { REPUTATION_DEED_MAX, REPUTATION_MAX } from '../rules/reputation.js';
import { THERAPY_BY } from '../rules/therapy.js';
import { DANGER_TIERS, ENCOUNTER_TABLES, SCULPT_TYPES, THERAPY_KINDS } from '../types/gamedata.js';
import { TOLD_MAX, TOLD_TEXT_MAX } from '../utils/toldOnce.js';
import { SPEEDWARE_LIMITS } from '../data/speedware.js';
import { DEMON_STAT_LIMITS } from '../data/catalogGuards.js';
import { DEFENSE_ID_RE, DEFENSE_SAID_MAX, MAX_DEFENSES, MAX_DEFENSES_PER_NODE, MAX_DEFENSE_WEAPONS } from '../netrunning/defenses.js';
import { CARE_DONE_MAX, CARE_SKILLS } from '../combat/care.js';
import { TREATMENT_KINDS } from '../combat/rules.js';
import { COVER_HP_MAX } from '../combat/blast.js';
import { COMBATANT_LIMITS } from '../combat/combatants.js';
import { DEFENSE_KINDS, DEMON_ID_PATTERN, ICE_ID_PATTERN, NET_RATINGS, RUNNER_ID_PATTERN } from '../types/netrun.js';
import { REPUTATION_EVENTS_MAX, REPUTATION_REASON_MAX } from '../types/reputation.js';

/** An entry of a street encounter table as it was rolled (#638). */
const ROLLED_ENTRY = {
  rolls: {
    type: 'array' as const, minItems: 1, maxItems: STREET_LIMITS.rolls,
    items: {
      type: 'object' as const,
      required: ['tens', 'ones', 'total'] as const,
      properties: {
        tens: { type: 'integer' as const, minimum: 0, maximum: 9 }, ones: { type: 'integer' as const, minimum: 0, maximum: 9 },
        total: { type: 'integer' as const, minimum: 1, maximum: 100 }, skipped: { type: 'boolean' as const, enum: [true] }, again: { type: 'boolean' as const, enum: [true] },
      },
      additionalProperties: false,
    },
  },
  from: { type: 'integer' as const, minimum: 1, maximum: 100 },
  to: { type: 'integer' as const, minimum: 1, maximum: 100 },
  title: { type: 'string' as const, maxLength: STREET_LIMITS.title },
  text: { type: 'string' as const, maxLength: STREET_LIMITS.text },
  second: {
    type: 'array' as const, minItems: 1, maxItems: STREET_LIMITS.second,
    items: {
      type: 'object' as const,
      required: ['d10', 'from', 'text'] as const,
      properties: {
        d10: { type: 'integer' as const, minimum: 1, maximum: STREET_LIMITS.die },
        from: { type: ['integer', 'null'] as const, minimum: 1, maximum: STREET_LIMITS.die },
        text: { type: ['string', 'null'] as const, maxLength: STREET_LIMITS.outcomeText },
        skipped: { type: 'boolean' as const, enum: [true] },
      },
      additionalProperties: false,
    },
  },
  row_key: { type: 'string' as const, pattern: ENCOUNTER_ID },
};

const demonStat = (key: keyof typeof DEMON_STAT_LIMITS) =>
  ({ type: 'integer' as const, minimum: DEMON_STAT_LIMITS[key].min, maximum: DEMON_STAT_LIMITS[key].max });

/** One program copy of a run: loaded, or in the Backup Drive (#571). */
const NET_PROGRAM = {
  type: 'object' as const,
  required: ['name', 'type', 'active'] as const,
  properties: {
    id: { type: 'string' as const, maxLength: 20 },
    item_id: { type: 'string' as const, maxLength: 60 },
    used_this_run: { type: 'boolean' as const },
    used_this_round: { type: 'boolean' as const },
    name: { type: 'string' as const, maxLength: 100 },
    type: { type: 'string' as const, enum: ['booster', 'defender', 'attacker', 'black_ice', 'anti_program', 'anti_personnel', 'hardware'] },
    active: { type: 'boolean' as const },
    rez_cost: { type: 'number' as const, minimum: 0, maximum: 1000 },
    rez: {
      type: ['object', 'null'] as const,
      properties: {
        current: { type: 'number' as const, minimum: 0, maximum: 100 },
        max: { type: 'number' as const, minimum: 1, maximum: 100 }
      },
      additionalProperties: false
    },
    slots: { type: 'number' as const, minimum: 0, maximum: 20 },
    status: { type: 'string' as const, enum: ['ready', 'rezzed', 'deactivated', 'derezzed', 'spent', 'destroyed'] },
    lies_on: { type: 'string' as const, maxLength: 10 },
    sent: {
      type: 'object' as const,
      required: ['target', 'met'] as const,
      properties: { target: { type: 'string' as const, maxLength: 40 }, met: { type: 'integer' as const, minimum: 1, maximum: 100000 } },
      additionalProperties: false
    }
  },
  additionalProperties: false
};

/** A stored Interface Check (#574): a fumble with wounds goes below 0, a critical with Boosters far above any DV. */
const STATUS_EFFECTS = {
  type: 'array' as const,
  maxItems: 20,
  items: {
    type: 'object' as const,
    required: ['type', 'value', 'source'] as const,
    properties: {
      type: { type: 'string' as const, enum: ['cyberdeck_fire', 'movement_locked', 'slide_penalty', 'net_actions_penalty', 'stat_penalty'] },
      value: { type: 'number' as const },
      expires_turn: { type: 'number' as const, minimum: 0 },
      source: { type: 'string' as const, maxLength: 100 }
    },
    additionalProperties: false
  }
};
/** STATs of an enemy Netrunner lowered for an hour (`readTimedPenalties`, #580). */
const TIMED_PENALTIES = {
  type: 'array' as const,
  maxItems: MAX_TIMED_PENALTIES,
  items: {
    type: 'object' as const,
    required: ['stat', 'value', 'source', 'label'] as const,
    properties: {
      stat: { type: 'string' as const, enum: [...TIMED_STATS] },
      value: { type: 'integer' as const, minimum: 1, maximum: 6 },
      source: { type: 'string' as const, maxLength: 300 },
      label: { type: 'string' as const, maxLength: 100 }
    },
    additionalProperties: false
  }
};
const DEFENSE = {
  id: { type: 'string' as const, pattern: DEFENSE_ID_RE.source, maxLength: 20 },
  name: { type: 'string' as const, maxLength: 100 },
  kind: { type: 'string' as const, enum: DEFENSE_KINDS },
  counter_dv: { type: 'integer' as const, minimum: 1, maximum: 30 }
};
const DEFENSE_WEAPON = { type: 'string' as const, maxLength: 100 };
const CHECK_TOTAL = { type: 'integer' as const, minimum: -100, maximum: 100 };
const VIRUS_CHANGES = {
  type: 'array' as const,
  minItems: 1,
  maxItems: 2,
  items: {
    type: 'object' as const,
    required: ['text'] as const,
    properties: {
      text: { type: 'string' as const, maxLength: 200 },
      off: { type: 'array' as const, maxItems: 20, items: { type: 'string' as const, maxLength: 10 } }
    },
    additionalProperties: false
  }
};

/** #622: on every list of missions. */
const MISSION_PAY = {
  danger: { type: 'string' as const, enum: [...DANGER_TIERS] },
  pay: { type: 'integer' as const, minimum: 0, maximum: ECONOMY_LIMITS.costMax },
  paid: { type: 'integer' as const, minimum: 0, maximum: ECONOMY_LIMITS.costMax },
};

/** Something from the shelves of a Night Market (#122). */
const GOOD = {
  type: 'object' as const,
  required: ['key', 'name'] as const,
  properties: { key: { type: 'string' as const, maxLength: 256 }, name: { type: 'string' as const, maxLength: 200 }, ammo_type: { type: 'string' as const, enum: [...WEAPON_AMMO_TYPES] }, quality: { type: 'string' as const, enum: [...BOUGHT_QUALITIES] } },
  additionalProperties: false,
};

export const WorldStateSchema = {
  type: 'object' as const,
  properties: {
    character: { type: ['object', 'null'] as const, maxProperties: 100, additionalProperties: true },
    npcs: {
      type: 'array' as const,
      maxItems: 10000,
      items: {
        type: 'object' as const,
        required: ['name'] as const,
        properties: {
          name: { type: 'string' as const }
        },
        additionalProperties: true,
        maxProperties: 50
      }
    },
    locations: {
      type: 'array' as const,
      maxItems: 10000,
      items: {
        type: 'object' as const,
        required: ['name'] as const,
        properties: {
          name: { type: 'string' as const }
        },
        additionalProperties: true,
        maxProperties: 50
      }
    },
    current_location: { type: 'string' as const, maxLength: 200 }, // #636
    facts: {
      type: 'array' as const,
      maxItems: 50000,
      items: {
        type: 'object' as const,
        required: ['content'] as const,
        properties: {
          content: { type: 'string' as const }
        },
        additionalProperties: true,
        maxProperties: 50
      }
    },
    reputation: {
      type: 'object' as const,
      required: ['base'] as const,
      properties: {
        base: { type: 'integer' as const, minimum: 0, maximum: REPUTATION_MAX },
        deed: { type: 'string' as const, maxLength: REPUTATION_DEED_MAX },
        negative: { type: 'boolean' as const },
        faction_modifiers: {
          type: 'object' as const,
          additionalProperties: { type: 'number' as const },
          maxProperties: 50
        },
        events: {
          type: 'array' as const,
          maxItems: REPUTATION_EVENTS_MAX,
          items: {
            type: 'object' as const,
            required: ['at', 'reason'] as const,
            properties: {
              at: { type: 'string' as const, maxLength: 40 },
              amount: { type: 'number' as const },
              reason: { type: 'string' as const, maxLength: REPUTATION_REASON_MAX },
              faction: { type: 'string' as const, maxLength: 100 },
              level: { type: 'integer' as const, minimum: 0, maximum: REPUTATION_MAX },
              negative: { type: 'boolean' as const },
              replaced: { type: 'boolean' as const },
              correction: { type: 'boolean' as const }
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    corpo_heat: {
      type: 'object' as const,
      required: ['level', 'decay'] as const,
      properties: {
        level: { type: 'number' as const },
        decay: { type: 'number' as const },
        sources: {
          type: 'array' as const,
          items: { type: 'string' as const, maxLength: 500 },
          maxItems: 100
        }
      },
      additionalProperties: false
    },
    meat_turn_key: { type: 'string' as const, maxLength: 60 },
    therapy_done: {
      type: 'object' as const,
      required: ['kind', 'by', 'success', 'at'] as const,
      properties: {
        kind: { type: 'string' as const, enum: THERAPY_KINDS },
        by: { type: 'string' as const, enum: THERAPY_BY },
        success: { type: 'boolean' as const },
        at: { type: 'string' as const, maxLength: 40 }
      },
      additionalProperties: false
    },
    care_done: { // #534
      type: 'array' as const,
      maxItems: CARE_DONE_MAX,
      items: {
        type: 'object' as const,
        required: ['injury', 'kind', 'skill', 'success', 'at'] as const,
        properties: {
          injury: { type: 'string' as const, maxLength: 220 },
          kind: { type: 'string' as const, enum: TREATMENT_KINDS },
          by: { type: 'string' as const, maxLength: 100 },
          skill: { type: 'string' as const, enum: CARE_SKILLS },
          success: { type: 'boolean' as const },
          at: { type: 'string' as const, maxLength: 40 }
        },
        additionalProperties: false
      }
    },
    falls_done: { // #538
      type: 'array' as const,
      maxItems: TOLD_MAX,
      items: {
        type: 'object' as const,
        required: ['text', 'at'] as const,
        properties: { text: { type: 'string' as const, maxLength: TOLD_TEXT_MAX }, at: { type: 'string' as const, maxLength: 40 } },
        additionalProperties: false
      }
    },
    rams_done: { // #591
      type: 'array' as const,
      maxItems: TOLD_MAX,
      items: {
        type: 'object' as const,
        required: ['text', 'at'] as const,
        properties: { text: { type: 'string' as const, maxLength: TOLD_TEXT_MAX }, at: { type: 'string' as const, maxLength: 40 } },
        additionalProperties: false
      }
    },
    vehicles_done: { // #593
      type: 'array' as const,
      maxItems: TOLD_MAX,
      items: {
        type: 'object' as const,
        required: ['text', 'at'] as const,
        properties: { text: { type: 'string' as const, maxLength: TOLD_TEXT_MAX }, at: { type: 'string' as const, maxLength: 40 } },
        additionalProperties: false
      }
    },
    doses_done: { // #539
      type: 'array' as const,
      maxItems: TOLD_MAX,
      items: {
        type: 'object' as const,
        required: ['text', 'at'] as const,
        properties: { text: { type: 'string' as const, maxLength: TOLD_TEXT_MAX }, at: { type: 'string' as const, maxLength: 40 } },
        additionalProperties: false
      }
    },
    trauma_done: { // #557
      type: 'object' as const,
      required: ['message_id', 'at'] as const,
      properties: {
        message_id: { type: 'string' as const, maxLength: 60 },
        event: { type: 'string' as const, maxLength: 200 },
        lost: { type: 'integer' as const, minimum: 0, maximum: 2 * HUMANITY_MAX },
        humanity: { type: 'number' as const, minimum: HUMANITY_MIN, maximum: HUMANITY_MAX },
        at: { type: 'string' as const, maxLength: 40 }
      },
      additionalProperties: false
    },
    night_market_done: { // #121
      type: 'object' as const,
      required: ['message_id', 'at'] as const,
      properties: { message_id: { type: 'string' as const, maxLength: 40 }, at: { type: 'string' as const, maxLength: 40 } },
      additionalProperties: false,
    },
    service_done: { // #623
      type: 'object' as const,
      required: ['message_id', 'at'] as const,
      properties: { message_id: { type: 'string' as const, maxLength: 40 }, at: { type: 'string' as const, maxLength: 40 } },
      additionalProperties: false,
    },
    street_encounter: { // #638
      type: 'object' as const,
      required: ['id', 'at', 'table', 'rolls', 'from', 'to', 'title', 'text', 'row_key'] as const,
      properties: {
        id: { type: 'string' as const, pattern: ENCOUNTER_ID },
        at: { type: 'string' as const, maxLength: STREET_LIMITS.at },
        table: { type: 'string' as const, enum: [...ENCOUNTER_TABLES] },
        place: { type: 'string' as const, maxLength: STREET_LIMITS.place },
        rating: { type: 'string' as const, enum: [...THREAT_RATINGS] },
        ...ROLLED_ENTRY,
        subject: { type: 'object' as const, required: ['rolls', 'from', 'to', 'title', 'text', 'row_key'] as const, properties: ROLLED_ENTRY, additionalProperties: false }, // #639
        on_board: { type: 'boolean' as const, enum: [true] },
        fight_over: { type: 'boolean' as const, enum: [true] },
        bounty: { type: 'integer' as const, minimum: 1, maximum: JOB_PAY_MAX },
      },
      additionalProperties: false,
    },
    hospital: { // #623
      type: 'object' as const,
      required: ['dv', 'treated', 'nights'] as const,
      properties: {
        dv: { type: 'integer' as const, minimum: 0, maximum: 30 }, // 0: only what Trauma Team covers (#542)
        covered: { type: 'string' as const, enum: [...TRAUMA_TIERS] },
        treated: { type: 'array' as const, minItems: 1, maxItems: HOSPITAL_LIMITS.treated, items: { type: 'string' as const, maxLength: HOSPITAL_LIMITS.name } },
        nights: { type: 'integer' as const, minimum: 0, maximum: HOSPITAL_LIMITS.nights },
      },
      additionalProperties: false,
    },
    night_market: { // #620
      type: 'object' as const,
      required: ['id', 'opened_at', 'host', 'place', 'hours_left', 'shelves'] as const,
      properties: {
        id: { type: 'string' as const, maxLength: 40 },
        opened_at: { type: 'string' as const, maxLength: 40 },
        host: { type: 'string' as const, maxLength: 200 },
        place: { type: 'string' as const, maxLength: 200 },
        hours_left: { type: 'integer' as const, minimum: 1, maximum: MARKET_OFFER_LIMITS.hours },
        trades: { // #122
          type: 'array' as const,
          maxItems: BARTER_LIMITS.offers,
          items: {
            type: 'object' as const,
            required: ['id', 'give', 'offered', 'want', 'decision', 'line'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 40 },
              give: {
                type: 'array' as const, minItems: 1, maxItems: BARTER_LIMITS.give,
                items: {
                  type: 'object' as const,
                  required: ['inventoryId', 'quantity'] as const,
                  properties: { inventoryId: { type: 'string' as const, maxLength: 40 }, quantity: { type: 'integer' as const, minimum: 1, maximum: BARTER_LIMITS.quantity } },
                  additionalProperties: false,
                },
              },
              // One code point can be two characters
              offered: { type: 'array' as const, minItems: 1, maxItems: BARTER_LIMITS.give, items: { type: 'string' as const, maxLength: 2 * BARTER_LIMITS.name } },
              want: GOOD,
              decision: { type: 'string' as const, enum: [...DECISIONS] },
              line: { type: 'string' as const, maxLength: BARTER_LIMITS.line },
              goods: { type: 'array' as const, minItems: 1, maxItems: BARTER_LIMITS.goods, items: GOOD },
              done: { type: 'boolean' as const, enum: [true] },
            },
            additionalProperties: false,
          },
        },
        shelves: {
          type: 'array' as const,
          maxItems: MARKET_GOODS,
          items: {
            type: 'object' as const,
            required: ['goods', 'note', 'roll', 'count', 'entries'] as const,
            properties: {
              goods: { type: 'string' as const, maxLength: 200 },
              note: { type: 'string' as const, maxLength: ECONOMY_LIMITS.textMax },
              roll: { type: 'integer' as const, minimum: 1, maximum: 6 },
              count: { type: 'integer' as const, minimum: 1, maximum: 10 },
              entries: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['roll', 'text', 'items'] as const,
                  properties: {
                    roll: { type: 'integer' as const, minimum: 1, maximum: 100 },
                    text: { type: 'string' as const, maxLength: ECONOMY_LIMITS.entryMax },
                    items: {
                      type: 'array' as const,
                      maxItems: MARKET_ENTRY_ITEMS_MAX,
                      items: {
                        type: 'object' as const,
                        required: ['key', 'name'] as const,
                        properties: { key: { type: 'string' as const, maxLength: 256 }, name: { type: 'string' as const, maxLength: 200 }, with: { type: 'boolean' as const, enum: [true] } },
                        additionalProperties: false
                      }
                    }
                  },
                  additionalProperties: false
                }
              }
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    harvest: { // #558
      type: 'object' as const,
      required: ['message_id', 'at', 'taken'] as const,
      properties: {
        message_id: { type: 'string' as const, maxLength: 60 },
        at: { type: 'string' as const, maxLength: 40 },
        offered: { type: 'array' as const, maxItems: HARVEST_LIMITS.pieces, items: { type: 'string' as const, maxLength: HARVEST_LIMITS.name } },
        taken: {
          type: 'array' as const,
          maxItems: HARVEST_LIMITS.pieces,
          items: {
            type: 'object' as const,
            required: ['index', 'success'] as const,
            properties: { index: { type: 'integer' as const, minimum: 0, maximum: HARVEST_LIMITS.pieces - 1 }, success: { type: 'boolean' as const } },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    bodysculpt_done: { // #557
      type: 'object' as const,
      required: ['type', 'by', 'success', 'change', 'lost', 'at'] as const,
      properties: {
        type: { type: 'string' as const, enum: SCULPT_TYPES },
        by: { type: 'string' as const, enum: SCULPT_BY },
        success: { type: 'boolean' as const },
        change: { type: 'string' as const, maxLength: 2 * SCULPT_CHANGE_MAX },
        lost: { type: 'integer' as const, minimum: 0, maximum: 2 * HUMANITY_MAX },
        at: { type: 'string' as const, maxLength: 40 }
      },
      additionalProperties: false
    },
    speedware: {
      type: 'object' as const,
      required: ['item_id', 'cooldown_hours'] as const,
      properties: {
        item_id: { type: 'string' as const, maxLength: 60 },
        cooldown_hours: { type: 'integer' as const, minimum: 1, maximum: SPEEDWARE_LIMITS.hours },
        rounds: { type: 'integer' as const, minimum: 1, maximum: SPEEDWARE_LIMITS.rounds },
        until: {
          type: 'object' as const,
          required: ['encounter', 'round'] as const,
          properties: { encounter: { type: 'string' as const, maxLength: 60 }, round: { type: 'integer' as const, minimum: 1 } },
          additionalProperties: false
        }
      },
      additionalProperties: false
    },
    defenses: {
      type: 'array' as const,
      maxItems: MAX_DEFENSES,
      items: {
        type: 'object' as const,
        required: ['architecture', 'id', 'level', 'name', 'kind'] as const,
        properties: {
          ...DEFENSE,
          architecture: { type: 'string' as const, maxLength: 100 },
          level: { type: 'string' as const, maxLength: 10 },
          run_by: { type: 'string' as const, maxLength: 100 },
          run_cn: { type: 'integer' as const, minimum: DEMON_STAT_LIMITS.combat_number.min, maximum: DEMON_STAT_LIMITS.combat_number.max },
          weapons: {
            type: 'array' as const,
            maxItems: MAX_DEFENSE_WEAPONS,
            items: {
              type: 'object' as const,
              required: ['name'] as const,
              properties: { name: DEFENSE_WEAPON, ammo: { type: 'integer' as const, minimum: 0, maximum: 999 } },
              additionalProperties: false
            }
          },
          hp: { type: 'integer' as const, minimum: 0, maximum: COMBATANT_LIMITS.hpMax[1] },
          aim: {
            type: 'object' as const,
            properties: {
              target: { type: 'string' as const, maxLength: 60 },
              area: {
                type: 'array' as const,
                maxItems: COMBATANT_LIMITS.combatants,
                items: {
                  type: 'object' as const,
                  required: ['id'] as const,
                  properties: {
                    id: { type: 'string' as const, maxLength: 60 },
                    dodge: { type: 'boolean' as const },
                    cover_hp: { type: 'integer' as const, minimum: 1, maximum: COVER_HP_MAX },
                    interpose: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              dv: { type: 'integer' as const, minimum: 1, maximum: 30 },
              weapon: DEFENSE_WEAPON,
              dodge: { type: 'boolean' as const },
              interpose: { type: 'boolean' as const }
            },
            additionalProperties: false
          },
          targets: { type: 'array' as const, maxItems: COMBATANT_LIMITS.combatants, items: { type: 'string' as const, maxLength: 60 } },
          on: {
            type: 'array' as const,
            maxItems: COMBATANT_LIMITS.combatants,
            items: {
              type: 'object' as const,
              required: ['id'] as const,
              properties: { id: { type: 'string' as const, maxLength: 60 }, skip: { type: 'boolean' as const } },
              additionalProperties: false
            }
          },
          perceived: { type: 'boolean' as const },
          spikes: { type: 'boolean' as const },
          fight: { type: 'string' as const, maxLength: 60 },
          ready: { type: 'string' as const, enum: ['runner', 'demon', 'agent', 'nobody'] as const },
          said: { type: 'string' as const, maxLength: DEFENSE_SAID_MAX },
          acted: { type: 'string' as const, maxLength: 60 },
          off: { type: 'boolean' as const },
          countered: { type: 'boolean' as const },
          triggered: { type: 'boolean' as const },
          destroyed: { type: 'boolean' as const },
          combatant: {
            type: 'object' as const,
            required: ['encounter', 'id'] as const,
            properties: { encounter: { type: 'string' as const, maxLength: 60 }, id: { type: 'string' as const, maxLength: 60 }, fielded: { type: 'boolean' as const } },
            additionalProperties: false
          }
        },
        additionalProperties: false
      }
    },
    cyberdeck_loadout: {
      type: 'array' as const,
      maxItems: 10,
      items: {
        type: 'object' as const,
        required: ['deck', 'programs'] as const,
        properties: {
          deck: { type: 'string' as const, maxLength: 200 },
          programs: {
            type: 'array' as const,
            maxItems: 20,
            items: { type: 'string' as const, maxLength: 100 },
          },
        },
        additionalProperties: false,
      },
    },
    netrun_state: {
      type: 'object' as const,
      required: ['active', 'current_floor', 'floor_count', 'floors', 'programs', 'interface_skill', 'net_actions_remaining', 'encounter_log'] as const,
      properties: {
        active: { type: 'boolean' as const },
        architecture_name: { type: 'string' as const, maxLength: 200 },
        difficulty: { type: 'string' as const, enum: NET_RATINGS },
        current_floor: { type: 'number' as const, minimum: 0, maximum: 20 },
        floor_count: { type: 'number' as const, minimum: 1, maximum: 20 },
        terminal_floor_levels: { type: 'array' as const, items: { type: 'string' as const, maxLength: 10 }, maxItems: 20 },
        floors: {
          type: 'array' as const,
          maxItems: 20,
          items: {
            type: 'object' as const,
            required: ['level', 'floor_type', 'ice'] as const,
            properties: {
              level: { type: 'string' as const, maxLength: 10 },
              floor_type: { type: 'string' as const, enum: ['password', 'file', 'control_node', 'black_ice', 'demon', 'empty'] },
              description: { type: 'string' as const, maxLength: 500 },
              dv: { type: 'integer' as const, minimum: 1, maximum: 30 },
              opened: { type: 'boolean' as const },
              data: { type: 'string' as const, maxLength: 300 },
              value: { type: 'string' as const, enum: ['none', 'street', 'fixer', 'corpo', 'critical'] },
              identified: { type: 'boolean' as const },
              operated: { type: 'boolean' as const },
              broken: { type: 'boolean' as const },
              control: {
                type: 'object' as const,
                required: ['by', 'check'] as const,
                properties: { by: { type: 'string' as const, maxLength: 100 }, check: CHECK_TOTAL, demon: { type: 'string' as const, pattern: DEMON_ID_PATTERN, maxLength: 20 } },
                additionalProperties: false
              },
              demon: {
                type: 'object' as const,
                required: ['id', 'name', 'status', 'rez', 'interface', 'net_actions', 'combat_number'] as const,
                properties: {
                  id: { type: 'string' as const, pattern: DEMON_ID_PATTERN, maxLength: 20 },
                  name: { type: 'string' as const, maxLength: 100 },
                  status: { type: 'string' as const, enum: ['active', 'derezzed'] },
                  met: { type: 'integer' as const, minimum: 1, maximum: 100000 },
                  waits_for: { type: 'string' as const, maxLength: 10 },
                  rez: {
                    type: 'object' as const,
                    required: ['current', 'max'] as const,
                    properties: { current: { type: 'number' as const, minimum: 0, maximum: DEMON_STAT_LIMITS.rez.max }, max: demonStat('rez') },
                    additionalProperties: false
                  },
                  interface: demonStat('interface'),
                  net_actions: demonStat('net_actions'),
                  combat_number: demonStat('combat_number')
                },
                additionalProperties: false
              },
              ice: {
                type: 'array' as const,
                maxItems: 200, // 20 floors of 10: Slides can gather pursuers on one floor
                items: {
                  type: 'object' as const,
                  required: ['name', 'type', 'status', 'per', 'spd', 'atk', 'def', 'rez'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 100 },
                    id: { type: 'string' as const, pattern: ICE_ID_PATTERN, maxLength: 20 },
                    pursuing: { type: 'boolean' as const },
                    met: { type: 'integer' as const, minimum: 1, maximum: 100000 },
                    type: { type: 'string' as const, enum: ['raven', 'wisp', 'scorpion', 'asp', 'hellhound', 'skunk', 'liche', 'kraken', 'giant', 'sabertooth', 'killer', 'dragon'] },
                    status: { type: 'string' as const, enum: ['active', 'derezzed', 'destroyed', 'bypassed'] },
                    per: { type: 'number' as const, minimum: 0, maximum: 20 },
                    spd: { type: 'number' as const, minimum: 0, maximum: 20 },
                    atk: { type: 'number' as const, minimum: 0, maximum: 20 },
                    def: { type: 'number' as const, minimum: 0, maximum: 20 },
                    rez: {
                      type: 'object' as const,
                      required: ['current', 'max'] as const,
                      properties: {
                        current: { type: 'number' as const, minimum: 0, maximum: 100 },
                        max: { type: 'number' as const, minimum: 1, maximum: 100 }
                      },
                      additionalProperties: false
                    },
                    effects: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 200 },
                      maxItems: 10
                    }
                  },
                  additionalProperties: false
                }
              },
              files: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 200 },
                maxItems: 20
              },
              controls: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 200 },
                maxItems: 10
              },
              defenses: {
                type: 'array' as const,
                maxItems: MAX_DEFENSES_PER_NODE,
                items: { type: 'object' as const, required: ['id', 'name', 'kind'] as const, properties: { ...DEFENSE, weapons: { type: 'array' as const, maxItems: MAX_DEFENSE_WEAPONS, items: DEFENSE_WEAPON } }, additionalProperties: false }
              }
            },
            additionalProperties: false
          }
        },
        programs: { type: 'array' as const, maxItems: 20, items: NET_PROGRAM },
        saved_programs: { type: 'array' as const, maxItems: 20, items: NET_PROGRAM },
        netrunners: {
          type: 'array' as const,
          maxItems: 10,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'interface', 'hp', 'programs', 'status', 'met'] as const,
            properties: {
              id: { type: 'string' as const, pattern: RUNNER_ID_PATTERN, maxLength: 20 },
              name: { type: 'string' as const, maxLength: 100 },
              interface: { type: 'integer' as const, minimum: 1, maximum: 10 },
              hp: {
                type: 'object' as const,
                required: ['current', 'max'] as const,
                properties: { current: { type: 'integer' as const, minimum: 0, maximum: 200 }, max: { type: 'integer' as const, minimum: 1, maximum: 200 } },
                additionalProperties: false
              },
              programs: { type: 'array' as const, maxItems: 20, items: NET_PROGRAM },
              status: { type: 'string' as const, enum: ['active', 'out'] },
              met: { type: 'integer' as const, minimum: 1, maximum: 100000 },
              combatant: {
                type: 'object' as const,
                required: ['encounter', 'id'] as const,
                properties: { encounter: { type: 'string' as const, maxLength: 60 }, id: { type: 'string' as const, maxLength: 60 } },
                additionalProperties: false
              },
              acted: { type: 'string' as const, maxLength: 60 },
              hardware: { type: 'array' as const, maxItems: 10, items: { type: 'string' as const, maxLength: 100 } },
              status_effects: STATUS_EFFECTS,
              timed_penalties: TIMED_PENALTIES
            },
            additionalProperties: false
          }
        },
        hardware: {
          type: 'array' as const,
          maxItems: 20,
          items: {
            type: 'object' as const,
            required: ['name', 'slots'] as const,
            properties: {
              name: { type: 'string' as const, maxLength: 100 },
              slots: { type: 'number' as const, minimum: 0, maximum: 20 },
              item_id: { type: 'string' as const, maxLength: 60 },
              in_suit: { type: 'boolean' as const }
            },
            additionalProperties: false
          }
        },
        interface_skill: { type: 'number' as const, minimum: 0, maximum: 20 },
        net_actions_remaining: { type: 'number' as const, minimum: 0, maximum: 10 },
        encounter_log: {
          type: 'array' as const,
          items: { type: 'string' as const, maxLength: 500 },
          maxItems: 1000
        },
        brain_damage: { type: 'number' as const, minimum: 0, maximum: 1000 },
        brain_damage_before: { type: 'number' as const, minimum: 0, maximum: 1000 },
        pursuing_ice: { type: 'array' as const, items: { type: 'string' as const, maxLength: 100 }, maxItems: 20 },
        scouted_floors: { type: 'array' as const, items: { type: 'string' as const, maxLength: 10 }, maxItems: 20 },
        visited_floors: { type: 'array' as const, items: { type: 'number' as const, minimum: 0, maximum: 100 }, maxItems: 20 },
        net_actions_per_turn: { type: 'number' as const, minimum: 1, maximum: 10 },
        turn_number: { type: 'number' as const, minimum: 0, maximum: 10000 },
        status_effects: STATUS_EFFECTS,
        interface_rank: { type: 'number' as const, minimum: 1, maximum: 10 },
        blind_in_meatspace: { type: 'boolean' as const },
        turn_action: { type: 'string' as const, enum: ['net', 'meat'] },
        turn_key: { type: 'string' as const, maxLength: 60 },
        deck: { type: 'string' as const, maxLength: 200 },
        deck_slots: { type: 'number' as const, minimum: 0, maximum: 30 },
        runner_id: { type: 'string' as const, maxLength: 60 },
        slide_failed_this_turn: { type: 'boolean' as const },
        nodes_used: { type: 'array' as const, maxItems: 20, items: { type: 'string' as const, maxLength: 120 } },
        cloak_dv: CHECK_TOTAL,
        virus: {
          type: 'object' as const,
          required: ['changes', 'dv', 'cost', 'spent'] as const,
          properties: {
            changes: VIRUS_CHANGES,
            dv: { type: 'integer' as const, minimum: 1, maximum: 30 },
            cost: { type: 'integer' as const, minimum: 1, maximum: 20 },
            spent: { type: 'integer' as const, minimum: 0, maximum: 20 }
          },
          additionalProperties: false
        },
        viruses: {
          type: 'array' as const,
          maxItems: 20,
          items: {
            type: 'object' as const,
            required: ['id', 'changes', 'dv', 'date'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 60 },
              changes: VIRUS_CHANGES,
              dv: CHECK_TOTAL,
              date: { type: 'string' as const, maxLength: 40 },
              cloak: CHECK_TOTAL,
              unsaved: { type: 'boolean' as const }
            },
            additionalProperties: false
          }
        },
        current_dive_log: {
          type: 'array' as const,
          maxItems: 200,
          items: {
            type: 'object' as const,
            required: ['type', 'floor', 'turn', 'detail', 'success'] as const,
            properties: {
              type: {
                type: 'string' as const,
                enum: [
                  'camera_bypass', 'file_copy', 'file_modify', 'control_triggered',
                  'virus_planted', 'cloak_roll', 'backdoor_created',
                  'ice_derezzed', 'ice_bypassed', 'eye_dee_used', 'pathfinder_used'
                ]
              },
              floor: { type: 'string' as const, maxLength: 10 },
              turn: { type: 'number' as const, minimum: 0, maximum: 10000 },
              detail: { type: 'string' as const, maxLength: 500 },
              success: { type: 'boolean' as const },
              dv: { type: 'number' as const, minimum: 0, maximum: 30 }
            },
            additionalProperties: false
          }
        },
        current_loot_log: {
          type: 'array' as const,
          maxItems: 100,
          items: {
            type: 'object' as const,
            required: ['turn', 'floor', 'type', 'target', 'summary', 'hot'] as const,
            properties: {
              turn:       { type: 'number' as const, minimum: 0, maximum: 10000 },
              floor:      { type: 'string' as const, maxLength: 10 },
              type:       { type: 'string' as const, enum: ['data_file', 'credentials', 'program', 'access_key'] },
              target:     { type: 'string' as const, maxLength: 200 },
              summary:    { type: 'string' as const, maxLength: 500 },
              value_tier: { type: ['string', 'null'] as const, enum: ['street', 'fixer', 'corpo', 'critical', null] },
              hot:        { type: 'boolean' as const },
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    mission_state: {
      type: 'object' as const,
      required: ['active_missions', 'available_gigs', 'completed'] as const,
      properties: {
        active_missions: {
          type: 'array' as const,
          maxItems: 50,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'type', 'status', 'fixer', 'objectives', 'npcs', 'complications', 'rewards', 'revealed_info', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              type: { type: 'string' as const, enum: ['datasteal', 'extraction', 'sabotage'] },
              status: { type: 'string' as const, enum: ['available', 'active', 'completed', 'failed'] },
              fixer: { type: 'string' as const, maxLength: 200 },
              objectives: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['id', 'description', 'status', 'revealed'] as const,
                  properties: {
                    id: { type: 'string' as const, maxLength: 100 },
                    description: { type: 'string' as const, maxLength: 500 },
                    status: { type: 'string' as const, enum: ['pending', 'completed', 'failed'] },
                    revealed: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              npcs: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['name', 'role', 'known_info', 'hidden_info'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 200 },
                    role: { type: 'string' as const, maxLength: 200 },
                    known_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    },
                    hidden_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    }
                  },
                  additionalProperties: false
                }
              },
              complications: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['description', 'probability', 'triggered'] as const,
                  properties: {
                    description: { type: 'string' as const, maxLength: 500 },
                    probability: { type: 'number' as const, minimum: 0, maximum: 1 },
                    triggered: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              rewards: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['type', 'amount', 'description'] as const,
                  properties: {
                    type: { type: 'string' as const, maxLength: 100 },
                    amount: { type: 'number' as const, minimum: 0 },
                    description: { type: 'string' as const, maxLength: 500 }
                  },
                  additionalProperties: false
                }
              },
              revealed_info: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 100
              },
              created_at: { type: 'string' as const, maxLength: 50 },
              ...MISSION_PAY
            },
            additionalProperties: false
          }
        },
        available_gigs: {
          type: 'array' as const,
          maxItems: 50,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'type', 'status', 'fixer', 'objectives', 'npcs', 'complications', 'rewards', 'revealed_info', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              type: { type: 'string' as const, enum: ['datasteal', 'extraction', 'sabotage'] },
              status: { type: 'string' as const, enum: ['available', 'active', 'completed', 'failed'] },
              fixer: { type: 'string' as const, maxLength: 200 },
              objectives: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['id', 'description', 'status', 'revealed'] as const,
                  properties: {
                    id: { type: 'string' as const, maxLength: 100 },
                    description: { type: 'string' as const, maxLength: 500 },
                    status: { type: 'string' as const, enum: ['pending', 'completed', 'failed'] },
                    revealed: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              npcs: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['name', 'role', 'known_info', 'hidden_info'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 200 },
                    role: { type: 'string' as const, maxLength: 200 },
                    known_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    },
                    hidden_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    }
                  },
                  additionalProperties: false
                }
              },
              complications: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['description', 'probability', 'triggered'] as const,
                  properties: {
                    description: { type: 'string' as const, maxLength: 500 },
                    probability: { type: 'number' as const, minimum: 0, maximum: 1 },
                    triggered: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              rewards: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['type', 'amount', 'description'] as const,
                  properties: {
                    type: { type: 'string' as const, maxLength: 100 },
                    amount: { type: 'number' as const, minimum: 0 },
                    description: { type: 'string' as const, maxLength: 500 }
                  },
                  additionalProperties: false
                }
              },
              revealed_info: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 100
              },
              created_at: { type: 'string' as const, maxLength: 50 },
              ...MISSION_PAY
            },
            additionalProperties: false
          }
        },
        completed: {
          type: 'array' as const,
          maxItems: COMPLETED_MISSIONS_MAX,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'type', 'status', 'fixer', 'objectives', 'npcs', 'complications', 'rewards', 'revealed_info', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              type: { type: 'string' as const, enum: ['datasteal', 'extraction', 'sabotage'] },
              status: { type: 'string' as const, enum: ['available', 'active', 'completed', 'failed'] },
              fixer: { type: 'string' as const, maxLength: 200 },
              objectives: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['id', 'description', 'status', 'revealed'] as const,
                  properties: {
                    id: { type: 'string' as const, maxLength: 100 },
                    description: { type: 'string' as const, maxLength: 500 },
                    status: { type: 'string' as const, enum: ['pending', 'completed', 'failed'] },
                    revealed: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              npcs: {
                type: 'array' as const,
                maxItems: 20,
                items: {
                  type: 'object' as const,
                  required: ['name', 'role', 'known_info', 'hidden_info'] as const,
                  properties: {
                    name: { type: 'string' as const, maxLength: 200 },
                    role: { type: 'string' as const, maxLength: 200 },
                    known_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    },
                    hidden_info: {
                      type: 'array' as const,
                      items: { type: 'string' as const, maxLength: 500 },
                      maxItems: 50
                    }
                  },
                  additionalProperties: false
                }
              },
              complications: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['description', 'probability', 'triggered'] as const,
                  properties: {
                    description: { type: 'string' as const, maxLength: 500 },
                    probability: { type: 'number' as const, minimum: 0, maximum: 1 },
                    triggered: { type: 'boolean' as const }
                  },
                  additionalProperties: false
                }
              },
              rewards: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['type', 'amount', 'description'] as const,
                  properties: {
                    type: { type: 'string' as const, maxLength: 100 },
                    amount: { type: 'number' as const, minimum: 0 },
                    description: { type: 'string' as const, maxLength: 500 }
                  },
                  additionalProperties: false
                }
              },
              revealed_info: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 100
              },
              created_at: { type: 'string' as const, maxLength: 50 },
              ...MISSION_PAY
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    consequence_state: {
      type: 'object' as const,
      required: ['active', 'triggered_history'] as const,
      properties: {
        active: {
          type: 'array' as const,
          maxItems: 100,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'description', 'trigger_type', 'effects', 'status', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              description: { type: 'string' as const, maxLength: 1000 },
              trigger_type: { type: 'string' as const, enum: ['reactive', 'time_based'] },
              reactive_conditions: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['field', 'operator', 'value'] as const,
                  properties: {
                    field: { type: 'string' as const, maxLength: 100 },
                    operator: { type: 'string' as const, enum: ['gt', 'lt', 'eq', 'gte', 'lte', 'changed'] },
                    value: { oneOf: [{ type: 'number' as const }, { type: 'string' as const, maxLength: 200 }] }
                  },
                  additionalProperties: false
                }
              },
              time_trigger: {
                type: 'object' as const,
                required: ['type'] as const,
                properties: {
                  type: { type: 'string' as const, enum: ['sessions_delay', 'in_game_time'] },
                  delay_sessions: { type: 'number' as const, minimum: 0, maximum: 1000 },
                  trigger_time: { type: 'string' as const, maxLength: 50 }
                },
                additionalProperties: false
              },
              effects: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 20
              },
              status: { type: 'string' as const, enum: ['pending', 'triggered', 'resolved', 'expired'] },
              created_at: { type: 'string' as const, maxLength: 50 },
              triggered_at: { type: 'string' as const, maxLength: 50 },
              resolved_at: { type: 'string' as const, maxLength: 50 }
            },
            additionalProperties: false
          }
        },
        triggered_history: {
          type: 'array' as const,
          maxItems: 500,
          items: {
            type: 'object' as const,
            required: ['id', 'name', 'description', 'trigger_type', 'effects', 'status', 'created_at'] as const,
            properties: {
              id: { type: 'string' as const, maxLength: 100 },
              name: { type: 'string' as const, maxLength: 200 },
              description: { type: 'string' as const, maxLength: 1000 },
              trigger_type: { type: 'string' as const, enum: ['reactive', 'time_based'] },
              reactive_conditions: {
                type: 'array' as const,
                maxItems: 10,
                items: {
                  type: 'object' as const,
                  required: ['field', 'operator', 'value'] as const,
                  properties: {
                    field: { type: 'string' as const, maxLength: 100 },
                    operator: { type: 'string' as const, enum: ['gt', 'lt', 'eq', 'gte', 'lte', 'changed'] },
                    value: { oneOf: [{ type: 'number' as const }, { type: 'string' as const, maxLength: 200 }] }
                  },
                  additionalProperties: false
                }
              },
              time_trigger: {
                type: 'object' as const,
                required: ['type'] as const,
                properties: {
                  type: { type: 'string' as const, enum: ['sessions_delay', 'in_game_time'] },
                  delay_sessions: { type: 'number' as const, minimum: 0, maximum: 1000 },
                  trigger_time: { type: 'string' as const, maxLength: 50 }
                },
                additionalProperties: false
              },
              effects: {
                type: 'array' as const,
                items: { type: 'string' as const, maxLength: 500 },
                maxItems: 20
              },
              status: { type: 'string' as const, enum: ['pending', 'triggered', 'resolved', 'expired'] },
              created_at: { type: 'string' as const, maxLength: 50 },
              triggered_at: { type: 'string' as const, maxLength: 50 },
              resolved_at: { type: 'string' as const, maxLength: 50 }
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    },
    rendering_context: {
      type: 'object' as const,
      required: ['player_location', 'known_locations', 'detail_overrides'] as const,
      properties: {
        player_location: { type: 'string' as const, maxLength: 200 },
        known_locations: {
          type: 'array' as const,
          items: { type: 'string' as const, maxLength: 200 },
          maxItems: 500
        },
        detail_overrides: {
          type: 'object' as const,
          additionalProperties: {
            type: 'string' as const,
            enum: ['immediate', 'adjacent', 'distant', 'rumored']
          },
          maxProperties: 100
        }
      },
      additionalProperties: false
    }
  },
  required: ['character', 'npcs', 'locations', 'facts', 'reputation', 'corpo_heat'] as const,
  additionalProperties: false
};
