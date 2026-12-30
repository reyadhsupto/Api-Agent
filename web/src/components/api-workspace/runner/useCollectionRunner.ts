/**
 * The collection runner: settings, the run loop, and saving finished runs.
 *
 * It lives at page level so a run keeps going while you switch to request
 * tabs. Each step sends a saved request through executeRequest, the same path
 * as Send, with the runner's iteration data and flow control.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError, api } from '@/lib/api';
import type {
  CollectionRunConfig, CollectionRunRecord, CollectionRunStep, Project, RunDataFile, SavedRequest, ValueRow,
} from '@/types/api';
import { newDraft } from '../draft';
import { delay, describeError, executeRequest, type ExecutionResult } from '../execution';
import type { SendMode } from '../RequestEditor';
import { findSavedRequest, requestPath } from '../requestRefs';
import { BODY_LIMIT, serializeRun, summarize, trimText } from './serialize';

/** Most iterations a run may have without a data file. */
export const MAX_ITERATIONS = 1000;
/** Longest delay between requests, in milliseconds. */
export const MAX_DELAY_MS = 60_000;
/** Most requests one run sends. */
export const MAX_STEPS = 5000;

/** Which collection, or folder of it, the runner runs. */
export interface RunnerScope {
  collectionId: string;
  folderId: string | null;
}

/** What the next run will do. */
export interface RunnerSettings {
  scope: RunnerScope | null;
  /** Request ids of the scope in run order. */
  order: string[];
  /** Checked request ids. */
  selected: string[];
  iterations: number;
  delayMs: number;
  persistVariables: boolean;
  stopOnFailure: boolean;
  data: RunDataFile | null;
}

export type RunStatus = 'running' | 'completed' | 'stopped' | 'failed';

/** Where saving a finished run to history stands. */
export interface SaveState {
  state: 'idle' | 'saving' | 'saved' | 'error';
  error?: string;
}

/** The run on screen: the one going on, or the last one. */
export interface LiveRun {
  status: RunStatus;
  name: string;
  message: string;
  startedAt: string;
  finishedAt?: string;
  durationMs: number;
  /** Zero-based iteration being run. */
  iteration: number;
  iterationCount: number;
  iterationsDone: number;
  /** Name of the request being sent. */
  current?: string;
  steps: CollectionRunStep[];
  config: CollectionRunConfig;
  save: SaveState;
}

/** Return the requests of a collection, or of one folder, in navigator order. */
export function scopeRequests(project: Project | null | undefined, scope: RunnerScope | null): SavedRequest[] {
  if (!project || !scope) return [];
  const collection = (project.collections || []).find((item) => item.id === scope.collectionId);
  if (!collection) return [];
  const requests = (project.endpoints || []).filter((request) => request.collection_id === collection.id);
  if (scope.folderId) return requests.filter((request) => request.folder_id === scope.folderId);
  const folders = collection.folders || [];
  const folderIds = new Set(folders.map((folder) => folder.id));
  return [
    ...folders.flatMap((folder) => requests.filter((request) => request.folder_id === folder.id)),
    ...requests.filter((request) => !request.folder_id || !folderIds.has(request.folder_id)),
  ];
}

/** Return the display name of a scope: "Collection" or "Collection / Folder". */
export function scopeName(project: Project | null | undefined, scope: RunnerScope | null): string {
  const collection = (project?.collections || []).find((item) => item.id === scope?.collectionId);
  const folder = scope?.folderId ? (collection?.folders || []).find((item) => item.id === scope.folderId) : undefined;
  return [collection?.name || 'Collection', folder?.name].filter(Boolean).join(' / ');
}

/** Return a runner step from what executeRequest produced. */
function stepFrom(
  outcome: ExecutionResult, request: SavedRequest, project: Project, iteration: number, index: number,
): CollectionRunStep {
  const run = outcome.scriptRun;
  const testsFailed = run.tests.some((test) => !test.passed);
  const notSent = !outcome.result;
  let state: CollectionRunStep['outcome'] = 'passed';
  if (outcome.flow.skipped && notSent) state = 'skipped';
  else if (notSent || run.errors.length) state = 'error';
  else if (testsFailed) state = 'failed';
  const result = outcome.result;
  const fullBody = result ? (typeof result.body === 'string' ? result.body : JSON.stringify(result.body ?? '')) : '';
  const body = result ? trimText(fullBody, BODY_LIMIT) : null;
  return {
    index,
    iteration,
    request_id: request.id,
    name: request.name || 'Untitled request',
    path: requestPath(project, request),
    method: String(outcome.sent?.method || request.method || 'GET'),
    outcome: state,
    error: notSent ? outcome.error : run.errors.length ? run.errors.map((error) => error.message).join('; ') : null,
    sent: outcome.sent,
    response: result && body ? {
      status: result.status,
      headers: result.headers || {},
      body: body.text,
      truncated: body.truncated,
      elapsed_ms: Math.round(Number(result.elapsed_ms || 0)),
      size: new TextEncoder().encode(fullBody).length,
    } : null,
    tests: run.tests,
    console: run.console,
    errors: run.errors,
    duration_ms: outcome.durationMs,
  };
}

/** Return a step for a request that could not be run at all. */
function failedStep(id: string, name: string, iteration: number, index: number, message: string): CollectionRunStep {
  return {
    index, iteration, request_id: id, name, path: name, method: '', outcome: 'error', error: message,
    sent: null, response: null, tests: [], console: [], errors: [], duration_ms: 0,
  };
}

/**
 * Run collections in the browser and keep finished runs in history.
 *
 * @param options - The loaded project, the editor's send mode, and callbacks
 *   to update variables in the loaded project and to show toasts.
 * @returns Settings and their setter, the live run, and start/stop/save actions.
 */
export function useCollectionRunner(options: {
  project: Project | null;
  sendMode: SendMode;
  applyVariableUpdate: (scope: 'collection' | 'environment', id: string, variables: ValueRow[]) => void;
  notify: (text: string, tone: 'success' | 'error') => void;
}) {
  const { project, sendMode, applyVariableUpdate, notify } = options;
  const [settings, setSettings] = useState<RunnerSettings>({
    scope: null, order: [], selected: [], iterations: 1, delayMs: 0, persistVariables: true, stopOnFailure: false, data: null,
  });
  const [run, setRun] = useState<LiveRun | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const projectRef = useRef(project);
  const controllerRef = useRef<AbortController | null>(null);
  const lastRunRef = useRef<LiveRun | null>(null);
  const callbacks = useRef({ applyVariableUpdate, notify });

  useEffect(() => {
    projectRef.current = project;
    callbacks.current = { applyVariableUpdate, notify };
  });

  // Stop a run when the page goes away.
  useEffect(() => () => controllerRef.current?.abort(), []);

  /** Show a collection or folder in the runner, with all its requests checked. */
  const openScope = useCallback((scope: RunnerScope) => {
    const ids = scopeRequests(projectRef.current, scope).map((request) => request.id);
    setSettings((current) => ({ ...current, scope, order: ids, selected: ids }));
  }, []);

  /** Apply the settings of an earlier run; its data file has to be chosen again. */
  const loadConfig = useCallback((config: CollectionRunConfig) => {
    const scope = { collectionId: config.collection_id, folderId: config.folder_id };
    const inScope = scopeRequests(projectRef.current, scope).map((request) => request.id);
    const kept = config.request_ids.filter((id) => inScope.includes(id));
    setSettings({
      scope,
      order: [...kept, ...inScope.filter((id) => !kept.includes(id))],
      selected: kept,
      iterations: Math.min(Math.max(1, config.iterations || 1), MAX_ITERATIONS),
      delayMs: Math.min(Math.max(0, config.delay_ms || 0), MAX_DELAY_MS),
      persistVariables: config.persist_variables !== false,
      stopOnFailure: Boolean(config.stop_on_failure),
      data: null,
    });
  }, []);

  /** Save a finished run to history; after a 413 it tries once more with smaller bodies. */
  const save = useCallback(async (finished: LiveRun): Promise<void> => {
    const current = projectRef.current;
    if (!current) return;
    const update = (state: SaveState) => {
      const next = { ...(lastRunRef.current || finished), save: state };
      lastRunRef.current = next;
      setRun(next);
    };
    update({ state: 'saving' });
    for (const bodyLimit of [BODY_LIMIT, 2_000]) {
      try {
        const payload = serializeRun({
          collection_id: finished.config.collection_id,
          folder_id: finished.config.folder_id,
          name: finished.name,
          status: finished.status === 'running' ? 'stopped' : finished.status,
          message: finished.message,
          started_at: finished.startedAt,
          finished_at: finished.finishedAt || new Date().toISOString(),
          duration_ms: finished.durationMs,
          summary: summarize(finished.steps, finished.iterationCount, finished.iterationsDone, finished.durationMs),
          config: finished.config,
          results: finished.steps,
        }, bodyLimit);
        await api.post<CollectionRunRecord>(`/api/v1/projects/${current.id}/collection-runs`, payload);
        update({ state: 'saved' });
        setHistoryVersion((value) => value + 1);
        return;
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 413 && bodyLimit > 2_000) continue;
        update({ state: 'error', error: describeError(reason) });
        return;
      }
    }
  }, []);

  /** Try again to save the last run. */
  const retrySave = useCallback(() => {
    if (lastRunRef.current && lastRunRef.current.status !== 'running') void save(lastRunRef.current);
  }, [save]);

  /** Stop the run going on. */
  const stop = useCallback(() => controllerRef.current?.abort(), []);

  /**
   * Start a run with the current settings.
   *
   * @returns An error message when the settings cannot run, else null.
   */
  const start = useCallback((): string | null => {
    const current = projectRef.current;
    if (controllerRef.current) return 'A run is already going on.';
    if (!current || !settings.scope) return 'Choose a collection to run.';
    const ids = settings.order.filter((id) => settings.selected.includes(id));
    if (!ids.length) return 'Choose at least one request to run.';
    const iterationCount = settings.data ? settings.data.rows.length : Math.min(Math.max(1, Math.round(settings.iterations) || 1), MAX_ITERATIONS);
    const delayMs = Math.min(Math.max(0, Math.round(settings.delayMs) || 0), MAX_DELAY_MS);
    const stepLimit = Math.min(MAX_STEPS, ids.length * iterationCount * 10);
    const controller = new AbortController();
    controllerRef.current = controller;
    const environment = (current.environments || []).find((item) => item.is_active);
    const config: CollectionRunConfig = {
      collection_id: settings.scope.collectionId,
      folder_id: settings.scope.folderId,
      request_ids: ids,
      iterations: iterationCount,
      delay_ms: delayMs,
      persist_variables: settings.persistVariables,
      stop_on_failure: settings.stopOnFailure,
      send_mode: sendMode,
      environment_name: environment?.name || null,
      data_file: settings.data,
    };
    const started = performance.now();
    let live: LiveRun = {
      status: 'running', name: scopeName(current, settings.scope), message: '', startedAt: new Date().toISOString(),
      durationMs: 0, iteration: 0, iterationCount, iterationsDone: 0, steps: [], config, save: { state: 'idle' },
    };
    const update = (patch: Partial<LiveRun>) => {
      live = { ...live, ...patch, durationMs: Math.round(performance.now() - started) };
      lastRunRef.current = live;
      setRun(live);
    };
    update({});
    let working: Project = current;
    let proxyNoted = false;
    const { persistVariables, stopOnFailure, data } = settings;

    const loop = async () => {
      let status: RunStatus = 'completed';
      let message = '';
      let steps: CollectionRunStep[] = [];
      const push = (step: CollectionRunStep) => {
        steps = [...steps, step];
        update({ steps });
      };
      outer: for (let iteration = 0; iteration < iterationCount; iteration += 1) {
        update({ iteration });
        const row = data?.rows[iteration] || {};
        let index = 0;
        let forced: string | null = null;
        while (forced || index < ids.length) {
          if (controller.signal.aborted) {
            status = 'stopped';
            message = 'Stopped by you.';
            break outer;
          }
          if (steps.length >= stepLimit) {
            status = 'failed';
            message = 'Stopped after ' + stepLimit + ' requests. Check ai.execution.setNextRequest for a loop.';
            break outer;
          }
          const id: string = forced || ids[index];
          const wasForced = Boolean(forced);
          forced = null;
          const saved = (projectRef.current?.endpoints || []).find((item) => item.id === id);
          if (!saved) {
            push(failedStep(id, 'Deleted request', iteration, steps.length, 'This request no longer exists.'));
            if (stopOnFailure) {
              status = 'failed';
              message = 'Stopped at the first failure: a request no longer exists.';
              break outer;
            }
            if (!wasForced) index += 1;
            continue;
          }
          update({ current: saved.name });
          const outcome = await executeRequest(newDraft(saved), {
            getProject: () => working,
            setProject: (next) => { working = next; },
            sendMode,
            signal: controller.signal,
            persistVariables,
            applyVariableUpdate: persistVariables ? (...args) => callbacks.current.applyVariableUpdate(...args) : undefined,
            onProxyFallback: () => {
              if (proxyNoted) return;
              proxyNoted = true;
              callbacks.current.notify('Direct browser fetch was blocked by CORS; the runner uses the backend proxy.', 'success');
            },
            iteration: { index: iteration, count: iterationCount, data: row },
            runner: true,
          });
          const step = stepFrom(outcome, saved, working, iteration, steps.length);
          if (outcome.stopped || controller.signal.aborted) {
            push({ ...step, outcome: 'error', error: 'Stopped.' });
            status = 'stopped';
            message = 'Stopped by you.';
            break outer;
          }
          if (outcome.flow.setNext && outcome.flow.nextRequest !== null) {
            try {
              const target = findSavedRequest(projectRef.current, outcome.flow.nextRequest);
              const position = ids.indexOf(target.id);
              if (position >= 0) {
                index = position;
              } else {
                forced = target.id;
                if (!wasForced) index += 1;
              }
            } catch (reason) {
              push({ ...step, outcome: 'error', error: 'setNextRequest: ' + describeError(reason) });
              status = 'failed';
              message = 'The run stopped: setNextRequest named a request that could not be found.';
              break outer;
            }
          } else if (!wasForced) {
            index += 1;
          }
          push(step);
          if (stopOnFailure && (step.outcome === 'failed' || step.outcome === 'error')) {
            status = 'failed';
            message = 'Stopped at the first failure: "' + step.name + '".';
            break outer;
          }
          if (outcome.flow.setNext && outcome.flow.nextRequest === null) {
            message = '"' + step.name + '" ended iteration ' + (iteration + 1) + ' with setNextRequest(null).';
            break;
          }
          const more = forced || index < ids.length || iteration < iterationCount - 1;
          if (delayMs > 0 && more) {
            try {
              await delay(delayMs, controller.signal);
            } catch {
              status = 'stopped';
              message = 'Stopped by you.';
              break outer;
            }
          }
        }
        update({ iterationsDone: iteration + 1 });
      }
      return { status, message };
    };

    void loop().then(
      (end) => end,
      (reason: unknown) => ({ status: 'failed' as RunStatus, message: 'The run failed: ' + describeError(reason) }),
    ).then(({ status, message }) => {
      controllerRef.current = null;
      update({ status, message: message || live.message, finishedAt: new Date().toISOString(), current: undefined });
      void save(live);
    });
    return null;
  }, [save, sendMode, settings]);

  return {
    settings, setSettings, run, running: run?.status === 'running', historyVersion,
    openScope, loadConfig, start, stop, retrySave,
  };
}

export type CollectionRunner = ReturnType<typeof useCollectionRunner>;
