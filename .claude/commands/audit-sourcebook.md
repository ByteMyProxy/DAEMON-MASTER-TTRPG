# Audit Sourcebook Normalization

Audit the raw Docling export of an imported sourcebook for PDF artifact signatures and track normalization state across all cached sourcebooks.

**Usage**:
- `/audit-sourcebook <name>` — audit a specific sourcebook cache for new debris signatures
- `/audit-sourcebook status` — show normalization status for all known sourcebooks

**Arguments**:
- `name`: slug matching a cache file at `.omc/cache/<name>.md` (e.g., `core-rulebook`, `black-chrome`)

**State file**: `.omc/state/normalized-sourcebooks.json`

---

## Mode: `status`

If the argument is `status` (or no argument given), show the current state of all tracked sourcebooks and exit.

1. Read `.omc/state/normalized-sourcebooks.json`
2. Print a table:

```
Sourcebook          | Cached | Signatures Audited | In Code | Last Reviewed
--------------------|--------|--------------------|---------|--------------
core-rulebook       | YES    | YES (2 anchors)    | YES     | 2026-02-24
black-chrome        | NO     | NO                 | NO      | —
```

3. List any `.omc/cache/*.md` files not yet in the state file as "Untracked — run /audit-sourcebook <name> to register".

---

## Mode: `audit <name>`

### Step 1: Locate cache file

Check for `.omc/cache/<name>.md`.

- **Found**: proceed.
- **Not found**: report "No cache file found for '<name>'." and how to create it, then exit. The cache file is a copy of the raw Docling export the import writes: import the PDF in the Sourcebooks window, then copy `sourcebook-md/<slug>.docling.md` from the data directory (`<slug>` is the book's `source_name`; use the same value as `<name>`):
  - Docker (data volume at `/app/data`): `docker compose cp daemon-master:/app/data/sourcebook-md/<slug>.docling.md .omc/cache/<slug>.md`
  - Dev (default `./data`): `cp data/sourcebook-md/<slug>.docling.md .omc/cache/<slug>.md`

Read the state file at `.omc/state/normalized-sourcebooks.json`. If the file does not exist, create it as `{ "sourcebooks": {} }`.

---

### Step 2: Load known signatures

Find the `PRIMARY_ANCHORS` constant in `src/main/services/GameDataExtractor.ts`:

```typescript
const PRIMARY_ANCHORS = ['687345', '37527年5号'];
```

If `PRIMARY_ANCHORS` does not yet exist as a named constant (pre-#92 implementation), grep for the inline debris detection patterns to extract the known anchor strings. Report what was found.

Build a `Set<string>` of all currently-known anchor signatures.

---

### Step 3: Scan for candidate debris patterns

If the file has no `<!-- dm:pic ` lines (no picture regions were placed, or the book was converted by `ClaudeDoclingConverter`), report "No picture anchors found: nothing to scan." (never "clean"), skip Steps 4 and 5, and in Step 6 set `"notes": "no picture anchors"`.

Otherwise read the cache file line by line. For each picture anchor (a line starting with `<!-- dm:pic `, which marks where Docling saw a picture in `.docling.md`), inspect the surrounding ±20 lines. Collect lines that match ANY of the following:

| Pattern | Description |
|---------|-------------|
| `/^\d{5,15}$/` | 5–15 digit pure-numeric strings |
| `/^[\u4E00-\u9FFF\u3000-\u303F\d]{2,15}$/` | CJK + digit mixed strings |
| `/^[0-9a-f]{4,12}$/i` | Hex-like short strings |
| `/^[A-Za-z]{1,4}[\d]{1,4}$/` | Short alphanumeric tokens (e.g. `5b`, `e2`, `3e`) |

Also collect any standalone lines that are exact matches for known T1.8/T1.9 patterns (`T2AT`, `ag`, standalone CJK 1–4 chars) in proximity to picture anchors.

Deduplicate candidates. Remove any already in the known anchors Set.

---

### Step 4: Present candidates for review

If no new candidates: report "No new debris signatures found. Sourcebook appears clean." and skip to Step 6.

If candidates found, show a table grouped by pattern type:

```
New debris signature candidates for: black-chrome
Found near <!-- dm:pic --> anchors (±20 lines)

PURE NUMERIC:
  Line 1234: "829473"        (appears 3×)
  Line 4567: "1047293"       (appears 1×)

CJK + DIGITS:
  Line 892:  "電82947年5号"   (appears 2×)

HEX-LIKE:
  Line 3310: "a3f7"          (appears 1×)

SHORT ALPHANUMERIC:
  Line 6121: "7b"            (appears 4×)

Total candidates: 6
```

For each candidate, show the 2 lines of context before and after it so you can judge whether it's debris or real content.

Ask the user: "Which of these should be added to PRIMARY_ANCHORS? Enter the line numbers or values to add, or 'all', or 'none'."

---

### Step 5: Update PRIMARY_ANCHORS in code (if confirmed)

If the user confirmed any candidates:

1. Add the confirmed signatures to `PRIMARY_ANCHORS` in `src/main/services/GameDataExtractor.ts`
2. Also add them to the `// Debris signatures are sourcebook-specific` comment block, noting which sourcebook they belong to:

```typescript
// Debris signatures are sourcebook-specific. Add new entries when a new sourcebook
// is audited via /audit-sourcebook.
//   core-rulebook: '687345', '37527年5号'
//   black-chrome:  '<new-signature>'
const PRIMARY_ANCHORS = ['687345', '37527年5号', '<new-signature>'];
```

3. Report which signatures were added.

---

### Step 6: Update state file

Write back to `.omc/state/normalized-sourcebooks.json`, updating (or creating) the entry for this sourcebook:

```json
{
  "sourcebooks": {
    "<name>": {
      "cached_at": "<date cache file was last modified>",
      "signatures_audited": true,
      "discovered_signatures": ["<confirmed1>", "<confirmed2>"],
      "normalized_in_code": true,
      "last_reviewed": "<today's date YYYY-MM-DD>",
      "notes": ""
    }
  }
}
```

If no candidates were found or confirmed, set `"discovered_signatures": []` and `"normalized_in_code": true` (a clean sourcebook needs no code change).

---

### Step 7: Report

Print a summary:

```
/audit-sourcebook complete: black-chrome

Cache file:   .omc/cache/black-chrome.md
New anchors:  2 added to PRIMARY_ANCHORS
State:        .omc/state/normalized-sourcebooks.json updated
Status:       NORMALIZED

Next step: rebuild container or restart dev server for changes to take effect.
```

---

## Notes

- **PRIMARY_ANCHORS are sourcebook-specific**. The Core Rulebook signatures (`687345`, `37527年5号`) will not appear in other sourcebooks — each PDF has its own embedded font table that Docling converts to unique garbage strings.
- **False positive risk**: always show context lines (Step 4) before confirming. A numeric string that looks like debris may be a product code in a gear table.
- **Tier 2 artifacts** (duplicate headers, split-initial headings, etc.) are not handled here — this command focuses only on Tier 1 block-level debris anchors tracked by the page-boundary debris removal pass.
- **Dependency**: `PRIMARY_ANCHORS` as a named constant is introduced in issue #92. If that has not yet shipped, this command will grep for inline patterns and report their location so you can make the edit manually.
