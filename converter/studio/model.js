// Flow editor logic without any page code, so it can be unit tested.
export const OPS = [
  ['exists', 'exists'], ['missing', 'is missing'], ['equals', 'equals'], ['notEquals', 'is not'],
  ['greaterThan', 'is more than'], ['lessThan', 'is less than'],
  ['greaterThanOrEqual', 'is at least'], ['lessThanOrEqual', 'is at most'],
  ['contains', 'contains'], ['type', 'is of type']
];
const RULE_OPS = OPS.map(([key]) => key).filter(key => key !== 'missing');
const PLACEHOLDER = /\{\{\s*\.(captures|vars|input|responses)\.([^{}\s]+)\s*\}\}/g;
const SAVED_REF = /\{\{\s*\.captures\.([\w.-]+)\s*\}\}/g;
const TOKEN = /\{([\w$][\w.$[\]-]*)\}/g;

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => (typeof value === 'string' ? value : JSON.stringify(value));

/* ---------- names: {token} on screen, {{ .captures.token }} in the file ---------- */

/** Every saved value in the flow, in order, with its colour number. */
export function savedValues(config) {
  const colours = new Map();
  const list = [];
  config.nodes.forEach((node, step) => (node.captures || []).forEach((rule, index) => {
    if (!colours.has(rule.name)) colours.set(rule.name, colours.size % 4);
    list.push({ name: rule.name, step, index, rule, colour: colours.get(rule.name) });
  }));
  return list;
}

function names(config) {
  return { saved: new Set(savedValues(config).map(value => value.name)), vars: config.variables || {}, ids: new Set(config.nodes.map(node => node.id)) };
}

export function friendly(value, config) {
  const known = names(config);
  return String(value).replace(PLACEHOLDER, (match, kind, name) => {
    if (kind === 'captures') return known.saved.has(name) ? `{${name}}` : match;
    if (kind === 'vars') return !Object.hasOwn(known.vars, name) ? match : known.saved.has(name) ? `{vars.${name}}` : `{${name}}`;
    if (kind === 'input') return `{input.${name}}`;
    return known.ids.has(name.split('.')[0]) && !known.saved.has(name) ? `{${name}}` : match;
  }).replace(/\{\{\s*(\$guid|\$timestamp)\s*\}\}/g, '{$1}');
}

export function real(value, config) {
  const known = names(config);
  // Keep full placeholders as typed; only single-brace names are translated.
  return String(value).split(/(\{\{[^{}]*\}\})/).map((part, index) => (index % 2 ? part : part.replace(TOKEN, (match, name) => {
    if (name === '$guid' || name === '$timestamp') return `{{ ${name} }}`;
    if (known.saved.has(name)) return `{{ .captures.${name} }}`;
    if (Object.hasOwn(known.vars, name)) return `{{ .vars.${name} }}`;
    if (name.startsWith('vars.') && Object.hasOwn(known.vars, name.slice(5))) return `{{ .vars.${name.slice(5)} }}`;
    if (name.startsWith('input.')) return `{{ .input.${name.slice(6)} }}`;
    if (name.includes('.') && known.ids.has(name.split('.')[0])) return `{{ .responses.${name} }}`;
    return match;
  }))).join('');
}

/** Splits a path into plain text and coloured names for the step list. */
export function segments(url, config) {
  const colours = new Map(savedValues(config).map(value => [value.name, value.colour]));
  return friendly(url, config).split(/(\{[^{}]+\})/).filter(Boolean).map(part => {
    const name = part.slice(1, -1);
    return part.startsWith('{') && colours.has(name) ? { text: name, colour: colours.get(name) } : { text: part };
  });
}

const refs = part => new Set([...JSON.stringify(part ?? null).matchAll(SAVED_REF)].map(match => match[1]));
const sent = node => ({ url: node.url, headers: node.headers, body: node.body, validations: node.validations });
export const uses = (node, name) => refs(sent(node)).has(name);

/** Names a step needs that no earlier step saves. */
export function missingNames(config, step) {
  const saved = new Set(savedValues(config).filter(value => value.step < step).map(value => value.name));
  return [...refs({ ...sent(config.nodes[step]), defaults: (config.defaults || {}).headers })].filter(name => !saved.has(name));
}

export function renameSaved(config, from, to) {
  if (!/^\w[\w-]*$/.test(to)) return 'Use letters, numbers, dashes and underscores.';
  if (from !== to && savedValues(config).some(value => value.name === to)) return `"${to}" is already used.`;
  const swap = value => {
    if (typeof value === 'string') return value.replace(SAVED_REF, (match, name) => (name === from ? `{{ .captures.${to} }}` : match));
    if (Array.isArray(value)) return value.map(swap);
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, swap(inner)]));
    return value;
  };
  if (config.defaults) config.defaults = swap(config.defaults);
  config.nodes = config.nodes.map(swap);
  for (const node of config.nodes) for (const rule of node.captures || []) if (rule.name === from) rule.name = to;
  return '';
}

export function freshName(config, wanted) {
  const taken = new Set([...savedValues(config).map(value => value.name), ...Object.keys(config.variables || {})]);
  const base = String(wanted).replace(/[^\w]+/g, '_').replace(/^_+|_+$/g, '') || 'value';
  let name = base;
  for (let n = 2; taken.has(name); n++) name = base + n;
  return name;
}

export function freshId(config, wanted) {
  const taken = new Set(config.nodes.map(node => node.id));
  let id = wanted;
  for (let n = 2; taken.has(id); n++) id = wanted + n;
  return id;
}

/* ---------- typed values in text fields, without losing the type ---------- */

export function showValue(value, config) {
  if (typeof value !== 'string') return friendly(JSON.stringify(value) ?? '', config);
  let looksTyped = false;
  try { JSON.parse(value); looksTyped = true; } catch { /* ordinary text */ }
  return friendly(looksTyped ? JSON.stringify(value) : value, config);
}

export function parseValue(input, config) {
  const value = real(input, config);
  try {
    const parsed = JSON.parse(value);
    // Long numbers and forms like 1.0 would change, so they stay text.
    if (typeof parsed === 'number' && String(parsed) !== value.trim()) return value;
    return parsed;
  } catch { return value; }
}

export const toRows = (object, config) => Object.entries(object || {}).map(([k, v]) => ({ k, v: showValue(v, config) }));
export const fromRows = (rows, config, asText = false) =>
  Object.fromEntries(rows.filter(row => row.k).map(row => [row.k, asText ? real(row.v, config) : parseValue(row.v, config)]));

/* ---------- responses ---------- */

/** Lists the values in a response that a flow can address. */
export function responseFields(body) {
  const out = [];
  const visit = (value, path) => {
    if (Array.isArray(value) && value.length) return visit(value[0], path + (!path || path.endsWith(']') ? '.[0]' : '[0]'));
    if (isObject(value) && Object.keys(value).length) {
      for (const [key, inner] of Object.entries(value)) if (/^[\w$@-]+$/.test(key)) visit(inner, `${path}.${key}`);
      return;
    }
    out.push({ path: path || '.', value });
  };
  if (body !== undefined && body !== '') visit(body, '');
  return out;
}

export const fieldLabel = path => path.replace(/^\.(\[0\]\.)?/, '') || 'whole response';
export const lastPart = path => (path.match(/[\w$@-]+(?=(\[\d+\])*$)/) || ['value'])[0];

/* ---------- checks ---------- */

/** One row per condition, so a rule with two conditions shows as two rows. */
export function checkRows(validations) {
  return (validations || []).flatMap((rule, index) => {
    if ('httpStatusCode' in rule) return [{ index, kind: 'status', label: 'Status', op: 'equals', key: 'httpStatusCode', value: rule.httpStatusCode }];
    if ('httpStatusCodeIn' in rule) return [{ index, kind: 'status', label: 'Status', op: 'equals', key: 'httpStatusCodeIn', value: rule.httpStatusCodeIn.join(', ') }];
    if ('responseTimeLessThan' in rule) return [{ index, kind: 'time', label: 'Time in ms', op: 'lessThan', key: 'responseTimeLessThan', value: rule.responseTimeLessThan }];
    const kind = 'header' in rule ? 'header' : 'field';
    const label = kind === 'header' ? rule.header : rule.jsonpath;
    // "type" beside "equals" only makes the comparison strict; it is not its own row.
    const keys = RULE_OPS.filter(key => key in rule && !(key === 'type' && 'equals' in rule));
    if (!keys.length) return [{ index, kind, label, op: 'exists', key: 'exists', value: true }];
    return keys.map(key => ({ index, kind, label, key, op: key === 'exists' && rule.exists === false ? 'missing' : key, value: rule[key] }));
  });
}

export function setCheck(rule, row, op, input, config) {
  const next = { ...rule };
  if (row.kind === 'status') {
    const codes = String(input).split(/[\s,]+/).filter(Boolean).map(Number);
    if (!codes.length || codes.some(code => !Number.isInteger(code) || code < 100 || code > 599)) return null;
    return codes.length === 1 ? { httpStatusCode: codes[0] } : { httpStatusCodeIn: codes };
  }
  if (row.kind === 'time') {
    const ms = Number(input);
    return String(input).trim() && Number.isFinite(ms) && ms >= 0 ? { responseTimeLessThan: ms } : null;
  }
  delete next[row.key];
  if (row.key === 'equals') delete next.type;
  if (op === 'exists' || op === 'missing') next.exists = op === 'exists';
  else if (op === 'type' || op === 'contains' || row.kind === 'header') next[op] = real(input, config);
  else {
    const value = parseValue(input, config);
    next[op] = value !== null && typeof value === 'object' ? real(input, config) : value;
    if (op === 'equals' && ['number', 'boolean'].includes(typeof value)) next.type = typeof value;
  }
  return next;
}

export function removeCheck(rules, row) {
  const rule = { ...rules[row.index] };
  delete rule[row.key];
  if (row.key === 'equals') delete rule.type;
  const left = RULE_OPS.some(key => key in rule);
  return left ? rules.map((other, index) => (index === row.index ? rule : other)) : rules.filter((_, index) => index !== row.index);
}

export const shown = value => (value === undefined ? 'nothing' : text(value));

/** What the response held for a check that failed. */
export function failureText(result, response) {
  if (result.type === 'jsonpath') return 'Failed: got ' + shown(result.value);
  if (result.type === 'header') {
    const key = Object.keys(response?.headers || {}).find(name => name.toLowerCase() === String(result.header).toLowerCase());
    return 'Failed: got ' + shown(key && response.headers[key]);
  }
  return 'Failed: got ' + shown(result.actual) + (result.type === 'responseTimeLessThan' ? ' ms' : '');
}

/* ---------- expected status set in Defaults ---------- */

const isStatus = rule => 'httpStatusCode' in rule || 'httpStatusCodeIn' in rule;
export const defaultStatus = config => (config.defaults?.validations || []).find(isStatus)?.httpStatusCode ?? '';

/**
 * The engine adds default checks to a step's own. A step with its own status
 * must therefore opt out, and carries the other default checks itself.
 */
export function settleStatus(config, node) {
  const defaults = config.defaults?.validations || [];
  if (!defaults.some(isStatus) || node.skipDefaultValidations || !(node.validations || []).some(isStatus)) return;
  node.skipDefaultValidations = true;
  node.validations = [...defaults.filter(rule => !isStatus(rule)), ...node.validations];
}

export function setDefaultStatus(config, input) {
  const code = Number(input);
  const clear = !String(input).trim();
  if (!clear && (!Number.isInteger(code) || code < 100 || code > 599)) return false;
  const defaults = (config.defaults ||= {});
  const rest = (defaults.validations || []).filter(rule => !isStatus(rule));
  delete defaults.status; // older files carried this, but the engine never read it
  defaults.validations = clear ? rest : [{ httpStatusCode: code }, ...rest];
  if (!defaults.validations.length) delete defaults.validations;
  config.nodes.forEach(node => settleStatus(config, node));
  return true;
}

/** Default checks that run before the step's own, used to line up results. */
export const inheritedCount = (config, node) => (node.skipDefaultValidations ? 0 : (config.defaults?.validations || []).length);

/* ---------- server events ---------- */

/** Feeds text chunks in, calls handle(event, data) for each complete event. */
export function eventReader(handle) {
  let buffer = '';
  return chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(block);
      const data = /^data: (.*)$/m.exec(block);
      if (event && data) handle(event[1], JSON.parse(data[1]));
    }
  };
}
