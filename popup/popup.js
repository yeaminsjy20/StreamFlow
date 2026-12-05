/**
 * StreamFlow — Minimal Popup Controller with Access Key Gate (v2).
 */
(function () {
  'use strict';

  const cfg = globalThis.StreamFlowConfig;
  const api = cfg && cfg.EXT_API;
  if (!api) return;

  const $ = (id) => document.getElementById(id);

  const els = {
    lockScreen: $('lockScreen'),
    unlockForm: $('unlockForm'),
    keyInput: $('keyInput'),
    toggleKeyVis: $('toggleKeyVis'),
    lockError: $('lockError'),
    mainApp: $('mainApp'),
    statusSub: $('statusSub'),
    toggleEnabled: $('toggleEnabled'),
    statePill: $('statePill'),
    stateText: $('stateText'),
    qualityBadge: $('qualityBadge'),
    bufferVal: $('bufferVal'),
    bufferFill: $('bufferFill'),
    speedText: $('speedText'),
    smoothedText: $('smoothedText'),
    modesGrid: $('modesGrid'),
    modeDesc: $('modeDesc'),
    reloadHint: $('reloadHint'),
    btnLock: $('btnLock')
  };

  let settings = cfg.mergeSettings({});
  let initialCodecMode = null;

  const STATUS_TEXT = {
    idle: 'Waiting for Live Stream',
    paused: 'Paused',
    smooth: 'Smooth Live',
    buffering_cushion: 'Building Buffer',
    catching_up: 'Syncing Gently',
    recovering: 'Smoothing Dip'
  };

  function renderView() {
    const isUnlocked = Boolean(settings.unlocked);
    els.lockScreen.hidden = isUnlocked;
    els.mainApp.hidden = !isUnlocked;

    if (!isUnlocked) {
      els.keyInput.focus();
      return;
    }

    els.mainApp.classList.toggle('disabled', !settings.enabled);
    els.toggleEnabled.checked = Boolean(settings.enabled);

    els.modesGrid.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === settings.mode);
    });

    const modeObj = cfg.MODES[settings.mode] || cfg.MODES.smooth;
    els.modeDesc.textContent = modeObj.description;
  }

  function saveSettings(patch) {
    settings = cfg.mergeSettings(Object.assign({}, settings, patch));
    api.storage.local.set({ streamflowSettings: settings });
    if (initialCodecMode !== null && settings.codecMode !== initialCodecMode) {
      els.reloadHint.hidden = false;
    }
    renderView();
  }

  function renderTelemetry(telemetry, isYouTube) {
    if (!settings.unlocked) return;

    if (!isYouTube) {
      els.statusSub.textContent = 'Open a YouTube Live stream';
      els.statePill.dataset.state = 'idle';
      els.stateText.textContent = 'Not on YouTube';
      els.qualityBadge.textContent = '--';
      els.bufferVal.textContent = '0.0s';
      els.bufferFill.style.width = '0%';
      els.speedText.textContent = 'Speed: 1.00x';
      els.smoothedText.textContent = '0 dips smoothed';
      return;
    }

    if (!telemetry || !telemetry.connected || !telemetry.isLive) {
      els.statusSub.textContent = 'Ready on YouTube';
      els.statePill.dataset.state = 'idle';
      els.stateText.textContent = 'Waiting for Live Stream';
      els.qualityBadge.textContent = telemetry && telemetry.qualityLabel ? telemetry.qualityLabel : '--';
      els.bufferVal.textContent = '0.0s';
      els.bufferFill.style.width = '0%';
      els.speedText.textContent = 'Speed: 1.00x';
      els.smoothedText.textContent = '0 dips smoothed';
      return;
    }

    els.statusSub.textContent = settings.enabled ? 'Protecting Live Stream' : 'Paused (Extension Off)';
    const st = telemetry.isActive ? telemetry.status || 'smooth' : 'idle';
    els.statePill.dataset.state = st;
    els.stateText.textContent = telemetry.isActive ? STATUS_TEXT[st] || 'Smooth Live' : 'Off';
    els.qualityBadge.textContent = telemetry.qualityLabel || 'Auto';

    const buf = Number(telemetry.bufferAhead || 0);
    els.bufferVal.textContent = `${buf.toFixed(1)}s`;
    const pct = Math.max(0, Math.min(100, Math.round((buf / settings.targetBufferSec) * 100)));
    els.bufferFill.style.width = `${pct}%`;
    els.bufferFill.classList.toggle('low', buf < settings.minBufferSec);

    els.speedText.textContent = `Speed: ${Number(telemetry.playbackRate || 1).toFixed(2)}x`;
    const count = telemetry.stallsSmoothed || 0;
    els.smoothedText.textContent = `${count} ${count === 1 ? 'dip' : 'dips'} smoothed`;
  }

  function poll() {
    if (!settings.unlocked) return;
    api.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (api.runtime.lastError || !tabs || !tabs.length) {
        renderTelemetry(null, false);
        return;
      }
      const tab = tabs[0];
      const isYT = typeof tab.url === 'string' && tab.url.includes('youtube.com');
      if (!isYT) {
        renderTelemetry(null, false);
        return;
      }
      api.tabs.sendMessage(tab.id, { type: 'GET_TELEMETRY' }, (res) => {
        if (api.runtime.lastError || !res) {
          renderTelemetry(null, true);
          return;
        }
        renderTelemetry(res.telemetry, true);
      });
    });
  }

  // Unlock form handling
  els.unlockForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.lockError.hidden = true;
    const valid = await cfg.verifyAccessKey(els.keyInput.value);
    if (!valid) {
      els.lockError.hidden = false;
      els.keyInput.select();
      return;
    }
    els.keyInput.value = '';
    saveSettings({ unlocked: true, enabled: true });
    els.reloadHint.hidden = false;
    poll();
  });

  els.toggleKeyVis.addEventListener('click', () => {
    const isPass = els.keyInput.type === 'password';
    els.keyInput.type = isPass ? 'text' : 'password';
    els.toggleKeyVis.textContent = isPass ? 'Hide' : 'Show';
  });

  els.btnLock.addEventListener('click', () => {
    els.lockError.hidden = true;
    els.reloadHint.hidden = true;
    saveSettings({ unlocked: false });
  });

  els.toggleEnabled.addEventListener('change', () => {
    saveSettings({ enabled: els.toggleEnabled.checked });
  });

  els.modesGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-btn');
    if (!btn || !btn.dataset.mode) return;
    saveSettings({ mode: btn.dataset.mode });
  });

  api.storage.local.get(['streamflowSettings'], (res) => {
    if (!api.runtime.lastError && res && res.streamflowSettings) {
      settings = cfg.mergeSettings(res.streamflowSettings);
    }
    initialCodecMode = settings.codecMode;
    renderView();
    poll();
  });

  window.setInterval(poll, 1000);
})();
