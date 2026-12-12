'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const ORIGIN = 'https://zhangyuanhaoqwd-bit.github.io';

async function loadWorker() {
  return (await import('../worker/src/index.js')).default;
}

function smtpEnv(overrides = {}) {
  return env({
    MAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.example.com', SMTP_PORT: '465',
    SMTP_USER: 'sender@example.com', SMTP_PASS: 'test-app-password',
    MAIL_FROM: '知识卡片 <sender@example.com>', ...overrides,
  });
}

function smtpRequest(overrides = {}) {
  return request('/api/send-email', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: 'recipient@example.com',
      card: {
        title: 'SMTP 知识卡片', summaryPoints: ['原始要点'],
        transcript: '完整的中文原始转录，用于验证 SMTP 附件。',
        recordedAt: '2026-12-08T12:00:00.000Z', timeZone: 'Asia/Shanghai',
        durationSeconds: 30,
      },
      ...overrides,
    }),
  });
}

test('SMTP readiness exposes no account, host or authorization code', async () => {
  const worker = await loadWorker();
  const data = await (await worker.fetch(request('/api/config'), smtpEnv())).json();
  assert.equal(data.mailConfigured, true);
  assert.equal(data.mailProvider, 'smtp');
  assert.equal(data.localCardOnly, true);
  for (const value of ['sender@example.com', 'smtp.example.com', 'test-app-password']) {
    assert.equal(JSON.stringify(data).includes(value), false);
  }
});

test('SMTP rejects incomplete credentials, plaintext, blocked ports and invalid sender headers', async () => {
  const worker = await loadWorker();
  for (const override of [
    { SMTP_PASS: '' }, { SMTP_USER: '' }, { SMTP_PORT: '25' },
    { SMTP_PORT: '587' }, { SMTP_SECURE: 'false' },
    { MAIL_FROM: 'sender@example.com\r\nBcc: other@example.com' },
  ]) {
    const response = await worker.fetch(smtpRequest(), smtpEnv(override));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'MAIL_NOT_CONFIGURED');
  }
});

test('worker-mailer gets a TLS connection and server-generated UTF-8 Markdown attachment', async () => {
  const { createWorker } = await import('../worker/src/index.js');
  let capturedConfig, capturedEmail, closed = false;
  const worker = createWorker({ loadMailer: async () => ({ WorkerMailer: {
    connect: async config => {
      capturedConfig = config;
      return { send: async email => { capturedEmail = email; }, close: async () => { closed = true; } };
    },
  } }) });
  const response = await worker.fetch(smtpRequest({ markdown: 'client-forged-attachment' }), smtpEnv());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).provider, 'smtp');
  assert.equal(capturedConfig.host, 'smtp.example.com');
  assert.equal(capturedConfig.secure, true);
  assert.equal(capturedConfig.startTls, false);
  assert.equal(capturedConfig.port, 465);
  assert.equal(capturedConfig.credentials.password, 'test-app-password');
  assert.equal(capturedConfig.logLevel, 4);
  assert.deepEqual(capturedEmail.from, { email: 'sender@example.com', name: '知识卡片' });
  assert.equal(capturedEmail.to, 'recipient@example.com');
  assert.match(capturedEmail.text, /完整的中文原始转录/);
  assert.match(capturedEmail.html, /原始转录/);
  assert.equal(capturedEmail.attachments[0].mimeType, 'text/markdown; charset=utf-8');
  const markdown = Buffer.from(capturedEmail.attachments[0].content, 'base64').toString('utf8');
  assert.match(markdown, /^---\n/);
  assert.match(markdown, /完整的中文原始转录/);
  assert.equal(markdown.includes('client-forged-attachment'), false);
  assert.equal(closed, true);
});

test('SMTP sending failures close the connection and do not expose provider errors', async () => {
  const { createWorker } = await import('../worker/src/index.js');
  let closed = false;
  const worker = createWorker({ loadMailer: async () => ({ WorkerMailer: {
    connect: async () => ({
      send: async () => { throw new Error('private-account secret-app-password'); },
      close: async () => { closed = true; },
    }),
  } }) });
  const response = await worker.fetch(smtpRequest(), smtpEnv());
  assert.equal(response.status, 502);
  assert.equal(closed, true);
  const text = await response.text();
  assert.equal(text.includes('secret-app-password'), false);
  assert.equal(text.includes('private-account'), false);
});

test('SMTP QUIT failure does not report a successfully accepted email as failed', async () => {
  const { createWorker } = await import('../worker/src/index.js');
  const worker = createWorker({ loadMailer: async () => ({ WorkerMailer: {
    connect: async () => ({ send: async () => {}, close: async () => { throw new Error('QUIT failed'); } }),
  } }) });
  assert.equal((await worker.fetch(smtpRequest(), smtpEnv())).status, 200);
});

test('an explicitly selected SMTP provider never silently switches to Resend', async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(request('/api/config'), smtpEnv({ SMTP_PASS: '', RESEND_API_KEY: 're_test' }));
  const data = await response.json();
  assert.equal(data.mailConfigured, false);
  assert.equal(data.mailProvider, null);
});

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

test('Worker sends ten summary cards as one ZIP email without original transcripts', async () => {
  const { createWorker } = await import('../worker/src/index.js');
  let payload, closed = false;
  const worker = createWorker({ loadMailer: async () => ({ WorkerMailer: {
    connect: async () => ({ send: async value => { payload = value; }, close: async () => { closed = true; } }),
  } }) });
  const cards = Array.from({ length: 5 }, (_, i) => ({ title: `文档 - 0${i + 1}`, summaryPoints: ['中文要点'], transcript: 'PRIVATE-RAW-TEXT', tags: [] }));
  const response = await worker.fetch(smtpRequest({ cards, card: undefined }), smtpEnv());
  assert.equal(response.status, 200); assert.equal(closed, true); assert.match(payload.subject, /5 张/);
  assert.equal(payload.attachments.length, 1); assert.equal(payload.attachments[0].mimeType, 'application/zip');
  const bytes = Buffer.from(payload.attachments[0].content, 'base64'); assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.doesNotMatch(bytes.toString('utf8'), /PRIVATE-RAW-TEXT/); assert.doesNotMatch(payload.text, /PRIVATE-RAW-TEXT/);
  const config = await (await worker.fetch(request('/api/config'), smtpEnv())).json();
  assert.equal(config.cardPackageVersion, 1); assert.equal(config.maxRecordingSeconds, 14400);
});

test('Worker sends selected transcripts as a document ZIP and rejects blank documents', async () => {
  const { createWorker } = await import('../worker/src/index.js');
  let payload;
  const worker = createWorker({ loadMailer: async () => ({ WorkerMailer: {
    connect: async () => ({ send: async value => { payload = value; }, close: async () => {} }),
  } }) });
  const documents = [
    { name: '访谈一', content: '今天聊了产品和团队。', recordedAtLabel: '2026-12-10' },
    { name: '访谈二', content: '复盘上线的三个问题。' },
  ];
  const response = await worker.fetch(smtpRequest({ documents, card: undefined }), smtpEnv());
  assert.equal(response.status, 200);
  assert.match(payload.subject, /2 份/);
  assert.equal(payload.attachments[0].filename, 'transcripts.zip');
  const bytes = Buffer.from(payload.attachments[0].content, 'base64');
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.match(bytes.toString('utf8'), /复盘上线的三个问题。/);

  const invalid = await worker.fetch(smtpRequest({ documents: [{ name: '空文档', content: '   ' }], card: undefined }), smtpEnv());
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error.code, 'INVALID_DOCUMENTS');
});

test('Worker rejects an eleventh card and invalid members before connecting SMTP', async () => {
  const { createWorker } = await import('../worker/src/index.js'); let connects = 0;
  const worker = createWorker({ loadMailer: async () => { connects++; throw new Error('should not connect'); } });
  for (const cards of [[], Array(11).fill({ title: 'a', summaryPoints: ['b'] }), [{ title: '空摘要', summaryPoints: [] }]]) {
    const response = await worker.fetch(smtpRequest({ cards, card: undefined }), smtpEnv()); assert.equal(response.status, 422);
  }
  assert.equal(connects, 0);
});

test('Worker card endpoint reports missing AI configuration instead of silently degrading', async () => {
  const { createWorker } = await import('../worker/src/index.js');
  const worker = createWorker({ loadMailer: async () => { throw new Error('no mail'); } });
  const response = await worker.fetch(
    request('/api/card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://zhangyuanhaoqwd-bit.github.io', 'CF-Connecting-IP': '9.9.9.9' },
      body: JSON.stringify({ transcript: '我们今天评审了新版本，决定先修复登录问题。' }),
    }),
    smtpEnv(),
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'AI_NOT_CONFIGURED');
  const config = await (await worker.fetch(request('/api/config'), smtpEnv())).json();
  assert.equal(config.aiConfigured, false);
  assert.equal(config.localCardOnly, true);
});

test('Worker requires JSON bodies and returns hardening headers', async () => {
  const worker = await loadWorker();
  const plain = await worker.fetch(
    request('/api/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ to: 'recipient@example.com' }),
    }),
    smtpEnv(),
  );
  assert.equal(plain.status, 415);
  assert.equal((await plain.json()).error.code, 'UNSUPPORTED_MEDIA_TYPE');

  const config = await worker.fetch(request('/api/config'), env());
  assert.equal(config.headers.get('x-frame-options'), 'DENY');
  assert.equal(config.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(config.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(config.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.match(config.headers.get('permissions-policy'), /camera=\(\)/);
});

test('Worker rate-limits repeat sends from one client address', async () => {
  const { createWorker } = await import('../worker/src/index.js');
  const worker = createWorker({ loadMailer: async () => ({ WorkerMailer: {
    connect: async () => ({ send: async () => {}, close: async () => {} }),
  } }) });
  const ip = '203.0.113.77';
  const body = JSON.stringify({
    to: 'recipient@example.com',
    card: {
      title: '限流测试', summaryPoints: ['要点'], transcript: '用于验证限流的原始转录。',
      recordedAt: '2026-12-08T12:00:00.000Z', timeZone: 'Asia/Shanghai', durationSeconds: 10,
    },
  });
  const statuses = [];
  for (let i = 0; i < 7; i += 1) {
    const response = await worker.fetch(
      new Request('https://worker.example.test/api/send-email', {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body,
      }),
      smtpEnv(),
    );
    statuses.push(response.status);
    if (response.status === 429) {
      assert.equal((await response.json()).error.code, 'RATE_LIMITED');
    }
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 429]);
});

test('Worker preflight reflects requested headers so Safari cache modes pass', async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request('https://worker.example.test/api/config', {
      method: 'OPTIONS',
      headers: {
        Origin: ORIGIN,
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'cache-control,pragma,accept',
      },
    }),
    env(),
  );
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal(response.headers.get('access-control-allow-headers'), 'cache-control,pragma,accept');
});

test('Worker sends the requested attachment format and rejects unknown formats', async () => {
  const { createWorker } = await import('../worker/src/index.js');
  let payload;
  const worker = createWorker({ loadMailer: async () => ({ WorkerMailer: {
    connect: async () => ({ send: async (value) => { payload = value; }, close: async () => {} }),
  } }) });

  const ok = await worker.fetch(smtpRequest({
    format: 'anki',
    cards: [{ title: '格式测试', summaryPoints: ['要点一'], tags: ['测试'] }],
    card: undefined,
  }), smtpEnv());
  assert.equal(ok.status, 200);
  assert.match(payload.attachments[0].filename, /\.txt$/);
  assert.match(payload.attachments[0].mimeType, /tab-separated-values/);
  const text = Buffer.from(payload.attachments[0].content, 'base64').toString('utf8');
  assert.match(text, /^#separator:tab/);

  const bad = await worker.fetch(smtpRequest({ format: 'pdf' }), smtpEnv());
  assert.equal(bad.status, 422);
  assert.equal((await bad.json()).error.code, 'INVALID_FORMAT');
});
