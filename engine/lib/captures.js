const { extractValue } = require('./utils');

function readHeader(headers, name) {
  const key = Object.keys(headers || {}).find(key => key.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : headers[key];
}

function validStatus(code) {
  return Number.isInteger(code) && code >= 100 && code <= 599;
}

function captureError(rule) {
  if (!rule || typeof rule.name !== 'string' || !/^[\w.-]+$/.test(rule.name)) {
    return 'A capture needs a name using letters, numbers, underscores, dots or hyphens';
  }
  if (rule.optional !== undefined && typeof rule.optional !== 'boolean') return 'optional must be boolean';
  if (rule.whenStatus !== undefined && !validStatus(rule.whenStatus)) return 'Invalid whenStatus';
  switch (rule.from) {
    case 'body':
      if (typeof rule.path !== 'string' || !rule.path.startsWith('.')) return 'A body capture needs a dot path';
      break;
    case 'header':
      if (typeof rule.header !== 'string' || !rule.header.trim()) return 'A header capture needs a header name';
      break;
    case 'status':
      break;
    default:
      return 'Capture source must be body, header or status';
  }
}

function saveCaptures(rules = [], response, captures) {
  // Publish the whole step together, so failed steps cannot partially update the run.
  const pending = Object.create(null);
  for (const rule of rules) {
    if (rule.whenStatus !== undefined && rule.whenStatus !== response.status) continue;
    let value;
    switch (rule.from) {
      case 'body': value = extractValue(response.body, rule.path, true); break;
      case 'header': value = readHeader(response.headers, rule.header); break;
      case 'status': value = response.status; break;
    }
    if (value === undefined) {
      if (rule.optional) continue;
      throw new Error('Missing response value for capture ' + rule.name);
    }
    pending[rule.name] = value;
  }
  Object.assign(captures, pending);
}

module.exports = { captureError, validStatus, readHeader, saveCaptures };
