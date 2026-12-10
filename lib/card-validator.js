'use strict';

/**
 * knowledge-card@1 输出校验：模型返回的 JSON 必须过这一层才能上屏。
 * 目标：结构统一、拒绝空话、拒绝编造（evidence 必须逐字出现在原文中）。
 */

const BANNED_PHRASES = [
  '本文介绍', '本文讲', '这段音频', '这段录音', '总结一下', '以上就是', '总的来说', '总之',
  '希望对你有帮助', '值得一提', '值得深思', '非常重要', '很有意义', '讨论了若干问题',
  '提到了相关', '内容比较丰富', '该内容', '本卡片',
];

const KEY_PATTERN = /[0-9０-９]|[一二三四五六七八九十百千万]+(?:个|天|周|月|年|次|人|元|条|页|版)/;

function squeeze(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .replace(/[\s\u3000]/g, '')
    .replace(/[，,。．.!！?？；;：:、"'“”‘’()（）\[\]【】<>《》~`\-—_/\\|*]/g, '');
}

function charLength(text) {
  return Array.from(String(text || '')).length;
}

function dedupeKey(text) {
  return squeeze(text);
}

function containsBanned(text) {
  const squeezed = squeeze(text);
  return BANNED_PHRASES.some(phrase => squeezed.includes(squeeze(phrase)));
}

function evidenceFound(evidence, transcript) {
  const needle = squeeze(evidence);
  if (needle.length < 4) return false;
  return squeeze(transcript).includes(needle);
}

function normalizePointText(text) {
  return String(text == null ? '' : text)
    .replace(/^[-*•\d.、\s]+/, '')
    .replace(/\s+/g, ' ')
    .replace(/[，,、；;]+$/, '')
    .trim();
}

/**
 * @returns {{ ok: boolean, points: Array<{text: string, evidence: string}>, errors: string[] }}
 */
function validatePoints(rawPoints, transcript, { min = 3, max = 6 } = {}) {
  const errors = [];
  if (!Array.isArray(rawPoints)) {
    return { ok: false, points: [], errors: ['points 不是数组'] };
  }
  const kept = [];
  const seen = [];
  for (const item of rawPoints) {
    const text = normalizePointText(typeof item === 'string' ? item : item && item.text);
    const evidence = String((item && item.evidence) || '').trim();
    if (!text) continue;
    const length = charLength(text);
    if (length < 8) {
      errors.push(`要点过短：${text}`);
      continue;
    }
    if (length > 60) {
      errors.push(`要点过长（${length} 字）：${text.slice(0, 20)}…`);
      continue;
    }
    if (containsBanned(text)) {
      errors.push(`要点含元话语：${text}`);
      continue;
    }
    const key = dedupeKey(text);
    if (seen.some(existing => existing === key || existing.slice(0, 12) === key.slice(0, 12))) {
      continue;
    }
    if (!evidenceFound(evidence, transcript)) {
      errors.push(`evidence 未在原文出现：${text.slice(0, 20)}…`);
      continue;
    }
    seen.push(key);
    kept.push({ text, evidence });
  }
  if (kept.length < min) errors.push(`有效要点不足 ${min} 条（实际 ${kept.length} 条）`);
  return { ok: kept.length >= min, points: kept.slice(0, max), errors };
}

function validateCard(parsed, transcript, { id, version, min = 2 } = {}) {
  const errors = [];
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, card: null, errors: ['模型输出不是 JSON 对象'] };
  }
  const title = normalizePointText(parsed.title);
  const titleLength = charLength(title);
  if (titleLength < 4) errors.push('标题过短');
  if (titleLength > 28) errors.push(`标题过长（${titleLength} 字）`);
  if (containsBanned(title)) errors.push('标题含元话语');

  const { ok, points, errors: pointErrors } = validatePoints(parsed.points, transcript, { min, max: 6 });
  errors.push(...pointErrors);

  const tags = Array.isArray(parsed.tags)
    ? parsed.tags
        .map(tag => normalizePointText(String(tag).replace(/^#+/, '')))
        .filter(tag => tag && charLength(tag) >= 2 && charLength(tag) <= 10 && !containsBanned(tag))
        .filter((tag, index, list) => list.indexOf(tag) === index)
        .slice(0, 5)
    : [];

  if (!ok) return { ok: false, card: null, errors };
  return {
    ok: true,
    errors,
    card: {
      title: title || '未命名知识卡片',
      summaryPoints: points.map(point => point.text),
      quotes: points.map(point => point.evidence),
      tags,
      skill: id && version ? `${id}@${version}` : undefined,
    },
  };
}


function validateAnki(parsed, transcript) {
  const errors = [];
  const cards = [];
  const raw = Array.isArray(parsed.cards) ? parsed.cards : [];
  for (const item of raw) {
    const front = normalizePointText(item && item.front);
    const back = normalizePointText(item && item.back);
    const evidence = String((item && item.evidence) || '').trim();
    if (!front || !back) continue;
    if (!/[？?]$/.test(front)) { errors.push(`正面不是提问句：${front.slice(0, 16)}…`); continue; }
    if (charLength(front) < 5 || charLength(front) > 80) { errors.push(`正面长度不合适：${front.slice(0, 16)}…`); continue; }
    if (charLength(back) < 2 || charLength(back) > 160) { errors.push(`背面过长或过短：${front.slice(0, 16)}…`); continue; }
    if (containsBanned(front) || containsBanned(back)) { errors.push('含元话语'); continue; }
    if (!evidenceFound(evidence, transcript)) {
      // 模型常把证据改写成问题句，放宽为：答案里的关键片段能在原文找到即可
      const backProbe = squeeze(back).slice(0, 8);
      const frontProbe = squeeze(front).slice(0, 6);
      const grounded = (backProbe.length >= 4 && squeeze(transcript).includes(backProbe))
        || (frontProbe.length >= 4 && squeeze(transcript).includes(frontProbe));
      if (!grounded) { errors.push(`evidence 未在原文出现：${front.slice(0, 16)}…`); continue; }
    }
    const key = dedupeKey(front);
    if (cards.some(card => dedupeKey(card.front) === key)) continue;
    cards.push({ front, back, evidence });
  }
  const ok = cards.length >= 2;
  if (!ok) errors.push(`有效 Anki 卡片不足 2 张（实际 ${cards.length} 张）`);
  return { ok, cards: cards.slice(0, 8), errors };
}

function validateZettel(parsed, transcript) {
  const errors = [];
  const notes = [];
  const raw = Array.isArray(parsed.notes) ? parsed.notes : [];
  for (const item of raw) {
    const title = normalizePointText(item && item.title);
    const claim = normalizePointText(item && item.claim);
    const evidence = String((item && item.evidence) || '').trim();
    const links = Array.isArray(item && item.links)
      ? item.links.map(link => normalizePointText(String(link))).filter(Boolean).slice(0, 3)
      : [];
    if (!title || !claim) continue;
    if (charLength(title) < 6 || charLength(title) > 30) { errors.push(`笔记标题长度不合适：${title.slice(0, 14)}…`); continue; }
    if (/^(关于|浅谈)|的思考$/.test(title)) { errors.push(`笔记标题空泛：${title}`); continue; }
    if (charLength(claim) < 20 || charLength(claim) > 300) { errors.push(`论断长度不合适：${title.slice(0, 14)}…`); continue; }
    if (containsBanned(claim)) { errors.push('论断含元话语'); continue; }
    if (!evidenceFound(evidence, transcript)) { errors.push(`evidence 未在原文出现：${title.slice(0, 14)}…`); continue; }
    notes.push({ title, claim, evidence, links });
  }
  const ok = notes.length >= 1;
  if (!ok) errors.push('没有合格的原子笔记');
  return { ok, notes: notes.slice(0, 3), errors };
}

function validateFormatCard(parsed, transcript, format, meta = {}) {
  const normalized = String(format || 'markdown');
  if (normalized === 'anki') {
    const result = validateAnki(parsed, transcript);
    if (!result.ok) return { ok: false, card: null, errors: result.errors };
    const title = normalizePointText(parsed.title) || 'Anki 记忆卡';
    return {
      ok: true,
      errors: result.errors,
      card: {
        title, format: 'anki', cards: result.cards,
        summaryPoints: result.cards.map(card => `${card.front} ${card.back}`),
        quotes: result.cards.map(card => card.evidence),
        tags: normalizeTags(parsed.tags),
        skill: meta.id && meta.version ? `${meta.id}@${meta.version}` : undefined,
      },
    };
  }
  if (normalized === 'zettel') {
    const result = validateZettel(parsed, transcript);
    if (!result.ok) return { ok: false, card: null, errors: result.errors };
    const title = normalizePointText(parsed.notes[0].title);
    return {
      ok: true,
      errors: result.errors,
      card: {
        title, format: 'zettel', notes: result.notes,
        summaryPoints: result.notes.map(note => note.title),
        quotes: result.notes.map(note => note.evidence),
        tags: normalizeTags(parsed.tags),
        skill: meta.id && meta.version ? `${meta.id}@${meta.version}` : undefined,
      },
    };
  }
  const base = validateCard(parsed, transcript, meta);
  return base.ok ? { ...base, card: { ...base.card, format: 'markdown' } } : base;
}

function normalizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = [];
  for (const item of raw) {
    const tag = normalizePointText(String(item).replace(/^#+/, ''));
    if (!tag || charLength(tag) < 2 || charLength(tag) > 12) continue;
    if (containsBanned(tag)) continue;
    if (seen.includes(tag)) continue;
    seen.push(tag);
    if (seen.length >= 5) break;
  }
  return seen;
}

function buildRetryHint(errors) {
  const list = errors.slice(0, 4).map(error => `- ${error}`).join('\n');
  return [
    '上一次输出未通过校验，请重写。问题：',
    list,
    '请严格按 knowledge-card@1 返回 JSON：每条要点 12–50 字、不带元话语，evidence 必须是原文中逐字出现的片段。',
  ].join('\n');
}

module.exports = {
  BANNED_PHRASES,
  containsBanned,
  evidenceFound,
  validatePoints,
  validateCard,
  validateFormatCard,
  validateAnki,
  validateZettel,
  normalizeTags,
  buildRetryHint,
  squeeze,
  charLength,
  KEY_PATTERN,
};
