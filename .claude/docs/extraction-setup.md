# Game Data Extraction Setup

Complete setup guide for the DAEMON//MASTER game data extraction pipeline.

## Prerequisites

### 1. Install `uv` (Python Package Manager)

The Docling MCP server requires `uv` to run:

```bash
# Install uv via official installer
curl -LsSf https://astral.sh/uv/install.sh | sh

# Verify installation
uv --version
```

**Why `uv`?** It provides fast, isolated Python environments for running the Docling MCP server without polluting your system Python.

### 2. Verify MCP Configuration

The repository includes `.mcp.json` with Docling MCP pre-configured:

```json
{
  "mcpServers": {
    "docling": {
      "command": "uvx",
      "args": ["--from=docling-mcp==1.3.4", "docling-mcp-server"]
    }
  }
}
```

**No action needed** — Claude Code auto-discovers this file on startup.

### 3. Verify Permissions

The repository includes `.claude/settings.local.json` with Docling MCP tools pre-authorized:

```json
"permissions": {
  "allow": [
    "mcp__docling__convert_document_into_docling_document",
    "mcp__docling__get_overview_of_document_anchors",
    "mcp__docling__search_for_text_in_document_anchors",
    "mcp__docling__get_text_of_document_item_at_anchor",
    "mcp__docling__is_document_in_local_cache",
    "mcp__docling__export_docling_document_to_markdown"
  ]
}
```

**No action needed** — permissions are committed to the repository.

## Sourcebook PDF Setup

### Acquiring PDFs

You must own legal copies of Cyberpunk Red sourcebooks:
- **Core Rulebook** (R. Talsorian Games, 2020)
- **Black Chrome** (supplement for cyberware)
- **Night Market** (supplement for gear/fashion)

PDFs are available from:
- [R. Talsorian Games](https://rtalsoriangames.com/) (official store)
- DriveThruRPG
- Retail (bundled with physical books)

### File Placement

Place PDFs in a stable location with consistent paths:

```bash
# Example directory structure
~/Documents/TTRPGs/Cyberpunk-Red/
├── cyberpunk-red-core-rulebook.pdf
├── black-chrome.pdf
└── night-market.pdf
```

**Path Persistence:** The extraction pipeline caches PDFs by filename. If you move PDFs, you'll need to provide new paths on the next extraction.

## First Extraction Walkthrough

### Step 1: Verify MCP Connection

Start Claude Code in the repository directory. Verify Docling MCP is available:

```bash
# In Claude Code, run:
/list-mcp-servers

# Expected output:
# - docling (running)
```

If Docling MCP is not running:
1. Check that `uv` is installed: `uv --version`
2. Restart Claude Code
3. Check `.mcp.json` is present in the repository root

### Step 2: Run Your First Extraction

Extract weapons from the Core Rulebook:

```bash
/extract-gamedata weapons
```

You'll be prompted for the PDF path. Provide the **absolute path**:

```
/home/yourname/Documents/TTRPGs/Cyberpunk-Red/cyberpunk-red-core-rulebook.pdf
```

### Step 3: Extraction Pipeline Stages

The pipeline runs through 5 stages:

**Stage 1: Cache Check**
- First run: Converts PDF → Markdown (takes ~2-3 minutes for Core Rulebook)
- Subsequent runs: Uses cached markdown (instant)
- Cache location: `.omc/cache/core-rulebook.md`

**Stage 2: Data Extraction**
- AI searches cached markdown for weapon tables
- Validates stats against existing JSON baseline
- Cross-references web sources (cyberpunk.fandom.com)

**Stage 3: Reference Doc Generation**
- Creates `.omc/reference/weapons-reference.md`
- Structured markdown tables with all weapon stats
- Tracks discrepancies between sources

**Stage 4: Human Validation Gate** ⚠️
- Pipeline pauses for your review
- Check `.omc/reference/weapons-reference.md` for accuracy
- Respond with:
  - `"approve"` → Proceed to JSON conversion
  - `"correct [details]"` → Revise reference doc
  - `"deeper [section]"` → Re-extract specific section

**Stage 5: JSON Conversion**
- Converts reference doc → `src/shared/data/cyberpunk-red/weapons.json`
- Validates against TypeScript interface
- Reports items added/modified

### Step 4: Verify Output

Check the generated files:

```bash
# Reference doc (human-readable)
cat .omc/reference/weapons-reference.md

# JSON file (machine-readable)
cat src/shared/data/cyberpunk-red/weapons.json

# Type check
npm run typecheck
```

## Cache Management

### Cache Structure

```
.omc/cache/
├── .gitignore              # Auto-created (blocks accidental commits)
├── core-rulebook.md        # Cached markdown export (~1.7MB)
├── core-rulebook.meta.json # Metadata (conversion date, page count)
├── black-chrome.md
└── black-chrome.meta.json
```

**Important:** Cache files are `.gitignore`d to prevent committing copyrighted content.

### Cache Commands

```bash
# View cache size
du -h .omc/cache/

# List cached sourcebooks
ls -lh .omc/cache/*.md

# Clear cache (forces re-conversion on next extraction)
rm -rf .omc/cache/*.md

# Clear specific sourcebook
rm .omc/cache/core-rulebook.md .omc/cache/core-rulebook.meta.json
```

### When to Clear Cache

- **PDF updated**: R. Talsorian releases errata
- **Extraction errors**: Suspected corruption in cached markdown
- **Version upgrade**: Docling MCP updates with improved extraction

## Troubleshooting

See [Common Issues](.claude/commands/extract-gamedata.md#troubleshooting) in the command reference.

Quick fixes:

| Issue | Solution |
|-------|----------|
| "uv: command not found" | Install uv: `curl -LsSf https://astral.sh/uv/install.sh \| sh` |
| "Docling MCP not available" | Restart Claude Code |
| "PDF file not found" | Provide absolute path (not relative) |
| Cache hit but outdated data | Delete `.omc/cache/{sourcebook}.md` and re-run |

## Next Steps

After your first extraction:

1. **Extract other categories**: Try `/extract-gamedata armor`, `/extract-gamedata cyberware`
2. **Supplement extraction**: Run `/extract-gamedata cyberware black-chrome` for Black Chrome supplement data
3. **Review reference docs**: Check `.omc/reference/` for accuracy improvements
4. **Iterate**: Corrections you make at the validation gate inform future extraction quality

## Advanced Usage

### Multiple Sourcebooks

Extract the same category from multiple sourcebooks to merge data:

```bash
# Extract cyberware from Core Rulebook
/extract-gamedata cyberware

# Add Black Chrome supplement cyberware
/extract-gamedata cyberware black-chrome

# Pipeline merges with existing JSON, tracking source attribution
```

### Custom Extraction

For edge cases not covered by the command:

1. Read `.claude/commands/extract-gamedata.md` for full pipeline spec
2. Manually edit `.omc/reference/{category}-reference.md`
3. Run Step 5 (JSON Conversion) only via executor agent

### Automation Potential

Once the pipeline consistently produces clean extractions (minimal human corrections), the same extraction prompts can be used to:

- Import homebrew content at runtime
- Process community-created supplements
- Enable player-facing "import from PDF" feature

**Current Status:** Dev-only (requires human validation gate). Future work: confidence scoring to auto-approve high-quality extractions.

## See Also

- [Command Reference](.claude/commands/extract-gamedata.md) - Complete 5-step pipeline documentation
- [Type Definitions](../../src/shared/types/gamedata.ts) - TypeScript interfaces for all game data
- [Reference Template](.omc/reference/_template.md) - Field mappings for all categories
