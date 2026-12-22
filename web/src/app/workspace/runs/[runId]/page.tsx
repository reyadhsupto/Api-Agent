'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';

import PageShell from '@/components/layout/PageShell';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import AddCasesDialog from '@/components/runs/AddCasesDialog';
import CaseResultPanel, { type VerdictDraft } from '@/components/runs/CaseResultPanel';
import LogBugModal from '@/components/runs/LogBugModal';
import RunMetrics from '@/components/runs/RunMetrics';
import RunLifecycleDialog from '@/components/runs/RunLifecycleDialog';
import RunProgressBar from '@/components/runs/RunProgressBar';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Icon from '@/components/ui/Icon';
import { Badge, Button, Card, Checkbox, EmptyState, Input, Modal, NotFoundState, Select, Spinner, Tabs, Textarea, cx } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { ApiError, api } from '@/lib/api';
import {
  KIND_LABEL, LIFECYCLE_VERB, RUN_STATUS_LABEL, STATUS_FILL, STATUS_LABEL, VERDICTS, bugDraftFromRow, changeRunLifecycle, deleteExecutionRun,
  formatWhen, holdReason, isAutomationActive, runBadge,
  type BugDraft, type CaseKind, type CaseStatus, type RunCaseRow, type RunRecord, type Verdict,
} from '@/lib/executionRuns';
import { runDeleteMessage } from '@/lib/deleteMessages';
import type { TestCase } from '@/types/api';

type Filter = 'all' | 'not_executed' | 'failed' | 'blocked' | 'skipped' | 'passed' | 'bugs';
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'not_executed', label: 'Not executed' },
  { id: 'failed', label: 'Failed' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'skipped', label: 'Skipped' },
  { id: 'passed', label: 'Passed' },
  { id: 'bugs', label: 'With bugs' },
];

/** Whether a row belongs under a filter chip. */
function matchesFilter(row: RunCaseRow, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (filter === 'bugs') return row.bug_ids.length > 0;
  if (filter === 'failed') return row.status === 'failed' || row.status === 'error';
  return row.status === filter;
}

/** Verdict form state for a row, starting from its current verdict. */
function draftFor(row: RunCaseRow | undefined): VerdictDraft {
  const verdict = row?.verdict;
  const status = verdict?.status && verdict.status !== 'cleared' ? verdict.status : null;
  return { status, reason: verdict?.failure_reason || '', remarks: verdict?.remarks || '' };
}

/** One line of the Activity tab. */
type ActivityItem = { at: string; text: React.ReactNode; tone?: CaseStatus | 'info' };

/** Whether the keyboard focus is in a field where letters should be typed, not used as shortcuts. */
function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return Boolean(element && (element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)));
}

/**
 * One execution run: metrics, every case with its result, tester verdicts,
 * bugs logged from the run, and an activity timeline.
 *
 * @returns Run page.
 */
export default function RunPage() {
  const params = useParams<{ runId: string }>();
  const router = useRouter();
  const runId = String(params?.runId || '');
  const { project, isLoading, isLoadingProject } = useProject();
  const projectId = project?.id || '';
  const [run, setRun] = useState<RunRecord | null>(null);
  const [missing, setMissing] = useState(false);
  const [tab, setTab] = useState<'cases' | 'activity'>('cases');
  const [filter, setFilter] = useState<Filter>('all');
  const [kindFilter, setKindFilter] = useState<'' | CaseKind>('');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [draft, setDraft] = useState<VerdictDraft>({ status: null, reason: '', remarks: '' });
  const [busy, setBusy] = useState(false);
  const [bulk, setBulk] = useState<{ status: Verdict; reason: string } | null>(null);
  const [bugDraft, setBugDraft] = useState<BugDraft | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [lifecycleAction, setLifecycleAction] = useState<'pause' | 'complete' | null>(null);
  const [addingCases, setAddingCases] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);

  const liveCases = useMemo(() => new Map((project?.test_cases || []).map((item: TestCase) => [item.id, item])), [project?.test_cases]);
  const rows = useMemo(() => run?.rows || [], [run?.rows]);
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter((row) => matchesFilter(row, filter) && (!kindFilter || row.case_kind === kindFilter)
      && (!needle || row.name.toLowerCase().includes(needle)));
  }, [rows, filter, kindFilter, search]);
  const selected = rows.find((row) => row.case_id === selectedId);
  const automationActive = run ? isAutomationActive(run.status) : false;
  const holdState = run?.hold?.state ?? null;
  const lockedMessage = holdState === 'paused' ? 'This run is paused. Resume it to record or change results.'
    : holdState === 'completed' ? 'This run is completed. Reopen it to record or change results.' : '';

  const load = useCallback(async () => {
    if (!projectId || !runId) return;
    try {
      const next = await api.get<RunRecord>(`/api/v1/projects/${projectId}/test-execution-runs/${runId}`);
      setRun(next);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 404) setMissing(true);
      else showToast(caught instanceof Error ? caught.message : 'Could not load the run', 'error');
    }
  }, [projectId, runId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!run || !isAutomationActive(run.status)) return;
    const timer = window.setInterval(() => { void load(); }, 2000);
    return () => window.clearInterval(timer);
  }, [run, load]);

  // Open the first case that still needs a tester, or the first case.
  useEffect(() => {
    if (selectedId || !rows.length) return;
    const first = rows.find((row) => row.status === 'not_executed' && row.case_kind === 'manual') || rows[0];
    setSelectedId(first.case_id);
    setDraft(draftFor(first));
  }, [rows, selectedId]);

  /** Select a case and load its current verdict into the form. */
  const selectRow = useCallback((row: RunCaseRow | undefined) => {
    if (!row) return;
    setSelectedId(row.case_id);
    setDraft(draftFor(row));
    window.requestAnimationFrame(() => listRef.current?.querySelector(`[data-case="${row.case_id}"]`)?.scrollIntoView({ block: 'nearest' }));
  }, []);

  /** Post a verdict for some cases and refresh the run from the response. */
  async function postVerdict(caseIds: string[], status: Verdict, reason: string, remarks: string): Promise<RunRecord | null> {
    setBusy(true);
    try {
      const next = await api.post<RunRecord>(`/api/v1/projects/${projectId}/test-execution-runs/${runId}/results`, {
        case_ids: caseIds, status, failure_reason: reason.trim(), remarks: remarks.trim(),
      });
      setRun(next);
      return next;
    } catch (caught) {
      showToast(caught instanceof Error ? caught.message : 'Could not save the result', 'error');
      return null;
    } finally { setBusy(false); }
  }

  /** Save the selected case's verdict, then optionally move to the next case still to do. */
  async function saveSelected(goNext: boolean) {
    if (!selected || !draft.status) return;
    const next = await postVerdict([selected.case_id], draft.status, draft.reason, draft.remarks);
    if (!next) return;
    const updated = next.rows || [];
    if (goNext) {
      const start = updated.findIndex((row) => row.case_id === selected.case_id);
      const candidates = [...updated.slice(start + 1), ...updated.slice(0, start)];
      const target = candidates.find((row) => row.status === 'not_executed' && matchesFilter(row, filter))
        || candidates.find((row) => row.status === 'not_executed');
      if (target) selectRow(target);
      else { setDraft(draftFor(updated[start])); showToast('Saved. Every case now has a result.', 'success'); }
    } else {
      setDraft(draftFor(updated.find((row) => row.case_id === selected.case_id)));
    }
  }

  /** Remove the selected case's verdict. */
  async function clearSelected() {
    if (!selected) return;
    setBusy(true);
    try {
      const next = await api.delete<RunRecord>(`/api/v1/projects/${projectId}/test-execution-runs/${runId}/results/${selected.case_id}`);
      setRun(next);
      setDraft(draftFor(next.rows?.find((row) => row.case_id === selected.case_id)));
    } catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not clear the verdict', 'error'); }
    finally { setBusy(false); }
  }

  /** Execute the selected automated case again. */
  async function rerunSelected() {
    if (!selected) return;
    setBusy(true);
    try {
      const next = await api.post<RunRecord>(`/api/v1/projects/${projectId}/test-execution-runs/${runId}/cases/${selected.case_id}/rerun`, {});
      setRun(next);
      const row = next.rows?.find((item) => item.case_id === selected.case_id);
      showToast(`Ran again: ${row?.automated?.status || 'done'}.`, row?.automated?.status === 'passed' ? 'success' : 'error');
    } catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not run the case again', 'error'); }
    finally { setBusy(false); }
  }

  /** Apply one verdict to every checked case. */
  async function applyBulk() {
    if (!bulk) return;
    const next = await postVerdict(checked, bulk.status, bulk.reason, '');
    if (next) {
      showToast(`Marked ${checked.length} ${checked.length === 1 ? 'case' : 'cases'} ${STATUS_LABEL[bulk.status].toLowerCase()}.`, 'success');
      setChecked([]); setBulk(null);
      setDraft(draftFor(next.rows?.find((row) => row.case_id === selectedId)));
    }
  }

  /** Resume a paused run or reopen a completed one; automation continues where it stopped. */
  async function release(action: 'resume' | 'reopen') {
    setBusy(true);
    try {
      const next = await changeRunLifecycle(projectId, runId, action);
      setRun(next);
      showToast(isAutomationActive(next.status)
        ? `Run ${action === 'resume' ? 'resumed' : 'reopened'}. Automation continues with the remaining cases.`
        : `Run ${action === 'resume' ? 'resumed' : 'reopened'}. Results can be recorded again.`, 'success');
    } catch (caught) { showToast(caught instanceof Error ? caught.message : `Could not ${action} the run`, 'error'); }
    finally { setBusy(false); }
  }

  /** Show the run after a pause or complete and close the dialog. */
  function onLifecycleDone(next: RunRecord) {
    const action = lifecycleAction;
    setRun(next);
    setLifecycleAction(null);
    setChecked([]);
    setBulk(null);
    showToast(action === 'pause' ? 'Run paused.' : next.hold?.result === 'incomplete'
      ? `Run completed with ${next.summary.pending} ${next.summary.pending === 1 ? 'case' : 'cases'} without a result.` : 'Run completed.', 'success');
  }

  /** Delete this run and return to the run list. */
  async function deleteRun(): Promise<void> {
    const result = await deleteExecutionRun(projectId, runId);
    setConfirmingDelete(false);
    showToast(result.bugs_updated
      ? `Run deleted. ${result.bugs_updated} linked bug${result.bugs_updated === 1 ? '' : 's'} kept in Bug Reports.`
      : 'Run deleted.', 'success');
    router.replace('/workspace/runs');
  }

  /** Restart automation for a run paused by the old flow. */
  async function resume() {
    setBusy(true);
    try { setRun(await api.post<RunRecord>(`/api/v1/projects/${projectId}/test-execution-runs/${runId}/resume`, {})); }
    catch (caught) { showToast(caught instanceof Error ? caught.message : 'Could not resume the run', 'error'); }
    finally { setBusy(false); }
  }

  // J/K move through the visible cases; P/F/B/S choose a verdict.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (tab !== 'cases' || isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey || bugDraft || bulk || confirmingDelete || lifecycleAction || addingCases) return;
      const key = event.key.toLowerCase();
      if (key === 'j' || key === 'k') {
        const at = visible.findIndex((row) => row.case_id === selectedId);
        const target = visible[Math.min(Math.max(at + (key === 'j' ? 1 : -1), 0), visible.length - 1)];
        if (target) { event.preventDefault(); selectRow(target); }
        return;
      }
      const verdict = VERDICTS.find((item) => item.key === key);
      if (verdict && selected && !lockedMessage) { event.preventDefault(); setDraft((current) => ({ ...current, status: verdict.id })); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, visible, selectedId, selected, selectRow, bugDraft, bulk, confirmingDelete, lifecycleAction, addingCases, lockedMessage]);

  const activity = useMemo<ActivityItem[]>(() => {
    if (!run) return [];
    const items: ActivityItem[] = [];
    if (run.created_at) items.push({ at: run.created_at, tone: 'info', text: <>Run started{run.started_by ? <> by <strong>{run.started_by}</strong></> : null} with {run.total - (run.case_changes || []).reduce((sum, change) => sum + (change.count || 0), 0)} cases</> });
    if (run.automation_finished_at) items.push({ at: run.automation_finished_at, tone: 'info', text: <>Automation finished: {run.summary.automation_done} of {run.summary.automation_total} automated cases ran</> });
    for (const row of rows) {
      for (const entry of row.verdict?.history || []) {
        if (!entry.at) continue;
        items.push({
          at: entry.at,
          tone: entry.status && entry.status !== 'cleared' ? entry.status : undefined,
          text: <>{entry.by ? <strong>{entry.by}</strong> : 'Someone'} {entry.status === 'cleared' ? 'cleared the verdict on' : 'marked'} <button type="button" className="font-semibold text-text underline-offset-2 hover:underline" onClick={() => { setTab('cases'); selectRow(row); }}>{row.name}</button>{entry.status && entry.status !== 'cleared' ? <> {STATUS_LABEL[entry.status]}</> : null}{entry.failure_reason ? <span className="text-text-mute">: {entry.failure_reason}</span> : null}</>,
        });
      }
    }
    for (const bug of run.bugs || []) {
      if (bug.created_at) items.push({ at: bug.created_at, tone: 'failed', text: <>Bug logged: <strong>{bug.title}</strong> <span className="text-text-mute">({bug.severity || 'Major'}, {bug.status || 'Open'})</span></> });
    }
    if (run.finished_at && (run.status === 'passed' || run.status === 'failed')) items.push({ at: run.finished_at, tone: run.status, text: <>Run completed: {RUN_STATUS_LABEL[run.status]}</> });
    for (const event of run.lifecycle || []) {
      if (!event.at) continue;
      const why = holdReason(event);
      items.push({
        at: event.at,
        tone: event.action === 'pause' ? 'blocked' : 'info',
        text: <>{event.by ? <strong>{event.by}</strong> : 'Someone'} {LIFECYCLE_VERB[event.action]}{event.action === 'complete' && event.not_executed ? <> with {event.not_executed} {event.not_executed === 1 ? 'case' : 'cases'} without a result</> : null}{why ? <span className="text-text-mute">: {why}</span> : null}</>,
      });
    }
    for (const change of run.case_changes || []) {
      if (!change.at) continue;
      const names = change.names || [];
      const shown = names.slice(0, 3).join(', ') + (change.count > 3 ? ` and ${change.count - 3} more` : '');
      items.push({
        at: change.at,
        tone: 'info',
        text: <>{change.by ? <strong>{change.by}</strong> : 'Someone'} added {change.count} {change.count === 1 ? 'case' : 'cases'}{change.source ? <> from {change.source}</> : null}{shown ? <span className="text-text-mute">: {shown}</span> : null}</>,
      });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at));
  }, [run, rows, selectRow]);

  if (isLoading || isLoadingProject || (!run && !missing)) return <PageShell><PageLoadingSkeleton layout="list" /></PageShell>;
  if (missing || !run) return <PageShell><NotFoundState title="Run not found" body="It may have been deleted, or it belongs to another project." /></PageShell>;

  const summary = run.summary;
  const counts: Record<Filter, number> = Object.fromEntries(FILTERS.map((item) => [item.id, rows.filter((row) => matchesFilter(row, item.id)).length])) as Record<Filter, number>;
  const allVisibleChecked = visible.length > 0 && visible.every((row) => checked.includes(row.case_id));
  const selectedCase = selected ? (run.case_snapshots?.[selected.case_id] || liveCases.get(selected.case_id)) : undefined;
  const selectedBugs = (run.bugs || []).filter((bug) => selected && (bug.case_ids || []).includes(selected.case_id));

  return (
    <PageShell>
      <header className="mb-5 border-b border-line pb-4">
        <Link href="/workspace/runs" className="inline-flex items-center gap-1 text-caption font-semibold text-text-dim hover:text-text">
          <Icon name="chevronRight" size={12} className="rotate-180" />Test Runs
        </Link>
        <div className="mt-2 flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-title font-bold leading-tight tracking-[-0.025em] text-text">{run.name}</h1>
              <Badge tone={runBadge(run).tone}>{runBadge(run).label}</Badge>
            </div>
            <p className="mt-1 text-caption text-text-mute">
              {[(run.suite_names || []).join(', '), run.plan_name ? `Plan: ${run.plan_name}` : '', run.created_at ? `Started ${formatWhen(run.created_at)}` : '', run.started_by ? `by ${run.started_by}` : ''].filter(Boolean).join(' · ')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {run.legacy_paused ? <Button small tone="primary" loading={busy} onClick={() => void resume()}>Resume automation</Button> : null}
            {holdState === 'paused' ? <Button small tone="primary" icon="play" loading={busy} disabled={busy} onClick={() => void release('resume')}>Resume</Button> : null}
            {holdState === 'completed' ? <Button small icon="refresh" loading={busy} disabled={busy} onClick={() => void release('reopen')}>Reopen</Button> : null}
            {!holdState && !run.legacy_paused ? <Button small icon="plus" disabled={busy} onClick={() => setAddingCases(true)}>Add cases</Button> : null}
            {!holdState && !run.legacy_paused ? <Button small icon="pause" disabled={busy} onClick={() => setLifecycleAction('pause')}>Pause</Button> : null}
            {holdState !== 'completed' ? <Button small icon="check" disabled={busy} onClick={() => setLifecycleAction('complete')}>Complete run</Button> : null}
            <Link href={`/workspace/release-signoff?run_id=${encodeURIComponent(run.id)}`} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-panel-alt px-3 text-caption font-semibold text-text transition-colors hover:border-line-accent hover:bg-hover">
              <Icon name="send" size={13} />Use in Release Sign-off
            </Link>
            <Button small tone="ghost" icon="trash" className="text-text-mute hover:text-bad" onClick={() => setConfirmingDelete(true)}>Delete run</Button>
          </div>
        </div>
      </header>

      {run.hold ? (
        <div role="status" className={cx('mb-4 flex gap-3 rounded-lg border px-4 py-3',
          holdState === 'paused' ? 'border-warn/40 bg-warn-soft' : 'border-line bg-panel-alt')}>
          <Icon name={holdState === 'paused' ? 'pause' : 'check'} size={16} className={cx('mt-0.5 shrink-0', holdState === 'paused' ? 'text-warn' : 'text-text-dim')} />
          <div className="min-w-0 flex-1 text-caption text-text-dim">
            <p className="font-semibold text-text">
              {holdState === 'paused' ? 'Paused' : run.hold.result === 'incomplete' ? 'Completed early' : 'Completed'}
              {run.hold.by ? ` by ${run.hold.by}` : ''}{run.hold.at ? ` · ${formatWhen(run.hold.at)}` : ''}
            </p>
            {run.hold.category ? <p className="mt-0.5"><span className="font-semibold text-text">{run.hold.category}</span></p> : null}
            {run.hold.reason && run.hold.reason !== run.hold.category ? <p className="mt-0.5 whitespace-pre-wrap">{run.hold.reason}</p> : null}
            <p className="mt-1 text-micro text-text-mute">
              {holdState === 'paused'
                ? `Results are locked while the run is paused. ${summary.pending ? `${summary.pending} ${summary.pending === 1 ? 'case is' : 'cases are'} still waiting for a result.` : ''}`
                : `Results are locked. ${summary.pending ? `${summary.pending} ${summary.pending === 1 ? 'case had' : 'cases had'} no result.` : ''} Reopen the run to change them.`}
            </p>
          </div>
        </div>
      ) : null}

      <Card className="p-4">
        <RunMetrics summary={summary} />
        <RunProgressBar summary={summary} legend className="mt-4" />
        {run.hold ? null : automationActive ? (
          <p className="mt-3 flex items-center gap-2 text-caption text-text-dim">
            <Spinner label="Automation running" />
            Automation running: {summary.automation_done} of {summary.automation_total} automated cases. You can record manual results meanwhile.
          </p>
        ) : run.legacy_paused ? (
          <p className="mt-3 text-caption text-text-dim">This run was paused at a manual case by the earlier flow. Resume automation to run the remaining automated cases; manual cases wait for you either way.</p>
        ) : summary.pending ? (
          <p className="mt-3 text-caption text-text-dim">{summary.pending} {summary.pending === 1 ? 'case is' : 'cases are'} waiting for a result.</p>
        ) : null}
      </Card>

      <Tabs className="mt-5" value={tab} onChange={(id) => setTab(id as 'cases' | 'activity')}
        tabs={[{ id: 'cases', label: 'Cases', badge: rows.length }, { id: 'activity', label: 'Activity', badge: activity.length || undefined }]} />

      {tab === 'cases' ? (
        <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,26rem)] xl:grid-cols-[minmax(0,1fr)_minmax(24rem,30rem)]">
          <Card className="overflow-hidden">
            <div className="space-y-3 border-b border-line-soft p-3">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter cases by result">
                {FILTERS.map((item) => (
                  <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}
                    className={cx('inline-flex items-center gap-1.5 rounded-pill border px-2.5 py-1 text-caption font-semibold transition-colors',
                      filter === item.id ? 'border-accent bg-accent-soft text-accent' : 'border-line text-text-dim hover:border-line-strong hover:text-text')}>
                    {item.label}<span className={cx('tabular-nums', filter === item.id ? 'text-accent' : 'text-text-mute')}>{counts[item.id]}</span>
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <div className="min-w-[12rem] flex-1"><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search cases" aria-label="Search cases" /></div>
                <div className="w-36"><Select value={kindFilter} onChange={(event) => setKindFilter(event.target.value as '' | CaseKind)} aria-label="Case type">
                  <option value="">All types</option><option value="api">API</option><option value="flow">Flow</option><option value="manual">Manual</option>
                </Select></div>
              </div>
            </div>

            {checked.length && !lockedMessage ? (
              <div className="flex flex-wrap items-center gap-2 border-b border-line-soft bg-active px-3 py-2">
                <span className="text-caption font-semibold text-text">{checked.length} selected</span>
                <span className="flex-1" />
                <Button small tone="success" disabled={busy} onClick={() => setBulk({ status: 'passed', reason: '' })}>Mark passed</Button>
                <Button small disabled={busy} onClick={() => setBulk({ status: 'blocked', reason: '' })}>Blocked</Button>
                <Button small disabled={busy} onClick={() => setBulk({ status: 'skipped', reason: '' })}>Skipped</Button>
                <Button small tone="ghost" onClick={() => setChecked([])}>Clear</Button>
              </div>
            ) : null}

            {visible.length ? (
              <>
                <div className="flex items-center gap-3 border-b border-line-soft px-3 py-1.5 text-micro font-semibold uppercase tracking-label text-text-mute">
                  <Checkbox aria-label="Select all shown cases" checked={allVisibleChecked}
                    onChange={() => setChecked(allVisibleChecked ? checked.filter((id) => !visible.some((row) => row.case_id === id)) : [...new Set([...checked, ...visible.map((row) => row.case_id)])])} />
                  <span className="flex-1">Case</span><span className="hidden w-16 sm:block">Type</span><span className="w-28">Result</span>
                </div>
                <ul ref={listRef} className="aa-scroll max-h-[calc(100vh-24rem)] min-h-[16rem] divide-y divide-line-soft overflow-y-auto">
                  {visible.map((row) => {
                    const active = row.case_id === selectedId;
                    return (
                      <li key={row.case_id} data-case={row.case_id}
                        className={cx('flex items-center gap-3 px-3 py-2 transition-colors', active ? 'bg-active shadow-[inset_2px_0_0_var(--color-accent)]' : 'hover:bg-hover/60')}>
                        <Checkbox aria-label={`Select ${row.name}`} checked={checked.includes(row.case_id)}
                          onChange={() => setChecked((old) => old.includes(row.case_id) ? old.filter((id) => id !== row.case_id) : [...old, row.case_id])} />
                        <button type="button" onClick={() => selectRow(row)} aria-current={active ? 'true' : undefined} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                          <span className="w-6 shrink-0 text-right text-micro tabular-nums text-text-mute">{row.index + 1}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-caption font-semibold text-text">{row.name}</span>
                            {row.verdict?.failure_reason ? <span className="block truncate text-micro text-text-mute">{row.verdict.failure_reason}</span> : row.automated?.error ? <span className="block truncate text-micro text-text-mute">{row.automated.error}</span> : null}
                          </span>
                          {row.bug_ids.length ? <span className="inline-flex items-center gap-0.5 text-micro font-semibold text-bad" title={`${row.bug_ids.length} bug(s)`}><Icon name="bug" size={12} />{row.bug_ids.length}</span> : null}
                          <span className="hidden w-16 text-micro text-text-mute sm:block">{KIND_LABEL[row.case_kind]}</span>
                          <span className="flex w-28 items-center gap-1.5 text-caption">
                            <span className={cx('h-2 w-2 shrink-0 rounded-pill', STATUS_FILL[row.status], row.status === 'not_executed' && 'opacity-40')} />
                            <span className={cx('font-medium', row.status === 'not_executed' ? 'text-text-mute' : 'text-text')}>{STATUS_LABEL[row.status]}</span>
                            {row.overridden ? <span className="text-micro text-text-mute" title="A tester verdict replaced the automated result">*</span> : null}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : <div className="p-4"><EmptyState title="No cases match" body="Change the filter or the search to see more cases." /></div>}
            <p className="border-t border-line-soft px-3 py-2 text-micro text-text-mute">
              <kbd className="font-mono">J</kbd>/<kbd className="font-mono">K</kbd> move · <kbd className="font-mono">P</kbd> pass · <kbd className="font-mono">F</kbd> fail · <kbd className="font-mono">B</kbd> blocked · <kbd className="font-mono">S</kbd> skip · * tester verdict over an automated result
            </p>
          </Card>

          <Card className="p-4 lg:sticky lg:top-4">
            {selected ? (
              <CaseResultPanel row={selected} position={selected.index + 1} total={rows.length} testCase={selectedCase}
                bugs={selectedBugs} draft={draft} onDraft={setDraft} busy={busy} automationActive={automationActive} locked={lockedMessage}
                onSave={(next) => void saveSelected(next)} onClear={() => void clearSelected()} onRerun={() => void rerunSelected()}
                onLogBug={() => setBugDraft(bugDraftFromRow(selected, selectedCase, run.name))} />
            ) : <p className="text-caption text-text-mute">Select a case to see its result.</p>}
          </Card>
        </div>
      ) : (
        <Card className="mt-4 p-4">
          {activity.length ? (
            <ol className="space-y-3">
              {activity.map((item, index) => (
                <li key={index} className="flex gap-3">
                  <span className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-pill', item.tone === 'info' || !item.tone ? 'bg-info' : STATUS_FILL[item.tone])} />
                  <div className="min-w-0 flex-1 text-caption text-text-dim">
                    <div>{item.text}</div>
                    <div className="text-micro text-text-mute">{formatWhen(item.at)}</div>
                  </div>
                </li>
              ))}
            </ol>
          ) : <EmptyState title="No activity yet" body="Results and bugs recorded in this run appear here." />}
        </Card>
      )}

      <Modal open={Boolean(bulk)} onClose={() => setBulk(null)}
        title={bulk ? `Mark ${checked.length} ${checked.length === 1 ? 'case' : 'cases'} ${STATUS_LABEL[bulk.status].toLowerCase()}` : ''}
        description={bulk?.status === 'passed' ? 'Each case gets a tester verdict. Automated results stay visible beside it.' : 'One reason is saved on every selected case.'}
        footer={<><Button small onClick={() => setBulk(null)}>Cancel</Button>
          <Button small tone="primary" loading={busy} disabled={busy || (bulk?.status !== 'passed' && !bulk?.reason.trim())} onClick={() => void applyBulk()}>Save</Button></>}>
        {bulk && bulk.status !== 'passed' ? (
          <label className="block text-caption font-semibold text-text-dim"><span className="mb-1 block">Reason (required)</span>
            <Textarea rows={3} autoFocus value={bulk.reason} onChange={(event) => setBulk({ ...bulk, reason: event.target.value })}
              placeholder={bulk.status === 'blocked' ? 'UAT environment down since 10:00' : 'Out of scope for this release'} /></label>
        ) : <p className="text-caption text-text-dim">{checked.length} {checked.length === 1 ? 'case' : 'cases'} will be marked passed.</p>}
      </Modal>

      {selected ? (
        <LogBugModal draft={bugDraft} onClose={() => setBugDraft(null)} projectId={projectId} runId={run.id} runName={run.name} caseId={selected.case_id}
          onSaved={() => { setBugDraft(null); void load(); }} />
      ) : null}

      <AddCasesDialog open={addingCases} project={project} run={run} onClose={() => setAddingCases(false)}
        onAdded={(next) => {
          setRun(next);
          setAddingCases(false);
          showToast(`Added ${next.added} ${next.added === 1 ? 'case' : 'cases'} to the run.${next.skipped ? ` ${next.skipped} already in it were skipped.` : ''}`, 'success');
        }} />
      <RunLifecycleDialog projectId={projectId} run={run} action={lifecycleAction}
        onClose={() => setLifecycleAction(null)} onDone={onLifecycleDone} />

      <ConfirmDialog
        open={confirmingDelete}
        {...runDeleteMessage(run)}
        onConfirm={deleteRun}
        onClose={() => setConfirmingDelete(false)}
      />
    </PageShell>
  );
}
