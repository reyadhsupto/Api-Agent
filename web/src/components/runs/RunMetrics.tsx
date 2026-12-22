import React from 'react';

import { cx } from '@/components/ui/primitives';
import { formatRate, type RunSummary } from '@/lib/executionRuns';

/**
 * The run's headline numbers as one plain definition list.
 *
 * Executed is passed plus failed. Pass and fail rates are shares of executed
 * cases; the execution rate is a share of all cases in the run.
 *
 * @param props.summary - Run metrics from the backend.
 * @returns Metrics strip.
 */
export default function RunMetrics({ summary }: { summary: RunSummary }) {
  const items: Array<{ label: string; value: string; note?: string; tone?: string }> = [
    { label: 'Executed', value: `${summary.executed}/${summary.total}`, note: formatRate(summary.execution_rate) },
    { label: 'Passed', value: String(summary.passed), note: formatRate(summary.pass_rate), tone: summary.passed ? 'text-ok' : undefined },
    { label: 'Failed', value: String(summary.failed), note: formatRate(summary.fail_rate), tone: summary.failed ? 'text-bad' : undefined },
    { label: 'Blocked', value: String(summary.blocked), tone: summary.blocked ? 'text-warn' : undefined },
    { label: 'Skipped', value: String(summary.skipped) },
    { label: 'Not executed', value: String(summary.not_executed), note: summary.pending ? `${summary.pending} pending` : undefined },
    { label: 'Bugs recorded', value: String(summary.bugs_recorded) },
    { label: 'Open bugs', value: String(summary.open_bugs), tone: summary.open_bugs ? 'text-bad' : undefined },
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4 xl:grid-cols-8">
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="text-micro font-semibold uppercase tracking-label text-text-mute">{item.label}</dt>
          <dd className="mt-0.5 flex items-baseline gap-1.5">
            <span className={cx('text-title font-bold tabular-nums text-text', item.tone)}>{item.value}</span>
            {item.note ? <span className="text-caption text-text-mute">{item.note}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
