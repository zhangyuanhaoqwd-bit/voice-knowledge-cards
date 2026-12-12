'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const minutesLocal = require('../public/local-minutes.js');
const { generateMinutes } = require('../lib/minutes.js');
const { validateMinutes } = require('../lib/minutes-validator.js');
const { createStore } = require('../public/record-store.js');

const TRANSCRIPT = [
  '说话人1：今天主要聊登录并发的问题，灰度要不要延后。',
  '说话人1：我们的决定是先补监控，下周三之前再改串行刷新。',
  '说话人2：我负责这周把监控面板做出来，下周三之前上线。',
  '说话人2：token 刷新这块我来改，需要三天。',
].join('\n');

function memory() {
  const map = new Map();
  return { getItem: key => map.get(key) || null, setItem: (key, value) => map.set(key, value) };
}

test('local minutes keep topics, decisions and todos with speaker owners', () => {
  const minutes = minutesLocal.buildLocalMinutes({ transcript: TRANSCRIPT });
  assert.equal(minutes.engine, 'local');
  assert.ok(minutes.topics.length >= 1);
  assert.ok(minutes.topics[0].points.length >= 1);
  assert.ok(minutes.decisions.some(item => item.includes('先补监控')));
  const todo = minutes.todos.find(item => item.task.includes('监控面板'));
  assert.equal(todo.owner, '说话人2');
  assert.match(todo.due, /下周/);
  assert.equal(minutes.todos.some(item => item.task.includes('我们的决定')), false, '决议不应重复计为待办');
});

test('a named owner in one line becomes the todo owner and titles avoid time phrases', () => {
  const transcript = [
    '张三：今天讨论录制页改版，把生成卡片拆成生成纪要和生成卡片两个按钮。',
    '李四：卡片格式下拉放到生成卡片下面，只有生成卡片时才用。',
    '张三：决定这么做，李四负责本周改完，下周三之前上线。',
  ].join('\n');
  const minutes = minutesLocal.buildLocalMinutes({ transcript });
  assert.equal(minutes.title, '今天讨论录制页改版');
  assert.equal(minutes.todos.length, 1);
  assert.equal(minutes.todos[0].owner, '李四');
  assert.equal(minutes.todos[0].due, '下周三之前');
});

test('minutes markdown always appends the untouched transcript', () => {
  const minutes = minutesLocal.buildLocalMinutes({ transcript: TRANSCRIPT });
  const markdown = minutesLocal.buildMinutesMarkdown({
    minutes,
    transcript: TRANSCRIPT,
    engine: 'local',
    meta: {
      recordedAt: '2026-12-12T09:00:00.000Z',
      recordedAtLabel: '2026-12-12 17:00',
      timeZone: 'Asia/Shanghai',
      durationSeconds: 1200,
      durationLabel: '20:00',
      speakers: ['说话人1', '说话人2'],
    },
  });
  assert.match(markdown, /^---\ntitle: /);
  assert.match(markdown, /type: meeting-minutes/);
  assert.match(markdown, /## 分议题要点/);
  assert.match(markdown, /## 完整转写（原文，未删减）/);
  assert.ok(markdown.includes(TRANSCRIPT), '完整原文必须逐字出现在附录');
  assert.match(markdown, /完整转写字数：\d+/, '应给出完整转写字数');
});

test('generator falls back to local extraction when no model is configured', async () => {
  const result = await generateMinutes({ transcript: TRANSCRIPT, env: { AI_API_KEY: '' } });
  assert.equal(result.engine, 'local');
  assert.equal(result.aiConfigured, false);
  assert.ok(result.minutes && result.minutes.title);
});

test('minutes validation requires at least one topic with points', () => {
  const rejected = validateMinutes({ title: '空纪要', topics: [] });
  assert.equal(rejected.ok, false);
  const accepted = validateMinutes({
    title: '登录并发与灰度',
    overview: '先补监控再推灰度。',
    topics: [{ heading: '登录并发', points: ['先补监控，再观察三天'] }],
    decisions: ['灰度延后一周'],
    todos: [{ owner: '说话人2', task: '做监控面板', due: '下周三' }],
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.minutes.todos[0].owner, '说话人2');
});

test('minutes storage keeps five records with their transcripts', () => {
  const storage = memory();
  const store = createStore(storage, 'minutes');
  store.load();
  for (let i = 1; i <= 5; i += 1) {
    assert.equal(store.put({
      id: String(i),
      title: `纪要 ${i}`,
      markdown: `# 纪要 ${i}`,
      transcript: TRANSCRIPT,
      minutes: { title: `纪要 ${i}`, topics: [], decisions: [], todos: [] },
    }), true);
  }
  assert.equal(store.put({ id: '6', title: '纪要 6', markdown: '# 6', transcript: 'x' }), false);
  const reopened = createStore(storage, 'minutes');
  reopened.load();
  assert.equal(reopened.list().length, 5);
  assert.equal(reopened.list()[0].transcript, TRANSCRIPT);
});

test('worker exposes a minutes endpoint that degrades to local extraction', async () => {
  const worker = (await import('../worker/src/index.js')).default;
  const response = await worker.fetch(new Request('https://worker.example.test/api/minutes', {
    method: 'POST',
    headers: { Origin: 'https://zhangyuanhaoqwd-bit.github.io', 'Content-Type': 'application/json' },
    body: JSON.stringify({ transcript: TRANSCRIPT, recordedAt: '2026-12-12T09:00:00.000Z', timeZone: 'Asia/Shanghai' }),
  }), { ALLOWED_ORIGIN: 'https://zhangyuanhaoqwd-bit.github.io' });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, true);
  assert.equal(data.engine, 'local');
  assert.ok(data.minutes.topics.length >= 1);
});
