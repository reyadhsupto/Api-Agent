import React from 'react';

import { cx } from '@/components/ui/primitives';
import { STATUS_FILL, runSegments, type RunSummary } from '@/lib/executionRuns';

/**
 * Segmented bar of case statuses: passed, failed, blocked, skipped, then not executed.
 *
 * @param props.summary - Run metrics from the backend.
 * @param props.legend - Show counts under the bar.
 * @param props.className - Extra classes for the wrapper.
 * @returns The bar, with an accessible text equivalent.
 */
export default function RunProgressBar({ summary, legend = false, className }: { summary: RunSummary; legend?: boolean; className?: string }) {
  const segments = runSegments(summary);
  const total = Math.max(summary.total, 1);
  const text = segments.filter((item) => item.count).map((item) => `${item.count} ${item.label.toLowerCase()}`).join(', ') || 'No cases';
  return (
    <div className={className}>
      <div className="flex h-2 overflow-hidden rounded-pill bg-panel-alt" role="img" aria-label={text}>
        {segments.map((item) => item.count ? (
          <span key={item.status} className={cx('h-full', STATUS_FILL[item.status], item.status === 'not_executed' && 'opacity-40')} style={{ width: `${(item.count / total) * 100}%` }} />
        ) : null)}
      </div>
      {legend ? (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-micro text-text-dim">
          {segments.map((item) => (
            <li key={item.status} className="inline-flex items-center gap-1.5">
              <span className={cx('h-2 w-2 rounded-pill', STATUS_FILL[item.status], item.status === 'not_executed' && 'opacity-40')} />
              {item.label} <span className="font-semibold text-text">{item.count}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
