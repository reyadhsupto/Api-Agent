import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

const ACCESS_COOKIE = 'aa_access';
const REFRESH_COOKIE = 'aa_refresh';
const backend = process.env.BACKEND_URL || 'http://localhost:8000';
const secure = process.env.NODE_ENV === 'production';

interface TokenPair {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  username: string;
}

/** Set the access and rotated refresh credentials as HTTP-only cookies. */
export function setAuthCookies(response: NextResponse, pair: TokenPair): void {
  response.cookies.set(ACCESS_COOKIE, pair.access_token, {
    httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: pair.expires_in,
  });
  response.cookies.set(REFRESH_COOKIE, pair.refresh_token, {
    httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 30 * 24 * 60 * 60,
  });
}

/** Clear both browser credentials. */
export function clearAuthCookies(response: NextResponse): void {
  response.cookies.set(ACCESS_COOKIE, '', { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 0 });
  response.cookies.set(REFRESH_COOKIE, '', { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 0 });
}

/** Ask FastAPI to rotate the browser's refresh token. */
export async function rotateSession(): Promise<TokenPair | null> {
  const jar = await cookies();
  const refresh = jar.get(REFRESH_COOKIE)?.value;
  if (!refresh) return null;
  const response = await fetch(backend + '/api/v1/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: refresh }),
    cache: 'no-store',
  });
  if (response.status >= 500) {
    throw new Error('Authentication service is temporarily unavailable.');
  }
  if (!response.ok) return null;
  return await response.json() as TokenPair;
}

/** Forward one same-origin browser call to FastAPI and refresh once on expiry. */
export async function proxyApiRequest(request: Request): Promise<Response> {
  const jar = await cookies();
  let access = jar.get(ACCESS_COOKIE)?.value || '';
  const url = new URL(request.url);
  const target = backend + url.pathname + url.search;
  const body = request.method === 'GET' || request.method === 'HEAD'
    ? undefined
    : await request.arrayBuffer();

  const forward = (token: string) => fetch(target, {
    method: request.method,
    headers: {
      ...(request.headers.get('content-type') ? { 'Content-Type': request.headers.get('content-type') as string } : {}),
      ...(request.headers.get('accept') ? { Accept: request.headers.get('accept') as string } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body,
    cache: 'no-store',
  });

  let upstream: Response;
  try {
    upstream = await forward(access);
  } catch {
    return NextResponse.json({ detail: 'The API service is temporarily unavailable.' }, { status: 503 });
  }
  let rotated: TokenPair | null = null;
  if (upstream.status === 401) {
    try {
      rotated = await rotateSession();
    } catch {
      return NextResponse.json({ detail: 'The session could not be refreshed because the API service is unavailable.' }, { status: 503 });
    }
    if (rotated) {
      access = rotated.access_token;
      try {
        upstream = await forward(access);
      } catch {
        return NextResponse.json({ detail: 'The API service is temporarily unavailable.' }, { status: 503 });
      }
    }
  }

  const headers = new Headers();
  // content-security-policy carries the sandbox for admin-written static pages;
  // retry-after tells the browser how long a 429 lasts.
  ['content-type', 'content-disposition', 'cache-control', 'content-security-policy', 'retry-after'].forEach((name) => {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  });
  const response = new NextResponse(upstream.body, { status: upstream.status, headers });
  // A failed refresh or a second 401 means the browser session is no longer
  // usable. Expire both cookies so subsequent requests can cleanly sign in.
  if (upstream.status === 401) {
    clearAuthCookies(response);
  } else if (rotated) {
    setAuthCookies(response, rotated);
  }
  return response;
}

/** Convert a backend token response to the safe browser identity payload. */
export function authResponse(pair: TokenPair): NextResponse {
  const response = NextResponse.json({ username: pair.username });
  setAuthCookies(response, pair);
  return response;
}
