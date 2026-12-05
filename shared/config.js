/**
 * StreamFlow — Shared minimal configuration, access key verification & cross-browser API helper.
 * Works across Chrome, Brave, Edge, Opera, Vivaldi, and Firefox (MV3).
 */
(function (globalScope) {
  'use strict';

  const EXT_API = typeof browser !== 'undefined' && browser.runtime
    ? browser
    : typeof chrome !== 'undefined'
      ? chrome
      : null;

  const MESSAGE_CHANNEL = 'STREAMFLOW_YT_LIVE_V2';
  const ACCESS_KEY_SALT = 'sf-gate-v2::';
  const ACCESS_KEY_HASH = '1229a7c78b40d9850cda2f8b284f9c88cfd8e90d8ce8cf4341c2a33199b78955';

  const MODES = {
    smooth: {
      label: 'Smooth',
      description: 'Balanced 5s buffer cushion with automatic anti-stall protection.',
      targetBufferSec: 5.0,
      minBufferSec: 2.2,
      slowdownRate: 0.94,
      catchupRate: 1.04,
      codecMode: 'no_av1',
      maxQuality: 'auto'
    },
    extra_buffer: {
      label: 'Weak Wi-Fi',
      description: 'Deep 9s cushion + H.264 hardware decoding for unstable connections.',
      targetBufferSec: 9.0,
      minBufferSec: 3.5,
      slowdownRate: 0.92,
      catchupRate: 1.03,
      codecMode: 'h264_only',
      maxQuality: 'hd720'
    },
    low_latency: {
      label: 'Low Delay',
      description: 'Stays close to live chat with light anti-stall smoothing.',
      targetBufferSec: 2.8,
      minBufferSec: 1.2,
      slowdownRate: 0.95,
      catchupRate: 1.05,
      codecMode: 'no_av1',
      maxQuality: 'auto'
    }
  };

  const DEFAULT_SETTINGS = {
    unlocked: false,
    enabled: true,
    mode: 'smooth',
    targetBufferSec: MODES.smooth.targetBufferSec,
    minBufferSec: MODES.smooth.minBufferSec,
    slowdownRate: MODES.smooth.slowdownRate,
    catchupRate: MODES.smooth.catchupRate,
    codecMode: MODES.smooth.codecMode,
    maxQuality: MODES.smooth.maxQuality
  };

  const QUALITY_ORDER = [
    'highres',
    'hd2160',
    'hd1440',
    'hd1080',
    'hd720',
    'large',
    'medium',
    'small',
    'tiny'
  ];

  const QUALITY_LABELS = {
    auto: 'Auto',
    highres: '4K+',
    hd2160: '2160p',
    hd1440: '1440p',
    hd1080: '1080p',
    hd720: '720p',
    large: '480p',
    medium: '360p',
    small: '240p',
    tiny: '144p'
  };

  function mergeSettings(raw) {
    const base = Object.assign({}, DEFAULT_SETTINGS, raw && typeof raw === 'object' ? raw : {});
    const modeCfg = MODES[base.mode] || MODES.smooth;
    return {
      unlocked: Boolean(base.unlocked),
      enabled: Boolean(base.enabled),
      mode: MODES[base.mode] ? base.mode : 'smooth',
      targetBufferSec: modeCfg.targetBufferSec,
      minBufferSec: modeCfg.minBufferSec,
      slowdownRate: modeCfg.slowdownRate,
      catchupRate: modeCfg.catchupRate,
      codecMode: modeCfg.codecMode,
      maxQuality: modeCfg.maxQuality
    };
  }

  async function verifyAccessKey(rawKey) {
    if (typeof rawKey !== 'string') return false;
    const normalized = rawKey.trim();
    if (!normalized) return false;
    if (!globalScope.crypto || !globalScope.crypto.subtle) return false;

    const encoded = new TextEncoder().encode(ACCESS_KEY_SALT + normalized);
    const digest = await globalScope.crypto.subtle.digest('SHA-256', encoded);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return hex === ACCESS_KEY_HASH;
  }

  globalScope.StreamFlowConfig = {
    EXT_API,
    MESSAGE_CHANNEL,
    MODES,
    DEFAULT_SETTINGS,
    QUALITY_ORDER,
    QUALITY_LABELS,
    mergeSettings,
    verifyAccessKey
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
