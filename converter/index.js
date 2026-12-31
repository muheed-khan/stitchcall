'use strict';

const { convert, InvalidCollectionError, FORMAT_VERSION } = require('./lib/convert');
const { analyzeScript } = require('./lib/script');

module.exports = { convert, analyzeScript, InvalidCollectionError, FORMAT_VERSION };
