import React from 'react';

import { cx } from '@/components/ui/primitives';
import { outcomeTone } from '@/lib/testcases';

/** Counts of latest outcomes for a set of cases. */
export interface OutcomeCounts {
  total: number;
  passed: number;
  failed: number;
  attention: number;
  notRun: number;
}

/**
 * Count the latest outcomes of a set of cases.
 *
 * Errors, blocked and waiting cases count as needing attention; cases with no
 * recorded result count as not run.
 *
 * @param caseIds - Cases to count.
 * @param statuses - Latest status per case ID.
 * @returns Outcome counts.
 */
export function countOutcomes(caseIds: string[], statuses: Record<string, string>): OutcomeCounts {
  const counts: OutcomeCounts = { total: caseIds.length, passed: 0, failed: 0, attention: 0, notRun: 0 };
  for (const id of caseIds) {
    const status = statuses[id];
    if (!status) { counts.notRun += 1; continue; }
    const tone = outcomeTone(status);
    if (tone === 'ok') counts.passed += 1;
    else if (tone === 'bad') counts.failed += 1;
    else if (tone === 'warn') counts.attention += 1;
    else counts.notRun += 1;
  }
  return counts;
}

const SEGMENTS: Array<{ key: keyof Omit<OutcomeCounts, 'total'>; label: string; fill: string }> = [
  { key: 'passed', label: 'passed', fill: 'bg-ok' },
  { key: 'failed', label: 'failed', fill: 'bg-bad' },
  { key: 'attention', label: 'error or blocked', fill: 'bg-warn' },
  { key: 'notRun', label: 'not run', fill: 'bg-line-strong' },
];

/**
 * Render a stacked bar and a one-line legend of the latest outcomes.
 *
 * @param props - Outcome counts and optional classes.
 * @returns Outcome summary element.
 */
export default function OutcomeSummary({ counts, className }: { counts: OutcomeCounts; className?: string }) {
  const total = Math.max(counts.total, 1);
  const parts = SEGMENTS.filter((segment) => counts[segment.key]);
  const text = counts.total ? parts.map((segment) => `${counts[segment.key]} ${segment.label}`).join(' · ') : 'No cases yet';
  const passRate = counts.total ? Math.round((counts.passed / counts.total) * 100) : 0;
  return (
    <div className={cx('flex min-w-0 items-center gap-3', className)}>
      <div className="flex h-2 w-40 shrink-0 overflow-hidden rounded-pill bg-panel-alt" role="img" aria-label={'Latest results: ' + text}>
        {parts.map((segment) => (
          <span key={segment.key} className={cx('h-full', segment.fill)} style={{ width: `${(counts[segment.key] / total) * 100}%` }} />
        ))}
      </div>
      <span className="min-w-0 truncate text-caption text-text-dim">
        {counts.total ? <span className="font-semibold text-text">{passRate}% passed</span> : null}
        {counts.total ? ' · ' : ''}
        {text}
      </span>
    </div>
  );
}
