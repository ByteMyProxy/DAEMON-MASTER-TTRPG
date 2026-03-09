import { Router, Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import type { ServiceRequest } from '../server.js';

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
    const { category, offset = 0, limit = 50 } = req.body as {
      category?: string;
      offset?: number;
      limit?: number;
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
        const auditableFields = fields.filter(f => {
          const val = typeof obj[f] === 'string' ? (obj[f] as string) : null;
          return val && val.length >= 10;
        });
        if (auditableFields.length > 0) allItems.push({ cat, obj, fields: auditableFields });
      }
    }

    const paginatedItems = allItems.slice(safeOffset, safeOffset + safeLimit);
    const warnings: Array<{ category: string; item_name: string; field: string; discrepancies: string; fallback?: boolean }> = [];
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
            warnings.push({ category: cat, item_name: itemName, field, discrepancies: verdict.replace(/<[^>]*>/g, '').slice(0, 200) });
          }
        } catch {
          try {
            const rawFallback = await svc.vectorService.search(target, itemName, 1);
            const fbChunks = rawFallback.filter(c => {
              const fn = (c.metadata.filename ?? '').toLowerCase();
              return (fn.endsWith('.pdf') || fn.endsWith('.md')) && c.score >= AUDIT_MIN_SCORE;
            });
            if (fbChunks.length > 0 && fbChunks[0].content.length / stored.length > 1.5) {
              warnings.push({ category: cat, item_name: itemName, field, discrepancies: 'source chunk substantially longer', fallback: true });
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

export default router;
