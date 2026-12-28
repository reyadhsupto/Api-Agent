/**
 * Send one request with its scripts: the single path used by Send, the
 * collection runner, and ai.runRequest.
 *
 * Order: the collection's pre-request script, then the request's; variable
 * changes are saved; the request is sent (directly from the browser or
 * through the backend proxy); then the post-response scripts run and their
 * changes are saved. Nothing here throws: every failure ends up in the result.
 */
import { ApiError, LLM_TIMEOUT_MS, api } from '@/lib/api';
import {
  evaluateClientAssertions, interpolateApiRequest, resolveProjectVariables, sendBrowserRequest,
} from '@/lib/http-client';
import {
  ScriptHostError, runScripts, type ScriptFlow, type ScriptHost, type ScriptJob, type ScriptPhaseResult, type ScriptRequest,
  type ScriptResponse, type ScriptRunRequestCall, type ScriptRunRequestResult, type ScriptVariables,
} from '@/lib/scriptSandbox';
import type { HttpResult, Project, ScriptRun, SentRequest, ValueRow } from '@/types/api';
import { buildRequest, multipartEnvelope, newDraft, type Draft } from './draft';
import type { SendMode } from './RequestEditor';
import { findSavedRequest, requestPath } from './requestRefs';
import { maskBody, maskHeaders, maskUrl } from './runner/serialize';
import {
  apiRequestFromScript, applyOverrides, applyScriptRequest, emptyScriptRun, hasChanges, mergeVariableRows,
  scriptRequestFromDraft, scriptResponseFromResult, scriptScopes, withLocalVariables,
} from './scripts';

/** ai.runRequest may nest this many levels below the request that started it. */
export const MAX_RUN_DEPTH = 3;

/** What every request in one Send or one run shares. */
export interface ExecutionContext {
  /** The working copy of the project; later steps see earlier variable changes. */
  getProject: () => Project;
  setProject: (project: Project) => void;
  sendMode: SendMode;
  signal?: AbortSignal;
  /** Save variable changes to the server; when false they live only in the working copy. */
  persistVariables: boolean;
  /** Update the loaded project after a saved variable change. */
  applyVariableUpdate?: (scope: 'collection' | 'environment', id: string, variables: ValueRow[]) => void;
  /** Called once when a direct send fell back to the proxy because of CORS. */
  onProxyFallback?: () => void;
  /** Current data row and iteration in the collection runner. */
  iteration?: { index: number; count: number; data: ScriptVariables };
  /** True in the collection runner, where setNextRequest applies. */
  runner?: boolean;
}

/** Per-request options. */
export interface ExecutionOptions {
  /** pm.variables values for this request. */
  locals?: ScriptVariables;
  /** Run the collection's and the request's scripts (default true). */
  runScripts?: boolean;
  /** Checks to evaluate on the response (Run checks). */
  checks?: Array<Record<string, unknown>>;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
  /** ai.runRequest nesting level; 0 for the request that started it. */
  depth?: number;
  /** Ids of the requests that led here, to refuse a request calling itself. */
  chain?: string[];
}

/** What sending one request produced. */
export interface ExecutionResult {
  result: HttpResult | null;
  /** Why the request was not sent or failed; null when it was sent. */
  error: string | null;
  scriptRun: ScriptRun;
  /** Whether any script ran. */
  hasScripts: boolean;
  /** The request as sent, credentials masked; null when not sent. */
  sent: SentRequest | null;
  flow: ScriptFlow;
  durationMs: number;
  /** True when the signal stopped it. */
  stopped: boolean;
}

const PRE_FAILED = 'Pre-request script failed, so the request was not sent. ';

/**
 * Return why a nested ai.runRequest was not sent, without the wrapper the
 * top-level message adds, so a chain of calls reads as one line:
 * ai.runRequest("B"): ai.runRequest("A"): a request cannot run itself.
 */
function nestedReason(error: string | null | undefined): string {
  if (!error) return 'the request was not sent.';
  if (!error.startsWith(PRE_FAILED)) return error;
  return 'its pre-request script failed: ' + error.slice(PRE_FAILED.length).replace(/^(Error|TypeError|RangeError): (?=ai\.)/, '');
}

/** Return a readable message for a thrown value. */
export function describeError(reason: unknown): string {
  if (reason instanceof ApiError) return reason.message;
  if (reason instanceof DOMException && reason.name === 'AbortError') return 'Stopped.';
  return reason instanceof Error ? reason.message : String(reason || 'Request failed');
}

/** Wait ms milliseconds, or reject with "Stopped." when the signal aborts. */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Stopped.'));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new Error('Stopped.'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Whether a multipart draft has a file field without a chosen file. */
function missingFile(draft: Draft): string | null {
  if (!draft.includeBody || draft.bodyType !== 'multipart') return null;
  const field = draft.bodyFields.find((item) => item.enabled && item.kind === 'file' && item.key.trim() && !draft.bodyFiles[item.id]);
  return field ? field.key : null;
}

/**
 * Send a draft directly from the browser, or through the backend proxy when
 * chosen or when CORS blocks the direct call. With checks, the response is
 * evaluated against them.
 */
async function transmit(
  draft: Draft,
  source: Project,
  ctx: ExecutionContext,
  resolveLocally: boolean,
  checks?: Array<Record<string, unknown>>,
  timeoutMs?: number,
): Promise<{ result: HttpResult; sent: SentRequest }> {
  const variables = resolveProjectVariables(source, draft.collectionId);
  const built = buildRequest(draft, source);
  if (timeoutMs) built.timeout_seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  const request = resolveLocally ? interpolateApiRequest(built, variables) : built;
  const shown = interpolateApiRequest(built, variables);
  const query = new URLSearchParams(Object.entries(shown.query_params || {}).map(([key, value]) => [key, String(value ?? '')])).toString();
  const sent: SentRequest = {
    method: String(shown.method || draft.method),
    url: maskUrl(String(shown.url || '') + (query ? (String(shown.url).includes('?') ? '&' : '?') + query : '')),
    headers: maskHeaders(shown.headers as Record<string, string>),
    body: maskBody(shown.body === null || shown.body === undefined ? '' : typeof shown.body === 'string' ? shown.body : JSON.stringify(shown.body, null, 2)),
  };
  const multipart = draft.bodyType === 'multipart';
  const viaProxy = () => {
    const options = { timeoutMs: timeoutMs ? timeoutMs + 5_000 : LLM_TIMEOUT_MS, signal: ctx.signal };
    if (checks) {
      const payload = { request, assertions: checks };
      return api.post<HttpResult>(
        multipart ? '/api/v1/http/execute-assertions/multipart' : '/api/v1/http/execute-assertions',
        multipart ? multipartEnvelope(payload, draft.bodyFiles) : payload,
        options,
      );
    }
    return api.post<HttpResult>(
      multipart ? '/api/v1/http/send/multipart' : '/api/v1/http/send',
      multipart ? multipartEnvelope(request, draft.bodyFiles) : request,
      options,
    );
  };
  if (ctx.sendMode === 'proxy') return { result: await viaProxy(), sent };
  try {
    const raw = await sendBrowserRequest(request, variables, timeoutMs || 60_000, draft.bodyFiles, ctx.signal);
    return { result: checks ? evaluateClientAssertions(raw, checks) : raw, sent };
  } catch (reason) {
    if (!(reason instanceof TypeError)) throw reason;
    const result = await viaProxy();
    ctx.onProxyFallback?.();
    return { result, sent };
  }
}

/**
 * Save variable changes a script made.
 *
 * Collection changes go to the request's collection; environment changes to
 * the active environment, or to the collection when none is active. A failed
 * save is reported as a note and the value still applies to the working copy.
 *
 * @returns Notes for the console.
 */
async function saveVariables(
  ctx: ExecutionContext,
  collectionId: string | undefined,
  changes: NonNullable<ScriptPhaseResult['variables']>,
): Promise<string[]> {
  const notes: string[] = [];
  let next = ctx.getProject();
  let collectionChanges = hasChanges(changes.collection) ? changes.collection : null;
  const active = (next.environments || []).find((environment) => environment.is_active);
  if (hasChanges(changes.environment)) {
    if (active) {
      const variables = mergeVariableRows(active.variables, changes.environment);
      if (ctx.persistVariables) {
        try {
          await api.put(`/api/v1/projects/${next.id}/environments/${active.id}`, { name: active.name, variables });
          ctx.applyVariableUpdate?.('environment', active.id, variables);
        } catch (reason) {
          notes.push('Could not save environment variables: ' + describeError(reason) + ' The new values are used for the rest of this send or run.');
        }
      }
      next = { ...next, environments: (next.environments || []).map((item) => (item.id === active.id ? { ...item, variables } : item)) };
    } else {
      notes.push('No environment is active, so pm.environment changes went to the collection variables.');
      collectionChanges = {
        set: { ...(collectionChanges?.set || {}), ...changes.environment.set },
        unset: [...(collectionChanges?.unset || []), ...changes.environment.unset],
      };
    }
  }
  if (collectionChanges) {
    const collection = collectionId ? (next.collections || []).find((item) => item.id === collectionId) : undefined;
    if (collection) {
      const variables = mergeVariableRows(collection.variables, collectionChanges);
      if (ctx.persistVariables) {
        try {
          await api.put(`/api/v1/projects/${next.id}/collections/${collection.id}/variables`, { variables });
          ctx.applyVariableUpdate?.('collection', collection.id, variables);
        } catch (reason) {
          notes.push('Could not save collection variables: ' + describeError(reason) + ' The new values are used for the rest of this send or run.');
        }
      }
      next = { ...next, collections: (next.collections || []).map((item) => (item.id === collection.id ? { ...item, variables } : item)) };
    } else {
      notes.push('This request has no collection, so pm.collectionVariables changes were not saved.');
    }
  }
  ctx.setProject(next);
  return notes;
}

/**
 * Send one request with its scripts.
 *
 * @param draft - The request: an editor tab, or a saved request made into a draft.
 * @param ctx - What the whole Send or run shares.
 * @param options - Locals, checks, timeout, and the ai.runRequest nesting state.
 * @returns The response, script output, flow changes, and any error. Never rejects.
 */
export async function executeRequest(draft: Draft, ctx: ExecutionContext, options: ExecutionOptions = {}): Promise<ExecutionResult> {
  const started = performance.now();
  const run = emptyScriptRun();
  const flow: ScriptFlow = { setNext: false, nextRequest: null, skipped: false };
  const depth = options.depth || 0;
  const chain = options.chain || (draft.savedId ? [draft.savedId] : []);
  let locals: ScriptVariables = { ...(options.locals || {}) };
  const project = ctx.getProject();
  const collection = draft.collectionId ? (project.collections || []).find((item) => item.id === draft.collectionId) : undefined;
  const useScripts = options.runScripts !== false;
  const scriptsFor = (phase: 'pre' | 'post') => (useScripts ? [
    { label: 'Collection', code: String((phase === 'pre' ? collection?.scripts?.pre_request : collection?.scripts?.post_response) || '') },
    { label: 'Request', code: phase === 'pre' ? draft.preRequestScript : draft.postResponseScript },
  ] : []).filter((script) => script.code.trim());
  const preScripts = scriptsFor('pre');
  const postScripts = scriptsFor('post');
  const hasScripts = preScripts.length > 0 || postScripts.length > 0;
  let result: HttpResult | null = null;
  let sent: SentRequest | null = null;

  const done = (error: string | null): ExecutionResult => ({
    result, error, scriptRun: run, hasScripts, sent, flow,
    durationMs: Math.round(performance.now() - started),
    stopped: Boolean(ctx.signal?.aborted),
  });

  /** Fresh variable values of this request's collection, for a script after ai.runRequest. */
  const scopesNow = () => {
    const scopes = scriptScopes(ctx.getProject(), draft.collectionId);
    return { environment: scopes.environment, collection: scopes.collection };
  };

  const host: ScriptHost = {
    sendRequest: async (request) => {
      try {
        const response = await api.post<HttpResult>(
          '/api/v1/http/send',
          apiRequestFromScript(request, ctx.getProject().id, draft.collectionId),
          { timeoutMs: LLM_TIMEOUT_MS, signal: ctx.signal },
        );
        return scriptResponseFromResult(response);
      } catch (reason) {
        throw new Error('Request failed: ' + describeError(reason));
      }
    },
    runRequest: (call) => runSavedRequest(call),
    wait: (ms) => delay(ms, ctx.signal),
  };

  /** Answer ai.runRequest: save the caller's pending changes, then send the saved request. */
  async function runSavedRequest(call: ScriptRunRequestCall): Promise<ScriptRunRequestResult> {
    const pendingNotes = await saveVariables(ctx, draft.collectionId, {
      local: { set: {}, unset: [] }, environment: call.pending.environment, collection: call.pending.collection,
    });
    pendingNotes.forEach((text) => run.console.push({ level: 'warn', text, script: '', phase: 'pre' }));
    const refuse = (message: string): never => {
      throw new ScriptHostError(message, { scopes: scopesNow() });
    };
    let target;
    try {
      target = findSavedRequest(ctx.getProject(), call.ref);
    } catch (reason) {
      return refuse(describeError(reason));
    }
    const names = (ids: string[]) => ids.map((id) => (ctx.getProject().endpoints || []).find((item) => item.id === id)?.name || id).join(' -> ');
    if (chain.includes(target.id)) refuse('a request cannot run itself: ' + names([...chain, target.id]) + '.');
    if (depth >= MAX_RUN_DEPTH) refuse('ai.runRequest can nest only ' + MAX_RUN_DEPTH + ' levels deep (' + names([...chain, target.id]) + ').');
    const targetDraft = applyOverrides(newDraft(target), call.options);
    const nested = await executeRequest(targetDraft, { ...ctx, runner: false }, {
      locals: { ...call.locals, ...(call.options.variables || {}) },
      runScripts: call.options.scripts !== false,
      timeoutMs: call.options.timeout,
      depth: depth + 1,
      chain: [...chain, target.id],
    });
    const prefix = target.name || 'Request';
    nested.scriptRun.console.forEach((line) => run.console.push({ ...line, script: prefix + ' › ' + (line.script || 'Script') }));
    if (!nested.result) {
      if (nested.flow.skipped) {
        return {
          response: null, tests: nested.scriptRun.tests, errors: nested.scriptRun.errors, skipped: true,
          request: { method: targetDraft.method, url: targetDraft.url, name: requestPath(ctx.getProject(), target) }, scopes: scopesNow(),
        };
      }
      return refuse(nestedReason(nested.error));
    }
    return {
      response: scriptResponseFromResult(nested.result),
      tests: nested.scriptRun.tests,
      errors: nested.scriptRun.errors,
      skipped: false,
      request: nested.sent ? { method: nested.sent.method, url: nested.sent.url, name: requestPath(ctx.getProject(), target) } : null,
      scopes: scopesNow(),
    };
  }

  const job = (phase: 'pre' | 'post', request: ScriptRequest, response?: ScriptResponse): ScriptJob => {
    const scopes = scriptScopes(ctx.getProject(), draft.collectionId);
    return {
      phase, scripts: phase === 'pre' ? preScripts : postScripts, request, response,
      variables: { local: locals, data: ctx.iteration?.data || {}, environment: scopes.environment, collection: scopes.collection },
      info: {
        requestName: draft.name, requestId: draft.savedId || '',
        iteration: ctx.iteration?.index ?? 0, iterationCount: ctx.iteration?.count ?? 1,
      },
      runner: Boolean(ctx.runner),
    };
  };

  const record = async (phase: 'pre' | 'post', phaseResult: ScriptPhaseResult) => {
    run.tests.push(...phaseResult.tests.map((test) => ({ ...test, phase })));
    run.console.push(...phaseResult.console);
    if (phaseResult.error) run.errors.push({ ...phaseResult.error, phase });
    if (phaseResult.flow) {
      if (phaseResult.flow.setNext) {
        flow.setNext = true;
        flow.nextRequest = phaseResult.flow.nextRequest;
      }
      if (phaseResult.flow.skipped) flow.skipped = true;
    }
    if (!phaseResult.variables) return;
    locals = { ...locals, ...phaseResult.variables.local.set };
    phaseResult.variables.local.unset.forEach((key) => { delete locals[key]; });
    const notes = await saveVariables(ctx, draft.collectionId, phaseResult.variables);
    notes.forEach((text) => run.console.push({ level: 'warn', text, script: '', phase }));
  };

  try {
    let sendDraft = draft;
    if (preScripts.length) {
      const pre = await runScripts(job('pre', scriptRequestFromDraft(draft)), host, ctx.signal);
      await record('pre', pre);
      if (pre.error) return done(ctx.signal?.aborted ? 'Stopped.' : PRE_FAILED + pre.error.message);
      if (flow.skipped) return done('Skipped by a pre-request script, so the request was not sent.');
      if (pre.request) sendDraft = applyScriptRequest(draft, pre.request);
    }
    const file = missingFile(sendDraft);
    if (file) {
      return done('Multipart field "' + file + '" needs a file chosen at send time. Files are not saved, so the runner and ai.runRequest cannot send this request.');
    }
    if (ctx.signal?.aborted) return done('Stopped.');
    const overlay = { ...(ctx.iteration?.data || {}), ...locals };
    const source = withLocalVariables(ctx.getProject(), draft.collectionId, overlay);
    const resolveLocally = Object.keys(overlay).length > 0 || !ctx.persistVariables;
    const outcome = await transmit(sendDraft, source, ctx, resolveLocally, options.checks, options.timeoutMs);
    result = outcome.result;
    sent = outcome.sent;
    if (postScripts.length) {
      const post = await runScripts(job('post', scriptRequestFromDraft(sendDraft), scriptResponseFromResult(result)), host, ctx.signal);
      await record('post', post);
    }
    return done(null);
  } catch (reason) {
    return done(ctx.signal?.aborted ? 'Stopped.' : describeError(reason));
  }
}
