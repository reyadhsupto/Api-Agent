'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

import CollectionSettingsDialog from '@/components/api-workspace/dialogs/CollectionSettingsDialog';
import DiscoverFlowsDialog from '@/components/api-workspace/dialogs/DiscoverFlowsDialog';
import EnvironmentsDialog from '@/components/api-workspace/dialogs/EnvironmentsDialog';
import ImportDialog from '@/components/api-workspace/dialogs/ImportDialog';
import NameDialog from '@/components/api-workspace/dialogs/NameDialog';
import ShortcutsDialog, { type Shortcut } from '@/components/api-workspace/dialogs/ShortcutsDialog';
import {
  buildRequest, downloadBlob, effectiveAuthHeader, isEligible, multipartEnvelope, type DeleteTarget, type Draft, type Row,
} from '@/components/api-workspace/draft';
import RequestEditor, { type SendMode } from '@/components/api-workspace/RequestEditor';
import RequestNavigator, { focusNavigatorSearch, type NavigatorActions } from '@/components/api-workspace/RequestNavigator';
import RequestTabsBar from '@/components/api-workspace/RequestTabsBar';
import ResponsePane from '@/components/api-workspace/ResponsePane';
import { useDrafts } from '@/components/api-workspace/useDrafts';
import { modKey, useIsMac, useStoredFlag, useWideWorkspace } from '@/components/api-workspace/useLayoutPrefs';
import WorkspaceShell from '@/components/api-workspace/WorkspaceShell';
import LoadingModal, { TaskProgressStatus } from '@/components/layout/LoadingModal';
import PageLoadingSkeleton from '@/components/layout/PageLoadingSkeleton';
import { flattenAssertions } from '@/components/ui/AssertionsEditor';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import Icon from '@/components/ui/Icon';
import { Button, EmptyState, IconButton, Menu, Modal } from '@/components/ui/primitives';
import { showToast } from '@/components/ui/toast';
import { useProject } from '@/context/ProjectContext';
import { ApiError, LLM_TIMEOUT_MS, api, apiDownload } from '@/lib/api';
import { buildCurlCommand } from '@/lib/curl';
import {
  evaluateClientAssertions, interpolateValue, resolveProjectVariables, sendBrowserRequest,
} from '@/lib/http-client';
import { formatCount } from '@/lib/format';
import type {
  Collection, CollectionAuth, CollectionFolder, EndpointResponse, HttpResult, ProjectEnvironment,
  RequestBodyField, RequestBodyType, SavedRequest, ValueRow,
} from '@/types/api';

/** What the shared name dialog is currently asking for. */
interface NameRequest {
  title: string;
  description?: string;
  label: string;
  placeholder?: string;
  initial?: string;
  confirm: string;
  submit: (name: string) => Promise<void>;
}

/** Turn a thrown value into a short message. */
function describeError(reason: unknown): string {
  if (reason instanceof ApiError) return reason.message;
  return reason instanceof Error ? reason.message : 'Request failed';
}

/** Show a failure as an error toast. */
function fail(reason: unknown): void {
  showToast(describeError(reason), 'error');
}

/** Whether a keyboard event comes from a text field. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

/**
 * Render the API Workspace: collections on the left, the open request tabs
 * on the right with the request editor above its response.
 *
 * @returns API workspace page element.
 */
/** Counts returned by the contract import route. */
interface ImportResult {
  imported?: unknown[];
  folders_created?: number;
  folders_reused?: number;
  variables_added?: string[];
  auth_applied?: boolean;
}

/** Sentence for the import toast, such as "Imported 4 requests into 2 folders, added 3 variables." */
function importSummary(result: ImportResult, sent: number): string {
  const folders = (result.folders_created || 0) + (result.folders_reused || 0);
  const added = result.variables_added?.length || 0;
  let text = 'Imported ' + formatCount(result.imported?.length ?? sent, 'request');
  if (folders) text += ' into ' + formatCount(folders, 'folder');
  const extras = [
    added ? 'added ' + formatCount(added, 'variable') : '',
    result.auth_applied ? 'set the collection auth' : '',
  ].filter(Boolean);
  return text + (extras.length ? ', ' + extras.join(', ') : '') + '.';
}

export default function ApiWorkspacePage() {
  const router = useRouter();
  const {
    project, isLoading, isLoadingProject, refreshProject, refreshProjects,
    applyGenerationEligibility, applyProjectVariableUpdate, applyCollectionAuthUpdate,
  } = useProject();
  const wide = useWideWorkspace();
  const mod = modKey(useIsMac());
  const [navCollapsed, setNavCollapsed] = useStoredFlag('aa-api-nav-collapsed', false);
  const [navOpen, setNavOpen] = useState(false);
  const [responseMaximized, setResponseMaximized] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [tab, setTab] = useState('params');
  const [sendMode, setSendMode] = useState<SendMode>('direct');
  const [saving, setSaving] = useState(false);
  const [longTaskLabel, setLongTaskLabel] = useState<string | null>(null);
  const [progressVisible, setProgressVisible] = useState(false);
  const [savedResponses, setSavedResponses] = useState<EndpointResponse[]>([]);
  const [importing, setImporting] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [envOpen, setEnvOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [nameRequest, setNameRequest] = useState<NameRequest | null>(null);
  const [settingsFor, setSettingsFor] = useState<Collection | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [confirmProject, setConfirmProject] = useState(false);
  const [saveFirstOpen, setSaveFirstOpen] = useState(false);

  const tabs = useDrafts(project, {
    onError: fail,
    onInfo: (text) => showToast(text, 'success'),
  });
  const { active, drafts, update, updateTab } = tabs;

  const collections = useMemo(() => project?.collections || [], [project?.collections]);
  const requests = useMemo(() => project?.endpoints || [], [project?.endpoints]);
  const eligibleCount = requests.filter(isEligible).length;
  const activeCollection = active?.collectionId
    ? collections.find((collection) => collection.id === active.collectionId)
    : undefined;
  const activeSaved = active?.savedId ? requests.find((item) => item.id === active.savedId) : undefined;

  // Load the saved response examples of the open request.
  useEffect(() => {
    if (!project?.id || !active?.savedId) {
      setSavedResponses([]);
      return;
    }
    api.get<EndpointResponse[]>(`/api/v1/projects/${project.id}/endpoints/${active.savedId}/responses`)
      .then((rows) => setSavedResponses(Array.isArray(rows) ? rows : []))
      .catch(() => setSavedResponses([]));
  }, [project?.id, active?.savedId]);

  const contractSources = useMemo(() => {
    const sources = new Map<string, { name: string; count: number }>();
    requests.forEach((request) => {
      const contract = request.contract;
      if (!contract || typeof contract !== 'object') return;
      const sourceId = String(contract.source_id || '');
      if (!sourceId) return;
      const current = sources.get(sourceId);
      sources.set(sourceId, {
        name: String(contract.source_name || current?.name || sourceId),
        count: (current?.count || 0) + 1,
      });
    });
    return Array.from(sources, ([id, source]) => ({ id, ...source }));
  }, [requests]);

  const bodyJsonValid = useMemo(() => {
    if (!active || !active.includeBody || active.bodyType !== 'json' || !active.body.trim()) return true;
    try {
      const resolved = interpolateValue(active.body, resolveProjectVariables(project, active.collectionId));
      if (typeof resolved !== 'string') return true;
      JSON.parse(resolved);
      return true;
    } catch {
      return false;
    }
  }, [active, project]);

  /** Run a long step behind the progress dialog. */
  async function runTask<T>(label: string, task: () => Promise<T>): Promise<T> {
    setLongTaskLabel(label);
    setProgressVisible(true);
    try {
      return await task();
    } finally {
      setLongTaskLabel(null);
    }
  }

  /**
   * Send a draft directly from the browser, or through the backend proxy when
   * chosen or when CORS blocks the direct call. With checks, the response is
   * evaluated against them.
   */
  async function transmit(draft: Draft, checks?: Array<Record<string, unknown>>): Promise<HttpResult> {
    const request = buildRequest(draft, project);
    const multipart = draft.bodyType === 'multipart';
    const viaProxy = () => {
      if (checks) {
        const payload = { request, assertions: checks };
        return api.post<HttpResult>(
          multipart ? '/api/v1/http/execute-assertions/multipart' : '/api/v1/http/execute-assertions',
          multipart ? multipartEnvelope(payload, draft.bodyFiles) : payload,
          { timeoutMs: LLM_TIMEOUT_MS },
        );
      }
      return api.post<HttpResult>(
        multipart ? '/api/v1/http/send/multipart' : '/api/v1/http/send',
        multipart ? multipartEnvelope(request, draft.bodyFiles) : request,
        { timeoutMs: LLM_TIMEOUT_MS },
      );
    };
    if (sendMode === 'proxy') return viaProxy();
    try {
      const variables = resolveProjectVariables(project, draft.collectionId);
      const raw = await sendBrowserRequest(request, variables, 60_000, draft.bodyFiles);
      return checks ? evaluateClientAssertions(raw, checks) : raw;
    } catch (reason) {
      if (!(reason instanceof TypeError)) throw reason;
      const result = await viaProxy();
      showToast('Direct browser fetch was blocked by CORS; used backend proxy.', 'success');
      return result;
    }
  }

  /** Send the active request, optionally evaluating its enabled checks. */
  async function send(withChecks = false) {
    const draft = active;
    if (!draft || draft.busy || !draft.url.trim()) return;
    let checks: Array<Record<string, unknown>> | undefined;
    if (withChecks) {
      checks = flattenAssertions(draft.assertions);
      if (checks.length === 0) {
        showToast('Nothing to evaluate: enable at least one check.', 'error');
        return;
      }
    }
    updateTab(draft.tabId, { busy: true, error: undefined });
    try {
      const result = await transmit(draft, checks);
      updateTab(draft.tabId, { response: result, busy: false, bodyFiles: {}, error: undefined });
    } catch (reason) {
      updateTab(draft.tabId, { busy: false, bodyFiles: {}, error: describeError(reason) });
    }
  }

  /** Save the active request into its collection and folder. */
  async function saveDraft() {
    const draft = active;
    if (!draft || !project || saving) return;
    if (!draft.collectionId) {
      showToast('Choose a collection before saving.', 'error');
      return;
    }
    if (!draft.url.trim()) {
      showToast('Enter a URL before saving.', 'error');
      return;
    }
    let body: unknown = null;
    if (draft.includeBody && draft.body.trim()) {
      body = draft.body;
      if (draft.bodyType === 'json') {
        try {
          body = JSON.parse(draft.body);
        } catch {
          body = draft.body;
        }
      }
    }
    const payload = {
      id: draft.savedId,
      name: draft.name.trim() || 'Untitled request',
      method: draft.method,
      url: draft.url.trim(),
      headers: draft.headers.filter((row) => row.key.trim()),
      query_params: draft.query.filter((row) => row.key.trim()),
      body,
      body_type: draft.bodyType,
      body_fields: draft.bodyFields,
      include_body: draft.includeBody,
      auth: {
        mode: draft.authType,
        token: draft.token,
        username: draft.username,
        password: draft.password,
        apiKeyHeader: draft.apiKeyHeader,
        apiKey: draft.apiKey,
      },
      assertions: draft.assertions,
      folder_id: draft.folderId ?? null,
    };
    setSaving(true);
    try {
      const base = '/api/v1/projects/' + project.id + '/collections/' + draft.collectionId + '/requests';
      const saved = draft.savedId
        ? await api.put<SavedRequest>(base + '/' + draft.savedId, payload)
        : await api.post<SavedRequest>(base, payload);
      tabs.replaceWithSaved(draft.tabId, saved);
      await refreshProject();
      showToast('Saved "' + saved.name + '".', 'success');
    } catch (reason) {
      fail(reason);
    } finally {
      setSaving(false);
    }
  }

  /** Copy a draft or saved request as a cURL command, with variables resolved. */
  async function copyAsCurl(source: {
    method: string; url: string; headers?: ValueRow[] | Record<string, unknown>; query_params?: ValueRow[] | Record<string, unknown>;
    body?: unknown; body_type?: RequestBodyType; body_fields?: RequestBodyField[]; include_body?: boolean;
  }, collectionId?: string) {
    try {
      const resolved = interpolateValue(source, resolveProjectVariables(project, collectionId));
      await navigator.clipboard.writeText(buildCurlCommand(resolved));
      showToast('Copied as cURL.', 'success');
    } catch {
      showToast('Could not copy to clipboard.', 'error');
    }
  }

  /** Copy the active draft as cURL. */
  function copyActiveAsCurl() {
    if (!active) return;
    void copyAsCurl({
      method: active.method,
      url: active.url,
      headers: active.headers,
      query_params: active.query,
      body: active.body,
      include_body: active.includeBody,
    }, active.collectionId);
  }

  /** Move a saved request into a folder, or to the collection root. */
  async function moveRequest(request: SavedRequest, collection: Collection, folderId: string | null) {
    if (!project) return;
    try {
      await api.put(
        `/api/v1/projects/${project.id}/collections/${collection.id}/endpoints/${request.id}/move`,
        { folder_id: folderId },
      );
      drafts.filter((draft) => draft.savedId === request.id).forEach((draft) => updateTab(draft.tabId, { folderId }));
      await refreshProject();
      const folder = (collection.folders || []).find((item) => item.id === folderId);
      showToast(folder ? `Moved to ${folder.name}.` : 'Moved to the collection root.', 'success');
    } catch (reason) {
      fail(reason);
    }
  }

  /** Create a collection; with openTab, start a request in it. Throws on failure. */
  async function createCollection(name: string, openTab: boolean) {
    if (!project) throw new Error('No project selected.');
    const created = await api.post<{ id: string; name: string }>('/api/v1/projects/' + project.id + '/collections', { name });
    await refreshProject();
    if (openTab) tabs.createDraft(created.id, null);
    showToast('Collection "' + created.name + '" created.', 'success');
    return created;
  }

  /** Ask for a new collection name. */
  function askNewCollection() {
    setNameRequest({
      title: 'New collection',
      description: 'Collections group saved requests and are used to build flows.',
      label: 'Collection name',
      placeholder: 'e.g. Payments API',
      confirm: 'Create collection',
      submit: async (name) => {
        await createCollection(name, true);
      },
    });
  }

  /** Ask for a collection's new name. */
  function askRenameCollection(collection: Collection) {
    setNameRequest({
      title: 'Rename collection',
      label: 'Collection name',
      initial: collection.name,
      confirm: 'Rename',
      submit: async (name) => {
        if (!project) return;
        await api.put('/api/v1/projects/' + project.id + '/collections/' + collection.id, { name });
        await refreshProject();
        showToast('Collection renamed.', 'success');
      },
    });
  }

  /** Ask for a folder name, to create a folder or rename one. */
  function askFolder(collection: Collection, folder?: CollectionFolder) {
    setNameRequest({
      title: folder ? 'Rename folder' : 'New folder in ' + collection.name,
      label: 'Folder name',
      placeholder: 'e.g. Refunds',
      initial: folder?.name || '',
      confirm: folder ? 'Rename' : 'Create folder',
      submit: async (name) => {
        if (!project) return;
        const base = `/api/v1/projects/${project.id}/collections/${collection.id}/folders`;
        if (folder) await api.put(base + '/' + folder.id, { name });
        else await api.post(base, { name });
        await refreshProject();
        showToast('Folder saved.', 'success');
      },
    });
  }

  /** Ask for an example name and save the current response under it. */
  function askSaveExample() {
    if (!active?.response) return;
    if (!active.savedId) {
      setSaveFirstOpen(true);
      return;
    }
    const response = active.response;
    const endpointId = active.savedId;
    setNameRequest({
      title: 'Save response example',
      label: 'Example name',
      placeholder: 'e.g. 200 OK, valid user',
      initial: `Example (${response.status})`,
      confirm: 'Save example',
      submit: async (name) => {
        if (!project) return;
        const saved = await api.post<EndpointResponse>(`/api/v1/projects/${project.id}/endpoints/${endpointId}/responses`, {
          name,
          status_code: response.status,
          headers: response.headers || {},
          body: response.body ?? '',
          elapsed_ms: response.elapsed_ms || 0,
        });
        setSavedResponses((current) => [saved, ...current]);
        showToast('Response example saved.', 'success');
      },
    });
  }

  /** Delete one saved response example. */
  async function deleteExample(exampleId: string) {
    if (!project || !active?.savedId) return;
    try {
      await api.delete(`/api/v1/projects/${project.id}/endpoints/${active.savedId}/responses/${exampleId}`);
      setSavedResponses((current) => current.filter((item) => item.id !== exampleId));
      showToast('Example deleted.', 'success');
    } catch (reason) {
      fail(reason);
    }
  }

  /** Make an environment active, or none. */
  async function activateEnvironment(envId: string) {
    if (!project) return;
    try {
      await api.post(`/api/v1/projects/${project.id}/environments/${envId || 'none'}/activate`, {});
      await refreshProject();
    } catch (reason) {
      fail(reason);
    }
  }

  /** Create or update an environment. Throws on failure. */
  async function saveEnvironment(env: ProjectEnvironment | null, name: string, variables: Row[]) {
    if (!project) return;
    if (env) {
      await api.put(`/api/v1/projects/${project.id}/environments/${env.id}`, { name, variables });
      applyProjectVariableUpdate('environment', env.id, variables);
      if (name !== env.name) await refreshProject();
    } else {
      await api.post(`/api/v1/projects/${project.id}/environments`, { name, variables });
      await refreshProject();
    }
    showToast('Environment saved.', 'success');
  }

  /** Delete an environment. Throws on failure. */
  async function deleteEnvironment(env: ProjectEnvironment) {
    if (!project) return;
    await api.delete(`/api/v1/projects/${project.id}/environments/${env.id}`);
    await refreshProject();
    showToast('Environment deleted.', 'success');
  }

  /** Save a collection's variables. Throws on failure. */
  async function saveCollectionVariables(collectionId: string, variables: Row[]) {
    if (!project) return;
    await api.put(`/api/v1/projects/${project.id}/collections/${collectionId}/variables`, { variables });
    applyProjectVariableUpdate('collection', collectionId, variables);
    showToast('Collection variables saved.', 'success');
  }

  /** Save a collection's auth. Throws on failure. */
  async function saveCollectionAuth(collectionId: string, auth: CollectionAuth) {
    if (!project) return;
    await api.put(`/api/v1/projects/${project.id}/collections/${collectionId}/auth`, { auth });
    applyCollectionAuthUpdate(collectionId, auth);
    showToast('Collection auth saved.', 'success');
  }

  /** Delete the confirmed collection, folder, or request and close its tabs. Throws on failure. */
  async function confirmDelete() {
    if (!project || !deleteTarget) return;
    const target = deleteTarget;
    const base = `/api/v1/projects/${project.id}/collections`;
    if (target.kind === 'collection') await api.delete(`${base}/${target.id}`);
    else if (target.kind === 'folder') await api.delete(`${base}/${target.collectionId}/folders/${target.id}`);
    else await api.delete(`${base}/${target.collectionId}/requests/${target.id}`);
    const removed = new Set(target.requestIds);
    tabs.removeWhere((draft) => (draft.savedId ? removed.has(draft.savedId) : false)
      || (target.kind === 'collection' && draft.collectionId === target.id));
    await refreshProject();
    showToast((target.kind === 'endpoint' ? 'Request' : target.kind === 'folder' ? 'Folder' : 'Collection') + ' deleted.', 'success');
    setDeleteTarget(null);
  }

  /** Ask before deleting a saved request. */
  function askDeleteRequest(request: SavedRequest) {
    if (!request.collection_id) return;
    setDeleteTarget({
      kind: 'endpoint', id: request.id, collectionId: request.collection_id,
      name: request.name || 'Untitled request', requestIds: [request.id],
    });
  }

  /** Copy a saved request into the same collection, left out of generation. */
  async function duplicateSaved(saved: SavedRequest) {
    if (!project || !saved.collection_id) return;
    try {
      const copy: Record<string, unknown> = {
        ...saved,
        name: (saved.name || 'Request') + ' Copy',
        include_for_generation: false,
        include: false,
      };
      delete copy.id;
      await api.post('/api/v1/projects/' + project.id + '/collections/' + saved.collection_id + '/requests', copy);
      await refreshProject();
      showToast('Request duplicated.', 'success');
    } catch (reason) {
      fail(reason);
    }
  }

  /** Delete the project and close its tabs. Throws on failure. */
  async function deleteProject() {
    if (!project) return;
    await api.delete('/api/v1/projects/' + project.id);
    tabs.clearAll();
    setConfirmProject(false);
    await refreshProjects();
  }

  /** Open Test Cases with the selected requests, in generation order. */
  function goToGeneration() {
    if (eligibleCount === 0) {
      setSelecting(true);
      if (!wide) setNavOpen(true);
      else setNavCollapsed(false);
      return;
    }
    const order = project?.generation_order_ids || [];
    const rank = (id: string) => {
      const index = order.indexOf(id);
      return index < 0 ? Number.MAX_SAFE_INTEGER : index;
    };
    const params = new URLSearchParams();
    requests.filter(isEligible).sort((left, right) => rank(left.id) - rank(right.id))
      .forEach((item) => params.append('endpoint', item.id));
    router.push('/workspace/test-cases?' + params.toString());
  }

  /** Reformat a JSON body in place, leaving invalid JSON untouched. */
  function beautify() {
    if (!active) return;
    try {
      update({ body: JSON.stringify(JSON.parse(active.body), null, 2) });
    } catch {
      showToast('The body is not valid JSON, so it was left unchanged.', 'error');
    }
  }

  /** Copy the body exactly as authored, including {{variable}} placeholders. */
  async function copyBody() {
    if (!active?.body) return;
    try {
      await navigator.clipboard.writeText(active.body);
      showToast('Request body copied.', 'success');
    } catch {
      showToast('Could not copy the request body.', 'error');
    }
  }

  /** Put the cursor in the navigator search, opening the navigator first if needed. */
  function focusSearch() {
    if (!wide) {
      setNavOpen(true);
      return;
    }
    if (navCollapsed) setNavCollapsed(false);
    window.setTimeout(() => focusNavigatorSearch(), 30);
  }

  const shortcuts: Shortcut[] = [
    { keys: mod + 'Enter', action: 'Send the request' },
    { keys: mod + 'S', action: 'Save the request' },
    { keys: 'Alt+N', action: 'New request tab' },
    { keys: 'Alt+W', action: 'Close the tab' },
    { keys: 'Alt+]  /  Alt+[', action: 'Next or previous tab' },
    { keys: '/', action: 'Search requests' },
    { keys: '?', action: 'Show these shortcuts' },
  ];

  // Keep the shortcut handler current without re-binding the listener.
  const shortcutHandler = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    shortcutHandler.current = (event: KeyboardEvent) => {
      const modal = document.querySelector('[role="dialog"][aria-modal="true"]');
      const withMod = event.metaKey || event.ctrlKey;
      if (withMod && event.key === 'Enter') {
        if (event.defaultPrevented || modal) return;
        event.preventDefault();
        void send();
        return;
      }
      if (withMod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
        if (modal || !active) return;
        event.preventDefault();
        void saveDraft();
        return;
      }
      if (event.altKey && !withMod) {
        if (modal) return;
        if (event.code === 'KeyN') {
          event.preventDefault();
          tabs.createDraft();
        } else if (event.code === 'KeyW' && active) {
          event.preventDefault();
          tabs.closeDraft(active.tabId);
        } else if (event.code === 'BracketRight' || event.code === 'BracketLeft') {
          event.preventDefault();
          tabs.cycle(event.code === 'BracketRight' ? 1 : -1);
        }
        return;
      }
      if (withMod || event.altKey || modal || isTyping(event.target)) return;
      if (event.key === '/') {
        event.preventDefault();
        focusSearch();
      } else if (event.key === '?') {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => shortcutHandler.current(event);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, []);

  if (!project) {
    return (
      <div className="aa-scroll h-full overflow-y-auto px-4 py-5 sm:px-6">
        {!isLoading && !isLoadingProject ? (
          <EmptyState title="No project selected" body="Select a project in the sidebar, or create one there." />
        ) : (
          <PageLoadingSkeleton layout="workspace" />
        )}
      </div>
    );
  }

  const navigatorActions: NavigatorActions = {
    onOpen: (request) => {
      tabs.openSaved(request);
      setNavOpen(false);
    },
    onNewRequest: (collectionId, folderId) => {
      tabs.createDraft(collectionId, folderId);
      setNavOpen(false);
    },
    onNewCollection: askNewCollection,
    onImport: () => setImporting(true),
    onNewFolder: (collection) => askFolder(collection),
    onCollectionSettings: (collection) => setSettingsFor(collection),
    onRenameCollection: askRenameCollection,
    onExportCollection: (collection) => {
      apiDownload(
        '/api/v1/projects/' + project.id + '/collections/' + collection.id + '/export',
        (collection.name || 'collection') + '.postman_collection.json',
      ).then(({ blob, filename }) => {
        downloadBlob(blob, filename);
        showToast('Exported "' + collection.name + '".', 'success');
      }, fail);
    },
    onDeleteCollection: (collection) => setDeleteTarget({
      kind: 'collection', id: collection.id, collectionId: collection.id,
      name: collection.name, requestIds: (collection.requests || []).map((request) => request.id),
    }),
    onRenameFolder: (collection, folder) => askFolder(collection, folder),
    onDeleteFolder: (collection, folder) => setDeleteTarget({
      kind: 'folder', id: folder.id, collectionId: collection.id, name: folder.name,
      requestIds: (collection.requests || []).filter((request) => request.folder_id === folder.id).map((request) => request.id),
    }),
    onCopyCurl: (request, collection) => void copyAsCurl(request, collection.id),
    onDuplicate: (request) => void duplicateSaved(request),
    onMove: (request, collection, folderId) => void moveRequest(request, collection, folderId),
    onDeleteRequest: askDeleteRequest,
    onToggleEligible: applyGenerationEligibility,
    onGenerate: goToGeneration,
  };

  const navigatorPane = (
    <RequestNavigator
      collections={collections}
      currentSavedId={active?.savedId}
      selecting={selecting}
      onSelectingChange={setSelecting}
      eligibleCount={eligibleCount}
      actions={navigatorActions}
      headerAction={wide ? (
        <IconButton icon="chevronRight" label="Collapse collections" className="rotate-180" onClick={() => setNavCollapsed(true)} />
      ) : (
        <IconButton icon="close" label="Close collections" onClick={() => setNavOpen(false)} />
      )}
    />
  );

  const rail = (
    <>
      <IconButton icon="layers" label="Show collections" onClick={() => setNavCollapsed(false)} />
      <IconButton icon="search" label="Search requests (/)" onClick={focusSearch} />
      <IconButton icon="plus" label="New collection" onClick={askNewCollection} />
    </>
  );

  const editorMenu = active ? [
    { label: 'Copy as cURL', icon: 'copy' as const, onSelect: copyActiveAsCurl },
    ...(activeSaved ? [{ label: 'Duplicate', icon: 'copy' as const, onSelect: () => void duplicateSaved(activeSaved) }] : []),
    { label: 'Close tab', icon: 'close' as const, onSelect: () => tabs.closeDraft(active.tabId) },
    ...(activeSaved ? [{ label: 'Delete request', icon: 'trash' as const, danger: true, onSelect: () => askDeleteRequest(activeSaved) }] : []),
  ] : [];

  const deleteCopy = deleteTarget ? {
    collection: {
      title: 'Delete collection',
      removes: ['The collection and its folders', formatCount(deleteTarget.requestIds.length, 'saved request') + ' in it'],
      confirm: 'Delete collection',
    },
    folder: {
      title: 'Delete folder',
      removes: deleteTarget.requestIds.length
        ? ['The folder', formatCount(deleteTarget.requestIds.length, 'saved request') + ' in it']
        : ['The empty folder'],
      confirm: 'Delete folder',
    },
    endpoint: {
      title: 'Delete request',
      removes: ['The saved request and its response examples'],
      confirm: 'Delete request',
    },
  }[deleteTarget.kind] : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-panel px-4">
        <h1 className="truncate text-body font-bold tracking-[-0.01em] text-text">API Workspace</h1>
        <span className="hidden truncate text-caption text-text-mute xl:inline">Build, send, and save requests.</span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button small icon="file" onClick={() => setImporting(true)}>Import</Button>
          <Button
            small
            icon="route"
            disabled={contractSources.length === 0}
            title={contractSources.length === 0 ? 'Import an API definition first.' : 'Find response-to-request dependencies and generate ordered flows.'}
            onClick={() => setDiscovering(true)}
          >
            <span className="hidden sm:inline">Discover flows</span>
          </Button>
          <Button
            small
            tone="primary"
            icon="flask"
            disabled={requests.length === 0}
            title={requests.length === 0
              ? 'Save or import requests first.'
              : eligibleCount ? 'Open Test Cases with the selected requests.' : 'Choose requests for tests in Collections first.'}
            onClick={goToGeneration}
          >
            Generate tests{eligibleCount ? ' (' + String(eligibleCount) + ')' : ''}
          </Button>
          <IconButton icon="info" label="Keyboard shortcuts (?)" onClick={() => setShortcutsOpen(true)} />
          <Menu
            label="More actions"
            items={[
              { label: 'Manage environments', icon: 'code', onSelect: () => setEnvOpen(true) },
              { label: 'Delete project…', icon: 'trash', danger: true, onSelect: () => setConfirmProject(true) },
            ]}
          />
        </div>
      </header>

      <WorkspaceShell
        wide={wide}
        navigator={navigatorPane}
        rail={rail}
        navCollapsed={navCollapsed}
        navOpen={navOpen}
        onNavOpenChange={setNavOpen}
        responseMaximized={responseMaximized}
        tabsBar={(
          <RequestTabsBar
            drafts={drafts}
            activeId={tabs.activeId}
            onSelect={tabs.setActiveId}
            onClose={tabs.closeDraft}
            onNew={() => tabs.createDraft()}
            onReorder={tabs.reorderTabs}
            environments={project.environments || []}
            onActivateEnvironment={(envId) => void activateEnvironment(envId)}
            onManageEnvironments={() => setEnvOpen(true)}
            onOpenCollections={wide ? undefined : () => setNavOpen(true)}
            newShortcut="Alt+N"
            closeShortcut="Alt+W"
          />
        )}
        empty={active ? undefined : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <Icon name="send" size={24} className="text-text-mute" />
            <div>
              <h2 className="text-body font-bold text-text">No request open</h2>
              <p className="mt-1 max-w-md text-body-sm text-text-dim">
                Open a saved request from Collections, start a new one, or import an API definition.
                Pasting a cURL command into the URL fills in the whole request.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Button tone="primary" icon="plus" onClick={() => tabs.createDraft()}>New request</Button>
              <Button icon="file" onClick={() => setImporting(true)}>Import</Button>
              {wide ? null : <Button icon="layers" onClick={() => setNavOpen(true)}>Browse collections</Button>}
            </div>
            <p className="text-caption text-text-mute">Alt+N opens a new tab. Press ? for all shortcuts.</p>
          </div>
        )}
        request={active ? (
          <RequestEditor
            draft={active}
            project={project}
            collections={collections}
            activeCollection={activeCollection}
            sendMode={sendMode}
            onSendModeChange={setSendMode}
            onSend={() => void send()}
            onSave={() => void saveDraft()}
            onRunChecks={() => void send(true)}
            menuItems={editorMenu}
            update={update}
            onSaved={applyProjectVariableUpdate}
            saving={saving}
            curlPending={tabs.curlPending}
            onPasteCurl={(text) => tabs.parseCurlCommand(active.tabId, text)}
            tab={tab}
            onTabChange={setTab}
            bodyJsonValid={bodyJsonValid}
            authPreview={effectiveAuthHeader(active, activeCollection?.auth, project)}
            onBeautify={beautify}
            onCopyBody={() => void copyBody()}
            authNotice={tabs.authNotice}
            onDismissAuthNotice={tabs.dismissAuthNotice}
            sendShortcut={mod + 'Enter'}
            saveShortcut={mod + 'S'}
          />
        ) : null}
        response={active ? (
          <ResponsePane
            key={active.tabId}
            result={active.response}
            error={active.error}
            busy={active.busy}
            savedResponses={savedResponses}
            canSaveExample={Boolean(active.response)}
            onSaveExample={askSaveExample}
            onSelectExample={(example) => updateTab(active.tabId, {
              response: { status: example.status_code, elapsed_ms: example.elapsed_ms, headers: example.headers, body: example.body },
              error: undefined,
            })}
            onDeleteExample={(exampleId) => void deleteExample(exampleId)}
            onRunChecks={() => void send(true)}
            maximized={responseMaximized}
            onToggleMaximize={() => setResponseMaximized((current) => !current)}
            sendShortcut={mod + 'Enter'}
          />
        ) : null}
      />

      <ImportDialog
        open={importing}
        onClose={() => setImporting(false)}
        collections={collections}
        environments={project.environments || []}
        runTask={runTask}
        onCreateCollection={(name) => createCollection(name, false)}
        onImport={async (collectionId, endpoints, extras) => {
          const result = await api.post<ImportResult>('/api/v1/projects/' + project.id + '/contracts/import', {
            collection_id: collectionId, endpoints, ...extras,
          });
          await refreshProject();
          showToast(importSummary(result, endpoints.length), 'success');
        }}
        onError={fail}
      />

      <DiscoverFlowsDialog
        open={discovering}
        onClose={() => setDiscovering(false)}
        projectId={project.id}
        sources={contractSources}
        requests={requests}
        runTask={runTask}
        onError={fail}
        onGenerated={async (count) => {
          await refreshProject();
          setDiscovering(false);
          showToast('Generated ' + formatCount(count, 'dependency flow') + '.', 'success');
          router.push('/workspace/test-cases');
        }}
      />

      <EnvironmentsDialog
        open={envOpen}
        onClose={() => setEnvOpen(false)}
        environments={project.environments || []}
        onSave={saveEnvironment}
        onDelete={deleteEnvironment}
      />

      <CollectionSettingsDialog
        collection={settingsFor}
        project={project}
        onSaved={applyProjectVariableUpdate}
        onSaveVariables={saveCollectionVariables}
        onSaveAuth={saveCollectionAuth}
        onClose={() => setSettingsFor(null)}
      />

      <NameDialog
        open={Boolean(nameRequest)}
        title={nameRequest?.title || ''}
        description={nameRequest?.description}
        label={nameRequest?.label || 'Name'}
        placeholder={nameRequest?.placeholder}
        initialName={nameRequest?.initial || ''}
        confirmLabel={nameRequest?.confirm || 'Save'}
        onClose={() => setNameRequest(null)}
        onSubmit={async (name) => {
          if (!nameRequest) return;
          await nameRequest.submit(name);
          setNameRequest(null);
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={deleteCopy?.title || 'Delete'}
        subject={deleteTarget?.name || ''}
        removes={deleteCopy?.removes || []}
        confirmLabel={deleteCopy?.confirm || 'Delete'}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />

      <ConfirmDialog
        open={confirmProject}
        title="Delete project"
        subject={project.name}
        removes={['Every collection, folder, and saved request', 'Every test case, suite, and test run', 'Environments and variables']}
        confirmLabel="Delete project"
        onClose={() => setConfirmProject(false)}
        onConfirm={deleteProject}
      />

      <Modal
        open={saveFirstOpen}
        title="Save the request first"
        description="Examples belong to a saved request. Save this request to a collection, then save the example."
        onClose={() => setSaveFirstOpen(false)}
        footer={(
          <>
            <Button onClick={() => setSaveFirstOpen(false)}>Cancel</Button>
            <Button
              tone="primary"
              icon="save"
              disabled={!active?.collectionId || !active?.url.trim() || saving}
              onClick={() => {
                setSaveFirstOpen(false);
                void saveDraft();
              }}
            >
              Save request
            </Button>
          </>
        )}
      >
        <p className="text-body-sm text-text-dim">
          {active?.collectionId
            ? 'After it is saved, choose Save example again.'
            : 'Choose a collection in the request header first.'}
        </p>
      </Modal>

      <ShortcutsDialog open={shortcutsOpen} shortcuts={shortcuts} onClose={() => setShortcutsOpen(false)} />

      <LoadingModal
        open={Boolean(longTaskLabel) && progressVisible}
        title={longTaskLabel || 'Working'}
        description="This can take a moment. You can close this window and check the task status on this page."
        onClose={() => setProgressVisible(false)}
      />
      {longTaskLabel && !progressVisible ? (
        <TaskProgressStatus label={longTaskLabel + ' is in progress'} onClick={() => setProgressVisible(true)} />
      ) : null}
    </div>
  );
}
