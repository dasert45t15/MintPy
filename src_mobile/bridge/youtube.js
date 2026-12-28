// ============================================================================
// MintPy Mobile YouTube Music Search, Related Wave & Stream Resolver
// Uses YouTube Music (WEB_REMIX Songs/Videos) + ANDROID_VR/IOS/Piped streams.
// ============================================================================
(function () {
  'use strict';

  const U = window.MintPyUtils || {};
  const STREAM_CACHE_TTL_MS = 25 * 60 * 1000;
  const VISITOR_CACHE_TTL_MS = 30 * 60 * 1000;
  const streamUrlCache = new Map();
  const streamInFlight = new Map();
  let cachedVisitorData = '';
  let visitorDataTs = 0;
  let visitorDataInFlight = null;

  const PLAYER_CLIENTS = [
    {
      name: 'VISIONOS 1.02',
      fastSkipProbe: true,
      needsVisitorData: true,
      endpoint: 'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false',
      fallbackEndpoint: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
        'X-Youtube-Client-Name': '101',
        'X-Youtube-Client-Version': '1.02',
        'Origin': 'https://www.youtube.com'
      },
      client: {
        clientName: 'VISIONOS',
        clientVersion: '1.02',
        deviceMake: 'Apple',
        deviceModel: 'RealityDevice17,1',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
        osName: 'visionOS',
        osVersion: '26.5.23O471',
        hl: 'en',
        timeZone: 'UTC',
        utcOffsetMinutes: 0
      }
    },
    {
      name: 'ANDROID_VR 1.60.19',
      needsVisitorData: true,
      endpoint: 'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false',
      fallbackEndpoint: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
        'X-Youtube-Client-Name': '28',
        'X-Youtube-Client-Version': '1.60.19'
      },
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.60.19',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        androidSdkVersion: 32,
        osName: 'Android',
        osVersion: '12L',
        hl: 'en',
        gl: 'US'
      }
    },
    {
      name: 'ANDROID 20.10.38',
      endpoint: 'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false',
      fallbackEndpoint: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
        'X-Youtube-Client-Name': '3',
        'X-Youtube-Client-Version': '20.10.38'
      },
      client: {
        clientName: 'ANDROID',
        clientVersion: '20.10.38',
        androidSdkVersion: 34,
        osName: 'Android',
        osVersion: '14',
        hl: 'en',
        gl: 'US'
      }
    },
    {
      name: 'IOS 20.10.4',
      endpoint: 'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false',
      fallbackEndpoint: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
        'X-Youtube-Client-Name': '5',
        'X-Youtube-Client-Version': '20.10.4'
      },
      client: {
        clientName: 'IOS',
        clientVersion: '20.10.4',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '18.3.2.22D82',
        hl: 'en',
        gl: 'US'
      }
    }
  ];

  const PIPED_INSTANCES = [
    'https://api.piped.private.coffee'
  ];

  function createYouTubeResolver(net, hooks = {}) {
    async function postInnertube(path, payload, headers = {}, hosts = ['https://youtubei.googleapis.com', 'https://www.youtube.com']) {
      let lastErr = null;
      for (const base of hosts) {
        try {
          return await net.postJson(`${base}/youtubei/v1/${path}?prettyPrint=false`, payload, headers);
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error('Innertube request failed');
    }

    async function getVisitorData(forceRefresh = false) {
      if (!forceRefresh && cachedVisitorData && (Date.now() - visitorDataTs) < VISITOR_CACHE_TTL_MS) {
        return cachedVisitorData;
      }
      if (!forceRefresh && visitorDataInFlight) {
        return visitorDataInFlight;
      }
      const p = (async () => {
        try {
          const res = await postInnertube('visitor_id', {
            context: { client: { clientName: 'WEB', clientVersion: '2.20250317.00.00', hl: 'en', gl: 'US' } }
          }, {}, ['https://youtubei.googleapis.com', 'https://www.youtube.com']);
          const vd = res?.responseContext?.visitorData || '';
          if (vd) {
            cachedVisitorData = vd;
            visitorDataTs = Date.now();
          }
          return vd || cachedVisitorData || '';
        } catch {
          return cachedVisitorData || '';
        } finally {
          visitorDataInFlight = null;
        }
      })();
      visitorDataInFlight = p;
      return p;
    }

    async function lookupDirectVideo(vid) {
      if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) return null;
      const cfg = PLAYER_CLIENTS[0];
      try {
        const vdStr = cfg.needsVisitorData ? await getVisitorData(false) : '';
        const clientObj = vdStr ? { ...cfg.client, visitorData: vdStr } : { ...cfg.client };
        const hdrs = vdStr ? { ...cfg.headers, 'X-Goog-Visitor-Id': vdStr } : cfg.headers;
        const json = await postInnertube('player', {
          context: { client: clientObj },
          videoId: vid,
          contentCheckOk: true,
          racyCheckOk: true
        }, hdrs, ['https://youtubei.googleapis.com', 'https://www.youtube.com']);
        const vd = json?.videoDetails;
        if (!vd || !vd.title) return null;
        const thumbs = vd.thumbnail?.thumbnails || [];
        return {
          id: `yt:${vid}`,
          title: vd.title,
          artist: vd.author || 'YouTube Music',
          artwork: thumbs.length ? thumbs[thumbs.length - 1].url : '../assets/mintpy-logo.png',
          duration: parseInt(vd.lengthSeconds, 10) || 0,
          source: 'youtube'
        };
      } catch {
        return null;
      }
    }

    async function searchTracks(query) {
      if (!query || typeof query !== 'string') return [];
      const cleanQ = query.trim();
      if (!cleanQ) return [];

      // 0. Direct YouTube / YouTube Music link support
      const linkMatch = cleanQ.match(/(?:youtube\.com\/watch\?(?:.*&)?v=|music\.youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
      if (linkMatch) {
        const direct = await lookupDirectVideo(linkMatch[1]);
        if (direct) return [direct];
      }

      const ytmHeaders = {
        'Origin': 'https://music.youtube.com',
        'Referer': 'https://music.youtube.com/'
      };
      const ytmCtx = {
        client: { clientName: 'WEB_REMIX', clientVersion: '1.20250317.01.00', hl: 'ru', gl: 'RU' }
      };
      const preferWeb = U.isMixOrCompilationQuery ? U.isMixOrCompilationQuery(cleanQ) : false;
      const scoredById = new Map();
      let allNetworkFailed = true;
      let ytmReachable = true;
      let webReachable = true;
      let relevantCount = 0;

      const collectScored = (tracks, sourceBonus) => {
        if (!Array.isArray(tracks)) return;
        tracks.forEach((tr, idx) => {
          if (!tr || !tr.id) return;
          const rel = U.scoreSearchRelevance ? U.scoreSearchRelevance(tr, cleanQ) : { score: 0, isRelevant: true };
          const total = rel.score + (rel.isRelevant ? sourceBonus : 0) - idx * 0.35;
          const prev = scoredById.get(tr.id);
          if (!prev) {
            if (rel.isRelevant) relevantCount++;
            scoredById.set(tr.id, { track: tr, total, isRelevant: rel.isRelevant });
          } else if (total > prev.total) {
            if (!prev.isRelevant && rel.isRelevant) relevantCount++;
            scoredById.set(tr.id, { track: tr, total, isRelevant: rel.isRelevant });
          }
        });
      };

      const fetchYtmSearch = async (params, bonus) => {
        if (!ytmReachable) return;
        try {
          const data = await postInnertube(
            'search',
            { context: ytmCtx, query: cleanQ, params },
            ytmHeaders,
            ['https://youtubei.googleapis.com', 'https://music.youtube.com']
          );
          allNetworkFailed = false;
          const parsed = U.parseYouTubeMusicSearch ? U.parseYouTubeMusicSearch(data, 25, cleanQ) : [];
          collectScored(parsed, bonus);
        } catch {
          ytmReachable = false;
        }
      };

      const fetchWebSearch = async (bonus) => {
        if (!webReachable) return;
        try {
          const data = await postInnertube(
            'search',
            { context: { client: { clientName: 'WEB', clientVersion: '2.20250317.00.00', hl: 'ru', gl: 'RU' } }, query: cleanQ },
            {},
            ['https://youtubei.googleapis.com', 'https://www.youtube.com']
          );
          allNetworkFailed = false;
          const parsed = U.parseInnertubeSearch ? U.parseInnertubeSearch(data, 25, cleanQ) : [];
          collectScored(parsed, bonus);
        } catch (err) {
          webReachable = false;
          console.warn('Filtered Innertube search fallback:', err.message || err);
        }
      };

      if (preferWeb) {
        // Playlist / mix / vibe queries live on full YouTube catalog; keep pure playlist ordering without 2-min YTM Songs noise
        await fetchWebSearch(10.0);
        if (scoredById.size < 4 && ytmReachable) {
          await fetchYtmSearch('EgWKAQIIAWoKEAkQBRAKEAMQBA==', 1.5);
        }
      } else {
        await fetchYtmSearch('EgWKAQIIAWoKEAkQBRAKEAMQBA==', 5.0);
        if (relevantCount < 8 && ytmReachable) {
          await fetchYtmSearch('EgWKAQJQAWoKEAkQBRAKEAMQBA==', 1.5);
        }
        if (relevantCount < 6 && webReachable) {
          await fetchWebSearch(2.0);
        }
      }

      if (scoredById.size > 0) {
        return Array.from(scoredById.values())
          .sort((a, b) => b.total - a.total)
          .slice(0, 25)
          .map((e) => e.track);
      }

      // Live Piped mirror fallback (works even if googleapis + youtube.com are blocked by ISP)
      const pipedFilters = preferWeb ? ['all', 'videos'] : ['music_songs', 'videos'];
      for (const base of PIPED_INSTANCES) {
        for (const filter of pipedFilters) {
          try {
            const raw = await net.getUrl(`${base}/search?q=${encodeURIComponent(cleanQ)}&filter=${filter}`);
            if (!raw) continue;
            const json = JSON.parse(raw);
            allNetworkFailed = false;
            const items = Array.isArray(json?.items) ? json.items : [];
            const out = items
              .filter((i) => i && i.url && i.url.includes('v=') && (!i.type || i.type === 'stream'))
              .slice(0, 25)
              .map((i) => {
                const m = String(i.url).match(/v=([a-zA-Z0-9_-]{11})/);
                return m ? {
                  id: `yt:${m[1]}`,
                  title: i.title || 'YouTube Track',
                  artist: i.uploaderName || 'YouTube',
                  artwork: i.thumbnail || '../assets/mintpy-logo.png',
                  duration: Number(i.duration) || 0,
                  source: 'youtube'
                } : null;
              })
              .filter((t) => t && (!U.isLikelyMusicTrack || U.isLikelyMusicTrack(t.title, t.artist, t.duration, cleanQ)));
            if (out.length > 0) return out;
          } catch {}
        }
      }

      if (allNetworkFailed) {
        throw new Error('Не удалось подключиться к YouTube — включите VPN или проверьте интернет');
      }
      return [];
    }

    async function getRelatedTracks(rawVideoId, mode = 'all') {
      const vid = String(rawVideoId || '').replace(/^yt:/, '').trim();
      if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) return [];

      const vdStr = await getVisitorData(false);
      const ytmHeaders = {
        'Origin': 'https://music.youtube.com',
        'Referer': 'https://music.youtube.com/',
        ...(vdStr ? { 'X-Goog-Visitor-Id': vdStr } : {})
      };
      const ytmCtx = {
        client: {
          clientName: 'WEB_REMIX',
          clientVersion: '1.20250317.01.00',
          hl: 'ru',
          gl: 'RU',
          ...(vdStr ? { visitorData: vdStr } : {})
        }
      };

      const collected = [];
      const seenIds = new Set();
      const appendUnique = (items) => {
        if (!Array.isArray(items)) return;
        for (const item of items) {
          if (!item || !item.id || seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          collected.push(item);
          if (collected.length >= 25) break;
        }
      };

      const fetchYtmRadio = async (prefix, params = '') => {
        try {
          const payload = {
            context: ytmCtx,
            videoId: vid,
            playlistId: prefix + vid,
            isAudioOnly: true,
            enablePersistentPlaylistPanel: true
          };
          if (params) payload.params = params;
          const data = await postInnertube('next', payload, ytmHeaders, ['https://youtubei.googleapis.com', 'https://music.youtube.com']);
          const parsed = U.parseYouTubeMusicRadio ? U.parseYouTubeMusicRadio(data, 25, vid) : [];
          appendUnique(parsed);
        } catch {}
      };

      if (mode === 'chill') await fetchYtmRadio('RDAMVM', 'wAEB8gECGAQ=');
      else if (mode === 'upbeat') await fetchYtmRadio('RDATmYv', '');
      else if (mode === 'discover') await fetchYtmRadio('RDATpXv', '');
      else if (mode === 'familiar') await fetchYtmRadio('RDATiXv', '');
      else await fetchYtmRadio('RDAMVM', '');

      if (mode !== 'all' && collected.length < 6) {
        await fetchYtmRadio('RDAMVM', '');
      }

      if (collected.length < 4) {
        try {
          const data = await postInnertube('next', {
            context: { client: { clientName: 'WEB', clientVersion: '2.20250317.00.00', hl: 'ru', gl: 'RU' } },
            videoId: vid
          }, {}, ['https://youtubei.googleapis.com', 'https://www.youtube.com']);
          appendUnique(U.parseWatchNextRelated ? U.parseWatchNextRelated(data, 16, vid) : []);
        } catch {}
      }

      return collected;
    }

    async function pickRawStreamCandidate(json, userAgent, opts = {}) {
      const sd = json && json.streamingData;
      if (!sd) return null;

      const isUnsupportedAudio = (mime) => /(?:ac-3|ec-3|ac-4|dts|iamf|drc)/i.test(String(mime || ''));
      const adaptive = (sd.adaptiveFormats || [])
        .filter((f) => {
          const mt = String(f?.mimeType || '');
          return f && f.url && !isUnsupportedAudio(mt) && (mt.startsWith('audio/') || mt.includes('audio/mp4') || mt.includes('audio/webm'));
        })
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const itag140 = adaptive.find((f) => f.itag === 140);
      const itag251 = adaptive.find((f) => f.itag === 251) || adaptive.find((f) => (f.mimeType || '').includes('audio/webm'));
      const bestMp4 = itag140 || adaptive.find((f) => (f.mimeType || '').includes('audio/mp4') && (f.mimeType || '').includes('mp4a')) || null;
      const bestAdaptive = opts.preferAltFormat
        ? (itag251 || bestMp4 || adaptive[0] || null)
        : (bestMp4 || itag251 || adaptive[0] || null);

      const progFormats = (sd.formats || []).filter((f) => f && f.url && (f.mimeType || '').includes('video/mp4'));
      const itag18 = progFormats.find((f) => f.itag === 18);
      const progressiveCandidates = itag18 ? [itag18, ...progFormats.filter((f) => f !== itag18)] : progFormats;

      if (opts.skipProbe) {
        if (bestAdaptive) {
          return { url: bestAdaptive.url, userAgent, mimeType: bestAdaptive.mimeType || 'audio/mp4' };
        }
        if (progressiveCandidates.length > 0) {
          return { url: progressiveCandidates[0].url, userAgent, mimeType: progressiveCandidates[0].mimeType || 'video/mp4' };
        }
        if (sd.hlsManifestUrl) {
          return { url: sd.hlsManifestUrl, userAgent, mimeType: 'application/vnd.apple.mpegurl' };
        }
        return null;
      }

      const orderedCandidates = [];
      if (opts.preferAltFormat) {
        if (itag251) orderedCandidates.push(itag251);
        for (const f of progressiveCandidates) orderedCandidates.push(f);
        if (bestMp4) orderedCandidates.push(bestMp4);
      } else {
        if (bestAdaptive) orderedCandidates.push(bestAdaptive);
        for (const f of progressiveCandidates) orderedCandidates.push(f);
      }

      if (net.hasStreamProbe()) {
        for (const f of orderedCandidates) {
          if (f && f.url && await net.probeStream(f.url, userAgent)) {
            return { url: f.url, userAgent, mimeType: f.mimeType || 'audio/mp4' };
          }
        }
        if (opts.preferAltFormat && sd.hlsManifestUrl && await net.probeStream(sd.hlsManifestUrl, userAgent)) {
          return { url: sd.hlsManifestUrl, userAgent, mimeType: 'application/vnd.apple.mpegurl' };
        }
        return null;
      }

      if (orderedCandidates.length > 0) {
        const f = orderedCandidates[0];
        return { url: f.url, userAgent, mimeType: f.mimeType || 'audio/mp4' };
      }
      if (sd.hlsManifestUrl) {
        return { url: sd.hlsManifestUrl, userAgent, mimeType: 'application/vnd.apple.mpegurl' };
      }
      return null;
    }

    function isGenericSpotifyCover(url) {
      const s = String(url || '');
      return s.includes('scdn.co/') || s.includes('spotifycdn.com/');
    }

    async function resolveSearchCandidates(track, maxCandidates = 3) {
      if (!track) return [];
      let rawArtist = String(track.artist || '');
      let rawTitle = String(track.title || '');
      const idStr = String(track.id || '').replace(/^yt:/, '');
      if (!rawTitle && idStr.startsWith('ytsearch:')) {
        let decoded = idStr.slice(9);
        try { decoded = decodeURIComponent(decoded); } catch {}
        const sep = decoded.indexOf(' - ');
        if (sep > 0) {
          rawArtist = decoded.slice(0, sep).trim();
          rawTitle = decoded.slice(sep + 3).trim();
        } else {
          rawTitle = decoded.trim();
        }
      }

      const cleaned = typeof U.cleanImportedTrackQuery === 'function'
        ? U.cleanImportedTrackQuery(rawArtist, rawTitle)
        : {
          cleanArtist: rawArtist.replace(/\u00A0/g, ' ').trim(),
          primaryArtist: rawArtist.replace(/\u00A0/g, ' ').split(',')[0].trim(),
          cleanTitle: rawTitle.replace(/\u00A0/g, ' ').trim(),
          bareTitle: rawTitle.replace(/\u00A0/g, ' ').trim(),
          fullQuery: `${rawArtist} ${rawTitle}`.trim(),
          simpleQuery: `${rawArtist} ${rawTitle}`.trim()
        };

      const hasMultiArtist = /[,;&]/.test(cleaned.cleanArtist);
      const queries = [];
      const pushQ = (q) => {
        const s = String(q || '').trim();
        if (s && !queries.includes(s)) queries.push(s);
      };
      if (hasMultiArtist) {
        pushQ(cleaned.simpleQuery);
        pushQ(cleaned.fullQuery);
      } else {
        pushQ(cleaned.fullQuery);
        pushQ(cleaned.simpleQuery);
      }
      pushQ(cleaned.bareTitle);

      const excludedSet = new Set(
        (Array.isArray(track.excludeIds) ? track.excludeIds : [])
          .map((x) => String(x || '').replace(/^yt:/, '').trim())
          .filter(Boolean)
      );

      const pool = new Map();
      const scoreFn = typeof U.scoreImportedCandidate === 'function'
        ? (c) => U.scoreImportedCandidate(c, rawArtist, rawTitle, Number(track.duration) || 0)
        : () => 0;

      for (let i = 0; i < queries.length; i++) {
        let found = [];
        try {
          found = await searchTracks(queries[i]);
        } catch {}
        for (const c of (found || [])) {
          const vid = String(c?.id || '').replace(/^yt:/, '');
          if (!/^[a-zA-Z0-9_-]{11}$/.test(vid) || excludedSet.has(vid) || pool.has(vid)) continue;
          pool.set(vid, { track: c, score: scoreFn(c) });
        }
        if (pool.size > 0 && (excludedSet.size === 0 || pool.size >= maxCandidates)) {
          let bestScore = -1e9;
          for (const entry of pool.values()) {
            if (entry.score > bestScore) bestScore = entry.score;
          }
          if (bestScore >= 25) break;
        }
      }

      return Array.from(pool.values())
        .sort((a, b) => b.score - a.score)
        .slice(0, maxCandidates)
        .map((e) => e.track);
    }

    async function resolveSearchTrack(track) {
      if (!track) return track;
      const oldId = String(track.id || '');
      const candidates = await resolveSearchCandidates(track, 1);
      if (!candidates.length) return track;
      const best = candidates[0];
      const resolvedId = best.id;
      const nextDuration = Number(best.duration) || Number(track.duration) || 0;
      const nextArtwork = (!track.artwork || isGenericSpotifyCover(track.artwork))
        ? (best.artwork || track.artwork || '')
        : track.artwork;
      const resolved = {
        ...track,
        id: resolvedId,
        duration: nextDuration,
        artwork: nextArtwork
      };
      if (oldId.startsWith('yt:ytsearch:') && resolvedId !== oldId && typeof hooks.onTrackResolved === 'function') {
        try { hooks.onTrackResolved(oldId, { id: resolvedId, duration: nextDuration, artwork: nextArtwork }); } catch {}
      }
      return resolved;
    }

    async function findPlayableMirror(track, excludeIds = []) {
      if (!track) return null;
      const oldId = String(track.id || '');
      const candidates = await resolveSearchCandidates({ ...track, excludeIds }, 4);
      for (const cand of candidates) {
        const raw = await resolveRawUpstream({ ...cand, id: cand.id }, { forceProbe: false });
        if (raw && raw.url) {
          const resolvedId = `yt:${raw.videoId}`;
          const nextDuration = Number(cand.duration) || Number(track.duration) || 0;
          const nextArtwork = (!track.artwork || isGenericSpotifyCover(track.artwork))
            ? (cand.artwork || track.artwork || '')
            : track.artwork;
          const updated = { ...track, id: resolvedId, duration: nextDuration, artwork: nextArtwork };
          if (oldId && resolvedId !== oldId && typeof hooks.onTrackResolved === 'function') {
            try { hooks.onTrackResolved(oldId, { id: resolvedId, duration: nextDuration, artwork: nextArtwork }); } catch {}
          }
          return { track: updated, raw };
        }
      }
      return null;
    }

    async function resolveRawUpstream(track, opts = {}) {
      if (!track) return null;
      const oldTrackId = String(track.id || '');
      let candidateList = [];
      let directVid = oldTrackId.replace(/^yt:/, '');
      if (/^[a-zA-Z0-9_-]{11}$/.test(directVid)) {
        candidateList = [{ id: `yt:${directVid}`, duration: track.duration, artwork: track.artwork }];
      } else {
        candidateList = await resolveSearchCandidates(track, 3);
      }
      if (!candidateList.length) return null;

      for (const cand of candidateList) {
        const videoId = String(cand.id || '').replace(/^yt:/, '');
        if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) continue;

        for (const cfg of PLAYER_CLIENTS) {
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const vdStr = cfg.needsVisitorData ? await getVisitorData(Boolean(opts.forceProbe) || attempt > 0) : '';
              const clientObj = vdStr ? { ...cfg.client, visitorData: vdStr } : { ...cfg.client };
              const hdrs = vdStr ? { ...cfg.headers, 'X-Goog-Visitor-Id': vdStr } : cfg.headers;
              const hosts = cfg.fallbackEndpoint
                ? ['https://youtubei.googleapis.com', 'https://www.youtube.com']
                : ['https://youtubei.googleapis.com'];
              const json = await postInnertube('player', {
                context: { client: clientObj },
                videoId,
                contentCheckOk: true,
                racyCheckOk: true
              }, hdrs, hosts);
              if (attempt === 0 && cfg.needsVisitorData && json?.playabilityStatus?.status === 'LOGIN_REQUIRED' && !opts.forceProbe) {
                continue;
              }
              const skipProbe = !opts.forceProbe && cfg.fastSkipProbe === true;
              const raw = await pickRawStreamCandidate(json, cfg.headers['User-Agent'], {
                skipProbe,
                preferAltFormat: Boolean(opts.forceProbe)
              });
              if (raw && raw.url) {
                const resolvedId = `yt:${videoId}`;
                if (oldTrackId.startsWith('yt:ytsearch:') && resolvedId !== oldTrackId) {
                  const nextDur = Number(cand.duration) || Number(track.duration) || 0;
                  const nextArt = (!track.artwork || isGenericSpotifyCover(track.artwork))
                    ? (cand.artwork || track.artwork || '')
                    : track.artwork;
                  track.id = resolvedId;
                  if (nextDur) track.duration = nextDur;
                  if (nextArt) track.artwork = nextArt;
                  if (typeof hooks.onTrackResolved === 'function') {
                    try { hooks.onTrackResolved(oldTrackId, { id: resolvedId, duration: nextDur, artwork: nextArt }); } catch {}
                  }
                }
                return { ...raw, videoId };
              }
              break;
            } catch {
              break;
            }
          }
        }
      }
      return null;
    }

    async function resolveStreamUrl(track, localBlobTracks, opts = {}) {
      if (!track) return '';
      if (track.source === 'local') {
        if (track.directUrl) return track.directUrl;
        const cachedLocal = localBlobTracks.get(track.filepath || track.id);
        if (cachedLocal) return cachedLocal;
      }

      const cacheKey = String(track.id || '');
      if (!opts.forceProbe) {
        const cached = streamUrlCache.get(cacheKey);
        if (cached && Date.now() - cached.ts < STREAM_CACHE_TTL_MS) {
          return cached.url;
        }
        if (streamInFlight.has(cacheKey)) {
          return streamInFlight.get(cacheKey);
        }
      } else {
        streamUrlCache.delete(cacheKey);
      }

      const promise = (async () => {
        const raw = await resolveRawUpstream(track, opts);
        if (raw && raw.url) {
          const proxied = net.wrapProxyStream(raw.url, raw.userAgent, raw.mimeType);
          const entry = { url: proxied, ts: Date.now() };
          if (streamUrlCache.size > 120) streamUrlCache.clear();
          streamUrlCache.set(cacheKey, entry);
          streamUrlCache.set(`yt:${raw.videoId}`, entry);
          return proxied;
        }
        return '';
      })();

      if (!opts.forceProbe) streamInFlight.set(cacheKey, promise);
      try {
        return await promise;
      } finally {
        if (!opts.forceProbe) streamInFlight.delete(cacheKey);
      }
    }

    function invalidateStream(trackId) {
      if (!trackId) return;
      const key = String(trackId);
      streamUrlCache.delete(key);
      streamUrlCache.delete(key.startsWith('yt:') ? key : `yt:${key}`);
    }

    async function getYouTubeCaptions(rawVideoId) {
      const vid = String(rawVideoId || '').replace(/^yt:/, '').trim();
      if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) return { ok: false };
      const cfg = PLAYER_CLIENTS[0];
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const vdStr = cfg.needsVisitorData ? await getVisitorData(attempt > 0) : '';
          const clientObj = vdStr ? { ...cfg.client, hl: 'ru', visitorData: vdStr } : { ...cfg.client, hl: 'ru' };
          const hdrs = vdStr ? { ...cfg.headers, 'X-Goog-Visitor-Id': vdStr } : cfg.headers;
          const json = await postInnertube('player', {
            context: { client: clientObj },
            videoId: vid,
            contentCheckOk: true,
            racyCheckOk: true
          }, hdrs, ['https://youtubei.googleapis.com', 'https://www.youtube.com']);
          if (attempt === 0 && json?.playabilityStatus?.status === 'LOGIN_REQUIRED') continue;
          const tracks = json?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
          if (!Array.isArray(tracks) || !tracks.length) return { ok: false };
          const scoreTrack = (t) => {
            if (!t || !t.baseUrl) return -1;
            const isManual = t.kind !== 'asr';
            const lang = String(t.languageCode || '').toLowerCase();
            if (isManual && lang.startsWith('ru')) return 60;
            if (isManual && lang.startsWith('en')) return 50;
            if (isManual) return 40;
            if (lang.startsWith('ru')) return 30;
            if (lang.startsWith('en')) return 20;
            return 10;
          };
          const best = tracks.slice().sort((a, b) => scoreTrack(b) - scoreTrack(a))[0];
          if (!best || !best.baseUrl) return { ok: false };
          const capUrl = best.baseUrl.includes('fmt=') ? best.baseUrl : `${best.baseUrl}&fmt=json3`;
          const raw = await net.getUrl(capUrl);
          if (!raw) return { ok: false };
          return {
            ok: true,
            lang: String(best.languageCode || ''),
            kind: String(best.kind || ''),
            isAuto: best.kind === 'asr',
            json3: raw
          };
        } catch {}
      }
      return { ok: false };
    }

    return { searchTracks, getRelatedTracks, resolveSearchTrack, findPlayableMirror, resolveRawUpstream, resolveStreamUrl, invalidateStream, getYouTubeCaptions };
  }

  window.MintPyMobileYouTube = { createYouTubeResolver };
})();
