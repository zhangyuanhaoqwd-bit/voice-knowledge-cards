'use strict';

const { readAiConfig, callChat } = require('./ai');
const skill = require('../skills/meeting-minutes/index.cjs');
const { validateMinutes, buildMinutesRetryHint } = require('./minutes-validator');
const local = require('../public/local-minutes.js');

const MAX_MINUTES_INPUT = 200000;
const CONDENSE_TARGET = 12000;

// 长会议先把本地抽取的候选点压成一段材料，再交给模型归纳，避免几十次串行调用。
function condenseCandidates(candidates, limit = CONDENSE_TARGET) {
  const lines = [];
  if (candidates.overview) lines.push(`会议概况：${candidates.overview}`);
  for (const topic of candidates.topics || []) {
    lines.push(`议题：${topic.heading}`);
    for (const point of topic.points || []) lines.push(`· ${point}`);
  }
  if ((candidates.decisions || []).length) {
    lines.push('已识别的决议候选：');
    for (const item of candidates.decisions) lines.push(`· ${item}`);
  }
  if ((candidates.todos || []).length) {
    lines.push('已识别的待办候选：');
    for (const todo of candidates.todos) lines.push(`· ${todo.owner ? `${todo.owner}：` : ''}${todo.task}${todo.due ? `（${todo.due}）` : ''}`);
  }
  const text = lines.join('\n');
  return text.length > limit ? text.slice(0, limit) : text;
}

function checkMinutes(parsed) {
  const result = validateMinutes(parsed);
  return { ok: result.ok, minutes: result.minutes, errors: result.errors };
}

async function askModel({ system, user, config, fetchImpl, timeoutMs, check }) {
  const first = check(await callChat({ system, user, config, fetchImpl, timeoutMs, maxTokens: 2600 }));
  if (first.ok) return first.minutes;
  const hint = buildMinutesRetryHint(first.errors || []);
  const second = check(await callChat({ system, user: `${user}\n\n${hint}`, config, fetchImpl, timeoutMs, maxTokens: 2600 }));
  return second.ok ? second.minutes : null;
}

async function summarizeMinutes({ transcript, meta, config, fetchImpl, timeoutMs, condensed }) {
  const material = condensed || transcript;
  return askModel({
    system: condensed ? `${skill.SYSTEM_PROMPT}\n\n注意：下面的材料是从长会议里抽取的候选要点，可能不完整，请按材料归纳，不要补充材料里没有的内容。` : skill.SYSTEM_PROMPT,
    user: skill.userPrompt({ transcript: material, ...meta }),
    config,
    fetchImpl,
    timeoutMs,
    check: checkMinutes,
  });
}

/**
 * 生成会议纪要结构。模型不可用时退回本地规则抽取，两条路径都不会丢原文，
 * 完整转写由调用方作为附录原样拼接。
 */
async function generateMinutes({
  transcript,
  recordedAt,
  timeZone,
  durationSeconds = 0,
  speakers = [],
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 45000,
  recordedAtLabel = '',
  durationLabel = '',
}) {
  const clean = local.normalizeTranscript(transcript).slice(0, MAX_MINUTES_INPUT);
  if (!clean.trim()) {
    return { minutes: null, engine: 'local', model: null, aiConfigured: false, errors: ['转写内容为空'] };
  }
  const fallback = local.buildLocalMinutes({ transcript: clean, speakers });
  const config = readAiConfig(env);
  if (!config.configured) {
    return { minutes: fallback, engine: 'local', model: null, aiConfigured: false, skill: null };
  }

  const meta = {
    recordedAtLabel: recordedAtLabel || String(recordedAt || ''),
    timeZone: timeZone || 'UTC',
    durationSeconds,
    speakers,
  };
  const longMeeting = clean.length > config.maxInputChars;
  const condensed = longMeeting ? condenseCandidates(fallback) : null;

  try {
    const aiMinutes = await summarizeMinutes({ transcript: clean, meta, config, fetchImpl, timeoutMs, condensed });
    if (aiMinutes) {
      return {
        minutes: { ...aiMinutes, engine: 'ai', condensed: longMeeting },
        engine: 'ai',
        model: config.model,
        aiConfigured: true,
        skill: skill.LABEL,
      };
    }
  } catch {
    // 网络/解析失败都退回本地抽取
  }
  return { minutes: fallback, engine: 'local', model: null, aiConfigured: true, skill: null };
}

function buildMinutesDocument({ minutes, transcript, meta, engine = 'local' }) {
  const markdown = local.buildMinutesMarkdown({ minutes, transcript, meta, engine });
  return {
    markdown,
    filename: local.buildMinutesFilename(minutes, meta && meta.recordedAt),
    title: (minutes && minutes.title) || '会议纪要',
  };
}

module.exports = {
  generateMinutes,
  buildMinutesDocument,
  condenseCandidates,
  MAX_MINUTES_INPUT,
};
