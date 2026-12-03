// Typed calls for reusable test runs, which the UI presents as test suites.

import { api } from '@/lib/api';
import type { TestRun } from '@/types/api';

/** Base path for one project's runs. */
function base(projectId: string): string {
  return '/api/v1/projects/' + encodeURIComponent(projectId) + '/test-runs';
}

/**
 * List every named run in the project.
 *
 * @param projectId - Owning project.
 * @returns Runs ordered by most recently updated.
 */
export async function listRuns(projectId: string): Promise<TestRun[]> {
  const rows = await api.get<TestRun[]>(base(projectId));
  return Array.isArray(rows) ? rows : [];
}

/**
 * Create a named run from an ordered case selection.
 *
 * @param projectId - Owning project.
 * @param name - Run name, unique within the project.
 * @param caseIds - Case IDs in execution order.
 * @returns The saved run.
 */
export async function createRun(
  projectId: string, name: string, caseIds: string[],
): Promise<TestRun> {
  return api.post<TestRun>(base(projectId), { name: name.trim(), case_ids: caseIds });
}

/**
 * Replace a run's name and ordered case selection.
 *
 * @param projectId - Owning project.
 * @param runId - Run to update.
 * @param name - Replacement name.
 * @param caseIds - Replacement ordered case IDs.
 * @returns The updated run.
 */
export async function updateRun(
  projectId: string, runId: string, name: string, caseIds: string[],
): Promise<TestRun> {
  return api.put<TestRun>(base(projectId) + '/' + encodeURIComponent(runId), {
    name: name.trim(),
    case_ids: caseIds,
  });
}

/**
 * Delete one run without touching the cases it referenced.
 *
 * @param projectId - Owning project.
 * @param runId - Run to delete.
 */
export async function deleteRun(projectId: string, runId: string): Promise<void> {
  await api.delete(base(projectId) + '/' + encodeURIComponent(runId));
}
