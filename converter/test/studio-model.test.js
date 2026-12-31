'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../studio/model.js');

const flow = () => ({
  variables: { shop: 'A1', token: 'fixed' },
  defaults: { baseUrl: 'http://x' },
  nodes: [
    { id: 'login', method: 'POST', url: '/login', captures: [{ name: 'token', from: 'body', path: '.t' }] },
    { id: 'order', method: 'POST', url: '/o/{{ .captures.token }}/{{ .vars.shop }}', headers: { A: '{{ .captures.token }}' } }
  ]
});

test('names shown on screen turn back into the same placeholders', async () => {
  const { friendly, real } = await load();
  for (const value of ['/a/{{ .captures.token }}', '{{ .vars.shop }}', '{{ .vars.token }}', '{{ .responses.login.user.id }}',
    '{{ .responses.login[0].id }}', '{{ .input.code }}', '{{ $guid }}', '{{ .captures.gone }}', '/plain/{other}', '{{$randomInt}}']) {
    assert.equal(real(friendly(value, flow()), flow()), value);
  }
  assert.equal(friendly('/{{ .captures.token }}/{{ .vars.shop }}/{{ .vars.token }}', flow()), '/{token}/{shop}/{vars.token}');
});

test('body values keep their type through the text fields', async () => {
  const { toRows, fromRows } = await load();
  const body = { n: 2, s: '2', b: true, bs: 'true', nul: null, list: [1, { a: '{{ .vars.shop }}' }], t: 'hi "there"', e: '', ref: '{{ .captures.token }}' };
  assert.deepEqual(fromRows(toRows(body, flow()), flow()), body);
  assert.deepEqual(fromRows([{ k: 'a', v: '007' }, { k: 'b', v: '12345678901234567890' }, { k: '', v: 'x' }], flow()), { a: '007', b: '12345678901234567890' });
});

test('renaming a saved value updates every use of it', async () => {
  const { renameSaved } = await load();
  const config = flow();
  assert.equal(renameSaved(config, 'token', 'session'), '');
  assert.equal(config.nodes[0].captures[0].name, 'session');
  assert.equal(config.nodes[1].url, '/o/{{ .captures.session }}/{{ .vars.shop }}');
  assert.equal(config.nodes[1].headers.A, '{{ .captures.session }}');
  assert.match(renameSaved(config, 'session', 'a b'), /letters/);
});

test('a value used before it is saved is reported', async () => {
  const { missingNames } = await load();
  const config = flow();
  assert.deepEqual(missingNames(config, 1), []);
  config.nodes.reverse();
  assert.deepEqual(missingNames(config, 0), ['token']);
});

test('response fields use paths the engine can read', async () => {
  const { responseFields, fieldLabel, lastPart } = await load();
  const { extractValue } = require('../../engine/lib/utils');
  for (const body of [{ id: 1, a: { b: [{ c: 'x' }] }, 'bad.key': 1, empty: [] }, [{ id: 5, o: { p: null } }], [[1, 2]], 'plain', 0]) {
    const fields = responseFields(body);
    assert.ok(fields.length);
    for (const { path, value } of fields) assert.deepEqual(extractValue(body, path, true), value, path);
  }
  assert.equal(fieldLabel('.[0].title'), 'title');
  assert.equal(lastPart('.a.b[0]'), 'b');
});

test('checks survive a trip through the rows, including two in one rule', async () => {
  const { checkRows, setCheck, removeCheck } = await load();
  const rules = [{ httpStatusCodeIn: [200, 201] }, { jsonpath: '.id', equals: 7, type: 'number' }, { jsonpath: '.n', greaterThan: 1, lessThan: 9 },
    { header: 'X', contains: 'a' }, { responseTimeLessThan: 500 }, { jsonpath: '.x', exists: false }, { jsonpath: '.y' }];
  const rows = checkRows(rules);
  assert.deepEqual(rows.map(row => row.op), ['equals', 'equals', 'greaterThan', 'lessThan', 'contains', 'lessThan', 'missing', 'exists']);
  assert.deepEqual(setCheck(rules[0], rows[0], 'equals', '204', flow()), { httpStatusCode: 204 });
  assert.equal(setCheck(rules[0], rows[0], 'equals', 'abc', flow()), null);
  assert.deepEqual(setCheck(rules[1], rows[1], 'equals', 'abc', flow()), { jsonpath: '.id', equals: 'abc' });
  assert.deepEqual(setCheck(rules[1], rows[1], 'exists', '', flow()), { jsonpath: '.id', exists: true });
  assert.deepEqual(removeCheck(rules, rows[2])[2], { jsonpath: '.n', lessThan: 9 });
  assert.equal(removeCheck(rules, rows[1]).length, 6);
});

test('a step with its own status is not also held to the default status', async () => {
  const { setDefaultStatus, defaultStatus } = await load();
  const { mergeWithDefaults } = require('../../engine/lib/executor');
  const config = flow();
  config.defaults.validations = [{ responseTimeLessThan: 900 }];
  config.nodes[0].validations = [{ httpStatusCode: 201 }];
  assert.equal(setDefaultStatus(config, '200'), true);
  assert.equal(defaultStatus(config), 200);
  assert.deepEqual(mergeWithDefaults(config.nodes[0], config.defaults).validations, [{ responseTimeLessThan: 900 }, { httpStatusCode: 201 }]);
  assert.deepEqual(mergeWithDefaults(config.nodes[1], config.defaults).validations, [{ httpStatusCode: 200 }, { responseTimeLessThan: 900 }]);
  assert.equal(setDefaultStatus(config, '9'), false);
});

test('server events split across chunks are read once each', async () => {
  const { eventReader } = await load();
  const seen = [];
  const feed = eventReader((event, data) => seen.push([event, data.n]));
  for (const part of ['event: st', 'ep\ndata: {"n":1}\n', '\nevent: end\ndata: {"n":2}\n\n']) feed(part);
  assert.deepEqual(seen, [['step', 1], ['end', 2]]);
});
