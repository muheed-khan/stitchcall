'use strict';

/**
 * Reads one Postman script and classifies every statement.
 *
 * The script is only ever parsed into a syntax tree. It is never executed,
 * evaluated or required, so script text stays inert.
 *
 * analyzeScript(code, scriptType) returns a list of items:
 *   { line, source, status, kind, reason, effects }
 * where effects is a list of
 *   { type: 'validation', rule }
 *   { type: 'capture', rule }
 *   { type: 'header', name, value }
 *   { type: 'variable', name, value }
 */

const acorn = require('acorn');

const MAX_SOURCE = 400;
const UNKNOWN = Object.freeze({ kind: 'unknown' });

const VARIABLE_STORES = new Set(['environment', 'collectionVariables', 'globals', 'variables']);
const LEGACY_SETTERS = new Set(['setEnvironmentVariable', 'setGlobalVariable']);
const LEGACY_GETTERS = new Set(['getEnvironmentVariable', 'getGlobalVariable']);

// Chai words that only make a sentence read well.
const CHAIN_WORDS = new Set([
  'to', 'be', 'been', 'is', 'that', 'which', 'and', 'has', 'have', 'with', 'at', 'of',
  'same', 'but', 'does', 'still', 'also', 'deep', 'an', 'a', 'include', 'contain',
  'includes', 'contains', 'itself'
]);

const TYPE_NAMES = new Set(['string', 'number', 'boolean', 'object', 'array', 'null']);

function analyzeScript(code, scriptType) {
  const items = [];
  if (typeof code !== 'string' || !code.trim()) return items;

  let ast;
  try {
    ast = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      locations: true,
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      allowHashBang: true
    });
  } catch (error) {
    items.push({
      line: (error.loc && error.loc.line) || 1,
      source: clip(code),
      status: 'notConverted',
      kind: 'other',
      reason: 'This script could not be read as JavaScript (' + String(error.message).replace(/\s*\(\d+:\d+\)$/, '') + '), so none of it was converted.',
      effects: []
    });
    return items;
  }

  const ctx = { code, scriptType, items, scope: new Map(), guard: null };
  walkStatements(ast.body, ctx);
  return items;
}

/* ------------------------------------------------------------------ */
/* Statement walking                                                    */
/* ------------------------------------------------------------------ */

function walkStatements(statements, ctx) {
  for (const statement of statements) walkStatement(statement, ctx);
}

function walkStatement(node, ctx) {
  switch (node.type) {
    case 'EmptyStatement':
      return;
    case 'BlockStatement':
      return walkStatements(node.body, ctx);
    case 'ExpressionStatement':
      return handleExpression(node.expression, node, ctx);
    case 'VariableDeclaration':
      return handleDeclaration(node, ctx);
    case 'IfStatement':
      return handleIf(node, ctx);
    case 'FunctionDeclaration':
      return emit(ctx, node, 'notConverted', 'other', 'Defines a JavaScript helper function. Flows have no place for custom code.');
    case 'ForStatement':
    case 'ForInStatement':
    case 'ForOfStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
      return emit(ctx, node, 'notConverted', 'other', 'A loop written in JavaScript. Everything inside it was left out.');
    case 'TryStatement':
      return emit(ctx, node, 'notConverted', 'other', 'A try/catch block. Everything inside it was left out.');
    case 'SwitchStatement':
      return emit(ctx, node, 'notConverted', 'other', 'A switch block. Everything inside it was left out.');
    case 'ReturnStatement':
    case 'ThrowStatement':
      return emit(ctx, node, 'notConverted', 'other', 'Stops the script early. Flows cannot do this from a script line.');
    default:
      return emit(ctx, node, 'notConverted', 'other', 'This kind of JavaScript statement has no no-code equivalent.');
  }
}

function handleDeclaration(node, ctx) {
  let allKnown = true;
  for (const declarator of node.declarations) {
    const value = declarator.init ? describe(declarator.init, ctx.scope) : { kind: 'literal', value: undefined };
    if (declarator.id.type === 'Identifier') {
      ctx.scope.set(declarator.id.name, value);
      if (value.kind === 'unknown') allKnown = false;
    } else if (declarator.id.type === 'ObjectPattern') {
      for (const property of declarator.id.properties) {
        const simple = property.type === 'Property' && !property.computed &&
          property.key.type === 'Identifier' && property.value.type === 'Identifier';
        if (simple && value.kind === 'body') {
          ctx.scope.set(property.value.name, { kind: 'body', path: value.path + '.' + property.key.name });
        } else {
          allKnown = false;
          if (property.value && property.value.type === 'Identifier') ctx.scope.set(property.value.name, UNKNOWN);
        }
      }
    } else {
      allKnown = false;
    }
  }
  if (allKnown) {
    emit(ctx, node, 'ignored', 'other', 'Helper line. It only gives a short name to a value that later lines use.');
  } else {
    emit(ctx, node, 'notConverted', 'other', 'Works out a value with JavaScript. Flows cannot run custom code, so lines that depend on this value are also listed as not converted.');
  }
}

function handleIf(node, ctx) {
  const conditionText = clip(ctx.code.slice(node.test.start, node.test.end), 120);
  let guard;
  if (ctx.guard) {
    guard = { other: conditionText };
  } else {
    // Only an exact status comparison may guard a capture.
    // Every other condition, including "if (json.token)", is left unconverted.
    const status = statusEquality(node.test, ctx.scope);
    guard = status !== null ? { whenStatus: status, text: conditionText } : { other: conditionText };
  }

  const before = ctx.items.length;
  const outer = ctx.guard;
  ctx.guard = guard;
  walkStatement(node.consequent, ctx);
  if (node.alternate) {
    ctx.guard = { other: 'the "else" side of: ' + conditionText };
    walkStatement(node.alternate, ctx);
  }
  ctx.guard = outer;

  if (ctx.items.length === before) {
    emit(ctx, node, 'ignored', 'other', 'An "if" block with nothing inside it.');
  }
}

/** Returns the status number for `pm.response.code === 201`, otherwise null. */
function statusEquality(test, scope) {
  if (test.type !== 'BinaryExpression' || (test.operator !== '===' && test.operator !== '==')) return null;
  const left = describe(test.left, scope);
  const right = describe(test.right, scope);
  const pick = (a, b) => (a.kind === 'status' && b.kind === 'literal' && Number.isInteger(b.value) ? b.value : null);
  const value = pick(left, right);
  return value !== null ? value : pick(right, left);
}

/* ------------------------------------------------------------------ */
/* Expression statements                                                */
/* ------------------------------------------------------------------ */

function handleExpression(expression, statement, ctx) {
  while (expression.type === 'AwaitExpression' || expression.type === 'ParenthesizedExpression') {
    expression = expression.argument || expression.expression;
  }

  if (expression.type === 'AssignmentExpression') return handleAssignment(expression, statement, ctx);

  if (expression.type !== 'CallExpression' && expression.type !== 'MemberExpression') {
    return emit(ctx, statement, 'notConverted', 'other', 'This JavaScript line has no no-code equivalent.');
  }

  const { root, segments } = flatten(expression);
  const rootName = root.type === 'Identifier' ? root.name : null;
  const first = segments[0];

  if (rootName === 'console') {
    return emit(ctx, statement, 'ignored', 'other', 'Prints to the Postman console. It does not change the test.');
  }

  if (rootName === 'postman' && first) {
    if (LEGACY_SETTERS.has(first.name) && first.args) return handleSet(first.args, statement, ctx);
    if (first.name === 'setNextRequest') return emit(ctx, statement, 'notConverted', 'other', 'Jumps to a different request. Flows run steps in order; use a step condition instead.');
    return emit(ctx, statement, 'notConverted', 'other', 'Uses the old "postman" script commands in a way that has no no-code equivalent.');
  }

  if (rootName !== 'pm' || !first) {
    return emit(ctx, statement, 'notConverted', 'other', 'Runs custom JavaScript. Flows cannot run custom code.');
  }

  if (first.name === 'test') return handleTest(segments, statement, ctx);
  if (first.name === 'expect' && first.args) return handleExpect(segments, statement, ctx);
  if (first.name === 'response') return handleResponseAssertion(segments.slice(1), statement, ctx);

  if (VARIABLE_STORES.has(first.name)) {
    const action = segments[1];
    if (action && action.name === 'set' && action.args && segments.length === 2) return handleSet(action.args, statement, ctx);
    if (action && action.name === 'get') return emit(ctx, statement, 'ignored', 'other', 'Reads a variable and does nothing with it.');
    if (action && (action.name === 'unset' || action.name === 'clear')) {
      return emit(ctx, statement, 'notConverted', 'setVariable', 'Deletes a saved variable. Flows keep saved values until the run ends.');
    }
    return emit(ctx, statement, 'notConverted', 'setVariable', 'Uses Postman variables in a way that has no no-code equivalent.');
  }

  if (first.name === 'request') return handleRequestChange(segments, statement, ctx);

  if (first.name === 'sendRequest') {
    return emit(ctx, statement, 'notConverted', 'other', 'Sends an extra request from inside a script. Add it to the flow as its own step.');
  }
  if (first.name === 'execution' || first.name === 'setNextRequest') {
    return emit(ctx, statement, 'notConverted', 'other', 'Changes which request runs next. Flows run steps in order; use a step condition instead.');
  }
  return emit(ctx, statement, 'notConverted', 'other', 'This Postman script command has no no-code equivalent yet.');
}

function handleAssignment(expression, statement, ctx) {
  const left = expression.left;
  if (left.type === 'Identifier') {
    const value = expression.operator === '=' ? describe(expression.right, ctx.scope) : UNKNOWN;
    ctx.scope.set(left.name, value);
    if (value.kind !== 'unknown') {
      return emit(ctx, statement, 'ignored', 'other', 'Helper line. It only gives a short name to a value that later lines use.');
    }
    return emit(ctx, statement, 'notConverted', 'other', 'Works out a value with JavaScript. Flows cannot run custom code.');
  }

  // Old style: tests["Status is 200"] = responseCode.code === 200;
  if (left.type === 'MemberExpression' && left.object.type === 'Identifier' && left.object.name === 'tests') {
    const status = statusEquality(expression.right, ctx.scope);
    if (status !== null) {
      return emit(ctx, statement, 'converted', 'statusCheck', 'Checks that the status is ' + status + '.', [
        { type: 'validation', rule: { httpStatusCode: status } }
      ]);
    }
    return emit(ctx, statement, 'notConverted', 'other', 'An old-style tests[...] check whose condition is custom JavaScript.');
  }
  return emit(ctx, statement, 'notConverted', 'other', 'Changes a value with JavaScript. Flows cannot run custom code.');
}

function handleTest(segments, statement, ctx) {
  const call = segments[0];
  if (segments.length > 1) {
    if (segments[1].name === 'skip') return emit(ctx, statement, 'ignored', 'other', 'A test that Postman was told to skip.');
    return emit(ctx, statement, 'notConverted', 'other', 'This form of pm.test has no no-code equivalent.');
  }
  const callback = call.args && call.args[1];
  const isFunction = callback && (callback.type === 'FunctionExpression' || callback.type === 'ArrowFunctionExpression');
  if (!isFunction) {
    return emit(ctx, statement, 'notConverted', 'other', 'A test whose body is not written inline, so its checks could not be read.');
  }
  if (callback.async || callback.params.length > 0) {
    return emit(ctx, statement, 'notConverted', 'other', 'A test that waits for something else to finish. Its checks could not be read reliably.');
  }
  const before = ctx.items.length;
  if (callback.body.type === 'BlockStatement') {
    walkStatements(callback.body.body, ctx);
  } else {
    handleExpression(callback.body, callback.body, ctx);
  }
  if (ctx.items.length === before) {
    emit(ctx, statement, 'ignored', 'other', 'A test with no checks inside it.');
  }
}

/* ------------------------------------------------------------------ */
/* Saving variables                                                     */
/* ------------------------------------------------------------------ */

function handleSet(args, statement, ctx) {
  const name = args[0] ? describe(args[0], ctx.scope) : UNKNOWN;
  if (name.kind !== 'literal' || typeof name.value !== 'string' || !name.value) {
    return emit(ctx, statement, 'notConverted', 'setVariable', 'The variable name is worked out by JavaScript, so it is not known which variable this sets.');
  }
  const label = '"' + name.value + '"';
  const value = args[1] ? describe(args[1], ctx.scope) : UNKNOWN;

  if (ctx.scriptType === 'test') {
    if (value.kind === 'body' && value.path) {
      return emit(ctx, statement, 'converted', 'capture', 'Saves response field ' + value.path + ' as ' + label + '.', [
        { type: 'capture', rule: { name: name.value, from: 'body', path: value.path } }
      ]);
    }
    if (value.kind === 'header') {
      return emit(ctx, statement, 'converted', 'capture', 'Saves response header "' + value.name + '" as ' + label + '.', [
        { type: 'capture', rule: { name: name.value, from: 'header', header: value.name } }
      ]);
    }
    if (value.kind === 'status') {
      return emit(ctx, statement, 'converted', 'capture', 'Saves the response status code as ' + label + '.', [
        { type: 'capture', rule: { name: name.value, from: 'status' } }
      ]);
    }
  }

  if (value.kind === 'literal' && ['string', 'number', 'boolean'].includes(typeof value.value)) {
    return emit(ctx, statement, 'partial', 'setVariable',
      'Sets ' + label + ' to a fixed value. It was added to the flow variables, so it applies from the first step, not only from this step onward.',
      [{ type: 'variable', name: name.value, value: value.value }]);
  }

  let why = 'The value is worked out by JavaScript.';
  if (value.kind === 'body') why = 'It saves the whole response body, not one field.';
  if (value.kind === 'rawBody') why = 'It saves the whole response as text.';
  if (value.kind === 'variable' || value.kind === 'text') why = 'It copies or combines other variables.';
  if (value.kind === 'length') why = 'It saves a count of items, not a response field.';
  if (ctx.scriptType !== 'test' && ['body', 'header', 'status'].includes(value.kind)) why = 'A pre-request script has no response to read yet.';
  return emit(ctx, statement, 'notConverted', 'setVariable', 'Sets ' + label + ', but could not be turned into a saved value. ' + why);
}

/* ------------------------------------------------------------------ */
/* pm.response.to...                                                    */
/* ------------------------------------------------------------------ */

function handleResponseAssertion(segments, statement, ctx) {
  if (ctx.scriptType !== 'test') {
    return emit(ctx, statement, 'notConverted', 'other', 'Reads the response inside a pre-request script, where there is no response yet.');
  }
  if (!segments.length || segments[0].name !== 'to') {
    return emit(ctx, statement, 'ignored', 'other', 'Reads the response and does nothing with it.');
  }
  const negated = segments.some(segment => segment.name === 'not' && !segment.args);
  const calls = segments.filter(segment => segment.args);
  const names = segments.map(segment => segment.name);

  if (calls.length && calls.every(call => call.name === 'status')) {
    const codes = [];
    for (const call of calls) {
      const value = call.args[0] ? describe(call.args[0], ctx.scope) : UNKNOWN;
      if (value.kind !== 'literal' || !Number.isInteger(value.value)) {
        return emit(ctx, statement, 'notConverted', 'statusCheck', 'Checks the status by its text (for example "OK") or by a computed value. Flows check the status number.');
      }
      codes.push(value.value);
    }
    if (negated) return emit(ctx, statement, 'notConverted', 'statusCheck', 'Checks that the status is NOT a value. Flows can only check for expected status codes.');
    if (codes.length === 1) {
      return emit(ctx, statement, 'converted', 'statusCheck', 'Checks that the status is ' + codes[0] + '.', [
        { type: 'validation', rule: { httpStatusCode: codes[0] } }
      ]);
    }
    return emit(ctx, statement, 'converted', 'statusCheck', 'Checks that the status is one of ' + codes.join(', ') + '.', [
      { type: 'validation', rule: { httpStatusCodeIn: codes } }
    ]);
  }

  if (calls.length === 1 && calls[0].name === 'header') {
    const header = calls[0].args[0] ? describe(calls[0].args[0], ctx.scope) : UNKNOWN;
    if (header.kind !== 'literal' || typeof header.value !== 'string') {
      return emit(ctx, statement, 'notConverted', 'headerCheck', 'The header name is worked out by JavaScript.');
    }
    if (calls[0].args.length === 1) {
      return emit(ctx, statement, 'converted', 'headerCheck',
        'Checks that response header "' + header.value + '" is ' + (negated ? 'absent' : 'present') + '.',
        [{ type: 'validation', rule: { header: header.value, exists: !negated } }]);
    }
    const expected = comparable(describe(calls[0].args[1], ctx.scope));
    if (!expected || negated) {
      return emit(ctx, statement, 'notConverted', 'headerCheck', 'This header check compares against a value that could not be read.');
    }
    return emit(ctx, statement, expected.dynamic ? 'partial' : 'converted', 'headerCheck',
      'Checks that response header "' + header.value + '" equals ' + show(expected.value) + '.' + dynamicNote(expected),
      [{ type: 'validation', rule: { header: header.value, equals: String(expected.value) } }]);
  }

  if (calls.length === 1 && calls[0].name === 'jsonBody' && calls[0].args.length === 1 && !negated) {
    const path = describe(calls[0].args[0], ctx.scope);
    if (path.kind === 'literal' && typeof path.value === 'string' && /^[\w-]+(\.[\w-]+|\[\d+\])*$/.test(path.value)) {
      return emit(ctx, statement, 'converted', 'fieldCheck', 'Checks that response field .' + path.value + ' is present.', [
        { type: 'validation', rule: { jsonpath: '.' + path.value, exists: true } }
      ]);
    }
  }

  if (names.includes('ok') || names.includes('success')) {
    return emit(ctx, statement, 'notConverted', 'statusCheck', 'Accepts any successful (2xx) status. Flows need the exact status codes; add them by hand.');
  }
  if (names.includes('json') || names.includes('jsonBody')) {
    return emit(ctx, statement, 'notConverted', 'other', 'Checks that the response is JSON. Add a header check on content-type if you need this.');
  }
  return emit(ctx, statement, 'notConverted', 'other', 'This response check has no no-code equivalent yet.');
}

/* ------------------------------------------------------------------ */
/* pm.expect(...)                                                       */
/* ------------------------------------------------------------------ */

function handleExpect(segments, statement, ctx) {
  const subjectNode = segments[0].args[0];
  let subject = subjectNode ? describe(subjectNode, ctx.scope) : UNKNOWN;

  if (ctx.scriptType !== 'test') {
    return emit(ctx, statement, 'notConverted', 'other', 'A check inside a pre-request script. Flows only check responses.');
  }

  const kind = { status: 'statusCheck', time: 'responseTimeCheck', header: 'headerCheck' }[subject.kind] || 'fieldCheck';

  if (!['body', 'length', 'status', 'time', 'header'].includes(subject.kind)) {
    return emit(ctx, statement, 'notConverted', 'other', 'Checks a value that is worked out by JavaScript, not read straight from the response.');
  }

  const effects = [];
  const reasons = [];
  let dynamic = false;
  let negate = false;
  let found = 0;

  for (let index = 1; index < segments.length; index++) {
    const segment = segments[index];
    const name = segment.name;

    if (name === 'not' && !segment.args) { negate = !negate; continue; }
    if ((name === 'length' || name === 'lengthOf') && !segment.args) {
      if (subject.kind !== 'body') return unsupported('a length check on something that is not a response field');
      subject = { kind: 'length', path: subject.path };
      continue;
    }
    if (!segment.args && CHAIN_WORDS.has(name)) continue;

    found++;
    const result = buildCheck(subject, name, segment.args, negate, ctx.scope);
    if (!result) return unsupported(describeAssertion(name, negate));
    effects.push({ type: 'validation', rule: result.rule });
    reasons.push(result.reason);
    if (result.dynamic) dynamic = true;
  }

  if (!found) {
    return emit(ctx, statement, 'notConverted', kind, 'This line starts a check but never says what to expect.');
  }
  return emit(ctx, statement, dynamic ? 'partial' : 'converted', kind,
    reasons.join(' ') + (dynamic ? ' The expected value comes from a variable and is compared as text.' : ''), effects);

  function unsupported(what) {
    return emit(ctx, statement, 'notConverted', kind, 'Uses ' + what + ', which has no no-code check yet.');
  }
}

function describeAssertion(name, negate) {
  return 'the check "' + (negate ? 'not ' : '') + name + '"';
}

/** Builds one validation rule, or returns null when it cannot be expressed. */
function buildCheck(subject, name, args, negate, scope) {
  const arg = index => (args && args[index] ? describe(args[index], scope) : UNKNOWN);
  const number = index => {
    const value = arg(index);
    return value.kind === 'literal' && typeof value.value === 'number' && Number.isFinite(value.value) ? value.value : null;
  };
  const isEquality = ['eql', 'eqls', 'equal', 'equals', 'eq'].includes(name);
  const isInclude = ['include', 'includes', 'contain', 'contains', 'string'].includes(name);

  /* ---- status ---- */
  if (subject.kind === 'status') {
    if (negate) return null;
    if (isEquality && number(0) !== null && Number.isInteger(number(0))) {
      return { rule: { httpStatusCode: number(0) }, reason: 'Checks that the status is ' + number(0) + '.' };
    }
    if (name === 'oneOf' && args && args[0] && args[0].type === 'ArrayExpression') {
      const codes = args[0].elements.map(element => (element ? describe(element, scope) : UNKNOWN));
      if (codes.length && codes.every(code => code.kind === 'literal' && Number.isInteger(code.value))) {
        const list = codes.map(code => code.value);
        return { rule: { httpStatusCodeIn: list }, reason: 'Checks that the status is one of ' + list.join(', ') + '.' };
      }
    }
    return null;
  }

  /* ---- response time ---- */
  if (subject.kind === 'time') {
    if (negate || number(0) === null) return null;
    if (['below', 'lessThan', 'lt'].includes(name)) {
      return { rule: { responseTimeLessThan: number(0) }, reason: 'Checks that the response arrives in under ' + number(0) + ' ms.' };
    }
    if (['most', 'lte', 'lessThanOrEqual'].includes(name)) {
      return { rule: { responseTimeLessThan: number(0) + 1 }, reason: 'Checks that the response arrives within ' + number(0) + ' ms.' };
    }
    return null;
  }

  /* ---- response header ---- */
  if (subject.kind === 'header') {
    const label = 'response header "' + subject.name + '"';
    if (!args && ['exist', 'exists', 'ok'].includes(name)) {
      return { rule: { header: subject.name, exists: !negate }, reason: 'Checks that ' + label + ' is ' + (negate ? 'absent' : 'present') + '.' };
    }
    if (!args && name === 'undefined') {
      return { rule: { header: subject.name, exists: negate }, reason: 'Checks that ' + label + ' is ' + (negate ? 'present' : 'absent') + '.' };
    }
    const expected = comparable(arg(0));
    if (!expected) return null;
    if (isEquality) {
      const rule = { header: subject.name };
      rule[negate ? 'notEquals' : 'equals'] = String(expected.value);
      return { rule, dynamic: expected.dynamic, reason: 'Checks that ' + label + (negate ? ' does not equal ' : ' equals ') + show(expected.value) + '.' };
    }
    if (isInclude && !negate) {
      return { rule: { header: subject.name, contains: String(expected.value) }, dynamic: expected.dynamic, reason: 'Checks that ' + label + ' contains ' + show(expected.value) + '.' };
    }
    return null;
  }

  /* ---- item count ---- */
  if (subject.kind === 'length') {
    const jsonpath = (subject.path || '.') + ' | length';
    const label = 'the number of items in ' + (subject.path || 'the response');
    return numericCheck(jsonpath, label) || (isEquality && number(0) !== null && !negate
      ? { rule: { jsonpath, equals: number(0) }, reason: 'Checks that ' + label + ' is ' + number(0) + '.' }
      : null);
  }

  /* ---- response body field ---- */
  const path = subject.path || '.';
  const label = subject.path ? 'response field ' + subject.path : 'the response body';

  if (name === 'lengthOf' && args && number(0) !== null && !negate) {
    return { rule: { jsonpath: path + ' | length', equals: number(0) }, reason: 'Checks that the number of items in ' + label + ' is ' + number(0) + '.' };
  }
  if (name === 'property' && args) {
    const key = arg(0);
    if (key.kind !== 'literal' || typeof key.value !== 'string' || !/^[\w-]+$/.test(key.value)) return null;
    const child = (subject.path || '') + '.' + key.value;
    if (args.length === 1) {
      return { rule: { jsonpath: child, exists: !negate }, reason: 'Checks that response field ' + child + ' is ' + (negate ? 'absent' : 'present') + '.' };
    }
    const expected = comparable(arg(1));
    if (!expected || negate || expected.value === null) return null;
    return { rule: strict({ jsonpath: child, equals: expected.value }), dynamic: expected.dynamic, reason: 'Checks that response field ' + child + ' equals ' + show(expected.value) + '.' };
  }
  if (['a', 'an'].includes(name) && args) {
    const type = arg(0);
    if (negate || type.kind !== 'literal' || !TYPE_NAMES.has(type.value)) return null;
    return { rule: { jsonpath: path, type: type.value }, reason: 'Checks that ' + label + ' is of type ' + type.value + '.' };
  }

  // Everything below needs one named field, not the whole body.
  if (!subject.path) return null;

  if (!args) {
    if (name === 'exist' || name === 'exists') {
      return { rule: { jsonpath: path, exists: !negate }, reason: 'Checks that ' + label + ' is ' + (negate ? 'absent' : 'present') + '.' };
    }
    if (name === 'undefined') {
      return { rule: { jsonpath: path, exists: negate }, reason: 'Checks that ' + label + ' is ' + (negate ? 'present' : 'absent') + '.' };
    }
    if (name === 'true' || name === 'false') {
      const rule = { jsonpath: path };
      rule[negate ? 'notEquals' : 'equals'] = name === 'true';
      return { rule: negate ? rule : strict(rule), reason: 'Checks that ' + label + (negate ? ' is not ' : ' is ') + name + '.' };
    }
    if (name === 'null' && !negate) {
      return { rule: { jsonpath: path, type: 'null' }, reason: 'Checks that ' + label + ' is null.' };
    }
    return null;
  }

  if (isEquality) {
    const expected = comparable(arg(0));
    if (!expected) return null;
    if (expected.value === null) {
      return negate ? null : { rule: { jsonpath: path, type: 'null' }, reason: 'Checks that ' + label + ' is null.' };
    }
    const rule = { jsonpath: path };
    rule[negate ? 'notEquals' : 'equals'] = expected.value;
    return { rule: negate ? rule : strict(rule), dynamic: expected.dynamic, reason: 'Checks that ' + label + (negate ? ' does not equal ' : ' equals ') + show(expected.value) + '.' };
  }
  if (isInclude && !negate) {
    const expected = comparable(arg(0));
    if (!expected || typeof expected.value !== 'string') return null;
    return { rule: { jsonpath: path, contains: expected.value }, dynamic: expected.dynamic, reason: 'Checks that ' + label + ' contains ' + show(expected.value) + '.' };
  }
  return numericCheck(path, label);

  function numericCheck(jsonpath, text) {
    if (negate || number(0) === null) return null;
    const table = {
      above: ['greaterThan', 'is greater than'], gt: ['greaterThan', 'is greater than'], greaterThan: ['greaterThan', 'is greater than'],
      below: ['lessThan', 'is less than'], lt: ['lessThan', 'is less than'], lessThan: ['lessThan', 'is less than'],
      least: ['greaterThanOrEqual', 'is at least'], gte: ['greaterThanOrEqual', 'is at least'], greaterThanOrEqual: ['greaterThanOrEqual', 'is at least'],
      most: ['lessThanOrEqual', 'is at most'], lte: ['lessThanOrEqual', 'is at most'], lessThanOrEqual: ['lessThanOrEqual', 'is at most']
    };
    if (!Object.prototype.hasOwnProperty.call(table, name)) return null;
    const [key, words] = table[name];
    const rule = { jsonpath };
    rule[key] = number(0);
    return { rule, reason: 'Checks that ' + text + ' ' + words + ' ' + number(0) + '.' };
  }
}

/**
 * The engine compares "equals" as text, so 7 would match "7". Postman does not.
 * Adding the type keeps a number or true/false check as strict as the original.
 */
function strict(rule) {
  if (typeof rule.equals === 'number' || typeof rule.equals === 'boolean') rule.type = typeof rule.equals;
  return rule;
}

/** A value a check can compare against: a plain literal or a Postman variable. */
function comparable(value) {
  if (value.kind === 'literal' && (value.value === null || ['string', 'number', 'boolean'].includes(typeof value.value))) {
    return { value: value.value, dynamic: false };
  }
  if (value.kind === 'variable') return { value: '{{' + value.name + '}}', dynamic: true };
  if (value.kind === 'text') return { value: value.text, dynamic: true };
  return null;
}

function dynamicNote(expected) {
  return expected.dynamic ? ' The expected value comes from a variable and is compared as text.' : '';
}

function show(value) {
  return typeof value === 'string' ? '"' + value + '"' : String(value);
}

/* ------------------------------------------------------------------ */
/* pm.request.headers.add / upsert                                      */
/* ------------------------------------------------------------------ */

function handleRequestChange(segments, statement, ctx) {
  const names = segments.map(segment => segment.name).join('.');
  const last = segments[segments.length - 1];
  if (!/^request\.headers\.(add|upsert)$/.test(names) || !last.args || !last.args[0]) {
    return emit(ctx, statement, 'notConverted', 'other', 'Changes the request from a script in a way that has no no-code equivalent.');
  }
  if (ctx.scriptType !== 'prerequest') {
    return emit(ctx, statement, 'notConverted', 'setHeader', 'Adds a header after the request was already sent, so it has no effect on this step.');
  }

  let name = UNKNOWN;
  let value = UNKNOWN;
  const argument = last.args[0];
  if (argument.type === 'ObjectExpression') {
    for (const property of argument.properties) {
      if (property.type !== 'Property' || property.computed) continue;
      const key = property.key.type === 'Identifier' ? property.key.name : property.key.value;
      if (key === 'key') name = describe(property.value, ctx.scope);
      if (key === 'value') value = describe(property.value, ctx.scope);
    }
  } else {
    const whole = describe(argument, ctx.scope);
    if (whole.kind === 'literal' && typeof whole.value === 'string' && whole.value.includes(':')) {
      const split = whole.value.indexOf(':');
      name = { kind: 'literal', value: whole.value.slice(0, split).trim() };
      value = { kind: 'literal', value: whole.value.slice(split + 1).trim() };
    }
  }

  if (name.kind !== 'literal' || typeof name.value !== 'string' || !/^[\w!#$%&'*+.^`|~-]+$/.test(name.value)) {
    return emit(ctx, statement, 'notConverted', 'setHeader', 'Adds a request header whose name could not be read.');
  }
  const text = asText(value);
  if (text === null) {
    return emit(ctx, statement, 'notConverted', 'setHeader',
      'Adds request header "' + name.value + '" with a value worked out by JavaScript (for example a signature or a date). Flows cannot compute it.');
  }
  return emit(ctx, statement, 'converted', 'setHeader', 'Adds request header "' + name.value + '" to this step.', [
    { type: 'header', name: name.value, value: text }
  ]);
}

function asText(value) {
  if (value.kind === 'literal' && ['string', 'number', 'boolean'].includes(typeof value.value)) return String(value.value);
  if (value.kind === 'variable') return '{{' + value.name + '}}';
  if (value.kind === 'text') return value.text;
  return null;
}

/* ------------------------------------------------------------------ */
/* Describing values without running them                               */
/* ------------------------------------------------------------------ */

function describe(node, scope) {
  if (!node) return UNKNOWN;
  switch (node.type) {
    case 'ParenthesizedExpression':
    case 'ChainExpression':
      return describe(node.expression, scope);
    case 'AwaitExpression':
      return describe(node.argument, scope);
    case 'Literal':
      if (node.regex || typeof node.value === 'bigint') return UNKNOWN;
      return { kind: 'literal', value: node.value };
    case 'UnaryExpression': {
      const inner = describe(node.argument, scope);
      if (node.operator === '-' && inner.kind === 'literal' && typeof inner.value === 'number') {
        return { kind: 'literal', value: -inner.value };
      }
      return UNKNOWN;
    }
    case 'TemplateLiteral': {
      let text = '';
      for (let index = 0; index < node.quasis.length; index++) {
        text += node.quasis[index].value.cooked;
        if (index < node.expressions.length) {
          const part = asText(describe(node.expressions[index], scope));
          if (part === null) return UNKNOWN;
          text += part;
        }
      }
      return node.expressions.length ? { kind: 'text', text } : { kind: 'literal', value: text };
    }
    case 'BinaryExpression': {
      if (node.operator !== '+') return UNKNOWN;
      const left = describe(node.left, scope);
      const right = describe(node.right, scope);
      const involvesString = side => side.kind === 'text' || side.kind === 'variable' || (side.kind === 'literal' && typeof side.value === 'string');
      if (!involvesString(left) && !involvesString(right)) return UNKNOWN;
      const a = asText(left);
      const b = asText(right);
      if (a === null || b === null) return UNKNOWN;
      return left.kind === 'literal' && right.kind === 'literal' ? { kind: 'literal', value: a + b } : { kind: 'text', text: a + b };
    }
    case 'Identifier':
      if (node.name === 'undefined') return { kind: 'literal', value: undefined };
      if (scope.has(node.name)) return scope.get(node.name);
      if (node.name === 'responseBody') return { kind: 'rawBody' };
      if (node.name === 'responseTime') return { kind: 'time' };
      return UNKNOWN;
    case 'CallExpression':
      return describeCall(node, scope);
    case 'MemberExpression':
      return describeMember(node, scope);
    default:
      return UNKNOWN;
  }
}

function describeCall(node, scope) {
  const path = memberPath(node.callee);
  const first = node.arguments[0];
  const literalName = () => {
    const value = first ? describe(first, scope) : UNKNOWN;
    return value.kind === 'literal' && typeof value.value === 'string' && value.value ? value.value : null;
  };
  if (!path) return UNKNOWN;

  if (path === 'pm.response.json' && node.arguments.length === 0) return { kind: 'body', path: '' };
  if (path === 'pm.response.text' && node.arguments.length === 0) return { kind: 'rawBody' };
  if (path === 'JSON.parse' && node.arguments.length === 1) {
    return describe(first, scope).kind === 'rawBody' ? { kind: 'body', path: '' } : UNKNOWN;
  }
  if (path === 'pm.response.headers.get' || path === 'postman.getResponseHeader') {
    const name = literalName();
    return name ? { kind: 'header', name } : UNKNOWN;
  }
  const parts = path.split('.');
  const isStoreGet = parts.length === 3 && parts[0] === 'pm' && VARIABLE_STORES.has(parts[1]) && parts[2] === 'get';
  const isLegacyGet = parts.length === 2 && parts[0] === 'postman' && LEGACY_GETTERS.has(parts[1]);
  if (isStoreGet || isLegacyGet) {
    const name = literalName();
    return name ? { kind: 'variable', name } : UNKNOWN;
  }
  return UNKNOWN;
}

function describeMember(node, scope) {
  const path = memberPath(node);
  if (path === 'pm.response.code' || path === 'responseCode.code') return { kind: 'status' };
  if (path === 'pm.response.responseTime') return { kind: 'time' };

  const object = describe(node.object, scope);
  if (object.kind !== 'body') return UNKNOWN;

  if (!node.computed && node.property.type === 'Identifier') {
    if (node.property.name === 'length') return { kind: 'length', path: object.path };
    return { kind: 'body', path: object.path + '.' + node.property.name };
  }
  if (node.computed) {
    const key = describe(node.property, scope);
    if (key.kind === 'literal' && Number.isInteger(key.value) && key.value >= 0) {
      return { kind: 'body', path: object.path + (object.path ? '' : '.') + '[' + key.value + ']' };
    }
    // The flow engine splits paths on dots, so only plain keys can be addressed.
    if (key.kind === 'literal' && typeof key.value === 'string' && /^[\w-]+$/.test(key.value)) {
      return { kind: 'body', path: object.path + '.' + key.value };
    }
  }
  return UNKNOWN;
}

/** "pm.response.code" for a plain dotted chain, otherwise null. */
function memberPath(node) {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    const left = memberPath(node.object);
    return left ? left + '.' + node.property.name : null;
  }
  return null;
}

/** Splits a.b(c).d into its root and a list of { name, args } steps. */
function flatten(node) {
  const segments = [];
  for (;;) {
    if (node.type === 'ChainExpression') {
      node = node.expression;
    } else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed) {
      segments.unshift({ name: node.callee.property.name, args: node.arguments });
      node = node.callee.object;
    } else if (node.type === 'MemberExpression' && !node.computed) {
      segments.unshift({ name: node.property.name, args: null });
      node = node.object;
    } else {
      break;
    }
  }
  return { root: node, segments };
}

/* ------------------------------------------------------------------ */
/* Recording results                                                    */
/* ------------------------------------------------------------------ */

function emit(ctx, node, status, kind, reason, effects = []) {
  const guard = ctx.guard;

  if (guard && effects.length) {
    const onlyCaptures = effects.every(effect => effect.type === 'capture');
    if (guard.whenStatus !== undefined && onlyCaptures) {
      effects = effects.map(effect => ({ type: 'capture', rule: { ...effect.rule, whenStatus: guard.whenStatus } }));
      reason += ' Only when the status is ' + guard.whenStatus + '.';
    } else {
      effects = [];
      status = 'notConverted';
      reason = 'Runs only when (' + (guard.text || guard.other) + '). ' +
        (guard.whenStatus !== undefined
          ? 'Only saved values can depend on the status; this line does something else, so it was left out.'
          : 'This kind of condition has no no-code equivalent, so the line was left out and never runs unconditionally.');
    }
  }

  ctx.items.push({
    line: node.loc ? node.loc.start.line : 1,
    source: clip(ctx.code.slice(node.start, node.end)),
    status,
    kind,
    reason,
    effects
  });
}

function clip(text, limit = MAX_SOURCE) {
  const trimmed = String(text).trim();
  return trimmed.length > limit ? trimmed.slice(0, limit) + ' …' : trimmed;
}

module.exports = { analyzeScript };
