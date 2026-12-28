// ============================================================================
// MintPy Desktop Player Controller — v6.2.3
// ============================================================================
const deckA = new Audio(), deckB = new Audio();
let audio = deckA, spareAudio = deckB;
const deckNodes = new Map();
let crossfadePreparing = false, crossfadeToken = 0, crossfadePromise = null, crossfadeAttemptTrackId = null, normalizeTimer = null, normalizerGain = 1, lastHistoryTrackId = null, lastHistoryAt = 0;
let queue = [], currentIndex = -1, isPlaying = false, isShuffle = false, repeatMode = 'off', currentTrack = null, currentView = 'home';
try {
  const savedRepeat = localStorage.getItem('mintpy-repeat-mode');
  if (savedRepeat === 'off' || savedRepeat === 'all' || savedRepeat === 'one') repeatMode = savedRepeat;
} catch (_) {}
let consecutiveFailures = 0;
let audioCtx = null, gainNode = null, volPercent = 80, analyser = null, isMuted = false;

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const icon = (name) => `<svg class="ico" viewBox="0 0 24 24"><use href="#ico-${name}"/></svg>`;
const tr = (key, vars) => (window.MintPyI18n ? window.MintPyI18n.t(key, vars) : key);

const contentInner = $('#contentInner'), queueList = $('#queueList');
const npArt = $('#npArt'), npTitle = $('#npTitle'), npArtist = $('#npArtist');
const playBtn = $('#playBtn'), seekFill = $('#seekFill'), seekBar = $('#seekBar');
const curTime = $('#curTime'), totTime = $('#totTime');
const volFill = $('#volFill'), volBar = $('#volBar');
const shuffleBtn = $('#shuffleBtn'), repeatBtn = $('#repeatBtn');
const npFavBtn = $('#npFavBtn'), npPlaylistBtn = $('#npPlaylistBtn');

const previewSettings = {
  language: 'ru',
  opacity: 1,
  uiOpacity: 1,
  vinylOpacity: 1,
  appearance: 'system',
  keybinds: {},
  style: 'zen',
  volumeNormalize: false,
  eqPreset: 'flat',
  eqBands: { low: 0, mid: 0, high: 0 },
  eqBands10: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  crossfadeSeconds: 5,
  volume: 30,
  smartQueueEnabled: true,
  liveWallpaperEnabled: true,
  customVideoWallpaper: '',
  customVideoName: '',
  savedWallpapers: [],
  activeWallpaperId: '',
  miniDockEdge: 'top',
  miniDockYRatio: 0.35,
  miniAutoHide: true,
  miniHideInFullscreen: false,
  miniWallpaperMode: 'sync',
  miniIslandStyle: 'cinema',
  miniWallpaperId: '',
  miniWallpaperPath: '',
  autostartEnabled: false,
  autostartMode: 'normal',
  uiButtonHighlight: 'off',
  uiFontFamily: 'default',
  uiFontColor: '',
  uiNavColor: '',
  autoCheckUpdates: true,
  discordRpcEnabled: true
};
let uiSettings = { ...previewSettings };
let favIdsSet = new Set();
let cachedTrackIds = new Set();
let cacheStats = { count: 0, totalBytes: 0 };
let _lanSyncActive = false;

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

async function refreshCacheInfo() {
  try {
    const info = await bridge.getCacheInfo?.();
    if (info && Array.isArray(info.ids)) {
      cachedTrackIds = new Set(info.ids.map((id) => String(id)));
      cacheStats = { count: Number(info.count) || info.ids.length, totalBytes: Number(info.totalBytes) || 0 };
      document.querySelectorAll('.track-action.cache-btn').forEach((btn) => {
        const yid = btn.dataset.ytId || '';
        const cached = cachedTrackIds.has(yid);
        btn.classList.toggle('cached', cached);
        btn.title = tr(cached ? 'act_cache_saved' : 'act_cache_save');
      });
      const statsEl = $('#cacheStatsLabel');
      if (statsEl) {
        statsEl.textContent = tr('set_cache_stats', { count: cacheStats.count, size: formatBytes(cacheStats.totalBytes) });
      }
    }
  } catch (_) {}
}

function refreshFavIds() {
  return bridge.getFavorites().then((list) => {
    favIdsSet = new Set((Array.isArray(list) ? list : []).map((t) => t && t.id).filter(Boolean));
    syncPlayerBarTrackActions();
    syncMiniPlayer();
  }).catch(() => {});
}

let _settingsTimer = null;
function debounceSave(s) {
  if (s && typeof s === 'object' && s !== uiSettings) {
    Object.assign(uiSettings, s);
  }
  clearTimeout(_settingsTimer);
  _settingsTimer = setTimeout(() => bridge.saveSettings({ ...uiSettings }), 450);
}

const bridge = window.api || {
  win: () => {},
  searchTracks: async () => [],
  getRelatedTracks: async () => [],
  pickFolder: async () => null,
  scanFolder: async () => [],
  onScanProgress: () => () => {},
  getFavorites: async () => [],
  addFavorite: async () => [],
  removeFavorite: async () => [],
  getPlaylists: async () => [],
  createPlaylist: async () => ({}),
  deletePlaylist: async () => true,
  getPlaylistTracks: async () => [],
  addToPlaylist: async () => [],
  removeFromPlaylist: async () => [],
  getSettings: async () => ({ ...previewSettings }),
  saveSettings: async () => true,
  setOpacity: () => {},
  setGlobalMute: async () => ({ ok: true }),
  onGlobalMute: () => {},
  setGlobalIslandHotkey: async () => ({ ok: true }),
  onGlobalIsland: () => {},
  setGlobalNextHotkey: async () => ({ ok: true }),
  onGlobalNext: () => {},
  setGlobalPrevHotkey: async () => ({ ok: true }),
  onGlobalPrev: () => {},
  getLaunchMode: async () => 'normal',
  getAutostart: async () => ({ enabled: false, mode: 'normal' }),
  setAutostart: async () => false,
  getCacheInfo: async () => ({ ids: [], count: 0, totalBytes: 0 }),
  cacheTrack: async () => ({ ok: false }),
  removeCachedTrack: async () => false,
  clearAudioCache: async () => true,
  startLanSync: async () => ({ ok: false }),
  stopLanSync: async () => true,
  onLanSyncImported: () => {},
  getIslandState: async () => ({ isMini: false, edge: 'top', yRatio: 0.35, expanded: true, autoHide: true }),
  prefetchStream: () => {},
  checkYtDlp: async () => true,
  updateYtDlp: async () => ({ ok: false }),
  checkAppUpdate: async () => ({ ok: false }),
  openExternalUrl: async () => false,
  getStreamInfo: async () => ({ base: 'http://127.0.0.1:3737', token: '' }),
  getLibrary: async () => ({ folders: [], tracks: [] }),
  getMissingLibraryTracks: async () => [],
  removeMissingLibraryTracks: async () => ({ removed: 0, tracks: [] }),
  getPlaybackState: async () => ({ queue: [], currentIndex: -1 }),
  savePlaybackState: async () => true,
  getHistory: async () => [],
  recordHistory: async () => true,
  clearHistory: async () => true,
  removeHistoryTrack: async () => true,
  exportBackup: async () => ({ canceled: true }),
  importBackup: async () => ({ canceled: true }),
  onMediaCommand: () => {},
  pickWallpaperVideo: async () => null,
  pickWallpaperMedia: async () => null,
  setMiniMode: async () => false,
  getMiniMode: async () => false,
  getYouTubeCaptions: async () => ({ ok: false }),
  setIslandConfig: async () => true,
  cycleIslandDock: async () => true,
  islandDragStart: () => {},
  islandDragEnd: () => {},
  onIslandJelly: () => () => {},
  onMiniModeChange: () => {},
  onMiniTransition: () => {},
  onIslandState: () => {}
};

let streamInfoPromise = (bridge.getStreamInfo() || Promise.resolve({ base: 'http://127.0.0.1:3737', token: '' }))
  .catch(() => ({ base: 'http://127.0.0.1:3737', token: '' }));

const _prefetchedStreams = new Map();
function prefetchYtStream(trackOrId) {
  if (!bridge.prefetchStream) return;
  const raw = (trackOrId && typeof trackOrId === 'object') ? trackOrId.id : trackOrId;
  const str = String(raw || '');
  if (!/^yt:[A-Za-z0-9_-]{11}$/.test(str)) return;
  const ytId = str.slice(3);
  if (cachedTrackIds.has(ytId)) return;
  const now = Date.now();
  const prev = _prefetchedStreams.get(ytId) || 0;
  if (now - prev < 10 * 60 * 1000) return;
  if (_prefetchedStreams.size > 200) _prefetchedStreams.clear();
  _prefetchedStreams.set(ytId, now);
  bridge.prefetchStream(ytId);
}

let keybinds = {};
async function loadKeybinds() {
  const s = await bridge.getSettings();
  keybinds = Object.assign({}, defaultKeys, s.keybinds || {});
  syncGlobalMute();
}

function initMintPyDesktop() {
  let savedVol = 30;
  try {
    const v = localStorage.getItem('mintpy-volume');
    if (v !== null && !isNaN(Number(v))) savedVol = Math.max(0, Math.min(100, Number(v)));
  } catch (_) {}
  volPercent = savedVol;
  audio.volume = isMuted ? 0 : volPercent / 100;
  volFill.style.width = volPercent + '%';

  window.MintPyI18n?.setLang(uiSettings.language || 'ru');
  setupAudio();
  setupDesktopMediaSession();
  bindUI();
  renderView('home');
  loadAndApplySettings().then(() => scheduleStartupUpdateCheck());
  loadKeybinds();
  refreshFavIds();
  refreshCacheInfo();
  restorePlaybackQueue();

  if (bridge.onLanSyncImported) {
    bridge.onLanSyncImported(async () => {
      try {
        await loadAndApplySettings();
        await refreshFavIds();
        await restorePlaybackQueue();
        renderView(currentView);
        showToast(tr('set_lansync_imported'), 'success');
      } catch (_) {}
    });
  }

  bridge.onMediaCommand((command) => {
    if (command === 'play-pause') togglePlay();
    else if (command === 'next-track') nextTrack();
    else if (command === 'prev-track') prevTrack();
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', async () => {
    const settings = await bridge.getSettings();
    if ((settings.appearance || 'system') === 'system') applySettings(settings);
  });

  if (bridge.onGlobalMute) bridge.onGlobalMute(() => toggleMute());
  if (bridge.onGlobalIsland) bridge.onGlobalIsland(() => toggleIslandMode());
  if (bridge.onGlobalNext) bridge.onGlobalNext(() => nextTrack());
  if (bridge.onGlobalPrev) bridge.onGlobalPrev(() => prevTrack());

  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (isModifierKeyEvent(e)) return;
    const key = eventToBindKey(e);
    if (!key) return;
    const normKey = normalizeKey(key);
    const act = Object.entries(keybinds).find(([, k]) => normalizeKey(k) === normKey)?.[0];
    if (!act) return;
    e.preventDefault();
    if (act === 'play-pause' && currentTrack && audio.src) togglePlay();
    if (act === 'seek-forward' && isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
    if (act === 'seek-back' && isFinite(audio.duration)) audio.currentTime = Math.max(0, audio.currentTime - 5);
    if (act === 'vol-up') { volPercent = Math.min(100, volPercent + 5); applyVol(); }
    if (act === 'vol-down') { volPercent = Math.max(0, volPercent - 5); applyVol(); }
    if (act === 'mute-toggle') toggleMute();
    if (act === 'toggle-island') toggleIslandMode();
    if (act === 'next-track') nextTrack();
    if (act === 'prev-track') prevTrack();
  });

  if (bridge.onScanProgress) {
    bridge.onScanProgress((msg) => {
      const el = $('#localList');
      if (el) {
        const box = document.createElement('div');
        box.className = 'empty';
        box.textContent = String(msg || '');
        el.replaceChildren(box);
      }
    });
  }
}

const CYRILLIC_TO_LATIN = {
  'й': 'Q', 'ц': 'W', 'у': 'E', 'к': 'R', 'е': 'T', 'н': 'Y', 'г': 'U', 'ш': 'I', 'щ': 'O', 'з': 'P', 'х': '[', 'ъ': ']',
  'ф': 'A', 'ы': 'S', 'в': 'D', 'а': 'F', 'п': 'G', 'р': 'H', 'о': 'J', 'л': 'K', 'д': 'L', 'ж': ';', 'э': "'",
  'я': 'Z', 'ч': 'X', 'с': 'C', 'м': 'V', 'и': 'B', 'т': 'N', 'ь': 'M', 'б': ',', 'ю': '.', 'ё': '`'
};

const CODE_TO_BIND_KEY = {
  Space: 'Space',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  MediaTrackNext: 'MediaNextTrack',
  MediaTrackPrevious: 'MediaPrevTrack',
  MediaPlayPause: 'MediaPlayPause',
  MediaStop: 'MediaStop',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Home: 'Home',
  End: 'End',
  Insert: 'Insert',
  Delete: 'Delete',
  Tab: 'Tab',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Backspace: 'Backspace'
};

function isModifierKeyEvent(e) {
  if (!e) return true;
  if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(e.key)) return true;
  if (/^(Control|Alt|Shift|Meta)(Left|Right)$/.test(e.code || '')) return true;
  return false;
}

function eventToBindKey(e) {
  if (!e) return '';
  const parts = [];
  if (e.ctrlKey) parts.push('Control');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Super');

  const code = String(e.code || '');
  let base = '';
  if (/^Key([A-Z])$/.test(code)) {
    base = code.slice(3);
  } else if (/^Digit([0-9])$/.test(code)) {
    base = code.slice(5);
  } else if (/^Numpad([0-9])$/.test(code)) {
    base = code;
  } else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
    base = code;
  } else if (CODE_TO_BIND_KEY[code]) {
    base = CODE_TO_BIND_KEY[code];
  } else if (e.key === ' ') {
    base = 'Space';
  } else {
    const rawKey = String(e.key || '');
    const low = rawKey.toLowerCase();
    if (CYRILLIC_TO_LATIN[low]) base = CYRILLIC_TO_LATIN[low];
    else if (rawKey.length === 1) base = rawKey.toUpperCase();
    else base = rawKey;
  }

  return base ? [...parts, base].join('+') : '';
}

function normalizeKey(k) {
  if (!k || typeof k !== 'string') return '';
  return k.split('+').map((raw) => {
    let tok = raw.trim().replace(/\bKey([A-Za-z0-9])\b/g, '$1');
    const low = tok.toLowerCase();
    if (low === 'ctrl' || low === 'control') return 'Control';
    if (low === 'alt') return 'Alt';
    if (low === 'shift') return 'Shift';
    if (low === 'super' || low === 'meta') return 'Super';
    if (low === 'space') return 'Space';
    if (low === 'mediatracknext' || low === 'medianexttrack') return 'MediaNextTrack';
    if (low === 'mediatrackprevious' || low === 'mediaprevtrack') return 'MediaPrevTrack';
    if (CYRILLIC_TO_LATIN[low]) return CYRILLIC_TO_LATIN[low];
    if (tok.length === 1) return tok.toUpperCase();
    return tok;
  }).filter(Boolean).join('+');
}

const defaultKeys = {
  'play-pause': 'Space',
  'seek-forward': 'ArrowRight',
  'seek-back': 'ArrowLeft',
  'vol-up': 'ArrowUp',
  'vol-down': 'ArrowDown',
  'mute-toggle': 'Alt+M',
  'toggle-island': 'Alt+I',
  'next-track': 'MediaNextTrack',
  'prev-track': 'MediaPrevTrack'
};

async function toggleIslandMode() {
  try {
    const isMini = Boolean(await bridge.getMiniMode?.());
    await bridge.setMiniMode?.(!isMini, {
      edge: uiSettings.miniDockEdge || 'top',
      yRatio: typeof uiSettings.miniDockYRatio === 'number' ? uiSettings.miniDockYRatio : 0.35,
      autoHide: uiSettings.miniAutoHide !== false,
      hideInFullscreen: uiSettings.miniHideInFullscreen === true,
      islandStyle: uiSettings.miniIslandStyle === 'vinyl' ? 'vinyl' : 'cinema'
    });
  } catch (_) {}
}

// Keybind registration & global hotkey listeners are wired inside initMintPyDesktop().

function toggleMute() {
  isMuted = !isMuted;
  applyVol();
  const vb = $('#volBar');
  if (vb) {
    vb.classList.toggle('muted', isMuted);
    vb.title = isMuted ? 'Muted' : '';
  }
  showToast(window.__stylePhrases ? (isMuted ? window.__stylePhrases.mute[0] : window.__stylePhrases.mute[1]) : (isMuted ? 'Muted' : 'Unmuted'), 'info');
}

// Scan progress listener is wired inside initMintPyDesktop().

// ==================== WINDOWS 11 SMTC MEDIA SESSION ====================
let _lastSmTcPosSync = 0;
function setupDesktopMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const handlers = [
    ['play', () => { if (!isPlaying) togglePlay(); }],
    ['pause', () => { if (isPlaying) togglePlay(); }],
    ['previoustrack', () => prevTrack()],
    ['nexttrack', () => nextTrack()],
    ['seekto', (d) => {
      if (d && Number.isFinite(d.seekTime) && audio.duration && isFinite(audio.duration)) {
        audio.currentTime = Math.max(0, Math.min(audio.duration, d.seekTime));
        updateTimelineUI(true);
      }
    }],
    ['seekforward', (d) => {
      if (audio.duration && isFinite(audio.duration)) {
        const off = d && Number.isFinite(d.seekOffset) ? d.seekOffset : 10;
        audio.currentTime = Math.min(audio.duration, (audio.currentTime || 0) + off);
        updateTimelineUI(true);
      }
    }],
    ['seekbackward', (d) => {
      if (audio.duration && isFinite(audio.duration)) {
        const off = d && Number.isFinite(d.seekOffset) ? Math.abs(d.seekOffset) : 10;
        audio.currentTime = Math.max(0, (audio.currentTime || 0) - off);
        updateTimelineUI(true);
      }
    }]
  ];
  for (const [action, fn] of handlers) {
    try { navigator.mediaSession.setActionHandler(action, fn); } catch (_) {}
  }
}

function syncDesktopMediaSession(forcePos = false) {
  if (!('mediaSession' in navigator)) return;
  try {
    if (!currentTrack) {
      navigator.mediaSession.playbackState = 'none';
      return;
    }
    const artUrl = (currentTrack.artwork && /^https?:\/\//i.test(currentTrack.artwork))
      ? currentTrack.artwork
      : new URL('../assets/mintpy-logo.png', window.location.href).href;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title || 'MintPy',
      artist: currentTrack.artist || '',
      album: currentTrack.album || 'MintPy',
      artwork: [{ src: artUrl, sizes: '512x512', type: 'image/png' }]
    });
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    const now = Date.now();
    if ((forcePos || now - _lastSmTcPosSync > 4000) && audio.duration && isFinite(audio.duration) && navigator.mediaSession.setPositionState) {
      _lastSmTcPosSync = now;
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate || 1,
        position: Math.max(0, Math.min(audio.duration, audio.currentTime || 0))
      });
    }
  } catch (_) {}
}

// ==================== WEBAUDIO + 10-BAND EQUALIZER ====================
function connectDeck(deck) {
  const source = audioCtx.createMediaElementSource(deck);
  let filters;
  if (window.MintPyEQ && typeof window.MintPyEQ.createFilterChain === 'function') {
    filters = window.MintPyEQ.createFilterChain(audioCtx);
  } else {
    const low = audioCtx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 250;
    const mid = audioCtx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8;
    const high = audioCtx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 4000;
    low.connect(mid); mid.connect(high);
    filters = [low, mid, high];
  }
  const deckGain = audioCtx.createGain();
  deckGain.gain.value = deck === audio ? 1 : 0;
  source.connect(filters[0]);
  filters[filters.length - 1].connect(deckGain);
  deckGain.connect(gainNode);
  deckGain.connect(analyser);
  deckNodes.set(deck, { gain: deckGain, filters });
}

function setupAudio() {
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    gainNode = audioCtx.createGain();
    const initialVol = isMuted ? 0 : volPercent / 100;
    gainNode.gain.setValueAtTime(initialVol * normalizerGain, audioCtx.currentTime);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    gainNode.connect(audioCtx.destination);
    const silentTap = audioCtx.createGain();
    silentTap.gain.value = 0;
    analyser.connect(silentTap);
    silentTap.connect(audioCtx.destination);
    connectDeck(deckA);
    connectDeck(deckB);
  } catch (e) { console.warn('WebAudio init failed:', e); }

  for (const deck of [deckA, deckB]) {
    deck.crossOrigin = 'anonymous';
    deck.volume = isMuted ? 0 : volPercent / 100;
    deck.ontimeupdate = () => {
      if (deck !== audio) return;
      updateTimelineUI();
      checkAndPreloadNextTrack();
      maybeCrossfade();
      window.mintpyLyrics?.onTimeUpdate?.(audio.currentTime || 0);
    };
    deck.onloadedmetadata = () => { if (deck === audio) updateTimelineUI(true); };
    deck.ondurationchange = () => { if (deck === audio) updateTimelineUI(true); };
    deck.onplay = () => {
      if (deck !== audio) return;
      consecutiveFailures = 0;
      isPlaying = true;
      recordTrackPlay(currentTrack);
      updateUI();
    };
    deck.onpause = () => { if (deck === audio) { isPlaying = false; updateUI(); } };
    deck.onended = () => {
      if (deck !== audio) return;
      if (window.mintpySleepTimer?.onTrackEnded?.()) return;
      if (crossfadePromise) {
        const pending = crossfadePromise;
        pending.finally(() => {
          if (deck === audio && deck.ended) {
            handleTrackEnded();
          }
        });
        return;
      }
      handleTrackEnded();
    };
    deck.onerror = () => {
      if (deck !== audio) return;
      console.error('Audio error:', deck.error?.message || 'unknown');
      isPlaying = false;
      updateUI();
      if (currentTrack?.source === 'youtube' && queue.length > 1 && consecutiveFailures < 3) {
        consecutiveFailures++;
        showError('Трек недоступен, пропускаем: ' + (currentTrack.title || 'unknown'));
        setTimeout(() => nextTrack(), 800);
      } else {
        showError('Ошибка воспроизведения: ' + (currentTrack?.title || deck.error?.message || 'Unknown error'));
      }
    };
  }
  applyVol(false);
  applyAudioSettings(uiSettings);
  if (normalizeTimer) clearInterval(normalizeTimer);
  normalizeTimer = setInterval(updateNormalizer, 250);
}

function applyAudioSettings(settings) {
  if (!audioCtx) return;
  const gains10 = window.MintPyEQ
    ? window.MintPyEQ.normalizeBands10(settings)
    : [settings?.eqBands?.low || 0, settings?.eqBands?.mid || 0, settings?.eqBands?.high || 0];
  deckNodes.forEach((nodes) => {
    nodes.filters.forEach((filter, index) => {
      const val = Number(gains10[index]) || 0;
      filter.gain.setTargetAtTime(val, audioCtx.currentTime, 0.04);
    });
  });
  applyVol(false);
}

let normalizerBuf = null;
function updateNormalizer() {
  if (!analyser || !audioCtx || !uiSettings.volumeNormalize || !isPlaying) {
    normalizerGain += (1 - normalizerGain) * 0.12;
    applyVol(false);
    return;
  }
  if (!normalizerBuf || normalizerBuf.length !== analyser.fftSize) {
    normalizerBuf = new Float32Array(analyser.fftSize);
  }
  analyser.getFloatTimeDomainData(normalizerBuf);
  let sum = 0;
  for (let i = 0; i < normalizerBuf.length; i++) {
    const s = normalizerBuf[i];
    sum += s * s;
  }
  const rms = Math.sqrt(sum / normalizerBuf.length);
  const target = rms > 0.008 ? Math.max(0.65, Math.min(2.2, 0.18 / rms)) : 1;
  normalizerGain += (target - normalizerGain) * 0.08;
  applyVol(false);
}

let lastAnimatedTrackId = null;
let lastPlayBtnState = null;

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

function closeModalSmooth(el) {
  if (!el || el.classList.contains('closing')) return;
  el.classList.add('closing');
  setTimeout(() => el.remove(), 190);
}

function showToast(msg, type = 'error', useHtml = false) {
  const colors = { error: 'rgba(185, 28, 28, 0.92)', success: 'rgba(46, 125, 50, 0.92)', info: 'rgba(42, 52, 58, 0.9)' };
  const bg = colors[type] || colors.error;
  if (type === 'error') console.error(msg); else console.log(msg);
  if (document.body && document.body.classList.contains('mini-mode')) return;
  const el = document.createElement('div');
  el.className = 'mp-toast';
  el.style.background = bg;
  if (useHtml) el.innerHTML = msg;
  else el.textContent = msg;
  document.body.appendChild(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));
  setTimeout(() => {
    el.classList.remove('show');
    el.classList.add('hide');
    setTimeout(() => el.remove(), 280);
  }, 3800);
}
function showError(msg, useHtml) { showToast(msg, 'error', useHtml); }

async function trackStreamUrl(track) {
  if (track.directUrl) return track.directUrl;
  if (bridge.getTrackAudioUrl) {
    const url = await bridge.getTrackAudioUrl(track);
    if (url) return url;
  }
  const streamInfo = await streamInfoPromise;
  if (track.source === 'local') return streamInfo.base + '/local?path=' + encodeURIComponent(track.filepath) + '&t=' + streamInfo.token;
  const videoId = String(track.id || '').replace(/^yt:/, '');
  return streamInfo.base + '/youtube?v=' + encodeURIComponent(videoId) + '&t=' + streamInfo.token;
}

async function loadDeck(deck, track) {
  deck.pause();
  deck.removeAttribute('src');
  deck.load();
  deck.loop = false;
  const url = await trackStreamUrl(track);
  if (!url) throw new Error('No stream URL');
  deck.src = url;
}

let preloadedTrack = null, preloadPromise = null;

function resetSpareDeck() {
  const nodes = deckNodes.get(spareAudio);
  if (nodes && audioCtx) {
    nodes.gain.gain.cancelScheduledValues(audioCtx.currentTime);
    nodes.gain.gain.setValueAtTime(0, audioCtx.currentTime);
  }
  spareAudio.pause();
  spareAudio.removeAttribute('src');
  spareAudio.load();
  preloadedTrack = null;
  preloadPromise = null;
}

function cancelCrossfade() {
  crossfadeToken++;
  crossfadePreparing = false;
  crossfadePromise = null;
  resetSpareDeck();
}

function invalidateStalePreload() {
  if (!preloadedTrack && !spareAudio.src) return;
  if (repeatMode === 'one') {
    resetSpareDeck();
    return;
  }
  let expectedIdx = -1;
  if (currentIndex + 1 < queue.length) expectedIdx = currentIndex + 1;
  else if (repeatMode === 'all' && queue.length > 1) expectedIdx = 0;
  const expected = expectedIdx >= 0 ? queue[expectedIdx] : null;
  if (!expected || !preloadedTrack || expected.id !== preloadedTrack.id) {
    resetSpareDeck();
  }
}

async function checkAndPreloadNextTrack() {
  if (repeatMode === 'one') return;
  if (!isPlaying || !audio.duration || !Number.isFinite(audio.duration) || currentIndex < 0) return;
  const remaining = audio.duration - audio.currentTime;

  if (currentTrack && trackReportedFinishId !== currentTrack.id && audio.duration >= 35 && (audio.currentTime / audio.duration) >= 0.7) {
    trackReportedFinishId = currentTrack.id;
    window.MintPyUtils?.recordTrackFeedback?.(currentTrack, 'finish');
  }

  if (repeatMode === 'off' && currentIndex + 1 >= queue.length && remaining <= 25) {
    await maybeAutoQueueRecommended();
  }

  if (!queue.length) return;
  let nextIndex = -1;
  if (currentIndex + 1 < queue.length) nextIndex = currentIndex + 1;
  else if (repeatMode === 'all' && queue.length > 1) nextIndex = 0;
  if (nextIndex < 0) return;

  const nextTrackData = queue[nextIndex];
  if (!nextTrackData || !nextTrackData.id) return;

  if (preloadedTrack && preloadedTrack.id === nextTrackData.id && spareAudio.src) return;
  if (preloadPromise) return;

  preloadedTrack = nextTrackData;
  const targetDeck = spareAudio;
  preloadPromise = (async () => {
    try {
      if (nextTrackData.id && String(nextTrackData.id).startsWith('yt:ytsearch:') && bridge.resolveSearchTrack) {
        try {
          const res = await bridge.resolveSearchTrack(nextTrackData);
          if (res && res.id) {
            nextTrackData.id = res.id;
            if (res.duration) nextTrackData.duration = res.duration;
            const curArt = String(nextTrackData.artwork || '');
            if (res.artwork && (!curArt || curArt.includes('scdn.co/') || curArt.includes('spotifycdn.com/'))) {
              nextTrackData.artwork = res.artwork;
            }
            persistPlaybackQueue();
          }
        } catch (_) {}
      }
      const url = await trackStreamUrl(nextTrackData);
      if (!url || preloadedTrack?.id !== nextTrackData.id) return;
      if (targetDeck.src !== url) {
        targetDeck.pause();
        targetDeck.removeAttribute('src');
        targetDeck.load();
        targetDeck.preload = 'auto';
        targetDeck.src = url;
        targetDeck.load();
      }
      const nodes = deckNodes.get(targetDeck);
      if (nodes && audioCtx) {
        nodes.gain.gain.cancelScheduledValues(audioCtx.currentTime);
        nodes.gain.gain.setValueAtTime(0, audioCtx.currentTime);
      }
      targetDeck.volume = isMuted ? 0 : volPercent / 100;
    } catch (err) {
      console.warn('Preload notice:', err.message);
      if (preloadedTrack?.id === nextTrackData.id) preloadedTrack = null;
    } finally {
      preloadPromise = null;
    }
  })();
}

async function maybeCrossfade() {
  if (repeatMode === 'one') return;
  const seconds = Number(uiSettings.crossfadeSeconds ?? 5);
  if (seconds <= 0) return;
  if (crossfadePreparing || crossfadeAttemptTrackId === currentTrack?.id || !isPlaying || !audio.duration || !Number.isFinite(audio.duration) || currentIndex < 0 || !queue.length) return;
  let nextIndex = -1;
  if (currentIndex + 1 < queue.length) nextIndex = currentIndex + 1;
  else if (repeatMode === 'all' && queue.length > 1) nextIndex = 0;
  if (nextIndex < 0) return;
  const remaining = audio.duration - audio.currentTime;
  if (remaining > seconds) return;

  crossfadePreparing = true;
  crossfadeAttemptTrackId = currentTrack?.id || null;
  const token = crossfadeToken;
  const from = audio, to = spareAudio, fromIndex = currentIndex, nextTrackData = queue[nextIndex];

  crossfadePromise = (async () => {
    try {
      if (!to.src || preloadedTrack?.id !== nextTrackData.id) {
        if (preloadPromise) await preloadPromise;
        if (!to.src || preloadedTrack?.id !== nextTrackData.id) {
          await loadDeck(to, nextTrackData);
        }
      }
      if (token !== crossfadeToken || audio !== from || currentIndex !== fromIndex) return;
      if (audioCtx?.state === 'suspended') await audioCtx.resume();

      const oldNodes = deckNodes.get(from), newNodes = deckNodes.get(to);
      const now = audioCtx?.currentTime || 0;
      if (newNodes && audioCtx) {
        newNodes.gain.gain.cancelScheduledValues(now);
        newNodes.gain.gain.setValueAtTime(0, now);
      }
      to.volume = isMuted ? 0 : volPercent / 100;

      await to.play();
      if (token !== crossfadeToken || audio !== from || currentIndex !== fromIndex) { to.pause(); return; }

      const actualRemaining = Number.isFinite(from.duration) ? Math.max(0.5, from.duration - from.currentTime) : seconds;
      const nextDuration = Number.isFinite(to.duration) ? Math.max(0.5, to.duration) : seconds;
      const fade = Math.min(seconds, actualRemaining, nextDuration);

      const fadeNow = audioCtx?.currentTime || 0;
      if (oldNodes && newNodes && audioCtx) {
        oldNodes.gain.gain.cancelScheduledValues(fadeNow);
        newNodes.gain.gain.cancelScheduledValues(fadeNow);
        oldNodes.gain.gain.setValueAtTime(oldNodes.gain.gain.value, fadeNow);
        newNodes.gain.gain.setValueAtTime(0, fadeNow);
        oldNodes.gain.gain.linearRampToValueAtTime(0, fadeNow + fade);
        newNodes.gain.gain.linearRampToValueAtTime(1, fadeNow + fade);
      }

      audio = to;
      spareAudio = from;
      currentIndex = nextIndex;
      currentTrack = nextTrackData;
      preloadedTrack = null;
      crossfadeAttemptTrackId = null;
      isPlaying = true;
      crossfadePreparing = false;
      crossfadePromise = null;

      persistPlaybackQueue();
      recordTrackPlay(currentTrack);
      updateUI();

      setTimeout(() => { checkAndPreloadNextTrack(); }, 1200);

      setTimeout(() => {
        if (spareAudio === from) {
          from.pause();
          from.removeAttribute('src');
          from.load();
          if (oldNodes && audioCtx) {
            oldNodes.gain.gain.cancelScheduledValues(audioCtx.currentTime);
            oldNodes.gain.gain.setValueAtTime(0, audioCtx.currentTime);
          }
        }
      }, fade * 1000 + 150);
    } catch (error) {
      console.warn('Seamless crossfade fallback:', error.message);
      if (to !== audio) { to.pause(); to.removeAttribute('src'); to.load(); }
    } finally {
      if (token === crossfadeToken) {
        crossfadePreparing = false;
        crossfadePromise = null;
      }
    }
  })();
}

function persistPlaybackQueue() {
  return bridge.savePlaybackState({ queue, currentIndex }).catch((error) => console.error('Queue save failed:', error));
}

function restorePlaybackQueue() {
  return bridge.getPlaybackState().then((state) => {
    if (!state || !Array.isArray(state.queue)) return;
    queue = state.queue;
    currentIndex = Number.isInteger(state.currentIndex) ? state.currentIndex : -1;
    currentTrack = currentIndex >= 0 ? queue[currentIndex] || null : null;
    isPlaying = false;
    renderQueue();
    updateUI();
    if (currentTrack && currentView === 'home') renderHome();
  }).catch((error) => console.error('Queue restore failed:', error));
}

function recordTrackPlay(track) {
  if (!track) return;
  const now = Date.now();
  if (lastHistoryTrackId === track.id && now - lastHistoryAt < 30000) return;
  lastHistoryTrackId = track.id;
  lastHistoryAt = now;
  window._smartRecommendations = null;
  bridge.recordHistory(track).catch((error) => console.error('History save failed:', error));
}

let trackReportedFinishId = '';

async function playTrack(track, index, newQueue = null, opts = {}) {
  if (currentTrack && track && currentTrack.id !== track.id && audio && Number.isFinite(audio.duration) && audio.duration >= 35 && audio.currentTime >= 1.5 && audio.currentTime < 15) {
    window.MintPyUtils?.recordTrackFeedback?.(currentTrack, 'skip');
  }
  trackReportedFinishId = '';
  cancelCrossfade();
  crossfadeAttemptTrackId = null;
  if (newQueue) queue = [...newQueue];
  currentIndex = index;
  currentTrack = track;
  isPlaying = false;
  const nodes = deckNodes.get(audio);
  if (nodes && audioCtx) {
    nodes.gain.gain.cancelScheduledValues(audioCtx.currentTime);
    nodes.gain.gain.setValueAtTime(1, audioCtx.currentTime);
  }
  updateUI();
  persistPlaybackQueue();
  try {
    if (track && track.id && String(track.id).startsWith('yt:ytsearch:') && bridge.resolveSearchTrack) {
      try {
        const resolved = await bridge.resolveSearchTrack(track);
        if (resolved && resolved.id) {
          track.id = resolved.id;
          if (resolved.duration) track.duration = resolved.duration;
          const curArt = String(track.artwork || '');
          if (resolved.artwork && (!curArt || curArt.includes('scdn.co/') || curArt.includes('spotifycdn.com/'))) {
            track.artwork = resolved.artwork;
          }
          persistPlaybackQueue();
        }
      } catch (err) {
        console.warn('Background search resolution notice:', err);
      }
    }
    await loadDeck(audio, track);
    if (audioCtx?.state === 'suspended') await audioCtx.resume();
    await audio.play();
    updateUI();
    window.mintpyLyrics?.onTrackChange?.(track);
    preResolveUpcomingTracks();
    setTimeout(checkAndPreloadNextTrack, 1500);
  } catch (error) {
    console.error('Play error:', error);
    if (error.name === 'AbortError') return;
    if (!opts?.isMirrorRetry && track && track.title && track.source !== 'local' && bridge.resolveSearchTrack) {
      const failedId = String(track.id || '').startsWith('yt:') ? String(track.id) : '';
      try {
        const mirror = await bridge.resolveSearchTrack({ ...track, excludeIds: failedId ? [failedId] : [] });
        if (mirror && mirror.id && mirror.id !== failedId) {
          track.id = mirror.id;
          if (mirror.duration) track.duration = mirror.duration;
          const curArt = String(track.artwork || '');
          if (mirror.artwork && (!curArt || curArt.includes('scdn.co/') || curArt.includes('spotifycdn.com/'))) {
            track.artwork = mirror.artwork;
          }
          persistPlaybackQueue();
          return playTrack(track, index, null, { isMirrorRetry: true });
        }
      } catch (_) {}
    }
    showError('Ошибка воспроизведения: ' + (track.title || 'unknown'));
    isPlaying = false;
    updateUI();
  }
}

let preResolveRunning = false;
async function preResolveUpcomingTracks() {
  if (preResolveRunning) return;
  preResolveRunning = true;
  try {
    for (let i = currentIndex + 1; i < Math.min(queue.length, currentIndex + 5); i++) {
      const t = queue[i];
      if (t && t.id && String(t.id).startsWith('yt:ytsearch:') && bridge.resolveSearchTrack) {
        try {
          const res = await bridge.resolveSearchTrack(t);
          if (res && res.id) {
            t.id = res.id;
            if (res.duration) t.duration = res.duration;
            const curArt = String(t.artwork || '');
            if (res.artwork && (!curArt || curArt.includes('scdn.co/') || curArt.includes('spotifycdn.com/'))) {
              t.artwork = res.artwork;
            }
            persistPlaybackQueue();
          }
        } catch (_) {}
      }
      if (i <= currentIndex + 3) {
        prefetchYtStream(t);
      }
    }
  } finally {
    preResolveRunning = false;
  }
}

async function playCurrent() {
  if (!currentTrack) return;
  cancelCrossfade();
  await playTrack(currentTrack, currentIndex);
}

function togglePlay() {
  if (!audio.src && currentTrack) return playTrack(currentTrack, currentIndex);
  if (!audio.src && queue.length) return playTrack(queue[0], 0);
  if (!audio.src) return;
  isPlaying ? audio.pause() : audio.play().catch((error) => showError('Playback failed: ' + error.message));
}

function nextTrack() {
  if (!queue.length) return;
  window.mintpyFX?.setTrackDirection?.(1);
  currentIndex = (currentIndex + 1) % queue.length;
  playTrack(queue[currentIndex], currentIndex);
}

function prevTrack() {
  if (!queue.length) return;
  window.mintpyFX?.setTrackDirection?.(-1);
  currentIndex = (currentIndex - 1 + queue.length) % queue.length;
  playTrack(queue[currentIndex], currentIndex);
}

function playNextTrack(track) {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  let insertAt = Math.max(0, currentIndex + 1);
  const existing = queue.findIndex((item) => item.id === track.id);
  if (existing >= 0) {
    queue.splice(existing, 1);
    if (existing < currentIndex) currentIndex--;
    if (existing < insertAt) insertAt--;
  }
  queue.splice(insertAt, 0, track);
  if (currentIndex < 0) currentIndex = -1;
  invalidateStalePreload();
  persistPlaybackQueue();
  renderQueue();
  showToast(tr('play_next_toast'), 'info');
}

function changeQueueItem(index, direction) {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  const target = index + direction;
  if (index <= currentIndex || target <= currentIndex || target < 0 || target >= queue.length) return;
  [queue[index], queue[target]] = [queue[target], queue[index]];
  invalidateStalePreload();
  persistPlaybackQueue();
  renderQueue({ skipEnter: true, settledIndex: target });
}

function moveQueueItem(fromIdx, toIdx) {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  if (fromIdx === toIdx || fromIdx <= currentIndex || toIdx <= currentIndex) return;
  if (fromIdx < 0 || fromIdx >= queue.length || toIdx < 0 || toIdx >= queue.length) return;
  const [moved] = queue.splice(fromIdx, 1);
  queue.splice(toIdx, 0, moved);
  invalidateStalePreload();
  persistPlaybackQueue();
  renderQueue({ skipEnter: true, settledIndex: toIdx });
}

function removeQueueItem(index) {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  if (index <= currentIndex || index < 0 || index >= queue.length) return;
  queue.splice(index, 1);
  invalidateStalePreload();
  persistPlaybackQueue();
  renderQueue();
}

function clearUpcomingQueue() {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  if (currentTrack && currentIndex >= 0) {
    queue = queue.slice(0, currentIndex + 1);
  } else {
    queue = [];
    currentIndex = -1;
  }
  invalidateStalePreload();
  persistPlaybackQueue();
  renderQueue();
}

function getEventX(e) {
  if (e.touches && e.touches.length) return e.touches[0].clientX;
  if (e.changedTouches && e.changedTouches.length) return e.changedTouches[0].clientX;
  return e.clientX || 0;
}

function seek(e) {
  if (!audio.duration || !isFinite(audio.duration)) return;
  const r = seekBar.getBoundingClientRect();
  const x = getEventX(e);
  const ratio = Math.max(0, Math.min(1, (x - r.left) / r.width));
  audio.currentTime = ratio * audio.duration;
  updateTimelineUI(true);
}

let volDragging = false, seekDragging = false;
function calcVol(e) {
  const r = volBar.getBoundingClientRect();
  const x = getEventX(e);
  return Math.max(0, Math.min(100, ((x - r.left) / r.width) * 100));
}

function applyVol(persist = true) {
  const gain = (isMuted ? 0 : volPercent / 100) * normalizerGain;
  if (gainNode && audioCtx) gainNode.gain.setTargetAtTime(gain, audioCtx.currentTime, 0.035);
  deckA.volume = isMuted ? 0 : volPercent / 100;
  deckB.volume = deckA.volume;
  volFill.style.width = (isMuted ? 0 : volPercent) + '%';
  if (persist) {
    try { localStorage.setItem('mintpy-volume', String(volPercent)); } catch (_) {}
    if (typeof debounceSave === 'function') debounceSave({ ...uiSettings, volume: volPercent });
  }
  syncMiniPlayer();
}
function setVol(e) { volPercent = calcVol(e); applyVol(); }

let originalQueue = [];
function toggleShuffle() {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  isShuffle = !isShuffle;
  shuffleBtn.classList.toggle('active', isShuffle);
  if (isShuffle) {
    originalQueue = [...queue];
    shuffleQueue();
  } else if (originalQueue.length) {
    queue = [...originalQueue];
    originalQueue = [];
    const idx = currentTrack ? queue.findIndex((t) => t.id === currentTrack.id) : -1;
    currentIndex = idx;
  }
  invalidateStalePreload();
  persistPlaybackQueue();
  renderQueue();
}

function handleTrackEnded() {
  if (currentTrack && trackReportedFinishId !== currentTrack.id && audio && Number.isFinite(audio.duration) && audio.duration >= 20) {
    trackReportedFinishId = currentTrack.id;
    window.MintPyUtils?.recordTrackFeedback?.(currentTrack, 'finish');
  }
  if (!queue.length) {
    isPlaying = false;
    updateUI();
    return;
  }
  if (repeatMode === 'one') {
    playCurrent();
    return;
  }
  if (repeatMode === 'all') {
    window.mintpyFX?.setTrackDirection?.(1);
    currentIndex = (currentIndex + 1) % queue.length;
    playTrack(queue[currentIndex], currentIndex);
    return;
  }
  if (currentIndex + 1 < queue.length) {
    window.mintpyFX?.setTrackDirection?.(1);
    currentIndex++;
    playTrack(queue[currentIndex], currentIndex);
    return;
  }
  if (uiSettings.smartQueueEnabled !== false) {
    const prevLen = queue.length;
    maybeAutoQueueRecommended().then(() => {
      if (queue.length > prevLen) {
        window.mintpyFX?.setTrackDirection?.(1);
        currentIndex = prevLen;
        playTrack(queue[currentIndex], currentIndex);
      } else {
        isPlaying = false;
        updateUI();
      }
    }).catch(() => {
      isPlaying = false;
      updateUI();
    });
    return;
  }
  isPlaying = false;
  updateUI();
}

function syncRepeatBtnUI() {
  if (!repeatBtn) return;
  repeatBtn.classList.toggle('active', repeatMode !== 'off');
  repeatBtn.classList.toggle('repeat-all', repeatMode === 'all');
  repeatBtn.classList.toggle('repeat-one', repeatMode === 'one');
  repeatBtn.innerHTML = icon(repeatMode === 'one' ? 'repeat-one' : 'repeat');
  repeatBtn.title = tr('repeat_' + repeatMode);
  if (audio) audio.loop = false;
  if (spareAudio) spareAudio.loop = false;
}

function syncPlayerBarTrackActions() {
  const hasTrack = Boolean(currentTrack && currentTrack.id);
  const isFaved = hasTrack && favIdsSet.has(currentTrack.id);
  if (npFavBtn) {
    npFavBtn.disabled = !hasTrack;
    npFavBtn.classList.toggle('active', isFaved);
    npFavBtn.classList.toggle('faved', isFaved);
    npFavBtn.innerHTML = icon(isFaved ? 'heart' : 'heart-o');
    npFavBtn.title = tr('act_fav');
  }
  if (npPlaylistBtn) {
    npPlaylistBtn.disabled = !hasTrack;
    npPlaylistBtn.title = tr('act_add_pl');
  }
}

function toggleRepeat() {
  if (repeatMode === 'off') repeatMode = 'all';
  else if (repeatMode === 'all') repeatMode = 'one';
  else repeatMode = 'off';
  try { localStorage.setItem('mintpy-repeat-mode', repeatMode); } catch (_) {}
  syncRepeatBtnUI();
  showToast(tr('repeat_' + repeatMode), 'info');
}

function shuffleQueue() {
  const current = currentIndex >= 0 ? queue[currentIndex] : null;
  const rest = queue.filter((_, i) => i !== currentIndex);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  queue = current ? [current, ...rest] : rest;
  currentIndex = current ? 0 : -1;
}

function bindUI() {
  $$('.nav-btn[data-view]').forEach((b) => {
    b.onclick = () => {
      setActive(b);
      renderView(b.dataset.view);
    };
  });
  playBtn.onclick = togglePlay;
  $('#prevBtn').onclick = prevTrack;
  $('#nextBtn').onclick = nextTrack;
  const bottomVinyl = $('.art-container');
  if (bottomVinyl) bottomVinyl.onclick = () => togglePlay();
  shuffleBtn.onclick = toggleShuffle;
  repeatBtn.onclick = toggleRepeat;
  syncRepeatBtnUI();
  if (npFavBtn) npFavBtn.onclick = toggleCurrentFavorite;
  if (npPlaylistBtn) npPlaylistBtn.onclick = () => { if (currentTrack) showPlaylistPicker(currentTrack); };
  syncPlayerBarTrackActions();
  seekBar.onmousedown = (e) => { if (audio.duration && isFinite(audio.duration)) { seekDragging = true; seek(e); } };
  seekBar.addEventListener('touchstart', (e) => { if (audio.duration && isFinite(audio.duration)) { seekDragging = true; seek(e); } }, { passive: true });
  volBar.onmousedown = (e) => { volDragging = true; setVol(e); };
  volBar.addEventListener('touchstart', (e) => { volDragging = true; setVol(e); }, { passive: true });
  document.onmousemove = (e) => { if (seekDragging) seek(e); if (volDragging) setVol(e); };
  document.addEventListener('touchmove', (e) => { if (seekDragging) seek(e); if (volDragging) setVol(e); }, { passive: true });
  document.onmouseup = () => { seekDragging = false; volDragging = false; };
  document.addEventListener('touchend', () => { seekDragging = false; volDragging = false; }, { passive: true });
  $('#winMin').onclick = () => bridge.win('minimize');
  $('#winMax').onclick = () => bridge.win('maximize');
  $('#winClose').onclick = () => bridge.win('close');
  const winMini = $('#winMini');
  if (winMini) {
    winMini.onclick = () => bridge.setMiniMode?.(true, {
      edge: uiSettings.miniDockEdge || 'top',
      yRatio: typeof uiSettings.miniDockYRatio === 'number' ? uiSettings.miniDockYRatio : 0.35,
      autoHide: uiSettings.miniAutoHide !== false,
      hideInFullscreen: uiSettings.miniHideInFullscreen === true,
      islandStyle: uiSettings.miniIslandStyle === 'vinyl' ? 'vinyl' : 'cinema'
    });
  }
  window.MintPyIsland?.init({
    bridge,
    getAudio: () => audio,
    getAnalyser: () => analyser,
    togglePlay,
    prevTrack,
    nextTrack,
    toggleMute,
    toggleCurrentFavorite,
    setVolume: (val) => {
      volPercent = Math.max(0, Math.min(100, val));
      isMuted = false;
      applyVol();
    },
    getVolumeState: () => ({ volPercent, isMuted }),
    onSeeked: () => updateTimelineUI(true),
    onMiniModeChanged: () => {
      syncWallpaperVideoSetting(uiSettings);
      syncMiniPlayer();
    },
    onDockSaved: (edge, yRatio) => {
      uiSettings.miniDockEdge = edge;
      uiSettings.miniDockYRatio = yRatio;
      debounceSave(uiSettings);
    }
  });
  initDragAndDrop();
  window.mintpyPlayer = {
    getCurrentTrack: () => currentTrack,
    getCurrentTime: () => (audio && Number.isFinite(audio.currentTime)) ? audio.currentTime : 0,
    getDuration: () => (audio && Number.isFinite(audio.duration) && audio.duration > 0)
      ? audio.duration
      : (Number(currentTrack?.duration) || 0),
    seekToSeconds: (sec) => {
      if (!audio || !Number.isFinite(sec) || sec < 0) return;
      audio.currentTime = sec;
      updateTimelineUI(true);
    }
  };
  const lBtn = $('#lyricsBtn');
  if (lBtn) lBtn.onclick = () => window.mintpyLyrics?.toggle();
  const stBtn = $('#sleepTimerBtn');
  if (stBtn) stBtn.onclick = () => window.mintpySleepTimer?.toggle();
}

function setActive(btn) {
  $$('.nav-btn').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
}

function renderView(view) {
  if (currentView === 'settings' && view !== 'settings' && _lanSyncActive) {
    _lanSyncActive = false;
    bridge.stopLanSync?.();
  }
  window.mintpyFX?.setViewDirection?.(view);
  currentView = view;
  const finish = () => {
    triggerAnim(contentInner, 'view-enter', 420);
  };
  let res;
  if (view === 'home') res = renderHome();
  else if (view === 'search') res = renderSearch();
  else if (view === 'library') res = renderLibrary();
  else if (view === 'history') res = renderHistory();
  else if (view === 'favorites') res = renderFavorites();
  else if (view === 'playlists') res = renderPlaylists();
  else if (view === 'settings') res = renderSettings();
  else if (view.startsWith('playlist-')) res = renderPlaylistDetail(view.replace('playlist-', ''));
  window.mintpyFX?.applyAdaptiveStagger?.(contentInner);
  if (res && typeof res.then === 'function') {
    res.then(() => window.mintpyFX?.applyAdaptiveStagger?.(contentInner)).catch(() => {});
  }
  finish();
  return res;
}
