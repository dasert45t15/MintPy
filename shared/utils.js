// ============================================================================
// MintPy Shared Core Utilities (UMD: Browser window.MintPyUtils + Node CommonJS)
// Single source of truth for version, formatting, LRC, YouTube Music & spam filters.
// ============================================================================
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MintPyUtils = api;
    root.MINTPY_VERSION = api.VERSION;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const VERSION = '6.2.4';

  const ESC_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };

  const NON_MUSIC_SPAM_WORDS = [
    'unboxing', 'gameplay', 'walkthrough', "let's play", 'lets play', 'podcast',
    'interview', 'tutorial', 'how to ', 'review', 'haul', 'shopping', 'vlog',
    'episode ', 'trailer', 'reaction', 'tier list', '#shorts',
    'магазин', 'купить', 'скидк', 'распаковк', 'обзор ', 'влог', 'подкаст',
    'интервью', 'прохожден', 'летсплей', 'туториал', 'гайд ', 'угадай ',
    'лайфхак', 'рецепт', 'ремонт', 'новости', 'стрим ', 'реакци'
  ];

  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
  }

  function fmtTime(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n < 0) return '0:00';
    const total = Math.floor(n);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
      return `${hrs}:${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
    }
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
  }

  function parseDurationText(txt) {
    if (!txt || typeof txt !== 'string') return 0;
    const parts = txt.trim().split(':').map((x) => parseInt(x, 10));
    if (parts.some((n) => Number.isNaN(n) || n < 0)) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  }

  function isLikelyMusicTrack(titleOrObj, artistOrOpts, durationSec, query = '') {
    let title = titleOrObj;
    let artist = artistOrOpts;
    let durVal = durationSec;
    let qStr = query;
    let allowLongOpt = false;

    if (titleOrObj && typeof titleOrObj === 'object') {
      title = titleOrObj.title;
      artist = titleOrObj.artist;
      durVal = titleOrObj.duration;
      if (artistOrOpts && typeof artistOrOpts === 'object') {
        allowLongOpt = Boolean(artistOrOpts.allowLong);
        qStr = artistOrOpts.query || '';
      } else if (typeof artistOrOpts === 'string') {
        qStr = artistOrOpts;
      }
    }

    const t = String(title || '').trim();
    if (!t) return false;
    const hay = `${t} ${artist || ''}`.toLowerCase();
    const qLow = String(qStr || '').toLowerCase();

    for (const word of NON_MUSIC_SPAM_WORDS) {
      if (hay.includes(word) && !qLow.includes(word.trim())) {
        return false;
      }
    }

    const dur = Number(durVal) || 0;
    if (dur > 0) {
      if (dur < 35) return false;
      const wantsLong = allowLongOpt || /(?:mix|микс|playlist|плейлист|ost|album|альбом|hour|час)/i.test(qLow);
      if (!wantsLong && dur > 1500) return false;
    }
    return true;
  }

  function sanitizeLyricsQuery(str) {
    if (!str) return '';
    return String(str)
      .replace(/[\(\[][^\)\]]*(?:official|video|audio|lyric|lyrics|remaster|hd|4k|hq|mv|visualizer|clip|клип|официальн|feat\.?|ft\.?|prod\.?)[^\)\]]*[\)\]]/gi, '')
      .replace(/\s*\|.*$/, '')
      .replace(/\s*-\s*topic$/i, '')
      .replace(/\b(?:feat\.?|ft\.?)\s+.+$/i, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function parseLrc(lrc) {
    if (!lrc || typeof lrc !== 'string') return [];
    const lines = lrc.split(/\r?\n/);
    const result = [];
    const timeExp = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    for (const line of lines) {
      const matches = [...line.matchAll(timeExp)];
      if (!matches.length) continue;
      const text = line.replace(timeExp, '').trim();
      for (const m of matches) {
        const min = parseInt(m[1], 10);
        const sec = parseInt(m[2], 10) + (m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) / 1000 : 0);
        if (Number.isFinite(min) && Number.isFinite(sec)) {
          result.push({ time: min * 60 + sec, text: text || '♪' });
        }
      }
    }
    return result.sort((a, b) => a.time - b.time);
  }

  function parseYouTubeMusicSearch(data, maxItems = 25, query = '') {
    const tabs = data?.contents?.tabbedSearchResultsRenderer?.tabs || [];
    const sections = tabs[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
    const out = [];
    const seen = new Set();

    for (const sec of sections) {
      const items = sec?.musicShelfRenderer?.contents || [];
      for (const it of items) {
        const m = it?.musicResponsiveListItemRenderer;
        if (!m) continue;
        const vid = m?.playlistItemData?.videoId
          || m?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId
          || '';
        if (!/^[a-zA-Z0-9_-]{11}$/.test(vid) || seen.has(vid)) continue;

        const cols = m.flexColumns || [];
        const title = cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.text || '';
        if (!title) continue;

        let artist = 'YouTube Music';
        let album = '';
        let duration = 0;
        const runs = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
        if (runs.length) {
          const parts = [];
          let cur = '';
          for (const r of runs) {
            const tx = r?.text || '';
            if (tx === ' • ' || tx === ' · ') {
              if (cur) { parts.push(cur); cur = ''; }
            } else {
              cur += tx;
            }
          }
          if (cur) parts.push(cur);
          for (const p of parts) {
            const d = parseDurationText(p);
            if (d > 0) duration = d;
            else if (artist === 'YouTube Music' && !/^(?:Песня|Song|Видео|Video|Трек)$/i.test(p)) artist = p;
            else if (!album && !/^(?:Песня|Song|Видео|Video|Трек)$/i.test(p)) album = p;
          }
        }

        if (!isLikelyMusicTrack(title, artist, duration, query)) continue;
        const thumbs = m?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
        const artwork = thumbs.length ? thumbs[thumbs.length - 1].url : '';

        seen.add(vid);
        out.push({
          id: `yt:${vid}`,
          title,
          artist,
          album,
          artwork,
          duration,
          source: 'youtube'
        });
        if (out.length >= maxItems) return out;
      }
    }
    return out;
  }

  function parseInnertubeSearch(data, maxItems = 30, query = '') {
    const sections = data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
    const tracks = [];
    const seen = new Set();
    for (const sec of sections) {
      const items = sec?.itemSectionRenderer?.contents || [];
      for (const it of items) {
        const v = it && it.videoRenderer;
        if (!v || !v.videoId || seen.has(v.videoId)) continue;
        const badges = v.badges || [];
        if (badges.some((b) => String(b?.metadataBadgeRenderer?.style || '').includes('LIVE'))) continue;
        const title = v.title?.runs?.[0]?.text || v.title?.simpleText || '';
        if (!title) continue;
        const artist = v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || 'YouTube';
        const duration = parseDurationText(v.lengthText?.simpleText || '');
        if (!isLikelyMusicTrack(title, artist, duration, query)) continue;
        seen.add(v.videoId);
        const thumbs = v.thumbnail?.thumbnails || [];
        const artwork = thumbs.length ? thumbs[thumbs.length - 1].url : '';
        tracks.push({
          id: `yt:${v.videoId}`,
          title,
          artist,
          artwork,
          duration,
          source: 'youtube'
        });
        if (tracks.length >= maxItems) return tracks;
      }
    }
    return tracks;
  }

  function normalizeArtistKey(artist) {
    let a = String(artist || '').toLowerCase().trim();
    if (!a || a === 'youtube music' || a === 'unknown artist' || a === 'неизвестный исполнитель') return '';
    a = a.replace(/\s*-\s*topic$/i, '')
      .replace(/\s+(?:feat\.?|ft\.?|x)\s+.+$/i, '')
      .split(/[,&•]/)[0]
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return a;
  }

  function normalizeTrackSignature(track) {
    if (!track) return '';
    let ttl = String(track.title || '').toLowerCase().trim();
    ttl = ttl
      .replace(/[\(\[][^\)\]]*(?:official|video|audio|lyric|lyrics|remaster|hd|4k|hq|mv|visualizer|clip|клип|официальн|feat\.?|ft\.?|prod\.?|explicit|clean|version|ver\.?|cut|edit)[^\)\]]*[\)\]]/gi, '')
      .replace(/\s*\|.*$/, '')
      .replace(/\b(?:feat\.?|ft\.?)\s+.+$/i, '')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!ttl) return '';
    const art = normalizeArtistKey(track.artist);
    return art ? `${art}::${ttl}` : ttl;
  }

  function parseYouTubeMusicRadio(data, maxItems = 25, seedVideoId = '') {
    const contents = data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || [];
    const out = [];
    const seen = new Set(seedVideoId ? [String(seedVideoId).replace(/^yt:/, '').trim()] : []);

    for (const item of contents) {
      const r = item?.playlistPanelVideoRenderer || item?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer;
      if (!r) continue;
      const cid = String(r.videoId || '').trim();
      if (!/^[a-zA-Z0-9_-]{11}$/.test(cid) || seen.has(cid)) continue;

      const title = Array.isArray(r?.title?.runs)
        ? r.title.runs.map((x) => x?.text || '').join('').trim()
        : (r?.title?.simpleText || '');
      if (!title) continue;

      const bylineRuns = r?.longBylineText?.runs || r?.shortBylineText?.runs || [];
      const nonSep = bylineRuns
        .map((x) => String(x?.text || '').trim())
        .filter((s) => s && s !== '•' && s !== '·' && s !== ',' && s !== '&');
      const artist = nonSep[0] || 'YouTube Music';
      let album = '';
      if (nonSep.length >= 2 &&
          !/^(?:\d{4}|\d+:\d+(?::\d+)?)$/.test(nonSep[1]) &&
          !/(?:views|просмотр|тыс\.|млн)/i.test(nonSep[1])) {
        album = nonSep[1];
      }

      const durText = r?.lengthText?.runs?.[0]?.text || r?.lengthText?.simpleText || '';
      const duration = parseDurationText(durText);
      if (duration < 35 || duration > 900) continue;
      if (!isLikelyMusicTrack({ title, artist, duration }, { allowLong: false })) continue;

      const thumbs = r?.thumbnail?.thumbnails || [];
      const artwork = thumbs.length ? thumbs[thumbs.length - 1].url : '';
      seen.add(cid);
      out.push({
        id: `yt:${cid}`,
        title,
        artist,
        album,
        artwork,
        duration,
        source: 'youtube'
      });
      if (out.length >= maxItems) break;
    }
    return out;
  }

  const TASTE_STORAGE_KEY = 'mintpy-wave-taste-v1';
  const sessionSkipArtists = new Map();

  function clampTaste(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  function loadTasteProfile() {
    const empty = { artists: {}, dislikedIds: [], dislikedSigs: [] };
    try {
      if (typeof localStorage === 'undefined') return empty;
      const raw = localStorage.getItem(TASTE_STORAGE_KEY);
      if (!raw) return empty;
      const parsed = JSON.parse(raw);
      return {
        artists: parsed && typeof parsed.artists === 'object' && !Array.isArray(parsed.artists) ? parsed.artists : {},
        dislikedIds: Array.isArray(parsed?.dislikedIds) ? parsed.dislikedIds : [],
        dislikedSigs: Array.isArray(parsed?.dislikedSigs) ? parsed.dislikedSigs : []
      };
    } catch {
      return empty;
    }
  }

  function saveTasteProfile(profile) {
    if (!profile) return;
    const artistsEntries = Object.entries(profile.artists || {})
      .sort((a, b) => (b[1]?.lastAt || 0) - (a[1]?.lastAt || 0))
      .slice(0, 200);
    const trimmed = {
      artists: Object.fromEntries(artistsEntries),
      dislikedIds: [...new Set(profile.dislikedIds || [])].slice(-300),
      dislikedSigs: [...new Set(profile.dislikedSigs || [])].slice(-300)
    };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(TASTE_STORAGE_KEY, JSON.stringify(trimmed));
      }
    } catch {}
  }

  function isTrackDisliked(track, profile = null) {
    if (!track) return false;
    const prof = profile || loadTasteProfile();
    if (track.id && Array.isArray(prof.dislikedIds) && prof.dislikedIds.includes(track.id)) return true;
    const sig = normalizeTrackSignature(track);
    return Boolean(sig && Array.isArray(prof.dislikedSigs) && prof.dislikedSigs.includes(sig));
  }

  function recordTrackFeedback(track, kind, customProfile = null) {
    if (!track) return customProfile || loadTasteProfile();
    const prof = customProfile || loadTasteProfile();
    const artKey = normalizeArtistKey(track.artist);
    const now = Date.now();
    if (artKey) {
      const prev = prof.artists[artKey] || { score: 0, skips: 0, finishes: 0, lastAt: now };
      if (kind === 'finish') {
        prev.score = clampTaste((prev.score || 0) + 2.5, -15, 25);
        prev.finishes = (prev.finishes || 0) + 1;
      } else if (kind === 'skip') {
        prev.score = clampTaste((prev.score || 0) - 1.8, -15, 25);
        prev.skips = (prev.skips || 0) + 1;
        sessionSkipArtists.set(artKey, (sessionSkipArtists.get(artKey) || 0) + 1);
      } else if (kind === 'dislike') {
        prev.score = clampTaste((prev.score || 0) - 2.5, -15, 25);
        sessionSkipArtists.set(artKey, (sessionSkipArtists.get(artKey) || 0) + 2);
      }
      prev.lastAt = now;
      prof.artists[artKey] = prev;
    }
    if (kind === 'dislike') {
      if (track.id && !prof.dislikedIds.includes(track.id)) prof.dislikedIds.push(track.id);
      const sig = normalizeTrackSignature(track);
      if (sig && !prof.dislikedSigs.includes(sig)) prof.dislikedSigs.push(sig);
    }
    if (!customProfile) saveTasteProfile(prof);
    return prof;
  }

  function extractYtVid(track) {
    if (!track || !track.id) return '';
    const raw = String(track.id);
    if (!raw.startsWith('yt:') || raw.startsWith('yt:ytsearch:')) return '';
    const vid = raw.slice(3).trim();
    return /^[a-zA-Z0-9_-]{11}$/.test(vid) ? vid : '';
  }

  function pickWaveSeeds({
    currentTrack = null,
    favorites = [],
    history = [],
    mode = 'all',
    context = 'wave',
    tasteProfile = null,
    recentSeedIds = [],
    maxSeeds = 3
  } = {}) {
    if (context === 'autoplay') {
      const curVid = extractYtVid(currentTrack);
      if (curVid) return [{ vid: curVid, track: currentTrack, reasonKey: 'rec_reason_current' }];
      for (const h of history) {
        const vid = extractYtVid(h);
        if (vid) return [{ vid, track: h, reasonKey: 'rec_reason_hist' }];
      }
      for (const f of favorites) {
        const vid = extractYtVid(f);
        if (vid) return [{ vid, track: f, reasonKey: 'rec_reason_fav' }];
      }
      return [];
    }

    const prof = tasteProfile || loadTasteProfile();
    const recentSet = new Set(recentSeedIds || []);
    const pool = new Map();
    const addCandidate = (track, reasonKey, baseWeight) => {
      const vid = extractYtVid(track);
      if (!vid || isTrackDisliked(track, prof)) return;
      const artKey = normalizeArtistKey(track.artist);
      const tasteScore = artKey ? (prof.artists?.[artKey]?.score || 0) : 0;
      let weight = baseWeight * Math.max(0.25, 1 + clampTaste(tasteScore, -10, 15) * 0.06);
      if (recentSet.has(vid)) weight *= 0.22;
      const existing = pool.get(vid);
      if (!existing || weight > existing.weight) {
        pool.set(vid, { vid, track, reasonKey, weight, artistKey: artKey });
      }
    };

    if (currentTrack) {
      addCandidate(currentTrack, 'rec_reason_current', mode === 'discover' ? 2.5 : 4.5);
    }
    favorites.slice(0, 30).forEach((f, idx) => {
      addCandidate(f, 'rec_reason_fav', 6.5 + Math.max(0, 1.5 - idx * 0.05));
    });
    history.slice(0, 40).forEach((h, idx) => {
      const plays = Math.min(Number(h?.playCount) || 1, 8);
      addCandidate(h, 'rec_reason_hist', 3.0 + plays * 1.1 + Math.max(0, 2.5 - idx * 0.12));
    });

    const chosen = [];
    const usedArtists = new Set();
    let remaining = Array.from(pool.values());
    while (chosen.length < maxSeeds && remaining.length > 0) {
      let candidates = remaining.filter((item) => !item.artistKey || !usedArtists.has(item.artistKey));
      if (!candidates.length) candidates = remaining;
      const totalWeight = candidates.reduce((sum, item) => sum + Math.max(0.05, item.weight), 0);
      let roll = Math.random() * totalWeight;
      let picked = candidates[0];
      for (const item of candidates) {
        roll -= Math.max(0.05, item.weight);
        if (roll <= 0) {
          picked = item;
          break;
        }
      }
      chosen.push({ vid: picked.vid, track: picked.track, reasonKey: picked.reasonKey });
      if (picked.artistKey) usedArtists.add(picked.artistKey);
      remaining = remaining.filter((item) => item.vid !== picked.vid);
    }
    return chosen;
  }

  function rankWaveCandidates(candidateLists, opts = {}) {
    const mode = opts.mode || 'all';
    const context = opts.context || 'wave';
    const queue = Array.isArray(opts.queue) ? opts.queue : [];
    const currentTrack = opts.currentTrack || null;
    const history = Array.isArray(opts.history) ? opts.history : [];
    const favorites = Array.isArray(opts.favorites) ? opts.favorites : [];
    const prof = opts.tasteProfile || loadTasteProfile();
    const skipMap = opts.sessionSkips instanceof Map ? opts.sessionSkips : sessionSkipArtists;
    const maxResults = opts.maxResults || 8;
    const maxPerArtist = opts.maxPerArtist || (context === 'autoplay' ? 1 : 2);

    const excludedIds = new Set(Array.isArray(prof.dislikedIds) ? prof.dislikedIds : []);
    const excludedSigs = new Set(Array.isArray(prof.dislikedSigs) ? prof.dislikedSigs : []);
    const addExclusion = (t) => {
      if (!t) return;
      if (t.id) excludedIds.add(t.id);
      const sig = normalizeTrackSignature(t);
      if (sig) excludedSigs.add(sig);
    };

    addExclusion(currentTrack);
    queue.forEach(addExclusion);
    const historyCut = mode === 'familiar' ? 8 : 40;
    history.slice(0, historyCut).forEach(addExclusion);

    const knownArtists = new Set();
    favorites.forEach((f) => {
      const k = normalizeArtistKey(f?.artist);
      if (k) knownArtists.add(k);
    });
    history.slice(0, 60).forEach((h) => {
      const k = normalizeArtistKey(h?.artist);
      if (k) knownArtists.add(k);
    });

    const bestByKey = new Map();
    const lists = Array.isArray(candidateLists) ? candidateLists : [];
    for (const entry of lists) {
      const items = Array.isArray(entry) ? entry : (entry?.tracks || []);
      const reason = Array.isArray(entry) ? '' : (entry?.reason || '');
      items.forEach((rawTrack, idx) => {
        if (!rawTrack || !rawTrack.id) return;
        if (excludedIds.has(rawTrack.id)) return;
        if (!isLikelyMusicTrack(rawTrack, { allowLong: false })) return;
        const sig = normalizeTrackSignature(rawTrack);
        if (sig && excludedSigs.has(sig)) return;

        const artKey = normalizeArtistKey(rawTrack.artist);
        const dur = Number(rawTrack.duration) || 0;
        const ttl = String(rawTrack.title || '');

        let score = (30 - Math.min(idx, 29)) * 0.45;
        const artScore = artKey ? clampTaste(prof.artists?.[artKey]?.score || 0, -10, 10) : 0;
        score += artScore * 0.75;
        const sessSkips = artKey ? (skipMap.get(artKey) || 0) : 0;
        score -= sessSkips * 14;

        if (mode === 'discover') {
          score += (artKey && knownArtists.has(artKey)) ? -12 : 4;
        } else if (mode === 'familiar') {
          if (artKey && knownArtists.has(artKey)) score += 7;
        } else if (mode === 'chill') {
          if (dur >= 150 && dur <= 360) score += 2;
          if (/phonk|hardstyle|sped\s*up|bass\s*boost|nightcore|metal|screamo/i.test(ttl)) score -= 5;
        } else if (mode === 'upbeat') {
          if (dur >= 115 && dur <= 265) score += 2;
          if (/sleep|lullaby|meditation|rain|ambient\s+sleep/i.test(ttl)) score -= 3;
        }

        const dedupKey = sig || rawTrack.id;
        const prev = bestByKey.get(dedupKey);
        if (!prev || score > prev.score) {
          bestByKey.set(dedupKey, { track: rawTrack, reason, score, artKey, sig });
        }
      });
    }

    const sorted = Array.from(bestByKey.values()).sort((a, b) => b.score - a.score);
    const out = [];
    const seenOutIds = new Set();
    const seenOutSigs = new Set();
    const artistCount = new Map();

    for (const item of sorted) {
      if (seenOutIds.has(item.track.id)) continue;
      if (item.sig && seenOutSigs.has(item.sig)) continue;
      if (item.artKey && (artistCount.get(item.artKey) || 0) >= maxPerArtist) continue;

      seenOutIds.add(item.track.id);
      if (item.sig) seenOutSigs.add(item.sig);
      if (item.artKey) artistCount.set(item.artKey, (artistCount.get(item.artKey) || 0) + 1);

      const copy = { ...item.track };
      if (item.reason) copy._matchReason = item.reason;
      out.push(copy);
      if (out.length >= maxResults) break;
    }
    return out;
  }

  function parseWatchNextRelated(data, maxItems = 16, seedVideoId = '') {
    const results = data?.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results || [];
    const out = [];
    const seen = new Set(seedVideoId ? [String(seedVideoId).replace(/^yt:/, '')] : []);

    for (const item of results) {
      if (item?.lockupViewModel) {
        const l = item.lockupViewModel;
        const cid = l.contentId || '';
        if (!/^[a-zA-Z0-9_-]{11}$/.test(cid) || seen.has(cid)) continue;

        let hasMusicBadge = false;
        let duration = 0;
        const overlays = l?.contentImage?.thumbnailViewModel?.overlays || [];
        for (const ov of overlays) {
          const badges = ov?.thumbnailBottomOverlayViewModel?.badges || [];
          for (const b of badges) {
            const tb = b?.thumbnailBadgeViewModel;
            if (!tb) continue;
            if (tb.text && !duration) duration = parseDurationText(tb.text);
            const iconName = tb?.icon?.sources?.[0]?.clientResource?.imageName;
            if (iconName === 'MUSIC') hasMusicBadge = true;
          }
        }
        if (!hasMusicBadge || duration < 35 || duration > 1200) continue;

        const title = l?.metadata?.lockupMetadataViewModel?.title?.content || '';
        const artist = l?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content || 'YouTube Music';
        if (!isLikelyMusicTrack(title, artist, duration, '')) continue;

        const srcs = l?.contentImage?.thumbnailViewModel?.image?.sources || [];
        const artwork = srcs.length ? srcs[srcs.length - 1].url : '';
        seen.add(cid);
        out.push({ id: `yt:${cid}`, title, artist, artwork, duration, source: 'youtube' });
      } else if (item?.compactVideoRenderer) {
        const cv = item.compactVideoRenderer;
        const cid = cv.videoId || '';
        if (!/^[a-zA-Z0-9_-]{11}$/.test(cid) || seen.has(cid)) continue;
        const duration = parseDurationText(cv?.lengthText?.simpleText || '');
        const title = cv?.title?.simpleText || cv?.title?.runs?.[0]?.text || '';
        const artist = cv?.longBylineText?.runs?.[0]?.text || 'YouTube Music';
        if (duration < 35 || duration > 900 || !isLikelyMusicTrack(title, artist, duration, '')) continue;
        const thumbs = cv?.thumbnail?.thumbnails || [];
        const artwork = thumbs.length ? thumbs[thumbs.length - 1].url : '';
        seen.add(cid);
        out.push({ id: `yt:${cid}`, title, artist, artwork, duration, source: 'youtube' });
      }
      if (out.length >= maxItems) break;
    }
    return out;
  }

  function detectPlaylistProvider(rawInput) {
    let url = String(rawInput || '').trim();
    if (!url) return null;
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;

    const lower = url.toLowerCase();
    if (lower.includes('spotify.com')) {
      return {
        provider: 'spotify',
        url,
        embedUrl: url.replace(/open\.spotify\.com\/(intl-[a-z]{2}\/)?/i, 'open.spotify.com/embed/')
      };
    }

    if (lower.includes('music.yandex.') || lower.includes('yandex.ru') || lower.includes('ya.ru')) {
      let yandexUser = '';
      let yandexKind = '';
      let yandexAlbumId = '';
      try {
        const u = new URL(url);
        const parts = u.pathname.split('/').filter(Boolean);
        const plIdx = parts.indexOf('playlists');
        if (plIdx >= 0 && parts[plIdx + 1]) {
          yandexKind = parts[plIdx + 1];
          yandexUser = parts[plIdx - 1] || 'users';
        }
        const albIdx = parts.indexOf('album');
        if (albIdx >= 0 && parts[albIdx + 1]) {
          yandexAlbumId = parts[albIdx + 1];
        }
      } catch {}
      return { provider: 'yandex', url, yandexUser, yandexKind, yandexAlbumId };
    }

    let listId = '';
    let videoId = '';
    try {
      const u = new URL(url);
      listId = u.searchParams.get('list') || '';
      videoId = u.searchParams.get('v') || '';
      if (!videoId && u.hostname.includes('youtu.be')) {
        videoId = u.pathname.replace(/^\//, '').split('/')[0] || '';
      }
    } catch {
      const lm = url.match(/[?&]list=([a-zA-Z0-9_-]+)/);
      if (lm) listId = lm[1];
      const vm = url.match(/(?:v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      if (vm) videoId = vm[1];
    }
    if (videoId && !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) videoId = '';
    return { provider: 'youtube', url, listId, videoId };
  }

  return {
    VERSION,
    esc,
    fmtTime,
    parseDurationText,
    isLikelyMusicTrack,
    sanitizeLyricsQuery,
    parseLrc,
    parseYouTubeMusicSearch,
    parseYouTubeMusicRadio,
    parseInnertubeSearch,
    parseWatchNextRelated,
    normalizeTrackSignature,
    loadTasteProfile,
    saveTasteProfile,
    recordTrackFeedback,
    isTrackDisliked,
    pickWaveSeeds,
    rankWaveCandidates,
    detectPlaylistProvider
  };
});
