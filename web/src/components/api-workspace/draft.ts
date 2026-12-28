import { emptyAssertions } from '@/components/ui/AssertionsEditor';
import { interpolateValue, resolveProjectVariables } from '@/lib/http-client';
import type {
  ApiRequest, Assertions, CollectionAuth, HttpMethod, HttpResult, Project, RequestAuth, RequestBodyField,
  RequestBodyType, SavedRequest, ScriptRun, ValueRow, VariableType,
} from '@/types/api';

export const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const BODY_TYPES: Array<{ value: RequestBodyType; label: string; short: string }> = [
  { value: 'json', label: 'JSON', short: 'JSON' },
  { value: 'text', label: 'Text', short: 'Text' },
  { value: 'xml', label: 'XML', short: 'XML' },
  { value: 'urlencoded', label: 'x-www-form-urlencoded', short: 'Form' },
  { value: 'multipart', label: 'form-data', short: 'Multipart' },
];

export const AUTH_LABELS: Record<RequestAuth['mode'], string> = {
  inherit: 'Inherit',
  none: 'None',
  bearer: 'Bearer',
  basic: 'Basic',
  apiKey: 'API key',
};

const METHOD_TEXT: Record<string, string> = {
  GET: 'text-method-get',
  POST: 'text-method-post',
  PUT: 'text-method-put',
  PATCH: 'text-method-patch',
  DELETE: 'text-method-delete',
};

/** Return the text colour class for an HTTP method, neutral for the rarer ones. */
export function methodTextClass(method?: string): string {
  return METHOD_TEXT[String(method || 'GET').toUpperCase()] || 'text-text-dim';
}

/** One editable key/value row. */
export interface Row {
  key: string;
  value: string;
  type?: VariableType;
  description: string;
  enabled: boolean;
}

/** One request editor tab. */
export interface Draft {
  tabId: string;
  savedId?: string;
  collectionId?: string;
  folderId?: string | null;
  name: string;
  method: HttpMethod;
  url: string;
  headers: Row[];
  query: Row[];
  body: string;
  includeBody: boolean;
  bodyType: RequestBodyType;
  bodyFields: RequestBodyField[];
  bodyFiles: Record<string, File>;
  authType: RequestAuth['mode'];
  token: string;
  username: string;
  password: string;
  apiKeyHeader: string;
  apiKey: string;
  assertions: Assertions;
  /** Script run before the request is sent. */
  preRequestScript: string;
  /** Script run after the response arrives. */
  postResponseScript: string;
  response?: HttpResult;
  /** Tests, console output and errors from the last send's scripts. */
  scriptRun?: ScriptRun;
  /** Message of the last failed send, shown in the response pane. */
  error?: string;
  baseline: string;
  dirty: boolean;
  busy: boolean;
}

/** One response-field to request-field dependency found in an imported contract. */
export interface ContractDependency {
  from: string;
  to: string;
  cyclic?: boolean;
  evidence: Array<{
    response_field?: string;
    request_field?: string;
    field_name?: string;
    /** "script" when a saved post-response script stores the value as a variable. */
    via?: 'script';
    scope?: string;
    locations?: string[];
    transform?: string;
  }>;
}

/** One executable multi-request path from a contract dependency graph. */
export interface ContractFlowCandidate {
  id: string;
  endpoint_ids: string[];
  dependency_count: number;
  dependencies: ContractDependency[];
}

/** Dependency graph response returned for one imported contract. */
export interface ContractDiscovery {
  dependencies: ContractDependency[];
  candidate_flows: ContractFlowCandidate[];
}

/** Saved request deletion context used by the confirmation dialog. */
export interface DeleteTarget {
  kind: 'collection' | 'folder' | 'endpoint';
  id: string;
  collectionId: string;
  name: string;
  requestIds: string[];
}

/** Create a unique identifier for drafts, rows, and assertions. */
export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2);
}

/** Build a blank key/value row. */
export function blankRow(): Row {
  return { key: '', value: '', description: '', enabled: true };
}

/** Convert saved header or query rows into editor rows. */
export function toRows(source: ValueRow[] | Record<string, unknown> | undefined): Row[] {
  if (!source) return [blankRow()];
  if (Array.isArray(source)) {
    const rows = source.map((item) => ({
      key: String(item.key ?? ''),
      value: String(item.value ?? ''),
      type: item.type,
      description: String(item.description ?? ''),
      enabled: item.enabled !== false,
    }));
    return rows.length ? rows : [blankRow()];
  }
  const rows = Object.entries(source).map(([key, value]) => ({
    key: key,
    value: String(value ?? ''),
    description: '',
    enabled: true,
  }));
  return rows.length ? rows : [blankRow()];
}

/** Turn stored environment or collection variables into editor rows, keeping one blank row. */
export function variableRows(variables: ValueRow[] | undefined): Row[] {
  const rows = (variables || []).map((variable) => ({
    key: String(variable.key || ''),
    value: String(variable.value ?? ''),
    type: variable.type,
    description: String(variable.description || ''),
    enabled: variable.enabled !== false,
  }));
  return rows.length ? rows : [blankRow()];
}

/** Render a stored body as editable text without losing its formatting. */
export function bodyText(body: unknown): string {
  if (body === null || body === undefined) return '';
  if (typeof body === 'string') return body;
  try {
    return JSON.stringify(body, null, 2);
  } catch {
    return String(body);
  }
}

/** Normalise assertions read from storage into the repeatable editor shape. */
export function normalizeAssertions(source: Assertions | undefined): Assertions {
  const base = emptyAssertions();
  if (!source) return base;
  (Object.keys(base) as Array<keyof Assertions>).forEach((type) => {
    const group = source[type];
    if (!Array.isArray(group)) return;
    base[type] = group.map((item) => ({
      ...item,
      id: item.id || newId(),
      enabled: item.enabled !== false,
    }));
  });
  return base;
}

/**
 * Reduce the editable draft to the values that define the request.
 *
 * Comparing meaning rather than representation is what lets a saved request
 * reopen as clean while a real edit marks the tab as unsaved.
 */
export function signatureOf(draft: Draft): string {
  return JSON.stringify({
    method: draft.method,
    url: draft.url.trim(),
    headers: draft.headers.map((row) => [row.key.trim(), row.key ? row.value : '', row.enabled]),
    query: draft.query.map((row) => [row.key.trim(), row.key ? row.value : '', row.enabled]),
    body: draft.includeBody ? draft.body.trim() : '',
    bodyType: draft.bodyType,
    bodyFields: draft.bodyFields.map((field) => [field.id, field.key, field.value, field.enabled, field.kind, field.description]),
    authType: draft.authType,
    token: draft.token,
    username: draft.username,
    password: draft.password,
    apiKeyHeader: draft.apiKeyHeader,
    apiKey: draft.apiKey,
    assertions: draft.assertions,
    preRequestScript: draft.preRequestScript.trim(),
    postResponseScript: draft.postResponseScript.trim(),
  });
}

/** Return enabled rows as a plain mapping. */
export function rowsToObject(rows: Row[]): Record<string, string> {
  const result: Record<string, string> = {};
  rows.forEach((row) => {
    const key = row.key.trim();
    if (key && row.enabled && !(key in result)) result[key] = row.value;
  });
  return result;
}

/** Build an empty form-body field of the given kind. */
export function emptyBodyField(kind: RequestBodyField['kind'] = 'text'): RequestBodyField {
  return { id: newId(), key: '', value: '', enabled: true, kind };
}

/** Wrap a JSON request and its selected files in the multipart envelope the proxy expects. */
export function multipartEnvelope(request: unknown, files: Record<string, File>): FormData {
  const form = new FormData();
  form.append('request', JSON.stringify(request));
  for (const [fieldId, file] of Object.entries(files)) form.append('upload_' + fieldId, file, file.name);
  return form;
}

/** Return the authorization header implied by the auth fields, if any. */
export function authHeader(config: Pick<Draft, 'authType' | 'token' | 'username' | 'password' | 'apiKeyHeader' | 'apiKey'>): [string, string] | null {
  if (config.authType === 'bearer' && config.token.trim()) {
    return ['Authorization', 'Bearer ' + config.token.trim()];
  }
  if (config.authType === 'basic' && (config.username || config.password)) {
    try {
      return ['Authorization', 'Basic ' + btoa(config.username + ':' + config.password)];
    } catch {
      return null;
    }
  }
  if (config.authType === 'apiKey' && config.apiKey) {
    return [config.apiKeyHeader.trim() || 'X-API-Key', config.apiKey];
  }
  return null;
}

/** Resolve request or inherited collection auth immediately before sending. */
export function effectiveAuthHeader(
  draft: Draft,
  collectionAuth: CollectionAuth | undefined,
  project?: Project | null,
): [string, string] | null {
  const inherited = draft.authType === 'inherit';
  const source = inherited ? collectionAuth : draft;
  const mode = inherited ? collectionAuth?.mode : draft.authType;
  if (!source || !mode || mode === 'none' || mode === 'inherit') return null;
  const variables = resolveProjectVariables(project, draft.collectionId);
  const resolve = (value: unknown, fallback = '') => String(interpolateValue(String(value ?? fallback), variables));
  return authHeader({
    authType: mode,
    token: resolve(source.token),
    username: resolve(source.username),
    password: resolve(source.password),
    apiKeyHeader: resolve(source.apiKeyHeader, 'X-API-Key'),
    apiKey: resolve(source.apiKey),
  });
}

/** Build the JSON payload the backend proxy should send. */
export function buildRequest(draft: Draft, project?: Project | null): ApiRequest {
  const headers = rowsToObject(draft.headers);
  const collection = draft.collectionId
    ? (project?.collections || []).find((item) => item.id === draft.collectionId)
    : undefined;
  const auth = effectiveAuthHeader(draft, collection?.auth, project);
  if (auth) {
    const existing = Object.keys(headers).find((name) => name.toLowerCase() === auth[0].toLowerCase());
    if (!existing) headers[auth[0]] = auth[1];
  }
  let body: unknown;
  if (draft.includeBody && draft.body.trim()) {
    body = draft.body;
    if (draft.bodyType === 'json') {
      const variables = resolveProjectVariables(project, draft.collectionId);
      const resolvedBody = interpolateValue(draft.body, variables);
      try {
        body = typeof resolvedBody === 'string' ? JSON.parse(resolvedBody) : resolvedBody;
      } catch {
        body = resolvedBody;
      }
    }
  }
  return {
    method: draft.method,
    url: draft.url.trim(),
    headers,
    query_params: rowsToObject(draft.query),
    body: (body ?? null) as ApiRequest['body'],
    body_type: draft.includeBody ? draft.bodyType : undefined,
    body_fields: draft.includeBody ? draft.bodyFields : [],
    timeout_seconds: 120,
    ...(project?.id ? { project_id: project.id } : {}),
    ...(draft.collectionId ? { collection_id: draft.collectionId } : {}),
  };
}

/** Create a draft from a saved request, or a blank one for a new request. */
export function newDraft(saved?: SavedRequest, collectionId?: string, folderId?: string | null): Draft {
  const draft: Draft = {
    tabId: newId(),
    savedId: saved?.id,
    collectionId: saved?.collection_id || collectionId,
    folderId: saved ? (saved.folder_id ?? null) : (folderId ?? null),
    name: saved?.name || 'New request',
    method: (saved?.method || 'GET') as HttpMethod,
    url: saved?.url || '',
    headers: toRows(saved?.headers),
    query: toRows(saved?.query_params),
    body: bodyText(saved?.body),
    includeBody: saved
      ? saved.include_body !== false && (saved.body != null || Boolean(saved.body_fields?.length))
      : false,
    bodyType: saved?.body_type || 'json',
    bodyFields: Array.isArray(saved?.body_fields) ? saved.body_fields.map((field) => ({ ...field, id: field.id || newId() })) : [],
    bodyFiles: {},
    authType: saved ? ((saved.auth?.mode || 'none') as Draft['authType']) : 'inherit',
    token: String(saved?.auth?.token || ''),
    username: String(saved?.auth?.username || ''),
    password: String(saved?.auth?.password || ''),
    apiKeyHeader: String(saved?.auth?.apiKeyHeader || 'X-API-Key'),
    apiKey: String(saved?.auth?.apiKey || ''),
    assertions: normalizeAssertions(saved?.assertions),
    preRequestScript: String(saved?.scripts?.pre_request || ''),
    postResponseScript: String(saved?.scripts?.post_response || ''),
    response: undefined,
    baseline: '',
    dirty: false,
    busy: false,
  };
  return { ...draft, baseline: signatureOf(draft), dirty: false };
}

/** Whether a request is enabled for test generation in this browser. */
export function isEligible(request: SavedRequest): boolean {
  return Boolean(request.include_for_generation ?? request.include ?? false);
}

/** Trigger a browser download for a blob fetched from the API. */
export function downloadBlob(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

/**
 * The fields of a tab kept in session storage so open tabs survive a reload.
 *
 * Credentials (token, username, password, API key), selected files, and
 * responses are deliberately absent.
 */
export interface StoredTab {
  tabId: string;
  savedId?: string;
  collectionId?: string;
  folderId?: string | null;
  name: string;
  method: HttpMethod;
  url: string;
  headers: Row[];
  query: Row[];
  body: string;
  includeBody: boolean;
  bodyType: RequestBodyType;
  bodyFields: RequestBodyField[];
  authType: RequestAuth['mode'];
  apiKeyHeader: string;
  assertions: Assertions;
  preRequestScript?: string;
  postResponseScript?: string;
  /** The tab held credentials that were not saved to its request. */
  authEdited: boolean;
}

/** Whether the draft holds credential values its saved request does not. */
function hasUnsavedCredentials(draft: Draft, saved?: SavedRequest): boolean {
  const values = [draft.token, draft.username, draft.password, draft.apiKey];
  if (!values.some((value) => value)) return false;
  if (!saved) return true;
  const auth = saved.auth || { mode: 'none' };
  return draft.authType !== auth.mode
    || draft.token !== String(auth.token || '')
    || draft.username !== String(auth.username || '')
    || draft.password !== String(auth.password || '')
    || draft.apiKey !== String(auth.apiKey || '');
}

/** Reduce a draft to the secret-free form stored in session storage. */
export function toStoredTab(draft: Draft, saved?: SavedRequest): StoredTab {
  return {
    tabId: draft.tabId,
    savedId: draft.savedId,
    collectionId: draft.collectionId,
    folderId: draft.folderId,
    name: draft.name,
    method: draft.method,
    url: draft.url,
    headers: draft.headers,
    query: draft.query,
    body: draft.body,
    includeBody: draft.includeBody,
    bodyType: draft.bodyType,
    // A file field keeps its name; the file itself is never stored.
    bodyFields: draft.bodyFields.map((field) => (field.kind === 'file' ? { ...field, value: '' } : field)),
    authType: draft.authType,
    apiKeyHeader: draft.apiKeyHeader,
    assertions: draft.assertions,
    preRequestScript: draft.preRequestScript,
    postResponseScript: draft.postResponseScript,
    authEdited: hasUnsavedCredentials(draft, saved),
  };
}

/**
 * Rebuild a draft from its stored form.
 *
 * A tab linked to a request that still exists takes its credentials from that
 * request, so only credentials typed into the tab and never saved are lost.
 *
 * @returns The draft and whether the user has to type credentials again.
 */
export function fromStoredTab(stored: StoredTab, saved?: SavedRequest): { draft: Draft; needsAuth: boolean } {
  const base = saved ? newDraft(saved) : newDraft(undefined, stored.collectionId, stored.folderId);
  const keepSavedAuth = Boolean(saved) && stored.authType === base.authType && !stored.authEdited;
  const draft: Draft = {
    ...base,
    tabId: stored.tabId || base.tabId,
    savedId: saved?.id,
    collectionId: stored.collectionId ?? base.collectionId,
    folderId: stored.folderId ?? null,
    name: stored.name,
    method: stored.method,
    url: stored.url,
    headers: Array.isArray(stored.headers) && stored.headers.length ? stored.headers : [blankRow()],
    query: Array.isArray(stored.query) && stored.query.length ? stored.query : [blankRow()],
    body: stored.body || '',
    includeBody: Boolean(stored.includeBody),
    bodyType: stored.bodyType || 'json',
    bodyFields: Array.isArray(stored.bodyFields) ? stored.bodyFields : [],
    authType: stored.authType || 'inherit',
    apiKeyHeader: stored.apiKeyHeader || 'X-API-Key',
    assertions: normalizeAssertions(stored.assertions),
    preRequestScript: typeof stored.preRequestScript === 'string' ? stored.preRequestScript : base.preRequestScript,
    postResponseScript: typeof stored.postResponseScript === 'string' ? stored.postResponseScript : base.postResponseScript,
    token: keepSavedAuth ? base.token : '',
    username: keepSavedAuth ? base.username : '',
    password: keepSavedAuth ? base.password : '',
    apiKey: keepSavedAuth ? base.apiKey : '',
  };
  const needsAuth = stored.authEdited || (Boolean(saved) && !keepSavedAuth && base.authType !== 'none' && base.authType !== 'inherit');
  return { draft: { ...draft, dirty: signatureOf(draft) !== draft.baseline }, needsAuth };
}
