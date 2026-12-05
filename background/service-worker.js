/**
 * StreamFlow — MV3 Background Service Worker (v2).
 * Initializes defaults and updates toolbar badge cleanly per tab.
 */
importScripts('../shared/config.js');

(function () {
  'use strict';

  const cfg = self.StreamFlowConfig;
  const api = cfg.EXT_API;
  if (!api) return;

  api.runtime.onInstalled.addListener(() => {
    api.storage.local.get(['streamflowSettings'], (res) => {
      if (api.runtime.lastError) return;
      api.storage.local.set({
        streamflowSettings: cfg.mergeSettings(res && res.streamflowSettings)
      });
    });
  });

  function updateTabBadge(tabId, telemetry) {
    if (!tabId || !api.action) return;

    let text = '';
    let color = '#16a34a';

    if (telemetry && telemetry.isActive) {
      if (telemetry.status === 'buffering_cushion') {
        text = 'BUF';
        color = '#f59e0b';
      } else if (telemetry.status === 'recovering') {
        text = 'FIX';
        color = '#ef4444';
      } else {
        text = 'ON';
        color = '#16a34a';
      }
    }

    try {
      api.action.setBadgeText({ tabId, text });
      if (text) {
        api.action.setBadgeBackgroundColor({ tabId, color });
        if (typeof api.action.setBadgeTextColor === 'function') {
          api.action.setBadgeTextColor({ tabId, color: '#ffffff' });
        }
      }
    } catch (_) {}
  }

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && message.type === 'TELEMETRY_UPDATE' && sender && sender.tab && sender.tab.id) {
      updateTabBadge(sender.tab.id, message.telemetry);
      sendResponse({ ok: true });
    }
    return false;
  });

  if (api.tabs && api.tabs.onUpdated) {
    api.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (changeInfo.url && !changeInfo.url.includes('youtube.com')) {
        updateTabBadge(tabId, null);
      }
    });
  }
})();
