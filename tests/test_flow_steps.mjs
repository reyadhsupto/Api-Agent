/**
 * Unit tests for the flow step editor model
 * (web/src/components/test-cases/flow/stepModel.ts): ordering, copying saved
 * requests, moving and removing steps without breaking mappings, validation
 * that mirrors the backend, mapping destinations, refresh diffs, body text
 * and assertion detail parsing.
 *
 * Run with `node --test tests/test_flow_steps.mjs` (Node 22.18 or later).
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

const model = await import(new URL('components/test-cases/flow/stepModel.ts', SRC).href);

/** A three-step login, create, read flow with mappings between the steps. */
function flow() {
  return [
    { step_order: 1, endpoint: { name: 'Login', method: 'POST', url: '/login', headers: {}, query_params: {} }, assertions: { status: { enabled: true, expected_status: 200 } } },
    {
      step_order: 2,
      endpoint: { name: 'Create', method: 'POST', url: '/items', headers: {}, query_params: {} },
      variable_mappings: [{ from: '$.token', to: 'headers.Authorization', transform: 'Bearer {value}' }],
    },
    {
      step_order: 3,
      endpoint: { name: 'Read', method: 'GET', url: '/items/{id}', headers: {}, query_params: {} },
      variable_mappings: [
        { from: '2:$.id', to: 'request.path.id' },
        { from: '1:$.token', to: 'headers.Authorization' },
      ],
    },
  ].map((step) => ({ ...step }));
}

/** Mapping sources of every step, for compact comparisons. */
function sources(steps) {
  return steps.map((step) => (step.variable_mappings || []).map((item) => item.from));
}

test('orderSteps sorts by step_order, keeps ties stable, and fills in ids, checks and mappings', () => {
  const steps = model.orderSteps([
    { step_order: 2, step_id: 'b', endpoint: { url: '/b' } },
    { step_order: 1, endpoint: { url: '/a' }, assertions: { status: [], test_names: ['x'] } },
    { step_order: 2, step_id: 'c', endpoint: { url: '/c' } },
  ]);
  assert.deepEqual(steps.map((step) => step.endpoint.url), ['/a', '/b', '/c']);
  assert.deepEqual(steps.map((step) => step.step_order), [1, 2, 3]);
  assert.ok(steps[0].step_id);
  assert.equal(steps[1].step_id, 'b');
  // An explicit empty status list stays empty; unknown keys are dropped.
  assert.deepEqual(steps[0].assertions.status, []);
  assert.equal('test_names' in steps[0].assertions, false);
  // No status key means the executor checks for 200, so the editor shows it.
  assert.equal(steps[1].assertions.status.length, 1);
  assert.equal(steps[1].assertions.status[0].expected_status, 200);
  assert.deepEqual(steps[2].variable_mappings, []);
});

test('stepFromSaved copies the request as Send uses it, and honours include_body', () => {
  const saved = {
    id: 'r1', name: 'Create user', method: 'post', url: '{{base}}/users', collection_id: 'c1',
    headers: [{ key: 'X-Trace', value: '1', enabled: true }, { key: 'X-Off', value: '2', enabled: false }, { key: '', value: 'x', enabled: true }],
    query_params: { page: 1 },
    body: { name: 'A' }, include_body: false, body_type: 'json',
  };
  const step = model.stepFromSaved(saved);
  assert.equal(step.endpoint_id, 'r1');
  assert.equal(step.endpoint.method, 'POST');
  assert.equal(step.endpoint.collection_id, 'c1');
  assert.equal(step.endpoint.body, null);
  assert.deepEqual(step.endpoint.headers.map((row) => [row.key, row.enabled]), [['X-Trace', true], ['X-Off', false]]);
  assert.deepEqual(step.endpoint.query_params, [{ key: 'page', value: '1', enabled: true }]);
  assert.equal(step.assertions.status[0].expected_status, 200);
  assert.deepEqual(step.variable_mappings, []);
  assert.deepEqual(model.stepFromSaved({ ...saved, include_body: true }).endpoint.body, { name: 'A' });
});

test('moveStep keeps every mapping reading the step it read before', () => {
  const steps = model.orderSteps(flow());
  // Move "Read" to the front: its sources now point at later steps.
  const moved = model.moveStep(steps, 2, 0);
  assert.deepEqual(moved.steps.map((step) => step.endpoint.name), ['Read', 'Login', 'Create']);
  assert.deepEqual(sources(moved.steps), [['3:$.id', '2:$.token'], [], ['2:$.token']]);
  assert.deepEqual(moved.broken.map((ref) => [ref.step, ref.mapping]), [[1, 1], [1, 2]]);

  // Swapping Login and Create breaks Create's unprefixed source, which is made explicit.
  const swapped = model.moveStep(steps, 0, 1);
  assert.deepEqual(swapped.steps.map((step) => step.endpoint.name), ['Create', 'Login', 'Read']);
  assert.deepEqual(sources(swapped.steps), [['2:$.token'], [], ['1:$.id', '2:$.token']]);
  assert.deepEqual(swapped.broken.map((ref) => [ref.step, ref.mapping]), [[1, 1]]);

  const unchanged = model.moveStep(steps, 1, 1);
  assert.equal(unchanged.steps, steps);
});

test('removeStep renumbers later sources and reports mappings that lost theirs', () => {
  const steps = model.orderSteps(flow());
  const result = model.removeStep(steps, 1);
  assert.deepEqual(result.steps.map((step) => [step.step_order, step.endpoint.name]), [[1, 'Login'], [2, 'Read']]);
  // "2:$.id" read the removed step: it is reported and must be chosen again; "1:$.token" still reads Login.
  assert.deepEqual(sources(result.steps), [[], ['0:$.id', '1:$.token']]);
  assert.deepEqual(model.validateSteps(result.steps).map((issue) => issue.message), ['Step 2, value 1 must read an earlier step.']);
  // Removing the first of four steps shifts later sources down by one.
  const four = model.orderSteps([...flow(), { step_order: 4, endpoint: { url: '/x' }, variable_mappings: [{ from: '3:$.a', to: 'variables.a' }] }]);
  assert.deepEqual(sources(model.removeStep(four, 0).steps), [['0:$.token'], ['1:$.id', '0:$.token'], ['2:$.a']]);
  assert.deepEqual(result.broken.map((ref) => [ref.step, ref.mapping]), [[2, 1]]);
  assert.deepEqual(model.dependentsOf(steps, 0).map((ref) => [ref.step, ref.mapping]), [[2, 1], [3, 2]]);
});

test('validateSteps mirrors the backend rules', () => {
  assert.deepEqual(model.validateSteps([]).map((issue) => issue.message), ['A flow needs at least one step.']);
  const steps = model.orderSteps(flow());
  assert.deepEqual(model.validateSteps(steps), []);
  steps[0].endpoint = { ...steps[0].endpoint, url: ' ', method: 'GE T' };
  // Mappings on step 1 are ignored, as the backend drops them.
  steps[0].variable_mappings = [{ from: 'nope', to: 'nowhere' }];
  steps[2].variable_mappings = [
    { from: '', to: '' },
    { from: '3:$.id', to: 'request.path.id' },
    { from: 'token', to: 'headers.Authorization' },
    { from: '$.a', to: 'cookies.a' },
    { from: '$.a', to: '' },
  ];
  assert.deepEqual(model.validateSteps(steps).map((issue) => [issue.step, issue.mapping ?? null, issue.message]), [
    [1, null, 'Step 1 needs a request URL.'],
    [1, null, 'Step 1 has an invalid request method.'],
    [3, 1, 'Step 3, value 1 must read an earlier step.'],
    [3, 2, 'Step 3, value 2: the path must start with $, for example $.token.'],
    [3, 3, 'Step 3, value 3 has an unsupported destination.'],
    [3, 4, 'Step 3, value 4 needs a source and a destination.'],
  ]);
  const saved = model.stepsForSave(steps);
  assert.deepEqual(saved[0].variable_mappings, []);
  assert.equal(saved[2].variable_mappings.length, 4);
});

test('mapping destinations round-trip for every kind', () => {
  const targets = ['headers.Authorization', 'request.query.page', 'request.path.id', 'request.body', 'request.body.user.id', 'variables.token'];
  for (const to of targets) {
    const parsed = model.parseMappingTarget(to);
    assert.ok(parsed, to);
    assert.equal(model.buildMappingTarget(parsed), to);
  }
  assert.deepEqual(model.parseMappingTarget('request.body'), { kind: 'body', name: '' });
  assert.equal(model.parseMappingTarget('headers.'), null);
  assert.equal(model.parseMappingTarget('variables.bad name'), null);
  assert.deepEqual(model.parseMappingSource('2:$.id'), { step: 2, path: '$.id' });
  assert.deepEqual(model.parseMappingSource('$.id'), { step: null, path: '$.id' });
  assert.equal(model.describeMapping({ from: '$.token', to: 'headers.Authorization' }, 2), 'token from step 1 → Authorization header');
  assert.equal(model.describeMapping({ from: '1:$.id', to: 'variables.user_id' }, 3), 'id from step 1 → {{user_id}}');
  assert.equal(model.describeMapping({ from: '0:$.id', to: 'request.body.id' }, 2), 'id from a removed step → body.id');
});

test('requestDiff lists only what refreshing would change, and refreshStep keeps checks and mappings', () => {
  const saved = { id: 'r1', name: 'Read', method: 'GET', url: '/items/{id}', headers: [{ key: 'Accept', value: 'json', enabled: true }], query_params: [], body: null };
  const step = model.orderSteps(flow())[2];
  const copy = model.requestCopyOf(step.endpoint);
  assert.deepEqual(model.requestDiff(copy, saved).map((change) => change.field), ['headers']);
  const refreshed = model.refreshStep({ ...step, endpoint: { ...step.endpoint, contract: { kept: true } } }, saved);
  assert.deepEqual(refreshed.endpoint.headers, [{ key: 'Accept', value: 'json', enabled: true }]);
  assert.deepEqual(refreshed.endpoint.contract, { kept: true });
  assert.equal(refreshed.variable_mappings.length, 2);
  assert.equal(refreshed.assertions, step.assertions);
  assert.deepEqual(model.requestDiff(model.requestCopyOf(refreshed.endpoint), saved), []);
});

test('body text is stored as an object when it is JSON, and invalid JSON is an error only for json bodies', () => {
  assert.deepEqual(model.parseBodyText('{"a": 1}', 'json'), { value: { a: 1 }, error: null });
  assert.deepEqual(model.parseBodyText('{"a": 1}', undefined), { value: { a: 1 }, error: null });
  assert.equal(model.parseBodyText('{bad', 'json').error.startsWith('The body is not valid JSON'), true);
  assert.deepEqual(model.parseBodyText('{"id": {{user_id}}}', 'json'), { value: '{"id": {{user_id}}}', error: null });
  assert.equal(model.parseBodyText('{"id": {{user_id}}', 'json').error !== null, true);
  assert.deepEqual(model.parseBodyText('<a/>', 'xml'), { value: '<a/>', error: null });
  assert.deepEqual(model.parseBodyText('hello', 'text'), { value: 'hello', error: null });
  assert.deepEqual(model.parseBodyText('  ', 'json'), { value: null, error: null });
  assert.deepEqual(model.parseBodyText('{"a":1}', 'none'), { value: null, error: null });
  assert.equal(model.bodyToText({ a: 1 }), '{\n  "a": 1\n}');
});

test('assertion detail splits into one outcome per check', () => {
  const detail = "Status: expected 200, got 201 -> FAIL; Body contains 'id': PASS; JSONPath '$.a': expected 1, got 1 -> PASS; Response schema -> FAIL: 'id' is required";
  assert.deepEqual(model.splitAssertionDetail(detail), [
    { text: 'Status: expected 200, got 201', passed: false },
    { text: "Body contains 'id'", passed: true },
    { text: "JSONPath '$.a': expected 1, got 1", passed: true },
    { text: "Response schema: 'id' is required", passed: false },
  ]);
  assert.deepEqual(model.splitAssertionDetail('No assertions enabled'), [{ text: 'No assertions enabled', passed: null }]);
  assert.deepEqual(model.describeChecks({ status: { enabled: true, expected_status: 201 }, jsonpath: [{ enabled: true, path: '$.id' }] }), ['Status 201', '$.id = ""']);
});

const resolve = await import(new URL('components/test-cases/flow/resolve.ts', SRC).href);

/** A project with an active environment over a collection's variables. */
function variableProject() {
  return {
    environments: [
      { id: 'env-1', name: 'Staging', is_active: true, variables: [{ key: 'base_url', value: 'https://staging.test', enabled: true }, { key: 'off', value: 'x', enabled: false }] },
      { id: 'env-2', name: 'Prod', is_active: false, variables: [{ key: 'base_url', value: 'https://prod.test', enabled: true }] },
    ],
    collections: [{ id: 'col1', name: 'Shop', variables: [
      { key: 'base_url', value: 'https://collection.test', enabled: true },
      { key: 'password', value: 'hunter2', enabled: true },
      { key: 'region', value: 'eu', enabled: true },
    ] }],
  };
}

test('placeholders show the value a run would use, masking credentials', () => {
  const project = variableProject();
  const parts = resolve.templateParts('{{base_url}}/users/{{user_id}}?r={{region}}&p={{password}}', project, 'col1');
  assert.deepEqual(parts.map((part) => [part.kind, part.text]), [
    ['value', 'https://staging.test'], ['text', '/users/'], ['unset', '{{user_id}}'], ['text', '?r='],
    ['value', 'eu'], ['text', '&p='], ['masked', '••••••'],
  ]);
  assert.equal(parts[0].note, 'From the Staging environment.');
  assert.equal(parts[4].note, 'From the Shop collection.');
  // Without the collection only the environment applies.
  assert.equal(resolve.variableValue('region', project, undefined).kind, 'unset');
});

test('values a step takes from earlier responses are shown as coming from that step', () => {
  const step = { step_order: 2, endpoint: { url: '{{base_url}}/me' }, variable_mappings: [{ from: '1:$.token', to: 'variables.token' }, { from: '$.id', to: 'headers.X-Id' }] };
  const runtime = resolve.runtimeValues(step, 2);
  assert.deepEqual(runtime, { token: 'step 1' });
  const value = resolve.variableValue('token', variableProject(), 'col1', runtime);
  assert.equal(value.kind, 'runtime');
  assert.equal(value.note, 'Filled from the response of step 1 when the flow runs.');
  // URL path parts are listed apart from placeholders; unprefixed sources mean the previous step.
  const read = { endpoint: { url: '{{base_url}}/items/{id}' }, variable_mappings: [{ from: '$.id', to: 'request.path.id' }, { from: '1:$.token', to: 'variables.token' }] };
  assert.deepEqual(resolve.runtimePathValues(read, 3), { id: 'step 2' });
});

test('the collection comes from the step copy, else its saved request, as on the backend', () => {
  const endpoints = [{ id: 'e1', collection_id: 'col1' }, { id: 'e2', collection_id: 'col2' }];
  assert.equal(resolve.stepCollectionId({ endpoint_id: 'e1', endpoint: {} }, endpoints), 'col1');
  assert.equal(resolve.stepCollectionId({ endpoint_id: 'e1', endpoint: { collection_id: 'col9' } }, endpoints), 'col9');
  assert.equal(resolve.stepCollectionId({ endpoint: { id: 'e2' } }, endpoints), 'col2');
  assert.equal(resolve.caseCollectionId({ source_endpoint_id: 'e2', request: { collection_id: 'col9' } }, endpoints), 'col2');
  assert.equal(resolve.caseCollectionId({ request: { collection_id: 'col9' } }, endpoints), 'col9');
});

const flowData = await import(new URL('components/test-cases/flow/dataFlow.ts', SRC).href);

test('response fields list leaves with samples, first array items, and masked credentials', () => {
  const fields = flowData.fieldsOfBody('{"access_token":"eyJhbGciOiJIUzI1NiJ9.x","user":{"id":7,"roles":["admin"]},"items":[{"id":"a"},{"id":"b"}],"empty":[]}');
  assert.deepEqual(fields.map((field) => [field.path, field.sample]), [
    ['$.access_token', 'eyJhbG…'], ['$.user.id', '7'], ['$.user.roles[0]', 'admin'], ['$.items[0].id', 'a'],
  ]);
  assert.equal(fields[0].raw, 'eyJhbGciOiJIUzI1NiJ9.x');
  assert.deepEqual(flowData.fieldsOfBody('not json'), []);
  assert.deepEqual(flowData.fieldsOfContract({ response_fields: [{ name: 'token', json_path: '$.token' }, { name: 'x' }] }).map((field) => field.path), ['$.token']);
});

test('request slots offer placeholders first, then headers, query, path parts, body fields and new places', () => {
  const copy = {
    method: 'POST', url: '{{base_url}}/items/{id}',
    headers: [{ key: 'Authorization', value: 'Bearer {{token}}', enabled: true }, { key: 'X-Off', value: '1', enabled: false }],
    query_params: [{ key: 'expand', value: 'owner', enabled: true }],
    body: { owner: { id: '' }, title: 'Lamp' },
  };
  const slots = flowData.requestSlots(copy);
  assert.deepEqual(slots.map((slot) => slot.id), [
    'variable:base_url', 'variable:token', 'header:Authorization', 'query:expand', 'path:id', 'bodyField:owner.id', 'bodyField:title',
    'new:header', 'new:query', 'new:bodyField', 'new:variable', 'body:',
  ]);
  assert.equal(slots[1].detail, 'Used in Authorization header.');
  // With saved values known, placeholders that need a value come first and saved ones say so.
  const withSaved = flowData.requestSlots(copy, (name) => (name === 'base_url' ? 'https://staging.test' : undefined));
  assert.deepEqual(withSaved.slice(0, 2).map((slot) => [slot.id, slot.label, Boolean(slot.saved)]), [
    ['variable:token', '{{token}}', false], ['variable:base_url', '{{base_url}} (saved)', true],
  ]);
  assert.match(withSaved[1].detail, /saved value \(https:\/\/staging.test\)/);
  assert.equal(flowData.slotIdFor(slots, { kind: 'header', name: 'token' }), 'new:header');
  assert.equal(flowData.slotIdFor(slots, { kind: 'variable', name: 'token' }), 'variable:token');
  assert.equal(flowData.slotIdFor(slots, { kind: 'body', name: '' }), 'body:');
});

test('the preview shows what the request will send', () => {
  const copy = { method: 'GET', url: '{{base_url}}/items/{id}', headers: [{ key: 'Authorization', value: 'Bearer {{token}}', enabled: true }], query_params: [], body: null };
  assert.deepEqual(flowData.previewLines(copy, { kind: 'variable', name: 'token' }, '', 'abc'), ['Authorization: Bearer abc']);
  assert.deepEqual(flowData.previewLines(copy, { kind: 'header', name: 'token' }, 'Bearer {value}', 'abc'), ['token: Bearer abc']);
  assert.deepEqual(flowData.previewLines(copy, { kind: 'path', name: 'id' }, '', '42'), ['GET {{base_url}}/items/42']);
  assert.deepEqual(flowData.previewLines(copy, { kind: 'bodyField', name: 'owner.id' }, '', '7'), ['Body: {"owner": {"id": "7"}}']);
  assert.match(flowData.previewLines(copy, { kind: 'variable', name: 'session' }, '', 'x')[0], /is not used in this request yet/);
  assert.deepEqual(flowData.previewLines(copy, { kind: 'header', name: '' }, '', 'x'), []);
  assert.equal(flowData.sendModeOf('Bearer {value}'), 'bearer');
  assert.equal(flowData.sendModeOf(''), 'value');
  assert.equal(flowData.sendModeOf('Token {value}'), 'custom');
  assert.equal(flowData.transformFor('bearer', ''), 'Bearer {value}');
});

test('suggestions match placeholder and path names to earlier response fields', () => {
  const steps = model.orderSteps([
    { step_order: 1, endpoint: { name: 'Login', method: 'POST', url: '/login' } },
    { step_order: 2, endpoint: { name: 'Create', method: 'POST', url: '/items' } },
    { step_order: 3, endpoint: { name: 'Read', method: 'GET', url: '/items/{id}', headers: { Authorization: '{{token}}' } }, variable_mappings: [] },
  ]);
  const samples = {
    1: { fields: flowData.fieldsOfBody('{"access_token":"t-1","user":{"name":"ann"}}'), source: 'the last run' },
    2: { fields: flowData.fieldsOfBody('{"id":"42","owner_id":"7"}'), source: 'the last run' },
  };
  const suggestions = flowData.suggestMappings(steps, 3, samples);
  assert.deepEqual(suggestions.map((item) => [item.mapping.from, item.mapping.to, item.mapping.transform ?? null]), [
    ['1:$.access_token', 'variables.token', 'Bearer {value}'],
    ['2:$.id', 'request.path.id', null],
  ]);
  assert.equal(suggestions[0].text, 'Use access_token from step 1 (Login) for {{token}}');
  steps[2].variable_mappings = [{ from: '2:$.id', to: 'request.path.id' }];
  assert.deepEqual(flowData.suggestMappings(steps, 3, samples).map((item) => item.mapping.to), ['variables.token']);
  assert.deepEqual(flowData.suggestMappings(steps, 1, samples), []);
});

test('the data summary lists what each step gives and uses', () => {
  const steps = model.orderSteps(flow());
  assert.deepEqual(flowData.dataLinks(steps), [
    { fromStep: 1, toStep: 2, field: 'token', into: 'Authorization header' },
    { fromStep: 2, toStep: 3, field: 'id', into: '{id} in the URL' },
    { fromStep: 1, toStep: 3, field: 'token', into: 'Authorization header' },
  ]);
  assert.deepEqual(flowData.providedBy(steps, 0), [{ field: 'token', toSteps: [2, 3] }]);
  assert.deepEqual(flowData.providedBy(steps, 2), []);
});
