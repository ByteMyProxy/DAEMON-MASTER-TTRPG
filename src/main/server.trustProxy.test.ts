// #273 iteration 9/10 (plan §5.9, O20, security F8-3): `trust proxy` from TRUST_PROXY_HOPS. Expected values come
// from the plan. No RTG text. The app singleton is imported once per `parseTrustProxyHops` value through a fresh
// module graph (vi.resetModules), with NODE_ENV=test so it never listens.
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import rateLimit from 'express-rate-limit';

async function loadParser(): Promise<(raw: string | undefined) => number> {
  vi.resetModules();
  const mod = await import('./server.js');
  return mod.parseTrustProxyHops;
}

/** A small app with the same trust-proxy setting and a rate limiter, so req.ip and the limiter key are observable. */
function appWith(hops: number): express.Express {
  const app = express();
  app.set('trust proxy', hops);
  app.use(rateLimit({ windowMs: 60_000, max: 1000, standardHeaders: true, legacyHeaders: false }));
  app.get('/ip', (req, res) => { res.json({ ip: req.ip }); });
  return app;
}

// The first load of the whole server takes seconds on a busy machine; it is not what the first test measures.
beforeAll(async () => { await import('./server.js'); }, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.TRUST_PROXY_HOPS;
});

describe('TRUST_PROXY_HOPS (#273 P5, O20, F8-3)', () => {
  it("unset TRUST_PROXY_HOPS: app.get('trust proxy') is 0; a request with X-Forwarded-For: 203.0.113.9 has req.ip equal to the socket address (not 203.0.113.9)", async () => {
    delete process.env.TRUST_PROXY_HOPS;
    const parse = await loadParser();
    const { app } = await import('./server.js');
    expect(app.get('trust proxy')).toBe(0);
    expect(parse(undefined)).toBe(0);
    const res = await request(appWith(0)).get('/ip').set('X-Forwarded-For', '203.0.113.9');
    expect(res.body.ip).not.toBe('203.0.113.9');
    expect(['::ffff:127.0.0.1', '127.0.0.1', '::1']).toContain(res.body.ip);
  });

  it('unset TRUST_PROXY_HOPS: two requests with different X-Forwarded-For values (203.0.113.9, 198.51.100.7) get the same rate-limit key, the socket address (RateLimit-Remaining drops by 1 per request across both)', async () => {
    const app = appWith(0);
    const first = await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.9');
    const second = await request(app).get('/ip').set('X-Forwarded-For', '198.51.100.7');
    const r1 = Number(first.headers['ratelimit-remaining']);
    const r2 = Number(second.headers['ratelimit-remaining']);
    expect(r2).toBe(r1 - 1);
  });

  it('TRUST_PROXY_HOPS=1 honours one hop: X-Forwarded-For: 203.0.113.9 gives req.ip 203.0.113.9', async () => {
    process.env.TRUST_PROXY_HOPS = '1';
    const parse = await loadParser();
    expect(parse('1')).toBe(1);
    const { app } = await import('./server.js');
    expect(app.get('trust proxy')).toBe(1);
    const res = await request(appWith(1)).get('/ip').set('X-Forwarded-For', '203.0.113.9');
    expect(res.body.ip).toBe('203.0.113.9');
  });

  it("TRUST_PROXY_HOPS 'abc', '-1', '1.5' and '11' each fall back to 0 and log exactly '[server] TRUST_PROXY_HOPS invalid, using 0' once; the raw value is not in the log", async () => {
    const parse = await loadParser();
    for (const raw of ['abc', '-1', '1.5', '11']) {
      const lines: string[] = [];
      const spy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); });
      expect(parse(raw)).toBe(0);
      spy.mockRestore();
      expect(lines).toEqual(['[server] TRUST_PROXY_HOPS invalid, using 0']);
      expect(lines.join('\n')).not.toContain(raw);
    }
  });

  it("parseTrustProxyHops: undefined -> 0, '' -> 0, '0' -> 0, '2' -> 2, '10' -> 10 (cap, iteration 10), '11' -> 0", async () => {
    const parse = await loadParser();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(parse(undefined)).toBe(0);
    expect(parse('')).toBe(0);
    expect(parse('0')).toBe(0);
    expect(parse('2')).toBe(2);
    expect(parse('10')).toBe(10);
    expect(parse('11')).toBe(0);
  });
});

describe('TRUST_PROXY_HOPS logging (#273 P5, architect iteration 9 fix 8)', () => {
  it('with hops 0 and an X-Forwarded-For header, the captured log may contain at most one express-rate-limit ERR_ERL_UNEXPECTED_X_FORWARDED_FOR validation line per limiter and nothing else; the header value 203.0.113.9 never appears in the log', async () => {
    const lines: string[] = [];
    const capture = (...args: unknown[]) => { lines.push(args.map((a) => (a instanceof Error ? `${a.message}` : String(a))).join(' ')); };
    const spies = [vi.spyOn(console, 'error').mockImplementation(capture), vi.spyOn(console, 'warn').mockImplementation(capture), vi.spyOn(console, 'log').mockImplementation(capture)];
    const app = appWith(0);
    await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.9');
    await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.9');
    for (const s of spies) s.mockRestore();
    const erl = lines.filter((l) => l.includes('ERR_ERL_UNEXPECTED_X_FORWARDED_FOR'));
    expect(erl.length).toBeLessThanOrEqual(1);
    expect(lines.filter((l) => !l.includes('ERR_ERL_UNEXPECTED_X_FORWARDED_FOR'))).toEqual([]);
    expect(lines.join('\n')).not.toContain('203.0.113.9');
  });
});
