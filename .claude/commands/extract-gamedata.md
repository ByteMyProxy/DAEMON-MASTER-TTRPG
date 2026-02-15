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
