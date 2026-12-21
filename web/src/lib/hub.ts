// Typed calls for project briefs and the Knowledge Hub.
//
// Briefs and Hub pages are one entity in the backend: both the /brief-scopes and
// the /knowledge-hub routes read and write project_brief_scopes plus
// project_brief_versions. This module therefore exposes a single set of
// functions, and the UI presents one surface rather than two lookalike ones.

import { ApiError, api, LLM_TIMEOUT_MS } from '@/lib/api';
import type { BriefScope, BriefVersion, HubDraftResponse, SectionDiff } from '@/types/api';

/** Delay between status checks while a Knowledge Hub draft job is running. */
const HUB_DRAFT_POLL_INTERVAL_MS = 30_000;

/** Base path for one project. */
function base(projectId: string): string {
  return '/api/v1/projects/' + encodeURIComponent(projectId);
}

/**
 * List the project overview plus every feature and microservice brief.
 *
 * @param projectId - Owning project.
 * @returns Briefs ordered project, feature, microservice.
 */
export async function listBriefs(projectId: string): Promise<BriefScope[]> {
  const rows = await api.get<BriefScope[]>(base(projectId) + '/brief-scopes');
  return Array.isArray(rows) ? rows : [];
}

/**
 * Create a named feature or microservice brief.
 *
 * The project overview is created with the project itself, so the backend
 * rejects it here with 422 and this function only offers the two real kinds.
 *
 * @param projectId - Owning project.
 * @param scopeType - Feature or microservice.
 * @param name - Display name, unique per scope type.
 * @returns The created brief.
 */
export async function createBrief(
  projectId: string, scopeType: 'feature' | 'microservice', name: string,
): Promise<BriefScope> {
  return api.post<BriefScope>(base(projectId) + '/brief-scopes', {
    scope_type: scopeType,
    name: name.trim(),
  });
}

/**
 * List immutable versions of one brief.
 *
 * @param projectId - Owning project.
 * @param scopeId - Brief whose versions are wanted.
 * @returns Versions, newest first.
 */
export async function listBriefVersions(projectId: string, scopeId: string): Promise<BriefVersion[]> {
  const rows = await api.get<BriefVersion[]>(
    base(projectId) + '/brief-scopes/' + encodeURIComponent(scopeId) + '/versions',
  );
  return Array.isArray(rows) ? rows : [];
}

/**
 * Append a reviewed version and make it current.
 *
 * @param projectId - Owning project.
 * @param scopeId - Brief receiving the version.
 * @param content - Full rewritten Markdown.
 * @param sourceThreadId - Chat thread the content came from, when any.
 * @returns The new version.
 */
export async function saveBriefVersion(
  projectId: string, scopeId: string, content: string, sourceThreadId?: string | null,
): Promise<BriefVersion> {
  return api.post<BriefVersion>(
    base(projectId) + '/brief-scopes/' + encodeURIComponent(scopeId) + '/versions',
    { content, source_thread_id: sourceThreadId || null },
  );
}

/**
 * Make an older version current again without deleting newer ones.
 *
 * @param projectId - Owning project.
 * @param scopeId - Brief whose version is restored.
 * @param versionId - Version to restore.
 * @returns The restored version.
 */
export async function restoreBriefVersion(
  projectId: string, scopeId: string, versionId: string,
): Promise<BriefVersion> {
  return api.post<BriefVersion>(
    base(projectId)
      + '/knowledge-hub/pages/' + encodeURIComponent(scopeId)
      + '/versions/' + encodeURIComponent(versionId) + '/restore',
    {},
  );
}

/**
 * Replace the microservice pages linked to one feature page.
 *
 * @param projectId - Owning project.
 * @param featureId - Feature page owning the links.
 * @param microserviceIds - Microservice page IDs to associate.
 * @returns The stored association list.
 */
export async function linkFeatureServices(
  projectId: string, featureId: string, microserviceIds: string[],
): Promise<{ feature_scope_id: string; microservice_scope_ids: string[] }> {
  return api.put(
    base(projectId)
      + '/knowledge-hub/features/' + encodeURIComponent(featureId) + '/microservices',
    { microservice_scope_ids: microserviceIds },
  );
}

/**
 * Diff two saved versions of one page by Markdown section.
 *
 * @param projectId - Owning project.
 * @param scopeId - Page whose versions are compared.
 * @param fromVersionId - Older version.
 * @param toVersionId - Newer version.
 * @returns Section diffs for the sidebar or modal.
 */
export async function compareVersions(
  projectId: string, scopeId: string, fromVersionId: string, toVersionId: string,
): Promise<{ from_version_id: string; to_version_id: string; section_diffs: SectionDiff[] }> {
  return api.post(
    base(projectId)
      + '/knowledge-hub/pages/' + encodeURIComponent(scopeId) + '/compare',
    { from_version_id: fromVersionId, to_version_id: toVersionId },
  );
}

/** Read one persisted draft job without holding a request open during model work. */
export async function getHubDraftJob(projectId: string, jobId: string): Promise<HubDraftJob> {
  return api.get<HubDraftJob>(
    base(projectId) + '/knowledge-draft-jobs/' + encodeURIComponent(jobId),
    { redirectOnUnauthorized: false },
  );
}

/** Start a persisted refresh of the consolidated project-wide knowledge page. */
export async function startProjectRollupJob(projectId: string): Promise<HubDraftJob> {
  return api.post<HubDraftJob>(
    base(projectId) + '/knowledge-hub/project-rollup-jobs', {},
    { redirectOnUnauthorized: false },
  );
}

/** Read one persisted project roll-up draft job. */
export async function getProjectRollupJob(projectId: string, jobId: string): Promise<HubDraftJob> {
  return api.get<HubDraftJob>(
    base(projectId) + '/knowledge-hub/project-rollup-jobs/' + encodeURIComponent(jobId),
    { redirectOnUnauthorized: false },
  );
}

/** Submit one long-running draft and poll its short status endpoint. */
export async function startHubDraftJob(
  projectId: string,
  threadId: string,
  scopeIds: string[],
): Promise<HubDraftJob> {
  return api.post<HubDraftJob>(
    base(projectId)
      + '/chat/threads/' + encodeURIComponent(threadId) + '/knowledge-draft-jobs',
    { scope_ids: scopeIds },
    { redirectOnUnauthorized: false },
  );
}

/** Poll a persisted Hub draft until it completes or returns a terminal error. */
export async function pollHubDraftJob(
  projectId: string,
  jobId: string,
  mode: 'chat' | 'rollup' = 'chat',
  signal?: AbortSignal,
): Promise<HubDraftResponse> {
  let connectionFailures = 0;
  while (true) {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason || new DOMException('Polling cancelled.', 'AbortError'));
        return;
      }
      const timer = window.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, HUB_DRAFT_POLL_INTERVAL_MS);
      const onAbort = () => {
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(signal?.reason || new DOMException('Polling cancelled.', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    let job: HubDraftJob;
    try {
      job = mode === 'rollup'
        ? await getProjectRollupJob(projectId, jobId)
        : await getHubDraftJob(projectId, jobId);
      connectionFailures = 0;
    } catch (caught) {
      if (caught instanceof ApiError && (caught.status === 0 || caught.status === 503)) {
        connectionFailures += 1;
        if (connectionFailures <= 6) continue;
        throw new Error('Could not reconnect to the draft job. It may still be running; select Resume draft to check again.');
      }
      throw caught;
    }
    if (job.status === 'succeeded' && job.result) return job.result;
    if (job.status === 'failed') throw new HubDraftJobFailed(job.error || 'Knowledge draft preparation failed.');
  }
}

/** Identify a terminal failed job so the UI can clear its resumable job ID. */
export class HubDraftJobFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HubDraftJobFailed';
  }
}

/** Public status and result returned by the persisted Hub drafting job API. */
export interface HubDraftJob {
  id: string;
  project_id: string;
  mode: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  result?: HubDraftResponse | null;
  error?: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Save reviewed drafts as immutable versions in one operation.
 *
 * @param projectId - Owning project.
 * @param threadId - Thread the drafts came from.
 * @param draftEventId - Draft event ID, so the review is auditable.
 * @param pages - Reviewed page content, one entry per page.
 * @returns The saved versions.
 */
export async function saveHubDraft(
  projectId: string,
  threadId: string | null,
  draftEventId: string | null,
  pages: Array<{ scope_id: string; content: string; source_snapshot?: Record<string, unknown> }>,
): Promise<{ versions: BriefVersion[] }> {
  return api.post(
    base(projectId) + '/knowledge-hub/updates',
    {
      source_thread_id: threadId,
      draft_event_id: draftEventId,
      pages,
    },
  );
}


/**
 * Draft a consolidated brief for one scope from a chat thread.
 *
 * Unlike draftFromThread, which proposes an update to an existing page, this
 * writes a whole brief from the discussion and is used to create a new scope.
 *
 * @param projectId - Owning project.
 * @param threadId - Thread holding the discussion.
 * @param scopeId - Existing scope to consolidate, when one is chosen.
 * @param newScopeType - Kind of scope to create when no scope is chosen.
 * @param newScopeName - Name of the scope to create.
 * @param signal - Optional abort signal.
 * @returns The resolved scope, the draft Markdown, and its source thread.
 */
export async function draftBriefFromThread(
  projectId: string,
  threadId: string,
  scopeId: string | null,
  newScopeType: 'feature' | 'microservice' | null,
  newScopeName: string | null,
  signal?: AbortSignal,
): Promise<{ scope: BriefScope; draft: string; source_thread_id: string }> {
  return api.post(
    base(projectId) + '/chat/threads/' + encodeURIComponent(threadId) + '/brief-draft',
    {
      scope_id: scopeId,
      create_scope_type: scopeId ? null : newScopeType,
      create_scope_name: scopeId ? null : newScopeName,
    },
    { timeoutMs: LLM_TIMEOUT_MS, signal },
  );
}
