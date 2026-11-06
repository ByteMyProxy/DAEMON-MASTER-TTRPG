# Cyberpunk Red Game Data Schema

**Purpose**: This document explains what each field means in the game data JSON files. Use this for interpreting data when generating narrative, making rulings, or explaining mechanics to players.

**Source**: R. Talsorian Games - Cyberpunk Red Core Rulebook (2020)

---

## Weapons (`weapons.json`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Weapon name (e.g., "Medium Pistol") |
| `type` | enum | Weapon category: `melee`, `ranged`, or `exotic` |
| `damage` | string | Dice notation for damage (e.g., "2d6" = roll 2 six-sided dice) |
| `rof` | number | **Rate of Fire** - Number of shots per turn. `1` = semi-auto, `2` = standard auto, `3+` = high ROF |
| `magazine` | number? | Ammo capacity before reload (undefined for melee weapons) |
| `cost` | number | Price in Eurodollars (eb) |
| `skill` | string | Governing skill name (e.g., "Handgun", "Martial Arts", "Shoulder Arms") |
| `concealable` | boolean | **Can this weapon be hidden under clothing?** `true` = easily concealed (pistols, knives), `false` = obvious (rifles, swords) |
| `availability` | enum | Market rarity tier (see Availability section) |
| `quality` | enum? | Weapon quality tier: `poor` (cheaper, -1 damage), `average` (standard), `excellent` (expensive, +1 damage). Defaults to `average` if omitted. |
| `notes` | string? | Special rules or restrictions |
| `description` | string? | Brief mechanical description |
| `flavorText` | string? | Narrative description from sourcebook |

### Weapon Quality System

Applies only to weapons with the `quality` field:

| Quality | Cost Modifier | Damage Modifier | Notes |
|---------|---------------|-----------------|-------|
| `poor` | 50% of listed cost | -1 to damage roll | Cheap, unreliable |
| `average` | Listed cost | No modifier | Standard production |
| `excellent` | 500% of listed cost | +1 to damage roll | Premium craftsmanship |

**Example:**
- Heavy Pistol (average): 50eb, 3d6 damage
- Heavy Pistol (poor): 25eb, 3d6-1 damage (minimum 2d6)
- Heavy Pistol (excellent): 250eb, 3d6+1 damage

---

## Weapon Attachments (`weapon-attachments.json`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Attachment name |
| `cost` | number | Price in Eurodollars (eb) |
| `availability` | enum | Market rarity tier |
| `slot_cost` | number | **Attachment slots consumed** - Most weapons have 3 slots. Exotic weapons have 0 slots (no attachments allowed). Each attachment uses 1-2 slots. |
| `eligible_weapons` | string[] | **What weapons can use this?** Categories: `"shoulder_arms"`, `"all_ranged"`, `"all_ranged_except_bows_crossbows"`, specific weapon names |
| `prevents_concealment` | boolean | **Does this attachment make the weapon impossible to hide?** `true` = weapon can no longer be concealed (e.g., bayonet, drum magazine). `false` = doesn't affect concealability (e.g., scopes) |
| `effect` | string | Mechanical benefit description |
| `special_requirements` | string? | Prerequisites (e.g., "Requires Interface Plugs + Neural Link" for smartgun) |
| `restrictions` | string? | Usage limitations (e.g., "Only one clip attachment per weapon") |
| `does_not_stack_with` | string[]? | Incompatible with other items (e.g., smartgun link doesn't stack with TeleOptics cyberware) |
| `description` | string? | Brief explanation |

### Attachment Slot Rules

- **Non-exotic ranged weapons**: 3 attachment slots
- **Exotic weapons**: 0 slots (cannot take attachments)
- **Melee weapons**: Cannot take attachments (except special exotic melee)
- **Stacking**: You can install multiple attachments until slots are full (e.g., Sniping Scope (2 slots) + IR Nightvision Scope (1 slot) = all 3 slots used)

---

## Ammunition (`ammunition.json`)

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
| `requirements` | string? | What you need to use this (e.g., "Targeting Scope Cyberware" for smart rounds) |
| `restrictions` | string? | Usage limitations (e.g., "Only affects meat targets", "Does not stack") |
| `description` | string? | Brief explanation |

### Special Effect Structure

When ammo has complex mechanics, the `special_effect` object provides structured data:

```typescript
special_effect?: {
  damage_type?: 'direct_hp' | 'standard';           // 'direct_hp' bypasses armor SP
  resistance_check?: {                                // Target must make a resistance roll
    skill: string;                                    // e.g., "Resist Torture/Drugs", "Cybertech"
    dv: number;                                       // Difficulty Value to beat
  };
  critical_injury?: string;                           // Critical injury type if resistance fails
  duration?: string;                                  // How long the effect lasts
  area_of_effect?: string;                            // Blast radius or spread
}
```

### Ammo Compatibility Notes

- **Bullets**: Standard pistol/rifle/SMG ammo (includes arrows for crossbows)
- **Slugs**: Shotgun solid projectiles (single large bullet, categorized as "bullet type" for ammo compatibility)
- **Shells**: Shotgun pellet loads (buckshot, multiple small projectiles)
- **Arrows**: Bows and crossbows only
- **Grenades/Rockets**: Launcher-only, cannot be used in standard firearms

**Example:** Armor-Piercing ammo works with `["bullet", "slug", "arrow", "grenade", "rocket"]` but NOT `"shell"` because shotgun shells disperse into multiple pellets (AP effect requires a single solid projectile).

---

## Armor (`armor.json`)

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Armor name |
| `sp` | number | **Stopping Power** - How much damage the armor blocks per hit. When armor takes damage, SP is reduced (ablation). When SP reaches 0, armor is destroyed. |
| `penalty` | number | **REF/DEX/MOVE stat penalty** - How much this armor reduces Reflexes, Dexterity, and Movement stats while worn. `0` = no penalty (light armor), `-2` = moderate penalty (medium armor), `-4` = heavy penalty (heavy armor). **Penalties stack if wearing multiple armor pieces with penalties.** |
| `covers` | enum[] | **Body locations protected**: `head`, `body`, or both. Most armor covers one location. Bodyweight Suit is unique - sold as one item but covers both head and body with SP11 each. |
| `cost` | number | Price in Eurodollars (eb) |
| `availability` | enum | Market rarity tier |
| `notes` | string? | Special rules (e.g., "Sold as a single item but covers both head and body", "Always takes up one arm") |
| `description` | string? | Brief mechanical description |
| `flavorText` | string? | Narrative description from sourcebook |

### Armor Mechanics

**Stopping Power (SP):**
- Armor reduces incoming damage by its SP value
- Each hit reduces the armor's SP by 1 (ablation)
- When SP reaches 0, the armor is destroyed
- Head and body armor track SP separately

**Penalties:**
- Apply immediately when armor is worn
- Stack if wearing multiple pieces with penalties (e.g., Medium Armorjack + Heavy Helmet)
- Affect combat performance: lower REF = harder to hit, lower DEX = worse skill checks, lower MOVE = slower movement

**Layering:**
- You can only wear one armor per body location (one head, one body)
- Exception: Bulletproof Shield can be used WITH body armor (doesn't replace it)
- Some armor is subtle (Kevlar business suit), others are obvious combat gear (Flak, Metalgear)

**Special Case - Bulletproof Shield:**
- Uses HP (Hit Points) instead of SP
- Functions differently: HP is reduced by damage taken, doesn't ablate like armor SP
- Always takes up one arm (can't use two-handed weapons or dual wield)
- Can be used simultaneously with body armor

---

## Availability Tiers

The `availability` field indicates how common an item is in the Night City market:

| Tier | Cost Range (eb) | Market Presence |
|------|-----------------|-----------------|
| `cheap` | ~10 | Street vendors, everywhere |
| `everyday` | ~20-50 | Common stores, easy to find |
| `costly` | ~50-100 | Specialty shops, some searching |
| `premium` | ~100-500 | Quality gear stores, deliberate purchase |
| `expensive` | ~500-1000 | High-end shops, not readily available |
| `very_expensive` | ~1000-5000 | Rare, requires connections |
| `luxury` | ~5000-10000 | Elite markets, difficult to source |
| `super_luxury` | ~10000+ | Extremely rare, custom orders |

**Note:** Cost doesn't always perfectly align with availability (e.g., some premium items cost 100eb, others 500eb). Availability reflects market rarity, not just price.

---

## Skills (`skills.json`)

*Coming in Phase 7*

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Skill name |
| `stat` | string | Governing stat (e.g., 'REF', 'INT', 'TECH') |
| `category` | enum | Skill category: `awareness`, `body`, `control`, `education`, `fighting`, `performance`, `ranged_weapon`, `social`, `technique` |
| `description` | string | What the skill does and when to use it |
| `cost_multiplier` | number? | IP cost multiplier for improvement. `2` = "x2 skill" costs double Improvement Points. Defaults to `1` if omitted. |

**x2 Skills**: Some skills (like Martial Arts) have `cost_multiplier: 2`, meaning they cost twice as many Improvement Points to raise.

---

## Gear (`gear.json`)

*Coming in Phase 4*

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Item name |
| `category` | string | Item category (e.g., "Electronics", "Medical", "Tools") |
| `cost` | number | Price in Eurodollars (eb) |
| `description` | string? | What it does and how to use it |

---

## Fashion (`fashion.json`)

*Coming in Phase 5*

### Core Fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | string | Clothing/accessory name |
| `category` | string | Style category (e.g., "Streetwear", "Businesswear", "Generic Chic") |
| `cost` | number | Price in Eurodollars (eb) |
| `description` | string? | Style description |

**Fashion vs Armor**: Fashion items provide style but no protection. Armor provides protection but may not be socially acceptable (e.g., showing up to a corporate ball in Flak armor).

---

## Cyberware (Reference)

*Already complete - see `cyberware.json` and TypeScript interface in `gamedata.ts`*

Cyberware has a complex hierarchical structure (Neural Link → Chipware Socket → Skill Chips) and is fully documented in the existing codebase.

---

## Critical Injuries (Reference)

*Already complete - see `critical-injuries.json` and `CriticalInjuryRecord` in `gamedata.ts`*

At runtime critical injuries are a **flat array of named records** (like every other category):

```typescript
interface CriticalInjuryRecord {
  name: string;
  location: 'body' | 'head';
  roll: number;               // 2d6 result, integer 2-12
  effect: string;             // "Injury Effect" column, max 2000 chars
  quick_fix: string;          // "Quick Fix" column verbatim, e.g. "Paramedic DV13", "N/A" (max 500)
  treatment: string;          // "Treatment" column verbatim, e.g. "Paramedic DV15 or Surgery DV13" (max 500)
  death_save_penalty: number; // Base Death Save Penalty increase, integer 0-10
  source?: string;
}
```

The Core Rulebook tables are 2d6 (rolls 2-12, 11 rows per location), so the committed `critical-injuries.json` is a flat array of 22 records (11 body + 11 head). `death_save_penalty` is 1 for rows whose effect reads "Base Death Save Penalty is increased by 1", else 0. `normalizeCriticalInjuries()` (`src/shared/data/criticalInjuries.ts`) keeps only integer rolls 2-12 and returns `[]` for non-array input, so the old d6 `{ body: { "1": {...} }, head: {...} }` table is no longer read. Names repeat across body and head (Foreign Object), so corrections address records as `location:name` (e.g. `head:Whiplash`); a plain name applies only when it is unique. A later source never shadows an earlier core/base row with the same `location|roll` (GameDataService precedence pass).

---

## Usage in Production

### For RAG Ingestion
This document can be ingested into ChromaDB alongside the Core Rulebook PDF. When the LLM needs to interpret game data fields, it can query:
- "What does armor penalty mean?"
- "How does weapon quality affect damage?"
- "What ammo types work with armor-piercing rounds?"

### For System Prompts
Key sections (like Armor Mechanics or Ammo Compatibility) can be injected into system prompts when the LLM is working with character sheets or combat scenarios.

### For GameDataLoader Context
When the `GameDataLoader.ts` accessors return catalog data (hydrated from `GET /api/catalog`; the loader no longer imports these JSON files), this schema provides semantic context for what the raw numbers mean in game terms.

---

## Templates (example data)

A fresh clone ships no sourcebook data of its own, so the app would start with empty catalogs. To keep the wizard, market and sheets usable (and to show what a populated catalog looks like), `src/shared/data/templates/` holds one JSON file per catalog category, each with a few **invented** example items. They contain no sourcebook text.

- **Location**: `src/shared/data/templates/<category>.json` (11 files, one per `CATALOG_CATEGORIES` entry). Each file is a top-level array of items in the same shape as the category's normal catalog items.
- **Marking**: every `name` starts with `[EXAMPLE] `, and the loader tags each item `source: "template"` (the files must not contain a `source` key). Costs are above 0 so the items appear in the market.
- **Validation**: template items go through the same validators as expansion items. An invalid item is dropped with one warning.
- **Fill-when-empty**: a category shows its templates only while it has no real data (base file, expansion or correction upsert). As soon as an import supplies items for a category, that category's examples disappear. Categories fill independently.
- **Corrections**: templates are read and validated before the correction overlay runs, but attached after it, so corrections can never patch or remove a template item.
- **Not a sourcebook**: `template` is a reserved source name. Template items are never indexed in RAG, never audited, never listed or counted as a sourcebook, and are always visible in `GET /api/sourcebooks/catalog`. An expansion file named `template.json` is ignored with a warning, and `template` is refused as an import name.
- **Errors**: a template file with invalid JSON is fatal at boot, like a malformed base file (`init()` is not guarded). A missing template file, or a missing templates directory, is not an error: that category is simply empty.
- **First-run banner**: the renderer treats a catalog holding only template items as empty, so the "Import a sourcebook" notice still shows.

---

## Maintenance

This schema should be updated whenever:
1. New game data categories are extracted (Gear, Fashion, Lifepath)
2. TypeScript interfaces are modified
3. New fields are added to existing data types
4. Cyberpunk Red errata or supplements change mechanics

**Last Updated**: 2026-02-16 (Phase 3: Armor complete)
