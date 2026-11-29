import { NextResponse } from 'next/server';

const secure = process.env.NODE_ENV === 'production';

/** Expire old Streamlit-prefixed cookies without touching current app credentials. */
export function clearLegacyStreamlitCookies(response: NextResponse, cookieNames: string[]): void {
  for (const name of cookieNames) {
    if (!/^_?streamlit(?:[_-]|$)/i.test(name)) continue;
    response.cookies.set(name, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: 0,
    });
  }
}
