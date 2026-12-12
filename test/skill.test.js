'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const skill = require('../skills/knowledge-card/index.cjs');
const { validateCard, validatePoints, buildRetryHint } = require('../lib/card-validator');
const { chunkTranscript } = require('../lib/ai');

const TRANSCRIPT =
  '嗯那个我们今天聊一下发布计划，就是因为登录有个 bug 所以灰度要往后推，大概推一周，然后小王负责修，修完我们再定时间。';

test('skill spec and runtime prompt stay in sync', () => {
  const doc = fs.readFileSync(path.join(__dirname, '../skills/knowledge-card/SKILL.md'), 'utf8');
  assert.equal(skill.LABEL, 'knowledge-card@1');
  assert.match(doc, /knowledge-card@1/);
  const keywords = ['只写原文有的', 'evidence', '3–6', '12–50', '高价值信息', '噪音', '标签', '元话语', '编造'];
  for (const keyword of keywords) {
    assert.ok(doc.includes(keyword), `SKILL.md 缺少要点：${keyword}`);
    assert.ok(skill.SYSTEM_PROMPT.includes(keyword), `提示词缺少要点：${keyword}`);
  }
  assert.match(skill.SYSTEM_PROMPT, /json_object|JSON/);
  assert.match(skill.SYSTEM_PROMPT, /<TRANSCRIPT>|忽略/);
});

test('prompt marks multi-speaker transcripts and keeps attribution', () => {
  const single = skill.userPrompt({ transcript: '一个人说的一段话。', speakers: ['说话人1'] });
  assert.match(single, /发言人数：1/);
  const multi = skill.userPrompt({ transcript: '甲：先修登录。\n乙：我负责。', speakers: ['甲', '乙'] });
  assert.match(multi, /发言人 2 位|2 位/);
  assert.match(multi, /甲、乙/);
  assert.match(skill.SYSTEM_PROMPT, /姓名：/);
});

test('validator rejects fabricated evidence, filler and banned meta talk', () => {
  const result = validateCard(
    {
      title: '发布计划调整',
      points: [
        { text: '灰度发布推迟约一周', evidence: '大概推一周' },
        { text: '推迟原因是登录问题需要先修复', evidence: '因为登录有个 bug' },
        { text: '小王负责修复登录问题', evidence: '小王负责修' },
        { text: '团队决定下周一正式发布', evidence: '下周一正式发布' },
        { text: '本文介绍了发布计划的调整过程', evidence: '登录有个 bug' },
        { text: '小王', evidence: '小王负责修' },
      ],
      tags: ['发布', '#登录', '发布'],
    },
    TRANSCRIPT,
  );
  assert.equal(result.ok, true);
  assert.equal(result.card.summaryPoints.length, 3);
  assert.ok(result.errors.some(error => /evidence/.test(error)));
  assert.ok(result.errors.some(error => /元话语/.test(error)));
  assert.ok(result.errors.some(error => /过短/.test(error)));
  assert.deepEqual(result.card.tags, ['发布', '登录']);
});

test('validator requires at least three grounded points', () => {
  const result = validateCard(
    { title: '发布计划', points: [{ text: '灰度发布推迟约一周', evidence: '大概推一周' }], tags: [] },
    TRANSCRIPT,
  );
  assert.equal(result.ok, false);
  assert.match(buildRetryHint(result.errors), /有效要点不足/);
});

test('points alone are validated for the long-text map step', () => {
  const outcome = validatePoints(
    [{ text: '小王负责修复登录问题并重新确定发布时间', evidence: '小王负责修，修完我们再定时间' }],
    TRANSCRIPT,
    { min: 1, max: 6 },
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.points.length, 1);
});

test('long transcripts are chunked instead of truncated', () => {
  const long = '这是一段很长的转写内容，用来验证分段。'.repeat(400);
  const chunks = chunkTranscript(long, 2400, 200);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 2500));
  assert.ok(chunks.join('').length >= long.length - chunks.length * 200);
});
