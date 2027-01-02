# Cyberpunk Red Game Data Schema

**Purpose**: This document explains what each field means in the game data catalog. Use this for interpreting data when generating narrative, making rulings, or explaining mechanics to players.

**Source**: catalog rows are extracted from the player's own sourcebook PDFs at import and written to `data/expansions/<slug>.json` (served by `GET /api/catalog`). No catalog data is committed to the repo. Types live in `src/shared/types/gamedata.ts`; validators in `src/shared/data/catalogGuards.ts`. Field meanings follow the Cyberpunk Red Core Rulebook (R. Talsorian Games, 2020).

**Content policy**: this file documents row *shapes* only. It reproduces no R. Talsorian stat blocks, price tables or rule text; every example below is invented and marked `[EXAMPLE]`. Rules are summarised in our own words with page references; the player's own imported PDF is the authority for real values.

---

## Weapons (`weapons`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Weapon name (e.g., "[EXAMPLE] Sample Pistol") |
| `type` | enum | Weapon category: `melee`, `ranged`, or `exotic` |
| `damage` | string (exotic: optional) | Dice notation for damage (e.g., "2d6" = roll 2 six-sided dice; the value is illustrative). Never a word such as `special`: an exotic without its own dice takes its counterpart's (#475), or has none |
| `rof` | number (exotic: optional) | **Rate of Fire** - Number of shots per turn. `1` = semi-auto, `2` = standard auto, `3+` = high ROF. Read from the printed column only; no default (#475) |
| `magazine` | number? | Ammo capacity before reload (undefined for melee weapons) |
| `cost` | number | Price in Eurodollars (eb) |
| `skill` | string | Governing skill name (a skill name from the `skills` category) |
| `concealable` | boolean | **Can this weapon be hidden under clothing?** `true` = can be hidden under clothing, `false` = obvious |
| `availability` | enum | Market rarity tier (see Availability section) |
| `quality` | enum? | Weapon quality tier: `poor`, `average`, `excellent` (Core Rulebook PDF p.343: Excellent adds +1 to the attack check, Poor jams on a Critical Failure; the tier also sets the price category). Defaults to `average` if omitted. Extraction sets it on exotics only (#475: as printed, else `average`) |
| `hands` | 1 \| 2? | Hands needed to use the weapon (Core PDF p.95, p.342); absent on melee class rows |
| `melee_class` | enum? | `light`, `medium`, `heavy`, `very_heavy`: the melee weapon class (Core PDF p.93); an exotic with a class and no skill attacks as melee |
| `ammo_type` | enum? | The ammunition category it fires, by calibre for a pistol or rifle (`medium_pistol`, `heavy_pistol`, `very_heavy_pistol`, `rifle`; `bullet` when the cell gives a pistol no size), else one of the `ammunition` categories (#597) |
| `alt_fire` | object? | Alternate fire modes printed with the row: `autofire` (integer 2-10), `suppressive_fire`, `shotgun_shell`, `explosive` (`true` only); at least one key |
| `counterpart` | string? | Exotics only, set by code: the ordinary weapon whose missing stats it took (Core PDF p.96, p.348) |
| `burns` | number? | Exotics only, set by code from the weapon's own text (#773): HP that a target it set on fire loses at the end of each Turn (1-20) |
| `no_critical_injury` | true? | Exotics only, set by code the same way: its damage causes no Critical Injury |
| `exotic_rules` | object? | Exotics only, set by code the same way (#598): what the weapon's own text says of its magazine, ammunition, firing and hits (`ExoticRules`, `src/shared/combat/exoticRules.ts`). There, even as `{}`, means that the text was read, so what it does not say is as with the `counterpart` |
| `notes` | string? | Special rules or restrictions |
| `description` | string? | Brief mechanical description |
| `flavorText` | string? | Narrative description from sourcebook |

### Weapon Quality System

Applies only to weapons with the `quality` field (Core Rulebook PDF p.343, FAQ p.2). Quality never changes the weapon's damage. `excellent` adds +1 to the attack check; `poor` jams on a Critical Failure (a natural 1) on any attack with it, hit or miss, and a jammed weapon cannot attack until the jam is cleared (an Action). The tier also moves the weapon to another price category; the prices are in the rulebook and are not reproduced here. In the app (#470) the quality comes from the inventory row (catalog row first), the jam is stored on that row and `POST /api/game/clear-jam` clears it.

**Illustrative example (invented values):**
- [EXAMPLE] Sample Pistol (average): damage `2d6`, no attack modifier
- [EXAMPLE] Sample Pistol (poor): damage `2d6`, jams on a natural 1
- [EXAMPLE] Sample Pistol (excellent): damage `2d6`, +1 to the attack check

### Table columns and exotic counterparts (#475)

The extractor reads every printed weapon-table column: skill, magazine with its ammunition kind, hands, concealable, melee class and the alternate-fire line. On a row matched to an LLM row the printed stats win; `alt_fire`, `ammo_type`, `melee_class` and `counterpart` never come from the LLM. An exotic works as the ordinary weapon its own text names, so it takes that weapon's missing fields (never its alternate fire or quality); an exotic naming none keeps no damage and is listed for review.

**Illustrative example (invented values):**
```json
{ "name": "[EXAMPLE] Sample Pistol", "type": "ranged", "skill": "Handgun", "damage": "2d6", "rof": 2, "magazine": 8,
  "ammo_type": "heavy_pistol", "hands": 1, "concealable": true, "alt_fire": { "autofire": 3 }, "cost": 50, "availability": "costly" }
{ "name": "[EXAMPLE] Glow Pistol", "type": "exotic", "description": "Fires like a sample pistol, but glows.",
  "damage": "2d6", "skill": "Handgun", "rof": 2, "magazine": 8, "ammo_type": "heavy_pistol", "hands": 1, "concealable": true,
  "counterpart": "[EXAMPLE] Sample Pistol", "quality": "average", "cost": 120, "availability": "premium" }
{ "name": "[EXAMPLE] Sample Club", "type": "melee", "melee_class": "medium", "damage": "2d6", "rof": 2, "concealable": false,
  "cost": 50, "availability": "costly" }
```

---

## Weapon Attachments (`weapon-attachments`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Attachment name |
| `cost` | number | Price in Eurodollars (eb) |
| `availability` | enum | Market rarity tier |
| `slot_cost` | number | **Attachment slots consumed** - Slots an attachment uses (see Attachment Slot Rules). |
| `eligible_weapons` | string[] | **What weapons can use this?** Categories: `"shoulder_arms"`, `"all_ranged"`, `"all_ranged_except_bows_crossbows"`, specific weapon names |
| `prevents_concealment` | boolean | **Does this attachment make the weapon impossible to hide?** `true` = weapon can no longer be concealed `false` = doesn't affect concealability |
| `effect` | string | Mechanical benefit description |
| `special_requirements` | string? | Prerequisites (e.g., "[EXAMPLE] Requires some other installed item") |
| `restrictions` | string? | Usage limitations (e.g., "[EXAMPLE] Only one of this kind per weapon") |
| `does_not_stack_with` | string[]? | Incompatible with other items (e.g., "[EXAMPLE] Other Sample Item") |
| `description` | string? | Brief explanation |

### Attachment Slot Rules

Summary (Core Rulebook, weapon attachment rules): ordinary ranged weapons have a fixed number of attachment slots, exotic and melee weapons take none, and an attachment may use more than one slot. Attachments can be combined until the slots are full. The slot counts are rulebook values, held in `slot_cost` on imported rows.

---

## Ammunition (`ammunition`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Ammo type name |
| `cost` | number | Price (see `cost_unit` for quantity) |
| `cost_unit` | enum | `per_10_units` (standard ammo sold in boxes of 10) or `per_unit` (grenades/rockets sold individually) |
| `availability` | enum | Market rarity tier |
| `compatible_ammo_types` | enum[] | **What ammo categories can use this?** Options: `bullet` (pistols, rifles), `slug` (shotgun solid projectile), `shell` (shotgun pellets), `arrow` (bows/crossbows), `grenade` (grenade launchers), `rocket` (rocket launchers) |
| `effect` | string | Primary mechanical effect description |
| `special_effect` | object? | Structured special mechanics (see Special Effect Structure) |
| `requirements` | string? | What you need to use this (e.g., "[EXAMPLE] Some installed item") |
| `restrictions` | string? | Usage limitations (e.g., "[EXAMPLE] Does not stack") |
| `description` | string? | Brief explanation |

### Special Effect Structure

When ammo has complex mechanics, the `special_effect` object provides structured data:

```typescript
special_effect?: {
  damage_type?: 'direct_hp' | 'standard';           // 'direct_hp' bypasses armor SP
  resistance_check?: {                                // Target must make a resistance roll
    skill: string;                                    // a skill name
    dv: number;                                       // Difficulty Value to beat
  };
  critical_injury?: string;                           // Critical injury type if resistance fails
  duration?: string;                                  // How long the effect lasts
  area_of_effect?: string;                            // Blast radius or spread
}
```

### Ammo Compatibility Notes

`compatible_ammo_types` lists the ammo categories (`bullet`, `slug`, `shell`, `arrow`, `grenade`, `rocket`) a row can be used with. Launcher categories (`grenade`, `rocket`) are launcher-only. Which categories a given ammo type allows is a rulebook statement (Core Rulebook, ammunition section); the row carries it as data.

**Illustrative example:** `[EXAMPLE] Sample Rounds` with `compatible_ammo_types: ["bullet", "slug"]` can be loaded in weapons that fire those categories but not in a shell weapon.

---

## Armor (`armor`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Armor name |
| `sp` | number | **Stopping Power** - How much damage the armor blocks per hit. When armor takes damage, SP is reduced (ablation). When SP reaches 0, armor is destroyed. |
| `penalty` | number | **REF/DEX/MOVE stat penalty** - How much this armor reduces Reflexes, Dexterity, and Movement stats while worn. Integer, 0 or negative (catalog guard accepts -10..0); `0` = no penalty. Only the single worst penalty among the worn pieces applies, once (never summed). |
| `covers` | enum[] | **Body locations protected**: `head`, `body`, or both. Most armor covers one location; a "set" item may cover both (`is_set: true`, see the extraction pipeline notes in CLAUDE.md). |
| `cost` | number | Price in Eurodollars (eb) |
| `availability` | enum | Market rarity tier |
| `notes` | string? | Special rules (e.g., "[EXAMPLE] covers both locations") |
| `description` | string? | Brief mechanical description |
| `flavorText` | string? | Narrative description from sourcebook |

### Armor Mechanics

Summary of the rules these fields feed (Core Rulebook armor and damage rules, and its armor tables):

- Armor reduces incoming damage by its SP, and a hit that gets through wears the armor down (ablation). Head and body armor track SP separately.
- A worn piece's `penalty` applies immediately; with several pieces only the single worst penalty applies, once (Core Rulebook PDF p.97, p.185). It lowers REF, DEX and MOVE.
- Only one armor per location (one head, one body) is worn at a time; a shield is the exception and is used alongside body armor.
- A shield is an armor row with `hp` (integer 0-100) and no `sp`: it tracks Hit Points instead of SP and occupies an arm. See "Shields (#286)" in CLAUDE.md for how the app handles `current_hp`, equip and repair.

**Illustrative example (invented):** `{ "name": "[EXAMPLE] Sample Vest", "sp": 7, "penalty": -1, "covers": ["body"], "cost": 120, "availability": "costly" }`

---

## Availability Tiers

The `availability` field indicates how hard an item is to find on the market. The tier names are code constants (the enum accepted by the guards); the price bands that go with each tier are defined by the Core Rulebook (price categories table) and are not reproduced here.

Tiers, from most to least common: `cheap`, `everyday`, `costly`, `premium`, `expensive`, `very_expensive`, `luxury`, `super_luxury`.

**Note:** `cost` is the printed price and `availability` the printed tier; the two are stored independently and need not agree with any band.

---

## Skills (`skills`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Skill name |
| `stat` | string | Governing stat abbreviation (e.g., 'REF', 'INT', 'TECH') |
| `category` | enum | Skill category: `awareness`, `body`, `control`, `education`, `fighting`, `performance`, `ranged_weapon`, `social`, `technique` |
| `description` | string | What the skill covers and what a Base of 10, 14 and 18 can do, as printed (at most 2000 characters). The Core Rulebook's own text (PDF p.132-143) is read by `parseSkillTexts`, without the LLM; an entry that is not whole keeps the extracted text |
| `cost_multiplier` | number? | IP cost multiplier for improvement. `2` = a "x2 skill" costs double Improvement Points. Defaults to `1` if omitted. |

**x2 Skills**: a skill the rulebook marks as x2 has `cost_multiplier: 2`, meaning it costs twice as many Improvement Points to raise.

---

## Gear (`gear`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Item name |
| `category` | string | Item category (e.g., "[EXAMPLE] Tools") |
| `cost` | number | Price in Eurodollars (eb) |
| `description` | string? | What it does and how to use it. Where the book has a longer text of its own (Core Rulebook PDF p.353-356), `withGearTexts` stores that one (#608, at most 2000 characters); bonuses to Skills are read from it at use time |

- **Table pass (#476, Core Rulebook PDF p.101-102)**: a gear table whose name column is headed exactly `Item` is read in code (exact header match, gear only). `availability` is the tier printed in the cost cell (e.g. `[EXAMPLE] 20eb (Everyday)` -> `everyday`), else the band of the price. A description cell over 2000 characters is left out, not cut.

---

## Fashion (`fashion`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Clothing/accessory name |
| `category` | string | Slot as printed (one of `FASHION_SLOTS`, e.g. "Hats") |
| `style` | string | Style name as printed (e.g., "[EXAMPLE] Sample Style"); required |
| `cost`, `availability` | number, enum | From the price table cell |
| `style_descriptors` | string[]? | The style's descriptor words (<= 20, each <= 200 chars), e.g. `["[EXAMPLE] Shiny", "[EXAMPLE] Loud"]` |
| `description` | string? | Style description |

- **Descriptors (#476, Core Rulebook PDF p.329)**: `style_descriptors` comes from the two-column Fashion Trend table (`parseFashionTrendTable`, one parse per run, at most 100 styles, lines over 1024 characters skipped). The table wins over LLM words; a style the table does not list keeps its LLM words, and without any there is no field (#252). The price-table row labels are never read for descriptors (Docling moves words between labels). The trend table is stored only as this field.

**Fashion vs Armor**: Fashion items provide style but no protection. Armor provides protection but may not be socially acceptable (e.g., combat armor at a formal event).

---

## Cyberware (`cyberware`)

See the TypeScript interface in `gamedata.ts`. Cyberware has a complex hierarchical structure (Neural Link → Chipware Socket → Skill Chips) and is documented there.

`description` (string, <= 2000) is the longest text the book's own item tables print for the piece (`parseCyberwareTexts`, #549), else the extracted one. What the piece does is read from it at use time: BODY effects (#487), Speedware (#548), Skill bonuses (#549).

`requires` (string, <= 200) holds the prerequisite as the book prints it and is never rewritten at extraction. It is parsed at read time (`parseRequires`, `src/shared/data/cyberwarePrereqs.ts`, #477) against the merged catalog into alternative hosts (`"[EXAMPLE] Hub A or [EXAMPLE] Hub B"`), STAT minimums and other required cyberware (`"BODY 8 and 2 [EXAMPLE] Muscle Graft Kits"`, plural drift matched by meaning key). Compound text with any piece that does not resolve never installs (fail closed). `limb_type` (`arm`, `leg`, `both`, `covering`) gives a cyberlimb option its default host, and `meat_limb` lets it be the one piece of a natural limb.

---

## Critical Injuries (`critical-injuries`)

See `CriticalInjuryRecord` in `gamedata.ts`.

At runtime critical injuries are a **flat array of named records** (like every other category):

```typescript
interface CriticalInjuryRecord {
  name: string;
  location: 'body' | 'head';
  roll: number;               // 2d6 result, integer 2-12
  effect: string;             // "Injury Effect" column, max 2000 chars
  quick_fix: string;          // "Quick Fix" column verbatim, e.g. "[EXAMPLE] Paramedic DV10", "N/A" (max 500)
  treatment: string;          // "Treatment" column verbatim, e.g. "[EXAMPLE] Surgery DV10" (max 500)
  death_save_penalty: number; // Base Death Save Penalty increase, integer 0-10
  source?: string;
}
```

The Core Rulebook tables are 2d6 (rolls 2-12, 11 rows per location), so the Core tables have 22 rows (11 body + 11 head, 2d6), extracted at import as a flat array of records; no critical-injury data is committed. `death_save_penalty` is 1 for rows whose effect text states the base Death Save Penalty increases (Core Rulebook critical injury tables), else 0. `normalizeCriticalInjuries()` (`src/shared/data/criticalInjuries.ts`) keeps only integer rolls 2-12 and returns `[]` for non-array input, so the old d6 `{ body: { "1": {...} }, head: {...} }` table is no longer read. Names can repeat across body and head, so corrections address records as `location:name` (e.g. `head:[EXAMPLE] Sample Injury`); a plain name applies only when it is unique. A later source never shadows an earlier core/base row with the same `location|roll` (GameDataService precedence pass).

---

## Programs (`programs`, extracted, #261)

Programs, Black ICE, Demons, Cyberdecks and Cyberdeck Hardware share one category (`NetrunnerProgram` in `gamedata.ts`).

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | As printed (<=100, the netrun state schema cap) |
| `type` | enum | `booster`, `defender`, `attacker`, `black_ice`, `cyberdeck`, `hardware`, `demon`, `utility`; required |
| `class` | string? | Class cell as printed, without any "Icon:" text (<=100) |
| `cost`, `availability` | number, enum | From the Cost cell |
| `slot_cost` | number | Combat types: derived from the rule as written (Core Rulebook p.371: Black ICE uses more Option Slots than other programs); hardware keeps its printed value. Integer 0-20 |
| `slots` | number? | Option slots a Cyberdeck provides. Integer 0-20 |
| `stats` | object | Combat types only: `{ atk, def, rez }` integers (ATK/DEF 0-20, REZ 0-100); Black ICE also `per`, `spd` (0-20) and REZ 1-100. Removed from non-combat types |
| `effect`, `description`, `notes`, `icon` | string? | Prose (<=2000/2000/1000/1000) |
| `demon_stats` | object? | Demons only (#476, Core Rulebook PDF p.373): `{ rez 1-100, interface 0-20, net_actions 0-10, combat_number 0-30 }` integers, all four or none (caps invented). Example: `{ "rez": 9, "interface": 2, "net_actions": 1, "combat_number": 11 }` ([EXAMPLE] values) |

- **Table authority**: stats come from the PDF program tables (exact `PER`/`SPD`/`ATK`/`DEF`/`REZ` headers). For a row the table pass found, the table decides `stats`, `class` and a combat `type`; a table row whose stat cells do not parse removes the stats, so the row is dropped and counted. The LLM keeps the prose fields.
- **Duplicates**: the Core Rulebook prints its program tables twice, plus #273 recovered copies; one table row per folded name is kept (a row outside a recovered block first, then a row with stats). Disagreeing copies are listed in `extraction_metadata.programs.table_conflict_names`; names whose stats came only from the LLM in `unverified_stats_names` (each at most 50 names).
- **Precedence**: programs are a precedence category keyed by the folded name (`dedupNameKey`): a supplement never shadows a core program, and a core-file row the guard drops still blocks a supplement row with its name.
- **Demons (#476)**: a programs table whose header cells include exactly `REZ`, `Interface`, `NET Actions` and `Combat Number` is read by its own builder and gives a `demon` row with `demon_stats`, or no row when a cell does not parse (never a partial row, never a `utility` row); a header with ATK/DEF/REZ is always the combat table. A Demon has no `stats` and no `slot_cost` (the book prints none). Netrunning does not read `demon_stats` yet. Copies with different `demon_stats` are listed in `table_conflict_names`.
- **Existing installs**: re-extract the Core Rulebook with `categories: ['programs']` (`NORMALIZATION_VERSION` is unchanged). Until then, stat-less combat programs are dropped and netrunning answers 409 for Black ICE.

---

## Vehicles (`vehicles`)

`Vehicle` in `gamedata.ts`, mirroring `VEHICLES_SCHEMA` in `src/main/services/GameDataExtractor.ts` (`additionalProperties: false`).

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | Vehicle name; required (<=200) |
| `cost` | number | Price in Eurodollars (eb), >= 0; required |
| `availability` | enum | Market rarity tier (see Availability section); required |
| `category` | string? | Vehicle type as printed (<=100) |
| `seats` | number? | Number of seats, >= 0 (per room when `per_room`) |
| `sdp` | integer? | Structural Damage Points, 1-1000 |
| `combat_move` | integer? | Combat speed in MOVE, 0-100 |
| `narrative_mph`, `narrative_kph` | integer? | Narrative speed, 0-10000 each (both or neither) |
| `per_room` | `true`? | Seats and cost are per room; such a row is sold only with a number of rooms (`withRooms`, `vehicles.ts`), never at character creation |
| `min_rooms` | integer? | The smallest number of rooms of a `per_room` vehicle, 1-50 (#587); without it the craft cannot be bought |
| `description` | string? | Prose (<=2000) |
| `notes` | string? | Special rules (<=1000) |
| `source` | string? | Sourcebook slug, set by the loader (not the extractor); Core Rulebook rows carry `source: cyberpunk-red` |

- **Table only (#476, Core Rulebook PDF p.191-192)**: `seats`, `per_room`, `min_rooms`, `sdp`, `combat_move` and `narrative_*` come only from the printed vehicle table (exact `SDP`, `Seats`, `Speed (Combat)`, `Speed (Narrative)` headers; anchored, length-capped cell parsers). LLM values are stripped and a cell that does not parse (e.g. `see text`) leaves the field out. Caps are invented. Example row ([EXAMPLE] values): `{ "name": "[EXAMPLE] Hover Sled", "cost": 30000, "availability": "super_luxury", "seats": 2, "sdp": 40, "combat_move": 12, "narrative_mph": 80, "narrative_kph": 129 }`.

---

## Lifepath (`lifepath`, extracted, #260)

**No lifepath data ships.** Owner decision (#260 / #249, 2026-11-08): lifepath is extracted at import from the player's own Core Rulebook, and there is no fallback or template. The former `lifepath.json` was deleted; `GameDataService` never reads a base lifepath file (`readCategory('lifepath')` is always `[]`).

| Field | Type | Description |
|-------|------|-------------|
| `table` | string | Slug `^[a-z][a-z0-9_]{0,63}$`: one of the 19 generic slugs (`LIFEPATH_GENERIC_TABLES`), or `<role>_<heading slug>` for role tables (e.g. `<role>_<heading slug>`) |
| `table_label` | string | Heading or column header as printed (<=120) |
| `role` | string? | One of the 10 Core roles, only on role tables (extractor maps it case-insensitively) |
| `die` | 6 \| 10 | From "Roll 1d6" / "Roll 1d10" |
| `roll_min`, `roll_max` | integer | `1 <= roll_min <= roll_max <= die`; a range cell `1-2` gives 1 and 2 |
| `result` | string | Cell text (1-500) |
| `detail` | string? | A second, describing column (languages, a description) (<=500) |

- **Key and precedence**: corrections address a row as `table:roll_min` (`catalogItemKey`); the precedence key is `table|roll_min`. The first source holding a table owns it: a supplement never shadows a core row or fills a gap in a core table. Lifepath is not purchasable.
- **Split columns**: a table with several result columns becomes one table per column (a table with columns A and B becomes `<table>_a` and `<table>_b`).
- **Completeness (Core only)**: a generic table is complete when its rows share one die and cover `1..die` with no gap or overlap (`isCompleteLifepathTable`). Fewer than all `LIFEPATH_GENERIC_TABLES.length` complete tables gives `status: suspicious` and `incomplete_reason: "<n> of <total> Core Rulebook lifepath tables extracted"`. A present role table with a gap or overlap also gives `suspicious`, with `incomplete_reason: "<complete> of <present> Core Rulebook lifepath tables extracted"` (#311); the auto-retry is merged per table with the first pass (`mergeLifepathPasses`).
- **Evidence gating**: the LLM pass runs only on a document with a heading line naming Lifepath; chunks are sent only when they carry that heading or a `Roll 1d6`/`Roll 1d10` line. A supplement without that heading is `success`/0 with no LLM call.
- **Chunk-boundary risk**: a table split across a 25 KB chunk boundary loses its heading in the continuation chunk, which is not sent; the table is then incomplete and the Core entry `suspicious` (tested), never silently `success`.
- **Item cap**: lifepath uses `max(max_items_per_category, 1500)`, so a lower admin cap does not apply to it (the Core book has several hundred rows).
- **Roller (rules as written, Core Rulebook PDF lifepath chapter, p.52-53)**: The count-based tables (friends, enemies, tragic love affairs) roll a die-based count with a floor of 0 (p.52-53); each enemy then rolls on each enemy column and a revenge table. Every other table is rolled once. Incomplete tables are skipped.
- **Existing installs**: re-extract the Core Rulebook with `categories: ['lifepath']` (`NORMALIZATION_VERSION` is unchanged).

---

## Situational modifiers (`situational-modifiers`, extracted, #468)

**No rows ship.** The rulebook's situational roll-modifier table (Core Rulebook PDF p.131) is extracted at import from the player's own PDF; there is no base file or template. Not purchasable. Read by `GameDataService.getSituationalModifiers()` (server) and `getSituationalModifiers()` in `GameDataLoader` (renderer); both skip `source === 'template'` rows.

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `name` | string | Yes | The condition as printed, 1-200 characters, never a prototype-named key, non-blank after invisible characters are removed |
| `value` | integer | Yes | -10..10, added to the roll's pool (positive values allowed for supplements) |
| `description` | string | No | At most 2000 characters |
| `source` | string | No | Set by `GameDataService` at load |

Own keys are an allowlist (Ajv `additionalProperties: false` and the shared guard `CATALOG_VALIDATORS['situational-modifiers']`, same bounds). Admin corrections may patch `name`, `value` and `description`.

- **Evidence gate**: a heading line matching `/^#{1,6}[^\n]{0,80}\bmodifier examples?\b/i` (the Core heading is Docling mixed case with a glyph). Without it the category is `success`/0 and no LLM call is made.
- **Table first**: `parseSituationalModifierTable` reads, under every evidence heading, the first pipe table before the next heading: a 2-cell header whose second cell names a modifier, a separator, then rows of a name and a signed integer (`-`, U+2212 minus and U+2013 en dash count as minus). A complete parse needs no LLM call; otherwise the LLM reads the evidence chunks only and its rows join the table rows by name. When rows are still missing the category is `suspicious` (`Situational modifier table only partly read`).
- **Precedence**: the first source per `dedupNameKey(name)` wins (a supplement never shadows a Core row).
- **Existing installs**: `UPGRADE_VERSION` 6 re-extracts this category for the Core Rulebook only, when its file has no `situational-modifiers` metadata entry. Supplements with the heading get their entry on their next full run (harmless until then: a missing entry is neither partial nor failed).

## Role templates (`role-templates`, extracted, #484, #485, #486)

**No rows ship.** The STAT tables that the Streetrat and Edgerunner creation methods roll on (Core Rulebook PDF p.74-78), the role skill lists they use (p.87-90) and the starting kits they get (p.99, p.104, p.118) are read at import from the player's own PDF; there is no base file or template. Not purchasable. Read by `getRoleTemplates()` in `GameDataService` (server) and `GameDataLoader` (renderer).

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `name` | string | Yes | `<Role> STAT template`, `<Role> skill template` or a kit name, 1-200 characters |
| `role` | string | Yes | One of `CYBERPUNK_ROLES` |
| `kind` | string | Yes | `stats`, `skills`, `kit-weapons`, `kit-outfit` or `kit-cyberware` (`ROLE_TEMPLATE_KINDS`) |
| `rows` | object[10] | `stats` only | One object per roll 1-10; each holds exactly the ten STATs as integers 1-10 |
| `skills` | object[20] | `skills` only | `{ name, level }`: a skill once (1-100 characters) at the Streetrat's level 2-6. A bare specialisation base (`Science`) means the player picks one |
| `text` | string | kits only | The printed kit cell, at most 1500 characters; `or` joins the options of a pick-one entry, `xN` is a count |
| `humanity_loss` | integer | `kit-cyberware` only | The printed total |
| `source` | string | No | Set by `GameDataService` at load |

- **No LLM**: `parseRoleStatTables` (`src/main/services/roleTemplates.ts`) reads a table only when the nearest non-blank line above it is a role name, its header is `Roll` plus the ten STATs, and rolls 1-10 are all complete. `parseRoleSkillTables` reads the tables that hold several roles side by side: the roles of the first row, the `Skill`/`Lvl` pairs of the second and the pairs of each of the 20 body rows must be the same number, and each list must hold every Basic Skill. Shifted cells are read in order; the `(x2)` and `(choose 1)` notes are dropped. Any other table is left out, never repaired. `parseRoleKitTables` keeps the kit cells as text.
- **Kits are read at use time**: `roleKit` (`src/shared/data/roleKits.ts`) matches the text with the catalog. An item it cannot resolve makes the role's kit unavailable; it is never guessed.
- **Completeness (Core only)**: fewer than 50 rows (five kinds for ten roles) gives `status: suspicious` and `incomplete_reason: "<n> of 50 Core Rulebook role templates extracted"`.
- **Precedence**: the first source per `role|kind` wins.
- **Existing installs**: `UPGRADE_VERSION` 9 re-extracts this category for the Core Rulebook when its file has no `role-templates` metadata entry, and version 10 when it has STAT rows but no skill rows, version 11 when it has no kit rows (no LLM call).

## NET Architecture (`net-architecture`, extracted, #573)

**No rows ship.** The three tables that build a NET Architecture (Core Rulebook PDF p.211-212), its Defenses and its prices are read at import from the player's own PDF; there is no base file or template. Not purchasable. Read by `getNetArchitecture()` in `GameDataService` (server) and `GameDataLoader` (renderer).

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `name` | string | Yes | Set in code, unique per row (the correction key) |
| `kind` | string | Yes | `difficulty`, `lobby` or `body`; or a Defense (#582): `active`, `emplaced`, `environmental`; or a price (#585): `price-floors`, `price-feature`, `price-defense` (`NET_ARCHITECTURE_KINDS`) |
| `rating` | string | `difficulty`, `body` | `basic`, `standard`, `uncommon` or `advanced` (`NET_RATINGS`) |
| `dv` | integer 1-30 | `difficulty`, `price-feature`, `price-defense` | The DV of every Password, File and Control Node of that rating; the DV a price is for (a Defense: to counter it) |
| `min_floors`, `max_floors` | integer 1-30 | `price-floors` | The floor counts this price per floor is for |
| `portable` | boolean | `price-floors` | Whether the server can be carried |
| `max_control_nodes` | integer 0-30 | No | `price-floors`: absent where the book prints no maximum |
| `cost` | integer 1-1,000,000 | prices | In eurobucks: per floor, per Password/File/Control Node, per Defense |
| `rank` | integer 1-10 | `difficulty` only | The Interface rank with a fighting chance |
| `risky_rank` | integer 1-10 | No | `difficulty` only: this rank or lower may die in there; absent where the book prints none |
| `roll` | integer | `lobby` 1-6, `body` 3-18 | The die result |
| `text` | string | `lobby`, `body` | What the floor holds, as printed, at most 100 characters; read by `readFloorEntry` when an Architecture is rolled (#575) |
| `description` | string | Defenses | As printed: what it is, what it carries, the DV to counter it |
| `trigger` | string | No | Defenses: the printed default trigger |
| `data` | string | Defenses | As printed: MOVE, HP, Combat Number, Perception DV |
| `source` | string | No | Set by `GameDataService` at load |

- **Defenses** (#582, p.214-217, printed again on p.374-376): one row per Defense, its `kind` from the heading above the table, its name as printed, from the first table with a usable row. The texts are read at use time only (`src/shared/netrunning/defenseStats.ts`), so a fix there needs no re-extraction.
- **Prices** (#585, p.218-219, printed again on p.373-374): a row is read by what its cells say, not by their column, because Docling shifts them; a table with a row that is not clear is left out whole and its other copy is tried. Read by `readShopPrices` (`src/shared/netrunning/architecturePrice.ts`).
- **No LLM**: `parseNetArchitectureTables` (`src/main/services/netTables.ts`) takes a table by its exact header. A missing row, column or cell, or a cell of another form leaves the whole table out.
- **Completeness (Core only)**: fewer than 103 rows (4 + 6 + 64 + 18 Defenses + 11 prices) gives `status: suspicious`.
- **Precedence**: the first source per `kind|rating|roll` wins (prices: per kind and first floor count or DV).
- **Existing installs**: `UPGRADE_VERSION` 12 re-extracts this category for the Core Rulebook when its file has no `net-architecture` metadata entry, 13 when it has rows but no Defense, 14 when it has rows but no prices (no LLM call).

## Item Repair (`item-repair`, extracted, #495)

**No rows ship.** What repairing an item takes (Core Rulebook PDF p.141) is read at import from the player's own PDF; there is no base file or template. Not purchasable. Read by `getItemRepair()` in `GameDataService` (server) and `GameDataLoader` (renderer).

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `name` | string | Yes | Set in code from the printed category name, unique per row (the correction key) |
| `category` | string | An item | One of `PRICE_CATEGORIES`; a row has either this or `damage` |
| `damage` | string | A vehicle | `minor`, `major` or `destroyed` (#588); no `per_eb` |
| `dv` | integer 1-40 | Yes | DV of the TECH check |
| `hours` | integer 1-10,000 | Yes | Hours of work; a week is 168, a month 720 (30 days, our convention) |
| `per_eb` | integer 1-1,000,000 | No | The hours count once for each started step of this many eurobucks of the item's price |
| `source` | string | No | Set by `GameDataService` at load |

- **No LLM**: `parseItemRepair` (`src/main/services/repairTable.ts`) reads one printed sentence; unless all eight categories are in it exactly once, nothing is read.
- **Completeness (Core only)**: fewer than 8 rows gives `status: suspicious`.
- **Precedence**: the first source per `category` wins.
- **Existing installs**: `UPGRADE_VERSION` 15 re-extracts this category for the Core Rulebook when its file has no `item-repair` metadata entry, 39 when it has rows but none of a vehicle (#588; no LLM call). The three vehicle rows come from a sentence of their own, read by `getVehicleRepair()` (server).

## Medical Services (`medical-services`, extracted, #556)

**No rows ship.** The four medical tables of the Core Rulebook (PDF p.227-232: therapy, cyberware installation, bodysculpting, and what trauma costs in Humanity) and who comes when Trauma Team is called (p.225, #542) are read at import from the player's own PDF; there is no base file or template. Not purchasable. Read by `getMedicalServices()` in `GameDataService` (server) and `GameDataLoader` (renderer).

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `name` | string | Yes | As printed, with the kind of therapy, venue or sculpting |
| `kind` | string | Yes | `therapy`, `install`, `bodysculpt`, `trauma`, `team` or `team-call` |
| `therapy` | string | therapy | `addiction`, `standard` or `extreme` |
| `venue` | string | install, bodysculpt | `mall`, `clinic` or `hospital` |
| `sculpt` | string | bodysculpt | `standard` or `exotic` |
| `dv` | integer | therapy, install, bodysculpt | DV of the Medtech's check |
| `cost` | number | therapy, install, bodysculpt | Price of the bought service |
| `materials` | number | therapy, bodysculpt | What a Medtech who does it needs |
| `dice` | string | standard and extreme therapy | Humanity it gives back, `Nd6` |
| `humanity_loss` | string | trauma, exotic sculpting | `Nd6` |
| `description` | string | trauma | The printed examples |
| `count` | integer | team | How many of them come |
| `combat_number`, `sp`, `hp`, `move`, `body` | integer | team | As printed; MOVE and BODY are one number |
| `medtech` | true | No | A Medtech: gives first aid and puts the client into a Cryopump |
| `carries` | string[] | team | What they wield; a Handgun is named as the weapon table does (Pistol) |
| `skills` | string[] | team | Skills their Combat Number also stands for |
| `sides` | integer | team-call | The die for the Rounds until they arrive |
| `source` | string | No | Set by `GameDataService` at load |

- **No LLM**: `parseMedicalTables` (`src/main/services/medicalTables.ts`) takes each table by its header; a table with an unclear row is left out whole.
- **Completeness (Core only)**: fewer than 17 rows gives `status: suspicious`.
- **Precedence**: the first source per `kind` and name wins (therapy: per `therapy`).
- **Existing installs**: `UPGRADE_VERSION` 19 re-extracts this category for the Core Rulebook when its file has no `medical-services` metadata entry, 30 when it has rows but none of kind `team` (no LLM call).

## Range Table (`range-table`, extracted, #519)

**No rows ship.** The two range tables of the Core Rulebook (PDF p.174: single shot and Autofire) are read at import from the player's own PDF; there is no base file or template. Not purchasable. Read by `getRangeTables()` in `GameDataService` (server) and `GameDataLoader` (renderer); which row a weapon uses is `rangeRowFor` (`src/shared/combat/rangeTable.ts`).

| Field | Type | Notes |
|-------|------|-------|
| `name` | string | Label of the row for lists |
| `mode` | `single` \| `autofire` | Which of the two tables |
| `weapon` | string (1-60) | Weapon type as printed |
| `bands` | `{ from, to, dv }[]` (1-24) | Distances in m/yds, 0-10000, in order and without a gap; `dv` 1-50, `null` = out of range |

```json
{ "name": "[EXAMPLE] Tube range", "mode": "single", "weapon": "Tube", "bands": [{ "from": 0, "to": 9, "dv": 7 }, { "from": 10, "to": 30, "dv": null }] }
```

- **No LLM**: `parseRangeTables` (`src/main/services/rangeTables.ts`) takes a table by its header; an unclear row or header leaves the table out.
- **Precedence**: `mode|weapon`, first source wins.
- **Existing installs**: `UPGRADE_VERSION` 20 re-extracts this category for the Core Rulebook when its file has no `range-table` metadata entry (no LLM call).

## Special Moves (`special-moves`, extracted, #527)

**No rows ship.** What the Martial Arts Special Moves need and do is read at import from the player's own Core Rulebook (PDF p.179-181); there is no base file or template. Not purchasable. Read by `getSpecialMoves()` in `GameDataService` (server) and `GameDataLoader` (renderer). Only the six moves whose effects the app tracks (`SPECIAL_MOVES`, `src/shared/combat/specialMoves.ts`) have a row; each has exactly the fields its rule needs.

| Field | Type | Notes |
|-------|------|-------|
| `name`, `form` | string | The move and the form it belongs to |
| `move` | enum | `SPECIAL_MOVE_IDS` |
| `dv` | integer 1-50 | What the roll has to beat, for a move that is not rolled against the target |
| `requires` | `{ stat: WILL \| MOVE, min: 1-20 }` | STAT minimum |
| `injury`, `head_injury` | string (1-100) | Name of a row of `critical-injuries` |
| `ablate` | integer 1-20 | Extra SP all worn armor loses |
| `moved`, `reach` | integer 1-100 | m/yds |

```json
{ "name": "[EXAMPLE] Grab Escape", "move": "grab_escape", "form": "Judo", "dv": 7, "injury": "[EXAMPLE] Sore Arm" }
```

- **No LLM**: `parseSpecialMoves` (`src/main/services/martialArts.ts`) reads the text under each move's heading; a move with anything unclear gives no row.
- **Precedence**: `move`, first source wins.
- **Existing installs**: `UPGRADE_VERSION` 21 re-extracts this category for the Core Rulebook when its file has no `special-moves` metadata entry (no LLM call).

## Economy (`economy`, extracted, #616)

**No rows ship.** Lifestyles, housing and what a new character starts with are read at import from the player's own Core Rulebook (PDF p.106, p.154, p.161-162, p.339-340, p.378-379, p.343, p.382-386); there is no base file or template. Not purchasable. Read by `getEconomy()` in `GameDataService` (server) and `GameDataLoader` (renderer). A row has the fields of its `kind` only.

| Kind | Fields | Notes |
|------|--------|-------|
| `lifestyle` | `cost` (1-100,000,000), `description` | Cost per month, and what it covers |
| `housing` | `rent`, `price`, `corporate` | Rent per month and price to buy, `null` = not offered; no `price` = printed but not readable, so buying is refused until a correction adds it; `corporate: true` = a Corporation gives it (`rent` is `null`) |
| `start` | `who` (`exec` \| `everyone`), `housing`, `lifestyle` | Names of the rows a new character starts with |
| `corporate-home` | `rank` (1-10), `homes` (1-3) | #617, PDF p.154: from this Teamwork rank on the Exec's Corporation gives one of these homes, by the names of their rows |
| `operator` | `from`, `to` (1-10), `reach`, `night_market`, `haggle_percent` (1-90) | #619, PDF p.161-162: what a Fixer of these Operator ranks sources piece by piece (a price category), whether they can set up a Night Market and how far a won Haggle moves a price; ranks reached add up |
| `market-type` | `roll` (1-6), `description` | #620, PDF p.339: a kind of goods a Night Market can have, by the d6, and what the book says about it |
| `market-stock` | `goods`, `entries` (`from`, `to`, `text`; d100 without a gap) | #620, PDF p.339-340: what a shelf of these goods can have, as printed; read at use time by `src/shared/rules/nightMarket.ts` |
| `job-pay` | `danger` (`easy` \| `typical` \| `dangerous`), `description`, `pay` | #622, PDF p.382: what a job of this danger pays each person |
| `hustle` | `role`, `bands` (`from`, `to`; ranks 1-10 without a gap), `results` (6: `text`, `pay` per band) | #622, PDF p.383-386: what a free week of work brings this Role, by the d6 and the Role Ability rank |
| `service` | `cost`, `per?` (`hour` \| `night` \| `month` \| `job`), `treatment_dv?`, `bed?` | #623, PDF p.226, p.377: a price of the services list; `treatment_dv`: a hospital visit whose hardest treatment has at most this DV; `bed`: a night in a hospital bed |
| `weapon-quality` | `cost`, `poor`, `excellent` (`poor` < `cost` < `excellent`) | #607, PDF p.343: what a melee or ranged weapon of this standard price costs in Poor and Excellent Quality; exactly three rows or none |
| `motorpool` | `from`, `to` (1-10), `vehicles` (names as printed) | #592, PDF p.162-163: what a Nomad's Family lends from this Moto rank on; the bands cover 1-10 without a gap, or there are none |
| `vehicle-upgrade` | `rank`, `fits` and `except` (`all`, `land`, `sea`, `air` or a craft), `requires` (`upgrade`, `on`), `repeat` (`max`, `except`, `only`; absent = once), `cost`, `availability`, `description` | #592, PDF p.164-166: an upgrade for a vehicle; all 19 or none; each is also sold as a derived gear row |

```json
{ "name": "[EXAMPLE] Shed", "kind": "housing", "rent": 660, "price": 9100 }
```

- **No LLM**: `parseEconomyTables` (`src/main/services/economyTables.ts`) takes a table by its header and leaves it out when a row is unclear; the starting ones come from the sentences of p.106 that name exactly one home and one Lifestyle. The Operator ranks are read from their own headings, all ten ranks or none. A row of the Night Market tables whose cells the conversion shifted is put together again by its prices and price categories, or no shelf is read at all. The services list is read whole or not at all; the price of a bed comes from the sentence of p.226 that names it. A hustle table belongs to the Role its own heading names; each is read or left out by itself.
- **Precedence**: `kind|name` (`start|who`), first source wins.
- **Existing installs**: `UPGRADE_VERSION` 23 re-extracts this category for the Core Rulebook when its file has no `economy` metadata entry, 24 when it has rows but no `corporate-home`, 25 when it has no `operator`, 26 when it has no `market-stock`, 27 when it has no `job-pay` or no `hustle`, 28 when it has no `service`, 36 when it has no `weapon-quality`, 41 when it has no `motorpool` or no `vehicle-upgrade` (no LLM call).

## Hazards (`hazards`, extracted, #537)

**No rows ship.** The other ways to get hurt that have a number are read at import from the player's own Core Rulebook (PDF p.181-182); there is no base file or template. Not purchasable. Read by `getHazards()` in `GameDataService` (server) and `GameDataLoader` (renderer). A row has the fields of its `kind` only.

| Kind | Fields | Notes |
|------|--------|-------|
| `fire` | `intensity` (`mild` \| `strong` \| `deadly`), `damage` | HP at the end of each Turn, straight past armor |
| `vacuum` | `dice` | Taken from INT, REF and DEX each Turn without air in space |
| `electrocution` | `dice` | Damage at once and at the end of each Turn at the source |
| `radiation` | `zone` (`hot` \| `extreme`), `as` (an `intensity`) | The fire a zone counts as |
| `exposure` | `dice` | HP at the end of each day |
| `fall` | `edge_dv`, `from`, `per`, `dice`, `landing_dv`, `cyberleg_limit` | Distances in m/yds: from where a fall hurts, dice for every `per` |
| `poison` | `intensity`, `dv`, `dice` | DV of the check that resists it |
| `drug` | `intensity`, `dv`, `effect` | The effect as printed |

```json
{ "name": "[EXAMPLE] Fire (Mild)", "kind": "fire", "intensity": "mild", "damage": 3 }
```

- **No LLM**: `parseHazards` (`src/main/services/hazardTables.ts`) reads the three tables by their headings and the rest from single sentences; one unclear part leaves out the whole kind.
- **Precedence**: `kind|intensity|zone`, first source wins.
- **Existing installs**: `UPGRADE_VERSION` 29 re-extracts this category for the Core Rulebook when its file has no `hazards` metadata entry (no LLM call).

---

## NPC Stat Blocks (`npc-stat-blocks`, extracted, #634)

The stock opponents of the Core Rulebook (PDF p.413-417), one row per stat block. Read through `getNpcStatBlocks()`.

```json
{
  "name": "[EXAMPLE] Dock Rowdy",
  "tier": "mook",
  "stats": { "INT": 3, "REF": 5, "DEX": 4, "TECH": 2, "COOL": 5, "WILL": 3, "MOVE": 6, "BODY": 7, "EMP": 2 },
  "skill_bases": [{ "name": "Crate Hauling", "base": 11 }],
  "hp": 26,
  "armor": { "name": "Padded Vest", "head": 0, "body": 7 },
  "weapons": [{ "name": "Poor Quality Training Sidearm", "damage": "3d6" }],
  "gear": "Agent, Lunch Box"
}
```

- `tier`: `mook`, `lieutenant`, `mini_boss` or `boss`, absent when the text does not say it.
- `stats`: without LUCK, before the armor penalty. `armor_penalty` (negative) only where the book prints lowered values.
- `skill_bases`: STAT + Skill + everything they own, as printed. The **level** is never stored: `src/shared/combat/statBlocks.ts` works it out with the STAT of the catalog's Skill row.
- `role` and `role_ability_rank` only where a Role Ability is printed; `shield_hp`, `gear` and `programs` only where printed.
- Death Save and the Seriously Wounded threshold are not stored: they only prove that a block was read right.
- **No LLM**: `parseStatBlocks` (`src/main/services/statBlocks.ts`) reads the text layer of the kept PDF (`statBlockPages.ts`), not the Docling markdown, whose columns run together. A block with one unclear part is left out. A book without a kept PDF has no rows.
- **Precedence**: the name, first source wins.
- **Existing installs**: `UPGRADE_VERSION` 31 reads this category for the Core Rulebook (no LLM call); a failed read is tried again at the next starts, at most three times.

---

## Encounters (`encounters`, extracted, #637)

The three street encounter tables of the Core Rulebook (PDF p.418-426), one row per entry. No rows ship. Not purchasable. Read through `getEncounters()`; whom a printed name means and who can be put into a fight is worked out at use time (`src/shared/combat/encounters.ts`: `encounterTarget`, `readyGroups`, `completeTables`).

| Field | Notes |
|-------|-------|
| `name` | Unique, made by the app (`Daytime 61-100: <title>`); titles repeat |
| `table` | `daytime` \| `evening` \| `midnight` |
| `from`, `to` | The numbers of the percentile roll; `00` is 100 |
| `title`, `text` | As printed; the whole entry stays in `text` |
| `sides` | `2`: everybody in `groups` is there once for each of two sides. Never with `each_side` |
| `groups[]` | `block` (as printed) or `reroll: true`; `name`, `changes` (the shapes of `BlockChange`, #635), `size` (`GroupSize`; absent: the entry does not say), `on` (only with the outcome that begins at this number) |
| `follow_up` | 1d10: `outcomes[] { from, to, text }`, `each_side: true` when each side rolls and the roll says who it is |

```json
{ "name": "Evening 1-100: [EXAMPLE] Boat Race", "table": "evening", "from": 1, "to": 100, "title": "[EXAMPLE] Boat Race", "text": "[EXAMPLE] ...", "sides": 2, "groups": [{ "block": "Dock Rowdies", "name": "Rowers", "size": { "per_player": 0.5, "at_least": 2 } }] }
```

- **No LLM**: `parseEncounterTables` (`src/main/services/encounterTables.ts`). What an entry does not say clearly is left out of the fields and stays in `text`.
- A number printed in two entries that follow each other belongs to the first one. Any other gap or overlap makes the category `suspicious` in the Core Rulebook.
- **Precedence**: `table|from`, and the first source that has a table owns all of it, as for lifepath.
- **Existing installs**: `UPGRADE_VERSION` 32 re-extracts this category for the Core Rulebook when its file has no `encounters` metadata entry (no LLM call).

---

## Role Abilities (`role-abilities`, extracted, #502)

What the Role Abilities Teamwork, Backup and Operator print as tables (Core Rulebook PDF p.156-162), one row per class or band of ranks. No rows ship. Not purchasable. Read through `getRoleAbilities()`. Reach, Night Market and the percent of a sale stay in the `operator` rows of `economy`.

| `kind` | Fields |
|--------|--------|
| `team-member` | `name` (`Company <class>`), `job`, `cover?`, `stats[6]` (index + 1 is the 1d6; no LUCK), `skills[] { name, level }` (names without "(x2)"), `cyberware[]`, `gear[]` (as printed), `role?` with `role_ability_rank` |
| `backup` | `name` (who comes), `from`, `to`, `count`, `combat_number`, `sp`, `hp`, `move`, `body`, `text` (as printed: weapons, armor, vehicle), `skills[]?` (what the Combat Number also stands for) |
| `operator` | `name` (`Operator Rank <from>-<to>`), `from`, `to`, `contacts`, `haggle`, `grease` (as printed), `deal`, `grease_gain? { cultures, language_level }` (newly gained at this band) |

`deal.type`: `percent { percent }`, `extra_item { per }`, `job_pay { percent, dangerous? }`, `half_later { categories, months }`.

```json
{ "name": "Operator Rank 3-5", "kind": "operator", "from": 3, "to": 5, "contacts": "[EXAMPLE] The ferry guild", "haggle": "[EXAMPLE] ...", "deal": { "type": "extra_item", "per": 8 }, "grease": "[EXAMPLE] ...", "grease_gain": { "cultures": 2, "language_level": 3 } }
```

- **No LLM**: `parseRoleAbilities` (`src/main/services/roleAbilityTables.ts`) reads the markdown before it is normalized. A class with one unclear part is left out; of Backup and of Operator there are all ten ranks or none.
- **Precedence**: a class by its name; `backup` and `operator` each belong as a whole to the first source that has them.
- **Existing installs**: `UPGRADE_VERSION` 42 re-extracts this category for the Core Rulebook when its file has no `role-abilities` metadata entry (no LLM call).

---

## Usage in Production

### Developer reference
This document is a developer reference; it is not ingested automatically (no code reads it into ChromaDB or a prompt).

### For System Prompts
Key sections (like Armor Mechanics or Ammo Compatibility) can be injected into system prompts when the LLM is working with character sheets or combat scenarios.

### For GameDataLoader Context
When the `GameDataLoader.ts` accessors return catalog data hydrated from `GET /api/catalog`, this schema provides semantic context for what the raw numbers mean in game terms.

---

## Templates (fixtures and schema examples)

`src/shared/data/templates/` holds one JSON file per catalog category, each with a few **invented** example items (no sourcebook text). They are fixtures and schema examples only and are **never loaded at runtime** (#353): the catalog is empty until the player imports a sourcebook, and catalog features stay gated until the Core Rulebook is imported.

- **Location**: `src/shared/data/templates/<category>.json` (one file per `CATALOG_CATEGORIES` entry except `lifepath`, `situational-modifiers`, `role-templates`, `net-architecture`, `item-repair`, `medical-services`, `range-table`, `special-moves`, `economy`, `hazards` and `npc-stat-blocks`, `encounters`, `role-abilities`, which have no data or template). Each file is a top-level array of items in the same shape as the category's normal catalog items.
- **Marking**: every `name` starts with `[EXAMPLE] `; the files must not contain a `source` key (tests tag `source: "template"` on hand-made rows to exercise the defensive filters). Costs are above 0.
- **Validation**: every template item must pass the category's validator (`CATALOG_VALIDATORS`), checked by `GameDataService.templates.test.ts`. Other tests use the synthetic catalog in `src/shared/data/__fixtures__/syntheticCatalog.ts`.
- **Reserved name**: `template` is a reserved source name. A `source: "template"` row never drives mechanics and is never indexed in RAG, audited, or listed as a sourcebook. An expansion file named `template.json` is ignored with a warning, `template` is refused as an import name, and a correction upsert cannot set `source: "template"`.

---

## Maintenance

This schema should be updated whenever:
1. A category is added to `CATALOG_CATEGORIES`
2. TypeScript interfaces are modified
3. New fields are added to existing data types
4. Cyberpunk Red errata or supplements change field meanings (summarise, never paste rulebook text)

**Last Updated**: 2026-11-30 (homebrew compliance: invented examples, no RTG values or rule text)
