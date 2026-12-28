/*
 * Script sandbox for API Workspace pre-request and post-response scripts.
 *
 * This file runs in three places:
 * - In the sandbox page (index.html), loaded in a hidden iframe with
 *   sandbox="allow-scripts" (an opaque origin, no cookies or storage). There
 *   it relays messages between the app and one Web Worker per run.
 * - In that Worker, built from a blob of scriptRuntime and workerMain below.
 *   User scripts run there with the pm / ai API. The page's CSP gives the
 *   Worker no network access; pm.sendRequest asks the app to send instead.
 * - In Node, for unit tests: module.exports.scriptRuntime.
 *
 * scriptRuntime and workerMain must not use anything outside themselves,
 * because they are turned into source text for the Worker.
 */
(function () {
  'use strict';

  /**
   * Build the script runtime.
   *
   * @returns {{ runJob: Function }} runJob(job, sendRequest) runs one phase's
   *   scripts and resolves to the result the app applies.
   */
  function scriptRuntime() {
    const MAX_CONSOLE_LINES = 500;
    const MAX_TEXT = 10000;
    const MAX_HOST_REQUESTS = 50;
    const MAX_WAIT_MS = 60000;

    /** Return a value as console text. */
    function format(value) {
      if (typeof value === 'string') return value;
      if (value instanceof Error) return value.stack || value.name + ': ' + value.message;
      if (value === undefined) return 'undefined';
      if (typeof value === 'function') return '[Function' + (value.name ? ' ' + value.name : '') + ']';
      try {
        const text = JSON.stringify(value, null, 2);
        return text === undefined ? String(value) : text;
      } catch {
        return String(value);
      }
    }

    /** Return a value as one short line for assertion messages. */
    function brief(value) {
      let text;
      try {
        text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value);
      } catch {
        text = undefined;
      }
      if (text === undefined) text = String(value);
      return text.length > 120 ? text.slice(0, 117) + '...' : text;
    }

    /** Return whether two values are deeply equal (JSON-like data). */
    function deepEqual(a, b) {
      if (Object.is(a, b)) return true;
      if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
      if (Array.isArray(a) !== Array.isArray(b)) return false;
      const keysA = Object.keys(a);
      const keysB = Object.keys(b);
      if (keysA.length !== keysB.length) return false;
      return keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
    }

    /** Return the chai-style type name of a value. */
    function typeName(value) {
      if (value === null) return 'null';
      if (Array.isArray(value)) return 'array';
      if (value instanceof RegExp) return 'regexp';
      if (value instanceof Date) return 'date';
      return typeof value;
    }

    /** An assertion failure, reported as a failed test. */
    class AssertionError extends Error {
      constructor(message) {
        super(message);
        this.name = 'AssertionError';
      }
    }

    /**
     * Return a chai-style expectation for a value.
     *
     * Supports the chains to, be, been, have, that, and, which, is, not and
     * deep, the checks equal, eql, a/an, include, property, lengthOf, above,
     * below, least, most, match, oneOf, and the flags ok, true, false, null,
     * undefined, empty and exist. Anything else throws a clear error.
     */
    function expect(actual, label) {
      const state = { negate: false, deep: false };
      const prefix = label ? label + ': ' : '';

      /** Check one condition, honouring not. */
      function check(passed, message, negatedMessage) {
        if (state.negate ? passed : !passed) {
          throw new AssertionError(prefix + (state.negate ? negatedMessage : message));
        }
        return proxy;
      }

      const methods = {
        equal(expected) {
          const passed = state.deep ? deepEqual(actual, expected) : Object.is(actual, expected) || actual === expected;
          return check(passed, 'expected ' + brief(actual) + ' to equal ' + brief(expected),
            'expected ' + brief(actual) + ' to not equal ' + brief(expected));
        },
        eql(expected) {
          return check(deepEqual(actual, expected), 'expected ' + brief(actual) + ' to deeply equal ' + brief(expected),
            'expected ' + brief(actual) + ' to not deeply equal ' + brief(expected));
        },
        a(type) {
          const wanted = String(type).toLowerCase();
          return check(typeName(actual) === wanted, 'expected ' + brief(actual) + ' to be a ' + wanted,
            'expected ' + brief(actual) + ' not to be a ' + wanted);
        },
        include(item) {
          let passed = false;
          if (typeof actual === 'string') passed = actual.includes(String(item));
          else if (Array.isArray(actual)) passed = actual.some((entry) => (state.deep ? deepEqual(entry, item) : entry === item));
          else if (actual && typeof actual === 'object' && item && typeof item === 'object') {
            passed = Object.keys(item).every((key) => deepEqual(actual[key], item[key]));
          }
          return check(passed, 'expected ' + brief(actual) + ' to include ' + brief(item),
            'expected ' + brief(actual) + ' to not include ' + brief(item));
        },
        property(name, ...value) {
          const has = actual !== null && actual !== undefined && Object.prototype.hasOwnProperty.call(Object(actual), name);
          if (value.length === 0) {
            return check(has, 'expected ' + brief(actual) + ' to have property ' + brief(name),
              'expected ' + brief(actual) + ' to not have property ' + brief(name));
          }
          const passed = has && (state.deep ? deepEqual(actual[name], value[0]) : actual[name] === value[0]);
          return check(passed, 'expected ' + brief(actual) + ' to have property ' + brief(name) + ' of ' + brief(value[0]),
            'expected ' + brief(actual) + ' to not have property ' + brief(name) + ' of ' + brief(value[0]));
        },
        lengthOf(length) {
          const size = actual === null || actual === undefined ? undefined : actual.length;
          return check(size === length, 'expected ' + brief(actual) + ' to have length ' + length + ' but got ' + size,
            'expected ' + brief(actual) + ' to not have length ' + length);
        },
        above(limit) {
          return check(actual > limit, 'expected ' + brief(actual) + ' to be above ' + limit,
            'expected ' + brief(actual) + ' to be at most ' + limit);
        },
        below(limit) {
          return check(actual < limit, 'expected ' + brief(actual) + ' to be below ' + limit,
            'expected ' + brief(actual) + ' to be at least ' + limit);
        },
        least(limit) {
          return check(actual >= limit, 'expected ' + brief(actual) + ' to be at least ' + limit,
            'expected ' + brief(actual) + ' to be below ' + limit);
        },
        most(limit) {
          return check(actual <= limit, 'expected ' + brief(actual) + ' to be at most ' + limit,
            'expected ' + brief(actual) + ' to be above ' + limit);
        },
        match(pattern) {
          return check(pattern instanceof RegExp && pattern.test(String(actual)),
            'expected ' + brief(actual) + ' to match ' + String(pattern),
            'expected ' + brief(actual) + ' not to match ' + String(pattern));
        },
        oneOf(list) {
          const passed = Array.isArray(list) && list.some((entry) => (state.deep ? deepEqual(entry, actual) : entry === actual));
          return check(passed, 'expected ' + brief(actual) + ' to be one of ' + brief(list),
            'expected ' + brief(actual) + ' to not be one of ' + brief(list));
        },
      };
      methods.an = methods.a;
      methods.equals = methods.equal;
      methods.eq = methods.equal;
      methods.includes = methods.include;
      methods.contain = methods.include;
      methods.contains = methods.include;
      methods.length = methods.lengthOf;
      methods.greaterThan = methods.above;
      methods.gt = methods.above;
      methods.lessThan = methods.below;
      methods.lt = methods.below;

      const flags = {
        ok: () => check(Boolean(actual), 'expected ' + brief(actual) + ' to be truthy', 'expected ' + brief(actual) + ' to be falsy'),
        true: () => check(actual === true, 'expected ' + brief(actual) + ' to be true', 'expected ' + brief(actual) + ' to not be true'),
        false: () => check(actual === false, 'expected ' + brief(actual) + ' to be false', 'expected ' + brief(actual) + ' to not be false'),
        null: () => check(actual === null, 'expected ' + brief(actual) + ' to be null', 'expected ' + brief(actual) + ' to not be null'),
        undefined: () => check(actual === undefined, 'expected ' + brief(actual) + ' to be undefined', 'expected ' + brief(actual) + ' to not be undefined'),
        exist: () => check(actual !== null && actual !== undefined, 'expected ' + brief(actual) + ' to exist', 'expected ' + brief(actual) + ' to not exist'),
        empty: () => {
          let size = 0;
          if (typeof actual === 'string' || Array.isArray(actual)) size = actual.length;
          else if (actual && typeof actual === 'object') size = Object.keys(actual).length;
          return check(size === 0, 'expected ' + brief(actual) + ' to be empty', 'expected ' + brief(actual) + ' not to be empty');
        },
      };
      const chains = new Set(['to', 'be', 'been', 'have', 'has', 'that', 'and', 'which', 'is', 'with', 'at', 'of', 'same', 'does', 'still']);

      const proxy = new Proxy({}, {
        get(target, prop) {
          if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;
          if (chains.has(prop)) return proxy;
          if (prop === 'not') {
            state.negate = !state.negate;
            return proxy;
          }
          if (prop === 'deep') {
            state.deep = true;
            return proxy;
          }
          if (Object.prototype.hasOwnProperty.call(flags, prop)) return flags[prop]();
          if (Object.prototype.hasOwnProperty.call(methods, prop)) {
            const method = methods[prop];
            // a/an and include also work as chains (to.include.something is not used).
            return method;
          }
          throw new Error('pm.expect: "' + prop + '" is not supported in Api-Agent scripts.');
        },
      });
      return proxy;
    }

    /** Return a header list helper over [{key, value}] rows. */
    function headerList(rows) {
      const find = (name) => rows.findIndex((row) => String(row.key).toLowerCase() === String(name).toLowerCase());
      return {
        get(name) {
          const index = find(name);
          return index >= 0 ? rows[index].value : undefined;
        },
        has(name) {
          return find(name) >= 0;
        },
        add(header) {
          const row = typeof header === 'string' ? { key: header.split(':')[0].trim(), value: header.split(':').slice(1).join(':').trim() } : header;
          rows.push({ key: String(row.key), value: row.value === undefined || row.value === null ? '' : String(row.value) });
        },
        upsert(header) {
          const index = find(header.key);
          const value = header.value === undefined || header.value === null ? '' : String(header.value);
          if (index >= 0) rows[index].value = value;
          else rows.push({ key: String(header.key), value });
        },
        remove(name) {
          let index = find(name);
          while (index >= 0) {
            rows.splice(index, 1);
            index = find(name);
          }
        },
        toObject() {
          const result = {};
          rows.forEach((row) => { result[row.key] = row.value; });
          return result;
        },
        all() {
          return rows.map((row) => ({ key: row.key, value: row.value }));
        },
        each(callback) {
          rows.forEach((row) => callback({ key: row.key, value: row.value }));
        },
        count() {
          return rows.length;
        },
      };
    }

    /** Return the response API (pm.response, and sendRequest results). */
    function responseApi(raw) {
      const response = raw || {};
      const body = typeof response.body === 'string' ? response.body : response.body === undefined || response.body === null ? '' : JSON.stringify(response.body);
      const headerRows = Object.keys(response.headers || {}).map((key) => ({ key, value: String(response.headers[key]) }));
      const api = {
        code: Number(response.code || response.status || 0),
        status: String(response.statusText || ''),
        responseTime: Number(response.responseTime || 0),
        responseSize: Number(response.responseSize || body.length),
        headers: headerList(headerRows),
        text() {
          return body;
        },
        json() {
          try {
            return JSON.parse(body);
          } catch (error) {
            throw new Error('pm.response.json(): the response body is not valid JSON (' + error.message + ')');
          }
        },
        to: {
          have: {
            status(code) {
              if (typeof code === 'number' ? api.code !== code : api.status.toLowerCase() !== String(code).toLowerCase()) {
                throw new AssertionError('expected response to have status ' + code + ' but got ' + api.code);
              }
            },
            header(name, value) {
              const actual = api.headers.get(name);
              if (actual === undefined) throw new AssertionError('expected response to have header ' + name);
              if (value !== undefined && String(actual) !== String(value)) {
                throw new AssertionError('expected header ' + name + ' to be ' + brief(value) + ' but got ' + brief(actual));
              }
            },
            jsonBody() {
              api.json();
            },
          },
          be: {
            get ok() {
              if (api.code < 200 || api.code > 299) throw new AssertionError('expected response to be 2xx but got ' + api.code);
              return true;
            },
            get json() {
              api.json();
              return true;
            },
          },
        },
      };
      return api;
    }

    /** Return a variable scope API that records changes. */
    function scopeApi(name, values, changes) {
      return {
        get(key) {
          return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined;
        },
        has(key) {
          return Object.prototype.hasOwnProperty.call(values, key);
        },
        set(key, value) {
          const text = String(key || '').trim();
          if (!text) throw new Error(name + '.set: the variable name is empty.');
          let stored = value;
          if (stored !== null && typeof stored === 'object') stored = JSON.stringify(stored);
          if (stored === undefined) stored = '';
          values[text] = stored;
          if (changes) {
            changes.set[text] = stored;
            changes.unset = changes.unset.filter((entry) => entry !== text);
          }
        },
        unset(key) {
          delete values[key];
          if (changes) {
            delete changes.set[key];
            if (!changes.unset.includes(key)) changes.unset.push(key);
          }
        },
        clear() {
          Object.keys(values).forEach((key) => this.unset(key));
        },
        toObject() {
          return Object.assign({}, values);
        },
      };
    }

    /** Normalize a pm.sendRequest argument to the host request shape. */
    function normalizeRequest(input) {
      if (typeof input === 'string') return { url: input, method: 'GET', headers: [], body: null, bodyMode: 'raw' };
      if (!input || typeof input !== 'object') throw new Error('pm.sendRequest needs a URL or a request object.');
      const url = typeof input.url === 'string' ? input.url : input.url && input.url.raw ? String(input.url.raw) : '';
      if (!url) throw new Error('pm.sendRequest: the request has no url.');
      let headers = [];
      const header = input.header || input.headers;
      if (Array.isArray(header)) headers = header.filter((row) => row && row.key).map((row) => ({ key: String(row.key), value: String(row.value ?? '') }));
      else if (header && typeof header === 'object') headers = Object.keys(header).map((key) => ({ key, value: String(header[key]) }));
      let body = null;
      let bodyMode = 'raw';
      if (input.body && typeof input.body === 'object') {
        bodyMode = input.body.mode || 'raw';
        if (bodyMode === 'urlencoded' && Array.isArray(input.body.urlencoded)) {
          body = input.body.urlencoded.filter((row) => row && row.key && row.disabled !== true).map((row) => ({ key: String(row.key), value: String(row.value ?? '') }));
        } else if (bodyMode === 'raw') {
          body = typeof input.body.raw === 'string' ? input.body.raw : input.body.raw === undefined ? null : JSON.stringify(input.body.raw);
        } else {
          throw new Error('pm.sendRequest: body mode "' + bodyMode + '" is not supported; use raw or urlencoded.');
        }
      } else if (typeof input.body === 'string') {
        body = input.body;
      }
      return { url, method: String(input.method || 'GET').toUpperCase(), headers, body, bodyMode };
    }

    /** Return the line in the user's script from an error stack, if any. */
    function lineOf(error, offset) {
      const stack = String((error && error.stack) || '');
      // Code compiled with new Function shows as "(eval at ..., <anonymous>:LINE:COL)".
      const match = /, <anonymous>:(\d+):(\d+)\)/.exec(stack) || /^\s*at (?:async )?(?:eval|anonymous) .*?<anonymous>:(\d+):(\d+)/m.exec(stack);
      if (!match) return null;
      const line = Number(match[1]) - offset;
      return line > 0 ? line : null;
    }

    const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
    const RUN_OPTIONS = ['method', 'url', 'headers', 'removeHeaders', 'query', 'removeQuery', 'body', 'bodyFields', 'auth', 'variables', 'scripts', 'timeout'];
    const AUTH_TYPES = ['bearer', 'basic', 'apikey', 'none', 'inherit'];

    /** Whether a value is a plain object (not null, not an array). */
    function isPlainObject(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    /** Return a variable value as request text. */
    function asText(value) {
      if (value === null || value === undefined) return '';
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
    }

    /**
     * Return [{key, value}] rows from an object or a list of {key, value}.
     *
     * @param {string} label - Name used in the error, such as "options.headers".
     */
    function toRows(input, label) {
      if (Array.isArray(input)) {
        return input.map((row) => {
          if (!isPlainObject(row) || typeof row.key !== 'string' || !row.key.trim()) {
            throw new TypeError('ai.runRequest: ' + label + ' must be an object or a list of {key, value}.');
          }
          return { key: row.key.trim(), value: asText(row.value) };
        });
      }
      if (isPlainObject(input)) return Object.keys(input).filter((key) => key.trim()).map((key) => ({ key: key.trim(), value: asText(input[key]) }));
      throw new TypeError('ai.runRequest: ' + label + ' must be an object or a list of {key, value}.');
    }

    /** Return a list of names from a string or an array of strings. */
    function toNames(input, label) {
      const list = typeof input === 'string' ? [input] : input;
      if (!Array.isArray(list) || list.some((name) => typeof name !== 'string')) {
        throw new TypeError('ai.runRequest: ' + label + ' must be a name or a list of names.');
      }
      return list.map((name) => name.trim()).filter(Boolean);
    }

    /**
     * Check and normalize the options of ai.runRequest.
     *
     * @returns {object} Only the options given, in the shape the host applies.
     */
    function normalizeRunOptions(options) {
      if (options === undefined || options === null) return {};
      if (!isPlainObject(options)) throw new TypeError('ai.runRequest: options must be an object.');
      const unknown = Object.keys(options).filter((key) => !RUN_OPTIONS.includes(key));
      if (unknown.length) {
        throw new TypeError('ai.runRequest: unknown option "' + unknown[0] + '". Use ' + RUN_OPTIONS.join(', ') + '.');
      }
      const out = {};
      if (options.method !== undefined) {
        const method = String(options.method || '').toUpperCase();
        if (!METHODS.includes(method)) throw new TypeError('ai.runRequest: options.method must be one of ' + METHODS.join(', ') + '.');
        out.method = method;
      }
      if (options.url !== undefined) {
        if (typeof options.url !== 'string' || !options.url.trim()) throw new TypeError('ai.runRequest: options.url must be a non-empty string.');
        out.url = options.url.trim();
      }
      if (options.headers !== undefined) out.headers = toRows(options.headers, 'options.headers');
      if (options.removeHeaders !== undefined) out.removeHeaders = toNames(options.removeHeaders, 'options.removeHeaders');
      if (options.query !== undefined) out.query = toRows(options.query, 'options.query');
      if (options.removeQuery !== undefined) out.removeQuery = toNames(options.removeQuery, 'options.removeQuery');
      if (options.body !== undefined) {
        if (options.body === null) out.body = { mode: 'none' };
        else if (typeof options.body === 'string') out.body = { mode: 'raw', raw: options.body };
        else if (typeof options.body === 'function') throw new TypeError('ai.runRequest: options.body must be an object, a string or null.');
        else out.body = { mode: 'json', raw: JSON.stringify(options.body) };
      }
      if (options.bodyFields !== undefined) out.bodyFields = toRows(options.bodyFields, 'options.bodyFields');
      if (options.auth !== undefined) {
        const auth = options.auth;
        if (!isPlainObject(auth) || !AUTH_TYPES.includes(String(auth.type || '').toLowerCase())) {
          throw new TypeError('ai.runRequest: options.auth needs a type of ' + AUTH_TYPES.join(', ') + '.');
        }
        const type = String(auth.type).toLowerCase();
        const need = { bearer: ['token'], basic: ['username', 'password'], apikey: ['key', 'value'] }[type] || [];
        for (const field of need) {
          if (auth[field] === undefined || auth[field] === null || typeof auth[field] === 'object') {
            throw new TypeError('ai.runRequest: options.auth.' + field + ' is required for ' + type + ' auth.');
          }
        }
        out.auth = { type };
        need.forEach((field) => { out.auth[field] = String(auth[field]); });
      }
      if (options.variables !== undefined) {
        if (!isPlainObject(options.variables)) throw new TypeError('ai.runRequest: options.variables must be an object.');
        out.variables = {};
        Object.keys(options.variables).forEach((key) => {
          const value = options.variables[key];
          out.variables[key] = value !== null && typeof value === 'object' ? JSON.stringify(value) : value === undefined ? '' : value;
        });
      }
      if (options.scripts !== undefined) {
        if (typeof options.scripts !== 'boolean') throw new TypeError('ai.runRequest: options.scripts must be true or false.');
        out.scripts = options.scripts;
      }
      if (options.timeout !== undefined) {
        if (typeof options.timeout !== 'number' || !Number.isFinite(options.timeout) || options.timeout < 1 || options.timeout > 300000) {
          throw new TypeError('ai.runRequest: options.timeout must be a number of milliseconds from 1 to 300000.');
        }
        out.timeout = Math.round(options.timeout);
      }
      return out;
    }

    /** Decode one query string part, leaving malformed escapes as they are. */
    function decodePart(text) {
      try {
        return decodeURIComponent(text.replace(/\+/g, ' '));
      } catch {
        return text;
      }
    }

    /** Encode one query string part, keeping {{variable}} placeholders readable. */
    function encodePart(text) {
      return encodeURIComponent(text).replace(/%7B%7B/gi, '{{').replace(/%7D%7D/gi, '}}');
    }

    /** Return a helper that edits the query string of request.url. */
    function queryList(request) {
      /** Split the URL into base, query rows and fragment. */
      function read() {
        const url = request.url;
        const hashAt = url.indexOf('#');
        const hash = hashAt >= 0 ? url.slice(hashAt) : '';
        const head = hashAt >= 0 ? url.slice(0, hashAt) : url;
        const queryAt = head.indexOf('?');
        const base = queryAt >= 0 ? head.slice(0, queryAt) : head;
        const query = queryAt >= 0 ? head.slice(queryAt + 1) : '';
        const rows = query.split('&').filter(Boolean).map((part) => {
          const eq = part.indexOf('=');
          return eq >= 0 ? { key: decodePart(part.slice(0, eq)), value: decodePart(part.slice(eq + 1)) } : { key: decodePart(part), value: '' };
        });
        return { base, hash, rows };
      }
      /** Write rows back into request.url. */
      function write(parts) {
        const query = parts.rows.map((row) => encodePart(row.key) + '=' + encodePart(row.value)).join('&');
        request.url = parts.base + (query ? '?' + query : '') + parts.hash;
      }
      /** Return {key, value} from a row object or a "key=value" string. */
      function rowOf(input) {
        if (typeof input === 'string') {
          const eq = input.indexOf('=');
          return eq >= 0 ? { key: input.slice(0, eq), value: input.slice(eq + 1) } : { key: input, value: '' };
        }
        if (!isPlainObject(input) || typeof input.key !== 'string') throw new TypeError('pm.request.url.query: pass {key, value} or "key=value".');
        return { key: input.key, value: asText(input.value) };
      }
      return {
        get(key) {
          const row = read().rows.find((entry) => entry.key === key);
          return row ? row.value : undefined;
        },
        has(key) {
          return read().rows.some((entry) => entry.key === key);
        },
        add(input) {
          const parts = read();
          parts.rows.push(rowOf(input));
          write(parts);
        },
        upsert(input) {
          const row = rowOf(input);
          const parts = read();
          const index = parts.rows.findIndex((entry) => entry.key === row.key);
          if (index >= 0) parts.rows[index] = row;
          else parts.rows.push(row);
          write(parts);
        },
        remove(key) {
          const parts = read();
          parts.rows = parts.rows.filter((entry) => entry.key !== key);
          write(parts);
        },
        toObject() {
          const result = {};
          read().rows.forEach((row) => { result[row.key] = row.value; });
          return result;
        },
        all() {
          return read().rows;
        },
        count() {
          return read().rows.length;
        },
      };
    }

    const PARAMS = ['pm', 'ai', 'postman', 'console', 'require'];
    const PREFIX = 'return (async () => {\n';
    const SUFFIX = '\n})();';
    let lineOffset = null;

    /**
     * Return how many lines the compiled wrapper adds before user code.
     *
     * A synchronous wrapper with the same line layout throws on the user's
     * first line; the reported line minus one is the offset.
     */
    function calibrate() {
      if (lineOffset !== null) return lineOffset;
      lineOffset = 0;
      try {
        new Function(...PARAMS, 'return (() => {\n' + 'throw new Error("calibrate");' + SUFFIX)();
      } catch (error) {
        const line = lineOf(error, 0);
        lineOffset = line ? line - 1 : 0;
      }
      return lineOffset;
    }

    /**
     * Run one phase's scripts.
     *
     * @param {object} job - phase ('pre' | 'post'), scripts [{label, code}],
     *   request {url, method, headers [{key,value}], body}, response, variables
     *   {local, data, environment, collection}, info {requestName, requestId,
     *   iteration, iterationCount}, and runner (true in the collection runner).
     * @param {Function} host - host(op, args) asks the app to do something the
     *   sandbox cannot: 'sendRequest' {request}, 'runRequest' {ref, options,
     *   pending, locals}, or 'wait' {ms}. It resolves to the op's value or
     *   rejects with an Error whose optional `payload` carries extra data.
     * @param {Function} [onLog] - Called with each console line as it is
     *   written, so the host keeps the output of a run it has to stop.
     * @returns {Promise<object>} request, variables (changes per scope), tests,
     *   console, error, and flow {setNext, nextRequest, skipped}.
     */
    async function runJob(job, host, onLog) {
      const consoleLines = [];
      const tests = [];
      const testPromises = [];
      const pending = new Set();
      let currentLabel = '';
      const variables = job.variables || {};
      const local = Object.assign({}, variables.local || {});
      const environment = Object.assign({}, variables.environment || {});
      const collection = Object.assign({}, variables.collection || {});
      const data = Object.assign({}, variables.data || {});
      const flow = { setNext: false, nextRequest: null, skipped: false };
      let hostRequests = 0;
      let warnedNext = false;
      const changes = {
        local: { set: {}, unset: [] },
        environment: { set: {}, unset: [] },
        collection: { set: {}, unset: [] },
      };
      const requestIn = job.request || {};
      const request = {
        url: String(requestIn.url || ''),
        method: String(requestIn.method || 'GET'),
        headers: Array.isArray(requestIn.headers) ? requestIn.headers.map((row) => ({ key: String(row.key), value: String(row.value ?? '') })) : [],
        body: requestIn.body === undefined || requestIn.body === null ? '' : String(requestIn.body),
      };
      const requestBefore = JSON.stringify(request);

      /** Add one console line. */
      function log(level, args) {
        if (consoleLines.length >= MAX_CONSOLE_LINES) return;
        let text = Array.from(args).map(format).join(' ');
        if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT) + '... (' + (text.length - MAX_TEXT) + ' more characters)';
        const line = { level, text, script: currentLabel, phase: job.phase };
        consoleLines.push(line);
        if (onLog) onLog(line);
        if (consoleLines.length === MAX_CONSOLE_LINES) {
          const notice = { level: 'warn', text: 'Console output stopped after ' + MAX_CONSOLE_LINES + ' lines.', script: currentLabel, phase: job.phase };
          consoleLines.push(notice);
          if (onLog) onLog(notice);
        }
      }
      const scriptConsole = {
        log: (...args) => log('log', args),
        info: (...args) => log('info', args),
        warn: (...args) => log('warn', args),
        error: (...args) => log('error', args),
        debug: (...args) => log('log', args),
      };

      const scopes = {
        local: scopeApi('pm.variables', local, changes.local),
        environment: scopeApi('pm.environment', environment, changes.environment),
        collection: scopeApi('pm.collectionVariables', collection, changes.collection),
      };
      /** Resolve a variable through local, environment, then collection values. */
      function resolveVariable(key) {
        if (Object.prototype.hasOwnProperty.call(local, key)) return local[key];
        if (Object.prototype.hasOwnProperty.call(data, key)) return data[key];
        if (Object.prototype.hasOwnProperty.call(environment, key)) return environment[key];
        if (Object.prototype.hasOwnProperty.call(collection, key)) return collection[key];
        return undefined;
      }
      const variablesApi = Object.assign({}, scopes.local, {
        get: resolveVariable,
        has: (key) => resolveVariable(key) !== undefined,
        toObject: () => Object.assign({}, collection, environment, data, local),
        replaceIn: fillPlaceholders,
      });
      /** Replace {{name}} with current values; unknown names stay as they are. */
      function fillPlaceholders(text) {
        return String(text ?? '').replace(/{{\s*([^{}\s]+)\s*}}/g, (whole, key) => {
          const value = resolveVariable(key);
          return value === undefined || value === null ? whole : asText(value);
        });
      }
      const iterationData = {
        get: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : undefined),
        has: (key) => Object.prototype.hasOwnProperty.call(data, key),
        toObject: () => Object.assign({}, data),
        toJSON: () => Object.assign({}, data),
      };
      const unsupportedScope = {
        get() { throw new Error('pm.globals is not supported; use pm.collectionVariables or pm.environment.'); },
      };

      const query = queryList(request);
      const requestApi = {
        get url() {
          const text = new String(request.url);
          text.query = query;
          return text;
        },
        set url(value) { request.url = String(value ?? ''); },
        query,
        get method() { return request.method; },
        set method(value) { request.method = String(value || 'GET').toUpperCase(); },
        headers: headerList(request.headers),
        body: {
          get raw() { return request.body; },
          set raw(value) { request.body = value === null || value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value); },
          get mode() { return 'raw'; },
          toString() { return request.body; },
        },
        addHeader(header) { this.headers.add(header); },
        removeHeader(name) { this.headers.remove(name); },
      };

      /** Count one request against the per-phase limit, or throw. */
      function countRequest(name) {
        if (hostRequests >= MAX_HOST_REQUESTS) {
          throw new Error(name + ': this script phase already made ' + MAX_HOST_REQUESTS + ' requests, the limit.');
        }
        hostRequests += 1;
      }

      /** Keep a promise in the set the run waits for, without reporting its rejection twice. */
      function track(promise) {
        const tracked = promise.catch(() => undefined);
        pending.add(tracked);
        tracked.then(() => pending.delete(tracked));
        return promise;
      }

      /** Fill placeholders in a normalized pm.sendRequest request. */
      function fillRequest(normalized) {
        return Object.assign({}, normalized, {
          url: fillPlaceholders(normalized.url),
          headers: normalized.headers.map((row) => ({ key: fillPlaceholders(row.key), value: fillPlaceholders(row.value) })),
          body: Array.isArray(normalized.body)
            ? normalized.body.map((row) => ({ key: fillPlaceholders(row.key), value: fillPlaceholders(row.value) }))
            : typeof normalized.body === 'string' ? fillPlaceholders(normalized.body) : normalized.body,
        });
      }

      /** Send a request through the app and track it until it settles. */
      function sendThroughHost(input, callback) {
        let normalized;
        try {
          normalized = fillRequest(normalizeRequest(input));
          countRequest('pm.sendRequest');
        } catch (error) {
          if (typeof callback === 'function') {
            callback(error, null);
            return Promise.resolve(null);
          }
          return Promise.reject(error);
        }
        const label = currentLabel;
        const promise = Promise.resolve()
          .then(() => host('sendRequest', { request: normalized }))
          .then((raw) => {
            const result = responseApi(raw);
            if (typeof callback === 'function') {
              currentLabel = label;
              callback(null, result);
            }
            return result;
          }, (error) => {
            const failure = error instanceof Error ? error : new Error(String(error));
            if (typeof callback === 'function') {
              currentLabel = label;
              callback(failure, null);
              return null;
            }
            throw failure;
          });
        const tracked = promise.catch((error) => {
          if (typeof callback === 'function') log('error', ['pm.sendRequest callback failed:', error]);
        });
        pending.add(tracked);
        tracked.then(() => pending.delete(tracked));
        return promise;
      }

      /** Replace a scope's values with the host's, keeping changes made since. */
      function replaceScope(values, fresh, scopeChanges) {
        Object.keys(values).forEach((key) => { delete values[key]; });
        Object.assign(values, fresh || {});
        Object.assign(values, scopeChanges.set);
        scopeChanges.unset.forEach((key) => { delete values[key]; });
      }

      /** Take the host's saved scopes after runRequest and drop the changes it saved. */
      function applyHostScopes(payload, sent) {
        if (!payload || !payload.scopes) return;
        for (const scope of ['environment', 'collection']) {
          const saved = sent[scope];
          const current = changes[scope];
          Object.keys(saved.set).forEach((key) => {
            if (Object.prototype.hasOwnProperty.call(current.set, key) && current.set[key] === saved.set[key]) delete current.set[key];
          });
          current.unset = current.unset.filter((key) => !saved.unset.includes(key));
        }
        replaceScope(environment, payload.scopes.environment, changes.environment);
        replaceScope(collection, payload.scopes.collection, changes.collection);
      }

      /** Fill placeholders in the string values of runRequest options. */
      function fillOptions(options) {
        const out = Object.assign({}, options);
        const rows = (list) => list.map((row) => ({ key: fillPlaceholders(row.key), value: fillPlaceholders(row.value) }));
        if (out.url) out.url = fillPlaceholders(out.url);
        if (out.headers) out.headers = rows(out.headers);
        if (out.query) out.query = rows(out.query);
        if (out.bodyFields) out.bodyFields = rows(out.bodyFields);
        if (out.body && typeof out.body.raw === 'string') out.body = { mode: out.body.mode, raw: fillPlaceholders(out.body.raw) };
        if (out.auth) {
          const auth = Object.assign({}, out.auth);
          Object.keys(auth).forEach((key) => { if (key !== 'type') auth[key] = fillPlaceholders(auth[key]); });
          out.auth = auth;
        }
        return out;
      }

      /** Send a saved request of this project, with optional changes. */
      function runSaved(ref, options) {
        const valid = (typeof ref === 'string' && ref.trim()) || (isPlainObject(ref) && typeof ref.id === 'string' && ref.id.trim());
        if (!valid) throw new TypeError('ai.runRequest: pass the saved request\'s name, id, or "Collection/Folder/Name" path.');
        const reference = typeof ref === 'string' ? ref.trim() : ref.id.trim();
        const normalized = fillOptions(normalizeRunOptions(options));
        countRequest('ai.runRequest');
        const sent = JSON.parse(JSON.stringify({ environment: changes.environment, collection: changes.collection }));
        const label = currentLabel;
        const promise = Promise.resolve()
          .then(() => host('runRequest', { ref: reference, options: normalized, pending: sent, locals: Object.assign({}, local) }))
          .then((value) => {
            applyHostScopes(value, sent);
            const result = responseApi((value && value.response) || {});
            result.tests = (value && value.tests) || [];
            result.request = (value && value.request) || null;
            result.errors = (value && value.errors) || [];
            result.skipped = Boolean(value && value.skipped);
            if (result.errors.length) {
              currentLabel = label;
              log('warn', ['ai.runRequest("' + reference + '"): ' + result.errors.map((item) => item.message).join('; ')]);
            }
            return result;
          }, (error) => {
            applyHostScopes(error && error.payload, sent);
            throw new Error('ai.runRequest("' + reference + '"): ' + (error && error.message ? error.message : String(error)));
          });
        return track(promise);
      }

      /** Pause the script for ms milliseconds; the host keeps the time. */
      function wait(ms) {
        if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > MAX_WAIT_MS) {
          throw new RangeError('ai.wait: ms must be a number from 0 to ' + MAX_WAIT_MS + '.');
        }
        return track(Promise.resolve().then(() => host('wait', { ms: Math.round(ms) })).then(() => undefined));
      }

      const execution = {
        setNextRequest(ref) {
          if (ref !== null && (typeof ref !== 'string' || !ref.trim())) {
            throw new TypeError('ai.execution.setNextRequest: pass a request name, id or path, or null to end the run.');
          }
          flow.setNext = true;
          flow.nextRequest = ref === null ? null : ref.trim();
          if (!job.runner && !warnedNext) {
            warnedNext = true;
            log('warn', ['setNextRequest only changes the order in the collection runner; a single Send ignores it.']);
          }
        },
        skipRequest() {
          if (job.phase !== 'pre') throw new Error('ai.execution.skipRequest() works only in pre-request scripts.');
          flow.skipped = true;
        },
      };

      const info = job.info || {};
      const pm = {
        info: {
          requestName: String(info.requestName || ''),
          requestId: String(info.requestId || ''),
          eventName: job.phase === 'pre' ? 'prerequest' : 'test',
          iteration: Number(info.iteration || 0),
          iterationCount: Number(info.iterationCount || 1),
        },
        iterationData,
        execution,
        setNextRequest: execution.setNextRequest,
        runRequest: runSaved,
        wait,
        variables: variablesApi,
        collectionVariables: scopes.collection,
        environment: scopes.environment,
        globals: unsupportedScope,
        request: requestApi,
        response: job.phase === 'post' ? responseApi(job.response) : undefined,
        expect: (value) => expect(value),
        sendRequest: sendThroughHost,
        test(name, fn) {
          const entry = { name: String(name), passed: true, error: '', script: currentLabel };
          tests.push(entry);
          const fail = (error) => {
            entry.passed = false;
            entry.error = error && error.message ? error.message : String(error);
          };
          if (typeof fn !== 'function') return;
          try {
            const result = fn();
            if (result && typeof result.then === 'function') testPromises.push(Promise.resolve(result).catch(fail));
          } catch (error) {
            fail(error);
          }
        },
      };
      pm.test.skip = (name) => tests.push({ name: String(name), passed: true, skipped: true, error: '', script: currentLabel });
      const requireStub = (name) => {
        throw new Error('require("' + name + '") is not available in Api-Agent scripts.');
      };

      calibrate();
      let error = null;
      for (const script of job.scripts || []) {
        const code = String((script && script.code) || '');
        if (!code.trim()) continue;
        currentLabel = String(script.label || 'Script');
        let compiled;
        try {
          compiled = new Function(...PARAMS, PREFIX + code + SUFFIX);
        } catch (compileError) {
          error = { script: currentLabel, message: compileError.name + ': ' + compileError.message, line: null };
          break;
        }
        try {
          await compiled(pm, pm, pm, scriptConsole, requireStub);
          // Wait for pm.sendRequest calls and async tests the script did not await.
          while (pending.size || testPromises.length) {
            const waiting = [...pending, ...testPromises.splice(0)];
            await Promise.all(waiting);
          }
        } catch (runError) {
          const line = lineOf(runError, lineOffset);
          const message = runError && runError.name && runError.message !== undefined
            ? runError.name + ': ' + runError.message
            : String(runError);
          error = { script: currentLabel, message, line };
          log('error', [currentLabel + (line ? ' (line ' + line + ')' : '') + ': ' + message]);
          break;
        }
      }
      return {
        request: JSON.stringify(request) === requestBefore ? null : request,
        variables: changes,
        tests,
        console: consoleLines,
        error,
        flow,
      };
    }

    return { runJob, expect, normalizeRequest };
  }

  /** Worker entry: run one job and report back. Built from source text. */
  function workerMain(runtimeFactory) {
    const runtime = runtimeFactory();
    // The sandbox CSP already blocks network from scripts. Remove the network
    // and loading APIs too, so pm.sendRequest is the only way out.
    const blocked = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches', 'WebTransport', 'BroadcastChannel'];
    for (let scope = self; scope; scope = Object.getPrototypeOf(scope)) {
      for (const name of blocked) {
        if (Object.prototype.hasOwnProperty.call(scope, name)) {
          try {
            delete scope[name];
          } catch {
            // Not configurable; the CSP still applies.
          }
        }
      }
    }
    const waiting = new Map();
    let nextId = 1;
    self.onmessage = (event) => {
      const message = event.data || {};
      if (message.type === 'run') {
        const host = (op, args) => new Promise((resolve, reject) => {
          const callId = nextId++;
          waiting.set(callId, { resolve, reject });
          self.postMessage({ type: 'call', callId, op, args });
        });
        runtime.runJob(message.job, host, (line) => self.postMessage({ type: 'log', line }))
          .then((result) => self.postMessage({ type: 'done', result }))
          .catch((error) => self.postMessage({ type: 'done', result: { request: null, variables: null, tests: [], console: [], error: { script: '', message: String(error && error.message || error), line: null }, flow: null } }));
      } else if (message.type === 'callResult') {
        const entry = waiting.get(message.callId);
        if (!entry) return;
        waiting.delete(message.callId);
        if (message.error) entry.reject(Object.assign(new Error(message.error), { payload: message.value }));
        else entry.resolve(message.value);
      }
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { scriptRuntime };
    return;
  }
  if (typeof window === 'undefined' || window.parent === window) return;

  // Sandbox page: relay between the app (parent) and one Worker per run.
  const source = '(' + workerMain.toString() + ')(' + scriptRuntime.toString() + ');';
  const workerUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const workers = new Map();

  /** Post a message to the app. The app checks that it came from this frame. */
  function toParent(message) {
    window.parent.postMessage(message, '*');
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const message = event.data || {};
    if (message.type === 'run') {
      let worker;
      try {
        worker = new Worker(workerUrl);
      } catch (error) {
        toParent({ type: 'done', id: message.id, result: { request: null, variables: null, tests: [], console: [], error: { script: '', message: 'Could not start the script sandbox: ' + String(error && error.message || error), line: null } } });
        return;
      }
      workers.set(message.id, worker);
      worker.onmessage = (workerEvent) => {
        const data = workerEvent.data || {};
        if (data.type === 'call') {
          toParent({ type: 'call', id: message.id, callId: data.callId, op: data.op, args: data.args });
        } else if (data.type === 'log') {
          toParent({ type: 'log', id: message.id, line: data.line });
        } else if (data.type === 'done') {
          worker.terminate();
          workers.delete(message.id);
          toParent({ type: 'done', id: message.id, result: data.result });
        }
      };
      worker.onerror = (errorEvent) => {
        errorEvent.preventDefault();
        worker.terminate();
        workers.delete(message.id);
        toParent({ type: 'done', id: message.id, result: { request: null, variables: null, tests: [], console: [], error: { script: '', message: String(errorEvent.message || 'The script sandbox failed.'), line: null } } });
      };
      worker.postMessage({ type: 'run', job: message.job });
    } else if (message.type === 'callResult') {
      const worker = workers.get(message.id);
      if (worker) worker.postMessage({ type: 'callResult', callId: message.callId, value: message.value, error: message.error });
    } else if (message.type === 'kill') {
      const worker = workers.get(message.id);
      if (worker) {
        worker.terminate();
        workers.delete(message.id);
      }
    }
  });
  toParent({ type: 'ready' });
}());
