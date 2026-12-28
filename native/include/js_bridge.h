#pragma once

namespace mintpy {

inline const wchar_t* kInjectedBridgeJs = LR"JS(
(function() {
  if (window.api) return;
  if (!window.chrome || !window.chrome.webview) return;

  const pending = new Map();
  let nextId = 1;
  const listeners = new Map();

  function emit(event, payload) {
    const arr = listeners.get(event);
    if (!arr) return;
    for (const fn of arr) {
      try { fn(payload); } catch (e) { console.error('Event listener error:', event, e); }
    }
  }

  function onEvent(event, cb) {
    if (!listeners.has(event)) listeners.set(event, []);
    listeners.get(event).push(cb);
    return () => {
      const arr = listeners.get(event);
      if (!arr) return;
      const idx = arr.indexOf(cb);
      if (idx >= 0) arr.splice(idx, 1);
    };
  }

  window.chrome.webview.addEventListener('message', (e) => {
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.event) {
      emit(msg.event, msg.payload);
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || 'Native operation failed'));
    }
  });

  function invoke(op, args) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      window.chrome.webview.postMessage({ id, op, args: args || {} });
    });
  }

  function invokeWithFiles(op, files) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      if (typeof window.chrome.webview.postMessageWithAdditionalObjects === 'function') {
        window.chrome.webview.postMessageWithAdditionalObjects({ id, op }, files);
      } else {
        pending.delete(id);
        resolve([]);
      }
    });
  }

  window.api = {
    isCppNative: true,
    win: (action) => window.chrome.webview.postMessage({ op: 'win-control', args: { action } }),
    searchTracks: (q) => invoke('search-tracks', { q }),
    getRelatedTracks: (videoId, mode) => invoke('get-related-tracks', { videoId, mode: mode || 'all' }),
    pickFolder: () => invoke('pick-folder'),
    scanFolder: (folderPath) => invoke('scan-folder', { folderPath }),
    onScanProgress: (cb) => onEvent('scan-progress', cb),
    getFavorites: () => invoke('get-favorites'),
    addFavorite: (track) => invoke('add-favorite', { track }),
    removeFavorite: (trackId) => invoke('remove-favorite', { trackId }),
    getPlaylists: () => invoke('get-playlists'),
    createPlaylist: (name) => invoke('create-playlist', { name }),
    deletePlaylist: (playlistId) => invoke('delete-playlist', { playlistId }),
    renamePlaylist: (playlistId, name) => invoke('rename-playlist', { playlistId, name }),
    getPlaylistTracks: (playlistId) => invoke('get-playlist-tracks', { playlistId }),
    addToPlaylist: (playlistId, track) => invoke('add-to-playlist', { playlistId, track }),
    removeFromPlaylist: (playlistId, trackId) => invoke('remove-from-playlist', { playlistId, trackId }),
    importPlaylistFromUrl: (url) => invoke('import-playlist-from-url', { url }),
    resolveSearchTrack: (track) => invoke('resolve-search-track', { track }),
    getYouTubeCaptions: (videoId) => invoke('get-youtube-captions', { videoId }),
    prefetchStream: (videoId) => window.chrome.webview.postMessage({ op: 'prefetch-stream', args: { videoId } }),
    getSettings: () => invoke('get-settings'),
    saveSettings: (settings) => invoke('save-settings', { settings }),
    setOpacity: (value) => window.chrome.webview.postMessage({ op: 'set-window-opacity', args: { value } }),
    setGlobalMute: (acc) => invoke('set-global-mute', { acc }),
    onGlobalMute: (cb) => onEvent('global-mute-triggered', cb),
    setGlobalIslandHotkey: (acc) => invoke('set-global-island-hotkey', { acc }),
    onGlobalIsland: (cb) => onEvent('global-island-triggered', cb),
    setGlobalNextHotkey: (acc) => invoke('set-global-next-hotkey', { acc }),
    onGlobalNext: (cb) => onEvent('global-next-triggered', cb),
    setGlobalPrevHotkey: (acc) => invoke('set-global-prev-hotkey', { acc }),
    onGlobalPrev: (cb) => onEvent('global-prev-triggered', cb),
    getLaunchMode: () => invoke('window:get-launch-mode'),
    getAutostart: () => invoke('get-autostart'),
    setAutostart: (enabled, mode) => invoke('set-autostart', { enabled, mode }),
    getCacheInfo: () => invoke('cache:get-info'),
    cacheTrack: (videoId) => invoke('cache:download-track', { videoId }),
    removeCachedTrack: (videoId) => invoke('cache:remove-track', { videoId }),
    clearAudioCache: () => invoke('cache:clear'),
    startLanSync: () => invoke('lan-sync:start'),
    stopLanSync: () => invoke('lan-sync:stop'),
    onLanSyncImported: (cb) => onEvent('lan-sync-imported', cb),
    checkYtDlp: () => invoke('yt-dlp-status'),
    getStreamInfo: () => invoke('get-stream-info'),
    getLibrary: () => invoke('get-library'),
    getMissingLibraryTracks: () => invoke('get-missing-library-tracks'),
    removeMissingLibraryTracks: (paths) => invoke('remove-missing-library-tracks', { paths }),
    getPlaybackState: () => invoke('get-playback-state'),
    savePlaybackState: (state) => invoke('save-playback-state', { state }),
    getHistory: () => invoke('get-history'),
    recordHistory: (track) => invoke('record-history', { track }),
    clearHistory: () => invoke('clear-history'),
    removeHistoryTrack: (trackId) => invoke('remove-history-track', { trackId }),
    exportBackup: () => invoke('export-backup'),
    importBackup: () => invoke('import-backup'),
    onMediaCommand: (cb) => onEvent('media-command', cb),
    pickWallpaperVideo: () => invoke('pick-wallpaper-video'),
    pickWallpaperMedia: () => invoke('pick-wallpaper-media'),
    updateYtDlp: () => invoke('update-ytdlp'),
    checkAppUpdate: (currentVersion) => invoke('check-app-update', { currentVersion }),
    openExternalUrl: (url) => invoke('open-external-url', { url }),
    setDiscordActivity: (activity) => invoke('discord:set-activity', { activity }),
    setDiscordEnabled: (enabled) => invoke('discord:set-enabled', { enabled }),
    getPathForFile: (file) => file?.path || '',
    importDroppedFiles: (paths) => invoke('audio:import-dropped-files', { paths }),
    importDroppedFileObjects: (files) => invokeWithFiles('audio:import-dropped-file-objects', files),
    setMiniMode: (isMini, opts) => invoke('window:set-mini-mode', Object.assign({ isMini }, opts || {})),
    getMiniMode: () => invoke('window:get-mini-mode'),
    getIslandState: () => invoke('window:get-island-state'),
    setIslandConfig: (cfg) => invoke('window:set-island-config', cfg || {}),
    cycleIslandDock: () => invoke('window:island-cycle-dock'),
    islandDragStart: (grabNormX) => window.chrome.webview.postMessage({ op: 'window:island-drag-start', args: { grabNormX: Number(grabNormX) || 0 } }),
    islandDragEnd: () => window.chrome.webview.postMessage({ op: 'window:island-drag-end' }),
    onIslandJelly: (cb) => onEvent('window:island-jelly', cb),
    onMiniModeChange: (cb) => onEvent('window:mini-mode-changed', cb),
    onMiniTransition: (cb) => onEvent('window:mini-transition', cb),
    onIslandState: (cb) => onEvent('window:island-state', cb)
  };

  // Native frameless window drag & maximize via Win32 SC_MOVE
  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('button, input, select, a, .wb, .mini-wb, .mini-ctrl, .island-btn, .island-ctrl, .island-scrubber, .island-vol-track, .island-art-btn')) return;
    const dragRegion = e.target.closest('.drag-bar');
    if (dragRegion) {
      window.chrome.webview.postMessage({ op: '__startDrag' });
    }
  });
  window.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, input, .wb')) return;
    if (e.target.closest('.drag-bar')) {
      window.chrome.webview.postMessage({ op: 'win-control', args: { action: 'maximize' } });
    }
  });
})();
)JS";

}  // namespace mintpy
