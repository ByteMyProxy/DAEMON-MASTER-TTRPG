# Extract Game Data

Extract structured game data from a Cyberpunk Red PDF sourcebook into a typed JSON file.

**Usage**: `/extract-gamedata <category> [sourcebook]`

**Arguments**:
- `category` (required): `weapons` | `armor` | `cyberware` | `skills` | `gear` | `fashion` | `lifepath`
- `sourcebook` (optional, default: `core-rulebook`): `core-rulebook` | `black-chrome` | `night-market` | etc.

**Output**:
- Reference doc: `.omc/reference/{category}-reference.md`
- JSON file: `src/shared/data/cyberpunk-red/{category}.json`

**Pipeline boundary**: This command produces validated typed JSON files. It does NOT integrate with `GameDataLoader.ts` — that is the consuming issue's responsibility.

**Excluded types**: `CriticalInjury` and `CriticalInjuryTable` are excluded. They use a roll-keyed `Record<string, CriticalInjury>` structure incompatible with flat-list extraction. Their data is already complete.

---

## Step 1: Cache Check & Source Identification

### 1a. Check PDF cache

Look for a cached markdown export at `.omc/cache/{sourcebook}.md`:

- **Cache HIT**: Read the cached markdown. Skip Docling conversion. Report: `"Cache hit: .omc/cache/{sourcebook}.md"`
- **Cache MISS**: Convert the PDF via Docling MCP:
  1. Call `convert_document` with the PDF path
  2. Call `export_to_markdown` to get the full text
  3. Save the markdown to `.omc/cache/{sourcebook}.md`
  4. Save metadata to `.omc/cache/{sourcebook}.meta.json` (schema below)
  5. **If this is the first file written to `.omc/cache/`**: Create `.omc/cache/.gitignore` with content `*` (defense-in-depth against committing copyrighted content)
- **Cache MISS + no Docling MCP**: Report the error. If a cache file already exists from a prior session, offer to use it. Otherwise, instruct the user to start the Docling MCP server.

### 1b. Identify source pages

Determine the page ranges in the sourcebook that contain the target category. For the Core Rulebook:

| Category | Pages (approximate) |
|----------|-------------------|
| Weapons | 340-349 |
| Armor | 337-339 |
| Cyberware | 350-367 |
| Skills | 132-154 |
| Gear | 335-337 |
| Fashion | 334-335 |
| Lifepath | 26-49 |

These are starting points. Verify against the actual cached markdown — section headers and page markers will confirm exact ranges.

### 1c. Cross-reference for completeness

- Check the Night Market Index (if available as a loaded Docling document) for a complete item list for this category
- Read the existing JSON baseline from `src/shared/data/cyberpunk-red/{category}.json` (if the file exists) to know the starting point

### Cache Metadata Schema

`.omc/cache/{sourcebook}.meta.json`:
```json
{
  "sourcebook": "core-rulebook",
  "docling_key": "1709df14db123eab7f7f8032a6a595ea",
  "converted_at": "2026-02-14T12:00:00Z",
  "page_count": 456,
  "file_hash_sha256": "abc123..."
}
```

Note: `source_path` is intentionally excluded to avoid persisting absolute local filesystem paths.

---

## Step 2: Data Extraction

### 2a. Primary: Search cached markdown

Search the cached markdown for the category's sections using the page ranges from Step 1b. Extract all items with their complete stat blocks.

**Important**: Use the full markdown export and search by section headers or page markers. Do NOT use Docling's `search_for_text` for table data — it returns keyword fragments, not structured table content.

### 2b. Secondary: Web cross-reference

Search the web for supplementary stat validation.

**SSRF Protection (MANDATORY)**: Before fetching any URL, you MUST validate it against the allowlist:

1. **Allowed domains** (exhaustive list):
   - `cyberpunk.fandom.com`
   - `rtalsoriangames.com`

2. **Validation procedure** (execute BEFORE every web fetch):
   ```
   For each URL:
   1. Extract the hostname from the URL
   2. Check if hostname exactly matches an allowed domain
   3. If NO MATCH → REJECT the URL and log: "SSRF blocked: <URL> (domain not in allowlist)"
   4. If MATCH → Proceed with fetch
   ```

3. **Enforcement**: This validation is NOT optional. Any web fetch that skips this validation procedure is a security violation. If you encounter a URL not on the allowlist, you MUST reject it — do NOT ask the user for permission to fetch it.

4. **Rationale**: This restriction prevents Server-Side Request Forgery (SSRF) attacks. It is enforced at pipeline execution time to protect against both accidental misuse and deliberate exploitation if the pipeline is automated for player-facing use.

**Edition validation**: Verify that web sources reference **Cyberpunk RED** rules, not Cyberpunk 2020. The two editions differ significantly in stats, mechanics, and item properties (e.g., concealability is boolean Yes/No in RED vs a P/J/L/N scale in 2020). Discard any data sourced from 2020 content.

### 2b-alt. RAG-assisted collapsed entry detection

**Problem**: PDF table extraction sometimes collapses multiple rows into a single entry, creating mangled data like:
```
| Chemical Analyzer Computer | 1,000eb (Very Expensive) 50eb (Costly) |
```

When this is actually two separate items:
```
| Chemical Analyzer | 1,000eb (Very Expensive) |
| Computer          | 50eb (Costly)            |
```

**Detection heuristic**:
1. **Pattern match**: Entry contains multiple price strings
   - Regex: `\d+eb \([^)]+\).*\d+eb \([^)]+\)`
   - Example: "1,000eb (Very Expensive) 50eb (Costly)" matches

2. **Count expected items**:
   - Count price occurrences in cell → N prices = N expected items
   - Example: 2 prices → expect 2 items

**RAG-assisted disambiguation**:
1. **Query RAG for descriptions**:
   - Query: "Find {category} item descriptions in Core Rulebook pages {range}"
   - RAG returns: List of item names with descriptions from the PDF

2. **Substring matching**:
   - For each RAG item name, check if it appears in the collapsed text
   - Record position of each match
   - Example: "Chemical Analyzer Computer" → ["Chemical Analyzer" @ pos 0, "Computer" @ pos 18]

3. **Validate count**:
   - If RAG matches == expected items → proceed with split
   - If mismatch → flag for manual review

4. **Position-based splitting**:
   - Sort matched items by position (ascending)
   - Assign prices in position order
   - Example: Item @ pos 0 gets first price, Item @ pos 18 gets second price

5. **Optional: Price validation** (if RAG supports):
   - Query RAG: "What is the cost of {item_name}?"
   - Cross-reference RAG price against assigned price
   - Flag mismatches for manual review

**Implementation notes**:
- This heuristic is **experimental** and will be refined based on real-world testing across categories
- Always include detected splits in the "Data Discrepancies" section of the reference doc
- Manual validation gate (Step 4) provides final human review before JSON conversion

**Known edge cases**:
- Overlapping item names (e.g., "Pistol" vs "Heavy Pistol") → Position-based matching handles correctly
- Non-sequential position order → Trust position, not alphabetical order
- Partial name matches → Use exact substring matching, not fuzzy matching

### 2c. Baseline comparison

If an existing JSON file exists for this category (`src/shared/data/cyberpunk-red/{category}.json`), load it as the baseline. Track:
- Items in baseline not found in PDF (possible errors in baseline, or items from supplements)
- Items in PDF not in baseline (new additions)
- Items where values differ between baseline and PDF (discrepancies to resolve)

### Known failure modes

1. **PDF tables lose column alignment** during text extraction. Always cross-reference with a second source.
2. **Large markdown exports exceed context window**. Search by page range (e.g., "pages 340-349"), not full text.
3. **Docling anchor search returns noise**. Always use the cached markdown export, never `search_for_text` for table data.

---

## Step 3: Reference Doc Generation

### 3a. Read the template

Read the reference doc template at `.omc/reference/_template.md`. Select the category field mapping matching the `<category>` argument.

### 3b. Populate the reference doc

Generate a reference doc following the template structure:

1. **YAML frontmatter**: Fill in `date`, `source` (with page ranges), `sourcebook_tag`, `purpose`, `tags`, `extracted_by`, `cache_file`
2. **System Overview**: Category-specific rules, mechanics, and constraints from the sourcebook
3. **Subcategory tables**: One section per subcategory, with table columns matching the category field mapping. Include page citations for each section.
4. **Data Discrepancies**: Numbered list of conflicts between sources (PDF vs existing JSON vs wiki), each tagged with a recommended resolution
5. **Summary**: Count table by subcategory with totals

### 3c. Save the reference doc

Save to `.omc/reference/{category}-reference.md`.

If a reference doc already exists at that path, compare the new extraction against it. Report differences and ask the user whether to overwrite or merge.

---

## Step 4: Human Validation Gate

Present a summary for human review:

```
Extraction Summary: {category}
Source: {sourcebook}, pages {range}

Total items: {N}
Subcategories: {list with counts}
Discrepancies found: {N}

Items in existing JSON not found in PDF: {list or "none"}
Items in PDF not in existing JSON: {list or "none"}
```

### Availability validation heuristic

Flag items where the PDF-sourced availability seems inconsistent with the item's cost. This is a **validation heuristic only** — it does NOT auto-correct values. The PDF-sourced availability is always authoritative.

| Cost (eb) | Expected Availability |
|-----------|----------------------|
| 10        | cheap                |
| 20        | everyday             |
| 50        | costly               |
| 100       | premium              |
| 500       | expensive            |
| 1000      | very_expensive       |
| 5000      | luxury               |
| 10000     | super_luxury         |

Present flagged items to the human reviewer:
```
Availability flags (cost vs PDF availability — for review, not auto-correction):
- {item}: cost={N}eb, PDF says {availability}, heuristic expects {expected}
```

### Wait for human response

- **"approve"** → Proceed to Step 5
- **"correct [details]"** → Revise reference doc per corrections, re-present summary
- **"deeper [section]"** → Re-extract the specified section with more detail

**Do NOT proceed to Step 5 without explicit human approval.**

---

## Step 5: JSON Conversion

### 5a. Convert reference doc to JSON

Read the human-validated reference doc from Step 3. Convert each table row to a typed JSON object using the category field mapping from `.omc/reference/_template.md`.

**Critical**: Transcribe all field values directly from the reference doc (which was sourced from the PDF). Do NOT compute or derive any values. In particular:
- `availability`: Transcribe from the reference doc. Do NOT compute from cost.
- `concealable`: Transcribe from the reference doc. Do NOT infer from weapon type.

### 5b. Write JSON file

- For **new categories** (gear, fashion, lifepath): Create a new file at `src/shared/data/cyberpunk-red/{category}.json`
- For **existing categories**: Overwrite with the complete dataset

### 5c. Report

```
JSON Conversion Complete: {category}

File: src/shared/data/cyberpunk-red/{category}.json
Total items: {N}
Items added (vs previous): {N}
Items modified (vs previous): {N}
Discrepancies resolved: {N}
```

---

## Data Source Priority

1. **Cached PDF markdown** (authoritative — page-cited)
2. **Night Market Index** (completeness cross-reference)
3. **Fandom wikis** (supplementary stat validation — cyberpunk.fandom.com only)
4. **Existing JSON files** (baseline to expand from)

---

## Iterative Refinement Notes

This pipeline is designed to improve over time:

- **First run** for a category will require the most human correction. Treat it as establishing a baseline.
- **Subsequent runs** (e.g., adding supplement data, correcting errors) should diff against the existing reference doc and highlight only changes.
- **Future automation**: If the dev pipeline consistently produces reference docs that pass human validation with minimal corrections, the same extraction prompts can drive an LLM at runtime for player-facing imports. Each successful run builds confidence in the extraction quality.
- **Feedback loop**: When the human corrects an extraction error, note the correction pattern. Common corrections should inform refinements to this command's extraction instructions.

---

## Troubleshooting

### Cache Issues

#### Problem: "Cache hit" but extracted data is incomplete or outdated

**Cause:** The cached markdown was generated from an older PDF version, or the PDF extraction had errors.

**Solution:**
```bash
# Delete the cache file for the sourcebook
rm .omc/cache/{sourcebook}.md
rm .omc/cache/{sourcebook}.meta.json

# Re-run extraction (will re-convert PDF)
/extract-gamedata {category} {sourcebook}
```

#### Problem: Cache file is very large (>10MB)

**Cause:** Docling exported images or diagrams as base64-encoded data.

**Solution:** This is normal for image-heavy sourcebooks. The extraction pipeline searches text only, so images don't affect extraction quality. You can optionally re-convert with `--no-images` flag (requires manual Docling MCP call).

### PDF Conversion Issues

#### Problem: "PDF file not found" or "No such file or directory"

**Cause:** Incorrect path format (relative vs absolute, spaces, special characters).

**Solution:**
- Use **absolute paths** (start with `/` on Linux/Mac, `C:\` on Windows)
- Quote paths with spaces: `"/home/user/My Documents/file.pdf"`
- Avoid special characters in filenames (rename PDFs if needed)

#### Problem: Docling conversion takes >5 minutes or hangs

**Cause:** Large PDF (>500 pages) or complex diagrams.

**Solution:**
- Wait for completion (first conversion is slow, cache hits are instant)
- Check `~/.cache/docling/` for partial conversion artifacts
- If hung >10 minutes, kill and restart: `pkill -f docling-mcp-server`

#### Problem: "Docling MCP not available"

**Cause:** `uv` not installed, or MCP server failed to start.

**Solution:**
```bash
# Check if uv is installed
uv --version

# If not, install it
curl -LsSf https://astral.sh/uv/install.sh | sh

# Restart Claude Code
# MCP server will auto-start on next extraction command
```

### Extraction Quality Issues

#### Problem: Tables have misaligned columns (e.g., weapon names in cost column)

**Cause:** PDF text extraction lost table structure during conversion.

**Solution:**
- Cross-reference with web sources (cyberpunk.fandom.com)
- Manually correct in reference doc during validation gate
- Use `"deeper [section]"` to re-extract specific table with more context

#### Problem: Items extracted with wrong availability tier

**Cause:** PDF uses shorthand (e.g., "Premium" instead of full text "100eb (Premium)").

**Solution:**
- The validation heuristic flags cost/availability mismatches
- Trust the PDF-sourced availability (authoritative)
- Only correct if PDF clearly has an error (e.g., "10000eb (Cheap)" is impossible)

#### Problem: Exotic weapons missing special rules

**Cause:** Exotic weapon descriptions span multiple paragraphs, extraction captured only the table row.

**Solution:**
- Reference docs include page citations (e.g., "see page 347")
- Manually enrich the `description` or `notes` field in reference doc
- Re-run Step 5 (JSON Conversion) to update JSON file

### Validation Gate Issues

#### Problem: Discrepancies list shows "Item in JSON not in PDF"

**Cause:** Item is from a supplement, or homebrew was added manually.

**Solution:**
- If supplement: Run extraction on that sourcebook next (e.g., `/extract-gamedata cyberware black-chrome`)
- If homebrew: Acceptable — mark as "resolved" in discrepancies section
- If error: Remove from JSON during conversion step

#### Problem: Discrepancies show conflicting stats between PDF and existing JSON

**Cause:** PDF has errata, or existing JSON was manually edited.

**Solution:**
- **PDF is authoritative** unless you have a newer errata document
- Check R. Talsorian Games website for official errata
- Document the discrepancy resolution in reference doc

### JSON Conversion Issues

#### Problem: TypeScript type checking fails after JSON conversion

**Cause:** Field type mismatch (e.g., `availability` string doesn't match union type).

**Solution:**
```bash
# Run type checker to see errors
npm run typecheck

# Common fixes:
# - availability: "Very Expensive" → "very_expensive" (lowercase, underscores)
# - concealable: "Yes" → true (boolean, not string)
# - damage: 3d6 → "3d6" (string, not expression)
```

#### Problem: JSON file has duplicate items

**Cause:** Supplement extraction didn't deduplicate items that appear in both Core Rulebook and supplement.

**Solution:**
- Manually deduplicate in JSON file (keep supplement version if stats differ)
- Future enhancement: Add deduplication logic to Step 5

### SSRF Protection Errors

#### Problem: "SSRF blocked: URL (domain not in allowlist)"

**Cause:** Extraction attempted to fetch from a non-allowed domain.

**Solution:**
- **Allowed domains**: `cyberpunk.fandom.com`, `rtalsoriangames.com`
- If you need data from another source, manually add it to the reference doc
- **Do NOT** bypass SSRF protection — it prevents security exploits

### Permission Issues

#### Problem: "Permission denied" when writing to `.omc/cache/`

**Cause:** Directory doesn't exist or has wrong permissions.

**Solution:**
```bash
# Create cache directory
mkdir -p .omc/cache

# Set permissions
chmod 755 .omc/cache

# Re-run extraction
```

### General Debugging

#### Enable verbose logging

For low-level debugging, check Docling MCP logs:

```bash
# Logs are written to Claude Code's MCP log directory
# Location varies by OS:
# - Linux: ~/.local/state/claude/mcp/logs/
# - Mac: ~/Library/Logs/claude/mcp/
# - Windows: %APPDATA%\claude\mcp\logs\

# Tail the Docling MCP log
tail -f ~/.local/state/claude/mcp/logs/docling.log
```

#### Report Extraction Errors

If you encounter persistent extraction errors:

1. Note the category and sourcebook
2. Save the reference doc (`.omc/reference/{category}-reference.md`)
3. Open an issue at `ByteMyProxy/DAEMON-MASTER-TTRPG` with:
   - Error message
   - Reference doc (if generated)
   - Expected vs actual output

---

---

## Player-Facing Import System (Future)

### Design Decisions (from issue #38 development)

**Goal**: Player uploads PDF → system automatically discovers categories → player confirms → items available in UI

**Merge Strategy**:
- **Exact match** (same name, same stats) → Deduplicate (keep existing, no change)
- **Enhancement** (same name, different/improved stats) → **Replace** existing with newer version (don't show duplicates in UI)
- **Conflict** (different items, same name, different sourcebooks) → Player chooses which to keep during import
- **Supplement-only** (new items not in Core) → Append automatically

**Important**: By default, UI shows only the newest version of each item. Users can filter by sourcebook ("Core Rulebook" only) to see original versions if needed.

**UI Availability**:
- Single-player only (no shared campaign in scope)
- Imported items available immediately by default
- Add sourcebook filter dropdown ("All Sourcebooks", "Core Rulebook", "Black Chrome", etc.)
- Each item tagged with `sourcebook` metadata field + `import_date`
- Default filter: "All Sourcebooks" (shows newest version of each item)

**Validation Gate**:
- **Dev environment**: Human validation (manual review until consistent high confidence)
- **Player-facing**: Quick review UI showing:
  - Confidence scores per category ("Weapons: 15 items, 94% confidence")
  - Per-item conflict/replacement list ("Heavy Pistol: will replace Core version (3d6) with Black Chrome version (3d6+1)")
  - "Import All" or selective category import

**Production Readiness**: Create bulk validation issue (import all published sourcebooks, verify extraction quality) before player-facing release.

**Discovery Endpoint Design** (for frontend integration):
```typescript
POST /api/sourcebooks/discover
Body: { pdf_path: string }
Response: {
  sourcebook_name: string,  // e.g., "Black Chrome Plus"
  categories: [
    { name: "weapons", count: 15, pages: "120-135", confidence: 0.94 },
    { name: "armor", count: 8, pages: "140-145", confidence: 0.92 },
    { name: "cyberware", count: 23, pages: "150-175", confidence: 0.88 }
  ],
  replacements: [
    {
      item_name: "Heavy Pistol",
      category: "weapons",
      existing: { damage: "3d6", sourcebook: "Core Rulebook" },
      new: { damage: "3d6+1", sourcebook: "Black Chrome" },
      action: "replace"  // "replace" or "conflict" (needs player choice)
    }
  ]
}
```

**See Related Issues**:
- #50 - Map page ingestion from sourcebooks
- #38 - Game data enrichment (development test bed)

---

## See Also

- [Setup Guide](.claude/docs/extraction-setup.md) - Prerequisites and first-run walkthrough
- [Type Definitions](../../src/shared/types/gamedata.ts) - TypeScript interfaces for all game data
- [Reference Template](../../.omc/reference/_template.md) - Field mappings for all categories
