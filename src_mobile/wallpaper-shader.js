// ============================================================================
// LIVING WALLPAPER ENGINE v3 (Mobile Hardware <video> Dual-Deck + Zero-Shake GLSL)
// - Supports custom looping .mp4/.webm wallpapers (IndexedDB Blob) & theme videos
// - Zero UV-jelly shaking on 9:16 mobile artworks: crisp stationary backgrounds +
//   procedural atmospheric weather & light layers (~30 FPS, auto-paused offscreen)
// ============================================================================
(function () {
  'use strict';

  const canvas = document.getElementById('bg-shader-canvas');
  if (!canvas) return;
  const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const STYLE_MODES = {
    zen: 0,
    lofi: 1,
    synthwave: 2,
    ocean: 3,
    forest: 4,
    aurora: 5,
    sakura: 6,
    midnight: 7,
    cyber: 8
  };

  function getThemeState() {
    const root = document.documentElement;
    const style = STYLE_MODES[root.dataset.style] !== undefined ? root.dataset.style : 'zen';
    const mode = STYLE_MODES[style];
    const isLight = root.dataset.theme === 'light' ? 1 : 0;
    const suffix = isLight ? 'light' : 'dark';
    return {
      key: `${style}:${isLight}`,
      style,
      mode,
      isLight,
      url: mode <= 5 ? `../assets/themes/mobile/${style}-${suffix}-mobile.jpg` : null,
      videoUrl: mode <= 5 ? `../assets/themes/mobile/${style}-${suffix}-mobile.mp4` : null
    };
  }

  // --------------------------------------------------------------------------
  // 1. HARDWARE DUAL-DECK <video> WALLPAPER PLAYER (MOBILE)
  // --------------------------------------------------------------------------
  const missingThemeVideos = new Set();
  let customMediaUrl = '';
  let customMediaKind = 'video';
  let liveWallpaperEnabled = true;
  let videoStage = null;
  let videoDecks = [];
  let imageDeck = null;
  let activeDeckIdx = 0;
  let activeVideoSrc = '';
  let videoPlaying = false;
  let videoReqToken = 0;
  let dynBgActive = false;
  let backdropCanvas = null;
  let backdropTimer = null;
  let mediaFitMode = 'smart';
  let mediaPosX = 50;
  let lastMediaAspect = { width: 0, height: 0, isLandscape: false, kind: 'video', isCustom: false };

  function ensureVideoStage() {
    if (videoStage) return videoStage;
    videoStage = document.getElementById('bg-video-stage');
    if (!videoStage) {
      videoStage = document.createElement('div');
      videoStage.id = 'bg-video-stage';
      videoStage.setAttribute('aria-hidden', 'true');
      canvas.insertAdjacentElement('afterend', videoStage);
    }
    backdropCanvas = document.createElement('canvas');
    backdropCanvas.className = 'bg-video-backdrop';
    backdropCanvas.width = 96;
    backdropCanvas.height = 96;
    videoStage.appendChild(backdropCanvas);
    videoDecks = [0, 1].map(() => {
      const v = document.createElement('video');
      v.className = 'bg-video-deck';
      v.muted = true;
      v.defaultMuted = true;
      v.volume = 0;
      v.loop = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.disableRemotePlayback = true;
      v.setAttribute('muted', '');
      v.setAttribute('loop', '');
      v.setAttribute('playsinline', '');
      videoStage.appendChild(v);
      return v;
    });
    imageDeck = document.createElement('img');
    imageDeck.className = 'bg-video-deck bg-image-deck';
    imageDeck.alt = '';
    videoStage.appendChild(imageDeck);
    return videoStage;
  }

  function stopBackdropLoop() {
    if (backdropTimer) {
      clearInterval(backdropTimer);
      backdropTimer = null;
    }
  }

  function paintBackdropFrom(srcEl, sw, sh) {
    if (!backdropCanvas || !srcEl || !sw || !sh) return;
    try {
      const ctx2 = backdropCanvas.getContext('2d');
      if (!ctx2) return;
      ctx2.drawImage(srcEl, 0, 0, backdropCanvas.width, backdropCanvas.height);
    } catch (_) {}
  }

  function applyMediaPresentation(targetEl, sw, sh, isCustom) {
    if (!targetEl || !videoStage) return;
    const isLandscape = Boolean(sw > 0 && sh > 0 && (sw / sh) > 1.08);
    lastMediaAspect = { width: sw || 0, height: sh || 0, isLandscape, kind: customMediaKind, isCustom: Boolean(isCustom) };

    const useContain = Boolean(isCustom) && (
      mediaFitMode === 'contain' || (mediaFitMode === 'smart' && isLandscape)
    );

    targetEl.classList.toggle('fit-contain', useContain);
    targetEl.classList.toggle('fit-cover', !useContain);
    targetEl.style.objectPosition = useContain ? '50% 50%' : `${Math.max(0, Math.min(100, mediaPosX))}% 50%`;
    videoStage.classList.toggle('contain-backdrop', useContain);

    stopBackdropLoop();
    if (useContain) {
      paintBackdropFrom(targetEl, sw, sh);
      if (targetEl.tagName === 'VIDEO') {
        backdropTimer = setInterval(() => {
          if (document.hidden || dynBgActive || !videoPlaying) return;
          paintBackdropFrom(targetEl, sw, sh);
        }, 450);
      }
    }
  }

  function refreshActivePresentation() {
    if (!videoStage || !videoPlaying) return;
    if (imageDeck && imageDeck.classList.contains('visible')) {
      applyMediaPresentation(imageDeck, imageDeck.naturalWidth, imageDeck.naturalHeight, Boolean(customMediaUrl));
      return;
    }
    const deck = videoDecks[activeDeckIdx];
    if (deck && deck.classList.contains('visible')) {
      applyMediaPresentation(deck, deck.videoWidth, deck.videoHeight, Boolean(customMediaUrl));
    }
  }

  function teardownDeck(deck) {
    if (!deck) return;
    deck.classList.remove('visible', 'fit-contain', 'fit-cover');
    try {
      deck.pause();
      deck.removeAttribute('src');
      deck.load();
    } catch {}
  }

  function hideAllVideos() {
    videoReqToken++;
    activeVideoSrc = '';
    videoPlaying = false;
    stopBackdropLoop();
    if (videoStage) videoStage.classList.remove('active', 'contain-backdrop');
    if (imageDeck) {
      imageDeck.classList.remove('visible', 'fit-contain', 'fit-cover');
      imageDeck.removeAttribute('src');
    }
    if (document.body) document.body.classList.remove('video-wallpaper-active');
    videoDecks.forEach(teardownDeck);
    ensureShaderRunning();
  }

  function pauseOrResumeVideoByVisibility() {
    if (!videoPlaying || !videoDecks.length) return;
    const deck = videoDecks[activeDeckIdx];
    if (!deck || !activeVideoSrc) return;
    const shouldPause = document.hidden || dynBgActive;
    if (shouldPause) {
      if (!deck.paused) {
        try { deck.pause(); } catch {}
      }
    } else if (deck.paused) {
      deck.muted = true;
      deck.play().catch(() => {});
    }
  }

  function switchVideoSource(targetUrl, isThemeAsset) {
    if (!targetUrl || (isThemeAsset && (reducedMotion || !liveWallpaperEnabled))) {
      hideAllVideos();
      return;
    }
    if (isThemeAsset && missingThemeVideos.has(targetUrl)) {
      hideAllVideos();
      return;
    }
    ensureVideoStage();
    if (activeVideoSrc === targetUrl && videoPlaying) {
      pauseOrResumeVideoByVisibility();
      return;
    }

    const token = ++videoReqToken;
    const nextIdx = 1 - activeDeckIdx;
    const nextDeck = videoDecks[nextIdx];
    const prevDeck = videoDecks[activeDeckIdx];

    teardownDeck(nextDeck);
    nextDeck.muted = true;
    nextDeck.defaultMuted = true;
    nextDeck.volume = 0;

    let settled = false;
    const onReady = () => {
      if (settled || token !== videoReqToken) return;
      settled = true;
      cleanupListeners();

      activeDeckIdx = nextIdx;
      activeVideoSrc = targetUrl;
      videoPlaying = true;
      videoStage.classList.add('active');
      if (document.body) document.body.classList.add('video-wallpaper-active');
      applyMediaPresentation(nextDeck, nextDeck.videoWidth, nextDeck.videoHeight, !isThemeAsset);
      nextDeck.classList.add('visible');
      prevDeck.classList.remove('visible');

      if (!document.hidden && !dynBgActive) {
        nextDeck.play().catch(() => {});
      }
      setTimeout(() => {
        if (token === videoReqToken && prevDeck !== videoDecks[activeDeckIdx]) {
          teardownDeck(prevDeck);
        }
      }, 520);
    };

    const onError = () => {
      if (settled || token !== videoReqToken) return;
      settled = true;
      cleanupListeners();
      if (isThemeAsset) missingThemeVideos.add(targetUrl);
      teardownDeck(nextDeck);
      if (!activeVideoSrc || activeVideoSrc === targetUrl) {
        hideAllVideos();
      }
    };

    function cleanupListeners() {
      nextDeck.removeEventListener('loadeddata', onReady);
      nextDeck.removeEventListener('canplay', onReady);
      nextDeck.removeEventListener('error', onError);
    }

    nextDeck.addEventListener('loadeddata', onReady, { once: true });
    nextDeck.addEventListener('canplay', onReady, { once: true });
    nextDeck.addEventListener('error', onError, { once: true });
    nextDeck.src = targetUrl;
    nextDeck.load();
  }

  function switchImageSource(targetUrl) {
    ensureVideoStage();
    videoReqToken++;
    videoDecks.forEach(teardownDeck);
    activeVideoSrc = targetUrl;
    videoPlaying = true;
    imageDeck.onload = () => {
      videoStage.classList.add('active');
      applyMediaPresentation(imageDeck, imageDeck.naturalWidth, imageDeck.naturalHeight, true);
      imageDeck.classList.add('visible');
      if (document.body) document.body.classList.add('video-wallpaper-active');
    };
    imageDeck.onerror = () => hideAllVideos();
    imageDeck.src = targetUrl;
  }

  function syncDesiredVideo(themeState) {
    if (customMediaUrl && customMediaKind === 'image') {
      switchImageSource(customMediaUrl);
      return;
    }
    if (imageDeck) {
      imageDeck.classList.remove('visible');
      imageDeck.removeAttribute('src');
    }
    if (customMediaUrl) {
      switchVideoSource(customMediaUrl, false);
      return;
    }
    if (reducedMotion || !liveWallpaperEnabled) {
      hideAllVideos();
      return;
    }
    if (themeState && themeState.videoUrl && !missingThemeVideos.has(themeState.videoUrl)) {
      switchVideoSource(themeState.videoUrl, true);
    } else {
      hideAllVideos();
    }
  }

  function generateThumbnail(url, kind = 'video') {
    return new Promise((resolve) => {
      const tw = 220;
      const th = 140;
      const c = document.createElement('canvas');
      c.width = tw;
      c.height = th;
      const ctx2d = c.getContext('2d');
      if (!ctx2d || !url) { resolve(''); return; }

      const drawCover = (srcEl, sw, sh) => {
        try {
          const sRatio = Math.max(0.01, sw / Math.max(1, sh));
          const tRatio = tw / th;
          let sx = 0, sy = 0, cw = sw, ch = sh;
          if (sRatio > tRatio) { cw = sh * tRatio; sx = (sw - cw) * 0.5; }
          else { ch = sw / tRatio; sy = (sh - ch) * 0.5; }
          ctx2d.drawImage(srcEl, sx, sy, cw, ch, 0, 0, tw, th);
          resolve(c.toDataURL('image/jpeg', 0.75));
        } catch {
          resolve('');
        }
      };

      if (kind === 'image') {
        const img = new Image();
        img.onload = () => drawCover(img, img.naturalWidth || tw, img.naturalHeight || th);
        img.onerror = () => resolve('');
        img.src = url;
        return;
      }

      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      let done = false;
      const finish = (thumb) => {
        if (done) return;
        done = true;
        try { v.pause(); v.removeAttribute('src'); v.load(); } catch {}
        resolve(thumb || '');
      };
      const timer = setTimeout(() => finish(''), 7000);
      v.onloadedmetadata = () => {
        const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 2;
        v.currentTime = Math.min(1.0, dur * 0.22);
      };
      v.onseeked = () => {
        clearTimeout(timer);
        drawCover(v, v.videoWidth || tw, v.videoHeight || th);
        done = true;
        try { v.pause(); v.removeAttribute('src'); v.load(); } catch {}
      };
      v.onerror = () => { clearTimeout(timer); finish(''); };
      v.src = url;
    });
  }

  window.mintpyWallpaperVideo = {
    setCustomUrl(url) {
      this.setCustomMedia(url, 'video');
    },
    setCustomMedia(url, kind = 'video') {
      const clean = typeof url === 'string' ? url.trim() : '';
      const normKind = kind === 'image' ? 'image' : 'video';
      if (clean === customMediaUrl && normKind === customMediaKind) return;
      customMediaUrl = clean;
      customMediaKind = normKind;
      syncDesiredVideo(currState);
    },
    generateThumbnail,
    setEnabled(enabled) {
      liveWallpaperEnabled = enabled !== false;
      syncDesiredVideo(currState);
      ensureShaderRunning();
    },
    setMediaFit(fitMode, posX = 50) {
      mediaFitMode = (fitMode === 'cover' || fitMode === 'contain') ? fitMode : 'smart';
      mediaPosX = Number.isFinite(Number(posX)) ? Math.max(0, Math.min(100, Number(posX))) : 50;
      refreshActivePresentation();
    },
    getMediaInfo() {
      return { ...lastMediaAspect, fitMode: mediaFitMode, posX: mediaPosX };
    },
    isVideoActive() {
      return videoPlaying && !!activeVideoSrc;
    }
  };

  if (reducedMotion) return;

  // --------------------------------------------------------------------------
  // 2. ZERO-SHAKE CRISP ARTWORK + PROCEDURAL WEATHER/LIGHT GLSL SHADER v3
  // --------------------------------------------------------------------------
  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power'
  });
  if (!gl) return;

  const VS_SRC = `
    attribute vec2 a_pos;
    varying vec2 v_uv;
    void main() {
      v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }
  `;

  const FS_SRC = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif

    varying vec2 v_uv;
    uniform sampler2D u_texPrev;
    uniform sampler2D u_texCurr;
    uniform vec2 u_res;
    uniform vec2 u_prevRes;
    uniform vec2 u_currRes;
    uniform float u_prevMode;
    uniform float u_currMode;
    uniform float u_prevLight;
    uniform float u_currLight;
    uniform float u_fade;
    uniform float u_time;
    uniform float u_energy;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    vec2 hash22(vec2 p) {
      float n = hash21(p);
      return vec2(n, hash21(p + n + 17.13));
    }

    float vnoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      float a = hash21(i);
      float b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0));
      float d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float a = 0.5;
      for (int i = 0; i < 3; i++) {
        v += a * vnoise(p);
        p = p * 2.02 + vec2(9.1, 4.7);
        a *= 0.5;
      }
      return v;
    }

    // Crisp stationary cover UV — zero UV shaking!
    vec2 coverUV(vec2 uv, vec2 canvasRes, vec2 texRes) {
      float ca = max(0.001, canvasRes.x / max(1.0, canvasRes.y));
      float ta = max(0.001, texRes.x / max(1.0, texRes.y));
      vec2 res = uv;
      if (ca > ta) {
        float s = ta / ca;
        res.y = (uv.y - 0.5) * s + 0.5;
      } else {
        float s = ca / ta;
        res.x = (uv.x - 0.5) * s + 0.5;
      }
      return clamp(res, vec2(0.002), vec2(0.998));
    }

    float rainLayer(vec2 uv, float t, float scale, float speed) {
      vec2 aspect = vec2(u_res.x / max(1.0, u_res.y), 1.0);
      vec2 st = uv * aspect * scale;
      vec2 id = floor(st);
      st.y += t * speed * (0.75 + 0.5 * hash21(vec2(id.x, 0.0)));
      id = floor(st);
      vec2 f = fract(st) - 0.5;
      vec2 rnd = hash22(id);
      if (rnd.x < 0.44) return 0.0;
      float dropX = (rnd.y - 0.5) * 0.52 + sin(uv.y * 20.0 + rnd.y * 6.28) * 0.12 * (0.5 - f.y);
      vec2 d = f - vec2(dropX, 0.0);
      d.y *= 0.52;
      float head = smoothstep(0.11, 0.02, length(d));
      float trail = smoothstep(0.045, 0.006, abs(f.x - dropX)) * smoothstep(-0.02, 0.48, f.y) * 0.65;
      return head + trail;
    }

    float driftingOrbs(vec2 uv, float t, float grid, vec2 vel, float radius, float twinkleSpd) {
      vec2 aspect = vec2(u_res.x / max(1.0, u_res.y), 1.0);
      vec2 p = uv * aspect * grid + vel * t;
      vec2 id = floor(p);
      vec2 f = fract(p) - 0.5;
      vec2 rnd = hash22(id);
      if (rnd.x < 0.48) return 0.0;
      vec2 offset = (rnd - 0.5) * 0.54 + vec2(sin(t * 1.1 + rnd.x * 10.0), cos(t * 0.9 + rnd.y * 10.0)) * 0.11;
      float glow = smoothstep(radius, radius * 0.14, length(f - offset));
      return glow * (0.45 + 0.55 * sin(t * twinkleSpd + rnd.y * 22.0));
    }

    vec3 proceduralStyle(float mode, float isLight, vec2 u, float t, float spd) {
      vec2 centerShift = vec2(sin(t * 0.34 * spd), cos(t * 0.28 * spd)) * 0.09;

      // 6: Sakura Night
      if (mode < 6.5) {
        vec2 p1 = vec2(0.22, 0.20) + centerShift;
        vec2 p2 = vec2(0.82, 0.30) - centerShift * 0.8;
        vec2 p3 = vec2(0.50, 0.86) + vec2(centerShift.y, -centerShift.x * 0.6);
        float d1 = exp(-dot(u - p1, u - p1) * 4.6);
        float d2 = exp(-dot(u - p2, u - p2) * 4.2);
        float d3 = exp(-dot(u - p3, u - p3) * 3.8);
        float silk = 0.5 + 0.5 * sin(u.x * 6.0 + u.y * 4.5 - t * 0.95 * spd);
        if (isLight < 0.5) {
          vec3 base = mix(vec3(0.075, 0.04, 0.11), vec3(0.14, 0.065, 0.17), u.y);
          base += vec3(0.92, 0.38, 0.62) * d1 * (0.34 + 0.12 * silk);
          base += vec3(0.60, 0.28, 0.88) * d2 * 0.30;
          base += vec3(0.90, 0.24, 0.40) * d3 * 0.24;
          return base;
        } else {
          vec3 base = mix(vec3(1.0, 0.95, 0.97), vec3(0.97, 0.85, 0.91), u.y);
          base -= vec3(0.01, 0.14, 0.07) * d1 * (0.45 + 0.14 * silk);
          base -= vec3(0.02, 0.16, 0.09) * d2 * 0.34;
          return base;
        }
      }

      // 7: Midnight Gold
      if (mode < 7.5) {
        vec2 p1 = vec2(0.76, 0.18) + centerShift * 0.8;
        vec2 p2 = vec2(0.20, 0.72) - centerShift * 0.9;
        float d1 = exp(-dot(u - p1, u - p1) * 5.0);
        float d2 = exp(-dot(u - p2, u - p2) * 3.8);
        float breathe = 0.72 + 0.28 * sin(t * 1.15 * spd);
        if (isLight < 0.5) {
          vec3 base = mix(vec3(0.038, 0.062, 0.125), vec3(0.09, 0.068, 0.12), u.y);
          base += vec3(0.95, 0.76, 0.42) * d1 * 0.36 * breathe;
          base += vec3(0.24, 0.52, 0.96) * d2 * (0.24 + 0.06 * sin(t * 0.8 + u.y * 4.0));
          return base;
        } else {
          vec3 base = mix(vec3(0.985, 0.972, 0.945), vec3(0.91, 0.88, 0.81), u.y);
          base += vec3(0.075, 0.04, -0.045) * d1 * 0.6 * breathe;
          base -= vec3(0.05, 0.035, 0.01) * d2 * 0.32;
          return base;
        }
      }

      // 8: Cyberpunk
      vec2 p1 = vec2(0.18, 0.24) + centerShift;
      vec2 p2 = vec2(0.84, 0.70) - centerShift;
      float d1 = exp(-dot(u - p1, u - p1) * 4.4);
      float d2 = exp(-dot(u - p2, u - p2) * 4.2);
      float sweep = pow(0.5 + 0.5 * sin(u.y * 6.5 - t * 1.55 * spd + u.x * 2.5), 2.0);
      if (isLight < 0.5) {
        vec3 base = mix(vec3(0.025, 0.042, 0.085), vec3(0.11, 0.058, 0.19), u.y);
        base += vec3(0.0, 0.92, 0.80) * d1 * (0.34 + 0.14 * sweep);
        base += vec3(0.98, 0.18, 0.60) * d2 * (0.30 + 0.14 * (1.0 - sweep));
        base += vec3(0.0, 0.12, 0.14) * pow(sweep, 4.0) * 0.5;
        return base;
      } else {
        vec3 base = mix(vec3(0.94, 0.98, 0.99), vec3(0.91, 0.89, 0.97), u.y);
        base -= vec3(0.14, 0.01, 0.03) * d1 * 0.42;
        base -= vec3(0.01, 0.16, 0.03) * d2 * (0.28 + 0.1 * sweep);
        return base;
      }
    }

    vec3 sampleLiving(sampler2D tex, vec2 texRes, float mode, float isLight, vec2 screenUV) {
      float t = u_time;
      float spd = u_energy;

      if (mode > 5.5) {
        return proceduralStyle(mode, isLight, screenUV, t, spd);
      }

      vec2 u = coverUV(screenUV, u_res, texRes);
      vec3 col = texture2D(tex, u).rgb;

      // 0: Zen mobile — stationary bamboo & kintsugi + gold glint + drifting embers/sunlight
      if (mode < 0.5) {
        if (isLight < 0.5) {
          float goldMask = smoothstep(0.05, 0.16, col.r - col.b) * smoothstep(0.16, 0.40, col.r);
          float glint = pow(max(0.0, sin(u.x * 5.0 - u.y * 5.5 - t * 0.92 * spd)), 4.0);
          col += col * goldMask * glint * 0.95;
          float embers = driftingOrbs(u, t * spd, 10.0, vec2(-0.14, 0.30), 0.095, 2.2);
          col += vec3(0.95, 0.74, 0.36) * embers * 0.32;
        } else {
          float dapple = fbm(vec2(u.x * 3.5 + t * 0.08 * spd, u.y * 2.8 - t * 0.06));
          col += vec3(0.05, 0.04, 0.02) * smoothstep(0.4, 0.78, dapple);
        }
        return col;
      }

      // 1: Lo-Fi mobile — stationary room + real sliding window raindrops + warm lamp/candle glow
      if (mode < 1.5) {
        if (isLight < 0.5) {
          float winMask = smoothstep(0.08, 0.11, u.x) * smoothstep(0.35, 0.31, u.x)
                        * smoothstep(0.01, 0.05, u.y) * smoothstep(0.84, 0.78, u.y);
          float rain = (rainLayer(u, t * spd, 16.0, 0.9) + rainLayer(u + 0.31, t * spd, 24.0, 1.2) * 0.6) * winMask;
          col += vec3(0.24, 0.30, 0.40) * rain * 0.85;

          float lum = dot(col, vec3(0.299, 0.587, 0.114));
          float lampMask = smoothstep(0.34, 0.75, lum) * smoothstep(0.06, 0.25, col.r - col.b);
          col += col * lampMask * (0.12 * sin(t * 2.3 * spd + u.x * 8.0) + 0.05 * cos(t * 4.1));
        } else {
          float sunShaft = exp(-pow((u.x * 0.9 + u.y * 0.4 - 0.55) * 2.6, 2.0));
          col += vec3(0.06, 0.045, 0.02) * sunShaft * (0.5 + 0.5 * sin(t * 1.1 * spd));
          float steamZone = exp(-dot(u - vec2(0.58, 0.72), u - vec2(0.58, 0.72)) * 28.0);
          float steam = fbm(vec2(u.x * 8.0, u.y * 6.0 + t * 0.55 * spd));
          col += vec3(0.12, 0.10, 0.08) * steamZone * smoothstep(0.45, 0.8, steam);
        }
        return col;
      }

      // 2: Synthwave mobile — stationary wireframe palms + 3D forward-scrolling neon grid energy
      if (mode < 2.5) {
        if (isLight < 0.5) {
          float mx = max(col.r, max(col.g, col.b));
          float mn = min(col.r, min(col.g, col.b));
          float sat = mx - mn;
          float floorMask = smoothstep(0.55, 0.62, u.y);
          float z = 1.0 / max(0.025, u.y - 0.53);
          float pulse = pow(0.5 + 0.5 * sin(z * 3.4 - t * 3.2 * spd), 4.0);
          float gridLines = smoothstep(0.08, 0.32, sat) * smoothstep(0.14, 0.44, mx);
          col += col * floorMask * gridLines * pulse * 1.15;

          float palmGlow = smoothstep(0.14, 0.44, sat) * smoothstep(0.60, 0.10, u.y);
          col += col * palmGlow * (0.22 * (0.5 + 0.5 * sin(t * 1.6 * spd + u.y * 4.0)));
        } else {
          float gridFloor = smoothstep(0.82, 0.88, u.y);
          float z = 1.0 / max(0.03, u.y - 0.79);
          float pulse = pow(0.5 + 0.5 * sin(z * 2.4 - t * 2.8 * spd), 3.5);
          col += vec3(0.08, 0.16, 0.20) * gridFloor * pulse * 0.8;
        }
        return col;
      }

      // 3: Ocean mobile — stationary underwater + volumetric sun-rays + rising bubbles / lagoon caustics
      if (mode < 3.5) {
        if (isLight < 0.5) {
          vec2 dir = u - vec2(0.5, -0.15);
          float ang = atan(dir.x, max(0.05, dir.y));
          float rays = pow(0.5 + 0.5 * sin(ang * 12.0 + t * 0.6 * spd), 3.0) * smoothstep(0.75, 0.0, u.y);
          col += vec3(0.04, 0.18, 0.26) * rays * 0.65;
          float bubbles = driftingOrbs(u, t * spd, 12.0, vec2(0.04, 0.40), 0.10, 2.2);
          col += vec3(0.24, 0.86, 0.98) * bubbles * 0.35;
        } else {
          float shoreMask = smoothstep(0.32, 0.78, u.y);
          float c1 = vnoise(vec2(u.x * 16.0 + t * 0.6 * spd, u.y * 16.0 - t * 0.45 * spd));
          float c2 = vnoise(vec2(u.x * 16.0 - t * 0.5 * spd, u.y * 16.0 + t * 0.5 * spd));
          float caustic = pow(1.0 - abs(c1 - c2), 5.0);
          col += vec3(0.18, 0.22, 0.16) * caustic * shoreMask * 0.55;
        }
        return col;
      }

      // 4: Forest mobile — stationary pines + drifting fog + wandering fireflies / golden sun-shafts
      if (mode < 4.5) {
        if (isLight < 0.5) {
          float fog = fbm(vec2(u.x * 3.0 - t * 0.09 * spd, u.y * 3.2));
          col += vec3(0.04, 0.075, 0.06) * smoothstep(0.42, 0.80, fog) * smoothstep(0.85, 0.25, u.y) * 0.65;
          float flies = driftingOrbs(u, t * spd, 9.5, vec2(0.07, 0.15), 0.095, 2.6);
          col += vec3(0.95, 0.82, 0.36) * flies * 0.44 * smoothstep(0.20, 0.78, u.y);
        } else {
          float shaft = exp(-pow((u.x - 0.54) * 3.2, 2.0)) * smoothstep(0.82, 0.04, u.y);
          col += vec3(0.12, 0.095, 0.04) * shaft * (0.5 + 0.5 * sin(t * 1.1 * spd - u.y * 3.5));
          float pollen = driftingOrbs(u, t * spd, 12.0, vec2(0.05, 0.22), 0.08, 2.0);
          col += vec3(0.95, 0.86, 0.42) * pollen * 0.24;
        }
        return col;
      }

      // 5: Aurora mobile — stationary jagged snowy peaks & frost + undulating Northern Lights curtains
      if (isLight < 0.5) {
        float skyMask = smoothstep(0.75, 0.45, u.y);
        float cNoise = fbm(vec2(u.x * 4.5 - t * 0.22 * spd, u.y * 2.0));
        float rays = pow(0.5 + 0.5 * sin(u.x * 16.0 + cNoise * 5.0 - t * 1.05 * spd), 2.4);
        vec3 auCol = mix(vec3(0.0, 0.94, 0.66), vec3(0.45, 0.28, 0.95), 0.5 + 0.5 * sin(u.x * 4.5 + t * 0.4));
        col += auCol * skyMask * rays * 0.34;
      } else {
        float inner = smoothstep(0.06, 0.20, u.x) * smoothstep(0.94, 0.80, u.x)
                    * smoothstep(0.04, 0.18, u.y) * smoothstep(0.96, 0.82, u.y);
        float glint = (1.0 - inner) * pow(0.5 + 0.5 * sin(u.x * 58.0 - u.y * 44.0 + t * 2.1 * spd), 8.0);
        col += vec3(0.18, 0.25, 0.32) * glint * 0.6;
        float skyGlow = inner * smoothstep(0.62, 0.18, u.y) * (0.5 + 0.5 * sin(u.x * 10.0 - t * 0.9 * spd));
        col += vec3(0.04, 0.10, 0.12) * skyGlow * 0.45;
      }
      return col;
    }

    void main() {
      vec3 cCurr = sampleLiving(u_texCurr, u_currRes, u_currMode, u_currLight, v_uv);
      if (u_fade < 0.999) {
        vec3 cPrev = sampleLiving(u_texPrev, u_prevRes, u_prevMode, u_prevLight, v_uv);
        gl_FragColor = vec4(mix(cPrev, cCurr, u_fade), 1.0);
      } else {
        gl_FragColor = vec4(cCurr, 1.0);
      }
    }
  `;

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  let program = null;
  let posBuf = null;
  let loc = {};
  let placeholderTex = null;
  const texCache = new Map();

  let currState = getThemeState();
  let prevEntry = null;
  let currEntry = null;
  let fadeProgress = 1.0;
  let fadeStartMs = 0;
  const FADE_MS = 450;

  function makeSolidTexture() {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([18, 20, 19, 255]));
    return tex;
  }

  function initGL() {
    const vs = compileShader(gl.VERTEX_SHADER, VS_SRC);
    const fs = compileShader(gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) return false;
    program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;

    posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 1, -1, -1, 1,
      -1, 1, 1, -1, 1, 1
    ]), gl.STATIC_DRAW);

    loc = {
      a_pos: gl.getAttribLocation(program, 'a_pos'),
      u_texPrev: gl.getUniformLocation(program, 'u_texPrev'),
      u_texCurr: gl.getUniformLocation(program, 'u_texCurr'),
      u_res: gl.getUniformLocation(program, 'u_res'),
      u_prevRes: gl.getUniformLocation(program, 'u_prevRes'),
      u_currRes: gl.getUniformLocation(program, 'u_currRes'),
      u_prevMode: gl.getUniformLocation(program, 'u_prevMode'),
      u_currMode: gl.getUniformLocation(program, 'u_currMode'),
      u_prevLight: gl.getUniformLocation(program, 'u_prevLight'),
      u_currLight: gl.getUniformLocation(program, 'u_currLight'),
      u_fade: gl.getUniformLocation(program, 'u_fade'),
      u_time: gl.getUniformLocation(program, 'u_time'),
      u_energy: gl.getUniformLocation(program, 'u_energy')
    };

    placeholderTex = makeSolidTexture();
    texCache.clear();
    return true;
  }

  function loadTextureFor(state, onReady) {
    if (!state.url) {
      const entry = {
        key: state.key,
        tex: placeholderTex,
        w: 9,
        h: 16,
        mode: state.mode,
        isLight: state.isLight,
        ready: true
      };
      if (onReady) onReady(entry);
      return entry;
    }

    if (texCache.has(state.key)) {
      const entry = texCache.get(state.key);
      if (entry.ready && onReady) onReady(entry);
      return entry;
    }

    const entry = {
      key: state.key,
      tex: placeholderTex,
      w: 9,
      h: 16,
      mode: state.mode,
      isLight: state.isLight,
      ready: false
    };
    texCache.set(state.key, entry);

    const img = new Image();
    img.onload = () => {
      try {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        entry.tex = tex;
        entry.w = img.naturalWidth || 1080;
        entry.h = img.naturalHeight || 1920;
        entry.ready = true;
        if (onReady) onReady(entry);
      } catch (err) {
        console.warn('Mobile WebGL wallpaper skipped:', err);
      }
    };
    img.src = state.url;
    return entry;
  }

  const TARGET_FRAME_MS = 33;
  let rafId = null;
  let lastFrameTime = 0;
  let simTime = 0;
  let smoothEnergy = 1.0;

  function ensureShaderRunning() {
    if (!document.hidden && !dynBgActive && !videoPlaying && rafId === null) {
      lastFrameTime = 0;
      rafId = requestAnimationFrame(render);
    }
  }

  function syncState(forceInitial = false) {
    const next = getThemeState();
    const changed = forceInitial || next.key !== currState.key || !currEntry;
    currState = next;
    syncDesiredVideo(next);

    if (!changed) return;
    const oldEntry = currEntry && currEntry.ready ? currEntry : null;
    loadTextureFor(next, (loaded) => {
      if (next.key !== currState.key) return;
      if (oldEntry && oldEntry !== loaded) {
        prevEntry = oldEntry;
        fadeProgress = 0.0;
        fadeStartMs = performance.now();
      } else {
        prevEntry = loaded;
        fadeProgress = 1.0;
      }
      currEntry = loaded;
      canvas.classList.add('ready');
      ensureShaderRunning();
    });
  }

  function resize() {
    const w = Math.max(1, Math.floor(window.innerWidth));
    const h = Math.max(1, Math.floor(window.innerHeight));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }

  if (!initGL()) return;
  resize();
  syncState(true);

  window.addEventListener('resize', resize);

  new MutationObserver(() => syncState(false)).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-style', 'data-theme']
  });

  const dynArtEl = document.getElementById('dynamicArtBg');
  dynBgActive = !!(dynArtEl && dynArtEl.classList.contains('active'));
  if (dynArtEl) {
    new MutationObserver(() => {
      dynBgActive = dynArtEl.classList.contains('active');
      pauseOrResumeVideoByVisibility();
      ensureShaderRunning();
    }).observe(dynArtEl, { attributes: true, attributeFilter: ['class'] });
  }

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    cancelAnimationFrame(rafId);
    rafId = null;
  });

  canvas.addEventListener('webglcontextrestored', () => {
    if (initGL()) {
      currEntry = null;
      prevEntry = null;
      syncState(true);
      ensureShaderRunning();
    }
  });

  function render(now) {
    if (document.hidden || dynBgActive || videoPlaying) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(render);
    if (now - lastFrameTime < TARGET_FRAME_MS) return;
    const elapsed = lastFrameTime ? Math.min(64, now - lastFrameTime) : TARGET_FRAME_MS;
    lastFrameTime = now;

    if (!currEntry || !currEntry.ready) return;

    const dtSec = elapsed / 1000;
    if (liveWallpaperEnabled) {
      const targetEnergy = window.isPlaying ? 1.32 : 1.0;
      smoothEnergy += (targetEnergy - smoothEnergy) * Math.min(1, dtSec * 3.0);
      simTime += dtSec;
    }

    if (fadeProgress < 1.0) {
      fadeProgress = Math.min(1.0, (now - fadeStartMs) / FADE_MS);
    }

    const pEntry = prevEntry && prevEntry.ready ? prevEntry : currEntry;

    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.enableVertexAttribArray(loc.a_pos);
    gl.vertexAttribPointer(loc.a_pos, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pEntry.tex);
    gl.uniform1i(loc.u_texPrev, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, currEntry.tex);
    gl.uniform1i(loc.u_texCurr, 1);

    gl.uniform2f(loc.u_res, canvas.width, canvas.height);
    gl.uniform2f(loc.u_prevRes, pEntry.w, pEntry.h);
    gl.uniform2f(loc.u_currRes, currEntry.w, currEntry.h);
    gl.uniform1f(loc.u_prevMode, pEntry.mode);
    gl.uniform1f(loc.u_currMode, currEntry.mode);
    gl.uniform1f(loc.u_prevLight, pEntry.isLight);
    gl.uniform1f(loc.u_currLight, currEntry.isLight);
    gl.uniform1f(loc.u_fade, fadeProgress);
    gl.uniform1f(loc.u_time, simTime);
    gl.uniform1f(loc.u_energy, smoothEnergy);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  document.addEventListener('visibilitychange', () => {
    pauseOrResumeVideoByVisibility();
    ensureShaderRunning();
  });

  ensureShaderRunning();
})();
