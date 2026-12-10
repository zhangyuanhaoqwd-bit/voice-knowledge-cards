'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { createApp } = require('../server');
const { buildLocalCard } = require('../lib/card');

const RECORDED_AT = '2026-12-08T12:00:00.000Z';
const SAMPLE =
  '今天讨论了下周的发布计划。我们决定先修复登录问题，再发布灰度版本。小王负责在明天下午完成修复。';

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        base: `http://127.0.0.1:${server.address().port}`,
      });
    });
    server.on('error', reject);
  });
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

async function jsonRequest(base, path, body, method = 'POST') {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}

let defaultServer;
let defaultBase;
let mockServer;
let mockBase;
let lastCardRequest;
let lastMailRequest;

before(async () => {
  const defaultApp = createApp({ env: {} });
  const defaultListener = await listen(defaultApp);
  defaultServer = defaultListener.server;
  defaultBase = defaultListener.base;

  const mockApp = createApp({
    env: {},
    generateCard: async (input) => {
      lastCardRequest = input;
      return {
        card: buildLocalCard(input),
        engine: 'local',
        aiConfigured: false,
        model: null,
      };
    },
    sendEmail: async ({ to, card, cards, documents, format }) => {
      lastMailRequest = { to, card, cards, documents, format };
      return { provider: 'test', id: 'message-1' };
    },
  });
  const mockListener = await listen(mockApp);
  mockServer = mockListener.server;
  mockBase = mockListener.base;
});

after(async () => {
  await Promise.all([close(defaultServer), close(mockServer)]);
});

test('health and config endpoints expose no secrets or hardcoded mail address', async () => {
  const health = await jsonRequest(defaultBase, '/api/health', undefined, 'GET');
  assert.equal(health.response.status, 200);
  assert.equal(health.data.ok, true);

  const config = await jsonRequest(defaultBase, '/api/config', undefined, 'GET');
  assert.equal(config.response.status, 200);
  assert.equal(config.data.appName, '录音转知识卡片工具');
  assert.equal(config.data.mailConfigured, false);
  assert.equal(config.data.aiConfigured, false);
  assert.equal(config.data.maxRecordingSeconds, 3600);
  assert.equal(JSON.stringify(config.data).includes('@'), false);
});

test('the public page is served with strict security headers', async () => {
  const response = await fetch(`${defaultBase}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(
    response.headers.get('content-security-policy'),
    /connect-src 'self' https:\/\/voice-knowledge-cards\.zhangyuanhaoqwd\.workers\.dev/,
  );
  assert.match(response.headers.get('permissions-policy'), /microphone=\(self\)/);
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('x-permitted-cross-domain-policies'), 'none');
  const html = await response.text();
  assert.match(html, /录音转知识卡片/);
  assert.match(html, /开始录制/);
  assert.match(html, /结束录制/);
});

test('card API validates empty transcripts', async () => {
  const { response, data } = await jsonRequest(defaultBase, '/api/card', {
    transcript: '   ',
  });
  assert.equal(response.status, 422);
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'EMPTY_TRANSCRIPT');
  assert.match(data.error.message, /没有可整理/);
});

test('card API returns a structured card and standard Markdown', async () => {
  const { response, data } = await jsonRequest(defaultBase, '/api/card', {
    transcript: SAMPLE,
    recordedAt: RECORDED_AT,
    timeZone: 'Asia/Shanghai',
    durationSeconds: 42,
    mode: 'recording',
  });
  assert.equal(response.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.card.transcript, SAMPLE);
  assert.equal(data.card.recordedAt, RECORDED_AT);
  assert.equal(data.card.durationSeconds, 42);
  assert.equal(data.engine, 'local');
  assert.ok(data.card.title.length > 0);
  assert.ok(data.card.summaryPoints.length >= 2);
  assert.match(data.markdown, /^---\n/);
  assert.match(data.markdown, /## 摘要要点/);
  assert.match(data.markdown, /## 原始转录/);
  assert.match(data.markdown, /recorded_at/);
});

test('card API forwards mode, time zone, and duration to the generator', async () => {
  const { response, data } = await jsonRequest(mockBase, '/api/card', {
    transcript: SAMPLE,
    recordedAt: RECORDED_AT,
    timeZone: 'America/New_York',
    durationSeconds: 97,
    mode: 'manual',
  });
  assert.equal(response.status, 200);
  assert.equal(data.ok, true);
  assert.equal(lastCardRequest.mode, 'manual');
  assert.equal(lastCardRequest.timeZone, 'America/New_York');
  assert.equal(lastCardRequest.durationSeconds, 97);
  assert.equal(lastCardRequest.recordedAt, RECORDED_AT);
});

test('card API rejects oversized transcripts with a clear message', async () => {
  const { response, data } = await jsonRequest(defaultBase, '/api/card', {
    transcript: '测'.repeat(30001),
  });
  assert.equal(response.status, 413);
  assert.equal(data.error.code, 'TRANSCRIPT_TOO_LONG');
});

test('email API validates recipient format before trying to send', async () => {
  const card = buildLocalCard({
    transcript: SAMPLE,
    recordedAt: RECORDED_AT,
    timeZone: 'Asia/Shanghai',
    durationSeconds: 42,
    mode: 'recording',
  });
  const { response, data } = await jsonRequest(defaultBase, '/api/send-email', {
    to: 'not-an-email',
    card,
  });
  assert.equal(response.status, 422);
  assert.equal(data.error.code, 'INVALID_EMAIL');
});

test('email API reports missing mail configuration without leaking internals', async () => {
  const card = buildLocalCard({
    transcript: SAMPLE,
    recordedAt: RECORDED_AT,
    timeZone: 'Asia/Shanghai',
    durationSeconds: 42,
    mode: 'recording',
  });
  const { response, data } = await jsonRequest(defaultBase, '/api/send-email', {
    to: 'person@example.com',
    card,
  });
  assert.equal(response.status, 503);
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'MAIL_NOT_CONFIGURED');
  assert.match(data.error.message, /尚未配置/);
  assert.equal(JSON.stringify(data).includes('SMTP_PASS'), false);
});

test('email API sends a validated card through the configured provider', async () => {
  const card = buildLocalCard({
    transcript: SAMPLE,
    recordedAt: RECORDED_AT,
    timeZone: 'Asia/Shanghai',
    durationSeconds: 42,
    mode: 'recording',
  });
  const { response, data } = await jsonRequest(mockBase, '/api/send-email', {
    to: 'Person@Example.com',
    card: { ...card, injected: 'ignored' },
  });
  assert.equal(response.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.provider, 'test');
  assert.equal(lastMailRequest.to, 'person@example.com');
  assert.equal(Object.hasOwn(lastMailRequest.card, 'injected'), false);
  assert.equal(lastMailRequest.card.transcript, SAMPLE);
});

test('malformed JSON receives a friendly 400 response', async () => {
  const response = await fetch(`${defaultBase}/api/card`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad json',
  });
  assert.equal(response.status, 400);
  const data = await response.json();
  assert.equal(data.error.code, 'INVALID_JSON');
});

test('unknown API routes and pages return friendly 404 responses', async () => {
  const api = await jsonRequest(defaultBase, '/api/nope', undefined, 'GET');
  assert.equal(api.response.status, 404);
  assert.equal(api.data.error.code, 'NOT_FOUND');

  const page = await fetch(`${defaultBase}/missing-page`, {
    headers: { Accept: 'text/html' },
  });
  assert.equal(page.status, 404);
  assert.match(await page.text(), /这页声音/);
});

test('card API returns a generic error when generation throws', async () => {
  const app = createApp({
    env: {},
    generateCard: async () => {
      throw new Error('internal stack trace with secret');
    },
  });
  const { server, base } = await listen(app);
  try {
    const { response, data } = await jsonRequest(base, '/api/card', {
      transcript: SAMPLE,
      recordedAt: RECORDED_AT,
      timeZone: 'Asia/Shanghai',
    });
    assert.equal(response.status, 500);
    assert.equal(data.error.code, 'CARD_FAILED');
    assert.equal(JSON.stringify(data).includes('stack trace'), false);
  } finally {
    await close(server);
  }
});

test('email API accepts up to ten summary-only cards and strips original transcripts', async () => {
  const cards = Array.from({ length: 10 }, (_, i) => ({ title: `文档${i}`, summaryPoints: ['摘要'], transcript: 'PRIVATE' }));
  const result = await jsonRequest(mockBase, '/api/send-email', { to: 'test@example.com', cards });
  assert.equal(result.response.status, 200); assert.equal(lastMailRequest.cards.length, 10); assert.equal(lastMailRequest.cards[0].transcript, undefined);
  const invalid = await jsonRequest(mockBase, '/api/send-email', { to: 'test@example.com', cards: cards.concat(cards[0]) });
  assert.equal(invalid.response.status, 422);
});

test('email API sends selected transcripts as a document package', async () => {
  let captured;
  const app = createApp({
    env: {},
    generateCard: async () => { throw new Error('unused'); },
    sendEmail: async ({ to, documents }) => {
      captured = { to, documents };
      return { provider: 'test', id: 'message-2' };
    },
  });
  const listener = await listen(app);
  try {
    const documents = [
      { name: '访谈一', content: '今天聊了产品和团队。', recordedAtLabel: '2026-12-10' },
      { name: '访谈二', content: '复盘上线的三个问题。' },
    ];
    const result = await jsonRequest(listener.base, '/api/send-email', { to: 'test@example.com', documents });
    assert.equal(result.response.status, 200);
    assert.equal(captured.documents.length, 2);
    assert.equal(captured.documents[1].content, '复盘上线的三个问题。');

    const invalid = await jsonRequest(listener.base, '/api/send-email', {
      to: 'test@example.com',
      documents: [{ name: '空文档', content: '   ' }],
    });
    assert.equal(invalid.response.status, 422);
    assert.equal(invalid.data.error.code, 'INVALID_DOCUMENTS');
  } finally {
    await close(listener.server);
  }
});

function postFrom(base, path, origin, body) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body),
  });
}

test('browser POSTs from another origin are rejected before any work starts', async () => {
  const ownOrigin = defaultBase;
  const blocked = await postFrom(defaultBase, '/api/card', 'https://evil.example', {
    transcript: SAMPLE,
  });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error.code, 'ORIGIN_NOT_ALLOWED');

  const allowed = await postFrom(defaultBase, '/api/card', ownOrigin, { transcript: SAMPLE });
  assert.equal(allowed.status, 200);

  // 非浏览器客户端（无 Origin）仍然可用，靠限流兜底。
  const cli = await jsonRequest(defaultBase, '/api/card', { transcript: SAMPLE });
  assert.equal(cli.response.status, 200);
});

test('ALLOWED_ORIGIN pins the only accepted browser origin', async () => {
  const app = createApp({ env: { ALLOWED_ORIGIN: 'https://app.example' } });
  const { server, base } = await listen(app);
  try {
    const blocked = await postFrom(base, '/api/card', 'https://evil.example', {
      transcript: SAMPLE,
    });
    assert.equal(blocked.status, 403);

    const allowed = await postFrom(base, '/api/card', 'https://app.example', {
      transcript: SAMPLE,
    });
    assert.equal(allowed.status, 200);
  } finally {
    await close(server);
  }
});

test('email API forwards the requested attachment format', async () => {
  const card = buildLocalCard({ transcript: SAMPLE, recordedAt: RECORDED_AT, timeZone: 'Asia/Shanghai', durationSeconds: 42 });
  const ok = await jsonRequest(mockBase, '/api/send-email', { to: 'person@example.com', card, format: 'zettel' });
  assert.equal(ok.response.status, 200);
  assert.equal(lastMailRequest.format, 'zettel');

  const bad = await jsonRequest(mockBase, '/api/send-email', { to: 'person@example.com', card, format: 'pdf' });
  assert.equal(bad.response.status, 422);
  assert.equal(bad.data.error.code, 'INVALID_FORMAT');
});
