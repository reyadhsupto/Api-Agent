// Unit tests for the API Workspace script runtime (web/public/script-sandbox/runtime.js).
// Run: node --test tests/test_script_runtime.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/public/script-sandbox/runtime.js', import.meta.url), 'utf8');

/** Load the runtime the way the sandbox page does, in a fresh context. */
function loadRuntime() {
  const context = vm.createContext({ module: { exports: {} } });
  vm.runInContext(source, context);
  return context.module.exports.scriptRuntime();
}

/**
 * Run one job with a fake host.
 *
 * @param send - Answers 'sendRequest' calls with a raw response.
 * @param other - Answers every other host op, such as 'runRequest' and 'wait'.
 */
async function run(job, send = async () => ({ code: 200, headers: {}, body: '{}' }), other = undefined) {
  const runtime = loadRuntime();
  const host = (op, args) => {
    if (op === 'sendRequest') return send(args.request);
    if (other) return other(op, args);
    return Promise.reject(new Error('unexpected host op ' + op));
  };
  // Results cross the vm boundary; JSON makes them plain objects of this realm.
  return JSON.parse(JSON.stringify(await runtime.runJob({
    phase: 'post', request: { url: 'https://x.test/a', method: 'GET', headers: [], body: '' },
    variables: {}, info: { requestName: 'Login' }, ...job,
  }, host)));
}

test('pm.response.json() and ai.collectionVariables.set record a variable change', async () => {
  const result = await run({
    scripts: [{ label: 'Request', code: 'let response = pm.response.json();\nai.collectionVariables.set("token", response.access_token);' }],
    response: { code: 200, headers: { 'Content-Type': 'application/json' }, body: '{"access_token":"abc"}' },
  });
  assert.equal(result.error, null);
  assert.deepEqual(result.variables.collection, { set: { token: 'abc' }, unset: [] });
});

test('pm.test and pm.expect report passes and failures', async () => {
  const result = await run({
    scripts: [{
      label: 'Request',
      code: [
        'pm.test("status", () => pm.response.to.have.status(201));',
        'pm.test("body", () => { pm.expect(pm.response.json()).to.have.property("id", 7); pm.expect([1, 2]).to.include(2); });',
        'pm.test("fails", () => pm.expect(pm.response.json().id).to.be.below(5));',
        'pm.test("not", () => pm.expect("abc").to.not.equal("abd"));',
        'pm.test("deep", () => pm.expect({ a: [1] }).to.eql({ a: [1] }));',
        'pm.test("unsupported", () => pm.expect(1).to.be.within(0, 2));',
        'pm.test("async", async () => { await null; pm.expect(true).to.be.false; });',
      ].join('\n'),
    }],
    response: { code: 201, headers: {}, body: '{"id":7}' },
  });
  const byName = Object.fromEntries(result.tests.map((item) => [item.name, item]));
  assert.equal(byName.status.passed, true);
  assert.equal(byName.body.passed, true);
  assert.equal(byName.not.passed, true);
  assert.equal(byName.deep.passed, true);
  assert.equal(byName.fails.passed, false);
  assert.match(byName.fails.error, /expected 7 to be below 5/);
  assert.match(byName.unsupported.error, /"within" is not supported/);
  assert.equal(byName.async.passed, false);
  assert.equal(result.error, null);
});

test('await pm.sendRequest goes through the host and returns a response', async () => {
  const sent = [];
  const result = await run({
    phase: 'pre',
    scripts: [{
      label: 'Collection',
      code: [
        'const res = await ai.sendRequest({ url: "https://x.test/token", method: "post", header: { A: "1" }, body: { mode: "urlencoded", urlencoded: [{ key: "grant", value: "x" }] } });',
        'ai.environment.set("token", res.json().token);',
        'pm.sendRequest("https://x.test/ping", (err, r) => { console.log("callback", r.code); });',
      ].join('\n'),
    }],
  }, async (request) => {
    sent.push(JSON.parse(JSON.stringify(request)));
    return { code: 200, headers: {}, body: '{"token":"t1"}' };
  });
  assert.equal(result.error, null);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], { url: 'https://x.test/token', method: 'POST', headers: [{ key: 'A', value: '1' }], body: [{ key: 'grant', value: 'x' }], bodyMode: 'urlencoded' });
  assert.deepEqual(result.variables.environment.set, { token: 't1' });
  assert.equal(result.console[0].text, 'callback 200');
});

test('a script error reports its line and stops later scripts', async () => {
  const result = await run({
    scripts: [
      { label: 'Collection', code: 'console.log("first");\nconst x = null;\nx.y;' },
      { label: 'Request', code: 'console.log("never");' },
    ],
  });
  assert.equal(result.error.script, 'Collection');
  assert.equal(result.error.line, 3);
  assert.match(result.error.message, /TypeError/);
  assert.deepEqual(result.console.map((line) => line.text.split(':')[0]), ['first', 'Collection (line 3)']);
});

test('a syntax error is reported without running the script', async () => {
  const result = await run({ scripts: [{ label: 'Request', code: 'const = 1;' }] });
  assert.match(result.error.message, /SyntaxError/);
});

test('pre-request changes to the request come back; untouched requests return null', async () => {
  const changed = await run({
    phase: 'pre',
    request: { url: 'https://x.test/a', method: 'GET', headers: [{ key: 'A', value: '1' }], body: '' },
    scripts: [{ label: 'Request', code: 'pm.request.headers.upsert({ key: "a", value: "2" });\npm.request.headers.add({ key: "B", value: "3" });\npm.request.url = pm.variables.replaceIn("{{base}}/b");' }],
    variables: { local: {}, environment: {}, collection: { base: 'https://y.test' } },
  });
  assert.deepEqual(changed.request.headers, [{ key: 'A', value: '2' }, { key: 'B', value: '3' }]);
  assert.equal(changed.request.url, 'https://y.test/b');
  const untouched = await run({ phase: 'pre', scripts: [{ label: 'Request', code: 'console.log(pm.info.requestName, pm.info.eventName);' }] });
  assert.equal(untouched.request, null);
  assert.equal(untouched.console[0].text, 'Login prerequest');
});

test('variables resolve local, then environment, then collection; unset is recorded', async () => {
  const result = await run({
    scripts: [{ label: 'Request', code: 'pm.variables.set("x", "local");\nconsole.log(pm.variables.get("x"), pm.variables.get("y"), pm.variables.get("z"));\npm.collectionVariables.unset("z");\npm.collectionVariables.set("obj", { a: 1 });' }],
    variables: { local: {}, environment: { x: 'env', y: 'env' }, collection: { x: 'col', y: 'col', z: 'col' } },
  });
  assert.equal(result.console[0].text, 'local env col');
  assert.deepEqual(result.variables.local.set, { x: 'local' });
  assert.deepEqual(result.variables.collection, { set: { obj: '{"a":1}' }, unset: ['z'] });
});

test('console output is captured with levels and values made printable', async () => {
  const result = await run({ scripts: [{ label: 'Request', code: 'console.warn("w", { a: [1] }, undefined, 3);\nconsole.error(new Error("boom"));' }] });
  assert.equal(result.console[0].level, 'warn');
  assert.equal(result.console[0].text, 'w {\n  "a": [\n    1\n  ]\n} undefined 3');
  assert.equal(result.console[1].level, 'error');
  assert.match(result.console[1].text, /Error: boom/);
});

test('pm.globals and require give clear errors', async () => {
  const result = await run({ scripts: [{ label: 'Request', code: 'pm.test("g", () => pm.globals.get("a"));\nrequire("lodash");' }] });
  assert.match(result.tests[0].error, /pm\.globals is not supported/);
  assert.match(result.error.message, /require\("lodash"\) is not available/);
});

test('console lines reach onLog as they are written, before the run ends', async () => {
  const runtime = loadRuntime();
  const seen = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const done = runtime.runJob({
    phase: 'pre', request: { url: 'https://x.test/a', method: 'GET', headers: [], body: '' }, variables: {}, info: { requestName: 'Loop' },
    scripts: [{ label: 'Request', code: 'console.log("about to wait");\nawait pm.sendRequest("https://x.test/slow");' }],
  }, () => gate.then(() => ({ code: 200, headers: {}, body: '' })), (line) => seen.push(line.text));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(seen, ['about to wait']);
  release();
  await done;
});

test('ai.wait checks its argument and asks the host to wait', async () => {
  const calls = [];
  const result = await run({
    scripts: [{ label: 'Request', code: 'await ai.wait(250);\npm.wait(0);\ntry { ai.wait(-1); } catch (e) { console.log(e.message); }\ntry { ai.wait("1"); } catch (e) { console.log(e.name); }' }],
  }, undefined, async (op, args) => { calls.push([op, args.ms]); });
  assert.equal(result.error, null);
  assert.deepEqual(calls, [['wait', 250], ['wait', 0]]);
  assert.equal(result.console[0].text, 'ai.wait: ms must be a number from 0 to 60000.');
  assert.equal(result.console[1].text, 'RangeError');
});

test('pm.sendRequest fills placeholders with values set earlier in the same script', async () => {
  const sent = [];
  const result = await run({
    phase: 'pre',
    variables: { local: {}, environment: {}, collection: { base: 'https://x.test', token: 'old' } },
    scripts: [{ label: 'Request', code: 'ai.collectionVariables.set("token", "new");\nawait ai.sendRequest({ url: "{{base}}/me?t={{token}}", header: { Authorization: "Bearer {{token}}", X: "{{unknown}}" } });' }],
  }, async (request) => { sent.push(JSON.parse(JSON.stringify(request))); return { code: 200, headers: {}, body: '' }; });
  assert.equal(result.error, null);
  assert.equal(sent[0].url, 'https://x.test/me?t=new');
  assert.deepEqual(sent[0].headers, [{ key: 'Authorization', value: 'Bearer new' }, { key: 'X', value: '{{unknown}}' }]);
});

test('ai.runRequest normalizes options, sends pending changes, and takes the saved scopes back', async () => {
  const calls = [];
  const result = await run({
    variables: { local: { l: '1' }, environment: {}, collection: { token: 'old', base: 'https://x.test' } },
    scripts: [{
      label: 'Request',
      code: [
        'ai.collectionVariables.set("user", "ana");',
        'const res = await ai.runRequest("Auth/Login", { method: "post", headers: { "X-User": "{{user}}" }, query: [{ key: "q", value: "1" }], body: { name: "{{user}}" }, auth: { type: "bearer", token: "t" }, variables: { a: { b: 1 } }, scripts: false, timeout: 5000 });',
        'console.log(res.code, res.json().ok, ai.collectionVariables.get("token"), res.tests.length);',
        'ai.collectionVariables.set("after", "x");',
      ].join('\n'),
    }],
  }, undefined, async (op, args) => {
    calls.push(JSON.parse(JSON.stringify(args)));
    return { response: { code: 201, headers: {}, body: '{"ok":true}' }, tests: [{ name: 't', passed: true }], scopes: { environment: {}, collection: { token: 'new', base: 'https://x.test', user: 'ana' } } };
  });
  assert.equal(result.error, null);
  assert.equal(calls[0].ref, 'Auth/Login');
  assert.deepEqual(calls[0].options, {
    method: 'POST', headers: [{ key: 'X-User', value: 'ana' }], query: [{ key: 'q', value: '1' }],
    body: { mode: 'json', raw: '{"name":"ana"}' }, auth: { type: 'bearer', token: 't' }, variables: { a: '{"b":1}' }, scripts: false, timeout: 5000,
  });
  assert.deepEqual(calls[0].pending.collection, { set: { user: 'ana' }, unset: [] });
  assert.deepEqual(calls[0].locals, { l: '1' });
  assert.equal(result.console[0].text, '201 true new 1');
  // "user" was saved by the host already; only the later change is left to save.
  assert.deepEqual(result.variables.collection, { set: { after: 'x' }, unset: [] });
});

test('ai.runRequest rejects bad references and options with clear messages', async () => {
  const result = await run({
    scripts: [{
      label: 'Request',
      code: [
        'for (const args of [[""], [42], ["Login", { headers: "x" }], ["Login", { bogus: 1 }], ["Login", { method: "FETCH" }], ["Login", { auth: { type: "bearer" } }], ["Login", { timeout: 0 }]]) {',
        '  try { await ai.runRequest(...args); } catch (e) { console.log(e.message); }',
        '}',
        'try { await ai.runRequest("Missing"); } catch (e) { console.log(e.message); }',
      ].join('\n'),
    }],
  }, undefined, async () => { throw new Error('No saved request named "Missing" in this project.'); });
  const lines = result.console.map((line) => line.text);
  assert.match(lines[0], /pass the saved request's name, id/);
  assert.match(lines[1], /pass the saved request's name, id/);
  assert.match(lines[2], /options.headers must be an object or a list of \{key, value\}/);
  assert.match(lines[3], /unknown option "bogus"/);
  assert.match(lines[4], /options.method must be one of/);
  assert.match(lines[5], /options.auth.token is required/);
  assert.match(lines[6], /options.timeout must be a number/);
  assert.equal(lines[7], 'ai.runRequest("Missing"): No saved request named "Missing" in this project.');
});

test('setNextRequest and skipRequest set the flow; skipRequest is pre-request only', async () => {
  const pre = await run({
    phase: 'pre',
    scripts: [{ label: 'Request', code: 'ai.execution.setNextRequest("Profile");\npostman.setNextRequest(null);\nai.execution.skipRequest();' }],
  });
  assert.deepEqual(pre.flow, { setNext: true, nextRequest: null, skipped: true });
  assert.match(pre.console[0].text, /only changes the order in the collection runner/);
  const runner = await run({ phase: 'post', runner: true, scripts: [{ label: 'Request', code: 'ai.execution.setNextRequest("Profile");' }] });
  assert.deepEqual(runner.flow, { setNext: true, nextRequest: 'Profile', skipped: false });
  assert.equal(runner.console.length, 0);
  const post = await run({ phase: 'post', scripts: [{ label: 'Request', code: 'ai.execution.skipRequest();' }] });
  assert.match(post.error.message, /works only in pre-request scripts/);
});

test('iteration data is readable and sits between local and environment values', async () => {
  const result = await run({
    info: { requestName: 'Login', requestId: 'e1', iteration: 1, iterationCount: 3 },
    variables: { local: { a: 'local' }, data: { a: 'data', b: 'data' }, environment: { b: 'env', c: 'env' }, collection: {} },
    scripts: [{ label: 'Request', code: 'console.log(ai.variables.get("a"), ai.variables.get("b"), ai.variables.get("c"), ai.iterationData.get("b"), ai.info.iteration, ai.info.iterationCount, ai.info.requestId, ai.variables.replaceIn("{{b}}"));' }],
  });
  assert.equal(result.console[0].text, 'local data env data 1 3 e1 data');
});

test('a phase can make at most 50 requests', async () => {
  const result = await run({
    scripts: [{ label: 'Request', code: 'for (let i = 0; i < 51; i++) await ai.sendRequest("https://x.test/" + i);' }],
  });
  assert.match(result.error.message, /already made 50 requests, the limit/);
});

test('request query helpers edit the URL query string', async () => {
  const result = await run({
    phase: 'pre',
    request: { url: 'https://x.test/a?x=1&y=2#top', method: 'GET', headers: [], body: '' },
    scripts: [{ label: 'Request', code: 'ai.request.query.upsert({ key: "x", value: "9" });\nai.request.url.query.add("z={{v}}");\nai.request.query.remove("y");\nconsole.log(ai.request.query.get("x"), ai.request.query.has("y"), JSON.stringify(ai.request.query.toObject()));' }],
  });
  assert.equal(result.error, null);
  assert.equal(result.request.url, 'https://x.test/a?x=9&z={{v}}#top');
  assert.equal(result.console[0].text, '9 false {"x":"9","z":"{{v}}"}');
});
