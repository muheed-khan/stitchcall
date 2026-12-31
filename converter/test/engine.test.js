'use strict';

/**
 * Checks the converter's output against the real engine in ../engine.
 * These tests only read and run that folder; they never change it.
 * They are skipped when the engine or its dependencies are not present.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { convert } = require('..');

const engineDir = path.join(__dirname, '..', '..', 'engine');
const engineCli = path.join(engineDir, 'bin', 'stitchcall.js');
const engineReady = fs.existsSync(engineCli) && fs.existsSync(path.join(engineDir, 'node_modules', 'axios'));
const skip = engineReady ? false : 'engine in engine is not installed';

const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

test('engine validator accepts every converted config', { skip }, () => {
  const { validateConfig } = require(path.join(engineDir, 'lib', 'config-validator.js'));
  const inputs = [
    convert(fixture('shop.postman_collection.json'), { environment: fixture('shop.postman_environment.json') }),
    convert(fixture('shop.postman_collection.json'))
  ];
  const sample = path.join(__dirname, '..', '..', 'repos', 'project-01', 'postman-tools', 'sample files', 'Fake API.postman_collection.json');
  if (fs.existsSync(sample)) inputs.push(convert(JSON.parse(fs.readFileSync(sample, 'utf8'))));
  for (const result of inputs) {
    const outcome = validateConfig(result.config);
    assert.deepEqual(outcome.errors, [], JSON.stringify(outcome.errors, null, 1));
  }
});

function startShop() {
  const seen = [];
  const server = http.createServer((request, response) => {
    let raw = '';
    request.on('data', chunk => (raw += chunk));
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body: raw });
      const send = (status, body, headers = {}) => {
        response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        response.end(JSON.stringify(body));
      };
      const authorised = request.headers.authorization === 'Bearer tok-123';
      if (request.method === 'POST' && request.url === '/login') {
        return send(200, { data: { token: 'tok-123' } }, { 'X-Request-Id': 'req-9' });
      }
      if (request.method === 'POST' && request.url === '/orders') {
        return authorised ? send(201, { id: 'ord-7', lines: [{ qty: 1 }, { qty: 2 }] }) : send(401, { error: 'no token' });
      }
      if (request.method === 'GET' && request.url === '/orders/ord-7?expand=lines') {
        return authorised
          ? send(200, { id: 'ord-7', status: 'NEW', total: 42, lines: [{ qty: 1 }, { qty: 2 }], tags: ['gift'] })
          : send(401, { error: 'no token' });
      }
      send(404, { error: 'not found', url: request.url });
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

function runEngine(args, cwd) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [engineCli, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => (output += chunk));
    child.on('close', code => resolve({ code, output }));
  });
}

test('converted Shop flow runs green on the engine and chains saved values', { skip }, async () => {
  const { server, seen, port } = await startShop();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stitchcall-e2e-'));
  try {
    const result = convert(fixture('shop.postman_collection.json'), { environment: fixture('shop.postman_environment.json') });
    result.config.variables.baseUrl = 'http://127.0.0.1:' + port;
    fs.writeFileSync(path.join(dir, 'flow.json'), JSON.stringify(result.config));

    const run = await runEngine(['flow.json', '--ci', '--junit', 'results.xml'], dir);
    assert.equal(run.code, 0, run.output);

    assert.deepEqual(seen.map(call => call.method + ' ' + call.url), ['POST /login', 'POST /orders', 'GET /orders/ord-7?expand=lines']);
    assert.equal(seen[0].headers.authorization, undefined, 'login must not inherit the token header');
    assert.deepEqual(JSON.parse(seen[0].body), { user: 'demo', pin: '1234' });
    assert.equal(seen[1].headers.authorization, 'Bearer tok-123');
    assert.equal(seen[1].headers['x-trace'], 'req-9');
    assert.deepEqual(JSON.parse(seen[1].body), { item: 'book', qty: 2, currency: 'EUR' });
    assert.equal(seen[2].headers.authorization, 'Bearer tok-123');

    const junit = fs.readFileSync(path.join(dir, 'results.xml'), 'utf8');
    assert.match(junit, /<testsuite/);
    assert.equal((junit.match(/<testcase/g) || []).length, 3);
    assert.ok(!/<failure/.test(junit));
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('converted checks really fail when the API misbehaves', { skip }, async () => {
  const { server, port } = await startShop();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stitchcall-e2e-'));
  try {
    const result = convert(fixture('shop.postman_collection.json'), { environment: fixture('shop.postman_environment.json') });
    result.config.variables.baseUrl = 'http://127.0.0.1:' + port;
    // Add a check the mock API cannot satisfy: the run must end with exit code 1.
    result.config.nodes[2].validations.push({ jsonpath: '.status', equals: 'SHIPPED' });
    fs.writeFileSync(path.join(dir, 'flow.json'), JSON.stringify(result.config));
    const run = await runEngine(['flow.json', '--ci'], dir);
    assert.equal(run.code, 1, run.output);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('import route in the engine returns this converter\'s result', { skip }, () => {
  const { convertCollection } = require(path.join(engineDir, 'lib', 'import.js'));
  const collection = fixture('shop.postman_collection.json');
  const environment = fixture('shop.postman_environment.json');
  assert.deepEqual(convertCollection(collection, environment), convert(collection, { environment }));
  assert.throws(() => convertCollection({ nope: true }));
});
