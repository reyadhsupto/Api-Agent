// Typed calls for creating a release revision of a project's saved cases.

import { api } from '@/lib/api';
import { submitProjectJob } from '@/lib/testcases';
import type { GenerationActivity, GenerationResponse } from '@/types/api';

/** Inputs collected by the revision dialog. */
export interface RevisionInput {
  sourceActivityId: string;
  baselineCaseIds: string[];
  releaseLabel: string;
  releaseNotes: string;
  endpointIds: string[];
  keepUnchangedCaseIds: string[];
  projectChatThreadId: string | null;
  briefScopeIds: string[];
  coverage: 'changed' | 'full';
}

/**
 * Fetch generation history, which is the only source of revision baselines.
 *
 * The route pages, so this asks for a generous page rather than every record;
 * a revision baseline is chosen from one action and older actions rarely matter.
 *
 * @param projectId - Owning project.
 * @param limit - Records to request.
 * @returns Activities and their true total.
 */
export async function listActivities(
  projectId: string, limit = 200,
): Promise<{ activities: GenerationActivity[]; total: number }> {
  const payload = await api.get<{ activities?: GenerationActivity[]; total?: number }>(
    '/api/v1/projects/' + encodeURIComponent(projectId)
      + '/generation-activity?limit=' + String(limit) + '&offset=0',
  );
  return {
    activities: Array.isArray(payload?.activities) ? payload.activities : [],
    total: Number(payload?.total ?? 0),
  };
}

/**
 * Ask the backend to generate a complete new release revision.
 *
 * @param projectId - Owning project.
 * @param input - Source action, baseline, scope, and release notes.
 * @returns The generated revision cases.
 */
export async function createRevision(
  projectId: string, input: RevisionInput,
): Promise<GenerationResponse> {
  return submitProjectJob(projectId, 'Revision', {
    source_activity_id: input.sourceActivityId,
    baseline_case_ids: input.baselineCaseIds,
    release_label: input.releaseLabel.trim(),
    release_notes: input.releaseNotes,
    endpoint_ids: input.endpointIds,
    keep_unchanged_case_ids: input.keepUnchangedCaseIds,
    project_chat_thread_id: input.projectChatThreadId,
    project_brief_scope_ids: input.briefScopeIds,
    knowledge_coverage: input.coverage,
  });
}
