'use strict';

(() => {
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
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!healthResponse.ok) throw new Error('health');
      const configResponse = await fetch(`${base}/api/config`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!configResponse.ok) throw new Error('config');
      const config = await configResponse.json();
      if (!config || !config.ok) throw new Error('config-data');
      if (!config.mailConfigured) {
        showError(
          'Worker 已连通，但 mailConfigured 仍为 false。请检查 RESEND_API_KEY、MAIL_FROM 是否保存为 Secret，并重新部署。',
        );
        return;
      }
      showResult(
        `Worker 已连通，Resend 配置已生效。把这个地址发给开发者：${base}。注意：这里不会显示或保存你的 Resend Key。`,
      );
    } catch {
      showError(
        '无法连接 Worker。请确认地址正确、Worker 已部署，且 ALLOWED_ORIGIN 为 https://zhangyuanhaoqwd-bit.github.io。',
      );
    } finally {
      checkButton.disabled = false;
      checkButton.textContent = '检测连接';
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
