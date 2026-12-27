// ============================================================================
// MintPy Desktop Settings, Wallpapers, Hotkey Capture & Update Modal
// ============================================================================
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

  root.style.removeProperty('--red');
  root.style.removeProperty('--red-soft');
  root.style.removeProperty('--green');

  keybinds = Object.assign({}, defaultKeys, s.keybinds || {});
  syncGlobalMute();
  applyAudioSettings(s);
  applyStylePhrases(s.style || 'zen');
  syncWallpaperVideoSetting(s);
  const islandStyle = s.miniIslandStyle === 'vinyl' ? 'vinyl' : 'cinema';
  root.dataset.islandStyle = islandStyle;
  window.MintPyIsland?.setStyle?.(islandStyle);
  bridge.setIslandConfig?.({
    edge: s.miniDockEdge || 'top',
    yRatio: typeof s.miniDockYRatio === 'number' ? s.miniDockYRatio : 0.35,
    autoHide: s.miniAutoHide !== false,
    hideInFullscreen: s.miniHideInFullscreen === true,
    islandStyle
  });

  if (prevLang !== nextLang) {
    renderQueue();
    updateUI();
    syncRepeatBtnUI();
    syncPlayerBarTrackActions();
  }
}

let _lastWallpaperKey = '';
let _lastWallpaperUrl = '';
let _lastWallpaperKind = 'video';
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
    _lastWallpaperUrl = '';
    window.MintPyIsland?.setWallpaper?.('', 'video');
    if (window.mintpyWallpaperVideo?.setCustomMedia) {
      window.mintpyWallpaperVideo.setCustomMedia('', 'video');
    } else {
      window.mintpyWallpaperVideo?.setCustomUrl?.('');
    }
    return;
  }

  const slotTag = (inMini && wpMode !== 'sync') ? `mini:${wpMode}` : 'sync';
  const key = `${slotTag}:${activeWp.id}:${activeWp.path}:${activeWp.kind || 'video'}`;
  if (key === _lastWallpaperKey && window.mintpyWallpaperVideo?.isVideoActive?.()) {
    window.MintPyIsland?.setWallpaper?.(_lastWallpaperUrl, _lastWallpaperKind);
    return;
  }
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
    _lastWallpaperUrl = url;
    _lastWallpaperKind = activeWp.kind || 'video';
    window.MintPyIsland?.setWallpaper?.(_lastWallpaperUrl, _lastWallpaperKind);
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
  let bind = normalizeKey(keybinds['mute-toggle'] || '');
  // Migrate legacy bare 'M' global bind so typing 'M'/'ь' in other apps is never hijacked
  if (bind === 'M') {
    bind = 'Alt+M';
    keybinds['mute-toggle'] = bind;
    uiSettings.keybinds = Object.assign({}, uiSettings.keybinds || {}, { 'mute-toggle': bind });
  }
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
    eqBands10: window.MintPyEQ ? window.MintPyEQ.normalizeBands10(raw) : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  };
  const styles = [
    { value: 'zen', label: 'Japanese Zen' },
    { value: 'lofi', label: 'Lo-Fi Chill' },
    { value: 'synthwave', label: 'Synthwave 80s' },
    { value: 'aurora', label: 'Glass Aurora' },
    { value: 'ocean', label: 'Deep Ocean' },
    { value: 'forest', label: 'Forest Zen' }
  ];
  const curStyle = s.style || 'zen';
  const effTheme = getEffectiveAppearance(s);
  const themeThumbUrl = `../assets/themes/${curStyle}-${effTheme}-bg.jpg`;
  const eqBandsMeta = window.MintPyEQ ? window.MintPyEQ.BANDS : [];
  const eqPresets = window.MintPyEQ ? window.MintPyEQ.PRESETS : {};
  const ver = window.MintPyUtils?.VERSION || '6.2.3';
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
        <h3>${tr('set_wp_gallery_title')}</h3>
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
      <h3>${tr('set_island_title')}</h3>
      <p class="muted" style="font-size:12px;margin:0 0 12px;line-height:1.45;">${tr('set_island_desc')}</p>
      <div class="setting-row" style="flex-direction:column;align-items:stretch;gap:8px;padding-bottom:14px;">
        <label style="font-size:12.5px;">${tr('set_island_style')}</label>
        <div class="island-style-grid" id="islandStyleGrid">
          <button type="button" class="island-style-card ${(s.miniIslandStyle || 'cinema') === 'cinema' ? 'active' : ''}" data-island-style="cinema">
            <span class="island-style-preview cinema" aria-hidden="true">
              <i class="isp-art"></i>
              <i class="isp-lines"></i>
              <i class="isp-dot"></i>
            </span>
            <strong>${tr('set_island_style_cinema')}</strong>
            <span>${tr('set_island_style_cinema_desc')}</span>
          </button>
          <button type="button" class="island-style-card ${s.miniIslandStyle === 'vinyl' ? 'active' : ''}" data-island-style="vinyl">
            <span class="island-style-preview vinyl" aria-hidden="true">
              <i class="isp-disc"></i>
              <i class="isp-lines"></i>
              <i class="isp-pill"></i>
            </span>
            <strong>${tr('set_island_style_vinyl')}</strong>
            <span>${tr('set_island_style_vinyl_desc')}</span>
          </button>
        </div>
      </div>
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
      <h3>${tr('set_lansync_title')}</h3>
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
      <h3>${tr('set_cache_title')}</h3>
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
  window.mintpyFX?.applyAdaptiveStagger?.(contentInner);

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
  contentInner.querySelectorAll('.island-style-card').forEach((card) => {
    card.onclick = () => {
      const nextStyle = card.dataset.islandStyle === 'vinyl' ? 'vinyl' : 'cinema';
      cur.miniIslandStyle = nextStyle;
      contentInner.querySelectorAll('.island-style-card').forEach((c) => {
        c.classList.toggle('active', c.dataset.islandStyle === nextStyle);
      });
      applySettings(cur);
      debounceSave(cur);
    };
  });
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
        window.mintpyFX?.celebratePlaylistCreate?.(importBtn);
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
        const isGlobalAction = (id === 'mute-toggle' || id === 'toggle-island' || id === 'next-track' || id === 'prev-track');
        if (isGlobalAction && /^[A-Z0-9]$|^Space$/i.test(key)) {
          this.textContent = merged[id];
          this.classList.remove('capturing');
          document.removeEventListener('keydown', handler, true);
          showToast(tr('keybind_need_mod'), 'error');
          return;
        }
        merged[id] = key;
        this.textContent = key;
        this.classList.remove('capturing');
        if (!s.keybinds) s.keybinds = {};
        s.keybinds[id] = key;
        keybinds[id] = key;
        if (isGlobalAction) {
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
  const curVer = window.MintPyUtils?.VERSION || '6.2.3';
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
  const curVer = String(info.currentVersion || window.MintPyUtils?.VERSION || '6.2.3').replace(/^v/i, '');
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
