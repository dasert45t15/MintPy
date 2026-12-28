// ============================================================================
// MintPy Shared Synced Lyrics & Karaoke Engine (Desktop + Android Mobile)
// ============================================================================
(function () {
  'use strict';

  const U = window.MintPyUtils || {};
  const esc = U.esc || ((s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
  const fmtTime = U.fmtTime || ((s) => {
    const t = Math.max(0, Math.floor(Number(s) || 0));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const sec = t % 60;
    return h > 0 ? `${h}:${m < 10 ? '0' : ''}${m}:${sec < 10 ? '0' : ''}${sec}` : `${m}:${sec < 10 ? '0' : ''}${sec}`;
  });
  const sanitizeQuery = U.sanitizeLyricsQuery || ((s) => String(s || '').trim());
  const parseLrc = U.parseLrc || (() => []);
  const parseJson3Captions = U.parseYouTubeJson3Captions || (() => []);

  const lyricsCache = new Map();
  let currentParsed = [];
  let cachedLineEls = [];
  let isLyricsOpen = false;
  let activeIndex = -1;
  let userScrolling = false;
  let scrollTimeout = null;
  let requestSeq = 0;

  function getActiveTrack() {
    if (window.mintpyPlayer && typeof window.mintpyPlayer.getCurrentTrack === 'function') {
      return window.mintpyPlayer.getCurrentTrack();
    }
    return window.currentTrack || null;
  }

  function getPlaybackTime() {
    if (window.mintpyPlayer && typeof window.mintpyPlayer.getCurrentTime === 'function') {
      return Number(window.mintpyPlayer.getCurrentTime()) || 0;
    }
    return Number(window.audio && window.audio.currentTime) || 0;
  }

  function getPlaybackDuration(track) {
    if (window.mintpyPlayer && typeof window.mintpyPlayer.getDuration === 'function') {
      const d = Number(window.mintpyPlayer.getDuration()) || 0;
      if (d > 0 && Number.isFinite(d)) return d;
    }
    if (window.audio && Number.isFinite(window.audio.duration) && window.audio.duration > 0) {
      return window.audio.duration;
    }
    return Number(track && track.duration) || 0;
  }

  function seekPlayback(timeSec) {
    if (!Number.isFinite(timeSec) || timeSec < 0) return;
    if (window.mintpyPlayer && typeof window.mintpyPlayer.seekToSeconds === 'function') {
      window.mintpyPlayer.seekToSeconds(timeSec);
      return;
    }
    if (window.audio) {
      window.audio.currentTime = timeSec;
    }
  }

  async function fetchJsonUrl(url) {
    if (window.api && typeof window.api.fetchText === 'function') {
      const raw = await window.api.fetchText(url);
      if (raw) return JSON.parse(raw);
    }
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  }

  async function fetchLyrics(track) {
    if (!track || !track.title) return null;
    const trackDur = getPlaybackDuration(track);
    const cacheKey = track.id || `${track.title}::${track.artist || ''}`;
    if (lyricsCache.has(cacheKey)) return lyricsCache.get(cacheKey);

    const cleanTitle = sanitizeQuery(track.title);
    const cleanArtist = sanitizeQuery(track.artist);
    let plainFallback = null;

    // 1. LRCLIB synced lyrics for normal-length songs (<= 15 min) with strict duration check
    if (trackDur <= 900) {
      try {
        const params = new URLSearchParams({
          track_name: cleanTitle || track.title,
          artist_name: cleanArtist || track.artist || ''
        });
        if (trackDur > 0) params.set('duration', String(Math.round(trackDur)));
        const data = await fetchJsonUrl(`https://lrclib.net/api/get?${params}`);
        if (data && data.syncedLyrics) {
          const durOk = !trackDur || !data.duration || Math.abs(Number(data.duration) - trackDur) <= 15;
          if (durOk) {
            if (lyricsCache.size > 80) lyricsCache.clear();
            lyricsCache.set(cacheKey, data);
            return data;
          }
        }
        if (data && data.plainLyrics && !plainFallback) plainFallback = data;
      } catch {}

      try {
        const query = `${cleanArtist} ${cleanTitle}`.trim() || track.title;
        const items = await fetchJsonUrl(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`);
        if (Array.isArray(items) && items.length) {
          const syncedItems = items.filter((i) => i && i.syncedLyrics);
          let match = null;
          if (syncedItems.length) {
            if (trackDur > 0) {
              const within = syncedItems
                .filter((i) => i.duration && Math.abs(Number(i.duration) - trackDur) <= 25)
                .sort((a, b) => Math.abs(Number(a.duration) - trackDur) - Math.abs(Number(b.duration) - trackDur));
              match = within[0] || null;
            } else {
              match = syncedItems[0];
            }
          }
          if (match) {
            if (lyricsCache.size > 80) lyricsCache.clear();
            lyricsCache.set(cacheKey, match);
            return match;
          }
          if (!plainFallback) {
            plainFallback = items.find((i) => i && i.plainLyrics) || null;
          }
        }
      } catch {}
    }

    // 2. YouTube timedtext / ASR json3 captions (full sync for long tracks, mixes, live sets, stories)
    if (String(track.id || '').startsWith('yt:') && window.api && typeof window.api.getYouTubeCaptions === 'function') {
      try {
        const cap = await window.api.getYouTubeCaptions(track.id);
        if (cap && cap.ok && cap.json3) {
          const lines = parseJson3Captions(cap.json3);
          if (lines.length > 0) {
            const payload = {
              syncedLines: lines,
              sourceTag: cap.isAuto ? 'YOUTUBE • AUTO SUBS' : 'YOUTUBE • SUBS'
            };
            if (lyricsCache.size > 80) lyricsCache.clear();
            lyricsCache.set(cacheKey, payload);
            return payload;
          }
        }
      } catch {}
    }

    if (plainFallback) {
      if (lyricsCache.size > 80) lyricsCache.clear();
      lyricsCache.set(cacheKey, plainFallback);
      return plainFallback;
    }

    return null;
  }

  function markUserScrolling() {
    userScrolling = true;
    clearTimeout(scrollTimeout);
    scrollTimeout = setTimeout(() => { userScrolling = false; }, 3800);
  }

  function createLyricsOverlay() {
    if (document.getElementById('lyricsOverlay')) return;
    const overlay = document.createElement('div');
    overlay.id = 'lyricsOverlay';
    overlay.className = 'lyrics-overlay hidden';
    overlay.innerHTML = `
      <div class="lyrics-backdrop" id="lyricsBackdrop"></div>
      <div class="lyrics-card">
        <header class="lyrics-header">
          <div class="lyrics-track-info">
            <span class="lyrics-tag" id="lyricsModeTag">LYRICS</span>
            <h2 id="lyricsTrackTitle">No Track</h2>
            <p id="lyricsTrackArtist" class="muted">Unknown Artist</p>
          </div>
          <button class="lyrics-close-btn" id="lyricsCloseBtn" title="Close lyrics">&times;</button>
        </header>
        <div class="lyrics-scroll-area" id="lyricsScrollArea">
          <div class="lyrics-lines" id="lyricsLines">
            <div class="lyrics-loading">Loading lyrics...</div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    document.getElementById('lyricsCloseBtn').onclick = closeLyrics;
    overlay.onclick = (e) => {
      if (e.target === overlay || e.target.id === 'lyricsBackdrop') closeLyrics();
    };

    const scrollArea = document.getElementById('lyricsScrollArea');
    scrollArea.addEventListener('wheel', markUserScrolling, { passive: true });
    scrollArea.addEventListener('touchmove', markUserScrolling, { passive: true });
  }

  function openLyrics() {
    createLyricsOverlay();
    const overlay = document.getElementById('lyricsOverlay');
    overlay.classList.remove('hidden');
    isLyricsOpen = true;
    updateLyricsUI(getActiveTrack());
  }

  function closeLyrics() {
    const overlay = document.getElementById('lyricsOverlay');
    if (overlay) overlay.classList.add('hidden');
    isLyricsOpen = false;
  }

  function toggleLyrics() {
    if (isLyricsOpen) closeLyrics();
    else openLyrics();
  }

  async function updateLyricsUI(track) {
    if (!isLyricsOpen) return;
    createLyricsOverlay();
    const mySeq = ++requestSeq;
    const titleEl = document.getElementById('lyricsTrackTitle');
    const artistEl = document.getElementById('lyricsTrackArtist');
    const linesEl = document.getElementById('lyricsLines');
    const backdropEl = document.getElementById('lyricsBackdrop');
    const tagEl = document.getElementById('lyricsModeTag');

    if (!track) {
      titleEl.textContent = 'Нет активного трека';
      artistEl.textContent = 'Включите песню для показа текста';
      linesEl.innerHTML = '<div class="lyrics-empty">Выберите трек для воспроизведения</div>';
      currentParsed = [];
      cachedLineEls = [];
      return;
    }

    titleEl.textContent = track.title || 'Untitled';
    artistEl.textContent = track.artist || 'Unknown';
    backdropEl.style.backgroundImage = track.artwork ? `url("${track.artwork}")` : 'none';
    linesEl.innerHTML = '<div class="lyrics-loading">Поиск синхронизированного текста...</div>';
    activeIndex = -1;
    cachedLineEls = [];

    const data = await fetchLyrics(track);
    const nowTrack = getActiveTrack();
    if (mySeq !== requestSeq || !isLyricsOpen || (nowTrack && nowTrack.id !== track.id)) return;

    const hasSynced = Boolean(data && ((Array.isArray(data.syncedLines) && data.syncedLines.length) || data.syncedLyrics));
    if (!data || (!hasSynced && !data.plainLyrics)) {
      tagEl.textContent = 'NOT FOUND';
      linesEl.innerHTML = '<div class="lyrics-empty">Текст или субтитры для этого трека не найдены</div>';
      currentParsed = [];
      cachedLineEls = [];
      return;
    }

    if (hasSynced) {
      tagEl.textContent = data.sourceTag || 'SYNCED • KARAOKE';
      currentParsed = Array.isArray(data.syncedLines) && data.syncedLines.length
        ? data.syncedLines
        : parseLrc(data.syncedLyrics);
      const trackDur = getPlaybackDuration(track);
      const showTs = trackDur >= 420;
      linesEl.innerHTML = currentParsed.map((item, i) => `
        <div class="lyric-line" data-index="${i}" data-time="${item.time}" style="--ly-i:${Math.min(i, 16)}">
          ${showTs ? `<span class="lyric-ts" style="opacity:0.45;font-size:0.72em;margin-right:8px;font-variant-numeric:tabular-nums;">${fmtTime(item.time)}</span>` : ''}${esc(item.text)}
        </div>
      `).join('');
      cachedLineEls = Array.from(linesEl.children);

      linesEl.onclick = (e) => {
        const line = e.target.closest('.lyric-line');
        if (!line) return;
        const time = parseFloat(line.dataset.time);
        if (Number.isFinite(time)) {
          userScrolling = false;
          seekPlayback(time);
          syncActiveLine(time, true);
        }
      };
      syncActiveLine(getPlaybackTime(), true);
    } else {
      tagEl.textContent = 'TEXT';
      currentParsed = [];
      const plainLines = String(data.plainLyrics).split(/\r?\n/);
      linesEl.innerHTML = plainLines.map((line, i) => `
        <div class="lyric-line plain" style="--ly-i:${Math.min(i, 16)}">${esc(line || ' ')}</div>
      `).join('');
      cachedLineEls = Array.from(linesEl.children);
    }
  }

  function findActiveLineIndex(currentTime) {
    const n = currentParsed.length;
    if (!n) return -1;
    let lo = 0;
    let hi = n - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (currentTime >= currentParsed[mid].time - 0.22) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function syncActiveLine(currentTime, instant = false) {
    if (!isLyricsOpen || !currentParsed.length || !cachedLineEls.length) return;
    const prevIndex = activeIndex;
    const newIndex = findActiveLineIndex(currentTime);
    if (newIndex === prevIndex && !instant) return;
    activeIndex = newIndex;

    const total = cachedLineEls.length;
    if (instant || prevIndex < 0) {
      for (let i = 0; i < total; i++) {
        const el = cachedLineEls[i];
        el.classList.toggle('active', i === newIndex);
        el.classList.toggle('passed', newIndex >= 0 && i < newIndex);
        el.classList.toggle('near', newIndex >= 0 && Math.abs(i - newIndex) === 1);
      }
    } else {
      // Incremental O(1) window & passed-delta update for 2,000+ line long tracks
      for (let i = Math.max(0, prevIndex - 1); i <= Math.min(total - 1, prevIndex + 1); i++) {
        cachedLineEls[i].classList.remove('active', 'near');
      }
      if (newIndex > prevIndex) {
        for (let i = Math.max(0, prevIndex); i < newIndex; i++) {
          cachedLineEls[i].classList.add('passed');
        }
      } else {
        const start = Math.max(0, newIndex);
        for (let i = start; i <= Math.min(total - 1, prevIndex); i++) {
          cachedLineEls[i].classList.remove('passed');
        }
      }
      if (newIndex >= 0) {
        cachedLineEls[newIndex].classList.add('active');
        cachedLineEls[newIndex].classList.remove('passed');
        if (newIndex - 1 >= 0) cachedLineEls[newIndex - 1].classList.add('near');
        if (newIndex + 1 < total) cachedLineEls[newIndex + 1].classList.add('near');
      }
    }

    const scrollArea = document.getElementById('lyricsScrollArea');
    if (activeIndex >= 0 && !userScrolling && scrollArea) {
      const activeEl = cachedLineEls[activeIndex];
      if (activeEl) {
        const targetTop = activeEl.offsetTop - (scrollArea.clientHeight * 0.42) + (activeEl.clientHeight * 0.5);
        scrollArea.scrollTo({
          top: Math.max(0, targetTop),
          behavior: instant ? 'auto' : 'smooth'
        });
      }
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    createLyricsOverlay();
  });

  window.mintpyLyrics = {
    open: openLyrics,
    close: closeLyrics,
    toggle: toggleLyrics,
    onTrackChange: updateLyricsUI,
    onTimeUpdate: syncActiveLine
  };
})();
