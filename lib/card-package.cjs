'use strict';

const encode = value => new TextEncoder().encode(value);
function clean(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}
function validateCards(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) return null;
  const cards = raw.map(item => {
    if (!item || typeof item !== 'object' || !Array.isArray(item.summaryPoints)) return null;
    const title = clean(item.title, 100);
    const summaryPoints = item.summaryPoints.filter(p => typeof p === 'string').map(p => clean(p, 180)).filter(Boolean).slice(0, 6);
    if (!title || !summaryPoints.length) return null;
    return { title, summaryPoints, recordedAtLabel: clean(item.recordedAtLabel, 100),
      durationSeconds: Math.min(900, Math.max(0, Math.round(Number(item.durationSeconds) || 0))),
      tags: Array.isArray(item.tags) ? item.tags.map(t => clean(t, 20)).filter(Boolean).slice(0, 8) : [] };
  });
  return cards.some(c => !c) ? null : cards;
}
function markdown(card) {
  const safe = value => String(value).replace(/[<>&]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]));
  return `# ${safe(card.title)}\n\n时间：${safe(card.recordedAtLabel)}\n\n## 摘要要点\n\n${card.summaryPoints.map(p => `- ${safe(p)}`).join('\n')}\n\n标签：${card.tags.map(safe).join('、')}\n\n*仅包含知识卡片，未包含原始转写。*\n`;
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ 0xffffffff) >>> 0;
}
// Standard ZIP with UTF-8 filenames and stored entries; tiny card payloads need no compression.
function zip(files) {
  const chunks = [], central = [];
  let offset = 0, centralSize = 0;
  function header(size) { const bytes = new Uint8Array(size); return { bytes, view: new DataView(bytes.buffer) }; }
  files.forEach(file => {
    const name = encode(file.name), data = encode(file.content), crc = crc32(data);
    const local = header(30); const l = local.view;
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true);
    l.setUint16(12, 33, true); l.setUint32(14, crc, true); l.setUint32(18, data.length, true); l.setUint32(22, data.length, true); l.setUint16(26, name.length, true);
    chunks.push(local.bytes, name, data);
    const dir = header(46); const d = dir.view;
    d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x800, true);
    d.setUint16(14, 33, true); d.setUint32(16, crc, true); d.setUint32(20, data.length, true); d.setUint32(24, data.length, true); d.setUint16(28, name.length, true); d.setUint32(42, offset, true);
    central.push(dir.bytes, name); centralSize += 46 + name.length;
    offset += 30 + name.length + data.length;
  });
  const end = header(22); end.view.setUint32(0, 0x06054b50, true);
  end.view.setUint16(8, files.length, true); end.view.setUint16(10, files.length, true);
  end.view.setUint32(12, centralSize, true); end.view.setUint32(16, offset, true);
  chunks.push(...central, end.bytes);
  const result = new Uint8Array(offset + centralSize + 22);
  let cursor = 0; chunks.forEach(chunk => { result.set(chunk, cursor); cursor += chunk.length; });
  return result;
}
const FORMATS = ['markdown', 'anki', 'zettel'];
const FORMAT_LABELS = { markdown: 'Markdown', anki: 'Anki 卡片', zettel: 'Zettelkasten 笔记' };
const FORMAT_MIME = {
  markdown: 'text/markdown; charset=utf-8',
  anki: 'text/tab-separated-values; charset=utf-8',
  zettel: 'text/markdown; charset=utf-8',
};

function isValidFormat(value) {
  return value === undefined || value === null || value === '' || FORMATS.includes(String(value).toLowerCase());
}

function normalizeFormat(value) {
  const format = String(value || '').toLowerCase();
  return FORMATS.includes(format) ? format : 'markdown';
}

function oneLine(value, max) {
  return String(value == null ? '' : value).replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max || 400);
}

function ankiTag(tag) {
  return oneLine(tag, 30).replace(/[\s,;]+/g, '_').replace(/[^\w\u4e00-\u9fff#_\-]/g, '');
}

function ankiText(card) {
  const title = oneLine(card.title, 100) || '未命名知识卡片';
  const points = card.summaryPoints;
  const tagCell = card.tags.map(ankiTag).filter(Boolean).join(' ');
  const source = oneLine(card.recordedAtLabel, 100);
  const rows = ['#separator:tab', '#html:false', '#tags column:4'];
  if (points.length > 1) rows.push([title, points.join(' · '), source, tagCell].join('\t'));
  points.forEach((point, index) => {
    const front = points.length > 1 ? `《${title}》第 ${index + 1} 条要点是什么？` : title;
    rows.push([front, oneLine(point, 180), source, tagCell].join('\t'));
  });
  return rows.join('\n') + '\n';
}

function zettelId(card) {
  const date = new Date(card.recordedAt || Date.now());
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const pad = value => String(value).padStart(2, '0');
  const stamp = `${safe.getUTCFullYear()}${pad(safe.getUTCMonth() + 1)}${pad(safe.getUTCDate())}`;
  let hash = 5381;
  const seed = `${card.title}|${card.summaryPoints.join('|')}`;
  for (let i = 0; i < seed.length; i += 1) hash = ((hash << 5) + hash + seed.charCodeAt(i)) >>> 0;
  return `${stamp}-${hash.toString(36).slice(0, 6)}`;
}

function zettelText(card) {
  const title = oneLine(card.title, 100) || '未命名知识卡片';
  const lines = [
    '---',
    `id: ${zettelId(card)}`,
    `title: ${JSON.stringify(title)}`,
    `created: ${new Date(card.recordedAt || Date.now()).toISOString()}`,
    'type: permanent-note',
    'source: voice-knowledge-cards',
    `tags: ${JSON.stringify(card.tags)}`,
    '---',
    '',
    `# ${title}`,
    '',
  ];
  card.summaryPoints.forEach(point => lines.push(`- ${oneLine(point, 180)}`));
  lines.push('', '## 关联建议');
  if (card.tags.length) card.tags.forEach(tag => lines.push(`- [[${tag}]]`));
  else lines.push('- （生成标签后这里会自动给出可链接的主题）');
  lines.push('', '## 出处', `- 录音知识卡片${card.recordedAtLabel ? ` · ${oneLine(card.recordedAtLabel, 100)}` : ''}`);
  return lines.join('\n') + '\n';
}

function slug(text, max) {
  return String(text || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, max || 30) || 'card';
}

function formatFile(card, index, format) {
  const number = String(index + 1).padStart(2, '0');
  if (format === 'anki') return { name: `knowledge-card-${number}.txt`, content: ankiText(card) };
  if (format === 'zettel') return { name: `zettel-${number}-${slug(card.title)}.md`, content: zettelText(card) };
  return { name: `knowledge-card-${number}.md`, content: markdown(card) };
}

function noteText(note, card, index) {
  const noteTitle = oneLine(note.title, 100) || '未命名笔记';
  const lines = [
    '---',
    `id: ${zettelId({ ...card, title: noteTitle })}-${index + 1}`,
    `title: ${JSON.stringify(noteTitle)}`,
    `created: ${new Date(card.recordedAt || Date.now()).toISOString()}`,
    'type: permanent',
    'source: voice-knowledge-cards',
    `tags: ${JSON.stringify(card.tags || [])}`,
    '---',
    '',
    `# ${noteTitle}`,
    '',
    '## 论断',
    '',
    oneLine(note.claim, 400),
    '',
  ];
  if (note.evidence) lines.push('## 依据', '', `> ${oneLine(note.evidence, 400)}`, '');
  if (Array.isArray(note.links) && note.links.length) {
    lines.push('## 关联', '');
    note.links.forEach(link => lines.push(`- [[${oneLine(link, 60)}]]`));
    lines.push('');
  }
  return lines.join('\n');
}

function buildPackage(cards, format) {
  const fmt = normalizeFormat(format);
  const label = FORMAT_LABELS[fmt];
  const files = fmt === 'zettel'
    ? cards.flatMap((card, index) => {
        const notes = Array.isArray(card.notes) ? card.notes : [];
        if (notes.length > 1) {
          return notes.map((note, noteIndex) => ({
            name: `zettel-${String(index + 1).padStart(2, '0')}-${noteIndex + 1}-${slug(note.title, 24)}.md`,
            content: noteText(note, card, noteIndex),
          }));
        }
        return [formatFile(card, index, fmt)];
      })
    : cards.map((card, index) => formatFile(card, index, fmt));
  const summary = cards.map((card, i) => `${i + 1}. ${card.title}\n${card.summaryPoints.map(p => `• ${p}`).join('\n')}`).join('\n\n');
  const escape = value => value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const note = fmt === 'markdown'
    ? 'ZIP 附件仅含知识卡片，不含原始转写。'
    : `ZIP 附件为 ${label} 文件（每张卡片一个），不含原始转写。`;
  const single = files.length === 1;
  return {
    format: fmt,
    subject: `【知识卡片包】${cards.length} 张知识卡片`,
    text: `${summary}\n\n${single ? `附件为 ${label} 文件。` : note}`,
    html: `<html lang="zh-CN"><meta charset="utf-8"><body><h1>知识卡片包</h1><pre style="white-space:pre-wrap">${escape(summary)}</pre><p>${escape(single ? `附件为 ${label} 文件。` : note)}</p></body></html>`,
    filename: single ? files[0].name : (fmt === 'markdown' ? 'knowledge-cards.zip' : `knowledge-cards-${fmt}.zip`),
    mimeType: single ? FORMAT_MIME[fmt] : 'application/zip',
    bytes: single ? encode(files[0].content) : zip(files),
  };
}

function validateDocuments(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 10) return null;
  const documents = raw.map(item => {
    if (!item || typeof item !== 'object') return null;
    const name = clean(item.name, 120);
    const content = typeof item.content === 'string'
      ? item.content.replace(/\u0000/g, '').trim().slice(0, 20000)
      : '';
    if (!name || !content) return null;
    return { name, content, recordedAtLabel: clean(item.recordedAtLabel, 100) };
  });
  return documents.some(doc => !doc) ? null : documents;
}

function documentText(doc) {
  const safe = value => String(value).replace(/[<>&]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]));
  const chars = doc.content.replace(/\s/g, '').length;
  const lines = [`# ${safe(doc.name)}`, ''];
  if (doc.recordedAtLabel) lines.push(`转写时间：${safe(doc.recordedAtLabel)}`, '');
  lines.push(`字数：${chars}`, '', '---', '', doc.content, '');
  return lines.join('\n');
}

function documentFile(doc, index) {
  const number = String(index + 1).padStart(2, '0');
  return { name: `document-${number}-${slug(doc.name)}.md`, content: documentText(doc) };
}

function buildDocumentPackage(documents) {
  const files = documents.map(documentFile);
  const summary = documents
    .map((doc, i) => `${i + 1}. ${doc.name}（${doc.content.replace(/\s/g, '').length} 字）`)
    .join('\n');
  const escape = value => value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const single = files.length === 1;
  return {
    kind: 'documents',
    subject: `【转写文档】${documents.length} 份转写文档`,
    text: `${summary}\n\n${single ? '附件为 Markdown 转写文档。' : 'ZIP 附件为 Markdown 转写文档（每份一个文件）。'}`,
    html: `<html lang="zh-CN"><meta charset="utf-8"><body><h1>转写文档</h1><pre style="white-space:pre-wrap">${escape(summary)}</pre><p>${escape(single ? '附件为 Markdown 转写文档。' : 'ZIP 附件为 Markdown 转写文档（每份一个文件）。')}</p></body></html>`,
    filename: single ? files[0].name : 'transcripts.zip',
    mimeType: single ? FORMAT_MIME.markdown : 'application/zip',
    bytes: single ? encode(files[0].content) : zip(files),
  };
}

module.exports = {
  validateCards, buildPackage, zip, crc32,
  validateDocuments, buildDocumentPackage, documentText,
  FORMATS, FORMAT_LABELS, FORMAT_MIME, isValidFormat, normalizeFormat, ankiText, zettelText,
};
