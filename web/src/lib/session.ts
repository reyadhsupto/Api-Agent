// Browser-side session ending. A deliberate sign-out must not look like an
// expired session: requests still in flight when the cookies are cleared come
// back 401, and without this flag the API client would store "Your session
// expired" for the login page.

let signingOut = false;

/** Whether the user is signing out on purpose, so 401 responses are expected. */
export function isSigningOut(): boolean {
  return signingOut;
}

/**
 * End the session and open the login page.
 *
 * The page is reloaded rather than navigated client-side, so polling and
 * pending requests stop with it instead of reporting errors on the way out.
 *
 * @param notice - Optional message shown on the login page, such as after a password change.
 */
export async function signOut(notice?: string): Promise<void> {
  signingOut = true;
  try {
    window.sessionStorage.removeItem('aa-auth-error');
    if (notice) window.sessionStorage.setItem('aa-auth-notice', notice);
  } catch {
    // Storage can be unavailable in private browser contexts; sign-out still proceeds.
  }
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
  window.location.replace('/login');
}
