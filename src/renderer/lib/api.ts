export class ApiError extends Error {
  public data: Record<string, unknown>;

  constructor(public status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.data = data;
  }
}

const BASE_URL = import.meta.env.VITE_API_URL || '';

// Validate VITE_API_URL at startup if set
if (BASE_URL && !/^https?:\/\//.test(BASE_URL)) {
  console.error(
    `[api] Invalid VITE_API_URL: "${BASE_URL}". Must start with http:// or https://. Falling back to same-origin.`
  );
}

export const resolvedBaseUrl = BASE_URL && /^https?:\/\//.test(BASE_URL) ? BASE_URL : '';

// SEC: When ADMIN_TOKEN is configured server-side (network-exposed deployments),
// the frontend must send a matching Bearer token. Set VITE_ADMIN_TOKEN in the
// environment to enable this. In local single-player deployments (no ADMIN_TOKEN),
// this is unused.
// SEC WARNING: VITE_ADMIN_TOKEN is baked into the compiled JS bundle at build time (Vite static
// replacement). Anyone who can load the SPA can extract this token from browser DevTools.
// This is acceptable for localhost single-player deployments. DO NOT use if the app is exposed
// to a network where untrusted parties can reach the frontend. See .env.example for details.
const ADMIN_TOKEN = import.meta.env.VITE_ADMIN_TOKEN || '';

/** Returns auth headers for requests that bypass apiClient (e.g. multipart FormData uploads). */
export function getAuthHeaders(): Record<string, string> {
  if (!ADMIN_TOKEN) return {};
  return { Authorization: `Bearer ${ADMIN_TOKEN}` };
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (ADMIN_TOKEN) headers['Authorization'] = `Bearer ${ADMIN_TOKEN}`;
  const res = await fetch(`${resolvedBaseUrl}${path}`, {
    method,
    credentials: 'same-origin',
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    // SECURITY CONTRACT: Only allowlisted fields are forwarded to ApiError.data.
    // Backend error responses MUST NOT include internal details (stack traces,
    // file paths, SQL queries). The server error handler (server.ts:241-300)
    // enforces this via message whitelist and generic 500 fallback.
    // When adding new fields here, verify the backend only sends safe data.
    const { characterName, validation_errors } = err;
    throw new ApiError(res.status, err.error || res.statusText, {
      ...(characterName !== undefined && { characterName }),
      // validation_errors: string[] from approve-reextracted-item AJV failures — safe to expose
      ...(Array.isArray(validation_errors) && { validation_errors }),
    });
  }
  if (res.status === 204) {
    return undefined as unknown as T;
  }
  return res.json();
}

export const apiClient = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  delete: (path: string) => request<void>('DELETE', path),
};
