// ============================================================================
// MintPy Mobile YouTube Music Search, Related Wave & Stream Resolver
// Uses YouTube Music (WEB_REMIX Songs/Videos) + ANDROID_VR/IOS/Piped streams.
// ============================================================================
(function () {
  'use strict';

  const U = window.MintPyUtils || {};
  const STREAM_CACHE_TTL_MS = 25 * 60 * 1000;
  const streamUrlCache = new Map();
  const streamInFlight = new Map();

  const PLAYER_CLIENTS = [
    {
      name: 'ANDROID_VR 1.60.19',
      endpoint: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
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
      endpoint: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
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
      endpoint: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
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
    'https://pipedapi.kavin.rocks',
    'https://pipedapi.adminforge.de'
  ];

  function createYouTubeResolver(net) {
    async function searchTracks(query) {
      if (!query || typeof query !== 'string') return [];
      const cleanQ = query.trim();
      if (!cleanQ) return [];

      // 1. Primary: Official YouTube Music Catalog (Songs + Music Videos — zero vlogs/shops!)
      const ytmHeaders = {
        'Origin': 'https://music.youtube.com',
        'Referer': 'https://music.youtube.com/'
      };
      const ytmCtx = {
        client: { clientName: 'WEB_REMIX', clientVersion: '1.20250317.01.00', hl: 'ru', gl: 'RU' }
      };
      const combined = [];
      const seenIds = new Set();

      for (const filterParams of ['EgWKAQIIAWoKEAkQBRAKEAMQBA==', 'EgWKAQJQAWoKEAkQBRAKEAMQBA==']) {
        try {
          const data = await net.postJson(
            'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
            { context: ytmCtx, query: cleanQ, params: filterParams },
            ytmHeaders
          );
          const parsed = U.parseYouTubeMusicSearch ? U.parseYouTubeMusicSearch(data, 25, cleanQ) : [];
          for (const tr of parsed) {
            if (!seenIds.has(tr.id)) {
              seenIds.add(tr.id);
              combined.push(tr);
            }
          }
          if (combined.length >= 12) return combined;
        } catch {}
      }

      // 2. Secondary: Filtered YouTube Search (strict music duration & spam filter)
      try {
        const data = await net.postJson('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
          context: { client: { clientName: 'WEB', clientVersion: '2.20250317.00.00', hl: 'ru', gl: 'RU' } },
          query: cleanQ
        });
        const tracks = U.parseInnertubeSearch ? U.parseInnertubeSearch(data, 25, cleanQ) : [];
        for (const tr of tracks) {
          if (!seenIds.has(tr.id)) {
            seenIds.add(tr.id);
            combined.push(tr);
          }
        }
        if (combined.length > 0) return combined;
      } catch (err) {
        console.warn('Filtered Innertube search fallback:', err.message || err);
      }

      // 3. Fallback: Piped music_songs
      for (const base of PIPED_INSTANCES) {
        try {
          const raw = await net.getUrl(`${base}/search?q=${encodeURIComponent(cleanQ)}&filter=music_songs`);
          if (!raw) continue;
          const json = JSON.parse(raw);
          const items = Array.isArray(json?.items) ? json.items : [];
          const out = items
            .filter((i) => i && i.url && i.url.includes('v='))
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

      return combined;
    }

    async function getRelatedTracks(rawVideoId, mode = 'all') {
      const vid = String(rawVideoId || '').replace(/^yt:/, '').trim();
      if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) return [];

      const ytmHeaders = {
        'Origin': 'https://music.youtube.com',
        'Referer': 'https://music.youtube.com/'
      };
      const ytmCtx = {
        client: { clientName: 'WEB_REMIX', clientVersion: '1.20250317.01.00', hl: 'ru', gl: 'RU' }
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
          const data = await net.postJson('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', payload, ytmHeaders);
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
          const data = await net.postJson('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
            context: { client: { clientName: 'WEB', clientVersion: '2.20250317.00.00', hl: 'ru', gl: 'RU' } },
            videoId: vid
          });
          appendUnique(U.parseWatchNextRelated ? U.parseWatchNextRelated(data, 16, vid) : []);
        } catch {}
      }

      return collected;
    }

    async function pickRawStreamCandidate(json, userAgent) {
      const sd = json && json.streamingData;
      if (!sd) return null;

      const adaptive = (sd.adaptiveFormats || [])
        .filter((f) => f && f.url && ((f.mimeType || '').startsWith('audio/') || (f.mimeType || '').includes('audio/mp4') || (f.mimeType || '').includes('audio/webm')))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const bestAdaptive = adaptive.find((f) => (f.mimeType || '').includes('audio/mp4')) || adaptive[0] || null;

      const progFormats = (sd.formats || []).filter((f) => f && f.url && (f.mimeType || '').includes('video/mp4'));
      const itag18 = progFormats.find((f) => f.itag === 18);
      const progressiveCandidates = itag18 ? [itag18, ...progFormats.filter((f) => f !== itag18)] : progFormats;

      if (net.hasStreamProbe()) {
        if (bestAdaptive && await net.probeStream(bestAdaptive.url, userAgent)) {
          return { url: bestAdaptive.url, userAgent, mimeType: bestAdaptive.mimeType || 'audio/mp4' };
        }
        for (const f of progressiveCandidates) {
          if (await net.probeStream(f.url, userAgent)) {
            return { url: f.url, userAgent, mimeType: f.mimeType || 'video/mp4' };
          }
        }
        return null;
      }

      if (progressiveCandidates.length > 0) {
        return { url: progressiveCandidates[0].url, userAgent, mimeType: progressiveCandidates[0].mimeType || 'video/mp4' };
      }
      if (bestAdaptive) {
        return { url: bestAdaptive.url, userAgent, mimeType: bestAdaptive.mimeType || 'audio/mp4' };
      }
      return null;
    }

    async function resolveRawUpstream(track) {
      if (!track) return null;
      let videoId = String(track.id || '').replace(/^yt:/, '');
      if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        const cleanQ = videoId.replace(/^search_/, '').replace(/^ytsearch:/, '').replace(/_\d+$/, '');
        const query = `${track.artist || ''} - ${track.title || ''}`.trim() || decodeURIComponent(cleanQ);
        const found = await searchTracks(query);
        if (found.length && found[0].id) {
          videoId = String(found[0].id).replace(/^yt:/, '');
          track.id = `yt:${videoId}`;
        }
      }
      if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

      for (const cfg of PLAYER_CLIENTS) {
        try {
          const json = await net.postJson(cfg.endpoint, {
            context: { client: cfg.client },
            videoId,
            contentCheckOk: true,
            racyCheckOk: true
          }, cfg.headers);
          const raw = await pickRawStreamCandidate(json, cfg.headers['User-Agent']);
          if (raw && raw.url) return { ...raw, videoId };
        } catch {}
      }
      return null;
    }

    async function resolveStreamUrl(track, localBlobTracks) {
      if (!track) return '';
      if (track.source === 'local') {
        if (track.directUrl) return track.directUrl;
        const cachedLocal = localBlobTracks.get(track.filepath || track.id);
        if (cachedLocal) return cachedLocal;
      }

      const cacheKey = String(track.id || '');
      const cached = streamUrlCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < STREAM_CACHE_TTL_MS) {
        return cached.url;
      }
      if (streamInFlight.has(cacheKey)) {
        return streamInFlight.get(cacheKey);
      }

      const promise = (async () => {
        const raw = await resolveRawUpstream(track);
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

      streamInFlight.set(cacheKey, promise);
      try {
        return await promise;
      } finally {
        streamInFlight.delete(cacheKey);
      }
    }

    function invalidateStream(trackId) {
      if (!trackId) return;
      const key = String(trackId);
      streamUrlCache.delete(key);
      streamUrlCache.delete(key.startsWith('yt:') ? key : `yt:${key}`);
    }

    return { searchTracks, getRelatedTracks, resolveRawUpstream, resolveStreamUrl, invalidateStream };
  }

  window.MintPyMobileYouTube = { createYouTubeResolver };
})();
