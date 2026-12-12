/* global window, document, navigator, Intl, AbortController, Blob, URL */
'use strict';

(() => {
  const MAX_RECORDING_SECONDS = 4 * 60 * 60;
  const Records = window.VoiceRecordStore;
  const MAX_TRANSCRIPT_CHARS = 30000;
  const FINALIZE_DELAY_MS = 900;
  const API_TIMEOUT_MS = 60000;
  const MAIL_TIMEOUT_MS = 25000;
  const CONFIG_TIMEOUT_MS = 20000;
  const CONFIG_RETRY_DELAYS = [2000, 6000, 15000, 30000];
  const API_BASE = String(window.VOICE_CARD_API_BASE || '').replace(/\/+$/, '');
  const OPTIMISTIC_MAIL = window.VOICE_CARD_MAIL_AVAILABLE === true && Boolean(API_BASE);
  const DEBUG = /[?&]debug=1(?:&|$)/.test(String(window.location.search || ''));
  const Formats = window.VoiceCardFormats || null;
  const MAX_STORED_RECORDS = (Records && Records.MAX_RECORDS) || 20;
  const PACKAGE_CARDS_PER_EMAIL = 5;
  const FORMAT_KEY = 'voice-knowledge-card:format';
  const FORMATS = ['markdown', 'anki', 'zettel'];

  const SCREENS = ['home', 'record', 'docs', 'mail'];
  // 「文档」是父菜单，下面挂三个视图；旧链接 #card / #minutes / #storage 都映射到这里
  const DOCS_TABS = [
    { id: 'minutes', label: '纪要' },
    { id: 'card', label: '卡片' },
    { id: 'storage', label: '原文' },
  ];
  const DOCS_ALIASES = { minutes: 'minutes', card: 'card', storage: 'storage', docs: 'minutes' };

  function refreshDocsView(name) {
    if (name === 'minutes') {
      renderMinutesSources();
      renderMinutesHistory();
      renderMinutesPreview(state.minutesRecord);
    } else if (name === 'card') {
      renderCardLibrary();
    } else if (name === 'storage') {
      renderLibrary();
    }
  }

  function setDocsTab(name, options = {}) {
    const target = DOCS_TABS.some(tab => tab.id === name) ? name : 'minutes';
    state.docsTab = target;
    if (typeof document.querySelectorAll === 'function') {
      for (const view of Array.from(document.querySelectorAll('.docs-view'))) {
        view.classList.toggle('is-active', view.dataset.docsView === target);
      }
      for (const button of Array.from(document.querySelectorAll('.docs-tab'))) {
        const active = button.dataset.docsTab === target;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
        button.tabIndex = active ? 0 : -1;
      }
    }
    if (options.screen !== false && state.screen !== 'docs') setScreen('docs', { scroll: false });
    refreshDocsView(target);
    if (options.focus) {
      const current = document.querySelector(`.docs-tab[data-docs-tab="${target}"]`);
      if (current && typeof current.focus === 'function') current.focus();
    }
    if (options.scroll !== false && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: options.focus ? 'auto' : 'smooth' });
    }
    return target;
  }

  function goToDocs(tab, options = {}) {
    return setDocsTab(tab, options);
  }

  function setScreen(name, options = {}) {
    if (!SCREENS.includes(name)) return;
    if (typeof document.querySelectorAll !== 'function' || !document.body) return;
    document.body.dataset.screen = name;
    state.screen = name;
    const tabs = Array.from(document.querySelectorAll('.app-tab'));
    for (const tab of tabs) {
      const active = tab.dataset.screen === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
    }
    if (options.focus) {
      const current = tabs.find((tab) => tab.dataset.screen === name);
      if (current) current.focus();
    }
    if (options.scroll !== false) {
      window.scrollTo({ top: 0, behavior: options.focus ? 'auto' : 'smooth' });
    }
    if (name === 'docs') setDocsTab(state.docsTab || 'minutes', { screen: false, scroll: false });
  }

  function buildDocsTabs() {
    if (typeof document.querySelectorAll !== 'function' || !document.body) return;
    if (document.querySelector('.docs-tabbar')) return;
    const container = document.getElementById('screen-docs');
    const fallback = document.querySelector('.docs-view');
    const host = container || (fallback && fallback.parentElement);
    if (!host) return;
    const current = state.docsTab || 'minutes';
    const bar = document.createElement('div');
    bar.className = 'docs-tabbar';
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', '文档内容');
    DOCS_TABS.forEach(tab => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'docs-tab';
      button.dataset.docsTab = tab.id;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', `screen-${tab.id}`);
      button.setAttribute('aria-selected', tab.id === current ? 'true' : 'false');
      button.tabIndex = tab.id === current ? 0 : -1;
      button.textContent = tab.label;
      button.addEventListener('click', () => setDocsTab(tab.id));
      bar.appendChild(button);
    });
    bar.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      const active = DOCS_TABS.findIndex(tab => tab.id === state.docsTab);
      const next = DOCS_TABS[(active + step + DOCS_TABS.length) % DOCS_TABS.length];
      setDocsTab(next.id, { focus: true, scroll: false });
    });
    host.insertBefore(bar, host.firstChild);
  }

  function initTabs() {
    if (typeof document.querySelectorAll !== 'function') return;
    const tabs = Array.from(document.querySelectorAll('.app-tab'));
    if (!tabs.length) return;
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => setScreen(tab.dataset.screen));
      tab.addEventListener('keydown', (event) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (step) {
          event.preventDefault();
          const next = tabs[(index + step + tabs.length) % tabs.length];
          setScreen(next.dataset.screen, { focus: true });
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          const next = event.key === 'Home' ? tabs[0] : tabs[tabs.length - 1];
          setScreen(next.dataset.screen, { focus: true });
        }
      });
    });
    buildDocsTabs();
    const hash = String(window.location.hash || '').replace('#', '');
    if (DOCS_ALIASES[hash]) state.docsTab = DOCS_ALIASES[hash];
    let initial = document.body.dataset.screen || 'record';
    if (SCREENS.includes(hash)) initial = hash;
    else if (DOCS_ALIASES[hash]) initial = 'docs';
    setScreen(SCREENS.includes(initial) ? initial : 'record', { scroll: false });
    // hashchange 只派发到 window，监听 document 收不到
    window.addEventListener('hashchange', () => {
      const next = String(window.location.hash || '').replace('#', '');
      if (DOCS_ALIASES[next]) {
        setDocsTab(DOCS_ALIASES[next]);
        return;
      }
      if (SCREENS.includes(next)) setScreen(next);
    });
  }

  function updateTabBadges() {
    if (typeof document.getElementById !== 'function') return;
    const storageBadge = document.getElementById('tab-docs-badge');
    if (storageBadge && el.libraryCount) {
      storageBadge.textContent = el.libraryCount.textContent.replace(/\s+/g, '');
    }
    const mailDot = document.getElementById('tab-mail-dot');
    if (mailDot) {
      mailDot.hidden = !(state.configLoaded && state.mailConfigured === true && !state.staticMode);
    }
  }
  const EMAIL_PATTERN =
    /^[^\s@<>()[\]\\,;:]+@[^\s@<>()[\]\\,;:]+\.[^\s@<>()[\]\\,;:]{2,}$/;

  function apiUrl(path) {
    return API_BASE ? `${API_BASE}${path}` : path;
  }

  const STATUS = {
    idle: {
      label: '等待录制',
      detail: '准备好后，点击“开始录制”。麦克风只会在录制期间开启。',
      stage: 'READY',
      caption: '等待开始',
    },
    recording: {
      label: '录制中',
      detail: '正在聆听。说完后点击“结束录制”，系统会自动整理成卡片。',
      stage: 'LIVE',
      caption: '正在聆听',
    },
    transcribing: {
      label: '转写中',
      detail: '正在收尾最后一句转写，请稍候…',
      stage: 'TRANSCRIBING',
      caption: '整理最后一句',
    },
    generating: {
      label: '生成卡片',
      detail: '正在提取标题、摘要与标签，原始转录会完整保留。',
      stage: 'SUMMARIZING',
      caption: '正在生成卡片',
    },
    ready: {
      label: '卡片就绪',
      detail: '卡片已生成。可以复制、下载 Markdown，或直接发送到邮箱。',
      stage: 'READY',
      caption: '卡片已生成',
    },
    sending: {
      label: '发送邮件',
      detail: '正在通过站点邮件服务投递卡片，请稍候…',
      stage: 'SENDING',
      caption: '正在发送邮件',
    },
    success: {
      label: '成功',
      detail: '邮件已发送。Markdown 附件可直接保存到你的知识库。',
      stage: 'SENT',
      caption: '发送成功',
    },
    mailclient: {
      label: '邮件已准备',
      detail: '邮件草稿已准备。请打开邮件应用或网页邮箱，手动附加 Markdown 后发送；本站无法确认投递。',
      stage: 'MAIL READY',
      caption: '请在邮件客户端确认',
    },
    error: {
      label: '失败',
      detail: '操作没有完成，请查看下方提示后重试。',
      stage: 'PAUSED',
      caption: '需要处理',
    },
  };

  const state = {
    phase: 'idle',
    store: null,
    cardStore: null,
    minutesStore: null,
    selectedCards: new Set(),
    selectedDocs: new Set(),
    selectedMinutesSources: new Set(),
    docsTab: 'minutes',
    minutesBusy: false,
    activeMinutesId: null,
    minutesRecord: null,
    activeId: null,
    documentName: '',
    segments: null,
    sessionName: '',
    pendingRecord: null,
    capacityResolve: null,
    packageSupported: OPTIMISTIC_MAIL,
    storageBlocked: false,
    canRecord: false,
    supportIssue: '',
    isStarting: false,
    isRecording: false,
    wakeLock: null,
    mode: 'fast',
    speechSupported: true,
    asrTicket: null,
    capture: null,
    speaking: false,
    speakers: [],
    activeSpeakerId: null,
    speakerPendingPrefix: true,
    speakerCount: 0,
    dragState: null,
    suppressChipClick: false,
    isFinalizing: false,
    stopRequested: false,
    recognition: null,
    recognitionFatalError: '',
    recognitionRestartTimer: null,
    recognitionRestarts: 0,
    mediaStream: null,
    audioContext: null,
    analyser: null,
    sourceNode: null,
    meterFrame: null,
    meterBars: [],
    timerId: null,
    finalizeTimer: null,
    startedAt: null,
    recordedAt: null,
    durationSeconds: 0,
    finalTranscript: '',
    interimTranscript: '',
    card: null,
    markdown: '',
    lastGeneratedTranscript: '',
    lastCardMode: 'recording',
    isGenerating: false,
    isSending: false,
    isDirty: false,
    mailConfigured: OPTIMISTIC_MAIL ? true : null,
    aiConfigured: null,
    staticMode: false,
    localCardOnly: Boolean(window.VOICE_CARD_LOCAL_CARD_ONLY),
    mailDraft: null,
    toastTimer: null,
    requestController: null,
    screen: 'home',
    cardStore: null,
    exportFormat: 'markdown',
    configLoaded: false,
    configPromise: null,
    configInFlight: false,
    configRetryIndex: 0,
    configRetryTimer: null,
  };

  const el = {};

  function cacheElements() {
    const ids = [
      'status-card',
      'status-pill',
      'status-dot',
      'status-label',
      'status-detail',
      'record-stage',
      'record-state-text',
      'record-timer',
      'stage-caption',
      'mic-orb',
      'waveform',
      'start-btn',
      'stop-btn',
      'browser-note',
      'transcript',
      'char-count',
      'clear-btn',
      'generate-btn',
      'generate-minutes-btn',
      'card-badge',
      'card-empty',
      'card-result',
      'card-title',
      'card-engine',
      'card-mode',
      'card-recorded-at',
      'card-duration',
      'card-tags',
      'card-summary',
      'card-transcript',
      'card-transcript-count',
      'copy-md',
      'download-md',
      'regen-btn',
      'md-code',
      'email-form',
      'email',
      'email-error', 'email-help',
      'send-btn',
      'send-result',
      'webmail-links',
      'gmail-link',
      'outlook-link',
      'mail-client-link',
      'copy-mail',
      'mail-config-note',
      'mail-retry', 'home-go-record', 'home-go-card',
      'export-hint', 'copy-md-label', 'download-md-label',
      'card-format', 'card-list', 'card-count', 'card-feedback', 'select-all-cards', 'clear-cards', 'record-hint',
      'speaker-chips', 'add-speaker', 'rename-speaker', 'speaker-rename-field', 'speaker-rename-input', 'speaker-rename-save', 'speaker-hint',
      'mode-fast', 'mode-meeting',
      'select-all-docs', 'card-selected', 'doc-selected', 'send-cards', 'send-docs',
      'toast',
      'library-list', 'library-count', 'storage-feedback', 'new-document', 'save-document',
      'clear-library', 'resolve-capacity', 'capacity-dialog', 'capacity-email', 'capacity-error',
      'capacity-send', 'capacity-discard', 'capacity-cancel',
      'minutes-count', 'minutes-source-list', 'minutes-source-hint', 'minutes-source-count',
      'minutes-source-all', 'generate-minutes', 'minutes-feedback', 'minutes-preview',
      'minutes-preview-eyebrow', 'minutes-preview-title', 'minutes-preview-engine',
      'minutes-preview-body', 'minutes-copy', 'minutes-download', 'minutes-mail',
      'minutes-list', 'minutes-list-count',
    ];
    for (const id of ids) {
      el[toCamel(id)] = document.getElementById(id);
    }
    el.cardPanel = el.cardResult ? el.cardResult.closest('.card-panel') : null;
    el.flowItems = Array.from(document.querySelectorAll('.flow li'));
  }

  function toCamel(value) {
    return value.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  }

  function initWaveform() {
    if (!el.waveform) return;
    const fragment = document.createDocumentFragment();
    state.meterBars = [];
    for (let i = 0; i < 41; i += 1) {
      const bar = document.createElement('span');
      bar.className = `level-${[1, 3, 5, 2, 6, 4, 2, 5][i % 8]}`;
      bar.setAttribute('aria-hidden', 'true');
      state.meterBars.push(bar);
      fragment.appendChild(bar);
    }
    el.waveform.appendChild(fragment);
  }

  function setPhase(phase, detail, caption) {
    const safePhase = STATUS[phase] ? phase : 'idle';
    const meta = STATUS[safePhase];
    state.phase = safePhase;

    if (el.statusCard) el.statusCard.dataset.state = safePhase;
    if (el.statusPill) el.statusPill.dataset.state = safePhase;
    if (el.statusLabel) el.statusLabel.textContent = meta.label;
    if (el.statusDetail) el.statusDetail.textContent = detail || meta.detail;
    if (el.recordStateText) el.recordStateText.textContent = meta.stage;
    if (el.stageCaption) el.stageCaption.textContent = caption || meta.caption;

    updateFlow(safePhase);
    updateButtons();

    if (safePhase === 'ready') {
      if (el.cardBadge) el.cardBadge.textContent = state.isDirty ? 'EDITED' : 'READY';
    } else if (safePhase === 'success') {
      if (el.cardBadge) el.cardBadge.textContent = 'SENT';
    } else if (safePhase === 'mailclient') {
      if (el.cardBadge) el.cardBadge.textContent = 'MAIL';
    } else if (safePhase === 'error') {
      if (el.cardBadge && !state.card) el.cardBadge.textContent = 'PAUSED';
    }
  }

  function updateFlow(phase) {
    const done = new Set();
    let active = null;
    if (phase === 'recording') active = 'record';
    if (phase === 'transcribing' || phase === 'generating') {
      done.add('record');
      active = 'card';
    }
    if (phase === 'ready') {
      done.add('record');
      done.add('card');
    }
    if (phase === 'sending' || phase === 'mailclient') {
      done.add('record');
      done.add('card');
      active = 'mail';
    }
    if (phase === 'success') {
      done.add('record');
      done.add('card');
      done.add('mail');
    }
    if (phase === 'error') {
      done.add('record');
      if (state.card) done.add('card');
    }
    for (const item of el.flowItems) {
      const key = item.dataset.flow;
      item.classList.toggle('is-done', done.has(key) && key !== active);
      item.classList.toggle('is-active', key === active);
    }
  }

  function updateButtons() {
    const busy = state.isStarting || state.isGenerating || state.isSending || state.isFinalizing || state.minutesBusy;
    const transcript = el.transcript ? el.transcript.value.trim() : '';
    const hasText = Boolean(transcript);

    if (el.startBtn) {
      el.startBtn.disabled = !state.canRecord || state.isRecording || busy;
      el.startBtn.title = state.canRecord ? '' : state.supportIssue || '当前浏览器无法录音';
      el.startBtn.setAttribute('aria-busy', state.isStarting ? 'true' : 'false');
    }
    if (el.stopBtn) {
      el.stopBtn.disabled = !state.isRecording || state.isStarting || state.isFinalizing;
    }
    if (el.transcript) {
      el.transcript.readOnly = state.isRecording || busy;
    }
    if (el.clearBtn) {
      el.clearBtn.disabled = busy || state.isRecording || (!hasText && !state.card);
    }
    if (el.generateBtn) {
      el.generateBtn.disabled = busy || state.isRecording || !hasText;
    }
    if (el.generateMinutesBtn) {
      el.generateMinutesBtn.disabled = busy || state.isRecording || !hasText;
    }
    if (el.regenBtn) {
      el.regenBtn.disabled = busy || state.isRecording || !hasText;
    }
    updateSendButton();
    updateTabBadges();
    updateExportControls();
    updateLibraryButtons();
    updateMailSelection();
    for (const button of [el.copyMd, el.downloadMd]) {
      if (button) button.disabled = !state.card || busy || state.isDirty;
    }
  }

  function updateCharCount() {
    if (!el.charCount || !el.transcript) return;
    const count = el.transcript.value.length;
    el.charCount.textContent = `${count.toLocaleString('zh-CN')} / 30,000 字`;
    el.charCount.classList.toggle('is-near-limit', count > 27000);
  }

  function handleTranscriptInput() {
    updateCharCount();
    if (!state.card) {
      updateButtons();
      return;
    }
    const dirty = el.transcript.value.trim() !== state.lastGeneratedTranscript;
    state.isDirty = dirty;
    if (dirty) {
      hideWebmailLinks();
      if (el.sendResult) el.sendResult.hidden = true;
    }
    if (el.cardBadge) el.cardBadge.textContent = dirty ? 'EDITED' : 'READY';
    if (el.cardResult) el.cardResult.classList.toggle('is-stale', dirty);
    if (dirty && state.phase !== 'sending' && state.phase !== 'generating') {
      setPhase('ready', '转写内容已修改，点击“重新整理”更新卡片后即可发送。');
    } else if (!dirty && (state.phase === 'ready' || state.phase === 'error')) {
      setPhase('ready');
    }
    updateButtons();
  }

  function showToast(message, options = {}) {
    if (!el.toast) return;
    const { error = false, duration = 3600 } = options;
    window.clearTimeout(state.toastTimer);
    el.toast.textContent = message;
    el.toast.classList.toggle('is-error', Boolean(error));
    el.toast.hidden = false;
    state.toastTimer = window.setTimeout(() => {
      el.toast.hidden = true;
    }, duration);
  }

  function showBrowserNote(message) {
    if (!el.browserNote) return;
    el.browserNote.textContent = message;
    el.browserNote.hidden = false;
  }

  function hideBrowserNote() {
    if (!el.browserNote) return;
    el.browserNote.hidden = true;
    el.browserNote.textContent = '';
  }

  function detectCapabilities() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
    const secure = window.isSecureContext || isLocalHost;
    const hasMic = navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function';
    state.speechSupported = Boolean(SpeechRecognition);

    if (!secure) {
      state.canRecord = false;
      state.supportIssue =
        '麦克风需要 HTTPS 环境。请使用部署后的 HTTPS 地址打开本页（本机 localhost 调试除外）。';
    } else if (!hasMic) {
      state.canRecord = false;
      state.supportIssue =
        '当前浏览器无法访问麦克风。请使用最新版 Chrome、Edge 或 Safari，并确认页面通过 HTTPS 打开。';
    } else if (!SpeechRecognition && state.mode !== 'meeting') {
      state.canRecord = false;
      state.supportIssue =
        '当前浏览器不支持 Web Speech API 语音识别。可以改用「会议模式」录音，或手动输入文字生成卡片。';
    } else {
      state.canRecord = true;
      state.supportIssue = '';
    }

    if (state.supportIssue) {
      showBrowserNote(state.supportIssue);
    } else {
      hideBrowserNote();
    }
    updateButtons();
  }

  function activateStaticMode(message) {
    if (OPTIMISTIC_MAIL) {
      // 已配置发信地址：检测失败也保留直发入口，真正发送失败时再降级为草稿。
      state.staticMode = false;
      state.mailConfigured = true;
      if (el.mailConfigNote) {
        el.mailConfigNote.textContent =
          message ||
          '邮件服务检测未完成，但已配置发信地址，可直接尝试发送；若发送失败可改用邮件草稿。';
        el.mailConfigNote.hidden = false;
      }
      if (el.mailRetry) el.mailRetry.hidden = false;
      updateButtons();
      return;
    }
    state.staticMode = true;
    state.mailConfigured = false;
    state.aiConfigured = false;
    if (el.mailConfigNote) {
      el.mailConfigNote.textContent =
        message ||
        '当前未连接可用后端：卡片在浏览器本地生成。邮件仅能准备草稿，请自行下载 Markdown，在邮件应用或网页邮箱中附加后发送。';
      el.mailConfigNote.hidden = false;
    }
    if (el.mailRetry) el.mailRetry.hidden = false;
    updateButtons();
  }

  function deactivateStaticMode() {
    state.staticMode = false;
    if (el.mailConfigNote) el.mailConfigNote.hidden = true;
    if (el.mailRetry) el.mailRetry.hidden = true;
    updateButtons();
  }

  function scheduleConfigRetry() {
    if (state.configRetryTimer !== null) return;
    const index = Math.min(state.configRetryIndex, CONFIG_RETRY_DELAYS.length - 1);
    state.configRetryIndex += 1;
    state.configRetryTimer = window.setTimeout(() => {
      state.configRetryTimer = null;
      if (!state.staticMode || state.mailConfigured) return undefined;
      return loadConfig();
    }, CONFIG_RETRY_DELAYS[index]);
  }

  function retryConfigSoon() {
    if (!state.staticMode || state.mailConfigured) return;
    state.configRetryIndex = 0;
    if (state.configRetryTimer !== null) {
      window.clearTimeout(state.configRetryTimer);
      state.configRetryTimer = null;
    }
    loadConfig();
  }

  function describeConfigFailure(error) {
    if (!error) return '服务返回异常';
    if (error.name === 'AbortError' || error.name === 'TimeoutError') return '请求超时';
    return String(error.message || error.name || '未知错误').slice(0, 80);
  }

  async function probeReachability() {
    // no-cors 不受 CORS 限制：能完成说明网络可达，失败则是网络层问题。
    const controller = new AbortController();
    let timer = null;
    const timeout = new Promise((resolve, reject) => {
      timer = window.setTimeout(() => {
        controller.abort();
        const error = new Error('probe timeout');
        error.name = 'TimeoutError';
        reject(error);
      }, 5000);
    });
    try {
      await Promise.race([
        fetch(apiUrl('/api/health'), { mode: 'no-cors', signal: controller.signal }),
        timeout,
      ]);
      return '网络可达';
    } catch (error) {
      return error && error.name === 'TimeoutError' ? '网络探测超时' : '网络不可达';
    } finally {
      if (timer !== null) window.clearTimeout(timer);
    }
  }

  async function loadConfig() {
    if (state.configInFlight) return;
    // GitHub Pages cannot serve API routes, including under project URLs.
    if (!API_BASE && window.location.hostname.endsWith('.github.io')) {
      state.configLoaded = true;
      activateStaticMode();
      return;
    }
    state.configInFlight = true;
    const controller = new AbortController();
    let timer = null;
    // Safari 偶发请求长期挂起，abort 也可能不生效，故用独立超时 Promise 兜底。
    const timeoutPromise = new Promise((resolve, reject) => {
      timer = window.setTimeout(() => {
        controller.abort();
        const error = new Error('请求超时');
        error.name = 'TimeoutError';
        reject(error);
      }, CONFIG_TIMEOUT_MS);
    });
    let healthy = false;
    let failure = null;
    try {
      const response = await Promise.race([
        fetch(apiUrl('/api/config'), {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        }),
        timeoutPromise,
      ]);
      if (!response.ok) return;
      const data = await response.json();
      if (!data || !data.ok) return;
      healthy = true;
      state.configLoaded = true;
      state.mailConfigured = Boolean(data.mailConfigured);
      state.packageSupported = data.cardPackageVersion === 1;
      state.aiConfigured = Boolean(data.aiConfigured);
      state.localCardOnly = Boolean(data.localCardOnly) || state.localCardOnly;
      state.configRetryIndex = 0;
      deactivateStaticMode();
      if (el.mailConfigNote) {
        if (!state.mailConfigured) {
          el.mailConfigNote.textContent =
            '当前邮件直发尚不可用。可以准备知识卡片摘要草稿；打包发送需新版邮件服务，记录会保留。';
        }
        el.mailConfigNote.hidden = state.mailConfigured;
      }
      updateButtons();
    } catch (error) {
      // 网络抖动、5G 切换或冷启动超时都会走到这里，由下方统一重试。
      failure = error;
    } finally {
      if (timer !== null) window.clearTimeout(timer);
      state.configInFlight = false;
      state.configLoaded = true;
      if (!healthy) {
        if (DEBUG) {
          const reason = describeConfigFailure(failure);
          const reach = await probeReachability();
          activateStaticMode(
            `连接邮件服务失败（诊断：${reason}；${reach}）。页面会自动重试，也可点击“重新检测连接”。`,
          );
        } else {
          activateStaticMode();
        }
        scheduleConfigRetry();
      }
      updateButtons();
    }
  }

  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || !navigator.wakeLock) return false;
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      return true;
    } catch {
      state.wakeLock = null;
      return false;
    }
  }

  function releaseWakeLock() {
    const lock = state.wakeLock;
    state.wakeLock = null;
    if (lock && typeof lock.release === 'function') {
      try { lock.release(); } catch { /* 已自动释放 */ }
    }
  }


  const MEETING_SAMPLE_RATE = 16000;
  const MEETING_CHUNK_SECONDS = 1200;
  const MEETING_OVERLAP_SECONDS = 12;
  const MEETING_DOC_SECONDS = 1200;
  const MEETING_TARGET_RATE = 16000;

  function setRecordingMode(mode) {
    state.mode = mode === 'meeting' ? 'meeting' : 'fast';
    for (const button of [el.modeFast, el.modeMeeting]) {
      if (!button) continue;
      button.setAttribute('aria-checked', String(button.dataset.mode === state.mode));
    }
    if (el.recordHint && !state.isRecording) {
      el.recordHint.textContent =
        state.mode === 'meeting'
          ? '会议模式会把录音上传到阿里云百炼识别，处理完即删除，不保存音频；识别更准，并能自动区分说话人。'
          : '录制期间会保持屏幕常亮。手机锁屏或切到其他 App 会中断语音识别（浏览器限制），已转写的内容会保留。';
      el.recordHint.classList.remove('is-warning');
    }
    detectCapabilities();
    updateButtons();
    if (el.transcript) {
      el.transcript.placeholder =
        state.mode === 'meeting'
          ? '会议模式：录音结束后自动识别，识别结果会出现在这里。'
          : '录制时，识别到的文字会出现在这里。也可以直接输入或粘贴文字，再生成卡片。';
    }
    updateButtons();
  }

  function startMeetingCapture(stream) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return false;
    let context;
    try {
      context = new AudioContextClass({ sampleRate: MEETING_TARGET_RATE });
    } catch {
      context = new AudioContextClass();
    }
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const mute = context.createGain();
    mute.gain.value = 0;
    const capture = {
      context,
      source,
      processor,
      mute,
      sampleRate: context.sampleRate,
      blocks: [],
      carry: [],
      pending: 0,
      index: 0,
      limit: context.sampleRate * MEETING_CHUNK_SECONDS,
      overlap: context.sampleRate * MEETING_OVERLAP_SECONDS,
      queue: Promise.resolve(),
      results: [],
      failed: 0,
      speakerCount: 0,
      tail: [],
    };
    processor.onaudioprocess = event => {
      if (!state.isRecording) return;
      const input = event.inputBuffer.getChannelData(0);
      const block = new Int16Array(input.length);
      for (let i = 0; i < input.length; i += 1) {
        const value = Math.max(-1, Math.min(1, input[i]));
        block[i] = value < 0 ? value * 0x8000 : value * 0x7fff;
      }
      capture.blocks.push(block);
      capture.pending += block.length;
      if (capture.pending >= capture.limit) flushMeetingChunk(capture);
    };
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);
    state.capture = capture;
    return true;
  }

  function flushMeetingChunk(capture) {
    if (!capture.blocks.length) return;
    const blocks = capture.carry.concat(capture.blocks);
    const total = blocks.reduce((sum, block) => sum + block.length, 0);
    const merged = new Int16Array(total);
    let offset = 0;
    for (const block of blocks) { merged.set(block, offset); offset += block.length; }
    capture.blocks = [];
    capture.pending = 0;
    const overlapCount = Math.min(capture.overlap, merged.length);
    capture.carry = overlapCount > 0 ? [merged.slice(merged.length - overlapCount)] : [];
    const index = capture.index;
    capture.index += 1;
    const startsAtMs = index === 0 ? 0 : index * MEETING_CHUNK_SECONDS * 1000 - MEETING_OVERLAP_SECONDS * 1000;
    const blob = encodeWavInt16(merged, capture.sampleRate);
    capture.queue = capture.queue.then(async () => {
      try {
        const raw = await transcribeBlob(blob);
        capture.results[index] = alignMeetingSpeakers(capture, raw, startsAtMs, index > 0);
      } catch (error) {
        capture.failed += 1;
        capture.results[index] = [];
      }
    });
  }

  function textSimilarity(a, b) {
    const grams = text => {
      const value = String(text || '').replace(/[\s，,。.!！?？；;：:、"'“”‘’()（）\[\]【】]/g, '');
      const set = new Set();
      for (let i = 0; i < value.length - 1; i += 1) set.add(value.slice(i, i + 2));
      return set;
    };
    const left = grams(a);
    const right = grams(b);
    if (!left.size || !right.size) return 0;
    let shared = 0;
    for (const gram of left) if (right.has(gram)) shared += 1;
    return shared / Math.min(left.size, right.size);
  }

  // 用重叠区把本片的说话人编号映射到全场统一编号
  function alignMeetingSpeakers(capture, rawSegments, startsAtMs, hasOverlap) {
    const segments = rawSegments.map(item => ({ ...item, start: item.start + startsAtMs, end: item.end + startsAtMs }));
    if (!hasOverlap || !capture.tail.length) {
      const localToGlobal = new Map();
      for (const segment of segments) {
        if (segment.speaker === null || segment.speaker === undefined) continue;
        if (!localToGlobal.has(segment.speaker)) {
          localToGlobal.set(segment.speaker, capture.speakerCount);
          capture.speakerCount += 1;
        }
        segment.globalSpeaker = localToGlobal.get(segment.speaker);
      }
      capture.tail = segments.slice(-6).map(item => ({ speaker: item.globalSpeaker, text: item.text }));
      return segments;
    }

    const boundary = startsAtMs + MEETING_OVERLAP_SECONDS * 1000;
    const head = segments.filter(item => item.start < boundary);
    const body = segments.filter(item => item.start >= boundary);
    const scores = new Map();
    for (const mine of head) {
      if (mine.speaker === null || mine.speaker === undefined) continue;
      for (const prev of capture.tail) {
        if (prev.speaker === null || prev.speaker === undefined) continue;
        const score = textSimilarity(mine.text, prev.text);
        if (score < 0.3) continue;
        const key = `${mine.speaker}|${prev.speaker}`;
        scores.set(key, (scores.get(key) || 0) + score);
      }
    }
    const localToGlobal = new Map();
    const usedGlobal = new Set();
    const ranked = Array.from(scores.entries()).sort((a, b) => b[1] - a[1]);
    for (const [key, score] of ranked) {
      const [local, global] = key.split('|').map(Number);
      if (localToGlobal.has(local) || usedGlobal.has(global)) continue;
      if (score < 0.5) continue;
      localToGlobal.set(local, global);
      usedGlobal.add(global);
    }
    for (const segment of segments) {
      if (segment.speaker === null || segment.speaker === undefined) continue;
      if (!localToGlobal.has(segment.speaker)) {
        localToGlobal.set(segment.speaker, capture.speakerCount);
        capture.speakerCount += 1;
      }
      segment.globalSpeaker = localToGlobal.get(segment.speaker);
    }
    const merged = head.concat(body);
    capture.tail = merged.slice(-6).map(item => ({ speaker: item.globalSpeaker, text: item.text }));
    return body;
  }

  function stopMeetingCapture() {
    const capture = state.capture;
    state.capture = null;
    if (!capture) return null;
    flushMeetingChunk(capture);
    try { capture.processor.disconnect(); } catch { /* 已断开 */ }
    try { capture.source.disconnect(); } catch { /* 已断开 */ }
    try { capture.mute.disconnect(); } catch { /* 已断开 */ }
    try { capture.context.close(); } catch { /* 已关闭 */ }
    return capture;
  }

  function encodeWavInt16(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeString = (offset, text) => {
      for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
    };
    writeString(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    new Int16Array(buffer, 44).set(samples);
    return new Blob([buffer], { type: 'audio/wav' });
  }

  function encodeWav(samples, sampleRate) {
    const pcm = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      const value = Math.max(-1, Math.min(1, samples[i]));
      pcm[i] = value < 0 ? value * 0x8000 : value * 0x7fff;
    }
    return encodeWavInt16(pcm, sampleRate);
  }

  async function asrTicket() {
    const cached = state.asrTicket;
    if (cached && cached.expiresAt && cached.expiresAt * 1000 - Date.now() > 60000) return cached;
    const response = await fetch(apiUrl('/api/asr-token'), {
      method: 'POST',
      headers: { Accept: 'application/json' },
    });
    const data = await readJson(response);
    if (!response.ok || !data || !data.ok || !data.token) {
      throw new ApiError(
        (data && data.error && data.error.message) || '暂时无法获取识别凭证。',
        data && data.error ? data.error.code : null,
      );
    }
    state.asrTicket = { token: data.token, host: data.host, expiresAt: data.expiresAt };
    return state.asrTicket;
  }

  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  async function transcribeBlob(blob) {
    const ticket = await asrTicket();
    const speakerHint = Math.max(2, Math.min(6, state.speakers.length));
    const body = JSON.stringify({
      model: 'paraformer-v2',
      input: { file_urls: [`data:audio/wav;base64,${await blobToBase64(blob)}`] },
      parameters: {
        channel_id: [0],
        diarization_enabled: true,
        speaker_count: speakerHint,
        disfluency_removal_enabled: true,
        language_hints: ['zh', 'en'],
      },
    });
    const submitted = await fetch(`https://${ticket.host}/api/v1/services/audio/asr/transcription`, {
      method: 'POST',
      headers: {
        Authorization: `bearer ${ticket.token}`,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      },
      body,
    });
    const result = await readJson(submitted);
    const taskId = result && result.output && result.output.task_id;
    if (!submitted.ok || !taskId) {
      throw new ApiError((result && result.message) || '语音识别提交失败。', 'ASR_SUBMIT_FAILED');
    }
    return waitMeetingTask(taskId);
  }

  async function waitMeetingTask(taskId) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await new Promise(resolve => window.setTimeout(resolve, attempt < 5 ? 1500 : 3000));
      const response = await fetch(apiUrl(`/api/asr-status?task=${encodeURIComponent(taskId)}`), {
        headers: { Accept: 'application/json' },
      });
      const data = await readJson(response);
      if (response.ok && data && data.status === 'succeeded') return data.segments || [];
      if (data && (data.status === 'pending' || data.status === 'running')) continue;
      throw new ApiError((data && data.error && data.error.message) || '语音识别失败。', data && data.error ? data.error.code : null);
    }
    throw new ApiError('语音识别超时，请改用快速模式。', 'ASR_TIMEOUT');
  }

  function meetingDocumentText(segments) {
    const names = new Map();
    const order = [];
    for (const segment of segments) {
      const id = segment.globalSpeaker;
      if (id === null || id === undefined) continue;
      if (!names.has(id)) { names.set(id, `说话人${names.size + 1}`); order.push(id); }
    }
    const lines = [];
    let current = null;
    let buffer = [];
    const flush = () => {
      if (!buffer.length) return;
      const label = current === null || current === undefined ? '' : `${names.get(current) || '说话人'}：`;
      lines.push(`${label}${buffer.join('')}`);
      buffer = [];
    };
    for (const segment of segments) {
      if (segment.globalSpeaker !== current) { flush(); current = segment.globalSpeaker; }
      buffer.push(segment.text);
    }
    flush();
    return lines.join('\n').slice(0, MAX_TRANSCRIPT_CHARS);
  }

  function splitMeetingDocuments(segments) {
    if (!state.store || !segments.length) return 0;
    const buckets = new Map();
    for (const segment of segments) {
      const bucket = Math.floor(segment.start / (MEETING_DOC_SECONDS * 1000));
      if (bucket === 0) continue;
      if (!buckets.has(bucket)) buckets.set(bucket, []);
      buckets.get(bucket).push(segment);
    }
    let saved = 0;
    for (const [bucket, list] of Array.from(buckets.entries()).sort((a, b) => a[0] - b[0])) {
      const transcript = meetingDocumentText(list);
      if (!transcript.trim()) continue;
      const startedAt = (state.startedAt || Date.now()) + bucket * MEETING_DOC_SECONDS * 1000;
      const name = `${state.sessionName} - ${String(bucket + 1).padStart(2, '0')}`;
      try {
        const stored = state.store.put({
          id: recordId(),
          name,
          sessionName: state.sessionName,
          transcript,
          recordedAt: new Date(startedAt).toISOString(),
          durationSeconds: MEETING_DOC_SECONDS,
        });
        if (stored) saved += 1;
      } catch {
        break;
      }
    }
    if (saved) renderLibrary();
    return saved;
  }

  function applyMeetingTranscript(segments) {
    if (!segments.length) return false;
    const used = new Map();
    for (const segment of segments) {
      const id = segment.globalSpeaker !== undefined ? segment.globalSpeaker : segment.speaker;
      if (id === null || id === undefined) continue;
      if (!used.has(id)) used.set(id, used.size);
    }
    const names = new Map();
    for (const [speakerId] of used) {
      const existing = state.speakers[speakerId];
      if (existing) names.set(speakerId, existing.name);
      else {
        const created = { id: `s${state.speakerCount + 1}`, name: `说话人${state.speakers.length + 1}`, color: state.speakerCount % SPEAKER_COLORS.length };
        state.speakerCount += 1;
        state.speakers.push(created);
        names.set(speakerId, created.name);
      }
    }
    renderSpeakers();

    const lines = [];
    let currentSpeaker = null;
    let buffer = [];
    const flush = () => {
      if (!buffer.length) return;
      const label = currentSpeaker === null ? '' : `${names.get(currentSpeaker) || '说话人'}：`;
      lines.push(`${label}${buffer.join('')}`);
      buffer = [];
    };
    for (const segment of segments) {
      const id = segment.globalSpeaker !== undefined ? segment.globalSpeaker : segment.speaker;
      if (id !== currentSpeaker) {
        flush();
        currentSpeaker = id;
      }
      buffer.push(segment.text);
    }
    flush();

    const text = lines.join('\n').slice(0, MAX_TRANSCRIPT_CHARS);
    state.finalTranscript = text;
    state.interimTranscript = '';
    state.speakerPendingPrefix = true;
    if (el.transcript) el.transcript.value = text;
    updateCharCount();
    return true;
  }

  async function startRecording() {
    if (!state.canRecord || state.isRecording || state.isStarting) return;
    if (state.storageBlocked || state.pendingRecord || state.capacityResolve) return;
    if (el.transcript.value.trim() && !(await saveCurrentDocument())) return;
    if (state.store && state.store.list().length >= MAX_STORED_RECORDS && !(await requestCapacity())) return;

    resetSession({ preserveEmail: true, keepSupportNotice: true });
    const wakeLocked = await requestWakeLock();
    if (el.recordHint) {
      el.recordHint.textContent = wakeLocked
        ? '录制中，屏幕保持常亮。锁屏或切到其他 App 会中断识别，已转写的内容会保留。'
        : '当前浏览器不支持屏幕常亮，请手动保持屏幕点亮；锁屏会中断识别，已转写的内容会保留。';
      el.recordHint.classList.toggle('is-warning', !wakeLocked);
    }
    state.isStarting = true;
    state.stopRequested = false;
    state.recognitionFatalError = '';
    state.recognitionRestarts = 0;
    state.recordedAt = new Date().toISOString();
    state.durationSeconds = 0;
    state.lastCardMode = 'recording';
    state.speakerPendingPrefix = true;
    setPhase('idle', '正在请求麦克风权限。请在浏览器提示中选择“允许”。');
    updateButtons();

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      state.isStarting = false;
      state.recordedAt = null;
      handleMicrophoneError(error);
      return;
    }

    if (state.stopRequested || document.hidden) {
      stream.getTracks().forEach((track) => track.stop());
      state.isStarting = false;
      state.recordedAt = null;
      setPhase(
        'idle',
        document.hidden
          ? '页面在后台，未开始录制。请回到页面并重新点击“开始录制”。'
          : '录制已取消。',
      );
      updateButtons();
      return;
    }

    state.mediaStream = stream;
    state.isStarting = false;
    state.isRecording = true;
    state.startedAt = Date.now();
    state.recordedAt = new Date(state.startedAt).toISOString();
    state.finalTranscript = '';
    state.interimTranscript = '';
    state.sessionName = makeDocumentName();
    state.documentName = `${state.sessionName} - 01`;
    state.segments = Records ? Records.createSegments(state.startedAt, archiveSegment) : null;
    el.transcript.value = '';
    updateCharCount();
    hideBrowserNote();
    if (el.recordStage) el.recordStage.dataset.recording = 'true';
    setPhase('recording');
    startTimer();
    startAudioMeter(stream);
    if (state.mode === 'meeting') {
      if (!startMeetingCapture(stream)) {
        showToast('当前浏览器不支持会议模式录音，已切回快速模式。', { error: true });
        setRecordingMode('fast');
        startSpeechRecognition();
      } else if (el.transcript) {
        el.transcript.placeholder = '会议模式录音中…结束后会自动识别并标注说话人。';
      }
    } else {
      startSpeechRecognition();
    }
    updateButtons();
  }

  function startSpeechRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      state.recognitionFatalError =
        '浏览器未提供语音识别能力，请结束录制后手动输入文字生成卡片。';
      stopRecording({ auto: true });
      return;
    }

    let recognition;
    try {
      recognition = new SpeechRecognition();
    } catch {
      state.recognitionFatalError = '语音识别初始化失败，请尝试使用最新版 Chrome 或 Edge。';
      stopRecording({ auto: true });
      return;
    }

    recognition.lang = 'zh-CN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      if (state.recognition !== recognition) return;
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result[0] && result[0].transcript ? result[0].transcript.trim() : '';
        if (result.isFinal) {
          appendFinalTranscript(text);
        } else if (text) {
          interim = joinSpeech(interim, text);
        }
      }
      state.interimTranscript = interim;
      renderTranscript();
    };

    recognition.onerror = (event) => {
      handleRecognitionError(event);
    };

    recognition.onend = () => {
      if (!state.isRecording || state.stopRequested) return;
      window.clearTimeout(state.recognitionRestartTimer);
      state.recognitionRestartTimer = window.setTimeout(() => {
        if (!state.isRecording || state.stopRequested) return;
        try {
          recognition.start();
          state.recognitionRestarts += 1;
        } catch (error) {
          if (error && error.name === 'InvalidStateError') return;
          state.recognitionFatalError =
            '语音识别意外中断，请结束录制后重试，或手动输入文字生成卡片。';
          showBrowserNote(state.recognitionFatalError);
          stopRecording({ auto: true });
        }
      }, 320);
    };

    state.recognition = recognition;
    try {
      recognition.start();
    } catch {
      state.recognitionFatalError =
        '语音识别启动失败，请刷新页面后重试，或手动输入文字生成卡片。';
      stopRecording({ auto: true });
    }
  }


  const SPEAKER_LIMIT = 6;
  const SPEAKER_COLORS = ['#2f6b4e', '#b4761f', '#3f6ea8', '#7a4b9e', '#b3564f', '#2f7f83'];

  function initSpeakers() {
    state.speakers = [{ id: 's1', name: '说话人1', color: 0 }];
    state.activeSpeakerId = 's1';
    state.speakerPendingPrefix = true;
    state.speakerCount = 1;
    renderSpeakers();
  }

  function activeSpeaker() {
    return state.speakers.find(speaker => speaker.id === state.activeSpeakerId) || null;
  }

  function setActiveSpeaker(id) {
    if (!state.speakers.some(speaker => speaker.id === id)) return;
    if (state.activeSpeakerId !== id) state.speakerPendingPrefix = true;
    state.activeSpeakerId = id;
    renderSpeakers();
  }

  function addSpeaker() {
    if (state.speakers.length >= SPEAKER_LIMIT) {
      showToast(`最多支持 ${SPEAKER_LIMIT} 位发言人。`, { error: true });
      return;
    }
    state.speakerCount += 1;
    const id = `s${state.speakerCount}`;
    const color = state.speakerCount - 1;
    state.speakers.push({ id, name: `说话人${state.speakers.length + 1}`, color: color % SPEAKER_COLORS.length });
    setActiveSpeaker(id);
  }

  function moveSpeaker(fromId, toIndex) {
    const from = state.speakers.findIndex(speaker => speaker.id === fromId);
    if (from < 0) return false;
    const target = Math.max(0, Math.min(state.speakers.length - 1, toIndex));
    if (target === from) return false;
    const [moved] = state.speakers.splice(from, 1);
    state.speakers.splice(target, 0, moved);
    renderSpeakers();
    return true;
  }

  function chipIndexAt(clientX, clientY) {
    if (!el.speakerChips) return -1;
    const element = document.elementFromPoint ? document.elementFromPoint(clientX, clientY) : null;
    const chip = element && element.closest ? element.closest('.speaker-chip') : null;
    if (!chip || !el.speakerChips.contains(chip)) return -1;
    const chips = Array.from(el.speakerChips.querySelectorAll('.speaker-chip'));
    const index = chips.indexOf(chip);
    if (index < 0) return -1;
    const rect = chip.getBoundingClientRect();
    return clientX > rect.left + rect.width / 2 ? index + 1 : index;
  }

  function beginChipDrag(event, id) {
    if (event.button !== undefined && event.button > 0) return;
    const origin = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    state.dragState = { id, moved: false };
    const onMove = moveEvent => {
      if (!state.dragState || moveEvent.pointerId !== origin.pointerId) return;
      const dx = Math.abs(moveEvent.clientX - origin.x);
      const dy = Math.abs(moveEvent.clientY - origin.y);
      if (!state.dragState.moved) {
        if (dx < 8 && dy < 8) return;
        state.dragState.moved = true;
        if (el.speakerChips) el.speakerChips.classList.add('is-dragging');
      }
      if (moveEvent.cancelable) moveEvent.preventDefault();
      const from = state.speakers.findIndex(speaker => speaker.id === state.dragState.id);
      let target = chipIndexAt(moveEvent.clientX, moveEvent.clientY);
      if (target < 0) return;
      if (target > from) target -= 1;
      if (target !== from) moveSpeaker(state.dragState.id, target);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      const moved = Boolean(state.dragState && state.dragState.moved);
      state.dragState = null;
      if (el.speakerChips) el.speakerChips.classList.remove('is-dragging');
      if (moved) {
        state.suppressChipClick = true;
        window.setTimeout(() => { state.suppressChipClick = false; }, 0);
        renderSpeakers();
        showToast('已调整发言人顺序。');
      }
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  function renameActiveSpeaker(name) {
    const speaker = activeSpeaker();
    const clean = String(name || '').replace(/[\[\]\n\r]/g, ' ').trim().slice(0, 12);
    if (!speaker || !clean) return false;
    speaker.name = clean;
    renderSpeakers();
    if (el.speakerHint) el.speakerHint.textContent = `已改名为「${clean}」，之后的转写会用这个名字标注。`;
    return true;
  }

  function renderSpeakers() {
    if (!el.speakerChips) return;
    const before = new Map();
    for (const chip of el.speakerChips.querySelectorAll('.speaker-chip')) {
      if (chip.dataset.speakerId) before.set(chip.dataset.speakerId, chip.getBoundingClientRect());
    }
    el.speakerChips.replaceChildren();
    state.speakers.forEach(speaker => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'speaker-chip';
      chip.dataset.active = String(speaker.id === state.activeSpeakerId);
      chip.setAttribute('aria-pressed', String(speaker.id === state.activeSpeakerId));
      chip.dataset.color = String(speaker.color || 0);
      chip.dataset.speakerId = speaker.id;
      const dot = document.createElement('span');
      dot.className = 'speaker-dot';
      dot.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = speaker.name;
      chip.append(dot, label);
      if (state.dragState && state.dragState.moved && state.dragState.id === speaker.id) {
        chip.classList.add('dragging');
      }
      chip.addEventListener('click', () => {
        if (state.suppressChipClick) return;
        setActiveSpeaker(speaker.id);
      });
      chip.addEventListener('pointerdown', event => beginChipDrag(event, speaker.id));
      chip.addEventListener('keydown', event => {
        if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
        event.preventDefault();
        const index = state.speakers.findIndex(item => item.id === speaker.id);
        const next = event.key === 'ArrowLeft' ? index - 1 : index + 1;
        if (moveSpeaker(speaker.id, next)) {
          const moved = el.speakerChips.querySelectorAll('.speaker-chip')[state.speakers.findIndex(item => item.id === speaker.id)];
          if (moved && moved.focus) moved.focus();
        }
      });
      chip.setAttribute(
        'aria-label',
        `${speaker.name}${speaker.id === state.activeSpeakerId ? '（当前发言人）' : ''}，按住拖动或用 Alt+方向键调整顺序`,
      );
      el.speakerChips.appendChild(chip);
    });
    if (el.addSpeaker) el.addSpeaker.disabled = state.speakers.length >= SPEAKER_LIMIT;
    animateSpeakerChips(before);
  }

  // FLIP：重排后让标签从旧位置滑到新位置，避免瞬间跳变
  function animateSpeakerChips(before) {
    if (!before.size || !el.speakerChips) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const chip of el.speakerChips.querySelectorAll('.speaker-chip')) {
      const previous = before.get(chip.dataset.speakerId);
      if (!previous || typeof chip.animate !== 'function') continue;
      const current = chip.getBoundingClientRect();
      const dx = previous.left - current.left;
      const dy = previous.top - current.top;
      if (!dx && !dy) continue;
      chip.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
        { duration: 240, easing: 'cubic-bezier(0.22, 0.75, 0.25, 1)' },
      );
    }
  }

  function speakerPrefix() {
    const speaker = activeSpeaker();
    if (!speaker) return '';
    return state.speakerPendingPrefix ? `${speaker.name}：` : '';
  }

  function speakerNames() {
    return state.speakers.map(speaker => speaker.name);
  }

  function appendFinalTranscript(text) {
    if (!text) return;
    const prefix = speakerPrefix();
    const value = prefix ? `${prefix}${text}` : text;
    if (prefix) state.speakerPendingPrefix = false;
    if (state.segments) {
      state.segments.append(value, Date.now());
      state.finalTranscript = state.segments.text;
    } else if (prefix) {
      state.finalTranscript = state.finalTranscript ? `${state.finalTranscript}\n${value}` : value;
    } else {
      state.finalTranscript = joinSpeech(state.finalTranscript, value);
    }
  }

  function joinSpeech(existing, addition) {
    if (!existing) return addition.trim();
    if (!addition) return existing;
    const needsSpace = /[A-Za-z0-9]$/.test(existing) && /^[A-Za-z0-9]/.test(addition);
    return `${existing}${needsSpace ? ' ' : ''}${addition.trim()}`;
  }

  function renderTranscript() {
    if (!el.transcript) return;
    const mixed = joinSpeech(state.finalTranscript, state.interimTranscript).slice(0, MAX_TRANSCRIPT_CHARS);
    if (el.transcript.value !== mixed) {
      el.transcript.value = mixed;
      updateCharCount();
    }
    if (state.isRecording) {
      el.transcript.scrollTop = el.transcript.scrollHeight;
      if (mixed.length >= MAX_TRANSCRIPT_CHARS && !state.segments) {
        state.finalTranscript = mixed;
        state.interimTranscript = '';
        stopRecording({ auto: true, reason: '已达到 30,000 字上限，已自动结束并保留转写。' });
      }
    }
  }

  function handleRecognitionError(event) {
    const code = event && event.error ? event.error : 'unknown';
    if (code === 'no-speech' || code === 'aborted') {
      return;
    }
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      state.recognitionFatalError =
        '语音识别权限被拒绝。请允许麦克风和语音识别权限后重新录制，或手动输入文字。';
      showBrowserNote(state.recognitionFatalError);
      stopRecording({ auto: true, errorMessage: state.recognitionFatalError });
      return;
    }
    if (code === 'audio-capture') {
      state.recognitionFatalError = '没有检测到可用的麦克风，请检查设备连接后重试。';
      showBrowserNote(state.recognitionFatalError);
      stopRecording({ auto: true, errorMessage: state.recognitionFatalError });
      return;
    }
    if (code === 'network') {
      showBrowserNote(
        '语音识别网络异常，录音仍在继续。若长时间没有文字，请结束录制并检查网络，或手动输入文字。',
      );
      return;
    }
    if (code === 'language-not-supported') {
      state.recognitionFatalError = '当前浏览器不支持中文语音识别，请更换浏览器或手动输入文字。';
      showBrowserNote(state.recognitionFatalError);
      stopRecording({ auto: true, errorMessage: state.recognitionFatalError });
      return;
    }
    if (code === 'not-supported') {
      state.recognitionFatalError = '当前环境不支持语音识别，请手动输入文字生成卡片。';
      showBrowserNote(state.recognitionFatalError);
      stopRecording({ auto: true, errorMessage: state.recognitionFatalError });
    }
  }

  function handleMicrophoneError(error) {
    let message = '无法启动麦克风，请检查浏览器权限和设备后重试。';
    if (error && error.name === 'NotAllowedError') {
      message =
        '麦克风权限被拒绝。请在浏览器地址栏的权限设置中允许麦克风，然后刷新页面重试。';
    } else if (error && error.name === 'NotFoundError') {
      message = '没有找到麦克风设备。请连接麦克风，或在系统设置中启用录音设备后重试。';
    } else if (error && error.name === 'NotReadableError') {
      message = '麦克风似乎被其他应用占用。请关闭正在使用麦克风的应用后重试。';
    } else if (error && error.name === 'OverconstrainedError') {
      message = '当前麦克风不支持所选录音参数，请更换设备后重试。';
    } else if (error && error.name === 'SecurityError') {
      message = '浏览器安全策略阻止了麦克风访问。请确认页面通过 HTTPS 打开。';
    }
    showBrowserNote(message);
    setPhase('error', message);
    showToast(message, { error: true, duration: 5000 });
  }

  function startTimer() {
    window.clearInterval(state.timerId);
    updateTimerDisplay();
    state.timerId = window.setInterval(() => {
      if (!state.startedAt) return;
      const elapsed = Math.floor((Date.now() - state.startedAt) / 1000);
      updateTimerDisplay(elapsed);
      if (state.segments) {
        state.segments.advance(Date.now());
        state.finalTranscript = state.segments.text;
        renderTranscript();
      }
      if (elapsed >= MAX_RECORDING_SECONDS) {
        stopRecording({
          auto: true,
          reason: '已达到 4 小时录制上限，已自动结束，分段文档已保存。',
        });
      }
    }, 250);
  }

  function updateTimerDisplay(elapsedOverride) {
    if (!el.recordTimer) return;
    const elapsed =
      typeof elapsedOverride === 'number'
        ? elapsedOverride
        : state.startedAt
          ? Math.floor((Date.now() - state.startedAt) / 1000)
          : 0;
    el.recordTimer.textContent = formatDuration(elapsed);
  }

  function formatDuration(totalSeconds) {
    const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const minutes = Math.floor(seconds / 60);
    if (seconds >= 3600) {
      const hours = Math.floor(minutes / 60);
      return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    }
    return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }

  function startAudioMeter(stream) {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    try {
      const audioContext = new AudioContext();
      state.audioContext = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.76;
      source.connect(analyser);
      state.sourceNode = source;
      state.analyser = analyser;
      const data = new Uint8Array(analyser.frequencyBinCount);
      const bins = analyser.frequencyBinCount;
      const bars = state.meterBars;

      const tick = () => {
        if (!state.analyser) return;
        state.analyser.getByteFrequencyData(data);
        const usable = Math.max(1, Math.floor(bins * 0.7));
        for (let i = 0; i < bars.length; i += 1) {
          const index = Math.min(usable - 1, Math.floor((i / bars.length) * usable));
          const value = data[index] / 255;
          const level = Math.max(0, Math.min(9, Math.round(Math.pow(value, 0.72) * 9)));
          bars[i].className = `level-${level}`;
        }
        state.meterFrame = window.requestAnimationFrame(tick);
      };

      if (audioContext.state === 'suspended') {
        audioContext.resume().catch(() => {});
      }
      tick();
    } catch {
      stopAudioMeter();
    }
  }

  function stopAudioMeter() {
    if (state.meterFrame) {
      window.cancelAnimationFrame(state.meterFrame);
      state.meterFrame = null;
    }
    if (state.sourceNode) {
      try {
        state.sourceNode.disconnect();
      } catch {
        // Already disconnected.
      }
      state.sourceNode = null;
    }
    state.analyser = null;
    state.meterBars.forEach((bar, index) => {
      bar.className = `level-${[1, 3, 5, 2, 6, 4, 2, 5][index % 8]}`;
    });
    if (state.audioContext) {
      const context = state.audioContext;
      state.audioContext = null;
      context.close().catch(() => {});
    }
  }

  function stopMediaTracks() {
    if (state.mediaStream) {
      for (const track of state.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Track already stopped.
        }
      }
      state.mediaStream = null;
    }
  }

  function stopRecording(options = {}) {
    if (!state.isRecording || state.stopRequested) return;
    const { auto = false, reason = '', errorMessage = '' } = options;
    state.stopRequested = true;
    state.isRecording = false;
    state.isFinalizing = true;
    releaseWakeLock();
    state.durationSeconds = state.startedAt
      ? Math.min(MAX_RECORDING_SECONDS, Math.max(1, Math.round((Date.now() - state.startedAt) / 1000)))
      : 0;
    updateTimerDisplay(state.durationSeconds);
    updateButtons();

    window.clearInterval(state.timerId);
    state.timerId = null;
    window.clearTimeout(state.recognitionRestartTimer);
    state.recognitionRestartTimer = null;

    if (state.recognition) {
      try {
        state.recognition.stop();
      } catch {
        // Recognition may already be stopped.
      }
    }

    const capture = state.mode === 'meeting' ? stopMeetingCapture() : null;
    stopAudioMeter();
    stopMediaTracks();
    if (el.recordStage) el.recordStage.dataset.recording = 'false';

    if (capture) {
      if (auto) showToast(reason || '录制已自动结束。', { duration: 4200 });
      finishMeetingRecording(capture);
      return;
    }

    if (auto) {
      showToast(reason || '录制已自动结束。', { duration: 4200 });
    }
    setPhase('transcribing', reason || '正在收尾最后一句转写，请稍候…');

    window.clearTimeout(state.finalizeTimer);
    state.finalizeTimer = window.setTimeout(() => {
      finalizeRecording(errorMessage);
    }, FINALIZE_DELAY_MS);
  }

  function finalizeRecording(errorMessage) {
    state.finalizeTimer = null;
    state.isFinalizing = false;
    if (state.recognition) {
      try {
        state.recognition.abort();
      } catch {
        // Recognition may already be closed.
      }
      state.recognition = null;
    }
    if (state.segments) {
      state.segments.finish(Date.now(), state.interimTranscript);
      state.segments = null;
      state.interimTranscript = '';
      const latest = state.pendingRecord || (state.store && state.store.list().at(-1));
      if (latest && latest.sessionName === state.sessionName) loadRecord(latest);
      state.stopRequested = false;
      if (state.pendingRecord) { resolvePendingRecord(); return; }
      setPhase(errorMessage ? 'error' : 'ready', errorMessage || '录制已结束，各段转写和知识卡片已保存到存储空间。');
      updateButtons();
      return;
    }
    state.finalTranscript = el.transcript.value.trim();
    state.interimTranscript = '';
    state.isRecording = false;
    state.isStarting = false;
    state.stopRequested = false;
    if (el.recordStage) el.recordStage.dataset.recording = 'false';
    updateCharCount();
    updateButtons();

    if (state.recognitionFatalError || errorMessage) {
      const message =
        errorMessage || state.recognitionFatalError || '语音识别没有正常完成，请重试。';
      setPhase('error', message);
      showToast(message, { error: true, duration: 5000 });
      return;
    }

    if (!state.finalTranscript) {
      const message =
        '没有识别到有效文字。请确认麦克风权限、靠近麦克风再试，或在下方手动输入文字生成卡片。';
      setPhase('error', message);
      showBrowserNote('本次录制没有获得转写内容。你可以在下方直接输入或粘贴文字。');
      el.transcript.focus();
      showToast('本次没有识别到文字，可手动输入后生成卡片。', { error: true, duration: 5000 });
      return;
    }

    generateCard({ automatic: true });
  }

  function resetSession(options = {}) {
    const { preserveEmail = true, keepSupportNotice = true } = options;
    window.clearTimeout(state.finalizeTimer);
    window.clearTimeout(state.recognitionRestartTimer);
    window.clearInterval(state.timerId);
    state.finalizeTimer = null;
    state.recognitionRestartTimer = null;
    state.timerId = null;
    if (state.recognition) {
      try {
        state.recognition.abort();
      } catch {
        // Already closed.
      }
      state.recognition = null;
    }
    stopAudioMeter();
    stopMediaTracks();
    if (state.requestController) {
      state.requestController.abort();
      state.requestController = null;
    }

    state.isStarting = false;
    state.isRecording = false;
    state.isFinalizing = false;
    state.stopRequested = false;
    state.recognitionFatalError = '';
    state.startedAt = null;
    state.activeId = null;
    state.documentName = '';
    state.segments = null;
    state.recordedAt = null;
    state.durationSeconds = 0;
    state.finalTranscript = '';
    state.interimTranscript = '';
    state.card = null;
    state.markdown = '';
    state.lastGeneratedTranscript = '';
    state.isDirty = false;
    state.lastCardMode = 'recording';

    if (el.transcript) {
      el.transcript.value = '';
      el.transcript.readOnly = false;
    }
    if (el.recordTimer) el.recordTimer.textContent = '00:00';
    if (el.recordStage) el.recordStage.dataset.recording = 'false';
    if (el.cardResult) {
      el.cardResult.hidden = true;
      el.cardResult.classList.remove('is-stale');
    }
    if (el.cardEmpty) el.cardEmpty.hidden = false;
    if (el.cardBadge) el.cardBadge.textContent = 'DRAFT';
    if (el.cardTitle) el.cardTitle.textContent = '';
    if (el.cardSummary) el.cardSummary.replaceChildren();
    if (el.cardTags) el.cardTags.replaceChildren();
    if (el.cardTranscript) el.cardTranscript.textContent = '';
    if (el.mdCode) el.mdCode.textContent = '';
    if (el.emailError) {
      el.emailError.hidden = true;
      el.emailError.textContent = '';
    }
    if (el.email) el.email.removeAttribute('aria-invalid');
    if (el.sendResult) {
      el.sendResult.hidden = true;
      el.sendResult.textContent = '';
      el.sendResult.classList.remove('is-error');
    }
    hideWebmailLinks();
    if (el.sendBtn) el.sendBtn.classList.remove('is-sending');
    if (!preserveEmail && el.email) el.email.value = '';
    if (!keepSupportNotice || state.canRecord) hideBrowserNote();
    updateCharCount();
    setPhase('idle');
    updateButtons();
  }

  async function finishMeetingRecording(capture) {
    setPhase('transcribing', '录音已结束，正在上传识别，请稍候…');
    if (el.transcript) el.transcript.placeholder = '正在识别…';
    try {
      await capture.queue;
      const merged = [];
      capture.results.forEach(part => {
        if (!Array.isArray(part)) return;
        for (const item of part) merged.push(item);
      });
      if (capture.failed > 0 && !merged.length) {
        throw new ApiError('语音识别失败，请改用快速模式重试。', 'ASR_FAILED');
      }
      const applied = applyMeetingTranscript(merged);
      if (applied) {
        const extra = splitMeetingDocuments(merged);
        if (extra) showToast(`识别完成，另存了 ${extra} 份后续文档。`);
      }
      state.isFinalizing = false;
      state.stopRequested = false;
      if (applied) {
        setPhase('ready', '识别完成，可以生成知识卡片。', '转写已就绪');
        showToast('会议录音已识别，点击「生成知识卡片」即可。');
        await saveCurrentDocument();
      } else {
        setPhase('ready', '这段录音没有识别到内容。', '没有识别到内容');
      }
    } catch (error) {
      state.isFinalizing = false;
      state.stopRequested = false;
      const message =
        error instanceof ApiError && error.code === 'ASR_NOT_CONFIGURED'
          ? '会议模式尚未配置语音识别，已保留录音时长，可改用快速模式重录。'
          : `识别失败：${(error && error.message) || '网络异常'}。可改用快速模式重录。`;
      setPhase('error', message);
      showToast(message, { error: true, duration: 5200 });
    } finally {
      if (el.transcript) {
        el.transcript.placeholder = '会议模式：录音结束后自动识别，识别结果会出现在这里。';
      }
      updateButtons();
    }
  }

  function buildLocalFallback(transcript, recordedAt, mode) {
    if (!window.VoiceCardLocal) return null;
    const card = window.VoiceCardLocal.buildCard({
      transcript,
      recordedAt,
      timeZone: getTimeZone(),
      durationSeconds: state.durationSeconds,
      mode,
      speakers: speakerNames(),
    });
    return {
      card,
      markdown: window.VoiceCardLocal.buildMarkdown(card),
    };
  }

  function selectedCardFormat() {
    const value = el.cardFormat ? el.cardFormat.value : 'markdown';
    return ['markdown', 'anki', 'zettel'].includes(value) ? value : 'markdown';
  }

  function cardContent(card, format) {
    if (format === 'anki' && window.VoiceCardFormats) {
      return window.VoiceCardFormats.buildExport(card, 'anki').content;
    }
    if (format === 'zettel' && window.VoiceCardFormats) {
      return window.VoiceCardFormats.buildExport(card, 'zettel').content;
    }
    return window.VoiceCardLocal ? window.VoiceCardLocal.buildMarkdown(card) : '';
  }

  function buildCardMarkdown(card) {
    if (window.VoiceCardLocal && window.VoiceCardLocal.buildMarkdown) {
      return window.VoiceCardLocal.buildMarkdown(card);
    }
    return `# ${card.title}\n\n${(card.summaryPoints || []).map(point => `- ${point}`).join('\n')}\n`;
  }

  function saveGeneratedCard() {
    if (!state.cardStore || !state.card) return;
    const record = {
      id: recordId(),
      title: state.card.title,
      format: state.card.format || 'markdown',
      content: state.markdown,
      summaryPoints: state.card.summaryPoints || [],
      notes: Array.isArray(state.card.notes) ? state.card.notes : undefined,
      cards: Array.isArray(state.card.cards) ? state.card.cards : undefined,
      tags: state.card.tags || [],
      recordedAtLabel: state.card.recordedAtLabel || '',
      durationSeconds: Math.min(3600, Math.max(0, Math.round(Number(state.card.durationSeconds) || 0))),
      createdAt: new Date().toISOString(),
    };
    try {
      const saved = state.cardStore.put(record);
      if (el.cardFeedback) {
        el.cardFeedback.textContent = saved
          ? '已保存到「我的卡片」。'
          : '卡片已存满 10 张，请先删除旧卡片再保存。';
      }
    } catch (error) {
      if (el.cardFeedback) el.cardFeedback.textContent = `卡片保存失败：${error.message}`;
    }
    renderCardLibrary();
  }

  const MAIL_BATCH_LIMIT = 10;

  function chunk(list, size) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }

  function cardPayload(record) {
    return {
      title: record.title,
      summaryPoints: record.summaryPoints || [],
      tags: record.tags || [],
      notes: Array.isArray(record.notes) ? record.notes : undefined,
      cards: Array.isArray(record.cards) ? record.cards : undefined,
      recordedAtLabel: record.recordedAtLabel || '',
      durationSeconds: record.durationSeconds || 0,
    };
  }

  function documentPayload(record) {
    return {
      name: record.name,
      content: record.transcript,
      recordedAtLabel: typeof record.recordedAt === 'string' ? record.recordedAt.slice(0, 10) : '',
    };
  }

  function syncSelectionWithStore() {
    const cardIds = new Set(state.cardStore ? state.cardStore.list().map(item => item.id) : []);
    const docIds = new Set(state.store ? state.store.list().map(item => item.id) : []);
    for (const id of Array.from(state.selectedCards)) if (!cardIds.has(id)) state.selectedCards.delete(id);
    for (const id of Array.from(state.selectedDocs)) if (!docIds.has(id)) state.selectedDocs.delete(id);
    updateMailSelection();
  }

  function updateMailSelection() {
    const cards = state.selectedCards.size;
    const docs = state.selectedDocs.size;
    const totalCards = state.cardStore ? state.cardStore.list().length : 0;
    const totalDocs = state.store ? state.store.list().length : 0;
    if (el.cardSelected) el.cardSelected.textContent = cards ? `已选 ${cards} 张` : '已选 0 张';
    if (el.docSelected) el.docSelected.textContent = docs ? `已选 ${docs} 份` : '已选 0 份';
    if (el.sendCards) el.sendCards.disabled = cards === 0 || state.storageBlocked;
    if (el.sendDocs) el.sendDocs.disabled = docs === 0 || state.storageBlocked;
    if (el.sendCards) el.sendCards.textContent = cards > 1 ? `发送 ${cards} 张卡片` : '发送邮件';
    if (el.sendDocs) el.sendDocs.textContent = docs > 1 ? `发送 ${docs} 份文档` : '发送邮件';
    if (el.selectAllCards) el.selectAllCards.setAttribute('aria-pressed', cards > 0 && cards === totalCards ? 'true' : 'false');
    if (el.selectAllDocs) el.selectAllDocs.setAttribute('aria-pressed', docs > 0 && docs === totalDocs ? 'true' : 'false');
    if (el.selectAllCards) el.selectAllCards.disabled = totalCards === 0;
    if (el.selectAllDocs) el.selectAllDocs.disabled = totalDocs === 0;
    if (el.emailHelp) {
      el.emailHelp.textContent = cards || docs
        ? `将发送${cards ? ` ${cards} 张卡片` : ''}${cards && docs ? '、' : ''}${docs ? `${docs} 份文档` : ''}；按格式分别打包。`
        : state.card
          ? '将发送当前卡片；附件格式已随卡片生成确定。'
          : '请先在「卡片」或「文档」勾选要发送的内容。';
    }
    updateSendButton();
  }

  function goToMailWithSelection(kind) {
    const count = kind === 'cards' ? state.selectedCards.size : state.selectedDocs.size;
    if (!count) {
      showToast(kind === 'cards' ? '请先勾选要发送的卡片。' : '请先勾选要发送的文档。', { error: true });
      return;
    }
    setScreen('mail');
    if (el.email) el.email.focus({ preventScroll: true });
  }

  function toggleSelection(kind, id, checked) {
    const set = kind === 'cards' ? state.selectedCards : state.selectedDocs;
    if (checked) set.add(id); else set.delete(id);
    const over = set.size > MAIL_BATCH_LIMIT;
    if (over) {
      set.delete(id);
      showToast(`每封邮件最多 ${MAIL_BATCH_LIMIT} 条内容，请分次发送。`, { error: true });
    }
    updateMailSelection();
    return !over;
  }

  function selectionPayloads() {
    const cards = state.cardStore ? state.cardStore.list().filter(item => state.selectedCards.has(item.id)) : [];
    const docs = state.store ? state.store.list().filter(item => state.selectedDocs.has(item.id)) : [];
    const groups = new Map();
    for (const card of cards) {
      const format = card.format || 'markdown';
      if (!groups.has(format)) groups.set(format, []);
      groups.get(format).push(card);
    }
    const jobs = [];
    for (const [format, list] of groups) {
      for (const part of chunk(list, MAIL_BATCH_LIMIT)) jobs.push({ label: `${part.length} 张卡片`, body: { cards: part.map(cardPayload), format } });
    }
    for (const part of chunk(docs, MAIL_BATCH_LIMIT)) {
      jobs.push({ label: `${part.length} 份文档`, body: { documents: part.map(documentPayload) } });
    }
    return { jobs, total: cards.length + docs.length };
  }

  async function postEmail(payload, signal) {
    const response = await fetch(apiUrl('/api/send-email'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    const data = await readJson(response);
    if (!response.ok || !data || !data.ok) {
      throw new ApiError(
        (data && data.error && data.error.message) || '邮件发送失败，请稍后重试。',
        data && data.error ? data.error.code : null,
      );
    }
    return data;
  }

  function renderCardLibrary() {
    if (!el.cardList || !state.cardStore) return;
    const items = state.cardStore.list();
    const cardLimit = Records && Records.limitOf ? Records.limitOf('cards').max : 10;
    if (el.cardCount) el.cardCount.textContent = `${items.length} / ${cardLimit}`;
    el.cardList.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'field-help';
      empty.textContent = '还没有保存的卡片。生成卡片后会自动保存在这里。';
      el.cardList.appendChild(empty);
      return;
    }
    const labels = { markdown: 'Markdown', anki: 'Anki', zettel: 'Zettelkasten' };
    items.forEach((record) => {
      const item = document.createElement('li');
      const pick = document.createElement('input');
      pick.type = 'checkbox';
      pick.className = 'select-box';
      pick.checked = state.selectedCards.has(record.id);
      pick.setAttribute('aria-label', `勾选卡片 ${record.title}`);
      pick.addEventListener('change', () => {
        if (!toggleSelection('cards', record.id, pick.checked)) pick.checked = false;
      });
      const head = document.createElement('strong');
      head.textContent = record.title;
      const meta = document.createElement('span');
      meta.className = 'card-meta';
      const chip = document.createElement('em');
      chip.className = 'format-chip';
      chip.dataset.format = record.format || 'markdown';
      chip.textContent = labels[record.format] || record.format;
      const stamp = document.createElement('span');
      stamp.className = 'card-stamp';
      stamp.textContent = record.recordedAtLabel || record.createdAt.slice(0, 10);
      meta.append(chip, stamp);
      const actions = document.createElement('span');
      actions.className = 'library-item-actions';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'text-button';
      open.textContent = '打开';
      open.addEventListener('click', () => openStoredCard(record));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'text-button';
      remove.textContent = '删除';
      remove.addEventListener('click', () => {
        try { state.cardStore.remove(record.id); renderCardLibrary(); }
        catch (error) { if (el.cardFeedback) el.cardFeedback.textContent = `删除失败：${error.message}`; }
      });
      actions.append(open, remove);
      item.append(pick, head, meta, actions);
      el.cardList.appendChild(item);
    });
    syncSelectionWithStore();
  }

  function openStoredCard(record) {
    state.card = {
      title: record.title,
      format: record.format,
      summaryPoints: record.summaryPoints || [],
      tags: record.tags || [],
      recordedAtLabel: record.recordedAtLabel || '',
      durationSeconds: record.durationSeconds || 0,
      transcript: '',
      mode: 'manual',
    };
    state.markdown = record.content || '';
    state.lastGeneratedTranscript = '';
    state.isDirty = false;
    renderCard();
    goToDocs('card');
  }

  function commitGeneratedCard(card, markdown, options = {}) {
    const { notice = '', automatic = false } = options;
    if (state.documentName) card.title = numberedCardTitle(card.title, state.documentName);
    const format = window.VoiceCardFormats && options.format ? options.format : 'markdown';
    card.format = format;
    state.card = card;
    state.markdown = cardContent(card, format) || markdown;
    state.lastGeneratedTranscript = el.transcript.value.trim();
    state.lastCardMode = card.mode;
    state.isDirty = false;
    state.aiConfigured = card.engine === 'ai';
    if (el.cardResult) el.cardResult.classList.remove('is-stale');
    if (state.canRecord) hideBrowserNote();
    renderCard();
    if (state.screen === 'home' || state.screen === 'record') goToDocs('card');
    setPhase(
      'ready',
      notice ||
        (state.staticMode || state.mailConfigured === false
          ? '卡片已生成，可复制或下载 Markdown，也可准备邮件草稿后自行发送。'
          : '卡片已生成。可以复制、下载 Markdown，或直接发送到邮箱。'),
    );
    if (window.matchMedia('(max-width: 1040px)').matches) {
      window.setTimeout(() => {
        if (el.cardPanel) el.cardPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    }
    if (automatic && !notice) showToast('知识卡片已生成。');
    if (state.store) saveCurrentDocument();
    saveGeneratedCard();
  }

  async function generateCard(options = {}) {
    const { automatic = false } = options;
    if (state.isGenerating || state.isSending || state.isFinalizing || state.isRecording || state.isStarting) return;
    const transcript = el.transcript.value.trim();
    if (!transcript) {
      setPhase('error', '没有可整理的转写内容。请先录制，或手动输入文字后再试。');
      el.transcript.focus();
      return;
    }
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
      setPhase('error', '转写内容过长，请缩短后再试。');
      return;
    }

    state.isGenerating = true;
    updateButtons();
    // 本地生成不依赖后端能力，避免能力检测挂起时卡片功能一起卡死。
    if (!state.localCardOnly) await state.configPromise;
    const mode = state.startedAt ? 'recording' : 'manual';
    const recordedAt =
      state.recordedAt ||
      (state.startedAt ? new Date(state.startedAt).toISOString() : new Date().toISOString());
    state.recordedAt = recordedAt;
    state.lastCardMode = mode;
    setPhase('generating');
    if (el.sendResult) {
      el.sendResult.hidden = true;
      el.sendResult.textContent = '';
      el.sendResult.classList.remove('is-error');
    }
    updateButtons();

    if (state.staticMode || state.localCardOnly) {
      const local = buildLocalFallback(transcript, recordedAt, mode);
      if (local) {
        state.isGenerating = false;
        commitGeneratedCard(local.card, local.markdown, {
          format: selectedCardFormat(),
          notice:
            state.mailConfigured === true
              ? '卡片已在浏览器本地生成，转写不会上传；发送时由云端邮件服务直接投递。'
              : '卡片已在浏览器本地生成，不会上传转写。可复制、下载 Markdown 或准备邮件草稿。',
          automatic,
        });
        updateButtons();
        return;
      }
    }

    if (state.requestController) state.requestController.abort();
    const controller = new AbortController();
    state.requestController = controller;
    const timeout = window.setTimeout(() => controller.abort(), API_TIMEOUT_MS);

    try {
      const requestBody = JSON.stringify({
          transcript,
          recordedAt,
          timeZone: getTimeZone(),
          durationSeconds: state.durationSeconds,
          mode,
          format: selectedCardFormat(),
          speakers: speakerNames(),
        });
      let response;
      let data;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        response = await fetch(apiUrl('/api/card'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: requestBody,
          signal: controller.signal,
        });
        data = await readJson(response);
        const retryable = !response.ok && response.status >= 500;
        if (!retryable || attempt === 1) break;
        await new Promise(resolve => window.setTimeout(resolve, 800));
      }
      if (!response.ok || !data || !data.ok) {
        throw new ApiError(
          (data && data.error && data.error.message) || '卡片生成服务暂时不可用，请稍后重试。',
        );
      }
      if (!data.card) {
        throw new ApiError('卡片生成结果不完整，请稍后重试。');
      }
      const markdown = data.markdown || buildCardMarkdown(data.card);

      commitGeneratedCard(data.card, markdown, {
        format: selectedCardFormat(),
        notice: data.notice
          ? `${data.notice} 卡片已生成，原始转录已完整保留。`
          : data.engine === 'ai'
            ? `已按 ${data.skill || 'knowledge-card'} 规范用大模型提炼，原始转录已完整保留。`
            : '',
        automatic,
      });
    } catch (error) {
      const local = buildLocalFallback(transcript, recordedAt, mode);
      if (local) {
        if (state.mailConfigured === true) {
          commitGeneratedCard(local.card, local.markdown, {
            format: selectedCardFormat(),
            notice: '卡片接口不可用，已切换为浏览器本地整理；邮件仍由云端服务直接投递。',
            automatic,
          });
        } else {
          activateStaticMode(
            '服务端卡片接口不可用，已切换为浏览器本地整理。可下载 Markdown 或准备邮件草稿。',
          );
          commitGeneratedCard(local.card, local.markdown, {
            notice: '服务端暂不可用，卡片已在浏览器本地生成。可下载 Markdown 或准备邮件草稿。',
            automatic,
          });
        }
        showToast('已切换为浏览器本地整理。', { duration: 4200 });
      } else {
        const message =
          error && error.name === 'AbortError'
            ? '生成超时了，请检查网络后重试。转写内容仍保留在页面中。'
            : error instanceof ApiError
              ? error.message
              : '无法连接卡片服务，请检查网络后重试。转写内容仍保留在页面中。';
        state.isDirty = el.transcript.value.trim() !== state.lastGeneratedTranscript;
        if (el.cardResult) el.cardResult.classList.toggle('is-stale', state.isDirty);
        setPhase('error', message);
        showToast(message, { error: true, duration: 5000 });
      }
    } finally {
      window.clearTimeout(timeout);
      state.isGenerating = false;
      if (state.requestController === controller) state.requestController = null;
      updateButtons();
    }
  }

  function formatRows(card) {
    if (Array.isArray(card.cards) && card.cards.length) {
      return card.cards.map(item => ({ label: '问', text: item.front, note: `答：${item.back}` }));
    }
    if (Array.isArray(card.notes) && card.notes.length) {
      return card.notes.map(item => ({
        label: '笔记',
        text: item.title,
        note: `${item.claim}${item.links && item.links.length ? `（关联：${item.links.join('、')}）` : ''}`,
      }));
    }
    const points = Array.isArray(card.summaryPoints) && card.summaryPoints.length ? card.summaryPoints : ['暂无摘要要点。'];
    return points.map(point => ({ label: '', text: point }));
  }

  function renderCard() {
    const card = state.card;
    if (!card) return;
    if (el.cardEmpty) el.cardEmpty.hidden = true;
    if (el.cardResult) el.cardResult.hidden = false;
    if (el.cardTitle) el.cardTitle.textContent = card.title || '未命名知识卡片';
    if (el.cardEngine) {
      el.cardEngine.textContent = card.engine === 'ai' ? (card.partial ? 'AI 整理（简化）' : 'AI 整理') : '本地抽取整理';
      el.cardEngine.title =
        card.engine === 'ai'
          ? '由站点配置的 AI 模型整理'
          : 'AI 未配置或暂时不可用，已使用本地规则抽取';
    }
    if (el.cardMode) {
      const formatLabel = { markdown: 'Markdown', anki: 'Anki', zettel: 'Zettelkasten' }[card.format] || 'Markdown';
      el.cardMode.textContent = `${card.mode === 'manual' ? '手动录入' : '录音'} · ${formatLabel}`;
    }
    if (el.exportHint) {
      const formatLabel = { markdown: 'Markdown', anki: 'Anki 卡片', zettel: 'Zettelkasten 笔记' }[card.format] || 'Markdown';
      el.exportHint.textContent = `本卡格式：${formatLabel}（生成时确定）。`;
    }
    if (el.cardRecordedAt) {
      el.cardRecordedAt.textContent = `${card.mode === 'manual' ? '录入时间' : '录制时间'}：${
        card.recordedAtLabel || ''
      }`;
      el.cardRecordedAt.title = card.timeZone || '';
    }
    if (el.cardDuration) {
      el.cardDuration.textContent =
        card.mode === 'manual' || !card.durationSeconds
          ? '未计时'
          : `时长 ${formatDuration(card.durationSeconds)}`;
    }
    if (el.cardTags) {
      el.cardTags.replaceChildren();
      for (const tag of card.tags || []) {
        const span = document.createElement('span');
        span.textContent = `#${tag}`;
        el.cardTags.appendChild(span);
      }
    }
    if (el.cardSummary) {
      el.cardSummary.replaceChildren();
      const rows = formatRows(card);
      for (const row of rows) {
        const li = document.createElement('li');
        if (row.label) {
          const tag = document.createElement('em');
          tag.className = 'row-label';
          tag.textContent = row.label;
          li.appendChild(tag);
        }
        li.appendChild(document.createTextNode(row.text));
        if (row.note) {
          const note = document.createElement('span');
          note.className = 'row-note';
          note.textContent = row.note;
          li.appendChild(note);
        }
        el.cardSummary.appendChild(li);
      }
    }
    if (el.cardTranscript) {
      el.cardTranscript.textContent = card.transcript || '';
    }
    if (el.cardTranscriptCount) {
      el.cardTranscriptCount.textContent = `${(card.transcript || '').length} 字`;
    }
    if (el.mdCode) el.mdCode.textContent = state.markdown;
    if (el.cardBadge) el.cardBadge.textContent = 'READY';
    if (el.sendResult) {
      el.sendResult.hidden = true;
      el.sendResult.textContent = '';
      el.sendResult.classList.remove('is-error');
    }
    hideWebmailLinks();
    updateButtons();
  }

  function getTimeZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }

  async function readJson(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  class ApiError extends Error {
    constructor(message, code) {
      super(message);
      this.name = 'ApiError';
      this.code = code || null;
    }
  }

  function buildMailClientBody(card) {
    const label = card.recordedAtLabel || '';
    const points = (card.summaryPoints || []).slice(0, 4);

    const lines = [
      card.title,
      '',
      `${card.mode === 'manual' ? '录入时间' : '录制时间'}：${label}`,
      '',
      '摘要要点：',
      ...points.map((point) => `• ${point}`),
      '',
      '仅含知识卡片，不包含原始转写。',
      '',
      '—— 音传文',
    ];
    return lines.join('\n').slice(0, 1900);
  }

  function sendViaMailClient(email) {
    clearEmailError();
    if (!state.card || !state.markdown) {
      const message = '卡片内容尚未准备好，请先生成卡片。';
      setEmailError(message);
      setPhase('error', message);
      return;
    }
    try {
      const subject = `【知识卡片】${state.card.title}`.slice(0, 140);
      const body = buildMailClientBody(state.card);
      const mailto = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(
        subject,
      )}&body=${encodeURIComponent(body)}`;

      showWebmailLinks(email, subject, body);
      if (el.mailClientLink) el.mailClientLink.href = mailto;
      setPhase('mailclient', `已为 ${email} 准备知识卡片草稿，尚未发送。可选择邮件应用或网页邮箱继续。`);
      showSendResult(
        '草稿已准备，尚未发送；仅包含知识卡片摘要，不含原始转写。可复制正文到自己的邮箱发送。存储空间会保留，只有打包直发成功后才自动清空。',
        false,
      );
      showToast('草稿已准备，请选择下方的邮件发送方式。');
    } catch {
      state.isSending = false;
      const message = '无法准备邮件，请下载 Markdown 后手动发送。';
      setPhase('error', message);
      showSendResult(message, true);
      updateButtons();
    }
  }

  async function sendSelection(email, selection) {
    if (state.staticMode || state.mailConfigured === false) {
      setEmailError('当前未连接邮件服务，勾选的内容需要可用邮件服务才能打包发送。');
      setPhase('error', '当前未连接邮件服务，可先下载内容后手动发送。');
      return;
    }
    if (!state.packageSupported) {
      showSendResult('邮件服务尚未更新到新版，无法打包发送勾选内容。', true);
      return;
    }
    clearEmailError();
    hideWebmailLinks();
    state.isSending = true;
    state.isGenerating = false;
    setPhase('sending');
    if (el.sendResult) {
      el.sendResult.hidden = true;
      el.sendResult.textContent = '';
      el.sendResult.classList.remove('is-error');
    }
    updateButtons();
    let sent = 0;
    try {
      for (const job of selection.jobs) {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), MAIL_TIMEOUT_MS);
        try {
          await postEmail({ to: email, ...job.body }, controller.signal);
          sent += 1;
        } finally {
          window.clearTimeout(timer);
        }
      }
      state.selectedCards.clear();
      state.selectedDocs.clear();
      renderCardLibrary();
      renderLibrary();
      setPhase('success', `已发送 ${selection.total} 条内容至 ${email}。`);
      showSendResult(`已发送 ${selection.total} 条内容至 ${email}（共 ${sent} 封邮件，按格式分别打包）。`, false);
      showToast('邮件已发送，请查收。');
      if (el.cardBadge) el.cardBadge.textContent = 'SENT';
    } catch (error) {
      if (error instanceof ApiError && error.code === 'MAIL_NOT_CONFIGURED') {
        activateStaticMode('服务端邮件未配置，暂时无法打包发送勾选内容。');
        setPhase('ready', '服务端邮件未配置，已切换为邮件客户端模式。');
        return;
      }
      const message = error && error.name === 'AbortError'
        ? '邮件发送超时，暂时无法确认是否已投递。请先检查收件箱，避免重复发送。'
        : error instanceof ApiError
          ? error.message
          : '邮件发送失败：无法连接邮件服务。请检查网络后重试。';
      setPhase('error', message);
      showSendResult(message, true);
      showToast(message, { error: true, duration: 5200 });
    } finally {
      state.isSending = false;
      updateButtons();
    }
  }

  async function handleEmailSubmit(event) {
    event.preventDefault();
    if (state.isSending || state.isGenerating || !state.configLoaded) return;
    const email = el.email.value.trim();
    if (!isValidEmail(email)) {
      setEmailError('请输入格式正确的邮箱地址，例如 name@example.com。');
      setPhase('error', '邮箱格式不正确，请检查后重新输入。');
      el.email.focus();
      return;
    }
    const selection = selectionPayloads();
    if (selection.total) {
      await sendSelection(email, selection);
      return;
    }
    if (!state.card) return;
    if (state.isDirty) {
      const message = '转写内容已修改，请先重新整理卡片再发送。';
      setEmailError(message);
      setPhase('ready', message);
      return;
    }
    if (state.staticMode || state.mailConfigured === false) {
      sendViaMailClient(email);
      return;
    }

    if (!state.packageSupported) {
      showSendResult('邮件服务尚未更新到新版，记录已保留。请在新版服务部署后重试。', true);
      return;
    }
    clearEmailError();
    hideWebmailLinks();
    state.isSending = true;
    setPhase('sending');
    if (el.sendResult) {
      el.sendResult.hidden = true;
      el.sendResult.textContent = '';
      el.sendResult.classList.remove('is-error');
    }
    updateButtons();

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), MAIL_TIMEOUT_MS);

    try {
      const response = await fetch(apiUrl('/api/send-email'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ to: email, cards: [mailCard(state.card)], format: (state.card && state.card.format) || 'markdown' }),
        signal: controller.signal,
      });
      const data = await readJson(response);
      if (!response.ok || !data || !data.ok) {
        throw new ApiError(
          (data && data.error && data.error.message) || '邮件发送失败，请稍后重试。',
          data && data.error ? data.error.code : null,
        );
      }
      setPhase('success', `知识卡片已发送至 ${email}。ZIP 附件仅含知识卡片，不含原始转写。`);
      showSendResult(
        `已发送至 ${email}。ZIP 附件仅含当前知识卡片。存储空间保留；打包发送成功后会全部清空。`,
        false,
      );
      hideWebmailLinks();
      showToast('邮件已发送，请查收。');
      if (el.cardBadge) el.cardBadge.textContent = 'SENT';
    } catch (error) {
      if (error instanceof ApiError && error.code === 'MAIL_NOT_CONFIGURED') {
        activateStaticMode(
          '服务端邮件未配置，可准备邮件草稿。请下载 Markdown 并在自己的邮箱中附加后发送。',
        );
        setPhase('ready', '服务端邮件未配置，已切换为邮件客户端模式。');
        state.isSending = false;
        updateButtons();
        sendViaMailClient(email);
        return;
      }
      const message =
        error && error.name === 'AbortError'
          ? '邮件发送超时，暂时无法确认是否已投递。请先检查收件箱，避免重复发送。'
          : error instanceof ApiError
            ? error.message
            : '邮件发送失败：无法连接邮件服务。请检查网络后重试，或复制/下载 Markdown 在自己的邮箱中发送。';
      setPhase('error', message);
      showSendResult(message, true);
      showToast(message, { error: true, duration: 5200 });
    } finally {
      window.clearTimeout(timeout);
      state.isSending = false;
      updateButtons();
      if (state.phase === 'error' && state.card) {
        if (el.cardBadge) el.cardBadge.textContent = 'READY';
      }
    }
  }

  function isValidEmail(value) {
    const email = String(value || '').trim();
    if (!email || email.length > 254 || email.includes('..')) return false;
    const parts = email.split('@');
    if (parts.length !== 2) return false;
    const [local, domain] = parts;
    if (!local || local.length > 64 || !domain) return false;
    if (domain.startsWith('-') || domain.endsWith('-')) return false;
    return EMAIL_PATTERN.test(email);
  }

  function setEmailError(message) {
    if (!el.emailError) return;
    el.emailError.textContent = message;
    el.emailError.hidden = false;
    if (el.email) el.email.setAttribute('aria-invalid', 'true');
  }

  function clearEmailError() {
    if (!el.emailError) return;
    el.emailError.textContent = '';
    el.emailError.hidden = true;
    if (el.email) el.email.removeAttribute('aria-invalid');
  }

  function showSendResult(message, isError) {
    if (!el.sendResult) return;
    el.sendResult.textContent = message;
    el.sendResult.hidden = false;
    el.sendResult.classList.toggle('is-error', Boolean(isError));
  }

  function hideWebmailLinks() {
    if (!el.webmailLinks) return;
    state.mailDraft = null;
    el.webmailLinks.hidden = true;
    if (el.gmailLink) el.gmailLink.href = '#';
    if (el.outlookLink) el.outlookLink.href = '#';
    if (el.mailClientLink) el.mailClientLink.href = '#';
  }

  function showWebmailLinks(email, subject, body) {
    if (!el.webmailLinks || !el.gmailLink || !el.outlookLink) return;
    state.mailDraft = { subject, body };
    const to = encodeURIComponent(email);
    const su = encodeURIComponent(subject);
    const encodedBody = encodeURIComponent(body);
    el.gmailLink.href = `https://mail.google.com/mail/?view=cm&fs=1&tf=1&to=${to}&su=${su}&body=${encodedBody}`;
    el.outlookLink.href = `https://outlook.live.com/mail/0/deeplink/compose?to=${to}&subject=${su}&body=${encodedBody}`;
    el.webmailLinks.hidden = false;
  }

  async function copyMailDraft() {
    if (!state.mailDraft) return;
    const text = `${state.mailDraft.subject}\n\n${state.mailDraft.body}`;
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const helper = document.createElement('textarea');
      helper.className = 'clipboard-helper';
      helper.value = text;
      helper.setAttribute('readonly', 'readonly');
      document.body.appendChild(helper);
      helper.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      helper.remove();
    }
    showToast(copied ? '邮件正文已复制，可粘贴到任意网页邮箱。' : '复制失败，请手动选择正文。', {
      error: !copied,
    });
  }

  const EXPORT_HINTS = {
    markdown: '标准 Markdown，带 YAML front matter，可直接归档到笔记库。',
    anki: 'Anki 导入文件（.txt，制表符分隔）。在 Anki 中选择「文件 → 导入」，保留标签列即可。',
    zettel: 'Obsidian / Logseq 可用的原子笔记，含唯一 ID、标签与关联建议。',
  };

  function readStoredFormat() {
    try {
      const value = window.localStorage.getItem(FORMAT_KEY);
      return FORMATS.includes(value) ? value : 'markdown';
    } catch {
      return 'markdown';
    }
  }

  function persistFormat(format) {
    try {
      window.localStorage.setItem(FORMAT_KEY, format);
    } catch {
      // 隐私模式下写入失败时仅本次会话生效。
    }
  }

  function setExportFormat(format, options = {}) {
    state.exportFormat = FORMATS.includes(format) ? format : 'markdown';
    if (options.persist !== false) persistFormat(state.exportFormat);
    if (el.exportFormat && el.exportFormat.value !== state.exportFormat) el.exportFormat.value = state.exportFormat;
    updateExportControls();
    updateButtons();
  }

  function currentExport() {
    const format = (state.card && state.card.format) || 'markdown';
    if (Formats && state.card) return Formats.buildExport(state.card, format, state.markdown);
    return {
      format: 'markdown',
      label: 'Markdown',
      content: state.markdown || '',
      filename: state.card ? buildFilename(state.card) : 'knowledge-card.md',
      mime: 'text/markdown;charset=utf-8',
    };
  }

  function updateSendButton() {
    if (!el.sendBtn) return;
    const busy = state.isSending || state.isGenerating;
    const hasSelection = state.selectedCards.size + state.selectedDocs.size > 0;
    el.sendBtn.disabled = hasSelection
      ? busy || !state.configLoaded
      : !state.card || busy || !state.configLoaded || state.isDirty || !state.lastGeneratedTranscript;
    el.sendBtn.setAttribute('aria-busy', state.isSending ? 'true' : 'false');
    el.sendBtn.classList.toggle('is-sending', state.isSending);
    const total = state.selectedCards.size + state.selectedDocs.size;
    el.sendBtn.title = hasSelection ? '发送已勾选的内容' : state.card ? '发送当前卡片' : '请先到「卡片」或「文档」勾选要发送的内容';
    const label = el.sendBtn.querySelector('.send-label');
    if (label) {
      label.textContent = state.isSending
        ? '处理中…'
        : !state.configLoaded
          ? '检测邮件能力…'
          : state.staticMode || state.mailConfigured === false
            ? '准备邮件草稿'
            : total > 0
              ? `发送 ${total} 条内容`
              : '发送到邮箱';
    }
  }

  function updateExportControls() {
    const format = (state.card && state.card.format) || 'markdown';
    const labels = {
      markdown: { copy: '复制 Markdown', download: '下载 .md' },
      anki: { copy: '复制 Anki 卡片', download: '下载 .txt' },
      zettel: { copy: '复制 Zettelkasten', download: '下载 .md' },
    }[format] || { copy: '复制 Markdown', download: '下载 .md' };
    if (el.copyMdLabel) el.copyMdLabel.textContent = labels.copy;
    if (el.downloadMdLabel) el.downloadMdLabel.textContent = labels.download;
  }

  async function writeClipboard(text) {
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const helper = document.createElement('textarea');
      helper.className = 'clipboard-helper';
      helper.value = text;
      helper.setAttribute('readonly', 'readonly');
      document.body.appendChild(helper);
      helper.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      helper.remove();
    }
    return copied;
  }

  function downloadBlob(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copyMarkdown() {
    const preview = currentExport();
    if (preview.bytes) {
      showToast('该卡片有多条笔记，请使用「下载」获取 ZIP 包。', { error: true });
      return;
    }
    const payload = currentExport();
    if (!payload.content || state.isDirty || state.isGenerating) return;
    const copied = await writeClipboard(payload.content);
    if (copied) {
      showToast(payload.label + ' 已复制到剪贴板。');
    } else {
      showToast('复制失败，请展开 Markdown 预览手动选择文本。', { error: true });
    }
  }

  function downloadMarkdown() {
    const payload = currentExport();
    if (!state.card || state.isDirty || state.isGenerating) return;
    if (!payload.content && !payload.bytes) return;
    downloadBlob(payload.bytes || payload.content, payload.filename, payload.mime);
    const suffix = payload.bytes && payload.fileCount ? `（${payload.fileCount} 个文件打包）` : '';
    showToast(payload.label + ' 文件已开始下载' + suffix + '。');
  }

  function storedCards() {
    if (!state.store) return [];
    return state.store.list().map((record) => {
      const card = record.card || window.VoiceCardLocal.buildCard({
        ...record, mode: 'manual', timeZone: getTimeZone(),
      });
      return { ...card, title: numberedCardTitle(card.title, record.name) };
    }).filter(Boolean);
  }

  function currentLibraryExport() {
    if (!Formats) return null;
    return Formats.buildBatch(storedCards(), state.exportFormat);
  }

  function downloadLibraryExport() {
    const payload = currentLibraryExport();
    const target = el.storageFeedback;
    if (!payload) { if (target) target.textContent = '存储空间里还没有可导出的知识卡片。'; return; }
    downloadBlob(payload.content, payload.filename, payload.mime);
    if (target) target.textContent = `已导出 ${payload.count} 张卡片（${payload.label}）。`;
  }

  async function copyLibraryExport() {
    const payload = currentLibraryExport();
    const target = el.storageFeedback;
    if (!payload) { if (target) target.textContent = '存储空间里还没有可导出的知识卡片。'; return; }
    const copied = await writeClipboard(payload.content);
    if (target) {
      target.textContent = copied
        ? `已复制 ${payload.count} 张卡片（${payload.label}）。`
        : '复制失败，请改用下载。';
    }
  }

  function updateLibraryExportHint() {
    if (!el.libraryExportHint) return;
    const format = state.exportFormat;
    el.libraryExportHint.textContent = {
      markdown: '把全部已保存卡片合并为一个 Markdown 文件（含要点与原始转录），便于归档。',
      anki: '合并为一份 Anki 导入文件（.txt，制表符分隔），每张卡片含总览卡与要点卡。',
      zettel: '合并为多条 Zettelkasten 原子笔记，用「下一张卡片」注释分隔，可拆分后放入 Obsidian。',
    }[format] || '';
  }

  function buildFilename(card) {
    const date = new Date(card.recordedAt || Date.now());
    const safeDate = Number.isNaN(date.getTime())
      ? new Date().toISOString().slice(0, 10)
      : date.toISOString().slice(0, 10);
    const hh = String(date.getUTCHours()).padStart(2, '0');
    const mm = String(date.getUTCMinutes()).padStart(2, '0');
    const suffix = (state.documentName.match(/ - (\d+)$/) || [])[1] || '01';
    return `knowledge-card-${safeDate}-${hh}${mm}-${suffix}.md`;
  }

  function handleClear() {
    if (state.isRecording || state.isStarting) return;
    if (!state.card && !el.transcript.value.trim()) return;
    const ok = window.confirm('确定清空当前转写和知识卡片吗？此操作无法撤销。');
    if (!ok) return;
    resetSession({ preserveEmail: true, keepSupportNotice: true });
    showToast('已清空当前内容。');
    el.transcript.focus();
  }

  function bindEvents() {
    bindLibraryEvents();
    el.startBtn.addEventListener('click', startRecording);
    el.stopBtn.addEventListener('click', () => stopRecording({ auto: false }));
    el.generateBtn.addEventListener('click', () => generateCard({ automatic: false }));
    if (el.generateMinutesBtn) el.generateMinutesBtn.addEventListener('click', generateMinutesFromCurrent);
    el.regenBtn.addEventListener('click', () => generateCard({ automatic: false }));
    el.transcript.addEventListener('input', handleTranscriptInput);
    el.clearBtn.addEventListener('click', handleClear);
    el.copyMd.addEventListener('click', copyMarkdown);
    if (el.exportFormat) el.exportFormat.addEventListener('change', () => setExportFormat(el.exportFormat.value));
    el.downloadMd.addEventListener('click', downloadMarkdown);
    if (el.copyMail) el.copyMail.addEventListener('click', copyMailDraft);
    if (el.mailRetry) el.mailRetry.addEventListener('click', retryConfigSoon);
    if (el.homeGoRecord) el.homeGoRecord.addEventListener('click', () => setScreen('record'));
    if (el.homeGoCard) el.homeGoCard.addEventListener('click', () => goToDocs('card'));
    if (el.modeFast) el.modeFast.addEventListener('click', () => { if (!state.isRecording) setRecordingMode('fast'); });
    if (el.modeMeeting) el.modeMeeting.addEventListener('click', () => { if (!state.isRecording) setRecordingMode('meeting'); });
    if (el.addSpeaker) el.addSpeaker.addEventListener('click', addSpeaker);
    if (el.renameSpeaker && el.speakerRenameField && el.speakerRenameInput) {
      el.renameSpeaker.addEventListener('click', () => {
        const speaker = activeSpeaker();
        if (!speaker) return;
        el.speakerRenameField.hidden = false;
        el.speakerRenameInput.value = speaker.name;
        el.speakerRenameInput.focus();
        el.speakerRenameInput.select();
      });
      const saveName = () => {
        if (renameActiveSpeaker(el.speakerRenameInput.value)) {
          el.speakerRenameField.hidden = true;
        }
      };
      if (el.speakerRenameSave) el.speakerRenameSave.addEventListener('click', saveName);
      el.speakerRenameInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); saveName(); }
        if (event.key === 'Escape') { el.speakerRenameField.hidden = true; }
      });
    }
    el.emailForm.addEventListener('submit', handleEmailSubmit);
    if (el.clearCards) {
      el.clearCards.addEventListener('click', () => {
        if (!state.cardStore) return;
        try {
          state.cardStore.clear();
          state.selectedCards.clear();
          renderCardLibrary();
          if (el.cardFeedback) el.cardFeedback.textContent = '已清空全部卡片。';
        } catch (error) {
          if (el.cardFeedback) el.cardFeedback.textContent = `清空失败：${error.message}`;
        }
      });
    }
    if (el.selectAllCards && el.sendCards) {
      el.selectAllCards.addEventListener('click', () => {
        const items = state.cardStore ? state.cardStore.list() : [];
        const allSelected = items.length > 0 && items.every(item => state.selectedCards.has(item.id));
        state.selectedCards.clear();
        if (!allSelected) {
          for (const item of items.slice(0, MAIL_BATCH_LIMIT)) state.selectedCards.add(item.id);
        }
        renderCardLibrary();
      });
      el.sendCards.addEventListener('click', () => goToMailWithSelection('cards'));
    }
    if (el.selectAllDocs && el.sendDocs) {
      el.selectAllDocs.addEventListener('click', () => {
        const items = state.store ? state.store.list() : [];
        const allSelected = items.length > 0 && items.every(item => state.selectedDocs.has(item.id));
        state.selectedDocs.clear();
        if (!allSelected) {
          for (const item of items.slice(0, MAIL_BATCH_LIMIT)) state.selectedDocs.add(item.id);
        }
        renderLibrary();
      });
      el.sendDocs.addEventListener('click', () => goToMailWithSelection('docs'));
    }

    el.email.addEventListener('input', () => {
      clearEmailError();
      hideWebmailLinks();
      if (el.sendResult && !el.sendResult.hidden && !state.isSending) {
        el.sendResult.hidden = true;
        el.sendResult.textContent = '';
      }
      if (state.card && ['error', 'success', 'mailclient'].includes(state.phase)) {
        setPhase('ready', '修改邮箱后可直接发送卡片。');
      }
    });
    el.email.addEventListener('blur', () => {
      const value = el.email.value.trim();
      if (value && !isValidEmail(value)) {
        setEmailError('请输入格式正确的邮箱地址，例如 name@example.com。');
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && state.isStarting) state.stopRequested = true;
      if (document.hidden && state.isRecording) {
        stopRecording({
          auto: true,
          reason: '页面切换到后台，已自动结束录制。',
        });
      }
    });

    window.addEventListener('pagehide', () => {
      state.stopRequested = true;
      if (state.segments) {
        state.segments.finish(Date.now(), state.interimTranscript);
        state.segments = null;
      } else if (!state.isSending && !state.pendingRecord && state.store && !state.storageBlocked) {
        const record = currentRecord();
        if (record) {
          try { state.store.put(record); } catch { /* Preserve existing storage if the tab is closing. */ }
        }
      }
      window.clearInterval(state.timerId);
      window.clearTimeout(state.finalizeTimer);
      window.clearTimeout(state.recognitionRestartTimer);
      stopAudioMeter();
      stopMediaTracks();
      if (state.recognition) {
        try {
          state.recognition.abort();
        } catch {
          // Already closed.
        }
      }
    });
    window.addEventListener('beforeunload', (event) => {
      if (!el.transcript.value.trim() && !state.card && !state.isRecording) return;
      event.preventDefault();
      event.returnValue = '';
    });
  }

  function makeDocumentName() {
    const now = new Date();
    return `录音文档 ${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${now.toLocaleTimeString('zh-CN', { hour12: false })}.${String(now.getMilliseconds()).padStart(3, '0')}`;
  }

  function numberedCardTitle(title, documentName) {
    const sequence = (documentName.match(/ - (\d+)$/) || [])[1] || '01';
    return `${String(title || '知识卡片').replace(/ - \d+$/, '').slice(0, 70)} - ${sequence}`;
  }

  function recordId() {
    return window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function storageError(error) {
    state.storageBlocked = true;
    const message = error && error.message && /另一个|格式异常/.test(error.message) ? error.message : '本机存储不可用或空间不足。内容仍保留在页面，请下载后再刷新；暂时无法继续录制。';
    if (el.storageFeedback) el.storageFeedback.textContent = message;
    showToast(message, { error: true, duration: 8000 });
    updateButtons();
  }

  // ---- 会议纪要 ----
  const MINUTES_MAX_INPUT = 200000;
  const MINUTES_API_TIMEOUT_MS = 180000;

  function formatDateTimeLabel(iso, zone) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: zone || getTimeZone(),
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(date).replace(/\//g, '-');
    } catch {
      return date.toISOString().slice(0, 16).replace('T', ' ');
    }
  }

  function minutesSources() {
    const list = [];
    const current = el.transcript ? el.transcript.value.trim() : '';
    if (current) {
      list.push({
        id: '__current__',
        name: '当前转写',
        transcript: current,
        recordedAt: state.recordedAt || new Date().toISOString(),
        durationSeconds: state.durationSeconds || 0,
        isCurrent: true,
      });
    }
    const docs = state.store ? state.store.list() : [];
    const sorted = docs.slice().sort((a, b) => new Date(a.recordedAt || 0) - new Date(b.recordedAt || 0));
    return list.concat(sorted);
  }

  function renderMinutesSources() {
    if (!el.minutesSourceList) return;
    const sources = minutesSources();
    const known = new Set(sources.map(item => item.id));
    for (const id of Array.from(state.selectedMinutesSources)) {
      if (!known.has(id)) state.selectedMinutesSources.delete(id);
    }
    el.minutesSourceList.replaceChildren();
    if (!sources.length) {
      const item = document.createElement('li');
      item.className = 'field-help';
      item.textContent = '还没有可整理的转写。先在「录音」页录制，或粘贴文字后生成文档。';
      el.minutesSourceList.appendChild(item);
      updateMinutesButtons();
      return;
    }
    sources.forEach(source => {
      const item = document.createElement('li');
      item.className = 'library-entry';
      const pick = document.createElement('input');
      pick.type = 'checkbox';
      pick.className = 'select-box';
      pick.checked = state.selectedMinutesSources.has(source.id);
      pick.setAttribute('aria-label', `选择转写 ${source.name}`);
      pick.addEventListener('change', () => {
        if (pick.checked) state.selectedMinutesSources.add(source.id);
        else state.selectedMinutesSources.delete(source.id);
        updateMinutesButtons();
      });
      const title = document.createElement('h3');
      title.textContent = source.isCurrent ? `当前转写（${source.transcript.length.toLocaleString('zh-CN')} 字）` : displayDocumentName(source.name);
      const meta = document.createElement('p');
      const when = formatDateTimeLabel(source.recordedAt, getTimeZone());
      meta.textContent = [
        `${source.transcript.length.toLocaleString('zh-CN')} 字`,
        source.durationSeconds ? formatDuration(source.durationSeconds) : '',
        when,
      ].filter(Boolean).join(' · ');
      item.append(pick, title, meta);
      el.minutesSourceList.appendChild(item);
    });
    updateMinutesButtons();
  }

  function selectedMinutesBundle() {
    const chosen = minutesSources().filter(source => state.selectedMinutesSources.has(source.id));
    if (!chosen.length) return null;
    const transcript = chosen.map(source => source.transcript.trim()).filter(Boolean).join('\n\n');
    const speakers = new Set();
    for (const match of transcript.matchAll(/^([^：:\n]{1,12})[：:]/gm)) {
      const name = match[1].trim();
      if (name) speakers.add(name);
    }
    return {
      transcript,
      sources: chosen,
      recordedAt: chosen[0].recordedAt || new Date().toISOString(),
      durationSeconds: chosen.reduce((sum, source) => sum + (Number(source.durationSeconds) || 0), 0),
      speakers: Array.from(speakers).slice(0, 8),
    };
  }

  function updateMinutesButtons() {
    if (!el.generateMinutes) return;
    const bundle = selectedMinutesBundle();
    const busy = state.minutesBusy || libraryBusy();
    el.generateMinutes.disabled = busy || !bundle || !bundle.transcript.trim();
    if (el.minutesSourceAll) {
      const sources = minutesSources();
      const all = sources.length > 0 && sources.every(source => state.selectedMinutesSources.has(source.id));
      el.minutesSourceAll.setAttribute('aria-pressed', all ? 'true' : 'false');
      el.minutesSourceAll.disabled = busy || sources.length === 0;
      el.minutesSourceAll.textContent = all ? '取消全选' : '全选';
    }
    if (el.minutesSourceCount) {
      const count = bundle ? bundle.sources.length : 0;
      const chars = bundle ? bundle.transcript.length : 0;
      el.minutesSourceCount.textContent = `已选 ${count} 份 · ${chars.toLocaleString('zh-CN')} 字`;
    }
    if (el.minutesCopy) el.minutesCopy.disabled = !state.minutesRecord;
    if (el.minutesDownload) el.minutesDownload.disabled = !state.minutesRecord;
    if (el.minutesMail) el.minutesMail.disabled = !state.minutesRecord;
  }

  function minutesFeedback(message, options = {}) {
    if (!el.minutesFeedback) return;
    el.minutesFeedback.textContent = message || '';
    el.minutesFeedback.classList.toggle('is-error', Boolean(options.error));
  }

  function minutesEngineLabel(engine) {
    return engine === 'ai' ? 'AI 提炼' : '本地提炼';
  }

  function renderMinutesBody(minutes) {
    const body = el.minutesPreviewBody;
    body.replaceChildren();
    if (!minutes) return;
    if (minutes.overview) {
      const heading = document.createElement('h4');
      heading.textContent = '一句话结论';
      const paragraph = document.createElement('p');
      paragraph.textContent = minutes.overview;
      body.append(heading, paragraph);
    }
    if ((minutes.topics || []).length) {
      const heading = document.createElement('h4');
      heading.textContent = '分议题要点';
      body.appendChild(heading);
      minutes.topics.forEach((topic, index) => {
        const title = document.createElement('p');
        title.className = 'minutes-topic-title';
        title.textContent = `${index + 1}. ${topic.heading}`;
        const list = document.createElement('ul');
        for (const point of topic.points || []) {
          const item = document.createElement('li');
          item.textContent = point;
          list.appendChild(item);
        }
        body.append(title, list);
      });
    }
    if ((minutes.decisions || []).length) {
      const heading = document.createElement('h4');
      heading.textContent = '决议';
      const list = document.createElement('ul');
      for (const item of minutes.decisions) {
        const li = document.createElement('li');
        li.textContent = item;
        list.appendChild(li);
      }
      body.append(heading, list);
    }
    if ((minutes.todos || []).length) {
      const heading = document.createElement('h4');
      heading.textContent = '待办';
      const table = document.createElement('table');
      const head = document.createElement('tr');
      for (const label of ['负责人', '事项', '期限']) {
        const th = document.createElement('th');
        th.textContent = label;
        head.appendChild(th);
      }
      table.appendChild(head);
      for (const todo of minutes.todos) {
        const row = document.createElement('tr');
        for (const value of [todo.owner || '待定', todo.task, todo.due || '待定']) {
          const cell = document.createElement('td');
          cell.textContent = value;
          row.appendChild(cell);
        }
        table.appendChild(row);
      }
      body.append(heading, table);
    }
  }

  function renderMinutesPreview(record) {
    if (!el.minutesPreview) return;
    state.minutesRecord = record || null;
    if (!record) {
      el.minutesPreview.hidden = true;
      updateMinutesButtons();
      return;
    }
    el.minutesPreview.hidden = false;
    if (el.minutesPreviewTitle) el.minutesPreviewTitle.textContent = record.title;
    if (el.minutesPreviewEyebrow) {
      const when = record.recordedAtLabel || formatDateTimeLabel(record.recordedAt, getTimeZone());
      el.minutesPreviewEyebrow.textContent = `${when || '未记录时间'} · 完整转写 ${(record.transcript || '').length.toLocaleString('zh-CN')} 字`;
    }
    if (el.minutesPreviewEngine) el.minutesPreviewEngine.textContent = minutesEngineLabel(record.engine);
    renderMinutesBody(record.minutes);
    updateMinutesButtons();
  }

  function renderMinutesHistory() {
    if (!el.minutesList) return;
    const records = state.minutesStore ? state.minutesStore.list() : [];
    const limit = state.minutesStore ? (Records.limitOf('minutes').max) : 5;
    if (el.minutesCount) el.minutesCount.textContent = `${records.length} / ${limit}`;
    if (el.minutesListCount) el.minutesListCount.textContent = `${records.length} / ${limit}`;
    el.minutesList.replaceChildren();
    if (!records.length) {
      const item = document.createElement('li');
      item.className = 'field-help';
      item.textContent = '还没有纪要。选择上面的转写，点「生成会议纪要」。';
      el.minutesList.appendChild(item);
      return;
    }
    records.forEach(record => {
      const item = document.createElement('li');
      item.className = 'library-entry';
      if (record.id === state.activeMinutesId) item.classList.add('is-current');
      const title = document.createElement('h3');
      title.textContent = record.title;
      const meta = document.createElement('p');
      meta.textContent = [
        record.recordedAtLabel || formatDateTimeLabel(record.recordedAt, getTimeZone()),
        `原文 ${(record.transcript || '').length.toLocaleString('zh-CN')} 字`,
        minutesEngineLabel(record.engine),
      ].filter(Boolean).join(' · ');
      item.append(title, meta);
      const actions = document.createElement('div');
      actions.className = 'library-actions';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'button button-small';
      open.textContent = '打开';
      open.addEventListener('click', () => {
        state.activeMinutesId = record.id;
        renderMinutesPreview(record);
        renderMinutesHistory();
        if (el.minutesPreview) el.minutesPreview.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'text-button';
      download.textContent = '下载 .md';
      download.addEventListener('click', () => downloadMinutesFile(record));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'text-button';
      remove.textContent = '删除';
      remove.addEventListener('click', () => {
        try {
          state.minutesStore.remove(record.id);
          if (state.activeMinutesId === record.id) {
            state.activeMinutesId = null;
            renderMinutesPreview(null);
          }
          renderMinutesHistory();
          minutesFeedback('已删除这份纪要。');
        } catch (error) {
          minutesFeedback(`删除失败：${error.message}`, { error: true });
        }
      });
      actions.append(open, download, remove);
      item.appendChild(actions);
      el.minutesList.appendChild(item);
    });
  }

  function downloadMinutesFile(record) {
    if (!record) return;
    const name = window.VoiceMinutesLocal
      ? window.VoiceMinutesLocal.buildMinutesFilename(record.minutes, record.recordedAt)
      : `minutes-${record.id}.md`;
    downloadText(record.markdown || '', name, 'text/markdown;charset=utf-8');
  }

  async function copyText(text, okMessage) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showToast(okMessage);
        return true;
      }
    } catch {
      // 退回输入框选择复制
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    showToast(ok ? okMessage : '复制失败，请手动选择文本复制。', { error: !ok });
    return ok;
  }

  function minutesMeta(bundle) {
    const zone = getTimeZone();
    return {
      recordedAt: bundle.recordedAt,
      recordedAtLabel: formatDateTimeLabel(bundle.recordedAt, zone),
      timeZone: zone,
      durationSeconds: bundle.durationSeconds,
      durationLabel: bundle.durationSeconds ? formatDuration(bundle.durationSeconds) : '未计时',
      speakers: bundle.speakers,
    };
  }

  function currentTranscriptBundle() {
    const transcript = el.transcript ? el.transcript.value.trim() : '';
    if (!transcript) return null;
    const speakers = new Set();
    for (const match of transcript.matchAll(/^([^：:\n]{1,12})[：:]/gm)) {
      const name = match[1].trim();
      if (name) speakers.add(name);
    }
    return {
      transcript,
      sources: [{ id: '__current__', name: '当前转写' }],
      recordedAt: state.recordedAt || new Date().toISOString(),
      durationSeconds: state.durationSeconds || 0,
      speakers: Array.from(speakers).slice(0, 8),
    };
  }

  /** 生成并保存纪要；返回 { record, stored, notice } 或 null（失败时已提示）。 */
  async function buildMinutesRecord(bundle, notify = () => {}) {
    if (!bundle || !bundle.transcript.trim()) return null;
    if (bundle.transcript.length > MINUTES_MAX_INPUT) {
      notify('内容超过 20 万字，请分批生成纪要。', { error: true });
      return null;
    }
    const meta = minutesMeta(bundle);
    let minutes = null;
    let engine = 'local';
    let notice = '';

    if (!state.staticMode) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), MINUTES_API_TIMEOUT_MS);
      try {
        const response = await fetch(apiUrl('/api/minutes'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            transcript: bundle.transcript,
            recordedAt: meta.recordedAt,
            recordedAtLabel: meta.recordedAtLabel,
            timeZone: meta.timeZone,
            durationSeconds: meta.durationSeconds,
            durationLabel: meta.durationLabel,
            speakers: meta.speakers,
          }),
          signal: controller.signal,
        });
        const data = await readJson(response);
        if (response.ok && data && data.minutes) {
          minutes = data.minutes;
          engine = data.engine === 'ai' ? 'ai' : 'local';
          if (engine === 'local') notice = 'AI 整理暂时不可用，已用本地规则整理，原文附录完整保留。';
        }
      } catch {
        minutes = null;
      } finally {
        window.clearTimeout(timer);
      }
    }

    if (!minutes) {
      if (!window.VoiceMinutesLocal) {
        notify('纪要组件加载失败，请刷新页面后重试。', { error: true });
        return null;
      }
      minutes = window.VoiceMinutesLocal.buildLocalMinutes({ transcript: bundle.transcript, speakers: meta.speakers });
      engine = 'local';
      if (!notice) {
        notice = state.staticMode
          ? '已在浏览器本地整理纪要，转写不会上传。'
          : '服务端整理不可用，已用本地规则整理，原文附录完整保留。';
      }
    }

    const markdown = window.VoiceMinutesLocal.buildMinutesMarkdown({
      minutes, transcript: bundle.transcript, meta, engine,
    });
    const record = {
      id: recordId(),
      title: minutes.title || '会议纪要',
      markdown,
      transcript: bundle.transcript,
      minutes,
      engine,
      createdAt: new Date().toISOString(),
      recordedAt: meta.recordedAt,
      recordedAtLabel: meta.recordedAtLabel,
      durationSeconds: meta.durationSeconds,
      speakers: meta.speakers,
      sources: (bundle.sources || []).map(source => source.name),
    };

    let stored = false;
    try {
      stored = state.minutesStore ? state.minutesStore.put(record) : false;
    } catch (error) {
      notify(`纪要已生成，但保存失败：${error.message}`, { error: true });
      return { record, stored: false, notice: '' };
    }
    return { record, stored, notice };
  }

  async function generateMinutesFromSelection() {
    if (state.minutesBusy) return;
    const bundle = selectedMinutesBundle();
    if (!bundle || !bundle.transcript.trim()) {
      minutesFeedback('请先勾选要整理的转写。', { error: true });
      return;
    }
    state.minutesBusy = true;
    updateMinutesButtons();
    minutesFeedback('正在整理纪要：长会议大约需要 1 分钟，整理期间请勿关闭页面。');
    const result = await buildMinutesRecord(bundle, minutesFeedback);
    state.minutesBusy = false;
    updateMinutesButtons();
    if (!result) {
      if (!el.minutesFeedback || !el.minutesFeedback.textContent) minutesFeedback('纪要整理失败，请稍后重试。', { error: true });
      return;
    }
    const { record, stored, notice } = result;
    state.activeMinutesId = record.id;
    renderMinutesPreview(record);
    renderMinutesHistory();
    updateMinutesButtons();
    const summary = `纪要已生成：${(record.minutes.topics || []).length} 个议题、${(record.minutes.todos || []).length} 项待办，完整转写已附在末尾。`;
    minutesFeedback(stored ? (notice || summary) : '纪要已生成，但「我的纪要」已满 5 份，请先删除一份再保存。', { error: !stored });
    if (stored) showToast('会议纪要已生成，完整转写已附在文末。');
    if (el.minutesPreview) el.minutesPreview.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  /** 录音页「生成纪要」：用当前转写直接生成，完成后跳到「文档 › 纪要」。 */
  async function generateMinutesFromCurrent() {
    if (state.minutesBusy) return;
    const bundle = currentTranscriptBundle();
    if (!bundle) {
      setPhase('error', '没有可整理的转写内容。请先录制，或手动输入文字后再试。');
      if (el.transcript) el.transcript.focus();
      return;
    }
    if (!window.VoiceMinutesLocal) {
      showToast('纪要组件加载失败，请刷新页面后重试。', { error: true });
      return;
    }
    state.minutesBusy = true;
    updateButtons();
    updateMinutesButtons();
    showToast('正在整理纪要：长会议大约需要 1 分钟，请勿关闭页面。', { duration: 4000 });
    const result = await buildMinutesRecord(bundle, (message, options) => showToast(message, options));
    state.minutesBusy = false;
    updateButtons();
    updateMinutesButtons();
    if (!result) {
      showToast('纪要整理失败，请稍后重试。转写仍保留在页面上。', { error: true, duration: 5200 });
      return;
    }
    const { record, stored, notice } = result;
    state.activeMinutesId = record.id;
    renderMinutesPreview(record);
    renderMinutesHistory();
    goToDocs('minutes');
    showToast(stored
      ? (notice || '会议纪要已生成，完整转写已附在文末。')
      : '纪要已生成，但「我的纪要」已满，请先删除一份。',
    { error: !stored });
  }

  function initMinutes() {
    if (!Records) return;
    try {
      state.minutesStore = Records.createStore(window.localStorage, 'minutes');
      state.minutesStore.load();
    } catch (error) {
      state.minutesStore = null;
      minutesFeedback(`纪要存储不可用：${error.message}`, { error: true });
    }
    renderMinutesSources();
    renderMinutesHistory();
    renderMinutesPreview(null);
  }

  function bindMinutesEvents() {
    if (el.generateMinutes) el.generateMinutes.addEventListener('click', generateMinutesFromSelection);
    if (el.minutesSourceAll) {
      el.minutesSourceAll.addEventListener('click', () => {
        const sources = minutesSources();
        const all = sources.length > 0 && sources.every(source => state.selectedMinutesSources.has(source.id));
        state.selectedMinutesSources = new Set(all ? [] : sources.map(source => source.id));
        renderMinutesSources();
      });
    }
    if (el.minutesCopy) {
      el.minutesCopy.addEventListener('click', () => {
        if (state.minutesRecord) copyText(state.minutesRecord.markdown || '', '纪要已复制，粘贴到任意笔记即可。');
      });
    }
    if (el.minutesDownload) {
      el.minutesDownload.addEventListener('click', () => downloadMinutesFile(state.minutesRecord));
    }
    if (el.minutesMail) {
      el.minutesMail.addEventListener('click', () => {
        const record = state.minutesRecord;
        if (!record) return;
        const body = [record.title, '', record.minutes && record.minutes.overview ? record.minutes.overview : '', '', '完整纪要与转写请使用「下载 .md」取得的文件。'].join('\n');
        window.location.href = `mailto:?subject=${encodeURIComponent(`会议纪要：${record.title}`)}&body=${encodeURIComponent(body)}`;
      });
    }
  }

  function initLibrary() {
    if (!Records) return;
    try {
      state.store = Records.createStore(window.localStorage, 'docs');
      state.store.load();
      state.cardStore = Records.createStore(window.localStorage, 'cards');
      state.cardStore.load();
      renderLibrary();
      renderCardLibrary();
    } catch (error) { storageError(error); }
  }

  function libraryBusy() {
    return state.isRecording || state.isStarting || state.isFinalizing || state.isSending || state.isGenerating || Boolean(state.pendingRecord) || Boolean(state.capacityResolve);
  }

  function updateLibraryButtons() {
    if (!el.libraryList) return;
    const busy = libraryBusy();
    const count = state.store ? state.store.list().length : 0;
    for (const button of [el.newDocument, el.saveDocument, el.sendPackage, el.clearLibrary]) {
      if (button) button.disabled = busy || state.storageBlocked;
    }
    if (el.saveDocument) el.saveDocument.disabled ||= !el.transcript.value.trim();
    if (el.sendPackage) el.sendPackage.disabled ||= count === 0;
    if (el.clearLibrary) el.clearLibrary.disabled ||= count === 0;
    if (el.exportLibrary) el.exportLibrary.disabled = busy || state.storageBlocked || count === 0;
    if (el.copyLibrary) el.copyLibrary.disabled = busy || state.storageBlocked || count === 0;
    updateLibraryExportHint();
    if (el.resolveCapacity) {
      el.resolveCapacity.hidden = !state.pendingRecord;
      el.resolveCapacity.disabled = state.isSending || state.isFinalizing || Boolean(state.capacityResolve) || state.storageBlocked;
    }
    if (el.libraryList.querySelectorAll) {
      for (const button of el.libraryList.querySelectorAll('button')) button.disabled = busy || state.storageBlocked;
    }
    if (el.startBtn && (state.storageBlocked || state.pendingRecord || state.capacityResolve)) el.startBtn.disabled = true;
    if (el.generateBtn && (state.pendingRecord || state.capacityResolve)) el.generateBtn.disabled = true;
    if (el.transcript && (state.pendingRecord || state.capacityResolve)) el.transcript.readOnly = true;
  }

  function displayDocumentName(name) {
    const value = String(name || '').trim();
    const match = /^(.*?)\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?\s*(?:-\s*(\d+))?$/.exec(value);
    if (!match) return value || '未命名文档';
    const [, prefix, , month, day, hour, minute] = match;
    const stamp = `${Number(month)}月${Number(day)}日 ${hour}:${minute}`;
    return prefix ? `${prefix} · ${stamp}` : stamp;
  }

  function renderLibrary() {
    if (!el.libraryList || !state.store) return;
    const records = state.store.list();
    el.libraryCount.textContent = `${records.length} / ${MAX_STORED_RECORDS}`;
    el.libraryList.replaceChildren();
    if (!records.length) {
      const item = document.createElement('li');
      item.textContent = '还没有记录。录制完成或生成卡片后会自动保存，也可点击“保存转写文档”。';
      item.className = 'field-help';
      el.libraryList.appendChild(item);
    }
    records.forEach(record => {
      const item = document.createElement('li');
      item.className = 'library-entry';
      item.classList.toggle('is-current', record.id === state.activeId);
      const pick = document.createElement('input');
      pick.type = 'checkbox';
      pick.className = 'select-box';
      pick.checked = state.selectedDocs.has(record.id);
      pick.setAttribute('aria-label', `勾选文档 ${record.name}`);
      pick.addEventListener('change', () => {
        if (!toggleSelection('docs', record.id, pick.checked)) pick.checked = false;
      });
      const title = document.createElement('h3'); title.textContent = displayDocumentName(record.name);
      const meta = document.createElement('p');
      meta.textContent = `${record.transcript.length.toLocaleString('zh-CN')} 字 · ${formatDuration(record.durationSeconds)}`;
      item.append(pick, title, meta);
      const details = document.createElement('details');
      const summary = document.createElement('summary'); summary.textContent = '转写内容';
      const pre = document.createElement('pre'); pre.textContent = record.transcript;
      details.appendChild(summary); details.appendChild(pre); item.appendChild(details);
      const actions = document.createElement('div'); actions.className = 'library-actions';
      const open = document.createElement('button'); open.type = 'button'; open.className = 'button button-small'; open.textContent = '打开 / 编辑';
      open.addEventListener('click', async () => {
        if (libraryBusy()) return;
        if (el.transcript.value.trim() && !(await saveCurrentDocument())) return;
        const saved = state.store.list().find(item => item.id === record.id);
        if (!saved) { showToast('这条记录已在清空操作中删除。'); return; }
        loadRecord(saved);
        el.transcript.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      const download = document.createElement('button'); download.type = 'button'; download.className = 'text-button'; download.textContent = '下载转写';
      download.addEventListener('click', () => downloadText(`${record.name}\n\n${record.transcript}`, `${record.name.replace(/[\\/:*?"<>|]/g, '-')}.txt`, 'text/plain;charset=utf-8'));
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'text-button'; remove.textContent = '删除';
      remove.addEventListener('click', () => {
        if (libraryBusy()) return;
        try { state.store.remove(record.id); renderLibrary(); }
        catch (error) { el.storageFeedback.textContent = `删除失败：${error.message}`; }
      });
      actions.appendChild(open); actions.appendChild(download); actions.appendChild(remove); item.appendChild(actions);
      el.libraryList.appendChild(item);
    });
    updateLibraryButtons();
    syncSelectionWithStore();
  }

  function downloadText(content, filename, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a'); link.href = url; link.download = filename;
    document.body.appendChild(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function currentRecord() {
    const transcript = el.transcript.value.trim();
    if (!transcript) return null;
    const name = state.documentName || `${makeDocumentName()} - 01`;
    return { id: state.activeId || recordId(), name, transcript,
      recordedAt: state.recordedAt || new Date().toISOString(), durationSeconds: Math.min(900, state.durationSeconds) };
  }

  async function saveCurrentDocument() {
    if (!state.store || state.storageBlocked || state.pendingRecord) return false;
    const record = currentRecord();
    if (!record) return true;
    try {
      if (!state.store.put(record)) {
        if (!(await requestCapacity())) return false;
        if (!state.store.put(record)) return false;
      }
      state.activeId = record.id;
      state.documentName = record.name;
      el.storageFeedback.textContent = '已保存在当前浏览器，刷新后仍可查看。';
      renderLibrary();
      return true;
    } catch (error) { storageError(error); return false; }
  }

  function loadRecord(record) {
    state.activeId = record.id;
    state.documentName = record.name;
    state.recordedAt = record.recordedAt;
    state.durationSeconds = record.durationSeconds;
    state.startedAt = null;
    state.finalTranscript = record.transcript;
    state.interimTranscript = '';
    state.isDirty = false;
    state.card = record.card;
    state.markdown = record.card ? window.VoiceCardLocal.buildMarkdown(record.card) : '';
    state.lastGeneratedTranscript = record.card ? record.transcript : '';
    el.transcript.value = record.transcript;
    if (el.cardResult) el.cardResult.classList.remove('is-stale');
    if (record.card) renderCard();
    else { el.cardResult.hidden = true; el.cardEmpty.hidden = false; }
    hideWebmailLinks();
    updateCharCount(); renderLibrary(); setPhase(record.card ? 'ready' : 'idle'); updateButtons();
  }

  function archiveSegment(segment) {
    const name = `${state.sessionName} - ${String(segment.index).padStart(2, '0')}`;
    const card = window.VoiceCardLocal.buildCard({ ...segment, timeZone: getTimeZone(), mode: 'recording' });
    card.title = numberedCardTitle(card.title, name);
    const record = { ...segment, id: recordId(), name, sessionName: state.sessionName, card };
    try {
      if (!state.store || !state.store.put(record)) {
        state.pendingRecord = record;
        if (state.isRecording) stopRecording({ auto: true, reason: `存储空间已满，已暂停录制，请处理 ${MAX_STORED_RECORDS} 条记录后继续。` });
        return false;
      }
      el.storageFeedback.textContent = `已自动保存 ${name}，录制继续时会创建下一条。`;
      renderLibrary();
      return true;
    } catch (error) {
      state.pendingRecord = record;
      storageError(error);
      if (state.isRecording) stopRecording({ auto: true, reason: '本机保存失败，已停止录制并保留当前内容。' });
      return false;
    }
  }

  async function resolvePendingRecord() {
    if (!state.pendingRecord || state.storageBlocked) return;
    const pending = state.pendingRecord;
    if (!(await requestCapacity())) return;
    try {
      state.store.put(pending);
      state.pendingRecord = null;
      loadRecord(pending);
      setPhase('ready', '已腾出空间并保存新的分段文档。可开始下一次录制。');
      updateButtons();
    } catch (error) { storageError(error); }
  }

  function requestCapacity() {
    if (state.capacityResolve) return Promise.resolve(false);
    el.capacityEmail.value = el.email.value;
    el.capacityError.textContent = '';
    const result = new Promise(resolve => { state.capacityResolve = resolve; });
    el.capacityDialog.showModal();
    updateButtons();
    return result;
  }

  function finishCapacity(ok) {
    const resolve = state.capacityResolve;
    state.capacityResolve = null;
    el.capacityDialog.close();
    updateButtons();
    if (resolve) resolve(ok);
  }

  function mailCard(card) {
    return { title: card.title, summaryPoints: card.summaryPoints, tags: card.tags || [],
      recordedAtLabel: card.recordedAtLabel || '', durationSeconds: Math.min(900, card.durationSeconds || 0) };
  }

  async function sendStoredPackage({ overflow = false } = {}) {
    if (state.isSending || state.isRecording || !state.store || state.storageBlocked) return false;
    const email = (overflow ? el.capacityEmail.value : el.email.value).trim();
    const errorTarget = overflow ? el.capacityError : el.storageFeedback;
    if (!isValidEmail(email)) { errorTarget.textContent = '请填写接收邮箱，例如 name@example.com。'; return false; }
    if (!state.configLoaded || !state.mailConfigured || state.staticMode || !state.packageSupported) {
      errorTarget.textContent = '当前邮件服务尚未支持打包发送。记录会保留，请在新版邮件服务部署后再试。';
      return false;
    }
    const records = state.store.list();
    if (!records.length) return false;
    const cards = records.map(record => {
      const card = record.card || window.VoiceCardLocal.buildCard({ ...record, mode: 'manual', timeZone: getTimeZone() });
      return mailCard({ ...card, title: numberedCardTitle(card.title, record.name) });
    });
    const batches = [];
    for (let index = 0; index < cards.length; index += PACKAGE_CARDS_PER_EMAIL) {
      batches.push(cards.slice(index, index + PACKAGE_CARDS_PER_EMAIL));
    }
    state.isSending = true; updateButtons();
    setPhase('sending', `正在打包发送 ${cards.length} 张知识卡片（共 ${batches.length} 封邮件），原始转写不会发送。`);
    for (const button of [el.capacitySend, el.capacityDiscard, el.capacityCancel]) button.disabled = true;
    let accepted = false;
    let sentCards = 0;
    try {
      for (const batch of batches) {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), MAIL_TIMEOUT_MS);
        try {
          const response = await fetch(apiUrl('/api/send-email'), { method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ to: email, cards: batch, format: 'markdown' }), signal: controller.signal });
          const data = await readJson(response);
          if (!response.ok || !data || !data.ok) throw new Error((data && data.error && data.error.message) || '发送失败，记录已保留。');
        } finally {
          window.clearTimeout(timeout);
        }
        sentCards += batch.length;
        if (batches.length > 1) setPhase('sending', `已发送 ${sentCards} / ${cards.length} 张知识卡片…`);
      }
      accepted = true;
      state.store.clear();
      if (!overflow) resetSession({ preserveEmail: true, keepSupportNotice: true });
      renderLibrary();
      setPhase('success', `已将 ${cards.length} 张知识卡片分 ${batches.length} 封邮件发送至 ${email}，已清空存储空间。`);
      showSendResult('邮件已提交，ZIP 仅含知识卡片。转写文档与卡片存储空间已清空。', false);
      errorTarget.textContent = '';
      return true;
    } catch (error) {
      const message = accepted ? '邮件已发送，但清理本地记录失败。请勿重复发送；刷新检查记录后手动清空。' :
        error.name === 'AbortError'
          ? (sentCards
            ? `发送超时：已发出 ${sentCards} 张，其余未发送。记录已全部保留，请先检查邮箱。`
            : '发送超时，无法确认是否投递；记录已保留。请先检查邮箱再决定是否重试。')
          : (sentCards
            ? `已发出 ${sentCards} 张，后续批次失败：${error.message}。记录已全部保留，请先检查邮箱。`
            : `未完成发送，记录已保留：${error.message}`);
      errorTarget.textContent = message;
      setPhase('error', message);
      if (accepted) state.storageBlocked = true;
      return false;
    } finally {
      state.isSending = false;
      for (const button of [el.capacitySend, el.capacityDiscard, el.capacityCancel]) button.disabled = false;
      updateButtons();
    }
  }

  function bindLibraryEvents() {
    if (!el.libraryList) return;
    el.saveDocument.addEventListener('click', saveCurrentDocument);
    el.resolveCapacity.addEventListener('click', resolvePendingRecord);
    el.newDocument.addEventListener('click', async () => {
      if (libraryBusy()) return;
      if (el.transcript.value.trim() && !(await saveCurrentDocument())) return;
      if (state.store.list().length >= MAX_STORED_RECORDS && !(await requestCapacity())) return;
      resetSession({ preserveEmail: true, keepSupportNotice: true }); renderLibrary(); setScreen('record'); el.transcript.focus();
    });
    if (el.sendPackage) el.sendPackage.addEventListener('click', async () => {
      if (libraryBusy()) return;
      if (el.transcript.value.trim() && !(await saveCurrentDocument())) return;
      if (!window.confirm('将已保存的知识卡片打包发送（每封最多 5 张），全部成功后清空卡片存储，是否继续？')) return;
      await sendStoredPackage();
    });
    el.clearLibrary.addEventListener('click', () => {
      if (libraryBusy() || !window.confirm('确定直接删除全部已保存转写和知识卡片吗？此操作无法撤销。')) return;
      try { state.store.clear(); resetSession({ preserveEmail: true, keepSupportNotice: true }); renderLibrary(); }
      catch (error) { storageError(error); }
    });
    el.capacitySend.addEventListener('click', async () => {
      if (await sendStoredPackage({ overflow: true })) finishCapacity(true);
    });
    el.capacityDiscard.addEventListener('click', () => {
      try { state.store.clear(); renderLibrary(); finishCapacity(true); }
      catch (error) { storageError(error); el.capacityError.textContent = '清空失败，记录未覆盖。请下载当前内容后刷新。'; }
    });
    el.capacityCancel.addEventListener('click', () => finishCapacity(false));
    el.capacityDialog.addEventListener('cancel', event => { event.preventDefault(); if (!state.isSending) finishCapacity(false); });
    el.storageFeedback.addEventListener('click', () => { if (state.pendingRecord && !state.capacityResolve) resolvePendingRecord(); });
  }


  function init() {
    cacheElements();
    state.exportFormat = readStoredFormat();
    if (el.exportFormat) el.exportFormat.value = state.exportFormat;
    initTabs();
    initSpeakers();
    setRecordingMode('fast');
    initLibrary();
    initMinutes();
    initWaveform();
    bindEvents();
    bindMinutesEvents();
    updateCharCount();
    detectCapabilities();
    setPhase('idle');
    updateButtons();
    state.configPromise = loadConfig();
    window.addEventListener('online', retryConfigSoon);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (state.isRecording && !state.wakeLock) requestWakeLock();
      retryConfigSoon();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
