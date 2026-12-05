/**
 * StreamFlow — Isolated-world content bridge (v2).
 * Syncs minimal settings between extension storage, popup, and MAIN-world engine.
 */
(function () {
  'use strict';

  const cfg = globalThis.StreamFlowConfig;
  if (!cfg || !cfg.EXT_API) return;

  const api = cfg.EXT_API;
  const CHANNEL = cfg.MESSAGE_CHANNEL;

  let currentSettings = cfg.mergeSettings({});
  let latestTelemetry = {
    connected: false,
    isLive: false,
    isActive: false,
    status: 'idle',
    bufferAhead: 0,
    playbackRate: 1.0,
    qualityLabel: 'Auto',
    stallsSmoothed: 0,
    videoTitle: ''
  };

  function applyPerformanceStyles(settings) {
    const root = document.documentElement;
    if (!root) return;
    // Automatically disable heavy GPU Ambient Mode when unlocked and enabled
    root.classList.toggle('sf-smooth-active', Boolean(settings.unlocked && settings.enabled));
  }

  function postToPage(type, payload) {
    window.postMessage(
      {
        channel: CHANNEL,
        source: 'bridge',
        type,
        payload
      },
      '*'
    );
  }

  function loadAndPushSettings() {
    try {
      api.storage.local.get(['streamflowSettings'], (result) => {
        if (api.runtime && api.runtime.lastError) return;
        currentSettings = cfg.mergeSettings(result && result.streamflowSettings);
        applyPerformanceStyles(currentSettings);
        postToPage('SETTINGS_UPDATE', currentSettings);
      });
    } catch (_) {
      applyPerformanceStyles(currentSettings);
      postToPage('SETTINGS_UPDATE', currentSettings);
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL || data.source !== 'page') return;

    if (data.type === 'ENGINE_READY') {
      applyPerformanceStyles(currentSettings);
      postToPage('SETTINGS_UPDATE', currentSettings);
    } else if (data.type === 'TELEMETRY' && data.payload) {
      latestTelemetry = Object.assign({}, latestTelemetry, data.payload, {
        connected: true
      });
      try {
        api.runtime.sendMessage(
          { type: 'TELEMETRY_UPDATE', telemetry: latestTelemetry },
          () => {
            void api.runtime.lastError;
          }
        );
      } catch (_) {}
    }
  });

  if (api.storage && api.storage.onChanged) {
    api.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes.streamflowSettings) return;
      currentSettings = cfg.mergeSettings(changes.streamflowSettings.newValue);
      applyPerformanceStyles(currentSettings);
      postToPage('SETTINGS_UPDATE', currentSettings);
    });
  }

  if (api.runtime && api.runtime.onMessage) {
    api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message && message.type === 'GET_TELEMETRY') {
        postToPage('REQUEST_TELEMETRY', null);
        sendResponse({ ok: true, telemetry: latestTelemetry, settings: currentSettings });
      }
      return false;
    });
  }

  if (document.documentElement) {
    applyPerformanceStyles(currentSettings);
  } else {
    document.addEventListener('DOMContentLoaded', () => applyPerformanceStyles(currentSettings), {
      once: true
    });
  }

  loadAndPushSettings();
})();
