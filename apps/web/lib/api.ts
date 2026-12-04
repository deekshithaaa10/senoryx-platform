import useSWR from 'swr';

export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number, readonly details?: any) { super(message); }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const form = opts.body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers: { ...(opts.body !== undefined && !form ? { 'content-type': 'application/json' } : {}), ...opts.headers },
      body: opts.body === undefined ? undefined : form ? (opts.body as FormData) : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError('Could not reach the server. Check your connection and try again.', 'NETWORK', 0);
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    const e = data?.error;
    // A signed-out browser goes back to the sign-in page, and returns here afterwards.
    if (res.status === 401 && !/^\/(auth|candidate)/.test(path) && location.pathname !== '/login') location.assign(`/login?next=${encodeURIComponent(location.pathname)}`);
    throw new ApiError(e?.message ?? 'The server is not answering. Try again in a moment.', e?.code ?? 'UNKNOWN', res.status, e?.details);
  }
  return data as T;
}

export const post = <T = any>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });
export const patch = <T = any>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body });
export const put = <T = any>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body });
export const del = (path: string) => api(path, { method: 'DELETE' });
export const sendFile = <T = any>(path: string, file: File) => { const f = new FormData(); f.append('file', file); return api<T>(path, { method: 'POST', body: f }); };

/** Loads data for a page and keeps showing the last result while it refreshes. */
export const useApi = <T = any>(path: string | null, refreshMs = 0) =>
  useSWR<T, ApiError>(path, (p: string) => api<T>(p), { refreshInterval: refreshMs, keepPreviousData: true, shouldRetryOnError: (e) => e.status === 0 || e.status >= 500, errorRetryInterval: 1500, errorRetryCount: 5, revalidateOnFocus: true });
