'use strict';

/**
 * Turns a Postman v2.x collection into a flow config plus a conversion report.
 * The README describes the output format.
 */

const { analyzeScript } = require('./script');

const FORMAT_VERSION = 1;
const PLACEHOLDER = /\{\{\s*([^{}]+?)\s*\}\}/g;
const DYNAMIC = { $guid: '{{ $guid }}', $randomUUID: '{{ $guid }}', $timestamp: '{{ $timestamp }}' };

class InvalidCollectionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidCollectionError';
    this.code = 'INVALID_COLLECTION';
  }
}

function convert(collection, options = {}) {
  assertCollection(collection);
  const state = createState(collection, options.environment);

  collectRequests(collection.item, [{ kind: 'collection', object: collection, name: state.collectionName }], state);
  for (const entry of state.entries) buildNode(entry, state);
  applyFixedVariables(state);
  state.entries.forEach((entry, index) => resolveNodeVariables(entry, index, state));
  for (const entry of state.entries) finishNode(entry, state);

  return buildResult(state);
}

/* ------------------------------------------------------------------ */
/* Setup                                                                */
/* ------------------------------------------------------------------ */

function assertCollection(collection) {
  if (!collection || typeof collection !== 'object' || Array.isArray(collection) || !Array.isArray(collection.item)) {
    throw new InvalidCollectionError('This is not a Postman collection: it has no "item" list. Export the collection from Postman as "Collection v2.1".');
  }
  const schema = collection.info && collection.info.schema;
  if (typeof schema === 'string' && !/\/v2\.\d/.test(schema)) {
    throw new InvalidCollectionError('Only Postman collection format v2.0 and v2.1 can be imported. Re-export the collection from Postman as "Collection v2.1".');
  }
}

function createState(collection, environment) {
  const state = {
    collection,
    collectionName: (collection.info && typeof collection.info.name === 'string' && collection.info.name) || 'Imported collection',
    entries: [],
    ids: new Set(),
    items: [],            // report.items
    notices: [],          // report.notices
    scriptCache: new Map(),
    staticValues: new Map(),   // original name -> value from environment / collection variables
    fixedSets: [],             // literal pm.*.set(...) found in scripts
    variables: Object.create(null), // config.variables (safe name -> value)
    variableInfo: new Map(),   // original name -> { setBy:Set, usedBy:Set, unresolved:boolean }
    safeNames: new Map(),
    capturedBy: new Map()      // original name -> [node index]
  };

  for (const variable of listOf(collection.variable)) {
    if (variable && typeof variable.key === 'string' && variable.key && !variable.disabled) {
      state.staticValues.set(variable.key, plain(variable.value));
    }
  }
  if (environment && typeof environment === 'object') {
    for (const variable of listOf(environment.values)) {
      if (variable && typeof variable.key === 'string' && variable.key && variable.enabled !== false) {
        state.staticValues.set(variable.key, plain(variable.value));
      }
    }
  }
  return state;
}

function collectRequests(items, chain, state) {
  for (const item of listOf(items)) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.item)) {
      collectRequests(item.item, chain.concat({ kind: 'folder', object: item, name: text(item.name) || 'Folder' }), state);
    } else if (item.request) {
      state.entries.push({ item, chain, node: null, noteList: [], index: state.entries.length });
    }
  }
}

/* ------------------------------------------------------------------ */
/* Building one node                                                    */
/* ------------------------------------------------------------------ */

function buildNode(entry, state) {
  const { item } = entry;
  const request = typeof item.request === 'string' ? { method: 'GET', url: item.request } : item.request;
  const name = text(item.name) || 'Request ' + (entry.index + 1);

  const node = { id: makeId(name, state.ids), name: name.replace(/^\d+\.\s*/, '') || name };
  entry.node = node;
  entry.requestName = name;
  entry.headers = new Map(); // lower-case name -> [name, value]
  entry.validations = [];
  entry.captures = [];

  node.method = (text(request.method) || 'GET').toUpperCase();
  node.url = buildUrl(request.url, entry, state);

  for (const header of headerList(request.header)) setHeader(entry, header.key, header.value);
  buildBody(request.body, entry, state);
  applyAuth(request, entry, state);

  // Postman order: collection scripts, then folder scripts, then the request's own.
  const scopes = entry.chain.concat({ kind: 'request', object: item, name });
  for (const scriptType of ['prerequest', 'test']) {
    for (const scope of scopes) applyScript(scope, scriptType, entry, state);
  }
}

function applyScript(scope, scriptType, entry, state) {
  const analysis = analyse(scope, scriptType, entry, state);
  if (!analysis) return;

  analysis.items.forEach((item, position) => {
    const reportItem = analysis.reportItems[position];
    if (scope.kind !== 'request') reportItem.appliesTo.push(entry.node.id);

    const targets = [];
    for (const effect of item.effects) {
      if (effect.type === 'validation') {
        targets.push('validations[' + addUnique(entry.validations, effect.rule) + ']');
      } else if (effect.type === 'capture') {
        targets.push('captures[' + addUnique(entry.captures, effect.rule) + ']');
        noteSetter(state, effect.rule.name, entry);
      } else if (effect.type === 'header') {
        setHeader(entry, effect.name, effect.value);
        targets.push('headers.' + effect.name);
      } else if (effect.type === 'variable') {
        state.fixedSets.push({ name: effect.name, value: effect.value, reportItem, entry });
        targets.push('variables.' + effect.name);
      }
    }
    if (reportItem.target === null && targets.length) reportItem.target = targets.join(', ');
    if (item.status === 'partial' || item.status === 'notConverted') {
      entry.noteList.push({ reportItem, scope: scope.kind, scriptType, line: item.line });
    }
  });
}

/** Analyses each script once, however many requests it applies to. */
function analyse(scope, scriptType, entry, state) {
  let perScope = state.scriptCache.get(scope.object);
  if (!perScope) state.scriptCache.set(scope.object, (perScope = {}));
  if (scriptType in perScope) return perScope[scriptType];

  const code = scriptText(scope.object, scriptType);
  if (!code.trim()) return (perScope[scriptType] = null);

  const items = analyzeScript(code, scriptType);
  const reportItems = items.map(item => {
    const reportItem = {
      nodeId: scope.kind === 'request' ? entry.node.id : null,
      requestName: scope.kind === 'request' ? entry.requestName : null,
      scope: scope.kind,
      scriptType,
      line: item.line,
      source: item.source,
      status: item.status,
      kind: item.kind,
      target: null,
      reason: item.reason
    };
    if (scope.kind !== 'request') {
      reportItem.scopeName = scope.name;
      reportItem.appliesTo = [];
    }
    state.items.push(reportItem);
    return reportItem;
  });
  return (perScope[scriptType] = { items, reportItems });
}

function scriptText(object, scriptType) {
  const parts = [];
  for (const event of listOf(object.event)) {
    if (!event || event.listen !== scriptType || !event.script || event.disabled) continue;
    const exec = event.script.exec;
    if (Array.isArray(exec)) parts.push(exec.map(line => plain(line)).join('\n'));
    else if (typeof exec === 'string') parts.push(exec);
  }
  return parts.join('\n');
}

/* ------------------------------------------------------------------ */
/* URL, headers, body, auth                                             */
/* ------------------------------------------------------------------ */

function buildUrl(url, entry, state) {
  let raw = '';
  if (typeof url === 'string') {
    raw = url;
  } else if (url && typeof url === 'object') {
    raw = text(url.raw);
    if (!raw) {
      const host = Array.isArray(url.host) ? url.host.join('.') : text(url.host);
      const path = Array.isArray(url.path) ? url.path.map(part => (typeof part === 'string' ? part : text(part && part.value))).join('/') : text(url.path);
      raw = (url.protocol ? url.protocol + '://' : '') + host + (url.port ? ':' + url.port : '') + (path ? '/' + path.replace(/^\//, '') : '');
    }
    const query = listOf(url.query).filter(part => part && typeof part.key === 'string');
    if (query.length && (query.some(part => part.disabled) || !text(url.raw))) {
      const enabled = query.filter(part => !part.disabled).map(part => part.key + (part.value == null ? '' : '=' + plain(part.value)));
      raw = raw.split('?')[0] + (enabled.length ? '?' + enabled.join('&') : '');
    }
    for (const variable of listOf(url.variable)) {
      if (!variable || typeof variable.key !== 'string' || !/^\w+$/.test(variable.key)) continue;
      const value = plain(variable.value);
      if (value === '') continue;
      raw = raw.replace(new RegExp('/:' + variable.key + '(?=[/?#]|$)', 'g'), () => '/' + value);
    }
  }
  raw = raw.trim();
  if (!raw) {
    notice(entry, state, 'notConverted', 'other', '', 'This request has no URL. Add one before running the flow.');
    return 'http://localhost/';
  }
  if (!raw.startsWith('{{') && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'http://' + raw;
  return raw;
}

function headerList(headers) {
  if (typeof headers === 'string') {
    return headers.split(/\r?\n/).map(line => {
      const split = line.indexOf(':');
      return split > 0 ? { key: line.slice(0, split).trim(), value: line.slice(split + 1).trim() } : null;
    }).filter(Boolean);
  }
  return listOf(headers)
    .filter(header => header && typeof header.key === 'string' && header.key.trim() && !header.disabled)
    .map(header => ({ key: header.key.trim(), value: plain(header.value) }));
}

function setHeader(entry, name, value) {
  entry.headers.set(String(name).toLowerCase(), [String(name), plain(value)]);
}

function buildBody(body, entry, state) {
  if (!body || typeof body !== 'object' || body.disabled) return;
  const mode = body.mode;
  const hasContentType = entry.headers.has('content-type');

  if (mode === 'raw') {
    const raw = plain(body.raw);
    if (!raw.trim()) return;
    const language = body.options && body.options.raw && body.options.raw.language;
    const contentType = hasContentType ? entry.headers.get('content-type')[1] : '';
    const looksJson = language === 'json' || /json/i.test(contentType) || (!language && !contentType && /^\s*[[{]/.test(raw));
    if (!looksJson) {
      entry.node.body = raw;
      return;
    }
    const parsed = parseJson(raw);
    if (parsed.ok) {
      entry.node.body = parsed.value;
      if (parsed.quoted) {
        notice(entry, state, 'partial', 'other', parsed.quoted.join(', '),
          'The JSON body used variables without quotes (' + parsed.quoted.join(', ') + '). They are now sent as text, in quotes. If the API needs a number here, edit the body.');
      }
      if (!hasContentType) setHeader(entry, 'Content-Type', 'application/json');
    } else {
      entry.node.body = raw;
      if (hasContentType && /json/i.test(contentType)) entry.headers.delete('content-type');
      notice(entry, state, 'partial', 'other', clip(raw, 120),
        'The request body is marked as JSON but is not valid JSON, so it is sent as plain text exactly as written. Check the body and its Content-Type header.');
    }
    return;
  }

  if (mode === 'urlencoded') {
    const pairs = listOf(body.urlencoded)
      .filter(pair => pair && typeof pair.key === 'string' && !pair.disabled)
      .map(pair => encodeKeepingPlaceholders(pair.key) + '=' + encodeKeepingPlaceholders(plain(pair.value)));
    entry.node.body = pairs.join('&');
    if (!hasContentType) setHeader(entry, 'Content-Type', 'application/x-www-form-urlencoded');
    return;
  }

  if (mode === 'graphql' && body.graphql) {
    const variables = parseJson(plain(body.graphql.variables) || '{}');
    entry.node.body = { query: plain(body.graphql.query), variables: variables.ok ? variables.value : {} };
    if (!hasContentType) setHeader(entry, 'Content-Type', 'application/json');
    return;
  }

  if (mode === 'formdata' || mode === 'file') {
    notice(entry, state, 'notConverted', 'other', 'body: ' + mode,
      mode === 'file'
        ? 'This request uploads a file as its body. File uploads are not supported, so the step has no body.'
        : 'This request sends a multipart form (form-data). Multipart forms and file uploads are not supported, so the step has no body.');
  }
}

/** Parses JSON; if that fails, retries with bare {{variables}} put in quotes. */
function parseJson(raw) {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (_) { /* try the tolerant form below */ }
  const quoted = [];
  const patched = raw.replace(/([:\[,]\s*)(\{\{[^{}]+\}\})(?=\s*[,}\]])/g, (match, before, placeholder) => {
    quoted.push(placeholder);
    return before + JSON.stringify(placeholder);
  });
  if (!quoted.length) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(patched), quoted };
  } catch (_) {
    return { ok: false };
  }
}

function encodeKeepingPlaceholders(value) {
  return String(value).split(/(\{\{[^{}]+\}\})/).map((part, index) => (index % 2 ? part : encodeURIComponent(part))).join('');
}

function applyAuth(request, entry, state) {
  let auth = request.auth;
  let inherited = false;
  if (!auth) {
    for (let index = entry.chain.length - 1; index >= 0 && !auth; index--) {
      auth = entry.chain[index].object.auth;
      inherited = true;
    }
  }
  if (!auth || typeof auth !== 'object' || !auth.type || auth.type === 'noauth') return;

  const settings = auth[auth.type];
  const read = key => {
    if (Array.isArray(settings)) {
      const found = settings.find(part => part && part.key === key);
      return found ? plain(found.value) : '';
    }
    return settings && typeof settings === 'object' ? plain(settings[key]) : '';
  };
  const add = (name, value) => {
    if (entry.headers.has(name.toLowerCase())) return; // a header typed on the request wins
    setHeader(entry, name, value);
    if (inherited) entry.inheritedAuthHeader = name.toLowerCase();
  };

  if (auth.type === 'bearer') {
    const token = read('token');
    if (token) add('Authorization', 'Bearer ' + token);
    return;
  }

  if (auth.type === 'basic') {
    // Decided later, once it is known which variables are saved from responses.
    entry.basicAuth = { username: read('username'), password: read('password'), inherited };
    return;
  }

  if (auth.type === 'apikey') {
    const key = read('key');
    const value = read('value');
    if (!key) return;
    if (read('in') === 'query') {
      entry.node.url += (entry.node.url.includes('?') ? '&' : '?') + key + '=' + value;
    } else {
      add(key, value);
    }
    return;
  }

  notice(entry, state, 'notConverted', 'other', 'auth: ' + auth.type,
    'This request uses "' + auth.type + '" authorization, which is not converted. Add the needed header to the step by hand.');
}

/* ------------------------------------------------------------------ */
/* Variables                                                            */
/* ------------------------------------------------------------------ */

function info(state, name) {
  let record = state.variableInfo.get(name);
  if (!record) state.variableInfo.set(name, (record = { setBy: new Set(), usedBy: new Set(), unresolved: false }));
  return record;
}

function noteSetter(state, name, entry) {
  info(state, name).setBy.add(entry.node.id);
  if (!state.capturedBy.has(name)) state.capturedBy.set(name, []);
  state.capturedBy.get(name).push(entry.index);
}

/** Maps any Postman variable name onto the characters the flow engine allows. */
function safeName(state, name) {
  if (state.safeNames.has(name)) return state.safeNames.get(name);
  let safe = name.replace(/[^\w]/g, '_') || '_';
  if (safe === '__proto__' || safe === 'constructor' || safe === 'prototype') safe = safe + '_';
  const taken = new Set(state.safeNames.values());
  let candidate = safe;
  for (let counter = 2; taken.has(candidate); counter++) candidate = safe + '_' + counter;
  state.safeNames.set(name, candidate);
  return candidate;
}

/** Fixed values set by scripts become flow variables, when that is unambiguous. */
function applyFixedVariables(state) {
  const byName = new Map();
  for (const fixed of state.fixedSets) {
    if (!byName.has(fixed.name)) byName.set(fixed.name, []);
    byName.get(fixed.name).push(fixed);
  }
  for (const [name, sets] of byName) {
    const sameValue = sets.every(fixed => fixed.value === sets[0].value);
    const alsoCaptured = state.capturedBy.has(name);
    if (!sameValue || alsoCaptured) {
      const seen = new Set();
      for (const fixed of sets) {
        if (seen.has(fixed.reportItem)) continue;
        seen.add(fixed.reportItem);
        fixed.reportItem.status = 'notConverted';
        fixed.reportItem.target = null;
        fixed.reportItem.reason = 'Sets "' + name + '" to a fixed value, but the same variable is ' +
          (alsoCaptured ? 'also saved from a response' : 'set to different values in different places') +
          '. A flow variable has one value for the whole run, so this line was left out.';
      }
      continue;
    }
    state.staticValues.set(name, String(sets[0].value));
    for (const fixed of sets) info(state, name).setBy.add(fixed.entry.node.id);
  }
}

function resolveNodeVariables(entry, index, state) {
  const { node } = entry;
  const context = { entry, index, state, problems: [], used: [] };

  node.url = resolveString(node.url, context);

  if (entry.basicAuth && !entry.headers.has('authorization')) applyBasicAuth(entry, state);

  for (const [key, pair] of [...entry.headers]) {
    const trial = { ...context, problems: [], used: [] };
    const value = resolveString(pair[1], trial);
    const ownOrLater = trial.problems.some(problem => problem.type === 'early');
    if (key === entry.inheritedAuthHeader && ownOrLater) {
      // Never let the step that produces a token inherit a header that needs it.
      entry.headers.delete(key);
      notice(entry, state, 'partial', 'setHeader', pair[0] + ': ' + pair[1],
        'The shared "' + pair[0] + '" header was left off this step, because it needs a value that is only saved by this step or a later one.');
      continue;
    }
    context.problems.push(...trial.problems);
    context.used.push(...trial.used);
    pair[1] = value;
  }

  if (node.body !== undefined) node.body = resolveDeep(node.body, context);
  entry.validations = entry.validations.map(rule => resolveDeep(rule, context));

  for (const name of context.used) info(state, name).usedBy.add(entry.node.id);

  const reported = new Set();
  for (const problem of context.problems) {
    if (problem.type !== 'dynamic') info(state, problem.name).unresolved = true;
    const key = problem.type + ':' + problem.name;
    if (reported.has(key)) continue;
    reported.add(key);
    const shown = '{{' + problem.name + '}}';
    if (problem.type === 'early') {
      notice(entry, state, 'notConverted', 'setVariable', shown,
        'This step uses ' + shown + ', but that value is only saved by this step or a later one. In Postman it came from an earlier run. The step will fail until an earlier step saves it.');
    } else if (problem.type === 'missing') {
      notice(entry, state, 'notConverted', 'setVariable', shown,
        'This step uses ' + shown + ', which is not defined in the collection, the environment file or any script. An empty flow variable "' + safeName(state, problem.name) + '" was added; fill in its value.');
    } else if (problem.type === 'dynamic') {
      notice(entry, state, 'notConverted', 'other', shown,
        'Postman fills ' + shown + ' with generated data. Flows only generate {{ $guid }} and {{ $timestamp }}, so this text is sent exactly as written.');
    }
  }

  // Captures become visible to the steps that follow.
  entry.captures = entry.captures.map(rule => ({ ...rule, name: safeName(state, rule.name) }));
}

/** Basic auth must be encoded at import time, so it only works with fixed values. */
function applyBasicAuth(entry, state) {
  const { username, password } = entry.basicAuth;
  let needsRunValue = false;
  let missing = null;
  const fill = value => value.replace(PLACEHOLDER, (match, name) => {
    info(state, name).usedBy.add(entry.node.id);
    if (state.capturedBy.has(name)) { needsRunValue = true; return match; }
    if (state.staticValues.has(name)) return state.staticValues.get(name);
    missing = name;
    return match;
  });
  const user = fill(username);
  const pass = fill(password);

  if (needsRunValue) {
    notice(entry, state, 'notConverted', 'other', 'auth: basic',
      'Basic authorization here uses a username or password that a script saves from a response. Flows cannot encode it while running, so no Authorization header was added to this step.');
  } else if (missing) {
    info(state, missing).unresolved = true;
    notice(entry, state, 'notConverted', 'other', 'auth: basic',
      'Basic authorization here uses {{' + missing + '}}, which is not defined in the collection or the environment file, so no Authorization header was added to this step.');
  } else {
    setHeader(entry, 'Authorization', 'Basic ' + Buffer.from(user + ':' + pass, 'utf8').toString('base64'));
  }
}

function resolveDeep(value, context) {
  if (typeof value === 'string') return resolveString(value, context);
  if (Array.isArray(value)) return value.map(part => resolveDeep(part, context));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      Object.defineProperty(out, key, { value: resolveDeep(value[key], context), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return value;
}

function resolveString(input, context) {
  const { entry, index, state } = context;
  if (typeof input !== 'string' || !input.includes('{{')) return input;

  return input.replace(PLACEHOLDER, (match, name) => {
    if (name.startsWith('$')) {
      if (Object.prototype.hasOwnProperty.call(DYNAMIC, name)) return DYNAMIC[name];
      context.problems.push({ type: 'dynamic', name });
      return match;
    }
    if (name.startsWith('.')) return match; // already flow syntax

    context.used.push(name);
    const capturedAt = state.capturedBy.get(name);

    if (capturedAt && capturedAt.some(position => position < index)) {
      return '{{ .captures.' + safeName(state, name) + ' }}';
    }
    if (state.staticValues.has(name)) {
      const safe = safeName(state, name);
      state.variables[safe] = state.staticValues.get(name);
      return '{{ .vars.' + safe + ' }}';
    }
    if (capturedAt) {
      context.problems.push({ type: 'early', name });
      return '{{ .captures.' + safeName(state, name) + ' }}';
    }
    context.problems.push({ type: 'missing', name });
    const safe = safeName(state, name);
    if (!(safe in state.variables)) state.variables[safe] = '';
    return '{{ .vars.' + safe + ' }}';
  });
}

/* ------------------------------------------------------------------ */
/* Finishing                                                            */
/* ------------------------------------------------------------------ */

function finishNode(entry, state) {
  const { node } = entry;

  if (entry.headers.size) {
    node.headers = {};
    for (const [name, value] of entry.headers.values()) {
      Object.defineProperty(node.headers, name, { value, enumerable: true, writable: true, configurable: true });
    }
  }
  if (node.body !== undefined) {
    // Keep a stable, readable key order: body after headers.
    const body = node.body;
    delete node.body;
    node.body = body;
  }

  // The engine expects status 200 only when a step has no checks at all.
  // With any check present the status is unconstrained, exactly as in Postman.
  if (!entry.validations.length) {
    notice(entry, state, 'partial', 'statusCheck', '',
      'This request had no checks in Postman, so any status passed there. A flow step with no checks at all expects status 200. Add a status check if this request normally returns something else.');
  }
  if (entry.validations.length) node.validations = entry.validations;
  if (entry.captures.length) node.captures = entry.captures;

  const notes = entry.noteList.map(note => {
    const item = note.reportItem || note;
    return {
      status: item.status,
      source: item.source,
      reason: item.reason,
      kind: item.kind,
      scope: note.scope || 'request',
      scriptType: note.scriptType || null,
      line: note.line || null
    };
  }).filter(note => note.status === 'partial' || note.status === 'notConverted');
  if (notes.length) node.importNotes = notes;
}

function buildResult(state) {
  const summary = { statements: state.items.length, converted: 0, partial: 0, notConverted: 0, ignored: 0 };
  for (const item of state.items) summary[item.status]++;

  const variables = [];
  for (const [name, record] of state.variableInfo) {
    let resolution = 'unresolved';
    if (state.capturedBy.has(name)) resolution = 'capture';
    else if (state.staticValues.has(name)) resolution = 'environment';
    const row = { name, flowName: safeName(state, name), setBy: [...record.setBy], usedBy: [...record.usedBy], resolution };
    if (resolution === 'capture' && record.unresolved) row.usedBeforeSet = true;
    variables.push(row);
  }

  const config = {};
  if (Object.keys(state.variables).length) config.variables = { ...state.variables };
  config.nodes = state.entries.map(entry => entry.node);

  return {
    formatVersion: FORMAT_VERSION,
    source: { collectionName: state.collectionName, requestCount: state.entries.length },
    config,
    report: {
      summary: { ...summary, notices: state.notices.length },
      items: state.items,
      notices: state.notices,
      variables
    }
  };
}

/** A finding that does not come from one script line (auth, body, variables). */
function notice(entry, state, status, kind, source, reason) {
  const record = { nodeId: entry.node.id, requestName: entry.requestName, status, kind, source, reason };
  state.notices.push(record);
  entry.noteList.push({ status, kind, source, reason, scope: 'request', scriptType: null, line: null });
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                        */
/* ------------------------------------------------------------------ */

function makeId(name, ids) {
  let id = name.replace(/^\d+\.\s*/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  if (!id) id = 'node';
  let candidate = id;
  for (let counter = 2; ids.has(candidate); counter++) candidate = id + '-' + counter;
  ids.add(candidate);
  return candidate;
}

function addUnique(list, rule) {
  const key = JSON.stringify(rule);
  const existing = list.findIndex(other => JSON.stringify(other) === key);
  if (existing !== -1) return existing;
  list.push(rule);
  return list.length - 1;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function plain(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

function clip(value, limit) {
  const trimmed = String(value).trim().replace(/\s+/g, ' ');
  return trimmed.length > limit ? trimmed.slice(0, limit) + ' …' : trimmed;
}

module.exports = { convert, InvalidCollectionError, FORMAT_VERSION };
