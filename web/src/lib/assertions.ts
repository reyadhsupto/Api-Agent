import type { AssertionConfig, Assertions } from '@/types/api';

type AssertionType = keyof Assertions;

/** Assertion types in display order. */
export const ASSERTION_ORDER: AssertionType[] = ['status', 'body_contains', 'body_contains_fields', 'jsonpath', 'response_schema'];
const ORDER = ASSERTION_ORDER;

/** Return a unique identifier for a new assertion instance. */
export function newAssertionId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2);
}
const newId = newAssertionId;

/**
 * Build the empty assertion set used by a new case.
 *
 * @returns Every group present with no instances.
 */
export function emptyAssertions(): Assertions {
  return { status: [], body_contains: [], body_contains_fields: [], jsonpath: [], response_schema: [] };
}

/** Whether a single-object (older) assertion is an unused placeholder with nothing to check. */
function isPlaceholder(item: Record<string, unknown>): boolean {
  if (item.enabled !== false) return false;
  const values = [item.value, item.path, item.expected_value, item.expected_status, item.fields]
    .filter((value) => value !== undefined && value !== null && String(value).trim() !== '');
  const schema = String(item.schema ?? '').trim();
  return values.length === 0 && (schema === '' || schema === '{}');
}

/**
 * Read stored assertions into the editor's shape: a list per type.
 *
 * Cases generated before the list shape, and flows the backend fills in by
 * default, store each type as a single object such as
 * `status: {enabled: true, expected_status: 200}`. The executor accepts both
 * shapes, so both are read here; disabled empty single objects are dropped,
 * since they check nothing. Unknown keys and non-object items are ignored.
 *
 * @param source - Stored assertions in either shape, or anything else.
 * @returns Every type present as a list.
 */
export function normalizeAssertionGroups(source: unknown): Assertions {
  const base = emptyAssertions();
  if (!source || typeof source !== 'object' || Array.isArray(source)) return base;
  const record = source as Record<string, unknown>;
  ORDER.forEach((type) => {
    const group = record[type];
    const isList = Array.isArray(group);
    const items = isList ? group : group && typeof group === 'object' ? [group] : [];
    base[type] = items
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      .filter((item) => isList || !isPlaceholder(item))
      .map((item) => ({ ...item, id: typeof item.id === 'string' && item.id ? item.id : newId(), enabled: item.enabled !== false }) as AssertionConfig);
  });
  return base;
}

/** The list for one type, or an empty list when it is missing or not a list. */
export function groupOf(assertions: Assertions | undefined, type: AssertionType): AssertionConfig[] {
  const group = assertions?.[type];
  return Array.isArray(group) ? group : [];
}
