/* 卡片导出格式：Anki（Tab 分隔文本）与 Zettelkasten（原子笔记）。
   纯函数，不访问网络；由 app.js 调用。 */
(function (global) {
  'use strict';

  function pad(value) {
    return String(value).padStart(2, '0');
  }

  function recordedDate(card) {
    var date = new Date((card && card.recordedAt) || Date.now());
    return Number.isNaN(date.getTime()) ? new Date() : date;
  }

  function stamp(card) {
    var date = recordedDate(card);
    return date.getUTCFullYear() + pad(date.getUTCMonth() + 1) + pad(date.getUTCDate()) +
      pad(date.getUTCHours()) + pad(date.getUTCMinutes());
  }

  function oneLine(value) {
    return String(value == null ? '' : value)
      .replace(/[\t\r\n]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function cleanPoints(card) {
    return Array.isArray(card && card.summaryPoints)
      ? card.summaryPoints.map(oneLine).filter(Boolean)
      : [];
  }

  function cleanTags(card) {
    return Array.isArray(card && card.tags)
      ? card.tags.map(oneLine).filter(Boolean)
      : [];
  }

  function slug(text, maxLength) {
    var value = String(text == null ? '' : text)
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
    return value.slice(0, maxLength || 40) || 'knowledge-card';
  }

  function shortHash(text) {
    var hash = 5381;
    var value = String(text || '');
    for (var i = 0; i < value.length; i += 1) {
      hash = ((hash << 5) + hash + value.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36).slice(0, 6);
  }

  function ankiTag(tag) {
    return oneLine(tag)
      .replace(/[\s,;]+/g, '_')
      .replace(/[^\w\u4e00-\u9fff#_\-]/g, '')
      .slice(0, 30);
  }

  function baseName(card) {
    return 'knowledge-card-' + stamp(card).slice(0, 8) + '-' + stamp(card).slice(8, 12);
  }

  var ANKI_HEADER = ['#separator:tab', '#html:false', '#tags column:4'];

  function ankiRows(card) {
    var title = oneLine(card && card.title) || '未命名知识卡片';
    var points = cleanPoints(card);
    var tags = cleanTags(card).map(ankiTag).filter(Boolean);
    var tagCell = tags.join(' ');
    var source = oneLine(card && card.recordedAtLabel) || recordedDate(card).toISOString().slice(0, 10);
    var rows = [];

    if (!points.length) {
      rows.push([title, oneLine(card && card.transcript).slice(0, 300) || '（暂无要点）', source, tagCell].join('\t'));
      return rows;
    }

    if (points.length > 1) {
      rows.push([title, points.join(' · '), source, tagCell].join('\t'));
    }
    points.forEach(function (point, index) {
      var front = points.length > 1
        ? '《' + title + '》第 ' + (index + 1) + ' 条要点是什么？'
        : title;
      rows.push([front, point, source, tagCell].join('\t'));
    });
    return rows;
  }

  function buildAnkiTsv(card) {
    if (Array.isArray(card && card.cards) && card.cards.length) {
      var rows = card.cards.map(function (item) {
        return [oneLine(item.front), oneLine(item.back), cleanTags(card).join(' ')].join('\t');
      });
      return ANKI_HEADER.concat(rows).join('\n') + '\n';
    }
    return ANKI_HEADER.concat(ankiRows(card)).join('\n') + '\n';
  }

  function buildZettelkasten(card) {
    if (Array.isArray(card && card.notes) && card.notes.length) {
      var tagsByNote = cleanTags(card);
      return card.notes
        .map(function (note, index) {
          var noteTitle = oneLine(note.title) || '未命名笔记';
          var id = stamp(card).slice(0, 8) + '-' + shortHash(noteTitle + index);
          var lines = [
            '---',
            'id: ' + id,
            'title: ' + JSON.stringify(noteTitle),
            'created: ' + recordedDate(card).toISOString(),
            'type: permanent',
            'source: voice-knowledge-cards',
            'tags: ' + JSON.stringify(tagsByNote),
            '---',
            '',
            '# ' + noteTitle,
            '',
            '## 论断',
            '',
            oneLine(note.claim),
            '',
          ];
          if (note.evidence) lines = lines.concat(['## 依据', '', '> ' + oneLine(note.evidence), '']);
          if (Array.isArray(note.links) && note.links.length) {
            lines = lines.concat(['## 关联', ''].concat(note.links.map(function (link) {
              return '- [[' + oneLine(link) + ']]';
            })).concat(['']));
          }
          return lines.join('\n');
        })
        .join('\n---\n\n');
    }
    var title = oneLine(card && card.title) || '未命名知识卡片';
    var points = cleanPoints(card);
    var tags = cleanTags(card);
    var id = stamp(card).slice(0, 8) + '-' + shortHash(title + points.join('|'));
    var created = recordedDate(card).toISOString();
    var lines = [
      '---',
      'id: ' + id,
      'title: ' + JSON.stringify(title),
      'created: ' + created,
      'type: permanent-note',
      'source: voice-knowledge-cards',
      'tags: ' + JSON.stringify(tags),
      '---',
      '',
      '# ' + title,
      '',
    ];

    if (points.length) {
      points.forEach(function (point) {
        lines.push('- ' + point);
      });
    } else {
      lines.push('> ' + (oneLine(card && card.transcript).slice(0, 200) || '（暂无要点）'));
    }

    lines.push('', '## 关联建议');
    if (tags.length) {
      tags.forEach(function (tag) {
        lines.push('- [[' + tag + ']]');
      });
    } else {
      lines.push('- （生成标签后这里会自动给出可链接的主题）');
    }

    lines.push('', '## 出处');
    var source = '录音知识卡片';
    if (card && card.recordedAtLabel) source += ' · ' + oneLine(card.recordedAtLabel);
    if (card && Number(card.durationSeconds) > 0) {
      var total = Math.round(Number(card.durationSeconds));
      source += ' · 时长 ' + pad(Math.floor(total / 60)) + ':' + pad(total % 60);
    }
    lines.push('- ' + source);
    return lines.join('\n') + '\n';
  }

  function transcriptText(card) {
    return String((card && card.transcript) || '').replace(/\r\n?/g, '\n').trim();
  }

  function buildBatchMarkdown(cards) {
    var lines = ['# 知识卡片合集', '', '共 ' + cards.length + ' 张知识卡片。', ''];
    cards.forEach(function (card, index) {
      var title = oneLine(card && card.title) || ('知识卡片 ' + (index + 1));
      lines.push('## ' + (index + 1) + '. ' + title, '');
      var meta = [];
      if (card && card.recordedAtLabel) meta.push(oneLine(card.recordedAtLabel));
      var tags = cleanTags(card);
      if (tags.length) meta.push(tags.map(function (tag) { return '#' + tag; }).join(' '));
      if (meta.length) lines.push('> ' + meta.join(' · '), '');
      var points = cleanPoints(card);
      points.forEach(function (point) { lines.push('- ' + point); });
      if (points.length) lines.push('');
      var transcript = transcriptText(card);
      if (transcript) lines.push('### 原始转录', '', transcript, '');
      if (index < cards.length - 1) lines.push('---', '');
    });
    return lines.join('\n').trimEnd() + '\n';
  }

  function buildBatchAnki(cards) {
    var rows = [];
    cards.forEach(function (card) {
      ankiRows(card).forEach(function (row) { rows.push(row); });
    });
    return ANKI_HEADER.concat(rows).join('\n') + '\n';
  }

  function buildBatchZettelkasten(cards) {
    var separator = '\n<!-- ===== 下一张卡片 ===== -->\n\n';
    var head = '<!-- 批量导出：' + cards.length + ' 条独立原子笔记，可用分隔标记拆分 -->\n\n';
    return head + cards.map(function (card) { return buildZettelkasten(card); }).join(separator);
  }

  function batchStamp(cards) {
    var latest = null;
    cards.forEach(function (card) {
      var date = recordedDate(card);
      if (!latest || date.getTime() > latest.getTime()) latest = date;
    });
    return stamp({ recordedAt: (latest || new Date()).toISOString() });
  }

  function buildBatch(cards, format) {
    var list = Array.isArray(cards) ? cards.filter(Boolean) : [];
    if (!list.length) return null;
    var fileStamp = batchStamp(list);
    if (format === 'anki') {
      return {
        format: 'anki',
        label: 'Anki 卡片',
        count: list.length,
        content: buildBatchAnki(list),
        filename: 'knowledge-cards-' + fileStamp + '-anki.txt',
        mime: 'text/tab-separated-values;charset=utf-8',
      };
    }
    if (format === 'zettel') {
      return {
        format: 'zettel',
        label: 'Zettelkasten 笔记集',
        count: list.length,
        content: buildBatchZettelkasten(list),
        filename: 'zettel-notes-' + fileStamp + '.md',
        mime: 'text/markdown;charset=utf-8',
      };
    }
    return {
      format: 'markdown',
      label: 'Markdown 合集',
      count: list.length,
      content: buildBatchMarkdown(list),
      filename: 'knowledge-cards-' + fileStamp + '.md',
      mime: 'text/markdown;charset=utf-8',
    };
  }

  function buildExport(card, format, markdown) {
    if (format === 'anki') {
      return {
        format: 'anki',
        label: 'Anki 卡片',
        content: buildAnkiTsv(card),
        filename: baseName(card) + '-anki.txt',
        mime: 'text/tab-separated-values;charset=utf-8',
      };
    }
    if (format === 'zettel') {
      return {
        format: 'zettel',
        label: 'Zettelkasten 笔记',
        content: buildZettelkasten(card),
        filename: 'zettel-' + stamp(card) + '-' + slug(card && card.title, 30) + '.md',
        mime: 'text/markdown;charset=utf-8',
      };
    }
    return {
      format: 'markdown',
      label: 'Markdown',
      content: String(markdown || ''),
      filename: baseName(card) + '.md',
      mime: 'text/markdown;charset=utf-8',
    };
  }

  global.VoiceCardFormats = {
    buildAnkiTsv: buildAnkiTsv,
    buildZettelkasten: buildZettelkasten,
    buildExport: buildExport,
    buildBatch: buildBatch,
    buildBatchMarkdown: buildBatchMarkdown,
    buildBatchAnki: buildBatchAnki,
    buildBatchZettelkasten: buildBatchZettelkasten,
    slug: slug,
  };
})(window);
