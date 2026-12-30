/**
 * Helpers that connect API Workspace sends to the script sandbox.
 *
 * They turn a draft into the request scripts see, put a script's changes back
 * on a send-only copy of the draft, merge variable changes into saved rows,
 * and shape responses for pm.response and pm.sendRequest.
 */
import { coerceVariableValue } from '@/lib/http-client';
import type {
  RunRequestOptions, ScopeChanges, ScriptRequest, ScriptResponse, ScriptSendRequest, ScriptVariables,
} from '@/lib/scriptSandbox';
import type { ApiRequest, HttpResult, Project, RequestBodyField, ScriptRun, ValueRow } from '@/types/api';
import { emptyBodyField, type Draft, type Row } from './draft';

/** Script snippets offered beside the editor, per phase. */
export const SCRIPT_SNIPPETS: Record<'pre' | 'post', Array<{ label: string; code: string }>> = {
  pre: [
    { label: 'Get a collection variable', code: 'const value = ai.collectionVariables.get("name");\n' },
    { label: 'Set a collection variable', code: 'ai.collectionVariables.set("name", "value");\n' },
    { label: 'Set an environment variable', code: 'ai.environment.set("name", "value");\n' },
    { label: 'Add a request header', code: 'ai.request.headers.upsert({ key: "X-Request-Id", value: Date.now().toString() });\n' },
    { label: 'Send a request', code: 'const res = await ai.sendRequest({\n  url: "{{baseUrl}}/auth/token",\n  method: "POST",\n  header: { "Content-Type": "application/json" },\n  body: { mode: "raw", raw: JSON.stringify({ username: "user", password: "pass" }) },\n});\nai.collectionVariables.set("token", res.json().access_token);\n' },
    { label: 'Run a saved request', code: 'const login = await ai.runRequest("Auth API/Login", {\n  body: { username: "user", password: "pass" },\n});\nai.collectionVariables.set("token", login.json().access_token);\n' },
    { label: 'Wait 2 seconds', code: 'await ai.wait(2000);\n' },
    { label: 'Skip this request', code: 'if (!ai.collectionVariables.get("token")) {\n  ai.execution.skipRequest();\n}\n' },
  ],
  post: [
    { label: 'Save a token from the response', code: 'const response = ai.response.json();\nai.collectionVariables.set("token", response.access_token);\n' },
    { label: 'Status code is 200', code: 'ai.test("Status code is 200", () => {\n  ai.response.to.have.status(200);\n});\n' },
    { label: 'Response time below 500 ms', code: 'ai.test("Response time is below 500 ms", () => {\n  ai.expect(ai.response.responseTime).to.be.below(500);\n});\n' },
    { label: 'Body has a property', code: 'ai.test("Body has an id", () => {\n  ai.expect(ai.response.json()).to.have.property("id");\n});\n' },
    { label: 'Log the response', code: 'console.log(ai.response.json());\n' },
    { label: 'Run a saved request', code: 'const res = await ai.runRequest("Profile", {\n  headers: { "X-Trace": "1" },\n  query: { page: 2 },\n});\nai.test("Profile loads", () => ai.expect(res.code).to.equal(200));\n' },
    { label: 'Choose the next request', code: '// In the collection runner: go to "Profile" next, or pass null to end the run.\nai.execution.setNextRequest("Profile");\n' },
    { label: 'Use iteration data', code: 'const user = ai.iterationData.get("username");\nconsole.log("iteration", ai.info.iteration + 1, "of", ai.info.iterationCount, user);\n' },
  ],
};

const STATUS_TEXT: Record<number, string> = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found',
  304: 'Not Modified', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
  405: 'Method Not Allowed', 409: 'Conflict', 415: 'Unsupported Media Type', 422: 'Unprocessable Entity',
  429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

/** Return an empty script run. */
export function emptyScriptRun(): ScriptRun {
  return { tests: [], console: [], errors: [] };
}

/** Return the enabled, valued rows of a variable list as a map. */
function rowsToValues(rows: ValueRow[] | undefined): ScriptVariables {
  const values: ScriptVariables = {};
  for (const row of rows || []) {
    const key = String(row?.key || '').trim();
    if (key && row.enabled !== false) values[key] = coerceVariableValue(row.value, row.type);
  }
  return values;
}

/**
 * Return the environment and collection variables scripts start from.
 *
 * @param project - The loaded project.
 * @param collectionId - The request's collection.
 * @returns Values per scope, and the active environment's id when there is one.
 */
export function scriptScopes(project: Project | null | undefined, collectionId: string | undefined): {
  environment: ScriptVariables; collection: ScriptVariables; environmentId?: string;
} {
  const active = (project?.environments || []).find((environment) => environment.is_active);
  const collection = collectionId ? (project?.collections || []).find((item) => item.id === collectionId) : undefined;
  return {
    environment: rowsToValues(active?.variables),
    collection: rowsToValues(collection?.variables),
    environmentId: active?.id,
  };
}

/** Return the request a pre-request script sees. Form bodies appear as an empty raw body. */
export function scriptRequestFromDraft(draft: Draft): ScriptRequest {
  const rawBody = draft.includeBody && !['urlencoded', 'multipart'].includes(draft.bodyType);
  return {
    url: draft.url,
    method: draft.method,
    headers: draft.headers.filter((row) => row.enabled && row.key.trim()).map((row) => ({ key: row.key.trim(), value: row.value })),
    body: rawBody ? draft.body : '',
  };
}

/**
 * Return a send-only copy of the draft with a script's request changes.
 *
 * Header rows the script kept or added become enabled rows; disabled rows
 * stay as they were. A body change applies to raw bodies only.
 */
export function applyScriptRequest(draft: Draft, request: ScriptRequest): Draft {
  const disabled = draft.headers.filter((row) => !row.enabled || !row.key.trim());
  const rawBody = !['urlencoded', 'multipart'].includes(draft.bodyType);
  const bodyChanged = rawBody && request.body !== (draft.includeBody ? draft.body : '');
  return {
    ...draft,
    url: request.url,
    method: (String(request.method || draft.method).toUpperCase() as Draft['method']),
    headers: [
      ...request.headers.map((row) => ({ key: row.key, value: row.value, description: '', enabled: true })),
      ...disabled,
    ],
    body: bodyChanged ? request.body : draft.body,
    includeBody: bodyChanged ? Boolean(request.body) || draft.includeBody : draft.includeBody,
  };
}

/**
 * Return variable rows with a script's changes applied.
 *
 * A set updates the first row with that key (enabling it) or appends one; a
 * row keeps its declared type only when the new value still fits it. An unset
 * removes every row with that key.
 */
export function mergeVariableRows(rows: ValueRow[] | undefined, changes: ScopeChanges): ValueRow[] {
  const removed = new Set(changes.unset);
  const next: ValueRow[] = (rows || []).filter((row) => !removed.has(String(row?.key || '').trim())).map((row) => ({ ...row }));
  for (const [key, value] of Object.entries(changes.set)) {
    const index = next.findIndex((row) => String(row.key || '').trim() === key);
    const fits = (type: ValueRow['type']) => (
      (type === 'integer' || type === 'float') ? typeof value === 'number'
        : type === 'boolean' ? typeof value === 'boolean'
          : true
    );
    if (index >= 0) {
      const row = next[index];
      next[index] = { ...row, value, enabled: true, ...(row.type && !fits(row.type) ? { type: undefined } : {}) };
    } else {
      next.push({ key, value, enabled: true });
    }
  }
  return next;
}

/** Whether a scope has any change to save. */
export function hasChanges(changes: ScopeChanges | undefined | null): changes is ScopeChanges {
  return Boolean(changes && (Object.keys(changes.set).length || changes.unset.length));
}

/**
 * Return a copy of the project in which local pm.variables win.
 *
 * Local values are put on the active environment (or, without one, the
 * request's collection) in memory only, so every existing resolver sees them.
 */
export function withLocalVariables(project: Project, collectionId: string | undefined, local: ScriptVariables): Project {
  const entries = Object.entries(local);
  if (!entries.length) return project;
  const overlay = (rows: ValueRow[] | undefined) => mergeVariableRows(rows, { set: local, unset: [] });
  const active = (project.environments || []).find((environment) => environment.is_active);
  if (active) {
    return {
      ...project,
      environments: (project.environments || []).map((environment) => (
        environment.id === active.id ? { ...environment, variables: overlay(environment.variables) } : environment
      )),
    };
  }
  return {
    ...project,
    collections: (project.collections || []).map((collection) => (
      collection.id === collectionId ? { ...collection, variables: overlay(collection.variables) } : collection
    )),
  };
}

/** Return the response as post-response scripts see it. */
export function scriptResponseFromResult(result: HttpResult): ScriptResponse {
  return {
    code: result.status,
    statusText: STATUS_TEXT[result.status] || '',
    headers: result.headers || {},
    body: typeof result.body === 'string' ? result.body : JSON.stringify(result.body ?? ''),
    responseTime: Math.round(Number(result.elapsed_ms || 0)),
    responseSize: new TextEncoder().encode(typeof result.body === 'string' ? result.body : '').length,
  };
}

/**
 * Return the proxy request for a pm.sendRequest call.
 *
 * The project and collection ids let the backend fill in saved {{variables}},
 * as it does for Send.
 */
export function apiRequestFromScript(request: ScriptSendRequest, projectId?: string, collectionId?: string): ApiRequest {
  const headers: Record<string, string> = {};
  for (const row of request.headers) headers[row.key] = row.value;
  const urlencoded = request.bodyMode === 'urlencoded' && Array.isArray(request.body);
  return {
    method: (request.method || 'GET').toUpperCase() as ApiRequest['method'],
    url: request.url,
    headers,
    query_params: {},
    body: urlencoded ? null : (typeof request.body === 'string' ? request.body : null),
    ...(urlencoded ? {
      body_type: 'urlencoded' as const,
      body_fields: (request.body as Array<{ key: string; value: string }>).map((row, index) => ({
        id: 'script-' + index, key: row.key, value: row.value, enabled: true, kind: 'text' as const,
      })),
    } : {}),
    timeout_seconds: 60,
    ...(projectId ? { project_id: projectId } : {}),
    ...(collectionId ? { collection_id: collectionId } : {}),
  };
}

/** Set rows by name (ignoring case) and drop named rows, keeping disabled ones. */
function upsertRows(rows: Row[], set: Array<{ key: string; value: string }> = [], remove: string[] = []): Row[] {
  const removed = new Set(remove.map((name) => name.toLowerCase()));
  const next = rows.filter((row) => row.key.trim() && !removed.has(row.key.trim().toLowerCase())).map((row) => ({ ...row }));
  for (const entry of set) {
    const index = next.findIndex((row) => row.key.trim().toLowerCase() === entry.key.toLowerCase());
    if (index >= 0) next[index] = { ...next[index], value: entry.value, enabled: true };
    else next.push({ key: entry.key, value: entry.value, description: '', enabled: true });
  }
  return next;
}

/** Set form fields by name and keep the others; new fields are text fields. */
function upsertFields(fields: RequestBodyField[], set: Array<{ key: string; value: string }>): RequestBodyField[] {
  const next = fields.map((field) => ({ ...field }));
  for (const entry of set) {
    const index = next.findIndex((field) => field.key === entry.key && field.kind !== 'file');
    if (index >= 0) next[index] = { ...next[index], value: entry.value, enabled: true };
    else next.push({ ...emptyBodyField('text'), key: entry.key, value: entry.value });
  }
  return next;
}

/**
 * Return a copy of a draft with ai.runRequest options applied.
 *
 * Headers and query rows are set by name (ignoring case) or removed; a body
 * object becomes a JSON body, a string a raw body, and null no body; form
 * fields are set by name; auth replaces the request's auth.
 *
 * @param draft - The saved request as a draft.
 * @param options - Options the runtime already checked.
 * @returns The changed copy; the original is untouched.
 */
export function applyOverrides(draft: Draft, options: RunRequestOptions): Draft {
  const next: Draft = { ...draft };
  if (options.method) next.method = options.method.toUpperCase() as Draft['method'];
  if (options.url) next.url = options.url;
  if (options.headers || options.removeHeaders) next.headers = upsertRows(draft.headers, options.headers, options.removeHeaders);
  if (options.query || options.removeQuery) next.query = upsertRows(draft.query, options.query, options.removeQuery);
  if (options.body) {
    if (options.body.mode === 'none') {
      next.includeBody = false;
    } else {
      next.includeBody = true;
      next.body = options.body.raw ?? '';
      if (options.body.mode === 'json') next.bodyType = 'json';
      else if (['urlencoded', 'multipart'].includes(draft.bodyType)) next.bodyType = 'text';
    }
  }
  if (options.bodyFields) {
    const form = ['urlencoded', 'multipart'].includes(next.bodyType);
    next.bodyType = form ? next.bodyType : 'urlencoded';
    next.bodyFields = upsertFields(form ? next.bodyFields : [], options.bodyFields);
    next.includeBody = true;
  }
  if (options.auth) {
    const auth = options.auth;
    if (auth.type === 'bearer') Object.assign(next, { authType: 'bearer', token: auth.token || '' });
    else if (auth.type === 'basic') Object.assign(next, { authType: 'basic', username: auth.username || '', password: auth.password || '' });
    else if (auth.type === 'apikey') Object.assign(next, { authType: 'apiKey', apiKeyHeader: auth.key || 'X-API-Key', apiKey: auth.value || '' });
    else next.authType = auth.type;
  }
  return next;
}
