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
    window, document: { readyState: 'loading', addEventListener() {} },
    navigator: options.navigator || {}, Intl, AbortController, URL, Blob, Date: options.Date || Date,
    fetch: options.fetch || (() => { throw new Error('Unexpected network request'); }),
  });
  if (options.loadLocal) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/local-card.js'), 'utf8'), context);
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, `
    window.testApp = { state, el, loadConfig, generateCard, updateButtons,
      handleTranscriptInput, sendViaMailClient, handleEmailSubmit, renderTranscript, sendStoredPackage, requestCapacity, finishCapacity, startRecording, stopRecording, finalizeRecording, appendFinalTranscript, setExportFormat };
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

test('real application timer records one hour as four stored numbered cards and stops microphone', async () => {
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
  for (let part = 1; part <= 4; part++) {
    now += 1000; instance.appendFinalTranscript(`第${part}段内容。`);
    now += 899000; tick();
  }
  assert.equal(instance.state.isRecording, false); assert.equal(stopped, true);
  instance.finalizeRecording();
  const records = instance.state.store.list(); assert.equal(records.length, 4);
  records.forEach((record, i) => { assert.match(record.name, new RegExp(` - 0${i + 1}$`)); assert.equal(record.durationSeconds, 900); assert.equal(record.transcript, `第${i + 1}段内容。`); });
  assert.equal(instance.state.card.transcript, '第4段内容。'); assert.equal(instance.state.pendingRecord, null);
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

test('format choice is global and included in email requests', async () => {
  let captured;
  const instance = app({ fetch: async (_, options) => {
    captured = JSON.parse(options.body);
    return { ok: true, json: async () => ({ ok: true }) };
  } });
  const store = storeWith(2);
  packageInstance(instance, store);
  instance.el.exportFormat = element();
  instance.el.mailFormat = element();
  instance.el.libraryExportFormat = element();
  instance.el.libraryExportHint = element();

  instance.setExportFormat('anki');
  assert.equal(instance.state.exportFormat, 'anki');
  assert.equal(instance.el.exportFormat.value, 'anki');
  assert.equal(instance.el.mailFormat.value, 'anki');
  assert.equal(instance.el.libraryExportFormat.value, 'anki');

  assert.equal(await instance.sendStoredPackage(), true);
  assert.equal(captured.format, 'markdown');
  assert.equal(captured.cards.length, 2);
});
