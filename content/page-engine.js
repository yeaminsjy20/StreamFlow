/**
 * StreamFlow — MAIN-world YouTube Live Smooth Playback Engine (v2).
 *
 * Design guarantees:
 *  - NEVER seeks backwards and NEVER calls player.seekTo() automatically (zero repeat/loop bugs).
 *  - Uses only video.buffered + video.currentTime (single consistent MSE clock).
 *  - Smoothly builds a safety buffer cushion via pitch-preserved micro-pacing (0.92x–1.05x).
 *  - Jumps strictly FORWARD over verified MSE buffer gaps when genuinely stuck.
 *  - Automatically resumes playback after Wi-Fi drops / network reconnects.
 *  - Blocks software AV1 (and optionally VP9) for hardware-accelerated decoding.
 *  - Caps max quality smoothly via upper-bound ABR range on repeated stalls.
 */
(function () {
  'use strict';

  if (window.__STREAMFLOW_ENGINE_V2__) return;
  window.__STREAMFLOW_ENGINE_V2__ = true;

  // Never run playback engine inside live chat iframes
  if (location.pathname.startsWith('/live_chat')) return;

  const CHANNEL = 'STREAMFLOW_YT_LIVE_V2';
  const STORAGE_CACHE_KEY = '__streamflow_yt_settings_v2__';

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

  const DEFAULT_SETTINGS = {
    unlocked: false,
    enabled: true,
    mode: 'smooth',
    targetBufferSec: 5.0,
    minBufferSec: 2.2,
    slowdownRate: 0.94,
    catchupRate: 1.04,
    codecMode: 'no_av1',
    maxQuality: 'auto'
  };

  function readCachedSettings() {
    try {
      const raw = window.localStorage.getItem(STORAGE_CACHE_KEY);
      if (raw) {
        return Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw));
      }
    } catch (_) {}
    return Object.assign({}, DEFAULT_SETTINGS);
  }

  function writeCachedSettings(settings) {
    try {
      window.localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(settings));
    } catch (_) {}
  }

  const state = {
    settings: readCachedSettings(),
    video: null,
    player: null,
    videoId: '',
    isLive: false,
    isActive: false,
    status: 'idle', // 'idle' | 'smooth' | 'buffering_cushion' | 'catching_up' | 'recovering' | 'paused'
    bufferAhead: 0,
    engineControlledRate: 1.0,
    inCushionBuild: false,
    lastTime: -1,
    lastProgressAt: Date.now(),
    waitingSince: 0,
    lastGapJumpAt: 0,
    lastQualityAdjustAt: 0,
    stallTimestamps: [],
    stallsSmoothed: 0,
    currentQuality: 'auto',
    maxQualityAppliedForVideo: '',
    lastDroppedSample: { dropped: 0, total: 0, at: 0 },
    lastTelemetrySentAt: 0,
    wasPlayingBeforeOffline: false
  };

  /* ---------------------------------------------------------------------------
   * 1. HARDWARE CODEC OPTIMIZATION (document_start)
   * ------------------------------------------------------------------------- */
  function shouldBlockMimeType(mime) {
    if (!mime || typeof mime !== 'string') return false;
    if (!state.settings.unlocked || !state.settings.enabled) return false;
    const mode = state.settings.codecMode;
    if (!mode || mode === 'default') return false;

    const lower = mime.toLowerCase();
    if (lower.includes('av01') || lower.includes('codecs="av1') || lower.includes('codecs=av1')) {
      return true;
    }
    if (mode === 'h264_only') {
      if (
        lower.includes('vp09') ||
        lower.includes('vp9') ||
        lower.includes('vp8') ||
        lower.includes('vp08')
      ) {
        return true;
      }
    }
    return false;
  }

  function installCodecFilter() {
    const patchMediaSource = (ctor) => {
      if (!ctor || typeof ctor.isTypeSupported !== 'function') return;
      const orig = ctor.isTypeSupported.bind(ctor);
      ctor.isTypeSupported = function (mime) {
        if (shouldBlockMimeType(mime)) return false;
        return orig(mime);
      };
    };

    try {
      patchMediaSource(window.MediaSource);
      patchMediaSource(window.ManagedMediaSource);
    } catch (_) {}

    try {
      if (window.HTMLMediaElement && HTMLMediaElement.prototype.canPlayType) {
        const origCanPlay = HTMLMediaElement.prototype.canPlayType;
        HTMLMediaElement.prototype.canPlayType = function (mime) {
          if (shouldBlockMimeType(mime)) return '';
          return origCanPlay.call(this, mime);
        };
      }
    } catch (_) {}
  }

  installCodecFilter();

  /* ---------------------------------------------------------------------------
   * 2. BACKGROUND TAB & WI-FI RECONNECT PROTECTION
   * ------------------------------------------------------------------------- */
  document.addEventListener(
    'visibilitychange',
    (event) => {
      if (state.settings.unlocked && state.settings.enabled && state.isActive && state.video && !state.video.paused) {
        event.stopImmediatePropagation();
      }
    },
    true
  );

  window.addEventListener('offline', () => {
    if (state.video && !state.video.paused) {
      state.wasPlayingBeforeOffline = true;
    }
  });

  window.addEventListener('online', () => {
    if (!state.settings.unlocked || !state.settings.enabled || !state.isActive || !state.video) return;
    // Gently nudge playback awake after a Wi-Fi drop without seeking backwards
    if (state.wasPlayingBeforeOffline || !state.video.paused) {
      state.wasPlayingBeforeOffline = false;
      state.video.play().catch(() => {});
    }
  });

  /* ---------------------------------------------------------------------------
   * 3. PLAYER & LIVE STREAM DETECTION
   * ------------------------------------------------------------------------- */
  function getPlayerElement() {
    const el = document.getElementById('movie_player');
    if (el && typeof el.getVideoData === 'function') return el;
    return null;
  }

  function getMainVideoElement(player) {
    if (player) {
      const v = player.querySelector('video.html5-main-video') || player.querySelector('video');
      if (v) return v;
    }
    return document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function isAdPlaying(player) {
    if (!player) return false;
    return (
      player.classList.contains('ad-showing') ||
      player.classList.contains('ad-interrupting')
    );
  }

  function detectIsLive(player) {
    try {
      if (player && typeof player.getVideoData === 'function') {
        const vd = player.getVideoData();
        if (vd && (vd.isLive === true || vd.isLivePlayback === true)) {
          return true;
        }
      }
    } catch (_) {}

    try {
      if (player) {
        if (player.classList.contains('ytp-live')) return true;
        const badge = player.querySelector('.ytp-live-badge');
        if (badge && badge.offsetParent !== null) {
          const style = window.getComputedStyle(badge);
          if (style && style.display !== 'none' && style.visibility !== 'hidden') {
            return true;
          }
        }
      }
    } catch (_) {}

    return location.pathname.startsWith('/live/');
  }

  function getVideoMetadata(player) {
    let videoId = '';
    let title = '';
    try {
      if (player && typeof player.getVideoData === 'function') {
        const vd = player.getVideoData();
        if (vd) {
          videoId = vd.video_id || '';
          title = vd.title || '';
        }
      }
    } catch (_) {}
    return { videoId, title };
  }

  /* ---------------------------------------------------------------------------
   * 4. PURE MSE BUFFER INSPECTION (single clock, zero duration mismatch)
   * ------------------------------------------------------------------------- */
  function inspectBuffer(video) {
    const t = video.currentTime;
    const ranges = video.buffered;
    let bufferAhead = 0;
    let forwardGapTarget = null;

    if (ranges && ranges.length > 0) {
      for (let i = 0; i < ranges.length; i++) {
        const start = ranges.start(i);
        const end = ranges.end(i);

        // Active buffered range containing currentTime
        if (t >= start - 0.25 && t <= end + 0.05) {
          bufferAhead = Math.max(0, end - t);
        }

        // Verified forward-only MSE gap (between 0.1s and 4.0s strictly ahead with >= 0.8s playable data)
        if (start > t + 0.1 && start - t <= 4.0 && end - start >= 0.8) {
          if (forwardGapTarget === null || start < forwardGapTarget) {
            forwardGapTarget = start + 0.1;
          }
        }
      }
    }

    return { bufferAhead, forwardGapTarget };
  }

  /* ---------------------------------------------------------------------------
   * 5. SMOOTH PLAYBACK RATE PACING (never seeks, never repeats frames)
   * ------------------------------------------------------------------------- */
  function isUserUsingCustomSpeed(video) {
    const r = video.playbackRate;
    const diffFromEngine = Math.abs(r - state.engineControlledRate);
    const diffFromNormal = Math.abs(r - 1.0);
    return diffFromEngine > 0.03 && diffFromNormal > 0.03;
  }

  function setGentleRate(video, targetRate) {
    const clamped = Math.max(0.88, Math.min(1.08, Number(targetRate.toFixed(3))));
    try {
      if ('preservesPitch' in video) video.preservesPitch = true;
      else if ('mozPreservesPitch' in video) video.mozPreservesPitch = true;
      else if ('webkitPreservesPitch' in video) video.webkitPreservesPitch = true;
    } catch (_) {}

    if (Math.abs(video.playbackRate - clamped) >= 0.005) {
      video.playbackRate = clamped;
    }
    state.engineControlledRate = clamped;
  }

  function restoreNormalSpeedIfOwned(video) {
    if (!video) return;
    if (
      Math.abs(video.playbackRate - state.engineControlledRate) <= 0.03 &&
      state.engineControlledRate !== 1.0
    ) {
      setGentleRate(video, 1.0);
    }
  }

  /* ---------------------------------------------------------------------------
   * 6. NON-LOOPING ADAPTIVE QUALITY CAP (uses upper-bound ABR range)
   * ------------------------------------------------------------------------- */
  function readCurrentQuality(player) {
    try {
      if (player && typeof player.getPlaybackQuality === 'function') {
        return player.getPlaybackQuality() || 'auto';
      }
    } catch (_) {}
    return 'auto';
  }

  function getAvailableQualities(player) {
    try {
      if (player && typeof player.getAvailableQualityLevels === 'function') {
        const levels = player.getAvailableQualityLevels();
        if (Array.isArray(levels)) {
          return levels.filter((q) => q && q !== 'auto' && QUALITY_ORDER.includes(q));
        }
      }
    } catch (_) {}
    return [];
  }

  function capQualityUpperBound(player, maxAllowedQuality) {
    if (!player || !maxAllowedQuality || maxAllowedQuality === 'auto') return false;
    const available = getAvailableQualities(player);
    if (!available.length) return false;

    const capIdx = QUALITY_ORDER.indexOf(maxAllowedQuality);
    if (capIdx === -1) return false;

    const lowest = available[available.length - 1];
    const highestAllowed = available.find((q) => QUALITY_ORDER.indexOf(q) >= capIdx) || lowest;

    try {
      // Allow YouTube ABR to step down smoothly below highestAllowed if Wi-Fi drops further
      if (typeof player.setPlaybackQualityRange === 'function') {
        player.setPlaybackQualityRange(lowest, highestAllowed);
      }
      const current = readCurrentQuality(player);
      const curIdx = QUALITY_ORDER.indexOf(current);
      if (curIdx !== -1 && curIdx < QUALITY_ORDER.indexOf(highestAllowed)) {
        if (typeof player.setPlaybackQuality === 'function') {
          player.setPlaybackQuality(highestAllowed);
        }
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function stepDownMaxQualityOnce(player, now) {
    if (!player || now - state.lastQualityAdjustAt < 30000) return false;
    const available = getAvailableQualities(player);
    if (available.length < 2) return false;

    const current = readCurrentQuality(player);
    const curIdx = available.indexOf(current);
    const nextIdx = curIdx >= 0 ? curIdx + 1 : 1;
    if (nextIdx >= available.length) return false;

    const nextQuality = available[nextIdx];
    // Do not drop below 360p automatically
    if (QUALITY_ORDER.indexOf(nextQuality) > QUALITY_ORDER.indexOf('medium')) {
      return false;
    }

    if (capQualityUpperBound(player, nextQuality)) {
      state.lastQualityAdjustAt = now;
      return true;
    }
    return false;
  }

  /* ---------------------------------------------------------------------------
   * 7. VIDEO EVENT LISTENERS & MAIN LOOP
   * ------------------------------------------------------------------------- */
  function attachVideoListeners(video) {
    if (!video || video.__sfV2Attached) return;
    video.__sfV2Attached = true;

    video.addEventListener('waiting', () => {
      if (!state.waitingSince) state.waitingSince = Date.now();
    });

    video.addEventListener('stalled', () => {
      if (!state.waitingSince) state.waitingSince = Date.now();
    });

    video.addEventListener('playing', () => {
      state.waitingSince = 0;
      state.lastProgressAt = Date.now();
    });

    video.addEventListener('canplay', () => {
      // Auto-resume cleanly if playback was waiting after a network hiccup
      if (state.settings.enabled && state.isActive && state.waitingSince && !video.paused) {
        video.play().catch(() => {});
      }
    });

    video.addEventListener('timeupdate', () => {
      if (video.currentTime > state.lastTime + 0.02 || Math.abs(video.currentTime - state.lastTime) > 2.0) {
        state.lastTime = video.currentTime;
        state.lastProgressAt = Date.now();
        state.waitingSince = 0;
      }
    });
  }

  function checkDroppedFrames(video, player, now) {
    if (typeof video.getVideoPlaybackQuality !== 'function') return;
    try {
      const q = video.getVideoPlaybackQuality();
      const dropped = q.droppedVideoFrames || 0;
      const total = q.totalVideoFrames || 0;

      if (state.lastDroppedSample.at === 0) {
        state.lastDroppedSample = { dropped, total, at: now };
        return;
      }

      if (now - state.lastDroppedSample.at >= 12000) {
        const dDrop = dropped - state.lastDroppedSample.dropped;
        const dTot = total - state.lastDroppedSample.total;
        state.lastDroppedSample = { dropped, total, at: now };

        if (dTot >= 180 && dDrop / dTot > 0.18) {
          stepDownMaxQualityOnce(player, now);
        }
      }
    } catch (_) {}
  }

  function tick() {
    const now = Date.now();
    const player = getPlayerElement();
    const video = getMainVideoElement(player);

    state.player = player;
    state.video = video;

    if (!video) {
      state.isActive = false;
      state.status = 'idle';
      return;
    }

    attachVideoListeners(video);

    const meta = getVideoMetadata(player);
    if (meta.videoId && meta.videoId !== state.videoId) {
      state.videoId = meta.videoId;
      state.lastTime = video.currentTime;
      state.lastProgressAt = now;
      state.waitingSince = 0;
      state.stallTimestamps = [];
      state.inCushionBuild = false;
      state.maxQualityAppliedForVideo = '';
      state.lastDroppedSample = { dropped: 0, total: 0, at: 0 };
    }

    state.isLive = detectIsLive(player);
    state.currentQuality = readCurrentQuality(player);

    // Stay completely out of the way when locked, disabled, not live, or during an ad
    const shouldRun = state.settings.unlocked && state.settings.enabled && state.isLive && !isAdPlaying(player);
    state.isActive = shouldRun;

    const buf = inspectBuffer(video);
    state.bufferAhead = Number(buf.bufferAhead.toFixed(1));

    if (!shouldRun) {
      restoreNormalSpeedIfOwned(video);
      state.status = 'idle';
      maybeEmitTelemetry(meta.title, now);
      return;
    }

    // Apply Weak Wi-Fi max quality upper bound once per stream
    if (state.settings.maxQuality && state.settings.maxQuality !== 'auto') {
      if (state.maxQualityAppliedForVideo !== state.videoId) {
        if (capQualityUpperBound(player, state.settings.maxQuality) && state.videoId) {
          state.maxQualityAppliedForVideo = state.videoId;
        }
      }
    }

    if (video.paused || video.ended || video.seeking) {
      state.status = 'paused';
      state.lastProgressAt = now;
      state.waitingSince = 0;
      maybeEmitTelemetry(meta.title, now);
      return;
    }

    // Track forward playback progress
    if (video.currentTime > state.lastTime + 0.02) {
      state.lastTime = video.currentTime;
      state.lastProgressAt = now;
      state.waitingSince = 0;
    }

    checkDroppedFrames(video, player, now);

    // 1. FORWARD-ONLY MSE GAP JUMP (never backwards, strict 10s cooldown)
    const frozenMs = now - state.lastProgressAt;
    const waitingMs = state.waitingSince ? now - state.waitingSince : 0;

    if (
      buf.forwardGapTarget !== null &&
      buf.forwardGapTarget > video.currentTime + 0.08 &&
      (frozenMs >= 1500 || waitingMs >= 1500) &&
      now - state.lastGapJumpAt >= 10000
    ) {
      state.lastGapJumpAt = now;
      state.status = 'recovering';
      try {
        // Direct forward step over an empty MSE gap (never player.seekTo!)
        video.currentTime = buf.forwardGapTarget;
        video.play().catch(() => {});
        state.lastTime = buf.forwardGapTarget;
        state.lastProgressAt = now;
        state.waitingSince = 0;
        state.stallsSmoothed += 1;
      } catch (_) {}
      maybeEmitTelemetry(meta.title, now);
      return;
    }

    // 2. GENUINE STALL TRACKING -> ADAPTIVE QUALITY STEP-DOWN (no backward seeking!)
    if (frozenMs >= 3500 && waitingMs >= 3500 && video.readyState < 3) {
      state.status = 'recovering';
      const lastRecorded = state.stallTimestamps[state.stallTimestamps.length - 1] || 0;
      if (now - lastRecorded >= 10000) {
        state.stallTimestamps = state.stallTimestamps.filter((ts) => now - ts < 60000);
        state.stallTimestamps.push(now);
        if (state.stallTimestamps.length >= 2) {
          if (stepDownMaxQualityOnce(player, now)) {
            state.stallTimestamps = [];
          }
        }
      }
      maybeEmitTelemetry(meta.title, now);
      return;
    }

    // 3. PURE MICRO-PACING ANTI-BUFFER CUSHION (zero seeking, zero frame repeats)
    if (!isUserUsingCustomSpeed(video)) {
      const targetBuf = Number(state.settings.targetBufferSec) || 5.0;
      const minBuf = Number(state.settings.minBufferSec) || 2.2;
      const slowRate = Number(state.settings.slowdownRate) || 0.94;
      const fastRate = Number(state.settings.catchupRate) || 1.04;

      if (buf.bufferAhead < minBuf) {
        // Buffer dipping low -> gently slow down so buffer refills without stalling
        setGentleRate(video, slowRate);
        state.status = 'buffering_cushion';
        if (!state.inCushionBuild) {
          state.inCushionBuild = true;
          state.stallsSmoothed += 1;
        }
      } else if (state.inCushionBuild && buf.bufferAhead < Math.min(targetBuf, minBuf + 1.5)) {
        // Hysteresis band so speed stays smooth and doesn't oscillate
        setGentleRate(video, slowRate);
        state.status = 'buffering_cushion';
      } else if (buf.bufferAhead > targetBuf + 4.5) {
        // Very deep buffer accumulated -> gently ease slightly faster without ever jumping
        state.inCushionBuild = false;
        setGentleRate(video, fastRate);
        state.status = 'catching_up';
      } else {
        state.inCushionBuild = false;
        setGentleRate(video, 1.0);
        state.status = 'smooth';
      }
    }

    maybeEmitTelemetry(meta.title, now);
  }

  /* ---------------------------------------------------------------------------
   * 8. BRIDGE MESSAGING
   * ------------------------------------------------------------------------- */
  function emitTelemetry(videoTitle) {
    window.postMessage(
      {
        channel: CHANNEL,
        source: 'page',
        type: 'TELEMETRY',
        payload: {
          isLive: state.isLive,
          isActive: state.isActive,
          status: state.status,
          bufferAhead: state.bufferAhead,
          playbackRate: state.video ? Number(state.video.playbackRate.toFixed(2)) : 1.0,
          qualityLabel: QUALITY_LABELS[state.currentQuality] || state.currentQuality || 'Auto',
          stallsSmoothed: state.stallsSmoothed,
          videoTitle: videoTitle || document.title.replace(/ - YouTube$/, '')
        }
      },
      '*'
    );
  }

  function maybeEmitTelemetry(videoTitle, now) {
    if (now - state.lastTelemetrySentAt < 1000) return;
    state.lastTelemetrySentAt = now;
    emitTelemetry(videoTitle);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL || data.source !== 'bridge') return;

    if (data.type === 'SETTINGS_UPDATE' && data.payload) {
      state.settings = Object.assign({}, DEFAULT_SETTINGS, data.payload);
      writeCachedSettings(state.settings);
      state.maxQualityAppliedForVideo = '';
      if ((!state.settings.unlocked || !state.settings.enabled) && state.video) {
        restoreNormalSpeedIfOwned(state.video);
      }
    } else if (data.type === 'REQUEST_TELEMETRY') {
      const meta = getVideoMetadata(state.player);
      emitTelemetry(meta.title);
    }
  });

  window.postMessage(
    {
      channel: CHANNEL,
      source: 'page',
      type: 'ENGINE_READY',
      payload: null
    },
    '*'
  );

  window.setInterval(tick, 400);
})();
