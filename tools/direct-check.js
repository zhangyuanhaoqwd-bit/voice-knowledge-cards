'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9335;
const USER_DATA = path.join(__dirname, '..', '.chrome-direct');
const TARGET =
  process.env.STATIC_URL ||
  'https://zhangyuanhaoqwd-bit.github.io/voice-knowledge-cards/';
const API = 'https://mock.voicecard.test';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForJson(url, attempts = 80) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.json();
    } catch {
      // Chrome is still starting.
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
        else pending.resolve(message.result);
        return;
      }
      for (const listener of this.events.get(message.method) || []) listener(message.params);
    });
  }

  send(method, params = {}) {
    this.id += 1;
    return new Promise((resolve, reject) => {
      this.pending.set(this.id, { resolve, reject });
      this.ws.send(JSON.stringify({ id: this.id, method, params }));
    });
  }

  on(method, listener) {
    const listeners = this.events.get(method) || [];
    listeners.push(listener);
    this.events.set(method, listeners);
  }
}

async function connect() {
  const targets = await waitForJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = targets.find((target) => target.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  return new Cdp(ws);
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
}

async function main() {
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-crash-reporter',
      '--disable-breakpad',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${PORT}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${USER_DATA}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  try {
    const cdp = await connect();
    const errors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      errors.push(params.exceptionDetails?.text || 'exception');
    });
    cdp.on('Fetch.requestPaused', async (params) => {
      const url = params.request.url;
      const headers = [
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Access-Control-Allow-Headers', value: 'Content-Type' },
        { name: 'Access-Control-Allow-Methods', value: 'GET,POST,OPTIONS' },
      ];
      let body;
      if (params.request.method === 'OPTIONS') {
        await cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 204,
          responseHeaders: headers,
          body: '',
        });
        return;
      }
      if (url.endsWith('/api/config')) {
        body = JSON.stringify({
          ok: true,
          mailConfigured: true,
          mailProvider: 'resend',
          aiConfigured: false,
          localCardOnly: true,
          maxRecordingSeconds: 900,
        });
      } else if (url.endsWith('/api/send-email')) {
        body = JSON.stringify({
          ok: true,
          provider: 'resend',
          message: '知识卡片已发送至测试邮箱',
        });
      } else {
        await cdp.send('Fetch.continueRequest', { requestId: params.requestId });
        return;
      }
      await cdp.send('Fetch.fulfillRequest', {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: headers,
        body: Buffer.from(body).toString('base64'),
      });
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: `${API}/*`, requestStage: 'Request' }],
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(window, 'VOICE_CARD_API_BASE', { configurable: true, get: () => ${JSON.stringify(
        API,
      )}, set: () => {} }); Object.defineProperty(window, 'VOICE_CARD_LOCAL_CARD_ONLY', { configurable: true, get: () => true, set: () => {} });`,
    });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: TARGET });
    await delay(1800);

    const initial = await evaluate(
      cdp,
      `({
        noteHidden: document.querySelector('#mail-config-note').hidden,
        sendLabel: document.querySelector('#send-btn .send-label').textContent,
        localBuilder: typeof window.VoiceCardLocal?.buildCard
      })`,
    );
    console.log('direct initial', JSON.stringify(initial, null, 2));

    await evaluate(
      cdp,
      `(() => {
        const t = document.querySelector('#transcript');
        t.value = '今天我们验证 Resend 直达邮件。卡片仍然在浏览器本地生成，发送时由 Cloudflare Worker 投递。';
        t.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#generate-btn').click();
        return true;
      })()`,
    );
    await delay(900);
    const card = await evaluate(
      cdp,
      `({
        status: document.querySelector('#status-label').textContent,
        detail: document.querySelector('#status-detail').textContent,
        visible: !document.querySelector('#card-result').hidden,
        sendLabel: document.querySelector('#send-btn .send-label').textContent,
        sendDisabled: document.querySelector('#send-btn').disabled
      })`,
    );
    console.log('direct card', JSON.stringify(card, null, 2));

    await evaluate(
      cdp,
      `(() => {
        const email = document.querySelector('#email');
        email.value = 'test@example.com';
        email.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#send-btn').click();
        return true;
      })()`,
    );
    await delay(900);
    const sent = await evaluate(
      cdp,
      `({
        status: document.querySelector('#status-label').textContent,
        detail: document.querySelector('#status-detail').textContent,
        result: document.querySelector('#send-result').textContent.trim(),
        webmailHidden: document.querySelector('#webmail-links').hidden,
        badge: document.querySelector('#card-badge').textContent
      })`,
    );
    console.log('direct sent', JSON.stringify(sent, null, 2));
    console.log('console errors', errors);
  } finally {
    chrome.kill();
    await delay(500);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
