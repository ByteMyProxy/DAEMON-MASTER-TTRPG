import { timingSafeEqual } from 'crypto';
import type { Request, Response, NextFunction } from 'express';

// SEC: I-2 — Import is unauthenticated by design for local single-player deployments. When ADMIN_TOKEN
// is set (e.g. for network-exposed deployments) the Bearer token is required for sourcebook import and for every
// global-scope /api/rag write. Read per call (it was a module-level const in routes/sourcebooks.ts); the value is
// the same in production because server.ts loads dotenv first.
export function getImportAuthFailure(req: Request): { error: string } | null {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) return null; // unset or '' -> allow (local single-player mode)
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { error: 'Authorization header required (Bearer token)' };
  }
  const token = authHeader.slice(7);
  // SEC: Constant-time comparison to prevent timing oracle attacks (A07 mitigation)
  const tokenBuf = Buffer.from(token);
  const expectedBuf = Buffer.from(expected);
  const tokensMatch = tokenBuf.length === expectedBuf.length && timingSafeEqual(tokenBuf, expectedBuf);
  return tokensMatch ? null : { error: 'Invalid token' };
}

export function importAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
  const failure = getImportAuthFailure(req);
  if (failure) {
    res.status(401).json(failure);
    return;
  }
  next();
}
