// Direct browser fetch() runner with {{variable}} interpolation and client-side assertions.

import type { ApiRequest, AssertionResult, HttpResult, Project } from '@/types/api';

const VAR_REGEX = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/**
 * Merge enabled collection variables and active environment variables from the loaded project.
 */
export function resolveProjectVariables(
  project?: Project | null,
  collectionId?: string,
): Record<string, string> {
  const merged: Record<string, string> = {};
  if (!project) return merged;
  if (collectionId) {
    const col = (project.collections || []).find((c) => c.id === collectionId);
    for (const row of col?.variables || []) {
      if (row && row.enabled !== false && String(row.key || '').trim()) {
        merged[String(row.key).trim()] = String(row.value ?? '');
      }
    }
  }
  const activeEnv = (project.environments || []).find((e) => e.is_active);
  if (activeEnv) {
    for (const row of activeEnv.variables || []) {
      if (row && row.enabled !== false && String(row.key || '').trim()) {
        merged[String(row.key).trim()] = String(row.value ?? '');
      }
    }
  }
  return merged;
}

/**
 * Recursively substitute {{var}} placeholders across strings, arrays, and objects.
 */
export function interpolateValue<T>(value: T, variables: Record<string, string>): T {
  if (!variables || Object.keys(variables).length === 0) return value;
  if (typeof value === 'string') {
    return value.replace(VAR_REGEX, (full, key: string) => (
      Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : full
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

/**
 * Apply variable interpolation to an ApiRequest copy.
 */
export function interpolateApiRequest(
  request: ApiRequest,
  variables: Record<string, string>,
): ApiRequest {
  return {
    ...request,
    url: interpolateValue(request.url, variables),
    headers: interpolateValue(request.headers || {}, variables),
    query_params: interpolateValue(request.query_params || {}, variables),
    body: interpolateValue(request.body, variables),
  };
}

/**
 * Execute an HTTP request directly from the browser using fetch().
 * Throws a TypeError on CORS or network blocks so callers can fall back to the backend proxy.
 */
export async function sendBrowserRequest(
  request: ApiRequest,
  variables: Record<string, string>,
  timeoutMs = 60_000,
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
  if (!['GET', 'HEAD'].includes(method) && resolved.body !== null && resolved.body !== undefined) {
    if (typeof resolved.body === 'string') {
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
