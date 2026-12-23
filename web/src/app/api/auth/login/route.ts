import { NextResponse } from 'next/server';

import { authResponse } from '@/lib/server-auth';

/** Authenticate through FastAPI and store credentials in HTTP-only cookies. */
export async function POST(request: Request): Promise<Response> {
  const backend = process.env.BACKEND_URL || 'http://localhost:8000';
  // The backend throttles failed sign-ins per account and per client address.
  // Next.js fills x-forwarded-for with the socket address when the client sent none.
  const forwardedFor = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  const response = await fetch(backend + '/api/v1/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {}),
    },
    body: await request.text(),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Pass Retry-After through so the page can say how long a lockout lasts.
    const retryAfter = response.headers.get('retry-after');
    return NextResponse.json(data, { status: response.status, headers: retryAfter ? { 'Retry-After': retryAfter } : undefined });
  }
  return authResponse(data);
}
