// Types and small derivations for execution runs: case rows, verdicts, metrics.

import type { BadgeTone } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { outcomeTone } from '@/lib/testcases';
import type { TestCase } from '@/types/api';

/** Final status of one case in a run. */
export type CaseStatus = 'passed' | 'failed' | 'error' | 'blocked' | 'skipped' | 'not_executed';
/** What a tester can record. */
export type Verdict = 'passed' | 'failed' | 'blocked' | 'skipped';
export type CaseKind = 'api' | 'flow' | 'manual';

/** One tester verdict, as stored and as kept in history. */
export interface VerdictEntry {
  status: Verdict | 'cleared' | null;
  failure_reason?: string;
  remarks?: string;
  by?: string;
  at?: string;
  history?: VerdictEntry[];
}

/** One automated outcome recorded by the run job or a re-run. */
export interface AutomatedOutcome {
  test_case_id: string;
  status: string;
  http_status?: number | null;
  elapsed_ms?: number | null;
  assertions_passed?: boolean | null;
  steps?: Array<Record<string, unknown>>;
  error?: string;
  at?: string;
  rerun?: boolean;
}

/** One case of a run, merged by the backend from outcomes and verdicts. */
export interface RunCaseRow {
  case_id: string;
  index: number;
  name: string;
  case_kind: CaseKind;
  status: CaseStatus;
  source: 'automated' | 'tester' | null;
  automated: AutomatedOutcome | null;
  verdict: VerdictEntry | null;
  overridden: boolean;
  needs_upload: boolean;
  bug_ids: string[];
}

/** Run metrics computed by the backend. Rates are percentages or null when there is nothing to divide by. */
export interface RunSummary {
  total: number;
  executed: number;
  passed: number;
  failed: number;
  errors: number;
  blocked: number;
  skipped: number;
  pending: number;
  not_executed: number;
  execution_rate: number | null;
  pass_rate: number | null;
  fail_rate: number | null;
  manual_total: number;
  automation_total: number;
  automation_done: number;
  tester_verdicts: number;
  overridden: number;
  bugs_recorded: number;
  open_bugs: number;
}

/** A bug report as the run page uses it. */
export interface RunBug {
  id: string;
  key?: string;
  title: string;
  status?: string;
  severity?: string;
  priority?: string;
  case_ids?: string[];
  run_id?: string | null;
  created_at?: string;
}

/** Pause, resume, complete, or reopen. */
export type RunAction = 'pause' | 'resume' | 'complete' | 'reopen';

/** Set when a tester pauses or completes a run; cleared by resume or reopen. */
export interface RunHold {
  state: 'paused' | 'completed';
  category?: string;
  reason?: string;
  by?: string;
  at?: string;
  /** For a completed run: its result when it was closed. */
  result?: 'passed' | 'failed' | 'incomplete';
  automation_was_active?: boolean;
}

/** One pause, resume, complete, or reopen, kept for the Activity tab. */
export interface RunLifecycleEvent {
  action: RunAction;
  category?: string;
  reason?: string;
  by?: string;
  at?: string;
  not_executed?: number;
}

/** Cases added to a run after it started, kept for the Activity tab. */
export interface RunCaseChange {
  action: 'add';
  count: number;
  names?: string[];
  source?: string;
  by?: string;
  at?: string;
}

/** A run as listed, or (with rows and bugs) as opened. */
export interface RunRecord {
  id: string;
  name: string;
  status: string;
  total: number;
  completed: number;
  case_ids: string[];
  suite_ids?: string[];
  suite_names?: string[];
  plan_id?: string | null;
  plan_name?: string | null;
  started_by?: string;
  created_at?: string;
  updated_at?: string;
  finished_at?: string | null;
  automation_started_at?: string;
  automation_finished_at?: string;
  legacy_paused?: boolean;
  hold?: RunHold | null;
  lifecycle?: RunLifecycleEvent[];
  case_changes?: RunCaseChange[];
  summary: RunSummary;
  case_snapshots?: Record<string, TestCase>;
  rows?: RunCaseRow[];
  bugs?: RunBug[];
}

export const VERDICTS: Array<{ id: Verdict; label: string; key: string; tone: 'success' | 'dangerSolid' | 'secondary' }> = [
  { id: 'passed', label: 'Pass', key: 'p', tone: 'success' },
  { id: 'failed', label: 'Fail', key: 'f', tone: 'dangerSolid' },
  { id: 'blocked', label: 'Blocked', key: 'b', tone: 'secondary' },
  { id: 'skipped', label: 'Skip', key: 's', tone: 'secondary' },
];

export const STATUS_LABEL: Record<CaseStatus, string> = {
  passed: 'Passed', failed: 'Failed', error: 'Error', blocked: 'Blocked', skipped: 'Skipped', not_executed: 'Not executed',
};

export const STATUS_TONE: Record<CaseStatus, BadgeTone> = {
  passed: 'ok', failed: 'bad', error: 'bad', blocked: 'warn', skipped: 'neutral', not_executed: 'neutral',
};

/** Fill classes for the segmented bar and status dots. */
export const STATUS_FILL: Record<CaseStatus, string> = {
  passed: 'bg-ok', failed: 'bg-bad', error: 'bg-bad', blocked: 'bg-warn', skipped: 'bg-text-mute', not_executed: 'bg-line-strong',
};

export const KIND_LABEL: Record<CaseKind, string> = { api: 'API', flow: 'Flow', manual: 'Manual' };

export const RUN_STATUS_LABEL: Record<string, string> = {
  queued: 'Queued', running: 'Running', in_progress: 'In progress', waiting_manual: 'Paused',
  passed: 'Passed', failed: 'Failed', error: 'Error', cancelled: 'Cancelled', paused: 'Paused', completed: 'Completed',
};

/** Reasons offered when pausing a run. */
export const PAUSE_REASONS = [
  'Higher-priority work', 'Release on hold', 'Environment or dependency down', 'Waiting for a fix or build', 'Other',
];

/** Reasons offered when completing a run. */
export const COMPLETE_REASONS = [
  'Testing finished', 'Release called off', 'Release postponed', 'Scope changed', 'Replaced by another run', 'Other',
];

export const LIFECYCLE_VERB: Record<RunAction, string> = {
  pause: 'paused the run', resume: 'resumed the run', complete: 'completed the run', reopen: 'reopened the run',
};

/**
 * Label and tone for a run's status badge. A completed run shows how it
 * ended: with every case passed, with failures, or early with cases not run.
 *
 * @param run - Status and hold of the run.
 * @returns Badge text and tone.
 */
export function runBadge(run: Pick<RunRecord, 'status' | 'hold'>): { label: string; tone: BadgeTone } {
  if (run.hold?.state === 'paused') return { label: 'Paused', tone: 'warn' };
  if (run.hold?.state === 'completed') {
    if (run.hold.result === 'incomplete') return { label: 'Completed early', tone: 'neutral' };
    return run.hold.result === 'failed' ? { label: 'Completed, failures', tone: 'bad' } : { label: 'Completed', tone: 'ok' };
  }
  return { label: RUN_STATUS_LABEL[run.status] || run.status, tone: outcomeTone(run.status) };
}

/** Category and reason of a hold as one line, for lists and banners. */
export function holdReason(hold: Pick<RunHold, 'category' | 'reason'> | null | undefined): string {
  if (!hold) return '';
  const category = hold.category?.trim() || '';
  const reason = hold.reason?.trim() || '';
  if (!reason || reason === category) return category;
  return category ? `${category}: ${reason}` : reason;
}

/**
 * Pause, resume, complete, or reopen a run.
 *
 * @param projectId - Owning project.
 * @param runId - Run to change.
 * @param action - What to do.
 * @param reason - Why; required to pause, and to complete while cases are not executed.
 * @param category - One of the offered reasons, or empty.
 * @returns The run as the run page shows it.
 */
export async function changeRunLifecycle(projectId: string, runId: string, action: RunAction, reason = '', category = ''): Promise<RunRecord> {
  return api.post<RunRecord>(
    '/api/v1/projects/' + encodeURIComponent(projectId) + '/test-execution-runs/' + encodeURIComponent(runId) + '/lifecycle',
    { action, reason: reason.trim(), category: category.trim() },
  );
}

/**
 * Add saved cases to a run that has started. Automated cases run in the
 * background; manual ones wait for a tester.
 *
 * @param projectId - Owning project.
 * @param runId - Run to change.
 * @param caseIds - Cases to add; ones already in the run are skipped.
 * @param source - Where they were picked from, for the run's activity.
 * @returns The run as the run page shows it, with ``added`` and ``skipped`` counts.
 */
export async function addCasesToRun(projectId: string, runId: string, caseIds: string[], source = ''): Promise<RunRecord & { added: number; skipped: number }> {
  return api.post<RunRecord & { added: number; skipped: number }>(
    '/api/v1/projects/' + encodeURIComponent(projectId) + '/test-execution-runs/' + encodeURIComponent(runId) + '/cases',
    { case_ids: caseIds, source: source.slice(0, 200) },
  );
}

/** Whether the run's background automation is still working. */
export function isAutomationActive(status: string): boolean {
  return status === 'queued' || status === 'running';
}

/** Whether a run still has work left (automation or testers); paused runs count as open. */
export function isRunOpen(status: string): boolean {
  return isAutomationActive(status) || status === 'in_progress' || status === 'waiting_manual' || status === 'paused';
}

/** Format a percentage for display, or an em dash when there is none. */
export function formatRate(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

/** Format an ISO time as a short local date and time. */
export function formatWhen(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** A reason is required for every verdict except Pass. */
export function needsReason(verdict: Verdict): boolean {
  return verdict !== 'passed';
}

/** Segments of the run bar in display order, with counts. */
export function runSegments(summary: RunSummary): Array<{ status: CaseStatus; count: number; label: string }> {
  return [
    { status: 'passed' as const, count: summary.passed, label: 'Passed' },
    { status: 'failed' as const, count: summary.failed, label: 'Failed' },
    { status: 'blocked' as const, count: summary.blocked, label: 'Blocked' },
    { status: 'skipped' as const, count: summary.skipped, label: 'Skipped' },
    { status: 'not_executed' as const, count: summary.pending, label: 'Not executed' },
  ];
}

/** Fields of a new bug report, pre-filled from a case in a run. */
export interface BugDraft {
  title: string;
  description: string;
  steps_to_reproduce: string;
  expected_result: string;
  actual_result: string;
  environment: string;
  severity: string;
  priority: string;
}

/**
 * Pre-fill a bug from a case row: manual steps or the request line, the
 * expected result, and what actually happened (reason, error, or HTTP status).
 *
 * @param row - The case in the run.
 * @param testCase - The case snapshot or live case, when known.
 * @param runName - Run name, used as the environment hint.
 * @returns Editable bug fields.
 */
export function bugDraftFromRow(row: RunCaseRow, testCase: TestCase | undefined, runName: string): BugDraft {
  const reason = row.verdict?.failure_reason?.trim() || '';
  const auto = row.automated;
  const steps = testCase?.case_kind === 'general'
    ? (testCase.manual_steps || []).map((step, index) => `${index + 1}. ${step}`).join('\n')
    : testCase?.is_flow
      ? (testCase.steps || []).map((step, index) => `${index + 1}. ${step.endpoint?.method || ''} ${step.endpoint?.url || step.endpoint?.name || ''}`.trim()).join('\n')
      : testCase?.request ? `${testCase.request.method} ${testCase.request.url}` : '';
  const expected = testCase?.case_kind === 'general' ? (testCase.expected_result || '').trim() : testCase?.expected_status ? `HTTP ${testCase.expected_status}` + (testCase.expected_body_contains ? `, body contains "${testCase.expected_body_contains}"` : '') : '';
  const actualParts = [
    reason,
    auto?.error ? String(auto.error) : '',
    typeof auto?.http_status === 'number' ? `HTTP ${auto.http_status}` : '',
  ].filter(Boolean);
  const summaryLine = reason.split('\n')[0]
    || (auto?.error ? String(auto.error).split('\n')[0] : '')
    || (testCase?.expected_status && typeof auto?.http_status === 'number' && auto.http_status !== testCase.expected_status
      ? `expected HTTP ${testCase.expected_status}, got ${auto.http_status}` : '');
  return {
    title: summaryLine ? `${row.name}: ${summaryLine.slice(0, 90)}` : `${row.name} fails`,
    description: `Found in run "${runName}".`,
    steps_to_reproduce: steps,
    expected_result: expected || testCase?.description || '',
    actual_result: actualParts.join('\n'),
    environment: '',
    severity: 'Major',
    priority: 'Medium',
  };
}

/**
 * Delete one test run. Bugs logged from it are kept and marked as from a deleted run.
 *
 * @param projectId - Owning project.
 * @param runId - Run to delete.
 * @returns How many linked bugs were marked.
 */
export async function deleteExecutionRun(projectId: string, runId: string): Promise<{ bugs_updated: number }> {
  return api.delete<{ deleted: boolean; id: string; bugs_updated: number }>(
    '/api/v1/projects/' + encodeURIComponent(projectId) + '/test-execution-runs/' + encodeURIComponent(runId),
  );
}
