'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { convert, InvalidCollectionError } = require('..');

const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));
const shop = () => convert(fixture('shop.postman_collection.json'), { environment: fixture('shop.postman_environment.json') });
const node = (result, id) => result.config.nodes.find(candidate => candidate.id === id);

/** A one-request collection with the given test script and request details. */
function single(exec, request = {}, extra = {}) {
  return {
    info: { name: 'T', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [{
      name: 'Only',
      event: exec ? [{ listen: 'test', script: { exec: Array.isArray(exec) ? exec : [exec] } }] : [],
      request: { method: 'GET', url: 'https://api.example.test/x', ...request }
    }],
    ...extra
  };
}

test('result has the Contract 2 shape', () => {
  const result = shop();
  assert.equal(result.formatVersion, 1);
  assert.deepEqual(result.source, { collectionName: 'Shop demo', requestCount: 3 });
  assert.deepEqual(Object.keys(result.report), ['summary', 'items', 'notices', 'variables']);
  assert.deepEqual(result.config.nodes.map(n => n.id), ['login', 'create-order', 'get-order']);
  for (const item of result.report.items) {
    for (const key of ['nodeId', 'requestName', 'scope', 'scriptType', 'line', 'source', 'status', 'kind', 'target', 'reason']) {
      assert.ok(key in item, 'missing ' + key);
    }
    assert.ok(['request', 'folder', 'collection'].includes(item.scope));
    assert.ok(['test', 'prerequest'].includes(item.scriptType));
    assert.ok(!('effects' in item));
  }
  JSON.parse(JSON.stringify(result)); // plain JSON, no cycles
});

test('summary counts add up to the number of items', () => {
  const { summary, items, notices } = shop().report;
  assert.equal(summary.statements, items.length);
  assert.equal(summary.converted + summary.partial + summary.notConverted + summary.ignored, items.length);
  assert.equal(summary.notices, notices.length);
  for (const status of ['converted', 'partial', 'notConverted', 'ignored']) {
    assert.equal(summary[status], items.filter(item => item.status === status).length);
  }
});

test('saved values are wired from the step that saves them to the steps that use them', () => {
  const result = shop();
  assert.deepEqual(node(result, 'login').captures, [
    { name: 'token', from: 'body', path: '.data.token' },
    { name: 'reqId', from: 'header', header: 'X-Request-Id' }
  ]);
  // "if (json.refresh)" is not a status condition, so it must not create a capture.
  assert.ok(node(result, 'login').importNotes.some(note => note.status === 'notConverted' && /json\.refresh/.test(note.reason)));
  assert.ok(!result.report.variables.some(variable => variable.name === 'refresh'));
  assert.deepEqual(node(result, 'create-order').captures, [{ name: 'orderId', from: 'body', path: '.id', whenStatus: 201 }]);
  assert.equal(node(result, 'create-order').headers['X-Trace'], '{{ .captures.reqId }}');
  assert.equal(node(result, 'get-order').url, '{{ .vars.baseUrl }}/orders/{{ .captures.orderId }}?expand=lines');
  assert.ok(node(result, 'get-order').validations.some(rule => rule.equals === '{{ .captures.orderId }}'));
});

test('the step that produces a token does not inherit the header that needs it', () => {
  const result = shop();
  assert.equal(node(result, 'login').headers.Authorization, undefined);
  assert.equal(node(result, 'create-order').headers.Authorization, 'Bearer {{ .captures.token }}');
  assert.equal(node(result, 'get-order').headers.Authorization, 'Bearer {{ .captures.token }}');
  assert.ok(node(result, 'login').importNotes.some(note => /left off this step/.test(note.reason)));
  const token = result.report.variables.find(variable => variable.name === 'token');
  assert.deepEqual(token, { name: 'token', flowName: 'token', setBy: ['login'], usedBy: ['create-order', 'get-order'], resolution: 'capture' });
});

test('environment and collection variables become flow variables', () => {
  const result = shop();
  assert.deepEqual(result.config.variables, { baseUrl: 'http://127.0.0.1:4010', user: 'demo', pin: '1234', currency: 'EUR' });
  assert.equal(result.report.variables.find(variable => variable.name === 'currency').resolution, 'environment');
});

test('collection-level scripts apply to every request and are reported once', () => {
  const result = shop();
  const shared = result.report.items.filter(item => item.scope === 'collection');
  assert.equal(shared.length, 1);
  assert.equal(shared[0].nodeId, null);
  assert.deepEqual(shared[0].appliesTo, ['login', 'create-order', 'get-order']);
  for (const n of result.config.nodes) assert.deepEqual(n.validations[0], { responseTimeLessThan: 5000 });
});

test('every partial and unconverted item is copied into its node importNotes', () => {
  const result = shop();
  for (const item of result.report.items.filter(i => i.status === 'partial' || i.status === 'notConverted')) {
    const targets = item.nodeId ? [item.nodeId] : item.appliesTo;
    for (const id of targets) {
      const notes = node(result, id).importNotes || [];
      assert.ok(notes.some(note => note.source === item.source && note.status === item.status && note.reason === item.reason), item.source);
    }
  }
  for (const n of result.config.nodes) {
    for (const note of n.importNotes || []) assert.ok(['partial', 'notConverted'].includes(note.status));
  }
});

test('disabled headers and query parameters are dropped, path variables filled', () => {
  const getOrder = node(shop(), 'get-order');
  assert.equal(getOrder.headers['X-Old'], undefined);
  assert.ok(!getOrder.url.includes('debug'));
  assert.ok(!getOrder.url.includes(':id'));
});

test('unquoted JSON variables are quoted and flagged', () => {
  const login = node(shop(), 'login');
  assert.deepEqual(login.body, { user: '{{ .vars.user }}', pin: '{{ .vars.pin }}' });
  assert.ok(login.importNotes.some(note => note.status === 'partial' && /without quotes/.test(note.reason)));
});

test('a value used before any step saves it is flagged, not hidden', () => {
  const collection = single('pm.environment.set("id", pm.response.json().id);', { url: 'https://api.example.test/items/{{id}}' });
  const result = convert(collection);
  assert.equal(result.config.nodes[0].url, 'https://api.example.test/items/{{ .captures.id }}');
  assert.ok(result.config.nodes[0].importNotes.some(note => note.status === 'notConverted' && /only saved by this step or a later one/.test(note.reason)));
  assert.equal(result.report.variables[0].usedBeforeSet, true);
});

test('an undefined variable becomes an empty flow variable and is flagged', () => {
  const result = convert(single(null, { url: '{{host}}/x' }));
  assert.deepEqual(result.config.variables, { host: '' });
  assert.equal(result.report.variables[0].resolution, 'unresolved');
  assert.ok(result.report.notices.some(notice => /not defined/.test(notice.reason)));
});

test('Postman dynamic variables: supported ones map, others are flagged', () => {
  const result = convert(single(null, { url: 'https://api.example.test/{{$guid}}/{{$randomUUID}}/{{$timestamp}}/{{$randomInt}}' }));
  assert.equal(result.config.nodes[0].url, 'https://api.example.test/{{ $guid }}/{{ $guid }}/{{ $timestamp }}/{{$randomInt}}');
  assert.ok(result.report.notices.some(notice => notice.source === '{{$randomInt}}'));
});

test('variable names with unusual characters are made safe and stay distinct', () => {
  const collection = single(['pm.environment.set("user-id", pm.response.json().a);', 'pm.environment.set("user id", pm.response.json().b);']);
  collection.item.push({ name: 'Next', request: { method: 'GET', url: 'https://api.example.test/{{user-id}}/{{user id}}' } });
  const result = convert(collection);
  assert.deepEqual(result.config.nodes[0].captures.map(capture => capture.name), ['user_id', 'user_id_2']);
  assert.equal(result.config.nodes[1].url, 'https://api.example.test/{{ .captures.user_id }}/{{ .captures.user_id_2 }}');
});

test('hostile names cannot pollute object prototypes', () => {
  const collection = single(['pm.environment.set("__proto__", pm.response.json().a);', 'pm.environment.set("constructor", "x");'], {
    header: [{ key: '__proto__', value: 'x' }],
    url: 'https://api.example.test/{{__proto__}}/{{constructor}}'
  }, { variable: [{ key: '__proto__', value: 'polluted' }] });
  const result = convert(collection);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(result.config.variables || {}), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(result.config.nodes[0].headers, '__proto__'), true);
  JSON.stringify(result);
});

test('fixed script values become flow variables only when unambiguous', () => {
  const clear = convert(single('pm.environment.set("mode", "test");', { url: 'https://api.example.test/{{mode}}' }));
  assert.deepEqual(clear.config.variables, { mode: 'test' });
  assert.equal(clear.report.items[0].status, 'partial');

  const clash = convert(single(['pm.environment.set("mode", "a");', 'pm.environment.set("mode", "b");']));
  assert.ok(clash.report.items.every(item => item.status === 'notConverted' && item.target === null));
  assert.equal(clash.config.variables, undefined);
});

test('auth: bearer, api key, static basic, and unsupported types', () => {
  const bearer = convert(single(null, { auth: { type: 'bearer', bearer: [{ key: 'token', value: 'abc' }] } }));
  assert.equal(bearer.config.nodes[0].headers.Authorization, 'Bearer abc');

  const apiHeader = convert(single(null, { auth: { type: 'apikey', apikey: [{ key: 'key', value: 'X-Key' }, { key: 'value', value: 'k1' }] } }));
  assert.equal(apiHeader.config.nodes[0].headers['X-Key'], 'k1');

  const apiQuery = convert(single(null, { auth: { type: 'apikey', apikey: [{ key: 'key', value: 'k' }, { key: 'value', value: 'v' }, { key: 'in', value: 'query' }] } }));
  assert.equal(apiQuery.config.nodes[0].url, 'https://api.example.test/x?k=v');

  const basic = convert(single(null, { auth: { type: 'basic', basic: [{ key: 'username', value: '{{u}}' }, { key: 'password', value: 'p' }] } }),
    { environment: { values: [{ key: 'u', value: 'me', enabled: true }] } });
  assert.equal(basic.config.nodes[0].headers.Authorization, 'Basic ' + Buffer.from('me:p').toString('base64'));

  const oauth = convert(single(null, { auth: { type: 'oauth2', oauth2: [] } }));
  assert.equal(oauth.config.nodes[0].headers, undefined);
  assert.ok(oauth.report.notices.some(notice => /oauth2/.test(notice.reason)));

  const none = convert(single(null, { auth: { type: 'noauth' } }, { auth: { type: 'bearer', bearer: [{ key: 'token', value: 'abc' }] } }));
  assert.equal(none.config.nodes[0].headers, undefined);
});

test('basic auth that depends on a saved value is flagged, never encoded with a stale value', () => {
  const collection = single('pm.environment.set("password", pm.response.json().password);', {}, {
    auth: { type: 'basic', basic: [{ key: 'username', value: 'me' }, { key: 'password', value: '{{password}}' }] }
  });
  collection.item.push({ name: 'Next', request: { method: 'GET', url: 'https://api.example.test/y' } });
  const result = convert(collection, { environment: { values: [{ key: 'password', value: 'old', enabled: true }] } });
  for (const n of result.config.nodes) assert.equal((n.headers || {}).Authorization, undefined);
  assert.equal(result.report.notices.filter(notice => notice.source === 'auth: basic').length, 2);
});

test('body modes', () => {
  const form = convert(single(null, { method: 'POST', body: { mode: 'urlencoded', urlencoded: [{ key: 'a b', value: 'x&y' }, { key: 't', value: '{{tok}}' }, { key: 'off', value: '1', disabled: true }] } }));
  assert.equal(form.config.nodes[0].body, 'a%20b=x%26y&t={{ .vars.tok }}');
  assert.equal(form.config.nodes[0].headers['Content-Type'], 'application/x-www-form-urlencoded');

  const multipart = convert(single(null, { method: 'POST', body: { mode: 'formdata', formdata: [{ key: 'f', type: 'file', src: 'a.png' }] } }));
  assert.equal(multipart.config.nodes[0].body, undefined);
  assert.ok(multipart.report.notices.some(notice => /multipart/.test(notice.reason)));

  const broken = convert(single(null, { method: 'POST', header: [{ key: 'Content-Type', value: 'application/json' }], body: { mode: 'raw', raw: '{ not json' } }));
  assert.equal(broken.config.nodes[0].body, '{ not json');
  assert.ok(broken.report.notices.some(notice => /not valid JSON/.test(notice.reason)));

  const textBody = convert(single(null, { method: 'POST', header: [{ key: 'Content-Type', value: 'text/plain' }], body: { mode: 'raw', raw: 'hello' } }));
  assert.equal(textBody.config.nodes[0].body, 'hello');

  const graphql = convert(single(null, { method: 'POST', body: { mode: 'graphql', graphql: { query: '{ me { id } }', variables: '{"a":1}' } } }));
  assert.deepEqual(graphql.config.nodes[0].body, { query: '{ me { id } }', variables: { a: 1 } });
});

test('a request with no checks at all is flagged, because the engine then assumes 200', () => {
  const none = convert(single(null));
  assert.equal(none.config.nodes[0].validations, undefined);
  assert.ok(none.config.nodes[0].importNotes.some(note => note.kind === 'statusCheck' && note.status === 'partial'));

  // With a field check only, the status is unconstrained in both tools: no note.
  const fieldOnly = convert(single('pm.expect(pm.response.json().id).to.exist;'));
  assert.equal(fieldOnly.config.nodes[0].importNotes, undefined);
});

test('node ids are unique and readable', () => {
  const collection = single(null);
  collection.item.push({ name: 'Only', request: 'https://api.example.test/a' }, { name: '!!!', request: { method: 'delete', url: 'api.example.test/b' } });
  const result = convert(collection);
  assert.deepEqual(result.config.nodes.map(n => n.id), ['only', 'only-2', 'node']);
  assert.equal(result.config.nodes[2].method, 'DELETE');
  assert.equal(result.config.nodes[2].url, 'http://api.example.test/b');
});

test('odd but legal collections do not crash', () => {
  const collection = {
    info: { name: 'Odd' },
    item: [null, 'x', { name: 'Empty folder', item: [] }, { name: 'No url', request: { method: 'GET' } },
      { name: 'Events', event: [null, { listen: 'test' }, { listen: 'test', script: { exec: 'pm.response.to.have.status(200)' } }], request: { url: { host: ['example', 'test'], path: ['a', 'b'], protocol: 'https' } } }]
  };
  const result = convert(collection);
  assert.equal(result.config.nodes.length, 2);
  assert.equal(result.config.nodes[1].url, 'https://example.test/a/b');
  assert.deepEqual(result.config.nodes[1].validations, [{ httpStatusCode: 200 }]);
});

test('invalid input is rejected with a plain-English error', () => {
  for (const bad of [null, undefined, 'x', [], {}, { item: 'x' }, { info: { schema: 'https://schema.getpostman.com/json/collection/v1.0.0/collection.json' }, item: [] }]) {
    assert.throws(() => convert(bad), error => error instanceof InvalidCollectionError && error.code === 'INVALID_COLLECTION' && /Postman/.test(error.message));
  }
});

test('conversion does not change its input', () => {
  const collection = fixture('shop.postman_collection.json');
  const before = JSON.stringify(collection);
  convert(collection);
  convert(collection);
  assert.equal(JSON.stringify(collection), before);
});

test('conversion is repeatable', () => {
  assert.deepEqual(shop(), shop());
});

test('100 requests convert quickly', () => {
  const collection = fixture('shop.postman_collection.json');
  const big = { ...collection, item: [] };
  for (let index = 0; index < 34; index++) big.item.push({ name: 'Group ' + index, item: collection.item });
  const started = process.hrtime.bigint();
  const result = convert(big);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(result.source.requestCount, 102);
  assert.equal(new Set(result.config.nodes.map(n => n.id)).size, 102);
  assert.ok(ms < 2000, 'took ' + ms + ' ms');
});



/* ---- command line ---- */

const cli = path.join(__dirname, '..', 'bin', 'convert.js');
const run = args => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

test('command line: prints the full result and exits 0', () => {
  const out = run([path.join(__dirname, 'fixtures', 'shop.postman_collection.json'), '--env', path.join(__dirname, 'fixtures', 'shop.postman_environment.json')]);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), shop());
  assert.match(out.stderr, /3 requests/);
});

test('command line: writes --out and --report files', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'stitchcall-'));
  try {
    const flow = path.join(dir, 'flow.json');
    const report = path.join(dir, 'report.json');
    const out = run([path.join(__dirname, 'fixtures', 'shop.postman_collection.json'), '--out', flow, '--report', report]);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout, '');
    assert.equal(JSON.parse(fs.readFileSync(flow, 'utf8')).nodes.length, 3);
    assert.equal(JSON.parse(fs.readFileSync(report, 'utf8')).summary.statements, 26);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('command line: exits 2 on invalid input', () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(['does-not-exist.json']).status, 2);
  assert.equal(run([path.join(__dirname, 'fixtures', 'shop.postman_environment.json')]).status, 2);
  assert.equal(run([__filename]).status, 2);
  assert.equal(run(['a.json', '--bogus']).status, 2);
});
