// ============================================================================
// MintPy Desktop Dynamic Island Controller (Unified Morph + Auto-Crop Bars)
// ============================================================================
(function () {
  'use strict';

  const DEFAULT_ART = '../assets/mintpy-logo.png';
  const iconSvg = (name) => `<svg class="ico" viewBox="0 0 24 24"><use href="#ico-${name}"/></svg>`;

  function formatTime(sec) {
    if (!sec || !Number.isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  let deps = null;
  let initialized = false;
  let scrubDragging = false;
  let volDragging = false;
  let lastTrackKey = '';
  let lastPlayIconState = null;
  let lastFavState = null;
  let lastFavDisabled = null;
  let lastTitleText = '';
  let isCurrentlyPlaying = false;
  let islandWpUrl = '';
  let islandWpKind = 'video';
  let waveSampleTimer = null;
  let fftRafId = null;
  let fftLastMs = 0;
  let fftData = null;
  const BAR_COUNT = 13;
  const BELL = [0.22, 0.36, 0.56, 0.78, 0.94, 0.72, 1.0, 0.72, 0.94, 0.78, 0.56, 0.36, 0.22];
  const bandSmoothed = new Float32Array(BAR_COUNT);
  const croppedArtCache = new Map();

  function sanitizeCssUrl(raw) {
    return String(raw || '').replace(/["\\()\r\n]/g, (ch) => encodeURIComponent(ch));
  }

  function el(id) {
    return document.getElementById(id);
  }

  // Detect & strip baked-in black pillarbox/letterbox bars on YouTube thumbnails
  function cropBlackBars(artUrl, expectedKey, onApply) {
    if (!artUrl || artUrl === DEFAULT_ART) return;
    if (croppedArtCache.has(artUrl)) {
      const cached = croppedArtCache.get(artUrl);
      if (lastTrackKey === expectedKey) onApply(cached.url, cached.fallbackWide);
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (lastTrackKey !== expectedKey) return;
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      if (nw < 16 || nh < 16) return;

      try {
        const S = 48;
        const probe = document.createElement('canvas');
        probe.width = S;
        probe.height = S;
        const pctx = probe.getContext('2d', { willReadFrequently: true });
        pctx.drawImage(img, 0, 0, S, S);
        const data = pctx.getImageData(0, 0, S, S).data;

        const colLum = (x) => {
          let sum = 0;
          for (let y = 0; y < S; y++) {
            const idx = (y * S + x) * 4;
            sum += data[idx] + data[idx + 1] + data[idx + 2];
          }
          return sum / (S * 3);
        };
        const rowLum = (y) => {
          let sum = 0;
          for (let x = 0; x < S; x++) {
            const idx = (y * S + x) * 4;
            sum += data[idx] + data[idx + 1] + data[idx + 2];
          }
          return sum / (S * 3);
        };

        const TH = 14;
        const maxCrop = Math.floor(S * 0.32);
        let left = 0, right = S - 1, top = 0, bottom = S - 1;
        while (left < maxCrop && colLum(left) < TH) left++;
        while (right > S - 1 - maxCrop && colLum(right) < TH) right--;
        while (top < maxCrop && rowLum(top) < TH) top++;
        while (bottom > S - 1 - maxCrop && rowLum(bottom) < TH) bottom--;

        const cropped = left >= 2 || (S - 1 - right) >= 2 || top >= 2 || (S - 1 - bottom) >= 2;
        if (cropped) {
          const sx = (left / S) * nw;
          const sy = (top / S) * nh;
          const sw = Math.max(1, ((right - left + 1) / S) * nw);
          const sh = Math.max(1, ((bottom - top + 1) / S) * nh);
          const out = document.createElement('canvas');
          out.width = 320;
          out.height = 320;
          const octx = out.getContext('2d');
          // Cover-fit active cropped artwork cleanly into square canvas
          const srcRatio = sw / sh;
          let dx = 0, dy = 0, dw = 320, dh = 320;
          if (srcRatio > 1) {
            dw = 320 * srcRatio;
            dx = -(dw - 320) * 0.5;
          } else {
            dh = 320 / srcRatio;
            dy = -(dh - 320) * 0.5;
          }
          octx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
          const dataUrl = out.toDataURL('image/jpeg', 0.92);
          if (croppedArtCache.size >= 30) croppedArtCache.delete(croppedArtCache.keys().next().value);
          croppedArtCache.set(artUrl, { url: dataUrl, fallbackWide: false });
          onApply(dataUrl, false);
        } else {
          croppedArtCache.set(artUrl, { url: artUrl, fallbackWide: false });
        }
      } catch (_) {
        // Tainted canvas (CORS blocked) — use zoom fallback on wide thumbnails
        const wide = nw / nh > 1.25;
        croppedArtCache.set(artUrl, { url: artUrl, fallbackWide: wide });
        onApply(artUrl, wide);
      }
    };
    img.src = artUrl;
  }

  function applyMarquee(targetEl, text) {
    if (!targetEl) return;
    targetEl.classList.remove('is-marquee');
    targetEl.style.removeProperty('--marquee-dist');
    targetEl.textContent = text;
    if (!document.body.classList.contains('mini-mode')) return;
    const overflow = targetEl.scrollWidth - targetEl.clientWidth;
    if (overflow > 6 && targetEl.clientWidth > 30) {
      const span = document.createElement('span');
      span.className = 'marquee-inner';
      span.textContent = text;
      targetEl.textContent = '';
      targetEl.appendChild(span);
      targetEl.style.setProperty('--marquee-dist', `-${overflow + 10}px`);
      targetEl.classList.add('is-marquee');
    }
  }

  function stopFftLoop() {
    if (fftRafId !== null) {
      cancelAnimationFrame(fftRafId);
      fftRafId = null;
    }
    const wave = el('miniPeekEq');
    if (wave) {
      wave.classList.remove('eq-live');
      wave.querySelectorAll('.w-bar').forEach((b) => { b.style.height = ''; });
    }
  }

  function stepFft(now) {
    const analyser = deps?.getAnalyser?.();
    const wave = el('miniPeekEq');
    if (!analyser || !wave || !isCurrentlyPlaying || !document.body.classList.contains('mini-mode') || document.hidden) {
      stopFftLoop();
      return;
    }
    fftRafId = requestAnimationFrame(stepFft);
    if (now - fftLastMs < 33) return;
    fftLastMs = now;

    const bins = analyser.frequencyBinCount || 128;
    if (!fftData || fftData.length !== bins) fftData = new Uint8Array(bins);
    analyser.getByteFrequencyData(fftData);

    const bars = wave.querySelectorAll('.w-bar');
    wave.classList.add('eq-live');
    for (let i = 0; i < bars.length && i < BAR_COUNT; i++) {
      const distFromCenter = Math.abs(i - 6);
      const binLo = Math.min(bins - 2, 1 + distFromCenter * 6);
      const binHi = Math.min(bins, binLo + 5);
      let sum = 0;
      for (let b = binLo; b < binHi; b++) sum += fftData[b];
      const avg = binHi > binLo ? sum / ((binHi - binLo) * 255) : 0;
      const energy = Math.min(1, Math.pow(avg, 0.72) * 1.45);
      bandSmoothed[i] = bandSmoothed[i] * 0.52 + energy * 0.48;
      const px = 3 + bandSmoothed[i] * 18 * BELL[i];
      bars[i].style.height = `${px.toFixed(1)}px`;
    }
  }

  function syncFftLoop() {
    const analyser = deps?.getAnalyser?.();
    if (analyser && isCurrentlyPlaying && document.body.classList.contains('mini-mode') && !document.hidden) {
      if (fftRafId === null) {
        fftLastMs = 0;
        fftRafId = requestAnimationFrame(stepFft);
      }
    } else {
      stopFftLoop();
    }
  }

  function applyIslandVisualState(st) {
    const widget = el('mini-player-widget');
    if (!widget || !st) return;

    const edge = st.edge === 'left' || st.edge === 'right' ? st.edge : 'top';
    widget.classList.remove('island-edge-top', 'island-edge-left', 'island-edge-right');
    widget.classList.add(`island-edge-${edge}`);

    const expanded = st.expanded !== false || st.dragging === true || st.autoHide === false;
    widget.classList.toggle('island-expanded', expanded);
    widget.classList.toggle('island-peek', !expanded);
    widget.classList.toggle('island-dragging', Boolean(st.dragging));

    document.body.classList.remove('island-dock-top', 'island-dock-left', 'island-dock-right');
    document.body.classList.add(`island-dock-${edge}`);
    document.body.classList.toggle('island-is-peek', !expanded);

    if (st.dockChanged && typeof deps?.onDockSaved === 'function') {
      deps.onDockSaved(edge, typeof st.yRatio === 'number' ? st.yRatio : 0.35);
    }
  }

  // Extract vivid dominant hue from active wallpaper/video/cover to adapt waveform & progress colors
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) * 0.5;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }

  function applyWavePalette(h, s, isMono) {
    const widget = el('mini-player-widget');
    if (!widget) return;
    if (isMono) {
      widget.style.setProperty('--isl-wave-top', '#f8fafc');
      widget.style.setProperty('--isl-wave-mid', '#cbd5e1');
      widget.style.setProperty('--isl-wave-bot', '#64748b');
      widget.style.setProperty('--isl-wave-glow', 'rgba(226, 232, 240, 0.42)');
      widget.style.setProperty('--isl-wave-left-top', '#e2e8f0');
      widget.style.setProperty('--isl-wave-left-bot', '#94a3b8');
      widget.style.setProperty('--isl-wave-left-glow', 'rgba(203, 213, 225, 0.36)');
      widget.style.setProperty('--isl-accent-grad', 'linear-gradient(90deg, #94a3b8 0%, #f8fafc 100%)');
      return;
    }
    const sat = Math.round(Math.max(66, Math.min(88, s * 100)));
    const hue = Math.round((h + 360) % 360);
    const hueL = (hue - 38 + 360) % 360;
    widget.style.setProperty('--isl-wave-top', `hsl(${hue}, ${sat}%, 82%)`);
    widget.style.setProperty('--isl-wave-mid', `hsl(${hue}, ${sat}%, 64%)`);
    widget.style.setProperty('--isl-wave-bot', `hsl(${hue}, ${sat}%, 46%)`);
    widget.style.setProperty('--isl-wave-glow', `hsla(${hue}, ${sat}%, 64%, 0.46)`);
    widget.style.setProperty('--isl-wave-left-top', `hsl(${hueL}, ${sat}%, 78%)`);
    widget.style.setProperty('--isl-wave-left-bot', `hsl(${hueL}, ${sat}%, 56%)`);
    widget.style.setProperty('--isl-wave-left-glow', `hsla(${hueL}, ${sat}%, 58%, 0.44)`);
    widget.style.setProperty('--isl-accent-grad', `linear-gradient(90deg, hsl(${hueL}, ${sat}%, 56%) 0%, hsl(${hue}, ${sat}%, 64%) 100%)`);
  }

  function sampleAdaptiveWaveColor(sourceEl) {
    if (!sourceEl) return;
    try {
      const isVid = sourceEl.tagName === 'VIDEO';
      if (isVid && sourceEl.readyState < 2) return;
      if (!isVid && (!sourceEl.complete || !sourceEl.naturalWidth)) return;

      const S = 32;
      const c = document.createElement('canvas');
      c.width = S;
      c.height = S;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(sourceEl, 0, 0, S, S);
      const data = ctx.getImageData(0, 0, S, S).data;

      let sinSum = 0, cosSum = 0, satSum = 0, weightSum = 0, satCount = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const [h, s, l] = rgbToHsl(r, g, b);
        if (l < 0.06 || l > 0.94) continue;
        if (s > 0.14) {
          const w = Math.pow(s, 1.6) * (0.28 + 0.72 * Math.min(1, l * 1.45));
          const rad = (h * Math.PI) / 180;
          sinSum += Math.sin(rad) * w;
          cosSum += Math.cos(rad) * w;
          satSum += s * w;
          weightSum += w;
          satCount++;
        }
      }

      if (satCount < 6 || weightSum < 0.35) {
        applyWavePalette(0, 0, true);
      } else {
        const avgHue = (Math.atan2(sinSum, cosSum) * 180) / Math.PI;
        const avgSat = satSum / weightSum;
        applyWavePalette(avgHue, avgSat, false);
      }
    } catch (_) {
      // Cross-origin tainted frame — keep current harmonious wave palette
    }
  }

  function stopWaveColorTimer() {
    if (waveSampleTimer !== null) {
      clearInterval(waveSampleTimer);
      waveSampleTimer = null;
    }
  }

  function syncIslandWallpaperPlayback() {
    const shell = el('islandShell');
    const imgEl = el('miniCustomWpImg');
    const vidEl = el('miniCustomWpVid');
    const coverEl = el('miniCover');
    const active = Boolean(islandWpUrl) && document.body.classList.contains('mini-mode') && !document.hidden;

    stopWaveColorTimer();
    if (shell) shell.classList.toggle('has-custom-wp', active);
    if (!imgEl || !vidEl) return;

    if (!active) {
      try { vidEl.pause(); } catch (_) {}
      imgEl.classList.remove('active');
      vidEl.classList.remove('active');
      if (coverEl && coverEl.complete && document.body.classList.contains('mini-mode')) {
        sampleAdaptiveWaveColor(coverEl);
      }
      return;
    }

    if (islandWpKind === 'image') {
      try { vidEl.pause(); } catch (_) {}
      vidEl.classList.remove('active');
      if (imgEl.getAttribute('src') !== islandWpUrl) {
        imgEl.onload = () => sampleAdaptiveWaveColor(imgEl);
        imgEl.src = islandWpUrl;
      } else {
        sampleAdaptiveWaveColor(imgEl);
      }
      imgEl.classList.add('active');
    } else {
      imgEl.classList.remove('active');
      let sampledFirstFrame = false;
      vidEl.onloadeddata = () => sampleAdaptiveWaveColor(vidEl);
      vidEl.onplaying = () => sampleAdaptiveWaveColor(vidEl);
      vidEl.ontimeupdate = () => {
        if (!sampledFirstFrame && vidEl.currentTime > 0) {
          sampledFirstFrame = true;
          sampleAdaptiveWaveColor(vidEl);
        }
      };
      if (vidEl.getAttribute('src') !== islandWpUrl) {
        vidEl.src = islandWpUrl;
      } else {
        sampleAdaptiveWaveColor(vidEl);
      }
      vidEl.classList.add('active');
      const p = vidEl.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
      waveSampleTimer = setInterval(() => {
        if (!document.body.classList.contains('mini-mode') || document.hidden) {
          stopWaveColorTimer();
          return;
        }
        sampleAdaptiveWaveColor(vidEl);
      }, 1000);
    }
  }

  function setWallpaper(url, kind) {
    islandWpUrl = String(url || '');
    islandWpKind = kind === 'image' ? 'image' : 'video';
    syncIslandWallpaperPlayback();
  }

  function setStyle(style) {
    const next = style === 'vinyl' ? 'vinyl' : 'cinema';
    document.documentElement.dataset.islandStyle = next;
    requestAnimationFrame(() => {
      if (lastTitleText) applyMarquee(el('miniTitle'), lastTitleText);
    });
  }

  function updateScrubFromEvent(e, trackEl) {
    const audio = deps?.getAudio?.();
    if (!audio || !audio.duration || !Number.isFinite(audio.duration) || !trackEl) return;
    const rect = trackEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    audio.currentTime = pos * audio.duration;
    deps?.onSeeked?.();
  }

  function updateVolumeFromEvent(e, barEl) {
    if (!barEl || typeof deps?.setVolume !== 'function') return;
    const rect = barEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    deps.setVolume(Math.round(pos * 100));
  }

  function sync(state) {
    if (!state) return;
    const titleEl = el('miniTitle');
    const artistEl = el('miniArtist');
    const coverEl = el('miniCover');
    const glowEl = el('miniAmbientGlow');
    const cinemaArtEl = el('miniCinemaArt');
    const shell = el('islandShell');
    const playBtn = el('miniBtnPlay');
    const favBtn = el('miniBtnFav');
    const progFill = el('miniProgressFill');
    const peekProgFill = el('miniPeekProgressFill');
    const timeCurEl = el('miniTimeCur');
    const timeDurEl = el('miniTimeDur');
    const volFill = el('miniVolFill');
    const muteBtn = el('miniBtnMute');

    const track = state.track || null;
    const art = state.artwork || DEFAULT_ART;
    const playing = Boolean(state.isPlaying);
    const key = track ? `${track.id || ''}:${art}` : 'idle';

    const nextTitle = track ? (track.title || 'Unknown Title') : 'MintPy';
    const nextArtist = track ? (track.artist || 'Unknown Artist') : (state.idleText || 'Выберите трек');
    if (artistEl && artistEl.textContent !== nextArtist) artistEl.textContent = nextArtist;
    if (nextTitle !== lastTitleText) {
      lastTitleText = nextTitle;
      applyMarquee(titleEl, nextTitle);
    }

    if (key !== lastTrackKey) {
      lastTrackKey = key;
      const artCss = `url("${sanitizeCssUrl(art)}")`;
      if (coverEl) {
        coverEl.onload = () => {
          if (!islandWpUrl && document.body.classList.contains('mini-mode')) sampleAdaptiveWaveColor(coverEl);
        };
        coverEl.src = art;
      }
      if (glowEl) glowEl.style.backgroundImage = track ? artCss : 'none';
      if (cinemaArtEl) {
        cinemaArtEl.classList.remove('art-pillarbox-fallback');
        cinemaArtEl.style.backgroundImage = artCss;
      }
      if (track) {
        cropBlackBars(art, key, (cleanUrl, fallbackWide) => {
          const cleanCss = `url("${sanitizeCssUrl(cleanUrl)}")`;
          if (coverEl && !fallbackWide) coverEl.src = cleanUrl;
          if (cinemaArtEl) {
            cinemaArtEl.style.backgroundImage = cleanCss;
            cinemaArtEl.classList.toggle('art-pillarbox-fallback', Boolean(fallbackWide));
          }
          if (glowEl && !fallbackWide) glowEl.style.backgroundImage = cleanCss;
          if (!islandWpUrl && !fallbackWide && coverEl && document.body.classList.contains('mini-mode')) {
            sampleAdaptiveWaveColor(coverEl);
          }
        });
      }
    }

    isCurrentlyPlaying = playing;
    document.body.classList.toggle('is-playing', playing);
    syncFftLoop();

    if (playBtn && lastPlayIconState !== playing) {
      lastPlayIconState = playing;
      playBtn.innerHTML = playing ? iconSvg('pause') : iconSvg('play');
    }

    if (favBtn) {
      const faved = Boolean(state.isFavorite);
      const dis = !track;
      if (lastFavDisabled !== dis) {
        lastFavDisabled = dis;
        favBtn.disabled = dis;
      }
      if (lastFavState !== faved) {
        lastFavState = faved;
        favBtn.classList.toggle('faved', faved);
        favBtn.innerHTML = faved ? iconSvg('heart') : iconSvg('heart-o');
      }
    }

    const dur = Number(state.duration) || 0;
    const cur = Number(state.currentTime) || 0;
    if (dur > 0 && Number.isFinite(dur)) {
      const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
      if (progFill) progFill.style.width = `${pct}%`;
      if (peekProgFill) peekProgFill.style.width = `${pct}%`;
      if (timeCurEl) timeCurEl.textContent = formatTime(cur);
      if (timeDurEl) timeDurEl.textContent = formatTime(dur);
    } else {
      if (progFill) progFill.style.width = '0%';
      if (peekProgFill) peekProgFill.style.width = '0%';
      if (timeCurEl) timeCurEl.textContent = '0:00';
      if (timeDurEl) timeDurEl.textContent = '0:00';
    }

    const vol = Math.max(0, Math.min(100, Math.round(Number(state.volPercent) || 0)));
    const muted = Boolean(state.isMuted);
    if (shell) shell.classList.toggle('is-muted', muted);
    if (volFill) volFill.style.width = `${muted ? 0 : vol}%`;
    if (muteBtn) {
      muteBtn.classList.toggle('is-muted', muted);
      const w1 = muteBtn.querySelector('.vol-wave-1');
      const w2 = muteBtn.querySelector('.vol-wave-2');
      if (w1) w1.style.display = muted || vol < 15 ? 'none' : 'block';
      if (w2) w2.style.display = muted || vol < 55 ? 'none' : 'block';
    }
  }

  function init(options) {
    deps = options || {};
    if (initialized) return;
    initialized = true;

    const bridge = deps.bridge || {};
    const restoreBtn = el('miniBtnRestore');
    const closeBtn = el('miniBtnClose');
    const dockBtn = el('miniBtnDockCycle');
    const playBtn = el('miniBtnPlay');
    const vinylStage = el('miniVinylStage');
    const cinemaHit = el('miniCinemaHit');
    const prevBtn = el('miniBtnPrev');
    const nextBtn = el('miniBtnNext');
    const favBtn = el('miniBtnFav');
    const muteBtn = el('miniBtnMute');
    const progWrap = el('miniProgressWrap');
    const volBar = el('miniVolBar');
    const widget = el('mini-player-widget');
    const stage = el('islandStage');

    if (restoreBtn) restoreBtn.onclick = () => bridge.setMiniMode?.(false);
    if (closeBtn) closeBtn.onclick = () => bridge.win?.('close');
    if (dockBtn) dockBtn.onclick = () => bridge.cycleIslandDock?.();
    if (playBtn) playBtn.onclick = () => deps.togglePlay?.();
    if (vinylStage) vinylStage.onclick = (e) => { e.stopPropagation(); deps.togglePlay?.(); };
    if (cinemaHit) cinemaHit.onclick = (e) => { e.stopPropagation(); deps.togglePlay?.(); };
    if (prevBtn) prevBtn.onclick = () => deps.prevTrack?.();
    if (nextBtn) nextBtn.onclick = () => deps.nextTrack?.();
    if (favBtn) favBtn.onclick = () => deps.toggleCurrentFavorite?.();
    if (muteBtn) muteBtn.onclick = () => deps.toggleMute?.();

    let suppressNextClick = false;
    window.addEventListener('click', (e) => {
      if (!suppressNextClick) return;
      suppressNextClick = false;
      e.preventDefault();
      e.stopPropagation();
    }, true);

    if (stage) {
      stage.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('.island-win-btn, .island-ctrl, .island-scrubber, .island-vol-pill, .island-vol-btn, .island-vol-track')) return;
        suppressNextClick = false;
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = stage.getBoundingClientRect();
        const rawNorm = rect.width > 0 ? ((e.clientX - rect.left) / rect.width - 0.5) * 2 : 0;
        const grabNormX = Math.max(-1, Math.min(1, rawNorm));
        let dragStarted = false;

        const onDragThresholdMove = (ev) => {
          if (dragStarted) return;
          if ((ev.buttons & 1) === 0) {
            cleanup();
            return;
          }
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5) {
            dragStarted = true;
            suppressNextClick = true;
            window.removeEventListener('mousemove', onDragThresholdMove);
            document.body.classList.add('island-jelly-dragging');
            bridge.islandDragStart?.(grabNormX);
          }
        };

        const cleanup = () => {
          window.removeEventListener('mousemove', onDragThresholdMove);
          window.removeEventListener('mouseup', onDragEnd);
          window.removeEventListener('blur', onDragEnd);
        };

        const onDragEnd = () => {
          cleanup();
          if (dragStarted) {
            dragStarted = false;
            bridge.islandDragEnd?.();
            setTimeout(() => { suppressNextClick = false; }, 120);
          }
        };

        window.addEventListener('mousemove', onDragThresholdMove);
        window.addEventListener('mouseup', onDragEnd);
        window.addEventListener('blur', onDragEnd);
      });
    }

    if (progWrap) {
      progWrap.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        scrubDragging = true;
        updateScrubFromEvent(e, progWrap);
      });
    }

    if (volBar) {
      volBar.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        volDragging = true;
        updateVolumeFromEvent(e, volBar);
      });
    }

    window.addEventListener('mousemove', (e) => {
      if (scrubDragging && progWrap) updateScrubFromEvent(e, progWrap);
      if (volDragging && volBar) updateVolumeFromEvent(e, volBar);
    });

    window.addEventListener('mouseup', () => {
      scrubDragging = false;
      volDragging = false;
    });

    if (widget) {
      widget.addEventListener('wheel', (e) => {
        e.preventDefault();
        const st = deps.getVolumeState?.() || { volPercent: 50 };
        const step = e.deltaY < 0 ? 3 : -3;
        deps.setVolume?.(Math.max(0, Math.min(100, st.volPercent + step)));
      }, { passive: false });

      widget.addEventListener('dblclick', (e) => {
        if (e.target.closest('button, .island-scrubber, .island-vol-pill')) return;
        bridge.setMiniMode?.(false);
      });

      widget.addEventListener('mousedown', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          deps.togglePlay?.();
        }
      });
    }

    document.addEventListener('visibilitychange', () => {
      syncFftLoop();
      syncIslandWallpaperPlayback();
    });

    let restoredAnimTimer = null;
    let enterPopTimer = null;

    bridge.onMiniTransition?.((ev) => {
      const phase = ev && ev.phase;
      if (ev && ev.edge && (phase === 'entering' || phase === 'exiting' || phase === 'restored')) {
        document.body.dataset.transitionEdge = ev.edge;
      }
      document.body.classList.toggle('mini-entering', phase === 'entering' || phase === 'entering-morph');
      document.body.classList.toggle('mini-morphing', phase === 'entering-morph');
      document.body.classList.toggle('mini-exiting', phase === 'exiting' || phase === 'exiting-morph');
      document.body.classList.toggle('mini-exiting-morph', phase === 'exiting-morph');
      if (phase === 'entering' && widget && ev.edge) {
        applyIslandVisualState({ edge: ev.edge, expanded: true });
      }
      if (phase === 'restored') {
        document.body.classList.remove('mini-entering', 'mini-morphing', 'mini-exiting', 'mini-exiting-morph');
        document.body.classList.add('mini-restored-anim');
        clearTimeout(restoredAnimTimer);
        restoredAnimTimer = setTimeout(() => {
          document.body.classList.remove('mini-restored-anim');
        }, 380);
      }
    });

    bridge.onMiniModeChange?.((isMini) => {
      const mini = Boolean(isMini);
      document.body.classList.remove('mini-entering', 'mini-morphing', 'mini-exiting', 'mini-exiting-morph');
      document.body.classList.toggle('mini-mode', mini);
      if (mini) {
        document.body.classList.add('island-enter-pop');
        clearTimeout(enterPopTimer);
        enterPopTimer = setTimeout(() => {
          document.body.classList.remove('island-enter-pop');
        }, 380);
        requestAnimationFrame(() => {
          if (lastTitleText) applyMarquee(el('miniTitle'), lastTitleText);
        });
      } else {
        document.body.classList.remove('island-is-peek', 'island-dock-top', 'island-dock-left', 'island-dock-right', 'island-jelly-dragging');
        if (stage) stage.style.transform = '';
      }
      deps.onMiniModeChanged?.(mini);
      syncFftLoop();
      syncIslandWallpaperPlayback();
    });

    bridge.onIslandJelly?.((ev) => {
      if (ev && ev.active) {
        document.body.classList.add('island-jelly-dragging');
        if (stage) {
          stage.style.transform = `matrix(${Number(ev.a).toFixed(5)}, ${Number(ev.b).toFixed(5)}, ${Number(ev.c).toFixed(5)}, ${Number(ev.d).toFixed(5)}, 0, 0)`;
        }
      } else {
        document.body.classList.remove('island-jelly-dragging');
        if (stage) stage.style.transform = '';
      }
    });

    bridge.onIslandState?.((st) => {
      applyIslandVisualState(st);
    });

    Promise.resolve(bridge.getIslandState?.() || bridge.getMiniMode?.())
      .then((res) => {
        const st = typeof res === 'boolean' ? { isMini: res } : res;
        if (!st || !st.isMini) return;
        document.body.classList.add('mini-mode');
        applyIslandVisualState(st);
        deps.onMiniModeChanged?.(true);
        syncFftLoop();
        syncIslandWallpaperPlayback();
      })
      .catch(() => {});
  }

  window.MintPyIsland = { init, sync, setStyle, setWallpaper };
})();
