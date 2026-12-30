'use client';

import React, { useCallback, useEffect, useState } from 'react';

import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Badge, Button, cx, type BadgeTone } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { formatLatency, formatTimestamp } from '@/lib/format';
import type { CollectionRunConfig, CollectionRunRecord, CollectionRunStatus } from '@/types/api';

import { describeError } from '../execution';
import RunResults, { RunSummaryBar } from './RunResults';

const STATUS: Record<CollectionRunStatus, { label: string; tone: BadgeTone }> = {
  completed: { label: 'Completed', tone: 'ok' },
  stopped: { label: 'Stopped', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
};

/** The run history list of a project, and one opened run. */
export default function RunHistory({
  projectId,
  version,
  onRunAgain,
  onOpenRequest,
}: {
  projectId: string;
  /** Changes when a new run was saved, to reload the list. */
  version: number;
  onRunAgain: (config: CollectionRunConfig) => void;
  onOpenRequest: (requestId: string) => void;
}) {
  const [runs, setRuns] = useState<CollectionRunRecord[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openRun, setOpenRun] = useState<CollectionRunRecord | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<CollectionRunRecord | null>(null);

  /** Load the first page, or the page after `after`. */
  const load = useCallback(async (after: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ limit: '30', ...(after ? { cursor: after } : {}) });
      const page = await api.get<{ runs: CollectionRunRecord[]; next_cursor: string | null }>(
        `/api/v1/projects/${projectId}/collection-runs?${query.toString()}`,
      );
      setRuns((current) => (after ? [...current, ...page.runs] : page.runs));
      setCursor(page.next_cursor);
    } catch (reason) {
      setError('Could not load the run history: ' + describeError(reason));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load(null);
  }, [load, version]);

  /** Open one run with its results. */
  const open = async (run: CollectionRunRecord) => {
    setOpening(run.id);
    setOpenError(null);
    try {
      setOpenRun(await api.get<CollectionRunRecord>(`/api/v1/projects/${projectId}/collection-runs/${run.id}`));
    } catch (reason) {
      setOpenError('Could not open the run: ' + describeError(reason));
    } finally {
      setOpening(null);
    }
  };

  /** Delete the confirmed run. Throws on failure so the dialog shows it. */
  const remove = async () => {
    if (!deleting) return;
    await api.delete(`/api/v1/projects/${projectId}/collection-runs/${deleting.id}`);
    setRuns((current) => current.filter((run) => run.id !== deleting.id));
    if (openRun?.id === deleting.id) setOpenRun(null);
    setDeleting(null);
  };

  if (openRun) {
    const status = STATUS[openRun.status] || STATUS.completed;
    return (
      <div className="flex min-h-0 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button small tone="ghost" icon="chevronRight" className="[&_svg]:rotate-180" onClick={() => setOpenRun(null)}>All runs</Button>
          <h3 className="min-w-0 flex-1 truncate text-body font-bold text-text">{openRun.name}</h3>
          <Badge tone={status.tone}>{status.label}</Badge>
          {openRun.config ? <Button small icon="refresh" onClick={() => onRunAgain(openRun.config as CollectionRunConfig)}>Run again</Button> : null}
          <Button small tone="danger" icon="trash" onClick={() => setDeleting(openRun)}>Delete</Button>
        </div>
        <p className="text-caption text-text-mute">
          {formatTimestamp(openRun.started_at)}
          {openRun.created_by ? ' · by ' + openRun.created_by : ''}
          {openRun.config?.environment_name ? ' · environment ' + openRun.config.environment_name : ''}
          {openRun.config?.data_file ? ' · data file ' + openRun.config.data_file.name + ' (' + openRun.config.data_file.total_rows + ' rows)' : ''}
        </p>
        {openRun.message ? <p className="text-body-sm text-text-dim">{openRun.message}</p> : null}
        <RunSummaryBar
          summary={openRun.summary}
          iterationLabel={`${openRun.summary.iterations_done ?? 0}/${openRun.summary.iterations ?? 1}`}
        />
        <RunResults steps={openRun.results || []} iterationCount={openRun.summary.iterations || 1} onOpenRequest={onOpenRequest} emptyText="This run sent no requests." />
        <ConfirmDialog
          open={Boolean(deleting)}
          title="Delete run"
          subject={deleting?.name || ''}
          removes={['This run and its results']}
          confirmLabel="Delete run"
          onClose={() => setDeleting(null)}
          onConfirm={remove}
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-col gap-2">
      {error ? (
        <div className="flex items-center gap-2 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-body-sm text-text">
          <span className="min-w-0 flex-1">{error}</span>
          <Button small icon="refresh" onClick={() => void load(null)}>Retry</Button>
        </div>
      ) : null}
      {openError ? <p className="text-body-sm text-bad">{openError}</p> : null}
      {!runs.length && !loading && !error ? (
        <p className="px-1 py-6 text-center text-body-sm text-text-mute">No runs yet. Finished runs appear here; the newest 200 are kept.</p>
      ) : null}
      {runs.length ? (
        <ul className="flex flex-col overflow-hidden rounded-lg border border-line" aria-label="Run history">
          {runs.map((run) => {
            const status = STATUS[run.status] || STATUS.completed;
            const summary = run.summary || ({} as CollectionRunRecord['summary']);
            return (
              <li key={run.id} className="border-b border-line-soft last:border-0">
                <button
                  type="button"
                  onClick={() => void open(run)}
                  disabled={opening === run.id}
                  className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-body-sm hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:opacity-60"
                >
                  <Badge tone={status.tone}>{status.label}</Badge>
                  <span className="min-w-0 flex-1 truncate font-semibold text-text">{run.name}</span>
                  <span className="text-caption tabular-nums text-text-dim">{summary.requests ?? 0} requests</span>
                  <span className={cx('text-caption tabular-nums', summary.tests_failed ? 'text-bad' : 'text-text-dim')}>
                    {summary.tests_passed ?? 0} passed · {summary.tests_failed ?? 0} failed
                  </span>
                  {summary.iterations > 1 ? <span className="text-caption tabular-nums text-text-dim">{summary.iterations} iterations</span> : null}
                  <span className="text-caption tabular-nums text-text-dim">{formatLatency(run.duration_ms)}</span>
                  <span className="text-caption text-text-mute">{formatTimestamp(run.started_at)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {cursor ? (
        <Button small className="self-center" loading={loading} onClick={() => void load(cursor)}>Load more</Button>
      ) : null}
    </div>
  );
}
