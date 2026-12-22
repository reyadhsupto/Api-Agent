'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';

import DiffView from '@/components/ui/DiffView';
import Markdown from '@/components/ui/Markdown';
import LoadingModal, { TaskProgressStatus } from '@/components/layout/LoadingModal';
import { ApiError } from '@/lib/api';
import { isSigningOut } from '@/lib/session';
import {
  Badge, Button, Checkbox, EmptyState, Field, Input, Modal, Notice, Select,
  Spinner, Tabs, Textarea, cx,
} from '@/components/ui/primitives';
import { formatCount, formatTimestamp, relativeTime, shortId } from '@/lib/format';
import {
  compareVersions, createBrief, HubDraftJobFailed, linkFeatureServices, listBriefs, listBriefVersions,
  pollHubDraftJob, startHubDraftJob, startProjectRollupJob,
  restoreBriefVersion, saveBriefVersion, saveHubDraft,
} from '@/lib/hub';
import type {
  BriefScope, BriefVersion, ChatThread, HubDraftPage, HubDraftResponse, SectionDiff,
} from '@/types/api';

/** One page kind label for the scope chip. */
const SCOPE_LABEL: Record<string, string> = {
  project: 'Project',
  feature: 'Feature',
  microservice: 'Service',
};
const RESUME_DRAFT_STORAGE_PREFIX = 'aa-resume-hub-draft:';

/**
 * Render one brief page card in the list.
 *
 * @param props - Page, selection state, and actions.
 * @returns Page row.
 */
/**
 * Render the project briefs and Knowledge Hub workspace.
 *
 * Both surfaces are the same backend entity, so this panel is the single place
 * pages are read, edited, versioned, restored, linked, and drafted from chat.
 *
 * @param props - Owning project and the project's chat threads.
 * @returns Hub panel element.
 */
export default function KnowledgeHubPanel({
  projectId,
  threads,
}: {
  projectId: string;
  threads: ChatThread[];
}) {
  const router = useRouter();
  const [pages, setPages] = useState<BriefScope[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [openScopeId, setOpenScopeId] = useState<string | null>(null);
  const [tab, setTab] = useState<'current' | 'history'>('current');
  const [versions, setVersions] = useState<BriefVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);

  const [editText, setEditText] = useState<string | null>(null);
  const [previewEdit, setPreviewEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [progressVisible, setProgressVisible] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [createType, setCreateType] = useState<'feature' | 'microservice'>('feature');
  const [createName, setCreateName] = useState('');

  const [linkIds, setLinkIds] = useState<string[]>([]);

  const [draftOpen, setDraftOpen] = useState(false);
  const [draftMode, setDraftMode] = useState<'chat' | 'rollup'>('chat');
  const [sessionExpired, setSessionExpired] = useState(false);
  const [draftThreadId, setDraftThreadId] = useState('');
  const [draftScopeIds, setDraftScopeIds] = useState<string[]>([]);
  const [draftJobId, setDraftJobId] = useState<string | null>(null);
  const [draftResult, setDraftResult] = useState<HubDraftResponse | null>(null);
  const [draftInclude, setDraftInclude] = useState<Record<string, boolean>>({});
  const [draftBodies, setDraftBodies] = useState<Record<string, string>>({});

  const [compareFrom, setCompareFrom] = useState('');
  const [compareTo, setCompareTo] = useState('');
  const [compareDiffs, setCompareDiffs] = useState<SectionDiff[] | null>(null);

  const activePage = useMemo(
    () => pages.find((item) => item.id === openScopeId) || null,
    [pages, openScopeId],
  );

  const services = pages.filter((item) => item.scope_type === 'microservice');
  const overview = pages.find((item) => item.scope_type === 'project') || null;

  /**
   * Reload every page in the project.
   */
  const load = useCallback(async (): Promise<void> => {
    if (!projectId) {
      setPages([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setPages(await listBriefs(projectId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load Knowledge Hub pages');
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  // Reload when the project changes.
  useEffect(() => {
    void load();
  }, [load]);

  // Restore the selected thread and pages after sign-in so the user can retry.
  useEffect(() => {
    if (!projectId) return;
    const key = RESUME_DRAFT_STORAGE_PREFIX + projectId;
    try {
      const raw = window.sessionStorage.getItem(key);
      if (!raw) return;
      const saved: unknown = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return;
      const value = saved as { threadId?: unknown; scopeIds?: unknown; jobId?: unknown; mode?: unknown };
      const mode = value.mode === 'rollup' ? 'rollup' : 'chat';
      if (!Array.isArray(value.scopeIds)) return;
      const scopeIds = value.scopeIds.filter((id): id is string => typeof id === 'string');
      if (mode === 'chat' && (typeof value.threadId !== 'string' || !scopeIds.length)) return;
      setDraftThreadId(typeof value.threadId === 'string' ? value.threadId : '');
      setDraftMode(mode);
      setDraftScopeIds(scopeIds);
      setDraftJobId(typeof value.jobId === 'string' ? value.jobId : null);
      setDraftOpen(true);
    } catch {
      // If storage is unavailable or malformed, the user can select the context again.
    }
  }, [projectId]);

  /**
   * Reload versions for one page.
   *
   * @param scopeId - Page whose history is wanted.
   */
  const loadVersions = useCallback(async (scopeId: string): Promise<void> => {
    setVersionsLoading(true);
    setError(null);
    try {
      const rows = await listBriefVersions(projectId, scopeId);
      const sorted = [...rows].sort((left, right) => (
        Number(right.version_number) - Number(left.version_number)
      ));
      setVersions(sorted);
      setLinkIds(pages.find((item) => item.id === scopeId)?.microservice_scope_ids || []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load page history');
    } finally {
      setVersionsLoading(false);
    }
  }, [pages, projectId]);

  /**
   * Open one page at its current version.
   *
   * @param scope - Page to open.
   */
  function openPage(scope: BriefScope): void {
    setOpenScopeId(scope.id);
    setTab('current');
    setEditText(null);
    setPreviewEdit(true);
    setCompareDiffs(null);
    setCompareFrom('');
    setCompareTo('');
    void loadVersions(scope.id);
  }

  /**
   * Save edited Markdown as a new immutable version.
   *
   * @param content - Reviewed page body.
   * @param sourceThreadId - Thread the content came from, when known.
   */
  async function saveContent(content: string, sourceThreadId?: string | null): Promise<void> {
    if (!activePage) return;
    setBusy(true);
    setError(null);
    try {
      await saveBriefVersion(projectId, activePage.id, content, sourceThreadId || null);
      setEditText(null);
      setPreviewEdit(true);
      await load();
      await loadVersions(activePage.id);
      setTab('current');
      setNotice('Saved version v' + String(Number(activePage.current_version_number || 0) + 1) + ' for ' + activePage.name + '.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the Knowledge Hub page');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Create one feature or microservice page.
   */
  async function createPage(): Promise<void> {
    if (!createName.trim()) {
      setError('Enter a page name.');
      return;
    }
    setBusy(true);
    setDrafting(true);
    setProgressVisible(true);
    setError(null);
    try {
      const created = await createBrief(projectId, createType, createName);
      setCreateName('');
      setCreateOpen(false);
      await load();
      setNotice('Created ' + createType + ' page ' + created.name + '.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create the page');
    } finally {
      setDrafting(false);
      setBusy(false);
    }
  }

  /**
   * Persist the microservice links chosen for the open feature page.
   */
  async function saveLinks(): Promise<void> {
    if (!activePage) return;
    setBusy(true);
    setError(null);
    try {
      await linkFeatureServices(projectId, activePage.id, linkIds);
      await load();
      setNotice('Linked ' + formatCount(linkIds.length, 'microservice page') + ' to ' + activePage.name + '.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the page links');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Restore one older version as the new current version.
   *
   * @param version - Version to restore.
   */
  async function restoreVersion(version: BriefVersion): Promise<void> {
    if (!activePage) return;
    setBusy(true);
    setError(null);
    try {
      await restoreBriefVersion(projectId, activePage.id, version.id);
      await load();
      await loadVersions(activePage.id);
      setNotice('Restored v' + String(version.version_number) + ' as the current version of ' + activePage.name + '.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not restore the version');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Compare two saved versions of the open page.
   */
  async function compareSelected(): Promise<void> {
    if (!activePage || !compareFrom || !compareTo) {
      setError('Choose both versions to compare.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await compareVersions(projectId, activePage.id, compareFrom, compareTo);
      setCompareDiffs(result.section_diffs || []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not compare the versions');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Ask the model to propose updates to the selected pages from a thread.
   */
  async function prepareDraft(): Promise<void> {
    if (draftMode === 'chat' && (!draftThreadId || draftScopeIds.length === 0)) {
      setError('Choose a chat thread and at least one page to update.');
      return;
    }
    setBusy(true);
    setDrafting(true);
    setProgressVisible(true);
    setError(null);
    setSessionExpired(false);
    let activeJobId = draftJobId;
    try {
      if (!activeJobId) {
        setDraftResult(null);
        const job = draftMode === 'rollup'
          ? await startProjectRollupJob(projectId)
          : await startHubDraftJob(projectId, draftThreadId, draftScopeIds);
        activeJobId = job.id;
        setDraftJobId(activeJobId);
        window.sessionStorage.setItem(
          RESUME_DRAFT_STORAGE_PREFIX + projectId,
          JSON.stringify({ threadId: draftThreadId, scopeIds: draftScopeIds, jobId: activeJobId, mode: draftMode }),
        );
      }
      const result = await pollHubDraftJob(projectId, activeJobId, draftMode);
      const include: Record<string, boolean> = {};
      const bodies: Record<string, string> = {};
      const drafts: HubDraftPage[] = Array.isArray(result?.pages) ? result.pages : [];
      drafts.forEach((item) => {
        include[item.scope_id] = true;
        bodies[item.scope_id] = String(item.draft || '');
      });
      setDraftInclude(include);
      setDraftBodies(bodies);
      setDraftResult({ ...result, pages: drafts });
      setDraftJobId(null);
      window.sessionStorage.removeItem(RESUME_DRAFT_STORAGE_PREFIX + projectId);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        if (isSigningOut()) return;
        setSessionExpired(true);
        setError(null);
        try {
          window.sessionStorage.setItem(
            RESUME_DRAFT_STORAGE_PREFIX + projectId,
            JSON.stringify({ threadId: draftThreadId, scopeIds: draftScopeIds, jobId: activeJobId, mode: draftMode }),
          );
          window.sessionStorage.setItem(
            'aa-auth-error',
            'Your session expired while preparing the Knowledge Hub draft. Sign in, then retry the draft.',
          );
        } catch {
          // Recovery can still proceed; the user may need to reselect the context.
        }
        return;
      }
      if (caught instanceof HubDraftJobFailed) {
        setDraftJobId(null);
        window.sessionStorage.removeItem(RESUME_DRAFT_STORAGE_PREFIX + projectId);
      }
      setError(caught instanceof Error ? caught.message : 'Could not prepare an update from the thread');
    } finally {
      setBusy(false);
      setDrafting(false);
      setProgressVisible(false);
    }
  }

  /**
   * Save the reviewed drafts as immutable versions.
   */
  async function saveDrafts(): Promise<void> {
    if (!draftResult) return;
    const pagesToSave = (draftResult.pages || [])
      .filter((item) => draftInclude[item.scope_id])
      .map((item) => ({ scope_id: item.scope_id, content: String(draftBodies[item.scope_id] ?? item.draft ?? '') }))
      .filter((item) => item.content.trim());
    if (pagesToSave.length === 0) {
      setError('Include at least one page with content to save.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const reviewedPages = pagesToSave.map((page) => ({
        ...page,
        source_snapshot: draftResult.pages.find((candidate) => candidate.scope_id === page.scope_id)?.source_snapshot,
      }));
      await saveHubDraft(projectId, draftResult.source_thread_id, draftResult.draft_event_id || null, reviewedPages);
      setDraftResult(null);
      setDraftOpen(false);
      setDraftScopeIds([]);
      await load();
      if (activePage) await loadVersions(activePage.id);
      setNotice(draftMode === 'rollup'
        ? 'Saved the consolidated project knowledge as a new version.'
        : 'Saved ' + formatCount(pagesToSave.length, 'page version') + ' from the conversation.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the page updates');
    } finally {
      setBusy(false);
    }
  }

  if (!projectId) {
    return (
      <EmptyState title="No project selected" body="Choose a project to open its Knowledge Hub." />
    );
  }

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0">
          <h2 className="text-body font-bold tracking-[-0.01em] text-text">Knowledge Hub</h2>
          <p className="text-caption text-text-mute">
            {String(pages.length) + (pages.length === 1 ? ' versioned Knowledge Hub page.' : ' versioned Knowledge Hub pages.')}
          </p>
        </div>
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button small icon="refresh" disabled={loading} onClick={() => void load()}>
            Refresh
          </Button>
          <Button small tone="primary" icon="plus" onClick={() => setCreateOpen(true)}>
            New page
          </Button>
          <Button
            small
            icon="chat"
            disabled={loading || pages.length === 0 || threads.length === 0}
            onClick={() => {
              setDraftMode('chat');
              setDraftJobId(null);
              setDraftResult(null);
              setDraftScopeIds(overview ? [overview.id] : []);
              setDraftOpen(true);
            }}
          >
            Draft from chat
          </Button>
        </span>
      </div>

      {error ? <Notice tone="bad">{error}</Notice> : null}
      {notice ? <Notice tone="ok">{notice}</Notice> : null}

      {loading && pages.length === 0 ? (
        <PageLoadingSkeleton layout="list" />
      ) : null}

      {!loading && pages.length === 0 ? (
        <EmptyState
          title="No knowledge pages yet"
          body="Create a feature or microservice page, or prepare a draft from a chat thread."
          action={(
            <Button small tone="primary" icon="plus" onClick={() => setCreateOpen(true)}>
              Create first page
            </Button>
          )}
        />
      ) : null}

      {pages.length > 0 ? (
        <div className="aa-scroll max-h-[30rem] overflow-auto rounded-md border border-line bg-panel">
          <table className="w-full min-w-[40rem] border-collapse text-left">
            <thead className="bg-panel-alt border-b border-line">
              <tr className="sticky top-0 z-10 bg-panel-alt text-caption font-bold uppercase tracking-wider text-text-mute">
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2 text-center">Versions</th>
                <th className="px-3 py-2">Latest</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {pages.map((item) => (
                <tr
                  key={item.id}
                  className={cx(
                    'text-body-sm transition-colors hover:bg-hover',
                    item.id === openScopeId ? 'bg-accent-wash' : 'bg-transparent'
                  )}
                >
                  <td className="max-w-[18rem] px-3 py-2">
                    <button type="button" className="block max-w-full truncate text-left font-semibold text-text hover:text-accent" title={item.name} onClick={() => openPage(item)}>{item.name}</button>
                    {item.scope_type === 'project' ? <span className="block text-micro text-text-mute">Consolidated roll-up · opt-in for generation</span> : null}
                  </td>
                  <td className="px-3 py-2">
                    <Badge tone={item.scope_type === 'project' ? 'accent' : item.scope_type === 'feature' ? 'info' : 'neutral'} dot={false}>
                      {SCOPE_LABEL[String(item.scope_type)] || item.scope_type}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-center font-mono text-caption text-text-dim">
                    {String(item.version_count || 0)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-caption text-text-dim">
                    {'v' + String(item.current_version_number || 1)}
                    {item.current_version_created_at ? ' · ' + formatTimestamp(item.current_version_created_at) : ''}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <span className="inline-flex gap-1">
                      <Button small tone="ghost" onClick={() => openPage(item)}>Open</Button>
                      {item.scope_type === 'project' ? (
                        <>
                          <Badge tone={item.rollup_stale ? 'warn' : 'ok'} dot={false}>
                            {item.rollup_stale ? 'Needs refresh' : 'Current'}
                          </Badge>
                          <Button
                            small
                            tone="ghost"
                            icon="refresh"
                            onClick={() => {
                              setDraftMode('rollup');
                              setDraftThreadId('');
                              setDraftJobId(null);
                              setDraftScopeIds([item.id]);
                              setDraftResult(null);
                              setDraftOpen(true);
                            }}
                          >Refresh roll-up</Button>
                        </>
                      ) : (
                        <Button small tone="ghost" icon="chat" onClick={() => {
                          setDraftMode('chat');
                          setDraftJobId(null);
                          setDraftResult(null);
                          setDraftScopeIds([item.id]);
                          setDraftOpen(true);
                        }}>Draft</Button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <Modal
        open={createOpen}
        title="New Knowledge Hub page"
        description="Create a feature or microservice page in the Knowledge Hub."
        onClose={() => setCreateOpen(false)}
        footer={(
          <>
            <Button small onClick={() => setCreateOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              small
              tone="primary"
              icon="plus"
              onClick={() => void createPage()}
              disabled={busy || !createName.trim()}
            >
              {busy ? 'Creating' : 'Create page'}
            </Button>
          </>
        )}
      >
        <div className="flex flex-col gap-2.5">
          <Field label="Page kind">
            <div className="flex gap-1">
              {(['feature', 'microservice'] as const).map((kind) => (
                <Button
                  key={kind}
                  small
                  tone={createType === kind ? 'secondary' : 'ghost'}
                  aria-pressed={createType === kind}
                  onClick={() => setCreateType(kind)}
                >
                  {SCOPE_LABEL[kind]}
                </Button>
              ))}
            </div>
          </Field>
          <Field label="Page name">
            <Input
              value={createName}
              aria-label="Page name"
              placeholder={createType === 'feature' ? 'Checkout' : 'payments-service'}
              onChange={(event) => setCreateName(event.target.value)}
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={draftOpen}
        title={draftMode === 'rollup' ? 'Refresh project knowledge' : 'Prepare knowledge update'}
        description={draftMode === 'rollup'
          ? 'Consolidate current feature pages, service pages, and the saved API inventory. Review the diff before saving a new project-wide version.'
          : 'Choose a chat thread, review the proposed page changes, then save the pages you approve.'}
        wide
        onClose={() => {
          if (busy) return;
          setDraftOpen(false);
          setDraftResult(null);
        }}
        footer={(
          <>
            <Button
              small
              disabled={busy}
              onClick={() => {
                setDraftOpen(false);
                setDraftResult(null);
              }}
            >
              Cancel
            </Button>
            <Button
              small
              icon="edit"
              loading={busy && !draftResult}
              onClick={() => void prepareDraft()}
              disabled={busy || (draftMode === 'chat' && (!draftThreadId || draftScopeIds.length === 0))}
            >
              {busy && !draftResult ? 'Preparing' : draftJobId ? 'Resume draft' : draftMode === 'rollup' ? 'Prepare roll-up' : 'Prepare draft'}
            </Button>
            {draftResult ? (
              <Button
                small
                tone="primary"
                icon="save"
                onClick={() => void saveDrafts()}
                disabled={busy}
              >
                {busy ? 'Saving' : 'Save versions'}
              </Button>
            ) : null}
          </>
        )}
      >
        <div className="flex flex-col gap-2.5">
          {sessionExpired ? (
            <Notice tone="warn">
              <span className="flex flex-wrap items-center gap-2">
                <span>Your session expired. Sign in again, then retry preparing this draft.</span>
                <Button
                  small
                  tone="primary"
                  onClick={() => {
                    const next = '/workspace/chat?resumeHubDraft=1';
                    router.push('/login?next=' + encodeURIComponent(next));
                  }}
                >
                  Sign in
                </Button>
              </span>
            </Notice>
          ) : null}
          {draftMode === 'chat' ? <Field label="Chat thread">
            <Select
              value={draftThreadId}
              aria-label="Chat thread"
              className="h-8"
              onChange={(event) => setDraftThreadId(event.target.value)}
            >
              <option value="">Choose a thread</option>
              {threads.filter((item) => !item.archived).map((item) => (
                <option key={item.id} value={item.id}>{item.title}</option>
              ))}
            </Select>
          </Field> : (
            <Notice tone="info">
              The roll-up uses the latest saved feature and microservice versions plus collection and endpoint names, methods, and URLs.
            </Notice>
          )}

          {draftMode === 'chat' ? <div>
            <p className="text-caption font-semibold uppercase tracking-eyebrow text-text-mute">
              Pages to update
            </p>
            <div className="aa-scroll mt-1 max-h-[13rem] overflow-y-auto rounded-md border border-line bg-panel-alt p-1.5">
              {pages.length === 0 ? (
                <p className="px-1 py-1 text-caption text-text-mute">No pages yet.</p>
              ) : null}
              {pages.map((page) => (
                <label
                  key={page.id}
                  className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-1 hover:bg-hover"
                >
                  <Checkbox
                    checked={draftScopeIds.includes(page.id)}
                    aria-label={'Update ' + page.name}
                    onChange={() => setDraftScopeIds((previous) => (
                      previous.includes(page.id)
                        ? previous.filter((id) => id !== page.id)
                        : [...previous, page.id]
                    ))}
                  />
                  <span className="min-w-0 flex-1 truncate text-body-sm text-text">{page.name}</span>
                  <Badge tone="neutral" dot={false}>
                    {SCOPE_LABEL[String(page.scope_type)] || String(page.scope_type)}
                  </Badge>
                  <span className="font-mono text-micro text-text-mute">
                    {'v' + String(page.current_version_number || 1)}
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-1 text-micro text-text-mute">
              {formatCount(draftScopeIds.length, 'page') + ' selected'}
            </p>
          </div> : null}

          {draftResult ? (
            <div className="flex flex-col gap-2">
              {(draftResult.pages || []).length === 0 ? (
                <Notice tone="warn">No page drafts were returned.</Notice>
              ) : null}
              {(draftResult.pages || []).map((page) => (
                <section key={page.scope_id} className="rounded-md border border-line bg-panel-alt">
                  <div className="flex flex-wrap items-center gap-1.5 border-b border-line-soft px-2.5 py-1.5">
                    <Checkbox
                      checked={Boolean(draftInclude[page.scope_id])}
                      aria-label={'Include ' + (page.scope_name || page.scope_id)}
                      onChange={(event) => setDraftInclude((previous) => ({
                        ...previous,
                        [page.scope_id]: event.target.checked,
                      }))}
                    />
                    <span className="text-body-sm font-semibold text-text">
                      {page.scope_name || page.scope_id}
                    </span>
                    <Badge tone="neutral" dot={false}>{String(page.scope_type || '')}</Badge>
                    <span className="ml-auto text-micro text-text-mute">
                      {formatCount((page.section_diffs || []).length, 'section') + ' changed'}
                    </span>
                  </div>
                  <div className="p-2">
                    {page.prior_content_retained ? (
                      <Notice tone="warn">
                        The proposed update looked incomplete. The saved page was kept, and new discussion points were added under “Latest discussion update.” Check for duplicates or outdated details before saving.
                      </Notice>
                    ) : null}
                    {page.prior_content_truncated_in_prompt ? (
                      <Notice tone="warn">
                        The saved page is longer than the drafting context can hold. All saved content is retained; review whether the discussion changes any details.
                      </Notice>
                    ) : null}
                    <DiffView sections={page.section_diffs || []} />
                  </div>
                  {draftInclude[page.scope_id] ? (
                    <details className="border-t border-line-soft px-2.5 py-1.5">
                      <summary className="cursor-pointer text-caption font-semibold text-text-dim">
                        Review proposed body
                      </summary>
                      <Textarea
                        rows={8}
                        aria-label={'Draft for ' + (page.scope_name || page.scope_id)}
                        className="mt-1.5 font-mono text-caption"
                        value={draftBodies[page.scope_id] ?? page.draft}
                        onChange={(event) => setDraftBodies((previous) => ({
                          ...previous,
                          [page.scope_id]: event.target.value,
                        }))}
                      />
                      <div className="mt-1.5 rounded border border-line-soft bg-panel p-2">
                        <Markdown content={draftBodies[page.scope_id] ?? page.draft} />
                      </div>
                    </details>
                  ) : null}
                  {(page.prompt_messages?.length || page.raw_response) ? (
                    <details className="border-t border-line-soft px-2.5 py-1.5">
                      <summary className="cursor-pointer text-caption font-semibold text-text-dim">
                        Prompt &amp; LLM Response
                      </summary>
                      <div className="mt-2 flex flex-col gap-2">
                        {page.prompt_messages?.length ? (
                          <div>
                            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">Prompt</p>
                            <pre className="aa-scroll mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-line-soft bg-panel-alt p-2 font-mono text-caption text-text-dim">
                              {page.prompt_messages.map((m) => `[${m.role}]\n${m.content}`).join('\n\n')}
                            </pre>
                          </div>
                        ) : null}
                        {page.raw_response ? (
                          <div>
                            <p className="text-micro font-semibold uppercase tracking-wide text-text-mute">LLM Response</p>
                            <pre className="aa-scroll mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-line-soft bg-panel-alt p-2 font-mono text-caption text-text-dim">
                              {page.raw_response}
                            </pre>
                          </div>
                        ) : null}
                      </div>
                    </details>
                  ) : null}
                </section>
              ))}
            </div>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={Boolean(activePage)}
        title={activePage ? activePage.name : 'Knowledge page'}
        description={activePage
          ? (SCOPE_LABEL[String(activePage.scope_type)] || 'Knowledge') + ' page'
          : undefined}
        wide
        onClose={() => {
          if (busy) return;
          setOpenScopeId(null);
          setEditText(null);
        }}
        footer={editText === null ? (
          <Button small onClick={() => setOpenScopeId(null)}>Close</Button>
        ) : (
          <>
            <Button small disabled={busy} onClick={() => { setEditText(null); setPreviewEdit(true); }}>
              Cancel
            </Button>
            <Button
              small
              tone="primary"
              icon="save"
              disabled={busy || !editText.trim()}
              onClick={() => void saveContent(editText)}
            >
              {busy ? 'Saving' : 'Save as v' + String(Number(activePage?.current_version_number || 0) + 1)}
            </Button>
          </>
        )}
      >
        {activePage ? (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="accent" dot={false}>
                {'v' + String(activePage.current_version_number || 1)}
              </Badge>
              <Badge tone="neutral" dot={false}>
                {formatCount(Number(activePage.version_count || versions.length), 'version')}
              </Badge>
              {activePage.updated_at ? (
                <span className="text-micro text-text-mute">
                  {'updated ' + relativeTime(activePage.updated_at)}
                </span>
              ) : null}
              {activePage.scope_type === 'project' ? (
                <Badge tone={activePage.rollup_stale ? 'warn' : 'info'} dot={false}>
                  {activePage.rollup_stale ? 'source pages changed' : 'opt-in context'}
                </Badge>
              ) : null}
            </div>

            <Tabs
              value={tab}
              onChange={(next) => setTab(next === 'history' ? 'history' : 'current')}
              tabs={[
                { id: 'current', label: 'Content' },
                { id: 'history', label: 'History', badge: versions.length },
              ]}
            />

            {tab === 'current' ? (
              <div className="flex flex-col gap-2">
                <div className="overflow-hidden rounded-md border border-line bg-panel-alt">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-2 py-1.5">
                    <div className="flex items-center gap-1" role="tablist" aria-label="Knowledge page content view">
                      <Button
                        small
                        icon="edit"
                        tone={!previewEdit ? 'secondary' : 'ghost'}
                        role="tab"
                        aria-selected={!previewEdit}
                        onClick={() => {
                          if (editText === null) setEditText(String(activePage.current_content || ''));
                          setPreviewEdit(false);
                        }}
                      >Edit</Button>
                      <Button
                        small
                        icon="eye"
                        tone={previewEdit ? 'secondary' : 'ghost'}
                        role="tab"
                        aria-selected={previewEdit}
                        onClick={() => setPreviewEdit(true)}
                      >Preview</Button>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button small icon="clock" onClick={() => setTab('history')}>History</Button>
                      <Button
                        small
                        icon="chat"
                        disabled={threads.length === 0}
                        onClick={() => {
                          setDraftMode('chat');
                          setDraftJobId(null);
                          setDraftResult(null);
                          setDraftThreadId('');
                          setDraftScopeIds([activePage.id]);
                          setDraftOpen(true);
                        }}
                      >Draft from chat</Button>
                    </div>
                  </div>
                  {previewEdit ? (
                    activePage.current_content || editText ? (
                      <div className="aa-scroll max-h-[54vh] overflow-y-auto p-3">
                        <Markdown content={editText ?? String(activePage.current_content || '')} />
                      </div>
                    ) : (
                      <div className="p-3">
                        <Notice tone="warn">
                          No knowledge is saved on this page yet. Add reviewed content before including it in generation.
                        </Notice>
                      </div>
                    )
                  ) : (
                    <div className="p-2">
                      <Textarea
                        rows={18}
                        value={editText ?? String(activePage.current_content || '')}
                        aria-label="Knowledge page Markdown editor"
                        className="max-h-[54vh] min-h-[20rem] resize-y font-mono text-body-sm"
                        onChange={(event) => setEditText(event.target.value)}
                      />
                      <p className="mt-1 text-right text-micro text-text-mute">
                        {String((editText ?? String(activePage.current_content || '')).length) + ' characters'}
                      </p>
                    </div>
                  )}
                </div>

                    {activePage.scope_type === 'feature' && services.length > 0 ? (
                      <div className="rounded-md border border-line bg-panel-alt p-2.5">
                        <p className="text-caption font-bold uppercase tracking-eyebrow text-text-mute">
                          Microservices used by this feature
                        </p>
                        <div className="mt-1.5 flex flex-col gap-1">
                          {services.map((service) => (
                            <label
                              key={service.id}
                              className="flex cursor-pointer items-center gap-1.5 text-body-sm text-text-dim"
                            >
                              <Checkbox
                                checked={linkIds.includes(service.id)}
                                aria-label={'Link ' + service.name}
                                onChange={() => setLinkIds((previous) => (
                                  previous.includes(service.id)
                                    ? previous.filter((id) => id !== service.id)
                                    : [...previous, service.id]
                                ))}
                              />
                              <span className="truncate">{service.name}</span>
                            </label>
                          ))}
                        </div>
                        <Button
                          small
                          className="mt-2"
                          icon="save"
                          disabled={busy}
                          onClick={() => void saveLinks()}
                        >
                          Save links
                        </Button>
                      </div>
                    ) : null}
              </div>
            ) : null}

            {tab === 'history' ? (
              <div className="flex flex-col gap-2">
                {versionsLoading ? <Spinner label="Loading versions" /> : null}

                <div className="flex flex-wrap items-end gap-1.5 rounded-md border border-line bg-panel-alt p-2">
                  <Select
                    value={compareFrom}
                    aria-label="Compare from version"
                    className="h-8 min-w-[7rem]"
                    onChange={(event) => setCompareFrom(event.target.value)}
                  >
                    <option value="">From</option>
                    {versions.map((item) => (
                      <option key={item.id} value={item.id}>{'v' + String(item.version_number)}</option>
                    ))}
                  </Select>
                  <Select
                    value={compareTo}
                    aria-label="Compare to version"
                    className="h-8 min-w-[7rem]"
                    onChange={(event) => setCompareTo(event.target.value)}
                  >
                    <option value="">To</option>
                    {versions.map((item) => (
                      <option key={item.id} value={item.id}>{'v' + String(item.version_number)}</option>
                    ))}
                  </Select>
                  <Button
                    small
                    icon="layers"
                    disabled={busy || !compareFrom || !compareTo}
                    onClick={() => void compareSelected()}
                  >
                    Compare
                  </Button>
                  <Button
                    small
                    disabled={busy || versions.length < 2}
                    onClick={() => {
                      setCompareFrom(versions[1]?.id || '');
                      setCompareTo(versions[0]?.id || '');
                    }}
                  >
                    Latest vs previous
                  </Button>
                </div>

                {compareDiffs ? (
                  <div className="rounded-md border border-line bg-panel p-2">
                    <div className="mb-1 flex items-center justify-between gap-1.5">
                      <p className="text-caption font-bold uppercase tracking-eyebrow text-text-mute">
                        Comparison
                      </p>
                      <Button small onClick={() => setCompareDiffs(null)}>Clear</Button>
                    </div>
                    <DiffView sections={compareDiffs} />
                  </div>
                ) : null}

                {versions.length === 0 && !versionsLoading ? (
                  <p className="text-caption text-text-mute">No saved versions yet.</p>
                ) : null}

                {versions.map((version) => (
                  <section key={version.id} className="rounded-md border border-line bg-panel-alt">
                    <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5">
                      <Badge tone="accent" dot={false}>{'v' + String(version.version_number)}</Badge>
                      {version.is_current ? <Badge tone="ok" dot={false}>current</Badge> : null}
                      <span className="font-mono text-micro text-text-mute">
                        {formatTimestamp(version.created_at)}
                      </span>
                      {version.source_thread_id ? (
                        <span className="truncate text-micro text-text-mute">
                          {'from thread ' + shortId(version.source_thread_id)}
                        </span>
                      ) : null}
                      <span className="ml-auto">
                        <Button
                          small
                          disabled={busy || version.is_current}
                          onClick={() => void restoreVersion(version)}
                        >
                          Restore
                        </Button>
                      </span>
                    </div>
                    <details className="border-t border-line-soft px-2.5 py-1.5">
                      <summary className="cursor-pointer text-caption font-semibold text-text-dim">
                        Preview
                      </summary>
                      <div className="aa-scroll mt-1.5 max-h-[30vh] overflow-y-auto rounded border border-line-soft bg-panel p-2">
                        <Markdown content={String(version.content || '')} />
                      </div>
                    </details>
                  </section>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
      <LoadingModal
        open={drafting && progressVisible}
        title="Preparing knowledge update"
        description="Reviewing the selected conversation and drafting consolidated page updates."
        onClose={() => setProgressVisible(false)}
      />
      {drafting && !progressVisible ? (
        <TaskProgressStatus label="Knowledge update draft is still running" onClick={() => setProgressVisible(true)} />
      ) : null}
    </div>
  );
}

