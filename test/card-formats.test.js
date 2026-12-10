'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'card-formats.js'), 'utf8');

function loadFormats() {
  const context = {
    window: {},
    Date,
    Number,
    String,
    Array,
    JSON,
    RegExp,
    Math,
    console,
  };
  vm.runInNewContext(source, context);
  return context.window.VoiceCardFormats;
}

const CARD = {
  title: '讨论了发布计划 - 01',
  summaryPoints: ['讨论了发布计划', '先修复登录问题再发布灰度版本', '小王负责明天下午完成修复'],
  tags: ['发布', '修复'],
  transcript: '今天讨论了发布计划。我们决定先修复登录问题，再发布灰度版本。',
  recordedAt: '2026-12-10T07:30:00.000Z',
  recordedAtLabel: '2026-12-10 15:30',
  durationSeconds: 95,
};

test('Anki export produces an importable tab-separated file', () => {
  const formats = loadFormats();
  const tsv = formats.buildAnkiTsv(CARD);
  const lines = tsv.trimEnd().split('\n');

  assert.equal(lines[0], '#separator:tab');
  assert.equal(lines[1], '#html:false');
  assert.equal(lines[2], '#tags column:4');

  const rows = lines.slice(3);
  assert.equal(rows.length, 4, '总览一行 + 三个要点');
  for (const row of rows) {
    assert.equal(row.split('\t').length, 4, '每行四列：正面 / 背面 / 出处 / 标签');
  }
  assert.match(rows[0], /讨论了发布计划/);
  assert.match(rows[1], /第 1 条要点是什么/);
  assert.match(rows[1], /讨论了发布计划/);
  assert.equal(rows[0].split('\t')[3], '发布 修复');
});

test('Anki export keeps one row for a single point and falls back to the transcript', () => {
  const formats = loadFormats();
  const single = formats.buildAnkiTsv({ ...CARD, summaryPoints: ['只有一条要点'] });
  assert.equal(single.trimEnd().split('\n').length, 4, '只有一条数据行');

  const empty = formats.buildAnkiTsv({ ...CARD, summaryPoints: [] });
  const rows = empty.trimEnd().split('\n').slice(3);
  assert.equal(rows.length, 1);
  assert.match(rows[0], /今天讨论了发布计划/);
});

test('Zettelkasten export is a valid atomic note with ids and links', () => {
  const formats = loadFormats();
  const note = formats.buildZettelkasten(CARD);

  assert.match(note, /^---\n/);
  assert.match(note, /\nid: \d{8}-[a-z0-9]{1,6}\n/);
  assert.match(note, /\ntitle: "讨论了发布计划 - 01"\n/);
  assert.match(note, /\ntype: permanent-note\n/);
  assert.match(note, /\ntags: \["发布","修复"\]\n/);
  assert.match(note, /\n# 讨论了发布计划 - 01\n/);
  assert.match(note, /- 先修复登录问题再发布灰度版本/);
  assert.match(note, /## 关联建议/);
  assert.match(note, /- \[\[发布\]\]/);
  assert.match(note, /- \[\[修复\]\]/);
  assert.match(note, /## 出处/);
  assert.match(note, /时长 01:35/);
});

test('export wrapper picks content, filename and mime per format', () => {
  const formats = loadFormats();
  const markdown = '# 卡片\n';
  const md = formats.buildExport(CARD, 'markdown', markdown);
  assert.equal(md.content, markdown);
  assert.match(md.filename, /^knowledge-card-\d{8}-\d{4}\.md$/);
  assert.match(md.mime, /text\/markdown/);

  const anki = formats.buildExport(CARD, 'anki');
  assert.match(anki.filename, /-anki\.txt$/);
  assert.match(anki.mime, /tab-separated-values/);

  const zettel = formats.buildExport(CARD, 'zettel');
  assert.match(zettel.filename, /^zettel-\d{12}-.*\.md$/);
  assert.equal(zettel.content.includes('permanent-note'), true);
});

test('titles with separators never break filenames or YAML', () => {
  const formats = loadFormats();
  const weird = { ...CARD, title: 'a/b:c*?"<>| 标题', tags: ['x y', 'a,b'] };
  assert.equal(formats.slug(weird.title, 40).includes('/'), false);
  const note = formats.buildZettelkasten(weird);
  assert.ok(note.includes('title: "a/b:c*?\\"<>| 标题"'), 'YAML 标题应为合法引号字符串');
  const tsv = formats.buildAnkiTsv(weird);
  for (const row of tsv.trimEnd().split('\n').slice(3)) {
    assert.equal(row.includes('\t\t'), false);
  }
});

test('batch exports combine every card into one file per format', () => {
  const formats = loadFormats();
  const cards = [
    { ...CARD, title: '第一张', recordedAt: '2026-12-10T01:00:00.000Z' },
    { ...CARD, title: '第二张', summaryPoints: ['单条要点'], recordedAt: '2026-12-10T02:00:00.000Z' },
  ];

  const markdown = formats.buildBatch(cards, 'markdown');
  assert.equal(markdown.count, 2);
  assert.match(markdown.filename, /^knowledge-cards-\d{12}\.md$/);
  assert.match(markdown.content, /# 知识卡片合集/);
  assert.match(markdown.content, /## 1\. 第一张/);
  assert.match(markdown.content, /## 2\. 第二张/);
  assert.match(markdown.content, /### 原始转录/);

  const anki = formats.buildBatch(cards, 'anki');
  assert.match(anki.filename, /-anki\.txt$/);
  const rows = anki.content.trimEnd().split('\n');
  assert.deepEqual(rows.slice(0, 3), ['#separator:tab', '#html:false', '#tags column:4']);
  // 第一张：总览 + 3 要点 = 4 行；第二张：1 行
  assert.equal(rows.length, 3 + 4 + 1);
  for (const row of rows.slice(3)) assert.equal(row.split('\t').length, 4);

  const zettel = formats.buildBatch(cards, 'zettel');
  assert.match(zettel.filename, /^zettel-notes-\d{12}\.md$/);
  assert.equal((zettel.content.match(/type: permanent-note/g) || []).length, 2);
  assert.equal((zettel.content.match(/下一张卡片/g) || []).length, 1);

  assert.equal(formats.buildBatch([], 'markdown'), null);
});
