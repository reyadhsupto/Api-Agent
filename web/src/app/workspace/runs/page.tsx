'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import PageShell, { PageHeader } from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import NewRunModal from '@/components/runs/NewRunModal';
import RunProgressBar from '@/components/runs/RunProgressBar';
import Icon from '@/components/ui/Icon';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { Badge, Button, EmptyState, IconButton, Tabs } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { api } from '@/lib/api';
import { runDeleteMessage } from '@/lib/deleteMessages';
import {
  deleteExecutionRun, formatRate, formatWhen, holdReason, isAutomationActive, isRunOpen, runBadge, type RunRecord,
} from '@/lib/executionRuns';
import type { TestRun } from '@/types/api';

type Plan = { id: string; name: string; case_ids?: string[] };
type View = 'all' | 'open' | 'done';

/**
 * Test Runs: start runs from suites and plans, and see every run's progress
 * and results at a glance. Each run opens on its own page.
 *
 * @returns Test Runs page.
 */
export default function TestRunsPage() {
  const router = useRouter();
  const { project, isLoading, isLoadingProject, isLoadingTestCases } = useProject();
  const projectId = project?.id || '';
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [view, setView] = useState<View>('all');
  const [creating, setCreating] = useState(false);
  const [preset, setPreset] = useState<{ suiteIds: string[]; planId: string }>({ suiteIds: [], planId: '' });
  const [loading, setLoading] = useState(true);
  const [pendingDelete, setPendingDelete] = useState<RunRecord | null>(null);
  const cases = useMemo(() => project?.test_cases || [], [project?.test_cases]);
  const suites: TestRun[] = project?.test_runs || [];

  const refresh = useCallback(async () => {
    if (!projectId) return;
    const [savedRuns, savedPlans] = await Promise.all([
      api.get<RunRecord[]>(`/api/v1/projects/${projectId}/test-execution-runs`),
      api.get<Plan[]>(`/api/v1/projects/${projectId}/workspace-records/test-plans`),
    ]);
    setRuns(Array.isArray(savedRuns) ? savedRuns : []);
    setPlans(Array.isArray(savedPlans) ? savedPlans : []);
  }, [projectId]);

  // Start run links from Test Suites and Test Plans open the dialog with their choice ticked.
  useEffect(() => {
    if (loading) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('new') !== '1') return;
    setPreset({ suiteIds: params.getAll('suite'), planId: params.get('plan') || '' });
    setCreating(true);
    window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [loading]);

  useEffect(() => {
    if (!projectId || isLoading || isLoadingProject || isLoadingTestCases) return;
    let live = true;
    setLoading(true);
    void refresh().catch((caught) => showToast(caught instanceof Error ? caught.message : 'Could not load test runs', 'error'))
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, isLoading, isLoadingProject, isLoadingTestCases, refresh]);

  useEffect(() => {
    if (!projectId || !runs.some((run) => isAutomationActive(run.status))) return;
    const timer = window.setInterval(() => { void refresh().catch(() => undefined); }, 2000);
    return () => window.clearInterval(timer);
  }, [projectId, runs, refresh]);

  /** Delete the run awaiting confirmation, then refresh the list. */
  async function confirmDelete(): Promise<void> {
    if (!pendingDelete) return;
    const result = await deleteExecutionRun(projectId, pendingDelete.id);
    setRuns((current) => current.filter((run) => run.id !== pendingDelete.id));
    setPendingDelete(null);
    showToast(result.bugs_updated
      ? `Run deleted. ${result.bugs_updated} linked bug${result.bugs_updated === 1 ? '' : 's'} kept in Bug Reports.`
      : 'Run deleted.', 'success');
    void refresh().catch(() => undefined);
  }

  const openCount = runs.filter((run) => isRunOpen(run.status)).length;
  const shown = runs.filter((run) => view === 'all' || (view === 'open' ? isRunOpen(run.status) : !isRunOpen(run.status)));

  return (
    <PageShell>
      <PageHeader title="Test Runs"
        description="Run suites and Test Plans. Automated cases run in the background; manual cases wait for a tester to record Pass, Fail, Blocked, or Skip."
        actions={<>
          <Link href="/workspace/test-suites" className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-panel-alt px-3 text-caption font-semibold text-text transition-colors hover:border-line-accent hover:bg-hover">Manage suites</Link>
          {project ? <Button small tone="primary" icon="play" onClick={() => setCreating(true)}>New run</Button> : null}
        </>} />
      {isLoading || isLoadingProject || isLoadingTestCases || (loading && projectId) ? <PageLoadingSkeleton layout="list" /> : !project ? (
        <EmptyState title="No project selected" body="Select a project in the sidebar to create and review runs." />
      ) : (
        <>
          <Tabs value={view} onChange={(id) => setView(id as View)} tabs={[
            { id: 'all', label: 'All', badge: runs.length || undefined },
            { id: 'open', label: 'In progress', badge: openCount || undefined },
            { id: 'done', label: 'Completed', badge: (runs.length - openCount) || undefined },
          ]} />
          {shown.length ? (
            <ul className="mt-4 divide-y divide-line-soft overflow-hidden rounded-lg border border-line bg-panel">
              {shown.map((run) => {
                const summary = run.summary;
                return (
                  <li key={run.id} className="flex items-stretch transition-colors hover:bg-hover/60">
                    <Link href={`/workspace/runs/${run.id}`} className="grid min-w-0 flex-1 gap-x-6 gap-y-2 py-3 pl-4 pr-2 md:grid-cols-[minmax(0,1.4fr)_minmax(12rem,1fr)_auto]">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-body-sm font-bold text-text">{run.name}</span>
                          <Badge tone={runBadge(run).tone}>{runBadge(run).label}</Badge>
                        </div>
                        {run.hold && holdReason(run.hold) ? (
                          <p className="mt-0.5 flex min-w-0 items-center gap-1 text-micro text-text-dim">
                            <Icon name={run.hold.state === 'paused' ? 'pause' : 'check'} size={11} className="shrink-0" />
                            <span className="truncate">{holdReason(run.hold)}</span>
                          </p>
                        ) : null}
                        <p className="mt-0.5 truncate text-micro text-text-mute">
                          {[(run.suite_names || []).join(', ') || null, run.plan_name ? `Plan: ${run.plan_name}` : null, formatWhen(run.created_at), run.started_by || null].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <div className="min-w-0 self-center">
                        <RunProgressBar summary={summary} />
                        <p className="mt-1 text-micro text-text-mute">
                          Executed <span className="font-semibold text-text">{summary.executed} of {summary.total}</span>
                          {' · '}Pass <span className="font-semibold text-text">{formatRate(summary.pass_rate)}</span>
                          {summary.pending ? <> · {summary.pending} {run.hold?.state === 'completed' ? 'not run' : 'waiting'}</> : null}
                        </p>
                      </div>
                      <div className="flex items-center gap-4 self-center text-micro text-text-mute">
                        <span className={summary.open_bugs ? 'inline-flex items-center gap-1 font-semibold text-bad' : 'inline-flex items-center gap-1'}>
                          <Icon name="bug" size={12} />{summary.open_bugs} open
                        </span>
                        <Icon name="chevronRight" size={14} />
                      </div>
                    </Link>
                    <div className="flex items-center pr-3">
                      <IconButton icon="trash" label={`Delete run ${run.name}`} className="text-text-mute hover:text-bad" onClick={() => setPendingDelete(run)} />
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="mt-4">
              {runs.length ? <EmptyState title="No runs here" body={view === 'open' ? 'Every run has a result for each case.' : 'No run has finished yet.'} />
                : <EmptyState icon="play" title="No test runs yet" body="Start a run from one or more suites or a Test Plan." />}
            </div>
          )}
          <ConfirmDialog
            open={Boolean(pendingDelete)}
            {...(pendingDelete ? runDeleteMessage(pendingDelete) : { title: '', subject: '', removes: [], keeps: [], confirmLabel: '' })}
            onConfirm={confirmDelete}
            onClose={() => setPendingDelete(null)}
          />
          <NewRunModal open={creating} initialSuiteIds={preset.suiteIds} initialPlanId={preset.planId} onClose={() => { setCreating(false); setPreset({ suiteIds: [], planId: '' }); }} projectId={projectId} suites={suites} plans={plans} cases={cases}
            onStarted={(run) => { setCreating(false); showToast('Run started. Automated cases are running in the background.', 'success'); router.push(`/workspace/runs/${run.id}`); }} />
        </>
      )}
    </PageShell>
  );
}
