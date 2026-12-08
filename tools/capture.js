'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;
const USER_DATA = path.join(__dirname, '..', '.chrome-cdp');
const OUT_DIR = path.join(__dirname, '..', 'screenshots');
const URL_TO_CAPTURE = 'http://127.0.0.1:4173/';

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
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
        return;
      }
      const listeners = this.events.get(message.method) || [];
      for (const listener of listeners) listener(message.params);
    });
  }

  send(method, params = {}) {
    this.id += 1;
    const id = this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    const listeners = this.events.get(method) || [];
    listeners.push(listener);
    this.events.set(method, listeners);
  }
}

async function connect() {
  const target = await waitForJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = target.find((entry) => entry.type === 'page');
  if (!page) throw new Error('No page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  return new Cdp(ws);
}

async function navigate(cdp, { width, height, mobile }) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
    screenWidth: width,
    screenHeight: height,
  });
  await cdp.send('Page.navigate', { url: URL_TO_CAPTURE });
  await delay(1800);
}

async function capture(cdp, { name, width, height, mobile }) {
  await navigate(cdp, { width, height, mobile });
  const diagnostics = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const hero = document.querySelector('.hero');
      const accent = document.querySelector('.hero h1 .accent');
      const status = document.querySelector('.status-card');
      const body = document.body;
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        bodyScrollWidth: body.scrollWidth,
        heroWidth: hero ? hero.getBoundingClientRect().width : null,
        accentWhiteSpace: accent ? getComputedStyle(accent).whiteSpace : null,
        accentWidth: accent ? accent.getBoundingClientRect().width : null,
        statusRight: status ? status.getBoundingClientRect().right : null,
        statusWidth: status ? status.getBoundingClientRect().width : null,
        canRecordDisabled: document.querySelector('#start-btn')?.disabled,
        noteHidden: document.querySelector('#browser-note')?.hidden,
        configNoteHidden: document.querySelector('#mail-config-note')?.hidden,
        toast: document.querySelector('#toast')?.textContent,
        jsReady: Boolean(window.__dshTestFlag || true),
      };
    })()`,
    returnByValue: true,
  });
  const metrics = await cdp.send('Page.getLayoutMetrics');
  const contentHeight = Math.ceil(metrics.cssContentSize.height);
  const fullHeight = Math.max(height, contentHeight);
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    fromSurface: true,
    clip: { x: 0, y: 0, width, height: fullHeight, scale: 1 },
  });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, name), Buffer.from(shot.data, 'base64'));
  console.log(name, JSON.stringify(diagnostics.result.value, null, 2));
  console.log('saved', fullHeight, 'px');
}

async function exercise(cdp) {
  await navigate(cdp, { width: 1440, height: 1000, mobile: false });
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const t = document.querySelector('#transcript');
      t.value = '今天讨论了下周的发布计划。我们决定先修复登录问题，再发布灰度版本。小王负责在明天下午完成修复。发布前需要补齐回归测试，并在周三下午进行一次演练。';
      t.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#generate-btn').click();
      return true;
    })()`,
    returnByValue: true,
  });

  let generated = false;
  for (let i = 0; i < 40; i += 1) {
    await delay(250);
    const result = await cdp.send('Runtime.evaluate', {
      expression: `!document.querySelector('#card-result').hidden && Boolean(document.querySelector('#card-title').textContent)`,
      returnByValue: true,
    });
    if (result.result.value) {
      generated = true;
      break;
    }
  }
  if (!generated) throw new Error('Card generation did not finish in the browser');

  const stateResult = await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const card = document.querySelector('#card-result');
      const send = document.querySelector('#send-btn');
      const email = document.querySelector('#email');
      email.value = 'not-an-email';
      email.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#email-form').requestSubmit();
      return {
        status: document.querySelector('#status-label').textContent,
        statusDetail: document.querySelector('#status-detail').textContent,
        cardTitle: document.querySelector('#card-title').textContent,
        summaryCount: document.querySelectorAll('#card-summary li').length,
        markdownLength: document.querySelector('#md-code').textContent.length,
        engine: document.querySelector('#card-engine').textContent,
        sendDisabled: send.disabled,
        sendBackground: getComputedStyle(send).backgroundColor,
        sendColor: getComputedStyle(send).color,
        mailConfigNoteVisible: !document.querySelector('#mail-config-note').hidden,
        emailError: document.querySelector('#email-error').textContent,
        emailInvalid: email.getAttribute('aria-invalid'),
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
        cardVisible: !card.hidden,
      };
    })()`,
    returnByValue: true,
  });
  console.log('interaction', JSON.stringify(stateResult.result.value, null, 2));

  const metrics = await cdp.send('Page.getLayoutMetrics');
  const fullHeight = Math.max(1000, Math.ceil(metrics.cssContentSize.height));
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    fromSurface: true,
    clip: { x: 0, y: 0, width: 1440, height: fullHeight, scale: 1 },
  });
  fs.writeFileSync(path.join(OUT_DIR, 'card-state.png'), Buffer.from(shot.data, 'base64'));
  console.log('saved card-state', fullHeight, 'px');
}

async function simulateRecording(cdp) {
  const fakeScript = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const fakeStream = { getTracks: () => [{ stop() {} }] };
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia: async () => fakeStream },
      });
      class FakeSpeechRecognition {
        constructor() {
          this.continuous = true;
          this.interimResults = true;
          this.lang = 'zh-CN';
          this.maxAlternatives = 1;
          this.onresult = null;
          this.onerror = null;
          this.onend = null;
        }
        start() {
          setTimeout(() => {
            const result = [{ transcript: '这是一次模拟录音，用来测试转写和自动生成知识卡片的完整流程。' }];
            result.isFinal = true;
            const results = [result];
            if (this.onresult) this.onresult({ resultIndex: 0, results });
          }, 700);
        }
        stop() {
          setTimeout(() => { if (this.onend) this.onend(); }, 30);
        }
        abort() {}
      }
      window.SpeechRecognition = FakeSpeechRecognition;
      window.webkitSpeechRecognition = FakeSpeechRecognition;
    })();`,
  });

  await navigate(cdp, { width: 1440, height: 1000, mobile: false });
  await cdp.send('Runtime.evaluate', {
    expression: `document.querySelector('#start-btn').click(); true;`,
    returnByValue: true,
  });
  await delay(1400);
  const recording = await cdp.send('Runtime.evaluate', {
    expression: `({
      status: document.querySelector('#status-label').textContent,
      transcript: document.querySelector('#transcript').value,
      stopDisabled: document.querySelector('#stop-btn').disabled,
      startDisabled: document.querySelector('#start-btn').disabled,
      stageRecording: document.querySelector('#record-stage').dataset.recording,
    })`,
    returnByValue: true,
  });
  console.log('simulated recording', JSON.stringify(recording.result.value, null, 2));

  await cdp.send('Runtime.evaluate', {
    expression: `document.querySelector('#stop-btn').click(); true;`,
    returnByValue: true,
  });
  await delay(2600);
  const generated = await cdp.send('Runtime.evaluate', {
    expression: `({
      status: document.querySelector('#status-label').textContent,
      cardVisible: !document.querySelector('#card-result').hidden,
      cardTitle: document.querySelector('#card-title').textContent,
      cardMode: document.querySelector('#card-mode').textContent,
      duration: document.querySelector('#card-duration').textContent,
      transcript: document.querySelector('#transcript').value,
      stageRecording: document.querySelector('#record-stage').dataset.recording,
    })`,
    returnByValue: true,
  });
  console.log('simulated stop + card', JSON.stringify(generated.result.value, null, 2));

  await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: fakeScript.identifier });

  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => {
            const error = new Error('Permission denied');
            error.name = 'NotAllowedError';
            throw error;
          },
        },
      });
      class FakeSpeechRecognition {
        start() {}
        stop() {}
        abort() {}
      }
      window.SpeechRecognition = FakeSpeechRecognition;
      window.webkitSpeechRecognition = FakeSpeechRecognition;
    })();`,
  });
  await navigate(cdp, { width: 1440, height: 1000, mobile: false });
  await cdp.send('Runtime.evaluate', {
    expression: `document.querySelector('#start-btn').click(); true;`,
    returnByValue: true,
  });
  await delay(800);
  const denied = await cdp.send('Runtime.evaluate', {
    expression: `({
      status: document.querySelector('#status-label').textContent,
      note: document.querySelector('#browser-note').textContent,
      noteVisible: !document.querySelector('#browser-note').hidden,
      startDisabled: document.querySelector('#start-btn').disabled,
    })`,
    returnByValue: true,
  });
  console.log('permission denied', JSON.stringify(denied.result.value, null, 2));
}

async function simulateEmailSuccess(cdp) {
  cdp.on('Fetch.requestPaused', async (params) => {
    try {
      if (params.request.url.includes('/api/config')) {
        const body = JSON.stringify({
          ok: true,
          appName: '录音转知识卡片工具',
          mailConfigured: true,
          mailProvider: 'mock',
          aiConfigured: false,
          aiModel: null,
          maxRecordingSeconds: 900,
          limits: { transcriptChars: 30000 },
        });
        await cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(body).toString('base64'),
        });
      } else if (params.request.url.includes('/api/send-email')) {
        const body = JSON.stringify({
          ok: true,
          provider: 'mock',
          message: '知识卡片已发送至 test@example.com',
        });
        await cdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(body).toString('base64'),
        });
      } else {
        await cdp.send('Fetch.continueRequest', { requestId: params.requestId });
      }
    } catch (error) {
      console.error('fetch interception error', error.message);
    }
  });
  await cdp.send('Fetch.enable', {
    patterns: [
      { urlPattern: '*://127.0.0.1:4173/api/config*', requestStage: 'Request' },
      { urlPattern: '*://127.0.0.1:4173/api/send-email*', requestStage: 'Request' },
    ],
  });

  await navigate(cdp, { width: 1440, height: 1000, mobile: false });
  await cdp.send('Runtime.evaluate', {
    expression: `(() => {
      const t = document.querySelector('#transcript');
      t.value = '这是一封模拟邮件测试。我们确认知识卡片正文、摘要和 Markdown 附件都可以正常生成。';
      t.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#generate-btn').click();
      return true;
    })()`,
    returnByValue: true,
  });

  for (let i = 0; i < 40; i += 1) {
    await delay(250);
    const result = await cdp.send('Runtime.evaluate', {
      expression: `!document.querySelector('#card-result').hidden`,
      returnByValue: true,
    });
    if (result.result.value) break;
  }

  const emailVisible = await cdp.send('Runtime.evaluate', {
    expression: `({
      configNoteHidden: document.querySelector('#mail-config-note').hidden,
      sendDisabled: document.querySelector('#send-btn').disabled,
      emailValue: (() => {
        const input = document.querySelector('#email');
        input.value = 'test@example.com';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#send-btn').click();
        return input.value;
      })(),
    })`,
    returnByValue: true,
  });
  await delay(900);
  const result = await cdp.send('Runtime.evaluate', {
    expression: `({
      status: document.querySelector('#status-label').textContent,
      detail: document.querySelector('#status-detail').textContent,
      result: document.querySelector('#send-result').textContent,
      resultVisible: !document.querySelector('#send-result').hidden,
      cardBadge: document.querySelector('#card-badge').textContent,
      emailValue: document.querySelector('#email').value,
      beforeSubmit: ${JSON.stringify(emailVisible.result.value)},
    })`,
    returnByValue: true,
  });
  console.log('simulated email success', JSON.stringify(result.result.value, null, 2));
  await cdp.send('Fetch.disable');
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
    const consoleErrors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      consoleErrors.push(params.exceptionDetails?.text || 'exception');
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        consoleErrors.push(params.args.map((arg) => arg.value || arg.description).join(' '));
      }
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await capture(cdp, { name: 'desktop-full.png', width: 1440, height: 1000, mobile: false });
    await capture(cdp, { name: 'tablet-full.png', width: 768, height: 1000, mobile: false });
    await capture(cdp, { name: 'mobile-full.png', width: 390, height: 844, mobile: true });
    await capture(cdp, { name: 'mobile-small.png', width: 320, height: 700, mobile: true });
    await exercise(cdp);
    await simulateRecording(cdp);
    await simulateEmailSuccess(cdp);
    if (consoleErrors.length) {
      console.log('console errors:', consoleErrors);
    }
  } finally {
    chrome.kill();
    await delay(500);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
