'use strict';

const { BANNED_PHRASES, containsBanned } = require('./card-validator');

const MAX_TOPICS = 8;
const MAX_POINTS_PER_TOPIC = 6;
const MAX_DECISIONS = 10;
const MAX_TODOS = 15;

function squeeze(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .replace(/[\s\u3000]/g, '')
    .replace(/[，,。．.!！?？；;：:、"'“”‘’()（）\[\]【】<>《》~`\-—_/\\|*]/g, '');
}

function cleanLine(value, max) {
  const text = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .replace(/^[-*·•\d.、)）\s]+/, '')
    .trim();
  return text.length > max ? text.slice(0, max) : text;
}

function uniqueBy(items, keyOf) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = squeeze(keyOf(item));
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function normalizeTopics(raw) {
  if (!Array.isArray(raw)) return [];
  const topics = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const heading = cleanLine(entry.heading || entry.title || entry.topic, 40);
    const rawPoints = Array.isArray(entry.points) ? entry.points : Array.isArray(entry.bullets) ? entry.bullets : [];
    const points = rawPoints
      .map(point => (typeof point === 'string' ? point : point && (point.text || point.point)))
      .map(point => cleanLine(point, 200))
      .filter(point => point.length >= 4 && !containsBanned(point));
    if (!heading && !points.length) continue;
    topics.push({ heading: heading || points[0].slice(0, 16), points: uniqueBy(points, item => item).slice(0, MAX_POINTS_PER_TOPIC) });
    if (topics.length >= MAX_TOPICS) break;
  }
  return uniqueBy(topics, topic => topic.heading).filter(topic => topic.points.length);
}

function normalizeList(raw, max) {
  if (!Array.isArray(raw)) return [];
  const items = raw
    .map(item => (typeof item === 'string' ? item : item && (item.text || item.decision || item.content)))
    .map(item => cleanLine(item, 200))
    .filter(item => item.length >= 2 && !containsBanned(item));
  return uniqueBy(items, item => item).slice(0, max);
}

function normalizeTodos(raw) {
  if (!Array.isArray(raw)) return [];
  const todos = [];
  for (const entry of raw) {
    if (!entry) continue;
    const source = typeof entry === 'string' ? { task: entry } : entry;
    const task = cleanLine(source.task || source.text || source.todo || source.content, 200);
    if (task.length < 2 || containsBanned(task)) continue;
    todos.push({
      owner: cleanLine(source.owner || source.who || '', 24),
      task,
      due: cleanLine(source.due || source.deadline || source.when || '', 40),
    });
  }
  return uniqueBy(todos, todo => todo.task).slice(0, MAX_TODOS);
}

function validateMinutes(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, minutes: null, errors: ['返回内容不是 JSON 对象'] };
  }
  const errors = [];
  const topics = normalizeTopics(raw.topics);
  if (!topics.length) errors.push('topics 至少要有 1 个议题，且每个议题带要点');

  const overview = cleanLine(raw.overview || raw.summary || '', 400);
  if (overview && containsBanned(overview)) errors.push('overview 含元话语');

  const titleSource = cleanLine(raw.title || '', 60);
  const title = titleSource && !containsBanned(titleSource)
    ? titleSource.slice(0, 40)
    : (overview ? overview.slice(0, 24) : (topics[0] ? topics[0].heading : ''));
  if (!title) errors.push('缺少 title');

  const decisions = normalizeList(raw.decisions, MAX_DECISIONS);
  const todos = normalizeTodos(raw.todos);

  return {
    ok: errors.length === 0,
    minutes: errors.length === 0 ? { title, overview, topics, decisions, todos } : null,
    errors,
  };
}

function buildMinutesRetryHint(errors) {
  const list = errors.slice(0, 4).map(error => `- ${error}`).join('\n');
  return [
    '上一次输出未通过校验，请重写。问题：',
    list,
    '请严格按 meeting-minutes@1 返回 JSON：topics 2–8 个、每个 2–6 条要点，要点 12–80 字，不带元话语，owner 只能填转写里出现过的人。',
  ].join('\n');
}

module.exports = {
  BANNED_PHRASES,
  MAX_TOPICS,
  MAX_POINTS_PER_TOPIC,
  MAX_DECISIONS,
  MAX_TODOS,
  validateMinutes,
  buildMinutesRetryHint,
  normalizeTopics,
  normalizeTodos,
  cleanLine,
};
