// Direct browser fetch() runner with {{variable}} interpolation and client-side assertions.

import type { ApiRequest, AssertionResult, HttpResult, Project, VariableType } from '@/types/api';

const VAR_REGEX = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export interface ResolvedVariableDetail {
  key: string;
  value: string | number | boolean | null | undefined;
  type?: VariableType;
  source: 'environment' | 'collection' | 'unset';
  environmentId?: string;
  environmentName?: string;
  collectionId?: string;
  collectionName?: string;
}

/** Resolve a stored Postman-style string, retaining legacy explicit type metadata when present. */
export function coerceVariableValue(value: unknown, type?: VariableType): string | number | boolean | null {
  if (!type) {
    if (typeof value === 'boolean' || typeof value === 'number') return value;
    const normalized = String(value ?? '').trim();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
    if (normalized === 'null') return null;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) {
      const parsed = Number(normalized);
      if (Number.isFinite(parsed)) return parsed;
    }
    return String(value ?? '');
  }
  if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    const normalized = String(value ?? '').trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
    return String(value ?? '');
  }
  if (type === 'integer' || type === 'float') {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return type === 'integer' && !Number.isInteger(value) ? String(value) : value;
    }
    const parsed = Number(String(value ?? '').trim());
    if (Number.isFinite(parsed) && (type === 'float' || Number.isInteger(parsed))) return parsed;
    return String(value ?? '');
  }
  if (value === null) return null;
  return String(value ?? '');
}

/**
 * Extract unique {{variable}} placeholder names from one or more strings.
 */
export function extractVariableNames(...texts: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    const matches = text.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g);
    for (const match of matches) {
      if (match[1]) seen.add(match[1]);
    }
  }
  return Array.from(seen);
}

/**
 * Resolve one variable's value and its active source (environment overrides collection).
 */
export function resolveVariableDetails(
  project: Project | null | undefined,
  collectionId: string | undefined,
  key: string,
): ResolvedVariableDetail {
  const activeEnv = (project?.environments || []).find((e) => e.is_active);
  const col = collectionId ? (project?.collections || []).find((c) => c.id === collectionId) : undefined;

  if (activeEnv) {
    const envRow = (activeEnv.variables || []).find(
      (r) => r && r.enabled !== false && String(r.key || '').trim() === key,
    );
    if (envRow) {
      return {
        key,
        value: coerceVariableValue(envRow.value, envRow.type),
        type: envRow.type,
        source: 'environment',
        environmentId: activeEnv.id,
        environmentName: activeEnv.name,
        collectionId: col?.id,
        collectionName: col?.name,
      };
    }
  }

  if (col) {
    const colRow = (col.variables || []).find(
      (r) => r && r.enabled !== false && String(r.key || '').trim() === key,
    );
    if (colRow) {
      return {
        key,
        value: coerceVariableValue(colRow.value, colRow.type),
        type: colRow.type,
        source: 'collection',
        environmentId: activeEnv?.id,
        environmentName: activeEnv?.name,
        collectionId: col.id,
        collectionName: col.name,
      };
    }
  }

  return {
    key,
    value: undefined,
    source: 'unset',
    environmentId: activeEnv?.id,
    environmentName: activeEnv?.name,
    collectionId: col?.id,
    collectionName: col?.name,
  };
}

/** One scope's definition of a variable. */
export interface VariableLayer {
  scopeId: string;
  scopeName: string;
  value: string;
}

/**
 * Return where a variable is defined: in the active environment, the
 * collection, or both. The environment value wins when both exist.
 */
export function variableLayers(
  project: Project | null | undefined,
  collectionId: string | undefined,
  key: string,
): { environment?: VariableLayer; collection?: VariableLayer } {
  const layers: { environment?: VariableLayer; collection?: VariableLayer } = {};
  const activeEnv = (project?.environments || []).find((env) => env.is_active);
  const envRow = (activeEnv?.variables || []).find((row) => row && row.enabled !== false && String(row.key || '').trim() === key);
  if (activeEnv && envRow) layers.environment = { scopeId: activeEnv.id, scopeName: activeEnv.name, value: String(envRow.value ?? '') };
  const col = collectionId ? (project?.collections || []).find((item) => item.id === collectionId) : undefined;
  const colRow = (col?.variables || []).find((row) => row && row.enabled !== false && String(row.key || '').trim() === key);
  if (col && colRow) layers.collection = { scopeId: col.id, scopeName: col.name, value: String(colRow.value ?? '') };
  return layers;
}

/** Whether a variable name suggests a credential whose value should be masked on screen. */
export function isSensitiveVariable(key: string): boolean {
  return /(token|secret|passw|pwd|api[_-]?key|apikey|auth|credential|private|session|cookie)/i.test(key);
}

/**
 * Merge enabled collection variables and active environment variables from the loaded project.
 */
export function resolveProjectVariables(
  project?: Project | null,
  collectionId?: string,
): Record<string, string | number | boolean | null> {
  const merged: Record<string, string | number | boolean | null> = {};
  if (!project) return merged;
  if (collectionId) {
    const col = (project.collections || []).find((c) => c.id === collectionId);
    for (const row of col?.variables || []) {
      if (row && row.enabled !== false && String(row.key || '').trim()) {
        merged[String(row.key).trim()] = coerceVariableValue(row.value, row.type);
      }
    }
  }
  const activeEnv = (project.environments || []).find((e) => e.is_active);
  if (activeEnv) {
    for (const row of activeEnv.variables || []) {
      if (row && row.enabled !== false && String(row.key || '').trim()) {
        merged[String(row.key).trim()] = coerceVariableValue(row.value, row.type);
      }
    }
  }
  return merged;
}

/**
 * Recursively substitute {{var}} placeholders across strings, arrays, and objects.
 */
export function interpolateValue<T>(value: T, variables: Record<string, string | number | boolean | null>): T {
  if (!variables || Object.keys(variables).length === 0) return value;
  if (typeof value === 'string') {
    const exact = value.match(/^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/);
    if (exact && Object.prototype.hasOwnProperty.call(variables, exact[1])) {
      return variables[exact[1]] as unknown as T;
    }
    return value.replace(VAR_REGEX, (full, key: string) => (
      Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key] ?? '') : full
    )) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => interpolateValue(item, variables)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = interpolateValue(v, variables);
    }
    return out as T;
  }
  return value;
}

/** Convert interpolated URL/header/query values back to HTTP text; bodies keep JSON primitives. */
function stringifyHttpValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stringifyHttpValue(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, stringifyHttpValue(item)]));
  }
  return value === null || value === undefined ? '' : String(value);
}

/**
 * Apply variable interpolation to an ApiRequest copy.
 */
export function interpolateApiRequest(
  request: ApiRequest,
  variables: Record<string, string | number | boolean | null>,
): ApiRequest {
  return {
    ...request,
    url: String(interpolateValue(request.url, variables) || ''),
    headers: stringifyHttpValue(interpolateValue(request.headers || {}, variables)) as Record<string, string>,
    query_params: stringifyHttpValue(interpolateValue(request.query_params || {}, variables)) as Record<string, unknown>,
    body: interpolateValue(request.body, variables),
  };
}

/**
 * Execute an HTTP request directly from the browser using fetch().
 * Throws a TypeError on CORS or network blocks so callers can fall back to the backend proxy.
 */
export async function sendBrowserRequest(
  request: ApiRequest,
  variables: Record<string, string | number | boolean | null>,
  timeoutMs = 60_000,
  selectedFiles: Record<string, File> = {},
  signal?: AbortSignal,
): Promise<HttpResult> {
  const resolved = interpolateApiRequest(request, variables);
  const rawUrl = String(resolved.url || '').trim();
  if (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://')) {
    throw new Error('Enter an absolute http:// or https:// URL.');
  }

  const urlObj = new URL(rawUrl);
  for (const [k, v] of Object.entries(resolved.query_params || {})) {
    if (k) urlObj.searchParams.set(k, String(v ?? ''));
  }

  const method = String(resolved.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(resolved.headers || {})) {
    if (k) headers[k] = String(v ?? '');
  }

  let body: BodyInit | undefined;
  if (!['GET', 'HEAD'].includes(method) && (
    resolved.body !== null && resolved.body !== undefined
    || resolved.body_type === 'urlencoded' || resolved.body_type === 'multipart'
  )) {
    if (resolved.body_type === 'urlencoded') {
      const fields = new URLSearchParams();
      for (const field of resolved.body_fields || []) {
        if (field.enabled && field.kind !== 'file' && field.key.trim()) {
          fields.append(String(field.key), String(field.value ?? ''));
        }
      }
      body = fields;
      Object.keys(headers).forEach((h) => {
        if (h.toLowerCase() === 'content-type') delete headers[h];
      });
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (resolved.body_type === 'multipart') {
      const fields = new FormData();
      for (const field of resolved.body_fields || []) {
        if (!field.enabled || !field.key.trim()) continue;
        if (field.kind === 'file') {
          const file = selectedFiles[field.id];
          if (!file) throw new Error('Choose a file for multipart field "' + field.key + '".');
          fields.append(String(field.key), file, file.name);
        } else {
          fields.append(String(field.key), String(field.value ?? ''));
        }
      }
      body = fields;
      Object.keys(headers).forEach((h) => {
        if (h.toLowerCase() === 'content-type') delete headers[h];
      });
    } else if (typeof resolved.body === 'string') {
      body = resolved.body;
    } else {
      body = JSON.stringify(resolved.body);
      if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
    }
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const forwardAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) forwardAbort();
  else signal?.addEventListener('abort', forwardAbort, { once: true });
  const started = performance.now();

  try {
    const response = await fetch(urlObj.toString(), {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const text = await response.text();
    const elapsedMs = Math.round((performance.now() - started) * 100) / 100;
    const respHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      respHeaders[key] = value;
    });
    return {
      status: response.status,
      elapsed_ms: elapsedMs,
      headers: respHeaders,
      body: text,
    };
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

function readJsonPath(root: unknown, rawPath: string): { found: boolean; value: unknown } {
  const cleaned = rawPath.trim().replace(/^\$\.?/, '');
  if (!cleaned) return { found: true, value: root };
  const parts = cleaned
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let cur: unknown = root;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return { found: false, value: undefined };
    }
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) {
        return { found: false, value: undefined };
      }
      cur = cur[idx];
    } else {
      const record = cur as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(record, part)) {
        return { found: false, value: undefined };
      }
      cur = record[part];
    }
  }
  return { found: true, value: cur };
}

/**
 * Evaluate enabled assertions against a browser HttpResult.
 */
export function evaluateClientAssertions(
  result: HttpResult,
  checks: Array<Record<string, unknown>>,
): HttpResult {
  const bodyText = typeof result.body === 'string' ? result.body : JSON.stringify(result.body ?? '');
  let parsedJson: unknown;
  let hasJson = false;
  try {
    parsedJson = JSON.parse(bodyText);
    hasJson = true;
  } catch {
    hasJson = false;
  }

  const assertionResults: AssertionResult[] = checks.map((check) => {
    const type = String(check.type || '');
    if (type === 'status') {
      const expected = Number(check.expected_status ?? 200);
      const passed = result.status === expected;
      return {
        type,
        passed,
        detail: passed
          ? `Status ${result.status} matched ${expected}.`
          : `Expected status ${expected}, got ${result.status}.`,
      };
    }
    if (type === 'body_contains') {
      const expected = String(check.value ?? '');
      const passed = bodyText.includes(expected);
      return {
        type,
        passed,
        detail: passed
          ? `Response body contains "${expected}".`
          : `Response body does not contain "${expected}".`,
      };
    }
    if (type === 'body_contains_fields') {
      const rawFields = Array.isArray(check.fields) ? check.fields : [];
      const fields = rawFields.map((field) => String(field).trim()).filter(Boolean);
      if (!hasJson) {
        return { type, passed: false, detail: 'Response body is not valid JSON for field checks.' };
      }
      if (!fields.length) {
        return { type, passed: false, detail: 'Add at least one required JSON field path.' };
      }
      const missing = fields.filter((path) => !readJsonPath(parsedJson, path).found);
      return {
        type,
        passed: missing.length === 0,
        detail: missing.length ? `Missing JSON fields: ${missing.join(', ')}.` : `Response contains all required JSON fields: ${fields.join(', ')}.`,
      };
    }
    if (type === 'jsonpath') {
      const path = String(check.path ?? '');
      const expected = String(check.expected_value ?? '');
      if (!hasJson) {
        return { type, passed: false, detail: `JSONPath ${path}: response is not valid JSON.` };
      }
      const { found, value } = readJsonPath(parsedJson, path);
      if (!found) {
        return { type, passed: false, detail: `JSONPath ${path} was not found.` };
      }
      const actualStr = typeof value === 'string' ? value : JSON.stringify(value);
      const passed = actualStr === expected;
      return {
        type,
        passed,
        detail: passed
          ? `${path} == ${expected}`
          : `${path}: expected "${expected}", got "${actualStr}".`,
      };
    }
    if (type === 'response_schema') {
      if (!hasJson) {
        return { type, passed: false, detail: 'Response is not valid JSON for schema check.' };
      }
      try {
        const schema = typeof check.schema === 'string' ? JSON.parse(check.schema) : check.schema;
        if (schema && typeof schema === 'object' && 'type' in schema) {
          const expectedType = String((schema as Record<string, unknown>).type);
          const actualType = Array.isArray(parsedJson) ? 'array' : parsedJson === null ? 'null' : typeof parsedJson;
          if (expectedType !== actualType) {
            return { type, passed: false, detail: `Schema expected type "${expectedType}", got "${actualType}".` };
          }
        }
        return { type, passed: true, detail: 'Response matched JSON schema.' };
      } catch {
        return { type, passed: false, detail: 'Invalid JSON schema definition.' };
      }
    }
    return { type, passed: false, detail: `Unsupported assertion type: ${type}` };
  });

  return {
    ...result,
    assertion_results: assertionResults,
    assertions_passed: assertionResults.every((item) => item.passed),
  };
}
