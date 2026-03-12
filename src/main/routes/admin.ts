import fs from 'fs';
import path from 'path';
import { Router, Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import type { ServiceRequest } from '../server.js';
import type { ValidCategory } from '../services/GameDataExtractor.js';

const router = Router();

// SEC: Shared-secret token auth for admin endpoints (A01 mitigation)
// Consistent with CHROMADB_TOKEN pattern used in docker-compose.yml.
// If ADMIN_TOKEN is not set, admin endpoints are disabled entirely.
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;

router.use((req: Request, res: Response, next: NextFunction) => {
  if (!ADMIN_TOKEN) {
    return res.status(403).json({ error: 'Admin endpoints are disabled (ADMIN_TOKEN not configured)' });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization header required (Bearer token)' });
  }

  const token = authHeader.slice(7);  // Strip "Bearer " prefix
  // SEC: Use constant-time comparison to prevent timing oracle attacks (A07 mitigation)
  const tokenBuf = Buffer.from(token);
  const expectedBuf = Buffer.from(ADMIN_TOKEN);
  const tokensMatch = tokenBuf.length === expectedBuf.length &&
    timingSafeEqual(tokenBuf, expectedBuf);
  if (!tokensMatch) {
    return res.status(401).json({ error: 'Invalid admin token' });
  }

  next();
});

// POST /api/admin/reload-game-data
// Reloads GameDataService cache from disk (base catalogs + expansions).
// Call after staging a new expansion JSON file.
router.post('/reload-game-data', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const counts = svc.gameDataService.getCounts();
    svc.gameDataService.reloadGameData();
    const newCounts = svc.gameDataService.getCounts();
    res.json({ reloaded: true, counts: newCounts, previous_counts: counts });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/sync-gamedata
// Re-indexes all game data JSON into ChromaDB. Call after re-extracting a category.
// SEC: category param validated against explicit allowlist before reaching service code.
const SYNC_GAMEDATA_CATEGORIES = new Set([
  // GameDataService categories
  'weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles',
  // GameDataLoader extras
  'skills', 'critical-injuries', 'ammunition', 'weapon-attachments',
]);

router.post('/sync-gamedata', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const category = typeof req.body?.category === 'string' ? req.body.category : undefined;

    if (category !== undefined && !SYNC_GAMEDATA_CATEGORIES.has(category)) {
      res.status(400).json({ error: `Invalid category: "${category.slice(0, 50)}". Valid: ${[...SYNC_GAMEDATA_CATEGORIES].join(', ')}` });
      return;
    }

    await svc.vectorService.syncGameData(category);
    res.json({ synced: true, category: category ?? 'all' });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/audit-gamedata
// Retrospective LLM audit of stored game data against sourcebook RAG.
// Compares rule-critical text fields (effect, description, notes) against ChromaDB chunks
// to detect paraphrasing or condensation introduced during extraction.
// SEC: Reuses SYNC_GAMEDATA_CATEGORIES allowlist. Reads category/offset/limit from req.body.
router.post('/audit-gamedata', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { category, offset = 0, limit = 50, slug } = req.body as {
      category?: string;
      offset?: number;
      limit?: number;
      slug?: string;
    };

    // Validate and clamp offset/limit to handle non-integer, negative, and non-numeric values
    const MAX_AUDIT_ITEMS = 50;
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
    const safeLimit = Math.min(MAX_AUDIT_ITEMS, Math.max(1, Math.floor(Number(limit) || 50)));

    if (category !== undefined && !SYNC_GAMEDATA_CATEGORIES.has(category)) {
      res.status(400).json({ error: `Invalid category. Valid: ${[...SYNC_GAMEDATA_CATEGORIES].join(', ')}` });
      return;
    }

    const AUDIT_FIELDS: Partial<Record<string, string[]>> = {
      programs:  ['effect'],
      cyberware: ['description'],
      weapons:   ['description', 'notes'],
      armor:     ['description', 'notes'],
      gear:      ['description'],
    };

    // Minimum similarity score to use a RAG chunk for comparison.
    // Chunks below this threshold indicate the search returned an irrelevant document,
    // producing false-positive discrepancy warnings.
    const AUDIT_MIN_SCORE = 0.02;

    const AUDIT_SYSTEM_PROMPT =
      `You are a Cyberpunk Red rules accuracy reviewer. Compare STORED text against the SOURCEBOOK EXCERPT. ` +
      `Identify mechanical discrepancies only: wrong game terms, missing conditions, missing limits. ` +
      `If no discrepancies: respond exactly NO_ISSUES. Otherwise: brief comma-separated list (<=200 chars).`;

    // ChromaDB health check: fail fast instead of N sequential failed vector searches
    // VectorizationService.healthCheck() at VectorizationService.ts:221
    const health = await svc.vectorService.healthCheck();
    if (!health.healthy) {
      res.status(503).json({ error: 'ChromaDB unavailable — audit requires vector search' });
      return;
    }

    const all = svc.gameDataService.getAll();
    const categoriesToAudit = category
      ? [category]
      : Object.keys(AUDIT_FIELDS);

    // Collect all auditable items across categories, then apply offset/limit
    const allItems: Array<{ cat: string; obj: Record<string, unknown>; fields: string[] }> = [];
    for (const cat of categoriesToAudit) {
      const fields = AUDIT_FIELDS[cat];
      if (!fields) continue;
      const items = (all as unknown as Record<string, unknown[]>)[cat] ?? [];
      for (const item of items) {
        const obj = item as Record<string, unknown>;
        const itemName = typeof obj.name === 'string' ? obj.name : null;
        if (!itemName) continue;
        // Filter to selected sourcebook: items without a source field belong to cyberpunk-red
        if (slug) {
          const itemSource = typeof obj.source === 'string' ? obj.source : 'cyberpunk-red';
          if (itemSource !== slug) continue;
        }
        const auditableFields = fields.filter(f => {
          const val = typeof obj[f] === 'string' ? (obj[f] as string) : null;
          return val && val.length >= 10;
        });
        if (auditableFields.length > 0) allItems.push({ cat, obj, fields: auditableFields });
      }
    }

    const paginatedItems = allItems.slice(safeOffset, safeOffset + safeLimit);
    const warnings: Array<{ category: string; item_name: string; field: string; discrepancies: string; fallback?: boolean; item_data: Record<string, unknown> }> = [];
    let itemsChecked = 0;

    for (const { cat, obj, fields } of paginatedItems) {
      const itemName = obj.name as string;

      for (const field of fields) {
        const stored = obj[field] as string;
        itemsChecked++;

        const sourceName = typeof obj.source === 'string' ? obj.source : undefined;
        const target = sourceName
          ? { scope: 'global' as const, sourceName }
          : { scope: 'global' as const, sourceName: 'cyberpunk-red' };

        try {
          // No documentFilter: gameDataService.getAll() merges all sourcebooks; no single document ID applies.
          // Richer query anchors the search to the specific field being validated.
          // Filter: exclude game-data JSON chunks (no .pdf/.md extension) and low-relevance results.
          const rawChunks = await svc.vectorService.search(target, `${itemName} ${field}: ${stored.slice(0, 60)}`, 5);
          const chunks = rawChunks.filter(c => {
            const fn = (c.metadata.filename ?? '').toLowerCase();
            return (fn.endsWith('.pdf') || fn.endsWith('.md')) && c.score >= AUDIT_MIN_SCORE;
          });
          if (chunks.length === 0) continue;

          // Fence-strip RAG chunk content before embedding in LLM prompt
          const safeChunk = chunks[0].content
            .replace(/---RAG-CONTEXT-(?:START|END)---/g, '')
            .replace(/```[\s\S]*?```/g, '[code block]')
            .trim()
            .slice(0, 1500);

          const userMsg = `STORED:\n${stored}\n\nSOURCEBOOK EXCERPT:\n${safeChunk}`;

          // Use extractionLlmClient (60 req/min) not default llmClient (5 req/min).
          // 30-second timeout prevents hanging on unresponsive backends.
          // clearTimeout called in both paths to prevent leaked timer handles.
          let timeoutHandle: NodeJS.Timeout;
          const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => reject(new Error('LLM audit call timed out after 30s')), 30_000);
          });
          let result: string;
          try {
            const response = await Promise.race([
              svc.extractionLlmClient.complete(AUDIT_SYSTEM_PROMPT, userMsg),
              timeoutPromise,
            ]);
            clearTimeout(timeoutHandle!);
            result = response.text ?? '';
          } catch (err) {
            clearTimeout(timeoutHandle!);
            throw err;
          }

          const verdict = result.trim();
          if (verdict !== 'NO_ISSUES' && verdict.length > 0) {
            // Strip any HTML tags the LLM may include before storing/returning
            warnings.push({ category: cat, item_name: itemName, field, discrepancies: verdict.replace(/<[^>]*>/g, '').slice(0, 200), item_data: obj });
          }
        } catch {
          try {
            const rawFallback = await svc.vectorService.search(target, itemName, 1);
            const fbChunks = rawFallback.filter(c => {
              const fn = (c.metadata.filename ?? '').toLowerCase();
              return (fn.endsWith('.pdf') || fn.endsWith('.md')) && c.score >= AUDIT_MIN_SCORE;
            });
            if (fbChunks.length > 0 && fbChunks[0].content.length / stored.length > 1.5) {
              warnings.push({ category: cat, item_name: itemName, field, discrepancies: 'source chunk substantially longer', fallback: true, item_data: obj });
            }
          } catch { /* silent */ }
        }
      }
    }

    res.json({
      warnings,
      items_checked: itemsChecked,
      flagged: warnings.length,
      category: category ?? 'all',
      total_items: allItems.length,
      offset: safeOffset,
      limit: safeLimit,
    });
  } catch (error) {
    next(error);
  }
});


// ---------------------------------------------------------------------------
// Game data audit & remediation endpoints (Issue #146)
// ---------------------------------------------------------------------------

const EXPANSIONS_DIR = path.resolve('./data/expansions');
// SEC: Slug allowlist regex — only lowercase alphanumeric + hyphens, no traversal characters.
const SLUG_RE = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

// Per-category string field allowlists for apply-gamedata-correction.
// Prevents arbitrary key injection (A08 mitigation).
const CORRECTION_FIELD_ALLOWLIST: Partial<Record<ValidCategory, string[]>> = {
  weapons:   ['name', 'damage', 'description', 'notes', 'availability'],
  cyberware: ['name', 'description', 'notes', 'type', 'install', 'humanity_loss', 'availability'],
  gear:      ['name', 'description', 'notes', 'category', 'availability'],
  armor:     ['name', 'description', 'notes', 'availability'],
  fashion:   ['name', 'description', 'notes', 'category', 'style', 'availability'],
  programs:  ['name', 'description', 'notes', 'type', 'availability'],
  vehicles:  ['name', 'description', 'notes', 'availability'],
};

/** Resolve + guard: returns absolute path or null if outside EXPANSIONS_DIR. */
function resolveExpansionPath(slug: string): string | null {
  if (!SLUG_RE.test(slug)) return null;
  const safe = path.basename(slug);
  // nosemgrep: path-join-resolve-traversal — slug validated by SLUG_RE + basename + startsWith guard below
  const resolved = path.resolve(EXPANSIONS_DIR, `${safe}.json`);
  if (!resolved.startsWith(EXPANSIONS_DIR + path.sep)) return null;
  return resolved;
}

const MAX_EXPANSION_FILE_BYTES = 5 * 1024 * 1024; // 5 MB — consistent with GameDataService guard

/** Read expansion file with size cap; returns raw string or null (sends 413 if too large). */
function readExpansionSafe(filePath: string, res: Response): string | null {
  const { size } = fs.statSync(filePath);
  if (size > MAX_EXPANSION_FILE_BYTES) {
    res.status(413).json({ error: `Expansion file exceeds ${MAX_EXPANSION_FILE_BYTES / 1024 / 1024} MB limit` });
    return null;
  }
  return fs.readFileSync(filePath, 'utf-8');
}

// GET /api/admin/expansion-metadata/:slug
// Returns extraction_metadata (including drop tracking) and normalization_warnings
// for the named expansion file. Used by the sourcebookAudit frontend tab.
// SEC: readRateLimit registered in server.ts; slug validated against SLUG_RE + path guard.
router.get('/expansion-metadata/:slug', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { slug } = req.params as { slug: string };
    const filePath = resolveExpansionPath(slug);
    if (!filePath) {
      res.status(400).json({ error: 'Invalid slug' });
      return;
    }
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `Expansion file not found: ${slug}` });
      return;
    }
    const raw = readExpansionSafe(filePath, res);
    if (raw === null) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    res.json({
      slug,
      extraction_metadata: parsed.extraction_metadata ?? null,
      normalization_warnings: (parsed.extraction_metadata as Record<string, unknown> | undefined)?.normalization_warnings ?? [],
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/apply-gamedata-correction
// Patch a string field on a named item in an expansion file.
// SEC: field validated against per-category allowlist (A08); atomic write via .tmp + rename.
router.post('/apply-gamedata-correction', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { slug, category, item_name, field, value } = req.body as {
      slug?: string;
      category?: string;
      item_name?: string;
      field?: string;
      value?: string;
    };

    if (typeof slug !== 'string' || typeof category !== 'string' ||
        typeof item_name !== 'string' || typeof field !== 'string' ||
        typeof value !== 'string') {
      res.status(400).json({ error: 'slug, category, item_name, field, and value are required strings' });
      return;
    }

    if (value.length > 5000) {
      res.status(400).json({ error: 'value exceeds maximum length (5000 chars)' });
      return;
    }

    const filePath = resolveExpansionPath(slug);
    if (!filePath) {
      res.status(400).json({ error: 'Invalid slug' });
      return;
    }

    if (!SYNC_GAMEDATA_CATEGORIES.has(category)) {
      res.status(400).json({ error: `Invalid category. Valid: ${[...SYNC_GAMEDATA_CATEGORIES].join(', ')}` });
      return;
    }

    const allowedFields = CORRECTION_FIELD_ALLOWLIST[category as ValidCategory];
    if (!allowedFields || !allowedFields.includes(field)) {
      res.status(400).json({ error: `Field "${field}" not patchable for category "${category}"` });
      return;
    }

    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `Expansion file not found: ${slug}` });
      return;
    }

    const raw = readExpansionSafe(filePath, res);
    if (raw === null) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const items = parsed[category] as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(items)) {
      res.status(404).json({ error: `Category "${category}" not found in expansion` });
      return;
    }

    const idx = items.findIndex(
      (i) => typeof i.name === 'string' && i.name.toLowerCase() === item_name.toLowerCase()
    );
    if (idx === -1) {
      res.status(404).json({ error: `Item "${item_name}" not found in ${category}` });
      return;
    }

    items[idx] = { ...items[idx], [field]: value };
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(parsed, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);

    svc.gameDataService.reloadGameData();
    await svc.vectorService.syncGameData(category);

    res.json({ corrected: true, slug, category, item_name, field });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/replace-gamedata-item
// Replace an entire item in an expansion file (full-item correction from audit Fix flow).
// SEC: prototype pollution filter; AJV schema validation; atomic write via .tmp + rename.
router.post('/replace-gamedata-item', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { slug, category, item_name, item } = req.body as {
      slug?: string;
      category?: string;
      item_name?: string;
      item?: unknown;
    };

    if (typeof slug !== 'string' || typeof category !== 'string' ||
        typeof item_name !== 'string' || typeof item !== 'object' || item === null) {
      res.status(400).json({ error: 'slug, category, item_name, and item are required' });
      return;
    }

    if (!SYNC_GAMEDATA_CATEGORIES.has(category)) {
      res.status(400).json({ error: `Invalid category. Valid: ${[...SYNC_GAMEDATA_CATEGORIES].join(', ')}` });
      return;
    }

    const filePath = resolveExpansionPath(slug);
    if (!filePath) {
      res.status(400).json({ error: 'Invalid slug' });
      return;
    }

    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `No expansion file for "${slug}" — base game items cannot be edited here` });
      return;
    }

    const rawReplace = readExpansionSafe(filePath, res);
    if (rawReplace === null) return;

    // Prototype pollution filter (same as approve-reextracted-item)
    const STRIP_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'confidence', 'source', 'weight', 'unit', 'tags', 'currency']);
    const safe: Record<string, unknown> = {};
    for (const k of Object.keys(item as Record<string, unknown>)) {
      if (!STRIP_KEYS.has(k)) safe[k] = (item as Record<string, unknown>)[k];
    }

    const { valid, errors: validationErrors } = svc.gameDataExtractor.validateItem(category as ValidCategory, safe);
    if (!valid) {
      res.status(422).json({ error: `Item failed ${category} schema validation`, validation_errors: validationErrors });
      return;
    }

    const parsed = JSON.parse(rawReplace) as Record<string, unknown>;
    const items = parsed[category] as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(items)) {
      res.status(404).json({ error: `Category "${category}" not found in expansion` });
      return;
    }

    const idx = items.findIndex(
      (i) => typeof i.name === 'string' && i.name.toLowerCase() === item_name.toLowerCase()
    );
    if (idx === -1) {
      res.status(404).json({ error: `Item "${item_name}" not found in ${category}` });
      return;
    }

    items[idx] = safe;
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(parsed, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);

    svc.gameDataService.reloadGameData();
    await svc.vectorService.syncGameData(category);

    res.json({ replaced: true, slug, category, item_name });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/reextract-dropped-item
// One-shot LLM call to reconstruct a dropped item from sourcebook context.
// Returns proposed_item without writing to disk — caller must approve via
// POST /api/admin/approve-reextracted-item.
// SEC: llmRateLimit registered in server.ts (before wildcard); mitigation for
// prompt safety is 500-char truncation on ajv_errors + AJV schema validation on output.
router.post('/reextract-dropped-item', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { slug, category, item_name, ajv_errors, target } = req.body as {
      slug?: string;
      category?: string;
      item_name?: string;
      ajv_errors?: string;
      target?: string;
    };

    if (typeof slug !== 'string' || typeof category !== 'string' || typeof item_name !== 'string') {
      res.status(400).json({ error: 'slug, category, and item_name are required strings' });
      return;
    }

    const filePath = resolveExpansionPath(slug);
    if (!filePath) {
      res.status(400).json({ error: 'Invalid slug' });
      return;
    }

    if (!SYNC_GAMEDATA_CATEGORIES.has(category)) {
      res.status(400).json({ error: `Invalid category. Valid: ${[...SYNC_GAMEDATA_CATEGORIES].join(', ')}` });
      return;
    }

    // Build context hint from available drop metadata
    const errorHint = typeof ajv_errors === 'string' ? ajv_errors.slice(0, 500) : '';
    const targetHint = typeof target === 'string' ? target.slice(0, 50) : '';

    // Fetch 2 real items from the live game data for this category to use as schema examples.
    // This ensures the LLM uses the exact field set rather than hallucinating extra fields.
    const categoryGetters: Record<string, () => unknown[]> = {
      weapons:   () => svc.gameDataService.getWeapons(),
      armor:     () => svc.gameDataService.getArmor(),
      cyberware: () => svc.gameDataService.getCyberware(),
      gear:      () => svc.gameDataService.getGear(),
      fashion:   () => svc.gameDataService.getFashion(),
      programs:  () => svc.gameDataService.getPrograms(),
      vehicles:  () => svc.gameDataService.getVehicles(),
    };
    const exampleItems = (categoryGetters[category]?.() ?? []).slice(0, 2);
    const schemaExample = exampleItems.length > 0
      ? `\nHere are ${exampleItems.length} example ${category} item(s) showing the EXACT fields and types to use:\n` +
        exampleItems.map(item => JSON.stringify(item, null, 2)).join('\n') +
        '\nUse ONLY the fields present in these examples. Do not invent new fields.\n'
      : '';

    const systemPrompt =
      `You are a Cyberpunk Red game data extractor. Return the named item as a JSON object ` +
      `using the exact schema shown in the examples below. ` +
      `Respond with ONLY a JSON object — no prose, no markdown, no extra fields.`;

    const userMsg =
      `Item name: "${item_name.slice(0, 200)}"
` +
      `Category: ${category}
` +
      (targetHint ? `Originally routed to: ${targetHint}
` : '') +
      (errorHint ? `Previous validation errors: ${errorHint}
` : '') +
      schemaExample +
      `Return a complete ${category} JSON object for this item.`;

    let timeoutHandle: NodeJS.Timeout;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => reject(new Error('LLM call timed out after 30s')), 30_000);
    });

    let responseText: string;
    try {
      const response = await Promise.race([
        svc.extractionLlmClient.complete(systemPrompt, userMsg),
        timeoutPromise,
      ]);
      clearTimeout(timeoutHandle!);
      responseText = response.text ?? '';
    } catch (err) {
      clearTimeout(timeoutHandle!);
      throw err;
    }

    // Parse the proposed item — extractionLlmClient.parseJSON strips code fences
    let proposed: unknown;
    try {
      proposed = svc.extractionLlmClient.parseJSON(responseText);
    } catch {
      res.status(422).json({ error: 'LLM response was not valid JSON', raw: responseText.slice(0, 200) });
      return;
    }

    res.json({ proposed_item: proposed, slug, category, item_name });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/approve-reextracted-item
// Accept a proposed item (from reextract-dropped-item) and append it to the expansion file.
// SEC: prototype pollution filter; AJV schema validation via gameDataExtractor.validateItem();
// atomic write via .tmp + rename.
router.post('/approve-reextracted-item', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { slug, category, item } = req.body as {
      slug?: string;
      category?: string;
      item?: unknown;
    };

    if (typeof slug !== 'string' || typeof category !== 'string') {
      res.status(400).json({ error: 'slug and category are required strings' });
      return;
    }

    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      res.status(400).json({ error: 'item must be a non-null object' });
      return;
    }

    const filePath = resolveExpansionPath(slug);
    if (!filePath) {
      res.status(400).json({ error: 'Invalid slug' });
      return;
    }

    if (!SYNC_GAMEDATA_CATEGORIES.has(category)) {
      res.status(400).json({ error: `Invalid category. Valid: ${[...SYNC_GAMEDATA_CATEGORIES].join(', ')}` });
      return;
    }

    // SEC: Strip prototype-pollution keys + LLM confabulation fields before AJV validation (A08 mitigation).
    // 'confidence' is always stripped — it is added by the LLM during extraction but is never
    // part of any category schema. Other common confabulations (source, weight, unit, tags,
    // currency) are also stripped so the user doesn't need to manually remove them.
    const STRIP_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'confidence', 'source', 'weight', 'unit', 'tags', 'currency']);
    const safe: Record<string, unknown> = {};
    for (const k of Object.keys(item as Record<string, unknown>)) {
      if (!STRIP_KEYS.has(k)) {
        safe[k] = (item as Record<string, unknown>)[k];
      }
    }

    const { valid, errors: validationErrors } = svc.gameDataExtractor.validateItem(category as ValidCategory, safe);
    if (!valid) {
      res.status(422).json({
        error: `Item failed ${category} schema validation`,
        validation_errors: validationErrors,
      });
      return;
    }

    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `Expansion file not found: ${slug}` });
      return;
    }

    const rawApprove = readExpansionSafe(filePath, res);
    if (rawApprove === null) return;
    const parsed = JSON.parse(rawApprove) as Record<string, unknown>;
    if (!Array.isArray(parsed[category])) {
      parsed[category] = [];
    }
    // Upsert: replace existing item with same name rather than appending a duplicate.
    const arr = parsed[category] as unknown[];
    const safeName = typeof safe.name === 'string' ? safe.name.toLowerCase() : null;
    const existingIdx = safeName !== null
      ? arr.findIndex(it => typeof it === 'object' && it !== null &&
          typeof (it as Record<string, unknown>).name === 'string' &&
          ((it as Record<string, unknown>).name as string).toLowerCase() === safeName)
      : -1;
    if (existingIdx >= 0) {
      arr[existingIdx] = safe;
    } else {
      arr.push(safe);
    }

    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(parsed, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);

    svc.gameDataService.reloadGameData();
    await svc.vectorService.syncGameData(category);

    const itemName = typeof safe.name === 'string' ? safe.name : 'unknown';
    res.json({ approved: true, slug, category, item_name: itemName, upserted: existingIdx >= 0 });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/resolve-normalization-warning
// Remove a normalization warning from extraction_metadata.normalization_warnings
// once all items from a merged row have been approved by the admin.
// SEC: slug validated against SLUG_RE + path guard; rawLine matched by value only.
router.post('/resolve-normalization-warning', (req: Request, res: Response, next: NextFunction) => {
  try {
    const { slug, rawLine } = req.body as { slug?: string; rawLine?: string };

    if (typeof slug !== 'string' || typeof rawLine !== 'string') {
      res.status(400).json({ error: 'slug and rawLine are required strings' });
      return;
    }

    if (rawLine.length > 2000) {
      res.status(400).json({ error: 'rawLine exceeds maximum length (2000 chars)' });
      return;
    }

    const filePath = resolveExpansionPath(slug);
    if (!filePath) {
      res.status(400).json({ error: 'Invalid slug' });
      return;
    }

    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `Expansion file not found: ${slug}` });
      return;
    }

    const rawResolve = readExpansionSafe(filePath, res);
    if (rawResolve === null) return;
    const parsed = JSON.parse(rawResolve) as Record<string, unknown>;

    const meta = parsed.extraction_metadata as Record<string, unknown> | undefined;
    if (meta && Array.isArray(meta.normalization_warnings)) {
      meta.normalization_warnings = (meta.normalization_warnings as Array<{ rawLine?: string }>)
        .filter(w => w.rawLine !== rawLine);
    }

    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(parsed, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);

    res.json({ resolved: true, slug });
  } catch (error) {
    next(error);
  }
});

// GET /api/admin/find-duplicates/:slug
// Scans expansion file for items with duplicate names within each category.
// Returns groups where count > 1 so the admin can remove extras.
router.get('/find-duplicates/:slug', (req: Request, res: Response, next: NextFunction) => {
  try {
    const { slug } = req.params as { slug: string };
    const filePath = resolveExpansionPath(slug);
    if (!filePath) {
      res.status(400).json({ error: 'Invalid slug' });
      return;
    }
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `Expansion file not found: ${slug}` });
      return;
    }

    const rawDup = readExpansionSafe(filePath, res);
    if (rawDup === null) return;
    const parsed = JSON.parse(rawDup) as Record<string, unknown>;

    type DupGroup = { category: string; name: string; count: number; items: Record<string, unknown>[] };
    const duplicates: DupGroup[] = [];

    for (const cat of ['weapons', 'armor', 'cyberware', 'gear', 'fashion', 'programs', 'vehicles']) {
      if (!Array.isArray(parsed[cat])) continue;
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const item of parsed[cat] as unknown[]) {
        if (typeof item !== 'object' || item === null) continue;
        const name = (item as Record<string, unknown>).name;
        if (typeof name !== 'string') continue;
        const key = name.toLowerCase();
        const group = groups.get(key) ?? [];
        group.push(item as Record<string, unknown>);
        groups.set(key, group);
      }
      for (const [, group] of groups) {
        if (group.length > 1) {
          duplicates.push({ category: cat, name: (group[0].name as string), count: group.length, items: group });
        }
      }
    }

    res.json({ slug, duplicates, total: duplicates.length });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/remove-duplicates
// For a given item name + category within an expansion file, keep only the last occurrence
// and remove all earlier duplicates. Atomic write + reload.
router.post('/remove-duplicates', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services;
    const { slug, category, item_name, keep_copy_index, keep_item } = req.body as {
      slug?: string; category?: string; item_name?: string;
      keep_copy_index?: number;
      keep_item?: Record<string, unknown>;
    };

    if (typeof slug !== 'string' || typeof category !== 'string' || typeof item_name !== 'string') {
      res.status(400).json({ error: 'slug, category, and item_name are required strings' });
      return;
    }

    const filePath = resolveExpansionPath(slug);
    if (!filePath) {
      res.status(400).json({ error: 'Invalid slug' });
      return;
    }
    if (!SYNC_GAMEDATA_CATEGORIES.has(category)) {
      res.status(400).json({ error: `Invalid category. Valid: ${[...SYNC_GAMEDATA_CATEGORIES].join(', ')}` });
      return;
    }
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `Expansion file not found: ${slug}` });
      return;
    }

    const rawRemove = readExpansionSafe(filePath, res);
    if (rawRemove === null) return;
    const parsed = JSON.parse(rawRemove) as Record<string, unknown>;
    if (!Array.isArray(parsed[category])) {
      res.status(404).json({ error: `Category "${category}" not found in expansion file` });
      return;
    }

    const nameLower = item_name.toLowerCase();
    const arr = parsed[category] as unknown[];

    // Find all indices that match (case-insensitive)
    const matchIndices = arr.reduce<number[]>((acc, it, i) => {
      if (typeof it === 'object' && it !== null &&
          typeof (it as Record<string, unknown>).name === 'string' &&
          ((it as Record<string, unknown>).name as string).toLowerCase() === nameLower) {
        acc.push(i);
      }
      return acc;
    }, []);

    if (matchIndices.length <= 1) {
      res.json({ removed: 0, slug, category, item_name, message: 'No duplicates found' });
      return;
    }

    // Determine which match to keep — default to last; caller may specify by 0-based copy index
    const copyIdx =
      typeof keep_copy_index === 'number' &&
      Number.isInteger(keep_copy_index) &&
      keep_copy_index >= 0 &&
      keep_copy_index < matchIndices.length
        ? keep_copy_index
        : matchIndices.length - 1;
    const keepIdx = matchIndices[copyIdx];
    const removeSet = new Set(matchIndices.filter((_, i) => i !== copyIdx));
    parsed[category] = arr.filter((_, i) => !removeSet.has(i));

    // If caller provided an edited version of the kept copy, sanitize + validate before writing.
    // SEC: Strip prototype-pollution keys + AJV schema validation (A08 mitigation, same as replace-gamedata-item).
    if (keep_item !== null && typeof keep_item === 'object' && !Array.isArray(keep_item)) {
      const STRIP_KEYS_RD = new Set(['__proto__', 'constructor', 'prototype', 'confidence', 'source', 'weight', 'unit', 'tags', 'currency']);
      const safeKeep: Record<string, unknown> = {};
      for (const k of Object.keys(keep_item as Record<string, unknown>)) {
        if (!STRIP_KEYS_RD.has(k)) safeKeep[k] = (keep_item as Record<string, unknown>)[k];
      }
      const { valid: keepValid, errors: keepErrors } = svc.gameDataExtractor.validateItem(category as ValidCategory, safeKeep);
      if (!keepValid) {
        res.status(422).json({ error: `keep_item failed ${category} schema validation`, validation_errors: keepErrors });
        return;
      }
      const arr2 = parsed[category] as unknown[];
      const keptPos = arr2.findIndex(it =>
        typeof it === 'object' && it !== null &&
        typeof (it as Record<string, unknown>).name === 'string' &&
        ((it as Record<string, unknown>).name as string).toLowerCase() === nameLower
      );
      if (keptPos >= 0) arr2[keptPos] = safeKeep;
    }

    // Update extraction_metadata count for this category so Catalog Health stays in sync
    const finalArray = parsed[category] as unknown[];
    const meta = parsed.extraction_metadata;
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      const catMeta = (meta as Record<string, unknown>)[category];
      if (catMeta && typeof catMeta === 'object' && !Array.isArray(catMeta)) {
        (catMeta as Record<string, unknown>).count = finalArray.length;
      }
    }

    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(parsed, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);

    svc.gameDataService.reloadGameData();
    await svc.vectorService.syncGameData(category);

    res.json({ removed: removeSet.size, kept_index: keepIdx, slug, category, item_name });
  } catch (error) {
    next(error);
  }
});

export default router;
