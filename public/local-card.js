/* Browser-only fallback used by the static GitHub Pages build.
   Mirrors the extractive card logic in lib/card.js so the app remains usable
   without a Node backend. It never calls the network. */
(function (global) {
  'use strict';

  var MAX_TRANSCRIPT_CHARS = 30000;
  var MAX_TITLE_CHARS = 80;
  var MAX_POINTS = 6;
  var MAX_TAGS = 8;

  var FILLER_PATTERN =
    /^(?:嗯+|呃+|额+|啊+|那个|就是说|然后呢|然后|好的|好|okay|ok|今天|我想说|我想讲|大家好啊|大家好)[，,、。.!！?？\s]*/i;

  var STOP_WORDS = new Set([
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
    'were', 'been', 'being', 'its', "it's", 'not', 'but', 'can', 'our', 'out',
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
    var title = clampText(raw, MAX_TITLE_CHARS)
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

function normalizePoints(rawPoints, limit) {
    if (!Array.isArray(rawPoints)) return [];
    var seen = new Set();
    var points = [];
    for (var i = 0; i < rawPoints.length; i += 1) {
      var item = rawPoints[i];
      if (typeof item !== 'string') continue;
      var cleaned = trimPoint(
        item
          .replace(/^[-*•\d.、\s]+/, '')
          .replace(/^#+\s*/, ''),
        80,
      );
      if (!cleaned || cleaned.length < 2) continue;
      var key = pointKey(cleaned);
      if (!key) continue;
      var duplicated = false;
      for (var existing of seen) {
        if (existing === key || existing.slice(0, 10) === key.slice(0, 10)) { duplicated = true; break; }
      }
      if (duplicated) continue;
      seen.add(key);
      points.push(cleaned);
      if (points.length >= limit) break;
    }
    return points;
  }

  function normalizeTags(rawTags, limit) {
    if (!Array.isArray(rawTags)) return [];
    var seen = new Set();
    var tags = [];
    for (var i = 0; i < rawTags.length; i += 1) {
      var item = rawTags[i];
      if (typeof item !== 'string') continue;
      var tag = clampText(item.replace(/^#+/, ''), 20).replace(/[，,。；;]+$/g, '');
      if (!tag) continue;
      var key = tag.toLowerCase();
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

  function normalizeRecordedAt(raw, fallback) {
    var base = fallback || new Date();
    var date = raw ? new Date(raw) : base;
    if (Number.isNaN(date.getTime())) return base.toISOString();
    var now = Date.now();
    if (date.getTime() > now + 10 * 60 * 1000) return base.toISOString();
    if (date.getTime() < Date.UTC(2000, 0, 1)) return base.toISOString();
    return date.toISOString();
  }

  function formatRecordedAt(isoString, timeZone) {
    var date = new Date(isoString);
    var zone = normalizeTimeZone(timeZone);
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
    var matches = transcript.match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [];
    return matches
      .map(function (sentence) {
        return sentence.replace(/\s+/g, ' ').trim();
      })
      .filter(function (sentence) {
        return sentence.replace(/[^\p{L}\p{N}]/gu, '').length >= 4;
      });
  }

  function tokenize(text) {
    var tokens = [];
    var cleaned = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
    var chunks = cleaned.split(/\s+/);
    for (var c = 0; c < chunks.length; c += 1) {
      var chunk = chunks[c];
      if (!chunk) continue;
      if (/^[a-z0-9]{3,}$/i.test(chunk)) {
        if (!STOP_WORDS.has(chunk)) tokens.push(chunk);
        continue;
      }
      var cjk = chunk.replace(/[^\p{Script=Han}]/gu, '');
      for (var i = 0; i < cjk.length - 1; i += 1) {
        var bigram = cjk.slice(i, i + 2);
        if (!STOP_WORDS.has(bigram)) tokens.push(bigram);
      }
      for (var j = 0; j < cjk.length - 2; j += 1) {
        var trigram = cjk.slice(j, j + 3);
        if (!STOP_WORDS.has(trigram)) tokens.push(trigram);
      }
    }
    return tokens;
  }

  function frequencyMap(tokens) {
    var map = new Map();
    for (var i = 0; i < tokens.length; i += 1) {
      map.set(tokens[i], (map.get(tokens[i]) || 0) + 1);
    }
    return map;
  }

  function topKeywords(tokens, count) {
    var frequencies = frequencyMap(tokens);
    var entries = [];
    frequencies.forEach(function (frequency, token) {
      if (token.length >= 2 && frequency >= 2) entries.push([token, frequency]);
    });
    entries.sort(function (a, b) {
      return b[1] - a[1] || b[0].length - a[0].length;
    });
    return entries.slice(0, count).map(function (entry) {
      return entry[0];
    });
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

  function buildCard(input) {
    var cleanTranscript = normalizeTranscript(input.transcript);
    var recordedAt = normalizeRecordedAt(input.recordedAt);
    var timeZone = normalizeTimeZone(input.timeZone);
    var durationSeconds = Math.max(0, Math.round(Number(input.durationSeconds) || 0));
    var mode = input.mode === 'manual' ? 'manual' : 'recording';
    var sentences = splitSentences(cleanTranscript);
    var tokens = tokenize(cleanTranscript);
    var frequencies = frequencyMap(tokens);
    var fallbackTitle = '录音知识卡片 · ' + formatRecordedAt(recordedAt, timeZone);
    var title = '';

    if (sentences[0]) {
      var titleSource = trimPoint(sentences[0].replace(FILLER_PATTERN, ''), 28);
      var strippedTitle = titleSource.replace(TITLE_PREFIX, '').replace(/这块|那一块|这一块/g, '');
      title = strippedTitle.length >= 6 ? strippedTitle : titleSource;
    }
    title = normalizeTitle(title, fallbackTitle);

    var scored = sentences.map(function (sentence, index) {
      var sentenceTokens = tokenize(sentence);
      var unique = new Set(sentenceTokens);
      var score = 0;
      unique.forEach(function (token) {
        score += (frequencies.get(token) || 0) * (token.length >= 3 ? 1.3 : 1);
      });
      score /= Math.sqrt(Math.max(sentenceTokens.length, 1));
      score += Math.min(sentence.length, 90) / 180;
      if (index === 0) score += 0.8;
      return { sentence: sentence, index: index, score: score };
    });

    var picked = scored
      .slice()
      .sort(function (a, b) {
        return b.score - a.score;
      })
      .slice(0, Math.min(5, Math.max(3, Math.ceil(sentences.length * 0.35))))
      .sort(function (a, b) {
        return a.index - b.index;
      })
      .map(function (item) {
        return trimPoint(item.sentence.replace(FILLER_PATTERN, ''), 80);
      });

    var points = normalizePoints(picked, 5);
    if (!points.length) {
      points.push(clampText(cleanTranscript, 120) || '本次录音没有可提取的要点。');
    }
    return {
      title: title,
      summaryPoints: points.slice(0, MAX_POINTS),
      transcript: cleanTranscript.slice(0, MAX_TRANSCRIPT_CHARS),
      recordedAt: recordedAt,
      recordedAtLabel: formatRecordedAt(recordedAt, timeZone),
      timeZone: timeZone,
      durationSeconds: durationSeconds,
      tags: normalizeTags(refineTags(topKeywords(tokens, 8)), 5),
      mode: mode,
      engine: 'local',
    };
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

  function markdownSafeText(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function buildMarkdown(card) {
    var tags = normalizeTags(card.tags);
    var points = normalizePoints(card.summaryPoints, MAX_POINTS);
    var label = card.recordedAtLabel || formatRecordedAt(card.recordedAt, card.timeZone);
    var minutes = Math.floor(card.durationSeconds / 60);
    var seconds = Math.round(card.durationSeconds % 60);
    var durationText = (minutes > 0 ? minutes + ' 分 ' : '') + seconds + ' 秒';
    var lines = [
      '---',
      'title: ' + JSON.stringify(String(card.title)),
      'created: ' + JSON.stringify(new Date().toISOString()),
      'recorded_at: ' + JSON.stringify(String(card.recordedAt)),
      'recorded_at_local: ' +
        JSON.stringify(label + '（' + (card.timeZone || 'UTC') + '）'),
      'duration_seconds: ' + (Number(card.durationSeconds) || 0),
      'source: "录音转知识卡片工具"',
      'tags: ' + JSON.stringify(tags),
      '---',
      '',
      '# ' + escapeMarkdownInline(card.title),
      '',
      '> 录制时间：' +
        markdownSafeText(label) +
        '（' +
        markdownSafeText(card.timeZone || 'UTC') +
        '） · 时长：' +
        durationText,
      '',
      '## 摘要要点',
      '',
    ];
    if (points.length) {
      points.forEach(function (point) {
        lines.push('- ' + escapeMarkdownInline(point));
      });
    } else {
      lines.push('- 暂无摘要。');
    }
    lines.push(
      '',
      '## 原始转录',
      '',
      markdownSafeText(card.transcript) || '_无转写内容_',
      '',
      '---',
      '',
      '*由「录音转知识卡片工具」自动生成。原始转录未经改写，音频未由本应用保存。*',
      '',
    );
    return lines.join('\n');
  }

  function buildFilename(card) {
    var date = new Date(card.recordedAt || Date.now());
    var safeDate = Number.isNaN(date.getTime())
      ? new Date().toISOString().slice(0, 10)
      : date.toISOString().slice(0, 10);
    var hh = String(date.getUTCHours()).padStart(2, '0');
    var mm = String(date.getUTCMinutes()).padStart(2, '0');
    return 'knowledge-card-' + safeDate + '-' + hh + mm + '.md';
  }

  global.VoiceCardLocal = {
    buildCard: buildCard,
    buildMarkdown: buildMarkdown,
    buildFilename: buildFilename,
    normalizeTranscript: normalizeTranscript,
    MAX_TRANSCRIPT_CHARS: MAX_TRANSCRIPT_CHARS,
  };
})(window);
