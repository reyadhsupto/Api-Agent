import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

import { clearAuthCookies, rotateSession, setAuthCookies } from '@/lib/server-auth';
import { clearLegacyStreamlitCookies } from '../legacy-cookies';

/** Verify the active session, rotating credentials once when required. */
export async function GET(): Promise<Response> {
  const backend = process.env.BACKEND_URL || 'http://localhost:8000';
  const jar = await cookies();
  let access = jar.get('aa_access')?.value || '';
  let response: Response;
  try {
    response = await fetch(backend + '/api/v1/auth/me', {
      headers: { Authorization: 'Bearer ' + access }, cache: 'no-store',
    });
  } catch {
    return NextResponse.json({ authenticated: false, detail: 'Authentication service is unreachable.' }, { status: 503 });
  }
  let pair = null;
  if (response.status === 401) {
    try {
      pair = await rotateSession();
    } catch {
      return NextResponse.json({ authenticated: false, detail: 'Could not refresh the session because the backend is unavailable.' }, { status: 503 });
    }
    if (pair) {
      access = pair.access_token;
      try {
        response = await fetch(backend + '/api/v1/auth/me', {
          headers: { Authorization: 'Bearer ' + access }, cache: 'no-store',
        });
      } catch {
        return NextResponse.json({ authenticated: false, detail: 'Authentication service is unreachable.' }, { status: 503 });
      }
    }
  }
  if (!response.ok) {
    if (response.status >= 500) {
      return NextResponse.json({ authenticated: false, detail: 'Authentication service returned an error.' }, { status: 503 });
    }
    const failed = NextResponse.json({ authenticated: false }, { status: 401 });
    clearAuthCookies(failed);
    clearLegacyStreamlitCookies(failed, jar.getAll().map((cookie) => cookie.name));
    return failed;
  }
  let identity: Record<string, unknown>;
  try {
    identity = await response.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ authenticated: false, detail: 'Authentication service returned an invalid response.' }, { status: 503 });
  }
  const success = NextResponse.json({ authenticated: true, ...identity });
  if (pair) setAuthCookies(success, pair);
  clearLegacyStreamlitCookies(success, jar.getAll().map((cookie) => cookie.name));
  return success;
}
