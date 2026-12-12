'use strict';

const path = require('node:path');
const express = require('express');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const {
  MAX_TRANSCRIPT_CHARS,
  buildMarkdown,
  normalizeRecordedAt,
  normalizeTimeZone,
  normalizeTranscript,
  validateCardForEmail,
} = require('./lib/card');
const { generateCard: defaultGenerateCard, getAiStatus } = require('./lib/ai');
const { generateMinutes } = require('./lib/minutes');
const {
  MailNotConfiguredError,
  MailSendError,
  isValidEmail,
  mailStatus,
  normalizeEmail,
  sendKnowledgeCardEmail: defaultSendEmail,
} = require('./lib/email');

const {
  validateCards,
  validateDocuments,
  isValidFormat,
  normalizeFormat,
} = require('./lib/card-package.cjs');
const DEFAULT_MAX_RECORDING_SECONDS = 60 * 60;

function createRateLimiter({ windowMs, max, message, maxBuckets = 10000 }) {
  const buckets = new Map();
  let lastCleanup = Date.now();

  function cleanup(now, force = false) {
    if (!force && now - lastCleanup < windowMs) return;
    lastCleanup = now;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }

  return function rateLimiter(req, res, next) {
    const now = Date.now();
    cleanup(now);
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      // Bound memory when a spoofable forwarded IP creates unbounded keys.
      if (buckets.size >= maxBuckets) {
        cleanup(now, true);
        if (buckets.size >= maxBuckets) {
          const oldest = buckets.keys().next().value;
          if (oldest !== undefined) buckets.delete(oldest);
        }
      }
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    if (bucket.count > max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        ok: false,
        error: {
          code: 'RATE_LIMITED',
          message: message || '请求太频繁，请稍后再试。',
          retryAfter,
        },
      });
    }
    return next();
  };
}

function securityHeaders(env) {
  return function setSecurityHeaders(req, res, next) {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "base-uri 'none'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self' https://voice-knowledge-cards.zhangyuanhaoqwd.workers.dev https://ws-m9jlhd9mscy7davl.cn-beijing.maas.aliyuncs.com",
        "media-src 'none'",
        "worker-src 'none'",
        "manifest-src 'self'",
      ].join('; '),
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'microphone=(self), camera=(), geolocation=(), payment=(), usb=()',
    );
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    if (String(env.NODE_ENV || '').toLowerCase() === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return next();
  };
}

function sameOriginGuard(env) {
  const allowed = String(env.ALLOWED_ORIGIN || '').trim().replace(/\/+$/, '');
  return function guard(req, res, next) {
    const origin = req.get('origin');
    // curl、服务端调用等非浏览器客户端不带 Origin。
    if (!origin) return next();
    const expected = allowed || `${req.protocol}://${req.get('host')}`;
    if (origin === expected) return next();
    return friendlyError(res, 403, 'ORIGIN_NOT_ALLOWED', '请求来源不被允许。');
  };
}

function friendlyError(res, status, code, message, extra = {}) {
  return res.status(status).json({ ok: false, error: { code, message, ...extra } });
}

function createApp(options = {}) {
  const env = options.env || process.env;
  const generateCard = options.generateCard || defaultGenerateCard;
  const sendEmail = options.sendEmail || defaultSendEmail;
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', String(env.TRUST_PROXY || '').toLowerCase() === 'true' ? 1 : false);

  app.use(securityHeaders(env));
  app.use(express.json({ limit: '1200kb', strict: true }));

  const sameOrigin = sameOriginGuard(env);

  const cardLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    max: 40,
    message: '卡片生成请求过于频繁，请 10 分钟后再试。',
  });
  const mailLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 6,
    message: '邮件发送请求过于频繁，请 15 分钟后再试。',
  });

  app.get('/api/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, service: 'voice-knowledge-cards' });
  });

  app.get('/api/config', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const mail = mailStatus(env);
    const ai = getAiStatus(env);
    res.json({
      ok: true,
      appName: '音传文',
      mailConfigured: mail.configured,
      mailProvider: mail.provider,
      aiConfigured: ai.configured,
      aiModel: ai.model,
      maxRecordingSeconds: DEFAULT_MAX_RECORDING_SECONDS,
      segmentSeconds: 900,
      maxStoredRecords: 20,
      cardPackageVersion: 1,
      limits: {
        transcriptChars: MAX_TRANSCRIPT_CHARS,
      },
    });
  });

  app.post('/api/card', sameOrigin, cardLimiter, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = req.body || {};
      const transcript = normalizeTranscript(body.transcript);
      if (!transcript) {
        return friendlyError(
          res,
          422,
          'EMPTY_TRANSCRIPT',
          '没有可整理的转写内容。请先录制说话，或手动输入文字后再试。',
        );
      }
      if (transcript.length > MAX_TRANSCRIPT_CHARS) {
        return friendlyError(
          res,
          413,
          'TRANSCRIPT_TOO_LONG',
          `转写内容超过 ${MAX_TRANSCRIPT_CHARS.toLocaleString('zh-CN')} 字，请缩短后再试。`,
        );
      }

      const recordedAt = normalizeRecordedAt(body.recordedAt);
      const timeZone = normalizeTimeZone(body.timeZone);
      const durationSeconds = Math.min(
        86400,
        Math.max(0, Math.round(Number(body.durationSeconds) || 0)),
      );
      const mode = body.mode === 'manual' ? 'manual' : 'recording';

      const result = await generateCard({
        format: ['markdown', 'anki', 'zettel'].includes(req.body && req.body.format) ? req.body.format : 'markdown',
        speakers: Array.isArray(req.body && req.body.speakers)
          ? req.body.speakers
              .filter(name => typeof name === 'string' && name.trim())
              .slice(0, 6)
              .map(name => name.trim().slice(0, 12))
          : [],
        transcript,
        recordedAt,
        timeZone,
        durationSeconds,
        mode,
        env,
      });
      const markdown = buildMarkdown(result.card);

      return res.json({
        ok: true,
        card: result.card,
        markdown,
        engine: result.engine,
        aiConfigured: Boolean(result.aiConfigured),
        model: result.engine === 'ai' ? result.model || null : null,
        notice:
          result.engine === 'local'
            ? result.aiConfigured
              ? 'AI 服务暂时不可用，已使用本地抽取整理。'
              : '当前站点未配置 AI 服务，已使用本地抽取整理。'
            : null,
      });
    } catch (error) {
      console.error('[api/card]', error.name || 'Error');
      return friendlyError(
        res,
        500,
        'CARD_FAILED',
        '卡片生成失败，请稍后重试。你的转写仍保留在浏览器中。',
      );
    }
  });

  app.post('/api/minutes', sameOrigin, cardLimiter, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = req.body || {};
      const transcript = normalizeTranscript(body.transcript);
      if (!transcript) {
        return friendlyError(res, 422, 'EMPTY_TRANSCRIPT', '没有可整理的转写内容。');
      }
      const speakers = Array.isArray(body.speakers)
        ? body.speakers.filter(name => typeof name === 'string' && name.trim()).slice(0, 8).map(name => name.trim().slice(0, 12))
        : [];
      const result = await generateMinutes({
        transcript,
        recordedAt: normalizeRecordedAt(body.recordedAt),
        recordedAtLabel: typeof body.recordedAtLabel === 'string' ? body.recordedAtLabel.slice(0, 60) : '',
        timeZone: normalizeTimeZone(body.timeZone),
        durationSeconds: Math.min(86400, Math.max(0, Math.round(Number(body.durationSeconds) || 0))),
        durationLabel: typeof body.durationLabel === 'string' ? body.durationLabel.slice(0, 40) : '',
        speakers,
        env,
      });
      if (!result || !result.minutes) {
        return friendlyError(res, 502, 'MINUTES_FAILED', '纪要整理失败，请稍后重试。你的转写仍保留在浏览器中。');
      }
      return res.json({
        ok: true,
        engine: result.engine,
        aiConfigured: Boolean(result.aiConfigured),
        skill: result.skill,
        model: result.engine === 'ai' ? result.model || null : null,
        minutes: result.minutes,
      });
    } catch (error) {
      console.error('[api/minutes]', error.name || 'Error');
      return friendlyError(res, 500, 'MINUTES_FAILED', '纪要整理失败，请稍后重试。你的转写仍保留在浏览器中。');
    }
  });

  app.post('/api/send-email', sameOrigin, mailLimiter, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = req.body || {};
      const to = normalizeEmail(body.to);
      if (!isValidEmail(to)) {
        return friendlyError(res, 422, 'INVALID_EMAIL', '邮箱格式不正确，请检查后重试。');
      }

      if (!isValidFormat(body.format)) {
        return friendlyError(res, 422, 'INVALID_FORMAT', '不支持的附件格式，请选择 Markdown、Anki 或 Zettelkasten。');
      }
      const format = normalizeFormat(body.format);

      const documents = body.documents === undefined ? undefined : validateDocuments(body.documents);
      if (documents === null) {
        return friendlyError(res, 422, 'INVALID_DOCUMENTS', '转写文档无效，请重新选择后再发送。');
      }
      const cards = documents ? undefined : body.cards === undefined ? undefined : validateCards(body.cards);
      const card = cards === undefined && !documents ? validateCardForEmail(body.card) : null;
      if (!card && !cards && !documents) {
        return friendlyError(
          res,
          422,
          'INVALID_CARD',
          '知识卡片内容无效或不完整，请重新生成后再发送。',
        );
      }

      const result = await sendEmail({ to, card, cards, documents, format, env });
      return res.json({
        ok: true,
        provider: result.provider,
        message: `已发送至 ${to}`,
      });
    } catch (error) {
      if (error instanceof MailNotConfiguredError || error.code === 'MAIL_NOT_CONFIGURED') {
        return friendlyError(
          res,
          503,
          'MAIL_NOT_CONFIGURED',
          '邮件服务尚未配置，暂时无法发送。请站点管理员配置 SMTP 或 Resend 后重试。',
        );
      }
      if (error instanceof MailSendError || error.code === 'MAIL_SEND_FAILED') {
        console.error(
          '[api/send-email] provider error',
          error.providerStatus || error.providerCode || 'unknown',
        );
        return friendlyError(
          res,
          502,
          'MAIL_SEND_FAILED',
          '邮件发送失败。请确认邮箱地址无误，稍后再试；若持续失败，请联系站点管理员。',
        );
      }
      if (error.code === 'INVALID_EMAIL') {
        return friendlyError(res, 422, 'INVALID_EMAIL', '邮箱格式不正确，请检查后重试。');
      }
      console.error('[api/send-email]', error.name || 'Error');
      return friendlyError(res, 500, 'MAIL_FAILED', '邮件发送失败，请稍后重试。');
    }
  });

  app.use('/api', (req, res) => {
    return friendlyError(res, 404, 'NOT_FOUND', '接口不存在。');
  });

  const publicDir = path.join(__dirname, 'public');
  app.use(
    express.static(publicDir, {
      index: false,
      etag: true,
      lastModified: true,
      setHeaders(res) {
        res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use((req, res) => {
    if (req.accepts('html')) {
      return res.status(404).sendFile(path.join(publicDir, '404.html'));
    }
    return res.status(404).json({ ok: false, error: { code: 'NOT_FOUND', message: '页面不存在。' } });
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error && (error.type === 'entity.parse.failed' || error instanceof SyntaxError)) {
      return friendlyError(res, 400, 'INVALID_JSON', '请求格式不正确。');
    }
    if (error && error.type === 'entity.too.large') {
      return friendlyError(res, 413, 'PAYLOAD_TOO_LARGE', '提交内容过大，请缩短后再试。');
    }
    console.error('[server]', error && error.name ? error.name : 'Error');
    return friendlyError(res, 500, 'SERVER_ERROR', '服务器开小差了，请稍后重试。');
  });

  return app;
}

function startServer() {
  const app = createApp();
  const port = Number.parseInt(process.env.PORT, 10) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const server = app.listen(port, host, () => {
    const mail = mailStatus(process.env);
    const ai = getAiStatus(process.env);
    console.log(`音传文已启动：http://localhost:${port}`);
    console.log(`AI 整理：${ai.configured ? `已配置（${ai.model}）` : '未配置，使用本地整理'}`);
    console.log(`邮件服务：${mail.configured ? `已配置（${mail.provider}）` : '未配置'}`);
  });

  function shutdown(signal) {
    console.log(`收到 ${signal}，正在关闭服务…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { createApp, createRateLimiter, startServer };
