import { Router, Request, Response, NextFunction } from 'express';
import type { ServiceRequest } from '../server.js';

const router = Router();

// GET /api/catalog
// Returns the full merged catalog (base + expansions) so the frontend
// CatalogBrowser can see expansion items alongside base catalog items.
// Read-only, backed by GameDataService.getAll().
router.get('/', (_req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (_req as ServiceRequest).services;
    const catalog = svc.gameDataService.getAll();
    res.json(catalog);
  } catch (error) { next(error); }
});

export default router;
