/**
 * Mask and trim what the runner shows and keeps.
 *
 * Credential values never leave the browser in run history: headers such as
 * Authorization and Cookie, query parameters and JSON fields whose names look
 * like credentials are replaced with a mask, and bodies and console output are
 * cut to fixed sizes.
 */
import { isSensitiveVariable } from '@/lib/http-client';
import type {
  CollectionRunConfig, CollectionRunStatus, CollectionRunStep, CollectionRunSummary, RunDataFile, RunResponse, SentRequest,
} from '@/types/api';

export const MASK = '••••••';
/** Bodies kept per step, in characters. */
export const BODY_LIMIT = 20_000;
/** Console lines kept per step. */
export const CONSOLE_LIMIT = 200;
/** Data rows kept with a run. */
export const DATA_ROW_LIMIT = 100;

const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'api-key']);

/** Whether a header's value should be masked. */
export function isSensitiveHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return SENSITIVE_HEADERS.has(lower) || isSensitiveVariable(lower);
}

/** Mask one header value, keeping an auth scheme such as "Bearer". */
function maskValue(value: string): string {
  const scheme = /^(Bearer|Basic|Token|Digest)\s+/i.exec(value);
  return scheme ? scheme[1] + ' ' + MASK : MASK;
}

/** Return headers with credential values masked. */
export function maskHeaders(headers: Record<string, string> | undefined | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers || {})) {
    out[key] = isSensitiveHeader(key) && String(value ?? '') ? maskValue(String(value)) : String(value ?? '');
  }
  return out;
}

/** Return a URL with credential-like query parameters masked. */
export function maskUrl(url: string): string {
  const queryAt = url.indexOf('?');
  if (queryAt < 0) return url;
  const hashAt = url.indexOf('#', queryAt);
  const query = url.slice(queryAt + 1, hashAt >= 0 ? hashAt : undefined);
  const masked = query.split('&').map((part) => {
    const eq = part.indexOf('=');
    if (eq < 0) return part;
    let key = part.slice(0, eq);
    try {
      key = decodeURIComponent(key);
    } catch {
      // Keep the raw key.
    }
    return isSensitiveVariable(key) ? part.slice(0, eq + 1) + MASK : part;
  }).join('&');
  return url.slice(0, queryAt + 1) + masked + (hashAt >= 0 ? url.slice(hashAt) : '');
}

/** Return a JSON value with credential-like fields masked, at any depth. */
function maskJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key, isSensitiveVariable(key) && item !== null && typeof item !== 'object' ? MASK : maskJson(item),
    ]));
  }
  return value;
}

/** Return body text with credential-like JSON fields masked; other text is unchanged. */
export function maskBody(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text;
  try {
    return JSON.stringify(maskJson(JSON.parse(trimmed)), null, 2);
  } catch {
    return text;
  }
}

/** Cut text to a limit and say whether it was cut. */
export function trimText(text: string, limit: number): { text: string; truncated: boolean } {
  return text.length > limit ? { text: text.slice(0, limit), truncated: true } : { text, truncated: false };
}

/** Return a step ready for history: masked, with bodies and console cut. */
function storedStep(step: CollectionRunStep, bodyLimit: number): CollectionRunStep {
  const sent: SentRequest | null = step.sent ? (() => {
    const body = trimText(maskBody(step.sent.body), bodyLimit);
    return {
      method: step.sent.method, url: maskUrl(step.sent.url), headers: maskHeaders(step.sent.headers),
      body: body.text, truncated: Boolean(step.sent.truncated || body.truncated),
    };
  })() : null;
  const response: RunResponse | null = step.response ? (() => {
    const body = trimText(maskBody(step.response.body), bodyLimit);
    return { ...step.response, headers: maskHeaders(step.response.headers), body: body.text, truncated: Boolean(step.response.truncated || body.truncated) };
  })() : null;
  const console = step.console.length > CONSOLE_LIMIT
    ? [...step.console.slice(0, CONSOLE_LIMIT), { level: 'warn' as const, text: (step.console.length - CONSOLE_LIMIT) + ' more console lines were not kept.', script: '', phase: 'post' as const }]
    : step.console;
  return { ...step, sent, response, console };
}

/** Return a data file with at most DATA_ROW_LIMIT rows. */
export function storedDataFile(data: RunDataFile | null | undefined): RunDataFile | null {
  if (!data) return null;
  return { ...data, rows: data.rows.slice(0, DATA_ROW_LIMIT) };
}

/** Return the totals of a list of steps. */
export function summarize(steps: CollectionRunStep[], iterations: number, iterationsDone: number, totalMs: number): CollectionRunSummary {
  const timed = steps.filter((step) => step.response);
  const responseMs = timed.reduce((sum, step) => sum + (step.response?.elapsed_ms || 0), 0);
  return {
    requests: steps.length,
    passed: steps.filter((step) => step.outcome === 'passed').length,
    failed: steps.filter((step) => step.outcome === 'failed').length,
    errors: steps.filter((step) => step.outcome === 'error').length,
    skipped: steps.filter((step) => step.outcome === 'skipped').length,
    tests_passed: steps.reduce((sum, step) => sum + step.tests.filter((test) => test.passed && !test.skipped).length, 0),
    tests_failed: steps.reduce((sum, step) => sum + step.tests.filter((test) => !test.passed).length, 0),
    iterations,
    iterations_done: iterationsDone,
    total_ms: Math.round(totalMs),
    avg_response_ms: timed.length ? Math.round(responseMs / timed.length) : 0,
  };
}

/** The body of POST /collection-runs. */
export interface CollectionRunPayload {
  collection_id: string | null;
  folder_id: string | null;
  name: string;
  status: CollectionRunStatus;
  message: string;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  summary: CollectionRunSummary;
  config: CollectionRunConfig;
  results: CollectionRunStep[];
}

/**
 * Return a finished run as history keeps it.
 *
 * @param bodyLimit - Characters kept per body; lowered on a retry after the
 *   server said the run was too large.
 */
export function serializeRun(
  run: Omit<CollectionRunPayload, 'results' | 'config'> & { config: CollectionRunConfig; results: CollectionRunStep[] },
  bodyLimit = BODY_LIMIT,
): CollectionRunPayload {
  return {
    ...run,
    config: { ...run.config, data_file: storedDataFile(run.config.data_file) },
    results: run.results.map((step) => storedStep(step, bodyLimit)),
  };
}
