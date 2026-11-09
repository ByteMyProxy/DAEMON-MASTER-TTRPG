// Issue #319 (plan: .omc/02_plans/issue-319.md rev 2, Phase 1). Pure helpers + middleware factory in
// src/main/middleware/requestOrigin.ts; no Express app, no DB. Expected values are hand-derived from the
// issue's rules, never from the implementation:
//   Input classes: undefined = ABSENT; any other non-string, '' or unparsable value = MALFORMED.
//   1. Host (every request): hostname of the raw Host (port ignored, case-insensitive, IPv6 brackets stripped) must be in
//      {localhost, 127.0.0.1, ::1} + hostnames of ALLOWED_ORIGINS + ALLOWED_HOSTS. Absent or malformed -> 'host'.
//   2. Fetch-Metadata (every method, path '/api' or '/api/...' compared lower-cased): Sec-Fetch-Site 'cross-site' or
//      'same-site' (case-insensitive) or malformed/unknown -> 'origin' unless Origin is in ALLOWED_ORIGINS.
//   3. Origin (every method except GET/HEAD/OPTIONS): Origin present -> in ALLOWED_ORIGINS, or same scheme (the socket's:
//      'https:' iff req.socket.encrypted) + same host[:port] as Host; Origin absent -> Sec-Fetch-Site absent,
//      'same-origin' or 'none'; else 'origin'.
// Fixed texts: 'Host not allowed', 'Cross-origin request rejected'.
// Config used below unless stated: allowedOrigins = parseAllowedOrigins('http://localhost:3000, https://gm.example:8443').origins,
// allowedHosts = parseAllowedHosts('daemon.internal'). checkRequest inputs default to path '/api/x', scheme 'http:'.
import { describe, it, expect, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import {
  parseAllowedOrigins,
  parseAllowedHosts,
  parseHostHeader,
  buildHostAllowlist,
  checkRequest,
  createRejectLog,
  createRequestOriginGuard,
} from './requestOrigin.js';

const ORIGINS = parseAllowedOrigins('http://localhost:3000, https://gm.example:8443').origins;
const HOSTS = parseAllowedHosts('daemon.internal');
const CONFIG = { origins: new Set(ORIGINS), hosts: buildHostAllowlist(ORIGINS, HOSTS) };

type Input = Parameters<typeof checkRequest>[0];
const check = (o: Partial<Input>): string =>
  checkRequest({
    method: 'GET', path: '/api/x', host: 'localhost:3000', origin: undefined, secFetchSite: undefined, scheme: 'http:',
    ...o,
  }, CONFIG);

describe('parseAllowedOrigins (shared with the cors() config)', () => {
  it('undefined env falls back to the current default', () => {
    expect(parseAllowedOrigins(undefined)).toEqual({ origins: ['http://localhost:3000'], dropped: 0 });
  });

  it('splits on commas and trims each entry', () => {
    expect(parseAllowedOrigins('http://localhost:3000, https://gm.example:8443'))
      .toEqual({ origins: ['http://localhost:3000', 'https://gm.example:8443'], dropped: 0 });
  });

  it('empty or blank env yields an empty list', () => {
    expect(parseAllowedOrigins('http://*.example.com, https://*')).toEqual({ origins: [], dropped: 2 });
    expect(parseAllowedOrigins('')).toEqual({ origins: [], dropped: 0 });
    expect(parseAllowedOrigins(' , ')).toEqual({ origins: [], dropped: 0 });
  });

  it('normalises http(s) entries to their origin and dedupes', () => {
    expect(parseAllowedOrigins(
      'http://localhost:3000/,HTTP://LOCALHOST:3000,https://gm.example:443,https://gm.example/,http://ok.example',
    )).toEqual({ origins: ['http://localhost:3000', 'https://gm.example', 'http://ok.example'], dropped: 0 });
  });

  it('drops unparsable, non-http(s), wildcard, null, userinfo, path, query and hash entries and counts them', () => {
    const raw = 'not a url,ftp://x.example,*,null,http://user@a.example,http://u:p@b.example,http://a.example/path,'
      + 'http://b.example?q=1,http://c.example#h,http://ok.example';
    expect(parseAllowedOrigins(raw)).toEqual({ origins: ['http://ok.example'], dropped: 9 });
  });

  it('never throws on odd input', () => {
    expect(parseAllowedOrigins('http://[bad')).toEqual({ origins: [], dropped: 1 });
    expect(parseAllowedOrigins('\u0000')).toEqual({ origins: [], dropped: 1 });
    expect(parseAllowedOrigins(',,,')).toEqual({ origins: [], dropped: 0 });
    expect(parseAllowedOrigins('http://')).toEqual({ origins: [], dropped: 1 });
  });
});

describe('parseHostHeader', () => {
  it('parses hostname and port, lower-cased, IPv6 brackets stripped', () => {
    expect(parseHostHeader('localhost:3000')).toEqual({ hostname: 'localhost', port: '3000' });
    expect(parseHostHeader('LOCALHOST')).toEqual({ hostname: 'localhost', port: '' });
    expect(parseHostHeader('127.0.0.1:3000')).toEqual({ hostname: '127.0.0.1', port: '3000' });
    expect(parseHostHeader('[::1]:3000')).toEqual({ hostname: '::1', port: '3000' });
    expect(parseHostHeader('[::1]')).toEqual({ hostname: '::1', port: '' });
  });

  it('returns null for absent or malformed values (never throws)', () => {
    const bad: unknown[] = [
      undefined, '', 42, '::1', 'evil.com@localhost', 'localhost:99999', 'localhost:', 'local host',
      'localhost:3000/x', ['localhost', 'evil.example'], 'a'.repeat(254),
    ];
    for (const v of bad) expect(parseHostHeader(v)).toBeNull();
  });
});

describe('parseAllowedHosts / host allowlist', () => {
  it('ALLOWED_HOSTS entries are trimmed, lower-cased, port and brackets ignored, malformed dropped', () => {
    expect(parseAllowedHosts(' Daemon.Internal , [::1]:3000, bad host, ')).toEqual(['daemon.internal', '::1']);
    expect(parseAllowedHosts(undefined)).toEqual([]);
  });

  it('ALLOWED_HOSTS accepts an unbracketed IPv6 literal and strips a trailing dot', () => {
    expect(parseAllowedHosts('fd00::5, myhost.lan.')).toEqual(['fd00::5', 'myhost.lan']);
    expect(parseAllowedHosts('::1, FD00::A')).toEqual(['::1', 'fd00::a']);
    expect(parseAllowedHosts('myhost.lan.:3000, ., fd00::5::6, fe80::1%eth0')).toEqual(['myhost.lan']);
  });

  it('an unbracketed IPv6 / trailing-dot ALLOWED_HOSTS entry admits the bracketed / dotless Host only', () => {
    const hosts = parseAllowedHosts('fd00::5, myhost.lan.');
    const config = { origins: new Set<string>(), hosts: buildHostAllowlist([], hosts) };
    const run = (host: string) => checkRequest(
      { method: 'GET', path: '/api/x', host, origin: undefined, secFetchSite: undefined, scheme: 'http:' }, config,
    );
    expect(run('[fd00::5]:3000')).toBe('ok');
    expect(run('myhost.lan:3000')).toBe('ok');
    expect(run('myhost.lan.')).toBe('host');
    expect(run('myhost.lan.:3000')).toBe('host');
    expect(run('fd00::5')).toBe('host');
  });

  it('allowlist = loopback names + ALLOWED_ORIGINS hostnames + ALLOWED_HOSTS', () => {
    const set = buildHostAllowlist(['http://localhost:3000', 'https://gm.example:8443'], ['daemon.internal']);
    expect([...set].sort()).toEqual(['127.0.0.1', '::1', 'daemon.internal', 'gm.example', 'localhost'].sort());
    const v6 = buildHostAllowlist(['http://[::1]:3000'], []);
    expect(v6.has('::1')).toBe(true);
    expect(v6.has('[::1]')).toBe(false);
  });
});

describe('checkRequest: Host rule (every method)', () => {
  it('accepts loopback Hosts on any port, case-insensitive', () => {
    for (const host of ['localhost:3000', '127.0.0.1:5173', '[::1]:3000', 'LocalHost:3000']) {
      expect(check({ host })).toBe('ok');
    }
  });

  it('accepts Hosts derived from ALLOWED_ORIGINS and ALLOWED_HOSTS', () => {
    expect(check({ host: 'gm.example:8443' })).toBe('ok');
    expect(check({ host: 'gm.example' })).toBe('ok');
    expect(check({ host: 'daemon.internal:3000' })).toBe('ok');
  });

  it('rejects foreign, absent and malformed Hosts', () => {
    expect(check({ host: 'evil.example:3000' })).toBe('host');
    expect(check({ method: 'HEAD', host: 'evil.example' })).toBe('host');
    expect(check({ host: 'sub.gm.example' })).toBe('host');
    expect(check({ host: 'gm.example.' })).toBe('host');
    expect(check({ host: undefined })).toBe('host');
    expect(check({ host: 'evil.com@localhost' })).toBe('host');
  });

  it('rejects loopback look-alikes and alternate IP spellings (no canonicalisation)', () => {
    for (const host of [
      '0.0.0.0:3000', '[::ffff:127.0.0.1]:3000', '127.1:3000', '2130706433:3000', 'localhost.evil.example', 'localhost.:3000',
    ]) {
      expect(check({ host })).toBe('host');
    }
  });

  it('checks Host before Origin', () => {
    expect(check({ method: 'POST', host: 'evil.example:3000', origin: 'http://localhost:3000' })).toBe('host');
  });
});

describe('checkRequest: Origin / Sec-Fetch-Site rule (every method except GET, HEAD, OPTIONS)', () => {
  it('allows a write with neither Origin nor Sec-Fetch-Site (curl, supertest, scripts)', () => {
    expect(check({ method: 'POST', host: '127.0.0.1:41234' })).toBe('ok');
  });

  it('rejects a write whose Origin is foreign', () => {
    expect(check({ method: 'POST', host: 'localhost:3000', origin: 'http://evil.example' })).toBe('origin');
    expect(check({ method: 'POST', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3001' })).toBe('origin');
  });

  it('allows a write whose Origin is in ALLOWED_ORIGINS, whatever the scheme of the socket', () => {
    expect(check({ method: 'POST', host: 'localhost:3000', origin: 'https://gm.example:8443', scheme: 'http:' })).toBe('ok');
    expect(check({ method: 'POST', host: 'gm.example:8443', origin: 'https://gm.example:8443', scheme: 'http:' })).toBe('ok');
  });

  it('allows a same-origin write (same scheme as the socket, same host[:port]), default ports normalised', () => {
    const post = (host: string, origin: string, scheme: 'http:' | 'https:' = 'http:') =>
      check({ method: 'POST', host, origin, scheme });
    expect(post('127.0.0.1:3000', 'http://127.0.0.1:3000')).toBe('ok');
    expect(post('localhost:3000', 'http://localhost:3000')).toBe('ok');
    expect(post('localhost:80', 'http://localhost')).toBe('ok');
    expect(post('localhost', 'http://localhost')).toBe('ok');
    expect(post('gm.example', 'http://gm.example')).toBe('ok');
    expect(post('localhost:443', 'https://localhost', 'https:')).toBe('ok');
  });

  it('rejects a same-host Origin whose scheme differs from the socket scheme', () => {
    expect(check({ method: 'POST', host: 'localhost:3000', origin: 'https://localhost:3000', scheme: 'http:' })).toBe('origin');
    expect(check({ method: 'POST', host: 'gm.example', origin: 'https://gm.example', scheme: 'http:' })).toBe('origin');
    expect(check({ method: 'POST', host: 'gm.example', origin: 'http://gm.example', scheme: 'https:' })).toBe('origin');
  });

  it('rejects null, list-valued and malformed Origins; undefined means absent', () => {
    for (const origin of [
      'null', 'http://a.example, http://b.example', 'garbage', '', ['http://localhost:3000'], 'http://localhost:3000/',
    ]) {
      expect(check({ method: 'POST', host: 'localhost:3000', origin })).toBe('origin');
    }
    expect(check({ method: 'POST', host: 'localhost:3000', origin: undefined, secFetchSite: undefined })).toBe('ok');
  });

  it('without Origin, rejects cross-site and same-site Sec-Fetch-Site, case-insensitive', () => {
    for (const secFetchSite of ['cross-site', 'same-site', 'Cross-Site']) {
      expect(check({ method: 'POST', secFetchSite })).toBe('origin');
    }
  });

  it('without Origin, allows same-origin and none; any other value fails closed', () => {
    expect(check({ method: 'POST', secFetchSite: 'same-origin' })).toBe('ok');
    expect(check({ method: 'POST', secFetchSite: 'none' })).toBe('ok');
    for (const secFetchSite of ['weird', 'cross-site, cross-site', '', ['same-origin']]) {
      expect(check({ method: 'POST', secFetchSite })).toBe('origin');
    }
  });

  it('applies to every method outside the safe allowlist, compared upper-cased', () => {
    for (const method of ['PUT', 'PATCH', 'DELETE', 'PROPFIND', 'post', 'TRACE', undefined]) {
      expect(check({ method, path: '/', host: 'localhost:3000', origin: 'http://evil.example' })).toBe('origin');
    }
  });

  it('does not apply the Origin rule to GET, HEAD and OPTIONS outside /api', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) {
      expect(check({
        method, path: '/', host: 'localhost:3000', origin: 'http://evil.example', secFetchSite: 'cross-site',
      })).toBe('ok');
    }
  });
});

describe('checkRequest: Fetch-Metadata rule (every method on /api)', () => {
  it('rejects a cross-site or same-site /api GET unless the Origin is allowlisted', () => {
    const get = (secFetchSite: string, origin?: string) =>
      check({ method: 'GET', path: '/api/chat/x/export-training-data', host: 'localhost:3000', secFetchSite, origin });
    expect(get('cross-site')).toBe('origin');
    expect(get('same-site')).toBe('origin');
    expect(get('cross-site', 'http://evil.example')).toBe('origin');
    expect(get('cross-site', 'https://gm.example:8443')).toBe('ok');
    expect(get('weird')).toBe('origin');
  });

  it('matches /api case-insensitively and only as a path segment', () => {
    const get = (path: string) => check({ method: 'GET', path, secFetchSite: 'cross-site' });
    expect(get('/api')).toBe('origin');
    expect(get('/API/characters')).toBe('origin');
    expect(get('/Api/catalog')).toBe('origin');
    expect(get('/apiary')).toBe('ok');
    expect(get('/')).toBe('ok');
    expect(get('/assets/index.js')).toBe('ok');
    expect(get('/health')).toBe('ok');
  });

  it('leaves same-origin, none and header-less /api GETs alone', () => {
    for (const secFetchSite of ['same-origin', 'none', undefined]) {
      expect(check({ method: 'GET', path: '/api/characters', host: 'localhost:3000', secFetchSite })).toBe('ok');
    }
  });
});

describe('createRejectLog (throttled, injected clock)', () => {
  it('logs at most one line per reason per 60 s and reports the suppressed count on the next line', () => {
    let t = 0;
    const warn = vi.fn();
    const log = createRejectLog({ now: () => t, warn });
    log('host'); log('host'); log('host');
    expect(warn).toHaveBeenCalledTimes(1);
    log('origin');
    expect(warn).toHaveBeenCalledTimes(2);
    t = 59_999;
    log('host');
    expect(warn).toHaveBeenCalledTimes(2);
    t = 60_000;
    log('host');
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls[2][0]).toContain('suppressed=3');
  });

  it('uses a fixed hint per reason', () => {
    const warn = vi.fn();
    const log = createRejectLog({ now: () => 0, warn });
    log('host');
    log('origin');
    expect(warn.mock.calls[0][0]).toContain('add the hostname to ALLOWED_HOSTS or ALLOWED_ORIGINS');
    expect(warn.mock.calls[1][0]).toContain('add the page origin to ALLOWED_ORIGINS');
  });
});

describe('createRequestOriginGuard (middleware wrapper, fake req/res)', () => {
  const guard = (log: (r: 'host' | 'origin') => void) =>
    createRequestOriginGuard({ allowedOrigins: ORIGINS, allowedHosts: HOSTS, log });
  const run = (req: Record<string, unknown>, log: (r: 'host' | 'origin') => void = vi.fn()) => {
    const res = { status: vi.fn(), json: vi.fn() };
    res.status.mockReturnValue(res);
    res.json.mockReturnValue(res);
    const next = vi.fn();
    guard(log)(req as unknown as Request, res as unknown as Response, next as unknown as NextFunction);
    return { res, next };
  };

  it('Host rejection answers 403 { error: "Host not allowed" } and does not call next', () => {
    const { res, next } = run({ method: 'GET', path: '/', headers: { host: 'evil.example:3000' }, socket: {} });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'Host not allowed' });
    expect(next).not.toHaveBeenCalled();
  });

  it('Origin rejection answers 403 { error: "Cross-origin request rejected" } and does not call next', () => {
    const { res, next } = run({
      method: 'POST', path: '/api/x', headers: { host: 'localhost:3000', origin: 'http://evil.example' }, socket: {},
    });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'Cross-origin request rejected' });
    expect(next).not.toHaveBeenCalled();
  });

  it('an accepted request calls next exactly once and writes no response', () => {
    const { res, next } = run({
      method: 'POST', path: '/api/x', headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }, socket: {},
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it('fails closed: a throw while reading the request answers 403 (origin text) and a throwing logger does not turn it into a 500', () => {
    const throwing = { method: 'GET', path: '/', socket: {}, get headers(): never { throw new Error('boom'); } };
    const { res, next } = run(throwing, () => { throw new Error('log failure'); });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'Cross-origin request rejected' });
    expect(next).not.toHaveBeenCalled();
  });

  it('takes the scheme from req.socket.encrypted and ignores X-Forwarded-Proto / X-Forwarded-Host', () => {
    const tls = run({
      method: 'POST', path: '/api/x', headers: { host: 'localhost:3000', origin: 'https://localhost:3000' },
      socket: { encrypted: true },
    });
    expect(tls.next).toHaveBeenCalledTimes(1);
    expect(tls.res.status).not.toHaveBeenCalled();

    const xfp = run({
      method: 'POST', path: '/api/x',
      headers: { host: 'localhost:3000', origin: 'https://localhost:3000', 'x-forwarded-proto': 'https' }, socket: {},
    });
    expect(xfp.next).not.toHaveBeenCalled();
    expect(xfp.res.status).toHaveBeenCalledWith(403);
    expect(xfp.res.json).toHaveBeenCalledWith({ error: 'Cross-origin request rejected' });

    const xfh = run({
      method: 'GET', path: '/', headers: { host: 'evil.example:3000', 'x-forwarded-host': 'localhost:3000' }, socket: {},
    });
    expect(xfh.next).not.toHaveBeenCalled();
    expect(xfh.res.status).toHaveBeenCalledWith(403);
    expect(xfh.res.json).toHaveBeenCalledWith({ error: 'Host not allowed' });
  });

  it('never echoes header values in the response or the log line', () => {
    const marker = 'zq7marker';
    const warn = vi.fn();
    const { res, next } = run(
      {
        method: 'POST', path: '/api/x',
        headers: { host: `evil-${marker}.example`, origin: `http://${marker}.example`, 'sec-fetch-site': marker },
        socket: {},
      },
      createRejectLog({ warn }),
    );
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(JSON.stringify(res.json.mock.calls)).not.toContain(marker);
    expect(warn).toHaveBeenCalledTimes(1);
    for (const [line] of warn.mock.calls) expect(String(line)).not.toContain(marker);
  });
});
