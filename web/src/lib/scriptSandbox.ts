/**
 * Run API Workspace scripts in the browser sandbox.
 *
 * Scripts run in a Worker inside a hidden iframe (`/script-sandbox/`) with
 * sandbox="allow-scripts": an opaque origin with no cookies, storage, or
 * network. This module creates that iframe once, sends it one job per phase,
 * answers its host calls (pm.sendRequest, ai.runRequest, ai.wait), and stops a
 * run that does nothing for SCRIPT_IDLE_TIMEOUT_MS or whose signal aborts.
 */
import type { ScriptConsoleLine, ScriptError, ScriptTestResult } from '@/types/api';

/** A run is stopped after this long without finishing or waiting on a request. */
export const SCRIPT_IDLE_TIMEOUT_MS = 10_000;
const READY_TIMEOUT_MS = 10_000;
const SANDBOX_PATH = '/script-sandbox/index.html';

/** The request as scripts see and change it. */
export interface ScriptRequest {
  url: string;
  method: string;
  headers: Array<{ key: string; value: string }>;
  body: string;
}

/** The response given to post-response scripts and returned by pm.sendRequest. */
export interface ScriptResponse {
  code: number;
  statusText?: string;
  headers: Record<string, string>;
  body: string;
  responseTime?: number;
  responseSize?: number;
}

/** What pm.sendRequest asks the app to send. */
export interface ScriptSendRequest {
  url: string;
  method: string;
  headers: Array<{ key: string; value: string }>;
  body: string | Array<{ key: string; value: string }> | null;
  bodyMode: 'raw' | 'urlencoded';
}

/** What ai.runRequest asks the app to run: the reference and checked options. */
export interface ScriptRunRequestCall {
  ref: string;
  options: RunRequestOptions;
  /** Collection and environment changes the calling script made so far; saved first. */
  pending: { environment: ScopeChanges; collection: ScopeChanges };
  /** The caller's pm.variables, passed on to the request it runs. */
  locals: ScriptVariables;
}

/** Options of ai.runRequest, as the runtime normalized them. */
export interface RunRequestOptions {
  method?: string;
  url?: string;
  headers?: Array<{ key: string; value: string }>;
  removeHeaders?: string[];
  query?: Array<{ key: string; value: string }>;
  removeQuery?: string[];
  body?: { mode: 'none' | 'raw' | 'json'; raw?: string };
  bodyFields?: Array<{ key: string; value: string }>;
  auth?: { type: 'bearer' | 'basic' | 'apikey' | 'none' | 'inherit'; token?: string; username?: string; password?: string; key?: string; value?: string };
  variables?: ScriptVariables;
  scripts?: boolean;
  timeout?: number;
}

/** What ai.runRequest gets back. */
export interface ScriptRunRequestResult {
  response: ScriptResponse | null;
  tests: ScriptTestResult[];
  errors: ScriptError[];
  request: { method: string; url: string; name: string } | null;
  skipped: boolean;
  /** Saved environment and collection values of the caller's collection, after the run. */
  scopes: { environment: ScriptVariables; collection: ScriptVariables };
}

/** A host call failure; `payload` reaches the script with the error. */
export class ScriptHostError extends Error {
  payload?: unknown;

  /** Build a host error with optional data for the script. */
  constructor(message: string, payload?: unknown) {
    super(message);
    this.name = 'ScriptHostError';
    this.payload = payload;
  }
}

/** Variable values per scope, as scripts read them. */
export type ScriptVariables = Record<string, string | number | boolean | null>;

/** Changes a script made to one variable scope. */
export interface ScopeChanges {
  set: ScriptVariables;
  unset: string[];
}

/** One phase of scripts to run. */
export interface ScriptJob {
  phase: 'pre' | 'post';
  scripts: Array<{ label: string; code: string }>;
  request: ScriptRequest;
  response?: ScriptResponse;
  variables: { local: ScriptVariables; data?: ScriptVariables; environment: ScriptVariables; collection: ScriptVariables };
  info: { requestName: string; requestId?: string; iteration?: number; iterationCount?: number };
  /** True in the collection runner, where setNextRequest applies. */
  runner?: boolean;
}

/** Flow changes a phase asked for. */
export interface ScriptFlow {
  setNext: boolean;
  nextRequest: string | null;
  skipped: boolean;
}

/** What one phase produced. `request` is null when the scripts did not change it. */
export interface ScriptPhaseResult {
  request: ScriptRequest | null;
  variables: { local: ScopeChanges; environment: ScopeChanges; collection: ScopeChanges } | null;
  tests: ScriptTestResult[];
  console: ScriptConsoleLine[];
  error: ScriptError | null;
  flow?: ScriptFlow | null;
}

/** The app's answers to host calls from scripts. */
export interface ScriptHost {
  sendRequest: (request: ScriptSendRequest) => Promise<ScriptResponse>;
  runRequest: (call: ScriptRunRequestCall) => Promise<ScriptRunRequestResult>;
  /** Wait ms milliseconds; rejects when the run is stopped. */
  wait: (ms: number) => Promise<void>;
}

interface Run {
  resolve: (result: ScriptPhaseResult) => void;
  host: ScriptHost;
  timer: number;
  /** Host calls still open; the idle timer waits while any are. */
  calls: number;
  phase: 'pre' | 'post';
  /** Console lines received so far, kept for a run that has to be stopped. */
  console: ScriptConsoleLine[];
  cleanup: () => void;
}

let frame: HTMLIFrameElement | null = null;
let ready: Promise<HTMLIFrameElement> | null = null;
let nextRunId = 1;
let listening = false;
const runs = new Map<number, Run>();

/** Return an empty result carrying one error, after any console lines already received. */
function failed(phase: 'pre' | 'post', message: string, lines: ScriptConsoleLine[] = []): ScriptPhaseResult {
  return {
    request: null, variables: null, tests: [],
    console: [...lines, { level: 'error', text: message, script: '', phase }],
    error: { script: '', message, line: null, phase },
    flow: null,
  };
}

/** End a run with a result, stopping its timer and listeners. */
function finish(id: number, result: ScriptPhaseResult): void {
  const run = runs.get(id);
  if (!run) return;
  runs.delete(id);
  window.clearTimeout(run.timer);
  run.cleanup();
  run.resolve(result);
}

/** Answer one host call from a script. */
function answer(id: number, run: Run, callId: number, op: string, args: unknown): void {
  let work: Promise<unknown>;
  if (op === 'sendRequest') work = run.host.sendRequest((args as { request: ScriptSendRequest }).request);
  else if (op === 'runRequest') work = run.host.runRequest(args as ScriptRunRequestCall);
  else if (op === 'wait') work = run.host.wait(Number((args as { ms: number }).ms) || 0);
  else work = Promise.reject(new Error('Unknown script operation "' + op + '".'));
  // The timeout counts only time the script spends itself, so it waits here.
  run.calls += 1;
  window.clearTimeout(run.timer);
  work.then(
    (value) => ({ value, error: undefined as string | undefined }),
    (reason: unknown) => ({
      value: reason instanceof ScriptHostError ? reason.payload : undefined,
      error: reason instanceof Error ? reason.message : String(reason),
    }),
  ).then(({ value, error }) => {
    if (!runs.has(id)) return;
    run.calls -= 1;
    if (run.calls === 0) run.timer = armTimer(id);
    frame?.contentWindow?.postMessage({ type: 'callResult', id, callId, value, error }, '*');
  });
}

/** Handle messages from the sandbox iframe. */
function onMessage(event: MessageEvent): void {
  if (!frame || event.source !== frame.contentWindow) return;
  const message = event.data as {
    type?: string; id?: number; callId?: number; op?: string; args?: unknown; result?: ScriptPhaseResult; line?: ScriptConsoleLine;
  };
  const id = message.id;
  const run = typeof id === 'number' ? runs.get(id) : undefined;
  if (!run || typeof id !== 'number') return;
  if (message.type === 'done' && message.result) {
    finish(id, message.result);
  } else if (message.type === 'log' && message.line) {
    run.console.push(message.line);
  } else if (message.type === 'call' && typeof message.callId === 'number' && typeof message.op === 'string') {
    answer(id, run, message.callId, message.op, message.args);
  }
}

/** Start the idle timer that stops a run. */
function armTimer(id: number): number {
  return window.setTimeout(() => {
    const run = runs.get(id);
    if (!run) return;
    frame?.contentWindow?.postMessage({ type: 'kill', id }, '*');
    finish(id, failed(run.phase, 'The script was stopped after ' + SCRIPT_IDLE_TIMEOUT_MS / 1000 + ' s. Check for an endless loop or a promise that never settles.', run.console));
  }, SCRIPT_IDLE_TIMEOUT_MS);
}

/** Create the sandbox iframe once and wait until it reports ready. */
function sandbox(): Promise<HTMLIFrameElement> {
  if (ready) return ready;
  ready = new Promise<HTMLIFrameElement>((resolve, reject) => {
    const element = document.createElement('iframe');
    element.setAttribute('sandbox', 'allow-scripts');
    element.setAttribute('aria-hidden', 'true');
    element.setAttribute('tabindex', '-1');
    element.title = 'Script sandbox';
    element.style.display = 'none';
    element.src = SANDBOX_PATH;
    const timer = window.setTimeout(() => {
      window.removeEventListener('message', onReady);
      element.remove();
      ready = null;
      frame = null;
      reject(new Error('The script sandbox did not start.'));
    }, READY_TIMEOUT_MS);
    function onReady(event: MessageEvent) {
      if (event.source !== element.contentWindow || (event.data as { type?: string })?.type !== 'ready') return;
      window.clearTimeout(timer);
      window.removeEventListener('message', onReady);
      resolve(element);
    }
    window.addEventListener('message', onReady);
    frame = element;
    if (!listening) {
      window.addEventListener('message', onMessage);
      listening = true;
    }
    document.body.appendChild(element);
  });
  return ready;
}

/**
 * Run one phase of scripts.
 *
 * Never rejects: failures, including a sandbox that does not start and the
 * idle timeout, come back as `error`.
 *
 * @param job - Scripts, request, response and variables for the phase.
 * @param host - Answers pm.sendRequest, ai.runRequest and ai.wait calls.
 * @param signal - Stops the run (the result is a "Stopped" error).
 * @returns Tests, console lines, variable changes, the changed request, flow, and any error.
 */
export async function runScripts(job: ScriptJob, host: ScriptHost, signal?: AbortSignal): Promise<ScriptPhaseResult> {
  if (!job.scripts.some((script) => script.code.trim())) {
    return { request: null, variables: null, tests: [], console: [], error: null, flow: null };
  }
  if (signal?.aborted) return failed(job.phase, 'Stopped.');
  let element: HTMLIFrameElement;
  try {
    element = await sandbox();
  } catch (error) {
    return failed(job.phase, error instanceof Error ? error.message : 'The script sandbox did not start.');
  }
  return new Promise<ScriptPhaseResult>((resolve) => {
    const id = nextRunId++;
    const onAbort = () => {
      const run = runs.get(id);
      if (!run) return;
      frame?.contentWindow?.postMessage({ type: 'kill', id }, '*');
      finish(id, failed(run.phase, 'Stopped.', run.console));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    runs.set(id, {
      resolve, host, timer: armTimer(id), calls: 0, phase: job.phase, console: [],
      cleanup: () => signal?.removeEventListener('abort', onAbort),
    });
    element.contentWindow?.postMessage({ type: 'run', id, job }, '*');
  });
}
