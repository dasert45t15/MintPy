// ============================================================================
// MintPy Desktop Track Lists, Queue, Mini-Player Sync & Boot
// ============================================================================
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
      if (Array.isArray(window._plTracks) && window._plTracks !== tracks) {
        const masterIdx = window._plTracks.findIndex((item) => item && item.id === track.id);
        if (masterIdx >= 0) window._plTracks.splice(masterIdx, 1);
      } else {
        window._plTracks = tracks;
      }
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
          const hasMaster = Array.isArray(window._plTracks) && window._plTracks.length > 0;
          container.innerHTML = `<div class="empty">${hasMaster ? tr('lib_no_match') : tr('pl_detail_empty')}</div>`;
          if (!hasMaster) {
            const playAllBtn = $('#playAllPlBtn');
            if (playAllBtn) playAllBtn.remove();
            $('#plFilterInput')?.closest('.library-toolbar')?.remove();
          }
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
          tracks.splice(idx, 1);
          row.classList.add('row-removing');
          setTimeout(async () => {
            row.remove();
            container.querySelectorAll('.track-row').forEach((r, i) => {
              r.dataset.index = i;
              const numEl = r.querySelector('.num');
              if (numEl) {
                numEl.dataset.num = String(i + 1);
                if (!r.classList.contains('playing-row')) numEl.textContent = String(i + 1);
              }
            });
            window._favTracks = await bridge.getFavorites();
            if (!tracks.length) {
              const hasMaster = Array.isArray(window._favTracks) && window._favTracks.length > 0;
              container.innerHTML = `<div class="empty">${hasMaster ? tr('lib_no_match') : tr('fav_empty')}</div>`;
              if (!hasMaster) {
                const playAllBtn = $('#playAllFavBtn');
                if (playAllBtn) playAllBtn.remove();
                $('#favFilterInput')?.closest('.library-toolbar')?.remove();
              }
            }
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

initMintPyDesktop();
