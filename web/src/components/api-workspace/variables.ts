import { extractVariableNames, isSensitiveVariable, resolveProjectVariables, resolveVariableDetails } from '@/lib/http-client';
import type { Collection, Project } from '@/types/api';

import type { Draft } from './draft';

/** Part of a request a variable appears in. */
export type VariablePlace = 'URL' | 'Params' | 'Headers' | 'Body' | 'Auth' | 'Collection auth';

/** One variable a request uses, and where. */
export interface UsedVariable {
  name: string;
  places: VariablePlace[];
}

/**
 * List every {{variable}} the request sends, in order of first appearance.
 *
 * Covers the URL, enabled params and headers, the body or its form fields,
 * and the request auth, or the collection auth when the request inherits it.
 *
 * @param draft - The request being edited.
 * @param collection - The collection it belongs to, for inherited auth.
 * @returns Variables with the parts of the request that use them.
 */
export function collectRequestVariables(draft: Draft, collection?: Collection): UsedVariable[] {
  const found = new Map<string, Set<VariablePlace>>();
  /** Record the variables found in texts under one place. */
  const add = (place: VariablePlace, ...texts: Array<string | null | undefined>) => {
    for (const name of extractVariableNames(...texts)) {
      if (!found.has(name)) found.set(name, new Set());
      found.get(name)?.add(place);
    }
  };

  add('URL', draft.url);
  for (const row of draft.query) if (row.enabled && row.key) add('Params', row.key, row.value);
  for (const row of draft.headers) if (row.enabled && row.key) add('Headers', row.key, row.value);
  if (draft.includeBody) {
    if (draft.bodyType === 'urlencoded' || draft.bodyType === 'multipart') {
      for (const field of draft.bodyFields) {
        if (field.enabled && field.key) add('Body', field.key, field.kind === 'text' ? field.value : '');
      }
    } else {
      add('Body', draft.body);
    }
  }
  if (draft.authType === 'bearer') add('Auth', draft.token);
  if (draft.authType === 'basic') add('Auth', draft.username, draft.password);
  if (draft.authType === 'apiKey') add('Auth', draft.apiKeyHeader, draft.apiKey);
  if (draft.authType === 'inherit' && collection?.auth && collection.auth.mode !== 'none') {
    const auth = collection.auth;
    if (auth.mode === 'bearer') add('Collection auth', auth.token);
    if (auth.mode === 'basic') add('Collection auth', auth.username, auth.password);
    if (auth.mode === 'apiKey') add('Collection auth', auth.apiKeyHeader, auth.apiKey);
  }

  return Array.from(found, ([name, places]) => ({ name, places: Array.from(places) }));
}

/** One run of the resolved URL: literal text, a substituted value, or an unset placeholder. */
export interface UrlPart {
  text: string;
  kind: 'text' | 'value' | 'masked' | 'unset';
  /** Variable name for value, masked and unset parts. */
  name?: string;
}

/**
 * Build the URL that Send will call, as display parts.
 *
 * Variables are substituted with their current values, credentials are
 * masked, unset ones stay as {{name}}, and enabled query rows are appended.
 *
 * @param draft - The request being edited.
 * @param project - Project with environments and collections.
 * @returns Parts in order, plus the plain resolved text for copying.
 */
export function resolvedUrlParts(draft: Draft, project: Project | null | undefined): { parts: UrlPart[]; text: string } {
  const parts: UrlPart[] = [];
  const variables = resolveProjectVariables(project, draft.collectionId);
  let plain = '';

  /** Split one text into parts, substituting variables. */
  const pushText = (text: string, encode: boolean) => {
    const regex = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      if (match.index > last) {
        const literal = text.slice(last, match.index);
        parts.push({ text: literal, kind: 'text' });
        plain += literal;
      }
      const name = match[1];
      const detail = resolveVariableDetails(project, draft.collectionId, name);
      if (detail.source === 'unset') {
        parts.push({ text: match[0], kind: 'unset', name });
        plain += match[0];
      } else {
        const raw = String(variables[name] ?? '');
        const value = encode ? encodeURIComponent(raw) : raw;
        parts.push({ text: isSensitiveVariable(name) ? '••••••' : value, kind: isSensitiveVariable(name) ? 'masked' : 'value', name });
        plain += value;
      }
      last = match.index + match[0].length;
    }
    if (last < text.length) {
      const literal = text.slice(last);
      parts.push({ text: literal, kind: 'text' });
      plain += literal;
    }
  };

  pushText(draft.url.trim(), false);
  const query = draft.query.filter((row) => row.enabled && row.key.trim());
  query.forEach((row, index) => {
    const joiner = index === 0 && !draft.url.includes('?') ? '?' : '&';
    parts.push({ text: joiner, kind: 'text' });
    plain += joiner;
    pushText(row.key.trim(), true);
    parts.push({ text: '=', kind: 'text' });
    plain += '=';
    pushText(row.value, true);
  });

  return { parts, text: plain };
}
