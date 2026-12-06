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

  const VERSION = '6.2.3';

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
    parseInnertubeSearch,
    parseWatchNextRelated,
    detectPlaylistProvider
  };
});
