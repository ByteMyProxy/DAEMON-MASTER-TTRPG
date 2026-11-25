import { isIPv6 } from 'node:net';
import type { Request, Response, NextFunction, RequestHandler } from 'express';

// #319: Host allowlist (DNS rebinding), Fetch-Metadata on /api and Origin check on every non-safe method.
// Reads only the raw Host / Origin / Sec-Fetch-Site headers and the socket's TLS flag: `trust proxy` may be on
// (`TRUST_PROXY_HOPS`, server.ts), so the forwarded-header based Express accessors can be set by a client and are
// never used here.
// Input classes: undefined = absent; any other non-string, '' or unparsable value = malformed (fail closed).

const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:3000'];
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '::1'] as const;
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'] as const;
const HOST_REJECTED = 'Host not allowed';
const ORIGIN_REJECTED = 'Cross-origin request rejected';
type RejectReason = 'host' | 'origin';

const SAFE_METHOD_SET: ReadonlySet<string> = new Set(SAFE_METHODS);
const HOST_RE = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9._-]+))(?::(\d{1,5}))?$/i;
const MAX_HOSTNAME_LENGTH = 253;

function splitList(raw: string): string[] {
  return raw.split(',').map(s => s.trim()).filter(s => s !== '');
}

/** ALLOWED_ORIGINS -> normalised `scheme://host[:port]` list (shared by cors() and the guard) + dropped-entry count. */
export function parseAllowedOrigins(raw: string | undefined): { origins: string[]; dropped: number } {
  if (raw === undefined) return { origins: [...DEFAULT_ALLOWED_ORIGINS], dropped: 0 };
  const origins: string[] = [];
  let dropped = 0;
  for (const entry of splitList(raw)) {
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      dropped++;
      continue;
    }
    const ok = (url.protocol === 'http:' || url.protocol === 'https:')
      && url.username === '' && url.password === ''
      && url.pathname === '/'
      && !entry.includes('?') && !entry.includes('#')
      && !url.hostname.includes('*');
    if (!ok) {
      dropped++;
      continue;
    }
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return { origins, dropped };
}

/** Strict raw Host parse: hostname lower-cased, IPv6 brackets stripped, port '' when absent; null when malformed. */
export function parseHostHeader(raw: unknown): { hostname: string; port: string } | null {
  if (typeof raw !== 'string') return null;
  const m = HOST_RE.exec(raw);
  if (!m) return null;
  const hostname = (m[1] ?? m[2]).toLowerCase();
  const port = m[3] ?? '';
  if (hostname.length > MAX_HOSTNAME_LENGTH) return null;
  if (port !== '' && Number(port) > 65535) return null;
  return { hostname, port };
}

/**
 * ALLOWED_HOSTS -> hostnames (lower-case, no port/brackets, one trailing dot stripped); malformed entries are dropped.
 * Unlike the request Host, an entry may be an unbracketed IPv6 literal (`fd00::5`, no port).
 */
export function parseAllowedHosts(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const hosts: string[] = [];
  for (const entry of splitList(raw)) {
    const parsed = parseHostHeader(isIPv6(entry) ? `[${entry}]` : entry);
    const hostname = parsed?.hostname.replace(/\.$/, '');
    if (hostname) hosts.push(hostname);
  }
  return hosts;
}

export function buildHostAllowlist(origins: readonly string[], hosts: readonly string[]): ReadonlySet<string> {
  const set = new Set<string>(LOOPBACK_HOSTS);
  for (const origin of origins) {
    try {
      set.add(new URL(origin).hostname.replace(/^\[(.*)\]$/, '$1'));
    } catch {
      // parseAllowedOrigins output always parses; anything else is ignored
    }
  }
  for (const host of hosts) set.add(host);
  return set;
}

function isSameOrigin(origin: string, host: string, scheme: 'http:' | 'https:'): boolean {
  try {
    const o = new URL(origin);
    if (o.origin !== origin || (o.protocol !== 'http:' && o.protocol !== 'https:')) return false;
    return o.protocol === scheme && new URL(`${o.protocol}//${host}`).host === o.host;
  } catch {
    return false;
  }
}

export function checkRequest(
  req: { method: unknown; path: string; host: unknown; origin: unknown; secFetchSite: unknown; scheme: 'http:' | 'https:' },
  config: { origins: ReadonlySet<string>; hosts: ReadonlySet<string> },
): 'ok' | RejectReason {
  // 1. Host (every request)
  const host = parseHostHeader(req.host);
  if (!host || !config.hosts.has(host.hostname)) return 'host';

  const originAllowlisted = typeof req.origin === 'string' && config.origins.has(req.origin);
  const sfs = req.secFetchSite;
  const sfsTrusted = sfs === undefined
    || (typeof sfs === 'string' && (sfs.toLowerCase() === 'same-origin' || sfs.toLowerCase() === 'none'));

  // 2. Fetch-Metadata (every method, /api paths, case-insensitive)
  const p = typeof req.path === 'string' ? req.path.toLowerCase() : '/api';
  if ((p === '/api' || p.startsWith('/api/')) && !sfsTrusted && !originAllowlisted) return 'origin';

  // 3. Origin (every method outside GET/HEAD/OPTIONS)
  if (typeof req.method === 'string' && SAFE_METHOD_SET.has(req.method.toUpperCase())) return 'ok';
  if (req.origin === undefined) return sfsTrusted ? 'ok' : 'origin';
  if (originAllowlisted) return 'ok';
  if (typeof req.origin !== 'string') return 'origin';
  return isSameOrigin(req.origin, req.host as string, req.scheme) ? 'ok' : 'origin';
}

const REJECT_HINTS: Record<RejectReason, string> = {
  host: '[origin-guard] rejected: Host not allowed; add the hostname to ALLOWED_HOSTS or ALLOWED_ORIGINS',
  origin: '[origin-guard] rejected: cross-origin request; add the page origin to ALLOWED_ORIGINS',
};

/** At most one fixed-text line per reason per window, with the count of rejections suppressed since the last line. */
export function createRejectLog(
  opts: { now?: () => number; warn?: (line: string) => void; windowMs?: number } = {},
): (r: RejectReason) => void {
  const now = opts.now ?? Date.now;
  const warn = opts.warn ?? ((line: string) => console.warn(line));
  const windowMs = opts.windowMs ?? 60_000;
  const state = new Map<RejectReason, { last: number; suppressed: number }>();
  return (reason: RejectReason) => {
    const t = now();
    const s = state.get(reason);
    if (s && t - s.last < windowMs) {
      s.suppressed++;
      return;
    }
    warn(`${REJECT_HINTS[reason]} (suppressed=${s ? s.suppressed : 0})`);
    state.set(reason, { last: t, suppressed: 0 });
  };
}

export interface OriginGuardConfig {
  allowedOrigins: readonly string[];
  allowedHosts: readonly string[];
  log?: (r: RejectReason) => void;
}

export function createRequestOriginGuard(config: OriginGuardConfig): RequestHandler {
  const origins: ReadonlySet<string> = new Set(config.allowedOrigins);
  const hosts = buildHostAllowlist(config.allowedOrigins, config.allowedHosts);
  const log = config.log ?? createRejectLog();
  return (req: Request, res: Response, next: NextFunction) => {
    let result: 'ok' | RejectReason;
    try {
      const encrypted = (req.socket as { encrypted?: unknown } | undefined)?.encrypted === true;
      result = checkRequest({
        method: req.method,
        path: req.path,
        host: req.headers.host,
        origin: req.headers.origin,
        secFetchSite: req.headers['sec-fetch-site'],
        scheme: encrypted ? 'https:' : 'http:',
      }, { origins, hosts });
    } catch {
      result = 'origin'; // fail closed
    }
    if (result === 'ok') {
      next();
      return;
    }
    try {
      log(result);
    } catch {
      // logging must never turn a 403 into a 500
    }
    res.status(403).json({ error: result === 'host' ? HOST_REJECTED : ORIGIN_REJECTED });
  };
}
