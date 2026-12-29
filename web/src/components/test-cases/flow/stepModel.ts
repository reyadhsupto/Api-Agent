// Pure helpers behind the flow step editor: ordering, building steps from
// saved requests, moving and removing steps without breaking the values they
// pass to each other, validation that mirrors the backend, and short
// descriptions for the step cards.

import { ASSERTION_ORDER, groupOf, newAssertionId, normalizeAssertionGroups } from '@/lib/assertions';
import type {
  Assertions, FlowStep, RequestBodyField, RequestBodyType, SavedRequest, ValueRow, VariableMapping,
} from '@/types/api';

/** Where a mapped value goes in the step's request. */
export type MappingKind = 'header' | 'query' | 'path' | 'bodyField' | 'body' | 'variable';

/** A parsed mapping destination. */
export interface MappingTarget {
  kind: MappingKind;
  /** Header, parameter, body field path or variable name; empty for the whole body. */
  name: string;
}

/** Mapping destinations in the order the editor offers them. */
export const MAPPING_KINDS: Array<{ value: MappingKind; label: string; needsName: boolean }> = [
  { value: 'header', label: 'Header', needsName: true },
  { value: 'query', label: 'Query parameter', needsName: true },
  { value: 'path', label: 'Path parameter', needsName: true },
  { value: 'bodyField', label: 'Body field', needsName: true },
  { value: 'body', label: 'Whole body', needsName: false },
  { value: 'variable', label: 'Variable', needsName: true },
];

const VARIABLE_NAME = /^[a-zA-Z0-9_.-]+$/;

/** A request copy as the step editor reads and writes it. */
export interface RequestCopy {
  id?: string;
  name?: string;
  method: string;
  url: string;
  headers: ValueRow[];
  query_params: ValueRow[];
  body?: unknown;
  body_type?: RequestBodyType;
  body_fields?: RequestBodyField[];
  collection_id?: string;
  [key: string]: unknown;
}

/** One validation message, tied to a step (1-based) and optionally a mapping (1-based). */
export interface StepIssue {
  step: number;
  mapping?: number;
  message: string;
}

/**
 * Read header or query values in either stored shape as rows.
 *
 * @param source - `[{key, value, enabled}]` rows or a `{name: value}` object.
 * @returns Rows, keeping disabled ones; blank keys are dropped.
 */
export function valueRows(source: unknown): ValueRow[] {
  if (Array.isArray(source)) {
    return source
      .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
      .filter((row) => String(row.key ?? '').trim() !== '')
      .map((row) => ({
        key: String(row.key),
        value: row.value === null || row.value === undefined ? '' : String(row.value),
        enabled: row.enabled !== false,
        ...(row.description ? { description: String(row.description) } : {}),
      }));
  }
  if (source && typeof source === 'object') {
    return Object.entries(source as Record<string, unknown>).map(([key, value]) => ({
      key,
      value: value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value),
      enabled: true,
    }));
  }
  return [];
}

/**
 * Read a step's endpoint copy into the editor's request shape.
 *
 * @param endpoint - Stored endpoint copy, possibly incomplete.
 * @returns Request copy with rows for headers and query.
 */
export function requestCopyOf(endpoint: unknown): RequestCopy {
  const source = (endpoint && typeof endpoint === 'object' ? endpoint : {}) as Record<string, unknown>;
  return {
    ...source,
    method: String(source.method || 'GET').toUpperCase(),
    url: String(source.url || ''),
    headers: valueRows(source.headers),
    query_params: valueRows(source.query_params),
  };
}

/**
 * Put a request copy into a step's endpoint slot.
 *
 * The executor reads headers and query either as an object or as rows, so the
 * rows are stored as they are and disabled ones survive a save.
 *
 * @param copy - Edited request copy.
 * @returns Value for `step.endpoint`.
 */
export function endpointOf(copy: RequestCopy): FlowStep['endpoint'] {
  return copy as unknown as FlowStep['endpoint'];
}

/**
 * Sort steps for display and editing, and fill in what the editor relies on.
 *
 * Steps are ordered by `step_order`, falling back to their stored position;
 * each gets a `step_id`, a list of mappings, and assertions in list form with
 * unknown keys dropped.
 *
 * @param steps - Stored steps in any order.
 * @returns New, ordered steps numbered from 1.
 */
export function orderSteps(steps: FlowStep[] | undefined): FlowStep[] {
  return [...(steps || [])]
    .filter((step): step is FlowStep => Boolean(step) && typeof step === 'object')
    .map((step, sourceIndex) => ({ step, sourceIndex }))
    .sort((left, right) => {
      const leftOrder = Number(left.step.step_order);
      const rightOrder = Number(right.step.step_order);
      const safeLeft = Number.isFinite(leftOrder) ? leftOrder : left.sourceIndex + 1;
      const safeRight = Number.isFinite(rightOrder) ? rightOrder : right.sourceIndex + 1;
      return safeLeft - safeRight || left.sourceIndex - right.sourceIndex;
    })
    .map(({ step }, index) => ({
      ...step,
      step_id: step.step_id ? String(step.step_id) : newAssertionId(),
      step_order: index + 1,
      endpoint: step.endpoint && typeof step.endpoint === 'object' ? step.endpoint : ({} as FlowStep['endpoint']),
      assertions: stepChecks(step.assertions),
      variable_mappings: Array.isArray(step.variable_mappings)
        ? step.variable_mappings.filter((item) => Boolean(item) && typeof item === 'object')
        : [],
    }));
}

/**
 * Read a step's checks as the executor runs them.
 *
 * A step stored without a status check still runs "status is 200", so that
 * check is made visible here and is kept when the step is saved.
 *
 * @param assertions - Stored step assertions in either shape.
 * @returns Assertion lists.
 */
export function stepChecks(assertions: unknown): Assertions {
  const groups = normalizeAssertionGroups(assertions);
  const hasStatusKey = Boolean(assertions) && typeof assertions === 'object' && 'status' in (assertions as Record<string, unknown>);
  if (!hasStatusKey) groups.status = [{ id: newAssertionId(), enabled: true, expected_status: 200 }];
  return groups;
}

/** Renumber steps 1..n after a change. */
function renumber(steps: FlowStep[]): FlowStep[] {
  return steps.map((step, index) => ({ ...step, step_order: index + 1 }));
}

/** The default check for a new step: the response status is 200. */
function defaultChecks(): Assertions {
  return {
    status: [{ id: newAssertionId(), enabled: true, expected_status: 200 }],
    body_contains: [],
    body_contains_fields: [],
    jsonpath: [],
    response_schema: [],
  };
}

/**
 * Copy a saved request into a request copy, as Send would use it.
 *
 * @param saved - Saved request from API Workspace.
 * @returns Request copy; the body is left out when the request is saved without one.
 */
export function requestFromSaved(saved: SavedRequest): RequestCopy {
  const copy: RequestCopy = {
    id: saved.id,
    name: saved.name,
    method: String(saved.method || 'GET').toUpperCase(),
    url: String(saved.url || ''),
    headers: valueRows(saved.headers),
    query_params: valueRows(saved.query_params),
    body: saved.include_body === false ? null : (saved.body ?? null),
  };
  if (saved.body_type) copy.body_type = saved.body_type;
  if (Array.isArray(saved.body_fields) && saved.body_fields.length) copy.body_fields = saved.body_fields.map((field) => ({ ...field }));
  if (saved.collection_id) copy.collection_id = saved.collection_id;
  return copy;
}

/**
 * Build a new flow step from a saved request.
 *
 * @param saved - Saved request to copy.
 * @returns Step with the request copy, a status 200 check and no mappings.
 */
export function stepFromSaved(saved: SavedRequest): FlowStep {
  return {
    step_id: newAssertionId(),
    step_order: 0,
    endpoint_id: saved.id,
    endpoint: endpointOf(requestFromSaved(saved)),
    description: '',
    assertions: defaultChecks(),
    variable_mappings: [],
  };
}

/**
 * Append a step built from a saved request.
 *
 * @param steps - Ordered steps.
 * @param saved - Saved request to copy.
 * @returns Steps with the new one last.
 */
export function addStep(steps: FlowStep[], saved: SavedRequest): FlowStep[] {
  return renumber([...steps, stepFromSaved(saved)]);
}

/**
 * Split a mapping source into its step number and JSONPath.
 *
 * @param from - `"N:$.path"` or `"$.path"`.
 * @returns `step` is null when the source has no step prefix, which the executor reads as the previous step.
 */
export function parseMappingSource(from: unknown): { step: number | null; path: string } {
  const text = typeof from === 'string' ? from.trim() : '';
  const match = /^(\d+):(.*)$/.exec(text);
  if (match) return { step: Number(match[1]), path: match[2] };
  return { step: null, path: text };
}

/** Build a mapping source with an explicit step number. */
export function buildMappingSource(step: number, path: string): string {
  return String(step) + ':' + path.trim();
}

/**
 * The step a mapping reads from, as a 1-based number.
 *
 * @param mapping - Mapping on the step at `position`.
 * @param position - 1-based position of the step holding the mapping.
 * @returns Source step; an unprefixed source reads the step just before.
 */
export function sourceStepOf(mapping: VariableMapping, position: number): number {
  const { step } = parseMappingSource(mapping.from);
  return step === null ? position - 1 : step;
}

/**
 * Parse a mapping destination.
 *
 * @param to - `headers.X`, `request.query.X`, `request.path.X`, `request.body[.X]` or `variables.X`.
 * @returns The destination, or null when it is not one the executor supports.
 */
export function parseMappingTarget(to: unknown): MappingTarget | null {
  const text = typeof to === 'string' ? to.trim() : '';
  if (text.startsWith('headers.') && text.length > 'headers.'.length) return { kind: 'header', name: text.slice('headers.'.length) };
  if (text.startsWith('request.query.') && text.length > 'request.query.'.length) return { kind: 'query', name: text.slice('request.query.'.length) };
  if (text.startsWith('request.path.') && text.length > 'request.path.'.length) return { kind: 'path', name: text.slice('request.path.'.length) };
  if (text === 'request.body') return { kind: 'body', name: '' };
  if (text.startsWith('request.body.') && text.length > 'request.body.'.length) return { kind: 'bodyField', name: text.slice('request.body.'.length) };
  if (text.startsWith('variables.') && VARIABLE_NAME.test(text.slice('variables.'.length))) return { kind: 'variable', name: text.slice('variables.'.length) };
  return null;
}

/**
 * Build a mapping destination from its parts.
 *
 * @param target - Destination kind and name.
 * @returns The `to` value the backend stores.
 */
export function buildMappingTarget(target: MappingTarget): string {
  const name = target.name.trim();
  if (target.kind === 'header') return 'headers.' + name;
  if (target.kind === 'query') return 'request.query.' + name;
  if (target.kind === 'path') return 'request.path.' + name;
  if (target.kind === 'bodyField') return name ? 'request.body.' + name : 'request.body';
  if (target.kind === 'variable') return 'variables.' + name;
  return 'request.body';
}

/** Mapping on a step, with the step number it sits on. */
export interface MappingRef {
  step: number;
  mapping: number;
  name: string;
}

/**
 * Move a step and keep every mapping pointing at the step it read before.
 *
 * Sources without a step number read the previous step, so they are made
 * explicit first. Afterwards, any mapping that would read the same or a later
 * step is reported; it is kept, so the editor can show it and the person can
 * fix it.
 *
 * @param steps - Ordered steps.
 * @param from - 0-based position of the step to move.
 * @param to - 0-based destination.
 * @returns The reordered steps and the mappings that no longer read an earlier step.
 */
export function moveStep(steps: FlowStep[], from: number, to: number): { steps: FlowStep[]; broken: MappingRef[] } {
  if (from === to || from < 0 || to < 0 || from >= steps.length || to >= steps.length) return { steps, broken: [] };
  const order = steps.map((_, index) => index);
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  // newPosition[oldIndex] = new 1-based position.
  const newPosition = new Map<number, number>();
  order.forEach((oldIndex, newIndex) => newPosition.set(oldIndex, newIndex + 1));
  const broken: MappingRef[] = [];
  const next = order.map((oldIndex, newIndex) => {
    const step = steps[oldIndex];
    const mappings = (step.variable_mappings || []).map((mapping, mappingIndex) => {
      const { path } = parseMappingSource(mapping.from);
      const oldSource = sourceStepOf(mapping, oldIndex + 1);
      const target = newPosition.get(oldSource - 1);
      if (target === undefined) {
        broken.push({ step: newIndex + 1, mapping: mappingIndex + 1, name: stepName(step, newIndex + 1) });
        return mapping;
      }
      if (target >= newIndex + 1) broken.push({ step: newIndex + 1, mapping: mappingIndex + 1, name: stepName(step, newIndex + 1) });
      return { ...mapping, from: buildMappingSource(target, path) };
    });
    return { ...step, variable_mappings: mappings };
  });
  return { steps: renumber(next), broken };
}

/**
 * Remove a step, renumber the sources that read later steps, and report the
 * mappings that read the removed one. Those are pointed at step 0, which
 * fails validation, so they cannot be saved until a new source is chosen.
 *
 * @param steps - Ordered steps.
 * @param index - 0-based position to remove.
 * @returns Remaining steps and the mappings that lost their source.
 */
export function removeStep(steps: FlowStep[], index: number): { steps: FlowStep[]; broken: MappingRef[] } {
  if (index < 0 || index >= steps.length) return { steps, broken: [] };
  const broken: MappingRef[] = [];
  const removedNumber = index + 1;
  const next = steps
    .map((step, position) => ({ step, oldNumber: position + 1 }))
    .filter(({ oldNumber }) => oldNumber !== removedNumber)
    .map(({ step, oldNumber }, newIndex) => {
      const mappings = (step.variable_mappings || []).map((mapping, mappingIndex) => {
        const { path } = parseMappingSource(mapping.from);
        const source = sourceStepOf(mapping, oldNumber);
        if (source === removedNumber) {
          broken.push({ step: newIndex + 1, mapping: mappingIndex + 1, name: stepName(step, newIndex + 1) });
          // Step 0 never exists, so the mapping fails validation until a new source is chosen,
          // instead of silently reading whichever step moved into the removed one's place.
          return { ...mapping, from: buildMappingSource(0, path) };
        }
        return { ...mapping, from: buildMappingSource(source > removedNumber ? source - 1 : source, path) };
      });
      return { ...step, variable_mappings: mappings };
    });
  return { steps: renumber(next), broken };
}

/**
 * Find the mappings on later steps that read a given step.
 *
 * @param steps - Ordered steps.
 * @param index - 0-based step position.
 * @returns References to dependent mappings.
 */
export function dependentsOf(steps: FlowStep[], index: number): MappingRef[] {
  const refs: MappingRef[] = [];
  steps.forEach((step, position) => {
    if (position <= index) return;
    (step.variable_mappings || []).forEach((mapping, mappingIndex) => {
      if (sourceStepOf(mapping, position + 1) === index + 1) {
        refs.push({ step: position + 1, mapping: mappingIndex + 1, name: stepName(step, position + 1) });
      }
    });
  });
  return refs;
}

/** A step's display name. */
export function stepName(step: FlowStep, position: number): string {
  const endpoint = (step.endpoint || {}) as unknown as Record<string, unknown>;
  const name = String(endpoint.name || '').trim();
  return name || String(step.description || '').trim() || 'Step ' + String(position);
}

/** Whether a mapping row is blank, which the backend skips. */
function isBlankMapping(mapping: VariableMapping): boolean {
  return !String(mapping.from || '').trim() && !String(mapping.to || '').trim();
}

/**
 * Check steps with the rules the backend applies on save.
 *
 * @param steps - Ordered steps.
 * @returns Issues, empty when the flow can be saved.
 */
export function validateSteps(steps: FlowStep[]): StepIssue[] {
  const issues: StepIssue[] = [];
  if (!steps.length) {
    issues.push({ step: 0, message: 'A flow needs at least one step.' });
    return issues;
  }
  steps.forEach((step, index) => {
    const number = index + 1;
    const endpoint = (step.endpoint || {}) as unknown as Record<string, unknown>;
    if (!String(endpoint.url || '').trim()) issues.push({ step: number, message: 'Step ' + number + ' needs a request URL.' });
    const method = String(endpoint.method || 'GET');
    if (!method.trim() || !/^[A-Za-z0-9-]+$/.test(method)) issues.push({ step: number, message: 'Step ' + number + ' has an invalid request method.' });
    if (number === 1) return;
    let counted = 0;
    (step.variable_mappings || []).forEach((mapping) => {
      if (isBlankMapping(mapping)) return;
      counted += 1;
      const label = 'Step ' + number + ', value ' + counted;
      const { step: source, path } = parseMappingSource(mapping.from);
      if (!String(mapping.from || '').trim() || !String(mapping.to || '').trim()) {
        issues.push({ step: number, mapping: counted, message: label + ' needs a source and a destination.' });
        return;
      }
      if (!path.startsWith('$')) issues.push({ step: number, mapping: counted, message: label + ': the path must start with $, for example $.token.' });
      if (source !== null && (source < 1 || source >= number)) issues.push({ step: number, mapping: counted, message: label + ' must read an earlier step.' });
      if (!parseMappingTarget(mapping.to)) issues.push({ step: number, mapping: counted, message: label + ' has an unsupported destination.' });
    });
  });
  return issues;
}

/**
 * Drop blank mapping rows and the mappings on step 1, as the backend does.
 *
 * @param steps - Ordered steps.
 * @returns Steps ready to save.
 */
export function stepsForSave(steps: FlowStep[]): FlowStep[] {
  return renumber(steps).map((step, index) => ({
    ...step,
    assertions: normalizeAssertionGroups(step.assertions),
    variable_mappings: index === 0 ? [] : (step.variable_mappings || []).filter((mapping) => !isBlankMapping(mapping)),
  }));
}

/** Short text for one value, cut to fit a chip. */
function short(value: unknown, size = 32): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return text.length > size ? text.slice(0, size - 1) + '…' : text;
}

/**
 * Describe each enabled check in a few words, for the step card chips.
 *
 * @param assertions - Step checks in either stored shape.
 * @returns One phrase per enabled check.
 */
export function describeChecks(assertions: unknown): string[] {
  const groups = normalizeAssertionGroups(assertions);
  return ASSERTION_ORDER.flatMap((type) => groupOf(groups, type)
    .filter((item) => item.enabled)
    .map((item) => {
      if (type === 'status') return 'Status ' + String(item.expected_status ?? 200);
      if (type === 'body_contains') return 'Body contains ' + short(item.value || '');
      if (type === 'body_contains_fields') return 'Requires fields ' + short(item.fields || []);
      // The executor compares text exactly, so an empty expected value means "is empty".
      if (type === 'jsonpath') return String(item.path || '$') + ' = ' + (item.expected_value ? short(item.expected_value, 20) : '""');
      return 'Matches schema';
    }));
}

/**
 * Describe a mapping for a chip, such as "$.token from step 1 → Authorization header".
 *
 * @param mapping - Mapping on the step at `position`.
 * @param position - 1-based step position.
 * @returns One-line description.
 */
export function describeMapping(mapping: VariableMapping, position: number): string {
  const { path } = parseMappingSource(mapping.from);
  const source = sourceStepOf(mapping, position);
  const target = parseMappingTarget(mapping.to);
  const into = !target ? String(mapping.to || '?')
    : target.kind === 'header' ? target.name + ' header'
    : target.kind === 'query' ? target.name + ' query parameter'
    : target.kind === 'path' ? '{' + target.name + '} in the URL'
    : target.kind === 'bodyField' ? 'body.' + target.name
    : target.kind === 'body' ? 'the body'
    : '{{' + target.name + '}}';
  const from = source < 1 ? 'a removed step' : 'step ' + String(source);
  const field = path.trim().replace(/^\$\.?/, '') || 'the whole response';
  return field + ' from ' + from + ' → ' + into;
}

/** `{{name}}` placeholders used anywhere in a request copy. */
export function placeholdersIn(copy: RequestCopy): string[] {
  const text = JSON.stringify([copy.url, copy.headers, copy.query_params, copy.body, copy.body_fields]);
  const found = new Set<string>();
  const pattern = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) found.add(match[1]);
  return [...found];
}

/** `{name}` path parameters in a URL, leaving `{{variables}}` out. */
export function pathParamsIn(url: string): string[] {
  return [...url.matchAll(/(?<!\{)\{([^{}]+)\}(?!\})/g)].map((match) => match[1]);
}

/** One field that differs between a step's copy and its saved request. */
export interface RequestChange {
  field: 'method' | 'url' | 'headers' | 'query' | 'body' | 'body type' | 'form fields';
  before: string;
  after: string;
}

/** Compare rows by meaning: enabled key/value pairs in order. */
function rowsText(rows: ValueRow[]): string {
  return rows.filter((row) => row.enabled !== false).map((row) => row.key + ': ' + String(row.value ?? '')).join('\n');
}

/** Body as comparable text. */
function bodyCompare(body: unknown): string {
  if (body === null || body === undefined || body === '') return '';
  if (typeof body === 'string') {
    try {
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      return body;
    }
  }
  return JSON.stringify(body, null, 2);
}

/** Form fields as comparable text. */
function fieldsText(fields: RequestBodyField[] | undefined): string {
  return (fields || []).filter((field) => field.enabled).map((field) => field.key + (field.kind === 'file' ? ' (file)' : ': ' + field.value)).join('\n');
}

/**
 * List what refreshing a step from its saved request would change.
 *
 * @param copy - The step's current request copy.
 * @param saved - The saved request it came from.
 * @returns Changed fields with their current and saved values.
 */
export function requestDiff(copy: RequestCopy, saved: SavedRequest): RequestChange[] {
  const fresh = requestFromSaved(saved);
  const changes: RequestChange[] = [];
  const add = (field: RequestChange['field'], before: string, after: string) => {
    if (before !== after) changes.push({ field, before, after });
  };
  add('method', copy.method, fresh.method);
  add('url', copy.url, fresh.url);
  add('headers', rowsText(copy.headers), rowsText(fresh.headers));
  add('query', rowsText(copy.query_params), rowsText(fresh.query_params));
  add('body type', String(copy.body_type || 'json'), String(fresh.body_type || 'json'));
  add('body', bodyCompare(copy.body), bodyCompare(fresh.body));
  add('form fields', fieldsText(copy.body_fields), fieldsText(fresh.body_fields));
  return changes;
}

/**
 * Replace a step's request copy with its saved request, keeping its checks,
 * mappings and description.
 *
 * @param step - Step to refresh.
 * @param saved - Saved request it came from.
 * @returns Refreshed step.
 */
export function refreshStep(step: FlowStep, saved: SavedRequest): FlowStep {
  const previous = (step.endpoint || {}) as unknown as Record<string, unknown>;
  const fresh = requestFromSaved(saved);
  // Keep fields the list view leaves out (contract, source excerpt) and scripts.
  const kept = Object.fromEntries(Object.entries(previous).filter(([key]) => !(key in fresh) && !['body_type', 'body_fields'].includes(key)));
  return { ...step, endpoint_id: saved.id, endpoint: endpointOf({ ...kept, ...fresh }) };
}

/** The saved request id a step was copied from. */
export function savedIdOf(step: FlowStep): string {
  const endpoint = (step.endpoint || {}) as unknown as Record<string, unknown>;
  return String(step.endpoint_id ?? endpoint.id ?? '');
}

/** Body editor text and the type it is shown as. */
export interface BodyDraft {
  text: string;
  error: string | null;
}

/**
 * Turn body editor text into the stored body.
 *
 * JSON bodies are stored as objects so mappings into body fields work; text
 * that does not parse is kept as text, except for the json body type, where
 * it is an error unless it parses once its placeholders are filled in.
 *
 * @param text - Editor text.
 * @param bodyType - Selected body type; undefined means json.
 * @returns The value to store, or an error.
 */
export function parseBodyText(text: string, bodyType: RequestBodyType | 'none' | undefined): { value: unknown; error: string | null } {
  const trimmed = text.trim();
  if (bodyType === 'none' || !trimmed) return { value: null, error: null };
  if (bodyType === 'urlencoded' || bodyType === 'multipart') return { value: null, error: null };
  if (bodyType === 'text' || bodyType === 'xml') return { value: text, error: null };
  try {
    return { value: JSON.parse(trimmed), error: null };
  } catch (caught) {
    // JSON with bare placeholders such as {"id": {{user_id}}} is sent as text
    // after the variables are filled in, so it is kept as text, not an error.
    if (isTemplatedJson(trimmed)) return { value: text, error: null };
    if (bodyType === 'json' || bodyType === undefined) {
      return { value: text, error: 'The body is not valid JSON' + (caught instanceof Error ? ': ' + caught.message : '.') };
    }
    return { value: text, error: null };
  }
}

/** Whether text is JSON once its `{{placeholders}}` are filled in. */
function isTemplatedJson(text: string): boolean {
  if (!/\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/.test(text)) return false;
  try {
    JSON.parse(text.replace(/\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/g, '0'));
    return true;
  } catch {
    return false;
  }
}

/** Render a stored body as editor text. */
export function bodyToText(body: unknown): string {
  if (body === null || body === undefined) return '';
  if (typeof body === 'string') return body;
  try {
    return JSON.stringify(body, null, 2);
  } catch {
    return String(body);
  }
}

/**
 * Split an assertion detail line into one entry per check.
 *
 * @param detail - Backend detail such as "Status: expected 200, got 200 -> PASS; Body contains 'id': FAIL".
 * @returns Entries with their outcome when the text names one.
 */
export function splitAssertionDetail(detail: unknown): Array<{ text: string; passed: boolean | null }> {
  const text = typeof detail === 'string' ? detail : '';
  return text.split(/;\s+/).map((part) => part.trim()).filter(Boolean).map((part) => {
    const match = /^(.*?)\s*(?:->|:)\s*(PASS|FAIL)(?::\s*([\s\S]*))?$/.exec(part);
    if (!match) return { text: part, passed: null };
    return { text: match[1].trim() + (match[3] ? ': ' + match[3].trim() : ''), passed: match[2] === 'PASS' };
  });
}
