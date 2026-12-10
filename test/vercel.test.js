'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('Vercel serverless entrypoints export callable Express handlers', () => {
  for (const name of ['card', 'send-email', 'config', 'health']) {
    const handler = require(path.join(root, 'api', `${name}.js`));
    assert.equal(typeof handler, 'function', `${name} should export a request handler`);
  }
});

test('Vercel config limits API duration and applies security headers to static assets', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  assert.equal(config.functions['api/*.js'].maxDuration, 60);
  const headers = new Map(
    config.headers[0].headers.map((header) => [header.key, header.value]),
  );
  assert.match(headers.get('Content-Security-Policy'), /script-src 'self'/);
  assert.match(headers.get('Permissions-Policy'), /microphone=\(self\)/);
  assert.equal(headers.get('X-Frame-Options'), 'DENY');
  assert.equal(headers.get('X-Permitted-Cross-Domain-Policies'), 'none');
  assert.match(headers.get('Strict-Transport-Security'), /includeSubDomains/);
});
