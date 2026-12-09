'use strict';

(() => {
  const senderForm = document.getElementById('sender-form');
  const senderEmail = document.getElementById('sender-email');
  const senderError = document.getElementById('sender-error');
  const feedback = document.getElementById('sender-feedback');
  const summary = document.getElementById('sender-summary');
  const copyResult = document.getElementById('copy-result');
  const providerNames = { '163': '163 邮箱', qq: 'QQ 邮箱', gmail: 'Gmail', other: '企业或其他邮箱' };
  const providerDomains = { '163': '163.com', qq: 'qq.com', gmail: 'gmail.com' };

  senderForm.addEventListener('input', () => {
    feedback.hidden = true;
    summary.value = '';
    copyResult.textContent = '';
    senderError.hidden = true;
  });
  senderForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const provider = new FormData(senderForm).get('provider');
    const email = senderEmail.value.trim();
    const domain = email.split('@')[1]?.toLowerCase();
    if (providerDomains[provider] && domain !== providerDomains[provider]) {
      senderError.textContent = '邮箱地址和所选类型不一致，请检查地址，或选择“企业或其他邮箱”。';
      senderError.hidden = false;
      senderEmail.focus();
      return;
    }
    summary.value = `我想用${providerNames[provider]}发送知识卡片。\n发件邮箱：${email}\n请继续指导我获取授权码，并告诉我在哪里安全填写。`;
    senderError.hidden = true;
    feedback.hidden = false;
    summary.focus();
  });
  document.getElementById('copy-sender').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(summary.value);
      copyResult.textContent = '已复制。请回到聊天窗口粘贴发送。';
    } catch {
      summary.focus();
      summary.select();
      copyResult.textContent = '浏览器未允许自动复制，已选中文字，请长按或按复制快捷键，再粘贴到聊天里。';
    }
  });
  const urlInput = document.getElementById('worker-url');
  const checkButton = document.getElementById('check-worker');
  const errorEl = document.getElementById('worker-error');
  const resultEl = document.getElementById('worker-result');

  if (!urlInput || !checkButton || !errorEl || !resultEl) return;

  function normalizeBase(value) {
    return String(value || '')
      .trim()
      .replace(/\/+$/, '');
  }

  function isValidWorkerUrl(value) {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        /\.workers\.dev$/i.test(url.hostname) &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
    resultEl.hidden = true;
  }

  function showResult(message) {
    resultEl.textContent = message;
    resultEl.hidden = false;
    resultEl.classList.remove('is-error');
    errorEl.hidden = true;
  }

  async function checkWorker() {
    errorEl.hidden = true;
    resultEl.hidden = true;
    if (location.protocol === 'file:') {
      showResult('你正在查看本地预览，浏览器不允许这里检查线上服务。请先完成第 1 步；发布页面后就可以使用此按钮检查。这不表示发送服务发生故障。');
      return;
    }
    const base = normalizeBase(urlInput.value);
    if (!isValidWorkerUrl(base)) {
      showError('请填写以 https:// 开头、以 .workers.dev 结尾的 Worker 地址。');
      urlInput.focus();
      return;
    }

    checkButton.disabled = true;
    checkButton.textContent = '检测中…';
    try {
      const healthResponse = await fetch(`${base}/api/health`, {
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!healthResponse.ok) throw new Error('health');
      const configResponse = await fetch(`${base}/api/config`, {
        signal: AbortSignal.timeout(8000),
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!configResponse.ok) throw new Error('config');
      const config = await configResponse.json();
      if (!config || !config.ok) throw new Error('config-data');
      if (!config.mailConfigured) {
        showError(
          '发送服务可以连接，但邮箱还没配置完整。请先完成第 1 步，把邮箱选择回复给我，我会带你填写剩余内容。现在还不能直接发信。',
        );
        return;
      }
      showResult(
        '发送服务已连接，邮箱必填配置已齐全。下一步请回复“配置已填好”，再验证是否真正收到邮件。本次检查没有发送邮件。',
      );
    } catch {
      showError(
        '暂时无法连接发送服务。可以稍后重试，或把“检查连接失败”回复给我，我来排查。',
      );
    } finally {
      checkButton.disabled = false;
      checkButton.textContent = '检查邮箱是否配置好';
    }
  }

  checkButton.addEventListener('click', checkWorker);
  urlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      checkWorker();
    }
  });
})();
