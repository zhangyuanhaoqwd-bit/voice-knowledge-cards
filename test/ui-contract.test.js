'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const notFound = fs.readFileSync(path.join(root, 'public', '404.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'styles.css'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');

test('the HTML contains all element ids referenced by the application', () => {
  const idBlock = app.match(/const ids = \[([\s\S]*?)\];/);
  assert.ok(idBlock, 'id list should exist');
  const ids = Array.from(idBlock[1].matchAll(/'([^']+)'/g), (match) => match[1]);
  assert.ok(ids.length > 30, 'expected a substantial id contract');
  for (const id of ids) {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  }
});

test('the page exposes the required recording, card, and email flows', () => {
  assert.match(html, /<title>音传文/);
  assert.match(html, /开始录制/);
  assert.match(html, /结束录制/);
  assert.match(html, /id="generate-minutes-btn"[^>]*>生成纪要</);
  assert.match(html, /id="generate-btn"[^>]*>生成卡片</);
  assert.match(html, /<select id="card-format"/);
  assert.match(html, /Anki 卡片（TSV）/);
  assert.match(html, /Zettelkasten 笔记/);
  assert.match(html, /发送到邮箱/);
  assert.match(html, /type="email"/);
  assert.match(html, /novalidate/);
  assert.match(html, /原始转录/);
  assert.match(html, /摘要要点/);
  assert.match(html, /录制时间/);
  assert.match(html, /复制 Markdown/);
  assert.match(html, /下载 \.md/);
  assert.match(html, /name="viewport"/);
});

test('all required status labels are present and announced accessibly', () => {
  for (const label of [
    '等待录制',
    '录制中',
    '转写中',
    '生成卡片',
    '发送邮件',
    '成功',
    '失败',
  ]) {
    assert.ok(app.includes(label), `missing status ${label}`);
  }
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /role="alert"/);
});

test('the front end stores records locally without silent media capture', () => {
  assert.equal(/\blocalStorage\b/.test(app), true);
  assert.equal(/\bsessionStorage\b/.test(app), false);
  assert.equal(/\bindexedDB\b/.test(app), false);
  assert.equal(/\bdocument\.cookie\b/.test(app), false);
  assert.equal(/\bMediaRecorder\b/.test(app), false);
  assert.equal(/\bautoplay\b/.test(html), false);
  assert.match(app, /getUserMedia/);
  assert.match(app, /track\.stop\(\)/);
  assert.match(app, /visibilitychange/);
  assert.match(app, /pagehide/);
});

test('user data is rendered with textContent rather than HTML injection', () => {
  assert.equal(/\.innerHTML\s*=/.test(app), false);
  assert.equal(/insertAdjacentHTML/.test(app), false);
  assert.equal(/outerHTML\s*=/.test(app), false);
  assert.match(app, /textContent/);
});

test('the public shell uses no inline scripts, inline styles, or third-party assets', () => {
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false);
  assert.equal(/<style[\s>]/i.test(html), false);
  assert.equal(/<style[\s>]/i.test(notFound), false);
  assert.equal(/\sstyle="/i.test(html), false);
  assert.equal(/\son\w+=/i.test(html), false);
  // 第三方来源只允许出现在 CSP 里：邮件/卡片 API 与阿里云语音识别。
  const withoutApiOrigin = html
    .replace(/https:\/\/voice-knowledge-cards\.zhangyuanhaoqwd\.workers\.dev/g, '')
    .replace(/https:\/\/ws-m9jlhd9mscy7davl\.cn-beijing\.maas\.aliyuncs\.com/g, '');
  assert.equal(/https?:\/\/(?!www\.w3\.org)/i.test(withoutApiOrigin), false);
  assert.match(html, /src="local-card\.js\?v=[^"]+"/);
  assert.match(html, /src="record-store\.js\?v=[^"]+"/);
  assert.match(html, /src="app\.js\?v=[^"]+"/);
  assert.match(html, /href="styles\.css\?v=[^"]+"/);
});

test('static pages declare a meta content security policy', () => {
  const setup = fs.readFileSync(path.join(root, 'public', 'setup.html'), 'utf8');
  const policies = [];
  for (const page of [html, notFound, setup]) {
    const match = page.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    assert.ok(match, '每个页面都需要 CSP meta');
    const policy = match[1];
    policies.push(policy);
    assert.match(policy, /default-src 'self'/);
    assert.match(policy, /script-src 'self'/);
    assert.match(policy, /object-src 'none'/);
    assert.match(policy, /base-uri 'none'/);
  }
  for (const policy of policies) {
    assert.equal(policy.includes("'unsafe-inline'"), false);
    assert.equal(policy.includes("'unsafe-eval'"), false);
    // frame-ancestors 在 meta 中无效，只由响应头提供。
    assert.equal(policy.includes('frame-ancestors'), false);
  }
  const apiOrigin = 'https:\\/\\/voice-knowledge-cards\\.zhangyuanhaoqwd\\.workers\\.dev';
  assert.match(html, new RegExp(`connect-src[^;]*${apiOrigin}`));
  assert.match(setup, new RegExp(`connect-src[^;]*${apiOrigin}`));
});

test('the stylesheet includes a mobile layout and reduced-motion support', () => {
  assert.match(css, /@media \(max-width: 900px\)/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /\.clipboard-helper/);
});

test('the browser script parses as JavaScript', () => {
  assert.doesNotThrow(() => new Function(app));
});

test('the privacy and compatibility limitations are stated on the page', () => {
  assert.match(html, /不会后台录音/);
  assert.match(html, /本机保存，随时清理/);
  assert.match(html, /纪要 5 份/);
  assert.match(html, /音频不由本站保存/);
  assert.match(html, /环境噪音/);
  assert.match(html, /Chrome \/ Edge \/ Safari/);
  assert.match(app, /HTTPS/);
  assert.match(html, /AI 与邮件/);
});

test('the app shell exposes four top-level menu tabs', () => {
  assert.match(html, /role="tablist"/);
  const tabs = Array.from(html.matchAll(/<button[^>]*class="app-tab[^"]*"[^>]*>/g), (m) => m[0]);
  assert.equal(tabs.length, 4, '应有首页、录音、文档、邮件四个菜单项');
  for (const name of ['home', 'record', 'docs', 'mail']) {
    const tab = tabs.find((tag) => tag.includes(`data-screen="${name}"`));
    assert.ok(tab, `缺少 ${name} 菜单`);
  }
  assert.match(html, /id="screen-docs"/);
  assert.match(html, /<body data-screen="home">/);
  assert.match(html, /id="home-go-record"/);
});

test('minutes, cards and transcripts live under the documents menu', () => {
  for (const view of ['minutes', 'card', 'storage']) {
    assert.match(html, new RegExp(`id="screen-${view}"[^>]*data-docs-view="${view}"`), `${view} 应是文档父菜单下的视图`);
  }
  assert.equal((html.match(/class="[^"]*docs-view[^"]*"/g) || []).length, 3, '文档下应有三个视图');
  assert.match(html, /<h2 id="library-title">原文<\/h2>/, '原文档菜单改名为原文');
  assert.doesNotMatch(html, /<span>纪<\/span>|<span>卡片<\/span>|<span>原文<\/span>/, '纪要/卡片/原文 不应出现在顶层菜单');
});
