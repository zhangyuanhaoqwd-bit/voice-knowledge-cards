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
  let timerId = 0;
  const window = {
    location: { hostname: options.hostname || 'localhost' },
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    clearInterval() {},
    matchMedia() { return { matches: false }; },
    ...options.window,
  };
  const context = vm.createContext({
    window, document: { readyState: 'loading', addEventListener() {} },
    navigator: {}, Intl, AbortController, URL, Blob,
    fetch: options.fetch || (() => { throw new Error('Unexpected network request'); }),
  });
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, `
    window.testApp = { state, el, loadConfig, generateCard, updateButtons,
      handleTranscriptInput, sendViaMailClient, handleEmailSubmit, renderTranscript };
  })();`), context);
  const hooks = window.testApp;
  for (const key of ['transcript', 'charCount', 'sendBtn', 'cardBadge', 'cardResult',
    'copyMd', 'downloadMd', 'sendResult', 'webmailLinks', 'mailClientLink',
    'gmailLink', 'outlookLink', 'email', 'emailError', 'mailConfigNote']) {
    hooks.el[key] = element();
  }
  hooks.el.flowItems = [];
  return { ...hooks, timers, window };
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
  assert.match(instance.state.mailDraft.body, /完整原文/);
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
