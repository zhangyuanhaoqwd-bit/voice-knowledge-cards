'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCards, buildPackage, crc32 } = require('../lib/card-package.cjs');
const raw = { title: '中文知识卡片', summaryPoints: ['第一条摘要', '<script>不可执行</script>'], transcript: 'PRIVATE-TRANSCRIPT', tags: ['知识'], recordedAtLabel: '2026年12月9日', durationSeconds: 9999 };
function unzip(bytes) {
  const buffer = Buffer.from(bytes), result = []; let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const crc = buffer.readUInt32LE(offset + 14), size = buffer.readUInt32LE(offset + 18), nameLen = buffer.readUInt16LE(offset + 26), extraLen = buffer.readUInt16LE(offset + 28);
    const filename = buffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const data = buffer.subarray(offset + 30 + nameLen + extraLen, offset + 30 + nameLen + extraLen + size);
    assert.equal(crc32(data), crc); result.push({ filename, text: data.toString('utf8') });
    offset += 30 + nameLen + extraLen + size;
  }
  assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
  const end = buffer.length - 22; assert.equal(buffer.readUInt32LE(end), 0x06054b50); assert.equal(buffer.readUInt16LE(end + 10), result.length); assert.equal(buffer.readUInt32LE(end + 16), offset);
  return result;
}
test('package accepts 1–10 summary-only cards and rejects empty, oversized or invalid cards', () => {
  assert.equal(validateCards([]), null); assert.equal(validateCards(Array(11).fill(raw)), null); assert.equal(validateCards([{}, raw]), null);
  const cards = validateCards([raw]); assert.ok(cards); assert.equal(cards[0].durationSeconds, 900); assert.equal(cards[0].transcript, undefined);
});
test('valid ZIP contains five numbered UTF-8 Markdown files and no original transcript', () => {
  const cards = validateCards(Array.from({ length: 5 }, (_, i) => ({ ...raw, title: `文档 - 0${i + 1}` })));
  const payload = buildPackage(cards); const entries = unzip(payload.bytes);
  assert.equal(entries.length, 5); entries.forEach((entry, i) => { assert.equal(entry.filename, `knowledge-card-0${i + 1}.md`); assert.match(entry.text, /第一条摘要/); assert.doesNotMatch(entry.text, /PRIVATE-TRANSCRIPT|<script>/); });
  assert.doesNotMatch(payload.html, /<script>/); assert.doesNotMatch(payload.text, /PRIVATE-TRANSCRIPT/); assert.match(payload.subject, /5 张/);
});

test('document package zips one Markdown file per transcript and rejects blanks', () => {
  const { validateDocuments, buildDocumentPackage } = require('../lib/card-package.cjs');
  const documents = validateDocuments([
    { name: '访谈一', content: '今天聊了产品和团队。', recordedAtLabel: '2026-12-10' },
    { name: '访谈二', content: '复盘上线的三个问题。' },
  ]);
  const bundle = buildDocumentPackage(documents);
  assert.equal(bundle.filename, 'transcripts.zip');
  assert.match(bundle.subject, /2 份/);
  const entries = unzip(bundle.bytes);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].filename, 'document-01-访谈一.md');
  assert.match(entries[0].text, /转写时间：2026-12-10/);
  assert.match(entries[1].text, /复盘上线的三个问题。/);

  const single = buildDocumentPackage(validateDocuments([{ name: '访谈一', content: '只有一份。' }]));
  assert.equal(single.filename, 'document-01-访谈一.md');
  assert.equal(single.mimeType, 'text/markdown; charset=utf-8');

  assert.equal(validateDocuments([{ name: '空文档', content: '   ' }]), null);
  assert.equal(validateDocuments([]), null);
  assert.equal(validateDocuments(Array.from({ length: 11 }, () => ({ name: 'a', content: 'b' }))), null);
});

test('package builder renders Anki and Zettelkasten attachments per format', () => {
  const { buildPackage, isValidFormat } = require('../lib/card-package.cjs');
  const card = {
    title: '发布计划', summaryPoints: ['要点一', '要点二'], tags: ['发布'],
    recordedAtLabel: '2026-12-10 15:00', recordedAt: '2026-12-10T07:00:00.000Z', durationSeconds: 60,
  };

  assert.equal(isValidFormat('anki'), true);
  assert.equal(isValidFormat('pdf'), false);

  const ankiSingle = buildPackage([card], 'anki');
  assert.equal(ankiSingle.filename, 'knowledge-card-01.txt');
  assert.match(ankiSingle.mimeType, /tab-separated-values/);
  const ankiText = Buffer.from(ankiSingle.bytes).toString('utf8');
  assert.match(ankiText, /^#separator:tab\n#html:false\n#tags column:4\n/);
  assert.match(ankiText, /第 1 条要点是什么/);

  const ankiMany = buildPackage([card, card], 'anki');
  assert.equal(ankiMany.filename, 'knowledge-cards-anki.zip');
  const ankiZip = Buffer.from(ankiMany.bytes).toString('latin1');
  assert.match(ankiZip, /knowledge-card-01\.txt/);
  assert.match(ankiZip, /knowledge-card-02\.txt/);

  const zettel = buildPackage([card], 'zettel');
  assert.match(zettel.filename, /^zettel-01-.*\.md$/);
  const note = Buffer.from(zettel.bytes).toString('utf8');
  assert.match(note, /^---\nid: \d{8}-/);
  assert.match(note, /\ntype: permanent-note\n/);
  assert.match(note, /- \[\[发布\]\]/);

  const zettelMany = buildPackage([card, card], 'zettel');
  assert.equal(zettelMany.filename, 'knowledge-cards-zettel.zip');
  const zettelZip = Buffer.from(zettelMany.bytes).toString('latin1');
  assert.match(zettelZip, /zettel-01-/);
  assert.match(zettelZip, /zettel-02-/);

  const fallback = buildPackage([card], 'unknown');
  assert.equal(fallback.filename, 'knowledge-card-01.md');
});
