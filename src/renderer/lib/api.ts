export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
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
    throw new ApiError(res.status, err.error || res.statusText);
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
