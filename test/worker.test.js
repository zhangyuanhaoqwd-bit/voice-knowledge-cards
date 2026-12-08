'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const ORIGIN = 'https://zhangyuanhaoqwd-bit.github.io';

async function loadWorker() {
  return (await import('../worker/src/index.js')).default;
}

function env(overrides = {}) {
  return {
    ALLOWED_ORIGIN: ORIGIN,
    ...overrides,
  };
}

function request(path, options = {}) {
  return new Request(`https://worker.example.test${path}`, {
    headers: { Origin: ORIGIN, ...(options.headers || {}) },
    ...options,
  });
}

test('Worker config reports whether Resend is configured without exposing secrets', async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(request('/api/config'), env());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.mailConfigured, false);
  assert.equal(data.localCardOnly, true);
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(JSON.stringify(data).includes('RESEND'), false);
});

test('Worker rejects disallowed origins and invalid recipients', async () => {
  const worker = await loadWorker();
  const blocked = await worker.fetch(
    new Request('https://worker.example.test/api/config', {
      headers: { Origin: 'https://evil.example' },
    }),
    env(),
  );
  assert.equal(blocked.status, 403);

  const invalid = await worker.fetch(
    request('/api/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: 'not-an-email',
        card: {
          title: '测试',
          summaryPoints: ['要点'],
          transcript: '这是一段合法的原始转录。',
          recordedAt: '2026-12-08T12:00:00.000Z',
          timeZone: 'Asia/Shanghai',
          durationSeconds: 10,
        },
      }),
    }),
    env({ RESEND_API_KEY: 're_test', MAIL_FROM: 'VoiceCard <card@example.com>' }),
  );
  assert.equal(invalid.status, 422);
  const data = await invalid.json();
  assert.equal(data.error.code, 'INVALID_EMAIL');
});

test('Worker sends a Resend request with a server-built Markdown attachment', async () => {
  const worker = await loadWorker();
  let captured;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({ id: 'email_worker_1' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const response = await worker.fetch(
      request('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: 'person@example.com',
          card: {
            title: 'Worker 测试卡片',
            summaryPoints: ['第一条要点', '第二条要点'],
            transcript: '这是完整的原始转录文本，用于验证附件内容。',
            recordedAt: '2026-12-08T12:00:00.000Z',
            timeZone: 'Asia/Shanghai',
            durationSeconds: 30,
            tags: ['测试'],
            mode: 'manual',
          },
        }),
      }),
      env({
        RESEND_API_KEY: 're_test',
        MAIL_FROM: 'VoiceCard <card@example.com>',
      }),
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.provider, 'resend');
    assert.equal(captured.url, 'https://api.resend.com/emails');
    assert.equal(captured.options.headers.Authorization, 'Bearer re_test');
    const payload = JSON.parse(captured.options.body);
    assert.deepEqual(payload.to, ['person@example.com']);
    assert.match(payload.subject, /Worker 测试卡片/);
    assert.match(payload.html, /原始转录/);
    assert.equal(payload.attachments.length, 1);
    assert.match(payload.attachments[0].filename, /^knowledge-card-/);
    const markdown = Buffer.from(payload.attachments[0].content, 'base64').toString('utf8');
    assert.match(markdown, /## 摘要要点/);
    assert.match(markdown, /这是完整的原始转录文本/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
