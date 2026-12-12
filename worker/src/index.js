/**
 * VoiceCard mail API — Cloudflare Worker
 *
 * Public responsibilities:
 *   GET  /api/config
 *   GET  /api/health
 *   POST /api/send-email
 *
 * Card generation stays in the browser. This Worker only validates the card
 * and sends it through SMTP (worker-mailer) or Resend. Secrets stay in Cloudflare.
 */

import packages from '../../lib/card-package.cjs';
import ai from '../../lib/ai.js';
import minutesLib from '../../lib/minutes.js';
const { validateCards, validateDocuments, buildPackage, buildDocumentPackage, isValidFormat, normalizeFormat } = packages;
const MAX_TRANSCRIPT_CHARS = 30000;
const MAX_POINTS = 6;
const RATE_LIMIT = 6;
const CARD_RATE_LIMIT = 30;
const RATE_WINDOW_SECONDS = 15 * 60;
const DEFAULT_ORIGIN = 'https://zhangyuanhaoqwd-bit.github.io';
const EMAIL_PATTERN =
  /^[^\s@<>()[\]\\,;:]+@[^\s@<>()[\]\\,;:]+\.[^\s@<>()[\]\\,;:]{2,}$/;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
  'Permissions-Policy': 'camera=(), geolocation=(), payment=(), usb=()',
};

function allowedOrigin(env) {
  return String(env.ALLOWED_ORIGIN || DEFAULT_ORIGIN).replace(/\/+$/, '');
}

function originMatches(request, env) {
  const origin = request.headers.get('Origin');
  return !origin || origin === allowedOrigin(env);
}

function corsHeaders(env, request) {
  const requested = request ? request.headers.get('Access-Control-Request-Headers') : null;
  return {
    'Access-Control-Allow-Origin': allowedOrigin(env),
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    // Safari 在 cache 模式请求下会带上 cache-control / pragma，预检必须放行。
    'Access-Control-Allow-Headers': requested || 'Content-Type, Accept, Cache-Control, Pragma',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function json(data, status, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...corsHeaders(env),
    },
  });
}

function fail(env, status, code, message) {
  return json({ ok: false, error: { code, message } }, status, env);
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isValidEmail(value) {
  const email = normalizeEmail(value);
  if (!email || email.length > 254 || email.includes('..')) return false;
  const parts = email.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64 || !domain) return false;
  if (domain.startsWith('-') || domain.endsWith('-')) return false;
  return EMAIL_PATTERN.test(email);
}

function cleanText(value, maxLength) {
  return String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function normalizeTranscript(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizePoints(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const point = cleanText(
      item.replace(/^[-*•\d.、\s]+/, '').replace(/[。；;]+$/g, ''),
      180,
    );
    if (!point) continue;
    const key = point.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(point);
    if (result.length >= MAX_POINTS) break;
  }
  return result;
}

function normalizeTags(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const tag = cleanText(item.replace(/^#+/, ''), 20).replace(/[，,。；;]+$/g, '');
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
    if (result.length >= 8) break;
  }
  return result;
}

function normalizeTimeZone(value) {
  if (typeof value !== 'string' || value.length > 64) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    return value;
  } catch {
    return 'UTC';
  }
}

function normalizeRecordedAt(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return new Date().toISOString();
  const now = Date.now();
  if (date.getTime() > now + 10 * 60 * 1000) return new Date().toISOString();
  if (date.getTime() < Date.UTC(2000, 0, 1)) return new Date().toISOString();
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

function validateCard(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const transcript = normalizeTranscript(raw.transcript);
  if (!transcript || transcript.length > MAX_TRANSCRIPT_CHARS) return null;
  const timeZone = normalizeTimeZone(raw.timeZone);
  const recordedAt = normalizeRecordedAt(raw.recordedAt);
  return {
    title:
      cleanText(raw.title, 80).replace(/^#+\s*/, '') || '未命名知识卡片',
    summaryPoints: normalizePoints(raw.summaryPoints),
    transcript,
    recordedAt,
    recordedAtLabel: formatRecordedAt(recordedAt, timeZone),
    timeZone,
    durationSeconds: Math.min(
      86400,
      Math.max(0, Math.round(Number(raw.durationSeconds) || 0)),
    ),
    tags: normalizeTags(raw.tags),
    mode: raw.mode === 'manual' ? 'manual' : 'recording',
  };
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

function escapeMarkdownInline(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\\/g, '\\\\')
    .replace(/([`*_{}[\]()#+.!|~-])/g, '\\$1')
    .replace(/\r?\n/g, ' ');
}

function yamlString(value) {
  return JSON.stringify(String(value == null ? '' : value));
}

function buildMarkdown(card) {
  const points = card.summaryPoints.length ? card.summaryPoints : ['暂无摘要。'];
  const minutes = Math.floor(card.durationSeconds / 60);
  const seconds = Math.round(card.durationSeconds % 60);
  const durationText = `${minutes > 0 ? `${minutes} 分 ` : ''}${seconds} 秒`;
  return [
    '---',
    `title: ${yamlString(card.title)}`,
    `created: ${yamlString(new Date().toISOString())}`,
    `recorded_at: ${yamlString(card.recordedAt)}`,
    `recorded_at_local: ${yamlString(`${card.recordedAtLabel}（${card.timeZone}）`)}`,
    `duration_seconds: ${card.durationSeconds}`,
    'source: "音传文"',
    `tags: ${JSON.stringify(card.tags)}`,
    '---',
    '',
    `# ${escapeMarkdownInline(card.title)}`,
    '',
    `> 录制时间：${markdownSafeText(card.recordedAtLabel)}（${markdownSafeText(card.timeZone)}） · 时长：${durationText}`,
    '',
    '## 摘要要点',
    '',
    ...points.map((point) => `- ${escapeMarkdownInline(point)}`),
    '',
    '## 原始转录',
    '',
    markdownSafeText(card.transcript),
    '',
    '---',
    '',
    '*由「音传文」自动生成。原始转录未经改写，音频未由本应用保存。*',
    '',
  ].join('\n');
}

function buildEmailText(card) {
  return [
    card.title,
    '',
    `录制时间：${card.recordedAtLabel}（${card.timeZone}）`,
    '',
    '摘要要点',
    ...card.summaryPoints.map((point) => `• ${point}`),
    '',
    '原始转录',
    card.transcript,
    '',
    'Markdown 文件已作为附件发送，可直接保存到你的笔记知识库。',
    '—— 音传文',
  ].join('\n');
}

function buildEmailHtml(card) {
  const pointsHtml = card.summaryPoints.length
    ? card.summaryPoints
        .map(
          (point) =>
            `<li style="margin:0 0 12px;line-height:1.75;color:#293a30;">${escapeHtml(point)}</li>`,
        )
        .join('')
    : '<li style="color:#68766d;">暂无摘要。</li>';
  const tagsHtml = card.tags.length
    ? `<div style="margin:20px 0 0;">${card.tags
        .map(
          (tag) =>
            `<span style="display:inline-block;margin:0 6px 6px 0;padding:5px 10px;border-radius:999px;background:#eef3e6;color:#33523f;font-size:12px;">#${escapeHtml(tag)}</span>`,
        )
        .join('')}</div>`
    : '';

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3efe6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3efe6;padding:28px 12px;"><tr><td align="center">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background:#fffdf8;border:1px solid #ded8ca;border-radius:18px;overflow:hidden;">
      <tr><td style="background:#18372a;padding:26px 30px;color:#f9f5ea;">
        <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#bad3a5;">VOICE · KNOWLEDGE CARD</div>
        <h1 style="margin:10px 0 0;font-family:Georgia,'Songti SC',serif;font-size:27px;line-height:1.35;font-weight:600;">${escapeHtml(card.title)}</h1>
        <div style="margin-top:12px;font-size:13px;color:#d5e2cc;">${escapeHtml(card.recordedAtLabel)}（${escapeHtml(card.timeZone)}）</div>
      </td></tr>
      <tr><td style="padding:30px;">
        <div style="font-size:11px;letter-spacing:1.8px;color:#7b8a7f;text-transform:uppercase;">Summary</div>
        <h2 style="margin:7px 0 18px;font-size:18px;color:#1f3328;">摘要要点</h2>
        <ul style="margin:0;padding-left:20px;font-size:15px;">${pointsHtml}</ul>
        ${tagsHtml}
        <div style="height:1px;background:#e7e1d5;margin:28px 0;"></div>
        <div style="font-size:11px;letter-spacing:1.8px;color:#7b8a7f;text-transform:uppercase;">Transcript</div>
        <h2 style="margin:7px 0 14px;font-size:18px;color:#1f3328;">原始转录</h2>
        <pre style="margin:0;padding:18px;background:#f5f2ea;border-radius:12px;white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:14px;line-height:1.8;color:#4a554d;">${escapeHtml(card.transcript)}</pre>
      </td></tr>
      <tr><td style="padding:20px 30px 26px;border-top:1px solid #e7e1d5;font-size:12px;line-height:1.7;color:#7b8a7f;">
        Markdown 文档已作为附件发送，可直接保存到你的笔记知识库。<br>
        由「音传文」生成 · 音频未由本站保存
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;
}

function buildFilename(card) {
  const date = new Date(card.recordedAt);
  const safeDate = Number.isNaN(date.getTime())
    ? new Date().toISOString().slice(0, 10)
    : date.toISOString().slice(0, 10);
  const time = Number.isNaN(date.getTime())
    ? '0000'
    : `${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}`;
  return `knowledge-card-${safeDate}-${time}.md`;
}

function base64Encode(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function senderAddress(value) {
  const text = String(value || '').trim();
  if (/[\r\n]/.test(text)) return null;
  const match = text.match(/^([^<>]*)<([^<>]+)>$/);
  const email = match ? match[2].trim() : text;
  if (!isValidEmail(email)) return null;
  return { email, ...(match ? { name: match[1].trim().replace(/^"|"$/g, '') } : {}) };
}

function mailProvider(env) {
  const provider = String(env.MAIL_PROVIDER || '').trim().toLowerCase();
  if (provider) return ['smtp', 'resend'].includes(provider) ? provider : null;
  return String(env.SMTP_HOST || '').trim() ? 'smtp' : env.RESEND_API_KEY ? 'resend' : null;
}

function smtpConfig(env) {
  const host = String(env.SMTP_HOST || '').trim();
  const port = Number(env.SMTP_PORT || 465);
  const username = String(env.SMTP_USER || '').trim();
  const password = String(env.SMTP_PASS || '');
  // Require TLS from connection establishment. The library's STARTTLS support
  // is opportunistic and can authenticate without TLS when it is not advertised.
  const secure = String(env.SMTP_SECURE || 'true').toLowerCase();
  if (!host || /[\s/:]/.test(host) || port !== 465 ||
      secure !== 'true' || !username || !password || /[\r\n]/.test(username + password)) {
    return null;
  }
  return {
    host, port, secure: true, startTls: false,
    credentials: { username, password },
    authType: ['login', 'plain'],
    logLevel: 4, // LogLevel.NONE: SMTP responses may contain private information.
    socketTimeoutMs: 10000,
    responseTimeoutMs: 10000,
  };
}

function mailConfigured(env) {
  if (!senderAddress(env.MAIL_FROM)) return false;
  const provider = mailProvider(env);
  return provider === 'smtp' ? Boolean(smtpConfig(env))
    : provider === 'resend' && Boolean(String(env.RESEND_API_KEY || '').trim());
}

function base64Bytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

async function sendWithSmtp({ to, card, cards, documents, format, env }, loadMailer) {
  const { WorkerMailer } = await loadMailer();
  const payload = {
    from: senderAddress(env.MAIL_FROM),
    to,
    subject: cleanText(`【知识卡片】${card.title}`, 160),
    text: buildEmailText(card),
    html: buildEmailHtml(card),
    attachments: [{
      filename: buildFilename(card),
      content: base64Encode(buildMarkdown(card)),
      mimeType: 'text/markdown; charset=utf-8',
    }],
  };
  if (cards || documents) {
    const bundle = documents ? buildDocumentPackage(documents) : buildPackage(cards, format);
    Object.assign(payload, { subject: bundle.subject, text: bundle.text, html: bundle.html,
      attachments: [{ filename: bundle.filename, content: base64Bytes(bundle.bytes), mimeType: bundle.mimeType || 'application/zip' }] });
  }
  if (isValidEmail(env.MAIL_REPLY_TO)) payload.reply = normalizeEmail(env.MAIL_REPLY_TO);
  const mailer = await WorkerMailer.connect(smtpConfig(env));
  try {
    await mailer.send(payload);
  } finally {
    // A failed QUIT must not turn an accepted message into a reported failure.
    await mailer.close().catch(() => {});
  }
  return { provider: 'smtp' };
}

const MEMORY_BUCKET_LIMIT = 5000;
const memoryBuckets = new Map();

function memoryRateLimited(ip) {
  const now = Date.now();
  if (memoryBuckets.size >= MEMORY_BUCKET_LIMIT) {
    for (const [key, bucket] of memoryBuckets) {
      if (bucket.resetAt <= now) memoryBuckets.delete(key);
    }
    if (memoryBuckets.size >= MEMORY_BUCKET_LIMIT) memoryBuckets.clear();
  }
  const bucket = memoryBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    memoryBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_SECONDS * 1000 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT;
}

const cardBuckets = new Map();
function isCardRateLimited(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const now = Date.now();
  const bucket = cardBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    if (cardBuckets.size > 5000) cardBuckets.clear();
    cardBuckets.set(ip, { count: 1, resetAt: now + 60 * 60 * 1000 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > CARD_RATE_LIMIT;
}

async function isRateLimited(request) {
  const ip = request.headers.get('CF-Connecting-IP');
  // Isolate-local fallback so a cache miss or eviction cannot disable limits.
  if (ip && memoryRateLimited(ip)) return true;
  try {
    const cache = caches.default;
    const key = new Request(
      `https://rate-limit.voice-card.internal/${encodeURIComponent(ip || 'unknown')}`,
      { method: 'GET' },
    );
    const cached = await cache.match(key);
    const count = cached ? Number(await cached.text()) || 0 : 0;
    if (count >= RATE_LIMIT) return true;
    await cache.put(
      key,
      new Response(String(count + 1), {
        headers: { 'Cache-Control': `public, max-age=${RATE_WINDOW_SECONDS}` },
      }),
    );
    return false;
  } catch {
    return false;
  }
}

async function sendWithResend({ to, card, cards, documents, format, env }) {
  if (!mailConfigured(env)) {
    const error = new Error('MAIL_NOT_CONFIGURED');
    error.code = 'MAIL_NOT_CONFIGURED';
    throw error;
  }

  const markdown = buildMarkdown(card);
  const filename = buildFilename(card);
  const subject = cleanText(`【知识卡片】${card.title}`, 160);
  const payload = {
    from: String(env.MAIL_FROM || '')
      .replace(/[\r\n]+/g, ' ')
      .trim(),
    to: [to],
    subject,
    text: buildEmailText(card),
    html: buildEmailHtml(card),
    attachments: [{ filename, content: base64Encode(markdown) }],
  };
  if (cards || documents) {
    const bundle = documents ? buildDocumentPackage(documents) : buildPackage(cards, format);
    Object.assign(payload, { subject: bundle.subject, text: bundle.text, html: bundle.html,
      attachments: [{ filename: bundle.filename, content: base64Bytes(bundle.bytes), contentType: bundle.mimeType || 'application/zip' }] });
  }
  if (env.MAIL_REPLY_TO && isValidEmail(env.MAIL_REPLY_TO)) {
    payload.reply_to = normalizeEmail(env.MAIL_REPLY_TO);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${String(env.RESEND_API_KEY).trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.error('resend_error', response.status);
      const error = new Error('RESEND_FAILED');
      error.code = 'RESEND_FAILED';
      throw error;
    }
    const data = await response.json().catch(() => ({}));
    return { provider: 'resend', id: data.id || null };
  } finally {
    clearTimeout(timer);
  }
}


// ---- 阿里百炼语音识别（会议模式：录音上传 + 说话人分离）----
const ASR_MAX_BYTES = 40 * 1024 * 1024;

function asrConfig(env) {
  const apiKey = String(env.DASHSCOPE_API_KEY || '').trim();
  const host = String(env.DASHSCOPE_HOST || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const model = String(env.ASR_MODEL || 'paraformer-v2').trim();
  return { apiKey, host, model, configured: Boolean(apiKey && host && model) };
}

async function dashscopeFetch(env, path, init = {}) {
  const config = asrConfig(env);
  return fetch(`https://${config.host}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
}

function normalizeSegments(payload) {
  const transcripts = (payload && payload.transcripts) || [];
  const segments = [];
  for (const transcript of transcripts) {
    for (const sentence of transcript.sentences || []) {
      const text = String(sentence.text || '').trim();
      if (!text) continue;
      segments.push({
        speaker: Number.isInteger(sentence.speaker_id) ? sentence.speaker_id : null,
        start: Math.round(Number(sentence.begin_time) || 0),
        end: Math.round(Number(sentence.end_time) || 0),
        text,
      });
    }
  }
  segments.sort((a, b) => a.start - b.start);
  return segments;
}

// 旧的音频暂存 DO（已改为 base64 直传，保留空类以兼容线上命名空间）
export class AudioStore {
  constructor(state) { this.state = state; }
  async fetch() { return new Response('gone', { status: 410 }); }
}

export function createWorker({ loadMailer = () => import('worker-mailer') } = {}) {
  return {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      if (!originMatches(request, env)) {
        return new Response('Forbidden', { status: 403, headers: SECURITY_HEADERS });
      }
      return new Response(null, {
        status: 204,
        headers: { ...corsHeaders(env, request), ...SECURITY_HEADERS, 'Cache-Control': 'no-store' },
      });
    }

    if (!originMatches(request, env)) {
      return fail(env, 403, 'ORIGIN_NOT_ALLOWED', '该来源未被允许。');
    }

    if (request.method === 'GET' && url.pathname === '/api/health') {
      return json({ ok: true, service: 'voice-card-mail-worker' }, 200, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/asr-token') {
      const config = asrConfig(env);
      if (!config.configured) {
        return fail(env, 503, 'ASR_NOT_CONFIGURED', '语音识别服务尚未配置，请使用快速模式。');
      }
      const issued = await dashscopeFetch(env, '/api/v1/tokens?expire_in_seconds=1800', {
        method: 'POST',
        body: '{}',
      });
      const payload = await issued.json().catch(() => null);
      if (!payload || !payload.token) {
        return fail(env, 502, 'ASR_TOKEN_FAILED', '暂时无法获取识别凭证，请稍后重试。');
      }
      return json({ ok: true, token: payload.token, expiresAt: payload.expires_at, host: config.host }, 200, env);
    }

    if (request.method === 'GET' && url.pathname === '/api/asr-status') {
      const taskId = url.searchParams.get('task') || '';
      if (!/^[0-9a-f-]{20,}$/i.test(taskId)) return fail(env, 422, 'INVALID_TASK', '任务参数不正确。');
      const polled = await dashscopeFetch(env, `/api/v1/tasks/${encodeURIComponent(taskId)}`, { method: 'GET' });
      const task = await polled.json().catch(() => null);
      const status = task && task.output && task.output.task_status;
      if (status === 'FAILED') {
        return fail(env, 502, 'ASR_FAILED', '语音识别失败，请改用快速模式重试。');
      }
      if (status !== 'SUCCEEDED') {
        return json({ ok: true, status: status === 'RUNNING' ? 'running' : 'pending' }, 200, env);
      }
      const file = (task.output.results || [])[0] || {};
      if (!file.transcription_url) return fail(env, 502, 'ASR_EMPTY', '识别结果为空。');
      const payload = await (await fetch(file.transcription_url)).json().catch(() => null);
      const segments = normalizeSegments(payload);
      if (!segments.length) return fail(env, 422, 'ASR_EMPTY', '这段录音没有识别到内容。');
      return json({ ok: true, status: 'succeeded', segments }, 200, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/card') {
      if (isCardRateLimited(request)) {
        return fail(env, 429, 'RATE_LIMITED', '卡片生成太频繁，请稍后再试。');
      }
      const status = ai.getAiStatus(env);
      if (!status.configured) {
        return fail(env, 503, 'AI_NOT_CONFIGURED', '大模型提炼尚未配置，请使用本地抽取。');
      }
      let body = null;
      try {
        const text = await request.text();
        if (text.length > 40000) return fail(env, 413, 'TOO_LARGE', '转写内容过长。');
        body = JSON.parse(text);
      } catch {
        return fail(env, 400, 'INVALID_JSON', '请求格式不正确。');
      }
      const transcript = typeof body.transcript === 'string' ? body.transcript : '';
      if (transcript.trim().length < 8) {
        return fail(env, 422, 'INVALID_TRANSCRIPT', '转写内容太短，无法提炼。');
      }
      const cardFormat = ['markdown', 'anki', 'zettel'].includes(body.format) ? body.format : 'markdown';
      const speakers = Array.isArray(body.speakers)
        ? body.speakers.filter(name => typeof name === 'string' && name.trim()).slice(0, 6).map(name => name.trim().slice(0, 12))
        : [];
      let result = null;
      try {
        result = await ai.generateCard({
          format: cardFormat,
          transcript,
          recordedAt: body.recordedAt,
          timeZone: body.timeZone,
          durationSeconds: Number(body.durationSeconds) || 0,
          mode: body.mode === 'manual' ? 'manual' : 'recording',
          speakers,
          env,
          timeoutMs: 40000,
        });
      } catch {
        result = null;
      }
      if (!result || result.engine !== 'ai') {
        return fail(env, 502, 'AI_UNAVAILABLE', '大模型提炼暂时不可用，请使用本地抽取。');
      }
      return json({ ok: true, engine: 'ai', skill: status.skill, model: status.model, format: cardFormat, card: result.card }, 200, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/minutes') {
      if (isCardRateLimited(request)) {
        return fail(env, 429, 'RATE_LIMITED', '纪要生成太频繁，请稍后再试。');
      }
      let body = null;
      try {
        const text = await request.text();
        if (text.length > 240000) return fail(env, 413, 'TOO_LARGE', '转写内容过长。');
        body = JSON.parse(text);
      } catch {
        return fail(env, 400, 'INVALID_JSON', '请求格式不正确。');
      }
      const transcript = typeof body.transcript === 'string' ? body.transcript : '';
      if (transcript.trim().length < 8) {
        return fail(env, 422, 'INVALID_TRANSCRIPT', '转写内容太短，无法整理纪要。');
      }
      const speakers = Array.isArray(body.speakers)
        ? body.speakers.filter(name => typeof name === 'string' && name.trim()).slice(0, 8).map(name => name.trim().slice(0, 12))
        : [];
      let result = null;
      try {
        result = await minutesLib.generateMinutes({
          transcript,
          recordedAt: body.recordedAt,
          recordedAtLabel: typeof body.recordedAtLabel === 'string' ? body.recordedAtLabel.slice(0, 60) : '',
          timeZone: body.timeZone,
          durationSeconds: Number(body.durationSeconds) || 0,
          durationLabel: typeof body.durationLabel === 'string' ? body.durationLabel.slice(0, 40) : '',
          speakers,
          env,
          timeoutMs: 40000,
        });
      } catch {
        result = null;
      }
      if (!result || !result.minutes) {
        return fail(env, 502, 'MINUTES_FAILED', '纪要整理失败，请稍后重试。你的转写仍保留在浏览器中。');
      }
      return json(
        {
          ok: true,
          engine: result.engine,
          aiConfigured: Boolean(result.aiConfigured),
          skill: result.skill,
          model: result.engine === 'ai' ? result.model || null : null,
          minutes: result.minutes,
        },
        200,
        env,
      );
    }

    if (request.method === 'GET' && url.pathname === '/api/config') {
      const configured = mailConfigured(env);
      return json(
        {
          ok: true,
          appName: '音传文',
          mailConfigured: configured,
          mailProvider: configured ? mailProvider(env) : null,
          aiConfigured: ai.getAiStatus(env).configured,
          aiModel: ai.getAiStatus(env).model,
          aiSkill: ai.getAiStatus(env).skill,
          localCardOnly: !ai.getAiStatus(env).configured,
          maxRecordingSeconds: 14400,
          segmentSeconds: 900,
          maxStoredRecords: 20,
          cardPackageVersion: 1,
          limits: { transcriptChars: MAX_TRANSCRIPT_CHARS },
        },
        200,
        env,
      );
    }

    if (request.method === 'POST' && url.pathname === '/api/send-email') {
      if (!mailConfigured(env)) {
        return fail(
          env,
          503,
          'MAIL_NOT_CONFIGURED',
          '邮件服务尚未配置。请在 Cloudflare Worker 中设置发件人及 SMTP 或 Resend 凭据。',
        );
      }
      if (await isRateLimited(request)) {
        return fail(env, 429, 'RATE_LIMITED', '邮件发送太频繁，请 15 分钟后再试。');
      }

      if (Number(request.headers.get('Content-Length')) > 1000000) {
        return fail(env, 413, 'TOO_LARGE', '邮件请求过大。');
      }
      const contentType = request.headers.get('Content-Type') || '';
      if (!/^application\/json\b/i.test(contentType)) {
        return fail(env, 415, 'UNSUPPORTED_MEDIA_TYPE', '请求必须使用 application/json。');
      }
      let body;
      try {
        const text = await request.text();
        if (text.length > 1000000) return fail(env, 413, 'TOO_LARGE', '邮件请求过大。');
        body = JSON.parse(text);
      } catch {
        return fail(env, 400, 'INVALID_JSON', '请求格式不正确。');
      }

      if (!isValidFormat(body && body.format)) {
        return fail(env, 422, 'INVALID_FORMAT', '不支持的附件格式，请选择 Markdown、Anki 或 Zettelkasten。');
      }
      const attachmentFormat = normalizeFormat(body && body.format);
      const to = normalizeEmail(body && body.to);
      if (!isValidEmail(to)) {
        return fail(env, 422, 'INVALID_EMAIL', '邮箱格式不正确，请检查后重试。');
      }
      const documents = body && body.documents !== undefined ? validateDocuments(body.documents) : undefined;
      if (documents === null) {
        return fail(env, 422, 'INVALID_DOCUMENTS', '转写文档无效，请重新选择后再发送。');
      }
      const cards = documents || !body || body.cards === undefined ? undefined : validateCards(body.cards);
      let card;
      if (documents) {
        card = {
          title: documents[0].name, transcript: '', summaryPoints: [], tags: [], recordedAt: new Date().toISOString(),
          recordedAtLabel: documents[0].recordedAtLabel || '', timeZone: 'UTC', durationSeconds: 0,
        };
      } else if (cards !== undefined) {
        card = cards && {
          title: cards[0].title, transcript: '', summaryPoints: [], tags: [], recordedAt: new Date().toISOString(),
          recordedAtLabel: '', timeZone: 'UTC', durationSeconds: 0,
        };
      } else {
        card = validateCard(body && body.card);
      }
      if (!card || cards === null) {
        return fail(
          env,
          422,
          'INVALID_CARD',
          '知识卡片内容无效或过长，请重新生成后再发送。',
        );
      }

      try {
        const result = mailProvider(env) === 'smtp'
          ? await sendWithSmtp({ to, card, cards, documents, format: attachmentFormat, env }, loadMailer)
          : await sendWithResend({ to, card, cards, documents, format: attachmentFormat, env });
        return json(
          {
            ok: true,
            provider: result.provider,
            message: `已发送至 ${to}`,
          },
          200,
          env,
        );
      } catch (error) {
        if (error && error.code === 'MAIL_NOT_CONFIGURED') {
          return fail(env, 503, 'MAIL_NOT_CONFIGURED', '邮件服务尚未配置。');
        }
        return fail(
          env,
          502,
          'MAIL_SEND_FAILED',
          mailProvider(env) === 'smtp'
            ? '邮件提交未完成。请先检查收件箱；若未收到，请检查 SMTP 地址、TLS 端口及邮箱授权码。'
            : '邮件发送失败。请确认 Resend 发件域名已验证，稍后再试。',
        );
      }
    }

    return fail(env, 404, 'NOT_FOUND', '接口不存在。');
  },
  };
}

export default createWorker();
