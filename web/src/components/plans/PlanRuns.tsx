'use client';

import Link from 'next/link';
import React from 'react';

import RunProgressBar from '@/components/runs/RunProgressBar';
import { Badge, Button, EmptyState } from '@/components/ui/primitives';
import { RUN_STATUS_LABEL, type RunRecord } from '@/lib/executionRuns';
import { relativeTime } from '@/lib/format';
import { outcomeTone } from '@/lib/testcases';

/**
 * List the test runs started from a plan, newest first.
 *
 * @param props - Runs of this plan and the Start run handler.
 * @returns Runs tab element.
 */
export default function PlanRuns({
  runs,
  canStart,
  onStartRun,
}: {
  runs: RunRecord[];
  canStart: boolean;
  onStartRun: () => void;
}) {
  if (!runs.length) {
    return (
      <EmptyState
        icon="play"
        title="No runs from this plan yet"
        body="Start a run to execute the plan's cases. Automated cases run in the background; manual ones wait for a tester."
        action={<Button tone="primary" icon="play" disabled={!canStart} onClick={onStartRun}>Start run</Button>}
      />
    );
  }
  return (
    <ul className="overflow-hidden rounded-md border border-line bg-panel">
      {runs.map((run) => (
        <li key={run.id} className="border-b border-line-soft last:border-b-0">
          <Link
            href={'/workspace/runs/' + encodeURIComponent(run.id)}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-3 py-2 hover:bg-hover focus-visible:bg-hover focus-visible:outline-none sm:grid-cols-[minmax(0,1.2fr)_7rem_minmax(8rem,1fr)_6rem]"
          >
            <span className="min-w-0 truncate text-caption font-semibold text-text">{run.name}</span>
            <span className="justify-self-end sm:justify-self-start">
              <Badge tone={outcomeTone(run.status)}>{RUN_STATUS_LABEL[run.status] || run.status}</Badge>
            </span>
            <span className="col-span-2 sm:col-span-1">
              <RunProgressBar summary={run.summary} />
              <span className="mt-0.5 block text-micro text-text-mute">
                {run.summary.executed} of {run.summary.total} executed · {run.summary.passed} passed · {run.summary.failed} failed
              </span>
            </span>
            <span className="hidden text-right text-micro text-text-mute sm:block">{relativeTime(run.created_at)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
