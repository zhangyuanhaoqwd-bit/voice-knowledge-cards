/* global window, document, navigator, Intl, AbortController, Blob, URL */
'use strict';

(() => {
  const MAX_RECORDING_SECONDS = 15 * 60;
  const MAX_TRANSCRIPT_CHARS = 30000;
  const FINALIZE_DELAY_MS = 900;
  const API_TIMEOUT_MS = 60000;
  const CONFIG_TIMEOUT_MS = 8000;
  const API_BASE = String(window.VOICE_CARD_API_BASE || '').replace(/\/+$/, '');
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
    canRecord: false,
    supportIssue: '',
    isStarting: false,
    isRecording: false,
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
    mailConfigured: null,
    aiConfigured: null,
    staticMode: false,
    localCardOnly: Boolean(window.VOICE_CARD_LOCAL_CARD_ONLY),
    mailDraft: null,
    toastTimer: null,
    requestController: null,
    configLoaded: false,
    configPromise: null,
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
      'email-error',
      'send-btn',
      'send-result',
      'webmail-links',
      'gmail-link',
      'outlook-link',
      'mail-client-link',
      'copy-mail',
      'mail-config-note',
      'toast',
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

  function setPhase(phase, detail) {
    const safePhase = STATUS[phase] ? phase : 'idle';
    const meta = STATUS[safePhase];
    state.phase = safePhase;

    if (el.statusCard) el.statusCard.dataset.state = safePhase;
    if (el.statusPill) el.statusPill.dataset.state = safePhase;
    if (el.statusLabel) el.statusLabel.textContent = meta.label;
    if (el.statusDetail) el.statusDetail.textContent = detail || meta.detail;
    if (el.recordStateText) el.recordStateText.textContent = meta.stage;
    if (el.stageCaption) el.stageCaption.textContent = meta.caption;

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
    const busy = state.isStarting || state.isGenerating || state.isSending || state.isFinalizing;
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
    if (el.regenBtn) {
      el.regenBtn.disabled = busy || state.isRecording || !hasText;
    }
    if (el.sendBtn) {
      el.sendBtn.disabled =
        !state.card || busy || !state.configLoaded || state.isDirty || !state.lastGeneratedTranscript;
      el.sendBtn.setAttribute('aria-busy', state.isSending ? 'true' : 'false');
      el.sendBtn.classList.toggle('is-sending', state.isSending);
      const label = el.sendBtn.querySelector('.send-label');
      if (label) {
        label.textContent = state.isSending
          ? '处理中…'
          : !state.configLoaded
            ? '检测邮件能力…'
          : state.staticMode || state.mailConfigured === false
            ? '准备邮件草稿'
            : '发送到邮箱';
      }
    }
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

    if (!secure) {
      state.canRecord = false;
      state.supportIssue =
        '麦克风需要 HTTPS 环境。请使用部署后的 HTTPS 地址打开本页（本机 localhost 调试除外）。';
    } else if (!SpeechRecognition) {
      state.canRecord = false;
      state.supportIssue =
        '当前浏览器不支持 Web Speech API 语音识别。推荐使用最新版 Chrome、Edge 或 Safari。你仍可以在下方手动输入文字生成卡片。';
    } else if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      state.canRecord = false;
      state.supportIssue =
        '当前浏览器无法访问麦克风。请使用最新版 Chrome、Edge 或 Safari，并确认页面通过 HTTPS 打开。';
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
    if (state.staticMode) return;
    state.staticMode = true;
    state.mailConfigured = false;
    state.aiConfigured = false;
    if (el.mailConfigNote) {
      el.mailConfigNote.textContent =
        message ||
        '当前未连接可用后端：卡片在浏览器本地生成。邮件仅能准备草稿，请自行下载 Markdown，在邮件应用或网页邮箱中附加后发送。';
      el.mailConfigNote.hidden = false;
    }
    updateButtons();
  }

  async function loadConfig() {
    // GitHub Pages cannot serve API routes, including under project URLs.
    if (!API_BASE && window.location.hostname.endsWith('.github.io')) {
      state.configLoaded = true;
      activateStaticMode();
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), CONFIG_TIMEOUT_MS);
    try {
      const response = await fetch(apiUrl('/api/config'), {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) {
        activateStaticMode();
        return;
      }
      const data = await response.json();
      if (!data || !data.ok) {
        activateStaticMode();
        return;
      }
      state.configLoaded = true;
      state.mailConfigured = Boolean(data.mailConfigured);
      state.aiConfigured = Boolean(data.aiConfigured);
      state.localCardOnly = Boolean(data.localCardOnly) || state.localCardOnly;
      state.staticMode = false;
      if (el.mailConfigNote) {
        if (!state.mailConfigured) {
          el.mailConfigNote.textContent =
            '服务端邮件未配置。可以准备邮件草稿，下载 Markdown 后在自己的邮箱中附加并发送。';
        }
        el.mailConfigNote.hidden = state.mailConfigured;
      }
      updateButtons();
    } catch {
      activateStaticMode();
    } finally {
      window.clearTimeout(timeout);
      state.configLoaded = true;
      updateButtons();
    }
  }

  async function startRecording() {
    if (!state.canRecord || state.isRecording || state.isStarting) return;
    if (state.card || el.transcript.value.trim()) {
      const ok = window.confirm('开始新的录制会清空当前转写和知识卡片，是否继续？');
      if (!ok) return;
    }

    resetSession({ preserveEmail: true, keepSupportNotice: true });
    state.isStarting = true;
    state.stopRequested = false;
    state.recognitionFatalError = '';
    state.recognitionRestarts = 0;
    state.recordedAt = new Date().toISOString();
    state.durationSeconds = 0;
    state.lastCardMode = 'recording';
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
    el.transcript.value = '';
    updateCharCount();
    hideBrowserNote();
    if (el.recordStage) el.recordStage.dataset.recording = 'true';
    setPhase('recording');
    startTimer();
    startAudioMeter(stream);
    startSpeechRecognition();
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

  function appendFinalTranscript(text) {
    if (!text) return;
    state.finalTranscript = joinSpeech(state.finalTranscript, text);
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
      if (mixed.length >= MAX_TRANSCRIPT_CHARS) {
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
      if (elapsed >= MAX_RECORDING_SECONDS) {
        stopRecording({
          auto: true,
          reason: '已达到 15 分钟单次录制上限，已自动结束录制。',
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
    state.durationSeconds = state.startedAt
      ? Math.max(1, Math.round((Date.now() - state.startedAt) / 1000))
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

    stopAudioMeter();
    stopMediaTracks();
    if (el.recordStage) el.recordStage.dataset.recording = 'false';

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

  function buildLocalFallback(transcript, recordedAt, mode) {
    if (!window.VoiceCardLocal) return null;
    const card = window.VoiceCardLocal.buildCard({
      transcript,
      recordedAt,
      timeZone: getTimeZone(),
      durationSeconds: state.durationSeconds,
      mode,
    });
    return {
      card,
      markdown: window.VoiceCardLocal.buildMarkdown(card),
    };
  }

  function commitGeneratedCard(card, markdown, options = {}) {
    const { notice = '', automatic = false } = options;
    state.card = card;
    state.markdown = markdown;
    state.lastGeneratedTranscript = el.transcript.value.trim();
    state.lastCardMode = card.mode;
    state.isDirty = false;
    state.aiConfigured = card.engine === 'ai';
    if (el.cardResult) el.cardResult.classList.remove('is-stale');
    if (state.canRecord) hideBrowserNote();
    renderCard();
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
    await state.configPromise;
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
      const response = await fetch(apiUrl('/api/card'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          transcript,
          recordedAt,
          timeZone: getTimeZone(),
          durationSeconds: state.durationSeconds,
          mode,
        }),
        signal: controller.signal,
      });
      const data = await readJson(response);
      if (!response.ok || !data || !data.ok) {
        throw new ApiError(
          (data && data.error && data.error.message) || '卡片生成服务暂时不可用，请稍后重试。',
        );
      }
      if (!data.card || !data.markdown) {
        throw new ApiError('卡片生成结果不完整，请稍后重试。');
      }

      commitGeneratedCard(data.card, data.markdown, {
        notice: data.notice
          ? `${data.notice} 卡片已生成，原始转录已完整保留。`
          : '',
        automatic,
      });
    } catch (error) {
      const local = buildLocalFallback(transcript, recordedAt, mode);
      if (local) {
        if (state.mailConfigured === true) {
          state.localCardOnly = true;
          commitGeneratedCard(local.card, local.markdown, {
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

  function renderCard() {
    const card = state.card;
    if (!card) return;
    if (el.cardEmpty) el.cardEmpty.hidden = true;
    if (el.cardResult) el.cardResult.hidden = false;
    if (el.cardTitle) el.cardTitle.textContent = card.title || '未命名知识卡片';
    if (el.cardEngine) {
      el.cardEngine.textContent = card.engine === 'ai' ? 'AI 整理' : '本地抽取整理';
      el.cardEngine.title =
        card.engine === 'ai'
          ? '由站点配置的 AI 模型整理'
          : 'AI 未配置或暂时不可用，已使用本地规则抽取';
    }
    if (el.cardMode) {
      el.cardMode.textContent = card.mode === 'manual' ? '手动录入' : '录音';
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
      const points =
        Array.isArray(card.summaryPoints) && card.summaryPoints.length
          ? card.summaryPoints
          : ['暂无摘要要点。'];
      for (const point of points) {
        const li = document.createElement('li');
        li.textContent = point;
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
    const transcript = (card.transcript || '').slice(0, 1200);
    const lines = [
      card.title,
      '',
      `${card.mode === 'manual' ? '录入时间' : '录制时间'}：${label}`,
      '',
      `Markdown 附件文件名：${buildFilename(card)}`,
      '请在邮件中添加该 .md 附件后发送。',
      '',
      '摘要要点：',
      ...points.map((point) => `• ${point}`),
      '',
      (card.transcript || '').length > 1200 ? '原始转录（节选，完整内容见 Markdown 附件）：' : '原始转录：',
      transcript,
      '',
      '—— 录音转知识卡片工具',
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
      const filename = buildFilename(state.card);
      const subject = `【知识卡片】${state.card.title}`.slice(0, 140);
      const body = buildMailClientBody(state.card);
      const mailto = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(
        subject,
      )}&body=${encodeURIComponent(body)}`;

      showWebmailLinks(email, subject, body);
      if (el.mailClientLink) el.mailClientLink.href = mailto;
      setPhase('mailclient', `已为 ${email} 准备邮件草稿，尚未发送。请下载 Markdown，再选择邮件应用或网页邮箱继续。`);
      showSendResult(
        `草稿已准备，尚未发送。请点击“下载 .md”保存 ${filename}，并在邮箱中手动附加；如未配置邮件应用，可复制正文到 QQ 邮箱、163 邮箱等发送。`,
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

  async function handleEmailSubmit(event) {
    event.preventDefault();
    if (state.isSending || state.isGenerating || !state.configLoaded || !state.card) return;
    const email = el.email.value.trim();
    if (!isValidEmail(email)) {
      setEmailError('请输入格式正确的邮箱地址，例如 name@example.com。');
      setPhase('error', '邮箱格式不正确，请检查后重新输入。');
      el.email.focus();
      return;
    }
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
    const timeout = window.setTimeout(() => controller.abort(), API_TIMEOUT_MS);

    try {
      const response = await fetch(apiUrl('/api/send-email'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ to: email, card: state.card }),
        signal: controller.signal,
      });
      const data = await readJson(response);
      if (!response.ok || !data || !data.ok) {
        throw new ApiError(
          (data && data.error && data.error.message) || '邮件发送失败，请稍后重试。',
          data && data.error ? data.error.code : null,
        );
      }
      setPhase('success', `知识卡片已发送至 ${email}。附件为 Markdown 文档。`);
      showSendResult(
        `已发送至 ${email}。请到邮箱查收，附件可直接保存到知识库。`,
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
            : '邮件发送失败。请确认网络与邮箱地址，稍后重试。';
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

  async function copyMarkdown() {
    if (!state.markdown || state.isDirty || state.isGenerating) return;
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(state.markdown);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const helper = document.createElement('textarea');
      helper.className = 'clipboard-helper';
      helper.value = state.markdown;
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
    if (copied) {
      showToast('Markdown 已复制到剪贴板。');
    } else {
      showToast('复制失败，请展开 Markdown 预览手动选择文本。', { error: true });
    }
  }

  function downloadMarkdown() {
    if (!state.markdown || !state.card || state.isDirty || state.isGenerating) return;
    const blob = new Blob([state.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = buildFilename(state.card);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Markdown 文件已开始下载。');
  }

  function buildFilename(card) {
    const date = new Date(card.recordedAt || Date.now());
    const safeDate = Number.isNaN(date.getTime())
      ? new Date().toISOString().slice(0, 10)
      : date.toISOString().slice(0, 10);
    const hh = String(date.getUTCHours()).padStart(2, '0');
    const mm = String(date.getUTCMinutes()).padStart(2, '0');
    return `knowledge-card-${safeDate}-${hh}${mm}.md`;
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
    el.startBtn.addEventListener('click', startRecording);
    el.stopBtn.addEventListener('click', () => stopRecording({ auto: false }));
    el.generateBtn.addEventListener('click', () => generateCard({ automatic: false }));
    el.regenBtn.addEventListener('click', () => generateCard({ automatic: false }));
    el.transcript.addEventListener('input', handleTranscriptInput);
    el.clearBtn.addEventListener('click', handleClear);
    el.copyMd.addEventListener('click', copyMarkdown);
    el.downloadMd.addEventListener('click', downloadMarkdown);
    if (el.copyMail) el.copyMail.addEventListener('click', copyMailDraft);
    el.emailForm.addEventListener('submit', handleEmailSubmit);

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

  function init() {
    cacheElements();
    initWaveform();
    bindEvents();
    updateCharCount();
    detectCapabilities();
    setPhase('idle');
    updateButtons();
    state.configPromise = loadConfig();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
