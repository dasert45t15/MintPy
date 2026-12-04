// ============================================================================
// LIVING WALLPAPER ENGINE v3 (PC Hardware <video> Dual-Deck + Zero-Shake GLSL)
// - Supports seamless looping .mp4/.webm custom wallpapers & built-in theme videos
// - Zero UV-jelly shaking on static wallpapers: crisp stationary art + multi-layer
//   procedural atmospheric weather/light shaders (rain streaks, 3D neon grid,
//   aurora silk curtains, underwater god-rays & rising bubbles, mist & fireflies)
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
    aurora: 5
  };

  function getThemeState() {
    const root = document.documentElement;
    const style = STYLE_MODES[root.dataset.style] !== undefined ? root.dataset.style : 'zen';
    const isLight = root.dataset.theme === 'light' ? 1 : 0;
    const suffix = isLight ? 'light' : 'dark';
    return {
      key: `${style}:${isLight}`,
      style,
      mode: STYLE_MODES[style],
      isLight,
      url: `../assets/themes/${style}-${suffix}-bg.jpg`,
      videoUrl: `../assets/themes/${style}-${suffix}-bg.mp4`
    };
  }

  // --------------------------------------------------------------------------
  // 1. HARDWARE DUAL-DECK <video> WALLPAPER PLAYER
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

  function ensureVideoStage() {
    if (videoStage) return videoStage;
    videoStage = document.getElementById('bg-video-stage');
    if (!videoStage) {
      videoStage = document.createElement('div');
      videoStage.id = 'bg-video-stage';
      videoStage.setAttribute('aria-hidden', 'true');
      canvas.insertAdjacentElement('afterend', videoStage);
    }
    videoDecks = [0, 1].map(() => {
      const v = document.createElement('video');
      v.className = 'bg-video-deck';
      v.muted = true;
      v.defaultMuted = true;
      v.volume = 0;
      v.loop = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.disablePictureInPicture = true;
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

  function teardownDeck(deck) {
    if (!deck) return;
    deck.classList.remove('visible');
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
    if (videoStage) videoStage.classList.remove('active');
    if (imageDeck) {
      imageDeck.classList.remove('visible');
      imageDeck.removeAttribute('src');
    }
    if (document.body) document.body.classList.remove('video-wallpaper-active');
    videoDecks.forEach(teardownDeck);
    ensureShaderRunning();
  }

  function isSidePeekHidden() {
    const b = document.body;
    return Boolean(
      b &&
      b.classList.contains('mini-mode') &&
      b.classList.contains('island-is-peek') &&
      (b.classList.contains('island-dock-left') || b.classList.contains('island-dock-right'))
    );
  }

  function pauseOrResumeVideoByVisibility() {
    if (!videoPlaying || !videoDecks.length) return;
    const deck = videoDecks[activeDeckIdx];
    if (!deck || !activeVideoSrc) return;
    const shouldPause = document.hidden || isSidePeekHidden();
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
      nextDeck.classList.add('visible');
      prevDeck.classList.remove('visible');

      if (!document.hidden && !isSidePeekHidden()) {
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
      const tw = 320;
      const th = 180;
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
          if (sRatio > tRatio) {
            cw = sh * tRatio;
            sx = (sw - cw) * 0.5;
          } else {
            ch = sw / tRatio;
            sy = (sh - ch) * 0.5;
          }
          ctx2d.drawImage(srcEl, sx, sy, cw, ch, 0, 0, tw, th);
          resolve(c.toDataURL('image/jpeg', 0.78));
        } catch {
          resolve('');
        }
      };

      if (kind === 'image') {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => drawCover(img, img.naturalWidth || tw, img.naturalHeight || th);
        img.onerror = () => resolve('');
        img.src = url;
        return;
      }

      const v = document.createElement('video');
      v.crossOrigin = 'anonymous';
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
        v.currentTime = Math.min(1.2, dur * 0.22);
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
    uniform vec2 u_mouse;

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
      mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
      for (int i = 0; i < 4; i++) {
        v += a * vnoise(p);
        p = rot * p * 2.03 + vec2(11.7, 5.3);
        a *= 0.5;
      }
      return v;
    }

    // Crisp stationary aspect-cover UV (only smooth mouse depth parallax, ZERO sin/cos shaking!)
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
      res = (res - 0.5) * 0.986 + 0.5 + u_mouse * 0.0042;
      return clamp(res, vec2(0.002), vec2(0.998));
    }

    // Procedural sliding rain streaks & droplets on glass (returns intensity + specular)
    float rainLayer(vec2 uv, float t, float scale, float speed) {
      vec2 aspect = vec2(u_res.x / max(1.0, u_res.y), 1.0);
      vec2 st = uv * aspect * scale;
      vec2 id = floor(st);
      st.y += t * speed * (0.75 + 0.5 * hash21(vec2(id.x, 0.0)));
      id = floor(st);
      vec2 f = fract(st) - 0.5;

      vec2 rnd = hash22(id);
      if (rnd.x < 0.42) return 0.0;

      float wiggle = sin(uv.y * 22.0 + rnd.y * 6.283) * 0.16;
      float dropX = (rnd.y - 0.5) * 0.55 + wiggle * (0.5 - f.y);
      float dropY = -0.18 * sin(fract(t * 0.45 + rnd.x) * 6.283);
      vec2 d = f - vec2(dropX, dropY);
      d.y *= 0.55;
      float head = smoothstep(0.11, 0.02, length(d));

      float trailX = abs(f.x - dropX);
      float trailY = smoothstep(-0.05, 0.48, f.y - dropY) * smoothstep(0.5, 0.05, f.y);
      float trail = smoothstep(0.045, 0.005, trailX) * trailY * 0.65;
      return head + trail;
    }

    // Procedural rising bubbles / drifting embers / wandering fireflies
    float driftingOrbs(vec2 uv, float t, float grid, vec2 vel, float radius, float twinkleSpd) {
      vec2 aspect = vec2(u_res.x / max(1.0, u_res.y), 1.0);
      vec2 p = uv * aspect * grid + vel * t;
      vec2 id = floor(p);
      vec2 f = fract(p) - 0.5;
      vec2 rnd = hash22(id);
      if (rnd.x < 0.48) return 0.0;
      vec2 offset = (rnd - 0.5) * 0.56 + vec2(sin(t * 1.2 + rnd.x * 12.0), cos(t * 0.95 + rnd.y * 12.0)) * 0.12;
      float dist = length(f - offset);
      float glow = smoothstep(radius, radius * 0.12, dist);
      float pulse = 0.45 + 0.55 * sin(t * twinkleSpd + rnd.y * 25.0);
      return glow * pulse;
    }

    vec3 sampleLiving(sampler2D tex, vec2 texRes, float mode, float isLight, vec2 screenUV) {
      vec2 u = coverUV(screenUV, u_res, texRes);
      vec3 col = texture2D(tex, u).rgb;
      float t = u_time;
      float spd = u_energy;

      // 0: ZEN — Stationary crisp artwork + Kintsugi metallic sheen + drifting sumi-mist + rising golden embers
      if (mode < 0.5) {
        if (isLight < 0.5) {
          float warmRatio = col.r - col.b;
          float goldMask = smoothstep(0.035, 0.13, warmRatio) * smoothstep(0.11, 0.32, col.r);
          float glint = pow(max(0.0, sin(u.x * 5.4 - u.y * 4.2 - t * 0.9 * spd)), 4.0);
          col += col * goldMask * glint * 0.95;

          float mist = fbm(vec2(u.x * 3.2 - t * 0.08 * spd, u.y * 2.4 - t * 0.03));
          float mistMask = smoothstep(0.42, 0.82, mist) * smoothstep(0.15, 0.85, u.y);
          col += vec3(0.075, 0.062, 0.045) * mistMask * 0.55;

          float embers = driftingOrbs(u, t * spd, 8.5, vec2(-0.18, 0.32), 0.095, 2.2)
                       + driftingOrbs(u + 0.37, t * spd, 13.0, vec2(-0.12, 0.45), 0.075, 2.9) * 0.7;
          col += vec3(0.95, 0.72, 0.34) * embers * 0.36;
        } else {
          float caust = fbm(vec2(u.x * 3.6 + t * 0.09 * spd, u.y * 3.0 - t * 0.06));
          float sunBeam = exp(-pow((u.x * 0.8 + u.y * 0.5 - 0.58) * 2.8, 2.0));
          col += vec3(0.055, 0.045, 0.025) * smoothstep(0.35, 0.78, caust) * (0.4 + 0.6 * sunBeam);
          float motes = driftingOrbs(u, t * spd, 10.0, vec2(-0.10, 0.22), 0.07, 1.8);
          col += vec3(0.45, 0.34, 0.18) * motes * 0.16;
        }
        return col;
      }

      // 1: LO-FI — Stationary cozy cafe/desk + real sliding glass raindrops + warm bulb glow + floating bokeh/steam
      if (mode < 1.5) {
        if (isLight < 0.5) {
          float lum = dot(col, vec3(0.299, 0.587, 0.114));
          float lampMask = smoothstep(0.24, 0.70, lum) * smoothstep(0.03, 0.22, col.r - col.b) * smoothstep(0.60, 0.06, u.y);
          float flicker = 0.12 * sin(t * 2.1 * spd + u.x * 6.0) + 0.06 * cos(t * 3.7);
          col += col * lampMask * flicker;

          float upperWindow = smoothstep(0.62, 0.18, u.y);
          float rain = (rainLayer(u, t * spd, 11.0, 0.85) + rainLayer(u + 0.23, t * spd, 17.0, 1.15) * 0.65) * upperWindow;
          col += vec3(0.26, 0.21, 0.16) * rain * 0.55;

          float bokeh = driftingOrbs(u, t * spd, 5.5, vec2(0.05, 0.08), 0.22, 1.4) * upperWindow;
          col += vec3(0.95, 0.62, 0.28) * bokeh * 0.12;
        } else {
          float rayCoord = u.x * 6.5 - u.y * 3.8 - t * 0.35 * spd;
          float blinds = pow(0.5 + 0.5 * sin(rayCoord), 3.0) * smoothstep(0.95, 0.1, u.y);
          col += vec3(0.065, 0.045, 0.018) * blinds;
          float steam = fbm(vec2(u.x * 4.5 + sin(u.y * 4.0) * 0.25, u.y * 3.5 + t * 0.28 * spd));
          col += vec3(0.05, 0.042, 0.03) * smoothstep(0.52, 0.85, steam) * 0.5;
        }
        return col;
      }

      // 2: SYNTHWAVE — Stationary crisp skyline + true 3D forward-scrolling neon grid energy + twinkling stars
      if (mode < 2.5) {
        if (isLight < 0.5) {
          float mx = max(col.r, max(col.g, col.b));
          float mn = min(col.r, min(col.g, col.b));
          float sat = mx - mn;

          // Forward-scrolling 3D perspective energy pulses along existing grid lines
          float floorMask = smoothstep(0.49, 0.56, u.y);
          float z = 1.0 / max(0.025, u.y - 0.465);
          float scrollWave = pow(0.5 + 0.5 * sin(z * 3.6 - t * 3.4 * spd), 5.0);
          float existingGrid = smoothstep(0.10, 0.32, sat) * smoothstep(0.12, 0.42, mx);
          col += mix(vec3(1.0, 0.18, 0.62), vec3(0.18, 0.90, 0.96), smoothstep(0.3, 0.7, abs(u.x - 0.5) * 2.0))
               * floorMask * existingGrid * scrollWave * 0.95;

          // Subtle horizon laser sweep
          float horizonGlow = exp(-pow((u.y - 0.505) * 48.0, 2.0));
          col += vec3(0.55, 0.12, 0.45) * horizonGlow * (0.35 + 0.25 * sin(t * 1.8 * spd));

          // Starfield twinkle in upper purple sky
          float skyMask = smoothstep(0.42, 0.08, u.y);
          float stars = driftingOrbs(u, t * 0.12, 22.0, vec2(0.0, 0.0), 0.08, 3.4) * skyMask;
          col += vec3(0.85, 0.78, 1.0) * stars * 0.45;
        } else {
          float clouds = fbm(vec2(u.x * 2.8 - t * 0.07 * spd, u.y * 4.2));
          float skyZone = smoothstep(0.82, 0.25, u.y);
          col += vec3(0.055, 0.04, 0.065) * smoothstep(0.45, 0.80, clouds) * skyZone;

          float floorZone = smoothstep(0.83, 0.88, u.y);
          float z = 1.0 / max(0.03, u.y - 0.80);
          float scan = pow(0.5 + 0.5 * sin(z * 2.2 - t * 2.8 * spd), 4.0);
          col += vec3(0.08, 0.20, 0.22) * floorZone * scan * 0.75;
        }
        return col;
      }

      // 3: OCEAN — Stationary crisp underwater scene + sweeping volumetric god-rays + continuously rising bubbles
      if (mode < 3.5) {
        vec2 rayOrigin = vec2(0.5, -0.22);
        vec2 dir = u - rayOrigin;
        float angle = atan(dir.x, max(0.05, dir.y));
        float rays = pow(0.5 + 0.5 * sin(angle * 13.0 + t * 0.55 * spd + sin(angle * 5.0 - t * 0.35)), 3.0);
        float rayFade = smoothstep(0.95, 0.02, u.y) * exp(-abs(u.x - 0.5) * 2.2);

        if (isLight < 0.5) {
          col += vec3(0.04, 0.20, 0.28) * rays * rayFade * 0.65;
          float bubblesNear = driftingOrbs(u, t * spd, 9.0, vec2(0.04, 0.42), 0.11, 2.0);
          float bubblesFar = driftingOrbs(u + 0.41, t * spd, 16.0, vec2(-0.03, 0.58), 0.075, 2.8);
          col += vec3(0.28, 0.85, 0.98) * (bubblesNear * 0.35 + bubblesFar * 0.22);
        } else {
          // Dancing sunlit caustics on sandy lagoon floor
          float sandMask = smoothstep(0.42, 0.82, u.y);
          float c1 = vnoise(vec2(u.x * 14.0 + t * 0.65 * spd, u.y * 18.0 - t * 0.45 * spd));
          float c2 = vnoise(vec2(u.x * 14.0 - t * 0.55 * spd, u.y * 18.0 + t * 0.50 * spd));
          float caustic = pow(1.0 - abs(c1 - c2), 5.0);
          col += vec3(0.16, 0.24, 0.22) * caustic * sandMask * 0.65;
          col += vec3(0.06, 0.12, 0.14) * rays * smoothstep(0.65, 0.0, u.y) * 0.4;
        }
        return col;
      }

      // 4: FOREST — Stationary crisp pine trunks & ferns + drifting fog banks + wandering fireflies / sunbeams
      if (mode < 4.5) {
        if (isLight < 0.5) {
          // Drifting ground mist between pines
          float fog = fbm(vec2(u.x * 2.8 - t * 0.09 * spd, u.y * 3.6 + 1.4));
          float fogMask = smoothstep(0.32, 0.88, u.y) * smoothstep(0.98, 0.55, u.y);
          col += vec3(0.045, 0.085, 0.065) * smoothstep(0.42, 0.80, fog) * fogMask * 0.7;

          // Wandering bioluminescent green fireflies
          float flies1 = driftingOrbs(u, t * spd, 7.5, vec2(0.08, 0.14), 0.10, 2.6);
          float flies2 = driftingOrbs(u + 0.52, t * spd, 12.0, vec2(-0.11, 0.18), 0.075, 3.3);
          col += vec3(0.38, 0.98, 0.52) * (flies1 * 0.48 + flies2 * 0.32) * smoothstep(0.12, 0.85, u.y);

          // Subtle aurora veil in night sky gap
          float skyGap = smoothstep(0.38, 0.04, u.y) * exp(-pow((u.x - 0.52) * 4.5, 2.0));
          float skyWave = 0.5 + 0.5 * sin(u.x * 16.0 - t * 1.1 * spd + fbm(u * 4.0) * 3.0);
          col += vec3(0.05, 0.18, 0.11) * skyGap * skyWave * 0.55;
        } else {
          // Sweeping golden morning sun-shafts + rising pollen
          vec2 sunOrig = vec2(0.48, -0.18);
          vec2 d = u - sunOrig;
          float ang = atan(d.x, max(0.05, d.y));
          float shafts = pow(0.5 + 0.5 * sin(ang * 11.0 - t * 0.48 * spd), 3.0);
          float shaftEnvelope = exp(-pow((u.x - 0.48) * 3.0, 2.0)) * smoothstep(0.90, 0.04, u.y);
          col += vec3(0.14, 0.11, 0.045) * shafts * shaftEnvelope * 0.75;

          float pollen = driftingOrbs(u, t * spd, 11.0, vec2(0.06, 0.24), 0.075, 2.1);
          col += vec3(0.95, 0.86, 0.45) * pollen * 0.24;
        }
        return col;
      }

      // 5: AURORA — Stationary frost frame & snowy mountains + undulating 3D Northern Lights curtains
      float innerFrame = smoothstep(0.04, 0.17, u.x) * smoothstep(0.96, 0.83, u.x)
                       * smoothstep(0.04, 0.17, u.y) * smoothstep(0.96, 0.83, u.y);
      if (isLight < 0.5) {
        float skyMask = innerFrame * smoothstep(0.68, 0.30, u.y);
        float curtainNoise = fbm(vec2(u.x * 4.5 - t * 0.22 * spd, u.y * 1.8));
        float rays = pow(0.5 + 0.5 * sin(u.x * 18.0 + curtainNoise * 5.5 - t * 1.05 * spd), 2.4);
        float bandY = exp(-pow((u.y - 0.30 + sin(u.x * 4.2 - t * 0.45 * spd) * 0.10) * 4.2, 2.0));
        vec3 auroraCol = mix(vec3(0.0, 0.92, 0.68), vec3(0.38, 0.32, 0.98), 0.5 + 0.5 * sin(u.x * 5.0 + t * 0.4));
        col += auroraCol * skyMask * rays * bandY * 0.42;

        // Shimmering reflection on arctic water
        float waterMask = innerFrame * smoothstep(0.75, 0.86, u.y) * smoothstep(0.95, 0.84, u.y);
        float ripple = pow(0.5 + 0.5 * sin(u.y * 85.0 + t * 2.4 * spd + u.x * 12.0), 3.0);
        col += vec3(0.05, 0.32, 0.30) * waterMask * ripple * 0.45;

        // Discrete diamond glints on stationary frost border
        float frostBorder = (1.0 - innerFrame) * smoothstep(0.42, 0.80, col.b);
        float glint = pow(0.5 + 0.5 * sin(u.x * 68.0 + u.y * 54.0 + t * 2.3 * spd), 9.0);
        col += vec3(0.38, 0.55, 0.70) * frostBorder * glint * 0.65;
      } else {
        float snow = driftingOrbs(u, t * spd, 12.0, vec2(-0.14, -0.34), 0.075, 2.2) * innerFrame;
        col += vec3(0.22, 0.28, 0.36) * snow * 0.4;
        float frostGlint = (1.0 - innerFrame) * pow(0.5 + 0.5 * sin(u.x * 62.0 - u.y * 48.0 + t * 2.0 * spd), 9.0);
        col += vec3(0.20, 0.26, 0.34) * frostGlint * 0.55;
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

  let targetMouseX = 0;
  let targetMouseY = 0;
  let smoothMouseX = 0;
  let smoothMouseY = 0;

  window.addEventListener('mousemove', (e) => {
    targetMouseX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2.0;
    targetMouseY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2.0;
  }, { passive: true });

  window.addEventListener('mouseleave', () => {
    targetMouseX = 0;
    targetMouseY = 0;
  }, { passive: true });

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
      u_energy: gl.getUniformLocation(program, 'u_energy'),
      u_mouse: gl.getUniformLocation(program, 'u_mouse')
    };

    placeholderTex = makeSolidTexture();
    texCache.clear();
    return true;
  }

  function loadTextureFor(state, onReady) {
    if (texCache.has(state.key)) {
      const entry = texCache.get(state.key);
      if (entry.ready && onReady) onReady(entry);
      return entry;
    }

    const entry = {
      key: state.key,
      tex: placeholderTex,
      w: 16,
      h: 9,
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
        entry.w = img.naturalWidth || 1920;
        entry.h = img.naturalHeight || 1080;
        entry.ready = true;
        if (onReady) onReady(entry);
      } catch (err) {
        console.warn('WebGL wallpaper upload skipped:', err);
      }
    };
    img.src = state.url;
    return entry;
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
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    const w = Math.max(1, Math.floor(window.innerWidth * dpr));
    const h = Math.max(1, Math.floor(window.innerHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }

  const TARGET_FRAME_MS = 22;
  let rafId = null;
  let lastFrameTime = 0;
  let simTime = 0;
  let smoothEnergy = 1.0;

  function ensureShaderRunning() {
    if (!document.hidden && !videoPlaying && rafId === null) {
      lastFrameTime = 0;
      rafId = requestAnimationFrame(render);
    }
  }

  if (!initGL()) return;
  resize();
  syncState(true);

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 140);
  });

  new MutationObserver(() => syncState(false)).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-style', 'data-theme']
  });

  if (document.body) {
    new MutationObserver(() => {
      pauseOrResumeVideoByVisibility();
      ensureShaderRunning();
    }).observe(document.body, {
      attributes: true,
      attributeFilter: ['class']
    });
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
    if (document.hidden || videoPlaying) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(render);
    if (now - lastFrameTime < TARGET_FRAME_MS) return;
    const elapsed = lastFrameTime ? Math.min(48, now - lastFrameTime) : TARGET_FRAME_MS;
    lastFrameTime = now;

    if (!currEntry || !currEntry.ready) return;
    if (isSidePeekHidden()) return;

    const dtSec = elapsed / 1000;
    if (liveWallpaperEnabled) {
      const targetEnergy = document.body.classList.contains('is-playing') ? 1.32 : 1.0;
      smoothEnergy += (targetEnergy - smoothEnergy) * Math.min(1, dtSec * 3.0);
      simTime += dtSec;
    }
    smoothMouseX += (targetMouseX - smoothMouseX) * Math.min(1, dtSec * 4.5);
    smoothMouseY += (targetMouseY - smoothMouseY) * Math.min(1, dtSec * 4.5);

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
    gl.uniform2f(loc.u_mouse, smoothMouseX, smoothMouseY);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  document.addEventListener('visibilitychange', () => {
    pauseOrResumeVideoByVisibility();
    ensureShaderRunning();
  });

  ensureShaderRunning();
})();
