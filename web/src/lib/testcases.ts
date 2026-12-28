// Backend calls and small derivations used by the Test Cases workspace.

import { api, apiDownload, LLM_TIMEOUT_MS } from '@/lib/api';
import type {
  ExecutionResult, GenerationResponse, SavedRequest, TestCase,
} from '@/types/api';

/** Badge tone names shared by status chips across the workspace. */
export type OutcomeTone = 'ok' | 'bad' | 'warn' | 'info' | 'neutral';

/**
 * Map an execution, run, or activity status to one badge tone.
 *
 * Passed is green, failed is red, an execution error (the case could not run)
 * and any state waiting on a person are amber, in-flight work is blue, and
 * everything else stays neutral. Keep every status chip on this mapping so the
 * same word never changes colour between pages.
 *
 * @param status - Backend status string, in any case; underscores and spaces are accepted.
 * @returns Badge tone for the status.
 */
export function outcomeTone(status: string | null | undefined): OutcomeTone {
  const value = String(status || '').toLowerCase().replace(/\s+/g, '_');
  if (['passed', 'pass', 'succeeded', 'success', 'completed', 'ok'].includes(value)) return 'ok';
  if (['failed', 'fail', 'failure'].includes(value)) return 'bad';
  if (['error', 'errored', 'waiting_manual', 'superseded', 'flaky', 'blocked'].includes(value)) return 'warn';
  if (['running', 'queued', 'in_progress', 'processing'].includes(value)) return 'info';
  return 'neutral';
}

/** Solid fill classes for status stripes and progress bars, keyed by tone. */
export const OUTCOME_FILL: Record<OutcomeTone, string> = {
  ok: 'bg-ok',
  bad: 'bg-bad',
  warn: 'bg-warn',
  info: 'bg-info',
  neutral: 'bg-transparent',
};

/** Inputs collected by the generation panel. */
export interface GenerationInput {
  mode: 'Single' | 'General' | 'Flow';
  endpoints: SavedRequest[];
  exampleIds: string[];
  requirements: string;
  projectId: string;
  threadId: string | null;
  briefScopeIds: string[];
  coverage: 'changed' | 'full';
  generalCollectionId?: string | null;
  generalCollectionName?: string | null;
  /** Test case collection that receives Single and Flow cases; empty for none. */
  testCollectionId?: string | null;
}

/**
 * Submit a project-scoped background job and poll until completion.
 */
export async function submitProjectJob(
  projectId: string,
  mode: 'Single' | 'General' | 'Flow' | 'Revision' | 'FollowUp',
  payload: Record<string, unknown>,
): Promise<GenerationResponse> {
  const route = '/api/v1/projects/' + projectId + '/test-case-generation-jobs';
  const job = await api.post<{ id: string; status: string }>(route, { mode, payload });
  const jobRoute = route + '/' + job.id;
  while (true) {
    await new Promise((resolve) => window.setTimeout(resolve, 5000));
    const status = await api.get<{
      status: 'queued' | 'running' | 'succeeded' | 'failed';
      result?: GenerationResponse | null;
      error?: string | null;
    }>(jobRoute);
    if (status.status === 'succeeded' && status.result) return status.result;
    if (status.status === 'succeeded') {
      // Results are cleared after the retention period; the saved cases remain.
      throw new Error('This job finished, but its result is no longer stored. Open Test Cases to see what it saved.');
    }
    if (status.status === 'failed') {
      throw new Error(status.error || 'Background job failed. See Generation Activity for details.');
    }
  }
}

/**
 * Call the generation route that matches the selected mode.
 *
 * @param input - Ordered requests, examples, requirements, and context.
 * @returns Generated cases plus any clarification or coverage payload.
 */
export async function generateCases(input: GenerationInput): Promise<GenerationResponse> {
  const context = {
    project_id: input.projectId,
    business_requirements: input.requirements.trim() || null,
    example_test_case_ids: input.exampleIds,
    project_chat_thread_id: input.threadId,
    project_brief_scope_ids: input.briefScopeIds,
    knowledge_coverage: input.coverage,
  };

  const payload = input.mode === 'Flow'
    ? {
        ...context,
        endpoint_ids: input.endpoints.map((item) => item.id),
        ...(input.projectId ? {} : { endpoints: input.endpoints }),
        test_collection_id: input.testCollectionId || null,
      }
    : {
      ...context,
      mode: input.mode,
      ...(input.projectId
        ? { endpoint_ids: input.endpoints.map((item) => item.id) }
        : { endpoints: input.endpoints }),
      parsed_curl: input.mode === 'Single' && !input.projectId ? input.endpoints[0] : null,
      source_endpoint_id: input.mode === 'Single' ? input.endpoints[0]?.id : null,
      case_collection_id: input.generalCollectionId || null,
      case_collection_name: input.generalCollectionName || null,
      test_collection_id: input.mode === 'Single' ? input.testCollectionId || null : null,
    };

  // Project jobs return immediately; polling avoids keeping the browser, Next.js
  // route handler, and reverse proxy open during a slow model response.
  if (input.projectId) {
    return submitProjectJob(input.projectId, input.mode, payload);
  }

  const route = input.mode === 'Flow'
    ? '/api/v1/test-cases/generate-flow'
    : '/api/v1/test-cases/generate';
  return api.post<GenerationResponse>(route, payload, { timeoutMs: LLM_TIMEOUT_MS });
}

/**
 * Answer the questions asked by a prior generation.
 *
 * @param projectId - Project that owns the activity.
 * @param activityId - Generation activity being refined.
 * @param answers - Question identifier to answer text.
 * @returns The refined generation envelope.
 */
export async function answerClarifications(
  projectId: string, activityId: string, answers: Record<string, string>,
): Promise<GenerationResponse> {
  return submitProjectJob(projectId, 'FollowUp', {
    source_activity_id: activityId,
    answers,
  });
}

/**
 * Execute one saved case with its current assertion edits.
 *
 * @param projectId - Owning project.
 * @param testCase - Case to send, including edited assertions.
 * @returns Execution result with request, response, and assertion detail.
 */
/** Latest outcome per test case: its status and when it last ran. */
export interface CaseOutcomes {
  statuses: Record<string, string>;
  lastRunAt: Record<string, string>;
}

/**
 * Latest execution status and run time per test case, without full execution records.
 *
 * @param projectId - Owning project.
 * @returns Status and last-run maps keyed by case id.
 */
export async function fetchCaseOutcomes(projectId: string): Promise<CaseOutcomes> {
  const result = await api.get<{ statuses?: Record<string, string>; last_run_at?: Record<string, string> }>(
    `/api/v1/projects/${encodeURIComponent(projectId)}/case-status`,
  );
  const statuses = result && typeof result.statuses === 'object' && result.statuses ? result.statuses : {};
  const lastRunAt = result && typeof result.last_run_at === 'object' && result.last_run_at ? result.last_run_at : {};
  return { statuses, lastRunAt };
}

/** Latest execution status per test case (`{caseId: status}`), without full execution records. */
export async function fetchCaseStatuses(projectId: string): Promise<Record<string, string>> {
  return (await fetchCaseOutcomes(projectId)).statuses;
}

export async function executeCase(projectId: string, testCase: TestCase, files: Record<string, File> = {}): Promise<ExecutionResult> {
  const assertions = testCase.case_kind === 'general' ? {} : testCase.assertions;
  const payload = {
    test_case_id: testCase.id,
    project_id: projectId,
    test_case: testCase,
    assertions,
  };
  if (Object.keys(files).length === 0) {
    return api.post<ExecutionResult>('/api/v1/test-cases/execute', payload, { timeoutMs: LLM_TIMEOUT_MS });
  }
  const form = new FormData();
  form.append('request', JSON.stringify(payload));
  for (const [fieldId, file] of Object.entries(files)) form.append('upload_' + fieldId, file, file.name);
  return api.post<ExecutionResult>('/api/v1/test-cases/execute/multipart', form, { timeoutMs: LLM_TIMEOUT_MS });
}

/**
 * Record a manual outcome for a requirements-only general case.
 *
 * @param projectId - Owning project.
 * @param testCaseId - General case identifier.
 * @param status - Recorded outcome.
 * @param failureReason - Required detail when the outcome is failed.
 * @returns The updated case summary from the route.
 */
export async function recordManualOutcome(
  projectId: string, testCaseId: string, status: 'passed' | 'failed', failureReason = '',
): Promise<ExecutionResult> {
  return api.post<ExecutionResult>(
    '/api/v1/projects/' + projectId + '/test-cases/' + testCaseId + '/manual-result',
    { status, failure_reason: failureReason },
  );
}

/**
 * Persist a selection of cases into the project.
 *
 * @param projectId - Owning project.
 * @param testCases - Cases to upsert.
 * @returns Saved count.
 */
export async function saveCases(projectId: string, testCases: TestCase[]): Promise<{ count?: number }> {
  return api.post('/api/v1/projects/' + projectId + '/test-cases/save', { test_cases: testCases });
}

/**
 * Delete one case from the project.
 *
 * @param projectId - Owning project.
 * @param testCaseId - Case to delete.
 */
export async function deleteCase(projectId: string, testCaseId: string): Promise<void> {
  await api.delete(
    '/api/v1/projects/' + projectId + '/test-cases/' + testCaseId,
  );
}

/** Where exported execution results come from. */
export type ExportResults = 'none' | 'latest' | 'run';

/** Cases, columns and results source for a CSV export. */
export interface CaseExportOptions {
  /** Cases to export in this order; null exports every case. */
  caseIds: string[] | null;
  /** Column keys, as listed by EXPORT_COLUMNS. */
  columns: string[];
  results: ExportResults;
  runId?: string | null;
}

/**
 * Download a CSV of the chosen cases and columns, optionally with results.
 *
 * @param projectId - Owning project.
 * @param options - Cases, columns and results source.
 * @returns The CSV blob and filename.
 */
export async function exportCasesCsv(
  projectId: string, options: CaseExportOptions,
): Promise<{ blob: Blob; filename: string }> {
  return apiDownload(
    '/api/v1/projects/' + encodeURIComponent(projectId) + '/test-cases/export',
    'test-cases-' + projectId + '.csv',
    {
      case_ids: options.caseIds,
      columns: options.columns,
      results: options.results,
      run_id: options.results === 'run' ? options.runId || null : null,
    },
  );
}
