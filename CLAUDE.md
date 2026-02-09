# DAEMON MASTER TTRPG

A tabletop role-playing game project.

## Quick Start

```bash
# (Commands to be added as project develops)
```

## Structure

- `docs/` - Game rules, mechanics, and documentation
- `assets/` - Character sheets, maps, and game materials
- `src/` - Digital tools and utilities (if applicable)

## Workflow

For complex features: `/hl-research` -> `/hl-plan` -> `/hl-implement`

### HumanLayer Workflow vs Plan Mode

**Two separate planning systems exist - DO NOT CONFLATE:**

#### HumanLayer (Preferred for Complex Features)
- **Commands**: `/hl-research` → `/hl-plan` → `/hl-implement` (available globally from `~/.claude/commands/`)
- **Locations**: `.omc/01_research/`, `.omc/02_plans/`, `.omc/03_milestones/`
- **Not plan mode** - full tool access, no user approval gates
- Persistent artifacts in .omc/ folder structure
- Research-driven approach with phase-by-phase execution
- Commands are user-level and available in all projects

#### Claude Code Plan Mode
- **Triggered by**: `EnterPlanMode` tool
- **Location**: `~/.claude/plans/`
- Read-only with user approval gates
- Use for: Simple features when user requests explicit planning
- Temporary plan file, discarded after execution

**Default**: Use HumanLayer workflow for this project.

**Note**: HumanLayer commands (`/hl-research`, `/hl-plan`, `/hl-implement`, `/from-issue`, `/to-issues`, `/gh-sync`) are installed globally at the user level (`~/.claude/commands/`) and are available in all projects without per-project setup.

### .omc Folder Structure

```
.omc/
  01_research/                # Discovery, investigation
  01_research/resolved/       # Completed research
  02_plans/                   # Implementation plans (how to build)
  02_plans/resolved/          # Superseded/completed plans
  03_milestones/              # Approved specs (active work)
  03_milestones/resolved/     # Completed milestones
  04_security-review/         # Unresolved findings (active)
  04_security-review/resolved/ # Verified fixes
  state/                      # OMC execution mode state (JSON)
  skills/                     # Learned skill patterns
```

File naming: `YYYY-MM-DD_{description}.md` (e.g., `2026-02-08_character-creation.md`).

**Lifecycle rules** (MOVE, not copy):

| Artifact Type | Active Location | Resolved Location | When to Move |
|--------------|-----------------|-------------------|--------------|
| Research | `01_research/` | `01_research/resolved/` | When planning begins |
| Plans | `02_plans/` | `02_plans/resolved/` | When all items complete |
| Milestones | `03_milestones/` | `03_milestones/resolved/` | When implementation verified |
| Security findings | `04_security-review/` | `04_security-review/resolved/` | After fix verified |
| Ralplan reviews | *same as source* | *source*/resolved/ | After consensus reached |

**Ralplan review placement**: Ralplan reviews stay in the same directory hierarchy as the source they reviewed. A ralplan on a security finding stays in `04_security-review/`, not `02_plans/`.

Status tracked in `.omc/status.md`.

### Task Persistence Protocol

**Source of Truth:** `.omc/state/tasks.json`

Tasks must be tracked in BOTH TodoWrite (UI visibility) AND persistent storage (session resume).

**File Format:**
```json
{
  "session_id": "conversation-id",
  "updated_at": "2026-02-08T10:00:00Z",
  "tasks": [
    {"id": "1", "content": "Task description", "activeForm": "Working on task", "status": "in_progress"}
  ],
  "workflow": {
    "type": "ralph|ultrawork|from-issue|hl-implement",
    "state_file": ".omc/state/workflow-state.json"
  }
}
```

**Protocol Rules:**
1. When creating tasks via TodoWrite, ALSO write to `.omc/state/tasks.json`
2. When updating task status, update BOTH systems
3. When a workflow activates, set `workflow.type` and `workflow.state_file`
4. On completion/cancellation, clear workflow link and mark all tasks completed

### Session Resume Protocol

At conversation start, BEFORE any work:
1. Check for `.omc/state/tasks.json`
2. If exists with incomplete tasks → rehydrate TodoWrite
3. Announce: "📋 Resumed N tasks from previous session"
4. If `workflow.type` exists, read corresponding state file for context

## Conventions

- Focus on tabletop gaming mechanics and storytelling
- Maintain clear documentation for game rules
- Organize content by game system component (character creation, combat, magic, etc.)

## Working Style

- Only make changes that are explicitly requested
- Don't hide/show/remove features based on assumptions about platform needs
- If conversation context shows active work on a feature for a platform, that feature should remain available there
- When unsure about scope, ask first rather than making "helpful" additions
