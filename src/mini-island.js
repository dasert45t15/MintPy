// ============================================================================
// MintPy Desktop Dynamic Island Controller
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
  let fftRafId = null;
  let fftLastMs = 0;
  let fftData = null;
  const bandSmoothed = [0, 0, 0, 0];

  function sanitizeCssUrl(raw) {
    return String(raw || '').replace(/["\\()\r\n]/g, (ch) => encodeURIComponent(ch));
  }

  function el(id) {
    return document.getElementById(id);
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
    document.querySelectorAll('.island-eq').forEach((eq) => {
      eq.classList.remove('eq-live');
      eq.querySelectorAll('.bar').forEach((b) => { b.style.height = ''; });
    });
  }

  function stepFft(now) {
    const analyser = deps?.getAnalyser?.();
    if (!analyser || !isCurrentlyPlaying || !document.body.classList.contains('mini-mode') || document.hidden) {
      stopFftLoop();
      return;
    }
    fftRafId = requestAnimationFrame(stepFft);
    if (now - fftLastMs < 32) return;
    fftLastMs = now;

    const bins = analyser.frequencyBinCount || 128;
    if (!fftData || fftData.length !== bins) fftData = new Uint8Array(bins);
    analyser.getByteFrequencyData(fftData);

    const ranges = [[1, 5], [5, 14], [14, 34], [34, 72]];
    const heights = ranges.map(([lo, hi], idx) => {
      let sum = 0;
      const end = Math.min(bins, hi);
      for (let i = lo; i < end; i++) sum += fftData[i];
      const avg = end > lo ? sum / ((end - lo) * 255) : 0;
      const target = Math.min(1, Math.pow(avg, 0.72) * 1.45);
      bandSmoothed[idx] = bandSmoothed[idx] * 0.55 + target * 0.45;
      return (3 + bandSmoothed[idx] * 9).toFixed(1) + 'px';
    });

    document.querySelectorAll('.island-eq').forEach((eq) => {
      eq.classList.add('eq-live');
      const bars = eq.querySelectorAll('.bar');
      for (let i = 0; i < 4 && i < bars.length; i++) {
        bars[i].style.height = heights[i];
      }
    });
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
    const peekCoverEl = el('miniPeekCover');
    const peekTitleEl = el('miniPeekTitle');
    const glowEl = el('miniAmbientGlow');
    const playBtn = el('miniBtnPlay');
    const favBtn = el('miniBtnFav');
    const progFill = el('miniProgressFill');
    const peekProgFill = el('miniPeekProgressFill');
    const timeEl = el('miniTime');
    const volFill = el('miniVolFill');
    const volVal = el('miniVolVal');
    const muteBtn = el('miniBtnMute');
    const peekBar = el('islandPeekBar');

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
      applyMarquee(peekTitleEl, nextTitle);
    }

    if (key !== lastTrackKey) {
      lastTrackKey = key;
      if (coverEl) coverEl.src = art;
      if (peekCoverEl) peekCoverEl.src = art;
      if (glowEl) {
        glowEl.style.backgroundImage = track ? `url("${sanitizeCssUrl(art)}")` : 'none';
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
      if (timeEl) timeEl.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
    } else {
      if (progFill) progFill.style.width = '0%';
      if (peekProgFill) peekProgFill.style.width = '0%';
      if (timeEl) timeEl.textContent = '0:00 / 0:00';
    }

    const vol = Math.max(0, Math.min(100, Math.round(Number(state.volPercent) || 0)));
    const muted = Boolean(state.isMuted);
    if (peekBar) peekBar.classList.toggle('is-muted', muted);
    if (volFill) volFill.style.width = `${muted ? 0 : vol}%`;
    if (volVal) volVal.textContent = muted ? '0%' : `${vol}%`;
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
    const artBtn = el('miniTurntableStage');
    const prevBtn = el('miniBtnPrev');
    const nextBtn = el('miniBtnNext');
    const favBtn = el('miniBtnFav');
    const muteBtn = el('miniBtnMute');
    const progWrap = el('miniProgressWrap');
    const volBar = el('miniVolBar');
    const widget = el('mini-player-widget');

    if (restoreBtn) restoreBtn.onclick = () => bridge.setMiniMode?.(false);
    if (closeBtn) closeBtn.onclick = () => bridge.win?.('close');
    if (dockBtn) dockBtn.onclick = () => bridge.cycleIslandDock?.();
    if (playBtn) playBtn.onclick = () => deps.togglePlay?.();
    if (artBtn) {
      artBtn.onclick = (e) => {
        e.stopPropagation();
        deps.togglePlay?.();
      };
    }
    if (prevBtn) prevBtn.onclick = () => deps.prevTrack?.();
    if (nextBtn) nextBtn.onclick = () => deps.nextTrack?.();
    if (favBtn) favBtn.onclick = () => deps.toggleCurrentFavorite?.();
    if (muteBtn) muteBtn.onclick = () => deps.toggleMute?.();

    if (progWrap) {
      progWrap.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        scrubDragging = true;
        updateScrubFromEvent(e, progWrap);
      });
    }

    if (volBar) {
      volBar.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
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

      // Double-click empty shell area -> restore full MintPy
      widget.addEventListener('dblclick', (e) => {
        if (e.target.closest('button, input, .island-btn, .island-ctrl, .island-scrubber, .island-vol-pill, .island-art-btn')) return;
        bridge.setMiniMode?.(false);
      });

      // Middle-click anywhere on island -> Play/Pause
      widget.addEventListener('mousedown', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          deps.togglePlay?.();
        }
      });
    }

    document.addEventListener('visibilitychange', syncFftLoop);

    let restoredAnimTimer = null;
    let enterPopTimer = null;

    bridge.onMiniTransition?.((ev) => {
      const phase = ev && ev.phase;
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
        }, 300);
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
        }, 280);
        requestAnimationFrame(() => {
          if (lastTitleText) {
            applyMarquee(el('miniTitle'), lastTitleText);
            applyMarquee(el('miniPeekTitle'), lastTitleText);
          }
        });
      } else {
        document.body.classList.remove('island-is-peek', 'island-dock-top', 'island-dock-left', 'island-dock-right');
      }
      deps.onMiniModeChanged?.(mini);
      syncFftLoop();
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
      })
      .catch(() => {});
  }

  window.MintPyIsland = { init, sync };
})();
