// Same-origin API client. Next.js Route Handlers forward calls with the
// server-held HttpOnly JWT session, so browser code never handles bearer tokens.

import { isSigningOut } from '@/lib/session';

/** Timeout for ordinary metadata calls. */
export const REQUEST_TIMEOUT_MS = 60000;
/** Timeout for routes that may wait on a language-model provider. */
export const LLM_TIMEOUT_MS = 1200000;

let isRedirectingToLogin = false;

/** Redirect once when the server-side session has expired. */
function redirectToLogin(context?: string): void {
  // A deliberate sign-out is already on its way to the login page.
  if (typeof window === 'undefined' || isRedirectingToLogin || isSigningOut()) return;
  const message = context
    ? 'Your session expired while ' + context + '. Please sign in again.'
    : 'Your session expired. Please sign in again.';
  try {
    window.sessionStorage.setItem('aa-auth-error', message);
  } catch {
    // Storage can be unavailable in private or restricted browser contexts.
  }
  if (window.location.pathname === '/login') return;
  isRedirectingToLogin = true;
  const next = window.location.pathname + window.location.search;
  window.location.replace('/login?next=' + encodeURIComponent(next));
}

/** HTTP failure carrying the decoded FastAPI detail. */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;

  /**
   * @param status - HTTP status, or 0 for transport and timeout failures.
   * @param message - Readable message safe to render.
   * @param detail - Raw FastAPI detail payload, when one was returned.
   */
  constructor(status: number, message: string, detail: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

/**
 * Read one property from an unknown value without a cast.
 *
 * @param value - Value to inspect.
 * @param field - Property name.
 * @returns The property value, or undefined.
 */
function readField(value: unknown, field: string): unknown {
  if (value && typeof value === 'object') {
    return (value as Record<string, unknown>)[field];
  }
  return undefined;
}

/**
 * Turn a FastAPI error detail into one readable sentence.
 *
 * @param detail - String, validation-error array, or arbitrary object.
 * @returns Message for the UI, or null when the detail is not usable.
 */
export function messageFromDetail(detail: unknown): string | null {
  if (typeof detail === 'string') {
    return detail.trim() || null;
  }
  if (Array.isArray(detail)) {
    const parts = detail.map((item) => {
      const location = readField(item, 'loc');
      const text = readField(item, 'msg');
      const path = Array.isArray(location) ? location.join('.') : '';
      if (path && text) return path + ': ' + text;
      return String(text ?? path ?? '');
    }).filter(Boolean);
    if (parts.length) return parts.join('; ');
  }
  return null;
}

/** Options accepted by every request helper. */
export interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Human-readable operation used when an expired session forces sign-in. */
  authContext?: string;
  /** Let the caller render a local recovery state instead of redirecting on 401. */
  redirectOnUnauthorized?: boolean;
}

/**
 * Send one request and decode its response.
 *
 * @param endpoint - Backend path, for example /api/v1/projects.
 * @param options - Method, body, headers, abort signal, and timeout.
 * @returns Decoded JSON, or null for an empty body.
 * @throws ApiError For timeouts, network faults, and non-2xx responses.
 */
export async function apiRequest<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    headers = {},
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
    authContext,
    redirectOnUnauthorized = true,
  } = options;

  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    controller.abort(new DOMException('The request timed out.', 'TimeoutError'));
  }, timeoutMs);

  const forwardAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) forwardAbort();
    else signal.addEventListener('abort', forwardAbort, { once: true });
  }

  const requestHeaders: Record<string, string> = { ...headers };
  const init: RequestInit = {
    method,
    headers: requestHeaders,
    signal: controller.signal,
    cache: 'no-store',
  };

  if (body !== undefined) {
    if (body instanceof FormData) {
      init.body = body;
    } else {
      requestHeaders['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
  }

  try {
    const response = await fetch(endpoint, init);
    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }

    if (!response.ok) {
      const detail = readField(payload, 'detail');
      const message = messageFromDetail(detail)
        || messageFromDetail(payload)
        || 'Request failed (' + response.status + ')';
      if (response.status === 401 && isSigningOut()) {
        // The page is unloading after sign-out; settling would only surface an error toast.
        return new Promise<T>(() => undefined);
      }
      if (response.status === 401 && redirectOnUnauthorized) redirectToLogin(authContext);
      throw new ApiError(response.status, message, detail ?? payload);
    }

    return payload as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException) {
      throw new ApiError(
        0,
        'The request did not finish within ' + Math.round(timeoutMs / 1000) + 's.',
        error,
      );
    }
    throw new ApiError(0, error instanceof Error ? error.message : 'Network request failed.', error);
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/**
 * Fetch a file response and keep the server-provided name.
 *
 * @param endpoint - Path that streams a file, such as the CSV export.
 * @param fallbackName - Filename used when Content-Disposition is missing.
 * @param body - Optional JSON body; when given the file is requested with POST.
 * @returns The blob and the filename to give the download anchor.
 */
export async function apiDownload(
  endpoint: string,
  fallbackName: string,
  body?: unknown,
): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(endpoint, body === undefined ? { cache: 'no-store' } : {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const text = await response.text();
    if (response.status === 401) redirectToLogin('downloading the requested file');
    let detail: unknown = text;
    try {
      detail = readField(JSON.parse(text), 'detail') ?? text;
    } catch {
      // Plain-text error body.
    }
    throw new ApiError(
      response.status,
      messageFromDetail(detail) || text || 'Download failed (' + response.status + ')',
      detail,
    );
  }
  const disposition = response.headers.get('content-disposition') || '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  return { blob: await response.blob(), filename: match ? match[1] : fallbackName };
}

/** Most pages fetchAllPages follows before it gives up. */
export const MAX_LIST_PAGES = 1000;

/**
 * Load every row of a paged list by following its `next_cursor`.
 *
 * The server answers each page with `{ [key]: T[], next_cursor }`, where
 * `next_cursor` is null on the last page. A repeated cursor, or more than
 * MAX_LIST_PAGES pages, stops with an error so a server bug cannot loop.
 *
 * @param path - List path, with or without its own query string.
 * @param key - Response field that holds the rows, such as `test_cases`.
 * @param pageSize - Rows asked for per page; the server allows up to 5000.
 * @param options - Request options passed to each page request.
 * @returns All rows, in server order.
 */
export async function fetchAllPages<T>(
  path: string,
  key: string,
  pageSize = 1000,
  options: Omit<RequestOptions, 'method' | 'body'> = {},
): Promise<T[]> {
  const base = path + (path.includes('?') ? (/[?&]$/.test(path) ? '' : '&') : '?') + 'limit=' + pageSize;
  const rows: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const endpoint: string = cursor ? base + '&cursor=' + encodeURIComponent(cursor) : base;
    const response: Record<string, unknown> = await apiRequest<Record<string, unknown>>(endpoint, { ...options, method: 'GET' });
    const pageRows = response?.[key];
    if (Array.isArray(pageRows)) rows.push(...(pageRows as T[]));
    const next = typeof response?.next_cursor === 'string' && response.next_cursor ? response.next_cursor : null;
    if (!next) return rows;
    if (seen.has(next)) throw new ApiError(0, 'The server repeated a page cursor while loading ' + key + '.');
    seen.add(next);
    cursor = next;
  }
  throw new ApiError(0, 'Stopped loading ' + key + ' after ' + MAX_LIST_PAGES + ' pages.');
}

/** Convenience wrappers around apiRequest. */
export const api = {
  get: <T>(endpoint: string, options: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiRequest<T>(endpoint, { ...options, method: 'GET' }),

  post: <T>(endpoint: string, body: unknown, options: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiRequest<T>(endpoint, { ...options, method: 'POST', body }),

  put: <T>(endpoint: string, body: unknown, options: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiRequest<T>(endpoint, { ...options, method: 'PUT', body }),

  patch: <T>(endpoint: string, body: unknown, options: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiRequest<T>(endpoint, { ...options, method: 'PATCH', body }),

  delete: <T>(endpoint: string, options: Omit<RequestOptions, 'method' | 'body'> = {}) =>
    apiRequest<T>(endpoint, { ...options, method: 'DELETE' }),
};

