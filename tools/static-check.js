'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9334;
const USER_DATA = path.join(__dirname, '..', '.chrome-static');
const TARGET = process.env.STATIC_URL || 'http://127.0.0.1:4174/';
const DOWNLOAD_DIR = path.join(__dirname, '..', '.downloads');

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
  fs.rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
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
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: DOWNLOAD_DIR,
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
        noteVisible: !document.querySelector('#mail-config-note').hidden,
        note: document.querySelector('#mail-config-note').textContent.trim(),
        sendLabel: document.querySelector('#send-btn .send-label').textContent,
        sendDisabled: document.querySelector('#send-btn').disabled,
        startDisabled: document.querySelector('#start-btn').disabled,
        localBuilder: typeof window.VoiceCardLocal?.buildCard,
        scriptCount: document.scripts.length
      })`,
    );
    console.log('static initial', JSON.stringify(initial, null, 2));
    if (initial.localBuilder !== 'function') throw new Error('local card builder missing');

    await evaluate(
      cdp,
      `(() => {
        const t = document.querySelector('#transcript');
        t.value = '今天我们讨论了知识库整理方案。决定每条录音生成一张卡片，并保留原始转录。下周开始使用新模板。';
        t.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#generate-btn').click();
        return true;
      })()`,
    );
    await delay(900);

    const generated = await evaluate(
      cdp,
      `({
        status: document.querySelector('#status-label').textContent,
        statusDetail: document.querySelector('#status-detail').textContent,
        cardVisible: !document.querySelector('#card-result').hidden,
        cardTitle: document.querySelector('#card-title').textContent,
        engine: document.querySelector('#card-engine').textContent,
        markdownLength: document.querySelector('#md-code').textContent.length,
        sendLabel: document.querySelector('#send-btn .send-label').textContent,
        sendDisabled: document.querySelector('#send-btn').disabled
      })`,
    );
    console.log('static card', JSON.stringify(generated, null, 2));
    if (!generated.cardVisible || generated.markdownLength < 100) {
      throw new Error('static card was not generated');
    }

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
    const mail = await evaluate(
      cdp,
      `({
        status: document.querySelector('#status-label').textContent,
        result: document.querySelector('#send-result').textContent.trim(),
        resultVisible: !document.querySelector('#send-result').hidden,
        badge: document.querySelector('#card-badge').textContent,
        sendDisabled: document.querySelector('#send-btn').disabled,
        emailErrorHidden: document.querySelector('#email-error').hidden,
        webmailVisible: !document.querySelector('#webmail-links').hidden,
        gmailHref: document.querySelector('#gmail-link').href.slice(0, 40)
      })`,
    );
    console.log('static mail-client', JSON.stringify(mail, null, 2));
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
