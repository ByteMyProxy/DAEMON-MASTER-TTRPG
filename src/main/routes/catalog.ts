import { Router, Request, Response, NextFunction } from 'express';
import type { ServiceRequest } from '../server.js';
import { CATALOG_CATEGORIES } from '../../shared/types/gamedata.js';
import type { CatalogCategory } from '../../shared/types/gamedata.js';
import { ValidationError } from '../../shared/errors.js';

const router = Router();

// SEC (S4/F5): allowlist of category keys. Set membership is an own-value check, so
// prototype names (__proto__, constructor, toString) are never accepted.
const CATEGORY_ALLOWLIST = new Set<string>(CATALOG_CATEGORIES);

/**
 * Parse the optional ?category=a,b filter. Returns null when absent.
 * Throws ValidationError with fixed text (never echoes input) when the value is not a string
 * (qs object/array, incl. repeated params), has an empty segment, an unknown key, or a repeated key.
 */
function parseCategoryFilter(raw: unknown): Set<CatalogCategory> | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string') throw new ValidationError('Invalid category filter');
  const selected = new Set<CatalogCategory>();
  for (const segment of raw.split(',')) {
    // SEC-1: repeated keys are rejected so the filter space (and ETag variants) stays bounded
    if (!CATEGORY_ALLOWLIST.has(segment) || selected.has(segment as CatalogCategory)) {
      throw new ValidationError('Invalid category filter');
    }
    selected.add(segment as CatalogCategory);
  }
  return selected;
}

// GET /api/catalog[?category=a,b]
// Returns { catalogVersion, categories } for the merged catalog (base + expansions).
// The body is string-joined from per-category JSON fragments memoized by GameDataService (S3),
// in allowlist order. ETag = "<catalogVersion>:<sorted filter|all>"; clients revalidate (no-cache).
router.get('/', (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services.gameDataService;
    const filter = parseCategoryFilter(req.query.category);
    const catalogVersion = svc.getCatalogVersion();
    const normalized = filter ? [...filter].sort().join(',') : 'all';

    res.set('ETag', `"${catalogVersion}:${normalized}"`);
    res.set('Cache-Control', 'no-cache');
    if (req.fresh) {
      res.status(304).end();
      return;
    }

    const parts: string[] = [];
    for (const key of CATALOG_CATEGORIES) {
      if (filter && !filter.has(key)) continue;
      parts.push(`${JSON.stringify(key)}:${svc.getCategoryJson(key)}`);
    }
    const body = `{"catalogVersion":${JSON.stringify(catalogVersion)},"categories":{${parts.join(',')}}}`;
    // F4: hand-built body must not go out as text/html
    res.type('application/json; charset=utf-8').send(body);
  } catch (error) { next(error); }
});

// GET /api/catalog/version — cheap staleness check for the renderer.
router.get('/version', (req: Request, res: Response, next: NextFunction) => {
  try {
    const svc = (req as ServiceRequest).services.gameDataService;
    res.set('Cache-Control', 'no-store');
    res.json({ catalogVersion: svc.getCatalogVersion() });
  } catch (error) { next(error); }
});

export default router;
