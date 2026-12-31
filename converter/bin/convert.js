#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { convert } = require('..');

const USAGE = [
  'Usage: node bin/convert.js <collection.json> [--env <env.json>] [--out <flow.json>] [--report <report.json>]',
  '',
  '  --env     Postman environment file to read variable values from',
  '  --out     Write the flow config to this file',
  '  --report  Write the conversion report to this file',
  '',
  'With neither --out nor --report, the full conversion result is printed.',
  'Exit codes: 0 converted (even with unconverted lines), 2 invalid input.'
].join('\n');

function fail(message) {
  console.error('Error: ' + message);
  process.exit(2);
}

function readJson(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(path.resolve(file), 'utf8');
  } catch (error) {
    fail('Cannot read the ' + label + ' file "' + file + '" (' + error.code + ').');
  }
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error) {
    fail('The ' + label + ' file "' + file + '" is not valid JSON.');
  }
}

function writeJson(file, data) {
  try {
    fs.writeFileSync(path.resolve(file), JSON.stringify(data, null, 2) + '\n');
  } catch (error) {
    fail('Cannot write "' + file + '" (' + error.code + ').');
  }
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}

const options = {};
let collectionFile = null;
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (['--env', '--out', '--report'].includes(arg)) {
    if (!args[index + 1]) fail(arg + ' needs a file name.\n\n' + USAGE);
    options[arg.slice(2)] = args[++index];
  } else if (arg.startsWith('--')) {
    fail('Unknown option ' + arg + '.\n\n' + USAGE);
  } else if (!collectionFile) {
    collectionFile = arg;
  } else {
    fail('Only one collection file can be converted at a time.\n\n' + USAGE);
  }
}
if (!collectionFile) fail('No collection file given.\n\n' + USAGE);

const collection = readJson(collectionFile, 'collection');
const environment = options.env ? readJson(options.env, 'environment') : undefined;

let result;
try {
  result = convert(collection, { environment });
} catch (error) {
  if (error.code === 'INVALID_COLLECTION') fail(error.message);
  throw error;
}

if (options.out) writeJson(options.out, result.config);
if (options.report) writeJson(options.report, result.report);
if (!options.out && !options.report) console.log(JSON.stringify(result, null, 2));

const { summary } = result.report;
console.error(
  'Converted "' + result.source.collectionName + '": ' + result.source.requestCount + ' requests, ' +
  summary.statements + ' script lines (' + summary.converted + ' converted, ' + summary.partial + ' partly, ' +
  summary.notConverted + ' not converted, ' + summary.ignored + ' ignored), ' + summary.notices + ' other notes.'
);
