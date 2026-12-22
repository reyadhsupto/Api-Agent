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
  newGeneralCaseCollectionId: string;
  projectChatThreadId: string | null;
  briefScopeIds: string[];
  coverage: 'changed' | 'full';
}

/**
 * Fetch all generation history because older generated collections can still
 * be valid revision sources. Uses the summary view: full records carry
 * prompts and responses that can total many megabytes, which made this list
 * exceed the request timeout on larger projects.
 *
 * @param projectId - Owning project.
 * @param limit - Records to request.
 * @returns Activities and their true total.
 */
export async function listActivities(
  projectId: string, pageSize = 500,
): Promise<{ activities: GenerationActivity[]; total: number }> {
  const path = '/api/v1/projects/' + encodeURIComponent(projectId) + '/generation-activity';
  const first = await api.get<{ activities?: GenerationActivity[]; total?: number }>(
    path + '?view=summary&limit=' + String(pageSize) + '&offset=0',
  );
  const total = Number(first?.total ?? first?.activities?.length ?? 0);
  const activities = Array.isArray(first?.activities) ? [...first.activities] : [];
  const pages = await Promise.all(
    Array.from(
      { length: Math.ceil(Math.max(0, total - activities.length) / pageSize) },
      (_, index) => {
        const offset = activities.length + index * pageSize;
        return api.get<{ activities?: GenerationActivity[] }>(
          path + '?view=summary&limit=' + String(pageSize) + '&offset=' + String(offset),
        );
      },
    ),
  );
  pages.forEach((page) => {
    if (Array.isArray(page?.activities)) activities.push(...page.activities);
  });
  return { activities, total };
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
    new_general_case_collection_id: input.newGeneralCaseCollectionId || null,
    project_chat_thread_id: input.projectChatThreadId,
    project_brief_scope_ids: input.briefScopeIds,
    knowledge_coverage: input.coverage,
  });
}
