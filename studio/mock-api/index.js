'use strict';

const http = require('node:http');

function createMock() {
  return http.createServer((request, response) => {
    request.resume();
    const reply = (status, body, headers = {}) => {
      response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      response.end(JSON.stringify(body));
    };

    if (request.method === 'POST' && request.url === '/tickets') {
      return reply(201, { id: 42, state: 'open' }, { 'X-Trace': 'demo-42' });
    }
    if (request.method === 'GET' && request.url === '/tickets/42') {
      if (request.headers['x-trace'] !== 'demo-42') {
        return reply(400, { error: 'Send the X-Trace value from Create ticket.' });
      }
      return reply(200, { id: 42, state: 'open' });
    }
    reply(404, { error: 'Unknown demo request.' });
  });
}

if (require.main === module) {
  createMock().listen(4381, '127.0.0.1', () => {
    console.log('Stitchcall ticket demo running at http://127.0.0.1:4381');
  });
}

module.exports = { createMock };
