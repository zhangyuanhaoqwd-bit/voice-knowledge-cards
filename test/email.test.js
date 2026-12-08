'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildMailPayload,
  isValidEmail,
  mailStatus,
  normalizeEmail,
  readMailConfig,
  sendKnowledgeCardEmail,
} = require('../lib/email');

const CARD = {
  title: '测试知识卡片',
  summaryPoints: ['第一条要点', '第二条要点'],
  transcript: '这是完整的原始转录文本。',
  recordedAt: '2026-12-08T12:00:00.000Z',
  recordedAtLabel: '2026年12月8日 20:00',
  timeZone: 'Asia/Shanghai',
  durationSeconds: 30,
  tags: ['测试'],
  mode: 'recording',
  engine: 'local',
};

const RESEND_ENV = {
  MAIL_FROM: 'VoiceCard <no-reply@example.com>',
  RESEND_API_KEY: 're_test_key',
};

test('isValidEmail accepts normal addresses and rejects malformed ones', () => {
  assert.equal(isValidEmail('person@example.com'), true);
  assert.equal(isValidEmail('Person.Name+tag@sub.example.co'), true);
  assert.equal(isValidEmail('person@example'), false);
  assert.equal(isValidEmail('person@@example.com'), false);
  assert.equal(isValidEmail('person example@example.com'), false);
  assert.equal(isValidEmail('person@example..com'), false);
  assert.equal(isValidEmail('person@example.com\r\nBcc: victim@example.com'), false);
  assert.equal(isValidEmail(''), false);
  assert.equal(normalizeEmail('  PERSON@Example.COM '), 'person@example.com');
});

test('readMailConfig detects Resend and SMTP configurations', () => {
  const empty = readMailConfig({});
  assert.equal(empty.configured, false);
  assert.equal(empty.provider, null);

  const resend = readMailConfig(RESEND_ENV);
  assert.equal(resend.configured, true);
  assert.equal(resend.provider, 'resend');
  assert.equal(resend.fromAddress, 'no-reply@example.com');

  const smtp = readMailConfig({
    MAIL_FROM: 'Knowledge Card <card@example.com>',
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '465',
    SMTP_USER: 'user',
    SMTP_PASS: 'pass',
  });
  assert.equal(smtp.configured, true);
  assert.equal(smtp.provider, 'smtp');
  assert.equal(smtp.smtp.secure, true);

  const badFrom = readMailConfig({ ...RESEND_ENV, MAIL_FROM: 'not-an-email' });
  assert.equal(badFrom.configured, false);
  assert.deepEqual(mailStatus({}), { configured: false, provider: null });
});

test('buildMailPayload builds subject, HTML, Markdown attachment, and recipient', () => {
  const config = readMailConfig(RESEND_ENV);
  const payload = buildMailPayload({ to: ' Person@Example.com ', card: CARD, config });
  assert.equal(payload.to, 'person@example.com');
  assert.equal(payload.subject, '【知识卡片】测试知识卡片');
  assert.match(payload.html, /测试知识卡片/);
  assert.match(payload.markdown, /^---\n/);
  assert.match(payload.markdown, /## 原始转录/);
  assert.equal(payload.filename, 'knowledge-card-2026-12-08-1200.md');
  assert.equal(payload.replyTo, undefined);
});

test('buildMailPayload rejects invalid recipients and missing mail configuration', () => {
  assert.throws(
    () =>
      buildMailPayload({
        to: 'not-an-email',
        card: CARD,
        config: readMailConfig(RESEND_ENV),
      }),
    (error) => error.code === 'INVALID_EMAIL',
  );

  assert.throws(
    () => buildMailPayload({ to: 'person@example.com', card: CARD, config: readMailConfig({}) }),
    (error) => error.code === 'MAIL_NOT_CONFIGURED',
  );
});

test('sendKnowledgeCardEmail forwards to Resend with a base64 Markdown attachment', async () => {
  let captured;
  const fakeFetch = async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({ id: 'email_123' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const result = await sendKnowledgeCardEmail({
    to: 'person@example.com',
    card: CARD,
    env: RESEND_ENV,
    fetchImpl: fakeFetch,
  });

  assert.deepEqual(result, { provider: 'resend', id: 'email_123' });
  assert.equal(captured.url, 'https://api.resend.com/emails');
  assert.equal(captured.options.headers.Authorization, 'Bearer re_test_key');
  const body = JSON.parse(captured.options.body);
  assert.deepEqual(body.to, ['person@example.com']);
  assert.equal(body.from, 'VoiceCard <no-reply@example.com>');
  assert.match(body.subject, /知识卡片/);
  assert.match(body.html, /原始转录/);
  assert.equal(body.attachments.length, 1);
  assert.equal(body.attachments[0].filename, 'knowledge-card-2026-12-08-1200.md');
  const markdown = Buffer.from(body.attachments[0].content, 'base64').toString('utf8');
  assert.match(markdown, /# 测试知识卡片/);
  assert.match(markdown, /这是完整的原始转录文本。/);
});

test('sendKnowledgeCardEmail surfaces provider failures as a generic MailSendError', async () => {
  await assert.rejects(
    sendKnowledgeCardEmail({
      to: 'person@example.com',
      card: CARD,
      env: RESEND_ENV,
      fetchImpl: async () =>
        new Response('{"message":"provider leaked detail"}', {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        }),
    }),
    (error) => error.code === 'MAIL_SEND_FAILED' && !error.message.includes('provider leaked'),
  );
});
