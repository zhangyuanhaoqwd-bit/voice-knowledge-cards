'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function element(value = '') {
  return {
    value, hidden: false, textContent: '', dataset: {}, disabled: false,
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {}, removeAttribute() {}, querySelector() { return null; },
    focus() {},
  };
}

function fakeNode(tag = 'div') {
  return {
    tagName: tag.toUpperCase(),
    dataset: {},
    style: { setProperty() {}, removeProperty() {} },
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    children: [],
    textContent: '',
    hidden: false,
    disabled: false,
    type: '',
    value: '',
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    append(...nodes) { this.children.push(...nodes); },
    appendChild(node) { this.children.push(node); return node; },
    replaceChildren() { this.children.length = 0; },
    querySelector() { return null; },
    focus() {},
    select() {},
  };
}

function app(options = {}) {
  const timers = new Map();
  const intervals = new Map();
  let timerId = 0;
  const window = {
    location: { hostname: options.hostname || 'localhost' },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn) { intervals.set(++timerId, fn); return timerId; },
    clearInterval(id) { intervals.delete(id); },
    matchMedia() { return { matches: false }; },
    ...options.window,
  };
  const context = vm.createContext({
    window,
    document: { readyState: 'loading', addEventListener() {}, createElement: tag => fakeNode(tag) },
    navigator: options.navigator || {}, Intl, AbortController, URL, Blob, Date: options.Date || Date,
    fetch: options.fetch || (() => { throw new Error('Unexpected network request'); }),
  });
  if (options.loadLocal) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/local-card.js'), 'utf8'), context);
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, `
    window.testApp = { state, el, loadConfig, generateCard, updateButtons,
      handleTranscriptInput, sendViaMailClient, handleEmailSubmit, renderTranscript, sendStoredPackage, requestCapacity, finishCapacity, startRecording, stopRecording, finalizeRecording, appendFinalTranscript, setExportFormat,
      currentExport, selectionPayloads, toggleSelection, updateMailSelection, renderCard, formatRows,
      initSpeakers, addSpeaker, setActiveSpeaker, renameActiveSpeaker, appendFinalTranscript, activeSpeaker, moveSpeaker,
      setRecordingMode, applyMeetingTranscript, encodeWav, encodeWavInt16, flushMeetingChunk,
      alignMeetingSpeakers, textSimilarity, splitMeetingDocuments, meetingDocumentText };
  })();`), context);
  const hooks = window.testApp;
  for (const key of ['transcript', 'charCount', 'sendBtn', 'cardBadge', 'cardResult',
    'copyMd', 'downloadMd', 'sendResult', 'webmailLinks', 'mailClientLink',
    'gmailLink', 'outlookLink', 'email', 'emailError', 'mailConfigNote']) {
    hooks.el[key] = element();
  }
  hooks.el.flowItems = [];
  return { ...hooks, timers, intervals, window };
}

function ready(instance) {
  Object.assign(instance.state, {
    card: { title: '测试卡片', transcript: '完整原文', summaryPoints: ['要点'] },
    markdown: '# 测试卡片', lastGeneratedTranscript: '完整原文',
    configLoaded: true, staticMode: true,
  });
  instance.el.transcript.value = '完整原文';
}

test('GitHub Pages detects static mode without requesting a nonexistent API', async () => {
  const instance = app({ hostname: 'example.github.io' });
  await instance.loadConfig();
  assert.equal(instance.state.staticMode, true);
  assert.equal(instance.state.configLoaded, true);
  assert.equal(instance.state.mailConfigured, false);
});

test('a hanging capability request times out and unlocks local fallback', async () => {
  const instance = app({ fetch: (_, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('timeout')));
  }) });
  const pending = instance.loadConfig();
  [...instance.timers.values()][0]();
  await pending;
  assert.equal(instance.state.configLoaded, true);
  assert.equal(instance.state.staticMode, true);
});

test('editing a transcript blocks stale exports and clears old mail drafts', () => {
  const instance = app();
  ready(instance);
  instance.state.mailDraft = { body: '过期内容' };
  instance.el.transcript.value = '修改过的原文';
  instance.handleTranscriptInput();
  assert.equal(instance.state.isDirty, true);
  assert.equal(instance.el.copyMd.disabled, true);
  assert.equal(instance.el.downloadMd.disabled, true);
  assert.equal(instance.el.sendBtn.disabled, true);
  assert.equal(instance.state.mailDraft, null);
  instance.el.transcript.value = '完整原文';
  instance.handleTranscriptInput();
  assert.equal(instance.el.downloadMd.disabled, false);
});

test('generation locks text and exports while waiting for capability detection', async () => {
  const instance = app();
  ready(instance);
  let release;
  instance.state.configPromise = new Promise(resolve => { release = resolve; });
  const pending = instance.generateCard();
  assert.equal(instance.el.transcript.readOnly, true);
  assert.equal(instance.el.copyMd.disabled, true);
  // No local builder or API available: generation must fail gracefully after release.
  release();
  await pending;
  assert.equal(instance.state.isGenerating, false);
  assert.equal(instance.el.transcript.readOnly, false);
  assert.equal(instance.state.card.transcript, '完整原文');
});

test('static mail creates explicit compose links without claiming delivery or navigating', () => {
  const instance = app();
  ready(instance);
  instance.sendViaMailClient('test@example.com');
  assert.equal(instance.state.phase, 'mailclient');
  assert.match(instance.el.sendResult.textContent, /尚未发送/);
  assert.match(instance.el.mailClientLink.href, /^mailto:/);
  assert.match(instance.el.gmailLink.href, /^https:\/\/mail.google.com/);
  assert.doesNotMatch(instance.state.mailDraft.body, /完整原文/);
  assert.match(instance.state.mailDraft.body, /不包含原始转写/);
  assert.equal(instance.window.location.href, undefined);
  assert.equal(instance.el.webmailLinks.hidden, false);
});

test('mail submission waits for capability detection', async () => {
  const instance = app();
  ready(instance);
  instance.state.configLoaded = false;
  instance.el.email.value = 'test@example.com';
  await instance.handleEmailSubmit({ preventDefault() {} });
  assert.equal(instance.state.mailDraft, null);
  assert.equal(instance.state.isSending, false);
});

test('speech results stay within the card size limit', () => {
  const instance = app();
  instance.state.isRecording = true;
  instance.state.finalTranscript = '文'.repeat(30001);
  instance.renderTranscript();
  assert.equal(instance.el.transcript.value.length, 30000);
  assert.match(instance.el.charCount.textContent, /30,000 \/ 30,000/);
  assert.equal(instance.state.isRecording, false);
  assert.equal(instance.state.isFinalizing, true);
  assert.equal(instance.state.phase, 'transcribing');
});

function packageReady(instance) {
  const { createStore } = require('../public/record-store');
  let saved = null;
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  const store = createStore(storage); store.load();
  for (let i = 0; i < 5; i++) store.put({ id: `${i}`, name: `文档${i}`, transcript: 'PRIVATE-TRANSCRIPT', card: { title: `卡片${i}`, summaryPoints: ['摘要'], tags: [] } });
  ready(instance); Object.assign(instance.state, { store, mailConfigured: true, packageSupported: true, staticMode: false });
  for (const key of ['storageFeedback', 'capacityEmail', 'capacitySend', 'capacityDiscard', 'capacityCancel', 'capacityError']) instance.el[key] = element();
  instance.el.email.value = 'test@example.com';
  return store;
}

test('bundle sends one request with five summaries, clears only after confirmed success', async () => {
  let release, captured;
  const instance = app({ fetch: (_, options) => { captured = JSON.parse(options.body); return new Promise(resolve => { release = resolve; }); } });
  const store = packageReady(instance);
  const sending = instance.sendStoredPackage();
  assert.equal(store.list().length, 5); assert.equal(instance.state.isSending, true);
  assert.equal(captured.cards.length, 5); assert.equal(captured.cards[0].transcript, undefined);
  release({ ok: true, json: async () => ({ ok: true }) });
  assert.equal(await sending, true); assert.equal(store.list().length, 0); assert.equal(instance.el.transcript.value, ''); assert.equal(instance.state.card, null);
});

test('bundle provider rejection and request timeout retain all records', async () => {
  for (const failure of ['provider', 'timeout']) {
    const instance = app({ fetch: async () => {
      if (failure === 'timeout') { const error = new Error('timeout'); error.name = 'AbortError'; throw error; }
      return { ok: false, json: async () => ({ ok: false, error: { message: 'provider rejected' } }) };
    } });
    const store = packageReady(instance);
    assert.equal(await instance.sendStoredPackage(), false); assert.equal(store.list().length, 5); assert.equal(instance.state.isSending, false);
    assert.equal(instance.el.transcript.value, '完整原文');
  }
});

test('bundle refuses older mail service without a network request or deleting anything', async () => {
  let calls = 0; const instance = app({ fetch: () => { calls++; } }); const store = packageReady(instance);
  instance.state.packageSupported = false;
  assert.equal(await instance.sendStoredPackage(), false); assert.equal(calls, 0); assert.equal(store.list().length, 5);
});

test('overflow send clears stored five while preserving the sixth pending record', async () => {
  const instance = app({ fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }) }); const store = packageReady(instance);
  const pending = { id: 'sixth', transcript: '新的转写' }; instance.state.pendingRecord = pending; instance.el.capacityEmail.value = 'test@example.com';
  assert.equal(await instance.sendStoredPackage({ overflow: true }), true); assert.equal(store.list().length, 0); assert.equal(instance.state.pendingRecord, pending);
});

test('overflow dialog cancellation resolves without deleting records', async () => {
  const instance = app(); const store = packageReady(instance); let open = false;
  instance.el.capacityDialog = { showModal() { open = true; }, close() { open = false; } };
  const answer = instance.requestCapacity(); assert.equal(open, true); instance.finishCapacity(false);
  assert.equal(await answer, false); assert.equal(open, false); assert.equal(store.list().length, 5);
});

test('real application timer records four hours as sixteen stored numbered cards and stops microphone', async () => {
  const Records = require('../public/record-store');
  let now = Date.UTC(2026, 11, 9, 8), stopped = false;
  class ClockDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  class Recognition { start() {} stop() {} abort() {} }
  const instance = app({ Date: ClockDate, loadLocal: true,
    window: { VoiceRecordStore: Records, SpeechRecognition: Recognition },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() { stopped = true; } }] }) } },
  });
  let bytes = null;
  instance.state.store = Records.createStore({ getItem: () => bytes, setItem: (_, value) => { bytes = value; } }); instance.state.store.load();
  instance.state.canRecord = true; instance.el.storageFeedback = element();
  await instance.startRecording(); assert.equal(instance.state.isRecording, true);
  const tick = [...instance.intervals.values()][0];
  for (let part = 1; part <= 16; part++) {
    now += 1000; instance.appendFinalTranscript(`第${part}段内容。`);
    now += 899000; tick();
  }
  assert.equal(instance.state.isRecording, false); assert.equal(stopped, true);
  instance.finalizeRecording();
  const records = instance.state.store.list(); assert.equal(records.length, 16);
  records.forEach((record, i) => {
    assert.match(record.name, new RegExp(` - ${String(i + 1).padStart(2, '0')}$`));
    assert.equal(record.durationSeconds, 900);
    assert.equal(record.transcript, `第${i + 1}段内容。`);
  });
  assert.equal(instance.state.card.transcript, '第16段内容。'); assert.equal(instance.state.pendingRecord, null);
});

test('a failed capability check retries automatically and recovers mail sending', async () => {
  let attempt = 0;
  const instance = app({
    fetch: async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('network down');
      return {
        ok: true,
        async json() {
          return {
            ok: true, mailConfigured: true, cardPackageVersion: 1,
            aiConfigured: false, localCardOnly: true,
          };
        },
      };
    },
  });

  await instance.loadConfig();
  assert.equal(instance.state.staticMode, true);
  assert.equal(instance.state.mailConfigured, false);
  assert.equal(instance.el.mailConfigNote.hidden, false);
  assert.notEqual(instance.state.configRetryTimer, null, '失败后应安排自动重试');

  const retry = instance.timers.get(instance.state.configRetryTimer);
  await retry();

  assert.equal(attempt, 2);
  assert.equal(instance.state.staticMode, false);
  assert.equal(instance.state.mailConfigured, true);
  assert.equal(instance.state.packageSupported, true);
  assert.equal(instance.el.mailConfigNote.hidden, true);
  assert.equal(instance.state.configRetryTimer, null);
});

test('a healthy capability check never schedules a retry', async () => {
  const instance = app({
    fetch: async () => ({
      ok: true,
      async json() {
        return { ok: true, mailConfigured: true, cardPackageVersion: 1 };
      },
    }),
  });
  await instance.loadConfig();
  assert.equal(instance.state.staticMode, false);
  assert.equal(instance.state.configRetryTimer, null);
});

test('local-only mode generates cards without waiting for capability detection', async () => {
  const instance = app({ loadLocal: true });
  ready(instance);
  instance.state.localCardOnly = true;
  instance.state.card = null;
  instance.state.markdown = '';
  instance.state.configPromise = new Promise(() => {});
  instance.el.transcript.value = '本地生成测试：发布计划与登录修复。';
  await instance.generateCard();
  assert.equal(instance.state.isGenerating, false);
  assert.ok(instance.state.card, '能力检测挂起时仍应生成卡片');
  assert.equal(instance.el.transcript.readOnly, false);
});

test('configured mail keeps sending available when capability check fails', async () => {
  const instance = app({
    hostname: 'zhangyuanhaoqwd-bit.github.io',
    window: {
      VOICE_CARD_API_BASE: 'https://api.example.test',
      VOICE_CARD_MAIL_AVAILABLE: true,
    },
    fetch: async () => { throw new Error('network down'); },
  });
  await instance.loadConfig();
  assert.equal(instance.state.mailConfigured, true);
  assert.equal(instance.state.staticMode, false);
  assert.equal(instance.state.packageSupported, true);
  assert.equal(instance.state.configLoaded, true);
  assert.equal(instance.el.mailConfigNote.hidden, false);
});

function storeWith(count) {
  const { createStore } = require('../public/record-store');
  let saved = null;
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  const store = createStore(storage); store.load();
  for (let i = 0; i < count; i++) {
    store.put({ id: `r${i}`, name: `文档${i}`, transcript: 'T', card: { title: `卡片${i}`, summaryPoints: ['摘要'], tags: [] } });
  }
  return store;
}

function packageInstance(instance, store) {
  ready(instance);
  Object.assign(instance.state, { store, mailConfigured: true, packageSupported: true, staticMode: false });
  for (const key of ['storageFeedback', 'capacityEmail', 'capacitySend', 'capacityDiscard', 'capacityCancel', 'capacityError']) instance.el[key] = element();
  instance.el.email.value = 'test@example.com';
}

test('bundle splits more than five cards into multiple emails and clears after all succeed', async () => {
  const calls = [];
  const instance = app({ fetch: async (_, options) => { calls.push(JSON.parse(options.body).cards.length); return { ok: true, json: async () => ({ ok: true }) }; } });
  const store = storeWith(10);
  packageInstance(instance, store);
  assert.equal(await instance.sendStoredPackage(), true);
  assert.deepEqual(calls, [5, 5]);
  assert.equal(store.list().length, 0);
});

test('bundle keeps every record when a later email batch fails', async () => {
  let call = 0;
  const instance = app({ fetch: async () => {
    call += 1;
    if (call === 1) return { ok: true, json: async () => ({ ok: true }) };
    return { ok: false, json: async () => ({ ok: false, error: { message: 'provider rejected' } }) };
  } });
  const store = storeWith(7);
  packageInstance(instance, store);
  assert.equal(await instance.sendStoredPackage(), false);
  assert.equal(call, 2);
  assert.equal(store.list().length, 7);
  assert.match(instance.el.storageFeedback.textContent, /已发出 5 张/);
});

test('stored documents are packaged as Markdown regardless of the card format', async () => {
  let captured;
  const instance = app({ fetch: async (_, options) => {
    captured = JSON.parse(options.body);
    return { ok: true, json: async () => ({ ok: true }) };
  } });
  const store = storeWith(2);
  packageInstance(instance, store);
  instance.el.exportFormat = element();
  instance.state.card.format = 'anki';

  assert.equal(await instance.sendStoredPackage(), true);
  assert.equal(captured.format, 'markdown');
  assert.equal(captured.cards.length, 2);
});

test('speaker switching labels the transcript per speaker', () => {
  const instance = app();
  instance.el.speakerChips = Object.assign(element(), { appendChild() {}, replaceChildren() {}, querySelectorAll: () => [] });
  instance.el.addSpeaker = Object.assign(element(), {});
  instance.initSpeakers();

  instance.appendFinalTranscript('先修复登录问题。');
  assert.equal(instance.state.finalTranscript, '说话人1：先修复登录问题。');

  instance.appendFinalTranscript('大概明天完成。');
  assert.equal(instance.state.finalTranscript, '说话人1：先修复登录问题。大概明天完成。');

  instance.addSpeaker();
  assert.equal(instance.state.speakers.length, 2);
  instance.appendFinalTranscript('我来负责。');
  assert.match(instance.state.finalTranscript, /说话人2：我来负责。$/);
  assert.match(instance.state.finalTranscript, /说话人1：先修复登录问题。/);

  instance.renameActiveSpeaker('张经理');
  assert.equal(instance.activeSpeaker().name, '张经理');
  instance.setActiveSpeaker('s1');
  instance.appendFinalTranscript('那我来配合。');
  assert.match(instance.state.finalTranscript, /说话人1：那我来配合。$/);
});

test('speaker additions stop at the limit of six', () => {
  const instance = app();
  instance.el.speakerChips = Object.assign(element(), { appendChild() {}, replaceChildren() {}, querySelectorAll: () => [] });
  instance.el.addSpeaker = Object.assign(element(), {});
  instance.initSpeakers();
  for (let i = 0; i < 8; i += 1) instance.addSpeaker();
  assert.equal(instance.state.speakers.length, 6);
  assert.equal(new Set(instance.state.speakers.map(speaker => speaker.color)).size, 6);
  assert.equal(instance.state.speakers.length, 6);
});

test('speakers can be reordered without changing the active one', () => {
  const instance = app();
  instance.el.speakerChips = Object.assign(element(), { appendChild() {}, replaceChildren() {}, querySelectorAll: () => [] });
  instance.el.addSpeaker = Object.assign(element(), {});
  instance.initSpeakers();
  instance.addSpeaker();
  instance.addSpeaker();
  instance.setActiveSpeaker('s2');
  const ids = instance.state.speakers.map(speaker => speaker.id);
  assert.equal(ids.join(','), 's1,s2,s3');

  assert.equal(instance.moveSpeaker('s3', 0), true);
  assert.equal(instance.state.speakers.map(speaker => speaker.id).join(','), 's3,s1,s2');
  assert.equal(instance.state.activeSpeakerId, 's2');

  assert.equal(instance.moveSpeaker('s2', 0), true);
  assert.equal(instance.state.speakers.map(speaker => speaker.id).join(','), 's2,s3,s1');
  assert.equal(instance.state.activeSpeakerId, 's2');
  const colors = instance.state.speakers.map(speaker => `${speaker.id}:${speaker.color}`).join(',');
  assert.equal(instance.moveSpeaker(instance.state.speakers[0].id, 2), true);
  assert.equal(instance.state.speakers.map(speaker => `${speaker.id}:${speaker.color}`).sort().join(','), colors.split(',').sort().join(','));
  assert.equal(instance.moveSpeaker('missing', 0), false);
});

test('meeting transcript maps speakers to chips and groups consecutive lines', () => {
  const instance = app();
  instance.el.speakerChips = Object.assign(element(), { appendChild() {}, replaceChildren() {}, querySelectorAll: () => [] });
  instance.el.addSpeaker = Object.assign(element(), {});
  instance.el.transcript = Object.assign(element(), {});
  instance.el.charCount = element();
  instance.initSpeakers();

  const applied = instance.applyMeetingTranscript([
    { speaker: 0, start: 0, end: 1000, text: '先修登录。' },
    { speaker: 0, start: 1000, end: 2000, text: '再发灰度。' },
    { speaker: 3, start: 2000, end: 3000, text: '我负责文档。' },
  ]);
  assert.equal(applied, true);
  assert.equal(instance.state.speakers.length, 2);
  assert.equal(instance.state.finalTranscript, '说话人1：先修登录。再发灰度。\n说话人2：我负责文档。');
  assert.equal(instance.state.finalTranscript.split('\n').length, 2);
});

test('overlapping chunks keep the same speaker identity', () => {
  const instance = app();
  const capture = { tail: [{ speaker: 0, text: '这次灰度偏慢，卡在登录并发' }], speakerCount: 1 };
  const second = instance.alignMeetingSpeakers(capture, [
    { speaker: 0, start: 0, end: 1500, text: '这次灰度偏慢，卡在登录并发' },
    { speaker: 1, start: 14000, end: 16000, text: 'token 我改成串行刷新了' },
  ], 1200000 - 12000, true);
  assert.equal(second.length, 1, '重叠区的句子被丢弃');
  assert.equal(second[0].globalSpeaker, 1, '新说话人分配新编号');
  assert.equal(second[0].start, 1188000 + 14000);

  const third = instance.alignMeetingSpeakers(capture, [
    { speaker: 1, start: 0, end: 1200, text: 'token 我改成串行刷新了' },
    { speaker: 0, start: 14000, end: 15000, text: '那就先补监控' },
  ], 2400000 - 12000, true);
  assert.equal(third.length, 1, '重叠区句子同样被丢弃');
  // 重叠区里没出现过的人无法仅凭文本对上号，会分配新编号（已知限制）
  assert.equal(third[0].globalSpeaker, 2);
  assert.equal(capture.tail.some(item => item.speaker === 1), true, '重叠区说话人仍留在锚点里');
});

test('first chunk keeps segments from the very beginning', () => {
  const instance = app();
  const capture = { tail: [], speakerCount: 0 };
  const first = instance.alignMeetingSpeakers(capture, [
    { speaker: 0, start: 0, end: 900, text: '开头这句话不能丢' },
    { speaker: 1, start: 900, end: 2000, text: '第二个人接着说' },
  ], 0, false);
  assert.equal(first.length, 2, '第一片没有重叠区，不能丢开头 12 秒');
  assert.deepEqual(first.map(item => item.globalSpeaker), [0, 1]);
});

test('long meetings split into extra documents every 20 minutes', () => {
  const { createStore } = require('../public/record-store');
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) || null, setItem: (key, value) => memory.set(key, value) };
  const store = createStore(storage, 'docs'); store.load();
  const instance = app();
  Object.assign(instance.state, { store, sessionName: '会议录音', startedAt: Date.parse('2026-12-12T01:00:00Z') });
  instance.el.storageFeedback = element();
  instance.el.libraryList = Object.assign(element(), { appendChild() {}, replaceChildren() {}, querySelectorAll: () => [] });
  instance.el.libraryCount = element();

  const saved = instance.splitMeetingDocuments([
    { globalSpeaker: 0, start: 1000, end: 2000, text: '第一段内容' },
    { globalSpeaker: 1, start: 1300000, end: 1310000, text: '第二十分钟之后的内容' },
  ]);
  assert.equal(saved, 1);
  const list = store.list();
  assert.equal(list.length, 1);
  assert.match(list[0].name, /- 02$/);
  assert.match(list[0].transcript, /第二十分钟之后的内容/);
});

test('meeting audio is encoded as 16-bit mono WAV', async () => {
  const instance = app();
  const pcm = new Int16Array(16000);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.round(Math.sin(i / 20) * 12000);
  const blob = instance.encodeWavInt16(pcm, 16000);
  assert.equal(blob.size, 44 + 16000 * 2);
  const view = new DataView(await blob.arrayBuffer());
  assert.equal(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)), 'RIFF');
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(22, true), 1);
});

test('card rendering handles markdown, Anki and Zettelkasten shapes', () => {
  const instance = app();
  assert.equal(typeof instance.formatRows, 'function');
  const anki = instance.formatRows({ title: '甲', format: 'anki', cards: [{ front: '问题？', back: '答案' }] });
  assert.equal(anki[0].label, '问');
  assert.match(anki[0].note, /答案/);
  const rows = instance.formatRows({ title: '乙', format: 'zettel', notes: [{ title: '断言式标题', claim: '论断内容', links: ['关联'] }] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, '断言式标题');
  assert.match(rows[0].note, /论断内容/);
  assert.equal(instance.formatRows({ summaryPoints: ['要点'] })[0].text, '要点');
});

test('selection payloads group cards by their own format and add documents', () => {
  const { createStore, KEYS } = require('../public/record-store');
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) || null, setItem: (key, value) => memory.set(key, value) };
  const cardStore = createStore(storage, 'cards'); cardStore.load();
  const docStore = createStore(storage, 'docs'); docStore.load();

  cardStore.put({ id: 'c1', title: '卡一', format: 'anki', content: 'a', summaryPoints: ['p'], tags: [] });
  cardStore.put({ id: 'c2', title: '卡二', format: 'anki', content: 'b', summaryPoints: ['p'], tags: [] });
  cardStore.put({ id: 'c3', title: '卡三', format: 'zettel', content: 'c', summaryPoints: ['p'], tags: [] });
  docStore.put({ id: 'd1', name: '文档一', transcript: '全文', recordedAt: '2026-12-10T02:00:00.000Z', durationSeconds: 30 });

  const instance = app();
  Object.assign(instance.state, { cardStore, store: docStore });
  instance.state.selectedCards.add('c1');
  instance.state.selectedCards.add('c3');
  instance.state.selectedDocs.add('d1');

  const selection = instance.selectionPayloads();
  assert.equal(selection.total, 3);
  assert.equal(selection.jobs.length, 3);
  assert.deepEqual(selection.jobs[0].body.format, 'anki');
  assert.equal(selection.jobs[0].body.cards.map(card => card.title).join(','), '卡一');
  assert.equal(selection.jobs[1].body.format, 'zettel');
  assert.equal(selection.jobs[1].body.cards.length, 1);
  assert.equal(selection.jobs[2].body.documents[0].name, '文档一');
  assert.equal(selection.jobs[2].body.documents[0].content, '全文');
  assert.equal(KEYS.cards, 'voice-knowledge-cards-v1');
});

test('sending a selection posts one email per format and clears the choice', async () => {
  const { createStore } = require('../public/record-store');
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) || null, setItem: (key, value) => memory.set(key, value) };
  const cardStore = createStore(storage, 'cards'); cardStore.load();
  const docStore = createStore(storage, 'docs'); docStore.load();
  cardStore.put({ id: 'c1', title: '卡一', format: 'anki', content: 'a', summaryPoints: ['p'], tags: [] });
  cardStore.put({ id: 'c2', title: '卡二', format: 'markdown', content: 'b', summaryPoints: ['p'], tags: [] });
  docStore.put({ id: 'd1', name: '文档一', transcript: '全文', recordedAt: '2026-12-10T02:00:00.000Z', durationSeconds: 30 });

  const bodies = [];
  const instance = app({ fetch: async (_, options) => {
    bodies.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true }) };
  } });
  ready(instance);
  Object.assign(instance.state, {
    cardStore, store: docStore, mailConfigured: true, packageSupported: true, staticMode: false,
    selectedCards: new Set(['c1', 'c2']), selectedDocs: new Set(['d1']),
  });
  instance.el.email.value = 'test@example.com';
  instance.el.emailError = element();
  instance.el.sendResult = element();
  instance.el.cardBadge = element();

  await instance.handleEmailSubmit({ preventDefault() {} });

  assert.equal(bodies.length, 3);
  assert.deepEqual(bodies.map(body => (body.documents ? 'documents' : body.format)), ['anki', 'markdown', 'documents']);
  assert.equal(instance.state.selectedCards.size, 0);
  assert.equal(instance.state.selectedDocs.size, 0);
  assert.match(instance.el.sendResult.textContent, /已发送 3 条内容/);
});

test('a selection is capped at ten items per send', () => {
  const instance = app();
  instance.state.selectedCards = new Set();
  let accepted = 0;
  for (let i = 0; i < 12; i += 1) if (instance.toggleSelection('cards', `c${i}`, true)) accepted += 1;
  assert.equal(accepted, 10);
  assert.equal(instance.state.selectedCards.size, 10);
});
