import { redirect } from 'next/navigation';

/** Preserve old bookmarks while the tool now has its own workspace section. */
export default function LegacyReleaseMailRoute(): never {
  redirect('/workspace/release-signoff');
}
