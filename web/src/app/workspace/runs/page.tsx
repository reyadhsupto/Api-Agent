'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import PageShell, { PageHeader } from '@/components/layout/PageShell';
import { Badge, Card, EmptyState } from '@/components/ui/primitives';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import type { TestCase } from '@/types/api';

type RunRecord = { id: string; name: string; status: string; total: number; completed: number; case_ids: string[]; outcomes: Array<Record<string, unknown>>; plan_id?: string | null; created_at?: string; updated_at?: string };

/** Browse persisted execution runs and their per-case outcomes. */
export default function TestRunsPage() {
  const { project, isLoading, isLoadingProject, isLoadingTestCases } = useProject();
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const cases = project?.test_cases || [];
  useEffect(() => {
    if (!project?.id) {
      if (!isLoading && !isLoadingProject) setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    api.get<RunRecord[]>(`/api/v1/projects/${project.id}/workspace-records/test-execution-runs`)
      .then((rows) => { if (live) setRuns(Array.isArray(rows) ? rows : []); })
      .catch(() => { if (live) setRuns([]); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [project?.id, isLoading, isLoadingProject]);
  const names = new Map(cases.map((item: TestCase) => [item.id, item.name]));
  return <PageShell>
    <PageHeader title="Test Runs" description="Execution snapshots and progress for runs started from selected cases or a test plan." actions={<Link href="/workspace/test-cases" className="inline-flex h-8 items-center rounded-md border border-accent bg-accent px-3 text-xs font-semibold text-on-accent">Select cases to run</Link>} />
    {isLoading || isLoadingProject || isLoadingTestCases || loading ? <PageLoadingSkeleton layout="list" /> : !project ? <EmptyState title="No project selected" body="Pick a project in the rail to browse execution history." /> : <div className="space-y-2">{runs.map((run) => {
      const isOpen = expanded === run.id;
      const tone = run.status === 'passed' ? 'ok' : run.status === 'failed' || run.status === 'error' ? 'bad' : run.status === 'waiting_manual' ? 'warn' : 'info';
      return <Card key={run.id} className="overflow-hidden">
        <button type="button" onClick={() => setExpanded(isOpen ? null : run.id)} className="flex w-full flex-wrap items-center gap-3 p-4 text-left">
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-bold text-text">{run.name}</span><span className="mt-1 block text-[10px] text-text-mute">{run.created_at ? new Date(run.created_at).toLocaleString() : 'N/A'} · {run.completed} of {run.total} complete</span></span>
          <Badge tone={tone}>{run.status.replace('_', ' ')}</Badge><span className="text-xs text-text-dim">{isOpen ? 'Hide details' : 'View details'}</span>
        </button>
        {isOpen ? <div className="border-t border-line-soft px-4 py-3"><div className="mb-2 h-1.5 overflow-hidden rounded bg-panel-alt"><div className="h-full rounded bg-accent transition-all" style={{ width: `${run.total ? Math.min(100, (run.completed / run.total) * 100) : 0}%` }} /></div><div className="divide-y divide-line-soft">{(run.outcomes || []).map((outcome, index) => <div key={`${String(outcome.test_case_id)}-${index}`} className="flex flex-wrap items-center gap-2 py-2 text-xs"><span className="min-w-0 flex-1 truncate text-text">{names.get(String(outcome.test_case_id)) || String(outcome.test_case_id || 'Case')}</span><Badge tone={outcome.status === 'passed' ? 'ok' : outcome.status === 'failed' || outcome.status === 'error' ? 'bad' : 'neutral'}>{String(outcome.status || 'pending')}</Badge>{outcome.error ? <span className="basis-full text-bad">{String(outcome.error)}</span> : null}{outcome.failure_reason ? <span className="basis-full text-text-dim">{String(outcome.failure_reason)}</span> : null}</div>)}</div><p className="mt-2 text-[10px] text-text-mute">{run.case_ids.length} case(s) · Test plan {run.plan_id || 'N/A'}</p></div> : null}
      </Card>;
    })}{runs.length === 0 ? <EmptyState title="No executions yet" body="Choose cases or open a test plan and start a run to build execution history." /> : null}</div>}
  </PageShell>;
}
