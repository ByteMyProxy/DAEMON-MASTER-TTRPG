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

const resolvedBaseUrl = BASE_URL && /^https?:\/\//.test(BASE_URL) ? BASE_URL : '';

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${resolvedBaseUrl}${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    // SECURITY CONTRACT: Only allowlisted fields are forwarded to ApiError.data.
    // Backend error responses MUST NOT include internal details (stack traces,
    // file paths, SQL queries). The server error handler (server.ts:241-300)
    // enforces this via message whitelist and generic 500 fallback.
    // When adding new fields here, verify the backend only sends safe data.
    const { characterName } = err;
    throw new ApiError(res.status, err.error || res.statusText, {
      ...(characterName !== undefined && { characterName }),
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
  delete: (path: string) => request<void>('DELETE', path),
};
