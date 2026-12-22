import { redirect } from 'next/navigation';

/** Release Mail is now part of Release Sign-off; keep old bookmarks working. */
export default function LegacyReleaseMailRoute(): never {
  redirect('/workspace/release-signoff');
}
