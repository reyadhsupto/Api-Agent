'use client';

import React from 'react';
import { Skeleton, cx } from '@/components/ui/primitives';

type SkeletonLayout = 'dashboard' | 'table' | 'editor' | 'list' | 'workspace';

/**
 * Render a page-shaped loading placeholder while its initial data is fetched.
 *
 * @param layout - Approximate structure of the page being loaded.
 * @returns Accessible shimmer placeholder.
 */
export default function PageLoadingSkeleton({ layout = 'list' }: { layout?: SkeletonLayout }) {
  return (
    <div role="status" aria-label="Loading page content" aria-live="polite" className="space-y-3">
      <span className="sr-only">Loading page content</span>
      {layout === 'dashboard' ? (
        <>
          <div className="grid gap-2 sm:grid-cols-3">{Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-16 rounded-lg" />)}</div>
          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-24 rounded-lg" />)}</div>
        </>
      ) : null}
      {layout === 'table' ? (
        <div className="rounded-lg border border-line bg-panel p-3">
          <div className="mb-3 flex items-center gap-2"><Skeleton className="h-8 w-36" /><Skeleton className="ml-auto h-8 w-24" /></div>
          <div className="space-y-2">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-10 rounded-md" />)}</div>
        </div>
      ) : null}
      {layout === 'editor' ? (
        <div className="grid gap-3 xl:grid-cols-2">
          {Array.from({ length: 2 }, (_, panel) => (
            <div key={panel} className="rounded-lg border border-line bg-panel p-4">
              <Skeleton className="h-4 w-36" />
              <div className="mt-4 space-y-3">{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className={cx('rounded-md', index % 2 ? 'h-10' : 'h-16')} />)}</div>
            </div>
          ))}
        </div>
      ) : null}
      {layout === 'list' ? (
        <div className="space-y-2">{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-16 rounded-lg" />)}</div>
      ) : null}
      {layout === 'workspace' ? (
        <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_21rem]">
          <div className="space-y-3"><Skeleton className="h-12 rounded-lg" /><Skeleton className="h-64 rounded-lg" /><Skeleton className="h-48 rounded-lg" /></div>
          <div className="space-y-3"><Skeleton className="h-48 rounded-lg" /><Skeleton className="h-64 rounded-lg" /></div>
        </div>
      ) : null}
    </div>
  );
}
