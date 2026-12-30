/**
 * Unit tests for grouping saved cases into collections and revisions when
 * choosing generation examples (web/src/lib/caseGroups.ts), and for reading
 * stored assertions in either shape (web/src/lib/assertions.ts).
 *
 * Run with `node --test tests/test_case_groups.mjs` (Node 22.18 or later).
 * The resolve hook is the one in tests/test_runner_modules.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const SRC = pathToFileURL(path.resolve(import.meta.dirname, '..', 'web', 'src') + '/').href;

const HOOK = `
const SRC = ${JSON.stringify(SRC)};
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) {
    return next(new URL(specifier.slice(2) + '.ts', SRC).href, context);
  }
  const relative = specifier.startsWith('./') || specifier.startsWith('../');
  if (relative && context.parentURL && context.parentURL.endsWith('.ts') && !/\\.[cm]?[jt]sx?$/.test(specifier)) {
    return next(specifier + '.ts', context);
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.startsWith(SRC) && url.endsWith('.ts')) return next(url, { ...context, format: 'module-typescript' });
  return next(url, context);
}`;
register('data:text/javascript,' + encodeURIComponent(HOOK), import.meta.url);

const groups = await import(new URL('lib/caseGroups.ts', SRC).href);
const assertions = await import(new URL('lib/assertions.ts', SRC).href);

/** Saved cases across two test collections, a General collection, two revisions, and none. */
function fixture() {
  const cases = [
    { id: 'a1', name: 'Login ok', test_collection_id: 't1', test_collection_name: 'Smoke', revision_id: 'r1' },
    { id: 'a2', name: 'Login ok', test_collection_id: 't1', test_collection_name: 'Smoke', revision_id: 'r2', source_case_id: 'a1' },
    { id: 'b1', name: 'Pay flow', is_flow: true, steps: [], test_collection_id: 't2' },
    { id: 'g1', name: 'Manual check', case_kind: 'general', case_collection_id: 'gc', case_collection_name: 'Manual' },
    { id: 'n1', name: 'Loose case' },
    { id: 'old', name: 'Refined away', superseded_by_activity_id: 'act' },
  ];
  const revisions = [
    { id: 'r2', label: 'Release 2', ordinal: 2, case_ids: ['a2'] },
    { id: 'r1', label: 'Release 1', ordinal: 1, case_ids: ['a1'] },
  ];
  return { cases, revisions };
}

test('collection groups hold current cases only, in a fixed order', () => {
  const { cases, revisions } = fixture();
  const result = groups.exampleGroupsByCollection(cases, revisions, [{ id: 't2', name: 'Checkout' }], [{ id: 'gc', name: 'Manual QA' }]);
  assert.deepEqual(result.map((group) => [group.key, group.name, group.cases.map((item) => item.id)]), [
    ['test:t2', 'Checkout', ['b1']],
    ['test:t1', 'Smoke', ['a2']],
    ['general:gc', 'Manual QA', ['g1']],
    ['none', 'No collection', ['n1']],
  ]);
  assert.equal(result[2].note, 'General');
});

test('revision groups list newest first, mark the latest, and end with unversioned cases', () => {
  const { cases, revisions } = fixture();
  const result = groups.exampleGroupsByRevision(cases, revisions);
  assert.deepEqual(result.map((group) => [group.name, group.note, group.cases.map((item) => item.id)]), [
    ['Release 2', 'latest', ['a2']],
    ['Release 1', undefined, ['a1']],
    ['Unversioned', undefined, ['b1', 'g1', 'n1']],
  ]);
});

test('older revision copies are historical; the newest is not', () => {
  const { cases, revisions } = fixture();
  const latest = groups.latestRevisionByScope(cases, revisions);
  assert.equal(groups.isHistoricalCase(cases[0], latest), true);
  assert.equal(groups.isHistoricalCase(cases[1], latest), false);
  assert.equal(groups.isHistoricalCase(cases[4], latest), false);
  assert.equal(groups.revisionScope(cases[3]), 'general:gc');
  assert.equal(groups.revisionScope(cases[4]), 'project');
});

test('toggling a group adds the missing cases in order, or clears a full group', () => {
  assert.deepEqual(groups.toggleGroup(['x', 'b'], ['a', 'b', 'c']), ['x', 'b', 'a', 'c']);
  assert.deepEqual(groups.toggleGroup(['x', 'a', 'b', 'c'], ['a', 'b', 'c']), ['x']);
  assert.deepEqual(groups.toggleGroup(['x'], []), ['x']);
});

test('empty input gives no groups', () => {
  assert.deepEqual(groups.exampleGroupsByCollection([], [], [], []), []);
  assert.deepEqual(groups.exampleGroupsByRevision([], []), []);
});

test('single-object assertions become lists and empty disabled placeholders are dropped', () => {
  const result = assertions.normalizeAssertionGroups({
    status: { enabled: true, expected_status: 201 },
    jsonpath: { path: '', enabled: false, expected_value: '' },
    body_contains: { value: 'created', enabled: false },
    response_schema: { enabled: false, schema: '{}' },
    test_names: ['ok'],
  });
  assert.deepEqual(result.status.map((item) => [item.enabled, item.expected_status]), [[true, 201]]);
  assert.equal(typeof result.status[0].id, 'string');
  assert.deepEqual(result.jsonpath, []);
  assert.deepEqual(result.response_schema, []);
  assert.deepEqual(result.body_contains.map((item) => [item.enabled, item.value]), [[false, 'created']]);
  assert.equal('test_names' in result, false);
});

test('list assertions keep every item, ids, and the enabled default', () => {
  const result = assertions.normalizeAssertionGroups({
    status: [{ id: 'a', expected_status: 200 }, { enabled: false, expected_status: 404 }, 'junk', null],
    body_contains: [],
  });
  assert.deepEqual(result.status.map((item) => [item.id === 'a' || typeof item.id, item.enabled, item.expected_status]),
    [[true, true, 200], ['string', false, 404]]);
  assert.deepEqual(result.jsonpath, []);
});

test('anything that is not an assertions object reads as empty', () => {
  for (const value of [undefined, null, 'x', 3, ['status']]) {
    assert.deepEqual(assertions.normalizeAssertionGroups(value), assertions.emptyAssertions());
  }
  assert.deepEqual(assertions.groupOf({ status: { enabled: true } }, 'status'), []);
});
