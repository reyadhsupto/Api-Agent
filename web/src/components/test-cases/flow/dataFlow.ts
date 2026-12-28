// Pure helpers for passing values between flow steps in plain terms: the
// fields an earlier response offers, the places in a request a value can go,
// what the request will send, suggestions when names match, and a summary of
// how data moves through the flow.

import { isSensitiveVariable } from '@/lib/http-client';
import type { FlowStep, VariableMapping } from '@/types/api';

import {
  buildMappingTarget, parseMappingSource, parseMappingTarget, pathParamsIn, requestCopyOf, sourceStepOf, stepName,
  type MappingKind, type MappingTarget, type RequestCopy,
} from './stepModel';

/** One field of a sample response. */
export interface ResponseField {
  /** JSONPath such as `$.data.access_token`. */
  path: string;
  /** Short sample value, masked for credentials; empty when only the path is known. */
  sample: string;
  /** The full sample text, for previews; empty when unknown. */
  raw: string;
}

/** Fields of one step's sample response and where the sample came from. */
export interface ResponseSample {
  fields: ResponseField[];
  /** Plain-words source, such as "the last run" or "the saved example OK". */
  source: string;
}

const FIELD_LIMIT = 300;

/** Mask a credential-like value, keeping a short start so it can be recognised. */
export function maskValue(key: string, value: string): string {
  if (!isSensitiveVariable(key) || value.length <= 6) return value;
  return value.slice(0, 6) + '…';
}

/** Cut a value to fit one line. */
function clip(value: string, size = 48): string {
  return value.length > size ? value.slice(0, size - 1) + '…' : value;
}

/**
 * List the fields of a JSON value as JSONPaths with sample values.
 *
 * Objects and arrays are walked; each leaf becomes one field. Arrays list
 * their first item only (`$.items[0].id`), which is what a later request
 * usually needs. At most 300 fields are returned.
 *
 * @param value - Parsed JSON.
 * @returns Leaf fields in document order.
 */
export function flattenFields(value: unknown): ResponseField[] {
  const fields: ResponseField[] = [];
  const walk = (node: unknown, path: string, key: string) => {
    if (fields.length >= FIELD_LIMIT) return;
    if (Array.isArray(node)) {
      if (node.length === 0) return;
      walk(node[0], path + '[0]', key);
      return;
    }
    if (node && typeof node === 'object') {
      Object.entries(node as Record<string, unknown>).forEach(([name, child]) => {
        const safe = /^[A-Za-z0-9_-]+$/.test(name) ? name : null;
        if (safe) walk(child, path + '.' + name, name);
      });
      return;
    }
    const raw = node === null ? 'null' : String(node);
    fields.push({ path, sample: clip(maskValue(key, raw)), raw });
  };
  walk(value, '$', '');
  return fields;
}

/**
 * Read a response body text into fields.
 *
 * @param body - Response body as text, or already parsed.
 * @returns Fields, or an empty list when the body is not JSON.
 */
export function fieldsOfBody(body: unknown): ResponseField[] {
  if (body === null || body === undefined || body === '') return [];
  if (typeof body !== 'string') return flattenFields(body);
  try {
    return flattenFields(JSON.parse(body));
  } catch {
    return [];
  }
}

/**
 * Fields known only by path, from an imported contract's response fields.
 *
 * @param contract - Saved request contract, if any.
 * @returns Fields without samples.
 */
export function fieldsOfContract(contract: unknown): ResponseField[] {
  const rows = contract && typeof contract === 'object' ? (contract as Record<string, unknown>).response_fields : null;
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => (row && typeof row === 'object' ? String((row as Record<string, unknown>).json_path || '') : ''))
    .filter((path) => path.startsWith('$'))
    .map((path) => ({ path, sample: '', raw: '' }));
}

/** The value at a path in a sample, if the sample has it. */
export function sampleAt(sample: ResponseSample | undefined, path: string): ResponseField | undefined {
  return sample?.fields.find((field) => field.path === path.trim());
}

/** A place in a request where a value can go. */
export interface RequestSlot {
  /** Stable option id, `kind:name`, or `new:kind` for a name the person types. */
  id: string;
  group: 'Placeholders in this request' | 'Headers' | 'Query parameters' | 'URL path' | 'Body fields' | 'Somewhere new';
  /** Option label. */
  label: string;
  /** Where it is or what it does, in plain words. */
  detail: string;
  target: MappingTarget;
  /** The person types the name. */
  custom?: boolean;
  /** A placeholder that already has a saved value. */
  saved?: boolean;
}

/** Leaf field paths of a JSON object body, dot separated. */
function bodyFieldPaths(body: unknown): string[] {
  let value = body;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const paths: string[] = [];
  const walk = (node: unknown, prefix: string) => {
    if (paths.length >= 100) return;
    if (node && typeof node === 'object' && !Array.isArray(node)) {
      Object.entries(node as Record<string, unknown>).forEach(([key, child]) => walk(child, prefix ? prefix + '.' + key : key));
      return;
    }
    paths.push(prefix);
  };
  walk(value, '');
  return paths;
}

/** Where each `{{name}}` appears in a request, in words. */
function placeholderPlaces(copy: RequestCopy): Map<string, string[]> {
  const places = new Map<string, string[]>();
  const add = (text: unknown, where: string) => {
    const value = typeof text === 'string' ? text : text === null || text === undefined ? '' : JSON.stringify(text);
    for (const match of value.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g)) {
      const list = places.get(match[1]) || [];
      if (!list.includes(where)) list.push(where);
      places.set(match[1], list);
    }
  };
  add(copy.url, 'the URL');
  copy.headers.filter((row) => row.enabled !== false).forEach((row) => add(row.value, row.key + ' header'));
  copy.query_params.filter((row) => row.enabled !== false).forEach((row) => add(row.value, row.key + ' query parameter'));
  add(copy.body, 'the body');
  (copy.body_fields || []).filter((field) => field.enabled).forEach((field) => add(field.value, field.key + ' form field'));
  return places;
}

/**
 * List the places in a request where a value from an earlier step can go.
 *
 * `{{placeholders}}` come first, since filling one is usually what is wanted;
 * then headers, query parameters, `{path}` parts, body fields, and options to
 * add something new.
 *
 * Placeholders without a saved value are listed first: those are usually
 * the ones an earlier response should fill.
 *
 * @param copy - The step's request.
 * @param savedValue - The saved value shown for a placeholder, if it has one.
 * @returns Slots in display order.
 */
export function requestSlots(copy: RequestCopy, savedValue?: (name: string) => string | undefined): RequestSlot[] {
  const slots: RequestSlot[] = [];
  const placeholders: RequestSlot[] = [];
  placeholderPlaces(copy).forEach((where, name) => {
    const saved = savedValue?.(name);
    placeholders.push({
      id: 'variable:' + name, group: 'Placeholders in this request', label: '{{' + name + '}}' + (saved !== undefined ? ' (saved)' : ''),
      detail: 'Used in ' + where.join(', ') + (saved !== undefined ? '. It has a saved value (' + clip(saved, 30) + '); a value from a response replaces it for this step.' : '.'),
      target: { kind: 'variable', name }, saved: saved !== undefined,
    });
  });
  slots.push(...placeholders.filter((slot) => !slot.saved), ...placeholders.filter((slot) => slot.saved));
  copy.headers.filter((row) => row.enabled !== false && row.key.trim()).forEach((row) => {
    slots.push({
      id: 'header:' + row.key, group: 'Headers', label: row.key,
      detail: 'Replaces the whole header value' + (row.value ? ' (now "' + clip(String(row.value), 30) + '").' : '.'), target: { kind: 'header', name: row.key },
    });
  });
  copy.query_params.filter((row) => row.enabled !== false && row.key.trim()).forEach((row) => {
    slots.push({ id: 'query:' + row.key, group: 'Query parameters', label: row.key, detail: 'Replaces the parameter value.', target: { kind: 'query', name: row.key } });
  });
  pathParamsIn(copy.url).forEach((name) => {
    slots.push({ id: 'path:' + name, group: 'URL path', label: '{' + name + '}', detail: 'Replaces {' + name + '} in the URL.', target: { kind: 'path', name } });
  });
  bodyFieldPaths(copy.body).forEach((path) => {
    slots.push({ id: 'bodyField:' + path, group: 'Body fields', label: path, detail: 'Replaces this field in the JSON body.', target: { kind: 'bodyField', name: path } });
  });
  slots.push(
    { id: 'new:header', group: 'Somewhere new', label: 'A new header…', detail: 'Adds a header with the name you type.', target: { kind: 'header', name: '' }, custom: true },
    { id: 'new:query', group: 'Somewhere new', label: 'A new query parameter…', detail: 'Adds a query parameter with the name you type.', target: { kind: 'query', name: '' }, custom: true },
    { id: 'new:bodyField', group: 'Somewhere new', label: 'A new body field…', detail: 'Sets a field in the JSON body. Use dots for nesting, for example owner.id.', target: { kind: 'bodyField', name: '' }, custom: true },
    { id: 'new:variable', group: 'Somewhere new', label: 'A {{placeholder}} by name…', detail: 'Fills every {{name}} with this name in this request.', target: { kind: 'variable', name: '' }, custom: true },
    { id: 'body:', group: 'Somewhere new', label: 'The whole body', detail: 'Sends the value as the entire request body.', target: { kind: 'body', name: '' } },
  );
  return slots;
}

/**
 * The option a destination selects: an existing place when the request has it,
 * else the matching "new" option.
 *
 * @param slots - Slots of the request.
 * @param target - Stored destination.
 * @returns Slot id.
 */
export function slotIdFor(slots: RequestSlot[], target: MappingTarget): string {
  if (target.kind === 'body') return 'body:';
  const id = target.kind + ':' + target.name;
  if (target.name && slots.some((slot) => slot.id === id)) return id;
  // A path part that is no longer in the URL has no "new" option; the editor shows it as missing.
  if (target.kind === 'path') return id;
  return 'new:' + target.kind;
}

/** How a value is sent. */
export type SendMode = 'value' | 'bearer' | 'custom';

/** Read the stored format into a send mode. */
export function sendModeOf(transform: string | undefined): SendMode {
  const text = String(transform || '').trim();
  if (!text || text === '{value}') return 'value';
  if (text === 'Bearer {value}') return 'bearer';
  return 'custom';
}

/** The format stored for a send mode. */
export function transformFor(mode: SendMode, custom: string): string {
  if (mode === 'value') return '';
  if (mode === 'bearer') return 'Bearer {value}';
  return custom;
}

/** Apply a `{value}` format to a value. */
export function applyFormat(transform: string | undefined, value: string): string {
  const text = String(transform || '');
  return text.trim() ? text.split('{value}').join(value) : value;
}

/**
 * Describe in one or more lines what the request will send once the value is filled in.
 *
 * @param copy - The step's request.
 * @param target - Destination.
 * @param transform - Format.
 * @param value - Sample value, or a stand-in such as "‹access_token from step 1›".
 * @returns Lines such as `Authorization: Bearer eyJ…`.
 */
export function previewLines(copy: RequestCopy, target: MappingTarget | null, transform: string | undefined, value: string): string[] {
  if (!target || (target.kind !== 'body' && !target.name.trim())) return [];
  const filled = applyFormat(transform, value);
  const name = target.name.trim();
  if (target.kind === 'header') return [name + ': ' + filled];
  if (target.kind === 'query') return ['?' + name + '=' + filled];
  if (target.kind === 'path') return [copy.method + ' ' + copy.url.split('{' + name + '}').join(filled)];
  if (target.kind === 'bodyField') {
    const parts = name.split('.');
    const nested = parts.reduceRight<string>((inner, key) => '{"' + key + '": ' + inner + '}', JSON.stringify(filled));
    return ['Body: ' + nested];
  }
  if (target.kind === 'body') return ['Body: ' + filled];
  const pattern = new RegExp('\\{\\{\\s*' + name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&') + '\\s*\\}\\}', 'g');
  const lines: string[] = [];
  if (pattern.test(copy.url)) lines.push(copy.method + ' ' + copy.url.replace(pattern, filled));
  copy.headers.filter((row) => row.enabled !== false).forEach((row) => {
    const text = String(row.value ?? '');
    if (text.match(pattern)) lines.push(row.key + ': ' + text.replace(pattern, filled));
  });
  copy.query_params.filter((row) => row.enabled !== false).forEach((row) => {
    const text = String(row.value ?? '');
    if (text.match(pattern)) lines.push('?' + row.key + '=' + text.replace(pattern, filled));
  });
  const body = typeof copy.body === 'string' ? copy.body : copy.body ? JSON.stringify(copy.body) : '';
  if (body.match(pattern)) lines.push('Body: ' + clip(body.replace(pattern, filled), 80));
  (copy.body_fields || []).filter((field) => field.enabled).forEach((field) => {
    if (field.value.match(pattern)) lines.push(field.key + ' (form): ' + field.value.replace(pattern, filled));
  });
  return lines.length ? lines : ['{{' + name + '}} is not used in this request yet. Add it where the value belongs, for example Authorization: {{' + name + '}}.'];
}

/** Lowercase letters and digits only, for comparing names. */
function normalise(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Last key of a JSONPath, such as `access_token` for `$.data.access_token`. */
export function lastKey(path: string): string {
  const parts = path.replace(/\[[^\]]*\]/g, '').split('.');
  return parts[parts.length - 1] || '';
}

/** How well a response field name fits a slot name: 0 none, 1 partial, 2 exact. */
function nameScore(slotName: string, fieldName: string): number {
  const slot = normalise(slotName);
  const field = normalise(fieldName);
  if (!slot || !field) return 0;
  if (slot === field) return 2;
  const [short, long] = slot.length <= field.length ? [slot, field] : [field, slot];
  if (long.endsWith(short) && (short.length >= 4 || short === 'id' || short === 'token')) return 1;
  return 0;
}

/** A suggested value for a slot. */
export interface Suggestion {
  slot: RequestSlot;
  step: number;
  path: string;
  sample: string;
  mapping: VariableMapping;
  /** Plain-words description. */
  text: string;
}

/**
 * Suggest values for this step's placeholders and path parts when an earlier
 * response has a field with a matching name, such as `access_token` for
 * `{{token}}` or `id` for `{id}`.
 *
 * @param steps - Ordered steps.
 * @param position - 1-based position of the step to fill.
 * @param samples - Sample responses by 1-based step number.
 * @returns At most one suggestion per unfilled slot, best match first.
 */
export function suggestMappings(steps: FlowStep[], position: number, samples: Record<number, ResponseSample>): Suggestion[] {
  const step = steps[position - 1];
  if (!step || position < 2) return [];
  const copy = requestCopyOf(step.endpoint);
  const used = new Set((step.variable_mappings || []).map((mapping) => String(mapping.to || '').trim()));
  const suggestions: Suggestion[] = [];
  requestSlots(copy)
    .filter((slot) => !slot.custom && (slot.target.kind === 'variable' || slot.target.kind === 'path'))
    .forEach((slot) => {
      const to = buildMappingTarget(slot.target);
      if (used.has(to)) return;
      let best: { score: number; step: number; field: ResponseField } | null = null;
      for (let source = position - 1; source >= 1; source -= 1) {
        for (const field of samples[source]?.fields || []) {
          const score = nameScore(slot.target.name, lastKey(field.path));
          if (score && (!best || score > best.score)) best = { score, step: source, field };
        }
      }
      if (!best) return;
      const from = String(best.step) + ':' + best.field.path;
      const transform = slot.target.kind === 'variable' && /token/i.test(slot.target.name) && placeholderNeedsBearer(copy, slot.target.name) ? 'Bearer {value}' : undefined;
      suggestions.push({
        slot, step: best.step, path: best.field.path, sample: best.field.sample,
        mapping: { from, to, ...(transform ? { transform } : {}) },
        text: 'Use ' + lastKey(best.field.path) + ' from step ' + String(best.step) + ' (' + stepName(steps[best.step - 1], best.step) + ') for ' + slot.label,
      });
    });
  return suggestions;
}

/** Whether `{{name}}` stands alone as an Authorization header value, so it needs "Bearer ". */
function placeholderNeedsBearer(copy: RequestCopy, name: string): boolean {
  return copy.headers.some((row) => row.enabled !== false && row.key.toLowerCase() === 'authorization'
    && new RegExp('^\\s*\\{\\{\\s*' + name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&') + '\\s*\\}\\}\\s*$').test(String(row.value ?? '')));
}

/** One value passed between steps, for the flow summary. */
export interface DataLink {
  fromStep: number;
  toStep: number;
  /** Field name, such as `access_token`, or "the response". */
  field: string;
  /** Where it goes, in words. */
  into: string;
}

/** Where a destination is, in words. */
export function targetWords(to: unknown): string {
  const target = parseMappingTarget(to);
  if (!target) return String(to || 'somewhere');
  if (target.kind === 'header') return target.name + ' header';
  if (target.kind === 'query') return target.name + ' query parameter';
  if (target.kind === 'path') return '{' + target.name + '} in the URL';
  if (target.kind === 'bodyField') return 'body field ' + target.name;
  if (target.kind === 'body') return 'the whole body';
  return '{{' + target.name + '}}';
}

/** A field name for display: the path without `$.`. */
export function fieldWords(path: string): string {
  const text = path.trim().replace(/^\$\.?/, '');
  return text || 'the whole response';
}

/**
 * List every value passed between steps.
 *
 * @param steps - Ordered steps.
 * @returns Links in step order.
 */
export function dataLinks(steps: FlowStep[]): DataLink[] {
  return steps.flatMap((step, index) => (index === 0 ? [] : (step.variable_mappings || [])
    .filter((mapping) => String(mapping.from || '').trim() && String(mapping.to || '').trim())
    .map((mapping) => ({
      fromStep: sourceStepOf(mapping, index + 1),
      toStep: index + 1,
      field: fieldWords(parseMappingSource(mapping.from).path),
      into: targetWords(mapping.to),
    }))));
}

/**
 * What one step gives to later steps, grouped by field.
 *
 * @param steps - Ordered steps.
 * @param index - 0-based step position.
 * @returns Field names with the steps that use them.
 */
export function providedBy(steps: FlowStep[], index: number): Array<{ field: string; toSteps: number[] }> {
  const byField = new Map<string, number[]>();
  dataLinks(steps).filter((link) => link.fromStep === index + 1).forEach((link) => {
    const list = byField.get(link.field) || [];
    if (!list.includes(link.toStep)) list.push(link.toStep);
    byField.set(link.field, list);
  });
  return [...byField.entries()].map(([field, toSteps]) => ({ field, toSteps }));
}

export type { MappingKind };
