// ============================================================================
// MintPy Desktop Player Controller — v6.2.2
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
  accentColor: 'blue-purple',
  customColor: '',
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
  clearTimeout(_settingsTimer);
  _settingsTimer = setTimeout(() => bridge.saveSettings(s), 450);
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
  setIslandConfig: async () => true,
  cycleIslandDock: async () => true,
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
  'mute-toggle': 'M',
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
      hideInFullscreen: uiSettings.miniHideInFullscreen === true
    });
  } catch (_) {}
}

let keybinds = {};
async function loadKeybinds() {
  const s = await bridge.getSettings();
  keybinds = Object.assign({}, defaultKeys, s.keybinds || {});
  syncGlobalMute();
}
loadKeybinds();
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

async function checkAndPreloadNextTrack() {
  if (repeatMode === 'one') return;
  if (!isPlaying || !audio.duration || !Number.isFinite(audio.duration) || currentIndex < 0) return;
  const remaining = audio.duration - audio.currentTime;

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

async function playTrack(track, index, newQueue = null) {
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
          if (resolved.artwork && !track.artwork) track.artwork = resolved.artwork;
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
    preResolveUpcomingTracks();
    setTimeout(checkAndPreloadNextTrack, 1500);
  } catch (error) {
    console.error('Play error:', error);
    if (error.name === 'AbortError') return;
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
            if (res.artwork && !t.artwork) t.artwork = res.artwork;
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
  currentIndex = (currentIndex + 1) % queue.length;
  playTrack(queue[currentIndex], currentIndex);
}

function prevTrack() {
  if (!queue.length) return;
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
  persistPlaybackQueue();
  renderQueue();
  showToast(tr('play_next_toast'), 'info');
}

function changeQueueItem(index, direction) {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  const target = index + direction;
  if (index <= currentIndex || target <= currentIndex || target < 0 || target >= queue.length) return;
  [queue[index], queue[target]] = [queue[target], queue[index]];
  persistPlaybackQueue();
  renderQueue();
}

function moveQueueItem(fromIdx, toIdx) {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  if (fromIdx === toIdx || fromIdx <= currentIndex || toIdx <= currentIndex) return;
  if (fromIdx < 0 || fromIdx >= queue.length || toIdx < 0 || toIdx >= queue.length) return;
  const [moved] = queue.splice(fromIdx, 1);
  queue.splice(toIdx, 0, moved);
  persistPlaybackQueue();
  renderQueue();
}

function removeQueueItem(index) {
  if (crossfadePreparing) { cancelCrossfade(); crossfadeAttemptTrackId = null; }
  if (index <= currentIndex || index < 0 || index >= queue.length) return;
  queue.splice(index, 1);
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
  persistPlaybackQueue();
  renderQueue();
}

function handleTrackEnded() {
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
    currentIndex = (currentIndex + 1) % queue.length;
    playTrack(queue[currentIndex], currentIndex);
    return;
  }
  if (currentIndex + 1 < queue.length) {
    currentIndex++;
    playTrack(queue[currentIndex], currentIndex);
    return;
  }
  if (uiSettings.smartQueueEnabled !== false) {
    const prevLen = queue.length;
    maybeAutoQueueRecommended().then(() => {
      if (queue.length > prevLen) {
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
      hideInFullscreen: uiSettings.miniHideInFullscreen === true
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
  const lBtn = $('#lyricsBtn');
  if (lBtn) lBtn.onclick = () => window.mintpyLyrics?.toggle();
  const ambBtn = $('#ambientBtn');
  if (ambBtn) ambBtn.onclick = () => window.mintpyAmbient?.toggle();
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
  finish();
  return res;
}

// ==================== SETTINGS & WALLPAPER GALLERY ====================

function isSafeThumbDataUrl(u) {
  return typeof u === 'string' && /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u);
}

function ensureSavedWallpapersMigrated(s) {
  if (!Array.isArray(s.savedWallpapers)) s.savedWallpapers = [];
  const legacyPath = typeof s.customVideoWallpaper === 'string' ? s.customVideoWallpaper.trim() : '';
  if (legacyPath && !s.savedWallpapers.some((w) => w && w.path === legacyPath)) {
    const isImg = /\.(jpe?g|png|webp|gif)$/i.test(legacyPath);
    const id = 'wp_' + Math.abs(Array.from(legacyPath).reduce((a, c) => ((a << 5) - a + c.charCodeAt(0)) | 0, 0)).toString(36);
    const name = s.customVideoName || legacyPath.split(/[\\/]/).pop() || (isImg ? 'wallpaper.jpg' : 'wallpaper.mp4');
    s.savedWallpapers.unshift({
      id,
      name,
      path: legacyPath,
      kind: isImg ? 'image' : 'video',
      thumb: ''
    });
    if (!s.activeWallpaperId) s.activeWallpaperId = id;
  }
}

async function loadAndApplySettings() {
  try {
    const s = await bridge.getSettings();
    ensureSavedWallpapersMigrated(s);
    if (typeof s.volume === 'number' && Number.isFinite(s.volume)) {
      volPercent = Math.max(0, Math.min(100, s.volume));
      applyVol(false);
    }
    applySettings(s);
  } catch (e) { console.error('Settings load error:', e); }
}

function getEffectiveAppearance(s) {
  const appearance = s.appearance || 'system';
  return appearance === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : appearance;
}

const UI_FONT_MAP = {
  default: { sans: '"Noto Sans JP", "Segoe UI", sans-serif', serif: '"Noto Serif JP", serif' },
  inter: { sans: '"Inter", "Segoe UI", sans-serif', serif: '"Inter", "Segoe UI", sans-serif' },
  montserrat: { sans: '"Montserrat", "Segoe UI", sans-serif', serif: '"Montserrat", "Segoe UI", sans-serif' },
  rubik: { sans: '"Rubik", "Segoe UI", sans-serif', serif: '"Rubik", "Segoe UI", sans-serif' },
  mono: { sans: '"JetBrains Mono", Consolas, monospace', serif: '"JetBrains Mono", Consolas, monospace' },
  serif: { sans: '"Playfair Display", "Noto Serif JP", Georgia, serif', serif: '"Playfair Display", "Noto Serif JP", Georgia, serif' },
  system: { sans: 'system-ui, -apple-system, "Segoe UI", sans-serif', serif: 'system-ui, -apple-system, "Segoe UI", sans-serif' }
};

function applySettings(s) {
  const root = document.documentElement;
  ensureSavedWallpapersMigrated(s);
  uiSettings = { ...s };

  const contrastMode = (s.uiButtonHighlight === 'soft' || s.uiButtonHighlight === 'strong') ? s.uiButtonHighlight : 'off';
  if (contrastMode === 'off') {
    delete root.dataset.uiContrast;
  } else {
    root.dataset.uiContrast = contrastMode;
  }

  const fontKey = (s.uiFontFamily && UI_FONT_MAP[s.uiFontFamily]) ? s.uiFontFamily : 'default';
  if (fontKey === 'default') {
    delete root.dataset.uiFont;
    root.style.removeProperty('--ui-font');
    root.style.removeProperty('--ui-serif');
  } else {
    root.dataset.uiFont = fontKey;
    root.style.setProperty('--ui-font', UI_FONT_MAP[fontKey].sans);
    root.style.setProperty('--ui-serif', UI_FONT_MAP[fontKey].serif);
  }

  const validFontColor = typeof s.uiFontColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.uiFontColor) ? s.uiFontColor : '';
  if (validFontColor) {
    root.dataset.uiColor = 'custom';
    root.style.setProperty('--ink', validFontColor);
    root.style.setProperty('--muted', `color-mix(in srgb, ${validFontColor} 76%, transparent)`);
    root.style.setProperty('--icon-muted', `color-mix(in srgb, ${validFontColor} 84%, transparent)`);
    root.style.setProperty('--fav-muted', `color-mix(in srgb, ${validFontColor} 82%, transparent)`);
  } else {
    delete root.dataset.uiColor;
    root.style.removeProperty('--ink');
    root.style.removeProperty('--muted');
    root.style.removeProperty('--icon-muted');
    root.style.removeProperty('--fav-muted');
  }

  const validNavColor = typeof s.uiNavColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.uiNavColor) ? s.uiNavColor : '';
  if (validNavColor) {
    root.dataset.uiNavColor = 'custom';
    root.style.setProperty('--ui-nav-color', validNavColor);
  } else {
    delete root.dataset.uiNavColor;
    root.style.removeProperty('--ui-nav-color');
  }

  const prevLang = window.MintPyI18n?.getLang?.() || 'ru';
  const nextLang = s.language === 'en' ? 'en' : 'ru';
  window.MintPyI18n?.setLang?.(nextLang);

  bridge.setOpacity(s.opacity);
  const uiOp = (typeof s.uiOpacity === 'number' && Number.isFinite(s.uiOpacity))
    ? Math.min(1, Math.max(0.15, s.uiOpacity))
    : 1;
  root.style.setProperty('--ui-opacity', String(uiOp));
  const vOp = (typeof s.vinylOpacity === 'number' && Number.isFinite(s.vinylOpacity))
    ? Math.min(1, Math.max(0, s.vinylOpacity))
    : 1;
  root.style.setProperty('--vinyl-opacity', String(vOp));

  const effectiveTheme = getEffectiveAppearance(s);
  const prevStyle = root.dataset.style;
  const prevTheme = root.dataset.theme;
  root.dataset.theme = effectiveTheme;
  root.style.colorScheme = effectiveTheme;
  if (document.body) document.body.style.colorScheme = effectiveTheme;
  root.dataset.style = s.style || 'zen';
  if ((prevStyle && prevStyle !== root.dataset.style) || (prevTheme && prevTheme !== effectiveTheme)) {
    window.mintpyFX?.flashThemeVeil?.();
  }

  if ((s.style || 'zen') === 'zen') {
    const accents = window.MintPyThemes?.ZEN_PRESET_ACCENTS || {
      'blue-purple': { accent: '#a5202d', secondary: '#486b45' }
    };
    const validCustom = typeof s.customColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(s.customColor) ? s.customColor : '';
    const c = validCustom ? { accent: validCustom, secondary: '#486b45' } : (accents[s.accentColor] || accents['blue-purple']);
    root.style.setProperty('--red', c.accent);
    root.style.setProperty('--red-soft', c.accent + '1a');
    root.style.setProperty('--green', c.secondary);
  } else {
    root.style.removeProperty('--red');
    root.style.removeProperty('--red-soft');
    root.style.removeProperty('--green');
  }

  keybinds = Object.assign({}, defaultKeys, s.keybinds || {});
  syncGlobalMute();
  applyAudioSettings(s);
  applyStylePhrases(s.style || 'zen');
  syncWallpaperVideoSetting(s);
  bridge.setIslandConfig?.({
    edge: s.miniDockEdge || 'top',
    yRatio: typeof s.miniDockYRatio === 'number' ? s.miniDockYRatio : 0.35,
    autoHide: s.miniAutoHide !== false,
    hideInFullscreen: s.miniHideInFullscreen === true
  });

  if (prevLang !== nextLang) {
    renderQueue();
    updateUI();
    syncRepeatBtnUI();
    syncPlayerBarTrackActions();
  }
}

let _lastWallpaperKey = '';
async function syncWallpaperVideoSetting(s) {
  const inMini = Boolean(document.body && document.body.classList.contains('mini-mode'));
  const wpMode = s.miniWallpaperMode || 'sync';
  const list = Array.isArray(s.savedWallpapers) ? s.savedWallpapers : [];

  let enabled = s.liveWallpaperEnabled !== false;
  let activeWp = s.activeWallpaperId ? list.find((w) => w && w.id === s.activeWallpaperId) : null;

  if (inMini && wpMode === 'theme') {
    activeWp = null;
    enabled = true;
  } else if (inMini && wpMode === 'custom') {
    const miniWp = s.miniWallpaperId
      ? list.find((w) => w && w.id === s.miniWallpaperId)
      : (s.miniWallpaperPath ? { id: 'mini_custom', path: s.miniWallpaperPath, kind: /\.(jpe?g|png|webp|gif)$/i.test(s.miniWallpaperPath) ? 'image' : 'video' } : null);
    if (miniWp && miniWp.path) {
      activeWp = miniWp;
      enabled = true;
    }
  }

  if (document.body) {
    document.body.classList.toggle('custom-video-bg', Boolean(activeWp && activeWp.path));
    document.body.classList.toggle('static-wallpaper-bg', !enabled);
  }
  window.mintpyWallpaperVideo?.setEnabled?.(enabled);
  if (!activeWp || !activeWp.path) {
    _lastWallpaperKey = '';
    if (window.mintpyWallpaperVideo?.setCustomMedia) {
      window.mintpyWallpaperVideo.setCustomMedia('', 'video');
    } else {
      window.mintpyWallpaperVideo?.setCustomUrl?.('');
    }
    return;
  }

  const slotTag = (inMini && wpMode !== 'sync') ? `mini:${wpMode}` : 'sync';
  const key = `${slotTag}:${activeWp.id}:${activeWp.path}:${activeWp.kind || 'video'}`;
  if (key === _lastWallpaperKey && window.mintpyWallpaperVideo?.isVideoActive?.()) return;
  _lastWallpaperKey = key;

  try {
    const info = await streamInfoPromise;
    const stillInMini = Boolean(document.body && document.body.classList.contains('mini-mode'));
    const curMode = uiSettings.miniWallpaperMode || 'sync';
    if (stillInMini && curMode === 'theme') return;
    if (stillInMini && curMode === 'custom') {
      if ((uiSettings.miniWallpaperId || '') !== activeWp.id && (uiSettings.miniWallpaperPath || '') !== activeWp.path) return;
    } else if (uiSettings.activeWallpaperId !== activeWp.id) {
      return;
    }
    const url = `${info.base}/local?path=${encodeURIComponent(activeWp.path)}&t=${info.token}`;
    if (window.mintpyWallpaperVideo?.setCustomMedia) {
      window.mintpyWallpaperVideo.setCustomMedia(url, activeWp.kind || 'video');
    } else {
      window.mintpyWallpaperVideo?.setCustomUrl?.(url);
    }

    if (!activeWp.thumb && window.mintpyWallpaperVideo?.generateThumbnail) {
      const thumb = await window.mintpyWallpaperVideo.generateThumbnail(url, activeWp.kind || 'video');
      if (thumb) {
        activeWp.thumb = thumb;
        debounceSave(uiSettings);
        document.querySelectorAll(`.wp-card[data-wp-id="${CSS.escape(activeWp.id)}"] img`).forEach((img) => {
          img.src = thumb;
        });
      }
    }
  } catch (_) {}
}

async function hydrateMissingGalleryThumbs(settingsObj) {
  const list = Array.isArray(settingsObj.savedWallpapers) ? settingsObj.savedWallpapers : [];
  const missing = list.filter((w) => w && w.path && !w.thumb);
  if (!missing.length || !window.mintpyWallpaperVideo?.generateThumbnail) return;
  try {
    const info = await streamInfoPromise;
    let updated = false;
    for (const w of missing) {
      const url = `${info.base}/local?path=${encodeURIComponent(w.path)}&t=${info.token}`;
      const thumb = await window.mintpyWallpaperVideo.generateThumbnail(url, w.kind || 'video');
      if (thumb) {
        w.thumb = thumb;
        updated = true;
        document.querySelectorAll(`.wp-card[data-wp-id="${CSS.escape(w.id)}"] img`).forEach((img) => {
          img.src = thumb;
        });
      }
    }
    if (updated) debounceSave(uiSettings);
  } catch (_) {}
}

const STYLE_PHRASES = window.MintPyThemes?.STYLE_PHRASES || {};

function applyStylePhrases(style) {
  const p = STYLE_PHRASES[style] || STYLE_PHRASES.zen;
  if (!p) return;
  const q = $('#styleQuote');
  if (q) q.innerHTML = `<span>${p.quote.text}</span><small>${p.quote.by}</small>`;
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set('brandJp', p.brand);
  set('titleSmall', p.title);
  set('volumeLabel', p.volume);
  set('queueBadge', p.queue);
  set('playerTag', p.playerTag);
  set('miniHifiBadge', p.miniBadge);
  $$('.nav-btn[data-view]').forEach((b) => {
    const small = b.querySelector('small');
    if (small && p.nav[b.dataset.view]) small.textContent = p.nav[b.dataset.view];
  });
  window.__stylePhrases = p;
}

let _lastMuteBind;
let _lastIslandBind;
let _lastNextBind;
let _lastPrevBind;
async function syncGlobalMute(announce = false) {
  const bind = normalizeKey(keybinds['mute-toggle'] || '');
  if (bind !== _lastMuteBind) {
    _lastMuteBind = bind;
    try {
      const r = await bridge.setGlobalMute(bind || null);
      if (announce && bind && r && !r.ok) showError('Global mute bind unavailable: ' + r.error);
    } catch (e) {
      if (announce) showError('Global mute bind failed: ' + e.message);
    }
  }
  const islandBind = normalizeKey(keybinds['toggle-island'] || '');
  if (islandBind !== _lastIslandBind) {
    _lastIslandBind = islandBind;
    try {
      const r = await bridge.setGlobalIslandHotkey?.(islandBind || null);
      if (announce && islandBind && r && !r.ok) showError('Global Island hotkey unavailable: ' + r.error);
    } catch (_) {}
  }
  const nextBind = normalizeKey(keybinds['next-track'] || '');
  if (nextBind !== _lastNextBind) {
    _lastNextBind = nextBind;
    try {
      const r = await bridge.setGlobalNextHotkey?.(nextBind || null);
      const isMediaDefault = nextBind === 'MediaNextTrack';
      if (announce && nextBind && !isMediaDefault && r && !r.ok) showError('Global Next Track hotkey unavailable: ' + r.error);
    } catch (_) {}
  }
  const prevBind = normalizeKey(keybinds['prev-track'] || '');
  if (prevBind !== _lastPrevBind) {
    _lastPrevBind = prevBind;
    try {
      const r = await bridge.setGlobalPrevHotkey?.(prevBind || null);
      const isMediaDefault = prevBind === 'MediaPrevTrack';
      if (announce && prevBind && !isMediaDefault && r && !r.ok) showError('Global Prev Track hotkey unavailable: ' + r.error);
    } catch (_) {}
  }
}

function renderSettings() {
  const raw = { ...uiSettings };
  ensureSavedWallpapersMigrated(raw);
  const lang = window.MintPyI18n?.getLang?.() || 'ru';
  const s = {
    ...raw,
    opacity: Math.min(1, Math.max(0.15, Number(raw.opacity) || 1)),
    uiOpacity: (typeof raw.uiOpacity === 'number' && Number.isFinite(raw.uiOpacity))
      ? Math.min(1, Math.max(0.15, raw.uiOpacity))
      : 1,
    vinylOpacity: (typeof raw.vinylOpacity === 'number' && Number.isFinite(raw.vinylOpacity))
      ? Math.min(1, Math.max(0, raw.vinylOpacity))
      : 1,
    customColor: typeof raw.customColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(raw.customColor) ? raw.customColor : '',
    eqBands10: window.MintPyEQ ? window.MintPyEQ.normalizeBands10(raw) : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  };
  const themes = [
    { value: 'blue-purple', label: 'Crimson Hanko' },
    { value: 'green-teal', label: 'Matcha' },
    { value: 'orange-red', label: 'Autumn Maple' },
    { value: 'pink-rose', label: 'Sakura' },
    { value: 'cyan-lime', label: 'Indigo Mist' },
    { value: 'white-cold', label: 'Sumi Ink' }
  ];
  const styles = [
    { value: 'zen', label: 'Japanese Zen' },
    { value: 'lofi', label: 'Lo-Fi Chill' },
    { value: 'synthwave', label: 'Synthwave 80s' },
    { value: 'aurora', label: 'Glass Aurora' },
    { value: 'ocean', label: 'Deep Ocean' },
    { value: 'forest', label: 'Forest Zen' }
  ];
  const curStyle = s.style || 'zen';
  const isZen = curStyle === 'zen';
  const effTheme = getEffectiveAppearance(s);
  const themeThumbUrl = `../assets/themes/${curStyle}-${effTheme}-bg.jpg`;
  const eqBandsMeta = window.MintPyEQ ? window.MintPyEQ.BANDS : [];
  const eqPresets = window.MintPyEQ ? window.MintPyEQ.PRESETS : {};
  const ver = window.MintPyUtils?.VERSION || '6.2.2';
  const savedWps = Array.isArray(s.savedWallpapers) ? s.savedWallpapers : [];

  contentInner.innerHTML = `
    <h2 style="margin-bottom:24px;">${icon('settings')} ${tr('set_heading')}</h2>

    <div class="settings-group">
      <h3>${tr('set_window')}</h3>
      <div class="setting-row">
        <label>${tr('set_lang')}</label>
        <select id="setLanguage">
          <option value="ru" ${lang === 'ru' ? 'selected' : ''}>Русский</option>
          <option value="en" ${lang === 'en' ? 'selected' : ''}>English</option>
        </select>
      </div>
      <div class="setting-row">
        <label>${tr('set_style')}</label>
        <select id="setStyle">
          ${styles.map((t) => `<option value="${t.value}" ${curStyle === t.value ? 'selected' : ''}>${t.label}</option>`).join('')}
        </select>
      </div>
      <div class="setting-row">
        <label>${tr('set_appearance')}</label>
        <select id="setAppearance">
          <option value="system" ${(s.appearance || 'system') === 'system' ? 'selected' : ''}>${tr('set_app_system')}</option>
          <option value="light" ${s.appearance === 'light' ? 'selected' : ''}>${tr('set_app_light')}</option>
          <option value="dark" ${s.appearance === 'dark' ? 'selected' : ''}>${tr('set_app_dark')}</option>
        </select>
      </div>
      <div class="setting-row">
        <label>${tr('set_opacity')}</label>
        <div style="display:flex;align-items:center;gap:10px;">
          <input type="range" id="setOpacity" min="0.15" max="1" step="0.05" value="${s.opacity}">
          <span class="setting-val" id="opacityVal">${Math.round(s.opacity * 100)}%</span>
        </div>
      </div>
      <div class="setting-row">
        <label>${tr('set_ui_opacity')}</label>
        <div style="display:flex;align-items:center;gap:10px;">
          <input type="range" id="setUiOpacity" min="0.15" max="1" step="0.05" value="${s.uiOpacity}">
          <span class="setting-val" id="uiOpacityVal">${Math.round(s.uiOpacity * 100)}%</span>
        </div>
      </div>
      <div class="setting-row">
        <label>${tr('set_vinyl_opacity')}</label>
        <div style="display:flex;align-items:center;gap:10px;">
          <input type="range" id="setVinylOpacity" min="0" max="1" step="0.05" value="${s.vinylOpacity}">
          <span class="setting-val" id="vinylOpacityVal">${Math.round(s.vinylOpacity * 100)}%</span>
        </div>
      </div>
      <div class="setting-row">
        <label>${tr('set_live_wp')}</label>
        <div class="toggle-switch ${s.liveWallpaperEnabled !== false ? 'active' : ''}" id="setLiveWallpaper" role="switch" aria-checked="${Boolean(s.liveWallpaperEnabled !== false)}"></div>
      </div>
      <div class="setting-row">
        <label>${tr('set_ui_contrast')}</label>
        <select id="setUiContrast">
          <option value="off" ${(s.uiButtonHighlight || 'off') === 'off' ? 'selected' : ''}>${tr('set_ui_contrast_off')}</option>
          <option value="soft" ${s.uiButtonHighlight === 'soft' ? 'selected' : ''}>${tr('set_ui_contrast_soft')}</option>
          <option value="strong" ${s.uiButtonHighlight === 'strong' ? 'selected' : ''}>${tr('set_ui_contrast_strong')}</option>
        </select>
      </div>
      <div class="setting-row">
        <label>${tr('set_ui_font')}</label>
        <select id="setUiFont">
          <option value="default" ${(s.uiFontFamily || 'default') === 'default' ? 'selected' : ''}>${tr('set_ui_font_default')}</option>
          <option value="inter" ${s.uiFontFamily === 'inter' ? 'selected' : ''}>Inter</option>
          <option value="montserrat" ${s.uiFontFamily === 'montserrat' ? 'selected' : ''}>Montserrat</option>
          <option value="rubik" ${s.uiFontFamily === 'rubik' ? 'selected' : ''}>Rubik</option>
          <option value="mono" ${s.uiFontFamily === 'mono' ? 'selected' : ''}>JetBrains Mono</option>
          <option value="serif" ${s.uiFontFamily === 'serif' ? 'selected' : ''}>Playfair Display</option>
          <option value="system" ${s.uiFontFamily === 'system' ? 'selected' : ''}>Segoe UI / System</option>
        </select>
      </div>
      <div class="setting-row">
        <label>${tr('set_ui_font_color')}</label>
        <div class="font-color-bar">
          ${['#ffffff', '#fff4e0', '#dff6ff', '#8ef6ff', '#14171c'].map((hex) =>
            `<button type="button" class="font-color-swatch ${(s.uiFontColor || '').toLowerCase() === hex ? 'active' : ''}" data-font-color="${hex}" style="background:${hex};" title="${hex}"></button>`
          ).join('')}
          <input type="color" id="setUiFontColor" value="${/^#[0-9a-fA-F]{6}$/.test(s.uiFontColor || '') ? s.uiFontColor : '#ffffff'}" title="${tr('set_ui_font_color')}">
          <button type="button" class="font-color-reset" id="resetUiFontColor">${tr('set_ui_font_auto')}</button>
        </div>
      </div>
      <div class="setting-row">
        <label>${tr('set_ui_nav_color')}</label>
        <div class="font-color-bar">
          ${['#ffffff', '#fff4e0', '#dff6ff', '#8ef6ff', '#ffb4c2', '#14171c'].map((hex) =>
            `<button type="button" class="nav-color-swatch ${(s.uiNavColor || '').toLowerCase() === hex ? 'active' : ''}" data-nav-color="${hex}" style="background:${hex};" title="${hex}"></button>`
          ).join('')}
          <input type="color" id="setUiNavColor" value="${/^#[0-9a-fA-F]{6}$/.test(s.uiNavColor || '') ? s.uiNavColor : '#ffffff'}" title="${tr('set_ui_nav_color')}">
          <button type="button" class="font-color-reset" id="resetUiNavColor">${tr('set_ui_font_auto')}</button>
        </div>
      </div>
      <div class="setting-row">
        <label>${tr('set_autostart_enable')}</label>
        <div class="toggle-switch ${s.autostartEnabled === true ? 'active' : ''}" id="setAutostartEnable" role="switch" aria-checked="${Boolean(s.autostartEnabled === true)}"></div>
      </div>
      <div class="setting-row" id="autostartModeRow" style="${s.autostartEnabled === true ? '' : 'opacity:0.55;'}">
        <label>${tr('set_autostart_mode')}</label>
        <select id="setAutostartMode" ${s.autostartEnabled === true ? '' : 'disabled'}>
          <option value="normal" ${(s.autostartMode || 'normal') === 'normal' ? 'selected' : ''}>${tr('set_autostart_normal')}</option>
          <option value="mini" ${s.autostartMode === 'mini' ? 'selected' : ''}>${tr('set_autostart_mini')}</option>
          <option value="tray" ${s.autostartMode === 'tray' ? 'selected' : ''}>${tr('set_autostart_tray')}</option>
        </select>
      </div>
    </div>

    <div class="settings-group" id="wallpaperGalleryGroup">
      <div class="wp-gallery-header">
        <h3>🖼️ ${tr('set_wp_gallery_title')}</h3>
        <button class="search-btn" id="addWallpaperGalleryBtn" style="padding:0 16px;">${tr('set_wp_add_btn')}</button>
      </div>
      <p class="muted" style="font-size:12px;margin:0;line-height:1.45;">${tr('set_wp_gallery_desc')}</p>
      <div class="wp-gallery-grid" id="wpGalleryGrid">
        <div class="wp-card ${!s.activeWallpaperId ? 'active' : ''}" data-wp-id="">
          <div class="wp-card-thumb">
            <img src="${themeThumbUrl}" alt="">
            <span class="wp-card-badge">${!s.activeWallpaperId ? tr('set_wp_active_badge') : tr('set_wp_theme_badge')}</span>
          </div>
          <div class="wp-card-meta">
            <span class="wp-card-name">${tr('set_wp_theme_card')}</span>
          </div>
        </div>
        ${savedWps.map((w) => {
          const isAct = s.activeWallpaperId === w.id;
          const badge = isAct ? tr('set_wp_active_badge') : (w.kind === 'image' ? 'IMG' : 'VIDEO');
          const thumbSrc = isSafeThumbDataUrl(w.thumb) ? w.thumb : themeThumbUrl;
          return `
            <div class="wp-card ${isAct ? 'active' : ''}" data-wp-id="${escHtml(w.id)}">
              <div class="wp-card-thumb">
                <img src="${thumbSrc}" alt="">
                <span class="wp-card-badge">${escHtml(badge)}</span>
                <button class="wp-card-del" data-del-wp="${escHtml(w.id)}" title="×">×</button>
              </div>
              <div class="wp-card-meta">
                <span class="wp-card-name" title="${escHtml(w.name)}">${escHtml(w.name)}</span>
              </div>
            </div>`;
        }).join('')}
      </div>
    </div>

    <div class="settings-group" id="islandSettingsGroup">
      <h3>🏝️ ${tr('set_island_title')}</h3>
      <p class="muted" style="font-size:12px;margin:0 0 12px;line-height:1.45;">${tr('set_island_desc')}</p>
      <div class="setting-row">
        <label>${tr('set_island_autohide')}</label>
        <div class="toggle-switch ${s.miniAutoHide !== false ? 'active' : ''}" id="setIslandAutoHide" role="switch" aria-checked="${Boolean(s.miniAutoHide !== false)}"></div>
      </div>
      <div class="setting-row">
        <label>${tr('set_island_fullscreen')}</label>
        <div class="toggle-switch ${s.miniHideInFullscreen === true ? 'active' : ''}" id="setIslandFullscreen" role="switch" aria-checked="${Boolean(s.miniHideInFullscreen === true)}"></div>
      </div>
      <div class="setting-row">
        <label>${tr('set_island_dock')}</label>
        <select id="setIslandDock">
          <option value="top" ${(s.miniDockEdge || 'top') === 'top' ? 'selected' : ''}>${tr('set_island_dock_top')}</option>
          <option value="left" ${s.miniDockEdge === 'left' ? 'selected' : ''}>${tr('set_island_dock_left')}</option>
          <option value="right" ${s.miniDockEdge === 'right' ? 'selected' : ''}>${tr('set_island_dock_right')}</option>
        </select>
      </div>
      <div class="setting-row">
        <label>${tr('set_island_wp_mode')}</label>
        <select id="setIslandWpMode">
          <option value="sync" ${(s.miniWallpaperMode || 'sync') === 'sync' ? 'selected' : ''}>${tr('set_island_wp_sync')}</option>
          <option value="custom" ${s.miniWallpaperMode === 'custom' ? 'selected' : ''}>${tr('set_island_wp_custom')}</option>
          <option value="theme" ${s.miniWallpaperMode === 'theme' ? 'selected' : ''}>${tr('set_island_wp_theme')}</option>
        </select>
      </div>
      ${s.miniWallpaperMode === 'custom' ? `
        <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line);">
          <div class="wp-gallery-header" style="margin-bottom:8px;">
            <span class="muted" style="font-size:12px;line-height:1.4;">${tr('set_island_wp_select_hint')}</span>
            <button class="search-btn" id="addIslandWallpaperBtn" style="padding:0 14px;white-space:nowrap;">${tr('set_island_wp_pick_btn')}</button>
          </div>
          <div class="wp-gallery-grid" id="islandWpGalleryGrid">
            ${savedWps.map((w) => {
              const isAct = s.miniWallpaperId === w.id;
              const badge = isAct ? tr('set_wp_active_badge') : (w.kind === 'image' ? 'IMG' : 'VIDEO');
              const thumbSrc = isSafeThumbDataUrl(w.thumb) ? w.thumb : themeThumbUrl;
              return `
                <div class="wp-card ${isAct ? 'active' : ''}" data-wp-id="${escHtml(w.id)}">
                  <div class="wp-card-thumb">
                    <img src="${thumbSrc}" alt="">
                    <span class="wp-card-badge">${escHtml(badge)}</span>
                  </div>
                  <div class="wp-card-meta">
                    <span class="wp-card-name" title="${escHtml(w.name)}">${escHtml(w.name)}</span>
                  </div>
                </div>`;
            }).join('')}
          </div>
        </div>
      ` : ''}
    </div>

    <div class="settings-group">
      <h3>${tr('set_colors')}${isZen ? '' : ` <small class="muted">${tr('set_zen_only')}</small>`}</h3>
      <div class="setting-row">
        <label>${tr('set_theme_preset')}</label>
        <select id="setAccent" ${isZen ? '' : 'disabled style="opacity:.45;"'}>
          ${themes.map((t) => `<option value="${t.value}" ${s.accentColor === t.value ? 'selected' : ''}>${t.label}</option>`).join('')}
        </select>
      </div>
      <div class="setting-row">
        <label>${tr('set_custom_color')}</label>
        <input type="color" id="setCustomColor" value="${s.customColor || '#00d4ff'}" style="width:40px;height:40px;border:none;border-radius:8px;cursor:pointer;background:none;" ${isZen ? '' : 'disabled style="opacity:.45;"'}>
      </div>
    </div>

    <div class="settings-group">
      <h3>${tr('set_sound')}</h3>
      <div class="setting-row">
        <label>${tr('set_normalize')}</label>
        <div class="toggle-switch ${s.volumeNormalize ? 'active' : ''}" id="setNormalize" role="switch" aria-checked="${Boolean(s.volumeNormalize)}"></div>
      </div>
      <p class="muted" style="font-size:11px;margin:0 0 8px;">${tr('set_normalize_desc')}</p>

      <div class="eq10-header">
        <label style="font-weight:600;">${tr('set_eq_preset')}</label>
        <div class="eq10-controls">
          <select id="setEqPreset">
            ${Object.entries(eqPresets).map(([id, p]) => `<option value="${id}" ${(s.eqPreset || 'flat') === id ? 'selected' : ''}>${escHtml(p[lang] || p.ru)}</option>`).join('')}
            <option value="custom" ${s.eqPreset === 'custom' ? 'selected' : ''}>${tr('set_eq_custom')}</option>
          </select>
          <button class="search-btn" id="resetEqBtn" style="padding:0 12px;">${tr('set_eq_reset')}</button>
        </div>
      </div>

      <div class="eq10-presets" id="eq10Presets">
        ${Object.entries(eqPresets).map(([id, p]) => `<button type="button" class="eq10-preset-chip ${(s.eqPreset || 'flat') === id ? 'active' : ''}" data-preset="${id}">${escHtml(p[lang] || p.ru)}</button>`).join('')}
      </div>

      <div class="eq10-stage">
        <svg class="eq10-curve-svg" id="eq10CurveSvg" viewBox="0 0 1000 116" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="eqCurveGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--red)" stop-opacity="0.34"/>
              <stop offset="100%" stop-color="var(--red)" stop-opacity="0.02"/>
            </linearGradient>
          </defs>
          <line x1="0" y1="58" x2="1000" y2="58" stroke="rgba(255,255,255,0.12)" stroke-dasharray="4 4" stroke-width="1"/>
          <path id="eq10AreaPath" fill="url(#eqCurveGrad)"/>
          <path id="eq10StrokePath" fill="none" stroke="var(--red)" stroke-width="2.5" stroke-linecap="round"/>
        </svg>
        <div class="eq10-grid" id="eq10Grid">
          ${eqBandsMeta.map((b, i) => {
            const g = Number(s.eqBands10[i]) || 0;
            return `
              <div class="eq10-col">
                <span class="eq10-val" id="eq10Val_${i}">${g > 0 ? '+' + g : g}</span>
                <div class="eq10-slider-wrap">
                  <input type="range" class="eq10-slider" data-band="${i}" min="-12" max="12" step="0.5" value="${g}">
                </div>
                <span class="eq10-freq">${b.label}</span>
              </div>`;
          }).join('')}
        </div>
      </div>

      <div class="setting-row">
        <label>${tr('set_crossfade')}</label>
        <div class="sound-range">
          <input type="range" id="setCrossfade" min="0" max="12" step="1" value="${s.crossfadeSeconds ?? 5}">
          <span class="setting-val" id="crossfadeVal">${(s.crossfadeSeconds ?? 5) ? (s.crossfadeSeconds ?? 5) + ' s' : tr('set_crossfade_off')}</span>
        </div>
      </div>
      <div class="setting-row">
        <label>${tr('set_smart_queue')}</label>
        <div class="toggle-switch ${s.smartQueueEnabled !== false ? 'active' : ''}" id="setSmartQueue" role="switch" aria-checked="${s.smartQueueEnabled !== false}"></div>
      </div>
    </div>

    <div class="settings-group">
      <h3>${tr('set_system_tools')}</h3>
      <div class="setting-row">
        <label>${tr('set_ytdlp_label')}</label>
        <button class="search-btn" id="updateYtDlpBtn" style="padding:0 14px;">${tr('set_ytdlp_btn')}</button>
      </div>
      <div class="setting-row">
        <label>${tr('set_update_label', { ver })}</label>
        <button class="search-btn" id="checkAppUpdateBtn" style="padding:0 14px;">${tr('set_update_btn')}</button>
      </div>
      <div class="setting-row">
        <label>${tr('set_update_auto')}</label>
        <div class="toggle-switch ${s.autoCheckUpdates !== false ? 'active' : ''}" id="setAutoCheckUpdates" role="switch" aria-checked="${Boolean(s.autoCheckUpdates !== false)}"></div>
      </div>
    </div>

    <div class="settings-group">
      <h3>${tr('set_backup')}</h3>
      <div class="setting-row">
        <label>${tr('set_backup_desc')}</label>
        <div class="backup-actions">
          <button class="search-btn" id="exportBackupBtn">${tr('set_export')}</button>
          <button class="search-btn" id="importBackupBtn">${tr('set_restore')}</button>
        </div>
      </div>
    </div>

    <div class="settings-group" id="lanSyncGroup">
      <h3>📱 ${tr('set_lansync_title')}</h3>
      <p class="muted" style="font-size:12px;margin:0 0 12px;line-height:1.5;">${tr('set_lansync_desc')}</p>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
        <button class="search-btn" id="lanSyncToggleBtn" style="padding:0 18px;">${tr('set_lansync_start')}</button>
      </div>
      <div class="lan-sync-panel" id="lanSyncPanel" style="display:none;">
        <div class="lan-sync-qr-box">
          <canvas id="lanSyncQrCanvas" width="148" height="148"></canvas>
        </div>
        <div class="lan-sync-info">
          <div style="font-size:12px;color:var(--muted);">${tr('set_lansync_scan_hint')}</div>
          <code id="lanSyncUrlText" style="font-size:12px;word-break:break-all;cursor:pointer;" title="Copy">—</code>
          <div class="lan-sync-pin-badge">${tr('set_lansync_pin')}: <b id="lanSyncPinText">------</b></div>
        </div>
      </div>
    </div>

    <div class="settings-group" id="cacheSettingsGroup">
      <h3>💾 ${tr('set_cache_title')}</h3>
      <p class="muted" style="font-size:12px;margin:0 0 10px;line-height:1.45;">${tr('set_cache_desc')}</p>
      <div class="setting-row">
        <label id="cacheStatsLabel">${tr('set_cache_stats', { count: cacheStats.count, size: formatBytes(cacheStats.totalBytes) })}</label>
        <button class="search-btn" id="clearAudioCacheBtn" style="padding:0 14px;">${tr('set_cache_clear')}</button>
      </div>
    </div>

    <div class="settings-group" id="importMusicGroup">
      <h3>${icon('playlist')} ${tr('set_transfer_title')}</h3>
      <p class="muted" style="font-size:12px;margin:0 0 12px;line-height:1.5;">${tr('set_transfer_desc')}</p>
      <div style="display:flex;gap:8px;align-items:center;">
        <input type="text" id="importUrlInput" class="search-input" placeholder="https://music.yandex.ru/... / YouTube / Spotify" style="flex:1;">
        <button class="search-btn" id="importUrlBtn" style="white-space:nowrap;padding:0 18px;">${tr('pl_modal_import_btn')}</button>
      </div>
      <div id="importStatus" style="font-size:12px;margin-top:8px;display:none;"></div>
    </div>

    <div class="settings-group">
      <h3>${tr('set_shortcuts')}</h3>
      <div id="keybindsList"></div>
      <p class="muted" style="font-size:12px;margin-top:8px;">${tr('set_shortcuts_desc')}</p>
    </div>

    <div class="settings-group">
      <h3>${tr('set_discord')}</h3>
      <div class="setting-row">
        <label>${tr('set_discord_label')}</label>
        <div class="toggle-switch ${s.discordRpcEnabled !== false ? 'active' : ''}" id="setDiscordRpc" role="switch" aria-checked="${Boolean(s.discordRpcEnabled !== false)}"></div>
      </div>
    </div>

    <p class="muted" style="font-size:12px;margin-top:32px;">${tr('set_autosave')}</p>`;

  const cur = { ...s, savedWallpapers: [...savedWps], eqBands10: [...s.eqBands10] };

  contentInner.querySelectorAll('.settings-group').forEach((g, idx) => {
    g.style.setProperty('--row-i', String(Math.min(idx, 8)));
  });

  renderKeybinds(cur);
  hydrateMissingGalleryThumbs(cur);

  $('#setLanguage').onchange = function () {
    cur.language = this.value === 'en' ? 'en' : 'ru';
    applySettings(cur);
    debounceSave(cur);
    renderSettings();
  };

  const setDiscordRpc = $('#setDiscordRpc');
  if (setDiscordRpc) {
    setDiscordRpc.onclick = function () {
      cur.discordRpcEnabled = cur.discordRpcEnabled === false;
      this.classList.toggle('active', cur.discordRpcEnabled);
      this.setAttribute('aria-checked', String(cur.discordRpcEnabled));
      applySettings(cur);
      debounceSave(cur);
      bridge.setDiscordEnabled?.(cur.discordRpcEnabled);
      updateDiscordPresence();
    };
  }

  $('#setStyle').onchange = function () {
    cur.style = this.value;
    applySettings(cur);
    debounceSave(cur);
    renderSettings();
  };

  $('#setAppearance').onchange = function () {
    cur.appearance = this.value;
    applySettings(cur);
    debounceSave(cur);
    renderSettings();
  };

  $('#setOpacity').oninput = function () {
    const val = parseFloat(this.value);
    $('#opacityVal').textContent = Math.round(val * 100) + '%';
    cur.opacity = val;
    applySettings(cur);
    debounceSave(cur);
  };

  const uiOpacityInp = $('#setUiOpacity');
  if (uiOpacityInp) {
    uiOpacityInp.oninput = function () {
      const val = Math.min(1, Math.max(0.15, parseFloat(this.value) || 1));
      $('#uiOpacityVal').textContent = Math.round(val * 100) + '%';
      cur.uiOpacity = val;
      applySettings(cur);
      debounceSave(cur);
    };
  }

  const vinylOpacityInp = $('#setVinylOpacity');
  if (vinylOpacityInp) {
    vinylOpacityInp.oninput = function () {
      const val = parseFloat(this.value);
      $('#vinylOpacityVal').textContent = Math.round(val * 100) + '%';
      cur.vinylOpacity = val;
      applySettings(cur);
      debounceSave(cur);
    };
  }

  const liveWpToggle = $('#setLiveWallpaper');
  if (liveWpToggle) {
    liveWpToggle.onclick = function () {
      cur.liveWallpaperEnabled = cur.liveWallpaperEnabled === false;
      this.classList.toggle('active', cur.liveWallpaperEnabled);
      this.setAttribute('aria-checked', String(cur.liveWallpaperEnabled));
      applySettings(cur);
      debounceSave(cur);
    };
  }

  const uiContrastSel = $('#setUiContrast');
  if (uiContrastSel) {
    uiContrastSel.onchange = function () {
      cur.uiButtonHighlight = this.value;
      applySettings(cur);
      debounceSave(cur);
    };
  }
  const uiFontSel = $('#setUiFont');
  if (uiFontSel) {
    uiFontSel.onchange = function () {
      cur.uiFontFamily = this.value;
      applySettings(cur);
      debounceSave(cur);
    };
  }
  const uiFontColorInp = $('#setUiFontColor');
  const syncFontSwatches = (val) => {
    const low = String(val || '').toLowerCase();
    contentInner.querySelectorAll('.font-color-swatch').forEach((sw) => {
      sw.classList.toggle('active', sw.dataset.fontColor.toLowerCase() === low);
    });
  };
  if (uiFontColorInp) {
    uiFontColorInp.oninput = function () {
      cur.uiFontColor = this.value;
      syncFontSwatches(this.value);
      applySettings(cur);
      debounceSave(cur);
    };
  }
  contentInner.querySelectorAll('.font-color-swatch').forEach((sw) => {
    sw.onclick = () => {
      const hex = sw.dataset.fontColor || '';
      cur.uiFontColor = hex;
      if (uiFontColorInp && hex) uiFontColorInp.value = hex;
      syncFontSwatches(hex);
      applySettings(cur);
      debounceSave(cur);
    };
  });
  const resetFontColorBtn = $('#resetUiFontColor');
  if (resetFontColorBtn) {
    resetFontColorBtn.onclick = () => {
      cur.uiFontColor = '';
      syncFontSwatches('');
      applySettings(cur);
      debounceSave(cur);
    };
  }

  const uiNavColorInp = $('#setUiNavColor');
  const syncNavSwatches = (val) => {
    const low = String(val || '').toLowerCase();
    contentInner.querySelectorAll('.nav-color-swatch').forEach((sw) => {
      sw.classList.toggle('active', sw.dataset.navColor.toLowerCase() === low);
    });
  };
  if (uiNavColorInp) {
    uiNavColorInp.oninput = function () {
      cur.uiNavColor = this.value;
      syncNavSwatches(this.value);
      applySettings(cur);
      debounceSave(cur);
    };
  }
  contentInner.querySelectorAll('.nav-color-swatch').forEach((sw) => {
    sw.onclick = () => {
      const hex = sw.dataset.navColor || '';
      cur.uiNavColor = hex;
      if (uiNavColorInp && hex) uiNavColorInp.value = hex;
      syncNavSwatches(hex);
      applySettings(cur);
      debounceSave(cur);
    };
  });
  const resetNavColorBtn = $('#resetUiNavColor');
  if (resetNavColorBtn) {
    resetNavColorBtn.onclick = () => {
      cur.uiNavColor = '';
      syncNavSwatches('');
      applySettings(cur);
      debounceSave(cur);
    };
  }

  // Wallpaper Gallery handlers
  const addWpBtn = $('#addWallpaperGalleryBtn');
  if (addWpBtn) {
    addWpBtn.onclick = async () => {
      const picker = bridge.pickWallpaperMedia || bridge.pickWallpaperVideo;
      if (!picker) return;
      const picked = await picker();
      if (!picked || !picked.path) return;
      const kind = picked.kind || (/\.(jpe?g|png|webp|gif)$/i.test(picked.path) ? 'image' : 'video');
      const name = picked.name || picked.path.split(/[\\/]/).pop() || 'wallpaper';
      let existing = cur.savedWallpapers.find((w) => w && w.path === picked.path);
      let id = existing ? existing.id : ('wp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
      let thumb = existing?.thumb || '';

      try {
        const info = await streamInfoPromise;
        const proxyUrl = `${info.base}/local?path=${encodeURIComponent(picked.path)}&t=${info.token}`;
        if (!thumb && window.mintpyWallpaperVideo?.generateThumbnail) {
          thumb = await window.mintpyWallpaperVideo.generateThumbnail(proxyUrl, kind);
        }
      } catch (_) {}

      cur.savedWallpapers = cur.savedWallpapers.filter((w) => w && w.path !== picked.path);
      cur.savedWallpapers.unshift({ id, name, path: picked.path, kind, thumb: thumb || '' });
      if (cur.savedWallpapers.length > 50) cur.savedWallpapers = cur.savedWallpapers.slice(0, 50);
      cur.activeWallpaperId = id;
      cur.customVideoWallpaper = picked.path;
      cur.customVideoName = name;

      applySettings(cur);
      await bridge.saveSettings(cur);
      showToast(tr('set_wp_added', { name }), 'success');
      renderSettings();
    };
  }

  const wpGrid = $('#wpGalleryGrid');
  if (wpGrid) {
    wpGrid.onclick = async (e) => {
      const delBtn = e.target.closest('[data-del-wp]');
      if (delBtn) {
        e.stopPropagation();
        const delId = delBtn.dataset.delWp;
        cur.savedWallpapers = cur.savedWallpapers.filter((w) => w && w.id !== delId);
        if (cur.activeWallpaperId === delId) {
          cur.activeWallpaperId = '';
          cur.customVideoWallpaper = '';
          cur.customVideoName = '';
        }
        if (cur.miniWallpaperId === delId) {
          cur.miniWallpaperId = '';
          cur.miniWallpaperPath = '';
        }
        applySettings(cur);
        await bridge.saveSettings(cur);
        renderSettings();
        return;
      }
      const card = e.target.closest('.wp-card');
      if (!card) return;
      const targetId = card.dataset.wpId || '';
      cur.activeWallpaperId = targetId;
      if (!targetId) {
        cur.customVideoWallpaper = '';
        cur.customVideoName = '';
        showToast(tr('set_wp_switched_theme'), 'info');
      } else {
        const found = cur.savedWallpapers.find((w) => w && w.id === targetId);
        if (found) {
          cur.customVideoWallpaper = found.path;
          cur.customVideoName = found.name;
        }
      }
      applySettings(cur);
      await bridge.saveSettings(cur);
      renderSettings();
    };
  }

  // Dynamic Island settings handlers
  const setIslandAutoHide = $('#setIslandAutoHide');
  if (setIslandAutoHide) {
    setIslandAutoHide.onclick = function () {
      cur.miniAutoHide = cur.miniAutoHide === false;
      this.classList.toggle('active', cur.miniAutoHide);
      this.setAttribute('aria-checked', String(cur.miniAutoHide));
      applySettings(cur);
      debounceSave(cur);
    };
  }
  const setIslandFullscreen = $('#setIslandFullscreen');
  if (setIslandFullscreen) {
    setIslandFullscreen.onclick = function () {
      cur.miniHideInFullscreen = cur.miniHideInFullscreen !== true;
      this.classList.toggle('active', cur.miniHideInFullscreen);
      this.setAttribute('aria-checked', String(cur.miniHideInFullscreen));
      applySettings(cur);
      debounceSave(cur);
    };
  }
  const setIslandDock = $('#setIslandDock');
  if (setIslandDock) {
    setIslandDock.onchange = function () {
      cur.miniDockEdge = this.value === 'left' || this.value === 'right' ? this.value : 'top';
      applySettings(cur);
      debounceSave(cur);
    };
  }
  const setIslandWpMode = $('#setIslandWpMode');
  if (setIslandWpMode) {
    setIslandWpMode.onchange = function () {
      cur.miniWallpaperMode = this.value;
      applySettings(cur);
      debounceSave(cur);
      renderSettings();
    };
  }
  const addIslandWpBtn = $('#addIslandWallpaperBtn');
  if (addIslandWpBtn) {
    addIslandWpBtn.onclick = async () => {
      const picker = bridge.pickWallpaperMedia || bridge.pickWallpaperVideo;
      if (!picker) return;
      const picked = await picker();
      if (!picked || !picked.path) return;
      const kind = picked.kind || (/\.(jpe?g|png|webp|gif)$/i.test(picked.path) ? 'image' : 'video');
      const name = picked.name || picked.path.split(/[\\/]/).pop() || 'wallpaper';
      const existing = cur.savedWallpapers.find((w) => w && w.path === picked.path);
      const id = existing ? existing.id : ('wp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6));
      let thumb = existing?.thumb || '';
      try {
        const info = await streamInfoPromise;
        const proxyUrl = `${info.base}/local?path=${encodeURIComponent(picked.path)}&t=${info.token}`;
        if (!thumb && window.mintpyWallpaperVideo?.generateThumbnail) {
          thumb = await window.mintpyWallpaperVideo.generateThumbnail(proxyUrl, kind);
        }
      } catch (_) {}
      cur.savedWallpapers = cur.savedWallpapers.filter((w) => w && w.path !== picked.path);
      cur.savedWallpapers.unshift({ id, name, path: picked.path, kind, thumb: thumb || '' });
      if (cur.savedWallpapers.length > 50) cur.savedWallpapers = cur.savedWallpapers.slice(0, 50);
      cur.miniWallpaperMode = 'custom';
      cur.miniWallpaperId = id;
      cur.miniWallpaperPath = picked.path;
      applySettings(cur);
      await bridge.saveSettings(cur);
      showToast(tr('set_island_wp_saved', { name }), 'success');
      renderSettings();
    };
  }
  const islandWpGrid = $('#islandWpGalleryGrid');
  if (islandWpGrid) {
    islandWpGrid.onclick = async (e) => {
      const card = e.target.closest('.wp-card');
      if (!card) return;
      const targetId = card.dataset.wpId || '';
      const found = cur.savedWallpapers.find((w) => w && w.id === targetId);
      if (!found) return;
      cur.miniWallpaperMode = 'custom';
      cur.miniWallpaperId = found.id;
      cur.miniWallpaperPath = found.path;
      applySettings(cur);
      await bridge.saveSettings(cur);
      showToast(tr('set_island_wp_saved', { name: found.name }), 'success');
      renderSettings();
    };
  }

  $('#setAccent').onchange = function () {
    cur.accentColor = this.value;
    cur.customColor = '';
    applySettings(cur);
    debounceSave(cur);
  };

  $('#setCustomColor').oninput = function () {
    cur.customColor = this.value;
    cur.accentColor = 'blue-purple';
    applySettings(cur);
    debounceSave(cur);
  };

  $('#setNormalize').onclick = function () {
    cur.volumeNormalize = !cur.volumeNormalize;
    this.classList.toggle('active', cur.volumeNormalize);
    this.setAttribute('aria-checked', String(cur.volumeNormalize));
    applySettings(cur);
    debounceSave(cur);
  };

  // Windows autostart wiring
  const setAutostartEnable = $('#setAutostartEnable');
  const setAutostartMode = $('#setAutostartMode');
  const autostartModeRow = $('#autostartModeRow');
  const syncAutostartUi = (enabled, mode) => {
    cur.autostartEnabled = Boolean(enabled);
    cur.autostartMode = (mode === 'mini' || mode === 'tray') ? mode : 'normal';
    if (setAutostartEnable) {
      setAutostartEnable.classList.toggle('active', cur.autostartEnabled);
      setAutostartEnable.setAttribute('aria-checked', String(cur.autostartEnabled));
    }
    if (setAutostartMode) {
      setAutostartMode.value = cur.autostartMode;
      setAutostartMode.disabled = !cur.autostartEnabled;
    }
    if (autostartModeRow) autostartModeRow.style.opacity = cur.autostartEnabled ? '1' : '0.55';
  };
  bridge.getAutostart?.().then((st) => {
    if (st && typeof st === 'object') syncAutostartUi(st.enabled, st.mode);
  }).catch(() => {});
  if (setAutostartEnable) {
    setAutostartEnable.onclick = async () => {
      const nextEnabled = !cur.autostartEnabled;
      const mode = setAutostartMode ? setAutostartMode.value : cur.autostartMode;
      syncAutostartUi(nextEnabled, mode);
      await bridge.setAutostart?.(nextEnabled, cur.autostartMode);
      debounceSave(cur);
    };
  }
  if (setAutostartMode) {
    setAutostartMode.onchange = async () => {
      syncAutostartUi(cur.autostartEnabled, setAutostartMode.value);
      await bridge.setAutostart?.(cur.autostartEnabled, cur.autostartMode);
      debounceSave(cur);
    };
  }

  // Live SVG EQ curve + 10-band EQ handlers
  const updateEqCurveSvg = (gains) => {
    const strokeEl = document.getElementById('eq10StrokePath');
    const areaEl = document.getElementById('eq10AreaPath');
    if (!strokeEl || !areaEl || !Array.isArray(gains) || gains.length < 10) return;
    const pts = gains.map((g, i) => ({
      x: 50 + i * 100,
      y: Math.max(12, Math.min(104, 58 - ((Number(g) || 0) / 12) * 42))
    }));
    let d = `M ${pts[0].x} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i === 0 ? i : i - 1];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2 < pts.length ? i + 2 : i + 1];
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x} ${p2.y.toFixed(1)}`;
    }
    strokeEl.setAttribute('d', d);
    areaEl.setAttribute('d', `${d} L ${pts[pts.length - 1].x} 116 L ${pts[0].x} 116 Z`);
  };
  const syncEqPresetChips = (pid) => {
    contentInner.querySelectorAll('.eq10-preset-chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.preset === pid);
    });
  };
  const syncEqSlidersDom = (gains) => {
    gains.forEach((g, idx) => {
      const sl = contentInner.querySelector(`.eq10-slider[data-band="${idx}"]`);
      const vl = document.getElementById(`eq10Val_${idx}`);
      if (sl) sl.value = g;
      if (vl) vl.textContent = g > 0 ? '+' + g : String(g);
    });
    updateEqCurveSvg(gains);
  };
  updateEqCurveSvg(cur.eqBands10);

  const applyEqPresetById = (pid) => {
    if (pid !== 'custom' && eqPresets[pid]) {
      cur.eqPreset = pid;
      cur.eqBands10 = [...eqPresets[pid].gains];
      const sel = $('#setEqPreset');
      if (sel) sel.value = pid;
      syncEqPresetChips(pid);
      syncEqSlidersDom(cur.eqBands10);
      applySettings(cur);
      debounceSave(cur);
    }
  };

  $('#setEqPreset').onchange = function () {
    applyEqPresetById(this.value);
  };

  contentInner.querySelectorAll('.eq10-preset-chip').forEach((chip) => {
    chip.onclick = () => applyEqPresetById(chip.dataset.preset);
  });

  $('#resetEqBtn').onclick = () => {
    applyEqPresetById('flat');
  };

  contentInner.querySelectorAll('.eq10-slider').forEach((sl) => {
    sl.oninput = function () {
      const idx = Number(this.dataset.band);
      const val = Number(this.value) || 0;
      cur.eqBands10[idx] = val;
      cur.eqPreset = 'custom';
      const presetSel = $('#setEqPreset');
      if (presetSel) presetSel.value = 'custom';
      syncEqPresetChips('custom');
      const vl = document.getElementById(`eq10Val_${idx}`);
      if (vl) vl.textContent = val > 0 ? '+' + val : String(val);
      updateEqCurveSvg(cur.eqBands10);
      applySettings(cur);
      debounceSave(cur);
    };
  });

  $('#setCrossfade').oninput = function () {
    cur.crossfadeSeconds = Number(this.value);
    $('#crossfadeVal').textContent = cur.crossfadeSeconds ? cur.crossfadeSeconds + ' s' : tr('set_crossfade_off');
    applySettings(cur);
    debounceSave(cur);
  };

  const smartQueueToggle = $('#setSmartQueue');
  if (smartQueueToggle) {
    smartQueueToggle.onclick = function () {
      cur.smartQueueEnabled = cur.smartQueueEnabled === false;
      this.classList.toggle('active', cur.smartQueueEnabled);
      this.setAttribute('aria-checked', String(cur.smartQueueEnabled));
      applySettings(cur);
      debounceSave(cur);
    };
  }

  // System tools: yt-dlp updater & GitHub release checker
  const ytdlpBtn = $('#updateYtDlpBtn');
  if (ytdlpBtn) {
    ytdlpBtn.onclick = async () => {
      if (!bridge.updateYtDlp) return;
      ytdlpBtn.disabled = true;
      ytdlpBtn.textContent = tr('set_ytdlp_updating');
      try {
        const res = await bridge.updateYtDlp();
        if (res && res.ok) showToast(tr('set_ytdlp_ok'), 'success');
        else showToast(tr('set_ytdlp_err'), 'error');
      } catch (err) {
        showToast(tr('set_ytdlp_err') + ': ' + err.message, 'error');
      } finally {
        ytdlpBtn.disabled = false;
        ytdlpBtn.textContent = tr('set_ytdlp_btn');
      }
    };
  }

  const checkUpdBtn = $('#checkAppUpdateBtn');
  if (checkUpdBtn) {
    checkUpdBtn.onclick = async () => {
      if (!bridge.checkAppUpdate) return;
      checkUpdBtn.disabled = true;
      checkUpdBtn.textContent = tr('set_update_checking');
      try {
        const res = await bridge.checkAppUpdate(ver);
        if (res && res.hasUpdate && res.latestVersion) {
          showUpdateModal(res);
        } else {
          showToast(tr('set_update_latest', { ver }), 'info');
        }
      } catch (err) {
        showError(err.message);
      } finally {
        checkUpdBtn.disabled = false;
        checkUpdBtn.textContent = tr('set_update_btn');
      }
    };
  }

  const autoUpdToggle = $('#setAutoCheckUpdates');
  if (autoUpdToggle) {
    autoUpdToggle.onclick = function () {
      cur.autoCheckUpdates = cur.autoCheckUpdates === false;
      this.classList.toggle('active', cur.autoCheckUpdates);
      this.setAttribute('aria-checked', String(cur.autoCheckUpdates));
      applySettings(cur);
      debounceSave(cur);
    };
  }

  $('#exportBackupBtn').onclick = async () => {
    try {
      const result = await bridge.exportBackup();
      if (!result.canceled) showToast('MintPy backup exported', 'success');
    } catch (error) {
      showError('Export failed: ' + error.message);
    }
  };

  $('#importBackupBtn').onclick = async () => {
    if (!window.confirm(tr('set_restore') + '?')) return;
    try {
      const result = await bridge.importBackup();
      if (result.canceled) return;
      cancelCrossfade();
      for (const deck of [deckA, deckB]) { deck.pause(); deck.removeAttribute('src'); deck.load(); }
      audio = deckA; spareAudio = deckB; currentTrack = null; currentIndex = -1; isPlaying = false;
      for (const [deck, value] of [[deckA, 1], [deckB, 0]]) {
        const nodes = deckNodes.get(deck);
        if (nodes && audioCtx) { nodes.gain.gain.cancelScheduledValues(audioCtx.currentTime); nodes.gain.gain.setValueAtTime(value, audioCtx.currentTime); }
      }
      await loadAndApplySettings();
      await restorePlaybackQueue();
      renderView(currentView);
      showToast('Backup restored', 'success');
    } catch (error) {
      showError('Restore failed: ' + error.message);
    }
  };

  const importBtn = $('#importUrlBtn');
  const importInput = $('#importUrlInput');
  const importStatus = $('#importStatus');
  if (importBtn && importInput && importStatus) {
    const doImport = async () => {
      const url = importInput.value.trim();
      if (!url) return showError('Paste a playlist or album link');
      importBtn.disabled = true;
      importBtn.textContent = tr('pl_modal_importing');
      importStatus.style.display = 'block';
      importStatus.style.color = 'var(--gold)';
      importStatus.textContent = tr('pl_modal_transferring');
      try {
        const pl = await bridge.importPlaylistFromUrl(url);
        importStatus.style.color = 'var(--green)';
        importStatus.textContent = `"${pl.name}" (${pl.trackCount})`;
        importInput.value = '';
        showToast(`"${pl.name}" (${pl.trackCount})`, 'success');
        setTimeout(() => { renderView('playlist-' + pl.id); }, 1000);
      } catch (err) {
        importStatus.style.color = 'var(--red)';
        importStatus.textContent = err.message;
        showError(err.message);
      } finally {
        importBtn.disabled = false;
        importBtn.textContent = tr('pl_modal_import_btn');
      }
    };
    importBtn.onclick = doImport;
    importInput.onkeydown = (e) => { if (e.key === 'Enter') doImport(); };
  }

  refreshCacheInfo();
  const clearCacheBtn = $('#clearAudioCacheBtn');
  if (clearCacheBtn) {
    clearCacheBtn.onclick = async () => {
      clearCacheBtn.disabled = true;
      try {
        await bridge.clearAudioCache?.();
        await refreshCacheInfo();
        showToast(tr('set_cache_cleared'), 'info');
      } catch (e) {
        showError(e.message);
      } finally {
        clearCacheBtn.disabled = false;
      }
    };
  }

  const lanSyncBtn = $('#lanSyncToggleBtn');
  const lanSyncPanel = $('#lanSyncPanel');
  const lanSyncCanvas = $('#lanSyncQrCanvas');
  const lanSyncUrlEl = $('#lanSyncUrlText');
  const lanSyncPinEl = $('#lanSyncPinText');
  if (lanSyncBtn && lanSyncPanel) {
    lanSyncBtn.onclick = async () => {
      if (_lanSyncActive) {
        await bridge.stopLanSync?.();
        _lanSyncActive = false;
        lanSyncPanel.style.display = 'none';
        lanSyncBtn.textContent = tr('set_lansync_start');
        return;
      }
      lanSyncBtn.disabled = true;
      try {
        const res = await bridge.startLanSync?.();
        if (res && res.ok && res.url) {
          _lanSyncActive = true;
          lanSyncPanel.style.display = 'flex';
          lanSyncBtn.textContent = tr('set_lansync_stop');
          if (lanSyncUrlEl) {
            lanSyncUrlEl.textContent = res.url;
            lanSyncUrlEl.onclick = () => {
              navigator.clipboard?.writeText(res.url).catch(() => {});
              showToast('Copied!', 'info');
            };
          }
          if (lanSyncPinEl) lanSyncPinEl.textContent = res.pin || '------';
          if (lanSyncCanvas && window.MintPyQR?.drawToCanvas) {
            window.MintPyQR.drawToCanvas(lanSyncCanvas, res.url, 148);
          }
        } else {
          showError(res?.error || 'LAN Sync unavailable');
        }
      } catch (e) {
        showError(e.message);
      } finally {
        lanSyncBtn.disabled = false;
      }
    };
  }
}

const keyLabelsRu = {
  'play-pause': 'Воспроизведение / Пауза',
  'seek-forward': 'Перемотка вперёд (+5 с)',
  'seek-back': 'Перемотка назад (-5 с)',
  'vol-up': 'Громкость выше',
  'vol-down': 'Громкость ниже',
  'mute-toggle': 'Без звука (глобально)',
  'toggle-island': 'Мини-островок (глобально)',
  'next-track': 'Следующий трек (глобально)',
  'prev-track': 'Предыдущий трек (глобально)'
};

const keyLabelsEn = {
  'play-pause': 'Play / Pause',
  'seek-forward': 'Seek Forward (+5 s)',
  'seek-back': 'Seek Back (-5 s)',
  'vol-up': 'Volume Up',
  'vol-down': 'Volume Down',
  'mute-toggle': 'Mute (global)',
  'toggle-island': 'Dynamic Island (global)',
  'next-track': 'Next Track (global)',
  'prev-track': 'Previous Track (global)'
};

function renderKeybinds(s) {
  const merged = Object.assign({}, defaultKeys, s.keybinds || {});
  const list = $('#keybindsList');
  if (!list) return;
  list.innerHTML = '';
  const labels = (window.MintPyI18n?.getLang?.() === 'en') ? keyLabelsEn : keyLabelsRu;
  Object.entries(labels).forEach(([id, label]) => {
    const row = document.createElement('div');
    row.className = 'setting-row';
    row.innerHTML = `<label>${escHtml(label)}</label><span class="keybind-btn" data-action="${id}" tabindex="0">${escHtml(merged[id])}</span>`;
    row.querySelector('.keybind-btn').onclick = function () {
      this.classList.add('capturing');
      this.textContent = '...';
      const handler = (e) => {
        if (e.key === 'Escape' || e.code === 'Escape') {
          this.textContent = merged[id];
          this.classList.remove('capturing');
          document.removeEventListener('keydown', handler, true);
          return;
        }
        if (isModifierKeyEvent(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const key = eventToBindKey(e);
        if (!key) return;
        this.textContent = key;
        this.classList.remove('capturing');
        if (!s.keybinds) s.keybinds = {};
        s.keybinds[id] = key;
        keybinds[id] = key;
        if (id === 'mute-toggle' || id === 'toggle-island' || id === 'next-track' || id === 'prev-track') {
          syncGlobalMute(true);
        }
        debounceSave(s);
        document.removeEventListener('keydown', handler, true);
      };
      document.addEventListener('keydown', handler, true);
    };
    list.appendChild(row);
  });
}

// ==================== STARTUP UPDATE MODAL ====================
let _startupUpdateChecked = false;
function scheduleStartupUpdateCheck() {
  if (_startupUpdateChecked) return;
  _startupUpdateChecked = true;
  if (uiSettings.autoCheckUpdates === false || !bridge.checkAppUpdate) return;
  const curVer = window.MintPyUtils?.VERSION || '6.2.2';
  setTimeout(async () => {
    try {
      if (uiSettings.autoCheckUpdates === false) return;
      const res = await bridge.checkAppUpdate(curVer);
      if (res && res.ok && res.hasUpdate && res.latestVersion) {
        showUpdateModal(res);
      }
    } catch (_) {}
  }, 2500);
}

function showUpdateModal(info) {
  if (!info || document.querySelector('.update-modal-overlay')) return;
  const curVer = String(info.currentVersion || window.MintPyUtils?.VERSION || '6.2.2').replace(/^v/i, '');
  const newVer = String(info.latestVersion || '').replace(/^v/i, '');
  const releaseUrl = info.url || info.htmlUrl || 'https://github.com/dasert45t15/MintPy/releases/latest';
  const rawNotes = String(info.notes || '').trim();
  const shortNotes = rawNotes.length > 900 ? rawNotes.slice(0, 900) + '...' : rawNotes;

  const overlay = document.createElement('div');
  overlay.className = 'update-modal-overlay';
  overlay.innerHTML = `
    <div class="update-modal" role="dialog" aria-modal="true">
      <div class="update-modal-glow" aria-hidden="true"></div>
      <div class="update-modal-head">
        <img class="update-modal-logo" src="../assets/mintpy-logo.png" alt="MintPy">
        <div class="update-modal-titles">
          <span class="update-modal-badge">${escHtml(tr('upd_modal_badge'))}</span>
          <h3>${escHtml(tr('upd_modal_title'))}</h3>
        </div>
      </div>
      <div class="update-modal-ver">
        <span>v${escHtml(curVer)}</span>
        <span aria-hidden="true">→</span>
        <span class="ver-new">v${escHtml(newVer)}</span>
      </div>
      <p class="update-modal-sub">${escHtml(tr('upd_modal_sub'))}</p>
      ${shortNotes ? `<div class="update-modal-notes">${escHtml(shortNotes)}</div>` : ''}
      <div class="update-modal-actions">
        <button type="button" class="update-modal-btn-primary" id="updModalDownloadBtn">${escHtml(tr('upd_modal_download'))}</button>
        <div class="update-modal-secondary-row">
          <button type="button" class="update-modal-btn-secondary" id="updModalLaterBtn">${escHtml(tr('upd_modal_later'))}</button>
          <button type="button" class="update-modal-btn-ghost" id="updModalNeverBtn">${escHtml(tr('upd_modal_never'))}</button>
        </div>
      </div>
    </div>`;

  document.body.appendChild(overlay);
  const closeModal = () => closeModalSmooth(overlay);
  overlay.onclick = (e) => { if (e.target === overlay) closeModal(); };

  const dlBtn = overlay.querySelector('#updModalDownloadBtn');
  if (dlBtn) {
    dlBtn.onclick = async () => {
      try {
        if (bridge.openExternalUrl) await bridge.openExternalUrl(releaseUrl);
        else window.open(releaseUrl, '_blank', 'noopener');
      } catch (_) {}
      closeModal();
    };
  }

  const laterBtn = overlay.querySelector('#updModalLaterBtn');
  if (laterBtn) {
    laterBtn.onclick = () => closeModal();
  }

  const neverBtn = overlay.querySelector('#updModalNeverBtn');
  if (neverBtn) {
    neverBtn.onclick = async () => {
      uiSettings.autoCheckUpdates = false;
      const tgl = $('#setAutoCheckUpdates');
      if (tgl) {
        tgl.classList.remove('active');
        tgl.setAttribute('aria-checked', 'false');
      }
      try { await bridge.saveSettings?.(uiSettings); } catch (_) {}
      showToast(tr('upd_modal_muted_toast'), 'info');
      closeModal();
    };
  }
}

// ==================== ACCURATE MUSIC WAVE RECOMMENDATIONS ====================
let autoQueueInProgress = false;
window._smartRecommendations = null;

function extractYtVideoId(track) {
  if (!track || !track.id) return '';
  const raw = String(track.id);
  if (!raw.startsWith('yt:') || raw.startsWith('yt:ytsearch:')) return '';
  const vid = raw.slice(3).trim();
  return /^[A-Za-z0-9_-]{11}$/.test(vid) ? vid : '';
}

async function fetchSmartRecommendations(forceRefresh = false) {
  if (!forceRefresh && Array.isArray(window._smartRecommendations) && window._smartRecommendations.length > 0) {
    return window._smartRecommendations;
  }

  const [history, favs] = await Promise.all([
    bridge.getHistory().catch(() => []),
    bridge.getFavorites().catch(() => [])
  ]);

  const knownIds = new Set([
    ...(queue || []).map((t) => t.id),
    currentTrack ? currentTrack.id : null
  ].filter(Boolean));

  // Build up to 3 concrete YouTube song seeds from what the user ACTUALLY listens to
  const seeds = [];
  const usedSeedIds = new Set();
  const pushSeed = (track, reasonKey) => {
    const vid = extractYtVideoId(track);
    if (!vid || usedSeedIds.has(vid)) return;
    usedSeedIds.add(vid);
    seeds.push({ vid, track, reason: tr(reasonKey) });
  };

  if (currentTrack) pushSeed(currentTrack, 'rec_reason_current');
  for (const f of favs.slice(0, 6)) {
    if (seeds.length >= 3) break;
    pushSeed(f, 'rec_reason_fav');
  }
  for (const h of history.slice(0, 10)) {
    if (seeds.length >= 3) break;
    pushSeed(h, 'rec_reason_hist');
  }

  const results = [];
  const artistCap = new Map();
  const canAddTrack = (t) => {
    if (!t || !t.id || knownIds.has(t.id)) return false;
    if (window.MintPyUtils?.isLikelyMusicTrack && !window.MintPyUtils.isLikelyMusicTrack(t)) return false;
    const artKey = String(t.artist || '').toLowerCase().trim();
    if (artKey && (artistCap.get(artKey) || 0) >= 2) return false;
    return true;
  };
  const commitTrack = (t, reason) => {
    knownIds.add(t.id);
    const artKey = String(t.artist || '').toLowerCase().trim();
    if (artKey) artistCap.set(artKey, (artistCap.get(artKey) || 0) + 1);
    t._matchReason = reason;
    results.push(t);
  };

  if (seeds.length > 0 && typeof bridge.getRelatedTracks === 'function') {
    const lists = await Promise.all(
      seeds.map((s) => bridge.getRelatedTracks(s.vid).catch(() => []))
    );
    // Round-robin interleave across seed waves for rich variety in the user's exact vibe
    for (let idx = 0; idx < 12 && results.length < 8; idx++) {
      for (let sIdx = 0; sIdx < lists.length && results.length < 8; sIdx++) {
        const candidate = lists[sIdx]?.[idx];
        if (candidate && canAddTrack(candidate)) {
          commitTrack(candidate, seeds[sIdx].reason);
        }
      }
    }
  }

  // Fallback for users who only played local tracks or unresolved tracks so far
  if (results.length < 6) {
    const artistScores = new Map();
    const bump = (a, w) => {
      const clean = String(a || '').replace(/[\r\n\t]+/g, ' ').trim();
      if (!clean || clean.length < 2 || /^unknown/i.test(clean)) return;
      artistScores.set(clean, (artistScores.get(clean) || 0) + w);
    };
    if (currentTrack?.artist) bump(currentTrack.artist, 10);
    favs.slice(0, 12).forEach((f) => bump(f.artist, 6));
    history.slice(0, 20).forEach((h, i) => bump(h.artist, i < 6 ? 4 : 2));

    const topArtists = Array.from(artistScores.entries())
      .sort((a, b) => b[1] - a[1])
      .map((e) => e[0])
      .slice(0, 3);

    for (const artist of topArtists) {
      if (results.length >= 8) break;
      try {
        const found = await bridge.searchTracks(artist);
        if (Array.isArray(found)) {
          for (const item of found) {
            if (canAddTrack(item)) {
              commitTrack(item, tr('rec_reason_hist'));
              if (results.length >= 8) break;
            }
          }
        }
      } catch (_) {}
    }
  }

  // Only on a brand-new empty profile with zero listening data
  if (results.length === 0 && history.length === 0 && favs.length === 0 && !currentTrack) {
    try {
      const starter = await bridge.searchTracks('chillhop lofi instrumental');
      if (Array.isArray(starter)) {
        for (const item of starter) {
          if (canAddTrack(item)) {
            commitTrack(item, tr('rec_reason_default'));
            if (results.length >= 6) break;
          }
        }
      }
    } catch (_) {}
  }

  window._smartRecommendations = results;
  return results;
}

async function maybeAutoQueueRecommended() {
  if (autoQueueInProgress) return;
  if (uiSettings.smartQueueEnabled === false) return;
  autoQueueInProgress = true;
  try {
    const recs = await fetchSmartRecommendations(true);
    if (!recs || !recs.length) return;
    const toAdd = recs.slice(0, 3);
    for (const t of toAdd) {
      if (!queue.some((q) => q.id === t.id)) queue.push(t);
    }
    persistPlaybackQueue();
    renderQueue();
    showToast('✨ ' + tr('rec_title'), 'info');
  } catch (err) {
    console.warn('Auto-queue recommendation failed:', err);
  } finally {
    autoQueueInProgress = false;
  }
}

async function playRecommendedMix() {
  showToast('✨ ' + tr('rec_loading'), 'info');
  const recs = await fetchSmartRecommendations(true);
  if (!recs || !recs.length) {
    showToast(tr('rec_empty'), 'info');
    return;
  }
  queue = [...recs];
  playTrack(queue[0], 0);
  persistPlaybackQueue();
  renderQueue();
}

async function renderHomeRecommendations() {
  const container = $('#homeRecommendationsContainer');
  if (!container) return;
  container.innerHTML = `
    <div class="home-recommendations">
      <div class="rec-header">
        <div class="rec-title-group">
          <span class="rec-badge">${tr('rec_badge')}</span>
          <h3>${tr('rec_title')}</h3>
          <p class="muted">${tr('rec_desc')}</p>
        </div>
        <button class="search-btn rec-play-all-btn" id="playRecMixBtn">
          ${icon('play')} ${tr('rec_play_btn')}
        </button>
      </div>
      <div class="rec-track-grid" id="recTrackGrid">
        <div class="rec-loading-shimmer">${tr('rec_loading')}</div>
      </div>
    </div>`;

  const btn = $('#playRecMixBtn');
  if (btn) btn.onclick = () => playRecommendedMix();

  try {
    const recs = await fetchSmartRecommendations();
    const grid = $('#recTrackGrid');
    if (!grid) return;
    if (!recs || !recs.length) {
      grid.innerHTML = `<div class="rec-loading-shimmer">${tr('rec_empty')}</div>`;
      return;
    }
    grid.innerHTML = recs.map((t, i) => {
      const art = safeArtwork(t.artwork) || '../assets/mintpy-logo.png';
      const reason = t._matchReason || tr('rec_reason_default');
      return `
        <div class="rec-card" data-id="${escHtml(t.id)}" style="--row-i:${Math.min(i, 10)}">
          <div class="rec-card-art-wrap">
            <img class="rec-card-art" src="${art}" alt="">
            <div class="rec-card-overlay-play">${icon('play')}</div>
          </div>
          <div class="rec-card-meta">
            <span class="rec-card-title" title="${escHtml(t.title)}">${escHtml(t.title)}</span>
            <span class="rec-card-artist" title="${escHtml(t.artist)}">${escHtml(t.artist)}</span>
            <span class="rec-card-reason">${escHtml(reason)}</span>
          </div>
          <button class="rec-card-add-btn" title="${tr('act_play_next')}" data-action="add-next">
            ${icon('playlist-add')}
          </button>
        </div>`;
    }).join('');

    grid.querySelectorAll('.rec-card').forEach((card) => {
      const id = card.dataset.id;
      const track = recs.find((r) => r.id === id);
      if (!track) return;
      card.onclick = (e) => {
        if (e.target.closest('.rec-card-add-btn')) {
          e.stopPropagation();
          playNextTrack(track);
          return;
        }
        playTrack(track, 0, [track, ...recs.filter((r) => r.id !== id)]);
      };
    });
  } catch (err) {
    console.warn('Render recommendations error:', err);
  }
}

// ==================== HOME ====================

function renderHome() {
  if (currentTrack) {
    const artwork = safeArtwork(currentTrack.artwork) || '../assets/mintpy-logo.png';
    contentInner.innerHTML = `
      <section class="home-player" data-track-id="${escHtml(currentTrack.id)}">
        <div class="home-art-stage">
          <div class="home-vinyl ${isPlaying ? 'playing' : ''}" aria-hidden="true">
            <img class="home-vinyl-label" src="${artwork}" alt="">
            <span class="home-vinyl-hole"></span>
          </div>
          <img class="home-cover" src="${artwork}" alt="${escHtml(currentTrack.title)}">
        </div>
        <div class="home-track-copy">
          <span class="home-eyebrow">${window.__stylePhrases ? window.__stylePhrases.eyebrow : 'NOW PLAYING'}</span>
          <h2>${escHtml(currentTrack.title)}</h2>
          <p>${escHtml(currentTrack.artist)}</p>
        </div>
        <div class="home-timeline">
          <span id="homeCurTime">${fmt(audio.currentTime)}</span>
          <div class="seek-bar home-seek">
            <div class="seek-fill" id="homeSeekFill"></div>
          </div>
          <span id="homeTotTime">${audio.duration && isFinite(audio.duration) ? fmt(audio.duration) : '--:--'}</span>
        </div>
      </section>
      <div id="homeRecommendationsContainer"></div>`;
  } else {
    contentInner.innerHTML = `
      <div class="empty">
        <img class="home-brand-logo" src="../assets/mintpy-logo.png" alt="MintPy">
        <h2>MintPy</h2>
        <p class="muted">${tr('home_subtitle')}</p>
        <small class="muted">${window.__stylePhrases ? window.__stylePhrases.empty : '静けさの中に、音がある'}</small>
      </div>
      <div id="homeRecommendationsContainer"></div>`;
  }
  const homeSeek = contentInner.querySelector('.home-seek');
  if (homeSeek) {
    homeSeek.onclick = (e) => {
      if (!audio.duration || !isFinite(audio.duration)) return;
      const r = homeSeek.getBoundingClientRect();
      audio.currentTime = Math.max(0, Math.min(audio.duration, ((e.clientX - r.left) / r.width) * audio.duration));
      updateTimelineUI(true);
    };
  }
  updateTimelineUI();
  renderHomeRecommendations();
  if (currentTrack) {
    triggerAnim(contentInner.querySelector('.home-cover'), 'track-swap', 420);
    triggerAnim(contentInner.querySelector('.home-track-copy'), 'track-swap', 340);
  }
}

function updateTimelineUI(forceSmTc = false) {
  const duration = audio.duration;
  const hasDuration = duration && isFinite(duration);
  const percent = hasDuration ? Math.max(0, Math.min(100, (audio.currentTime / duration) * 100)) : 0;

  seekFill.style.width = percent + '%';
  curTime.textContent = fmt(audio.currentTime);
  totTime.textContent = hasDuration ? fmt(duration) : '--:--';

  const homeFill = $('#homeSeekFill');
  const homeCurrent = $('#homeCurTime');
  const homeTotal = $('#homeTotTime');
  if (homeFill) homeFill.style.width = percent + '%';
  if (homeCurrent) homeCurrent.textContent = fmt(audio.currentTime);
  if (homeTotal) homeTotal.textContent = hasDuration ? fmt(duration) : '--:--';
  syncMiniPlayer();
  syncDesktopMediaSession(forceSmTc);
}

function syncHomePlayer() {
  if (currentView !== 'home') return;
  const homePlayer = contentInner.querySelector('.home-player');
  if (!currentTrack || !homePlayer || homePlayer.dataset.trackId !== String(currentTrack.id)) {
    renderHome();
    return;
  }
  homePlayer.querySelector('.home-vinyl')?.classList.toggle('playing', isPlaying);
  updateTimelineUI();
}

// ==================== SEARCH ====================

function renderSearch() {
  contentInner.innerHTML = '';
  const searchBar = document.createElement('div');
  searchBar.className = 'search-bar';
  const inp = document.createElement('input');
  inp.className = 'search-input';
  inp.id = 'searchInp';
  inp.placeholder = tr('search_placeholder');
  inp.autocomplete = 'off';
  if (window._lastSearchQuery) inp.value = window._lastSearchQuery;
  const btn = document.createElement('button');
  btn.className = 'search-btn';
  btn.id = 'searchBtn';
  btn.textContent = tr('search_btn');
  searchBar.appendChild(inp);
  searchBar.appendChild(btn);
  const results = document.createElement('div');
  results.className = 'track-list';
  results.id = 'results';
  contentInner.appendChild(searchBar);
  contentInner.appendChild(results);
  btn.onclick = doSearch;
  inp.onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  if (Array.isArray(window._searchTracks) && window._searchTracks.length) {
    renderTrackList(results, window._searchTracks, 'search');
  } else {
    setTimeout(() => inp.focus(), 50);
  }
}

async function doSearch() {
  const q = $('#searchInp').value.trim();
  if (!q) return;
  window._lastSearchQuery = q;
  const res = $('#results');
  res.innerHTML = `<div class="empty">${tr('searching')}</div>`;
  let tracks;
  try {
    tracks = await bridge.searchTracks(q);
  } catch (e) {
    const msg = String(e.message || e).replace(/^Error invoking remote method 'search-tracks':\s*(Error:\s*)?/, '');
    res.innerHTML = `<div class="empty"><h2>${tr('search_err_title')}</h2><p>${escHtml(msg)}</p><p class="muted">${tr('search_err_hint')}</p></div>`;
    return;
  }
  if (!tracks || !tracks.length) {
    res.innerHTML = `<div class="empty">${tr('search_empty')}</div>`;
    return;
  }
  window._searchTracks = tracks;
  renderTrackList(res, tracks, 'search');
  tracks.slice(0, 2).forEach(prefetchYtStream);
}

function playFromSearch(track, index, tracks) { playTrack(track, index, tracks); }

// ==================== LOCAL LIBRARY (SUB-TABS + VIRTUAL CHUNKS) ====================

window._libTab = 'tracks';
window._libGroupFilter = null;

function renderLibrary() {
  contentInner.innerHTML = `
    <div class="library-header">
      <div>
        <h2>${icon('folder')} ${tr('lib_title')}</h2>
        <p class="muted" id="libraryCount">${tr('lib_loading')}</p>
      </div>
      <div class="library-actions">
        <button class="search-btn" id="rescanAllBtn">${tr('lib_rescan')}</button>
        <button class="search-btn" id="scanLocalBtn">${tr('lib_add_folder')}</button>
        <button class="search-btn" id="removeMissingBtn">${tr('lib_remove_missing')}</button>
      </div>
    </div>
    <div class="lib-tabs" id="libTabs">
      <button class="lib-tab-btn ${window._libTab === 'tracks' ? 'active' : ''}" data-libtab="tracks">${tr('lib_tab_tracks')}</button>
      <button class="lib-tab-btn ${window._libTab === 'artists' ? 'active' : ''}" data-libtab="artists">${tr('lib_tab_artists')}</button>
      <button class="lib-tab-btn ${window._libTab === 'albums' ? 'active' : ''}" data-libtab="albums">${tr('lib_tab_albums')}</button>
      <button class="lib-tab-btn ${window._libTab === 'folders' ? 'active' : ''}" data-libtab="folders">${tr('lib_tab_folders')}</button>
    </div>
    <div class="library-toolbar">
      <input class="search-input" id="librarySearch" placeholder="${tr('lib_search_ph')}">
      <select id="librarySort">
        <option value="title">${tr('lib_sort_title')}</option>
        <option value="artist">${tr('lib_sort_artist')}</option>
        <option value="album">${tr('lib_sort_album')}</option>
        <option value="duration">${tr('lib_sort_duration')}</option>
      </select>
    </div>
    <div id="libGroupBannerWrap"></div>
    <div class="track-list" id="localList"></div>`;

  $('#scanLocalBtn').onclick = scanLocal;
  $('#rescanAllBtn').onclick = rescanLibrary;
  $('#removeMissingBtn').onclick = removeMissingLibraryTracks;
  $('#librarySearch').oninput = renderLibraryTracks;
  $('#librarySort').onchange = renderLibraryTracks;
  $('#libTabs').onclick = (e) => {
    const btn = e.target.closest('[data-libtab]');
    if (!btn) return;
    window._libTab = btn.dataset.libtab;
    window._libGroupFilter = null;
    $$('#libTabs .lib-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    renderLibraryTracks();
  };

  bridge.getLibrary().then((lib) => {
    window._libraryFolders = lib.folders || [];
    window._localTracks = lib.tracks || [];
    renderLibraryTracks();
  }).catch((error) => {
    $('#libraryCount').textContent = 'Error';
    console.error('Library load error:', error);
  });
}

function getTrackFolder(track) {
  const fp = String(track?.filepath || '');
  const idx = Math.max(fp.lastIndexOf('\\'), fp.lastIndexOf('/'));
  return idx > 0 ? fp.slice(0, idx) : 'Local';
}

function renderLibraryTracks() {
  const list = $('#localList');
  const bannerWrap = $('#libGroupBannerWrap');
  if (!list) return;
  const all = window._localTracks || [];
  const query = ($('#librarySearch')?.value || '').trim().toLowerCase();
  const sortKey = $('#librarySort')?.value || 'title';
  const tab = window._libTab || 'tracks';
  const gf = window._libGroupFilter;

  if (bannerWrap) bannerWrap.innerHTML = '';

  const filteredByQuery = all.filter((track) =>
    [track.title, track.artist, track.album, track.filepath].some((v) => String(v || '').toLowerCase().includes(query))
  );

  // Group directory view for Artists / Albums / Folders when no specific group is selected
  if (tab !== 'tracks' && !gf) {
    const groups = new Map();
    for (const t of filteredByQuery) {
      const key = tab === 'artists'
        ? (t.artist || 'Unknown Artist')
        : (tab === 'albums' ? (t.album || 'Single / Unknown Album') : getTrackFolder(t));
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    const sortedGroups = Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: 'base' }));
    const countEl = $('#libraryCount');
    if (countEl) countEl.textContent = tr('lib_count', { shown: filteredByQuery.length, total: all.length });
    if (!sortedGroups.length) {
      list.innerHTML = `<div class="empty">${all.length ? tr('lib_no_match') : tr('lib_empty')}</div>`;
      return;
    }
    list.innerHTML = sortedGroups.map(([name, cnt], i) => `
      <div class="pl-row" data-group-name="${escHtml(name)}" style="--row-i:${Math.min(i, 14)}">
        <span class="pl-icon">${icon(tab === 'folders' ? 'folder' : 'music')}</span>
        <div class="info">
          <span class="ttl">${escHtml(name)}</span>
          <span class="art">${tr('pl_tracks_count', { n: cnt })}</span>
        </div>
      </div>`).join('');
    list.onclick = (e) => {
      const row = e.target.closest('[data-group-name]');
      if (!row) return;
      window._libGroupFilter = { type: tab, value: row.dataset.groupName };
      renderLibraryTracks();
    };
    return;
  }

  let tracks = filteredByQuery;
  if (gf) {
    tracks = tracks.filter((t) => {
      const key = gf.type === 'artists'
        ? (t.artist || 'Unknown Artist')
        : (gf.type === 'albums' ? (t.album || 'Single / Unknown Album') : getTrackFolder(t));
      return key === gf.value;
    });
    if (bannerWrap) {
      bannerWrap.innerHTML = `
        <div class="lib-filter-banner">
          <div><b>${escHtml(gf.value)}</b> · <span class="muted">${tracks.length}</span></div>
          <div style="display:flex;gap:8px;">
            <button class="search-btn" id="libPlayGroupBtn" style="padding:0 12px;">${icon('play')} ${tr('pl_play_all_btn')}</button>
            <button class="search-btn" id="libBackGroupsBtn" style="padding:0 12px;">${tr('lib_back_all')}</button>
          </div>
        </div>`;
      $('#libBackGroupsBtn').onclick = () => {
        window._libGroupFilter = null;
        renderLibraryTracks();
      };
      $('#libPlayGroupBtn').onclick = () => {
        if (tracks.length) playTrack(tracks[0], 0, tracks);
      };
    }
  }

  tracks.sort((a, b) => sortKey === 'duration'
    ? (a.duration || 0) - (b.duration || 0)
    : String(a[sortKey] || '').localeCompare(String(b[sortKey] || ''), undefined, { sensitivity: 'base' }));

  const count = $('#libraryCount');
  if (count) count.textContent = tr('lib_count', { shown: tracks.length, total: all.length });
  if (!tracks.length) {
    list.innerHTML = `<div class="empty">${all.length ? tr('lib_no_match') : tr('lib_empty')}</div>`;
    return;
  }
  renderTrackList(list, tracks, 'local');
}

async function scanLocal() {
  const folder = await bridge.pickFolder();
  if (!folder) return;
  const list = $('#localList');
  list.innerHTML = `<div class="empty">${tr('lib_scanning')}</div>`;
  const result = await bridge.scanFolder(folder);
  if (result && result.error) {
    list.innerHTML = '<div class="empty">' + escHtml(result.error) + '</div>';
    return;
  }
  window._libraryFolders = [...new Set([...(window._libraryFolders || []), folder])];
  const lib = await bridge.getLibrary();
  window._localTracks = lib.tracks || [];
  renderLibraryTracks();
}

async function rescanLibrary() {
  const button = $('#rescanAllBtn'), list = $('#localList');
  const folders = window._libraryFolders || [];
  if (!folders.length) { showToast(tr('lib_add_first'), 'info'); return; }
  button.disabled = true;
  list.innerHTML = `<div class="empty">${tr('lib_rescanning')}</div>`;
  try {
    for (const folder of folders) {
      const result = await bridge.scanFolder(folder);
      if (result?.error) console.warn('Could not rescan folder:', folder, result.error);
    }
    const lib = await bridge.getLibrary();
    window._localTracks = lib.tracks || [];
    renderLibraryTracks();
    showToast(tr('lib_rescanned'), 'success');
  } catch (error) {
    showError('Rescan failed: ' + error.message);
  } finally {
    button.disabled = false;
  }
}

async function removeMissingLibraryTracks() {
  const missing = await bridge.getMissingLibraryTracks();
  if (!missing.length) { showToast(tr('lib_no_missing'), 'info'); return; }
  if (!window.confirm(tr('lib_confirm_missing', { n: missing.length }))) return;
  const result = await bridge.removeMissingLibraryTracks(missing.map((track) => track.filepath));
  window._localTracks = result.tracks || [];
  renderLibraryTracks();
  showToast(tr('lib_removed_missing', { n: result.removed }), 'success');
}

// ==================== FAVORITES & HISTORY ====================

async function renderFavorites() {
  contentInner.innerHTML = `<h2 style="padding:20px;">${icon('heart')} ${tr('fav_title')}</h2><div class="track-list" id="favList"></div>`;
  const favs = await bridge.getFavorites();
  const list = $('#favList');
  if (!favs.length) {
    list.innerHTML = `<div class="empty">${tr('fav_empty')}</div>`;
    return;
  }
  window._favTracks = favs;
  renderTrackList(list, favs, 'favorite');
}

async function renderHistory() {
  contentInner.innerHTML = `
    <div class="library-header">
      <div>
        <h2>${icon('playlist')} ${tr('hist_title')}</h2>
        <p class="muted">${tr('hist_sub')}</p>
      </div>
      <button class="search-btn" id="clearHistoryBtn">${tr('hist_clear')}</button>
    </div>
    <div class="track-list" id="historyList"></div>`;
  const tracks = await bridge.getHistory(), list = $('#historyList');
  $('#clearHistoryBtn').onclick = async () => {
    if (!window.confirm(tr('hist_confirm_clear'))) return;
    await bridge.clearHistory();
    renderHistory();
  };
  if (!tracks.length) {
    list.innerHTML = `<div class="empty">${tr('hist_empty')}</div>`;
    return;
  }
  window._historyTracks = tracks;
  renderTrackList(list, tracks, 'history');
}

// ==================== PLAYLISTS ====================

async function renderPlaylists() {
  contentInner.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;padding:20px 20px 0;">
      <h2>${icon('playlist')} ${tr('pl_title')}</h2>
      <div style="display:flex;gap:8px;">
        <button class="search-btn" id="importPlaylistLinkBtn">${tr('pl_import_btn')}</button>
        <button class="search-btn" id="newPlaylistBtn">${tr('pl_new_btn')}</button>
      </div>
    </div>
    <div class="track-list" id="plList"></div>`;
  const pls = await bridge.getPlaylists();
  const list = $('#plList');
  $('#newPlaylistBtn').onclick = showCreatePlaylist;
  $('#importPlaylistLinkBtn').onclick = showImportPlaylistModal;
  if (!pls.length) {
    list.innerHTML = `<div class="empty">${tr('pl_empty')}</div>`;
    return;
  }
  list.innerHTML = pls.map((p, i) => `
    <div class="pl-row" data-playlist-id="${escHtml(p.id)}" style="--row-i:${Math.min(i, 14)}">
      <span class="pl-icon">${icon('playlist')}</span>
      <div class="info"><span class="ttl">${escHtml(p.name)}</span><span class="art">${tr('pl_tracks_count', { n: p.trackCount })}</span></div>
    </div>`).join('');
  list.onclick = (e) => {
    const row = e.target.closest('.pl-row');
    if (row) renderView('playlist-' + row.dataset.playlistId);
  };
}

function showImportPlaylistModal() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal" style="max-width:500px;">
      <h3>${tr('pl_modal_import_title')}</h3>
      <p class="muted" style="font-size:12px;margin:8px 0 14px;line-height:1.4;">${tr('pl_modal_import_desc')}</p>
      <input id="modalImportUrl" class="search-input" placeholder="https://music.yandex.ru/... / YouTube / Spotify" style="width:100%;box-sizing:border-box;">
      <div id="modalImportStatus" style="font-size:12px;margin-top:10px;display:none;"></div>
      <div style="display:flex;gap:8px;margin-top:16px;">
        <button class="search-btn" id="modalImportBtn">${tr('pl_modal_import_btn')}</button>
        <button class="search-btn" id="modalImportCancelBtn" style="background:#5b5148;border-color:#5b5148;">${tr('pl_modal_cancel')}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.onclick = (e) => { if (e.target === overlay) closeModalSmooth(overlay); };
  const inp = $('#modalImportUrl');
  const btn = $('#modalImportBtn');
  const status = $('#modalImportStatus');
  inp.focus();
  $('#modalImportCancelBtn').onclick = () => closeModalSmooth(overlay);
  const runModalImport = async () => {
    const url = inp.value.trim();
    if (!url) return;
    btn.disabled = true;
    btn.textContent = tr('pl_modal_importing');
    status.style.display = 'block';
    status.style.color = 'var(--gold)';
    status.textContent = tr('pl_modal_transferring');
    try {
      const pl = await bridge.importPlaylistFromUrl(url);
      status.style.color = 'var(--green)';
      status.textContent = `"${pl.name}" (${pl.trackCount})`;
      showToast(`"${pl.name}" (${pl.trackCount})`, 'success');
      setTimeout(() => {
        closeModalSmooth(overlay);
        renderView('playlist-' + pl.id);
      }, 900);
    } catch (err) {
      status.style.color = 'var(--red)';
      status.textContent = err.message;
      showError(err.message);
      btn.disabled = false;
      btn.textContent = tr('pl_modal_import_btn');
    }
  };
  btn.onclick = runModalImport;
  inp.onkeydown = (e) => { if (e.key === 'Enter') runModalImport(); };
}

function showCreatePlaylist() {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal">
      <h3>${tr('pl_modal_new_title')}</h3>
      <input id="plNameInput" class="search-input" placeholder="${tr('pl_modal_new_ph')}" autofocus>
      <div style="display:flex;gap:8px;margin-top:12px;">
        <button class="search-btn" id="plCreateBtn">${tr('pl_modal_create')}</button>
        <button class="search-btn" id="plCancelBtn" style="background:#5b5148;border-color:#5b5148;">${tr('pl_modal_cancel')}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.onclick = (e) => { if (e.target === overlay) closeModalSmooth(overlay); };
  const inp = $('#plNameInput');
  inp.focus();
  $('#plCancelBtn').onclick = () => closeModalSmooth(overlay);
  $('#plCreateBtn').onclick = async () => {
    const name = inp.value.trim();
    if (!name) return;
    await bridge.createPlaylist(name);
    closeModalSmooth(overlay);
    setTimeout(() => renderPlaylists(), 160);
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter') $('#plCreateBtn').click(); };
}

async function renderPlaylistDetail(plId) {
  contentInner.innerHTML = '<h2 style="padding:20px;">' + icon('playlist') + ' ...</h2><div class="track-list" id="plDetailList"></div>';
  const tracks = await bridge.getPlaylistTracks(plId);
  const allPls = await bridge.getPlaylists();
  const pl = allPls.find((p) => p.id === plId);
  contentInner.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;padding:20px 20px 0;gap:12px;">
      <h2>${icon('playlist')} ${escHtml(pl ? pl.name : 'Playlist')}</h2>
      <div style="display:flex;gap:8px;">
        ${tracks.length ? `<button class="search-btn" id="playAllPlBtn">${icon('play')} ${tr('pl_play_all_btn')}</button>` : ''}
        <button class="search-btn" id="deletePlaylistBtn">${tr('pl_delete_btn')}</button>
      </div>
    </div>
    <div class="track-list" id="plDetailList"></div>`;
  const list = $('#plDetailList');
  $('#deletePlaylistBtn').onclick = () => deletePlaylist(plId);
  const playAllBtn = $('#playAllPlBtn');
  if (playAllBtn) playAllBtn.onclick = () => playTrack(tracks[0], 0, tracks);
  if (!tracks.length) {
    list.innerHTML = `<div class="empty">${tr('pl_detail_empty')}</div>`;
    return;
  }
  window._plTracks = tracks;
  window._plId = plId;
  renderTrackList(list, tracks, 'playlist');
}

async function deletePlaylist(plId) {
  await bridge.deletePlaylist(plId);
  renderView('playlists');
}

// ==================== CHUNKED TRACK LIST RENDERER ====================

const TRACK_CHUNK_SIZE = 120;

function buildTrackRowHtml(t, i, source) {
  const isAct = currentTrack && String(currentTrack.id) === String(t.id);
  const numContent = isAct
    ? `<span class="eq-bars ${isPlaying ? '' : 'paused'}" aria-hidden="true"><i></i><i></i><i></i></span>`
    : String(i + 1);
  const idStr = String(t.id || '');
  const isYtTrack = /^yt:[A-Za-z0-9_-]{11}$/.test(idStr);
  const ytId = isYtTrack ? idStr.slice(3) : '';
  const isCached = isYtTrack && cachedTrackIds.has(ytId);
  const cacheBtnHtml = isYtTrack
    ? `<button class="track-action cache-btn${isCached ? ' cached' : ''}" data-yt-id="${escHtml(ytId)}" title="${tr(isCached ? 'act_cache_saved' : 'act_cache_save')}">⬇</button>`
    : '';
  return `
    <div class="track-row${isAct ? ' playing-row' : ''}" data-index="${i}" data-id="${escHtml(t.id)}" style="--row-i:${Math.min(i, 14)}">
      <span class="num" data-num="${i + 1}">${numContent}</span>
      <div class="info"><span class="ttl">${escHtml(t.title)}</span><span class="art">${escHtml(t.artist)}</span></div>
      <span class="dur">${fmt(t.duration)}</span>
      ${cacheBtnHtml}
      <button class="track-action fav-btn" data-id="${escHtml(t.id)}" title="${tr('act_fav')}">${icon('heart-o')}</button>
      <button class="track-action pl-add-btn" data-id="${escHtml(t.id)}" title="${tr('act_add_pl')}">${icon('plus')}</button>
      <button class="track-action play-next-btn" data-id="${escHtml(t.id)}" title="${tr('act_play_next')}">↥</button>
      ${source === 'history' ? `<button class="track-action history-remove-btn" data-id="${escHtml(t.id)}" title="${tr('act_remove_hist')}">${icon('close')}</button>` : ''}
      ${source === 'playlist' ? `<button class="track-action playlist-remove-btn" data-id="${escHtml(t.id)}" title="${tr('act_remove_pl')}">${icon('close')}</button>` : ''}
    </div>`;
}

function renderTrackList(container, tracks, source) {
  if (container._chunkObserver) {
    container._chunkObserver.disconnect();
    container._chunkObserver = null;
  }

  let renderedCount = Math.min(tracks.length, TRACK_CHUNK_SIZE);
  container.innerHTML = tracks.slice(0, renderedCount).map((t, i) => buildTrackRowHtml(t, i, source)).join('');

  if (renderedCount < tracks.length && typeof IntersectionObserver !== 'undefined') {
    const sentinel = document.createElement('div');
    sentinel.className = 'track-list-sentinel';
    sentinel.style.height = '24px';
    container.appendChild(sentinel);

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      const nextEnd = Math.min(tracks.length, renderedCount + TRACK_CHUNK_SIZE);
      if (nextEnd <= renderedCount) {
        observer.disconnect();
        sentinel.remove();
        return;
      }
      const frag = document.createElement('template');
      frag.innerHTML = tracks.slice(renderedCount, nextEnd).map((t, off) => buildTrackRowHtml(t, renderedCount + off, source)).join('');
      container.insertBefore(frag.content, sentinel);
      renderedCount = nextEnd;
      updateFavBtns(container);
      if (renderedCount >= tracks.length) {
        observer.disconnect();
        sentinel.remove();
      }
    }, { rootMargin: '320px' });

    observer.observe(sentinel);
    container._chunkObserver = observer;
  }

  let hoverTimer = null;
  let lastHoverId = '';
  container.onmouseover = (e) => {
    const row = e.target.closest('.track-row');
    if (!row) return;
    const id = row.dataset.id || '';
    if (!id.startsWith('yt:') || id === lastHoverId) return;
    lastHoverId = id;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => prefetchYtStream(id), 160);
  };
  container.onmouseleave = () => {
    lastHoverId = '';
    clearTimeout(hoverTimer);
  };

  container.onclick = async (e) => {
    const row = e.target.closest('.track-row');
    if (!row) return;
    const idx = parseInt(row.dataset.index, 10);

    if (e.target.closest('.history-remove-btn')) {
      const track = tracks[idx];
      if (!track) return;
      await bridge.removeHistoryTrack(track.id);
      tracks.splice(idx, 1);
      window._historyTracks = tracks;
      row.classList.add('row-removing');
      setTimeout(() => {
        row.remove();
        container.querySelectorAll('.track-row').forEach((r, i) => {
          r.dataset.index = i;
          const numEl = r.querySelector('.num');
          if (numEl) {
            numEl.dataset.num = String(i + 1);
            if (!r.classList.contains('playing-row')) numEl.textContent = String(i + 1);
          }
        });
        if (!tracks.length) container.innerHTML = `<div class="empty">${tr('hist_empty')}</div>`;
      }, 180);
      return;
    }

    if (e.target.closest('.playlist-remove-btn')) {
      const track = tracks[idx];
      if (!track || !window._plId) return;
      await bridge.removeFromPlaylist(window._plId, track.id);
      tracks.splice(idx, 1);
      window._plTracks = tracks;
      showToast(tr('pl_removed_toast'), 'info');
      row.classList.add('row-removing');
      setTimeout(() => {
        row.remove();
        container.querySelectorAll('.track-row').forEach((r, i) => {
          r.dataset.index = i;
          const numEl = r.querySelector('.num');
          if (numEl) {
            numEl.dataset.num = String(i + 1);
            if (!r.classList.contains('playing-row')) numEl.textContent = String(i + 1);
          }
        });
        if (!tracks.length) {
          container.innerHTML = `<div class="empty">${tr('pl_detail_empty')}</div>`;
          const playAllBtn = $('#playAllPlBtn');
          if (playAllBtn) playAllBtn.remove();
        }
      }, 180);
      return;
    }

    if (e.target.closest('.fav-btn')) {
      const btn = e.target.closest('.fav-btn');
      const track = tracks[idx];
      if (!track) return;
      const isFaved = btn.classList.contains('faved');
      window._smartRecommendations = null;
      if (!isFaved) {
        await bridge.addFavorite(track);
        if (track.id) favIdsSet.add(track.id);
        btn.classList.add('faved');
        btn.innerHTML = icon('heart');
        triggerAnim(btn, 'fav-pop', 400);
      } else {
        await bridge.removeFavorite(track.id);
        if (track.id) favIdsSet.delete(track.id);
        btn.classList.remove('faved');
        btn.innerHTML = icon('heart-o');
        if (source === 'favorite') {
          row.classList.add('row-removing');
          setTimeout(async () => {
            row.remove();
            window._favTracks = await bridge.getFavorites();
          }, 180);
        }
      }
      syncPlayerBarTrackActions();
      syncMiniPlayer();
      return;
    }

    if (e.target.closest('.cache-btn')) {
      const btn = e.target.closest('.cache-btn');
      const ytId = btn.dataset.ytId || '';
      if (!ytId) return;
      if (cachedTrackIds.has(ytId)) {
        await bridge.removeCachedTrack?.(ytId);
        cachedTrackIds.delete(ytId);
        btn.classList.remove('cached');
        btn.title = tr('act_cache_save');
        await refreshCacheInfo();
        showToast(tr('act_cache_removed'), 'info');
      } else {
        btn.classList.add('downloading');
        showToast(tr('act_cache_downloading'), 'info');
        try {
          const r = await bridge.cacheTrack?.(ytId);
          if (r && r.ok) {
            cachedTrackIds.add(ytId);
            btn.classList.add('cached');
            btn.title = tr('act_cache_saved');
            await refreshCacheInfo();
            showToast(tr('act_cache_done'), 'success');
          } else {
            showError(r?.error || 'Cache download failed');
          }
        } catch (err) {
          showError(err.message);
        } finally {
          btn.classList.remove('downloading');
        }
      }
      return;
    }

    if (e.target.closest('.play-next-btn')) {
      playNextTrack(tracks[idx]);
      return;
    }

    if (e.target.closest('.pl-add-btn')) {
      showPlaylistPicker(tracks[idx]);
      return;
    }

    if (source === 'search') playFromSearch(tracks[idx], idx, tracks);
    else if (source === 'local') playLocalTrack(tracks[idx], idx, tracks);
    else if (source === 'favorite') playTrack(tracks[idx], idx, tracks);
    else if (source === 'playlist' || source === 'history') {
      if (source === 'playlist') window._plTracks = tracks;
      playTrack(tracks[idx], idx, tracks);
    }
  };

  updateFavBtns(container);
}

async function updateFavBtns(container) {
  try {
    const favs = await bridge.getFavorites();
    const favIds = new Set(favs.map((t) => t.id));
    container.querySelectorAll('.fav-btn').forEach((btn) => {
      if (favIds.has(btn.dataset.id)) {
        btn.classList.add('faved');
        btn.innerHTML = icon('heart');
      } else {
        btn.classList.remove('faved');
        btn.innerHTML = icon('heart-o');
      }
    });
  } catch (e) { console.error('updateFavBtns error:', e); }
}

function playLocalTrack(track, index, tracks) { playTrack(track, index, tracks); }
function escHtml(s) {
  if (!s) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function safeArtwork(value) {
  if (!value) return '';
  const url = String(value);
  return /^(https:\/\/|http:\/\/127\.0\.0\.1:|http:\/\/localhost:|data:image\/|cover:\/\/|\.\.\/assets\/)/i.test(url) ? escHtml(url) : '';
}

// ==================== ADD TO PLAYLIST POPUP ====================

async function showPlaylistPicker(track) {
  const pls = await bridge.getPlaylists();
  if (!pls.length) {
    showToast(tr('pl_picker_none'), 'info');
    return;
  }

  const old = $('#plPicker');
  if (old) old.remove();

  const picker = document.createElement('div');
  picker.id = 'plPicker';
  picker.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:var(--group-bg, #1a1a2e);border:1px solid var(--line, #4a4a8a);border-radius:16px;padding:18px;z-index:10000;min-width:260px;box-shadow:0 18px 48px rgba(0,0,0,.45);backdrop-filter:blur(18px);';
  picker.innerHTML = `
    <h3 style="margin:0 0 8px;">${tr('pl_picker_title')}</h3>
    <p class="muted" style="margin:0 0 12px;font-size:12px;">${escHtml(track.title)}</p>
    ${pls.map((p) => `<div class="pl-pick-row" data-id="${escHtml(p.id)}" style="padding:8px 12px;cursor:pointer;border-radius:8px;">${escHtml(p.name)} (${p.trackCount})</div>`).join('')}
    <button class="search-btn pl-picker-cancel" style="margin-top:10px;background:#5b5148;border-color:#5b5148;">${tr('pl_modal_cancel')}</button>`;
  document.body.appendChild(picker);
  picker.querySelector('.pl-picker-cancel').onclick = () => closeModalSmooth(picker);

  picker.querySelectorAll('.pl-pick-row').forEach((el) => {
    el.onmouseenter = () => { el.style.background = 'var(--hover, rgba(255,255,255,0.08))'; };
    el.onmouseleave = () => { el.style.background = ''; };
    el.onclick = async () => {
      await bridge.addToPlaylist(el.dataset.id, track);
      closeModalSmooth(picker);
      showToast(tr('pl_added_toast'), 'success');
    };
  });
}

// ==================== NOW PLAYING & DRAGGABLE QUEUE ====================

function syncActiveTrackRows() {
  const curId = currentTrack ? String(currentTrack.id) : null;
  contentInner.querySelectorAll('.track-row[data-id]').forEach((row) => {
    const isAct = curId !== null && row.dataset.id === curId;
    const wasAct = row.classList.contains('playing-row');
    row.classList.toggle('playing-row', isAct);
    const numEl = row.querySelector('.num');
    if (!numEl) return;
    if (isAct) {
      let bars = numEl.querySelector('.eq-bars');
      if (!bars) {
        numEl.innerHTML = `<span class="eq-bars ${isPlaying ? '' : 'paused'}" aria-hidden="true"><i></i><i></i><i></i></span>`;
      } else {
        bars.classList.toggle('paused', !isPlaying);
      }
    } else if (wasAct || numEl.querySelector('.eq-bars')) {
      numEl.textContent = numEl.dataset.num || String(Number(row.dataset.index || 0) + 1);
    }
  });
}

function updateUI() {
  if (!currentTrack) {
    lastAnimatedTrackId = null;
    npArt.removeAttribute('src');
    npTitle.textContent = tr('np_nothing');
    npArtist.textContent = tr('np_choose');
    npArt.classList.remove('playing');
    const artCont = npArt.closest('.art-container') || document.querySelector('.art-container');
    if (artCont) artCont.classList.remove('playing');
    playBtn.innerHTML = icon('play');
    playBtn.classList.remove('playing');
    lastPlayBtnState = false;
    seekFill.style.width = '0%';
    curTime.textContent = '0:00';
    totTime.textContent = '0:00';
    seekBar.style.cursor = 'default';
    renderQueue();
    syncHomePlayer();
    syncActiveTrackRows();
    syncPlayerBarTrackActions();
    syncDesktopMediaSession(true);
    syncMiniPlayer();
    updateDiscordPresence();
    return;
  }
  const trackChanged = String(currentTrack.id) !== String(lastAnimatedTrackId);
  if (trackChanged) lastAnimatedTrackId = currentTrack.id;

  npArt.src = safeArtwork(currentTrack.artwork) || '../assets/mintpy-logo.png';
  npTitle.textContent = currentTrack.title || '';
  npArtist.textContent = currentTrack.artist || '';
  if (trackChanged) {
    triggerAnim(npTitle, 'track-swap', 320);
    triggerAnim(npArtist, 'track-swap', 320);
  }
  if (lastPlayBtnState !== isPlaying) {
    lastPlayBtnState = isPlaying;
    playBtn.innerHTML = isPlaying ? icon('pause') : icon('play');
    triggerAnim(playBtn, 'icon-pop', 280);
  } else {
    playBtn.innerHTML = isPlaying ? icon('pause') : icon('play');
  }
  playBtn.classList.toggle('playing', isPlaying);
  seekBar.style.cursor = audio.duration && isFinite(audio.duration) ? 'pointer' : 'default';
  npArt.classList.toggle('playing', isPlaying);
  const artCont = npArt.closest('.art-container') || document.querySelector('.art-container');
  if (artCont) artCont.classList.toggle('playing', isPlaying);
  renderQueue();
  syncHomePlayer();
  syncActiveTrackRows();
  syncPlayerBarTrackActions();
  syncDesktopMediaSession(trackChanged);
  window.mintpyLyrics?.onTrackChange(currentTrack);
  syncMiniPlayer();
  updateDiscordPresence();
}

let _dragQueueIndex = null;

function renderQueue() {
  const upcoming = queue.slice(currentIndex + 1);
  const qHead = document.querySelector('.queue .section-heading');
  if (qHead) {
    let clrBtn = qHead.querySelector('.queue-clear-chip');
    if (upcoming.length > 0) {
      if (!clrBtn) {
        clrBtn = document.createElement('button');
        clrBtn.className = 'queue-clear-chip';
        clrBtn.onclick = () => clearUpcomingQueue();
        qHead.insertBefore(clrBtn, qHead.querySelector('#queueBadge'));
      }
      clrBtn.textContent = tr('queue_clear');
    } else if (clrBtn) {
      clrBtn.remove();
    }
  }

  queueList.innerHTML = upcoming.map((track, offset) => {
    const index = currentIndex + 1 + offset;
    const art = safeArtwork(track.artwork) || '../assets/mintpy-logo.png';
    return `
      <div class="queue-item" draggable="true" data-queue-index="${index}" style="--row-i:${Math.min(offset, 12)}">
        <img src="${art}" alt="">
        <div class="qi-info">
          <div class="qi-ttl">${escHtml(track.title)}</div>
          <div class="qi-art">${escHtml(track.artist)}</div>
        </div>
        <div class="queue-actions">
          <button class="queue-action" data-queue-action="up" title="↑" ${offset === 0 ? 'disabled' : ''}>↑</button>
          <button class="queue-action" data-queue-action="down" title="↓" ${index === queue.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="queue-action remove" data-queue-action="remove" title="×">×</button>
        </div>
      </div>`;
  }).join('') || `<div class="muted" style="padding:20px;text-align:center;">${tr('queue_empty')}</div>`;

  queueList.onclick = (event) => {
    const button = event.target.closest('[data-queue-action]');
    if (button) {
      const index = Number(button.closest('.queue-item').dataset.queueIndex);
      if (button.dataset.queueAction === 'up') changeQueueItem(index, -1);
      else if (button.dataset.queueAction === 'down') changeQueueItem(index, 1);
      else removeQueueItem(index);
      return;
    }
    const item = event.target.closest('.queue-item');
    if (item) playTrackFromQueue(Number(item.dataset.queueIndex));
  };

  queueList.ondragstart = (e) => {
    const item = e.target.closest('.queue-item');
    if (!item) return;
    _dragQueueIndex = Number(item.dataset.queueIndex);
    item.classList.add('dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(_dragQueueIndex)); } catch (_) {}
    }
  };

  queueList.ondragover = (e) => {
    if (_dragQueueIndex === null) return;
    const item = e.target.closest('.queue-item');
    if (!item) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    queueList.querySelectorAll('.queue-item.drag-over').forEach((el) => {
      if (el !== item) el.classList.remove('drag-over');
    });
    item.classList.add('drag-over');
  };

  queueList.ondragleave = (e) => {
    const item = e.target.closest('.queue-item');
    if (item) item.classList.remove('drag-over');
  };

  queueList.ondrop = (e) => {
    if (_dragQueueIndex === null) return;
    e.preventDefault();
    e.stopPropagation();
    const item = e.target.closest('.queue-item');
    queueList.querySelectorAll('.queue-item').forEach((el) => el.classList.remove('drag-over', 'dragging'));
    const fromIdx = _dragQueueIndex;
    _dragQueueIndex = null;
    if (!item) return;
    const toIdx = Number(item.dataset.queueIndex);
    moveQueueItem(fromIdx, toIdx);
  };

  queueList.ondragend = () => {
    _dragQueueIndex = null;
    queueList.querySelectorAll('.queue-item').forEach((el) => el.classList.remove('drag-over', 'dragging'));
  };
}

function playTrackFromQueue(idx) { playTrack(queue[idx], idx); }

function fmt(s) {
  if (!s || !isFinite(s)) return '0:00';
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  return `${m}:${sec < 10 ? '0' : ''}${sec}`;
}

// ==================== MINI-PLAYER (DYNAMIC ISLAND) ====================
async function toggleCurrentFavorite() {
  if (!currentTrack || !currentTrack.id) return;
  window._smartRecommendations = null;
  const wasFaved = favIdsSet.has(currentTrack.id);
  if (wasFaved) {
    await bridge.removeFavorite(currentTrack.id);
    favIdsSet.delete(currentTrack.id);
  } else {
    await bridge.addFavorite(currentTrack);
    favIdsSet.add(currentTrack.id);
    if (npFavBtn) triggerAnim(npFavBtn, 'fav-pop', 400);
  }
  syncPlayerBarTrackActions();
  syncMiniPlayer();
  syncActiveTrackRows();
  updateFavBtns(contentInner);
  if (currentView === 'favorites') renderFavorites();
}

function syncMiniPlayer() {
  const art = currentTrack ? (safeArtwork(currentTrack.artwork) || '../assets/mintpy-logo.png') : '../assets/mintpy-logo.png';
  window.MintPyIsland?.sync?.({
    track: currentTrack,
    artwork: art,
    isPlaying: isPlaying && !audio.paused,
    isFavorite: Boolean(currentTrack && favIdsSet.has(currentTrack.id)),
    currentTime: audio.currentTime || 0,
    duration: audio.duration && isFinite(audio.duration) ? audio.duration : 0,
    volPercent,
    isMuted,
    idleText: tr('np_choose')
  });
}

// ==================== DISCORD RICH PRESENCE ====================
function updateDiscordPresence() {
  if (uiSettings.discordRpcEnabled === false) return;
  if (!bridge.setDiscordActivity) return;
  if (!currentTrack) {
    bridge.setDiscordActivity({ title: '', style: uiSettings.style || 'zen' });
    return;
  }
  bridge.setDiscordActivity({
    title: currentTrack.title || 'Unknown Title',
    artist: currentTrack.artist || 'Unknown Artist',
    duration: audio.duration && isFinite(audio.duration) ? audio.duration : (currentTrack.duration || 0),
    position: audio.currentTime || 0,
    isPlaying: isPlaying && !audio.paused,
    style: uiSettings.style || 'zen'
  });
}

// ==================== FILE DRAG & DROP ====================
function initDragAndDrop() {
  const overlay = $('#mintpy-dropzone-overlay');
  if (!overlay) return;

  let dragCounter = 0;
  window.addEventListener('dragenter', (e) => {
    if (_dragQueueIndex !== null) return;
    e.preventDefault();
    dragCounter++;
    if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files')) {
      overlay.classList.remove('hidden');
    }
  });

  window.addEventListener('dragleave', (e) => {
    if (_dragQueueIndex !== null) return;
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) {
      dragCounter = 0;
      overlay.classList.add('hidden');
    }
  });

  window.addEventListener('dragover', (e) => {
    if (_dragQueueIndex !== null) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('drop', async (e) => {
    if (_dragQueueIndex !== null) return;
    e.preventDefault();
    dragCounter = 0;
    overlay.classList.add('hidden');

    const files = Array.from(e.dataTransfer?.files || []);
    if (!files.length) return;

    showToast('Импорт аудиофайлов...', 'info');
    try {
      let importedTracks = [];
      if (typeof bridge.importDroppedFileObjects === 'function') {
        importedTracks = await bridge.importDroppedFileObjects(files);
      } else if (typeof bridge.getPathForFile === 'function') {
        const paths = files.map((f) => bridge.getPathForFile(f)).filter(Boolean);
        if (!paths.length) return;
        importedTracks = await bridge.importDroppedFiles(paths);
      }
      if (importedTracks && importedTracks.length > 0) {
        showToast(`Добавлено ${importedTracks.length} треков ✨`, 'success');
        queue.push(...importedTracks);
        persistPlaybackQueue();
        if (!currentTrack || audio.paused) {
          playTrack(importedTracks[0], queue.length - importedTracks.length);
        } else {
          renderQueue();
        }
        if (currentView === 'library') renderLibrary();
      } else {
        showError('Не найдено поддерживаемых аудиофайлов');
      }
    } catch (err) {
      console.error('Drop error:', err);
      showError('Ошибка импорта файлов: ' + err.message);
    }
  });
}

// Universal player adapter for shared modules (Synced Lyrics, Sleep Timer, Audio FX Halo)
let _sleepFadeMult = 1.0;
window.mintpyPlayer = {
  getCurrentTrack: () => currentTrack,
  getCurrentTime: () => audio?.currentTime || 0,
  seekToSeconds: (sec) => {
    if (audio && Number.isFinite(sec) && audio.duration && isFinite(audio.duration)) {
      audio.currentTime = Math.max(0, Math.min(audio.duration, sec));
      updateTimelineUI(true);
    }
  },
  setSleepFade: (factor) => {
    _sleepFadeMult = Math.max(0, Math.min(1, factor));
    if (gainNode && audioCtx) {
      const base = isMuted ? 0 : (volPercent / 100) * normalizerGain;
      gainNode.gain.setTargetAtTime(Math.max(0.0001, base * _sleepFadeMult), audioCtx.currentTime, 0.2);
    } else if (audio) {
      audio.volume = isMuted ? 0 : (volPercent / 100) * _sleepFadeMult;
    }
  },
  pause: () => {
    if (isPlaying && !audio.paused) togglePlay();
  },
  isPlaying: () => Boolean(isPlaying && audio && !audio.paused),
  getAnalyser: () => analyser,
  next: () => nextTrack(),
  prev: () => prevTrack()
};
