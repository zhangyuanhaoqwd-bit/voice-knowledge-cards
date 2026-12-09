'use strict';

const encode = value => new TextEncoder().encode(value);
function clean(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}
function validateCards(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 5) return null;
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
function buildPackage(cards) {
  const files = cards.map((card, i) => ({ name: `knowledge-card-${String(i + 1).padStart(2, '0')}.md`, content: markdown(card) }));
  const text = cards.map((card, i) => `${i + 1}. ${card.title}\n${card.summaryPoints.map(p => `• ${p}`).join('\n')}`).join('\n\n');
  const escape = value => value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  return { subject: `【知识卡片包】${cards.length} 张知识卡片`, text: `${text}\n\nZIP 附件仅含知识卡片，不含原始转写。`,
    html: `<html lang="zh-CN"><meta charset="utf-8"><body><h1>知识卡片包</h1><pre style="white-space:pre-wrap">${escape(text)}</pre><p>ZIP 附件仅含知识卡片，不含原始转写。</p></body></html>`,
    filename: 'knowledge-cards.zip', bytes: zip(files) };
}
module.exports = { validateCards, buildPackage, zip, crc32 };
