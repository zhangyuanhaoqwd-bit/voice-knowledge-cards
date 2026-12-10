/* Local record storage and recording segmentation, shared with deterministic tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VoiceRecordStore = api;
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';
  const KEYS = { docs: 'voice-knowledge-docs-v1', cards: 'voice-knowledge-cards-v1' };
  const MAX_RECORDS = 10;
  const CARD_FORMATS = ['markdown', 'anki', 'zettel'];
  const SEGMENT_SECONDS = 900;
  const MAX_SECONDS = 3600;
  const MAX_CHARS = 30000;
  function validRecord(kind, record) {
    if (!record || typeof record.id !== 'string') return false;
    if (kind === 'cards') {
      return typeof record.title === 'string' && record.title.length <= 120 &&
        CARD_FORMATS.includes(record.format) &&
        typeof record.content === 'string' && record.content.length <= 60000;
    }
    return typeof record.transcript === 'string' && record.transcript.length <= MAX_CHARS;
  }

  function createStore(storage, kind = 'docs') {
    const KEY = KEYS[kind] || KEYS.docs;
    let revision = null;
    let records = [];
    function read() {
      const raw = storage.getItem(KEY);
      if (!raw) return { revision: null, records: [] };
      const data = JSON.parse(raw);
      if (!Array.isArray(data.records) || data.records.length > MAX_RECORDS ||
          data.records.some(r => !validRecord(kind, r))) {
        throw new Error('本地记录格式异常，请先下载当前内容，勿继续覆盖原记录。');
      }
      return data;
    }
    function load() {
      const data = read();
      revision = data.revision;
      records = data.records;
      return records.slice();
    }
    function commit(next) {
      if (read().revision !== revision) throw new Error('另一个页面已修改记录，请刷新本页后继续。当前内容尚未覆盖。');
      const nextRevision = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      storage.setItem(KEY, JSON.stringify({ revision: nextRevision, records: next }));
      records = next;
      revision = nextRevision;
      return records.slice();
    }
    return {
      load,
      list: () => records.slice(),
      put(record) {
        if (!validRecord(kind, record)) throw new Error('记录格式不正确，无法保存。');
        const index = records.findIndex(r => r.id === record.id);
        if (index < 0 && records.length >= MAX_RECORDS) return false;
        if (kind === 'cards') {
          if (record.content.length > 60000) throw new Error('单张卡片内容过长，无法保存。');
        } else if (record.transcript.length > MAX_CHARS) throw new Error('单条转写内容超过 30,000 字，无法保存。');
        const next = records.slice();
        if (index < 0) next.push(record); else next[index] = record;
        commit(next);
        return true;
      },
      clear: () => commit([]),
      remove: id => commit(records.filter(r => r.id !== id)),
    };
  }
  // Final recognition results belong to the segment in which they arrive.
  // Interim hypotheses remain in the editor until the recognizer finalizes them.
  function createSegments(startedAt, onSegment) {
    let start = startedAt;
    let index = 1;
    let text = '';
    let ended = false;
    function flush(at) {
      const value = text.trim();
      const accepted = !value || onSegment({ transcript: value, recordedAt: new Date(start).toISOString(),
        durationSeconds: Math.min(SEGMENT_SECONDS, Math.max(0, Math.round((at - start) / 1000))), index }) !== false;
      text = '';
      start = at;
      index += 1;
      if (!accepted) ended = true;
    }
    function advance(now) {
      const bounded = Math.min(now, startedAt + MAX_SECONDS * 1000);
      while (!ended && bounded - start >= SEGMENT_SECONDS * 1000) flush(start + SEGMENT_SECONDS * 1000);
      return now - startedAt >= MAX_SECONDS * 1000;
    }
    return {
      advance,
      append(value, now) {
        if (ended) return;
        advance(now);
        if (ended || now >= startedAt + MAX_SECONDS * 1000) return;
        const addition = String(value || '').trim();
        const joined = text + (/[A-Za-z0-9]$/.test(text) && /^[A-Za-z0-9]/.test(addition) ? ' ' : '') + addition;
        text = joined;
        while (text.length > MAX_CHARS) {
          const rest = text.slice(MAX_CHARS);
          text = text.slice(0, MAX_CHARS);
          flush(Math.min(now, startedAt + MAX_SECONDS * 1000));
          text = rest;
        }
      },
      finish(now, interim = '') {
        if (ended) return;
        // A final partial hypothesis is retained once on stop, never at a boundary.
        if (interim && start < startedAt + MAX_SECONDS * 1000) this.append(interim, Math.min(now, startedAt + MAX_SECONDS * 1000 - 1));
        advance(now);
        if (!ended && text.trim()) flush(Math.min(now, startedAt + MAX_SECONDS * 1000));
        ended = true;
      },
      get text() { return text; },
      get index() { return index; },
    };
  }
  return { KEYS, MAX_RECORDS, SEGMENT_SECONDS, MAX_SECONDS, MAX_CHARS, CARD_FORMATS, createStore, createSegments };
});
