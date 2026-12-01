import { redirect } from 'next/navigation';

// The root route is intentionally a redirect and has no renderable page segment.
export const instant = false;

/** Send the site root to the authenticated workspace home screen. */
export default function RootPage(): never {
  redirect('/workspace');
}
