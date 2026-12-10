'use strict';

const MAX_TRANSCRIPT_CHARS = 30000;
const MAX_TITLE_CHARS = 80;
const MAX_POINTS = 6;
const MAX_TAGS = 8;

const FILLER_PATTERN =
  /^(?:嗯+|呃+|额+|啊+|那个|就是说|然后呢|然后|好的|好|okay|ok|今天|我想说|我想讲|大家好啊|大家好)[，,、。.!！?？\s]*/i;

const STOP_WORDS = new Set([
  '这个', '那个', '我们', '你们', '他们', '她们', '它们', '就是', '然后', '因为',
  '所以', '但是', '如果', '可以', '一个', '一些', '没有', '什么', '怎么', '这样',
  '那样', '现在', '其实', '还是', '已经', '非常', '比较', '觉得', '知道', '时候',
  '今天', '方面', '东西', '事情', '问题', '进行', '通过', '以及', '对于', '关于',
  '而且', '或者', '不过', '还是', '这里', '那里', '自己', '大家', '一下', '一点',
  '上午', '下午', '晚上', '明天', '昨天', '后天', '下周', '上周', '本周', '周一',
  '周二', '周三', '周四', '周五', '周六', '周日', '星期',
  'the', 'and', 'that', 'this', 'with', 'have', 'from', 'your', 'about', 'there',
  'what', 'when', 'where', 'which', 'will', 'would', 'could', 'should', 'just',
  'like', 'into', 'than', 'then', 'them', 'they', 'you', 'for', 'are', 'was',
  'were', 'been', 'being', 'its', 'it\'s', 'not', 'but', 'can', 'our', 'out',
]);

function normalizeTranscript(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function clampText(value, maxLength) {
  return String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function normalizeTitle(raw, fallback) {
  const title = clampText(raw, MAX_TITLE_CHARS)
    .replace(/^#+\s*/, '')
    .replace(/^[「『“"']+|[」』”"']+$/g, '')
    .replace(/[。；;，,、]+$/g, '')
    .trim();
  return title || fallback;
}

  var LEADING_FILLER =
    /^(?:(?:嗯+|呃+|额+|啊+|哦+|那个|就是说|就是|然后呢|然后|好的|好|所以呢|所以|其实|基本上|怎么说呢|我想说|我想讲)[，,、。.!！?？\s]*)+/;
  var TRAILING_DANGLING = /[，,、和与或但是因为所以而且就是的了吗呢啊把被]+$/;

  function pointKey(text) {
    return String(text).toLowerCase().replace(/[\s，,。．.!！?？；;：:、"'“”‘’()（）\[\]【】<>《》-]/g, '');
  }

  function cleanSentence(raw) {
    return clampText(raw, 200)
      .replace(LEADING_FILLER, '')
      .replace(/(.)\1{2,}/g, '$1$1')
      .replace(/([^，,。．.!！?？；;]{3,})[，,]\1/g, '$1')
      .replace(/[，,、]{2,}/g, '，')
      .replace(/^[，,、。．.!！?？；;：:\s]+/, '')
      .replace(/[，,、。．.!！?？；;：:]+$/, '')
      .trim();
  }

  var TITLE_PREFIX =
    /^(?:我们|我)?(?:今天|这次|现在|接下来)?(?:来|想)?(?:讨论|聊|讲|说|分享)(?:一下|下)?[，,、\s]*/;

  function trimPoint(raw, max) {
    var value = cleanSentence(raw);
    if (value.length <= max) return value;
    var cut = value.slice(0, max);
    var boundary = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('；'), cut.lastIndexOf('：'), cut.lastIndexOf(' '));
    if (boundary >= max * 0.5) cut = cut.slice(0, boundary);
    return cut.replace(TRAILING_DANGLING, '').trim();
  }

function normalizePoints(rawPoints, limit = 5) {
  if (!Array.isArray(rawPoints)) return [];
  const seen = new Set();
  const points = [];
  for (const item of rawPoints) {
    if (typeof item !== 'string') continue;
    const cleaned = trimPoint(
      item
        .replace(/^[-*•\d.、\s]+/, '')
        .replace(/^#+\s*/, ''),
      80,
    );
    if (!cleaned || cleaned.length < 2) continue;
    const key = pointKey(cleaned);
    if (!key) continue;
    if ([...seen].some(existing => existing === key || existing.slice(0, 10) === key.slice(0, 10))) continue;
    seen.add(key);
    points.push(cleaned);
    if (points.length >= limit) break;
  }
  return points;
}

function normalizeTags(rawTags, limit = MAX_TAGS) {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set();
  const tags = [];
  for (const item of rawTags) {
    if (typeof item !== 'string') continue;
    const tag = clampText(item.replace(/^#+/, ''), 20).replace(/[，,。；;]+$/g, '');
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
    if (tags.length >= limit) break;
  }
  return tags;
}

function normalizeTimeZone(raw) {
  if (typeof raw !== 'string' || raw.length > 64) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw }).format(new Date());
    return raw;
  } catch {
    return 'UTC';
  }
}

function normalizeRecordedAt(raw, fallback = new Date()) {
  const date = raw ? new Date(raw) : fallback;
  if (Number.isNaN(date.getTime())) return fallback.toISOString();
  // Keep the public tool from being used to label notes with implausible times.
  const now = Date.now();
  if (date.getTime() > now + 10 * 60 * 1000) return fallback.toISOString();
  if (date.getTime() < Date.UTC(2000, 0, 1)) return fallback.toISOString();
  return date.toISOString();
}

function formatRecordedAt(isoString, timeZone) {
  const date = new Date(isoString);
  const zone = normalizeTimeZone(timeZone);
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: zone,
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'UTC',
      dateStyle: 'medium',
      timeStyle: 'short',
      hour12: false,
    }).format(date);
  }
}

function splitSentences(transcript) {
  const matches = transcript.match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [];
  return matches
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter((sentence) => sentence.replace(/[^\p{L}\p{N}]/gu, '').length >= 4);
}

function tokenize(text) {
  const tokens = [];
  const cleaned = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  for (const chunk of cleaned.split(/\s+/)) {
    if (!chunk) continue;
    if (/^[a-z0-9]{3,}$/i.test(chunk)) {
      if (!STOP_WORDS.has(chunk)) tokens.push(chunk);
      continue;
    }
    const cjk = chunk.replace(/[^\p{Script=Han}]/gu, '');
    for (let i = 0; i < cjk.length - 1; i += 1) {
      const bigram = cjk.slice(i, i + 2);
      if (!STOP_WORDS.has(bigram)) tokens.push(bigram);
    }
    for (let i = 0; i < cjk.length - 2; i += 1) {
      const trigram = cjk.slice(i, i + 3);
      if (!STOP_WORDS.has(trigram)) tokens.push(trigram);
    }
  }
  return tokens;
}

function frequencyMap(tokens) {
  const map = new Map();
  for (const token of tokens) {
    map.set(token, (map.get(token) || 0) + 1);
  }
  return map;
}

function topKeywords(tokens, count = 6) {
  const frequencies = frequencyMap(tokens);
  return [...frequencies.entries()]
    .filter(([token, frequency]) => token.length >= 2 && frequency >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, count)
    .map(([token]) => token);
}

function refineTags(candidates) {
  var merged = [];
  for (var i = 0; i < candidates.length; i += 1) {
    for (var j = 0; j < candidates.length; j += 1) {
      var a = candidates[i];
      var b = candidates[j];
      if (i === j || a.length !== b.length || a.length < 2) continue;
      if (a.slice(-2) === b.slice(0, 2)) merged.push(a + b.slice(2));
    }
  }
  var pool = merged
    .concat(candidates)
    .filter(function (tag) {
      return tag.length >= 2 && !/[的是把了和与及在对给从都还就才吗呢啊吧]/.test(tag) && !/^\d/.test(tag);
    })
    .sort(function (x, y) { return y.length - x.length; });
  var kept = [];
  for (var k = 0; k < pool.length; k += 1) {
    var tag = pool[k];
    if (kept.some(function (existing) { return existing.indexOf(tag) !== -1; })) continue;
    kept.push(tag);
  }
  return kept.filter(function (tag) { return tag.length >= 3; }).slice(0, 5);
}

function buildLocalCard({ transcript, recordedAt, timeZone, durationSeconds = 0, mode = 'recording' }) {
  const cleanTranscript = normalizeTranscript(transcript);
  const sentences = splitSentences(cleanTranscript);
  const tokens = tokenize(cleanTranscript);
  const frequencies = frequencyMap(tokens);
  const fallbackTitle = `录音知识卡片 · ${formatRecordedAt(recordedAt, timeZone)}`;

  let title = '';
  if (sentences[0]) {
      var titleSource = trimPoint(sentences[0].replace(FILLER_PATTERN, ''), 28);
      var strippedTitle = titleSource.replace(TITLE_PREFIX, '').replace(/这块|那一块|这一块/g, '');
      title = strippedTitle.length >= 6 ? strippedTitle : titleSource;
    }
  title = normalizeTitle(title, fallbackTitle);

  const scored = sentences.map((sentence, index) => {
    const sentenceTokens = tokenize(sentence);
    const unique = new Set(sentenceTokens);
    let score = 0;
    for (const token of unique) {
      score += (frequencies.get(token) || 0) * (token.length >= 3 ? 1.3 : 1);
    }
    score /= Math.sqrt(Math.max(sentenceTokens.length, 1));
    score += Math.min(sentence.length, 90) / 180;
    if (index === 0) score += 0.8;
    return { sentence, index, score };
  });

  const picked = scored
    .slice()
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(5, Math.max(3, Math.ceil(sentences.length * 0.35))))
    .sort((a, b) => a.index - b.index)
    .map(({ sentence }) => trimPoint(sentence.replace(FILLER_PATTERN, ''), 80));

  const points = normalizePoints(picked, 5);
  if (points.length === 0) {
    points.push(clampText(cleanTranscript, 120) || '本次录音没有可提取的要点。');
  }
  const tags = normalizeTags(refineTags(topKeywords(tokens, 8)), 5);
  return {
    title,
    summaryPoints: points.slice(0, MAX_POINTS),
    transcript: cleanTranscript,
    recordedAt,
    recordedAtLabel: formatRecordedAt(recordedAt, timeZone),
    timeZone: normalizeTimeZone(timeZone),
    durationSeconds: Math.max(0, Math.round(Number(durationSeconds) || 0)),
    tags,
    mode: mode === 'manual' ? 'manual' : 'recording',
    engine: 'local',
  };
}

function yamlString(value) {
  return JSON.stringify(String(value == null ? '' : value));
}

function escapeMarkdownInline(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\\/g, '\\\\')
    .replace(/([`*_{}[\]()#+.!|~-])/g, '\\$1')
    .replace(/\r?\n/g, ' ');
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function markdownSafeText(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildMarkdown(card) {
  const tags = normalizeTags(card.tags);
  const points = normalizePoints(card.summaryPoints, MAX_POINTS);
  const label = card.recordedAtLabel || formatRecordedAt(card.recordedAt, card.timeZone);
  const minutes = Math.floor(card.durationSeconds / 60);
  const seconds = Math.round(card.durationSeconds % 60);
  const durationText = `${minutes > 0 ? `${minutes} 分 ` : ''}${seconds} 秒`;
  const lines = [
    '---',
    `title: ${yamlString(card.title)}`,
    `created: ${yamlString(new Date().toISOString())}`,
    `recorded_at: ${yamlString(card.recordedAt)}`,
    `recorded_at_local: ${yamlString(`${label}（${card.timeZone || 'UTC'}）`)}`,
    `duration_seconds: ${Number(card.durationSeconds) || 0}`,
    'source: "录音转知识卡片工具"',
    `tags: ${JSON.stringify(tags)}`,
    '---',
    '',
    `# ${escapeMarkdownInline(card.title)}`,
    '',
    `> 录制时间：${markdownSafeText(label)}（${markdownSafeText(card.timeZone || 'UTC')}） · 时长：${durationText}`,
    '',
    '## 摘要要点',
    '',
    ...(points.length ? points.map((point) => `- ${escapeMarkdownInline(point)}`) : ['- 暂无摘要。']),
    '',
    '## 原始转录',
    '',
    markdownSafeText(card.transcript) || '_无转写内容_',
    '',
    '---',
    '',
    '*由「录音转知识卡片工具」自动生成。原始转录未经改写，音频未由本应用保存。*',
    '',
  ];
  return lines.join('\n');
}

function buildEmailText(card) {
  const label = card.recordedAtLabel || formatRecordedAt(card.recordedAt, card.timeZone);
  return [
    card.title,
    '',
    `录制时间：${label}（${card.timeZone || 'UTC'}）`,
    '',
    '摘要要点',
    ...normalizePoints(card.summaryPoints, MAX_POINTS).map((point) => `• ${point}`),
    '',
    '原始转录',
    card.transcript,
    '',
    'Markdown 文件已作为附件发送，可直接保存到你的笔记知识库。',
    '—— 录音转知识卡片工具',
  ].join('\n');
}

function buildEmailHtml(card) {
  const label = card.recordedAtLabel || formatRecordedAt(card.recordedAt, card.timeZone);
  const points = normalizePoints(card.summaryPoints, MAX_POINTS);
  const tags = normalizeTags(card.tags);
  const tagsHtml = tags.length
    ? `<div style="margin:22px 0 0;">${tags
        .map(
          (tag) =>
            `<span style="display:inline-block;margin:0 6px 6px 0;padding:5px 10px;border-radius:999px;background:#eef3e6;color:#33523f;font-size:12px;">#${escapeHtml(
              tag,
            )}</span>`,
        )
        .join('')}</div>`
    : '';
  const pointsHtml = points.length
    ? points
        .map(
          (point) =>
            `<li style="margin:0 0 12px;padding-left:4px;line-height:1.75;color:#293a30;">${escapeHtml(
              point,
            )}</li>`,
        )
        .join('')
    : '<li style="color:#68766d;">暂无摘要。</li>';

  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3efe6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">你的录音已整理为知识卡片，Markdown 文档见附件。</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3efe6;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background:#fffdf8;border:1px solid #ded8ca;border-radius:18px;overflow:hidden;">
        <tr>
          <td style="background:#18372a;padding:26px 30px;color:#f9f5ea;">
            <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#bad3a5;">VOICE · KNOWLEDGE CARD</div>
            <h1 style="margin:10px 0 0;font-family:Georgia,'Songti SC',serif;font-size:27px;line-height:1.35;font-weight:600;">${escapeHtml(
              card.title,
            )}</h1>
            <div style="margin-top:12px;font-size:13px;color:#d5e2cc;">${escapeHtml(label)}（${escapeHtml(
              card.timeZone || 'UTC',
            )}）</div>
          </td>
        </tr>
        <tr><td style="padding:30px;">
          <div style="font-size:11px;letter-spacing:1.8px;color:#7b8a7f;text-transform:uppercase;">Summary</div>
          <h2 style="margin:7px 0 18px;font-size:18px;color:#1f3328;">摘要要点</h2>
          <ul style="margin:0;padding-left:20px;font-size:15px;">${pointsHtml}</ul>
          ${tagsHtml}
          <div style="height:1px;background:#e7e1d5;margin:28px 0;"></div>
          <div style="font-size:11px;letter-spacing:1.8px;color:#7b8a7f;text-transform:uppercase;">Transcript</div>
          <h2 style="margin:7px 0 14px;font-size:18px;color:#1f3328;">原始转录</h2>
          <pre style="margin:0;padding:18px;background:#f5f2ea;border-radius:12px;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:14px;line-height:1.8;color:#4a554d;">${escapeHtml(
            card.transcript,
          )}</pre>
        </td></tr>
        <tr><td style="padding:20px 30px 26px;border-top:1px solid #e7e1d5;font-size:12px;line-height:1.7;color:#7b8a7f;">
          Markdown 文档已作为附件发送，可直接保存到你的笔记知识库。<br>
          由「录音转知识卡片工具」生成 · 音频未由本站保存
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function buildAttachmentFilename(card) {
  const date = new Date(card.recordedAt || Date.now());
  const safeDate = Number.isNaN(date.getTime())
    ? new Date().toISOString().slice(0, 10)
    : date.toISOString().slice(0, 10);
  const time = Number.isNaN(date.getTime())
    ? '0000'
    : `${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}`;
  return `knowledge-card-${safeDate}-${time}.md`;
}

function validateCardForEmail(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const transcript = normalizeTranscript(raw.transcript);
  if (!transcript || transcript.length > MAX_TRANSCRIPT_CHARS) return null;
  const recordedAt = normalizeRecordedAt(raw.recordedAt);
  const timeZone = normalizeTimeZone(raw.timeZone);
  const title = normalizeTitle(raw.title, `录音知识卡片 · ${formatRecordedAt(recordedAt, timeZone)}`);
  const summaryPoints = normalizePoints(raw.summaryPoints, MAX_POINTS);
  const tags = normalizeTags(raw.tags);
  const durationSeconds = Math.min(86400, Math.max(0, Math.round(Number(raw.durationSeconds) || 0)));
  return {
    title,
    summaryPoints,
    transcript,
    recordedAt,
    recordedAtLabel: formatRecordedAt(recordedAt, timeZone),
    timeZone,
    durationSeconds,
    tags,
    mode: raw.mode === 'manual' ? 'manual' : 'recording',
    engine: raw.engine === 'ai' ? 'ai' : 'local',
  };
}

module.exports = {
  MAX_TRANSCRIPT_CHARS,
  MAX_TITLE_CHARS,
  buildAttachmentFilename,
  buildEmailHtml,
  buildEmailText,
  buildLocalCard,
  buildMarkdown,
  escapeHtml,
  formatRecordedAt,
  normalizePoints,
  normalizeRecordedAt,
  normalizeTags,
  normalizeTimeZone,
  normalizeTitle,
  normalizeTranscript,
  validateCardForEmail,
};
