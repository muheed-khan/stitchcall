'use strict';
// Drives the flow editor in Edge against the real engine and a local API.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { chromium } = require('../../studio/node_modules/playwright-core');
const { createStudioApp } = require('../../engine/bin/stitchcall.js');

const shots = process.env.SHOTS;
let browser, studio, api, server, seen;

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test.before(async () => {
  api = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    const send = (status, data, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(data)); };
    if (req.url === '/login') return send(200, { token: 'abc123', user: { id: 7, vip: true } }, { 'x-trace': 'trace-1' });
    if (req.url === '/slow') return setTimeout(() => send(200, {}), 3000);
    if (req.url === '/orders') return send(201, { id: 42, state: 'open' });
    send(200, { ok: true });
  });
  const base = await listen(api);
  server = http.createServer(createStudioApp());
  studio = await listen(server);
  browser = await chromium.launch({ channel: 'msedge' });
  api.base = base;
});
test.after(async () => {
  await browser?.close();
  for (const each of [api, server]) { each?.close(); each?.closeAllConnections(); }
});

const flow = () => ({
  variables: { shop: 'A1' }, defaults: { baseUrl: api.base, timeout: 10 },
  nodes: [
    { id: 'login', name: 'Log in', method: 'POST', url: '/login', body: { user: 'qa', tries: 2 } },
    { id: 'order', name: 'Create order', method: 'POST', url: '/orders', body: { shop: '{{ .vars.shop }}' }, validations: [{ httpStatusCode: 201 }] },
    { id: 'read', name: 'Read order', method: 'GET', url: '/orders/' }
  ]
});

async function open(t, config, size = { width: 1440, height: 1000 }) {
  seen = [];
  const context = await browser.newContext({ viewport: size, acceptDownloads: true });
  t.after(() => context.close());
  // Nothing may come from the internet.
  await context.route(url => url.hostname !== '127.0.0.1', route => { seen.push({ outside: route.request().url() }); return route.abort(); });
  await context.addInitScript(saved => {
    if (!localStorage.getItem('stitchcall-config')) localStorage.setItem('stitchcall-config', saved);
  }, JSON.stringify(config));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', entry => entry.type() === 'error' && errors.push(entry.text()));
  t.after(() => { assert.deepEqual(errors, []); assert.deepEqual(seen.filter(item => item.outside), []); });
  await page.goto(studio + '/#flow');
  await page.getByRole('heading', { name: 'Flow', exact: true }).waitFor();
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('stitchcall-config')));
  const foot = text => page.locator('.fx-foot', { hasText: text }).waitFor({ timeout: 8000 });
  const press = (name, options = {}) => page.getByRole('button', { name, exact: true, ...options }).first().click();
  const shot = name => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
  return { page, saved, foot, press, shot };
}

test('run, save a value, insert it in a later step, check it and run again', async t => {
  const { page, saved, foot, press, shot } = await open(t, flow());
  await shot('1-ready');
  await press('Run flow');
  await foot('3 of 3 steps passed');
  await page.locator('[data-key=step-order]').click();
  const id = page.locator('.fx-pane').nth(1).locator('div', { hasText: /^id42/ }).last();
  await id.getByRole('button', { name: 'Save' }).click();
  await page.locator('.fx-pane').nth(1).locator('div', { hasText: /^stateopen/ }).last().getByRole('button', { name: 'Check' }).click();
  await page.locator('[data-key=step-read]').click();
  await page.getByRole('button', { name: 'Insert id' }).click();
  assert.equal(await page.locator('[data-key=url]').inputValue(), '/orders/{id}');
  assert.equal((await saved()).nodes[2].url, '/orders/{{ .captures.id }}');
  await page.getByText('goes to step 3').waitFor();
  seen.length = 0;
  await press('Run flow');
  await foot('3 of 3 steps passed');
  assert.deepEqual(seen.map(item => item.url), ['/login', '/orders', '/orders/42']);
  assert.deepEqual(JSON.parse(seen[0].body), { user: 'qa', tries: 2 });
  assert.deepEqual(JSON.parse(seen[1].body), { shop: 'A1' });
  await page.locator('[data-key=step-order]').click();
  await shot('2-passed');

  // A wrong expectation stops the flow, names the step and shows what came back.
  await page.getByLabel('Expected value').nth(1).fill('closed');
  await press('Run flow');
  await foot('Stopped at "Create order"');
  await page.getByText('Failed: got open').waitFor();
  await shot('3-failed');
  await press('Switch between light and dark');
  await shot('4-failed-dark');

  // Renaming a saved value keeps the later step working.
  await page.getByLabel('Saved name').fill('orderId');
  await page.getByLabel('Saved name').press('Tab');
  assert.equal((await saved()).nodes[2].url, '/orders/{{ .captures.orderId }}');
});

test('typing keeps focus and values keep their type', async t => {
  const { page, saved, press } = await open(t, flow());
  await page.locator('[data-key=body-1-v]').click();
  await page.keyboard.press('End');
  await page.keyboard.type('50');
  assert.equal((await saved()).nodes[0].body.tries, 250);
  await page.locator('[data-key=name]').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' first');
  assert.equal((await saved()).nodes[0].name, 'Log in first');
  await press('Add row');
  await page.keyboard.type('note');
  await page.locator('[data-key=body-2-v]').fill('hello');
  assert.deepEqual((await saved()).nodes[0].body, { user: 'qa', tries: 250, note: 'hello' });
  await press('Edit as text');
  await page.getByLabel('Body').fill('plain words');
  assert.equal((await saved()).nodes[0].body, 'plain words');
});

test('steps can be added, copied, moved and deleted', async t => {
  const { page, saved, press } = await open(t, flow());
  await press('Duplicate');
  await press('Move down');
  await press('Add a step');
  await press('Delete');
  const nodes = (await saved()).nodes;
  assert.deepEqual(nodes.map(node => node.id), ['login', 'order', 'loginCopy', 'read']);
  await press('Add from template');
  await page.getByRole('button', { name: /^Bearer Token/ }).first().click();
  const next = await saved();
  assert.equal(next.nodes.length, 5);
  assert.ok('apiPassword' in next.variables);
});

test('questions, conditions, single steps, run to here and stop', async t => {
  const config = flow();
  config.nodes[0].userPrompts = { code: 'Your code' };
  config.nodes[1].headers = { 'X-Code': '{{ .input.code }}' };
  config.nodes[2].conditions = [{ node: 'login', field: '.user.id', equals: 8 }];
  const { page, foot, press } = await open(t, config);
  await press('Run flow');
  await page.getByLabel('Your code').fill('9911');
  await press('Continue');
  await foot('2 of 3 steps passed');
  await foot('1 step skipped');
  assert.equal(seen[1].headers['x-code'], '9911');

  await press('Step through');
  await page.getByLabel('Your code').fill('77');
  await press('Continue');
  await foot('1 of 3 steps done');
  await press('Next step');
  await foot('2 of 3 steps done');
  assert.equal(seen.at(-1).headers['x-code'], '77');
  await press('End stepping');

  seen.length = 0;
  await page.locator('[data-key=step-login]').click();
  await press('Run to here');
  await page.getByLabel('Your code').fill('1');
  await press('Continue');
  await foot('1 of 3 steps passed');
  assert.equal(seen.length, 1);

  await press('Run flow');
  await page.getByLabel('Your code').waitFor();
  await page.locator('dialog').getByRole('button', { name: 'Stop' }).click();
  await foot('Stopped');
});

test('stop ends a slow request without running later steps', async t => {
  const config = flow();
  config.nodes[0] = { id: 'slow', name: 'Slow', method: 'GET', url: '/slow' };
  const { page, foot, press } = await open(t, config);
  await press('Run flow');
  await page.getByText('Running', { exact: true }).first().waitFor();
  await press('Stop');
  await foot('Later steps did not run');
  await new Promise(resolve => setTimeout(resolve, 3500));
  assert.deepEqual(seen.map(item => item.url), ['/slow']);
});

test('file menu, headers, defaults, variables and JSON', async t => {
  const { page, saved, foot, press, shot } = await open(t, flow());
  await page.locator('.fx-file summary').click();
  await page.getByLabel('File name').fill('shop flow');
  await page.getByLabel('File name').press('Enter');
  const download = page.waitForEvent('download');
  await press('Download file');
  assert.equal((await download).suggestedFilename(), 'shop flow.json');
  await press('Check config');
  await foot('Config is valid');
  await page.locator('.fx-file summary').click();
  await press('Run flow');
  await foot('3 of 3 steps passed');
  await press('Show headers');
  await page.locator('.fx-pane').nth(1).locator('div', { hasText: /^x-tracetrace-1/ }).last().getByRole('button', { name: 'Save' }).click();
  assert.deepEqual((await saved()).nodes[0].captures, [{ name: 'x_trace', from: 'header', header: 'x-trace' }]);
  await press('Options');
  await shot('5-options');
  await press('Defaults');
  await page.getByLabel('Expected status').fill('200');
  await shot('6-defaults');
  await press('Run flow');
  await foot('3 of 3 steps passed');
  await press('Variables');
  await press('Add variable');
  await page.keyboard.type('city');
  await page.getByLabel('Value').nth(1).fill('Lahore');
  assert.equal((await saved()).variables.city, 'Lahore');
  await press('JSON');
  assert.deepEqual(JSON.parse(await page.locator('pre').innerText()), await saved());
});

test('markup in names and responses is shown as text, and a phone has no sideways scroll', async t => {
  const config = flow();
  config.nodes[0].name = '<img src=x onerror=window.bad=1>';
  config.nodes[0].importNotes = [{ status: 'notConverted', reason: 'Loops are not supported.', source: 'for (;;) {}' }];
  const { page, foot, press, shot } = await open(t, config, { width: 375, height: 812 });
  await press('Run flow');
  await foot('3 of 3 steps passed');
  assert.equal(await page.evaluate(() => window.bad), undefined);
  for (const view of ['Flow', 'Variables', 'Defaults', 'JSON']) {
    await press(view);
    const [content, width] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert.ok(content <= width, `${view}: ${content} > ${width}`);
  }
  await press('Flow');
  await shot('7-phone');
});
