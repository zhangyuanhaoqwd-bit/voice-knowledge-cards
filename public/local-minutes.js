/* Meeting-minutes fallback used by the static GitHub Pages build and by the
   Node/Worker pipeline when the model is unavailable. It never calls the network.
   The complete transcript is always appended verbatim, so no content is lost. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VoiceMinutesLocal = api;
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';

  const MAX_TOPICS = 8;
  const MAX_POINTS_PER_TOPIC = 6;
  const MAX_DECISIONS = 8;
  const MAX_TODOS = 12;
  const BLOCK_CHARS = 700;
  const BLOCK_SENTENCES = 14;

  const FILLER_HEAD = /^(?:嗯+|呃+|额+|啊+|哦+|那个|这个|就是说|就是|然后呢|然后|好的|好|对|是的|所以呢|所以|其实|基本上|怎么说呢|我想说|我想讲)[，,、。.!！?？\s]*/;
  const DECISION_PATTERN = /(决定|确定|定了|就按|就这个|拍板|结论|通过|同意|一致认为|最终|那就这么|就这么)/;
  const TODO_PATTERN = /(待办|我负责|我来|我去|你负责|你去|[\u4e00-\u9fa5]{2,3}负责|需要.{0,8}(做|改|补|写|排|确认|联系|准备|整理|上线|处理)|安排|跟进|落实|排期)/;
  const TIME_HEAD = /^(下周|本周|这周|明天|后天|月底|本月|[0-9０-９]+\s*个?\s*(天|周))/;
  const NOISE = /(本文介绍|这段音频|这段录音|总结一下|以上就是|总的来说|总之|希望对你有帮助)/;
  const TOPIC_HINT = /(问题|方案|进度|计划|预算|上线|发布|需求|风险|指标|架构|接口|数据|客户|版本|排期|灰度|登录|性能|流程|成本|招人|设计|测试|故障|评审|复盘|目标|合同|价格|客服|运维|监控)/;
  const ACTION_HEAD = /^(我|你|他|她|我们|你们|他们).{0,4}(来|去|负责|需要|跟|排|改|做)/;
  const DUE_PATTERNS = [
    /(?:下周|本周|这周|周)[一二三四五六日天](?:之前|前)/,
    /月底(?:之前|前)?|下个月|本月|下周|本周|这周/,
    /[0-9０-９]+\s*个?\s*(?:天|工作日|周)内/,
    /明天|后天/,
  ];
  function findDue(text) {
    for (const pattern of DUE_PATTERNS) {
      const match = String(text || '').match(pattern);
      if (match) return match[0];
    }
    return '';
  }

  function normalizeTranscript(text) {
    return String(text == null ? '' : text)
      .replace(/\r\n?/g, '\n')
      .replace(/\u0000/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function stripFiller(text) {
    let value = String(text || '').trim();
    for (let i = 0; i < 3; i += 1) {
      const next = value.replace(FILLER_HEAD, '').trim();
      if (next === value) break;
      value = next;
    }
    return value;
  }

  function squeeze(text) {
    return String(text == null ? '' : text)
      .toLowerCase()
      .replace(/[\s\u3000]/g, '')
      .replace(/[，,。．.!！?？；;：:、"'“”‘’()（）\[\]【】<>《》~`\-—_/\\|*]/g, '');
  }

  function charCount(text) {
    return Array.from(String(text || '')).length;
  }

  // 转写里的「姓名：」前缀代表说话人切换，切句时保留归属
  function parseLines(transcript) {
    const lines = [];
    let speaker = '';
    for (const raw of normalizeTranscript(transcript).split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const match = line.match(/^([^：:\n]{1,12})[：:]\s*(.+)$/);
      if (match && !/[，。！？]/.test(match[1])) {
        speaker = match[1].trim();
        lines.push({ speaker, text: match[2].trim() });
      } else {
        lines.push({ speaker, text: line });
      }
    }
    return lines;
  }

  function toSentences(lines) {
    const sentences = [];
    for (const line of lines) {
      const parts = line.text.split(/(?<=[。！？!?；;])|\n/).map(part => part.trim()).filter(Boolean);
      for (const part of parts) sentences.push({ speaker: line.speaker, text: part });
    }
    return sentences;
  }

  function informative(text) {
    const clean = stripFiller(text).replace(/[。！？!?；;，,、]+$/, '');
    return charCount(clean) >= 8 && !NOISE.test(clean);
  }

  // 议题名取「像议题」的短语：带主题词、长度适中、不是「我来改…」这类行动句
  function shortPhrase(text) {
    const clean = stripFiller(text).replace(/[。！？!?；;]+$/, '').replace(/\s+/g, ' ').trim();
    if (charCount(clean) <= 18) return clean;
    const parts = clean.split(/[，,、；;]/).map(part => part.trim()).filter(part => charCount(part) >= 5);
    if (parts.length) {
      const hinted = parts.find(part => TOPIC_HINT.test(part));
      const pick = hinted || parts[0];
      return charCount(pick) > 18 ? pick.slice(0, 18) : pick;
    }
    return clean.slice(0, 18);
  }

  function headingOf(sentences) {
    let best = null;
    let bestScore = -Infinity;
    sentences.forEach((item, index) => {
      const phrase = shortPhrase(item.text);
      const size = charCount(phrase);
      if (size < 5) return;
      let score = 0;
      if (TOPIC_HINT.test(phrase)) score += 3;
      if (size >= 12 && size <= 18) score += 2;
      else if (size >= 6) score += 1;
      // 会议第一句通常是主题概括，略微优先
      if (index === 0) score += 1.5;
      if (ACTION_HEAD.test(phrase)) score -= 4;
      if (TODO_PATTERN.test(phrase)) score -= 5;
      if (DECISION_PATTERN.test(phrase)) score -= 2;
      if (TIME_HEAD.test(phrase)) score -= 8;
      if (/[？?]$/.test(item.text)) score -= 1;
      if (score > bestScore) { bestScore = score; best = phrase; }
    });
    return best || shortPhrase(sentences[0].text) || '讨论';
  }

  function chunkSentences(sentences) {
    const blocks = [];
    let current = [];
    let size = 0;
    for (const sentence of sentences) {
      current.push(sentence);
      size += charCount(sentence.text);
      if (size >= BLOCK_CHARS || current.length >= BLOCK_SENTENCES) {
        blocks.push(current);
        current = [];
        size = 0;
      }
    }
    if (current.length) blocks.push(current);
    return blocks;
  }

  function buildLocalMinutes(options = {}) {
    const transcript = normalizeTranscript(options.transcript);
    const sentences = toSentences(parseLines(transcript));
    const topics = [];
    if (sentences.length) {
      for (const block of chunkSentences(sentences)) {
        const seen = new Set();
        const points = [];
        for (const sentence of block) {
          if (!informative(sentence.text)) continue;
          const clean = stripFiller(sentence.text).replace(/\s+/g, ' ').trim();
          if (charCount(clean) > 120) continue;
          const key = squeeze(clean);
          if (seen.has(key)) continue;
          seen.add(key);
          points.push(clean);
          if (points.length >= MAX_POINTS_PER_TOPIC) break;
        }
        if (!points.length) continue;
        const heading = headingOf(block);
        if (topics.some(topic => squeeze(topic.heading) === squeeze(heading))) {
          const existing = topics.find(topic => squeeze(topic.heading) === squeeze(heading));
          existing.points = existing.points.concat(points).slice(0, MAX_POINTS_PER_TOPIC);
        } else {
          topics.push({ heading, points });
        }
        if (topics.length >= MAX_TOPICS) break;
      }
    }

    const decisions = [];
    const todos = [];
    for (const sentence of sentences) {
      const clean = stripFiller(sentence.text).replace(/\s+/g, ' ').trim().replace(/[。！？!?；;，,]+$/, '');
      if (!informative(clean) || charCount(clean) > 120) continue;
      if (DECISION_PATTERN.test(clean) && !decisions.some(item => squeeze(item) === squeeze(clean))) {
        if (decisions.length < MAX_DECISIONS) decisions.push(clean);
      }
      const isDecision = DECISION_PATTERN.test(clean);
      const hasAction = /(我负责|我来|我去|你负责|你去|[\u4e00-\u9fa5]{2,3}负责|待办|安排|跟进|落实)/.test(clean);
      if (TODO_PATTERN.test(clean) && !(isDecision && !hasAction) && !todos.some(item => squeeze(item.task) === squeeze(clean))) {
        if (todos.length < MAX_TODOS) {
          const named = clean.match(/([\u4e00-\u9fa5]{2,3})负责/);
          todos.push({ owner: named ? named[1] : (sentence.speaker || ''), task: clean, due: findDue(clean) });
        }
      }
    }

    const firstPoints = topics[0] ? topics[0].points : [];
    const clip = text => String(text || '').replace(/[。！？!?；;，,]+$/, '');
    const overview = (firstPoints.length
      ? firstPoints.slice(0, 2).map(clip).join('；')
      : (sentences.length ? clip(stripFiller(sentences[0].text)) : '')).slice(0, 160);
    const topicHeading = topics.find(topic => !ACTION_HEAD.test(topic.heading) && !TODO_PATTERN.test(topic.heading));
    const title = ((topicHeading && topicHeading.heading) || overview || '会议纪要').slice(0, 24);

    return {
      title: title || '会议纪要',
      overview,
      topics: topics.length ? topics : [{ heading: '会议内容', points: firstPoints.length ? firstPoints : [overview].filter(Boolean) }],
      decisions,
      todos,
      engine: 'local',
    };
  }

  function escapeCell(value) {
    return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  }

  function frontMatterValue(value) {
    return JSON.stringify(String(value == null ? '' : value)).replace(/\u2028|\u2029/g, '');
  }

  function buildMinutesMarkdown(input = {}) {
    const minutes = input.minutes || {};
    const transcript = normalizeTranscript(input.transcript);
    const meta = input.meta || {};
    const chars = charCount(transcript.replace(/\s/g, ''));
    const engine = input.engine || minutes.engine || 'local';
    const skillLabel = input.skill || (engine === 'ai' ? 'meeting-minutes@1' : 'local-extractive');
    const lines = [
      '---',
      `title: ${frontMatterValue(minutes.title || '会议纪要')}`,
      'type: meeting-minutes',
      'source: 音传文',
      `skill: ${frontMatterValue(skillLabel)}`,
      `engine: ${frontMatterValue(engine)}`,
      `recordedAt: ${frontMatterValue(meta.recordedAt || '')}`,
      `timeZone: ${frontMatterValue(meta.timeZone || 'UTC')}`,
      `durationSeconds: ${Number(meta.durationSeconds) || 0}`,
      `durationLabel: ${frontMatterValue(meta.durationLabel || '')}`,
      `transcriptChars: ${chars}`,
      `speakers: [${(meta.speakers || []).map(name => frontMatterValue(name)).join(', ')}]`,
      '---',
      '',
      `# 会议纪要：${minutes.title || '会议纪要'}`,
      '',
      `- 会议时间：${meta.recordedAtLabel || meta.recordedAt || '未记录'}`,
      `- 时区：${meta.timeZone || 'UTC'}`,
      `- 时长：${meta.durationLabel || '未计时'}`,
      `- 发言人：${(meta.speakers || []).filter(Boolean).join('、') || '未标注'}`,
      `- 完整转写字数：${chars.toLocaleString('zh-CN')}`,
      '',
    ];

    if (minutes.overview) {
      lines.push('## 一句话结论', '', minutes.overview, '');
    }

    if ((minutes.topics || []).length) {
      lines.push('## 分议题要点', '');
      minutes.topics.forEach((topic, index) => {
        lines.push(`### ${index + 1}. ${topic.heading}`, '');
        for (const point of topic.points || []) lines.push(`- ${point}`);
        lines.push('');
      });
    }

    if ((minutes.decisions || []).length) {
      lines.push('## 决议', '');
      for (const item of minutes.decisions) lines.push(`- ${item}`);
      lines.push('');
    }

    if ((minutes.todos || []).length) {
      lines.push('## 待办', '', '| 负责人 | 事项 | 期限 |', '| --- | --- | --- |');
      for (const todo of minutes.todos) {
        lines.push(`| ${escapeCell(todo.owner) || '待定'} | ${escapeCell(todo.task)} | ${escapeCell(todo.due) || '待定'} |`);
      }
      lines.push('');
    }

    lines.push(
      '## 完整转写（原文，未删减）',
      '',
      `> 以下为识别原文，共 ${chars.toLocaleString('zh-CN')} 字，未做删减或改写；上面的提炼若有遗漏，以此为准。`,
      '',
      transcript,
      '',
    );

    return lines.join('\n');
  }

  function buildMinutesFilename(minutes, date) {
    const base = String((minutes && minutes.title) || 'meeting-minutes')
      .replace(/[\\/:*?"<>|\s]+/g, '-')
      .slice(0, 40);
    const stamp = new Date(date && !Number.isNaN(new Date(date).getTime()) ? date : Date.now());
    const day = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}`;
    return `minutes-${base}-${day}.md`;
  }

  return {
    normalizeTranscript,
    parseLines,
    toSentences,
    buildLocalMinutes,
    buildMinutesMarkdown,
    buildMinutesFilename,
    MAX_TOPICS,
  };
});
