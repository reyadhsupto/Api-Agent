// Show {{variable}} placeholders in test case requests with the values a run
// would use: the active environment over the request's collection, as the
// backend resolves them in `_case_variables`. Values a flow step takes from an
// earlier response through a `variables.NAME` mapping are only known at run
// time, so they are shown as coming from that step.

import { isSensitiveVariable, resolveVariableDetails } from '@/lib/http-client';
import type { FlowStep, Project, SavedRequest, TestCase } from '@/types/api';

import { parseMappingTarget, sourceStepOf } from './stepModel';

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/** Where a placeholder's value comes from. */
export type ValueKind = 'value' | 'masked' | 'unset' | 'runtime';

/** One run of a resolved text: literal, a value, a masked value, unset, or filled at run time. */
export interface TemplatePart {
  text: string;
  kind: 'text' | ValueKind;
  /** Variable name for non-literal parts. */
  name?: string;
  /** Where the value comes from, for a tooltip. */
  note?: string;
}

/** One placeholder used by a request, with its value. */
export interface VariableValue {
  name: string;
  kind: ValueKind;
  /** The value to show; masked for credentials, empty when unset. */
  display: string;
  /** Where the value comes from. */
  note: string;
}

/** Variables a step fills from earlier responses, by name, with a short source note. */
export type RuntimeValues = Record<string, string>;

/**
 * The collection whose variables a flow step runs with.
 *
 * @param step - Flow step.
 * @param endpoints - Saved requests, to look up the step's source request.
 * @returns Collection id, if known.
 */
export function stepCollectionId(step: FlowStep, endpoints: SavedRequest[]): string | undefined {
  const endpoint = (step.endpoint || {}) as unknown as Record<string, unknown>;
  if (endpoint.collection_id) return String(endpoint.collection_id);
  const id = String(step.endpoint_id ?? endpoint.id ?? '');
  return endpoints.find((item) => String(item.id) === id)?.collection_id || undefined;
}

/**
 * The collection whose variables a single case runs with: its source request's.
 *
 * @param testCase - Single case.
 * @param endpoints - Saved requests.
 * @returns Collection id, if known.
 */
export function caseCollectionId(testCase: TestCase, endpoints: SavedRequest[]): string | undefined {
  const id = String(testCase.source_endpoint_id || '');
  const fromSource = id ? endpoints.find((item) => String(item.id) === id)?.collection_id : undefined;
  return fromSource || (testCase.request?.collection_id ? String(testCase.request.collection_id) : undefined);
}

/**
 * Variables a step fills from earlier responses through `variables.NAME` mappings.
 *
 * @param step - Flow step.
 * @param position - Its 1-based position.
 * @returns Source notes by variable name.
 */
export function runtimeValues(step: FlowStep | undefined, position: number): RuntimeValues {
  const values: RuntimeValues = {};
  (step?.variable_mappings || []).forEach((mapping) => {
    const target = parseMappingTarget(mapping.to);
    if (target?.kind !== 'variable') return;
    const source = sourceStepOf(mapping, position);
    values[target.name] = source < 1 ? 'a removed step' : 'step ' + String(source);
  });
  return values;
}

/**
 * The URL path parts (`{id}`) a step fills from earlier responses.
 *
 * @param step - The flow step.
 * @param position - Its 1-based position.
 * @returns Source note ("step 2") by path part name.
 */
export function runtimePathValues(step: FlowStep | undefined, position: number): RuntimeValues {
  const values: RuntimeValues = {};
  (step?.variable_mappings || []).forEach((mapping) => {
    const target = parseMappingTarget(mapping.to);
    if (target?.kind !== 'path') return;
    const source = sourceStepOf(mapping, position);
    values[target.name] = source < 1 ? 'a removed step' : 'step ' + String(source);
  });
  return values;
}

/**
 * Look up one placeholder's value.
 *
 * @param name - Variable name.
 * @param project - Project with environments and collections.
 * @param collectionId - Collection the request runs with.
 * @param runtime - Values filled from earlier responses.
 * @returns The value to show and where it comes from.
 */
export function variableValue(
  name: string, project: Project | null | undefined, collectionId: string | undefined, runtime: RuntimeValues = {},
): VariableValue {
  if (runtime[name]) {
    return { name, kind: 'runtime', display: '{{' + name + '}}', note: 'Filled from the response of ' + runtime[name] + ' when the flow runs.' };
  }
  const detail = resolveVariableDetails(project, collectionId, name);
  if (detail.source === 'unset') {
    return { name, kind: 'unset', display: '', note: 'Not set in the active environment' + (collectionId ? ' or the collection.' : '.') };
  }
  const note = detail.source === 'environment'
    ? 'From the ' + (detail.environmentName || 'active') + ' environment.'
    : 'From the ' + (detail.collectionName || 'request\'s') + ' collection.';
  const raw = detail.value === null || detail.value === undefined ? '' : String(detail.value);
  if (isSensitiveVariable(name)) return { name, kind: 'masked', display: raw ? '••••••' : '', note };
  return { name, kind: 'value', display: raw, note };
}

/**
 * Split text into literal runs and placeholders filled with their values.
 *
 * @param text - Text with `{{name}}` placeholders.
 * @param project - Project with environments and collections.
 * @param collectionId - Collection the request runs with.
 * @param runtime - Values filled from earlier responses.
 * @returns Parts in order.
 */
export function templateParts(
  text: string, project: Project | null | undefined, collectionId: string | undefined, runtime: RuntimeValues = {},
): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let last = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ text: text.slice(last, index), kind: 'text' });
    const value = variableValue(match[1], project, collectionId, runtime);
    parts.push({
      text: value.kind === 'unset' || value.kind === 'runtime' ? match[0] : value.display,
      kind: value.kind,
      name: match[1],
      note: value.note,
    });
    last = index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), kind: 'text' });
  return parts;
}

/**
 * Values of the given placeholders, in order.
 *
 * @param names - Variable names.
 * @param project - Project with environments and collections.
 * @param collectionId - Collection the request runs with.
 * @param runtime - Values filled from earlier responses.
 * @returns One value per name.
 */
export function variableValues(
  names: string[], project: Project | null | undefined, collectionId: string | undefined, runtime: RuntimeValues = {},
): VariableValue[] {
  return names.map((name) => variableValue(name, project, collectionId, runtime));
}
