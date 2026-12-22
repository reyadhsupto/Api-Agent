'use client';

import { useEffect } from 'react';
import Link from 'next/link';

import { Button } from '@/components/ui/primitives';

/**
 * Show a themed fallback when a page throws while rendering.
 *
 * Server errors arrive with a generic message and a digest; the digest is shown
 * so it can be matched to the server log. Client errors may not be Error
 * instances, so the value is narrowed before reading it.
 *
 * @param props - The thrown value and a retry callback that re-fetches and
 * re-renders the failed segment.
 * @returns Error page element.
 */
export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  const digest = error instanceof globalThis.Error && 'digest' in error ? String((error as { digest?: unknown }).digest || '') : '';

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas p-5">
      <div className="aa-scene mx-auto flex min-h-[55vh] w-full max-w-2xl flex-col items-center justify-center rounded-lg border border-line px-6 text-center">
        <p className="font-mono text-body-sm font-semibold text-text-mute">Error</p>
        <h1 className="mt-2 text-xl font-bold tracking-tight text-text">This page stopped working</h1>
        <p className="mt-2 max-w-md text-body leading-relaxed text-text-dim">
          Something went wrong while loading it. Try again; if it keeps happening, send the reference below to your administrator.
        </p>
        {digest ? <p className="mt-3 font-mono text-caption text-text-mute">Reference: {digest}</p> : null}
        <div className="mt-5 flex gap-2">
          <Button tone="primary" onClick={() => retry()}>Try again</Button>
          <Link href="/workspace" className="inline-flex h-9 items-center rounded-md border border-line-strong bg-panel-alt px-3.5 text-body-sm font-semibold text-text transition-colors hover:border-line-accent hover:bg-hover">
            Go to workspace
          </Link>
        </div>
      </div>
    </main>
  );
}
