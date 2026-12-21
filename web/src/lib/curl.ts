// Helper for formatting an HTTP request into a shell-safe cURL command.

import type { RequestBodyField, RequestBodyType, ValueRow } from '@/types/api';

function shellEscape(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function enabledPairs(source: ValueRow[] | Record<string, unknown> | undefined): Array<[string, string]> {
  if (!source) return [];
  if (Array.isArray(source)) {
    return source
      .filter((row) => row && row.enabled !== false && String(row.key || '').trim())
      .map((row) => [String(row.key).trim(), String(row.value ?? '')]);
  }
  return Object.entries(source).map(([k, v]) => [k, String(v ?? '')]);
}

export interface CurlSource {
  method: string;
  url: string;
  headers?: ValueRow[] | Record<string, unknown>;
  query_params?: ValueRow[] | Record<string, unknown>;
  body?: unknown;
  include_body?: boolean;
  body_type?: RequestBodyType;
  body_fields?: RequestBodyField[];
}

/**
 * Build a copyable cURL command from a playground draft or saved request.
 */
export function buildCurlCommand(req: CurlSource): string {
  const method = String(req.method || 'GET').toUpperCase();
  const baseUrl = String(req.url || '').trim();
  const params = enabledPairs(req.query_params);
  let fullUrl = baseUrl;
  if (params.length > 0 && baseUrl) {
    const query = params
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&');
    fullUrl = baseUrl + (baseUrl.includes('?') ? '&' : '?') + query;
  }

  const parts: string[] = ['curl', '-X', method, shellEscape(fullUrl || 'http://localhost')];
  for (const [k, v] of enabledPairs(req.headers)) {
    if ((req.body_type === 'multipart' || req.body_type === 'urlencoded') && k.toLowerCase() === 'content-type') continue;
    parts.push('-H', shellEscape(`${k}: ${v}`));
  }

  const hasBody = req.include_body !== false && (
    req.body_type === 'urlencoded' || req.body_type === 'multipart'
      ? (req.body_fields || []).some((field) => field.enabled && field.key.trim())
      : req.body !== null && req.body !== undefined && req.body !== ''
  );
  if (hasBody && !['GET', 'HEAD'].includes(method)) {
    if (req.body_type === 'multipart') {
      for (const field of req.body_fields || []) {
        if (!field.enabled || !field.key.trim()) continue;
        const value = field.kind === 'file' ? '@' + (field.filename || 'CHOOSE_FILE') : field.value;
        parts.push('-F', shellEscape(field.key + '=' + value));
      }
    } else if (req.body_type === 'urlencoded') {
      for (const field of req.body_fields || []) {
        if (!field.enabled || !field.key.trim()) continue;
        parts.push('--data-urlencode', shellEscape(field.key + '=' + field.value));
      }
    } else {
      const bodyStr = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (bodyStr.trim()) parts.push('-d', shellEscape(bodyStr));
    }
  }
  return parts.join(' ');
}
