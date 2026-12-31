'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { analyzeScript } = require('..');

/** Analyses a test script and returns its only item. */
function one(code, scriptType = 'test') {
  const items = analyzeScript(code, scriptType);
  assert.equal(items.length, 1, 'expected one item for: ' + code + '\n' + JSON.stringify(items, null, 1));
  return items[0];
}
const rules = item => item.effects.map(effect => effect.rule || { [effect.name]: effect.value });

const CONVERTED = [
  ['pm.response.to.have.status(200);', [{ httpStatusCode: 200 }]],
  ['pm.response.to.have.status(201).or.status(419);', [{ httpStatusCodeIn: [201, 419] }]],
  ['pm.expect(pm.response.code).to.eql(204);', [{ httpStatusCode: 204 }]],
  ['pm.expect(pm.response.code).to.equal(200)', [{ httpStatusCode: 200 }]],
  ['pm.expect(pm.response.code).to.be.oneOf([200, 201]);', [{ httpStatusCodeIn: [200, 201] }]],
  ['tests["ok"] = responseCode.code === 200;', [{ httpStatusCode: 200 }]],
  ['pm.expect(pm.response.responseTime).to.be.below(500);', [{ responseTimeLessThan: 500 }]],
  ['pm.expect(pm.response.responseTime).to.be.at.most(500);', [{ responseTimeLessThan: 501 }]],
  ['pm.response.to.have.header("Content-Type");', [{ header: 'Content-Type', exists: true }]],
  ['pm.response.to.not.have.header("X-Debug");', [{ header: 'X-Debug', exists: false }]],
  ['pm.response.to.have.header("X-Mode", "test");', [{ header: 'X-Mode', equals: 'test' }]],
  ['pm.expect(pm.response.headers.get("Content-Type")).to.include("json");', [{ header: 'Content-Type', contains: 'json' }]],
  ['pm.expect(pm.response.headers.get("X-A")).to.eql("1");', [{ header: 'X-A', equals: '1' }]],
  ['pm.expect(postman.getResponseHeader("X-A")).to.exist;', [{ header: 'X-A', exists: true }]],
  ['pm.expect(pm.response.json().id).to.eql(7);', [{ jsonpath: '.id', equals: 7, type: 'number' }]],
  ['pm.expect(pm.response.json().a.b[0].c).to.equal("x");', [{ jsonpath: '.a.b[0].c', equals: 'x' }]],
  ['pm.expect(pm.response.json()["user-name"]).to.eql("x");', [{ jsonpath: '.user-name', equals: 'x' }]],
  ['pm.expect(pm.response.json()[0].id).to.eql(1);', [{ jsonpath: '.[0].id', equals: 1, type: 'number' }]],
  ['pm.expect(pm.response.json().id).to.not.eql(0);', [{ jsonpath: '.id', notEquals: 0 }]],
  ['pm.expect(pm.response.json().id).to.exist;', [{ jsonpath: '.id', exists: true }]],
  ['pm.expect(pm.response.json().id).to.not.exist;', [{ jsonpath: '.id', exists: false }]],
  ['pm.expect(pm.response.json().id).to.not.be.undefined;', [{ jsonpath: '.id', exists: true }]],
  ['pm.expect(pm.response.json().active).to.be.true;', [{ jsonpath: '.active', equals: true, type: 'boolean' }]],
  ['pm.expect(pm.response.json().gone).to.eql(null);', [{ jsonpath: '.gone', type: 'null' }]],
  ['pm.expect(pm.response.json().gone).to.be.null;', [{ jsonpath: '.gone', type: 'null' }]],
  ['pm.expect(pm.response.json().n).to.be.above(1);', [{ jsonpath: '.n', greaterThan: 1 }]],
  ['pm.expect(pm.response.json().n).to.be.below(9);', [{ jsonpath: '.n', lessThan: 9 }]],
  ['pm.expect(pm.response.json().n).to.be.at.least(1);', [{ jsonpath: '.n', greaterThanOrEqual: 1 }]],
  ['pm.expect(pm.response.json().n).to.be.at.most(9);', [{ jsonpath: '.n', lessThanOrEqual: 9 }]],
  ['pm.expect(pm.response.json().n).to.be.above(1).and.below(9);', [{ jsonpath: '.n', greaterThan: 1 }, { jsonpath: '.n', lessThan: 9 }]],
  ['pm.expect(pm.response.json().name).to.be.a("string");', [{ jsonpath: '.name', type: 'string' }]],
  ['pm.expect(pm.response.json()).to.be.an("array");', [{ jsonpath: '.', type: 'array' }]],
  ['pm.expect(pm.response.json().name).to.include("Ali");', [{ jsonpath: '.name', contains: 'Ali' }]],
  ['pm.expect(pm.response.json().list).to.have.lengthOf(3);', [{ jsonpath: '.list | length', equals: 3 }]],
  ['pm.expect(pm.response.json().list.length).to.be.above(0);', [{ jsonpath: '.list | length', greaterThan: 0 }]],
  ['pm.expect(pm.response.json().list).to.have.length.above(2);', [{ jsonpath: '.list | length', greaterThan: 2 }]],
  ['pm.expect(pm.response.json()).to.have.property("id");', [{ jsonpath: '.id', exists: true }]],
  ['pm.expect(pm.response.json().user).to.have.property("role", "admin");', [{ jsonpath: '.user.role', equals: 'admin' }]],
  ['pm.response.to.have.jsonBody("data.id");', [{ jsonpath: '.data.id', exists: true }]],
  ['pm.environment.set("t", pm.response.json().token);', [{ name: 't', from: 'body', path: '.token' }]],
  ['pm.collectionVariables.set("t", pm.response.json().a.token);', [{ name: 't', from: 'body', path: '.a.token' }]],
  ['pm.globals.set("t", pm.response.json().token);', [{ name: 't', from: 'body', path: '.token' }]],
  ['pm.variables.set("t", pm.response.json().token);', [{ name: 't', from: 'body', path: '.token' }]],
  ['postman.setEnvironmentVariable("t", JSON.parse(responseBody).token);', [{ name: 't', from: 'body', path: '.token' }]],
  ['pm.environment.set("r", pm.response.headers.get("X-Request-Id"));', [{ name: 'r', from: 'header', header: 'X-Request-Id' }]],
  ['pm.environment.set("s", pm.response.code);', [{ name: 's', from: 'status' }]]
];

for (const [code, expected] of CONVERTED) {
  test('converts: ' + code, () => {
    const item = one(code);
    assert.equal(item.status, 'converted', item.reason);
    assert.deepEqual(rules(item), expected);
    assert.ok(item.reason.length > 10);
  });
}

const NOT_CONVERTED = [
  'pm.sendRequest("https://example.invalid", () => {});',
  'postman.setNextRequest("Login");',
  'pm.execution.setNextRequest(null);',
  'pm.environment.set("sig", CryptoJS.MD5("x").toString());',
  'pm.environment.set("when", new Date().toISOString());',
  'pm.environment.set("all", pm.response.json());',
  'pm.environment.set("copy", pm.environment.get("other"));',
  'pm.environment.set(name, pm.response.json().id);',
  'pm.environment.unset("token");',
  'pm.response.to.be.ok;',
  'pm.response.to.have.status("OK");',
  'pm.response.to.not.have.status(500);',
  'pm.expect(pm.response.json().list).to.be.empty;',
  'pm.expect(pm.response.json().id).to.be.ok;',
  'pm.expect(pm.response.json().o).to.eql({ a: 1 });',
  'pm.expect(pm.response.json().n).to.not.be.above(3);',
  'pm.expect(pm.response.json().name).to.match(/^A/);',
  'pm.expect(pm.response.text()).to.include("hello");',
  'pm.expect(pm.response.json()["a.b"]).to.eql(1);',
  'pm.expect(someFunction()).to.eql(1);',
  'for (let i = 0; i < 3; i++) { pm.environment.set("x", pm.response.json().id); }',
  'while (true) {}',
  'try { pm.environment.set("x", pm.response.json().id); } catch (e) {}',
  'function helper() { return 1; }',
  'eval("pm.environment.set(\'x\', 1)");',
  'require("child_process").exec("calc");',
  'pm.request.headers.add({ key: "X-A", value: "1" });'
];

for (const code of NOT_CONVERTED) {
  test('flags, never converts: ' + code, () => {
    const items = analyzeScript(code, 'test');
    assert.ok(items.length >= 1);
    for (const item of items) {
      assert.notEqual(item.status, 'converted', JSON.stringify(item));
      assert.notEqual(item.status, 'partial', JSON.stringify(item));
      assert.deepEqual(item.effects, []);
    }
    assert.ok(items.some(item => item.status === 'notConverted'));
  });
}

test('pm.test wrappers are looked inside, not reported themselves', () => {
  const items = analyzeScript('pm.test("a", function () {\n  pm.response.to.have.status(200);\n  pm.expect(pm.response.json().id).to.exist;\n});', 'test');
  assert.deepEqual(items.map(item => [item.line, item.status]), [[2, 'converted'], [3, 'converted']]);
});

test('helper variables are followed', () => {
  const items = analyzeScript('const { data } = pm.response.json();\nlet user = data.user;\npm.environment.set("uid", user.id);', 'test');
  assert.deepEqual(items.map(item => item.status), ['ignored', 'ignored', 'converted']);
  assert.deepEqual(items[2].effects[0].rule, { name: 'uid', from: 'body', path: '.data.user.id' });
});

test('a value computed in JavaScript poisons the lines that use it', () => {
  const items = analyzeScript('const id = pm.response.json().id * 2;\npm.environment.set("id", id);', 'test');
  assert.deepEqual(items.map(item => item.status), ['notConverted', 'notConverted']);
});

test('capture inside a status condition gets whenStatus', () => {
  const items = analyzeScript('if (pm.response.code === 201) {\n  pm.environment.set("id", pm.response.json().id);\n}', 'test');
  assert.equal(items.length, 1);
  assert.equal(items[0].status, 'converted');
  assert.deepEqual(items[0].effects[0].rule, { name: 'id', from: 'body', path: '.id', whenStatus: 201 });
});

const UNSUPPORTED_GUARDS = [
  'if (pm.response.json().id) { pm.environment.set("id", pm.response.json().id); }',
  'const j = pm.response.json();\nif (j.token) { pm.environment.set("token", j.token); }',
  'if (pm.response.headers.get("X-A")) { pm.environment.set("a", pm.response.headers.get("X-A")); }',
  'if (pm.response.json().id !== undefined) { pm.environment.set("id", pm.response.json().id); }',
  'if (pm.response.code !== 500) { pm.environment.set("id", pm.response.json().id); }',
  'if (pm.response.code === 200 && pm.response.json().ok) { pm.environment.set("id", pm.response.json().id); }',
  'if (pm.response.json().other) { pm.environment.set("id", pm.response.json().id); }',
  'if (pm.environment.get("mode") === "x") { pm.environment.set("id", pm.response.json().id); }',
  'if (pm.response.code === 200) {} else { pm.environment.set("id", pm.response.json().id); }',
  'if (pm.response.code === 200) { if (pm.response.code === 200) { pm.environment.set("id", pm.response.json().id); } }',
  'if (pm.response.code === 200) { pm.response.to.have.header("X-A"); }'
];

for (const code of UNSUPPORTED_GUARDS) {
  test('unsupported condition never creates a capture or check: ' + code, () => {
    const items = analyzeScript(code, 'test');
    assert.ok(items.length >= 1);
    for (const item of items) {
      assert.deepEqual(item.effects, [], JSON.stringify(item));
      assert.notEqual(item.status, 'partial');
      assert.notEqual(item.status, 'converted');
    }
    assert.ok(items.some(item => item.status === 'notConverted' && /Runs only when/.test(item.reason)));
  });
}

test('pre-request header with a fixed or variable value is converted', () => {
  const fixed = one('pm.request.headers.add({ key: "X-Api", value: "v1" });', 'prerequest');
  assert.deepEqual(fixed.effects, [{ type: 'header', name: 'X-Api', value: 'v1' }]);
  const variable = one('pm.request.headers.upsert({ key: "Authorization", value: "Bearer " + pm.environment.get("token") });', 'prerequest');
  assert.deepEqual(variable.effects, [{ type: 'header', name: 'Authorization', value: 'Bearer {{token}}' }]);
  const template = one('pm.request.headers.add({ key: "X-T", value: `t-${pm.variables.get("tenant")}` });', 'prerequest');
  assert.deepEqual(template.effects, [{ type: 'header', name: 'X-T', value: 't-{{tenant}}' }]);
});

test('pre-request header with a computed value is flagged', () => {
  const item = one('pm.request.headers.add({ key: "X-Sig", value: CryptoJS.HmacSHA256(a, b).toString() });', 'prerequest');
  assert.equal(item.status, 'notConverted');
  assert.equal(item.kind, 'setHeader');
});

test('a pre-request script cannot capture from a response', () => {
  const item = one('pm.environment.set("x", pm.response.json().id);', 'prerequest');
  assert.equal(item.status, 'notConverted');
});

test('fixed value set is partial and carries a variable effect', () => {
  const item = one('pm.environment.set("mode", "test");');
  assert.equal(item.status, 'partial');
  assert.deepEqual(item.effects, [{ type: 'variable', name: 'mode', value: 'test' }]);
});

test('comparing with a variable is partial and keeps a placeholder', () => {
  const item = one('pm.expect(pm.response.json().id).to.eql(pm.environment.get("orderId"));');
  assert.equal(item.status, 'partial');
  assert.deepEqual(rules(item), [{ jsonpath: '.id', equals: '{{orderId}}' }]);
});

test('console output and empty tests are ignored', () => {
  assert.equal(one('console.log("hi");').status, 'ignored');
  assert.equal(one('pm.test("nothing", function () {});').status, 'ignored');
});

test('a script that is not JavaScript is reported, not thrown', () => {
  const item = one('this is ((( not javascript');
  assert.equal(item.status, 'notConverted');
  assert.match(item.reason, /could not be read as JavaScript/);
});

test('empty input gives no items', () => {
  assert.deepEqual(analyzeScript('', 'test'), []);
  assert.deepEqual(analyzeScript('   \n// just a comment\n', 'test'), []);
  assert.deepEqual(analyzeScript(undefined, 'test'), []);
});

test('script text is never executed', () => {
  globalThis.__stitchcall_ran = false;
  analyzeScript('globalThis.__stitchcall_ran = true; process.exit(9); (function(){ globalThis.__stitchcall_ran = true; })();', 'test');
  analyzeScript('pm.test("x", () => { globalThis.__stitchcall_ran = true; });', 'test');
  assert.equal(globalThis.__stitchcall_ran, false);
  delete globalThis.__stitchcall_ran;
});

test('every item has a line, source, status, kind and plain-English reason', () => {
  const code = 'pm.response.to.have.status(200);\nfoo();\nconsole.log(1);\nconst x = 1;\nif (a) { b(); }';
  for (const item of analyzeScript(code, 'test')) {
    assert.ok(Number.isInteger(item.line) && item.line >= 1);
    assert.ok(typeof item.source === 'string' && item.source.length > 0);
    assert.ok(['converted', 'partial', 'notConverted', 'ignored'].includes(item.status));
    assert.ok(['capture', 'statusCheck', 'fieldCheck', 'headerCheck', 'responseTimeCheck', 'setHeader', 'setVariable', 'other'].includes(item.kind));
    assert.ok(item.reason.length > 10);
    assert.ok(Array.isArray(item.effects));
  }
});

test('very long statements are clipped in the report', () => {
  const item = one('pm.sendRequest("' + 'x'.repeat(5000) + '");');
  assert.ok(item.source.length < 500);
});
