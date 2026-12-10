'use strict';

const {
  buildAttachmentFilename,
  buildEmailHtml,
  buildEmailText,
  buildMarkdown,
} = require('./card');
const { buildPackage, buildDocumentPackage } = require('./card-package.cjs');

class MailNotConfiguredError extends Error {
  constructor(message = '邮件服务尚未配置。') {
    super(message);
    this.name = 'MailNotConfiguredError';
    this.code = 'MAIL_NOT_CONFIGURED';
  }
}

class MailSendError extends Error {
  constructor(message = '邮件发送失败，请稍后重试。') {
    super(message);
    this.name = 'MailSendError';
    this.code = 'MAIL_SEND_FAILED';
  }
}

const EMAIL_PATTERN = /^[^\s@<>()[\]\\,;:]+@[^\s@<>()[\]\\,;:]+\.[^\s@<>()[\]\\,;:]{2,}$/;

function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function isValidEmail(raw) {
  const email = normalizeEmail(raw);
  if (!email || email.length > 254) return false;
  if (email.includes('..')) return false;
  const [local, domain] = email.split('@');
  if (!local || local.length > 64 || !domain) return false;
  if (domain.startsWith('-') || domain.endsWith('-')) return false;
  return EMAIL_PATTERN.test(email);
}

function safeHeader(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function extractAddress(value) {
  const match = String(value || '').match(/<([^<>]+)>/);
  return (match ? match[1] : String(value || '')).trim();
}

function readMailConfig(env = process.env) {
  const from = safeHeader(env.MAIL_FROM);
  const replyTo = safeHeader(env.MAIL_REPLY_TO);
  const resendKey = String(env.RESEND_API_KEY || '').trim();
  const smtpHost = String(env.SMTP_HOST || '').trim();
  const smtpUser = String(env.SMTP_USER || '').trim();
  const smtpPass = String(env.SMTP_PASS || '').trim();
  const smtpPort = Number.parseInt(env.SMTP_PORT, 10) || 587;
  const providerHint = String(env.MAIL_PROVIDER || '').trim().toLowerCase();

  let provider = null;
  if (providerHint === 'resend' && resendKey) provider = 'resend';
  else if (providerHint === 'smtp' && smtpHost) provider = 'smtp';
  else if (!providerHint && resendKey) provider = 'resend';
  else if (!providerHint && smtpHost) provider = 'smtp';

  const fromAddress = extractAddress(from);
  const configured = Boolean(
    from &&
      isValidEmail(fromAddress) &&
      ((provider === 'resend' && resendKey) || (provider === 'smtp' && smtpHost)),
  );

  return {
    configured,
    provider,
    from,
    fromAddress,
    replyTo: isValidEmail(extractAddress(replyTo)) ? replyTo : '',
    resendKey,
    smtp: {
      host: smtpHost,
      port: smtpPort,
      secure:
        String(env.SMTP_SECURE || '').toLowerCase() === 'true' ||
        (String(env.SMTP_SECURE || '').toLowerCase() !== 'false' && smtpPort === 465),
      user: smtpUser,
      pass: smtpPass,
      rejectUnauthorized: String(env.SMTP_TLS_REJECT_UNAUTHORIZED || '').toLowerCase() !== 'false',
    },
  };
}

function mailStatus(env = process.env) {
  const config = readMailConfig(env);
  return { configured: config.configured, provider: config.configured ? config.provider : null };
}

function buildMailPayload({ to, card, cards, documents, format, config }) {
  const recipient = normalizeEmail(to);
  if (!isValidEmail(recipient)) {
    const error = new Error('邮箱格式不正确。');
    error.code = 'INVALID_EMAIL';
    throw error;
  }
  if (!config.configured) {
    throw new MailNotConfiguredError();
  }

  if (cards || documents) {
    const bundle = documents ? buildDocumentPackage(documents) : buildPackage(cards, format);
    return { ...bundle, to: recipient, from: config.from, replyTo: config.replyTo || undefined,
      attachments: [{
        filename: bundle.filename,
        content: Buffer.from(bundle.bytes).toString('base64'),
        contentType: bundle.mimeType || 'application/zip',
      }] };
  }
  const markdown = buildMarkdown(card);
  const filename = buildAttachmentFilename(card);
  return {
    to: recipient,
    from: config.from,
    replyTo: config.replyTo || undefined,
    subject: safeHeader(`【知识卡片】${card.title}`).slice(0, 160),
    text: buildEmailText(card),
    html: buildEmailHtml(card),
    markdown,
    filename,
  };
}

async function sendWithResend({ payload, config, fetchImpl = globalThis.fetch, timeoutMs = 30000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: payload.from,
        to: [payload.to],
        reply_to: payload.replyTo,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
        attachments: payload.attachments || [
          {
            filename: payload.filename,
            content: Buffer.from(payload.markdown, 'utf8').toString('base64'),
            content_type: 'text/markdown; charset=utf-8',
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const error = new MailSendError();
      error.providerStatus = response.status;
      error.providerBody = body.slice(0, 500);
      throw error;
    }
    const data = await response.json().catch(() => ({}));
    return { provider: 'resend', id: data.id || null };
  } catch (error) {
    if (error instanceof MailSendError) throw error;
    throw new MailSendError();
  } finally {
    clearTimeout(timer);
  }
}

function createSmtpTransport(config, nodemailer) {
  return nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.user
      ? { user: config.smtp.user, pass: config.smtp.pass }
      : undefined,
    tls: { rejectUnauthorized: config.smtp.rejectUnauthorized },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
  });
}

async function sendWithSmtp({ payload, config }) {
  let nodemailer;
  try {
    nodemailer = require('nodemailer');
  } catch {
    throw new MailSendError('服务器缺少邮件依赖。');
  }
  const transporter = createSmtpTransport(config, nodemailer);
  try {
    const info = await transporter.sendMail({
      from: payload.from,
      to: payload.to,
      replyTo: payload.replyTo,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      attachments: payload.attachments ? payload.attachments.map(a => ({ ...a, content: Buffer.from(a.content, 'base64'), contentType: a.contentType || 'application/zip' })) : [
        {
          filename: payload.filename,
          content: payload.markdown,
          contentType: 'text/markdown; charset=utf-8',
        },
      ],
    });
    return { provider: 'smtp', id: info.messageId || null };
  } catch (error) {
    const wrapped = new MailSendError();
    wrapped.providerCode = error.code || null;
    throw wrapped;
  } finally {
    transporter.close();
  }
}

async function sendKnowledgeCardEmail({
  to,
  card,
  cards,
  documents,
  format,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
}) {
  const config = readMailConfig(env);
  const payload = buildMailPayload({ to, card, cards, documents, format, config });
  if (config.provider === 'resend') {
    return sendWithResend({ payload, config, fetchImpl, timeoutMs });
  }
  if (config.provider === 'smtp') {
    return sendWithSmtp({ payload, config });
  }
  throw new MailNotConfiguredError();
}

module.exports = {
  MailNotConfiguredError,
  MailSendError,
  buildMailPayload,
  isValidEmail,
  mailStatus,
  normalizeEmail,
  readMailConfig,
  sendKnowledgeCardEmail,
};
