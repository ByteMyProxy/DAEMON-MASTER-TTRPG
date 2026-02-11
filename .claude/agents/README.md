# Specialist Agent Spawn Rules

This document defines when each specialist agent should be activated during a DAEMON//MASTER game session. The GM (or `/dm` command) checks these conditions after each player action and spawns the appropriate agent.

## Spawn Rules Table

| Priority | Agent | Trigger Condition | WorldState/Status Field |
|----------|-------|-------------------|------------------------|
| 1 (highest) | `combat-medic` | Character at 0 HP, death save required, or has untreated critical injuries | `CombatResult.death_save_required === true` OR `CombatStatus.critical_injuries.length > 0` OR `CombatStatus.hp.current === 0` |
| 2 | `netrunner-guide` | Active netrun session or player initiates NET dive | `WorldState.netrun_state.active === true` OR player declares netrunning action OR `character.role === 'Netrunner'` (when entering NET context) |
| 3 | `corpo-tracker` | Heat level changes, faction reputation shifts, or consequence tier escalates | `WorldState.corpo_heat.level` changes OR `WorldState.reputation.faction_modifiers` changes OR new heat consequence tier reached |
| 4 (lowest) | `fixer-network` | Player seeks work, meets a Fixer, or engages in black market activity | Player narrative involves gigs, contacts, buying/selling, or Fixer NPCs |

## Priority Rules

1. **Combat-medic always takes priority** — a dying character overrides all other specialist concerns. If the player is mortally wounded during a netrun, combat-medic activates first.
2. **When multiple triggers match**, spawn the highest priority agent first. After its resolution, re-evaluate whether lower-priority agents are still relevant.
3. **Netrunner-guide is exclusive** — while a NET dive is active (`netrun_state.active === true`), the netrunner-guide handles all NET-related actions. Other agents only activate for non-NET events (e.g., combat-medic for brain damage from black ICE).
4. **Corpo-tracker and fixer-network are reactive** — they respond to changes in game state rather than driving action. They can be spawned alongside the primary action agent.

## Agent Models

| Agent | Model | Rationale |
|-------|-------|-----------|
| `netrunner-guide` | Sonnet | Complex state tracking, multi-floor architecture management, ICE combat resolution |
| `fixer-network` | Sonnet | Creative NPC generation, nuanced negotiation, mission design |
| `combat-medic` | Haiku | Rule lookups with fixed DVs, deterministic healing calculations |
| `corpo-tracker` | Haiku | Threshold checks, tier lookups, straightforward status reporting |

## Trigger Condition Details

### combat-medic
```
IF CombatResult.death_save_required === true
   → IMMEDIATE: Death save situation
IF CombatStatus.hp.current === 0
   → URGENT: Character mortally wounded, needs stabilization
IF CombatStatus.critical_injuries.length > 0
   AND any injury has treated === false
   → STANDARD: Untreated critical injuries need attention
IF player attempts First Aid / Paramedic / Surgery
   → STANDARD: Medical skill check requested
```

**Source types**: `CombatStatus` (`src/shared/types/combat.ts`), `ActiveCriticalInjury` (`src/shared/types/character.ts`)

### netrunner-guide
```
IF WorldState.netrun_state?.active === true
   → ACTIVE: Ongoing NET dive, handle all NET actions
IF player declares "jack in" / "hack" / "netrun" action
   → INITIATE: Start new NET dive, generate architecture
IF character.role === 'Netrunner' AND context involves NET
   → CONTEXTUAL: Netrunner in NET-relevant situation
```

**Source types**: `NetrunState` (`src/shared/types/netrun.ts`), `WorldState.netrun_state` (`src/shared/types/session.ts`)

### corpo-tracker
```
IF WorldState.corpo_heat.level changed (increased or decreased)
   → REPORT: Heat level shift, describe new threat environment
IF ReputationStatus.corpo_heat.consequence_tier changed
   → ESCALATION: New consequence tier, describe corporate response change
IF WorldState.reputation.faction_modifiers changed
   → UPDATE: Faction relationship shift, describe faction reactions
IF player takes action directly against a corporation
   → ANTICIPATE: Predict heat increase and consequences
```

**Source types**: `ReputationStatus` (`src/shared/types/reputation.ts`), `WorldState.reputation` and `WorldState.corpo_heat` (`src/shared/types/session.ts`)

### fixer-network
```
IF player seeks work / gigs / jobs
   → GENERATE: Create mission offers scaled to reputation
IF player interacts with Fixer NPC
   → ROLEPLAY: Run Fixer dialogue and negotiations
IF player wants to buy/sell on black market
   → COMMERCE: Provide pricing, availability, deal risks
IF player calls in a contact or favor
   → NETWORK: Resolve contact reliability and loyalty
```

**Source types**: `WorldStateNPC`, `ReputationState` (`src/shared/types/session.ts`), `CyberpunkCharacter` (`src/shared/types/character.ts`)

## Usage

When building the `/dm` command's system prompt, embed this spawn-rules table so the GM knows when to delegate to specialists. The GM evaluates trigger conditions after each player action and spawns agents via the Task tool:

```
Task(subagent_type="{agent-name}", prompt="[context from WorldState + player action]")
```

The GM remains the primary narrator and decision-maker. Specialist agents provide mechanical accuracy and domain-specific knowledge, then return results to the GM for narrative integration.
