'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { createMock } = require('../mock-api');
const cli = require.resolve('../../engine/bin/stitchcall.js');
const { createStudioApp } = require(cli);
const clean = require('../fixtures/clean.postman_collection.json');
const messy = require('../fixtures/messy.postman_collection.json');

async function start(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('Read ticket requires the ID and trace from Create ticket', async t => {
  const url = await start(t, createMock());
  const created = await fetch(url + '/tickets', { method: 'POST' });
  assert.equal(created.status, 201);
  const target = url + '/tickets/' + (await created.json()).id;
  assert.equal((await fetch(target)).status, 400);
  const headers = { 'X-Trace': created.headers.get('x-trace') };
  assert.equal((await fetch(url + '/tickets/99', { headers })).status, 404);
  assert.equal((await fetch(target, { headers })).status, 200);
});

test('Studio imports both fixtures and CI executes the messy flow offline', async t => {
  const { requests, environment } = await setupDemo(t);
  const studio = await start(t, createStudioApp(path.resolve(__dirname, '..')));

  async function importFlow(collection) {
    const response = await fetch(studio + '/api/import/postman', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collection, environment })
    });
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert.equal(result.config.nodes.length, collection.item.length);
    return result;
  }

  const { report: { summary } } = await importFlow(clean);
  assert.equal(summary.notConverted + summary.partial, 0);
  const { config, report } = await importFlow(messy);
  const captures = config.nodes.flatMap(node => node.captures || []).map(c => c.name);
  assert.deepEqual(captures.sort(), ['ticketId', 'trace']);
  for (const marker of ['fastId', 'pm.sendRequest']) {
    assert.ok(report.items.some(i => i.status === 'notConverted' && i.source.includes(marker)), marker);
    assert.ok(config.nodes.some(n => n.importNotes?.some(i => i.source.includes(marker))), marker);
  }
  assert.deepEqual(requests, []);

  await runCli(t, config, requests);

  for (const count of [10, 100]) {
    const item = Array.from({ length: count }, (_, i) => ({
      ...messy.item[i % 2], name: 'Ticket request ' + i
    }));
    const before = performance.now();
    await importFlow({ ...messy, item });
    t.diagnostic(count + ' requests, local import round trip ' + (performance.now() - before).toFixed(1) + ' ms');
  }
});

async function setupDemo(t) {
  const mock = createMock();
  const requests = [];
  mock.on('request', req => requests.push(req.method + ' ' + req.url));
  const environment = structuredClone(require('../fixtures/local.postman_environment.json'));
  environment.values[0].value = await start(t, mock);
  return { requests, environment };
}

async function runCli(t, config, requests) {
  const cwd = await fs.mkdtemp(path.join(tmpdir(), 'stitchcall-'));
  t.after(() => fs.rm(cwd, { force: true, recursive: true }));
  await fs.writeFile(path.join(cwd, 'flow.json'), JSON.stringify(config));
  await execFile(process.execPath, [cli, 'flow.json', '--ci', '--junit', 'results.xml'], { cwd, timeout: 15000 });
  assert.deepEqual(requests, ['POST /tickets', 'GET /tickets/42']);
  const xml = await fs.readFile(path.join(cwd, 'results.xml'), 'utf8');
  assert.equal((xml.match(/<testcase\b/g) || []).length, requests.length);
  assert.match(xml, /<testsuite\b[^>]* tests="2"/);
  for (const key of ['failures', 'errors', 'skipped']) assert.ok(xml.includes(key + '="0"'));
}

test('Saved preview executes both steps in CI', async t => {
  const { requests, environment } = await setupDemo(t);
  const { config } = structuredClone(require('../fixtures/sample-result.json'));
  config.variables.baseUrl = environment.values[0].value;
  await runCli(t, config, requests);
});
test('A truthy field guard cannot become an optional capture', () => {
  const collection = structuredClone(messy);
  collection.item[0].event[0].script.exec = [
    'if (pm.response.json().id) { pm.environment.set("ticketId", pm.response.json().id); }'
  ];
  const {config,report} = require('../../converter').convert(collection);
  assert.equal(config.nodes[0].captures?.length || 0, 0);
  assert.ok(report.items.some(item => item.status === 'notConverted' && item.source.includes('ticketId')));
});
