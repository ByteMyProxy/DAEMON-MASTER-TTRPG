// Issue #265 (Commit B of #258's plan, Phase B1): shared import-auth module, moved out of routes/sourcebooks.ts.
// The module imports only express types and node:crypto (no server.js), so it is imported directly.
//
// Harness: call importAuthMiddleware(req, res, next) directly with a fake req ({ headers: {} }), a fake res
// (status: vi.fn().mockReturnThis(), json: vi.fn()) and next = vi.fn(). The auth value is generated per run with
// randomUUID(), never a literal. ADMIN_TOKEN is stubbed in beforeEach (dev shells and .env may set it) and
// restored in afterEach.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { importAuthMiddleware, getImportAuthFailure } from './importAuth.js';

const AUTH_VALUE = randomUUID();

const fakeReq = (authorization?: string) => ({ headers: authorization === undefined ? {} : { authorization } }) as unknown as Request;
function fakeRes() {
  const res = { status: vi.fn(), json: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}

beforeEach(() => { vi.stubEnv('ADMIN_TOKEN', ''); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('importAuthMiddleware (#265, Commit B Phase B1)', () => {
  it('calls next() with no header when ADMIN_TOKEN is unset (local mode unchanged)', () => {
    vi.stubEnv('ADMIN_TOKEN', undefined); // Vitest 4 deletes the variable: truly unset
    expect(process.env.ADMIN_TOKEN).toBeUndefined();
    const res = fakeRes();
    const next = vi.fn();
    importAuthMiddleware(fakeReq(), res as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('calls next() when ADMIN_TOKEN is an empty string (same as unset, as before)', () => {
    vi.stubEnv('ADMIN_TOKEN', '');
    const res = fakeRes();
    const next = vi.fn();
    importAuthMiddleware(fakeReq(), res as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('returns 401 "Authorization header required (Bearer token)" when the header is missing', () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const res = fakeRes();
    const next = vi.fn();
    importAuthMiddleware(fakeReq(), res as unknown as Response, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Authorization header required (Bearer token)' });
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 401 "Invalid token" for a wrong value of a different length', () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const res = fakeRes();
    const next = vi.fn();
    importAuthMiddleware(fakeReq('Bearer short'), res as unknown as Response, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid token' });
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 401 "Invalid token" for a wrong value of the same length', () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const wrongSameLength = AUTH_VALUE.slice(0, -1) + (AUTH_VALUE.endsWith('a') ? 'b' : 'a');
    expect(wrongSameLength).toHaveLength(AUTH_VALUE.length);
    const res = fakeRes();
    const next = vi.fn();
    importAuthMiddleware(fakeReq(`Bearer ${wrongSameLength}`), res as unknown as Response, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid token' });
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next() for the correct Bearer value', () => {
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    const res = fakeRes();
    const next = vi.fn();
    importAuthMiddleware(fakeReq(`Bearer ${AUTH_VALUE}`), res as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('getImportAuthFailure returns null / the 401 body without touching res (used inline by rag.ts)', () => {
    expect(getImportAuthFailure(fakeReq())).toBeNull(); // unset ('')
    vi.stubEnv('ADMIN_TOKEN', AUTH_VALUE);
    expect(getImportAuthFailure(fakeReq())).toEqual({ error: 'Authorization header required (Bearer token)' });
    expect(getImportAuthFailure(fakeReq('Basic abc'))).toEqual({ error: 'Authorization header required (Bearer token)' });
    expect(getImportAuthFailure(fakeReq('Bearer nope'))).toEqual({ error: 'Invalid token' });
    expect(getImportAuthFailure(fakeReq(`Bearer ${AUTH_VALUE}`))).toBeNull();
  });
});
