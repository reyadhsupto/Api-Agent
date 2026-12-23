'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';
import type { HttpMethod, ParsedCurl, Project, SavedRequest } from '@/types/api';

import {
  bodyText, fromStoredTab, newDraft, signatureOf, toRows, toStoredTab, type Draft, type StoredTab,
} from './draft';

const CURL_PATTERN = /^\s*curl(\.exe)?\s/i;
const PERSIST_DELAY_MS = 300;
const CURL_QUIET_MS = 3000;

/** Session storage key for one project's open tabs. */
function storageKey(projectId: string): string {
  return 'aa-api-tabs:' + projectId;
}

/** Stored shape of a project's open tabs. */
interface StoredTabs {
  activeId: string | null;
  tabs: StoredTab[];
}

/** Read a project's stored tabs, ignoring anything malformed. */
function readStoredTabs(projectId: string): StoredTabs | null {
  try {
    const raw = window.sessionStorage.getItem(storageKey(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredTabs;
    return Array.isArray(parsed?.tabs) ? parsed : null;
  } catch {
    return null;
  }
}

/** Callbacks the tab state uses to report outcomes. */
export interface DraftCallbacks {
  /** Report a failure, for example a cURL command the backend could not parse. */
  onError: (reason: unknown) => void;
  /** Report a short success message. */
  onInfo: (text: string) => void;
}

/**
 * Own the request editor tabs of one project.
 *
 * Tabs are restored from session storage when the project loads and written
 * back shortly after each change, without credentials, files, or responses.
 * A cURL command typed or pasted into the URL is sent to the backend parser.
 *
 * @param project - The selected project, or null while loading.
 * @param callbacks - Error and info reporters.
 * @returns Tab state and the operations on it.
 */
export function useDrafts(project: Project | null | undefined, callbacks: DraftCallbacks) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState(false);
  const callbacksRef = useRef(callbacks);
  const projectId = project?.id || null;

  useEffect(() => {
    callbacksRef.current = callbacks;
  });

  const active = drafts.find((item) => item.tabId === activeId) || drafts[0] || null;

  // Restore the open tabs of a project once its requests are known.
  useEffect(() => {
    if (!project?.id || loadedFor === project.id) return;
    const stored = readStoredTabs(project.id);
    const endpoints = project.endpoints || [];
    let needsAuth = false;
    const restored = (stored?.tabs || []).map((tab) => {
      const saved = tab.savedId ? endpoints.find((item) => item.id === tab.savedId) : undefined;
      const result = fromStoredTab(tab, saved);
      needsAuth = needsAuth || result.needsAuth;
      return result.draft;
    });
    setDrafts(restored);
    setActiveId(restored.some((item) => item.tabId === stored?.activeId) ? stored?.activeId ?? null : restored[0]?.tabId ?? null);
    setAuthNotice(needsAuth);
    setLoadedFor(project.id);
  }, [project, loadedFor]);

  // Write the open tabs back shortly after each change.
  useEffect(() => {
    if (!projectId || loadedFor !== projectId) return undefined;
    const endpoints = project?.endpoints || [];
    const handle = window.setTimeout(() => {
      try {
        const payload: StoredTabs = {
          activeId,
          tabs: drafts.map((draft) => toStoredTab(
            draft,
            draft.savedId ? endpoints.find((item) => item.id === draft.savedId) : undefined,
          )),
        };
        window.sessionStorage.setItem(storageKey(projectId), JSON.stringify(payload));
      } catch {
        // Storage can be full or blocked; tabs then only last for this page view.
      }
    }, PERSIST_DELAY_MS);
    return () => window.clearTimeout(handle);
  }, [drafts, activeId, projectId, loadedFor, project?.endpoints]);

  /** Apply a patch to one tab and recompute its unsaved flag. */
  const updateTab = useCallback((tabId: string, patch: Partial<Draft>) => {
    setDrafts((prev) => prev.map((item) => {
      if (item.tabId !== tabId) return item;
      const next = { ...item, ...patch };
      return { ...next, dirty: signatureOf(next) !== next.baseline };
    }));
  }, []);

  /** Apply a patch to the active tab. */
  const update = useCallback((patch: Partial<Draft>) => {
    if (active) updateTab(active.tabId, patch);
  }, [active, updateTab]);

  /** Open a new blank tab, optionally saving into a collection and folder. */
  const createDraft = useCallback((collectionId?: string, folderId?: string | null) => {
    const draft = newDraft(undefined, collectionId ?? project?.collections?.[0]?.id, folderId);
    setDrafts((prev) => [...prev, draft]);
    setActiveId(draft.tabId);
  }, [project?.collections]);

  /** Focus the tab of a saved request, opening one when needed. */
  const openSaved = useCallback((saved: SavedRequest) => {
    const existing = drafts.find((item) => item.savedId === saved.id);
    if (existing) {
      setActiveId(existing.tabId);
      return;
    }
    const draft = newDraft(saved);
    setDrafts((prev) => [...prev, draft]);
    setActiveId(draft.tabId);
  }, [drafts]);

  /** Close one tab and focus its neighbour when it was active. */
  const closeDraft = useCallback((tabId: string) => {
    setDrafts((prev) => {
      const index = prev.findIndex((item) => item.tabId === tabId);
      const remaining = prev.filter((item) => item.tabId !== tabId);
      if (tabId === (activeId ?? prev[0]?.tabId)) {
        setActiveId(remaining[Math.min(index, remaining.length - 1)]?.tabId ?? null);
      }
      return remaining;
    });
  }, [activeId]);

  /** Move the focus to the next or previous tab, wrapping around. */
  const cycle = useCallback((step: 1 | -1) => {
    if (drafts.length < 2 || !active) return;
    const index = drafts.findIndex((item) => item.tabId === active.tabId);
    setActiveId(drafts[(index + step + drafts.length) % drafts.length].tabId);
  }, [drafts, active]);

  /** Reorder tabs by dropping one onto another. */
  const reorderTabs = useCallback((sourceTabId: string, targetTabId: string) => {
    if (!sourceTabId || sourceTabId === targetTabId) return;
    setDrafts((prev) => {
      const from = prev.findIndex((item) => item.tabId === sourceTabId);
      const to = prev.findIndex((item) => item.tabId === targetTabId);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }, []);

  /** Replace a tab with the state the server returned after saving it. */
  const replaceWithSaved = useCallback((tabId: string, saved: SavedRequest) => {
    setDrafts((prev) => prev.map((item) => {
      if (item.tabId !== tabId) return item;
      const refreshed = newDraft(saved);
      return { ...refreshed, tabId: item.tabId, response: item.response };
    }));
  }, []);

  /** Close every tab the predicate matches. */
  const removeWhere = useCallback((predicate: (draft: Draft) => boolean) => {
    setDrafts((prev) => prev.filter((item) => !predicate(item)));
  }, []);

  /** Close every tab, for example after the project is deleted. */
  const clearAll = useCallback(() => {
    setDrafts([]);
    setActiveId(null);
  }, []);

  /** Send cURL text to the backend parser and fill the tab with the result. */
  const parseCurlCommand = useCallback((tabId: string, text: string) => {
    api.post<ParsedCurl>('/api/v1/curl/parse', { curl: text }).then(
      (parsed) => {
        setDrafts((prev) => prev.map((item) => {
          if (item.tabId !== tabId) return item;
          const next: Draft = {
            ...item,
            method: (parsed.method || 'GET').toUpperCase() as HttpMethod,
            url: parsed.url || item.url,
            headers: toRows(parsed.headers),
            query: toRows(parsed.query_params),
            body: bodyText(parsed.body),
            includeBody: parsed.body != null || Boolean(parsed.body_fields?.length),
            bodyType: parsed.body_type || 'json',
            bodyFields: parsed.body_fields || [],
            bodyFiles: {},
            response: undefined,
          };
          return { ...next, dirty: signatureOf(next) !== item.baseline };
        }));
        callbacksRef.current.onInfo('cURL parsed into the editor.');
      },
      (reason: unknown) => callbacksRef.current.onError(reason),
    );
  }, []);

  const activeTabId = active?.tabId;
  const activeUrl = active?.url ?? '';

  // Parse a typed cURL command after a quiet period. A paste is parsed at once.
  useEffect(() => {
    if (!activeTabId || !CURL_PATTERN.test(activeUrl)) return undefined;
    const handle = window.setTimeout(() => parseCurlCommand(activeTabId, activeUrl), CURL_QUIET_MS);
    return () => window.clearTimeout(handle);
  }, [activeTabId, activeUrl, parseCurlCommand]);

  return {
    drafts,
    active,
    activeId: active?.tabId ?? null,
    setActiveId,
    update,
    updateTab,
    createDraft,
    openSaved,
    closeDraft,
    cycle,
    reorderTabs,
    replaceWithSaved,
    removeWhere,
    clearAll,
    parseCurlCommand,
    curlPending: CURL_PATTERN.test(activeUrl),
    authNotice,
    dismissAuthNotice: () => setAuthNotice(false),
  };
}
