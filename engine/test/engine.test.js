const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createStudioApp } = require('../bin/stitchcall');
const studio = path.resolve(__dirname, '../../studio');
const { validateResponse } = require('../lib/validator');
const { saveCaptures } = require('../lib/captures');
const { validateConfig } = require('../lib/config-validator');

async function listen(t, handler) {
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}

function runner(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return async (config, expected, ...flags) => {
    fs.writeFileSync(path.join(dir, 'flow.json'), JSON.stringify(config));
    const cli = path.resolve(__dirname, '../bin/stitchcall.js');
    const child = spawn(process.execPath, [cli, 'flow.json', '--ci', ...flags], { cwd: dir, timeout: 10000 });
    let output = '';
    child.stdout.on('data', chunk => output += chunk);
    child.stderr.on('data', chunk => output += chunk);
    const [code] = await once(child, 'close');
    assert.equal(code, expected, output);
    return { output, read: file => fs.readFileSync(path.join(dir, file), 'utf8') };
  };
}

test('captures preserve earlier values on skipped, optional and failed updates', () => {
  const values = { id: 2 };
  const response = { status: 200, body: { id: 0, enabled: false } };
  const id = { name: 'id', from: 'body', path: '.id' };
  const missing = { name: 'missing', from: 'body', path: '.missing' };
  saveCaptures([{ ...id, whenStatus: 201 }, { ...missing, optional: true }], response, values);
  assert.deepEqual(values, { id: 2 });
  assert.throws(() => saveCaptures([id, missing], response, values), /missing/);
  assert.deepEqual(values, { id: 2 });
  saveCaptures([id, { name: 'flag', from: 'body', path: '.enabled' }], response, values);
  assert.deepEqual(values, { id: 0, flag: false });
});

test('response checks enforce types, timing, status, headers and containment', () => {
  const response = { status: 201, headers: { 'X-Key': 'value' }, duration: 0.125,
    body: { items: [1, 2], name: 'Alice', empty: null, data: {}, valid: true } };
  validateResponse(response, [
    { header: 'x-key', equals: 'value', notEquals: 'other', exists: true, contains: 'alu' },
    { header: 'absent', exists: false }, { responseTimeLessThan: 126 }, { httpStatusCodeIn: [201, 202] },
    { jsonpath: '.items', type: 'array', contains: 2 }, { jsonpath: '.name', type: 'string', contains: 'lic' },
    { jsonpath: '.empty', type: 'null' }, { jsonpath: '.data', type: 'object' }, { jsonpath: '.valid', type: 'boolean' }
  ]);
  for (const rule of [{ responseTimeLessThan: 125 }, { httpStatusCodeIn: [200] },
    { jsonpath: '.absent.field', type: 'null' }, { header: 'x-key', notEquals: 'value' },
    { jsonpath: '.items', type: 'object' }, { jsonpath: '.name', contains: 'Bob' }]) {
    assert.throws(() => validateResponse(response, [rule]));
  }
});

test('CI chains local requests through defaults, captures and legacy references', async t => {
  const requests = [];
  const baseUrl = await listen(t, (req, res) => {
    requests.push([req.url, req.headers['x-key']]);
    res.writeHead(201, { 'X-Request-ID': 'demo', 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: { id: 17 } }));
  });
  const config = {
    defaults: { baseUrl, headers: { 'X-Key': '{{ .captures.key }}' } },
    nodes: [
      { id: 'create', name: 'Create <item> & check', method: 'GET', url: '/create', headers: { 'x-key': 'initial' },
        importNotes: [{ source: '{{ unsupported }}' }],
        captures: [{ name: 'key', from: 'header', header: 'X-Request-ID' },
          { name: 'id', from: 'body', path: '.data.id', whenStatus: 201 }, { name: 'code', from: 'status' }],
        validations: [{ httpStatusCodeIn: [200, 201] }, { jsonpath: '.data.id', type: 'number' }] },
      { id: 'read', method: 'GET', url: '/{{ .captures.id }}/{{ .captures.code }}/{{ .responses.create.data.id }}',
        validations: [{ httpStatusCode: 201 }] }
    ]
  };
  const run = runner(t);
  const result = await run(config, 0, '--junit', 'result.xml', '--html', 'result.html');
  assert.deepEqual(requests, [['/create', 'initial'], ['/17/201/17', 'demo']]);
  assert.match(result.read('result.xml'), /tests="2" failures="0"/);
  assert.match(result.read('result.html'), /Create &lt;item&gt; &amp; check/);
  config.nodes[1].validations = [{ httpStatusCode: 400 }];
  const failed = await run(config, 1, '--junit', 'failed.xml');
  assert.match(failed.read('failed.xml'), /<failure message=/);
  const sent = requests.length;
  await run(config, 2, '--html', 'missing/report.html');
  await run(config, 2, '--junit', '.');
  assert.equal(requests.length, sent);
});

test('JUnit counts skipped and failed steps once and omits unreached steps', async t => {
  const run = runner(t);
  const nodes = ['skipped', 'failed', 'unreached'].map(id => ({
    id, method: 'GET', url: 'http://127.0.0.1/{{ .captures.unset }}'
  }));
  const result = await run({ nodes }, 1, '--start-step', '2', '--junit', 'mixed.xml');
  const xml = result.read('mixed.xml');
  assert.match(xml, /tests="2" failures="1" errors="0" skipped="1"/);
  assert.equal(xml.match(/<testcase /g).length, 2);
  assert.match(xml, /name="skipped"[^>]*><skipped /);
  assert.match(xml, /name="failed"[^>]*><failure /);
  assert.doesNotMatch(xml, /unreached/);
});

test('CI distinguishes missing capture, invalid input and interactive config', async t => {
  const run = runner(t);
  const node = { id: 'one', method: 'GET', url: 'http://127.0.0.1/{{ .captures.unset }}' };
  const result = await run({ nodes: [node] }, 1);
  assert.match(result.output, /Capture unset has not been set/);
  await run({ nodes: [] }, 2);
  await run({ nodes: [{ ...node, userPrompts: { answer: 'Enter answer' } }] }, 2);
  for (const change of [{ captures: [{}] }, { validations: [{ httpStatusCodeIn: [] }] },
    { validations: [{ responseTimeLessThan: -1 }] }, { validations: [{ header: 'x' }] }]) {
    assert.equal(validateConfig({ nodes: [{ ...node, ...change }] }).valid, false);
  }
});

test('import endpoint passes the environment through and maps invalid input to 400', async t => {
  const app = createStudioApp(studio, (collection, environment) => {
    if (!collection) throw new Error('Missing collection');
    return { config: collection, report: environment };
  });
  const url = await listen(t, app) + '/api/import/postman';
  const post = body => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const response = await post({ collection: { item: [] }, environment: { values: [] } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { config: { item: [] }, report: { values: [] } });
  const bad = await post({});
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'Missing collection' });
});

test('Studio step and streaming endpoints carry captures between requests', async t => {
  const requests = [];
  const baseUrl = await listen(t, (req, res) => {
    requests.push(req.url);
    res.end('{"number":8}');
  });
  const config = { defaults: { baseUrl }, nodes: [
    { id: 'a', method: 'GET', url: '/first', captures: [{ from: 'body', name: 'n', path: '.number' }] },
    { id: 'b', method: 'GET', url: '/second/{{ .captures.n }}' }
  ] };
  const url = await listen(t, createStudioApp(studio));
  const post = (endpoint, params) => fetch(url + '/api/' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config, ...params })
  });
  const first = await (await post('execute-step', { stepIndex: 0 })).json();
  assert.deepEqual(first.captures, { n: 8 });
  const second = await (await post('execute-step', { stepIndex: 1, captures: first.captures })).json();
  assert.equal(second.success, true);
  const stream = await (await post('execute-stream', { options: {} })).text();
  assert.match(stream, /"success":true/);
  assert.deepEqual(requests, ['/first', '/second/8', '/first', '/second/8']);
});
