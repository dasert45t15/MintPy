// MintPy Mobile Controller - v6.0.0
// Standalone mobile player logic with modular themes, IndexedDB bridge, and touch FX.

(function () {
  'use strict';

  // State
  let queue = [];
  let currentIndex = -1;
  let currentTrack = null;
  let isPlaying = false;
  let isShuffle = false;
  let repeatMode = 'off';
  try {
    const savedRep = localStorage.getItem('mintpy-mobile-repeat');
    if (savedRep === 'off' || savedRep === 'all' || savedRep === 'one') repeatMode = savedRep;
  } catch (_) {}
  let currentView = 'home';
  let seekDragging = false;
  let lastAnimatedTrackId = null;
  let lastPlayIconState = null;

  const bridge = window.api;
  const MobileThemes = window.MintPyMobileThemes || {};

  // Dual-Deck Audio Engine (Native HTML5 Audio for gapless preload & crossfade)
  const deckA = new Audio();
  const deckB = new Audio();
  [deckA, deckB].forEach(d => {
    d.loop = false;
    d.volume = 1.0;
    d.preload = 'auto';
  });
  let audio = deckA;
  let spareAudio = deckB;

  // Native Android Service MediaPlayer state (for HTTP streams running reliably in background)
  const hasNativePlayer = !!(window.AndroidNative && typeof window.AndroidNative.nativePlayUrl === 'function');
  let usingNativeAudio = false;
  let nativeCurrentTime = 0;
  let nativeDuration = 0;
  let nativePaused = true;
  let nativeHasSource = false;

  // Settings state
  let settings = {
    appearance: 'dark',
    style: 'zen',
    volumeNormalize: false,
    eqBands: { low: 0, mid: 0, high: 0 },
    crossfadeSeconds: 5,
    dynamicArtBg: false,
    liveWallpaperEnabled: true,
    customVideoName: '',
    savedWallpapers: [],
    activeWallpaperId: '',
    playbackSpeed: 1.0,
    uiOpacity: 1.0,
    vinylOpacity: 1.0,
    uiButtonHighlight: 'off',
    uiFontFamily: 'default',
    uiFontColor: '',
    uiNavColor: '',
    wallpaperFit: 'smart',
    wallpaperPosX: 50,
    autoCheckUpdates: true
  };

  const MOBILE_UI_FONTS = {
    default: '',
    inter: '"Inter", sans-serif',
    montserrat: '"Montserrat", sans-serif',
    rubik: '"Rubik", sans-serif',
    mono: '"JetBrains Mono", monospace',
    serif: '"Playfair Display", Georgia, serif',
    system: 'system-ui, -apple-system, sans-serif'
  };

  function applyMobileCustomUi() {
    const root = document.documentElement;
    const uiOp = (typeof settings.uiOpacity === 'number' && Number.isFinite(settings.uiOpacity))
      ? Math.min(1, Math.max(0.15, settings.uiOpacity)) : 1;
    root.style.setProperty('--ui-opacity', String(uiOp));
    const vOp = (typeof settings.vinylOpacity === 'number' && Number.isFinite(settings.vinylOpacity))
      ? Math.min(1, Math.max(0, settings.vinylOpacity)) : 1;
    root.style.setProperty('--vinyl-opacity', String(vOp));

    const contrast = (settings.uiButtonHighlight === 'soft' || settings.uiButtonHighlight === 'strong')
      ? settings.uiButtonHighlight : 'off';
    if (contrast === 'off') delete root.dataset.uiContrast;
    else root.dataset.uiContrast = contrast;

    const fk = (settings.uiFontFamily && MOBILE_UI_FONTS[settings.uiFontFamily]) ? settings.uiFontFamily : 'default';
    if (fk === 'default') {
      delete root.dataset.uiFont;
      root.style.removeProperty('--m-ui-font');
    } else {
      root.dataset.uiFont = fk;
      root.style.setProperty('--m-ui-font', MOBILE_UI_FONTS[fk]);
    }

    const fc = typeof settings.uiFontColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(settings.uiFontColor) ? settings.uiFontColor : '';
    if (fc) {
      root.dataset.uiColor = 'custom';
      root.style.setProperty('--text', fc);
      root.style.setProperty('--text-muted', `color-mix(in srgb, ${fc} 74%, transparent)`);
    } else {
      delete root.dataset.uiColor;
      root.style.removeProperty('--text');
      root.style.removeProperty('--text-muted');
    }

    const nc = typeof settings.uiNavColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(settings.uiNavColor) ? settings.uiNavColor : '';
    if (nc) {
      root.dataset.uiNavColor = 'custom';
      root.style.setProperty('--m-ui-nav-color', nc);
    } else {
      delete root.dataset.uiNavColor;
      root.style.removeProperty('--m-ui-nav-color');
    }

    window.mintpyWallpaperVideo?.setMediaFit?.(settings.wallpaperFit || 'smart', settings.wallpaperPosX ?? 50);
  }

  function ensureMobileWallpapersMigrated() {
    if (!Array.isArray(settings.savedWallpapers)) settings.savedWallpapers = [];
    if (settings.customVideoName && !settings.savedWallpapers.some((w) => w && w.id === 'legacy_video')) {
      settings.savedWallpapers.unshift({
        id: 'legacy_video',
        name: settings.customVideoName,
        kind: 'video',
        thumb: ''
      });
      if (!settings.activeWallpaperId) settings.activeWallpaperId = 'legacy_video';
    }
  }

  const THEME_LIST = MobileThemes.THEME_LIST || [
    { id: 'zen', name: 'Zen', emoji: '' }
  ];
  const EQ_PRESETS = MobileThemes.EQ_PRESETS || [];
  const SPEED_OPTIONS = MobileThemes.SPEED_OPTIONS || [0.85, 1.0, 1.15, 1.25, 1.5];

  function updateDynamicArtBg() {
    const el = $('#dynamicArtBg');
    if (!el) return;
    const art = currentTrack && typeof currentTrack.artwork === 'string' ? currentTrack.artwork.trim() : '';
    if (settings.dynamicArtBg && art && !art.includes('mintpy-logo')) {
      el.style.backgroundImage = `url("${art.replace(/"/g, '%22')}")`;
      el.classList.add('active');
    } else {
      el.classList.remove('active');
    }
  }

  async function syncMobileWallpaperVideo() {
    ensureMobileWallpapersMigrated();
    const enabled = settings.liveWallpaperEnabled !== false;
    const list = Array.isArray(settings.savedWallpapers) ? settings.savedWallpapers : [];
    const activeWp = settings.activeWallpaperId ? list.find((w) => w && w.id === settings.activeWallpaperId) : null;
    let url = '';
    let kind = activeWp?.kind || 'video';
    if (activeWp && bridge.getSavedWallpaperUrl) {
      try { url = (await bridge.getSavedWallpaperUrl(activeWp.id)) || ''; } catch (_) {}
      if (!url) {
        settings.savedWallpapers = list.filter((w) => w && w.id !== activeWp.id);
        settings.activeWallpaperId = '';
        settings.customVideoName = '';
      }
    }
    if (document.body) {
      document.body.classList.toggle('custom-video-bg', Boolean(enabled && url));
      document.body.classList.toggle('static-wallpaper-bg', !enabled);
    }
    window.mintpyWallpaperVideo?.setEnabled?.(enabled);
    window.mintpyWallpaperVideo?.setMediaFit?.(settings.wallpaperFit || 'smart', settings.wallpaperPosX ?? 50);
    if (window.mintpyWallpaperVideo?.setCustomMedia) {
      window.mintpyWallpaperVideo.setCustomMedia(url, kind);
    } else {
      window.mintpyWallpaperVideo?.setCustomUrl?.(url);
    }
    if (url && activeWp && !activeWp.thumb && window.mintpyWallpaperVideo?.generateThumbnail) {
      try {
        const thumb = await window.mintpyWallpaperVideo.generateThumbnail(url, kind);
        if (thumb) {
          activeWp.thumb = thumb;
          bridge.saveSettings(settings);
        }
      } catch (_) {}
    }
  }

  async function hydrateMobileWallpaperThumbs() {
    const list = Array.isArray(settings.savedWallpapers) ? settings.savedWallpapers : [];
    if (!window.mintpyWallpaperVideo?.generateThumbnail || !bridge.getSavedWallpaperUrl) return;
    let changed = false;
    for (const w of list) {
      if (!w || w.thumb) continue;
      try {
        const url = await bridge.getSavedWallpaperUrl(w.id);
        if (!url) continue;
        const thumb = await window.mintpyWallpaperVideo.generateThumbnail(url, w.kind || 'video');
        if (thumb) {
          w.thumb = thumb;
          changed = true;
          const img = document.querySelector(`.m-wp-card[data-wpid="${CSS.escape(w.id)}"] img`);
          if (img) img.src = thumb;
        }
      } catch (_) {}
    }
    if (changed) bridge.saveSettings(settings);
  }

  function syncNativeEq() {
    const b = settings.eqBands || {};
    const low = Number(b.low) || 0;
    const mid = Number(b.mid) || 0;
    const high = Number(b.high) || 0;
    if (window.AndroidNative && typeof window.AndroidNative.nativeSetEq === 'function') {
      try { window.AndroidNative.nativeSetEq(low, mid, high); } catch (_) {}
    }
  }

  function syncPlaybackSpeed() {
    const spd = Math.max(0.5, Math.min(2.0, Number(settings.playbackSpeed) || 1.0));
    settings.playbackSpeed = spd;
    [deckA, deckB].forEach(d => { try { d.playbackRate = spd; } catch (_) {} });
    if (window.AndroidNative && typeof window.AndroidNative.nativeSetPlaybackSpeed === 'function') {
      try { window.AndroidNative.nativeSetPlaybackSpeed(spd); } catch (_) {}
    }
  }

  // Helper DOM selectors
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);

  function icon(name) {
    return `<svg class="ico"><use href="#ico-${name}"/></svg>`;
  }

  function fmtTime(sec) {
    if (!sec || isNaN(sec) || !isFinite(sec)) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function safeArtwork(url) {
    return url && typeof url === 'string' && url.trim() ? url : '../assets/mintpy-logo.png';
  }

  function triggerAnim(el, cls, timeoutMs = 450) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    const cleanup = () => {
      el.classList.remove(cls);
      el.removeEventListener('animationend', cleanup);
    };
    el.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, timeoutMs);
  }

  function showToast(msg, type = 'info') {
    let container = document.getElementById('mintpy-mobile-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'mintpy-mobile-toast-container';
      Object.assign(container.style, {
        position: 'fixed',
        bottom: '84px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: '99999',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '8px',
        pointerEvents: 'none',
        width: 'max-content',
        maxWidth: 'calc(100vw - 32px)'
      });
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    const bgMap = {
      error: 'rgba(220, 38, 38, 0.92)',
      success: 'rgba(16, 185, 129, 0.92)',
      info: 'rgba(24, 24, 27, 0.92)'
    };
    const borderMap = {
      error: 'rgba(248, 113, 113, 0.35)',
      success: 'rgba(52, 211, 153, 0.35)',
      info: 'rgba(255, 255, 255, 0.14)'
    };

    Object.assign(toast.style, {
      background: bgMap[type] || bgMap.info,
      border: `1px solid ${borderMap[type] || borderMap.info}`,
      backdropFilter: 'blur(14px)',
      WebkitBackdropFilter: 'blur(14px)',
      color: '#ffffff',
      padding: '10px 16px',
      borderRadius: '14px',
      fontSize: '13px',
      fontWeight: '500',
      lineHeight: '1.35',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.38)',
      opacity: '0',
      transform: 'translateY(12px) scale(0.96)',
      transition: 'opacity 0.28s cubic-bezier(0.16, 1, 0.3, 1), transform 0.28s cubic-bezier(0.16, 1, 0.3, 1)',
      textAlign: 'center',
      wordBreak: 'break-word'
    });
    toast.textContent = msg;
    container.appendChild(toast);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        toast.style.opacity = '1';
        toast.style.transform = 'translateY(0) scale(1)';
      });
    });

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px) scale(0.96)';
      setTimeout(() => {
        toast.remove();
        if (container.childElementCount === 0) container.remove();
      }, 300);
    }, 3500);
  }

  // --- DUAL-DECK CROSSFADE & AUTO-QUEUE ---
  let crossfadeTimer = null;
  let isCrossfading = false;
  let preloadedTrackKey = null;
  let isPreloadingNext = false;
  let isAutoQueueing = false;
  let lastAutoQueuedTrackKey = null;
  let consecutiveFailures = 0;
  let playSessionId = 0;
  let failHandledSession = -1;
  let skipTimer = null;

  let fastRetryTrackId = '';

  function handlePlaybackFailure(sessionId, desc) {
    if (sessionId !== playSessionId || failHandledSession === sessionId) return;
    failHandledSession = sessionId;
    if (skipTimer) {
      clearTimeout(skipTimer);
      skipTimer = null;
    }
    if (currentTrack && bridge.invalidateTrackStream) {
      bridge.invalidateTrackStream(currentTrack.id);
    }
    if (currentTrack && currentTrack.source !== 'local' && fastRetryTrackId !== currentTrack.id) {
      fastRetryTrackId = currentTrack.id;
      playTrack(currentTrack, currentIndex, null, { forceProbe: true, isFastRetry: true });
      return;
    }
    if (currentTrack && currentTrack.source !== 'local' && currentTrack.title && bridge.resolveSearchTrack && !currentTrack._mirrorTried) {
      currentTrack._mirrorTried = true;
      const failedTrack = currentTrack;
      const failedId = failedTrack.id;
      bridge.resolveSearchTrack({ ...failedTrack, excludeIds: failedId ? [failedId] : [] }).then((mirror) => {
        if (sessionId === playSessionId && mirror && mirror.id && mirror.id !== failedId) {
          failedTrack.id = mirror.id;
          if (mirror.duration) failedTrack.duration = mirror.duration;
          if (mirror.artwork && (!failedTrack.artwork || /scdn\.co\/|spotifycdn\.com\//.test(failedTrack.artwork))) {
            failedTrack.artwork = mirror.artwork;
          }
          bridge.savePlaybackState({ queue, currentIndex });
          fastRetryTrackId = '';
          playTrack(failedTrack, currentIndex, null, { isFastRetry: true });
          return;
        }
        isPlaying = false;
        updateGlobalUI();
        consecutiveFailures++;
        const canSkip = queue.length > 1 || repeatMode !== 'off';
        if (consecutiveFailures >= 3 || !canSkip) {
          consecutiveFailures = 0;
          showToast(`Не удалось воспроизвести: ${desc}`, 'error');
          return;
        }
        showToast(`Ошибка трека (${desc}), переключаем...`, 'error');
        skipTimer = setTimeout(() => {
          if (sessionId === playSessionId) nextTrack();
        }, 1200);
      }).catch(() => {
        if (sessionId !== playSessionId) return;
        isPlaying = false;
        updateGlobalUI();
      });
      return;
    }
    isPlaying = false;
    updateGlobalUI();
    consecutiveFailures++;
    const canSkip = queue.length > 1 || repeatMode !== 'off';
    if (consecutiveFailures >= 3 || !canSkip) {
      consecutiveFailures = 0;
      showToast(`Не удалось воспроизвести: ${desc}`, 'error');
      return;
    }
    showToast(`Ошибка трека (${desc}), переключаем...`, 'error');
    skipTimer = setTimeout(() => {
      if (sessionId === playSessionId) nextTrack();
    }, 1500);
  }

  function getTrackKey(track) {
    if (!track) return '';
    return String(track.id || track.videoId || track.url || `${track.artist || ''}-${track.title || ''}`);
  }

  function cancelCrossfade() {
    if (crossfadeTimer) {
      clearInterval(crossfadeTimer);
      crossfadeTimer = null;
    }
    isCrossfading = false;
    preloadedTrackKey = null;
    isPreloadingNext = false;
    if (typeof spareAudio !== 'undefined' && spareAudio) {
      try {
        spareAudio.pause();
        spareAudio.removeAttribute('src');
        spareAudio.load();
        spareAudio.volume = 1.0;
      } catch (_) {}
    }
    if (audio) {
      audio.volume = 1.0;
    }
  }

  let mobileWaveMode = (typeof localStorage !== 'undefined' && localStorage.getItem('mintpy-wave-mode')) || 'all';
  let mobileRecentWaveSeeds = [];
  let mobileShownWaveIds = [];
  let mobileWaveTracks = null;
  let mobilePlayingWaveMode = false;
  let mobileTrackFinishReportedId = '';
  const MOBILE_WAVE_MODES = [
    { id: 'all', label: 'Моя волна' },
    { id: 'discover', label: 'Открытия' },
    { id: 'familiar', label: 'Знакомое' },
    { id: 'chill', label: 'Спокойное' },
    { id: 'upbeat', label: 'Бодрость' }
  ];

  async function fetchMobileWave(forceRefresh = false, opts = {}) {
    const U = window.MintPyUtils || {};
    const context = opts.context || 'wave';
    const mode = opts.mode || mobileWaveMode || 'all';
    const rotateSeeds = Boolean(opts.rotateSeeds);
    const desiredCount = opts.maxResults || (context === 'autoplay' ? 4 : 8);

    if (context === 'wave' && !forceRefresh && Array.isArray(mobileWaveTracks) && mobileWaveTracks.length >= desiredCount) {
      return mobileWaveTracks.slice(0, desiredCount);
    }

    const [historyList, favoritesList] = await Promise.all([
      bridge.getHistory ? bridge.getHistory().catch(() => []) : Promise.resolve([]),
      bridge.getFavorites ? bridge.getFavorites().catch(() => []) : Promise.resolve([])
    ]);

    const tasteProfile = U.loadTasteProfile ? U.loadTasteProfile() : { artists: {}, dislikedIds: [], dislikedSigs: [] };
    const seeds = U.pickWaveSeeds
      ? U.pickWaveSeeds({
          currentTrack,
          favorites: favoritesList,
          history: historyList,
          mode,
          context,
          tasteProfile,
          recentSeedIds: rotateSeeds ? mobileRecentWaveSeeds : [],
          maxSeeds: context === 'autoplay' ? 1 : (opts.maxSeeds || 3)
        })
      : [];

    if (context === 'wave' && seeds.length > 0) {
      mobileRecentWaveSeeds = [...mobileRecentWaveSeeds, ...seeds.map((s) => s.vid)].slice(-12);
    }

    const reasonTextMap = {
      rec_reason_current: 'Похоже на текущий',
      rec_reason_fav: 'Из избранного',
      rec_reason_hist: 'По истории'
    };

    const candidateGroups = [];
    if (seeds.length > 0 && typeof bridge.getRelatedTracks === 'function') {
      const lists = await Promise.all(
        seeds.map((s) => bridge.getRelatedTracks(s.vid, mode).catch(() => []))
      );
      lists.forEach((tracks, i) => {
        candidateGroups.push({
          tracks: Array.isArray(tracks) ? tracks : [],
          reason: reasonTextMap[seeds[i]?.reasonKey] || 'YouTube Music'
        });
      });
    }

    const rankOpts = {
      mode,
      context,
      queue,
      currentTrack,
      history: historyList,
      favorites: favoritesList,
      tasteProfile,
      recentlyShownIds: rotateSeeds ? mobileShownWaveIds : [],
      jitter: context === 'wave' ? (rotateSeeds ? 2.2 : 0.9) : 0.35,
      maxResults: desiredCount,
      maxPerArtist: context === 'autoplay' ? 1 : 2
    };

    let results = U.rankWaveCandidates ? U.rankWaveCandidates(candidateGroups, rankOpts) : [];

    // Fallback when user has only local tracks or no YT seeds yet
    if (results.length < Math.min(4, desiredCount) && bridge.searchTracks) {
      const seedArtist = String(currentTrack?.artist || favoritesList?.[0]?.artist || historyList?.[0]?.artist || '')
        .split(',')[0]
        .trim();
      const query = seedArtist || (mode === 'upbeat' ? 'indie dance synthpop hits' : 'chill indie lofi electronic');
      try {
        const searched = await bridge.searchTracks(query);
        if (Array.isArray(searched) && U.rankWaveCandidates) {
          const reason = seedArtist ? 'По артисту' : 'Подборка волны';
          results = U.rankWaveCandidates([...candidateGroups, { tracks: searched, reason }], rankOpts);
        }
      } catch {}
    }

    if (context === 'wave' && results.length > 0) {
      mobileWaveTracks = results;
      mobileShownWaveIds = [...mobileShownWaveIds, ...results.map((r) => r.id)].slice(-36);
    }
    return results;
  }

  async function maybeAutoQueueRecommended(remaining) {
    if (isAutoQueueing || !currentTrack) return;
    if (currentIndex + 2 < queue.length) return;
    if (typeof remaining === 'number' && remaining > 25) return;

    const currentKey = getTrackKey(currentTrack);
    if (lastAutoQueuedTrackKey === currentKey) return;

    isAutoQueueing = true;
    lastAutoQueuedTrackKey = currentKey;

    try {
      const activeMode = mobilePlayingWaveMode ? (mobileWaveMode || 'all') : 'all';
      const recs = await fetchMobileWave(true, {
        context: mobilePlayingWaveMode ? 'wave' : 'autoplay',
        mode: activeMode,
        maxResults: 4,
        maxSeeds: mobilePlayingWaveMode ? 2 : 1
      });
      const existingKeys = new Set(queue.map(getTrackKey));
      const additions = [];
      for (const item of (recs || [])) {
        const key = getTrackKey(item);
        if (!key || existingKeys.has(key)) continue;
        existingKeys.add(key);
        additions.push(item);
      }

      if (additions.length > 0) {
        queue.push(...additions);
        bridge.savePlaybackState({ queue, currentIndex });
        if (typeof updateGlobalUI === 'function') updateGlobalUI();
        showToast('Волна подобрала продолжение', 'info');
      }
    } catch (e) {
      console.warn('Auto-queue failed:', e);
    } finally {
      isAutoQueueing = false;
    }
  }

  async function checkAndPreloadNextTrack() {
    const paused = usingNativeAudio ? nativePaused : (!audio || audio.paused);
    const dur = usingNativeAudio ? (nativeDuration || currentTrack?.duration || 0) : (audio ? audio.duration : 0);
    const cur = usingNativeAudio ? nativeCurrentTime : (audio ? audio.currentTime : 0);
    if (dur && isFinite(dur) && !paused && currentTrack && mobileTrackFinishReportedId !== currentTrack.id && dur >= 35 && (cur / dur) >= 0.7) {
      mobileTrackFinishReportedId = currentTrack.id;
      window.MintPyUtils?.recordTrackFeedback?.(currentTrack, 'finish');
    }
    if (!dur || !isFinite(dur) || paused || isCrossfading) return;
    const remaining = dur - cur;
    if (remaining > 25 || remaining <= 0) return;

    if (repeatMode === 'one') return;
    if (repeatMode === 'off' && currentIndex + 2 >= queue.length) {
      await maybeAutoQueueRecommended(remaining);
    }

    const nextIdx = currentIndex + 1 < queue.length ? currentIndex + 1 : (repeatMode === 'all' && queue.length > 1 ? 0 : -1);
    if (nextIdx < 0 || !queue[nextIdx]) return;

    const nextTrackData = queue[nextIdx];
    const nextKey = getTrackKey(nextTrackData);
    if (preloadedTrackKey === nextKey || isPreloadingNext) return;

    isPreloadingNext = true;
    try {
      const url = await bridge.getTrackAudioUrl(nextTrackData);
      if (!url || isCrossfading) return;
      preloadedTrackKey = nextKey;
      if (usingNativeAudio) return;
      spareAudio.preload = 'auto';
      spareAudio.src = url;
      spareAudio.volume = 0;
      spareAudio.load();
    } catch (e) {
      console.warn('Preload next track failed:', e);
      preloadedTrackKey = null;
    } finally {
      isPreloadingNext = false;
    }
  }

  async function maybeCrossfade() {
    if (usingNativeAudio) return;
    if (isCrossfading || !audio || !audio.duration || !isFinite(audio.duration) || audio.paused) return;
    const cfSeconds = Number(typeof settings !== 'undefined' && settings?.crossfadeSeconds != null ? settings.crossfadeSeconds : 5);
    if (cfSeconds <= 0) return;

    const remaining = audio.duration - audio.currentTime;
    if (remaining > cfSeconds || remaining <= 0.15) return;

    if (repeatMode === 'one') return;
    if (currentIndex + 1 >= queue.length && (repeatMode !== 'all' || queue.length <= 1)) return;
    const nextIdx = currentIndex + 1 < queue.length ? currentIndex + 1 : 0;
    const nextTrackData = queue[nextIdx];
    if (!nextTrackData) return;

    isCrossfading = true;
    const nextKey = getTrackKey(nextTrackData);

    try {
      if (!spareAudio.src || preloadedTrackKey !== nextKey) {
        const url = await bridge.getTrackAudioUrl(nextTrackData);
        if (!url || !isCrossfading) {
          isCrossfading = false;
          return;
        }
        preloadedTrackKey = nextKey;
        spareAudio.preload = 'auto';
        spareAudio.src = url;
        spareAudio.volume = 0;
        spareAudio.load();
      }

      if (spareAudio.readyState < 2) {
        await new Promise((resolve, reject) => {
          const onReady = () => { cleanup(); resolve(); };
          const onErr = (err) => { cleanup(); reject(err); };
          const timer = setTimeout(() => { cleanup(); resolve(); }, 2500);
          const cleanup = () => {
            clearTimeout(timer);
            spareAudio.removeEventListener('canplay', onReady);
            spareAudio.removeEventListener('loadeddata', onReady);
            spareAudio.removeEventListener('error', onErr);
          };
          spareAudio.addEventListener('canplay', onReady, { once: true });
          spareAudio.addEventListener('loadeddata', onReady, { once: true });
          spareAudio.addEventListener('error', onErr, { once: true });
        });
      }

      if (!isCrossfading) return;

      spareAudio.volume = 0;
      const playPromise = spareAudio.play();
      if (playPromise) await playPromise;

      const durationMs = Math.max(500, Math.min(cfSeconds, Math.max(0.5, audio.duration - audio.currentTime)) * 1000);
      const stepMs = 50;
      const totalSteps = Math.max(1, Math.round(durationMs / stepMs));
      let step = 0;

      crossfadeTimer = setInterval(() => {
        if (!isCrossfading) {
          clearInterval(crossfadeTimer);
          crossfadeTimer = null;
          return;
        }

        step += 1;
        const progress = Math.min(1, step / totalSteps);
        audio.volume = Math.max(0, Math.min(1, 1 - progress));
        spareAudio.volume = Math.max(0, Math.min(1, progress));

        if (progress >= 1) {
          clearInterval(crossfadeTimer);
          crossfadeTimer = null;

          audio.pause();
          audio.removeAttribute('src');
          audio.load();

          [audio, spareAudio] = [spareAudio, audio];
          audio.volume = 1.0;
          spareAudio.volume = 1.0;

          isCrossfading = false;
          preloadedTrackKey = null;

          currentIndex = nextIdx;
          currentTrack = queue[currentIndex];
          isPlaying = true;

          bridge.savePlaybackState({ queue, currentIndex });
          if (currentTrack) bridge.recordHistory(currentTrack);
          updateGlobalUI();
          updateTimelineUI();

          if (window.mintpyLyrics && window.mintpyLyrics.onTrackChange) {
            window.mintpyLyrics.onTrackChange(currentTrack);
          }
          if (typeof updateMediaSession === 'function') {
            updateMediaSession(currentTrack);
          }

          if (currentIndex + 1 >= queue.length) {
            maybeAutoQueueRecommended(audio.duration || 0);
          }
        }
      }, stepMs);
    } catch (e) {
      console.warn('Crossfade failed:', e);
      isCrossfading = false;
      if (audio) audio.volume = 1.0;
    }
  }

  // --- AUDIO SETUP & EVENTS ---
  function setupAudio() {
    window.__mintpyNativeAudioEvent = function (event, posMs, durMs, playing) {
      if (!usingNativeAudio && !(event === 'sync' && nativeHasSource)) return;
      nativeCurrentTime = Math.max(0, (Number(posMs) || 0) / 1000);
      if (Number(durMs) > 0) nativeDuration = Number(durMs) / 1000;

      if (event === 'prepared') {
        consecutiveFailures = 0;
        updateTimelineUI();
      } else if (event === 'play') {
        nativePaused = false;
        isPlaying = true;
        if (currentTrack) bridge.recordHistory(currentTrack);
        updateGlobalUI();
        updateTimelineUI();
      } else if (event === 'pause') {
        nativePaused = true;
        isPlaying = false;
        updateGlobalUI();
        updateTimelineUI();
      } else if (event === 'timeupdate') {
        nativePaused = !playing;
        isPlaying = !!playing;
        updateTimelineUI();
        checkAndPreloadNextTrack();
        if (window.mintpyLyrics && window.mintpyLyrics.onTimeUpdate) {
          window.mintpyLyrics.onTimeUpdate(nativeCurrentTime);
        }
      } else if (event === 'sync') {
        nativePaused = !playing;
        isPlaying = !!playing;
        updateGlobalUI();
        updateTimelineUI();
      } else if (event === 'ended') {
        nativePaused = true;
        isPlaying = false;
        updateGlobalUI();
        if (window.mintpySleepTimer?.onTrackEnded?.()) return;
        handleMobileTrackEnded();
      } else if (event === 'error') {
        nativePaused = true;
        isPlaying = false;
        handlePlaybackFailure(playSessionId, 'Ошибка аудио (' + posMs + '/' + durMs + ')');
      }
    };

    const decks = typeof deckA !== 'undefined' && typeof deckB !== 'undefined' ? [deckA, deckB] : [audio, spareAudio].filter(Boolean);
    decks.forEach((deck) => {
      deck.ontimeupdate = () => {
        if (deck === audio) {
          updateTimelineUI();
          checkAndPreloadNextTrack();
          maybeCrossfade();
          if (window.mintpyLyrics && window.mintpyLyrics.onTimeUpdate) {
            window.mintpyLyrics.onTimeUpdate(audio.currentTime);
          }
        }
      };

      deck.onloadedmetadata = () => {
        if (deck === audio) updateTimelineUI();
      };

      deck.ondurationchange = () => {
        if (deck === audio) updateTimelineUI();
      };

      deck.onplay = () => {
        if (deck === audio) {
          isPlaying = true;
          if (currentTrack) bridge.recordHistory(currentTrack);
          updateGlobalUI();
        }
      };

      deck.onpause = () => {
        if (deck === audio && !isCrossfading) {
          isPlaying = false;
          updateGlobalUI();
        }
      };

      deck.onended = () => {
        if (deck === audio && !isCrossfading) {
          if (window.mintpySleepTimer?.onTrackEnded?.()) return;
          handleMobileTrackEnded();
        }
      };

      deck.onerror = () => {
        if (!deck.src || deck.src === window.location.href) return;
        if (deck !== audio) return;
        const err = deck.error;
        const codeMap = { 1: 'Прервано', 2: 'Сбой сети (DPI/блок)', 3: 'Ошибка декодирования', 4: 'Формат не поддерживается' };
        const desc = err ? (codeMap[err.code] || ('Код ' + err.code)) : 'Сбой аудио';
        console.warn('Audio playback error:', desc, deck.src);
        handlePlaybackFailure(playSessionId, desc);
      };
    });
  }

  // --- PLAYBACK CONTROL ---
  async function playTrack(track, index, newQueue = null, opts = {}) {
    cancelCrossfade();
    audio.volume = 1.0;
    if (!track) return;
    if (!opts?.isFastRetry) fastRetryTrackId = '';
    const prevDur = usingNativeAudio ? (nativeDuration || currentTrack?.duration || 0) : (audio?.duration || 0);
    const prevPos = usingNativeAudio ? (nativeCurrentTime || 0) : (audio?.currentTime || 0);
    if (currentTrack && track.id !== currentTrack.id && prevDur >= 35 && prevPos >= 1.5 && prevPos < 15) {
      window.MintPyUtils?.recordTrackFeedback?.(currentTrack, 'skip');
    }
    mobileTrackFinishReportedId = '';
    const sessionId = ++playSessionId;
    if (skipTimer) {
      clearTimeout(skipTimer);
      skipTimer = null;
    }
    if (newQueue) {
      queue = [...newQueue];
      consecutiveFailures = 0;
      mobilePlayingWaveMode = Boolean(opts?.fromWave);
      if (!opts?.fromWave) mobileWaveTracks = null;
    }
    currentIndex = index;
    currentTrack = track;
    isPlaying = false;

    updateGlobalUI();
    bridge.savePlaybackState({ queue, currentIndex });

    try {
      audio.pause();

      // Resolve stream URL via Mobile Bridge
      const streamUrl = await bridge.getTrackAudioUrl(track, { forceProbe: Boolean(opts?.forceProbe) });
      if (sessionId !== playSessionId) return;
      if (!streamUrl) {
        throw new Error('Поток не найден: ' + (track.title || track.id));
      }

      if (hasNativePlayer && (streamUrl.startsWith('http://') || streamUrl.startsWith('https://'))) {
        usingNativeAudio = true;
        nativeHasSource = true;
        nativeCurrentTime = 0;
        nativeDuration = Number(track.duration) || 0;
        nativePaused = false;
        try { audio.pause(); } catch (_) {}

        window.AndroidNative.nativePlayUrl(
          streamUrl,
          track.title || 'MintPy',
          track.artist || '',
          track.album || 'MintPy',
          track.artwork || '',
          Number(track.duration) || 0
        );

        consecutiveFailures = 0;
        isPlaying = true;
        updateGlobalUI();
        if (window.mintpyLyrics && window.mintpyLyrics.onTrackChange) {
          window.mintpyLyrics.onTrackChange(track);
        }
        const nextIdx = currentIndex + 1;
        if (bridge.prefetchTrack) {
          if (nextIdx < queue.length) setTimeout(() => bridge.prefetchTrack(queue[nextIdx]), 350);
          if (nextIdx + 1 < queue.length) setTimeout(() => bridge.prefetchTrack(queue[nextIdx + 1]), 1200);
        }
        return;
      }

      if (usingNativeAudio && window.AndroidNative && typeof window.AndroidNative.nativeStopPlayer === 'function') {
        window.AndroidNative.nativeStopPlayer();
      }
      usingNativeAudio = false;
      nativeHasSource = false;

      audio.src = streamUrl;
      audio.load();
      audio.volume = 1.0;
      audio.playbackRate = Math.max(0.5, Math.min(2.0, Number(settings.playbackSpeed) || 1.0));
      const playPromise = audio.play();
      if (playPromise) await playPromise;
      if (sessionId !== playSessionId) return;

      consecutiveFailures = 0;
      isPlaying = true;
      updateGlobalUI();
      if (window.mintpyLyrics && window.mintpyLyrics.onTrackChange) {
        window.mintpyLyrics.onTrackChange(track);
      }
      const nextIdx = currentIndex + 1;
      if (bridge.prefetchTrack) {
        if (nextIdx < queue.length) setTimeout(() => bridge.prefetchTrack(queue[nextIdx]), 350);
        if (nextIdx + 1 < queue.length) setTimeout(() => bridge.prefetchTrack(queue[nextIdx + 1]), 1200);
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.error('Playback failed:', e);
      handlePlaybackFailure(sessionId, e.message || 'Сбой воспроизведения');
    }
  }

  function togglePlay() {
    cancelCrossfade();
    audio.volume = 1.0;
    if (usingNativeAudio) {
      if (!nativeHasSource && currentTrack) {
        return playTrack(currentTrack, currentIndex);
      }
      if (nativePaused) {
        if (window.AndroidNative && window.AndroidNative.nativeResume) window.AndroidNative.nativeResume();
      } else {
        if (window.AndroidNative && window.AndroidNative.nativePause) window.AndroidNative.nativePause();
      }
      return;
    }
    if (!audio.src && currentTrack) {
      return playTrack(currentTrack, currentIndex);
    }
    if (!audio.src && queue.length) {
      return playTrack(queue[0], 0);
    }
    if (!audio.src) return;

    if (audio.paused) {
      audio.play().catch(console.warn);
    } else {
      audio.pause();
    }
  }

  function handleMobileTrackEnded() {
    const dur = usingNativeAudio ? (nativeDuration || currentTrack?.duration || 0) : (audio ? audio.duration : 0);
    if (currentTrack && mobileTrackFinishReportedId !== currentTrack.id && dur >= 20) {
      mobileTrackFinishReportedId = currentTrack.id;
      window.MintPyUtils?.recordTrackFeedback?.(currentTrack, 'finish');
    }
    if (!queue.length) return;
    if (repeatMode === 'one') {
      playTrack(currentTrack, currentIndex);
      return;
    }
    if (repeatMode === 'all') {
      const nextIdx = (currentIndex + 1) % queue.length;
      playTrack(queue[nextIdx], nextIdx);
      return;
    }
    if (currentIndex + 1 < queue.length) {
      playTrack(queue[currentIndex + 1], currentIndex + 1);
      return;
    }
    maybeAutoQueueRecommended(0).then(() => {
      if (currentIndex + 1 < queue.length) {
        playTrack(queue[currentIndex + 1], currentIndex + 1);
      } else {
        isPlaying = false;
        updateGlobalUI();
      }
    }).catch(() => {
      isPlaying = false;
      updateGlobalUI();
    });
  }

  function nextTrack() {
    cancelCrossfade();
    audio.volume = 1.0;
    if (!queue.length) return;
    window.mintpyMobileFX?.setTrackDirection?.(1);
    const nextIdx = (currentIndex + 1) % queue.length;
    playTrack(queue[nextIdx], nextIdx);
  }

  function prevTrack() {
    cancelCrossfade();
    audio.volume = 1.0;
    if (!queue.length) return;
    const curPos = usingNativeAudio ? nativeCurrentTime : (audio.currentTime || 0);
    if (curPos > 3) {
      if (usingNativeAudio) {
        if (window.AndroidNative && window.AndroidNative.nativeSeekTo) window.AndroidNative.nativeSeekTo(0);
        nativeCurrentTime = 0;
        updateTimelineUI();
      } else {
        audio.currentTime = 0;
      }
      return;
    }
    window.mintpyMobileFX?.setTrackDirection?.(-1);
    let prevIdx = currentIndex - 1;
    if (prevIdx < 0) prevIdx = queue.length - 1;
    playTrack(queue[prevIdx], prevIdx);
  }

  function toggleShuffle() {
    isShuffle = !isShuffle;
    if (isShuffle && queue.length > 1) {
      const cur = currentIndex >= 0 ? queue[currentIndex] : null;
      const rest = queue.filter((_, i) => i !== currentIndex);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      queue = cur ? [cur, ...rest] : rest;
      currentIndex = cur ? 0 : -1;
    }
    updateGlobalUI();
  }

  function toggleRepeat() {
    if (repeatMode === 'off') repeatMode = 'all';
    else if (repeatMode === 'all') repeatMode = 'one';
    else repeatMode = 'off';
    try { localStorage.setItem('mintpy-mobile-repeat', repeatMode); } catch (_) {}
    audio.loop = false;
    const labels = { off: 'Повтор выкл', all: 'Повтор плейлиста', one: 'Повтор одного трека' };
    showToast(labels[repeatMode], 'info');
    updateGlobalUI();
  }

  function seekTo(fraction) {
    cancelCrossfade();
    audio.volume = 1.0;
    const dur = usingNativeAudio ? (nativeDuration || currentTrack?.duration || 0) : (audio.duration || 0);
    if (!dur || !isFinite(dur)) return;
    const target = Math.max(0, Math.min(dur, fraction * dur));
    if (usingNativeAudio) {
      nativeCurrentTime = target;
      if (window.AndroidNative && window.AndroidNative.nativeSeekTo) {
        window.AndroidNative.nativeSeekTo(target);
      }
      updateTimelineUI(true);
      return;
    }
    audio.currentTime = target;
    updateTimelineUI(true);
  }

  // --- UI SYNC ---
  function updateTimelineUI(forcePos = false) {
    const cur = usingNativeAudio ? nativeCurrentTime : (audio.currentTime || 0);
    const dur = usingNativeAudio
      ? (nativeDuration || currentTrack?.duration || 0)
      : (audio.duration && isFinite(audio.duration) ? audio.duration : (currentTrack?.duration || 0));
    const pct = dur > 0 ? (cur / dur) * 100 : 0;

    // Home timeline elements
    const fill = $('#homeSeekFill');
    const curEl = $('#homeCurTime');
    const totEl = $('#homeTotTime');
    const thumb = $('#homeSeekThumb');
    if (fill) fill.style.width = `${pct}%`;
    if (thumb) thumb.style.left = `${pct}%`;
    if (curEl) curEl.textContent = fmtTime(cur);
    if (totEl) totEl.textContent = fmtTime(dur);

    // Mini player progress fill
    const miniFill = $('#miniProgressFill');
    if (miniFill) miniFill.style.width = `${pct}%`;

    if (!usingNativeAudio && window.updateMobilePositionState) {
      window.updateMobilePositionState({ duration: dur, position: cur }, forcePos);
    }
  }

  function syncMobileTrackRows() {
    const curKey = currentTrack ? String(currentTrack.id || '') : '';
    $$('#viewRoot .track-row[data-track-id]').forEach(r => {
      const act = !!curKey && r.dataset.trackId === curKey;
      r.classList.toggle('active', act);
      const eq = r.querySelector('.m-eq-bars');
      if (eq) eq.classList.toggle('paused', !isPlaying);
    });
  }

  function updateGlobalUI() {
    // 1. Home View Turntable & Play button
    const homeCover = $('#homeCover');
    const homeVinyl = $('#homeVinyl');
    const homeVinylLabel = $('#homeVinylLabel');
    const homeTitle = $('#homeTitle');
    const homeArtist = $('#homeArtist');
    const homePlayBtn = $('#homePlayBtn');
    const homeShuffleBtn = $('#homeShuffleBtn');
    const homeRepeatBtn = $('#homeRepeatBtn');
    const homeFavBtn = $('#homeFavBtn');

    const trackKey = currentTrack ? getTrackKey(currentTrack) : null;
    const trackChanged = !!currentTrack && trackKey !== lastAnimatedTrackId;
    if (trackKey) {
      lastAnimatedTrackId = trackKey;
    } else {
      lastAnimatedTrackId = null;
    }

    if (homeCover && currentTrack) {
      homeCover.src = safeArtwork(currentTrack.artwork);
      if (homeVinylLabel) homeVinylLabel.src = safeArtwork(currentTrack.artwork);
      if (homeTitle) homeTitle.textContent = currentTrack.title || 'Untitled';
      if (homeArtist) homeArtist.textContent = currentTrack.artist || 'Unknown';
      if (trackChanged) {
        triggerAnim(homeCover, 'track-swap', 400);
        triggerAnim(homeTitle, 'track-swap', 340);
        triggerAnim(homeArtist, 'track-swap', 340);
      }
    }

    if (homeVinyl) {
      homeVinyl.classList.toggle('playing', isPlaying);
    }
    const homeStage = $('.home-art-stage');
    if (homeStage) {
      homeStage.classList.toggle('playing', isPlaying);
    }
    updateDynamicArtBg();

    const playStateChanged = lastPlayIconState !== isPlaying;
    if (playStateChanged) {
      lastPlayIconState = isPlaying;
    }

    if (homePlayBtn) {
      homePlayBtn.innerHTML = isPlaying ? icon('pause') : icon('play');
      homePlayBtn.classList.toggle('playing', isPlaying);
      if (playStateChanged) triggerAnim(homePlayBtn, 'icon-pop', 280);
    }
    if (homeShuffleBtn) {
      homeShuffleBtn.classList.toggle('active', isShuffle);
    }
    if (homeRepeatBtn) {
      homeRepeatBtn.classList.toggle('active', repeatMode !== 'off');
      homeRepeatBtn.innerHTML = icon(repeatMode === 'one' ? 'repeat-one' : 'repeat');
    }

    if (homeFavBtn && currentTrack) {
      if (typeof bridge.isFavoriteSync === 'function') {
        const isFaved = bridge.isFavoriteSync(currentTrack.id);
        homeFavBtn.innerHTML = isFaved ? icon('heart') : icon('heart-o');
        homeFavBtn.classList.toggle('active', isFaved);
      } else {
        bridge.getFavorites().then(favs => {
          const isFaved = favs.some(f => f.id === currentTrack.id);
          homeFavBtn.innerHTML = isFaved ? icon('heart') : icon('heart-o');
          homeFavBtn.classList.toggle('active', isFaved);
        });
      }
    }

    // 2. Mini Player
    const miniPlayer = $('#miniPlayer');
    const miniArt = $('#miniArt');
    const miniTitle = $('#miniTitle');
    const miniArtist = $('#miniArtist');
    const miniPlayBtn = $('#miniPlayBtn');
    const miniArtDisc = $('#miniArtDisc');

    if (currentView !== 'home' && currentTrack) {
      miniPlayer.classList.add('visible');
      miniArt.src = safeArtwork(currentTrack.artwork);
      miniTitle.textContent = currentTrack.title || 'Untitled';
      miniArtist.textContent = currentTrack.artist || 'Unknown';
      miniPlayBtn.innerHTML = isPlaying ? icon('pause') : icon('play');
      if (playStateChanged) triggerAnim(miniPlayBtn, 'icon-pop', 280);
      if (miniArtDisc) miniArtDisc.classList.toggle('playing', isPlaying);
    } else {
      miniPlayer.classList.remove('visible');
    }

    syncMobileTrackRows();
    window.isPlaying = isPlaying;

    // 3. Android MediaSession & Notification Lockscreen (handled natively by PlaybackService for stream tracks)
    if (!usingNativeAudio && window.updateMobileMediaSession) {
      window.updateMobileMediaSession(currentTrack, isPlaying, audio.currentTime || 0);
    }
  }

  // --- VIEW ROUTING ---
  function navigate(viewName) {
    window.mintpyMobileFX?.setTabDirection?.(viewName);
    currentView = viewName;
    $$('.nav-tab').forEach(t => {
      const isTab = t.dataset.view === viewName || (viewName === 'history' && t.dataset.view === 'favorites');
      t.classList.toggle('active', isTab);
    });

    const root = $('#viewRoot');
    root.scrollTop = 0;
    root.innerHTML = '';

    if (viewName === 'home') renderHome(root);
    else if (viewName === 'search') renderSearch(root);
    else if (viewName === 'favorites') renderFavorites(root, 'favorites');
    else if (viewName === 'history') renderFavorites(root, 'history');
    else if (viewName === 'playlists') renderPlaylists(root);
    else if (viewName === 'settings') renderSettings(root, true);

    updateGlobalUI();
  }

  // ==================== HOME VIEW RENDERER ====================
  function renderHome(container) {
    const artUrl = safeArtwork(currentTrack?.artwork);
    const ttl = currentTrack?.title || 'Nothing playing';
    const art = currentTrack?.artist || 'Choose a track in Search';

    container.innerHTML = `
      <div class="home-container view-enter">
        <!-- Turntable Stage: Vinyl is strictly smaller than cover so it never protrudes top/bottom -->
        <div class="home-art-stage ${isPlaying ? 'playing' : ''}" id="homeArtStage">
          <img class="home-cover" id="homeCover" src="${artUrl}" alt="Album Art">
          <div class="home-vinyl ${isPlaying ? 'playing' : ''}" id="homeVinyl">
            <img class="home-vinyl-label" id="homeVinylLabel" src="${artUrl}" alt="Vinyl Label">
            <span class="home-vinyl-hole"></span>
          </div>
        </div>

        <!-- Track Metadata -->
        <div class="home-track-meta">
          <h2 class="home-title" id="homeTitle">${esc(ttl)}</h2>
          <span class="home-artist" id="homeArtist">${esc(art)}</span>
        </div>

        <!-- Timeline -->
        <div class="home-timeline">
          <div class="timeline-bar" id="homeSeekBar">
            <div class="timeline-track">
              <div class="timeline-fill" id="homeSeekFill"></div>
            </div>
            <div class="timeline-thumb" id="homeSeekThumb"></div>
          </div>
          <div class="timeline-time">
            <span id="homeCurTime">0:00</span>
            <span id="homeTotTime">0:00</span>
          </div>
        </div>

        <!-- Primary Controls -->
        <div class="home-controls">
          <button class="home-ctrl-btn ${isShuffle ? 'active' : ''}" id="homeShuffleBtn" title="Перемешать">
            ${icon('shuffle')}
          </button>
          <button class="home-ctrl-btn" id="homePrevBtn" title="Предыдущий">
            ${icon('prev')}
          </button>
          <button class="home-play-btn" id="homePlayBtn" title="Воспроизведение">
            ${isPlaying ? icon('pause') : icon('play')}
          </button>
          <button class="home-ctrl-btn" id="homeNextBtn" title="Следующий">
            ${icon('next')}
          </button>
          <button class="home-ctrl-btn ${repeatMode !== 'off' ? 'active' : ''}" id="homeRepeatBtn" title="Повтор">
            ${icon(repeatMode === 'one' ? 'repeat-one' : 'repeat')}
          </button>
        </div>

        <!-- Secondary Actions -->
        <div class="home-sub-actions">
          <button class="home-sub-btn" id="homeFavBtn">
            ${icon('heart-o')} <span>Любимое</span>
          </button>
          <button class="home-sub-btn" id="homeOfflineBtn">
            ${bridge.isTrackOfflineSync?.(currentTrack?.id) ? icon('check') : icon('download')} <span>Офлайн</span>
          </button>
          <button class="home-sub-btn" id="homeAddToPlBtn">
            ${icon('add-to-list')} <span>В плейлист</span>
          </button>
          <button class="home-sub-btn" id="homeQueueBtn">
            ${icon('queue')} <span>Очередь</span>
          </button>
          <button class="home-sub-btn" id="homeLyricsBtn">
            ${icon('lyrics')} <span>Текст</span>
          </button>
        </div>

        <section class="mobile-wave-section" id="mobileWaveSection">
          <div class="mobile-wave-head">
            <div>
              <div class="mobile-wave-badge">МОЯ ВОЛНА</div>
              <div class="mobile-wave-sub">YouTube Music Radio под твой вкус</div>
            </div>
            <div class="mobile-wave-head-actions">
              <button class="chip-btn" id="homeWaveRefreshBtn" title="Обновить волну">↻</button>
              <button class="search-go-btn" id="homeWavePlayBtn" style="height:30px;padding:0 12px;font-size:12px;">
                ${icon('play')} Волна
              </button>
            </div>
          </div>
          <div class="mobile-wave-chips" id="homeWaveChips">
            ${MOBILE_WAVE_MODES.map((m) => `<button class="chip-btn${mobileWaveMode === m.id ? ' active' : ''}" data-mode="${m.id}">${esc(m.label)}</button>`).join('')}
          </div>
          <div class="mobile-wave-list" id="homeWaveList">
            <div class="mobile-wave-loading">Подбираем треки в волну...</div>
          </div>
        </section>
      </div>
    `;

    // Bind Home UI + Horizontal Swipe Gestures on Stage
    let stageSwiped = false;
    const stageEl = $('#homeArtStage');
    if (stageEl) {
      let startX = 0;
      let startY = 0;
      stageEl.addEventListener('touchstart', (e) => {
        if (!e.touches || !e.touches[0]) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        stageSwiped = false;
      }, { passive: true });
      stageEl.addEventListener('touchend', (e) => {
        if (!e.changedTouches || !e.changedTouches[0]) return;
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          stageSwiped = true;
          stageEl.style.transform = `translateX(${dx < 0 ? -18 : 18}px)`;
          setTimeout(() => { if (stageEl) stageEl.style.transform = ''; }, 180);
          if (dx < 0) nextTrack();
          else prevTrack();
        }
      }, { passive: true });
    }

    const onStageTap = () => {
      if (stageSwiped) { stageSwiped = false; return; }
      togglePlay();
    };
    $('#homePlayBtn').onclick = togglePlay;
    const coverEl = $('#homeCover');
    if (coverEl) coverEl.onclick = onStageTap;
    const vinylEl = $('#homeVinyl');
    if (vinylEl) vinylEl.onclick = onStageTap;
    $('#homePrevBtn').onclick = prevTrack;
    $('#homeNextBtn').onclick = nextTrack;
    $('#homeShuffleBtn').onclick = toggleShuffle;
    $('#homeRepeatBtn').onclick = toggleRepeat;
    const queueBtn = $('#homeQueueBtn');
    if (queueBtn) queueBtn.onclick = openQueueSheet;

    $('#homeFavBtn').onclick = async () => {
      if (!currentTrack) return;
      const favBtn = $('#homeFavBtn');
      const favs = await bridge.getFavorites();
      const isFaved = favs.some(f => f.id === currentTrack.id);
      if (isFaved) {
        await bridge.removeFavorite(currentTrack.id);
      } else {
        await bridge.addFavorite(currentTrack);
        triggerAnim(favBtn, 'fav-pop', 400);
      }
      updateGlobalUI();
    };

    const addToPlBtn = $('#homeAddToPlBtn');
    if (addToPlBtn) {
      addToPlBtn.onclick = () => {
        if (!currentTrack) return;
        openPlaylistPickerSheet(currentTrack);
      };
    }

    const lyrBtn = $('#homeLyricsBtn');
    if (lyrBtn) {
      lyrBtn.onclick = () => window.mintpyLyrics && window.mintpyLyrics.toggle();
    }

    const offBtn = $('#homeOfflineBtn');
    if (offBtn) {
      offBtn.onclick = async () => {
        if (!currentTrack) return;
        if (currentTrack.source === 'local') {
          showToast('Локальный трек уже хранится на телефоне', 'info');
          return;
        }
        if (bridge.isTrackOfflineSync?.(currentTrack.id)) {
          if (window.confirm('Удалить трек из офлайн-памяти?')) {
            await bridge.removeOfflineTrack(currentTrack.id);
            offBtn.innerHTML = `${icon('download')} <span>Офлайн</span>`;
            showToast('Удалено из офлайн-кэша', 'info');
          }
          return;
        }
        offBtn.disabled = true;
        showToast('⬇ Скачиваем трек для офлайн-прослушивания...', 'info');
        try {
          await bridge.downloadTrackOffline(currentTrack);
          offBtn.innerHTML = `${icon('check')} <span>Офлайн</span>`;
          showToast('✓ Трек сохранён офлайн!', 'success');
        } catch (err) {
          showToast(err.message || 'Ошибка скачивания', 'error');
        } finally {
          offBtn.disabled = false;
        }
      };
    }

    const seekBar = $('#homeSeekBar');
    const handleSeek = (e) => {
      const rect = seekBar.getBoundingClientRect();
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      seekTo(frac);
    };

    seekBar.onmousedown = (e) => { seekDragging = true; seekBar.classList.add('seeking'); handleSeek(e); };
    seekBar.ontouchstart = (e) => { seekDragging = true; seekBar.classList.add('seeking'); handleSeek(e); };
    window.onmousemove = (e) => { if (seekDragging) handleSeek(e); };
    window.ontouchmove = (e) => { if (seekDragging) handleSeek(e); };
    window.onmouseup = () => { seekDragging = false; seekBar.classList.remove('seeking'); };
    window.ontouchend = () => { seekDragging = false; seekBar.classList.remove('seeking'); };
    window.ontouchcancel = () => { seekDragging = false; seekBar.classList.remove('seeking'); };

    updateTimelineUI();

    const loadAndPaintHomeWave = async (force = false, rotate = false) => {
      const listEl = $('#homeWaveList');
      if (!listEl) return;
      if (force) listEl.innerHTML = '<div class="mobile-wave-loading">Обновляем волну...</div>';
      const recs = await fetchMobileWave(force, {
        context: 'wave',
        mode: mobileWaveMode,
        rotateSeeds: rotate,
        maxResults: 8,
        maxSeeds: 3
      });
      if (!document.contains(listEl)) return;
      if (!recs || !recs.length) {
        listEl.innerHTML = '<div class="mobile-wave-loading">Включите или лайкните пару треков, чтобы волна настроилась</div>';
        return;
      }
      listEl.innerHTML = recs.map((t, i) => `
        <div class="mobile-wave-item" data-idx="${i}">
          <img class="mobile-wave-art" src="${safeArtwork(t.artwork)}" alt="" loading="lazy">
          <div class="mobile-wave-meta">
            <div class="mobile-wave-ttl">${esc(t.title)}</div>
            <div class="mobile-wave-arttxt">${esc(t.artist)}${t.duration ? ' · ' + fmtTime(t.duration) : ''}${t._matchReason ? ' · ' + esc(t._matchReason) : ''}</div>
          </div>
          <button class="mobile-wave-act-btn mobile-wave-next" data-idx="${i}" title="Играть следующим">+</button>
          <button class="mobile-wave-act-btn mobile-wave-dislike" data-idx="${i}" title="Не предлагать">&times;</button>
        </div>
      `).join('');

      listEl.onclick = (e) => {
        const nextBtn = e.target.closest('.mobile-wave-next');
        if (nextBtn) {
          e.stopPropagation();
          const idx = parseInt(nextBtn.dataset.idx, 10);
          const t = recs[idx];
          if (!t) return;
          const existing = queue.findIndex((q) => q.id === t.id);
          let insertAt = Math.max(0, currentIndex + 1);
          if (existing >= 0) {
            queue.splice(existing, 1);
            if (existing < currentIndex) currentIndex--;
            if (existing < insertAt) insertAt--;
          }
          queue.splice(insertAt, 0, t);
          bridge.savePlaybackState({ queue, currentIndex });
          showToast(`Следующим: ${t.title}`, 'info');
          return;
        }
        const disBtn = e.target.closest('.mobile-wave-dislike');
        if (disBtn) {
          e.stopPropagation();
          const idx = parseInt(disBtn.dataset.idx, 10);
          const t = recs[idx];
          if (!t) return;
          window.MintPyUtils?.recordTrackFeedback?.(t, 'dislike');
          if (Array.isArray(mobileWaveTracks)) {
            mobileWaveTracks = mobileWaveTracks.filter((x) => x.id !== t.id);
          }
          disBtn.closest('.mobile-wave-item')?.remove();
          showToast('Убрали из волны и учли в подборе', 'info');
          return;
        }
        const row = e.target.closest('.mobile-wave-item');
        if (!row) return;
        const idx = parseInt(row.dataset.idx, 10);
        const picked = recs[idx];
        if (!picked) return;
        playTrack(picked, 0, [picked, ...recs.filter((x) => x.id !== picked.id)], { fromWave: true });
      };
    };

    const waveRefreshBtn = $('#homeWaveRefreshBtn');
    if (waveRefreshBtn) {
      waveRefreshBtn.onclick = () => {
        mobileWaveTracks = null;
        loadAndPaintHomeWave(true, true);
      };
    }
    const wavePlayBtn = $('#homeWavePlayBtn');
    if (wavePlayBtn) {
      wavePlayBtn.onclick = async () => {
        showToast('Запускаем Мою волну...', 'info');
        const recs = await fetchMobileWave(true, {
          context: 'wave',
          mode: mobileWaveMode,
          rotateSeeds: true,
          maxResults: 14,
          maxSeeds: 4
        });
        if (recs && recs.length) {
          playTrack(recs[0], 0, recs, { fromWave: true });
        } else {
          showToast('Сначала выберите или лайкните трек', 'info');
        }
      };
    }
    const waveChips = $('#homeWaveChips');
    if (waveChips) {
      waveChips.onclick = (e) => {
        const btn = e.target.closest('.chip-btn');
        if (!btn || btn.dataset.mode === mobileWaveMode) return;
        mobileWaveMode = btn.dataset.mode;
        try { localStorage.setItem('mintpy-wave-mode', mobileWaveMode); } catch (_) {}
        waveChips.querySelectorAll('.chip-btn').forEach((c) => c.classList.toggle('active', c === btn));
        mobileWaveTracks = null;
        loadAndPaintHomeWave(true, false);
      };
    }
    loadAndPaintHomeWave(false, false);
  }

  function openQueueSheet() {
    const prev = document.getElementById('queueSheetOverlay');
    if (prev) prev.remove();

    const overlay = document.createElement('div');
    overlay.id = 'queueSheetOverlay';
    overlay.className = 'queue-sheet-overlay';

    const closeSheet = () => {
      if (overlay.classList.contains('closing')) return;
      overlay.classList.add('closing');
      setTimeout(() => overlay.remove(), 210);
    };

    overlay.innerHTML = `
      <div class="queue-sheet">
        <div class="queue-sheet-header">
          <div class="queue-sheet-title" id="qCountTitle">Очередь (${queue.length})</div>
          <div class="queue-sheet-actions">
            <button class="chip-btn" id="qShuffleBtn">${icon('shuffle')}</button>
            <button class="chip-btn" id="qClearBtn">Очистить</button>
            <button class="chip-btn" id="qCloseBtn">&times;</button>
          </div>
        </div>
        <div class="queue-list" id="qList"></div>
      </div>
    `;

    const renderList = (animateRows = false) => {
      const titleEl = overlay.querySelector('#qCountTitle');
      const listEl = overlay.querySelector('#qList');
      if (titleEl) titleEl.textContent = `Очередь (${queue.length})`;
      if (!listEl) return;

      listEl.innerHTML = queue.length ? queue.map((t, i) => `
        <div class="queue-item ${i === currentIndex ? 'current' : ''}${animateRows ? ' q-enter' : ''}" data-qidx="${i}"${animateRows ? ` style="--row-i:${Math.min(i, 12)}"` : ''}>
          <img src="${safeArtwork(t.artwork)}" alt="" loading="lazy">
          <div class="queue-item-meta">
            <div class="queue-item-title">${esc(t.title || 'Без названия')}</div>
            <div class="queue-item-artist">${esc(t.artist || '')}</div>
          </div>
          <span class="m-eq-bars ${isPlaying ? '' : 'paused'}" aria-hidden="true"><i></i><i></i><i></i></span>
          <button class="queue-remove-btn" data-qdel="${i}" title="Убрать">&times;</button>
        </div>
      `).join('') : '<div class="empty-state" style="padding:28px 12px;"><p>Очередь пуста</p></div>';
    };

    const closeBtn = overlay.querySelector('#qCloseBtn');
    if (closeBtn) closeBtn.onclick = closeSheet;

    const shufBtn = overlay.querySelector('#qShuffleBtn');
    if (shufBtn) shufBtn.onclick = () => { toggleShuffle(); renderList(false); };

    const clrBtn = overlay.querySelector('#qClearBtn');
    if (clrBtn) clrBtn.onclick = () => {
      if (currentTrack && currentIndex >= 0) {
        queue = [currentTrack];
        currentIndex = 0;
      } else {
        queue = [];
        currentIndex = -1;
      }
      bridge.savePlaybackState({ queue, currentIndex });
      updateGlobalUI();
      renderList(false);
    };

    const listEl = overlay.querySelector('#qList');
    if (listEl) {
      listEl.onclick = (e) => {
        const delBtn = e.target.closest('[data-qdel]');
        if (delBtn) {
          e.stopPropagation();
          const idx = parseInt(delBtn.dataset.qdel, 10);
          if (!Number.isFinite(idx) || idx < 0 || idx >= queue.length) return;
          queue.splice(idx, 1);
          if (queue.length === 0) {
            currentIndex = -1;
          } else if (idx < currentIndex) {
            currentIndex--;
          } else if (idx === currentIndex && currentIndex >= queue.length) {
            currentIndex = queue.length - 1;
          }
          bridge.savePlaybackState({ queue, currentIndex });
          updateGlobalUI();
          renderList(false);
          return;
        }
        const itemEl = e.target.closest('[data-qidx]');
        if (itemEl) {
          const idx = parseInt(itemEl.dataset.qidx, 10);
          if (queue[idx]) {
            playTrack(queue[idx], idx);
            renderList(false);
          }
        }
      };
    }

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeSheet();
    });

    document.body.appendChild(overlay);
    renderList(true);
  }

  // ==================== SEARCH VIEW RENDERER ====================
  let lastSearchQuery = '';
  let lastSearchResults = [];
  let searchSeq = 0;

  function renderSearch(container) {
    container.innerHTML = `
      <div class="search-container view-enter">
        <div class="search-box-row">
          <svg class="search-input-icon"><use href="#ico-search"/></svg>
          <input type="text" class="search-input" id="mobileSearchInput" placeholder="Поиск треков или исполнителей..." value="${esc(lastSearchQuery)}">
          <button class="search-go-btn" id="mobileSearchBtn">Найти</button>
        </div>
        <div class="track-list" id="searchResults">
          ${lastSearchResults.length ? '' : '<div class="empty-state"><h3>Найдите музыку</h3><p>Введите запрос для мгновенного поиска</p></div>'}
        </div>
      </div>
    `;

    const input = $('#mobileSearchInput');
    const btn = $('#mobileSearchBtn');
    const resultsContainer = $('#searchResults');

    if (lastSearchResults.length) {
      renderTrackRows(resultsContainer, lastSearchResults);
    }

    const doSearch = async () => {
      const q = input.value.trim();
      if (!q) return;
      const mySeq = ++searchSeq;
      lastSearchQuery = q;
      resultsContainer.innerHTML = '<div class="empty-state"><p>Поиск треков...</p></div>';

      try {
        const tracks = await bridge.searchTracks(q);
        if (mySeq !== searchSeq) return;
        lastSearchResults = tracks;
        if (!tracks || !tracks.length) {
          resultsContainer.innerHTML = '<div class="empty-state"><h3>Ничего не найдено</h3><p>Попробуйте другой запрос</p></div>';
          return;
        }
        renderTrackRows(resultsContainer, tracks);
      } catch (e) {
        if (mySeq !== searchSeq) return;
        resultsContainer.innerHTML = `<div class="empty-state"><h3>Ошибка поиска</h3><p>${esc(e.message)}</p></div>`;
      }
    };

    btn.onclick = doSearch;
    input.onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  }

  function renderTrackRows(container, tracks) {
    container.innerHTML = tracks.map((t, idx) => {
      const isLocal = t.source === 'local';
      const isOff = !isLocal && Boolean(bridge.isTrackOfflineSync?.(t.id));
      return `
      <div class="track-row ${currentTrack?.id === t.id ? 'active' : ''}" data-idx="${idx}" data-track-id="${esc(t.id)}" style="--row-i:${Math.min(idx, 12)}">
        <img class="track-thumb" loading="lazy" decoding="async" src="${safeArtwork(t.artwork)}" alt="">
        <div class="track-info">
          <span class="track-ttl">${esc(t.title)}</span>
          <span class="track-art">${esc(t.artist)}${isOff ? '<span class="offline-pill">ОФЛАЙН</span>' : ''}</span>
        </div>
        <span class="m-eq-bars ${isPlaying ? '' : 'paused'}" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="track-dur">${fmtTime(t.duration)}</span>
        ${!isLocal ? `<button class="track-action-btn offline-btn ${isOff ? 'offline-saved' : ''}" data-id="${esc(t.id)}" title="Офлайн">${icon(isOff ? 'check' : 'download')}</button>` : ''}
        <button class="track-action-btn fav-btn" data-id="${esc(t.id)}" title="Любимое">
          ${icon('heart-o')}
        </button>
      </div>`;
    }).join('');
    window.mintpyMobileFX?.applyAdaptiveStagger?.(container, { selector: '.track-row' });

    // Update favorite heart icons
    bridge.getFavorites().then(favs => {
      const favSet = new Set(favs.map(f => f.id));
      container.querySelectorAll('.fav-btn').forEach(b => {
        if (favSet.has(b.dataset.id)) {
          b.classList.add('faved');
          b.innerHTML = icon('heart');
        }
      });
    });

    container.onclick = async (e) => {
      const offBtn = e.target.closest('.offline-btn');
      if (offBtn) {
        e.stopPropagation();
        const row = offBtn.closest('.track-row');
        const idx = parseInt(row.dataset.idx, 10);
        const t = tracks[idx];
        if (!t) return;
        if (offBtn.classList.contains('offline-saved')) {
          if (window.confirm('Удалить трек из офлайн-кэша?')) {
            await bridge.removeOfflineTrack(t.id);
            offBtn.classList.remove('offline-saved');
            offBtn.innerHTML = icon('download');
            row.querySelector('.offline-pill')?.remove();
            showToast('Удалено из офлайн-кэша', 'info');
          }
          return;
        }
        offBtn.disabled = true;
        showToast(`⬇ Скачиваем: ${t.title}`, 'info');
        try {
          await bridge.downloadTrackOffline(t);
          offBtn.classList.add('offline-saved');
          offBtn.innerHTML = icon('check');
          const artSpan = row.querySelector('.track-art');
          if (artSpan && !artSpan.querySelector('.offline-pill')) {
            artSpan.insertAdjacentHTML('beforeend', '<span class="offline-pill">ОФЛАЙН</span>');
          }
          showToast('✓ Доступно без интернета', 'success');
        } catch (err) {
          showToast(err.message || 'Не удалось скачать', 'error');
        } finally {
          offBtn.disabled = false;
        }
        return;
      }

      const favBtn = e.target.closest('.fav-btn');
      if (favBtn) {
        e.stopPropagation();
        const row = favBtn.closest('.track-row');
        const idx = parseInt(row.dataset.idx, 10);
        const t = tracks[idx];
        const isFaved = favBtn.classList.contains('faved');
        if (isFaved) {
          await bridge.removeFavorite(t.id);
          favBtn.classList.remove('faved');
          favBtn.innerHTML = icon('heart-o');
        } else {
          await bridge.addFavorite(t);
          favBtn.classList.add('faved');
          favBtn.innerHTML = icon('heart');
          triggerAnim(favBtn, 'fav-pop', 400);
        }
        return;
      }

      const row = e.target.closest('.track-row');
      if (row) {
        const idx = parseInt(row.dataset.idx, 10);
        window.mintpyMobileFX?.setTrackDirection?.(0);
        playTrack(tracks[idx], idx, tracks);
      }
    };
  }

  // ==================== FAVORITES, OFFLINE/DEVICE & HISTORY VIEW ====================
  async function renderFavorites(container, initialTab = 'favorites') {
    let currentTab = initialTab;
    const [favs, history, offlineList, libObj] = await Promise.all([
      bridge.getFavorites(),
      bridge.getHistory(),
      bridge.getOfflineTracks ? bridge.getOfflineTracks() : Promise.resolve([]),
      bridge.getLibrary ? bridge.getLibrary() : Promise.resolve({ tracks: [] })
    ]);
    let localAndOffline = [...(offlineList || []), ...((libObj && libObj.tracks) || [])];

    function renderTab(isInitial = false) {
      const activeTracks = currentTab === 'favorites'
        ? favs
        : (currentTab === 'offline' ? localAndOffline : history);
      const count = activeTracks.length;
      const heading = currentTab === 'favorites'
        ? 'Любимые треки'
        : (currentTab === 'offline' ? 'Офлайн и Память телефона' : 'История прослушивания');

      container.innerHTML = `
        <div class="search-container${isInitial ? ' view-enter' : ''}">
          <div class="sub-nav-segment">
            <button class="sub-nav-btn ${currentTab === 'favorites' ? 'active' : ''}" id="tabFavsBtn">
              ${icon('heart')} <span>Любимое (${favs.length})</span>
            </button>
            <button class="sub-nav-btn ${currentTab === 'offline' ? 'active' : ''}" id="tabOffBtn">
              ${icon('download')} <span>Офлайн (${localAndOffline.length})</span>
            </button>
            <button class="sub-nav-btn ${currentTab === 'history' ? 'active' : ''}" id="tabHistBtn">
              ${icon('history')} <span>История</span>
            </button>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;padding:0 2px;gap:8px;flex-wrap:wrap;">
            <h2 style="font-family:var(--font-serif);font-size:18px;">${heading}</h2>
            ${currentTab === 'history' && history.length ? `
              <button class="search-go-btn" id="clearHistBtn" style="height:32px;padding:0 10px;font-size:12px;background:rgba(239,68,68,0.2);color:#ef4444;border:1px solid rgba(239,68,68,0.4);">
                Очистить
              </button>
            ` : ''}
            ${currentTab === 'offline' ? `
              <div style="display:flex;gap:6px;">
                <button class="search-go-btn" id="scanPhoneMusicBtn" style="height:32px;padding:0 12px;font-size:12px;">
                  Сканировать телефон
                </button>
              </div>
            ` : ''}
          </div>

          ${count ? `
            <input type="search" id="favFilterInput" class="search-input" placeholder="${currentTab === 'favorites' ? 'Поиск в избранном...' : (currentTab === 'offline' ? 'Поиск в офлайн-треках...' : 'Поиск по истории...')}" style="width:100%;height:38px;margin-bottom:10px;font-size:13px;">
          ` : ''}

          <div class="track-list" id="favListResults">
            ${count ? '' : `<div class="empty-state"><h3>Список пуст</h3><p>${currentTab === 'offline' ? 'Нажмите кнопку скачивания у любого трека или «Сканировать телефон», чтобы слушать без интернета' : 'Треки появятся здесь'}</p></div>`}
          </div>
        </div>
      `;

      $('#tabFavsBtn').onclick = () => { currentTab = 'favorites'; renderTab(false); };
      $('#tabOffBtn').onclick = () => { currentTab = 'offline'; renderTab(false); };
      $('#tabHistBtn').onclick = () => { currentTab = 'history'; renderTab(false); };

      const scanBtn = $('#scanPhoneMusicBtn');
      if (scanBtn && bridge.scanDeviceMusic) {
        scanBtn.onclick = async () => {
          scanBtn.disabled = true;
          scanBtn.textContent = 'Сканируем...';
          try {
            const res = await bridge.scanDeviceMusic();
            const freshOff = bridge.getOfflineTracks ? await bridge.getOfflineTracks() : [];
            localAndOffline = [...freshOff, ...(res.tracks || [])];
            showToast(`Найдено треков на устройстве: ${res.count}`, 'success');
            renderTab(false);
          } catch (err) {
            showToast(err.message || 'Ошибка доступа к файлам', 'error');
            scanBtn.disabled = false;
            scanBtn.textContent = 'Сканировать телефон';
          }
        };
      }

      const clearBtn = $('#clearHistBtn');
      if (clearBtn) {
        clearBtn.onclick = async () => {
          if (confirm('Очистить историю прослушивания?')) {
            await bridge.clearHistory();
            history.length = 0;
            renderTab(false);
          }
        };
      }

      const listEl = $('#favListResults');
      if (count) {
        renderTrackRows(listEl, activeTracks);
        const favFilterInp = $('#favFilterInput');
        if (favFilterInp) {
          favFilterInp.oninput = () => {
            const q = favFilterInp.value.toLowerCase().trim();
            const shown = q
              ? activeTracks.filter((t) =>
                  String(t?.title || '').toLowerCase().includes(q) ||
                  String(t?.artist || '').toLowerCase().includes(q) ||
                  String(t?.album || '').toLowerCase().includes(q))
              : activeTracks;
            if (shown.length) {
              renderTrackRows(listEl, shown);
            } else {
              listEl.innerHTML = '<div class="empty-state"><h3>Ничего не найдено</h3><p>Попробуйте другой запрос</p></div>';
            }
          };
        }
      }
    }

    renderTab(true);
  }

  // ==================== HARMONIOUS PLAYLIST BOTTOM SHEETS ====================
  function flyCoverToTarget(sourceEl, targetEl, artSrc) {
    if (!sourceEl || !targetEl) return;
    try {
      const s = sourceEl.getBoundingClientRect();
      const t = targetEl.getBoundingClientRect();
      if (!s.width || !t.width) return;
      const fly = document.createElement('img');
      fly.className = 'pl-fly-thumb';
      fly.src = artSrc || '../assets/mintpy-logo.png';
      fly.style.left = `${s.left}px`;
      fly.style.top = `${s.top}px`;
      fly.style.width = `${s.width}px`;
      fly.style.height = `${s.height}px`;
      document.body.appendChild(fly);
      void fly.offsetWidth;
      const dx = (t.left + t.width * 0.5) - (s.left + s.width * 0.5);
      const dy = (t.top + t.height * 0.5) - (s.top + s.height * 0.5);
      requestAnimationFrame(() => {
        fly.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(0.38) rotate(8deg)`;
        fly.style.opacity = '0.18';
      });
      setTimeout(() => fly.remove(), 460);
    } catch (_) {}
  }

  function createMobileSheet(innerHtml, extraClass = 'pl-sheet') {
    const prev = document.getElementById('plModalOverlay');
    if (prev) prev.remove();
    const overlay = document.createElement('div');
    overlay.id = 'plModalOverlay';
    overlay.className = 'queue-sheet-overlay';
    overlay.innerHTML = `<div class="queue-sheet ${extraClass}">${innerHtml}</div>`;
    const closeSheet = () => {
      if (overlay.classList.contains('closing')) return;
      overlay.classList.add('closing');
      setTimeout(() => overlay.remove(), 210);
    };
    overlay.onclick = (e) => {
      if (e.target === overlay) closeSheet();
    };
    document.body.appendChild(overlay);
    return { overlay, closeSheet };
  }

  function openCreatePlaylistSheet({ title = 'Новый плейлист', placeholder = 'Например: Ночной вайб', submitLabel = 'Создать', onCreate }) {
    const { overlay, closeSheet } = createMobileSheet(`
      <div class="queue-sheet-header">
        <div class="queue-sheet-title">${icon('playlist')} ${esc(title)}</div>
        <button class="chip-btn" id="plSheetCloseBtn">&times;</button>
      </div>
      <div class="pl-sheet-body">
        <input type="text" class="search-input pl-sheet-input" id="plNameField" placeholder="${esc(placeholder)}" maxlength="80" autocomplete="off">
        <div class="pl-sheet-actions">
          <button class="pl-sheet-btn-ghost" id="plCreateCancelBtn">Отмена</button>
          <button class="pl-sheet-btn-primary" id="plCreateSubmitBtn">${esc(submitLabel)}</button>
        </div>
      </div>
    `);
    const inp = overlay.querySelector('#plNameField');
    const subBtn = overlay.querySelector('#plCreateSubmitBtn');
    overlay.querySelector('#plSheetCloseBtn').onclick = closeSheet;
    overlay.querySelector('#plCreateCancelBtn').onclick = closeSheet;

    const submit = async () => {
      const name = String(inp?.value || '').trim();
      if (!name) {
        inp?.focus();
        return;
      }
      if (subBtn) subBtn.disabled = true;
      try {
        await onCreate?.(name);
        closeSheet();
      } catch (err) {
        showToast(err?.message || 'Не удалось создать плейлист', 'error');
        if (subBtn) subBtn.disabled = false;
      }
    };
    subBtn.onclick = submit;
    inp.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
    setTimeout(() => inp?.focus(), 140);
  }

  function openConfirmSheet({ title = 'Подтверждение', message = '', confirmLabel = 'Удалить', danger = true, onConfirm }) {
    const { overlay, closeSheet } = createMobileSheet(`
      <div class="queue-sheet-header">
        <div class="queue-sheet-title">${esc(title)}</div>
        <button class="chip-btn" id="plSheetCloseBtn">&times;</button>
      </div>
      <div class="pl-sheet-body">
        <p class="pl-confirm-text">${esc(message)}</p>
        <div class="pl-sheet-actions">
          <button class="pl-sheet-btn-ghost" id="plConfirmCancelBtn">Отмена</button>
          <button class="pl-sheet-btn-primary${danger ? ' danger' : ''}" id="plConfirmOkBtn">${esc(confirmLabel)}</button>
        </div>
      </div>
    `);
    overlay.querySelector('#plSheetCloseBtn').onclick = closeSheet;
    overlay.querySelector('#plConfirmCancelBtn').onclick = closeSheet;
    const okBtn = overlay.querySelector('#plConfirmOkBtn');
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      try {
        await onConfirm?.();
        closeSheet();
      } catch {
        okBtn.disabled = false;
      }
    };
  }

  async function openPlaylistPickerSheet(track) {
    if (!track) return;
    const pls = await bridge.getPlaylists();
    const trackArt = safeArtwork(track.artwork);
    const renderRowsHtml = (list) => list.map((p) => {
      const count = p.tracks ? p.tracks.length : 0;
      const hasTrack = (p.tracks || []).some((t) => t && t.id === track.id);
      const cover = p.tracks?.[0]?.artwork ? safeArtwork(p.tracks[0].artwork) : '';
      return `
        <div class="pl-pick-row${hasTrack ? ' pl-pick-has' : ''}" data-plid="${esc(p.id)}">
          <div class="pl-pick-thumb-wrap">
            ${cover
              ? `<img class="pl-pick-thumb" src="${cover}" alt="" loading="lazy">`
              : `<span class="pl-pick-ico">${icon('playlist')}</span>`}
          </div>
          <div class="pl-pick-meta">
            <div class="pl-pick-name">${esc(p.name)}</div>
            <div class="pl-pick-count">${count} треков</div>
          </div>
          <span class="pl-pick-badge">${hasTrack ? '✓' : '+'}</span>
        </div>
      `;
    }).join('');

    const { overlay, closeSheet } = createMobileSheet(`
      <div class="queue-sheet-header">
        <div class="queue-sheet-title">${icon('add-to-list')} В плейлист</div>
        <button class="chip-btn" id="plSheetCloseBtn">&times;</button>
      </div>
      <div class="pl-picker-track">
        <img id="plPickerTrackArt" class="pl-picker-track-art" src="${trackArt}" alt="">
        <div class="pl-picker-track-meta">
          <div class="pl-picker-track-ttl">${esc(track.title || 'Без названия')}</div>
          <div class="pl-picker-track-arttxt">${esc(track.artist || '')}</div>
        </div>
      </div>
      <div class="pl-pick-list" id="plPickList">
        ${pls.length ? renderRowsHtml(pls) : '<div class="pl-pick-empty">Пока нет плейлистов — создай первый ниже</div>'}
      </div>
      <div class="pl-picker-footer">
        <button class="pl-sheet-btn-ghost pl-toggle-inline-btn" id="plToggleInlineBtn" style="display:${pls.length ? 'flex' : 'none'};">
          ${icon('plus')} Создать новый плейлист
        </button>
        <div class="pl-inline-create" id="plInlineCreateWrap" style="display:${pls.length ? 'none' : 'flex'};">
          <input type="text" class="search-input pl-sheet-input" id="plInlineInput" placeholder="Название нового плейлиста..." maxlength="80" autocomplete="off">
          <button class="pl-sheet-btn-primary" id="plInlineCreateBtn">Создать</button>
        </div>
      </div>
    `, 'pl-sheet pl-picker-sheet');

    overlay.querySelector('#plSheetCloseBtn').onclick = closeSheet;
    const listEl = overlay.querySelector('#plPickList');
    const toggleBtn = overlay.querySelector('#plToggleInlineBtn');
    const inlineWrap = overlay.querySelector('#plInlineCreateWrap');
    const inlineInput = overlay.querySelector('#plInlineInput');
    const inlineBtn = overlay.querySelector('#plInlineCreateBtn');
    const srcArtEl = overlay.querySelector('#plPickerTrackArt');

    let busy = false;
    listEl.onclick = async (e) => {
      if (busy) return;
      const row = e.target.closest('.pl-pick-row');
      if (!row) return;
      const pl = pls.find((p) => p.id === row.dataset.plid);
      if (!pl) return;
      busy = true;

      flyCoverToTarget(srcArtEl, row.querySelector('.pl-pick-thumb-wrap'), trackArt);
      window.mintpyMobileFX?.animateTrackTransfer?.(srcArtEl, row.querySelector('.pl-pick-thumb-wrap'));
      try {
        await bridge.addToPlaylist(pl.id, track);
        row.classList.add('pl-pick-added');
        const badge = row.querySelector('.pl-pick-badge');
        if (badge) badge.textContent = '✓';
        const cntEl = row.querySelector('.pl-pick-count');
        if (cntEl && !row.classList.contains('pl-pick-has')) {
          cntEl.textContent = `${(pl.tracks ? pl.tracks.length : 0) + 1} треков`;
        }
        showToast(`✓ Добавлено в «${pl.name}»`, 'success');
        setTimeout(closeSheet, 480);
      } catch (err) {
        showToast(err?.message || 'Ошибка добавления', 'error');
        busy = false;
      }
    };

    if (toggleBtn) {
      toggleBtn.onclick = () => {
        toggleBtn.style.display = 'none';
        inlineWrap.style.display = 'flex';
        setTimeout(() => inlineInput?.focus(), 80);
      };
    }

    const createAndAdd = async () => {
      if (busy) return;
      const name = String(inlineInput?.value || '').trim();
      if (!name) {
        inlineInput?.focus();
        return;
      }
      busy = true;
      inlineBtn.disabled = true;
      try {
        const created = await bridge.createPlaylist(name);
        await bridge.addToPlaylist(created.id, track);
        window.mintpyMobileFX?.celebratePlaylistCreate?.(inlineBtn);
        showToast(`✓ Создан «${created.name}» и трек добавлен`, 'success');
        setTimeout(closeSheet, 320);
      } catch (err) {
        showToast(err?.message || 'Не удалось создать', 'error');
        busy = false;
        inlineBtn.disabled = false;
      }
    };
    inlineBtn.onclick = createAndAdd;
    inlineInput.onkeydown = (e) => { if (e.key === 'Enter') createAndAdd(); };
    if (!pls.length) setTimeout(() => inlineInput?.focus(), 140);
  }

  // ==================== PLAYLISTS VIEW RENDERER ====================
  async function renderPlaylists(container) {
    const pls = await bridge.getPlaylists();
    container.innerHTML = `
      <div class="search-container view-enter">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <h2 style="font-family:var(--font-serif);font-size:18px;margin:0;">Плейлисты (${pls.length})</h2>
          <div style="display:flex;gap:6px;">
            <button class="search-go-btn" id="importToggleBtn" style="height:34px;padding:0 10px;font-size:12px;" title="Импорт плейлиста из Яндекс / Spotify / YouTube">
              ${icon('import')} Импорт
            </button>
            <button class="search-go-btn" id="exportAllPlBtn" style="height:34px;padding:0 10px;font-size:12px;" title="Экспорт всех плейлистов">
              ${icon('download')}
            </button>
            <button class="search-go-btn" id="newPlBtn" style="height:34px;padding:0 10px;font-size:13px;">+ Создать</button>
          </div>
        </div>

        <!-- Import Form -->
        <div class="import-card" id="importCard" style="display:none;background:var(--surface-hover);border-radius:var(--radius-sm);padding:12px;margin:10px 0;border:1px solid rgba(255,255,255,0.08);">
          <div style="font-weight:600;font-size:13px;margin-bottom:4px;display:flex;align-items:center;gap:6px;">
            ${icon('link')} Импорт плейлиста или альбома
          </div>
          <div style="font-size:11px;color:var(--muted);margin-bottom:8px;line-height:1.4;">
            Вставьте ссылку из <b>Яндекс Музыки</b>, <b>Spotify</b> или <b>YouTube Music</b>:
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <input type="url" id="importUrlInput" class="search-input" placeholder="https://..." style="flex:1;height:38px;font-size:13px;">
            <button class="search-go-btn" id="doImportBtn" style="height:38px;padding:0 14px;font-size:13px;white-space:nowrap;">Загрузить</button>
          </div>
          <div id="importStatus" style="font-size:12px;margin-top:8px;display:none;line-height:1.4;"></div>
        </div>

        ${currentTrack ? `
        <div style="margin:10px 0 6px;padding:10px 12px;background:var(--surface-hover);border-radius:var(--radius-sm);display:flex;align-items:center;gap:10px;">
          <img src="${safeArtwork(currentTrack.artwork)}" style="width:36px;height:36px;border-radius:6px;object-fit:cover;">
          <div style="flex:1;min-width:0;">
            <div style="font-size:12px;color:var(--muted);margin-bottom:2px;">Добавить текущий трек в:</div>
            <div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(currentTrack.title)}</div>
          </div>
        </div>
        ` : ''}
        <div class="track-list" id="plContainer">
          ${pls.length ? '' : '<div class="empty-state"><h3>Нет плейлистов</h3><p>Создайте свой первый плейлист или импортируйте по ссылке</p></div>'}
        </div>
      </div>
    `;

    // Import Toggle and Submit
    const importToggleBtn = $('#importToggleBtn');
    const importCard = $('#importCard');
    const importUrlInput = $('#importUrlInput');
    const doImportBtn = $('#doImportBtn');
    const importStatus = $('#importStatus');

    if (importToggleBtn && importCard) {
      importToggleBtn.onclick = () => {
        const isHidden = importCard.style.display === 'none';
        importCard.style.display = isHidden ? 'block' : 'none';
        importCard.classList.toggle('open', isHidden);
        if (isHidden && importUrlInput) importUrlInput.focus();
      };
    }

    if (doImportBtn && importUrlInput && importStatus) {
      const handleImport = async () => {
        const url = importUrlInput.value.trim();
        if (!url) {
          importStatus.style.display = 'block';
          importStatus.style.color = '#ff6b6b';
          importStatus.textContent = 'Вставьте ссылку на плейлист или альбом';
          return;
        }

        doImportBtn.disabled = true;
        doImportBtn.textContent = '...';
        importStatus.style.display = 'block';
        importStatus.style.color = 'var(--gold, #ffd166)';
        importStatus.textContent = 'Подключение и загрузка треков...';

        try {
          const res = await bridge.importPlaylistFromUrl(url);
          importStatus.style.color = '#06d6a0';
          importStatus.textContent = `Плейлист "${res.name}" успешно импортирован (${res.trackCount} треков)!`;
          importUrlInput.value = '';
          setTimeout(() => {
            renderPlaylistDetail(container, res);
          }, 800);
        } catch (err) {
          importStatus.style.color = '#ff6b6b';
          importStatus.textContent = err.message || 'Ошибка импорта';
        } finally {
          doImportBtn.disabled = false;
          doImportBtn.textContent = 'Загрузить';
        }
      };

      doImportBtn.onclick = handleImport;
      importUrlInput.onkeydown = (e) => {
        if (e.key === 'Enter') handleImport();
      };
    }

    // Export all playlists
    const exportAllBtn = $('#exportAllPlBtn');
    if (exportAllBtn) {
      exportAllBtn.onclick = () => {
        if (!pls.length) { showToast('Нет плейлистов для экспорта', 'info'); return; }
        const dump = { mintpy_playlists: pls, exported_at: new Date().toISOString() };
        const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `mintpy-playlists-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      };
    }

    $('#newPlBtn').onclick = () => {
      openCreatePlaylistSheet({
        title: 'Новый плейлист',
        placeholder: 'Название плейлиста...',
        submitLabel: 'Создать',
        onCreate: async (name) => {
          await bridge.createPlaylist(name);
          window.mintpyMobileFX?.celebratePlaylistCreate?.($('#newPlBtn'));
          showToast(`✓ Плейлист «${name}» создан`, 'success');
          renderPlaylists(container);
        }
      });
    };

    if (pls.length) {
      const plCont = $('#plContainer');
      plCont.innerHTML = pls.map((p, idx) => `
        <div class="track-row" data-plid="${esc(p.id)}" style="--row-i:${Math.min(idx, 12)}">
          <div style="width:44px;height:44px;border-radius:var(--radius-sm);background:var(--surface-hover);display:flex;align-items:center;justify-content:center;color:var(--accent);">
            ${icon('playlist')}
          </div>
          <div class="track-info">
            <span class="track-ttl">${esc(p.name)}</span>
            <span class="track-art">${p.tracks ? p.tracks.length : 0} треков</span>
          </div>
          ${currentTrack ? `
          <button class="track-action-btn pl-add-btn" data-plid="${esc(p.id)}" title="Добавить текущий трек">
            ${icon('plus')}
          </button>
          ` : ''}
          <button class="track-action-btn pl-export-btn" data-plid="${esc(p.id)}" title="Экспорт плейлиста">
            ${icon('download')}
          </button>
          <button class="track-action-btn pl-del-btn" data-plid="${esc(p.id)}" title="Удалить">
            ${icon('trash')}
          </button>
        </div>
      `).join('');
      window.mintpyMobileFX?.applyAdaptiveStagger?.(plCont, { selector: '.track-row' });

      plCont.onclick = async (e) => {
        // Add current track to playlist
        const addBtn = e.target.closest('.pl-add-btn');
        if (addBtn) {
          e.stopPropagation();
          if (currentTrack) {
            const rowEl = addBtn.closest('.track-row');
            const pl = pls.find((p) => p.id === addBtn.dataset.plid);
            await bridge.addToPlaylist(addBtn.dataset.plid, currentTrack);
            if (rowEl) rowEl.classList.add('pl-pick-added');
            addBtn.innerHTML = icon('check');
            showToast(`✓ Добавлено в «${pl ? pl.name : 'плейлист'}»`, 'success');
            setTimeout(() => renderPlaylists(container), 420);
          }
          return;
        }

        // Export single playlist
        const expBtn = e.target.closest('.pl-export-btn');
        if (expBtn) {
          e.stopPropagation();
          const pl = pls.find(p => p.id === expBtn.dataset.plid);
          if (pl) {
            const dump = { mintpy_playlist: pl, exported_at: new Date().toISOString() };
            const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `mintpy-playlist-${pl.name.replace(/[^a-zA-Zа-яА-Я0-9]/g, '_')}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
          }
          return;
        }

        // Delete playlist
        const delBtn = e.target.closest('.pl-del-btn');
        if (delBtn) {
          e.stopPropagation();
          const pl = pls.find((p) => p.id === delBtn.dataset.plid);
          openConfirmSheet({
            title: 'Удалить плейлист?',
            message: `Плейлист «${pl ? pl.name : 'Без названия'}» будет удалён без возможности восстановления.`,
            confirmLabel: 'Удалить',
            danger: true,
            onConfirm: async () => {
              await bridge.deletePlaylist(delBtn.dataset.plid);
              showToast('Плейлист удалён', 'info');
              renderPlaylists(container);
            }
          });
          return;
        }

        // Open playlist detail
        const row = e.target.closest('.track-row');
        if (row) {
          const pl = pls.find(p => p.id === row.dataset.plid);
          if (pl) {
            renderPlaylistDetail(container, pl);
          }
        }
      };
    }
  }

  // ==================== PLAYLIST DETAIL VIEW ====================
  async function renderPlaylistDetail(container, playlist) {
    window.mintpyMobileFX?.setTabDirection?.('playlist-detail');
    let tracks = playlist.tracks || [];
    const findDupIds = (arr) => {
      const seen = new Set();
      let dups = 0;
      for (const t of arr) {
        if (!t || !t.id) continue;
        const sig = String(t.title || '').toLowerCase().trim() + '|' + String(t.artist || '').toLowerCase().trim();
        if (seen.has(t.id) || (sig.length > 2 && seen.has(sig))) dups++;
        seen.add(t.id);
        if (sig.length > 2) seen.add(sig);
      }
      return dups;
    };
    const dupCount = findDupIds(tracks);
    const hasOnline = tracks.some((t) => t && t.source !== 'local' && t.id);

    container.innerHTML = `
      <div class="search-container view-enter">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;">
          <button class="track-action-btn" id="plBackBtn" title="Назад" style="width:36px;height:36px;">
            ${icon('back')}
          </button>
          <div style="flex:1;min-width:0;">
            <h2 style="font-family:var(--font-serif);font-size:17px;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(playlist.name)}</h2>
            <span style="font-size:12px;color:var(--muted);">${tracks.length} треков</span>
          </div>
          <button class="search-go-btn" id="plPlayAllBtn" style="height:34px;padding:0 12px;font-size:12px;" ${!tracks.length ? 'disabled' : ''}>
            ${icon('play')} Играть
          </button>
          <button class="search-go-btn" id="plExportBtn" style="height:34px;padding:0 10px;font-size:12px;" title="Экспорт">
            ${icon('download')}
          </button>
        </div>
        ${tracks.length ? `
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            ${hasOnline ? `<button class="chip-btn" id="plCacheAllBtn">⬇ Офлайн всё</button>` : ''}
            ${dupCount > 0 ? `<button class="chip-btn" id="plDedupeBtn">Убрать дубли (${dupCount})</button>` : ''}
          </div>
        ` : ''}
        ${tracks.length ? `
          <input type="search" id="plFilterInput" class="search-input" placeholder="Поиск внутри плейлиста..." style="width:100%;height:38px;margin-bottom:10px;font-size:13px;">
        ` : ''}
        <div class="track-list" id="plDetailTracks">
          ${tracks.length ? '' : '<div class="empty-state"><h3>Плейлист пуст</h3><p>Добавьте треки через поиск или с главного экрана</p></div>'}
        </div>
      </div>
    `;

    $('#plBackBtn').onclick = () => {
      window.mintpyMobileFX?.setTabDirection?.('playlists');
      renderPlaylists(container);
    };

    $('#plPlayAllBtn').onclick = () => {
      if (tracks.length) {
        playTrack(tracks[0], 0, tracks);
      }
    };

    $('#plExportBtn').onclick = () => {
      const dump = { mintpy_playlist: playlist, exported_at: new Date().toISOString() };
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `mintpy-playlist-${playlist.name.replace(/[^a-zA-Zа-яА-Я0-9]/g, '_')}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };

    const cacheAllBtn = $('#plCacheAllBtn');
    if (cacheAllBtn && bridge.downloadTrackOffline) {
      cacheAllBtn.onclick = async () => {
        const pending = tracks.filter((t) => t && t.source !== 'local' && t.id && !bridge.isTrackOfflineSync?.(t.id));
        if (!pending.length) {
          showToast('Все треки плейлиста уже доступны офлайн', 'info');
          return;
        }
        cacheAllBtn.disabled = true;
        let okCount = 0;
        for (const t of pending) {
          cacheAllBtn.textContent = `Кэш: ${okCount}/${pending.length}...`;
          try {
            await bridge.downloadTrackOffline(t);
            okCount++;
          } catch (_) {}
        }
        cacheAllBtn.disabled = false;
        cacheAllBtn.textContent = '⬇ Офлайн всё';
        showToast(`Сохранено офлайн: ${okCount}`, 'success');
      };
    }

    const dedupeBtn = $('#plDedupeBtn');
    if (dedupeBtn) {
      dedupeBtn.onclick = async () => {
        const seen = new Set();
        let removed = 0;
        for (const t of [...tracks]) {
          if (!t || !t.id) continue;
          const sig = String(t.title || '').toLowerCase().trim() + '|' + String(t.artist || '').toLowerCase().trim();
          if (seen.has(t.id) || (sig.length > 2 && seen.has(sig))) {
            removed++;
            await bridge.removeFromPlaylist(playlist.id, t.id);
            continue;
          }
          seen.add(t.id);
          if (sig.length > 2) seen.add(sig);
        }
        if (removed > 0) {
          const allPls = await bridge.getPlaylists();
          const refreshed = allPls.find((p) => p.id === playlist.id);
          showToast(`Удалено дубликатов: ${removed}`, 'success');
          renderPlaylistDetail(container, refreshed || playlist);
        }
      };
    }

    if (tracks.length) {
      const listEl = $('#plDetailTracks');
      let shownTracks = tracks;
      const paintRows = (items) => {
        shownTracks = items;
        if (!items.length) {
          listEl.innerHTML = '<div class="empty-state"><p>Ничего не найдено по фильтру</p></div>';
          return;
        }
        listEl.innerHTML = items.map((t, i) => `
          <div class="track-row ${currentTrack?.id === t.id ? 'active' : ''}" data-idx="${i}" data-track-id="${esc(t.id)}" style="--row-i:${Math.min(i, 12)}">
            <img class="track-thumb" loading="lazy" decoding="async" src="${safeArtwork(t.artwork)}" alt="">
            <div class="track-info">
              <span class="track-ttl">${esc(t.title)}</span>
              <span class="track-art">${esc(t.artist)}${t.duration ? ' · ' + fmtTime(t.duration) : ''}</span>
            </div>
            <span class="m-eq-bars ${isPlaying ? '' : 'paused'}" aria-hidden="true"><i></i><i></i><i></i></span>
            <button class="track-action-btn pl-remove-btn" data-idx="${i}" title="Удалить из плейлиста">
              ${icon('trash')}
            </button>
          </div>
        `).join('');
        window.mintpyMobileFX?.applyAdaptiveStagger?.(listEl, { selector: '.track-row' });
      };

      paintRows(tracks);

      const filterInp = $('#plFilterInput');
      if (filterInp) {
        filterInp.oninput = () => {
          const q = filterInp.value.toLowerCase().trim();
          paintRows(q ? tracks.filter((t) => String(t.title || '').toLowerCase().includes(q) || String(t.artist || '').toLowerCase().includes(q) || String(t.album || '').toLowerCase().includes(q)) : tracks);
        };
      }

      listEl.onclick = async (e) => {
        const rmBtn = e.target.closest('.pl-remove-btn');
        if (rmBtn) {
          e.stopPropagation();
          const idx = parseInt(rmBtn.dataset.idx, 10);
          const track = shownTracks[idx];
          const rowEl = rmBtn.closest('.track-row');
          if (track) {
            await bridge.removeFromPlaylist(playlist.id, track.id);
            tracks = tracks.filter((x) => x.id !== track.id);
            playlist.tracks = tracks;
            const finishRm = () => {
              const q = String($('#plFilterInput')?.value || '').toLowerCase().trim();
              paintRows(q ? tracks.filter((t) => String(t.title || '').toLowerCase().includes(q) || String(t.artist || '').toLowerCase().includes(q) || String(t.album || '').toLowerCase().includes(q)) : tracks);
              if (!tracks.length) {
                listEl.innerHTML = '<div class="empty-state"><h3>Плейлист пуст</h3><p>Добавьте треки через поиск или с главного экрана</p></div>';
                const pb = $('#plPlayAllBtn');
                if (pb) pb.disabled = true;
              }
            };
            if (window.mintpyMobileFX?.animateRowDelete && rowEl) {
              window.mintpyMobileFX.animateRowDelete(rowEl, finishRm);
            } else {
              finishRm();
            }
          }
          return;
        }

        const row = e.target.closest('.track-row');
        if (row) {
          const idx = parseInt(row.dataset.idx, 10);
          window.mintpyMobileFX?.setTrackDirection?.(0);
          playTrack(shownTracks[idx], idx, shownTracks);
        }
      };
    }
  }

  // ==================== SETTINGS VIEW (CLEAN MOBILE) ====================
  function renderSettings(container, animate = true) {
    const styles = THEME_LIST;
    const eq = settings.eqBands || { low: 0, mid: 0, high: 0 };
    const isPresetMatch = (p) =>
      Number(eq.low || 0) === p.bands.low &&
      Number(eq.mid || 0) === p.bands.mid &&
      Number(eq.high || 0) === p.bands.high;
    const curSpeed = Number(settings.playbackSpeed) || 1.0;

    container.innerHTML = `
      <div class="settings-container${animate ? ' view-enter' : ' no-enter'}">
        <!-- 1. Style Theme -->
        <div class="settings-group">
          <div class="group-title">Тема оформления</div>
          <div class="style-grid">
            ${styles.map(s => `
              <div class="style-card ${settings.style === s.id ? 'active' : ''}" data-style="${s.id}">
                <span>${s.name}</span>
                ${settings.style === s.id ? icon('check') : ''}
              </div>
            `).join('')}
          </div>
        </div>

        <!-- 2. Appearance -->
        <div class="settings-group">
          <div class="group-title">Цветовая схема</div>
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Режим</span>
              <span class="setting-desc">Тёмное или светлое оформление</span>
            </div>
            <div class="segmented-control">
              <button class="segment-btn ${settings.appearance === 'dark' ? 'active' : ''}" data-app="dark">Тёмная</button>
              <button class="segment-btn ${settings.appearance === 'light' ? 'active' : ''}" data-app="light">Светлая</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Динамический фон обложки</span>
              <span class="setting-desc">Размытый цветной фон из обложки трека</span>
            </div>
            <input type="checkbox" id="setDynamicArtBg" ${settings.dynamicArtBg ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--accent);">
          </div>
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Живые обои</span>
              <span class="setting-desc">Процедурные эффекты света и погоды без тряски</span>
            </div>
            <input type="checkbox" id="setLiveWallpaper" ${settings.liveWallpaperEnabled !== false ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--accent);">
          </div>
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Прозрачность интерфейса</span>
              <span class="setting-desc" id="mUiOpacityVal">${Math.round((settings.uiOpacity ?? 1) * 100)}%</span>
            </div>
            <input type="range" id="setMobUiOpacity" min="0.15" max="1" step="0.05" value="${settings.uiOpacity ?? 1}" style="width:120px;accent-color:var(--accent);">
          </div>
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Прозрачность винила</span>
              <span class="setting-desc" id="mVinylOpacityVal">${Math.round((settings.vinylOpacity ?? 1) * 100)}%</span>
            </div>
            <input type="range" id="setMobVinylOpacity" min="0" max="1" step="0.05" value="${settings.vinylOpacity ?? 1}" style="width:120px;accent-color:var(--accent);">
          </div>
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Выделение интерфейса</span>
              <span class="setting-desc">Читаемость кнопок поверх обоев</span>
            </div>
            <select id="setMobContrast" style="background:var(--surface-solid);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:6px 10px;font-size:12px;">
              <option value="off" ${(settings.uiButtonHighlight || 'off') === 'off' ? 'selected' : ''}>Стандартное</option>
              <option value="soft" ${settings.uiButtonHighlight === 'soft' ? 'selected' : ''}>Подсветка текста</option>
              <option value="strong" ${settings.uiButtonHighlight === 'strong' ? 'selected' : ''}>Матовая дымка</option>
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Шрифт</span>
            </div>
            <select id="setMobFont" style="background:var(--surface-solid);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:6px 10px;font-size:12px;">
              <option value="default" ${(settings.uiFontFamily || 'default') === 'default' ? 'selected' : ''}>По умолчанию</option>
              <option value="inter" ${settings.uiFontFamily === 'inter' ? 'selected' : ''}>Inter</option>
              <option value="montserrat" ${settings.uiFontFamily === 'montserrat' ? 'selected' : ''}>Montserrat</option>
              <option value="rubik" ${settings.uiFontFamily === 'rubik' ? 'selected' : ''}>Rubik</option>
              <option value="mono" ${settings.uiFontFamily === 'mono' ? 'selected' : ''}>JetBrains Mono</option>
              <option value="serif" ${settings.uiFontFamily === 'serif' ? 'selected' : ''}>Playfair Display</option>
              <option value="system" ${settings.uiFontFamily === 'system' ? 'selected' : ''}>Системный</option>
            </select>
          </div>
          <div class="setting-row" style="flex-direction:column;align-items:flex-start;gap:8px;">
            <span class="setting-title">Цвет основного текста</span>
            <div class="m-color-bar">
              ${['#ffffff', '#fff4e0', '#dff6ff', '#8ef6ff', '#14171c'].map((hex) =>
                `<button type="button" class="m-color-swatch font-sw ${(settings.uiFontColor || '').toLowerCase() === hex ? 'active' : ''}" data-color="${hex}" style="background:${hex};"></button>`
              ).join('')}
              <input type="color" id="setMobFontColor" value="${/^#[0-9a-fA-F]{6}$/.test(settings.uiFontColor || '') ? settings.uiFontColor : '#ffffff'}" style="width:28px;height:28px;border:none;background:none;padding:0;">
              <button type="button" class="chip-btn" id="resetMobFontColor" style="padding:4px 10px;">Авто</button>
            </div>
          </div>
          <div class="setting-row" style="flex-direction:column;align-items:flex-start;gap:8px;">
            <span class="setting-title">Цвет текста меню и навигации</span>
            <div class="m-color-bar">
              ${['#ffffff', '#fff4e0', '#dff6ff', '#8ef6ff', '#ffb4c2', '#14171c'].map((hex) =>
                `<button type="button" class="m-color-swatch nav-sw ${(settings.uiNavColor || '').toLowerCase() === hex ? 'active' : ''}" data-color="${hex}" style="background:${hex};"></button>`
              ).join('')}
              <input type="color" id="setMobNavColor" value="${/^#[0-9a-fA-F]{6}$/.test(settings.uiNavColor || '') ? settings.uiNavColor : '#ffffff'}" style="width:28px;height:28px;border:none;background:none;padding:0;">
              <button type="button" class="chip-btn" id="resetMobNavColor" style="padding:4px 10px;">Авто</button>
            </div>
          </div>
        </div>

        <!-- 2a. Saved Wallpapers Gallery -->
        <div class="settings-group">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div class="group-title" style="margin:0;">Мои обои</div>
            <button class="action-btn" id="addMobileWpBtn" style="flex:0 0 auto;padding:6px 12px;font-size:12px;">+ Добавить</button>
          </div>
          <div class="setting-desc">Загруженные видео (.mp4, .webm) и фото. Широкие видео в режиме «Авто» показываются целиком с мягкой подсветкой краёв, без обрезки.</div>
          <div style="margin-top:8px;">
            <div class="setting-desc" style="margin-bottom:6px;">Масштаб обоев</div>
            <div class="segmented-control" id="mobWpFitRow">
              <button type="button" class="segment-btn ${(settings.wallpaperFit || 'smart') === 'smart' ? 'active' : ''}" data-wpfit="smart">Авто</button>
              <button type="button" class="segment-btn ${settings.wallpaperFit === 'cover' ? 'active' : ''}" data-wpfit="cover">Заполнить</button>
              <button type="button" class="segment-btn ${settings.wallpaperFit === 'contain' ? 'active' : ''}" data-wpfit="contain">Целиком</button>
            </div>
          </div>
          ${settings.wallpaperFit === 'cover' ? `
            <div class="setting-row" style="margin-top:8px;">
              <div class="setting-label">
                <span class="setting-title">Смещение кадра (влево/вправо)</span>
                <span class="setting-desc" id="mWpPosVal">${settings.wallpaperPosX ?? 50}%</span>
              </div>
              <input type="range" id="setMobWpPosX" min="0" max="100" step="2" value="${settings.wallpaperPosX ?? 50}" style="width:120px;accent-color:var(--accent);">
            </div>
          ` : ''}
          <div class="m-wp-grid" id="mobileWpGrid">
            <div class="m-wp-card ${!settings.activeWallpaperId ? 'active' : ''}" data-wpid="">
              <div class="m-wp-thumb">
                <img src="${['zen','lofi','synthwave','ocean','forest','aurora'].includes(settings.style) ? `../assets/themes/mobile/${settings.style}-${settings.appearance === 'light' ? 'light' : 'dark'}-mobile.jpg` : '../assets/mintpy-logo.png'}" alt="">
                <span class="m-wp-badge">${!settings.activeWallpaperId ? 'АКТИВНО' : 'ТЕМА'}</span>
              </div>
              <div class="m-wp-name">Фон темы</div>
            </div>
            ${(settings.savedWallpapers || []).map((w) => {
              const isAct = settings.activeWallpaperId === w.id;
              const thumb = w.thumb && w.thumb.startsWith('data:image/') ? w.thumb : '../assets/mintpy-logo.png';
              const badge = isAct ? 'АКТИВНО' : (w.kind === 'image' ? 'ФОТО' : 'ВИДЕО');
              return `
                <div class="m-wp-card ${isAct ? 'active' : ''}" data-wpid="${esc(w.id)}">
                  <div class="m-wp-thumb">
                    <img src="${thumb}" alt="">
                    <span class="m-wp-badge">${badge}</span>
                    <button class="m-wp-del" data-delwp="${esc(w.id)}">&times;</button>
                  </div>
                  <div class="m-wp-name">${esc(w.name)}</div>
                </div>`;
            }).join('')}
          </div>
        </div>

        <!-- 2b. Quick Tools (moved from removed top bar) -->
        <div class="settings-group">
          <div class="group-title">Инструменты</div>
          <div class="backup-actions" style="flex-wrap:wrap;">
            <button class="action-btn" id="setHistoryBtn">${icon('history')} <span>История</span></button>
            <button class="action-btn" id="setSleepBtn">${icon('timer')} <span>Таймер сна</span></button>
          </div>
        </div>

        <!-- 3. Audio & Equalizer -->
        <div class="settings-group">
          <div class="group-title">Звук и Эквалайзер</div>
          
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Нормализация громкости</span>
              <span class="setting-desc">Выравнивание громкости треков</span>
            </div>
            <input type="checkbox" id="setNorm" ${settings.volumeNormalize ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--accent);">
          </div>

          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Кроссфейд</span>
              <span class="setting-desc" id="crossfadeVal">${settings.crossfadeSeconds || 0} сек</span>
            </div>
            <input type="range" id="setCrossfade" min="0" max="10" step="1" value="${settings.crossfadeSeconds || 0}" style="width:120px;accent-color:var(--accent);">
          </div>

          <div>
            <div class="setting-desc" style="margin-bottom:4px;">Скорость воспроизведения</div>
            <div class="chip-row" id="speedPresetRow">
              ${SPEED_OPTIONS.map(s => `
                <button class="chip-btn ${Math.abs(curSpeed - s) < 0.01 ? 'active' : ''}" data-speed="${s}">${s}x</button>
              `).join('')}
            </div>
          </div>

          <div>
            <div class="setting-desc" style="margin-bottom:4px;">Пресеты эквалайзера</div>
            <div class="chip-row" id="eqPresetRow">
              ${EQ_PRESETS.map(p => `
                <button class="chip-btn ${isPresetMatch(p) ? 'active' : ''}" data-eqpreset="${p.id}">${p.label}</button>
              `).join('')}
            </div>
          </div>

          <div class="eq-sliders" style="margin-top:6px;">
            <div class="eq-row">
              <span class="eq-name">Бас</span>
              <input type="range" class="eq-slider" id="eqLow" min="-12" max="12" step="1" value="${eq.low || 0}">
              <span class="eq-val" id="eqLowVal">${(eq.low || 0) > 0 ? '+' : ''}${eq.low || 0}dB</span>
            </div>
            <div class="eq-row">
              <span class="eq-name">Средние</span>
              <input type="range" class="eq-slider" id="eqMid" min="-12" max="12" step="1" value="${eq.mid || 0}">
              <span class="eq-val" id="eqMidVal">${(eq.mid || 0) > 0 ? '+' : ''}${eq.mid || 0}dB</span>
            </div>
            <div class="eq-row">
              <span class="eq-name">Высокие</span>
              <input type="range" class="eq-slider" id="eqHigh" min="-12" max="12" step="1" value="${eq.high || 0}">
              <span class="eq-val" id="eqHighVal">${(eq.high || 0) > 0 ? '+' : ''}${eq.high || 0}dB</span>
            </div>
          </div>
        </div>

        <!-- 4. Transfer Music / Import Playlist -->
        <div class="settings-group">
          <div class="group-title">Перенос музыки / Импорт плейлиста</div>
          <div class="setting-desc" style="margin-bottom:8px;">
            Вставьте ссылку на открытый плейлист или альбом из <b>Яндекс Музыки</b>, <b>Spotify</b> или <b>YouTube Music</b>.
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <input type="url" id="settingsImportInput" class="search-input" placeholder="https://..." style="flex:1;height:38px;font-size:13px;">
            <button class="action-btn" id="settingsImportBtn" style="height:38px;padding:0 14px;font-size:13px;white-space:nowrap;">Импорт</button>
          </div>
          <div id="settingsImportStatus" style="font-size:12px;margin-top:8px;display:none;line-height:1.4;"></div>
        </div>

        <!-- 5. Backup & Restore -->
        <div class="settings-group">
          <div class="group-title">Резервная копия</div>
          <div class="setting-desc">Экспорт избранного, плейлистов и настроек в JSON файл.</div>
          <div class="backup-actions">
            <button class="action-btn" id="exportBackupBtn">Экспорт JSON</button>
            <button class="action-btn" id="importBackupBtn">Импорт JSON</button>
          </div>
        </div>

        <!-- 6. App Info & Updates -->
        <div class="settings-group">
          <div class="group-title">О MintPy Mobile и обновления</div>
          <div class="setting-desc" style="line-height:1.6;">
            <strong>MintPy Mobile v${window.MINTPY_VERSION || '6.2.3'}</strong><br>
            Автор: <strong>Иван Dasert</strong><br>
            Портативный дзэн-плеер с живыми обоями и офлайн-кэшем.
          </div>
          <div class="setting-row">
            <div class="setting-label">
              <span class="setting-title">Уведомлять о новых версиях</span>
            </div>
            <input type="checkbox" id="setMobAutoUpdates" ${settings.autoCheckUpdates !== false ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--accent);">
          </div>
          <div class="backup-actions" style="margin-top:6px;">
            <button class="action-btn" id="mobCheckUpdateBtn">Проверить обновления</button>
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll('.settings-group').forEach((g, idx) => {
      g.style.setProperty('--row-i', String(Math.min(idx, 7)));
    });
    if (animate) window.mintpyMobileFX?.applyAdaptiveStagger?.(container, { selector: '.settings-group' });

    // Bind Settings
    $$('.style-card').forEach(card => {
      card.onclick = () => {
        applyStyle(card.dataset.style);
        renderSettings(container, false);
      };
    });

    $$('.segment-btn[data-app]').forEach(btn => {
      btn.onclick = () => {
        applyAppearance(btn.dataset.app);
        renderSettings(container, false);
      };
    });

    const dynBgEl = $('#setDynamicArtBg');
    if (dynBgEl) {
      dynBgEl.onchange = (e) => {
        settings.dynamicArtBg = e.target.checked;
        updateDynamicArtBg();
        bridge.saveSettings(settings);
      };
    }

    const liveWpEl = $('#setLiveWallpaper');
    if (liveWpEl) {
      liveWpEl.onchange = (e) => {
        settings.liveWallpaperEnabled = e.target.checked;
        syncMobileWallpaperVideo();
        bridge.saveSettings(settings);
      };
    }

    const mobUiOp = $('#setMobUiOpacity');
    if (mobUiOp) {
      mobUiOp.oninput = (e) => {
        const v = Math.min(1, Math.max(0.15, Number(e.target.value) || 1));
        settings.uiOpacity = v;
        const lbl = $('#mUiOpacityVal');
        if (lbl) lbl.textContent = `${Math.round(v * 100)}%`;
        applyMobileCustomUi();
        bridge.saveSettings(settings);
      };
    }

    const mobVinylOp = $('#setMobVinylOpacity');
    if (mobVinylOp) {
      mobVinylOp.oninput = (e) => {
        const v = Math.min(1, Math.max(0, Number(e.target.value) || 0));
        settings.vinylOpacity = v;
        const lbl = $('#mVinylOpacityVal');
        if (lbl) lbl.textContent = `${Math.round(v * 100)}%`;
        applyMobileCustomUi();
        bridge.saveSettings(settings);
      };
    }

    const mobContrast = $('#setMobContrast');
    if (mobContrast) {
      mobContrast.onchange = (e) => {
        settings.uiButtonHighlight = e.target.value;
        applyMobileCustomUi();
        bridge.saveSettings(settings);
      };
    }

    const mobFont = $('#setMobFont');
    if (mobFont) {
      mobFont.onchange = (e) => {
        settings.uiFontFamily = e.target.value;
        applyMobileCustomUi();
        bridge.saveSettings(settings);
      };
    }

    const bindColorRow = (swSelector, inpSelector, resetSelector, key) => {
      const inp = $(inpSelector);
      const syncSw = (val) => {
        const low = String(val || '').toLowerCase();
        container.querySelectorAll(swSelector).forEach((b) => {
          b.classList.toggle('active', b.dataset.color.toLowerCase() === low);
        });
      };
      if (inp) {
        inp.oninput = (e) => {
          settings[key] = e.target.value;
          syncSw(e.target.value);
          applyMobileCustomUi();
          bridge.saveSettings(settings);
        };
      }
      container.querySelectorAll(swSelector).forEach((sw) => {
        sw.onclick = () => {
          settings[key] = sw.dataset.color || '';
          if (inp && settings[key]) inp.value = settings[key];
          syncSw(settings[key]);
          applyMobileCustomUi();
          bridge.saveSettings(settings);
        };
      });
      const rst = $(resetSelector);
      if (rst) {
        rst.onclick = () => {
          settings[key] = '';
          syncSw('');
          applyMobileCustomUi();
          bridge.saveSettings(settings);
        };
      }
    };
    bindColorRow('.font-sw', '#setMobFontColor', '#resetMobFontColor', 'uiFontColor');
    bindColorRow('.nav-sw', '#setMobNavColor', '#resetMobNavColor', 'uiNavColor');

    container.querySelectorAll('#mobWpFitRow .segment-btn').forEach((btn) => {
      btn.onclick = () => {
        settings.wallpaperFit = btn.dataset.wpfit || 'smart';
        applyMobileCustomUi();
        bridge.saveSettings(settings);
        renderSettings(container, false);
      };
    });

    const wpPosInp = $('#setMobWpPosX');
    if (wpPosInp) {
      wpPosInp.oninput = (e) => {
        settings.wallpaperPosX = Number(e.target.value) || 50;
        const lbl = $('#mWpPosVal');
        if (lbl) lbl.textContent = `${settings.wallpaperPosX}%`;
        applyMobileCustomUi();
        bridge.saveSettings(settings);
      };
    }

    const autoUpdEl = $('#setMobAutoUpdates');
    if (autoUpdEl) {
      autoUpdEl.onchange = (e) => {
        settings.autoCheckUpdates = e.target.checked;
        bridge.saveSettings(settings);
      };
    }

    const checkUpdBtn = $('#mobCheckUpdateBtn');
    if (checkUpdBtn) {
      checkUpdBtn.onclick = async () => {
        checkUpdBtn.disabled = true;
        checkUpdBtn.textContent = 'Проверяем...';
        try {
          await checkMobileAppUpdate(true);
        } finally {
          checkUpdBtn.disabled = false;
          checkUpdBtn.textContent = 'Проверить обновления';
        }
      };
    }

    hydrateMobileWallpaperThumbs();

    const addMobileWpBtn = $('#addMobileWpBtn');
    if (addMobileWpBtn) {
      addMobileWpBtn.onclick = async () => {
        const picker = bridge.pickWallpaperMedia || bridge.pickWallpaperVideo;
        if (!picker) return;
        const res = await picker();
        if (!res || res.canceled) return;
        if (res.error) {
          showToast(res.error, 'error');
          return;
        }
        ensureMobileWallpapersMigrated();
        let thumb = '';
        if (res.url && window.mintpyWallpaperVideo?.generateThumbnail) {
          try {
            thumb = await window.mintpyWallpaperVideo.generateThumbnail(res.url, res.kind || 'video');
          } catch (_) {}
        }
        const entry = {
          id: res.id || ('wp_' + Date.now().toString(36)),
          name: res.name || 'wallpaper',
          kind: res.kind || 'video',
          thumb: thumb || ''
        };
        settings.savedWallpapers.unshift(entry);
        if (settings.savedWallpapers.length > 30) settings.savedWallpapers = settings.savedWallpapers.slice(0, 30);
        settings.activeWallpaperId = entry.id;
        settings.customVideoName = entry.name;
        settings.liveWallpaperEnabled = true;
        settings.dynamicArtBg = false;
        updateDynamicArtBg();
        bridge.saveSettings(settings);
        await syncMobileWallpaperVideo();
        setTimeout(() => {
          const info = window.mintpyWallpaperVideo?.getMediaInfo?.();
          if (info && info.isLandscape && (settings.wallpaperFit || 'smart') === 'smart') {
            showToast('Широкое видео: включён умный показ целиком без обрезки', 'info');
          } else {
            showToast(`Обои сохранены: ${entry.name}`, 'success');
          }
        }, 450);
        renderSettings(container, false);
      };
    }

    const mobileWpGrid = $('#mobileWpGrid');
    if (mobileWpGrid) {
      mobileWpGrid.onclick = async (e) => {
        const delBtn = e.target.closest('[data-delwp]');
        if (delBtn) {
          e.stopPropagation();
          const delId = delBtn.dataset.delwp;
          settings.savedWallpapers = (settings.savedWallpapers || []).filter((w) => w && w.id !== delId);
          if (bridge.removeSavedWallpaperBlob) await bridge.removeSavedWallpaperBlob(delId);
          if (settings.activeWallpaperId === delId) {
            settings.activeWallpaperId = '';
            settings.customVideoName = '';
          }
          bridge.saveSettings(settings);
          await syncMobileWallpaperVideo();
          renderSettings(container, false);
          return;
        }
        const card = e.target.closest('.m-wp-card');
        if (!card) return;
        const wpid = card.dataset.wpid || '';
        settings.activeWallpaperId = wpid;
        if (!wpid) {
          settings.customVideoName = '';
          showToast('Включён фон темы', 'info');
        } else {
          const found = (settings.savedWallpapers || []).find((w) => w && w.id === wpid);
          if (found) {
            settings.customVideoName = found.name;
            settings.liveWallpaperEnabled = true;
            settings.dynamicArtBg = false;
            updateDynamicArtBg();
          }
        }
        bridge.saveSettings(settings);
        await syncMobileWallpaperVideo();
        renderSettings(container, false);
      };
    }

    const setHistBtn = $('#setHistoryBtn');
    if (setHistBtn) setHistBtn.onclick = () => navigate('history');

    const setSleepBtn = $('#setSleepBtn');
    if (setSleepBtn) setSleepBtn.onclick = () => window.mintpySleepTimer && window.mintpySleepTimer.toggle();

    $('#setNorm').onchange = (e) => {
      settings.volumeNormalize = e.target.checked;
      bridge.saveSettings(settings);
    };

    $('#setCrossfade').oninput = (e) => {
      const v = Number(e.target.value);
      settings.crossfadeSeconds = v;
      $('#crossfadeVal').textContent = `${v} сек`;
      bridge.saveSettings(settings);
    };

    $$('[data-speed]').forEach(btn => {
      btn.onclick = () => {
        const s = Number(btn.dataset.speed) || 1.0;
        settings.playbackSpeed = s;
        syncPlaybackSpeed();
        bridge.saveSettings(settings);
        $$('[data-speed]').forEach(b => b.classList.toggle('active', b === btn));
      };
    });

    const refreshEqPresetHighlight = () => {
      const cur = settings.eqBands || {};
      $$('[data-eqpreset]').forEach(btn => {
        const p = EQ_PRESETS.find(x => x.id === btn.dataset.eqpreset);
        const match = !!(p && Number(cur.low || 0) === p.bands.low && Number(cur.mid || 0) === p.bands.mid && Number(cur.high || 0) === p.bands.high);
        btn.classList.toggle('active', match);
      });
    };

    $$('[data-eqpreset]').forEach(btn => {
      btn.onclick = () => {
        const p = EQ_PRESETS.find(x => x.id === btn.dataset.eqpreset);
        if (!p) return;
        settings.eqBands = { ...p.bands };
        const map = [['#eqLow', '#eqLowVal', p.bands.low], ['#eqMid', '#eqMidVal', p.bands.mid], ['#eqHigh', '#eqHighVal', p.bands.high]];
        map.forEach(([sliderSel, valSel, v]) => {
          const sl = $(sliderSel);
          const vl = $(valSel);
          if (sl) sl.value = v;
          if (vl) vl.textContent = `${v > 0 ? '+' : ''}${v}dB`;
        });
        refreshEqPresetHighlight();
        syncNativeEq();
        bridge.saveSettings(settings);
      };
    });

    const bindEq = (id, band, valId) => {
      const el = $(id);
      if (el) {
        el.oninput = (e) => {
          const v = Number(e.target.value);
          if (!settings.eqBands) settings.eqBands = {};
          settings.eqBands[band] = v;
          $(valId).textContent = `${v > 0 ? '+' : ''}${v}dB`;
          refreshEqPresetHighlight();
          syncNativeEq();
          bridge.saveSettings(settings);
        };
      }
    };
    bindEq('#eqLow', 'low', '#eqLowVal');
    bindEq('#eqMid', 'mid', '#eqMidVal');
    bindEq('#eqHigh', 'high', '#eqHighVal');

    const setImportBtn = $('#settingsImportBtn');
    const setImportInput = $('#settingsImportInput');
    const setImportStatus = $('#settingsImportStatus');
    if (setImportBtn && setImportInput && setImportStatus) {
      const handleSettingsImport = async () => {
        const url = setImportInput.value.trim();
        if (!url) return;
        setImportBtn.disabled = true;
        setImportBtn.textContent = '...';
        setImportStatus.style.display = 'block';
        setImportStatus.style.color = 'var(--gold, #ffd166)';
        setImportStatus.textContent = 'Загрузка треков из сервиса...';
        try {
          const res = await bridge.importPlaylistFromUrl(url);
          setImportStatus.style.color = '#06d6a0';
          setImportStatus.textContent = `Успешно: "${res.name}" (${res.trackCount} треков)!`;
          setImportInput.value = '';
        } catch (err) {
          setImportStatus.style.color = '#ff6b6b';
          setImportStatus.textContent = err.message || 'Ошибка импорта';
        } finally {
          setImportBtn.disabled = false;
          setImportBtn.textContent = 'Импорт';
        }
      };
      setImportBtn.onclick = handleSettingsImport;
      setImportInput.onkeydown = e => { if (e.key === 'Enter') handleSettingsImport(); };
    }

    $('#exportBackupBtn').onclick = () => bridge.exportBackup();
    $('#importBackupBtn').onclick = () => bridge.importBackup();
  }

  function applyStyle(styleName) {
    const changed = settings.style !== styleName;
    settings.style = styleName;
    document.documentElement.setAttribute('data-style', styleName);
    document.body.setAttribute('data-style', styleName);
    const appEl = $('.mobile-app');
    if (appEl) appEl.setAttribute('data-style', styleName);
    if (changed) window.mintpyMobileFX?.flashThemeVeil?.();
    const found = THEME_LIST.find(t => t.id === styleName);
    const tag = $('#headerStyleTag');
    if (tag) tag.textContent = found ? found.name : styleName;
    bridge.saveSettings(settings);
  }

  function updateThemeButtonUI() {
    const ico = $('#headerThemeIco');
    if (!ico) return;
    const isDark = settings.appearance === 'dark';
    ico.innerHTML = `<use href="#ico-${isDark ? 'sun' : 'moon'}"/>`;
    const btn = $('#headerThemeBtn');
    if (btn) btn.title = isDark ? 'Переключить на светлую тему' : 'Переключить на тёмную тему';
  }

  function toggleTheme() {
    const newMode = settings.appearance === 'dark' ? 'light' : 'dark';
    window.mintpyMobileFX?.flashThemeVeil?.();
    applyAppearance(newMode);
    updateThemeButtonUI();
  }

  function applyAppearance(mode) {
    settings.appearance = mode;
    document.documentElement.setAttribute('data-theme', mode);
    document.body.setAttribute('data-theme', mode);
    const appEl = $('.mobile-app');
    if (appEl) appEl.setAttribute('data-theme', mode);
    if (window.AndroidNative && typeof window.AndroidNative.setLightStatusBar === 'function') {
      try { window.AndroidNative.setLightStatusBar(mode === 'light'); } catch (_) {}
    }
    updateThemeButtonUI();
    bridge.saveSettings(settings);
  }

  // --- INITIALIZATION ---
  async function init() {
    if (bridge && bridge.ready) {
      try { await bridge.ready; } catch {}
    }
    setupAudio();

    // Load saved settings
    const loadedSettings = await bridge.getSettings();
    settings = {
      appearance: 'dark',
      style: 'zen',
      volumeNormalize: false,
      eqBands: { low: 0, mid: 0, high: 0 },
      crossfadeSeconds: 5,
      dynamicArtBg: false,
      liveWallpaperEnabled: true,
      customVideoName: '',
      playbackSpeed: 1.0,
      ...(loadedSettings || {})
    };
    applyStyle(settings.style || 'zen');
    applyAppearance(settings.appearance || 'dark');
    applyMobileCustomUi();
    updateThemeButtonUI();
    syncNativeEq();
    syncPlaybackSpeed();
    updateDynamicArtBg();
    syncMobileWallpaperVideo();
    if (settings.autoCheckUpdates !== false) {
      setTimeout(() => checkMobileAppUpdate(false), 3000);
    }

    const styleTag = $('#headerStyleTag');
    if (styleTag) {
      styleTag.onclick = () => {
        const curIdx = THEME_LIST.findIndex(t => t.id === settings.style);
        const nextTheme = THEME_LIST[(curIdx + 1) % THEME_LIST.length];
        applyStyle(nextTheme.id);
        triggerAnim(styleTag, 'tag-pop', 360);
        showToast(`Тема: ${nextTheme.name}`, 'info');
        if (currentView === 'settings') renderSettings($('#viewRoot'), false);
      };
    }

    // Restore last playback state
    const savedState = await bridge.getPlaybackState();
    if (savedState && Array.isArray(savedState.queue) && savedState.queue.length) {
      queue = savedState.queue;
      currentIndex = Math.max(0, Math.min(queue.length - 1, savedState.currentIndex || 0));
      currentTrack = queue[currentIndex] || null;
    }

    // Bind Navigation
    $$('.nav-tab').forEach(tab => {
      tab.onclick = () => navigate(tab.dataset.view);
    });

    // Bind Mini Player
    $('#miniPlayerOpen').onclick = () => navigate('home');
    $('#miniPlayBtn').onclick = togglePlay;
    $('#miniNextBtn').onclick = nextTrack;

    // Header Action Buttons (Theme Switcher, History, Sleep Timer)
    const themeBtn = $('#headerThemeBtn');
    if (themeBtn) themeBtn.onclick = toggleTheme;

    const histBtn = $('#headerHistoryBtn');
    if (histBtn) histBtn.onclick = () => navigate('history');

    const sleepBtn = $('#headerSleepBtn');
    if (sleepBtn) sleepBtn.onclick = () => window.mintpySleepTimer && window.mintpySleepTimer.toggle();

    // Universal player adapter for shared modules (Synced Lyrics, Sleep Timer, Touch Swipe FX)
    window.audio = audio;
    window.togglePlay = togglePlay;
    window.isPlaying = isPlaying;
    window.mintpyPlayer = {
      getCurrentTrack: () => currentTrack,
      getCurrentTime: () => usingNativeAudio ? nativeCurrentTime : (audio.currentTime || 0),
      getDuration: () => usingNativeAudio
        ? (nativeDuration || (currentTrack && Number(currentTrack.duration)) || 0)
        : ((audio && Number.isFinite(audio.duration) && audio.duration > 0)
          ? audio.duration
          : (Number(currentTrack?.duration) || 0)),
      seekToSeconds: (sec) => {
        if (!Number.isFinite(sec) || sec < 0) return;
        cancelCrossfade();
        if (usingNativeAudio) {
          const dur = nativeDuration || (currentTrack && Number(currentTrack.duration)) || 0;
          nativeCurrentTime = dur > 0 ? Math.min(dur, sec) : sec;
          if (window.AndroidNative && typeof window.AndroidNative.nativeSeekTo === 'function') {
            window.AndroidNative.nativeSeekTo(nativeCurrentTime);
          }
          updateTimelineUI(true);
        } else if (audio.duration && isFinite(audio.duration)) {
          audio.currentTime = Math.min(audio.duration, sec);
          updateTimelineUI(true);
        }
      },
      setSleepFade: (factor) => {
        const f = Math.max(0, Math.min(1, factor));
        if (usingNativeAudio && window.AndroidNative && typeof window.AndroidNative.nativeSetVolume === 'function') {
          window.AndroidNative.nativeSetVolume(f);
        } else {
          audio.volume = f;
        }
      },
      pause: () => {
        if (usingNativeAudio) {
          if (!nativePaused && window.AndroidNative && window.AndroidNative.nativePause) {
            window.AndroidNative.nativePause();
          }
        } else if (!audio.paused) {
          audio.pause();
        }
      },
      isPlaying: () => Boolean(isPlaying),
      next: () => nextTrack(),
      prev: () => prevTrack()
    };

    // MediaSession Bridge Commands
    bridge.onMediaCommand((cmd, arg) => {
      if (cmd === 'play') {
        if (usingNativeAudio) {
          if (window.AndroidNative && window.AndroidNative.nativeResume) window.AndroidNative.nativeResume();
        } else if (audio.src && audio.paused) audio.play().catch(() => {});
        else if (!audio.src) togglePlay();
      } else if (cmd === 'pause') {
        if (usingNativeAudio) {
          if (window.AndroidNative && window.AndroidNative.nativePause) window.AndroidNative.nativePause();
        } else if (!audio.paused) audio.pause();
      } else if (cmd === 'play-pause') togglePlay();
      else if (cmd === 'next-track') nextTrack();
      else if (cmd === 'prev-track') prevTrack();
      else if (cmd === 'seek-to') {
        cancelCrossfade();
        audio.volume = 1.0;
        const target = Number(arg);
        if (usingNativeAudio) {
          const dur = nativeDuration || (currentTrack && Number(currentTrack.duration)) || 0;
          if (Number.isFinite(target) && dur > 0) {
            nativeCurrentTime = Math.max(0, Math.min(dur, target));
            if (window.AndroidNative && window.AndroidNative.nativeSeekTo) window.AndroidNative.nativeSeekTo(nativeCurrentTime);
            updateTimelineUI(true);
          }
        } else if (Number.isFinite(target) && audio.duration && isFinite(audio.duration)) {
          audio.currentTime = Math.max(0, Math.min(audio.duration, target));
          updateTimelineUI(true);
        }
      } else if (cmd === 'seek-by') {
        cancelCrossfade();
        audio.volume = 1.0;
        const delta = Number(arg);
        if (usingNativeAudio) {
          const dur = nativeDuration || (currentTrack && Number(currentTrack.duration)) || 0;
          if (Number.isFinite(delta) && dur > 0) {
            nativeCurrentTime = Math.max(0, Math.min(dur, nativeCurrentTime + delta));
            if (window.AndroidNative && window.AndroidNative.nativeSeekTo) window.AndroidNative.nativeSeekTo(nativeCurrentTime);
            updateTimelineUI(true);
          }
        } else if (Number.isFinite(delta) && audio.duration && isFinite(audio.duration)) {
          audio.currentTime = Math.max(0, Math.min(audio.duration, audio.currentTime + delta));
          updateTimelineUI(true);
        }
      } else if (cmd === 'stop') {
        cancelCrossfade();
        if (usingNativeAudio && window.AndroidNative && window.AndroidNative.stopNativeMediaSession) {
          window.AndroidNative.stopNativeMediaSession();
          nativePaused = true;
        } else {
          audio.pause();
        }
        isPlaying = false;
        updateGlobalUI();
      }
    });

    // Render initial Home view
    navigate('home');
    console.log('MintPy Mobile App ready.');
  }

  function compareSemver(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da !== db) return da > db ? 1 : -1;
    }
    return 0;
  }

  function showMobileUpdateModal(info) {
    if (!info || document.querySelector('.m-update-overlay')) return;
    const curVer = String(info.currentVersion || window.MINTPY_VERSION || '6.2.3').replace(/^v/i, '');
    const newVer = String(info.latestVersion || '').replace(/^v/i, '');
    const url = info.htmlUrl || 'https://github.com/dasert45t15/MintPy/releases/latest';
    const notes = String(info.notes || '').trim().slice(0, 700);

    const overlay = document.createElement('div');
    overlay.className = 'm-update-overlay';
    overlay.innerHTML = `
      <div class="m-update-card">
        <div class="m-update-head">
          <img src="../assets/mintpy-logo.png" alt="MintPy">
          <div>
            <span class="m-update-badge">НОВАЯ ВЕРСИЯ</span>
            <h3 style="margin:4px 0 0;font-size:17px;">Доступно обновление</h3>
          </div>
        </div>
        <div class="m-update-ver"><span>v${esc(curVer)}</span><span>→</span><span style="color:var(--accent);">v${esc(newVer)}</span></div>
        ${notes ? `<div class="m-update-notes">${esc(notes)}</div>` : ''}
        <button type="button" class="search-go-btn" id="mUpdDownloadBtn" style="width:100%;height:40px;font-size:14px;">Скачать на GitHub</button>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <button type="button" class="action-btn" id="mUpdLaterBtn">Позже</button>
          <button type="button" class="action-btn" id="mUpdNeverBtn">Не напоминать</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };
    $('#mUpdDownloadBtn').onclick = () => {
      window.open(url, '_blank', 'noopener');
      overlay.remove();
    };
    $('#mUpdLaterBtn').onclick = () => overlay.remove();
    $('#mUpdNeverBtn').onclick = () => {
      settings.autoCheckUpdates = false;
      bridge.saveSettings(settings);
      const tgl = $('#setMobAutoUpdates');
      if (tgl) tgl.checked = false;
      showToast('Уведомления при запуске отключены', 'info');
      overlay.remove();
    };
  }

  async function checkMobileAppUpdate(manual = false) {
    const curVer = String(window.MINTPY_VERSION || '6.2.3').replace(/^v/i, '');
    try {
      const resp = await fetch('https://api.github.com/repos/dasert45t15/MintPy/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' }
      });
      if (!resp.ok) {
        if (manual) showToast('Не удалось проверить обновления', 'error');
        return;
      }
      const j = await resp.json();
      const latest = String(j.tag_name || '').replace(/^v/i, '');
      if (latest && compareSemver(latest, curVer) > 0) {
        showMobileUpdateModal({
          currentVersion: curVer,
          latestVersion: latest,
          htmlUrl: j.html_url || 'https://github.com/dasert45t15/MintPy/releases/latest',
          notes: j.body || ''
        });
      } else if (manual) {
        showToast(`У вас актуальная версия MintPy v${curVer}`, 'info');
      }
    } catch (_) {
      if (manual) showToast('Нет соединения с GitHub', 'error');
    }
  }

  window.addEventListener('DOMContentLoaded', init);
})();
