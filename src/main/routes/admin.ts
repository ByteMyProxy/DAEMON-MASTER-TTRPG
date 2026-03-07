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

export default router;
