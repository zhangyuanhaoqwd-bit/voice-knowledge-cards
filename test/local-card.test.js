'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'public', 'local-card.js'), 'utf8');

function loadLocalCard() {
  const context = {
    window: {},
    Intl,
    Map,
    Set,
    Date,
    Math,
    Number,
    String,
    Array,
    JSON,
    RegExp,
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'local-card.js' });
  return context.window.VoiceCardLocal;
}

test('browser-local card builder produces a usable card without a backend', () => {
  const local = loadLocalCard();
  const transcript =
    '今天我们讨论了知识库整理方案。决定每条录音生成一张卡片，并保留原始转录。下周开始使用新模板，每周五回顾。';
  const card = local.buildCard({
    transcript,
    recordedAt: '2026-12-08T12:00:00.000Z',
    timeZone: 'Asia/Shanghai',
    durationSeconds: 42,
    mode: 'recording',
  });
  assert.equal(card.transcript, transcript);
  assert.equal(card.engine, 'local');
  assert.equal(card.durationSeconds, 42);
  assert.ok(card.title.length > 0);
  assert.ok(card.summaryPoints.length >= 2);
  assert.match(card.recordedAtLabel, /2026年12月8日 20:00/);
});

test('browser-local Markdown includes front matter and escapes HTML', () => {
  const local = loadLocalCard();
  const card = local.buildCard({
    transcript: '测试 <script>alert(1)</script> 内容。这里还有第二句话，用于生成摘要。',
    recordedAt: '2026-12-08T12:00:00.000Z',
    timeZone: 'Asia/Shanghai',
    durationSeconds: 9,
    mode: 'manual',
  });
  const markdown = local.buildMarkdown(card);
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, '');
  assert.match(markdown, /^---\n/);
  assert.match(markdown, /## 摘要要点/);
  assert.match(markdown, /## 原始转录/);
  assert.ok(!body.includes('<script>'));
  assert.ok(body.includes('&lt;script&gt;'));
  assert.equal(local.buildFilename(card), 'knowledge-card-2026-12-08-1200.md');
});
