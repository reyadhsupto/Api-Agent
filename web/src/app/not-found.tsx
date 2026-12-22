import { NotFoundState } from '@/components/ui/primitives';

/**
 * Show the themed not-found page for any URL the app does not handle.
 *
 * Renders inside the root layout, so the stored theme and its backdrop apply.
 *
 * @returns Not-found page element.
 */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas p-5">
      <NotFoundState body="There is nothing at this address. Check the link, or go back to your workspace." />
    </main>
  );
}
