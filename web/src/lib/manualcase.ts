// Helpers that build an editable test case from saved project requests.

import { emptyAssertions } from '@/components/ui/AssertionsEditor';
import type { ApiRequest, SavedRequest, TestCase, ValueRow } from '@/types/api';

/**
 * Turn stored header rows, or a legacy mapping, into a plain header object.
 *
 * @param headers - Row list or key/value mapping.
 * @returns Enabled headers only.
 */
function headerMap(headers: SavedRequest['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(headers)) {
    headers.forEach((row: ValueRow) => {
      if (row && row.key && row.enabled !== false) out[row.key] = String(row.value ?? '');
    });
    return out;
  }
  if (headers && typeof headers === 'object') {
    Object.entries(headers as Record<string, unknown>).forEach(([key, value]) => {
      out[key] = String(value ?? '');
    });
  }
  return out;
}

/**
 * Turn stored query rows into a plain query object.
 *
 * @param params - Row list or key/value mapping.
 * @returns Enabled parameters only.
 */
function queryMap(params: SavedRequest['query_params']): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (Array.isArray(params)) {
    params.forEach((row: ValueRow) => {
      if (row && row.key && row.enabled !== false) out[row.key] = row.value;
    });
    return out;
  }
  if (params && typeof params === 'object') {
    Object.entries(params as Record<string, unknown>).forEach(([key, value]) => {
      out[key] = value;
    });
  }
  return out;
}

/**
 * Copy one saved request into the request shape a test case executes.
 *
 * A request saved with no body must not carry the previous body into the case,
 * which is why include_body is honoured rather than ignored.
 *
 * @param request - Saved request record.
 * @returns Executable request payload.
 */
function requestOf(request: SavedRequest): ApiRequest {
  return {
    method: request.method,
    url: request.url,
    headers: headerMap(request.headers),
    query_params: queryMap(request.query_params),
    body: request.include_body === false ? null : ((request.body ?? null) as ApiRequest['body']),
  };
}

/**
 * Build an editable test case from saved requests.
 *
 * @param requests - One request for a single case, an ordered list for a flow.
 * @param name - Case name; falls back to the saved request name or URL.
 * @param isFlow - Whether to build a multi-step flow.
 * @returns New case with default assertions and a fresh id.
 */
export function buildManualCase(
  requests: SavedRequest[], name: string, isFlow: boolean,
): TestCase {
  const title = name.trim();
  if (isFlow) {
    const steps = requests.map((request, index) => ({
      step_id: crypto.randomUUID(),
      step_order: index + 1,
      endpoint_id: request.id,
      endpoint: { ...requestOf(request), id: request.id, name: request.name },
      description: '',
      assertions: emptyAssertions(),
      variable_mappings: [],
    }));
    return {
      id: crypto.randomUUID(),
      type: 'manual',
      case_kind: 'flow',
      name: title || 'Manual flow',
      description: '',
      is_flow: true,
      steps,
    };
  }

  const first = requests[0];
  return {
    id: crypto.randomUUID(),
    type: 'manual',
    name: title || first.name || first.url || 'Manual test',
    description: '',
    is_flow: false,
    source_endpoint_id: first.id,
    source_endpoint_name: first.name || first.url,
    request: requestOf(first),
    assertions: emptyAssertions(),
  };
}
