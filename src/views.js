// ============================================================================
// MintPy Desktop Views (Home, Search, Library, Favorites, History, Playlists)
// ============================================================================
// ==================== ACCURATE MUSIC WAVE RECOMMENDATIONS ====================
let autoQueueInProgress = false;
window._smartRecommendations = null;
window._waveMode = (typeof localStorage !== 'undefined' && localStorage.getItem('mintpy-wave-mode')) || 'all';
window._recentWaveSeedIds = window._recentWaveSeedIds || [];
const WAVE_MODES = ['all', 'discover', 'familiar', 'chill', 'upbeat'];

function extractYtVideoId(track) {
  if (!track || !track.id) return '';
  const raw = String(track.id);
  if (!raw.startsWith('yt:') || raw.startsWith('yt:ytsearch:')) return '';
  const vid = raw.slice(3).trim();
  return /^[A-Za-z0-9_-]{11}$/.test(vid) ? vid : '';
}

async function fetchSmartRecommendations(forceRefresh = false, opts = {}) {
  const U = window.MintPyUtils || {};
  const context = opts.context || 'wave';
  const mode = opts.mode || window._waveMode || 'all';
  const rotateSeeds = Boolean(opts.rotateSeeds);

  if (context === 'wave' && !forceRefresh && Array.isArray(window._smartRecommendations) && window._smartRecommendations.length > 0) {
    return window._smartRecommendations;
  }

  const [history, favs] = await Promise.all([
    bridge.getHistory().catch(() => []),
    bridge.getFavorites().catch(() => [])
  ]);

  const tasteProfile = U.loadTasteProfile ? U.loadTasteProfile() : { artists: {}, dislikedIds: [], dislikedSigs: [] };
  const recentSeedIds = context === 'wave' ? (window._recentWaveSeedIds || []) : [];

  const seeds = U.pickWaveSeeds
    ? U.pickWaveSeeds({
        currentTrack,
        favorites: favs,
        history,
        mode,
        context,
        tasteProfile,
        recentSeedIds: rotateSeeds ? recentSeedIds : [],
        maxSeeds: context === 'autoplay' ? 1 : 3
      })
    : [];

  if (context === 'wave' && seeds.length > 0) {
    const nextRecent = [...recentSeedIds, ...seeds.map((s) => s.vid)];
    window._recentWaveSeedIds = nextRecent.slice(-9);
  }

  const candidateGroups = [];
  if (seeds.length > 0 && typeof bridge.getRelatedTracks === 'function') {
    const lists = await Promise.all(
      seeds.map((s) => bridge.getRelatedTracks(s.vid, mode).catch(() => []))
    );
    lists.forEach((tracks, i) => {
      candidateGroups.push({
        tracks: Array.isArray(tracks) ? tracks : [],
        reason: tr(seeds[i]?.reasonKey || 'rec_reason_current')
      });
    });
  }

  const rankOpts = {
    mode,
    context,
    queue,
    currentTrack,
    history,
    favorites: favs,
    tasteProfile,
    maxResults: context === 'autoplay' ? 4 : 8,
    maxPerArtist: context === 'autoplay' ? 1 : 2
  };

  let results = U.rankWaveCandidates ? U.rankWaveCandidates(candidateGroups, rankOpts) : [];

  // Fallback for users with only local/unresolved tracks so far
  if (results.length < (context === 'autoplay' ? 3 : 6)) {
    const artistScores = new Map();
    const bump = (a, w) => {
      const clean = String(a || '').replace(/[\r\n\t]+/g, ' ').trim();
      if (!clean || clean.length < 2 || /^unknown/i.test(clean)) return;
      artistScores.set(clean, (artistScores.get(clean) || 0) + w);
    };
    if (currentTrack?.artist) bump(currentTrack.artist, 10);
    if (context === 'wave') {
      favs.slice(0, 12).forEach((f) => bump(f.artist, 6));
      history.slice(0, 20).forEach((h, i) => bump(h.artist, i < 6 ? 4 : 2));
    }

    const topArtists = Array.from(artistScores.entries())
      .sort((a, b) => b[1] - a[1])
      .map((e) => e[0])
      .slice(0, context === 'autoplay' ? 1 : 3);

    const searchGroups = [...candidateGroups];
    for (const artist of topArtists) {
      try {
        const found = await bridge.searchTracks(artist);
        if (Array.isArray(found) && found.length) {
          searchGroups.push({ tracks: found, reason: tr('rec_reason_hist') });
        }
      } catch (_) {}
    }
    if (searchGroups.length > candidateGroups.length) {
      results = U.rankWaveCandidates ? U.rankWaveCandidates(searchGroups, rankOpts) : results;
    }
  }

  // Only on a brand-new empty profile with zero listening data
  if (results.length === 0 && history.length === 0 && favs.length === 0 && !currentTrack) {
    try {
      const starter = await bridge.searchTracks('chillhop lofi instrumental');
      if (Array.isArray(starter) && U.rankWaveCandidates) {
        results = U.rankWaveCandidates([{ tracks: starter, reason: tr('rec_reason_default') }], {
          ...rankOpts,
          maxResults: 6
        });
      }
    } catch (_) {}
  }

  if (context === 'wave') {
    window._smartRecommendations = results;
  }
  return results;
}

async function maybeAutoQueueRecommended() {
  if (autoQueueInProgress) return;
  if (uiSettings.smartQueueEnabled === false) return;
  autoQueueInProgress = true;
  try {
    const recs = await fetchSmartRecommendations(true, { context: 'autoplay', mode: 'all' });
    if (!recs || !recs.length) return;
    const toAdd = recs.slice(0, 3);
    let added = 0;
    for (const t of toAdd) {
      if (!queue.some((q) => q.id === t.id)) {
        queue.push(t);
        added++;
      }
    }
    if (added > 0) {
      persistPlaybackQueue();
      renderQueue();
      showToast(tr('wave_auto_toast'), 'info');
    }
  } catch (err) {
    console.warn('Auto-queue recommendation failed:', err);
  } finally {
    autoQueueInProgress = false;
  }
}

async function playRecommendedMix() {
  showToast(tr('rec_loading'), 'info');
  const recs = await fetchSmartRecommendations(true, { context: 'wave', mode: window._waveMode || 'all', rotateSeeds: true });
  if (!recs || !recs.length) {
    showToast(tr('rec_empty'), 'info');
    return;
  }
  queue = [...recs];
  playTrack(queue[0], 0);
  persistPlaybackQueue();
  renderQueue();
}

async function renderHomeRecommendations(forceRefresh = false, rotateSeeds = false) {
  const container = $('#homeRecommendationsContainer');
  if (!container) return;
  const activeMode = window._waveMode || 'all';
  container.innerHTML = `
    <div class="home-recommendations">
      <div class="rec-header">
        <div class="rec-title-group">
          <span class="rec-badge">${tr('rec_badge')}</span>
          <h3>${tr('rec_title')}</h3>
          <p class="muted">${tr('rec_desc')}</p>
        </div>
        <div class="rec-actions">
          <button class="rec-refresh-btn" id="refreshRecMixBtn" title="${escHtml(tr('wave_refresh'))}" aria-label="${escHtml(tr('wave_refresh'))}">↻</button>
          <button class="search-btn rec-play-all-btn" id="playRecMixBtn">
            ${icon('play')} ${tr('rec_play_btn')}
          </button>
        </div>
      </div>
      <div class="rec-mode-chips" id="recModeChips">
        ${WAVE_MODES.map((m) => `<button class="rec-mode-chip${activeMode === m ? ' active' : ''}" data-mode="${m}">${escHtml(tr('wave_mode_' + m))}</button>`).join('')}
      </div>
      <div class="rec-track-grid" id="recTrackGrid">
        <div class="rec-loading-shimmer">${tr('rec_loading')}</div>
      </div>
    </div>`;

  const btn = $('#playRecMixBtn');
  if (btn) btn.onclick = () => playRecommendedMix();
  const refreshBtn = $('#refreshRecMixBtn');
  if (refreshBtn) {
    refreshBtn.onclick = () => {
      window._smartRecommendations = null;
      renderHomeRecommendations(true, true);
    };
  }
  const chipsWrap = $('#recModeChips');
  if (chipsWrap) {
    chipsWrap.onclick = (e) => {
      const chip = e.target.closest('.rec-mode-chip');
      if (!chip || chip.dataset.mode === window._waveMode) return;
      window._waveMode = chip.dataset.mode;
      try { localStorage.setItem('mintpy-wave-mode', window._waveMode); } catch (_) {}
      window._smartRecommendations = null;
      renderHomeRecommendations(true, false);
    };
  }

  try {
    const recs = await fetchSmartRecommendations(forceRefresh, {
      context: 'wave',
      mode: activeMode,
      rotateSeeds
    });
    const grid = $('#recTrackGrid');
    if (!grid || !document.contains(grid)) return;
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
          <div class="rec-card-actions">
            <button class="rec-card-add-btn" title="${escHtml(tr('act_play_next'))}" data-action="add-next">
              ${icon('playlist-add')}
            </button>
            <button class="rec-card-dislike-btn" title="${escHtml(tr('wave_dislike'))}" data-action="dislike">
              ${icon('close')}
            </button>
          </div>
        </div>`;
    }).join('');

    grid.querySelectorAll('.rec-card').forEach((card) => {
      const id = card.dataset.id;
      const track = recs.find((r) => r.id === id);
      if (!track) return;
      card.onclick = (e) => {
        if (e.target.closest('.rec-card-dislike-btn')) {
          e.stopPropagation();
          window.MintPyUtils?.recordTrackFeedback?.(track, 'dislike');
          if (Array.isArray(window._smartRecommendations)) {
            window._smartRecommendations = window._smartRecommendations.filter((r) => r.id !== id);
          }
          card.remove();
          showToast(tr('wave_disliked_toast'), 'info');
          return;
        }
        if (e.target.closest('.rec-card-add-btn')) {
          e.stopPropagation();
          playNextTrack(track);
          return;
        }
        window.mintpyFX?.setTrackDirection?.(0);
        playTrack(track, 0, [track, ...recs.filter((r) => r.id !== id)]);
      };
    });
    window.mintpyFX?.applyAdaptiveStagger?.(grid, { selector: '.rec-card' });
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
          <img class="home-tonearm ${isPlaying ? 'playing' : ''}" src="../assets/themes/tonearm-3d.png" alt="" aria-hidden="true">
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
  homePlayer.querySelector('.home-tonearm')?.classList.toggle('playing', isPlaying);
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
    window.mintpyFX?.applyAdaptiveStagger?.(list, { selector: '.pl-row' });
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
  const prevQ = String($('#favFilterInput')?.value || '');
  contentInner.innerHTML = `<h2 style="padding:20px;">${icon('heart')} ${tr('fav_title')}</h2><div class="track-list" id="favList"></div>`;
  const favs = await bridge.getFavorites();
  contentInner.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;padding:20px 20px 0;gap:12px;flex-wrap:wrap;">
      <h2>${icon('heart')} ${tr('fav_title')}</h2>
      ${favs.length ? `<button class="search-btn" id="playAllFavBtn">${icon('play')} ${tr('pl_play_all_btn')}</button>` : ''}
    </div>
    ${favs.length ? `
      <div class="library-toolbar" style="padding:12px 20px 0;">
        <input type="search" class="search-input" id="favFilterInput" placeholder="${escHtml(tr('fav_filter_ph'))}" style="flex:1;min-width:180px;">
      </div>
    ` : ''}
    <div class="track-list" id="favList"></div>`;
  const list = $('#favList');
  if (!favs.length) {
    list.innerHTML = `<div class="empty">${tr('fav_empty')}</div>`;
    return;
  }
  window._favTracks = favs;
  let currentFavShown = favs;
  const playAllBtn = $('#playAllFavBtn');
  if (playAllBtn) {
    playAllBtn.onclick = () => {
      if (currentFavShown.length) playTrack(currentFavShown[0], 0, currentFavShown);
    };
  }
  const applyFavFilter = () => {
    const q = String($('#favFilterInput')?.value || '').toLowerCase().trim();
    const base = window._favTracks || favs;
    const shown = q
      ? base.filter((t) =>
          String(t?.title || '').toLowerCase().includes(q) ||
          String(t?.artist || '').toLowerCase().includes(q) ||
          String(t?.album || '').toLowerCase().includes(q))
      : base;
    currentFavShown = shown;
    if (!shown.length) {
      list.innerHTML = `<div class="empty">${tr('lib_no_match')}</div>`;
      return;
    }
    renderTrackList(list, shown, 'favorite');
  };
  const filterInp = $('#favFilterInput');
  if (filterInp) {
    if (prevQ) filterInp.value = prevQ;
    filterInp.oninput = applyFavFilter;
  }
  applyFavFilter();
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
  window.mintpyFX?.applyAdaptiveStagger?.(list, { selector: '.pl-row' });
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
      window.mintpyFX?.celebratePlaylistCreate?.(btn);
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
    window.mintpyFX?.celebratePlaylistCreate?.($('#plCreateBtn'));
    closeModalSmooth(overlay);
    setTimeout(() => renderPlaylists(), 160);
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter') $('#plCreateBtn').click(); };
}

async function renderPlaylistDetail(plId) {
  contentInner.innerHTML = '<h2 style="padding:20px;">' + icon('playlist') + ' ...</h2><div class="track-list" id="plDetailList"></div>';
  let allTracks = await bridge.getPlaylistTracks(plId);
  const allPls = await bridge.getPlaylists();
  const pl = allPls.find((p) => p.id === plId);

  const findDuplicateTrackIds = (list) => {
    const seen = new Set();
    const dupIds = [];
    for (const t of list) {
      if (!t || !t.id) continue;
      const sig = String(t.title || '').toLowerCase().trim() + '|' + String(t.artist || '').toLowerCase().trim();
      const k = `${t.id}::${sig}`;
      if (seen.has(t.id) || (sig.length > 2 && seen.has(sig))) dupIds.push(t.id);
      seen.add(t.id);
      if (sig.length > 2) seen.add(sig);
      void k;
    }
    return dupIds;
  };

  const dupCount = findDuplicateTrackIds(allTracks).length;
  contentInner.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;padding:20px 20px 0;gap:12px;flex-wrap:wrap;">
      <h2>${icon('playlist')} ${escHtml(pl ? pl.name : 'Playlist')}</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${allTracks.length ? `<button class="search-btn" id="playAllPlBtn">${icon('play')} ${tr('pl_play_all_btn')}</button>` : ''}
        ${allTracks.some((t) => /^yt:[A-Za-z0-9_-]{11}$/.test(String(t?.id || ''))) ? `<button class="search-btn" id="cacheAllPlBtn">${tr('pl_cache_all_btn')}</button>` : ''}
        ${dupCount > 0 ? `<button class="search-btn" id="dedupePlBtn">${tr('pl_dedupe_btn')} (${dupCount})</button>` : ''}
        <button class="search-btn" id="deletePlaylistBtn">${tr('pl_delete_btn')}</button>
      </div>
    </div>
    ${allTracks.length ? `
      <div class="library-toolbar" style="padding:12px 20px 0;">
        <input type="search" class="search-input" id="plFilterInput" placeholder="${escHtml(tr('pl_filter_ph'))}" style="flex:1;min-width:180px;">
      </div>
    ` : ''}
    <div class="track-list" id="plDetailList"></div>`;

  const list = $('#plDetailList');
  $('#deletePlaylistBtn').onclick = () => deletePlaylist(plId);
  let currentPlShown = allTracks;
  const playAllBtn = $('#playAllPlBtn');
  if (playAllBtn) playAllBtn.onclick = () => {
    if (currentPlShown.length) playTrack(currentPlShown[0], 0, currentPlShown);
  };

  const cacheAllBtn = $('#cacheAllPlBtn');
  if (cacheAllBtn && bridge.cacheTrack) {
    cacheAllBtn.onclick = async () => {
      const ytTracks = (window._plTracks || allTracks).filter((t) => /^yt:[A-Za-z0-9_-]{11}$/.test(String(t?.id || '')) && !cachedTrackIds.has(String(t.id).slice(3)));
      if (!ytTracks.length) {
        showToast(tr('pl_cache_all_none'), 'info');
        return;
      }
      cacheAllBtn.disabled = true;
      let done = 0;
      for (const t of ytTracks) {
        const ytId = String(t.id).slice(3);
        cacheAllBtn.textContent = tr('pl_cache_all_progress', { done, total: ytTracks.length });
        try {
          const r = await bridge.cacheTrack(ytId);
          if (r && r.ok) {
            cachedTrackIds.add(ytId);
            done++;
          }
        } catch (_) {}
      }
      await refreshCacheInfo();
      cacheAllBtn.disabled = false;
      cacheAllBtn.textContent = tr('pl_cache_all_btn');
      showToast(tr('pl_cache_all_done', { n: done }), 'success');
    };
  }

  const dedupeBtn = $('#dedupePlBtn');
  if (dedupeBtn) {
    dedupeBtn.onclick = async () => {
      const seen = new Set();
      const unique = [];
      let removed = 0;
      for (const t of allTracks) {
        if (!t || !t.id) continue;
        const sig = String(t.title || '').toLowerCase().trim() + '|' + String(t.artist || '').toLowerCase().trim();
        if (seen.has(t.id) || (sig.length > 2 && seen.has(sig))) {
          removed++;
          await bridge.removeFromPlaylist(plId, t.id);
          continue;
        }
        seen.add(t.id);
        if (sig.length > 2) seen.add(sig);
        unique.push(t);
      }
      if (removed > 0) {
        showToast(tr('pl_dedupe_done', { n: removed }), 'success');
        renderPlaylistDetail(plId);
      }
    };
  }

  if (!allTracks.length) {
    list.innerHTML = `<div class="empty">${tr('pl_detail_empty')}</div>`;
    return;
  }

  window._plTracks = allTracks;
  window._plId = plId;
  const applyFilter = () => {
    const q = String($('#plFilterInput')?.value || '').toLowerCase().trim();
    const shown = q
      ? (window._plTracks || allTracks).filter((t) =>
          String(t?.title || '').toLowerCase().includes(q) ||
          String(t?.artist || '').toLowerCase().includes(q) ||
          String(t?.album || '').toLowerCase().includes(q))
      : (window._plTracks || allTracks);
    currentPlShown = shown;
    if (!shown.length) {
      list.innerHTML = `<div class="empty">${tr('lib_no_match')}</div>`;
      return;
    }
    renderTrackList(list, shown, 'playlist');
  };
  const filterInp = $('#plFilterInput');
  if (filterInp) filterInp.oninput = applyFilter;
  applyFilter();
}

async function deletePlaylist(plId) {
  await bridge.deletePlaylist(plId);
  renderView('playlists');
}
