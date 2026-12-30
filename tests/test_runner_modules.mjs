/**
 * Unit tests for the collection runner's plain TypeScript modules: the data
 * file parser, history serialization (masking and trimming) and saved-request
 * lookup.
 *
 * Run with `node --test tests/test_runner_modules.mjs` (Node 22.18 or later,
 * which strips TypeScript types). A small resolve hook maps the web app's
 * "@/..." alias and extensionless relative imports to the .ts sources, so no
 * build step is needed.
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

const dataFile = await import(new URL('components/api-workspace/runner/dataFile.ts', SRC).href);
const serialize = await import(new URL('components/api-workspace/runner/serialize.ts', SRC).href);
const refs = await import(new URL('components/api-workspace/requestRefs.ts', SRC).href);

/** Return the message of the error a function throws. */
function errorOf(fn) {
  try {
    fn();
  } catch (error) {
    return error.message;
  }
  throw new Error('Expected an error.');
}

test('CSV: quotes, escaped quotes, CRLF, BOM and blank lines', () => {
  const text = '\ufeffuser,note\r\nann,"hello, ""world"""\r\n\r\nbob,"two\nlines"\r\n';
  const data = dataFile.parseDataFile('users.csv', text);
  assert.deepEqual(data.columns, ['user', 'note']);
  assert.deepEqual(data.rows, [
    { user: 'ann', note: 'hello, "world"' },
    { user: 'bob', note: 'two\nlines' },
  ]);
  assert.equal(data.total_rows, 2);
});

test('CSV: missing trailing cells become empty, extra cells are an error', () => {
  assert.deepEqual(dataFile.parseDataFile('a.csv', 'a,b\n1').rows, [{ a: '1', b: '' }]);
  assert.match(errorOf(() => dataFile.parseDataFile('a.csv', 'a,b\n1,2,3')), /Row 2 has 3 values but the header has 2 columns/);
});

test('CSV: parse errors give the line and the reason', () => {
  assert.equal(errorOf(() => dataFile.parseCsvRows('a,b\n1,2\n3,"open')), 'Line 3: unclosed quote.');
  assert.equal(errorOf(() => dataFile.parseCsvRows('a\n"x"y')), 'Line 2: unexpected text after a closing quote.');
  assert.equal(errorOf(() => dataFile.parseCsvRows('a\nx"y"')), 'Line 2: a quote can only start a field.');
  assert.equal(errorOf(() => dataFile.parseDataFile('a.csv', 'a,,c\n1,2,3')), 'Line 1: column 2 has no name.');
  assert.equal(errorOf(() => dataFile.parseDataFile('a.csv', 'a,a\n1,2')), 'Line 1: the column "a" appears twice.');
  assert.equal(errorOf(() => dataFile.parseDataFile('a.csv', '   ')), 'The file is empty.');
  assert.equal(errorOf(() => dataFile.parseDataFile('a.csv', 'a,b\n')), 'The file has no data rows.');
});

test('JSON data: array of objects; other values become JSON text', () => {
  const data = dataFile.parseDataFile('rows.json', '[{"id": 1, "tags": ["x"], "name": "a", "gone": null}, {"extra": "y"}]');
  assert.deepEqual(data.columns, ['id', 'tags', 'name', 'gone', 'extra']);
  assert.deepEqual(data.rows[0], { id: '1', tags: '["x"]', name: 'a', gone: '' });
  assert.match(errorOf(() => dataFile.parseDataFile('rows.json', '{"a": 1}')), /must be an array of objects/);
  assert.match(errorOf(() => dataFile.parseDataFile('rows.json', '[1]')), /Item 1 of the JSON array is not an object/);
  assert.match(errorOf(() => dataFile.parseDataFile('rows.json', '[{')), /The JSON file is not valid/);
});

test('data file row limit', () => {
  const rows = Array.from({ length: dataFile.DATA_FILE_MAX_ROWS + 1 }, (_, i) => String(i)).join('\n');
  assert.match(errorOf(() => dataFile.parseDataFile('a.csv', 'n\n' + rows)), /at most 1000/);
});

test('masking: headers keep the auth scheme, query and JSON fields are masked', () => {
  const { MASK } = serialize;
  assert.deepEqual(serialize.maskHeaders({ Authorization: 'Bearer abc', 'X-Api-Key': 'k', Accept: 'application/json', Cookie: '' }), {
    Authorization: 'Bearer ' + MASK, 'X-Api-Key': MASK, Accept: 'application/json', Cookie: '',
  });
  assert.equal(serialize.maskUrl('https://h/p?access_token=abc&page=2#top'), 'https://h/p?access_token=' + MASK + '&page=2#top');
  assert.equal(serialize.maskUrl('https://h/p'), 'https://h/p');
  const body = JSON.parse(serialize.maskBody('{"user": "ann", "password": "pw", "nested": [{"refresh_token": "r", "n": 1}], "auth": {"x": 1}}'));
  assert.deepEqual(body, { user: 'ann', password: MASK, nested: [{ refresh_token: MASK, n: 1 }], auth: { x: 1 } });
  assert.equal(serialize.maskBody('token=abc'), 'token=abc');
  assert.equal(serialize.maskBody('{not json'), '{not json');
});

/** Return a run step with the given parts. */
function step(overrides = {}) {
  return {
    id: 's1', iteration: 1, request_id: 'e1', name: 'Login', method: 'POST', outcome: 'passed', message: '',
    sent: { method: 'POST', url: 'https://h/login?api_key=k', headers: { Authorization: 'Basic xyz' }, body: '{"password":"p"}' },
    response: { status_code: 200, elapsed_ms: 40, size: 10, headers: { 'Set-Cookie': 'sid=1' }, body: 'x'.repeat(50) },
    tests: [{ name: 't', passed: true }], console: [], started_at: '', duration_ms: 40, ...overrides,
  };
}

test('serializeRun masks, trims bodies and console, and caps data rows', () => {
  const lines = Array.from({ length: serialize.CONSOLE_LIMIT + 5 }, (_, i) => ({ level: 'log', text: String(i), script: '', phase: 'post' }));
  const rows = Array.from({ length: serialize.DATA_ROW_LIMIT + 20 }, (_, i) => ({ n: String(i) }));
  const out = serialize.serializeRun({
    collection_id: 'c', folder_id: null, name: 'Run', status: 'completed', message: '', started_at: '', finished_at: '', duration_ms: 1,
    summary: {}, config: { data_file: { name: 'd.csv', columns: ['n'], rows, total_rows: rows.length } },
    results: [step({ console: lines })],
  }, 20);
  const [saved] = out.results;
  assert.equal(saved.sent.url, 'https://h/login?api_key=' + serialize.MASK);
  assert.equal(saved.sent.headers.Authorization, 'Basic ' + serialize.MASK);
  assert.ok(!saved.sent.body.includes('"p"'));
  assert.equal(saved.response.headers['Set-Cookie'], serialize.MASK);
  assert.equal(saved.response.body.length, 20);
  assert.equal(saved.response.truncated, true);
  assert.equal(saved.console.length, serialize.CONSOLE_LIMIT + 1);
  assert.match(saved.console.at(-1).text, /^5 more console lines/);
  assert.equal(out.config.data_file.rows.length, serialize.DATA_ROW_LIMIT);
  assert.equal(out.config.data_file.total_rows, rows.length);
});

test('summarize counts outcomes, tests and average response time', () => {
  const summary = serialize.summarize([
    step(),
    step({ outcome: 'failed', tests: [{ name: 'a', passed: false }, { name: 'b', passed: true }], response: { ...step().response, elapsed_ms: 60 } }),
    step({ outcome: 'error', response: null, tests: [] }),
    step({ outcome: 'skipped', response: null, tests: [{ name: 's', passed: true, skipped: true }] }),
  ], 2, 1, 1234.6);
  assert.deepEqual(summary, {
    requests: 4, passed: 1, failed: 1, errors: 1, skipped: 1, tests_passed: 2, tests_failed: 1,
    iterations: 2, iterations_done: 1, total_ms: 1235, avg_response_ms: 50,
  });
});

const project = {
  id: 'p1',
  collections: [
    { id: 'c1', name: 'Auth API', folders: [{ id: 'f1', name: 'Tokens' }] },
    { id: 'c2', name: 'Orders', folders: [] },
  ],
  endpoints: [
    { id: 'e1', name: 'Login', collection_id: 'c1', folder_id: 'f1' },
    { id: 'e2', name: 'Login', collection_id: 'c2', folder_id: null },
    { id: 'e3', name: 'Refresh token', collection_id: 'c1', folder_id: 'f1' },
    { id: 'e4', name: 'List orders', collection_id: 'c2', folder_id: null },
  ],
};

test('requestPath joins collection, folder and name', () => {
  assert.equal(refs.requestPath(project, project.endpoints[0]), 'Auth API/Tokens/Login');
  assert.equal(refs.requestPath(project, project.endpoints[1]), 'Orders/Login');
});

test('findSavedRequest: id, path, name, collection/name, path suffix and case-insensitive', () => {
  assert.equal(refs.findSavedRequest(project, 'e3').id, 'e3');
  assert.equal(refs.findSavedRequest(project, 'Orders/Login').id, 'e2');
  assert.equal(refs.findSavedRequest(project, 'Tokens/Login').id, 'e1');
  assert.equal(refs.findSavedRequest(project, 'Auth API/Login').id, 'e1');
  assert.equal(refs.findSavedRequest(project, 'auth api/refresh token').id, 'e3');
  assert.equal(refs.findSavedRequest(project, 'List orders').id, 'e4');
  assert.equal(refs.findSavedRequest(project, 'auth api/tokens/login').id, 'e1');
  assert.equal(refs.findSavedRequest(project, 'refresh TOKEN').id, 'e3');
});

test('findSavedRequest: ambiguous, unknown with suggestions, and empty', () => {
  assert.equal(errorOf(() => refs.findSavedRequest(project, 'Login')),
    '"Login" matches 2 saved requests: "Auth API/Tokens/Login", "Orders/Login". Use the full path or the request id.');
  assert.equal(errorOf(() => refs.findSavedRequest(project, 'List order')),
    'No saved request "List order" in this project. Did you mean "Orders/List orders"?');
  assert.equal(errorOf(() => refs.findSavedRequest(project, 'Auth API/Logn')),
    'No saved request "Auth API/Logn" in this project. Did you mean "Auth API/Tokens/Login"?');
  assert.equal(errorOf(() => refs.findSavedRequest(project, 'Completely different')),
    'No saved request "Completely different" in this project.');
  assert.match(errorOf(() => refs.findSavedRequest(project, '  ')), /^Name a saved request/);
});
