'use strict';

const {
  MAX_TRANSCRIPT_CHARS,
  buildLocalCard,
  formatRecordedAt,
  normalizeTimeZone,
  normalizeTranscript,
} = require('./card');
const skill = require('../skills/knowledge-card/index.cjs');
const { validateFormatCard, validatePoints, buildRetryHint } = require('./card-validator');

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';
const DEFAULT_MAX_INPUT_CHARS = 24000;
const DEFAULT_CHUNK_CHARS = 2400;
const DEFAULT_OVERLAP_CHARS = 200;
const MAX_CHUNKS = 12;

function readAiConfig(env = process.env) {
  const apiKey = String(env.AI_API_KEY || '').trim();
  const baseUrl = String(env.AI_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  const model = String(env.AI_MODEL || DEFAULT_MODEL).trim();
  const maxInputChars = Math.min(
    MAX_TRANSCRIPT_CHARS,
    Math.max(2000, Number.parseInt(env.AI_MAX_INPUT_CHARS, 10) || DEFAULT_MAX_INPUT_CHARS),
  );
  const chunkChars = Math.min(
    maxInputChars,
    Math.max(800, Number.parseInt(env.AI_CHUNK_CHARS, 10) || DEFAULT_CHUNK_CHARS),
  );
  return { apiKey, baseUrl, model, maxInputChars, chunkChars, configured: Boolean(apiKey && baseUrl && model) };
}

function chatCompletionsUrl(baseUrl) {
  if (/\/chat\/completions\/?$/.test(baseUrl)) return baseUrl.replace(/\/+$/, '');
  return `${baseUrl}/chat/completions`;
}

function stripCodeFence(text) {
  let value = String(text || '').trim();
  if (value.startsWith('```')) {
    value = value.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  }
  return value.trim();
}

function parseJsonObject(text) {
  const cleaned = stripCodeFence(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(cleaned.slice(first, last + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function chunkTranscript(text, size = DEFAULT_CHUNK_CHARS, overlap = DEFAULT_OVERLAP_CHARS) {
  const clean = String(text || '');
  if (clean.length <= size) return [clean];
  const chunks = [];
  let start = 0;
  while (start < clean.length && chunks.length < MAX_CHUNKS) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(Math.max(end - 120, start), end);
      const boundary = Math.max(window.lastIndexOf('。'), window.lastIndexOf('！'), window.lastIndexOf('？'), window.lastIndexOf('\n'));
      if (boundary > 0) end = Math.max(end - 120, start) + boundary + 1;
    }
    chunks.push(clean.slice(start, end));
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

async function callChat({ system, user, config, fetchImpl, timeoutMs, maxTokens = 1200 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(chatCompletionsUrl(config.baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const content = payload && payload.choices && payload.choices[0] && payload.choices[0].message && payload.choices[0].message.content;
    return typeof content === 'string' ? parseJsonObject(content) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function callWithRetry({ system, user, check, config, fetchImpl, timeoutMs, maxTokens }) {
  const first = check(await callChat({ system, user, config, fetchImpl, timeoutMs, maxTokens }));
  if (first.ok) return first;
  const hint = buildRetryHint(first.errors || []);
  const second = check(await callChat({ system, user: `${user}\n\n${hint}`, config, fetchImpl, timeoutMs, maxTokens }));
  return second.ok ? second : null;
}

/**
 * 短文本单次生成；长文本先分段抽取候选要点，再合并归纳。
 * 任一环节失败返回 null，由调用方降级到本地抽取。
 */
async function summarizeWithAi({
  transcript,
  recordedAt,
  timeZone,
  durationSeconds = 0,
  mode = 'recording',
  format = 'markdown',
  speakers = [],
  config,
  fetchImpl = globalThis.fetch,
  timeoutMs = 45000,
}) {
  if (!config || !config.configured) return null;
  const spec = skill.formatSpec(format);
  const clean = normalizeTranscript(transcript).slice(0, config.maxInputChars);
  if (!clean) return null;
  const zone = normalizeTimeZone(timeZone);
  const safeRecordedAt = Number.isNaN(new Date(recordedAt).getTime())
    ? new Date().toISOString()
    : recordedAt;
  const meta = {
    recordedAtLabel: formatRecordedAt(safeRecordedAt, zone),
    timeZone: zone,
    durationSeconds,
    mode,
    speakers,
  };
  const chunks = chunkTranscript(clean, config.chunkChars);
  const checkCard = (parsed) => {
    const result = validateFormatCard(parsed, clean, format, { id: skill.ID, version: skill.VERSION });
    return { ok: result.ok, card: result.card, errors: result.errors };
  };

  const salvage = async () => {
    const checked = await callWithRetry({
      system: skill.CHUNK_SYSTEM_PROMPT,
      user: skill.chunkPrompt({ transcript: clean, index: 1, total: 1 }),
      check: (parsed) => {
        const outcome = validatePoints(parsed && parsed.points, clean, { min: 1, max: 6 });
        return { ok: outcome.ok, card: outcome.points, errors: outcome.errors };
      },
      config,
      fetchImpl,
      timeoutMs,
      maxTokens: 900,
    });
    if (!checked || !Array.isArray(checked.card) || checked.card.length < 1) return null;
    return {
      title: checked.card[0].text.slice(0, 28),
      summaryPoints: checked.card.map(point => point.text),
      quotes: checked.card.map(point => point.evidence),
      tags: [],
      skill: skill.LABEL,
      partial: true,
    };
  };

  if (chunks.length <= 1) {
    const result = await callWithRetry({
      system: spec.systemPrompt || spec.buildSystemPrompt(),
      user: skill.userPrompt({ transcript: clean, ...meta }),
      check: checkCard,
      config,
      fetchImpl,
      timeoutMs,
    });
    return result ? result.card : salvage();
  }

  const candidates = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const checked = await callWithRetry({
      system: skill.CHUNK_SYSTEM_PROMPT,
      user: skill.chunkPrompt({ transcript: chunks[index], index: index + 1, total: chunks.length }),
      check: (parsed) => {
        const outcome = validatePoints(parsed && parsed.points, clean, { min: 1, max: 6 });
        return { ok: outcome.ok, card: outcome.points, errors: outcome.errors };
      },
      config,
      fetchImpl,
      timeoutMs,
      maxTokens: 900,
    });
    if (checked && Array.isArray(checked.card)) candidates.push(...checked.card);
    if (candidates.length >= 18) break;
  }
  if (candidates.length < 2) return salvage();

  const merged = await callWithRetry({
    system: `${spec.systemPrompt || spec.buildSystemPrompt()}\n\n${skill.MERGE_SYSTEM_PROMPT}`,
    user: skill.mergePrompt({ points: candidates.slice(0, 18), ...meta }),
    check: checkCard,
    config,
    fetchImpl,
    timeoutMs,
  });
  if (merged) return merged.card;
  return {
    title: candidates[0].text.slice(0, 28),
    summaryPoints: candidates.slice(0, 6).map(point => point.text),
    quotes: candidates.slice(0, 6).map(point => point.evidence),
    tags: [],
    skill: skill.LABEL,
    partial: true,
  };
}

async function generateCard({
  transcript,
  recordedAt,
  timeZone,
  durationSeconds = 0,
  mode = 'recording',
  format = 'markdown',
  speakers = [],
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 45000,
}) {
  const cleanTranscript = normalizeTranscript(transcript);
  const config = readAiConfig(env);
  const safeRecordedAt = Number.isNaN(new Date(recordedAt).getTime()) ? new Date().toISOString() : recordedAt;
  const base = buildLocalCard({ transcript: cleanTranscript, recordedAt: safeRecordedAt, timeZone, durationSeconds, mode });

  if (config.configured) {
    let aiCard = null;
    try {
      aiCard = await summarizeWithAi({
        transcript: cleanTranscript,
        recordedAt: safeRecordedAt,
        timeZone,
        durationSeconds,
        mode,
        format,
        speakers,
        config,
        fetchImpl,
        timeoutMs,
      });
    } catch {
      aiCard = null;
    }
    if (aiCard) {
      return {
        card: {
          ...base,
          title: aiCard.title,
          format: aiCard.format || format,
          cards: aiCard.cards,
          notes: aiCard.notes,
          summaryPoints: aiCard.summaryPoints,
          tags: aiCard.tags.length ? aiCard.tags : base.tags,
          quotes: aiCard.quotes,
          skill: aiCard.skill,
          partial: Boolean(aiCard.partial),
          engine: 'ai',
        },
        engine: 'ai',
        model: config.model,
        aiConfigured: true,
        skill: skill.LABEL,
      };
    }
  }

  return { card: base, engine: 'local', model: null, aiConfigured: config.configured, skill: null };
}

function buildPrompt({ transcript, recordedAtLabel, timeZone, durationSeconds, mode }) {
  return {
    system: skill.SYSTEM_PROMPT,
    user: skill.userPrompt({ transcript, recordedAtLabel, timeZone, durationSeconds, mode }),
  };
}

function buildAiCard({ parsed, transcript, recordedAt, timeZone, durationSeconds, mode }) {
  const clean = normalizeTranscript(transcript);
  const result = validateCard(parsed, clean, { id: skill.ID, version: skill.VERSION });
  if (!result.ok) return null;
  const base = buildLocalCard({ transcript: clean, recordedAt, timeZone, durationSeconds, mode });
  return {
    ...base,
    title: result.card.title,
    summaryPoints: result.card.summaryPoints,
    tags: result.card.tags.length ? result.card.tags : base.tags,
    quotes: result.card.quotes,
    skill: result.card.skill,
    engine: 'ai',
  };
}

function getAiStatus(env = process.env) {
  const config = readAiConfig(env);
  return { configured: config.configured, model: config.configured ? config.model : null, skill: skill.LABEL };
}

module.exports = {
  buildAiCard,
  callChat,
  chatCompletionsUrl,
  chunkTranscript,
  buildPrompt,
  buildRetryHint,
  generateCard,
  getAiStatus,
  parseJsonObject,
  readAiConfig,
  stripCodeFence,
  summarizeWithAi,
  chunkTranscript,
  skill,
};
