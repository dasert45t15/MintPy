// ============================================================================
// MintPy Mobile Bridge Facade (Non-Blocking Native HTTP, MediaSession, Offline & API)
// ============================================================================
(function () {
  'use strict';

  const Store = window.MintPyMobileStorage;
  const KEYS = Store.KEYS;
  const WALLPAPER_VIDEO_KEY = 'blob:wallpaper_video';
  let activeWallpaperBlobUrl = '';
  const wallpaperBlobCache = new Map();
  const mediaCommandListeners = [];
  const localBlobTracks = new Map();
  const offlineKeys = new Set();

  function safeTrackKey(trackId) {
    if (!trackId) return '';
    const cleaned = String(trackId).replace(/[^A-Za-z0-9_-]/g, '_');
    return cleaned.length >= 3 && cleaned.length <= 40 ? cleaned : '';
  }

  function refreshOfflineKeysSync() {
    if (!window.AndroidNative || typeof window.AndroidNative.listOfflineTrackIds !== 'function') return;
    try {
      const parsed = JSON.parse(window.AndroidNative.listOfflineTrackIds() || '[]');
      offlineKeys.clear();
      if (Array.isArray(parsed)) {
        parsed.forEach((k) => { if (typeof k === 'string' && k) offlineKeys.add(k); });
      }
    } catch {}
  }
  refreshOfflineKeysSync();

  // --- Non-blocking Async Java Network Bridge ---
  const pendingNativeReqs = new Map();
  let nativeReqSeq = 0;

  window.__mintpyNativeCb = function (reqId, okOrPayload, errMsg) {
    const entry = pendingNativeReqs.get(reqId);
    if (!entry) {
      if (okOrPayload === true && window.AndroidNative && typeof window.AndroidNative.takeAsyncResult === 'function') {
        try { window.AndroidNative.takeAsyncResult(reqId); } catch {}
      }
      return;
    }
    pendingNativeReqs.delete(reqId);
    clearTimeout(entry.timer);

    if (typeof okOrPayload === 'boolean') {
      if (okOrPayload) {
        let body = null;
        try {
          body = window.AndroidNative && typeof window.AndroidNative.takeAsyncResult === 'function'
            ? window.AndroidNative.takeAsyncResult(reqId)
            : null;
        } catch {}
        if (body != null) entry.resolve(body);
        else entry.reject(new Error('Empty native result'));
      } else {
        entry.reject(new Error(errMsg || 'Native HTTP request failed'));
      }
      return;
    }

    if (okOrPayload && okOrPayload.ok && okOrPayload.body != null) {
      entry.resolve(okOrPayload.body);
    } else {
      entry.reject(new Error((okOrPayload && okOrPayload.error) || 'Native HTTP request failed'));
    }
  };

  function nativeAndroidRequest(method, url, bodyStr, headersObj) {
    return new Promise((resolve, reject) => {
      const reqId = 'r_' + (++nativeReqSeq);
      const timer = setTimeout(() => {
        pendingNativeReqs.delete(reqId);
        try { window.AndroidNative?.takeAsyncResult?.(reqId); } catch {}
        reject(new Error('Native HTTP timeout'));
      }, 15000);
      pendingNativeReqs.set(reqId, { resolve, reject, timer });
      try {
        window.AndroidNative.requestAsync(reqId, method, url, bodyStr || '', headersObj ? JSON.stringify(headersObj) : '');
      } catch (e) {
        clearTimeout(timer);
        pendingNativeReqs.delete(reqId);
        reject(e);
      }
    });
  }

  function nativeProbeStreamAsync(url, userAgent) {
    return new Promise((resolve) => {
      const reqId = 'p_' + (++nativeReqSeq);
      const timer = setTimeout(() => {
        pendingNativeReqs.delete(reqId);
        try { window.AndroidNative?.takeAsyncResult?.(reqId); } catch {}
        resolve(false);
      }, 8500);
      pendingNativeReqs.set(reqId, {
        resolve: (val) => {
          const code = parseInt(val, 10);
          resolve(code === 200 || code === 206);
        },
        reject: () => resolve(false),
        timer
      });
      try {
        window.AndroidNative.probeStreamAsync(reqId, url, userAgent || '');
      } catch {
        clearTimeout(timer);
        pendingNativeReqs.delete(reqId);
        resolve(false);
      }
    });
  }

  const net = {
    async postJson(url, bodyObj, headersObj) {
      const jsonStr = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
      if (window.AndroidNative && typeof window.AndroidNative.requestAsync === 'function') {
        const raw = await nativeAndroidRequest('POST', url, jsonStr, headersObj);
        if (!raw) throw new Error('Empty response from native HTTP');
        return JSON.parse(raw);
      }
      const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json', ...(headersObj || {}) };
      const opts = { method: 'POST', headers, body: jsonStr };
      if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) opts.signal = AbortSignal.timeout(7000);
      const resp = await fetch(url, opts);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return await resp.json();
    },

    async getUrl(url, headersObj) {
      if (window.AndroidNative && typeof window.AndroidNative.requestAsync === 'function') {
        try {
          return (await nativeAndroidRequest('GET', url, '', headersObj)) || '';
        } catch {
          return '';
        }
      }
      try {
        const opts = { headers: headersObj || {} };
        if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) opts.signal = AbortSignal.timeout(7000);
        const resp = await fetch(url, opts);
        return resp.ok ? await resp.text() : '';
      } catch {
        return '';
      }
    },

    hasStreamProbe() {
      return !!(window.AndroidNative && typeof window.AndroidNative.probeStreamAsync === 'function');
    },

    async probeStream(url, userAgent) {
      if (!url) return false;
      if (window.AndroidNative && typeof window.AndroidNative.probeStreamAsync === 'function') {
        return await nativeProbeStreamAsync(url, userAgent);
      }
      return true;
    },

    wrapProxyStream(url, userAgent, mimeType) {
      if (!url) return '';
      if (window.AndroidNative && typeof window.AndroidNative.registerProxyStream === 'function') {
        try {
          const proxied = window.AndroidNative.registerProxyStream(url, userAgent || '', mimeType || 'video/mp4');
          if (proxied) return proxied;
        } catch {}
      }
      return url;
    }
  };

  function isGenericSpotifyCover(url) {
    const s = String(url || '');
    return s.includes('scdn.co/') || s.includes('spotifycdn.com/');
  }

  function persistResolvedTrack(oldId, resolved) {
    if (!oldId || !resolved || !resolved.id || resolved.id === oldId) return;
    const patchList = (arr) => {
      if (!Array.isArray(arr)) return false;
      let changed = false;
      for (const t of arr) {
        if (t && t.id === oldId) {
          t.id = resolved.id;
          if (resolved.duration && !t.duration) t.duration = resolved.duration;
          if (resolved.artwork && (!t.artwork || isGenericSpotifyCover(t.artwork))) {
            t.artwork = resolved.artwork;
          }
          changed = true;
        }
      }
      return changed;
    };

    Store.getAsync(KEYS.PLAYLISTS, []).then((pls) => {
      let anyChanged = false;
      for (const p of (pls || [])) {
        if (patchList(p?.tracks)) anyChanged = true;
      }
      if (anyChanged) Store.set(KEYS.PLAYLISTS, pls);
    }).catch(() => {});

    Store.getAsync(KEYS.FAVORITES, []).then((favs) => {
      if (patchList(favs)) Store.set(KEYS.FAVORITES, favs);
    }).catch(() => {});

    Store.getAsync(KEYS.QUEUE, { queue: [], currentIndex: -1 }).then((state) => {
      if (state && patchList(state.queue)) Store.set(KEYS.QUEUE, state);
    }).catch(() => {});
  }

  const yt = window.MintPyMobileYouTube.createYouTubeResolver(net, {
    onTrackResolved: persistResolvedTrack
  });
  const importer = window.MintPyMobileImporters.createPlaylistImporter(net);

  // --- Android Lockscreen & Notification MediaSession ---
  function setupMediaSession() {
    let lastActiveTrack = null;
    let lastPlayingState = false;
    let lastNativeSessionSig = '';
    let lastNativePosSyncTs = 0;

    window.__mintpyNativeMediaAction = function (action, arg) {
      if (action === 'play') mediaCommandListeners.forEach((fn) => fn('play'));
      else if (action === 'pause') mediaCommandListeners.forEach((fn) => fn('pause'));
      else if (action === 'next') mediaCommandListeners.forEach((fn) => fn('next-track'));
      else if (action === 'prev') mediaCommandListeners.forEach((fn) => fn('prev-track'));
      else if (action === 'seekto') mediaCommandListeners.forEach((fn) => fn('seek-to', Number(arg) / 1000));
      else if (action === 'stop') mediaCommandListeners.forEach((fn) => fn('stop'));
    };

    window.updateMobileMediaSession = function (track, isPlaying, positionSec) {
      if (!track) return;
      lastActiveTrack = track;
      lastPlayingState = !!isPlaying;
      const dur = Number(track.duration) || 0;
      const pos = Number(positionSec) || 0;
      const sig = `${track.id || track.title}|${lastPlayingState ? 1 : 0}|${Math.round(dur)}|${track.artwork || ''}`;

      if (sig !== lastNativeSessionSig && window.AndroidNative?.updateNativeMediaSession) {
        lastNativeSessionSig = sig;
        lastNativePosSyncTs = Date.now();
        try {
          window.AndroidNative.updateNativeMediaSession(
            track.title || 'MintPy',
            track.artist || '',
            track.album || 'MintPy',
            track.artwork || '',
            dur,
            lastPlayingState,
            pos
          );
        } catch {}
      }

      if (!('mediaSession' in navigator)) return;
      try {
        const artSrc = track.artwork || '../assets/mintpy-logo.png';
        const sizes = ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'];
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title || 'MintPy',
          artist: track.artist || 'Zen Music Player',
          album: track.album || 'MintPy',
          artwork: sizes.map((size) => ({ src: artSrc, sizes: size, type: 'image/png' }))
        });
        navigator.mediaSession.playbackState = lastPlayingState ? 'playing' : 'paused';
      } catch {}
    };

    window.updateMobilePositionState = function (state, force) {
      if (!state) return;
      const positionSec = Number(state.position) || 0;
      const durationSec = Number(state.duration) || (lastActiveTrack ? Number(lastActiveTrack.duration) || 0 : 0);

      if (window.AndroidNative && typeof window.AndroidNative.updateNativePlaybackPosition === 'function') {
        const now = Date.now();
        if (force === true || now - lastNativePosSyncTs >= 15000) {
          lastNativePosSyncTs = now;
          try { window.AndroidNative.updateNativePlaybackPosition(positionSec, durationSec, lastPlayingState); } catch {}
        }
      }

      if ('mediaSession' in navigator && 'setPositionState' in navigator.mediaSession) {
        try {
          if (durationSec > 0 && positionSec >= 0 && positionSec <= durationSec) {
            navigator.mediaSession.setPositionState({
              duration: durationSec,
              playbackRate: Number(state.playbackRate) || 1.0,
              position: positionSec
            });
          }
        } catch {}
      }
    };

    if (!('mediaSession' in navigator)) return;
    const actions = [
      ['play', () => mediaCommandListeners.forEach((fn) => fn('play'))],
      ['pause', () => mediaCommandListeners.forEach((fn) => fn('pause'))],
      ['previoustrack', () => mediaCommandListeners.forEach((fn) => fn('prev-track'))],
      ['nexttrack', () => mediaCommandListeners.forEach((fn) => fn('next-track'))],
      ['seekto', (d) => { if (d && isFinite(d.seekTime)) mediaCommandListeners.forEach((fn) => fn('seek-to', d.seekTime)); }],
      ['seekforward', (d) => mediaCommandListeners.forEach((fn) => fn('seek-by', (d && isFinite(d.seekOffset)) ? d.seekOffset : 10))],
      ['seekbackward', (d) => mediaCommandListeners.forEach((fn) => fn('seek-by', (d && isFinite(d.seekOffset)) ? -Math.abs(d.seekOffset) : -10))],
      ['stop', () => mediaCommandListeners.forEach((fn) => fn('stop'))]
    ];
    actions.forEach(([action, handler]) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch {}
    });
  }

  // --- Public Mobile window.api ---
  window.api = {
    isMobile: true,
    ready: Store.ready,
    win: () => {},
    fetchText: (url) => net.getUrl(url),

    searchTracks: (query) => yt.searchTracks(query),
    getRelatedTracks: (videoId, mode) => yt.getRelatedTracks(videoId, mode || 'all'),
    getYouTubeCaptions: (videoId) => yt.getYouTubeCaptions(videoId),

    getTrackAudioUrl: async (track, opts) => {
      if (!track) return '';
      const safeKey = safeTrackKey(track.id);
      if (safeKey && window.AndroidNative && typeof window.AndroidNative.getOfflineTrackProxyUrl === 'function') {
        try {
          const offUrl = window.AndroidNative.getOfflineTrackProxyUrl(safeKey);
          if (offUrl) {
            offlineKeys.add(safeKey);
            return offUrl;
          }
        } catch {}
      }
      const msId = track.mediaStoreId || (String(track.id || '').startsWith('ms:') ? String(track.id).slice(3) : '');
      if (msId && window.AndroidNative && typeof window.AndroidNative.getMediaStoreTrackUrl === 'function') {
        try {
          const msUrl = window.AndroidNative.getMediaStoreTrackUrl(String(msId), track.mimeType || 'audio/mpeg');
          if (msUrl) return msUrl;
        } catch {}
      }
      return yt.resolveStreamUrl(track, localBlobTracks, opts);
    },

    prefetchTrack: (track) => {
      if (!track || track.source === 'local') return;
      const safeKey = safeTrackKey(track.id);
      if (safeKey && offlineKeys.has(safeKey)) return;
      yt.resolveStreamUrl(track, localBlobTracks).catch(() => {});
    },
    invalidateTrackStream: (trackId) => yt.invalidateStream(trackId),

    resolveSearchTrack: async (track) => {
      if (track && Array.isArray(track.excludeIds) && track.excludeIds.length && yt.findPlayableMirror) {
        const mirror = await yt.findPlayableMirror(track, track.excludeIds);
        return mirror ? mirror.track : null;
      }
      return yt.resolveSearchTrack(track);
    },

    isTrackOfflineSync: (trackId) => {
      const k = safeTrackKey(trackId);
      return k ? offlineKeys.has(k) : false;
    },

    getOfflineTracks: async () => {
      refreshOfflineKeysSync();
      const list = await Store.getAsync(KEYS.OFFLINE_META, []);
      if (!window.AndroidNative || typeof window.AndroidNative.listOfflineTrackIds !== 'function') return list;
      return list.filter((t) => offlineKeys.has(safeTrackKey(t?.id)));
    },

    downloadTrackOffline: async (track) => {
      if (!track || !track.id) throw new Error('Трек не выбран');
      if (!window.AndroidNative || typeof window.AndroidNative.downloadOfflineTrackAsync !== 'function') {
        throw new Error('Офлайн-загрузка доступна в Android-приложении');
      }
      let targetTrack = { ...track };
      if (String(targetTrack.id).startsWith('yt:ytsearch:')) {
        const resolved = await window.api.resolveSearchTrack(targetTrack);
        if (resolved && resolved.id) targetTrack = { ...targetTrack, ...resolved };
      }
      const safeKey = safeTrackKey(targetTrack.id);
      if (!safeKey) throw new Error('Некорректный идентификатор трека');

      const raw = await yt.resolveRawUpstream(targetTrack);
      if (!raw || !raw.url) throw new Error('Не удалось получить аудиопоток для скачивания');

      await new Promise((resolve, reject) => {
        const reqId = 'dl_' + (++nativeReqSeq);
        const timer = setTimeout(() => {
          pendingNativeReqs.delete(reqId);
          try { window.AndroidNative?.takeAsyncResult?.(reqId); } catch {}
          reject(new Error('Превышено время скачивания'));
        }, 120000);
        pendingNativeReqs.set(reqId, { resolve, reject, timer });
        try {
          window.AndroidNative.downloadOfflineTrackAsync(reqId, raw.url, raw.ua || '', safeKey);
        } catch (e) {
          clearTimeout(timer);
          pendingNativeReqs.delete(reqId);
          reject(e);
        }
      });

      offlineKeys.add(safeKey);
      const saved = await Store.getAsync(KEYS.OFFLINE_META, []);
      const filtered = saved.filter((t) => safeTrackKey(t?.id) !== safeKey);
      filtered.unshift({
        id: targetTrack.id,
        title: targetTrack.title || 'Track',
        artist: targetTrack.artist || '',
        album: targetTrack.album || '',
        artwork: targetTrack.artwork || '',
        duration: Number(targetTrack.duration) || 0,
        source: 'youtube'
      });
      Store.set(KEYS.OFFLINE_META, filtered);
      return { ok: true, track: targetTrack };
    },

    removeOfflineTrack: async (trackId) => {
      const safeKey = safeTrackKey(trackId);
      if (safeKey) {
        offlineKeys.delete(safeKey);
        try { window.AndroidNative?.deleteOfflineTrack?.(safeKey); } catch {}
      }
      const saved = await Store.getAsync(KEYS.OFFLINE_META, []);
      Store.set(KEYS.OFFLINE_META, saved.filter((t) => t.id !== trackId && safeTrackKey(t?.id) !== safeKey));
      return true;
    },

    getLibrary: () => Store.getAsync(KEYS.LIBRARY, { folders: [], tracks: [] }),

    scanDeviceMusic: async () => {
      if (!window.AndroidNative || typeof window.AndroidNative.scanDeviceMusicAsync !== 'function') {
        await window.api.pickFolder();
        const lib = await Store.getAsync(KEYS.LIBRARY, { folders: [], tracks: [] });
        return { count: lib.tracks.length, tracks: lib.tracks };
      }
      const rawJson = await new Promise((resolve, reject) => {
        const reqId = 'ms_' + (++nativeReqSeq);
        const timer = setTimeout(() => {
          pendingNativeReqs.delete(reqId);
          try { window.AndroidNative?.takeAsyncResult?.(reqId); } catch {}
          reject(new Error('Таймаут сканирования памяти'));
        }, 60000);
        pendingNativeReqs.set(reqId, { resolve, reject, timer });
        try {
          window.AndroidNative.scanDeviceMusicAsync(reqId);
        } catch (e) {
          clearTimeout(timer);
          pendingNativeReqs.delete(reqId);
          reject(e);
        }
      });
      const scanned = JSON.parse(rawJson || '[]');
      const lib = await Store.getAsync(KEYS.LIBRARY, { folders: [], tracks: [] });
      const nonMs = (lib.tracks || []).filter((t) => !String(t?.id || '').startsWith('ms:'));
      lib.tracks = [...scanned, ...nonMs];
      if (!lib.folders.includes('Память телефона')) lib.folders.push('Память телефона');
      Store.set(KEYS.LIBRARY, lib);
      return { count: scanned.length, tracks: lib.tracks };
    },

    isFavoriteSync: (trackId) => {
      if (!trackId) return false;
      const favs = Store.getSync(KEYS.FAVORITES, []);
      return favs.some((f) => f.id === trackId);
    },

    pickFolder: () => new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = 'audio/*';
      input.style.display = 'none';
      document.body.appendChild(input);
      input.onchange = async () => {
        const files = Array.from(input.files || []);
        input.remove();
        if (!files.length) { resolve(null); return; }
        const tracks = files.map((file, idx) => {
          const blobUrl = URL.createObjectURL(file);
          const id = `local:${file.name}_${file.size}_${Date.now()}_${idx}`;
          localBlobTracks.set(id, blobUrl);
          const nameParts = file.name.replace(/\.[^.]+$/, '').split(' - ');
          const artist = nameParts.length > 1 ? nameParts[0].trim() : 'Local Audio';
          const title = nameParts.length > 1 ? nameParts.slice(1).join(' - ').trim() : file.name.replace(/\.[^.]+$/, '');
          return {
            id,
            filepath: id,
            title,
            artist,
            album: 'Mobile Storage',
            artwork: '../assets/mintpy-logo.png',
            duration: 0,
            source: 'local',
            directUrl: blobUrl
          };
        });
        const lib = await Store.getAsync(KEYS.LIBRARY, { folders: ['Phone Storage'], tracks: [] });
        lib.tracks = [...tracks, ...lib.tracks];
        Store.set(KEYS.LIBRARY, lib);
        resolve('Phone Storage');
      };
      input.click();
    }),

    getFavorites: () => Store.getAsync(KEYS.FAVORITES, []),
    addFavorite: async (track) => {
      const favs = await Store.getAsync(KEYS.FAVORITES, []);
      if (!favs.some((f) => f.id === track.id)) {
        favs.push(track);
        Store.set(KEYS.FAVORITES, favs);
      }
      return favs;
    },
    removeFavorite: async (trackId) => {
      const favs = (await Store.getAsync(KEYS.FAVORITES, [])).filter((f) => f.id !== trackId);
      Store.set(KEYS.FAVORITES, favs);
      return favs;
    },

    getPlaylists: () => Store.getAsync(KEYS.PLAYLISTS, []),
    createPlaylist: async (name) => {
      const pl = await Store.getAsync(KEYS.PLAYLISTS, []);
      const item = { id: 'pl_' + Date.now(), name: name || 'Playlist', tracks: [] };
      pl.push(item);
      Store.set(KEYS.PLAYLISTS, pl);
      return item;
    },
    deletePlaylist: async (playlistId) => {
      const pl = (await Store.getAsync(KEYS.PLAYLISTS, [])).filter((p) => p.id !== playlistId);
      Store.set(KEYS.PLAYLISTS, pl);
      return true;
    },
    getPlaylistTracks: async (playlistId) => {
      const pl = await Store.getAsync(KEYS.PLAYLISTS, []);
      return pl.find((p) => p.id === playlistId)?.tracks || [];
    },
    addToPlaylist: async (playlistId, track) => {
      const pl = await Store.getAsync(KEYS.PLAYLISTS, []);
      const found = pl.find((p) => p.id === playlistId);
      if (found && !found.tracks.some((t) => t.id === track.id)) {
        found.tracks.push(track);
        Store.set(KEYS.PLAYLISTS, pl);
      }
      return found?.tracks || [];
    },
    removeFromPlaylist: async (playlistId, trackId) => {
      const pl = await Store.getAsync(KEYS.PLAYLISTS, []);
      const found = pl.find((p) => p.id === playlistId);
      if (found) {
        found.tracks = found.tracks.filter((t) => t.id !== trackId);
        Store.set(KEYS.PLAYLISTS, pl);
      }
      return found?.tracks || [];
    },

    importPlaylistFromUrl: async (url) => {
      const result = await importer.importFromUrl(url);
      const pls = await Store.getAsync(KEYS.PLAYLISTS, []);
      const newPl = {
        id: 'pl_' + Date.now(),
        name: result.name || 'Импортированный плейлист',
        tracks: result.tracks
      };
      pls.push(newPl);
      Store.set(KEYS.PLAYLISTS, pls);
      return {
        id: newPl.id,
        name: newPl.name,
        trackCount: newPl.tracks.length,
        tracks: newPl.tracks
      };
    },

    getSettings: () => Store.getAsync(KEYS.SETTINGS, {
      appearance: 'dark',
      style: 'zen',
      volumeNormalize: false,
      eqBands: { low: 0, mid: 0, high: 0 },
      crossfadeSeconds: 5,
      playbackSpeed: 1.0,
      savedWallpapers: [],
      activeWallpaperId: ''
    }),
    saveSettings: async (settings) => {
      Store.set(KEYS.SETTINGS, settings);
      return true;
    },

    getPlaybackState: () => Store.getAsync(KEYS.QUEUE, { queue: [], currentIndex: -1 }),
    savePlaybackState: async (state) => {
      Store.set(KEYS.QUEUE, state);
      return true;
    },

    getHistory: () => Store.getAsync(KEYS.HISTORY, []),
    recordHistory: async (track) => {
      if (!track) return true;
      let hist = (await Store.getAsync(KEYS.HISTORY, [])).filter((t) => t.id !== track.id);
      hist.unshift(track);
      if (hist.length > 300) hist = hist.slice(0, 300);
      Store.set(KEYS.HISTORY, hist);
      return true;
    },
    clearHistory: async () => {
      Store.set(KEYS.HISTORY, []);
      return true;
    },
    removeHistoryTrack: async (trackId) => {
      const hist = (await Store.getAsync(KEYS.HISTORY, [])).filter((t) => t.id !== trackId);
      Store.set(KEYS.HISTORY, hist);
      return true;
    },

    exportBackup: async () => {
      const dump = {
        format: 'mintpy-mobile-backup',
        version: 2,
        settings: await Store.getAsync(KEYS.SETTINGS, {}),
        favorites: await Store.getAsync(KEYS.FAVORITES, []),
        playlists: await Store.getAsync(KEYS.PLAYLISTS, []),
        history: await Store.getAsync(KEYS.HISTORY, [])
      };
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `mintpy-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      return { ok: true };
    },

    importBackup: () => new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) { resolve({ canceled: true }); return; }
        try {
          const parsed = JSON.parse(await file.text());
          const src = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
          if (src.settings) Store.set(KEYS.SETTINGS, src.settings);
          if (Array.isArray(src.favorites)) Store.set(KEYS.FAVORITES, src.favorites);
          if (Array.isArray(src.playlists)) Store.set(KEYS.PLAYLISTS, src.playlists);
          if (Array.isArray(src.history)) Store.set(KEYS.HISTORY, src.history);
          Store.flushNow();
          resolve({ ok: true });
          setTimeout(() => window.location.reload(), 150);
        } catch (e) {
          resolve({ error: e.message });
        }
      };
      input.click();
    }),

    pickWallpaperMedia: () => new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'video/mp4,video/webm,image/jpeg,image/png,image/webp,image/gif,video/*,image/*';
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      input.addEventListener('cancel', () => done({ canceled: true }));
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) { done({ canceled: true }); return; }
        if (file.size > 150 * 1024 * 1024) {
          done({ error: 'Файл больше 150 МБ — выберите более компактные обои' });
          return;
        }
        const isImg = /^image\//i.test(file.type || '') || /\.(jpe?g|png|webp|gif)$/i.test(file.name || '');
        const kind = isImg ? 'image' : 'video';
        const id = 'wp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
        const saved = await Store.putBlob('blob:wp:' + id, file);
        if (!saved) {
          done({ error: 'Не удалось сохранить обои в хранилище' });
          return;
        }
        const blobUrl = URL.createObjectURL(file);
        wallpaperBlobCache.set(id, blobUrl);
        done({
          ok: true,
          id,
          kind,
          name: file.name || (kind === 'image' ? 'wallpaper.jpg' : 'wallpaper.mp4'),
          url: blobUrl
        });
      };
      input.click();
    }),

    getSavedWallpaperUrl: async (id) => {
      if (!id) return '';
      if (wallpaperBlobCache.has(id)) return wallpaperBlobCache.get(id);
      const storageKey = id === 'legacy_video' ? WALLPAPER_VIDEO_KEY : ('blob:wp:' + id);
      const blob = await Store.getBlob(storageKey);
      if (!blob) return '';
      const url = URL.createObjectURL(blob);
      wallpaperBlobCache.set(id, url);
      return url;
    },

    removeSavedWallpaperBlob: async (id) => {
      if (!id) return false;
      const cached = wallpaperBlobCache.get(id);
      if (cached) {
        try { URL.revokeObjectURL(cached); } catch {}
        wallpaperBlobCache.delete(id);
      }
      const storageKey = id === 'legacy_video' ? WALLPAPER_VIDEO_KEY : ('blob:wp:' + id);
      await Store.removeBlob(storageKey);
      return true;
    },

    pickWallpaperVideo: () => window.api.pickWallpaperMedia(),

    getWallpaperVideoUrl: async () => {
      if (activeWallpaperBlobUrl) return activeWallpaperBlobUrl;
      const blob = await Store.getBlob(WALLPAPER_VIDEO_KEY);
      if (!blob) return '';
      activeWallpaperBlobUrl = URL.createObjectURL(blob);
      return activeWallpaperBlobUrl;
    },

    clearWallpaperVideo: async () => {
      if (activeWallpaperBlobUrl) {
        try { URL.revokeObjectURL(activeWallpaperBlobUrl); } catch {}
        activeWallpaperBlobUrl = '';
      }
      await Store.removeBlob(WALLPAPER_VIDEO_KEY);
      return true;
    },

    onMediaCommand: (callback) => {
      mediaCommandListeners.push(callback);
    }
  };

  setupMediaSession();
})();
