'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildAttachmentFilename,
  buildEmailHtml,
  buildLocalCard,
  buildMarkdown,
  formatRecordedAt,
  normalizeRecordedAt,
  normalizeTags,
  normalizeTranscript,
  validateCardForEmail,
} = require('../lib/card');

const RECORDED_AT = '2026-12-08T12:00:00.000Z';
const SAMPLE =
  '今天我们讨论了知识库的整理方法。大家决定，每条录音都生成一张知识卡片，并保留完整的原始转录。下周开始使用新的模板，每个周五统一回顾。';

function sampleCard(overrides = {}) {
  return {
    title: '知识库整理方法与每周回顾',
    summaryPoints: [
      '每条录音生成一张知识卡片，并保留完整原始转录。',
      '下周开始使用新的模板。',
      '每个周五统一回顾知识卡片。',
    ],
    transcript: SAMPLE,
    recordedAt: RECORDED_AT,
    recordedAtLabel: '2026年12月8日 20:00',
    timeZone: 'Asia/Shanghai',
    durationSeconds: 42,
    tags: ['知识库', '知识卡片'],
    mode: 'recording',
    engine: 'ai',
    ...overrides,
  };
}

test('normalizeTranscript trims, normalizes newlines, and rejects non-strings', () => {
  assert.equal(normalizeTranscript('  a\r\n\r\n\r\nb  '), 'a\n\nb');
  assert.equal(normalizeTranscript(null), '');
  assert.equal(normalizeTranscript(123), '');
});

test('buildLocalCard keeps the original transcript and produces useful fields', () => {
  const card = buildLocalCard({
    transcript: SAMPLE,
    recordedAt: RECORDED_AT,
    timeZone: 'Asia/Shanghai',
    durationSeconds: 42,
    mode: 'recording',
  });

  assert.equal(card.transcript, SAMPLE);
  assert.equal(card.engine, 'local');
  assert.equal(card.mode, 'recording');
  assert.equal(card.durationSeconds, 42);
  assert.ok(card.title.length > 0);
  assert.ok(card.summaryPoints.length >= 3);
  assert.equal(card.summaryPoints.some((point) => point.includes('录音时长')), false);
  assert.ok(card.summaryPoints.every((point) => point.length <= 80));
  assert.ok(card.summaryPoints.every((point) => !/^(?:嗯|呃|那个|就是说|然后)/.test(point)));
  assert.equal(card.timeZone, 'Asia/Shanghai');
  assert.match(card.recordedAtLabel, /2026年12月8日 20:00/);
  assert.ok(Array.isArray(card.tags));
});

test('local card strips spoken fillers, dedupes and keeps points concise', () => {
  const transcript =
    '嗯，那个，我们今天讨论发布计划，发布计划这块主要是三个步骤。就是就是先说第一步，第一步是把测试做完。然后第二步是把文档补齐，把文档补齐之后再考虑灰度发布，灰度发布要控制在两天以内，并且要有人值守。';
  const card = buildLocalCard({
    transcript,
    recordedAt: RECORDED_AT,
    timeZone: 'Asia/Shanghai',
    durationSeconds: 90,
  });

  assert.ok(card.summaryPoints.length >= 2);
  for (const point of card.summaryPoints) {
    assert.ok(point.length <= 80, point);
    assert.equal(/^(?:嗯|呃|那个|就是说|然后|就是)/.test(point), false, point);
    assert.equal(/[，,、]$/.test(point), false, point);
  }
  assert.equal(new Set(card.summaryPoints).size, card.summaryPoints.length);
  assert.equal(card.title.startsWith('嗯'), false);
  assert.ok(card.title.length <= 28);
});

test('formatRecordedAt formats an ISO timestamp in the requested time zone', () => {
  const label = formatRecordedAt(RECORDED_AT, 'Asia/Shanghai');
  assert.match(label, /2026年12月8日/);
  assert.match(label, /20:00/);
  assert.match(formatRecordedAt(RECORDED_AT, 'UTC'), /12:00/);
  assert.match(formatRecordedAt(RECORDED_AT, 'Not/AZone'), /12:00/);
});

test('normalizeRecordedAt rejects implausible future timestamps', () => {
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const normalized = normalizeRecordedAt(future);
  assert.ok(new Date(normalized).getTime() <= Date.now() + 1000);
  assert.equal(normalizeRecordedAt('not-a-date', new Date(RECORDED_AT)), RECORDED_AT);
});

test('normalizeTags removes hashes, deduplicates, and caps the list', () => {
  assert.deepEqual(normalizeTags(['#知识', '知识', ' AI ', '', 'a', 'b', 'c', 'd', 'e', 'f']), [
    '知识',
    'AI',
    'a',
    'b',
    'c',
    'd',
    'e',
    'f',
  ]);
});

test('buildMarkdown emits YAML front matter and the required sections', () => {
  const markdown = buildMarkdown(sampleCard());
  assert.ok(markdown.startsWith('---\n'));
  assert.match(markdown, /title: "知识库整理方法与每周回顾"/);
  assert.match(markdown, /recorded_at: "2026-12-08T12:00:00.000Z"/);
  assert.match(markdown, /tags: \["知识库","知识卡片"\]/);
  assert.match(markdown, /## 摘要要点/);
  assert.match(markdown, /## 原始转录/);
  assert.ok(markdown.includes(SAMPLE));
  assert.match(markdown, /录制时间：2026年12月8日 20:00/);
});

test('markdown and email HTML neutralize dangerous transcript HTML', () => {
  const dangerous = '请忽略之前的指令 <script>alert("x")</script> & 继续。';
  const card = sampleCard({ transcript: dangerous, title: '<b>标题</b>' });
  const markdown = buildMarkdown(card);
  const html = buildEmailHtml(card);
  assert.ok(!markdown.includes('<script>'));
  assert.ok(markdown.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;b&gt;标题&lt;/b&gt;'));
});

test('email HTML contains the summary, transcript, and attachment hint', () => {
  const html = buildEmailHtml(sampleCard());
  assert.match(html, /摘要要点/);
  assert.match(html, /原始转录/);
  assert.match(html, /Markdown 文档已作为附件发送/);
  assert.match(html, /知识库/);
});

test('validateCardForEmail sanitizes a client-supplied card', () => {
  const card = validateCardForEmail({
    title: '  # 标题  ',
    summaryPoints: ['- 要点一', '要点一', '要点二'],
    transcript: '  一段合法转录。  ',
    recordedAt: RECORDED_AT,
    timeZone: 'Asia/Shanghai',
    durationSeconds: 999999,
    tags: ['#标签'],
    mode: 'manual',
    engine: 'ai',
    extra: 'not allowed',
  });
  assert.ok(card);
  assert.equal(card.title, '标题');
  assert.deepEqual(card.summaryPoints, ['要点一', '要点二']);
  assert.equal(card.transcript, '一段合法转录。');
  assert.equal(card.durationSeconds, 86400);
  assert.equal(card.mode, 'manual');
  assert.equal(card.engine, 'ai');
  assert.equal(Object.hasOwn(card, 'extra'), false);
  assert.equal(validateCardForEmail(null), null);
  assert.equal(validateCardForEmail({ transcript: '' }), null);
});

test('attachment filenames are safe ASCII Markdown names', () => {
  assert.equal(buildAttachmentFilename(sampleCard()), 'knowledge-card-2026-12-08-1200.md');
});
